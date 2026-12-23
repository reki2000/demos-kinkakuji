import * as THREE from 'three/webgpu';
import { Fn, If, attribute, clamp, cos, dot, float, getViewPosition, hash, max, mix, normalize, pmremTexture, pow, reference, reflect, screenCoordinate, screenUV, select, sin, sqrt, uniform, uv, vec2, vec3, vec4, uint, wgslFn } from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshBVH, SAH } from 'three-mesh-bvh';
import { BVHComputeData, rayStruct, rayIntersectionResultStruct, wgslTagFn } from 'three-mesh-bvh/webgpu';
import { WebGPUPathTracer, OIDNDenoiser } from 'three-gpu-pathtracer/webgpu';
import { initUNetFromURL } from 'oidn-web';
import { OfflineBVHWorker } from './bvh-worker-client.js';
import { POND, U, world } from './state.js';
import { leafAtlas, leafColour, MAPLE, SAKURA } from './vegetation.js';
import { randomGenerator } from './noise.js';

const unpackNormal = wgslFn('fn unpackNormal( v: u32 ) -> vec4f { return unpack4x8snorm( v ); }');
const unpackColour = wgslFn('fn unpackColour( v: u32 ) -> vec4f { return unpack4x8unorm( v ); }');
const asFloat = wgslFn('fn asFloat( v: u32 ) -> f32 { return bitcast<f32>( v ); }');

// Hybrid mode: the scene is rasterized, but reflections between gilded surfaces
// are ray traced against a compact BVH. Rays that leave the pavilion read the
// captured surroundings. Temporal resolve accumulates the one-ray-per-pixel noise.
export class ReflectionTracer {
  constructor(pavilion, interior, probe) {
    this.enabled = uniform(0); this.frame = uniform(0); this.probe = probe;
    const parts = [];
    const add = mesh => {
      const { color, metalness } = mesh.material.userData.trace, source = mesh.geometry, g = new THREE.BufferGeometry(), n = source.attributes.position.count;
      g.setAttribute('position', source.attributes.position.clone()); g.setAttribute('normal', source.attributes.normal.clone());
      const albedo = new Float32Array(n * 4); for (let i = 0; i < n; i++) albedo.set([color.r, color.g, color.b, metalness], i * 4);
      g.setAttribute('albedo', new THREE.BufferAttribute(albedo, 4));
      g.setIndex(source.index ? new THREE.BufferAttribute(Uint32Array.from(source.index.array), 1) : new THREE.BufferAttribute(Uint32Array.from({ length: n }, (_, i) => i), 1));
      parts.push(g);
    };
    pavilion.children.forEach(add); interior.children.forEach(add);
    const geometry = mergeGeometries(parts); geometry.boundsTree = new MeshBVH(geometry, { strategy: SAH, targetLeafSize: 6 });
    this.triangles = geometry.index.count / 3;
    this.bvh = new BVHComputeData(geometry, { attributes: { position: 'vec4f', normal: 'vec4f', albedo: 'vec4f' } }); this.bvh.update();
    const { fns, storage } = this.bvh;
    this.shoot = wgslTagFn/* wgsl */`
      fn shootReflection( origin: vec3f, direction: vec3f, maxDist: f32 ) -> vec4u {
        var ray: ${ rayStruct };
        ray.origin = origin; ray.direction = direction; ray.maxDist = maxDist;
        var hit: ${ rayIntersectionResultStruct };
        if ( ! ${ fns.raycastFirstHit }( ray, &hit ) ) { return vec4u( 0u ); }
        let a = ${ storage.attributes }[ hit.indices.x ];
        let b = ${ storage.attributes }[ hit.indices.y ];
        let c = ${ storage.attributes }[ hit.indices.z ];
        var n = normalize( a.normal.xyz * hit.barycoord.x + b.normal.xyz * hit.barycoord.y + c.normal.xyz * hit.barycoord.z + vec3f( 1e-5 ) );
        if ( dot( n, direction ) > 0.0 ) { n = - n; }
        return vec4u( pack4x8snorm( vec4f( n, 0.0 ) ), pack4x8unorm( a.albedo ), bitcast<u32>( hit.dist ), 1u );
      }
    `;
  }

  composite(lit, { scenePass, depth, normal, camera, gilded }) {
    const albedo = scenePass.getTextureNode('albedo'), packed = scenePass.getTextureNode('normal'), world = uniform(camera.matrixWorld), inverse = uniform(camera.projectionMatrixInverse), eye = uniform(camera.position);
    const environment = (direction, rough) => pmremTexture(this.probe.pavilion, direction, rough).rgb;
    return Fn(() => {
      const base = lit.toVar(), surface = albedo.sample(uv());
      If(surface.a.greaterThan(.5).and(this.enabled.greaterThan(.5)), () => {
        const view = getViewPosition(uv(), depth.sample(uv()).r, inverse), position = world.mul(vec4(view, 1)).xyz.clamp(-40, 40).toVar();
        const n = normalize(world.mul(vec4(normal.sample(uv()).xyz, 0)).xyz).toVar(), incoming = normalize(position.sub(eye));
        const alpha = pow(packed.sample(uv()).a, 2), seed = screenCoordinate.x.add(screenCoordinate.y.mul(4096)).add(this.frame.mul(5.0713));
        // GGX half-vector sample.
        const u = hash(seed), phi = hash(seed.add(71.3)).mul(Math.PI * 2), c2 = u.oneMinus().div(u.mul(alpha.mul(alpha).sub(1)).add(1)), s = sqrt(max(0, c2.oneMinus()));
        const t = normalize(select(n.y.abs().greaterThan(.9), vec3(1, 0, 0), vec3(0, 1, 0)).cross(n)), b = n.cross(t);
        const half = t.mul(s.mul(cos(phi))).add(b.mul(s.mul(sin(phi)))).add(n.mul(sqrt(c2))), direction = reflect(incoming, half).toVar();
        direction.assign(select(direction.dot(n).lessThan(.01), reflect(incoming, n), direction));
        // A malformed ray would visit every node, so keep each component finite.
        direction.assign(normalize(direction.clamp(-1, 1).add(vec3(1e-4, 2e-4, 3e-4))));
        const hit = this.shoot(position.add(n.mul(.012)), direction, float(24)).toVar(), radiance = vec3(0).toVar();
        If(hit.w.equal(uint(0)), () => { radiance.assign(environment(direction, float(.06))); }).Else(() => {
          const m = unpackNormal(hit.x).xyz, material = unpackColour(hit.y), p = position.add(direction.mul(asFloat(hit.z))), facing = max(dot(m, U.lightDirection), 0);
          const shadow = float(1).toVar();
          If(facing.greaterThan(0), () => { shadow.assign(select(this.shoot(p.add(m.mul(.02)), U.lightDirection, float(20)).w.equal(uint(0)), float(1), float(0))); });
          const diffuse = U.lightColor.mul(facing).mul(shadow).mul(.318).add(U.ambient.mul(m.y.mul(.25).add(.5)));
          const second = reflect(direction, m), sheen = pow(max(dot(second, U.lightDirection), 0), 24).mul(shadow).mul(2.2);
          radiance.assign(material.rgb.mul(mix(diffuse, environment(second, float(.35)).mul(.72).add(U.lightColor.mul(sheen)), material.a)));
        });
        const f0 = surface.rgb, fresnel = f0.add(f0.oneMinus().mul(pow(dot(n, incoming.negate()).clamp(0, 1).oneMinus(), 5)));
        base.rgb.addAssign(radiance.max(0).min(6).mul(fresnel).mul(surface.a));
      });
      return base;
    })();
  }

  set active(value) { this.enabled.value = value ? 1 : 0; }
}

// Reference mode: progressive path tracing of the current season, hour and weather.
export class StillTracer {
  constructor(renderer, camera, parts, { workerSource, weights, capture, samples = 96 }) {
    Object.assign(this, { renderer, camera, parts, capture });
    this.worker = new OfflineBVHWorker(workerSource);
    this.tracer = new WebGPUPathTracer(renderer);
    Object.assign(this.tracer, { maxBounces: 7, maxTransparentBounces: 6, filterGlossyFactor: .5, renderDelay: 200, minSamples: 1, maxSamples: samples, dynamicLowRes: false, fadeDuration: 0, synchronizeRenderSize: false, clampIndirect: 6, commonAttributes: ['normal'] });
    this.denoiser = new OIDNDenoiser({ initUNetFromURL, auxWeightsUrl: weights }); this.tracer.setDenoiser(this.denoiser);
    // Without a denoiser the accumulated image still stands on its own.
    const denoise = this.denoiser.denoise.bind(this.denoiser);
    this.denoiser.denoise = (...buffers) => denoise(...buffers).catch(error => { console.warn('Denoising unavailable', error); this.undenoised = true; this.tracer.setDenoiser(null); });
    this.signature = null; this.building = null; this.origin = camera.position.clone(); this.epoch = 0;
  }

  static key() { return JSON.stringify([world.season.toFixed(2), world.hour.toFixed(2), world.snow.toFixed(1), world.wetness.toFixed(1), world.overcast.toFixed(1), world.explode.toFixed(1), world.illumination.toFixed(1)]); }
  // Foliage density depends on distance, so a far camera move also needs a new scene.
  isStale(view) { return this.signature !== StillTracer.key() + view || this.origin.distanceTo(this.camera.position) > 25; }

// Resolves to false when `cancelled` turns true before the scene is ready.
  prepare(view, onProgress, cancelled) {
    this.view = view;
    return this.building ??= this.#prepare(onProgress, cancelled).finally(() => { this.building = null; });
  }

  async #prepare(onProgress, cancelled) {
    // Yield between meshes so camera input can cancel the preparation.
    const breathe = async value => { onProgress(value); await new Promise(resolve => setTimeout(resolve)); return cancelled(); };
    const discard = () => { scene.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); }); scene.environment?.dispose(); return false; };
    const origin = this.camera.position.clone(), signature = StillTracer.key() + this.view, scene = new THREE.Scene(), random = randomGenerator(12);
    const { pavilion, interior, garden, authored } = this.parts, snow = world.snow, lift = U.lift.value.toArray();
    const snowColor = [.82, .85, .9];
    const standard = (parameters) => new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide, ...parameters });
    // Snow, moss and leaf squares become vertex colour, since the tracer reads
    // plain materials rather than shader graphs.
    const convert = (mesh, shade, material, open = false) => {
      const g = mesh.geometry, count = g.attributes.position.count, position = Float32Array.from(g.attributes.position.array), normal = Float32Array.from(g.attributes.normal.array), color = new Float32Array(count * 3);
      const light = g.attributes._light, part = g.attributes._part, p = new THREE.Vector3(), n = new THREE.Vector3();
      if (!mesh.matrixWorld.equals(new THREE.Matrix4())) { const m = mesh.matrixWorld; for (let i = 0; i < count; i++) p.fromArray(position, i * 3).applyMatrix4(m).toArray(position, i * 3); }
      for (let i = 0; i < count; i++) {
        p.fromArray(position, i * 3); n.fromArray(normal, i * 3);
        const exposure = light ? light.getW(i) : 1, base = shade(p, n, i);
        const cover = snow * THREE.MathUtils.smoothstep(n.y + Math.sin(p.x * 9 + p.z * 11) * .08, .3, .62) * THREE.MathUtils.smoothstep(exposure, .2, .6);
        for (let k = 0; k < 3; k++) color[i * 3 + k] = base[k] + (snowColor[k] - base[k]) * cover;
        if (part) { const group = Math.round(part.getX(i) * 255 / 32); for (let k = 0; k < group; k++) position[i * 3 + 1] += lift[k]; }
      }
      const out = new THREE.BufferGeometry(); out.setAttribute('position', new THREE.BufferAttribute(position, 3)); out.setAttribute('normal', new THREE.BufferAttribute(normal, 3)); out.setAttribute('color', new THREE.BufferAttribute(color, 3));
      if (material.map) {
        const uvs = new Float32Array(count * 2);
        for (let i = 0; i < count; i++) {
          n.fromArray(normal, i * 3); p.fromArray(g.attributes.position.array, i * 3); const a = [Math.abs(n.x), Math.abs(n.y), Math.abs(n.z)], axis = a.indexOf(Math.max(...a));
          uvs.set(axis === 0 ? [p.z, p.y] : axis === 1 ? [p.x, p.z] : [p.x, p.y], i * 2);
        }
        for (let i = 0; i < uvs.length; i++) uvs[i] /= .109 * 8; out.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      }
      out.setIndex(new THREE.BufferAttribute(g.index ? Uint32Array.from(g.index.array) : Uint32Array.from({ length: count }, (_, i) => i), 1));
      if (open) out.setIndex(new THREE.BufferAttribute(cutaway(out.index.array, g), 1));
      const result = new THREE.Mesh(out, material); result.name = mesh.name; scene.add(result);
    };
    const leafMap = this.leafMap ??= goldTexture();
    const buildings = [...pavilion.children, ...interior.children], grounds = [...garden.group.children, ...authored], total = buildings.length + grounds.length;
    let converted = 0;
    for (const mesh of buildings) {
      if (await breathe(.35 * converted++ / total)) return discard();
      const { color, roughness, metalness } = mesh.material.userData.trace, gilded = metalness === 1;
      const glow = /Shoji/.test(mesh.name) ? world.illumination * U.night.value : 0;
      convert(mesh, () => [color.r, color.g, color.b], standard({ vertexColors: true, roughness, metalness, map: gilded ? leafMap : null, emissive: new THREE.Color(1, .56, .22), emissiveIntensity: glow * 1.5 }), U.cutaway.value > .5 && mesh.parent === pavilion);
    }
    const mottled = (a, b) => p => { const t = .5 + .28 * Math.sin(p.x * .9 + Math.sin(p.z * 1.3) * 2) + .22 * Math.sin(p.z * 2.3 + p.x * 3.1); return a.map((v, i) => v + (b[i] - v) * t); };
    const visible = o => { for (; o; o = o.parent) if (!o.visible) return false; return true; };
    const rough = 1 - world.wetness * .6;
    for (const mesh of grounds) {
      if (await breathe(.35 * converted++ / total)) return discard();
      if (!visible(mesh) || mesh.isInstancedMesh) continue; mesh.updateMatrixWorld(true);
      const tint = mesh.geometry.attributes.color;
      const shade = /bank|Island/.test(mesh.name) ? mottled([.05, .055, .02], [.13, .16, .04]) : /Hills/.test(mesh.name) ? mottled([.03, .05, .02], [.09, .11, .04]) : /Stone|granite|stone/.test(mesh.name) ? mottled([.10, .105, .08], [.22, .21, .18]) : tint ? (p, n, i) => [tint.getX(i) * .8, tint.getY(i) * .8, tint.getZ(i) * .8] : mottled([.10, .08, .05], [.15, .12, .07]);
      convert(mesh, shade, standard({ vertexColors: true, roughness: rough }));
    }
    this.#leaves(scene, garden.grove, this.view === '14', snow, random);
    const water = new THREE.Mesh(this.#water(garden.waterGeometry), standard({ color: new THREE.Color(.016, .030, .015), roughness: .02 + world.rainfall * .06, metalness: 0, ior: 1.333 }));
    scene.add(water);
    const sun = new THREE.DirectionalLight(0xffffff, 1); sun.color.copy(U.lightColor.value); sun.position.copy(U.lightDirection.value).multiplyScalar(100); scene.add(sun, sun.target);
    if (world.illumination * U.night.value > .01) { const lamp = new THREE.PointLight(0xffa04a, 260 * world.illumination * U.night.value); lamp.position.set(5, 1.4, 14); scene.add(lamp); }
    const sky = await this.capture(); scene.environment = scene.background = sky;
    if (await breathe(.35)) return discard();
    const large = []; scene.traverse(o => { if (o.isMesh && o.geometry.index.count > 60000) large.push(o.geometry); });
    const sum = large.reduce((n, g) => n + g.index.count, 0); let done = 0;
    for (const geometry of large) {
      const count = geometry.index.count;
      geometry.boundsTree = await this.worker.generate(geometry, { strategy: SAH, targetLeafSize: 5, onProgress: p => onProgress(.35 + .65 * (done + count * (p || 0)) / sum) });
      done += count; if (await breathe(.35 + .65 * done / sum)) return discard();
    }
    const previous = this.scene; this.tracer.setScene(scene, this.camera); this.scene = scene; this.signature = signature; this.origin = origin;
    previous?.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); }); previous?.environment.dispose();
    return true;
  }

  #water(source) {
    // Real geometry for the ripples keeps the reflection sharp near the shore.
    const size = 260, span = 116, p = [], index = [], shape = source.attributes.position, step = span / size, wind = world.wind * 1.4 + .15;
    const triangles = []; for (let i = 0; i < source.index.count; i += 3) triangles.push([0, 1, 2].map(k => new THREE.Vector2(shape.getX(source.index.getX(i + k)), -shape.getY(source.index.getX(i + k)))));
    const cross = (a, b, x, z) => (b.x - a.x) * (z - a.y) - (b.y - a.y) * (x - a.x);
    const inside = (x, z) => triangles.some(([a, b, c]) => { const s = cross(a, b, x, z), t = cross(b, c, x, z), u = cross(c, a, x, z); return s >= 0 && t >= 0 && u >= 0 || s <= 0 && t <= 0 && u <= 0; });
    const height = (x, z) => wind * (.0035 * Math.sin(x * 2.1 + z * 1.3) + .003 * Math.sin(x * -1.1 + z * 3.1 + 1) + .0022 * Math.sin(x * 4.3 - z * 2.7 + 2) + .0015 * Math.sin(z * 6.7 + x * 3.3));
    const n = []; const v = new THREE.Vector3();
    for (let j = 0; j <= size; j++) for (let i = 0; i <= size; i++) { const x = (i - size / 2) * step, z = 41 + (j - size / 2) * step, h = .05; p.push(x, POND + height(x, z), z); v.set((height(x - h, z) - height(x + h, z)) / (2 * h), 1, (height(x, z - h) - height(x, z + h)) / (2 * h)).normalize(); n.push(v.x, v.y, v.z); }
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) { if (!inside((i + .5 - size / 2) * step, 41 + (j + .5 - size / 2) * step)) continue; const a = j * (size + 1) + i, b = a + size + 1; index.push(a, b, a + 1, b, b + 1, a + 1); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3)); g.setIndex(new THREE.BufferAttribute(new Uint32Array(index), 1)); return g;
  }

  #leaves(scene, grove, rear, snow, random) {
    const data = grove.leaves, season = { leaf: U.leaf.value, autumn: U.autumn.value, blossom: U.blossom.value, summer: U.summer.value };
    const position = [], normal = [], color = [], uvs = [], index = [], q = new THREE.Quaternion(), v = new THREE.Vector3(), eye = this.camera.position;
    for (let i = 0; i < data.length; i += 12) {
      const code = Math.floor(data[i + 11]), species = Math.floor(code / 4), group = code % 4, r = data[i + 11] - code;
      if (group === 1 && rear || group === 2 && !rear) continue;
      const keep = THREE.MathUtils.clamp(60 / Math.hypot(data[i] - eye.x, data[i + 1] - eye.y, data[i + 2] - eye.z), .34, 1);
      if (random() > keep) continue;
      let size = data[i + 3] / Math.sqrt(keep);
      const flower = species === SAKURA && season.blossom > r * .8;
      if (!flower && (species === MAPLE || species === SAKURA)) size *= THREE.MathUtils.smoothstep(season.leaf, r * .72, r * .72 + .28);
      if (size < .02) continue;
      const tile = flower ? [1, 1] : species === MAPLE ? [0, 1] : species === 1 || species === SAKURA ? [1, 0] : [0, 0];
      const tint = leafColour(species, r, season), shade = (data[i + 7] * .5 + .5) * 1.5, cover = snow * THREE.MathUtils.smoothstep(data[i + 9], .3, .75) * .85, at = position.length / 3;
      q.set(data[i + 4], data[i + 5], data[i + 6], Math.sqrt(Math.max(0, 1 - data[i + 4] ** 2 - data[i + 5] ** 2 - data[i + 6] ** 2)));
      for (const [x, y] of [[-.5, 0], [.5, 0], [.5, 1], [-.5, 1]]) {
        v.set(x * size, y * size, 0).applyQuaternion(q); position.push(v.x + data[i], v.y + data[i + 1], v.z + data[i + 2]); normal.push(data[i + 8], data[i + 9], data[i + 10]);
        uvs.push((x + .5) * .492 + .004 + tile[0] * .5, (1 - y) * .492 + .004 + tile[1] * .5);
        for (let k = 0; k < 3; k++) color.push(tint[k] * shade * (1 - cover) + [1.1, 1.15, 1.2][k] * cover);
      }
      index.push(at, at + 1, at + 2, at, at + 2, at + 3);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(color, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2)); g.setIndex(new THREE.BufferAttribute(new Uint32Array(index), 1));
    const material = new THREE.MeshPhysicalMaterial({ map: this.leafAtlas ??= leafAtlas(), vertexColors: true, alphaTest: .42, side: THREE.DoubleSide, roughness: .65 }), mesh = new THREE.Mesh(g, material); mesh.name = 'Leaves'; scene.add(mesh);
  }

  // Restart accumulation for the current camera at the given pixel size.
  restart(width, height) { this.epoch++; this.count = null; this.pending = false; this.tracer.setSize(width, height); this.tracer.updateCamera(); }

  render() {
    this.tracer.renderSample();
    if (this.pending || this.complete) return;
    const epoch = this.epoch; this.pending = true;
    this.tracer.getSampleCountsAsync().then(count => { if (epoch === this.epoch) this.count = { min: count.min, avg: count.avg }; }).catch(() => {}).finally(() => { if (epoch === this.epoch) this.pending = false; });
  }

  get complete() { return this.denoiser.complete || !!this.undenoised && this.sampled; }
  get target() { return this.tracer.maxSamples; }
  get samples() { return this.count?.avg ?? 0; }
  get visible() { return (this.count?.min ?? 0) >= 1; }
  get sampled() { return (this.count?.min ?? 0) >= this.target; }
}

// The exploded view opens each storey's south wall; same bounds as pavilionMaterial.
function cutaway(index, { attributes: { position: p, _part: part } }) {
  const walls = { 0: [1.5, 3.9, 1.9], 1: [4.4, 6.35, 1.9], 3: [7.95, 9.75, 1.1] }, kept = [];
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = index.subarray(i, i + 3), wall = walls[Math.round(part.getX(a) * 255 / 32)];
    const y = (p.getY(a) + p.getY(b) + p.getY(c)) / 3, z = (p.getZ(a) + p.getZ(b) + p.getZ(c)) / 3;
    if (!(wall && y > wall[0] && y < wall[1] && z > wall[2])) kept.push(a, b, c);
  }
  return Uint32Array.from(kept);
}

function goldTexture(size = 512) {
  const random = randomGenerator(24), data = new Uint8Array(size * size * 4), cells = Array.from({ length: 64 }, () => random(.93, .96)), cell = size / 8;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const fx = x % cell / cell, fy = y % cell / cell, edge = Math.min(fx, 1 - fx, fy, 1 - fy), v = cells[Math.floor(y / cell) * 8 + Math.floor(x / cell)] * (Math.abs(edge - .058) < .012 ? .97 : 1) * random(.96, 1);
    const i = (y * size + x) * 4; data[i] = data[i + 1] = data[i + 2] = Math.round(255 * v ** .4545); data[i + 3] = 255;
  }
  const map = new THREE.DataTexture(data, size, size); map.colorSpace = THREE.SRGBColorSpace; map.wrapS = map.wrapT = THREE.RepeatWrapping; map.minFilter = map.magFilter = THREE.LinearFilter; map.needsUpdate = true; return map;
}

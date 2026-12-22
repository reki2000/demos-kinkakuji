import * as THREE from 'three/webgpu';
import { MeshSurfaceSampler } from 'three/addons/math/MeshSurfaceSampler.js';
import {
  Fn, abs, cameraFar, cameraNear, cameraPosition, cameraViewMatrix, clamp, cos, cross, exp, float, floor, fract, hash, instanceIndex, instancedBufferAttribute, max, mix, mod, normalize, positionGeometry, positionView, select, sin, smoothstep, step, uniform, uv, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { LAYER_FX, POND, U } from './state.js';
import { noiseLevel } from './noise.js';

const id = float(instanceIndex), h = n => hash(id.add(n * 7919 + 1));
const quad = () => { const g = new THREE.PlaneGeometry(1, 1); return g; };
const right = vec3(cameraViewMatrix.element(0).x, cameraViewMatrix.element(1).x, cameraViewMatrix.element(2).x), up = vec3(cameraViewMatrix.element(0).y, cameraViewMatrix.element(1).y, cameraViewMatrix.element(2).y);

// Stateless weather: every position is a function of index and time, wrapped in a
// box that follows the camera, so nothing has to be stored or uploaded.
export function createParticles({ density = 1, anchor = {} } = {}) {
  const scene = anchor.viewZ ? new THREE.Scene() : new THREE.Group(), systems = []; scene.name = 'Particles';
  const forward = uniform(new THREE.Vector3(0, 0, -1));
  const add = (name, count, amount, material) => {
    material.transparent = true; material.depthWrite = false; material.depthTest = !anchor.viewZ; material.fog = false;
    const mesh = new THREE.Mesh(quad(), material); mesh.name = name; mesh.count = Math.max(1, Math.round(count * density)); mesh.frustumCulled = false; if (!anchor.viewZ) mesh.layers.set(LAYER_FX); scene.add(mesh);
    systems.push({ mesh, amount }); return mesh;
  };
  const wrap = (base, box, center) => mod(base.sub(center).add(box.mul(.5)), box).sub(box.mul(.5)).add(center);
  // Fade where the opaque scene is nearer than the particle.
  const occlude = anchor.viewZ ? smoothstep(.0, .06, positionView.z.sub(anchor.viewZ)).max(0) : float(1);
  const drift = p => noiseLevel(p.xz.mul(.021).add(U.time.mul(.02))).rg.sub(.5);
  const sheltered = p => step(max(p.x.abs().sub(5.5), p.z.abs().sub(6.4)), 0).mul(step(p.y, 9.9));

  for (const layer of [{ box: [15, 9, 15], ahead: 6.5, count: 5200, size: .013 }, { box: [105, 30, 105], ahead: 50, count: 26000, size: .034 }]) {
    const material = new THREE.MeshBasicNodeMaterial(), box = vec3(...layer.box), offset = layer.ahead > 10 ? 3 : 0;
    const center = cameraPosition.add(forward.mul(layer.ahead));
    const seed = vec3(h(1 + offset), h(2 + offset), h(3 + offset)).mul(box), speed = h(9).mul(.55).add(.75), swirl = drift(seed);
    const p = wrap(seed.add(vec3(U.time.mul(U.wind).mul(1.1).add(sin(U.time.mul(speed).add(id)).mul(.16)).add(swirl.x.mul(2)), U.time.mul(speed).negate(), U.time.mul(U.wind).mul(.5).add(cos(U.time.mul(speed.mul(.8)).add(id)).mul(.16)).add(swirl.y.mul(2)))), box, center);
    const distance = p.sub(cameraPosition).length(), size = max(float(layer.size).mul(h(5).mul(1.1).add(.6)), distance.mul(.00052));
    material.positionNode = p.add(right.mul(positionGeometry.x).add(up.mul(positionGeometry.y)).mul(size));
    const alive = varying(step(h(12), U.snowfall).mul(sheltered(p).oneMinus()).mul(step(POND, p.y)));
    material.colorNode = U.horizon.mul(.95).add(U.lightColor.mul(.10)).add(vec3(1, .55, .2).mul(U.illumination).mul(.10));
    material.opacityNode = smoothstep(.5, .12, uv().sub(.5).length()).mul(alive).mul(occlude).mul(smoothstep(.25, .9, varying(distance))).mul(.86);
    add(`Snow ${layer.ahead}`, layer.count, s => s.snowfall, material);
  }
  {
    const material = new THREE.MeshBasicNodeMaterial(), box = vec3(46, 20, 46), center = cameraPosition.add(forward.mul(20)), fall = float(9.5).add(h(4).mul(2));
    const velocity = vec3(U.wind.mul(2.2), fall.negate(), U.wind.mul(.8)), p = wrap(vec3(h(1), h(2), h(3)).mul(box).add(velocity.mul(U.time)), box, center);
    const along = normalize(velocity), side = normalize(cross(along, p.sub(cameraPosition)));
    material.positionNode = p.add(along.mul(positionGeometry.y).mul(.34)).add(side.mul(positionGeometry.x).mul(max(float(.0035), p.sub(cameraPosition).length().mul(.0004))));
    material.colorNode = U.horizon.mul(1.3).add(U.lightColor.mul(.05));
    material.opacityNode = varying(step(h(12), U.rain).mul(sheltered(p).oneMinus()).mul(step(POND, p.y))).mul(occlude).mul(smoothstep(.5, .2, uv().y.sub(.5).abs())).mul(.26);
    add('Rain', 17000, s => s.rainfall, material);
  }
  {
    // Petals in spring, leaves in autumn; both settle on the pond and keep drifting.
    const material = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide }), box = vec3(76, 17, 60), center = vec3(-2, 7.6, 11);
    const speed = h(4).mul(.45).add(.55), sway = sin(U.time.mul(speed.mul(1.7)).add(id)), curl = drift(vec3(h(1), h(2), h(3)).mul(80));
    const p = wrap(vec3(h(1), h(2), h(3)).mul(box).add(vec3(U.time.mul(U.wind).mul(1.5).add(sway.mul(.55)).add(curl.x.mul(6)), U.time.mul(speed).mul(-.62), cos(U.time.mul(speed).add(id)).mul(.5).add(U.time.mul(U.wind).mul(.35)))), box, center).toVar();
    const a = U.time.mul(speed.mul(2.3)).add(id.mul(1.3)), b = U.time.mul(speed.mul(1.6)).add(id.mul(2.1));
    const afloat = step(h(8), .34), tangent = mix(vec3(cos(a), sin(a).mul(.6), sin(b).mul(.5)), vec3(cos(id), 0, sin(id)), afloat), bitangent = mix(vec3(sin(b).mul(-.6), cos(b), cos(a).mul(.6)), vec3(sin(id).negate(), 0, cos(id)), afloat);
    const rest = vec3(p.x, POND + .012, p.z.add(8)), place = mix(p, rest, afloat);
    const size = mix(float(.055), float(.085), U.falling).mul(h(6).mul(.6).add(.7));
    material.positionNode = place.add(normalize(tangent).mul(positionGeometry.x).add(normalize(bitangent).mul(positionGeometry.y)).mul(max(size, place.sub(cameraPosition).length().mul(.0006))));
    const spring = step(U.falling, U.petals), autumn = mix(vec3(.62, .06, .015), vec3(.70, .33, .03), varying(h(7)));
    const shade = U.lightColor.mul(max(U.lightDirection.y, .15).mul(.33)).add(U.ambient);
    material.colorNode = mix(autumn, vec3(.94, .74, .78), spring).mul(shade);
    const d = uv().sub(.5), angle = d.x.atan(d.y), lobes = mix(float(.30).add(cos(angle.mul(5)).abs().mul(.2)), float(.46).sub(d.x.abs().mul(.35)), spring);
    // Instances over land would float at pond height, so keep them inside its open middle.
    const onPond = step(rest.sub(vec3(0, 0, 41)).div(vec3(41, 1, 41)).xz.length(), 1);
    material.opacityNode = step(d.length(), lobes).mul(varying(step(h(12), max(U.falling, U.petals)).mul(mix(sheltered(place).oneMinus(), onPond, afloat)))).mul(occlude);
    add('Petals and leaves', 5200, () => Math.max(U.falling.value, U.petals.value), material);
  }
  return {
    scene, systems, add,
    update(camera, world) { camera.getWorldDirection(forward.value); for (const { mesh, amount } of systems) mesh.visible = amount(world) > .01; },
  };
}

// Gold leaf gathers out of the air and settles on the gilded surfaces as they rise.
export function addGoldLeaf(particles, pavilion, anchor = {}, count = 16000) {
  const meshes = pavilion.children.filter(m => /Hand-laid|softly hammered|closely laid|chased/.test(m.name));
  const target = new Float32Array(count * 4), normal = new Float32Array(count * 4), p = new THREE.Vector3(), n = new THREE.Vector3();
  let i = 0;
  meshes.forEach((mesh, k) => {
    const sampler = new MeshSurfaceSampler(mesh).build(), end = Math.round(count * (k + 1) / meshes.length);
    for (; i < end; i++) { sampler.sample(p, n); target.set([p.x, p.y, p.z, (p.y + .4) / 13], i * 4); normal.set([n.x, n.y, n.z, 0], i * 4); }
  });
  const material = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide });
  const T = instancedBufferAttribute(new THREE.InstancedBufferAttribute(target, 4), 'vec4'), N = instancedBufferAttribute(new THREE.InstancedBufferAttribute(normal, 4), 'vec4').xyz;
  // Leaves land just after the piece below them has arrived.
  const t = clamp(U.build.mul(1.42).sub(T.w).sub(h(3).mul(.10)).sub(.03).div(.26), 0, 1), ease = t.mul(t).mul(float(3).sub(t.mul(2))), away = ease.oneMinus();
  const angle = h(1).mul(6.283).add(away.mul(3.6)).add(U.time.mul(.12)), radius = h(2).mul(9).add(7);
  const start = vec3(cos(angle).mul(radius), h(4).mul(13).add(.6), sin(angle).mul(radius));
  const place = mix(start, T.xyz.add(N.mul(.02)), ease).add(vec3(sin(U.time.add(id)), cos(U.time.mul(.8).add(id)), sin(U.time.mul(.7).add(id.mul(2)))).mul(away.mul(.35)));
  const spin = U.time.mul(2.1).add(id), free = normalize(vec3(cos(spin), sin(spin.mul(.7)), sin(spin))), facing = normalize(mix(free, N, ease.pow(3)).add(vec3(.001, .002, 0)));
  const u = normalize(cross(facing, vec3(.12, .97, .21))), v = cross(facing, u);
  material.positionNode = place.add(u.mul(positionGeometry.x).add(v.mul(positionGeometry.y)).mul(.115));
  const flash = varying(facing.dot(normalize(U.lightDirection.add(normalize(cameraPosition.sub(place))))).abs().pow(18));
  material.colorNode = vec3(1, .62, .19).mul(U.ambient.mul(.75).add(U.lightColor.mul(.10)).add(U.lightColor.mul(flash).mul(1.7)).add(.03));
  const visible = varying(smoothstep(0, .06, U.build.sub(h(5).mul(.12))).mul(smoothstep(1, .93, t)));
  material.opacityNode = visible.mul(anchor.viewZ ? smoothstep(-.02, .05, positionView.z.sub(anchor.viewZ)) : 1);
  particles.add('Gold leaf', count, w => w.build > .002 && w.build < .9995 ? 1 : 0, material);
}

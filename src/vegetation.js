import * as THREE from 'three/webgpu';
import {
  Fn, If, abs, atomicAdd, atomicStore, attribute, cameraPosition, clamp, cross, dot, float, floor, fract, fwidth, instanceIndex, instancedBufferAttribute,
  int, max, mix, normalize, positionGeometry, select, sin, smoothstep, sqrt, step, storage, texture, transformNormalToView, uniform, uniformArray, uv, varying, vec2, vec3, vec4, frontFacing,
} from 'three/tsl';
import { LAYER_MIRROR, LAYER_SHADOW, LAYER_VIEW, POND, U } from './state.js';
import { hash2, noise, noiseLevel, randomGenerator } from './noise.js';

export const PINE = 0, EVERGREEN = 1, MAPLE = 2, SAKURA = 3, CEDAR = 4;
const TAU = Math.PI * 2;

// Four sprays drawn once: pine needles, broad leaves, maple leaves, cherry blossom.
export function leafAtlas(size = 1024) {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true }), random = randomGenerator(906), half = size / 2;
  const grey = v => `rgb(${v | 0},${v | 0},${v | 0})`;
  const tile = (column, row, draw) => {
    ctx.save(); ctx.beginPath(); ctx.rect(column * half + 4, row * half + 4, half - 8, half - 8); ctx.clip();
    ctx.translate((column + .5) * half, (row + 1) * half - 8); ctx.scale(half / 512, -half / 512); draw(); ctx.restore();
  };
  const sprig = (count, spread, leaf) => {
    ctx.lineCap = 'round';
    const tips = [];
    for (let i = 0; i < 7; i++) {
      const start = 40 + i * 42, side = i % 2 ? 1 : -1, reach = random(90, 185) * (1 - i * .07);
      const x = side * reach, y = start + reach * random(.45, .8);
      ctx.strokeStyle = grey(70); ctx.lineWidth = 5; ctx.beginPath(); ctx.moveTo(0, start); ctx.quadraticCurveTo(x * .4, start + reach * .4, x, y); ctx.stroke();
      for (let k = 0; k < count; k++) { const t = random(.25, 1.05); tips.push([x * t + random(-spread, spread), start + (y - start) * t + random(-spread, spread)]); }
    }
    ctx.lineWidth = 7; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, 370); ctx.stroke();
    for (let k = 0; k < count * 2; k++) tips.push([random(-spread, spread) * 1.5, random(260, 430)]);
    for (const [x, y] of tips) { ctx.save(); ctx.translate(THREE.MathUtils.clamp(x, -215, 215), THREE.MathUtils.clamp(y, 34, 458)); ctx.rotate(random(0, TAU)); leaf(); ctx.restore(); }
  };
  tile(0, 0, () => {
    ctx.lineCap = 'round';
    for (let node = 0; node < 13; node++) {
      const y = 22 + node * 27, stem = node % 3 ? random(-105, 105) * (1 - node / 22) : 0;
      ctx.strokeStyle = grey(75); ctx.lineWidth = 6; ctx.beginPath(); ctx.moveTo(0, y - 18); ctx.lineTo(stem, y + Math.abs(stem) * .55); ctx.stroke();
      for (let k = 0; k < 74; k++) {
        const angle = Math.PI / 2 + random(-1.42, 1.42) + stem * -.004, length = random(75, 142) * (node > 10 ? 1.05 : 1);
        ctx.strokeStyle = grey(random(118, 250)); ctx.lineWidth = random(2.2, 4.1);
        const oy = y + Math.abs(stem) * .55 + random(-9, 9), ox = stem + random(-6, 6);
        ctx.beginPath(); ctx.moveTo(ox, oy); ctx.quadraticCurveTo(ox + Math.cos(angle) * length * .55, oy + Math.sin(angle) * length * .5, ox + Math.cos(angle) * length, oy + Math.sin(angle) * length * .92); ctx.stroke();
      }
    }
  });
  tile(1, 0, () => sprig(8, 40, () => {
    const v = random(130, 245), w = random(9, 14), h = random(20, 31);
    ctx.fillStyle = grey(v); ctx.beginPath(); ctx.ellipse(0, 0, w, h, 0, 0, TAU); ctx.fill();
    ctx.strokeStyle = grey(v * .76); ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(0, -h); ctx.lineTo(0, h); ctx.stroke();
  }));
  tile(0, 1, () => sprig(9, 42, () => {
    const v = random(135, 250), s = random(17, 27);
    ctx.fillStyle = grey(v); ctx.beginPath();
    for (let i = 0; i < 7; i++) {
      const a = -2.25 + i * .75, reach = s * [.72, .92, 1.1, 1.25, 1.1, .92, .72][i];
      ctx.lineTo(Math.sin(a - .37) * s * .30, Math.cos(a - .37) * s * .30); ctx.lineTo(Math.sin(a) * reach, Math.cos(a) * reach);
    }
    ctx.closePath(); ctx.fill();
  }));
  tile(1, 1, () => sprig(11, 36, () => {
    const v = random(200, 255), s = random(11, 17);
    for (let i = 0; i < 5; i++) { ctx.fillStyle = grey(v - i * 4); ctx.beginPath(); ctx.ellipse(Math.cos(i * TAU / 5) * s * .75, Math.sin(i * TAU / 5) * s * .75, s * .72, s * .56, i * TAU / 5, 0, TAU); ctx.fill(); }
    ctx.fillStyle = grey(150); ctx.beginPath(); ctx.arc(0, 0, s * .27, 0, TAU); ctx.fill();
  }));
  // Fill transparent texels so mipmaps do not darken the leaf edges.
  const image = ctx.getImageData(0, 0, size, size), data = new Uint8Array(image.data.buffer);
  for (let i = 0; i < data.length; i += 4) if (data[i + 3] < 24) data[i] = data[i + 1] = data[i + 2] = 178;
  const map = new THREE.DataTexture(data, size, size);
  map.minFilter = THREE.LinearMipmapLinearFilter; map.magFilter = THREE.LinearFilter; map.generateMipmaps = true;
  map.anisotropy = 4; map.needsUpdate = true;
  return map;
}
// Canvas rows start at the top, so the first texture row holds needles and broad leaves.
const TILES = [[0, 0], [1, 0], [0, 1], [1, 1]];

export class Grove {
  constructor(seed = 77) {
    this.random = randomGenerator(seed);
    this.leaves = []; this.wood = []; this.crowns = []; this.group = 0;
  }

  leaf(position, outward, size, species, group, shade) {
    const { random } = this;
    const lift = species === PINE ? .75 : .12;
    const axis = new THREE.Vector3(outward.x + random(-.8, .8), outward.y * .6 + lift + random(-.5, .6), outward.z + random(-.8, .8)).normalize();
    const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
    turn.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), random(0, TAU)));
    if (turn.w < 0) turn.set(-turn.x, -turn.y, -turn.z, -turn.w);
    this.leaves.push(position.x - axis.x * size * .45, position.y - axis.y * size * .45, position.z - axis.z * size * .45, size,
      turn.x, turn.y, turn.z, shade, outward.x, outward.y, outward.z, species * 4 + group + random(.01, .97));
  }

  branch(points, radii, tint, sides = 7) {
    // A swept tube with parallel-transported rings.
    const positions = [], normals = [], colors = [], indices = [], side = new THREE.Vector3(1, .01, .2), tangent = new THREE.Vector3(), other = new THREE.Vector3();
    points.forEach((point, i) => {
      tangent.subVectors(points[Math.min(i + 1, points.length - 1)], points[Math.max(i - 1, 0)]).normalize();
      side.addScaledVector(tangent, -side.dot(tangent)).normalize(); other.crossVectors(tangent, side);
      for (let k = 0; k <= sides; k++) {
        const a = k / sides * TAU, x = Math.cos(a), y = Math.sin(a), r = radii[i] * (1 + .12 * Math.sin(a * 3 + i * 1.7));
        const nx = side.x * x + other.x * y, ny = side.y * x + other.y * y, nz = side.z * x + other.z * y;
        positions.push(point.x + nx * r, point.y + ny * r, point.z + nz * r); normals.push(nx, ny, nz); colors.push(...tint);
        if (i && k) { const a = (i - 1) * (sides + 1) + k - 1, b = a + sides + 1; indices.push(a, a + 1, b, b, a + 1, b + 1); }
      }
    });
    this.wood.push({ positions, normals, colors, indices, group: this.group });
  }

  clump(center, radius, crown, count, size, species, group) {
    const { random } = this, p = new THREE.Vector3(), outward = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      p.set(random(-1, 1), random(-1, 1), random(-1, 1));
      while (p.lengthSq() > 1) p.set(random(-1, 1), random(-1, 1), random(-1, 1));
      p.multiplyScalar(.55 + .45 / Math.max(.35, p.length()) * .75);
      const depth = p.y * .5 + .5;
      p.multiply(radius).add(center);
      outward.subVectors(p, crown).normalize().lerp(new THREE.Vector3(0, 1, 0), .28).normalize();
      this.leaf(p, outward, size * random(.75, 1.25), species, group, THREE.MathUtils.clamp(.34 + depth * .66, 0, 1));
    }
  }

  pine(x, y, z, height, group, { density = 1, garden = false, lean = null } = {}) {
    this.group = group;
    const { random } = this, bark = [.185, .105, .072], tilt = lean ?? random(-.2, .2), heading = random(0, TAU);
    const spine = [], radii = [], segments = 8, bend = random(.05, garden ? .17 : .07) * height;
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      spine.push(new THREE.Vector3(x + tilt * height * t + Math.cos(heading) * Math.sin(t * 5.2) * bend * t, y + height * .95 * t - .15, z + Math.sin(heading) * Math.sin(t * 4.6) * bend * t));
      radii.push(height * (garden ? .036 : .024) * (1 - t * .8) * (i ? 1 : 1.5));
    }
    this.branch(spine, radii, bark, 9);
    const crown = new THREE.Vector3(x + tilt * height * .7, y + height * .5, z), levels = garden ? 7 : 11, begin = garden ? .30 : .42;
    for (let i = 0; i < levels; i++) {
      const t = begin + (1 - begin) * i / levels, at = Math.min(segments - 1, Math.floor(t * segments)), from = spine[at].clone().lerp(spine[at + 1], t * segments - at);
      const angle = heading + i * 2.4 + random(-.4, .4), reach = height * random(.20, .34) * (1.12 - t * .75) * (garden ? 1.25 : 1);
      const out = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle)), tip = from.clone().addScaledVector(out, reach); tip.y += reach * random(-.05, .20);
      const middle = from.clone().lerp(tip, .55); middle.y -= reach * .09;
      this.branch([from, middle, tip], [height * .0105 * (1.3 - t), height * .008 * (1.3 - t), height * .003], bark, 5);
      const pads = garden ? 3 : 3;
      for (let k = 0; k < pads; k++) {
        const a = angle + (k - 1) * random(.35, .8), c = from.clone().lerp(tip, k === 1 ? 1 : random(.6, .92));
        c.x += Math.cos(a) * reach * .16; c.z += Math.sin(a) * reach * .16;
        const r = reach * random(.32, .46);
        this.clump(c, new THREE.Vector3(r, r * .27, r), new THREE.Vector3(c.x, c.y - r * .9, c.z), Math.ceil(24 * density), Math.max(.42, r * .72), PINE, group);
      }
    }
    const top = spine[segments], r = height * .10;
    this.clump(top, new THREE.Vector3(r, r * .5, r), new THREE.Vector3(top.x, top.y - r, top.z), Math.ceil(30 * density), Math.max(.42, r * .8), PINE, group);
    this.crowns.push([crown.x, y + height * .72, crown.z, height * .3, height * .3, PINE, group]);
  }

  broad(x, y, z, height, species, group, density = 1) {
    this.group = group;
    const { random } = this, bark = species === SAKURA ? [.115, .085, .080] : species === MAPLE ? [.20, .175, .145] : [.165, .145, .12];
    const spread = species === EVERGREEN ? .30 : .40, crown = new THREE.Vector3(x, y + height * .62, z), ends = [];
    const grow = (from, direction, length, radius, level) => {
      const middle = from.clone().addScaledVector(direction, length * .5), tip = from.clone().addScaledVector(direction, length);
      middle.x += random(-.06, .06) * length; middle.z += random(-.06, .06) * length;
      this.branch([from, middle, tip], [radius, radius * .8, radius * .58], bark, level ? 5 : 8);
      if (level === 3) { ends.push(tip); return; }
      const forks = level ? (random() < .55 ? 3 : 2) : 4, turn = random(0, TAU);
      for (let i = 0; i < forks; i++) {
        const a = turn + i * TAU / forks + random(-.4, .4), open = random(.45, .85) * (species === EVERGREEN ? .85 : 1);
        const next = direction.clone().multiplyScalar(Math.cos(open)).add(new THREE.Vector3(Math.cos(a) * Math.sin(open), random(-.02, .2), Math.sin(a) * Math.sin(open))).normalize();
        grow(tip, next, length * random(.62, .82), radius * .55, level + 1);
      }
      if (level === 2) ends.push(middle);
    };
    grow(new THREE.Vector3(x, y - .2, z), new THREE.Vector3(random(-.12, .12), 1, random(-.12, .12)).normalize(), height * .31, height * .026, 0);
    const r = height * (species === EVERGREEN ? .115 : .10);
    for (const end of ends) this.clump(end, new THREE.Vector3(r * 1.25, r * .8, r * 1.25), crown, Math.ceil((species === EVERGREEN ? 22 : 17) * density), Math.max(.36, height * .072), species, group);
    this.crowns.push([x, y + height * .66, z, height * spread, height * .33, species, group]);
  }

  cedar(x, y, z, height, group, density = 1) {
    this.group = group;
    const { random } = this;
    this.branch([new THREE.Vector3(x, y - .2, z), new THREE.Vector3(x, y + height * .5, z), new THREE.Vector3(x, y + height, z)], [height * .021, height * .014, .02], [.19, .105, .07], 7);
    const count = Math.ceil(430 * density), p = new THREE.Vector3(), outward = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      const t = Math.pow(random(), .8), a = random(0, TAU), r = height * .155 * Math.pow(1 - t, .75) * random(.55, 1.08) + .1;
      p.set(x + Math.cos(a) * r, y + height * (.24 + .77 * t), z + Math.sin(a) * r);
      outward.set(Math.cos(a), .45, Math.sin(a)).normalize();
      this.leaf(p, outward, height * .075 * random(.7, 1.2), CEDAR, group, random(.45, 1));
    }
    this.crowns.push([x, y + height * .6, z, height * .15, height * .4, CEDAR, group]);
  }

  // Needles that follow the clump placements authored in the Blender scene.
  authored(matrices, group, perClump) {
    const { random } = this, m = new THREE.Matrix4(), p = new THREE.Vector3(), center = new THREE.Vector3(), outward = new THREE.Vector3(), scale = new THREE.Vector3();
    for (const elements of matrices) {
      m.fromArray(elements); center.setFromMatrixPosition(m); scale.setFromMatrixScale(m);
      const size = THREE.MathUtils.clamp(Math.max(scale.x, scale.z) * .62, .3, 1);
      for (let i = 0; i < perClump; i++) {
        const a = random(0, TAU), r = Math.sqrt(random()) * .9;
        p.set(Math.cos(a) * r, random(-.55, .55), Math.sin(a) * r).applyMatrix4(m);
        outward.subVectors(p, center).setY(0).normalize().multiplyScalar(.75).add(new THREE.Vector3(0, .9, 0)).normalize();
        this.leaf(p, outward, size * random(.7, 1.15), PINE, group, random(.5, 1));
      }
    }
  }

  woodGeometry(group) {
    const wood = this.wood.filter(part => part.group === group), total = key => wood.reduce((n, part) => n + part[key].length, 0);
    const position = new Float32Array(total('positions')), normal = new Float32Array(position.length), color = new Float32Array(position.length), index = new Uint32Array(total('indices'));
    let v = 0, i = 0;
    for (const part of wood) {
      position.set(part.positions, v * 3); normal.set(part.normals, v * 3); color.set(part.colors, v * 3);
      for (const id of part.indices) index[i++] = id + v;
      v += part.positions.length / 3;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3)); geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3)); geometry.setAttribute('color', new THREE.BufferAttribute(color, 3));
    return geometry.setIndex(new THREE.BufferAttribute(index, 1));
  }
}

// Shared by the raster shader and the path tracer's CPU copy.
export function leafColour(species, random, { leaf, autumn, blossom, summer }) {
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  if (species === PINE) return mix([.034, .058, .014], [.098, .132, .028], random);
  if (species === CEDAR) return mix([.030, .056, .020], [.066, .098, .030], random);
  if (species === EVERGREEN) return mix([.040, .062, .012], [.135, .165, .030], random);
  const green = mix(mix([.15, .27, .035], [.24, .35, .05], random), mix([.055, .12, .018], [.12, .20, .03], random), summer);
  const red = species === MAPLE ? mix([.52, .018, .006], [.74, .15, .010], random) : mix([.48, .13, .022], [.60, .33, .035], random);
  return species === SAKURA && blossom > random * .8 ? mix([.80, .56, .60], [.93, .76, .77], random) : mix(green, red, Math.min(1, Math.max(0, autumn * 1.6 - random * .6)));
}

export function createLeaves(renderer, grove, { shadows = true } = {}) {
  const count = grove.leaves.length / 12, gpu = renderer.backend.isWebGPUBackend === true;
  const [a, b, c] = [0, 4, 8].map(offset => {
    const array = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) for (let k = 0; k < 4; k++) array[i * 4 + k] = grove.leaves[i * 12 + offset + k];
    return array;
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-.5, 0, 0, .5, 0, 0, .5, 1, 0, -.5, 1, 0], 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);

  const rear = uniform(0), detail = uniform(1), planes = uniformArray(Array.from({ length: 12 }, () => new THREE.Vector4()), 'vec4'), eye = uniform(new THREE.Vector3());
  // Distant sprays are thinned stochastically; survivors grow to keep the cover.
  const keepFraction = (position, reach = 95) => clamp(detail.mul(reach).div(eye.sub(position).length()), .3, 1);
  const visibleGroup = packed => { const group = floor(packed).mod(4); return group.equal(1).select(rear.oneMinus(), group.equal(2).select(rear, float(1))); };
  // One list per pass, so that none pays for leaves only another one can see. The mirror
  // is rendered at half size or less and needs fewer sprays.
  const passes = gpu ? [{ layer: LAYER_VIEW, reach: 95 }, { layer: LAYER_MIRROR, reach: 48 }, { layer: LAYER_SHADOW, reach: 95 }] : [{ layer: 0, reach: 95 }];
  let cull = null, reset = null, drawBuffer = null, read;
  if (gpu) {
    const [sa, sb, sc] = [a, b, c].map(array => storage(new THREE.StorageBufferAttribute(array, 4), 'vec4', count));
    const listAttribute = new THREE.StorageBufferAttribute(new Uint32Array(count * 3), 1), list = storage(listAttribute, 'uint', count * 3), listRead = storage(listAttribute, 'uint', count * 3).toReadOnly();
    drawBuffer = new THREE.IndirectStorageBufferAttribute(new Uint32Array(passes.flatMap(() => [6, 0, 0, 0, 0])), 5);
    const draw = storage(drawBuffer, 'uint', 15).toAtomic();
    reset = Fn(() => { for (let k = 0; k < 3; k++) atomicStore(draw.element(k * 5 + 1), 0); })().compute(1);
    cull = Fn(() => {
      const p = sa.element(instanceIndex), info = sc.element(instanceIndex).w, radius = p.w.mul(1.5).add(.35);
      const inside = start => planes.element(start).dot(vec4(p.xyz, 1)).greaterThan(radius.negate())
        .and(planes.element(start + 1).dot(vec4(p.xyz, 1)).greaterThan(radius.negate()))
        .and(planes.element(start + 2).dot(vec4(p.xyz, 1)).greaterThan(radius.negate()))
        .and(planes.element(start + 3).dot(vec4(p.xyz, 1)).greaterThan(radius.negate()));
      // Shadows come from what is in view and from the trees around the pavilion.
      const casts = inside(8).and(inside(0).or(inside(4)).or(p.xz.length().lessThan(24)));
      const random = fract(info.mul(37.7));
      If(visibleGroup(info).greaterThan(.5), () => {
        [inside(0), inside(4), casts].forEach((seen, k) => If(seen.and(random.lessThan(keepFraction(p.xyz, passes[k].reach))), () => {
          list.element(atomicAdd(draw.element(k * 5 + 1), 1).add(k * count)).assign(instanceIndex);
        }));
      });
    })().compute(count);
    read = k => { const index = listRead.element(instanceIndex.add(k * count)); return [sa, sb, sc].map(s => storage(s.value, 'vec4', count).toReadOnly().element(index)); };
  } else {
    const attributes = [a, b, c].map(array => instancedBufferAttribute(new THREE.InstancedBufferAttribute(array, 4), 'vec4'));
    read = () => attributes;
  }
  const map = leafAtlas();

  const leafMaterial = ([A, B, C], reach) => {
    const packed = C.w, species = floor(packed.div(4)), random = fract(packed), is = id => species.sub(id).abs().lessThan(.5);
    const deciduous = is(MAPLE).or(is(SAKURA)), flowering = is(SAKURA).and(U.blossom.greaterThan(random.mul(.8)));
    const leafing = smoothstep(random.mul(.72), random.mul(.72).add(.28), U.leaf);
    const amount = flowering.select(smoothstep(random.mul(.6), random.mul(.6).add(.3), U.blossom).mul(.95), deciduous.select(leafing, float(1)));
    const rotate = (q, v) => v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2));
    const q = vec4(B.xyz, sqrt(max(0, B.xyz.dot(B.xyz).oneMinus())));

    const material = new THREE.MeshSSSNodeMaterial({ side: THREE.DoubleSide, roughness: .72, metalness: 0 });
    material.name = 'Leaves';
    material.positionNode = Fn(() => {
      const keep = keepFraction(A.xyz, reach), survives = gpu ? float(1) : step(fract(packed.mul(37.7)), keep).mul(visibleGroup(packed));
      const size = A.w.mul(amount).mul(survives).div(sqrt(keep));
      const corner = positionGeometry.xy.mul(size), local = vec3(corner.x, corner.y, positionGeometry.x.abs().mul(size).mul(-.22));
      const height = smoothstep(0, 11, A.y), phase = A.x.mul(.21).add(A.z.mul(.17));
      const gust = noiseLevel(A.xz.mul(.0085).add(vec2(U.time.mul(-.021), U.time.mul(.008)))).r.sub(.25).mul(2);
      const swing = sin(U.time.mul(1.15).add(phase)).mul(.55).add(sin(U.time.mul(2.7).add(phase.mul(2.3))).mul(.2)).add(.5).mul(gust).mul(height).mul(U.wind).mul(.32);
      const flutter = sin(U.time.mul(6.1).add(random.mul(60))).mul(positionGeometry.y).mul(size).mul(U.wind).mul(gust).mul(.09);
      const burden = U.snow.mul(positionGeometry.y).mul(size).mul(-.12);
      return A.xyz.add(rotate(q, local)).add(vec3(swing, burden.sub(swing.abs().mul(.1)), swing.mul(.45))).add(vec3(flutter, flutter.mul(.6), flutter.negate()));
    })();
    const vSpecies = varying(species), vRandom = varying(random), vShade = varying(B.w), vOut = varying(C.xyz), vFace = varying(rotate(q, vec3(0, 0, 1))), vFlower = varying(flowering.select(float(1), float(0)));
    const vIs = id => vSpecies.sub(id).abs().lessThan(.5);
    const needles = vIs(PINE).or(vIs(CEDAR));
    const tileOf = vFlower.greaterThan(.5).select(vec2(...TILES[3]), needles.select(vec2(...TILES[0]), vIs(EVERGREEN).select(vec2(...TILES[1]), vIs(MAPLE).select(vec2(...TILES[2]), vec2(...TILES[1])))));
    // Canvas y runs downwards inside a tile; the stem end is its lower edge.
    const sample = texture(map, vec2(uv().x, uv().y.oneMinus()).mul(.492).add(.004).add(tileOf.mul(.5)));
    const pair = (low, high) => mix(vec3(...low), vec3(...high), vRandom);
    const fresh = mix(pair([.15, .27, .035], [.24, .35, .05]), pair([.055, .12, .018], [.12, .20, .03]), U.summer);
    const turned = clamp(U.autumn.mul(1.6).sub(vRandom.mul(.6)), 0, 1);
    const seasonal = mix(fresh, vIs(MAPLE).select(pair([.52, .018, .006], [.74, .15, .010]), pair([.48, .13, .022], [.60, .33, .035])), turned);
    const evergreen = vIs(PINE).select(pair([.034, .058, .014], [.098, .132, .028]), vIs(CEDAR).select(pair([.030, .056, .020], [.066, .098, .030]), pair([.040, .062, .012], [.135, .165, .030])));
    const pigment = vFlower.greaterThan(.5).select(pair([.80, .56, .60], [.93, .76, .77]), vSpecies.greaterThan(1.5).and(vSpecies.lessThan(3.5)).select(seasonal, evergreen));
    const base = pigment.mul(sample.r.mul(1.25).add(.12)).mul(vShade.mul(.75).add(.25));
    const laden = smoothstep(.42, .72, vOut.y.mul(.72).add(uv().y.mul(.30)).add(sample.r.mul(.22)).sub(.28).add(vIs(CEDAR).select(float(.2), float(0)))).mul(smoothstep(.1, .75, U.snow.sub(vRandom.mul(.35)))).mul(smoothstep(.42, .72, vShade));
    material.colorNode = mix(base, vec3(.88, .86, .84), laden.mul(.92));
    // Mipmapped alpha is coverage: threshold it near by, dither it far away.
    const texel = fwidth(uv().x).max(fwidth(uv().y)).mul(512), grainy = hash2(floor(uv().mul(96)).add(floor(vRandom.mul(911))));
    material.opacityNode = sample.a; material.alphaTestNode = mix(float(.42), grainy.mul(.86).add(.07), smoothstep(1.4, 3.6, texel));
    material.roughnessNode = mix(needles.select(float(.62), float(.55)), .85, laden);
    const outward = normalize(vOut), face = vFace.mul(vFace.dot(outward).lessThan(0).select(float(-1), float(1)));
    material.normalNode = transformNormalToView(normalize(outward.add(face.mul(.45))));
    material.aoNode = vShade.mul(vShade).mul(.85).add(.15);
    material.thicknessColorNode = pigment.mul(sample.r.mul(.7).add(.5)).mul(laden.oneMinus()).mul(1.05);
    material.thicknessDistortionNode = float(.35); material.thicknessAmbientNode = float(.03); material.thicknessAttenuationNode = float(.62).mul(vShade);
    material.thicknessPowerNode = float(3.2); material.thicknessScaleNode = float(1.3);
    return material;
  };

  const group = new THREE.Group(); group.name = 'Leaves';
  passes.forEach(({ layer, reach }, k) => {
    const shape = geometry.clone(); if (gpu) shape.setIndirect(drawBuffer, k * 20);
    const mesh = new THREE.Mesh(shape, leafMaterial(read(k), reach));
    mesh.name = `Leaves ${k}`; mesh.count = count; mesh.frustumCulled = false; mesh.castShadow = shadows && (!gpu || layer === LAYER_SHADOW); mesh.receiveShadow = true; mesh.renderOrder = 1;
    mesh.layers.set(layer); group.add(mesh);
  });

  let culled = '';
  const matrix = new THREE.Matrix4(), frustum = new THREE.Frustum(), mirrored = new THREE.PerspectiveCamera(), flip = new THREE.Matrix4().makeScale(1, -1, 1).setPosition(0, 2 * POND, 0);
  return {
    mesh: group, count, rear, detail,
    update(camera, sun) {
      eye.value.setFromMatrixPosition(camera.matrixWorld);
      if (!gpu) return;
      camera.updateMatrixWorld();
      // The lists only depend on the view; wind moves the leaves in the vertex shader.
      sun.updateMatrixWorld(); sun.target.updateMatrixWorld(); sun.shadow.updateMatrices(sun);
      const light = sun.shadow.camera, state = [...light.matrixWorld.elements, light.right, ...camera.matrixWorld.elements, ...camera.projectionMatrix.elements, rear.value, detail.value].join();
      if (state === culled) return; culled = state;
      for (let pass = 0; pass < 3; pass++) {
        const source = pass === 2 ? light : camera;
        matrix.multiplyMatrices(source.projectionMatrix, source.matrixWorldInverse);
        if (pass === 1) matrix.multiply(flip);
        frustum.setFromProjectionMatrix(matrix, source.coordinateSystem);
        for (let k = 0; k < 4; k++) { const { normal, constant } = frustum.planes[k]; planes.array[pass * 4 + k].set(normal.x, normal.y, normal.z, constant); }
      }
      renderer.compute(reset); renderer.compute(cull);
    },
    // Instances drawn into the view, the pond's mirror and the shadow map.
    async visible() { if (!gpu) return [count]; const draws = new Uint32Array(await renderer.getArrayBufferAsync(drawBuffer)); return [draws[1], draws[6], draws[11]]; },
  };
}

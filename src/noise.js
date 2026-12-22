import * as THREE from 'three/webgpu';
import { Fn, abs, dot, float, floor, fract, hash, mix, sin, texture, uv, vec2, vec3 } from 'three/tsl';

export function randomGenerator(seed) {
  let value = seed >>> 0;
  return (min = 0, max = 1) => {
    value = (Math.imul(1664525, value) + 1013904223) >>> 0;
    // Discard the low bits, whose period is short.
    return min + (max - min) * ((value ^ (value >>> 15)) >>> 0) / 2 ** 32;
  };
}

// Tileable noise: R broad fbm, G fine fbm, B ridged, A white. Sampling one texture
// is far cheaper than evaluating procedural noise in every material.
function build(size = 256) {
  const random = randomGenerator(4711);
  const lattice = period => Float32Array.from({ length: period * period }, () => random());
  const octave = (grid, period, x, y) => {
    const fx = x * period / size, fy = y * period / size, ix = Math.floor(fx), iy = Math.floor(fy);
    const smooth = t => t * t * t * (t * (t * 6 - 15) + 10), u = smooth(fx - ix), v = smooth(fy - iy);
    const at = (a, b) => grid[(b % period) * period + a % period];
    return (at(ix, iy) * (1 - u) + at(ix + 1, iy) * u) * (1 - v) + (at(ix, iy + 1) * (1 - u) + at(ix + 1, iy + 1) * u) * v;
  };
  const periods = [4, 8, 16, 32, 64, 128], grids = periods.map(lattice), data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const n = grids.map((grid, i) => octave(grid, periods[i], x, y));
    const broad = n[0] * .5 + n[1] * .26 + n[2] * .14 + n[3] * .1;
    const fine = n[2] * .34 + n[3] * .28 + n[4] * .22 + n[5] * .16;
    const ridge = 1 - Math.abs(n[1] * 2 - 1) * .55 - Math.abs(n[2] * 2 - 1) * .3 - Math.abs(n[3] * 2 - 1) * .15;
    data.set([broad, fine, ridge, random()].map(v => Math.round(Math.min(1, Math.max(0, v)) * 255)), (y * size + x) * 4);
  }
  const map = new THREE.DataTexture(data, size, size);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.minFilter = THREE.LinearMipmapLinearFilter; map.magFilter = THREE.LinearFilter;
  map.generateMipmaps = true; map.anisotropy = 8; map.needsUpdate = true;
  return map;
}
export const noiseMap = build();
export const noise = coordinate => texture(noiseMap, coordinate);
export const noiseLevel = coordinate => texture(noiseMap, coordinate).level(0);

export const hash2 = p => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453));
export const hash3 = p => fract(sin(vec3(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)), dot(p, vec2(419.2, 371.9)))).mul(43758.5453));

// Project along the dominant axis, in metres.
export const planar = Fn(([p, n]) => {
  const a = abs(n), x = a.x.greaterThan(a.y).and(a.x.greaterThan(a.z)), y = a.y.greaterThan(a.z);
  return x.select(p.zy, y.select(p.xz, p.xy));
});

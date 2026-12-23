import * as THREE from 'three/webgpu';
import { Fn, If, abs, cameraPosition, clamp, dot, exp, float, floor, fract, length, max, mix, normalize, positionWorld, pow, reflector, sin, smoothstep, step, texture, vec2, vec3 } from 'three/tsl';
import { LAYER_LOD, LAYER_MIRROR, POND, U } from './state.js';
import { hash2, hash3, noise } from './noise.js';
import { shorePoints } from './shoreline.js';

const EXTENT = 130, CENTER = [0, 40];

// Distance to the shore and islands drives depth, turbidity and edge ripples.
function shoreMap(islands, size = 256) {
  const shore = shorePoints(160), data = new Uint8Array(size * size);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const x = (i / (size - 1) - .5) * EXTENT + CENTER[0], z = (j / (size - 1) - .5) * EXTENT + CENTER[1];
    let distance = Infinity, inside = false;
    for (let k = 0, l = shore.length - 1; k < shore.length; l = k++) {
      const [ax, az] = shore[l], [bx, bz] = shore[k], dx = bx - ax, dz = bz - az;
      const t = THREE.MathUtils.clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz), 0, 1);
      distance = Math.min(distance, Math.hypot(x - ax - dx * t, z - az - dz * t));
      if ((az > z) !== (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) inside = !inside;
    }
    for (const [ix, iz, sx, sz] of islands) distance = Math.min(distance, Math.max(0, Math.hypot((x - ix) / sx, (z - iz) / sz) - .93) * Math.min(sx, sz));
    data[j * size + i] = inside ? Math.min(255, distance / 10 * 255) : 0;
  }
  const map = new THREE.DataTexture(data, size, size, THREE.RedFormat);
  map.minFilter = map.magFilter = THREE.LinearFilter; map.needsUpdate = true;
  return map;
}

export function createWater(geometry, islands, { resolution, raining = true }) {
  const material = new THREE.MeshBasicNodeMaterial();
  const mirror = reflector({ resolutionScale: resolution, generateMipmaps: true, bounces: false });
  mirror.reflector.target.name = 'Pond mirror';
  const p = positionWorld.xz, view = cameraPosition.sub(positionWorld), distance = length(view), eye = normalize(view);
  const shore = texture(shoreMap(islands), p.sub(vec2(...CENTER)).div(EXTENT).add(.5)).r.mul(10);

  const slope = Fn(() => {
    const t = U.flow, rain = U.time.mul(.95), turned = (angle) => vec2(p.x.mul(Math.cos(angle)).sub(p.y.mul(Math.sin(angle))), p.x.mul(Math.sin(angle)).add(p.y.mul(Math.cos(angle)))), breeze = noise(p.mul(.013).add(vec2(t.mul(.004), t.mul(.0017)))).r;
    // Wind crosses the pond in patches, leaving mirror-still lanes between them.
    const patchy = smoothstep(.40, .68, breeze).mul(U.wind).mul(1.5).add(.09);
    const a = noise(turned(.62).mul(.097).add(vec2(t.mul(.0125), t.mul(.007)))).rg, b = noise(turned(-1.05).mul(.31).sub(vec2(t.mul(.017), t.mul(-.011)))).gr, c = noise(turned(2.2).mul(.83).add(vec2(t.mul(-.031), t.mul(.026)))).rg;
    const chop = a.sub(.5).mul(.034).add(b.sub(.5).mul(.034)).add(c.sub(.5).mul(.021)).mul(patchy);
    const lap = sin(shore.mul(7.5).add(t.mul(1.1))).mul(exp(shore.mul(-1.6))).mul(.006);
    const total = chop.add(vec2(lap)).toVar();
    if (raining) If(U.rain.greaterThan(.001), () => { for (let i = 0; i < 3; i++) {
      const scale = [1.35, 2.1, 3.3][i], grid = p.mul(scale).add(i * 17.3), cell = floor(grid), h = hash3(cell.add(floor(rain.add(hash2(cell)))).add(i * 5));
      const age = fract(rain.add(hash2(cell))), d = fract(grid).sub(h.xy.mul(.6).add(.2)), r = length(d);
      const ring = sin(r.sub(age.mul(.48)).mul(46)).mul(exp(r.sub(age.mul(.48)).abs().mul(-24))).mul(age.oneMinus());
      total.addAssign(d.div(max(r, .02)).mul(ring).mul(.10).mul(step(h.z, U.rain)));
    } });
    return total;
  })().toVar();
  const normal = normalize(vec3(slope.x.negate(), 1, slope.y.negate()));
  const facing = max(dot(eye, normal), .001), fresnel = pow(facing.oneMinus(), 5).mul(.98).add(.02);
  // Distortion shrinks with distance in screen space; distant ripples average to blur.
  const offset = slope.mul(vec2(1, 2.1)).mul(clamp(float(38).div(distance.add(14)), .35, 2.2));
  mirror.uvNode = mirror.uvNode.add(offset);
  const blur = clamp(length(slope).mul(42).add(U.rain.mul(1.6)).add(distance.mul(.004)), 0, 3.6);
  const reflected = mirror.level(blur).rgb.min(vec3(5));

  const depth = clamp(shore.mul(.42), .03, 1.5), path = depth.div(max(eye.y, .16));
  const bed = mix(vec3(.052, .050, .026), vec3(.10, .088, .052), noise(p.add(slope.mul(3)).mul(.5)).g);
  const light = U.lightColor.mul(max(U.lightDirection.y, 0)).mul(.32).add(U.ambient.mul(.9));
  const absorb = exp(vec3(1.55, .82, 1.32).mul(path.negate()));
  const turbid = mix(vec3(.018, .034, .017), vec3(.026, .054, .016), U.summer).mul(light).mul(1.25);
  const body = mix(turbid, bed.mul(light), absorb);
  const halfway = normalize(eye.add(U.lightDirection)), glint = pow(max(dot(halfway, normalize(vec3(slope.x.mul(-2.6), 1, slope.y.mul(-2.6)))), 0), 900).mul(9);
  // A skin of ice and snow gathers against still winter shores.
  const ice = smoothstep(.55, .0, shore.sub(noise(p.mul(.17)).g.mul(1.7)).add(.55)).mul(smoothstep(.55, 1, U.snow));
  material.colorNode = mix(mix(body, reflected, fresnel).add(U.lightColor.mul(glint)), vec3(.64, .70, .78).mul(light.mul(1.05)), ice.mul(.8));

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'Kyōkochi pond'; mesh.rotation.x = -Math.PI / 2; mesh.position.y = POND; mesh.add(mirror.target); mesh.renderOrder = 3;
  // While the view rests only the wind changes the mirror, so half the frames can reuse it.
  const reflect = mirror.reflector.updateBefore.bind(mirror.reflector), state = { hold: false };
  mirror.reflector.updateBefore = frame => state.hold && mirror.reflector.hasOutput ? undefined : reflect(frame);
  const getVirtualCamera = mirror.reflector.getVirtualCamera.bind(mirror.reflector);
  mirror.reflector.getVirtualCamera = camera => { const virtual = getVirtualCamera(camera); virtual.layers.set(0); virtual.layers.enable(LAYER_LOD); virtual.layers.enable(LAYER_MIRROR); return virtual; };
  return { mesh, mirror, normal, state };
}

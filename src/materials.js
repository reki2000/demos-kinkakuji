import * as THREE from 'three/webgpu';
import {
  Fn, abs, attribute, clamp, color, cos, cross, dot, exp, float, floor, fract, fwidth, max, min, mix, normalize,
  normalGeometry, normalWorldGeometry, normalWorld, positionGeometry, positionWorld, positionViewDirection, pow, select, sin, smoothstep, step, transformNormalToView, varying, vec2, vec3, vec4, cameraPosition,
} from 'three/tsl';
import { POND, U } from './state.js';
import { hash2, hash3, noise, noiseLevel, planar } from './noise.js';

const part = attribute('_part', 'vec4'), light = attribute('_light', 'vec4');
// Building vertices are baked to world space, so geometry coordinates stay valid
// for texturing and light transfer while the pieces themselves move.
const P = positionGeometry, N = normalize(varying(normalGeometry));

export const swayAngle = phase => {
  const gust = sin(U.flow.mul(.43).add(phase)).mul(.5).add(.5).mul(sin(U.flow.mul(.17).add(phase.mul(1.7))).mul(.5).add(.5));
  return sin(U.flow.mul(2.35).add(phase.mul(3.1))).mul(gust.mul(.8).add(.12)).mul(U.wind).mul(.42);
};

const buildingPosition = bell => Fn(() => {
  const p = P.toVar(), group = part.x.mul(255 / 32);
  if (bell) {
    const pivot = attribute('pivot', 'vec4'), a = swayAngle(pivot.w), d = p.sub(pivot.xyz);
    p.assign(pivot.xyz.add(vec3(d.x.mul(cos(a)).sub(d.y.mul(sin(a))), d.x.mul(sin(a)).add(d.y.mul(cos(a))), d.z)));
  }
  p.y.addAssign(U.lift.x.mul(step(.5, group)).add(U.lift.y.mul(step(1.5, group))).add(U.lift.z.mul(step(2.5, group))).add(U.lift.w.mul(step(3.5, group))));
  // Snow has thickness on roofs and railings.
  p.y.addAssign(smoothstep(.35, .8, normalGeometry.y).mul(light.w).mul(U.snow).mul(.045));
  const t = clamp(U.build.mul(1.22).sub(part.y).sub(part.z.mul(.05)).div(.17), 0, 1);
  const ease = t.oneMinus().pow(3);
  p.addAssign(vec3(part.z.sub(.5).mul(2.6), part.z.mul(3.2).add(2), fract(part.z.mul(7.3)).sub(.5).mul(2.6)).mul(ease));
  return select(t.lessThanEqual(0), vec3(0, -60, 0), p);
})();

const water = p => {
  const a = noise(p.mul(.36).add(vec2(U.flow.mul(.021), U.flow.mul(.013)))).g, b = noise(p.mul(.47).sub(vec2(U.flow.mul(.017), U.flow.mul(-.019)))).g;
  return pow(a.sub(b).abs().mul(5.2).oneMinus().max(0), 3);
};

// Reflected sunlight: follow the mirrored sun direction back down to the pond.
const caustics = Fn(() => {
  const l = U.lightDirection, reflected = vec3(l.x, l.y.negate(), l.z);
  const distance = P.y.sub(POND).div(max(l.y, .06)), hit = P.add(reflected.mul(distance));
  const facing = max(dot(N, reflected), 0), fresnel = pow(max(l.y, 0).oneMinus(), 5).mul(.9).add(.045);
  const focus = water(hit.xz).mul(2.6).add(.35);
  return U.lightColor.mul(facing.mul(fresnel).mul(focus).mul(smoothstep(.02, .22, light.y))).mul(U.rain.mul(.7).oneMinus());
})();

// Snow and rain are shared by every surface.
export function weathered(material, { base, roughness, metalness = float(0), up, exposure = float(1), coordinate, emissive = null, snowScale = 1 }) {
  const breakup = noise(coordinate.mul(.37)).g.sub(.5).mul(.7);
  const ragged = smoothstep(.12, .5, U.snow.mul(1.25).sub(noise(coordinate.mul(.11)).r.mul(.75)).add(up.sub(.7).mul(.4)));
  const snow = smoothstep(.28, .66, up.add(breakup)).mul(smoothstep(.18, .62, exposure)).mul(ragged).mul(snowScale);
  const wet = U.wet.mul(exposure.mul(.8).add(.2)).mul(snow.oneMinus());
  const sparkle = step(.988, hash2(floor(coordinate.mul(180)))).mul(.35);
  material.colorNode = mix(base.mul(mix(1, .62, wet.mul(metalness.oneMinus()))), vec3(.86, .87, .89).add(sparkle), snow);
  material.roughnessNode = mix(mix(roughness, .16, wet.mul(.75)), .82, snow);
  material.metalnessNode = metalness.mul(snow.oneMinus());
  if (emissive) material.emissiveNode = emissive.mul(snow.oneMinus());
  return snow;
}

const LEAF = .109;
function goldLeaf(material, tint, polish) {
  const uvLeaf = planar(P, N).div(LEAF), cell = floor(uvLeaf), f = fract(uvLeaf), h = hash3(cell);
  const width = max(fwidth(uvLeaf.x), fwidth(uvLeaf.y)), detail = smoothstep(.9, .15, width);
  const edge = min(min(f.x, f.x.oneMinus()), min(f.y, f.y.oneMinus()));
  // Leaves differ only faintly: stronger steps read as a checkerboard.
  // Overlaps are doubly thick and read brighter; the lap line itself is darker.
  const lap = smoothstep(.075, .055, edge).mul(detail), line = smoothstep(.012, .0, edge.sub(.058).abs()).mul(detail);
  const cloudy = noise(planar(P, N).mul(1.7)).g, broad = noise(planar(P, N).mul(.21)).r;
  // Lacquer shows through pinholes and worn edges.
  const wear = smoothstep(.70, .80, noise(planar(P, N).mul(5.3)).g.add(broad.mul(.12))).mul(detail).mul(.65);
  const gold = tint.mul(h.x.mul(.03).add(.93)).mul(cloudy.mul(.2).add(.9)).mul(lap.mul(.015).add(1)).mul(line.mul(.05).oneMinus());
  const base = mix(gold, vec3(.09, .022, .012), wear);
  const relief = max(detail, .4), tilt = h.xy.sub(.5).mul(.008).mul(relief).add(noise(planar(P, N).mul(.9)).rg.sub(.5).mul(.085).mul(relief));
  const t = normalize(cross(N, select(N.y.abs().greaterThan(.9), vec3(1, 0, 0), vec3(0, 1, 0)))), b = cross(N, t);
  const n = normalize(normalWorldGeometry.add(t.mul(tilt.x)).add(b.mul(tilt.y)));
  material.normalNode = transformNormalToView(n);
  return { base, roughness: clamp(float(polish).add(h.z.sub(.5).mul(.015)).add(cloudy.sub(.5).mul(.2)).add(wear.mul(.25)), .12, .85), metalness: wear.mul(.8).oneMinus() };
}

function grain(coordinate, tint, stretch, depth) {
  const n = noise(coordinate.mul(stretch)).g, fine = noise(coordinate.mul(stretch.mul(vec2(3.1, 2.3)))).b;
  return tint.mul(n.mul(depth).add(1 - depth * .5)).mul(fine.mul(.3).add(.82));
}

export function pavilionMaterial(source, environment, { bell = false } = {}) {
  const surface = source.userData.surface, name = source.name, base = source.color.clone();
  const material = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide });
  material.name = name; material.userData = { ...source.userData, trace: { color: base.clone(), roughness: source.roughness, metalness: source.metalness } };
  material.envNode = null; material.envMap = environment;
  const coordinate = planar(P, N), tint = vec3(base.r, base.g, base.b);
  let result;
  const gilded = surface === 'gold' && !/patina|recess|engraving|eyes|fusuma|shutters/.test(name);
  if (gilded) {
    const polished = /Phoenix|polished|bell/.test(name), leaf = polished ? new THREE.Color(1, .73, .31) : new THREE.Color(1, .675, .235);
    material.userData.trace = { color: leaf.clone(), roughness: polished ? .24 : .3, metalness: 1 };
    result = goldLeaf(material, vec3(leaf.r, leaf.g, leaf.b), polished ? .22 : .3);
  } else if (surface === 'gold') {
    result = { base: tint.mul(noise(coordinate.mul(1.3)).g.mul(.35).add(.83)), roughness: float(source.roughness), metalness: float(source.metalness) };
  } else if (surface === 'wood') {
    result = { base: grain(coordinate, tint, vec2(5.2, .42), .8), roughness: float(source.roughness).sub(noise(coordinate.mul(vec2(5, .4))).g.mul(.16)), metalness: float(0) };
  } else if (surface === 'roof') {
    // Kokera-buki: overlapping cypress shingles, roughly 3 cm exposed.
    const row = floor(P.y.mul(42)), column = floor(coordinate.x.mul(10.5).add(hash2(vec2(row, 3)))), h = hash2(vec2(column, row));
    const lichen = smoothstep(.56, .74, noise(P.xz.mul(.32)).g);
    result = { base: mix(tint.mul(h.mul(.7).add(.75)).mul(1.35), vec3(.075, .083, .048), lichen.mul(.4)), roughness: float(.86), metalness: float(0) };
  } else if (surface === 'stone') {
    const speck = noise(coordinate.mul(4.7)).a, n = noise(coordinate.mul(.8)).g;
    result = { base: tint.mul(n.mul(.8).add(.6)).mul(speck.mul(.3).add(.86)), roughness: float(.88), metalness: float(0) };
  } else {
    result = { base: tint.mul(noise(coordinate.mul(.7)).g.mul(.16).add(.93)), roughness: float(source.roughness), metalness: float(source.metalness) };
  }
  const openness = light.x, gold = light.z;
  // Bounce terms: warm interreflection between gilded faces, and the lit pond.
  const irradiance = U.lightColor.mul(max(U.lightDirection.y, .12).mul(.16)).add(U.ambient.mul(.34));
  const goldBounce = vec3(1, .66, .24).mul(irradiance).mul(gold).mul(gold.mul(.55).add(.12)).mul(U.hybrid.mul(source.metalness > .5 || gilded ? .8 : 0).oneMinus());
  const pondBounce = caustics.mul(1.15);
  let bounce = result.base.mul(goldBounce.add(pondBounce));
  if (name === 'Shoji paper' || /plaster/.test(name)) bounce = bounce.add(vec3(1, .56, .22).mul(U.illumination).mul(name === 'Shoji paper' ? .95 : .06));
  else if (gilded) bounce = bounce.add(result.base.mul(vec3(1.15, .74, .42)).mul(U.illumination).mul(smoothstep(12, 0, P.y).mul(.10).add(gold.mul(.22))));
  weathered(material, { ...result, up: N.y, exposure: light.w, coordinate, emissive: bounce });
  // The ray-traced mode replaces the environment on metals; snow on them still needs sky light.
  if (material.userData.trace.metalness > .5) material.emissiveNode = material.emissiveNode.add(material.colorNode.mul(material.metalnessNode.oneMinus()).mul(U.ambient).mul(U.hybrid));
  material.aoNode = openness.mul(.92).add(.08);
  // The exploded view opens the south wall of each storey onto its interior.
  const storey = part.x.mul(255 / 32).add(.5).floor(), inside = (index, low, high, front) => storey.equal(index).and(P.y.greaterThan(low)).and(P.y.lessThan(high)).and(P.z.greaterThan(front));
  const wall = inside(0, 1.5, 3.9, 1.9).or(inside(1, 4.4, 6.35, 1.9)).or(inside(3, 7.95, 9.75, 1.1));
  material.maskNode = wall.and(hash2(floor(coordinate.mul(60))).lessThan(U.cutaway)).not();
  material.positionNode = buildingPosition(bell);
  return material;
}

// Interior pieces share the same movement, with constant transfer attributes.
export function lacquerMaterial(environment, tint, roughness, metalness, glow = 0) {
  const material = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide });
  material.envMap = environment; material.positionNode = buildingPosition(false);
  const c = vec3(tint.r, tint.g, tint.b).mul(noise(planar(P, N).mul(.9)).g.mul(.25).add(.88));
  material.colorNode = c; material.roughnessNode = float(roughness); material.metalnessNode = float(metalness);
  material.aoNode = light.x; material.emissiveNode = c.mul(U.illumination.mul(.8).add(U.lift.x.mul(.045)).add(.02)).mul(glow);
  material.userData.trace = { color: tint.clone(), roughness, metalness };
  return material;
}

export function stoneMaterial() {
  const material = new THREE.MeshStandardNodeMaterial();
  const p = positionWorld, n = normalWorldGeometry, coordinate = planar(p, n);
  const grainy = noise(coordinate.mul(.9)), speck = noise(coordinate.mul(4.3)).a;
  const rock = mix(vec3(.105, .108, .10), vec3(.23, .22, .195), grainy.g).mul(speck.mul(.42).add(.78)).mul(attribute('color', 'vec3').r.mul(.6).add(.7));
  const moss = smoothstep(.45, .85, n.y.add(noise(coordinate.mul(.5)).r.sub(.45).mul(1.3))).mul(.88);
  const line = p.y.sub(POND), damp = smoothstep(.17, .03, line.add(grainy.r.sub(.5).mul(.12)));
  const base = mix(rock, mix(vec3(.045, .075, .015), vec3(.115, .155, .032), speck), moss).mul(mix(1, .34, damp));
  weathered(material, { base, roughness: mix(mix(.9, .97, moss), .24, damp), up: n.y, coordinate, snowScale: damp.oneMinus() });
  const bump = grainy.gb.sub(.5).mul(.55), t = normalize(cross(n, vec3(.31, .2, .93))), b = cross(n, t);
  material.normalNode = transformNormalToView(normalize(n.add(t.mul(bump.x)).add(b.mul(bump.y))));
  return material;
}

export function groundMaterial() {
  const material = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide });
  const p = positionWorld, uvw = p.xz, n = normalWorldGeometry;
  const broad = noise(uvw.mul(.037)), mid = noise(uvw.mul(.29)), fine = noise(uvw.mul(1.9)), grit = noise(uvw.mul(6.1)).a;
  const moss = mix(vec3(.026, .046, .010), vec3(.090, .115, .026), mid.g.mul(.65).add(fine.g.mul(.5)));
  const soil = mix(vec3(.05, .036, .021), vec3(.12, .088, .054), fine.g).mul(grit.mul(.4).add(.8));
  const mossy = smoothstep(.36, .56, broad.g.mul(.55).add(mid.r.mul(.5)));
  const line = p.y.sub(POND), damp = smoothstep(.22, .02, line);
  // Leaf litter follows the canopy: russet in autumn, pale petals in spring.
  const litter = step(mix(1, .57, max(U.falling, U.petals.mul(.72))), noise(uvw.mul(3.3)).a.mul(.55).add(mid.g.mul(.65)));
  const leaf = mix(mix(vec3(.55, .09, .018), vec3(.62, .30, .035), grit), vec3(.86, .66, .69), smoothstep(.2, .6, U.petals));
  const base = mix(mix(soil, moss, mossy), leaf, litter.mul(smoothstep(.25, .4, line))).mul(mix(1, .36, damp));
  // The eaves keep the platform and its drip line clear of snow.
  const beneath = smoothstep(1, -1.2, max(p.x.abs().sub(5.6), p.z.abs().sub(6.5)));
  weathered(material, { base, roughness: mix(float(.94), .26, damp), up: n.y, exposure: beneath.oneMinus(), coordinate: uvw, snowScale: smoothstep(.02, .16, line) });
  const bump = fine.gb.sub(.5).add(mid.gb.sub(.5)).mul(mix(.75, .3, U.snow));
  material.normalNode = transformNormalToView(normalize(n.add(vec3(bump.x, 0, bump.y))));
  return material;
}

// `each` colours whole crowns instead of patches of ground.
export function hillMaterial(each = false) {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 1 });
  const p = positionWorld, crown = noise(p.xz.mul(.014)), own = each ? varying(hash3(vec2(attribute('tree', 'float'), 7))) : null, clump = each ? own : noise(p.xz.mul(.052).add(p.y.mul(.02)));
  const texture = noise(p.xz.mul(.33).add(p.y.mul(.21)));
  const evergreen = mix(vec3(.018, .034, .012), vec3(.055, .082, .024), crown.g);
  const broadleaf = mix(mix(vec3(.10, .075, .058), vec3(.080, .15, .026), U.leaf), mix(vec3(.105, .026, .009), vec3(.15, .078, .016), clump.r), U.autumn.mul(U.leaf));
  const sakura = smoothstep(each ? .90 : .60, each ? .93 : .66, clump.g).mul(U.blossom);
  const base = mix(mix(evergreen, broadleaf, smoothstep(.55, .64, clump.r.mul(each ? .42 : .55).add(crown.r.mul(each ? .62 : .5)))), vec3(.66, .46, .49), sakura).mul(texture.g.mul(1.5).add(.2));
  material.normalNode = transformNormalToView(normalize(normalWorldGeometry.add(texture.rgb.sub(.5).mul(1.5))));
  material.colorNode = mix(base, vec3(.62, .66, .71), U.snow.mul(smoothstep(.40, .66, texture.g.add(normalWorldGeometry.y.mul(.16)))).mul(.8));
  return material;
}

export function barkMaterial() {
  const material = new THREE.MeshStandardNodeMaterial();
  const p = positionWorld, n = normalWorldGeometry, coordinate = planar(p, n), plates = noise(coordinate.mul(vec2(2.4, .9))), tint = attribute('color', 'vec3');
  weathered(material, { base: tint.mul(plates.g.mul(1.5).add(.25)).mul(plates.b.mul(.5).add(.6)), roughness: float(.93), up: n.y, coordinate, snowScale: 1 });
  const bump = plates.gb.sub(.5).mul(.9), t = normalize(cross(n, vec3(.2, .9, .3))), b = cross(n, t);
  material.normalNode = transformNormalToView(normalize(n.add(t.mul(bump.x)).add(b.mul(bump.y))));
  return material;
}

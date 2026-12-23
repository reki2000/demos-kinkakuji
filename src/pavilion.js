import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { LAYER_FULL, LAYER_LOD } from './state.js';
import { lacquerMaterial, pavilionMaterial, barkMaterial } from './materials.js';

// Decode quantized attributes and bake node transforms, so shaders, the ray tracer
// and CPU code all see one world-space coordinate system.
function worldGeometry(mesh) {
  const source = mesh.geometry, geometry = new THREE.BufferGeometry();
  for (const name of ['position', 'normal']) {
    const a = source.attributes[name], array = new Float32Array(a.count * 3);
    for (let i = 0; i < a.count; i++) { array[i * 3] = a.getX(i); array[i * 3 + 1] = a.getY(i); array[i * 3 + 2] = a.getZ(i); }
    geometry.setAttribute(name, new THREE.BufferAttribute(array, 3));
  }
  geometry.applyMatrix4(mesh.matrixWorld);
  for (const name of ['_light', '_part']) {
    const a = source.attributes[name], array = new Uint8Array(a.count * 4);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < 4; k++) array[i * 4 + k] = Math.round(a.getComponent(i, k) * 255);
    geometry.setAttribute(name, new THREE.BufferAttribute(array, 4, true));
  }
  geometry.setIndex(new THREE.BufferAttribute(source.index.array, 1));
  geometry.computeBoundingSphere(); geometry.boundingSphere.radius += 12;
  source.dispose();
  return geometry;
}

// Each wind bell swings about its hook: one pivot per eave corner, shared by the
// meshes that make up a bell so that its parts stay together.
function addPivots(geometries) {
  const corners = new Map(), key = (p, i) => `${p.getX(i) > 0}${p.getZ(i) > 0}${p.getY(i) > 7.8}`;
  for (const { attributes: { position: p } } of geometries) for (let i = 0; i < p.count; i++) {
    const c = corners.get(key(p, i)) ?? corners.set(key(p, i), { x: 0, z: 0, n: 0, top: -Infinity }).get(key(p, i));
    c.x += p.getX(i); c.z += p.getZ(i); c.n++; c.top = Math.max(c.top, p.getY(i));
  }
  let id = 0; for (const c of corners.values()) c.phase = id++ * 1.37;
  for (const geometry of geometries) {
    const p = geometry.attributes.position, pivot = new Float32Array(p.count * 4);
    for (let i = 0; i < p.count; i++) { const c = corners.get(key(p, i)); pivot.set([c.x / c.n, c.top, c.z / c.n, c.phase], i * 4); }
    geometry.setAttribute('pivot', new THREE.BufferAttribute(pivot, 4));
  }
}

export async function loadPavilion(buffer, environment, { lod = false } = {}) {
  const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
  const { scene } = await loader.parseAsync(buffer, ''); scene.updateMatrixWorld(true);
  const group = new THREE.Group(), gardens = { garden: new THREE.Group(), rearGarden: new THREE.Group() }, bark = barkMaterial();
  group.name = lod ? 'Pavilion LOD' : 'Pavilion';
  const meshes = [], bells = []; scene.traverse(o => { if (o.isMesh) meshes.push(o); });
  for (const mesh of meshes) {
    const category = /^(rearGarden|garden)/.exec(mesh.name)?.[1], geometry = worldGeometry(mesh), name = mesh.material.name;
    if (category) {
      // The new banks and moss replace the original flat planes.
      if (/soil|moss/.test(name)) { geometry.dispose(); continue; }
      const tint = /cedar/.test(name) ? [.185, .105, .072] : null;
      if (tint) geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(geometry.attributes.position.count * 3).map((_, i) => tint[i % 3]), 3));
      const result = new THREE.Mesh(geometry, tint ? bark : pavilionMaterial(mesh.material, null));
      result.name = mesh.name; result.castShadow = result.receiveShadow = true; gardens[category].add(result);
      continue;
    }
    const bell = /^Wind bell/.test(name);
    if (bell) bells.push(geometry);
    const result = new THREE.Mesh(geometry, pavilionMaterial(mesh.material, environment, { bell }));
    result.name = mesh.name; result.castShadow = lod; result.receiveShadow = true; result.userData.bell = bell;
    result.layers.set(lod ? LAYER_LOD : LAYER_FULL); group.add(result);
  }
  addPivots(bells);
  return { group, gardens };
}

// Simplified interiors, visible through open doors and in the exploded view. They
// convey each storey's character rather than reproduce the undisclosed fittings.
export function createInterior(environment) {
  const group = new THREE.Group(), parts = new Map(); group.name = 'Interior (approximation)';
  const add = (kind, storey, geometry, ambient = .7) => {
    const g = geometry.index ? geometry.toNonIndexed() : geometry, n = g.attributes.position.count; g.deleteAttribute('uv');
    g.computeBoundingBox(); const order = (g.boundingBox.min.y + .4) / 13;
    const light = new Uint8Array(n * 4), part = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) { light.set([ambient * 255, 0, storey === 3 ? 90 : 30, 0], i * 4); part.set([storey * 32, order * 255, 128, 0], i * 4); }
    g.setAttribute('_light', new THREE.BufferAttribute(light, 4, true)); g.setAttribute('_part', new THREE.BufferAttribute(part, 4, true));
    (parts.get(kind) ?? parts.set(kind, []).get(kind)).push(g);
  };
  const box = (kind, storey, w, h, d, x, y, z) => add(kind, storey, new THREE.BoxGeometry(w, h, d).translate(x, y, z));
  const figure = (kind, storey, x, y, z, s) => {
    // Seated figure: robe over crossed legs, torso, shoulders, head and topknot.
    const profile = [[0, 0], [.50, .02], [.54, .11], [.44, .23], [.27, .30], [.235, .45], [.27, .62], [.25, .71], [.10, .77], [.078, .82]];
    const place = g => g.rotateY(0).scale(s, s, s).translate(x, y, z);
    add(kind, storey, place(new THREE.LatheGeometry(profile.map(p => new THREE.Vector2(...p)), 32).scale(1, 1, .74)));
    add(kind, storey, place(new THREE.SphereGeometry(.128, 24, 18).scale(.92, 1.16, .96).translate(0, .93, .02)));
    add(kind, storey, place(new THREE.SphereGeometry(.062, 16, 12).translate(0, 1.075, 0)));
    for (const side of [-1, 1]) add(kind, storey, place(new THREE.CapsuleGeometry(.062, .32, 6, 12).rotateZ(side * .32).rotateX(-.35).translate(side * .265, .50, .09)));
    add(kind, storey, place(new THREE.SphereGeometry(.12, 16, 10).scale(1.5, .42, .8).translate(0, .31, .30)));
    add(kind, storey, place(new THREE.TorusGeometry(.30, .014, 8, 48).translate(0, .93, -.13)));
  };
  const lotus = (kind, storey, x, y, z, s) => {
    add(kind, storey, new THREE.CylinderGeometry(.62 * s, .70 * s, .10 * s, 8).translate(x, y + .05 * s, z));
    for (let ring = 0; ring < 2; ring++) for (let i = 0; i < 14; i++) {
      const petal = new THREE.SphereGeometry(.13 * s, 10, 8).scale(.75, 1, .34).rotateX(.55 + ring * .5).translate(0, .20 * s - ring * .05 * s, .52 * s).rotateY((i + ring * .5) / 14 * Math.PI * 2);
      add(kind, storey, petal.translate(x, y, z));
    }
  };
  // First storey, Hōsui-in: timber floor, a low altar, seated Buddha and Yoshimitsu.
  box('timber', 0, 8.4, .06, 8.0, 0, 1.22, -.2); box('timber', 0, 5.4, .42, 1.3, -.1, 1.46, -2.7); box('gold', 0, 5.0, 2.1, .04, -.1, 2.7, -3.42);
  lotus('gold', 0, -.6, 1.67, -2.7, .72); figure('gold', 0, -.6, 1.84, -2.7, .92); box('timber', 0, .9, .16, .8, 1.5, 1.75, -2.65); figure('robe', 0, 1.5, 1.83, -2.65, .72);
  // Second storey, Chōon-dō: lacquered floor, Kannon in a cave niche, four guardians.
  box('lacquer', 1, 8.2, .06, 8.0, 0, 4.12, -.1); box('lacquer', 1, 2.1, .5, 1.5, 0, 4.40, -2.6);
  const niche = new THREE.TorusGeometry(.93, .24, 10, 40, Math.PI).translate(0, 4.68, -2.95); add('robe', 1, niche); lotus('gold', 1, 0, 4.65, -2.6, .55); figure('gold', 1, 0, 4.80, -2.6, .78);
  for (const [x, z] of [[-1.7, -1.7], [1.7, -1.7], [-1.7, -3.2], [1.7, -3.2]]) {
    add('robe', 1, new THREE.LatheGeometry([[0, 0], [.24, 0], [.19, .30], [.15, .55], [.23, .80], [.20, .95], [.06, 1.02]].map(p => new THREE.Vector2(...p)), 20).translate(x, 4.18, z)); add('robe', 1, new THREE.SphereGeometry(.1, 16, 12).translate(x, 5.31, z)); add('gold', 1, new THREE.CylinderGeometry(.012, .012, 1.6, 8).translate(x + .28, 4.98, z + .08));
  }
  // Third storey, Kukkyō-chō: mirror-black floor and a reliquary among gilded walls.
  box('mirror', 3, 4.55, .05, 4.55, 0, 7.72, 0); box('lacquer', 3, .95, .42, .95, 0, 7.95, -.55);
  add('gold', 3, new THREE.CylinderGeometry(.20, .25, .13, 32).translate(0, 8.22, -.55)); add('gold', 3, new THREE.SphereGeometry(.20, 32, 20).scale(1, .94, 1).translate(0, 8.44, -.55)); add('gold', 3, new THREE.CylinderGeometry(.32, .36, .03, 4).rotateY(Math.PI / 4).translate(0, 8.66, -.55)); add('gold', 3, new THREE.ConeGeometry(.045, .40, 16).translate(0, 8.88, -.55));
  const kinds = {
    timber: lacquerMaterial(environment, new THREE.Color(.135, .070, .032), .42, 0), lacquer: lacquerMaterial(environment, new THREE.Color(.014, .010, .009), .16, 0),
    mirror: lacquerMaterial(environment, new THREE.Color(.007, .006, .006), .045, 0), gold: lacquerMaterial(environment, new THREE.Color(.95, .57, .17), .3, 1, 1), robe: lacquerMaterial(environment, new THREE.Color(.105, .055, .034), .5, .1, 1),
  };
  for (const [kind, list] of parts) { const mesh = new THREE.Mesh(mergeGeometries(list), kinds[kind]); mesh.name = `Interior ${kind}`; mesh.receiveShadow = true; mesh.frustumCulled = false; group.add(mesh); }
  return group;
}

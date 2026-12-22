// Bakes time-independent light transfer and part metadata into the pavilion GLB,
// and writes a simplified copy used for first paint, reflections and mobile.
//   _light = [openness, water visibility, gold visibility, exposure to falling snow]
//   _part  = [storey group / 8, construction order, random, 0]
// The transfer terms are multiplied by the current sun and sky at runtime, so one
// bake is valid for every hour and season.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import { MeshBVH, SAH } from 'three-mesh-bvh';
import { NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { shorePoints } from '../src/shoreline.js';

const RAYS = 96, MAX_DISTANCE = 9, POND = -0.115;

if (!isMainThread) {
  const { positions, gold, points, start, end, out } = workerData;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const bvh = new MeshBVH(geometry, { strategy: SAH, targetLeafSize: 8, indirect: true });
  const shore = shorePoints(120);
  const inPond = (x, z) => {
    let inside = false;
    for (let i = 0, j = shore.length - 1; i < shore.length; j = i++) {
      const a = shore[i], b = shore[j];
      if ((a[1] > z) !== (b[1] > z) && x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    return inside;
  };
  const ray = new THREE.Ray(), n = new THREE.Vector3(), t = new THREE.Vector3(), b = new THREE.Vector3();
  for (let i = start; i < end; i++) {
    const o = i * 6;
    n.set(points[o + 3], points[o + 4], points[o + 5]);
    if (n.lengthSq() < .1) n.set(0, 1, 0);
    n.normalize();
    t.set(Math.abs(n.y) > .9 ? 1 : 0, Math.abs(n.y) > .9 ? 0 : 1, 0).cross(n).normalize();
    b.crossVectors(n, t);
    ray.origin.set(points[o], points[o + 1], points[o + 2]).addScaledVector(n, .006);
    let open = 0, water = 0, golden = 0, exposed = 0;
    const spin = (i * .618034) % 1;
    for (let k = 0; k < RAYS; k++) {
      const u = (k + .5) / RAYS, phi = 2 * Math.PI * ((k * .618034 + spin) % 1), r = Math.sqrt(u);
      ray.direction.set(0, 0, 0).addScaledVector(t, r * Math.cos(phi)).addScaledVector(b, r * Math.sin(phi)).addScaledVector(n, Math.sqrt(1 - u));
      const hit = bvh.raycastFirst(ray, THREE.DoubleSide, 0, MAX_DISTANCE);
      if (hit) { if (gold[hit.faceIndex]) golden++; continue; }
      open++;
      if (ray.direction.y < -.02) {
        const d = (POND - ray.origin.y) / ray.direction.y;
        if (inPond(ray.origin.x + ray.direction.x * d, ray.origin.z + ray.direction.z * d)) water++;
      }
    }
    if (n.y > -.15) for (let k = 0; k < 12; k++) {
      const u = (k + .5) / 12 * .16, phi = 2 * Math.PI * ((k * .618034 + spin) % 1);
      ray.direction.set(Math.sqrt(u) * Math.cos(phi), Math.sqrt(1 - u), Math.sqrt(u) * Math.sin(phi));
      if (!bvh.raycastFirst(ray, THREE.DoubleSide, 0, 14)) exposed++;
    }
    out[i * 4] = Math.round(open / RAYS * 255); out[i * 4 + 1] = Math.round(water / RAYS * 255);
    out[i * 4 + 2] = Math.round(golden / RAYS * 255); out[i * 4 + 3] = Math.round(exposed / 12 * 255);
  }
  parentPort.postMessage('done');
} else {
  const base = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
  const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization])
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
  const source = path.join(base, 'assets/kinkakuji.glb');
  const document = await io.read(source);
  const entries = [], matrix = new THREE.Matrix4(), normalMatrix = new THREE.Matrix3(), v = new THREE.Vector3();
  let vertexTotal = 0, triangleTotal = 0;
  for (const node of document.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    for (const primitive of mesh.listPrimitives()) {
      const p = primitive.getAttribute('POSITION'), nrm = primitive.getAttribute('NORMAL'), index = primitive.getIndices();
      const count = p.getCount(), world = new Float32Array(count * 6), e = [];
      matrix.fromArray(node.getWorldMatrix()); normalMatrix.getNormalMatrix(matrix);
      for (let i = 0; i < count; i++) {
        v.fromArray(p.getElement(i, e)).applyMatrix4(matrix).toArray(world, i * 6);
        v.fromArray(nrm.getElement(i, e)).applyNormalMatrix(normalMatrix).toArray(world, i * 6 + 3);
      }
      entries.push({ node, primitive, world, count, index: Uint32Array.from(index.getArray()), pavilion: node.getName().startsWith('pavilion'), gold: primitive.getMaterial().getExtras().surface === 'gold' });
      vertexTotal += count; triangleTotal += index.getCount() / 3;
    }
  }

  // Connected pieces: the original Blender objects survive as disjoint shells.
  const storey = y => y < 3.95 ? 0 : y < 6.28 ? 1 : y < 7.55 ? 2 : y < 9.28 ? 3 : 4;
  for (const entry of entries) {
    const { world, count, index } = entry, parent = new Int32Array(count).map((_, i) => i);
    const find = x => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x; };
    const seen = new Map();
    for (let i = 0; i < count; i++) {
      const key = `${Math.round(world[i * 6] * 2000)},${Math.round(world[i * 6 + 1] * 2000)},${Math.round(world[i * 6 + 2] * 2000)}`;
      if (seen.has(key)) parent[find(i)] = find(seen.get(key)); else seen.set(key, i);
    }
    for (let i = 0; i < index.length; i += 3) { parent[find(index[i + 1])] = find(index[i]); parent[find(index[i + 2])] = find(index[i]); }
    const bounds = new Map();
    for (let i = 0; i < count; i++) {
      const id = find(i), y = world[i * 6 + 1];
      const b = bounds.get(id) ?? bounds.set(id, [Infinity, -Infinity, world[i * 6], world[i * 6 + 2]]).get(id);
      b[0] = Math.min(b[0], y); b[1] = Math.max(b[1], y);
    }
    entry.part = new Uint8Array(count * 4);
    for (let i = 0; i < count; i++) {
      const [low, high, x, z] = bounds.get(find(i)), y = world[i * 6 + 1];
      // Through-posts stretch between storeys when the building is opened.
      const through = high - low > 3 && low < 2;
      const group = storey(through ? y : (low + high) / 2);
      const random = Math.abs(Math.sin(x * 127.1 + z * 311.7 + low * 74.7) * 43758.5453) % 1;
      const order = THREE.MathUtils.clamp((low + .4) / 13, 0, 1);
      entry.part.set([group * 32, Math.round(order * 255), Math.round(random * 255), 0], i * 4);
    }
  }

  const occluders = entries.filter(e => e.pavilion);
  const triangles = occluders.reduce((n, e) => n + e.index.length / 3, 0);
  const positions = new Float32Array(new SharedArrayBuffer(triangles * 36)), goldFaces = new Uint8Array(new SharedArrayBuffer(triangles));
  let face = 0;
  for (const e of occluders) for (let i = 0; i < e.index.length; i += 3, face++) {
    for (let k = 0; k < 3; k++) positions.set(e.world.subarray(e.index[i + k] * 6, e.index[i + k] * 6 + 3), face * 9 + k * 3);
    goldFaces[face] = e.gold ? 1 : 0;
  }
  const points = new Float32Array(new SharedArrayBuffer(vertexTotal * 24)), out = new Uint8Array(new SharedArrayBuffer(vertexTotal * 4));
  let cursor = 0;
  for (const e of entries) { points.set(e.world, cursor * 6); e.offset = cursor; cursor += e.count; }
  const workers = os.availableParallelism(), started = Date.now();
  // Interleave small ranges so detailed parts are shared between workers.
  await Promise.all(Array.from({ length: workers }, (_, i) => new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { positions, gold: goldFaces, points, out, start: Math.floor(vertexTotal * i / workers), end: Math.floor(vertexTotal * (i + 1) / workers) } });
    worker.on('message', resolve); worker.on('error', reject);
  })));
  console.log(`Baked ${vertexTotal} vertices × ${RAYS} rays in ${((Date.now() - started) / 1000).toFixed(1)} s`);

  const buffer = document.getRoot().listBuffers()[0];
  const setAttribute = (primitive, name, array) => {
    const accessor = primitive.getAttribute(name) ?? document.createAccessor(name).setBuffer(buffer);
    accessor.setType('VEC4').setNormalized(true).setArray(array); primitive.setAttribute(name, accessor);
  };
  for (const e of entries) {
    setAttribute(e.primitive, '_LIGHT', out.slice(e.offset * 4, (e.offset + e.count) * 4));
    setAttribute(e.primitive, '_PART', e.part);
  }
  document.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  await io.write(source, document);

  // Simplify with sloppy fallback for the many small, already coarse shells.
  let simplified = 0;
  for (const e of entries) {
    if (!e.pavilion) continue;
    const xyz = new Float32Array(e.count * 3), weld = new Uint32Array(e.count), first = new Map();
    for (let i = 0; i < e.count; i++) {
      xyz.set(e.world.subarray(i * 6, i * 6 + 3), i * 3);
      const key = Array.from(e.world.subarray(i * 6, i * 6 + 3), n => Math.round(n * 4000)).join();
      if (!first.has(key)) first.set(key, i);
      weld[i] = first.get(key);
    }
    const welded = e.index.map(i => weld[i]);
    const target = Math.max(36, Math.floor(e.index.length * .08 / 3) * 3);
    const span = 13;
    let [index] = MeshoptSimplifier.simplify(welded, xyz, 3, target, .022 / span);
    // Pieces smaller than a few centimetres are invisible at LOD distance.
    const parent = new Int32Array(e.count).map((_, i) => i), find = x => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x; };
    for (let i = 0; i < welded.length; i += 3) { parent[find(welded[i + 1])] = find(welded[i]); parent[find(welded[i + 2])] = find(welded[i]); }
    const size = new Map();
    for (let i = 0; i < e.count; i++) {
      if (weld[i] !== i) continue;
      const id = find(i), b = size.get(id) ?? size.set(id, [9e9, 9e9, 9e9, -9e9, -9e9, -9e9]).get(id);
      for (let k = 0; k < 3; k++) { b[k] = Math.min(b[k], xyz[i * 3 + k]); b[k + 3] = Math.max(b[k + 3], xyz[i * 3 + k]); }
    }
    const keep = [];
    for (let i = 0; i < index.length; i += 3) {
      const b = size.get(find(index[i]));
      if (Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) > .11) keep.push(index[i], index[i + 1], index[i + 2]);
    }
    index = new Uint32Array(keep.length ? keep : index.slice(0, 3));
    // Compact vertices; split normals are dropped by welding, so shade per face group.
    const remap = new Map(), order = [];
    const compact = index.map(i => { if (!remap.has(i)) { remap.set(i, order.length); order.push(i); } return remap.get(i); });
    for (const semantic of e.primitive.listSemantics()) {
      const a = e.primitive.getAttribute(semantic), size = a.getElementSize(), from = a.getArray(), to = new from.constructor(order.length * size);
      order.forEach((i, j) => to.set(from.subarray(i * size, (i + 1) * size), j * size));
      e.primitive.setAttribute(semantic, document.createAccessor(semantic).setBuffer(buffer).setType(a.getType()).setNormalized(a.getNormalized()).setArray(to));
    }
    e.primitive.setIndices(document.createAccessor('lod index').setBuffer(buffer).setType('SCALAR').setArray(order.length < 65536 ? Uint16Array.from(compact) : compact));
    simplified += compact.length / 3;
  }
  for (const node of document.getRoot().listNodes()) if (node.getMesh() && !node.getName().startsWith('pavilion')) node.dispose();
  const { prune } = await import('@gltf-transform/functions');
  await document.transform(prune({ keepAttributes: true }));
  const lod = path.join(base, 'assets/kinkakuji-lod.glb');
  await io.write(lod, document);
  console.log(`LOD ${Math.round(simplified)} of ${triangleTotal} triangles`);
  for (const file of [source, lod]) console.log(path.basename(file), (await fs.stat(file)).size, 'bytes');
}

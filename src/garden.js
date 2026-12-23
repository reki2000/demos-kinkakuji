import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { shorePoints } from './shoreline.js';
import { randomGenerator } from './noise.js';
import { POND } from './state.js';
import { barkMaterial, groundMaterial, hillMaterial, stoneMaterial } from './materials.js';
import { CEDAR, EVERGREEN, Grove, MAPLE, SAKURA } from './vegetation.js';

export const gardenCamera = { id: 'garden', label: '庭園', en: 'Garden', position: [64, 22, 95], target: [-3, 1.5, 18], fov: 41 };
// Centre, radii and height. Ashihara-jima is the largest; the rest are rock islets.
export const ISLANDS = [[19, 13, 5.5, 3.5, 1.25], [-13, 15, 2.2, 1.5, .65], [-22, 38, 4.6, 2.8, .88]];

export function createGarden(foliage, { density = 1 } = {}) {
  const random = randomGenerator(3857), shore = shorePoints(120), grove = new Grove(77), group = new THREE.Group();
  group.name = 'Garden';
  const waterGeometry = new THREE.ShapeGeometry(new THREE.Shape(shore.map(([x, z]) => new THREE.Vector2(x, -z))));

  // Banks: rings that leave the water, then rise gently into the wood.
  const rings = [[.965, -.42], [.992, -.10], [1.012, .10], [1.035, .20], [1.07, .30], [1.13, .42], [1.24, .62], [1.5, 1.15], [1.95, 1.9], [2.7, 3.2]];
  const positions = [], indices = [];
  rings.forEach(([scale, height], ring) => shore.forEach(([x, z], i) => {
    const wobble = ring < 2 ? 0 : (Math.sin(i * .41) * .4 + Math.sin(i * 1.13) * .3 + random(-.3, .3)) * Math.min(.32, height * .35);
    let y = POND + height + wobble; const px = x * scale, pz = 39 + (z - 39) * scale;
    // Keep the bank below the pavilion's own terrace.
    if (Math.abs(px) < 12 && pz < 6 && pz > -13) y = Math.min(y, POND + .13);
    positions.push(px, y, pz);
    if (ring === rings.length - 1) return;
    const a = ring * shore.length + i, b = ring * shore.length + (i + 1) % shore.length;
    indices.push(a, b, a + shore.length, b, b + shore.length, a + shore.length);
  }));
  const bankGeometry = new THREE.BufferGeometry();
  bankGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3)); bankGeometry.setIndex(indices); bankGeometry.computeVertexNormals();
  const ground = groundMaterial(), bank = new THREE.Mesh(bankGeometry, ground);
  bank.name = 'Pond banks'; bank.renderOrder = 2; bank.receiveShadow = true; group.add(bank);

  const stoneShape = new THREE.IcosahedronGeometry(1, 5), stones = [], point = new THREE.Vector3();
  const stone = (x, y, z, sx, sy, sz, tone = 1) => {
    const geometry = stoneShape.clone(), p = geometry.attributes.position, phase = random(0, 99), color = new Float32Array(p.count * 3).fill(tone);
    const cuts = Array.from({ length: 7 }, () => { const n = new THREE.Vector3(random(-1, 1), random(-.5, 1), random(-1, 1)).normalize(); return [n, random(.68, .94)]; });
    for (let i = 0; i < p.count; i++) {
      point.fromBufferAttribute(p, i);
      // Planar fractures, softened by weathering.
      for (const [n, d] of cuts) { const over = point.dot(n) - d; if (over > 0) point.addScaledVector(n, -over * .88); }
      const f = 1 + .05 * Math.sin(point.x * 7 + phase) * Math.cos(point.y * 6 + point.z * 5) + .022 * Math.sin(point.x * 17 + point.z * 19 + phase);
      p.setXYZ(i, point.x * f, point.y * f, point.z * f);
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(color, 3)); geometry.deleteAttribute('uv');
    geometry.scale(sx, sy, sz).rotateY(random(0, 6.28)).translate(x, y, z); geometry.computeVertexNormals(); stones.push(geometry);
  };

  const mounds = [];
  for (const [x, z, sx, sz, height] of ISLANDS) {
    const mound = new THREE.SphereGeometry(1, 40, 14, 0, Math.PI * 2, 0, Math.PI / 2), p = mound.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const a = Math.atan2(p.getZ(i), p.getX(i)), r = 1 + .10 * Math.sin(a * 3 + x) + .06 * Math.sin(a * 7);
      p.setXYZ(i, p.getX(i) * sx * r, (p.getY(i) + .04 * Math.sin(p.getX(i) * 8 + p.getZ(i) * 6)) * height - .22, p.getZ(i) * sz * r);
    }
    mound.translate(x, POND, z); mound.computeVertexNormals(); mound.deleteAttribute('uv'); mounds.push(mound);
    const count = Math.round((sx + sz) * 2.5);
    for (let i = 0; i < count; i++) {
      const a = i / count * Math.PI * 2 + random(-.12, .12), size = random(.28, .72) * Math.min(1.1, sx / 3.4);
      stone(x + Math.cos(a) * sx * 1.0, POND + size * .22, z + Math.sin(a) * sz * 1.0, size * random(1, 1.5), size * random(.8, 1.35), size * random(.8, 1.2), random(.4, 1));
    }
    grove.pine(x - sx * .2, POND + height * .72, z, 2.7 + height, 0, { density, garden: true, lean: random(-.3, .3) });
    if (sx > 4) { grove.pine(x + sx * .42, POND + height * .6, z - sz * .2, 2.0 + height * .7, 0, { density, garden: true, lean: .28 }); grove.pine(x + sx * .05, POND + height * .7, z + sz * .42, 1.7, 0, { density, garden: true, lean: -.2 }); }
  }
  const mound = new THREE.Mesh(mergeGeometries(mounds), ground); mound.receiveShadow = true; mound.castShadow = true; mound.name = 'Islands'; group.add(mound);

  shore.forEach(([x, z], i) => {
    for (let k = 0; k < 2; k++) {
      if (random() < .3 || Math.abs(x) < 8 && z < 4) continue;
      const size = random(.22, .74), along = random(-.8, .8), scale = .996;
      stone(x * scale + along, POND + random(-.03, .12), 39 + (z - 39) * scale + along * .4, size * random(1, 1.6), size * random(.55, .95), size, random(.35, 1));
    }
  });
  // Yodomari-ishi: a line of mooring stones in front of the pavilion.
  for (let i = 0; i < 4; i++) stone(6.4 + i * 2.3, POND + .03, 9.4 + i * .35, random(.3, .45), random(.22, .34), random(.28, .4), random(.5, .9));
  const stoneMesh = new THREE.Mesh(mergeGeometries(stones), stoneMaterial()); stoneMesh.castShadow = stoneMesh.receiveShadow = true; stoneMesh.name = 'Stones'; group.add(stoneMesh);
  stones.forEach(g => g.dispose());

  // Wood behind the pavilion: red pines and evergreen oaks with maples at the edge.
  const bankHeight = scale => { let i = 1; while (i < rings.length - 1 && rings[i][0] < scale) i++; const [a, b] = [rings[i - 1], rings[i]]; return POND + a[1] + (b[1] - a[1]) * THREE.MathUtils.clamp((scale - a[0]) / (b[0] - a[0]), 0, 1); };
  for (let row = 0; row < 4; row++) for (let i = 0; i < 17; i++) {
    const x = (i - 8) * 5.4 + random(-2, 2), z = -19 - row * 9.5 + random(-2.6, 2.6), y = bankHeight((39 - z) / 48) - .1, pick = random(), d = density * (row > 1 ? .7 : 1);
    if (row === 0 && Math.abs(x) < 7) continue;
    const h = random(7, 10.5) + row * 2.4;
    if (row < 2 && pick < (row ? .4 : .8)) grove.broad(x, y, z, random(5.4, 8.6), pick < .24 ? SAKURA : MAPLE, 1, d);
    else if (pick < (row ? .55 : .9)) grove.pine(x, y, z, h * 1.12, 1, { density: d });
    else if (pick < .68) grove.cedar(x, y, z, h * 1.3, 1, d);
    else if (pick < .78 && row < 3) grove.broad(x, y, z, h * .88, MAPLE, 1, d);
    else grove.broad(x, y, z, h, EVERGREEN, 1, d);
  }
  // Low trees at the flanks continue the woodland around the visible coves.
  for (const side of [-1, 1]) {
    const flank = shore.filter(([x, z]) => Math.sign(x) === side && Math.abs(x) > 25 && z > 0 && z < (side < 0 ? 78 : 62));
    flank.forEach(([x, z], i) => {
      const near = i % 2 === 0, scale = near ? random(1.09, 1.2) : random(1.3, 1.62), y = bankHeight(scale) - .1, pick = random(), px = x * scale, pz = 39 + (z - 39) * scale;
      if (near && pick < .26) grove.pine(px, y, pz, random(3.4, 5.6), 0, { density, garden: true });
      else if (pick < .52) grove.broad(px, y, pz, near ? random(3.8, 5.8) : random(6, 8), MAPLE, 0, density * .8);
      else if (pick < .66) grove.broad(px, y, pz, near ? random(4.2, 6.2) : random(6, 8), SAKURA, 0, density * .8);
      else if (pick < .80) grove.pine(px, y, pz, random(7, 10), 0, { density: density * .75 });
      else grove.broad(px, y, pz, random(6, 9.5), EVERGREEN, 0, density * .8);
    });
  }
  // Maples and cherries leaning over the water beside the pavilion.
  for (const [x, z, h, kind] of [[-19, -9.5, 5.6, MAPLE], [-24, -6, 6.4, SAKURA], [-30, -4.5, 5.4, MAPLE], [13.5, -10.5, 5.8, MAPLE], [19, -8.5, 6.6, SAKURA], [25, -6.5, 5.4, MAPLE], [32, -2, 6.2, MAPLE], [38, 3.5, 5.6, SAKURA], [-11, -14, 6.8, MAPLE], [10, -15, 7, MAPLE]]) grove.broad(x, POND + .3, z, h, kind, 1, density);
  // A deeper belt closes the view around the pond, leaving the south-east approach open.
  shore.forEach(([x, z], i) => {
    if (z < -6 || x > 12 && z > 56 || z > 84) return;
    for (let row = 0; row < 3; row++) {
      if (random() < .12) continue;
      const scale = 1.3 + row * .24 + random(-.08, .08), y = bankHeight(scale) - .1, px = x * scale + random(-1.5, 1.5), pz = 39 + (z - 39) * scale + random(-1.5, 1.5), pick = random(), d = density * (row ? .42 : .55);
      if (pick < .24) grove.pine(px, y, pz, random(8, 11) + row, 0, { density: d });
      else if (pick < .36) grove.cedar(px, y, pz, random(9, 13) + row, 0, d);
      else if (pick < (row ? .46 : .60)) grove.broad(px, y, pz, random(5.5, 8), MAPLE, 0, d);
      else if (pick < (row ? .52 : .74)) grove.broad(px, y, pz, random(5.5, 7.5), SAKURA, 0, d);
      else grove.broad(px, y, pz, random(7, 10) + row, EVERGREEN, 0, d);
    }
  });
  // Woods beyond the front viewpoints, seen when looking back from the rear.
  for (let i = 0; i < 110; i++) {
    const x = random(-75, 120), z = random(104, 124), pick = random(), d = density * .34;
    if (pick < .3) grove.pine(x, .5, z, random(10, 15), 0, { density: d }); else if (pick < .5) grove.cedar(x, .5, z, random(12, 17), 0, d);
    else grove.broad(x, .5, z, random(8, 13), pick < .62 ? MAPLE : pick < .70 ? SAKURA : EVERGREEN, 0, d);
  }
  for (const entry of foliage) grove.authored(entry.matrices, entry.category === 'garden' ? 1 : 2, Math.max(3, Math.round(9 * density)));

  const bark = barkMaterial(), [wood, northWood] = [0, 1].map(id => {
    const mesh = new THREE.Mesh(grove.woodGeometry(id), bark);
    mesh.castShadow = mesh.receiveShadow = true; mesh.name = `Trunks and branches ${id}`; group.add(mesh); return mesh;
  });

  // Distant hills, with Kinugasa-yama to the north-west.
  const hill = new THREE.PlaneGeometry(1, 1, 900, 22), hp = hill.attributes.position;
  for (let i = 0; i < hp.count; i++) {
    const a = (hp.getX(i) + .5) * Math.PI * 2, t = hp.getY(i) + .5, r = 118 + t * 250;
    const peak = 26 * Math.exp(-(((a - 4.05) / .36) ** 2)) + 17 * Math.exp(-(((a - 5.05) / .5) ** 2)) + 13 * Math.exp(-(((a - 3.2) / .4) ** 2)) + 9 * Math.exp(-(((a - 6) / .4) ** 2));
    const roll = 6 + 2.4 * Math.sin(a * 7) + 1.5 * Math.sin(a * 13 + 2) + .9 * Math.sin(a * 31);
    const y = (roll + peak * 1.55) * Math.sin(Math.min(1, t * 1.5) * Math.PI / 2) ;
    hp.setXYZ(i, Math.cos(a) * r, y, 30 + Math.sin(a) * r);
  }
  hill.computeVertexNormals();
  if (hill.attributes.normal.getY(9000) < 0) { hill.index.array.reverse(); hill.computeVertexNormals(); }
  hill.deleteAttribute('uv');
  const hills = new THREE.Mesh(hill, hillMaterial()); hills.name = 'Hills'; hills.renderOrder = 4; group.add(hills);
  // Rounded crowns give the slopes a canopy and a broken skyline.
  // Sectors let the ones outside the view be culled.
  const q = new THREE.Quaternion(), sectors = Array.from({ length: 16 }, () => []), crown = new THREE.IcosahedronGeometry(1, 1), crownMaterial = hillMaterial(true);
  for (let i = 0; i < 7000; i++) {
    const column = Math.floor(random(.40, 1.02) * 900) % 900, row = Math.floor(Math.pow(random(), .8) * 21), k = row * 901 + column, up = Math.min(k + 901, hp.count - 1), t = random(), size = random(1.5, 3.1), along = axis => hp[`get${axis}`](k) * (1 - t) + hp[`get${axis}`](up) * t;
    const matrix = new THREE.Matrix4().compose(point.set(along('X') + random(-3, 3), along('Y') + size * .35, along('Z') + random(-3, 3)), q, new THREE.Vector3(size, size * random(.75, 1.25), size));
    sectors[Math.floor(column / 900 * 16)].push([i, matrix]);
  }
  for (const trees of sectors) if (trees.length) {
    const shape = crown.clone(), canopy = new THREE.InstancedMesh(shape, crownMaterial, trees.length);
    shape.setAttribute('tree', new THREE.InstancedBufferAttribute(Float32Array.from(trees, ([i]) => i), 1));
    trees.forEach(([, matrix], i) => canopy.setMatrixAt(i, matrix)); canopy.computeBoundingSphere();
    canopy.name = 'Hill canopy'; canopy.renderOrder = 4; group.add(canopy);
  }

  return { group, grove, waterGeometry, wood, northWood, ground, bark, hills, stones: stoneMesh };
}

import * as THREE from 'three/webgpu';
import { attribute, cameraPosition, dot, float, floor, instancedBufferAttribute, max, mix, normalWorld, normalize, positionWorld, pow, reflect, smoothstep, vec3 } from 'three/tsl';
import { POND, U } from './state.js';
import { skyRadiance } from './sky.js';
import { noise } from './noise.js';
import { MAPLE, SAKURA } from './vegetation.js';

// The gilded walls mirror their surroundings, so their environment is captured
// from the pavilion itself: sky, pond, banks and trees as coarse proxies.
export function createProbe(renderer, garden) {
  const generator = new THREE.PMREMGenerator(renderer), scene = new THREE.Scene(), skyOnly = new THREE.Scene();
  const sky = () => {
    const material = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, fog: false, depthWrite: false }), mesh = new THREE.Mesh(new THREE.SphereGeometry(300, 32, 20), material);
    material.colorNode = skyRadiance(positionWorld.sub(cameraPosition)).min(9); mesh.renderOrder = -10; return mesh;
  };
  const sunlight = normalWorld => U.lightColor.mul(max(dot(normalWorld, U.lightDirection), 0)).mul(.31).add(U.ambient.mul(normalWorld.y.mul(.35).add(.6)));
  const floorOf = (geometry, color, y) => { const m = new THREE.MeshBasicNodeMaterial({ fog: false, side: THREE.DoubleSide }); m.colorNode = color; const mesh = new THREE.Mesh(geometry, m); mesh.rotation.x = -Math.PI / 2; mesh.position.y = y; return mesh; };
  const snowy = base => mix(base, vec3(.78, .84, .92), U.snow.mul(.85));
  const land = snowy(vec3(.07, .085, .03)).mul(sunlight(vec3(0, 1, 0)));
  scene.add(sky(), floorOf(new THREE.CircleGeometry(290, 48), land, POND - .06));
  skyOnly.add(sky(), floorOf(new THREE.CircleGeometry(290, 48), land, -3));
  const eye = normalize(positionWorld.sub(cameraPosition)), mirrored = vec3(eye.x, eye.y.negate(), eye.z), fresnel = pow(eye.y.abs().oneMinus(), 5).mul(.95).add(.03);
  // Trees on the far shore darken the grazing part of the pond's reflection.
  const reflection = mix(vec3(.05, .07, .03).mul(sunlight(vec3(0, .4, .9))), skyRadiance(mirrored).min(6), smoothstep(.05, .2, eye.y.negate()));
  scene.add(floorOf(garden.waterGeometry, mix(vec3(.02, .036, .016).mul(sunlight(vec3(0, 1, 0))), reflection, fresnel), POND));

  const crowns = garden.grove.crowns, material = new THREE.MeshBasicNodeMaterial({ fog: false }), data = new Float32Array(crowns.length);
  const mesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 2), material, crowns.length), m = new THREE.Matrix4();
  crowns.forEach(([x, y, z, rx, ry, species], i) => { mesh.setMatrixAt(i, m.makeScale(rx, ry, rx).setPosition(x, y, z)); data[i] = species; });
  const species = instancedBufferAttribute(new THREE.InstancedBufferAttribute(data, 1), 'float').toVarying(), n = normalWorld;
  const deciduous = species.sub((MAPLE + SAKURA) / 2).abs().lessThan(.7), sakura = species.sub(SAKURA).abs().lessThan(.5);
  const turned = mix(mix(vec3(.13, .23, .035), vec3(.08, .15, .022), U.summer), vec3(.48, .12, .016), U.autumn);
  const seasonal = mix(vec3(.11, .09, .07), mix(turned, vec3(.72, .52, .55), sakura.select(U.blossom, float(0))), sakura.select(max(U.leaf, U.blossom), U.leaf));
  const canopy = deciduous.select(seasonal, vec3(.045, .078, .02)).mul(noise(positionWorld.xy.add(positionWorld.z).mul(.31)).g.mul(1.3).add(.3));
  material.colorNode = mix(canopy, vec3(.75, .81, .9), U.snow.mul(smoothstep(.05, .7, n.y)).mul(.8)).mul(sunlight(n));
  scene.add(mesh);

  const targets = {};
  const capture = () => {
    targets.pavilion = generator.fromScene(scene, 0, .1, 400, { size: 256, position: new THREE.Vector3(0, 5, 2.5), renderTarget: targets.pavilion ?? null });
    targets.sky = generator.fromScene(skyOnly, 0, .1, 400, { size: 64, renderTarget: targets.sky ?? null });
  };
  capture();
  return { capture, scene, pavilion: targets.pavilion.texture, sky: targets.sky.texture };
}

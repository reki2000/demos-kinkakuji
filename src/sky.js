import * as THREE from 'three/webgpu';
import { Fn, cameraProjectionMatrix, clamp, dot, exp, float, floor, fract, max, mix, normalize, modelViewMatrix, positionLocal, positionWorld, cameraPosition, pow, smoothstep, vec2, vec3, vec4, normalWorldGeometry, uv, cos, sin, step } from 'three/tsl';
import { U } from './state.js';
import { hash2, noiseLevel } from './noise.js';

const MOON = new THREE.Vector3(.52, .34, -.79).normalize();

export const skyRadiance = Fn(([direction]) => {
  const d = normalize(direction).toVar(), y = max(d.y, 0);
  const sun = dot(d, U.sunDirection), around = max(sun, 0);
  const base = mix(U.horizon, U.zenith, smoothstep(0, 1, pow(y, .46)));
  const low = exp(y.mul(-5.5));
  const glow = U.glow.mul(pow(around, 5).mul(low).mul(.55).add(pow(around, 48).mul(.7)));
  const plane = d.xz.div(d.y.add(.16)), drift = U.flow.mul(.0011);
  const cloudShape = noiseLevel(plane.mul(.085).add(vec2(drift, drift.mul(.4)))).r.mul(.7).add(noiseLevel(plane.mul(.31).sub(drift)).g.mul(.38));
  const cover = smoothstep(mix(.60, .38, U.overcast), .82, cloudShape).mul(smoothstep(.015, .16, d.y)).mul(mix(.62, .5, U.overcast));
  const lit = mix(U.horizon, vec3(1), .28).mul(dot(U.horizon, vec3(.33)).mul(1.25)).add(U.glow.mul(pow(around, 3).mul(.5)));
  const stars = step(.9972, hash2(floor(plane.mul(155)))).mul(hash2(floor(plane.mul(155)).add(9))).mul(U.night).mul(U.overcast.oneMinus()).mul(smoothstep(.02, .3, d.y)).mul(.45);
  const moonDot = dot(d, vec3(MOON)), moon = smoothstep(.99990, .99994, moonDot).mul(1.3).add(pow(max(moonDot, 0), 900).mul(.035)).mul(U.night).mul(U.overcast.oneMinus());
  const disc = smoothstep(.99994, .99998, sun).mul(U.sunDisc).mul(U.overcast.oneMinus()).mul(42);
  const clear = base.add(glow).add(stars).add(vec3(.92, .95, 1).mul(moon)).add(disc);
  return mix(clear, lit, cover).mul(mix(1, .8, smoothstep(0, -.35, d.y)));
});

// Horizon haze plus a thin layer that lies on the pond, integrated along the view ray.
export const fogColor = Fn(() => {
  const view = normalize(positionWorld.sub(cameraPosition));
  const around = pow(max(dot(view, U.sunDirection), 0), 6);
  return U.horizon.mul(mix(.82, .96, U.overcast)).add(U.glow.mul(around).mul(.32));
})();
export const fogAmount = Fn(() => {
  const ray = positionWorld.sub(cameraPosition), distance = ray.length();
  const haze = distance.mul(mix(.0003, .0024, U.mist));
  const h = float(1.15), from = cameraPosition.y.add(.1), to = positionWorld.y.add(.1);
  const delta = to.sub(from), a = exp(max(from, 0).div(h).negate()), b = exp(max(to, 0).div(h).negate());
  const layer = delta.abs().lessThan(.02).select(a, a.sub(b).mul(h).div(delta.abs().lessThan(.02).select(float(.02), delta)));
  const wisps = noiseLevel(positionWorld.xz.mul(.011).add(vec2(U.flow.mul(.0021), U.flow.mul(.0012)))).r;
  const pond = layer.abs().mul(distance).mul(U.mist).mul(U.mist).mul(.0145).mul(smoothstep(.28, .72, wisps).mul(1.5).add(.25));
  return exp(haze.add(pond).negate()).oneMinus();
})();

export function createSky() {
  const material = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
  material.colorNode = skyRadiance(positionWorld.sub(cameraPosition));
  // Drawn last at the far plane, so only uncovered pixels pay for the clouds.
  material.vertexNode = Fn(() => { const p = cameraProjectionMatrix.mul(modelViewMatrix).mul(vec4(positionLocal, 1)); return vec4(p.xy, p.w, p.w); })();
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(420, 32, 20), material);
  mesh.name = 'Sky'; mesh.frustumCulled = false; mesh.renderOrder = 5;
  mesh.onBeforeRender = (_, __, camera) => { mesh.position.setFromMatrixPosition(camera.matrixWorld); mesh.updateMatrixWorld(); };
  return mesh;
}

// An equirectangular copy for the path tracer, which samples the sky as a light.
export function createSkyCapture(renderer, width = 1024) {
  const target = new THREE.RenderTarget(width, width / 2, { type: THREE.FloatType, depthBuffer: false });
  const material = new THREE.NodeMaterial(), quad = new THREE.QuadMesh(material);
  const phi = uv().x.sub(.5).mul(2 * Math.PI), theta = uv().y.sub(.5).mul(Math.PI);
  // The sun is a separate light there, so clamp its disc out of the image.
  material.fragmentNode = vec3(clamp(skyRadiance(vec3(cos(theta).mul(cos(phi)), sin(theta), cos(theta).mul(sin(phi)))), 0, 4)).toVec4();
  return async () => {
    const previous = renderer.getRenderTarget();
    renderer.setRenderTarget(target); quad.render(renderer); renderer.setRenderTarget(previous);
    const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, width / 2);
    const data = new Float32Array(width * width * 2), stride = pixels.length / (width / 2);
    for (let y = 0; y < width / 2; y++) data.set(pixels.subarray(y * stride, y * stride + width * 4), (renderer.backend.isWebGPUBackend ? width / 2 - 1 - y : y) * width * 4);
    const map = new THREE.DataTexture(data, width, width / 2, THREE.RGBAFormat, THREE.FloatType);
    map.mapping = THREE.EquirectangularReflectionMapping; map.magFilter = map.minFilter = THREE.LinearFilter;
    map.wrapS = THREE.RepeatWrapping; map.needsUpdate = true;
    return map;
  };
}

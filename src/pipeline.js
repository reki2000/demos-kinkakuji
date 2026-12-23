import * as THREE from 'three/webgpu';
import {
  Fn, clamp, diffuseColor, packNormalToRGB, dot, float, hash, If, length, max, metalness, min, mix, mrt, normalView, output, pass, perspectiveDepthToViewZ, renderOutput, reference,
  roughness, sample, screenUV, unpackRGBToNormal, smoothstep, texture, textureSize, uniform, uv, vec2, vec3, vec4, velocity,
} from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { godrays } from 'three/addons/tsl/display/GodraysNode.js';
import { U } from './state.js';

export const grade = { exposure: uniform(1.22), fade: uniform(1), focus: uniform(20), aperture: uniform(0), vignette: uniform(.22), rays: uniform(0) };

function finish(color) {
  const graded = Fn(() => {
    const c = color.rgb.mul(grade.exposure).mul(vec3(1.055, 1, .925)).toVar();
    const corner = uv().sub(.5).mul(vec2(1.05, .92)).length();
    c.mulAssign(smoothstep(.36, .95, corner).mul(grade.vignette.mul(2)).oneMinus());
    return vec4(c, 1);
  })();
  const mapped = renderOutput(graded, THREE.AgXToneMapping, THREE.SRGBColorSpace);
  return Fn(() => {
    // AgX is deliberately flat; restore some contrast and colour, then dither.
    const c = mapped.rgb.toVar(), l = dot(c, vec3(.2126, .7152, .0722));
    const chroma = max(c.r, max(c.g, c.b)).sub(min(c.r, min(c.g, c.b)));
    c.assign(mix(vec3(l), c, mix(mix(1.5, 1.7, U.night), 1.02, smoothstep(.12, .6, chroma)))); c.assign(clamp(c.sub(.42).mul(mix(1.32, 1.0, U.night)).add(.44), 0, 1));
    const grain = hash(screenUV.x.mul(1913).add(screenUV.y.mul(7919 * 13)).add(U.time.fract().mul(977))).sub(.5);
    return vec4(c.mul(grade.fade).add(grain.mul(.016)), 1);
  })();
}

export class Pipeline {
  constructor(renderer, scene, camera, sun, { trace = null } = {}) {
    this.renderer = renderer; this.scene = scene; this.camera = camera; this.sun = sun;
    this.full = new THREE.RenderPipeline(renderer); this.full.outputColorTransform = false;
    this.film = new THREE.RenderPipeline(renderer); this.film.outputColorTransform = false;
    this.light = new THREE.RenderPipeline(renderer); this.light.outputColorTransform = false;
    const scenePass = this.scenePass = pass(scene, camera, { samples: 0 });
    scenePass.setMRT(mrt({ output, normal: vec4(packNormalToRGB(normalView), roughness), velocity, albedo: vec4(diffuseColor.rgb, metalness) }));
    for (const name of ['normal', 'albedo']) scenePass.getTexture(name).type = THREE.UnsignedByteType;
    this.depth = scenePass.getTextureNode('depth');
    this.viewZ = perspectiveDepthToViewZ(this.depth.sample(screenUV).r, reference('near', 'float', camera), reference('far', 'float', camera));
    this.lightPass = pass(scene, camera, { samples: 4 });
  }

  build(particles, { rays = true, trace = null } = {}) {
    const { scenePass, camera, depth } = this, color = scenePass.getTextureNode('output'), normalTexture = scenePass.getTextureNode('normal');
    const normal = this.normal = sample(at => unpackRGBToNormal(normalTexture.sample(at).rgb));
    this.ao = ao(depth, normal, camera);
    this.ao.resolutionScale = .5; this.ao.radius.value = .45; this.ao.thickness.value = .8; this.ao.samples.value = 12; this.ao.scale.value = 1.1;
    // The occlusion pass repeats a 5×5 noise tile, which shows up as a fine weave. Three
    // bilinear taps a side average exactly one tile, leaving out other depths.
    const shade = this.ao.getTextureNode(), near = reference('near', 'float', camera), far = reference('far', 'float', camera);
    const occlusion = Fn(() => {
      const texel = vec2(1).div(vec2(textureSize(shade, 0))), center = this.viewZ.toVar(), reach = center.abs().mul(.02).add(.04).toVar(), sum = float(0).toVar(), total = float(0).toVar();
      for (const [y, wy] of [[-1.5, 2], [0, 1], [1.5, 2]]) for (const [x, wx] of [[-1.5, 2], [0, 1], [1.5, 2]]) {
        const at = screenUV.add(texel.mul(vec2(x, y))), z = perspectiveDepthToViewZ(depth.sample(at).r, near, far), weight = smoothstep(reach, 0, z.sub(center).abs()).mul(wx * wy).add(1e-4);
        sum.addAssign(shade.sample(at).r.mul(weight)); total.addAssign(weight);
      }
      return sum.div(total);
    })();
    let lit = vec4(color.rgb.mul(mix(1, occlusion, smoothstep(-110, -45, this.viewZ).mul(.6))), 1);
    if (trace) lit = trace.composite(lit, this);
    // One invalid pixel would spread through the temporal history and bloom.
    lit = vec4(lit.rgb.max(0).min(48), 1);
    this.resolved = traa(lit, depth, scenePass.getTextureNode('velocity'), camera);
    // The first jitter runs before the node knows its size; a 0/0 aspect would stick to the camera.
    const jitter = this.resolved.setViewOffset.bind(this.resolved), size = new THREE.Vector2();
    this.resolved.setViewOffset = (width, height) => { this.renderer.getDrawingBufferSize(size); jitter(width || size.x, height || size.y); };
    let image = vec4(this.resolved.rgb, 1);
    if (rays) {
      this.rays = godrays(depth, camera, this.sun); this.rays.density.value = .55; this.rays.maxDensity.value = .55; this.rays.resolutionScale = .5; this.rays.raymarchSteps.value = 36;
      // Skip the march entirely while no shafts are visible.
      const march = this.rays.updateBefore.bind(this.rays); let primed = false;
      this.rays.updateBefore = frame => { if (primed && grade.rays.value < .001) return; primed = true; return march(frame); };
      image = vec4(image.rgb.add(this.rays.getTextureNode().r.mul(U.lightColor).mul(grade.rays)), 1);
    }
    const overlay = this.overlay = pass(particles.scene, camera, { samples: 0 }); overlay.transparent = true;
    // Without weather or petals in the air, one cleared frame serves them all.
    const drawFlecks = overlay.updateBefore.bind(overlay), extent = new THREE.Vector2(); let cleared = '';
    overlay.updateBefore = frame => {
      const empty = particles.systems.every(s => !s.mesh.visible) && this.renderer.getDrawingBufferSize(extent).toArray().join();
      if (empty && empty === cleared) return; cleared = empty; return drawFlecks(frame);
    };
    const flecks = overlay.getTextureNode();
    image = vec4(image.rgb.mul(flecks.a.oneMinus()).add(flecks.rgb), 1);
    image = vec4(image.rgb.max(0).min(48), 1);
    const compose = view => finish(vec4(view.rgb.add(bloom(view, .17, .62, 1.05).rgb), 1));
    this.full.outputNode = compose(image);
    // Depth of field is only paid for in close shots.
    const focused = dof(image, scenePass.getViewZNode(), grade.focus, grade.focus.mul(.55), grade.aperture);
    this.film.outputNode = compose(focused);
    this.light.outputNode = finish(vec4(this.lightPass.getTextureNode().rgb, 1));
  }

  render(mode) { (mode === 'light' ? this.light : grade.aperture.value > .01 ? this.film : this.full).render(); }
  // Path-traced frames share the same grade as the rasterized ones.
  develop(draw, width, height) {
    const { renderer } = this;
    if (!this.still) {
      this.stillTarget = new THREE.RenderTarget(width, height, { type: THREE.HalfFloatType, depthBuffer: false });
      this.still = new THREE.RenderPipeline(renderer); this.still.outputColorTransform = false;
      this.still.outputNode = finish(vec4(texture(this.stillTarget.texture).rgb.max(0).min(48), 1));
    }
    this.stillTarget.setSize(width, height);
    renderer.setRenderTarget(this.stillTarget); draw(); renderer.setRenderTarget(null);
  }
  present() { this.still.render(); }

  dispose() { this.full.dispose(); this.film.dispose(); this.light.dispose(); }
}

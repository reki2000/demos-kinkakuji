import * as THREE from 'three/webgpu';
import { fog } from 'three/tsl';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { LAYER_FULL, LAYER_FX, LAYER_LOD, LAYER_SHADOW, LAYER_VIEW, U, WEATHER, setWeather, stepWeather, updateWorld, world } from './state.js';
import { createSky, createSkyCapture, fogAmount, fogColor } from './sky.js';
import { createGarden, gardenCamera, ISLANDS } from './garden.js';
import { createLeaves } from './vegetation.js';
import { createWater } from './water.js';
import { createProbe } from './probe.js';
import { createInterior, loadPavilion } from './pavilion.js';
import { addGoldLeaf, createParticles } from './particles.js';
import { Pipeline, grade } from './pipeline.js';
import { ReflectionTracer, StillTracer } from './trace.js';
import { Film } from './film.js';
import { Sound } from './audio.js';
import { bi } from './labels.js';
import { REQUESTS, currentGPU, findGPUs } from './gpus.js';

const $ = id => document.getElementById(id), params = new URLSearchParams(location.search);
if (params.has('clean')) document.documentElement.classList.add('clean');
const mobile = matchMedia('(pointer: coarse)').matches, frozen = params.has('frames');
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(24, innerWidth / innerHeight, .08, 700), sound = new Sound();
let renderer, controls, pipeline, sun, probe, leaves, particles, lightParticles, water, garden, pavilion, lod, interior, reflections, stills, film, presets, weights;
let mode = 'realtime', preset, ready = false, frame = 0, last = 0, probeKey = '', probeAt = 0, shadowKey = '', building = null, explodeTo = 0, lightTo = 0;
let framing = 24, poseKey = '', tracing = null, traceTimer = 0, updateLamp = () => {};
let graphics = null;
let scale = 1, slow = 0, fps = 0, traceError = null, capture = false, saveURL = null;

function fail(error) {
  console.error(error?.stack ?? error); window.__kinkakujiError = String(error);
  $('loading').classList.add('done'); $('error').hidden = false;
  $('error').textContent = location.protocol === 'file:' && !$('asset-model')
    ? 'ダブルクリックで開く場合は Kinkakuji.html を使用してください。分割版は serve.py で起動して表示できます。\nTo open by double-clicking, use Kinkakuji.html. The split version runs through serve.py.'
    : '3D表示を開始できませんでした。WebGPUまたはWebGL 2を有効にしたブラウザーで再読み込みしてください。\nThe 3D view could not start. Reload in a browser with WebGPU or WebGL 2 enabled.';
  $('render-status').textContent = '描画を開始できません / Cannot render';
}

function progress(ja, en, percent) { $('loading-text').innerHTML = bi(ja, en); $('loading-bar').style.width = `${percent}%`; return new Promise(resolve => setTimeout(resolve)); }

async function asset(name, embeddedId) {
  const embedded = $(embeddedId);
  if (embedded) {
    if (embeddedId === 'asset-config') return JSON.parse(embedded.textContent);
    const binary = atob(embedded.textContent.trim()), bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    embedded.remove(); return bytes.buffer;
  }
  const response = await fetch(`assets/${name}`);
  if (!response.ok) throw new Error(`Asset ${name}: HTTP ${response.status}`);
  return name.endsWith('.json') ? response.json() : response.arrayBuffer();
}

async function createRenderer() {
  const forceWebGL = params.get('backend') === 'webgl', requiredLimits = {};
  let device, { powerPreference = 'high-performance' } = REQUESTS[params.get('gpu')] ?? {};
  if (!forceWebGL && navigator.gpu) {
    // Path tracing binds the whole scene, so ask for whatever the adapter offers.
    const adapter = await navigator.gpu.requestAdapter({ powerPreference }).catch(() => null);
    if (adapter) for (const key of ['maxStorageBufferBindingSize', 'maxBufferSize', 'maxStorageBuffersPerShaderStage']) requiredLimits[key] = adapter.limits[key];
    // The renderer cannot ask for a software adapter itself.
    if (params.get('gpu') === 'software') {
      const software = await navigator.gpu.requestAdapter(REQUESTS.software).catch(() => null);
      if (software) device = await software.requestDevice({ requiredFeatures: [...software.features], requiredLimits: Object.fromEntries(Object.keys(requiredLimits).map(key => [key, software.limits[key]])) }).catch(() => undefined);
    }
  }
  const result = new THREE.WebGPURenderer({ antialias: false, forceWebGL, powerPreference, requiredLimits, ...device && { device } });
  await result.init(); return result;
}

const gpu = () => renderer.backend.isWebGPUBackend === true;
const baseRatio = () => Math.min(devicePixelRatio, mode === 'light' ? 1 : mobile ? 1.25 : 1.5);

function resize() {
  camera.aspect = innerWidth / innerHeight; fit();
  renderer.setPixelRatio(baseRatio() * scale); renderer.setSize(innerWidth, innerHeight); cancelTrace();
}
// The framing's own field of view; narrow windows widen it.
function fit(fov = framing) {
  framing = fov; if (film?.playing) return;
  camera.fov = Math.min(85, framing * Math.max(1, .8 / camera.aspect)); camera.updateProjectionMatrix();
}

function setPreset(id) {
  film.stop(); showFilm(false); preset = presets.find(p => p.id === id) ?? presets[0];
  const damping = controls.enableDamping; controls.enableDamping = false; controls.update();
  camera.position.fromArray(preset.position); controls.target.fromArray(preset.target); fit(preset.fov); controls.update(); controls.enableDamping = damping;
  const rear = preset.id === '14';
  garden.northWood.visible = !rear; pavilion && (pavilion.gardens.garden.visible = !rear, pavilion.gardens.rearGarden.visible = rear); leaves.rear.value = rear ? 1 : 0;
  $('camera-presets').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.camera === preset.id)));
  shadowKey = ''; cancelTrace();
}

function focusCamera() {
  if (film.playing) return;
  const distance = camera.position.distanceTo(controls.target);
  grade.focus.value = distance; grade.aperture.value = distance < 7 && !world.explode ? THREE.MathUtils.clamp(1.5 / Math.max(distance, .8), .3, 1.1) : 0;
}

function updateLight(now) {
  sun.color.copy(U.lightColor.value);
  const near = Math.max(.012, Math.min(.12, camera.position.distanceTo(controls.target) * .02));
  if (Math.abs(near - camera.near) > near * .2) { camera.near = near; camera.updateProjectionMatrix(); }
  // Close views get a tighter, sharper shadow frustum.
  const close = camera.position.distanceTo(controls.target) < 9, d = U.lightDirection.value, key = `${close}|${d.x.toFixed(3)}|${d.y.toFixed(3)}|${world.build.toFixed(3)}|${world.explode.toFixed(2)}|${world.season.toFixed(2)}|${leaves.rear.value}|${!!pavilion}`;
  const extent = close ? 10 : 36, target = sun.target.position;
  if (close) target.copy(controls.target).setY(6); else target.set(0, 4, -3);
  sun.position.copy(target).addScaledVector(d, 110);
  Object.assign(sun.shadow.camera, { left: -extent, right: extent, top: extent, bottom: -extent }); sun.shadow.camera.updateProjectionMatrix();
  // Wind moves the canopy, so refresh periodically even when the sun is still.
  if (key !== shadowKey || frame % (mode === 'light' ? 20 : 4) === 0) { sun.shadow.needsUpdate = true; shadowKey = key; }
  const signature = [world.season.toFixed(2), world.hour.toFixed(2), world.snow.toFixed(1), world.overcast.toFixed(1)].join();
  if (signature !== probeKey && (now - probeAt > 300 || frozen)) { probe.capture(); probeKey = signature; probeAt = now; }
  if (reflections) {
    const on = mode === 'hybrid' && world.build >= 1 && world.explode < .001;
    if (reflections.enabled.value !== +on) { reflections.active = on; U.hybrid.value = +on; for (const m of [...lod.group.children, ...interior.children, ...pavilion?.group.children ?? []]) if (m.material.userData.trace.metalness > .5) m.material.envMapIntensity = on ? 0 : 1; }
    reflections.frame.value = frame % 1024;
  }
}

// Ray tracing: any scene can be traced as a still. The last rasterized frame stays up
// until every pixel has a sample, and moving the camera returns to real time.
function showTrace(text, value, hint = 'カメラを動かすと中止 / Move to cancel') {
  clearTimeout(traceTimer); $('trace').hidden = text === null; if (text === null) return;
  const percent = Math.floor(value * 100);
  $('trace-text').textContent = text; $('trace-hint').textContent = hint; $('trace-bar').style.width = `${percent}%`;
  $('trace-track').setAttribute('aria-valuenow', percent); $('trace-track').setAttribute('aria-valuetext', text);
}
const traceRatio = () => Math.min(devicePixelRatio, mobile ? 1.25 : 1.5);

async function startTrace() {
  if (tracing || film.playing || !gpu()) return;
  // Finish running animations and camera inertia, then hold that moment.
  const damping = controls.enableDamping; controls.enableDamping = false; controls.update(); controls.enableDamping = damping;
  building = null; world.build = 1; world.explode = explodeTo; world.illumination = lightTo;
  draw(performance.now(), 0);
  const job = tracing = { phase: 'prepare', progress: 0, shown: false, queued: 0 }, cancelled = () => tracing !== job, view = preset.id === '14' ? '14' : 'front';
  $('raytrace').disabled = true; $('render-status').textContent = 'レイトレ / Ray tracing'; showTrace('準備中 / Preparing 0%', 0);
  try {
    // An earlier, cancelled preparation may still be winding down.
    while (stills?.building) await stills.building.catch(() => {});
    if (cancelled()) return;
    // The full model needs large storage buffers; smaller GPUs trace the simplified one.
    const roomy = renderer.backend.device.limits.maxStorageBufferBindingSize >= 2 ** 28;
    stills ??= new StillTracer(renderer, camera, { pavilion: (roomy && pavilion || lod).group, interior, garden, authored: pavilion ? [...pavilion.gardens.garden.children, ...pavilion.gardens.rearGarden.children] : [] }, { workerSource: BVH_WORKER_SOURCE, weights, capture: createSkyCapture(renderer), samples: +(params.get('samples') ?? 96) });
    if (stills.isStale(view)) {
      const prepared = await stills.prepare(view, p => { if (cancelled()) return; job.progress = p; showTrace(`準備中 / Preparing ${Math.floor(p * 100)}%`, p); }, cancelled);
      if (!prepared || cancelled()) return;
    }
    job.width = Math.floor(innerWidth * traceRatio()); job.height = Math.floor(innerHeight * traceRatio());
    stills.restart(job.width, job.height); job.phase = 'render'; job.progress = 0; job.started = performance.now();
    showTrace(`計算中 / Rendering 0/${stills.target}`, 0);
  } catch (error) { if (!cancelled()) failTrace(error); }
}

function failTrace(error) {
  console.warn('Path tracing unavailable', error); traceError = String(error?.stack ?? error); window.__kinkakujiTraceError = traceError;
  cancelTrace(); showTrace('レイトレを開始できませんでした / Ray tracing could not start', 0, ''); traceTimer = setTimeout(() => showTrace(null), 6000);
}

function cancelTrace() {
  if (!tracing) return;
  const { shown } = tracing; tracing = null; $('raytrace').disabled = false; showTrace(null);
  if (shown) renderer.setPixelRatio(baseRatio() * scale);
}

function traceFrame() {
  const job = tracing; if (job.phase === 'prepare' || job.phase === 'done' || job.queued >= 2) return;
  const finished = stills.complete;
  pipeline.develop(() => stills.render(), job.width, job.height);
  // Without a limit slow GPUs fall behind, and progress and cancelling lag with them.
  job.queued++; renderer.backend.device.queue.onSubmittedWorkDone().finally(() => { job.queued--; });
  if (stills.visible) {
    if (!job.shown) { job.shown = true; renderer.setPixelRatio(traceRatio()); }
    pipeline.present();
  }
  const { samples, target } = stills;
  job.progress = Math.min(1, samples / target);
  if (finished) { job.phase = 'done'; showTrace(`完了 / Done · ${target} samples`, 1, 'カメラを動かすと戻る / Move to return'); }
  else if (stills.sampled) { job.phase = 'denoise'; showTrace('ノイズを除去中 / Denoising', 1); }
  else {
    const left = samples >= 1 ? (performance.now() - job.started) / samples * (target - samples) / 1000 : 0;
    showTrace(`計算中 / Rendering ${Math.floor(samples)}/${target}${left ? ` · 残り約${left < 60 ? `${Math.ceil(left)}秒 (${Math.ceil(left)} s left)` : `${Math.ceil(left / 60)}分 (${Math.ceil(left / 60)} min left)`}` : ''}`, job.progress);
  }
}

function setMode(next) {
  if (!gpu() && next === 'hybrid') next = 'realtime';
  mode = next; $('quality').value = next; scale = 1; slow = 0;
  if (mode === 'hybrid' && !reflections) { reflections = new ReflectionTracer(lod.group, interior, probe); pipeline.build(particles, { trace: reflections }); }
  const light = mode === 'light';
  if (light && !lightParticles) { lightParticles = createParticles({ density: .35 }); addGoldLeaf(lightParticles, lod.group, {}, 6000); scene.add(lightParticles.scene); }
  if (lightParticles) lightParticles.scene.visible = light;
  leaves.detail.value = light ? .5 : 1; layers(); resize();
}
function layers() {
  const full = pavilion && mode !== 'light';
  camera.layers.set(0); camera.layers.enable(LAYER_VIEW); camera.layers.enable(full ? LAYER_FULL : LAYER_LOD); if (mode === 'light') camera.layers.enable(LAYER_FX);
}

const SEASONS = [['冬', 'Winter'], ['春', 'Spring'], ['夏', 'Summer'], ['秋', 'Autumn']];
const VIEWS = { '01': 'Front', 14: 'Rear', 12: '1st floor', 16: 'Eaves', 17: 'Wind bell', 10: 'Phoenix' };
function showWorld() {
  $('season').value = world.season; $('hour').value = world.hour;
  $('season-label').innerHTML = bi(...SEASONS[Math.round(world.season) % 4]); const h = Math.floor(world.hour); $('hour-label').textContent = `${h}:${String(Math.floor((world.hour - h) * 60)).padStart(2, '0')}`;
  $('weather').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.weather === world.weather)));
}
function showFilm(on) { document.documentElement.classList.toggle('playing', on); if (!on) $('caption').classList.remove('shown'); $('film').innerHTML = on ? bi('停止', 'Stop') : bi('上映', 'Film'); }

function step(delta) {
  if (film.playing) {
    const state = film.update(delta);
    if (state.finished) { setWeather('clear', true); setPreset('01'); showWorld(); }
    else {
      if (state.changed && state.index === 0) sound.enabled && sound.temple();
      if (state.caption && $('caption').dataset.shot !== String(state.index)) { $('caption').innerHTML = bi(...state.caption); $('caption').dataset.shot = state.index; } $('caption').classList.toggle('shown', !!state.caption);
    }
  } else {
    stepWeather(delta);
    if (building !== null) { building += delta; world.build = Math.min(1, building / 11); if (world.build >= 1) building = null; }
    const approach = (key, to, rate) => { world[key] += THREE.MathUtils.clamp(to - world[key], -rate * delta, rate * delta); };
    approach('explode', explodeTo, .7); approach('illumination', lightTo, .8);
  }
  const { elevation } = updateWorld(delta); focusCamera();
  // Visible shafts need low sun and moist air.
  grade.rays.value = mode === 'light' ? 0 : .09 * world.mist * THREE.MathUtils.smoothstep(elevation, -1, 2) * (1 - THREE.MathUtils.smoothstep(elevation, 14, 30)) * (1 - world.overcast);
  // Sunlit snow is dazzling: stop down a little.
  grade.exposure.value = 1.22 * (1 - .24 * world.snow * (1 - world.overcast) * (1 - U.night.value));
}

function adapt(delta) {
  if (frozen || document.hidden) return;
  // Hold the frame rate by trading resolution, with hysteresis.
  slow += delta > 1 / 38 ? 1 : delta < 1 / 57 ? -.35 : 0;
  if (slow > 45 && scale > .55) { scale = Math.max(.55, scale - .12); slow = 0; resize(); }
  else if (slow < -200 && scale < 1) { scale = Math.min(1, scale + .06); slow = 0; resize(); }
}

function draw(now, delta) {
  frame++; step(delta);
  if (!film.playing) controls.update();
  camera.updateMatrixWorld(); updateLamp();
  // Shadows refresh on even frames, so a resting mirror takes the odd ones.
  const pose = [...camera.matrixWorld.elements, camera.fov, camera.aspect, renderer.getPixelRatio(), innerWidth, innerHeight, mode, world.season, world.hour, world.build, world.explode].join();
  water.state.hold = pose === poseKey && frame % 2 === 0; poseKey = pose; updateLight(now); leaves.update(camera, sun);
  const active = mode === 'light' ? lightParticles : particles; active.update(camera, world);
  pipeline.render(mode === 'hybrid' ? 'realtime' : mode);
}

function animate(now) {
  requestAnimationFrame(animate);
  if (!ready || document.hidden || capture) return;
  // Displays above 100 Hz gain little from every refresh, so draw every other one.
  if (now - last < 9.5) return;
  // Camera input cancels tracing from the controls' change event.
  sound.update({ view: preset.id, film: film.playing ? film.shot : null }); if (tracing) controls.update();
  if (tracing) { last = now; try { traceFrame(); } catch (error) { failTrace(error); } report(); return; }
  const delta = Math.min(.1, (now - last) / 1000 || .016); last = now; fps += (1 / Math.max(delta, .001) - fps) * .05; adapt(delta);
  draw(now, delta);
  $('render-status').textContent = mode === 'light' ? '軽量 / Light' : gpu() ? 'WebGPU' : 'WebGL 2';
  report();
}
function report() {
  window.__kinkakuji = { ready, frame, preset: preset.id, mode, backend: gpu() ? 'webgpu' : 'webgl', trace: tracing && { phase: tracing.phase, progress: tracing.progress, shown: tracing.shown }, samples: stills?.samples ?? 0, denoised: !!stills?.denoiser.complete, traceBuilding: !!stills?.building, hybrid: reflections?.enabled.value ?? 0, leaves: leaves.count, drawCalls: renderer.info.render.drawCalls, triangles: renderer.info.render.triangles, fps, scale, world: { ...world }, film: film.playing ? film.time : null, music: sound.enabled ? sound.music.key : null, position: camera.position.toArray(), full: !!pavilion };
}

// Another GPU needs a new renderer, so reload with the scene as it stands.
function switchGPU({ choice, software }) {
  const next = new URLSearchParams(params), number = v => String(+v.toFixed(4));
  for (const key of ['backend', 'gpu', 'film', 'quality', 'build', 't']) next.delete(key);
  if (choice === 'webgl') next.set('backend', 'webgl'); else next.set('gpu', choice);
  next.set('view', preset.id); next.set('cam', [...camera.position, ...controls.target, framing].map(number).join());
  for (const key of ['season', 'hour', 'snow']) next.set(key, number(world[key]));
  next.set('weather', world.weather); next.set('explode', explodeTo); next.set('light', lightTo);
  // Software rendering would all but freeze the page in the full mode.
  next.set('render', software ? 'light' : mode);
  location.search = next;
}

const closeGPUs = () => { $('gpu-menu').hidden = true; $('gpu').setAttribute('aria-expanded', 'false'); };
async function openGPUs() {
  const menu = $('gpu-menu'); if (!menu.hidden) return closeGPUs();
  const note = document.createElement('p'); note.textContent = '検出中 / Detecting…'; menu.replaceChildren(note); menu.hidden = false; $('gpu').setAttribute('aria-expanded', 'true');
  const found = await findGPUs(graphics); if (menu.hidden || !note.isConnected) return;
  menu.replaceChildren(...found.map(g => {
    const b = document.createElement('button'), name = document.createElement('strong'), note = document.createElement('small'); b.type = 'button';
    b.setAttribute('aria-pressed', String(g === graphics)); b.dataset.gpu = g.choice; name.textContent = [g.api, g.name].filter(Boolean).join(' · ');
    note.textContent = [g === graphics && '使用中 / In use', g.software && 'ソフトウェア描画・低速 / Software, slow', g.choice === 'webgl' && 'レイトレ不可 / No ray tracing'].filter(Boolean).join(' · ');
    b.append(name, note); b.addEventListener('click', () => { if (g === graphics) closeGPUs(); else switchGPU(g); }); return b;
  }));
  if (found.filter(g => g.api === 'WEBGPU' && !g.software).length < 2) {
    const hint = document.createElement('p'); hint.innerHTML = bi('ほかのGPUがあるのに出ない場合は、OSのグラフィックス設定でこのブラウザーに割り当ててください。', 'If another GPU is missing, assign it to this browser in the OS graphics settings.'); menu.append(hint);
  }
  menu.querySelector('[aria-pressed=true]')?.focus();
}

function wire() {
  $('gpu').addEventListener('click', openGPUs);
  addEventListener('pointerdown', e => { if (!e.target.closest('#gpu-menu, #gpu')) closeGPUs(); });
  addEventListener('keydown', e => { if (e.key === 'Escape' && !$('gpu-menu').hidden) { closeGPUs(); $('gpu').focus(); } });
  for (const p of presets) { const b = document.createElement('button'); b.type = 'button'; b.innerHTML = bi(p.label, p.en ?? VIEWS[p.id]); b.dataset.camera = p.id; b.setAttribute('aria-pressed', 'false'); b.addEventListener('click', () => setPreset(p.id)); $('camera-presets').appendChild(b); }
  for (const [key, { label, en }] of Object.entries(WEATHER)) { const b = document.createElement('button'); b.type = 'button'; b.innerHTML = bi(label, en); b.dataset.weather = key; b.addEventListener('click', () => { setWeather(key); showWorld(); cancelTrace(); }); $('weather').appendChild(b); }
  $('season').addEventListener('input', e => { world.season = +e.target.value; showWorld(); cancelTrace(); }); $('hour').addEventListener('input', e => { world.hour = +e.target.value; showWorld(); cancelTrace(); });
  $('quality').addEventListener('change', e => setMode(e.target.value)); $('reset-view').addEventListener('click', () => setPreset(preset.id));
  $('film').addEventListener('click', () => play()); $('raytrace').addEventListener('click', startTrace); $('build').addEventListener('click', () => { cancelTrace(); building = 0; world.build = 0; explodeTo = 0; $('explode').setAttribute('aria-pressed', 'false'); });
  const toggle = (id, action) => $(id).addEventListener('click', () => { const on = $(id).getAttribute('aria-pressed') !== 'true'; $(id).setAttribute('aria-pressed', String(on)); if (id !== 'sound') cancelTrace(); action(on); });
  toggle('explode', on => { explodeTo = on ? 1 : 0; if (on) frameExploded(); else setPreset(preset.id); });
  toggle('illumination', on => { lightTo = on ? 1 : 0; if (on && U.night.value < .3) { world.hour = 18.6; showWorld(); } });
  toggle('sound', on => { if (on) sound.start().catch(() => $('sound').setAttribute('aria-pressed', 'false')); else sound.stop(); });
  $('save-image').addEventListener('click', () => {
    if (tracing?.shown) pipeline.present(); else draw(performance.now(), 0);
    capture = true; $('save-image').disabled = true;
    renderer.domElement.toBlob(blob => { capture = false; $('save-image').disabled = false; if (!blob) return; if (saveURL) URL.revokeObjectURL(saveURL); saveURL = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = saveURL; a.download = `Kinkakuji_${preset.id}.png`; a.click(); }, 'image/png');
  });
  addEventListener('resize', resize);
  const interrupt = () => { if (film.playing) { film.stop(); setWeather('clear', true); showFilm(false); setPreset('01'); showWorld(); } };
  renderer.domElement.addEventListener('pointerdown', interrupt);
  addEventListener('keydown', e => {
    if (['SELECT', 'INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
    if (e.key === 'Escape') { interrupt(); cancelTrace(); }
    const index = Number(e.key) - 1; if (index >= 0 && index < presets.length) setPreset(presets[index].id);
  });
  controls.addEventListener('change', cancelTrace);
}
// High enough to look down onto each floor.
function frameExploded() { controls.target.set(0, 10.6, 0); camera.position.set(17, 17, 43); fit(33); controls.update(); }
function play(time = 0) {
  closeGPUs();
  if (film.playing) { film.stop(); setWeather('clear', true); showFilm(false); setPreset('01'); showWorld(); return; }
  cancelTrace();
  building = null; explodeTo = lightTo = 0; for (const id of ['explode', 'illumination']) $(id).setAttribute('aria-pressed', 'false');
  setPreset('01'); film.start(time); showFilm(true);
}

async function loadFull() {
  if (params.has('lodonly') || mobile && !params.has('full')) return;
  const loaded = await loadPavilion(await asset('kinkakuji.glb', 'asset-model'), probe.pavilion);
  // Compile before the swap so the coarse model stays up without a hitch.
  scene.add(loaded.group, loaded.gardens.garden, loaded.gardens.rearGarden); loaded.gardens.rearGarden.visible = preset.id === '14'; loaded.gardens.garden.visible = preset.id !== '14';
  pavilion = loaded; stills = null; layers(); shadowKey = ''; if (mode === 'hybrid') reflections.enabled.value = -1; cancelTrace();
}

async function init() {
  await progress('描画を準備しています', 'Preparing the renderer', 8); renderer = await createRenderer();
  renderer.setPixelRatio(baseRatio()); renderer.setSize(innerWidth, innerHeight); renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.toneMapping = THREE.NoToneMapping;
  graphics = currentGPU(renderer, params.get('gpu')); $('gpu').textContent = [graphics.api, graphics.name].filter(Boolean).join(' · ');
  $('viewer').appendChild(renderer.domElement); renderer.domElement.addEventListener('contextmenu', e => e.preventDefault());
  if (!gpu()) { $('quality').querySelector('[value=hybrid]').disabled = true; $('raytrace').title = 'WebGPU対応のブラウザーで使えます / Requires a WebGPU browser'; }
  world.season = +(params.get('season') ?? 0); world.hour = +(params.get('hour') ?? 8.3); setWeather(params.get('weather') ?? 'clear', true); world.snow = params.has('snow') ? +params.get('snow') : world.season < .5 && !params.has('weather') ? 1 : world.snow;
  explodeTo = world.explode = +(params.get('explode') ?? 0); world.build = +(params.get('build') ?? 1); lightTo = world.illumination = +(params.get('light') ?? 0); updateWorld(+(params.get('t') ?? 3));
  const [config, lodBuffer, denoise] = await Promise.all([asset('scene.json', 'asset-config'), asset('kinkakuji-lod.glb', 'asset-lod'), gpu() ? asset('denoise.tza', 'asset-denoise') : null]);
  if (denoise) weights = URL.createObjectURL(new Blob([denoise]));
  presets = [...config.cameras, gardenCamera];
  await progress('庭を育てています', 'Growing the garden', 30); garden = createGarden(config.foliage, { density: +(params.get('density') ?? (mobile ? .45 : 1)) });
  await progress('空と光を整えています', 'Setting the sky and light', 50); probe = createProbe(renderer, garden); scene.environment = probe.sky; scene.fogNode = fog(fogColor, fogAmount);
  lod = await loadPavilion(lodBuffer, probe.pavilion, { lod: true }); interior = createInterior(probe.pavilion);
  leaves = createLeaves(renderer, garden.grove); water = createWater(garden.waterGeometry, ISLANDS, { resolution: mobile ? .35 : .5 });
  scene.add(createSky(), garden.group, lod.group, interior, leaves.mesh, water.mesh);
  sun = new THREE.DirectionalLight(0xffffff, 1); sun.castShadow = true; sun.shadow.mapSize.setScalar(mobile ? 1024 : 3072); sun.shadow.bias = -.0002; sun.shadow.normalBias = .035; sun.shadow.autoUpdate = false; sun.shadow.camera.near = 1; sun.shadow.camera.far = 230;
  sun.shadow.camera.layers.set(0); sun.shadow.camera.layers.enable(LAYER_LOD); sun.shadow.camera.layers.enable(LAYER_SHADOW); scene.add(sun, sun.target);
  const lamp = new THREE.PointLight(0xffa04a, 0, 40, 1.6); lamp.position.set(5, 1.2, 14); scene.add(lamp);
  controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = true; controls.dampingFactor = .075; controls.minDistance = .15; controls.maxDistance = 130; controls.maxPolarAngle = Math.PI * .65;
  film = new Film(camera, controls); pipeline = new Pipeline(renderer, scene, camera, sun);
  particles = createParticles({ anchor: pipeline }); addGoldLeaf(particles, lod.group, pipeline); pipeline.build(particles);
  wire(); setMode('realtime'); setPreset(params.get('view') ?? '01');
  if (params.has('cam')) { const v = params.get('cam').split(',').map(Number); camera.position.fromArray(v); controls.target.fromArray(v, 3); fit(v[6] ?? 40); controls.update(); }
  else if (world.explode) frameExploded();
  $('explode').setAttribute('aria-pressed', String(explodeTo > 0)); $('illumination').setAttribute('aria-pressed', String(lightTo > 0));
  const traceFirst = params.get('quality') === 'high' || params.get('render') === 'pathtrace', requested = !traceFirst && params.get('render') || (mobile ? 'light' : 'realtime');
  if (frozen) await loadFull();
  if (requested !== 'realtime') setMode(requested);
  if (params.has('film')) { play(+params.get('film') || 0); }
  showWorld(); updateLamp = () => { lamp.intensity = 95 * U.illumination.value; };
  await progress('金箔と水面を仕上げています', 'Finishing the gold and water', 75);
  if (frozen) {
    const gpuTimes = [];
    for (let i = 0; i < +params.get('frames'); i++) { await new Promise(requestAnimationFrame); draw(performance.now() + i * 1000, params.has('film') ? 0 : .016); const t = performance.now(); await renderer.backend.device?.queue.onSubmittedWorkDone(); gpuTimes.push(Math.round(performance.now() - t)); }
    $('loading').classList.add('done'); ready = true; report(); window.__kinkakuji.visible = await leaves.visible(); window.__kinkakuji.gpuTimes = gpuTimes;
    // Drives the checks in tools/: apply state, render a few frames, report.
    window.__inspect = async ({ state = {}, weather, view, cam, render, filmTime, explode, count = 3, trace = 0 }) => {
      if (render && render !== mode) setMode(render);
      if (view) setPreset(view);
      if (weather) setWeather(weather, true);
      Object.assign(world, state); if ('explode' in state) { explodeTo = world.explode; if (explodeTo) frameExploded(); } if ('illumination' in state) lightTo = world.illumination; updateWorld();
      if (cam) { camera.position.fromArray(cam); controls.target.fromArray(cam, 3); fit(cam[6] ?? 40); controls.update(); }
      if (filmTime !== undefined) { if (!film.playing) play(filmTime); film.time = filmTime; }
      for (let i = 0; i < count; i++) { await new Promise(requestAnimationFrame); draw(performance.now() + i * 1000, film.playing ? 0 : .016); await renderer.backend.device?.queue.onSubmittedWorkDone(); }
      if (trace) { await startTrace(); for (let i = 0; i < trace; i++) { await new Promise(requestAnimationFrame); traceFrame(); await renderer.backend.device.queue.onSubmittedWorkDone(); } }
      if (film.playing && filmTime === undefined) { film.stop(); showFilm(false); }
      report(); window.__kinkakuji.visible = await leaves.visible(); return window.__kinkakuji;
    };
    return;
  }
  draw(performance.now(), .016); await progress('準備ができました', 'Ready', 100); $('loading').classList.add('done'); ready = true;
  for (const id of ['quality', 'reset-view', 'save-image', 'film', 'build', 'explode', 'illumination', 'sound', 'gpu']) $(id).disabled = false;
  requestAnimationFrame(animate); await loadFull();
  $('raytrace').disabled = !gpu(); if (traceFirst) startTrace();
}
init().catch(fail);

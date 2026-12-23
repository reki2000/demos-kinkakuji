import * as THREE from 'three/webgpu';
import { world } from './state.js';
import { grade } from './pipeline.js';

export const DURATION = 90;
const ease = t => t * t * (3 - 2 * t), v = (...a) => new THREE.Vector3(...a);

// Each shot moves between two framings; `focus` switches on depth of field.
const SHOTS = [
  { to: 16, from: [v(26, .55, 46), v(0, 3.2, 0)], end: [v(35, 1.0, 62), v(0, 4.4, 0)], fov: 25, caption: ['応永四年　北山殿', 'Kitayama Villa, 1397'] },
  { to: 27, from: [v(3.52, 9.10, 4.55), v(3.29, 9.20, 3.29)], end: [v(3.86, 9.22, 4.02), v(3.29, 9.20, 3.29)], fov: 32, aperture: 1.1, caption: ['風鐸', 'Wind bell'] },
  { to: 41, from: [v(1.2, 2.3, 13.6), v(.6, 6.1, 5.2)], end: [v(-2.6, 2.7, 12.4), v(-.4, 6.3, 5.2)], fov: 30, aperture: .4, caption: ['軒裏に映る水', 'Water light beneath the eaves'] },
  { to: 51, from: [v(3.1, 11.5, 2.2), v(0, 12.0, -.25)], end: [v(2.7, 12.25, -2.6), v(0, 12.05, -.25)], fov: 23, aperture: .8, caption: ['鳳凰', 'The phoenix'] },
  { to: 79, from: [v(-24, 2.0, 60), v(0, 4.2, 0)], end: [v(44, 3.4, 58), v(0, 4.2, 0)], fov: 23, caption: ['春夏秋冬', 'Four seasons'] },
  { to: 90, from: [v(33, 1.2, 60), v(0, 3.9, 0)], end: [v(41.9, 1.7, 79.6), v(0, 3.3, 0)], fov: 21, caption: ['鏡湖', 'The mirror pond'] },
];

const KEYS = {
  season: [[0, 0], [51, 0], [54, .55], [59.5, 1.03], [63, 1.12], [68, 2], [74, 3], [79, 3.12], [90, 3.3]],
  hour: [[0, 7.02], [16, 7.35], [27, 7.75], [41, 8.7], [51, 9.4], [79, 15.4], [80, 16.55], [90, 18.4]],
  snow: [[0, .85], [27, 1], [51, 1], [55, .25], [57, 0], [90, 0]],
  snowfall: [[0, .4], [14, .65], [27, .6], [36, 0], [90, 0]],
  overcast: [[0, .1], [16, .22], [27, .12], [36, 0], [90, 0]],
  mist: [[0, 1], [16, .8], [36, .3], [79, .14], [90, .4]],
  wind: [[0, .15], [16, .6], [27, .35], [60, .5], [90, .2]],
  build: [[0, 0], [1.2, 0], [13.6, 1], [90, 1]],
  illumination: [[0, 0], [80, 0], [88, 1], [90, 1]],
};
const at = (keys, t) => { let i = 1; while (i < keys.length - 1 && keys[i][0] < t) i++; const [a, b] = [keys[i - 1], keys[i]]; return a[1] + (b[1] - a[1]) * ease(THREE.MathUtils.clamp((t - a[0]) / (b[0] - a[0]), 0, 1)); };

export class Film {
  constructor(camera, controls) { this.camera = camera; this.controls = controls; this.playing = false; this.time = 0; }

  start(time = 0) { this.saved ??= { ...world }; this.playing = true; this.time = time; this.shot = -1; }

  stop() {
    if (!this.playing) return;
    this.playing = false; grade.fade.value = 1; world.build = 1; world.rainfall = 0; world.wetness = 0; this.saved = null;
  }

  update(delta) {
    this.time += delta;
    if (this.time >= DURATION) { this.time = DURATION; this.apply(); this.stop(); return { finished: true }; }
    return this.apply();
  }

  apply() {
    const t = this.time;
    for (const key in KEYS) world[key] = at(KEYS[key], t);
    world.rainfall = world.wetness = world.explode = 0;
    const index = SHOTS.findIndex(s => t <= s.to), shot = SHOTS[index], begin = index ? SHOTS[index - 1].to : 0, k = (t - begin) / (shot.to - begin), changed = index !== this.shot;
    this.shot = index;
    this.camera.position.lerpVectors(shot.from[0], shot.end[0], ease(k)); this.controls.target.lerpVectors(shot.from[1], shot.end[1], ease(k));
    this.camera.fov = shot.fov * Math.max(1, .85 / this.camera.aspect); this.camera.lookAt(this.controls.target); this.camera.updateProjectionMatrix();
    grade.focus.value = this.camera.position.distanceTo(this.controls.target); grade.aperture.value = shot.aperture ?? 0;
    // Dip to black between shots, and longer at the ends.
    const edge = Math.min((t - begin) / (index ? .5 : 1.8), (shot.to - t) / (index === SHOTS.length - 1 ? 2.2 : .5));
    grade.fade.value = ease(THREE.MathUtils.clamp(edge, 0, 1));
    return { changed, index, caption: k > .06 && k < .55 ? shot.caption : null };
  }
}

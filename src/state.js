// World state: season, clock, weather and construction. Every material reads the
// uniforms below; `updateWorld` is the only place that derives them.
import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';

export const POND = -0.115;
export const FLOW = .4;
export const LAYER_FULL = 1, LAYER_LOD = 2, LAYER_FX = 3;
// Leaves are culled separately for each of the passes that draw them.
export const LAYER_VIEW = 4, LAYER_MIRROR = 5, LAYER_SHADOW = 6;
const LATITUDE = THREE.MathUtils.degToRad(35.04);
const { clamp, lerp, smoothstep } = THREE.MathUtils;

export const world = {
  season: 0, hour: 7.6, weather: 'clear',
  overcast: 0, snowfall: 0, rainfall: 0, snow: 1, wetness: 0, mist: .5, wind: .35,
  build: 1, explode: 0, illumination: 0, time: 0,
};

export const WEATHER = {
  clear: { label: '晴', en: 'Clear', overcast: 0, snowfall: 0, rainfall: 0, mist: .07, wind: .35 },
  snow: { label: '雪', en: 'Snow', overcast: .72, snowfall: 1, rainfall: 0, mist: .5, wind: .3 },
  rain: { label: '雨', en: 'Rain', overcast: .85, snowfall: 0, rainfall: 1, mist: .36, wind: .6 },
  mist: { label: '霧', en: 'Mist', overcast: .3, snowfall: 0, rainfall: 0, mist: 1, wind: .1 },
};

const color = () => uniform(new THREE.Color(0, 0, 0));
export const U = {
  // `flow` paces wind and water; `time` paces everything that falls.
  time: uniform(0), flow: uniform(0), wind: uniform(.3), snow: uniform(0), wet: uniform(0), rain: uniform(0), snowfall: uniform(0), mist: uniform(0),
  overcast: uniform(0), night: uniform(0), build: uniform(1), lift: uniform(new THREE.Vector4()), illumination: uniform(0), hybrid: uniform(0), cutaway: uniform(0),
  sunDirection: uniform(new THREE.Vector3(0, 1, 0)), lightDirection: uniform(new THREE.Vector3(0, 1, 0)),
  sunDisc: color(), lightColor: color(), zenith: color(), horizon: color(), glow: color(), ambient: color(),
  leaf: uniform(0), blossom: uniform(0), autumn: uniform(0), petals: uniform(0), falling: uniform(0), summer: uniform(0),
};

const DAYS = [15, 95, 200, 328, 380];
export function dayOfYear(season) {
  const i = Math.min(3, Math.floor(season));
  return lerp(DAYS[i], DAYS[i + 1], season - i);
}

// Solar position for Kyoto. +X is east, +Z south, so the front faces the noon sun.
export function solarDirection(season, hour, target = new THREE.Vector3()) {
  const day = dayOfYear(season), b = 2 * Math.PI * (day - 81) / 364;
  const declination = THREE.MathUtils.degToRad(23.45) * Math.sin(b);
  const equation = (9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b)) / 60;
  const angle = (hour + (135.73 - 135) / 15 + equation - 12) * Math.PI / 12;
  const up = Math.sin(LATITUDE) * Math.sin(declination) + Math.cos(LATITUDE) * Math.cos(declination) * Math.cos(angle);
  const south = Math.sin(LATITUDE) * Math.cos(declination) * Math.cos(angle) - Math.cos(LATITUDE) * Math.sin(declination);
  return target.set(-Math.cos(declination) * Math.sin(angle), up, south).normalize();
}

// Sky colours by solar elevation in degrees: zenith, horizon, glow around the sun.
const SKY = [
  [-18, [.0045, .008, .019], [.010, .017, .034], [0, 0, 0]],
  [-9, [.007, .015, .042], [.035, .042, .075], [.05, .022, .012]],
  [-3, [.035, .072, .17], [.30, .20, .20], [.62, .22, .055]],
  [2, [.09, .18, .38], [.62, .43, .33], [1.5, .56, .14]],
  [9, [.13, .28, .60], [.72, .66, .60], [1.15, .68, .30]],
  [28, [.13, .32, .74], [.64, .78, .92], [.55, .46, .32]],
  [75, [.11, .30, .76], [.58, .75, .95], [.42, .38, .30]],
];
const table = (elevation, column) => {
  let i = 1;
  while (i < SKY.length - 1 && SKY[i][0] < elevation) i++;
  const [a, b] = [SKY[i - 1], SKY[i]], t = clamp((elevation - a[0]) / (b[0] - a[0]), 0, 1);
  return a[column].map((v, k) => lerp(v, b[column][k], t));
};
const bump = (x, center, width) => Math.max(0, 1 - Math.abs(x - center) / width);
const moon = new THREE.Vector3(.52, .62, .58).normalize();

export function updateWorld(delta = 0) {
  const s = world.season;
  world.time += delta;
  U.time.value = world.time; U.flow.value = world.time * FLOW;
  const sun = solarDirection(s, world.hour, U.sunDirection.value);
  const elevation = THREE.MathUtils.radToDeg(Math.asin(sun.y));
  const night = smoothstep(-elevation, 2, 11), grey = world.overcast;
  const airMass = 1 / (Math.max(0, sun.y) + .15 * Math.pow(93.885 - (90 - Math.max(-2, elevation)), -1.253) + .012);
  const up = smoothstep(elevation, -1.2, 3.5), clearness = Math.pow(1 - grey, 1.6);
  U.sunDisc.value.setRGB(...[.055, .125, .29].map(tau => Math.exp(-tau * airMass) * up));
  if (elevation > -3) {
    U.lightDirection.value.copy(sun);
    if (sun.y < .012) U.lightDirection.value.setY(.012).normalize();
    U.lightColor.value.copy(U.sunDisc.value).multiplyScalar(4.7 * clearness);
  } else {
    U.lightDirection.value.copy(moon);
    U.lightColor.value.setRGB(.085, .118, .18).multiplyScalar(smoothstep(-elevation, 3, 10) * (1 - grey * .8));
  }
  const zenith = U.zenith.value.setRGB(...table(elevation, 1)), horizon = U.horizon.value.setRGB(...table(elevation, 2));
  U.glow.value.setRGB(...table(elevation, 3)).multiplyScalar(1 - grey);
  const luminance = horizon.r * .3 + horizon.g * .5 + horizon.b * .2;
  const cloud = new THREE.Color(luminance * .79, luminance * .83, luminance * .88);
  zenith.lerp(cloud, grey * .94); horizon.lerp(cloud, grey * .9);
  U.ambient.value.copy(zenith).lerp(horizon, .45);
  U.night.value = night; U.overcast.value = grey;
  U.wind.value = world.wind; U.snow.value = world.snow; U.wet.value = world.wetness; U.rain.value = world.rainfall; U.snowfall.value = world.snowfall;
  U.mist.value = world.mist; U.build.value = world.build;
  U.illumination.value = world.illumination * night;
  const e = smoothstep(world.explode, 0, 1);
  U.lift.value.set(2.9 * e, 2.7 * e, 1.6 * e, 2.7 * e);
  U.cutaway.value = smoothstep(world.explode, .35, .95);
  // Deciduous cycle. `s` wraps from late autumn back to winter.
  U.leaf.value = smoothstep(s, .92, 1.45) * (1 - smoothstep(s, 3.18, 3.62));
  U.blossom.value = smoothstep(s, .72, .95) * (1 - smoothstep(s, 1.08, 1.38));
  U.autumn.value = smoothstep(s, 2.3, 2.95);
  U.summer.value = bump(s, 2, 1);
  U.petals.value = bump(s, 1.12, .28);
  U.falling.value = bump(s, 3.2, .45);
  return { elevation, night };
}

// Weather is a target; accumulation, melting and drying take time.
export function stepWeather(delta) {
  const target = WEATHER[world.weather], approach = (key, value, rate) => {
    world[key] += clamp(value - world[key], -rate * delta, rate * delta);
  };
  for (const key of ['overcast', 'snowfall', 'rainfall', 'mist', 'wind']) approach(key, target[key], .28);
  const cold = world.season < .62 || world.season > 3.62;
  if (world.weather === 'snow') approach('snow', 1, .085);
  else if (world.rainfall > .3 || !cold) approach('snow', 0, world.rainfall > .3 ? .12 : .22);
  approach('wetness', world.rainfall > .2 ? 1 : world.snow > .05 && !cold ? .7 : 0, world.rainfall > .2 ? .3 : .05);
}

export function setWeather(name, instant = false) {
  world.weather = name;
  if (!instant) return;
  const target = WEATHER[name];
  for (const key of ['overcast', 'snowfall', 'rainfall', 'mist', 'wind']) world[key] = target[key];
  world.snow = name === 'snow' ? 1 : 0;
  world.wetness = name === 'rain' ? 1 : 0;
}

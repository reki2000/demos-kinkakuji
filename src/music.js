// Background music, synthesized on the spot: koto, shakuhachi, flute, shō and rin.
// The season, hour and weather choose the piece; the viewpoint chooses who plays it.

// Pentatonic modes, in semitones above the root.
const MODES = { miyako: [0, 1, 5, 7, 8], kumoi: [0, 2, 3, 7, 8], ritsu: [0, 2, 5, 7, 9], ryo: [0, 2, 4, 7, 9], yo: [0, 2, 5, 7, 10] };

// Phrases of eight beats in scale steps (5 = an octave): `step:beats`, `-` rests,
// `~` presses the string after plucking and `'` adds a short upper grace note.
export const PIECES = {
  spring: { mode: 'ritsu', root: 62, bpm: 54, phrases: ['3:1 5:1 6:2 5:1 3:1 2:2', "2:1 3:1 5:1.5 6:.5 8:2~ 6:1 -:1", "8:1.5' 6:.5 5:1 6:1 3:2 2:1 -:1", "2:1 1:1 2:1 3:1 0:3~ -:1"] },
  summer: { mode: 'yo', root: 64, bpm: 50, phrases: ["5:2' 4:1 3:1 2:2 -:2", '2:1 3:1 4:1 5:1 7:3~ -:1', "7:1 6:1 5:1.5' 4:.5 3:2 -:2", '3:1 2:1 1:2 0:3 -:1'] },
  autumn: { mode: 'kumoi', root: 62, bpm: 48, phrases: ["5:2 4:1 3:2~ 2:1 -:2", "3:1 5:1 6:1.5' 7:.5 6:1 5:2 -:1", "8:2~ 7:1 6:1 5:1 4:1 3:2", '2:1 1:1 2:1 1:1 0:3 -:1'] },
  winter: { mode: 'miyako', root: 62, bpm: 44, phrases: ['3:2 5:2 4:1 3:2 -:1', "5:1 6:1 5:2~ 3:2 -:2", "8:1.5' 6:.5 5:2 4:1 3:2 -:1", '3:1 2:1 1:2~ 0:3 -:1'] },
  night: { mode: 'miyako', root: 57, bpm: 40, phrases: ['5:3~ 4:1 3:3 -:1', "3:1 5:1 7:3' 6:1 -:2", '8:2 6:1 5:2~ 4:1 -:2', '3:2 2:1 1:1 0:3 -:1'] },
  rain: { mode: 'kumoi', root: 59, bpm: 46, phrases: ["6:1 5:1 3:2 5:1 3:1 -:2", '2:1 3:1 5:2~ 4:1 3:2 -:1', "7:1.5' 6:.5 5:1 3:1 4:1 3:2 -:1", '3:1 2:1 1:2 0:3 -:1'] },
  snow: { mode: 'miyako', root: 60, bpm: 38, phrases: ['5:3 -:1 3:3~ -:1', "8:2 7:1 6:1 5:3 -:1", '3:1 5:1 4:2~ 3:3 -:1', '2:2 1:2 0:3 -:1'] },
  mist: { mode: 'ritsu', root: 57, bpm: 38, phrases: ['3:3 5:2 -:3', "6:2~ 5:1 3:3 -:2", "8:3' 6:1 5:3 -:1", '3:2 2:2 0:3 -:1'] },
};
const FORM = [0, 1, 0, 2, 3, 1, 2, 3];

// lead: melody instrument; relief: takes over every third phrase; octave shifts the melody.
export const ENSEMBLES = {
  '01': { lead: 'shakuhachi', relief: 'koto', accompaniment: 'broken' },
  14: { lead: 'koto', octave: -1, accompaniment: 'bass' },
  12: { lead: 'koto', octave: -1, accompaniment: 'bass', relief: 'shakuhachi', rin: true },
  16: { lead: 'koto', accompaniment: 'ripple' },
  17: { lead: 'rin', octave: 1, accompaniment: 'bass' },
  10: { lead: 'flute', octave: 1, accompaniment: null, sho: true, rin: true },
  garden: { lead: 'shakuhachi', relief: 'koto', accompaniment: 'ripple', sho: true },
};
const FILM_VIEWS = ['garden', '17', '16', '10', '01', 'garden'];

export function chooseMood({ season, rainfall, snowfall, mist, weather }, night) {
  if (rainfall > .3) return 'rain';
  if (snowfall > .3) return 'snow';
  if (weather === 'mist') return 'mist';
  if (night > .5) return 'night';
  return ['winter', 'spring', 'summer', 'autumn'][Math.round(season) % 4];
}

const parse = phrase => phrase.split(' ').map(token => { const [, step, beats, mark] = /^(-|\d+):([\d.]+)([~']?)$/.exec(token); return { step: step === '-' ? null : +step, beats: +beats, mark }; });
const vary = (value, by) => value * (1 + (Math.random() * 2 - 1) * by);

export class Music {
  constructor(context, output, space, noise) {
    Object.assign(this, { context, noise, strings: new Map(), bus: null, key: '', next: 0, count: 0, wanted: '', since: 0 });
    this.dry = context.createGain(); this.dry.gain.value = 1.9; this.dry.connect(output); this.send = context.createGain(); this.send.gain.value = 1.7; this.send.connect(space);
  }

  // Phrases are scheduled whole and ahead of time, so slow frames cannot break the rhythm.
  update(now, { mood, view, film = null }) {
    const key = film === null ? `${mood}/${view}` : 'film';
    if (key !== this.wanted) { this.wanted = key; this.since = now; }
    // Let sliders settle before changing the piece, then fade from one to the next.
    if (key !== this.key && (!this.key || now - this.since > 1.2)) {
      this.leave(now); this.next = now + (this.key ? 1.8 : .4); this.key = key; this.count = 0;
      this.bus = this.context.createGain(); this.bus.connect(this.dry); this.bus.connect(this.send);
    }
    if (this.next < now) this.next = now + .15;
    if (this.key !== key || this.next > now + 2.5) return;
    if (film !== null) view = FILM_VIEWS[film];
    this.next += this.phrase(this.next, PIECES[mood], ENSEMBLES[view] ?? ENSEMBLES['01'], film !== null);
  }

  leave(now, seconds = 2.6) {
    const bus = this.bus; if (!bus) return; this.bus = null;
    bus.gain.setValueAtTime(1, now); bus.gain.linearRampToValueAtTime(0, now + seconds); setTimeout(() => bus.disconnect(), (seconds + 1) * 1000);
  }

  // Returns the length of the phrase in seconds.
  phrase(start, piece, ensemble, common = false) {
    const beat = 60 / piece.bpm, mode = MODES[piece.mode], count = this.count++, last = count % FORM.length === FORM.length - 1;
    // The film changes piece between phrases, so there everything shares one root.
    const root = common ? 62 : piece.root, pitch = step => 440 * 2 ** ((root + mode[((step % 5) + 5) % 5] + 12 * Math.floor(step / 5) - 69) / 12);
    const lead = ensemble.relief && count % 3 === 2 ? ensemble.relief : ensemble.lead, shift = 5 * (lead === ensemble.lead ? ensemble.octave ?? 0 : 0);
    let at = start + beat * .02;
    for (const { step, beats, mark } of parse(piece.phrases[FORM[count % FORM.length]])) {
      if (step !== null) {
        const f = pitch(step + shift), upper = pitch(step + shift + 1), t = at + Math.random() * .025, length = beats * beat;
        if (lead === 'shakuhachi' || lead === 'flute') this.breath(t, f, length * .96, { from: mark === "'" ? upper : f * .965, flute: lead === 'flute' });
        else if (lead === 'rin') this.rin(t, f, .05);
        else {
          if (mark === "'") this.koto(t - .09, upper, .12);
          this.koto(t, f, .30, mark === '~' ? upper : null);
          if (beats >= 2 && Math.random() < .5) this.koto(t + beat, f / 2, .13);
        }
      }
      at += beats * beat;
    }
    const pluck = (beats, step, gain) => this.koto(start + beats * beat + Math.random() * .02, pitch(step), vary(gain, .15));
    // Only root, fourth and fifth accompany: the narrow steps belong to the melody.
    const second = count % 2 ? 2 : 3;
    if (ensemble.accompaniment === 'bass') { pluck(0, -10, .26); pluck(4, second - 10, .20); if (count % 2) pluck(6.5, -5, .11); }
    if (ensemble.accompaniment === 'broken') [[0, -5, .22], [1, second - 5, .12], [2, 0, .13], [4, -5, .18], [5, second - 5, .11], [6, 0, .11]].forEach(n => pluck(...n));
    if (ensemble.accompaniment === 'ripple') { pluck(0, -10, .20); for (let i = 0; i < 12; i++) if (i % 4 !== 3) pluck(.5 + i * .5, [-5, second - 5, 0, second][i % 4], .075); }
    if (ensemble.sho) this.sho(start, [0, 3, 5, second + 5].map(pitch), beat * 8);
    if (ensemble.rin && count % 2 === 0) this.rin(start, pitch(5), .045);
    // A light downward run closes the piece, followed by a longer pause.
    if (last && ensemble.accompaniment && ensemble.accompaniment !== 'bass') for (let i = 0; i < 9; i++) this.koto(start + beat * 6.4 + i * .085 + i * i * .004, pitch(10 - i), .055 + i * .006);
    return beat * (last ? 12 : count % 2 ? 9 : 8);
  }

  // Karplus–Strong string. Each pitch is computed once; playback rate corrects its tuning.
  string(frequency) {
    const key = Math.round(12 * Math.log2(frequency / 440)), cached = this.strings.get(key); if (cached) return cached;
    const c = this.context, rate = c.sampleRate, period = Math.max(2, Math.round(rate / frequency - .5)), length = Math.round(rate * 4), buffer = c.createBuffer(1, length, rate), d = buffer.getChannelData(0), raw = new Float32Array(period);
    let low = 0; for (let i = 0; i < period; i++) raw[i] = low += (Math.random() * 2 - 1 - low) * .55;
    // Plucking near the bridge cancels some harmonics and gives the koto its bite.
    const near = Math.max(1, Math.round(period * .13)); for (let i = 0; i < period; i++) d[i] = raw[i] - raw[(i + near) % period];
    const loss = .001 ** (1 / (frequency * Math.min(6, 5.5 * Math.sqrt(220 / frequency))));
    for (let i = period; i < length; i++) d[i] = (d[i - period] + (i > period ? d[i - period - 1] : 0)) * .5 * loss;
    let peak = 0; for (let i = 0; i < length; i++) peak = Math.max(peak, Math.abs(d[i]));
    for (let i = 0; i < length; i++) d[i] *= Math.min(1, (length - i) / (rate * .4)) / peak;
    const result = { buffer, tune: frequency * (period + .5) / rate }; this.strings.set(key, result); return result;
  }

  koto(t, frequency, gain, press = null) {
    const c = this.context, { buffer, tune } = this.string(frequency), source = c.createBufferSource(), tone = c.createBiquadFilter(), level = c.createGain(), pan = c.createStereoPanner();
    source.buffer = buffer; source.playbackRate.setValueAtTime(tune, t);
    if (press) { source.playbackRate.setValueAtTime(tune, t + .32); source.playbackRate.linearRampToValueAtTime(tune * press / frequency, t + .5); source.playbackRate.setValueAtTime(tune * press / frequency, t + .8); source.playbackRate.linearRampToValueAtTime(tune, t + 1.05); }
    tone.type = 'lowpass'; tone.frequency.value = 1500 + gain * 7000; level.gain.value = gain * 1.35; pan.pan.value = Math.max(-.45, Math.min(.45, Math.log2(frequency / 294) * .22));
    source.connect(tone).connect(level).connect(pan).connect(this.bus); source.start(t);
  }

  // Bamboo flutes: a few harmonics, breath around the pitch, and vibrato that arrives late.
  breath(t, frequency, length, { from, flute = false }) {
    const c = this.context, level = c.createGain(), pan = c.createStereoPanner(), end = t + length, release = .22, peak = flute ? .050 : .085, attack = Math.min(.16, length * .3);
    level.gain.setValueAtTime(0, t); level.gain.linearRampToValueAtTime(peak, t + attack); level.gain.linearRampToValueAtTime(peak * .72, t + length * .6); level.gain.linearRampToValueAtTime(0, end + release);
    pan.pan.value = flute ? .2 : -.12; level.connect(pan).connect(this.bus);
    const vibrato = c.createOscillator(), depth = c.createGain(); vibrato.frequency.value = vary(4.3, .08); depth.gain.setValueAtTime(0, t); depth.gain.setValueAtTime(0, t + length * .4); depth.gain.linearRampToValueAtTime(length > 1.4 ? 16 : 5, end); vibrato.connect(depth); vibrato.start(t); vibrato.stop(end + release);
    for (const [ratio, amount] of flute ? [[1, 1], [2, .34], [3, .16], [4, .05]] : [[1, 1], [2, .20], [3, .13], [4, .03]]) {
      const o = c.createOscillator(), g = c.createGain(); g.gain.value = amount; o.frequency.setValueAtTime(from * ratio, t); o.frequency.exponentialRampToValueAtTime(frequency * ratio, t + .13);
      depth.connect(o.detune); o.connect(g).connect(level); o.start(t); o.stop(end + release + .02);
    }
    const air = c.createBufferSource(), band = c.createBiquadFilter(), puff = c.createGain(); air.buffer = this.noise; air.loop = true; band.type = 'bandpass'; band.frequency.value = frequency * 2; band.Q.value = 1.4;
    puff.gain.setValueAtTime(flute ? .5 : 1.1, t); puff.gain.exponentialRampToValueAtTime(flute ? .16 : .34, t + .22); air.connect(band).connect(puff).connect(level); air.start(t, Math.random() * 3); air.stop(end + release);
  }

  // Shō: a held chord of free reeds that swells and fades with the breath.
  sho(t, frequencies, length) {
    const c = this.context, level = c.createGain(), tone = c.createBiquadFilter(); tone.type = 'lowpass'; tone.frequency.setValueAtTime(900, t); tone.frequency.linearRampToValueAtTime(2300, t + length * .55); tone.frequency.linearRampToValueAtTime(900, t + length);
    level.gain.setValueAtTime(0, t); level.gain.linearRampToValueAtTime(.018, t + length * .5); level.gain.linearRampToValueAtTime(0, t + length + .6); tone.connect(level).connect(this.bus);
    for (const f of frequencies) for (const detune of [-2.5, 2.5]) { const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f * 2; o.detune.value = detune; o.connect(tone); o.start(t); o.stop(t + length + .65); }
  }

  // Rin: a small bowl gong whose paired partials beat slowly.
  rin(t, frequency, gain) {
    const c = this.context;
    for (const [ratio, amount, decay] of [[1, 1, 5.5], [1.0022, .7, 5], [2.76, .26, 2.4], [5.4, .08, .9]]) {
      const o = c.createOscillator(), g = c.createGain(); o.frequency.value = frequency * ratio; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain * amount, t + .006); g.gain.exponentialRampToValueAtTime(.00002, t + decay);
      o.connect(g).connect(this.bus); o.start(t); o.stop(t + decay);
    }
  }
}

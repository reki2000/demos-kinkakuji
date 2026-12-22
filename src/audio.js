import { world, U } from './state.js';

// Everything is synthesized: wind, water, rain, seasonal animals, wind bells and a
// sparse plucked-string improvisation, so the page needs no recordings.
const SCALE = [146.83, 155.56, 196, 220, 233.08, 293.66, 311.13, 392, 440, 466.16, 587.33];

export class Sound {
  constructor() { this.enabled = false; }

  async start() {
    if (!this.context) this.#build();
    await this.context.resume(); this.enabled = true; this.master.gain.setTargetAtTime(.8, this.context.currentTime, .5);
  }

  stop() { this.enabled = false; this.master?.gain.setTargetAtTime(0, this.context.currentTime, .2); }

  #build() {
    const context = this.context = new AudioContext(), rate = context.sampleRate;
    this.master = context.createGain(); this.master.gain.value = 0;
    const limiter = context.createDynamicsCompressor(); this.master.connect(limiter).connect(context.destination);
    const impulse = context.createBuffer(2, rate * 3.2, rate);
    for (let c = 0; c < 2; c++) { const d = impulse.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 3.4) * .5; }
    this.space = context.createConvolver(); this.space.buffer = impulse; const wet = context.createGain(); wet.gain.value = .5; this.space.connect(wet).connect(this.master);
    const noise = context.createBuffer(1, rate * 5, rate), n = noise.getChannelData(0); let brown = 0;
    for (let i = 0; i < n.length; i++) { const white = Math.random() * 2 - 1; brown = (brown + .02 * white) / 1.02; n[i] = brown * 2.2 + white * .11; }
    const bed = (type, frequency, q) => {
      const source = context.createBufferSource(), filter = context.createBiquadFilter(), gain = context.createGain();
      source.buffer = noise; source.loop = true; filter.type = type; filter.frequency.value = frequency; filter.Q.value = q; gain.gain.value = 0;
      source.connect(filter).connect(gain).connect(this.master); source.start(0, Math.random() * 4); return { filter, gain };
    };
    this.wind = bed('bandpass', 380, .6); this.water = bed('lowpass', 520, .3); this.rain = bed('highpass', 2100, .2); this.next = {};
  }

  tone(frequency, { at = 0, attack = .003, decay = 2, gain = .05, type = 'sine', pan = 0, glide = null } = {}) {
    const c = this.context, t = c.currentTime + at, oscillator = c.createOscillator(), envelope = c.createGain(), panner = c.createStereoPanner();
    oscillator.type = type; oscillator.frequency.setValueAtTime(frequency, t); if (glide) oscillator.frequency.exponentialRampToValueAtTime(glide, t + decay * .7);
    envelope.gain.setValueAtTime(0, t); envelope.gain.linearRampToValueAtTime(gain, t + attack); envelope.gain.exponentialRampToValueAtTime(.00005, t + attack + decay); panner.pan.value = pan;
    oscillator.connect(envelope).connect(panner); panner.connect(this.master); panner.connect(this.space); oscillator.start(t); oscillator.stop(t + attack + decay + .05);
  }

  // Bronze bell: inharmonic partials whose upper members die first.
  bell(strength = 1, pitch = 1180 * (1 + Math.random() * .22)) {
    const pan = Math.random() * 1.4 - .7;
    [[1, 3.4], [2.41, 2.2], [3.86, 1.4], [5.93, .7], [8.2, .35]].forEach(([ratio, decay], i) => this.tone(pitch * ratio * (1 + (Math.random() - .5) * .003), { decay, gain: .030 * strength / (i * .9 + 1), pan }));
  }

  temple() { [[1, 11], [1.007, 10], [2.02, 6], [2.74, 4.2], [4.1, 2]].forEach(([ratio, decay], i) => this.tone(92 * ratio, { decay, attack: .012, gain: .16 / (i + 1) })); }

  // Karplus–Strong string, excited by a short noise burst.
  pluck(frequency, gain = .22) {
    const c = this.context, length = Math.round(c.sampleRate * 3.4), buffer = c.createBuffer(1, length, c.sampleRate), d = buffer.getChannelData(0), period = Math.round(c.sampleRate / frequency);
    for (let i = 0; i < period; i++) d[i] = (Math.random() * 2 - 1) * (1 - Math.abs(i / period - .3) * .6);
    for (let i = period; i < length; i++) d[i] = (d[i - period] * .5 + d[i - period + 1] * .5) * .9966;
    const source = c.createBufferSource(), envelope = c.createGain(), pan = c.createStereoPanner(); source.buffer = buffer; envelope.gain.value = gain; pan.pan.value = Math.random() * .6 - .3;
    source.connect(envelope).connect(pan); pan.connect(this.master); pan.connect(this.space); source.start();
  }

  update() {
    if (!this.enabled) return;
    const t = this.context.currentTime, set = (node, value) => node.gain.gain.setTargetAtTime(value, t, .4), gust = .55 + .45 * Math.sin(world.time * .43) * Math.sin(world.time * .17);
    set(this.wind, (.04 + world.wind * .34 * gust)); this.wind.filter.frequency.setTargetAtTime(260 + world.wind * gust * 620, t, .5);
    set(this.water, .055 * (1 - world.snow * .5)); set(this.rain, world.rainfall * .42);
    const every = (name, seconds, action) => { if (!(this.next[name] > t)) { if (name in this.next) action(); this.next[name] = t + seconds * (.55 + Math.random() * .9); } };
    every('bell', 7.5 / (.25 + world.wind * 1.7), () => { this.bell(.35 + world.wind * gust); if (Math.random() < .4) this.bell(.25); });
    every('string', 3.1, () => {
      const i = Math.floor(Math.random() * SCALE.length); this.pluck(SCALE[i]);
      if (Math.random() < .35) setTimeout(() => this.enabled && this.pluck(SCALE[Math.min(SCALE.length - 1, i + 2)], .13), 280 + Math.random() * 260);
    });
    const day = U.night.value < .3 && world.rainfall < .2, s = world.season;
    // Bush warbler in spring, cicadas in summer, crickets on autumn evenings.
    if (day && s > .7 && s < 1.5) every('warbler', 9, () => { this.tone(1180, { attack: .5, decay: .35, gain: .020, pan: -.5 }); [2300, 3500, 2500].forEach((f, i) => this.tone(f, { at: .95 + i * .11, attack: .02, decay: .15, gain: .022, glide: f * [1.3, .72, 1.1][i], pan: -.5 })); });
    if (day && s > 1.6 && s < 2.45) every('cicada', 1.6, () => { for (let i = 0; i < 26; i++) this.tone(4300 + (i % 3) * 170, { at: i * .042, attack: .008, decay: .05, gain: .0042, type: 'sawtooth', pan: .5 }); });
    if (!day && s > 2.3 && s < 3.5) every('cricket', 1.9, () => { for (let i = 0; i < 9; i++) this.tone(4050, { at: i * .075, attack: .01, decay: .07, gain: .008, pan: .6 }); });
  }
}

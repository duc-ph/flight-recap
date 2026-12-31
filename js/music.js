// An original, cheerful backing track, synthesised to match the timeline: ukulele, bass, light drums,
// a whistled tune and bells. The harmony is counted back from the last landing, so that it resolves there.
import { BEAT } from "./timeline.js";

export const RATE = 48000;
const SWING = 0.57;
const C = [36, 60, 64, 67, 72], G = [43, 59, 62, 67, 71], AM = [45, 60, 64, 69, 72], F = [41, 60, 65, 69, 72];
const CHORDS = [C, G, AM, F, C, AM, F, G];
const TUNE = [                                 // [beat, note, length] per bar
  [[0, 76, 1], [1, 79, 0.5], [1.5, 79, 1], [2.5, 81, 0.5], [3, 79, 1]],
  [[0, 74, 1], [1, 79, 0.5], [1.5, 79, 1], [2.5, 83, 0.5], [3, 79, 1]],
  [[0, 84, 1], [1, 81, 0.5], [1.5, 81, 1], [2.5, 79, 0.5], [3, 76, 1]],
  [[0, 77, 1], [1, 81, 1], [2, 79, 1], [3, 77, 1]],
  [[0, 76, 1], [1, 79, 0.5], [1.5, 79, 1], [2.5, 84, 0.5], [3, 79, 1]],
  [[0, 81, 1], [1, 84, 0.5], [1.5, 83, 1], [2.5, 81, 0.5], [3, 76, 1]],
  [[0, 77, 1], [1, 81, 0.5], [1.5, 84, 1], [2.5, 81, 0.5], [3, 77, 1]],
  [[0, 79, 1], [1, 81, 1], [2, 83, 1], [3, 86, 1]],
];
const TAU = 2 * Math.PI, { sin, exp, min, max } = Math;
export const hz = (note) => 440 * 2 ** ((note - 69) / 12);
let seed = 1;
const noise = () => ((seed = (seed * 48271) % 2147483647) / 1073741823.5 - 1);
const make = (sec, fn) => Float32Array.from({ length: Math.floor(sec * RATE) }, (_, i) => fn(i / RATE));

function lowpass(y, cutoff) {                  // two one-pole passes
  const k = 1 - exp((-TAU * cutoff) / RATE), out = new Float32Array(y.length);
  for (let i = 0, a = 0, b = 0; i < y.length; i++) out[i] = b += k * ((a += k * (y[i] - a)) - b);
  return out;
}

export const voices = {
  pluck(note, sec = 1.1) {                     // Karplus-Strong string, pulled aside at 1/6 of its length
    const period = RATE / hz(note) - 0.5, p = Math.floor(period), frac = period - p, n = Math.floor(sec * RATE), y = new Float32Array(n);
    const hiss = lowpass(make(p / RATE + 0.001, noise), 3500);
    for (let i = 0; i < p; i++) {
      const x = i / p;
      y[i] = (x < 1 / 6 ? 6 * x : ((1 - x) * 6) / 5) - 0.5 + 0.2 * hiss[i];
    }
    for (let i = p; i < n; i++) {
      const b = i - p, at = (k) => (k < 0 ? y[k + p] : y[k]);
      y[i] = 0.495 * ((1 - frac) * (at(b) + at(b - 1)) + frac * (at(b - 1) + at(b - 2)));
    }
    for (let i = 0; i < n; i++) y[i] *= 1.8 * min(1, (sec - i / RATE) / 0.05);
    return y;
  },
  whistle(note, sec) {
    let ph = 0;
    return make(sec + 0.08, (t) => {
      ph += (TAU * hz(note) * (1 + 0.006 * sin(TAU * 5.5 * t) * min(1, max(0, (t - 0.15) / 0.2)) - 0.03 * exp(-t / 0.025))) / RATE;
      return (sin(ph) + 0.12 * sin(2 * ph) + 0.04 * sin(3 * ph)) * min(1, t / 0.03, (sec + 0.08 - t) / 0.08);
    });
  },
  bell: (note, sec = 1.6) => make(sec, (t) => {
    const a = TAU * hz(note) * t;
    return (sin(a) * exp(-3.5 * t) + 0.35 * sin(2.76 * a) * exp(-9 * t) + 0.15 * sin(5.4 * a) * exp(-18 * t)) * min(1, (sec - t) / 0.1);
  }),
  bass: (note, sec) => make(sec, (t) => {
    const a = TAU * hz(note) * t;
    return (sin(a) + 0.45 * sin(2 * a) + 0.15 * sin(3 * a)) * min(1, t / 0.006, (sec - t) / 0.04) * exp(-2.2 * t);
  }),
  kick: () => make(0.28, (t) => sin(TAU * (48 * t + 2.85 * (1 - exp(-t / 0.03)))) * exp(-14 * t)),
  clap() {
    const raw = make(0.22, () => noise() * 1.7), lo = lowpass(raw, 900), hi = lowpass(raw, 5500);
    return hi.map((v, i) => {
      const t = i / RATE, hit = (d, r) => (t >= d ? exp(-(t - d) * r) : 0);
      return ((v - lo[i]) * (hit(0, 160) + hit(0.011, 160) + hit(0.022, 26))) / 2.2;
    });
  },
  shaker() {
    const raw = make(0.07, () => noise() * 1.7), lo = lowpass(raw, 6000);
    return raw.map((v, i) => ((v - lo[i]) * sin((Math.PI * i) / raw.length) ** 2) / 3);
  },
};

/** Returns two Float32Arrays, left and right, as long as the timeline. */
export async function compose(tl) {
  const size = Math.ceil(tl.duration * RATE), dry = [new Float32Array(size), new Float32Array(size)], wet = [new Float32Array(size), new Float32Array(size)];
  const cache = new Map();
  const add = (name, args, t, gain, pan = 0, send = 0.15) => {
    const key = `${name} ${args}`;
    if (!cache.has(key)) cache.set(key, voices[name](...args));
    const y = cache.get(key), at = Math.round(t * RATE);
    if (at < 0) return;
    [Math.cos, Math.sin].forEach((side, ch) => {
      const g = gain * side(((pan + 1) * Math.PI) / 4), d = dry[ch], w = wet[ch];
      for (let i = 0, k = at; i < y.length && k < size; i++, k++) {
        d[k] += g * y[i];
        w[k] += g * send * y[i];
      }
    });
  };
  const strum = (chord, t, gain, up = false, sec = 1.1) => {
    const notes = chord.slice(1);
    if (up) notes.reverse();
    notes.forEach((n, k) => add("pluck", [n, sec], t + k * 0.011, gain, -0.25 + 0.12 * k));
  };

  const end = Math.round(tl.end / BEAT), bars = Math.ceil(end / 4);
  for (let bar = 0; bar < bars; bar++) {
    const left = bars - bar, start = end - 4 * left, idx = (((-left) % 8) + 8) % 8, chord = CHORDS[idx];
    const full = bar >= 2 && left % 16 !== 9;  // a quiet bar now and then, before a chorus
    const at = (b) => (start + Math.floor(b) + (b % 1 ? SWING : 0)) * BEAT;
    for (const [b, up, g] of [[0, 0, 0.15], [1, 0, 0.11], [1.5, 1, 0.09], [2.5, 1, 0.1], [3, 0, 0.12], [3.5, 1, 0.08]]) strum(chord, at(b), g, !!up);
    for (let b = 0; b < 4 && bar >= 1; b++) {
      if (full) b % 2 ? add("clap", [], at(b), 0.3, 0.05, 0.3) : add("kick", [], at(b), 0.5, 0, 0.02);
      add("shaker", [], at(b), 0.1, 0.4, 0.05);
      add("shaker", [], at(b + 0.5), 0.16, 0.4, 0.05);
    }
    if (bar >= 1) for (const [b, n] of [[0, chord[0]], [1.5, chord[0]], [2, chord[0] + 7], [3, chord[0] + (chord[0] < 43 ? 12 : 0)]]) add("bass", [n, 0.42], at(b), 0.3, 0, 0.02);
    if (bar >= 2) {
      for (const [b, n, len] of TUNE[idx]) {
        add("whistle", [n, +(len * BEAT * 0.9).toFixed(3)], at(b), 0.13, 0.08, 0.35);
        if (left % 16 <= 8 && left % 16 && [0, 1.5, 3].includes(b)) add("bell", [n + 12], at(b), 0.05, -0.35, 0.4);
      }
    }
    if (bar % 4 === 3) await new Promise((ok) => setTimeout(ok));   // let the page breathe
  }
  if (!tl.quick) for (const f of tl.flights) add("bell", [91], f.t0, 0.035, 0.3, 0.5);

  const t = end * BEAT;                        // landing: final chord and a short tag
  strum(C, t, 0.2, false, 3);
  add("kick", [], t, 0.55, 0, 0.05);
  add("clap", [], t, 0.3, 0, 0.4);
  add("bass", [36, 2], t, 0.34, 0, 0.02);
  [84, 88, 91, 96].forEach((n, k) => add("bell", [n], t + (k * BEAT) / 2, 0.08, -0.3 + 0.2 * k, 0.5));
  strum(G, t + 3 * BEAT, 0.14);
  add("bass", [43, 0.4], t + 3 * BEAT, 0.28, 0, 0.02);
  strum(C, t + 4 * BEAT, 0.2, false, 3);
  add("kick", [], t + 4 * BEAT, 0.5, 0, 0.05);
  add("bass", [36, 2], t + 4 * BEAT, 0.32, 0, 0.02);
  add("bell", [96], t + 4 * BEAT, 0.08, 0, 0.5);

  // Small room
  const ctx = new OfflineAudioContext(2, size, RATE), node = ctx.createBufferSource(), room = ctx.createConvolver();
  const buffer = (chans) => {
    const b = ctx.createBuffer(2, chans[0].length, RATE);
    chans.forEach((c, i) => b.copyToChannel(c, i));
    return b;
  };
  room.normalize = false;
  room.buffer = buffer([0, 1].map(() => {
    const ir = lowpass(make(1.1, (s) => noise() * exp(-5.5 * s)), 5000), e = Math.sqrt(ir.reduce((a, v) => a + v * v, 0));
    return ir.map((v) => v / e);
  }));
  node.buffer = buffer(wet);
  node.connect(room).connect(ctx.destination);
  node.start();
  const echo = await ctx.startRendering();

  let energy = 0;
  const mixed = dry.map((d, ch) => {
    const e = echo.getChannelData(ch);
    for (let i = 0; i < size; i++) energy += (d[i] += e[i]) ** 2;
    return d;
  });
  const gain = 0.16 / Math.sqrt(energy / (2 * size));   // near -14 LUFS, the usual level of social videos
  for (const d of mixed) for (let i = 0; i < size; i++) d[i] = 0.84 * Math.tanh((d[i] * gain) / 0.84) * min(1, (size - i) / RATE / 0.8);
  return mixed;
}

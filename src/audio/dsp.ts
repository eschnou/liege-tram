/**
 * Pure offline sample synthesis (Float32Array in / out). Used to pre-render noise banks and one-shot sounds.
 * Nothing here touches Web Audio, so it is unit-testable in node.
 */

export type Rng = () => number;

export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const gauss = (r: Rng): number => {
  let s = 0;
  for (let i = 0; i < 4; i++) s += r();
  return (s - 2) * 1.7320508; // ~unit variance
};

// ───────────── filters (RBJ biquad, in place) ─────────────
export type BiquadKind = 'lp' | 'hp' | 'bp';
export function biquad(x: Float32Array, kind: BiquadKind, sr: number, f: number, q: number): Float32Array {
  const w = (2 * Math.PI * Math.min(f, sr * 0.45)) / sr;
  const cw = Math.cos(w);
  const al = Math.sin(w) / (2 * q);
  let b0: number, b1: number, b2: number;
  if (kind === 'lp') {
    b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0;
  } else if (kind === 'hp') {
    b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0;
  } else {
    b0 = al; b1 = 0; b2 = -al;
  }
  const a0 = 1 + al, a1 = -2 * cw, a2 = 1 - al;
  const nb0 = b0 / a0, nb1 = b1 / a0, nb2 = b2 / a0, na1 = a1 / a0, na2 = a2 / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const xi = x[i]!;
    const y = nb0 * xi + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2;
    x2 = x1; x1 = xi; y2 = y1; y1 = y;
    x[i] = y;
  }
  return x;
}

/** State-variable bandpass with time-varying centre frequency. */
export function svfSweep(x: Float32Array, sr: number, fAt: (t: number) => number, q: number): Float32Array {
  let lo = 0, bd = 0;
  const k = 1 / q;
  for (let i = 0; i < x.length; i++) {
    const f = 2 * Math.sin(Math.PI * Math.min(fAt(i / sr), sr * 0.2) / sr);
    const hi = x[i]! - lo - k * bd;
    bd += f * hi;
    lo += f * bd;
    x[i] = bd * k;
  }
  return x;
}

export function normalize(x: Float32Array, peak = 0.9): Float32Array {
  let m = 0;
  for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i]!));
  if (m > 0) {
    const g = peak / m;
    for (let i = 0; i < x.length; i++) x[i] = x[i]! * g;
  }
  return x;
}

export function rmsOf(x: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i]! * x[i]!;
  return Math.sqrt(s / Math.max(1, x.length));
}

/** Crossfade the tail into the head so the buffer loops without a seam click. */
export function makeLoopable(x: Float32Array, fade: number): Float32Array {
  const n = x.length - fade;
  const out = new Float32Array(n);
  out.set(x.subarray(0, n));
  for (let i = 0; i < fade; i++) {
    const t = i / fade;
    out[i] = x[i]! * Math.sqrt(t) + x[n + i]! * Math.sqrt(1 - t);
  }
  return out;
}

// ───────────── noise ─────────────
export function whiteNoise(n: number, r: Rng): Float32Array {
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = r() * 2 - 1;
  return x;
}
/** Pink noise (Paul Kellet economy filter), ~unit-peak after scaling. */
export function pinkNoise(n: number, r: Rng): Float32Array {
  const x = new Float32Array(n);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < n; i++) {
    const w = r() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    x[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
    b6 = w * 0.115926;
  }
  return x;
}
export function brownNoise(n: number, r: Rng): Float32Array {
  const x = new Float32Array(n);
  let l = 0;
  for (let i = 0; i < n; i++) {
    l = (l + 0.02 * (r() * 2 - 1)) / 1.02;
    x[i] = l * 3.5;
  }
  return x;
}

// ───────────── helpers for one-shots ─────────────
const TAU = Math.PI * 2;
const alloc = (sr: number, sec: number) => new Float32Array(Math.max(1, Math.floor(sr * sec)));

/** Add to buffer with circular wrap (for loops). */
function addWrap(x: Float32Array, i: number, v: number): void {
  x[((i % x.length) + x.length) % x.length]! += v;
}

/** Rail joint thump: low body thud + mid knock + rail ring + click. */
export function thump(sr: number, variant: number, seed = 1): Float32Array {
  const r = mulberry32(seed * 100 + variant);
  const x = alloc(sr, 0.45);
  const f0 = [52, 58, 64, 71][variant % 4]!;
  const knock = whiteNoise(x.length, r);
  biquad(knock, 'bp', sr, 420 + variant * 90, 1.4);
  const click = whiteNoise(x.length, r);
  biquad(click, 'bp', sr, 2400 + variant * 300, 1.8);
  const ringF = 1150 + variant * 70;
  let ph = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / sr;
    const f = f0 * (1 + 0.35 * Math.exp(-t / 0.03));
    ph += (TAU * f) / sr;
    x[i] =
      Math.sin(ph) * Math.exp(-t / 0.055) * 0.9 +
      knock[i]! * Math.exp(-t / 0.028) * 1.6 +
      click[i]! * Math.exp(-t / 0.005) * 1.2 +
      Math.sin(TAU * ringF * t) * Math.exp(-t / 0.07) * 0.12;
  }
  // soften attack by 0.3 ms to avoid a hard step
  for (let i = 0; i < 16 && i < x.length; i++) x[i]! *= i / 16;
  return normalize(x, 0.9);
}

/** Points/frog clatter: several quick clacks. */
export function clatter(sr: number, seed = 7): Float32Array {
  const r = mulberry32(seed);
  const x = alloc(sr, 0.55);
  const times = [0, 0.04, 0.095, 0.15, 0.24, 0.31];
  const amps = [1, 0.7, 0.9, 0.6, 0.8, 0.5];
  times.forEach((t0, k) => {
    const n = whiteNoise(Math.floor(sr * 0.12), r);
    biquad(n, 'bp', sr, 1100 + r() * 1500, 1.5);
    const f = 85 + r() * 40;
    const i0 = Math.floor(t0 * sr);
    for (let i = 0; i < n.length && i0 + i < x.length; i++) {
      const t = i / sr;
      x[i0 + i]! += amps[k]! * (n[i]! * Math.exp(-t / 0.012) * 1.3 + Math.sin(TAU * f * t) * Math.exp(-t / 0.04) * 0.6);
    }
  });
  for (let i = 0; i < 16; i++) x[i]! *= i / 16;
  return normalize(x, 0.9);
}

/** Heavy mechanical clunk. f = body frequency, ring = metallic ring frequency. */
export function clunk(sr: number, o: { f: number; ring: number; dur: number; noise: number; seed?: number; tail?: number }): Float32Array {
  const r = mulberry32(o.seed ?? 3);
  const x = alloc(sr, o.dur);
  const n = whiteNoise(x.length, r);
  biquad(n, 'bp', sr, o.ring * 1.6, 1.2);
  let ph = 0;
  const tail = o.tail ?? 0.08;
  for (let i = 0; i < x.length; i++) {
    const t = i / sr;
    ph += (TAU * o.f * (1 + 0.4 * Math.exp(-t / 0.04))) / sr;
    x[i] =
      Math.sin(ph) * Math.exp(-t / (tail * 0.9)) +
      o.noise * n[i]! * Math.exp(-t / 0.015) +
      0.25 * Math.sin(TAU * o.ring * t) * Math.exp(-t / tail) +
      0.12 * Math.sin(TAU * o.ring * 2.3 * t) * Math.exp(-t / (tail * 0.6));
  }
  for (let i = 0; i < 12; i++) x[i]! *= i / 12;
  return normalize(x, 0.9);
}

/** Air hiss burst: noise through a sweeping band with attack/decay. */
export function airHiss(sr: number, o: { dur: number; attack: number; decay: number; f0: number; f1: number; q: number; seed?: number; sustain?: number }): Float32Array {
  const r = mulberry32(o.seed ?? 5);
  const x = whiteNoise(Math.floor(sr * o.dur), r);
  svfSweep(x, sr, (t) => o.f0 + (o.f1 - o.f0) * Math.min(1, t / o.dur), o.q);
  const s = o.sustain ?? 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / sr;
    const env = (t < o.attack ? t / o.attack : s + (1 - s) * Math.exp(-(t - o.attack) / o.decay)) * Math.min(1, (o.dur - t) / 0.02);
    x[i]! *= env;
  }
  return normalize(x, 0.9);
}

export interface Note {
  f: number;
  t: number;
  dur: number;
  amp?: number;
}
/** Chime / beep sequence: soft-attack tones with a touch of harmonic and exponential decay. */
export function toneSeq(sr: number, notes: Note[], o: { bell?: boolean; total?: number } = {}): Float32Array {
  const total = o.total ?? Math.max(...notes.map((n) => n.t + n.dur)) + 0.05;
  const x = alloc(sr, total);
  for (const n of notes) {
    const i0 = Math.floor(n.t * sr);
    const len = Math.floor(n.dur * sr);
    const a = n.amp ?? 1;
    for (let i = 0; i < len && i0 + i < x.length; i++) {
      const t = i / sr;
      const att = Math.min(1, t / 0.004);
      const rel = Math.min(1, (n.dur - t) / 0.006);
      const dec = o.bell ? Math.exp(-t / (n.dur * 0.35)) : 1;
      const v = Math.sin(TAU * n.f * t) + 0.22 * Math.sin(TAU * n.f * 2 * t) + 0.08 * Math.sin(TAU * n.f * 3 * t) + (o.bell ? 0.18 * Math.sin(TAU * n.f * 2.76 * t) * Math.exp(-t / 0.08) : 0);
      x[i0 + i]! += a * att * rel * dec * v * 0.5;
    }
  }
  return normalize(x, 0.8);
}

/** Struck metal bell: inharmonic partials. Used for the tram gong. */
export function bellStrike(sr: number, f0: number, dur: number, wrap = false): Float32Array {
  const x = alloc(sr, dur);
  const parts: [number, number, number][] = [
    [0.5, 0.35, 0.9],
    [1, 1, 0.7],
    [1.19, 0.5, 0.55],
    [1.5, 0.35, 0.5],
    [2, 0.5, 0.4],
    [2.76, 0.4, 0.25],
    [4.07, 0.25, 0.15],
    [5.4, 0.15, 0.1],
  ];
  for (const [ratio, amp, tau] of parts) {
    const w = TAU * f0 * ratio;
    const tauS = tau * (dur / 1.5);
    for (let i = 0; i < x.length; i++) {
      const t = i / sr;
      const v = amp * Math.sin(w * t) * Math.exp(-t / tauS) * Math.min(1, t / 0.0015);
      if (wrap) x[i]! += v;
      else x[i]! += v;
    }
  }
  // metallic strike noise
  const r = mulberry32(11);
  const n = whiteNoise(Math.floor(sr * 0.02), r);
  biquad(n, 'bp', sr, f0 * 4, 1);
  for (let i = 0; i < n.length; i++) x[i]! += n[i]! * (1 - i / n.length) * 0.5;
  return normalize(x, 0.85);
}

/** Large church bell peal: two bells alternating inside a looping buffer (tails wrap around, so no seam). */
export function churchLoop(sr: number): Float32Array {
  const len = 5;
  const x = alloc(sr, len);
  const strokes: [number, number][] = [
    [0, 196],
    [1.7, 233],
    [2.5, 196],
    [4.2, 233],
  ];
  for (const [t0, f0] of strokes) {
    const parts: [number, number, number][] = [[0.5, 0.5, 3], [1, 1, 2.4], [1.2, 0.6, 1.8], [1.5, 0.4, 1.4], [2, 0.5, 1.1], [2.5, 0.2, 0.9], [4, 0.2, 0.5]];
    for (const [ratio, amp, tau] of parts) {
      const w = TAU * f0 * ratio;
      const i0 = Math.floor(t0 * sr);
      const L = Math.floor(Math.min(len, tau * 5) * sr);
      for (let i = 0; i < L; i++) {
        const t = i / sr;
        addWrap(x, i0 + i, amp * Math.sin(w * t) * Math.exp(-t / tau) * Math.min(1, t / 0.004) * 0.5);
      }
    }
  }
  return normalize(x, 0.85);
}

/** Level-crossing bell: rapid single-bell dings in a loop. */
export function crossingLoop(sr: number): Float32Array {
  const period = 0.6;
  const x = alloc(sr, period);
  const ding = bellStrike(sr, 1250, 0.6);
  for (let i = 0; i < ding.length; i++) addWrap(x, i, ding[i]! * Math.exp(-(i / sr) / 0.16));
  return normalize(x, 0.85);
}

/** Two-tone siren loop (phase-continuous, bandlimited saw-ish). */
export function sirenLoop(sr: number): Float32Array {
  const half = 0.55;
  const fa = 440 , fb = 586;
  const cycA = Math.round(fa * half);
  const cycB = Math.round(fb * half);
  const x = alloc(sr, half * 2);
  let ph = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / sr;
    const f = t < half ? (cycA / half) : (cycB / half);
    ph += (TAU * f) / sr;
    let v = 0;
    for (let k = 1; k <= 9; k += 1) v += Math.sin(ph * k) / k;
    x[i] = v;
  }
  // smooth the tone switch (a few ms) and fade neither end: both halves end at phase multiples of 2π
  const sm = Math.floor(sr * 0.006);
  for (const c of [Math.floor(half * sr), 0]) {
    for (let i = 0; i < sm; i++) {
      const g = i / sm;
      const idx = (c + i) % x.length;
      x[idx]! *= g * 0.7 + 0.3;
    }
  }
  return normalize(x, 0.8);
}

/** Rolling thunder: crack + low rumble made of rolling bursts. */
export function thunder(sr: number, seed: number, dur = 9): Float32Array {
  const r = mulberry32(seed);
  const n = Math.floor(sr * dur);
  const rumble = brownNoise(n, r);
  biquad(rumble, 'lp', sr, 180, 0.7);
  const mid = whiteNoise(n, r);
  biquad(mid, 'bp', sr, 420, 0.7);
  const crack = whiteNoise(n, r);
  biquad(crack, 'hp', sr, 900, 0.7);
  const bursts: { t: number; a: number; tau: number }[] = [{ t: 0, a: 1, tau: 0.9 }];
  for (let i = 0; i < 9; i++) bursts.push({ t: 0.3 + r() * dur * 0.5, a: 0.3 + r() * 0.6, tau: 0.5 + r() * 1.2 });
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let env = 0;
    for (const b of bursts) if (t >= b.t) env += b.a * Math.exp(-(t - b.t) / b.tau) * Math.min(1, (t - b.t) / 0.12);
    const overall = Math.exp(-t / (dur * 0.42));
    const crackEnv = Math.exp(-t / 0.09) * 1.4 + 0.5 * Math.exp(-t / 0.35) * (0.5 + 0.5 * Math.sin(t * 40 + Math.sin(t * 13) * 3));
    x[i] = rumble[i]! * env * overall * 3 + mid[i]! * env * overall * 0.7 + crack[i]! * crackEnv * 0.35;
  }
  const fade = Math.floor(sr * 0.5);
  for (let i = 0; i < fade; i++) x[n - 1 - i]! *= i / fade;
  return normalize(x, 0.9);
}

/** Body creak: stick-slip sawtooth through formant + noise. */
export function creak(sr: number, variant: number): Float32Array {
  const r = mulberry32(900 + variant);
  const dur = 0.35 + 0.25 * r();
  const x = alloc(sr, dur);
  const f0 = 60 + r() * 70;
  const f1 = f0 * (0.6 + r() * 0.9);
  let ph = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / sr / dur;
    const f = f0 + (f1 - f0) * t + 12 * Math.sin(t * 31) ;
    ph += f / sr;
    const saw = 2 * (ph - Math.floor(ph)) - 1;
    x[i] = saw * (0.6 + 0.4 * r());
  }
  biquad(x, 'bp', sr, 480 + variant * 140, 5);
  const win = (i: number) => {
    const t = i / x.length;
    return Math.sin(Math.PI * t) ** 1.5;
  };
  for (let i = 0; i < x.length; i++) x[i]! *= win(i);
  return normalize(x, 0.7);
}

/** Wiper blade stroke: swishing rubber + motor thump at the end. */
export function wiperStroke(sr: number, wet: boolean, seed = 2): Float32Array {
  const r = mulberry32(seed);
  const dur = 0.7;
  const x = whiteNoise(Math.floor(sr * dur), r);
  svfSweep(x, sr, (t) => (wet ? 1100 + 1600 * t : 1800 + 2200 * t), wet ? 1.2 : 3);
  for (let i = 0; i < x.length; i++) {
    const t = i / x.length;
    x[i]! *= Math.sin(Math.PI * t) ** 1.2 * (wet ? 1 : 0.55);
  }
  // dry blade squeak
  if (!wet) {
    let ph = 0;
    for (let i = 0; i < x.length; i++) {
      const t = i / x.length;
      ph += (TAU * (2300 + 700 * t + 80 * Math.sin(i / sr * 90))) / sr;
      x[i]! += Math.sin(ph) * Math.sin(Math.PI * t) ** 2 * 0.25 * (0.6 + 0.4 * Math.sin(i / sr * 55));
    }
  }
  // turn-around thump
  const th = Math.floor(sr * 0.04);
  for (let i = 0; i < th; i++) x[x.length - 1 - Math.floor(sr * 0.01) - i]! += Math.sin((TAU * 120 * i) / sr) * Math.exp(-i / (sr * 0.012)) * 0.7;
  return normalize(x, 0.8);
}

/** Relay / switch click. */
export function click(sr: number, pitch: number, seed = 1): Float32Array {
  const r = mulberry32(seed);
  const x = alloc(sr, 0.06);
  const n = whiteNoise(x.length, r);
  biquad(n, 'bp', sr, 2600 * pitch, 1.6);
  for (let i = 0; i < x.length; i++) {
    const t = i / sr;
    x[i] = n[i]! * Math.exp(-t / 0.003) * 1.4 + Math.sin(TAU * 1900 * pitch * t) * Math.exp(-t / 0.008) * 0.5 + Math.sin(TAU * 240 * pitch * t) * Math.exp(-t / 0.012) * 0.4;
  }
  return normalize(x, 0.8);
}

/** Collision crash: thud + crunch. */
export function crash(sr: number, seed = 13): Float32Array {
  const r = mulberry32(seed);
  const x = alloc(sr, 1.2);
  const n = whiteNoise(x.length, r);
  biquad(n, 'bp', sr, 900, 0.5);
  const g = whiteNoise(x.length, r);
  biquad(g, 'hp', sr, 3500, 0.7);
  let ph = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / sr;
    ph += (TAU * 48 * (1 + 0.8 * Math.exp(-t / 0.08))) / sr;
    const burst = Math.exp(-t / 0.18) * (0.5 + 0.5 * Math.sin(t * 90 + Math.sin(t * 37) * 4));
    x[i] = Math.sin(ph) * Math.exp(-t / 0.25) * 1.1 + n[i]! * burst * 1.2 + g[i]! * Math.exp(-t / 0.3) * 0.35 * (r() > 0.6 ? 1 : 0.3);
  }
  for (let i = 0; i < 20; i++) x[i]! *= i / 20;
  return normalize(x, 0.95);
}

/** Sparse rain-drop ticks (loop). density = drops per second. */
export function droplets(sr: number, density: number, seed: number, band: [number, number]): Float32Array {
  const r = mulberry32(seed);
  const dur = 3;
  const x = alloc(sr, dur);
  const count = Math.floor(density * dur);
  for (let k = 0; k < count; k++) {
    const i0 = Math.floor(r() * (x.length - sr * 0.03));
    const a = 0.2 + r() * r() * 1.5;
    const f = band[0] + r() * (band[1] - band[0]);
    const len = Math.floor(sr * (0.0015 + r() * 0.004));
    for (let i = 0; i < len; i++) x[i0 + i]! += a * (r() * 2 - 1) * Math.exp(-i / (len * 0.35)) * (0.5 + 0.5 * Math.sin((TAU * f * i) / sr));
  }
  biquad(x, 'bp', sr, (band[0] + band[1]) / 2, 0.6);
  return normalize(x, 0.9);
}

/** Dense gravel crackle for ballast track (loop). */
export function gravel(sr: number, seed = 21): Float32Array {
  const r = mulberry32(seed);
  const x = alloc(sr, 2);
  for (let i = 0; i < x.length; i++) if (r() < 900 / sr) x[i] = (r() * 2 - 1) * (0.2 + r() * r() * 2);
  biquad(x, 'bp', sr, 2200, 0.7);
  return normalize(x, 0.9);
}

/** Pantograph/overhead-line arcing crackle (sparse sharp ticks, loop). */
export function arcing(sr: number, seed = 31): Float32Array {
  const r = mulberry32(seed);
  const x = alloc(sr, 3);
  for (let k = 0; k < 14; k++) {
    const i0 = Math.floor(r() * (x.length - sr * 0.05));
    const len = Math.floor(sr * (0.004 + r() * 0.01));
    for (let i = 0; i < len; i++) x[i0 + i]! += (r() * 2 - 1) * Math.exp(-i / (len * 0.3)) * (0.3 + r());
  }
  biquad(x, 'hp', sr, 2500, 0.7);
  return normalize(x, 0.8);
}

/** Murmur of a crowd (loop): formant-filtered noise with syllabic modulation, several voices. */
export function babble(sr: number, seed = 41): Float32Array {
  const r = mulberry32(seed);
  const dur = 6;
  const n = Math.floor(sr * dur);
  const x = new Float32Array(n);
  for (let v = 0; v < 9; v++) {
    const src = whiteNoise(n, r);
    const f1 = 350 + r() * 500, f2 = 1200 + r() * 1400;
    const a = src.slice();
    biquad(a, 'bp', sr, f1, 3);
    biquad(src, 'bp', sr, f2, 4);
    // syllable envelope: smoothed random steps at ~5 Hz
    let env = 0, target = 0, nextChange = 0;
    for (let i = 0; i < n; i++) {
      if (i >= nextChange) {
        target = r() < 0.35 ? 0 : 0.3 + r() * 0.7;
        nextChange = i + Math.floor(sr * (0.08 + r() * 0.22));
      }
      env += (target - env) * (12 / sr * 8);
      x[i]! += (a[i]! * 1.0 + src[i]! * 0.5) * env;
    }
  }
  return normalize(makeLoopable(x, Math.floor(sr * 0.4)), 0.8);
}

/** A short bird phrase: chirps with FM. */
export function birdChirp(sr: number, variant: number): Float32Array {
  const r = mulberry32(5000 + variant);
  const x = alloc(sr, 0.9);
  const notes = 2 + Math.floor(r() * 5);
  let t0 = 0.02;
  const base = 2600 + r() * 2600;
  for (let k = 0; k < notes; k++) {
    const dur = 0.04 + r() * 0.09;
    const fa = base * (0.8 + r() * 0.5), fb = base * (0.8 + r() * 0.6);
    const vib = r() < 0.5 ? 0 : 40 + r() * 60;
    const i0 = Math.floor(t0 * sr);
    const len = Math.floor(dur * sr);
    let ph = 0;
    for (let i = 0; i < len && i0 + i < x.length; i++) {
      const t = i / len;
      const f = fa + (fb - fa) * t + vib * Math.sin(i / sr * 60);
      ph += (TAU * f) / sr;
      x[i0 + i]! += (Math.sin(ph) + 0.15 * Math.sin(2 * ph)) * Math.sin(Math.PI * t) ** 1.3 * 0.7;
    }
    t0 += dur + 0.03 + r() * 0.06;
    if (t0 > 0.8) break;
  }
  return normalize(x, 0.7);
}

/** Reverb impulse response: exponentially decaying noise with early reflections. */
export function impulseResponse(sr: number, dur: number, tau: number, seed: number, early: number[], hfDamp: number): Float32Array {
  const r = mulberry32(seed);
  const x = alloc(sr, dur);
  for (let i = 0; i < x.length; i++) x[i] = (r() * 2 - 1) * Math.exp(-(i / sr) / tau) * Math.min(1, i / (sr * 0.01));
  biquad(x, 'lp', sr, hfDamp, 0.6);
  for (let k = 0; k < early.length; k++) {
    const i = Math.floor(early[k]! * sr);
    if (i < x.length) x[i]! += (k % 2 ? -1 : 1) * 0.9 * Math.exp(-k * 0.25);
  }
  return normalize(x, 0.5);
}

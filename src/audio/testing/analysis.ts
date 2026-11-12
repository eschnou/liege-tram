/** Pure signal analysis for automated audio checks (FFT, spectrogram, metrics). No DOM, no Web Audio. */

/** In-place radix-2 FFT. re/im length must be a power of two. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci;
        const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a]! += tr;
        im[a]! += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

const hann = (n: number) => {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  return w;
};

export interface Spectrogram {
  /** frames[t][bin] magnitude in dB (re 1.0 full scale sine ≈ 0 dB). */
  frames: Float32Array[];
  binHz: number;
  hopSec: number;
  size: number;
}

export function spectrogram(x: ArrayLike<number>, sr: number, size = 2048, hop = 512): Spectrogram {
  const w = hann(size);
  const re = new Float64Array(size), im = new Float64Array(size);
  const frames: Float32Array[] = [];
  const norm = 4 / (size * size) / 0.375; // power normalisation for hann
  for (let s = 0; s + size <= x.length; s += hop) {
    for (let i = 0; i < size; i++) {
      re[i] = x[s + i]! * w[i]!;
      im[i] = 0;
    }
    fft(re, im);
    const f = new Float32Array(size / 2);
    for (let k = 0; k < size / 2; k++) f[k] = 10 * Math.log10((re[k]! * re[k]! + im[k]! * im[k]!) * norm + 1e-12);
    frames.push(f);
  }
  return { frames, binHz: sr / size, hopSec: hop / sr, size };
}

export interface Peak {
  hz: number;
  db: number;
}

/** Average spectrum (dB) of a segment and its strongest well-separated peaks. */
export function dominantPeaks(sg: Spectrogram, t0 = 0, t1 = Infinity, count = 5, minHz = 30, maxHz = 12000, sepHz = 60): { peaks: Peak[]; centroid: number } {
  const i0 = Math.max(0, Math.floor(t0 / sg.hopSec)), i1 = Math.min(sg.frames.length, Math.ceil(Math.min(t1, 1e9) / sg.hopSec));
  const nb = sg.size / 2;
  const avg = new Float64Array(nb);
  let n = 0;
  for (let t = i0; t < i1; t++) {
    for (let k = 0; k < nb; k++) avg[k]! += 10 ** (sg.frames[t]![k]! / 10);
    n++;
  }
  if (!n) return { peaks: [], centroid: 0 };
  for (let k = 0; k < nb; k++) avg[k]! /= n;
  const lo = Math.max(1, Math.floor(minHz / sg.binHz)), hi = Math.min(nb - 2, Math.floor(maxHz / sg.binHz));
  const cand: Peak[] = [];
  for (let k = lo; k <= hi; k++) if (avg[k]! > avg[k - 1]! && avg[k]! >= avg[k + 1]!) cand.push({ hz: k * sg.binHz, db: 10 * Math.log10(avg[k]!) });
  cand.sort((a, b) => b.db - a.db);
  const peaks: Peak[] = [];
  for (const c of cand) {
    if (peaks.every((p) => Math.abs(p.hz - c.hz) >= sepHz)) peaks.push(c);
    if (peaks.length >= count) break;
  }
  let num = 0, den = 0;
  for (let k = 1; k < nb; k++) {
    num += k * sg.binHz * avg[k]!;
    den += avg[k]!;
  }
  return { peaks, centroid: den > 0 ? num / den : 0 };
}

/** Frequency of the strongest peak per frame within [minHz, maxHz]: tracks a sweeping tone. */
export function peakTrack(sg: Spectrogram, minHz: number, maxHz: number): { t: number; hz: number; db: number }[] {
  const lo = Math.floor(minHz / sg.binHz), hi = Math.min(sg.size / 2 - 1, Math.floor(maxHz / sg.binHz));
  return sg.frames.map((f, i) => {
    let bk = lo;
    for (let k = lo; k <= hi; k++) if (f[k]! > f[bk]!) bk = k;
    return { t: i * sg.hopSec, hz: bk * sg.binHz, db: f[bk]! };
  });
}

export interface Metrics {
  rms: number;
  rmsDb: number;
  peak: number;
  peakDb: number;
  centroid: number;
  peaks: Peak[];
  nan: number;
  /** Number of sample-to-sample jumps far above the local level (unintended clicks). */
  clicks: number;
  maxJump: number;
  clipped: number;
  silent: boolean;
}

const db = (x: number) => 20 * Math.log10(Math.max(x, 1e-9));

export function metrics(x: ArrayLike<number>, sr: number, t0 = 0, t1 = Infinity): Metrics {
  const a = Math.max(0, Math.floor(t0 * sr)), b = Math.min(x.length, Math.floor(Math.min(t1, 1e9) * sr));
  let s = 0, pk = 0, nan = 0, clipped = 0;
  for (let i = a; i < b; i++) {
    const v = x[i]!;
    if (!Number.isFinite(v)) {
      nan++;
      continue;
    }
    s += v * v;
    pk = Math.max(pk, Math.abs(v));
    if (Math.abs(v) >= 0.999) clipped++;
  }
  const n = Math.max(1, b - a);
  const rms = Math.sqrt(s / n);
  // click detection: |x[i]-x[i-1]| vs the rms of diffs in a ±512 window (computed in blocks of 512)
  let clicks = 0, maxJump = 0;
  const blk = 512;
  for (let k = a + 1; k < b; k += blk) {
    const e = Math.min(b, k + blk);
    let ds = 0;
    for (let i = k; i < e; i++) ds += (x[i]! - x[i - 1]!) ** 2;
    const rd = Math.sqrt(ds / (e - k));
    for (let i = k; i < e; i++) {
      const j = Math.abs(x[i]! - x[i - 1]!);
      maxJump = Math.max(maxJump, j);
      if (j > 0.05 && j > 6 * Math.max(rd, 0.004)) clicks++;
    }
  }
  const sg = spectrogram(Array.prototype.slice.call(x, a, b) as number[], sr, 4096, 2048);
  const dp = dominantPeaks(sg);
  return { rms, rmsDb: db(rms), peak: pk, peakDb: db(pk), centroid: dp.centroid, peaks: dp.peaks, nan, clicks, maxJump, clipped, silent: rms < 1e-5 };
}

/** Short-time RMS in dB for plotting loudness over time. */
export function levelCurve(x: ArrayLike<number>, sr: number, win = 0.25): number[] {
  const n = Math.floor(win * sr);
  const out: number[] = [];
  for (let s = 0; s + n <= x.length; s += n) {
    let a = 0;
    for (let i = s; i < s + n; i++) a += x[i]! * x[i]!;
    out.push(db(Math.sqrt(a / n)));
  }
  return out;
}

/** dB level of a band (via spectrogram) averaged over a segment. */
export function bandDb(sg: Spectrogram, f0: number, f1: number, t0 = 0, t1 = Infinity): number {
  const i0 = Math.max(0, Math.floor(t0 / sg.hopSec)), i1 = Math.min(sg.frames.length, Math.ceil(Math.min(t1, 1e9) / sg.hopSec));
  const k0 = Math.max(1, Math.floor(f0 / sg.binHz)), k1 = Math.min(sg.size / 2 - 1, Math.floor(f1 / sg.binHz));
  let acc = 0, n = 0;
  for (let t = i0; t < i1; t++) for (let k = k0; k <= k1; k++) (acc += 10 ** (sg.frames[t]![k]! / 10)), n++;
  return n ? 10 * Math.log10(acc / n) : -120;
}

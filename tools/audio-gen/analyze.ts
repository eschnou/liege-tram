// Objective audio metrics in a single ffmpeg pass per file (decode + EBU R128), analysed in Node.
//   node tools/audio-gen/analyze.ts [--loop=start,end] file...    -> JSON lines
import { spawnSync } from 'node:child_process';

const SR = 44100;
export interface Metrics {
  file: string; duration: number; peakDb: number; rmsDb: number; lufs: number | null; lra: number | null; truePeakDb: number | null;
  leadSilence: number; trailSilence: number; clipped: number; centroidHz: number | null; rolloff95Hz: number | null;
  seam?: Record<string, number | null>;
}
const db = (x: number) => 20 * Math.log10(Math.max(x, 1e-9));

export function decode(path: string): { x: Float32Array; lufs: number | null; lra: number | null; tp: number | null } {
  const p = spawnSync('ffmpeg', ['-nostats', '-v', 'info', '-i', path, '-af', 'ebur128=peak=true', '-f', 'f32le', '-ac', '1', '-ar', String(SR), '-'], { maxBuffer: 1 << 29 });
  const log = p.stderr.toString();
  const last = (re: RegExp) => { const m = [...log.matchAll(re)]; return m.length ? Number(m[m.length - 1]![1]) : null; };
  const buf = p.stdout;
  const x = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength - (buf.byteLength % 4)));
  return { x, lufs: last(/I:\s+(-?[\d.]+) LUFS/g), lra: last(/LRA:\s+(-?[\d.]+) LU/g), tp: last(/Peak:\s+(-?[\d.]+) dBFS/g) };
}

/** In-place radix-2 FFT magnitude spectrum power. */
function powerSpectrum(frame: Float64Array): Float64Array {
  const n = frame.length;
  const re = Float64Array.from(frame), im = new Float64Array(n);
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j]!, re[i]!]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) for (let k = 0; k < len / 2; k++) {
      const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
      const ur = re[i + k]!, ui = im[i + k]!;
      const vr = re[i + k + len / 2]! * wr - im[i + k + len / 2]! * wi, vi = re[i + k + len / 2]! * wi + im[i + k + len / 2]! * wr;
      re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
    }
  }
  const out = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) out[i] = re[i]! * re[i]! + im[i]! * im[i]!;
  return out;
}

export function centroid(x: Float32Array, N = 2048): { c: number | null; r: number | null } {
  if (x.length < N) return { c: null, r: null };
  const w = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
  let cs = 0, rs = 0, ws = 0;
  const f = new Float64Array(N);
  for (let i = 0; i + N <= x.length; i += N / 2) {
    let e = 0;
    for (let k = 0; k < N; k++) { f[k] = x[i + k]! * w[k]!; e += f[k]! * f[k]!; }
    if (e < 1e-6) continue;
    const s = powerSpectrum(f);
    let tot = 0, wsum = 0;
    for (let k = 0; k < s.length; k++) { tot += s[k]!; wsum += s[k]! * k; }
    let acc = 0, k95 = 0;
    for (let k = 0; k < s.length; k++) { acc += s[k]!; if (acc >= 0.95 * tot) { k95 = k; break; } }
    const bin = SR / N;
    cs += (wsum / tot) * bin * e; rs += k95 * bin * e; ws += e;
  }
  return ws ? { c: cs / ws, r: rs / ws } : { c: null, r: null };
}

export function silences(x: Float32Array, thrDb = -50): { lead: number; trail: number } {
  const t = 10 ** (thrDb / 20);
  let a = 0; while (a < x.length && Math.abs(x[a]!) <= t) a++;
  let b = x.length - 1; while (b > 0 && Math.abs(x[b]!) <= t) b--;
  return a >= x.length ? { lead: x.length / SR, trail: x.length / SR } : { lead: a / SR, trail: (x.length - 1 - b) / SR };
}

const rms = (x: Float32Array) => { let s = 0; for (const v of x) s += v * v; return Math.sqrt(s / Math.max(1, x.length)); };

export function seam(x: Float32Array, loopStart: number, loopEnd: number | null, win = 0.05): Record<string, number | null> {
  const n = Math.floor(win * SR);
  const e = Math.floor((loopEnd ?? x.length / SR) * SR), s = Math.floor(loopStart * SR);
  const a = x.subarray(e - n, e), b = x.subarray(s, s + n);
  const ca = centroid(a, 1024).c, cb = centroid(b, 1024).c;
  let typ = 0; const from = Math.max(1, e - 4000);
  for (let i = from; i < e; i++) typ += Math.abs(x[i]! - x[i - 1]!);
  typ = typ / (e - from) + 1e-9;
  // the 50 ms window centred on the wrap, ranked against every 50 ms window of the loop body (RMS percentile; 50 = typical)
  const half = n >> 1;
  const wrap = new Float32Array(n); wrap.set(x.subarray(e - half, e), 0); wrap.set(x.subarray(s, s + half), half);
  const wr = rms(wrap); const body: number[] = [];
  for (let i = s; i + n <= e; i += half) body.push(rms(x.subarray(i, i + n)));
  const pct = (100 * body.filter((v) => v < wr).length) / Math.max(1, body.length);
  return { wrapRmsPercentile: pct, rmsBeforeDb: db(rms(a)), rmsAfterDb: db(rms(b)), rmsDeltaDb: db(rms(a)) - db(rms(b)), centroidBefore: ca, centroidAfter: cb, wrapStepVsTypical: Math.abs(x[e - 1]! - x[s]!) / typ };
}

export function analyze(path: string, loop?: [number, number | null]): Metrics {
  const { x, lufs, lra, tp } = decode(path);
  let pk = 0, clipped = 0;
  for (const v of x) { const a = Math.abs(v); if (a > pk) pk = a; if (a >= 0.999) clipped++; }
  const { c, r } = centroid(x);
  const { lead, trail } = silences(x);
  const r3 = (v: number | null) => (v === null ? null : Math.round(v * 1000) / 1000);
  const m: Metrics = { file: path, duration: r3(x.length / SR)!, peakDb: r3(db(pk))!, rmsDb: r3(db(rms(x)))!, lufs, lra, truePeakDb: tp, leadSilence: r3(lead)!, trailSilence: r3(trail)!, clipped, centroidHz: c === null ? null : Math.round(c), rolloff95Hz: r === null ? null : Math.round(r) };
  if (loop) m.seam = Object.fromEntries(Object.entries(seam(x, loop[0], loop[1])).map(([k, v]) => [k, r3(v)]));
  return m;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let loop: [number, number | null] | undefined;
  const files: string[] = [];
  for (const a of args) {
    if (a.startsWith('--loop=')) { const [s, e] = a.slice(7).split(','); loop = [Number(s), e && e !== 'end' ? Number(e) : null]; }
    else if (a === '--seam') loop = [0, null];
    else files.push(a);
  }
  for (const f of files) console.log(JSON.stringify(analyze(f, loop)));
}

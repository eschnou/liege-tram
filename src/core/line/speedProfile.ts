/**
 * Pre-computed speed limits along a track, expressed for a vehicle of a given length whose NOSE is at s.
 *
 * Rule used everywhere in the line layer (HUD, overspeed detection, autopilot): a restriction starts to apply as
 * soon as the nose enters it and stops applying only once the tail has left it. So the limit "seen" by a vehicle
 * with the nose at s is the minimum of the line limit over [s - bodyLength, s].
 *
 * `limit` is the plain line limit; `cap` additionally honours a comfort lateral-acceleration limit in curves.
 * Both are on a 1 m grid and conservative (a grid cell takes the lowest limit found inside it).
 */
import type { ITrackPath } from '../contracts.ts';

export class SpeedProfile {
  readonly step = 1;
  readonly count: number;
  readonly length: number;
  readonly bodyLength: number;
  readonly lateralAccel: number;
  /** m/s, min of the line limit over the body. */
  readonly limit: Float32Array;
  /** m/s, `limit` further reduced for curve comfort. */
  readonly cap: Float32Array;

  private static readonly cache = new WeakMap<ITrackPath, Map<string, SpeedProfile>>();

  /** Cached per (track, bodyLength, lateralAccel). */
  static of(track: ITrackPath, bodyLength: number, lateralAccel = 0.9): SpeedProfile {
    let m = SpeedProfile.cache.get(track);
    if (m === undefined) {
      m = new Map();
      SpeedProfile.cache.set(track, m);
    }
    const key = `${bodyLength.toFixed(2)}|${lateralAccel.toFixed(3)}`;
    let p = m.get(key);
    if (p === undefined) {
      p = new SpeedProfile(track, bodyLength, lateralAccel);
      m.set(key, p);
    }
    return p;
  }

  constructor(track: ITrackPath, bodyLength: number, lateralAccel = 0.9) {
    this.length = track.length;
    this.bodyLength = bodyLength;
    this.lateralAccel = lateralAccel;
    const n = Math.floor(track.length / this.step) + 1;
    this.count = n;
    const rawLimit = new Float32Array(n);
    const rawCap = new Float32Array(n);
    const sp = track.sample(0);
    for (let i = 0; i < n; i++) {
      const s0 = i * this.step;
      const s1 = Math.min(track.length, s0 + this.step * 0.999);
      const lim = Math.min(track.speedLimitAt(s0), track.speedLimitAt(s1));
      rawLimit[i] = lim;
      track.sample(s0 + 0.5 * this.step, sp);
      const k = Math.max(Math.abs(sp.curvature), 1e-4);
      rawCap[i] = Math.min(lim, Math.sqrt(lateralAccel / k));
    }
    const w = Math.max(1, Math.ceil(bodyLength / this.step));
    this.limit = windowMin(rawLimit, w);
    this.cap = windowMin(rawCap, w);
  }

  private idx(s: number): number {
    const i = Math.floor(s / this.step);
    return i < 0 ? 0 : i >= this.count ? this.count - 1 : i;
  }

  /** Line speed limit applying to a vehicle with its nose at s, m/s. */
  limitAt(s: number): number {
    return this.limit[this.idx(s)];
  }

  /** Comfort speed cap (limit and curves) for a vehicle with its nose at s, m/s. */
  capAt(s: number): number {
    return this.cap[this.idx(s)];
  }
}

/** out[i] = min(src[i - w .. i]) via a monotonic deque. */
function windowMin(src: Float32Array, w: number): Float32Array {
  const n = src.length;
  const out = new Float32Array(n);
  const dq = new Int32Array(n);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < n; i++) {
    while (tail > head && src[dq[tail - 1]] >= src[i]) tail--;
    dq[tail++] = i;
    while (dq[head] < i - w) head++;
    out[i] = src[dq[head]];
  }
  return out;
}

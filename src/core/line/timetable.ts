/** Timetable derived from realistic run times (speed profile with comfort accel/decel + dwell + recovery margin). */
import type { ITrackPath } from '../contracts.ts';
import { SpeedProfile } from './speedProfile.ts';
import type { LineStop } from './stops.ts';

export interface TimetableEntry {
  stationId: string;
  index: number;
  /** Seconds since the start of service (first departure allowance included). */
  arrive: number;
  depart: number;
  dwell: number;
}

export interface TimetableOptions {
  accel?: number;
  decel?: number;
  /** Speed kept below the limit, m/s. */
  margin?: number;
  /**
   * Multiplicative recovery allowance on running times (default 1.07: the autopilot, which follows the same speed profile
   * with its comfort accelerations, arrives 1-5 s early per leg; a careful human has the rest).
   */
  allowance?: number;
  /** Delay between "service starts" and the first scheduled departure. */
  startDelay?: number;
  bodyLength: number;
  dwellBase?: number;
  dwellPerImportance?: number;
}

/** Cumulative run time at each metre between two stop points (index = metres from sFrom, last = total). */
export function legProfile(track: ITrackPath, sFrom: number, sTo: number, o: { accel: number; decel: number; margin: number; bodyLength: number }): Float32Array {
  if (sTo <= sFrom) return new Float32Array([0]);
  const prof = SpeedProfile.of(track, o.bodyLength);
  const n = Math.max(1, Math.ceil(sTo - sFrom));
  const h = (sTo - sFrom) / n;
  const v2 = new Float64Array(n + 1);
  for (let i = 0; i <= n; i++) {
    const c = Math.max(1, prof.capAt(sFrom + i * h) - o.margin);
    v2[i] = c * c;
  }
  v2[0] = 0;
  for (let i = 1; i <= n; i++) v2[i] = Math.min(v2[i], v2[i - 1] + 2 * o.accel * h);
  v2[n] = 0;
  for (let i = n - 1; i >= 0; i--) v2[i] = Math.min(v2[i], v2[i + 1] + 2 * o.decel * h);
  const cum = new Float32Array(n + 1);
  let t = 0;
  for (let i = 0; i < n; i++) {
    const va = Math.sqrt(v2[i]);
    const vb = Math.sqrt(v2[i + 1]);
    t += h / Math.max(0.5 * (va + vb), 0.35);
    cum[i + 1] = t;
  }
  return cum;
}

export class Timetable {
  readonly entries: TimetableEntry[] = [];
  /** legs[i] = cumulative run time profile from stop i-1 to stop i (legs[0] is empty). */
  readonly legs: Float32Array[] = [];
  readonly allowance: number;
  private readonly from: number[] = [];
  private readonly to: number[] = [];

  constructor(stops: readonly LineStop[], track: ITrackPath, o: TimetableOptions) {
    const accel = o.accel ?? 0.9;
    const decel = o.decel ?? 0.9;
    const margin = o.margin ?? 0.8;
    this.allowance = o.allowance ?? 1.07;
    let t = o.startDelay ?? 45;
    for (let i = 0; i < stops.length; i++) {
      const st = stops[i];
      if (i === 0) {
        this.legs.push(new Float32Array([0]));
        this.from.push(st.s);
        this.to.push(st.s);
        this.entries.push({ stationId: st.id, index: 0, arrive: 0, depart: t, dwell: 0 });
        continue;
      }
      const cum = legProfile(track, stops[i - 1].s, st.s, { accel, decel, margin, bodyLength: o.bodyLength });
      this.legs.push(cum);
      this.from.push(stops[i - 1].s);
      this.to.push(st.s);
      const arrive = this.entries[i - 1].depart + this.allowance * cum[cum.length - 1];
      const dwell = st.terminal ? 0 : (o.dwellBase ?? 26) + (o.dwellPerImportance ?? 10) * (st.importance - 1);
      this.entries.push({ stationId: st.id, index: i, arrive, depart: arrive + dwell, dwell });
    }
  }

  /** Scheduled time at which a vehicle running toward stop `i` should have its nose at s. */
  expectedTime(i: number, s: number): number {
    if (i <= 0 || i >= this.entries.length) return this.entries[Math.max(0, Math.min(i, this.entries.length - 1))].depart;
    const cum = this.legs[i];
    const x = Math.min(cum.length - 1, Math.max(0, s - this.from[i]));
    const k = Math.floor(x);
    const t = k >= cum.length - 1 ? cum[cum.length - 1] : cum[k] + (cum[k + 1] - cum[k]) * (x - k);
    return this.entries[i - 1].depart + this.allowance * t;
  }
}

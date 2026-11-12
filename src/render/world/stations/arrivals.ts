/**
 * Real-time passenger information: next trams heading for a platform, from the running simulation.
 */
import type { Simulation } from '../../../core/sim/index.ts';
import { hashStr } from './textures.ts';

export interface Arrival {
  dest: string;
  /** Seconds until the tram stops at the platform (0 when standing there). */
  eta: number;
  atPlatform: boolean;
  /** Timetable estimate rather than a tram that exists in the simulation. */
  scheduled: boolean;
}

const OUT_DEST = ['Coronmeuse', 'Liège Expo'];
const HEADWAY = 300;

export function destinationFor(trackId: string, tramId: string): string {
  return trackId === 'main-in' ? 'Standard' : OUT_DEST[hashStr(tramId) & 1];
}

/** Fills `out` with up to 2 arrivals, sorted by time. Allocation-light; call at most a few times per second. */
export function computeArrivals(sim: Simulation, trackId: string, stopS: number, out: Arrival[]): void {
  out.length = 0;
  for (const t of sim.trams) {
    if (t.hidden || t.trackId !== trackId) continue;
    const st = t.tram.state;
    const s = st.s;
    const d = stopS - s;
    if (d < -3) continue; // already past
    const standing = Math.abs(st.v) < 0.4;
    if (d < 2.5 && standing) {
      out.push({ dest: destinationFor(trackId, t.id), eta: 0, atPlatform: true, scheduled: false });
      continue;
    }
    const v = Math.max(4, Math.min(12, Math.abs(st.v)));
    const eta = Math.max(0, d) / v + (standing ? 18 : 0);
    out.push({ dest: destinationFor(trackId, t.id), eta, atPlatform: false, scheduled: false });
  }
  out.sort((a, b) => a.eta - b.eta);
  if (out.length > 2) out.length = 2;
  // pad with timetable estimates (the next tram on the line is one headway after the last real one)
  let last = out.length ? out[out.length - 1].eta : 120;
  while (out.length < 2) {
    last += HEADWAY;
    out.push({ dest: destinationFor(trackId, 'sched' + out.length), eta: last, atPlatform: false, scheduled: true });
  }
}

export function fmtEta(a: Arrival): string {
  if (a.atPlatform) return 'À quai';
  const m = a.eta / 60;
  if (a.eta < 25) return 'Arrive';
  if (a.eta < 60) return '1 min';
  const min = Math.round(m);
  return `${a.scheduled ? '~' : ''}${min} min`;
}

export function fmtClock(h: number): string {
  const hh = Math.floor(h) % 24;
  const mm = Math.floor((h - Math.floor(h)) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

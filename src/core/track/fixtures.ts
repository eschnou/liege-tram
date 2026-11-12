/**
 * Synthetic tracks for sandboxes and tests. Not real geography.
 *
 * `makeTestTrack()` (~1.5 km, heading north from the origin, 1 m point spacing):
 *   s    0 -  300  straight (ballast, 50 km/h, then 70 from 100)
 *   s  300 -  339  left 90 degree curve, R = 25 m           (asphalt, 15 km/h from 270 to 360)
 *   s  339 -  489  straight (heading west)
 *   s  489 -  531  right 30 degree arc, R = 80 m   \  S-bend
 *   s  531 -  573  left 30 degree arc,  R = 80 m   /
 *   s  573 -  773  straight
 *   s  773 -  812  right 45 degree arc, R = 50 m
 *   s  812 - 1502  straight
 * Gradient: +2.5 % over s 540-800, -3 % over s 1000-1300 (smooth transitions). Turnouts at s = 620 and 1100.
 * Surfaces: ballast 0-250, asphalt 250-600, concrete 600-900 (street running), paved 900-1100, grass 1100-end.
 * Speed limits: 50, 70 (100-270), 15 (270-360), 50, 30 (900-1000), 70 (1000-1300), 50.
 * Overhead wire (`catenary`) only over s 330-1050: like the real line the start (Gare, battery) and the end after the
 * wire ends at the 1050 stop run on battery with the pantograph down.
 */
import type { TrackSurface, Vec3 } from '../contracts.ts';
import type { TrackData } from '../../world/schema.ts';

type Seg = { kind: 'straight'; length: number } | { kind: 'arc'; radius: number; angle: number };

/** Turtle-graphics polyline. angle > 0 turns left (counter-clockwise from above). Heading starts north (-Z). */
function walk(segs: Seg[], spacing: number, elevation: (s: number) => number): Vec3[] {
  let x = 0;
  let z = 0;
  let yaw = 0;
  let s = 0;
  const pts: Vec3[] = [[x, elevation(0), z]];
  for (const seg of segs) {
    const len = seg.kind === 'straight' ? seg.length : Math.abs(seg.radius * seg.angle);
    const n = Math.max(1, Math.ceil(len / spacing - 1e-9));
    const ds = len / n;
    const dyaw = seg.kind === 'arc' ? seg.angle / n : 0;
    const chord = seg.kind === 'arc' ? 2 * seg.radius * Math.sin(Math.abs(dyaw) / 2) : ds;
    for (let i = 0; i < n; i++) {
      const mid = yaw + dyaw / 2;
      x += -Math.sin(mid) * chord;
      z += -Math.cos(mid) * chord;
      yaw += dyaw;
      s += ds;
      pts.push([x, elevation(s), z]);
    }
  }
  return pts;
}

const smooth = (t: number) => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};

/** Grade profile: ramps up over [a,b], flat to c, ramps down over [c,d]. */
function bump(s: number, a: number, b: number, c: number, d: number): number {
  return smooth((s - a) / (b - a)) * (1 - smooth((s - c) / (d - c)));
}

function elevationFromGrade(grade: (s: number) => number, length: number, ds = 0.25): (s: number) => number {
  const n = Math.ceil(length / ds) + 2;
  const y = new Float64Array(n);
  for (let i = 1; i < n; i++) y[i] = y[i - 1] + grade((i - 0.5) * ds) * ds;
  return (s) => {
    const u = Math.max(0, Math.min(n - 1.0001, s / ds));
    const i = Math.floor(u);
    return y[i] + (y[i + 1] - y[i]) * (u - i);
  };
}

export function makeTestTrack(): TrackData {
  const segs: Seg[] = [
    { kind: 'straight', length: 300 },
    { kind: 'arc', radius: 25, angle: Math.PI / 2 },
    { kind: 'straight', length: 150 },
    { kind: 'arc', radius: 80, angle: -Math.PI / 6 },
    { kind: 'arc', radius: 80, angle: Math.PI / 6 },
    { kind: 'straight', length: 200 },
    { kind: 'arc', radius: 50, angle: -Math.PI / 4 },
    { kind: 'straight', length: 690 },
  ];
  const grade = (s: number) => 0.025 * bump(s, 540, 580, 760, 800) - 0.03 * bump(s, 1000, 1040, 1260, 1300);
  const points = walk(segs, 1, elevationFromGrade(grade, 1600));
  return {
    id: 'test-track',
    points,
    surfaces: [
      { s0: 0, s1: 250, kind: 'ballast' },
      { s0: 250, s1: 600, kind: 'asphalt' },
      { s0: 600, s1: 900, kind: 'concrete' },
      { s0: 900, s1: 1100, kind: 'paved' },
      { s0: 1100, s1: 5000, kind: 'grass' },
    ],
    speedLimits: [
      { s0: 0, s1: 100, kmh: 50 },
      { s0: 100, s1: 270, kmh: 70 },
      { s0: 270, s1: 360, kmh: 15 },
      { s0: 360, s1: 900, kmh: 50 },
      { s0: 900, s1: 1000, kmh: 30 },
      { s0: 1000, s1: 1300, kmh: 70 },
      { s0: 1300, s1: 5000, kmh: 50 },
    ],
    points_s: [620, 1100],
    streetRunning: [{ s0: 250, s1: 900 }],
    catenary: [{ s0: 330, s1: 1050 }],
  };
}

export interface StraightTrackOptions {
  /** Constant rise/run along the whole track (default 0). */
  grade?: number;
  kmh?: number;
  surface?: TrackSurface;
  id?: string;
  pointsS?: number[];
  /** Ranges with overhead wire (default: wired everywhere). */
  catenary?: { s0: number; s1: number }[];
}

/** Straight track heading north, 1 m spacing. Used by the vehicle tests (long runs, constant gradients). */
export function makeStraightTrack(length: number, opts: StraightTrackOptions = {}): TrackData {
  const g = opts.grade ?? 0;
  const points = walk([{ kind: 'straight', length }], 1, (s) => g * s);
  return {
    id: opts.id ?? 'straight-test',
    points,
    surfaces: [{ s0: 0, s1: length, kind: opts.surface ?? 'asphalt' }],
    speedLimits: [{ s0: 0, s1: length, kmh: opts.kmh ?? 70 }],
    points_s: opts.pointsS ?? [],
    streetRunning: [],
    ...(opts.catenary !== undefined ? { catenary: opts.catenary } : {}),
  };
}

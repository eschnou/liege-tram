/**
 * Arc-length parametrisation of a `TrackData` polyline.
 *
 * Construction (once): the raw ~1 m polyline is resampled onto a uniform grid (default 0.5 m), then
 *   - positions are Gaussian-smoothed (sigma 1 m) so polyline corners vanish,
 *   - heading (yaw) is derived from the smoothed positions and smoothed again (sigma 2 m),
 *   - curvature = d(yaw)/ds of that heading, smoothed (sigma 2 m): ~1 m-spaced input noise does not leak into it,
 *   - gradient comes from a much heavier vertical smoothing (sigma 4 m) so it is gentle and stable.
 * Queries are O(1) (uniform grid index + linear interpolation); limits and surfaces are O(log n).
 *
 * Conventions: yaw = atan2(-tx, -tz) (0 faces -Z, CCW positive), curvature = d(yaw)/ds, positive = left.
 */
import type { ITrackPath, TrackSample, TrackSurface, Vec3 } from '../contracts.ts';
import type { TrackData } from '../../world/schema.ts';

export interface TrackPathOptions {
  /** Grid step in metres (default 0.5). */
  gridStep?: number;
  positionSigma?: number;
  yawSigma?: number;
  curvatureSigma?: number;
  gradeSigma?: number;
  /** Used where the data defines no speed limit (default 50 km/h). */
  defaultSpeedKmh?: number;
  /** Used where the data defines no surface (default 'ballast'). */
  defaultSurface?: TrackSurface;
}

export interface TrackNearest {
  /** Arc-length of the closest point on the centreline. */
  s: number;
  /** Horizontal distance to the centreline. */
  distance: number;
  /** Signed lateral offset of the query point, positive = left of the direction of travel. */
  lateral: number;
}

/** What the tram and other modules can rely on beyond the shared `ITrackPath` contract. */
export interface ITrackPathEx extends ITrackPath {
  /** Sorted arc-lengths of turnouts. */
  readonly pointsS: readonly number[];
  yawAt(s: number): number;
  offsetPoint(s: number, lateral: number, up: number, out?: Vec3): Vec3;
  nearest(x: number, z: number, hintS?: number, window?: number, out?: TrackNearest): TrackNearest;
  isStreetRunning(s: number): boolean;
}

export function createTrackSample(): TrackSample {
  return { s: 0, pos: [0, 0, 0], tangent: [0, 0, -1], curvature: 0, grade: 0 };
}

function gaussian(src: Float64Array, sigma: number): Float64Array {
  const n = src.length;
  const out = new Float64Array(n);
  if (sigma < 0.25) {
    out.set(src);
    return out;
  }
  const r = Math.ceil(3 * sigma);
  const w = new Float64Array(r + 1);
  for (let k = 0; k <= r; k++) w[k] = Math.exp((-k * k) / (2 * sigma * sigma));
  for (let i = 0; i < n; i++) {
    let acc = 0;
    let wsum = 0;
    const lo = Math.max(0, i - r);
    const hi = Math.min(n - 1, i + r);
    for (let j = lo; j <= hi; j++) {
      const wk = w[Math.abs(j - i)];
      acc += wk * src[j];
      wsum += wk;
    }
    out[i] = acc / wsum;
  }
  return out;
}

/** Piecewise-constant function over [0, length]: `starts[k]` is where value `values[k]` begins. */
class Piecewise<T> {
  readonly starts: number[] = [];
  readonly values: T[] = [];
  at(s: number): T {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid] <= s) lo = mid;
      else hi = mid - 1;
    }
    return this.values[lo];
  }
}

function buildPiecewise<S extends { s0: number; s1: number }, T>(
  length: number,
  segs: readonly S[],
  fallback: T,
  pick: (covering: S[]) => T | undefined,
): Piecewise<T> {
  const cuts = new Set<number>([0]);
  for (const g of segs) {
    cuts.add(Math.min(length, Math.max(0, g.s0)));
    cuts.add(Math.min(length, Math.max(0, g.s1)));
  }
  const sorted = [...cuts].sort((a, b) => a - b);
  const pw = new Piecewise<T>();
  for (let k = 0; k < sorted.length; k++) {
    const a = sorted[k];
    const b = k + 1 < sorted.length ? sorted[k + 1] : Infinity;
    const mid = b === Infinity ? a + 1e-6 : 0.5 * (a + b);
    const covering = segs.filter((g) => g.s0 <= mid && mid < g.s1);
    pw.starts.push(a);
    pw.values.push((covering.length > 0 ? pick(covering) : undefined) ?? fallback);
  }
  return pw;
}

function mergeRanges(r: readonly { s0: number; s1: number }[]): { s0: number; s1: number }[] {
  const sorted = r.map((g) => ({ s0: Math.min(g.s0, g.s1), s1: Math.max(g.s0, g.s1) })).sort((a, b) => a.s0 - b.s0);
  const out: { s0: number; s1: number }[] = [];
  for (const g of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && g.s0 <= last.s1) last.s1 = Math.max(last.s1, g.s1);
    else out.push(g);
  }
  return out;
}

export class TrackPath implements ITrackPathEx {
  readonly id: string;
  readonly length: number;
  readonly pointsS: readonly number[];
  /** Grid spacing actually used (length / (n-1)). */
  readonly step: number;
  readonly count: number;

  private readonly xs: Float64Array;
  private readonly ys: Float64Array;
  private readonly zs: Float64Array;
  private readonly yaw: Float64Array;
  private readonly pitch: Float64Array;
  private readonly curv: Float64Array;
  private readonly grad: Float64Array;
  private readonly limits: Piecewise<number>;
  private readonly surfaces: Piecewise<TrackSurface>;
  private readonly street: readonly { s0: number; s1: number }[];
  /** Wired ranges, sorted and merged; `undefined` = wired everywhere. */
  private readonly wire: readonly { s0: number; s1: number }[] | undefined;
  private readonly scratch: TrackSample = createTrackSample();

  constructor(data: TrackData, opts: TrackPathOptions = {}) {
    const gridStep = opts.gridStep ?? 0.5;
    // Drop coincident points (they would give zero-length segments and NaN tangents).
    const pts: Vec3[] = [];
    for (const p of data.points) {
      const q = pts[pts.length - 1];
      if (q === undefined || Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) > 1e-6) pts.push(p);
    }
    if (pts.length < 2) throw new Error(`TrackPath '${data.id}': need at least 2 distinct points`);

    const cum = new Float64Array(pts.length);
    for (let i = 1; i < pts.length; i++) {
      cum[i] = cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
    }
    const length = cum[pts.length - 1];
    const n = Math.max(3, Math.round(length / gridStep) + 1);
    const step = length / (n - 1);

    // Resample onto the uniform grid.
    const rx = new Float64Array(n);
    const ry = new Float64Array(n);
    const rz = new Float64Array(n);
    let j = 0;
    for (let k = 0; k < n; k++) {
      const target = k * step;
      while (j < pts.length - 2 && cum[j + 1] < target) j++;
      const seg = cum[j + 1] - cum[j];
      const t = seg > 0 ? Math.min(1, Math.max(0, (target - cum[j]) / seg)) : 0;
      rx[k] = pts[j][0] + (pts[j + 1][0] - pts[j][0]) * t;
      ry[k] = pts[j][1] + (pts[j + 1][1] - pts[j][1]) * t;
      rz[k] = pts[j][2] + (pts[j + 1][2] - pts[j][2]) * t;
    }

    const sg = (m: number | undefined, def: number) => (m ?? def) / step;
    const xs = gaussian(rx, sg(opts.positionSigma, 1.0));
    const zs = gaussian(rz, sg(opts.positionSigma, 1.0));
    const ys = gaussian(ry, sg(opts.positionSigma, 1.0));

    // Heading from smoothed positions, unwrapped, smoothed again.
    const yawRaw = new Float64Array(n);
    const span = 2;
    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, i - span);
      const i1 = Math.min(n - 1, i + span);
      let y = Math.atan2(-(xs[i1] - xs[i0]), -(zs[i1] - zs[i0]));
      if (i > 0) y += 2 * Math.PI * Math.round((yawRaw[i - 1] - y) / (2 * Math.PI));
      yawRaw[i] = y;
    }
    const yaw = gaussian(yawRaw, sg(opts.yawSigma, 2.0));
    const curvRaw = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, i - span);
      const i1 = Math.min(n - 1, i + span);
      curvRaw[i] = (yaw[i1] - yaw[i0]) / ((i1 - i0) * step);
    }
    const curv = gaussian(curvRaw, sg(opts.curvatureSigma, 2.0));

    // Gradient from heavily smoothed elevation.
    const yHeavy = gaussian(ry, sg(opts.gradeSigma, 4.0));
    const pitch = new Float64Array(n);
    const grad = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, i - span);
      const i1 = Math.min(n - 1, i + span);
      const d = Math.max(-0.99, Math.min(0.99, (yHeavy[i1] - yHeavy[i0]) / ((i1 - i0) * step)));
      pitch[i] = Math.asin(d);
      grad[i] = Math.tan(pitch[i]);
    }

    this.id = data.id;
    this.length = length;
    this.step = step;
    this.count = n;
    this.xs = xs;
    this.ys = ys;
    this.zs = zs;
    this.yaw = yaw;
    this.pitch = pitch;
    this.curv = curv;
    this.grad = grad;
    this.pointsS = [...data.points_s].filter((p) => p >= 0 && p <= length).sort((a, b) => a - b);
    this.street = data.streetRunning;
    this.wire = data.catenary === undefined ? undefined : mergeRanges(data.catenary);

    const defKmh = opts.defaultSpeedKmh ?? 50;
    this.limits = buildPiecewise(length, data.speedLimits, defKmh / 3.6, (cov) => Math.min(...cov.map((c) => c.kmh)) / 3.6);
    const defSurf = opts.defaultSurface ?? 'ballast';
    // Later entries override earlier ones.
    this.surfaces = buildPiecewise(length, data.surfaces, defSurf, (cov) => cov[cov.length - 1].kind);
  }

  sample(s: number, out: TrackSample = createTrackSample()): TrackSample {
    const L = this.length;
    const sc = s > 0 ? (s < L ? s : L) : 0; // also maps NaN to 0
    const u = sc / this.step;
    let i = Math.floor(u);
    if (i > this.count - 2) i = this.count - 2;
    const t = u - i;
    const xs = this.xs;
    const ys = this.ys;
    const zs = this.zs;
    out.s = sc;
    out.pos[0] = xs[i] + (xs[i + 1] - xs[i]) * t;
    out.pos[1] = ys[i] + (ys[i + 1] - ys[i]) * t;
    out.pos[2] = zs[i] + (zs[i + 1] - zs[i]) * t;
    const yaw = this.yaw[i] + (this.yaw[i + 1] - this.yaw[i]) * t;
    const pitch = this.pitch[i] + (this.pitch[i + 1] - this.pitch[i]) * t;
    const cp = Math.cos(pitch);
    out.tangent[0] = -Math.sin(yaw) * cp;
    out.tangent[1] = Math.sin(pitch);
    out.tangent[2] = -Math.cos(yaw) * cp;
    out.curvature = this.curv[i] + (this.curv[i + 1] - this.curv[i]) * t;
    out.grade = this.grad[i] + (this.grad[i + 1] - this.grad[i]) * t;
    return out;
  }

  speedLimitAt(s: number): number {
    return this.limits.at(s);
  }

  surfaceAt(s: number): TrackSurface {
    return this.surfaces.at(s);
  }

  /** True where overhead wire exists (all of the track when the data has no `catenary` ranges). */
  hasCatenaryAt(s: number): boolean {
    const w = this.wire;
    if (w === undefined) return true;
    for (let i = 0; i < w.length; i++) if (s >= w[i].s0 && s <= w[i].s1) return true;
    return false;
  }

  isStreetRunning(s: number): boolean {
    for (let i = 0; i < this.street.length; i++) if (s >= this.street[i].s0 && s <= this.street[i].s1) return true;
    return false;
  }

  /** Heading at s (radians, 0 = -Z, CCW positive). */
  yawAt(s: number): number {
    const sc = s > 0 ? (s < this.length ? s : this.length) : 0;
    const u = sc / this.step;
    let i = Math.floor(u);
    if (i > this.count - 2) i = this.count - 2;
    return this.yaw[i] + (this.yaw[i + 1] - this.yaw[i]) * (u - i);
  }

  /**
   * Point at arc-length s displaced `lateral` metres to the left of the direction of travel (negative = right)
   * and `up` metres along world +Y. Handy for platforms, signals, catenary poles, camera rigs.
   */
  offsetPoint(s: number, lateral: number, up: number, out: Vec3 = [0, 0, 0]): Vec3 {
    const sp = this.sample(s, this.scratch);
    const tx = sp.tangent[0];
    const tz = sp.tangent[2];
    const h = Math.hypot(tx, tz) || 1;
    // left of tangent (tx, tz) in the XZ plane with +Z south is (tz, -tx)
    out[0] = sp.pos[0] + (tz / h) * lateral;
    out[1] = sp.pos[1] + up;
    out[2] = sp.pos[2] + (-tx / h) * lateral;
    return out;
  }

  /**
   * Closest point of the centreline to a world (x, z). With `hintS` only +-`window` metres (default 40) are
   * searched, which is what you want per frame; without it the whole track is scanned (O(n), setup-time use).
   */
  nearest(x: number, z: number, hintS?: number, window = 40, out: TrackNearest = { s: 0, distance: 0, lateral: 0 }): TrackNearest {
    let i0 = 0;
    let i1 = this.count - 2;
    if (hintS !== undefined) {
      i0 = Math.max(0, Math.floor((hintS - window) / this.step));
      i1 = Math.min(this.count - 2, Math.ceil((hintS + window) / this.step));
    }
    const xs = this.xs;
    const zs = this.zs;
    let best = Infinity;
    let bestS = 0;
    for (let i = i0; i <= i1; i++) {
      const ax = xs[i];
      const az = zs[i];
      const dx = xs[i + 1] - ax;
      const dz = zs[i + 1] - az;
      const len2 = dx * dx + dz * dz;
      let t = len2 > 0 ? ((x - ax) * dx + (z - az) * dz) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = ax + dx * t - x;
      const pz = az + dz * t - z;
      const d2 = px * px + pz * pz;
      if (d2 < best) {
        best = d2;
        bestS = (i + t) * this.step;
      }
    }
    const sp = this.sample(bestS, this.scratch);
    const tx = sp.tangent[0];
    const tz = sp.tangent[2];
    const h = Math.hypot(tx, tz) || 1;
    out.s = bestS;
    out.distance = Math.sqrt(best);
    // left normal = (tz, -tx)/h
    out.lateral = ((x - sp.pos[0]) * tz - (z - sp.pos[2]) * tx) / h;
    return out;
  }
}

export function createTrackPath(data: TrackData, opts?: TrackPathOptions): TrackPath {
  return new TrackPath(data, opts);
}

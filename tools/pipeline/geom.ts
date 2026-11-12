/** 2D/3D geometry helpers in the local frame ([x, z] with +Z south). */
import type { Vec2, Vec3 } from '../../src/core/contracts.ts';

export const r2 = (v: number) => Math.round(v * 100) / 100;
export const r1 = (v: number) => Math.round(v * 10) / 10;
export const r3 = (v: number) => Math.round(v * 1000) / 1000;
export const rv2 = (p: Vec2): Vec2 => [r2(p[0]), r2(p[1])];
export const rv3 = (p: Vec3): Vec3 => [r2(p[0]), r2(p[1]), r2(p[2])];

/**
 * Signed area in the x/z plane using the shoelace formula. Seen from above (+Y looking down at the x/z
 * plane with +X right and +Z down the screen... careful): with +X east and +Z south, a ring that runs
 * counter-clockwise seen from above has NEGATIVE shoelace sum Σ(x_i z_{i+1} − x_{i+1} z_i). We return the
 * value with the sign flipped so that CCW-from-above ⇒ positive.
 */
export function signedAreaCCW(ring: Vec2[]): number {
  let s = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return -s / 2;
}

export function area(ring: Vec2[]): number {
  return Math.abs(signedAreaCCW(ring));
}

export function ensureCCW(ring: Vec2[]): Vec2[] {
  return signedAreaCCW(ring) < 0 ? [...ring].reverse() : ring;
}
export function ensureCW(ring: Vec2[]): Vec2[] {
  return signedAreaCCW(ring) > 0 ? [...ring].reverse() : ring;
}

export function centroid(ring: Vec2[]): Vec2 {
  let a = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % n];
    const c = p[0] * q[1] - q[0] * p[1];
    a += c;
    cx += (p[0] + q[0]) * c;
    cz += (p[1] + q[1]) * c;
  }
  if (Math.abs(a) < 1e-9) {
    const m = ring.reduce((acc, p) => [acc[0] + p[0], acc[1] + p[1]] as Vec2, [0, 0] as Vec2);
    return [m[0] / ring.length, m[1] / ring.length];
  }
  return [cx / (3 * a), cz / (3 * a)];
}

export function pointInRing(p: Vec2, ring: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > p[1] !== zj > p[1] && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInPolygon(p: Vec2, outer: Vec2[], holes: Vec2[][] = []): boolean {
  if (!pointInRing(p, outer)) return false;
  for (const h of holes) if (pointInRing(p, h)) return false;
  return true;
}

export function bboxOf(pts: Vec2[]): { minX: number; minZ: number; maxX: number; maxZ: number } {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, minZ, maxX, maxZ };
}

/** Distance from point to segment and the parameter t. */
export function segDist(p: Vec2, a: Vec2, b: Vec2): { d: number; t: number } {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  let t = l2 > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return { d: Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz)), t };
}

/** Segment intersection; returns params (t on a-b, u on c-d) or null. */
export function segIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2): { t: number; u: number } | null {
  const rX = b[0] - a[0];
  const rZ = b[1] - a[1];
  const sX = d[0] - c[0];
  const sZ = d[1] - c[1];
  const den = rX * sZ - rZ * sX;
  if (Math.abs(den) < 1e-12) return null;
  const qpX = c[0] - a[0];
  const qpZ = c[1] - a[1];
  const t = (qpX * sZ - qpZ * sX) / den;
  const u = (qpX * rZ - qpZ * rX) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, u };
}

export function polylineLength(pts: Vec2[]): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return L;
}

export function cumulative(pts: Vec2[]): number[] {
  const s = [0];
  for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return s;
}

/** Resample a polyline at a fixed step (last point kept). */
export function resample(pts: Vec2[], step: number): Vec2[] {
  const s = cumulative(pts);
  const L = s[s.length - 1];
  const n = Math.max(1, Math.round(L / step));
  const out: Vec2[] = [];
  let j = 0;
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * L;
    while (j < s.length - 2 && s[j + 1] < t) j++;
    const seg = s[j + 1] - s[j];
    const f = seg > 0 ? (t - s[j]) / seg : 0;
    out.push([pts[j][0] + f * (pts[j + 1][0] - pts[j][0]), pts[j][1] + f * (pts[j + 1][1] - pts[j][1])]);
  }
  return out;
}

/** Point on polyline at arc-length t. */
export function pointAt(pts: Vec2[], cum: number[], t: number): Vec2 {
  if (t <= 0) return pts[0];
  if (t >= cum[cum.length - 1]) return pts[pts.length - 1];
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (cum[m] <= t) lo = m;
    else hi = m;
  }
  const f = (t - cum[lo]) / (cum[hi] - cum[lo] || 1);
  return [pts[lo][0] + f * (pts[hi][0] - pts[lo][0]), pts[lo][1] + f * (pts[hi][1] - pts[lo][1])];
}

/** Uniform grid spatial index over segments of polylines / items with bboxes. */
export class GridIndex<T> {
  private cells = new Map<string, T[]>();
  readonly size: number;
  constructor(size: number) {
    this.size = size;
  }
  private k(ix: number, iz: number) {
    return `${ix},${iz}`;
  }
  insert(item: T, minX: number, minZ: number, maxX: number, maxZ: number) {
    const s = this.size;
    for (let ix = Math.floor(minX / s); ix <= Math.floor(maxX / s); ix++)
      for (let iz = Math.floor(minZ / s); iz <= Math.floor(maxZ / s); iz++) {
        const key = this.k(ix, iz);
        let c = this.cells.get(key);
        if (!c) this.cells.set(key, (c = []));
        c.push(item);
      }
  }
  query(minX: number, minZ: number, maxX: number, maxZ: number): Set<T> {
    const out = new Set<T>();
    const s = this.size;
    for (let ix = Math.floor(minX / s); ix <= Math.floor(maxX / s); ix++)
      for (let iz = Math.floor(minZ / s); iz <= Math.floor(maxZ / s); iz++) {
        const c = this.cells.get(this.k(ix, iz));
        if (c) for (const it of c) out.add(it);
      }
    return out;
  }
}

/** Distance field to a set of polylines (fast nearest-distance queries). */
export class PolylineDistance {
  private idx = new GridIndex<[Vec2, Vec2]>(50);
  private coarse: Vec2[] = [];
  constructor(lines: Vec2[][]) {
    for (const l of lines) {
      for (let i = 1; i < l.length; i++) {
        const a = l[i - 1];
        const b = l[i];
        this.idx.insert([a, b], Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]));
      }
      const r = resample(l, 4);
      this.coarse.push(...r);
    }
  }
  /** Nearest distance (exact within 200 m, ±2 m beyond). `maxR` kept for API compatibility. */
  dist(p: Vec2, _maxR = 2000): number {
    for (let r = 50; r <= 200; r *= 2) {
      let best = Infinity;
      for (const [a, b] of this.idx.query(p[0] - r, p[1] - r, p[0] + r, p[1] + r)) {
        const d = segDist(p, a, b).d;
        if (d < best) best = d;
      }
      if (best <= r) return best;
    }
    let best = Infinity;
    for (const q of this.coarse) {
      const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  }
}

/** Douglas–Peucker simplification. */
export function simplify(pts: Vec2[], tol: number): Vec2[] {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [i0, i1] = stack.pop()!;
    let best = -1;
    let bi = -1;
    for (let i = i0 + 1; i < i1; i++) {
      const d = segDist(pts[i], pts[i0], pts[i1]).d;
      if (d > best) {
        best = d;
        bi = i;
      }
    }
    if (best > tol) {
      keep[bi] = 1;
      stack.push([i0, bi], [bi, i1]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Clean a ring: drop duplicate/near-duplicate points and collinear vertices. */
export function cleanRing(ring: Vec2[], eps = 0.05, collinearTol = 0.03): Vec2[] {
  let pts = ring.filter((p, i) => {
    const q = ring[(i + 1) % ring.length];
    return Math.hypot(p[0] - q[0], p[1] - q[1]) > eps;
  });
  let changed = true;
  while (changed && pts.length > 3) {
    changed = false;
    for (let i = 0; i < pts.length && pts.length > 3; i++) {
      const a = pts[(i + pts.length - 1) % pts.length];
      const b = pts[i];
      const c = pts[(i + 1) % pts.length];
      if (segDist(b, a, c).d < collinearTol) {
        pts.splice(i, 1);
        changed = true;
        i--;
      }
    }
  }
  return pts;
}

export function headingOf(a: Vec2, b: Vec2): number {
  return Math.atan2(b[1] - a[1], b[0] - a[0]);
}

export function wrapPi(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

/** Gaussian smoothing of a scalar array (edge-normalised). */
export function gaussian1D(v: number[], sigma: number): number[] {
  if (sigma <= 0) return [...v];
  const R = Math.ceil(sigma * 3);
  const w: number[] = [];
  for (let k = -R; k <= R; k++) w.push(Math.exp(-(k * k) / (2 * sigma * sigma)));
  const out = new Array<number>(v.length);
  for (let i = 0; i < v.length; i++) {
    let s = 0;
    let ws = 0;
    for (let k = -R; k <= R; k++) {
      const j = i + k;
      if (j < 0 || j >= v.length) continue;
      s += v[j] * w[k + R];
      ws += w[k + R];
    }
    out[i] = s / ws;
  }
  return out;
}

export function median(v: number[]): number {
  if (!v.length) return NaN;
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function quantile(v: number[], q: number): number {
  if (!v.length) return NaN;
  const s = [...v].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, (s.length - 1) * q));
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
}

/** Running max / min over a centred window of ±r samples. */
export function runningMax(v: number[], r: number): number[] {
  return v.map((_, i) => {
    let m = -Infinity;
    for (let k = Math.max(0, i - r); k <= Math.min(v.length - 1, i + r); k++) if (v[k] > m) m = v[k];
    return m;
  });
}
export function runningMin(v: number[], r: number): number[] {
  return v.map((_, i) => {
    let m = Infinity;
    for (let k = Math.max(0, i - r); k <= Math.min(v.length - 1, i + r); k++) if (v[k] < m) m = v[k];
    return m;
  });
}
/**
 * Morphological closing then opening of a 1D profile: fills pits narrower than 2·rClose+1 samples and
 * removes bumps narrower than 2·rOpen+1, leaving monotonic slopes untouched. Used to remove construction
 * trenches / spoil heaps present in the 2021–22 LiDAR DTM along the then-unfinished tram works.
 */
export function closeOpen(v: number[], rClose: number, rOpen: number): number[] {
  const closed = runningMin(runningMax(v, rClose), rClose);
  return runningMax(runningMin(closed, rOpen), rOpen);
}

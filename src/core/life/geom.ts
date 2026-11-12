/** 2D polyline and polygon helpers (x, z plane, +Z south). Yaw convention of the project: 0 faces -Z, CCW positive. */

export interface Pose2 {
  x: number;
  z: number;
  /** unit tangent */
  tx: number;
  tz: number;
}

/** Faster than Math.hypot for two arguments. */
export const hyp = (a: number, b: number): number => Math.sqrt(a * a + b * b);

export function yawOf(tx: number, tz: number): number {
  return Math.atan2(-tx, -tz);
}

export function wrapAngle(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

/** Arc-length parametrised polyline with O(1) amortised lookups when a segment hint is carried. */
export class Poly {
  readonly xs: Float64Array;
  readonly zs: Float64Array;
  readonly cum: Float64Array;
  readonly n: number;
  readonly length: number;
  constructor(xs: ArrayLike<number>, zs: ArrayLike<number>) {
    const n = xs.length;
    this.n = n;
    this.xs = Float64Array.from(xs);
    this.zs = Float64Array.from(zs);
    this.cum = new Float64Array(n);
    for (let i = 1; i < n; i++) this.cum[i] = this.cum[i - 1] + hyp(this.xs[i] - this.xs[i - 1], this.zs[i] - this.zs[i - 1]);
    this.length = this.cum[n - 1];
  }

  /** Segment index i such that cum[i] <= s < cum[i+1] (searching from `hint`). */
  seg(s: number, hint = 0): number {
    const n = this.n;
    let i = hint < 0 ? 0 : hint > n - 2 ? n - 2 : hint;
    const cum = this.cum;
    while (i < n - 2 && cum[i + 1] <= s) i++;
    while (i > 0 && cum[i] > s) i--;
    return i;
  }

  /** Position and unit tangent at s (clamped). Returns the segment index for use as the next hint. */
  at(s: number, out: Pose2, hint = 0): number {
    const i = this.seg(s, hint);
    const a = this.cum[i];
    const l = this.cum[i + 1] - a;
    const t = l > 1e-9 ? Math.min(1, Math.max(0, (s - a) / l)) : 0;
    const dx = this.xs[i + 1] - this.xs[i];
    const dz = this.zs[i + 1] - this.zs[i];
    out.x = this.xs[i] + dx * t;
    out.z = this.zs[i] + dz * t;
    if (l > 1e-9) {
      out.tx = dx / l;
      out.tz = dz / l;
    }
    return i;
  }

  /** Closest point: returns arc-length; writes squared distance into `Poly.lastD2`. */
  project(x: number, z: number, from = 0, to = this.n - 2): number {
    let best = Infinity;
    let bestS = 0;
    for (let i = Math.max(0, from); i <= Math.min(this.n - 2, to); i++) {
      const ax = this.xs[i];
      const az = this.zs[i];
      const dx = this.xs[i + 1] - ax;
      const dz = this.zs[i + 1] - az;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = ax + dx * t - x;
      const pz = az + dz * t - z;
      const d2 = px * px + pz * pz;
      if (d2 < best) {
        best = d2;
        bestS = this.cum[i] + t * Math.sqrt(l2);
      }
    }
    Poly.lastD2 = best;
    return bestS;
  }
  static lastD2 = 0;
}

/** Centripetal-free uniform Catmull-Rom resampling that passes through every input point. Segments longer than `maxSeg` are subdivided. */
export function smoothPolyline(pts: readonly (readonly number[])[], maxSeg: number): [number[], number[]] {
  const n = pts.length;
  const xs: number[] = [];
  const zs: number[] = [];
  const X = (i: number) => pts[Math.max(0, Math.min(n - 1, i))][0];
  const Z = (i: number) => pts[Math.max(0, Math.min(n - 1, i))][pts[0].length === 3 ? 2 : 1];
  for (let i = 0; i < n - 1; i++) {
    const l = hyp(X(i + 1) - X(i), Z(i + 1) - Z(i));
    const k = Math.max(1, Math.ceil(l / maxSeg));
    for (let j = 0; j < k; j++) {
      const t = j / k;
      const t2 = t * t;
      const t3 = t2 * t;
      const cr = (p0: number, p1: number, p2: number, p3: number) =>
        0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
      xs.push(cr(X(i - 1), X(i), X(i + 1), X(i + 2)));
      zs.push(cr(Z(i - 1), Z(i), Z(i + 1), Z(i + 2)));
    }
  }
  xs.push(X(n - 1));
  zs.push(Z(n - 1));
  return [xs, zs];
}

/**
 * Offset a polyline to the RIGHT of its direction of travel by `off` metres (negative = left). Mitred joints, limited to
 * 1.8x so sharp bends do not spike. Returns new arrays.
 */
export function offsetRight(xs: ArrayLike<number>, zs: ArrayLike<number>, off: number): [number[], number[]] {
  const n = xs.length;
  const ox: number[] = new Array(n);
  const oz: number[] = new Array(n);
  // segment right normals: tangent (tx,tz) -> right = (-tz, tx)
  let pnx = 0;
  let pnz = 0;
  for (let i = 0; i < n; i++) {
    let nx = 0;
    let nz = 0;
    if (i < n - 1) {
      const dx = xs[i + 1] - xs[i];
      const dz = zs[i + 1] - zs[i];
      const l = hyp(dx, dz) || 1;
      nx = -dz / l;
      nz = dx / l;
    } else {
      nx = pnx;
      nz = pnz;
    }
    let mx = nx;
    let mz = nz;
    if (i > 0 && i < n - 1) {
      mx = nx + pnx;
      mz = nz + pnz;
      const ml = hyp(mx, mz);
      if (ml < 1e-6) {
        mx = nx;
        mz = nz;
      } else {
        mx /= ml;
        mz /= ml;
        const c = mx * nx + mz * nz;
        const scale = Math.min(1.8, 1 / Math.max(0.2, c));
        mx *= scale;
        mz *= scale;
      }
    } else if (i === 0) {
      mx = nx;
      mz = nz;
    } else {
      mx = pnx;
      mz = pnz;
    }
    ox[i] = xs[i] + mx * off;
    oz[i] = zs[i] + mz * off;
    pnx = nx;
    pnz = nz;
  }
  return [ox, oz];
}

/** Segment intersection; returns t along AB (0..1) or -1. Writes u (along CD) to `segU`. */
export let segU = 0;
export function segIntersect(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): number {
  const rx = bx - ax;
  const rz = bz - az;
  const sx = dx - cx;
  const sz = dz - cz;
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-12) return -1;
  const t = ((cx - ax) * sz - (cz - az) * sx) / den;
  const u = ((cx - ax) * rz - (cz - az) * rx) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return -1;
  segU = u;
  return t;
}

export function pointInRing(x: number, z: number, ring: readonly (readonly number[])[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const zi = ring[i][1];
    const xj = ring[j][0];
    const zj = ring[j][1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInPolygon(x: number, z: number, ring: readonly (readonly number[])[], holes?: readonly (readonly (readonly number[])[])[]): boolean {
  if (!pointInRing(x, z, ring)) return false;
  if (holes !== undefined) for (const h of holes) if (pointInRing(x, z, h)) return false;
  return true;
}

export function ringBounds(ring: readonly (readonly number[])[]): [number, number, number, number] {
  let x0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let z1 = -Infinity;
  for (const p of ring) {
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (p[1] < z0) z0 = p[1];
    if (p[1] > z1) z1 = p[1];
  }
  return [x0, z0, x1, z1];
}

export function ringArea(ring: readonly (readonly number[])[]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return Math.abs(a) / 2;
}

export function ringCentroid(ring: readonly (readonly number[])[]): [number, number] {
  let x = 0;
  let z = 0;
  for (const p of ring) {
    x += p[0];
    z += p[1];
  }
  return [x / ring.length, z / ring.length];
}

/** Distance from a point to the segment AB. */
export function distToSeg(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return hyp(ax + dx * t - px, az + dz * t - pz);
}

/**
 * Oriented-box overlap test (separating axis). Box = centre, yaw (project convention), half length (along heading) and
 * half width. Returns the minimum penetration depth (>0 overlapping) or the negative clearance estimate.
 */
export function obbGap(
  ax: number, az: number, ayaw: number, ahl: number, ahw: number,
  bx: number, bz: number, byaw: number, bhl: number, bhw: number,
): number {
  // heading vector f = (-sin, -cos), right r = (cos, -sin)
  const afx = -Math.sin(ayaw), afz = -Math.cos(ayaw), arx = Math.cos(ayaw), arz = -Math.sin(ayaw);
  const bfx = -Math.sin(byaw), bfz = -Math.cos(byaw), brx = Math.cos(byaw), brz = -Math.sin(byaw);
  const dx = bx - ax;
  const dz = bz - az;
  let maxSep = -Infinity;
  // axes: a.f, a.r, b.f, b.r
  for (let k = 0; k < 4; k++) {
    const ux = k === 0 ? afx : k === 1 ? arx : k === 2 ? bfx : brx;
    const uz = k === 0 ? afz : k === 1 ? arz : k === 2 ? bfz : brz;
    const ra = ahl * Math.abs(afx * ux + afz * uz) + ahw * Math.abs(arx * ux + arz * uz);
    const rb = bhl * Math.abs(bfx * ux + bfz * uz) + bhw * Math.abs(brx * ux + brz * uz);
    const sep = Math.abs(dx * ux + dz * uz) - ra - rb;
    if (sep > maxSep) maxSep = sep;
  }
  return maxSep; // > 0: separated by at least this much along the best axis; <= 0: overlapping
}

/** Gap between a circle (cx,cz,r) and an oriented box. <= 0 means overlap. */
export function circleObbGap(cx: number, cz: number, r: number, bx: number, bz: number, byaw: number, bhl: number, bhw: number): number {
  const fx = -Math.sin(byaw), fz = -Math.cos(byaw), rx = Math.cos(byaw), rz = -Math.sin(byaw);
  const dx = cx - bx;
  const dz = cz - bz;
  const lf = Math.abs(dx * fx + dz * fz) - bhl;
  const lr = Math.abs(dx * rx + dz * rz) - bhw;
  const ox = lf > 0 ? lf : 0;
  const oz = lr > 0 ? lr : 0;
  if (ox === 0 && oz === 0) return -r + Math.max(lf, lr); // inside
  return hyp(ox, oz) - r;
}

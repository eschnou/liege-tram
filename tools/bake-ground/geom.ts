/** 2D geometry helpers for the ground bake. Coordinates are [x, z] metres. */
import pc from 'polygon-clipping';

export type P2 = [number, number];
export type Ring = P2[];
export type Poly = Ring[]; // outer + holes
export type MPoly = Poly[];

const SNAP = 1000; // 1 mm grid
export const snap = (v: number) => Math.round(v * SNAP) / SNAP;
export const snapRing = (r: Ring): Ring => r.map((p) => [snap(p[0]), snap(p[1])] as P2);

export function ringArea(r: Ring): number {
  let a = 0;
  for (let i = 0, n = r.length; i < n; i++) {
    const p = r[i], q = r[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}
export const mpolyArea = (m: MPoly) => m.reduce((s, p) => s + Math.abs(ringArea(p[0])) - p.slice(1).reduce((h, r) => h + Math.abs(ringArea(r)), 0), 0);

/** polygon-clipping returns closed rings (first point repeated); strip that and tiny pieces. */
function clean(m: MPoly, minArea = 1e-4): MPoly {
  const out: MPoly = [];
  for (const poly of m) {
    const rings: Ring[] = [];
    for (let k = 0; k < poly.length; k++) {
      let r = poly[k];
      if (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) r = r.slice(0, -1);
      if (r.length < 3 || Math.abs(ringArea(r)) < minArea) {
        if (k === 0) break;
        continue;
      }
      rings.push(r);
    }
    if (rings.length && rings[0].length >= 3) out.push(rings);
  }
  return out;
}

let failures = 0;
export const clipFailures = () => failures;

function safe(op: 'union' | 'intersection' | 'difference' | 'xor', a: MPoly, b: MPoly[]): MPoly {
  const f = pc[op] as (g: unknown, ...gs: unknown[]) => MPoly;
  try {
    return clean(f(a, ...b));
  } catch {
    // retry on a coarser grid (near-degenerate input)
    try {
      const q = (m: MPoly) => m.map((p) => p.map((r) => r.map((v) => [Math.round(v[0] * 200) / 200, Math.round(v[1] * 200) / 200] as P2)));
      return clean(f(q(a), ...b.map(q)));
    } catch (e) {
      failures++;
      if (failures < 20) console.warn(`  polygon ${op} failed: ${String(e).slice(0, 80)}`);
      return op === 'difference' ? a : op === 'union' ? [...a, ...b.flat()] : [];
    }
  }
}

export const union = (a: MPoly, ...b: MPoly[]) => (b.length === 0 && a.length <= 1 ? a : safe('union', a, b));
export const intersect = (a: MPoly, b: MPoly) => (a.length === 0 || b.length === 0 ? [] : safe('intersection', a, [b]));
export const xor = (a: MPoly, b: MPoly) => safe('xor', a, [b]);
export const subtractMany = (a: MPoly, b: MPoly[]) => (a.length === 0 ? [] : b.length === 0 ? a : safe('difference', a, b));
export const subtract = (a: MPoly, b: MPoly) => (a.length === 0 ? [] : b.length === 0 ? a : safe('difference', a, [b]));

/** Union of many polygons, pairwise tree (much faster than one huge call for thousands of small inputs). */
export function unionAll(list: MPoly[]): MPoly {
  let cur = list.filter((m) => m.length);
  if (cur.length === 0) return [];
  while (cur.length > 1) {
    const next: MPoly[] = [];
    for (let i = 0; i < cur.length; i += 8) next.push(cur.length - i === 1 ? cur[i] : union(cur[i], ...cur.slice(i + 1, i + 8)));
    cur = next;
  }
  return cur[0];
}

export function rect(x0: number, z0: number, x1: number, z1: number): MPoly {
  return [[[[x0, z0], [x1, z0], [x1, z1], [x0, z1]]]];
}

export interface BBox { minX: number; minZ: number; maxX: number; maxZ: number }
export function bboxOf(m: MPoly | Ring[]): BBox {
  const b = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
  const visit = (r: Ring) => {
    for (const p of r) {
      if (p[0] < b.minX) b.minX = p[0];
      if (p[0] > b.maxX) b.maxX = p[0];
      if (p[1] < b.minZ) b.minZ = p[1];
      if (p[1] > b.maxZ) b.maxZ = p[1];
    }
  };
  for (const x of m as unknown[]) {
    if (Array.isArray((x as Ring)[0]) && typeof (x as Ring)[0][0] === 'number') visit(x as Ring);
    else for (const r of x as Ring[]) visit(r);
  }
  return b;
}
export const bboxHit = (a: BBox, b: BBox, m = 0) => a.minX <= b.maxX + m && a.maxX >= b.minX - m && a.minZ <= b.maxZ + m && a.maxZ >= b.minZ - m;

export function circle(cx: number, cz: number, r: number, n = 12): Ring {
  const out: Ring = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
  }
  return out;
}

/** Quad around segment a→b with half widths left/right (left = (−dz, dx) side). */
export function segQuad(a: P2, b: P2, left: number, right: number): Ring | null {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const L = Math.hypot(dx, dz);
  if (L < 1e-4) return null;
  const nx = -dz / L, nz = dx / L;
  return [
    [a[0] - nx * right, a[1] - nz * right],
    [b[0] - nx * right, b[1] - nz * right],
    [b[0] + nx * left, b[1] + nz * left],
    [a[0] + nx * left, a[1] + nz * left],
  ];
}

/** Buffer of a polyline: segment quads + round joins (+ optional round caps). */
export function bufferLine(pts: P2[], hw: number, caps: [boolean, boolean] = [false, false], n = 12): MPoly {
  const parts: MPoly[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const q = segQuad(pts[i], pts[i + 1], hw, hw);
    if (q) parts.push([[q]]);
  }
  for (let i = 0; i < pts.length; i++) {
    const interior = i > 0 && i < pts.length - 1;
    if (interior) parts.push(joinAt(pts[i - 1], pts[i], pts[i + 1], hw, n));
    else if ((i === 0 && caps[0]) || (i === pts.length - 1 && caps[1])) parts.push([[circle(pts[i][0], pts[i][1], hw, n)]]);
  }
  return unionAll(parts);
}

/** Join between segments a→p and p→b: two wedges when nearly straight, else a disc. */
export function joinAt(a: P2, p: P2, b: P2, hw: number, n = 12): MPoly {
  const d1x = p[0] - a[0], d1z = p[1] - a[1], d2x = b[0] - p[0], d2z = b[1] - p[1];
  const l1 = Math.hypot(d1x, d1z), l2 = Math.hypot(d2x, d2z);
  if (l1 < 1e-6 || l2 < 1e-6) return [[circle(p[0], p[1], hw, n)]];
  const cos = (d1x * d2x + d1z * d2z) / (l1 * l2);
  if (cos < 0.966) return [[circle(p[0], p[1], hw, n)]];
  const n1x = -d1z / l1, n1z = d1x / l1, n2x = -d2z / l2, n2z = d2x / l2;
  const w1: Ring = [p, [p[0] + n1x * hw, p[1] + n1z * hw], [p[0] + n2x * hw, p[1] + n2z * hw]];
  const w2: Ring = [p, [p[0] - n2x * hw, p[1] - n2z * hw], [p[0] - n1x * hw, p[1] - n1z * hw]];
  const out: MPoly = [];
  if (Math.abs(ringArea(w1)) > 1e-6) out.push([w1]);
  if (Math.abs(ringArea(w2)) > 1e-6) out.push([w2]);
  return out;
}

export function polylineLength(p: P2[]): number {
  let s = 0;
  for (let i = 1; i < p.length; i++) s += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
  return s;
}

export function densify(pts: P2[], maxSeg: number): P2[] {
  const out: P2[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / maxSeg));
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

/** Point at arc length s along a polyline (clamped), with unit tangent. */
export function pointAt(p: P2[], cum: number[], s: number): { x: number; z: number; tx: number; tz: number } {
  const L = cum[cum.length - 1];
  const sc = Math.max(0, Math.min(L, s));
  let i = 1;
  while (i < cum.length - 1 && cum[i] < sc) i++;
  const a = p[i - 1], b = p[i];
  const seg = cum[i] - cum[i - 1] || 1e-9;
  const t = (sc - cum[i - 1]) / seg;
  const tx = (b[0] - a[0]) / seg, tz = (b[1] - a[1]) / seg;
  return { x: a[0] + (b[0] - a[0]) * t + tx * (s - sc), z: a[1] + (b[1] - a[1]) * t + tz * (s - sc), tx, tz };
}

export function cumLengths(p: P2[]): number[] {
  const c = [0];
  for (let i = 1; i < p.length; i++) c.push(c[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
  return c;
}

/** Projection of (x, z) on a polyline: arc length u and signed lateral v (positive on the (−dz, dx) side). */
export function project(p: P2[], cum: number[], x: number, z: number): { u: number; v: number; d2: number } {
  let best = Infinity, bu = 0, bv = 0;
  const n = p.length;
  for (let i = 0; i + 1 < n; i++) {
    const a = p[i], b = p[i + 1];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const L2 = dx * dx + dz * dz;
    if (L2 < 1e-12) continue;
    let t = ((x - a[0]) * dx + (z - a[1]) * dz) / L2;
    // extrapolate beyond the ends so the frame stays affine past the polyline
    if (i > 0 && t < 0) t = 0;
    if (i + 2 < n && t > 1) t = 1;
    const ex = x - (a[0] + dx * t), ez = z - (a[1] + dz * t);
    const tc = Math.max(0, Math.min(1, t));
    const cx = x - (a[0] + dx * tc), cz = z - (a[1] + dz * tc);
    const d2 = cx * cx + cz * cz;
    if (d2 < best) {
      best = d2;
      const L = Math.sqrt(L2);
      bu = cum[i] + t * L;
      bv = (ex * -dz + ez * dx) / L;
    }
  }
  return { u: bu, v: bv, d2: best };
}

export function pointInRing(x: number, z: number, r: Ring): boolean {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const a = r[i], b = r[j];
    if (a[1] > z !== b[1] > z && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}
export function pointInPoly(x: number, z: number, p: Poly): boolean {
  if (!pointInRing(x, z, p[0])) return false;
  for (let k = 1; k < p.length; k++) if (pointInRing(x, z, p[k])) return false;
  return true;
}

/** Segment–segment intersection parameter (t on a→b, u on c→d) or null. */
export function segX(a: P2, b: P2, c: P2, d: P2): { t: number; u: number } | null {
  const r0 = b[0] - a[0], r1 = b[1] - a[1], s0 = d[0] - c[0], s1 = d[1] - c[1];
  const den = r0 * s1 - r1 * s0;
  if (Math.abs(den) < 1e-12) return null;
  const qx = c[0] - a[0], qz = c[1] - a[1];
  const t = (qx * s1 - qz * s0) / den;
  const u = (qx * r1 - qz * r0) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, u };
}

export function distToSeg2(x: number, z: number, a: P2, b: P2): number {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const L2 = dx * dx + dz * dz;
  let t = L2 > 0 ? ((x - a[0]) * dx + (z - a[1]) * dz) / L2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = x - a[0] - dx * t, ez = z - a[1] - dz * t;
  return ex * ex + ez * ez;
}

/** Sutherland–Hodgman clip of a ring against a convex CCW-or-CW window (vertices in order). */
export function clipConvex(ring: Ring, win: Ring): Ring {
  let out = ring;
  const n = win.length;
  // orientation of window
  const sgn = ringArea(win) >= 0 ? 1 : -1;
  for (let e = 0; e < n && out.length; e++) {
    const a = win[e], b = win[(e + 1) % n];
    const ex = b[0] - a[0], ez = b[1] - a[1];
    const side = (p: P2) => sgn * (ex * (p[1] - a[1]) - ez * (p[0] - a[0]));
    const inp = out;
    out = [];
    for (let i = 0; i < inp.length; i++) {
      const cur = inp[i], prev = inp[(i + inp.length - 1) % inp.length];
      const sc = side(cur), sp = side(prev);
      if (sc >= -1e-9) {
        if (sp < -1e-9) out.push(lerpP(prev, cur, sp / (sp - sc)));
        out.push(cur);
      } else if (sp >= -1e-9) out.push(lerpP(prev, cur, sp / (sp - sc)));
    }
  }
  return out;
}
const lerpP = (a: P2, b: P2, t: number): P2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/** Polyline boundary rings of a multipolygon as closed loops (orientation kept: interior on the left). */
export function boundaryLoops(m: MPoly): Ring[] {
  const out: Ring[] = [];
  for (const p of m) for (const r of p) out.push(r);
  return out;
}

/** Clip a segment to an axis-aligned rectangle (Liang–Barsky). */
export function clipSegRect(a: P2, b: P2, x0: number, z0: number, x1: number, z1: number): [P2, P2] | null {
  let t0 = 0, t1 = 1;
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const p = [-dx, dx, -dz, dz];
  const q = [a[0] - x0, x1 - a[0], a[1] - z0, z1 - a[1]];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return null;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  if (t1 - t0 < 1e-9) return null;
  return [[a[0] + dx * t0, a[1] + dz * t0], [a[0] + dx * t1, a[1] + dz * t1]];
}

/** Ring offset by d to the left of its direction (miter joins, limited to 3 d). May self-cross. */
export function offsetRing(r: Ring, d: number): Ring {
  const n = r.length;
  const out: Ring = [];
  for (let i = 0; i < n; i++) {
    const a = r[(i + n - 1) % n], p = r[i], b = r[(i + 1) % n];
    let e1x = p[0] - a[0], e1z = p[1] - a[1], e2x = b[0] - p[0], e2z = b[1] - p[1];
    const l1 = Math.hypot(e1x, e1z) || 1, l2 = Math.hypot(e2x, e2z) || 1;
    e1x /= l1; e1z /= l1; e2x /= l2; e2z /= l2;
    const n1x = -e1z, n1z = e1x, n2x = -e2z, n2z = e2x;
    let mx = n1x + n2x, mz = n1z + n2z;
    const ml = Math.hypot(mx, mz);
    if (ml < 1e-6) { mx = n1x; mz = n1z; } else { mx /= ml; mz /= ml; }
    const c = Math.max(1 / 3, mx * n1x + mz * n1z);
    out.push([p[0] + (mx * d) / c, p[1] + (mz * d) / c]);
  }
  return out;
}

/** Keep the part of a convex polygon on the inner side of edge a→b of a window with orientation sgn (or the outer side). */
function clipHalf(r: Ring, a: P2, b: P2, sgn: number, keepInside: boolean): Ring {
  const ex = b[0] - a[0], ez = b[1] - a[1];
  const side = (p: P2) => (keepInside ? 1 : -1) * sgn * (ex * (p[1] - a[1]) - ez * (p[0] - a[0]));
  const out: Ring = [];
  for (let i = 0; i < r.length; i++) {
    const cur = r[i], prev = r[(i + r.length - 1) % r.length];
    const sc = side(cur), sp = side(prev);
    if (sc >= 0) {
      if (sp < 0) out.push(lerpP(prev, cur, sp / (sp - sc)));
      out.push(cur);
    } else if (sp >= 0) out.push(lerpP(prev, cur, sp / (sp - sc)));
  }
  return out;
}

/** Split a convex polygon by the union of convex quads: inside parts and outside parts, all convex. */
export function splitConvex(poly: Ring, quads: Ring[]): { inside: Ring[]; outside: Ring[] } {
  let outside: Ring[] = [poly];
  const inside: Ring[] = [];
  const ok = (r: Ring) => r.length >= 3 && Math.abs(ringArea(r)) > 1e-6;
  for (const q of quads) {
    const sgn = ringArea(q) >= 0 ? 1 : -1;
    const next: Ring[] = [];
    for (const o of outside) {
      let rem = o;
      for (let e = 0; e < q.length && rem.length >= 3; e++) {
        const a = q[e], b = q[(e + 1) % q.length];
        const out = clipHalf(rem, a, b, sgn, false);
        if (ok(out)) next.push(out);
        rem = clipHalf(rem, a, b, sgn, true);
      }
      if (ok(rem)) inside.push(rem);
    }
    outside = next;
    if (!outside.length) break;
  }
  return { inside, outside };
}

/** Douglas–Peucker simplification of a closed ring (keeps at least 3 points). */
export function simplifyRing(r: Ring, tol: number): Ring {
  if (r.length <= 4) return r;
  const keep = new Uint8Array(r.length);
  const rec = (i: number, j: number) => {
    let best = -1, bi = -1;
    for (let k = i + 1; k < j; k++) {
      const d = distToSeg2(r[k][0], r[k][1], r[i], r[j]);
      if (d > best) { best = d; bi = k; }
    }
    if (bi >= 0 && best > tol * tol) {
      keep[bi] = 1;
      rec(i, bi);
      rec(bi, j);
    }
  };
  // split at the point farthest from r[0]
  let far = 1, fd = -1;
  for (let k = 1; k < r.length; k++) {
    const d = (r[k][0] - r[0][0]) ** 2 + (r[k][1] - r[0][1]) ** 2;
    if (d > fd) { fd = d; far = k; }
  }
  keep[0] = 1; keep[far] = 1;
  rec(0, far);
  const ext = [...r, r[0]];
  const keep2 = new Uint8Array(ext.length);
  // second half
  const rec2 = (i: number, j: number) => {
    let best = -1, bi = -1;
    for (let k = i + 1; k < j; k++) {
      const d = distToSeg2(ext[k][0], ext[k][1], ext[i], ext[j]);
      if (d > best) { best = d; bi = k; }
    }
    if (bi >= 0 && best > tol * tol) {
      keep2[bi] = 1;
      rec2(i, bi);
      rec2(bi, j);
    }
  };
  rec2(far, ext.length - 1);
  const out: Ring = [];
  for (let k = 0; k < r.length; k++) if (keep[k] || keep2[k]) out.push(r[k]);
  return out.length >= 3 ? out : r;
}

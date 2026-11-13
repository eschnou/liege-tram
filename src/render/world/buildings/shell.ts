/**
 * Shell (always-present LOD): walls down to the lowest ground, procedural painted windows, real roof shapes with
 * eaves overhang + fascia/soffit, parapets and rooftop plant on flat roofs, party-wall chimneys, domes.
 * Street fronts of detailed buildings are flagged REPLACE: the vertex shader collapses them while the near-LOD
 * façade of their tile is shown.
 */
import { ShapeUtils, Vector2 } from 'three';
import type { Vec2 } from '../../../core/contracts.ts';
import { FL, MAT, Mesher, frameFromNormal, type WallFrame } from './mesh.ts';
import { EDGE, pointInRing, type Edge, type Prepared } from './prep.ts';
import { edgeProfile, evalH, polyArea } from './roof.ts';
import { rng } from './style.ts';

export interface WallGrid {
  flags: number;
  /** encoded aW / aW2 */
  w: [number, number, number, number];
  w2: [number, number, number, number];
  nb: number;
  bayW: number;
  floors: number;
  winKind: number;
}

/** Window grid of one wall (shared by the shell painter and the near façade so both agree). */
export function wallGrid(p: Prepared, e: Edge, edgeIndex: number): WallGrid {
  const s = p.style;
  const r = rng(p.seed + edgeIndex * 7919);
  let winKind: number = s.win;
  const L = e.len;
  if (e.kind === EDGE.PARTY) winKind = 3;
  else if (e.kind === EDGE.SIDE && r() < (s.family === 'terrace' || s.family === 'bourgeois' ? 0.55 : 0.25)) winKind = 3;
  if (L < Math.min(1.6, s.winW + 0.4)) winKind = 3;
  if (s.family === 'shed') winKind = 3;
  const bayT = winKind === 2 ? s.bayW : s.bayW;
  const nb = Math.max(1, Math.round(L / bayT));
  const bayW = L / nb;
  const winW = Math.min(s.winW, bayW - 0.35);
  const H = p.eavesY - p.gStreet;
  let floors = 0;
  for (let k = 1; k < 60; k++) {
    if (s.groundH + (k - 1) * s.storeyH + s.sillH + s.winH <= H - 0.25) floors = k;
    else break;
  }
  if (s.floors !== undefined) floors = Math.min(floors, s.floors);
  else if (s.family === 'church' || s.family === 'industrial') floors = 1;
  let flags = 0;
  if (winKind !== 3) flags |= FL.WINDOWS;
  if (s.shopGround && e.kind === EDGE.FRONT && L > 2.5) flags |= FL.SHOPGF;
  if (s.office) flags |= FL.OFFICE;
  if (p.detailed && e.kind === EDGE.FRONT && L >= 2.2) flags |= FL.REPLACE;
  const ground = s.family === 'church' || s.family === 'industrial' ? 0 : s.groundH;
  return {
    flags,
    w: [s.storeyH * 50, ground * 25, bayW * 25, winW * 50],
    w2: [s.winH * 50, s.sillH * 50, floors, winKind | (s.frameIdx << 3)],
    nb,
    bayW,
    floors,
    winKind,
  };
}

const tmpV2 = (r: number[]): Vector2[] => {
  const o: Vector2[] = [];
  for (let i = 0; i < r.length; i += 2) o.push(new Vector2(r[i], r[i + 1]));
  return o;
};

/** Triangulate a flat [x,z...] polygon (+ holes) and emit it at the heights given by fy. */
export function emitPolygon(m: Mesher, poly: number[], holes: number[][], fy: (x: number, z: number) => number, nx: number, ny: number, nz: number, uvf: (x: number, z: number) => [number, number]): void {
  const contour = tmpV2(poly);
  const hs = holes.map(tmpV2);
  let tris: number[][];
  try {
    tris = ShapeUtils.triangulateShape(contour, hs);
  } catch {
    return;
  }
  const all = [...contour, ...hs.flat()];
  const base = m.nv;
  for (const p of all) {
    const uv = uvf(p.x, p.y);
    m.v(p.x, fy(p.x, p.y), p.y, nx, ny, nz, uv[0], uv[1]);
  }
  for (const t of tris) m.triN(base + t[0], base + t[1], base + t[2], nx, ny, nz);
}

export function wallFrame(e: Edge): { f: WallFrame; u0: number; u1: number; flip: boolean } {
  const f = frameFromNormal(0, 0, e.nx, e.nz);
  const ua = e.ax * f.tx + e.az * f.tz, ub = e.bx * f.tx + e.bz * f.tz;
  const flip = ub < ua;
  const ox = flip ? e.bx : e.ax, oz = flip ? e.bz : e.az;
  return { f: frameFromNormal(ox, oz, e.nx, e.nz), u0: 0, u1: e.len, flip };
}

/** Wall top profile in frame coordinates: flat [u, yTop, ...] from u=0 to u=L. */
export function wallTop(p: Prepared, e: Edge): number[] {
  const out: number[] = [];
  const { flip } = wallFrame(e);
  if (!p.roof) {
    out.push(0, p.eavesY, e.len, p.eavesY);
    return out;
  }
  const prof = edgeProfile(p.roof.planes, e.ax, e.az, e.bx, e.bz);
  const pts: number[] = [];
  for (let i = 0; i < prof.length; i += 2) {
    const t = prof[i];
    const u = (flip ? 1 - t : t) * e.len;
    pts.push(u, p.eavesY + Math.max(0, prof[i + 1]));
  }
  if (flip) {
    for (let i = pts.length - 2; i >= 0; i -= 2) out.push(pts[i], pts[i + 1]);
  } else out.push(...pts);
  return out;
}

function emitWall(m: Mesher, p: Prepared, e: Edge, ei: number, bottom: number): void {
  const s = p.style;
  const g = wallGrid(p, e, ei);
  const { f } = wallFrame(e);
  const top = wallTop(p, e);
  m.colorArr(s.wall, s.age).mat(s.wallMat, p.seed, g.flags, 0).win(...g.w).win2(...g.w2);
  m.tileIdx = p.tile;
  const ref = p.gStreet;
  for (let i = 0; i + 2 < top.length; i += 2) {
    const u0 = top[i], y0 = top[i + 1], u1 = top[i + 2], y1 = top[i + 3];
    if (u1 - u0 < 1e-4) continue;
    const a = m.v(m.fx(f, u0, 0), bottom, m.fz(f, u0, 0), f.nx, 0, f.nz, u0, bottom - ref);
    const b = m.v(m.fx(f, u1, 0), bottom, m.fz(f, u1, 0), f.nx, 0, f.nz, u1, bottom - ref);
    const c = m.v(m.fx(f, u1, 0), y1, m.fz(f, u1, 0), f.nx, 0, f.nz, u1, y1 - ref);
    const d = m.v(m.fx(f, u0, 0), y0, m.fz(f, u0, 0), f.nx, 0, f.nz, u0, y0 - ref);
    m.triN(a, b, c, f.nx, 0, f.nz);
    m.triN(a, c, d, f.nx, 0, f.nz);
  }
}

/** World-axis box rotated to an edge frame (chimneys, rooftop plant). */
function boxAt(m: Mesher, cx: number, cz: number, nx: number, nz: number, w: number, dpt: number, y0: number, y1: number): void {
  const f = frameFromNormal(cx, cz, nx, nz);
  m.fbox(f, -w / 2, w / 2, y0, y1, -dpt / 2, dpt / 2, 1 | 2 | 8 | 16 | 32);
}

/** `lite`: quest tier — no soffits, chimney pots, parapets or rooftop plant. */
export function emitShell(m: Mesher, p: Prepared, lite = false): void {
  const s = p.style;
  const b = p.b;
  const bottom = b.minHeight ? p.eavesY - Math.max(0.4, p.eavesY - (p.gMin + 0.4 + b.minHeight)) : b.kind === 'roof' ? p.eavesY - 0.5 : p.gMin;
  m.tileIdx = p.tile;
  p.edges.forEach((e, i) => emitWall(m, p, e, i, bottom));
  p.holeEdges.forEach((e, i) => emitWall(m, p, e, 100 + i, bottom));
  m.flags(0);

  const roofY = p.eavesY;
  const r = rng(p.seed ^ 0x9e3779b9);
  if (p.roof) {
    const roof = p.roof;
    m.colorArr(s.roof, 0.5).mat(s.roofMat, p.seed, 0, 0).win(0, 0, 0, 0).win2(0, 0, 0, 0);
    for (const fc of roof.facets) {
      const pl = roof.planes[fc.plane];
      const gl = Math.hypot(pl.gx, pl.gz);
      const nl = Math.hypot(pl.gx, 1, pl.gz);
      const nx = -pl.gx / nl, ny = 1 / nl, nz = -pl.gz / nl;
      const dx = gl > 1e-6 ? pl.gx / gl : 1, dz = gl > 1e-6 ? pl.gz / gl : 0;
      const stretch = Math.sqrt(1 + gl * gl);
      emitPolygon(m, fc.poly, [], (x, z) => roofY + pl.gx * x + pl.gz * z + pl.c, nx, ny, nz, (x, z) => [x * -dz + z * dx, -(x * dx + z * dz) * stretch]);
    }
    // fascia + soffit along eaves
    const n = p.ring.length;
    m.colorArr(s.family === 'terrace' || s.family === 'bourgeois' ? s.corniceCol : [0.85, 0.85, 0.83], 0.6).mat(MAT.PAINT, p.seed);
    for (let i = 0; i < n && !lite; i++) {
      if (!roof.eave[i]) continue;
      const j = (i + 1) % n;
      const e = p.edges[i];
      const ox0 = roof.outline[i * 2], oz0 = roof.outline[i * 2 + 1], ox1 = roof.outline[j * 2], oz1 = roof.outline[j * 2 + 1];
      const y0 = roofY + evalH(roof.planes, ox0, oz0), y1 = roofY + evalH(roof.planes, ox1, oz1);
      const fh = 0.2;
      const a = m.v(ox0, y0, oz0, e.nx, 0, e.nz, 0, 0), bq = m.v(ox1, y1, oz1, e.nx, 0, e.nz, 1, 0);
      const c = m.v(ox1, y1 - fh, oz1, e.nx, 0, e.nz, 1, 0), d = m.v(ox0, y0 - fh, oz0, e.nx, 0, e.nz, 0, 0);
      m.triN(a, bq, c, e.nx, 0, e.nz);
      m.triN(a, c, d, e.nx, 0, e.nz);
      const ws = roofY - 0.12;
      const a2 = m.v(ox0, y0 - fh, oz0, 0, -1, 0, 0, 0), b2 = m.v(ox1, y1 - fh, oz1, 0, -1, 0, 1, 0);
      const c2 = m.v(p.ring[j][0], ws, p.ring[j][1], 0, -1, 0, 1, 0), d2 = m.v(p.ring[i][0], ws, p.ring[i][1], 0, -1, 0, 0, 0);
      m.triN(a2, b2, c2, 0, -1, 0);
      m.triN(a2, c2, d2, 0, -1, 0);
    }
    // chimneys on the left party wall at the ridge (terraces), or on the ridge
    if (s.chimneys && roof.ridgeH > 1 && !(lite && p.b.trackDist > 60)) {
      let best = -1, bestS = Infinity;
      const ax = p.fnz, az = -p.fnx;
      p.edges.forEach((e, i) => {
        if (e.kind !== EDGE.PARTY || e.len < 3) return;
        const sm = ((e.ax + e.bx) / 2) * ax + ((e.az + e.bz) / 2) * az;
        if (sm < bestS) (bestS = sm), (best = i);
      });
      const brick = s.wallMat === 0 ? s.wall : [0.5, 0.27, 0.2];
      m.colorArr(brick, 0.9).mat(MAT.BRICK, p.seed);
      if (best >= 0) {
        const e = p.edges[best];
        const prof = edgeProfile(roof.planes, e.ax, e.az, e.bx, e.bz);
        let tb = 0.5, hb = -1;
        for (let k = 0; k < prof.length; k += 2) if (prof[k + 1] > hb) (hb = prof[k + 1]), (tb = prof[k]);
        tb = Math.min(0.85, Math.max(0.15, tb));
        const x = e.ax + (e.bx - e.ax) * tb, z = e.az + (e.bz - e.az) * tb;
        const tx = (e.bx - e.ax) / e.len, tz = (e.bz - e.az) / e.len;
        const ytop = roofY + roof.ridgeH + 0.7 + r() * 0.5;
        // stack straddling the party wall, long side along the wall
        boxAt(m, x, z, tx, tz, 0.55, 1.0 + r() * 0.5, roofY + Math.max(0, hb) - 1.5, ytop);
        m.colorArr([0.62, 0.33, 0.22], 0.8);
        if (!lite) for (let k = 0; k < 2; k++) boxAt(m, x + tx * (k - 0.5) * 0.35, z + tz * (k - 0.5) * 0.35, tx, tz, 0.18, 0.18, ytop, ytop + 0.35);
      } else if (r() < 0.5 && p.area < 400) {
        const t = 0.2 + r() * 0.6;
        const cx = p.cx + ax * (roof.s1 - roof.s0) * (t - 0.5), cz = p.cz + az * (roof.s1 - roof.s0) * (t - 0.5);
        if (pointInRing(cx, cz, p.ring)) {
          const h = evalH(roof.planes, cx, cz);
          boxAt(m, cx, cz, p.fnx, p.fnz, 0.6, 0.6, roofY + h - 1, roofY + roof.ridgeH + 0.8);
        }
      }
    }
  } else if (p.shape === 'dome') {
    emitDome(m, p);
  } else {
    emitFlatRoof(m, p, r, lite);
  }
}

function emitFlatRoof(m: Mesher, p: Prepared, r: () => number, lite: boolean): void {
  const s = p.style;
  const y = p.eavesY;
  const ring = p.ring;
  const flat = ring.flatMap((q) => [q[0], q[1]]);
  const holes = p.holes.map((h) => h.flatMap((q) => [q[0], q[1]]));
  const parapet = !lite && p.area > 40 && ring.length <= 48 && p.holes.length === 0 && p.b.kind !== 'roof' && s.family !== 'shed';
  const uvf = (x: number, z: number): [number, number] => [x, z];
  if (!parapet) {
    m.colorArr(s.roof, 0.5).mat(s.roofMat, p.seed);
    emitPolygon(m, flat, holes, () => y, 0, 1, 0, uvf);
    return;
  }
  // inset ring (miter, clamped)
  const inset = 0.28;
  const n = ring.length;
  const inner: number[] = [];
  for (let i = 0; i < n; i++) {
    const e0 = p.edges[(i - 1 + n) % n], e1 = p.edges[i];
    let mx = e0.nx + e1.nx, mz = e0.nz + e1.nz;
    const ml = Math.hypot(mx, mz) || 1;
    mx /= ml;
    mz /= ml;
    const cosHalf = Math.max(0.35, mx * e1.nx + mz * e1.nz);
    const d = inset / cosHalf;
    inner.push(ring[i][0] - mx * d, ring[i][1] - mz * d);
  }
  if (Math.sign(polyArea(inner)) !== Math.sign(polyArea(flat)) || Math.abs(polyArea(inner)) < Math.abs(polyArea(flat)) * 0.5) {
    m.colorArr(s.roof, 0.5).mat(s.roofMat, p.seed);
    emitPolygon(m, flat, holes, () => y, 0, 1, 0, uvf);
    return;
  }
  const yc = y - 0.5;
  m.colorArr(s.roof, 0.5).mat(s.roofMat, p.seed);
  emitPolygon(m, inner, [], () => yc, 0, 1, 0, uvf);
  // coping (top of parapet) and inner faces
  const cop = s.family === 'slab' || s.family === 'office' || s.family === 'modern' ? [0.62, 0.62, 0.6] : s.trim;
  m.colorArr(cop, 0.7).mat(s.family === 'contemporary' ? MAT.RENDER : MAT.CONCRETE, p.seed);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ox0 = ring[i][0], oz0 = ring[i][1], ox1 = ring[j][0], oz1 = ring[j][1];
    const ix0 = inner[i * 2], iz0 = inner[i * 2 + 1], ix1 = inner[j * 2], iz1 = inner[j * 2 + 1];
    const a = m.v(ox0, y, oz0, 0, 1, 0, ox0, oz0), b = m.v(ox1, y, oz1, 0, 1, 0, ox1, oz1);
    const c = m.v(ix1, y, iz1, 0, 1, 0, ix1, iz1), d = m.v(ix0, y, iz0, 0, 1, 0, ix0, iz0);
    m.triN(a, b, c, 0, 1, 0);
    m.triN(a, c, d, 0, 1, 0);
    const e = p.edges[i];
    const L = e.len;
    const a2 = m.v(ix0, yc, iz0, -e.nx, 0, -e.nz, 0, yc), b2 = m.v(ix1, yc, iz1, -e.nx, 0, -e.nz, L, yc);
    const c2 = m.v(ix1, y, iz1, -e.nx, 0, -e.nz, L, y), d2 = m.v(ix0, y, iz0, -e.nx, 0, -e.nz, 0, y);
    m.triN(a2, b2, c2, -e.nx, 0, -e.nz);
    m.triN(a2, c2, d2, -e.nx, 0, -e.nz);
  }
  // rooftop plant: lift rooms, HVAC boxes, skylights
  if (p.area > 120) {
    const count = Math.min(5, 1 + Math.floor(p.area / 500));
    const ring2: Vec2[] = [];
    for (let i = 0; i < n; i++) ring2.push([inner[i * 2], inner[i * 2 + 1]]);
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const q of ring2) {
      x0 = Math.min(x0, q[0]);
      z0 = Math.min(z0, q[1]);
      x1 = Math.max(x1, q[0]);
      z1 = Math.max(z1, q[1]);
    }
    const tall = p.eavesY - p.gStreet > 18;
    for (let k = 0; k < count; k++) {
      const big = k === 0 && tall;
      const w = big ? 3 + r() * 2 : 0.8 + r() * 2.2, dp = big ? 2.5 + r() * 1.5 : 0.8 + r() * 1.6, h = big ? 2.6 + r() * 0.6 : 0.6 + r() * 1.2;
      for (let tries = 0; tries < 6; tries++) {
        const cx = x0 + (x1 - x0) * (0.15 + 0.7 * r()), cz = z0 + (z1 - z0) * (0.15 + 0.7 * r());
        const rad = Math.hypot(w, dp) / 2 + 0.3;
        let ok = pointInRing(cx, cz, ring2);
        for (let a = 0; a < 4 && ok; a++) ok = pointInRing(cx + Math.cos(a * 1.57) * rad, cz + Math.sin(a * 1.57) * rad, ring2);
        if (!ok) continue;
        if (big) m.colorArr(s.family === 'slab' ? s.wall : [0.7, 0.69, 0.66], 0.7).mat(big && s.family === 'slab' ? s.wallMat : MAT.CONCRETE, p.seed);
        else m.colorArr(r() < 0.6 ? [0.72, 0.73, 0.74] : [0.55, 0.56, 0.57], 0.4).mat(MAT.METAL, p.seed);
        boxAt(m, cx, cz, p.fnx, p.fnz, w, dp, yc, yc + h);
        break;
      }
    }
  }
}

function emitDome(m: Mesher, p: Prepared): void {
  const s = p.style;
  const ring = p.ring;
  const n = ring.length;
  const rings = 6;
  const H = Math.max(1, p.b.roof.height);
  m.colorArr(p.b.roof.material === 'copper' || p.b.roof.colour === 'vert-de-gris' ? [0.37, 0.6, 0.52] : s.roof, 0.4).mat(p.b.roof.material === 'copper' ? MAT.COPPER : MAT.SLATE, p.seed);
  const base = m.nv;
  for (let k = 0; k <= rings; k++) {
    const th = (k / rings) * (Math.PI / 2);
    const sc = Math.cos(th), y = p.eavesY + Math.sin(th) * H;
    for (let i = 0; i < n; i++) {
      const x = p.cx + (ring[i][0] - p.cx) * sc, z = p.cz + (ring[i][1] - p.cz) * sc;
      const ox = ring[i][0] - p.cx, oz = ring[i][1] - p.cz;
      const ol = Math.hypot(ox, oz) || 1;
      m.v(x, y, z, (ox / ol) * Math.cos(th), Math.sin(th), (oz / ol) * Math.cos(th), i, k);
    }
  }
  for (let k = 0; k < rings; k++)
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const a = base + k * n + i, b = base + k * n + j, c = base + (k + 1) * n + j, d = base + (k + 1) * n + i;
      const nxv = (m.nrm[a * 4] + m.nrm[c * 4]) / 254, nyv = (m.nrm[a * 4 + 1] + m.nrm[c * 4 + 1]) / 254, nzv = (m.nrm[a * 4 + 2] + m.nrm[c * 4 + 2]) / 254;
      m.triN(a, b, c, nxv, nyv, nzv);
      m.triN(a, c, d, nxv, nyv, nzv);
    }
}

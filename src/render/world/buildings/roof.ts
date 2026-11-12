/**
 * Roof model: a pitched roof is the lower envelope (min) of a few planes h = gx·x + gz·z + c rising from the eaves
 * lines of the building's front-aligned bounding rectangle. Each facet is the footprint clipped to the region where
 * its plane is the minimum (half-plane clipping, works for any footprint), so arbitrary polygons get planar,
 * watertight roofs; walls are raised to the same function, which yields gables on the right edges automatically.
 * Gabled ridges run parallel to the street front (Liège terraces: gables are the party walls).
 * Eaves overhang: eave edges are offset outward and the same planes extended (they dip below the eaves line).
 */
import type { Vec2 } from '../../../core/contracts.ts';

export interface Plane {
  gx: number;
  gz: number;
  c: number;
}

export interface RoofModel {
  planes: Plane[];
  /** Facet polygons as flat [x,z,...] arrays with the index of their plane. */
  facets: { poly: number[]; plane: number }[];
  /** Per outer edge: true when it is an eave (overhang, gutter). */
  eave: boolean[];
  /** Offset roof outline (flat [x,z,...]), same vertex count as the footprint ring. */
  outline: number[];
  /** Front direction (ridge direction for gabled), unit. */
  ax: number;
  az: number;
  /** Inward direction from the front, unit. */
  bx: number;
  bz: number;
  /** Slope of the front plane (dh/dt), for dormers. */
  slope: number;
  ridgeH: number;
  /** Bounding rectangle in (s,t) = (along front, inward). */
  s0: number;
  s1: number;
  t0: number;
  t1: number;
}

export function evalH(planes: Plane[], x: number, z: number): number {
  let h = Infinity;
  for (let i = 0; i < planes.length; i++) {
    const p = planes[i];
    const v = p.gx * x + p.gz * z + p.c;
    if (v < h) h = v;
  }
  return h;
}

/** Sutherland–Hodgman: keep the part of poly where gx·x + gz·z + c <= 0. */
export function clipHalf(poly: number[], gx: number, gz: number, c: number): number[] {
  const out: number[] = [];
  const n = poly.length / 2;
  if (n < 3) return out;
  for (let i = 0; i < n; i++) {
    const ax = poly[i * 2], az = poly[i * 2 + 1];
    const j = (i + 1) % n;
    const bx = poly[j * 2], bz = poly[j * 2 + 1];
    const fa = gx * ax + gz * az + c, fb = gx * bx + gz * bz + c;
    if (fa <= 0) out.push(ax, az);
    if ((fa <= 0) !== (fb <= 0)) {
      const t = fa / (fa - fb);
      out.push(ax + (bx - ax) * t, az + (bz - az) * t);
    }
  }
  return out;
}

export function polyArea(poly: number[]): number {
  let a = 0;
  const n = poly.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += poly[i * 2] * poly[j * 2 + 1] - poly[j * 2] * poly[i * 2 + 1];
  }
  return a / 2;
}

export interface RoofInput {
  ring: Vec2[];
  /** Outward unit normals per edge i (ring[i] → ring[i+1]). */
  normals: number[];
  party: boolean[];
  shape: string;
  roofH: number;
  /** Outward unit normal of the street front (the ridge of a gabled roof runs parallel to it). */
  fnx: number;
  fnz: number;
  overhang: number;
}

export function buildRoof(inp: RoofInput): RoofModel | null {
  const { ring, shape } = inp;
  const roofH = inp.roofH;
  if (shape === 'flat' || shape === 'dome' || roofH < 0.3 || ring.length < 3) return null;
  // s along the front (to the right of a viewer facing it), t inward from the front line
  const ax = inp.fnz, az = -inp.fnx;
  const bx = -inp.fnx, bz = -inp.fnz;
  let s0 = Infinity, s1 = -Infinity, t0 = Infinity, t1 = -Infinity;
  for (const p of ring) {
    const s = p[0] * ax + p[1] * az, t = p[0] * bx + p[1] * bz;
    s0 = Math.min(s0, s);
    s1 = Math.max(s1, s);
    t0 = Math.min(t0, t);
    t1 = Math.max(t1, t);
  }
  const W = Math.max(0.5, t1 - t0), L = Math.max(0.5, s1 - s0);
  const hw = W / 2, hl = L / 2;
  const planes: Plane[] = [];
  const addT = (k: number, fromFront: boolean, off = 0, h0 = 0) => {
    // h = h0 + k (t - t0 - off)  or  h0 + k (t1 - t - off)
    if (fromFront) planes.push({ gx: k * bx, gz: k * bz, c: h0 - k * (t0 + off) });
    else planes.push({ gx: -k * bx, gz: -k * bz, c: h0 + k * (t1 - off) });
  };
  const addS = (k: number, fromStart: boolean, off = 0, h0 = 0) => {
    if (fromStart) planes.push({ gx: k * ax, gz: k * az, c: h0 - k * (s0 + off) });
    else planes.push({ gx: -k * ax, gz: -k * az, c: h0 + k * (s1 - off) });
  };
  const anyParty = inp.party.some((p) => p);
  let slope = roofH / hw;
  let ridgeH = roofH;
  switch (shape) {
    case 'gabled':
    default: {
      const k = roofH / hw;
      addT(k, true);
      addT(k, false);
      break;
    }
    case 'hipped': {
      const k = roofH / hw;
      addT(k, true);
      addT(k, false);
      if (!anyParty) {
        addS(k, true);
        addS(k, false);
        ridgeH = Math.min(roofH, k * hl);
      }
      break;
    }
    case 'pyramidal': {
      addT(roofH / hw, true);
      addT(roofH / hw, false);
      addS(roofH / hl, true);
      addS(roofH / hl, false);
      break;
    }
    case 'skillion': {
      const k = roofH / W;
      addT(-k, true, 0, roofH); // high at the front, falling to the back
      slope = -k;
      break;
    }
    case 'mansard': {
      const d1 = Math.min(1.4, 0.35 * Math.min(hw, anyParty ? 1e9 : hl));
      const hb = roofH * 0.72;
      const k1 = hb / d1;
      const k2 = (roofH - hb) / Math.max(0.3, hw - d1);
      addT(k1, true);
      addT(k1, false);
      addT(k2, true, d1, hb);
      addT(k2, false, d1, hb);
      if (!anyParty) {
        addS(k1, true);
        addS(k1, false);
        addS(k2, true, d1, hb);
        addS(k2, false, d1, hb);
      }
      planes.push({ gx: 0, gz: 0, c: roofH });
      slope = k1;
      break;
    }
  }

  // eaves and the offset outline
  const n = ring.length;
  const hAt = (x: number, z: number) => evalH(planes, x, z);
  const eave: boolean[] = [];
  for (let i = 0; i < n; i++) {
    const p = ring[i], q = ring[(i + 1) % n];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    eave.push(!inp.party[i] && len > 0.8 && hAt(p[0], p[1]) < 0.35 && hAt(q[0], q[1]) < 0.35);
  }
  const outline: number[] = [];
  const ov = inp.overhang;
  for (let i = 0; i < n; i++) {
    const ip = (i - 1 + n) % n;
    const P = ring[i];
    const n0x = inp.normals[ip * 2], n0z = inp.normals[ip * 2 + 1];
    const n1x = inp.normals[i * 2], n1z = inp.normals[i * 2 + 1];
    const o0 = eave[ip] ? ov : 0, o1 = eave[i] ? ov : 0;
    if (o0 === 0 && o1 === 0) {
      outline.push(P[0], P[1]);
      continue;
    }
    // lines: n0·X = n0·P + o0 ; n1·X = n1·P + o1
    const det = n0x * n1z - n0z * n1x;
    let x: number, z: number;
    if (Math.abs(det) < 0.15) {
      const o = Math.max(o0, o1);
      x = P[0] + (n0x + n1x) * 0.5 * o;
      z = P[1] + (n0z + n1z) * 0.5 * o;
    } else {
      const r0 = n0x * P[0] + n0z * P[1] + o0, r1 = n1x * P[0] + n1z * P[1] + o1;
      x = (r0 * n1z - n0z * r1) / det;
      z = (n0x * r1 - r0 * n1x) / det;
      const dd = Math.hypot(x - P[0], z - P[1]);
      if (dd > ov * 3) {
        x = P[0] + ((x - P[0]) / dd) * ov * 3;
        z = P[1] + ((z - P[1]) / dd) * ov * 3;
      }
    }
    outline.push(x, z);
  }

  // facets
  const facets: { poly: number[]; plane: number }[] = [];
  for (let i = 0; i < planes.length; i++) {
    let poly = outline.slice();
    const pi = planes[i];
    for (let j = 0; j < planes.length && poly.length >= 6; j++) {
      if (j === i) continue;
      const pj = planes[j];
      // region where plane i <= plane j
      const gx = pi.gx - pj.gx, gz = pi.gz - pj.gz, c = pi.c - pj.c;
      if (Math.abs(gx) < 1e-9 && Math.abs(gz) < 1e-9) {
        if (c > 1e-9 || (Math.abs(c) <= 1e-9 && j < i)) poly = [];
        continue;
      }
      poly = clipHalf(poly, gx, gz, c + (j < i ? 1e-7 : -1e-7) * 0);
    }
    if (poly.length >= 6 && Math.abs(polyArea(poly)) > 0.01) facets.push({ poly, plane: i });
  }
  return { planes, facets, eave, outline, ax, az, bx, bz, slope, ridgeH, s0, s1, t0, t1 };
}

/**
 * Wall-top profile along edge P→Q: parameter values t∈[0,1] where the active roof plane changes, with heights.
 * Returns flat [t, h, t, h, ...] including both ends.
 */
export function edgeProfile(planes: Plane[], px: number, pz: number, qx: number, qz: number): number[] {
  const ts = [0, 1];
  const n = planes.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = planes[i], b = planes[j];
      const fa0 = a.gx * px + a.gz * pz + a.c, fa1 = a.gx * qx + a.gz * qz + a.c;
      const fb0 = b.gx * px + b.gz * pz + b.c, fb1 = b.gx * qx + b.gz * qz + b.c;
      const d0 = fa0 - fb0, d1 = fa1 - fb1;
      if ((d0 < 0) === (d1 < 0) || Math.abs(d0 - d1) < 1e-9) continue;
      const t = d0 / (d0 - d1);
      if (t <= 1e-4 || t >= 1 - 1e-4) continue;
      const x = px + (qx - px) * t, z = pz + (qz - pz) * t;
      const h = evalH(planes, x, z);
      const ha = fa0 + (fa1 - fa0) * t;
      if (Math.abs(h - ha) < 1e-4) ts.push(t);
    }
  }
  ts.sort((a, b) => a - b);
  const out: number[] = [];
  let last = -1;
  for (const t of ts) {
    if (t - last < 1e-4) continue;
    last = t;
    out.push(t, evalH(planes, px + (qx - px) * t, pz + (qz - pz) * t));
  }
  return out;
}

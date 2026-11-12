/**
 * Bodyshell: cross-section profile (tumblehome + domed roof), the long raked cab nose, per-module layout (doors,
 * windows, bogies) derived from the TramSpec, and the shell builder (outer skin, glazing, inner lining, door
 * reveals, end walls, plug-door leaves).
 *
 * Nose (read from Commons side views of the Liège cars): every profile row has its own side-view tip position dT,
 * side-wall start zS and fillet radius; in plan each row is a large-radius front arc + a corner fillet tangent to
 * the side wall. The windscreen leans back ~40° and blends into the roof 2.4 m behind the bumper tip. Between the
 * side-wall start (which moves back with height) and `noseZ0` the side wall is filled by "stretch" columns. All
 * livery shapes and the nose glazing are drawn per fragment (livery.ts); rectangular side windows and doors behind
 * the nose are real holes in the grid.
 *
 * Build frame of a module: origin at the module centre on the rail plane (y = height above rail), nose toward −z.
 * The rear cab (last module) is built as a front cab and rotated by π afterwards.
 */
import { CylinderGeometry, Matrix4, Shape, ShapeGeometry, Vector3, Path, ExtrudeGeometry, BoxGeometry } from 'three';
import type { QualitySettings, TramSpec } from '../../core/contracts.ts';
import { Bucket, Buckets, catmull2, clamp, mat, type Rect } from './geom.ts';
import { lin } from './geom.ts';
import { ATLAS } from './textures.ts';
import { LAMP } from './lamps.ts';
import { LIV, LivMode, NOSE, livCode, livMirror, sdScreen, sdSideWin } from './livery.ts';

// ───────────────────────── levels ─────────────────────────

export interface Levels {
  FL: number;
  W: number;
  skirtBot: number;
  skirtTop: number;
  strip0: number;
  strip1: number;
  screenBot: number;
  screenTop: number;
  winBot: number;
  winTop: number;
  doorTop: number;
  doorGlassBot: number;
  doorGlassTop: number;
  cantBot: number;
  cantTop: number;
  roof: number;
  ceil: number;
  top: number;
}

export function levels(spec: TramSpec): Levels {
  const FL = spec.floorHeight, H = spec.height;
  return {
    FL,
    W: spec.width / 2,
    skirtBot: 0.28,
    skirtTop: FL + 0.29,
    strip0: 1.0,
    strip1: 1.05,
    screenBot: LIV.gBot,
    screenTop: H - 0.33, // refined in makeProfile
    winBot: FL + 0.78,
    winTop: FL + 2.23,
    doorTop: FL + 2.23,
    doorGlassBot: 1.02,
    doorGlassTop: FL + 2.11,
    cantBot: LIV.sideFair - 0.05,
    cantTop: LIV.sideFair,
    roof: H,
    ceil: FL + 2.3,
    top: H,
  };
}

// ───────────────────────── profile ─────────────────────────

export interface Row {
  s: number;
  x: number;
  y: number;
  nx: number;
  ny: number;
  /** plan depth (side start − tip), m */
  b: number;
  /** nose: tip and side-wall start, m from the bumper tip; fillet radius; derived plan arc */
  dT?: number;
  zS?: number;
  rf?: number;
  Rf?: number;
  phiT?: number;
  wArch?: number;
  wSide?: number;
}

export interface Profile {
  lv: Levels;
  rows: Row[];
  /** Dense samples for lookups. */
  dense: Row[];
  bMax: number;
  n: number;
  /** plan parameter of the fillet start (front arc → fillet) */
  thetaA: number;
  thetaB: number;
  /** arc length of the roof-cap row */
  sCap: number;
  /** rows deformed as at a rounded module end (end walls, bellows) */
  endRows: Row[];
  atY(y: number, out: Row): Row;
}

/** Monotone cubic (Fritsch–Carlson) 1D interpolation. */
function monotone(xs: number[], ys: number[]): (x: number) => number {
  const n = xs.length;
  const d: number[] = [], m: number[] = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i], b = m[i + 1] / d[i], h = a * a + b * b;
    if (h > 9) {
      const t = 3 / Math.sqrt(h);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  return (x: number) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

const fn = (pts: [number, number][]) => monotone(pts.map((q) => q[0]), pts.map((q) => q[1]));
// side view of the nose, from the photographs (y above rail → m behind the bumper tip)
/** outer edge of the silver arch (= corner of the plan) */
const ARCH = fn([
  [0.28, 0.31], [0.46, 0.2], [0.65, 0.15], [0.85, 0.17], [1.24, 0.28], [1.63, 0.44], [2.03, 0.63], [2.42, 0.89], [2.81, 1.18],
  [3.21, 1.59], [3.4, 1.93], [3.54, 2.22], [3.6, 2.5],
]);
/** how far the centre line bulges ahead of the corners */
const BULGE = fn([[0.28, 0.2], [0.65, 0.2], [1.0, 0.21], [1.3, 0.24], [1.63, 0.25], [2.42, 0.24], [2.81, 0.22], [3.21, 0.19], [3.4, 0.16], [3.54, 0.13], [3.6, 0.1]]);
const FILLET = fn([[0.28, 0.5], [0.65, 0.5], [1.0, 0.44], [1.4, 0.36], [2.2, 0.3], [3.0, 0.24], [3.6, 0.16]]);
const ARCH_BAND_SIDE = 0.3;
const TAU_B = 0.72;

/** Fill the nose plan fields of a row (needs x, y). */
function planRow(r: Row): Row {
  const dT = ARCH(r.y) - BULGE(r.y);
  const zS = Math.min(ARCH(r.y) + ARCH_BAND_SIDE, NOSE.len - 0.02);
  const X = Math.max(r.x, 0);
  const D = Math.max(zS - dT, 0.03);
  let rf = Math.min(FILLET(r.y), D - 0.015, X * 0.8);
  rf = Math.max(rf, 0.003);
  const A = Math.max(X - rf, 0);
  const Rf = (A * A + D * D - rf * rf) / (2 * (D - rf));
  const ux = A, uy = D - Rf;
  const phiT = Math.atan2(ux, -uy);
  r.dT = dT;
  r.zS = dT + D;
  r.rf = rf;
  r.Rf = Rf;
  r.phiT = phiT;
  r.wArch = Rf * phiT + (rf * (Math.PI / 2 - phiT)) / 2;
  r.wSide = Rf * phiT + rf * (Math.PI / 2 - phiT);
  r.b = D;
  return r;
}

export function makeProfile(spec: TramSpec, q: QualitySettings): Profile {
  const lv = levels(spec);
  const W = lv.W, R = lv.top;
  const ctrl: [number, number][] = [
    [W - 0.07, lv.skirtBot],
    [W - 0.02, 0.36],
    [W - 0.002, 0.55],
    [W, 1.0],
    [W - 0.008, 1.6],
    [W - 0.028, 2.2],
    [W - 0.06, 2.7],
    [W - 0.11, 3.05],
    [W - 0.19, 3.3],
    [W - 0.32, 3.47],
    [W - 0.52, 3.555],
    [W - 0.8, R - 0.006],
    [0.2, R],
    [0, R],
  ];
  const poly = catmull2(ctrl, 24);
  const dense: Row[] = [];
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    if (i > 0) s += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
    const a = poly[Math.max(0, i - 1)], b = poly[Math.min(poly.length - 1, i + 1)];
    const tx = b[0] - a[0], ty = b[1] - a[1], tl = Math.hypot(tx, ty) || 1;
    dense.push(planRow({ s, x: Math.max(0, poly[i][0]), y: Math.min(R, poly[i][1]), nx: ty / tl, ny: -tx / tl, b: 0 }));
  }
  const total = s;
  const sAtY = (y: number): number => {
    for (let i = 1; i < dense.length; i++)
      if (dense[i].y >= y) {
        const t = (y - dense[i - 1].y) / (dense[i].y - dense[i - 1].y || 1);
        return dense[i - 1].s + t * (dense[i].s - dense[i - 1].s);
      }
    return total;
  };
  const sCap = sAtY(LIV.capY);
  const nUni = q.tier === 'quest' ? 9 : q.tier === 'low' ? 22 : 34;
  const params = new Set<number>();
  for (let i = 0; i <= nUni; i++) params.add((total * i) / nUni);
  for (const y of [lv.FL, LIV.gTopY, LIV.cheekY, LIV.sideLow, lv.winBot, LIV.w1Bot, LIV.gBot, lv.doorGlassBot, lv.doorGlassTop, lv.doorTop, lv.winTop, lv.ceil, LIV.sideFair, 3.3])
    params.add(sAtY(y));
  params.add(sCap);
  params.add(sCap + LIV.gTopS);
  params.add(sCap - 0.2);
  const sorted = [...params].sort((a, b) => a - b).filter((v, i, arr) => i === 0 || v - arr[i - 1] > 0.012);
  const at = (sv: number): Row => {
    let i = 1;
    while (i < dense.length - 1 && dense[i].s < sv) i++;
    const A = dense[i - 1], B = dense[i];
    const t = clamp((sv - A.s) / (B.s - A.s || 1), 0, 1);
    const nx = A.nx + (B.nx - A.nx) * t, ny = A.ny + (B.ny - A.ny) * t, nl = Math.hypot(nx, ny) || 1;
    return planRow({ s: sv, x: A.x + (B.x - A.x) * t, y: A.y + (B.y - A.y) * t, nx: nx / nl, ny: ny / nl, b: 0 });
  };
  const rows = sorted.map(at);
  lv.screenTop = Math.min(LIV.gTopY, at(sCap + LIV.gTopS).y);
  const atYFn = (y: number, out: Row): Row => Object.assign(out, at(sAtY(y)));
  const prof: Profile = { lv, rows, dense, bMax: NOSE.len, n: 2, thetaA: 0.02, thetaB: (1 - TAU_B) * (Math.PI / 2), sCap, endRows: [], atY: atYFn };
  prof.endRows = rows.map((r) => endDeform(prof, r, 0));
  return prof;
}

// rounded fairing ends (side view) at module ends
const END_Y = LIV.sideFair, END_R = 0.42, END_HMIN = 0.42;
const END_COLS = [0.04, 0.1, 0.19, 0.3];
const END_COLS_CHEAP = [0.08, 0.25];
function endDeform(p: Profile, r: Row, e: number): Row {
  if (r.y <= END_Y) return r;
  const t = Math.min(1, e / END_R);
  const h = END_HMIN + (1 - END_HMIN) * Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t)));
  // anchor: the profile point at END_Y
  const a = p.dense.find((d) => d.y >= END_Y) ?? r;
  return { ...r, x: a.x + (r.x - a.x) * h, y: END_Y + (r.y - END_Y) * h };
}

/** Point on the nose surface at profile row `r` and plan parameter θ (π/2 = front centre, 0 = side-wall start), right half. */
export function nosePoint(_p: Profile, r: Row, theta: number, noseZ0: number, out: Vector3): Vector3 {
  const base = noseZ0 - NOSE.len;
  const dT = r.dT ?? 0, zS = r.zS ?? 0, rf = r.rf ?? 0, Rf = r.Rf ?? 1, phiT = r.phiT ?? 0;
  if (r.x < 0.02) return out.set(0, r.y, base + dT);
  const tau = clamp(1 - theta / (Math.PI / 2), 0, 1);
  if (tau <= TAU_B) {
    const ph = (phiT * tau) / TAU_B;
    return out.set(Rf * Math.sin(ph), r.y, base + dT + Rf - Rf * Math.cos(ph));
  }
  const ps = phiT + ((Math.PI / 2 - phiT) * (tau - TAU_B)) / (1 - TAU_B);
  return out.set(Math.max(0, r.x - rf) + rf * Math.sin(ps), r.y, base + zS - rf * Math.cos(ps));
}

/** Horizontal surface distance from the centre line to plan parameter θ. */
export function noseArc(r: Row, theta: number): number {
  const rf = r.rf ?? 0, Rf = r.Rf ?? 1, phiT = r.phiT ?? 0;
  const tau = clamp(1 - theta / (Math.PI / 2), 0, 1);
  if (tau <= TAU_B) return (Rf * phiT * tau) / TAU_B;
  return Rf * phiT + (rf * (Math.PI / 2 - phiT) * (tau - TAU_B)) / (1 - TAU_B);
}

// ───────────────────────── layout ─────────────────────────

export type ModuleKind = 'cab' | 'long' | 'short';

export interface ModuleLayout {
  index: number;
  kind: ModuleKind;
  L: number;
  flipped: boolean;
  start: number; // distance from the nose of the tram to the module front
  z0: number;
  z1: number;
  noseZ0: number; // cab only: z where the straight side wall starts at every height
  bulkhead: number; // cab only
  doors: number[];
  doorW: number;
  windows: [number, number][];
  /** Bogie centres, tram-frame module coordinates. */
  bogies: { z: number; motored: boolean; index: number }[];
}

export const GAP = 0.15; // half bellows gap at each module end
export const CAB_LEN = NOSE.bulkhead; // nose tip to cab bulkhead

export function layoutModules(spec: TramSpec, _p: Profile): ModuleLayout[] {
  const n = spec.moduleLengths.length;
  const out: ModuleLayout[] = [];
  let start = 0;
  const doorW = 1.3;
  for (let i = 0; i < n; i++) {
    const L = spec.moduleLengths[i];
    const cab = i === 0 || i === n - 1;
    const kind: ModuleKind = cab ? 'cab' : L > 5 ? 'long' : 'short';
    const flipped = i === n - 1 && n > 1;
    const z0 = -L / 2 + (cab ? 0 : GAP), z1 = L / 2 - GAP;
    const noseZ0 = -L / 2 + NOSE.len;
    const bulkhead = -L / 2 + NOSE.bulkhead;
    const doors: number[] = [];
    // photos: the cab door sits right behind the cab; the long modules have a door at each end, windows between
    if (kind === 'cab') doors.push(-L / 2 + NOSE.doorC);
    else if (kind === 'long') {
      const dz = L / 2 - GAP - 0.27 - doorW / 2;
      doors.push(-dz, dz);
    }
    const bogies: ModuleLayout['bogies'] = [];
    spec.bogieOffsets.forEach((b, bi) => {
      if (b >= start && b < start + L) bogies.push({ z: -L / 2 + (b - start), motored: spec.motored[bi] ?? false, index: bi });
    });
    const solids: [number, number][] = [];
    if (cab) solids.push([-L / 2 - 1, noseZ0 + 0.06]);
    else solids.push([z0 - 1, z0 + 0.22]);
    solids.push([z1 - 0.22, z1 + 1]);
    for (const d of doors) solids.push([d - doorW / 2 - 0.1, d + doorW / 2 + 0.1]);
    solids.sort((a, b) => a[0] - b[0]);
    const windows: [number, number][] = [];
    const addGlass = (a: number, b: number) => {
      const len = b - a;
      if (len < 0.25) return;
      const panes = Math.max(1, Math.round(len / (kind === 'long' ? 2.1 : 1.3)));
      const mull = 0.1;
      const pw = (len - mull * (panes - 1)) / panes;
      for (let k = 0; k < panes; k++) windows.push([a + k * (pw + mull), a + k * (pw + mull) + pw]);
    };
    let cur = solids[0][1];
    for (let k = 1; k < solids.length; k++) {
      if (solids[k][0] > cur + 0.12) addGlass(cur + 0.06, solids[k][0] - 0.06);
      cur = Math.max(cur, solids[k][1]);
    }
    out.push({ index: i, kind, L, flipped, start, z0, z1, noseZ0, bulkhead, doors, doorW, windows, bogies });
    start += L;
  }
  const nd = out.reduce((a, m) => a + m.doors.length, 0);
  if (nd !== spec.doorsPerSide) console.warn(`[tram] layout gives ${nd} double doors per side, spec says ${spec.doorsPerSide}`);
  return out;
}

// ───────────────────────── shell ─────────────────────────

type Cls = 'paint' | 'glass' | 'door';

type ColKind = 'nose' | 'stretch' | 'side';
interface Col {
  k: ColKind;
  t: number; // θ (nose), fraction (stretch) or z (side)
}

const LINING_T = 0.065;
const COL_SALOON_LOW = 0xd9dad6;
const COL_SALOON = 0xeeeeec;
const COL_CAB = 0x2f3236;
const COL_REVEAL = 0x16171a;

export interface ShellOpts {
  lining: boolean;
  end: 0 | 1; // which tram end (lamp ids)
  cheap: boolean;
}

const KIND_CODE: Record<ModuleKind, number> = { cab: 1, long: 2, short: 3 };

/** Builds the right half (x ≥ 0) of a module shell in build frame. */
function shellHalf(p: Profile, lay: ModuleLayout, B: Buckets, o: ShellOpts): void {
  const lv = p.lv;
  const cab = lay.kind === 'cab';
  const rows = p.rows;
  const kc = KIND_CODE[lay.kind];
  const code = (mode: number) => livCode(kc, o.end, true, mode, lay.L);
  const cols: Col[] = [];
  if (cab) {
    const nA = o.cheap ? 5 : 12, nF = o.cheap ? 2 : 6, nS = o.cheap ? 3 : 8;
    for (let k = 0; k < nA; k++) cols.push({ k: 'nose', t: (Math.PI / 2) * (1 - (TAU_B * k) / nA) });
    for (let k = 0; k <= nF; k++) cols.push({ k: 'nose', t: (Math.PI / 2) * (1 - TAU_B - ((1 - TAU_B) * k) / nF) });
    for (let k = 1; k < nS; k++) cols.push({ k: 'stretch', t: k / nS });
  }
  const zs = new Set<number>([cab ? lay.noseZ0 : lay.z0, lay.z1]);
  for (const d of lay.doors) {
    zs.add(d - lay.doorW / 2);
    zs.add(d + lay.doorW / 2);
  }
  for (const [a, b] of lay.windows) {
    zs.add(a);
    zs.add(b);
  }
  for (const e of o.cheap ? END_COLS_CHEAP : END_COLS) {
    zs.add(lay.z1 - e);
    if (!cab) zs.add(lay.z0 + e);
  }
  if (cab) zs.add(lay.noseZ0 + 0.06);
  for (const z of [...zs].sort((a, b) => a - b)) cols.push({ k: 'side', t: z });
  const firstSide = cols.findIndex((c) => c.k === 'side');

  const NR = rows.length, NC = cols.length;
  const P: Vector3[][] = [], N: Vector3[][] = [], LV: [number, number, number][][] = [];
  const endDist = (z: number) => Math.min(lay.z1 - z, cab ? 99 : z - lay.z0);
  for (let i = 0; i < NR; i++) {
    P.push([]);
    N.push([]);
    LV.push([]);
    const r = rows[i];
    const zSb = lay.noseZ0 - NOSE.len + (r.zS ?? 0);
    for (let j = 0; j < NC; j++) {
      const c = cols[j];
      const v = new Vector3();
      let wRel = 50;
      if (c.k === 'nose') {
        nosePoint(p, r, c.t, lay.noseZ0, v);
        wRel = noseArc(r, c.t) - (r.wArch ?? 0);
      } else if (c.k === 'stretch') {
        v.set(r.x, r.y, zSb + (lay.noseZ0 - zSb) * c.t);
        wRel = (r.wSide ?? 0) - (r.wArch ?? 0) + (v.z - zSb);
      } else {
        const e = endDist(c.t);
        const rr = e < END_R ? endDeform(p, r, e) : r;
        v.set(rr.x, rr.y, c.t);
        if (cab) wRel = (r.wSide ?? 0) - (r.wArch ?? 0) + (c.t - zSb);
      }
      P[i].push(v);
      N[i].push(new Vector3());
      LV[i].push([v.z + lay.L / 2, wRel, r.s - p.sCap]);
    }
  }
  // normals (finite differences; exact row normals on the undeformed straight sides)
  const du = new Vector3(), dv = new Vector3(), mir = new Vector3();
  for (let i = 0; i < NR; i++)
    for (let j = 0; j < NC; j++) {
      const c = cols[j];
      if (c.k === 'side' && endDist(c.t) >= END_R - 1e-6) {
        N[i][j].set(rows[i].nx, rows[i].ny, 0);
        continue;
      }
      du.subVectors(P[Math.min(NR - 1, i + 1)][j], P[Math.max(0, i - 1)][j]);
      let c0: Vector3;
      if (j === 0) {
        mir.copy(P[i][Math.min(1, NC - 1)]);
        mir.x = -mir.x;
        c0 = mir;
      } else c0 = P[i][j - 1];
      dv.subVectors(P[i][Math.min(NC - 1, j + 1)], c0);
      N[i][j].crossVectors(du, dv).normalize();
      if (!isFinite(N[i][j].x) || N[i][j].lengthSq() < 0.5) N[i][j].set(0, 1, 0);
    }

  const inDoor = (z: number) => lay.doors.some((d) => Math.abs(z - d) < lay.doorW / 2);
  const inWin = (z: number) => lay.windows.some(([a, b]) => z > a && z < b);
  const sideCls = (i: number, j: number): Cls => {
    const ym = (rows[i].y + rows[i + 1].y) / 2;
    const zm = (cols[j].t + cols[j + 1].t) / 2;
    if (inDoor(zm) && ym > lv.FL && ym < lv.doorTop) return 'door';
    if (inWin(zm) && ym > lv.winBot && ym < lv.winTop) return 'glass';
    return 'paint';
  };
  const isNoseQuad = (j: number) => cab && j < firstSide;

  // nose quads: which layers they need (sampled shape functions, conservative near edges)
  interface NoseNeed {
    paint: boolean;
    glass: boolean;
    screen: boolean;
  }
  const need: NoseNeed[][] = [];
  if (cab)
    for (let i = 0; i < NR - 1; i++) {
      need.push([]);
      for (let j = 0; j < firstSide; j++) {
        const S = 5;
        let minW = 9, maxW = -9, minS = 9, maxS = -9;
        const size = Math.max(P[i][j].distanceTo(P[i + 1][j + 1]), P[i + 1][j].distanceTo(P[i][j + 1]));
        for (let a = 0; a < S; a++)
          for (let b = 0; b < S; b++) {
            const u = a / (S - 1), w = b / (S - 1);
            const L0 = LV[i][j], L1 = LV[i][j + 1], L2 = LV[i + 1][j], L3 = LV[i + 1][j + 1];
            const lerp4 = (k: number) => (1 - u) * (1 - w) * L0[k] + u * (1 - w) * L1[k] + (1 - u) * w * L2[k] + u * w * L3[k];
            const y = (1 - w) * rows[i].y + w * rows[i + 1].y;
            const zl = lerp4(0), wr = lerp4(1), sr = lerp4(2);
            const sw = sdSideWin(zl, y, wr, sr), ss = sdScreen(y, wr, sr);
            minW = Math.min(minW, sw);
            maxW = Math.max(maxW, sw);
            minS = Math.min(minS, ss);
            maxS = Math.max(maxS, ss);
          }
        const m = size * 0.35 + 0.01;
        const glass = minW < m, screen = minS < m;
        const paint = !(maxW < -m || maxS < -m);
        need[i].push({ paint, glass, screen });
      }
    }

  // windscreen metric uv for the rain shader: lateral arc from the centre, vertical along the centre line
  const arc: number[][] = [];
  for (let i = 0; i < NR; i++) {
    arc.push([0]);
    for (let j = 1; j < NC; j++) arc[i].push(arc[i][j - 1] + P[i][j].distanceTo(P[i][j - 1]));
  }
  const vArc: number[] = [0];
  for (let i = 1; i < NR; i++) vArc.push(vArc[i - 1] + P[i][0].distanceTo(P[i - 1][0]));
  let iScreen = 0;
  while (iScreen < NR - 1 && rows[iScreen].y < lv.screenBot - 1e-4) iScreen++;

  const uvW: [number, number] = [ATLAS.white[0] + 0.01, ATLAS.white[1] + 0.01];
  const emit = (
    key: string,
    offset: number,
    inward: boolean,
    filter: (i: number, j: number) => boolean,
    color: (i: number, j: number) => number,
    livK: number,
    extraFn?: (i: number, j: number) => [number, number, number, number],
  ) => {
    const b = B.get(key);
    const cache = new Map<number, number>();
    const tmp = new Vector3();
    const vi = (i: number, j: number) => {
      const k = i * 4096 + j;
      let idx = cache.get(k);
      if (idx === undefined) {
        tmp.copy(N[i][j]).multiplyScalar(-offset).add(P[i][j]);
        const n = inward ? [-N[i][j].x, -N[i][j].y, -N[i][j].z] : N[i][j];
        const e = extraFn ? extraFn(i, j) : [0, 0, 0, 0];
        const l = LV[i][j];
        idx = b.vert(tmp, n, uvW[0], uvW[1], lin(color(i, j)), e, livK ? [l[0], l[1], l[2], livK] : [0, 0, 0, 0]);
        cache.set(k, idx);
      }
      return idx;
    };
    for (let i = 0; i < NR - 1; i++)
      for (let j = 0; j < NC - 1; j++) {
        if (!filter(i, j)) continue;
        const a = vi(i, j), bb = vi(i + 1, j), c = vi(i + 1, j + 1), d = vi(i, j + 1);
        if (inward) b.quad(a, d, c, bb);
        else b.quad(a, bb, c, d);
      }
  };
  const white = () => 0xffffff;
  // outer skin: livery paint (nose quads carry the shader-hole mode)
  emit('black', 0, false, (i, j) => isNoseQuad(j) && need[i][j].paint, white, code(LivMode.NoseSkin));
  emit('black', 0, false, (i, j) => !isNoseQuad(j) && sideCls(i, j) === 'paint', white, code(LivMode.Colour));
  // side glazing (rectangular holes) and nose glazing (shader masked)
  emit('glass', 0.012, false, (i, j) => !isNoseQuad(j) && sideCls(i, j) === 'glass', white, 0);
  if (cab) {
    emit('glass', -0.004, false, (i, j) => isNoseQuad(j) && need[i][j].glass, white, code(LivMode.Glass));
    emit('screen', -0.004, false, (i, j) => isNoseQuad(j) && need[i][j].screen, white, code(LivMode.Screen), (i, j) => [0, 0, 1.45 + arc[i][j], vArc[i] - vArc[iScreen]]);
  }

  if (!o.lining) return;
  // inner lining
  const ceilRow = rows.findIndex((r) => r.y >= lv.ceil - 1e-4);
  const isCabZone = (j: number) => cab && (cols[j].k !== 'side' || (cols[j].t + cols[Math.min(NC - 1, j + 1)].t) / 2 < lay.bulkhead + 0.1);
  const liningOk = (i: number, j: number) => {
    if (isNoseQuad(j)) return !(need[i][j].glass && !need[i][j].paint) && !(need[i][j].screen && !need[i][j].paint);
    const c = sideCls(i, j);
    return c === 'paint' && (isCabZone(j) || i < ceilRow);
  };
  const liningCol = (i: number, j: number) => {
    const jj = Math.min(j, NC - 2);
    if (isCabZone(jj)) return COL_CAB;
    return rows[i].y < lv.winBot + 0.01 ? COL_SALOON_LOW : COL_SALOON;
  };
  emit('interior', LINING_T, true, (i, j) => liningOk(i, j) && isNoseQuad(j), liningCol, code(LivMode.Lining), () => [0, 0, 1, 0]);
  emit('interior', LINING_T, true, (i, j) => liningOk(i, j) && !isNoseQuad(j), liningCol, 0, (_i, j) => [0, 0, isCabZone(Math.min(j, NC - 2)) ? 1 : 0, 0]);

  // reveals between solid and open quads (side region only: the nose glazing is flush)
  const rev = B.get('plastic');
  const revI = B.get('interior');
  const open = (c: Cls) => c === 'glass' || c === 'door';
  const tmpA = new Vector3(), tmpB = new Vector3(), tmpC = new Vector3(), tmpD = new Vector3(), nn = new Vector3(), tmpE = new Vector3();
  const addRev = (i0: number, j0: number, i1: number, j1: number, door: boolean, cabZone: boolean) => {
    tmpA.copy(P[i0][j0]);
    tmpB.copy(P[i1][j1]);
    tmpC.copy(N[i1][j1]).multiplyScalar(-LINING_T).add(P[i1][j1]);
    tmpD.copy(N[i0][j0]).multiplyScalar(-LINING_T).add(P[i0][j0]);
    const bk = door ? revI : rev;
    const col = door ? (cabZone ? COL_CAB : 0x55585c) : COL_REVEAL;
    const cc: [number, number, number] = lin(col);
    nn.subVectors(tmpB, tmpA).cross(tmpE.copy(tmpC).sub(tmpA)).normalize();
    const e = [0, 0, cabZone ? 1 : 0, 0];
    const a = bk.vert(tmpA, nn, uvW[0], uvW[1], cc, e);
    const b = bk.vert(tmpB, nn, uvW[0], uvW[1], cc, e);
    const c = bk.vert(tmpC, nn, uvW[0], uvW[1], cc, e);
    const d = bk.vert(tmpD, nn, uvW[0], uvW[1], cc, e);
    bk.quad(a, b, c, d);
    bk.quad(a, d, c, b);
  };
  for (let i = 0; i < NR - 1; i++)
    for (let j = firstSide < 0 ? 0 : firstSide; j < NC - 1; j++) {
      const c = sideCls(i, j);
      if (open(c)) continue;
      const cz = isCabZone(j);
      if (j + 1 < NC - 1 && open(sideCls(i, j + 1))) addRev(i, j + 1, i + 1, j + 1, sideCls(i, j + 1) === 'door', cz);
      if (j > (firstSide < 0 ? 0 : firstSide) && open(sideCls(i, j - 1))) addRev(i, j, i + 1, j, sideCls(i, j - 1) === 'door', cz);
      if (i + 1 < NR - 1 && open(sideCls(i + 1, j))) addRev(i + 1, j, i + 1, j + 1, sideCls(i + 1, j) === 'door', cz);
      if (i > 0 && open(sideCls(i - 1, j))) addRev(i, j, i, j + 1, sideCls(i - 1, j) === 'door', cz);
    }
}

/** Mirrors a right-half bucket set to a full section (x → −x, door side sign flipped, lamp ids mirrored). */
function mirrorBuckets(half: Buckets, full: Buckets, lampMirror: (id: number) => number): void {
  const M = new Matrix4().makeScale(-1, 1, 1);
  for (const [k, b] of half.map) {
    const dst = full.get(k);
    dst.merge(b, null);
    dst.merge(
      b,
      M,
      (e) => {
        if (k === 'screen') {
          e[2] = 2.9 - e[2];
          return;
        }
        e[0] = -e[0];
        e[3] = -e[3];
        if (k === 'lamp') e[2] = lampMirror(e[2]);
      },
      (l) => {
        l[3] = livMirror(l[3]);
      },
    );
  }
}

// ───────────────────────── door leaves ─────────────────────────

function doorLeaves(p: Profile, lay: ModuleLayout, B: Buckets, o: ShellOpts): void {
  const lv = p.lv;
  const r: Row = { s: 0, x: 0, y: 0, nx: 0, ny: 0, b: 0 };
  const ys: number[] = [lv.FL + 0.004];
  const nGl = o.cheap ? 3 : 7;
  ys.push(lv.doorGlassBot);
  for (let k = 1; k < nGl; k++) ys.push(lv.doorGlassBot + ((lv.doorGlassTop - lv.doorGlassBot) * k) / nGl);
  ys.push(lv.doorGlassTop, lv.doorTop - 0.004);
  const prof = ys.map((y) => ({ ...p.atY(y, r) }));
  const fw = 0.075; // leaf frame width
  const leafCode = livCode(KIND_CODE[lay.kind], o.end, true, LivMode.Colour, lay.L);
  for (const dz of lay.doors) {
    const leaves: [number, number, number][] = [
      [dz - lay.doorW / 2 - 0.015, dz, -1],
      [dz, dz + lay.doorW / 2 + 0.015, 1],
    ];
    for (const [za, zb, dir] of leaves) {
      const ex: [number, number, number, number] = [1, dir, 0, 1];
      const zsC = [za, za + fw, zb - fw, zb];
      const pt = (k: number, z: number, off: number, v: Vector3) => v.set(prof[k].x - prof[k].nx * off, prof[k].y - prof[k].ny * off, z);
      const surf = (key: string, off: number, inward: boolean, glass: boolean, col: number, livK: number) => {
        const b = B.get(key);
        const cc: [number, number, number] = lin(col);
        const v = new Vector3();
        for (let k = 0; k < prof.length - 1; k++)
          for (let c = 0; c < 3; c++) {
            const isGlass = k >= 1 && k < prof.length - 2 && c === 1;
            if (isGlass !== glass) continue;
            const ids: number[] = [];
            for (const [kk, cc2] of [[k, c], [k + 1, c], [k + 1, c + 1], [k, c + 1]] as const) {
              pt(kk, zsC[cc2], off, v);
              const n = inward ? [-prof[kk].nx, -prof[kk].ny, 0] : [prof[kk].nx, prof[kk].ny, 0];
              const l = livK ? [zsC[cc2] + lay.L / 2, 50, prof[kk].s - p.sCap, livK] : [0, 0, 0, 0];
              ids.push(b.vert(v, n, ATLAS.white[0] + 0.01, ATLAS.white[1] + 0.01, cc, ex, l));
            }
            if (inward) b.quad(ids[0], ids[3], ids[2], ids[1]);
            else b.quad(ids[0], ids[1], ids[2], ids[3]);
          }
      };
      surf('black', 0.006, false, false, 0xffffff, leafCode);
      surf('glass', 0.012, false, true, 0xffffff, 0);
      if (o.lining) surf('interior', 0.05, true, false, 0x5d6064, 0);
      // leaf edges
      const b = B.get('plastic');
      const v = new Vector3();
      const edge = (k0: number, z0: number, k1: number, z1: number) => {
        const ids: number[] = [];
        const nrm = new Vector3();
        for (const [k, z, off] of [[k0, z0, 0.006], [k1, z1, 0.006], [k1, z1, 0.05], [k0, z0, 0.05]] as const) {
          pt(k, z, off, v);
          ids.push(b.vert(v, nrm, 0, 0, lin(0x101114), ex));
        }
        const A = new Vector3(b.pos[ids[0] * 3], b.pos[ids[0] * 3 + 1], b.pos[ids[0] * 3 + 2]);
        const Bv = new Vector3(b.pos[ids[1] * 3], b.pos[ids[1] * 3 + 1], b.pos[ids[1] * 3 + 2]);
        const Cv = new Vector3(b.pos[ids[3] * 3], b.pos[ids[3] * 3 + 1], b.pos[ids[3] * 3 + 2]);
        nrm.subVectors(Bv, A).cross(Cv.sub(A)).normalize();
        for (const id of ids) {
          b.nrm[id * 3] = nrm.x;
          b.nrm[id * 3 + 1] = nrm.y;
          b.nrm[id * 3 + 2] = nrm.z;
        }
        b.quad(ids[0], ids[1], ids[2], ids[3]);
        b.quad(ids[0], ids[3], ids[2], ids[1]);
      };
      const K = prof.length - 1;
      edge(0, za, 0, zb);
      edge(K, za, K, zb);
      for (let k = 0; k < K; k++) {
        edge(k, za, k + 1, za);
        edge(k, zb, k + 1, zb);
      }
      // push button on the closing edge side, with green ring (lamp)
      const kb = prof.findIndex((q) => q.y > lv.FL + 1.0);
      const zBtn = dir < 0 ? zb - 0.1 : za + 0.1;
      const pr = prof[Math.max(1, kb)];
      const m = new Matrix4().lookAt(new Vector3(0, 0, 0), new Vector3(pr.nx, pr.ny, 0), new Vector3(0, 1, 0));
      m.setPosition(pr.x - pr.nx * 0.002, pr.y, zBtn);
      const rot = new Matrix4().makeRotationX(-Math.PI / 2);
      B.get('lamp').add(new CylinderGeometry(0.034, 0.036, 0.016, o.cheap ? 10 : 20), m.clone().multiply(rot), { color: 0x1a3a20, extra: [1, dir, LAMP.doorBtn(1), 1] });
    }
    // door warning lamp above the opening
    const pr = p.atY(lv.doorTop + 0.07, r);
    B.get('lamp').add(new BoxGeometry(0.008, 0.035, 0.16), mat(pr.x + 0.002, pr.y, dz), { color: 0x4a2a08, extra: [0, 0, LAMP.doorWarn(1), 0] });
    // yellow threshold strip on the sill (visible from outside, as on the photos)
    const ps = p.atY(lv.FL - 0.01, r);
    B.get('plastic').add(new BoxGeometry(0.07, 0.014, lay.doorW + 0.03), mat(ps.x - 0.03, lv.FL - 0.004, dz), { color: 0xe8b923 });
  }
}

// ───────────────────────── end walls ─────────────────────────

export function gangwayShape(lv: Levels): [number, number][] {
  const hw = 0.78, y0 = lv.FL, y1 = lv.FL + 2.1, ch = 0.3, cb = 0.05;
  return [
    [-hw + cb, y0], [hw - cb, y0], [hw, y0 + cb], [hw, y1 - ch], [hw - ch, y1], [-hw + ch, y1], [-hw, y1 - ch], [-hw, y0 + cb],
  ];
}

function endWall(p: Profile, z: number, facing: 1 | -1, B: Buckets, lining: boolean): void {
  const lv = p.lv;
  const outer = new Shape();
  const rs = p.endRows;
  outer.moveTo(rs[0].x, rs[0].y);
  for (const r of rs) outer.lineTo(r.x, r.y);
  for (let i = rs.length - 1; i >= 0; i--) outer.lineTo(-rs[i].x, rs[i].y);
  const hole = new Path();
  const g = gangwayShape(lv);
  hole.moveTo(g[0][0], g[0][1]);
  for (const q of g.slice(1)) hole.lineTo(q[0], q[1]);
  outer.holes.push(hole);
  const geo = new ShapeGeometry(outer, 1);
  const m = facing > 0 ? mat(0, 0, z) : mat(0, 0, z, 0, Math.PI);
  B.get('plastic').add(geo, m, { color: 0x111214 });
  if (lining) {
    const r: Row = { s: 0, x: 0, y: 0, nx: 0, ny: 0, b: 0 };
    const sh = new Shape();
    const yb = lv.FL, yt = lv.ceil + 0.02;
    const xs = (y: number) => p.atY(y, r).x - LINING_T - 0.005;
    sh.moveTo(-xs(yb), yb);
    sh.lineTo(xs(yb), yb);
    for (let k = 1; k <= 6; k++) {
      const y = yb + ((yt - yb) * k) / 6;
      sh.lineTo(xs(y), y);
    }
    for (let k = 6; k >= 0; k--) {
      const y = yb + ((yt - yb) * k) / 6;
      sh.lineTo(-xs(y), y);
    }
    const h2 = new Path();
    h2.moveTo(g[0][0], g[0][1]);
    for (const q of g.slice(1)) h2.lineTo(q[0], q[1]);
    sh.holes.push(h2);
    const portal = new ExtrudeGeometry(sh, { depth: 0.09, bevelEnabled: false, curveSegments: 1 });
    const pm = facing > 0 ? mat(0, 0, z - 0.09) : mat(0, 0, z + 0.09, 0, Math.PI);
    B.get('plastic').add(portal, pm, { color: 0x15161a });
  }
}

// ───────────────────────── public: module shell ─────────────────────────

export function buildShell(p: Profile, lay: ModuleLayout, o: ShellOpts): Buckets {
  const half = new Buckets();
  shellHalf(p, lay, half, o);
  doorLeaves(p, lay, half, o);
  const full = new Buckets();
  mirrorBuckets(half, full, (id) => LAMP.mirror(id));
  if (lay.kind !== 'cab') endWall(p, lay.z0, -1, full, o.lining);
  endWall(p, lay.z1, 1, full, o.lining);
  // underbody plate
  const u = full.get('plastic');
  const zA = lay.kind === 'cab' ? lay.noseZ0 - NOSE.len + 0.35 : lay.z0;
  u.add(new BoxGeometry(p.lv.W * 2 - 0.2, 0.03, lay.z1 - zA - 0.05), mat(0, p.lv.skirtBot + 0.03, (lay.z1 + zA) / 2), { color: 0x0b0b0c });
  return full;
}

/** Rear cab: built as a front cab, then turned by π → tram-frame sides swap. */
export function flipBuckets(full: Buckets): void {
  const R = new Matrix4().makeRotationY(Math.PI);
  for (const [k, b] of full.map) {
    const nb = new Bucket();
    nb.merge(b, R, (e) => {
      if (k === 'screen') return;
      e[0] = -e[0];
      if (k === 'lamp') e[2] = LAMP.mirror(e[2]);
    });
    full.map.set(k, nb);
  }
}

export type { Rect };
export { Bucket };

/** Position + outward normal on the nose surface at height y and plan parameter θ (right half, build frame). */
export function noseFrame(p: Profile, noseZ0: number, y: number, theta: number, pos: Vector3, nrm: Vector3): void {
  const r: Row = { s: 0, x: 0, y: 0, nx: 0, ny: 0, b: 0 };
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), d = new Vector3();
  p.atY(y, r);
  nosePoint(p, r, theta, noseZ0, pos);
  p.atY(y + 0.01, r);
  nosePoint(p, r, theta, noseZ0, a);
  p.atY(y - 0.01, r);
  nosePoint(p, r, theta, noseZ0, b);
  p.atY(y, r);
  nosePoint(p, r, Math.max(0, theta - 0.01), noseZ0, c);
  nosePoint(p, r, Math.min(Math.PI / 2, theta + 0.01), noseZ0, d);
  a.sub(b);
  c.sub(d);
  nrm.crossVectors(a, c).normalize();
}

/** Lateral surface distance (from the centre) → plan parameter θ at height y. */
export function thetaAtArc(p: Profile, y: number, w: number): number {
  const r: Row = { s: 0, x: 0, y: 0, nx: 0, ny: 0, b: 0 };
  p.atY(y, r);
  let lo = 0, hi = Math.PI / 2;
  for (let k = 0; k < 30; k++) {
    const m = (lo + hi) / 2;
    if (noseArc(r, m) > w) lo = m;
    else hi = m;
  }
  return (lo + hi) / 2;
}

/** Arch-centre lateral distance at height y. */
export function archArc(p: Profile, y: number): number {
  const r: Row = { s: 0, x: 0, y: 0, nx: 0, ny: 0, b: 0 };
  return p.atY(y, r).wArch ?? 0;
}

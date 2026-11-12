/**
 * Bodyshell: cross-section profile (tumblehome + roof), raked/rounded cab nose (superellipse plan sweep of the
 * profile), per-module layout (doors, windows, bogies) derived from the TramSpec, and the shell builder that
 * produces outer skin, glazing, inner lining, window reveals, end walls and plug-door leaves.
 *
 * Build frame of a module: origin at the module centre on the rail plane (y = height above rail),
 * nose/front toward −z. The rear cab (last module) is built as a front cab and rotated by π afterwards.
 */
import { CylinderGeometry, Matrix4, Shape, ShapeGeometry, Vector3, Path, ExtrudeGeometry, BoxGeometry } from 'three';
import type { QualitySettings, TramSpec } from '../../core/contracts.ts';
import { Bucket, Buckets, catmull2, clamp, mat, type Rect } from './geom.ts';
import { lin } from './geom.ts';
import { ATLAS } from './textures.ts';
import { LAMP } from './lamps.ts';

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
    skirtBot: 0.13,
    skirtTop: FL + 0.29,
    strip0: FL + 0.6,
    strip1: FL + 0.655,
    screenBot: FL + 1.04,
    screenTop: H - 0.58,
    winBot: FL + 0.78,
    winTop: FL + 2.2,
    doorTop: FL + 2.08,
    doorGlassBot: FL + 0.32,
    doorGlassTop: FL + 1.96,
    cantBot: H - 0.7,
    cantTop: H - 0.5,
    roof: H - 0.3,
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
  b: number; // nose reach at this row
}

export interface Profile {
  lv: Levels;
  rows: Row[];
  /** Dense samples for lookups. */
  dense: Row[];
  bMax: number;
  n: number; // superellipse exponent of the nose plan
  thetaA: number; // side zone → silver corner band
  thetaB: number; // silver corner band → front (windscreen)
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

export function makeProfile(spec: TramSpec, q: QualitySettings): Profile {
  const lv = levels(spec);
  const W = lv.W, R = lv.roof;
  const ctrl: [number, number][] = [
    [W - 0.075, lv.skirtBot],
    [W - 0.022, 0.26],
    [W - 0.002, 0.52],
    [W, 1.0],
    [W - 0.01, 1.6],
    [W - 0.032, 2.2],
    [W - 0.062, 2.72],
    [W - 0.1, R - 0.37],
    [W - 0.17, R - 0.21],
    [W - 0.31, R - 0.09],
    [W - 0.6, R - 0.025],
    [0.32, R],
    [0, R],
  ];
  const poly = catmull2(ctrl, 24);
  // dense rows with arc length + normals
  const dense: Row[] = [];
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    if (i > 0) s += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
    const a = poly[Math.max(0, i - 1)], b = poly[Math.min(poly.length - 1, i + 1)];
    const tx = b[0] - a[0], ty = b[1] - a[1], tl = Math.hypot(tx, ty) || 1;
    dense.push({ s, x: Math.max(0, poly[i][0]), y: poly[i][1], nx: ty / tl, ny: -tx / tl, b: 0 });
  }
  const total = s;
  const sAtY = (y: number): number => {
    for (let i = 1; i < dense.length; i++)
      if (dense[i].y >= y) {
        const t = (y - dense[i - 1].y) / (dense[i].y - dense[i - 1].y);
        return dense[i - 1].s + t * (dense[i].s - dense[i - 1].s);
      }
    return total;
  };
  // nose reach as a function of arc length (side view of the nose centreline)
  const bMax = 1.48;
  const bs = [
    [sAtY(lv.skirtBot), 1.34],
    [sAtY(0.42), 1.47],
    [sAtY(lv.strip0), bMax],
    [sAtY(lv.screenBot), 1.42],
    [sAtY(2.2), 1.27],
    [sAtY(lv.screenTop), 1.08],
    [sAtY(R - 0.21), 0.93],
    [sAtY(R - 0.09), 0.78],
    [total - 0.45, 0.6],
    [total, 0.52],
  ];
  const bf = monotone(bs.map((p) => p[0]), bs.map((p) => p[1]));
  for (const r of dense) r.b = bf(r.s);

  // output rows: uniform + forced breakpoints
  const nUni = q.tier === 'quest' ? 14 : q.tier === 'low' ? 20 : 30;
  const params = new Set<number>();
  for (let i = 0; i <= nUni; i++) params.add((total * i) / nUni);
  for (const y of [lv.skirtTop, lv.FL, lv.strip0, lv.strip1, lv.screenBot, lv.winBot, lv.doorTop, lv.winTop, lv.ceil, lv.screenTop, lv.cantBot, lv.cantTop, lv.doorGlassBot, lv.doorGlassTop])
    params.add(sAtY(y));
  const sorted = [...params].sort((a, b) => a - b).filter((v, i, arr) => i === 0 || v - arr[i - 1] > 0.012);
  const at = (sv: number): Row => {
    let i = 1;
    while (i < dense.length - 1 && dense[i].s < sv) i++;
    const A = dense[i - 1], B = dense[i];
    const t = clamp((sv - A.s) / (B.s - A.s || 1), 0, 1);
    const nx = A.nx + (B.nx - A.nx) * t, ny = A.ny + (B.ny - A.ny) * t, nl = Math.hypot(nx, ny) || 1;
    return { s: sv, x: A.x + (B.x - A.x) * t, y: A.y + (B.y - A.y) * t, nx: nx / nl, ny: ny / nl, b: bf(sv) };
  };
  const rows = sorted.map(at);
  // snap breakpoints exactly
  const atYFn = (y: number, out: Row): Row => {
    const r = at(sAtY(y));
    out.s = r.s;
    out.x = r.x;
    out.y = r.y;
    out.nx = r.nx;
    out.ny = r.ny;
    out.b = r.b;
    return out;
  };
  return { lv, rows, dense, bMax, n: 2.35, thetaA: 0.4, thetaB: 0.6, atY: atYFn };
}

const ce = (t: number, n: number) => Math.pow(Math.max(0, Math.cos(t)), 2 / n);
const se = (t: number, n: number) => Math.pow(Math.max(0, Math.sin(t)), 2 / n);

/** Point on the nose surface at profile row `r` and plan angle θ (0 = side, π/2 = front centre), right half. */
export function nosePoint(p: Profile, r: Row, theta: number, noseZ0: number, out: Vector3): Vector3 {
  return out.set(r.x * ce(theta, p.n), r.y, noseZ0 - r.b * se(theta, p.n));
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
  noseZ0: number; // cab only: z where the nose starts
  bulkhead: number; // cab only
  doors: number[];
  doorW: number;
  windows: [number, number][];
  /** Bogie centres, tram-frame module coordinates. */
  bogies: { z: number; motored: boolean; index: number }[];
}

export const GAP = 0.15; // half bellows gap at each module end
export const CAB_LEN = 2.25; // nose tip to cab bulkhead

export function layoutModules(spec: TramSpec, p: Profile): ModuleLayout[] {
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
    const noseZ0 = -L / 2 + p.bMax;
    const bulkhead = -L / 2 + CAB_LEN;
    const doors: number[] = [];
    if (kind === 'cab') doors.push(bulkhead + 0.14 + doorW / 2);
    else if (kind === 'long') doors.push(-L * 0.25, L * 0.25);
    // bogies (tram frame → build frame)
    const bogies: ModuleLayout['bogies'] = [];
    spec.bogieOffsets.forEach((b, bi) => {
      if (b >= start && b < start + L) {
        const zt = -L / 2 + (b - start);
        bogies.push({ z: zt, motored: spec.motored[bi] ?? false, index: bi });
      }
    });
    // windows: free intervals between solids
    const solids: [number, number][] = [];
    if (cab) solids.push([-L / 2 - 1, noseZ0], [bulkhead - 0.05, bulkhead + 0.14]);
    else solids.push([z0 - 1, z0 + 0.22]);
    solids.push([z1 - 0.22, z1 + 1]);
    for (const d of doors) solids.push([d - doorW / 2 - 0.1, d + doorW / 2 + 0.1]);
    solids.sort((a, b) => a[0] - b[0]);
    const windows: [number, number][] = [];
    const addGlass = (a: number, b: number) => {
      const len = b - a;
      if (len < 0.25) return;
      const panes = Math.max(1, Math.round(len / 1.55));
      const mull = 0.09;
      const pw = (len - mull * (panes - 1)) / panes;
      for (let k = 0; k < panes; k++) windows.push([a + k * (pw + mull), a + k * (pw + mull) + pw]);
    };
    let cur = solids[0][1];
    for (let k = 1; k < solids.length; k++) {
      if (solids[k][0] > cur) addGlass(cur, solids[k][0]);
      cur = Math.max(cur, solids[k][1]);
    }
    if (cab) windows.unshift([-L / 2 - 1, noseZ0]); // cab side window continues into the nose
    out.push({ index: i, kind, L, flipped, start, z0, z1, noseZ0, bulkhead, doors, doorW, windows, bogies });
    start += L;
  }
  const nd = out.reduce((a, m) => a + m.doors.length, 0);
  if (nd !== spec.doorsPerSide) console.warn(`[tram] layout gives ${nd} double doors per side, spec says ${spec.doorsPerSide}`);
  return out;
}

// ───────────────────────── shell ─────────────────────────

type Cls = 'black' | 'silver' | 'glass' | 'screen' | 'lamp' | 'hole' | 'door';

interface Col {
  nose: boolean;
  t: number; // theta (nose) or z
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

/** Builds the right half (x ≥ 0) of a module shell in build frame. */
function shellHalf(p: Profile, lay: ModuleLayout, B: Buckets, o: ShellOpts): void {
  const lv = p.lv;
  const cab = lay.kind === 'cab';
  const rows = p.rows;
  const cols: Col[] = [];
  if (cab) {
    const nS = o.cheap ? 6 : 12, nC = o.cheap ? 2 : 4, nA = o.cheap ? 3 : 6;
    for (let k = 0; k < nS; k++) cols.push({ nose: true, t: Math.PI / 2 - ((Math.PI / 2 - p.thetaB) * k) / nS });
    for (let k = 0; k < nC; k++) cols.push({ nose: true, t: p.thetaB - ((p.thetaB - p.thetaA) * k) / nC });
    for (let k = 0; k < nA; k++) {
      const f = k / nA;
      cols.push({ nose: true, t: p.thetaA * (1 - f) * (1 - 0.35 * f) });
    }
  }
  const zs = new Set<number>([cab ? lay.noseZ0 : lay.z0, lay.z1]);
  for (const d of lay.doors) {
    zs.add(d - lay.doorW / 2);
    zs.add(d + lay.doorW / 2);
  }
  for (const [a, b] of lay.windows) {
    if (a > (cab ? lay.noseZ0 : lay.z0)) zs.add(a);
    if (b < lay.z1 && b > (cab ? lay.noseZ0 : lay.z0)) zs.add(b);
  }
  if (cab) zs.add(lay.bulkhead);
  for (const z of [...zs].sort((a, b) => a - b)) cols.push({ nose: false, t: z });

  const NR = rows.length, NC = cols.length;
  const P: Vector3[][] = [], N: Vector3[][] = [];
  for (let i = 0; i < NR; i++) {
    P.push([]);
    N.push([]);
    for (let j = 0; j < NC; j++) {
      const c = cols[j];
      const v = new Vector3();
      if (c.nose) nosePoint(p, rows[i], c.t, lay.noseZ0, v);
      else v.set(rows[i].x, rows[i].y, c.t);
      P[i].push(v);
      N[i].push(new Vector3());
    }
  }
  // normals
  const du = new Vector3(), dv = new Vector3(), mir = new Vector3();
  for (let i = 0; i < NR; i++)
    for (let j = 0; j < NC; j++) {
      if (!cols[j].nose) {
        N[i][j].set(rows[i].nx, rows[i].ny, 0);
        continue;
      }
      const a = P[Math.max(0, i - 1)][j], b = P[Math.min(NR - 1, i + 1)][j];
      du.subVectors(b, a);
      let c0: Vector3;
      if (j === 0) {
        mir.copy(P[i][1]);
        mir.x = -mir.x;
        c0 = mir;
      } else c0 = P[i][j - 1];
      dv.subVectors(P[i][j + 1], c0);
      N[i][j].crossVectors(du, dv).normalize();
      if (!isFinite(N[i][j].x) || N[i][j].lengthSq() < 0.5) N[i][j].set(0, 1, 0);
    }

  const inDoor = (z: number) => lay.doors.some((d) => Math.abs(z - d) < lay.doorW / 2);
  const inWin = (z: number) => lay.windows.some(([a, b]) => z > a && z < b);
  const cls = (i: number, j: number): Cls => {
    const ym = (rows[i].y + rows[i + 1].y) / 2;
    const c0 = cols[j], c1 = cols[j + 1];
    if (c0.nose) {
      const tm = c1.nose ? (c0.t + c1.t) / 2 : c0.t / 2;
      if (tm > p.thetaB) {
        if (ym > lv.screenTop) return 'black';
        if (ym > lv.screenBot) return 'screen';
        if (ym > lv.strip1) return 'black';
        if (ym > lv.strip0) return 'lamp';
        if (ym < lv.skirtBot + 0.09) return 'black';
        return 'silver';
      }
      if (tm > p.thetaA) return 'silver';
      return side(ym, true);
    }
    const zm = (c0.t + c1.t) / 2;
    if (inDoor(zm) && ym > lv.FL && ym < lv.doorTop) return 'door';
    return side(ym, inWin(zm));
  };
  const side = (ym: number, win: boolean): Cls => {
    if (ym < lv.skirtTop) return 'silver';
    if (win && ym > lv.winBot && ym < lv.winTop) return 'glass';
    if (cab && ym > lv.cantBot && ym < lv.cantTop + 0.05) return 'silver';
    if (!cab && ym > lv.cantTop + 0.04) return 'silver';
    return 'black';
  };
  const C: Cls[][] = [];
  for (let i = 0; i < NR - 1; i++) {
    C.push([]);
    for (let j = 0; j < NC - 1; j++) C[i].push(cls(i, j));
  }

  // windscreen metric uv: horizontal arc length from centre, vertical from centreline arc length
  const arc: number[][] = [];
  for (let i = 0; i < NR; i++) {
    arc.push([0]);
    for (let j = 1; j < NC; j++) arc[i].push(arc[i][j - 1] + P[i][j].distanceTo(P[i][j - 1]));
  }
  const vArc: number[] = [0];
  for (let i = 1; i < NR; i++) vArc.push(vArc[i - 1] + P[i][0].distanceTo(P[i - 1][0]));
  let iScreen = 0;
  while (iScreen < NR - 1 && rows[iScreen].y < lv.screenBot - 1e-4) iScreen++;

  // emit a surface: per bucket vertex caches
  const emit = (key: string, offset: number, inward: boolean, filter: (c: Cls, i: number, j: number) => boolean, color: (i: number, j: number) => number, extraFn?: (i: number, j: number) => [number, number, number, number]) => {
    const b = B.get(key);
    const cache = new Map<number, number>();
    const tmp = new Vector3();
    const vi = (i: number, j: number) => {
      const k = i * 4096 + j;
      let idx = cache.get(k);
      if (idx === undefined) {
        tmp.copy(N[i][j]).multiplyScalar(-offset).add(P[i][j]);
        const col = color(i, j);
        const n = inward ? [-N[i][j].x, -N[i][j].y, -N[i][j].z] : N[i][j];
        const e = extraFn ? extraFn(i, j) : [0, 0, 0, 0];
        idx = b.vert(tmp, n, ATLAS.white[0] + 0.01, ATLAS.white[1] + 0.01, lin(col), e);
        cache.set(k, idx);
      }
      return idx;
    };
    for (let i = 0; i < NR - 1; i++)
      for (let j = 0; j < NC - 1; j++) {
        if (!filter(C[i][j], i, j)) continue;
        const a = vi(i, j), bb = vi(i + 1, j), c = vi(i + 1, j + 1), d = vi(i, j + 1);
        if (inward) b.quad(a, d, c, bb);
        else b.quad(a, bb, c, d);
      }
  };
  const white = () => 0xffffff;
  emit('black', 0, false, (c) => c === 'black', white);
  const silverCol = (i: number, j: number) => {
    const y = rows[i].y;
    const c = cols[j];
    const front = c.nose && c.t > p.thetaB + 1e-4;
    const sideZone = !c.nose || c.t < p.thetaA - 1e-4;
    if (y > lv.cantTop + 0.03 && !front) return 0xb9bec3; // roof
    if (sideZone && y <= lv.skirtTop + 1e-4) return 0x9ea3a8; // side skirt
    if (front && y <= lv.strip0 + 1e-4) return 0xe6e7e8; // lower front apron
    return 0xcfd2d6; // front shell / frame
  };
  emit('silver', 0, false, (c) => c === 'silver', silverCol);
  emit('glass', 0.012, false, (c) => c === 'glass', white);
  emit('lamp', 0, false, (c) => c === 'lamp', () => 0x3a1418, () => [0, 0, LAMP.strip(o.end), 0]);
  emit('screen', 0.004, false, (c) => c === 'screen', white, (i, j) => {
    const u = 1.45 + arc[i][j];
    const v = vArc[i] - vArc[iScreen];
    return [0, 0, u, v];
  });

  if (!o.lining) return;
  // inner lining
  const ceilRow = rows.findIndex((r) => r.y >= lv.ceil - 1e-4);
  const isCabZone = (j: number) => cab && (cols[j].nose || (cols[j + 1] && !cols[j + 1].nose && (cols[j].t + cols[j + 1].t) / 2 < lay.bulkhead));
  const liningOk = (c: Cls, i: number, j: number) => c !== 'glass' && c !== 'screen' && c !== 'door' && (isCabZone(j) || i < ceilRow);
  const liningCol = (i: number, j: number) => {
    const jj = Math.min(j, NC - 2);
    if (isCabZone(jj) || (j > 0 && isCabZone(j - 1) && cols[j].t <= lay.bulkhead + 1e-6 && !cols[j].nose)) return COL_CAB;
    return rows[i].y < lv.winBot + 0.01 ? COL_SALOON_LOW : COL_SALOON;
  };
  emit('interior', LINING_T, true, liningOk, liningCol, (i, j) => [0, 0, isCabZone(Math.min(j, NC - 2)) ? 1 : 0, 0]);

  // reveals between solid and open quads
  const rev = B.get('plastic');
  const revI = B.get('interior');
  const open = (c: Cls) => c === 'glass' || c === 'screen' || c === 'door';
  const tmpA = new Vector3(), tmpB = new Vector3(), tmpC = new Vector3(), tmpD = new Vector3(), nn = new Vector3();
  const addRev = (i0: number, j0: number, i1: number, j1: number, door: boolean, cabZone: boolean) => {
    // edge from (i0,j0) to (i1,j1)
    tmpA.copy(P[i0][j0]);
    tmpB.copy(P[i1][j1]);
    tmpC.copy(N[i1][j1]).multiplyScalar(-LINING_T).add(P[i1][j1]);
    tmpD.copy(N[i0][j0]).multiplyScalar(-LINING_T).add(P[i0][j0]);
    const bk = door ? revI : rev;
    const col = door ? (cabZone ? COL_CAB : 0x55585c) : COL_REVEAL;
    const cc: [number, number, number] = lin(col);
    nn.subVectors(tmpB, tmpA).cross(tmpC.clone().sub(tmpA)).normalize();
    const e = [0, 0, cabZone ? 1 : 0, 0];
    const a = bk.vert(tmpA, nn, ATLAS.white[0] + 0.01, ATLAS.white[1] + 0.01, cc, e);
    const b = bk.vert(tmpB, nn, ATLAS.white[0] + 0.01, ATLAS.white[1] + 0.01, cc, e);
    const c = bk.vert(tmpC, nn, ATLAS.white[0] + 0.01, ATLAS.white[1] + 0.01, cc, e);
    const d = bk.vert(tmpD, nn, ATLAS.white[0] + 0.01, ATLAS.white[1] + 0.01, cc, e);
    bk.quad(a, b, c, d);
    bk.quad(a, d, c, b); // double sided (cheap: few quads)
  };
  for (let i = 0; i < NR - 1; i++)
    for (let j = 0; j < NC - 1; j++) {
      const c = C[i][j];
      if (open(c)) continue;
      const lined = liningOk(c, i, j);
      if (!lined) continue;
      const cz = isCabZone(j);
      if (j + 1 < NC - 1 && open(C[i][j + 1])) addRev(i, j + 1, i + 1, j + 1, C[i][j + 1] === 'door', cz);
      if (j > 0 && open(C[i][j - 1])) addRev(i, j, i + 1, j, C[i][j - 1] === 'door', cz);
      if (i + 1 < NR - 1 && open(C[i + 1][j])) addRev(i + 1, j, i + 1, j + 1, C[i + 1][j] === 'door', cz);
      if (i > 0 && open(C[i - 1][j])) addRev(i, j, i, j + 1, C[i - 1][j] === 'door', cz);
    }
}

/** Mirrors a right-half bucket set to a full section (x → −x, door side sign flipped, lamp ids mirrored). */
function mirrorBuckets(half: Buckets, full: Buckets, lampMirror: (id: number) => number): void {
  const M = new Matrix4().makeScale(-1, 1, 1);
  for (const [k, b] of half.map) {
    const dst = full.get(k);
    dst.merge(b, null);
    dst.merge(b, M, (e) => {
      if (k === 'screen') {
        e[2] = 2.9 - e[2];
        return;
      }
      e[0] = -e[0];
      e[3] = -e[3];
      if (k === 'lamp') e[2] = lampMirror(e[2]);
    });
  }
}

// ───────────────────────── door leaves ─────────────────────────

function doorLeaves(p: Profile, lay: ModuleLayout, B: Buckets, o: ShellOpts): void {
  const lv = p.lv;
  const r = { s: 0, x: 0, y: 0, nx: 0, ny: 0, b: 0 };
  const ys: number[] = [lv.FL + 0.004];
  const nGl = o.cheap ? 3 : 7;
  ys.push(lv.doorGlassBot);
  for (let k = 1; k < nGl; k++) ys.push(lv.doorGlassBot + ((lv.doorGlassTop - lv.doorGlassBot) * k) / nGl);
  ys.push(lv.doorGlassTop, lv.doorTop - 0.004);
  const prof = ys.map((y) => ({ ...p.atY(y, r) }));
  const fw = 0.075; // leaf frame width
  for (const dz of lay.doors) {
    const leaves: [number, number, number][] = [
      [dz - lay.doorW / 2 - 0.015, dz, -1],
      [dz, dz + lay.doorW / 2 + 0.015, 1],
    ];
    for (const [za, zb, dir] of leaves) {
      const ex: [number, number, number, number] = [1, dir, 0, 1];
      const zsC = [za, za + fw, zb - fw, zb];
      const pt = (k: number, z: number, off: number, v: Vector3) => v.set(prof[k].x - prof[k].nx * off, prof[k].y - prof[k].ny * off, z);
      const surf = (key: string, off: number, inward: boolean, glass: boolean, col: number, ex2 = ex) => {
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
              ids.push(b.vert(v, n, ATLAS.white[0] + 0.01, ATLAS.white[1] + 0.01, cc, ex2));
            }
            if (inward) b.quad(ids[0], ids[3], ids[2], ids[1]);
            else b.quad(ids[0], ids[1], ids[2], ids[3]);
          }
      };
      surf('black', 0.006, false, false, 0xffffff);
      surf('glass', 0.025, false, true, 0xffffff);
      if (o.lining) surf('interior', 0.05, true, false, 0x5d6064);
      // leaf edges (top/bottom/sides)
      const b = B.get('black');
      const v = new Vector3();
      const edge = (k0: number, z0: number, k1: number, z1: number) => {
        const ids: number[] = [];
        const nrm = new Vector3();
        for (const [k, z, off] of [[k0, z0, 0.006], [k1, z1, 0.006], [k1, z1, 0.05], [k0, z0, 0.05]] as const) {
          pt(k, z, off, v);
          ids.push(b.vert(v, nrm, 0, 0, [1, 1, 1], ex));
        }
        // normal from cross product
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
  const rs = p.rows;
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
    // interior gangway portal: black ribbed octagonal frame (as in the Liège saloon)
    const r = { s: 0, x: 0, y: 0, nx: 0, ny: 0, b: 0 };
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
  u.add(new BoxGeometry(p.lv.W * 2 - 0.2, 0.03, (lay.z1 - (lay.kind === 'cab' ? lay.noseZ0 - 0.6 : lay.z0)) - 0.05), mat(0, p.lv.skirtBot + 0.06, (lay.z1 + (lay.kind === 'cab' ? lay.noseZ0 - 0.6 : lay.z0)) / 2), { color: 0x0b0b0c });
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

/** Position + outward normal on the nose surface at height y and plan angle θ (right half, build frame). */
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
  // du = up, dv = toward side (decreasing θ)
  a.sub(b);
  c.sub(d);
  nrm.crossVectors(a, c).normalize();
}

/**
 * Track bed ribbons and grooved rails (geometry into per-chunk builders), crossover rails as flat inlays.
 *
 * Bed: per track three ribbons per row: the centre between the rails (|v| < 0.660) and the two outer parts
 * (0.7735 .. edge). The rail strips (0.660 .. 0.7735) are left open and filled by the rail profile, so the groove is
 * real geometry. Vertex Y = `ground.heightAt` everywhere (the ground equals top-of-rail on the centreline).
 */
import type { TrackSurface } from '../../../core/contracts.ts';
import type { GroundModel } from '../../../world/ground.ts';
import { Builder, SURF } from './builder.ts';
import { RAIL_IN, RAIL_OUT, type Crossover, type Station, type TrackLayout } from './layout.ts';

/** Rail cross-section [abs lateral, y below top, polish, dirt], from the guard lip (track side) to the field side. */
const PROFILE_HIGH: number[][] = [
  [0.66, 0.0, 0, 0],
  [0.6625, -0.003, 0, 0.1],
  [0.6735, -0.003, 0.05, 0.1],
  [0.6755, -0.012, 0, 0.7],
  [0.679, -0.045, 0, 1],
  [0.714, -0.047, 0, 1],
  [0.7175, -0.014, 0.1, 0.5],
  [0.7205, -0.003, 0.75, 0],
  [0.7285, 0.0, 1, 0],
  [0.7595, 0.0, 1, 0],
  [0.7705, -0.002, 0.2, 0],
  [0.7735, -0.001, 0, 0],
];
const PROFILE_QUEST: number[][] = [
  [0.66, 0.0, 0, 0.1],
  [0.6755, -0.035, 0, 1],
  [0.714, -0.035, 0, 1],
  [0.7205, 0.0, 1, 0],
  [0.7735, 0.0, 0.35, 0],
];

export const SURF_ID: Record<TrackSurface, number> = { grass: SURF.grass, concrete: SURF.concrete, paved: SURF.setts, asphalt: SURF.asphalt, ballast: SURF.ballast };

interface Tmpl {
  nL: number;
  kL: boolean;
  nR: number;
  kR: boolean;
}

function template(st: Station, quest: boolean): Tmpl {
  const step = quest ? 1.2 : 0.45;
  const mid = (e: number, shared: boolean) => Math.max(0, Math.round(((shared ? e : e - 0.2) - RAIL_OUT) / step) - 1);
  return { nL: mid(st.eL, st.sharedL), kL: !st.sharedL, nR: mid(st.eR, st.sharedR), kR: !st.sharedR };
}

function columns(st: Station, quest: boolean, t: Tmpl): { lat: number[]; edge: number[] } {
  const lat: number[] = [];
  const edge: number[] = [];
  const side = (sign: number, e: number, n: number, kerb: boolean) => {
    const k = kerb ? Math.max(RAIL_OUT + 0.02, e - 0.2) : e;
    const pts: number[] = [RAIL_OUT];
    for (let i = 1; i <= n; i++) pts.push(RAIL_OUT + ((k - RAIL_OUT) * i) / (n + 1));
    if (kerb) pts.push(k);
    pts.push(Math.max(e, k + 0.01));
    return pts.map((p) => ({ lat: p * sign, edge: kerb ? Math.max(0, e - p) : 9 }));
  };
  const r = side(-1, st.eR, t.nR, t.kR).reverse();
  const l = side(1, st.eL, t.nL, t.kL);
  for (const c of r) {
    lat.push(c.lat);
    edge.push(c.edge);
  }
  // NaN marks the rail holes
  lat.push(NaN);
  edge.push(NaN);
  const centre = quest ? [-RAIL_IN, 0, RAIL_IN] : [-RAIL_IN, -0.33, 0, 0.33, RAIL_IN];
  for (const c of centre) {
    lat.push(c);
    edge.push(9);
  }
  lat.push(NaN);
  edge.push(NaN);
  for (const c of l) {
    lat.push(c.lat);
    edge.push(c.edge);
  }
  return { lat, edge };
}

/**
 * Emits the bed of one track into `target(chunk)` builders. A row is shared between consecutive intervals while the
 * chunk, surface and column template stay the same, so every ribbon has one constant surface id.
 */
export function buildBed(L: TrackLayout, ground: GroundModel, quest: boolean, target: (chunk: number) => Builder, grassRows?: (chunk: number, row0: RowOut, row1: RowOut) => void): void {
  const st = L.stations;
  let prev: { key: string; idx: number[]; row: RowOut } | null = null;
  for (let i = 0; i + 1 < st.length; i++) {
    const kind = L.surf[i];
    const ch = L.chunk[i];
    const b = target(ch);
    const a0 = st[i], a1 = st[i + 1];
    const t = template(a0, quest);
    const key = `${ch}|${kind}|${t.nL}|${t.kL}|${t.nR}|${t.kR}`;
    const r0 = prev && prev.key === key ? prev : emitRow(b, a0, columns(a0, quest, t), SURF_ID[kind], ground, kind === 'grass');
    const r1 = emitRow(b, a1, columns(a1, quest, t), SURF_ID[kind], ground, kind === 'grass');
    const n = r0.idx.length;
    for (let k = 0; k + 1 < n; k++) {
      const i0 = r0.idx[k], i1 = r0.idx[k + 1], j0 = r1.idx[k], j1 = r1.idx[k + 1];
      if (i0 < 0 || i1 < 0) continue; // rail hole
      b.quadN(i0, i1, j1, j0, 0, 1, 0);
    }
    if (grassRows && kind === 'grass') grassRows(ch, r0.row, r1.row);
    prev = { key, idx: r1.idx, row: r1.row };
  }
}

export interface RowOut {
  lat: number[];
  edge: number[];
  x: number[];
  y: number[];
  z: number[];
  s: number;
  /** Main-out arc-length of the row. */
  ref: number;
}

function emitRow(b: Builder, st: Station, c: { lat: number[]; edge: number[] }, surf: number, ground: GroundModel, grass: boolean): { idx: number[]; row: RowOut } {
  b.s = surf;
  b.color(1, 1, 1);
  const idx: number[] = [];
  const row: RowOut = { lat: [], edge: [], x: [], y: [], z: [], s: st.s, ref: st.refS };
  // normal from the track grade (cross slope is negligible on a tram bed)
  for (let k = 0; k < c.lat.length; k++) {
    const a = c.lat[k];
    if (Number.isNaN(a)) {
      idx.push(-1);
      continue;
    }
    const x = st.x + st.lx * a, z = st.z + st.lz * a;
    let y = ground.heightAt(x, z);
    // the lawn is very slightly crowned between and beside the rails (never below the ground)
    if (grass && c.edge[k] > 0.25 && Math.abs(Math.abs(a) - 0.717) > 0.1) y += 0.006 + 0.006 * Math.sin(x * 1.7 + z * 2.3);
    b.misc4(c.edge[k], 0, 0, 0);
    idx.push(b.v(x, y, z, 0, 1, 0, st.s, a));
    row.lat.push(a);
    row.edge.push(c.edge[k]);
    row.x.push(x);
    row.y.push(y);
    row.z.push(z);
  }
  return { idx, row };
}

/** Both rails of one track into `target(chunk)`. */
export function buildRails(L: TrackLayout, ground: GroundModel, quest: boolean, target: (chunk: number) => Builder): void {
  const P = quest ? PROFILE_QUEST : PROFILE_HIGH;
  const st = L.stations;
  for (const sign of [1, -1]) {
    let prevIdx: number[] | null = null;
    let prevChunk = -1;
    for (let i = 0; i + 1 < st.length; i++) {
      const ch = L.chunk[i];
      const b = target(ch);
      const row0 = prevIdx && prevChunk === ch ? prevIdx : railRow(b, st[i], sign, P, ground).idx;
      const cur = railRow(b, st[i + 1], sign, P, ground);
      for (let k = 0; k + 1 < P.length; k++) {
        b.quadN(row0[k * 2], row0[k * 2 + 1], cur.idx[k * 2 + 1], cur.idx[k * 2], cur.n[k * 3], cur.n[k * 3 + 1], cur.n[k * 3 + 2]);
      }
      prevIdx = cur.idx;
      prevChunk = ch;
    }
  }
}

function railRow(b: Builder, st: Station, sign: number, P: number[][], ground: GroundModel): { idx: number[]; n: number[] } {
  b.s = SURF.rail;
  b.color(1, 1, 1);
  const gx0 = st.x + st.lx * sign * RAIL_IN, gz0 = st.z + st.lz * sign * RAIL_IN;
  const gx1 = st.x + st.lx * sign * RAIL_OUT, gz1 = st.z + st.lz * sign * RAIL_OUT;
  const g0 = ground.heightAt(gx0, gz0), g1 = ground.heightAt(gx1, gz1);
  const idx: number[] = [];
  const n: number[] = [];
  for (let k = 0; k + 1 < P.length; k++) {
    const p = P[k], q = P[k + 1];
    const da = q[0] - p[0], dy = q[1] - p[1];
    const l = Math.hypot(da, dy) || 1;
    const na = -dy / l, ny = da / l;
    const wx = st.lx * sign * na, wz = st.lz * sign * na;
    n.push(wx, ny, wz);
    for (const r of [p, q]) {
      const t = (r[0] - RAIL_IN) / (RAIL_OUT - RAIL_IN);
      const x = st.x + st.lx * sign * r[0], z = st.z + st.lz * sign * r[0];
      const y = g0 + (g1 - g0) * t + r[1];
      b.misc4(r[2], r[3], -r[1], 0);
      idx.push(b.v(x, y, z, wx, ny, wz, st.s, sign * r[0]));
    }
  }
  return { idx, n };
}

/**
 * Crossover: two grooved rails as flat inlays along the connecting curve (drawn with the 'rail' layer over the bed and
 * the main rails, which gives switch blades at the toes and frogs where they cross), plus a point-machine cover.
 */
export function buildCrossover(b: Builder, c: Crossover, ground: GroundModel, quest: boolean): void {
  const P = quest ? PROFILE_QUEST : PROFILE_HIGH;
  const pts = c.pts;
  for (const sign of [1, -1]) {
    let prev: number[] | null = null;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const lx = p.tz, lz = -p.tx;
      b.s = SURF.rail;
      b.color(1, 1, 1);
      const cur: number[] = [];
      for (let k = 0; k < P.length; k++) {
        const r = P[k];
        const x = p.x + lx * sign * r[0], z = p.z + lz * sign * r[0];
        // blades: near both toes the inlay narrows to a tongue (fades the lip and groove away)
        const toe = Math.min(p.t, 1 - p.t) * c.length;
        const blade = Math.min(1, toe / 4.5);
        const dirt = r[3] * blade;
        b.misc4(r[2] * (0.4 + 0.6 * blade), dirt, 0, 0);
        cur.push(b.v(x, ground.heightAt(x, z), z, 0, 1, 0, i * 0.4, sign * r[0]));
      }
      if (prev) for (let k = 0; k + 1 < P.length; k++) b.quadN(prev[k], prev[k + 1], cur[k + 1], cur[k], 0, 1, 0);
      prev = cur;
    }
  }
  // point-machine covers at both toes, between the rails just before the toe
  for (const end of [0, pts.length - 1]) {
    const p = pts[end];
    const dir = end === 0 ? -1 : 1;
    const cx = p.x + p.tx * dir * 1.4, cz = p.z + p.tz * dir * 1.4;
    const y = ground.heightAt(cx, cz);
    b.hard(0.05, 0.05, 0.052, 0.55, 0.6);
    const t = [p.tx, 0, p.tz];
    // flat plate lying in the ground plane, facing up (tangent x left-normal = +Y)
    const ln = [p.tz, 0, -p.tx];
    b.rect(cx, y, cz, t, 0.55, ln, 0.28);
  }
}

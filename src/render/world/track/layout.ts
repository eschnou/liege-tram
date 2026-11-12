/**
 * Pure layout computations for the track part (no three.js): adaptive stations along each track, owned-strip edges,
 * effective bed surfaces, crossover pairing and curves, chunk assignment.
 */
import type { TrackSurface, Vec2 } from '../../../core/contracts.ts';
import type { TrackPath } from '../../../core/track/index.ts';
import type { GroundModel } from '../../../world/ground.ts';
import type { WorldData } from '../../../world/schema.ts';
import { DIM } from '../types.ts';

export const HALF_GAUGE = DIM.gauge / 2;
/** Lateral extent of the rail strip (lip outer edge .. field edge), absolute distance from the centreline. */
export const RAIL_IN = 0.66;
export const RAIL_OUT = 0.7735;
/** Owned half-width. */
export const OWN = DIM.trackOwnHalfWidth;
/** Where the two strips merge into one continuous bed (centre distance), metres. */
export const FILL_MAX = 7.4;
export const CHUNK_LEN = 200;

export interface Station {
  s: number;
  x: number;
  y: number;
  z: number;
  /** Unit tangent (horizontal) and left normal. */
  tx: number;
  tz: number;
  lx: number;
  lz: number;
  curvature: number;
  /** Bed edge distance on the left / right, metres from the centreline. */
  eL: number;
  eR: number;
  /** True when the edge is shared with the other track's bed (no kerb there). */
  sharedL: boolean;
  sharedR: boolean;
  /** Main-out arc-length used for chunking. */
  refS: number;
}

export interface TrackLayout {
  id: string;
  path: TrackPath;
  stations: Station[];
  /** Surface of the interval [stations[i], stations[i+1]] (after crossover overrides). */
  surf: TrackSurface[];
  /** Chunk index of the same interval. */
  chunk: number[];
}

export interface Crossover {
  a: { track: string; s: number };
  b: { track: string; s: number };
  /** Centreline samples of the connecting track [x, y, z, tx, tz] with ~0.5 m spacing. */
  pts: { x: number; z: number; tx: number; tz: number; t: number }[];
  length: number;
}

export interface Turnout {
  track: string;
  s: number;
  /** Paired crossover, or null when the data has no partner (blades only). */
  crossover: Crossover | null;
  /** +1 when the diverging track leaves forward along s, -1 backward. */
  dir: number;
  /** +1 diverging to the left, -1 to the right. */
  side: number;
}

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

/** Adaptive station arc-lengths: chord error `err` on curvature, step in [minStep, maxStep], forced cuts included. */
export function stationList(path: TrackPath, err: number, minStep: number, maxStep: number, cuts: number[]): number[] {
  const L = path.length;
  const out: number[] = [0];
  const sorted = cuts.filter((c) => c > 0.05 && c < L - 0.05).sort((a, b) => a - b);
  let ci = 0;
  let s = 0;
  while (s < L) {
    // max curvature over the next maxStep
    let k = 0;
    for (let d = 0; d <= maxStep; d += 0.5) k = Math.max(k, Math.abs(path.sample(s + d).curvature));
    let step = k > 1e-6 ? Math.sqrt((8 * err) / k) : maxStep;
    step = clamp(step, minStep, maxStep);
    let next = Math.min(L, s + step);
    while (ci < sorted.length && sorted[ci] <= s + 0.05) ci++;
    if (ci < sorted.length && sorted[ci] < next - 0.05) next = sorted[ci];
    // avoid a sliver before a cut
    else if (ci < sorted.length && sorted[ci] - next < 0.3 && sorted[ci] > next) next = sorted[ci];
    if (L - next < 0.3) next = L;
    out.push(next);
    s = next;
  }
  return out;
}

export function makeStation(path: TrackPath, s: number): Station {
  const sp = path.sample(s);
  const h = Math.hypot(sp.tangent[0], sp.tangent[2]) || 1;
  const tx = sp.tangent[0] / h, tz = sp.tangent[2] / h;
  return {
    s, x: sp.pos[0], y: sp.pos[1], z: sp.pos[2], tx, tz, lx: tz, lz: -tx, curvature: sp.curvature,
    eL: OWN, eR: OWN, sharedL: false, sharedR: false, refS: s,
  };
}

/** Where the main-out arc-length of a main-in point lies (for chunking), computed incrementally. */
export function computeLayout(
  tracks: Map<string, TrackPath>,
  quest: boolean,
  overrides: { track: string; s0: number; s1: number; kind: TrackSurface }[],
  extraCuts: Map<string, number[]>,
): TrackLayout[] {
  const ids = [...tracks.keys()];
  const ref = tracks.get('main-out') ?? tracks.get(ids[0])!;
  const layouts: TrackLayout[] = [];
  for (const id of ids) {
    const path = tracks.get(id)!;
    const others = ids.filter((o) => o !== id).map((o) => tracks.get(o)!);
    // forced cuts: surface boundaries, overrides, chunk boundaries (for the reference track), extra cuts
    const cuts: number[] = [];
    for (let s = 1; s < path.length; s += 1) if (path.surfaceAt(s) !== path.surfaceAt(s - 1)) cuts.push(refineSurfaceCut(path, s - 1, s));
    for (const o of overrides) if (o.track === id) cuts.push(o.s0, o.s1);
    for (const c of extraCuts.get(id) ?? []) cuts.push(c);
    if (path === ref) for (let s = CHUNK_LEN; s < path.length; s += CHUNK_LEN) cuts.push(s);
    else {
      // map reference chunk boundaries onto this track
      let hint: number | undefined;
      for (let s = CHUNK_LEN; s < ref.length; s += CHUNK_LEN) {
        const p = ref.sample(s).pos;
        const n = path.nearest(p[0], p[2], hint, hint === undefined ? 40 : 400);
        if (n.distance < 12) {
          cuts.push(n.s);
          hint = n.s;
        }
      }
    }
    const sl = stationList(path, quest ? 0.004 : 0.002, quest ? 0.6 : 0.4, quest ? 4 : 3, cuts);
    const stations = sl.map((s) => makeStation(path, s));
    // edges: medial line with the other track where close and parallel
    const hints: (number | undefined)[] = others.map(() => undefined);
    let refHint: number | undefined;
    for (const st of stations) {
      for (let k = 0; k < others.length; k++) {
        const o = others[k];
        // without a hint the first query scans the whole track (once)
        const n = o.nearest(st.x, st.z, hints[k], 30);
        hints[k] = n.s;
        const osp = o.sample(n.s);
        // lateral of the other centreline relative to this track
        const dx = osp.pos[0] - st.x;
        const dz = osp.pos[2] - st.z;
        const lat = dx * st.lx + dz * st.lz;
        const along = dx * st.tx + dz * st.tz;
        const d = Math.abs(lat);
        // parallel enough and abeam
        const par = Math.abs(osp.tangent[0] * st.tx + osp.tangent[2] * st.tz);
        if (d < FILL_MAX && Math.abs(along) < 1.5 && par > 0.96) {
          const e = d / 2 + 0.01;
          if (lat > 0) {
            st.eL = st.sharedL ? Math.min(st.eL, e) : e;
            st.sharedL = true;
          } else {
            st.eR = st.sharedR ? Math.min(st.eR, e) : e;
            st.sharedR = true;
          }
        }
      }
      if (path === ref) st.refS = st.s;
      else {
        const n = ref.nearest(st.x, st.z, refHint, refHint === undefined ? 40 : 30);
        refHint = n.s;
        st.refS = n.s;
      }
    }
    const surf: TrackSurface[] = [];
    const chunk: number[] = [];
    for (let i = 0; i + 1 < stations.length; i++) {
      const sm = 0.5 * (stations[i].s + stations[i + 1].s);
      let kind = path.surfaceAt(sm);
      for (const o of overrides) if (o.track === id && sm >= o.s0 && sm <= o.s1 && kind === 'grass') kind = o.kind;
      surf.push(kind);
      const rm = 0.5 * (stations[i].refS + stations[i + 1].refS);
      chunk.push(Math.max(0, Math.floor(rm / CHUNK_LEN)));
    }
    layouts.push({ id, path, stations, surf, chunk });
  }
  return layouts;
}

function refineSurfaceCut(path: TrackPath, a: number, b: number): number {
  const sa = path.surfaceAt(a);
  for (let k = 0; k < 12; k++) {
    const m = 0.5 * (a + b);
    if (path.surfaceAt(m) === sa) a = m;
    else b = m;
  }
  return 0.5 * (a + b);
}

// ───────────────────────── turnouts and crossovers ─────────────────────────

export function findTurnouts(tracks: Map<string, TrackPath>): Turnout[] {
  const ids = [...tracks.keys()];
  const out: Turnout[] = [];
  const used = new Set<string>();
  for (let i = 0; i < ids.length; i++) {
    const A = tracks.get(ids[i])!;
    for (const sA of A.pointsS) {
      const keyA = `${ids[i]}@${sA}`;
      if (used.has(keyA)) continue;
      let best: { id: string; s: number; along: number } | null = null;
      for (let j = 0; j < ids.length; j++) {
        if (j === i) continue;
        const B = tracks.get(ids[j])!;
        const pA = A.sample(sA).pos;
        const proj = B.nearest(pA[0], pA[2]);
        if (proj.distance > 6) continue;
        for (const sB of B.pointsS) {
          if (used.has(`${ids[j]}@${sB}`)) continue;
          const pB = B.sample(sB).pos;
          const back = A.nearest(pB[0], pB[2], sA, 80);
          if (back.distance > 6) continue;
          const along = Math.abs(back.s - sA);
          if (along < 8 || along > 50) continue;
          if (!best || along < best.along) best = { id: ids[j], s: sB, along };
        }
      }
      if (best) {
        const B = tracks.get(best.id)!;
        const cx = crossoverCurve(A, sA, B, best.s);
        used.add(keyA);
        used.add(`${best.id}@${best.s}`);
        const c: Crossover = { a: { track: ids[i], s: sA }, b: { track: best.id, s: best.s }, pts: cx.pts, length: cx.length };
        out.push({ track: ids[i], s: sA, crossover: c, dir: cx.dirA, side: cx.sideA });
        out.push({ track: best.id, s: best.s, crossover: c, dir: cx.dirB, side: cx.sideB });
      }
    }
  }
  for (const id of ids) {
    for (const s of tracks.get(id)!.pointsS) {
      if (!used.has(`${id}@${s}`)) out.push({ track: id, s, crossover: null, dir: 1, side: 1 });
    }
  }
  return out;
}

function crossoverCurve(A: TrackPath, sA: number, B: TrackPath, sB: number) {
  const a = A.sample(sA);
  const pa = [a.pos[0], a.pos[2]];
  const ta = norm2([a.tangent[0], a.tangent[2]]);
  const b = B.sample(sB);
  const pb = [b.pos[0], b.pos[2]];
  const tb = norm2([b.tangent[0], b.tangent[2]]);
  const d = [pb[0] - pa[0], pb[1] - pa[1]];
  const chord = Math.hypot(d[0], d[1]);
  const sgA = Math.sign(d[0] * ta[0] + d[1] * ta[1]) || 1;
  const sgB = Math.sign(d[0] * tb[0] + d[1] * tb[1]) || 1;
  const t0 = [ta[0] * sgA * chord, ta[1] * sgA * chord];
  const t1 = [tb[0] * sgB * chord, tb[1] * sgB * chord];
  const n = Math.max(16, Math.ceil(chord / 0.4));
  const raw: { x: number; z: number; tx: number; tz: number; t: number }[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const h00 = 2 * t * t * t - 3 * t * t + 1, h10 = t * t * t - 2 * t * t + t, h01 = -2 * t * t * t + 3 * t * t, h11 = t * t * t - t * t;
    const x = h00 * pa[0] + h10 * t0[0] + h01 * pb[0] + h11 * t1[0];
    const z = h00 * pa[1] + h10 * t0[1] + h01 * pb[1] + h11 * t1[1];
    const d00 = 6 * t * t - 6 * t, d10 = 3 * t * t - 4 * t + 1, d01 = -6 * t * t + 6 * t, d11 = 3 * t * t - 2 * t;
    const dx = d00 * pa[0] + d10 * t0[0] + d01 * pb[0] + d11 * t1[0];
    const dz = d00 * pa[1] + d10 * t0[1] + d01 * pb[1] + d11 * t1[1];
    const l = Math.hypot(dx, dz) || 1;
    raw.push({ x, z, tx: dx / l, tz: dz / l, t });
  }
  let length = 0;
  for (let i = 1; i < raw.length; i++) length += Math.hypot(raw[i].x - raw[i - 1].x, raw[i].z - raw[i - 1].z);
  // side of B relative to A (left normal of A = (tz, -tx))
  const latA = d[0] * ta[1] - d[1] * ta[0];
  const latB = -d[0] * tb[1] + d[1] * tb[0];
  return { pts: raw, length, dirA: sgA, dirB: -sgB, sideA: Math.sign(latA) || 1, sideB: Math.sign(latB) || 1 };
}

function norm2(v: number[]): number[] {
  const l = Math.hypot(v[0], v[1]) || 1;
  return [v[0] / l, v[1] / l];
}

// ───────────────────────── geometry helpers ─────────────────────────

export function pointInPolygon(x: number, z: number, poly: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], zi = poly[i][1], xj = poly[j][0], zj = poly[j][1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export function distToPolygon(x: number, z: number, poly: readonly Vec2[]): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    best = Math.min(best, distToSeg(x, z, poly[j][0], poly[j][1], poly[i][0], poly[i][1]));
  }
  return pointInPolygon(x, z, poly) ? -best : best;
}

export function distToSeg(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz;
  let t = l2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(ax + dx * t - px, az + dz * t - pz);
}

/** Spatial hash of carriageway segments (roads cars drive on) for pole / sign clearance tests. */
export class RoadIndex {
  private cells = new Map<string, number[]>();
  private segs: number[] = []; // ax, az, bx, bz, halfWidth
  private readonly cell = 25;
  constructor(world: WorldData) {
    const drive = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'service', 'living_street', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link']);
    for (const r of world.roads) {
      if (!drive.has(r.kind) || r.tunnel) continue;
      const hw = Math.max(2.5, r.width / 2);
      for (let i = 0; i + 1 < r.points.length; i++) {
        const a = r.points[i], b = r.points[i + 1];
        const k = this.segs.length / 5;
        this.segs.push(a[0], a[2], b[0], b[2], hw);
        const x0 = Math.floor((Math.min(a[0], b[0]) - hw) / this.cell), x1 = Math.floor((Math.max(a[0], b[0]) + hw) / this.cell);
        const z0 = Math.floor((Math.min(a[2], b[2]) - hw) / this.cell), z1 = Math.floor((Math.max(a[2], b[2]) + hw) / this.cell);
        for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
          const key = `${cx},${cz}`;
          let l = this.cells.get(key);
          if (!l) this.cells.set(key, (l = []));
          l.push(k);
        }
      }
    }
  }
  /** Distance from (x, z) to the nearest carriageway edge (negative = on the carriageway). */
  clearance(x: number, z: number): number {
    const l = this.cells.get(`${Math.floor(x / this.cell)},${Math.floor(z / this.cell)}`);
    if (!l) return Infinity;
    let best = Infinity;
    const s = this.segs;
    for (const k of l) {
      const d = distToSeg(x, z, s[k * 5], s[k * 5 + 1], s[k * 5 + 2], s[k * 5 + 3]) - s[k * 5 + 4];
      if (d < best) best = d;
    }
    return best;
  }
}

/** Ground height plus platform top where (x, z) lies on a platform. */
export function standHeight(ground: GroundModel, world: WorldData, x: number, z: number): number {
  const g = ground.heightAt(x, z);
  for (const st of world.stations) for (const p of st.platforms) if (pointInPolygon(x, z, p.polygon)) return g + p.height;
  return g;
}

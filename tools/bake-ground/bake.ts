/**
 * Offline bake of the ground surface partition (see src/render/world/ground/format.ts for the format and why).
 *
 *   node tools/bake-ground/bake.ts            → public/data/ground.json + public/data/ground.bin
 *
 * Steps: (1) classify 20 m blocks (fine / medium / far) by distance to the tracks and to water; (2) build input
 * polygons from the centrelines (carriageways per road with round joins and kerb fillets at junctions, pavement
 * ribbons whose width reaches the building line, tram reservation, plazas, paths, parks, parking, water);
 * (3) per 400 m chunk resolve a planar partition by priority with polygon-clipping, derive kerb tops, gutters and
 * kerb faces from the boundary of the raised region, cut road markings into the carriageway; (4) clip every piece
 * into the lattice triangles of its block (two LODs) and write vertices with pattern coordinates.
 */
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { SURFACE, SURFACE_HEADER_BYTES, SURFACE_MAGIC } from '../../src/world/surface.ts';
import { ShapeUtils, Vector2 } from 'three';
import type { RoadData, WorldData } from '../../src/world/schema.ts';
import {
  BLOCK, BLOCK_KIND, CHUNK, CLS, FACE_BYTES, FACE_KIND, FLAG, HW_SCALE, KD_SCALE, LODS, VERTEX_BYTES, XZ_SCALE,
  blockInLod, cellSize, type ChunkMeta, type GroundBakeMeta, type LodName,
} from '../../src/render/world/ground/format.ts';
import {
  bboxHit, bboxOf, bufferLine, joinAt, simplifyRing, offsetRing, circle, clipConvex, clipFailures, clipSegRect, cumLengths, densify, distToSeg2, intersect, pointAt,
  pointInPoly, pointInRing, project, rect, ringArea, segQuad, segX, snap, subtract, union, unionAll,
  type BBox, type MPoly, type P2, type Ring,
} from './geom.ts';

const t0 = performance.now();
const ONLY = process.env.CHUNK;
const WI = process.argv.indexOf('--worker');
const WORKER = WI >= 0 ? { k: Number(process.argv[WI + 1]), n: Number(process.argv[WI + 2]) } : null;
const NW = Number(process.env.WORKERS ?? 7);
const partFile = (k: number) => `public/data/ground-tmp-${k}`;
const children: Promise<number>[] = [];
if (!WORKER && !ONLY) {
  for (let k = 0; k < NW; k++) {
    children.push(new Promise((resolve) => {
      const c = spawn(process.execPath, [process.argv[1], '--worker', String(k), String(NW)], { stdio: ['ignore', 'inherit', 'inherit'] });
      c.on('exit', (code) => resolve(code ?? 1));
    }));
  }
}
const lap = (s: string) => console.log(`[${((performance.now() - t0) / 1000).toFixed(1)} s] ${s}`);
const world = JSON.parse(readFileSync('public/data/world.json', 'utf8')) as WorldData;
const T = world.terrain;
const tbuf = readFileSync(`public/data/${T.file}`);
const terrain = new Float32Array(tbuf.buffer, tbuf.byteOffset, T.cols * T.rows);
const terrainAt = (x: number, z: number) => {
  let fx = (x - T.originX) / T.cellSize, fz = (z - T.originZ) / T.cellSize;
  fx = Math.max(0, Math.min(T.cols - 1.0001, fx));
  fz = Math.max(0, Math.min(T.rows - 1.0001, fz));
  const i = fx | 0, j = fz | 0, a = fx - i, b = fz - j, k = j * T.cols + i;
  return terrain[k] * (1 - a) * (1 - b) + terrain[k + 1] * a * (1 - b) + terrain[k + T.cols] * (1 - a) * b + terrain[k + T.cols + 1] * a * b;
};
const hash8 = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) & 255;
};

// ───────────────────────── tracks ─────────────────────────
const TRACK_OWN = 1.55; // a little inside DIM.trackOwnHalfWidth (1.6): the track bed covers the seam
const RES = 2.4; // tram reservation half width beyond the centreline
const RES_EXT = 8;
const tracks = world.tracks.map((t) => {
  const pts = t.points.map((p): P2 => [p[0], p[2]]);
  return { id: t.id, pts, cum: cumLengths(pts), data: t };
});
// segment hash for distance-to-track queries
const TH = 20;
const trackHash = new Map<string, [number, number][]>();
for (let k = 0; k < tracks.length; k++) {
  const p = tracks[k].pts;
  for (let i = 0; i + 1 < p.length; i++) {
    const cx = Math.floor((p[i][0] + p[i + 1][0]) / 2 / TH), cz = Math.floor((p[i][1] + p[i + 1][1]) / 2 / TH);
    const key = `${cx},${cz}`;
    (trackHash.get(key) ?? trackHash.set(key, []).get(key)!).push([k, i]);
  }
}
function trackDist(x: number, z: number, maxR = 400): number {
  const cx = Math.floor(x / TH), cz = Math.floor(z / TH);
  let best = Infinity;
  const R = Math.ceil(maxR / TH);
  for (let r = 0; r <= R; r++) {
    for (let j = cz - r; j <= cz + r; j++)
      for (let i = cx - r; i <= cx + r; i++) {
        if (r > 0 && i > cx - r && i < cx + r && j > cz - r && j < cz + r) continue;
        const l = trackHash.get(`${i},${j}`);
        if (!l) continue;
        for (const [k, s] of l) {
          const p = tracks[k].pts;
          const d = distToSeg2(x, z, p[s], p[s + 1]);
          if (d < best) best = d;
        }
      }
    if (best <= (r * TH) ** 2) break;
  }
  return Math.sqrt(best);
}
function trackNearest(x: number, z: number): { k: number; s: number; d: number; tx: number; tz: number } {
  let best = { k: 0, s: 0, d: Infinity, tx: 0, tz: -1 };
  for (let k = 0; k < tracks.length; k++) {
    const pr = project(tracks[k].pts, tracks[k].cum, x, z);
    const d = Math.sqrt(pr.d2);
    if (d < best.d) {
      const pa = pointAt(tracks[k].pts, tracks[k].cum, pr.u);
      best = { k, s: pr.u, d, tx: pa.tx, tz: pa.tz };
    }
  }
  return best;
}

// ───────────────────────── water ─────────────────────────
const waterAreas = world.areas.filter((a) => a.kind === 'water');
const waterPolys: MPoly[] = waterAreas.map((a) => [[a.polygon.map((p): P2 => [snap(p[0]), snap(p[1])]), ...(a.holes ?? []).map((h) => h.map((p): P2 => [snap(p[0]), snap(p[1])]))]]);
const waterBoxes = waterPolys.map((m) => bboxOf(m));
const waterLevels = waterAreas.map((a, idx) => {
  const b = waterBoxes[idx];
  const v: number[] = [];
  for (let x = b.minX + 5; x < b.maxX; x += 10) for (let z = b.minZ + 5; z < b.maxZ; z += 10) if (pointInPoly(x, z, waterPolys[idx][0])) v.push(terrainAt(x, z));
  const edge = a.polygon.map((p) => terrainAt(p[0], p[1]));
  v.sort((p, q) => p - q);
  const lvl = v.length >= 6 ? v[Math.floor(v.length * 0.25)] - 0.15 : Math.min(...edge) - 0.35;
  return { id: a.id, level: Math.round(lvl * 100) / 100 };
});

// ───────────────────────── blocks ─────────────────────────
const BX0 = T.originX, BZ0 = T.originZ;
const BCOLS = Math.round(((T.cols - 1) * T.cellSize) / BLOCK);
const BROWS = Math.round(((T.rows - 1) * T.cellSize) / BLOCK);
const blocks = new Uint8Array(BCOLS * BROWS);
const bb = world.meta.bbox;
{
  for (let j = 0; j < BROWS; j++)
    for (let i = 0; i < BCOLS; i++) {
      const x = BX0 + (i + 0.5) * BLOCK, z = BZ0 + (j + 0.5) * BLOCK;
      if (x < bb.minX + 10 || x > bb.maxX - 10 || z < bb.minZ + 10 || z > bb.maxZ - 10) continue;
      const d = trackDist(x, z, 360) - 14.2;
      let kind: number = d < 40 ? BLOCK_KIND.near : d < 150 ? BLOCK_KIND.fine : d < 330 ? BLOCK_KIND.medium : BLOCK_KIND.far;
      if (kind === BLOCK_KIND.medium || kind === BLOCK_KIND.far) {
        let wet = false;
        for (let w = 0; w < waterPolys.length && !wet; w++) {
          const wb = waterBoxes[w];
          if (x < wb.minX - 40 || x > wb.maxX + 40 || z < wb.minZ - 40 || z > wb.maxZ + 40) continue;
          if (Math.abs(ringArea(waterPolys[w][0][0])) < 2000) continue;
          // within ~35 m of the water polygon
          for (const [ox, oz] of [[0, 0], [30, 0], [-30, 0], [0, 30], [0, -30], [22, 22], [-22, 22], [22, -22], [-22, -22]])
            if (pointInRing(x + ox, z + oz, waterPolys[w][0][0])) {
              wet = true;
              break;
            }
        }
        if (wet) kind = BLOCK_KIND.mediumWater;
      }
      blocks[j * BCOLS + i] = kind;
    }
}
const blockKind = (i: number, j: number) => (i < 0 || j < 0 || i >= BCOLS || j >= BROWS ? 0 : blocks[j * BCOLS + i]);
{
  const c = [0, 0, 0, 0, 0];
  for (const k of blocks) c[k]++;
  lap(`blocks ${BCOLS}×${BROWS}: far ${c[0]}, medium ${c[1]}, fine ${c[2]}, wet ${c[3]}, near ${c[4]}`);
}

// ───────────────────────── roads ─────────────────────────
const CARRIAGE = /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|service|road|busway)(_link)?$/;
const PED = /^(pedestrian|living_street)$/;
const PATHK = /^(footway|path|cycleway|steps|track|bridleway)$/;
const RANK: Record<string, number> = { motorway: 10, trunk: 9, primary: 8, secondary: 7, tertiary: 6, unclassified: 5, residential: 4, road: 4, busway: 4, living_street: 3, service: 2 };
interface Road {
  i: number;
  d: RoadData;
  pts: P2[];
  cum: number[];
  hw: number;
  rank: number;
  carriage: boolean;
  variant: number;
}
const roads: Road[] = [];
for (const d of world.roads) {
  if (d.tunnel || d.bridge || d.points.length < 2) continue;
  const raw = d.points.map((p): P2 => [snap(p[0]), snap(p[2])]);
  const pts: P2[] = [raw[0]];
  for (let i = 1; i < raw.length; i++) if (Math.hypot(raw[i][0] - pts[pts.length - 1][0], raw[i][1] - pts[pts.length - 1][1]) > 0.05) pts.push(raw[i]);
  if (pts.length < 2) continue;
  const base = d.kind.replace(/_link$/, '');
  const carriage = CARRIAGE.test(d.kind);
  roads.push({
    i: roads.length, d, pts, cum: cumLengths(pts), hw: Math.max(0.6, d.width / 2), carriage,
    rank: (RANK[base] ?? 1) - (d.kind.endsWith('_link') ? 0.5 : 0) + Math.min(0.4, d.width / 50), variant: hash8(d.id),
  });
}
const roadById = new Map<string, Road>();
for (const r of roads) roadById.set(r.d.id, r);
// node degree (carriageways + pedestrian streets)
const nkey = (p: P2) => `${Math.round(p[0] * 20)},${Math.round(p[1] * 20)}`;
const nodeArms = new Map<string, { r: Road; i: number; dir: 1 | -1 }[]>();
for (const r of roads) {
  if (!r.carriage && !PED.test(r.d.kind)) continue;
  for (let i = 0; i < r.pts.length; i++) {
    const k = nkey(r.pts[i]);
    const l = nodeArms.get(k) ?? nodeArms.set(k, []).get(k)!;
    if (i > 0) l.push({ r, i, dir: -1 });
    if (i < r.pts.length - 1) l.push({ r, i, dir: 1 });
  }
}
const degree = (p: P2) => nodeArms.get(nkey(p))?.length ?? 0;
lap(`roads ${roads.length} (carriageways ${roads.filter((r) => r.carriage).length})`);

// road segment hash for frames
const RHC = 16;
const roadHash = new Map<string, number[]>(); // packed roadIdx * 4096 + seg
for (const r of roads)
  for (let s = 0; s + 1 < r.pts.length; s++) {
    const a = r.pts[s], b = r.pts[s + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / RHC));
    const seen = new Set<string>();
    for (let k = 0; k <= n; k++) {
      const x = a[0] + ((b[0] - a[0]) * k) / n, z = a[1] + ((b[1] - a[1]) * k) / n;
      const key = `${Math.floor(x / RHC)},${Math.floor(z / RHC)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      (roadHash.get(key) ?? roadHash.set(key, []).get(key)!).push(r.i * 4096 + s);
    }
  }
function nearestRoad(x: number, z: number, allow: Set<number>): Road | null {
  const cx = Math.floor(x / RHC), cz = Math.floor(z / RHC);
  let best = Infinity, br: Road | null = null;
  for (let rr = 0; rr <= 3; rr++) {
    for (let j = cz - rr; j <= cz + rr; j++)
      for (let i = cx - rr; i <= cx + rr; i++) {
        if (rr > 0 && i > cx - rr && i < cx + rr && j > cz - rr && j < cz + rr) continue;
        for (const e of roadHash.get(`${i},${j}`) ?? []) {
          const ri = Math.floor(e / 4096), s = e % 4096;
          if (!allow.has(ri)) continue;
          const r = roads[ri];
          const d = distToSeg2(x, z, r.pts[s], r.pts[s + 1]);
          if (d < best) {
            best = d;
            br = r;
          }
        }
      }
    if (br && best < (rr * RHC) ** 2) break;
  }
  return br;
}

// ───────────────────────── carriageway polygons ─────────────────────────
interface Input { m: MPoly; box: BBox; owner?: Road }
const carriageCross: Input[] = [];
const carriagePar: Input[] = [];
const fillets: Input[] = [];
{
  for (const r of roads) {
    if (!r.carriage) continue;
    const cross: MPoly[] = [], par: MPoly[] = [];
    let prevPar = false;
    for (let s = 0; s + 1 < r.pts.length; s++) {
      const a = r.pts[s], b = r.pts[s + 1];
      const q = segQuad(a, b, r.hw, r.hw);
      if (!q) continue;
      const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
      let isPar = false;
      if (trackDist(mx, mz, 40) < r.hw + RES + 3) {
        const tn = trackNearest(mx, mz);
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const cos = Math.abs(((b[0] - a[0]) * tn.tx + (b[1] - a[1]) * tn.tz) / L);
        isPar = cos > Math.cos((35 * Math.PI) / 180);
      }
      (isPar ? par : cross).push([[q]]);
      // joints
      const joint = (p: P2) => [[circle(p[0], p[1], r.hw, r.hw > 4 ? 10 : 8)]] as MPoly;
      if (s > 0) (isPar || prevPar ? par : cross).push(joinAt(r.pts[s - 1], a, b, r.hw, r.hw > 4 ? 10 : 8));
      if (s === 0 && degree(a) >= 2) (isPar ? par : cross).push(joint(a));
      if (s === r.pts.length - 2 && degree(b) >= 2) (isPar ? par : cross).push(joint(b));
      prevPar = isPar;
    }
    if (cross.length) {
      const m = unionAll(cross);
      carriageCross.push({ m, box: bboxOf(m), owner: r });
    }
    if (par.length) {
      const m = unionAll(par);
      carriagePar.push({ m, box: bboxOf(m), owner: r });
    }
  }
  // kerb fillets at junctions
  for (const [, arms] of nodeArms) {
    if (arms.length < 3) continue;
    const node = arms[0].r.pts[arms[0].i];
    const A = arms
      .filter((a) => a.r.carriage)
      .map((a) => {
        const q = a.r.pts[a.i + a.dir];
        const L = Math.hypot(q[0] - node[0], q[1] - node[1]);
        return { ...a, dx: (q[0] - node[0]) / L, dz: (q[1] - node[1]) / L, ang: Math.atan2(q[1] - node[1], q[0] - node[0]), len: L };
      })
      .sort((p, q) => p.ang - q.ang);
    for (let k = 0; k < A.length; k++) {
      const a = A[k], b = A[(k + 1) % A.length];
      let dAng = b.ang - a.ang;
      if (dAng <= 0) dAng += Math.PI * 2;
      if (dAng < 0.45 || dAng > 2.7) continue;
      // normals of a towards b and of b towards a
      let nax = -a.dz, naz = a.dx;
      if (nax * b.dx + naz * b.dz < 0) { nax = -nax; naz = -naz; }
      let nbx = -b.dz, nbz = b.dx;
      if (nbx * a.dx + nbz * a.dz < 0) { nbx = -nbx; nbz = -nbz; }
      const major = Math.max(a.r.rank, b.r.rank);
      const rad = Math.min(a.r.rank, b.r.rank) <= 2.5 ? 2 : major >= 6 ? 5 : 3.5;
      const lineX = (px: number, pz: number, dx: number, dz: number, qx: number, qz: number, ex: number, ez: number) => {
        const den = dx * ez - dz * ex;
        if (Math.abs(den) < 1e-6) return null;
        const t = ((qx - px) * ez - (qz - pz) * ex) / den;
        return [px + dx * t, pz + dz * t, t] as const;
      };
      const P = lineX(node[0] + nax * a.r.hw, node[1] + naz * a.r.hw, a.dx, a.dz, node[0] + nbx * b.r.hw, node[1] + nbz * b.r.hw, b.dx, b.dz);
      const O = lineX(node[0] + nax * (a.r.hw + rad), node[1] + naz * (a.r.hw + rad), a.dx, a.dz, node[0] + nbx * (b.r.hw + rad), node[1] + nbz * (b.r.hw + rad), b.dx, b.dz);
      if (!P || !O) continue;
      const ox = O[0], oz = O[1];
      const TA: P2 = [ox - nax * rad, oz - naz * rad];
      const TB: P2 = [ox - nbx * rad, oz - nbz * rad];
      const ta = (TA[0] - node[0]) * a.dx + (TA[1] - node[1]) * a.dz;
      const tb = (TB[0] - node[0]) * b.dx + (TB[1] - node[1]) * b.dz;
      if (ta < 0 || tb < 0 || ta > a.len + 15 || tb > b.len + 15) continue;
      const a0 = Math.atan2(TA[1] - oz, TA[0] - ox);
      let a1 = Math.atan2(TB[1] - oz, TB[0] - ox);
      let da = a1 - a0;
      while (da > Math.PI) da -= 2 * Math.PI;
      while (da < -Math.PI) da += 2 * Math.PI;
      a1 = a0 + da;
      const ring: Ring = [[P[0], P[1]], TA];
      const n = 6;
      for (let s = 1; s < n; s++) {
        const t = a0 + (da * s) / n;
        ring.push([ox + Math.cos(t) * rad, oz + Math.sin(t) * rad]);
      }
      ring.push(TB);
      if (Math.abs(ringArea(ring)) < 0.05) continue;
      const m: MPoly = [[ring]];
      fillets.push({ m, box: bboxOf(m), owner: a.r.rank >= b.r.rank ? a.r : b.r });
    }
  }
  carriageCross.sort((p, q) => q.owner!.rank - p.owner!.rank);
  carriagePar.sort((p, q) => q.owner!.rank - p.owner!.rank);
  lap(`carriageway polygons: crossing ${carriageCross.length}, parallel ${carriagePar.length}, fillets ${fillets.length}`);
}

// ───────────────────────── pavement ribbons (width reaching the building line) ─────────────────────────
const ribbons: Input[] = [];
{
  const BH = 10;
  const bedges = new Map<string, [P2, P2][]>();
  for (const b of world.buildings) {
    for (const ring of [b.footprint, ...(b.holes ?? [])]) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i] as P2, c = ring[(i + 1) % ring.length] as P2;
        const n = Math.max(1, Math.ceil(Math.hypot(c[0] - a[0], c[1] - a[1]) / BH));
        const seen = new Set<string>();
        for (let k = 0; k <= n; k++) {
          const key = `${Math.floor((a[0] + ((c[0] - a[0]) * k) / n) / BH)},${Math.floor((a[1] + ((c[1] - a[1]) * k) / n) / BH)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          (bedges.get(key) ?? bedges.set(key, []).get(key)!).push([a, c]);
        }
      }
    }
  }
  const ray = (ox: number, oz: number, dx: number, dz: number, maxT: number): number => {
    let best = Infinity;
    const steps = Math.ceil(maxT / (BH / 2));
    const seen = new Set<string>();
    for (let k = 0; k <= steps; k++) {
      const x = ox + (dx * maxT * k) / steps, z = oz + (dz * maxT * k) / steps;
      for (const [ddx, ddz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const key = `${Math.floor(x / BH) + ddx},${Math.floor(z / BH) + ddz}`;
        if (seen.has(key)) continue;
        seen.add(key);
        for (const [a, c] of bedges.get(key) ?? []) {
          const h = segX([ox, oz], [ox + dx * maxT, oz + dz * maxT], a, c);
          if (h && h.t * maxT < best) best = h.t * maxT;
        }
      }
    }
    return best;
  };
  for (const r of roads) {
    if (!r.carriage || /^(motorway|trunk|service)/.test(r.d.kind) || r.d.kind.endsWith('_link')) continue;
    const pts = densify(r.pts, 5);
    const def = r.rank >= 6 ? 3.0 : 2.2;
    for (const side of [1, -1]) {
      const P: number[] = [];
      const N: P2[] = [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const nx = (-(b[1] - a[1]) / L) * side, nz = ((b[0] - a[0]) / L) * side;
        N.push([nx, nz]);
        const t = ray(pts[i][0] + nx * r.hw, pts[i][1] + nz * r.hw, nx, nz, 14);
        P.push(t < 13.5 ? Math.max(1.4, t + 0.4) : def);
      }
      // median of 5 then limit
      const W = P.map((_, i) => {
        const w = P.slice(Math.max(0, i - 2), i + 3).sort((p, q) => p - q);
        return w[w.length >> 1];
      });
      const parts: MPoly[] = [];
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], b = pts[i + 1];
        const dx = b[0] - a[0], dz = b[1] - a[1];
        const L = Math.hypot(dx, dz);
        if (L < 1e-3) continue;
        const nx = (-dz / L) * side, nz = (dx / L) * side;
        const in0 = r.hw * 0.5;
        const ring: Ring = [
          [a[0] + nx * in0, a[1] + nz * in0],
          [b[0] + nx * in0, b[1] + nz * in0],
          [b[0] + nx * (r.hw + W[i + 1]), b[1] + nz * (r.hw + W[i + 1])],
          [a[0] + nx * (r.hw + W[i]), a[1] + nz * (r.hw + W[i])],
        ];
        if (ringArea(ring) * side * 1 !== 0) parts.push([[ring]]);
        if (i > 0) {
          const o = r.hw + W[i];
          const pn = N[i - 1];
          const fan: Ring = [[a[0], a[1]], [a[0] + pn[0] * o, a[1] + pn[1] * o], [a[0] + nx * o, a[1] + nz * o]];
          if (Math.abs(ringArea(fan)) > 1e-3) parts.push([[fan]]);
        }
      }
      const m = unionAll(parts);
      if (m.length) ribbons.push({ m, box: bboxOf(m), owner: r });
    }
  }
  lap(`pavement ribbons ${ribbons.length}`);
}

// ───────────────────────── paths, pedestrian streets, areas ─────────────────────────
function pathClass(r: RoadData): number {
  const s = r.surface ?? '';
  if (r.kind === 'steps') return CLS.steps;
  if (/^(fine_gravel|gravel|compacted|pebblestone)$/.test(s)) return CLS.gravel;
  if (/^(ground|dirt|earth|grass|mud|sand)$/.test(s)) return CLS.dirt;
  if (/^(sett|unhewn_cobblestone|cobblestone|stone)$/.test(s)) return CLS.setts;
  if (/^(paving_stones|concrete:plates|bricks)$/.test(s)) return CLS.pavers;
  if (/^(concrete|metal|wood)$/.test(s)) return CLS.slabs;
  if (r.kind === 'cycleway') return CLS.cycle;
  if (s === 'asphalt') return CLS.footAsphalt;
  if (r.kind === 'track') return CLS.gravel;
  return CLS.pavers;
}
function pedClass(r: RoadData): number {
  const s = r.surface ?? '';
  if (/^(sett|unhewn_cobblestone|cobblestone|stone)$/.test(s)) return CLS.setts;
  if (/^(paving_stones|concrete:plates|bricks)$/.test(s)) return CLS.pavers;
  if (s === 'asphalt') return CLS.footAsphalt;
  return CLS.slabs;
}
function carriageClass(r: RoadData): number {
  const s = r.surface ?? '';
  if (/^(sett|unhewn_cobblestone|cobblestone|stone)$/.test(s)) return CLS.roadSetts;
  if (/^(paving_stones|bricks)$/.test(s)) return CLS.roadPavers;
  if (/^concrete/.test(s)) return CLS.roadConcrete;
  return CLS.asphalt;
}
interface Group { cls: number; raised: boolean; m: MPoly; box: BBox; members: Set<number> }
function groupBuffers(list: Road[], clsOf: (r: RoadData) => number): Map<number, { parts: { m: MPoly; box: BBox; r: Road }[] }> {
  const g = new Map<number, { parts: { m: MPoly; box: BBox; r: Road }[] }>();
  for (const r of list) {
    const c = clsOf(r.d);
    const m = bufferLine(r.pts, r.hw, [true, true], 6);
    (g.get(c) ?? g.set(c, { parts: [] }).get(c)!).parts.push({ m, box: bboxOf(m), r });
  }
  return g;
}
const pedGroups = groupBuffers(roads.filter((r) => PED.test(r.d.kind)), pedClass);
const pathGroups = groupBuffers(roads.filter((r) => PATHK.test(r.d.kind)), pathClass);
const cycleRoads = roads.filter((r) => r.d.kind === 'cycleway');
lap('path buffers');

const toM = (poly: [number, number][], holes?: [number, number][][]): MPoly => [[poly.map((p): P2 => [snap(p[0]), snap(p[1])]), ...(holes ?? []).map((h) => h.map((p): P2 => [snap(p[0]), snap(p[1])]))]];
const guill = world.stations.find((s) => /Guillemins/.test(s.name));
const guillPos = guill ? guill.platforms[0].polygon[0] : [0, 0];
interface AreaIn { m: MPoly; box: BBox; cls: number; angle: number; id: string }
const plazas: AreaIn[] = [];
const parkings: AreaIn[] = [];
const greens: AreaIn[] = [];
function domAngle(r: [number, number][]): number {
  let best = 0, ang = 0;
  for (let i = 0; i < r.length; i++) {
    const a = r[i], b = r[(i + 1) % r.length];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L > best) {
      best = L;
      ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    }
  }
  return ang;
}
for (const a of world.areas) {
  const m = toM(a.polygon, a.holes);
  const box = bboxOf(m);
  const angle = domAngle(a.polygon);
  switch (a.kind) {
    case 'plaza': {
      const nm = a.name ?? '';
      const c = a.polygon[0];
      const nearG = Math.hypot(c[0] - guillPos[0], c[1] - guillPos[1]) < 450;
      const cls = /Saint-Lambert|Opéra|République|Notger|Marché/.test(nm) ? CLS.slabs : nearG || /Esplanade|Guillemins/.test(nm) ? CLS.setts : CLS.setts;
      plazas.push({ m, box, cls, angle, id: a.id });
      break;
    }
    case 'parking':
      parkings.push({ m, box, cls: CLS.parking, angle, id: a.id });
      break;
    case 'park': case 'grass': case 'garden': case 'cemetery':
      greens.push({ m, box, cls: CLS.lawn, angle, id: a.id });
      break;
    case 'pitch':
      greens.push({ m, box, cls: CLS.pitch, angle, id: a.id });
      break;
    case 'forest':
      greens.push({ m, box, cls: CLS.forest, angle, id: a.id });
      break;
    case 'construction':
      greens.push({ m, box, cls: CLS.dirt, angle, id: a.id });
      break;
    case 'railway':
      greens.push({ m, box, cls: CLS.ballast, angle, id: a.id });
      break;
  }
}

// reservation pieces per track surface range
interface ResIn { m: MPoly; box: BBox; cls: number; k: number }
const resIn: ResIn[] = [];
const resExt: ResIn[] = [];
const trackBase: MPoly[] = [];
const noRibbon: MPoly[] = [];
{
  const surfCls = (s: string) => (s === 'grass' ? CLS.resGrass : s === 'paved' ? CLS.resSetts : s === 'asphalt' ? CLS.asphalt : CLS.resConcrete);
  for (let k = 0; k < tracks.length; k++) {
    const tr = tracks[k];
    for (const sr of tr.data.surfaces) {
      const sub: P2[] = [];
      for (let s = sr.s0; s < sr.s1; s += 2) {
        const p = pointAt(tr.pts, tr.cum, s);
        sub.push([p.x, p.z]);
      }
      const pe = pointAt(tr.pts, tr.cum, sr.s1);
      sub.push([pe.x, pe.z]);
      if (sub.length < 2) continue;
      const m = bufferLine(sub, RES, [true, true], 10);
      resIn.push({ m, box: bboxOf(m), cls: surfCls(sr.kind), k });
      const me = bufferLine(sub, RES_EXT, [true, true], 10);
      resExt.push({ m: me, box: bboxOf(me), cls: sr.kind === 'grass' ? CLS.resGrass : CLS.pavers, k });
    }
    // chunked polylines for strips (keep inputs small)
    for (let s = 0; s < tr.cum[tr.cum.length - 1]; s += 100) {
      const sub: P2[] = [];
      for (let q = s; q <= Math.min(tr.cum[tr.cum.length - 1], s + 102); q += 2) {
        const p = pointAt(tr.pts, tr.cum, q);
        sub.push([p.x, p.z]);
      }
      if (sub.length < 2) continue;
      trackBase.push(bufferLine(sub, TRACK_OWN, [true, true], 10));
      noRibbon.push(bufferLine(sub, 6.5, [true, true], 10));
    }
  }
  lap(`reservation ${resIn.length}`);
}
const trackBaseIn = trackBase.map((m) => ({ m, box: bboxOf(m) }));
const noRibbonIn = noRibbon.map((m) => ({ m, box: bboxOf(m) }));

// ───────────────────────── markings ─────────────────────────
const paint: { ring: Ring; box: BBox; major: boolean }[] = [];
let paintMajor = true;
const zebraAt: { r: Road; u: number }[] = [];
function band(r: Road, u0: number, u1: number, v0: number, v1: number, step = 2): Ring | null {
  if (u1 - u0 < 0.05) return null;
  const n = Math.max(1, Math.ceil((u1 - u0) / step));
  const lo: P2[] = [], hi: P2[] = [];
  for (let k = 0; k <= n; k++) {
    const u = u0 + ((u1 - u0) * k) / n;
    const p = pointAt(r.pts, r.cum, u);
    const nx = -p.tz, nz = p.tx; // +v side
    lo.push([p.x + nx * v0, p.z + nz * v0]);
    hi.push([p.x + nx * v1, p.z + nz * v1]);
  }
  return [...lo, ...hi.reverse()];
}
/** Polygon given in road-frame (u, v) coordinates. */
function framePoly(r: Road, uv: [number, number][]): Ring {
  return uv.map(([u, v]) => {
    const p = pointAt(r.pts, r.cum, u);
    return [p.x - p.tz * v, p.z + p.tx * v] as P2;
  });
}
const addPaint = (ring: Ring | null) => {
  if (!ring || ring.length < 3) return;
  const s = ring.map((p): P2 => [snap(p[0]), snap(p[1])]);
  paint.push({ ring: s, box: bboxOf([s]), major: paintMajor });
};
const signals = world.furniture.filter((f) => f.kind === 'trafficSignal').map((f): P2 => [f.pos[0], f.pos[2]]);
const nearSignal = (p: P2, r = 22) => signals.some((s) => Math.hypot(s[0] - p[0], s[1] - p[1]) < r);
const roadLen = (r: Road) => r.cum[r.cum.length - 1];

// zebras: footway / cycleway segments crossing carriageway centrelines
{
  const carriages = roads.filter((r) => r.carriage && !/^(motorway|trunk)/.test(r.d.kind));
  const ch = new Map<string, number[]>();
  for (const r of carriages) for (let s = 0; s + 1 < r.pts.length; s++) {
    const key = `${Math.floor(r.pts[s][0] / 30)},${Math.floor(r.pts[s][1] / 30)}`;
    (ch.get(key) ?? ch.set(key, []).get(key)!).push(r.i * 4096 + s);
  }
  const cands: { r: Road; u: number; cycle: boolean; w: number }[] = [];
  const crossAt = (a: P2, b: P2, cycle: boolean, w: number, minCos = 0.6) => {
    const seen = new Set<number>();
    for (let gx = Math.floor(Math.min(a[0], b[0]) / 30) - 1; gx <= Math.floor(Math.max(a[0], b[0]) / 30) + 1; gx++)
      for (let gz = Math.floor(Math.min(a[1], b[1]) / 30) - 1; gz <= Math.floor(Math.max(a[1], b[1]) / 30) + 1; gz++)
        for (const e of ch.get(`${gx},${gz}`) ?? []) {
          if (seen.has(e)) continue;
          seen.add(e);
          const r = roads[Math.floor(e / 4096)], s = e % 4096;
          const c = r.pts[s], d = r.pts[s + 1];
          const h = segX(a, b, c, d);
          if (!h) continue;
          const L1 = Math.hypot(b[0] - a[0], b[1] - a[1]), L2 = Math.hypot(d[0] - c[0], d[1] - c[1]);
          const sin = Math.abs(((b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0])) / (L1 * L2));
          if (sin < minCos) continue;
          const u = r.cum[s] + h.u * L2;
          if (u < 2 || u > roadLen(r) - 2) continue;
          if (r.d.surface && /sett|cobble/.test(r.d.surface) && !nearSignal([c[0], c[1]], 30)) continue;
          cands.push({ r, u, cycle, w });
        }
  };
  for (const p of roads) {
    if (!/^(footway|path|cycleway)$/.test(p.d.kind)) continue;
    for (let s = 0; s + 1 < p.pts.length; s++) crossAt(p.pts[s], p.pts[s + 1], p.d.kind === 'cycleway', p.d.kind === 'cycleway' ? 2 : 4);
  }
  // pedestrian / cycle crossings of the tracks continue over the carriageways beside them
  for (const c of world.crossings) {
    if (c.kind === 'road') continue;
    const tr = tracks.find((t) => t.id === c.trackId);
    if (!tr) continue;
    const p = pointAt(tr.pts, tr.cum, c.s);
    const nx = -p.tz, nz = p.tx;
    crossAt([p.x - nx * 22, p.z - nz * 22], [p.x + nx * 22, p.z + nz * 22], c.kind === 'cycle', c.kind === 'cycle' ? 2 : Math.max(3, Math.min(5, c.width)), 0.7);
  }
  for (const c of cands) {
    if (zebraAt.some((z) => z.r === c.r && Math.abs(z.u - c.u) < 6)) continue;
    zebraAt.push({ r: c.r, u: c.u });
    const r = c.r;
    const W = c.w;
    const v0 = -r.hw + 0.45, v1 = r.hw - 0.45;
    if (c.cycle) {
      for (const uc of [c.u - W / 2, c.u + W / 2 - 0.5])
        for (let v = v0; v + 0.5 <= v1; v += 1.0) addPaint(framePoly(r, [[uc, v], [uc + 0.5, v], [uc + 0.5, v + 0.5], [uc, v + 0.5]]));
    } else {
      const span = v1 - v0;
      const nBars = Math.max(1, Math.floor((span + 0.5) / 1.0));
      const start = v0 + (span - (nBars * 1.0 - 0.5)) / 2;
      for (let k = 0; k < nBars; k++) {
        const v = start + k * 1.0;
        addPaint(framePoly(r, [[c.u - W / 2, v], [c.u + W / 2, v], [c.u + W / 2, v + 0.5], [c.u - W / 2, v + 0.5]]));
      }
    }
  }
  lap(`zebras ${zebraAt.length}`);
}

// lane lines, stop lines, arrows
/** Arrow polygon from a centre path (along, across), shaft half width w, triangular head of length hl / half width hh. */
function arrowFromPath(path: [number, number][], w: number, hl: number, hh: number): [number, number][] {
  const n = path.length;
  const dirs = path.slice(1).map((p, i) => {
    const dx = p[0] - path[i][0], dy = p[1] - path[i][1];
    const L = Math.hypot(dx, dy);
    return [dx / L, dy / L];
  });
  const left: [number, number][] = [], right: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const d0 = dirs[Math.max(0, i - 1)], d1 = dirs[Math.min(dirs.length - 1, i)];
    let mx = d0[0] + d1[0], my = d0[1] + d1[1];
    const ml = Math.hypot(mx, my);
    mx /= ml; my /= ml;
    const nx = -my, ny = mx; // left normal of the averaged direction
    const k = 1 / Math.max(0.5, nx * -d1[1] + ny * d1[0]);
    left.push([path[i][0] + nx * w * k, path[i][1] + ny * w * k]);
    right.push([path[i][0] - nx * w * k, path[i][1] - ny * w * k]);
  }
  const e = path[n - 1], d = dirs[dirs.length - 1];
  const nx = -d[1], ny = d[0];
  const tip: [number, number] = [e[0] + d[0] * hl, e[1] + d[1] * hl];
  return [...right, [e[0] - nx * hh, e[1] - ny * hh], tip, [e[0] + nx * hh, e[1] + ny * hh], ...left.reverse()];
}
const arrowShape = (kind: 'S' | 'L' | 'R'): [number, number][] => {
  // (along, across) metres, pointing +along, ~5 m long (Belgian urban arrows), across + = driver's right
  if (kind === 'S') return arrowFromPath([[0, 0], [3.6, 0]], 0.09, 1.4, 0.32);
  const s = kind === 'L' ? -1 : 1;
  return arrowFromPath([[0, 0], [2.6, 0], [3.1, 0.12 * s], [3.45, 0.42 * s]], 0.09, 0.9, 0.3);
};
{
  let nStop = 0, nArrow = 0, nLane = 0;
  const junction = (p: P2) => degree(p) >= 3;
  for (const r of roads) {
    if (!r.carriage || r.d.kind === 'service') continue;
    const setts = carriageClass(r.d) !== CLS.asphalt;
    const L = roadLen(r);
    // approaches at both ends (and junctions at interior vertices)
    interface Appr { uNode: number; dirIn: 1 | -1; signal: boolean; d0: number }
    const apprs: Appr[] = [];
    for (let i = 0; i < r.pts.length; i++) {
      const p = r.pts[i];
      if (!junction(p)) continue;
      const arms = nodeArms.get(nkey(p))!;
      const others = arms.filter((a) => a.r !== r);
      if (!others.length) continue;
      // stop distance from the node: clear the other carriageways
      let d0 = 3;
      for (const sideDir of [-1, 1] as const) {
        if ((sideDir === -1 && i === 0) || (sideDir === 1 && i === r.pts.length - 1)) continue;
        const q = r.pts[i + sideDir];
        const Lq = Math.hypot(q[0] - p[0], q[1] - p[1]);
        const dx = (q[0] - p[0]) / Lq, dz = (q[1] - p[1]) / Lq;
        let dd = 3;
        for (const o of others) {
          const oq = o.r.pts[o.i + o.dir];
          const Lo = Math.hypot(oq[0] - p[0], oq[1] - p[1]);
          const sin = Math.abs((dx * (oq[1] - p[1]) - dz * (oq[0] - p[0])) / Lo);
          const cos = (dx * (oq[0] - p[0]) + dz * (oq[1] - p[1])) / Lo;
          if (sin < 0.35) continue;
          dd = Math.max(dd, o.r.hw / sin + Math.max(0, cos) * r.hw / sin + 1.2);
        }
        d0 = Math.min(22, dd);
        // travel towards the node: from the side vertex to i
        const dirIn: 1 | -1 = sideDir === -1 ? 1 : -1; // +1: travel in +u
        if (r.d.oneway && dirIn === -1) continue;
        apprs.push({ uNode: r.cum[i], dirIn, signal: nearSignal(p), d0 });
      }
    }
    // signalised tram crossings: stop lines either side of the tracks
    for (const c of world.crossings) {
      if (c.kind !== 'road' || !c.signalised || !c.roadId) continue;
      if (c.roadId !== r.d.id && !r.d.id.startsWith(`${c.roadId}_`)) continue;
      let ua = Infinity, ub = -Infinity;
      for (let u = 0; u <= L; u += 0.5) {
        const p = pointAt(r.pts, r.cum, u);
        if (trackDist(p.x, p.z, 10) < 3.4) {
          ua = Math.min(ua, u);
          ub = Math.max(ub, u);
        }
      }
      if (ua === Infinity) continue;
      if (ua > 3) apprs.push({ uNode: ua, dirIn: 1, signal: true, d0: 1.5 });
      if (ub < L - 3 && !r.d.oneway) apprs.push({ uNode: ub, dirIn: -1, signal: true, d0: 1.5 });
      if (r.d.oneway && ub < L - 3) {
        // oneway: only the approach in the direction of travel
      }
    }
    const lanesTotal = Math.max(1, r.d.lanes);
    const lanesIn = r.d.oneway ? lanesTotal : Math.max(1, Math.floor(lanesTotal / 2));
    const laneW = (r.d.oneway ? 2 * r.hw : r.hw) / lanesIn;
    const stopUs: { u: number; dirIn: number }[] = [];
    for (const a of apprs) {
      if (!a.signal) continue;
      let d = a.d0;
      // a zebra just before the junction: stop line behind it
      for (const z of zebraAt) {
        if (z.r !== r) continue;
        const dz = (a.uNode - z.u) * a.dirIn; // distance of zebra before the node
        if (dz > -1 && dz < d + 8) d = Math.max(d, dz + 2 + 1.0);
      }
      const uStop = a.uNode - a.dirIn * d; // line edge nearest the node
      const u0 = Math.min(uStop, uStop - a.dirIn * 0.4), u1 = Math.max(uStop, uStop - a.dirIn * 0.4);
      if (u0 < 0.5 || u1 > L - 0.5) continue;
      const [v0, v1] = r.d.oneway ? [-r.hw + 0.35, r.hw - 0.35] : a.dirIn === 1 ? [0.1, r.hw - 0.35] : [-r.hw + 0.35, -0.1];
      paintMajor = true;
      addPaint(band(r, u0, u1, v0, v1, 1));
      paintMajor = false;
      stopUs.push({ u: uStop, dirIn: a.dirIn });
      nStop++;
      // arrows
      if (lanesIn >= 2 && laneW >= 2.6 && !setts) {
        const node = pointAt(r.pts, r.cum, a.uNode);
        const tx = node.tx * a.dirIn, tz = node.tz * a.dirIn;
        const arms = nodeArms.get(nkey([snap(node.x), snap(node.z)]));
        let hasL = false, hasR = false, hasS = false;
        for (const o of arms ?? []) {
          if (o.r === r) continue;
          const oq = o.r.pts[o.i + o.dir], op = o.r.pts[o.i];
          const Lo = Math.hypot(oq[0] - op[0], oq[1] - op[1]);
          const ox = (oq[0] - op[0]) / Lo, oz = (oq[1] - op[1]) / Lo;
          const cr = tx * oz - tz * ox; // >0: arm on the +v (driver's right) side
          const dt = tx * ox + tz * oz;
          if (dt > 0.7) hasS = true;
          else if (cr > 0.4) hasR = true;
          else if (cr < -0.4) hasL = true;
        }
        if (!arms || arms.length <= 2) hasS = true;
        if (r.d.oneway || true) hasS = hasS || (a.uNode > 0 && a.uNode < L);
        for (let k = 0; k < lanesIn; k++) {
          // lane centre in v, k = 0 is the leftmost lane (driver's view)
          const vLeftEdge = r.d.oneway ? -r.hw * a.dirIn : 0;
          const vc = vLeftEdge + a.dirIn * (k + 0.5) * laneW * (r.d.oneway ? 1 : 1) * (r.d.oneway ? 1 : 1);
          const kind: 'S' | 'L' | 'R' = k === 0 && hasL ? 'L' : k === lanesIn - 1 && hasR ? 'R' : 'S';
          for (const back of [d + 7, d + 32]) {
            const uTail = a.uNode - a.dirIn * (back + 5);
            if (uTail < 1 || uTail > L - 1 || (a.uNode - a.dirIn * back) < 1 || (a.uNode - a.dirIn * back) > L - 1) continue;
            const shape = arrowShape(kind).map(([al, ac]): [number, number] => [uTail + a.dirIn * al, vc + a.dirIn * ac]);
            paintMajor = false;
            addPaint(framePoly(r, shape));
            nArrow++;
          }
        }
      }
    }
    // lane lines
    if (setts || r.hw * 2 < 5.4) continue;
    const vs: number[] = [];
    if (r.d.oneway && lanesTotal >= 2 && (2 * r.hw) / lanesTotal >= 2.6) for (let k = 1; k < lanesTotal; k++) vs.push(-r.hw + (k * 2 * r.hw) / lanesTotal);
    if (!r.d.oneway && lanesTotal >= 2) vs.push(0);
    if (!vs.length) continue;
    // keep out of junctions
    const blocked: [number, number][] = [];
    for (let i = 0; i < r.pts.length; i++) if (junction(r.pts[i])) blocked.push([r.cum[i] - 9, r.cum[i] + 9]);
    if (degree(r.pts[0]) <= 1) blocked.push([-1, 0.5]);
    for (const z of zebraAt) if (z.r === r) blocked.push([z.u - 3, z.u + 3]);
    const solid: [number, number][] = stopUs.map((s) => (s.dirIn === 1 ? [s.u - 22, s.u] : [s.u, s.u + 22]) as [number, number]);
    const free = (u0: number, u1: number) => !blocked.some(([a, b]) => u1 > a && u0 < b);
    for (const v of vs) {
      const twoWayCentre = !r.d.oneway && v === 0;
      const solidAll = twoWayCentre && lanesTotal >= 4;
      for (let u = 4; u < L - 4; u += 12) {
        // dash 3 m / gap 9 m; solid near stop lines
        const isSolid = solidAll || solid.some(([a, b]) => u + 12 > a && u < b);
        const u0 = u, u1 = Math.min(L - 4, u + (isSolid ? 12 : 3));
        if (!free(u0, u1)) continue;
        paintMajor = false;
        addPaint(band(r, u0, u1, v - 0.06, v + 0.06, 3));
        nLane++;
      }
    }
  }
  lap(`markings: stop lines ${nStop}, arrows ${nArrow}, lane dashes ${nLane}, total polygons ${paint.length}`);
}
// parking bays
for (const p of parkings) {
  const ring = p.m[0][0];
  if (Math.abs(ringArea(ring)) > 30000) continue;
  const sgn = ringArea(ring) > 0 ? 1 : -1;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < 8) continue;
    const dx = (b[0] - a[0]) / L, dz = (b[1] - a[1]) / L;
    const nx = -dz * sgn, nz = dx * sgn; // inward
    for (let s = 1.0; s <= L - 1.0; s += 2.5) {
      const x = a[0] + dx * s, z = a[1] + dz * s;
      paintMajor = false;
      addPaint([[x - dx * 0.05, z - dz * 0.05], [x + dx * 0.05, z + dz * 0.05], [x + dx * 0.05 + nx * 5, z + dz * 0.05 + nz * 5], [x - dx * 0.05 + nx * 5, z - dz * 0.05 + nz * 5]]);
    }
  }
}

// ───────────────────────── per-chunk partition ─────────────────────────
interface Frame { t: 'road' | 'lines' | 'track' | 'angle' | 'world'; r?: Road; set?: Set<number>; k?: number; a?: number }
interface Piece { m: MPoly; cls: number; raised: boolean; variant: number; frame: Frame }
const CCOLS = Math.ceil(BCOLS / (CHUNK / BLOCK));
const CROWS = Math.ceil(BROWS / (CHUNK / BLOCK));
const BPC = CHUNK / BLOCK;
interface ChunkOut {
  meta: ChunkMeta;
  bufs: Record<LodName, { v: Uint8Array; i: Uint32Array; f: Uint8Array }>;
  /** Surface raster of the chunk (RCELL cells, RN x RN), 0 = not covered. */
  raster: Uint8Array;
}
const chunkOuts: ChunkOut[] = [];
const statsAll: Record<string, number> = { pieces: 0, kerbSegments: 0, quaySegments: 0 };
const pick = <X extends { box: BBox }>(list: X[], box: BBox, m = 0) => list.filter((x) => bboxHit(x.box, box, m));

// ───────────────────────── surface raster (public/data/surface.bin, see src/world/surface.ts) ─────────────────────────
const RCELL = 0.5;
const RN = CHUNK / RCELL;
const SURF_TILE = 64;
const SURF_BAND = 150;
function surfaceCode(cls: number, raised: boolean): number {
  let c: number;
  switch (cls) {
    case CLS.asphalt: case CLS.roadSetts: case CLS.roadPavers: case CLS.roadConcrete: case CLS.gutter: case CLS.paint: c = SURFACE.carriageway; break;
    case CLS.pavement: c = SURFACE.pavement; break;
    case CLS.kerbTop: c = raised ? SURFACE.pavement : SURFACE.track; break;
    case CLS.cycle: c = SURFACE.cycle; break;
    case CLS.trackBase: case CLS.resGrass: case CLS.resConcrete: case CLS.resSetts: c = SURFACE.track; break;
    case CLS.lawn: case CLS.forest: case CLS.pitch: c = SURFACE.green; break;
    case CLS.parking: c = SURFACE.parking; break;
    case CLS.bg: case CLS.ballast: c = SURFACE.background; break;
    default: c = SURFACE.pedestrian; // footways, plazas, pedestrian streets, paths, steps, gravel, dirt
  }
  return c | (raised ? 0x80 : 0);
}
/** Even-odd scanline fill of polygons (with holes) into an RN x RN raster at cell centres. */
function fillPoly(r: Uint8Array, rings: Ring[], value: number, cx0: number, cz0: number): void {
  let minZ = Infinity, maxZ = -Infinity;
  for (const ring of rings) for (const p of ring) { if (p[1] < minZ) minZ = p[1]; if (p[1] > maxZ) maxZ = p[1]; }
  const j0 = Math.max(0, Math.ceil((minZ - cz0) / RCELL - 0.5)), j1 = Math.min(RN - 1, Math.floor((maxZ - cz0) / RCELL - 0.5));
  const xs: number[] = [];
  for (let j = j0; j <= j1; j++) {
    const z = cz0 + (j + 0.5) * RCELL;
    xs.length = 0;
    for (const ring of rings) for (let i = 0, n = ring.length; i < n; i++) {
      const a = ring[i], b = ring[(i + 1) % n];
      if ((a[1] > z) !== (b[1] > z)) xs.push(a[0] + ((z - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil((xs[k] - cx0) / RCELL - 0.5)), i1 = Math.min(RN - 1, Math.floor((xs[k + 1] - cx0) / RCELL - 0.5));
      for (let i = i0; i <= i1; i++) r[j * RN + i] = value;
    }
  }
}
function rasterize(pieces: Piece[], waterIdx: number[], cx0: number, cz0: number): Uint8Array {
  const r = new Uint8Array(RN * RN);
  for (const k of waterIdx) for (const poly of waterPolys[k]) fillPoly(r, poly, SURFACE.water, cx0, cz0);
  for (const p of pieces) {
    const v = surfaceCode(p.cls, p.raised);
    for (const poly of p.m) fillPoly(r, poly, v, cx0, cz0);
  }
  return r;
}
function writeSurface(): void {
  const tilesX = Math.ceil((BCOLS * BLOCK) / (SURF_TILE * RCELL)), tilesZ = Math.ceil((BROWS * BLOCK) / (SURF_TILE * RCELL));
  const T = SURF_TILE, TS = T * RCELL;
  const index = new Int32Array(tilesX * tilesZ).fill(-1);
  const tiles: Uint8Array[] = [];
  const byChunk = new Map<string, Uint8Array>();
  for (const c of chunkOuts) byChunk.set(`${c.meta.x0},${c.meta.z0}`, c.raster);
  for (let tj = 0; tj < tilesZ; tj++)
    for (let ti = 0; ti < tilesX; ti++) {
      const x = BX0 + (ti + 0.5) * TS, z = BZ0 + (tj + 0.5) * TS;
      if (trackDist(x, z, SURF_BAND + 30) > SURF_BAND + TS * 0.71) continue;
      const tile = new Uint8Array(T * T);
      let any = false;
      for (let j = 0; j < T; j++)
        for (let i = 0; i < T; i++) {
          const gx = ti * T + i, gz = tj * T + j; // global cell
          const ci = Math.floor((gx * RCELL) / CHUNK), cj = Math.floor((gz * RCELL) / CHUNK);
          const r = byChunk.get(`${BX0 + ci * CHUNK},${BZ0 + cj * CHUNK}`);
          if (!r) continue;
          const v = r[(gz - (cj * CHUNK) / RCELL) * RN + (gx - (ci * CHUNK) / RCELL)];
          if (v) { tile[j * T + i] = v; any = true; }
        }
      if (!any) continue;
      index[tj * tilesX + ti] = tiles.length;
      tiles.push(tile);
    }
  const head = new ArrayBuffer(SURFACE_HEADER_BYTES);
  const dv = new DataView(head);
  dv.setUint32(0, SURFACE_MAGIC, true);
  dv.setUint32(4, 1, true);
  dv.setFloat64(8, BX0, true);
  dv.setFloat64(16, BZ0, true);
  dv.setFloat64(24, RCELL, true);
  dv.setUint32(32, T, true);
  dv.setUint32(36, tilesX, true);
  dv.setUint32(40, tilesZ, true);
  dv.setUint32(44, tiles.length, true);
  const raw = Buffer.concat([Buffer.from(head), Buffer.from(index.buffer), ...tiles.map((t) => Buffer.from(t.buffer))]);
  const gz = gzipSync(raw, { level: 9 });
  writeFileSync('public/data/surface.bin', gz);
  lap(`wrote public/data/surface.bin: ${tiles.length} tiles of ${T}² × ${RCELL} m, ${(raw.length / 1e6).toFixed(1)} MB raw, ${(gz.length / 1e6).toFixed(2)} MB gzip`);
}

let chunkSeq = -1;
for (let cj = 0; cj < CROWS && (WORKER || ONLY); cj++) {
  for (let ci = 0; ci < CCOLS; ci++) {
    let any = false;
    for (let j = cj * BPC; j < (cj + 1) * BPC && !any; j++) for (let i = ci * BPC; i < (ci + 1) * BPC; i++) if (blockKind(i, j) !== 0) { any = true; break; }
    if (!any) continue;
    chunkSeq++;
    if (ONLY && ONLY !== `${ci},${cj}`) continue;
    if (WORKER && chunkSeq % WORKER.n !== WORKER.k) continue;
    const tc = performance.now();
    const tm: Record<string, number> = {};
    let tl = tc;
    const mark = (k: string) => { const n = performance.now(); tm[k] = Math.round(n - tl); tl = n; };
    const cx0 = BX0 + ci * CHUNK, cz0 = BZ0 + cj * CHUNK;
    const M = 4;
    const E: BBox = { minX: cx0 - M, minZ: cz0 - M, maxX: cx0 + CHUNK + M, maxZ: cz0 + CHUNK + M };
    const Em = rect(E.minX, E.minZ, E.maxX, E.maxZ);
    const clipE = (m: MPoly) => intersect(m, Em);
    const pieces: Piece[] = [];
    let acc: MPoly = [];
    const add = (input: MPoly, meta: Omit<Piece, 'm'>) => {
      const c = clipE(input);
      if (!c.length) return;
      const pm = subtract(c, acc);
      acc = union(acc, c);
      if (pm.length) pieces.push({ m: pm, ...meta });
    };
    const world_ = { t: 'world' } as Frame;
    // 0 track base, 1 water (hole)
    const tb = unionAll(pick(trackBaseIn, E).map((x) => x.m));
    add(tb, { cls: CLS.trackBase, raised: false, variant: 0, frame: world_ });
    const water = unionAll(waterPolys.filter((_, k) => bboxHit(waterBoxes[k], E)).map((m) => clipE(m)));
    const waterIdx = waterPolys.map((_, k) => k).filter((k) => bboxHit(waterBoxes[k], E));
    if (water.length) acc = union(acc, water);
    // 2 carriageways crossing the tracks (and fillets)
    for (const c of pick(carriageCross, E)) add(c.m, { cls: carriageClass(c.owner!.d), raised: false, variant: c.owner!.variant, frame: { t: 'road', r: c.owner } });
    for (const c of pick(fillets, E)) add(c.m, { cls: carriageClass(c.owner!.d), raised: false, variant: c.owner!.variant, frame: { t: 'road', r: c.owner } });
    // 3 paved crossings through the reservation, 4 reservation
    {
      const xs: MPoly[] = [];
      for (const c of world.crossings) {
        if (c.kind === 'road') continue;
        const tr = tracks.find((t) => t.id === c.trackId);
        if (!tr) continue;
        const p = pointAt(tr.pts, tr.cum, c.s);
        if (p.x < E.minX - 20 || p.x > E.maxX + 20 || p.z < E.minZ - 20 || p.z > E.maxZ + 20) continue;
        const w = Math.max(2, Math.min(6, c.width)) / 2;
        const nx = -p.tz, nz = p.tx;
        xs.push([[[[p.x - nx * 9 - p.tx * w, p.z - nz * 9 - p.tz * w], [p.x + nx * 9 - p.tx * w, p.z + nz * 9 - p.tz * w], [p.x + nx * 9 + p.tx * w, p.z + nz * 9 + p.tz * w], [p.x - nx * 9 + p.tx * w, p.z - nz * 9 + p.tz * w]]]]);
      }
      if (xs.length) {
        const zone = unionAll(pick(resIn, E).map((r) => r.m));
        add(intersect(unionAll(xs), zone), { cls: CLS.resSetts, raised: false, variant: 0, frame: { t: 'track', k: 0 } });
      }
    }
    for (const r of pick(resIn, E)) add(r.m, { cls: r.cls, raised: false, variant: 0, frame: { t: 'track', k: r.k } });
    // 5 parallel carriageways
    for (const c of pick(carriagePar, E)) add(c.m, { cls: carriageClass(c.owner!.d), raised: false, variant: c.owner!.variant, frame: { t: 'road', r: c.owner } });
    // 6 pedestrian streets
    for (const [cls, g] of pedGroups) {
      const parts = pick(g.parts, E);
      if (!parts.length) continue;
      add(unionAll(parts.map((p) => p.m)), { cls, raised: false, variant: 0, frame: { t: 'lines', set: new Set(parts.map((p) => p.r.i)) } });
    }
    // 7 plazas
    for (const p of pick(plazas, E)) add(p.m, { cls: p.cls, raised: false, variant: hash8(p.id), frame: { t: 'angle', a: p.angle } });
    // 8 raised cycle tracks, 9 pavement ribbons
    {
      const rib = pick(ribbons, E);
      const nr = unionAll(pick(noRibbonIn, E).map((x) => x.m));
      const ribAll = subtract(unionAll(rib.map((r) => r.m)), nr);
      const cyc = cycleRoads.filter((r) => pathGroups.get(CLS.cycle)?.parts.some((p) => p.r === r && bboxHit(p.box, E)));
      if (cyc.length && ribAll.length) {
        const cm = unionAll((pathGroups.get(CLS.cycle)?.parts ?? []).filter((p) => bboxHit(p.box, E)).map((p) => p.m));
        add(intersect(cm, ribAll), { cls: CLS.cycle, raised: true, variant: 0, frame: { t: 'lines', set: new Set(cyc.map((r) => r.i)) } });
      }
      for (const r of rib) add(subtract(r.m, nr), { cls: CLS.pavement, raised: true, variant: r.owner!.variant, frame: { t: 'road', r: r.owner } });
    }
    // 10 flush paths
    for (const [cls, g] of pathGroups) {
      const parts = pick(g.parts, E);
      if (!parts.length) continue;
      add(unionAll(parts.map((p) => p.m)), { cls, raised: false, variant: 0, frame: { t: 'lines', set: new Set(parts.map((p) => p.r.i)) } });
    }
    // 11 parking, 12 green
    for (const p of pick(parkings, E)) add(p.m, { cls: p.cls, raised: false, variant: hash8(p.id), frame: { t: 'angle', a: p.angle } });
    for (const p of pick(greens, E)) add(p.m, { cls: p.cls, raised: false, variant: hash8(p.id), frame: world_ });
    // 13 reservation extension, 14 background
    for (const r of pick(resExt, E)) add(r.m, { cls: r.cls, raised: false, variant: 0, frame: { t: 'track', k: r.k } });
    {
      const bg = subtract(Em, acc);
      if (bg.length) pieces.push({ m: bg, cls: CLS.bg, raised: false, variant: 0, frame: world_ });
    }

    mark('partition');
    const piecesQ: Piece[] = pieces.map((p) => ({ ...p }));
    // kerbs: boundary of the raised region
    const R = unionAll(pieces.filter((p) => p.raised).map((p) => p.m));
    const onE = (p: P2) => Math.abs(p[0] - E.minX) < 1e-3 || Math.abs(p[0] - E.maxX) < 1e-3 || Math.abs(p[1] - E.minZ) < 1e-3 || Math.abs(p[1] - E.maxZ) < 1e-3;
    const kerbSegs: [P2, P2][] = [];
    for (const poly of R) for (const ring of poly) for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      if (onE(a) && onE(b) && (Math.abs(a[0] - b[0]) < 1e-3 || Math.abs(a[1] - b[1]) < 1e-3)) continue;
      kerbSegs.push([a, b]);
    }
    // kerb tops (0.15 m inside the raised region) and gutters (0.32 m of carriageway along a kerb)
    const isNearSeg = (a: P2, b: P2) => blockKind(Math.floor(((a[0] + b[0]) / 2 - BX0) / BLOCK), Math.floor(((a[1] + b[1]) / 2 - BZ0) / BLOCK)) === BLOCK_KIND.near;
    /** Kerb lines: runs of the (simplified) boundary loops of a region, as [ring, keep-flags] (near blocks only). */
    const loopSegs = (m: MPoly, keep: (a: P2, b: P2) => boolean): { ring: Ring; on: boolean[] }[] => {
      const out: { ring: Ring; on: boolean[] }[] = [];
      for (const poly of m) for (const ring0 of poly) {
        const ring = simplifyRing(ring0, 0.02);
        const on = ring.map((a, i) => {
          const b = ring[(i + 1) % ring.length];
          if (onE(a) && onE(b) && (Math.abs(a[0] - b[0]) < 1e-3 || Math.abs(a[1] - b[1]) < 1e-3)) return false;
          return isNearSeg(a, b) && keep(a, b);
        });
        if (on.some((x) => x)) out.push({ ring, on });
      }
      return out;
    };
    const isRoadCls = (c: number) => c === CLS.asphalt || c === CLS.roadConcrete || c === CLS.roadPavers || c === CLS.roadSetts;
    const isResCls = (c: number) => c === CLS.resGrass || c === CLS.resConcrete || c === CLS.resSetts;
    const roadPieces = pieces.filter((p) => isRoadCls(p.cls)).map((p) => ({ p, box: bboxOf(p.m) }));
    const inRoad = (x: number, z: number) => roadPieces.some((r) => x >= r.box.minX && x <= r.box.maxX && z >= r.box.minZ && z <= r.box.maxZ && r.p.m.some((poly) => pointInPoly(x, z, poly)));
    const rSegs = loopSegs(R, () => true);
    // flush kerbstones where the tram reservation meets a carriageway (as on Boulevard d'Avroy)
    const RESU = unionAll(pieces.filter((p) => isResCls(p.cls)).map((p) => p.m));
    const eSegs = loopSegs(RESU, (a, b) => {
      const dx = b[0] - a[0], dz = b[1] - a[1];
      const L = Math.hypot(dx, dz) || 1;
      const mx = (a[0] + b[0]) / 2 + (dz / L) * 0.3, mz = (a[1] + b[1]) / 2 - (dx / L) * 0.3; // just outside
      return inRoad(mx, mz);
    });
    /** Band of half width w along the kept runs: miter-joined quads sharing their edges (no saw teeth). */
    const stripOf = (w: number, loops: { ring: Ring; on: boolean[] }[]) => {
      const parts: MPoly[] = [];
      for (const { ring, on } of loops) {
        const op = offsetRing(ring, w), om = offsetRing(ring, -w);
        const n = ring.length;
        for (let i = 0; i < n; i++) {
          if (!on[i]) continue;
          const j = (i + 1) % n;
          const q: Ring = [om[i], om[j], op[j], op[i]];
          if (Math.abs(ringArea(q)) > 1e-6) parts.push([[q]]);
        }
      }
      return unionAll(parts);
    };
    {
      const K = stripOf(0.15, rSegs);
      const KE = stripOf(0.16, eSegs);
      const G = stripOf(0.32, [...rSegs, ...eSegs]);
      void kerbSegs;
      const extra: Piece[] = [];
      for (const p of pieces) {
        const Kp = p.raised ? K : isResCls(p.cls) ? KE : null;
        if (Kp && Kp.length) {
          const kt = intersect(p.m, Kp);
          if (kt.length) {
            p.m = subtract(p.m, Kp);
            extra.push({ m: kt, cls: CLS.kerbTop, raised: p.raised, variant: p.variant, frame: p.frame });
          }
        } else if (isRoadCls(p.cls) && G.length) {
          const g = intersect(p.m, G);
          if (g.length) {
            p.m = subtract(p.m, G);
            extra.push({ m: g, cls: CLS.gutter, raised: false, variant: p.variant, frame: p.frame });
          }
        }
      }
      pieces.push(...extra);
    }
    mark('kerbs');
    // markings (quest: zebras and stop lines only, no kerb tops / gutters)
    const cutPaint = (list: Piece[], major: boolean) => {
      const pr = pick(paint, E).filter((p) => !major || p.major).map((p) => [[p.ring]] as MPoly);
      if (!pr.length) return;
      const PA = unionAll(pr);
      const pb = bboxOf(PA);
      const extra: Piece[] = [];
      for (const p of list) {
        if (!(p.cls === CLS.asphalt || p.cls === CLS.roadConcrete || p.cls === CLS.roadPavers || p.cls === CLS.roadSetts || p.cls === CLS.parking)) continue;
        if (!bboxHit(bboxOf(p.m), pb)) continue;
        const pm = intersect(p.m, PA);
        if (!pm.length) continue;
        p.m = subtract(p.m, PA);
        extra.push({ m: pm, cls: CLS.paint, raised: false, variant: p.variant, frame: p.frame });
      }
      list.push(...extra);
    };
    cutPaint(pieces, false);
    cutPaint(piecesQ, true);
    mark('paint');
    // final clip to the chunk square
    const Cm = rect(cx0, cz0, cx0 + CHUNK, cz0 + CHUNK);
    const clipC = (list: Piece[]) => {
      const out: Piece[] = [];
      for (const p of list) {
        const m = intersect(p.m, Cm);
        if (m.length) out.push({ ...p, m });
      }
      return out;
    };
    const finalByLod: Record<LodName, Piece[]> = { high: clipC(pieces), quest: clipC(piecesQ) };
    statsAll.pieces += finalByLod.high.length;
    // vertical faces
    const faces: { a: P2; b: P2; kind: number; extra: number }[] = [];
    for (const [a, b] of kerbSegs) {
      const c = clipSegRect(a, b, cx0, cz0, cx0 + CHUNK, cz0 + CHUNK);
      if (c) faces.push({ a: c[0], b: c[1], kind: FACE_KIND.kerb, extra: 0 });
    }
    for (const k of waterIdx) {
      const wm = intersect(waterPolys[k], Em);
      for (const poly of wm) for (const ring of poly) for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        if (onE(a) && onE(b)) continue;
        const c = clipSegRect(a, b, cx0, cz0, cx0 + CHUNK, cz0 + CHUNK);
        if (c) faces.push({ a: c[0], b: c[1], kind: FACE_KIND.quay, extra: k });
      }
    }
    statsAll.kerbSegments += faces.filter((f) => f.kind === FACE_KIND.kerb).length;
    statsAll.quaySegments += faces.filter((f) => f.kind === FACE_KIND.quay).length;

    // kerb distance helper
    const KH = 4;
    const kh = new Map<string, number[]>();
    kerbSegs.forEach(([a, b], idx) => {
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / KH));
      for (let k = 0; k <= n; k++) {
        const key = `${Math.floor((a[0] + ((b[0] - a[0]) * k) / n) / KH)},${Math.floor((a[1] + ((b[1] - a[1]) * k) / n) / KH)}`;
        const l = kh.get(key) ?? kh.set(key, []).get(key)!;
        if (l[l.length - 1] !== idx) l.push(idx);
      }
    });
    const kerbDist = (x: number, z: number) => {
      const cx = Math.floor(x / KH), cz = Math.floor(z / KH);
      let best = 25;
      for (let j = cz - 2; j <= cz + 2; j++) for (let i = cx - 2; i <= cx + 2; i++) for (const s of kh.get(`${i},${j}`) ?? []) {
        const d = distToSeg2(x, z, kerbSegs[s][0], kerbSegs[s][1]);
        if (d < best) best = d;
      }
      return Math.sqrt(best);
    };

    mark('final');
    const raster = rasterize(finalByLod.high, waterIdx, cx0, cz0);
    const out: ChunkOut = { meta: { x0: cx0, z0: cz0, lod: {} as ChunkMeta['lod'] }, bufs: {} as ChunkOut['bufs'], raster };
    for (const lodName of Object.keys(LODS) as LodName[]) {
      const lod = LODS[lodName];
      const vb: number[] = []; // packed later
      const verts: { x: number; z: number; u: number; v: number; cls: number; flags: number; kd: number; hw: number }[] = [];
      const idx: number[] = [];
      for (const p of finalByLod[lodName]) {
        const frameUV = (x: number, z: number): [number, number, number] => {
          const f = p.frame;
          if (f.t === 'road' && f.r) {
            const pr = project(f.r.pts, f.r.cum, x, z);
            return [pr.u, pr.v, f.r.hw];
          }
          if (f.t === 'lines' && f.set) {
            const r = polyRoad ?? nearestRoad(x, z, f.set);
            if (r) {
              const pr = project(r.pts, r.cum, x, z);
              return [pr.u, pr.v, r.hw];
            }
            return [x, z, 0];
          }
          if (f.t === 'track') {
            const tr = tracks[f.k ?? 0];
            const pr = project(tr.pts, tr.cum, x, z);
            return [pr.u, pr.v, 0];
          }
          if (f.t === 'angle') {
            const c = Math.cos(f.a ?? 0), s = Math.sin(f.a ?? 0);
            return [x * c + z * s, -x * s + z * c, 0];
          }
          return [x, z, 0];
        };
        const needKd = p.cls <= CLS.pavement || p.cls === CLS.paint || p.cls === CLS.cycle;
        let polyRoad: Road | null = null;
        const emitTri = (ring: P2[], clsOver?: number) => {
          if (ring.length < 3) return;
          if (Math.abs(ringArea(ring)) < 1e-6) return;
          // one frame road per polygon (no pattern smearing across the seam between two paths)
          polyRoad = null;
          if (p.frame.t === 'lines' && p.frame.set) {
            let cx = 0, cz = 0;
            for (const q of ring) { cx += q[0]; cz += q[1]; }
            polyRoad = nearestRoad(cx / ring.length, cz / ring.length, p.frame.set);
          }
          const base = verts.length;
          for (const q of ring) {
            const [u, v, hw] = frameUV(q[0], q[1]);
            verts.push({ x: q[0], z: q[1], u, v, cls: clsOver ?? p.cls, flags: (p.raised ? FLAG.raised : 0) | (p.variant & 0xfe), kd: needKd ? kerbDist(q[0], q[1]) : 5, hw });
          }
          const tris = convexRing(ring) ? fan(ring.length) : ShapeUtils.triangulateShape(ring.map((q) => new Vector2(q[0], q[1])), []);
          for (const t of tris) {
            const a = ring[t[0]], b = ring[t[1]], c = ring[t[2]];
            const ar = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
            if (Math.abs(ar) < 1e-7) continue;
            // front face +Y needs negative (x,z) shoelace area
            if (ar < 0) idx.push(base + t[0], base + t[1], base + t[2]);
            else idx.push(base + t[0], base + t[2], base + t[1]);
          }
        };
        for (const poly of p.m) {
          // clip the piece to each 20 m block (robust boolean op), triangulate the block piece, then clip every
          // triangle by the lattice triangles of the block (convex ∩ convex)
          const pb = bboxOf([poly[0]]);
          const bi0 = Math.floor((pb.minX - BX0) / BLOCK), bi1 = Math.floor((pb.maxX - BX0 - 1e-9) / BLOCK);
          const bj0 = Math.floor((pb.minZ - BZ0) / BLOCK), bj1 = Math.floor((pb.maxZ - BZ0 - 1e-9) / BLOCK);
          for (let bj = bj0; bj <= bj1; bj++) {
            const bz = BZ0 + bj * BLOCK;
            const strip = bj0 === bj1 ? [poly] : intersect([poly], rect(pb.minX - 1, bz, pb.maxX + 1, bz + BLOCK));
            if (!strip.length) continue;
            for (let bi = bi0; bi <= bi1; bi++) {
              const kind = blockKind(bi, bj);
              if (!blockInLod(kind, lodName)) continue;
              const bx = BX0 + bi * BLOCK;
              const blk = bi0 === bi1 && bj0 === bj1 ? strip : intersect(strip, rect(bx, bz, bx + BLOCK, bz + BLOCK));
              if (!blk.length) continue;
              const c = cellSize(kind, lodName);
              const n = BLOCK / c;
              for (const bp of blk) {
                const bb2 = bboxOf([bp[0]]);
                const i0 = Math.max(0, Math.floor((bb2.minX - bx) / c)), i1 = Math.min(n - 1, Math.floor((bb2.maxX - bx - 1e-9) / c));
                const j0 = Math.max(0, Math.floor((bb2.minZ - bz) / c)), j1 = Math.min(n - 1, Math.floor((bb2.maxZ - bz - 1e-9) / c));
                {
                  for (let j = j0; j <= j1; j++)
                    for (let i = i0; i <= i1; i++) {
                      const x0 = bx + i * c, z0 = bz + j * c;
                      const tA: Ring = [[x0, z0], [x0 + c, z0], [x0 + c, z0 + c]];
                      const tB: Ring = [[x0, z0], [x0 + c, z0 + c], [x0, z0 + c]];
                    for (const win of [tA, tB]) {
                      for (const rr of cellPieces(bp, win)) {
                      emitTri(rr);
                      }
                    }
                    }
                }
              }
            }
          }
        }
      }
      void vb;
      // pack vertices
      const v = new Uint8Array(verts.length * VERTEX_BYTES);
      const dv = new DataView(v.buffer);
      verts.forEach((q, k) => {
        const o = k * VERTEX_BYTES;
        dv.setUint16(o, Math.max(0, Math.min(65535, Math.round((q.x - cx0) / XZ_SCALE))), true);
        dv.setUint16(o + 2, Math.max(0, Math.min(65535, Math.round((q.z - cz0) / XZ_SCALE))), true);
        dv.setFloat32(o + 4, q.u, true);
        dv.setFloat32(o + 8, q.v, true);
        dv.setUint8(o + 12, q.cls);
        dv.setUint8(o + 13, q.flags);
        dv.setUint8(o + 14, Math.max(0, Math.min(255, Math.round(q.kd / KD_SCALE))));
        dv.setUint8(o + 15, Math.max(0, Math.min(255, Math.round(q.hw / HW_SCALE))));
      });
      // faces split at the finest lattice lines (x, z multiples of 5 and diagonals x - z = k·5 relative to the origin)
      const fs: number[][] = [];
      for (const f of faces) for (const s of splitLattice(f.a, f.b, 5)) if (blockInLod(blockKind(Math.floor(((s[0][0] + s[1][0]) / 2 - BX0) / BLOCK), Math.floor(((s[0][1] + s[1][1]) / 2 - BZ0) / BLOCK)), lodName)) fs.push([s[0][0], s[0][1], s[1][0], s[1][1], f.kind, f.extra]);
      const fb = new Uint8Array(fs.length * FACE_BYTES);
      const fdv = new DataView(fb.buffer);
      fs.forEach((f, k) => {
        const o = k * FACE_BYTES;
        for (let q = 0; q < 4; q++) fdv.setFloat32(o + q * 4, f[q], true);
        fdv.setUint8(o + 16, f[4]);
        fdv.setUint8(o + 17, f[5] & 255);
      });
      out.bufs[lodName] = { v, i: new Uint32Array(idx), f: fb };
    }
    mark('cells');
    if (ONLY) console.log(tm);
    chunkOuts.push(out);
    const hi = out.bufs.high;
    lap(`chunk ${ci},${cj}: ${finalByLod.high.length} pieces, ${hi.v.length / VERTEX_BYTES} verts, ${hi.i.length / 3} tris (quest ${out.bufs.quest.i.length / 3}), ${faces.length} faces, ${((performance.now() - tc) / 1000).toFixed(1)} s`);
  }
}

function fan(n: number): number[][] {
  const t: number[][] = [];
  for (let k = 1; k + 1 < n; k++) t.push([0, k, k + 1]);
  return t;
}
function convexRing(r: Ring): boolean {
  let sgn = 0;
  for (let i = 0; i < r.length; i++) {
    const a = r[i], b = r[(i + 1) % r.length], c = r[(i + 2) % r.length];
    const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cr) < 1e-10) continue;
    const s = cr > 0 ? 1 : -1;
    if (sgn === 0) sgn = s;
    else if (s !== sgn) return false;
  }
  return true;
}
/** Piece ∩ lattice triangle as simple rings: Sutherland–Hodgman when it is clean, polygon-clipping otherwise. */
function cellPieces(bp: Ring[], win: Ring): Ring[] {
  if (bp.length === 1) {
    const r = dedupe(clipConvex(bp[0], win));
    if (r.length < 3) return [];
    if (convexRing(r)) return [r];
    // validate the earcut triangulation of the S-H result (zero-width bridges break it)
    const tris = ShapeUtils.triangulateShape(r.map((q) => new Vector2(q[0], q[1])), []);
    let sum = 0;
    for (const t of tris) sum += Math.abs(ringArea([r[t[0]], r[t[1]], r[t[2]]]));
    if (Math.abs(sum - Math.abs(ringArea(r))) < 1e-4 && !hasBridge(r)) return [r];
  }
  const out: Ring[] = [];
  for (const p of intersect([bp], [[win]])) {
    if (p.length === 1) out.push(p[0]);
    else {
      const flat = p.flat();
      const tris = ShapeUtils.triangulateShape(p[0].map((q) => new Vector2(q[0], q[1])), p.slice(1).map((h) => h.map((q) => new Vector2(q[0], q[1]))));
      for (const t of tris) out.push([flat[t[0]], flat[t[1]], flat[t[2]]]);
    }
  }
  return out;
}
/** Two edges of the ring lying on the same line and overlapping (S-H zero-width bridge). */
function hasBridge(r: Ring): boolean {
  const n = r.length;
  for (let i = 0; i < n; i++) {
    const a = r[i], b = r[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = r[j], d = r[(j + 1) % n];
      const c1 = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      const c2 = (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]);
      if (Math.abs(c1) > 1e-7 || Math.abs(c2) > 1e-7) continue;
      // collinear: overlap?
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const ux = (b[0] - a[0]) / L, uz = (b[1] - a[1]) / L;
      const t0 = 0, t1 = L;
      const s0 = (c[0] - a[0]) * ux + (c[1] - a[1]) * uz, s1 = (d[0] - a[0]) * ux + (d[1] - a[1]) * uz;
      if (Math.min(Math.max(s0, s1), t1) - Math.max(Math.min(s0, s1), t0) > 1e-6) return true;
    }
  }
  return false;
}
function dedupe(r: Ring): Ring {
  const o: Ring = [];
  for (const p of r) {
    const q = o[o.length - 1];
    if (!q || Math.abs(q[0] - p[0]) > 1e-7 || Math.abs(q[1] - p[1]) > 1e-7) o.push(p);
  }
  if (o.length > 1 && Math.abs(o[0][0] - o[o.length - 1][0]) < 1e-7 && Math.abs(o[0][1] - o[o.length - 1][1]) < 1e-7) o.pop();
  return o;
}
function emitHoles(poly: Ring[], emitTri: (r: Ring) => void, _v: unknown, _i: unknown): void {
  // triangulate with holes, then feed triangles one by one
  const tris = ShapeUtils.triangulateShape(poly[0].map((q) => new Vector2(q[0], q[1])), poly.slice(1).map((h) => h.map((q) => new Vector2(q[0], q[1]))));
  const flat = poly.flat();
  for (const t of tris) emitTri([flat[t[0]], flat[t[1]], flat[t[2]]]);
}
function splitLattice(a: P2, b: P2, c: number): [P2, P2][] {
  const ts = [0, 1];
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const addLines = (p0: number, d: number) => {
    if (Math.abs(d) < 1e-9) return;
    const k0 = Math.ceil(Math.min(p0, p0 + d) / c), k1 = Math.floor(Math.max(p0, p0 + d) / c);
    for (let k = k0; k <= k1; k++) {
      const t = (k * c - p0) / d;
      if (t > 1e-6 && t < 1 - 1e-6) ts.push(t);
    }
  };
  addLines(a[0] - BX0, dx);
  addLines(a[1] - BZ0, dz);
  addLines(a[0] - BX0 - (a[1] - BZ0), dx - dz);
  ts.sort((p, q) => p - q);
  const out: [P2, P2][] = [];
  for (let i = 0; i + 1 < ts.length; i++) {
    if (ts[i + 1] - ts[i] < 1e-6) continue;
    out.push([[a[0] + dx * ts[i], a[1] + dz * ts[i]], [a[0] + dx * ts[i + 1], a[1] + dz * ts[i + 1]]]);
  }
  return out;
}

// ───────────────────────── worker output / merge ─────────────────────────
if (WORKER) {
  const index: { meta: ChunkMeta; sizes: Record<string, number[]> }[] = [];
  const bufs: Uint8Array[] = [];
  for (const c of chunkOuts) {
    const sizes: Record<string, number[]> = {};
    for (const lodName of Object.keys(LODS) as LodName[]) {
      const b = c.bufs[lodName];
      const ib = new Uint8Array(b.i.buffer, b.i.byteOffset, b.i.byteLength);
      sizes[lodName] = [b.v.byteLength, ib.byteLength, b.f.byteLength];
      bufs.push(b.v, ib, b.f);
    }
    bufs.push(c.raster);
    index.push({ meta: c.meta, sizes });
  }
  const total = bufs.reduce((s, b) => s + b.byteLength, 0);
  const all = new Uint8Array(total);
  let o = 0;
  for (const b of bufs) { all.set(b, o); o += b.byteLength; }
  writeFileSync(`${partFile(WORKER.k)}.bin`, all);
  writeFileSync(`${partFile(WORKER.k)}.json`, JSON.stringify({ index, stats: statsAll }));
  process.exit(0);
}
if (!ONLY) {
  const codes = await Promise.all(children);
  if (codes.some((c) => c !== 0)) throw new Error(`bake worker failed: ${codes}`);
  for (let k = 0; k < NW; k++) {
    const pj = JSON.parse(readFileSync(`${partFile(k)}.json`, 'utf8')) as { index: { meta: ChunkMeta; sizes: Record<string, number[]> }[]; stats: Record<string, number> };
    const pb = readFileSync(`${partFile(k)}.bin`);
    let o = 0;
    const take = (n: number) => { const u = new Uint8Array(n); u.set(pb.subarray(o, o + n)); o += n; return u; };
    for (const e of pj.index) {
      const bufs = {} as ChunkOut['bufs'];
      for (const lodName of Object.keys(LODS) as LodName[]) {
        const [nv, ni, nf] = e.sizes[lodName];
        const v = take(nv), ib = take(ni), f = take(nf);
        bufs[lodName] = { v, i: new Uint32Array(ib.buffer, 0, ni / 4), f };
      }
      chunkOuts.push({ meta: e.meta, bufs, raster: take(RN * RN) });
    }
    for (const [key, val] of Object.entries(pj.stats)) statsAll[key] = (statsAll[key] ?? 0) + val;
    for (const ext of ['json', 'bin']) if (existsSync(`${partFile(k)}.${ext}`)) unlinkSync(`${partFile(k)}.${ext}`);
  }
  chunkOuts.sort((a, b) => a.meta.z0 - b.meta.z0 || a.meta.x0 - b.meta.x0);
}

// ───────────────────────── write ─────────────────────────
const parts: Uint8Array[] = [];
let off = 0;
const push = (u: Uint8Array) => {
  const o = off;
  parts.push(u);
  off += u.byteLength;
  const pad = (4 - (off % 4)) % 4;
  if (pad) {
    parts.push(new Uint8Array(pad));
    off += pad;
  }
  return o;
};
const blocksOff = push(blocks);
const meta: GroundBakeMeta = {
  version: 1,
  source: world.meta.generatedAt,
  bakedAt: new Date().toISOString(),
  blocks: { x0: BX0, z0: BZ0, cols: BCOLS, rows: BROWS, off: blocksOff },
  chunks: [],
  water: waterLevels,
  stats: {},
};
let triHigh = 0, triQuest = 0;
for (const c of chunkOuts) {
  for (const lodName of Object.keys(LODS) as LodName[]) {
    const b = c.bufs[lodName];
    const vOff = push(b.v);
    const iOff = push(new Uint8Array(b.i.buffer));
    const fOff = push(b.f);
    c.meta.lod[lodName] = { vOff, vCount: b.v.length / VERTEX_BYTES, iOff, iCount: b.i.length, fOff, fCount: b.f.length / FACE_BYTES };
  }
  triHigh += c.bufs.high.i.length / 3;
  triQuest += c.bufs.quest.i.length / 3;
  meta.chunks.push(c.meta);
}
const bin = new Uint8Array(off);
let o2 = 0;
for (const p of parts) {
  bin.set(p, o2);
  o2 += p.byteLength;
}
meta.stats = { ...statsAll, chunks: chunkOuts.length, trianglesHigh: triHigh, trianglesQuest: triQuest, bytes: off, clipFailures: clipFailures(), seconds: Math.round((performance.now() - t0) / 1000) };
writeFileSync('public/data/ground.bin', bin);
writeFileSync('public/data/ground.json', JSON.stringify(meta));
writeSurface();
lap(`wrote public/data/ground.bin (${(off / 1e6).toFixed(1)} MB), ${chunkOuts.length} chunks, ${triHigh} triangles high, ${triQuest} quest; clip failures ${clipFailures()}`);

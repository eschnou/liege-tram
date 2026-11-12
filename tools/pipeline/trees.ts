/**
 * Trees: OSM natural=tree nodes, natural=tree_row ways (sampled), and crowns detected in the DSM along
 * the tracks where OSM has none. Heights = local DSM maximum − DTM.
 */
import type { Vec2 } from '../../src/core/contracts.ts';
import type { BuildingData, TreeData } from '../../src/world/schema.ts';
import type { Ctx } from './context.ts';
import { fixGround, num } from './context.ts';
import { bboxOf, GridIndex, pointInPolygon, PolylineDistance, r1, r2, resample, segDist } from './geom.ts';
import { polygonsOf } from './osm.ts';
import type { Tags } from './osm.ts';

interface TreeSeed {
  p: Vec2;
  t: Tags;
  src: 'osm' | 'row' | 'dsm';
  /** Pre-measured (DSM detection). */
  h?: number;
  ground?: number;
  crown?: number;
}

const RING: Vec2[] = [[0, 0], [1.5, 0], [-1.5, 0], [0, 1.5], [0, -1.5], [1.1, 1.1], [-1.1, -1.1], [1.1, -1.1], [-1.1, 1.1]];

export async function buildTrees(ctx: Ctx, buildings: BuildingData[]): Promise<{ trees: TreeData[]; stats: Record<string, number> }> {
  const { corridor: idx, frame, cfg } = ctx;
  const seeds: TreeSeed[] = [];
  for (const n of idx.nodes.values()) {
    if (n.tags?.natural !== 'tree') continue;
    const p = frame.toXZ(n.lat, n.lon);
    if (ctx.trackDist.dist(p, cfg.corridor + 50) <= cfg.corridor) seeds.push({ p, t: n.tags, src: 'osm' });
  }
  const osmCount = seeds.length;
  for (const w of idx.ways.values()) {
    if (w.tags?.natural !== 'tree_row') continue;
    const pts = idx.wayXZ(w, frame);
    if (pts.length < 2) continue;
    // Skip rows whose nodes are themselves mapped trees.
    const tagged = w.nodes.filter((id) => idx.nodes.get(id)?.tags?.natural === 'tree').length;
    if (tagged >= 2) continue;
    const step = num(w.tags.spacing) ?? 8;
    for (const p of resample(pts, step)) if (ctx.trackDist.dist(p, cfg.corridor + 50) <= cfg.corridor) seeds.push({ p, t: w.tags, src: 'row' });
  }
  const rowCount = seeds.length - osmCount;

  // Building mask (for crown detection and to drop trees inside buildings).
  const bIdx = new GridIndex<BuildingData>(40);
  for (const b of buildings) {
    if (b.trackDist > cfg.corridor) continue;
    const bb = bboxOf(b.footprint);
    bIdx.insert(b, bb.minX, bb.minZ, bb.maxX, bb.maxZ);
  }
  const inBuilding = (p: Vec2, margin = 0, anyKind = false) => {
    for (const b of bIdx.query(p[0] - margin, p[1] - margin, p[0] + margin, p[1] + margin)) {
      if (!anyKind && (b.kind === 'roof' || b.minHeight)) continue;
      if (pointInPolygon(p, b.footprint, b.holes ?? [])) return true;
      if (margin > 0) {
        const f = b.footprint;
        for (let i = 0; i < f.length; i++) if (segDist(p, f[i], f[(i + 1) % f.length]).d < margin) return true;
      }
    }
    return false;
  };

  // Railway land (station canopies, gantries, catenary portals look like crowns in the DSM).
  const railPolys = polygonsOf(idx, frame, (t) => t.landuse === 'railway' || t.railway === 'platform' || t.public_transport === 'platform');
  const railLines: Vec2[][] = [];
  for (const w of idx.ways.values()) if (w.tags?.railway && /^(rail|light_rail|subway|narrow_gauge)$/.test(w.tags.railway)) railLines.push(idx.wayXZ(w, frame));
  const railDist = new PolylineDistance(railLines.length ? railLines : [[[1e7, 1e7], [1e7 + 1, 1e7]]]);
  const railIdx = new GridIndex<(typeof railPolys)[number]>(50);
  for (const rp of railPolys) {
    const bb = bboxOf(rp.outer);
    railIdx.insert(rp, bb.minX, bb.minZ, bb.maxX, bb.maxZ);
  }
  const railMask = (p: Vec2) =>
    railDist.dist(p, 30) < 6 || [...railIdx.query(p[0], p[1], p[0], p[1])].some((rp) => pointInPolygon(p, rp.outer, rp.holes));

  // DSM crown detection along the tracks.
  let detected = 0;
  if (cfg.crownBand > 0 && ctx.elev.lidar) {
    const step = cfg.crownStep;
    const b = bboxOf(ctx.trackLines.flat());
    const cand: Vec2[] = [];
    for (let x = Math.floor((b.minX - cfg.crownBand) / step) * step; x <= b.maxX + cfg.crownBand; x += step)
      for (let z = Math.floor((b.minZ - cfg.crownBand) / step) * step; z <= b.maxZ + cfg.crownBand; z += step) {
        const p: Vec2 = [x, z];
        if (ctx.trackDist.dist(p, cfg.crownBand + 10) <= cfg.crownBand) cand.push(p);
      }
    const dsm = await ctx.elev.surface(cand, 'crown grid');
    // Ground on a coarser lattice (3× step), bilinear.
    const gs = step * 3;
    const gKey = (ix: number, iz: number) => `${ix},${iz}`;
    const gNeed = new Map<string, Vec2>();
    for (const p of cand) {
      const ix = Math.floor(p[0] / gs);
      const iz = Math.floor(p[1] / gs);
      for (const [dx, dz] of [[0, 0], [1, 0], [0, 1], [1, 1]]) gNeed.set(gKey(ix + dx, iz + dz), [(ix + dx) * gs, (iz + dz) * gs]);
    }
    const gList = [...gNeed.entries()];
    const gH = await ctx.elev.ground(gList.map((e) => e[1]), 'crown ground');
    const gMap = new Map<string, number>();
    gList.forEach(([k], i) => gMap.set(k, gH[i]));
    const groundAt = (p: Vec2) => {
      const fx = p[0] / gs;
      const fz = p[1] / gs;
      const ix = Math.floor(fx);
      const iz = Math.floor(fz);
      const u = fx - ix;
      const v = fz - iz;
      const g = (a: number, c: number) => gMap.get(gKey(a, c)) ?? NaN;
      return (g(ix, iz) * (1 - u) + g(ix + 1, iz) * u) * (1 - v) + (g(ix, iz + 1) * (1 - u) + g(ix + 1, iz + 1) * u) * v;
    };
    const cell = new Map<string, { p: Vec2; nd: number; g: number }>();
    cand.forEach((p, i) => {
      const g = groundAt(p);
      const nd = dsm[i] - g;
      if (Number.isFinite(nd)) cell.set(`${Math.round(p[0] / step)},${Math.round(p[1] / step)}`, { p, nd, g });
    });
    const at = (ix: number, iz: number) => cell.get(`${ix},${iz}`);
    // Existing trees index (dedupe radius).
    const tIdx = new GridIndex<Vec2>(10);
    for (const s of seeds) tIdx.insert(s.p, s.p[0], s.p[1], s.p[0], s.p[1]);
    const nearTree = (p: Vec2, r: number) => [...tIdx.query(p[0] - r, p[1] - r, p[0] + r, p[1] + r)].some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < r);
    const picked: Vec2[] = [];
    for (const [k, c] of cell) {
      if (c.nd < 5 || c.nd > 35) continue;
      const [ix, iz] = k.split(',').map(Number);
      // Local maximum within ±2 cells (5 m window) and a crown of ≥ 4 high neighbours.
      let isMax = true;
      let high = 0;
      for (let dx = -2; dx <= 2 && isMax; dx++)
        for (let dz = -2; dz <= 2; dz++) {
          if (!dx && !dz) continue;
          const o = at(ix + dx, iz + dz);
          if (!o) continue;
          if (o.nd > c.nd || (o.nd === c.nd && (dx < 0 || (dx === 0 && dz < 0)))) {
            isMax = false;
            break;
          }
          if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1 && o.nd > 3.5) high++;
        }
      if (!isMax || high < 4) continue;
      if (inBuilding(c.p, 2.5, true)) continue;
      if (railMask(c.p)) continue;
      if (nearTree(c.p, 5)) continue;
      if (picked.some((q) => Math.hypot(q[0] - c.p[0], q[1] - c.p[1]) < 5)) continue;
      // Crown radius: walk out until the surface drops below half the height.
      let rad = 1;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        let r = 0;
        for (let s = 1; s <= 5; s++) {
          const o = at(ix + dx * s, iz + dz * s);
          if (!o || o.nd < c.nd * 0.5) break;
          r = s * step;
        }
        rad = Math.max(rad, r);
      }
      picked.push(c.p);
      const g2 = fixGround(ctx, c.p, c.g);
      seeds.push({ p: c.p, t: {}, src: 'dsm', h: c.nd - (g2 - c.g), ground: g2, crown: Math.min(14, 2 * rad + step) });
      detected++;
    }
  }

  // Heights for OSM trees: max DSM over a small ring around the point minus DTM.
  const meas = seeds.filter((s) => s.h === undefined);
  const ringPts = meas.flatMap((s) => RING.map((o) => [s.p[0] + o[0], s.p[1] + o[1]] as Vec2));
  const dsm = await ctx.elev.surface(ringPts, 'trees');
  const dtm = await ctx.elev.ground(meas.map((s) => s.p), 'trees');
  const stats = { osm: osmCount, row: rowCount, dsm: detected, lidarHeight: 0, defaultHeight: 0, droppedInBuilding: 0 };
  meas.forEach((s, k) => {
    let top = -Infinity;
    for (let j = 0; j < RING.length; j++) top = Math.max(top, dsm[k * RING.length + j]);
    s.ground = fixGround(ctx, s.p, dtm[k]);
    const nd = top - s.ground;
    const tagged = num(s.t.height);
    if (Number.isFinite(nd) && nd >= 3 && nd <= 40) {
      s.h = nd;
      stats.lidarHeight++;
    } else {
      s.h = tagged ?? 6; // young or post-2022 planting (not in the 2021–22 DSM)
      stats.defaultHeight++;
    }
  });
  const trees: TreeData[] = [];
  for (const s of seeds) {
    if (s.src !== 'dsm' && inBuilding(s.p)) {
      stats.droppedInBuilding++;
      continue;
    }
    const h = s.h!;
    const tr: TreeData = { pos: [r2(s.p[0]), r2(s.ground! - ctx.originAlt), r2(s.p[1])], height: r1(h) };
    const crown = s.crown ?? num(s.t.diameter_crown);
    tr.crown = r1(crown ?? Math.max(2.5, Math.min(14, h * 0.6)));
    const sp = s.t.species ?? s.t['species:fr'] ?? s.t.genus ?? s.t.taxon;
    if (sp) tr.species = sp;
    if (s.t.leaf_type === 'broadleaved' || s.t.leaf_type === 'needleleaved') tr.leafType = s.t.leaf_type;
    trees.push(tr);
  }
  return { trees, stats };
}

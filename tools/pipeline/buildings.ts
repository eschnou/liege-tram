/**
 * Buildings: OSM footprints (ways + multipolygons, building:part handling), heights measured from the
 * Walloon LiDAR (robust quantiles of the DSM inside the footprint vs. DTM ground), roof shape, shopfront
 * uses joined from POI nodes, landmark grouping and track distance.
 */
import type { Vec2 } from '../../src/core/contracts.ts';
import type { BuildingData, LandmarkData } from '../../src/world/schema.ts';
import type { Ctx } from './context.ts';
import { fixGround, num } from './context.ts';
import {
  area,
  bboxOf,
  centroid,
  cleanRing,
  ensureCCW,
  ensureCW,
  GridIndex,
  pointInPolygon,
  quantile,
  r2,
  rv2,
  segDist,
  signedAreaCCW,
} from './geom.ts';
import { OsmIndex, polygonsOf, type OsmPolygon, type Tags } from './osm.ts';
import { cachedFetch } from './fetch.ts';

const ROOF_SHAPES: Record<string, BuildingData['roof']['shape']> = {
  flat: 'flat',
  gabled: 'gabled',
  hipped: 'hipped',
  'half-hipped': 'hipped',
  side_hipped: 'hipped',
  mansard: 'mansard',
  gambrel: 'mansard',
  pyramidal: 'pyramidal',
  skillion: 'skillion',
  lean_to: 'skillion',
  dome: 'dome',
  onion: 'dome',
  round: 'dome',
  saltbox: 'gabled',
  crosspitched: 'gabled',
};

const LEVEL_H = 3.1;

/** French labels of Wikidata items (cached). */
export async function wikidataLabels(ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const uniq = [...new Set(ids)].sort();
  for (let i = 0; i < uniq.length; i += 50) {
    const chunk = uniq.slice(i, i + 50);
    const url = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${chunk.join('|')}&props=labels&languages=fr|en&format=json`;
    try {
      const buf = await cachedFetch('wikidata', url, { timeoutMs: 60_000, retries: 3 }, 'json');
      const j = JSON.parse(buf.toString('utf8')) as { entities?: Record<string, { labels?: Record<string, { value: string }> }> };
      for (const [q, e] of Object.entries(j.entities ?? {})) {
        const l = e.labels?.fr?.value ?? e.labels?.en?.value;
        if (l) out.set(q, l.charAt(0).toUpperCase() + l.slice(1));
      }
    } catch (e) {
      console.warn(`  wikidata labels unavailable: ${String(e)}`);
    }
  }
  return out;
}

function isBuilding(t: Tags) {
  return !!t.building && t.building !== 'no' && !t['building:part'];
}
function isPart(t: Tags) {
  return !!t['building:part'] && t['building:part'] !== 'no';
}

/** Interior sample points: a grid inset from the walls. */
export function interiorPoints(outer: Vec2[], holes: Vec2[][], target: number, inset = 0.8): Vec2[] {
  const A = area(outer);
  const b = bboxOf(outer);
  const edges: [Vec2, Vec2][] = [];
  for (const ring of [outer, ...holes]) for (let i = 0; i < ring.length; i++) edges.push([ring[i], ring[(i + 1) % ring.length]]);
  const edgeDist = (p: Vec2) => {
    let d = Infinity;
    for (const [a, c] of edges) d = Math.min(d, segDist(p, a, c).d);
    return d;
  };
  for (let attempt = 0; attempt < 4; attempt++) {
    const spacing = Math.max(0.6, Math.sqrt(A / target) / (1 + attempt * 0.6));
    const ins = attempt >= 2 ? inset * 0.4 : inset;
    const pts: Vec2[] = [];
    for (let x = b.minX + spacing / 2; x < b.maxX; x += spacing)
      for (let z = b.minZ + spacing / 2; z < b.maxZ; z += spacing) {
        const p: Vec2 = [x, z];
        if (pointInPolygon(p, outer, holes) && edgeDist(p) >= ins) pts.push(p);
      }
    if (pts.length >= Math.min(3, target)) {
      if (pts.length <= target) return pts;
      // Thin to the target count evenly.
      const step = pts.length / target;
      return Array.from({ length: target }, (_, i) => pts[Math.floor(i * step)]);
    }
  }
  const c = centroid(outer);
  return pointInPolygon(c, outer, holes) ? [c] : [];
}

/** Least-squares plane z = a + b·x + c·y through samples (falls back to mean). */
function planeFit(pts: Vec2[], h: number[]): (p: Vec2) => number {
  const ok = pts.map((p, i) => ({ p, h: h[i] })).filter((s) => Number.isFinite(s.h));
  if (!ok.length) return () => NaN;
  const mean = ok.reduce((a, s) => a + s.h, 0) / ok.length;
  if (ok.length < 3) return () => mean;
  const mx = ok.reduce((a, s) => a + s.p[0], 0) / ok.length;
  const mz = ok.reduce((a, s) => a + s.p[1], 0) / ok.length;
  let sxx = 0, sxz = 0, szz = 0, sxh = 0, szh = 0;
  for (const s of ok) {
    const dx = s.p[0] - mx;
    const dz = s.p[1] - mz;
    const dh = s.h - mean;
    sxx += dx * dx; sxz += dx * dz; szz += dz * dz; sxh += dx * dh; szh += dz * dh;
  }
  const det = sxx * szz - sxz * sxz;
  if (Math.abs(det) < 1e-6) return () => mean;
  const bx = (sxh * szz - szh * sxz) / det;
  const bz = (szh * sxx - sxh * sxz) / det;
  return (p) => mean + bx * (p[0] - mx) + bz * (p[1] - mz);
}

interface Candidate {
  poly: OsmPolygon;
  tags: Tags;
  /** Outline this part belongs to (for parts). */
  parent?: Candidate;
  isPart: boolean;
  landmarkId?: string;
  trackDist: number;
  outer: Vec2[];
  holes: Vec2[][];
}

function tagHeight(t: Tags): { h?: number; src?: 'tag' | 'levels'; levels?: number; minH?: number; roofH?: number } {
  const levels = num(t['building:levels']);
  const roofLevels = num(t['roof:levels']) ?? 0;
  const roofH = num(t['roof:height']) ?? (roofLevels ? roofLevels * 2.6 : undefined);
  const minH = num(t.min_height) ?? (num(t['building:min_level']) !== undefined ? num(t['building:min_level'])! * LEVEL_H : undefined);
  const height = num(t.height) ?? num(t['building:height']);
  if (height !== undefined) return { h: Math.max(1, height - (roofH ?? 0)), src: 'tag', levels, minH, roofH };
  if (levels !== undefined) return { h: levels * LEVEL_H + (levels >= 1 ? 0.6 : 0), src: 'levels', levels, minH, roofH };
  return { levels, minH, roofH };
}

function guessHeight(kind: string, a: number): number {
  switch (kind) {
    case 'garage':
    case 'garages':
    case 'shed':
    case 'kiosk':
    case 'hut':
    case 'carport':
      return 2.6;
    case 'roof':
      return 4;
    case 'house':
    case 'detached':
    case 'semidetached_house':
      return 7;
    case 'terrace':
      return 9;
    case 'church':
    case 'cathedral':
      return 16;
    case 'industrial':
    case 'warehouse':
    case 'retail':
      return 8;
    default:
      return a > 600 ? 15 : 11; // Liège centre: 3–4 storey row houses
  }
}

export interface BuildingsResult {
  buildings: BuildingData[];
  landmarks: LandmarkData[];
}

const LANDMARK_KINDS = /^(train_station|cathedral|church|chapel|basilica|palace|castle|government|civic|public|museum|theatre|university|college|tower|mosque|synagogue|temple)$/;

export async function buildBuildings(ctx: Ctx, skyline: OsmIndex): Promise<BuildingsResult> {
  const { frame, cfg } = ctx;
  // Merge corridor + skyline indexes for building geometry.
  const idx = new OsmIndex();
  for (const src of [ctx.corridor, skyline]) {
    for (const n of src.nodes.values()) idx.nodes.set(n.id, n);
    for (const w of src.ways.values()) if (!idx.ways.has(w.id)) idx.ways.set(w.id, w);
    for (const r of src.rels.values()) if (!idx.rels.has(r.id)) idx.rels.set(r.id, r);
  }
  const outlines = polygonsOf(idx, frame, isBuilding);
  const parts = polygonsOf(idx, frame, isPart);
  console.log(`  ${outlines.length} building outlines, ${parts.length} parts in the skyline box`);

  // Distance to the tracks (vertices + edge midpoints, 0 when a track runs through).
  const polyTrackDist = (ring: Vec2[]) => {
    let d = Infinity;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      d = Math.min(d, ctx.trackDist.dist(a, cfg.skyline + 500), ctx.trackDist.dist([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], cfg.skyline + 500));
    }
    return d;
  };

  const cands: Candidate[] = [];
  for (const p of outlines) {
    const outer = ensureCCW(cleanRing(p.outer));
    if (outer.length < 3 || area(outer) < 4) continue;
    const holes = p.holes.map((h) => ensureCW(cleanRing(h))).filter((h) => h.length >= 3 && area(h) > 1);
    const cd = ctx.trackDist.dist(centroid(outer));
    if (cd > cfg.skyline + 300) continue;
    const d = polyTrackDist(outer);
    if (d > cfg.skyline) continue;
    cands.push({ poly: p, tags: p.tags, isPart: false, trackDist: d, outer, holes });
  }

  // Outer ring: keep only tall buildings. Tags first, otherwise one LiDAR probe for big footprints.
  const inner = cands.filter((c) => c.trackDist <= cfg.corridor);
  const outer = cands.filter((c) => c.trackDist > cfg.corridor);
  const tallByTag = (c: Candidate) => {
    const th = tagHeight(c.tags);
    return th.h !== undefined && th.h + (th.roofH ?? 0) > cfg.tallMin;
  };
  const probeList = outer.filter((c) => !tallByTag(c) && area(c.outer) >= 250);
  const probePts: Vec2[] = [];
  const probeOwner: number[] = [];
  probeList.forEach((c, k) => {
    for (const p of interiorPoints(c.outer, c.holes, 3, 2)) {
      probePts.push(p);
      probeOwner.push(k);
    }
  });
  const probeH = await ctx.elev.surface(probePts, 'skyline probe');
  const probeMax = new Array(probeList.length).fill(-Infinity);
  probePts.forEach((p, i) => {
    const nd = probeH[i] - ctx.grid.at(p[0], p[1]);
    if (Number.isFinite(nd)) probeMax[probeOwner[i]] = Math.max(probeMax[probeOwner[i]], nd);
  });
  const tallSet = new Set<Candidate>(outer.filter(tallByTag));
  probeList.forEach((c, k) => {
    if (probeMax[k] > cfg.tallMin) tallSet.add(c);
  });
  const kept = [...inner, ...outer.filter((c) => tallSet.has(c))];
  console.log(`  ${inner.length} buildings within ${cfg.corridor} m, ${tallSet.size} tall ones out to ${cfg.skyline} m (${probeList.length} probed)`);

  // Landmarks among outlines.
  const landmarks: LandmarkData[] = [];
  const lmInfo = new Map<Candidate, { name: string; wikidata?: string; kind: string; altName?: string }>();
  for (const c of kept) {
    const t = c.tags;
    const notable = !!t.wikidata && (!!t.name || !!t['name:fr']);
    const heritage = !!t.name && (!!t.heritage || LANDMARK_KINDS.test(t.building) || !!t.historic || t.amenity === 'place_of_worship' || t.amenity === 'theatre');
    if (notable || (heritage && area(c.outer) > 300)) {
      c.landmarkId = `lm-${c.poly.id}`;
      lmInfo.set(c, {
        name: t.name ?? t['name:fr'],
        altName: t.alt_name ?? t.official_name ?? t.loc_name,
        wikidata: t.wikidata,
        kind: t.building && t.building !== 'yes' ? t.building : t.amenity ?? t.tourism ?? t.historic ?? 'building',
      });
    }
  }
  // Unnamed outlines that contain a named POI node with a wikidata id (e.g. the railway=station node of
  // Liège-Guillemins inside the station building): the largest containing outline becomes the landmark.
  {
    const keptIdx = new GridIndex<Candidate>(100);
    for (const c of kept) {
      const b = bboxOf(c.outer);
      keptIdx.insert(c, b.minX, b.minZ, b.maxX, b.maxZ);
    }
    for (const n of ctx.corridor.nodes.values()) {
      const t = n.tags;
      if (!t?.wikidata || !t.name) continue;
      if (!(t.railway === 'station' || t.public_transport === 'station' || t.amenity || t.tourism || t.historic || t.building)) continue;
      const p = frame.toXZ(n.lat, n.lon);
      const hosts = [...keptIdx.query(p[0], p[1], p[0], p[1])].filter((c) => pointInPolygon(p, c.outer, c.holes)).sort((a, b) => area(b.outer) - area(a.outer));
      const host = hosts[0];
      if (!host || host.landmarkId) continue;
      host.landmarkId = `lm-${host.poly.id}`;
      lmInfo.set(host, { name: t.name, altName: t.alt_name ?? t.official_name ?? t.loc_name, wikidata: t.wikidata, kind: host.tags.building && host.tags.building !== 'yes' ? host.tags.building : t.railway ?? t.amenity ?? t.tourism ?? t.historic ?? 'building' });
    }
    // One landmark per wikidata item: outlines sharing an id are grouped under the largest one.
    const byQ = new Map<string, Candidate[]>();
    for (const [c, info] of lmInfo) if (info.wikidata) byQ.set(info.wikidata, [...(byQ.get(info.wikidata) ?? []), c]);
    for (const group of byQ.values()) {
      if (group.length < 2) continue;
      group.sort((a, b) => area(b.outer) - area(a.outer));
      for (const c of group.slice(1)) {
        c.landmarkId = group[0].landmarkId;
        lmInfo.delete(c);
      }
    }
  }

  // Parts → assign to the outline containing their centroid.
  const outlineIdx = new GridIndex<Candidate>(100);
  for (const c of kept) {
    const b = bboxOf(c.outer);
    outlineIdx.insert(c, b.minX, b.minZ, b.maxX, b.maxZ);
  }
  const partsOf = new Map<Candidate, Candidate[]>();
  for (const p of parts) {
    const o = ensureCCW(cleanRing(p.outer));
    if (o.length < 3 || area(o) < 1) continue;
    const c0 = centroid(o);
    const holes = p.holes.map((h) => ensureCW(cleanRing(h))).filter((h) => h.length >= 3);
    const host = [...outlineIdx.query(c0[0], c0[1], c0[0], c0[1])].find((c) => pointInPolygon(c0, c.outer, c.holes));
    if (!host) continue;
    const l = partsOf.get(host) ?? [];
    l.push({ poly: p, tags: p.tags, parent: host, isPart: true, trackDist: polyTrackDist(o), outer: o, holes, landmarkId: host.landmarkId });
    partsOf.set(host, l);
  }
  const emit: Candidate[] = [];
  for (const c of kept) {
    const ps = partsOf.get(c);
    if (ps && ps.length) {
      const cover = ps.reduce((a, p) => a + area(p.outer), 0) / area(c.outer);
      // OSM 3D convention: parts replace the outline when they describe it.
      if (cover >= 0.55) {
        emit.push(...ps);
        continue;
      }
    }
    emit.push(c);
  }

  // POIs (shop / amenity / craft / office nodes) → containing building.
  const emitIdx = new GridIndex<Candidate>(60);
  for (const c of emit) {
    const b = bboxOf(c.outer);
    emitIdx.insert(c, b.minX, b.minZ, b.maxX, b.maxZ);
  }
  const groundUse = new Map<Candidate, { use: string; name?: string; prio: number }>();
  for (const n of ctx.corridor.nodes.values()) {
    const t = n.tags;
    if (!t) continue;
    const key = t.shop ? 'shop' : t.amenity && !/^(bench|waste_basket|bicycle_parking|parking|recycling|post_box|vending_machine|telephone|drinking_water|fountain|clock|parking_entrance|charging_station|motorcycle_parking|bicycle_rental|shelter|toilets|atm)$/.test(t.amenity) ? 'amenity' : t.craft ? 'craft' : t.office ? 'office' : t.tourism === 'hotel' ? 'tourism' : undefined;
    if (!key) continue;
    const p = frame.toXZ(n.lat, n.lon);
    const host = [...emitIdx.query(p[0], p[1], p[0], p[1])].find((c) => pointInPolygon(p, c.outer, c.holes) && !c.isPart);
    const host2 = host ?? [...emitIdx.query(p[0], p[1], p[0], p[1])].find((c) => pointInPolygon(p, c.outer, c.holes));
    if (!host2) continue;
    const prio = (key === 'shop' ? 3 : key === 'amenity' ? 2 : 1) + (t.name ? 1 : 0);
    const prev = groundUse.get(host2);
    if (!prev || prio > prev.prio) groundUse.set(host2, { use: `${key}=${t[key]}`, name: t.name, prio });
  }

  // LiDAR sampling.
  const dsmPts: Vec2[] = [];
  const dtmPts: Vec2[] = [];
  const ranges: { d0: number; d1: number; g0: number; g1: number }[] = [];
  for (const c of emit) {
    const A = area(c.outer);
    const target = Math.max(4, Math.min(12, Math.round(A / 30)));
    const ip = interiorPoints(c.outer, c.holes, target);
    const d0 = dsmPts.length;
    dsmPts.push(...ip);
    const g0 = dtmPts.length;
    // Ground: a few interior points + the outline vertices pushed 1.5 m outwards (street level).
    const gsel = ip.length <= 4 ? ip : [ip[0], ip[Math.floor(ip.length / 3)], ip[Math.floor((2 * ip.length) / 3)], ip[ip.length - 1]];
    dtmPts.push(...gsel);
    ranges.push({ d0, d1: dsmPts.length, g0, g1: dtmPts.length });
  }
  const dsm = await ctx.elev.surface(dsmPts, 'buildings');
  const dtm = await ctx.elev.ground(dtmPts, 'buildings');

  const out: BuildingData[] = [];
  const stats = { lidar: 0, tag: 0, levels: 0, guess: 0 };
  emit.forEach((c, k) => {
    const t = c.tags;
    const parentT = c.parent?.tags ?? {};
    const rg = ranges[k];
    const ip = dsmPts.slice(rg.d0, rg.d1);
    const gp = dtmPts.slice(rg.g0, rg.g1);
    const gh = Array.from(dtm.subarray(rg.g0, rg.g1)).map((h, i) => fixGround(ctx, gp[i], h));
    const ground = planeFit(gp, gh);
    let baseAbs = Math.min(...gh.filter(Number.isFinite));
    if (!Number.isFinite(baseAbs)) baseAbs = ctx.grid.at(...centroid(c.outer));
    const A = area(c.outer);
    const kind = (c.isPart ? (t['building:part'] !== 'yes' ? t['building:part'] : parentT.building) : t.building) ?? 'yes';
    const th = tagHeight(t);
    const minHeight = th.minH;

    let height: number | undefined;
    let roofH = 0;
    let shape: BuildingData['roof']['shape'] | undefined = ROOF_SHAPES[t['roof:shape'] ?? ''];
    let src: BuildingData['heightSource'] = 'guess';

    const top: number[] = [];
    ip.forEach((p, i) => {
      const s = dsm[rg.d0 + i];
      const g = ground(p);
      if (Number.isFinite(s) && Number.isFinite(g) && s - g > 1.8) top.push(s);
    });
    const ok = ip.length > 0 && top.length >= Math.max(1, Math.ceil(ip.length * 0.4));
    if (ok) {
      // Glass / canopy roofs let part of the LiDAR through: use higher quantiles for them.
      const glassy = kind === 'roof' || kind === 'train_station' || /glass/.test(t['roof:material'] ?? '');
      const eavesAbs = quantile(top, top.length >= 6 ? (glassy ? 0.6 : 0.25) : 0.0);
      const topAbs = quantile(top, glassy ? 0.98 : 0.9);
      const span = topAbs - eavesAbs;
      if (shape === 'flat' || (span < 1.3 && !shape)) {
        height = quantile(top, 0.6) - baseAbs;
        shape = 'flat';
      } else if (!shape && span > 8 && !glassy && eavesAbs - baseAbs > 25) {
        // Large spread: a sloping top (e.g. Tour Paradis' oblique cut) on compact footprints, otherwise a
        // complex of mixed heights, which a single prism can only approximate (flat at the 60th percentile).
        if (A < 2500) {
          shape = 'skillion';
          height = eavesAbs - baseAbs;
          roofH = quantile(top, 0.98) - eavesAbs; // the high edge of a sloping top is thin
        } else {
          shape = 'flat';
          height = quantile(top, 0.6) - baseAbs;
        }
      } else {
        if (!shape) shape = A < 450 ? 'gabled' : 'hipped';
        height = eavesAbs - baseAbs;
        // A pitched roof is at most ~half the footprint's short side high; a larger spread means mixed
        // volumes (annexes, courtyards), not a taller roof.
        roofH = th.roofH ?? Math.min(span, 0.5 * Math.sqrt(A), 10);
      }
      src = 'lidar';
    }
    // Sanity: LiDAR vs tags. A building far lower than its tagged height is probably newer than 2022.
    if (src === 'lidar' && th.h !== undefined && height! + roofH < th.h * 0.5) {
      height = undefined;
      src = 'guess';
    }
    if (height === undefined) {
      if (th.h !== undefined) {
        height = th.h;
        src = th.src!;
      } else {
        height = guessHeight(kind, A);
        src = 'guess';
      }
      roofH = th.roofH ?? (shape && shape !== 'flat' ? Math.min(4, Math.sqrt(A) * 0.25) : 0);
      if (!shape) shape = A < 300 && height < 15 ? 'gabled' : 'flat';
      if (shape === 'flat') roofH = 0;
    }
    if (minHeight !== undefined && height <= minHeight) height = minHeight + 0.5;
    height = Math.max(2.2, Math.min(220, height));
    roofH = Math.max(0, Math.min(roofH, 40, height * 1.2));
    if (shape === 'flat') roofH = 0;
    stats[src]++;

    const gu = groundUse.get(c);
    const own = t.shop ? `shop=${t.shop}` : t.amenity ? `amenity=${t.amenity}` : undefined;
    const b: BuildingData = {
      id: c.poly.id,
      footprint: c.outer.map(rv2),
      baseY: r2(baseAbs - ctx.originAlt),
      height: r2(height),
      heightSource: src,
      roof: { shape: shape!, height: r2(roofH) },
      kind,
      trackDist: r2(c.trackDist),
    };
    if (c.holes.length) b.holes = c.holes.map((h) => h.map(rv2));
    if (th.levels !== undefined) b.levels = th.levels;
    if (minHeight !== undefined) b.minHeight = r2(minHeight);
    const rc = t['roof:colour'] ?? parentT['roof:colour'];
    const rm = t['roof:material'] ?? parentT['roof:material'];
    if (rc) b.roof.colour = rc;
    if (rm) b.roof.material = rm;
    const name = t.name ?? (c.isPart ? undefined : undefined);
    if (name) b.name = name;
    const col = t['building:colour'] ?? parentT['building:colour'];
    const mat = t['building:material'] ?? parentT['building:material'];
    if (col) b.colour = col;
    if (mat) b.material = mat;
    if (gu || own) {
      b.groundUse = own ?? gu!.use;
      const sn = t.shop || t.amenity ? t.name : gu?.name;
      if (sn) b.shopName = sn;
    }
    const sd = t.start_date ?? parentT.start_date;
    if (sd) b.startDate = sd;
    if (c.landmarkId) b.landmarkId = c.landmarkId;
    out.push(b);
  });
  console.log(`  buildings: ${out.length} (lidar ${stats.lidar}, tag ${stats.tag}, levels ${stats.levels}, guess ${stats.guess})`);

  // Landmark records (one per landmark; grouped outlines share it).
  const labels = await wikidataLabels([...lmInfo.values()].map((i) => i.wikidata).filter((q): q is string => !!q));
  for (const [c, info] of lmInfo) {
    const cen = centroid(c.outer);
    const myParts = out.filter((b) => b.landmarkId === c.landmarkId);
    const baseY = myParts.length ? Math.min(...myParts.map((b) => b.baseY)) : r2(ctx.grid.at(cen[0], cen[1]) - ctx.originAlt);
    const grouped = kept.filter((k) => k.landmarkId === c.landmarkId).length > 1;
    // Grouped outlines (e.g. the palace wings) take the Wikidata label; otherwise the OSM name.
    const name = (grouped && info.wikidata && labels.get(info.wikidata)) || info.name || (info.wikidata && labels.get(info.wikidata)) || c.poly.id;
    const lm: LandmarkData = { id: c.landmarkId!, name, kind: info.kind, pos: [r2(cen[0]), baseY, r2(cen[1])], outline: c.outer.map(rv2) };
    if (info.wikidata) lm.wikidata = info.wikidata;
    // Alternative name: OSM alt_name / official_name, else the OSM name when the Wikidata label replaced it.
    const alt = info.altName?.split(';')[0] ?? (name !== info.name ? info.name : undefined);
    if (alt && alt !== name) lm.altName = alt;
    // Label buildings with the landmark name when they have none.
    for (const b of myParts) if (!b.name && grouped) b.name = name;
    landmarks.push(lm);
  }
  return { buildings: out, landmarks };
}

/** Self-intersection test for validation. */
export function ringSelfIntersects(r: Vec2[]): boolean {
  const n = r.length;
  for (let i = 0; i < n; i++) {
    const a = r[i];
    const b = r[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = r[j];
      const d = r[(j + 1) % n];
      const d1 = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      const d2 = (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]);
      const d3 = (d[0] - c[0]) * (a[1] - c[1]) - (d[1] - c[1]) * (a[0] - c[0]);
      const d4 = (d[0] - c[0]) * (b[1] - c[1]) - (d[1] - c[1]) * (b[0] - c[0]);
      if (d1 * d2 < 0 && d3 * d4 < 0) return true;
    }
  }
  return false;
}

export { signedAreaCCW };

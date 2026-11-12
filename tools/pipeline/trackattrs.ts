/** Track attributes (heights, surfaces, speed limits, turnouts, street running), stations and crossings. */
import type { TrackSurface, Vec2, Vec3 } from '../../src/core/contracts.ts';
import type { CrossingData, StationData, TrackData } from '../../src/world/schema.ts';
import type { Ctx } from './context.ts';
import { maxspeedKmh, num } from './context.ts';
import { closeOpen, ensureCCW, gaussian1D, GridIndex, median, r2, rv2, segIntersect } from './geom.ts';
import type { OsmIndex, Tags } from './osm.ts';
import type { RoadInternal } from './streets.ts';
import { slug } from './util.ts';
import { curvature3, leftNormal, projectS, spacingProfile, tagsAt, tangents, type SegmentTrack } from './tracks.ts';
import { agreeZones, buildZones, harmoniseProfiles, type ZoneInput } from './speedzones.ts';

type Range<T> = { s0: number; s1: number; v: T };

/** Collapse per-metre values into ranges; ranges shorter than minLen are absorbed by `absorb`. */
function toRanges<T>(vals: T[], cum: number[], minLen: number, absorb: (a: T, prev: T | undefined, next: T | undefined) => T): Range<T>[] {
  let rs: Range<T>[] = [];
  for (let i = 0; i < vals.length; i++) {
    const last = rs[rs.length - 1];
    if (last && last.v === vals[i]) last.s1 = cum[i];
    else rs.push({ s0: last ? last.s1 : cum[i], s1: cum[i], v: vals[i] });
  }
  if (rs.length) rs[rs.length - 1].s1 = cum[cum.length - 1];
  let changed = true;
  while (changed && rs.length > 1) {
    changed = false;
    for (let i = 0; i < rs.length; i++) {
      if (rs[i].s1 - rs[i].s0 >= minLen) continue;
      const v = absorb(rs[i].v, rs[i - 1]?.v, rs[i + 1]?.v);
      if (v !== rs[i].v) {
        rs[i].v = v;
        changed = true;
      }
    }
    const merged: Range<T>[] = [];
    for (const r of rs) {
      const l = merged[merged.length - 1];
      if (l && l.v === r.v) l.s1 = r.s1;
      else merged.push({ ...r });
    }
    if (merged.length !== rs.length) changed = true;
    rs = merged;
    // Guard: if a short range cannot be absorbed (equal neighbours handled above), stop.
    if (!changed) break;
  }
  return rs;
}

function surfaceOf(t: Tags): TrackSurface {
  const s = t['railway:track:surface'] ?? t['track:surface'] ?? t.surface ?? '';
  if (/grass/.test(s)) return 'grass';
  if (/asphalt/.test(s)) return 'asphalt';
  if (/concrete/.test(s)) return 'concrete';
  if (/paving|sett|cobble|paved|stone|brick/.test(s)) return 'paved';
  if (/gravel|ballast|fine_gravel|compacted/.test(s)) return 'ballast';
  if (t.embedded === 'yes' || t.embedded_rails) return 'paved';
  return 'concrete';
}

const MOTOR = /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|service|living_street|busway|road|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$/;

export interface TrackBuild {
  data: TrackData;
  seg: SegmentTrack;
  /** raw per-metre inputs of the speed zones (see `refineSpeedLimits`) */
  speed: ZoneInput;
}

/** Per-metre cell values (cell g = [g, g+1) m) of a per-point profile. */
function toGrid<T>(vals: T[], cum: number[], length: number): T[] {
  const n = Math.max(1, Math.ceil(length));
  const out: T[] = [];
  let j = 0;
  for (let g = 0; g < n; g++) {
    const s = g + 0.5;
    while (j < cum.length - 2 && cum[j + 1] <= s) j++;
    out.push(s - cum[j] > cum[j + 1] - s ? vals[Math.min(vals.length - 1, j + 1)] : vals[j]);
  }
  return out;
}

/** One track's own rail profile (absolute m): DTM every 2 m, trench-filled, robust + smooth. */
export async function ownProfile(ctx: Ctx, seg: SegmentTrack, lineIdx: OsmIndex): Promise<number[]> {
  const pts = seg.pts;
  const n = pts.length;
  const tagAt = (i: number) => tagsAt(lineIdx, seg.raw, seg.rawS[i]);
  // ── Heights: DTM every 2 m, robust + smooth; bridges/tunnels interpolated between their ends.
  const sIdx: number[] = [];
  for (let i = 0; i < n; i += 2) sIdx.push(i);
  if (sIdx[sIdx.length - 1] !== n - 1) sIdx.push(n - 1);
  const hs = await ctx.elev.ground(sIdx.map((i) => pts[i]), seg.id);
  let y = new Array<number>(n).fill(NaN);
  sIdx.forEach((i, k) => (y[i] = hs[k]));
  const structure = pts.map((_, i) => {
    const t = tagAt(i);
    return (t.bridge && t.bridge !== 'no') || (t.tunnel && t.tunnel !== 'no') || t.layer?.startsWith('-') ? 1 : 0;
  });
  // Grow structure mask by 4 m so portals/abutments use clean ground.
  const struct2 = structure.map((_, i) => (structure.slice(Math.max(0, i - 4), i + 5).some((v) => v) ? 1 : 0));
  for (let i = 0; i < n; i++) if (struct2[i]) y[i] = NaN;
  // Linear fill of NaNs.
  const fill = (v: number[]) => {
    const known = v.map((x, i) => (Number.isFinite(x) ? i : -1)).filter((i) => i >= 0);
    if (!known.length) return v.map(() => 0);
    return v.map((x, i) => {
      if (Number.isFinite(x)) return x;
      let a = -1;
      let b = -1;
      for (const k of known) {
        if (k < i) a = k;
        else {
          b = k;
          break;
        }
      }
      if (a < 0) return v[b];
      if (b < 0) return v[a];
      return v[a] + ((v[b] - v[a]) * (i - a)) / (b - a);
    });
  };
  y = fill(y);
  // Fill pits < 61 m wide (2021–22 LiDAR shows open tram-works trenches) and remove bumps < 15 m,
  // then median (11 m) and Gaussian (σ 12 m).
  const co = closeOpen(y, 30, 7);
  const med = co.map((_, i) => median(co.slice(Math.max(0, i - 5), i + 6)));
  const ys = gaussian1D(med, 12);
  return ys;

}

/** Linear interpolation of a per-metre profile at arc-length s. */
function interpAt(v: number[], s: number): number {
  const i = Math.max(0, Math.min(v.length - 2, Math.floor(s)));
  const f = Math.max(0, Math.min(1, s - i));
  return v[i] + (v[i + 1] - v[i]) * f;
}

/** Parallel mask (2–6 m apart, parallel), with gaps < 25 m closed and runs < 30 m dropped. */
function parallelMask(a: Vec2[], b: Vec2[]): { mask: boolean[]; sb: number[] } {
  const sp = spacingProfile(a, b);
  let m = sp.parallel.map((p, i) => p && sp.lat[i] > 2 && sp.lat[i] < 6);
  const runs = (v: boolean[], val: boolean, minLen: number, edgesToo: boolean) => {
    let i = 0;
    while (i < v.length) {
      if (v[i] !== val) {
        i++;
        continue;
      }
      let j = i;
      while (j < v.length && v[j] === val) j++;
      const atEdge = i === 0 || j === v.length;
      if (j - i < minLen && (edgesToo || !atEdge)) for (let k = i; k < j; k++) v[k] = !val;
      i = j;
    }
  };
  runs(m, false, 25, false);
  runs(m, true, 30, true);
  return { mask: m, sb: sp.sb };
}

/**
 * Apply a target profile where `mask` holds and blend back to the track's own profile elsewhere:
 * outside, the offset found at the nearest masked point decays with a smoothstep over `L` metres,
 * so heights and grades stay continuous where the tracks part.
 */
function blendToOwn(own: number[], target: (i: number) => number, mask: boolean[], L = 90): number[] {
  const n = own.length;
  const out = own.slice();
  const prevIdx = new Array<number>(n).fill(-1);
  const nextIdx = new Array<number>(n).fill(-1);
  for (let i = 0, last = -1; i < n; i++) {
    if (mask[i]) last = i;
    prevIdx[i] = last;
  }
  for (let i = n - 1, last = -1; i >= 0; i--) {
    if (mask[i]) last = i;
    nextIdx[i] = last;
  }
  const ss = (x: number) => (x >= 1 ? 0 : 1 - x * x * (3 - 2 * x));
  for (let i = 0; i < n; i++) {
    if (mask[i]) {
      out[i] = target(i);
      continue;
    }
    let d = 0;
    let wsum = 0;
    for (const j of [prevIdx[i], nextIdx[i]]) {
      if (j < 0) continue;
      const w = ss(Math.abs(i - j) / L);
      d += (target(j) - own[j]) * w;
      wsum += w;
    }
    // Two boundaries close by: blend both offsets (weights already ≤ 1 each).
    out[i] = own[i] + (wsum > 1 ? d / wsum : d);
  }
  return out;
}

/**
 * One vertical profile for double track: where the tracks run parallel both rails take the same height
 * (the higher of the two filtered ground profiles — LiDAR errors are pits — lightly smoothed, sampled
 * along main-out and transferred to main-in by nearest-point projection); where they part, each blends
 * smoothly back to its own filtered ground.
 */
export async function railProfiles(ctx: Ctx, out: SegmentTrack, inn: SegmentTrack, lineIdx: OsmIndex): Promise<{ out: number[]; in: number[] }> {
  const oOut = await ownProfile(ctx, out, lineIdx);
  const oIn = await ownProfile(ctx, inn, lineIdx);
  const pOI = parallelMask(out.pts, inn.pts);
  const merged = oOut.map((v, i) => (pOI.mask[i] ? Math.max(v, interpAt(oIn, pOI.sb[i])) : v));
  const shared = gaussian1D(merged, 6);
  const yOut = blendToOwn(oOut, (i) => shared[i], pOI.mask);
  const pIO = parallelMask(inn.pts, out.pts);
  const yIn = blendToOwn(oIn, (i) => interpAt(yOut, pIO.sb[i]), pIO.mask);
  return { out: yOut, in: yIn };
}

export async function buildTrackData(ctx: Ctx, seg: SegmentTrack, lineIdx: OsmIndex, roads: RoadInternal[], yAbs: number[]): Promise<TrackBuild> {
  const pts = seg.pts;
  const cum = seg.cum;
  const n = pts.length;
  const tagAt = (i: number) => tagsAt(lineIdx, seg.raw, seg.rawS[i]);

  const points: Vec3[] = pts.map((p, i) => [r2(p[0]), r2(yAbs[i] - ctx.originAlt), r2(p[1])]);

  // ── Surfaces.
  const surfVals = pts.map((_, i) => surfaceOf(tagAt(i)));
  const surfaces = toRanges(surfVals, cum, 8, (v, a, b) => a ?? b ?? v).map((r) => ({ s0: r2(r.s0), s1: r2(r.s1), kind: r.v }));

  // ── Street running: parallel motor-road centreline within half its width.
  // Shared with road traffic: motor roads, and pedestrian streets open to buses/taxis (psv).
  const yes = (v?: string) => v === 'yes' || v === 'designated' || v === 'permissive';
  const motor = roads.filter(
    (r) => !r.tunnel && !r.bridge && (MOTOR.test(r.kind) || (r.kind === 'pedestrian' && (yes(r.tags.bus) || yes(r.tags.psv) || yes(r.tags.motor_vehicle) || yes(r.tags.taxi)))),
  );
  const segIdx = new GridIndex<{ a: Vec2; b: Vec2; r: RoadInternal }>(30);
  for (const r of motor)
    for (let i = 1; i < r.xz.length; i++) {
      const a = r.xz[i - 1];
      const b = r.xz[i];
      segIdx.insert({ a, b, r }, Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]));
    }
  const tg = tangents(pts);
  const sr = pts.map((p, i) => {
    const t = tagAt(i);
    if (t.embedded === 'yes' && t.psv !== 'no') return 1;
    // Rails embedded in setts / asphalt (not a grass or slab reservation): the paved zone is open to
    // buses, taxis, deliveries (OSM maps these as pedestrian zones, not as roads on the tracks).
    if (surfVals[i] === 'paved' || surfVals[i] === 'asphalt') return 1;
    for (const { a, b, r } of segIdx.query(p[0] - 8, p[1] - 8, p[0] + 8, p[1] + 8)) {
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const L = Math.hypot(dx, dz) || 1;
      const cos = Math.abs((dx * tg[i][0] + dz * tg[i][1]) / L);
      if (cos < Math.cos((25 * Math.PI) / 180)) continue;
      const u = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (L * L)));
      const d = Math.hypot(p[0] - (a[0] + u * dx), p[1] - (a[1] + u * dz));
      if (d <= r.width / 2 + 0.3) return 1;
    }
    return 0;
  });
  const srR = toRanges(sr, cum, 20, (v, a, b) => (a === undefined && b === undefined ? v : (a ?? b)!)).filter((r) => r.v === 1);
  const streetRunning = srR.map((r) => ({ s0: r2(r.s0), s1: r2(r.s1) }));

  // ── Speed limits: tags (or defaults), capped by curvature (a_lat ≤ 0.9 m/s²). The raw per-metre profile (it mirrors the
  // per-way OSM tags, so it flip-flops 40/50 every 50-100 m) is cut into realistic zones by `refineSpeedLimits` once both tracks
  // exist; `speedLimits` below is the unrefined fallback.
  const k = gaussian1D(curvature3(pts, 4).map(Math.abs), 3);
  const baseKmh: number[] = [];
  const curveKmh: number[] = [];
  const speeds = pts.map((_, i) => {
    const t = tagAt(i);
    const street = sr[i] === 1;
    let v = maxspeedKmh(t) ?? (street ? 30 : surfVals[i] === 'grass' ? 50 : 40);
    baseKmh.push(v);
    const R = 1 / Math.max(1e-6, k[i]);
    const cap = Math.sqrt(0.9 * R) * 3.6;
    // Curve limits use the usual tram signboard steps.
    curveKmh.push(Infinity);
    if (cap < v) {
      v = [10, 15, 20, 25, 30, 40, 50].filter((x) => x <= Math.max(10, cap)).pop()!;
      curveKmh[i] = v;
    }
    return v;
  });
  // A limit applies from the start of the curve: take the minimum over the next 10 m.
  const speedsLook = speeds.map((_, i) => Math.min(...speeds.slice(i, Math.min(n, i + 11))));
  const speedLimits = toRanges(speedsLook, cum, 30, (v, a, b) => Math.min(v, a ?? Infinity, b ?? Infinity)).map((r) => ({ s0: r2(r.s0), s1: r2(r.s1), kmh: r.v }));
  const length = cum[cum.length - 1];
  const inStreet = (g: number) => streetRunning.some((r) => g + 0.5 >= r.s0 && g + 0.5 <= r.s1);
  const speed: ZoneInput = {
    length,
    base: toGrid(baseKmh, cum, length),
    curve: toGrid(curveKmh, cum, length),
    street: Array.from({ length: Math.max(1, Math.ceil(length)) }, (_, g) => (inStreet(g) ? 1 : 0)),
    platforms: platformExtents(ctx, seg, lineIdx),
  };

  // ── Turnouts: route nodes shared with other tram ways, or tagged railway=switch.
  const wayCount = new Map<number, number>();
  for (const w of ctx.corridor.ways.values()) {
    if (w.tags?.railway !== 'tram') continue;
    w.nodes.forEach((id, j) => {
      const inner = j > 0 && j < w.nodes.length - 1 ? 2 : 1;
      wayCount.set(id, (wayCount.get(id) ?? 0) + inner);
    });
  }
  const points_s: number[] = [];
  seg.raw.nodeIds.forEach((id, vi) => {
    const s = seg.raw.s[vi];
    if (s < seg.rawS0 || s > seg.rawS1) return;
    const nd = ctx.corridor.nodes.get(id) ?? lineIdx.nodes.get(id);
    const isSwitch = nd?.tags?.railway === 'switch' || (wayCount.get(id) ?? 0) >= 3;
    if (!isSwitch || !nd) return;
    const p = ctx.frame.toXZ(nd.lat, nd.lon);
    const pr = projectS(pts, cum, p);
    if (pr.d < 4 && !points_s.some((q) => Math.abs(q - pr.s) < 3)) points_s.push(r2(pr.s));
  });
  points_s.sort((a, b) => a - b);

  // ── Overhead wire: OSM electrified=contact_line (or voltage/frequency present) vs electrified=no.
  const wired = pts.map((_, i) => {
    const t = tagAt(i);
    if (t.electrified) return t.electrified !== 'no' && t.electrified !== 'battery' ? 1 : 0;
    return 1; // untagged: assume wired (schema default)
  });
  const catenary = toRanges(wired, cum, 10, (v, a, b) => (a ?? b ?? v)).filter((r) => r.v === 1).map((r) => ({ s0: r2(r.s0), s1: r2(r.s1) }));

  return {
    data: { id: seg.id, points, surfaces, speedLimits, points_s, streetRunning, catenary },
    seg,
    speed,
  };
}

/** Platform extents (arc-length ranges) of every stop on a track, as the stations are built below. */
function platformExtents(ctx: Ctx, seg: SegmentTrack, lineIdx: OsmIndex): { s0: number; s1: number }[] {
  const out: { s0: number; s1: number }[] = [];
  for (const stop of seg.raw.stops) {
    if (stop.s < seg.rawS0 - 1 || stop.s > seg.rawS1 + 1) continue;
    const node = lineIdx.nodes.get(stop.nodeId);
    if (!node) continue;
    const pr0 = projectS(seg.pts, seg.cum, ctx.frame.toXZ(node.lat, node.lon));
    let s0 = pr0.s - 22;
    let s1 = pr0.s + 22;
    const pw = stop.platformWay ? lineIdx.ways.get(stop.platformWay) : undefined;
    if (pw) {
      const pp = lineIdx.wayXZ(pw, ctx.frame).map((p) => projectS(seg.pts, seg.cum, p, { s0: pr0.s - 150, s1: pr0.s + 150 }));
      s0 = Math.min(...pp.map((r) => r.s));
      s1 = Math.max(...pp.map((r) => r.s));
    }
    out.push({ s0, s1 });
  }
  return out;
}

/**
 * Cut the raw speed profiles of the tracks into zones (see speedzones.ts) and store them as `speedLimits`. Where the tracks run
 * side by side the profiles are first made to agree, so both directions show the same limit at the same place.
 */
export function refineSpeedLimits(tracks: TrackBuild[]): void {
  let maps: [number[], number[]] | null = null;
  if (tracks.length === 2) {
    const [a, b] = tracks;
    const mapOf = (x: TrackBuild, y: TrackBuild): number[] => {
      const sp = spacingProfile(x.seg.pts, y.seg.pts);
      const m = toGrid(
        sp.parallel.map((v, i) => (v ? Math.floor(sp.sb[i]) : -1)),
        x.seg.cum,
        x.speed.length,
      );
      return m.map((j) => (j >= y.speed.base.length ? y.speed.base.length - 1 : j));
    };
    maps = [mapOf(a, b), mapOf(b, a)];
    harmoniseProfiles(a.speed, b.speed, maps[0], maps[1]);
  }
  let zones = tracks.map((t) => buildZones(t.speed));
  if (maps !== null) zones = agreeZones(zones[0], tracks[0].speed.length, zones[1], tracks[1].speed.length, maps[0], maps[1]);
  tracks.forEach((t, i) => {
    t.data.speedLimits = zones[i].map((z) => ({ s0: r2(z.s0), s1: r2(z.s1), kmh: z.kmh }));
  });
}

// ───────────── Stations ─────────────

export function buildStations(ctx: Ctx, lineIdx: OsmIndex, tracks: TrackBuild[], from: string, to: string): StationData[] {
  const out = tracks.find((t) => t.seg.id === 'main-out')!;
  const i0 = out.seg.raw.stops.findIndex((s) => s.name === from);
  const i1 = out.seg.raw.stops.findIndex((s) => s.name === to);
  const names = out.seg.raw.stops.slice(i0, i1 + 1).map((s) => s.name);
  const stations: StationData[] = [];
  for (const name of names) {
    const st: StationData = { id: slug(name), name, platforms: [] };
    for (const tb of tracks) {
      const stop = tb.seg.raw.stops.find((s) => s.name === name && s.s >= tb.seg.rawS0 - 1 && s.s <= tb.seg.rawS1 + 1);
      if (!stop) continue;
      const pts = tb.seg.pts;
      const cum = tb.seg.cum;
      const stopNode = lineIdx.nodes.get(stop.nodeId)!;
      const stopProj = projectS(pts, cum, ctx.frame.toXZ(stopNode.lat, stopNode.lon));
      const pw = stop.platformWay ? lineIdx.ways.get(stop.platformWay) : undefined;
      let s0 = stopProj.s - 22;
      let s1 = stopProj.s + 22;
      let lat = 3;
      let width = 3;
      if (pw) {
        const pp = lineIdx.wayXZ(pw, ctx.frame);
        const pr = pp.map((p) => projectS(pts, cum, p, { s0: stopProj.s - 150, s1: stopProj.s + 150 }));
        s0 = Math.min(...pr.map((r) => r.s));
        s1 = Math.max(...pr.map((r) => r.s));
        lat = median(pr.map((r) => r.lat));
        const closed = pw.nodes[0] === pw.nodes[pw.nodes.length - 1];
        width = num(pw.tags?.width) ?? (closed ? Math.max(2, Math.min(6, (Math.max(...pr.map((r) => Math.abs(r.lat))) - Math.min(...pr.map((r) => Math.abs(r.lat)))) || 3)) : 3);
      }
      const side: 'left' | 'right' = lat >= 0 ? 'left' : 'right';
      const sign = side === 'left' ? 1 : -1;
      const edge = 1.4; // platform edge from the track centreline (2.65 m car + gap)
      const tg = tangents(pts);
      const iA = Math.max(0, Math.floor(s0));
      const iB = Math.min(pts.length - 1, Math.ceil(s1));
      const near: Vec2[] = [];
      const far: Vec2[] = [];
      for (let i = iA; i <= iB; i++) {
        const nn = leftNormal(tg[i][0], tg[i][1]);
        near.push([pts[i][0] + nn[0] * edge * sign, pts[i][1] + nn[1] * edge * sign]);
        far.push([pts[i][0] + nn[0] * (edge + width) * sign, pts[i][1] + nn[1] * (edge + width) * sign]);
      }
      const poly = ensureCCW([...near, ...far.reverse()]);
      const len = s1 - s0;
      // Nose stop: head of the platform in the running direction (45.4 m Urbos).
      const stopS = len >= 44 ? s1 - 0.5 : Math.max(stopProj.s, s1);
      st.platforms.push({
        trackId: tb.seg.id,
        stopS: r2(Math.min(cum[cum.length - 1], stopS)),
        side,
        polygon: poly.map(rv2),
        height: r2(num(pw?.tags?.height) ?? 0.3),
      });
    }
    stations.push(st);
  }
  return stations;
}

// ───────────── Crossings ─────────────

export function buildCrossings(ctx: Ctx, tracks: TrackBuild[], roads: RoadInternal[]): CrossingData[] {
  const out: CrossingData[] = [];
  // Signal nodes (on roads) for signalisation tests.
  const sig: Vec2[] = [];
  for (const nd of ctx.corridor.nodes.values()) {
    const t = nd.tags;
    if (!t) continue;
    if (t.highway === 'traffic_signals' || t.crossing === 'traffic_signals' || t['crossing:signals'] === 'yes' || t.crossing_ref === 'pelican' || t.railway === 'signal')
      sig.push(ctx.frame.toXZ(nd.lat, nd.lon));
  }
  const sigIdx = new GridIndex<Vec2>(30);
  for (const p of sig) sigIdx.insert(p, p[0], p[1], p[0], p[1]);
  for (const tb of tracks) {
    const pts = tb.seg.pts;
    const cum = tb.seg.cum;
    const idx = new GridIndex<number>(25);
    for (let i = 1; i < pts.length; i++)
      idx.insert(i, Math.min(pts[i - 1][0], pts[i][0]), Math.min(pts[i - 1][1], pts[i][1]), Math.max(pts[i - 1][0], pts[i][0]), Math.max(pts[i - 1][1], pts[i][1]));
    const found: CrossingData[] = [];
    for (const r of roads) {
      if (r.tunnel || r.bridge) continue;
      for (let j = 1; j < r.xz.length; j++) {
        const c = r.xz[j - 1];
        const d = r.xz[j];
        for (const i of idx.query(Math.min(c[0], d[0]), Math.min(c[1], d[1]), Math.max(c[0], d[0]), Math.max(c[1], d[1]))) {
          const a = pts[i - 1];
          const b = pts[i];
          const x = segIntersect(a, b, c, d);
          if (!x) continue;
          const tx = b[0] - a[0];
          const tz = b[1] - a[1];
          const rx = d[0] - c[0];
          const rz = d[1] - c[1];
          const cos = Math.abs(tx * rx + tz * rz) / (Math.hypot(tx, tz) * Math.hypot(rx, rz) || 1);
          if (cos > Math.cos((20 * Math.PI) / 180)) continue; // running along, not across
          const s = cum[i - 1] + x.t * (cum[i] - cum[i - 1]);
          const kind: CrossingData['kind'] = MOTOR.test(r.kind) ? 'road' : r.kind === 'cycleway' ? 'cycle' : 'pedestrian';
          const p: Vec2 = [a[0] + x.t * tx, a[1] + x.t * tz];
          const R = kind === 'road' ? 30 : 10;
          const signalised = [...sigIdx.query(p[0] - R, p[1] - R, p[0] + R, p[1] + R)].some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) <= R);
          if (found.some((f) => f.roadId === r.id && Math.abs(f.s - s) < 4)) continue;
          found.push({ id: `${tb.seg.id}-x${found.length}`, kind, trackId: tb.seg.id, s: r2(s), roadId: r.id, signalised, width: r.width });
        }
      }
    }
    found.sort((p, q) => p.s - q.s);
    found.forEach((f, k) => (f.id = `${tb.seg.id}-x${k}`));
    for (const f of found) if (f.kind !== 'road') delete f.roadId;
    out.push(...found);
  }
  return out;
}

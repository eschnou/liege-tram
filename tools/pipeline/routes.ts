/** Line route relations → raw routes → smoothed segment tracks. */
import type { Config } from './config.ts';
import { overpass } from './fetch.ts';
import { LocalFrame } from './geo.ts';
import { OsmIndex, type OsmRelation, type OsmResponse } from './osm.ts';
import { buildSegmentTrack, equaliseSpacing, finaliseTrack, stitchRoute, type RawRoute, type SegmentTrack } from './tracks.ts';

export async function fetchLine(cfg: Config): Promise<OsmIndex> {
  const ids = cfg.lineRelations.join(',');
  const q = `[out:json][timeout:300];rel(id:${ids})->.r;.r out body;way(r.r);out body geom;node(r.r);out body;`;
  return new OsmIndex().add(await overpass<OsmResponse>('line-routes', q));
}

function stopIndex(idx: OsmIndex, rel: OsmRelation, name: string): number {
  const stops = rel.members.filter((m) => m.type === 'node' && m.role.startsWith('stop'));
  return stops.findIndex((m) => idx.nodes.get(m.ref)?.tags?.name === name);
}

/** Choose the route relations for both directions of the segment. */
export function chooseRelations(idx: OsmIndex, cfg: Config): { out: OsmRelation; in: OsmRelation } {
  const cands = cfg.lineRelations.map((id) => idx.rels.get(id)).filter((r): r is OsmRelation => !!r);
  const score = (r: OsmRelation, a: string, b: string) => {
    const ia = stopIndex(idx, r, a);
    const ib = stopIndex(idx, r, b);
    if (ia < 0 || ib < 0 || ib <= ia) return -Infinity;
    // Prefer everyday routes over deviations, then the order given in the config.
    const deviated = /deviat|dévi/i.test(r.tags?.description ?? '') ? 1 : 0;
    return -deviated * 100 - cfg.lineRelations.indexOf(r.id);
  };
  const pick = (a: string, b: string, forced?: number) => {
    if (forced) {
      const r = idx.rels.get(forced);
      if (!r) throw new Error(`relation ${forced} not in line data`);
      return r;
    }
    const best = cands.map((r) => ({ r, s: score(r, a, b) })).filter((x) => x.s > -Infinity).sort((x, y) => y.s - x.s)[0];
    if (!best) throw new Error(`no route relation serves ${a} → ${b}`);
    return best.r;
  };
  return { out: pick(cfg.from, cfg.to, cfg.outRel), in: pick(cfg.to, cfg.from, cfg.inRel) };
}

export interface SegmentResult {
  frame: LocalFrame;
  origin: { lat: number; lon: number };
  out: SegmentTrack;
  in: SegmentTrack;
  rawOut: RawRoute;
  rawIn: RawRoute;
  relOut: OsmRelation;
  relIn: OsmRelation;
  spacingBefore: number[];
  spacingAfter: number[];
}

export function buildSegment(idx: OsmIndex, cfg: Config): SegmentResult {
  const rels = chooseRelations(idx, cfg);
  console.log(`  main-out: r${rels.out.id} ${rels.out.tags?.name}`);
  console.log(`  main-in:  r${rels.in.id} ${rels.in.tags?.name}`);
  // Origin: the from-station stop position on the main-out track.
  const stopOut = rels.out.members.find((m) => m.type === 'node' && m.role.startsWith('stop') && idx.nodes.get(m.ref)?.tags?.name === cfg.from)!;
  const on = idx.nodes.get(stopOut.ref)!;
  const frame = new LocalFrame(on.lat, on.lon);
  const rawOut = stitchRoute(idx, rels.out, frame);
  const rawIn = stitchRoute(idx, rels.in, frame);
  const sOf = (r: RawRoute, n: string) => {
    const st = r.stops.find((s) => s.name === n);
    if (!st) throw new Error(`stop ${n} not on r${r.relId}`);
    return st.s;
  };
  const out0 = buildSegmentTrack('main-out', rawOut, sOf(rawOut, cfg.from) - cfg.runout, sOf(rawOut, cfg.to) + cfg.runout, cfg.smoothSigma);
  const in0 = buildSegmentTrack('main-in', rawIn, sOf(rawIn, cfg.to) - cfg.runout, sOf(rawIn, cfg.from) + cfg.runout, cfg.smoothSigma);
  const eq = equaliseSpacing(out0.pts, in0.pts);
  out0.pts = eq.a;
  in0.pts = eq.b;
  finaliseTrack(out0);
  finaliseTrack(in0);
  return { frame, origin: { lat: on.lat, lon: on.lon }, out: out0, in: in0, rawOut, rawIn, relOut: rels.out, relIn: rels.in, spacingBefore: eq.before, spacingAfter: eq.after };
}

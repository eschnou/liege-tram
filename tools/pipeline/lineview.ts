/** Whole-line overview (line.json). */
import type { Vec2 } from '../../src/core/contracts.ts';
import type { LineOverview, LineRoute, LineStation } from '../../src/world/line.ts';
import type { LocalFrame } from './geo.ts';
import { rv2, simplify } from './geom.ts';
import type { OsmIndex } from './osm.ts';
import { stitchRoute } from './tracks.ts';
import { slug } from './util.ts';

export function buildLineOverview(
  idx: OsmIndex,
  frame: LocalFrame,
  relIds: number[],
  origin: LineOverview['origin'],
  segFrom: string,
  segTo: string,
  segNames: string[],
): LineOverview {
  const routes: LineRoute[] = [];
  const stPos = new Map<string, { name: string; pts: Vec2[]; routes: Set<string>; order: number }>();
  let order = 0;
  for (const id of relIds) {
    const rel = idx.rels.get(id);
    if (!rel) continue;
    const raw = stitchRoute(idx, rel, frame);
    const rid = `r${id}`;
    const stops = raw.stops.map((s) => {
      const sid = slug(s.name);
      const n = idx.nodes.get(s.nodeId)!;
      let e = stPos.get(sid);
      if (!e) stPos.set(sid, (e = { name: s.name, pts: [], routes: new Set(), order: order++ }));
      e.pts.push(frame.toXZ(n.lat, n.lon));
      e.routes.add(rid);
      return { stationId: sid, s: Math.round(s.s * 10) / 10 };
    });
    routes.push({
      id: rid,
      name: rel.tags?.name ?? rid,
      from: rel.tags?.from ?? '',
      to: rel.tags?.to ?? '',
      deviation: /deviat|dévi/i.test(rel.tags?.description ?? ''),
      length: Math.round(raw.s[raw.s.length - 1] * 10) / 10,
      polyline: simplify(raw.pts, 0.5).map(rv2),
      stops,
    });
  }
  const stations: LineStation[] = [...stPos.entries()]
    .sort((a, b) => a[1].order - b[1].order)
    .map(([id, e]) => ({
      id,
      name: e.name,
      pos: rv2([e.pts.reduce((a, p) => a + p[0], 0) / e.pts.length, e.pts.reduce((a, p) => a + p[1], 0) / e.pts.length]),
      routes: [...e.routes],
      inSegment: segNames.includes(e.name),
    }));
  // Branches from the everyday routes: trunk = stops common to both termini routes.
  const everyday = routes.filter((r) => !r.deviation);
  const toCor = everyday.find((r) => /Coronmeuse/.test(r.to) && /Standard/.test(r.from));
  const toExpo = everyday.find((r) => /Expo/.test(r.to) && /Standard/.test(r.from));
  const branches: LineOverview['branches'] = [];
  if (toCor && toExpo) {
    const a = toCor.stops.map((s) => s.stationId);
    const b = toExpo.stops.map((s) => s.stationId);
    let k = 0;
    while (k < a.length && a[k] === b[k]) k++;
    branches.push({ id: 'trunk', name: `${stations.find((s) => s.id === a[0])?.name} – ${stations.find((s) => s.id === a[k - 1])?.name}`, stationIds: a.slice(0, k) });
    branches.push({ id: 'coronmeuse', name: 'Branche Coronmeuse', stationIds: a.slice(k - 1) });
    branches.push({ id: 'liege-expo', name: 'Branche Liège Expo', stationIds: b.slice(k - 1) });
  }
  const first = idx.rels.get(relIds[0]);
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    ref: first?.tags?.ref ?? 'T1',
    colour: first?.tags?.colour ?? '#D50911',
    origin,
    segment: { from: slug(segFrom), to: slug(segTo) },
    stations,
    routes,
    branches,
  };
}

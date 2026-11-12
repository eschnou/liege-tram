/** Corridor OSM extracts (Overpass, cached). */
import type { Vec2 } from '../../src/core/contracts.ts';
import { cachedFetch, isCached, overpass, overpassCached } from './fetch.ts';
import type { LocalFrame } from './geo.ts';
import { bboxOf } from './geom.ts';
import { OsmIndex, type OsmResponse } from './osm.ts';

export interface LLBox {
  s: number;
  w: number;
  n: number;
  e: number;
}

export function llBox(frame: LocalFrame, pts: Vec2[], margin: number): LLBox {
  const b = bboxOf(pts);
  const corners: Vec2[] = [
    [b.minX - margin, b.minZ - margin],
    [b.maxX + margin, b.minZ - margin],
    [b.minX - margin, b.maxZ + margin],
    [b.maxX + margin, b.maxZ + margin],
  ];
  const ll = corners.map((c) => frame.toLatLon(c[0], c[1]));
  const r = (v: number) => Math.round(v * 1e5) / 1e5;
  return {
    s: r(Math.min(...ll.map((p) => p.lat))),
    n: r(Math.max(...ll.map((p) => p.lat))),
    w: r(Math.min(...ll.map((p) => p.lon))),
    e: r(Math.max(...ll.map((p) => p.lon))),
  };
}

const bb = (b: LLBox) => `${b.s},${b.w},${b.n},${b.e}`;

/** Split a box into tiles of at most `deg` degrees (keeps each Overpass query light). */
export function tiles(box: LLBox, dLat = 0.012, dLon = 0.018): LLBox[] {
  const out: LLBox[] = [];
  const nLat = Math.max(1, Math.ceil((box.n - box.s) / dLat));
  const nLon = Math.max(1, Math.ceil((box.e - box.w) / dLon));
  const r = (v: number) => Math.round(v * 1e5) / 1e5;
  for (let i = 0; i < nLat; i++)
    for (let j = 0; j < nLon; j++)
      out.push({
        s: r(box.s + ((box.n - box.s) * i) / nLat),
        n: r(box.s + ((box.n - box.s) * (i + 1)) / nLat),
        w: r(box.w + ((box.e - box.w) * j) / nLon),
        e: r(box.w + ((box.e - box.w) * (j + 1)) / nLon),
      });
  return out;
}

type QueryFor = (b: LLBox) => string;

/**
 * Fetch a box tile by tile. A tile that fails on every mirror is split into four sub-tiles (busy public
 * Overpass servers time out on heavy tiles but answer small ones), down to `maxDepth` levels.
 */
async function fetchTiled(idx: OsmIndex, name: string, box: LLBox, q: QueryFor, depth = 0, maxDepth = 3, apiFallback = true): Promise<void> {
  const query = q(box);
  const key = `${name}`;
  if (overpassCached(key, query) || depth >= maxDepth) {
    idx.add(await overpass<OsmResponse>(key, query));
    return;
  }
  try {
    const apiCached = isCached(`osmapi-${name}`, `${OSM_API}/map.json?bbox=${box.w},${box.s},${box.e},${box.n}`, {}, 'json');
    if ((overpassDown || apiCached) && apiFallback && osmApiFallback) throw new Error('overpass down');
    idx.add(await overpass<OsmResponse>(key, query, 2));
  } catch {
    overpassDown = true;
    if (!osmApiFallback || !apiFallback) throw new Error(`overpass ${name} failed`);
    console.warn(`  Overpass unavailable for ${name}: falling back to the OSM API map call`);
    await osmApiTile(idx, name, box);
  }
}

/** When true, tiles Overpass cannot serve are fetched from the main OSM API (api/0.6/map.json). */
export let osmApiFallback = true;
export function setOsmApiFallback(v: boolean) {
  osmApiFallback = v;
}

export let skylineMissing = 0;
/** Set after a tile failed on every Overpass mirror: remaining corridor tiles go to the OSM API directly. */
let overpassDown = false;

const OSM_API = 'https://api.openstreetmap.org/api/0.6';

/** OSM API map call for a box (split on the 50 000-node limit), then complete multipolygon relations. */
async function osmApiTile(idx: OsmIndex, name: string, box: LLBox, depth = 0): Promise<void> {
  const url = `${OSM_API}/map.json?bbox=${box.w},${box.s},${box.e},${box.n}`;
  let resp: OsmResponse;
  try {
    const buf = await cachedFetch(`osmapi-${name}`, url, { timeoutMs: 180_000, retries: 3 }, 'json');
    resp = JSON.parse(buf.toString('utf8')) as OsmResponse;
  } catch (e) {
    if (depth < 3 && /HTTP 400|HTTP 509/.test(String(e))) {
      const subs = tiles(box, (box.n - box.s) / 2 + 1e-9, (box.e - box.w) / 2 + 1e-9);
      for (let k = 0; k < subs.length; k++) await osmApiTile(idx, `${name}.${k + 1}`, subs[k], depth + 1);
      return;
    }
    throw e;
  }
  idx.add(resp);
  // Multipolygon relations come back with members outside the box missing: fetch them in full.
  for (const e of resp.elements) {
    if (e.type !== 'relation') continue;
    const t = e.tags ?? {};
    if (t.type !== 'multipolygon' && t.type !== 'building') continue;
    if (!(t.building || t['building:part'] || t.landuse || t.natural || t.leisure || t.amenity || t.place || t.highway || t['area:highway'] || t.waterway || t.man_made)) continue;
    if (e.members.every((m) => m.type !== 'way' || idx.ways.has(m.ref))) continue;
    const full = await cachedFetch(`osmapi-rel${e.id}`, `${OSM_API}/relation/${e.id}/full.json`, { timeoutMs: 120_000, retries: 3 }, 'json');
    idx.add(JSON.parse(full.toString('utf8')) as OsmResponse);
  }
}

const corridorQuery: QueryFor = (b) => `[out:json][timeout:600][maxsize:1000000000][bbox:${bb(b)}];
(
  node(if:count_tags()>0);
  way;
);
out body geom;
rel[type~"^(multipolygon|building)$"];
out body geom;`;

/**
 * Skyline (beyond the corridor): only buildings / parts carrying a height or level count — a light query
 * that busy Overpass servers still answer. Untagged tall buildings out there are missed.
 */
const skylineQuery: QueryFor = (b) => `[out:json][timeout:600][maxsize:1000000000][bbox:${bb(b)}];
(
  way[building][~"^(height|building:levels)$"~"."];
  way["building:part"][~"^(height|building:levels)$"~"."];
);
out body geom;
rel[building][type=multipolygon][~"^(height|building:levels)$"~"."];
out body geom;`;

/** Everything tagged in the detailed corridor (queried tile by tile). */
export async function fetchCorridor(box: LLBox): Promise<OsmIndex> {
  const idx = new OsmIndex();
  const ts = tiles(box);
  for (let k = 0; k < ts.length; k++) await fetchTiled(idx, `corridor-${k + 1}of${ts.length}`, ts[k], corridorQuery);
  return idx;
}

/**
 * Buildings with height/level tags in the wider skyline box: one light query, a single round over the
 * mirrors. If every mirror fails the skyline ring is skipped (warned, not cached), so the build stays
 * bounded; the next run retries.
 */
export async function fetchSkyline(box: LLBox): Promise<OsmIndex> {
  const idx = new OsmIndex();
  try {
    idx.add(await overpass<OsmResponse>('skyline', skylineQuery(box), 1));
  } catch (e) {
    console.warn(`  !! skyline query failed on every Overpass mirror: tall buildings beyond the corridor are missing this run`);
    skylineMissing = 1;
  }
  return idx;
}

/** All tram tracks over the whole line (branches, depots) for the overview. */
export async function fetchTramWays(box: LLBox): Promise<OsmIndex> {
  const q = `[out:json][timeout:300][bbox:${bb(box)}];
way[railway=tram];
out body geom;
node[railway~"^(tram_stop|switch|railway_crossing|tram_crossing|tram_level_crossing)$"];
out body;`;
  return new OsmIndex().add(await overpass<OsmResponse>('tramways', q));
}

/**
 * Open street-level imagery along the line: Panoramax (https://panoramax.xyz, images CC BY-SA 4.0), STAC search API.
 * Only metadata is fetched here; full images are downloaded on demand by `loadPano` and kept in the cache.
 *
 * A pano is usable when it is a 360° equirectangular photo taken close to the track after the tram works ended.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';
import { CACHE, type SurveyWorld } from './world.ts';

const API = 'https://api.panoramax.xyz/api/search';
/** The line opened in April 2025: earlier photos show the building site (hoardings, trenches). */
export const MIN_DATE = '2025-04-01';

export interface Pano {
  id: string;
  seq: string;
  date: string;
  x: number;
  z: number;
  /** Ground height at the camera position. */
  gy: number;
  /** Azimuth of the image centre, degrees clockwise from north. */
  azimuth: number;
  /** Arc-length of the nearest point of main-out, and distance to it. */
  s: number;
  trackDist: number;
  hd: string;
  sd: string;
  author: string;
  w: number;
  h: number;
}

interface StacItem {
  id: string;
  collection: string;
  geometry: { coordinates: [number, number] };
  properties: Record<string, unknown> & { datetime?: string; 'view:azimuth'?: number; exif?: Record<string, string> };
  assets: Record<string, { href: string }>;
  providers?: { name: string }[];
}

export async function listPanos(w: SurveyWorld, opts: { refresh?: boolean; maxTrackDist?: number } = {}): Promise<Pano[]> {
  mkdirSync(CACHE, { recursive: true });
  const file = `${CACHE}/items.json`;
  let items: StacItem[];
  if (existsSync(file) && !opts.refresh) items = JSON.parse(readFileSync(file, 'utf8')) as StacItem[];
  else {
    // cells of ~350 m along the track bbox (the API caps a page; small cells keep every answer complete)
    const b = w.world.meta.bbox;
    const seen = new Map<string, StacItem>();
    const CELL = 350;
    const trackPts: number[][] = [];
    for (const t of w.tracks) for (let s = 0; s <= t.length; s += 20) trackPts.push([t.sample(s).pos[0], t.sample(s).pos[2]]);
    for (let x = b.minX; x < b.maxX; x += CELL)
      for (let z = b.minZ; z < b.maxZ; z += CELL) {
        if (!trackPts.some((p) => p[0] > x - 60 && p[0] < x + CELL + 60 && p[1] > z - 60 && p[1] < z + CELL + 60)) continue;
        const sw = w.frame.toLatLon(x, z + CELL), ne = w.frame.toLatLon(x + CELL, z);
        const url = `${API}?bbox=${sw.lon.toFixed(6)},${sw.lat.toFixed(6)},${ne.lon.toFixed(6)},${ne.lat.toFixed(6)}&limit=10000`;
        const res = await fetch(url, { headers: { 'User-Agent': 'facade-survey' } });
        if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
        const page = (await res.json()) as { features: StacItem[] };
        for (const f of page.features) seen.set(f.id, f);
        console.log(`  cell ${x.toFixed(0)},${z.toFixed(0)}: ${page.features.length} items`);
      }
    items = [...seen.values()];
    writeFileSync(file, JSON.stringify(items));
  }
  const maxD = opts.maxTrackDist ?? 30;
  const out: Pano[] = [];
  for (const it of items) {
    const p = it.properties;
    const io = p['pers:interior_orientation'] as { field_of_view?: number; sensor_array_dimensions?: number[] } | undefined;
    if (io?.field_of_view !== 360) continue;
    const date = String(p.datetime ?? '');
    if (date < MIN_DATE) continue;
    if (typeof p['view:azimuth'] !== 'number') continue;
    const [x, z] = w.frame.toXZ(it.geometry.coordinates[1], it.geometry.coordinates[0]);
    const near = w.track.nearest(x, z);
    let trackDist = near.distance;
    for (const t of w.tracks) trackDist = Math.min(trackDist, t.nearest(x, z).distance);
    if (trackDist > maxD) continue;
    out.push({
      id: it.id, seq: it.collection, date, x, z, gy: w.ground.heightAt(x, z), azimuth: p['view:azimuth'], s: near.s, trackDist,
      hd: it.assets.hd.href, sd: it.assets.sd.href, author: it.providers?.[0]?.name ?? '?',
      w: io.sensor_array_dimensions?.[0] ?? 0, h: io.sensor_array_dimensions?.[1] ?? 0,
    });
  }
  out.sort((a, b) => a.s - b.s);
  return out;
}

export interface PanoImage {
  data: Buffer;
  w: number;
  h: number;
}

const mem = new Map<string, PanoImage>();

/** Decoded RGB pixels of a pano (downloaded once into the cache; a few decoded images are kept in memory). */
export async function loadPano(p: Pano, size: 'hd' | 'sd' = 'hd'): Promise<PanoImage> {
  const key = `${p.id}-${size}`;
  const hit = mem.get(key);
  if (hit) return hit;
  mkdirSync(`${CACHE}/panos`, { recursive: true });
  const file = `${CACHE}/panos/${key}.jpg`;
  if (!existsSync(file)) {
    const res = await fetch(p[size], { headers: { 'User-Agent': 'facade-survey' } });
    if (!res.ok) throw new Error(`${p[size]} -> HTTP ${res.status}`);
    writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const img = { data, w: info.width, h: info.height };
  if (mem.size >= 6) mem.delete(mem.keys().next().value!);
  mem.set(key, img);
  return img;
}

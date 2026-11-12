/**
 * Walloon LiDAR 2021–2022 (SPW Géoportail): DTM (MNT) and DSM (MNS) at 0.5 m, Ostend heights (TAW).
 * The services are ArcGIS *MapServers* (no ImageServer, renderers cannot be overridden, exports are
 * colour-ramped 8-bit images), so raw values are read with `identify` — exact float pixel values, one
 * point per request. Every sample is cached on a 0.5 m Lambert 2008 lattice, so reruns are offline.
 *
 * Fallback when the service is unreachable: AWS Terrain Tiles (terrarium) for the DTM only.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { cachePath, cachedFetch, fetchRetry, pool } from './fetch.ts';
import { fromLambert2008 } from './geo.ts';

const BASE = 'https://geoservices.wallonie.be/arcgis/rest/services/RELIEF';

export type Dataset = 'MNT' | 'MNS';

export class LidarSampler {
  readonly dataset: Dataset;
  readonly service: string;
  private cache = new Map<string, number>();
  private file: string;
  private dirty = 0;
  private concurrency: number;
  fallback = false;
  stats = { hits: 0, fetched: 0, nodata: 0 };

  constructor(dataset: Dataset, concurrency = 12, year = '2021_2022') {
    this.dataset = dataset;
    this.service = `${BASE}/WALLONIE_${dataset}_${year}/MapServer`;
    this.concurrency = concurrency;
    this.file = cachePath('lidar', `${dataset}_${year}.json`);
    if (existsSync(this.file)) {
      const obj = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, number | null>;
      for (const [k, v] of Object.entries(obj)) this.cache.set(k, v === null ? NaN : v);
    }
  }

  private key(E: number, N: number): string {
    return `${Math.round(E * 2)}_${Math.round(N * 2)}`;
  }

  save() {
    if (!this.dirty) return;
    const obj: Record<string, number | null> = {};
    for (const [k, v] of this.cache) obj[k] = Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null;
    writeFileSync(this.file, JSON.stringify(obj));
    this.dirty = 0;
  }

  /** Check the service answers a known point; switch to fallback otherwise. */
  async probe(E: number, N: number): Promise<boolean> {
    try {
      const v = await this.identify(E, N, 2);
      return Number.isFinite(v);
    } catch {
      return false;
    }
  }

  private async identify(E: number, N: number, retries = 6): Promise<number> {
    const q = new URLSearchParams({
      f: 'json',
      geometry: `${E},${N}`,
      geometryType: 'esriGeometryPoint',
      sr: '3812',
      layers: 'all',
      tolerance: '0',
      mapExtent: `${E - 10},${N - 10},${E + 10},${N + 10}`,
      imageDisplay: '40,40,96',
      returnGeometry: 'false',
    });
    const buf = await fetchRetry(`${this.service}/identify?${q}`, {
      timeoutMs: 60_000,
      retries,
      quiet: true,
      validate: (b) => {
        const j = JSON.parse(b.toString('utf8'));
        if (j.error) throw new Error(`identify error ${JSON.stringify(j.error).slice(0, 100)}`);
      },
    });
    const j = JSON.parse(buf.toString('utf8')) as { results?: { attributes: Record<string, string> }[] };
    const attrs = j.results?.[0]?.attributes;
    if (!attrs) return NaN;
    const raw = attrs['Stretch.Pixel Value'] ?? attrs['Pixel Value'] ?? Object.values(attrs)[0];
    const v = Number(raw);
    return Number.isFinite(v) && v > -100 && v < 1000 ? v : NaN;
  }

  /** Sample at Lambert 2008 points (E, N). NaN where no data. */
  async sample(pts: [number, number][], label = ''): Promise<Float64Array> {
    const out = new Float64Array(pts.length);
    const todo: number[] = [];
    pts.forEach((p, i) => {
      const k = this.key(p[0], p[1]);
      const v = this.cache.get(k);
      if (v !== undefined) {
        out[i] = v;
        this.stats.hits++;
      } else todo.push(i);
    });
    if (!todo.length) return out;
    // Deduplicate keys.
    const uniq = new Map<string, number[]>();
    for (const i of todo) {
      const k = this.key(pts[i][0], pts[i][1]);
      const l = uniq.get(k);
      if (l) l.push(i);
      else uniq.set(k, [i]);
    }
    const keys = [...uniq.keys()];
    const t0 = Date.now();
    let done = 0;
    if (keys.length > 50) console.log(`  ${this.dataset} ${label}: ${keys.length} new samples…`);
    await pool(keys, this.concurrency, async (k) => {
      const [ix, iy] = k.split('_').map(Number);
      let v: number;
      if (this.fallback) v = await terrariumAt(ix / 2, iy / 2);
      else v = await this.identify(ix / 2, iy / 2);
      if (!Number.isFinite(v)) this.stats.nodata++;
      this.cache.set(k, v);
      this.stats.fetched++;
      for (const i of uniq.get(k)!) out[i] = v;
      done++;
      if (++this.dirty >= 3000) this.save();
      if (keys.length > 2000 && done % 2000 === 0) {
        const rate = done / ((Date.now() - t0) / 1000);
        console.log(`    ${done}/${keys.length} (${rate.toFixed(0)}/s, eta ${((keys.length - done) / rate).toFixed(0)} s)`);
      }
    });
    this.save();
    return out;
  }
}

// ───────────── Terrarium fallback (DTM only) ─────────────

const tileCache = new Map<string, PNG>();
async function terrariumAt(E: number, N: number): Promise<number> {
  const { lat, lon } = fromLambert2008(E, N);
  const z = 15;
  const n = 2 ** z;
  const xf = ((lon + 180) / 360) * n;
  const latR = (lat * Math.PI) / 180;
  const yf = ((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * n;
  const tx = Math.floor(xf);
  const ty = Math.floor(yf);
  const key = `${z}/${tx}/${ty}`;
  let png = tileCache.get(key);
  if (!png) {
    const buf = await cachedFetch('terrarium', `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${key}.png`, {}, 'png');
    png = PNG.sync.read(buf);
    tileCache.set(key, png);
  }
  const px = Math.min(255, Math.floor((xf - tx) * 256));
  const py = Math.min(255, Math.floor((yf - ty) * 256));
  const o = (py * 256 + px) * 4;
  return png.data[o] * 256 + png.data[o + 1] + png.data[o + 2] / 256 - 32768;
}

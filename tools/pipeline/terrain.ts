/** Terrain heightmap (Float32, from the LiDAR DTM) and orthophoto backdrop. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Vec2 } from '../../src/core/contracts.ts';
import type { TerrainData } from '../../src/world/schema.ts';
import type { Config } from './config.ts';
import { HeightGrid, type Elevation } from './elev.ts';
import { cachedFetch } from './fetch.ts';
import type { LocalFrame } from './geo.ts';

export interface TerrainBuild {
  grid: HeightGrid; // absolute heights
  data: TerrainData;
}

export async function buildTerrain(cfg: Config, elev: Elevation, bbox: { minX: number; minZ: number; maxX: number; maxZ: number }): Promise<HeightGrid> {
  const c = cfg.terrainCell;
  const originX = Math.floor((bbox.minX - cfg.terrainMargin) / c) * c;
  const originZ = Math.floor((bbox.minZ - cfg.terrainMargin) / c) * c;
  const cols = Math.ceil((bbox.maxX + cfg.terrainMargin - originX) / c) + 1;
  const rows = Math.ceil((bbox.maxZ + cfg.terrainMargin - originZ) / c) + 1;
  const pts: Vec2[] = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) pts.push([originX + i * c, originZ + j * c]);
  console.log(`  terrain ${cols}×${rows} @ ${c} m`);
  const h = await elev.ground(pts, 'terrain');
  const out = new Float32Array(pts.length);
  // Fill NoData (rare: water, borders) from neighbours by iterative averaging.
  for (let k = 0; k < h.length; k++) out[k] = h[k];
  let missing = [...out.keys()].filter((k) => !Number.isFinite(out[k]));
  let guard = 0;
  while (missing.length && guard++ < 200) {
    const next: number[] = [];
    const upd: [number, number][] = [];
    for (const k of missing) {
      const i = k % cols;
      const j = (k / cols) | 0;
      let s = 0;
      let n = 0;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ii = i + di;
        const jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= cols || jj >= rows) continue;
        const v = out[jj * cols + ii];
        if (Number.isFinite(v)) {
          s += v;
          n++;
        }
      }
      if (n) upd.push([k, s / n]);
      else next.push(k);
    }
    for (const [k, v] of upd) out[k] = v;
    missing = next;
  }
  if (missing.length) for (const k of missing) out[k] = 60;
  return new HeightGrid(originX, originZ, c, cols, rows, out);
}

export function writeTerrain(grid: HeightGrid, originAlt: number, outDir: string): TerrainData {
  const rel = new Float32Array(grid.h.length);
  for (let k = 0; k < rel.length; k++) rel[k] = Math.round((grid.h[k] - originAlt) * 100) / 100;
  writeFileSync(join(outDir, 'terrain.bin'), Buffer.from(rel.buffer));
  return { file: 'terrain.bin', cols: grid.cols, rows: grid.rows, originX: grid.originX, originZ: grid.originZ, cellSize: grid.cell };
}

/**
 * Orthophoto over the terrain extent, reprojected server-side into an orthographic projection centred on
 * the origin (identical to the local tangent frame to a few cm at this scale), north up.
 */
export async function fetchOrtho(cfg: Config, frame: LocalFrame, grid: HeightGrid, outDir: string): Promise<string | undefined> {
  const minX = grid.originX;
  const maxX = grid.originX + (grid.cols - 1) * grid.cell;
  const minZ = grid.originZ;
  const maxZ = grid.originZ + (grid.rows - 1) * grid.cell;
  const w = maxX - minX;
  const hgt = maxZ - minZ;
  const scale = cfg.orthoPx / Math.max(w, hgt);
  const W = Math.round(w * scale);
  const H = Math.round(hgt * scale);
  const wkt = `PROJCS["local",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Orthographic"],PARAMETER["False_Easting",0.0],PARAMETER["False_Northing",0.0],PARAMETER["Longitude_Of_Center",${frame.lon0}],PARAMETER["Latitude_Of_Center",${frame.lat0}],UNIT["Meter",1.0]]`;
  const sr = JSON.stringify({ wkt });
  const q = new URLSearchParams({
    bbox: `${minX},${-maxZ},${maxX},${-minZ}`,
    bboxSR: sr,
    imageSR: sr,
    size: `${W},${H}`,
    format: 'jpg',
    f: 'image',
  });
  const url = `https://geoservices.wallonie.be/arcgis/rest/services/${cfg.orthoService}/MapServer/export?${q}`;
  try {
    const buf = await cachedFetch('ortho', url, {
      timeoutMs: 300_000,
      retries: 1,
      validate: (b) => {
        if (b[0] !== 0xff || b[1] !== 0xd8) throw new Error('not a JPEG');
        // A blank (no coverage) export compresses to almost nothing.
        if (b.length < W * H * 0.02) throw new Error(`orthophoto looks blank (${b.length} bytes) — service has no coverage here`);
      },
    }, 'jpg');
    writeFileSync(join(outDir, 'ortho.jpg'), buf);
    console.log(`  orthophoto ${W}×${H} (${(buf.length / 1e6).toFixed(1)} MB, ${(1 / scale).toFixed(2)} m/px)`);
    return 'ortho.jpg';
  } catch (e) {
    console.warn(`  orthophoto failed: ${String(e)}`);
    return undefined;
  }
}

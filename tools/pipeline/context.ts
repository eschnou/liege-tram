/** Shared state passed between pipeline stages. */
import type { Vec2 } from '../../src/core/contracts.ts';
import type { Config } from './config.ts';
import type { Elevation, HeightGrid } from './elev.ts';
import type { LocalFrame } from './geo.ts';
import type { PolylineDistance } from './geom.ts';
import type { OsmIndex, Tags } from './osm.ts';

export interface Ctx {
  cfg: Config;
  frame: LocalFrame;
  elev: Elevation;
  /** Absolute altitude (m TAW) of the origin; all output Y are relative to it. */
  originAlt: number;
  /** Smoothed track centrelines (main-out, main-in). */
  trackLines: Vec2[][];
  trackDist: PolylineDistance;
  /** Terrain heightmap, ABSOLUTE heights. */
  grid: HeightGrid;
  corridor: OsmIndex;
  /** Local bbox of the detailed corridor. */
  bbox: { minX: number; minZ: number; maxX: number; maxZ: number };
  attribution: Set<string>;
}

export const num = (v: string | undefined): number | undefined => {
  if (v === undefined) return undefined;
  const m = /^\s*(-?\d+(?:[.,]\d+)?)\s*(m|ft|')?\s*$/.exec(v);
  if (!m) return undefined;
  const x = Number(m[1].replace(',', '.'));
  return m[2] === 'ft' || m[2] === "'" ? x * 0.3048 : x;
};

export function maxspeedKmh(t: Tags): number | undefined {
  const v = t.maxspeed;
  if (!v) return undefined;
  const m = /^(\d+)\s*(mph)?/.exec(v);
  if (m) return m[2] ? Math.round(Number(m[1]) * 1.609) : Number(m[1]);
  if (/BE:urban|BE-VLG:urban|BE-WAL:urban/.test(v)) return 50;
  if (/zone30|:zone30/.test(v)) return 30;
  if (/walk|living_street/.test(v)) return 20;
  return undefined;
}

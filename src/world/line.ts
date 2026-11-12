/**
 * Whole-line overview (public/data/line.json), written by tools/pipeline. OWNED BY THE DATA PIPELINE.
 * Same local frame as world.json (metres, +X east, +Z south, origin = WorldMeta.origin).
 * For route maps, station lists and as the index for generating further segments later.
 */
import type { Vec2 } from '../core/contracts.ts';

export interface LineOverview {
  schemaVersion: 1;
  generatedAt: string;
  /** Line reference and colour (e.g. 'T1', '#D50911'). */
  ref: string;
  colour: string;
  origin: { lat: number; lon: number; alt: number };
  /** The segment detailed in world.json (station ids). */
  segment: { from: string; to: string };
  /** Every station of the line, in order along the trunk then branches. */
  stations: LineStation[];
  /** One entry per directional OSM route relation (everyday and deviated variants). */
  routes: LineRoute[];
  /** Branch summary for the route map (trunk + the two northern branches). */
  branches: { id: string; name: string; stationIds: string[] }[];
}

export interface LineStation {
  id: string;
  name: string;
  /** Mean position of the stop positions of all directions. */
  pos: Vec2;
  /** Route ids serving it. */
  routes: string[];
  /** True when the station is inside the detailed segment. */
  inSegment: boolean;
}

export interface LineRoute {
  /** 'r<relationId>'. */
  id: string;
  name: string;
  from: string;
  to: string;
  /** True for temporary deviations (e.g. Batte market on Sundays). */
  deviation: boolean;
  /** Track length, metres. */
  length: number;
  /** Simplified track centreline (Douglas–Peucker 0.5 m), in running order. */
  polyline: Vec2[];
  /** Stops in running order with their arc-length on this route. */
  stops: { stationId: string; s: number }[];
}

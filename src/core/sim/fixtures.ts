/**
 * Synthetic world for tests and sandboxes, built on `makeTestTrack()` (see track/fixtures.ts for its geometry).
 *
 *   main-out  s: 150 Gare / 470 Opéra / 760 Pont (platform on the LEFT) / 1050 Saint-Lambert / 1400 Terminus
 *   main-in   the same polyline reversed and shifted 4.5 m east: stops mirrored, left/right swapped
 *   crossings: signalised road junction (both tracks) at s = 590 (out), unsignalised road at 380,
 *              unsignalised pedestrian crossing at 860, signalised pedestrian crossing at 1200 (both tracks).
 */
import type { Vec3 } from '../contracts.ts';
import { makeTestTrack } from '../track/fixtures.ts';
import type { CrossingData, StationData, TrackData, WorldData } from '../../world/schema.ts';

function polylineLength(pts: Vec3[]): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
  return L;
}

function reversed(src: TrackData, id: string, shiftX: number): { data: TrackData; length: number } {
  const L = polylineLength(src.points);
  const flip = <T extends { s0: number; s1: number }>(a: T[]): T[] => a.map((g) => ({ ...g, s0: L - Math.min(L, g.s1), s1: L - g.s0 })).reverse();
  return {
    length: L,
    data: {
      id,
      points: src.points.map((p): Vec3 => [p[0] + shiftX, p[1], p[2]]).reverse(),
      surfaces: flip(src.surfaces),
      speedLimits: flip(src.speedLimits),
      points_s: src.points_s.map((s) => L - s).reverse(),
      streetRunning: flip(src.streetRunning),
      catenary: src.catenary === undefined ? undefined : flip(src.catenary),
    },
  };
}

export interface TestWorldOptions {
  /** Speed limits multiplier for the whole track (default 1). */
  noSignals?: boolean;
}

export function makeTestWorld(opts: TestWorldOptions = {}): WorldData {
  const out: TrackData = { ...makeTestTrack(), id: 'main-out' };
  const { data: inn, length: L } = reversed(out, 'main-in', 4.5);
  const names = ['Gare', 'Opéra', 'Pont', 'Saint-Lambert', 'Terminus'];
  const sOut = [150, 470, 760, 1050, 1400];
  const sideOut: ('left' | 'right')[] = ['right', 'right', 'left', 'right', 'right'];
  const stations: StationData[] = names.map((name, i) => ({
    id: `st-${i}`,
    name,
    platforms: [
      { trackId: 'main-out', stopS: sOut[i], side: sideOut[i], polygon: [], height: 0.3 },
      // opposite direction: the order of the stations is reversed and sides swap
      { trackId: 'main-in', stopS: L - sOut[i], side: sideOut[i] === 'left' ? 'right' : 'left', polygon: [], height: 0.3 },
    ],
  }));
  const mk = (id: string, trackId: string, s: number, over: Partial<CrossingData>): CrossingData => ({
    id,
    kind: 'road',
    trackId,
    s,
    signalised: false,
    width: 8,
    ...over,
  });
  const sig = !opts.noSignals;
  const crossings: CrossingData[] = [
    mk('x-road-sig-out', 'main-out', 590, { roadId: 'road-1', signalised: sig, width: 10 }),
    mk('x-road-sig-in', 'main-in', L - 590, { roadId: 'road-1', signalised: sig, width: 10 }),
    mk('x-road-free', 'main-out', 380, { roadId: 'road-2', width: 7 }),
    mk('x-ped-free', 'main-out', 860, { kind: 'pedestrian', width: 4 }),
    mk('x-ped-sig-out', 'main-out', 1200, { kind: 'pedestrian', signalised: sig, width: 5 }),
    mk('x-ped-sig-in', 'main-in', L - 1200, { kind: 'pedestrian', signalised: sig, width: 5 }),
  ];
  return {
    meta: {
      schemaVersion: 1,
      generatedAt: '2026-01-01T00:00:00Z',
      origin: { lat: 50.64, lon: 5.57, alt: 60 },
      segment: { from: 'st-0', to: 'st-4' },
      bbox: { minX: -500, minZ: -2000, maxX: 500, maxZ: 200 },
      attribution: [],
    },
    tracks: [out, inn],
    stations,
    buildings: [],
    roads: [],
    areas: [],
    trees: [],
    furniture: [],
    crossings,
    landmarks: [],
    terrain: { file: '', cols: 0, rows: 0, originX: 0, originZ: 0, cellSize: 1 },
  };
}

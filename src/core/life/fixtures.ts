/**
 * Micro-world for the city-life tests: two straight parallel tracks heading north / south, three stops with platform polygons,
 * a signalised and an unsignalised road crossing, a signalised and an unsignalised footway crossing, and a long one-way road
 * beside the line for car-following tests.
 *
 *   main-out  x = 0, heading north (z decreasing), 1400 m; stops at s = 150, 600, 1050; platforms on the left (west)
 *   main-in   x = +4.5, heading south; platforms on the left (east)
 *   road-A    z = -500 (s = 500 on main-out): signalised crossing of both tracks   (crossings x-sig-out / x-sig-in)
 *   road-B    z = -800: unsignalised crossing                                       (x-free-out / x-free-in)
 *   fw-sig    z = -300: signalised pedestrian crossing                              (x-ped-sig-out / x-ped-sig-in)
 *   fw-free   z = -950: unsignalised pedestrian crossing                            (x-ped-free-out / x-ped-free-in)
 *   road-C    x = -120, one-way, one lane, 0 .. -1400 (heading north)
 */
import type { Vec3 } from '../contracts.ts';
import { makeStraightTrack } from '../track/fixtures.ts';
import type { CrossingData, RoadData, StationData, TrackData, WorldData } from '../../world/schema.ts';

export const LIFE_TEST_LENGTH = 1400;

export function makeLifeTestWorld(opts: { signals?: boolean } = {}): WorldData {
  const L = LIFE_TEST_LENGTH;
  const sig = opts.signals !== false;
  const out: TrackData = { ...makeStraightTrack(L, { id: 'main-out', kmh: 50, surface: 'paved' }), catenary: undefined, streetRunning: [{ s0: 0, s1: L }] };
  delete out.catenary;
  const inn: TrackData = {
    id: 'main-in',
    points: out.points.map((p): Vec3 => [p[0] + 4.5, p[1], p[2]]).reverse(),
    surfaces: [{ s0: 0, s1: L, kind: 'paved' }],
    speedLimits: [{ s0: 0, s1: L, kmh: 50 }],
    points_s: [],
    streetRunning: [{ s0: 0, s1: L }],
  };
  const names = ['Gare', 'Milieu', 'Terminus'];
  const sOut = [150, 600, 1050];
  const stations: StationData[] = names.map((name, i) => {
    const s = sOut[i];
    // out: nose at z = -s, body towards +z; left side = west
    const poly = (x0: number, x1: number, z0: number, z1: number): [number, number][] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
    const sIn = L - s; // main-in stop of the same station (heading south: nose at z = -(L - sIn)... mirrored)
    return {
      id: `st-${i}`,
      name,
      importance: i === 1 ? 1.5 : 1,
      platforms: [
        { trackId: 'main-out', stopS: s, side: 'left', polygon: poly(-5.2, -1.9, -s - 1, -s + 46), height: 0.3, length: 47 },
        // main-in: heading south, nose at z = -(L - sIn) = -s ... the body extends towards -z (behind the nose)
        { trackId: 'main-in', stopS: sIn, side: 'left', polygon: poly(6.4, 9.7, -s - 46 + 0, -s + 1), height: 0.3, length: 47 },
      ],
    };
  });
  const road = (id: string, kind: string, pts: [number, number][], width: number, lanes: number, oneway: boolean, extra: Partial<RoadData> = {}): RoadData => ({
    id, kind, points: pts.map(([x, z]): Vec3 => [x, 0, z]), width, lanes, oneway, ...extra,
  });
  const cross = (id: string, z: number, kind = 'residential'): RoadData =>
    road(id, kind, [[-140, z], [-100, z], [-60, z], [-20, z], [-3, z], [2.2, z], [7, z], [20, z], [60, z], [100, z], [140, z]], 6.5, 2, false);
  const foot = (id: string, z: number): RoadData =>
    road(id, 'footway', [[-70, z], [-40, z], [-10, z], [-4, z], [2, z], [8.5, z], [14, z], [40, z], [70, z]], 2.5, 1, false);
  const roads: RoadData[] = [
    cross('road-A', -500),
    cross('road-B', -800),
    foot('fw-sig', -300),
    foot('fw-free', -950),
    road('road-C', 'residential', Array.from({ length: 29 }, (_, i): [number, number] => [-120, -i * 50]), 3.4, 1, true, { maxSpeedKmh: 50 }),
    // spine roads on both sides of the line so the cross roads connect to something
    road('west', 'tertiary', Array.from({ length: 29 }, (_, i): [number, number] => [-60, -i * 50]), 7, 2, false),
    road('east', 'tertiary', Array.from({ length: 29 }, (_, i): [number, number] => [60, -i * 50]), 7, 2, false),
  ];
  // footways connecting each platform to the west spine road
  for (let i = 0; i < sOut.length; i++) {
    roads.push(foot(`fw-plat-${i}`, -(sOut[i] - 20)));
  }
  const mk = (id: string, trackId: string, s: number, over: Partial<CrossingData>): CrossingData => ({ id, kind: 'road', trackId, s, signalised: false, width: 8, ...over });
  const crossings: CrossingData[] = [
    mk('x-sig-out', 'main-out', 500, { roadId: 'road-A', signalised: sig, width: 10 }),
    mk('x-sig-in', 'main-in', L - 500, { roadId: 'road-A', signalised: sig, width: 10 }),
    mk('x-free-out', 'main-out', 800, { roadId: 'road-B', width: 7 }),
    mk('x-free-in', 'main-in', L - 800, { roadId: 'road-B', width: 7 }),
    mk('x-ped-sig-out', 'main-out', 300, { kind: 'pedestrian', signalised: sig, width: 4 }),
    mk('x-ped-sig-in', 'main-in', L - 300, { kind: 'pedestrian', signalised: sig, width: 4 }),
    mk('x-ped-free-out', 'main-out', 950, { kind: 'pedestrian', width: 4 }),
    mk('x-ped-free-in', 'main-in', L - 950, { kind: 'pedestrian', width: 4 }),
  ];
  return {
    meta: {
      schemaVersion: 1, generatedAt: '2026-01-01T00:00:00Z', origin: { lat: 50.64, lon: 5.57, alt: 60 }, segment: { from: 'st-0', to: 'st-2' },
      bbox: { minX: -300, minZ: -1500, maxX: 300, maxZ: 100 }, attribution: [],
    },
    tracks: [out, inn],
    stations,
    buildings: [],
    roads,
    areas: [],
    trees: [],
    furniture: [],
    crossings,
    landmarks: [],
    terrain: { file: '', cols: 0, rows: 0, originX: 0, originZ: 0, cellSize: 1 },
  };
}

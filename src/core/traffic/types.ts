/** Shared traffic types. */
import type { RoadData } from '../../world/schema.ts';
import type { Poly } from '../life/geom.ts';
import type { Vehicle } from './vehicle.ts';

export const Light = { Green: 0, Amber: 1, Red: 2 } as const;
export type Light = (typeof Light)[keyof typeof Light];

export interface PedZone {
  id: number;
  x: number;
  z: number;
  /** pedestrians currently committed to (on) the crossing */
  occ: number;
  /** pedestrians waiting at the kerb (informational) */
  waiting: number;
}

export interface TramZone {
  lane: Lane;
  /** lane arc-length range occupied by the swept gauge (plus margins) */
  a: number;
  b: number;
  x: number;
  z: number;
  /** tracks crossed: index into TrackIndex and arc-length on the track */
  tracks: { track: number; trackId: string; s: number }[];
  crossingIds: string[];
  signalised: boolean;
  /** per-tick cache */
  tick: number;
  /** minimum time until a tram body reaches the zone, s (Infinity none) */
  eta: number;
  occupied: boolean;
  light: Light | -1;
  /** index of the zone in the network list */
  id: number;
}

export interface BusStop {
  id: number;
  name: string;
  x: number;
  z: number;
  lane: Lane;
  s: number;
  /** pedestrians waiting (maintained by peds) */
  waiting: number;
}

export const EntryType = { Tram: 1, Ped: 2, Bus: 3 } as const;
export type EntryType = (typeof EntryType)[keyof typeof EntryType];

export interface LaneEntry {
  type: EntryType;
  a: number;
  b: number;
  tram: TramZone | null;
  ped: PedZone | null;
  bus: BusStop | null;
}

export const Turn = { Straight: 0, Right: 1, Left: 2, UTurn: 3 } as const;
export type Turn = (typeof Turn)[keyof typeof Turn];

export interface Node {
  id: number;
  x: number;
  z: number;
  y: number;
  in: DirEdge[];
  out: DirEdge[];
  signal: NodeSignal | null;
  moves: Movement[] | null;
  moveMap: Map<number, Movement> | null;
  /** number of distinct roads meeting here */
  roads: number;
}

export interface DirEdge {
  id: number;
  road: RoadData;
  rank: number;
  from: Node;
  to: Node;
  lanes: Lane[];
  length: number;
  width: number;
  oneway: boolean;
  /** cars may use it (false: cycleway) */
  car: boolean;
  rev: DirEdge | null;
  speed: number;
  /** relative traffic weight when choosing among alternatives */
  weight: number;
  /** end tangent (unit), start tangent */
  ex: number;
  ez: number;
  sx: number;
  sz: number;
  /** group index for the signal at `to` */
  group: number;
  narrow: boolean;
  /** lateral offset to the right of the centreline where the centre of a kerb-parked car sits (0 = no parking strip) */
  parkOff: number;
  /** lateral offset (+right) of the right-most lane from the road centreline */
  lane0Off: number;
  /** traffic class (see `TrafficClass`): drives the target density of the road */
  cls: number;
}

/** Traffic classes of an edge, from the road's real function (rank, speed, lanes, name), not only the OSM `highway` tag. */
export const TrafficClass = { Service: 0, Local: 1, Collector: 2, Arterial: 3, Primary: 4, Cycleway: 5 } as const;
export const TRAFFIC_CLASS_COUNT = 6;

export interface Movement {
  from: DirEdge;
  to: DirEdge;
  turn: Turn;
  node: Node;
  /** representative polyline for conflict detection */
  poly: Poly;
  yieldTo: Movement[];
  conflicts: Movement[];
  lanes: Lane[];
  car: boolean;
  key: number;
}

export interface Lane {
  id: number;
  /** false for junction connectors */
  road: boolean;
  edge: DirEdge | null;
  /** rank counted from the right: 0 = rightmost */
  idx: number;
  poly: Poly;
  length: number;
  speed: number;
  /** speed target per vertex (curvature + look-ahead braking), m/s */
  vtarget: Float32Array;
  entries: LaneEntry[];
  vehs: Vehicle[];
  car: boolean;
  /** connectors: the movement they implement */
  move: Movement | null;
  fromLane: Lane | null;
  toLane: Lane | null;
  turn: Turn;
  mx: number;
  mz: number;
  /** connector: min turn speed; road: = speed */
  vmin: number;
  /** connectors of the same movement whose path merges with or crosses this one */
  merge: Lane[];
  /** last tick index when added to `touched` */
  touched: number;
}

export interface NodeSignal {
  cycle: number;
  offset: number;
  greenA: number;
  greenB: number;
  amber: number;
  allRed: number;
  /** returns Light for group 0/1 at simulated time t */
  light(group: number, t: number): Light;
  /** seconds until the light of `group` changes */
  untilChange(group: number, t: number): number;
}

import type { BusStop, DirEdge, Lane, TramZone } from './types.ts';

/** Vehicle kinds exposed to renderers (values of `VehicleBuffers.kind`). */
export const VehicleKind = {
  Car: 0,
  Suv: 1,
  Van: 2,
  Taxi: 3,
  Bus: 4,
  ArticulatedBus: 5,
  Truck: 6,
  Bicycle: 7,
  Scooter: 8,
  Emergency: 9,
} as const;
export type VehicleKind = (typeof VehicleKind)[keyof typeof VehicleKind];
export const VEHICLE_KIND_COUNT = 10;

/** Bit flags of `VehicleBuffers.flags`. */
export const VehicleFlag = {
  Brake: 1,
  IndicatorLeft: 2,
  IndicatorRight: 4,
  Headlights: 8,
  Hazard: 16,
  Siren: 32,
  /** parked on the road with the engine off (incident vehicles that block the way) */
  Stopped: 64,
  Reversing: 128,
} as const;

export interface KindSpec {
  length: number;
  width: number;
  /** max acceleration m/s2 */
  accel: number;
  /** comfortable deceleration */
  decel: number;
  /** time headway s */
  headway: number;
  /** min standstill gap, m */
  gap: number;
  /** typical desired speed as fraction of the limit */
  speedFactor: number;
  /** absolute cap, m/s */
  vmax: number;
  bike: boolean;
}

export const KIND_SPECS: readonly KindSpec[] = [
  { length: 4.3, width: 1.78, accel: 1.8, decel: 2.2, headway: 1.3, gap: 2.0, speedFactor: 1.0, vmax: 36, bike: false }, // car
  { length: 4.7, width: 1.9, accel: 1.6, decel: 2.2, headway: 1.3, gap: 2.0, speedFactor: 1.0, vmax: 36, bike: false }, // suv
  { length: 5.3, width: 2.0, accel: 1.3, decel: 2.0, headway: 1.4, gap: 2.2, speedFactor: 0.97, vmax: 30, bike: false }, // van
  { length: 4.6, width: 1.8, accel: 1.9, decel: 2.3, headway: 1.2, gap: 2.0, speedFactor: 1.03, vmax: 36, bike: false }, // taxi
  { length: 12, width: 2.55, accel: 1.0, decel: 1.8, headway: 1.5, gap: 2.5, speedFactor: 0.95, vmax: 22, bike: false }, // bus
  { length: 18, width: 2.55, accel: 0.9, decel: 1.7, headway: 1.5, gap: 2.5, speedFactor: 0.93, vmax: 22, bike: false }, // articulated bus
  { length: 7.6, width: 2.5, accel: 0.9, decel: 1.8, headway: 1.6, gap: 2.5, speedFactor: 0.9, vmax: 22, bike: false }, // delivery truck
  { length: 1.8, width: 0.6, accel: 0.9, decel: 1.8, headway: 1.0, gap: 1.2, speedFactor: 1.0, vmax: 7.5, bike: true }, // bicycle
  { length: 1.2, width: 0.55, accel: 1.1, decel: 2.0, headway: 1.0, gap: 1.2, speedFactor: 1.0, vmax: 7.0, bike: true }, // e-scooter
  { length: 5.6, width: 2.1, accel: 2.2, decel: 3.0, headway: 1.0, gap: 2.0, speedFactor: 1.25, vmax: 33, bike: false }, // emergency
];

/**
 * Whether a vehicle has its lights on. Buses and emergency vehicles always (daytime running lights); everybody in rain, fog or
 * snow; otherwise from dusk: each driver has a personal switch-on point between daylight 0.80 (well before sunset) and 0.40
 * (after sunset), and all drivers are lit once the street lighting is on. `colour` is the vehicle's random seed.
 */
export function wantsHeadlights(kind: number, colour: number, daylight: number, streetLights: boolean, rain: number, snow: number, fog: number): boolean {
  if (kind === VehicleKind.Bus || kind === VehicleKind.ArticulatedBus || kind === VehicleKind.Emergency) return true;
  if (rain > 0.08 || snow > 0.08 || fog > 0.12 || streetLights) return true;
  const u = ((colour >>> 11) & 255) / 255;
  return daylight < 0.35 + 0.35 * u;
}

/** Why a vehicle is deliberately sitting where it should not (incidents). */
export const Incident = {
  None: 0,
  /** queue left the car standing on the tracks */
  BlockedCrossing: 1,
  /** delivery van stopped with its nose inside the tram gauge */
  VanTooClose: 2,
  /** drives across the tracks late, in front of an approaching tram */
  LateTurn: 3,
  /** cyclist on the track bed */
  TrackCyclist: 4,
} as const;
export type IncidentKind = (typeof Incident)[keyof typeof Incident];

export class Vehicle {
  id = 0;
  active = false;
  kind = 0;
  spec: KindSpec = KIND_SPECS[0];
  lane!: Lane;
  s = 0;
  v = 0;
  a = 0;
  len = 4.3;
  wid = 1.8;
  x = 0;
  z = 0;
  yaw = 0;
  px = 0;
  pz = 0;
  pyaw = 0;
  /** lateral offset from the lane centre, +right (bikes ride near the kerb, avoiders shift) */
  lat = 0;
  latTarget = 0;
  colour = 0;
  flags = 0;
  // driver
  v0f = 1;
  headway = 1.3;
  accelF = 1;
  patience = 1;
  // route: target road lanes ahead
  route: Lane[] = [];
  planNext: DirEdge | null = null;
  exitAtEnd = false;
  // behaviour state
  waitTime = 0;
  lineT = -1;
  dwell = 0;
  servedStop: BusStop | null = null;
  /** bus currently standing at this stop (passengers exchange) */
  dwellStop: BusStop | null = null;
  yielding = -1;
  lidx = 0;
  prev: Lane | null = null;
  seg = 0;
  /** cached leader */
  leaderGap = Infinity;
  leaderSpeed = 0;
  leaderLen = 0;
  /** blocking reason for diagnostics: 0 free, 1 leader, 2 junction, 3 signal, 4 tram, 5 ped, 6 stop */
  why = 0;
  stuckTime = 0;
  jwhy = 0;
  // incidents
  incident = 0;
  incidentUntil = 0;
  ignoreZone: TramZone | null = null;
  incidentZone: TramZone | null = null;
  /** front position on the incident zone's lane where the vehicle stops */
  incidentS = 0;
  incidentHold = 0;
  prevYawInit = false;
  emergency = false;
  spawnedAt = 0;
  hold = 0;
  /** collision aftermath: vehicle stands still until this time */
  frozenUntil = 0;

  copyPrev(): void {
    this.px = this.x;
    this.pz = this.z;
    this.pyaw = this.yaw;
  }
}

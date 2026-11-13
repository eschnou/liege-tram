/**
 * Passenger-car and van bodies (build time): a lofted shell with real car proportions, drawn details per pixel.
 *
 * Geometry. A cross-section ring of 16 points (underbody, wheel-well liner, rocker, flank, shoulder crease, belt, side
 * glass with tumblehome, drip rail, crowned roof) is evaluated at stations along the length from a smoothed side profile
 * (topline: bumper, bonnet, windscreen, roof, rear glass, boot / tailgate), a plan shape (rounded corners, narrower
 * bonnet and glasshouse) and wheel arches cut into the flanks. The nose and tail are closed by a centre column, and a
 * per-height warp recesses the face above and below the bumper. Normals are smooth inside panels and split at the
 * crease rows (rocker, shoulder, belt, drip), so the shading is soft with crisp feature lines.
 *
 * Every shell vertex carries aBody = (z from the front bumper, ring parameter u, arc length from the belt sB, arc length
 * from the glass top sT). The vehicle shader classifies each pixel from these and the per-type parameters
 * (BODY_TEXELS rows of `bodyParamTexture()`): side windows with raked A-pillar, B / C / D pillars and rounded corners,
 * windscreen and rear window with black frit, wipers, shut lines (doors, bonnet, tailgate, bumpers), headlamp and
 * tail-lamp clusters with DRL / indicator / reversing segments, grille, plastic cladding. So the windows and lamps are
 * crisp at 3 m while the mesh stays at a few thousand triangles.
 *
 * Near level of detail adds a cabin (dashboard, steering wheel, seats, headrests) and a separate glass geometry: the
 * opaque body discards its window pixels and a transparent glass mesh draws them, so the cabin and the (crowd) driver are
 * seen through tinted glass.
 */
import { DataTexture, FloatType, Matrix4, NearestFilter, RGBAFormat } from 'three';
import { GeoBuf, type V3 } from './geo.ts';

/** Material classes shared with vehicleGeo.ts (values < 32; aPart = part + 32 * body type + 1024 * cut-glass flag). */
export const BPART = { body: 23, cabin: 22, seat: 20, tyre: 5, rim: 6, trim: 3, paint: 0, chrome: 4, plate: 12, mirror: 24 } as const;

export interface BodySpec {
  L: number; W: number; H: number;
  /** wheelbase, front overhang (bumper to front axle), wheel radius, tyre width, rim radius / R, ground clearance */
  wb: number; fo: number; R: number; tw: number; rim: number; gc: number;
  /** side profile control points [z from the front bumper, y], smoothed */
  top: [number, number][];
  cowlZ: number; roofFZ: number; roofRZ: number; rgZ: number;
  beltF: number; beltR: number;
  /** side-glass inclination from vertical (rad) */
  tumble: number;
  /** plan corner radii front / rear */
  rF: number; rR: number;
  /** recession of the face above the bumper (m) at the nose / tail */
  noseK: number; tailK: number;
  /** height of the most forward point of the front bumper */
  bumpY: number;
  /** rocker bottom height */
  sill: number;
  /** side glass: front edge at the belt, B-pillar front / rear, rear edge at belt / at the top, optional D-pillar */
  zA: number; zB0: number; zB1: number; zC0: number; zC1: number; zD0: number; zD1: number;
  /** door shut lines (z): front door front edge, B-pillar, rear (or sliding) door rear edge */
  doors: [number, number, number];
  /** lamps: y0, y1, inner |x|, wrap depth along the side */
  head: [number, number, number, number];
  tail: [number, number, number, number];
  /** lower grille y0, y1, half width */
  grille: [number, number, number];
  bumperTopF: number; bumperTopR: number;
  /** tailgate side shut lines at |x| (0: none) */
  tgX: number;
  /** FLAG bits */
  flags: number;
  /** seat cushion height, driver hip z, rear seat z (<0: no rear seats, a bulkhead instead) */
  seatY: number; zFS: number; zRS: number;
  plateF: number; plateR: number;
  /** overall vehicle length when the body is only its front part (truck cab); default L */
  vehL?: number;
  /** height over which the face recession above the bumper builds up (default 0.4) and depth of the warp zone (0.55) */
  noseH?: number; warpZ?: number;
  /** glass top below the roof (default 0.075), glass inset from the body side (0.075), station spacing factor (1) */
  drop?: number; inset?: number; stepK?: number;
  /** driver hip x (default -0.37, left-hand drive); seatY < 0: no driver */
  driverX?: number;
  /** buses: window bays from z0 with a period and pillar width up to z1, kerb-side doors, windscreen depth */
  bus?: { z0: number; period: number; pillar: number; z1: number; doors: [number, number][]; wsD: number };
}

/** local z of the body's front bumper (forward = -Z, vehicle centred on its footprint) */
export function frontZ(s: BodySpec): number {
  return -(s.vehL ?? s.L) / 2;
}

export const FLAG = { cladding: 1, van: 2, boot: 4, blackRoof: 8, rails: 16, sliding: 32, privacy: 64, bus: 128, blackBumper: 256, noFront: 512, noRear: 1024 } as const;

/** Body types that use this generator (indices of VT in vehicleGeo.ts). */
export const BODY_TYPES = { city: 0, hatch: 1, saloon: 2, estate: 3, suv: 4, mpv: 5, van: 6, taxi: 7, truck: 8, bus: 9, articF: 10, articR: 11, ambulance: 14, cityVan: 15 } as const;

const D = Math.PI / 180;

const HATCH: BodySpec = {
  L: 4.26, W: 1.79, H: 1.46, wb: 2.62, fo: 0.87, R: 0.316, tw: 0.205, rim: 0.64, gc: 0.14,
  top: [[0, 0.66], [0.05, 0.77], [0.16, 0.83], [0.5, 0.885], [1.06, 0.965], [1.95, 1.43], [2.45, 1.46], [3.25, 1.45], [3.6, 1.41], [4.06, 1.04], [4.2, 1.0], [4.26, 0.9]],
  cowlZ: 1.06, roofFZ: 1.95, roofRZ: 3.6, rgZ: 4.06, beltF: 0.9, beltR: 1.0, tumble: 24 * D, rF: 0.52, rR: 0.36, noseK: 0.08, tailK: 0.05,
  bumpY: 0.42, sill: 0.27,
  zA: 1.14, zB0: 2.43, zB1: 2.53, zC0: 3.42, zC1: 3.28, zD0: -1, zD1: -1, doors: [1.32, 2.48, 3.4],
  head: [0.67, 0.78, 0.4, 0.4], tail: [0.86, 0.99, 0.46, 0.2], grille: [0.22, 0.52, 0.45], bumperTopF: 0.6, bumperTopR: 0.62, tgX: 0.56,
  flags: 0, seatY: 0.52, zFS: 2.25, zRS: 3.15, plateF: 0.4, plateR: 0.74,
};
const CITY: BodySpec = {
  ...HATCH, L: 4.05, W: 1.77, H: 1.45, wb: 2.58, fo: 0.82, R: 0.31, rim: 0.62,
  top: [[0, 0.65], [0.05, 0.76], [0.16, 0.82], [0.48, 0.875], [0.98, 0.955], [1.84, 1.42], [2.3, 1.45], [3.05, 1.44], [3.38, 1.39], [3.86, 1.02], [3.98, 0.98], [4.05, 0.88]],
  cowlZ: 0.98, roofFZ: 1.84, roofRZ: 3.38, rgZ: 3.86, rF: 0.5, rR: 0.34,
  zA: 1.06, zB0: 2.3, zB1: 2.39, zC0: 3.22, zC1: 3.08, doors: [1.24, 2.35, 3.18],
  head: [0.66, 0.77, 0.4, 0.38], tail: [0.82, 0.98, 0.42, 0.22], grille: [0.22, 0.5, 0.42],
  flags: FLAG.blackRoof, seatY: 0.5, zFS: 2.12, zRS: 2.98, plateR: 0.72,
};
const SALOON: BodySpec = {
  ...HATCH, L: 4.75, W: 1.83, H: 1.45, wb: 2.84, fo: 0.92, R: 0.325, rim: 0.66,
  top: [[0, 0.66], [0.05, 0.77], [0.18, 0.83], [0.6, 0.89], [1.3, 0.985], [2.2, 1.42], [2.65, 1.45], [3.2, 1.44], [3.58, 1.37], [4.12, 1.07], [4.6, 1.05], [4.7, 1.0], [4.75, 0.9]],
  cowlZ: 1.3, roofFZ: 2.2, roofRZ: 3.58, rgZ: 4.12, rF: 0.55, rR: 0.42,
  zA: 1.38, zB0: 2.63, zB1: 2.73, zC0: 3.75, zC1: 3.42, doors: [1.52, 2.68, 3.62],
  head: [0.68, 0.79, 0.44, 0.44], tail: [0.84, 0.97, 0.42, 0.26], grille: [0.22, 0.52, 0.48], bumperTopF: 0.6, bumperTopR: 0.68, tgX: 0,
  flags: FLAG.boot, seatY: 0.5, zFS: 2.5, zRS: 3.38, plateF: 0.4, plateR: 0.8,
};
const ESTATE: BodySpec = {
  ...SALOON, H: 1.48,
  top: [[0, 0.66], [0.05, 0.77], [0.18, 0.83], [0.6, 0.89], [1.3, 0.985], [2.2, 1.44], [2.8, 1.48], [4.0, 1.465], [4.46, 1.42], [4.66, 1.04], [4.72, 1.0], [4.75, 0.9]],
  roofRZ: 4.46, rgZ: 4.66, rR: 0.3,
  zC0: 4.36, zC1: 4.26, zD0: 3.6, zD1: 3.68, doors: [1.52, 2.68, 3.64],
  tail: [0.86, 1.0, 0.5, 0.14], bumperTopR: 0.64, tgX: 0.58,
  flags: FLAG.rails | FLAG.privacy, plateR: 0.76,
};
const SUV: BodySpec = {
  L: 4.5, W: 1.85, H: 1.63, wb: 2.68, fo: 0.9, R: 0.345, tw: 0.215, rim: 0.62, gc: 0.19,
  top: [[0, 0.72], [0.05, 0.85], [0.18, 0.93], [0.6, 0.99], [1.16, 1.1], [2.0, 1.59], [2.5, 1.63], [3.6, 1.61], [3.98, 1.56], [4.37, 1.13], [4.45, 1.08], [4.5, 0.98]],
  cowlZ: 1.16, roofFZ: 2.0, roofRZ: 3.98, rgZ: 4.37, beltF: 1.03, beltR: 1.12, tumble: 22 * D, rF: 0.5, rR: 0.36, noseK: 0.07, tailK: 0.05,
  bumpY: 0.5, sill: 0.36,
  zA: 1.22, zB0: 2.48, zB1: 2.58, zC0: 3.8, zC1: 3.66, zD0: 3.4, zD1: 3.47, doors: [1.38, 2.53, 3.42],
  head: [0.8, 0.89, 0.44, 0.4], tail: [0.98, 1.09, 0.52, 0.2], grille: [0.3, 0.62, 0.46], bumperTopF: 0.72, bumperTopR: 0.74, tgX: 0.58,
  flags: FLAG.cladding | FLAG.blackRoof | FLAG.rails | FLAG.privacy, seatY: 0.68, zFS: 2.32, zRS: 3.22, plateF: 0.5, plateR: 0.84,
};
const MPV: BodySpec = {
  L: 4.45, W: 1.8, H: 1.68, wb: 2.75, fo: 0.86, R: 0.32, tw: 0.205, rim: 0.62, gc: 0.15,
  top: [[0, 0.66], [0.05, 0.78], [0.18, 0.86], [0.5, 0.92], [0.96, 1.02], [1.95, 1.64], [2.6, 1.68], [3.9, 1.665], [4.26, 1.61], [4.38, 1.1], [4.42, 1.0], [4.45, 0.92]],
  cowlZ: 0.96, roofFZ: 1.95, roofRZ: 4.26, rgZ: 4.38, beltF: 0.95, beltR: 1.02, tumble: 18 * D, rF: 0.5, rR: 0.3, noseK: 0.08, tailK: 0.03,
  bumpY: 0.44, sill: 0.3,
  zA: 1.02, zB0: 2.36, zB1: 2.46, zC0: 4.12, zC1: 4.02, zD0: 3.36, zD1: 3.43, doors: [1.3, 2.41, 3.38],
  head: [0.7, 0.8, 0.42, 0.38], tail: [0.9, 1.22, 0.64, 0.08], grille: [0.22, 0.5, 0.44], bumperTopF: 0.62, bumperTopR: 0.6, tgX: 0.6,
  flags: FLAG.privacy, seatY: 0.62, zFS: 2.16, zRS: 3.1, plateF: 0.42, plateR: 0.72,
};
const VAN: BodySpec = {
  L: 5.3, W: 2.0, H: 2.45, wb: 3.4, fo: 0.95, R: 0.35, tw: 0.215, rim: 0.58, gc: 0.18,
  top: [[0, 0.82], [0.05, 0.95], [0.22, 1.04], [0.62, 1.12], [0.98, 1.24], [1.76, 2.3], [2.15, 2.44], [5.1, 2.44], [5.24, 2.4], [5.27, 2.32], [5.3, 2.22]],
  cowlZ: 0.98, roofFZ: 1.76, roofRZ: 5.24, rgZ: 5.27, beltF: 1.2, beltR: 1.22, tumble: 4 * D, rF: 0.45, rR: 0.1, noseK: 0.1, tailK: 0.0,
  bumpY: 0.5, sill: 0.42,
  zA: 1.06, zB0: -1, zB1: -1, zC0: 2.08, zC1: 2.08, zD0: -1, zD1: -1, doors: [1.16, 2.16, 3.3],
  head: [0.86, 0.98, 0.5, 0.26], tail: [0.55, 1.15, 0.84, 0.06], grille: [0.3, 0.7, 0.5], bumperTopF: 0.6, bumperTopR: 0.56, tgX: 0,
  flags: FLAG.van | FLAG.sliding, seatY: 0.86, zFS: 1.98, zRS: -1, plateF: 0.44, plateR: 0.46,
};
const CITYVAN: BodySpec = {
  L: 4.45, W: 1.85, H: 1.84, wb: 2.78, fo: 0.88, R: 0.32, tw: 0.205, rim: 0.58, gc: 0.17,
  top: [[0, 0.72], [0.05, 0.85], [0.22, 0.94], [0.6, 1.0], [1.02, 1.1], [1.86, 1.78], [2.3, 1.84], [4.3, 1.84], [4.4, 1.79], [4.42, 1.72], [4.45, 1.62]],
  cowlZ: 1.02, roofFZ: 1.86, roofRZ: 4.4, rgZ: 4.42, beltF: 1.02, beltR: 1.06, tumble: 10 * D, rF: 0.48, rR: 0.16, noseK: 0.08, tailK: 0.0,
  bumpY: 0.46, sill: 0.34,
  zA: 1.1, zB0: -1, zB1: -1, zC0: 2.24, zC1: 2.2, zD0: -1, zD1: -1, doors: [1.26, 2.28, 3.32],
  head: [0.8, 0.9, 0.44, 0.36], tail: [0.62, 1.08, 0.74, 0.08], grille: [0.24, 0.58, 0.44], bumperTopF: 0.62, bumperTopR: 0.56, tgX: 0,
  flags: FLAG.van | FLAG.sliding, seatY: 0.66, zFS: 2.08, zRS: -1, plateF: 0.44, plateR: 0.5,
};
const AMBULANCE: BodySpec = {
  ...VAN, L: 5.6, W: 2.05, H: 2.65, wb: 3.45,
  top: [[0, 0.82], [0.05, 0.95], [0.22, 1.04], [0.62, 1.12], [0.98, 1.24], [1.76, 2.3], [2.2, 2.64], [5.45, 2.64], [5.55, 2.6], [5.58, 2.52], [5.6, 2.42]],
  roofRZ: 5.55, rgZ: 5.58, flags: FLAG.van,
};

/** Cab-over light truck: the shell is the cab only (the cargo box, chassis and rear axle are added in vehicleGeo.ts). */
export const TRUCK_CAB: BodySpec = {
  L: 2.1, W: 2.3, H: 2.85, wb: 9, fo: 1.15, R: 0.47, tw: 0.24, rim: 0.6, gc: 0.42, vehL: 7.6,
  top: [[0, 1.42], [0.05, 1.52], [0.14, 1.58], [0.42, 2.64], [0.66, 2.82], [1.8, 2.85], [2.05, 2.8], [2.08, 2.7], [2.1, 2.6]],
  cowlZ: 0.14, roofFZ: 0.42, roofRZ: 2.05, rgZ: 2.08, beltF: 1.5, beltR: 1.5, tumble: 3 * D, rF: 0.34, rR: 0.06, noseK: 0.17, tailK: 0,
  noseH: 1.1, warpZ: 0.8, bumpY: 0.52, sill: 0.66,
  zA: 0.26, zB0: -1, zB1: -1, zC0: 1.62, zC1: 1.62, zD0: -1, zD1: -1, doors: [0.5, 1.66, 9],
  head: [0.7, 0.92, 0.6, 0.3], tail: [0, 0, 9, 0], grille: [0.74, 1.34, 0.58], bumperTopF: 0.64, bumperTopR: 0, tgX: 0,
  flags: FLAG.van | FLAG.blackBumper, seatY: 1.42, zFS: 0.98, zRS: -1, plateF: 0.5, plateR: -5,
};

/** TEC-like low-floor city bus (12 m) and the two sections of the articulated bus (18 m). */
const BUS12: BodySpec = {
  L: 12, W: 2.55, H: 3.0, wb: 5.9, fo: 2.7, R: 0.5, tw: 0.3, rim: 0.58, gc: 0.3,
  top: [[0, 2.62], [0.04, 2.8], [0.2, 2.95], [0.8, 3.0], [11.4, 3.0], [11.85, 2.96], [11.96, 2.86], [12, 2.7]],
  cowlZ: -1, roofFZ: -1, roofRZ: 99, rgZ: 99, beltF: 1.02, beltR: 1.06, tumble: 2 * D, rF: 0.34, rR: 0.26, noseK: 0.26, tailK: 0.04,
  noseH: 2.3, warpZ: 1.0, drop: 0.44, inset: 0.03, stepK: 2.2, bumpY: 0.5, sill: 0.4,
  zA: 0.5, zB0: -1, zB1: -1, zC0: 11.5, zC1: 11.5, zD0: -1, zD1: -1, doors: [9, 9, 9],
  head: [0.6, 0.84, 0.74, 0.3], tail: [0.55, 1.55, 1.0, 0.1], grille: [0, 0, 0], bumperTopF: 0.56, bumperTopR: 0.6, tgX: 0,
  flags: FLAG.bus, seatY: 1.02, zFS: 1.15, zRS: -1, plateF: 0.4, plateR: 0.62, driverX: -0.78,
  bus: { z0: 0.5, period: 1.36, pillar: 0.1, z1: 11.55, doors: [[0.45, 1.65], [4.9, 6.1], [9.5, 10.42]], wsD: 0.42 },
};
const ARTIC_F: BodySpec = {
  ...BUS12, L: 11.1, wb: 5.8, rR: 0.04, tailK: 0,
  top: [[0, 2.62], [0.04, 2.8], [0.2, 2.95], [0.8, 3.0], [11.1, 3.0]],
  tail: [0, 0, 9, 0], bumperTopR: 0, flags: FLAG.bus | FLAG.noRear, plateR: -5,
  bus: { ...BUS12.bus!, z1: 10.95, doors: [[0.45, 1.65], [4.45, 5.65], [9.25, 10.45]] },
};
const ARTIC_R: BodySpec = {
  ...BUS12, L: 6.9, wb: 30, fo: 4.75, rF: 0.04, noseK: 0, tailK: 0.04,
  top: [[0, 3.0], [6.3, 3.0], [6.75, 2.96], [6.86, 2.86], [6.9, 2.7]],
  head: [0, 0, 9, 0], flags: FLAG.bus | FLAG.noFront, seatY: -1, zFS: -1,
  bus: { ...BUS12.bus!, z0: 0.15, z1: 6.45, doors: [[0.6, 1.8]] },
};

export const BODY_SPECS: Record<number, BodySpec> = {
  [BODY_TYPES.city]: CITY, [BODY_TYPES.hatch]: HATCH, [BODY_TYPES.saloon]: SALOON, [BODY_TYPES.estate]: ESTATE,
  [BODY_TYPES.suv]: SUV, [BODY_TYPES.mpv]: MPV, [BODY_TYPES.van]: VAN, [BODY_TYPES.taxi]: SALOON,
  [BODY_TYPES.ambulance]: AMBULANCE, [BODY_TYPES.cityVan]: CITYVAN, [BODY_TYPES.truck]: TRUCK_CAB,
  [BODY_TYPES.bus]: BUS12, [BODY_TYPES.articF]: ARTIC_F, [BODY_TYPES.articR]: ARTIC_R,
};

// ───────────────────────── per-type parameters for the shader ─────────────────────────

export const BODY_TEXELS = 12;
/**
 * Rows = body type, BODY_TEXELS RGBA texels:
 *   0 zA zB0 zB1 zC0 | 1 zC1 zD0 zD1 aPillarW | 2 doorF doorM doorR cowlZ | 3 roofFZ roofRZ rgZ L
 *   4 head y0 y1 xIn wrap | 5 tail y0 y1 xIn wrap | 6 grille y0 y1 halfW bumperTopF | 7 bumperTopR flags tgX gc
 *   8 fo wb archCentreY archR | 9 bus bays z0 period pillar z1 | 10 doors 1, 2 (z0 z1) | 11 door 3 (z0 z1), windscreen depth, glass top drop
 */
export function bodyParamTexture(types: number): DataTexture {
  const d = new Float32Array(BODY_TEXELS * types * 4);
  for (const [k, s] of Object.entries(BODY_SPECS)) {
    const t = Number(k);
    if (t >= types) continue;
    const a = archOf(s);
    const rows = [
      [s.zA, s.zB0, s.zB1, s.zC0], [s.zC1, s.zD0, s.zD1, 0.085], [s.doors[0], s.doors[1], s.doors[2], s.cowlZ], [s.roofFZ, s.roofRZ, s.rgZ, s.L],
      s.head, s.tail, [s.grille[0], s.grille[1], s.grille[2], s.bumperTopF], [s.bumperTopR, s.flags, s.tgX, s.gc], [s.fo, s.wb, a.yc, a.Ra],
    ];
    if (s.bus) {
      const d = s.bus.doors, dz = (k: number, i: number) => (d[k] ? d[k][i] : -9);
      rows.push([s.bus.z0, s.bus.period, s.bus.pillar, s.bus.z1], [dz(0, 0), dz(0, 1), dz(1, 0), dz(1, 1)], [dz(2, 0), dz(2, 1), s.bus.wsD, s.drop ?? 0.075]);
    }
    rows.forEach((r, i) => d.set(r, (t * BODY_TEXELS + i) * 4));
  }
  const tex = new DataTexture(d, BODY_TEXELS, types, RGBAFormat, FloatType);
  tex.minFilter = NearestFilter;
  tex.magFilter = NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

// ───────────────────────── shape functions ─────────────────────────

const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function pw(pts: [number, number][], z: number): number {
  if (z <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (z <= pts[i][0]) {
      const t = (z - pts[i - 1][0]) / Math.max(1e-6, pts[i][0] - pts[i - 1][0]);
      return lerp(pts[i - 1][1], pts[i][1], t);
    }
  }
  return pts[pts.length - 1][1];
}

/** Topline smoothed by a box filter (rounded transitions: bonnet → windscreen → roof → rear glass). */
function topAt(s: BodySpec, z: number): number {
  const r = 0.1;
  let acc = 0;
  for (let k = -4; k <= 4; k++) acc += pw(s.top, Math.min(s.L, Math.max(0, z + (r * k) / 4)));
  return acc / 9;
}

function archOf(s: BodySpec): { yc: number; Ra: number; axles: number[] } {
  return { yc: s.R + 0.015, Ra: s.R + 0.072, axles: [s.fo, s.fo + s.wb] };
}

/** Plan half width with circular corners of radius rf / rr. */
function planHW(s: BodySpec, z: number, rf: number, rr: number): number {
  const hw = s.W / 2;
  if (z < rf) {
    const d = rf - z;
    return hw - rf + Math.sqrt(Math.max(0, rf * rf - d * d));
  }
  if (z > s.L - rr) {
    const d = z - (s.L - rr);
    return hw - rr + Math.sqrt(Math.max(0, rr * rr - d * d));
  }
  return hw;
}

/** Recession of the nose / tail face at height y (positive = towards the car centre). */
function faceWarp(s: BodySpec, y: number, z: number): number {
  let dz = 0;
  const wz = s.warpZ ?? 0.55;
  if (z < wz) {
    const w = (1 - z / wz) ** 2;
    const f = y > s.bumpY ? s.noseK * Math.min(1, (y - s.bumpY) / (s.noseH ?? 0.4)) ** 1.5 : 0.11 * ((s.bumpY - y) / Math.max(0.05, s.bumpY - s.gc)) ** 2;
    dz += f * w;
  }
  if (z > s.L - 0.45) {
    const w = (1 - (s.L - z) / 0.45) ** 2;
    const yb = s.bumperTopR - 0.12;
    const f = y > yb ? s.tailK * Math.min(1, (y - yb) / 0.5) ** 1.5 : 0.09 * ((yb - y) / Math.max(0.05, yb - s.gc)) ** 2;
    dz -= f * w;
  }
  return dz;
}

export const NJ = 16;
/** ring rows where the shading normal is split (rocker, shoulder crease, belt, glass seal, glass top) */
const PATCHES: [number, number][] = [[0, 3], [3, 7], [7, 8], [8, 9], [9, 11], [11, 15]];
/** ring rows emitted per level of detail (patch boundaries always kept; arc lengths come from the full ring) */
const ROWS: number[][] = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [0, 1, 2, 3, 5, 7, 8, 9, 11, 13, 15],
  [0, 3, 5, 7, 8, 9, 11, 13, 15],
];

interface Ring {
  x: Float64Array;
  y: Float64Array;
}

/** Right-half ring (x >= 0) at station z (z from the front bumper). */
function ringAt(s: BodySpec, z: number, arches: boolean, o: Ring): void {
  const top = topAt(s, z);
  const belt = lerp(s.beltF, s.beltR, clamp01(z / s.L));
  const yb = Math.min(belt, top - 0.015);
  const yt = Math.max(yb, top - (s.drop ?? 0.075));
  const bus = !!s.bus;
  const gh = yt - yb;
  const g = clamp01(gh / 0.2);
  // arches
  const A = archOf(s);
  let ys = s.sill, af = 0, flare = 0;
  for (const az of A.axles) {
    const dz = Math.abs(z - az);
    if (dz < A.Ra + 0.25) flare = Math.max(flare, 0.014 * (1 - clamp01((dz - A.Ra) / 0.25)));
    if (arches && dz < A.Ra) {
      const ya = A.yc + Math.sqrt(A.Ra * A.Ra - dz * dz);
      if (ya > ys) {
        ys = ya;
        af = 1;
      }
    }
  }
  if (!arches) flare = 0;
  const hwL = planHW(s, z, s.rF, s.rR) + flare;
  const hwH = planHW(s, z, Math.min(s.rF * 1.45, 0.9), Math.min(s.rR * 1.3, 0.7));
  ys = Math.min(ys, yb - 0.12);
  const X = o.x, Y = o.y;
  X[0] = 0; Y[0] = s.gc;
  X[1] = Math.max(0.05, hwL - 0.34); Y[1] = s.gc;
  X[2] = Math.max(0.06, hwL - 0.3); Y[2] = af ? ys - 0.035 : s.gc + 0.004;
  X[3] = hwL - (af ? 0.024 : bus ? 0.04 : 0.095); Y[3] = ys;
  X[4] = hwL - (af ? 0.008 : bus ? 0.012 : 0.04); Y[4] = ys + 0.055;
  const yl = ys + 0.055, span = Math.max(0.02, yb - 0.03 - yl);
  X[5] = hwL - 0.002; Y[5] = yl + span * 0.45;
  X[6] = hwL - 0.012; Y[6] = yl + span * 0.82;
  X[7] = hwL - (bus ? 0.008 : 0.026); Y[7] = yb - 0.03;
  X[8] = hwL - (bus ? 0.018 : 0.055); Y[8] = yb;
  const tn = Math.tan(s.tumble);
  const hg0 = Math.min(hwL, hwH + 0.02) - (s.inset ?? 0.075);
  X[9] = hg0; Y[9] = yb + 0.012 * g;
  X[10] = hg0 - tn * gh * 0.5 + 0.004 * g; Y[10] = yb + gh * 0.5;
  X[11] = hg0 - tn * gh; Y[11] = yt;
  X[12] = X[11] - 0.02 * g; Y[12] = yt + 0.022 * g;
  X[13] = lerp(Math.min(hg0, hwH - 0.13), X[11] - 0.075, g); Y[13] = Math.min(top - 0.004, lerp(yb + (top - yb) * 0.62, yt + 0.056, g));
  X[14] = X[13] * 0.52; Y[14] = top - 0.006;
  X[15] = 0; Y[15] = top + 0.004;
  if (bus) {
    // tall roof band above the windows (displays, livery), tight roof-edge radius
    X[12] = X[11] - 0.008; Y[12] = yt + (top - yt) * 0.62;
    X[13] = X[11] - 0.12; Y[13] = top - 0.03;
    X[14] = X[13] * 0.55; Y[14] = top - 0.002;
  }
  for (let j = 1; j < NJ; j++) if (Y[j] < Y[j - 1] && j >= 3 && j <= 12) Y[j] = Y[j - 1];
}

function stationsFor(s: BodySpec, lod: number): number[] {
  const step = (lod === 0 ? 0.12 : lod === 1 ? 0.45 : 1.1) * (s.stepK ?? 1);
  const zs: number[] = [];
  for (let z = 0; z <= s.L + 1e-6; z += step) zs.push(z);
  zs.push(s.L);
  const nE = lod === 0 ? 6 : lod === 1 ? 3 : 2;
  for (let k = 1; k <= nE; k++) {
    const c = 1 - Math.cos(((k / nE) * Math.PI) / 2);
    zs.push(s.rF * c * 1.45, s.L - s.rR * c * 1.3);
  }
  if (lod < 2) zs.push(0.03, s.L - 0.03);
  for (const z of [s.cowlZ, s.roofFZ, s.roofRZ, s.rgZ]) {
    zs.push(z);
    if (lod === 0) zs.push(z - 0.06, z + 0.06);
  }
  if (lod < 2) {
    const A = archOf(s);
    const n = lod === 0 ? 12 : 5;
    for (const az of A.axles) {
      for (let k = 0; k <= n; k++) zs.push(az - A.Ra * 0.999 + (2 * A.Ra * 0.999 * k) / n);
      zs.push(az - A.Ra * 1.004, az + A.Ra * 1.004);
      if (lod === 0) zs.push(az - A.Ra - 0.1, az + A.Ra + 0.1);
    }
  }
  const arr = zs.filter((z) => z >= 0 && z <= s.L).sort((a, b) => a - b);
  const out: number[] = [];
  const minGap = lod === 0 ? 0.0015 : lod === 1 ? 0.02 : 0.08;
  for (const z of arr) if (out.length === 0 || z - out[out.length - 1] > minGap) out.push(z);
  if (out[out.length - 1] < s.L - 1e-4) out.push(s.L);
  return out;
}

export interface ShellOpts {
  type: number;
  lod: number;
  /** near level: window pixels are cut from the body and drawn by the glass mesh */
  cut: boolean;
  /** rows to emit (glass mesh: [9, 15]) */
  rows?: [number, number];
}

/**
 * Emit the lofted shell into `b` (attributes aPart, aBody, aWheel = cabin parameters for the faked interior of distant
 * levels). Local frame: forward -Z, origin on the ground at the footprint centre.
 */
export function bodyShell(b: GeoBuf, s: BodySpec, o: ShellOpts): void {
  const zs = stationsFor(s, o.lod);
  const ns = zs.length;
  // columns: front centre, stations, rear centre
  const nc = ns + 2;
  const PX = new Float64Array(nc * NJ), PY = new Float64Array(nc * NJ), PZ = new Float64Array(nc * NJ);
  const SB = new Float64Array(nc * NJ), ST = new Float64Array(nc * NJ);
  const ring: Ring = { x: new Float64Array(NJ), y: new Float64Array(NJ) };
  const cum = new Float64Array(NJ);
  for (let i = 0; i < ns; i++) {
    ringAt(s, zs[i], o.lod < 2, ring);
    cum[0] = 0;
    for (let j = 1; j < NJ; j++) cum[j] = cum[j - 1] + Math.hypot(ring.x[j] - ring.x[j - 1], ring.y[j] - ring.y[j - 1]);
    for (let j = 0; j < NJ; j++) {
      const k = (i + 1) * NJ + j;
      PX[k] = ring.x[j];
      PY[k] = ring.y[j];
      PZ[k] = zs[i] + faceWarp(s, ring.y[j], zs[i]);
      SB[k] = cum[j] - cum[8];
      ST[k] = cum[j] - cum[11];
    }
  }
  for (let j = 0; j < NJ; j++) {
    const f = NJ + j, r = ns * NJ + j;
    PX[j] = 0; PY[j] = PY[f]; PZ[j] = PZ[f]; SB[j] = SB[f]; ST[j] = ST[f];
    const k = (ns + 1) * NJ + j;
    PX[k] = 0; PY[k] = PY[r]; PZ[k] = PZ[r]; SB[k] = SB[r]; ST[k] = ST[r];
  }
  const partV = BPART.body + 32 * o.type + (o.cut ? 1024 : 0);
  const zf0 = frontZ(s);
  const zFS = s.zFS + zf0, zRS = s.bus ? -99 : s.zRS > 0 ? s.zRS + zf0 : zFS - 0.01;
  const [r0, r1] = o.rows ?? [0, NJ - 1];
  const nrm = new Float64Array(nc * NJ * 3);
  const sel = ROWS[Math.min(2, o.lod)];
  for (const [p0, p1] of PATCHES) {
    const j0 = Math.max(p0, r0), j1 = Math.min(p1, r1);
    if (j1 <= j0) continue;
    const J = sel.filter((j) => j >= j0 && j <= j1);
    // area-weighted normals inside the patch (right side; left mirrored)
    nrm.fill(0);
    for (let i = 0; i < nc - 1; i++)
      for (let m = 0; m < J.length - 1; m++) {
        const a = i * NJ + J[m], bq = i * NJ + J[m + 1], c = bq + NJ, d = a + NJ;
        // quad a(i,j) b(i,j+1) c(i+1,j+1) d(i+1,j): outward on the right side
        const n1 = triN(PX, PY, PZ, a, bq, c), n2 = triN(PX, PY, PZ, a, c, d);
        for (const v of [a, bq, c, d]) {
          nrm[v * 3] += n1[0] + n2[0];
          nrm[v * 3 + 1] += n1[1] + n2[1];
          nrm[v * 3 + 2] += n1[2] + n2[2];
        }
      }
    for (const side of [1, -1]) {
      const base = b.count;
      for (let i = 0; i < nc; i++)
        for (const j of J) {
          const k = i * NJ + j;
          let nx = nrm[k * 3], ny = nrm[k * 3 + 1], nz = nrm[k * 3 + 2];
          const l = Math.hypot(nx, ny, nz);
          if (l < 1e-9) {
            nx = 1; ny = 0; nz = 0;
          } else {
            nx /= l; ny /= l; nz /= l;
          }
          b.set('aPart', partV).set('aBody', PZ[k], j / (NJ - 1), SB[k], ST[k]).set('aWheel', s.seatY + 0.56, zFS, zRS, 0).set('aUv', 0, 0);
          b.vert(side * PX[k], PY[k], PZ[k] + zf0, side * nx, ny, nz);
        }
      const w = J.length;
      for (let i = 0; i < nc - 1; i++)
        for (let j = 0; j < w - 1; j++) {
          const a = base + i * w + j, bq = a + 1, c = a + w + 1, d = a + w;
          if (side > 0) {
            b.tri(a, bq, c);
            b.tri(a, c, d);
          } else {
            b.tri(a, c, bq);
            b.tri(a, d, c);
          }
        }
    }
  }
}

function triN(X: Float64Array, Y: Float64Array, Z: Float64Array, a: number, b: number, c: number): V3 {
  const ux = X[b] - X[a], uy = Y[b] - Y[a], uz = Z[b] - Z[a];
  const vx = X[c] - X[a], vy = Y[c] - Y[a], vz = Z[c] - Z[a];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

/** Body surface sample used to place details: half width and height at (z from front, ring point j). */
export function surfaceAt(s: BodySpec, z: number, j: number): { x: number; y: number; z: number } {
  const ring: Ring = { x: new Float64Array(NJ), y: new Float64Array(NJ) };
  ringAt(s, z, true, ring);
  return { x: ring.x[j], y: ring.y[j], z: z + faceWarp(s, ring.y[j], z) + frontZ(s) };
}
export function topY(s: BodySpec, z: number): number {
  return topAt(s, z);
}
export function beltY(s: BodySpec, z: number): number {
  return Math.min(lerp(s.beltF, s.beltR, clamp01(z / s.L)), topAt(s, z) - 0.015);
}
/** z (local) of the nose / tail face at height y. */
export function faceZ(s: BodySpec, y: number, rear: boolean): number {
  return frontZ(s) + (rear ? s.L : 0) + faceWarp(s, y, rear ? s.L : 0);
}

// ───────────────────────── wheels ─────────────────────────

/**
 * Lathed wheel: tyre with rounded shoulders and bulging sidewalls, alloy rim with lip, barrel step and a dished spoke
 * face (spokes drawn per pixel). aWheel = hub + type (1 rolls, 2 rolls + steers) + R.
 */
export function wheelLathe(b: GeoBuf, x: number, y: number, z: number, R: number, tw: number, rimF: number, seg: number, side: number, front: boolean, simple = false): void {
  const hw = tw / 2, rr = R * rimF;
  b.set('aWheel', x, y, z, (front ? 2 : 1) + Math.min(0.999, R)).set('aUv', 0, 0).set('aBody', -1, 0, 0, 0);
  const sw = (R - rr);
  const tyre: [number, number][] = simple
    ? [[-hw, rr], [-hw, R * 0.97], [-hw * 0.8, R], [hw * 0.8, R], [hw, R * 0.97], [hw, rr]]
    : [
        [-hw * 0.85, rr * 1.01], [-hw * 1.0, rr + sw * 0.5], [-hw * 0.93, R - sw * 0.12], [-hw * 0.72, R * 0.997],
        [hw * 0.72, R * 0.997], [hw * 0.93, R - sw * 0.12], [hw * 1.0, rr + sw * 0.62], [hw * 0.97, rr + sw * 0.3], [hw * 0.82, rr * 1.01],
      ];
  const rim: [number, number][] = simple
    ? [[hw * 0.9, rr], [hw * 0.75, 0]]
    : [[hw * 0.82, rr * 1.0], [hw * 0.86, rr * 0.965], [hw * 0.74, rr * 0.93], [hw * 0.5, rr * 0.9], [hw * 0.58, rr * 0.84], [hw * 0.45, rr * 0.4], [hw * 0.55, rr * 0.2], [hw * 0.5, 0]];
  lathe(b, tyre, x, y, z, seg, side, BPART.tyre);
  lathe(b, rim, x, y, z, seg, side, BPART.rim);
  b.set('aWheel', 0, 0, 0, 0);
}

function lathe(b: GeoBuf, prof: [number, number][], x: number, y: number, z: number, seg: number, side: number, part: number): void {
  b.set('aPart', part);
  const n = prof.length;
  // 2D normals of the profile (outward = away from the axis / outward along x), averaged at the joints
  const pn: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = prof[Math.max(0, i - 1)], c = prof[Math.min(n - 1, i + 1)];
    const tx = c[0] - a[0], tr = c[1] - a[1];
    // profile runs from inner (-x) to outer (+x): (-tr, tx) points away from the axis on the tread, outward on the sidewall
    let nx = -tr, nr = tx;
    const l = Math.hypot(nx, nr) || 1;
    nx /= l; nr /= l;
    pn.push([nx, nr]);
  }
  const base = b.count;
  for (let i = 0; i < n; i++) {
    for (let k = 0; k <= seg; k++) {
      const t = (k / seg) * Math.PI * 2;
      const c = Math.cos(t), sn = Math.sin(t);
      const [px, pr] = prof[i];
      const [nx, nr] = pn[i];
      b.vert(x + side * px, y + c * pr, z + sn * pr, side * nx, c * nr, sn * nr);
    }
  }
  for (let i = 0; i < n - 1; i++)
    for (let k = 0; k < seg; k++) {
      const a = base + i * (seg + 1) + k, bq = a + 1, c = a + seg + 2, d = a + seg + 1;
      if (side > 0) {
        b.tri(a, bq, c);
        b.tri(a, c, d);
      } else {
        b.tri(a, c, bq);
        b.tri(a, d, c);
      }
    }
}

// ───────────────────────── cabin ─────────────────────────

const M4 = new Matrix4();
const R4 = new Matrix4();
function boxR(b: GeoBuf, cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, rotX = 0): void {
  M4.makeTranslation(cx, cy, cz);
  if (rotX) M4.multiply(R4.makeRotationX(rotX));
  b.transform(M4);
  b.box(0, 0, 0, sx, sy, sz);
  b.transform(null);
}

/** Dashboard, steering wheel, seats with headrests, rear bench or bulkhead (near level only). */
export function cabin(b: GeoBuf, s: BodySpec): void {
  const zf = frontZ(s);
  const sy = s.seatY;
  const belt = beltY(s, s.zFS);
  const hw = s.W / 2 - 0.16;
  b.set('aWheel', 0, 0, 0, 0).set('aUv', 0, 0).set('aBody', -1, 0, 0, 0);
  // dashboard: from just behind the windscreen base to the driver's knees
  b.set('aPart', BPART.cabin);
  const dz0 = s.cowlZ + 0.14, dz1 = s.zFS - 0.62;
  const dTop = Math.min(beltY(s, s.cowlZ) + 0.02, topAt(s, dz0 + 0.04) - 0.06);
  boxR(b, 0, dTop - 0.16, zf + (dz0 + dz1) / 2, hw * 2, 0.32, Math.max(0.2, dz1 - dz0));
  boxR(b, 0, dTop - 0.42, zf + dz1 - 0.05, hw * 2 - 0.1, 0.22, 0.22);
  // instrument binnacle and centre console
  boxR(b, -0.37, dTop + 0.03, zf + dz1 - 0.12, 0.34, 0.07, 0.16);
  boxR(b, 0, sy - 0.02, zf + s.zFS - 0.25, 0.2, 0.22, 0.7);
  // steering wheel (tilted ring) + column
  b.set('aPart', BPART.trim);
  const wc: V3 = [-0.37, sy + 0.38, zf + s.zFS - 0.47];
  const tilt = 0.42;
  const rings: { c: V3; rx: number; rz: number }[] = [];
  for (let k = 0; k <= 18; k++) {
    const t = (k / 18) * Math.PI * 2;
    const ex = Math.cos(t) * 0.185, ey = Math.sin(t) * 0.185;
    rings.push({ c: [wc[0] + ex, wc[1] + ey * Math.cos(tilt), wc[2] + ey * Math.sin(tilt)], rx: 0.016, rz: 0.016 });
  }
  b.tube(rings, 6, false, false);
  b.tube([{ c: wc, rx: 0.03, rz: 0.03 }, { c: [wc[0], wc[1] + 0.12, wc[2] - 0.32], rx: 0.035, rz: 0.035 }], 6, true, false);
  boxR(b, wc[0], wc[1], wc[2], 0.12, 0.09, 0.05, tilt);
  // seats
  b.set('aPart', BPART.seat);
  const seat = (x: number, z: number, w: number, head: number[]) => {
    boxR(b, x, sy - 0.06, zf + z - 0.12, w, 0.13, 0.5, -0.06);
    boxR(b, x, sy + 0.27, zf + z + 0.16, w, 0.62, 0.13, -0.22);
    for (const hx of head) boxR(b, x + hx, sy + 0.68, zf + z + 0.25, 0.25, 0.17, 0.1, -0.1);
  };
  seat(-0.37, s.zFS, 0.5, [0]);
  seat(0.37, s.zFS, 0.5, [0]);
  if (s.zRS > 0) {
    seat(0, s.zRS, hw * 2 - 0.08, [-0.42, 0.42]);
    // parcel shelf / boot cover
    b.set('aPart', BPART.cabin);
    const zr = s.zRS + 0.3, zEnd = s.L - 0.35;
    if (zEnd > zr + 0.1) boxR(b, 0, beltY(s, zr) - 0.02, zf + (zr + zEnd) / 2, hw * 2 - 0.04, 0.03, zEnd - zr);
  } else {
    // bulkhead behind the cab
    b.set('aPart', BPART.cabin);
    boxR(b, 0, (s.gc + s.H) / 2, zf + s.zFS + 0.42, hw * 2 + 0.06, s.H - s.gc - 0.12, 0.04);
  }
}

// ───────────────────────── exterior details ─────────────────────────

/** Mirrors (body-coloured caps on black bases), flush door handles, number plates, roof rails, shark-fin antenna. */
export function exterior(b: GeoBuf, s: BodySpec, lod: number, plateUV: [number, number, number, number]): void {
  b.set('aWheel', 0, 0, 0, 0).set('aUv', 0, 0).set('aBody', -1, 0, 0, 0);
  const zf = frontZ(s);
  const van = (s.flags & FLAG.van) !== 0;
  // mirrors
  const mz = s.zA + 0.06;
  const mb = beltY(s, mz);
  const sx = surfaceAt(s, mz, 8).x;
  for (const side of [-1, 1]) {
    b.set('aPart', BPART.trim);
    boxR(b, side * (sx + 0.03), mb + 0.035, zf + mz, 0.08, 0.05, 0.1);
    b.set('aPart', BPART.paint);
    const c: V3 = [side * (sx + 0.13), mb + (van ? 0.14 : 0.1), zf + mz + 0.02];
    const r: V3 = [0.105, van ? 0.17 : 0.06, 0.045];
    if (lod === 0) {
      // housing: half ellipsoid opening backwards, closed by the glass
      M4.makeTranslation(c[0], c[1], c[2]).multiply(R4.makeRotationX(-Math.PI / 2));
      b.transform(M4);
      b.ellipsoid([0, 0, 0], [r[0], r[2] * 1.5, r[1]], 12, 6, 0, Math.PI / 2);
      b.transform(null);
    }
    else b.box(c[0], c[1], c[2], r[0] * 2, r[1] * 2, r[2] * 1.6);
    if (lod === 0) {
      // mirror glass facing back
      b.set('aPart', BPART.mirror);
      const base = b.count;
      const n = 12;
      const zc = c[2] + 0.004;
      b.vert(c[0], c[1], zc, 0, 0, 1);
      for (let k = 0; k <= n; k++) {
        const t = (k / n) * Math.PI * 2;
        b.vert(c[0] + Math.cos(t) * r[0] * 0.97, c[1] + Math.sin(t) * r[1] * 0.97, zc, 0, 0, 1);
      }
      for (let k = 0; k < n; k++) b.tri(base, base + 1 + k, base + 2 + k);
    }
  }
  if (lod === 2) return;
  // door handles (body colour, slightly proud)
  b.set('aPart', BPART.paint);
  const handles = van ? [s.doors[1] - 0.16, s.doors[2] - 0.12] : s.zRS > 0 ? [s.doors[1] - 0.17, s.doors[2] - 0.14] : [s.doors[1] - 0.17];
  for (const hz of handles) {
    const y = beltY(s, hz) - 0.075;
    const p = surfaceAt(s, hz, 6);
    for (const side of [-1, 1]) boxR(b, side * (p.x + 0.006), y, zf + hz, 0.022, 0.03, 0.17);
  }
  // plates (follow the face slope)
  b.set('aPart', BPART.plate);
  const plate = (yc: number, rear: boolean) => {
    const y0 = yc - 0.055, y1 = yc + 0.055;
    const z0 = faceZ(s, y0, rear) + (rear ? 0.008 : -0.008), z1 = faceZ(s, y1, rear) + (rear ? 0.008 : -0.008);
    const w = 0.26;
    const [u0, v0, u1, v1] = plateUV;
    const n: V3 = rear ? [0, 0, 1] : [0, 0, -1];
    const base = b.count;
    const xs = rear ? [-w, w] : [w, -w];
    b.set('aUv', u0, v0); b.vert(xs[0], y0, z0, ...n);
    b.set('aUv', u1, v0); b.vert(xs[1], y0, z0, ...n);
    b.set('aUv', u1, v1); b.vert(xs[1], y1, z1, ...n);
    b.set('aUv', u0, v1); b.vert(xs[0], y1, z1, ...n);
    b.tri(base, base + 1, base + 2);
    b.tri(base, base + 2, base + 3);
    b.set('aUv', 0, 0);
  };
  plate(s.plateF, false);
  if (s.plateR > 0) plate(s.plateR, true);
  if (lod > 0) return;
  // roof rails / shark fin
  if (s.flags & FLAG.rails) {
    b.set('aPart', BPART.trim);
    const z0 = s.roofFZ + 0.15, z1 = s.roofRZ - 0.05;
    for (const side of [-1, 1]) {
      const pts: { c: V3; rx: number; rz: number }[] = [];
      for (let k = 0; k <= 6; k++) {
        const z = lerp(z0, z1, k / 6);
        const p = surfaceAt(s, z, 13);
        const lift = 0.035 * Math.sin((k / 6) * Math.PI) ** 0.3;
        pts.push({ c: [side * (p.x + 0.01), p.y + 0.012 + lift, zf + z], rx: 0.016, rz: 0.012 });
      }
      b.tube(pts, 5, true, true);
    }
  } else if (!van) {
    b.set('aPart', BPART.trim);
    const z = s.roofRZ - 0.18;
    const y = topAt(s, z);
    M4.makeTranslation(0, y + 0.03, zf + z);
    b.transform(M4);
    b.tube([{ c: [0, -0.03, -0.09], rx: 0.02, rz: 0.02 }, { c: [0, 0.02, 0.0], rx: 0.016, rz: 0.03 }, { c: [0, -0.02, 0.05], rx: 0.01, rz: 0.01 }], 6, true, true);
    b.transform(null);
  }
}

// ───────────────────────── buses ─────────────────────────

/** Seat surfaces of a bus section (local coordinates, facing forward): passengers are seated here by the crowd. */
export function busSeats(s: BodySpec): V3[] {
  const out: V3[] = [];
  if (!s.bus) return out;
  const zf = frontZ(s);
  const doors = s.bus.doors;
  const free = (z0: number, z1: number) => doors.every(([a, b]) => z1 < a - 0.1 || z0 > b + 0.1);
  const A = archOf(s);
  for (let z = s.bus.z0 + 1.6; z < s.L - 0.9; z += 0.78) {
    if (!free(z - 0.35, z + 0.35)) continue;
    // podium seats over the wheel arches and in the rear are higher
    const high = A.axles.some((az) => Math.abs(z - az) < A.Ra + 0.3) || z > s.L - 3.2;
    const y = high ? 1.0 : 0.82;
    for (const x of [-1.0, -0.56, 0.56, 1.0]) {
      // kerb side (right): single seats next to the doors area
      if (x > 0 && x < 0.8 && z < s.bus.z0 + 5) continue;
      out.push([x, y, zf + z]);
    }
  }
  return out;
}

/** Low floor, seat rows, stanchions and rails, driver's cab (near level). Interior parts carry the body type. */
export function busCabin(b: GeoBuf, s: BodySpec, type: number): void {
  const zf = frontZ(s);
  const hw = s.W / 2 - 0.08;
  const T = 32 * type;
  b.set('aWheel', 0, 0, 0, 0).set('aUv', 0, 0).set('aBody', -1, 0, 0, 0);
  // floor
  b.set('aPart', BPART.cabin + T);
  boxR(b, 0, 0.36, zf + s.L / 2, hw * 2, 0.04, s.L - 0.2);
  // seats (cushion + back + podium)
  b.set('aPart', BPART.seat + T);
  for (const [x, y, z] of busSeats(s)) {
    boxR(b, x, y - 0.05, z - 0.05, 0.42, 0.1, 0.42);
    boxR(b, x, y + 0.3, z + 0.2, 0.42, 0.62, 0.07, -0.12);
    if (y > 0.9) {
      b.set('aPart', BPART.cabin + T);
      boxR(b, x, (y + 0.36) / 2, z, 0.44, y - 0.4, 0.5);
      b.set('aPart', BPART.seat + T);
    }
  }
  // stanchions and ceiling rails
  b.set('aPart', BPART.chrome + T);
  const yc = s.H - 0.32;
  for (let z = (s.bus?.z0 ?? 0) + 1.9; z < s.L - 1; z += 1.56)
    for (const x of [-0.36, 0.36]) b.tube([{ c: [x, 0.36, zf + z], rx: 0.018, rz: 0.018 }, { c: [x, yc, zf + z], rx: 0.018, rz: 0.018 }], 6, false, false);
  for (const x of [-0.36, 0.36]) b.tube([{ c: [x, yc, zf + 1.2], rx: 0.016, rz: 0.016 }, { c: [x, yc, zf + s.L - 0.6], rx: 0.016, rz: 0.016 }], 5, false, false);
  if (s.seatY < 0) return;
  // driver's cab: dashboard, wheel, seat, partition
  b.set('aPart', BPART.cabin + T);
  boxR(b, 0, 0.98, zf + 0.42, hw * 2 - 0.1, 0.36, 0.45);
  const dx = s.driverX ?? -0.78;
  boxR(b, dx + 0.38, 1.0, zf + s.zFS + 0.45, 0.04, 1.3, 0.9);
  boxR(b, dx, 1.05, zf + s.zFS + 0.55, 0.9, 1.3, 0.04);
  b.set('aPart', BPART.seat + T);
  boxR(b, dx, s.seatY - 0.06, zf + s.zFS - 0.1, 0.5, 0.12, 0.5);
  boxR(b, dx, s.seatY + 0.33, zf + s.zFS + 0.2, 0.5, 0.7, 0.12, -0.18);
  b.set('aPart', BPART.trim + T);
  const wc: V3 = [dx, s.seatY + 0.22, zf + s.zFS - 0.5];
  const rings: { c: V3; rx: number; rz: number }[] = [];
  for (let k = 0; k <= 18; k++) {
    const t = (k / 18) * Math.PI * 2;
    rings.push({ c: [wc[0] + Math.cos(t) * 0.25, wc[1] + Math.sin(t) * 0.25 * 0.5, wc[2] + Math.sin(t) * 0.25 * 0.86], rx: 0.018, rz: 0.018 });
  }
  b.tube(rings, 6, false, false);
}

/** Mirrors on arms, roof pods, plates, bellows (rear section). */
export function busExterior(b: GeoBuf, s: BodySpec, lod: number, plateUV: [number, number, number, number]): void {
  b.set('aWheel', 0, 0, 0, 0).set('aUv', 0, 0).set('aBody', -1, 0, 0, 0);
  const zf = frontZ(s);
  const front = (s.flags & FLAG.noFront) === 0;
  // roof pods (air conditioning, batteries): secondary colour
  b.set('aPart', 16);
  if (front) {
    boxR(b, 0, s.H + 0.13, zf + 3.2, s.W * 0.66, 0.26, 2.6);
    if (lod < 2) boxR(b, 0, s.H + 0.09, zf + 3.2, s.W * 0.72, 0.16, 2.75);
  } else boxR(b, 0, s.H + 0.11, zf + s.L - 1.4, s.W * 0.6, 0.22, 1.6);
  if (front) {
    // mirrors on arms ahead of the windscreen
    b.set('aPart', BPART.trim);
    for (const sd of [-1, 1]) {
      const x = sd * (s.W / 2 + 0.06);
      b.tube([{ c: [sd * (s.W / 2 - 0.05), 2.55, zf + 0.25], rx: 0.025, rz: 0.025 }, { c: [x, 2.62, zf - 0.12], rx: 0.025, rz: 0.025 }, { c: [x + sd * 0.06, 2.45, zf - 0.32], rx: 0.025, rz: 0.025 }], 6, true, true);
      boxR(b, x + sd * 0.06, 2.2, zf - 0.36, 0.2, 0.42, 0.1);
      if (lod === 0) {
        b.set('aPart', BPART.mirror);
        boxR(b, x + sd * 0.06, 2.2, zf - 0.31, 0.17, 0.38, 0.005);
        b.set('aPart', BPART.trim);
      }
    }
  } else {
    // bellows: ribbed rubber between the sections (in front of the rear section)
    b.set('aPart', BPART.trim);
    const n = lod === 0 ? 9 : 3;
    for (let k = 0; k < n; k++) {
      const z = zf - 0.05 - (k + 0.5) * (0.62 / n);
      const big = k % 2 === 0;
      boxR(b, 0, 1.72, z, s.W - (big ? 0.12 : 0.2), 2.6 - (big ? 0 : 0.08), 0.62 / n);
    }
  }
  if (lod === 2) return;
  b.set('aPart', BPART.plate);
  const plate = (yc: number, rear: boolean) => {
    const y0 = yc - 0.055, y1 = yc + 0.055;
    const z0 = faceZ(s, y0, rear) + (rear ? 0.012 : -0.012), z1 = faceZ(s, y1, rear) + (rear ? 0.012 : -0.012);
    const w = 0.26;
    const [u0, v0, u1, v1] = plateUV;
    const n: V3 = rear ? [0, 0, 1] : [0, 0, -1];
    const base = b.count;
    const xs = rear ? [-w, w] : [w, -w];
    b.set('aUv', u0, v0); b.vert(xs[0], y0, z0, ...n);
    b.set('aUv', u1, v0); b.vert(xs[1], y0, z0, ...n);
    b.set('aUv', u1, v1); b.vert(xs[1], y1, z1, ...n);
    b.set('aUv', u0, v1); b.vert(xs[0], y1, z1, ...n);
    b.tri(base, base + 1, base + 2);
    b.tri(base, base + 2, base + 3);
    b.set('aUv', 0, 0);
  };
  if (front) plate(s.plateF, false);
  if (s.plateR > 0) plate(s.plateR, true);
}

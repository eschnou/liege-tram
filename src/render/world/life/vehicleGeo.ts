/**
 * Procedural road-vehicle geometry (build time). Every vehicle is one indexed geometry with attributes
 *   position, normal, uv, aPart (material class PART + 32 × body type + 1024 × cut-window flag), aWheel (wheel hub xyz +
 *   type.radius for wheel vertices; interior parameters for glass vertices; 0 elsewhere), aBody (lofted car bodies:
 *   z from the front, ring parameter, arc lengths from the belt and the glass top; see vehicleBody.ts).
 * Cars, vans, taxi, emergency and the light truck's cab are built by vehicleBody.ts (three levels of detail, plus the
 * near level's window geometry), and so are the buses (buildLoftBus).
 * Local frame: forward = -Z, up = +Y, origin on the ground at the centre of the footprint (the simulation's pose).
 *
 * Bodies are lofted: a cross-section ring (sill, shoulder, belt, glass, roof) is evaluated at stations along the
 * length from a side profile (top line, belt line, wheel arches) and a plan profile (rounded corners), then the
 * strips between ring points get a class per segment (paint / glass / trim / underbody). End caps are bands between
 * mirrored ring points so that a bus front can be glass above the belt and paint below.
 */
import type { BufferGeometry } from 'three';
import { DISPLAY_UV, PLATE_UV, decalUV, DECAL } from './atlas.ts';
import { GeoBuf, type V3 } from './geo.ts';
import { BODY_SPECS, bodyShell, busCabin, busExterior, cabin, exterior, topY, TRUCK_CAB, wheelLathe, type BodySpec } from './vehicleBody.ts';

export const PART = {
  paint: 0, glass: 1, under: 2, trim: 3, chrome: 4, tyre: 5, rim: 6, head: 7, tail: 8, brake: 9, ind: 10, rev: 11,
  plate: 12, beacon: 13, display: 14, decal: 15, livery2: 16, taxi: 17, chequer: 18, bikeRim: 19, seat: 20, lampOff: 21,
  /** cabin plastics, lofted car body (classified per pixel), mirror glass */
  cabin: 22, body: 23, mirror: 24,
} as const;

/** Body types (geometry families). */
export const VT = {
  city: 0, hatch: 1, saloon: 2, estate: 3, suv: 4, mpv: 5, van: 6, taxi: 7, truck: 8, bus: 9, articF: 10, articR: 11,
  bicycle: 12, scooter: 13, ambulance: 14, cityVan: 15,
} as const;
export const VT_COUNT = 16;
export const VT_NAMES = ['city car', 'hatchback', 'saloon', 'estate', 'SUV', 'MPV', 'van', 'taxi', 'truck', 'bus', 'artic bus (front)', 'artic bus (rear)', 'bicycle', 'e-scooter', 'emergency', 'city van'];
/** levels of detail per type: 0 near (cabin, cut glass), 1 mid, 2 far */
export const VLODS = 3;

/** Lengths used for posing (front section of an articulated bus, etc.). */
export const ARTIC = { front: 11.1, rear: 6.9, hitchFromFront: 10.6 } as const;

const VATTR = { aUv: 2, aPart: 1, aWheel: 4, aBody: 4 };

// ───────────────────────── details ─────────────────────────

function uvQuad(b: GeoBuf, p0: V3, p1: V3, p2: V3, p3: V3, r: [number, number, number, number], flipU = false): void {
  const n = faceNrm(p0, p1, p2);
  const u0 = flipU ? r[2] : r[0], u1 = flipU ? r[0] : r[2];
  b.set('aUv', u0, r[1]);
  const a = b.vert(p0[0], p0[1], p0[2], n[0], n[1], n[2]);
  b.set('aUv', u1, r[1]);
  const c1 = b.vert(p1[0], p1[1], p1[2], n[0], n[1], n[2]);
  b.set('aUv', u1, r[3]);
  const c2 = b.vert(p2[0], p2[1], p2[2], n[0], n[1], n[2]);
  b.set('aUv', u0, r[3]);
  const c3 = b.vert(p3[0], p3[1], p3[2], n[0], n[1], n[2]);
  b.tri(a, c1, c2);
  b.tri(a, c2, c3);
}
function faceNrm(a: V3, b: V3, c: V3): V3 {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz) || 1;
  return [nx / l, ny / l, nz / l];
}

/** Front-facing (normal -Z) quad centred at x, y on the plane z, size w x h. */
function frontQuad(b: GeoBuf, x: number, y: number, z: number, w: number, h: number, r: [number, number, number, number]): void {
  uvQuad(b, [x + w / 2, y - h / 2, z], [x - w / 2, y - h / 2, z], [x - w / 2, y + h / 2, z], [x + w / 2, y + h / 2, z], r);
}
function rearQuad(b: GeoBuf, x: number, y: number, z: number, w: number, h: number, r: [number, number, number, number]): void {
  uvQuad(b, [x - w / 2, y - h / 2, z], [x + w / 2, y - h / 2, z], [x + w / 2, y + h / 2, z], [x - w / 2, y + h / 2, z], r);
}
/** Side quad on the plane x (normal sign(x) * X), centred at y, z (z local). */
function sideQuad(b: GeoBuf, x: number, y: number, z: number, len: number, h: number, r: [number, number, number, number]): void {
  const s = Math.sign(x);
  if (s > 0) uvQuad(b, [x, y - h / 2, z + len / 2], [x, y - h / 2, z - len / 2], [x, y + h / 2, z - len / 2], [x, y + h / 2, z + len / 2], r);
  else uvQuad(b, [x, y - h / 2, z - len / 2], [x, y - h / 2, z + len / 2], [x, y + h / 2, z + len / 2], [x, y + h / 2, z - len / 2], r);
}

function partBox(b: GeoBuf, part: number, cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, skip = ''): void {
  b.set('aPart', part).set('aWheel', 0, 0, 0, 0).set('aUv', 0, 0);
  b.box(cx, cy, cz, sx, sy, sz, skip);
}

// ───────────────────────── vehicles ─────────────────────────

function newBuf(): GeoBuf {
  return new GeoBuf(VATTR);
}

function emergencyKit(b: GeoBuf, p: { H: number; W: number; L: number; roofFZ: number; headY: number }, near: boolean): void {
  // chequer band on the lower sides and the bonnet front, light bar, side lettering
  const zf = -p.L / 2;
  partBox(b, PART.trim, 0, p.H + 0.03, zf + p.roofFZ + 0.25, p.W * 0.8, 0.05, 0.3, '');
  for (const s of [-1, 1]) partBox(b, PART.beacon, s * p.W * 0.3, p.H + 0.1, zf + p.roofFZ + 0.25, p.W * 0.28, 0.1, 0.24, '');
  for (const s of [-1, 1]) partBox(b, PART.beacon, s * p.W * 0.42, p.H - 0.05, p.L / 2 - 0.1, 0.15, 0.1, 0.12, '');
  if (!near) return;
  for (const s of [-1, 1]) {
    partBox(b, PART.beacon, s * 0.3, p.headY - 0.12, zf + 0.02, 0.12, 0.05, 0.04, '');
    b.set('aPart', PART.chequer).set('aWheel', 0, 0, 0, 0);
    const x = s * (p.W / 2 + 0.017);
    const zc = 0.25;
    sideQuad(b, x, 0.85, zc, p.L - 1.5, 0.42, [0, 0, 1, 1]);
    b.set('aPart', PART.decal);
    sideQuad(b, s * (p.W / 2 + 0.02), 1.55, 0.9, 1.9, 0.48, decalUV(DECAL.ambulance));
  }
  b.set('aPart', PART.chequer);
  frontQuad(b, 0, p.headY + 0.14, zf + 0.0, p.W * 0.6, 0.12, [0, 0, 1, 1]);
}

/** Lofted car / van body (vehicleBody.ts) with lathed wheels, details and, at the near level, the cabin. */
function buildBodyVehicle(t: number, lod: number): GeoBuf {
  const s = BODY_SPECS[t];
  if (t === VT.truck) return buildLoftTruck(lod);
  if (s.bus) return buildLoftBus(t, lod);
  const b = newBuf();
  bodyShell(b, s, { type: t, lod, cut: lod === 0 });
  const seg = lod === 0 ? 22 : lod === 1 ? 10 : 6;
  const x = s.W / 2 - s.tw / 2 - 0.035;
  [s.fo, s.fo + s.wb].forEach((az, i) => {
    for (const side of [-1, 1]) wheelLathe(b, side * x, s.R, az - s.L / 2, s.R, s.tw, s.rim, seg, side, i === 0, lod > 0);
  });
  exterior(b, s, lod, PLATE_UV);
  if (lod === 0) cabin(b, s);
  b.set('aBody', -1, 0, 0, 0);
  if (t === VT.taxi) taxiSign(b, s);
  if (t === VT.ambulance) emergencyKit(b, { H: s.H, W: s.W, L: s.L, roofFZ: s.roofFZ, headY: s.head[0] }, lod < 2);
  return b;
}

/** Light truck: lofted cab-over cab, cargo box (secondary colour), chassis, single front / dual rear wheels. */
function buildLoftTruck(lod: number): GeoBuf {
  const s = TRUCK_CAB;
  const L = 7.6, W = 2.3;
  const b = newBuf();
  bodyShell(b, s, { type: VT.truck, lod, cut: lod === 0 });
  exterior(b, s, lod, PLATE_UV);
  if (lod === 0) cabin(b, s);
  b.set('aBody', -1, 0, 0, 0);
  // cargo box with a slightly rounded front edge and a dark rear door frame
  const bz0 = -L / 2 + 2.22, bz1 = L / 2;
  partBox(b, PART.livery2, 0, 2.2, (bz0 + bz1) / 2, 2.46, 2.5, bz1 - bz0, '');
  partBox(b, PART.trim, 0, 0.94, (bz0 + bz1) / 2, 2.36, 0.08, bz1 - bz0, 'py');
  if (lod < 2) {
    partBox(b, PART.trim, 0, 2.2, bz1 + 0.005, 2.4, 2.44, 0.012, 'nz');
    partBox(b, PART.livery2, -0.6, 2.2, bz1 + 0.012, 1.14, 2.3, 0.012, 'nz');
    partBox(b, PART.livery2, 0.6, 2.2, bz1 + 0.012, 1.14, 2.3, 0.012, 'nz');
    for (const x of [-0.3, 0.3]) partBox(b, PART.chrome, x, 1.9, bz1 + 0.025, 0.03, 1.2, 0.02, '');
  }
  // chassis, side guards, rear bumper, fuel tank
  partBox(b, PART.under, 0, 0.74, 0.5, 0.9, 0.26, L - 1.4, '');
  for (const sd of [-1, 1]) partBox(b, PART.trim, sd * 1.12, 0.62, 0.85, 0.04, 0.24, 2.4, '');
  partBox(b, PART.trim, 0.85, 0.7, -0.6, 0.45, 0.4, 0.8, '');
  partBox(b, PART.trim, 0, 0.55, L / 2 - 0.1, 2.3, 0.15, 0.12, '');
  // wheels
  const seg = lod === 0 ? 22 : lod === 1 ? 10 : 6;
  const xw = W / 2 - 0.16, zr = L / 2 - 1.9;
  for (const sd of [-1, 1]) {
    wheelLathe(b, sd * xw, s.R, -L / 2 + s.fo, s.R, s.tw, s.rim, seg, sd, true, lod > 0);
    wheelLathe(b, sd * (xw + 0.02), s.R, zr, s.R, s.tw, s.rim, seg, sd, false, lod > 0);
    if (lod < 2) wheelLathe(b, sd * (xw - 0.24), s.R, zr, s.R, s.tw, 0.5, 12, sd, false, true);
    b.set('aBody', -1, 0, 0, 0);
    partBox(b, PART.trim, sd * (xw + 0.02), 1.0, zr, 0.36, 0.04, 1.15, '');
  }
  // lights on the box rear, rear plate
  for (const sd of [-1, 1]) {
    partBox(b, PART.tail, sd * (W / 2 - 0.2), 0.66, L / 2 - 0.04, 0.3, 0.12, 0.06, '');
    partBox(b, PART.ind, sd * (W / 2 - 0.42), 0.66, L / 2 - 0.04, 0.12, 0.12, 0.06, '');
  }
  if (lod < 2) {
    b.set('aPart', PART.plate).set('aWheel', 0, 0, 0, 0);
    rearQuad(b, 0, 0.45, L / 2 + 0.03, 0.52, 0.11, PLATE_UV);
  }
  return b;
}

/** City bus / articulated sections: lofted body (bays, doors, displays drawn per pixel), wheels, pods, cabin. */
function buildLoftBus(t: number, lod: number): GeoBuf {
  const s = BODY_SPECS[t];
  const b = newBuf();
  bodyShell(b, s, { type: t, lod, cut: lod === 0 });
  const seg = lod === 0 ? 22 : lod === 1 ? 10 : 6;
  const x = s.W / 2 - s.tw / 2 - 0.05;
  const axles = t === VT.articR ? [s.fo] : [s.fo, s.fo + s.wb];
  axles.forEach((az, i) => {
    for (const side of [-1, 1]) wheelLathe(b, side * x, s.R, az - s.L / 2, s.R, s.tw, s.rim, seg, side, i === 0 && t !== VT.articR, lod > 0);
  });
  busExterior(b, s, lod, PLATE_UV);
  if (lod === 0) busCabin(b, s, t);
  return b;
}

function taxiSign(b: GeoBuf, s: BodySpec): void {
  const zc = (s.roofFZ + s.roofRZ) / 2 - 0.1;
  const y = topY(s, zc) + 0.01;
  const z = zc - s.L / 2;
  partBox(b, PART.trim, 0, y + 0.01, z, 0.12, 0.02, 0.2, '');
  partBox(b, PART.taxi, 0, y + 0.1, z, 0.55, 0.16, 0.16, 'pz nz');
  b.set('aPart', PART.taxi);
  frontQuad(b, 0, y + 0.1, z - 0.081, 0.55, 0.16, decalUV(DECAL.taxi));
  rearQuad(b, 0, y + 0.1, z + 0.081, 0.55, 0.16, decalUV(DECAL.taxi));
}

/** Window surfaces of the near level (drawn by the transparent glass mesh). */
function buildBodyGlass(t: number): GeoBuf {
  const b = newBuf();
  bodyShell(b, BODY_SPECS[t], { type: t, lod: 0, cut: true, rows: [9, 15] });
  return b;
}

/** Bicycle (rider is a figure drawn by the pedestrian mesh). Geometry for frame + wheels; 1.8 m long. */
export const BIKE = { saddleY: 0.92, saddleZ: 0.2, barY: 1.0, barZ: -0.42, gripX: 0.27, crankY: 0.3, crankZ: 0.0, crank: 0.17, wheelZ: 0.53, R: 0.34 } as const;
export const SCOOTER = { deckY: 0.16, barY: 1.02, barZ: -0.46, gripX: 0.24, wheelZ: 0.45, R: 0.11 } as const;

function tubeBetween(b: GeoBuf, a: V3, c: V3, r: number, seg = 5): void {
  b.tube([{ c: a, rx: r, rz: r }, { c, rx: r, rz: r }], seg, false, false);
}

function buildBicycle(): GeoBuf {
  const b = newBuf();
  const { R, wheelZ } = BIKE;
  for (const z of [-wheelZ, wheelZ]) {
    const front = z < 0;
    b.set('aWheel', 0, R, z, (front ? 2 : 1) + R).set('aUv', 0, 0);
    b.set('aPart', PART.tyre);
    b.cylX(0, R, z, R, 0.02, 20, false);
    for (const s of [-1, 1]) {
      b.set('aPart', PART.bikeRim);
      const c = b.vert(s * 0.012, R, z, s, 0, 0);
      const f = b.count;
      for (let k = 0; k <= 20; k++) {
        const t = (k / 20) * Math.PI * 2;
        b.vert(s * 0.012, R + Math.cos(t) * R * 0.94, z + Math.sin(t) * R * 0.94, s, 0, 0);
      }
      for (let k = 0; k < 20; k++) {
        if (s > 0) b.tri(c, f + k, f + k + 1);
        else b.tri(c, f + k + 1, f + k);
      }
    }
  }
  // frame (paint)
  b.set('aWheel', 0, 0, 0, 0).set('aPart', PART.paint);
  const bb: V3 = [0, BIKE.crankY, BIKE.crankZ];
  const seatTop: V3 = [0, BIKE.saddleY - 0.12, BIKE.saddleZ - 0.04];
  const head0: V3 = [0, 0.72, -0.36];
  const head1: V3 = [0, 0.88, -0.4];
  tubeBetween(b, bb, seatTop, 0.017);
  tubeBetween(b, bb, head0, 0.02);
  tubeBetween(b, [0, 0.78, BIKE.saddleZ - 0.08], head1, 0.016);
  tubeBetween(b, bb, [0, BIKE.R, wheelZ], 0.012);
  tubeBetween(b, [0, 0.78, BIKE.saddleZ - 0.08], [0, BIKE.R, wheelZ], 0.011);
  // fork + stem + bar (front, steers with the front wheel: aWheel front type)
  b.set('aWheel', 0, R, -wheelZ, 3 + R).set('aPart', PART.chrome);
  tubeBetween(b, head0, [0, BIKE.R, -wheelZ], 0.014);
  tubeBetween(b, head1, [0, BIKE.barY, BIKE.barZ], 0.014);
  b.set('aPart', PART.trim);
  b.tube([{ c: [-BIKE.gripX, BIKE.barY, BIKE.barZ], rx: 0.014, rz: 0.014 }, { c: [BIKE.gripX, BIKE.barY, BIKE.barZ], rx: 0.014, rz: 0.014 }], 5, true, true);
  // lamp
  b.set('aPart', PART.head);
  b.box(0, 0.9, -0.47, 0.06, 0.05, 0.05);
  b.set('aWheel', 0, 0, 0, 0);
  // saddle, seatpost, cranks, rear lamp, mudguard rack
  b.set('aPart', PART.chrome);
  tubeBetween(b, seatTop, [0, BIKE.saddleY - 0.02, BIKE.saddleZ], 0.012);
  b.set('aPart', PART.seat);
  b.box(0, BIKE.saddleY, BIKE.saddleZ + 0.02, 0.13, 0.04, 0.26);
  b.set('aPart', PART.trim);
  b.box(0, BIKE.crankY, BIKE.crankZ, 0.1, 0.05, 0.05);
  b.set('aPart', PART.tail);
  b.box(0, 0.62, 0.8, 0.05, 0.04, 0.03);
  b.set('aPart', PART.trim);
  b.box(0, 0.7, 0.62, 0.12, 0.02, 0.3);
  return b;
}

function buildScooter(): GeoBuf {
  const b = newBuf();
  const { R, wheelZ } = SCOOTER;
  for (const z of [-wheelZ, wheelZ]) {
    const front = z < 0;
    b.set('aWheel', 0, R, z, (front ? 2 : 1) + R).set('aUv', 0, 0).set('aPart', PART.tyre);
    b.cylX(0, R, z, R, 0.025, 12, true);
  }
  b.set('aWheel', 0, 0, 0, 0).set('aPart', PART.paint);
  b.box(0, SCOOTER.deckY, 0.02, 0.16, 0.05, 0.78);
  b.set('aWheel', 0, R, -wheelZ, 3 + R).set('aPart', PART.paint);
  tubeBetween(b, [0, R, -wheelZ + 0.02], [0, SCOOTER.barY, SCOOTER.barZ], 0.02, 6);
  b.set('aPart', PART.trim);
  b.tube([{ c: [-SCOOTER.gripX, SCOOTER.barY, SCOOTER.barZ], rx: 0.015, rz: 0.015 }, { c: [SCOOTER.gripX, SCOOTER.barY, SCOOTER.barZ], rx: 0.015, rz: 0.015 }], 5, true, true);
  b.set('aPart', PART.head);
  b.box(0, SCOOTER.barY - 0.08, SCOOTER.barZ - 0.03, 0.05, 0.04, 0.04);
  b.set('aWheel', 0, 0, 0, 0).set('aPart', PART.tail);
  b.box(0, 0.22, wheelZ + 0.09, 0.05, 0.03, 0.03);
  return b;
}

export interface VehicleGeometries {
  /** [type][lod]: lod 0 near, 1 mid, 2 far (same object when there are fewer levels) */
  geo: BufferGeometry[][];
  /** [type]: transparent window geometry of the near level (null: windows are opaque) */
  glass: (BufferGeometry | null)[];
  /** footprint length per type for posing checks */
  length: number[];
}

export function buildVehicleGeometries(): VehicleGeometries {
  const geo: BufferGeometry[][] = [];
  const glass: (BufferGeometry | null)[] = [];
  const length: number[] = [];
  for (let t = 0; t < VT_COUNT; t++) {
    if (BODY_SPECS[t]) {
      geo.push([0, 1, 2].map((l) => buildBodyVehicle(t, l).build()));
      glass.push(buildBodyGlass(t).build());
      length.push(BODY_SPECS[t].vehL ?? BODY_SPECS[t].L);
      continue;
    }
    glass.push(null);
    // two-wheelers: a single level
    if (t !== VT.bicycle && t !== VT.scooter) throw new Error(`vehicleGeo: no builder for type ${t}`);
    const gn = (t === VT.bicycle ? buildBicycle() : buildScooter()).build();
    length.push(t === VT.bicycle ? 1.8 : 1.2);
    geo.push([gn, gn, gn]);
  }
  return { geo, glass, length };
}

/** Wheel radius and wheelbase (front axle to rear axle) per type, for wheel spin and steering. */
export function wheelInfo(t: number): { R: number; wb: number } {
  if (t === VT.bicycle) return { R: BIKE.R, wb: BIKE.wheelZ * 2 };
  if (t === VT.scooter) return { R: SCOOTER.R, wb: SCOOTER.wheelZ * 2 };
  if (t === VT.truck) return { R: 0.47, wb: 4.55 };
  if (t === VT.articR) return { R: BODY_SPECS[t].R, wb: 4 };
  const s = BODY_SPECS[t];
  return { R: s.R, wb: s.wb };
}

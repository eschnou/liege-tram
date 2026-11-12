/**
 * Procedural road-vehicle geometry (build time). Every vehicle is one indexed geometry with attributes
 *   position, normal, uv, aPart (material class, PART), aWheel (wheel hub xyz + type.radius for wheel vertices;
 *   interior parameters for glass vertices; 0 elsewhere).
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

export const PART = {
  paint: 0, glass: 1, under: 2, trim: 3, chrome: 4, tyre: 5, rim: 6, head: 7, tail: 8, brake: 9, ind: 10, rev: 11,
  plate: 12, beacon: 13, display: 14, decal: 15, livery2: 16, taxi: 17, chequer: 18, bikeRim: 19, seat: 20, lampOff: 21,
} as const;

/** Body types (geometry families). */
export const VT = {
  city: 0, hatch: 1, saloon: 2, estate: 3, suv: 4, mpv: 5, van: 6, taxi: 7, truck: 8, bus: 9, articF: 10, articR: 11,
  bicycle: 12, scooter: 13, ambulance: 14,
} as const;
export const VT_COUNT = 15;
export const VT_NAMES = ['city car', 'hatchback', 'saloon', 'estate', 'SUV', 'MPV', 'van', 'taxi', 'truck', 'bus', 'artic bus (front)', 'artic bus (rear)', 'bicycle', 'e-scooter', 'emergency'];

/** Lengths used for posing (front section of an articulated bus, etc.). */
export const ARTIC = { front: 11.1, rear: 6.9, hitchFromFront: 10.6 } as const;

export interface CarProfile {
  L: number; W: number; H: number;
  wb: number; fo: number; R: number; tw: number; gc: number; sill: number;
  /** side profile, z from the front bumper (m) */
  nose: number; cowlZ: number; cowlY: number; roofFZ: number; roofRZ: number; rgZ: number; deckY: number; tailY: number;
  beltF: number; beltR: number;
  sideGlass: [number, number];
  tumble: number;
  frontRound: number; rearRound: number;
  /** glass top below the roof (cars 0.07, buses 0.3) */
  glassDrop: number;
  /** windscreen in the front cap above the belt (buses, trucks) */
  capGlassFront?: boolean;
  capGlassRear?: boolean;
  doors?: [number, number][];
  /** interior hint: seat-back top height, front / rear seat z from the front; bus mode = rows of passengers */
  seatTop: number; zFS: number; zRS: number; bus?: boolean;
  headY: number; tailLampY: number; plateFY: number; plateRY: number;
  /** extra wheels (z from the front), e.g. articulated / trucks */
  axles?: number[];
  arches?: boolean;
}

const CARS: Record<number, CarProfile> = {
  [VT.city]: {
    L: 3.62, W: 1.66, H: 1.49, wb: 2.42, fo: 0.62, R: 0.29, tw: 0.17, gc: 0.16, sill: 0.3,
    nose: 0.68, cowlZ: 0.78, cowlY: 0.92, roofFZ: 1.6, roofRZ: 3.12, rgZ: 3.48, deckY: 1.0, tailY: 0.98,
    beltF: 0.86, beltR: 0.98, sideGlass: [0.8, 3.3], tumble: 0.84, frontRound: 0.45, rearRound: 0.3, glassDrop: 0.07,
    seatTop: 1.08, zFS: 1.95, zRS: 2.85, headY: 0.74, tailLampY: 0.88, plateFY: 0.42, plateRY: 0.62,
  },
  [VT.hatch]: {
    L: 4.25, W: 1.79, H: 1.46, wb: 2.63, fo: 0.88, R: 0.31, tw: 0.2, gc: 0.15, sill: 0.3,
    nose: 0.7, cowlZ: 1.08, cowlY: 0.95, roofFZ: 1.95, roofRZ: 3.55, rgZ: 4.08, deckY: 0.98, tailY: 0.96,
    beltF: 0.9, beltR: 1.0, sideGlass: [1.1, 3.75], tumble: 0.82, frontRound: 0.55, rearRound: 0.35, glassDrop: 0.07,
    seatTop: 1.08, zFS: 2.3, zRS: 3.25, headY: 0.76, tailLampY: 0.9, plateFY: 0.42, plateRY: 0.6,
  },
  [VT.saloon]: {
    L: 4.72, W: 1.82, H: 1.45, wb: 2.85, fo: 0.92, R: 0.32, tw: 0.22, gc: 0.14, sill: 0.3,
    nose: 0.68, cowlZ: 1.3, cowlY: 0.95, roofFZ: 2.15, roofRZ: 3.3, rgZ: 3.98, deckY: 1.02, tailY: 0.98,
    beltF: 0.9, beltR: 1.0, sideGlass: [1.3, 3.75], tumble: 0.8, frontRound: 0.6, rearRound: 0.45, glassDrop: 0.07,
    seatTop: 1.06, zFS: 2.55, zRS: 3.45, headY: 0.75, tailLampY: 0.88, plateFY: 0.4, plateRY: 0.78,
  },
  [VT.estate]: {
    L: 4.75, W: 1.82, H: 1.5, wb: 2.84, fo: 0.92, R: 0.32, tw: 0.22, gc: 0.15, sill: 0.3,
    nose: 0.69, cowlZ: 1.28, cowlY: 0.96, roofFZ: 2.12, roofRZ: 4.35, rgZ: 4.62, deckY: 1.02, tailY: 1.0,
    beltF: 0.9, beltR: 1.0, sideGlass: [1.3, 4.45], tumble: 0.82, frontRound: 0.6, rearRound: 0.28, glassDrop: 0.07,
    seatTop: 1.08, zFS: 2.55, zRS: 3.45, headY: 0.76, tailLampY: 0.92, plateFY: 0.4, plateRY: 0.62,
  },
  [VT.suv]: {
    L: 4.6, W: 1.88, H: 1.68, wb: 2.75, fo: 0.92, R: 0.36, tw: 0.24, gc: 0.2, sill: 0.42,
    nose: 0.88, cowlZ: 1.2, cowlY: 1.1, roofFZ: 2.0, roofRZ: 4.1, rgZ: 4.45, deckY: 1.15, tailY: 1.12,
    beltF: 1.04, beltR: 1.13, sideGlass: [1.25, 4.25], tumble: 0.84, frontRound: 0.5, rearRound: 0.3, glassDrop: 0.08,
    seatTop: 1.25, zFS: 2.35, zRS: 3.3, headY: 0.92, tailLampY: 1.05, plateFY: 0.5, plateRY: 0.7,
  },
  [VT.mpv]: {
    L: 4.5, W: 1.8, H: 1.7, wb: 2.78, fo: 0.88, R: 0.32, tw: 0.21, gc: 0.15, sill: 0.33,
    nose: 0.72, cowlZ: 0.92, cowlY: 0.98, roofFZ: 1.85, roofRZ: 4.18, rgZ: 4.42, deckY: 1.02, tailY: 1.0,
    beltF: 0.95, beltR: 1.02, sideGlass: [0.95, 4.3], tumble: 0.86, frontRound: 0.5, rearRound: 0.25, glassDrop: 0.08,
    seatTop: 1.15, zFS: 2.2, zRS: 3.15, headY: 0.8, tailLampY: 0.98, plateFY: 0.42, plateRY: 0.65,
  },
  [VT.van]: {
    L: 5.3, W: 2.0, H: 2.4, wb: 3.25, fo: 0.95, R: 0.34, tw: 0.22, gc: 0.2, sill: 0.48,
    nose: 0.85, cowlZ: 0.98, cowlY: 1.2, roofFZ: 1.78, roofRZ: 5.22, rgZ: 5.3, deckY: 2.3, tailY: 2.3,
    beltF: 1.18, beltR: 1.2, sideGlass: [1.0, 2.55], tumble: 0.93, frontRound: 0.45, rearRound: 0.12, glassDrop: 0.12,
    seatTop: 1.5, zFS: 2.2, zRS: -1, headY: 0.95, tailLampY: 0.95, plateFY: 0.48, plateRY: 0.55,
  },
};
CARS[VT.taxi] = CARS[VT.saloon];
CARS[VT.ambulance] = { ...CARS[VT.van], L: 5.6, H: 2.65, wb: 3.45, deckY: 2.55, tailY: 2.55, roofRZ: 5.52, rgZ: 5.6, sideGlass: [1.0, 2.55], W: 2.05 };

const BUS: CarProfile = {
  L: 12, W: 2.55, H: 3.05, wb: 5.9, fo: 2.7, R: 0.5, tw: 0.3, gc: 0.3, sill: 0.36,
  nose: 2.9, cowlZ: 0.05, cowlY: 2.96, roofFZ: 0.45, roofRZ: 11.6, rgZ: 12, deckY: 2.95, tailY: 2.95,
  beltF: 1.05, beltR: 1.12, sideGlass: [0.22, 11.15], tumble: 0.96, frontRound: 0.3, rearRound: 0.25, glassDrop: 0.32,
  capGlassFront: true, capGlassRear: true, doors: [[0.38, 1.55], [5.0, 6.22]],
  seatTop: 1.55, zFS: 2, zRS: 11, bus: true, headY: 0.62, tailLampY: 0.75, plateFY: 0.42, plateRY: 0.55,
};
const ARTIC_F: CarProfile = {
  ...BUS, L: ARTIC.front, wb: 5.8, roofRZ: ARTIC.front, rgZ: ARTIC.front, rearRound: 0.01, deckY: 3.05, tailY: 3.05,
  sideGlass: [0.22, ARTIC.front - 0.4], capGlassRear: false, doors: [[0.38, 1.55], [4.45, 5.67], [9.1, 10.32]],
};
const ARTIC_R: CarProfile = {
  ...BUS, L: ARTIC.rear, wb: 0, fo: 4.75, nose: 3.05, cowlY: 3.05, roofFZ: 0.01, frontRound: 0.01, sideGlass: [0.3, ARTIC.rear - 0.9],
  capGlassFront: false, doors: [[0.6, 1.82]], zFS: 0, zRS: ARTIC.rear,
};

/** z ranges of the wheels (from the front) */
function axlesOf(p: CarProfile): number[] {
  if (p.axles) return p.axles;
  if (p.wb <= 0) return [p.fo];
  return [p.fo, p.fo + p.wb];
}

// ───────────────────────── loft ─────────────────────────

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}
function pw(pts: [number, number][], z: number): number {
  if (z <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (z <= pts[i][0]) {
      const t = (z - pts[i - 1][0]) / Math.max(1e-6, pts[i][0] - pts[i - 1][0]);
      // smooth the joints a little (smoothstep blend of linear segments)
      return lerp(pts[i - 1][1], pts[i][1], t);
    }
  }
  return pts[pts.length - 1][1];
}

interface LoftCtx {
  p: CarProfile;
  topPts: [number, number][];
  zone(z: number): 'hood' | 'ws' | 'roof' | 'rg' | 'deck';
}

function makeCtx(p: CarProfile): LoftCtx {
  const soft = !p.capGlassFront && p.nose < 1.5;
  const topPts: [number, number][] = soft
    ? [
        [0, p.nose - 0.17], [0.05, p.nose - 0.08], [0.15, p.nose - 0.02], [0.32, p.nose + 0.01], [p.cowlZ, p.cowlY], [p.roofFZ, p.H - 0.02],
        [lerp(p.roofFZ, p.roofRZ, 0.5), p.H], [p.roofRZ, p.H - 0.03], [p.rgZ, p.deckY], [Math.max(p.rgZ, p.L - 0.22), p.tailY],
        [p.L - 0.07, p.tailY - 0.05], [p.L, p.tailY - 0.15],
      ]
    : [
        [0, p.nose - 0.05], [0.07, p.nose], [p.cowlZ, p.cowlY], [p.roofFZ, p.H - 0.02], [lerp(p.roofFZ, p.roofRZ, 0.5), p.H],
        [p.roofRZ, p.H - 0.03], [p.rgZ, p.deckY], [Math.max(p.rgZ, p.L - 0.06), p.tailY], [p.L, p.tailY - 0.04],
      ];
  // keep the abscissae increasing
  for (let i = 1; i < topPts.length; i++) if (topPts[i][0] < topPts[i - 1][0] + 1e-3) topPts[i][0] = topPts[i - 1][0] + 1e-3;
  return {
    p,
    topPts,
    zone(z) {
      if (z < p.cowlZ) return 'hood';
      if (z < p.roofFZ) return 'ws';
      if (z < p.roofRZ) return 'roof';
      if (z < p.rgZ) return 'rg';
      return 'deck';
    },
  };
}

/** Right-side ring (x >= 0) at distance z from the front: 9 points [x, y]. */
function ring(c: LoftCtx, z: number, arches: boolean): [number, number][] {
  const p = c.p;
  const top = pw(c.topPts, z);
  const belt = lerp(p.beltF, p.beltR, z / p.L);
  const yb = Math.min(belt, top - 0.004);
  // plan rounding
  const ff = clamp01((p.frontRound - z) / Math.max(1e-3, p.frontRound));
  const fr = clamp01((z - (p.L - p.rearRound)) / Math.max(1e-3, p.rearRound));
  const soft = !p.capGlassFront && p.nose < 1.5;
  const hw = (p.W / 2) * (1 - (soft ? 0.2 : 0.13) * ff * ff - (soft ? 0.14 : 0.1) * fr * fr);
  // bumper lower edge curls up at the ends
  const ef = soft ? Math.max(clamp01((0.16 - z) / 0.16), clamp01((z - (p.L - 0.14)) / 0.14)) : 0;
  const gcz = p.gc + 0.12 * ef * ef;
  const g = clamp01((top - yb) / 0.22);
  const hwR = hw * lerp(1, p.tumble, g);
  // sill / wheel arches
  let ys = p.sill;
  if (arches) {
    for (const az of axlesOf(p)) {
      const Ra = p.R + 0.06;
      const dz = z - az;
      if (Math.abs(dz) < Ra) ys = Math.max(ys, p.R + Math.sqrt(Ra * Ra - dz * dz) * 0.97);
    }
  }
  ys = Math.min(Math.max(ys, gcz + 0.05), yb - 0.08);
  const y3 = Math.min(yb - 0.03, Math.max(ys + 0.04, p.gc + 0.55 * (yb - p.gc)));
  const y5 = yb + lerp(0.006, 0.03, g);
  const y6 = Math.max(y5 + 0.002, top - lerp(0.0, p.glassDrop, g) - 0.002);
  return [
    [0, gcz],
    [hw - 0.13, gcz],
    [hw - 0.012, ys],
    [hw + 0.012, y3],
    [hw - 0.004, yb],
    [lerp(hw - 0.045, hw - 0.05, g), y5],
    [lerp(hw - 0.16, hwR, g), y6],
    [lerp(hw - 0.38, hwR - 0.09, g), top],
    [0, top + 0.012 + 0.02 * g],
  ];
}

const VATTR = { aUv: 2, aPart: 1, aWheel: 4 };

function stationsFor(p: CarProfile, step: number, arches: boolean): number[] {
  const zs = new Set<number>();
  for (let z = 0; z <= p.L + 1e-6; z += step) zs.add(+z.toFixed(4));
  zs.add(p.L);
  for (const z of [p.cowlZ, p.roofFZ, p.roofRZ, p.rgZ, p.sideGlass[0], p.sideGlass[1], 0.07, p.L - 0.06, p.frontRound, p.L - p.rearRound]) if (z > 0 && z < p.L) zs.add(+z.toFixed(4));
  for (const d of p.doors ?? []) for (const z of d) zs.add(+z.toFixed(4));
  if (arches)
    for (const az of axlesOf(p)) {
      const Ra = p.R + 0.06;
      const n = step < 0.2 ? 14 : 6;
      for (let k = 0; k <= n; k++) {
        const z = az - Ra + (2 * Ra * k) / n;
        if (z > 0 && z < p.L) zs.add(+z.toFixed(4));
      }
    }
  // front-end rounding needs a few close stations
  if (step < 0.2) for (const z of [0.02, 0.04, 0.12, p.L - 0.02, p.L - 0.04, p.L - 0.12]) zs.add(z);
  const arr = [...zs].sort((a, b) => a - b);
  const out: number[] = [];
  for (const z of arr) if (out.length === 0 || z - out[out.length - 1] > 0.008) out.push(z);
  return out;
}

/** Smooth vertex normals across shared positions when faces are within the crease angle. */
function smoothNormals(b: GeoBuf, creaseDeg: number, from = 0): void {
  const cosC = Math.cos((creaseDeg * Math.PI) / 180);
  const n = b.count;
  // face normal per vertex (vertices of lofts are emitted per quad, so the stored normal is the face normal)
  const key = (i: number) => `${Math.round(b.pos[i * 3] * 2000)},${Math.round(b.pos[i * 3 + 1] * 2000)},${Math.round(b.pos[i * 3 + 2] * 2000)}`;
  const groups = new Map<string, number[]>();
  for (let i = from; i < n; i++) {
    const k = key(i);
    let g = groups.get(k);
    if (!g) groups.set(k, (g = []));
    g.push(i);
  }
  const out = new Float32Array((n - from) * 3);
  for (const g of groups.values()) {
    for (const i of g) {
      const nx = b.nrm[i * 3], ny = b.nrm[i * 3 + 1], nz = b.nrm[i * 3 + 2];
      let sx = 0, sy = 0, sz = 0;
      for (const j of g) {
        const mx = b.nrm[j * 3], my = b.nrm[j * 3 + 1], mz = b.nrm[j * 3 + 2];
        if (nx * mx + ny * my + nz * mz >= cosC) {
          sx += mx; sy += my; sz += mz;
        }
      }
      const l = Math.hypot(sx, sy, sz) || 1;
      out[(i - from) * 3] = sx / l;
      out[(i - from) * 3 + 1] = sy / l;
      out[(i - from) * 3 + 2] = sz / l;
    }
  }
  for (let i = from; i < n; i++) {
    b.nrm[i * 3] = out[(i - from) * 3];
    b.nrm[i * 3 + 1] = out[(i - from) * 3 + 1];
    b.nrm[i * 3 + 2] = out[(i - from) * 3 + 2];
  }
}

type StripClass = (strip: number, zMid: number, zone: string) => number;

function loft(b: GeoBuf, p: CarProfile, step: number, zOff: number, opts: { arches?: boolean; strip?: StripClass; capF?: (k: number) => number; capR?: (k: number) => number } = {}): void {
  const c = makeCtx(p);
  const arches = opts.arches !== false;
  const zs = stationsFor(p, step, arches);
  const rings = zs.map((z) => ring(c, z, arches));
  const glassInfo = (): void => {
    b.set('aWheel', p.seatTop, p.zFS - p.L / 2 + zOff, p.bus ? -99 : p.zRS - p.L / 2 + zOff, 0);
  };
  const strip: StripClass = opts.strip ?? ((k, zm, zone) => {
    const door = (p.doors ?? []).some(([a, d]) => zm > a && zm < d);
    if (k <= 1) return PART.under;
    if (door && k >= 2 && k <= 5) return PART.glass;
    if (k === 5) return zm > p.sideGlass[0] && zm < p.sideGlass[1] && zone !== 'hood' && zone !== 'deck' ? PART.glass : PART.paint;
    if (k === 6) return zone === 'ws' ? PART.trim : zone === 'rg' ? PART.paint : PART.paint;
    if (k === 7) return zone === 'ws' || zone === 'rg' ? PART.glass : PART.paint;
    return PART.paint;
  });
  const lz = (z: number) => z - p.L / 2 + zOff;
  for (let i = 0; i < zs.length - 1; i++) {
    const za = zs[i], zb = zs[i + 1];
    const zm = (za + zb) / 2;
    const zone = c.zone(zm);
    const ra = rings[i], rb = rings[i + 1];
    for (let k = 0; k < 8; k++) {
      const cls = strip(k, zm, zone);
      b.set('aPart', cls);
      if (cls === PART.glass) glassInfo();
      else b.set('aWheel', 0, 0, 0, 0);
      b.set('aUv', zm, k);
      for (const s of [1, -1]) {
        const A: V3 = [s * ra[k][0], ra[k][1], lz(za)];
        const B: V3 = [s * ra[k + 1][0], ra[k + 1][1], lz(za)];
        const C: V3 = [s * rb[k + 1][0], rb[k + 1][1], lz(zb)];
        const D: V3 = [s * rb[k][0], rb[k][1], lz(zb)];
        // outward winding: for the right side (s = 1) A,D,C,B
        if (s > 0) b.quad(A, B, C, D);
        else b.quad(A, D, C, B);
      }
    }
  }
  // caps
  const cap = (r: [number, number][], z: number, front: boolean, cls: (k: number) => number) => {
    for (let k = 0; k < 8; k++) {
      const pc = cls(k);
      b.set('aPart', pc);
      if (pc === PART.glass) glassInfo();
      else b.set('aWheel', 0, 0, 0, 0);
      const L0: V3 = [-r[k][0], r[k][1], lz(z)], R0: V3 = [r[k][0], r[k][1], lz(z)];
      const L1: V3 = [-r[k + 1][0], r[k + 1][1], lz(z)], R1: V3 = [r[k + 1][0], r[k + 1][1], lz(z)];
      if (Math.abs(r[k + 1][1] - r[k][1]) < 1e-4 && k > 0 && r[k][0] < 1e-4 && r[k + 1][0] < 1e-4) continue;
      if (front) b.quad(R0, L0, L1, R1);
      else b.quad(L0, R0, R1, L1);
    }
  };
  const capF = opts.capF ?? ((k: number) => (k <= 1 ? PART.under : k === 2 ? PART.trim : k === 5 && p.capGlassFront ? PART.glass : PART.paint));
  const capR = opts.capR ?? ((k: number) => (k <= 1 ? PART.under : k === 2 ? PART.trim : k === 5 && p.capGlassRear ? PART.glass : PART.paint));
  cap(rings[0], zs[0], true, capF);
  cap(rings[rings.length - 1], zs[zs.length - 1], false, capR);
}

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

/** Wheel: tyre tread + sidewalls + rim disc on the outer face. side = ±1. */
function wheel(b: GeoBuf, x: number, y: number, z: number, R: number, hw: number, seg: number, side: number, front: boolean, rimFrac = 0.64, rimPart: number = PART.rim): void {
  const type = (front ? 2 : 1) + Math.min(0.999, R); // 1 = rolls, 2 = rolls + steers, 3 = steers only
  b.set('aWheel', x, y, z, type).set('aUv', 0, 0);
  b.set('aPart', PART.tyre);
  b.cylX(x, y, z, R, hw, seg, false);
  const rr = R * rimFrac;
  // sidewalls (annulus), both sides
  for (const s of [-1, 1]) {
    const xs = x + s * hw;
    const base = b.count;
    for (let k = 0; k <= seg; k++) {
      const t = (k / seg) * Math.PI * 2;
      const cy = Math.cos(t), sz = Math.sin(t);
      b.vert(xs, y + cy * R, z + sz * R, s * 0.7, cy * 0.7, sz * 0.7);
      b.vert(xs + s * 0.012, y + cy * rr, z + sz * rr, s, 0, 0);
    }
    for (let k = 0; k < seg; k++) {
      const a = base + k * 2;
      if (s > 0) {
        b.tri(a, a + 2, a + 1);
        b.tri(a + 1, a + 2, a + 3);
      } else {
        b.tri(a, a + 1, a + 2);
        b.tri(a + 1, a + 3, a + 2);
      }
    }
  }
  // rim disc on the outer side (recessed a little)
  const xo = x + side * (hw - 0.01);
  b.set('aPart', rimPart);
  const c = b.vert(xo, y, z, side, 0, 0);
  const f = b.count;
  for (let k = 0; k <= seg; k++) {
    const t = (k / seg) * Math.PI * 2;
    b.vert(xo, y + Math.cos(t) * rr, z + Math.sin(t) * rr, side, 0, 0);
  }
  for (let k = 0; k < seg; k++) {
    if (side > 0) b.tri(c, f + k, f + k + 1);
    else b.tri(c, f + k + 1, f + k);
  }
  b.set('aWheel', 0, 0, 0, 0);
}

function wheelsFor(b: GeoBuf, p: CarProfile, seg: number, zOff: number, steerFront = true, duals = false): void {
  const ax = axlesOf(p);
  ax.forEach((az, i) => {
    const z = az - p.L / 2 + zOff;
    const x = p.W / 2 - p.tw / 2 - 0.04;
    for (const s of [-1, 1]) {
      wheel(b, s * x, p.R, z, p.R, p.tw / 2, seg, s, steerFront && i === 0);
      if (duals && i > 0) wheel(b, s * (x - p.tw - 0.02), p.R, z, p.R, p.tw / 2, seg, s, false);
    }
  });
}

/** Car lights, plates, grille, mirrors. near = full detail. */
function carDetails(b: GeoBuf, p: CarProfile, near: boolean, kind: number): void {
  const zf = -p.L / 2, zr = p.L / 2;
  const hwF = (p.W / 2) * 0.87;
  const hwR = (p.W / 2) * 0.9;
  const van = kind === VT.van || kind === VT.ambulance;
  // headlamps: slim units at the front corners, set into the receding nose
  const hy = p.nose - 0.06;
  const ty = Math.min(p.tailLampY, p.tailY - 0.12);
  for (const s of [-1, 1]) {
    partBox(b, PART.head, s * (hwF - 0.21), hy, zf + 0.15, 0.34, near ? 0.11 : 0.13, 0.24, '');
    if (near) partBox(b, PART.ind, s * (hwF - 0.04), hy - 0.005, zf + 0.24, 0.07, 0.07, 0.16, '');
    // tail lamps
    partBox(b, PART.tail, s * (hwR - 0.13), ty, zr - 0.13, 0.26, van ? 0.3 : 0.12, 0.2, '');
    if (near) {
      partBox(b, PART.ind, s * (hwR - 0.12), ty - (van ? 0.2 : 0.09), zr - 0.12, 0.2, 0.05, 0.18, '');
      partBox(b, PART.rev, s * (hwR - 0.33), ty - 0.01, zr - 0.1, 0.08, 0.06, 0.12, '');
    }
  }
  if (!near) return;
  // grille + lower intake
  partBox(b, PART.trim, 0, hy - 0.1, zf + 0.03, p.W * 0.36, 0.13, 0.06, '');
  // plates
  b.set('aPart', PART.plate).set('aWheel', 0, 0, 0, 0);
  frontQuad(b, 0, p.plateFY, zf - 0.006, 0.52, 0.11, PLATE_UV);
  rearQuad(b, 0, p.plateRY, zr + 0.006, 0.52, 0.11, PLATE_UV);
  // third brake light
  partBox(b, PART.brake, 0, Math.max(p.deckY, p.tailY) - 0.03, zr - Math.max(0.05, (p.L - p.rgZ) * 0.9) + 0.02, 0.3, 0.035, 0.04, '');
  // mirrors (body-coloured caps, black arms)
  const belt = lerp(p.beltF, p.beltR, p.cowlZ / p.L);
  for (const s of [-1, 1]) {
    partBox(b, PART.trim, s * (p.W / 2 + 0.03), belt + 0.06, zf + p.cowlZ + 0.12, 0.08, 0.04, 0.06, '');
    partBox(b, PART.paint, s * (p.W / 2 + 0.1), belt + 0.1, zf + p.cowlZ + 0.12, 0.12, van ? 0.22 : 0.11, 0.08, '');
    partBox(b, PART.glass, s * (p.W / 2 + 0.1), belt + 0.1, zf + p.cowlZ + 0.165, 0.1, van ? 0.19 : 0.09, 0.01, '');
  }
  // door handles
  if (!van || true)
    for (const s of [-1, 1]) {
      for (const z of [p.zFS + 0.1, p.zRS + 0.05]) {
        if (z < 0 || z > p.L - 0.5) continue;
        partBox(b, PART.chrome, s * (p.W / 2 - 0.002), lerp(p.beltF, p.beltR, z / p.L) - 0.07, zf + z, 0.02, 0.025, 0.14, '');
      }
    }
}

function roofRails(b: GeoBuf, p: CarProfile): void {
  for (const s of [-1, 1]) partBox(b, PART.trim, s * (p.W / 2) * p.tumble * 0.9, p.H + 0.03, (p.roofFZ + p.roofRZ) / 2 - p.L / 2 + 0.1, 0.04, 0.04, (p.roofRZ - p.roofFZ) * 0.85, '');
}

// ───────────────────────── vehicles ─────────────────────────

function newBuf(): GeoBuf {
  return new GeoBuf(VATTR);
}

function buildCar(kind: number, near: boolean): GeoBuf {
  const p = CARS[kind];
  const b = newBuf();
  loft(b, p, near ? 0.12 : 0.45, 0, { arches: near });
  smoothNormals(b, 42);
  if (!near) {
    // far: hide the gap of missing arches with simple dark wheels
    wheelsFor(b, p, 8, 0);
  } else wheelsFor(b, p, 16, 0);
  carDetails(b, p, near, kind);
  if (kind === VT.estate || kind === VT.suv) roofRails(b, p);
  if (kind === VT.taxi) {
    // roof sign "TAXI" (lit)
    const y = p.H + 0.02;
    const z = (p.roofFZ + p.roofRZ) / 2 - p.L / 2 - 0.1;
    partBox(b, PART.trim, 0, y + 0.01, z, 0.12, 0.02, 0.2, '');
    partBox(b, PART.taxi, 0, y + 0.1, z, 0.55, 0.16, 0.16, 'pz nz');
    b.set('aPart', PART.taxi);
    frontQuad(b, 0, y + 0.1, z - 0.081, 0.55, 0.16, decalUV(DECAL.taxi));
    rearQuad(b, 0, y + 0.1, z + 0.081, 0.55, 0.16, decalUV(DECAL.taxi));
  }
  if (kind === VT.ambulance) emergencyKit(b, p, near);
  return b;
}

function emergencyKit(b: GeoBuf, p: CarProfile, near: boolean): void {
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

function buildBus(prof: CarProfile, near: boolean, section: 'rigid' | 'front' | 'rear'): GeoBuf {
  const p = prof;
  const b = newBuf();
  const strip: StripClass = (k, zm, zone) => {
    const door = (p.doors ?? []).some(([a, d]) => zm > a && zm < d);
    if (k <= 1) return PART.under;
    if (door && k >= 2 && k <= 5) return PART.glass;
    if (k === 2) return PART.livery2; // dark skirt
    if (k === 5) return zm > p.sideGlass[0] && zm < p.sideGlass[1] ? PART.glass : PART.paint;
    if (k === 6) return zone === 'ws' ? PART.trim : PART.paint;
    void zone;
    return PART.paint;
  };
  loft(b, p, near ? 0.3 : 1.2, 0, {
    arches: near, strip,
    capF: (k) => (k <= 1 ? PART.under : k === 2 ? PART.livery2 : k === 5 && p.capGlassFront ? PART.glass : section === 'rear' && k >= 3 ? PART.trim : PART.paint),
    capR: (k) => (k <= 1 ? PART.under : k <= 3 ? PART.livery2 : k === 5 && p.capGlassRear ? PART.glass : section === 'front' && k >= 3 ? PART.trim : PART.paint),
  });
  smoothNormals(b, 40);
  wheelsFor(b, p, near ? 14 : 8, 0, section !== 'rear');
  const zf = -p.L / 2, zr = p.L / 2;
  // lights
  for (const s of [-1, 1]) {
    if (section !== 'rear') {
      partBox(b, PART.head, s * (p.W / 2 - 0.3), p.headY, zf + 0.02, 0.36, 0.14, 0.06, '');
      partBox(b, PART.ind, s * (p.W / 2 - 0.08), p.headY, zf + 0.03, 0.1, 0.12, 0.06, '');
    }
    if (section !== 'front') {
      partBox(b, PART.tail, s * (p.W / 2 - 0.12), 1.0, zr - 0.02, 0.16, 0.42, 0.06, '');
      partBox(b, PART.ind, s * (p.W / 2 - 0.12), 0.7, zr - 0.02, 0.16, 0.12, 0.06, '');
      partBox(b, PART.brake, s * (p.W / 2 - 0.12), 1.32, zr - 0.02, 0.16, 0.1, 0.06, '');
    }
  }
  // roof pods (air conditioning, batteries)
  partBox(b, PART.livery2, 0, p.H + 0.12, section === 'rear' ? 0 : -1.0, p.W * 0.7, 0.24, 2.4, '');
  if (section !== 'front') partBox(b, PART.trim, 0, p.H - 0.1, zr - 0.6, p.W * 0.9, 0.3, 1.0, '');
  if (section === 'rear') {
    // bellows (front end of the trailer)
    partBox(b, PART.trim, 0, 1.75, zf - 0.28, p.W - 0.18, 2.6, 0.62, 'pz nz');
  }
  if (!near) return b;
  // display, lettering, plates, mirrors
  if (section !== 'rear') {
    b.set('aPart', PART.display).set('aWheel', 0, 0, 0, 0);
    frontQuad(b, 0, p.nose - 0.17, zf - 0.008, p.W * 0.72, 0.22, DISPLAY_UV);
    // side display by the front door (right side)
    sideQuad(b, p.W / 2 + 0.008, 2.55, zf + 2.4, 1.3, 0.16, DISPLAY_UV);
    b.set('aPart', PART.decal);
    frontQuad(b, 0, 0.95, zf - 0.012, 0.5, 0.13, decalUV(DECAL.tec));
    b.set('aPart', PART.plate);
    frontQuad(b, 0, p.plateFY, zf - 0.01, 0.52, 0.11, PLATE_UV);
    for (const s of [-1, 1]) {
      // mirrors on arms ahead of the windscreen
      partBox(b, PART.trim, s * (p.W / 2 + 0.05), 2.45, zf - 0.2, 0.06, 0.06, 0.45, '');
      partBox(b, PART.trim, s * (p.W / 2 + 0.08), 2.2, zf - 0.42, 0.1, 0.38, 0.1, '');
    }
  }
  b.set('aPart', PART.decal).set('aWheel', 0, 0, 0, 0);
  for (const s of [-1, 1]) sideQuad(b, s * (p.W / 2 + 0.014), 0.72, section === 'rear' ? 0.3 : 0.6, 1.4, 0.36, decalUV(DECAL.tec));
  if (section !== 'front') {
    b.set('aPart', PART.plate);
    rearQuad(b, 0, p.plateRY, zr + 0.01, 0.52, 0.11, PLATE_UV);
  }
  return b;
}

function buildTruck(near: boolean): GeoBuf {
  const L = 7.6, W = 2.3;
  const cab: CarProfile = {
    L: 2.1, W, H: 2.95, wb: 0, fo: 1.15, R: 0.47, tw: 0.28, gc: 0.4, sill: 0.62,
    nose: 2.35, cowlZ: 0.06, cowlY: 2.6, roofFZ: 0.45, roofRZ: 2.08, rgZ: 2.1, deckY: 2.9, tailY: 2.9,
    beltF: 1.42, beltR: 1.45, sideGlass: [0.25, 1.6], tumble: 0.94, frontRound: 0.25, rearRound: 0.05, glassDrop: 0.34,
    capGlassFront: true, seatTop: 2.0, zFS: 1.2, zRS: -1, headY: 0.72, tailLampY: 0.9, plateFY: 0.5, plateRY: 0.6,
  };
  const b = newBuf();
  const zOff = -L / 2 + cab.L / 2;
  loft(b, cab, near ? 0.15 : 0.6, zOff, { arches: near, capR: () => PART.trim });
  smoothNormals(b, 40);
  // cargo box (livery2 = box colour, usually white)
  const bz0 = -L / 2 + 2.2, bz1 = L / 2;
  partBox(b, PART.livery2, 0, 2.2, (bz0 + bz1) / 2, 2.48, 2.5, bz1 - bz0, '');
  partBox(b, PART.trim, 0, 0.98, (bz0 + bz1) / 2, 2.4, 0.06, bz1 - bz0, 'py');
  // chassis, side guards, rear bumper
  partBox(b, PART.under, 0, 0.72, 0.5, 0.9, 0.3, L - 1.4, '');
  for (const s of [-1, 1]) partBox(b, PART.trim, s * 1.15, 0.62, 0.9, 0.04, 0.22, 2.6, '');
  partBox(b, PART.trim, 0, 0.55, L / 2 - 0.12, 2.3, 0.15, 0.1, '');
  // wheels
  const xw = W / 2 - 0.18;
  for (const s of [-1, 1]) {
    wheel(b, s * xw, 0.47, -L / 2 + 1.15, 0.47, 0.14, near ? 14 : 8, s, true);
    wheel(b, s * (xw + 0.06), 0.47, L / 2 - 1.9, 0.47, 0.14, near ? 14 : 8, s, false);
    if (near) wheel(b, s * (xw - 0.24), 0.47, L / 2 - 1.9, 0.47, 0.13, 10, s, false, 0.5, PART.under);
    // mudguards
    partBox(b, PART.trim, s * (xw + 0.06), 1.0, L / 2 - 1.9, 0.34, 0.04, 1.1, '');
  }
  for (const s of [-1, 1]) {
    partBox(b, PART.head, s * (W / 2 - 0.3), cab.headY, -L / 2 + 0.03, 0.3, 0.14, 0.06, '');
    partBox(b, PART.ind, s * (W / 2 - 0.08), cab.headY, -L / 2 + 0.03, 0.1, 0.12, 0.06, '');
    partBox(b, PART.tail, s * (W / 2 - 0.2), 0.62, L / 2 - 0.05, 0.3, 0.12, 0.06, '');
  }
  if (near) {
    b.set('aPart', PART.plate).set('aWheel', 0, 0, 0, 0);
    frontQuad(b, 0, cab.plateFY, -L / 2 - 0.01, 0.52, 0.11, PLATE_UV);
    rearQuad(b, 0, 0.42, L / 2 + 0.01, 0.52, 0.11, PLATE_UV);
    for (const s of [-1, 1]) partBox(b, PART.trim, s * (W / 2 + 0.12), 2.1, -L / 2 + 0.35, 0.08, 0.35, 0.08, '');
  }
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
  /** [type][lod]: lod 0 near, 1 far (same object when there is a single level) */
  geo: BufferGeometry[][];
  /** footprint length per type for posing checks */
  length: number[];
}

export function buildVehicleGeometries(): VehicleGeometries {
  const geo: BufferGeometry[][] = [];
  const length: number[] = [];
  for (let t = 0; t < VT_COUNT; t++) {
    let near: GeoBuf, far: GeoBuf | null;
    switch (t) {
      case VT.truck:
        near = buildTruck(true);
        far = buildTruck(false);
        length.push(7.6);
        break;
      case VT.bus:
        near = buildBus(BUS, true, 'rigid');
        far = buildBus(BUS, false, 'rigid');
        length.push(BUS.L);
        break;
      case VT.articF:
        near = buildBus(ARTIC_F, true, 'front');
        far = buildBus(ARTIC_F, false, 'front');
        length.push(ARTIC_F.L);
        break;
      case VT.articR:
        near = buildBus(ARTIC_R, true, 'rear');
        far = buildBus(ARTIC_R, false, 'rear');
        length.push(ARTIC_R.L);
        break;
      case VT.bicycle:
        near = buildBicycle();
        far = null;
        length.push(1.8);
        break;
      case VT.scooter:
        near = buildScooter();
        far = null;
        length.push(1.2);
        break;
      default:
        near = buildCar(t, true);
        far = buildCar(t, false);
        length.push(CARS[t].L);
    }
    const gn = near.build();
    geo.push([gn, far ? far.build() : gn]);
  }
  return { geo, length };
}

/** Wheel radius and wheelbase (front axle to rear axle) per type, for wheel spin and steering. */
export function wheelInfo(t: number): { R: number; wb: number } {
  if (t === VT.bicycle) return { R: BIKE.R, wb: BIKE.wheelZ * 2 };
  if (t === VT.scooter) return { R: SCOOTER.R, wb: SCOOTER.wheelZ * 2 };
  if (t === VT.truck) return { R: 0.47, wb: 4.55 };
  if (t === VT.bus) return { R: BUS.R, wb: BUS.wb };
  if (t === VT.articF) return { R: BUS.R, wb: ARTIC_F.wb };
  if (t === VT.articR) return { R: BUS.R, wb: 4 };
  const p = CARS[t];
  return { R: p.R, wb: p.wb };
}

/** Pure mapping curves: sim state -> sound parameters. No Web Audio here, so everything is unit-testable. */
import type { TrackSurface } from '../core/contracts.ts';

export const clamp = (x: number, a: number, b: number): number => (x < a ? a : x > b ? b : x);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const dbToGain = (db: number): number => 10 ** (db / 20);
export const SPEED_OF_SOUND = 343;

// ───────────── traction ─────────────

/** Electrical frequency of the traction motors at motorSpeed = 1 (≈ 70 km/h). */
export const MOTOR_MAX_HZ = 120;
export const motorHz = (motorSpeed: number): number => clamp(Math.abs(motorSpeed), 0, 1.2) * MOTOR_MAX_HZ;

/** Wheel diameter 0.59 m. */
export const wheelRevHz = (speed: number): number => Math.abs(speed) / (Math.PI * 0.59);
/** Gear mesh = wheel revs × teeth on the wheel gear. */
export const GEAR_TEETH = 72;
export const gearMeshHz = (speed: number): number => wheelRevHz(speed) * GEAR_TEETH;

/**
 * IGBT inverter carrier: asynchronous (fixed ~1.05 kHz) at low motor frequency, then synchronous modulation with a
 * pulse number N that steps down as the motor frequency rises, giving the carrier a sawtooth of glides and jumps
 * (carrier = N × fm). Hysteresis avoids chattering at the boundaries.
 */
export const PULSE_NUMBERS = [75, 51, 33, 21, 15, 11, 9, 7, 5] as const;
export const CARRIER_MAX = 1500;
export const ASYNC_CARRIER = 1050;
export const ASYNC_UNTIL_FM = 16;

export interface CarrierState {
  carrier: number;
  /** Index in PULSE_NUMBERS, -1 = asynchronous. */
  mode: number;
}

export class CarrierTracker {
  mode = -1;
  update(fm: number, out: CarrierState = { carrier: 0, mode: -1 }): CarrierState {
    if (fm < ASYNC_UNTIL_FM * (this.mode < 0 ? 1 : 0.85)) {
      this.mode = -1;
      out.carrier = ASYNC_CARRIER;
      out.mode = -1;
      return out;
    }
    if (this.mode < 0) this.mode = 0;
    // Step down (fewer pulses) when carrier exceeds max; step up when well below the lower bound.
    while (this.mode < PULSE_NUMBERS.length - 1 && PULSE_NUMBERS[this.mode]! * fm > CARRIER_MAX) this.mode++;
    while (this.mode > 0 && PULSE_NUMBERS[this.mode - 1]! * fm < CARRIER_MAX * 0.8) this.mode--;
    out.mode = this.mode;
    out.carrier = PULSE_NUMBERS[this.mode]! * fm;
    return out;
  }
}

export interface TractionLevels {
  whine: number; // carrier tone
  side: number; // carrier ± 2 fm sidebands
  harm: number; // 2nd harmonic of carrier
  motor: number; // low motor magnetic hum
  gear: number; // gear mesh
  choke: number; // 100 Hz line choke / filter
  gurgle: number; // low-speed random-PWM gurgle
  fan: number; // motor cooling fan noise
  regen: number; // 0 traction timbre .. 1 regen timbre
  brightness: number; // lowpass cutoff for the tonal bus
}

/** load -1..1 (neg = regen). */
export function tractionLevels(load: number, motorSpeed: number, speed: number, powered: boolean, out: TractionLevels = {} as TractionLevels): TractionLevels {
  const p = powered ? 1 : 0;
  const aL = Math.abs(load);
  const run = smoothstep(0.003, 0.05, Math.abs(motorSpeed));
  const regen = load < 0 ? 1 : 0;
  const fadeLow = 0.45 + 0.55 * smoothstep(0.02, 0.25, Math.abs(motorSpeed));
  out.whine = p * run * (aL > 0.01 ? 0.12 + 0.88 * Math.pow(aL, 0.6) : 0) * fadeLow * (regen ? 0.8 : 1);
  out.side = out.whine * (regen ? 0.9 : 0.6);
  out.harm = out.whine * (regen ? 0.25 : 0.5);
  out.motor = p * run * (0.08 + 0.5 * aL) * (0.5 + 0.5 * Math.min(1, Math.abs(motorSpeed) * 2));
  out.gear = run * (0.1 + 0.4 * aL) * smoothstep(0.5, 6, Math.abs(speed)) * 0.9; // gear meshes also when coasting (a bit)
  out.choke = p * (aL > 0.01 ? 0.15 + 0.85 * aL : 0) * 0.7;
  out.gurgle = p * (aL > 0.02 ? 1 : 0) * (1 - smoothstep(0.03, 0.18, Math.abs(motorSpeed))) * Math.min(1, aL * 3);
  out.fan = run * (0.1 + 0.9 * aL) * smoothstep(0.1, 0.6, Math.abs(motorSpeed));
  out.regen = regen;
  out.brightness = regen ? 1800 : 3200;
  return out;
}

// ───────────── rolling ─────────────

export interface SurfaceProfile {
  roar: number; // broadband wheel/rail roar gain
  roarFreq: number; // bandpass centre at 15 m/s
  hiss: number; // high band
  rumble: number; // low structure-borne
  gravel: number;
  thump: number; // joint thump scale
  lp: number; // overall lowpass (Hz)
}

export const SURFACES: Record<TrackSurface, SurfaceProfile> = {
  grass: { roar: 0.14, roarFreq: 500, hiss: 0.08, rumble: 0.3, gravel: 0, thump: 0.25, lp: 1800 },
  paved: { roar: 1.0, roarFreq: 900, hiss: 0.7, rumble: 0.85, gravel: 0, thump: 1, lp: 9000 },
  asphalt: { roar: 0.85, roarFreq: 800, hiss: 0.6, rumble: 0.8, gravel: 0, thump: 0.9, lp: 8000 },
  ballast: { roar: 0.6, roarFreq: 700, hiss: 0.3, rumble: 0.7, gravel: 1, thump: 0.8, lp: 6000 },
  concrete: { roar: 1.1, roarFreq: 1000, hiss: 0.9, rumble: 1.1, gravel: 0, thump: 1.1, lp: 10000 },
};

export interface RollingLevels {
  roar: number;
  roarFreq: number;
  hiss: number;
  rumble: number;
  gravel: number;
  growl: number;
  lp: number;
}

export function rollingLevels(surface: TrackSurface, speed: number, wetness: number, curvature: number, out: RollingLevels = {} as RollingLevels): RollingLevels {
  const s = SURFACES[surface];
  const v = Math.abs(speed);
  // ~30 log10(v) rolling noise law -> amplitude ~ v^1.5
  const sf = v < 0.05 ? 0 : Math.pow(v / 15, 1.5);
  const f = Math.min(sf, 3);
  out.roar = s.roar * f * (1 + 0.5 * wetness);
  out.roarFreq = s.roarFreq * (0.6 + 0.4 * Math.min(2, v / 15));
  out.hiss = s.hiss * f * (1 + 1.2 * wetness);
  out.rumble = s.rumble * Math.pow(Math.min(v / 15, 2), 1.1);
  out.gravel = s.gravel * f;
  out.growl = smoothstep(0.008, 0.05, Math.abs(curvature)) * smoothstep(1, 8, v);
  out.lp = s.lp;
  return out;
}

/** Two axles of a bogie: distance between them (m). */
export const AXLE_SPACING = 1.85;
export function axleDelay(speed: number): number {
  const v = Math.max(Math.abs(speed), 0.5);
  return AXLE_SPACING / v;
}

/** Cab-side loudness of a joint thump by bogie index (0 = under the cab). */
export function jointCabGain(bogie: number): number {
  return [1, 0.55, 0.38, 0.3][clamp(Math.round(bogie), 0, 3)]!;
}
export function jointGain(speed: number, surface: TrackSurface): number {
  const v = Math.abs(speed);
  return clamp(0.15 + 0.85 * (v / 12), 0.1, 1.6) * SURFACES[surface].thump;
}

// ───────────── squeal / slip ─────────────

export function squealLevel(squeal: number, speed: number): number {
  const s = clamp(squeal, 0, 1);
  return s * s * (0.4 + 0.6 * smoothstep(0.5, 4, Math.abs(speed)));
}

// ───────────── brakes ─────────────
export const BRAKE_REF = 100_000;
export function frictionBrakeLevel(brakeForce: number, speed: number): number {
  const f = clamp(brakeForce / BRAKE_REF, 0, 1.5);
  const v = Math.abs(speed);
  return f * (1 - smoothstep(2.5, 6, v)) * smoothstep(0.02, 0.4, v);
}

// ───────────── doppler ─────────────
/** Frequency ratio heard for a source with radial velocity `vr` (positive = receding). */
export function dopplerFactor(vr: number): number {
  return SPEED_OF_SOUND / (SPEED_OF_SOUND + clamp(vr, -120, 120));
}

// ───────────── ambience ─────────────
export interface AmbienceMix {
  traffic: number;
  birds: number;
  night: number;
  wetTyres: number;
}
export function ambienceMix(tod: number, rain: number, greenery: number, wetness: number, snow: number, out: AmbienceMix = {} as AmbienceMix): AmbienceMix {
  const h = ((tod % 24) + 24) % 24;
  const g = (c: number, w: number) => {
    let d = Math.abs(h - c);
    if (d > 12) d = 24 - d;
    return Math.exp(-(d * d) / (2 * w * w));
  };
  const day = clamp(0.35 + 0.65 * smoothstep(5, 8, h) * (1 - smoothstep(21, 24, h)), 0.1, 1);
  const rush = Math.max(g(8, 1.3), g(17.5, 1.8));
  out.traffic = clamp(0.12 + 0.55 * day + 0.3 * rush, 0, 1) * (1 - 0.5 * snow);
  const dawn = smoothstep(4.2, 6, h) * (1 - smoothstep(10, 13, h));
  const dusk = smoothstep(15.5, 17, h) * (1 - smoothstep(19.5, 21, h)) * 0.6;
  out.birds = clamp(Math.max(dawn * 1.0, dusk, 0.35 * smoothstep(8, 11, h) * (1 - smoothstep(18, 20, h))), 0, 1) * clamp(greenery, 0, 1) * (1 - clamp(rain * 2, 0, 1)) * (1 - snow);
  out.night = 1 - smoothstep(4.5, 7, h) + smoothstep(21.5, 24, h);
  out.night = clamp(out.night, 0, 1);
  out.wetTyres = clamp(Math.max(wetness, rain), 0, 1);
  return out;
}

// ───────────── creaks ─────────────
/** Returns creak intensity 0..1 given sway excursion/velocity and jerk. */
export function creakIntensity(sway: number, swayVel: number, jerk: number, speed: number): number {
  const a = Math.abs(swayVel) * 6 + Math.abs(sway) * 2.5 + Math.abs(jerk) * 0.25;
  return clamp(a - 0.6, 0, 1.5) * smoothstep(0.3, 3, Math.abs(speed));
}

// ───────────── spatial voice selection ─────────────
export interface Candidate {
  id: string;
  dist: number;
  maxDist: number;
}
/** Nearest candidates within their audible range, limited to `budget`. Hysteresis: currently active ones get a 15% bonus. */
export function selectVoices(cands: Candidate[], budget: number, active: ReadonlySet<string>): string[] {
  return cands
    .filter((c) => c.dist <= c.maxDist)
    .map((c) => ({ id: c.id, score: c.dist / c.maxDist * (active.has(c.id) ? 0.85 : 1) + 0 }))
    .sort((a, b) => a.score - b.score)
    .slice(0, budget)
    .map((c) => c.id);
}

// ───────────── speech ─────────────
export function pickVoice<T extends { lang: string; name: string; localService?: boolean }>(voices: readonly T[], lang: 'fr' | 'nl' | 'en'): T | undefined {
  const prefs: Record<string, string[]> = {
    fr: ['fr-be', 'fr-fr', 'fr'],
    nl: ['nl-be', 'nl-nl', 'nl'],
    en: ['en-gb', 'en-us', 'en'],
  };
  const norm = (s: string) => s.toLowerCase().replace('_', '-');
  for (const p of prefs[lang]!) {
    const m = voices.filter((v) => (p.length > 2 ? norm(v.lang) === p : norm(v.lang).startsWith(p)));
    if (m.length) return m.find((v) => v.localService) ?? m[0];
  }
  return undefined;
}

export const SPEECH_LANG: Record<'fr' | 'nl' | 'en', string> = { fr: 'fr-BE', nl: 'nl-BE', en: 'en-GB' };

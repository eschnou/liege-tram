/**
 * CPU side of the light model: eye adaptation (natural light is compressed so night stays readable
 * while keeping relative sun / sky / moon balance physically right), sun transmittance, fog visibility.
 *
 * Scene light units: a horizontal surface under the high clear-sky sun receives ≈ 3 units
 * (DirectionalLight intensity ≈ 2.4 + sky). At night natural light is ≈ 0.04 units and
 * renderer.toneMappingExposure rises to ≈ 2.6, so artificial lights authored for that range
 * (street lamp PointLight ≈ 40–80 cd-units, decay 2; lit window emissive ≈ 0.6–1.5; lamp heads 20–60)
 * look right and still bloom.
 */
import { naturalIlluminance, type NaturalLightInput } from '../../core/env/light.ts';
import type { EnvState } from '../../core/contracts.ts';

export const SUN_TOA_LUX = 128000;
const _li: NaturalLightInput = { sunElevation: 0, moonElevation: 0, moonPhase: 0, cloudCover: 0, rain: 0, fog: 0, snow: 0 };
const S_DAY = 3.0;
const GAMMA = 0.3;

export interface Adaptation {
  /** Natural horizontal illuminance, lux. */
  lux: number;
  /** Scene-unit illuminance after adaptation. */
  sceneIllum: number;
  /** Multiplier from relative irradiance (sun at top of atmosphere = 1) to scene units. */
  gain: number;
  exposure: number;
  /** 0 day … 1 night (log-illuminance based). */
  night: number;
}

/**
 * @param skyLux luminance of the visible sky expressed as an equivalent illuminance (π·L), lux. The eye
 * adapts to the brightest large part of the field of view: at sunset / blue hour the sky is far brighter
 * than the ground, so exposure must not be set by ground illuminance alone (that washes the sky out).
 */
export function adaptation(env: EnvState, out: Adaptation, skyLux = 0): Adaptation {
  const L = _li;
  L.sunElevation = env.sunElevation;
  L.moonElevation = Math.asin(Math.max(-1, Math.min(1, env.moonDir[1])));
  L.moonPhase = env.moonPhase;
  L.cloudCover = env.cloudCover;
  L.rain = env.rain;
  L.fog = env.fog;
  L.snow = env.snow;
  const lux = naturalIlluminance(L);
  // Weather darkening is only half compensated by adaptation (storms look dark, overcast looks dull),
  // whereas day → night darkening is compressed by the full eye-adaptation curve.
  L.cloudCover = L.rain = L.fog = L.snow = 0;
  const clear = naturalIlluminance(L);
  const adaptLux = Math.sqrt(clear * lux);
  const eff = Math.max(adaptLux, skyLux);
  const s = S_DAY * Math.pow(eff / 110000, GAMMA);
  out.lux = lux;
  out.gain = s / (eff / SUN_TOA_LUX); // ⇒ scene illuminance = S(eff) · lux / eff
  out.sceneIllum = (out.gain * lux) / SUN_TOA_LUX;
  out.exposure = Math.min(3.2, Math.max(1, Math.pow(S_DAY / s, 0.25)));
  out.night = Math.min(1, Math.max(0, (Math.log10(1000) - Math.log10(lux)) / (Math.log10(1000) - Math.log10(0.3))));
  return out;
}

// Same atmosphere as the GLSL (km).
const RG = 6360;
const RT = 6460;
const RAY = [5.802e-3, 13.558e-3, 33.1e-3];
const OZ = [2.4e-3, 2.1e-3, 0.12e-3];
const MIE_EXT = 3.996e-3 + 0.5e-3;

/** Transmittance from altitude hKm toward dir (unit, y up) through the atmosphere. 0 if the ground blocks. */
export function transmittance(hKm: number, dir: readonly number[], mieScale: number, out: [number, number, number]): [number, number, number] {
  const r = RG + hKm;
  const dy = dir[1];
  const horiz = Math.sqrt(Math.max(0, dir[0] * dir[0] + dir[2] * dir[2]));
  // Ray in the (horizontal, vertical) plane from (0, r).
  const b = r * dy;
  const cG = r * r - RG * RG;
  const discG = b * b - cG;
  if (dy < 0 && discG > 0 && -b - Math.sqrt(discG) > 0) {
    out[0] = out[1] = out[2] = 0;
    return out;
  }
  const cT = r * r - RT * RT;
  const tMax = -b + Math.sqrt(b * b - cT);
  let o0 = 0;
  let o1 = 0;
  let o2 = 0;
  const N = 48;
  let t = 0;
  for (let i = 0; i < N; i++) {
    const nt = tMax * Math.pow((i + 0.5) / N, 1.6);
    const dt = nt - t;
    t = nt;
    const x = horiz * t;
    const y = r + dy * t;
    const h = Math.max(0, Math.sqrt(x * x + y * y) - RG);
    const rd = Math.exp(-h / 8);
    const md = (Math.exp(-h / 1.2) + 0.12 * Math.exp(-h / 4)) * MIE_EXT * mieScale;
    const oz = Math.max(0, 1 - Math.abs(h - 25) / 15);
    o0 += (RAY[0] * rd + md + OZ[0] * oz) * dt;
    o1 += (RAY[1] * rd + md + OZ[1] * oz) * dt;
    o2 += (RAY[2] * rd + md + OZ[2] * oz) * dt;
  }
  out[0] = Math.exp(-o0);
  out[1] = Math.exp(-o1);
  out[2] = Math.exp(-o2);
  return out;
}

/** Meteorological visibility in metres for the current weather. */
export function visibility(env: EnvState): number {
  let v = 30000 * Math.pow(45 / 30000, Math.pow(env.fog, 1.15));
  v /= 1 + 3.2 * env.rain;
  v /= 1 + 6 * env.snow;
  return v;
}

export function moonIlluminanceRel(phase: number): number {
  return (0.27 / SUN_TOA_LUX) * Math.pow(phase, 1.6);
}

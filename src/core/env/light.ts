/**
 * Natural light levels. Shared by core (street-light photocells, window occupancy) and render (eye/camera
 * adaptation), so both agree on "how dark it is".
 */

const RAD = Math.PI / 180;

// log10(horizontal illuminance in lux) under a clear sky vs. solar elevation in degrees.
// Sources: standard twilight illuminance tables (civil twilight end ≈ 3 lx, nautical ≈ 0.008 lx).
const ELEV = [-18, -15, -12, -9, -6, -4, -2, 0, 2, 5, 10, 15, 20, 30, 45, 60, 90];
const LOGLUX = [-3.3, -2.9, -2.1, -0.9, 0.5, 1.15, 1.85, 2.75, 3.4, 3.9, 4.32, 4.55, 4.7, 4.88, 5.02, 5.08, 5.12];

export function clearSkyLogLux(sunElevationRad: number): number {
  const e = sunElevationRad / RAD;
  if (e <= ELEV[0]) return LOGLUX[0];
  if (e >= ELEV[ELEV.length - 1]) return LOGLUX[LOGLUX.length - 1];
  let i = 1;
  while (ELEV[i] < e) i++;
  const t = (e - ELEV[i - 1]) / (ELEV[i] - ELEV[i - 1]);
  return LOGLUX[i - 1] + (LOGLUX[i] - LOGLUX[i - 1]) * t;
}

/** Fraction of clear-sky illuminance reaching the ground under the given weather (0..1). */
export function cloudAttenuation(cloudCover: number, rain: number, fog: number, snow = 0): number {
  const c = Math.min(1, Math.max(0, cloudCover));
  // Broken cloud barely changes global illuminance; a thick deck removes ~75–90 %, storms ~97 %.
  let k = 1 - 0.78 * Math.pow(c, 2.2);
  k *= 1 - 0.6 * Math.min(1, rain) * c;
  k *= 1 - 0.4 * Math.min(1, fog);
  k *= 1 - 0.3 * Math.min(1, snow);
  return Math.max(0.01, k);
}

/**
 * 0..1 natural light level (0 = full night, 1 = bright day) from the same sun/sky model: clear-sky illuminance
 * through twilight (0 at the end of civil twilight, ~0.5 at sunrise/sunset, ~1 by 12 degrees of sun) times a mild
 * power of the cloud/rain/fog/snow attenuation (thick overcast at noon reads ~0.8, a dark storm ~0.7).
 * Moon and city glow are deliberately left out.
 */
export function daylightLevel(sunElevation: number, cloudCover: number, rain: number, fog: number, snow = 0): number {
  const t = Math.min(1, Math.max(0, (clearSkyLogLux(sunElevation) - 0.7) / (4.3 - 0.7)));
  return t * t * (3 - 2 * t) * Math.pow(cloudAttenuation(cloudCover, rain, fog, snow), 0.15);
}

export interface NaturalLightInput {
  sunElevation: number;
  moonElevation: number;
  moonPhase: number;
  cloudCover: number;
  rain: number;
  fog: number;
  snow: number;
}

/**
 * Horizontal illuminance from sky + sun + moon, lux. Includes the sky-glow floor of a mid-sized city
 * (Liège: ~0.08 lx clear, more under cloud that reflects the street lighting back down).
 */
export function naturalIlluminance(i: NaturalLightInput, urbanGlow = true): number {
  const att = cloudAttenuation(i.cloudCover, i.rain, i.fog, i.snow);
  const sun = Math.pow(10, clearSkyLogLux(i.sunElevation)) * att;
  const mAlt = i.moonElevation / RAD;
  const moon = mAlt > -1 ? 0.27 * Math.pow(i.moonPhase, 1.6) * Math.max(0, Math.sin(Math.max(0, i.moonElevation)) + 0.02) * att : 0;
  const glow = urbanGlow ? 0.08 * (1 + 5 * i.cloudCover + 3 * i.fog) : 0.0005;
  return sun + moon + glow;
}

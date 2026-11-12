/**
 * Low-precision solar / lunar ephemeris (after Meeus and the widely used "suncalc" formulation),
 * accurate to well under a tenth of a degree for the sun and ~0.5° for the moon, which is far beyond
 * what a sky renderer needs. Pure maths: no Date, no time zones (deterministic everywhere).
 */

export const LIEGE = { lat: 50.6326, lon: 5.5797 } as const;

const RAD = Math.PI / 180;
const OBLIQUITY = 23.4397 * RAD;

export function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/** Days from 2000-01-01T00:00Z to yyyy-01-01T00:00Z. */
function daysToYear(year: number): number {
  let d = 0;
  if (year >= 2000) for (let y = 2000; y < year; y++) d += isLeapYear(y) ? 366 : 365;
  else for (let y = year; y < 2000; y++) d -= isLeapYear(y) ? 366 : 365;
  return d;
}

/** Days since J2000.0 (2000-01-01T12:00 TT ≈ UTC) for a UTC instant. dayOfYear is 1-based. */
export function daysSinceJ2000(year: number, dayOfYear: number, utcHours: number): number {
  return daysToYear(year) + (dayOfYear - 1) + utcHours / 24 - 0.5;
}

/** 0 = Sunday … 6 = Saturday. */
export function weekday(year: number, dayOfYear: number): number {
  // 2000-01-01 was a Saturday (6).
  const d = daysToYear(year) + dayOfYear - 1;
  return (((6 + d) % 7) + 7) % 7;
}

function lastSundayDoy(year: number, month: 3 | 10): number {
  const cum = isLeapYear(year) ? [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335] : [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const lastDay = cum[month - 1] + 31; // March and October both have 31 days
  return lastDay - weekday(year, lastDay);
}

/** UTC offset in hours of Belgian civil time (CET / CEST, EU rule: last Sunday of March → last Sunday of October). */
export function brusselsUtcOffset(year: number, dayOfYear: number, localHours: number): number {
  const start = lastSundayDoy(year, 3);
  const end = lastSundayDoy(year, 10);
  // Switch happens at 01:00 UTC = 02:00 CET (spring) / 03:00 CEST (autumn).
  const t = dayOfYear + localHours / 24;
  return t >= start + 2 / 24 && t < end + 3 / 24 ? 2 : 1;
}

export interface Horizontal {
  /** Geometric altitude above the horizon, radians. */
  altitude: number;
  /** Azimuth from north, clockwise toward east, radians [0, 2π). */
  azimuth: number;
}

function siderealTime(d: number, lonRad: number): number {
  return RAD * (280.16 + 360.9856235 * d) + lonRad;
}

function toHorizontal(ra: number, dec: number, d: number, lat: number, lon: number, out: Horizontal): Horizontal {
  const phi = lat * RAD;
  const H = siderealTime(d, lon * RAD) - ra;
  out.altitude = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  // Azimuth measured from south toward west, then rotated to "from north, clockwise".
  const azS = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
  let az = azS + Math.PI;
  az %= 2 * Math.PI;
  if (az < 0) az += 2 * Math.PI;
  out.azimuth = az;
  return out;
}

export interface Equatorial {
  ra: number;
  dec: number;
  /** km (moon) or AU-ish arbitrary (sun). */
  dist: number;
}

export function sunEquatorial(d: number, out: Equatorial): Equatorial {
  const M = RAD * (357.5291 + 0.98560028 * d);
  const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  const L = M + C + RAD * 102.9372 + Math.PI;
  out.ra = Math.atan2(Math.sin(L) * Math.cos(OBLIQUITY), Math.cos(L));
  out.dec = Math.asin(Math.sin(L) * Math.sin(OBLIQUITY));
  out.dist = 149598000;
  return out;
}

export function moonEquatorial(d: number, out: Equatorial): Equatorial {
  const L = RAD * (218.316 + 13.176396 * d);
  const M = RAD * (134.963 + 13.064993 * d);
  const F = RAD * (93.272 + 13.22935 * d);
  const l = L + RAD * 6.289 * Math.sin(M);
  const b = RAD * 5.128 * Math.sin(F);
  out.ra = Math.atan2(Math.sin(l) * Math.cos(OBLIQUITY) - Math.tan(b) * Math.sin(OBLIQUITY), Math.cos(l));
  out.dec = Math.asin(Math.sin(b) * Math.cos(OBLIQUITY) + Math.cos(b) * Math.sin(OBLIQUITY) * Math.sin(l));
  out.dist = 385001 - 20905 * Math.cos(M);
  return out;
}

const _eqS: Equatorial = { ra: 0, dec: 0, dist: 0 };
const _eqM: Equatorial = { ra: 0, dec: 0, dist: 0 };

export function sunHorizontal(d: number, lat: number, lon: number, out: Horizontal): Horizontal {
  sunEquatorial(d, _eqS);
  return toHorizontal(_eqS.ra, _eqS.dec, d, lat, lon, out);
}

export function moonHorizontal(d: number, lat: number, lon: number, out: Horizontal): Horizontal {
  moonEquatorial(d, _eqM);
  const h = toHorizontal(_eqM.ra, _eqM.dec, d, lat, lon, out);
  // Topocentric parallax (~0.95°) lowers the moon noticeably near the horizon.
  h.altitude -= Math.asin(6378 / _eqM.dist) * Math.cos(h.altitude);
  return h;
}

/** Illuminated fraction of the lunar disc, 0 new … 1 full, and whether it is waxing. */
export function moonIllumination(d: number): { fraction: number; waxing: boolean } {
  sunEquatorial(d, _eqS);
  moonEquatorial(d, _eqM);
  const phi = Math.acos(
    Math.min(1, Math.max(-1, Math.sin(_eqS.dec) * Math.sin(_eqM.dec) + Math.cos(_eqS.dec) * Math.cos(_eqM.dec) * Math.cos(_eqS.ra - _eqM.ra))),
  );
  const inc = Math.atan2(_eqS.dist * Math.sin(phi), _eqM.dist - _eqS.dist * Math.cos(phi));
  const angle = Math.atan2(
    Math.cos(_eqS.dec) * Math.sin(_eqS.ra - _eqM.ra),
    Math.sin(_eqS.dec) * Math.cos(_eqM.dec) - Math.cos(_eqS.dec) * Math.sin(_eqM.dec) * Math.cos(_eqS.ra - _eqM.ra),
  );
  return { fraction: (1 + Math.cos(inc)) / 2, waxing: angle < 0 };
}

/** Atmospheric refraction (Bennett / Sæmundsson), radians, for a geometric altitude in radians. */
export function refraction(altitude: number): number {
  const h = Math.max(altitude / RAD, -1.9);
  // Sæmundsson: R (arcmin) = 1.02 / tan(h + 10.3 / (h + 5.11)), h in degrees (true altitude).
  const r = 1.02 / Math.tan(RAD * (h + 10.3 / (h + 5.11)));
  return Math.max(0, r) * (RAD / 60);
}

/** Unit direction in the world frame (+X east, +Y up, +Z south) from altitude / azimuth (from north, clockwise). */
export function horizontalToDir(altitude: number, azimuth: number, out: [number, number, number]): [number, number, number] {
  const c = Math.cos(altitude);
  out[0] = Math.sin(azimuth) * c;
  out[1] = Math.sin(altitude);
  out[2] = -Math.cos(azimuth) * c;
  return out;
}

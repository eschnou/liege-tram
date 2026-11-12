/** Time-of-day / weekday / weather demand curves shared by traffic and pedestrians. All return ~0..1 (peaks can exceed slightly). */

const g = (h: number, c: number, w: number): number => {
  let d = Math.abs(h - c);
  if (d > 12) d = 24 - d;
  return Math.exp(-((d / w) ** 2));
};

/** 0 = Monday .. 6 = Sunday, for a dayOfYear of 2026 (1 January 2026 is a Thursday). */
export function weekdayOf(dayOfYear: number): number {
  return (((Math.floor(dayOfYear) - 1 + 3) % 7) + 7) % 7;
}

export function isWeekend(weekday: number): boolean {
  return weekday >= 5;
}

/** Road traffic intensity. */
export function trafficFactor(hour: number, weekday: number): number {
  const h = ((hour % 24) + 24) % 24;
  if (isWeekend(weekday)) {
    const sat = weekday === 5 ? 1 : 0.8;
    return Math.min(1, 0.05 + 0.1 * g(h, 1.5, 2) + sat * (0.55 * g(h, 14, 3.5) + 0.35 * g(h, 18.5, 2.5)) + 0.25 * g(h, 11, 2));
  }
  const fri = weekday === 4 ? 1.08 : 1;
  return Math.min(1, fri * (0.07 + 0.95 * g(h, 8, 1.2) + 0.55 * g(h, 12.5, 2) + 0.95 * g(h, 17.3, 1.6) + 0.3 * g(h, 21, 2.2)) * (h > 1 && h < 4.5 ? 0.45 : 1));
}

/** Pedestrian intensity on the street. */
export function pedFactor(hour: number, weekday: number): number {
  const h = ((hour % 24) + 24) % 24;
  if (isWeekend(weekday)) {
    const sat = weekday === 5 ? 1 : 0.7;
    return Math.min(1, 0.06 + sat * (0.9 * g(h, 14.5, 3.2)) + 0.3 * g(h, 11, 1.5) + 0.25 * g(h, 21.5, 2) * (weekday === 5 ? 1 : 0.5) + 0.15 * g(h, 1, 2));
  }
  return Math.min(1, 0.06 + 0.7 * g(h, 8.2, 1.1) + 0.55 * g(h, 12.5, 1.3) + 0.8 * g(h, 17.3, 1.5) + 0.3 * g(h, 21, 2) + 0.12 * g(h, 14.5, 2.5));
}

/** 0..1 intensity of night-life (students around bars) — high after 21:00 on Thursday to Saturday nights. */
export function nightlifeFactor(hour: number, weekday: number): number {
  const h = ((hour % 24) + 24) % 24;
  const late = h >= 20.5 || h < 4;
  if (!late) return 0;
  // the night belongs to the day it started on: after midnight use the previous weekday
  const day = h < 4 ? (weekday + 6) % 7 : weekday;
  const night = day === 3 ? 0.9 : day === 4 || day === 5 ? 1 : day === 2 ? 0.45 : day === 6 ? 0.3 : 0.12;
  const shape = h >= 20.5 ? g(h, 24, 3.2) : g(h + 24, 24, 3.2);
  return night * shape;
}

/** Visibility-driven factors from the environment. */
export function wetFactors(rain: number, wetness: number): { speed: number; gap: number; decel: number } {
  const w = Math.max(wetness, rain * 0.8);
  return { speed: 1 - 0.18 * w - 0.07 * rain, gap: 1 + 0.55 * w, decel: 1 - 0.3 * w };
}

/**
 * Vehicles per km of lane (all lanes of a class counted) at traffic factor 1 (rush hour, normal weekday), indexed by `TrafficClass`:
 * service, local, collector, arterial, primary, cycleway. An urban arterial at rush hour carries ~26 veh/km/lane on average
 * (free-flowing 18, queues at the signals 100+), a residential street ~5.
 */
export const CLASS_DENSITY: readonly number[] = [1.5, 5, 11, 26, 28, 2];
/** How strongly each class follows the daily curve (factor^exp): arterials swing fully, side streets stay more constant. */
export const CLASS_FACTOR_EXP: readonly number[] = [0.6, 0.65, 0.8, 1, 1, 0.8];

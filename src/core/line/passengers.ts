/** Deterministic passenger exchange model. */

/** Relative demand over the day, 0.05 (night) .. 1 (peak). */
export function demandFactor(hours: number): number {
  const g = (h: number, c: number, w: number) => Math.exp(-(((h - c) / w) ** 2));
  const h = ((hours % 24) + 24) % 24;
  const v = 0.1 + 0.85 * g(h, 8, 1.3) + 0.75 * g(h, 17, 1.8) + 0.4 * g(h, 12.5, 2.5) + 0.25 * g(h, 21, 2) * 0.6;
  const night = h < 4.5 ? 0.35 : 1;
  return Math.min(1, v * night);
}

export interface ExchangeInput {
  load: number;
  capacity: number;
  importance: number;
  timeOfDay: number;
  terminal: boolean;
  first: boolean;
}

export interface Exchange {
  alight: number;
  board: number;
}

/** `rng` must be a seeded generator so the result depends only on (seed, station, visit). */
export function exchangeVolumes(rng: () => number, p: ExchangeInput): Exchange {
  const demand = demandFactor(p.timeOfDay);
  let alight: number;
  if (p.terminal) alight = p.load;
  else {
    const frac = Math.min(0.85, Math.max(0.05, (0.14 + 0.08 * p.importance) * (0.6 + 0.8 * rng()) * (0.7 + 0.5 * demand)));
    alight = Math.round(p.load * frac);
  }
  let board = 0;
  if (!p.terminal) {
    const mean = (6 + 26 * demand) * p.importance * (p.first ? 1.6 : 1);
    board = Math.round(mean * (0.55 + 0.9 * rng()));
    const room = Math.floor(p.capacity * 0.92) - (p.load - alight);
    board = Math.max(0, Math.min(board, room));
  }
  return { alight, board };
}

/** Seconds the doors must stay open (alighting and boarding overlap on 8 doors per side). */
export function exchangeDuration(alight: number, board: number, doors = 8): number {
  return 4 + (alight + board) / (doors * 0.8) + (board > 0 ? 2 : 0);
}

/** Small integer hash -> 32-bit seed. */
export function hashSeed(...n: number[]): number {
  let h = 0x811c9dc5;
  for (const x of n) {
    h ^= x | 0;
    h = Math.imul(h, 0x01000193);
    h ^= h >>> 15;
  }
  return h >>> 0;
}

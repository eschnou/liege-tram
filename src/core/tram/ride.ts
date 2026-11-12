/** Deterministic helpers for the ride model: seeded PRNG and a smooth 1-D track irregularity signal. */

/** mulberry32: small, fast, seedable. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashUnit(i: number, salt: number): number {
  let h = Math.imul(i | 0, 0x27d4eb2d) ^ Math.imul(salt | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return ((h >>> 0) / 4294967296) * 2 - 1;
}

/**
 * Lateral track irregularity as a function of arc-length only (so it is identical however fast you drive over it):
 * three octaves of cubic value noise at 3, 7 and 17 m wavelengths, roughly unit RMS in total.
 */
export class TrackIrregularity {
  private readonly salt: number;
  private static readonly WAVELENGTHS = [3, 7, 17] as const;
  private static readonly AMPLITUDES = [0.55, 0.7, 0.45] as const;

  constructor(seed: number) {
    this.salt = Math.imul(seed | 0, 0x9e3779b1) | 0;
  }

  /** Roughly unit-RMS value at s. */
  at(s: number): number {
    let sum = 0;
    for (let o = 0; o < 3; o++) {
      const u = s / TrackIrregularity.WAVELENGTHS[o];
      const i = Math.floor(u);
      const f = u - i;
      const w = f * f * (3 - 2 * f);
      const a = hashUnit(i, this.salt + o);
      const b = hashUnit(i + 1, this.salt + o);
      sum += TrackIrregularity.AMPLITUDES[o] * (a + (b - a) * w);
    }
    return sum;
  }
}

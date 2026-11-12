/** Small deterministic PRNG (mulberry32): returns floats in [0, 1). */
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

/** Smooth 1D value noise in [-1, 1], periodic every 256 units. */
export class ValueNoise1D {
  private readonly v = new Float64Array(256);
  constructor(rng: () => number) {
    for (let i = 0; i < 256; i++) this.v[i] = rng() * 2 - 1;
  }
  at(x: number): number {
    const i = Math.floor(x);
    const f = x - i;
    const a = this.v[i & 255];
    const b = this.v[(i + 1) & 255];
    const t = f * f * (3 - 2 * f);
    return a + (b - a) * t;
  }
  /** Three octaves, normalised to about [-1, 1]. */
  fbm(x: number): number {
    return (this.at(x) + 0.5 * this.at(x * 2.03 + 17.1) + 0.25 * this.at(x * 4.07 + 41.3)) / 1.75;
  }
}

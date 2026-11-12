import { describe, expect, it } from 'vitest';
import * as d from './dsp.ts';

const SR = 24000;
const finite = (x: Float32Array) => x.every((v) => Number.isFinite(v));
const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

describe('dsp buffers', () => {
  const makers: Record<string, () => Float32Array> = {
    thump: () => d.thump(SR, 1),
    clatter: () => d.clatter(SR),
    clunk: () => d.clunk(SR, { f: 80, ring: 600, dur: 0.3, noise: 1 }),
    hiss: () => d.airHiss(SR, { dur: 0.5, attack: 0.02, decay: 0.2, f0: 3000, f1: 1500, q: 1 }),
    chime: () => d.toneSeq(SR, [{ f: 880, t: 0, dur: 0.3 }, { f: 660, t: 0.3, dur: 0.4 }], { bell: true }),
    bell: () => d.bellStrike(SR, 700, 1.2),
    church: () => d.churchLoop(SR),
    crossing: () => d.crossingLoop(SR),
    siren: () => d.sirenLoop(SR),
    thunder: () => d.thunder(SR, 1, 4),
    creak: () => d.creak(SR, 2),
    wiper: () => d.wiperStroke(SR, true),
    click: () => d.click(SR, 1),
    crash: () => d.crash(SR),
    drops: () => d.droplets(SR, 100, 1, [2000, 6000]),
    gravel: () => d.gravel(SR),
    babble: () => d.babble(SR),
    bird: () => d.birdChirp(SR, 3),
    ir: () => d.impulseResponse(SR, 0.5, 0.2, 1, [0.01, 0.02], 4000),
  };
  for (const [name, mk] of Object.entries(makers)) {
    it(`${name}: finite, non-silent, peak<=1`, () => {
      const x = mk();
      expect(finite(x)).toBe(true);
      expect(peak(x)).toBeGreaterThan(0.3);
      expect(peak(x)).toBeLessThanOrEqual(1);
    });
  }
  it('loops are seamless (end vs start jump small)', () => {
    for (const x of [d.churchLoop(SR), d.crossingLoop(SR), d.sirenLoop(SR), d.babble(SR)]) {
      const jump = Math.abs(x[0]! - x[x.length - 1]!);
      expect(jump).toBeLessThan(0.25);
    }
  });
  it('thump is transient: energy in first 100ms dominates', () => {
    const x = d.thump(SR, 0);
    const e = (a: number, b: number) => d.rmsOf(x.subarray(Math.floor(a * SR), Math.floor(b * SR)));
    expect(e(0, 0.1)).toBeGreaterThan(6 * e(0.3, 0.45));
  });
});

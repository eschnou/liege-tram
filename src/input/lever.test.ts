import { describe, expect, it } from 'vitest';
import { createLever, slewLever, stepLever, type LeverParams } from './lever.ts';

const P: LeverParams = { rate: 1, detent: 0.5 };
const run = (l: ReturnType<typeof createLever>, dir: number, secs: number, dt = 1 / 60) => {
  for (let t = 0; t < secs - 1e-9; t += dt) stepLever(l, dir, dt, P);
};

describe('master lever', () => {
  it('stays where it is put', () => {
    const l = createLever();
    run(l, 1, 0.4);
    const p = l.pos;
    expect(p).toBeCloseTo(0.4, 1);
    run(l, 0, 2);
    expect(l.pos).toBe(p);
  });

  it('moves smoothly and clamps at +1 / -1', () => {
    const l = createLever();
    run(l, 1, 3);
    expect(l.pos).toBe(1);
    const l2 = createLever();
    run(l2, -1, 3);
    expect(l2.pos).toBe(-1);
  });

  it('pauses at the coast detent when crossing from brake to traction', () => {
    const l = createLever(-0.3);
    run(l, 1, 0.31); // arrives at 0
    expect(l.pos).toBe(0);
    run(l, 1, 0.3); // still inside the 0.5 s detent
    expect(l.pos).toBe(0);
    run(l, 1, 0.4); // detent over, moving again
    expect(l.pos).toBeGreaterThan(0.05);
  });

  it('pauses at coast crossing from traction to brake too', () => {
    const l = createLever(0.2);
    run(l, -1, 0.4);
    expect(l.pos).toBe(0);
    run(l, -1, 0.7);
    expect(l.pos).toBeLessThan(0);
  });

  it('does not detent when starting from coast; releasing inside the detent keeps coast', () => {
    const l = createLever(0);
    run(l, 1, 0.2);
    expect(l.pos).toBeCloseTo(0.2, 1);
    const m = createLever(-0.1);
    run(m, 1, 0.2);
    expect(m.pos).toBe(0);
    run(m, 0, 1);
    expect(m.pos).toBe(0);
    run(m, 1, 0.1); // fresh press from coast: no detent
    expect(m.pos).toBeGreaterThan(0.05);
  });

  it('handles a big dt crossing coast in one step', () => {
    const l = createLever(-0.1);
    stepLever(l, 1, 0.3, P); // reaches 0 after 0.1 s, then 0.2 s of detent
    expect(l.pos).toBe(0);
  });

  it('slews toward an analogue target without detent', () => {
    const l = createLever(-0.5);
    slewLever(l, 0.5, 0.1, 5);
    expect(l.pos).toBeCloseTo(0, 5);
    slewLever(l, 0.5, 1, 5);
    expect(l.pos).toBe(0.5);
    slewLever(l, 0.9, 0.001, Infinity);
    expect(l.pos).toBe(0.9);
  });
});

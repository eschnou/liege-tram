import { describe, expect, it } from 'vitest';
import { createTrackPath, createTrackSample } from './path.ts';
import { makeStraightTrack, makeTestTrack } from './fixtures.ts';
import type { TrackData } from '../../world/schema.ts';

const track = createTrackPath(makeTestTrack());

describe('catenary', () => {
  it('is present everywhere when the data has no catenary ranges', () => {
    const t = createTrackPath(makeStraightTrack(500));
    for (const s of [-10, 0, 250, 500, 900]) expect(t.hasCatenaryAt(s)).toBe(true);
  });

  it('follows the catenary ranges of the test track (merged, inclusive of the ends)', () => {
    expect(track.hasCatenaryAt(0)).toBe(false);
    expect(track.hasCatenaryAt(329)).toBe(false);
    expect(track.hasCatenaryAt(331)).toBe(true);
    expect(track.hasCatenaryAt(700)).toBe(true);
    expect(track.hasCatenaryAt(1049)).toBe(true);
    expect(track.hasCatenaryAt(1051)).toBe(false);
    expect(track.hasCatenaryAt(1400)).toBe(false);
    const merged = createTrackPath(makeStraightTrack(1000, { catenary: [{ s0: 400, s1: 600 }, { s0: 100, s1: 300 }, { s0: 250, s1: 420 }] }));
    expect(merged.hasCatenaryAt(50)).toBe(false);
    expect(merged.hasCatenaryAt(350)).toBe(true); // overlapping ranges merge
    expect(merged.hasCatenaryAt(410)).toBe(true);
    expect(merged.hasCatenaryAt(700)).toBe(false);
  });
});

describe('TrackPath', () => {
  it('has the expected length and clamps queries', () => {
    expect(track.length).toBeGreaterThan(1480);
    expect(track.length).toBeLessThan(1520);
    const a = track.sample(-50);
    const b = track.sample(1e9);
    expect(a.s).toBe(0);
    expect(b.s).toBeCloseTo(track.length, 6);
    expect(Number.isFinite(track.sample(NaN).pos[0])).toBe(true);
  });

  it('is arc-length parametrised (position steps match ds)', () => {
    const p = createTrackSample();
    const q = createTrackSample();
    for (let s = 5; s < track.length - 5; s += 7.3) {
      track.sample(s, p);
      track.sample(s + 0.5, q);
      const d = Math.hypot(q.pos[0] - p.pos[0], q.pos[1] - p.pos[1], q.pos[2] - p.pos[2]);
      expect(d).toBeGreaterThan(0.49);
      expect(d).toBeLessThan(0.51);
    }
  });

  it('tangent is unit length and consistent with position derivative', () => {
    const p = createTrackSample();
    const q = createTrackSample();
    for (let s = 10; s < track.length - 10; s += 13.1) {
      track.sample(s, p);
      track.sample(s + 0.2, q);
      const t = p.tangent;
      expect(Math.hypot(t[0], t[1], t[2])).toBeCloseTo(1, 6);
      const dx = (q.pos[0] - p.pos[0]) / 0.2;
      const dz = (q.pos[2] - p.pos[2]) / 0.2;
      expect(dx * t[0] + dz * t[2]).toBeGreaterThan(0.99 * Math.hypot(t[0], t[2]));
    }
  });

  it('reports ~1/25 signed curvature (left positive) in the 25 m curve and ~0 on straights', () => {
    const mid = track.sample(300 + 19.6);
    expect(mid.curvature).toBeGreaterThan(0.04 * 0.93);
    expect(mid.curvature).toBeLessThan(0.04 * 1.07);
    expect(Math.abs(track.sample(150).curvature)).toBeLessThan(1e-4);
    // right-hand arc of the S-bend is negative
    expect(track.sample(489.3 + 21).curvature).toBeLessThan(-0.01);
    expect(track.sample(531.2 + 21).curvature).toBeGreaterThan(0.01);
    // heading after the left curve is west: tangent ~ -X
    const after = track.sample(400);
    expect(after.tangent[0]).toBeLessThan(-0.99);
  });

  it('integrated curvature equals the heading change (90 degrees through the curve)', () => {
    let sum = 0;
    for (let s = 280; s < 360; s += 0.25) sum += track.sample(s).curvature * 0.25;
    expect(sum).toBeCloseTo(Math.PI / 2, 1);
  });

  it('reports gradient: +2.5 % climb, -3 % descent, level elsewhere', () => {
    expect(track.sample(100).grade).toBeCloseTo(0, 3);
    expect(track.sample(670).grade).toBeGreaterThan(0.024);
    expect(track.sample(670).grade).toBeLessThan(0.026);
    expect(track.sample(1150).grade).toBeLessThan(-0.029);
    expect(track.sample(670).tangent[1]).toBeGreaterThan(0.02);
  });

  it('looks up speed limits and surfaces', () => {
    expect(track.speedLimitAt(50)).toBeCloseTo(50 / 3.6, 6);
    expect(track.speedLimitAt(150)).toBeCloseTo(70 / 3.6, 6);
    expect(track.speedLimitAt(320)).toBeCloseTo(15 / 3.6, 6);
    expect(track.speedLimitAt(950)).toBeCloseTo(30 / 3.6, 6);
    expect(track.surfaceAt(10)).toBe('ballast');
    expect(track.surfaceAt(400)).toBe('asphalt');
    expect(track.surfaceAt(700)).toBe('concrete');
    expect(track.surfaceAt(1300)).toBe('grass');
    expect(track.pointsS).toEqual([620, 1100]);
    expect(track.isStreetRunning(500)).toBe(true);
    expect(track.isStreetRunning(100)).toBe(false);
  });

  it('applies defaults and overlap rules (min speed, last surface wins)', () => {
    const d: TrackData = {
      ...makeStraightTrack(100),
      surfaces: [
        { s0: 0, s1: 80, kind: 'grass' },
        { s0: 40, s1: 60, kind: 'paved' },
      ],
      speedLimits: [
        { s0: 0, s1: 60, kmh: 50 },
        { s0: 20, s1: 40, kmh: 20 },
      ],
    };
    const t = createTrackPath(d);
    expect(t.surfaceAt(50)).toBe('paved');
    expect(t.surfaceAt(90)).toBe('ballast');
    expect(t.speedLimitAt(30)).toBeCloseTo(20 / 3.6, 6);
    expect(t.speedLimitAt(90)).toBeCloseTo(50 / 3.6, 6);
  });

  it('does not produce noisy curvature from noisy 1 m input', () => {
    const d = makeStraightTrack(500);
    // deterministic pseudo-noise, +-4 cm laterally
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296 - 0.5) * 2;
    d.points = d.points.map((p) => [p[0] + rnd() * 0.04, p[1] + rnd() * 0.01, p[2]]);
    const t = createTrackPath(d);
    let maxK = 0;
    let maxG = 0;
    for (let s = 10; s < 490; s += 0.5) {
      const sp = t.sample(s);
      maxK = Math.max(maxK, Math.abs(sp.curvature));
      maxG = Math.max(maxG, Math.abs(sp.grade));
    }
    expect(maxK).toBeLessThan(0.004); // radius > 250 m
    expect(maxG).toBeLessThan(0.01);
  });

  it('offsetPoint places points left/right of the direction of travel', () => {
    const left = track.offsetPoint(100, 2, 1);
    const c = track.sample(100);
    // heading north: left is -X
    expect(left[0]).toBeCloseTo(c.pos[0] - 2, 6);
    expect(left[1]).toBeCloseTo(c.pos[1] + 1, 6);
    expect(left[2]).toBeCloseTo(c.pos[2], 6);
    const right = track.offsetPoint(400, -3, 0); // heading west: right is north (-Z)
    const c2 = track.sample(400);
    expect(right[2]).toBeCloseTo(c2.pos[2] - 3, 3);
  });

  it('finds the nearest s with and without a hint, with signed lateral offset', () => {
    const c = track.sample(700);
    const p = track.offsetPoint(700, 1.5, 0);
    const r = track.nearest(p[0], p[2]);
    expect(r.s).toBeCloseTo(700, 1);
    expect(r.distance).toBeCloseTo(1.5, 2);
    expect(r.lateral).toBeCloseTo(1.5, 2);
    const q = track.offsetPoint(320, -2, 0);
    const r2 = track.nearest(q[0], q[2], 300, 50);
    expect(r2.s).toBeCloseTo(320, 0);
    expect(r2.lateral).toBeCloseTo(-2, 1);
    expect(c.s).toBe(700);
  });

  it('rejects degenerate data', () => {
    expect(() => createTrackPath({ ...makeStraightTrack(10), points: [[0, 0, 0]] })).toThrow();
    expect(() => createTrackPath({ ...makeStraightTrack(10), points: [[0, 0, 0], [0, 0, 0]] })).toThrow();
  });
});

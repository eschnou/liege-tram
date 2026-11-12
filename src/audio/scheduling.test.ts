import { describe, expect, it } from 'vitest';
import { CreakGate, planJoint, RepeatScheduler, StopDetector } from './scheduling.ts';
import { AXLE_SPACING, CarrierTracker, PULSE_NUMBERS, ambienceMix, axleDelay, dopplerFactor, gearMeshHz, motorHz, pickVoice, rollingLevels, selectVoices, tractionLevels } from './mapping.ts';

describe('RepeatScheduler', () => {
  it('fires at interval while held, none after release', () => {
    const s = new RepeatScheduler();
    const times: number[] = [];
    s.setHeld(true, 0);
    for (let t = 0; t < 1.0; t += 1 / 60) s.tick(t, 0.05, 0.3, times);
    expect(times.length).toBeGreaterThanOrEqual(3);
    expect(times.length).toBeLessThanOrEqual(4);
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeCloseTo(0.3, 3);
    s.setHeld(false, 1);
    const after: number[] = [];
    s.tick(1.5, 0.05, 0.3, after);
    expect(after.length).toBe(0);
  });
  it('does not burst after a long gap', () => {
    const s = new RepeatScheduler();
    s.setHeld(true, 0);
    const out: number[] = [];
    s.tick(100, 0.05, 0.3, out);
    expect(out.length).toBeLessThanOrEqual(2);
  });
});

describe('joints', () => {
  it('double thump spaced by axle spacing / speed', () => {
    const hits = planJoint(0, 10, 'paved', 0);
    expect(hits).toHaveLength(2);
    expect(hits[1]!.delay).toBeCloseTo(AXLE_SPACING / 10, 6);
    expect(axleDelay(20)).toBeLessThan(axleDelay(5));
  });
  it('grass thumps are quieter than paved', () => {
    expect(planJoint(0, 10, 'grass', 0)[0]!.gain).toBeLessThan(planJoint(0, 10, 'paved', 0)[0]!.gain * 0.4);
  });
});

describe('creaks/stop', () => {
  it('creak gate respects cooldown', () => {
    const g = new CreakGate();
    expect(g.tick(0.016, 1, 0)).toBeGreaterThan(0);
    expect(g.tick(0.016, 1, 0)).toBe(0);
    expect(g.tick(0.016, 0, 0)).toBe(0);
  });
  it('stop detector', () => {
    const d = new StopDetector();
    expect(d.tick(0)).toBeNull();
    expect(d.tick(1)).toBe('start');
    expect(d.tick(0.5)).toBeNull();
    expect(d.tick(0.01)).toBe('stop');
    expect(d.tick(0.01)).toBeNull();
  });
});

describe('mapping', () => {
  it('carrier: async then stepped, bounded, mostly monotone between jumps', () => {
    const t = new CarrierTracker();
    let prev = 0;
    let jumps = 0;
    for (let ms = 0; ms <= 1; ms += 0.002) {
      const c = t.update(motorHz(ms));
      expect(c.carrier).toBeGreaterThan(0);
      expect(c.carrier).toBeLessThanOrEqual(1500 * 1.001);
      if (prev && c.carrier < prev * 0.9) jumps++;
      prev = c.carrier;
    }
    expect(jumps).toBeGreaterThanOrEqual(PULSE_NUMBERS.length - 4);
    expect(new CarrierTracker().update(5).carrier).toBe(1050);
  });
  it('carrier hysteresis: no chatter when fm wobbles around a boundary', () => {
    const t = new CarrierTracker();
    t.update(40);
    let changes = 0;
    let m = t.mode;
    for (let i = 0; i < 200; i++) {
      t.update(1500 / 33 + Math.sin(i) * 0.4);
      if (t.mode !== m) changes++, (m = t.mode);
    }
    expect(changes).toBeLessThanOrEqual(2);
  });
  it('whine level follows load, regen flagged, off when unpowered', () => {
    const a = tractionLevels(0.9, 0.5, 10, true);
    const b = tractionLevels(0.1, 0.5, 10, true);
    expect(a.whine).toBeGreaterThan(b.whine);
    expect(tractionLevels(-0.5, 0.5, 10, true).regen).toBe(1);
    expect(tractionLevels(0.5, 0.5, 10, false).whine).toBe(0);
  });
  it('gear mesh scales with speed', () => {
    expect(gearMeshHz(20)).toBeCloseTo(2 * gearMeshHz(10), 6);
  });
  it('rolling: grass much quieter than paved, grows with speed', () => {
    const g = rollingLevels('grass', 15, 0, 0);
    const p = rollingLevels('paved', 15, 0, 0);
    expect(g.roar).toBeLessThan(p.roar * 0.25);
    expect(rollingLevels('paved', 5, 0, 0).roar).toBeLessThan(p.roar);
    expect(rollingLevels('paved', 0, 0, 0).roar).toBe(0);
    expect(rollingLevels('paved', 10, 0, 0.05).growl).toBeGreaterThan(0.9);
  });
  it('doppler: approaching raises pitch', () => {
    expect(dopplerFactor(-30)).toBeGreaterThan(1);
    expect(dopplerFactor(30)).toBeLessThan(1);
  });
  it('ambience: birds by day not at night, traffic quieter at night', () => {
    const noon = ambienceMix(7, 0, 1, 0, 0);
    const night = ambienceMix(2, 0, 1, 0, 0);
    expect(noon.birds).toBeGreaterThan(0.5);
    expect(night.birds).toBe(0);
    expect(night.traffic).toBeLessThan(noon.traffic * 0.6);
    expect(night.night).toBeGreaterThan(0.9);
    expect(ambienceMix(7, 1, 1, 1, 0).birds).toBe(0);
  });
  it('voice budget: nearest win, out-of-range dropped', () => {
    const c = [
      { id: 'a', dist: 10, maxDist: 100 },
      { id: 'b', dist: 5, maxDist: 100 },
      { id: 'c', dist: 50, maxDist: 100 },
      { id: 'd', dist: 500, maxDist: 100 },
    ];
    expect(selectVoices(c, 2, new Set())).toEqual(['b', 'a']);
    expect(selectVoices(c, 10, new Set())).toEqual(['b', 'a', 'c']);
  });
  it('voice picking prefers fr-BE, then fr-FR', () => {
    const v = [
      { lang: 'en-US', name: 'x' },
      { lang: 'fr_FR', name: 'y' },
      { lang: 'fr-BE', name: 'z' },
    ];
    expect(pickVoice(v, 'fr')?.name).toBe('z');
    expect(pickVoice(v.slice(0, 2), 'fr')?.name).toBe('y');
    expect(pickVoice(v, 'nl')).toBeUndefined();
  });
});

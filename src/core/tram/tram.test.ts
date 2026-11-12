import { describe, expect, it } from 'vitest';
import type { SimEvent, TramControlState } from '../contracts.ts';
import { EventBus } from '../events.ts';
import { makeStraightTrack, makeTestTrack } from '../track/fixtures.ts';
import { createTrackPath } from '../track/path.ts';
import { defaultControls } from './controls.ts';
import { URBOS_LIEGE } from './spec.ts';
import { Tram } from './tram.ts';
import type { TramOptions } from './params.ts';
import type { TrackData } from '../../world/schema.ts';

const DT = 1 / 120;
const DRY = { adhesion: 1, wetness: 0 };
const KMH = 1 / 3.6;

interface Rig {
  tram: Tram;
  c: TramControlState;
  bus: EventBus;
  events: SimEvent[];
  t: number;
  env: { adhesion: number; wetness: number };
  run(seconds: number, each?: () => void): void;
  runUntil(pred: () => boolean, maxSeconds: number, each?: () => void): boolean;
}

function rig(data: TrackData, opts: { s?: number; powered?: boolean; env?: { adhesion: number; wetness: number } } & TramOptions = {}): Rig {
  const track = createTrackPath(data);
  const bus = new EventBus();
  const events: SimEvent[] = [];
  bus.onAny((e) => events.push(e));
  const tram = new Tram(URBOS_LIEGE, track, bus, opts);
  const c = defaultControls();
  tram.reset(opts.s ?? 100, opts.powered ?? true);
  c.pantographUp = opts.powered ?? true;
  c.reverser = 1;
  c.deadman = true;
  const r: Rig = {
    tram,
    c,
    bus,
    events,
    t: 0,
    env: opts.env ?? DRY,
    run(seconds, each) {
      const n = Math.round(seconds / DT);
      for (let i = 0; i < n; i++) {
        tram.step(DT, c, r.env);
        r.t += DT;
        each?.();
      }
    },
    runUntil(pred, maxSeconds, each) {
      const n = Math.round(maxSeconds / DT);
      for (let i = 0; i < n; i++) {
        if (pred()) return true;
        tram.step(DT, c, r.env);
        r.t += DT;
        each?.();
      }
      return pred();
    },
  };
  return r;
}

const flat = (len = 6000) => makeStraightTrack(len);

describe('longitudinal performance', () => {
  it('accelerates 0-50 km/h in a plausible time and distance, jerk-limited', () => {
    const r = rig(flat());
    const s0 = r.tram.state.s;
    r.c.master = 1;
    let prevA = 0;
    let maxJerk = 0;
    const ok = r.runUntil(() => r.tram.state.v >= 50 * KMH, 40, () => {
      maxJerk = Math.max(maxJerk, Math.abs(r.tram.state.a - prevA) / DT);
      prevA = r.tram.state.a;
    });
    expect(ok).toBe(true);
    expect(r.t).toBeGreaterThan(10);
    expect(r.t).toBeLessThan(18);
    const d = r.tram.state.s - s0;
    expect(d).toBeGreaterThan(70);
    expect(d).toBeLessThan(160);
    expect(maxJerk).toBeLessThan(1.6); // jerkLimit 1.2 m/s^3
    expect(r.tram.state.slip).toBe(0);
  });

  it('peak acceleration matches the spec (load weighed) and power limit shows beyond base speed', () => {
    const r = rig(flat());
    r.c.master = 1;
    r.run(4);
    expect(r.tram.state.a).toBeGreaterThan(1.1);
    expect(r.tram.state.a).toBeLessThan(1.25);
    r.run(14);
    expect(r.tram.state.a).toBeLessThan(0.8);
    expect(r.tram.state.motorLoad).toBeGreaterThan(0.95);
    // power at the wheels never exceeds spec.maxPower
    expect(r.tram.state.tractionForce * r.tram.state.v).toBeLessThanOrEqual(URBOS_LIEGE.maxPower * 1.001);
  });

  it('line voltage sags under load and is zero with the pantograph down', () => {
    const r = rig(flat());
    r.c.master = 1;
    r.run(10);
    expect(r.tram.state.lineVoltage).toBeLessThan(730);
    expect(r.tram.state.lineVoltage).toBeGreaterThan(550);
    const r2 = rig(flat(), { powered: false });
    r2.run(1);
    expect(r2.tram.state.lineVoltage).toBe(0);
  });

  it('never exceeds the maximum speed on the flat, and keeps near it on a descent', () => {
    const r = rig(flat(20000));
    r.c.master = 1;
    let vmax = 0;
    r.run(200, () => (vmax = Math.max(vmax, r.tram.state.v)));
    expect(vmax).toBeLessThanOrEqual(URBOS_LIEGE.maxSpeed + 1e-6);
    expect(vmax).toBeGreaterThan(URBOS_LIEGE.maxSpeed * 0.97);
    const d = rig(makeStraightTrack(20000, { grade: -0.05 }));
    d.c.master = 1;
    let vmaxD = 0;
    d.run(150, () => (vmaxD = Math.max(vmaxD, d.tram.state.v)));
    expect(vmaxD).toBeLessThan(URBOS_LIEGE.maxSpeed * 1.05);
  });

  it('service brake stops from 50 km/h in a plausible distance with blended ED + friction', () => {
    const r = rig(flat());
    r.tram.setSpeed(50 * KMH);
    r.c.master = -1;
    const s0 = r.tram.state.s;
    let sawRegen = false;
    let sawFric = false;
    let aWorst = 0;
    const ok = r.runUntil(() => r.tram.state.v === 0, 30, () => {
      if (r.tram.state.motorLoad < -0.5) sawRegen = true;
      if (r.tram.state.brakeForce > 5000) sawFric = true;
      if (r.tram.state.v > 0.05) aWorst = Math.min(aWorst, r.tram.state.a);
    });
    expect(ok).toBe(true);
    const d = r.tram.state.s - s0;
    expect(d).toBeGreaterThan(65);
    expect(d).toBeLessThan(100);
    expect(sawRegen).toBe(true);
    expect(sawFric).toBe(true);
    expect(aWorst).toBeGreaterThan(-1.5);
    r.run(0.1);
    expect(r.tram.state.holdingBrake).toBe(true);
    expect(r.tram.state.v).toBe(0);
  });

  it('ED brake fades at low speed and friction takes over (no regen without any power: empty battery, pantograph down)', () => {
    const r = rig(flat());
    r.tram.setSpeed(5 * KMH);
    r.c.master = -0.5;
    r.run(0.5);
    expect(r.tram.state.motorLoad).toBeLessThan(0);
    const q = rig(flat(), { powered: false, battery: 0 });
    q.c.pantographUp = false;
    q.tram.setSpeed(50 * KMH);
    q.c.master = -1;
    q.run(2);
    expect(q.tram.state.motorLoad).toBe(0);
    expect(q.tram.state.brakeForce).toBeGreaterThan(50_000);
    expect(q.tram.state.a).toBeLessThan(-1);
  });

  it('emergency brake stops shorter, engages the track brake and latches until standstill and release', () => {
    const svc = rig(flat());
    svc.tram.setSpeed(50 * KMH);
    svc.c.master = -1;
    const s0 = svc.tram.state.s;
    svc.runUntil(() => svc.tram.state.v === 0, 30);
    const dSvc = svc.tram.state.s - s0;

    const r = rig(flat());
    r.tram.setSpeed(50 * KMH);
    r.c.master = 1;
    r.c.emergency = true;
    const e0 = r.tram.state.s;
    r.run(0.05);
    expect(r.tram.state.emergencyApplied).toBe(true);
    expect(r.tram.state.trackBrakeApplied).toBe(true);
    expect(r.tram.state.tractionForce).toBeLessThanOrEqual(0);
    r.runUntil(() => r.tram.state.v === 0, 30);
    const dEm = r.tram.state.s - e0;
    expect(dEm).toBeGreaterThan(30);
    expect(dEm).toBeLessThan(50);
    expect(dEm).toBeLessThan(dSvc * 0.65);
    // still latched while the mushroom is down
    r.run(1);
    expect(r.tram.state.emergencyApplied).toBe(true);
    r.c.emergency = false;
    r.c.master = 0;
    r.run(0.1);
    expect(r.tram.state.emergencyApplied).toBe(false);
    expect(r.events.filter((e) => e.type === 'emergencyBrake').map((e) => (e as { on: boolean }).on)).toEqual([true, false]);
    // master must return to neutral before traction is accepted again (lockout); here it already was
    r.c.master = 1;
    r.run(2);
    expect(r.tram.state.v).toBeGreaterThan(1);
  });

  it('emergency latch: traction stays locked out while master is held at traction', () => {
    const r = rig(flat());
    r.tram.setSpeed(10 * KMH);
    r.c.emergency = true;
    r.c.master = 1;
    r.runUntil(() => r.tram.state.v === 0, 20);
    r.c.emergency = false;
    r.run(3);
    expect(r.tram.state.v).toBe(0); // master still at +1: locked out
    r.c.master = 0;
    r.run(0.1);
    r.c.master = 1;
    r.run(2);
    expect(r.tram.state.v).toBeGreaterThan(1);
  });

  it('manual track brake adds braking, cuts traction and raises events', () => {
    const base = rig(flat());
    base.tram.setSpeed(30 * KMH);
    base.c.master = -0.3;
    const s0 = base.tram.state.s;
    base.runUntil(() => base.tram.state.v === 0, 60);
    const dBase = base.tram.state.s - s0;
    const r = rig(flat());
    r.tram.setSpeed(30 * KMH);
    r.c.master = -0.3;
    r.c.trackBrake = true;
    r.run(0.1);
    expect(r.tram.state.trackBrakeApplied).toBe(true);
    const s1 = r.tram.state.s;
    r.runUntil(() => r.tram.state.v === 0, 60);
    expect(r.tram.state.s - s1).toBeLessThan(dBase * 0.7);
    r.c.master = 1;
    r.run(1);
    expect(r.tram.state.tractionForce).toBeLessThanOrEqual(0); // track brake interlock
    expect(r.events.some((e) => e.type === 'trackBrake' && e.on)).toBe(true);
  });
});

describe('adhesion', () => {
  const wet = { adhesion: 0.3, wetness: 0.8 };

  it('low adhesion makes the wheels slip under power and slows the start; sanding recovers part of it', () => {
    const measure = (env: { adhesion: number; wetness: number }, sand: boolean) => {
      const r = rig(flat(), { env });
      r.c.master = 1;
      r.c.sand = sand;
      let maxSlip = 0;
      r.run(12, () => (maxSlip = Math.max(maxSlip, r.tram.state.slip)));
      return { d: r.tram.state.s - 100, maxSlip, v: r.tram.state.v };
    };
    const dry = measure(DRY, false);
    const slippery = measure(wet, false);
    const sanded = measure(wet, true);
    expect(dry.maxSlip).toBe(0);
    expect(slippery.maxSlip).toBeGreaterThan(0.2);
    expect(slippery.d).toBeLessThan(dry.d * 0.8);
    expect(sanded.d).toBeGreaterThan(slippery.d * 1.1);
    expect(sanded.d).toBeLessThan(dry.d);
  });

  it('wheel-slip protection keeps traction at the adhesion limit instead of the demand', () => {
    const r = rig(flat(), { env: wet });
    r.c.master = 1;
    r.run(3);
    const W = r.tram.totalMass * 9.81;
    const muMax = (0.161 + 7.5 / 44) * 0.3;
    expect(r.tram.state.tractionForce).toBeLessThan(muMax * W * 0.75 * 1.01);
    expect(r.tram.state.slip).toBeGreaterThan(0);
  });

  it('low adhesion lengthens service stops (wheel slide) and sanding shortens them', () => {
    const stop = (env: { adhesion: number; wetness: number }, sand: boolean) => {
      const r = rig(flat(), { env });
      r.tram.setSpeed(50 * KMH);
      r.c.master = -1;
      r.c.sand = sand;
      const s0 = r.tram.state.s;
      let maxSlip = 0;
      r.runUntil(() => r.tram.state.v === 0, 60, () => (maxSlip = Math.max(maxSlip, r.tram.state.slip)));
      return { d: r.tram.state.s - s0, maxSlip };
    };
    const dry = stop(DRY, false);
    const slippery = stop(wet, false);
    const sanded = stop(wet, true);
    expect(dry.maxSlip).toBe(0);
    expect(slippery.maxSlip).toBeGreaterThan(0.2);
    expect(slippery.d).toBeGreaterThan(dry.d * 1.5);
    expect(sanded.d).toBeLessThan(slippery.d * 0.95);
    expect(sanded.d).toBeGreaterThan(dry.d);
  });

  it('emits sanding edge events', () => {
    const r = rig(flat());
    r.c.sand = true;
    r.run(0.1);
    r.c.sand = false;
    r.run(0.1);
    expect(r.events.filter((e) => e.type === 'sanding')).toEqual([
      { type: 'sanding', on: true },
      { type: 'sanding', on: false },
    ]);
  });
});

describe('interlocks', () => {
  it('no traction without pantograph when the battery is empty; the pantograph restores it', () => {
    const r = rig(flat(), { powered: false, battery: 0 });
    r.c.master = 1;
    r.run(5);
    expect(r.tram.state.v).toBe(0);
    r.c.pantographUp = true;
    r.run(2); // still rising (4 s)
    expect(r.tram.state.v).toBe(0);
    expect(r.tram.state.pantograph).toBeGreaterThan(0.3);
    expect(r.tram.state.pantograph).toBeLessThan(1);
    r.run(3);
    expect(r.tram.state.pantograph).toBe(1);
    r.c.master = 0;
    r.run(0.1);
    r.c.master = 1;
    r.run(2);
    expect(r.tram.state.v).toBeGreaterThan(1);
    expect(r.events.some((e) => e.type === 'pantograph' && e.up)).toBe(true);
  });

  it('pantograph lowers in about 3 s, traction is cut at once', () => {
    const r = rig(flat());
    r.c.master = 1;
    r.run(3);
    r.c.pantographUp = false;
    r.run(0.1);
    expect(r.tram.state.pantograph).toBeLessThan(1);
    r.run(3);
    expect(r.tram.state.pantograph).toBe(0);
    expect(r.tram.state.lineVoltage).toBe(0);
    expect(r.tram.state.powerSource).toBe('battery');
    expect(r.tram.state.tractionForce).toBeGreaterThan(0); // keeps pulling on battery

    const q = rig(flat());
    q.c.master = 1;
    q.run(3);
    q.tram.setBattery(0);
    q.c.pantographUp = false;
    q.run(0.2);
    expect(q.tram.state.powerSource).toBe('none');
    expect(q.tram.state.tractionForce).toBe(0); // no battery: traction is cut at once
  });

  it('no traction with reverser in neutral', () => {
    const r = rig(flat());
    r.c.reverser = 0;
    r.c.master = 1;
    r.run(3);
    expect(r.tram.state.v).toBe(0);
  });

  it('reverser direction cannot be flipped while moving, neutral cuts traction', () => {
    const r = rig(flat());
    r.c.master = 1;
    r.run(4);
    const v = r.tram.state.v;
    r.c.reverser = -1;
    r.run(1);
    expect(r.tram.state.v).toBeGreaterThan(v); // still pushing forward
    r.c.reverser = 0;
    r.run(0.2);
    expect(r.tram.state.tractionForce).toBe(0);
  });

  it('reverse drives toward decreasing s', () => {
    const r = rig(flat(), { s: 500 });
    r.c.reverser = -1;
    r.c.master = 0.5;
    r.run(5);
    expect(r.tram.state.v).toBeLessThan(-1);
    expect(r.tram.state.s).toBeLessThan(500);
  });

  it('no traction while any door is not locked', () => {
    const r = rig(flat());
    r.c.doorRelease = 'left';
    r.c.master = 1;
    r.run(2);
    expect(r.tram.state.doorsLocked).toBe(false);
    expect(r.tram.state.v).toBe(0);
    r.c.doorRelease = 'none';
    r.run(6);
    expect(r.tram.state.doorsLocked).toBe(true);
    r.run(2);
    expect(r.tram.state.v).toBeGreaterThan(1);
  });

  it('traction demand is accepted only once the master returns to neutral after a latch release is not needed on a clean start', () => {
    const r = rig(flat());
    r.c.master = 0.01; // inside the dead band
    r.run(2);
    expect(r.tram.state.v).toBe(0);
  });
});

describe('vigilance (dead-man)', () => {
  it('warns after the delay, then applies the penalty brake which is held until standstill and re-arm', () => {
    const r = rig(flat());
    r.tram.setSpeed(40 * KMH);
    r.c.master = 0;
    r.c.deadman = false;
    r.run(2.3);
    expect(r.tram.state.vigilance).toBe(0);
    r.run(0.4);
    expect(r.tram.state.vigilance).toBe(1);
    r.run(2.0);
    expect(r.tram.state.vigilance).toBe(1);
    r.run(0.6);
    expect(r.tram.state.vigilance).toBe(2);
    expect(r.tram.state.trackBrakeApplied).toBe(true);
    // pressing the pedal again does not release the penalty while moving
    r.c.deadman = true;
    r.run(0.5);
    expect(r.tram.state.vigilance).toBe(2);
    r.c.master = 1;
    r.runUntil(() => r.tram.state.v === 0, 20);
    expect(r.tram.state.v).toBe(0);
    r.run(0.1);
    expect(r.tram.state.vigilance).toBe(0);
    expect(r.events.filter((e) => e.type === 'vigilance').map((e) => (e as { level: number }).level)).toEqual([1, 2, 0]);
  });

  it('is cancelled by pressing the pedal during the warning', () => {
    const r = rig(flat());
    r.tram.setSpeed(30 * KMH);
    r.c.deadman = false;
    r.run(3);
    expect(r.tram.state.vigilance).toBe(1);
    r.c.deadman = true;
    r.run(0.1);
    expect(r.tram.state.vigilance).toBe(0);
    r.run(1);
    expect(r.tram.state.vigilance).toBe(0);
  });

  it('is not required at standstill', () => {
    const r = rig(flat());
    r.c.deadman = false;
    r.run(10);
    expect(r.tram.state.vigilance).toBe(0);
  });
});

describe('doors', () => {
  it('runs the full cycle with realistic timings', () => {
    const r = rig(flat());
    const t = r.tram.state;
    const at = (ph: string) => t.doorsLeft.phase === ph;
    r.c.doorRelease = 'left';
    r.run(0.05);
    expect(t.doorsLeft.phase).toBe('released');
    expect(t.doorsRight.phase).toBe('closed');
    expect(t.doorsLocked).toBe(false);
    let tOpening = 0;
    let tOpen = 0;
    r.runUntil(() => at('open'), 10, () => {
      if (tOpening === 0 && at('opening')) tOpening = r.t;
    });
    tOpen = r.t;
    expect(tOpening).toBeGreaterThan(0.9);
    expect(tOpening).toBeLessThan(1.3);
    expect(tOpen - tOpening).toBeGreaterThan(2.2);
    expect(tOpen - tOpening).toBeLessThan(2.7);
    expect(t.doorsLeft.open).toBe(1);

    r.c.doorRelease = 'none';
    const tRel = r.t;
    r.run(0.05);
    expect(t.doorsLeft.phase).toBe('warning');
    let tClosing = 0;
    r.runUntil(() => at('closing'), 10, () => undefined);
    tClosing = r.t;
    expect(tClosing - tRel).toBeGreaterThan(1.9);
    expect(tClosing - tRel).toBeLessThan(2.3);
    r.runUntil(() => at('closed'), 10);
    expect(r.t - tClosing).toBeGreaterThan(2.8);
    expect(r.t - tClosing).toBeLessThan(3.3);
    expect(t.doorsLeft.open).toBe(0);
    expect(t.doorsLocked).toBe(true);

    const kinds = r.events.filter((e) => e.type === 'doorChime').map((e) => (e as { kind: string }).kind);
    expect(kinds).toEqual(['release', 'open', 'closeWarning', 'closed']);
    const motions = r.events.filter((e) => e.type === 'doorMotion');
    expect(motions).toEqual([
      { type: 'doorMotion', side: 'left', opening: true },
      { type: 'doorMotion', side: 'left', opening: false },
    ]);
  });

  it('right side and both sides work independently; doorClose forces closing while release is held', () => {
    const r = rig(flat());
    r.c.doorRelease = 'both';
    r.run(4);
    expect(r.tram.state.doorsLeft.phase).toBe('open');
    expect(r.tram.state.doorsRight.phase).toBe('open');
    r.c.doorClose = true;
    r.run(0.05);
    r.c.doorClose = false;
    expect(r.tram.state.doorsLeft.phase).toBe('warning');
    r.run(6);
    expect(r.tram.state.doorsLeft.phase).toBe('closed');
    expect(r.tram.state.doorsRight.phase).toBe('closed');
    r.c.doorRelease = 'none';
    r.run(0.1);
    r.c.doorRelease = 'right';
    r.run(4);
    expect(r.tram.state.doorsRight.phase).toBe('open');
    expect(r.tram.state.doorsLeft.phase).toBe('closed');
  });

  it('only opens at standstill, and re-opens on a fresh release during closing', () => {
    const r = rig(flat());
    r.tram.setSpeed(5);
    r.c.doorRelease = 'both';
    r.run(2);
    expect(r.tram.state.doorsLeft.phase).toBe('closed');
    expect(r.tram.state.doorsRight.phase).toBe('closed');

    const q = rig(flat());
    q.c.doorRelease = 'left';
    q.run(4);
    q.c.doorRelease = 'none';
    q.runUntil(() => q.tram.state.doorsLeft.phase === 'closing', 5);
    q.run(1);
    q.c.doorRelease = 'left';
    q.run(0.05);
    expect(q.tram.state.doorsLeft.phase).toBe('opening');
  });
});

describe('gradients and holding brake', () => {
  it('does not roll back on a steep gradient (holding brake) and starts uphill without rolling back', () => {
    const r = rig(makeStraightTrack(2000, { grade: 0.08 }), { s: 100 });
    r.c.master = 0;
    let minV = 0;
    r.run(20, () => (minV = Math.min(minV, r.tram.state.v)));
    expect(r.tram.state.s).toBe(100);
    expect(minV).toBe(0);
    expect(r.tram.state.holdingBrake).toBe(true);
    // hill start
    r.c.master = 1;
    r.run(10, () => (minV = Math.min(minV, r.tram.state.v)));
    expect(minV).toBe(0);
    expect(r.tram.state.s).toBeGreaterThan(110);
    expect(r.tram.state.v).toBeGreaterThan(2);
  });

  it('holds after a stop on a gradient with traction cut, also downhill', () => {
    for (const grade of [0.06, -0.06]) {
      const r = rig(makeStraightTrack(2000, { grade }), { s: 500 });
      r.tram.setSpeed(6 * (grade > 0 ? 1 : 1));
      r.c.master = -1;
      r.runUntil(() => r.tram.state.v === 0, 30);
      r.c.master = 0;
      const s = r.tram.state.s;
      let minV = 0;
      let maxV = 0;
      r.run(30, () => {
        minV = Math.min(minV, r.tram.state.v);
        maxV = Math.max(maxV, r.tram.state.v);
      });
      expect(r.tram.state.s).toBeCloseTo(s, 9);
      expect(minV).toBe(0);
      expect(maxV).toBe(0);
    }
  });

  it('uphill the tram slows with gravity, and the gradient shows in acceleration', () => {
    const up = rig(makeStraightTrack(5000, { grade: 0.05 }));
    const level = rig(flat());
    for (const r of [up, level]) {
      r.c.master = 1;
      r.run(10);
    }
    expect(up.tram.state.v).toBeLessThan(level.tram.state.v - 2);
  });
});

describe('ride, events and fittings', () => {
  it('emits rail joints on ballast only, one per bogie, and turnout clatter at points_s', () => {
    const data = makeTestTrack();
    const r = rig(data, { s: 100 });
    r.tram.setSpeed(10);
    r.c.master = 0.15;
    // drive from nose 100 to beyond 700 (joint zone 0-250 ballast, then asphalt/concrete, points at 620)
    r.runUntil(() => r.tram.state.s > 700, 120);
    const joints = r.events.filter((e) => e.type === 'railJoint') as { bogie: number; speed: number }[];
    const clatter = r.events.filter((e) => e.type === 'pointsClatter') as { bogie: number; speed: number }[];
    expect(joints.length).toBeGreaterThan(20);
    expect(joints.length).toBeLessThan(60);
    expect(new Set(joints.map((j) => j.bogie)).size).toBe(4);
    expect(joints.every((j) => j.speed > 3)).toBe(true);
    expect(clatter.length).toBe(4);
    expect(new Set(clatter.map((j) => j.bogie)).size).toBe(4);
  });

  it('has no rail joints on welded street track', () => {
    const r = rig(makeStraightTrack(1000, { surface: 'asphalt' }), { s: 100 });
    r.tram.setSpeed(10);
    r.c.master = 0.1;
    r.run(30);
    expect(r.events.filter((e) => e.type === 'railJoint').length).toBe(0);
  });

  it('sway reacts to curvature (outward in curves) and squeals in tight curves only', () => {
    const r = rig(makeTestTrack(), { s: 250 });
    r.tram.setSpeed(5);
    r.c.master = 0.1;
    let maxSqueal = 0;
    let swayInCurve = 0;
    let maxSwayStraight = 0;
    r.runUntil(() => r.tram.state.s > 460, 120, () => {
      const s = r.tram.state;
      maxSqueal = Math.max(maxSqueal, s.squeal);
      // tram nose between 300+... all four bogies in the 25 m left curve: s-40.7 .. s-4.7 within 300..339 is impossible, so look at the lead bogie
      if (s.bogies[1] > 305 && s.bogies[1] < 335 && s.bogies[0] > 300) swayInCurve = Math.min(swayInCurve, s.sway);
      if (s.s < 295) maxSwayStraight = Math.max(maxSwayStraight, Math.abs(s.sway));
    });
    expect(maxSqueal).toBeGreaterThan(0.5);
    expect(swayInCurve).toBeLessThan(-0.0005); // left curve pushes body to the right (negative)
    expect(maxSwayStraight).toBeLessThan(0.02);
    const q = rig(makeStraightTrack(500));
    q.c.master = 0.5;
    q.run(10);
    expect(q.tram.state.squeal).toBe(0);
  });

  it('wet rail reduces squeal', () => {
    const peak = (wetness: number) => {
      const r = rig(makeTestTrack(), { s: 270, env: { adhesion: 1, wetness } });
      r.tram.setSpeed(4);
      r.c.master = 0.1;
      let m = 0;
      r.runUntil(() => r.tram.state.s > 345, 60, () => (m = Math.max(m, r.tram.state.squeal)));
      return m;
    };
    expect(peak(1)).toBeLessThan(peak(0));
  });

  it('bell, horn, indicator and wiper events', () => {
    const r = rig(flat());
    r.c.bell = true;
    r.c.horn = true;
    r.run(0.05);
    r.c.bell = false;
    r.c.horn = false;
    r.run(0.05);
    expect(r.events.filter((e) => e.type === 'bell' || e.type === 'horn')).toEqual([
      { type: 'bell', on: true },
      { type: 'horn', on: true },
      { type: 'bell', on: false },
      { type: 'horn', on: false },
    ]);
    r.events.length = 0;
    r.c.indicators = 1;
    r.run(3);
    const ticks = r.events.filter((e) => e.type === 'indicatorTick') as { on: boolean }[];
    expect(ticks.length).toBeGreaterThanOrEqual(8);
    expect(ticks.length).toBeLessThanOrEqual(10);
    expect(ticks[0].on).toBe(true);
    expect(ticks[1].on).toBe(false);
    r.c.indicators = 0;
    r.run(0.05);
    expect(r.tram.state.indicatorLit).toBe(false);
    r.events.length = 0;
    r.c.wiper = 1;
    r.run(5);
    const strokes = r.events.filter((e) => e.type === 'wiper') as { stroke: string }[];
    expect(strokes.slice(0, 4).map((s) => s.stroke)).toEqual(['out', 'back', 'out', 'back']);
    r.c.wiper = 0;
    r.run(3);
    expect(r.tram.aux.wiperPhase).toBe(0); // parked
  });
});

describe('articulation', () => {
  it('keeps adjacent module ends together and poses continuous through the 25 m curve and gradient changes', () => {
    const r = rig(makeTestTrack(), { s: 260 });
    r.tram.setSpeed(4);
    r.c.master = 0.1;
    const cruise = () => (r.c.master = r.tram.state.v < 4 ? 0.5 : 0);
    const spec = URBOS_LIEGE;
    const st = r.tram.state;
    let worstGap = 0;
    let worstStep = 0;
    let worstYaw = 0;
    let prevPos = [...st.modules.map((m) => [...m.pos])];
    let prevYaw = st.modules.map((m) => m.yaw);
    let maxYawDiffAcrossVehicle = 0;
    r.runUntil(() => st.s > 760, 400, () => {
      cruise();
      for (let j = 0; j < spec.moduleLengths.length - 1; j++) {
        const a = st.modules[j];
        const b = st.modules[j + 1];
        // rear end of module j, front end of module j+1 along their own axes
        const ax = a.pos[0] + Math.sin(a.yaw) * Math.cos(a.pitch) * (spec.moduleLengths[j] / 2);
        const ay = a.pos[1] - Math.sin(a.pitch) * (spec.moduleLengths[j] / 2);
        const az = a.pos[2] + Math.cos(a.yaw) * Math.cos(a.pitch) * (spec.moduleLengths[j] / 2);
        const bx = b.pos[0] - Math.sin(b.yaw) * Math.cos(b.pitch) * (spec.moduleLengths[j + 1] / 2);
        const by = b.pos[1] + Math.sin(b.pitch) * (spec.moduleLengths[j + 1] / 2);
        const bz = b.pos[2] - Math.cos(b.yaw) * Math.cos(b.pitch) * (spec.moduleLengths[j + 1] / 2);
        worstGap = Math.max(worstGap, Math.hypot(ax - bx, ay - by, az - bz));
      }
      for (let j = 0; j < st.modules.length; j++) {
        const m = st.modules[j];
        worstStep = Math.max(worstStep, Math.hypot(m.pos[0] - prevPos[j][0], m.pos[1] - prevPos[j][1], m.pos[2] - prevPos[j][2]));
        let dy = m.yaw - prevYaw[j];
        dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        worstYaw = Math.max(worstYaw, Math.abs(dy));
        prevPos[j] = [...m.pos];
        prevYaw[j] = m.yaw;
        expect(Number.isFinite(m.pos[0] + m.pos[1] + m.pos[2] + m.yaw + m.pitch)).toBe(true);
      }
      let lo = Infinity;
      let hi = -Infinity;
      for (const m of st.modules) {
        lo = Math.min(lo, m.yaw);
        hi = Math.max(hi, m.yaw);
      }
      maxYawDiffAcrossVehicle = Math.max(maxYawDiffAcrossVehicle, hi - lo);
    });
    expect(st.s).toBeGreaterThan(760);
    expect(worstGap).toBeLessThan(0.06);
    expect(worstStep).toBeLessThan((4.5 * DT) * 1.5 + 0.002);
    expect(worstYaw).toBeLessThan(0.01);
    // the vehicle really bends in the curve (cab and tail point in different directions)
    expect(maxYawDiffAcrossVehicle).toBeGreaterThan(0.5);
  });

  it('keeps joint spacing (centre-to-centre ~ half-length sum) and puts bogie modules on their bogies', () => {
    const r = rig(makeTestTrack(), { s: 380 });
    const st = r.tram.state;
    const spec = URBOS_LIEGE;
    // straight section: exact distances
    r.run(0.1);
    for (let j = 0; j < spec.moduleLengths.length - 1; j++) {
      const d = Math.hypot(...[0, 1, 2].map((k) => st.modules[j].pos[k] - st.modules[j + 1].pos[k]));
      const want = (spec.moduleLengths[j] + spec.moduleLengths[j + 1]) / 2;
      expect(Math.abs(d - want)).toBeLessThan(0.05);
    }
    expect(st.bogies.length).toBe(4);
    for (let i = 0; i < 4; i++) expect(st.bogies[i]).toBeCloseTo(st.s - spec.bogieOffsets[i], 9);
    // B1 module (index 2) is centred on bogie 1 (offset 16.9 = module centre)
    const track = createTrackPath(makeTestTrack());
    const p = track.sample(st.bogies[1]).pos;
    expect(Math.hypot(st.modules[2].pos[0] - p[0], st.modules[2].pos[2] - p[2])).toBeLessThan(0.01);
    expect(st.modules[2].pos[1] - p[1]).toBeCloseTo(spec.floorHeight, 6);
  });

  it('pitches with the gradient', () => {
    const r = rig(makeTestTrack(), { s: 720 }); // all bogies on the +2.5 % section (s 580-760)
    r.run(0.1);
    for (const m of r.tram.state.modules) expect(m.pitch).toBeCloseTo(Math.atan(0.025), 2);
  });

  it('module yaw points along the track (north at the start = 0)', () => {
    const r = rig(makeTestTrack(), { s: 200 });
    r.run(0.05);
    for (const m of r.tram.state.modules) expect(Math.abs(m.yaw)).toBeLessThan(1e-3);
  });
});

describe('track ends', () => {
  it('stops at the end of the track and at the start when reversing, with no NaN', () => {
    const data = makeStraightTrack(300);
    const r = rig(data, { s: 250 });
    r.tram.setSpeed(15);
    r.c.master = 0.3;
    r.run(10);
    expect(r.tram.state.s).toBe(300);
    expect(r.tram.state.v).toBe(0);
    expect(r.events.filter((e) => e.type === 'collision').length).toBe(1);
    expect(JSON.stringify(r.tram.state)).not.toMatch(/null|NaN/);
    // reverse back to the start
    r.c.master = 0;
    r.run(0.1);
    r.c.reverser = -1;
    r.c.master = 1;
    r.run(60);
    expect(r.tram.state.s).toBeCloseTo(Math.max(...URBOS_LIEGE.bogieOffsets), 6);
    expect(JSON.stringify(r.tram.state)).not.toMatch(/null|NaN/);
  });

  it('survives tracks shorter than the vehicle', () => {
    const r = rig(makeStraightTrack(20), { s: 5 });
    r.c.master = 1;
    r.run(5);
    expect(JSON.stringify(r.tram.state)).not.toMatch(/null|NaN/);
  });
});

describe('determinism and robustness', () => {
  const script = (r: Rig) => {
    r.c.master = 1;
    r.run(6);
    r.c.master = -0.4;
    r.c.bell = true;
    r.run(3);
    r.c.master = 0.6;
    r.c.doorRelease = 'right';
    r.run(5);
    r.c.master = -1;
    r.run(8);
  };
  it('same inputs give identical state and events', () => {
    const a = rig(makeTestTrack(), { s: 60, seed: 7 });
    const b = rig(makeTestTrack(), { s: 60, seed: 7 });
    script(a);
    script(b);
    expect(JSON.stringify(a.tram.state)).toBe(JSON.stringify(b.tram.state));
    expect(JSON.stringify(a.events)).toBe(JSON.stringify(b.events));
    const c = rig(makeTestTrack(), { s: 60, seed: 8 });
    script(c);
    expect(JSON.stringify(c.tram.state.sway)).not.toBe(JSON.stringify(a.tram.state.sway));
  });

  it('result does not depend much on step size (60 vs 120 Hz)', () => {
    const run = (dt: number) => {
      const r = rig(flat());
      r.c.master = 1;
      for (let i = 0; i < Math.round(15 / dt); i++) r.tram.step(dt, r.c, DRY);
      return r.tram.state;
    };
    const a = run(1 / 120);
    const b = run(1 / 60);
    expect(Math.abs(a.s - b.s)).toBeLessThan(0.5);
    expect(Math.abs(a.v - b.v)).toBeLessThan(0.1);
  });

  it('heavier loads accelerate slower but brake at the same rate (load weighing)', () => {
    const light = rig(flat(), { passengers: 0 });
    const full = rig(flat(), { passengers: 310 });
    for (const r of [light, full]) {
      r.c.master = 1;
      r.run(10);
    }
    expect(full.tram.state.v).toBeLessThan(light.tram.state.v);
    expect(full.tram.totalMass).toBeGreaterThan(light.tram.totalMass);
    const stop = (r: Rig) => {
      r.tram.setSpeed(50 * KMH);
      r.c.master = -1;
      const s0 = r.tram.state.s;
      r.runUntil(() => r.tram.state.v === 0, 60);
      return r.tram.state.s - s0;
    };
    const dl = stop(rig(flat(), { passengers: 0 }));
    const df = stop(rig(flat(), { passengers: 310 }));
    expect(Math.abs(dl - df)).toBeLessThan(6);
  });

  it('reset puts the tram back in a clean state', () => {
    const r = rig(flat());
    r.c.master = 1;
    r.run(5);
    r.tram.reset(300);
    const s = r.tram.state;
    expect(s.s).toBe(300);
    expect(s.v).toBe(0);
    expect(s.pantograph).toBe(0);
    expect(s.doorsLocked).toBe(true);
    expect(s.odometer).toBe(0);
  });
});

describe('battery and catenary', () => {
  const KWH = 3.6e6;
  const wired = (s0: number, s1: number, len = 4000) => makeStraightTrack(len, { catenary: [{ s0, s1 }] });
  const toKmh = (r: Rig, kmh: number, max = 90) => r.runUntil(() => r.tram.state.v >= kmh * KMH, max);

  it('pantograph raised under wire: line power, voltage, and the battery recharges (tapering when full)', () => {
    const r = rig(flat(), { battery: 0.5 });
    expect(r.tram.state.powerSource).toBe('line');
    const b0 = r.tram.state.battery;
    r.run(30);
    // 150 kW x 0.95 x 30 s = 1.19 kWh of 45 kWh = 2.6 % (a bit less: the tram also holds still, tapering is off below 80 %)
    const gain = r.tram.state.battery - b0;
    expect(gain).toBeGreaterThan(0.024);
    expect(gain).toBeLessThan(0.028);
    expect(r.tram.state.lineVoltage).toBeGreaterThan(700);
    expect(r.events.some((e) => e.type === 'powerSource')).toBe(false); // starts on the line, no change
    const full = rig(flat(), { battery: 1 });
    full.run(20);
    expect(full.tram.state.battery).toBe(1);
  });

  it('battery only: pantograph down draws traction and auxiliaries from the battery, line voltage reads 0', () => {
    const r = rig(flat(), { powered: false, battery: 0.8 });
    expect(r.tram.state.powerSource).toBe('battery');
    r.c.master = 1;
    r.run(10);
    expect(r.tram.state.v).toBeGreaterThan(3);
    expect(r.tram.state.lineVoltage).toBe(0);
    expect(r.tram.state.battery).toBeLessThan(0.8);
    // standing still, only the auxiliaries (30 kW) draw
    const q = rig(flat(), { powered: false, battery: 0.8 });
    q.run(60);
    const used = (0.8 - q.tram.state.battery) * 45 * KWH;
    expect(used).toBeCloseTo(30_000 * 60, -4);
  });

  it('battery-only acceleration is slower above the power knee and limited to batteryPower', () => {
    const line = rig(flat());
    const bat = rig(flat(), { powered: false });
    line.c.master = 1;
    bat.c.master = 1;
    let pMaxBat = 0;
    let pMaxLine = 0;
    const tLine = line.runUntil(() => line.tram.state.v >= 65 * KMH, 120, () => (pMaxLine = Math.max(pMaxLine, line.tram.state.tractionForce * line.tram.state.v)));
    const tBat = bat.runUntil(() => bat.tram.state.v >= 65 * KMH, 120, () => (pMaxBat = Math.max(pMaxBat, bat.tram.state.tractionForce * bat.tram.state.v)));
    expect(tLine && tBat).toBe(true);
    expect(bat.t).toBeGreaterThan(line.t + 2);
    expect(pMaxBat).toBeLessThanOrEqual(URBOS_LIEGE.batteryPower * 1.01);
    expect(pMaxBat).toBeGreaterThan(URBOS_LIEGE.batteryPower * 0.9);
    expect(pMaxLine).toBeGreaterThan(URBOS_LIEGE.batteryPower * 1.2);
    // the initial (adhesion / tractive effort limited) acceleration is the same
    const a = rig(flat());
    const b = rig(flat(), { powered: false });
    a.c.master = b.c.master = 1;
    a.run(3);
    b.run(3);
    expect(Math.abs(a.tram.state.v - b.tram.state.v)).toBeLessThan(0.05);
  });

  it('state of charge falls under traction and recovers through regenerative braking', () => {
    const r = rig(flat(), { powered: false, battery: 0.8 });
    r.c.master = 1;
    toKmh(r, 50);
    r.c.master = 0;
    const socFast = r.tram.state.battery;
    expect(socFast).toBeLessThan(0.8 - 0.002);
    // brake to a stop: regen charges the battery (more than the auxiliaries draw)
    r.c.master = -0.6;
    let regen = 0;
    r.runUntil(() => r.tram.state.v < 0.5, 60, () => (regen = Math.min(regen, r.tram.state.motorLoad)));
    expect(regen).toBeLessThan(-0.2);
    expect(r.tram.state.battery).toBeGreaterThan(socFast + 0.0005);
    // net energy of the whole accelerate/brake cycle stays positive
    expect(r.tram.state.battery).toBeLessThan(0.8);
  });

  it('energy use per km on battery is in a plausible range (stop-start service)', () => {
    const r = rig(flat(), { powered: false, battery: 0.8, passengers: 90 });
    const s0 = r.tram.state.s;
    // 3 x (accelerate to ~40 km/h, coast, brake to stop, dwell 20 s)
    for (let i = 0; i < 3; i++) {
      r.c.master = 1;
      toKmh(r, 40);
      r.c.master = 0;
      r.run(15);
      r.c.master = -0.7;
      r.runUntil(() => r.tram.state.v < 0.05, 60);
      r.c.master = 0;
      r.run(20);
    }
    const km = (r.tram.state.s - s0) / 1000;
    const kwhPerKm = ((0.8 - r.tram.state.battery) * 45) / km;
    expect(kwhPerKm).toBeGreaterThan(1);
    expect(kwhPerKm).toBeLessThan(6);
  });

  it('wire end: a raised pantograph loses the line, the tram carries on on battery and the arm is flagged', () => {
    const r = rig(wired(0, 600), { s: 400 });
    r.c.master = 0.6;
    expect(r.tram.state.powerSource).toBe('line');
    expect(r.tram.pantographOffWire).toBe(false);
    const ok = r.runUntil(() => r.tram.state.powerSource !== 'line', 60);
    expect(ok).toBe(true);
    // the pantograph (11 m behind the nose) is at the end of the wire
    expect(r.tram.pantographS).toBeGreaterThan(599);
    expect(r.tram.pantographS).toBeLessThan(601);
    expect(r.tram.state.powerSource).toBe('battery');
    expect(r.tram.state.lineVoltage).toBe(0);
    expect(r.tram.pantographOffWire).toBe(true);
    expect(r.tram.state.pantograph).toBe(1);
    expect(r.events.filter((e) => e.type === 'powerSource')).toEqual([{ type: 'powerSource', source: 'battery' }]);
    const v = r.tram.state.v;
    r.run(5);
    expect(r.tram.state.v).toBeGreaterThan(v); // traction not interrupted
    // lowering clears the flag
    r.c.pantographUp = false;
    r.run(1);
    expect(r.tram.pantographOffWire).toBe(false);
  });

  it('raising the pantograph where there is no wire makes no contact, then connects when the wire starts', () => {
    const r = rig(wired(500, 4000), { s: 100, powered: false });
    r.c.pantographUp = true;
    r.run(6);
    expect(r.tram.state.pantograph).toBe(1); // over-extended to its stop
    expect(r.tram.state.powerSource).toBe('battery');
    expect(r.tram.state.lineVoltage).toBe(0);
    expect(r.tram.pantographOffWire).toBe(true);
    r.c.master = 0.7;
    const ok = r.runUntil(() => r.tram.state.powerSource === 'line', 90);
    expect(ok).toBe(true);
    expect(r.tram.pantographS).toBeGreaterThan(499);
    expect(r.tram.pantographS).toBeLessThan(502);
    expect(r.tram.pantographOffWire).toBe(false);
    expect(r.tram.state.lineVoltage).toBeGreaterThan(600);
    expect(r.events.filter((e) => e.type === 'powerSource').map((e) => (e.type === 'powerSource' ? e.source : ''))).toEqual(['line']);
  });

  it('raising in time before the wire starts gives line power right at the wire', () => {
    const r = rig(wired(800, 4000), { s: 100, powered: false });
    r.c.master = 0.5;
    r.runUntil(() => r.tram.pantographS >= 800 - 4.5 * (r.tram.state.v + 0.01), 120);
    r.c.pantographUp = true;
    expect(r.tram.pantographOffWire).toBe(false);
    r.runUntil(() => r.tram.state.powerSource === 'line', 20);
    expect(r.tram.pantographS).toBeGreaterThanOrEqual(799);
    expect(r.tram.pantographS).toBeLessThan(815);
  });

  it('empty battery: no traction until power returns; running flat while moving stops the traction', () => {
    const r = rig(flat(), { powered: false, battery: 0.01 });
    r.c.master = 1;
    const ok = r.runUntil(() => r.tram.state.powerSource === 'none', 60);
    expect(ok).toBe(true);
    expect(r.tram.state.battery).toBe(0);
    r.run(0.5);
    expect(r.tram.state.tractionForce).toBe(0);
    expect(r.events.some((e) => e.type === 'powerSource' && e.source === 'none')).toBe(true);
    // it coasts, braking is by friction only
    const v = r.tram.state.v;
    r.c.master = -0.5;
    r.run(1);
    expect(r.tram.state.motorLoad).toBe(0);
    expect(r.tram.state.brakeForce).toBeGreaterThan(2000);
    expect(r.tram.state.v).toBeLessThan(v);
    // pantograph up under wire brings it back
    r.c.pantographUp = true;
    r.c.master = 0;
    r.run(5);
    expect(r.tram.state.powerSource).toBe('line');
    r.c.master = 1;
    r.run(3);
    expect(r.tram.state.tractionForce).toBeGreaterThan(10_000);
  });

  it('low state of charge derates the battery power', () => {
    const full = rig(flat(), { powered: false, battery: 0.8 });
    const low = rig(flat(), { powered: false, battery: 0.02 });
    full.c.master = low.c.master = 1;
    full.tram.setSpeed(15);
    low.tram.setSpeed(15);
    full.run(1);
    low.run(1);
    expect(low.tram.state.tractionForce * low.tram.state.v).toBeLessThan(0.7 * full.tram.state.tractionForce * full.tram.state.v);
  });

  it('reset: powered on a catenary-free spot gives a raised arm without line power', () => {
    const r = rig(wired(2000, 4000), { s: 100, powered: false });
    r.tram.reset(100, true);
    expect(r.tram.state.pantograph).toBe(1);
    expect(r.tram.state.powerSource).toBe('battery');
    expect(r.tram.pantographOffWire).toBe(true);
    r.tram.reset(2500, true);
    expect(r.tram.state.powerSource).toBe('line');
    expect(r.tram.state.lineVoltage).toBe(750);
    expect(r.tram.pantographOffWire).toBe(false);
  });
});

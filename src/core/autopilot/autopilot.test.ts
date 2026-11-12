import { describe, expect, it } from 'vitest';
import type { EnvState, SimEvent } from '../contracts.ts';
import { EventBus } from '../events.ts';
import type { StopPoint } from '../line/stops.ts';
import { makeStraightTrack } from '../track/fixtures.ts';
import { createTrackPath } from '../track/path.ts';
import { URBOS_LIEGE } from '../tram/spec.ts';
import { Tram } from '../tram/tram.ts';
import type { TrackData } from '../../world/schema.ts';
import { TramDriver } from './driver.ts';
import type { DriverEnv } from './driver.ts';

const DT = 1 / 120;
const DRY: DriverEnv = { adhesion: 1, wetness: 0, rain: 0, snow: 0, fog: 0, sunElevation: 0.8 };
const WET: DriverEnv = { adhesion: 0.3, wetness: 0.8, rain: 0.6, snow: 0, fog: 0, sunElevation: 0.8 };

function stopsAt(positions: number[], sides: ('left' | 'right')[] = []): StopPoint[] {
  return positions.map((s, i) => ({ id: `s${i}`, name: `Stop ${i}`, s, side: sides[i] ?? 'right', terminal: i === positions.length - 1 }));
}

function rig(data: TrackData, stops: StopPoint[], o: { env?: DriverEnv; s?: number; powered?: boolean; passengers?: number; minDwell?: number } = {}) {
  const track = createTrackPath(data);
  const bus = new EventBus();
  const events: SimEvent[] = [];
  bus.onAny((e) => events.push(e));
  const tram = new Tram(URBOS_LIEGE, track, bus, { passengers: o.passengers ?? 90 });
  tram.reset(o.s ?? 60, o.powered ?? false);
  const driver = new TramDriver(tram, { stops, minDwell: o.minDwell });
  const env = o.env ?? DRY;
  const r = {
    tram,
    driver,
    events,
    t: 0,
    env,
    maxSpeedOver: -Infinity,
    step() {
      const c = driver.update(DT, r.env);
      tram.step(DT, c, r.env);
      r.t += DT;
      r.maxSpeedOver = Math.max(r.maxSpeedOver, tram.state.v - track.speedLimitAt(tram.state.s));
    },
    runUntil(pred: () => boolean, max: number): boolean {
      const n = Math.round(max / DT);
      for (let i = 0; i < n; i++) {
        if (pred()) return true;
        r.step();
      }
      return pred();
    },
    count(type: SimEvent['type']) {
      return events.filter((e) => e.type === type).length;
    },
  };
  return r;
}

/** Runs through all stops and returns the stopping error at each (nose minus mark) taken when the doors are released. */
function runStops(r: ReturnType<typeof rig>, stops: StopPoint[], maxTime: number): number[] {
  const errors: number[] = [];
  let lastIdx = -1;
  const n = Math.round(maxTime / DT);
  for (let i = 0; i < n; i++) {
    r.step();
    if (r.driver.phase === 'dwell' && r.driver.stopIdx !== lastIdx) {
      lastIdx = r.driver.stopIdx;
      errors.push(r.tram.state.s - stops[lastIdx].s);
    }
    if (r.driver.phase === 'terminated') break;
  }
  return errors;
}

describe('start-up and cruising', () => {
  it('cold start: pantograph, reverser, dead-man, then drives to the limit without any penalty', () => {
    const r = rig(makeStraightTrack(4000, { kmh: 50 }), [], { powered: false });
    expect(r.tram.state.pantograph).toBe(0);
    r.runUntil(() => r.tram.state.pantograph >= 0.98, 8);
    expect(r.tram.state.lineVoltage).toBeGreaterThan(500);
    expect(r.driver.controls.reverser).toBe(1);
    expect(r.driver.controls.deadman).toBe(true);
    r.runUntil(() => r.tram.state.v > 12, 40);
    r.runUntil(() => false, 20);
    expect(r.tram.state.v).toBeGreaterThan(12.5);
    expect(r.tram.state.v).toBeLessThanOrEqual(50 / 3.6);
    expect(r.maxSpeedOver).toBeLessThan(0);
    expect(r.tram.state.vigilance).toBe(0);
    expect(r.count('emergencyBrake')).toBe(0);
  });

  it('accelerates within the comfort limits (acceleration and jerk)', () => {
    const r = rig(makeStraightTrack(4000, { kmh: 70 }), [], { powered: true });
    let maxA = 0;
    let maxJ = 0;
    r.runUntil(() => false, 3);
    r.runUntil(() => r.tram.state.v > 18, 60, );
    for (let i = 0; i < 120 * 30; i++) {
      r.step();
      maxA = Math.max(maxA, Math.abs(r.tram.state.a));
      maxJ = Math.max(maxJ, Math.abs(r.tram.state.jerk));
    }
    expect(maxA).toBeLessThan(1.3);
    expect(maxJ).toBeLessThan(2.0);
  });
});

describe('station stops', () => {
  const marks = [400, 950, 1500, 2300];
  const stops = stopsAt(marks, ['right', 'left', 'right', 'left']);

  it('stops within 0.5 m of every mark on dry rail, never above the limit, no vigilance or emergency', () => {
    const r = rig(makeStraightTrack(3000, { kmh: 50 }), stops, { s: 60, minDwell: 8 });
    const errors = runStops(r, stops, 900);
    expect(errors.length).toBe(marks.length);
    for (const e of errors) expect(Math.abs(e)).toBeLessThan(0.5);
    expect(r.maxSpeedOver).toBeLessThan(0);
    expect(r.count('emergencyBrake')).toBe(0);
    expect(r.count('vigilance')).toBe(0);
    expect(r.driver.phase).toBe('terminated');
  });

  it('stops within 0.5 m on slippery rail (rain, leaves) with sanding and earlier braking', () => {
    const r = rig(makeStraightTrack(3000, { kmh: 50 }), stops, { env: WET, minDwell: 8 });
    const errors = runStops(r, stops, 1200);
    expect(errors.length).toBe(marks.length);
    for (const e of errors) expect(Math.abs(e)).toBeLessThan(0.5);
    expect(r.maxSpeedOver).toBeLessThan(0);
    expect(r.count('emergencyBrake')).toBe(0);
    expect(r.count('vigilance')).toBe(0);
    expect(r.count('sanding')).toBeGreaterThan(0);
    // braking is gentler than on dry rail: the driver planned for the poor adhesion
    expect(r.tram.state.odometer).toBeGreaterThan(2000);
  });

  it('wet-rail braking starts earlier than dry-rail braking', () => {
    const brakeStart = (env: DriverEnv) => {
      const r = rig(makeStraightTrack(3000, { kmh: 50 }), stopsAt([1500]), { env, s: 60 });
      let start = Infinity;
      for (let i = 0; i < 120 * 200 && start === Infinity; i++) {
        r.step();
        if (r.tram.state.s > 400 && r.driver.controls.master < -0.1) start = r.tram.state.s;
      }
      return start;
    };
    expect(brakeStart(WET)).toBeLessThan(brakeStart(DRY) - 20);
  });

  it('stops accurately on gradients and with a crush load', () => {
    for (const grade of [-0.03, 0.03]) {
      const st = stopsAt([800]);
      const r = rig(makeStraightTrack(1500, { kmh: 50, grade }), st, { passengers: 300, minDwell: 5 });
      const errors = runStops(r, st, 300);
      expect(errors.length).toBe(1);
      expect(Math.abs(errors[0])).toBeLessThan(0.5);
      expect(r.count('emergencyBrake')).toBe(0);
    }
  });

  it('releases only the platform-side doors and dwells with them open', () => {
    const st = stopsAt([500, 1100], ['left', 'right']);
    const r = rig(makeStraightTrack(2000, { kmh: 50 }), st, { minDwell: 10 });
    let leftOpened = false;
    let rightOpened = false;
    let atFirstStop = false;
    for (let i = 0; i < 120 * 400 && r.driver.stopIdx < 1; i++) {
      r.step();
      if (r.driver.stopIdx === 0 && r.driver.phase === 'dwell') {
        atFirstStop = true;
        if (r.tram.state.doorsLeft.phase !== 'closed') leftOpened = true;
        if (r.tram.state.doorsRight.phase !== 'closed') rightOpened = true;
      }
    }
    expect(atFirstStop).toBe(true);
    expect(leftOpened).toBe(true);
    expect(rightOpened).toBe(false);
    // doors were fully open for at least the dwell time, and closed again before it moved
    expect(r.tram.state.doorsLocked).toBe(true);
  });

  it('holds the doors open while the line service says passengers are still exchanging', () => {
    const st = stopsAt([500, 1100]);
    const r = rig(makeStraightTrack(2000, { kmh: 50 }), st, { minDwell: 5 });
    r.driver.mayDepart = false;
    r.runUntil(() => r.driver.phase === 'dwell' && r.tram.state.doorsRight.phase === 'open', 120);
    r.runUntil(() => false, 40);
    expect(r.tram.state.doorsRight.phase).toBe('open');
    r.driver.mayDepart = true;
    expect(r.runUntil(() => r.driver.stopIdx === 1 && r.driver.phase === 'running', 40)).toBe(true);
  });

  it('rings the bell when leaving a stop', () => {
    const st = stopsAt([500, 1100]);
    const r = rig(makeStraightTrack(2000, { kmh: 50 }), st, { minDwell: 5 });
    r.runUntil(() => r.driver.stopIdx === 1, 200);
    r.runUntil(() => false, 6);
    const bells = r.events.filter((e) => e.type === 'bell');
    expect(bells.length).toBeGreaterThanOrEqual(2);
    expect(bells[0]).toEqual({ type: 'bell', on: true });
  });
});

describe('look-ahead braking for speed limits', () => {
  it('slows for a lower limit ahead in time, comfortably, never exceeding it', () => {
    const data = makeStraightTrack(2000, { kmh: 70 });
    data.speedLimits = [
      { s0: 0, s1: 900, kmh: 70 },
      { s0: 900, s1: 1100, kmh: 20 },
      { s0: 1100, s1: 2000, kmh: 70 },
    ];
    const r = rig(data, [], { powered: true, s: 60 });
    let maxDecel = 0;
    for (let i = 0; i < 120 * 150; i++) {
      r.step();
      maxDecel = Math.max(maxDecel, -r.tram.state.a);
    }
    expect(r.maxSpeedOver).toBeLessThan(0);
    expect(maxDecel).toBeLessThan(1.3);
    expect(r.count('emergencyBrake')).toBe(0);
  });
});

describe('obstacles and signals', () => {
  it('stops short of a stationary obstacle without the emergency brake, then resumes when it clears', () => {
    const r = rig(makeStraightTrack(3000, { kmh: 50 }), [], { powered: true, s: 60 });
    const obstacleS = 1200;
    let blocked = true;
    let minGap = Infinity;
    for (let i = 0; i < 120 * 160; i++) {
      if (blocked) r.driver.obstacleAhead(obstacleS - r.tram.state.s, 0);
      r.step();
      if (blocked) minGap = Math.min(minGap, obstacleS - r.tram.state.s);
    }
    expect(r.tram.state.v).toBeLessThan(0.05);
    expect(minGap).toBeGreaterThan(6);
    expect(minGap).toBeLessThan(15);
    expect(r.count('emergencyBrake')).toBe(0);
    blocked = false;
    r.runUntil(() => r.tram.state.v > 5, 30);
    expect(r.tram.state.v).toBeGreaterThan(5);
  });

  it('follows a slower leader at a safe gap', () => {
    const r = rig(makeStraightTrack(4000, { kmh: 70 }), [], { powered: true, s: 60 });
    let leaderS = 300;
    const leaderV = 6;
    let minGap = Infinity;
    for (let i = 0; i < 120 * 120; i++) {
      leaderS += leaderV * DT;
      r.driver.obstacleAhead(leaderS - r.tram.state.s, leaderV);
      r.step();
      minGap = Math.min(minGap, leaderS - r.tram.state.s);
    }
    expect(minGap).toBeGreaterThan(6);
    expect(r.tram.state.v).toBeGreaterThan(4.5);
    expect(r.tram.state.v).toBeLessThan(7);
    expect(r.count('emergencyBrake')).toBe(0);
  });

  it('uses the emergency brake for an obstacle that appears too close for the service brake, and still stops short', () => {
    const r = rig(makeStraightTrack(3000, { kmh: 50 }), [], { powered: true, s: 60 });
    r.runUntil(() => r.tram.state.v > 12.5, 60);
    r.runUntil(() => false, 5);
    const obstacleS = r.tram.state.s + 60;
    for (let i = 0; i < 120 * 30; i++) {
      r.driver.obstacleAhead(obstacleS - r.tram.state.s, 0);
      r.step();
    }
    expect(r.count('emergencyBrake')).toBeGreaterThan(0);
    expect(r.tram.state.v).toBeLessThan(0.05);
    expect(obstacleS - r.tram.state.s).toBeGreaterThan(0);
  });

  it('stops before a tram signal at stop, and goes when it shows proceed', () => {
    const r = rig(makeStraightTrack(3000, { kmh: 50 }), [], { powered: true, s: 60 });
    const line = 1000;
    let aspect: 'stop' | 'proceed' = 'stop';
    for (let i = 0; i < 120 * 140; i++) {
      r.driver.signalAhead(line - r.tram.state.s, aspect);
      r.step();
    }
    expect(r.tram.state.v).toBeLessThan(0.05);
    const gap = line - r.tram.state.s;
    expect(gap).toBeGreaterThan(0.5);
    expect(gap).toBeLessThan(4);
    aspect = 'proceed';
    for (let i = 0; i < 120 * 15; i++) {
      r.driver.signalAhead(line - r.tram.state.s, aspect);
      r.step();
    }
    expect(r.tram.state.s).toBeGreaterThan(line);
  });

  it('does not slow for a signal showing proceed', () => {
    const r = rig(makeStraightTrack(3000, { kmh: 50 }), [], { powered: true, s: 60 });
    let minV = Infinity;
    for (let i = 0; i < 120 * 90; i++) {
      if (r.tram.state.s < 900) r.driver.signalAhead(900 - r.tram.state.s, 'proceed');
      r.step();
      if (r.tram.state.s > 400 && r.tram.state.s < 900) minV = Math.min(minV, r.tram.state.v);
    }
    expect(minV).toBeGreaterThan(12);
  });

  it('slows and rings the bell for a pedestrian crossing, then speeds up again', () => {
    const r = rig(makeStraightTrack(3000, { kmh: 50 }), [], { powered: true, s: 60 });
    let vAtCrossing = Infinity;
    for (let i = 0; i < 120 * 130; i++) {
      const s = r.tram.state.s;
      if (s < 904) r.driver.pedestrianCrossingAhead(900 - s, 904 - s);
      r.step();
      if (s > 895 && s < 905) vAtCrossing = Math.min(vAtCrossing, r.tram.state.v);
    }
    expect(vAtCrossing).toBeLessThan(8.3);
    expect(r.events.some((e) => e.type === 'bell' && e.on)).toBe(true);
    expect(r.tram.state.v).toBeGreaterThan(12);
  });
});

describe('fittings follow the environment', () => {
  it('wipers in rain, headlights in the dark or fog', () => {
    const r = rig(makeStraightTrack(2000), [], { powered: true });
    r.step();
    expect(r.driver.controls.wiper).toBe(0);
    expect(r.driver.controls.headlights).toBe(0);
    r.env = { ...DRY, rain: 0.3, sunElevation: -0.3 };
    r.step();
    expect(r.driver.controls.wiper).toBe(1);
    expect(r.driver.controls.headlights).toBe(1);
    expect(r.driver.controls.saloonLights).toBe(true);
    r.env = { ...DRY, rain: 0.9 };
    r.step();
    expect(r.driver.controls.wiper).toBe(2);
    r.env = { ...DRY, fog: 0.6 };
    r.step();
    expect(r.driver.controls.wiper).toBe(0);
    expect(r.driver.controls.headlights).toBe(1);
  });
});

describe('determinism', () => {
  it('identical runs give identical states', () => {
    const run = () => {
      const st = stopsAt([500, 1100]);
      const r = rig(makeStraightTrack(2000, { kmh: 50 }), st, { minDwell: 5 });
      r.runUntil(() => false, 150);
      return [r.tram.state.s, r.tram.state.v, r.events.length, r.driver.stopIdx];
    };
    expect(run()).toEqual(run());
  });
});

void (null as unknown as EnvState);

describe('pantograph and catenary-free sections', () => {
  const wire = (ranges: { s0: number; s1: number }[], len = 4000) => makeStraightTrack(len, { kmh: 50, catenary: ranges });

  it('never starts with the pantograph raised under no wire: cold start on a catenary-free section runs on battery', () => {
    const r = rig(wire([{ s0: 1500, s1: 4000 }]), [], { powered: false, s: 100 });
    r.runUntil(() => r.tram.state.v > 8, 40);
    expect(r.tram.state.v).toBeGreaterThan(8);
    expect(r.tram.state.pantograph).toBe(0);
    expect(r.tram.state.powerSource).toBe('battery');
    expect(r.count('pantograph')).toBe(0);
    // also when the world starts it "powered": a driver that finds the arm up under no wire lowers it
    const q = rig(wire([{ s0: 1500, s1: 4000 }]), [], { powered: true, s: 100 });
    expect(q.tram.pantographOffWire).toBe(true);
    q.runUntil(() => false, 4);
    expect(q.tram.state.pantograph).toBe(0);
    expect(q.tram.pantographOffWire).toBe(false);
  });

  it('lowers before the wire ends, raises as the wire starts, all on the move, and stops exactly at the marks', () => {
    // wire-free start, wire 900-2600, wire-free end. Stops: 400 (battery), 1500 (wire), 3000 (battery, after the wire end)
    const marks = [400, 1500, 3000];
    const data = wire([{ s0: 900, s1: 2600 }]);
    const r = rig(data, stopsAt(marks), { powered: false, s: 60, minDwell: 8 });
    let offWire = 0;
    let raisedAt = -1;
    let loweredAt = -1;
    r.tram.bus.on('pantograph', (e) => {
      if (e.up && raisedAt < 0) raisedAt = r.tram.pantographS;
      if (!e.up && raisedAt >= 0 && loweredAt < 0) loweredAt = r.tram.pantographS;
    });
    const sources: string[] = [];
    const contactAt: number[] = [];
    r.tram.bus.on('powerSource', (e) => {
      sources.push(e.source);
      contactAt.push(r.tram.pantographS);
    });
    let minBattery = 1;
    const errors: number[] = [];
    let lastIdx = -1;
    for (let i = 0; i < 120 * 600 && r.driver.phase !== 'terminated'; i++) {
      r.step();
      if (r.tram.pantographOffWire) offWire++;
      minBattery = Math.min(minBattery, r.tram.state.battery);
      if (r.driver.phase === 'dwell' && r.driver.stopIdx !== lastIdx) {
        lastIdx = r.driver.stopIdx;
        errors.push(r.tram.state.s - marks[lastIdx]);
      }
    }
    expect(r.driver.phase).toBe('terminated');
    expect(errors.length).toBe(3);
    for (const e of errors) expect(Math.abs(e)).toBeLessThan(0.5);
    expect(offWire).toBe(0);
    expect(sources).toEqual(['line', 'battery']);
    // up just as the wire starts (the arm needs ~4 s: contact within a few metres of the wire start)
    expect(raisedAt).toBeLessThan(900);
    expect(raisedAt).toBeGreaterThan(900 - 70);
    expect(contactAt[0]).toBeGreaterThanOrEqual(900);
    expect(contactAt[0]).toBeLessThan(915);
    // down before the wire ends: the standing stop at 1500 is on wire, the next boundary is moving at 2600
    expect(loweredAt).toBeGreaterThan(2600 - 40);
    expect(loweredAt).toBeLessThan(2600);
    expect(minBattery).toBeGreaterThan(0.6);
    expect(r.count('emergencyBrake')).toBe(0);
  });

  it('wire ending close beyond a stop: lowers at standstill during the dwell; wire starting at a stop: raises at standstill', () => {
    const data = wire([{ s0: 1400, s1: 1515 }, { s0: 2481, s1: 4000 }]);
    const marks = [1500, 2500, 3200];
    // start in front of the first stop under wire, pantograph raised
    const r = rig(data, stopsAt(marks), { powered: true, s: 1400, minDwell: 14 });
    let atFirstStop: boolean | undefined;
    let atSecondStop: { up: boolean; src: string } | undefined;
    for (let i = 0; i < 120 * 400 && r.driver.phase !== 'terminated'; i++) {
      r.step();
      if (r.driver.phase === 'dwell' && r.driver.stopIdx === 0 && r.driver.openTime > 6 && atFirstStop === undefined) atFirstStop = r.driver.controls.pantographUp;
      if (r.driver.phase === 'dwell' && r.driver.stopIdx === 1 && r.driver.openTime > 8 && atSecondStop === undefined) {
        atSecondStop = { up: r.driver.controls.pantographUp, src: r.tram.state.powerSource };
      }
    }
    expect(atFirstStop).toBe(false); // lowered at the stop, wire ends 20 m ahead of the arm
    expect(atSecondStop).toEqual({ up: true, src: 'line' }); // wire already above the arm at the 2500 stop
    expect(r.tram.pantographOffWire).toBe(false);
    expect(r.driver.phase).toBe('terminated');
  });

  it('rides through short wire gaps with the arm up', () => {
    const r = rig(wire([{ s0: 0, s1: 1000 }, { s0: 1010, s1: 4000 }]), [], { powered: true, s: 100 });
    let lowered = 0;
    r.tram.bus.on('pantograph', (e) => {
      if (!e.up) lowered++;
    });
    r.runUntil(() => r.tram.state.s > 1300, 120);
    expect(r.tram.state.s).toBeGreaterThan(1300);
    expect(lowered).toBe(0);
    expect(r.tram.state.pantograph).toBe(1);
  });
});

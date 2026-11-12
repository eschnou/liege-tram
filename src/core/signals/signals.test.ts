import { describe, expect, it } from 'vitest';
import type { SimEvent } from '../contracts.ts';
import { EventBus } from '../events.ts';
import { TramDriver } from '../autopilot/driver.ts';
import { makeStraightTrack } from '../track/fixtures.ts';
import { createTrackPath } from '../track/path.ts';
import type { TrackPath } from '../track/path.ts';
import { defaultControls } from '../tram/controls.ts';
import { URBOS_LIEGE } from '../tram/spec.ts';
import { Tram } from '../tram/tram.ts';
import type { CrossingData } from '../../world/schema.ts';
import { SignalSystem } from './signal-system.ts';
import { stopLineS } from './types.ts';
import type { SignalAhead } from './types.ts';

const DT = 1 / 120;
const ENV = { adhesion: 1, wetness: 0, rain: 0, snow: 0, fog: 0, sunElevation: 0.8 };

function crossing(id: string, trackId: string, s: number, over: Partial<CrossingData> = {}): CrossingData {
  return { id, kind: 'road', trackId, s, roadId: 'r1', signalised: true, width: 10, ...over };
}

function world(crossings: CrossingData[], seed = 1) {
  const tracks = new Map<string, TrackPath>();
  tracks.set('t1', createTrackPath(makeStraightTrack(3000, { id: 't1', kmh: 50 })));
  tracks.set('t2', createTrackPath(makeStraightTrack(3000, { id: 't2', kmh: 50 })));
  const sys = new SignalSystem(crossings, tracks, { seed });
  return { tracks, sys };
}

function makeTram(tracks: Map<string, TrackPath>, trackId: string, s: number, bus = new EventBus()) {
  const tram = new Tram(URBOS_LIEGE, tracks.get(trackId)!, bus, { passengers: 60 });
  tram.reset(s, true);
  return { tram, bus };
}

describe('road lights and pedestrian phases without trams', () => {
  it('cycles green -> amber -> all red -> (tram phase) -> all red -> green with realistic timings', () => {
    const { sys } = world([crossing('c1', 't1', 1000)]);
    const seen: { phase: string; vehicle: string; ped: string; t: number }[] = [];
    let last = '';
    let start = 0;
    for (let i = 0; i < 120 * 300; i++) {
      sys.step(DT);
      const st = sys.roadState('c1');
      if (st.phase !== last) {
        if (last !== '') seen.push({ phase: last, vehicle: '', ped: '', t: sys.time - start });
        last = st.phase;
        start = sys.time;
      }
    }
    const order = seen.map((x) => x.phase);
    // after the first (partial) phase the order must follow the cycle
    const cycle = ['roadGreen', 'roadAmber', 'clearToTram', 'tram', 'tramEnding', 'clearToRoad'];
    const k = cycle.indexOf(order[1]);
    for (let i = 1; i < order.length; i++) expect(order[i]).toBe(cycle[(k + i - 1) % cycle.length]);
    const dur = (name: string) => seen.filter((x, i) => i > 0 && x.phase === name).map((x) => x.t);
    for (const d of dur('roadAmber')) expect(d).toBeCloseTo(3, 1);
    for (const d of dur('clearToTram')) expect(d).toBeGreaterThanOrEqual(1.5 + 10 / 9 - 0.05);
    for (const d of dur('roadGreen')) expect(d).toBeGreaterThanOrEqual(15);
    expect(dur('tram').length).toBeGreaterThan(2);
  });

  it('lamps are coherent: vehicle green only in roadGreen, pedestrians walk only with vehicle green and flash before it ends', () => {
    const { sys } = world([crossing('c1', 't1', 1000)]);
    let flashStart = -1;
    let flashed = 0;
    for (let i = 0; i < 120 * 400; i++) {
      sys.step(DT);
      const st = sys.roadState('c1');
      expect(st.controlled).toBe(true);
      expect(st.tramPriority).toBe(true);
      if (st.vehicle === 'green') expect(st.phase).toBe('roadGreen');
      if (st.vehicle === 'amber') expect(st.phase).toBe('roadAmber');
      if (st.pedestrian === 'walk') expect(st.vehicle).toBe('green');
      if (st.vehicle === 'red') expect(st.pedestrian === 'dontWalk' || st.pedestrian === 'clearing').toBe(true);
      if (st.pedestrian === 'clearing' && flashStart < 0) flashStart = sys.time;
      if (st.pedestrian === 'dontWalk' && flashStart >= 0) {
        flashed = sys.time - flashStart;
        flashStart = -1;
        // flashing green man lasts at least the time to cross 10 m at 1.2 m/s
        expect(flashed).toBeGreaterThanOrEqual(10 / 1.2 - 0.2);
      }
    }
    expect(flashed).toBeGreaterThan(0);
  });

  it('is deterministic per seed and differs between seeds', () => {
    const trace = (seed: number) => {
      const { sys } = world([crossing('c1', 't1', 1000)], seed);
      const out: string[] = [];
      for (let i = 0; i < 120 * 200; i++) {
        sys.step(DT);
        if (i % 120 === 0) out.push(sys.roadState('c1').phase);
      }
      return out.join(',');
    };
    expect(trace(1)).toBe(trace(1));
    expect(trace(1)).not.toBe(trace(2));
  });
});

describe('unsignalised crossings', () => {
  it('gives the tram priority and exposes eta and occupancy for the traffic module', () => {
    const { tracks, sys } = world([crossing('u1', 't1', 1000, { signalised: false, width: 8 })]);
    const { tram } = makeTram(tracks, 't1', 800);
    sys.addTram('a', tram);
    const st = sys.roadState('u1');
    expect(st.controlled).toBe(false);
    expect(st.vehicle).toBe('giveWay');
    expect(st.pedestrian).toBe('giveWay');
    expect(st.tramPriority).toBe(true);
    expect(sys.tramAspect('u1', 't1')).toBe('proceed');
    sys.step(DT);
    expect(sys.tramEta('u1')).toBe(Infinity); // not moving, far away
    tram.setSpeed(10);
    tram.state.s = 900;
    sys.step(DT);
    expect(sys.tramEta('u1')).toBeCloseTo((996 - 900) / 10, 0);
    expect(sys.roadState('u1').tramApproaching).toBe(true);
    expect(sys.isOccupiedByTram('u1')).toBe(false);
    tram.state.s = 1000; // nose on the crossing
    sys.step(DT);
    expect(sys.isOccupiedByTram('u1')).toBe(true);
    expect(sys.roadState('u1').tramOccupied).toBe(true);
    tram.state.s = 1004 + URBOS_LIEGE.moduleLengths.reduce((a, b) => a + b, 0) + 1; // tail has left
    sys.step(DT);
    expect(sys.isOccupiedByTram('u1')).toBe(false);
  });

  it('never emits signalPassedAtDanger for them', () => {
    const { tracks, sys } = world([crossing('u1', 't1', 1000, { signalised: false })]);
    const { tram, bus } = makeTram(tracks, 't1', 900);
    const ev: SimEvent[] = [];
    bus.onAny((e) => ev.push(e));
    sys.addTram('a', tram, { bus });
    tram.setSpeed(12);
    for (let i = 0; i < 120 * 20; i++) {
      tram.step(DT, { ...defaultControls(), pantographUp: true, reverser: 1, deadman: true, master: 0.1 }, ENV);
      sys.step(DT);
    }
    expect(ev.filter((e) => e.type === 'signalPassedAtDanger')).toHaveLength(0);
    expect(sys.spadCount).toBe(0);
  });
});

describe('tram priority', () => {
  /** A tram driven by the autopilot towards a signalised crossing 1000 m from the start; returns what happened. */
  function approach(seed: number, startS = 200) {
    const c = crossing('c1', 't1', 1000);
    const { tracks, sys } = world([c], seed);
    const { tram, bus } = makeTram(tracks, 't1', startS);
    const driver = new TramDriver(tram, { stops: [] });
    const ev: SimEvent[] = [];
    bus.onAny((e) => ev.push(e));
    sys.addTram('a', tram, { bus });
    const ahead: SignalAhead = { signalId: '', crossingId: '', stopLine: 0, distance: 0, aspect: 'stop' };
    const line = stopLineS(c);
    let stoppedTime = 0;
    let vAtLine = -1;
    let aspectAtLine = '';
    let conflict = false;
    let prevS = tram.state.s;
    for (let i = 0; i < 120 * 160; i++) {
      if (sys.nextSignal('t1', tram.state.s, 400, ahead)) driver.signalAhead(ahead.distance, ahead.aspect);
      tram.step(DT, driver.update(DT, ENV), ENV);
      sys.step(DT);
      const rs = sys.roadState('c1');
      if (sys.tramAspect('c1', 't1') === 'proceed' && (rs.vehicle !== 'red' || rs.pedestrian !== 'dontWalk')) conflict = true;
      if (tram.state.s > line - 250 && tram.state.s < line && tram.state.v < 0.2) stoppedTime += DT;
      if (prevS < line && tram.state.s >= line) {
        vAtLine = tram.state.v;
        aspectAtLine = sys.tramAspect('c1', 't1');
      }
      prevS = tram.state.s;
    }
    return { ev, stoppedTime, vAtLine, aspectAtLine, conflict, spad: sys.spadCount, tram };
  }

  it('a tram detected in time is served: no stop for most phase offsets, never a violation, never a conflict', () => {
    let noStop = 0;
    const n = 12;
    for (let seed = 1; seed <= n; seed++) {
      const r = approach(seed);
      expect(r.spad).toBe(0);
      expect(r.conflict).toBe(false);
      expect(r.aspectAtLine).not.toBe('stop');
      expect(r.vAtLine).toBeGreaterThan(0);
      expect(r.stoppedTime).toBeLessThan(25);
      if (r.stoppedTime === 0) noStop++;
    }
    expect(noStop).toBeGreaterThanOrEqual(Math.floor(n * 0.5));
  });

  it('a tram waiting at the line is served within one cycle', () => {
    const c = crossing('c1', 't1', 1000);
    const { tracks, sys } = world([c], 3);
    const line = stopLineS(c);
    const { tram } = makeTram(tracks, 't1', line - 2);
    sys.addTram('a', tram);
    let t = -1;
    for (let i = 0; i < 120 * 90; i++) {
      tram.step(DT, { ...defaultControls(), pantographUp: true, reverser: 1, deadman: true, master: -0.5 }, ENV);
      sys.step(DT);
      if (t < 0 && sys.tramAspect('c1', 't1') === 'proceed') t = sys.time;
    }
    expect(t).toBeGreaterThan(0);
    expect(t).toBeLessThan(45);
  });

  it('shortens the road green only down to the minimum and keeps the pedestrian clearance', () => {
    // find a seed where the junction starts in roadGreen so that the truncation is observable
    let checked = 0;
    for (let seed = 1; seed <= 30 && checked < 3; seed++) {
      const c = crossing('c1', 't1', 1000);
      const { tracks, sys } = world([c], seed);
      if (sys.roadState('c1').phase !== 'roadGreen' || sys.roadState('c1').timeInPhase > 5) continue;
      const { tram } = makeTram(tracks, 't1', stopLineS(c) - 1.5);
      sys.addTram('a', tram);
      let flashStart = -1;
      let redAt = -1;
      const greenStart = -sys.roadState('c1').timeInPhase;
      for (let i = 0; i < 120 * 40 && redAt < 0; i++) {
        sys.step(DT);
        const st = sys.roadState('c1');
        if (st.pedestrian === 'clearing' && flashStart < 0) flashStart = sys.time;
        if (st.vehicle === 'amber') redAt = sys.time;
      }
      if (redAt < 0) continue;
      checked++;
      expect(redAt - greenStart).toBeGreaterThanOrEqual(7);
      expect(redAt - greenStart).toBeLessThan(18);
      expect(redAt - flashStart).toBeGreaterThanOrEqual(10 / 1.2 - 3.2); // pedestrian clearance incl. amber
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('a request that comes too late is not rushed: the signal stays at stop and a tram that runs it is reported once', () => {
    // find a seed that starts in roadGreen (so the sequence needs >= 10 s) and spawn a fast tram close to the line
    for (let seed = 1; seed <= 30; seed++) {
      const c = crossing('c1', 't1', 1000);
      const { tracks, sys } = world([c], seed);
      const rs = sys.roadState('c1');
      if (rs.phase !== 'roadGreen' || rs.timeInPhase > 3) continue;
      const line = stopLineS(c);
      const { tram, bus } = makeTram(tracks, 't1', line - 70);
      const ev: SimEvent[] = [];
      bus.onAny((e) => ev.push(e));
      sys.addTram('a', tram, { bus });
      tram.setSpeed(14);
      let aspectAtPass = '';
      let prev = tram.state.s;
      for (let i = 0; i < 120 * 12; i++) {
        tram.step(DT, { ...defaultControls(), pantographUp: true, reverser: 1, deadman: true, master: 0.05 }, ENV);
        sys.step(DT);
        if (prev < line && tram.state.s >= line) aspectAtPass = sys.tramAspect('c1', 't1');
        prev = tram.state.s;
      }
      expect(aspectAtPass).toBe('stop');
      const spads = ev.filter((e) => e.type === 'signalPassedAtDanger');
      expect(spads).toEqual([{ type: 'signalPassedAtDanger', signalId: 'c1' }]);
      expect(sys.spadCount).toBe(1);
      expect(sys.spadLog[0].tramId).toBe('a');
      return;
    }
    throw new Error('no suitable seed');
  });

  it('passing at proceed or transition is not a violation', () => {
    const c = crossing('c1', 't1', 1000);
    const { tracks, sys } = world([c], 2);
    const { tram } = makeTram(tracks, 't1', 400);
    const driver = new TramDriver(tram, { stops: [] });
    const ahead: SignalAhead = { signalId: '', crossingId: '', stopLine: 0, distance: 0, aspect: 'stop' };
    for (let i = 0; i < 120 * 150; i++) {
      if (sys.nextSignal('t1', tram.state.s, 400, ahead)) driver.signalAhead(ahead.distance, ahead.aspect);
      tram.step(DT, driver.update(DT, ENV), ENV);
      sys.step(DT);
    }
    expect(sys.spadCount).toBe(0);
  });

  it('proceeds only while the road is red and holds until the tram has cleared', () => {
    const c = crossing('c1', 't1', 1000);
    const { tracks, sys } = world([c], 4);
    const { tram } = makeTram(tracks, 't1', stopLineS(c) - 100);
    const driver = new TramDriver(tram, { stops: [] });
    const ahead: SignalAhead = { signalId: '', crossingId: '', stopLine: 0, distance: 0, aspect: 'stop' };
    const len = URBOS_LIEGE.moduleLengths.reduce((a, b) => a + b, 0);
    for (let i = 0; i < 120 * 120; i++) {
      if (sys.nextSignal('t1', tram.state.s, 400, ahead)) driver.signalAhead(ahead.distance, ahead.aspect);
      tram.step(DT, driver.update(DT, ENV), ENV);
      sys.step(DT);
      const st = sys.roadState('c1');
      const onJunction = tram.state.s > stopLineS(c) && tram.state.s - len < 1005 + 1;
      if (onJunction) {
        // somebody is in the junction: road must be red, tram signal never reverts to stop under it
        expect(st.vehicle).toBe('red');
        expect(sys.tramAspect('c1', 't1')).not.toBe('stop');
      }
    }
  });
});

describe('junctions and queries', () => {
  it('groups the crossings of both tracks by the same road into one controller', () => {
    const { sys } = world([crossing('a', 't1', 1000), crossing('b', 't2', 1000)]);
    expect(sys.junctions).toHaveLength(1);
    expect(sys.roadState('a')).toBe(sys.roadState('b'));
    expect(sys.tramAspect('a', 't1')).toBe('stop');
    expect(sys.tramAspect('a', 't2')).toBe('stop');
  });

  it('keeps unrelated roads and far-apart crossings as separate junctions', () => {
    const { sys } = world([crossing('a', 't1', 1000), crossing('b', 't1', 1500), crossing('c', 't2', 1000, { roadId: 'other' })]);
    expect(sys.junctions).toHaveLength(3);
  });

  it('nextSignal returns the nearest signal ahead only, with the stop line position', () => {
    const { sys } = world([crossing('a', 't1', 1000), crossing('b', 't1', 1500, { signalised: false }), crossing('c', 't1', 2000, { roadId: 'r2' })]);
    const out: SignalAhead = { signalId: '', crossingId: '', stopLine: 0, distance: 0, aspect: 'stop' };
    expect(sys.nextSignal('t1', 0, 400, out)).toBe(false);
    expect(sys.nextSignal('t1', 700, 400, out)).toBe(true);
    expect(out.crossingId).toBe('a');
    expect(out.stopLine).toBeCloseTo(991.5);
    expect(out.distance).toBeCloseTo(291.5);
    expect(sys.nextSignal('t1', 995, 2000, out)).toBe(true);
    expect(out.crossingId).toBe('c');
    expect(sys.nextSignal('t2', 0, 5000, out)).toBe(false);
  });

  it('throws on an unknown crossing id', () => {
    const { sys } = world([crossing('a', 't1', 1000)]);
    expect(() => sys.roadState('nope')).toThrow();
  });
});

/**
 * Long headless run on a world file with the autopilot driving the player's tram.
 *   node src/core/life/headless.ts [world.json] [hour=17.5] [minutes=30] [rain=0] [station=0] [density=1] [seed=1] [maxVehicles] [dayOfYear=6]
 * Prints agent counts, traffic speed, tram brake events for obstacles, collisions, gridlock indicators and CPU cost, queue
 * lengths at red lights (and how they discharge on green), and a log of every tram stop longer than 20 s outside a station
 * with its cause (which agent or signal, where) in `holds`.
 */
import { readFileSync } from 'node:fs';
import type { EnvState } from '../contracts.ts';
import type { WorldData } from '../../world/schema.ts';
import { createStubEnv, makeTestWorld, Simulation, STEP } from '../sim/index.ts';
import { createCityLife } from './index.ts';

/** A tram stop longer than `HOLD_MIN` seconds away from a station. */
export interface HoldRecord {
  /** simulated time the tram came to rest, s */
  t: number;
  duration: number;
  trackId: string;
  s: number;
  x: number;
  z: number;
  /** driver planner reason: obstacle | signal | crossing | restriction | cruise | ... */
  reason: string;
  /** what the driver was reacting to: an agent (kind, state, id, gap) or a tram signal (crossing id) */
  cause: string;
}

const HOLD_MIN = 20;

export interface RunReport {
  hour: number;
  minutes: number;
  rain: number;
  collisions: number;
  collisionsPed: number;
  collisionsCar: number;
  nearMisses: number;
  aiCollisions: number;
  tramObstacleEvents: number;
  tramObstacleSeconds: number;
  tramBrakeEvents: number;
  longestTramStop: number;
  /** stops > 20 s outside stations (all causes) and the longest of them, by kind of cause */
  holds: HoldRecord[];
  longestHold: number;
  longestHoldAgent: number;
  longestHoldSignal: number;
  longestHoldOther: number;
  meanVehicles: number;
  peakVehicles: number;
  meanVehiclesNear: number;
  /** vehicles stopped within 80 m of the stop line of an approach that is red (signalised junctions within 250 m of the tram), per lane */
  meanQueueAtRed: number;
  meanQueueAtRedNonEmpty: number;
  peakQueueAtRed: number;
  /** lanes whose queue reached 3 at the end of red: mean queue then and 12 s into green */
  queueEndOfRed: number;
  queueGreen12: number;
  meanPeds: number;
  peakPeds: number;
  meanVehicleSpeed: number;
  maxStuckVehicles: number;
  unstuck: number;
  /** vehicles removed after holding a standing tram for 30 s (deadlock breaker) */
  evicted: number;
  incidentsStaged: number;
  boardingVisits: number;
  boardingMismatch: number;
  evaded: number;
  bellReactions: number;
  tramDistance: number;
  stationsServed: number;
  laps: number;
  wallMsPerSimSecond: number;
  lifeMsPerSimSecond: number;
  tickMs: number;
}

export function runHeadless(world: WorldData, o: { hour: number; minutes: number; rain?: number; station?: number | string; density?: number; seed?: number; log?: boolean; ai?: boolean; maxVehicles?: number; day?: number }): RunReport {
  const rain = o.rain ?? 0;
  const es: Partial<EnvState> = {
    timeOfDay: o.hour, dayOfYear: o.day ?? 6, rain, wetness: rain > 0 ? 0.8 : 0, adhesion: rain > 0 ? 0.6 : 1, weather: rain > 0.2 ? 'rain' : 'clear', daylight: o.hour > 7.5 && o.hour < 19.5 ? 1 : 0.1,
    sunElevation: o.hour > 7.5 && o.hour < 19.5 ? 0.8 : -0.4,
  };
  const env = createStubEnv(es);
  const sim = new Simulation(world, { env, mode: 'ride', seed: o.seed ?? 1, startStation: o.station ?? 0, ai: o.ai === false ? false : { opposite: 2, ahead: 1, behind: 1 } });
  const life = createCityLife(world, sim, { seed: o.seed ?? 1, density: o.density ?? 1, maxVehicles: o.maxVehicles });
  const st = sim.player.state;
  let vehSum = 0;
  let vehPeak = 0;
  let pedPeak = 0;
  let nearSum = 0;
  let pedSum = 0;
  let qSum = 0;
  let qN = 0;
  let qNonEmptySum = 0;
  let qNonEmptyN = 0;
  let qPeak = 0;
  let q0Sum = 0;
  let q12Sum = 0;
  let qGreenN = 0;
  const net = life.debug.net;
  // per approach lane: queue at the end of the last red, and the time its green started
  const laneMem = new Map<number, { red: boolean; q0: number; greenAt: number; done: boolean }>();
  const holds: HoldRecord[] = [];
  let holdRec: HoldRecord | null = null;
  const lanesOfCrossing = world.crossings.filter((c) => c.trackId === sim.entry.trackId);
  let spdSum = 0;
  let samples = 0;
  let maxStuck = 0;
  let obstacleSeconds = 0;
  let brakeEvents = 0;
  let prevReason = '';
  let stopRun = 0;
  let longestStop = 0;
  let served = 0;
  let laps = 0;
  let holdRun = 0;
  /** who or what holds the tram, as seen by the driver now */
  function describeCause(reason: string): string {
    if (reason === 'obstacle') {
      const o = life.debug.interaction.playerObstacle;
      if (o === null) return 'obstacle (cleared)';
      if (o.who === 1) {
        const v = life.debug.traffic.getVehicle(o.id);
        if (v === null) return `vehicle #${o.id} gap ${o.gap.toFixed(1)}`;
        const e = v.lane.edge ?? v.lane.fromLane?.edge ?? null;
        return `vehicle #${o.id} kind=${v.kind} gap=${o.gap.toFixed(1)} v=${v.v.toFixed(1)} why=${v.why} incident=${v.incident} hold=${(v.hold - sim.time).toFixed(0)}s stuck=${v.stuckTime.toFixed(0)}s on ${e?.road.name ?? e?.road.kind ?? '?'} at (${v.x.toFixed(0)},${v.z.toFixed(0)})`;
      }
      if (o.who === 2) {
        const p = life.debug.peds.active.find((q) => q.id === o.id);
        return p === undefined ? `pedestrian #${o.id} gap ${o.gap.toFixed(1)}` : `pedestrian #${o.id} kind=${p.kind} state=${p.state} gap=${o.gap.toFixed(1)} at (${p.x.toFixed(0)},${p.z.toFixed(0)})`;
      }
      return `track rider #${o.id} gap ${o.gap.toFixed(1)}`;
    }
    if (reason === 'signal') {
      let best = '';
      let bd = Infinity;
      for (const c of lanesOfCrossing) {
        const d = c.s - st.s;
        if (d > -5 && d < bd && c.signalised) {
          bd = d;
          const rs = sim.signals.hasCrossing(c.id) ? sim.signals.roadState(c.id) : null;
          best = `tram signal at crossing ${c.id} (${d.toFixed(0)} m ahead)${rs !== null ? ` road=${rs.vehicle} ped=${rs.pedestrian}` : ''}`;
        }
      }
      return best === '' ? 'tram signal (no crossing found)' : best;
    }
    return `${reason}, stopDistance=${sim.playerDriver.stopDistance.toFixed(0)}`;
  }
  sim.bus.on('stationArrived', () => served++);
  const t0 = performance.now();
  const total = o.minutes * 60;
  let nextSample = 1;
  const d0 = st.odometer;
  while (sim.time < total) {
    sim.fixedStep(STEP);
    // end of the line reached: turn the player's tram back to the first stop so the run keeps exercising the city
    if (sim.playerDriver.phase === 'terminated') {
      sim.player.reset(sim.stops.get(sim.entry.trackId)![0].s, true);
      sim.playerDriver.reset();
      sim.line.reset();
      sim.signals.syncTram('player');
      laps++;
    }
    const reason = sim.playerDriver.reason;
    if (reason === 'obstacle' && prevReason !== 'obstacle') brakeEvents++;
    if (reason === 'obstacle') obstacleSeconds += STEP;
    prevReason = reason;
    // time standing away from a station / signal (blocked)
    if (Math.abs(st.v) < 0.1 && reason !== 'dwell' && reason !== 'signal' && reason !== 'startup' && reason !== 'station' && reason !== 'terminus') {
      stopRun += STEP;
      if (stopRun > longestStop) longestStop = stopRun;
    } else stopRun = 0;
    // any rest longer than HOLD_MIN away from a station: record the cause (first noticed at HOLD_MIN, duration updated until it ends)
    const atStation = reason === 'dwell' || reason === 'departing' || (reason === 'station' && Math.abs(sim.playerDriver.stopDistance) < 25);
    if (Math.abs(st.v) < 0.1 && !atStation && reason !== 'startup' && reason !== 'terminus' && reason !== 'buffer') {
      holdRun += STEP;
      if (holdRun >= HOLD_MIN && holdRec === null) {
        const p = sim.player.state.modules[0].pos;
        holdRec = { t: sim.time - holdRun, duration: holdRun, trackId: sim.playerTrack.id, s: st.s, x: p[0], z: p[2], reason, cause: describeCause(reason) };
        holds.push(holdRec);
      } else if (holdRec !== null) {
        holdRec.duration = holdRun;
        if (reason !== holdRec.reason || sim.time % 5 < STEP) holdRec.cause += ` | ${reason}@${holdRun.toFixed(0)}s: ${describeCause(reason)}`;
        if (holdRec.cause.length > 700) holdRec.cause = holdRec.cause.slice(0, 700);
      }
    } else {
      holdRun = 0;
      holdRec = null;
    }
    if (sim.time >= nextSample) {
      nextSample += 1;
      samples++;
      vehSum += life.vehicles.count;
      if (life.vehicles.count > vehPeak) vehPeak = life.vehicles.count;
      if (life.pedestrians.count > pedPeak) pedPeak = life.pedestrians.count;
      {
        const fx = life.focus.x;
        const fz = life.focus.z;
        let nearN = 0;
        for (let k = 0; k < life.vehicles.count; k++) {
          const dx = life.vehicles.x[k] - fx;
          const dz = life.vehicles.z[k] - fz;
          if (dx * dx + dz * dz < 320 * 320) nearN++;
        }
        nearSum += nearN;
        for (const n of net.nodes) {
          const sg = n.signal;
          if (sg === null) continue;
          const dx = n.x - fx;
          const dz = n.z - fz;
          if (dx * dx + dz * dz > 250 * 250) continue;
          for (const e of n.in) {
            if (!e.car) continue;
            const L = sg.light(e.group, sim.time);
            for (const lane of e.lanes) {
              let q = 0;
              for (const v of lane.vehs) if (v.v < 0.5 && lane.length - v.s < 80) q++;
              const m = laneMem.get(lane.id) ?? { red: false, q0: 0, greenAt: 0, done: true };
              laneMem.set(lane.id, m);
              if (L === 2) {
                qSum += q;
                qN++;
                if (q > 0) {
                  qNonEmptySum += q;
                  qNonEmptyN++;
                }
                if (q > qPeak) qPeak = q;
                m.red = true;
                m.q0 = q;
              } else if (m.red && L === 0) {
                // green just started: remember the queue that stood at the end of the red
                m.red = false;
                m.greenAt = sim.time;
                m.done = m.q0 < 3;
              }
              if (!m.done && L === 0 && sim.time - m.greenAt >= 12) {
                m.done = true;
                q0Sum += m.q0;
                q12Sum += q;
                qGreenN++;
              }
            }
          }
        }
      }
      pedSum += life.pedestrians.count;
      spdSum += life.stats.vehicles.meanSpeed;
      let stuck = 0;
      for (const v of life.debug.traffic.active) if (v.stuckTime > 60) stuck++;
      if (stuck > maxStuck) maxStuck = stuck;
      if (o.log && samples % 60 === 0) {
        console.log(
          `[${(sim.time / 60).toFixed(0)} min] s=${st.s.toFixed(0)} veh=${life.vehicles.count} ped=${life.pedestrians.count} vmean=${life.stats.vehicles.meanSpeed.toFixed(1)} stuck=${stuck} ` +
            `collisions=${life.stats.interaction.collisions} near=${life.stats.interaction.nearMisses} obsEv=${life.stats.interaction.obstacleEvents} inc=${life.stats.incidentsStaged}`,
        );
      }
    }
  }
  const wall = performance.now() - t0;
  let mismatch = 0;
  for (const v of life.platformVisits) if (!v.partial && (v.boarded !== v.board || v.alightSpawned !== v.alight)) mismatch++;
  const s = life.stats;
  return {
    hour: o.hour,
    minutes: o.minutes,
    rain,
    collisions: s.interaction.collisions,
    collisionsPed: s.interaction.collisionsPed,
    collisionsCar: s.interaction.collisionsCar,
    nearMisses: s.interaction.nearMisses,
    aiCollisions: s.interaction.aiCollisions,
    tramObstacleEvents: s.interaction.obstacleEvents,
    tramObstacleSeconds: obstacleSeconds,
    tramBrakeEvents: brakeEvents,
    longestTramStop: longestStop,
    holds,
    longestHold: holds.reduce((m, h) => Math.max(m, h.duration), 0),
    longestHoldAgent: holds.filter((h) => h.reason === 'obstacle').reduce((m, h) => Math.max(m, h.duration), 0),
    longestHoldSignal: holds.filter((h) => h.reason === 'signal').reduce((m, h) => Math.max(m, h.duration), 0),
    longestHoldOther: holds.filter((h) => h.reason !== 'obstacle' && h.reason !== 'signal').reduce((m, h) => Math.max(m, h.duration), 0),
    meanVehicles: vehSum / Math.max(1, samples),
    peakVehicles: vehPeak,
    meanVehiclesNear: nearSum / Math.max(1, samples),
    meanQueueAtRed: qSum / Math.max(1, qN),
    meanQueueAtRedNonEmpty: qNonEmptySum / Math.max(1, qNonEmptyN),
    peakQueueAtRed: qPeak,
    queueEndOfRed: q0Sum / Math.max(1, qGreenN),
    queueGreen12: q12Sum / Math.max(1, qGreenN),
    peakPeds: pedPeak,
    meanPeds: pedSum / Math.max(1, samples),
    meanVehicleSpeed: spdSum / Math.max(1, samples),
    maxStuckVehicles: maxStuck,
    unstuck: s.vehicles.unstuck,
    evicted: s.vehicles.evicted,
    incidentsStaged: s.incidentsStaged,
    boardingVisits: life.platformVisits.length,
    boardingMismatch: mismatch,
    evaded: s.pedestrians.evaded,
    bellReactions: s.pedestrians.bellReactions,
    tramDistance: st.odometer - d0,
    stationsServed: served,
    laps,
    wallMsPerSimSecond: wall / total,
    lifeMsPerSimSecond: s.msPerSimSecond,
    tickMs: s.tickMs,
  };
}

const isMain = process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].split('/').pop() ?? '');
if (isMain) {
  const file = process.argv[2] ?? 'public/data/world.json';
  const world: WorldData = file === 'test' ? makeTestWorld() : (JSON.parse(readFileSync(file, 'utf8')) as WorldData);
  const hour = Number(process.argv[3] ?? 17.5);
  const minutes = Number(process.argv[4] ?? 30);
  const rain = Number(process.argv[5] ?? 0);
  const station = process.argv[6] !== undefined ? Number(process.argv[6]) : 0;
  const density = Number(process.argv[7] ?? 1);
  const seed = Number(process.argv[8] ?? 1);
  const maxVehicles = process.argv[9] !== undefined ? Number(process.argv[9]) : undefined;
  const day = process.argv[10] !== undefined ? Number(process.argv[10]) : undefined;
  const rep = runHeadless(world, { hour, minutes, rain, station, density, seed, log: true, maxVehicles, day });
  console.log(JSON.stringify(rep, null, 1));
}

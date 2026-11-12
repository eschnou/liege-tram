/**
 * Long headless run on a world file with the autopilot driving the player's tram.
 *   node src/core/life/headless.ts [world.json] [hour=17.5] [minutes=30] [rain=0] [station=0] [density=1] [seed=1]
 * Prints agent counts, traffic speed, tram brake events for obstacles, collisions, gridlock indicators and CPU cost.
 */
import { readFileSync } from 'node:fs';
import type { EnvState } from '../contracts.ts';
import type { WorldData } from '../../world/schema.ts';
import { createStubEnv, makeTestWorld, Simulation, STEP } from '../sim/index.ts';
import { createCityLife } from './index.ts';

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
  meanVehicles: number;
  meanPeds: number;
  meanVehicleSpeed: number;
  maxStuckVehicles: number;
  unstuck: number;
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

export function runHeadless(world: WorldData, o: { hour: number; minutes: number; rain?: number; station?: number | string; density?: number; seed?: number; log?: boolean; ai?: boolean }): RunReport {
  const rain = o.rain ?? 0;
  const es: Partial<EnvState> = {
    timeOfDay: o.hour, dayOfYear: 6, rain, wetness: rain > 0 ? 0.8 : 0, adhesion: rain > 0 ? 0.6 : 1, weather: rain > 0.2 ? 'rain' : 'clear', daylight: o.hour > 7.5 && o.hour < 19.5 ? 1 : 0.1,
    sunElevation: o.hour > 7.5 && o.hour < 19.5 ? 0.8 : -0.4,
  };
  const env = createStubEnv(es);
  const sim = new Simulation(world, { env, mode: 'ride', seed: o.seed ?? 1, startStation: o.station ?? 0, ai: o.ai === false ? false : { opposite: 2, ahead: 1, behind: 1 } });
  const life = createCityLife(world, sim, { seed: o.seed ?? 1, density: o.density ?? 1 });
  const st = sim.player.state;
  let vehSum = 0;
  let pedSum = 0;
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
    if (sim.time >= nextSample) {
      nextSample += 1;
      samples++;
      vehSum += life.vehicles.count;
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
    meanVehicles: vehSum / Math.max(1, samples),
    meanPeds: pedSum / Math.max(1, samples),
    meanVehicleSpeed: spdSum / Math.max(1, samples),
    maxStuckVehicles: maxStuck,
    unstuck: s.vehicles.unstuck,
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
  const rep = runHeadless(world, { hour, minutes, rain, station, density, seed, log: true });
  console.log(JSON.stringify(rep, null, 1));
}

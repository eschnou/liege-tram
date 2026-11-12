/**
 * Headless autopilot run with a timeline.
 *   node src/core/sim/run-demo.ts [world.json|test] [adhesion=1] [ai=0|1] [maxMinutes=60]
 * Uses the synthetic test world by default. Prints every line event plus a status row every 10 s.
 */
import { readFileSync } from 'node:fs';
import type { EnvState, SimEvent } from '../contracts.ts';
import type { WorldData } from '../../world/schema.ts';
import { createStubEnv } from './env-stub.ts';
import { makeTestWorld } from './fixtures.ts';
import { Simulation, STEP } from './simulation.ts';

const src = process.argv[2] ?? 'test';
const adhesion = Number(process.argv[3] ?? 1);
const withAi = (process.argv[4] ?? '0') === '1';
const maxMin = Number(process.argv[5] ?? 60);

const world: WorldData = src === 'test' ? makeTestWorld() : (JSON.parse(readFileSync(src, 'utf8')) as WorldData);
const env = createStubEnv({ adhesion, wetness: adhesion < 1 ? 0.8 : 0, rain: adhesion < 1 ? 0.6 : 0 } as Partial<EnvState>);
const sim = new Simulation(world, { env, mode: 'ride', ai: withAi ? {} : false, coldStart: true });
const st = sim.player.state;
const view = sim.line.view;

const log = (t: number, msg: string) => console.log(`[${t.toFixed(1).padStart(7)}s] ${msg}`);
let nextRow = 0;
const interesting = new Set<SimEvent['type']>(['stationApproach', 'stationArrived', 'stationDeparted', 'announcement', 'overspeed', 'signalPassedAtDanger', 'score', 'collision', 'emergencyBrake', 'vigilance', 'powerSource', 'pantograph']);
sim.bus.onAny((e) => {
  if (!interesting.has(e.type)) return;
  const { type, ...rest } = e as SimEvent & Record<string, unknown>;
  log(sim.time, `${type} ${JSON.stringify(rest)}`);
});

const t0 = performance.now();
let arrivals = 0;
sim.bus.on('stationArrived', () => arrivals++);
while (sim.time < maxMin * 60 && !view.finished) {
  sim.fixedStep(STEP);
  if (sim.time >= nextRow) {
    nextRow += 10;
    const d = sim.playerDriver;
    log(
      sim.time,
      `s=${st.s.toFixed(0).padStart(5)} v=${(st.v * 3.6).toFixed(1).padStart(5)} km/h lim=${(view.speedLimit * 3.6).toFixed(0).padStart(3)} ` +
        `next=${view.hasNextStop ? view.nextStop.name + ' ' + view.nextStop.distance.toFixed(0) + 'm' : '-'} dev=${view.scheduleDeviation.toFixed(0)}s ` +
        `pan=${st.pantograph.toFixed(1)} src=${st.powerSource} bat=${(st.battery * 100).toFixed(0)}% pax=${st.passengers} drv=${d.phase}/${d.reason} score=${sim.line.score.total.toFixed(0)}`,
    );
  }
}
const sc = sim.line.score;
console.log(
  `\nFinished=${view.finished} in ${sim.time.toFixed(0)} s (sim), ${arrivals} stops, distance ${st.odometer.toFixed(0)} m, ` +
    `avg ${((st.odometer / Math.max(1, sim.time)) * 3.6).toFixed(1)} km/h incl. dwell; score ${JSON.stringify(sc)}; wall ${(performance.now() - t0).toFixed(0)} ms`,
);

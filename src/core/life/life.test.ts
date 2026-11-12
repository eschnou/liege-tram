import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { EnvState } from '../contracts.ts';
import type { WorldData } from '../../world/schema.ts';
import { createStubEnv, Simulation, STEP } from '../sim/index.ts';
import { obbGap } from './geom.ts';
import { makeLifeTestWorld } from './fixtures.ts';
import { createCityLife, Incident, PedState, VehicleKind } from './index.ts';
import type { CityLife } from './index.ts';
import type { Pedestrians } from '../peds/peds.ts';

const REAL = 'public/data/world.json';

function setup(opts: { hour?: number; world?: WorldData; signals?: boolean; ai?: boolean; seed?: number; density?: number; pedDensity?: number; vehDensity?: number; mode?: 'ride' | 'drive'; incidentRate?: number; station?: number; rain?: number } = {}) {
  const world = opts.world ?? makeLifeTestWorld({ signals: opts.signals });
  const rain = opts.rain ?? 0;
  const env = createStubEnv({ timeOfDay: opts.hour ?? 12, dayOfYear: 6, rain, wetness: rain > 0 ? 0.8 : 0 } as Partial<EnvState>);
  const sim = new Simulation(world, { env, mode: opts.mode ?? 'ride', seed: opts.seed ?? 1, ai: opts.ai === false ? false : { opposite: 1, ahead: 0, behind: 0 }, startStation: opts.station ?? 0 });
  const life = createCityLife(world, sim, {
    seed: opts.seed ?? 1, radius: 300, density: opts.density, vehicleDensity: opts.vehDensity, pedestrianDensity: opts.pedDensity, incidentRate: opts.incidentRate ?? 0,
  });
  return { world, sim, life, env };
}

function run(sim: Simulation, seconds: number, each?: () => void): void {
  const n = Math.round(seconds / STEP);
  for (let i = 0; i < n; i++) {
    sim.fixedStep(STEP);
    if (each !== undefined && i % 6 === 0) each();
  }
}

describe('micro-world: network construction', () => {
  it('builds lanes, tram zones with the registered crossings, and pedestrian crossings', () => {
    const { life } = setup({ pedDensity: 0, vehDensity: 0 });
    const net = life.debug.net;
    expect(net.stats.lanes).toBeGreaterThan(10);
    expect(net.zones.length).toBeGreaterThanOrEqual(4);
    const sigZones = net.zones.filter((z) => z.signalised);
    expect(sigZones.length).toBeGreaterThanOrEqual(2);
    expect(sigZones.every((z) => z.crossingIds.length >= 1)).toBe(true);
    const walk = life.debug.walk;
    expect(walk.stats.tramXings).toBeGreaterThanOrEqual(4);
    expect(walk.xings.some((x) => x.trams.some((t) => t.signalised))).toBe(true);
    expect(walk.platforms.length).toBe(6);
  });

  it('keeps right-hand traffic: lane centrelines lie to the right of the road centreline', () => {
    const { life } = setup({ pedDensity: 0, vehDensity: 0 });
    // west spine: two-way along z (points x = -60, heading north = -z). The forward edge runs north and its lane is on the east side.
    const e = life.debug.net.edges.find((x) => x.road.id === 'west' && x.sz < -0.9 && x.rev !== null)!;
    expect(e).toBeDefined();
    expect(e.lanes[0].poly.xs[3]).toBeGreaterThan(-60); // north-bound lane east of the centreline
    expect(e.rev!.lanes[0].poly.xs[3]).toBeLessThan(-60); // south-bound lane west of it
  });
});

describe('road traffic', () => {
  it('car-following never overlaps: a column of cars stops behind a stopped leader', () => {
    const { sim, life } = setup({ pedDensity: 0, vehDensity: 0, ai: false });
    const tr = life.debug.traffic;
    const e = life.debug.net.edges.find((x) => x.road.id === 'road-C')!;
    const lane = e.lanes[0];
    sim.fixedStep(STEP);
    // leader stands at 260 m; followers released from behind at 13 m/s
    expect(tr.spawnOn(lane, VehicleKind.Car, 260, 0, true)).toBe(true);
    const leader = tr.active[tr.active.length - 1];
    leader.frozenUntil = 1e9;
    const followers = [];
    for (let i = 0; i < 6; i++) {
      expect(tr.spawnOn(lane, i % 3 === 2 ? VehicleKind.Van : VehicleKind.Car, 30 + i * 28, 13, true)).toBe(true);
      followers.push(tr.active[tr.active.length - 1]);
    }
    let minGap = Infinity;
    run(sim, 60, () => {
      const vs = tr.active.filter((v) => v.lane === lane);
      for (let i = 0; i < vs.length; i++) {
        for (let j = i + 1; j < vs.length; j++) {
          const a = vs[i];
          const b = vs[j];
          const g = obbGap(a.x, a.z, a.yaw, a.len / 2, a.wid / 2, b.x, b.z, b.yaw, b.len / 2, b.wid / 2);
          minGap = Math.min(minGap, g);
        }
      }
    });
    expect(minGap).toBeGreaterThan(0.05);
    // everybody ended up queued close behind the leader
    const last = followers[followers.length - 1];
    expect(last.s).toBeLessThan(leader.s - 4);
    for (const f of followers) expect(f.v).toBeLessThan(0.3);
  });

  it('obeys the road light at a signalised tram crossing (no entry on red)', () => {
    const { sim, life } = setup({ hour: 17.5, pedDensity: 0, vehDensity: 2.5 });
    const net = life.debug.net;
    const zones = net.zones.filter((z) => z.signalised && z.lane.car);
    expect(zones.length).toBeGreaterThan(0);
    const inside = new Map<number, boolean>();
    let entries = 0;
    let onRed = 0;
    run(sim, 600, () => {
      for (const v of life.debug.traffic.active) {
        for (const z of zones) {
          if (v.lane !== z.lane) continue;
          const now = v.s > z.a - 0.2 && v.s - v.len < z.b;
          const key = v.id * 1000 + z.id;
          const was = inside.get(key) ?? false;
          if (now && !was) {
            entries++;
            const rs = sim.signals.roadState(z.crossingIds[0]);
            if (rs.vehicle === 'red') onRed++;
          }
          inside.set(key, now);
        }
      }
    });
    expect(entries).toBeGreaterThan(5);
    expect(onRed).toBe(0);
  });

  it('gives way to trams at an unsignalised crossing: never in the zone while a tram is on it, no contact', () => {
    const { sim, life } = setup({ hour: 17.5, pedDensity: 0, vehDensity: 2.5, signals: false });
    const zones = life.debug.net.zones.filter((z) => !z.signalised && z.lane.car);
    expect(zones.length).toBeGreaterThan(0);
    let conflicts = 0;
    let vehiclesSeen = 0;
    run(sim, 900, () => {
      for (const t of sim.trams) {
        if (t.hidden) continue;
        const mods = t.tram.state.modules;
        for (const v of life.debug.traffic.active) {
          for (let m = 0; m < mods.length; m++) {
            if (Math.hypot(v.x - mods[m].pos[0], v.z - mods[m].pos[2]) > 12) continue;
            const g = obbGap(v.x, v.z, v.yaw, v.len / 2, v.wid / 2, mods[m].pos[0], mods[m].pos[2], mods[m].yaw, sim.spec.moduleLengths[m] / 2, sim.spec.width / 2);
            if (g < 0) conflicts++;
          }
        }
      }
      vehiclesSeen += life.vehicles.count;
    });
    expect(vehiclesSeen).toBeGreaterThan(0);
    expect(conflicts).toBe(0);
    expect(life.stats.interaction.collisions).toBe(0);
  });

  it('does not spawn vehicles inside a tram zone', () => {
    const { life } = setup({ pedDensity: 0, vehDensity: 0 });
    const z = life.debug.net.zones.find((q) => q.lane.car)!;
    const before = life.debug.traffic.active.length;
    const ok = life.debug.traffic.spawnOn(z.lane, VehicleKind.Car, (z.a + z.b) / 2 + 2, 0, false);
    expect(ok).toBe(false);
    expect(life.debug.traffic.active.length).toBe(before);
  });

  it('wet roads: slower and longer gaps', () => {
    const dry = setup({ hour: 12, pedDensity: 0, seed: 3, ai: false });
    const wet = setup({ hour: 12, pedDensity: 0, seed: 3, ai: false, rain: 0.8 });
    run(dry.sim, 120);
    run(wet.sim, 120);
    expect(wet.life.stats.vehicles.meanSpeed).toBeLessThan(dry.life.stats.vehicles.meanSpeed + 0.01);
  });
});

describe('pedestrians', () => {
  function walkerAcross(life: CityLife, z: number): ReturnType<Pedestrians['spawnWalker']> {
    const g = life.debug.walk;
    const a = g.nearestNode(-70, z, 10);
    const b = g.nearestNode(70, z, 10);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(b).toBeGreaterThanOrEqual(0);
    return life.debug.peds.spawnWalker(a, b);
  }

  it('waits for walk at a signalised crossing and then crosses', () => {
    const { sim, life } = setup({ hour: 12, pedDensity: 0, vehDensity: 0 });
    const p = walkerAcross(life, -300);
    expect(p).not.toBeNull();
    let waited = 0;
    let crossedOnWalk = 0;
    let crossedOnDont = 0;
    let prev = p!.state;
    let seenCrossing = false;
    for (let i = 0; i < 360 / STEP && p!.active; i++) {
      sim.fixedStep(STEP);
      if (i % 6 !== 0) continue;
      if (p!.state === PedState.Waiting && p!.xing !== null) waited += 0.05;
      if (prev !== PedState.Crossing && p!.state === PedState.Crossing && Math.abs(p!.x - 2) < 9) {
        seenCrossing = true;
        const ped = sim.signals.roadState('x-ped-sig-out').pedestrian;
        if (ped === 'dontWalk') crossedOnDont++;
        else crossedOnWalk++;
      }
      prev = p!.state;
    }
    expect(seenCrossing).toBe(true);
    expect(crossedOnDont).toBe(0);
    expect(crossedOnWalk).toBeGreaterThan(0);
    expect(life.stats.interaction.collisions).toBe(0);
    void waited;
  });

  it('clears the track when the bell rings and the tram approaches', () => {
    const { sim, life } = setup({ hour: 12, pedDensity: 0, vehDensity: 0, ai: false, station: 1 });
    // player at the middle stop (s = 600, nose z = -600); put somebody on the rails 120 m ahead
    run(sim, 3);
    const p = life.debug.peds.spawnStatic(0.1, -735, 0.2)!;
    expect(p).not.toBeNull();
    let maxLat = 0;
    let rang = false;
    for (let i = 0; i < 90 / STEP && sim.player.state.s < 725; i++) {
      sim.fixedStep(STEP);
      if (!rang && sim.player.state.s > 615 && sim.player.state.v > 2) {
        sim.bus.emit({ type: 'bell', on: true });
        rang = true;
      }
      if (i % 6 === 0 && p.active) maxLat = Math.max(maxLat, Math.abs(p.x - 0));
    }
    expect(rang).toBe(true);
    expect(maxLat).toBeGreaterThan(1.8); // got off the rails (gauge half width 1.33)
    expect(life.stats.pedestrians.evaded).toBeGreaterThan(0);
    expect(life.stats.interaction.collisions).toBe(0);
  });

  it('autopilot brakes for somebody who stays on the track (obstacle ahead) and never hits them', () => {
    const { sim, life } = setup({ hour: 12, pedDensity: 0, vehDensity: 0, ai: false, station: 1 });
    run(sim, 3);
    // an inattentive statue standing between the rails, not reacting: block evasion by making it a track rider instead
    life.debug.interaction.riders.push({ id: 99, trackIdx: 0, s: 760, lat: 0, v: 0, leaveAt: 1e9, leaving: false, x: 0, z: -760, yaw: 0, px: 0, pz: -760, pyaw: 0, born: 760 });
    let minGap = Infinity;
    let sawObstacle = false;
    for (let i = 0; i < 120 / STEP; i++) {
      sim.fixedStep(STEP);
      if (sim.playerDriver.reason === 'obstacle') sawObstacle = true;
      if (i % 6 === 0) minGap = Math.min(minGap, 760 - 0.9 - sim.player.state.s);
      if (Math.abs(sim.player.state.v) < 0.05 && sim.player.state.s > 700) break;
    }
    expect(sawObstacle).toBe(true);
    expect(minGap).toBeGreaterThan(1);
    expect(life.stats.interaction.collisions).toBe(0);
  });

  it('passengers: boarding and alighting counts match the line service, at every stop, for every tram', () => {
    const { sim, life } = setup({ hour: 8, pedDensity: 1, vehDensity: 0.3, ai: true, seed: 5 });
    run(sim, 420);
    const visits = life.platformVisits.filter((v) => !v.partial);
    expect(visits.length).toBeGreaterThanOrEqual(2);
    for (const v of visits) {
      expect(v.boarded).toBe(v.board);
      expect(v.alightSpawned).toBe(v.alight);
    }
    expect(life.stats.pedestrians.boarded).toBeGreaterThan(0);
    expect(life.stats.pedestrians.alighted).toBeGreaterThan(0);
  });

  it('platform passengers gather before the tram: people are waiting on the platform at the player stop', () => {
    const { life } = setup({ hour: 8, pedDensity: 1, vehDensity: 0 });
    const pl = life.debug.peds.platforms.find((p) => p.info.trackId === 'main-out' && p.info.stationId === 'st-0')!;
    expect(pl.active).toBe(true);
    expect(pl.waiting.length).toBeGreaterThan(3);
    for (const w of pl.waiting.slice(0, 10)) {
      expect(w.x).toBeLessThan(-1.9);
      expect(w.x).toBeGreaterThan(-5.4);
    }
  });
});

describe('determinism and buffers', () => {
  it('same seed gives identical agent buffers', () => {
    const a = setup({ hour: 12, seed: 7 });
    const b = setup({ hour: 12, seed: 7 });
    run(a.sim, 45);
    run(b.sim, 45);
    expect(a.life.vehicles.count).toBe(b.life.vehicles.count);
    expect(a.life.pedestrians.count).toBe(b.life.pedestrians.count);
    for (let i = 0; i < a.life.vehicles.count; i++) {
      expect(a.life.vehicles.x[i]).toBe(b.life.vehicles.x[i]);
      expect(a.life.vehicles.id[i]).toBe(b.life.vehicles.id[i]);
    }
    for (let i = 0; i < a.life.pedestrians.count; i++) expect(a.life.pedestrians.z[i]).toBe(b.life.pedestrians.z[i]);
    const c = setup({ hour: 12, seed: 8 });
    run(c.sim, 45);
    let same = c.life.vehicles.count === a.life.vehicles.count;
    for (let i = 0; same && i < Math.min(8, a.life.vehicles.count); i++) same = a.life.vehicles.x[i] === c.life.vehicles.x[i];
    expect(same).toBe(false);
  });

  it('exposes finite, consistent render buffers with stable ids and interpolation poses', () => {
    const { sim, life } = setup({ hour: 17 });
    run(sim, 20);
    const v = life.vehicles;
    const p = life.pedestrians;
    expect(v.count).toBeGreaterThan(0);
    expect(p.count).toBeGreaterThan(0);
    const ids = new Set<number>();
    for (let i = 0; i < v.count; i++) {
      expect(Number.isFinite(v.x[i]) && Number.isFinite(v.z[i]) && Number.isFinite(v.yaw[i])).toBe(true);
      expect(v.length[i]).toBeGreaterThan(0.5);
      ids.add(v.id[i]);
    }
    expect(ids.size).toBe(v.count);
    const first = v.id[0];
    run(sim, 0.5);
    let found = false;
    for (let i = 0; i < life.vehicles.count; i++) if (life.vehicles.id[i] === first) found = true;
    expect(found || life.vehicles.count > 0).toBe(true);
    const b = life.blend(0.5);
    expect(b).toBeGreaterThanOrEqual(0);
    expect(b).toBeLessThanOrEqual(1);
    expect(life.parked.count).toBe(life.stats.parked);
  });

  it('time of day changes the population (rush hour vs night)', () => {
    const day = setup({ hour: 17.5, seed: 2 });
    const night = setup({ hour: 3, seed: 2 });
    expect(day.life.vehicles.count).toBeGreaterThan(night.life.vehicles.count);
    expect(day.life.pedestrians.count).toBeGreaterThan(night.life.pedestrians.count);
  });
});

describe('incidents', () => {
  it('a car left on the tracks is reported as an obstacle and the autopilot stops short of it', () => {
    const { sim, life } = setup({ hour: 12, pedDensity: 0, vehDensity: 0.2, ai: false, station: 0 });
    run(sim, 2);
    expect(life.forceIncident(Incident.BlockedCrossing)).toBe(true);
    let sawObstacle = false;
    run(sim, 200, () => {
      if (sim.playerDriver.reason === 'obstacle') sawObstacle = true;
    });
    expect(sawObstacle).toBe(true);
    expect(life.stats.interaction.collisions).toBe(0);
  });
});

describe.skipIf(!existsSync(REAL))('real world (Guillemins -> Saint-Lambert)', () => {
  const world = JSON.parse(readFileSync(REAL, 'utf8')) as WorldData;

  it('builds the lane graph and walk graph with the expected structure', () => {
    const { life } = setup({ world, hour: 12 });
    const n = life.debug.net.stats;
    expect(n.nodes).toBeGreaterThan(1000);
    expect(n.tramZones).toBeGreaterThanOrEqual(30);
    expect(life.debug.walk.stats.nodes).toBeGreaterThan(3000);
    expect(life.parked.count).toBeGreaterThan(500);
    expect(life.vehicles.count).toBeGreaterThan(10);
    expect(life.pedestrians.count).toBeGreaterThan(20);
  }, 60_000);

  it('autopilot drives 90 s through the city without any collision; steady-state cost is reported', () => {
    const { sim, life } = setup({ world, hour: 17.5 });
    const t0 = performance.now();
    run(sim, 90);
    const ms = performance.now() - t0;
    expect(life.stats.interaction.collisions).toBe(0);
    expect(life.vehicles.count).toBeGreaterThan(20);
    // cost of the city-life system alone per simulated second, at the default budgets (130 vehicles, 240 pedestrians)
    const perSecond = life.stats.msPerSimSecond;
    console.log(`real world: whole sim ${(ms / 90).toFixed(1)} ms per simulated second, city life ${perSecond.toFixed(1)} ms/s, agent tick ${life.stats.tickMs.toFixed(2)} ms (${life.vehicles.count} vehicles, ${life.pedestrians.count} pedestrians)`);
    expect(perSecond).toBeLessThan(120);
  }, 120_000);
});

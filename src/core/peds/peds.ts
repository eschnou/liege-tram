/**
 * Pedestrian simulation: walkers on the walk graph with purposeful routes, groups, crossings (signals, gaps, trams),
 * reactions to the tram (bell, approach), and passengers at tram platforms and bus stops consistent with the line service.
 */
import type { Simulation } from '../sim/index.ts';
import { exchangeDuration } from '../line/passengers.ts';
import { DynGrid } from '../life/grid.ts';
import { hyp, pointInPolygon, wrapAngle } from '../life/geom.ts';
import { Rng } from '../life/rng.ts';
import { nightlifeFactor, pedFactor } from '../life/density.ts';
import type { LifeEnv, TramView } from '../life/types.ts';
import type { Vehicle } from '../traffic/vehicle.ts';
import { Light } from '../traffic/types.ts';
import type { BusStop, Node } from '../traffic/types.ts';
import { Router } from './astar.ts';
import { EdgeKind } from './network.ts';
import type { WalkGraph, WEdge, Xing, PlatformInfo } from './network.ts';
import { PATH_CAP, Ped, PedFlag, PedKind, PedState, Purpose, strideLength } from './ped.ts';
import { PlatformRT } from './platform.ts';
import type { Exchange } from './platform.ts';

export interface PedOptions {
  radius: number;
  maxPeds: number;
  density: number;
  seed: number;
}

export interface PedStats {
  active: number;
  target: number;
  spawned: number;
  despawned: number;
  waitingPlatform: number;
  boarded: number;
  alighted: number;
  crossing: number;
  waitingAtKerb: number;
  evaded: number;
  bellReactions: number;
  routeFail: number;
}

const HALF_GAUGE = 2.65 / 2;

export class Pedestrians {
  readonly graph: WalkGraph;
  readonly opts: PedOptions;
  readonly pool: Ped[] = [];
  readonly active: Ped[] = [];
  readonly platforms: PlatformRT[] = [];
  readonly stats: PedStats = {
    active: 0, target: 0, spawned: 0, despawned: 0, waitingPlatform: 0, boarded: 0, alighted: 0, crossing: 0, waitingAtKerb: 0, evaded: 0,
    bellReactions: 0, routeFail: 0,
  };
  /** crossing id -> pedestrians present (waiting, approaching or on it) this tick; consulted via `crossingActive` */
  readonly activity = new Map<string, number>();
  trams: readonly TramView[] = [];
  readonly grid: DynGrid;

  private readonly sim: Simulation;
  private readonly rng: Rng;
  private readonly router: Router;
  private free: Ped[] = [];
  private env: LifeEnv = { time: 0, focusX: 0, focusZ: 0, timeOfDay: 12, weekday: 2, rain: 0, wetness: 0, daylight: 1, fog: 0, snow: 0, streetLights: false };
  private nextId = 1;
  private t = 0;
  private spawnBudget = 0;
  private targetCount = 0;
  private localW = 1;
  private localTimer = 0;
  private vehicles: readonly Vehicle[] = [];
  private readonly vgrid = new DynGrid(20, 512);
  private readonly tmpPath = new Int32Array(PATH_CAP);
  private platformsReady = false;
  private warm = false;
  readonly busWait = new Map<number, Ped[]>();
  private readonly busServed = new Map<number, number>();
  private readonly tramByIdx = new Map<number, TramView>();

  constructor(graph: WalkGraph, sim: Simulation, opts: PedOptions) {
    this.graph = graph;
    this.sim = sim;
    this.opts = opts;
    this.rng = new Rng(opts.seed ^ 0x9ed5);
    this.router = new Router(graph);
    const cap = opts.maxPeds + 24;
    this.grid = new DynGrid(12, cap);
    for (let i = 0; i < cap; i++) {
      const p = new Ped();
      this.pool.push(p);
      this.free.push(p);
    }
    for (const info of graph.platforms) this.platforms.push(new PlatformRT(info));
    // stop index / importance from the line model
    for (const pl of this.platforms) {
      const stops = sim.stops.get(pl.info.trackId);
      if (stops === undefined) continue;
      const st = stops.find((s) => s.id === pl.info.stationId && Math.abs(s.s - pl.info.stopS) < 1);
      if (st !== undefined) {
        pl.stopIndex = st.index;
        pl.importance = st.importance;
      }
    }
    this.platformsReady = true;
  }

  reset(): void {
    for (const p of this.active) this.drop(p, false);
    for (const p of this.pool) p.active = false;
    this.active.length = 0;
    this.free = this.pool.slice();
    for (const pl of this.platforms) {
      pl.waiting.length = 0;
      pl.exchange = null;
      pl.active = false;
      pl.lastDepart = -200;
      pl.visits.length = 0;
    }
    this.busWait.clear();
    this.busServed.clear();
    this.warm = false;
    this.nextId = 1;
    const st = this.stats;
    st.spawned = st.despawned = st.boarded = st.alighted = st.evaded = st.bellReactions = st.routeFail = 0;
    for (const x of this.graph.xings) x.presence = 0;
    for (const z of this.graph.net.pedZones) {
      z.occ = 0;
      z.waiting = 0;
    }
  }

  /** Is anybody at / approaching this (registered) tram crossing? Consulted by `sim.crossingActivity`. */
  crossingActive(id: string): boolean {
    return (this.activity.get(id) ?? 0) > 0;
  }

  // ───────────────────────── tick ─────────────────────────

  tick(dt: number, env: LifeEnv, trams: readonly TramView[], vehicles: readonly Vehicle[]): void {
    this.env = env;
    this.t = env.time;
    this.trams = trams;
    this.vehicles = vehicles;
    this.tramByIdx.clear();
    for (const tv of trams) this.tramByIdx.set(tv.index, tv);
    this.vgrid.clear();
    for (let i = 0; i < vehicles.length; i++) this.vgrid.add(i, vehicles[i].x, vehicles[i].z);
    for (const k of this.activity.keys()) this.activity.set(k, 0);

    this.updatePlatforms(dt);
    this.updateBusStops(dt);
    this.population(dt);

    const act = this.active;
    for (let i = act.length - 1; i >= 0; i--) {
      const p = act[i];
      if (p.active) {
        p.copyPrev();
        this.updatePed(p, dt);
      }
      if (!p.active) {
        act[i] = act[act.length - 1];
        act.pop();
        this.free.push(p);
      }
    }
    this.grid.clear();
    for (let i = 0; i < act.length; i++) this.grid.add(i, act[i].x, act[i].z);
    const st = this.stats;
    st.active = act.length;
    let wp = 0;
    let cr = 0;
    let kw = 0;
    for (const p of act) {
      if (p.state === PedState.Crossing) cr++;
      else if (p.state === PedState.Waiting) {
        if (p.platform !== null && !p.xing) wp++;
        else if (p.xing !== null) kw++;
      }
    }
    st.waitingPlatform = wp;
    st.crossing = cr;
    st.waitingAtKerb = kw;
  }

  // ───────────────────────── population ─────────────────────────

  private allocate(): Ped | null {
    const p = this.free.pop();
    if (p === undefined) return null;
    p.active = true;
    p.id = this.nextId++;
    p.state = PedState.Walking;
    p.flags = 0;
    p.speed = 0;
    p.phase = this.rng.next();
    p.edge = -1;
    p.dir = 1;
    p.s = 0;
    p.lat = 0;
    p.pn = 0;
    p.pi = 0;
    p.free = false;
    p.purpose = Purpose.Wander;
    p.timer = 0;
    p.destNode = -1;
    p.hasSpot = false;
    p.platform = null;
    p.stop = null;
    p.leader = null;
    p.leaderId = 0;
    p.along = 0;
    p.side = 0;
    p.xing = null;
    p.xingChain = -1;
    p.committed = false;
    p.evading = false;
    p.reactUntil = 0;
    p.hitUntil = 0;
    p.boardAt = 0;
    p.boarding = false;
    p.boardEx = null;
    p.ride = 0;
    p.born = this.t;
    p.stuck = 0;
    p.script = false;
    p.waitSince = 0;
    p.seed = this.rng.u32();
    this.active.push(p);
    this.stats.spawned++;
    return p;
  }

  private drop(p: Ped, recycle: boolean): void {
    if (p.committed) this.uncommit(p);
    if (p.boarding && p.boardEx !== null) {
      // removed while still due to board (despawned, reassigned): it is counted as aboard so the exchange stays consistent
      const ex = p.boardEx;
      const bi = ex.boarders.indexOf(p);
      if (bi >= 0) ex.boarders.splice(bi, 1);
      ex.boardedVirtual++;
      this.stats.boarded++;
    } else if (p.boardEx !== null) {
      const bi = p.boardEx.boarders.indexOf(p);
      if (bi >= 0) p.boardEx.boarders.splice(bi, 1);
    }
    p.boardEx = null;
    if (p.platform !== null) {
      const i = p.platform.waiting.indexOf(p);
      if (i >= 0) p.platform.waiting.splice(i, 1);
      p.platform = null;
    }
    if (p.stop !== null) {
      const l = this.busWait.get(p.stop.id);
      if (l !== undefined) {
        const i = l.indexOf(p);
        if (i >= 0) l.splice(i, 1);
      }
    }
    p.active = false;
    if (recycle) this.stats.despawned++;
  }

  /** Stop being a member of a platform queue. */
  private unplatform(p: Ped): void {
    const pl = p.platform;
    if (pl === null) return;
    const i = pl.waiting.indexOf(p);
    if (i >= 0) pl.waiting.splice(i, 1);
    p.platform = null;
  }

  /** Remove a pedestrian now (swap-pop is handled by the caller loop through `active=false`). */
  private kill(p: Ped): void {
    this.drop(p, true);
  }

  private population(dt: number): void {
    const env = this.env;
    const R = this.opts.radius;
    this.localTimer -= dt;
    if (this.localTimer <= 0) {
      this.localTimer = 8;
      // average richness of the graph around the focus
      let sum = 0;
      let n = 0;
      for (let i = 0; i < 24; i++) {
        const a = this.rng.range(0, Math.PI * 2);
        const r = R * Math.sqrt(this.rng.next()) * 0.9;
        const id = this.graph.nearestNode(env.focusX + Math.cos(a) * r, env.focusZ + Math.sin(a) * r, 30);
        if (id >= 0) {
          sum += this.graph.nodes[id].w;
          n++;
        }
      }
      this.localW = n > 0 ? Math.max(0.35, sum / n) : 0.5;
    }
    const factor = pedFactor(env.timeOfDay, env.weekday);
    const night = nightlifeFactor(env.timeOfDay, env.weekday);
    const rainF = 1 - 0.5 * Math.min(1, env.rain * 1.3);
    this.targetCount = Math.min(this.opts.maxPeds, Math.round(this.opts.maxPeds * this.opts.density * (0.12 + 0.55 * factor + 0.25 * night) * (0.5 + 0.5 * Math.min(1.6, this.localW)) * rainF));
    // despawn far or finished pedestrians
    for (const p of this.active) {
      if (!p.active) continue;
      const d = hyp(p.x - env.focusX, p.z - env.focusZ);
      if (d > R * 1.1 && !p.committed && !p.boarding && p.platform === null && p.purpose !== Purpose.Platform && !p.script) this.kill(p);
    }
    // keep the active list consistent (kill() flips flags; compaction happens in the update loop)
    this.spawnBudget += dt * 2.2;
    let n = 0;
    const platformShare = this.stats.waitingPlatform;
    while (this.active.length - platformShare < this.targetCount && this.spawnBudget >= 1 && n++ < 4) {
      this.spawnBudget -= 1;
      this.spawnGroup(!this.warm);
    }
    if (this.spawnBudget > 3) this.spawnBudget = 3;
    // too many: let the farthest leave towards the edge
    if (this.active.length - platformShare > this.targetCount + 8) {
      let far: Ped | null = null;
      let fd = R * 0.6;
      for (const p of this.active) {
        if (!p.active || p.committed || p.platform !== null || p.leader !== null || p.script || p.state === PedState.Alighting || p.purpose === Purpose.Alight) continue;
        const d = hyp(p.x - env.focusX, p.z - env.focusZ);
        if (d > fd) {
          fd = d;
          far = p;
        }
      }
      if (far !== null) this.kill(far);
    }
    this.warm = true;
  }

  /** Populate the disc at start-up. */
  warmup(env: LifeEnv, trams: readonly TramView[], vehicles: readonly Vehicle[]): void {
    this.env = env;
    this.t = env.time;
    this.trams = trams;
    this.vehicles = vehicles;
    this.localTimer = 0;
    const factor = pedFactor(env.timeOfDay, env.weekday);
    this.targetCount = Math.min(this.opts.maxPeds, Math.round(this.opts.maxPeds * this.opts.density * (0.12 + 0.55 * factor)));
    this.warm = false;
    for (let i = 0; i < this.targetCount && this.active.length < this.targetCount; i++) this.spawnGroup(true);
    this.warm = true;
    // platforms get their crowd immediately
    this.updatePlatforms(0.05, true);
  }

  private pickNode(anywhere: boolean): number {
    const env = this.env;
    const R = this.opts.radius;
    const rng = this.rng;
    for (let tries = 0; tries < 14; tries++) {
      const a = rng.range(0, Math.PI * 2);
      const r = anywhere ? R * Math.sqrt(rng.next()) * 0.95 : R * rng.range(0.84, 0.97);
      const x = env.focusX + Math.cos(a) * r;
      const z = env.focusZ + Math.sin(a) * r;
      const id = this.graph.nearestNode(x, z, 22);
      if (id < 0) continue;
      const n = this.graph.nodes[id];
      if (rng.next() * 2.4 > n.w) continue;
      if (anywhere && hyp(n.x - env.focusX, n.z - env.focusZ) < 8) continue;
      if (this.nearTrack(n.x, n.z, 2.4)) continue;
      if (this.graph.tracks.nearest(n.x, n.z, 6) !== null && !anywhere) continue;
      return id;
    }
    return -1;
  }

  private nearTrack(x: number, z: number, d: number): boolean {
    const h = this.graph.tracks.nearest(x, z, d);
    return h !== null;
  }

  private spawnGroup(anywhere: boolean): boolean {
    const rng = this.rng;
    const nodeId = this.pickNode(anywhere);
    if (nodeId < 0) return false;
    const node = this.graph.nodes[nodeId];
    const env = this.env;
    const day = env.daylight > 0.25;
    const night = nightlifeFactor(env.timeOfDay, env.weekday);
    const rain = env.rain > 0.12;
    let kinds: number[];
    const u = rng.next();
    if (node.park && day && u < 0.26) kinds = [PedKind.Jogger];
    else if (node.park && day && u < 0.38) kinds = [PedKind.DogWalker];
    else if (night > 0.3 && node.night > 0.2 && u < 0.6) {
      const m = 3 + rng.int(3);
      kinds = new Array<number>(m).fill(PedKind.Student);
    } else if (node.hub > 0.3 && u < 0.1) kinds = [PedKind.Suitcase];
    else if (node.hub > 0.3 && u < 0.13) kinds = [PedKind.Wheelchair];
    else if (u < 0.027) kinds = [PedKind.Pram];
    else {
      const g = rng.next();
      if (g < 0.5) kinds = [rng.chance(0.14) ? PedKind.Elderly : PedKind.Adult];
      else if (g < 0.74) kinds = [PedKind.Adult, PedKind.Adult];
      else if (g < 0.86) kinds = rng.chance(0.3) ? [PedKind.Adult, PedKind.Child, PedKind.Child] : [PedKind.Adult, PedKind.Child];
      else if (g < 0.92) kinds = [PedKind.Elderly, PedKind.Elderly];
      else kinds = [PedKind.Adult, PedKind.Adult, PedKind.Adult];
    }
    if (this.free.length < kinds.length + 2) return false;
    let leader: Ped | null = null;
    const hurryRain = rain ? 1.22 : 1;
    for (let i = 0; i < kinds.length; i++) {
      const p = this.allocate();
      if (p === null) break;
      const kind = kinds[i];
      p.kind = kind;
      this.initKind(p, kind);
      if (rain && rng.chance(0.65)) p.flags |= PedFlag.Umbrella;
      p.vmax *= hurryRain;
      p.edge = -1;
      if (i === 0) {
        leader = p;
        this.placeOnNode(p, nodeId);
        this.assignRoute(p, nodeId, true);
        if (kinds.length === 1) p.flags |= PedFlag.Alone;
      } else {
        p.leader = leader;
        p.leaderId = leader!.id;
        p.side = i % 2 === 1 ? 0.75 : -0.75;
        p.along = 0.2 * i;
        p.vmax = leader!.vmax;
        p.purpose = leader!.purpose;
        p.edge = leader!.edge;
        p.dir = leader!.dir;
        p.s = leader!.s;
        p.lat = leader!.lat + p.side;
        this.syncXY(p);
      }
    }
    return true;
  }

  private initKind(p: Ped, kind: number): void {
    const rng = this.rng;
    p.kind = kind;
    p.attention = rng.chance(0.18) ? 0.15 : 0.5 + 0.5 * rng.next();
    p.daring = rng.next() < 0.14 ? 0.8 + 0.2 * rng.next() : rng.next() * 0.5;
    p.hurry = 1;
    switch (kind) {
      case PedKind.Child:
        p.vmax = rng.range(1.0, 1.25);
        p.attention = 0.3;
        break;
      case PedKind.Elderly:
        p.vmax = rng.range(0.9, 1.1);
        p.daring *= 0.3;
        break;
      case PedKind.Jogger:
        p.vmax = rng.range(2.5, 3.3);
        p.flags |= PedFlag.Headphones;
        p.attention = Math.min(p.attention, 0.35);
        break;
      case PedKind.DogWalker:
        p.vmax = rng.range(1.05, 1.3);
        break;
      case PedKind.Pram:
        p.vmax = rng.range(1.1, 1.35);
        p.daring *= 0.4;
        break;
      case PedKind.Wheelchair:
        p.vmax = rng.range(0.95, 1.2);
        p.daring = 0;
        break;
      case PedKind.Suitcase:
        p.vmax = rng.range(1.2, 1.5);
        break;
      case PedKind.Student:
        p.vmax = rng.range(1.2, 1.5);
        p.attention = Math.min(p.attention, 0.4);
        p.daring = Math.max(p.daring, 0.5);
        if (rng.chance(0.5)) p.flags |= PedFlag.Phone;
        break;
      default:
        p.vmax = rng.range(1.15, 1.7);
        if (rng.chance(0.22)) p.flags |= PedFlag.Phone;
        if (rng.chance(0.22)) p.flags |= PedFlag.Headphones;
        if (rng.chance(0.3)) p.flags |= PedFlag.Bag;
    }
    if ((p.flags & (PedFlag.Phone | PedFlag.Headphones)) !== 0) p.attention = Math.min(p.attention, 0.3);
    p.lat = rng.range(-0.6, 0.6);
  }

  private placeOnNode(p: Ped, nodeId: number): void {
    const n = this.graph.nodes[nodeId];
    p.x = n.x;
    p.z = n.z;
    p.px = n.x;
    p.pz = n.z;
    p.edge = -1;
    p.free = false;
    p.destNode = nodeId;
    p.pn = 0;
    p.pi = 0;
  }

  // ───────────────────────── routing ─────────────────────────

  private chooseDestination(p: Ped, from: number): number {
    const g = this.graph;
    const rng = this.rng;
    const env = this.env;
    const fn = g.nodes[from];
    const factor = pedFactor(env.timeOfDay, env.weekday);
    void factor;
    const kind = p.kind;
    let purpose: number;
    if (kind === PedKind.Jogger) purpose = Purpose.Park;
    else if (kind === PedKind.Wheelchair || kind === PedKind.Suitcase) purpose = rng.chance(0.7) ? Purpose.Platform : Purpose.Wander;
    else {
      const r = rng.next();
      const hub = fn.hub;
      if (r < 0.1 + 0.18 * hub) purpose = Purpose.Platform;
      else if (r < 0.16 + 0.2 * hub) purpose = Purpose.BusStop;
      else if (r < 0.46) purpose = Purpose.Shop;
      else if (r < 0.6 && g.parkNodes.length > 0) purpose = Purpose.Park;
      else if (r < 0.78) purpose = Purpose.Wander;
      else purpose = Purpose.Leave;
    }
    if (p.leader === null && p.kind === PedKind.Student && fn.night > 0.1) purpose = Purpose.Wander;
    p.purpose = purpose;
    this.unplatform(p);
    p.stop = null;
    let dest = -1;
    const near = (list: readonly number[], minD: number, maxD: number): number => {
      let best = -1;
      let bd = Infinity;
      for (let i = 0; i < 7 && list.length > 0; i++) {
        const id = list[rng.int(list.length)];
        const n = g.nodes[id];
        const d = hyp(n.x - fn.x, n.z - fn.z);
        if (d < minD || d > maxD) continue;
        if (hyp(n.x - env.focusX, n.z - env.focusZ) > this.opts.radius * 1.05) continue;
        const score = Math.abs(d - (minD + maxD) / 2);
        if (score < bd) {
          bd = score;
          best = id;
        }
      }
      return best;
    };
    switch (purpose) {
      case Purpose.Platform: {
        const cands: PlatformRT[] = [];
        for (const pl of this.platforms) {
          if (pl.info.accessNode < 0) continue;
          const d = hyp(pl.info.cx - fn.x, pl.info.cz - fn.z);
          if (d < 400 && d > 8) cands.push(pl);
        }
        if (cands.length === 0) {
          purpose = Purpose.Wander;
          p.purpose = purpose;
          break;
        }
        const pl = cands[rng.int(cands.length)];
        p.platform = pl;
        dest = pl.info.accessNode;
        break;
      }
      case Purpose.BusStop: {
        const bs = this.graph.net.busStops;
        let best: BusStop | null = null;
        let bd = 320;
        for (let i = 0; i < 6 && bs.length > 0; i++) {
          const b = bs[rng.int(bs.length)];
          const d = hyp(b.x - fn.x, b.z - fn.z);
          if (d < bd && d > 15 && hyp(b.x - env.focusX, b.z - env.focusZ) < this.opts.radius) {
            bd = d;
            best = b;
          }
        }
        if (best === null) {
          purpose = Purpose.Wander;
          p.purpose = purpose;
          break;
        }
        p.stop = best;
        dest = g.nearestNode(best.x, best.z, 25);
        break;
      }
      case Purpose.Shop:
        dest = near(g.shopNodes, 30, 260);
        if (dest < 0) {
          purpose = Purpose.Wander;
          p.purpose = purpose;
        }
        break;
      case Purpose.Park:
        dest = near(g.parkNodes, 40, 300);
        if (dest < 0) {
          purpose = Purpose.Wander;
          p.purpose = purpose;
        }
        break;
    }
    if (purpose === Purpose.Leave) {
      // far side: a node near the edge of the disc, away from where we are
      for (let i = 0; i < 8 && dest < 0; i++) {
        const a = rng.range(0, Math.PI * 2);
        const id = g.nearestNode(env.focusX + Math.cos(a) * this.opts.radius * 1.02, env.focusZ + Math.sin(a) * this.opts.radius * 1.02, 40);
        if (id >= 0 && hyp(g.nodes[id].x - fn.x, g.nodes[id].z - fn.z) > 120) dest = id;
      }
    }
    if (dest < 0 || purpose === Purpose.Wander) {
      let best = -1;
      for (let i = 0; i < 7; i++) {
        const a = rng.range(0, Math.PI * 2);
        const r = rng.range(70, 280);
        const id = g.nearestNode(fn.x + Math.cos(a) * r, fn.z + Math.sin(a) * r, 40);
        if (id >= 0 && hyp(g.nodes[id].x - env.focusX, g.nodes[id].z - env.focusZ) < this.opts.radius * 1.05) {
          best = id;
          break;
        }
      }
      dest = best;
      if (p.purpose === Purpose.Wander && dest < 0) p.purpose = Purpose.Leave;
    }
    return dest;
  }

  /** Choose a destination from `fromNode` and compute the path. */
  private assignRoute(p: Ped, fromNode: number, spawn: boolean): boolean {
    for (let attempt = 0; attempt < 3; attempt++) {
      const dest = this.chooseDestination(p, fromNode);
      if (dest < 0 || dest === fromNode) continue;
      const n = this.router.route(fromNode, dest, p.path);
      if (n > 0) {
        p.pn = n;
        p.pi = 0;
        p.destNode = dest;
        this.enterEdge(p, 0);
        if (spawn) this.syncXY(p);
        return true;
      }
      this.stats.routeFail++;
    }
    // random walk fallback
    const node = this.graph.nodes[fromNode];
    if (node.edges.length > 0) {
      const eid = node.edges[this.rng.int(node.edges.length)];
      const e = this.graph.edges[eid];
      p.path[0] = (eid << 1) | (e.a === fromNode ? 0 : 1);
      p.pn = 1;
      p.pi = 0;
      p.purpose = Purpose.Leave;
      p.destNode = -1;
      this.enterEdge(p, 0);
      return true;
    }
    this.kill(p);
    return false;
  }

  private enterEdge(p: Ped, idx: number): void {
    const ref = p.path[idx];
    p.edge = ref >> 1;
    p.dir = (ref & 1) === 0 ? 1 : -1;
    p.s = 0;
    p.pi = idx;
    p.free = false;
    const e = this.graph.edges[p.edge];
    const lim = Math.max(0.2, e.width / 2 - 0.45);
    if (e.kind === EdgeKind.Plaza) p.lat = this.rng.range(-lim * 1.6, lim * 1.6);
    else p.lat = Math.max(-lim, Math.min(lim, p.lat));
  }

  // ───────────────────────── per-pedestrian update ─────────────────────────

  private syncXY(p: Ped): void {
    if (p.edge < 0) return;
    const e = this.graph.edges[p.edge];
    const u = p.dir > 0 ? p.s : e.len - p.s;
    const pose = this.pose;
    e.poly.at(u < 0 ? 0 : u > e.len ? e.len : u, pose);
    const tx = pose.tx * p.dir;
    const tz = pose.tz * p.dir;
    // right normal of travel direction (-tz, tx)
    p.x = pose.x + -tz * p.lat;
    p.z = pose.z + tx * p.lat;
    // somebody walking or waiting at a kerb (not crossing, not boarding) never stands in the swept body of a passing tram, whatever the
    // lateral offset inherited from the previous edge was (platform edges, access paths and kerbs run right beside the rails)
    if ((p.state === PedState.Walking || p.state === PedState.Waiting) && !p.committed) {
      const h = this.graph.tracks.nearest(p.x, p.z, KEEP_OUT);
      if (h !== null && h.dist > 1e-3) {
        const k = KEEP_OUT / h.dist;
        p.x = h.x + (p.x - h.x) * k;
        p.z = h.z + (p.z - h.z) * k;
      }
    }
    const yaw = Math.atan2(-tx, -tz);
    p.yaw = p.speed > 0.05 || p.state === PedState.Walking ? p.yaw + wrapAngle(yaw - p.yaw) * 0.35 : p.yaw;
  }
  private readonly pose = { x: 0, z: 0, tx: 0, tz: -1 };

  private updatePed(p: Ped, dt: number): void {
    const t = this.t;
    if (p.hitUntil > t) {
      p.state = PedState.Stumbling;
      p.speed = 0;
      return;
    }
    if (p.state === PedState.Stumbling) {
      p.state = PedState.Walking;
      this.reattach(p);
      if (!p.active) return;
    }
    if (p.evading) {
      this.moveToward(p, p.ex, p.ez, 3.2, dt);
      if (hyp(p.ex - p.x, p.ez - p.z) < 0.25) {
        p.evading = false;
        p.state = PedState.Walking;
        this.reattach(p);
      }
      return;
    }
    // followers mirror their leader while it is on the graph
    if (p.leader !== null) {
      const L = p.leader;
      if (!L.active || L.id !== p.leaderId) {
        p.leader = null;
        this.reattach(p);
        if (!p.active) return;
      } else if (L.edge >= 0 && !L.free && !L.evading) {
        this.follow(p, L, dt);
        return;
      } else if (L.free || L.edge < 0) {
        // the leader has left the graph (heading for its spot): carry on independently
        p.leader = null;
        const tx = (L.free ? L.fx : L.x) + this.rng.range(-1.2, 1.2);
        const tz = (L.free ? L.fz : L.z) + this.rng.range(-1.2, 1.2);
        if (this.crossesTrack(p.x, p.z, tx, tz)) {
          this.reattach(p);
          return;
        }
        p.free = true;
        p.edge = -1;
        p.fx = tx;
        p.fz = tz;
        p.purpose = L.purpose;
        p.platform = L.platform;
        p.stop = L.stop;
        p.hasSpot = false;
      }
    }
    switch (p.state) {
      case PedState.Boarding:
        this.updateBoarding(p, dt);
        return;
      case PedState.Alighting:
      case PedState.Running:
        if (p.free) {
          this.updateFree(p, dt);
          return;
        }
        break;
      case PedState.Idle:
        p.timer -= dt;
        p.speed = 0;
        if (p.timer <= 0) this.afterArrival(p);
        return;
      case PedState.Waiting:
        if (p.xing !== null) {
          this.waitAtKerb(p, dt);
          return;
        }
        this.updateWaitingSpot(p, dt);
        return;
    }
    if (p.free) {
      this.updateFree(p, dt);
      return;
    }
    if (p.edge < 0) {
      // not placed on an edge yet (should not happen): route from the nearest node
      this.reattach(p);
      return;
    }
    this.walkEdge(p, dt);
  }

  private crossesTrack(x0: number, z0: number, x1: number, z1: number): boolean {
    let hit = false;
    this.graph.tracks.crossings(x0, z0, x1, z1, () => {
      hit = true;
    });
    return hit || this.graph.tracks.nearest(x1, z1, 2.4) !== null;
  }

  private follow(p: Ped, L: Ped, dt: number): void {
    if (p.edge !== L.edge) {
      p.edge = L.edge;
      p.dir = L.dir;
      p.s = Math.max(0, L.s - p.along * 1.2);
    }
    const e = this.graph.edges[p.edge];
    const trail = Math.max(0, L.s - p.along * 1.2);
    p.s = p.s + Math.max(-1, Math.min(1.5 * dt * 4, trail - p.s)) ;
    if (p.s < 0) p.s = 0;
    if (p.s > e.len) p.s = e.len;
    p.lat += (L.lat + p.side - p.lat) * Math.min(1, dt * 3);
    p.speed = L.speed;
    p.state = L.state === PedState.Crossing ? PedState.Crossing : L.state === PedState.Waiting ? PedState.Waiting : PedState.Walking;
    p.phase += (p.speed * dt) / strideLength(p.kind, p.speed);
    if (p.phase > 1e6) p.phase = 0;
    this.syncXY(p);
    p.xing = null;
  }

  /** Walking along the current edge, honouring crossings. */
  private walkEdge(p: Ped, dt: number): void {
    const g = this.graph;
    const e = g.edges[p.edge];
    let v = p.vmax * e.speed * (p.state === PedState.Crossing ? 1.15 : 1);
    if (p.state === PedState.Running) v = Math.max(v, 2.6);
    // slow down when walking into someone's back would be overkill: just ease at the very start
    if (e.xings.length > 0) {
      const res = this.crossingLogic(p, e, v, dt);
      if (res === 2) return; // waiting
      if (res === 1) v = Math.max(v, 1.3);
    }
    p.speed = p.speed + (v - p.speed) * Math.min(1, dt * 4);
    p.s += p.speed * dt;
    p.phase += (p.speed * dt) / strideLength(p.kind, p.speed);
    if (p.phase > 1e6) p.phase = 0;
    if (p.s >= e.len) {
      const rest = p.s - e.len;
      if (p.committed) this.uncommit(p);
      p.xing = null;
      if (p.pi + 1 < p.pn) {
        this.enterEdge(p, p.pi + 1);
        p.s = rest;
        const ne = g.edges[p.edge];
        if (ne.xings.length > 0 && p.state === PedState.Crossing) p.state = PedState.Walking;
      } else {
        this.arrive(p);
        return;
      }
    }
    this.syncXY(p);
    this.reactToTrams(p);
  }

  private trav(e: WEdge, x: Xing, dir: number): [number, number] {
    return dir > 0 ? [x.sa, x.sb] : [e.len - x.sb, e.len - x.sa];
  }

  /** Returns 0 nothing, 1 crossing in progress, 2 waiting at the kerb. */
  private crossingLogic(p: Ped, e: WEdge, v: number, dt: number): number {
    const xs = e.xings;
    const dir = p.dir;
    // find the next crossing (in traversal order) whose far edge is ahead
    let k = -1;
    let a = 0;
    let b = 0;
    for (let i = 0; i < xs.length; i++) {
      const [ta, tb] = this.trav(e, xs[i], dir);
      if (tb > p.s - 0.01 && (k < 0 || ta < a)) {
        k = i;
        a = ta;
        b = tb;
      }
    }
    if (k < 0) return 0;
    // chain members in traversal order
    const end = xs[k].chainEnd;
    let from = k;
    while (from > 0 && xs[from - 1].chainEnd === end) from--;
    const first = dir > 0 ? from : end;
    const last = dir > 0 ? end : from;
    const [ca] = this.trav(e, xs[first], dir);
    const [, cb] = this.trav(e, xs[last], dir);
    // activity for the tram driver
    for (let q = from; q <= end; q++) {
      const x = xs[q];
      for (const tm of x.trams) {
        if (tm.crossingId !== '' && p.s > ca - 12) this.activity.set(tm.crossingId, (this.activity.get(tm.crossingId) ?? 0) + 1);
      }
    }
    if (p.committed) {
      if (p.s >= cb) this.uncommit(p);
      return 1;
    }
    if (p.s > cb) return 0;
    if (p.s > ca + 1.2) {
      // already well inside (spawned there): just go on
      this.commit(p, e, from, end);
      return 1;
    }
    const approach = ca - p.s;
    if (approach > 1.2 + v * dt) return 0;
    // at the kerb: may we go?
    p.xing = xs[k];
    const T = (cb - ca) / (p.vmax * 1.15) + 0.8;
    if (this.mayCross(p, e, from, end, T)) {
      p.xing = null;
      this.commit(p, e, from, end);
      return 1;
    }
    // wait right before the crossing
    p.s = Math.max(0, Math.max(p.s, ca - 0.8));
    p.state = PedState.Waiting;
    p.speed = 0;
    if (p.waitSince === 0) p.waitSince = this.t;
    p.xingChain = from;
    this.syncXY(p);
    return 2;
  }

  private commit(p: Ped, e: WEdge, from: number, end: number): void {
    p.committed = true;
    p.state = PedState.Crossing;
    p.waitSince = 0;
    p.xingChain = from;
    p.timer = end;
    for (let q = from; q <= end; q++) {
      const x = e.xings[q];
      x.presence++;
      if (x.road !== null) x.road.occ++;
    }
    p.chainEdge = p.edge;
  }

  private uncommit(p: Ped): void {
    p.committed = false;
    if (p.chainEdge >= 0 && p.xingChain >= 0) {
      const e = this.graph.edges[p.chainEdge];
      const end = p.timer | 0;
      for (let q = p.xingChain; q <= end && q < e.xings.length; q++) {
        const x = e.xings[q];
        x.presence = Math.max(0, x.presence - 1);
        if (x.road !== null) x.road.occ = Math.max(0, x.road.occ - 1);
      }
    }
    p.xingChain = -1;
    p.chainEdge = -1;
    if (p.state === PedState.Crossing) p.state = PedState.Walking;
  }

  private waitAtKerb(p: Ped, dt: number): void {
    p.timer += 0;
    const g = this.graph;
    const e = p.edge >= 0 ? g.edges[p.edge] : undefined;
    if (e === undefined) {
      // off the walk graph (free walker that kept a crossing reference): nothing to wait for, a crash here froze the whole simulation
      p.xing = null;
      p.state = PedState.Walking;
      return;
    }
    // re-evaluate a few times a second
    p.stuck += dt;
    if (p.stuck < 0.2) return;
    p.stuck = 0;
    const xs = e.xings;
    const from = p.xingChain;
    if (from < 0 || from >= xs.length) {
      p.state = PedState.Walking;
      p.xing = null;
      return;
    }
    const end = xs[from].chainEnd;
    const [ta] = this.trav(e, xs[dirFirst(p.dir, from, end)], p.dir);
    const [, tb] = this.trav(e, xs[dirLast(p.dir, from, end)], p.dir);
    const T = (tb - ta) / (p.vmax * 1.15) + 0.8;
    // impatience: waits more than 40 s become bolder
    const waited = this.t - p.waitSince;
    if (this.mayCross(p, e, from, end, T, waited > 40 ? 0.5 : 0)) {
      p.xing = null;
      this.commit(p, e, from, end);
      p.state = PedState.Crossing;
    }
  }

  /** Decide whether the crossing chain is safe to enter now. */
  private mayCross(p: Ped, e: WEdge, from: number, end: number, T: number, bold = 0): boolean {
    const t = this.t;
    const daring = Math.max(p.daring, bold);
    for (let q = from; q <= end; q++) {
      const x = e.xings[q];
      // trams
      for (let k = 0; k < x.trams.length; k++) {
        const tm = x.trams[k];
        const signalState = tm.signalised && tm.crossingId !== '' ? this.pedLightOf(tm.crossingId) : 3;
        const safe = this.tramSafe(tm.trackIdx, tm.s0, tm.s1, T, p);
        if (!safe) return false;
        if (signalState === 2 && daring < 0.8) return false; // red man
        if (signalState === 1 && daring < 0.4) return false; // flashing: do not start
      }
      // cars
      if (x.road !== null) {
        const sn = x.sigNode;
        let go = false;
        if (sn !== null && sn.signal !== null) {
          const lg = sn.signal.light(x.legGroup, t);
          if (lg === Light.Red && sn.signal.untilChange(x.legGroup, t) > T + 1.5) go = true;
          else if (daring > 0.8 && this.roadGapOk(x, T)) go = true;
        } else go = this.roadGapOk(x, T);
        if (!go) return false;
      }
    }
    return true;
  }

  private pedLightOf(id: string): number {
    const sig = this.sim.signals;
    if (!sig.hasCrossing(id)) return 3;
    const s = sig.roadState(id).pedestrian;
    return s === 'walk' ? 0 : s === 'clearing' ? 1 : s === 'dontWalk' ? 2 : 3;
  }

  /** Is the tram far enough from the crossing (at arc-length `s` of track index `ti`) for a crossing that takes T seconds? */
  private tramSafe(ti: number, sFirst: number, sLast: number, T: number, p: Ped): boolean {
    const margin = p.attention > 0.55 ? 3.2 : p.attention > 0.25 ? 2.2 : 1.2;
    for (const tv of this.trams) {
      if (tv.trackIdx !== ti) continue;
      const nose = tv.s;
      const tail = nose - tv.length;
      if (tail > sLast + 6) continue; // gone
      const d = sFirst - 4.6 - nose;
      if (d < 0) return false; // on or in the crossing
      if (tv.bell && d < 60) return false;
      if (tv.v < 4) {
        // standing or just pulling away: it will not stay slow. Time to reach the crossing when accelerating at ~0.9 m/s2
        if (d < 12) return false;
        const v0 = Math.max(0, tv.v);
        const t = (-v0 + Math.sqrt(v0 * v0 + 2 * 0.9 * d)) / 0.9;
        if (t < T + margin) return false;
        continue;
      }
      // a crossing that runs along the rails takes the tram a while to clear: be careful with its whole length
      if (d / Math.max(tv.v, 1) < T + margin || d < 12) return false;
    }
    return true;
  }

  private roadGapOk(x: Xing, T: number): boolean {
    const veh = this.vehicles;
    let ok = true;
    const zx = x.x;
    const zz = x.z;
    this.vgrid.query(zx, zz, 38, (i) => {
      if (!ok) return;
      const v = veh[i];
      if (v.spec.bike && v.v < 0.5) return;
      const hx = -Math.sin(v.yaw);
      const hz = -Math.cos(v.yaw);
      const dx = zx - v.x;
      const dz = zz - v.z;
      const along = dx * hx + dz * hz;
      if (along < -v.len) return;
      const miss = Math.abs(-dx * hz + dz * hx);
      if (miss > 7) return;
      if (v.v < 1.2) {
        if (along > 0 && along < 2.2) ok = false;
        return;
      }
      if (along < 0) return;
      const eta = along / v.v;
      // a car that is already braking for the zebra will stop: only trust that at low speed far away
      if (eta < T + 1.2 && !(v.a < -1.5 && along > 5 + v.v * v.v / 6)) ok = false;
    });
    return ok;
  }

  private reactToTrams(p: Ped): void {
    // handled globally by the tram interaction scan (`Pedestrians.scare`)
    void p;
  }

  // ───────────────────────── free movement ─────────────────────────

  private moveToward(p: Ped, tx: number, tz: number, speed: number, dt: number): number {
    const dx = tx - p.x;
    const dz = tz - p.z;
    const d = hyp(dx, dz);
    if (d < 1e-4) {
      p.speed = 0;
      return 0;
    }
    const step = Math.min(d, speed * dt);
    p.x += (dx / d) * step;
    p.z += (dz / d) * step;
    if (p.state === PedState.Walking) {
      // on its way to a platform spot / bus stop: never through the swept body of a tram
      const h = this.graph.tracks.nearest(p.x, p.z, KEEP_OUT);
      if (h !== null && h.dist > 1e-3) {
        const k = KEEP_OUT / h.dist;
        p.x = h.x + (p.x - h.x) * k;
        p.z = h.z + (p.z - h.z) * k;
      }
    }
    p.speed = speed;
    const yaw = Math.atan2(-dx, -dz);
    p.yaw += wrapAngle(yaw - p.yaw) * Math.min(1, dt * 8);
    p.phase += step / strideLength(p.kind, speed);
    if (p.phase > 1e6) p.phase = 0;
    return d - step;
  }

  private updateFree(p: Ped, dt: number): void {
    const speed = p.state === PedState.Running ? Math.max(p.vmax * 1.6, 2.6) : p.vmax;
    const left = this.moveToward(p, p.fx, p.fz, speed, dt);
    if (left > 0.3) return;
    // arrived at the free target
    p.free = false;
    if (p.purpose === Purpose.Alight) {
      // reached the platform access node: walk on
      p.state = PedState.Walking;
      const n = this.graph.nearestNode(p.x, p.z, 40);
      if (n < 0) {
        this.kill(p);
        return;
      }
      p.purpose = Purpose.Wander;
      this.assignRoute(p, n, false);
      return;
    }
    if (p.platform !== null || p.stop !== null) {
      this.settle(p);
      return;
    }
    this.afterArrival(p);
  }

  // ───────────────────────── arrival behaviours ─────────────────────────

  private arrive(p: Ped): void {
    // end of the routed path
    const g = this.graph;
    if (p.script) {
      this.kill(p);
      return;
    }
    p.speed = 0;
    p.edge = -1;
    p.pn = 0;
    if (p.purpose === Purpose.Platform && p.platform !== null) {
      const pl = p.platform;
      if (!this.platformSpot(pl, p)) {
        this.afterArrival(p);
        return;
      }
      if (this.crossesTrack(p.x, p.z, p.spotX, p.spotZ)) {
        this.afterArrival(p);
        return;
      }
      p.free = true;
      p.fx = p.spotX;
      p.fz = p.spotZ;
      return;
    }
    if (p.purpose === Purpose.BusStop && p.stop !== null) {
      const a = this.rng.range(0, Math.PI * 2);
      const tx = p.stop.x + Math.cos(a) * 1.8;
      const tz = p.stop.z + Math.sin(a) * 1.8;
      if (this.crossesTrack(p.x, p.z, tx, tz)) {
        this.afterArrival(p);
        return;
      }
      p.free = true;
      p.fx = tx;
      p.fz = tz;
      return;
    }
    if (p.purpose === Purpose.Shop) {
      p.state = PedState.Idle;
      p.timer = this.rng.range(2.5, 9);
      return;
    }
    if (p.purpose === Purpose.Leave) {
      this.afterArrival(p);
      return;
    }
    void g;
    p.state = PedState.Idle;
    p.timer = this.rng.range(1, 5);
  }

  private afterArrival(p: Ped): void {
    // decide what next: enter the shop, wander on or leave
    if (p.purpose === Purpose.Shop && this.rng.chance(0.65)) {
      this.kill(p);
      return;
    }
    if (p.purpose === Purpose.Leave) {
      const d = hyp(p.x - this.env.focusX, p.z - this.env.focusZ);
      if (d > this.opts.radius * 0.8 || this.rng.chance(0.4)) {
        this.kill(p);
        return;
      }
    }
    p.state = PedState.Walking;
    this.unplatform(p);
    p.stop = null;
    const n = this.graph.nearestNode(p.x, p.z, 30);
    if (n < 0) {
      this.kill(p);
      return;
    }
    if (p.kind === PedKind.Jogger) p.purpose = Purpose.Park;
    p.xingChain = -1;
    this.placeOnNode(p, n);
    p.x = this.graph.nodes[n].x;
    p.z = this.graph.nodes[n].z;
    this.assignRoute(p, n, false);
  }

  /** Re-join the graph from wherever the pedestrian is (after evading or when the leader vanished). */
  private reattach(p: Ped): void {
    p.free = false;
    p.xing = null;
    if (p.committed) this.uncommit(p);
    p.state = PedState.Walking;
    if (p.platform !== null && p.hasSpot) {
      // return to the platform spot
      p.free = true;
      p.fx = p.spotX;
      p.fz = p.spotZ;
      p.state = PedState.Walking;
      return;
    }
    const n = this.graph.nearestNode(p.x, p.z, 30);
    if (n < 0) {
      this.kill(p);
      return;
    }
    const node = this.graph.nodes[n];
    if (hyp(node.x - p.x, node.z - p.z) > 1) {
      p.free = true;
      p.fx = node.x;
      p.fz = node.z;
      p.purpose = Purpose.Wander;
      this.unplatform(p);
      p.stop = null;
      p.state = PedState.Walking;
      return;
    }
    this.placeOnNode(p, n);
    this.assignRoute(p, n, false);
  }

  // ───────────────────────── platforms ─────────────────────────

  private platformSpot(pl: PlatformRT, p: Ped): boolean {
    const info = pl.info;
    const tg = this.graph.tracks.tracks[info.trackIdx];
    const rng = this.rng;
    const inner = HALF_GAUGE + 0.95;
    const outer = Math.max(inner + 0.4, info.latMax - 0.35);
    for (let tries = 0; tries < 10; tries++) {
      const s = rng.range(info.sMin + 1.2, info.sMax - 1.2);
      const lat = rng.range(inner, outer);
      // lateral sign: 'left' platform = positive lateral
      const signed = info.side === 'left' ? lat : -lat;
      const pt = tg.path.offsetPoint(s, signed, 0);
      if (!pointInPolygon(pt[0], pt[2], info.polygon)) continue;
      let clash = false;
      for (const q of pl.waiting) if (hyp(q.spotX - pt[0], q.spotZ - pt[2]) < 0.75) clash = true;
      if (clash && tries < 8) continue;
      p.spotX = pt[0];
      p.spotZ = pt[2];
      p.hasSpot = true;
      return true;
    }
    return false;
  }

  /** Settle at the waiting spot: join the platform queue or the bus-stop queue. */
  private settle(p: Ped): void {
    if (p.platform !== null && p.hasSpot) {
      p.state = PedState.Waiting;
      p.speed = 0;
      p.timer = 0;
      p.waitSince = this.t;
      const pl = p.platform;
      if (!pl.waiting.includes(p)) pl.waiting.push(p);
      // face the track
      const tg = this.graph.tracks.tracks[pl.info.trackIdx];
      const h = this.graph.tracks.nearest(p.x, p.z, 12);
      void tg;
      if (h !== null) p.yaw = Math.atan2(-(h.x - p.x), -(h.z - p.z));
      return;
    }
    if (p.stop !== null) {
      p.state = PedState.Waiting;
      p.speed = 0;
      p.waitSince = this.t;
      let l = this.busWait.get(p.stop.id);
      if (l === undefined) this.busWait.set(p.stop.id, (l = []));
      l.push(p);
      p.hasSpot = false;
      return;
    }
    this.afterArrival(p);
  }

  private updateWaitingSpot(p: Ped, dt: number): void {
    p.speed = 0;
    // give up after a long wait
    const waited = this.t - p.waitSince;
    if ((p.platform !== null || p.stop !== null) && waited > 420 && !p.boarding) {
      this.afterArrival(p);
      return;
    }
    // fidget: slow drift of orientation
    void dt;
  }

  private updateBoarding(p: Ped, dt: number): void {
    const d = this.moveToward(p, p.doorX, p.doorZ, Math.max(1.6, p.vmax * 1.3), dt);
    p.state = PedState.Boarding;
    if (d < 0.7) {
      this.completeBoarding(p);
    }
  }

  private completeBoarding(p: Ped): void {
    if (p.boardEx !== null) {
      p.boardEx.boarded++;
      this.stats.boarded++;
      const bi = p.boardEx.boarders.indexOf(p);
      if (bi >= 0) p.boardEx.boarders.splice(bi, 1);
      p.boardEx = null;
    } else if (p.stop !== null) this.stats.boarded++;
    p.boarding = false;
    this.kill(p);
  }

  private updatePlatforms(dt: number, force = false): void {
    const env = this.env;
    const R = this.opts.radius;
    const t = this.t;
    const sim = this.sim;
    // ensure trams are up to date for platform exchanges
    for (const pl of this.platforms) {
      const info = pl.info;
      const d = hyp(info.cx - env.focusX, info.cz - env.focusZ);
      const wasActive = pl.active;
      pl.active = d < R * (wasActive ? 1.0 : 0.9);
      if (!pl.active) {
        if (pl.exchange !== null) pl.exchange.partial = true;
        continue;
      }
      // stationary crowd
      const hw = 300;
      const demand = 6 + 26 * pedFactor(env.timeOfDay, env.weekday);
      const mean = demand * pl.importance;
      const frac = Math.min(1, Math.max(0.15, (t - pl.lastDepart) / hw));
      const target = Math.min(26, Math.round(mean * frac * this.opts.density * (1 - 0.4 * Math.min(1, env.rain))));
      if (!wasActive || force) {
        // instant population (the platform enters the disc far from the player, or the world just started)
        let guard = 0;
        while (pl.waiting.length < target && guard++ < 60 && this.free.length > 4) this.spawnWaiting(pl, true);
      } else if (pl.waiting.length < target && t >= pl.nextArrival && pl.exchange === null) {
        this.spawnWaiting(pl, false);
        pl.nextArrival = t + this.rng.range(2.5, 9);
      }
    }
    if (force) return;
    // exchanges
    for (const tv of this.trams) {
      const st = sim.trams[tv.index];
      if (st === undefined || st.hidden) continue;
      const view = st.line.view;
      const stop = st.line.currentStop;
      // find this tram's current exchange
      if (view.atStop && stop !== undefined) {
        const pl = this.platformFor(st.trackId, stop.id, stop.s);
        if (pl === null || !pl.active) continue;
        const state = st.tram.state;
        const doors = stop.side === 'left' ? state.doorsLeft : state.doorsRight;
        const open = doors.phase === 'open' || (doors.phase === 'opening' && doors.open > 0.6);
        if (pl.exchange === null && open && Math.abs(state.v) < 0.2) this.beginExchange(pl, tv, st, stop.side, view.lastAlighted, view.lastBoarded);
        else if (pl.exchange !== null && pl.exchange.tramIndex === tv.index) this.runExchange(pl, pl.exchange, tv, st, doors.phase, view.exchangeRemaining, dt);
      } else {
        for (const pl of this.platforms) {
          if (pl.exchange !== null && pl.exchange.tramIndex === tv.index && pl.info.trackId === st.trackId) this.endExchange(pl, tv);
        }
      }
    }
  }

  private platformFor(trackId: string, stationId: string, stopS: number): PlatformRT | null {
    for (const pl of this.platforms) if (pl.info.trackId === trackId && pl.info.stationId === stationId && Math.abs(pl.info.stopS - stopS) < 2) return pl;
    for (const pl of this.platforms) if (pl.info.trackId === trackId && pl.info.stationId === stationId) return pl;
    return null;
  }

  private spawnWaiting(pl: PlatformRT, instant: boolean): void {
    const p = this.allocate();
    if (p === null) return;
    const rng = this.rng;
    const roll = rng.next();
    const kind = roll < 0.1 ? PedKind.Elderly : roll < 0.16 ? PedKind.Suitcase : roll < 0.2 ? PedKind.Child : roll < 0.23 ? PedKind.Student : PedKind.Adult;
    this.initKind(p, kind);
    p.purpose = Purpose.Platform;
    p.platform = pl;
    if (this.env.rain > 0.12 && rng.chance(0.65)) p.flags |= PedFlag.Umbrella;
    if (!this.platformSpot(pl, p)) {
      this.kill(p);
      return;
    }
    if (instant) {
      p.x = p.spotX;
      p.z = p.spotZ;
      p.px = p.x;
      p.pz = p.z;
      p.hasSpot = true;
      this.settle(p);
      p.waitSince = this.t - rng.range(0, 200);
      return;
    }
    // arrive on foot from the platform end / access node
    const info = pl.info;
    const tg = this.graph.tracks.tracks[info.trackIdx];
    const atStart = rng.chance(0.5);
    const lat = (info.side === 'left' ? 1 : -1) * (HALF_GAUGE + 1.6);
    const sEnd = atStart ? info.sMin - 3 : info.sMax + 3;
    const pt = tg.path.offsetPoint(sEnd, lat, 0);
    p.x = pt[0];
    p.z = pt[2];
    p.px = p.x;
    p.pz = p.z;
    p.free = true;
    p.fx = p.spotX;
    p.fz = p.spotZ;
    p.state = PedState.Walking;
    // never pop in sight of the focus
    if (hyp(p.x - this.env.focusX, p.z - this.env.focusZ) < 55) {
      p.x = p.spotX;
      p.z = p.spotZ;
      this.kill(p);
    }
  }

  private doorPositions(st: Simulation['trams'][number], side: 'left' | 'right', out: Float64Array): number {
    const spec = st.tram.spec;
    const mods = st.tram.state.modules;
    let n = 0;
    const sgn = side === 'right' ? 1 : -1;
    for (let i = 0; i < mods.length && i < spec.moduleLengths.length; i++) {
      const m = mods[i];
      const L = spec.moduleLengths[i];
      const fx = -Math.sin(m.yaw);
      const fz = -Math.cos(m.yaw);
      const rx = Math.cos(m.yaw);
      const rz = -Math.sin(m.yaw);
      const offs: number[] = i === 0 ? [-1.1] : i === mods.length - 1 ? [1.1] : L > 6 ? [-2.2, 2.2] : [];
      for (const o of offs) {
        if (n >= 8) break;
        out[2 * n] = m.pos[0] + fx * o + rx * sgn * (spec.width / 2 + 0.5);
        out[2 * n + 1] = m.pos[2] + fz * o + rz * sgn * (spec.width / 2 + 0.5);
        n++;
      }
    }
    return n;
  }

  private beginExchange(pl: PlatformRT, tv: TramView, st: Simulation['trams'][number], side: 'left' | 'right', alight: number, board: number): void {
    const ex: Exchange = {
      tramIndex: tv.index, startT: this.t, duration: exchangeDuration(alight, board, st.tram.spec.doorsPerSide), alight, board, alightSpawned: 0,
      boardersAssigned: 0, boarded: 0, boardedVirtual: 0, boarders: [], doors: new Float64Array(16), nDoors: 0, done: false, runnersDone: false, finishedAt: 0, partial: false,
    };
    ex.nDoors = this.doorPositions(st, side, ex.doors);
    pl.exchange = ex;
    // boarders: the nearest waiting passengers first
    const waiting = pl.waiting.filter((q) => q.active && q.platform === pl && !q.boarding);
    const dx = ex.nDoors > 0 ? ex.doors[0] : pl.info.cx;
    const dz = ex.nDoors > 0 ? ex.doors[1] : pl.info.cz;
    void dx;
    void dz;
    const nearDoor = (p: Ped): number => {
      let best = Infinity;
      for (let i = 0; i < ex.nDoors; i++) best = Math.min(best, hyp(p.x - ex.doors[2 * i], p.z - ex.doors[2 * i + 1]));
      return best;
    };
    waiting.sort((a, b) => nearDoor(a) - nearDoor(b));
    const take = Math.min(board, waiting.length);
    for (let i = 0; i < take; i++) {
      const p = waiting[i];
      p.boarding = true;
      p.boardEx = ex;
      p.boardAt = this.t + ex.duration * (0.05 + 0.5 * (i / Math.max(1, board)));
      ex.boarders.push(p);
    }
    // the rest of the demand arrives late: runners from the platform ends (or virtual when over budget)
    for (let i = take; i < board; i++) {
      const p = this.free.length > 3 ? this.allocate() : null;
      if (p === null) {
        ex.boardedVirtual++;
        continue;
      }
      this.initKind(p, PedKind.Adult);
      p.purpose = Purpose.Platform;
      p.platform = pl;
      const info = pl.info;
      const tg = this.graph.tracks.tracks[info.trackIdx];
      const atStart = this.rng.chance(0.5);
      const lat = (info.side === 'left' ? 1 : -1) * (HALF_GAUGE + 1.7);
      const pt = tg.path.offsetPoint(atStart ? info.sMin : info.sMax, lat, 0);
      p.x = pt[0];
      p.z = pt[2];
      p.px = p.x;
      p.pz = p.z;
      p.state = PedState.Waiting;
      p.boarding = true;
      p.boardEx = ex;
      p.boardAt = this.t + this.rng.range(0.2, ex.duration * 0.4);
      p.free = false;
      p.hasSpot = false;
      p.waitSince = this.t;
      ex.boarders.push(p);
      pl.waiting.push(p);
    }
    ex.boardersAssigned = ex.boarders.length + ex.boardedVirtual;
  }

  private runExchange(pl: PlatformRT, ex: Exchange, tv: TramView, st: Simulation['trams'][number], doorPhase: string, remaining: number, dt: number): void {
    void dt;
    const t = this.t;
    // alighting: appear at the doors, spread over the first 65 % of the exchange
    const span = ex.duration * 0.65;
    const due = Math.min(ex.alight, Math.floor(((t - ex.startT) / span) * ex.alight + 1e-6));
    while (ex.alightSpawned < due) {
      const i = ex.alightSpawned++;
      this.stats.alighted++;
      if (ex.nDoors === 0) continue;
      const p = this.free.length > 3 ? this.allocate() : null;
      if (p === null) continue;
      const door = i % ex.nDoors;
      const kind = this.rng.chance(0.08) ? PedKind.Elderly : this.rng.chance(0.07) ? PedKind.Child : this.rng.chance(0.07) ? PedKind.Suitcase : PedKind.Adult;
      this.initKind(p, kind);
      p.x = ex.doors[2 * door] + this.rng.range(-0.15, 0.15);
      p.z = ex.doors[2 * door + 1] + this.rng.range(-0.15, 0.15);
      p.px = p.x;
      p.pz = p.z;
      p.state = PedState.Alighting;
      p.purpose = Purpose.Alight;
      p.free = true;
      // walk away from the rails to the platform's access node (or a point beyond the platform)
      const an = pl.info.accessNode;
      if (an >= 0) {
        p.fx = this.graph.nodes[an].x;
        p.fz = this.graph.nodes[an].z;
      } else {
        p.fx = pl.info.cx;
        p.fz = pl.info.cz;
      }
      if (this.env.rain > 0.12 && this.rng.chance(0.65)) p.flags |= PedFlag.Umbrella;
    }
    // boarding: walk to the nearest door when it is their turn
    for (let i = ex.boarders.length - 1; i >= 0; i--) {
      const p = ex.boarders[i];
      if (!p.active) {
        ex.boarders.splice(i, 1);
        continue;
      }
      if (p.state !== PedState.Boarding && t >= p.boardAt) {
        let bd = Infinity;
        for (let q = 0; q < ex.nDoors; q++) {
          const d = hyp(p.x - ex.doors[2 * q], p.z - ex.doors[2 * q + 1]);
          if (d < bd) {
            bd = d;
            p.doorX = ex.doors[2 * q];
            p.doorZ = ex.doors[2 * q + 1];
          }
        }
        if (bd === Infinity) {
          this.completeBoarding(p);
          continue;
        }
        const idx = pl.waiting.indexOf(p);
        if (idx >= 0) pl.waiting.splice(idx, 1);
        p.state = PedState.Boarding;
        p.free = false;
        p.platform = pl;
      }
    }
    // exchange over: stragglers get on while the doors are still open
    if (!ex.done && remaining <= 0 && t > ex.startT + 0.5) {
      ex.done = true;
      ex.finishedAt = t;
    }
    if (ex.done && t - ex.finishedAt > 4 && ex.boarders.length > 0) {
      for (let i = ex.boarders.length - 1; i >= 0; i--) {
        const p = ex.boarders[i];
        ex.boardedVirtual++;
        this.stats.boarded++;
        p.boarding = false;
        p.boardEx = null;
        this.kill(p);
      }
      ex.boarders.length = 0;
    }
    // doors closing: a late runner or two who just miss it
    if (!ex.runnersDone && (doorPhase === 'warning' || doorPhase === 'closing') && ex.done) {
      ex.runnersDone = true;
      if (this.rng.chance(0.3) && this.free.length > 4) {
        const n = 1 + this.rng.int(2);
        for (let i = 0; i < n; i++) {
          const p = this.allocate();
          if (p === null) break;
          this.initKind(p, PedKind.Adult);
          p.purpose = Purpose.Platform;
          p.platform = pl;
          const info = pl.info;
          const tg = this.graph.tracks.tracks[info.trackIdx];
          const lat = (info.side === 'left' ? 1 : -1) * (HALF_GAUGE + 1.6);
          const far = this.rng.chance(0.5);
          const pt = tg.path.offsetPoint(far ? info.sMin : info.sMax, lat, 0);
          p.x = pt[0];
          p.z = pt[2];
          p.px = p.x;
          p.pz = p.z;
          p.state = PedState.Running;
          p.free = true;
          // run for the nearest door, give up when the tram pulls away (see endExchange)
          let bd = Infinity;
          for (let q = 0; q < ex.nDoors; q++) {
            const d = hyp(p.x - ex.doors[2 * q], p.z - ex.doors[2 * q + 1]);
            if (d < bd) {
              bd = d;
              p.fx = ex.doors[2 * q];
              p.fz = ex.doors[2 * q + 1];
            }
          }
          p.hasSpot = this.platformSpot(pl, p);
          p.boardAt = Infinity;
        }
      }
    }
  }

  private endExchange(pl: PlatformRT, tv: TramView): void {
    const ex = pl.exchange;
    if (ex === null) return;
    // anyone still queued to board is counted as aboard (the tram was already full of the demand figure)
    for (const p of ex.boarders) {
      ex.boardedVirtual++;
      this.stats.boarded++;
      p.boarding = false;
      p.boardEx = null;
      if (p.active) this.kill(p);
    }
    ex.boarders.length = 0;
    pl.visits.push({ alight: ex.alight, board: ex.board, boarded: ex.boarded + ex.boardedVirtual, alightSpawned: ex.alightSpawned, time: this.t, tramId: this.sim.trams[tv.index]?.id ?? '', partial: ex.partial });
    pl.exchange = null;
    pl.lastDepart = this.t;
    // missed runners stop and wait for the next one
    for (const p of this.active) {
      if (p.state === PedState.Running && p.platform === pl && p.boardAt === Infinity) {
        p.boardAt = 0;
        p.state = PedState.Walking;
        if (p.hasSpot) {
          p.fx = p.spotX;
          p.fz = p.spotZ;
          p.free = true;
        }
      }
    }
    // some of those who did not board leave
    for (const p of pl.waiting.slice()) {
      if (!p.boarding && this.rng.chance(0.35)) {
        p.platform = null;
        const i = pl.waiting.indexOf(p);
        if (i >= 0) pl.waiting.splice(i, 1);
        this.afterArrival(p);
      }
    }
  }

  // ───────────────────────── bus stops ─────────────────────────

  private updateBusStops(dt: number): void {
    void dt;
    const env = this.env;
    const R = this.opts.radius;
    const vs = this.vehicles;
    for (let i = 0; i < vs.length; i++) {
      const v = vs[i];
      const st = v.dwellStop;
      if (st === null) continue;
      if (this.busServed.get(st.id) === v.id) continue;
      if (hyp(st.x - env.focusX, st.z - env.focusZ) > R) continue;
      this.busServed.set(st.id, v.id);
      const fx = -Math.sin(v.yaw);
      const fz = -Math.cos(v.yaw);
      const rx = Math.cos(v.yaw);
      const rz = -Math.sin(v.yaw);
      const doorX = v.x + fx * (v.len * 0.5 - 2.6) + rx * (v.wid / 2 + 0.5);
      const doorZ = v.z + fz * (v.len * 0.5 - 2.6) + rz * (v.wid / 2 + 0.5);
      const alight = this.rng.int(4);
      for (let k = 0; k < alight && this.free.length > 3; k++) {
        const p = this.allocate();
        if (p === null) break;
        this.initKind(p, this.rng.chance(0.1) ? PedKind.Elderly : PedKind.Adult);
        p.x = doorX + this.rng.range(-0.2, 0.2);
        p.z = doorZ + this.rng.range(-0.2, 0.2);
        p.px = p.x;
        p.pz = p.z;
        p.state = PedState.Alighting;
        p.purpose = Purpose.Alight;
        p.free = true;
        const n = this.graph.nearestNode(st.x, st.z, 30);
        if (n < 0) {
          this.kill(p);
          continue;
        }
        p.fx = this.graph.nodes[n].x;
        p.fz = this.graph.nodes[n].z;
        this.stats.alighted++;
      }
      const wl = this.busWait.get(st.id);
      if (wl !== undefined) {
        let board = Math.min(wl.length, this.rng.int(4));
        for (let k = wl.length - 1; k >= 0 && board > 0; k--, board--) {
          const p = wl[k];
          p.boarding = true;
          p.doorX = doorX;
          p.doorZ = doorZ;
          p.state = PedState.Boarding;
          p.free = false;
          wl.splice(k, 1);
        }
      }
    }
    // keep a few people at stops that are inside the disc
    const stops = this.graph.net.busStops;
    for (let k = 0; k < 3 && stops.length > 0; k++) {
      const st = stops[this.rng.int(stops.length)];
      if (hyp(st.x - env.focusX, st.z - env.focusZ) > R * 0.9) continue;
      const wl = this.busWait.get(st.id) ?? [];
      if (wl.length >= 3 || !this.rng.chance(0.015 * this.opts.density * (0.3 + pedFactor(env.timeOfDay, env.weekday)))) continue;
      if (hyp(st.x - env.focusX, st.z - env.focusZ) < R * 0.55) continue;
      const p = this.allocate();
      if (p === null) break;
      this.initKind(p, this.rng.chance(0.1) ? PedKind.Elderly : PedKind.Adult);
      p.stop = st;
      p.purpose = Purpose.BusStop;
      const a = this.rng.range(0, Math.PI * 2);
      p.x = st.x + Math.cos(a) * 1.8;
      p.z = st.z + Math.sin(a) * 1.8;
      p.px = p.x;
      p.pz = p.z;
      this.settle(p);
    }
  }

  // ───────────────────────── scripted agents (tests, dev tools) ─────────────────────────

  /** A walker that follows the shortest path between two graph nodes and disappears on arrival (attentive, never jaywalks). */
  spawnWalker(fromNode: number, toNode: number, kind: number = PedKind.Adult): Ped | null {
    const p = this.allocate();
    if (p === null) return null;
    this.initKind(p, kind);
    p.daring = 0;
    p.attention = 1;
    p.flags &= ~(PedFlag.Phone | PedFlag.Headphones);
    p.script = true;
    p.lat = 0;
    this.placeOnNode(p, fromNode);
    const n = this.router.route(fromNode, toNode, p.path);
    if (n <= 0) {
      this.kill(p);
      return null;
    }
    p.pn = n;
    p.pi = 0;
    p.purpose = Purpose.Wander;
    this.enterEdge(p, 0);
    p.lat = 0;
    this.syncXY(p);
    p.px = p.x;
    p.pz = p.z;
    return p;
  }

  /** A pedestrian standing at (x, z) (for example on the track). */
  spawnStatic(x: number, z: number, attention = 0.3): Ped | null {
    const p = this.allocate();
    if (p === null) return null;
    this.initKind(p, PedKind.Adult);
    p.attention = attention;
    p.script = true;
    p.x = p.px = x;
    p.z = p.pz = z;
    p.state = PedState.Idle;
    p.timer = 1e9;
    p.edge = -1;
    return p;
  }

  // ───────────────────────── reactions (called by the tram interaction scan) ─────────────────────────

  /**
   * The pedestrian at active-index `i` is in danger from a tram coming along its track: clear the rails.
   * `side`: +1 = leave to the left of the track, -1 = to the right; `dist` = metres to leave beyond the axis.
   */
  evade(p: Ped, tx: number, tz: number, bell: boolean): void {
    if (p.evading || p.boarding) return;
    if (p.committed) this.uncommit(p);
    p.evading = true;
    p.ex = tx;
    p.ez = tz;
    p.state = PedState.Running;
    p.free = false;
    p.xing = null;
    this.stats.evaded++;
    if (bell) this.stats.bellReactions++;
  }

  /** Contact with a tram: step back by the displacement (awayX, awayZ), stand still for a moment (non-graphic). */
  knock(p: Ped, awayX: number, awayZ: number): void {
    if (p.committed) this.uncommit(p);
    p.x += awayX;
    p.z += awayZ;
    p.hitUntil = this.t + 3.5;
    p.state = PedState.Stumbling;
    p.evading = false;
    p.free = false;
  }
}

/** Walking pedestrians keep this far from a rail centreline: half the tram body + overhang in curves + the pedestrian. */
const KEEP_OUT = 1.95;

function dirFirst(dir: number, from: number, end: number): number {
  return dir > 0 ? from : end;
}
function dirLast(dir: number, from: number, end: number): number {
  return dir > 0 ? end : from;
}

export type { Node, PlatformInfo };

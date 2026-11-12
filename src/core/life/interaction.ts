/**
 * Tram <-> agents: what each tram driver sees on the track ahead, swept-body collisions and near misses with vehicles and
 * pedestrians, and pedestrian evasion (bell, approach).
 */
import type { Simulation } from '../sim/index.ts';
import { hyp, obbGap, circleObbGap } from './geom.ts';
import { GAUGE_HALF_WIDTH } from './trackIndex.ts';
import type { TrackIndex } from './trackIndex.ts';
import type { TramView } from './types.ts';
import type { Pedestrians } from '../peds/peds.ts';
import { PedState } from '../peds/ped.ts';
import type { Ped } from '../peds/ped.ts';
import type { Traffic } from '../traffic/traffic.ts';
import { Incident } from '../traffic/vehicle.ts';
import type { Vehicle } from '../traffic/vehicle.ts';

/** Seconds a vehicle may hold a standing tram (nobody able to resolve it) before it is removed. A staged incident lasts ~30 s. */
const EVICT_AFTER = 30;
/** Seconds a pedestrian or a track rider may hold a standing tram before it is made to step aside / leave the track bed. */
const CLEAR_AFTER = 10;
/** Obstacle scans older than this (s) are ignored by `feed`. */
const STALE_SCAN = 0.5;
import type { TrackNearest } from '../track/path.ts';

export interface TrackRider {
  id: number;
  trackIdx: number;
  s: number;
  lat: number;
  v: number;
  /** distance at which the rider leaves the track bed */
  leaveAt: number;
  leaving: boolean;
  x: number;
  z: number;
  yaw: number;
  px: number;
  pz: number;
  pyaw: number;
  born: number;
}

export interface InteractionStats {
  collisions: number;
  collisionsCar: number;
  collisionsPed: number;
  nearMisses: number;
  /** collisions of AI trams (not reported as events) */
  aiCollisions: number;
  /** ticks during which the player's tram had an obstacle ahead */
  obstacleTicks: number;
  obstacleEvents: number;
}

interface Obs {
  /** what the driver sees: 0 none, 1 vehicle, 2 pedestrian, 3 track rider */
  who: number;
  whoId: number;
  gap: number;
  /** arc-length of the obstacle's rear when scanned */
  rear: number;
  speed: number;
  t: number;
  valid: boolean;
}

export class TramInteraction {
  readonly stats: InteractionStats = { collisions: 0, collisionsCar: 0, collisionsPed: 0, nearMisses: 0, aiCollisions: 0, obstacleTicks: 0, obstacleEvents: 0 };
  readonly riders: TrackRider[] = [];
  private readonly obs: Obs[] = [];
  private readonly hit = new Map<number, number>();
  private readonly near = new Map<number, number>();
  private readonly out: TrackNearest = { s: 0, distance: 0, lateral: 0 };
  private readonly sim: Simulation;
  private readonly tracks: TrackIndex;
  private readonly traffic: Traffic;
  private readonly peds: Pedestrians;
  private prevHadObstacle = false;
  /** per tram: id of the standing vehicle that has been holding it, and for how long */
  private readonly heldBy: number[] = [];
  private readonly heldFor: number[] = [];
  /** details of the last collision (diagnostics) */
  lastHit = '';
  private tickDt = 0.05;
  private cur: TramView | null = null;
  private curBest = Infinity;
  private curRear = 0;
  private curSpeed = 0;
  private curNose = 0;
  private curV = 0;
  private curLook = 0;
  private curTrack = 0;
  private curCorr = 0;
  private curSpawnT = 0;
  private curWho = 0;
  private curWhoId = 0;
  /** what the first tram (the player) currently sees ahead, for diagnostics */
  get playerObstacle(): { who: number; id: number; gap: number } | null {
    const o = this.obs[0];
    return o !== undefined && o.valid ? { who: o.who, id: o.whoId, gap: o.gap } : null;
  }

  constructor(sim: Simulation, tracks: TrackIndex, traffic: Traffic, peds: Pedestrians) {
    this.sim = sim;
    this.tracks = tracks;
    this.traffic = traffic;
    this.peds = peds;
  }

  reset(): void {
    this.riders.length = 0;
    this.hit.clear();
    this.near.clear();
    this.obs.length = 0;
    const s = this.stats;
    s.collisions = s.collisionsCar = s.collisionsPed = s.nearMisses = s.aiCollisions = s.obstacleTicks = s.obstacleEvents = 0;
    this.heldBy.length = 0;
    this.heldFor.length = 0;
  }

  /** Called every fixed step: hand each driver the nearest obstacle (updated for tram motion since the scan). */
  feed(): void {
    const sim = this.sim;
    for (let i = 0; i < sim.trams.length; i++) {
      const o = this.obs[i];
      if (o === undefined || !o.valid) continue;
      const t = sim.trams[i];
      if (t.hidden) continue;
      // A scan older than this is stale (the agent tick did not run, e.g. after a failure): never hold a driver on it.
      if (sim.time - o.t > STALE_SCAN) continue;
      const gap = o.rear + o.speed * (sim.time - o.t) - t.tram.state.s;
      t.driver.obstacleAhead(gap, o.speed);
    }
  }

  /** The heavy part, run at tick rate. */
  scan(dt: number, trams: readonly TramView[], time: number): void {
    this.tickDt = dt;
    const sim = this.sim;
    while (this.obs.length < sim.trams.length) this.obs.push({ who: 0, whoId: 0, gap: Infinity, rear: 0, speed: 0, t: 0, valid: false });
    for (const o of this.obs) o.valid = false;
    for (const tv of trams) this.scanTram(tv, time);
    for (const tv of trams) this.collide(tv, time);
    this.breakDeadlocks(dt, trams);
    const p = this.obs[0];
    const has = p !== undefined && p.valid;
    if (has) this.stats.obstacleTicks++;
    if (has && !this.prevHadObstacle) this.stats.obstacleEvents++;
    this.prevHadObstacle = has;
  }

  /**
   * Last resort against a deadlock the road users cannot resolve (a tram standing on the crossing that a queue needs, the
   * queue's head standing in the tram's way): a vehicle that has held a standing tram for `EVICT_AFTER` seconds drives off
   * (is removed). Staged incidents are exempt while they last: they end by themselves.
   */
  private breakDeadlocks(dt: number, trams: readonly TramView[]): void {
    for (const tv of trams) {
      const o = this.obs[tv.index];
      while (this.heldBy.length <= tv.index) {
        this.heldBy.push(0);
        this.heldFor.push(0);
      }
      if (o === undefined || !o.valid || o.who === 0 || Math.abs(tv.v) > 0.3 || o.speed > 0.3) {
        this.heldBy[tv.index] = 0;
        this.heldFor[tv.index] = 0;
        continue;
      }
      const key = o.who * 10_000_000 + o.whoId;
      if (this.heldBy[tv.index] !== key) {
        this.heldBy[tv.index] = key;
        this.heldFor[tv.index] = 0;
        continue;
      }
      this.heldFor[tv.index] += dt;
      if (o.who === 1) {
        if (this.heldFor[tv.index] < EVICT_AFTER) continue;
        const v = this.traffic.getVehicle(o.whoId);
        this.heldBy[tv.index] = 0;
        this.heldFor[tv.index] = 0;
        if (v === null || (v.incident !== Incident.None && v.hold > this.sim.time)) continue;
        this.traffic.evict(v);
      } else if (this.heldFor[tv.index] >= CLEAR_AFTER) {
        // A pedestrian or a rider standing in the way of a standing tram never gets out of its way by itself (people only
        // react to a MOVING tram): a tram would then wait for ever. The driver rings, the person steps aside.
        this.heldFor[tv.index] = 0;
        if (o.who === 2) {
          const p = this.peds.active.find((q) => q.id === o.whoId);
          if (p === undefined || p.evading) continue;
          const path = this.tracks.tracks[tv.trackIdx].path;
          const h = path.nearest(p.x, p.z, tv.s + 5, 40, this.out);
          this.makeEvade(p, path, h.s, h.lateral, true);
        } else {
          for (const r of this.riders) if (r.id === o.whoId) r.leaving = true;
        }
      }
    }
  }

  // ───────────────────────── obstacle scan and evasion ─────────────────────────

  private scanTram(tv: TramView, time: number): void {
    const tg = this.tracks.tracks[tv.trackIdx];
    const path = tg.path;
    const nose = tv.s;
    const speed = Math.max(0, tv.v);
    const look = Math.min(200, 45 + (speed * speed) / 2.0 + speed * 4);
    const pose = path.sample(nose);
    const nx = pose.pos[0];
    const nz = pose.pos[2];
    const curv = Math.abs(pose.curvature);
    this.cur = tv;
    this.curBest = Infinity;
    this.curNose = nose;
    this.curV = speed;
    this.curLook = look;
    this.curTrack = tv.trackIdx;
    this.curCorr = GAUGE_HALF_WIDTH + 0.3 + (curv > 0.012 ? 0.3 : 0);
    this.curSpawnT = time;
    this.curWho = 0;
    this.curWhoId = 0;
    const centre = path.sample(Math.min(path.length, nose + look * 0.5)).pos;
    const reach = look * 0.5 + 25;

    // vehicles
    const vs = this.traffic.active;
    for (let i = 0; i < vs.length; i++) {
      const v = vs[i];
      const dx = v.x - centre[0];
      const dz = v.z - centre[2];
      if (dx * dx + dz * dz > reach * reach) continue;
      if (this.tracks.nearest(v.x, v.z, 9) === null) continue;
      this.testVehicle(tv, path, v);
    }
    // riders on the track bed
    for (const r of this.riders) {
      if (r.trackIdx !== tv.trackIdx) continue;
      const ahead = r.s - 0.9 - nose;
      if (ahead > -1 && ahead < look && Math.abs(r.lat) < this.curCorr + 0.3) {
        if (ahead < this.curBest) {
          this.curBest = ahead;
          this.curRear = r.s - 0.9;
          this.curSpeed = r.v;
          this.curWho = 3;
          this.curWhoId = r.id;
        }
      }
    }
    // pedestrians: ahead of the nose and alongside the body (somebody walking beside the rails into the passing tram)
    const pd = this.peds;
    const pa = pd.active;
    const pcentre = path.sample(Math.max(0, Math.min(path.length, nose + look * 0.5 - tv.length * 0.5))).pos;
    const preach = reach + tv.length * 0.5;
    for (let i = 0; i < pa.length; i++) {
      const p = pa[i];
      const dx = p.x - pcentre[0];
      const dz = p.z - pcentre[2];
      if (dx * dx + dz * dz > preach * preach) continue;
      if (p.state === PedState.Boarding || p.state === PedState.Alighting) continue; // at the doors, not in the way
      if (this.tracks.nearest(p.x, p.z, 9) === null) continue;
      this.testPed(tv, path, p, time);
    }
    const o = this.obs[tv.index];
    if (this.curBest < Infinity) {
      o.valid = true;
      o.gap = this.curBest;
      o.rear = this.curRear;
      o.speed = this.curSpeed;
      o.t = time;
      o.who = this.curWho;
      o.whoId = this.curWhoId;
    }
  }

  private testVehicle(tv: TramView, path: { nearest: (x: number, z: number, h?: number, w?: number, o?: TrackNearest) => TrackNearest; sample: (s: number) => { tangent: [number, number, number] } }, v: Vehicle): void {
    const h = path.nearest(v.x, v.z, this.curNose + this.curLook * 0.5, this.curLook * 0.5 + 30, this.out);
    const ahead0 = h.s - this.curNose;
    if (ahead0 < -v.len - 2 || ahead0 > this.curLook + v.len) return;
    const tg = path.sample(h.s).tangent;
    const tyaw = Math.atan2(-tg[0], -tg[2]);
    let d = v.yaw - tyaw;
    d = Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
    const sinT = Math.abs(Math.sin(d));
    const cosT = Math.abs(Math.cos(d));
    const latExt = (v.len / 2) * sinT + (v.wid / 2) * cosT;
    const alongExt = (v.len / 2) * cosT + (v.wid / 2) * sinT;
    if (Math.abs(h.lateral) - latExt > this.curCorr) return;
    const rear = h.s - alongExt;
    if (rear + 2 * alongExt < this.curNose - 0.2) return;
    const gap = rear - this.curNose;
    // speed of the vehicle along the track direction
    const vx = -Math.sin(v.yaw) * v.v;
    const vz = -Math.cos(v.yaw) * v.v;
    const along = vx * tg[0] + vz * tg[2];
    if (gap < this.curBest) {
      this.curBest = gap;
      this.curRear = rear;
      this.curSpeed = Math.max(0, along);
      this.curWho = 1;
      this.curWhoId = v.id;
    }
  }

  private testPed(tv: TramView, path: { nearest: (x: number, z: number, h?: number, w?: number, o?: TrackNearest) => TrackNearest; sample: (s: number) => { pos: [number, number, number]; tangent: [number, number, number] } }, p: Ped, time: number): void {
    const h = path.nearest(p.x, p.z, this.curNose + this.curLook * 0.5 - tv.length * 0.5, this.curLook * 0.5 + 30 + tv.length * 0.5, this.out);
    const ahead = h.s - this.curNose;
    if (ahead < -tv.length - 1 || ahead > this.curLook + 10) return;
    const alongside = ahead < -1;
    const lat = h.lateral;
    const foul = Math.abs(lat) < this.curCorr + 0.1;
    const v = this.curV;
    if (foul && !alongside) {
      // the driver sees them
      const rear = h.s - 0.3;
      const gap = rear - this.curNose;
      if (gap < this.curBest) {
        this.curBest = gap;
        this.curRear = rear;
        this.curSpeed = 0;
        this.curWho = 2;
        this.curWhoId = p.id;
      }
    }
    // reaction
    const bell = tv.bell || tv.horn;
    const attention = p.attention;
    const tReact = bell ? 9 : attention > 0.5 ? 6 : 3.0;
    const tta = ahead / Math.max(v, 1.5);
    const hearing = (bell && ahead < 70) ? (attention > 0.12 ? 1 : 0.6) : 0;
    // somebody waiting at a kerb right beside the rails steps back when a slow or stopped tram is close
    if (!foul && !p.evading && p.state === PedState.Waiting && p.reactUntil < time && Math.abs(lat) < GAUGE_HALF_WIDTH + 0.7 && ahead > -2 && ahead < 25 && v < 0.7) {
      this.makeEvade(p, path, h.s, lat, false);
      p.reactUntil = time + 20;
      return;
    }
    if (foul && !p.evading && (alongside || tta < tReact || ahead < 14 || hearing > 0.9) && v > 0.7) {
      this.makeEvade(p, path, h.s, lat, bell);
    } else if (!foul && bell && ahead < 60 && ahead > 0 && Math.abs(lat) < 6 && !p.evading && p.state === PedState.Walking && p.committed === false) {
      // someone walking towards the track hears the bell: they stop at the edge (handled by the crossing rule: tramSafe(bell))
      p.reactUntil = time + 1.5;
    }
  }

  private makeEvade(p: Ped, path: { sample: (s: number) => { pos: [number, number, number]; tangent: [number, number, number] }; offsetPoint?: unknown }, s: number, lat: number, bell: boolean): void {
    const pose = path.sample(s);
    const tx = pose.tangent[0];
    const tz = pose.tangent[2];
    const l = hyp(tx, tz) || 1;
    // left normal (tz, -tx)
    const nxl = tz / l;
    const nzl = -tx / l;
    const clear = GAUGE_HALF_WIDTH + 1.7;
    let side = lat >= 0 ? 1 : -1;
    if (Math.abs(lat) < 0.25) side = (p.id & 1) === 0 ? 1 : -1;
    // do not run onto the neighbouring track
    for (let attempt = 0; attempt < 2; attempt++) {
      const x = pose.pos[0] + nxl * side * clear;
      const z = pose.pos[2] + nzl * side * clear;
      const hit = this.tracks.nearest(x, z, 1.9);
      if (hit === null || attempt === 1) {
        this.peds.evade(p, x, z, bell);
        return;
      }
      side = -side;
    }
  }

  // ───────────────────────── collisions ─────────────────────────

  private collide(tv: TramView, time: number): void {
    const st = this.sim.trams[tv.index];
    const mods = st.tram.state.modules;
    const spec = st.tram.spec;
    const v = tv.v;
    const sweep = Math.abs(v) * this.tickDt;
    const w = spec.width / 2;
    const vs = this.traffic.active;
    const pa = this.peds.active;
    const bus = tv.player ? this.sim.bus : null;
    // bounding circle of the whole tram: skip everything farther than that
    const mid = mods[Math.min(3, mods.length - 1)].pos;
    const bound = tv.length * 0.5 + 10;
    for (let m = 0; m < mods.length && m < spec.moduleLengths.length; m++) {
      const pose = mods[m];
      const hl = spec.moduleLengths[m] / 2 + sweep / 2;
      // sweep forward half a step along the heading so fast trams cannot skip over thin agents
      const fx = -Math.sin(pose.yaw);
      const fz = -Math.cos(pose.yaw);
      const cx = pose.pos[0] + fx * sweep * 0.5 * Math.sign(v || 1);
      const cz = pose.pos[2] + fz * sweep * 0.5 * Math.sign(v || 1);
      const reach = spec.moduleLengths[m] / 2 + 8 + sweep;
      for (let i = 0; i < vs.length; i++) {
        const a = vs[i];
        const bx = a.x - mid[0];
        const bz = a.z - mid[2];
        if (bx * bx + bz * bz > (bound + 8) * (bound + 8)) continue;
        const dx = a.x - cx;
        const dz = a.z - cz;
        if (dx * dx + dz * dz > reach * reach) continue;
        const g = obbGap(a.x, a.z, a.yaw, a.len / 2, a.wid / 2, cx, cz, pose.yaw, hl, w);
        if (g <= 0) this.onHit(tv, bus, 'car', a.id, v, a.v, time, () => (a.frozenUntil = time + 14));
        else if (g < 0.3 && Math.abs(v) > 2) this.onNear(tv, a.id, time);
      }
      for (let i = 0; i < pa.length; i++) {
        const p = pa[i];
        if ((p.state === PedState.Boarding || p.state === PedState.Alighting) && p.hitUntil <= time) continue;
        const bx = p.x - mid[0];
        const bz = p.z - mid[2];
        if (bx * bx + bz * bz > (bound + 8) * (bound + 8)) continue;
        const dx = p.x - cx;
        const dz = p.z - cz;
        if (dx * dx + dz * dz > reach * reach) continue;
        const g = circleObbGap(p.x, p.z, 0.28, cx, cz, pose.yaw, hl, w);
        if (g <= 0 && p.hitUntil <= time) {
          this.lastHit = `ped ${p.id} kind ${p.kind} state ${p.state} module ${m} at (${p.x.toFixed(1)},${p.z.toFixed(1)}) gap ${g.toFixed(2)} v=${v.toFixed(2)} edge ${p.edge} s ${p.s.toFixed(1)} dir ${p.dir} committed ${p.committed} xing ${p.xing !== null} spawnAge ${(time - p.born).toFixed(1)} purpose ${p.purpose} free ${p.free} leader ${p.leaderId} ` + (p.edge >= 0 ? JSON.stringify({ len: this.peds.graph.edges[p.edge].len, kind: this.peds.graph.edges[p.edge].kind, xings: this.peds.graph.edges[p.edge].xings.map((x) => [x.sa.toFixed(1), x.sb.toFixed(1), x.trams.length, x.chainEnd]) }) : '');
          this.onHit(tv, bus, 'pedestrian', 100000 + p.id, v, p.speed, time, () => {
            // push away from the track, to the side the pedestrian is on
            const rx = Math.cos(pose.yaw);
            const rz = -Math.sin(pose.yaw);
            const lat = (p.x - pose.pos[0]) * rx + (p.z - pose.pos[2]) * rz;
            const side = lat >= 0 ? 1 : -1;
            // step back to just outside the body (and its swing on curves)
            const move = side * (w + 0.9) - lat;
            this.peds.knock(p, rx * move, rz * move);
          });
        } else if (g > 0 && g < 0.35 && Math.abs(v) > 2) this.onNear(tv, 100000 + p.id, time);
      }
    }
    for (const r of this.riders) {
      if (r.trackIdx !== tv.trackIdx) continue;
      const ahead = tv.s - r.s;
      if (ahead > 0 && ahead < tv.length && Math.abs(r.lat) < w + 0.3) this.onHit(tv, bus, 'car', 200000 + r.id, v, r.v, time, () => (r.leaving = true));
    }
  }

  private onHit(tv: TramView, bus: Simulation['bus'] | null, kind: 'car' | 'pedestrian', id: number, v: number, otherV: number, time: number, react: () => void): void {
    const last = this.hit.get(id);
    react();
    if (last !== undefined && time - last < 3) {
      this.hit.set(id, time);
      return;
    }
    this.hit.set(id, time);
    const closing = Math.abs(v - otherV);
    if (Math.abs(v) < 0.4) return; // somebody walked into a standing tram: not a driving event
    if (bus !== null) {
      this.stats.collisions++;
      if (kind === 'car') this.stats.collisionsCar++;
      else this.stats.collisionsPed++;
      bus.emit({ type: 'collision', with: kind, speed: closing });
      this.sim.line.penalise('rules', kind === 'pedestrian' ? -50 : -30, kind === 'pedestrian' ? 'Collision avec un piéton' : 'Collision avec un véhicule');
    } else this.stats.aiCollisions++;
  }

  private onNear(tv: TramView, id: number, time: number): void {
    if (!tv.player) return;
    const last = this.near.get(id);
    if (last !== undefined && time - last < 6) {
      this.near.set(id, time);
      return;
    }
    this.near.set(id, time);
    this.stats.nearMisses++;
    this.sim.line.penalise('comfort', -1, 'Quasi-collision');
  }

  // ───────────────────────── track riders ─────────────────────────

  updateRiders(dt: number, time: number): void {
    const R = this.riders;
    for (let i = R.length - 1; i >= 0; i--) {
      const r = R[i];
      r.px = r.x;
      r.pz = r.z;
      r.pyaw = r.yaw;
      r.s += r.v * dt;
      const tg = this.tracks.tracks[r.trackIdx];
      if (!r.leaving && r.s - r.born > r.leaveAt) r.leaving = true;
      if (r.leaving) r.lat += Math.sign(r.lat || 1) * Math.min(0.9 * dt * 3, 3.2 - Math.abs(r.lat)) * (Math.abs(r.lat) < 3.2 ? 1 : 0);
      const pt = tg.path.offsetPoint(r.s, r.lat, 0);
      r.x = pt[0];
      r.z = pt[2];
      r.yaw = tg.path.yawAt(r.s);
      if (r.s >= tg.path.length - 5 || (r.leaving && Math.abs(r.lat) >= 3.1 && r.s - r.born > r.leaveAt + 40) || time - r.born > 240) R.splice(i, 1);
    }
  }
}

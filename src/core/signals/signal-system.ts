/**
 * SignalSystem: all junction controllers of the line plus the queries other modules use.
 *
 * Query API (allocation-free, valid for every crossing id of the world data):
 *   roadState(crossingId)            lamps for road users and pedestrians, phase, tram ETA / occupancy
 *   tramAspect(crossingId, trackId)  aspect of the tram signal facing `trackId` at that crossing's junction
 *   isOccupiedByTram(crossingId)     a tram body is on the crossing
 *   tramEta(crossingId)              seconds until the nearest tram reaches the crossing edge
 *   nextSignal(trackId, s, horizon, out)  what a driver sees ahead (stop line, aspect)
 *
 * Trams are registered with `addTram`. `step(dt)` must run after the trams moved. `signalPassedAtDanger` is emitted on
 * the bus given at registration (the main bus for the player; AI trams use their own bus), once per passage.
 *
 * Signal HEAD positions are not computed here (the renderer derives them); `stopLineS(crossing)` tells where the
 * signal stands along the track.
 */
import type { IEventBus, ITrackPath } from '../contracts.ts';
import type { Tram } from '../tram/tram.ts';
import { hashSeed } from '../line/passengers.ts';
import type { CrossingData } from '../../world/schema.ts';
import { Approach, Junction, HOLD_AFTER_CLEAR } from './junction.ts';
import { stopLineS } from './types.ts';
import type { RoadSignalState, SignalAhead, SpadRecord, TramAspect } from './types.ts';

const DETECT_MAX = 280;
const ETA_MAX = 22;
const ETA_SPEED_FLOOR = 3;
const WAIT_DIST = 25;
const READY_DIST = 180;
const MAX_LOG = 64;

const isOpen = (p: string) => p === 'released' || p === 'opening' || p === 'open';
/** True when the nose is within 3 m of one of the stop points (standing at a platform). */
function nearAnyStop(sl: readonly number[] | undefined, nose: number): boolean {
  if (sl === undefined) return false;
  for (let i = 0; i < sl.length; i++) if (Math.abs(sl[i] - nose) <= 3) return true;
  return false;
}

interface TrackedTram {
  id: string;
  tram: Tram;
  bus: IEventBus | null;
  prevS: number;
  length: number;
}

export interface SignalSystemOptions {
  seed?: number;
  /** Maximum distance between crossings of the same road to be controlled as one junction, m. */
  junctionRadius?: number;
}

export class SignalSystem {
  readonly junctions: Junction[] = [];
  readonly approaches: Approach[] = [];
  /** Violations by any tram, newest last, capped. */
  readonly spadLog: SpadRecord[] = [];
  spadCount = 0;
  time = 0;

  private readonly byCrossing = new Map<string, Approach>();
  private readonly byTrack = new Map<string, Approach[]>();
  private readonly unsignalisedState = new Map<string, RoadSignalState>();
  private readonly trams: TrackedTram[] = [];
  private readonly stopsByTrack = new Map<string, readonly number[]>();

  constructor(crossings: readonly CrossingData[], tracks: ReadonlyMap<string, ITrackPath>, opts: SignalSystemOptions = {}) {
    const seed = opts.seed ?? 1;
    const radius = opts.junctionRadius ?? 40;
    const world = (c: CrossingData): [number, number] | null => {
      const t = tracks.get(c.trackId);
      if (t === undefined) return null;
      const p = t.sample(c.s).pos;
      return [p[0], p[2]];
    };
    const all: Approach[] = [];
    for (const c of crossings) {
      if (!tracks.has(c.trackId)) continue;
      const a = new Approach(c.id, c.id, c.trackId, stopLineS(c), c.s, c.width, c.signalised);
      this.byCrossing.set(c.id, a);
      all.push(a);
      let list = this.byTrack.get(c.trackId);
      if (list === undefined) {
        list = [];
        this.byTrack.set(c.trackId, list);
      }
      list.push(a);
      this.approaches.push(a);
    }
    for (const l of this.byTrack.values()) l.sort((x, y) => x.stopLine - y.stopLine);

    // group signalised crossings of the same road (or same kind when roadless) that are close together
    const sig = crossings.filter((c) => c.signalised && this.byCrossing.has(c.id));
    const parent = sig.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const pos = sig.map(world);
    for (let i = 0; i < sig.length; i++) {
      for (let j = i + 1; j < sig.length; j++) {
        const a = sig[i];
        const b = sig[j];
        if (a.roadId !== b.roadId || (a.roadId === undefined && a.kind !== b.kind)) continue;
        const pa = pos[i];
        const pb = pos[j];
        if (pa === null || pb === null) continue;
        if (Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) <= radius) parent[find(i)] = find(j);
      }
    }
    const groups = new Map<number, CrossingData[]>();
    for (let i = 0; i < sig.length; i++) {
      const r = find(i);
      let g = groups.get(r);
      if (g === undefined) groups.set(r, (g = []));
      g.push(sig[i]);
    }
    let n = 0;
    for (const members of groups.values()) {
      const apps = members.map((m) => this.byCrossing.get(m.id)!);
      const width = Math.max(...members.map((m) => m.width));
      const id = `junction-${members[0].id}`;
      const jn = new Junction(id, apps, width, hashSeed(seed, n++, 7));
      for (const a of apps) a.junction = jn;
      this.junctions.push(jn);
    }
    for (const a of all) {
      if (a.junction === null) {
        this.unsignalisedState.set(a.crossingId, {
          controlled: false,
          vehicle: 'giveWay',
          pedestrian: 'giveWay',
          phase: 'unsignalised',
          timeInPhase: 0,
          tramPriority: true,
          tramApproaching: false,
          tramOccupied: false,
          tramEta: Infinity,
        });
      }
    }
  }

  /**
   * Stop points (nose positions) of a track. A tram that still has a station stop between itself and a stop line is not
   * counted as approaching that signal until it has left the platform (its doors closed), which avoids calling the
   * signal for a tram that is about to stand at a platform.
   */
  setStops(trackId: string, stopS: readonly number[]): void {
    this.stopsByTrack.set(trackId, [...stopS].sort((a, b) => a - b));
  }

  addTram(id: string, tram: Tram, o: { bus?: IEventBus } = {}): void {
    const length = tram.spec.moduleLengths.reduce((a, b) => a + b, 0);
    this.trams.push({ id, tram, bus: o.bus ?? null, prevS: tram.state.s, length });
  }

  removeAll(): void {
    this.trams.length = 0;
  }

  removeTram(id: string): void {
    const i = this.trams.findIndex((t) => t.id === id);
    if (i >= 0) this.trams.splice(i, 1);
  }

  /** Call after teleporting a tram so that no passage is inferred from the jump. */
  syncTram(id: string): void {
    for (const t of this.trams) if (t.id === id) t.prevS = t.tram.state.s;
  }

  reset(): void {
    this.time = 0;
    this.spadCount = 0;
    this.spadLog.length = 0;
    for (const j of this.junctions) j.reinit();
    for (const t of this.trams) t.prevS = t.tram.state.s;
  }

  // ───────────────────────── queries ─────────────────────────

  roadState(crossingId: string): Readonly<RoadSignalState> {
    const a = this.byCrossing.get(crossingId);
    if (a === undefined) throw new Error(`SignalSystem: unknown crossing '${crossingId}'`);
    if (a.junction !== null) return a.junction.state;
    const s = this.unsignalisedState.get(crossingId)!;
    return s;
  }

  hasCrossing(crossingId: string): boolean {
    return this.byCrossing.has(crossingId);
  }

  tramAspect(crossingId: string, trackId: string): TramAspect {
    const a = this.byCrossing.get(crossingId);
    if (a === undefined) throw new Error(`SignalSystem: unknown crossing '${crossingId}'`);
    if (a.junction === null) return 'proceed';
    if (a.trackId === trackId) return a.aspect;
    const ap = a.junction.approaches;
    for (let i = 0; i < ap.length; i++) if (ap[i].trackId === trackId) return ap[i].aspect;
    return 'proceed';
  }

  isOccupiedByTram(crossingId: string): boolean {
    const a = this.byCrossing.get(crossingId);
    return a !== undefined && a.onCrossing;
  }

  tramEta(crossingId: string): number {
    const a = this.byCrossing.get(crossingId);
    return a === undefined ? Infinity : a.eta;
  }

  /**
   * The nearest tram signal ahead of a nose at `s` on `trackId`, within `horizon` metres. A signal whose stop line
   * the nose has already passed is no longer ahead. Returns false when there is none.
   */
  nextSignal(trackId: string, s: number, horizon: number, out: SignalAhead): boolean {
    const list = this.byTrack.get(trackId);
    if (list === undefined) return false;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (!a.signalised || a.stopLine < s - 0.25) continue;
      const d = a.stopLine - s;
      if (d > horizon) return false;
      out.signalId = a.id;
      out.crossingId = a.crossingId;
      out.stopLine = a.stopLine;
      out.distance = d;
      out.aspect = a.aspect;
      return true;
    }
    return false;
  }

  // ───────────────────────── simulation ─────────────────────────

  step(dt: number): void {
    if (!(dt > 0)) return;
    this.time += dt;
    const trams = this.trams;
    // 1. violations, judged against the aspect the driver has been looking at
    for (let k = 0; k < trams.length; k++) {
      const T = trams[k];
      const st = T.tram.state;
      const list = this.byTrack.get(st.trackId);
      if (list !== undefined && st.s - T.prevS < 5 && st.s > T.prevS) {
        for (let i = 0; i < list.length; i++) {
          const a = list[i];
          if (!a.signalised) continue;
          if (a.stopLine > T.prevS && a.stopLine <= st.s && a.aspect === 'stop' && st.v > 0.3) this.spad(T, a);
        }
      }
    }
    // 2. detection
    for (let i = 0; i < this.approaches.length; i++) {
      const a = this.approaches[i];
      const wasCommitted = a.committed;
      let requested = false;
      let onCrossing = false;
      let committed = false;
      let eta = Infinity;
      for (let k = 0; k < trams.length; k++) {
        const T = trams[k];
        const st = T.tram.state;
        if (st.trackId !== a.trackId) continue;
        const nose = st.s;
        const tail = nose - T.length;
        if (nose >= a.edgeIn && tail <= a.edgeOut) onCrossing = true;
        if (nose > a.stopLine - 0.5 && tail <= a.edgeOut + 1) committed = true;
        const d = a.stopLine - nose;
        const dEdge = a.edgeIn - nose;
        if (dEdge > -0.1) {
          const v = st.v > 0 ? st.v : 0;
          const e = v > 0.3 ? dEdge / v : dEdge < 15 ? 5 : Infinity;
          if (e < eta && dEdge < 400) eta = e;
        }
        if (d > -0.5 && d <= DETECT_MAX) {
          const v = st.v > 0 ? st.v : 0;
          const doorsOpen = isOpen(st.doorsLeft.phase) || isOpen(st.doorsRight.phase);
          const standing = v < 0.5;
          // a station stop in between: only a tram that has finished at the platform and shut its doors counts
          let stopBetween = false;
          const sl = this.stopsByTrack.get(a.trackId);
          if (sl !== undefined) {
            for (let q = 0; q < sl.length; q++) {
              if (sl[q] > nose + 3 && sl[q] < a.stopLine - 5) {
                stopBetween = true;
                break;
              }
            }
          }
          if (standing) {
            if (!doorsOpen && (!stopBetween || nearAnyStop(sl, nose)) && (d < WAIT_DIST || d < READY_DIST)) requested = true;
          } else if (!stopBetween && d / Math.max(v, ETA_SPEED_FLOOR) <= ETA_MAX) requested = true;
        }
      }
      a.requested = requested;
      a.onCrossing = onCrossing;
      a.committed = committed;
      a.eta = eta;
      if (wasCommitted && !committed) a.hold = HOLD_AFTER_CLEAR;
      else if (a.hold > 0) a.hold = Math.max(0, a.hold - dt);
      if (a.junction === null) {
        const s = this.unsignalisedState.get(a.crossingId)!;
        s.tramOccupied = onCrossing;
        s.tramEta = eta;
        s.tramApproaching = eta < 15 || onCrossing;
        s.timeInPhase += dt;
      }
    }
    // 3. controllers
    for (let i = 0; i < this.junctions.length; i++) this.junctions[i].step(dt);
    for (let k = 0; k < trams.length; k++) trams[k].prevS = trams[k].tram.state.s;
  }

  private spad(T: TrackedTram, a: Approach): void {
    this.spadCount++;
    const rec: SpadRecord = { tramId: T.id, signalId: a.id, time: this.time, speed: T.tram.state.v };
    if (this.spadLog.length >= MAX_LOG) this.spadLog.shift();
    this.spadLog.push(rec);
    T.bus?.emit({ type: 'signalPassedAtDanger', signalId: a.id });
  }
}

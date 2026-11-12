/**
 * Signal controller of one junction (one or more `CrossingData` that belong together, typically the crossing of both
 * tracks by the same road).
 *
 * Cycle: roadGreen -> roadAmber (3 s) -> clearToTram (all red, depends on crossing width) -> tram
 *        -> tramEnding (2 s, tram aspect 'transition') -> clearToRoad (all red) -> roadGreen ...
 * Without trams it simply cycles ("other phase" = the road is red, the tram signal stays at stop until a tram asks).
 *
 * Tram priority: an approaching tram (detected by distance / ETA, or waiting at the line) cuts the road green short
 * down to MIN_GREEN while pedestrians still get their clearance time, then amber, all-red clearance, and only then
 * the tram signal goes to 'proceed'. It stays at proceed until the tram has cleared the junction. A request that comes
 * too late is NOT rushed: the aspect stays at stop until the safe sequence has completed (the tram has to stop).
 */
import { mulberry32 } from '../tram/ride.ts';
import type { JunctionPhase, PedLight, RoadLight, RoadSignalState, TramAspect } from './types.ts';

export const AMBER = 3;
export const MIN_GREEN = 7;
export const MIN_WALK = 4;
export const TRAM_ENDING = 2;
export const MAX_TRAM_PHASE = 60;
export const ROAD_STARVATION = 90;
/** Time a tram signal stays at proceed after the tram has cleared, so that a following tram can be served. */
export const HOLD_AFTER_CLEAR = 3;

export class Approach {
  requested = false;
  /** Physically on the crossing. */
  onCrossing = false;
  /** From the stop line until the tail has cleared the crossing. */
  committed = false;
  eta = Infinity;
  hold = 0;
  /** Seconds the 'transition' aspect has been shown. */
  trans = 0;
  aspect: TramAspect = 'stop';
  /** Set by the system. */
  junction: Junction | null = null;
  readonly id: string;
  readonly crossingId: string;
  readonly trackId: string;
  readonly stopLine: number;
  readonly crossingS: number;
  readonly width: number;
  readonly signalised: boolean;
  constructor(id: string, crossingId: string, trackId: string, stopLine: number, crossingS: number, width: number, signalised: boolean) {
    this.id = id;
    this.crossingId = crossingId;
    this.trackId = trackId;
    this.stopLine = stopLine;
    this.crossingS = crossingS;
    this.width = width;
    this.signalised = signalised;
  }
  get edgeIn(): number {
    return this.crossingS - this.width / 2;
  }
  get edgeOut(): number {
    return this.crossingS + this.width / 2;
  }
}

export class Junction {
  readonly state: RoadSignalState = {
    controlled: true,
    vehicle: 'green',
    pedestrian: 'walk',
    phase: 'roadGreen',
    timeInPhase: 0,
    tramPriority: true,
    tramApproaching: false,
    tramOccupied: false,
    tramEta: Infinity,
  };
  phase: JunctionPhase = 'roadGreen';
  t = 0;
  readonly pedClear: number;
  readonly pedClearVeh: number;
  readonly clearToTramT: number;
  readonly clearToRoadT: number;
  private plannedGreen: number;
  private plannedTram: number;
  private reqAt = -1;
  private tramTotal = 0;
  private sinceRoadGreen = 0;
  private rng: () => number;
  private readonly greenRange: [number, number];
  private readonly tramRange: [number, number];

  readonly id: string;
  readonly approaches: Approach[];
  private readonly seed: number;

  constructor(id: string, approaches: Approach[], width: number, seed: number) {
    this.id = id;
    this.approaches = approaches;
    this.seed = seed;
    this.rng = mulberry32(seed);
    this.pedClear = Math.max(5, width / 1.2);
    this.pedClearVeh = Math.max(1, this.pedClear - AMBER);
    this.clearToTramT = 1.5 + width / 9;
    this.clearToRoadT = 1.5 + width / 12;
    this.greenRange = [16, 28];
    this.tramRange = [10, 22];
    this.plannedGreen = 0;
    this.plannedTram = 0;
    this.reinit();
  }

  /** Back to the deterministic initial state (restart). */
  reinit(): void {
    const rng = (this.rng = mulberry32(this.seed));
    this.plannedGreen = this.drawGreen();
    this.plannedTram = this.drawTram();
    this.reqAt = -1;
    this.tramTotal = 0;
    this.sinceRoadGreen = 0;
    for (const a of this.approaches) {
      a.requested = a.onCrossing = a.committed = false;
      a.aspect = 'stop';
      a.trans = 0;
      a.hold = 0;
      a.eta = Infinity;
    }
    this.phase = 'roadGreen';
    this.t = 0;
    // random starting point inside the cycle
    const durs: [JunctionPhase, number][] = [
      ['roadGreen', this.plannedGreen],
      ['roadAmber', AMBER],
      ['clearToTram', this.clearToTramT],
      ['tram', this.plannedTram],
      ['tramEnding', TRAM_ENDING],
      ['clearToRoad', this.clearToRoadT],
    ];
    const total = durs.reduce((a, d) => a + d[1], 0);
    let u = rng() * total;
    for (const [p, d] of durs) {
      if (u < d) {
        this.phase = p;
        this.t = u;
        break;
      }
      u -= d;
    }
    this.sync();
  }

  private drawGreen(): number {
    return this.greenRange[0] + this.rng() * (this.greenRange[1] - this.greenRange[0]);
  }
  private drawTram(): number {
    return this.tramRange[0] + this.rng() * (this.tramRange[1] - this.tramRange[0]);
  }

  private go(p: JunctionPhase): void {
    if (p === 'roadGreen') {
      this.plannedGreen = this.drawGreen();
      this.reqAt = -1;
      this.tramTotal = 0;
      this.sinceRoadGreen = 0;
    }
    if (p === 'tram') this.plannedTram = this.drawTram();
    this.phase = p;
    this.t = 0;
  }

  step(dt: number): void {
    this.t += dt;
    if (this.phase !== 'roadGreen') this.sinceRoadGreen += dt;
    let req = false;
    let occ = false;
    let hold = false;
    const ap = this.approaches;
    for (let i = 0; i < ap.length; i++) {
      const a = ap[i];
      if (a.requested) req = true;
      if (a.committed) occ = true;
      if (a.hold > 0) hold = true;
    }
    switch (this.phase) {
      case 'roadGreen': {
        if (req && this.reqAt < 0) this.reqAt = this.t;
        if (this.t >= this.greenEnd()) this.go('roadAmber');
        break;
      }
      case 'roadAmber':
        if (this.t >= AMBER) this.go('clearToTram');
        break;
      case 'clearToTram':
        if (this.t >= this.clearToTramT) this.go('tram');
        break;
      case 'tram': {
        this.tramTotal += dt;
        const keep = req || occ || hold;
        if ((this.t >= this.plannedTram && !keep) || (this.tramTotal >= MAX_TRAM_PHASE && !occ)) this.go('tramEnding');
        break;
      }
      case 'tramEnding':
        if (req && this.tramTotal < MAX_TRAM_PHASE) {
          // Road is still red: re-serve at once instead of cycling through the road green.
          this.phase = 'tram';
          this.t = 0;
        } else if (this.t >= TRAM_ENDING && !occ) this.go('clearToRoad');
        break;
      case 'clearToRoad':
        if (req && this.sinceRoadGreen < ROAD_STARVATION && this.tramTotal < MAX_TRAM_PHASE) {
          this.phase = 'tram';
          this.t = 0;
        } else if (this.t >= this.clearToRoadT) this.go('roadGreen');
        break;
    }
    this.sync(dt);
  }

  /** Planned or tram-shortened end of the road green, seconds after green start. */
  greenEnd(): number {
    let end = this.plannedGreen;
    if (this.reqAt >= 0) end = Math.min(end, Math.max(MIN_GREEN, Math.max(this.reqAt, MIN_WALK) + this.pedClearVeh));
    return Math.max(end, MIN_WALK + this.pedClearVeh);
  }

  /** Publishes lamps, aspects and the public state. */
  private sync(dt = 0): void {
    const s = this.state;
    let vehicle: RoadLight = 'red';
    let ped: PedLight = 'dontWalk';
    switch (this.phase) {
      case 'roadGreen': {
        vehicle = 'green';
        ped = this.t < this.greenEnd() - this.pedClearVeh ? 'walk' : 'clearing';
        break;
      }
      case 'roadAmber':
        vehicle = 'amber';
        ped = 'clearing';
        break;
      default:
        break;
    }
    s.vehicle = vehicle;
    s.pedestrian = ped;
    s.phase = this.phase;
    s.timeInPhase = this.t;
    let appr = false;
    let occ = false;
    let eta = Infinity;
    for (let i = 0; i < this.approaches.length; i++) {
      const a = this.approaches[i];
      if (a.requested) appr = true;
      if (a.onCrossing) occ = true;
      if (a.eta < eta) eta = a.eta;
      let asp: TramAspect = 'stop';
      if (this.phase === 'tram' && (a.requested || a.committed || a.hold > 0)) {
        asp = 'proceed';
        a.trans = 0;
      } else if (this.phase === 'tram' || this.phase === 'tramEnding') {
        // proceed is ending: show the transition aspect for TRAM_ENDING seconds, then stop
        if (a.aspect === 'proceed') {
          asp = 'transition';
          a.trans = 0;
        } else if (a.aspect === 'transition') {
          a.trans += dt;
          asp = a.trans < TRAM_ENDING ? 'transition' : 'stop';
        }
      }
      a.aspect = asp;
    }
    s.tramApproaching = appr;
    s.tramOccupied = occ;
    s.tramEta = eta;
  }
}

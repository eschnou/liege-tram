/**
 * TramDriver: a careful professional driver. Produces a `TramControlState` every step; drives the player's tram in
 * "ride" mode and the AI trams.
 *
 * Usage (per fixed step, before `tram.step`):
 *   driver.obstacleAhead(gap, speed);      // optional, call every step while an obstacle exists (latched for one update)
 *   driver.signalAhead(distance, aspect);  // optional, nearest tram signal ahead
 *   driver.pedestrianCrossingAhead(near, far);
 *   driver.mayDepart = line.canDepart;     // passenger exchange / timetable gate (default true)
 *   const controls = driver.update(dt, env.state);
 *   tram.step(dt, controls, env.state);
 *
 * Behaviour
 *  - Start-up: pantograph up only when there is wire above it (waits for contact; on a catenary-free section it
 *    stays down and the tram starts on battery), reverser forward, dead-man held, lights per environment.
 *  - Pantograph: lowered shortly before the wire ends (at standstill when the wire ends within 30 m of a stop),
 *    raised again so that it is up when the wire starts (on the move; at standstill only when the wire is already
 *    above it). Wire gaps shorter than 15 m are ridden through with the arm up. Never raised under no wire.
 *  - Speed: tracks min(limit - margin, braking envelope to every lower limit / curve cap ahead, stop curves).
 *    Braking curves use a design deceleration = min(comfort, 70 % of what the adhesion allows) so low adhesion
 *    automatically means earlier, gentler braking. Sand is used when adhesion is poor.
 *  - Station stops: constant-deceleration curve that ends in an exponential creep (v = 2 d), stops within a few cm to
 *    ~0.3 m of the mark. Doors released on the platform side at standstill, closed when the exchange is done and
 *    `mayDepart`; bell when leaving.
 *  - Obstacles / red signals: stops short (standoff), follows slower leaders at a safe gap, emergency brake only if the
 *    service brake can no longer stop in time.
 *  - Comfort: acceleration <= 0.9 m/s2, master slewed so that jerk stays ~1 m/s3, lateral acceleration <= 0.9 m/s2.
 */
import type { EnvState, ITrackPath, TramControlState } from '../contracts.ts';
import { SpeedProfile } from '../line/speedProfile.ts';
import type { StopPoint } from '../line/stops.ts';
import { defaultControls } from '../tram/controls.ts';
import type { Tram } from '../tram/tram.ts';
import type { TrackSample } from '../contracts.ts';

export type DriverEnv = Pick<EnvState, 'adhesion' | 'wetness' | 'rain' | 'snow' | 'fog' | 'sunElevation'>;

export type DriverPhase = 'startup' | 'running' | 'dwell' | 'terminated';
export type DwellStep = 'release' | 'open' | 'closing' | 'leaving';

export interface DriverOptions {
  stops: readonly StopPoint[];
  /** Comfortable service deceleration, m/s2. Default 0.9. */
  comfortDecel?: number;
  comfortAccel?: number;
  lateralAccel?: number;
  /** Kept below the limit while cruising, m/s. Default 0.7. */
  cruiseMargin?: number;
  /** Minimum time the doors stay fully open, s (when no line service gates the departure). Default 12. */
  minDwell?: number;
  /** After the last stop, run on and stop short of the end of the track (turn-back), instead of terminating there. */
  runOutAfterTerminal?: boolean;
  /** Nose stops this far before the end of the track, m. Default 6. */
  bufferClearance?: number;
}

const G = 9.81;
const K_END = 2.0; // creep law v = K_END * d
const KV = 1.6;
const SIGNAL_STANDOFF = 2.0;
const OBSTACLE_STANDOFF = 8;
const REACTION = 1.0;
const MASTER_RATE = 1.2;
const PROXIMITY = 1.0;
/** Wire gaps shorter than this are ridden through with the pantograph raised, m. */
const MIN_WIRE_GAP = 15;
/** At standstill the pantograph is lowered when the wire ends this close ahead of it, m. */
const STILL_LOWER_DIST = 30;
/** Distance margin for raising the pantograph ahead of a wire start, m. */
const RAISE_MARGIN = 3;

const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export class TramDriver {
  readonly controls: TramControlState = defaultControls();
  readonly tram: Tram;
  readonly track: ITrackPath;
  readonly stops: readonly StopPoint[];
  phase: DriverPhase = 'startup';
  dwellStep: DwellStep = 'release';
  /** Line service gate: false keeps the doors open (passengers, timetable). */
  mayDepart = true;
  /** Index of the next stop to serve. */
  stopIdx = 0;
  /** Distance to the stop being approached or served, m (Infinity when none). */
  stopDistance = Infinity;
  /** What the planner currently follows (m/s) and why; for debugging and the demo. */
  vPlan = 0;
  reason = 'startup';
  /** Seconds the doors have been fully open at the current stop. */
  openTime = 0;

  private readonly profile: SpeedProfile;
  private readonly comfortDecel: number;
  private readonly comfortAccel: number;
  private readonly cruiseMargin: number;
  private readonly minDwell: number;
  private readonly runOut: boolean;
  private readonly bufferClearance: number;
  private readonly scratch: TrackSample;
  private readonly bodyLength: number;

  private clock = 0;
  private timer = 0;
  private aPlan = 0;
  private master = 0;
  private bellUntil = -1;
  private emergencyLatch = false;
  private signalIgnoreUntil = -1;
  private obstacleIgnoreUntil = -1;
  private forceLeave = false;
  private wiperOn = 0;
  private atBuffer = false;
  private panTimer = 0;
  // per-update inputs
  private obsGap = Infinity;
  private obsSpeed = 0;
  private sigDist = Infinity;
  private sigAspect: 'stop' | 'transition' | 'proceed' = 'proceed';
  private pedNear = Infinity;
  private pedFar = Infinity;

  constructor(tram: Tram, opts: DriverOptions) {
    this.tram = tram;
    this.track = tram.track;
    this.stops = opts.stops;
    this.comfortDecel = opts.comfortDecel ?? 0.9;
    this.comfortAccel = opts.comfortAccel ?? 0.9;
    this.cruiseMargin = opts.cruiseMargin ?? 0.7;
    this.minDwell = opts.minDwell ?? 12;
    this.runOut = opts.runOutAfterTerminal ?? false;
    this.bufferClearance = opts.bufferClearance ?? 6;
    this.bodyLength = tram.spec.moduleLengths.reduce((a, b) => a + b, 0);
    this.profile = SpeedProfile.of(tram.track, this.bodyLength, opts.lateralAccel ?? 0.9);
    this.scratch = tram.track.sample(0);
    this.reset();
  }

  /** Forget everything and look at the tram as it is now (after a teleport, restart or a mode switch). */
  reset(): void {
    const st = this.tram.state;
    this.clock = 0;
    this.timer = 0;
    this.master = 0;
    this.bellUntil = -1;
    this.emergencyLatch = false;
    this.signalIgnoreUntil = -1;
    this.obstacleIgnoreUntil = -1;
    this.forceLeave = false;
    this.atBuffer = false;
    this.openTime = 0;
    this.dwellStep = 'release';
    const c = this.controls;
    Object.assign(c, defaultControls());
    c.deadman = true;
    c.reverser = 1;
    this.managePantograph();
    this.stopIdx = 0;
    while (this.stopIdx < this.stops.length && this.stops[this.stopIdx].s < st.s - PROXIMITY - 0.5) this.stopIdx++;
    this.phase = this.pantographSettled() ? 'running' : 'startup';
    this.reason = this.phase;
    if (this.phase === 'running') this.afterStartup();
  }

  /** Report an obstacle: gap (m, nose to the obstacle's rear) and its speed along the track (m/s). One update only. */
  obstacleAhead(distance: number, speed: number): void {
    if (this.clock < this.obstacleIgnoreUntil && distance > 4) return;
    if (distance < this.obsGap) {
      this.obsGap = distance;
      this.obsSpeed = speed;
    }
  }

  /** Report the nearest tram signal ahead: distance nose -> stop line, and its aspect. One update only. */
  signalAhead(distance: number, aspect: 'stop' | 'transition' | 'proceed'): void {
    this.sigDist = distance;
    this.sigAspect = aspect;
  }

  /** A pedestrian crossing with people ahead: distance to its near and far edge. Bell and caution speed. One update only. */
  pedestrianCrossingAhead(near: number, far: number): void {
    if (near < this.pedNear) {
      this.pedNear = near;
      this.pedFar = far;
    }
  }

  /**
   * Supervisor override for an AI tram that has not moved for far too long (see `Simulation`): drops latched emergency
   * braking, ends a start-up wait, closes the doors at a stop regardless of the gate, and ignores a red tram signal and
   * reported obstacles (not trams: see `Simulation.watchdog`) for 20 s. Bounded by construction: it only acts once per call and expires by itself.
   */
  unstick(): void {
    this.emergencyLatch = false;
    this.controls.emergency = false;
    this.controls.horn = false;
    if (this.phase === 'startup') this.afterStartup();
    else if (this.phase === 'dwell') this.forceLeave = true;
    else {
      this.signalIgnoreUntil = this.clock + 20;
      this.obstacleIgnoreUntil = this.clock + 20;
    }
  }

  get currentStop(): StopPoint | undefined {
    return this.stops[this.stopIdx];
  }

  update(dt: number, env: DriverEnv): TramControlState {
    const c = this.controls;
    this.clock += dt;
    c.deadman = true;
    c.doorClose = false;
    this.applyFittings(env);
    this.panTimer += dt;
    if (this.panTimer >= 0.1) {
      this.panTimer = 0;
      this.managePantograph();
    }
    switch (this.phase) {
      case 'startup':
        this.timer += dt;
        c.reverser = 1;
        c.master = this.holdMaster(dt);
        if (this.pantographSettled() && this.timer > 1) this.afterStartup();
        break;
      case 'dwell':
        this.dwell(dt, env);
        break;
      case 'terminated':
        c.master = this.holdMaster(dt);
        c.doorRelease = 'none';
        c.bell = false;
        break;
      default:
        this.drive(dt, env);
    }
    c.bell = this.clock < this.bellUntil || (this.pedNear < 35 && this.pedFar > -2 && this.phase === 'running');
    // inputs are valid for one update
    this.obsGap = Infinity;
    this.sigDist = Infinity;
    this.pedNear = Infinity;
    this.pedFar = Infinity;
    return c;
  }

  // ───────────────────────── internals ─────────────────────────

  /**
   * First wire boundary ahead of the pantograph. `up` = distance to where the wire starts (when there is none above
   * it now), else distance to where it ends (gaps shorter than MIN_WIRE_GAP do not count). Infinity within `horizon`.
   */
  private wireBoundary(from: number, under: boolean, horizon: number): number {
    const track = this.track;
    for (let d = 1; d <= horizon; d++) {
      const w = track.hasCatenaryAt(from + d);
      if (w === under) continue;
      if (!under) return d;
      let resumes = false;
      for (let k = 1; k <= MIN_WIRE_GAP && !resumes; k++) resumes = track.hasCatenaryAt(from + d + k);
      if (!resumes) return d;
      d += MIN_WIRE_GAP;
    }
    return Infinity;
  }

  /** Whether the pantograph should be raised now (never under no wire; down before the wire ends). */
  private pantographWanted(): boolean {
    const tram = this.tram;
    const v = Math.abs(tram.state.v);
    const p = tram.pantographS;
    const under = this.track.hasCatenaryAt(p);
    if (under) {
      const still = v < 0.5;
      const dEnd = this.wireBoundary(p, true, STILL_LOWER_DIST + v * 3);
      // Once lowered (at a stop), stay down while the wire end is still close: no flip-flop when pulling away.
      const lowerDist = this.controls.pantographUp ? (still ? STILL_LOWER_DIST : v * 1.0 + 4) : STILL_LOWER_DIST + v * 3;
      return dEnd > lowerDist;
    }
    // Raising takes ~4 s to reach contact: start it so that the arm is up when the wire begins. Standing still the
    // arm is only raised once the wire is (almost) above it: a raised arm without wire is a fault.
    const dStart = this.wireBoundary(p, false, RAISE_MARGIN + v * tram.tuning.pantographRaiseTime);
    return dStart <= RAISE_MARGIN + v * (tram.tuning.pantographRaiseTime - 0.6);
  }

  private managePantograph(): void {
    this.controls.pantographUp = this.pantographWanted();
  }

  /** The pantograph has reached what the driver asked for and the tram has power. */
  private pantographSettled(): boolean {
    const st = this.tram.state;
    if (this.controls.pantographUp) return st.pantograph >= 0.98 && st.lineVoltage > 500;
    return st.pantograph <= 0.02 && st.powerSource !== 'none';
  }

  private afterStartup(): void {
    const st = this.tram.state;
    const stop = this.stops[this.stopIdx];
    this.phase = 'running';
    if (stop !== undefined && Math.abs(stop.s - st.s) <= PROXIMITY + 0.5 && Math.abs(st.v) < 0.1) this.beginDwell();
  }

  private beginDwell(): void {
    this.phase = 'dwell';
    this.dwellStep = 'release';
    this.forceLeave = false;
    this.openTime = 0;
    this.timer = 0;
    this.reason = 'dwell';
  }

  private holdMaster(dt: number): number {
    this.master += clamp(-0.3 - this.master, -MASTER_RATE * dt, MASTER_RATE * dt);
    return this.master;
  }

  private applyFittings(env: DriverEnv): void {
    const c = this.controls;
    const wet = Math.max(env.rain, env.snow);
    if (this.wiperOn === 0 && wet > 0.04) this.wiperOn = 1;
    else if (this.wiperOn !== 0 && wet < 0.02) this.wiperOn = 0;
    c.wiper = this.wiperOn === 0 ? 0 : wet > 0.5 ? 2 : 1;
    const dark = env.sunElevation < 0.1 || env.fog > 0.25 || env.rain > 0.5 || env.snow > 0.4;
    c.headlights = dark ? 1 : 0;
    c.saloonLights = env.sunElevation < 0.2;
    c.indicators = 0;
  }

  private dwell(dt: number, env: DriverEnv): void {
    const c = this.controls;
    const st = this.tram.state;
    const stop = this.stops[this.stopIdx];
    c.master = this.holdMaster(dt);
    c.sand = false;
    if (stop === undefined) {
      this.phase = 'running';
      return;
    }
    const doors = stop.side === 'left' ? st.doorsLeft : st.doorsRight;
    switch (this.dwellStep) {
      case 'release':
        c.doorRelease = stop.side;
        if (doors.phase === 'open') {
          this.dwellStep = 'open';
          this.openTime = 0;
        }
        break;
      case 'open':
        c.doorRelease = stop.side;
        this.openTime += dt;
        if (this.openTime >= this.minDwell && (this.mayDepart || this.forceLeave)) this.dwellStep = 'closing';
        break;
      case 'closing':
        c.doorRelease = 'none';
        if (st.doorsLocked && st.doorsLeft.phase === 'closed' && st.doorsRight.phase === 'closed') {
          if (stop.terminal && !this.runOut) {
            this.phase = 'terminated';
            this.reason = 'terminus';
            return;
          }
          this.dwellStep = 'leaving';
          this.timer = 0;
          this.bellUntil = this.clock + 3.5;
        }
        break;
      case 'leaving':
        this.timer += dt;
        if (this.timer >= 1.0) {
          this.stopIdx++;
          this.phase = 'running';
          this.reason = 'departing';
        }
        break;
    }
    void env;
  }

  /** Mu from the tram's own adhesion model (conservative: evaluated at the current speed). */
  private muAt(v: number, env: DriverEnv): number {
    const t = this.tram.tuning;
    const kmh = Math.abs(v) * 3.6;
    return (t.muA + t.muB / (kmh + t.muC)) * clamp(env.adhesion, 0.01, 1) * (1 - t.wetnessMuLoss * clamp(env.wetness, 0, 1));
  }

  private consider(v: number, aff: number, why: string): void {
    if (v < this.vPlan) {
      this.vPlan = v;
      this.aPlan = aff;
      this.reason = why;
    }
  }

  /** Speed allowed at distance d before a point where the speed must be `vEnd` (constant decel a, creep tail when vEnd = 0). */
  private envelopeAt(d: number, vEnd: number, a: number): number {
    if (vEnd > 0.01) return Math.sqrt(vEnd * vEnd + 2 * a * Math.max(0, d));
    if (d <= 0) return 0;
    const dk = a / (K_END * K_END);
    if (d < dk) return K_END * d;
    const vk = K_END * dk;
    return Math.sqrt(vk * vk + 2 * a * (d - dk));
  }

  /** Feed-forward acceleration (negative) while following `envelopeAt`. */
  private envelopeFF(d: number, v: number, vEnd: number, a: number): number {
    if (vEnd <= 0.01 && d < a / (K_END * K_END)) return -K_END * v;
    const vd = this.envelopeAt(d, vEnd, a);
    return vd > 0.05 ? -a * Math.min(1, v / vd) : -a;
  }

  private stopFollow(d: number, v: number, a: number, why: string): void {
    this.consider(this.envelopeAt(d, 0, a), this.envelopeFF(d, v, 0, a), why);
  }

  private drive(dt: number, env: DriverEnv): void {
    const tram = this.tram;
    const st = tram.state;
    const spec = tram.spec;
    const tun = tram.tuning;
    const c = this.controls;
    const v = Math.max(0, st.v);
    const s = st.s;

    const muDecel = (this.muAt(v, env) * G) / tun.rotatingMassFactor;
    const aD = clamp(Math.min(this.comfortDecel, 0.7 * muDecel), 0.25, this.comfortDecel);
    const aService = Math.min(spec.serviceDecel * 0.97, 0.9 * muDecel + 0.0);

    // ── planner ──
    const prof = this.profile;
    const vTop = spec.maxSpeed * 0.97;
    const capNow = prof.capAt(s);
    const margin = Math.min(this.cruiseMargin, 0.2 * capNow);
    this.vPlan = Math.min(vTop, capNow - margin);
    this.aPlan = 0;
    this.reason = 'cruise';

    // speed restrictions ahead
    const horizon = Math.min(450, (vTop * vTop) / (2 * aD) + 40);
    for (let d = 2; d <= horizon; d += 2) {
      const cp = prof.capAt(s + d);
      const target = cp - Math.min(this.cruiseMargin, 0.2 * cp);
      if (target >= this.vPlan) continue;
      const allowed = Math.sqrt(target * target + 2 * aD * d);
      if (allowed < this.vPlan) this.consider(allowed, -aD * Math.min(1, v / Math.max(allowed, 0.1)), 'restriction');
    }

    // station
    let stopDist = Infinity;
    const stop = this.stops[this.stopIdx];
    if (stop !== undefined) {
      stopDist = stop.s - s;
      if (stopDist < -3.0) {
        this.stopIdx++; // overran it by too much: it is lost
      } else {
        this.stopFollow(stopDist, v, aD, 'station');
      }
    }
    this.stopDistance = stopDist;

    // end of track / buffer
    const endS = this.track.length - (this.runOut && this.stopIdx >= this.stops.length ? this.bufferClearance : 2);
    if (this.stopIdx >= this.stops.length || endS - s < 300) this.stopFollow(endS - s, v, aD, this.runOut && this.stopIdx >= this.stops.length ? 'buffer' : 'end');

    // tram signal
    if (this.sigDist < Infinity && this.sigAspect !== 'proceed' && this.clock >= this.signalIgnoreUntil) {
      const d = this.sigDist - SIGNAL_STANDOFF;
      const needed = d > 0.1 ? (v * v) / (2 * d) : Infinity;
      if (this.sigAspect === 'stop' || needed <= 1.1 * aD) this.stopFollow(d, v, aD, 'signal');
    }

    // pedestrian crossing: caution speed
    if (this.pedNear < Infinity && this.pedFar > 0) {
      const vc = 8.0;
      const cap = this.pedNear > 0 ? Math.sqrt(vc * vc + 2 * aD * this.pedNear) : vc;
      this.consider(cap, this.pedNear > 0 ? -aD * Math.min(1, v / Math.max(cap, 0.1)) : 0, 'crossing');
    }

    // obstacle ahead
    let emergencyNeeded = false;
    if (this.obsGap < Infinity) {
      const vo = Math.max(0, this.obsSpeed);
      const gap = this.obsGap;
      const stand = OBSTACLE_STANDOFF + REACTION * v;
      const room = gap - stand;
      const allowed = Math.sqrt(vo * vo + 2 * aD * Math.max(0, room));
      if (vo < 0.3 && room < 3) this.consider(this.envelopeAt(room, 0, aD), this.envelopeFF(room, v, 0, aD), 'obstacle');
      else this.consider(allowed, -aD * Math.min(1, v / Math.max(allowed, 0.1)), 'obstacle');
      // can the service brake still do it?
      const closing = v - vo;
      if (closing > 0.5) {
        const avail = gap - 1.5;
        const need = avail > 0.1 ? (v * v - vo * vo) / (2 * avail) : Infinity;
        if (need > aService * 1.05) emergencyNeeded = true;
      }
    }
    if (emergencyNeeded) this.emergencyLatch = true;
    if (this.emergencyLatch) {
      c.emergency = true;
      c.horn = true;
      c.master = -1;
      this.master = -1;
      if (v < 0.02) {
        this.emergencyLatch = false;
        c.emergency = false;
        c.horn = false;
      }
      return;
    }
    c.emergency = false;
    c.horn = false;

    // ── arrival ──
    if (stop !== undefined && stopDist >= -3.0 && stopDist <= PROXIMITY && v < 0.1) {
      this.beginDwell();
      c.master = this.holdMaster(dt);
      return;
    }
    if (this.runOut && this.stopIdx >= this.stops.length && v < 0.05 && endS - s < 1.5) {
      this.phase = 'terminated';
      this.atBuffer = true;
      this.reason = 'buffer';
      c.master = this.holdMaster(dt);
      return;
    }

    // ── tracking ──
    let aCmd = this.aPlan + KV * (this.vPlan - v);
    // final approach: gentle pull-in only
    const nearStop = this.reason === 'station' || this.reason === 'signal' || this.reason === 'obstacle';
    const muTrac = (this.muAt(v, env) * G * 0.75) / tun.rotatingMassFactor;
    let aAcc = Math.min(this.comfortAccel, 0.65 * muTrac);
    if (nearStop && this.vPlan < 2.0) aAcc = Math.min(aAcc, 0.35);
    aCmd = clamp(aCmd, -Math.max(aService, aD), aAcc);

    // gradient and running resistance feed-forward
    tram.track.sample(s - 0.45 * this.bodyLength, this.scratch);
    const gr = this.scratch.grade;
    const aG = (-G * gr) / Math.sqrt(1 + gr * gr);
    const meff = tram.totalMass * tun.rotatingMassFactor;
    const res = ((tun.rollR0 + tun.rollR1 * v) * G * tram.totalMass) / meff + (tun.aeroK * v * v) / meff;
    const need = aCmd - aG + (v > 0.05 ? res : 0);
    let target: number;
    if (need >= 0) {
      const Fcap = Math.min(spec.maxTractiveEffort, spec.maxAccel * meff, spec.maxPower / Math.max(v, 0.5));
      const aCap = (Fcap / meff) * clamp((spec.maxSpeed - v) / (0.05 * spec.maxSpeed), 0.02, 1);
      target = clamp(need / Math.max(aCap, 0.3), 0, 1);
    } else {
      target = clamp(need / spec.serviceDecel, -1, 0);
    }
    // standstill with traction wanted but not yet moving: make sure the brake is not fighting
    if (v < 0.02 && target <= 0 && this.vPlan < 0.05) target = -0.3;
    this.master += clamp(target - this.master, -MASTER_RATE * dt, MASTER_RATE * dt);
    c.master = this.master;

    // sand on poor adhesion when working hard
    c.sand = env.adhesion < 0.55 && v > 0.3 && (Math.abs(aCmd) > 0.4 || st.slip > 0.05);
    c.trackBrake = false;
  }

  /** True when the tram stands at the end of the track after running out (turn-back point). */
  get atEnd(): boolean {
    return this.atBuffer;
  }
}

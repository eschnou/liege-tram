/**
 * Tram vehicle model: longitudinal dynamics, brakes, interlocks, cab systems, ride and articulation.
 *
 * Direction convention: `state.s` is the arc-length of the nose and the body always faces toward increasing s.
 * `state.v` is signed along s. Reverser +1 pushes toward +s, -1 toward -s (reversing, tail first). Forces below are
 * along +s unless noted; magnitudes are named F*.
 *
 * Pose conventions for the renderer: see articulation.ts. Roll/pitch sign: pitch > 0 nose up; roll > 0 raises the
 * right side (leans left). `state.sway` > 0 is a displacement to the left of the travel direction.
 *
 * Substeps: `step(dt)` splits dt into steps of at most 1/120 s. Nothing in the step path allocates, except the
 * event objects handed to the bus when something actually happens.
 */
import type { EnvState, IEventBus, ITrackPath, TramControlState, TramSpec, TramState } from '../contracts.ts';
import { Articulation } from './articulation.ts';
import { DoorSide } from './doors.ts';
import { DEFAULT_TUNING } from './params.ts';
import type { TramOptions, TramTuning } from './params.ts';
import { TrackIrregularity, mulberry32 } from './ride.ts';
import { createTramState } from './state.ts';

export type TramEnv = Pick<EnvState, 'adhesion' | 'wetness'>;
/** Any `ITrackPath`; `TrackPath` additionally provides the turnout positions for `pointsClatter`. */
export type TramTrack = ITrackPath & { readonly pointsS?: readonly number[] };

const G = 9.81;
const MAX_SUBSTEP = 1 / 120;

const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const approach = (cur: number, target: number, maxDelta: number) =>
  cur < target ? Math.min(target, cur + maxDelta) : Math.max(target, cur - maxDelta);

export class Tram {
  readonly spec: TramSpec;
  readonly track: TramTrack;
  readonly bus: IEventBus;
  readonly tuning: TramTuning;
  readonly state: TramState;
  /** Fittings the renderer may want that are not part of the shared state. */
  readonly aux = { wiperPhase: 0, swayVelocity: 0 };

  private readonly art: Articulation;
  private readonly doorL: DoorSide;
  private readonly doorR: DoorSide;
  private readonly noise: TrackIrregularity;
  private readonly jointOffset: number;
  private readonly pointsS: readonly number[];
  private readonly nBogies: number;
  private readonly motoredFraction: number;
  private readonly minS: number;

  private mass = 0;
  private effMass = 0;
  private passengers = 0;

  // dynamic internal state
  private eff = 0; // signed wheel effort command in N: > 0 traction, < 0 wheel brake demand
  private fric = 0; // friction brake force in N
  private tbRamp = 0;
  private emTimer = 0;
  private holding = true;
  private slipActive = false;
  private slipLevel = 0;
  private sandLevel = 0;
  private reverserActive: -1 | 0 | 1 = 0;
  private lockout = false;
  private vigTimer = 0;
  private vLine = 0;
  private pantoCmd = false;
  private offWire = false;
  private wireHere = true;
  private initialBattery = 0.8;
  private prevBell = false;
  private prevHorn = false;
  private prevSand = false;
  private prevTrackBrake = false;
  private indicatorTimer = 0;
  private swayVel = 0;
  private jerkFilt = 0;
  private bufferHit = false;
  private prevAcc = 0;

  private readonly prevBogieS: Float64Array;

  constructor(spec: TramSpec, track: TramTrack, bus: IEventBus, opts: TramOptions = {}) {
    this.spec = spec;
    this.track = track;
    this.bus = bus;
    this.tuning = { ...DEFAULT_TUNING, ...opts.tuning };
    this.state = createTramState(spec, track.id);
    this.art = new Articulation(spec, track);
    this.doorL = new DoorSide('left', this.state.doorsLeft, bus, this.tuning);
    this.doorR = new DoorSide('right', this.state.doorsRight, bus, this.tuning);
    const seed = opts.seed ?? 1;
    this.noise = new TrackIrregularity(seed);
    this.jointOffset = mulberry32(seed)() * this.tuning.jointSpacing;
    this.pointsS = track.pointsS ?? [];
    this.nBogies = spec.bogieOffsets.length;
    this.motoredFraction = spec.motored.filter(Boolean).length / Math.max(1, this.nBogies);
    this.minS = Math.max(0, ...spec.bogieOffsets);
    this.prevBogieS = new Float64Array(this.nBogies);
    this.initialBattery = clamp(opts.battery ?? 0.8, 0, 1);
    this.setPassengers(opts.passengers ?? 90);
    this.reset(Math.min(track.length, this.minS));
  }

  /** Passenger load; changes mass (75 kg each). */
  setPassengers(n: number): void {
    this.passengers = clamp(Math.round(n), 0, this.spec.maxPassengers);
    this.state.passengers = this.passengers;
    this.mass = this.spec.emptyMass + this.passengers * this.tuning.passengerMass;
    this.effMass = this.mass * this.tuning.rotatingMassFactor;
  }

  /** Arc-length of the pantograph (it sits on the first passenger module, `tuning.pantographOffset` behind the nose). */
  get pantographS(): number {
    return this.state.s - this.tuning.pantographOffset;
  }

  /** True when there is overhead wire above the pantograph right now. */
  get wireAtPantograph(): boolean {
    return this.wireHere;
  }

  /**
   * True while the pantograph is raised to its stop with no wire above it (raised on a catenary-free section, or run
   * off the end of the wire): no line power, the arm over-extends. The line service turns this into a penalty.
   */
  get pantographOffWire(): boolean {
    return this.offWire;
  }

  /** Set the traction battery state of charge (0..1); the power source follows on the next step (sandboxes / tests). */
  setBattery(soc: number): void {
    this.state.battery = clamp(soc, 0, 1);
  }

  /** Total mass in kg including passengers. */
  get totalMass(): number {
    return this.mass;
  }

  /** Place the nose at s, stationary, holding brake on, doors closed, pantograph down (or up when `powered`). */
  reset(s: number, powered = false): void {
    const st = this.state;
    st.s = clamp(s, this.minS, Math.max(this.minS, this.track.length));
    st.v = 0;
    st.a = 0;
    st.jerk = 0;
    st.tractionForce = 0;
    st.brakeForce = 0;
    st.motorLoad = 0;
    st.motorSpeed = 0;
    st.slip = 0;
    st.squeal = 0;
    st.pantograph = powered ? 1 : 0;
    this.vLine = this.tuning.lineVoltageNominal;
    st.battery = this.initialBattery;
    this.wireHere = this.track.hasCatenaryAt(st.s - this.tuning.pantographOffset);
    const contact0 = powered && this.wireHere;
    this.offWire = powered && !this.wireHere;
    st.lineVoltage = contact0 ? this.vLine : 0;
    st.powerSource = contact0 ? 'line' : st.battery > 0 ? 'battery' : 'none';
    st.sanding = false;
    st.trackBrakeApplied = false;
    st.emergencyApplied = false;
    st.vigilance = 0;
    st.sway = 0;
    st.odometer = 0;
    this.doorL.reset();
    this.doorR.reset();
    st.doorsLocked = true;
    this.eff = 0;
    this.fric = 0;
    this.tbRamp = 0;
    this.emTimer = 0;
    this.holding = true;
    this.slipActive = false;
    this.slipLevel = 0;
    this.sandLevel = 0;
    this.reverserActive = 0;
    this.lockout = false;
    this.vigTimer = 0;
    this.pantoCmd = powered;
    this.prevBell = false;
    this.prevHorn = false;
    this.prevSand = false;
    this.prevTrackBrake = false;
    this.indicatorTimer = 0;
    this.swayVel = 0;
    this.jerkFilt = 0;
    this.bufferHit = false;
    this.prevAcc = 0;
    st.indicatorLit = false;
    st.holdingBrake = true;
    this.aux.wiperPhase = 0;
    this.aux.swayVelocity = 0;
    this.art.update(st.s, st);
    for (let i = 0; i < this.nBogies; i++) this.prevBogieS[i] = st.bogies[i];
  }

  /** Teleport the speed (sandboxes / tests). Releases the holding brake. */
  setSpeed(v: number): void {
    this.state.v = v;
    this.holding = false;
    this.state.holdingBrake = false;
  }

  step(dt: number, c: TramControlState, env: TramEnv): void {
    if (!(dt > 0)) return;
    const n = Math.min(32, Math.max(1, Math.ceil(dt / MAX_SUBSTEP - 1e-9)));
    const h = dt / n;
    for (let i = 0; i < n; i++) this.substep(h, c, env);
  }

  // ─────────────────────────────────────────────────────────────────────────────────────────────

  private substep(h: number, c: TramControlState, env: TramEnv): void {
    const st = this.state;
    const spec = this.spec;
    const tun = this.tuning;
    const bus = this.bus;
    const v0 = st.v;
    const av0 = Math.abs(v0);
    const master = clamp(c.master, -1, 1);

    // ── edge-triggered controls ──────────────────────────────────────────────────────────────
    if (c.bell !== this.prevBell) {
      this.prevBell = c.bell;
      bus.emit({ type: 'bell', on: c.bell });
    }
    if (c.horn !== this.prevHorn) {
      this.prevHorn = c.horn;
      bus.emit({ type: 'horn', on: c.horn });
    }
    if (c.sand !== this.prevSand) {
      this.prevSand = c.sand;
      st.sanding = c.sand;
      bus.emit({ type: 'sanding', on: c.sand });
    }

    // ── emergency brake latch ────────────────────────────────────────────────────────────────
    if (c.emergency && !st.emergencyApplied) {
      st.emergencyApplied = true;
      bus.emit({ type: 'emergencyBrake', on: true });
    } else if (st.emergencyApplied && !c.emergency && av0 < 0.02) {
      st.emergencyApplied = false;
      this.lockout = true;
      bus.emit({ type: 'emergencyBrake', on: false });
    }

    // ── dead-man vigilance ───────────────────────────────────────────────────────────────────
    if (st.vigilance === 2) {
      if (av0 < 0.02 && c.deadman) {
        st.vigilance = 0;
        this.vigTimer = 0;
        this.lockout = true;
        bus.emit({ type: 'vigilance', level: 0 });
      }
    } else if (av0 <= tun.vigilanceMovingSpeed || c.deadman) {
      this.vigTimer = 0;
      if (st.vigilance === 1) {
        st.vigilance = 0;
        bus.emit({ type: 'vigilance', level: 0 });
      }
    } else {
      this.vigTimer += h;
      if (st.vigilance === 0 && this.vigTimer >= tun.vigilanceWarnDelay) {
        st.vigilance = 1;
        bus.emit({ type: 'vigilance', level: 1 });
      }
      if (st.vigilance === 1 && this.vigTimer >= tun.vigilanceWarnDelay + tun.vigilancePenaltyDelay) {
        st.vigilance = 2;
        bus.emit({ type: 'vigilance', level: 2 });
      }
    }
    if (this.lockout && master <= tun.masterDeadband) this.lockout = false;

    // ── pantograph ───────────────────────────────────────────────────────────────────────────
    if (c.pantographUp !== this.pantoCmd) {
      this.pantoCmd = c.pantographUp;
      bus.emit({ type: 'pantograph', up: c.pantographUp });
    }
    st.pantograph = clamp(
      st.pantograph + (this.pantoCmd ? h / tun.pantographRaiseTime : -h / tun.pantographLowerTime),
      0,
      1,
    );
    // Contact needs the arm fully up AND wire above it. A raised arm without wire over-extends to its stop.
    const wire = this.track.hasCatenaryAt(st.s - tun.pantographOffset);
    this.wireHere = wire;
    const raised = st.pantograph >= 0.98;
    const contact = raised && wire;
    this.offWire = raised && !wire && this.pantoCmd;
    const lineOK = contact && this.vLine > 500;
    const source: TramState['powerSource'] = lineOK ? 'line' : st.battery > 0 ? 'battery' : 'none';
    if (source !== st.powerSource) {
      st.powerSource = source;
      bus.emit({ type: 'powerSource', source });
    }
    const onLine = source === 'line';
    const onBattery = source === 'battery';
    const powerRated = onBattery ? spec.batteryPower : spec.maxPower;

    // ── reverser: direction can only change at standstill; neutral is always accepted ───────
    if (c.reverser === 0) this.reverserActive = 0;
    else if (c.reverser !== this.reverserActive && (av0 < 0.5 || Math.sign(v0) === c.reverser)) {
      this.reverserActive = c.reverser;
    }
    const dir = this.reverserActive;

    // ── doors ────────────────────────────────────────────────────────────────────────────────
    const standstill = av0 < tun.doorStandstillSpeed;
    const relL = c.doorRelease === 'left' || c.doorRelease === 'both';
    const relR = c.doorRelease === 'right' || c.doorRelease === 'both';
    this.doorL.step(h, relL, c.doorClose, standstill);
    this.doorR.step(h, relR, c.doorClose, standstill);
    st.doorsLocked = this.doorL.locked && this.doorR.locked;

    // ── track brake ──────────────────────────────────────────────────────────────────────────
    const penalty = st.vigilance === 2;
    const tbCmd = c.trackBrake || st.emergencyApplied || penalty;
    if (tbCmd !== this.prevTrackBrake) {
      this.prevTrackBrake = tbCmd;
      st.trackBrakeApplied = tbCmd;
      bus.emit({ type: 'trackBrake', on: tbCmd });
    }

    // ── masses, resistances, adhesion ────────────────────────────────────────────────────────
    const W = this.mass * G;
    const meff = this.effMass;
    const grade = this.art.meanGrade;
    const Fgrade = (-W * grade) / Math.sqrt(1 + grade * grade);
    const kappa = Math.min(this.art.meanAbsCurvature, 1 / tun.curveRMin);
    const Fres = W * (tun.rollR0 + tun.rollR1 * av0 + tun.curveK * kappa) + tun.aeroK * av0 * av0;

    const kmh = av0 * 3.6;
    let mu = (tun.muA + tun.muB / (kmh + tun.muC)) * clamp(env.adhesion, 0.01, 1) * (1 - tun.wetnessMuLoss * clamp(env.wetness, 0, 1));
    this.sandLevel = approach(this.sandLevel, st.sanding ? 1 : 0, h / (st.sanding ? tun.sandRise : tun.sandFall));
    mu += this.sandLevel * Math.max(tun.sandRelGain * mu, tun.sandAbsGain);
    mu = Math.min(mu, tun.muMax);
    const Lwheel = mu * W; // limit of wheel-rail force, all axles braking
    const Ltrac = Lwheel * this.motoredFraction; // motored axles only

    // ── interlocks ───────────────────────────────────────────────────────────────────────────
    const tractionOK =
      source !== 'none' && st.doorsLocked && dir !== 0 && !st.emergencyApplied && !penalty && !st.trackBrakeApplied && !this.lockout;

    // ── effort command (single signed variable, jerk limited) ───────────────────────────────
    const Pavail = onLine
      ? spec.maxPower * smoothstep(500, 650, this.vLine)
      : onBattery
        ? spec.batteryPower * smoothstep(0, tun.batteryDerateSoc, st.battery)
        : 0;
    let Fcap = Math.min(spec.maxTractiveEffort, spec.maxAccel * meff, Pavail / Math.max(av0, 0.5));
    Fcap *= clamp((spec.maxSpeed - av0) / (0.05 * spec.maxSpeed), 0, 1);

    const emergency = st.emergencyApplied || penalty;
    const tbMax = this.trackBrakeMax(av0, env.adhesion);
    let target: number;
    let rate = spec.jerkLimit * meff;
    if (emergency) {
      target = -Math.max(0, spec.emergencyDecel * meff - tbMax);
      if (this.eff > 0) this.eff = 0;
      if (this.emTimer < tun.emergencyDelay) {
        this.emTimer += h;
        target = Math.min(this.eff, 0);
      } else rate = tun.emergencyJerk * meff;
    } else {
      this.emTimer = 0;
      if (master > tun.masterDeadband) target = tractionOK ? master * Fcap : 0;
      else if (master < -tun.masterDeadband) {
        // Jerk-free stop: the service brake tapers off below ~0.5 m/s (plus whatever gravity pushes along).
        const aGrav = Math.max(0, -G * grade * Math.sign(v0));
        const aLim = tun.stopTaperBase + tun.stopTaperGain * av0 + aGrav;
        target = -Math.min(-master * spec.serviceDecel, aLim) * meff;
      }
      else target = 0;
      // Over-speed trip (e.g. long descent): service brake keeps the vehicle below maxSpeed.
      if (av0 > spec.maxSpeed * 1.02) target = Math.min(target, -0.5 * spec.serviceDecel * meff);
    }
    if (!tractionOK && this.eff > 0) this.eff = 0; // protective cut, no ramp
    // At standstill the holding brake does the holding, so a brake demand is released at once.
    if (this.holding && av0 < tun.holdSpeed && this.eff < 0 && target > this.eff) this.eff = Math.min(target, 0);
    this.eff = approach(this.eff, target, rate * h);

    // ── forces ───────────────────────────────────────────────────────────────────────────────
    let Ftrac = 0; // magnitude, direction = dir
    let Fed = 0;
    let Ffric = 0;
    let slipTarget = 0;
    let edCapRated = 1;

    if (this.eff > 0) {
      const demand = this.eff;
      const lim = this.slipActive ? tun.slipCut * Ltrac : Ltrac;
      if (this.slipActive) {
        if (demand < tun.slipRelease * Ltrac) this.slipActive = false;
      } else if (demand > Ltrac) this.slipActive = true;
      Ftrac = Math.min(demand, lim);
      if (this.slipActive) slipTarget = clamp(0.2 + 0.6 * (demand / Math.max(Ltrac, 1) - 1), 0.1, 0.8);
      this.fric = approach(this.fric, 0, (this.fric / tun.frictionTauDown) * h + 1);
    } else {
      const demand = -this.eff;
      const edFade = smoothstep(tun.edFadeV0, tun.edFadeV1, av0);
      const edCap = Math.min(spec.maxTractiveEffort, (tun.edPowerFactor * powerRated) / Math.max(av0, 0.5));
      edCapRated = Math.max(edCap, 1);
      const regenOK = onLine || (onBattery && st.battery < 0.999);
      const edWant = regenOK ? Math.min(demand, edCap * edFade, 0.95 * Ltrac) : 0;
      const fricTarget = demand - edWant;
      const tau = fricTarget > this.fric ? tun.frictionTauUp : tun.frictionTauDown;
      this.fric += (fricTarget - this.fric) * (1 - Math.exp(-h / tau));
      const wheel = edWant + this.fric;
      const lim = this.slipActive ? tun.slipCut * Lwheel : Lwheel;
      if (this.slipActive) {
        if (wheel < tun.slipRelease * Lwheel) this.slipActive = false;
      } else if (wheel > Lwheel) this.slipActive = true;
      const applied = Math.min(wheel, lim);
      Fed = Math.min(edWant, applied);
      Ffric = applied - Fed;
      if (this.slipActive) slipTarget = clamp(0.2 + 0.6 * (wheel / Math.max(Lwheel, 1) - 1), 0.1, 0.8);
    }
    this.slipLevel = approach(this.slipLevel, slipTarget, h / (slipTarget > this.slipLevel ? 0.1 : 0.3));

    // magnetic track brake
    const tbActive = tbCmd && av0 > 0.1;
    this.tbRamp = approach(this.tbRamp, tbActive ? 1 : 0, h / tun.trackBrakeRamp);
    const Ftb = tbMax * this.tbRamp * smoothstep(0.05, 0.6, av0);

    // ── integration with stiction / holding brake ───────────────────────────────────────────
    const Fdrive = Ftrac * dir + Fgrade;
    const Fopp = Fed + Ffric + Ftb + Fres;
    const wantsMove = this.eff > 0 && tractionOK && Fdrive * dir > 0;

    if (this.holding && av0 >= tun.holdSpeed) this.holding = false; // external speed change
    if (!this.holding && av0 < tun.holdSpeed && !wantsMove) this.holding = true;
    else if (this.holding && wantsMove) this.holding = false;

    let v1: number;
    if (this.holding) {
      v1 = 0;
    } else {
      const sgn = v0 > 0 ? 1 : v0 < 0 ? -1 : Fdrive >= 0 ? 1 : -1;
      const Fnet = Fdrive - sgn * Fopp;
      if (v0 === 0 && Fnet * sgn <= 0) v1 = 0;
      else {
        v1 = v0 + (Fnet / meff) * h;
        if (v1 * sgn < 0) v1 = 0;
      }
    }
    // Hard limit: nothing physical drives past maxSpeed (power taper + over-speed trip keep it close).
    v1 = clamp(v1, -spec.maxSpeed * 1.1, spec.maxSpeed * 1.1);

    let ds = 0.5 * (v0 + v1) * h;
    let sNew = st.s + ds;
    const L = this.track.length;
    if (sNew > L || sNew < this.minS) {
      const hit = sNew > L ? L : this.minS;
      if (Math.abs(v1) > 0.3 && !this.bufferHit) bus.emit({ type: 'collision', with: 'buffer', speed: Math.abs(v1) });
      this.bufferHit = true;
      ds = hit - st.s;
      sNew = hit;
      v1 = 0;
    } else if (Math.abs(v1) < 0.1) this.bufferHit = false;
    // (bufferHit re-arms once the tram has come to rest)

    const a = (v1 - v0) / h;
    st.s = sNew;
    st.v = v1;
    st.a = a;
    this.jerkFilt += (((a - this.prevAcc) / h) - this.jerkFilt) * (1 - Math.exp(-h / 0.1));
    this.prevAcc = a;
    st.jerk = this.jerkFilt;
    st.odometer += Math.abs(ds);
    st.holdingBrake = this.holding;

    // ── reported forces and motor ────────────────────────────────────────────────────────────
    const av = Math.abs(v1);
    st.tractionForce = Ftrac > 0 ? Ftrac : Fed > 0 ? -Fed : 0;
    st.brakeForce = Ffric + Ftb;
    const tracCapRated = Math.max(1, Math.min(spec.maxTractiveEffort, powerRated / Math.max(av, 0.5)));
    st.motorLoad = Ftrac > 0 ? clamp(Ftrac / tracCapRated, 0, 1) : clamp(-Fed / edCapRated, -1, 0) || 0;
    st.slip = this.slipLevel;
    st.motorSpeed = clamp((av / spec.maxSpeed) * (1 + 0.15 * this.slipLevel), 0, 1);

    // ── line voltage (sags under load, rises when regenerating) ──────────────────────────────
    // Electrical power on the DC bus (W, negative = regenerating), supplied by the line or the battery.
    const eta = tun.drivelineEfficiency;
    const Pbus = Ftrac > 0 ? (Ftrac * av) / eta : -Fed * av * eta;
    let Pel = 0;
    if (onLine) {
      // The battery tops up from the line (taper above batteryTaperSoc); regeneration goes back into the line.
      const taper = clamp((1 - st.battery) / (1 - tun.batteryTaperSoc), 0, 1);
      const Pchg = tun.batteryChargePower * taper;
      st.battery = Math.min(1, st.battery + (Pchg * tun.batteryEfficiency * h) / spec.batteryCapacity);
      Pel = tun.auxPower + Pbus + Pchg;
    } else if (onBattery) {
      // Auxiliaries and traction draw from the battery; regenerative braking charges it (with round-trip losses).
      const drain = tun.auxPower + (Pbus > 0 ? Pbus : Pbus * tun.batteryEfficiency);
      st.battery = clamp(st.battery - (drain * h) / spec.batteryCapacity, 0, 1);
    }
    const I = Pel / Math.max(this.vLine, 300);
    const vTarget = clamp(tun.lineVoltageNominal - tun.lineResistance * I, 450, 830);
    this.vLine += (vTarget - this.vLine) * (1 - Math.exp(-h / 0.15));
    st.lineVoltage = onLine ? this.vLine : 0;

    // ── geometry, joint & turnout events, squeal ─────────────────────────────────────────────
    this.art.update(st.s, st);
    this.trackEvents(av);
    const curveFactor = smoothstep(1 / 150, 1 / 35, this.art.maxAbsCurvature);
    const speedFactor = smoothstep(0.3, 2, av) * (1 - 0.4 * smoothstep(8, 15, av));
    const sq = curveFactor * speedFactor * (1 - 0.6 * clamp(env.wetness, 0, 1));
    st.squeal += (sq - st.squeal) * (1 - Math.exp(-h / (sq > st.squeal ? 0.15 : 0.3)));

    // ── lateral sway: damped oscillator driven by centrifugal acceleration and track irregularity ──
    const w = 2 * Math.PI * tun.swayFrequency;
    const aC = v1 * v1 * this.art.meanCurvature;
    const irr = this.noise.at(st.s) * tun.irregularityAccel * Math.min(1, av / 10);
    const accSway = -aC + irr - w * w * st.sway - 2 * tun.swayDamping * w * this.swayVel;
    this.swayVel += accSway * h;
    st.sway = clamp(st.sway + this.swayVel * h, -tun.swayMax, tun.swayMax);
    this.aux.swayVelocity = this.swayVel;

    // ── indicators and wipers ────────────────────────────────────────────────────────────────
    if (c.indicators !== 0) {
      if (!st.indicatorLit && this.indicatorTimer <= 0) {
        st.indicatorLit = true;
        this.indicatorTimer = tun.indicatorHalfPeriod;
        bus.emit({ type: 'indicatorTick', on: true });
      } else {
        this.indicatorTimer -= h;
        if (this.indicatorTimer <= 0) {
          st.indicatorLit = !st.indicatorLit;
          this.indicatorTimer += tun.indicatorHalfPeriod;
          bus.emit({ type: 'indicatorTick', on: st.indicatorLit });
        }
      }
    } else if (st.indicatorLit) {
      st.indicatorLit = false;
      this.indicatorTimer = 0;
      bus.emit({ type: 'indicatorTick', on: false });
    } else this.indicatorTimer = 0;

    const wp = this.aux.wiperPhase;
    if (c.wiper !== 0 || wp > 0) {
      const period = tun.wiperPeriods[c.wiper === 0 ? 1 : c.wiper];
      const next = wp + h / period;
      if (wp === 0 && c.wiper !== 0) bus.emit({ type: 'wiper', stroke: 'out' });
      if (wp < 0.5 && next >= 0.5) bus.emit({ type: 'wiper', stroke: 'back' });
      if (next >= 1) {
        // park, or start the next cycle when still on
        this.aux.wiperPhase = c.wiper !== 0 ? next - 1 : 0;
        if (c.wiper !== 0) bus.emit({ type: 'wiper', stroke: 'out' });
      } else this.aux.wiperPhase = next;
    }
  }

  /** Peak magnetic track brake force at this speed, N. */
  private trackBrakeMax(av: number, adhesion: number): number {
    const t = this.tuning;
    return t.trackBrakeForce * (0.6 + 0.4 * clamp(adhesion, 0, 1)) * (1 - 0.15 * clamp(av / this.spec.maxSpeed, 0, 1));
  }

  /** Rail-joint and turnout events for each bogie that crossed one this step. */
  private trackEvents(av: number): void {
    const st = this.state;
    const sp = this.tuning.jointSpacing;
    const pts = this.pointsS;
    for (let i = 0; i < this.nBogies; i++) {
      const prev = this.prevBogieS[i];
      const cur = st.bogies[i];
      this.prevBogieS[i] = cur;
      if (prev === cur) continue;
      const lo = Math.min(prev, cur);
      const hi = Math.max(prev, cur);
      // rail joints at jointOffset + k * spacing, only on jointed surfaces
      const k0 = Math.floor((lo - this.jointOffset) / sp);
      const k1 = Math.floor((hi - this.jointOffset) / sp);
      if (k1 !== k0) {
        const sj = this.jointOffset + k1 * sp;
        if (sj >= 0 && sj <= this.track.length && this.tuning.jointedSurfaces.includes(this.track.surfaceAt(sj))) {
          this.swayVel += this.tuning.jointKick * (k1 % 2 === 0 ? 1 : -1);
          this.bus.emit({ type: 'railJoint', bogie: i, speed: av });
        }
      }
      // turnouts: bounded binary search for the first point >= lo
      if (pts.length > 0) {
        let a = 0;
        let b = pts.length;
        while (a < b) {
          const m = (a + b) >> 1;
          if (pts[m] < lo) a = m + 1;
          else b = m;
        }
        for (let q = a; q < pts.length && pts[q] <= hi; q++) {
          // forward: lo < p <= hi, backward: lo <= p < hi (each crossing counted once)
          if (cur > prev ? pts[q] > lo : pts[q] < hi) {
            this.swayVel += this.tuning.pointsKick * (i % 2 === 0 ? 1 : -1);
            this.bus.emit({ type: 'pointsClatter', bogie: i, speed: av });
          }
        }
      }
    }
  }
}

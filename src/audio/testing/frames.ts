import type { DoorPhase, EnvState, SimEvent, TramControlState, TramState } from '../../core/contracts.ts';
import type { AudioFrame } from '../types.ts';

export const MAX_V = 70 / 3.6;

export function baseTram(): TramState {
  return {
    trackId: 'T1', s: 0, v: 0, a: 0, jerk: 0, tractionForce: 0, brakeForce: 0, motorLoad: 0, motorSpeed: 0, slip: 0, squeal: 0,
    lineVoltage: 600, pantograph: 1, powerSource: 'line', battery: 0.8, holdingBrake: false, indicatorLit: false, sanding: false, trackBrakeApplied: false, emergencyApplied: false, vigilance: 0,
    doorsLeft: { phase: 'closed', open: 0 }, doorsRight: { phase: 'closed', open: 0 }, doorsLocked: true,
    modules: [0, 1, 2, 3, 4, 5, 6].map((i) => ({ pos: [0, 0.35, -i * 6.5] as [number, number, number], yaw: 0, pitch: 0, roll: 0 })),
    bogies: [4.7, 16.9, 28.5, 40.7], sway: 0, passengers: 40, odometer: 0,
  };
}
export function baseControls(): TramControlState {
  return {
    master: 0, emergency: false, deadman: true, reverser: 1, pantographUp: true, bell: false, horn: false, sand: false, trackBrake: false,
    doorRelease: 'none', doorClose: false, wiper: 0, headlights: 1, indicators: 0, cabLight: true, saloonLights: true,
  };
}
export function baseEnv(): EnvState {
  return {
    timeOfDay: 12, dayOfYear: 150, sunDir: [0, 1, 0], moonDir: [0, -1, 0], sunElevation: 1, moonPhase: 0.5, weather: 'clear', daylight: 1, cloudCover: 0.2,
    rain: 0, snow: 0, fog: 0, snowCover: 0, wetness: 0, wind: [1, 0], lightning: 0, streetLights: false, windowsLit: 0, adhesion: 1,
  };
}
export function baseFrame(): AudioFrame {
  return {
    tram: baseTram(), controls: baseControls(), env: baseEnv(),
    listener: { pos: [0, 1.8, 0], forward: [0, 0, -1], up: [0, 1, 0], inCab: true },
    surface: 'paved', curvature: 0,
  };
}

/** Set speed-derived tram fields consistently. */
export function setSpeed(t: TramState, v: number, load: number): void {
  t.v = v;
  t.motorSpeed = Math.abs(v) / MAX_V;
  t.motorLoad = load;
  t.tractionForce = load * 100000;
  t.brakeForce = load < 0 ? -load * 40000 : 0;
}

/** Position the tram so that its nose is at z = -s (travelling north), listener per camera. */
export function placeTram(f: AudioFrame, s: number): void {
  f.tram.s = s;
  f.tram.modules.forEach((m, i) => (m.pos = [0, 0.35, -(s - i * 6.5)]));
}

/**
 * Minimal scripted tram for the demo and offline scenarios (NOT the real simulation): drives a depart, accelerate,
 * curve, joints, grass section, brake, stop, doors and bell sequence and emits the matching SimEvents.
 */
export class DemoSim {
  t = 0;
  frame: AudioFrame = baseFrame();
  private nextJoint = 15;
  private doorPhase: DoorPhase = 'open';
  private doorOpen = 1;
  private fired = new Set<string>();
  rain = 0;
  inCab = true;
  timeOfDay = 12;
  private jointQueue: { t: number; bogie: number }[] = [];
  private pantoT = 0;

  step(dt: number): { frame: AudioFrame; events: SimEvent[] } {
    const ev: SimEvent[] = [];
    const f = this.frame;
    const s = f.tram;
    const t = (this.t += dt);
    const once = (key: string, at: number, fn: () => void) => {
      if (t >= at && !this.fired.has(key)) {
        this.fired.add(key);
        fn();
      }
    };
    // pantograph
    once('pan', 0.3, () => ev.push({ type: 'pantograph', up: true }));
    if (t > 0.3) this.pantoT = Math.min(1, this.pantoT + dt / 3);
    s.pantograph = this.pantoT;
    s.lineVoltage = this.pantoT >= 1 ? 600 : 0;
    s.powerSource = s.lineVoltage > 0 ? 'line' : 'none'; // scenario: the auxiliaries start with the line contact
    // doors: warning at 3, closing 4..5.8, closed chime
    once('warn', 3, () => ev.push({ type: 'doorChime', kind: 'closeWarning' }));
    once('closing', 4, () => { this.doorPhase = 'closing'; ev.push({ type: 'doorMotion', side: 'left', opening: false }, { type: 'doorMotion', side: 'right', opening: false }); });
    if (this.doorPhase === 'closing') {
      this.doorOpen = Math.max(0, this.doorOpen - dt / 1.8);
      if (this.doorOpen <= 0) { this.doorPhase = 'closed'; ev.push({ type: 'doorChime', kind: 'closed' }); }
    }
    if (t >= 3 && t < 4) this.doorPhase = 'warning';
    s.doorsLeft = { phase: this.doorPhase, open: this.doorOpen };
    s.doorsRight = { phase: this.doorPhase, open: this.doorOpen };
    s.doorsLocked = this.doorPhase === 'closed';
    // driver input
    let master = 0;
    if (t > 7 && t < 16) master = 0.85;
    else if (t >= 16 && t < 31) master = s.v < 12 ? 0.25 : 0.05;
    else if (t >= 36) master = -0.7;
    f.controls.master = master;
    // longitudinal dynamics
    let a = 0;
    if (s.doorsLocked) a = master > 0 ? 1.1 * master * (1 - s.v / (MAX_V * 1.05)) : master < 0 ? 1.3 * master : 0;
    if (s.v <= 0.02 && a < 0) a = 0;
    if (master === 0 && s.v > 0) a = -0.04;
    s.jerk = (a - s.a) / dt;
    s.a = a;
    s.v = Math.max(0, s.v + a * dt);
    s.s += s.v * dt;
    s.odometer = s.s;
    s.motorSpeed = s.v / MAX_V;
    const lowSpeedBrake = master < 0 && s.v < 2.2;
    s.motorLoad = master > 0 ? Math.min(1, master * (s.v < 6 ? 1 : 0.7)) : master < 0 && !lowSpeedBrake ? Math.max(-1, master) : master > 0.01 ? 0.2 : 0;
    s.brakeForce = master < 0 ? (lowSpeedBrake ? 80000 : 20000) * (-master) : 0;
    s.tractionForce = s.motorLoad * 100000;
    s.sway = 0.01 * Math.sin(t * 1.3) * Math.min(1, s.v / 10) + (t > 17 && t < 22 ? 0.02 : 0);
    // curve 17..22 s, grass 24..30 s
    const inCurve = t > 17 && t < 22;
    f.curvature = inCurve ? 0.045 : 0;
    s.squeal = inCurve ? Math.min(1, Math.max(0, (s.v - 4) / 6)) * Math.min(1, (t - 17) / 1.0) * Math.min(1, (22 - t) / 0.8) : 0;
    f.surface = t > 24 && t < 30 ? 'grass' : 'paved';
    s.slip = t > 7.3 && t < 8.2 && this.rain > 0.3 ? 0.4 : 0;
    // events
    once('bellOn', 32, () => ev.push({ type: 'bell', on: true }));
    once('bellOff', 34.2, () => ev.push({ type: 'bell', on: false }));
    once('hornOn', 34.6, () => ev.push({ type: 'horn', on: true }));
    once('hornOff', 35.4, () => ev.push({ type: 'horn', on: false }));
    once('ind', 5, () => ev.push({ type: 'indicatorTick', on: true }));
    once('ind2', 5.4, () => ev.push({ type: 'indicatorTick', on: false }));
    once('ann', 36.5, () => ev.push({ type: 'announcement', text: 'Prochain arrêt : Place Saint-Lambert', lang: 'fr' }));
    once('tb', 12.5, () => ev.push({ type: 'switchClick', control: 'master' }));
    once('thunder', 40, () => { if (this.rain > 0.2) ev.push({ type: 'thunder', distance: 1500 }); });
    // stop: doors open
    if (s.v === 0 && t > 40 && !this.fired.has('open')) {
      this.fired.add('open');
      ev.push({ type: 'doorChime', kind: 'release' }, { type: 'doorMotion', side: 'left', opening: true }, { type: 'doorMotion', side: 'right', opening: true });
      this.doorPhase = 'opening';
    }
    if (this.doorPhase === 'opening') {
      this.doorOpen = Math.min(1, this.doorOpen + dt / 1.8);
      if (this.doorOpen >= 1) { this.doorPhase = 'open'; ev.push({ type: 'doorChime', kind: 'open' }); }
      s.doorsLeft = { phase: this.doorPhase, open: this.doorOpen };
      s.doorsRight = { phase: this.doorPhase, open: this.doorOpen };
    }
    // rail joints every 15 m per bogie
    if (s.v > 0.5) {
      while (s.s > this.nextJoint) {
        const js = this.nextJoint;
        this.nextJoint += 15;
        s.bogies.forEach((off, b) => this.jointQueue.push({ t: t + (off / Math.max(s.v, 1)), bogie: b }));
        void js;
      }
      for (let i = this.jointQueue.length - 1; i >= 0; i--) {
        if (this.jointQueue[i]!.t <= t) {
          ev.push({ type: 'railJoint', bogie: this.jointQueue[i]!.bogie, speed: s.v });
          this.jointQueue.splice(i, 1);
        }
      }
    }
    f.env.rain = this.rain;
    f.env.wetness = Math.min(1, this.rain * 1.5);
    f.env.timeOfDay = this.timeOfDay;
    f.controls.wiper = this.rain > 0.05 ? 1 : 0;
    f.controls.bell = false;
    f.listener.inCab = this.inCab;
    placeTram(f, s.s);
    f.listener.pos = this.inCab ? [0, 1.7, -s.s + 3] : [6, 2.2, -s.s + 22];
    f.listener.forward = this.inCab ? [0, 0, -1] : [-0.25, 0, -1];
    return { frame: f, events: ev };
  }
}

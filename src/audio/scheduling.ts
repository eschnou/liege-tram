/** Pure scheduling logic (no Web Audio): repeating strikes with lookahead, joint double-thump plans, creak gating. */
import type { TrackSurface } from '../core/contracts.ts';
import { axleDelay, jointCabGain, jointGain } from './mapping.ts';

/** Emits absolute times at a fixed interval while `held`; strikes are scheduled `lookahead` seconds early. */
export class RepeatScheduler {
  private next = -1;
  held = false;
  setHeld(held: boolean, now: number): void {
    if (held && !this.held) this.next = now + 0.005;
    this.held = held;
  }
  /** Push all strike times due before now+lookahead into `out`. */
  tick(now: number, lookahead: number, interval: number, out: number[] = []): number[] {
    if (!this.held) return out;
    // If we fell far behind (tab was hidden), do not burst-fire.
    if (this.next < now - 0.5) this.next = now;
    while (this.next < now + lookahead) {
      out.push(Math.max(this.next, now));
      this.next += interval;
    }
    return out;
  }
}

export interface JointHit {
  /** Seconds after the event. */
  delay: number;
  gain: number;
  bogie: number;
  /** Variation index 0..n for buffer choice. */
  variant: number;
}

/** Both axles of the bogie strike the joint: second hit arrives wheelbase/speed later. */
export function planJoint(bogie: number, speed: number, surface: TrackSurface, counter: number, out: JointHit[] = []): JointHit[] {
  out.length = 0;
  const g = jointGain(speed, surface);
  out.push({ delay: 0, gain: g, bogie, variant: counter % 4 });
  out.push({ delay: axleDelay(speed), gain: g * 0.82, bogie, variant: (counter + 1) % 4 });
  return out;
}

export function jointCabLevel(bogie: number): number {
  return jointCabGain(bogie);
}

/** Stochastic gate: higher intensity => more frequent creaks, with a cooldown. */
export class CreakGate {
  private cooldown = 0;
  /** Returns the creak strength (0..1.5) to trigger now, or 0. `rand` in [0,1). */
  tick(dt: number, intensity: number, rand: number): number {
    this.cooldown -= dt;
    if (intensity <= 0.02 || this.cooldown > 0) return 0;
    // mean rate ~ 0.2..2 per second
    if (rand < dt * (0.2 + 2 * intensity)) {
      this.cooldown = 0.35 + 0.8 * (1 - Math.min(1, intensity));
      return intensity;
    }
    return 0;
  }
}

/** Detects transitions between moving and stopped for brake sighs / holding-brake clunks. */
export class StopDetector {
  private moving = false;
  private wasStopped = true;
  /** Returns 'stop' once when speed falls under threshold after having moved, 'start' when it leaves standstill. */
  tick(speed: number): 'stop' | 'start' | null {
    const v = Math.abs(speed);
    if (this.wasStopped) {
      if (v > 0.25) {
        this.wasStopped = false;
        this.moving = true;
        return 'start';
      }
    } else if (v < 0.06 && this.moving) {
      this.wasStopped = true;
      this.moving = false;
      return 'stop';
    }
    return null;
  }
}

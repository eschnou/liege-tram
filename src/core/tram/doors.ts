import type { DoorPhase, IEventBus } from '../contracts.ts';
import type { TramTuning } from './params.ts';

/**
 * Door state machine for one side of the tram. Cycle:
 *
 *   closed --(released + standstill)--> released --(autoOpenDelay)--> opening --> open
 *   open --(release withdrawn | doorClose | tram moves)--> warning --(warning time)--> closing --> closed (locked)
 *
 * A fresh release request (rising edge) during warning/closing re-opens the doors. Doors never start opening
 * while the tram is moving. `doorClose` is latched until the next release edge so a momentary press wins
 * over a release switch that is still held.
 */
export class DoorSide {
  private timer = 0;
  private closeLatch = false;
  private prevRelease = false;
  private readonly side: 'left' | 'right';
  private readonly target: { phase: DoorPhase; open: number };
  private readonly bus: IEventBus;
  private readonly tuning: TramTuning;

  constructor(side: 'left' | 'right', target: { phase: DoorPhase; open: number }, bus: IEventBus, tuning: TramTuning) {
    this.side = side;
    this.target = target;
    this.bus = bus;
    this.tuning = tuning;
  }

  reset(): void {
    this.timer = 0;
    this.closeLatch = false;
    this.prevRelease = false;
    this.target.phase = 'closed';
    this.target.open = 0;
  }

  get locked(): boolean {
    return this.target.phase === 'closed';
  }

  step(dt: number, release: boolean, closeRequest: boolean, standstill: boolean): void {
    const t = this.target;
    const tun = this.tuning;
    if (release && !this.prevRelease) this.closeLatch = false;
    this.prevRelease = release;
    if (closeRequest) this.closeLatch = true;
    const want = release && !this.closeLatch && standstill;

    switch (t.phase) {
      case 'closed':
        if (want) {
          t.phase = 'released';
          this.timer = 0;
          this.bus.emit({ type: 'doorChime', kind: 'release' });
        }
        break;
      case 'released':
        if (!want) {
          t.phase = 'closed';
          this.bus.emit({ type: 'doorChime', kind: 'closed' });
        } else {
          this.timer += dt;
          if (this.timer >= tun.doorAutoOpenDelay) this.startOpening();
        }
        break;
      case 'opening':
        if (!want) this.startWarning();
        else {
          t.open += dt / tun.doorOpenTime;
          if (t.open >= 1) {
            t.open = 1;
            t.phase = 'open';
          }
        }
        break;
      case 'open':
        if (!want) this.startWarning();
        break;
      case 'warning':
        if (want) this.startOpening(false);
        else {
          this.timer += dt;
          if (this.timer >= tun.doorWarningTime) {
            t.phase = 'closing';
            this.bus.emit({ type: 'doorMotion', side: this.side, opening: false });
          }
        }
        break;
      case 'closing':
        if (want) this.startOpening(false);
        else {
          t.open -= dt / tun.doorCloseTime;
          if (t.open <= 0) {
            t.open = 0;
            t.phase = 'closed';
            this.bus.emit({ type: 'doorChime', kind: 'closed' });
          }
        }
        break;
    }
  }

  private startOpening(chime = true): void {
    this.target.phase = 'opening';
    if (chime) this.bus.emit({ type: 'doorChime', kind: 'open' });
    this.bus.emit({ type: 'doorMotion', side: this.side, opening: true });
  }

  private startWarning(): void {
    this.target.phase = 'warning';
    this.timer = 0;
    this.bus.emit({ type: 'doorChime', kind: 'closeWarning' });
  }
}

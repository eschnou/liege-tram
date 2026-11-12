/**
 * Friction/hydraulic brake sounds (grind + falling-pitch squeak at the end of a stop), the brake sigh and
 * holding-brake clunk at standstill, parking-brake release clunk on departure, emergency-brake air dump.
 */
import type { SimEvent } from '../../core/contracts.ts';
import type { Buffers } from '../buffers.ts';
import { Sm } from '../graph.ts';
import { frictionBrakeLevel } from '../mapping.ts';
import type { AudioModule, Rig } from '../module.ts';
import { StopDetector } from '../scheduling.ts';

export function createBrakes(rig: Rig, bufs: Buffers): AudioModule {
  const { kit, buses } = rig;
  const ctx = kit.ctx;
  const out = buses.tramOut('brakes', { cab: 0.8, ext: 0.7, path: 'body' });

  const grind = kit.band('pink', 'bandpass', 1500, 1.6, 0);
  grind.g.connect(out);
  const hiss = kit.band('white', 'bandpass', 3200, 1.0, 0);
  hiss.g.connect(out);
  const squeak = kit.osc('triangle', 420);
  const squeakLP = kit.filt('bandpass', 900, 3);
  const squeakG = kit.gain(0);
  squeak.connect(squeakLP).connect(squeakG).connect(out);
  const grindA = new Sm(grind.g.gain, ctx, 0, 1e-4);
  const hissA = new Sm(hiss.g.gain, ctx, 0, 1e-4);
  const sqA = new Sm(squeakG.gain, ctx, 0, 1e-4);
  const sqF = new Sm(squeak.frequency, ctx, 420, 1e-3);
  const sqBF = new Sm(squeakLP.frequency, ctx, 900, 1e-3);
  const stop = new StopDetector();

  return {
    update(f, d) {
      const s = f.tram;
      const lvl = frictionBrakeLevel(s.brakeForce, s.v);
      grindA.set(lvl * 0.07, 0.05);
      hissA.set(lvl * 0.018, 0.06);
      // pitch of the end-of-stop squeak falls with speed
      const v = Math.min(3, d.speed);
      sqF.set(260 + 140 * v, 0.04);
      sqBF.set(700 + 500 * v, 0.04);
      sqA.set(lvl * lvl * 0.035 * (d.speed < 1.8 ? 1 : 0.3), 0.05);
      const ev = stop.tick(s.v);
      if (ev === 'stop' && (s.brakeForce > 500 || f.controls.master < 0.05)) {
        kit.shot(bufs.sigh(), out, d.now + 0.05, 0.3);
        kit.shot(bufs.holdBrake(), out, d.now + 0.12, 0.3);
      } else if (ev === 'start') {
        kit.shot(bufs.brakeRelease(), out, d.now, 0.2);
      }
    },
    onEvent(e: SimEvent, d) {
      if (e.type === 'emergencyBrake') {
        if (e.on) {
          kit.shot(bufs.dump(), out, d.now, 1.0);
          kit.shot(bufs.holdBrake(), out, d.now + 0.05, 0.9, 0.8);
        } else kit.shot(bufs.recharge(), out, d.now, 0.4);
      }
    },
  };
}

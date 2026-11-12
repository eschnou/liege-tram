/**
 * Wheel/rail rolling noise by surface (roar band, hiss, structure rumble, gravel crunch on ballast, curve growl),
 * rail-joint double thumps per bogie and points clatter.
 */
import type { SimEvent, TrackSurface } from '../../core/contracts.ts';
import type { Buffers } from '../buffers.ts';
import { Sm } from '../graph.ts';
import { jointCabGain, rollingLevels, type RollingLevels } from '../mapping.ts';
import type { AudioModule, Rig } from '../module.ts';
import { planJoint } from '../scheduling.ts';

export function createRolling(rig: Rig, bufs: Buffers): AudioModule {
  const { kit, buses } = rig;
  const ctx = kit.ctx;
  const out = buses.tramOut('rolling', { cab: 1.6, ext: 2.0, path: 'body' });
  const lp = kit.filt('lowpass', 9000, 0.5);
  lp.connect(out);
  const lpF = new Sm(lp.frequency, ctx, 9000, 1e-3);

  const rumble = kit.band('brown', 'lowpass', 200, 0.7, 0);
  rumble.g.connect(lp);
  const rumble2 = kit.band('pink', 'bandpass', 110, 1.2, 0);
  rumble2.g.connect(lp);
  const roar = kit.band('pink', 'bandpass', 900, 0.8, 0);
  roar.g.connect(lp);
  const roar2 = kit.band('pink2', 'bandpass', 2200, 0.7, 0);
  roar2.g.connect(lp);
  const hiss = kit.band('white', 'highpass', 3000, 0.6, 0);
  hiss.g.connect(lp);
  // gravel
  const grv = kit.loop(bufs.gravel());
  const grvBP = kit.filt('bandpass', 1800, 0.7);
  const grvG = kit.gain(0);
  grv.connect(grvBP).connect(grvG).connect(lp);
  // curve growl: noise with a ~9 Hz stick-slip flutter
  const growlBand = kit.band('pink2', 'bandpass', 520, 1.8, 1);
  const growlAM = kit.gain(0.5);
  const growlOut = kit.gain(0);
  const growlLFO = kit.osc('sine', 9);
  const growlLFOG = kit.gain(0.45);
  growlLFO.connect(growlLFOG).connect(growlAM.gain);
  growlBand.g.connect(growlAM).connect(growlOut).connect(lp);
  // faint corrugation tone
  const corr = kit.osc('sine', 300);
  const corrG = kit.gain(0);
  corr.connect(corrG).connect(lp);

  const rumbleA = new Sm(rumble.g.gain, ctx, 0, 1e-4);
  const rumble2A = new Sm(rumble2.g.gain, ctx, 0, 1e-4);
  const roarA = new Sm(roar.g.gain, ctx, 0, 1e-4);
  const roarF = new Sm(roar.f.frequency, ctx, 900, 1e-3);
  const roar2A = new Sm(roar2.g.gain, ctx, 0, 1e-4);
  const hissA = new Sm(hiss.g.gain, ctx, 0, 1e-4);
  const grvA = new Sm(grvG.gain, ctx, 0, 1e-4);
  const growlA = new Sm(growlOut.gain, ctx, 0, 1e-4);
  const corrA = new Sm(corrG.gain, ctx, 0, 1e-4);
  const corrF = new Sm(corr.frequency, ctx, 300, 1e-3);
  const lv = {} as RollingLevels;

  // joints: one input per bogie with its own cab/ext routing
  const jointIn: GainNode[] = [];
  const bogieIn = (b: number): GainNode => {
    const i = Math.min(3, Math.max(0, b));
    if (!jointIn[i]) {
      const pos = i === 0 ? 'front' : i === 3 ? 'rear' : 'mid';
      jointIn[i] = buses.tramOut('joints', { cab: jointCabGain(i), ext: 0.6, path: 'body', extPos: pos });
    }
    return jointIn[i]!;
  };
  let counter = 0;
  let surface: TrackSurface = 'paved';
  const hits: ReturnType<typeof planJoint> = [];

  return {
    update(f, d) {
      surface = f.surface;
      rollingLevels(f.surface, f.tram.v, f.env.wetness, f.curvature, lv);
      lpF.set(lv.lp, 0.1);
      const k = 0.22;
      rumbleA.set(lv.rumble * k * 0.5, 0.1);
      rumble2A.set(lv.rumble * k * 0.55, 0.1);
      roarA.set(lv.roar * k * 0.5, 0.1);
      roarF.set(lv.roarFreq, 0.15);
      roar2A.set(lv.roar * k * 0.22, 0.1);
      hissA.set(lv.hiss * k * 0.07, 0.1);
      grvA.set(lv.gravel * k * 0.35, 0.1);
      growlA.set(lv.growl * k * 0.65, 0.12);
      corrA.set(lv.roar * 0.006, 0.15);
      corrF.set(Math.max(40, d.speed / 0.05), 0.1);
    },
    onEvent(e: SimEvent, d) {
      if (e.type === 'railJoint') {
        planJoint(e.bogie, e.speed, surface, counter++, hits);
        const grass = surface === 'grass';
        for (const h of hits) kit.shot(bufs.thump(h.variant), bogieIn(h.bogie), d.now + h.delay, h.gain * 0.1, grass ? 0.8 : 0.95 + 0.1 * ((counter * 7) % 5) / 5);
      } else if (e.type === 'pointsClatter') {
        const dt = planJoint(e.bogie, e.speed, surface, counter++, hits);
        const g = Math.min(1.2, 0.2 + Math.abs(e.speed) / 10);
        for (const h of dt) kit.shot(bufs.clatter(), bogieIn(h.bogie), d.now + h.delay, g * 0.2 * h.gain, 0.97 + 0.06 * ((counter * 3) % 4) / 4);
      }
    },
  };
}

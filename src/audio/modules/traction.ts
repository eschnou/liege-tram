/**
 * Traction drive: IGBT inverter whine (stepped synchronous-PWM carrier, ± 2·fm sidebands), motor magnetic hum,
 * gear mesh, line-choke hum, low-speed asynchronous "gurgle", motor cooling fan. Regenerative braking uses
 * a lower, duller carrier with stronger sidebands. All plain oscillators + a few filters.
 */
import { Sm } from '../graph.ts';
import { CarrierTracker, gearMeshHz, motorHz, tractionLevels, type CarrierState, type TractionLevels } from '../mapping.ts';
import type { AudioModule, Rig } from '../module.ts';

export function createTraction(rig: Rig): AudioModule {
  const { kit, buses } = rig;
  const ctx = kit.ctx;
  const out = buses.tramOut('traction', { cab: 0.3, ext: 0.27, path: 'body' });
  const tone = kit.filt('lowpass', 3200, 0.6);
  tone.connect(out);
  const toneF = new Sm(tone.frequency, ctx, 3200, 1e-3);

  // helper: oscillator -> gain -> tone bus
  const voice = (type: OscillatorType, f = 100) => {
    const o = kit.osc(type, f);
    const g = kit.gain(0);
    o.connect(g).connect(tone);
    return { o, g, f: new Sm(o.frequency, ctx, f, 1e-4), a: new Sm(g.gain, ctx, 0, 1e-4) };
  };
  const car = voice('sine');
  const carSq = voice('square');
  const carSqLP = kit.filt('lowpass', 2600, 0.5);
  carSq.g.disconnect();
  carSq.g.connect(carSqLP).connect(tone);
  const harm = voice('sine');
  const sbLo = voice('sine');
  const sbHi = voice('sine');
  const motor = voice('triangle');
  const gear = voice('sine');
  const gear2 = voice('sine');
  const choke1 = voice('sine', 133);
  const choke2 = voice('sine', 266);
  
  // low-speed gurgle: noise modulated by a slow-ish oscillator
  const gAM = kit.gain(0.5);
  const gOut = kit.gain(0);
  const lfo = kit.osc('sine', 18);
  const lfoG = kit.gain(0.5);
  lfo.connect(lfoG).connect(gAM.gain);
  const gb = kit.band('pink', 'bandpass', 820, 2.5, 1);
  gb.g.connect(gAM).connect(gOut).connect(tone);
  const gurgleA = new Sm(gOut.gain, ctx, 0, 1e-4);
  const lfoF = new Sm(lfo.frequency, ctx, 18, 1e-4);

  // cooling fan noise
  const fan = kit.band('pink', 'bandpass', 600, 1.1, 0);
  fan.g.connect(tone);
  const fanA = new Sm(fan.g.gain, ctx, 0, 1e-4);
  const fanF = new Sm(fan.f.frequency, ctx, 600, 1e-3);

  const tracker = new CarrierTracker();
  const cs: CarrierState = { carrier: 1050, mode: -1 };
  const lv = {} as TractionLevels;
  let t = 0;

  return {
    update(f, d) {
      const s = f.tram;
      const fm = motorHz(s.motorSpeed);
      tractionLevels(s.motorLoad, s.motorSpeed, s.v, d.powered, lv);
      tracker.update(fm, cs);
      t += d.dt;
      const regen = lv.regen;
      // async mode: a little random wobble in the carrier, like randomised PWM
      const wob = cs.mode < 0 ? 1 + 0.012 * Math.sin(t * 7.3) + 0.008 * Math.sin(t * 19.1) : 1;
      const carrier = cs.carrier * (regen ? 0.8 : 1) * wob;
      const fast = 0.006;
      car.f.set(carrier, fast);
      carSq.f.set(carrier, fast);
      harm.f.set(carrier * 2, fast);
      const sb = Math.max(2 * fm, 4);
      sbLo.f.set(Math.max(60, carrier - sb), fast);
      sbHi.f.set(carrier + sb, fast);
      motor.f.set(Math.max(30, fm * 6), 0.02);
      const gm = gearMeshHz(s.v);
      gear.f.set(Math.max(40, gm), 0.02);
      gear2.f.set(Math.max(80, gm * 2), 0.02);

      const w = 0.045 * (d.onLine ? 1 : 0.85); // overall whine level; battery sections are quieter
      car.a.set(lv.whine * w * (regen ? 1.2 : 1), 0.03);
      carSq.a.set(lv.whine * w * (regen ? 0.15 : 0.5), 0.03);
      harm.a.set(lv.harm * w * 0.6, 0.03);
      sbLo.a.set(lv.side * w * 0.8, 0.03);
      sbHi.a.set(lv.side * w * 0.8, 0.03);
      motor.a.set(lv.motor * 0.05 * (regen ? 0.6 : 1), 0.05);
      gear.a.set(lv.gear * 0.03, 0.08);
      gear2.a.set(lv.gear * 0.012, 0.08);
      // the line choke / filter only hums when fed from the wire (pantograph down: none)
      const ck = d.onLine ? lv.choke : 0;
      choke1.a.set(ck * 0.012, 0.05);
      choke2.a.set(ck * 0.005, 0.05);
      toneF.set(lv.brightness, 0.1);
      gurgleA.set(lv.gurgle * 0.22, 0.06);
      lfoF.set(10 + fm * 1.6, 0.05);
      fanA.set(lv.fan * 0.05, 0.1);
      fanF.set(450 + 900 * Math.min(1, Math.abs(s.motorSpeed)), 0.1);
    },
  };
}

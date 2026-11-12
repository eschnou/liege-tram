/**
 * Vehicle body: auxiliary converter + HVAC fan (present at standstill, spool up when the pantograph makes
 * contact), air compressor cycles, wind noise with speed, body creaks from sway/jerk, pantograph raise/lower
 * and line arcing, wiper motor + blade strokes.
 */
import type { SimEvent } from '../../core/contracts.ts';
import type { Buffers } from '../buffers.ts';
import { Sm } from '../graph.ts';
import { clamp, creakIntensity, smoothstep } from '../mapping.ts';
import type { AudioModule, Rig } from '../module.ts';
import { CreakGate } from '../scheduling.ts';

export function createHvac(rig: Rig, bufs: Buffers): AudioModule {
  const { kit, buses } = rig;
  const ctx = kit.ctx;
  const out = buses.tramOut('hvac', { cab: 0.18, ext: 0.1, path: 'direct', extPos: 'mid' });
  // aux converter hum
  const hum = [133, 266, 399].map((f, i) => {
    const o = kit.osc('sine', f);
    const o2 = kit.osc('sine', f * 1.004);
    const g = kit.gain([0.35, 0.2, 0.1][i]!);
    o.connect(g);
    const g2 = kit.gain(0.35);
    o2.connect(g2).connect(g);
    return { o, o2, g };
  });
  const humOut = kit.gain(0);
  hum.forEach((h) => h.g.connect(humOut));
  const sw = kit.osc('sine', 4200);
  const swG = kit.gain(0.02);
  sw.connect(swG).connect(humOut);
  humOut.connect(out);
  const humA = new Sm(humOut.gain, ctx, 0, 1e-4);
  const humF = hum.map((h, i) => [new Sm(h.o.frequency, ctx, 133 * (i + 1), 1e-4), new Sm(h.o2.frequency, ctx, 133 * (i + 1) * 1.004, 1e-4)] as const);

  // HVAC fan: broadband + blade pass
  const fan = kit.band('pink', 'bandpass', 420, 0.7, 0);
  fan.g.connect(out);
  const fanHi = kit.band('white2', 'bandpass', 2600, 0.5, 0);
  fanHi.g.connect(out);
  const blade = kit.osc('sine', 190);
  const bladeG = kit.gain(0);
  blade.connect(bladeG).connect(out);
  const fanA = new Sm(fan.g.gain, ctx, 0, 1e-4);
  const fanF = new Sm(fan.f.frequency, ctx, 420, 1e-3);
  const fanHiA = new Sm(fanHi.g.gain, ctx, 0, 1e-4);
  const bladeA = new Sm(bladeG.gain, ctx, 0, 1e-4);
  const bladeF = new Sm(blade.frequency, ctx, 190, 1e-3);

  // compressor cycle
  const comp = kit.band('brown', 'lowpass', 180, 0.7, 0);
  const compAM = kit.gain(0.5);
  const compLFO = kit.osc('sine', 5.5);
  const compLFOG = kit.gain(0.5);
  compLFO.connect(compLFOG).connect(compAM.gain);
  const compOut = kit.gain(0);
  comp.g.connect(compAM).connect(compOut).connect(out);
  const compA = new Sm(compOut.gain, ctx, 0, 1e-4);

  let spool = 0;
  let compOn = 0;
  let compTimer = 20 + rig.rng() * 40;

  return {
    update(f, d) {
      const target = d.powered ? 1 : 0;
      // spool up in ~2.5 s, spool down ~4 s
      spool += (target - spool) * Math.min(1, d.dt / (target > spool ? 1.4 : 2.2));
      const s = spool * spool;
      humA.set(s * 0.1, 0.1);
      const pitch = 0.5 + 0.5 * spool;
      humF.forEach(([a, b], i) => {
        a.set(133 * (i + 1) * pitch, 0.05);
        b.set(133 * (i + 1) * pitch * 1.004, 0.05);
      });
      fanA.set(s * 0.1, 0.1);
      fanF.set(250 + 220 * spool, 0.1);
      fanHiA.set(s * 0.008, 0.1);
      bladeA.set(s * 0.012, 0.1);
      bladeF.set(70 + 130 * spool, 0.05);
      // compressor: run for ~7 s every 40-100 s while powered
      if (d.powered) {
        compTimer -= d.dt;
        if (compTimer < 0) {
          compOn = compOn ? 0 : 1;
          compTimer = compOn ? 6 + rig.rng() * 4 : 40 + rig.rng() * 60;
        }
      } else compOn = 0;
      compA.set(compOn * 0.16, 0.4);
    },
  };
}

export function createWind(rig: Rig): AudioModule {
  const { kit, buses } = rig;
  const ctx = kit.ctx;
  // inside the cab: air rushing around the windscreen + whistle at speed
  const cabOut = buses.tramOut('wind', { cab: 1.0, ext: 0, path: 'direct' });
  const cw = kit.band('pink', 'bandpass', 700, 0.6, 0);
  cw.g.connect(cabOut);
  const whistle = kit.osc('sine', 1450);
  const wg = kit.gain(0);
  whistle.connect(wg).connect(cabOut);
  const cwA = new Sm(cw.g.gain, ctx, 0, 1e-4);
  const cwF = new Sm(cw.f.frequency, ctx, 700, 1e-3);
  const wgA = new Sm(wg.gain, ctx, 0, 1e-4);
  const wgF = new Sm(whistle.frequency, ctx, 1450, 1e-3);
  // outside: wind (ambient + relative to speed), gusting
  const wOut = buses.worldOut('wind');
  const ow = kit.band('pink2', 'bandpass', 450, 0.5, 0);
  ow.g.connect(wOut);
  const ow2 = kit.band('brown', 'lowpass', 160, 0.7, 0);
  ow2.g.connect(wOut);
  const owA = new Sm(ow.g.gain, ctx, 0, 1e-4);
  const owF = new Sm(ow.f.frequency, ctx, 450, 1e-3);
  const ow2A = new Sm(ow2.g.gain, ctx, 0, 1e-4);
  let t = 0;
  return {
    update(f, d) {
      t += d.dt;
      const v = d.speed;
      const sp = Math.pow(v / 20, 2);
      cwA.set(sp * 0.04, 0.2);
      cwF.set(500 + 40 * v, 0.2);
      wgA.set(smoothstep(12, 19, v) * 0.0025 * (1 + 0.3 * Math.sin(t * 3.1)), 0.2);
      wgF.set(1380 + 12 * v + 25 * Math.sin(t * 1.7), 0.1);
      const w = Math.hypot(f.env.wind[0], f.env.wind[1]);
      const gust = 0.75 + 0.25 * Math.sin(t * 0.37) * Math.sin(t * 0.91 + 1) + 0.15 * Math.sin(t * 2.3);
      const rel = clamp(w * gust + v * 0.3, 0, 30);
      const lvl = Math.pow(rel / 10, 1.6);
      owA.set(lvl * 0.07, 0.3);
      owF.set(300 + 40 * rel, 0.3);
      ow2A.set(lvl * 0.1, 0.3);
    },
  };
}

export function createCreaks(rig: Rig, bufs: Buffers): AudioModule {
  const { kit, buses } = rig;
  const out = buses.tramOut('creaks', { cab: 0.9, ext: 0.12, path: 'direct', extPos: 'mid' });
  const gate = new CreakGate();
  let prevSway = 0;
  let swayVel = 0;
  let n = 0;
  return {
    update(f, d) {
      const s = f.tram;
      const dv = d.dt > 0 ? (s.sway - prevSway) / d.dt : 0;
      prevSway = s.sway;
      swayVel += (dv - swayVel) * Math.min(1, d.dt / 0.08);
      const inten = creakIntensity(s.sway, swayVel, s.jerk, s.v);
      const trig = gate.tick(d.dt, inten, rig.rng());
      if (trig > 0) kit.shot(bufs.creak(n++ + Math.floor(rig.rng() * 6)), out, d.now, clamp(trig, 0.15, 1) * 0.2, 0.85 + 0.3 * rig.rng());
    },
  };
}

export function createPantograph(rig: Rig, bufs: Buffers): AudioModule {
  const { kit, buses } = rig;
  const ctx = kit.ctx;
  const out = buses.tramOut('pantograph', { cab: 0.5, ext: 0.7, path: 'body', extPos: 'mid' });
  const arc = kit.loop(bufs.arcing());
  const arcG = kit.gain(0);
  arc.connect(arcG).connect(out);
  const arcA = new Sm(arcG.gain, ctx, 0, 1e-4);
  return {
    update(f, d) {
      // sliding contact exists only with the arm in contact with the wire (not lowered, not over-extended off the wire)
      arcA.set(d.onLine ? f.tram.pantograph * smoothstep(1, 10, d.speed) * 0.03 * (1 + f.env.wetness) : 0, 0.2);
    },
    onEvent(e: SimEvent, d) {
      if (e.type === 'pantograph') kit.shot(e.up ? bufs.pantoRise() : bufs.pantoFall(), out, d.now, 0.45);
    },
  };
}

export function createWipers(rig: Rig, bufs: Buffers): AudioModule {
  const { kit, buses } = rig;
  const ctx = kit.ctx;
  const out = buses.tramOut('wipers', { cab: 1.0, ext: 0.15, path: 'direct', extPos: 'front' });
  const motor = kit.osc('sawtooth', 92);
  const mlp = kit.filt('lowpass', 380, 0.8);
  const mg = kit.gain(0);
  motor.connect(mlp).connect(mg).connect(out);
  const mA = new Sm(mg.gain, ctx, 0, 1e-4);
  const mF = new Sm(motor.frequency, ctx, 92, 1e-3);
  let wet = false;
  return {
    update(f) {
      mA.set(f.controls.wiper > 0 ? 0.012 * f.controls.wiper : 0, 0.15);
      mF.set(f.controls.wiper === 2 ? 118 : 92, 0.3);
      wet = f.env.rain > 0.12 || f.env.wetness > 0.5;
    },
    onEvent(e: SimEvent, d) {
      if (e.type === 'wiper') {
        kit.shot(bufs.wiper(wet), out, d.now, 0.35, e.stroke === 'out' ? 1 : 0.94);
      }
    },
  };
}

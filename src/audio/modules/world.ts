/**
 * Weather and city: rain (roof/windscreen inside the cab, hiss and splash outside), thunder with distance delay and
 * roll-off, and the ambience bed (traffic, birds, night hush) following the time of day.
 */
import type { SimEvent } from '../../core/contracts.ts';
import type { Buffers } from '../buffers.ts';
import { Sm } from '../graph.ts';
import { ambienceMix, clamp, smoothstep, type AmbienceMix } from '../mapping.ts';
import type { AudioModule, Rig } from '../module.ts';
import type { Samples } from '../samples.ts';

export function createRain(rig: Rig, bufs: Buffers): AudioModule {
  const { kit, buses } = rig;
  const ctx = kit.ctx;
  // inside: roof drumming + windscreen ticks
  const cabOut = buses.tramOut('rain', { cab: 1.0, ext: 0, path: 'direct' });
  const roofBed = kit.band('pink', 'bandpass', 1100, 0.5, 0);
  roofBed.g.connect(cabOut);
  const roofDrum = kit.band('brown', 'bandpass', 260, 1.6, 0);
  roofDrum.g.connect(cabOut);
  const roofTicks = kit.loop(bufs.droplets('roof'));
  const roofTG = kit.gain(0);
  roofTicks.connect(roofTG).connect(cabOut);
  const glassTicks = kit.loop(bufs.droplets('glass'), 1, 1.3);
  const glassG = kit.gain(0);
  glassTicks.connect(glassG).connect(cabOut);
  // outside: hiss + splashes
  const wOut = buses.worldOut('rain');
  const hiss = kit.band('white2', 'highpass', 3500, 0.6, 0);
  hiss.g.connect(wOut);
  const body = kit.band('pink2', 'bandpass', 1600, 0.5, 0);
  body.g.connect(wOut);
  const sparse = kit.loop(bufs.droplets('sparse'), 1, 0.7);
  const sparseG = kit.gain(0);
  sparse.connect(sparseG).connect(wOut);
  const dense = kit.loop(bufs.droplets('dense'), 1, 1.1);
  const denseG = kit.gain(0);
  dense.connect(denseG).connect(wOut);
  const A = (p: AudioParam) => new Sm(p, ctx, 0, 1e-4);
  const roofBedA = A(roofBed.g.gain), roofDrumA = A(roofDrum.g.gain), roofTA = A(roofTG.gain), glassA = A(glassG.gain);
  const hissA = A(hiss.g.gain), bodyA = A(body.g.gain), sparseA = A(sparseG.gain), denseA = A(denseG.gain);
  return {
    update(f, d) {
      const r = clamp(f.env.rain, 0, 1);
      const rr = Math.pow(r, 0.8);
      roofBedA.set(rr * 0.08, 0.3);
      roofDrumA.set(Math.pow(r, 1.4) * 0.2, 0.3);
      roofTA.set(rr * 0.12, 0.3);
      // windscreen ticks hit mostly when moving into the rain
      glassA.set(rr * (0.05 + 0.07 * smoothstep(0, 15, d.speed)), 0.3);
      hissA.set(rr * 0.05, 0.3);
      bodyA.set(Math.pow(r, 1.2) * 0.05, 0.3);
      sparseA.set(r > 0 ? clamp(1.4 - r * 2.2, 0, 1) * rr * 0.22 : 0, 0.3);
      denseA.set(smoothstep(0.25, 0.9, r) * 0.22, 0.3);
    },
  };
}

export function createThunder(rig: Rig, bufs: Buffers): AudioModule {
  const { kit, buses } = rig;
  const out = buses.worldOut('thunder');
  let n = 0;
  return {
    update() {},
    onEvent(e: SimEvent, d) {
      if (e.type !== 'thunder') return;
      const dist = Math.max(50, e.distance);
      const delay = Math.min(25, dist / 343);
      const gain = clamp(1.3 * Math.pow(400 / (400 + dist), 0.9), 0.04, 1);
      const cutoff = clamp(7000 * (600 / (600 + dist)) + 140, 140, 9000);
      const lp = kit.filt('lowpass', cutoff, 0.6);
      const g = kit.shot(bufs.thunder(n++), lp, d.now + delay, gain * 0.6);
      if (!g) return;
      // direction: pan by the strike bearing relative to where the listener faces (yaw convention, 0 = north = -Z)
      let panner: StereoPannerNode | null = null;
      if (e.bearing !== undefined && typeof kit.ctx.createStereoPanner === 'function') {
        const fw = d.frame?.listener.forward ?? [0, 0, -1];
        const h = Math.hypot(fw[0], fw[2]) || 1;
        const sx = -Math.sin(e.bearing);
        const sz = -Math.cos(e.bearing);
        const pan = clamp(sx * (-fw[2] / h) + sz * (fw[0] / h), -1, 1); // dot(strike dir, listener right = (-fz, fx))
        panner = kit.ctx.createStereoPanner();
        panner.pan.value = pan * 0.85;
        lp.connect(panner).connect(out);
      } else lp.connect(out);
      kit.count++;
      // clean up the filter after playback (thunder is 9 s long)
      const stopAt = d.now + delay + 10;
      const cleaner = kit.ctx.createConstantSource();
      cleaner.onended = () => {
        lp.disconnect();
        panner?.disconnect();
        kit.count--;
      };
      cleaner.start(0);
      cleaner.stop(stopAt);
    },
  };
}

export function createAmbience(rig: Rig, bufs: Buffers, samples?: Samples): AudioModule {
  const { kit, buses } = rig;
  const ctx = kit.ctx;
  const out = buses.worldOut('ambience');
  const traffic = kit.band('pink', 'lowpass', 320, 0.6, 0);
  traffic.g.connect(out);
  const trafficMid = kit.band('pink2', 'bandpass', 900, 0.4, 0);
  trafficMid.g.connect(out);
  const tyres = kit.band('white2', 'bandpass', 3200, 0.5, 0);
  tyres.g.connect(out);
  const night = kit.band('brown', 'lowpass', 110, 0.7, 0);
  night.g.connect(out);
  const A = (p: AudioParam) => new Sm(p, ctx, 0, 1e-4);
  const trA = A(traffic.g.gain), tmA = A(trafficMid.g.gain), tyA = A(tyres.g.gain), niA = A(night.g.gain);
  // birds: random phrases through three fixed pan positions
  const pans = [-0.7, 0.05, 0.7].map((p) => {
    const sp = kit.stereoPan(p);
    const g = kit.gain(1);
    sp.connect(g).connect(out);
    return sp;
  });
  const mix = {} as AmbienceMix;
  let birdTimer = 2;
  let bird = 0;
  return {
    update(f, d) {
      const e = f.env;
      ambienceMix(e.timeOfDay, e.rain, f.greenery ?? 0.3, e.wetness, e.snow, mix);
      const damp = 1 - 0.35 * e.fog - 0.5 * e.snow;
      // the sampled street/night beds carry part of the city bed: thin the synthesised traffic when they are loaded
      const sk = samples?.has('street-day') ? 0.55 : 1;
      trA.set(mix.traffic * 0.085 * sk, 1.0);
      tmA.set(mix.traffic * 0.02 * damp * sk, 1.0);
      tyA.set(mix.traffic * mix.wetTyres * 0.014 * damp, 1.0);
      niA.set(mix.night * 0.05 * (samples?.has('night-city') ? 0.5 : 1), 1.5);
      // birds
      if (mix.birds > 0.02) {
        birdTimer -= d.dt;
        if (birdTimer <= 0) {
          birdTimer = (0.6 + rig.rng() * 3.5) / mix.birds;
          const k = Math.floor(rig.rng() * 3);
          kit.shot(bufs.bird(bird++ + Math.floor(rig.rng() * 8)), pans[k]!, d.now, (0.04 + 0.05 * rig.rng()) * (0.5 + 0.5 * mix.birds), 0.9 + 0.3 * rig.rng());
        }
      }
    },
  };
}

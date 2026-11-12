/**
 * Driver-facing and passenger-facing sounds: door motors/seals, door chimes and close-warning beeps, tram bell,
 * horn, vigilance buzzer and warning beeps, relay ticks and switch clicks, collision impacts, passenger information.
 */
import type { SimEvent } from '../../core/contracts.ts';
import type { Buffers } from '../buffers.ts';
import { Sm } from '../graph.ts';
import { clamp, pickVoice, SPEECH_LANG } from '../mapping.ts';
import type { AudioModule, Rig } from '../module.ts';
import { RepeatScheduler } from '../scheduling.ts';
import { LoopVoice, type Samples } from '../samples.ts';

export function createDoors(rig: Rig, bufs: Buffers, samples: Samples): AudioModule {
  const { kit, buses } = rig;
  const ctx = kit.ctx;
  const out = buses.tramOut('doors', { cab: 0.7, ext: 0.9, path: 'body', extPos: 'mid' });
  const sides = (['left', 'right'] as const).map((side, i) => {
    const pan = kit.stereoPan(i ? 0.6 : -0.6);
    pan.connect(out);
    const o = kit.osc('sawtooth', 160);
    const lp = kit.filt('lowpass', 900, 1.2);
    const g = kit.gain(0);
    o.connect(lp).connect(g).connect(pan);
    const n = kit.band('pink', 'bandpass', 800, 1.2, 0);
    n.g.connect(g);
    return { side, pan, o, g, n, f: new Sm(o.frequency, ctx, 160, 1e-3), a: new Sm(g.gain, ctx, 0, 1e-4), nA: new Sm(n.g.gain, ctx, 0, 1e-4), prev: 0, rate: 0, prevPhase: 'closed' as string };
  });
  return {
    update(f, d) {
      for (const s of sides) {
        const st = s.side === 'left' ? f.tram.doorsLeft : f.tram.doorsRight;
        const dv = d.dt > 0 ? Math.abs(st.open - s.prev) / d.dt : 0;
        s.prev = st.open;
        s.rate += (dv - s.rate) * Math.min(1, d.dt / 0.06);
        const r = clamp(s.rate / 0.7, 0, 1.5);
        // the sampled door recordings already contain the motor, hiss and end thump
        const sampled = samples.has('door-open') && samples.has('door-close');
        const k = sampled ? 0 : 1;
        s.f.set(120 + 130 * r, 0.04);
        s.a.set(r > 0.05 ? 0.035 * Math.min(1, r * 1.5) * k : 0, 0.03);
        s.nA.set(r > 0.05 ? 0.5 * Math.min(1, r) * k : 0, 0.04);
        if (st.phase !== s.prevPhase) {
          if (!sampled && st.phase === 'open' && s.prevPhase === 'opening') kit.shot(bufs.doorStop(), s.pan, d.now, 0.2);
          if (!sampled && st.phase === 'closed' && s.prevPhase === 'closing') {
            kit.shot(bufs.doorSeal(), s.pan, d.now, 0.3);
            kit.shot(bufs.latch(), s.pan, d.now + 0.06, 0.3);
          }
          s.prevPhase = st.phase;
        }
      }
    },
    onEvent(e: SimEvent, d) {
      if (e.type === 'doorMotion') {
        const s = sides[e.side === 'left' ? 0 : 1]!;
        const rec = samples.get(e.opening ? 'door-open' : 'door-close');
        if (rec && samples.has('door-open') && samples.has('door-close')) {
          kit.shot(rec, s.pan, d.now, 0.55, 0.985 + 0.03 * rig.rng());
          return;
        }
        kit.shot(bufs.pssht(), s.pan, d.now, 0.15);
        kit.shot(bufs.latch(), s.pan, d.now + 0.05, 0.4);
      }
    },
  };
}

export function createChimes(rig: Rig, bufs: Buffers, samples: Samples): AudioModule {
  const { kit, buses } = rig;
  const out = buses.tramOut('chimes', { cab: 0.6, ext: 0.8, path: 'body', extPos: 'mid' });
  const sched = new RepeatScheduler();
  let warnUntil = 0;
  const times: number[] = [];
  const beeps = new LoopVoice(kit.ctx, out);
  return {
    update(f, d) {
      const warn = f.tram.doorsLeft.phase === 'warning' || f.tram.doorsRight.phase === 'warning' || d.now < warnUntil;
      const rec = samples.get('door-warning');
      if (rec) {
        // sampled beep train loops while the warning lasts
        if (warn && !beeps.active) beeps.start(rec, samples.entry('door-warning')!, 0.4, 0.005);
        else if (!warn && beeps.active) beeps.stop(0.04);
        return;
      }
      sched.setHeld(warn, d.now);
      times.length = 0;
      sched.tick(d.now, 0.06, 0.36, times);
      for (const t of times) kit.shot(bufs.beep(), out, t, 0.22);
    },
    onEvent(e: SimEvent, d) {
      if (e.type !== 'doorChime') return;
      const pick = (id: string, synth: () => AudioBuffer, gain: number) => {
        const rec = samples.get(id);
        kit.shot(rec ?? synth(), out, d.now, rec ? gain * 1.1 : gain);
      };
      if (e.kind === 'release') pick('chime-release', bufs.chimeRelease, 0.4);
      else if (e.kind === 'open') pick('chime-open', bufs.chimeOpen, 0.4);
      else if (e.kind === 'closed') pick('chime-closed', bufs.chimeClosed, 0.35);
      else if (e.kind === 'closeWarning') warnUntil = d.now + 2.2;
    },
  };
}

export function createBell(rig: Rig, bufs: Buffers, samples: Samples): AudioModule {
  const { kit, buses } = rig;
  const out = buses.tramOut('bell', { cab: 0.7, ext: 0.9, path: 'body', extPos: 'front' });
  const sched = new RepeatScheduler();
  let usesEvents = false;
  let held = false;
  let n = 0;
  const times: number[] = [];
  return {
    update(f, d) {
      if (!usesEvents) held = f.controls.bell;
      sched.setHeld(held, d.now);
      times.length = 0;
      sched.tick(d.now, 0.06, 0.3, times);
      for (const t of times) {
        const rec = samples.get(n % 2 ? 'gong-b' : 'gong-a');
        if (rec) kit.shot(rec, out, t, 0.2, 0.98 + 0.04 * rig.rng());
        else kit.shot(bufs.bell(n % 2), out, t, 0.12, 1);
        n++;
      }
    },
    onEvent(e: SimEvent, d) {
      if (e.type === 'bell') {
        usesEvents = true;
        held = e.on;
      } else if (e.type === 'emergencyBrake' && e.on) {
        const rec = samples.get('gong-pattern');
        if (rec) kit.shot(rec, out, d.now + 0.05, 0.3);
      }
    },
  };
}

export function createHorn(rig: Rig, samples: Samples): AudioModule {
  const { kit, buses } = rig;
  const ctx = kit.ctx;
  const out = buses.tramOut('horn', { cab: 0.5, ext: 1.0, path: 'body', extPos: 'front' });
  const lp = kit.filt('lowpass', 2300, 0.7);
  const g = kit.gain(0);
  lp.connect(g).connect(out);
  // dual-tone horn: minor third, saw + square, slight detune beating
  for (const [f, type, a] of [[392, 'sawtooth', 0.3], [393.6, 'square', 0.12], [494, 'sawtooth', 0.3], [496, 'square', 0.12]] as const) {
    const o = kit.osc(type, f);
    const og = kit.gain(a);
    o.connect(og).connect(lp);
  }
  const air = kit.band('white', 'bandpass', 1800, 1, 0.03);
  air.g.connect(lp);
  const gA = new Sm(g.gain, ctx, 0, 1e-4);
  let usesEvents = false;
  let on = false;
  const sampled = new LoopVoice(kit.ctx, out);
  return {
    update(f) {
      if (!usesEvents) on = f.controls.horn;
      const rec = samples.get('horn');
      // recorded horn: attack + sustain loop, released with a short fade; the synthesised one is gated off
      if (rec) {
        if (on && !sampled.active) sampled.start(rec, samples.entry('horn')!, 0.7, 0.004);
        else if (!on && sampled.active) sampled.stop(samples.entry('horn')?.release ?? 0.06);
      } else if (sampled.active && !on) sampled.stop(0.05);
      gA.set(on && !rec ? 0.5 : 0, on ? 0.02 : 0.05);
    },
    onEvent(e: SimEvent) {
      if (e.type === 'horn') {
        usesEvents = true;
        on = e.on;
      }
    },
  };
}

export function createAlerts(rig: Rig, bufs: Buffers): AudioModule {
  const { kit, buses } = rig;
  const ctx = kit.ctx;
  const out = buses.tramOut('alerts', { cab: 0.9, ext: 0, path: 'direct' });
  // vigilance buzzer: two square tones, gated at 2.5 Hz (level 1) or continuous (level 2)
  const buzz = kit.gain(0);
  const bp = kit.filt('bandpass', 1100, 0.8);
  const gate = kit.gain(0);
  const lfo = kit.osc('square', 2.5);
  const lfoLP = kit.filt('lowpass', 40, 0.7);
  const lfoG = kit.gain(0.5);
  lfo.connect(lfoLP).connect(lfoG).connect(gate.gain);
  for (const f of [880, 1175]) {
    const o = kit.osc('square', f);
    const g = kit.gain(0.5);
    o.connect(g).connect(bp);
  }
  bp.connect(gate).connect(buzz).connect(out);
  const buzzA = new Sm(buzz.gain, ctx, 0, 1e-4);
  const gateBase = new Sm(gate.gain, ctx, 0, 1e-4);
  const lfoDepth = new Sm(lfoG.gain, ctx, 0.5, 1e-4);
  let level = 0;
  return {
    update(f) {
      level = f.tram.vigilance;
      buzzA.set(level ? (level === 2 ? 0.07 : 0.05) : 0, 0.01);
      gateBase.set(level === 2 ? 1 : 0.5, 0.02);
      lfoDepth.set(level === 2 ? 0.0 : 0.5, 0.02);
    },
    onEvent(e: SimEvent, d) {
      if (e.type === 'overspeed') kit.shot(bufs.alertBeep(), out, d.now, 0.22);
      else if (e.type === 'signalPassedAtDanger') {
        kit.shot(bufs.alertBeep(), out, d.now, 0.3);
        kit.shot(bufs.alertBeep(), out, d.now + 0.6, 0.3);
      }
    },
  };
}

export function createCabFx(rig: Rig, bufs: Buffers): AudioModule {
  const { kit, buses } = rig;
  const out = buses.tramOut('cabFx', { cab: 0.9, ext: 0, path: 'direct' });
  const pan = kit.stereoPan(-0.25);
  pan.connect(out);
  const hash = (s: string) => {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return Math.abs(h);
  };
  return {
    update() {},
    onEvent(e: SimEvent, d) {
      if (e.type === 'indicatorTick') kit.shot(e.on ? bufs.clickOn() : bufs.clickOff(), pan, d.now, 0.3);
      else if (e.type === 'switchClick') kit.shot(bufs.switchClick(hash(e.control) % 5), pan, d.now, 0.3);
    },
  };
}

export function createImpacts(rig: Rig, bufs: Buffers): AudioModule {
  const { kit, buses } = rig;
  const out = buses.tramOut('impacts', { cab: 0.9, ext: 1.0, path: 'body', extPos: 'front' });
  return {
    update() {},
    onEvent(e: SimEvent, d) {
      if (e.type === 'collision') {
        const k = clamp(Math.abs(e.speed) / 8, 0.15, 1.2);
        const soft = e.with === 'pedestrian';
        kit.shot(bufs.crash(), out, d.now, (soft ? 0.35 : 0.8) * k, soft ? 0.7 : e.with === 'tram' ? 0.8 : e.with === 'buffer' ? 0.9 : 1);
      }
    },
  };
}

/** Passenger information: synthesised chime, then speechSynthesis (French voice if available). */
export function createAnnounce(rig: Rig, bufs: Buffers, enableSpeech: boolean, getVolume: () => number, samples: Samples): AudioModule {
  const { kit, buses } = rig;
  const out = buses.tramOut('announce', { cab: 0.5, ext: 0.12, path: 'body', extPos: 'mid' });
  const bp = kit.filt('bandpass', 1500, 0.35);
  bp.connect(out);
  const synth = typeof speechSynthesis !== 'undefined' && enableSpeech ? speechSynthesis : null;
  let pending = 0;
  let lastDoorMsg = -99;
  const speak = (text: string, lang: 'fr' | 'nl' | 'en', delayMs: number) => {
    if (!synth || pending >= 3) return;
    pending++;
    setTimeout(() => {
      try {
        const u = new SpeechSynthesisUtterance(text);
        const v = pickVoice(synth.getVoices(), lang);
        if (v) u.voice = v;
        u.lang = v?.lang ?? SPEECH_LANG[lang];
        u.rate = 0.95;
        u.volume = clamp(getVolume() * (rig.d.cab > 0.5 ? 0.8 : 0.3), 0, 1);
        u.onend = u.onerror = () => void pending--;
        synth.speak(u);
      } catch {
        pending--;
      }
    }, delayMs);
  };
  return {
    update() {},
    onEvent(e: SimEvent, d) {
      if (e.type === 'doorChime' && e.kind === 'closeWarning') {
        // real trams voice "Attention, fermeture des portes" with the warning beeps
        const rec = samples.get('svc-doors-closing');
        if (rec && d.now - lastDoorMsg > 6) {
          lastDoorMsg = d.now;
          kit.shot(rec, bp, d.now + 0.2, 0.6);
        }
        return;
      }
      if (e.type !== 'announcement') return;
      const recChime = samples.get('pa-chime');
      kit.shot(recChime ?? bufs.paChime(), bp, d.now, recChime ? 0.5 : 0.45);
      const voiceAt = d.now + (recChime ? 1.6 : 1.5);
      const id = samples.announcementId(e.text);
      if (id) {
        const play = (b: AudioBuffer) => void kit.shot(b, bp, Math.max(voiceAt, kit.ctx.currentTime), 0.6);
        const have = samples.get(id);
        if (have) return play(have);
        // not decoded yet: fetch now, the chime is still ringing; fall back to the browser voice on failure
        void samples.request(id).then((b) => (b ? play(b) : speak(e.text, e.lang, 0)));
        return;
      }
      speak(e.text, e.lang, 1500);
    },
  };
}

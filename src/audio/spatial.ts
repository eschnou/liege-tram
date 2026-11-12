/**
 * Positional world emitters (cars, buses, passing trams, crowds, crossing bells, sirens, church bells).
 * Emitters are cheap data; only the nearest `budget` (within each kind's audible range) get a live voice graph.
 * Voices fade in/out and are recycled; doppler is applied to oscillators / buffer playback rates.
 */
import type { Vec3 } from '../core/contracts.ts';
import type { Buffers } from './buffers.ts';
import { Sm, type Kit } from './graph.ts';
import { CarrierTracker, clamp, dopplerFactor, motorHz, selectVoices } from './mapping.ts';
import type { Derived, Rig } from './module.ts';
import type { AudioFrame, EmitterKind, EmitterParams, SpatialApi } from './types.ts';

interface KindCfg {
  ref: number;
  rolloff: number;
  maxDist: number;
  level: number;
}
const KINDS: Record<EmitterKind, KindCfg> = {
  car: { ref: 6, rolloff: 1.2, maxDist: 110, level: 1 },
  bus: { ref: 8, rolloff: 1.2, maxDist: 140, level: 1 },
  tramPassBy: { ref: 10, rolloff: 1.1, maxDist: 220, level: 1 },
  crowd: { ref: 4, rolloff: 1.3, maxDist: 45, level: 1 },
  crossingBell: { ref: 8, rolloff: 1.1, maxDist: 200, level: 1 },
  siren: { ref: 25, rolloff: 1, maxDist: 500, level: 1 },
  churchBell: { ref: 40, rolloff: 0.8, maxDist: 900, level: 1 },
};

interface VoiceImpl {
  out: AudioNode;
  srcs: AudioScheduledSourceNode[];
  taps: [AudioNode, AudioNode][];
  upd(p: EmitterParams, dop: number): void;
}

function buildVoice(kit: Kit, bufs: Buffers, kind: EmitterKind): VoiceImpl {
  const ctx = kit.ctx;
  const out = kit.gain(1);
  const srcs: AudioScheduledSourceNode[] = [];
  const taps: [AudioNode, AudioNode][] = [];
  const noise = (k: 'pink' | 'white' | 'pink2', type: BiquadFilterType, f: number, q: number) => {
    const fl = kit.filt(type, f, q);
    const g = kit.gain(0);
    const n = kit.noise(k);
    n.connect(fl);
    taps.push([n, fl]);
    fl.connect(g);
    return { f: new Sm(fl.frequency, ctx, f, 1e-3), a: new Sm(g.gain, ctx, 0, 1e-4), g };
  };
  const osc = (type: OscillatorType, f: number) => {
    const o = kit.osc(type, f);
    srcs.push(o);
    return o;
  };
  const num = (p: EmitterParams, k: string, d: number) => (Number.isFinite(p[k]) ? p[k]! : d);

  switch (kind) {
    case 'car':
    case 'bus': {
      const bus = kind === 'bus';
      const o = osc('sawtooth', 40);
      const lp = kit.filt('lowpass', bus ? 260 : 420, 0.7);
      const eg = kit.gain(0);
      o.connect(lp).connect(eg).connect(out);
      const ef = new Sm(o.frequency, ctx, 40, 1e-3), ea = new Sm(eg.gain, ctx, 0, 1e-4);
      let chug: GainNode | null = null;
      if (bus) {
        const lfo = osc('sine', 12);
        const lg = kit.gain(0.35);
        chug = kit.gain(0.65);
        lfo.connect(lg).connect(chug.gain);
        eg.disconnect();
        eg.connect(chug).connect(out);
      }
      const ty = noise('pink', 'bandpass', 900, 0.7);
      ty.g.connect(out);
      const ty2 = noise('white', 'highpass', 3200, 0.6);
      ty2.g.connect(out);
      return {
        out, srcs, taps,
        upd(p, dop) {
          const v = Math.abs(num(p, 'speed', 8)), th = clamp(num(p, 'throttle', 0.3), 0, 1), lv = num(p, 'level', 1);
          ef.set((bus ? 24 + v * 2.4 + th * 8 : 34 + v * 3.6 + th * 12) * dop, 0.1);
          ea.set((bus ? 0.2 : 0.11) * (0.5 + th) * lv, 0.1);
          const f = Math.pow(v / 14, 1.5);
          ty.f.set(700 + 22 * v, 0.1);
          ty.a.set(f * 0.12 * (bus ? 1.5 : 1) * lv, 0.1);
          ty2.a.set(f * 0.03 * lv, 0.1);
        },
      };
    }
    case 'tramPassBy': {
      const o = osc('sine', 700);
      const og = kit.gain(0);
      o.connect(og).connect(out);
      const o2 = osc('sine', 1400);
      const og2 = kit.gain(0);
      o2.connect(og2).connect(out);
      const r1 = noise('pink', 'bandpass', 900, 0.8);
      r1.g.connect(out);
      const r2 = noise('pink2', 'lowpass', 160, 0.7);
      r2.g.connect(out);
      const tracker = new CarrierTracker();
      const f0 = new Sm(o.frequency, ctx, 700, 1e-3), f1 = new Sm(o2.frequency, ctx, 1400, 1e-3);
      const a0 = new Sm(og.gain, ctx, 0, 1e-4), a1 = new Sm(og2.gain, ctx, 0, 1e-4);
      return {
        out, srcs, taps,
        upd(p, dop) {
          const v = Math.abs(num(p, 'speed', 10)), lv = num(p, 'level', 1);
          const c = tracker.update(motorHz(v / (70 / 3.6)));
          f0.set(c.carrier * dop, 0.05);
          f1.set(c.carrier * 2 * dop, 0.05);
          const run = clamp(v / 3, 0, 1) * clamp(num(p, 'throttle', 0.5) + 0.2, 0, 1);
          a0.set(run * 0.045 * lv, 0.1);
          a1.set(run * 0.015 * lv, 0.1);
          const rf = Math.pow(v / 15, 1.5);
          r1.f.set(600 + 20 * v, 0.1);
          r1.a.set(rf * 0.28 * lv, 0.1);
          r2.a.set(rf * 0.35 * lv, 0.1);
        },
      };
    }
    case 'crowd': {
      const s = kit.loop(bufs.babble(), 1, Math.random() * 3);
      srcs.push(s);
      const lp = kit.filt('lowpass', 3500, 0.5);
      const g = kit.gain(0);
      s.connect(lp).connect(g).connect(out);
      const a = new Sm(g.gain, ctx, 0, 1e-4);
      return { out, srcs, taps, upd: (p) => a.set(0.35 * num(p, 'level', 1), 0.2) };
    }
    case 'crossingBell':
    case 'siren':
    case 'churchBell': {
      const buf = kind === 'siren' ? bufs.siren() : kind === 'churchBell' ? bufs.church() : bufs.crossing();
      const s = kit.loop(buf, 1, Math.random() * buf.duration);
      srcs.push(s);
      const g = kit.gain(0);
      s.connect(g).connect(out);
      const a = new Sm(g.gain, ctx, 0, 1e-4);
      const base = kind === 'siren' ? 0.4 : kind === 'churchBell' ? 0.7 : 0.5;
      const rate = new Sm(s.playbackRate, ctx, 1, 1e-4);
      return {
        out, srcs, taps,
        upd(p, dop) {
          a.set(base * num(p, 'level', 1) * (num(p, 'active', 1) > 0.5 ? 1 : 0), 0.1);
          rate.set(dop, 0.1);
        },
      };
    }
  }
}

interface Emitter {
  id: string;
  kind: EmitterKind;
  pos: Vec3;
  vel: Vec3;
  params: EmitterParams;
  voice: Live | null;
}
interface Live {
  impl: VoiceImpl;
  fade: GainNode;
  air: BiquadFilterNode;
  panner: PannerNode;
  px: Sm; py: Sm; pz: Sm;
  airF: Sm;
  fadeG: Sm;
  nodes: number;
}

export interface SpatialSystem {
  api: SpatialApi;
  update(f: AudioFrame, d: Derived): void;
  dispose(): void;
}

export function createSpatial(rig: Rig, bufs: Buffers, maxVoices: number): SpatialSystem {
  const { kit, buses } = rig;
  const ctx = kit.ctx;
  const out = buses.worldRaw('spatial');
  const emitters = new Map<string, Emitter>();
  const active = new Set<string>();
  const graveyard: { live: Live; at: number }[] = [];
  let budget = maxVoices;
  let selTimer = 0;

  function activate(e: Emitter): void {
    const before = kit.count;
    const cfg = KINDS[e.kind];
    const impl = buildVoice(kit, bufs, e.kind);
    const fade = kit.gain(0);
    const air = kit.filt('lowpass', 12000, 0.5);
    const panner = kit.panner(cfg.ref, cfg.rolloff, cfg.maxDist * 2);
    impl.out.connect(air).connect(fade).connect(panner).connect(out);
    const live: Live = {
      impl, fade, air, panner,
      px: new Sm(panner.positionX, ctx, e.pos[0], 1e-5), py: new Sm(panner.positionY, ctx, e.pos[1], 1e-5), pz: new Sm(panner.positionZ, ctx, e.pos[2], 1e-5),
      airF: new Sm(air.frequency, ctx, 12000, 1e-3),
      fadeG: new Sm(fade.gain, ctx, 0, 1e-4),
      nodes: 0,
    };
    live.fadeG.set(cfg.level, 0.06);
    live.nodes = kit.count - before;
    e.voice = live;
    active.add(e.id);
  }
  function deactivate(e: Emitter): void {
    const l = e.voice;
    if (!l) return;
    l.fadeG.set(0, 0.04);
    graveyard.push({ live: l, at: ctx.currentTime + 0.35 });
    e.voice = null;
    active.delete(e.id);
  }
  function reap(now: number): void {
    for (let i = graveyard.length - 1; i >= 0; i--) {
      const g = graveyard[i]!;
      if (now < g.at) continue;
      for (const s of g.live.impl.srcs) try { s.stop(); } catch { /* already stopped */ }
      for (const [src, f] of g.live.impl.taps) try { src.disconnect(f); } catch { /* ok */ }
      g.live.panner.disconnect();
      g.live.impl.out.disconnect();
      kit.count -= g.live.nodes;
      graveyard.splice(i, 1);
    }
  }

  const api: SpatialApi = {
    add(id, kind, pos) {
      const old = emitters.get(id);
      if (old) deactivate(old);
      emitters.set(id, { id, kind, pos: [...pos], vel: [0, 0, 0], params: {}, voice: null });
    },
    set(id, pos, vel, params) {
      const e = emitters.get(id);
      if (!e) return;
      e.pos[0] = pos[0]; e.pos[1] = pos[1]; e.pos[2] = pos[2];
      if (vel) { e.vel[0] = vel[0]; e.vel[1] = vel[1]; e.vel[2] = vel[2]; }
      if (params) Object.assign(e.params, params);
    },
    remove(id) {
      const e = emitters.get(id);
      if (!e) return;
      deactivate(e);
      emitters.delete(id);
    },
    clear() {
      for (const e of emitters.values()) deactivate(e);
      emitters.clear();
    },
    setBudget(n) {
      budget = Math.max(0, Math.floor(n));
    },
    get activeCount() {
      return active.size;
    },
    get emitterCount() {
      return emitters.size;
    },
  };

  return {
    api,
    update(f, d) {
      reap(d.now);
      if (emitters.size === 0) return;
      const lp = f.listener.pos;
      selTimer -= d.dt;
      const dist = (e: Emitter) => Math.hypot(e.pos[0] - lp[0], e.pos[1] - lp[1], e.pos[2] - lp[2]);
      if (selTimer <= 0) {
        selTimer = 0.15;
        const cands = [...emitters.values()].map((e) => ({ id: e.id, dist: dist(e), maxDist: KINDS[e.kind].maxDist }));
        const want = new Set(selectVoices(cands, budget, active));
        for (const id of [...active]) if (!want.has(id)) deactivate(emitters.get(id)!);
        for (const id of want) if (!active.has(id)) activate(emitters.get(id)!);
      }
      const fw = f.listener.forward, v = f.tram.v;
      for (const id of active) {
        const e = emitters.get(id)!;
        const l = e.voice!;
        const dd = Math.max(0.5, dist(e));
        l.px.set(e.pos[0], 0.04); l.py.set(e.pos[1], 0.04); l.pz.set(e.pos[2], 0.04);
        const dx = (e.pos[0] - lp[0]) / dd, dy = (e.pos[1] - lp[1]) / dd, dz = (e.pos[2] - lp[2]) / dd;
        const vr = (e.vel[0] - fw[0] * v) * dx + (e.vel[1] - fw[1] * v) * dy + (e.vel[2] - fw[2] * v) * dz;
        const dop = dopplerFactor(vr);
        l.airF.set(clamp(14000 / (1 + dd / 70), 1500, 14000), 0.1);
        l.impl.upd(e.params, dop);
      }
    },
    dispose() {
      api.clear();
      reap(Infinity);
    },
  };
}

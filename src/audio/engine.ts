import type { SimEvent, Vec3 } from '../core/contracts.ts';
import { Buses } from './buses.ts';
import { createBuffers } from './buffers.ts';
import { mulberry32 } from './dsp.ts';
import { Kit } from './graph.ts';
import { clamp } from './mapping.ts';
import type { AudioModule, Derived, Rig } from './module.ts';
import { createBrakes } from './modules/brakes.ts';
import { createAlerts, createAnnounce, createBell, createCabFx, createChimes, createDoors, createHorn, createImpacts } from './modules/cabin.ts';
import { createRolling } from './modules/rolling.ts';
import { createSqueal } from './modules/squeal.ts';
import { createTraction } from './modules/traction.ts';
import { createCreaks, createHvac, createPantograph, createWind, createWipers } from './modules/vehicle.ts';
import { createSampleBeds } from './modules/beds.ts';
import { createAmbience, createRain, createThunder } from './modules/world.ts';
import { Samples } from './samples.ts';
import { createSpatial } from './spatial.ts';
import type { AudioEngine, AudioFrame, AudioOptions, GroupName } from './types.ts';

/**
 * Procedural Web Audio engine. The same graph runs on an AudioContext (live) or an OfflineAudioContext
 * (automated checks): pass `opts.context`. All parameter changes go through smoothed AudioParam automation.
 */
export function createAudio(opts: AudioOptions = {}): AudioEngine {
  const ctx: BaseAudioContext = opts.context ?? new AudioContext({ latencyHint: 'interactive' });
  const owned = !opts.context;
  const offline = 'startRendering' in ctx;
  const seed = opts.seed ?? 1;
  const kit = new Kit(ctx, seed);
  let volume = opts.masterVolume ?? 0.8;
  const buses = new Buses(kit, volume);
  const bufs = createBuffers(kit);
  const rng = mulberry32(seed * 7919);

  const d: Derived = { now: 0, dt: 0, speed: 0, powered: false, onLine: false, cab: 0, frame: null as unknown as AudioFrame };
  const rig: Rig = { kit, buses, rng, d };

  // sample layer: on by default only for a live context in a browser; offline checks opt in with `samples`
  const wantSamples = opts.samples ?? (!opts.context && typeof location !== 'undefined');
  const samples = new Samples(ctx, wantSamples === true ? {} : wantSamples);
  const spatial = createSpatial(rig, bufs, opts.maxSpatialVoices ?? 10);
  const speechOn = (opts.speech ?? true) && !offline;
  const modules: AudioModule[] = [
    createTraction(rig),
    createBrakes(rig, bufs),
    createRolling(rig, bufs),
    createSqueal(rig, bufs),
    createHvac(rig, bufs),
    createWind(rig),
    createCreaks(rig, bufs),
    createPantograph(rig, bufs),
    createWipers(rig, bufs),
    createDoors(rig, bufs, samples),
    createChimes(rig, bufs, samples),
    createBell(rig, bufs, samples),
    createHorn(rig, samples),
    createAlerts(rig, bufs),
    createCabFx(rig, bufs),
    createImpacts(rig, bufs),
    createAnnounce(rig, bufs, speechOn, () => volume, samples),
    createRain(rig, bufs),
    createThunder(rig, bufs),
    createAmbience(rig, bufs, samples),
    createSampleBeds(rig, samples),
  ];

  let cab = -1;
  const tramPos: Vec3[] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  let disposed = false;

  const engine: AudioEngine = {
    context: ctx,
    async resume() {
      if (!offline && ctx.state !== 'running') await (ctx as AudioContext).resume();
    },
    update(dt, frame) {
      if (disposed) return;
      dt = clamp(Number.isFinite(dt) ? dt : 0.016, 0.0005, 0.25);
      const s = frame.tram;
      const target = frame.listener.inCab ? 1 : 0;
      cab = cab < 0 ? target : cab + (target - cab) * (1 - Math.exp(-dt / 0.22));
      d.now = ctx.currentTime;
      d.dt = dt;
      d.speed = Math.abs(Number.isFinite(s.v) ? s.v : 0);
      d.powered = s.powerSource !== 'none';
      d.onLine = s.powerSource === 'line' && s.pantograph > 0.9;
      d.cab = cab;
      d.frame = frame;
      const m = s.modules;
      if (m && m.length) {
        tramPos[0] = m[0]!.pos;
        tramPos[1] = m[Math.floor((m.length - 1) / 2)]!.pos;
        tramPos[2] = m[m.length - 1]!.pos;
      } else tramPos[0] = tramPos[1] = tramPos[2] = frame.listener.pos;
      buses.update(cab, frame.openness ?? 0.6, tramPos, frame.listener);
      for (const mod of modules) mod.update(frame, d);
      spatial.update(frame, d);
    },
    onEvent(e: SimEvent) {
      if (disposed) return;
      d.now = ctx.currentTime;
      for (const mod of modules) mod.onEvent?.(e, d);
    },
    setMasterVolume(v) {
      volume = clamp(v, 0, 1.5);
      buses.setVolume(volume);
    },
    spatial: spatial.api,
    samples,
    dispose() {
      if (disposed) return;
      disposed = true;
      spatial.dispose();
      try {
        if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
      } catch { /* ignore */ }
      if (owned) void (ctx as AudioContext).close();
    },
    debug: {
      solo: (g: GroupName[] | null) => buses.solo(g),
      master: buses.analyser,
      nodeCount: () => kit.count,
      cab: () => Math.max(0, cab),
    },
  };
  return engine;
}

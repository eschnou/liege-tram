/**
 * Offline rendering harness: renders a scripted scenario through the real engine graph on an OfflineAudioContext,
 * then computes metrics and draws spectrograms. Browser only (needs OfflineAudioContext + canvas).
 */
import type { SimEvent } from '../../core/contracts.ts';
import { createAudio } from '../engine.ts';
import { GROUPS, type AudioFrame, type EmitterKind, type GroupName } from '../types.ts';
import { bandDb, dominantPeaks, levelCurve, metrics, peakTrack, spectrogram, type Metrics, type Spectrogram } from './analysis.ts';
import { baseFrame, DemoSim, MAX_V, placeTram, setSpeed } from './frames.ts';

export interface Scenario {
  name: string;
  duration: number;
  /** Produces the frame at time t (may mutate and return a shared frame). */
  frame: (t: number, dt: number) => AudioFrame;
  /** Events, either static list or generated per step. */
  events?: { t: number; e: SimEvent }[];
  stepEvents?: (t: number, dt: number) => SimEvent[];
  setup?: (audio: ReturnType<typeof createAudio>) => void;
  /** Called every step after update (spatial emitter motion). */
  tick?: (t: number, audio: ReturnType<typeof createAudio>) => void;
  solo?: GroupName[];
  /** Enable the sample layer (loads /assets/audio) and wait for it before rendering. */
  samples?: boolean;
  /** Extra sample ids / kinds to decode before rendering (announcements, beds). */
  preload?: (string | 'bed' | 'announcement')[];
}

export const SR = 44100;
const STEP = 1280 / SR; // 10 render quanta: update cadence ~34 Hz, exactly aligned with suspend granularity

export interface Rendered {
  sr: number;
  left: Float32Array;
  right: Float32Array;
  nodeCount: number;
  buildMs: number;
  renderMs: number;
}

export async function renderScenario(sc: Scenario, seed = 1): Promise<Rendered> {
  const len = Math.ceil(sc.duration * SR);
  const ctx = new OfflineAudioContext(2, len, SR);
  const t0 = performance.now();
  const audio = createAudio({ context: ctx, speech: false, seed, masterVolume: 0.8, samples: sc.samples ?? false });
  if (sc.samples) {
    await audio.samples.ready;
    for (const p of sc.preload ?? []) await audio.samples.preload(p === 'bed' || p === 'announcement' ? p : [p]);
  }
  const buildMs = performance.now() - t0;
  audio.debug.solo(sc.solo ?? null);
  sc.setup?.(audio);
  const evs = [...(sc.events ?? [])].sort((a, b) => a.t - b.t);
  let ei = 0;
  const tick = (t: number) => {
    const ctxT = ctx.currentTime;
    const frame = sc.frame(t, STEP);
    while (ei < evs.length && evs[ei]!.t <= ctxT + 1e-6) audio.onEvent(evs[ei++]!.e);
    for (const e of sc.stepEvents?.(t, STEP) ?? []) audio.onEvent(e);
    audio.update(STEP, frame);
    sc.tick?.(t, audio);
  };
  const steps = Math.floor(sc.duration / STEP);
  tick(0);
  for (let k = 1; k < steps; k++) {
    const t = k * STEP;
    void ctx.suspend(t).then(() => {
      tick(t);
      void ctx.resume();
    });
  }
  const r0 = performance.now();
  const buf = await ctx.startRendering();
  const renderMs = performance.now() - r0;
  const nodeCount = audio.debug.nodeCount();
  audio.dispose();
  return { sr: SR, left: buf.getChannelData(0).slice(), right: buf.getChannelData(1).slice(), nodeCount, buildMs, renderMs };
}

// ───────────── scenarios ─────────────

const frameWith = (fn: (f: AudioFrame, t: number) => void) => {
  const f = baseFrame();
  return (t: number) => {
    fn(f, t);
    return f;
  };
};

function samplesScenario(on: boolean): Scenario {
  const ann = (t: number, text: string): { t: number; e: SimEvent } => ({ t, e: { type: 'announcement', text, lang: 'fr' } });
  return {
    name: on ? 'samples' : 'samplesOff', duration: 26, samples: on,
    solo: ['announce', 'bell', 'horn', 'doors', 'chimes'],
    preload: ['announcement', 'bed'],
    frame: (() => {
      const f = baseFrame();
      return (t: number) => {
        const op = t < 15 ? 0 : t < 17.4 ? (t - 15) / 2.4 : t < 20 ? 1 : t < 23 ? 1 - (t - 20) / 3 : 0;
        const ph = t < 15 ? 'closed' : t < 17.4 ? 'opening' : t < 18.5 ? 'open' : t < 20.5 ? 'warning' : t < 23 ? 'closing' : 'closed';
        f.tram.doorsLeft = { phase: ph, open: op };
        f.tram.doorsRight = { phase: ph, open: op };
        f.listener.inCab = t < 12 || t > 24;
        return f;
      };
    })(),
    events: [
      ann(0.5, 'Prochain arrêt : Sauvenière'), ann(5.5, 'Terminus : Place Saint-Lambert. Tous les voyageurs descendent.'), ann(11, 'Texte inconnu du manifeste'),
      { t: 8.5, e: { type: 'bell', on: true } }, { t: 10.2, e: { type: 'bell', on: false } },
      { t: 13, e: { type: 'horn', on: true } }, { t: 14.4, e: { type: 'horn', on: false } },
      { t: 14.8, e: { type: 'doorChime', kind: 'release' } }, { t: 15, e: { type: 'doorMotion', side: 'left', opening: true } }, { t: 17.4, e: { type: 'doorChime', kind: 'open' } },
      { t: 20, e: { type: 'doorChime', kind: 'closeWarning' } }, { t: 20.6, e: { type: 'doorMotion', side: 'left', opening: false } }, { t: 23.3, e: { type: 'doorChime', kind: 'closed' } },
    ],
  };
}

function bedsScenario(on: boolean): Scenario {
  // [from s, time of day, greenery, openness, speed m/s, rain, doors open]
  const K: [number, number, number, number, number, number, number][] = [
    [0, 7, 0.9, 0.5, 9, 0, 0], [8, 12, 0.1, 0.5, 11, 0, 0], [16, 14, 0.05, 0.9, 3, 0, 0], [24, 14, 0.1, 0.6, 0, 0, 1],
    [32, 18.5, 0.1, 0.5, 9, 0, 0], [40, 23.5, 0.1, 0.5, 9, 0, 0], [48, 12, 0.1, 0.5, 9, 0.3, 0], [56, 12, 0.1, 0.5, 9, 0.9, 0],
  ];
  return {
    name: on ? 'beds' : 'bedsOff', duration: 64, samples: on, solo: ['ambience', 'rain'], preload: ['bed'],
    frame: (() => {
      const f = baseFrame();
      return (t: number) => {
        const k = K.filter((r) => r[0] <= t).pop()!;
        f.env.timeOfDay = k[1]; f.greenery = k[2]; f.openness = k[3]; setSpeed(f.tram, k[4], 0.1);
        f.env.rain = k[5]; f.env.wetness = k[5]; f.tram.doorsLeft = { phase: k[6] ? 'open' : 'closed', open: k[6] };
        return f;
      };
    })(),
  };
}

export const SCENARIOS: Record<string, () => Scenario> = {
  /** Standstill, powered: pantograph raise at 0.5 s then aux/HVAC hum. */
  idle: () => ({
    name: 'idle', duration: 10,
    events: [{ t: 0.5, e: { type: 'pantograph', up: true } }],
    frame: frameWith((f, t) => {
      f.tram.pantograph = Math.min(1, Math.max(0, (t - 0.5) / 3));
      f.tram.lineVoltage = f.tram.pantograph >= 1 ? 600 : 0;
      f.tram.powerSource = f.tram.lineVoltage > 0 ? 'line' : 'none'; // scenario: the auxiliaries start with the line contact
    }),
  }),
  /** Acceleration 0 -> 70 km/h at full load: whine pitch must sweep up (stepped carrier). */
  accel: () => ({
    name: 'accel', duration: 16, solo: ['traction'],
    frame: frameWith((f, t) => setSpeed(f.tram, Math.min(MAX_V, t * 1.2), t < 16 ? 0.9 : 0)),
  }),
  /** Regenerative braking 70 -> 0 km/h. */
  regen: () => ({
    name: 'regen', duration: 16, solo: ['traction'],
    frame: frameWith((f, t) => setSpeed(f.tram, Math.max(0, MAX_V - t * 1.25), -0.7)),
  }),
  /** Steady cruise 14 m/s, light traction, in the cab (cruise) or 18 m beside the track (cruiseOut). Joints every 1 s. */
  cruise: () => cruiseScenario(true),
  cruiseOut: () => cruiseScenario(false),
  /** Constant 14 m/s on grass / paved / ballast / concrete, 4 s each. */
  surfaces: () => ({
    name: 'surfaces', duration: 16, solo: ['rolling'],
    frame: frameWith((f, t) => {
      setSpeed(f.tram, 14, 0);
      f.surface = (['grass', 'paved', 'ballast', 'concrete'] as const)[Math.min(3, Math.floor(t / 4))]!;
    }),
  }),
  /** Joint double-thumps for each of 4 bogies at 12 m/s on paved track, every 0.7 s. */
  joints: () => ({
    name: 'joints', duration: 6, solo: ['joints'],
    frame: frameWith((f) => setSpeed(f.tram, 12, 0)),
    events: Array.from({ length: 4 * 7 }, (_, i) => ({ t: 0.3 + Math.floor(i / 4) * 0.7 + (i % 4) * 0.12, e: { type: 'railJoint', bogie: i % 4, speed: 12 } as SimEvent })),
  }),
  /** Flange squeal ramp. */
  squeal: () => ({
    name: 'squeal', duration: 10, solo: ['squeal'],
    frame: frameWith((f, t) => {
      setSpeed(f.tram, 7, 0.1);
      f.tram.squeal = t < 1 ? 0 : t < 6 ? Math.min(1, (t - 1) / 4) : Math.max(0, 1 - (t - 6) / 1.5);
      f.curvature = 0.045;
    }),
  }),
  /** Rain ramp 0 -> 1 in the cab, then outside at 6 s. */
  rain: () => ({
    name: 'rain', duration: 12, solo: ['rain'],
    frame: frameWith((f, t) => {
      setSpeed(f.tram, 10, 0);
      f.env.rain = Math.min(1, t / 5);
      f.env.wetness = f.env.rain;
      f.listener.inCab = t < 6;
    }),
  }),
  /** Cab <-> outside toggle with the tram cruising on a mixed bed. */
  cabToggle: () => ({
    name: 'cabToggle', duration: 8,
    frame: frameWith((f, t) => {
      setSpeed(f.tram, 14, 0.15);
      f.listener.inCab = t < 4;
      f.listener.pos = f.listener.inCab ? [0, 1.7, 0] : [5, 2, 18];
      placeTram(f, 0);
    }),
  }),
  /** Battery section: pantograph down, traction and auxiliaries on battery (no line choke, no arcing). */
  battery: () => ({
    name: 'battery', duration: 12, solo: ['traction', 'pantograph'],
    frame: frameWith((f, t) => {
      setSpeed(f.tram, Math.min(8, t * 1.2), t < 7 ? 0.6 : 0);
      f.tram.pantograph = 0;
      f.tram.lineVoltage = 0;
      f.tram.powerSource = 'battery';
    }),
  }),
  thunder: () => ({
    name: 'thunder', duration: 14, solo: ['thunder'],
    frame: frameWith((f, t) => (f.listener.inCab = t < 7)),
    events: [{ t: 0.5, e: { type: 'thunder', distance: 400, bearing: -Math.PI / 2 } }, { t: 7.5, e: { type: 'thunder', distance: 400, bearing: Math.PI / 2 } }],
  }),
  bell: () => ({
    name: 'bell', duration: 5, solo: ['bell'],
    frame: frameWith(() => {}),
    events: [{ t: 0.5, e: { type: 'bell', on: true } }, { t: 2.5, e: { type: 'bell', on: false } }],
  }),
  doors: () => ({
    name: 'doors', duration: 9, solo: ['doors', 'chimes'],
    frame: (() => {
      const f = baseFrame();
      return (t: number) => {
        const op = t < 1 ? 0 : t < 2.8 ? (t - 1) / 1.8 : t < 5 ? 1 : t < 6.8 ? 1 - (t - 5) / 1.8 : 0;
        const ph = t < 1 ? 'closed' : t < 2.8 ? 'opening' : t < 4 ? 'open' : t < 5 ? 'warning' : t < 6.8 ? 'closing' : 'closed';
        f.tram.doorsLeft = { phase: ph, open: op };
        f.tram.doorsRight = { phase: ph, open: op };
        return f;
      };
    })(),
    events: [
      { t: 0.8, e: { type: 'doorChime', kind: 'release' } }, { t: 1, e: { type: 'doorMotion', side: 'left', opening: true } }, { t: 2.8, e: { type: 'doorChime', kind: 'open' } },
      { t: 4, e: { type: 'doorChime', kind: 'closeWarning' } }, { t: 5, e: { type: 'doorMotion', side: 'left', opening: false } }, { t: 6.9, e: { type: 'doorChime', kind: 'closed' } },
    ],
  }),
  /** Recorded announcements and effects (PA chime + voice, doors, gong, horn) driven by the same events as the procedural ones. */
  samples: () => samplesScenario(true),
  /** Same events with the sample layer off: the procedural reference for level comparison. */
  samplesOff: () => samplesScenario(false),
  /** Sampled beds across the day: morning park, noon street, pedestrian zone, dusk, night, then light and heavy rain. */
  beds: () => bedsScenario(true),
  bedsOff: () => bedsScenario(false),
  /** Full scripted demo run. */
  demo: () => demoScenario(),
  /** Worst case: everything at once (loudness / clipping check). */
  stress: () => ({
    name: 'stress', duration: 8,
    frame: frameWith((f, t) => {
      setSpeed(f.tram, 18, 1);
      f.tram.squeal = 1; f.tram.slip = 1; f.tram.sanding = true; f.tram.trackBrakeApplied = true; f.tram.vigilance = 2;
      f.tram.brakeForce = 100000;
      f.env.rain = 1; f.env.wetness = 1; f.env.wind = [12, 0]; f.controls.wiper = 2;
      f.listener.inCab = t < 4;
      f.curvature = 0.05;
    }),
    events: [
      { t: 0.5, e: { type: 'bell', on: true } }, { t: 0.5, e: { type: 'horn', on: true } }, { t: 1, e: { type: 'emergencyBrake', on: true } },
      { t: 1.2, e: { type: 'collision', with: 'car', speed: 12 } }, { t: 1.3, e: { type: 'thunder', distance: 100 } }, { t: 1.5, e: { type: 'announcement', text: 'x', lang: 'fr' } },
      { t: 2, e: { type: 'trackBrake', on: true } }, { t: 2.2, e: { type: 'doorChime', kind: 'open' } }, { t: 2.4, e: { type: 'pantograph', up: true } },
      ...Array.from({ length: 30 }, (_, i) => ({ t: 0.5 + i * 0.2, e: { type: 'railJoint', bogie: i % 4, speed: 18 } as SimEvent })),
    ],
  }),
  /** Spatial emitters: a car passing, a siren approaching, a crossing bell, church bell and crowd. */
  spatial: () => ({
    name: 'spatial', duration: 12, solo: ['spatial'],
    frame: frameWith((f) => {
      setSpeed(f.tram, 0, 0);
      f.listener.inCab = false;
      f.listener.pos = [0, 1.7, 0];
    }),
    setup: (a) => {
      a.spatial.add('car1', 'car', [-60, 0, -6]);
      a.spatial.add('bus1', 'bus', [80, 0, 8]);
      a.spatial.add('tram2', 'tramPassBy', [-200, 0, -10]);
      a.spatial.add('xing', 'crossingBell', [40, 0, 30]);
      a.spatial.add('crowd', 'crowd', [10, 0, 5]);
      a.spatial.add('siren', 'siren', [-300, 0, 100]);
      a.spatial.add('church', 'churchBell', [200, 20, -200]);
      for (let i = 0; i < 20; i++) a.spatial.add('far' + i, 'car', [400 + i * 10, 0, 0]);
    },
    tick: (t, a) => {
      a.spatial.set('car1', [-60 + 14 * t, 0, -6], [14, 0, 0], { speed: 14, throttle: 0.3 });
      a.spatial.set('bus1', [80 - 9 * t, 0, 8], [-9, 0, 0], { speed: 9, throttle: 0.5 });
      a.spatial.set('tram2', [-200 + 15 * t, 0, -10], [15, 0, 0], { speed: 15, throttle: 0.4 });
      a.spatial.set('siren', [-300 + 28 * t, 0, 100], [28, 0, 0]);
    },
  }),
};

/** Collect events produced by the demo sim; wraps the shared sim so events flow into the render loop. */
export function demoScenario(opts: { rain?: number; inCab?: boolean; timeOfDay?: number; duration?: number } = {}): Scenario {
  const sim = new DemoSim();
  sim.rain = opts.rain ?? 0;
  sim.inCab = opts.inCab ?? true;
  sim.timeOfDay = opts.timeOfDay ?? 12;
  let pending: SimEvent[] = [];
  return {
    name: 'demo', duration: opts.duration ?? 58,
    frame: (_t, dt) => {
      const r = sim.step(dt);
      pending = r.events;
      return r.frame;
    },
    stepEvents: () => {
      const e = pending;
      pending = [];
      return e;
    },
  };
}

// ───────────── drawing ─────────────

const palette = (v: number): [number, number, number] => {
  // inferno-like
  const t = Math.min(1, Math.max(0, v));
  const stops: [number, number, number, number][] = [[0, 0, 0, 4], [0.25, 87, 16, 110], [0.5, 188, 55, 84], [0.75, 249, 142, 9], [1, 252, 255, 164]];
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i]![0]) {
      const a = stops[i - 1]!, b = stops[i]!;
      const u = (t - a[0]) / (b[0] - a[0]);
      return [a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u, a[3] + (b[3] - a[3]) * u];
    }
  }
  return [252, 255, 164];
};

export function drawSpectrogram(parent: HTMLElement, sg: Spectrogram, title: string, opts: { fmax?: number; w?: number; h?: number; dbMax?: number; dbRange?: number; level?: number[] } = {}): HTMLCanvasElement {
  const fmax = opts.fmax ?? 8000, W = opts.w ?? 900, H = opts.h ?? 240;
  const padL = 46, padB = 20, padT = 16;
  const c = document.createElement('canvas');
  c.width = W + padL + 10;
  c.height = H + padB + padT;
  c.style.display = 'block';
  const g = c.getContext('2d')!;
  g.fillStyle = '#111';
  g.fillRect(0, 0, c.width, c.height);
  const kmax = Math.min(sg.size / 2 - 1, Math.floor(fmax / sg.binHz));
  const img = g.createImageData(W, H);
  const dbMax = opts.dbMax ?? -20, dbRange = opts.dbRange ?? 80;
  for (let x = 0; x < W; x++) {
    const fr = sg.frames[Math.min(sg.frames.length - 1, Math.floor((x / W) * sg.frames.length))]!;
    for (let y = 0; y < H; y++) {
      // log-ish frequency axis (sqrt) for readability of both low and high bands
      const u = 1 - y / H;
      const k = Math.min(kmax, Math.floor(u * u * kmax));
      const [r, gg, b] = palette((fr[k]! - (dbMax - dbRange)) / dbRange);
      const o = (y * W + x) * 4;
      img.data[o] = r; img.data[o + 1] = gg; img.data[o + 2] = b; img.data[o + 3] = 255;
    }
  }
  g.putImageData(img, padL, padT);
  g.fillStyle = '#ddd';
  g.font = '11px monospace';
  g.fillText(title, padL, 11);
  for (const f of [100, 250, 500, 1000, 2000, 4000, 8000]) {
    if (f > fmax) continue;
    const u = Math.sqrt(f / fmax);
    const y = padT + H * (1 - u);
    g.fillRect(padL - 4, y, 4, 1);
    g.fillText(f >= 1000 ? f / 1000 + 'k' : String(f), 2, y + 4);
  }
  const dur = sg.frames.length * sg.hopSec;
  for (let s = 0; s <= dur; s += dur > 30 ? 5 : 1) g.fillText(s + 's', padL + (s / dur) * W - 6, padT + H + 14);
  if (opts.level) {
    g.strokeStyle = 'rgba(80,255,120,.9)';
    g.beginPath();
    opts.level.forEach((db, i) => {
      const x = padL + (i / (opts.level!.length - 1)) * W;
      const y = padT + H * (1 - Math.min(1, Math.max(0, (db + 70) / 70)));
      i ? g.lineTo(x, y) : g.moveTo(x, y);
    });
    g.stroke();
  }
  parent.appendChild(c);
  return c;
}

export interface Report {
  name: string;
  duration: number;
  master: Metrics;
  nodeCount: number;
  buildMs: number;
  renderMs: number;
  realtimeFactor: number;
}

const round = (x: number, n = 1) => Math.round(x * 10 ** n) / 10 ** n;
const brief = (m: Metrics) => ({
  rmsDb: round(m.rmsDb), peakDb: round(m.peakDb), centroid: Math.round(m.centroid), peaks: m.peaks.slice(0, 4).map((p) => `${Math.round(p.hz)}Hz/${round(p.db, 0)}dB`),
  nan: m.nan, clicks: m.clicks, clipped: m.clipped, silent: m.silent,
});

function out(): HTMLElement {
  let el = document.getElementById('test-out');
  if (!el) {
    el = document.createElement('div');
    el.id = 'test-out';
    el.style.cssText = 'background:#111;padding:4px';
    document.body.prepend(el);
    for (const n of ['main', 'header']) document.querySelector<HTMLElement>(n)?.style.setProperty('display', 'none');
  }
  return el;
}

/** Render one scenario; draw a spectrogram; return a compact report. */
export async function runScenario(sc: Scenario, opts: { draw?: boolean; fmax?: number; tracks?: [number, number][] } = {}): Promise<Record<string, unknown>> {
  const r = await renderScenario(sc);
  const mono = new Float32Array(r.left.length);
  for (let i = 0; i < mono.length; i++) mono[i] = 0.5 * (r.left[i]! + r.right[i]!);
  const m = metrics(mono, r.sr);
  const sg = spectrogram(mono, r.sr, 2048, 512);
  if (opts.draw !== false) drawSpectrogram(out(), sg, `${sc.name}${sc.solo ? ' [' + sc.solo.join(',') + ']' : ''}  rms ${round(m.rmsDb)} dB  peak ${round(m.peakDb)} dB`, { fmax: opts.fmax ?? 8000, level: levelCurve(mono, r.sr, 0.1) });
  const res: Record<string, unknown> = { name: sc.name, ...brief(m), nodes: r.nodeCount, buildMs: Math.round(r.buildMs), renderMs: Math.round(r.renderMs), x: round(sc.duration / (r.renderMs / 1000), 0) };
  if (opts.tracks) res.tracks = opts.tracks.map(([a, b]) => {
    const tr = peakTrack(sg, a, b).filter((_, i) => i % Math.max(1, Math.floor(sg.frames.length / 12)) === 0);
    return tr.map((p) => `${round(p.t, 1)}s:${Math.round(p.hz)}`).join(' ');
  });
  return res;
}

/** Render every sound group of a scenario in isolation and report levels. */
export async function perGroup(mk: () => Scenario, groups: readonly GroupName[] = GROUPS): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  const full = await renderScenario(mk());
  {
    const m = metrics(full.left, full.sr);
    rows.push({ group: 'MASTER', ...brief(m) });
  }
  for (const g of groups) {
    const sc = mk();
    sc.solo = [g];
    const r = await renderScenario(sc);
    const m = metrics(r.left, r.sr);
    rows.push({ group: g, rmsDb: round(m.rmsDb), peakDb: round(m.peakDb), centroid: Math.round(m.centroid), peaks: m.peaks.slice(0, 3).map((p) => `${Math.round(p.hz)}`).join(','), nan: m.nan, clicks: m.clicks });
  }
  return rows;
}

export const emitterKinds: EmitterKind[] = ['car', 'bus', 'tramPassBy', 'crowd', 'crossingBell', 'siren', 'churchBell'];
export { bandDb, dominantPeaks, levelCurve, metrics, peakTrack, spectrogram };

function cruiseScenario(inCab: boolean): Scenario {
  return {
    name: inCab ? 'cruise' : 'cruiseOut', duration: 10,
    frame: frameWith((f) => {
      setSpeed(f.tram, 14, 0.2);
      f.listener.inCab = inCab;
      placeTram(f, 0);
      f.listener.pos = inCab ? [0, 1.7, 3] : [6, 1.7, 18];
    }),
    events: Array.from({ length: 36 }, (_, i) => ({ t: 0.3 + Math.floor(i / 4) * 1.0 + (i % 4) * 0.12, e: { type: 'railJoint', bogie: i % 4, speed: 14 } as SimEvent })),
  };
}

import type { SimEvent, TrackSurface } from '../src/core/contracts.ts';
import { createAudio } from '../src/audio/index.ts';
import type { AudioEngine, AudioFrame, EmitterKind } from '../src/audio/index.ts';
import { baseFrame, DemoSim, MAX_V, placeTram, setSpeed } from '../src/audio/testing/frames.ts';
import { demoScenario, perGroup, runScenario, SCENARIOS, renderScenario } from '../src/audio/testing/offline.ts';
import { dominantPeaks, metrics, spectrogram } from '../src/audio/testing/analysis.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
let audio: AudioEngine | null = null;
let demo: DemoSim | null = null;
const manual = baseFrame();
const S = {
  speed: 0, load: 0, squeal: 0, slip: 0, rain: 0, wetness: 0, wind: 2, tod: 12, curvature: 0, sway: 0,
  surface: 'paved' as TrackSurface, autoJoints: false, sanding: false, trackBrake: false, vigilance: 0 as 0 | 1 | 2,
  pantograph: 1, wiper: 0 as 0 | 1 | 2, openness: 0.6,
};

// ───────── panel ─────────
const panel = $('panel');
function section(title: string): HTMLElement {
  const s = document.createElement('section');
  s.innerHTML = `<h2>${title}</h2>`;
  panel.appendChild(s);
  return s;
}
function slider(parent: HTMLElement, label: string, key: keyof typeof S, min: number, max: number, step: number) {
  const l = document.createElement('label');
  const v = document.createElement('span');
  const i = document.createElement('input');
  i.type = 'range'; i.min = String(min); i.max = String(max); i.step = String(step); i.value = String(S[key]);
  v.textContent = String(S[key]);
  i.oninput = () => { (S[key] as number) = Number(i.value); v.textContent = i.value; };
  l.append(label, i, v);
  parent.appendChild(l);
}
function check(parent: HTMLElement, label: string, key: keyof typeof S) {
  const l = document.createElement('label');
  l.className = 'chk';
  const i = document.createElement('input');
  i.type = 'checkbox';
  i.onchange = () => { (S[key] as boolean) = i.checked; };
  l.append(i, label);
  parent.appendChild(l);
}
function buttons(parent: HTMLElement, items: [string, () => void][]) {
  const d = document.createElement('div');
  d.className = 'btns';
  for (const [n, fn] of items) {
    const b = document.createElement('button');
    b.textContent = n;
    b.onclick = () => { void ensure().then(fn); };
    d.appendChild(b);
  }
  parent.appendChild(d);
}
const ev = (e: SimEvent) => () => audio?.onEvent(e);

const sTram = section('Tram state');
slider(sTram, 'speed m/s', 'speed', 0, 20, 0.1);
slider(sTram, 'motor load', 'load', -1, 1, 0.01);
slider(sTram, 'squeal', 'squeal', 0, 1, 0.01);
slider(sTram, 'slip', 'slip', 0, 1, 0.01);
slider(sTram, 'curvature', 'curvature', -0.06, 0.06, 0.001);
slider(sTram, 'sway', 'sway', -0.05, 0.05, 0.001);
const sel = document.createElement('select');
for (const k of ['grass', 'paved', 'asphalt', 'ballast', 'concrete']) sel.add(new Option(k, k, false, k === 'paved'));
sel.onchange = () => (S.surface = sel.value as TrackSurface);
sTram.append('surface ', sel);
check(sTram, 'auto rail joints (15 m)', 'autoJoints');
check(sTram, 'sanding', 'sanding');
check(sTram, 'track brake applied', 'trackBrake');
slider(sTram, 'vigilance 0/1/2', 'vigilance', 0, 2, 1);
slider(sTram, 'pantograph', 'pantograph', 0, 1, 1);
slider(sTram, 'wiper 0/1/2', 'wiper', 0, 2, 1);

const sEnv = section('Environment');
slider(sEnv, 'rain', 'rain', 0, 1, 0.01);
slider(sEnv, 'wetness', 'wetness', 0, 1, 0.01);
slider(sEnv, 'wind m/s', 'wind', 0, 20, 0.1);
slider(sEnv, 'time of day', 'tod', 0, 24, 0.1);
slider(sEnv, 'openness', 'openness', 0, 1, 0.01);

const sEv = section('Events');
const E: [string, SimEvent][] = [
  ['bell on', { type: 'bell', on: true }], ['bell off', { type: 'bell', on: false }],
  ['horn on', { type: 'horn', on: true }], ['horn off', { type: 'horn', on: false }],
  ['chime release', { type: 'doorChime', kind: 'release' }], ['chime open', { type: 'doorChime', kind: 'open' }],
  ['chime warning', { type: 'doorChime', kind: 'closeWarning' }], ['chime closed', { type: 'doorChime', kind: 'closed' }],
  ['door L open', { type: 'doorMotion', side: 'left', opening: true }], ['door R close', { type: 'doorMotion', side: 'right', opening: false }],
  ['panto up', { type: 'pantograph', up: true }], ['panto down', { type: 'pantograph', up: false }],
  ['joint b0', { type: 'railJoint', bogie: 0, speed: 12 }], ['joint b3', { type: 'railJoint', bogie: 3, speed: 12 }],
  ['points', { type: 'pointsClatter', bogie: 0, speed: 8 }],
  ['emergency on', { type: 'emergencyBrake', on: true }], ['emergency off', { type: 'emergencyBrake', on: false }],
  ['track brake on', { type: 'trackBrake', on: true }], ['track brake off', { type: 'trackBrake', on: false }],
  ['sand on', { type: 'sanding', on: true }], ['sand off', { type: 'sanding', on: false }],
  ['wiper out', { type: 'wiper', stroke: 'out' }], ['wiper back', { type: 'wiper', stroke: 'back' }],
  ['indicator tick', { type: 'indicatorTick', on: true }], ['switch click', { type: 'switchClick', control: 'lights' }],
  ['overspeed', { type: 'overspeed', limit: 10, speed: 12 }],
  ['SPAD', { type: 'signalPassedAtDanger', signalId: 's1' }],
  ['collision car', { type: 'collision', with: 'car', speed: 6 }], ['collision ped', { type: 'collision', with: 'pedestrian', speed: 3 }],
  ['thunder 300 m', { type: 'thunder', distance: 300 }], ['thunder 3 km', { type: 'thunder', distance: 3000 }],
  ['announce fr', { type: 'announcement', text: 'Prochain arrêt : Place Saint-Lambert', lang: 'fr' }],
  ['announce Sauvenière', { type: 'announcement', text: 'Prochain arrêt : Sauvenière', lang: 'fr' }],
  ['announce terminus', { type: 'announcement', text: 'Terminus : Place Saint-Lambert. Tous les voyageurs descendent.', lang: 'fr' }],
  ['announce welcome', { type: 'announcement', text: 'Bienvenue à bord. Ligne T1, direction Coronmeuse.', lang: 'fr' }],
  ['announce unknown (speechSynthesis)', { type: 'announcement', text: 'Prochain arrêt : Lieu inconnu', lang: 'fr' }],
  ['emergency (gong pattern)', { type: 'emergencyBrake', on: true }],
];
buttons(sEv, E.map(([n, e]) => [n, ev(e)] as [string, () => void]));

const sSp = section('Spatial emitters');
const kinds: EmitterKind[] = ['car', 'bus', 'tramPassBy', 'crowd', 'crossingBell', 'siren', 'churchBell'];
buttons(sSp, kinds.map((k) => [`pass ${k}`, () => {
  const id = `${k}-${Math.random().toString(36).slice(2, 6)}`;
  audio!.spatial.add(id, k, [-120, 0, -8]);
  const t0 = performance.now();
  const sp = k === 'siren' ? 25 : k === 'crowd' || k === 'churchBell' || k === 'crossingBell' ? 0 : 14;
  const iv = setInterval(() => {
    const t = (performance.now() - t0) / 1000;
    audio!.spatial.set(id, [sp ? -120 + sp * t : -20, 0, -8], [sp, 0, 0], { speed: sp, throttle: 0.3 });
    if (t > (sp ? 18 : 8)) { clearInterval(iv); audio!.spatial.remove(id); }
  }, 50);
}] as [string, () => void]));
const spInfo = document.createElement('div');
sSp.appendChild(spInfo);

const sOut = section('Offline checks (OfflineAudioContext)');
buttons(sOut, [
  ...Object.keys(SCENARIOS).map((n) => [n, () => void window.audioTest.render(n).then((r) => (log.textContent = JSON.stringify(r, null, 1)))] as [string, () => void]),
  ['per-group (demo)', () => void window.audioTest.perGroup('demo').then((r) => (log.textContent = JSON.stringify(r, null, 1)))],
]);
const log = document.createElement('pre');
sOut.appendChild(log);

// ───────── audio lifecycle ─────────
async function ensure(): Promise<void> {
  if (!audio) {
    audio = createAudio({ masterVolume: Number(($('master') as HTMLInputElement).value) });
    (window as unknown as { audio: AudioEngine }).audio = audio;
  }
  await audio.resume();
  void audio.samples.ready.then(() => ($('status').textContent = `audio running, samples: ${audio!.samples.enabled ? audio!.samples.loaded().length + ' decoded' : 'off'}`));
  $('status').textContent = 'audio running';
}
$('start').onclick = () => void ensure();
($('master') as HTMLInputElement).oninput = (e) => audio?.setMasterVolume(Number((e.target as HTMLInputElement).value));
const startDemo = (rain: number) => () => void ensure().then(() => {
  demo = new DemoSim();
  demo.rain = rain;
  demo.inCab = ($('incab') as HTMLInputElement).checked;
  $('status').textContent = 'demo running';
});
$('demo').onclick = startDemo(0);
$('demoRain').onclick = startDemo(0.6);

// ───────── frame loop ─────────
let last = performance.now();
let nextJoint = 15;
let dist = 0;
const meter = $('meter').firstElementChild as HTMLElement;
const mbuf = new Float32Array(2048);
function loop(now: number) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (!audio) return;
  const inCab = ($('incab') as HTMLInputElement).checked;
  let frame: AudioFrame;
  if (demo) {
    demo.inCab = inCab;
    const r = demo.step(dt);
    frame = r.frame;
    for (const e of r.events) audio.onEvent(e);
    $('status').textContent = `demo t=${demo.t.toFixed(1)}s v=${demo.frame.tram.v.toFixed(1)} m/s`;
    if (demo.t > 58) { demo = null; $('status').textContent = 'demo finished'; }
  } else {
    frame = manual;
    const t = manual.tram;
    setSpeed(t, S.speed, S.load);
    t.squeal = S.squeal; t.slip = S.slip; t.sway = S.sway; t.sanding = S.sanding; t.trackBrakeApplied = S.trackBrake;
    t.vigilance = S.vigilance; t.pantograph = S.pantograph; t.lineVoltage = S.pantograph ? 600 : 0;
    t.brakeForce = S.load < 0 ? -S.load * 40000 : 0;
    manual.controls.wiper = S.wiper;
    manual.env.rain = S.rain; manual.env.wetness = S.wetness; manual.env.wind = [S.wind, 0]; manual.env.timeOfDay = S.tod;
    manual.surface = S.surface; manual.curvature = S.curvature; manual.openness = S.openness;
    manual.listener.inCab = inCab;
    dist += S.speed * dt;
    t.s = dist;
    placeTram(manual, dist);
    manual.listener.pos = inCab ? [0, 1.7, -dist + 3] : [5, 2, -dist + 20];
    if (S.autoJoints && S.speed > 0.5) {
      while (dist > nextJoint) {
        nextJoint += 15;
        for (let b = 0; b < 4; b++) setTimeout(() => audio?.onEvent({ type: 'railJoint', bogie: b, speed: S.speed }), (t.bogies[b]! / Math.max(S.speed, 1)) * 1000);
      }
    }
  }
  audio.update(dt, frame);
  const an = audio.debug.master;
  an.getFloatTimeDomainData(mbuf);
  let pk = 0;
  for (let i = 0; i < mbuf.length; i++) pk = Math.max(pk, Math.abs(mbuf[i]!));
  meter.style.width = Math.min(100, pk * 100) + '%';
  spInfo.textContent = `emitters ${audio.spatial.emitterCount} active ${audio.spatial.activeCount} | nodes ${audio.debug.nodeCount()} | cab ${audio.debug.cab().toFixed(2)}`;
}
requestAnimationFrame(loop);

// ───────── automated test hooks ─────────
const resolve = (s: string | object, o: Record<string, unknown> = {}) =>
  typeof s === 'string' ? (s === 'demo' ? demoScenario(o as Parameters<typeof demoScenario>[0]) : SCENARIOS[s]!()) : (s as ReturnType<(typeof SCENARIOS)[string]>);

window.audioTest = {
  scenarios: Object.keys(SCENARIOS),
  render: (s, o = {}) => runScenario(resolve(s, o), o as Parameters<typeof runScenario>[1]),
  perGroup: (s, o = {}) => perGroup(() => resolve(s, o), o.groups as never),
  renderRaw: async (s, o = {}) => {
    const r = await renderScenario(resolve(s, o));
    return { sr: r.sr, left: r.left, right: r.right };
  },
  analysis: { metrics, spectrogram, dominantPeaks },
};

declare global {
  interface Window {
    audioTest: {
      scenarios: string[];
      render(s: string | object, o?: Record<string, unknown>): Promise<Record<string, unknown>>;
      perGroup(s: string | object, o?: Record<string, unknown>): Promise<Record<string, unknown>[]>;
      renderRaw(s: string | object, o?: Record<string, unknown>): Promise<{ sr: number; left: Float32Array; right: Float32Array }>;
      analysis: { metrics: typeof metrics; spectrogram: typeof spectrogram; dominantPeaks: typeof dominantPeaks };
    };
  }
}

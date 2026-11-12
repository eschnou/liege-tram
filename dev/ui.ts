/**
 * Sandbox for src/input + src/ui. A fake tram (driven by the real input module) runs under the HUD,
 * over a bright or dark photo-like backdrop. `window.ui` exposes hooks to force states for screenshots.
 */
import type { EnvState, SimEvent, TramControlState, TramState, WeatherKind } from '../src/core/contracts.ts';
import { createInput } from '../src/input/index.ts';
import { createHud, createMenu } from '../src/ui/index.ts';
import type { HudView } from '../src/ui/types.ts';

const root = document.getElementById('ui-root')!;
const bg = document.getElementById('bg')!;

// ───────── backdrop ─────────
function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
}
function backdrop(night: boolean): string {
  const r = rng(night ? 7 : 3);
  const W = 1600, H = 900, hy = 470;
  let s = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg"><defs>`;
  s += night
    ? `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#05070f"/><stop offset=".7" stop-color="#14203a"/><stop offset="1" stop-color="#3a3350"/></linearGradient>
       <linearGradient id="gr" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1a1a22"/><stop offset="1" stop-color="#07080b"/></linearGradient>`
    : `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7db9f2"/><stop offset=".65" stop-color="#cfe6fb"/><stop offset="1" stop-color="#fff3dc"/></linearGradient>
       <linearGradient id="gr" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b9bcc0"/><stop offset="1" stop-color="#8c9096"/></linearGradient>`;
  s += `<filter id="b"><feGaussianBlur stdDeviation="${night ? 6 : 14}"/></filter><filter id="b2"><feGaussianBlur stdDeviation="1.4"/></filter>
        <radialGradient id="glow"><stop offset="0" stop-color="#ffd9a0" stop-opacity="${night ? 0.95 : 0.85}"/><stop offset="1" stop-color="#ffd9a0" stop-opacity="0"/></radialGradient></defs>`;
  s += `<rect width="${W}" height="${hy}" fill="url(#sky)"/>`;
  if (!night) {
    s += `<circle cx="1180" cy="190" r="190" fill="url(#glow)"/>`;
    for (let i = 0; i < 9; i++) s += `<ellipse cx="${r() * W}" cy="${60 + r() * 230}" rx="${120 + r() * 200}" ry="${22 + r() * 30}" fill="#fff" opacity="${0.55 + r() * 0.35}" filter="url(#b)"/>`;
  } else {
    for (let i = 0; i < 90; i++) s += `<circle cx="${r() * W}" cy="${r() * 300}" r="${0.5 + r() * 1.2}" fill="#fff" opacity="${0.3 + r() * 0.6}"/>`;
    s += `<circle cx="300" cy="140" r="26" fill="#f3efe0"/><circle cx="300" cy="140" r="90" fill="url(#glow)" opacity=".18"/>`;
  }
  // buildings
  const wall = night ? ['#161a26', '#1c2030', '#10131d'] : ['#d9c9b3', '#c4a98f', '#e6dccb', '#b5b9c0', '#cdb79c'];
  let x = -40;
  while (x < W + 40) {
    const w = 70 + r() * 150, ht = 90 + r() * 260;
    const col = wall[Math.floor(r() * wall.length)];
    s += `<rect x="${x}" y="${hy - ht}" width="${w}" height="${ht + 4}" fill="${col}"/>`;
    for (let wy = hy - ht + 16; wy < hy - 10; wy += 26)
      for (let wx = x + 10; wx < x + w - 14; wx += 22) {
        const lit = night ? r() < 0.4 : false;
        s += `<rect x="${wx}" y="${wy}" width="10" height="14" fill="${lit ? '#ffcf7a' : night ? '#0a0c14' : '#5f6f84'}" opacity="${lit ? 0.9 : night ? 1 : 0.55}"/>`;
      }
    x += w + 2 + r() * 8;
  }
  // ground
  s += `<rect y="${hy}" width="${W}" height="${H - hy}" fill="url(#gr)"/>`;
  // road perspective
  const vp = 800;
  s += `<polygon points="${vp - 30},${hy} ${vp + 30},${hy} 1500,${H} 100,${H}" fill="${night ? '#101116' : '#7d8086'}"/>`;
  s += `<polygon points="${vp - 4},${hy} ${vp + 4},${hy} 980,${H} 620,${H}" fill="${night ? '#18191f' : '#9a9da3'}"/>`;
  for (const k of [-1, 1]) {
    s += `<line x1="${vp + k * 1.5}" y1="${hy}" x2="${vp + k * 150}" y2="${H}" stroke="${night ? '#6a6f80' : '#e8eaee'}" stroke-width="3" opacity=".85"/>`;
  }
  // sleepers
  for (let i = 0; i < 24; i++) {
    const t = (i / 24) ** 2.2, y = hy + t * (H - hy), hw = 2 + t * 160;
    s += `<line x1="${vp - hw}" y1="${y}" x2="${vp + hw}" y2="${y}" stroke="${night ? '#000' : '#5c5f66'}" stroke-width="${1 + t * 6}" opacity=".35"/>`;
  }
  // overhead wire + poles
  s += `<path d="M0 ${hy - 150} Q ${vp} ${hy - 40} ${W} ${hy - 150}" stroke="${night ? '#000' : '#222'}" stroke-width="2" fill="none" opacity=".6"/>`;
  if (night) {
    for (let i = 0; i < 14; i++) {
      const px = 80 + i * 115 + r() * 30, py = hy - 30 - r() * 120;
      s += `<circle cx="${px}" cy="${py}" r="46" fill="url(#glow)" opacity=".7"/><circle cx="${px}" cy="${py}" r="3.2" fill="#fff3d0"/>`;
    }
    s += `<ellipse cx="${vp}" cy="${H - 30}" rx="420" ry="60" fill="#ffd9a0" opacity=".12" filter="url(#b)"/>`;
  } else {
    s += `<ellipse cx="${vp}" cy="${hy + 10}" rx="260" ry="26" fill="#fff" opacity=".7" filter="url(#b)"/>`;
  }
  return s + '</svg>';
}
let night = false;
const setBackdrop = (n: boolean) => {
  night = n;
  bg.innerHTML = backdrop(n);
};
setBackdrop(new URLSearchParams(location.search).has('night'));

// ───────── fake world ─────────
const STATIONS = [
  { name: 'Liège-Guillemins', x: 0 },
  { name: 'Place Saint-Lambert', x: 1400 },
];
const limitAt = (x: number) => (x < 350 ? 50 : x < 600 ? 30 : x < 1100 ? 50 : 30);
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

const tram: TramState = {
  trackId: 'T1', s: 0, v: 0, a: 0, jerk: 0, tractionForce: 0, brakeForce: 0, motorLoad: 0, motorSpeed: 0, slip: 0, squeal: 0,
  lineVoltage: 0, pantograph: 0, powerSource: 'battery', battery: 0.8, holdingBrake: true, indicatorLit: false, sanding: false, trackBrakeApplied: false, emergencyApplied: false, vigilance: 0,
  doorsLeft: { phase: 'closed', open: 0 }, doorsRight: { phase: 'closed', open: 0 }, doorsLocked: true,
  modules: [], bogies: [], sway: 0, passengers: 80, odometer: 0,
};
const env: EnvState = {
  timeOfDay: 14.5, dayOfYear: 120, sunDir: [0, 1, 0], moonDir: [0, 1, 0], sunElevation: 0.8, moonPhase: 0.5, weather: 'clear', daylight: 1, cloudCover: 0.1,
  rain: 0, snow: 0, fog: 0, snowCover: 0, wetness: 0, wind: [0, 0], lightning: 0, streetLights: false, windowsLit: 0, adhesion: 1,
};
const WEATHERS: WeatherKind[] = ['clear', 'partlyCloudy', 'overcast', 'drizzle', 'rain', 'storm', 'fog', 'snow'];

// ───────── input ─────────
const input = createInput(root.parentElement!, {});
let auto = !new URLSearchParams(location.search).has('manual');
const autoControls: TramControlState = { ...input.controls };

const events: SimEvent[] = [];
const hud = createHud(root, { onHelpClose: () => openHelp(false) });
hud.setBindings(input.bindings);
const menu = createMenu(root, {
  onStart: () => { openMenu(null); },
  onResume: () => openMenu(null),
  onRestart: () => { restart(); openMenu(null); },
  onChange: (s, k) => {
    if (k === 'timeOfDay') env.timeOfDay = s.timeOfDay;
    if (k === 'weather') env.weather = s.weather;
    if (k === 'assists') input.setAssists(s.assists);
    if (k === 'mode') auto = s.mode === 'ride';
    console.log('menu', k, s);
  },
  onVR: () => console.log('vr'),
});

function openMenu(screen: 'title' | 'pause' | null) {
  if (screen) { menu.show(screen); input.setEnabled(false); } else { menu.hide(); input.setEnabled(true); }
}
function openHelp(b: boolean) {
  hud.showHelp(b);
  if (b) hud.setBindings(input.bindings);
}
function restart() {
  tram.s = 0; tram.v = 0; input.reset();
  doorTimer = 0; phase = 'dwell'; phaseT = 0;
}

let photo = false;
input.onAction((a) => {
  switch (a.type) {
    case 'pause': if (hud.isHelpOpen()) openHelp(false); else openMenu(menu.visible ? null : 'pause'); break;
    case 'help': openHelp(!hud.isHelpOpen()); break;
    case 'toggleHud': hud.setVisible(!photo); photo = !photo; break;
    case 'photoMode': photo = !photo; hud.setVisible(!photo); break;
    case 'toggleRide': auto = !auto; break;
    case 'cycleWeather': env.weather = WEATHERS[(WEATHERS.indexOf(env.weather) + 1) % WEATHERS.length]; break;
    case 'timeOfDay': env.timeOfDay = (env.timeOfDay + a.dir * 0.5 + 24) % 24; setBackdrop(env.timeOfDay < 6 || env.timeOfDay > 20); break;
    case 'restart': restart(); break;
    case 'camera': hud.notify({ type: 'announcement', text: `Caméra : ${a.op === 'select' ? a.index + 1 : a.op === 'next' ? 'suivante' : 'précédente'}`, lang: 'fr' }); break;
    case 'gamepad': hud.notify({ type: 'announcement', text: a.connected ? `Manette connectée : ${a.name}` : 'Manette déconnectée', lang: 'fr' }); break;
  }
});

// ───────── fake tram dynamics ─────────
let phase: 'run' | 'dwell' = 'dwell';
let phaseT = 0;
let doorTimer = 0;
let stationIdx = 1;
let announced = false;
let frozen = false;
let overspeedT = 0;

function step(dt: number, c: TramControlState) {
  // pantograph + voltage
  tram.pantograph = clamp(tram.pantograph + (c.pantographUp ? 1 : -1) * dt * 0.5, 0, 1);
  tram.lineVoltage = tram.pantograph > 0.98 ? 742 + Math.sin(tram.odometer * 0.01) * 6 : 0;
  // toy battery: charges on the line, drains on battery
  tram.powerSource = tram.lineVoltage > 0 ? 'line' : tram.battery > 0 ? 'battery' : 'none';
  tram.battery = clamp(tram.battery + dt * (tram.powerSource === 'line' ? 0.004 : tram.powerSource === 'battery' ? -0.002 - 0.0004 * Math.max(0, tram.tractionForce) / 10_000 : 0), 0, 1);
  tram.indicatorLit = c.indicators !== 0 && Math.floor(performance.now() / 333) % 2 === 0;
  const canTract = tram.powerSource !== 'none' && c.reverser !== 0 && tram.doorsLocked && !c.emergency;
  tram.emergencyApplied = c.emergency;
  tram.trackBrakeApplied = c.trackBrake;
  tram.sanding = c.sand;
  const m = c.master;
  const vmax = 70 / 3.6;
  let F = 0, B = 0;
  if (m > 0 && canTract) F = m * 105_000 * clamp(1 - tram.v / vmax, 0, 1) * (tram.v < 3 ? 1 : 3 / tram.v + 0.35);
  if (m < 0) { B = -m * 1.3 * 70_000; }
  if (c.emergency) B = 2.8 * 70_000;
  if (c.trackBrake) B += 0.8 * 70_000;
  const drag = 0.02 * 70_000 + tram.v * 600;
  const dir = tram.v >= 0 ? 1 : -1;
  const a = (F - (Math.abs(tram.v) > 0.01 ? dir * (B + drag) : 0)) / 70_000;
  const prevA = tram.a;
  tram.v += a * dt;
  if (Math.abs(tram.v) < 0.02 && F === 0) tram.v = 0;
  if (tram.v < 0) tram.v = 0;
  tram.a = a;
  tram.jerk = (a - prevA) / Math.max(dt, 1e-3);
  tram.s += tram.v * dt;
  tram.odometer += tram.v * dt;
  tram.tractionForce = m < 0 && tram.v > 3 ? -Math.min(-m * 1.0, 1) * 60_000 : F;
  tram.brakeForce = B;
  tram.motorLoad = m > 0 && canTract ? clamp(F / 105_000, 0, 1) : m < 0 && tram.v > 2 ? -clamp(-m, 0, 1) * 0.7 : 0;
  tram.motorSpeed = tram.v / vmax;
  tram.slip = c.master > 0.9 && tram.v < 2 && env.weather === 'rain' ? 0.4 : 0;
  // doors
  const rel = c.doorRelease;
  const canOpen = Math.abs(tram.v) < 0.1;
  for (const side of ['left', 'right'] as const) {
    const d = side === 'left' ? tram.doorsLeft : tram.doorsRight;
    const released = rel === side || rel === 'both';
    if (released && canOpen) {
      if (d.open < 1) { d.phase = d.open === 0 ? 'opening' : 'opening'; d.open = Math.min(1, d.open + dt * 0.7); if (d.open >= 1) d.phase = 'open'; }
      else d.phase = 'open';
    } else if (d.open > 0) {
      d.phase = 'closing'; d.open = Math.max(0, d.open - dt * 0.7); if (d.open <= 0) d.phase = 'closed';
    } else d.phase = released ? 'released' : 'closed';
  }
  tram.doorsLocked = tram.doorsLeft.open === 0 && tram.doorsRight.open === 0;
  // events
  const lim = limitAt(tram.s) / 3.6;
  if (tram.v > lim + 0.3) {
    overspeedT += dt;
    if (overspeedT > 1.5) { overspeedT = 0; emit({ type: 'overspeed', limit: lim, speed: tram.v }); }
  } else overspeedT = 0;
  const st = STATIONS[stationIdx];
  const dist = st.x - tram.s;
  if (!announced && dist < 150 && tram.v > 2) { announced = true; emit({ type: 'stationApproach', stationId: String(stationIdx), name: st.name }); }
  if (announced && tram.v === 0 && Math.abs(dist) < 25) {
    announced = false;
    emit({ type: 'stationArrived', stationId: String(stationIdx), name: st.name, stopError: -dist });
    stationIdx = (stationIdx + 1) % STATIONS.length;
  }
}
function emit(e: SimEvent) { hud.notify(e); }

// ───────── scripted driver for the demo ─────────
function autoDrive(dt: number, c: TramControlState) {
  phaseT += dt;
  const st = STATIONS[stationIdx];
  const dir = st.x > tram.s ? 1 : -1;
  c.pantographUp = true; c.reverser = 1; c.deadman = true; c.headlights = 1; c.indicators = 0; c.master = 0;
  if (tram.s > st.x - 0.01 && dir === 1 && phase === 'run' && tram.v < 0.05) { phase = 'dwell'; phaseT = 0; }
  if (phase === 'dwell') {
    c.master = -0.6;
    c.doorRelease = phaseT > 1 && phaseT < 7 ? 'right' : 'none';
    c.doorClose = phaseT > 7 && phaseT < 8;
    if (phaseT > 9) { phase = 'run'; phaseT = 0; if (STATIONS[stationIdx].x < tram.s) { tram.s = 0; stationIdx = 1; } }
    return;
  }
  const dist = Math.abs(st.x - tram.s);
  const lim = limitAt(tram.s) / 3.6;
  const target = Math.min(lim * 0.97, Math.sqrt(2 * 1.0 * Math.max(dist - 3, 0)) + 0.5);
  const err = target - tram.v;
  c.master = clamp(err * 0.6, -1, 1);
  if (dist < 40 && tram.v < 1.2) c.master = -0.5;
  c.indicators = tram.v < 1 ? 0 : phaseT < 5 ? 1 : 0;
  c.doorRelease = 'none';
}

// ───────── view ─────────
const baseView = (): HudView => ({
  tram, controls: auto ? autoControls : input.controls, env,
  speedLimitKmh: limitAt(tram.s),
  nextStation: { name: STATIONS[stationIdx].name, distance: STATIONS[stationIdx].x - tram.s },
  lineName: 'Ligne T1', destination: STATIONS[stationIdx].name, clock: clockStr(), mode: auto ? 'ride' : 'drive', fps: undefined,
});
function clockStr() {
  const m = Math.floor(env.timeOfDay * 60) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

type Override = Partial<{
  kmh: number; limit: number; master: number; distance: number | null; stationName: string; fps: number; mode: 'drive' | 'ride';
  tram: Partial<TramState>; controls: Partial<TramControlState>; env: Partial<EnvState>; clock: string;
}>;
let ov: Override | null = null;

let last = performance.now();
let acc = 0;
function frame(now: number) {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  const ctl = input.update(dt);
  if (!frozen) {
    if (auto) {
      Object.assign(autoControls, { bell: false, horn: false, sand: false, trackBrake: false, emergency: false, wiper: env.weather === 'rain' ? 1 : 0, cabLight: false, saloonLights: true });
      autoDrive(dt, autoControls);
      if (Math.abs(ctl.master) > 0.05) { auto = false; }
    }
    step(dt, auto ? autoControls : ctl);
  }
  env.streetLights = env.timeOfDay < 6.5 || env.timeOfDay > 19.5;
  acc += dt;
  const view = baseView();
  if (ov) {
    view.tram = { ...tram, ...ov.tram, doorsLeft: { ...tram.doorsLeft, ...ov.tram?.doorsLeft }, doorsRight: { ...tram.doorsRight, ...ov.tram?.doorsRight } };
    if (ov.kmh !== undefined) view.tram.v = ov.kmh / 3.6;
    view.controls = { ...view.controls, ...ov.controls };
    if (ov.master !== undefined) view.controls.master = ov.master;
    view.env = { ...env, ...ov.env };
    if (ov.limit !== undefined) view.speedLimitKmh = ov.limit;
    if (ov.distance === null) view.nextStation = undefined;
    else if (ov.distance !== undefined) view.nextStation = { name: ov.stationName ?? 'Place Saint-Lambert', distance: ov.distance };
    if (ov.fps !== undefined) view.fps = ov.fps;
    if (ov.mode) view.mode = ov.mode;
    if (ov.clock) view.clock = ov.clock;
  }
  hud.update(view);
  requestAnimationFrame(frame);
}

// ───────── window.ui hooks ─────────
const ui = {
  hud, menu, input,
  override(o: Override | null) { ov = o; frozen = o !== null; },
  freeze(b: boolean) { frozen = b; },
  backdrop(k: 'day' | 'night') { setBackdrop(k === 'night'); env.timeOfDay = k === 'night' ? 23.2 : 14.5; },
  help(b: boolean) { openHelp(b); },
  menuScreen(s: 'title' | 'pause' | null) { openMenu(s); },
  notify(e: SimEvent) { hud.notify(e); },
  auto(b: boolean) { auto = b; },
  hideHud(b: boolean) { hud.setVisible(!b); },
  /** Named, deterministic scenes for screenshots. */
  scene(name: 'day' | 'night' | 'overspeed' | 'approach' | 'doors' | 'battery' | 'empty') {
    auto = false;
    hud.showHelp(false);
    openMenu(null);
    const base: Override = {
      kmh: 34, limit: 50, master: 0.45, distance: 620, fps: 60,
      controls: { reverser: 1, pantographUp: true, headlights: 1, indicators: 0, wiper: 0, deadman: true },
      tram: { pantograph: 1, lineVoltage: 748, tractionForce: 52_000, brakeForce: 0, motorLoad: 0.5, a: 0.55, vigilance: 0, doorsLocked: true, doorsLeft: { phase: 'closed', open: 0 }, doorsRight: { phase: 'closed', open: 0 } },
      env: { weather: 'partlyCloudy' },
    };
    switch (name) {
      case 'day': ui.backdrop('day'); ov = { ...base, clock: '14:32' }; break;
      case 'night':
        ui.backdrop('night');
        ov = { ...base, kmh: 28, limit: 30, master: -0.2, distance: 210, clock: '23:12', controls: { ...base.controls, headlights: 2, indicators: 1, wiper: 1, cabLight: false, saloonLights: true }, env: { weather: 'rain', timeOfDay: 23.2 }, tram: { ...base.tram, tractionForce: -14_000, motorLoad: -0.2, a: -0.3 } };
        break;
      case 'overspeed':
        ui.backdrop('day');
        ov = {
          ...base, kmh: 47.6, limit: 30, master: 0.15, distance: 340, clock: '08:05',
          controls: { ...base.controls, indicators: 2, headlights: 2, wiper: 2, trackBrake: true, sand: true, saloonLights: true, cabLight: true },
          tram: { ...base.tram, vigilance: 1, sanding: true, trackBrakeApplied: true, slip: 0.4, doorsLocked: false, doorsLeft: { phase: 'warning', open: 0.3 } },
          env: { weather: 'rain' },
        };
        break;
      case 'battery':
        ui.backdrop('day');
        ov = { ...base, kmh: 26, limit: 30, master: 0.3, distance: 480, clock: '14:38', controls: { ...base.controls, pantographUp: false }, tram: { ...base.tram, pantograph: 0, lineVoltage: 0, powerSource: 'battery', battery: 0.18 } };
        break;
      case 'empty':
        ui.backdrop('day');
        ov = { ...base, kmh: 0, limit: 30, master: 0.5, distance: 480, clock: '14:41', controls: { ...base.controls, pantographUp: false }, tram: { ...base.tram, pantograph: 0, lineVoltage: 0, powerSource: 'none', battery: 0, tractionForce: 0, motorLoad: 0 } };
        break;
      case 'approach':
        ui.backdrop('day');
        ov = { ...base, kmh: 18, limit: 30, master: -0.35, distance: 46, tram: { ...base.tram, tractionForce: -20_000, motorLoad: -0.3, a: -0.45 }, clock: '16:48' };
        break;
      case 'doors':
        ui.backdrop('day');
        ov = { ...base, kmh: 0, limit: 0, master: -0.6, distance: 0.7, controls: { ...base.controls, doorRelease: 'both' }, tram: { ...base.tram, tractionForce: 0, brakeForce: 30_000, motorLoad: 0, a: 0, doorsLeft: { phase: 'released', open: 0 }, doorsRight: { phase: 'open', open: 1 } } };
        break;
    }
    frozen = true;
  },
};
(window as unknown as { ui: typeof ui }).ui = ui;

const q = new URLSearchParams(location.search);
if (q.has('scene')) ui.scene(q.get('scene') as never);
if (q.has('menu')) openMenu(q.get('menu') as 'title' | 'pause');
if (q.has('help')) openHelp(true);
requestAnimationFrame(frame);

/**
 * City-life 2D viewer on the real world data.
 * URL: dev/life.html?s=1500&time=17.5&zoom=1.4&speed=1&seed=1&rain=0&day=153&warm=20&ai=1&follow=1
 *   s     arc-length (m) of the player's tram on main-out
 *   time  hour of day, zoom  pixels per metre, speed  simulated seconds per real second
 *   warm  seconds simulated (headless, fast) before the first frame so queues and platforms have formed
 * Hooks: window.life = { life, sim, stats(), teleport(s), setTime(h), incident(kind), speed(x), pause(b), zoom(z), step(sec) }
 */
import type { WorldData } from '../src/world/schema.ts';
import { Environment } from '../src/core/env/index.ts';
import { Simulation, STEP } from '../src/core/sim/index.ts';
import { createCityLife, Incident, PedState, VehicleKind, VehicleFlag, PedKind } from '../src/core/life/index.ts';
import type { CityLife } from '../src/core/life/index.ts';

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => (q.has(k) ? Number(q.get(k)) : d);
let zoom = num('zoom', 1.4);
let speed = num('speed', 1);
let paused = false;

const canvas = document.getElementById('c') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;

const world = (await (await fetch('/data/world.json')).json()) as WorldData;
const env = new Environment({ seed: 1, timeOfDay: num('time', 17.5), dayOfYear: num('day', 153), weather: num('rain', 0) > 0 ? 'rain' : 'clear' });
env.autoWeather = false;
const sim = new Simulation(world, { env, mode: 'ride', seed: num('seed', 1), ai: q.get('ai') === '0' ? false : { opposite: 2, ahead: 1, behind: 1 } });

function placeTram(s: number): void {
  sim.restart(0);
  sim.player.reset(s, true);
  sim.playerDriver.reset();
  sim.line.reset();
  sim.signals.syncTram('player');
}
placeTram(num('s', 1500));
const life: CityLife = createCityLife(world, sim, { seed: num('seed', 1) });
life.reset?.(sim);

function advance(seconds: number): void {
  const n = Math.round(seconds / STEP);
  for (let i = 0; i < n; i++) sim.fixedStep(STEP);
}
env.setTime(num('time', 17.5));
advance(num('warm', 25));

// ───────────────────────── static drawing helpers ─────────────────────────

type Pt = [number, number];
const areaColour: Record<string, string> = {
  park: '#27412c', grass: '#26382a', water: '#1e3b57', plaza: '#4a4638', parking: '#34373b', forest: '#1f3523', railway: '#3a3036', pitch: '#2f4a33',
  garden: '#2a4430', cemetery: '#2b3a2f', construction: '#4a3d2a',
};
const bounds = (ring: readonly (readonly number[])[]): [number, number, number, number] => {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const p of ring) {
    const z = p.length === 3 ? p[2] : p[1];
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  return [x0, z0, x1, z1];
};
const areaB = world.areas.map((a) => bounds(a.polygon));
const bldB = world.buildings.map((b) => bounds(b.footprint));
const roadB = world.roads.map((r) => bounds(r.points));

let W = 0, H = 0, cx = 0, cz = 0;
const tx = (x: number) => (x - cx) * zoom + W / 2;
const tz = (z: number) => (z - cz) * zoom + H / 2;
const vis = (b: [number, number, number, number]) => !(b[2] < cx - W / 2 / zoom || b[0] > cx + W / 2 / zoom || b[3] < cz - H / 2 / zoom || b[1] > cz + H / 2 / zoom);

function poly(pts: readonly (readonly number[])[], close: boolean, zIndex = false): void {
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    const x = tx(pts[i][0]);
    const z = tz(zIndex ? pts[i][2] : pts[i][1]);
    if (i === 0) ctx.moveTo(x, z);
    else ctx.lineTo(x, z);
  }
  if (close) ctx.closePath();
}

const roadStyle: Record<string, [string, number]> = {
  motorway: ['#6b5a4a', 1], trunk: ['#6b5a4a', 1], primary: ['#5f5f66', 1], secondary: ['#575a60', 1], tertiary: ['#505357', 1], residential: ['#46494d', 1],
  unclassified: ['#46494d', 1], service: ['#3b3e42', 1], living_street: ['#46494d', 1], pedestrian: ['#4d4a43', 1], cycleway: ['#2f5a4d', 0.6], footway: ['#5b5648', 0.5],
  path: ['#4b4a3d', 0.4], steps: ['#5b5648', 0.4], track: ['#3b3a30', 0.4],
};

function drawStatic(): void {
  ctx.fillStyle = '#202326';
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < world.areas.length; i++) {
    if (!vis(areaB[i])) continue;
    const a = world.areas[i];
    ctx.fillStyle = areaColour[a.kind] ?? '#2a2d30';
    poly(a.polygon, true);
    ctx.fill();
  }
  for (let i = 0; i < world.buildings.length; i++) {
    if (!vis(bldB[i])) continue;
    ctx.fillStyle = '#3d3a40';
    poly(world.buildings[i].footprint, true);
    ctx.fill();
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // roads: widest first
  for (const pass of [0, 1]) {
    for (let i = 0; i < world.roads.length; i++) {
      if (!vis(roadB[i])) continue;
      const r = world.roads[i];
      const foot = r.kind === 'footway' || r.kind === 'path' || r.kind === 'steps' || r.kind === 'cycleway' || r.kind === 'track';
      if ((pass === 0) === foot) continue;
      const st = roadStyle[r.kind] ?? ['#444', 1];
      ctx.strokeStyle = st[0];
      ctx.lineWidth = Math.max(1, (foot ? Math.min(r.width, 2.2) : r.width) * zoom * st[1]);
      poly(r.points, false, true);
      ctx.stroke();
    }
  }
  // platforms
  ctx.fillStyle = '#6f6a4a';
  for (const s of world.stations) for (const p of s.platforms) {
    poly(p.polygon, true);
    ctx.fill();
  }
  // tracks
  for (const t of world.tracks) {
    ctx.strokeStyle = '#9a9aa2';
    ctx.lineWidth = Math.max(1, 1.6 * zoom);
    poly(t.points, false, true);
    ctx.stroke();
    ctx.strokeStyle = '#2a2c30';
    ctx.lineWidth = Math.max(0.6, 0.7 * zoom);
    poly(t.points, false, true);
    ctx.stroke();
  }
  // furniture: bus stops and signals
  for (const f of world.furniture) {
    if (f.kind !== 'busStop' && f.kind !== 'trafficSignal') continue;
    const x = tx(f.pos[0]);
    const z = tz(f.pos[2]);
    if (x < -10 || z < -10 || x > W + 10 || z > H + 10) continue;
    ctx.fillStyle = f.kind === 'busStop' ? '#d9b100' : '#7a7a7a';
    ctx.fillRect(x - 1.5, z - 1.5, 3, 3);
  }
}

const lightCol = (l: string): string => (l === 'green' || l === 'walk' ? '#37d65a' : l === 'amber' || l === 'clearing' ? '#ffc400' : l === 'red' || l === 'dontWalk' ? '#ff3b30' : '#9aa0a6');

function drawCrossings(): void {
  for (const c of world.crossings) {
    const tr = sim.tracks.get(c.trackId);
    if (tr === undefined) continue;
    const p = tr.sample(c.s).pos;
    const x = tx(p[0]);
    const z = tz(p[2]);
    if (x < -20 || z < -20 || x > W + 20 || z > H + 20) continue;
    const rs = sim.signals.roadState(c.id);
    // vehicle lamp (left) and pedestrian lamp (right)
    ctx.fillStyle = lightCol(rs.vehicle);
    ctx.beginPath();
    ctx.arc(x - 5, z, Math.max(2.5, 0.9 * zoom), 0, 7);
    ctx.fill();
    ctx.fillStyle = lightCol(rs.pedestrian);
    ctx.fillRect(x + 2, z - 2.5, 5, 5);
    ctx.strokeStyle = rs.tramOccupied ? '#fff' : c.signalised ? '#7e57c2' : '#3a7';
    ctx.lineWidth = 1;
    ctx.strokeRect(x - 9, z - 6, 18, 12);
  }
  // road junction signals (generic nodes)
  const t = sim.time;
  for (const n of life.debug.net.nodes) {
    if (n.signal === null) continue;
    const x = tx(n.x);
    const z = tz(n.z);
    if (x < -20 || z < -20 || x > W + 20 || z > H + 20) continue;
    for (const e of n.in) {
      const L = n.signal.light(e.group, t);
      ctx.fillStyle = L === 0 ? '#37d65a' : L === 1 ? '#ffc400' : '#ff3b30';
      const px = tx(n.x - e.ex * 6);
      const pz = tz(n.z - e.ez * 6);
      ctx.fillRect(px - 2, pz - 2, 4, 4);
    }
  }
}

function rot(x: number, z: number, yaw: number, w: number, l: number, fill: string, stroke?: string): void {
  // yaw 0 faces -Z; in screen space (z down) heading vector = (-sin, -cos)
  ctx.save();
  ctx.translate(tx(x), tz(z));
  ctx.rotate(-yaw);
  ctx.fillStyle = fill;
  ctx.fillRect(-w * zoom * 0.5, -l * zoom * 0.5, w * zoom, l * zoom);
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.strokeRect(-w * zoom * 0.5, -l * zoom * 0.5, w * zoom, l * zoom);
  }
  ctx.restore();
}

const kindCol = (kind: number, colour: number): string => {
  switch (kind) {
    case VehicleKind.Bus: case VehicleKind.ArticulatedBus: return '#e6a800';
    case VehicleKind.Truck: return '#a06b3c';
    case VehicleKind.Van: return '#d8d8d8';
    case VehicleKind.Taxi: return '#f2e05c';
    case VehicleKind.Bicycle: return '#46d68a';
    case VehicleKind.Scooter: return '#46d6d0';
    case VehicleKind.Emergency: return '#ffffff';
    default: return `hsl(${colour % 360}, 45%, 58%)`;
  }
};
const pedCol = (state: number): string => {
  switch (state) {
    case PedState.Waiting: return '#ffe066';
    case PedState.Crossing: return '#ff9f43';
    case PedState.Running: return '#ff5d5d';
    case PedState.Boarding: return '#4dd0e1';
    case PedState.Alighting: return '#9ccc65';
    case PedState.Idle: return '#b39ddb';
    case PedState.Stumbling: return '#ff1744';
    default: return '#f1f1f1';
  }
};

function drawAgents(): void {
  const b = life.blend(sim.alpha);
  // parked
  const pk = life.parked;
  for (let i = 0; i < pk.count; i++) {
    if (pk.active[i] === 0) continue;
    const x = pk.x[i];
    const z = pk.z[i];
    if (x < cx - W / 2 / zoom - 10 || x > cx + W / 2 / zoom + 10 || z < cz - H / 2 / zoom - 10 || z > cz + H / 2 / zoom + 10) continue;
    rot(x, z, pk.yaw[i], pk.width[i], pk.length[i], '#6a6d73');
  }
  // trams
  for (const t of sim.trams) {
    if (t.hidden) continue;
    const mods = t.tram.state.modules;
    const spec = t.tram.spec;
    for (let i = 0; i < mods.length; i++) rot(mods[i].pos[0], mods[i].pos[2], mods[i].yaw, spec.width, spec.moduleLengths[i] - 0.3, t.role === 'player' ? '#ff7a1a' : '#d4572a');
  }
  const v = life.vehicles;
  for (let i = 0; i < v.count; i++) {
    const x = v.px[i] + (v.x[i] - v.px[i]) * b;
    const z = v.pz[i] + (v.z[i] - v.pz[i]) * b;
    let dy = v.yaw[i] - v.pyaw[i];
    while (dy > Math.PI) dy -= 2 * Math.PI;
    while (dy < -Math.PI) dy += 2 * Math.PI;
    const yaw = v.pyaw[i] + dy * b;
    const f = v.flags[i];
    rot(x, z, yaw, v.width[i], v.length[i], kindCol(v.kind[i], v.colour[i]), (f & VehicleFlag.Hazard) !== 0 ? '#ff8a00' : v.speed[i] < 0.3 ? '#111' : undefined);
    if ((f & VehicleFlag.Brake) !== 0) {
      ctx.fillStyle = '#ff2a2a';
      const bx = x + Math.sin(yaw) * v.length[i] * 0.5;
      const bz = z + Math.cos(yaw) * v.length[i] * 0.5;
      ctx.fillRect(tx(bx) - 1.5, tz(bz) - 1.5, 3, 3);
    }
    if ((f & VehicleFlag.Siren) !== 0) {
      ctx.fillStyle = Math.floor(performance.now() / 150) % 2 ? '#2979ff' : '#ff1744';
      ctx.fillRect(tx(x) - 3, tz(z) - 3, 6, 6);
    }
  }
  const p = life.pedestrians;
  for (let i = 0; i < p.count; i++) {
    const x = p.px[i] + (p.x[i] - p.px[i]) * b;
    const z = p.pz[i] + (p.z[i] - p.pz[i]) * b;
    const r = Math.max(1.6, 0.35 * zoom);
    ctx.fillStyle = pedCol(p.state[i]);
    ctx.beginPath();
    ctx.arc(tx(x), tz(z), r, 0, 7);
    ctx.fill();
    if (p.kind[i] === PedKind.Child) {
      ctx.strokeStyle = '#ff8ad8';
      ctx.stroke();
    }
    if ((p.flags[i] & 1) !== 0) {
      ctx.strokeStyle = '#80d8ff';
      ctx.beginPath();
      ctx.arc(tx(x), tz(z), r + 1.5, 0, 7);
      ctx.stroke();
    }
  }
  for (const inc of life.incidents) {
    if (sim.time > inc.until) continue;
    ctx.strokeStyle = '#ff1744';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(tx(inc.x), tz(inc.z), 14, 0, 7);
    ctx.stroke();
  }
}

function frame(): void {
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.floor(innerWidth * dpr) || canvas.height !== Math.floor(innerHeight * dpr)) {
    canvas.width = Math.floor(innerWidth * dpr);
    canvas.height = Math.floor(innerHeight * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  W = innerWidth;
  H = innerHeight;
  cx = life.focus.x;
  cz = life.focus.z;
  drawStatic();
  drawCrossings();
  drawAgents();
  // radius
  ctx.strokeStyle = 'rgba(255,255,255,0.25)';
  ctx.setLineDash([6, 6]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(W / 2, H / 2, life.options.radius * zoom, 0, 7);
  ctx.stroke();
  ctx.setLineDash([]);
  // HUD
  const s = life.stats;
  const st = sim.player.state;
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.fillRect(8, 8, 420, 118);
  ctx.fillStyle = '#e8e8e8';
  ctx.font = '12px ui-monospace, Menlo, monospace';
  const hh = Math.floor(env.state.timeOfDay);
  const mm = Math.floor((env.state.timeOfDay - hh) * 60);
  const lines = [
    `t=${sim.time.toFixed(0)}s  ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}  s=${st.s.toFixed(0)} v=${(st.v * 3.6).toFixed(0)}km/h  ${sim.playerDriver.reason}`,
    `vehicles ${s.vehicles.active}/${s.vehicles.target} mean ${s.vehicles.meanSpeed.toFixed(1)} m/s stopped ${s.vehicles.stopped}  parked ${s.parked}`,
    `peds ${s.pedestrians.active}/${s.pedestrians.target}  platform-wait ${s.pedestrians.waitingPlatform} crossing ${s.pedestrians.crossing} kerb ${s.pedestrians.waitingAtKerb}`,
    `collisions ${s.interaction.collisions}  near ${s.interaction.nearMisses}  tram-obstacle ${s.interaction.obstacleEvents}  evaded ${s.pedestrians.evaded}`,
    `boarded ${s.pedestrians.boarded} alighted ${s.pedestrians.alighted}  incidents ${s.incidentsStaged}  tick ${s.tickMs.toFixed(2)} ms`,
  ];
  lines.forEach((l, i) => ctx.fillText(l, 14, 26 + i * 18));
}

let last = performance.now();
let acc = 0;
function loop(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (!paused) {
    acc += dt * speed;
    const t0 = performance.now();
    while (acc >= STEP && performance.now() - t0 < 12) {
      sim.fixedStep(STEP);
      acc -= STEP;
    }
    if (acc > 1) acc = 0;
    sim.alpha = acc / STEP;
  }
  frame();
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

(window as unknown as Record<string, unknown>).life = {
  life,
  sim,
  stats: () => JSON.parse(JSON.stringify(life.stats)),
  teleport: (s: number) => {
    placeTram(s);
    life.reset?.(sim);
    advance(num('warm', 25));
  },
  setTime: (h: number) => env.setTime(h),
  incident: (k: number) => life.forceIncident(k as 1 | 2 | 3 | 4),
  Incident,
  speed: (x: number) => (speed = x),
  pause: (b: boolean) => (paused = b),
  zoom: (z: number) => (zoom = z),
  step: (sec: number) => advance(sec),
  focus: (x: number, z: number) => life.setFocus(x, z),
};

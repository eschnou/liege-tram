/**
 * Environment sandbox: time of day, weather, sky, lighting, wet ground.
 * URL: ?t=19.5&d=172&w=rain&view=street&ts=0&q=quest
 * Hooks: window.env.set({ time, day, weather }), env.view(name), env.perf(frames), env.state
 */
import {
  BoxGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DataTexture,
  Group,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  PointLight,
  RepeatWrapping,
  RGBAFormat,
  SphereGeometry,
  SRGBColorSpace,
  Vector3,
} from 'three';
import type { WeatherKind } from '../src/core/contracts.ts';
import { Environment } from '../src/core/env/index.ts';
import { EventBus } from '../src/core/events.ts';
import { createSandbox } from '../src/render/sandbox.ts';
import { createSkyEnvironment } from '../src/render/env/index.ts';

const params = new URLSearchParams(location.search);
const sb = createSandbox({ cameraPos: [0, 1.7, 14], target: [0, 4, -30], fov: 60 });
const { scene, renderer, camera, controls, quality } = sb;

const bus = new EventBus();
const environment = new Environment({
  bus,
  seed: 1,
  timeOfDay: Number(params.get('t') ?? 12),
  dayOfYear: Number(params.get('d') ?? 172),
  weather: (params.get('w') as WeatherKind) ?? 'clear',
  timeScale: Number(params.get('ts') ?? 0),
});
const sky = createSkyEnvironment(sb);
// the flash direction follows the thunder bearing (the app does the same with the real bus)
bus.on('thunder', (e) => {
  if (e.bearing !== undefined) sky.setStrikeBearing(e.bearing);
});

// ───────── procedural textures ─────────
function rand(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

function asphaltTextures(size = 512) {
  const r = rand(5);
  const h = new Float32Array(size * size);
  // Value-noise height (aggregate) at several scales.
  const grid = (n: number) => {
    const g = new Float32Array(n * n);
    for (let i = 0; i < g.length; i++) g[i] = r();
    return (x: number, y: number) => {
      const fx = (x / size) * n;
      const fy = (y / size) * n;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      const at = (i: number, j: number) => g[(((j % n) + n) % n) * n + (((i % n) + n) % n)];
      const sx = tx * tx * (3 - 2 * tx);
      const sy = ty * ty * (3 - 2 * ty);
      return (at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx) * (1 - sy) + (at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx) * sy;
    };
  };
  const g1 = grid(8);
  const g2 = grid(64);
  const g3 = grid(256);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) h[y * size + x] = g1(x, y) * 0.3 + g2(x, y) * 0.3 + g3(x, y) * 0.4;
  const albedo = new Uint8Array(size * size * 4);
  const rough = new Uint8Array(size * size * 4);
  const normal = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const speck = r();
      let v = 0.32 + (h[i] - 0.5) * 0.12 + (speck > 0.93 ? 0.12 : speck < 0.05 ? -0.08 : 0);
      v += (g1(x * 0.5, y * 0.5) - 0.5) * 0.08; // patches / repairs
      const c = Math.max(0, Math.min(255, v * 255));
      albedo.set([c, c * 0.99, c * 0.97, 255], i * 4);
      const ro = 0.82 + (h[i] - 0.5) * 0.25 - (speck > 0.93 ? 0.2 : 0);
      const rc = Math.max(0, Math.min(255, ro * 255));
      rough.set([rc, rc, rc, 255], i * 4);
      const hx = h[y * size + ((x + 1) % size)] - h[y * size + ((x - 1 + size) % size)];
      const hy = h[((y + 1) % size) * size + x] - h[((y - 1 + size) % size) * size + x];
      const k = 3.0;
      const nx = -hx * k;
      const ny = -hy * k;
      const nl = Math.hypot(nx, ny, 1);
      normal.set([((nx / nl) * 0.5 + 0.5) * 255, ((ny / nl) * 0.5 + 0.5) * 255, (1 / nl) * 0.5 * 255 + 127.5, 255], i * 4);
    }
  }
  const mk = (d: Uint8Array, srgb: boolean) => {
    const t = new DataTexture(d, size, size, RGBAFormat);
    t.wrapS = t.wrapT = RepeatWrapping;
    t.minFilter = LinearMipmapLinearFilter;
    t.magFilter = LinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  };
  return { map: mk(albedo, true), roughnessMap: mk(rough, false), normalMap: mk(normal, false) };
}

function facadeTexture(base: string, seed: number, floors: number, bays: number) {
  const W = 512;
  const H = 512;
  const r = rand(seed);
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d')!;
  const em = document.createElement('canvas');
  em.width = W;
  em.height = H;
  const e = em.getContext('2d')!;
  g.fillStyle = base;
  g.fillRect(0, 0, W, H);
  for (let i = 0; i < 4000; i++) {
    g.fillStyle = `rgba(${r() > 0.5 ? '255,255,255' : '0,0,0'},${r() * 0.05})`;
    g.fillRect(r() * W, r() * H, 2 + r() * 6, 1 + r() * 3);
  }
  e.fillStyle = '#000';
  e.fillRect(0, 0, W, H);
  const fh = H / floors;
  const bw = W / bays;
  for (let f = 0; f < floors; f++) {
    for (let b = 0; b < bays; b++) {
      const x = b * bw + bw * 0.25;
      const y = f * fh + fh * 0.22;
      const w = bw * 0.5;
      const h = fh * 0.6;
      g.fillStyle = '#d8d2c4';
      g.fillRect(x - 3, y - 3, w + 6, h + 6);
      g.fillStyle = '#1b2026';
      g.fillRect(x, y, w, h);
      g.fillStyle = 'rgba(140,160,180,0.25)';
      g.fillRect(x, y, w, h * 0.45);
      if (r() < 0.45) {
        const warm = r();
        e.fillStyle = warm < 0.7 ? `rgb(255,${190 + r() * 30},${120 + r() * 40})` : `rgb(${200 + r() * 40},${220 + r() * 20},255)`;
        e.fillRect(x, y, w, h);
        g.fillStyle = 'rgba(255,220,170,0.15)';
        g.fillRect(x, y, w, h);
      }
    }
  }
  const map = new CanvasTexture(cv);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  const emissiveMap = new CanvasTexture(em);
  emissiveMap.colorSpace = SRGBColorSpace;
  return { map, emissiveMap };
}

// ───────── scene ─────────
const asphalt = asphaltTextures();
for (const t of [asphalt.map, asphalt.roughnessMap, asphalt.normalMap]) t.repeat.set(600, 600);
const groundMat = new MeshStandardMaterial({ map: asphalt.map, roughnessMap: asphalt.roughnessMap, normalMap: asphalt.normalMap, roughness: 1, metalness: 0 });
groundMat.normalScale.set(0.6, 0.6);
sky.applyWetness(groundMat, { porosity: 1, puddles: true });
const ground = new Mesh(new PlaneGeometry(2400, 2400), groundMat);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

// Sidewalk (lighter concrete slabs), lane markings.
const walkMat = new MeshStandardMaterial({ color: 0x8d8a84, roughness: 0.8 });
sky.applyWetness(walkMat, { porosity: 0.7, puddles: true, puddleScale: 4 });
const walk = new Mesh(new BoxGeometry(5, 0.15, 400), walkMat);
walk.position.set(9.5, 0.075, -100);
walk.receiveShadow = true;
scene.add(walk);
const markMat = new MeshStandardMaterial({ color: 0xd8d8d0, roughness: 0.6 });
sky.applyWetness(markMat, { porosity: 0.3, puddles: false });
const marks = new InstancedMesh(new BoxGeometry(0.15, 0.01, 3), markMat, 40);
const m4 = new Matrix4();
for (let i = 0; i < 40; i++) marks.setMatrixAt(i, m4.makeTranslation(0, 0.005, 10 - i * 8));
marks.receiveShadow = true;
scene.add(marks);

// Buildings: a row on the east side of the street, more blocks behind and far away.
const facadeDefs = [
  ['#8e5a46', 11], // brick
  ['#b9ae9a', 12], // limestone
  ['#d3cbbb', 13], // plaster
  ['#7a4e3c', 14],
  ['#a59a88', 15],
] as const;
const facadeMats = facadeDefs.map(([c, s]) => {
  const t = facadeTexture(c, s, 6, 5);
  const m = new MeshStandardMaterial({ map: t.map, emissiveMap: t.emissiveMap, emissive: new Color(1, 1, 1), emissiveIntensity: 0, roughness: 0.85, metalness: 0 });
  sky.applyWetness(m, { porosity: 0.6, puddles: false, snow: true });
  return m;
});
const roofMat = new MeshStandardMaterial({ color: 0x3b3f45, roughness: 0.7 });
function building(x: number, z: number, w: number, d: number, h: number, mi: number) {
  const mats = [facadeMats[mi], facadeMats[mi], roofMat, roofMat, facadeMats[mi], facadeMats[mi]];
  const geo = new BoxGeometry(w, h, d);
  // Scale UVs so windows keep a realistic size (6 floors × 5 bays per texture ≈ 18 m × 20 m).
  const uv = geo.attributes.uv;
  const nrm = geo.attributes.normal;
  for (let i = 0; i < uv.count; i++) {
    const side = Math.abs(nrm.getX(i)) > 0.5 ? d : w;
    uv.setXY(i, uv.getX(i) * (side / 20), uv.getY(i) * (h / 18));
  }
  for (const m of facadeMats) {
    m.map!.wrapS = m.map!.wrapT = RepeatWrapping;
    m.emissiveMap!.wrapS = m.emissiveMap!.wrapT = RepeatWrapping;
  }
  const b = new Mesh(geo, mats);
  b.position.set(x, h / 2, z);
  b.castShadow = b.receiveShadow = true;
  scene.add(b);
}
const r = rand(3);
let z = 6;
for (let i = 0; i < 14; i++) {
  const d = 14 + r() * 10;
  building(12 + 9, z - d / 2, 18, d, 12 + Math.floor(r() * 5) * 3, i % facadeMats.length);
  z -= d + 0.2;
}
for (let i = 0; i < 40; i++) {
  const ang = r() * Math.PI * 2;
  const dist = 250 + r() * 900;
  building(Math.cos(ang) * dist, Math.sin(ang) * dist, 20 + r() * 30, 20 + r() * 30, 15 + r() * 30, i % facadeMats.length);
}
// A low block on the west side further down so there is open sky to the west.
building(-30, -120, 24, 30, 15, 2);

// Material probes.
const chrome = new Mesh(new SphereGeometry(1.2, 64, 32), new MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.04 }));
chrome.position.set(-2.5, 1.2, 2);
const rough = new Mesh(new SphereGeometry(1.2, 64, 32), new MeshStandardMaterial({ color: 0xbdbdbd, metalness: 0, roughness: 0.9 }));
rough.position.set(2.5, 1.2, 2);
for (const m of [chrome, rough]) {
  m.castShadow = m.receiveShadow = true;
  scene.add(m);
}
// A car-sized painted box (glossy paint reads wet-reflections and sky).
const carMat = new MeshStandardMaterial({ color: 0x7a1010, metalness: 0.0, roughness: 0.25 });
const car = new Mesh(new BoxGeometry(1.8, 1.4, 4.4), carMat);
car.position.set(-4.5, 0.7, -8);
car.castShadow = car.receiveShadow = true;
scene.add(car);

// Street lamps (LED, 4000 K) along the sidewalk and the west kerb.
const lampGroup = new Group();
scene.add(lampGroup);
const poleMat = new MeshStandardMaterial({ color: 0x2e3236, metalness: 0.6, roughness: 0.45 });
const headMat = new MeshStandardMaterial({ color: 0x111111, emissive: new Color(1.0, 0.86, 0.68), emissiveIntensity: 0 });
const lights: PointLight[] = [];
const lampCount = Math.min(10, quality.maxDynamicLights);
for (let i = 0; i < 10; i++) {
  const side = i % 2 === 0 ? 1 : -1;
  const lz = 6 - Math.floor(i / 2) * 28 - (side > 0 ? 0 : 14);
  const x = side * 7.6;
  const pole = new Mesh(new CylinderGeometry(0.07, 0.11, 8, 12), poleMat);
  pole.position.set(x, 4, lz);
  pole.castShadow = true;
  const arm = new Mesh(new BoxGeometry(1.4, 0.08, 0.08), poleMat);
  arm.position.set(x - side * 0.65, 7.95, lz);
  const head = new Mesh(new BoxGeometry(0.7, 0.12, 0.3), headMat);
  head.position.set(x - side * 1.25, 7.9, lz);
  lampGroup.add(pole, arm, head);
  if (i < lampCount) {
    const pl = new PointLight(new Color(1.0, 0.85, 0.66), 0, 45, 2);
    pl.position.set(x - side * 1.25, 7.7, lz);
    lampGroup.add(pl);
    lights.push(pl);
  }
}

// ───────── loop ─────────
const fwd = new Vector3();
let forceFlash = 0;
let holdFlash = false;
function frame(dt: number) {
  environment.step(dt);
  if (forceFlash > 0) {
    environment.state.lightning = forceFlash;
    if (!holdFlash) forceFlash = 0;
  }
  camera.getWorldDirection(fwd);
  sky.setShadowFocus(camera.position, fwd);
  sky.update(environment.state, dt);
  const on = sky.uniforms.uStreetLights.value;
  headMat.emissiveIntensity = 40 * on;
  for (const l of lights) l.intensity = 70 * on;
  for (const m of facadeMats) m.emissiveIntensity = 1.2 * environment.state.windowsLit;
}
sb.onFrame((dt) => frame(dt));

// ───────── hooks ─────────
const views: Record<string, () => void> = {
  street: () => {
    camera.position.set(0, 1.7, 14);
    controls.target.set(0, 5, -30);
  },
  wide: () => {
    camera.position.set(-18, 6, 26);
    controls.target.set(4, 4, -10);
  },
  /** Look toward the sun's (or moon's) azimuth, horizon in the upper third. */
  sun: () => {
    const s = environment.state.sunElevation > -0.3 ? environment.state.sunDir : environment.state.moonDir;
    const az = Math.atan2(s[0], -s[2]);
    camera.position.set(0, 1.7, 14);
    controls.target.set(Math.sin(az) * 40, 1.7 + Math.max(0, Math.tan(Math.asin(s[1]))) * 40 * 0.6 + 3, 14 - Math.cos(az) * 40);
  },
  moon: () => {
    const s = environment.state.moonDir;
    const az = Math.atan2(s[0], -s[2]);
    camera.position.set(0, 1.7, 14);
    controls.target.set(Math.sin(az) * 40, 1.7 + Math.tan(Math.asin(Math.max(0.05, s[1]))) * 40 * 0.8, 14 - Math.cos(az) * 40);
  },
  up: () => {
    camera.position.set(0, 1.7, 14);
    controls.target.set(0, 30, -10);
  },
  ground: () => {
    camera.position.set(-1, 1.6, 16);
    controls.target.set(1, 0.2, 0);
  },
};

const api = {
  environment,
  sky,
  get state() {
    return environment.state;
  },
  set(o: { time?: number; day?: number; weather?: WeatherKind; wetness?: number }) {
    if (o.day !== undefined) environment.setDay(o.day);
    if (o.time !== undefined) environment.setTime(o.time);
    if (o.weather) environment.setWeather(o.weather, 0);
    if (o.wetness !== undefined) environment.setWetness(o.wetness);
    sky.invalidate();
    frame(1 / 60);
    return { ...environment.state, stats: sky.stats };
  },
  /** GPU cost breakdown (ms, gl.finish-timed, n iterations each). */
  breakdown(n = 60) {
    const gl = renderer.getContext();
    const D = sky.debug as Record<string, () => void> & { dome: Mesh };
    const px = new Uint8Array(4);
    const sync = () => {
      renderer.setRenderTarget(null);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    };
    const time = (fn: () => void) => {
      fn();
      sync();
      const t0 = performance.now();
      for (let i = 0; i < n; i++) fn();
      sync();
      return +((performance.now() - t0) / n).toFixed(3);
    };
    const full = time(() => renderer.render(scene, camera));
    D.dome.visible = false;
    const noDome = time(() => renderer.render(scene, camera));
    D.dome.visible = true;
    const sunCast = sky.sunLight.castShadow;
    renderer.shadowMap.autoUpdate = false;
    const noShadowUpdate = time(() => renderer.render(scene, camera));
    renderer.shadowMap.autoUpdate = true;
    return { full, noDome, domeMs: +(full - noDome).toFixed(3), shadowPassMs: +(full - noShadowUpdate).toFixed(3), skyLut: time(D.renderSky), probe: time(D.renderProbe), envRegenSync: time(D.regenerateEnv), envSlice: time(D.envSlice), sunCast };
  },
  stages(n = 30) {
    const gl = renderer.getContext();
    const D = sky.debug as Record<string, () => void>;
    const px = new Uint8Array(4);
    const sync = () => {
      renderer.setRenderTarget(null);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    };
    const out: Record<string, number> = {};
    const acc: number[] = [];
    for (let k = 0; k < n; k++) {
      sync();
      let t = performance.now();
      D.capture();
      sync();
      acc[0] = (acc[0] ?? 0) + performance.now() - t;
      t = performance.now();
      D.envStart();
      sync();
      acc[1] = (acc[1] ?? 0) + performance.now() - t;
      for (let i = 0; i < 6; i++) {
        t = performance.now();
        D.envTick();
        sync();
        acc[2 + i] = (acc[2 + i] ?? 0) + performance.now() - t;
      }
    }
    ['capture', 'start(capture+copy)', 'tick0', 'tick1', 'tick2', 'tick3', 'tick4', 'tick5'].forEach((k, i) => (out[k] = +(acc[i] / n).toFixed(3)));
    return out;
  },
  /** Force a lightning flash on the next frame. */
  flash(v = 1, hold = false) {
    forceFlash = v;
    holdFlash = hold;
    return v;
  },
  view(name: string) {
    views[name]?.();
    controls.update();
    return name;
  },
  /** Render n frames back-to-back with the environment animating; returns ms/frame (CPU+GPU, gl.finish). */
  perf(n = 120) {
    const gl = renderer.getContext();
    const ts = environment.timeScale;
    environment.timeScale = 60;
    frame(1 / 60);
    renderer.render(scene, camera);
    gl.finish();
    const t0 = performance.now();
    let upd = 0;
    for (let i = 0; i < n; i++) {
      const u0 = performance.now();
      frame(1 / 60);
      upd += performance.now() - u0;
      renderer.render(scene, camera);
    }
    const px = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const ms = (performance.now() - t0) / n;
    environment.timeScale = ts;
    return { msPerFrame: +ms.toFixed(2), updateMs: +(upd / n).toFixed(3), envUpdates: sky.stats.envUpdates, lastEnvMs: +sky.stats.lastEnvMs.toFixed(2), tier: quality.tier, calls: renderer.info.render.calls, tris: renderer.info.render.triangles };
  },
};
(window as unknown as { env: typeof api }).env = api;
if (params.get('view')) api.view(params.get('view')!);
api.set({});

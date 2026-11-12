/**
 * Tram model sandbox. URL params: ?q=<tier> &cheap=1 (show only the cheap variant) &curve=1 &lod=0|1 (force a level
 * of the cheap variant) &far=<m> (its switch distance).
 * Hooks on window.tram: preset(name), set({...}), stats(), tramStats() (draw calls / triangles of the tram alone,
 * main + shadow pass), lod(level|-1), cam(p, t, fov), state, controls, env.
 */
import {
  AmbientLight,
  BoxGeometry,
  CanvasTexture,
  CatmullRomCurve3,
  Color,
  DirectionalLight,
  Fog,
  HemisphereLight,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  PMREMGenerator,
  RepeatWrapping,
  SRGBColorSpace,
  TubeGeometry,
  Vector3,
  type Texture,
  Scene,
  ShaderMaterial,
  BackSide,
  SphereGeometry,
} from 'three';
import { createSandbox } from '../src/render/sandbox.ts';
import { createTramModel, type TramModel } from '../src/render/tram/index.ts';
import { URBOS_LIEGE } from '../src/core/tram/spec.ts';
import type { EnvState, ModulePose, TramControlState, TramState } from '../src/core/contracts.ts';

const params = new URLSearchParams(location.search);
const sb = createSandbox({ cameraPos: [9, 3.2, -9], target: [0, 1.6, 6], fov: 50 });
const { scene, renderer, camera, quality } = sb;
const spec = URBOS_LIEGE;

// ── environment ──
const pmrem = new PMREMGenerator(renderer);
function skyScene(night: boolean): Scene {
  const s = new Scene();
  const m = new ShaderMaterial({
    side: BackSide,
    uniforms: { night: { value: night ? 1 : 0 } },
    vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `varying vec3 vD; uniform float night;
      void main(){
        float h = vD.y;
        vec3 zen = mix(vec3(0.18,0.36,0.72), vec3(0.004,0.007,0.016), night);
        vec3 hor = mix(vec3(0.62,0.7,0.8), vec3(0.03,0.035,0.05), night);
        vec3 gnd = mix(vec3(0.2,0.19,0.17), vec3(0.008,0.008,0.01), night);
        vec3 c = h > 0.0 ? mix(hor, zen, pow(h, 0.55)) : mix(hor * 0.4, gnd, pow(-h, 0.35));
        vec3 sd = normalize(vec3(-0.5, 0.75, -0.35));
        c += (1.0 - night) * vec3(30.0, 27.0, 22.0) * smoothstep(0.9993, 0.9997, dot(vD, sd));
        c += (1.0 - night) * vec3(0.4, 0.35, 0.25) * pow(max(dot(vD, sd), 0.0), 8.0);
        // a few bright 'buildings' bands near the horizon so reflections have structure
        // a street: building facades and trees around the horizon so the glossy black paint has something dark to reflect
        float az = atan(vD.z, vD.x);
        float hb = 0.3 + 0.12 * sin(az * 7.0) + 0.06 * sin(az * 17.0 + 1.3);
        float b = step(-0.02, h) * step(h, hb);
        vec3 fac = mix(vec3(0.07, 0.065, 0.06), vec3(0.2, 0.19, 0.18), step(0.55, fract(az * 9.0))) * (0.8 + 0.4 * step(0.5, fract(h * 40.0)));
        c = mix(c, mix(fac, vec3(0.02,0.018,0.015), night), b * 0.9);
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  s.add(new Mesh(new SphereGeometry(100, 48, 24), m));
  return s;
}
const envDay = pmrem.fromScene(skyScene(false), 0.0).texture;
const envNight = pmrem.fromScene(skyScene(true), 0.0).texture;
scene.environment = envDay;
scene.background = new Color(0x9fb8d6);
scene.fog = new Fog(0x9fb8d6, 80, 400);
const hemi = new HemisphereLight(0xcfe0ff, 0x6b6256, 1.1);
scene.add(hemi);
const sun = new DirectionalLight(0xfff1dd, 3.2);
sun.position.set(-30, 45, -20);
sun.castShadow = quality.shadows;
sun.shadow.mapSize.set(quality.shadowMapSize, quality.shadowMapSize);
const sc = sun.shadow.camera;
sc.left = -35;
sc.right = 35;
sc.top = 35;
sc.bottom = -35;
sc.near = 1;
sc.far = 150;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
scene.add(sun, sun.target);
sun.target.position.set(0, 0, 18);
const amb = new AmbientLight(0xffffff, 0);
scene.add(amb);

// ground: paving texture
function pavingTex(): Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d')!;
  g.fillStyle = '#5d5a55';
  g.fillRect(0, 0, 512, 512);
  for (let y = 0; y < 512; y += 32)
    for (let x = 0; x < 512; x += 32) {
      const v = 78 + Math.random() * 26;
      g.fillStyle = `rgb(${v},${v - 3},${v - 8})`;
      g.fillRect(x + ((y / 32) % 2) * 16 + 1, y + 1, 30, 30);
    }
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.repeat.set(60, 60);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
const groundMat = new MeshStandardMaterial({ map: pavingTex(), roughness: 0.85 });
const ground = new Mesh(new PlaneGeometry(400, 400), groundMat);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

// ── track geometry: straight or 25 m radius curve (left), nose at origin heading −z ──
const R = 25;
let curve = params.get('curve') === '1';
function trackPoint(d: number, out: Vector3): Vector3 {
  // d = distance behind the nose (positive = toward +z)
  if (!curve) return out.set(0, 0, d);
  const ph = -d / R; // negative angle behind the nose
  return out.set(-R + R * Math.cos(ph), 0, -R * Math.sin(ph));
}
const railMat = new MeshStandardMaterial({ color: 0x8a8580, metalness: 0.9, roughness: 0.35 });
let rails: Mesh[] = [];
function buildRails() {
  for (const r of rails) {
    scene.remove(r);
    r.geometry.dispose();
  }
  rails = [];
  for (const s of [-1, 1]) {
    const pts: Vector3[] = [];
    for (let d = -30; d <= 80; d += 2) {
      const p = trackPoint(d, new Vector3());
      const q = trackPoint(d + 0.01, new Vector3());
      const t = q.sub(p).normalize();
      const nrm = new Vector3(-t.z, 0, t.x);
      pts.push(p.addScaledVector(nrm, s * (spec.gauge / 2 + 0.035)).setY(0.01));
    }
    const m = new Mesh(new TubeGeometry(new CatmullRomCurve3(pts), 220, 0.035, 4), railMat);
    m.receiveShadow = true;
    scene.add(m);
    rails.push(m);
  }
}
buildRails();

// ── fabricated state ──
const nMod = spec.moduleLengths.length;
const modules: ModulePose[] = spec.moduleLengths.map(() => ({ pos: [0, 0, 0], yaw: 0, pitch: 0, roll: 0 }));
const state: TramState = {
  trackId: 'sandbox', s: 0, v: 0, a: 0, jerk: 0, tractionForce: 0, brakeForce: 0, motorLoad: 0, motorSpeed: 0, slip: 0, squeal: 0,
  lineVoltage: 750, pantograph: 1, powerSource: 'line', battery: 0.8, holdingBrake: false, indicatorLit: false, sanding: false, trackBrakeApplied: false, emergencyApplied: false, vigilance: 0,
  doorsLeft: { phase: 'closed', open: 0 }, doorsRight: { phase: 'closed', open: 0 }, doorsLocked: true,
  modules, bogies: spec.bogieOffsets.map((b) => -b), sway: 0, passengers: 87, odometer: 12345,
};
const controls: TramControlState = {
  master: 0, emergency: false, deadman: true, reverser: 1, pantographUp: true, bell: false, horn: false, sand: false, trackBrake: false,
  doorRelease: 'none', doorClose: false, wiper: 0, headlights: 1, indicators: 0, cabLight: false, saloonLights: true,
};
const env: EnvState = {
  timeOfDay: 14, dayOfYear: 160, sunDir: [-0.5, 0.75, -0.35], moonDir: [0, -1, 0], sunElevation: 0.8, moonPhase: 0.5, weather: 'clear', daylight: 1,
  cloudCover: 0.2, rain: 0, snow: 0, fog: 0, snowCover: 0, wetness: 0, wind: [0, 0], lightning: 0, streetLights: false, windowsLit: 0, adhesion: 1,
};
function poseModules() {
  let start = 0;
  const a = new Vector3(), b = new Vector3();
  for (let i = 0; i < nMod; i++) {
    const L = spec.moduleLengths[i];
    trackPoint(start, a);
    trackPoint(start + L, b);
    const m = modules[i];
    m.pos[0] = (a.x + b.x) / 2;
    m.pos[1] = spec.floorHeight;
    m.pos[2] = (a.z + b.z) / 2;
    const dx = a.x - b.x, dz = a.z - b.z; // forward direction (toward the nose)
    m.yaw = Math.atan2(-dx, -dz);
    start += L;
  }
}
poseModules();

// ── models ──
const onlyCheap = params.get('cheap') === '1';
/** track heading at arc length s (the sandbox nose sits at s = 0, the track runs toward +z behind it) */
const tmpA = new Vector3(), tmpB = new Vector3();
function trackYaw(s: number): number {
  trackPoint(-s, tmpA);
  trackPoint(-s + 0.05, tmpB);
  return Math.atan2(-(tmpA.x - tmpB.x), -(tmpA.z - tmpB.z));
}
const farParam = params.get('far');
const tram: TramModel = createTramModel(spec, quality, {
  variant: onlyCheap ? 'cheap' : 'full',
  destination: 'Coronmeuse',
  fleetNumber: '5103',
  trackYaw,
  farDistance: farParam !== null ? Number(farParam) : undefined,
});
if (tram.lod && params.get('lod') !== null) tram.lod.force = Number(params.get('lod'));
scene.add(tram.root);
let other: TramModel | null = null;
if (params.get('other') === '1') {
  other = createTramModel(spec, quality, { variant: 'cheap', destination: 'Standard', fleetNumber: '5114' });
  other.root.position.set(-3.1, 0, 0);
  other.root.rotation.y = Math.PI;
  other.root.position.z = 45.4;
  scene.add(other.root);
}

// ── night / weather ──
let night = false;
function applyNight(n: boolean) {
  night = n;
  env.sunElevation = n ? -0.3 : 0.8;
  env.timeOfDay = n ? 22.5 : 14;
  env.daylight = n ? 0 : 1;
  env.streetLights = n;
  sun.intensity = n ? 0.0 : 3.2;
  hemi.intensity = n ? 0.05 : 1.1;
  amb.intensity = n ? 0.03 : 0;
  scene.environment = n ? envNight : envDay;
  scene.environmentIntensity = 1;
  const bg = n ? 0x0a0f1a : 0x9fb8d6;
  (scene.background as Color).set(bg);
  (scene.fog as Fog).color.set(bg);
  renderer.toneMappingExposure = n ? 1.6 : 1.0;
}

// ── camera presets ──
let followEye = false;
const presets: Record<string, () => void> = {
  front: () => setCam([7.5, 2.6, -8.5], [0, 1.7, 3]),
  front2: () => setCam([-4.2, 1.7, -6.5], [0, 1.6, 0.5]),
  nose: () => setCam([0.2, 1.8, -5.5], [0, 1.7, 0]),
  side: () => setCam([16, 2.2, 22], [0, 1.6, 22]),
  sideClose: () => setCam([6.5, 1.8, 4], [0, 1.5, 4]),
  rear: () => setCam([-7, 3, 54], [0, 1.6, 40]),
  top: () => setCam([0.1, 60, 22], [0, 0, 22]),
  roof: () => setCam([6, 6.5, 6], [0, 3.2, 14]),
  bogie: () => setCam([3.2, 0.5, 2.5], [0, 0.3, 4.7]),
  saloon: () => setCam([0.45, 1.75, 5.4], [-0.1, 1.35, 14]),
  saloon2: () => setCam([-0.3, 1.7, 24], [0.2, 1.3, 12]),
  cabFromSaloon: () => setCam([0.4, 1.8, 3.0], [0, 1.5, -2]),
  articulation: () => setCam([4.5, 2.0, 15.2], [0, 1.6, 15.2]),
  cab: () => {
    followEye = true;
    camera.fov = 70;
    camera.updateProjectionMatrix();
  },
};
function setCam(p: [number, number, number], t: [number, number, number], fov = 50) {
  followEye = false;
  if (fov === 50) camera.up.set(0, 1, 0);
  camera.fov = fov;
  camera.updateProjectionMatrix();
  camera.position.set(...p);
  sb.controls.target.set(...t);
  sb.controls.update();
}
const eyeW = new Vector3();
let eyeYaw = 0, eyePitch = -0.17;

// ── animation ──
let speedKmh = 0;
let doorTarget = 0;
let pantoTarget = 1;
let fixedDt = 0;
let noWire = params.get('nowire') === '1';
sb.onFrame((dt) => {
  if (fixedDt) dt = fixedDt;
  state.v = speedKmh / 3.6;
  state.odometer += state.v * dt;
  state.doorsLeft.open += Math.sign(doorTarget - state.doorsLeft.open) * Math.min(Math.abs(doorTarget - state.doorsLeft.open), dt * 0.4);
  state.doorsRight.open = state.doorsLeft.open * (doorTarget >= 0 ? 1 : 0);
  state.doorsLeft.phase = state.doorsLeft.open > 0.99 ? 'open' : state.doorsLeft.open > 0 ? (doorTarget > 0 ? 'opening' : 'closing') : 'closed';
  state.doorsRight.phase = state.doorsLeft.phase;
  state.doorsLocked = state.doorsLeft.open === 0;
  state.pantograph += Math.sign(pantoTarget - state.pantograph) * Math.min(Math.abs(pantoTarget - state.pantograph), dt * 0.3);
  state.lineVoltage = state.pantograph > 0.98 && !noWire ? 748 : 0;
  state.powerSource = state.lineVoltage > 0 ? 'line' : state.battery > 0 ? 'battery' : 'none';
  state.indicatorLit = controls.indicators !== 0 && Math.floor(performance.now() / 333) % 2 === 0;
  state.holdingBrake = speedKmh === 0;
  state.tractionForce = controls.master > 0 ? controls.master * spec.maxTractiveEffort : 0;
  state.brakeForce = controls.master < 0 ? -controls.master * 60000 : 0;
  tram.update(state, controls, env, dt);
  if (other) other.update(state, controls, env, dt);
  if (tram.renderMirrors) tram.renderMirrors(renderer, scene);
  if (followEye) {
    tram.cabEye.getWorldPosition(eyeW);
    camera.position.copy(eyeW);
    camera.rotation.order = 'YXZ';
    camera.rotation.set(eyePitch, modules[0].yaw + eyeYaw, 0);
  }
});
// OrbitControls would fight the eye camera: disable while in cab view
sb.onFrame(() => {
  sb.controls.enabled = !followEye;
});
// keep the orbit update from overriding the eye camera
const origUpdate = sb.controls.update.bind(sb.controls);
sb.controls.update = (...a: Parameters<typeof origUpdate>) => (followEye ? false : origUpdate(...a));

// ── hooks ──
interface SetOpts {
  door?: number;
  panto?: number;
  head?: 0 | 1 | 2;
  wiper?: 0 | 1 | 2;
  rain?: number;
  night?: boolean;
  speed?: number;
  curve?: boolean;
  master?: number;
  indicators?: -1 | 0 | 1 | 2;
  /** Battery state of charge 0..1; nowire: no overhead wire above the pantograph (battery mode). */
  battery?: number;
  nowire?: boolean;
  saloon?: boolean;
  cabLight?: boolean;
  release?: 'none' | 'left' | 'right' | 'both';
  look?: [number, number];
  /** lateral body sway, m (> 0 = to the left) */
  sway?: number;
  dt?: number;
}
function set(o: SetOpts) {
  if (o.door !== undefined) {
    doorTarget = o.door;
    state.doorsLeft.open = o.door;
    state.doorsRight.open = o.door;
  }
  if (o.panto !== undefined) {
    pantoTarget = o.panto;
    state.pantograph = o.panto;
    controls.pantographUp = o.panto > 0.5;
  }
  if (o.head !== undefined) controls.headlights = o.head;
  if (o.wiper !== undefined) controls.wiper = o.wiper;
  if (o.rain !== undefined) {
    env.rain = o.rain;
    env.wetness = o.rain > 0 ? 1 : 0;
  }
  if (o.night !== undefined) applyNight(o.night);
  if (o.speed !== undefined) speedKmh = o.speed;
  if (o.curve !== undefined) {
    curve = o.curve;
    poseModules();
    buildRails();
  }
  if (o.master !== undefined) controls.master = o.master;
  if (o.indicators !== undefined) controls.indicators = o.indicators;
  if (o.battery !== undefined) state.battery = o.battery;
  if (o.nowire !== undefined) noWire = o.nowire;
  if (o.saloon !== undefined) controls.saloonLights = o.saloon;
  if (o.cabLight !== undefined) controls.cabLight = o.cabLight;
  if (o.release !== undefined) controls.doorRelease = o.release;
  if (o.look) {
    eyeYaw = o.look[0];
    eyePitch = o.look[1];
  }
  if (o.dt !== undefined) fixedDt = o.dt;
  if (o.sway !== undefined) state.sway = o.sway;
  return 'ok';
}
function stats() {
  const t0 = performance.now();
  const N = 30;
  for (let i = 0; i < N; i++) renderer.render(scene, camera);
  const gl = renderer.getContext();
  const px = new Uint8Array(4);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const ms = (performance.now() - t0) / N;
  renderer.info.reset();
  renderer.info.autoReset = false;
  renderer.render(scene, camera);
  let modelTris = 0;
  tram.root.traverse((o) => {
    const m = o as Mesh;
    if (m.isMesh && m.visible) modelTris += (m.geometry.index ? m.geometry.index.count : m.geometry.getAttribute('position').count) / 3;
  });
  const r = { modelTris, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, frameMs: +ms.toFixed(2), meshes: tram.info.meshes, programs: renderer.info.programs?.length };
  renderer.info.autoReset = true;
  // update cost
  const u0 = performance.now();
  for (let i = 0; i < 200; i++) tram.update(state, controls, env, 1 / 60);
  return { ...r, updateMs: +((performance.now() - u0) / 200).toFixed(3) };
}
/** Draw calls and triangles of the tram alone (scene rendered with and without it, shadow pass included). */
function tramStats() {
  const measure = () => {
    renderer.info.reset();
    renderer.info.autoReset = false;
    renderer.render(scene, camera);
    const r = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
    renderer.info.autoReset = true;
    return r;
  };
  renderer.render(scene, camera); // let the LOD pick its level for this camera
  const withTram = measure();
  const vis = tram.root.visible;
  tram.root.visible = false;
  const without = measure();
  tram.root.visible = vis;
  return { calls: withTram.calls - without.calls, triangles: withTram.triangles - without.triangles, lodLevel: tram.lod?.level, lodDistance: tram.lod ? +tram.lod.distance.toFixed(1) : undefined, shadows: quality.shadows };
}
function lod(level: number) {
  if (tram.lod) tram.lod.force = level;
  return level;
}
/** Free camera: position, target, vertical fov (deg) — used to match reference photographs. */
function cam(p: [number, number, number], t: [number, number, number], fov = 50, roll = 0) {
  const fwd = new Vector3(t[0] - p[0], t[1] - p[1], t[2] - p[2]).normalize();
  camera.up.set(0, 1, 0).applyAxisAngle(fwd, -roll);
  setCam(p, t, fov);
  return 'ok';
}
const api = { preset: (n: string) => (presets[n]?.(), n), cam, set, stats, tramStats, lod, state, controls, env, model: tram, presets: Object.keys(presets) };
(globalThis as Record<string, unknown>).tram = api;
presets[params.get('view') ?? 'front']?.();
void BoxGeometry;

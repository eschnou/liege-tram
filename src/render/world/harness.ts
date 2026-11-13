/**
 * World sandbox: the shared harness every world-part author (and the real app) starts from.
 *
 *   // dev/world-track.ts  (5 lines)
 *   import { createWorldSandbox } from '../src/render/world/harness.ts';
 *   import track from '../src/render/world/track/index.ts';      // optional: a factory under development
 *   createWorldSandbox({ parts: ['track'] });                      // parts found on disk by name, or ...
 *   // createWorldSandbox({ parts: [], extraParts: [track] });     // ... a factory passed directly
 *   // page: dev/world-track.html?view=side&s=1200&time=19&weather=rain&massing=1
 *
 * It builds, on the REAL data (public/data/world.json): renderer + scene + camera (sRGB output, ACES tone mapping,
 * soft sun shadows per `qualityFromUrl()`), track paths, `GroundSampler`, `Environment`, the sky
 * (`createSkyEnvironment`: owns scene.environment, fog and exposure), a `Simulation` running in 'ride' (autopilot)
 * mode with AI trams, the player's tram model (and cheap models for the AI trams), the requested world parts
 * (through `createWorld`), and drives all of it every frame with a proper `WorldFrame`.
 *
 * URL parameters (all optional)
 *   ?view=cab|chase|side|aerial|walk|orbit|free   camera (default chase)        ?off=<m>   walk/side lateral offset
 *   ?s=<arc-length>     teleport the player's nose on main-out (&v=<m/s> initial speed, default 8; &hold=1 keeps it there)
 *   ?time=<hours> ?day=<1..365> ?weather=<clear|partlyCloudy|overcast|drizzle|rain|storm|fog|snow>   (clock frozen
 *   unless &clock=<sim seconds per second>)   ?speed=<sim time scale>   ?q=<quest|low|medium|high|ultra>
 *   ?parts=a,b          parts to build (default: every part on disk except 'massing')
 *   ?massing=1          add the plain context part (buildings, ground, track/road lines); automatic when no part exists
 *   ?tram=0             hide the tram models      ?ai=0   hide the AI trams       ?fov=<deg>
 *   ?life=0             no city life (road traffic, pedestrians: `createCityLife`, budgets scaled by quality.density)
 *   ?facades=0          ignore the surveyed street fronts (public/data/facades.json): the purely procedural city
 * AI trams are drawn by the 'life' part when it is built (cheap models otherwise drawn here as before).
 *   ?depth=standard|reversed   depth-buffer strategy (default standard, see below)   ?depthtest=1  run the layering test
 * `window.world` exposes the same as functions plus `whenReady()`, `stats()` and the live objects; screenshots:
 *   node tools/shot.mjs "dev/world.html?massing=1&view=aerial&s=300" shots/world/x.png --wait=8000 \
 *        --eval="window.world.whenReady().then(() => window.world.stats())"
 *
 * ─────────────────────────────── DEPTH STRATEGY (measured, Chrome 1xx / Metal / Apple GPU) ───────────────────────────────
 * Constraint: near plane ~0.1 m (cab interior) and a far plane of several km, while the ground is drawn as up to 8
 * stacked COPLANAR layers separated only by `applyLayer` polygon offsets (factor -L, units -4L, see types.ts).
 * `runDepthTest` (depthtest.ts; `?depthtest=1`) draws 8 independently tessellated copies of a 16 km ground at y = 0,
 * worst draw order (top layer first), and reads back (call `world.depthTest(near, far)`; use far = 6000 so the last band is not clipped) who wins at 2-10 / 10-50 / 50-200 / 200-800 / 800-2500 /
 * 2500-5500 m, from street level (1.8 m), 8 m and 100 m. Fraction of pixels where the top layer is correctly visible:
 *
 *     strategy                                  <=800 m   800-2500 m      2500-5500 m
 *     standard, near 0.1, far 6000              1.000     0.994-1.000     0.89-0.98
 *     standard, near 0.3, far 6000              1.000     0.994-1.000     0.97-1.00
 *     reversed (EXT_clip_control), near 0.1     1.000     0.994-1.000     0.996-1.000
 *     logarithmicDepthBuffer                    0.000 EVERYWHERE (every layer ends up at the same depth)
 *
 * - logarithmicDepthBuffer is unusable: the fragment shader writes gl_FragDepth, which discards the polygon offset,
 *   so `applyLayer` has no effect at all (all 8 layers z-fight, top wins 0 %). It also disables early-z (costly on Quest).
 * - reversed depth is the most robust numerically, but needs EXT_clip_control (not on Quest/Meta Browser, WebXR
 *   framebuffers are not reversed) and every custom shader that pins depth must be adapted: the sky dome writes
 *   `gl_Position = p.xyww` (depth = 1 = far in standard depth, = near in reversed), so with reversed depth it would
 *   paint over the world. Opt-in only: `?depth=reversed` (the dome is patched here for the sandbox, see below).
 * - standard depth with polygon offsets is stable to 1 500 m even at near = 0.1 and out to ~2 500 m with a larger
 *   near plane; beyond that, fog hides the failures (visibility on a clear day is not much more than that anyway).
 *   DECISION: standard depth + a DYNAMIC near plane: 0.1 m only in the cab view, otherwise 0.2 x camera height above
 *   the ground clamped to [0.3, 3] m (0.34 m at a pedestrian's eye, 1.6 m at 8 m, 3 m in an aerial view); far =
 *   max(2000, 1.6 x quality.drawDistance). The real app should copy `planesFor()` below: near 0.1 when the camera is
 *   inside the cab, otherwise this formula. Never use polygon offsets larger than the `LAYER` table.
 * ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 */
import {
  ACESFilmicToneMapping, Clock, Mesh, Object3D, PCFSoftShadowMap, PerspectiveCamera, Scene, SRGBColorSpace, Vector2, Vector3, WebGLRenderer, type ShaderMaterial,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { EnvState, TramState, Vec3, WeatherKind } from '../../core/contracts.ts';
import { Environment } from '../../core/env/index.ts';
import { EventBus } from '../../core/events.ts';
import { createCityLife, DEFAULT_MAX_PEDESTRIANS, DEFAULT_MAX_VEHICLES, type CityLife } from '../../core/life/index.ts';
import { Simulation, type SimTram } from '../../core/sim/index.ts';
import type { TrackPath } from '../../core/track/index.ts';
import { createGroundSampler, type GroundModel } from '../../world/ground.ts';
import { loadWorld } from '../../world/load.ts';
import { loadSurface } from '../../world/surface.ts';
import type { WorldData } from '../../world/schema.ts';
import { qualityFromUrl, type RenderContext } from '../context.ts';
import { createSkyEnvironment, type SkyEnvironment } from '../env/index.ts';
import { createTramModel, type TramModel } from '../tram/index.ts';
import { runDepthTest } from './depthtest.ts';
import { availableParts, createWorld, type World } from './index.ts';
import type { WorldBuildContext, WorldFrame, WorldPartFactory } from './types.ts';

export type ViewName = 'cab' | 'chase' | 'side' | 'aerial' | 'walk' | 'orbit' | 'free';
const VIEWS: ViewName[] = ['cab', 'chase', 'side', 'aerial', 'walk', 'orbit', 'free'];

export interface WorldSandboxOptions {
  /** Parts to build by directory name (URL `?parts=` overrides). Default: all on disk except 'massing'. */
  parts?: string[];
  /** Factories under development, built after the named parts. */
  extraParts?: WorldPartFactory[];
}

export interface ViewOptions {
  /** walk / side: lateral offset from the player's track in metres (positive = left of the direction of travel). */
  off?: number;
  fov?: number;
}

export interface WorldSandbox extends RenderContext {
  world: World;
  sim: Simulation;
  sky: SkyEnvironment;
  env: Environment;
  ground: GroundModel;
  tracks: Map<string, TrackPath>;
  data: WorldData;
  controls: OrbitControls;
  models: { player: TramModel | null; ai: Map<string, TramModel> };
  view(name: ViewName, o?: ViewOptions): ViewName;
}

export interface SandboxStats {
  tier: string;
  view: ViewName;
  /** Average wall-clock ms per full frame (all update work + render + GPU sync), measured over `frames` renders. */
  frameMs: number;
  /** Average ms per frame of `world.update` + sim + sky only (CPU, no render). */
  cpuUpdateMs: number;
  /** renderer.info of the last main render (shadow pass included). */
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  programs: number;
  size: [number, number];
  parts: { name: string; status: string; error?: string; buildMs: number; updateMs: number; triangles: number; drawCalls: number; shadowDrawCalls: number }[];
  playerS: number;
  near: number;
  far: number;
}

/**
 * Near/far planes for a camera at `height` metres above the ground. COPY THIS into the app (see DEPTH STRATEGY).
 */
export function planesFor(inCab: boolean, height: number, drawDistance: number): { near: number; far: number } {
  const near = inCab ? 0.1 : Math.min(3, Math.max(0.3, 0.2 * height));
  return { near, far: Math.max(2000, 1.6 * drawDistance) };
}

export async function createWorldSandbox(opts: WorldSandboxOptions = {}): Promise<WorldSandbox> {
  const params = new URLSearchParams(location.search);
  const num = (k: string, d: number) => (params.has(k) && Number.isFinite(Number(params.get(k))) ? Number(params.get(k)) : d);
  const quality = qualityFromUrl();

  // ───────────── window.world, available before anything is loaded ─────────────
  let resolveReady!: () => void;
  const readyPromise = new Promise<void>((r) => (resolveReady = r));
  const api: Record<string, unknown> = { ready: false, whenReady: () => readyPromise };
  (globalThis as Record<string, unknown>).world = api;

  // ───────────── renderer ─────────────
  const depthMode = params.get('depth') === 'reversed' ? 'reversed' : 'standard';
  const renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance', reversedDepthBuffer: depthMode === 'reversed' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, quality.pixelRatioCap));
  renderer.setSize(innerWidth, innerHeight);
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.shadowMap.enabled = quality.shadows;
  renderer.shadowMap.type = PCFSoftShadowMap;
  document.body.style.margin = '0';
  document.body.style.overflow = 'hidden';
  document.body.appendChild(renderer.domElement);

  const scene = new Scene();
  const camera = new PerspectiveCamera(num('fov', 60), innerWidth / innerHeight, 0.1, 6000);
  const ctx: RenderContext = { renderer, scene, camera, quality };
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enabled = false;
  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });

  // ───────────── data, tracks, ground, environment, simulation ─────────────
  const [{ world: data, terrain }, surface] = await Promise.all([loadWorld('/data/', { facades: params.get('facades') !== '0' }), loadSurface('/data/')]);
  const envBus = new EventBus();
  const env = new Environment({
    bus: envBus,
    seed: 1,
    timeOfDay: num('time', 12),
    dayOfYear: num('day', 172),
    weather: (params.get('weather') as WeatherKind | null) ?? 'clear',
    timeScale: num('clock', 0),
  });
  env.setWeather((params.get('weather') as WeatherKind | null) ?? 'clear', 0);
  const sim = new Simulation(data, { env, mode: 'ride', seed: 1, holdForSchedule: false, ai: params.get('ai') === '0' ? false : {} });
  sim.timeScale = num('speed', 1);
  envBus.onAny((e) => sim.bus.emit(e));
  const tracks = new Map<string, TrackPath>(sim.tracks);
  const ground = createGroundSampler(data, terrain, tracks.values());
  const sky = createSkyEnvironment(ctx);
  envBus.on('thunder', (e) => {
    if (e.bearing !== undefined) sky.setStrikeBearing(e.bearing);
  });
  patchDomeForReversedDepth(scene, depthMode === 'reversed');

  // ───────────── tram models ─────────────
  const player = sim.entry;
  const playerTrack = sim.playerTrack;
  const showTrams = params.get('tram') !== '0';
  const models: WorldSandbox['models'] = { player: null, ai: new Map() };
  if (showTrams) {
    models.player = createTramModel(sim.spec, quality, { variant: 'full', trackYaw: (s) => playerTrack.yawAt(s) });
    scene.add(models.player.root);
  }
  const tramLength = sim.spec.moduleLengths.reduce((a, b) => a + b, 0);

  // ───────────── teleport / hold ─────────────
  let holdS: number | null = null;
  function teleport(s: number, v = 8, hold = false): void {
    const e = sim.entry;
    const clamped = Math.max(0, Math.min(playerTrack.length, s));
    e.tram.reset(clamped, true);
    if (!e.tram.wireAtPantograph) e.tram.reset(clamped, false);
    e.driver.reset();
    e.line.reset();
    e.prevS = e.tram.state.s;
    sim.signals.syncTram(e.id);
    if (v > 0 && !hold) e.tram.setSpeed(v);
    holdS = hold ? clamped : null;
  }
  if (params.has('s')) teleport(num('s', 0), num('v', 8), params.get('hold') === '1');

  // ───────────── city life (road traffic + pedestrians), registered with the simulation ─────────────
  let life: CityLife | undefined;
  if (params.get('life') !== '0') {
    const d = quality.density;
    life = createCityLife(data, sim, { maxVehicles: Math.round(DEFAULT_MAX_VEHICLES * d), maxPedestrians: Math.round(DEFAULT_MAX_PEDESTRIANS * d) });
    // createCityLife's warmup fills the disc around the previous focus (refreshEnv runs before refreshViews):
    // re-populate now that the focus is the teleported player tram
    life.followPlayer();
  }

  // ───────────── world parts ─────────────
  const build: WorldBuildContext = { ctx, world: data, tracks, ground, sky, sim, life, surface };
  let names = params.has('parts') ? params.get('parts')!.split(',').filter(Boolean) : opts.parts;
  const massing = params.get('massing') === '1';
  const wantsMassing = massing || (names === undefined && availableParts().filter((n) => n !== 'massing').length === 0 && !opts.extraParts?.length);
  if (names === undefined && wantsMassing) names = availableParts().filter((n) => n !== 'massing');
  if (wantsMassing && !massing) console.info('[world] no world part exists yet: showing the massing context part');
  if (names !== undefined && wantsMassing && !names.includes('massing')) names = ['massing', ...names];
  const extra: Record<string, WorldPartFactory> = {};
  (opts.extraParts ?? []).forEach((f, i) => (extra[f.name && f.name !== 'default' ? f.name : `extra${i}`] = f));
  const world = await createWorld(build, { parts: names, extraParts: extra });
  scene.add(world.group);
  // AI trams: drawn by the 'life' part when it runs, else cheap models here
  const lifeDrawsTrams = world.parts.some((p) => p.name === 'life' && p.status === 'ok');
  if (showTrams && !lifeDrawsTrams && params.get('ai') !== '0') {
    for (const t of sim.trams) {
      if (t.role !== 'ai') continue;
      const tr = sim.tracks.get(t.trackId)!;
      const m = createTramModel(sim.spec, quality, { variant: 'cheap', trackYaw: (s) => tr.yawAt(s) });
      m.root.visible = false;
      scene.add(m.root);
      models.ai.set(t.id, m);
    }
  }

  // ───────────── views ─────────────
  let viewName: ViewName = VIEWS.includes(params.get('view') as ViewName) ? (params.get('view') as ViewName) : 'chase';
  let viewOpts: ViewOptions = { off: params.has('off') ? num('off', 8) : undefined, fov: params.has('fov') ? num('fov', 60) : undefined };
  const tmpA: Vec3 = [0, 0, 0];
  const tmpB: Vec3 = [0, 0, 0];
  const noseWorld = new Vector3();
  const target = new Vector3();
  const eye = new Vector3();
  const fwd = new Vector3();
  const focusPoint = new Vector3();

  /** Point at arc-length s (extrapolated along the tangent beyond the ends), displaced laterally (+ = left) and up. */
  function railPoint(tr: TrackPath, s: number, lateral: number, up: number, out: Vec3): Vec3 {
    const sc = Math.max(0, Math.min(tr.length, s));
    tr.offsetPoint(sc, lateral, up, out);
    if (s !== sc) {
      const t = tr.sample(sc).tangent;
      out[0] += t[0] * (s - sc);
      out[2] += t[2] * (s - sc);
    }
    return out;
  }
  const setFov = (f: number) => {
    if (Math.abs(camera.fov - f) > 1e-3) {
      camera.fov = f;
      camera.updateProjectionMatrix();
    }
  };

  function applyView(noseS: number): void {
    const o = viewOpts;
    const tr = playerTrack;
    const nose = tr.sample(noseS).pos;
    noseWorld.set(nose[0], nose[1], nose[2]);
    focusPoint.copy(noseWorld);
    switch (viewName) {
      case 'cab': {
        const m = models.player;
        if (m) {
          m.cabEye.getWorldPosition(eye);
        } else eye.set(nose[0], nose[1] + 3.2, nose[2]);
        camera.position.copy(eye);
        camera.rotation.set(-0.03, player.tram.state.modules[0].yaw, 0, 'YXZ');
        setFov(o.fov ?? 70);
        focusPoint.copy(eye);
        break;
      }
      case 'chase': {
        const p = railPoint(tr, noseS - tramLength - 11, 0, 5.2, tmpA);
        camera.position.set(p[0], p[1], p[2]);
        target.set(nose[0], nose[1] + 1.2, nose[2]);
        // look at the tram's middle so that the whole vehicle fills the frame
        const mid = railPoint(tr, noseS - tramLength * 0.5, 0, 1.6, tmpB);
        target.set(mid[0], mid[1], mid[2]);
        camera.lookAt(target);
        setFov(o.fov ?? 55);
        break;
      }
      case 'side': {
        const mid = railPoint(tr, noseS - tramLength * 0.4, 0, 1.6, tmpB);
        const p = railPoint(tr, noseS - tramLength * 0.4, o.off ?? -11, 1.7, tmpA);
        const gy = ground.heightAt(p[0], p[2]);
        camera.position.set(p[0], Math.max(p[1], gy + 1.7), p[2]);
        target.set(mid[0], mid[1], mid[2]);
        camera.lookAt(target);
        setFov(o.fov ?? 50);
        focusPoint.set(mid[0], mid[1], mid[2]);
        break;
      }
      case 'aerial': {
        const p = railPoint(tr, noseS - 150, 0, 110, tmpA);
        camera.position.set(p[0], p[1], p[2]);
        const t = railPoint(tr, noseS + 90, 0, 0, tmpB);
        target.set(t[0], t[1], t[2]);
        camera.lookAt(target);
        setFov(o.fov ?? 55);
        focusPoint.copy(target);
        break;
      }
      case 'walk': {
        const p = railPoint(tr, noseS + 16, o.off ?? 9, 0, tmpA);
        camera.position.set(p[0], ground.heightAt(p[0], p[2]) + 1.7, p[2]);
        target.set(nose[0], nose[1] + 1.8, nose[2]);
        camera.lookAt(target);
        setFov(o.fov ?? 65);
        break;
      }
      case 'orbit':
        controls.update();
        focusPoint.copy(controls.target);
        break;
      case 'free':
        focusPoint.copy(camera.position).addScaledVector(camera.getWorldDirection(fwd), 40);
        break;
    }
  }

  function view(name: ViewName, o: ViewOptions = {}): ViewName {
    viewName = name;
    viewOpts = o;
    controls.enabled = name === 'orbit';
    camera.up.set(0, 1, 0);
    if (name === 'orbit') {
      const s = Math.min(playerTrack.length, sim.interpolatedS(sim.entry));
      const n = playerTrack.sample(s).pos;
      controls.target.set(n[0], n[1] + 1.5, n[2]);
      camera.position.set(n[0] + 28, n[1] + 14, n[2] + 28);
      setFov(o.fov ?? 55);
      controls.update();
    }
    return name;
  }
  view(viewName, viewOpts);

  // ───────────── frame loop ─────────────
  const frame: WorldFrame = { env: env.state, dt: 0, time: 0, camera, focusS: 0, focusPos: new Vector3() };
  const clock = new Clock();
  let frames = 0;
  let cpuMs = 0;
  let lastPlanes = '';
  const shadowFwd = new Vector3();
  const poseTrams = (dt: number) => {
    if (models.player) {
      models.player.update(player.tram.state, player.driver.controls, env.state, dt);
      models.player.root.updateMatrixWorld(true);
      models.player.renderMirrors?.(renderer, scene);
    }
    for (const [id, m] of models.ai) {
      const t: SimTram | undefined = sim.tramById(id);
      if (!t) continue;
      m.root.visible = !t.hidden;
      if (!t.hidden) m.update(t.tram.state as TramState, t.driver.controls, env.state, dt);
    }
  };

  function step(dt: number): void {
    const c0 = performance.now();
    sim.update(dt);
    if (holdS !== null) {
      player.tram.reset(holdS, true);
      if (!player.tram.wireAtPantograph) player.tram.reset(holdS, false);
      player.prevS = holdS;
    }
    const noseS = Math.min(playerTrack.length, sim.interpolatedS(player));
    poseTrams(dt);
    applyView(noseS);
    // depth planes
    const h = Math.max(0.3, camera.position.y - ground.heightAt(camera.position.x, camera.position.z));
    const pl = planesFor(viewName === 'cab', h, quality.drawDistance);
    const key = `${pl.near.toFixed(2)}/${pl.far}`;
    if (key !== lastPlanes) {
      lastPlanes = key;
      camera.near = pl.near;
      camera.far = pl.far;
      camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
    // sun shadow follows the area of interest
    camera.getWorldDirection(shadowFwd);
    shadowFwd.y = 0;
    if (shadowFwd.lengthSq() > 1e-6) shadowFwd.normalize();
    sky.setShadowFocus(focusPoint, shadowFwd);
    sky.update(env.state, dt);
    frame.dt = dt;
    frame.time = sim.time;
    frame.focusS = noseS;
    frame.focusPos.copy(noseWorld);
    world.update(frame);
    cpuMs += (performance.now() - c0 - cpuMs) * 0.05;
  }

  let ready = false;
  renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 0.1);
    step(dt);
    renderer.render(scene, camera);
    frames++;
    if (!ready && frames >= 6) {
      ready = true;
      world.measure();
      api.ready = true;
      resolveReady();
    }
  });

  // initial settle: the sky's exposure / environment map adapt over a few frames; jump there
  sky.invalidate();
  for (let i = 0; i < 4; i++) sky.update(env.state, 0.5);

  // ───────────── public hooks ─────────────
  function stats(n = 20): SandboxStats {
    world.measure();
    const gl = renderer.getContext();
    const px = new Uint8Array(4);
    const t0 = performance.now();
    for (let i = 0; i < n; i++) {
      step(1 / 60);
      renderer.render(scene, camera);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); // GPU sync
    }
    const ms = (performance.now() - t0) / n;
    const info = renderer.info;
    const size = renderer.getSize(new Vector2());
    return {
      tier: quality.tier,
      view: viewName,
      frameMs: +ms.toFixed(2),
      cpuUpdateMs: +cpuMs.toFixed(2),
      drawCalls: info.render.calls,
      triangles: info.render.triangles,
      geometries: info.memory.geometries,
      textures: info.memory.textures,
      programs: info.programs?.length ?? 0,
      size: [size.x, size.y],
      parts: world.parts.map((p) => ({
        name: p.name, status: p.status, error: p.error, buildMs: Math.round(p.buildMs), updateMs: +p.updateMs.toFixed(3),
        triangles: p.triangles, drawCalls: p.drawCalls, shadowDrawCalls: p.shadowDrawCalls,
      })),
      playerS: +player.tram.state.s.toFixed(1),
      near: camera.near,
      far: camera.far,
    };
  }

  const sandbox: WorldSandbox = { renderer, scene, camera, quality, world, sim, sky, env, ground, tracks, data, controls, models, view };
  Object.assign(api, {
    ...sandbox,
    life,
    parts: world.parts,
    views: VIEWS,
    view,
    /** Free camera: position, look-at target, vertical fov in degrees. Switches to the 'free' view. */
    cam(p: Vec3, t: Vec3, fov = 55) {
      view('free');
      camera.position.set(p[0], p[1], p[2]);
      camera.lookAt(t[0], t[1], t[2]);
      setFov(fov);
      return 'ok';
    },
    teleport,
    setTime(h: number) {
      env.setTime(h);
      sky.invalidate();
      for (let i = 0; i < 4; i++) sky.update(env.state, 0.5);
      return env.state.timeOfDay;
    },
    setDay(d: number) {
      env.setDay(d);
      sky.invalidate();
      for (let i = 0; i < 4; i++) sky.update(env.state, 0.5);
      return env.state.dayOfYear;
    },
    setWeather(k: WeatherKind) {
      env.setWeather(k, 0);
      sky.invalidate();
      for (let i = 0; i < 4; i++) sky.update(env.state, 0.5);
      return k;
    },
    setSpeed(x: number) {
      sim.timeScale = x;
      return x;
    },
    stats,
    depthTest(near = camera.near, far = camera.far) {
      return runDepthTest(renderer, { near, far });
    },
    /** Resolves once every part is built and 6 frames have rendered. */
    whenReady: () => readyPromise,
    depthMode,
  });
  if (params.get('depthtest') === '1') void readyPromise.then(() => console.log('[world] depth test', JSON.stringify((api.depthTest as (n: number, f: number) => unknown)(0.1, 6000))));
  return sandbox;
}

/**
 * Reversed depth only: the sky dome writes gl_Position = p.xyww (depth 1 = far in standard depth). With a reversed
 * buffer far is 0, so the dome's vertex shader is switched to `p.xyoo` form. Sandbox-only shim until the sky module
 * itself uses `#ifdef USE_REVERSED_DEPTH_BUFFER`.
 */
function patchDomeForReversedDepth(scene: Scene, reversed: boolean): void {
  if (!reversed) return;
  scene.traverse((o: Object3D) => {
    const m = (o as Mesh).material as ShaderMaterial | undefined;
    if (m?.isShaderMaterial && m.vertexShader.includes('gl_Position = p.xyww;')) {
      m.vertexShader = m.vertexShader.replace('gl_Position = p.xyww;', 'gl_Position = vec4(p.xy, 0.0, p.w);');
      m.needsUpdate = true;
    }
  });
}


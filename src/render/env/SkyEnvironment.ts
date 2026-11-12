import {
  BackSide,
  Color,
  CubeCamera,
  FloatType,
  FogExp2,
  HalfFloatType,
  HemisphereLight,
  Matrix3,
  Matrix4,
  Mesh,
  RGBAFormat,
  Scene,
  ShaderChunk,
  ShaderMaterial,
  SphereGeometry,
  Vector2,
  Vector3,
  Vector4,
  WebGLCubeRenderTarget,
  WebGLRenderTarget,
  DirectionalLight,
  type IUniform,
  type MeshStandardMaterial,
  type PerspectiveCamera,
  type Texture,
} from 'three';
import type { EnvState, Vec3 } from '../../core/contracts.ts';
import { brusselsUtcOffset, daysSinceJ2000, LIEGE } from '../../core/env/astro.ts';
import type { RenderContext } from '../context.ts';
import { Atmosphere, FullscreenPass } from './atmosphere.ts';
import { adaptation, moonIlluminanceRel, SUN_TOA_LUX, transmittance, visibility, type Adaptation } from './lightModel.ts';
import { EnvBaker } from './envBaker.ts';
import { createCloudNoise } from './noise.ts';
import { Precipitation, type PrecipOccluder } from './precipitation.ts';
import { ShadowRig } from './shadows.ts';
import { DOME_FRAG, DOME_VERT, ENV_FRAG, FULLSCREEN_VERT, PROBE_FRAG } from './skyShaders.ts';
import { patchWetness, type WetnessOptions } from './wetness.ts';

/** Uniforms other modules can share by reference in their own shaders / onBeforeCompile. */
export interface EnvUniforms {
  /** Seconds since creation. */
  uTime: IUniform<number>;
  uWetness: IUniform<number>;
  uRain: IUniform<number>;
  uSnow: IUniform<number>;
  /** 0..1 snow lying on the ground (`EnvState.snowCover`). */
  uSnowCover: IUniform<number>;
  /** 0 full day … 1 full night (from natural illuminance). */
  uNight: IUniform<number>;
  /** 0..1 smoothed street-light switch (for lamp warm-up). */
  uStreetLights: IUniform<number>;
  uWindowsLit: IUniform<number>;
  uSunDir: IUniform<Vector3>;
  /** Direct sun/moon light colour × intensity (scene units) after clouds. */
  uSunColor: IUniform<Color>;
  uMoonDir: IUniform<Vector3>;
  uFogColor: IUniform<Color>;
  /** Exponential fog extinction, 1/m (fogFactor = 1 - exp(-d·density)). */
  uFogDensity: IUniform<number>;
  /** Average sky radiance (≈ ambient), scene units. */
  uAmbient: IUniform<Color>;
  /** [x, z] wind, m/s. */
  uWind: IUniform<Vector2>;
  uLightning: IUniform<number>;
  uCloudCover: IUniform<number>;
  /** Current renderer.toneMappingExposure. */
  uExposure: IUniform<number>;
}

export interface SkyEnvironment {
  update(env: EnvState, dt: number): void;
  sunLight: DirectionalLight;
  /** Diffuse lightning flash (sky-coloured hemisphere light). */
  flashLight: HemisphereLight;
  uniforms: EnvUniforms;
  applyWetness(material: MeshStandardMaterial, opts?: WetnessOptions): void;
  setShadowFocus(position: Vector3 | Vec3, forward?: Vector3 | Vec3): void;
  /** Drop all temporal smoothing and rebuild the environment map on the next update (after a time/weather jump). */
  invalidate(): void;
  /**
   * Direction of the next lightning flash: the `bearing` of the `thunder` event (radians, yaw convention: 0 = north,
   * counter-clockwise positive). The app forwards it when the event arrives; without it a random direction is used.
   */
  setStrikeBearing(bearing: number): void;
  /**
   * Oriented boxes inside which rain and snow do not fall (the tram's car bodies when the camera is inside the
   * vehicle). Up to 8; `null` or `[]` clears. Values are copied: call again whenever the boxes move (every frame).
   */
  setPrecipitationOccluders(boxes: readonly PrecipOccluder[] | null): void;
  /** Debug/perf numbers. */
  readonly stats: { envUpdates: number; lastEnvMs: number; exposure: number; gain: number; lux: number; visibility: number };
  /** Dev-only hooks (perf breakdown in dev/env.ts). Not part of the stable API. */
  readonly debug: Record<string, unknown>;
  dispose(): void;
}

let fogPatched = false;
/** three's FogExp2 → physically exponential fog (Beer–Lambert): f = 1 - exp(-density · depth). */
function patchFogChunk(): void {
  if (fogPatched) return;
  fogPatched = true;
  ShaderChunk.fog_fragment = ShaderChunk.fog_fragment.replace(
    'float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );',
    'float fogFactor = 1.0 - exp( - fogDensity * vFogDepth );',
  );
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
// Mixed sodium / LED street lighting reflected by the city (Liège is largely LED since the 2020s).
const CITY_GLOW = new Color(0.9, 0.68, 0.5);
const LIEGE_ALT_M = 65;

export function createSkyEnvironment(ctx: RenderContext): SkyEnvironment {
  patchFogChunk();
  const { renderer, scene, camera, quality } = ctx;
  const quest = quality.tier === 'quest';
  const low = quest || quality.tier === 'low';

  /** Tuning overrides (dev only). */
  const dbg: { mie?: number } = {};
  const pass = new FullscreenPass();
  const atmo = new Atmosphere(pass, quest ? 128 : 256, quest ? 64 : 128);
  const noise = createCloudNoise(256);

  // ───────── shared uniforms ─────────
  const uniforms: EnvUniforms = {
    uTime: { value: 0 },
    uWetness: { value: 0 },
    uRain: { value: 0 },
    uSnow: { value: 0 },
    uSnowCover: { value: 0 },
    uNight: { value: 0 },
    uStreetLights: { value: 0 },
    uWindowsLit: { value: 0 },
    uSunDir: { value: new Vector3(0, 1, 0) },
    uSunColor: { value: new Color() },
    uMoonDir: { value: new Vector3(0, -1, 0) },
    uFogColor: { value: new Color(0.5, 0.6, 0.7) },
    uFogDensity: { value: 1e-4 },
    uAmbient: { value: new Color(0.2, 0.25, 0.3) },
    uWind: { value: new Vector2() },
    uLightning: { value: 0 },
    uCloudCover: { value: 0 },
    uExposure: { value: 1 },
  };

  const a = atmo.uniforms;
  const skyU: Record<string, IUniform> = {
    ...a,
    uSkyLUT: { value: atmo.skyLUT.texture },
    uNoise: { value: noise as Texture },
    uSunDir: uniforms.uSunDir,
    uMoonDir: uniforms.uMoonDir,
    uCamPos: { value: new Vector3() },
    uCloudCover: uniforms.uCloudCover,
    uCloudBase: { value: 1.5 },
    uCloudThick: { value: 1 },
    uCloudTau: { value: 10 },
    uCirrus: { value: 0.3 },
    uCloudOffset: { value: new Vector4() },
    uCirrusOffset: { value: new Vector2() },
    uAmbient: uniforms.uAmbient,
    uCityGlow: { value: new Color(0, 0, 0) },
    uFogMedium: { value: new Color(0.5, 0.5, 0.5) },
    uFogExcess: { value: 0 },
    uFogHeight: { value: 800 },
    uLightning: uniforms.uLightning,
    uFlashDir: { value: new Vector3(1, 0, 0) },
    uTime: uniforms.uTime,
    uStorm: { value: 0 },
    uSunVis: { value: 1 },
    uStarRot: { value: new Matrix3() },
    uStarVis: { value: 0 },
    uMoonRad: { value: 0 },
    uMoonSize: { value: 0.0045 * 1.6 }, // real angular radius × 1.6 so the phase reads at game FOVs
    uSunRad: { value: 2500 },
    uGroundRad: { value: new Color() },
  };
  // Shared sun/moon dirs: the atmosphere material set uses its own Vector3s; alias them.
  a.uSunDir.value = uniforms.uSunDir.value;
  a.uMoonDir.value = uniforms.uMoonDir.value;

  // ───────── dome ─────────
  // Quest: the dome samples a cube map refreshed one face per frame instead of evaluating clouds per pixel.
  const skyCubeRT = quest ? new WebGLCubeRenderTarget(512, { type: HalfFloatType, generateMipmaps: false }) : null;
  if (skyCubeRT) {
    skyU.uSkyCube = { value: skyCubeRT.texture };
    skyU.uCloudVis = { value: 1 };
  }
  const domeMat = new ShaderMaterial({ vertexShader: DOME_VERT, fragmentShader: DOME_FRAG, uniforms: skyU, side: BackSide, depthWrite: false, fog: false, defines: quest ? { CHEAP_CLOUDS: '', SKY_FROM_CUBE: '' } : {} });
  const dome = new Mesh(new SphereGeometry(100, 64, 32), domeMat);
  dome.name = 'env-sky';
  dome.frustumCulled = false;
  dome.renderOrder = 1e6; // after opaque geometry so hidden sky pixels are rejected by depth
  const _cp = new Vector3();
  dome.onBeforeRender = (_r, _s, cam) => {
    _cp.setFromMatrixPosition(cam.matrixWorld);
    dome.position.copy(_cp);
    dome.updateMatrixWorld();
  };
  scene.add(dome);

  // ───────── env capture (PMREM) ─────────
  const envScene = new Scene();
  const envMat = new ShaderMaterial({ vertexShader: DOME_VERT, fragmentShader: ENV_FRAG, uniforms: skyU, side: BackSide, depthWrite: false, depthTest: false, fog: false, defines: { CHEAP_CLOUDS: '' } });
  const envMesh = new Mesh(new SphereGeometry(10, 48, 24), envMat);
  envMesh.frustumCulled = false;
  envScene.add(envMesh);
  const cubeRT = skyCubeRT ?? new WebGLCubeRenderTarget(64, { type: HalfFloatType, generateMipmaps: false });
  const cubeCam = new CubeCamera(0.1, 100, cubeRT);
  cubeCam.updateMatrixWorld(true);
  let skyFace = 0;
  /** Render one face of the Quest sky cube (or all six). */
  let cubeOriented = false;
  function renderSkyFaces(all: boolean): void {
    if (!skyCubeRT) return;
    if (!cubeOriented) {
      // CubeCamera orients its six face cameras on its first update().
      cubeCam.update(renderer, envScene);
      cubeOriented = true;
      if (all) return;
    }
    const prev = renderer.getRenderTarget();
    const xr = renderer.xr.enabled;
    renderer.xr.enabled = false;
    const n = all ? 6 : 1;
    for (let k = 0; k < n; k++) {
      const face = all ? k : skyFace;
      renderer.setRenderTarget(skyCubeRT, face);
      renderer.render(envScene, cubeCam.children[face] as PerspectiveCamera);
    }
    if (!all) skyFace = (skyFace + 1) % 6;
    renderer.setRenderTarget(prev);
    renderer.xr.enabled = xr;
  }
  const baker = new EnvBaker(renderer, quest ? 32 : 64);

  // ───────── probe ─────────
  const probeRT = new WebGLRenderTarget(64, 2, { type: FloatType, format: RGBAFormat, depthBuffer: false });
  const probeMat = new ShaderMaterial({ vertexShader: FULLSCREEN_VERT, fragmentShader: PROBE_FRAG, uniforms: skyU, depthTest: false, depthWrite: false, defines: { CHEAP_CLOUDS: '' } });
  const probeBuf = new Float32Array(64 * 2 * 4);
  let probePending = false;
  let probeValid = false;
  let probeAge = 1e9;

  // ───────── lights ─────────
  const sunLight = new DirectionalLight(0xffffff, 3);
  sunLight.name = 'env-sun';
  scene.add(sunLight, sunLight.target);
  const shadow = new ShadowRig(sunLight, quality);
  const flashLight = new HemisphereLight(0xdfe6ff, 0x2a2a35, 0);
  flashLight.name = 'env-flash';
  scene.add(flashLight);

  const fog = new FogExp2(0x9fb4c8, 1e-4);
  scene.fog = fog;

  // ───────── precipitation ─────────
  const dropAmbient = { value: new Color(0.3, 0.3, 0.3) };
  const rain = new Precipitation({ kind: 'rain', maxCount: Math.round((quest ? 9000 : 26000) * quality.density), lit: !quest }, { uAmbient: dropAmbient, uLightning: uniforms.uLightning, uTime: uniforms.uTime });
  const snow = new Precipitation({ kind: 'snow', maxCount: Math.round((quest ? 5000 : 14000) * quality.density), lit: !quest, seed: 7 }, { uAmbient: dropAmbient, uLightning: uniforms.uLightning, uTime: uniforms.uTime });
  scene.add(rain.mesh, snow.mesh);

  // ───────── state ─────────
  const ad: Adaptation = { lux: 0, sceneIllum: 0, gain: 0, exposure: 1, night: 0 };
  const tSun: [number, number, number] = [1, 1, 1];
  const tMoon: [number, number, number] = [1, 1, 1];
  const camPos = new Vector3();
  const prevCam = new Vector3();
  const camVel = new Vector3();
  const lightDir = new Vector3();
  const tmpC = new Color();
  const ambientTarget = new Color(0.2, 0.25, 0.3);
  const fogTarget = new Color(0.5, 0.6, 0.7);
  const fogC = uniforms.uFogColor.value;
  const horizon = new Float32Array(64 * 3);
  const starRot4 = new Matrix4();
  const pole = new Vector3(0, Math.sin((LIEGE.lat * Math.PI) / 180), -Math.cos((LIEGE.lat * Math.PI) / 180));
  let sunCloudT = 1;
  let skyLuxEq = 0;
  let skyLuxEqTarget = 0;
  let probeGainPending = 1;
  let moonCloudT = 1;
  let sunCloudTarget = 1;
  let moonCloudTarget = 1;
  let exposure = 1;
  let first = true;
  let snap = true;
  let lastLightning = 0;
  let strikeBearing: number | undefined;
  let envAge = 1e9;
  const envKey = new Float32Array(8).fill(-99);
  const curKey = new Float32Array(8);
  const stats = { envUpdates: 0, lastEnvMs: 0, exposure: 1, gain: 1, lux: 0, visibility: 0 };
  const envMinInterval = quest ? 3.0 : low ? 1.0 : 0.5;
  const forward = new Vector3();
  const drawSize = new Vector2();

  function readProbe(sync: boolean): void {
    if (sync) {
      renderer.readRenderTargetPixels(probeRT, 0, 0, 64, 2, probeBuf);
      consumeProbe();
      return;
    }
    if (probePending) return;
    probePending = true;
    renderer
      .readRenderTargetPixelsAsync(probeRT, 0, 0, 64, 2, probeBuf)
      .then(() => {
        probePending = false;
        consumeProbe();
      })
      .catch(() => {
        probePending = false;
      });
  }

  function consumeProbe(): void {
    for (let i = 0; i < 64; i++) {
      horizon[i * 3] = probeBuf[i * 4];
      horizon[i * 3 + 1] = probeBuf[i * 4 + 1];
      horizon[i * 3 + 2] = probeBuf[i * 4 + 2];
    }
    let lumSum = 0;
    for (let i = 0; i < 64; i++) lumSum += 0.2126 * horizon[i * 3] + 0.7152 * horizon[i * 3 + 1] + 0.0722 * horizon[i * 3 + 2];
    // Mean horizon luminance → equivalent illuminance (physical lux) for eye adaptation.
    const lux = ((1.5 * Math.PI * (lumSum / 64)) / Math.max(1e-9, probeGainPending)) * SUN_TOA_LUX;
    // a NaN/Inf here would propagate into the exposure and paint the whole frame white: keep the last good values
    if (Number.isFinite(lux)) skyLuxEqTarget = lux;
    else for (let i = 0; i < horizon.length; i++) if (!Number.isFinite(horizon[i])) horizon[i] = 0;
    const o = 64 * 4;
    if (Number.isFinite(probeBuf[o]) && Number.isFinite(probeBuf[o + 1]) && Number.isFinite(probeBuf[o + 2])) ambientTarget.setRGB(probeBuf[o], probeBuf[o + 1], probeBuf[o + 2]);
    sunCloudTarget = probeBuf[o + 4];
    moonCloudTarget = probeBuf[o + 5];
    if (!Number.isFinite(sunCloudTarget)) sunCloudTarget = 1;
    if (!Number.isFinite(moonCloudTarget)) moonCloudTarget = 1;
    probeValid = true;
  }

  /** sync: bake now (first frame / jumps). Otherwise start a background bake, one mip level per frame. */
  function regenerateEnv(sync = true): void {
    const t0 = performance.now();
    if (sync) {
      if (skyCubeRT) renderSkyFaces(true);
      else cubeCam.update(renderer, envScene);
      scene.environment = baker.bakeNow(cubeRT);
    } else baker.start(skyCubeRT ? null : envScene, cubeCam);
    stats.envUpdates++;
    stats.lastEnvMs = performance.now() - t0;
    envAge = 0;
    envKey.set(curKey);
  }

  function update(env: EnvState, dt: number): void {
    if (first || snap) {
      // Converge the sky-dependent adaptation before showing anything.
      updateInner(env, 0);
      skyLuxEq = skyLuxEqTarget;
      snap = true;
    }
    updateInner(env, dt);
  }

  function updateInner(env: EnvState, dt: number): void {
    skyLuxEq = snap ? skyLuxEqTarget : Math.exp(lerp(Math.log(Math.max(1e-6, skyLuxEq)), Math.log(Math.max(1e-6, skyLuxEqTarget)), 1 - Math.exp(-dt / 1.0)));
    uniforms.uTime.value += dt;
    const time = uniforms.uTime.value;
    camera.getWorldPosition(camPos);
    if (first) prevCam.copy(camPos);
    if (dt > 0) {
      const vx = (camPos.x - prevCam.x) / dt;
      const vy = (camPos.y - prevCam.y) / dt;
      const vz = (camPos.z - prevCam.z) / dt;
      const k = 1 - Math.exp(-dt / 0.15);
      if (vx * vx + vy * vy + vz * vz < 120 * 120) camVel.set(lerp(camVel.x, vx, k), lerp(camVel.y, vy, k), lerp(camVel.z, vz, k));
    }
    prevCam.copy(camPos);
    const fast = snap ? 1 : 1 - Math.exp(-dt / 0.6);
    const slow = snap ? 1 : 1 - Math.exp(-dt / 1.5);

    // Sun / moon.
    uniforms.uSunDir.value.set(env.sunDir[0], env.sunDir[1], env.sunDir[2]);
    uniforms.uMoonDir.value.set(env.moonDir[0], env.moonDir[1], env.moonDir[2]);
    adaptation(env, ad, skyLuxEq);
    const gain = ad.gain;
    const humidity = Math.max(env.fog, env.rain * 0.7, env.cloudCover * 0.35, env.snow * 0.6);
    // uMieScale × 3.996e-3/km × 1.2 km ≈ aerosol optical depth: ≈ 0.1 on a clear day in a Belgian city.
    const mie = dbg.mie ?? 15 + 25 * humidity;
    const rebuilt = atmo.ensureStatic(renderer, mie, first);
    const camH = (camPos.y + LIEGE_ALT_M) / 1000;
    a.uCamH.value = Math.max(0.01, camH);
    a.uSunE.value = gain;
    const moonUp = env.moonDir[1] > -0.05;
    a.uMoonE.value = moonUp ? gain * moonIlluminanceRel(env.moonPhase) : 0;
    (skyU.uCamPos.value as Vector3).copy(camPos);
    // Physical disc radiance would be ~2000 scene units at night (a blown-out dot); like the eye's local
    // adaptation, cap it so the maria stay readable while it still reads as the brightest thing in the sky.
    skyU.uMoonRad.value = Math.min((gain * 2 * moonIlluminanceRel(1)) / (Math.PI * 0.0045 * 0.0045), 2.6 / Math.max(1, exposure));
    skyU.uStarVis.value = env.sunElevation < 0.02 ? 1 : 0;

    // Star field rotation (sidereal).
    const utc = env.timeOfDay - brusselsUtcOffset(2026, env.dayOfYear, env.timeOfDay);
    const d = daysSinceJ2000(2026, env.dayOfYear, utc);
    const lst = ((18.697374558 + 24.06570982441908 * d) % 24) * (Math.PI / 12) + (LIEGE.lon * Math.PI) / 180;
    starRot4.makeRotationAxis(pole, lst);
    (skyU.uStarRot.value as Matrix3).setFromMatrix4(starRot4);

    // Clouds.
    const c = env.cloudCover;
    const storm = smoothstep(0.6, 1.0, env.rain) * c;
    uniforms.uCloudCover.value = c;
    skyU.uCloudBase.value = env.fog > 0.6 ? 0.45 : lerp(1.5, 0.8, smoothstep(0.55, 1.0, c)) - 0.25 * storm;
    skyU.uCloudThick.value = lerp(0.5, 2.5, smoothstep(0.2, 1.0, c)) + storm;
    skyU.uCloudTau.value = lerp(22, 30, c) * (1 + 2.5 * storm + 0.8 * env.rain);
    skyU.uStorm.value = storm;
    const dayHash = Math.abs(Math.sin(env.dayOfYear * 12.9898) * 43758.5453) % 1;
    skyU.uCirrus.value = (0.08 + 0.5 * dayHash * dayHash) * (1 - smoothstep(0.55, 0.9, c));
    const off = skyU.uCloudOffset.value as Vector4;
    off.x -= env.wind[0] * 0.0028 * dt;
    off.y -= env.wind[1] * 0.0028 * dt;
    off.z -= env.wind[0] * 0.0034 * dt + 0.0008 * dt;
    off.w -= env.wind[1] * 0.0034 * dt + 0.0005 * dt;
    const coff = skyU.uCirrusOffset.value as Vector2;
    coff.x -= env.wind[0] * 0.006 * dt;
    coff.y -= env.wind[1] * 0.006 * dt;

    // Street lights / city glow.
    uniforms.uStreetLights.value = lerp(uniforms.uStreetLights.value, env.streetLights ? 1 : 0, snap ? 1 : 1 - Math.exp(-dt / 2));
    uniforms.uWindowsLit.value = env.windowsLit;
    const glowLux = 0.08 * (1 + 5 * c + 3 * env.fog) * (0.15 + 0.85 * uniforms.uStreetLights.value);
    const glowRad = ((gain * glowLux) / SUN_TOA_LUX / Math.PI) * 1.4;
    (skyU.uCityGlow.value as Color).copy(CITY_GLOW).multiplyScalar(glowRad);

    // Fog.
    const vis = visibility(env);
    const sigma = 3 / vis;
    stats.visibility = vis;
    uniforms.uFogDensity.value = sigma;
    skyU.uFogExcess.value = Math.max(0, sigma - 3 / 30000);
    skyU.uFogHeight.value = env.fog > 0.6 ? lerp(600, 220, smoothstep(0.6, 1, env.fog)) : 1200;
    const amb = uniforms.uAmbient.value;
    const ambLum = Math.max(1e-6, amb.r * 0.2126 + amb.g * 0.7152 + amb.b * 0.0722);
    const fogMed = skyU.uFogMedium.value as Color;
    fogMed.setRGB(amb.r / ambLum, amb.g / ambLum, amb.b / ambLum).lerp(tmpC.setRGB(1, 1, 1), 0.55);
    fogMed.multiplyScalar((ad.sceneIllum / Math.PI) * 0.75).add(tmpC.copy(skyU.uCityGlow.value as Color).multiplyScalar(1 + 3 * env.fog));

    // Lightning.
    if (env.lightning > 0 && lastLightning === 0) {
      // yaw convention (0 = -Z, CCW positive): forward = (-sin, -cos); same bearing as the thunder event.
      const ang = strikeBearing ?? Math.random() * Math.PI * 2;
      strikeBearing = undefined;
      (skyU.uFlashDir.value as Vector3).set(-Math.sin(ang), 0.3, -Math.cos(ang)).normalize();
    }
    lastLightning = env.lightning;
    uniforms.uLightning.value = env.lightning;
    flashLight.intensity = env.lightning * 3.5;

    // Sky-view LUT and probe.
    atmo.renderSkyView(renderer);
    probeAge += dt;
    if (first || snap || rebuilt) {
      pass.render(renderer, probeMat, probeRT);
      probeGainPending = gain;
      readProbe(true);
      probeAge = 0;
    } else if (probeAge > (quest ? 0.25 : 0.1) && !probePending) {
      pass.render(renderer, probeMat, probeRT);
      probeGainPending = gain;
      readProbe(false);
      probeAge = 0;
    }
    if (probeValid) {
      amb.lerp(ambientTarget, fast);
      sunCloudT = lerp(sunCloudT, sunCloudTarget, fast);
      skyU.uSunVis.value = sunCloudT;
      moonCloudT = lerp(moonCloudT, moonCloudTarget, fast);
      // Fog colour = horizon colour in the camera's viewing azimuth.
      camera.getWorldDirection(forward);
      let az = Math.atan2(forward.x, -forward.z);
      if (az < 0) az += Math.PI * 2;
      const f = (az / (Math.PI * 2)) * 64 - 0.5;
      const i0 = (Math.floor(f) + 64) % 64;
      const i1 = (i0 + 1) % 64;
      const t = f - Math.floor(f);
      fogTarget.setRGB(lerp(horizon[i0 * 3], horizon[i1 * 3], t), lerp(horizon[i0 * 3 + 1], horizon[i1 * 3 + 1], t), lerp(horizon[i0 * 3 + 2], horizon[i1 * 3 + 2], t));
      fogC.lerp(fogTarget, snap ? 1 : 1 - Math.exp(-dt / 0.3));
    }
    if (scene.fog && (scene.fog as FogExp2).isFogExp2) {
      (scene.fog as FogExp2).color.copy(fogC);
      (scene.fog as FogExp2).density = sigma;
    }

    // Direct light: sun by day, moon at night (switch while both are ~0 to avoid a visible jump).
    const sunUp = env.sunElevation > -0.012;
    const mieNow = atmo.uniforms.uMieScale.value;
    transmittance(Math.max(0.01, camH), env.sunDir, mieNow, tSun);
    let r: number, g: number, b: number, inten: number;
    if (sunUp || !moonUp) {
      lightDir.copy(uniforms.uSunDir.value);
      const horizonFade = smoothstep(-0.012, 0.02, env.sunElevation);
      inten = gain * horizonFade * sunCloudT;
      r = tSun[0];
      g = tSun[1];
      b = tSun[2];
    } else {
      transmittance(Math.max(0.01, camH), env.moonDir, mieNow, tMoon);
      lightDir.copy(uniforms.uMoonDir.value);
      const fadeIn = smoothstep(-0.02, -0.1, env.sunElevation) * smoothstep(-0.02, 0.05, env.moonDir[1]);
      inten = gain * moonIlluminanceRel(env.moonPhase) * fadeIn * moonCloudT;
      // Slight blue shift: what a dark-adapted eye / night photo shows.
      r = tMoon[0] * 0.78;
      g = tMoon[1] * 0.88;
      b = tMoon[2] * 1.05;
    }
    const lum = Math.max(1e-6, 0.2126 * r + 0.7152 * g + 0.0722 * b);
    sunLight.color.setRGB(r / lum, g / lum, b / lum);
    sunLight.intensity = inten * lum;
    uniforms.uSunColor.value.copy(sunLight.color).multiplyScalar(sunLight.intensity);
    if (lightDir.y < 0.02) lightDir.y = 0.02;
    lightDir.normalize();
    shadow.update(lightDir);
    // Ground radiance for the lower half of the environment map.
    (skyU.uGroundRad.value as Color)
      .copy(sunLight.color)
      .multiplyScalar((sunLight.intensity * Math.max(0, lightDir.y)) / Math.PI)
      .add(tmpC.copy(amb).multiplyScalar(1.0))
      .multiplyScalar(0.11);

    // Exposure.
    if (Number.isFinite(ad.exposure)) exposure = lerp(exposure, ad.exposure, slow);
    if (!Number.isFinite(exposure)) exposure = 1;
    renderer.toneMappingExposure = exposure;
    uniforms.uExposure.value = exposure;
    uniforms.uNight.value = ad.night;
    stats.exposure = exposure;
    stats.gain = gain;
    stats.lux = ad.lux;

    // Wet ground / snow.
    uniforms.uWetness.value = env.wetness;
    uniforms.uRain.value = env.rain;
    uniforms.uSnow.value = env.snow;
    uniforms.uSnowCover.value = env.snowCover;
    uniforms.uWind.value.set(env.wind[0], env.wind[1]);

    // Precipitation.
    renderer.getDrawingBufferSize(drawSize);
    dropAmbient.value.copy(amb).multiplyScalar(1.6).add(tmpC.copy(sunLight.color).multiplyScalar(sunLight.intensity * 0.05));
    rain.update(dt, env.rain * (0.15 + 0.85 * env.rain), camPos, camVel, env.wind, drawSize.y, lerp(4.5, 7.5, env.rain));
    snow.update(dt, env.snow, camPos, camVel, env.wind, drawSize.y, 1.1);

    // Environment map (throttled, keyed on what changes lighting).
    envAge += dt;
    curKey[0] = env.sunDir[0];
    curKey[1] = env.sunDir[1];
    curKey[2] = env.sunDir[2];
    curKey[3] = c;
    curKey[4] = Math.log(Math.max(1e-6, amb.r + amb.g + amb.b));
    curKey[5] = env.fog;
    curKey[6] = Math.log(Math.max(1e-6, sunLight.intensity + 1e-3));
    curKey[7] = env.rain;
    const dSun = Math.hypot(curKey[0] - envKey[0], curKey[1] - envKey[1], curKey[2] - envKey[2]);
    const changed = dSun > 0.008 || Math.abs(curKey[3] - envKey[3]) > 0.02 || Math.abs(curKey[4] - envKey[4]) > 0.06 || Math.abs(curKey[5] - envKey[5]) > 0.03 || Math.abs(curKey[6] - envKey[6]) > 0.08 || Math.abs(curKey[7] - envKey[7]) > 0.05;
    if (skyCubeRT) {
      renderSkyFaces(first || snap);
      skyU.uCloudVis.value = sunCloudT;
    }
    const baked = baker.tick();
    if (baked) scene.environment = baked;
    if (first || snap) regenerateEnv(true);
    else if (!baker.busy && ((changed && envAge >= envMinInterval) || envAge > 20)) regenerateEnv(false);

    first = false;
    snap = false;
  }

  function setShadowFocus(position: Vector3 | Vec3, fwd?: Vector3 | Vec3): void {
    if (Array.isArray(position)) shadow.focus.set(position[0], position[1], position[2]);
    else shadow.focus.copy(position as Vector3);
    if (fwd) {
      if (Array.isArray(fwd)) shadow.forward.set(fwd[0], 0, fwd[2]);
      else shadow.forward.set((fwd as Vector3).x, 0, (fwd as Vector3).z);
      if (shadow.forward.lengthSq() < 1e-8) shadow.forward.set(0, 0, -1);
      shadow.forward.normalize();
    }
  }

  /** Dev-only hooks (sandbox perf breakdown, tuning). */
  const debug = {
    atmo,
    probeRT,
    renderer,
    dbg,
    regenerateEnv,
    /** One worst-case slice of a background bake (lod 1). */
    envStart: () => baker.start(envScene, cubeCam),
    envTick: () => baker.tick(),
    capture: () => cubeCam.update(renderer, envScene),
    envSlice: () => {
      baker.start(envScene, cubeCam);
      baker.tick();
      baker.tick();
    },
    renderSky: () => atmo.renderSkyView(renderer),
    renderProbe: () => pass.render(renderer, probeMat, probeRT),
    dome,
  };
  return {
    update,
    sunLight,
    flashLight,
    uniforms,
    stats,
    debug,
    applyWetness: (m, o) => patchWetness(m, uniforms, o),
    setShadowFocus,
    invalidate: () => {
      snap = true;
    },
    setStrikeBearing: (b) => {
      strikeBearing = b;
    },
    setPrecipitationOccluders(boxes) {
      rain.setOccluders(boxes);
      snow.setOccluders(boxes);
    },
    dispose() {
      scene.remove(dome, sunLight, sunLight.target, flashLight, rain.mesh, snow.mesh);
      if (scene.environment === baker.texture) scene.environment = null;
      if (scene.fog === fog) scene.fog = null;
      dome.geometry.dispose();
      domeMat.dispose();
      envMesh.geometry.dispose();
      envMat.dispose();
      probeMat.dispose();
      probeRT.dispose();
      cubeRT.dispose();
      baker.dispose();
      atmo.dispose();
      pass.dispose();
      noise.dispose();
      rain.dispose();
      snow.dispose();
      sunLight.dispose();
      flashLight.dispose();
    },
  };
}

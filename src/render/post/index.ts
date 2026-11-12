/**
 * Post-processing for the desktop tiers (never on 'quest', never in WebXR): one HDR (half-float) multisampled scene
 * render, then a single merged effect pass
 *
 *     scene (MSAA ×4/×2, alpha-to-coverage foliage) ─▶ normals from depth (½ res) ─▶ SSAO (½ res, depth-aware upsample)
 *       ─▶ bloom (mipmap blur, threshold follows exposure) ─▶ exposure × ACES filmic (same curve as three's)
 *       ─▶ colour grade (saturation / contrast / white balance) ─▶ vignette ─▶ dither ─▶ sRGB
 *
 * built on the `postprocessing` package (EffectComposer merges every effect into one fullscreen pass).
 *
 * Tone mapping / exposure: the sky module (src/render/env) owns exposure and writes `renderer.toneMappingExposure`
 * every frame. Without post-processing three applies ACES + that exposure in every material; with it the scene is
 * rendered into a linear HDR target (three disables tone mapping for render targets) and `GradeEffect` applies the
 * identical ACES curve with the same exposure, read from the renderer each frame. So both paths look the same and the
 * sky's adaptation keeps working.
 *
 * Emissive conventions (docs/ARCHITECTURE.md): lamp heads ≈ 40, lit windows ≈ 1.2 × windowsLit, signs/displays 2–6,
 * tram headlights 14–20, sunlit white ≈ 0.8 (scene units, before exposure). The bloom threshold is expressed in
 * *exposed* luminance (`bloomThreshold / exposure`), so at noon (exposure 1) only specular glints and the sun bloom,
 * while at night (exposure ≈ 2.6) lamps, signals, headlights and — faintly — lit windows glow.
 *
 * Ambient occlusion: the `postprocessing` SSAO needs view-space normals. A NormalPass would re-render the whole scene
 * with an override material (double the draw calls, and alpha-tested foliage would become solid cards), so normals are
 * reconstructed from the depth buffer instead (`DepthNormalPass`, best-of-two-neighbours differences, ½ resolution).
 * AO fades out with distance (street scale: contact shadows under kerbs, shelters, trees, between façades) and is
 * attenuated on bright pixels (luminance influence) so sunlit surfaces do not look dirty.
 */
import {
  BlendFunction,
  BloomEffect,
  Effect,
  EffectComposer,
  EffectPass,
  Pass,
  RenderPass,
  SSAOEffect,
  VignetteEffect,
} from 'postprocessing';
import {
  BasicDepthPacking,
  Color,
  HalfFloatType,
  Matrix4,
  NoBlending,
  type PerspectiveCamera,
  type Scene,
  ShaderMaterial,
  type Texture,
  Uniform,
  Vector2,
  Vector3,
  type WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import type { QualitySettings } from '../../core/contracts.ts';

export interface PostOptions {
  /** MSAA samples of the scene buffer (0 = off). Default: 4 on high/ultra, 4 on medium. */
  msaa?: number;
  ao?: boolean;
  bloom?: boolean;
}

export interface PostProcessing {
  readonly enabled: boolean;
  /** Render the scene through the chain to the screen. */
  render(dt: number): void;
  /** CSS size; the drawing-buffer size follows renderer.getPixelRatio(). */
  setSize(width: number, height: number): void;
  /** Call after the camera's projection changed (fov / near / far). Cheap. */
  cameraChanged(): void;
  setCamera(camera: PerspectiveCamera): void;
  /** Live tuning (dev overlay / tests). */
  readonly params: GradeParams & { bloomThreshold: number; bloomIntensity: number; glareThreshold: number; glareIntensity: number; aoIntensity: number; night: number; bloomGain: number; legacy: boolean };
  setAoEnabled(on: boolean): void;
  setBloomEnabled(on: boolean): void;
  /** Effective per-frame values (scene units), for traces. */
  readonly stats: { bloomThreshold: number; bloomIntensity: number; glareThreshold: number; glareIntensity: number };
  readonly composer: EffectComposer;
  dispose(): void;
}

export interface GradeParams {
  saturation: number;
  contrast: number;
  /** Multiplier on the white balance (applied before tone mapping). */
  whiteBalance: Color;
}

// ───────────────────────────── depth → view-space normals ─────────────────────────────

const NORMAL_FRAG = /* glsl */ `
#include <packing>
uniform highp sampler2D depthBuffer;
uniform mat4 projInv;
uniform vec2 texel;
varying vec2 vUv;
vec3 viewPos(vec2 uv) {
  float d = texture2D(depthBuffer, uv).r;
  vec4 p = projInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
void main() {
  float d = texture2D(depthBuffer, vUv).r;
  if (d >= 1.0) { gl_FragColor = vec4(0.5, 0.5, 1.0, 1.0); return; }
  vec3 c = viewPos(vUv);
  vec3 l = viewPos(vUv - vec2(texel.x, 0.0));
  vec3 r = viewPos(vUv + vec2(texel.x, 0.0));
  vec3 b = viewPos(vUv - vec2(0.0, texel.y));
  vec3 t = viewPos(vUv + vec2(0.0, texel.y));
  // take the neighbour on the same surface (smallest depth jump) on each axis: no halos at silhouettes
  vec3 dx = abs(l.z - c.z) < abs(r.z - c.z) ? c - l : r - c;
  vec3 dy = abs(b.z - c.z) < abs(t.z - c.z) ? c - b : t - c;
  vec3 n = normalize(cross(dx, dy));
  if (any(isnan(n))) n = vec3(0.0, 0.0, 1.0);
  gl_FragColor = vec4(packNormalToRGB(n), 1.0);
}
`;
const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 1.0, 1.0); }
`;

class DepthNormalPass extends Pass {
  readonly target: WebGLRenderTarget;
  private readonly mat: ShaderMaterial;
  private readonly scale: number;
  cam: PerspectiveCamera;

  constructor(camera: PerspectiveCamera, scale: number) {
    super('DepthNormalPass');
    this.cam = camera;
    this.scale = scale;
    this.needsSwap = false;
    this.needsDepthTexture = true;
    this.target = new WebGLRenderTarget(1, 1, { depthBuffer: false });
    this.target.texture.name = 'Post.DepthNormals';
    this.mat = new ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: NORMAL_FRAG,
      uniforms: { depthBuffer: new Uniform<Texture | null>(null), projInv: new Uniform(new Matrix4()), texel: new Uniform(new Vector2()) },
      depthTest: false,
      depthWrite: false,
      blending: NoBlending,
      toneMapped: false,
    });
    this.fullscreenMaterial = this.mat;
  }

  override setDepthTexture(depthTexture: Texture, _packing = BasicDepthPacking): void {
    this.mat.uniforms.depthBuffer.value = depthTexture;
  }

  override render(renderer: WebGLRenderer): void {
    (this.mat.uniforms.projInv.value as Matrix4).copy(this.cam.projectionMatrixInverse);
    renderer.setRenderTarget(this.target);
    renderer.render(this.scene, this.camera);
  }

  override setSize(width: number, height: number): void {
    const w = Math.max(1, Math.round(width * this.scale));
    const h = Math.max(1, Math.round(height * this.scale));
    this.target.setSize(w, h);
    // sample the full-resolution depth at the low-res pixel footprint
    (this.mat.uniforms.texel.value as Vector2).set(1 / w, 1 / h);
  }

  override dispose(): void {
    this.target.dispose();
    this.mat.dispose();
    super.dispose();
  }
}

// ───────────────────────────── exposure + ACES + grade ─────────────────────────────

const GRADE_FRAG = /* glsl */ `
uniform float exposure;
uniform float saturation;
uniform float contrast;
uniform vec3 whiteBalance;
// three.js ACESFilmicToneMapping (r15x+), identical constants, so the post path matches the forward path.
vec3 ltRRTAndODTFit(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}
vec3 ltACES(vec3 color) {
  const mat3 ACESInputMat = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 ACESOutputMat = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  color *= exposure / 0.6;
  color = ACESInputMat * color;
  color = ltRRTAndODTFit(color);
  color = ACESOutputMat * color;
  return clamp(color, 0.0, 1.0);
}
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 c = inputColor.rgb;
  // NaN / Inf / negative guard: one bad pixel must never turn the frame white
  // NaN → black pixel, ±Inf → clamped (white): a single bad pixel stays a single pixel
  if (any(isnan(c))) c = vec3(0.0);
  c = clamp(c, vec3(0.0), vec3(6.0e4)) * whiteBalance;
  c = ltACES(c);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = max(mix(vec3(l), c, saturation), 0.0);
  // gentle contrast around display mid-grey, in a perceptual (sqrt) domain
  vec3 p = sqrt(c);
  p = clamp((p - 0.45) * contrast + 0.45, 0.0, 1.0);
  outputColor = vec4(p * p, inputColor.a);
}
`;

class GradeEffect extends Effect {
  constructor() {
    super('GradeEffect', GRADE_FRAG, {
      blendFunction: BlendFunction.SRC,
      uniforms: new Map<string, Uniform>([
        ['exposure', new Uniform(1)],
        ['saturation', new Uniform(1.06)],
        ['contrast', new Uniform(1.04)],
        ['whiteBalance', new Uniform(new Vector3(1, 1, 1))],
      ]),
    });
  }
}

/** Bloom threshold in exposed luminance units. */
const BLOOM_THRESHOLD = 2.4;

export function createPostProcessing(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera, quality: QualitySettings, o: PostOptions = {}): PostProcessing {
  const tier = quality.tier;
  const msaa = o.msaa ?? (tier === 'medium' ? 4 : 4);
  const wantAo = (o.ao ?? (tier === 'high' || tier === 'ultra')) && quality.postProcessing;
  const wantBloom = o.bloom ?? true;

  const composer = new EffectComposer(renderer, { frameBufferType: HalfFloatType, multisampling: Math.min(msaa, renderer.capabilities.maxSamples) });
  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  let normals: DepthNormalPass | null = null;
  let ssao: SSAOEffect | null = null;
  if (wantAo) {
    normals = new DepthNormalPass(camera, tier === 'ultra' ? 1 : 0.5);
    composer.addPass(normals);
    ssao = new SSAOEffect(camera, normals.target.texture, {
      blendFunction: BlendFunction.MULTIPLY,
      samples: tier === 'ultra' ? 16 : 11,
      rings: 7,
      worldDistanceThreshold: 90,
      worldDistanceFalloff: 30,
      worldProximityThreshold: 0.9,
      worldProximityFalloff: 0.5,
      luminanceInfluence: 0.55,
      minRadiusScale: 0.25,
      radius: 0.07,
      intensity: 1.7,
      bias: 0.035,
      fade: 0.025,
      resolutionScale: tier === 'ultra' ? 1 : 0.5,
      depthAwareUpsampling: true,
    });
  }

  // The SSAO sampling radius is a #define derived from the render height (RADIUS_SQ): every dynamic-resolution step
  // recompiled the SSAO program (a 50–150 ms hitch in play). Make it a uniform: one program for every resolution.
  if (ssao) {
    const m = ssao.ssaoMaterial as unknown as ShaderMaterial & { r: number; resolution: Vector2; updateRadius(): void };
    const uR = new Uniform(1);
    m.uniforms.uRadiusSq = uR;
    if (m.fragmentShader.includes('RADIUS_SQ')) {
      m.fragmentShader = m.fragmentShader.replace(/RADIUS_SQ/g, 'uRadiusSq').replace('#include <common>', '#include <common>\nuniform float uRadiusSq;');
      m.updateRadius = function () {
        const r = this.r * this.resolution.height;
        uR.value = r * r;
      };
      m.updateRadius();
      m.needsUpdate = true;
    } else console.warn('[post] SSAO shader changed: radius stays a define');
  }

  const bloom = new BloomEffect({
    mipmapBlur: true,
    luminanceThreshold: BLOOM_THRESHOLD,
    luminanceSmoothing: 0.35,
    intensity: 0.75,
    radius: 0.72,
    levels: tier === 'medium' ? 5 : 7,
  });
  bloom.blendMode.blendFunction = wantBloom ? BlendFunction.ADD : BlendFunction.SKIP;
  // Glare: a second, tight bloom on the really hot sources only (lamp heads, head- and tail-lamps, signals; threshold
  // ≈ 10 in exposed luminance, far above lit windows ≈ 1–3): a small bright halo that swallows the lamp's flat shape,
  // the way a camera / the eye sees a headlamp at night, instead of a sharp white slab. 4 mip levels, little radius.
  const glare = new BloomEffect({ mipmapBlur: true, luminanceThreshold: 8, luminanceSmoothing: 6, intensity: 0.75, radius: 0.36, levels: 4 });
  glare.blendMode.blendFunction = wantBloom ? BlendFunction.ADD : BlendFunction.SKIP;
  // Sanitise the bloom input: the mipmap blur spreads a single NaN / Inf texel over most of the frame (a NaN + anything
  // is NaN), so one bad fragment (MSAA-extrapolated varyings, a specular singularity) would blank the picture. NaN → 0,
  // negatives → 0, and a firefly clamp in scene units (lamp heads are ≈ 40, headlamps ≈ 20; 4000 still saturates).
  for (const b of [bloom, glare]) {
    const lm = b.luminanceMaterial;
    const src = lm.fragmentShader;
    const needle = 'vec4 texel=texture2D(inputBuffer,vUv);';
    if (src.includes(needle)) {
      lm.fragmentShader = src.replace(needle, `${needle}if(any(isnan(texel))||any(isinf(texel)))texel=vec4(0.0);texel=clamp(texel,vec4(0.0),vec4(4000.0));`);
      lm.needsUpdate = true;
    } else console.warn('[post] bloom luminance shader changed: input not sanitised');
  }

  const grade = new GradeEffect();
  const vignette = new VignetteEffect({ offset: 0.28, darkness: 0.42 });

  const effects: Effect[] = [];
  if (ssao) effects.push(ssao);
  effects.push(bloom, glare, grade, vignette);
  const effectPass = new EffectPass(camera, ...effects);
  effectPass.dithering = true;
  composer.addPass(effectPass);

  const params = {
    saturation: 1.06,
    contrast: 1.04,
    whiteBalance: new Color(1, 1, 1),
    bloomThreshold: BLOOM_THRESHOLD,
    bloomIntensity: 0.75,
    glareThreshold: 10,
    /** 0 by day … 1 at night (set every frame by the app from the environment). */
    night: 1,
    /** User setting: 0 off, 1 normal. */
    bloomGain: 1,
    /** Dev comparison only: the previous exposure-driven bloom that also bloomed by day (flashing rail glints). */
    legacy: false,
    glareIntensity: 0.75,
    aoIntensity: 1.7,
  };
  const gU = grade.uniforms;
  const stats = { bloomThreshold: 0, bloomIntensity: 0, glareThreshold: 0, glareIntensity: 0 };
  let cam = camera;
  let lastProj = '';
  let bloomLive = true;
  for (const b of [bloom, glare]) {
    const upd = b.update.bind(b);
    b.update = (r, i, d) => {
      if (bloomLive) upd(r, i, d);
    };
  }

  const post: PostProcessing = {
    enabled: true,
    composer,
    params,
    stats,
    render(dt) {
      const exposure = Number.isFinite(renderer.toneMappingExposure) ? renderer.toneMappingExposure : 1;
      gU.get('exposure')!.value = exposure;
      gU.get('saturation')!.value = params.saturation;
      gU.get('contrast')!.value = params.contrast;
      (gU.get('whiteBalance')!.value as Vector3).set(params.whiteBalance.r, params.whiteBalance.g, params.whiteBalance.b);
      // Bloom and glare are for light SOURCES in the dark (lamps, signals, head/tail lamps, lit displays). By day the only
      // pixels above any threshold are specular glints (rails, wet road, glass, car paint) and they flared as flashes
      // while driving, so both fade out completely with daylight: `params.night` (0 day … 1 night) comes from the
      // environment (the app sets it from the scene's darkness), × the user's setting `params.bloomGain` (0 = off).
      const night = params.legacy ? Math.min(1, Math.max(0, (exposure - 1.05) / 1.4)) : Math.min(1, Math.max(0, params.night));
      const w = (params.legacy ? 0.32 + 0.68 * night : night * night * (3 - 2 * night)) * Math.max(0, params.bloomGain);
      bloom.luminanceMaterial.threshold = (params.bloomThreshold * (1 + 1.6 * (1 - night))) / Math.max(0.2, exposure);
      bloom.intensity = params.bloomIntensity * w;
      // glare threshold in exposed units (≈ 10): only lamps and headlamps
      glare.luminanceMaterial.threshold = params.glareThreshold / Math.max(0.2, exposure);
      glare.luminanceMaterial.smoothing = (params.glareThreshold * 0.8) / Math.max(0.2, exposure);
      glare.intensity = params.glareIntensity * w;
      // at intensity 0 the luminance and blur passes are skipped (see the update wrappers): free by day
      bloomLive = w > 0.002;
      stats.bloomThreshold = bloom.luminanceMaterial.threshold;
      stats.bloomIntensity = bloom.intensity;
      stats.glareThreshold = glare.luminanceMaterial.threshold;
      stats.glareIntensity = glare.intensity;
      if (ssao) ssao.intensity = params.aoIntensity;
      // projection changes (zoom, dynamic near plane) must reach the AO material
      const e = cam.projectionMatrix.elements;
      const key = `${e[0]}|${e[5]}|${e[10]}|${e[14]}`;
      if (key !== lastProj) {
        lastProj = key;
        post.cameraChanged();
      }
      composer.render(dt);
    },
    setSize(w, h) {
      composer.setSize(w, h, false);
    },
    cameraChanged() {
      // (typings only list the deprecated alias adoptCameraSettings)
      (ssao?.ssaoMaterial as unknown as { copyCameraSettings(c: PerspectiveCamera): void } | undefined)?.copyCameraSettings(cam);
    },
    setCamera(c) {
      cam = c;
      renderPass.mainCamera = c;
      effectPass.mainCamera = c;
      if (normals) normals.cam = c;
      if (ssao) ssao.mainCamera = c;
      lastProj = '';
    },
    setAoEnabled(on) {
      if (!ssao || !normals) return;
      ssao.blendMode.blendFunction = on ? BlendFunction.MULTIPLY : BlendFunction.SKIP;
      normals.enabled = on;
    },
    setBloomEnabled(on) {
      bloom.blendMode.blendFunction = on ? BlendFunction.ADD : BlendFunction.SKIP;
      glare.blendMode.blendFunction = on ? BlendFunction.ADD : BlendFunction.SKIP;
    },
    dispose() {
      composer.dispose();
    },
  };
  return post;
}

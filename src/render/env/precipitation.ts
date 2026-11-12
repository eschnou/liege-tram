import {
  Color,
  Matrix4,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  NormalBlending,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
  Vector3,
  type IUniform,
} from 'three';

const VERT = /* glsl */ `
#include <common>
#ifdef LIT
#include <lights_pars_begin>
#endif
attribute vec4 aSeed;
uniform vec3 uBox;
uniform vec3 uFall;
uniform vec3 uCam;
uniform vec3 uVelRel;
uniform float uShutter;
uniform float uWidth;
uniform float uViewportH;
uniform float uTime;
uniform vec3 uAmbient;
uniform float uLightning;
// Occluders: oriented boxes (world → box-local matrices, half extents) inside which nothing falls, e.g. the tram's
// car bodies while the camera is in the cab or the saloon (the windscreen-drops effect shows the rain there).
#define MAX_OCC 8
uniform int uOccN;
uniform mat4 uOcc[MAX_OCC];
uniform vec3 uOccHalf[MAX_OCC];
varying float vAlpha;
varying vec2 vQuad;
varying vec3 vLight;
void main() {
  vec3 rel = fract((aSeed.xyz * uBox + uFall - uCam) / uBox) - 0.5;
  vec3 wp = uCam + rel * uBox + vec3(0.0, uBox.y * 0.22, 0.0);
#ifdef SNOW
  float ph = aSeed.w * 6.2831;
  wp.x += sin(uTime * (0.9 + aSeed.w) + ph) * 0.35;
  wp.z += cos(uTime * (0.7 + aSeed.w * 0.8) + ph * 1.7) * 0.35;
#endif
  vec3 tail = wp - uVelRel * uShutter * (0.6 + 0.8 * aSeed.w);
  for (int i = 0; i < MAX_OCC; i++) {
    if (i >= uOccN) break;
    vec3 lh = (uOcc[i] * vec4(wp, 1.0)).xyz;
    vec3 lt = (uOcc[i] * vec4(tail, 1.0)).xyz;
    if (all(lessThan(abs(lh), uOccHalf[i])) || all(lessThan(abs(lt), uOccHalf[i]))) {
      gl_Position = vec4(0.0, 0.0, 2.0, 1.0); vAlpha = 0.0; vLight = vec3(0.0); return;
    }
  }
  vec4 vh = viewMatrix * vec4(wp, 1.0);
  vec4 vt = viewMatrix * vec4(tail, 1.0);
  vQuad = position.xy;
  if (vh.z > -0.35 || vt.z > -0.35) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); vAlpha = 0.0; vLight = vec3(0.0); return; }
  vec4 v = mix(vh, vt, position.y);
  vec2 sh = vh.xy / -vh.z;
  vec2 st = vt.xy / -vt.z;
  vec2 sd = sh - st;
  float sl = length(sd);
  vec2 dirS = sl > 1e-6 ? sd / sl : vec2(0.0, 1.0);
  vec2 perp = vec2(-dirS.y, dirS.x);
  float px = 2.0 * -v.z / (projectionMatrix[1][1] * uViewportH);
  float w = max(uWidth, px * 1.3);
  v.xy += perp * position.x * w * 0.5;
  // A streak shorter than its width becomes a round blob of that width.
  v.xy += dirS * (position.y - 0.5) * max(0.0, w - sl * -v.z) * -1.0;
  gl_Position = projectionMatrix * v;
  float d = length(vh.xyz);
  float edge = 1.0 - smoothstep(0.32, 0.5, max(max(abs(rel.x), abs(rel.z)), abs(rel.y) * 0.9));
  float lenPx = sl / (2.0 / (projectionMatrix[1][1] * uViewportH));
  vAlpha = max(uWidth / w, 0.35) * edge * smoothstep(0.35, 1.2, d) * clamp(6.0 / max(lenPx * (uWidth / w), 1.0) + 0.25, 0.25, 1.0);
  vec3 light = uAmbient + vec3(0.8, 0.85, 1.0) * uLightning * 2.0;
#if defined(LIT) && NUM_POINT_LIGHTS > 0
  for (int i = 0; i < NUM_POINT_LIGHTS; i++) {
    vec3 L = pointLights[i].position - (viewMatrix * vec4(wp, 1.0)).xyz;
    float att = getDistanceAttenuation(length(L), pointLights[i].distance, pointLights[i].decay);
    light += pointLights[i].color * att * 0.35;
  }
#endif
  vLight = light;
}
`;

const FRAG = /* glsl */ `
uniform float uOpacity;
varying float vAlpha;
varying vec2 vQuad;
varying vec3 vLight;
void main() {
  // With MSAA a pixel partly covered by a sub-pixel streak is shaded at the pixel centre, OUTSIDE the quad: the varyings
  // are extrapolated there. Unclamped, two negative factors made alpha > 1, NormalBlending then multiplied the
  // background by (1 - a) < 0 and overlapping streaks blew it up to ±1e8 / Inf / NaN, which the bloom spread over the
  // whole frame (black frames in the rain at night). Clamp the quad coordinates and the alpha.
  vec2 q = clamp(vQuad, vec2(-1.0, 0.0), vec2(1.0));
  float across = 1.0 - q.x * q.x;
#ifdef SNOW
  float along = 1.0 - pow(abs(q.y * 2.0 - 1.0), 2.0);
#else
  float along = sin(q.y * 3.14159);
#endif
  float a = clamp(vAlpha * across * along * uOpacity, 0.0, 1.0);
  if (a < 0.002) discard;
  gl_FragColor = vec4(vLight, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export const MAX_OCCLUDERS = 8;

export interface PrecipOccluder {
  /** Inverse of the box's world matrix (world → box-local, box centred on its origin). */
  inv: Matrix4;
  /** Half extents in box-local metres. */
  half: Vector3;
}

export interface PrecipOptions {
  kind: 'rain' | 'snow';
  maxCount: number;
  lit: boolean;
  seed?: number;
}

/** Camera-following box of rain streaks or snow flakes, wrapped in the vertex shader. */
export class Precipitation {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  readonly kind: 'rain' | 'snow';
  private readonly geo: InstancedBufferGeometry;
  private readonly u: Record<string, IUniform>;
  private readonly fall = new Vector3();
  private readonly vel = new Vector3();
  private readonly max: number;

  constructor(opts: PrecipOptions, shared: { uAmbient: IUniform<Color>; uLightning: IUniform<number>; uTime: IUniform<number> }) {
    this.kind = opts.kind;
    this.max = opts.maxCount;
    const geo = new InstancedBufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute([-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0], 3));
    geo.setIndex([0, 1, 2, 2, 1, 3]);
    const seeds = new Float32Array(opts.maxCount * 4);
    let s = (opts.seed ?? 99) >>> 0;
    for (let i = 0; i < seeds.length; i++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      seeds[i] = s / 4294967296;
    }
    geo.setAttribute('aSeed', new InstancedBufferAttribute(seeds, 4));
    geo.instanceCount = 0;
    this.geo = geo;
    const snow = opts.kind === 'snow';
    const base: Record<string, IUniform> = {
      uBox: { value: snow ? new Vector3(26, 14, 26) : new Vector3(32, 16, 32) },
      uFall: { value: this.fall },
      uCam: { value: new Vector3() },
      uVelRel: { value: new Vector3() },
      uShutter: { value: snow ? 1 / 90 : 1 / 55 },
      uWidth: { value: snow ? 0.014 : 0.0022 },
      uViewportH: { value: 900 },
      uOpacity: { value: snow ? 0.9 : 0.75 },
      uTime: shared.uTime,
      uAmbient: shared.uAmbient,
      uLightning: shared.uLightning,
      uOccN: { value: 0 },
      uOcc: { value: Array.from({ length: MAX_OCCLUDERS }, () => new Matrix4()) },
      uOccHalf: { value: Array.from({ length: MAX_OCCLUDERS }, () => new Vector3()) },
    };
    this.u = opts.lit ? { ...UniformsUtils.clone(UniformsLib.lights), ...base } : base;
    const mat = new ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: this.u,
      defines: { ...(snow ? { SNOW: '' } : {}), ...(opts.lit ? { LIT: '' } : {}) },
      lights: opts.lit,
      transparent: true,
      depthWrite: false,
      blending: NormalBlending,
      fog: false,
    });
    this.mesh = new Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.mesh.name = `env-${opts.kind}`;
  }

  /**
   * amount 0..1; wind = [x, z] m/s; camVel = camera velocity m/s (world).
   */
  update(dt: number, amount: number, camPos: Vector3, camVel: Vector3, wind: readonly number[], viewportH: number, fallSpeed: number): void {
    const n = Math.round(this.max * Math.min(1, amount));
    this.geo.instanceCount = n;
    this.mesh.visible = n > 0;
    if (n === 0) return;
    const snow = this.kind === 'snow';
    const drift = snow ? 0.8 : 0.9;
    this.vel.set(wind[0] * drift, -fallSpeed, wind[1] * drift);
    const box = this.u.uBox.value as Vector3;
    this.fall.addScaledVector(this.vel, dt);
    this.fall.set(mod(this.fall.x, box.x), mod(this.fall.y, box.y), mod(this.fall.z, box.z));
    (this.u.uCam.value as Vector3).copy(camPos);
    (this.u.uVelRel.value as Vector3).copy(this.vel).sub(camVel);
    this.u.uViewportH.value = viewportH;
  }

  /** World-space oriented boxes where nothing falls (see shader). `inv` = box world matrix inverse. */
  setOccluders(boxes: readonly PrecipOccluder[] | null): void {
    const n = boxes ? Math.min(MAX_OCCLUDERS, boxes.length) : 0;
    this.u.uOccN.value = n;
    const m = this.u.uOcc.value as Matrix4[];
    const h = this.u.uOccHalf.value as Vector3[];
    for (let i = 0; i < n; i++) {
      m[i].copy(boxes![i].inv);
      h[i].copy(boxes![i].half);
    }
  }

  dispose(): void {
    this.geo.dispose();
    this.mesh.material.dispose();
  }
}

const mod = (a: number, b: number) => ((a % b) + b) % b;

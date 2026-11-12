import type { IUniform, Material, MeshStandardMaterial, WebGLProgramParametersWithUniforms, WebGLRenderer } from 'three';

export interface WetnessOptions {
  /** 0..1 how much the surface darkens when wet (asphalt ≈ 1, polished stone ≈ 0.3, metal 0). */
  porosity?: number;
  /** Puddles in low-frequency patches on upward-facing parts (default true). */
  puddles?: boolean;
  /** World-space scale of puddle patches in metres (default 7). */
  puddleScale?: number;
  /** Snow settles on upward-facing parts (default true). */
  snow?: boolean;
}

export interface WetnessUniforms {
  uWetness: IUniform<number>;
  uRain: IUniform<number>;
  uTime: IUniform<number>;
  uSnowCover: IUniform<number>;
}

const VERT_PARS = /* glsl */ `
varying vec3 vWetPos;
`;
const VERT_MAIN = /* glsl */ `
{
  vec4 wwp = vec4(transformed, 1.0);
  #ifdef USE_BATCHING
    wwp = batchingMatrix * wwp;
  #endif
  #ifdef USE_INSTANCING
    wwp = instanceMatrix * wwp;
  #endif
  vWetPos = (modelMatrix * wwp).xyz;
}
`;

const FRAG_PARS = /* glsl */ `
varying vec3 vWetPos;
uniform float uWetness;
uniform float uRain;
uniform float uTime;
uniform float uSnowCover;
uniform float uPorosity;
uniform float uPuddleScale;
float wHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec2 wHash2(vec2 p) { float n = wHash(p); return vec2(n, wHash(p + n + 17.0)); }
float wNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(wHash(i), wHash(i + vec2(1, 0)), u.x), mix(wHash(i + vec2(0, 1)), wHash(i + vec2(1, 1)), u.x), u.y);
}
float wFbm(vec2 p) { return wNoise(p) * 0.55 + wNoise(p * 2.13 + 7.1) * 0.3 + wNoise(p * 4.37 + 3.3) * 0.15; }
// Expanding ring ripples from rain drops; returns a slope (dh/dx, dh/dz).
vec2 wRipple(vec2 p, float t) {
  vec2 slope = vec2(0.0);
  for (int k = 0; k < 2; k++) {
    vec2 q = p * (k == 0 ? 4.0 : 5.7) + float(k) * 3.7;
    vec2 cell = floor(q);
    vec2 f = fract(q);
    vec2 h = wHash2(cell + float(k) * 11.0);
    vec2 c = 0.25 + 0.5 * h;
    float ph = fract(t * (1.1 + 0.6 * h.x) + h.y);
    vec2 dv = f - c;
    float r = length(dv);
    float ring = r - ph * 0.42;
    float env = exp(-ring * ring * 900.0) * (1.0 - ph) * (1.0 - ph);
    slope += (r > 1e-4 ? dv / r : vec2(0.0)) * sin(ring * 70.0) * env;
  }
  return slope;
}
`;

const FRAG_MAIN = /* glsl */ `
{
  vec3 wUp = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
  float wFlat = smoothstep(0.7, 0.96, dot(nonPerturbedNormal, wUp));
  float wet = clamp(uWetness, 0.0, 1.0);
  float film = smoothstep(0.0, 0.35, wet) * mix(0.6, 1.0, wFlat);
  float puddle = 0.0;
#ifdef WET_PUDDLES
  float level = smoothstep(0.45, 1.0, wet);
  float n = wFbm(vWetPos.xz / uPuddleScale) * 0.9 + wNoise(vWetPos.xz / uPuddleScale * 6.0) * 0.1;
  float th = 0.98 - 0.4 * level;
  float aa = max(0.02, fwidth(n) * 1.5);
  puddle = smoothstep(th - aa, th + aa, n) * wFlat * step(0.001, level);
#endif
  float metalFree = 1.0 - metalnessFactor;
  diffuseColor.rgb *= mix(1.0, mix(1.0, 0.42, uPorosity), film * metalFree);
  diffuseColor.rgb *= mix(1.0, 0.75, puddle * metalFree);
  roughnessFactor = mix(roughnessFactor, min(roughnessFactor, 0.22), film * 0.92);
  roughnessFactor = mix(roughnessFactor, 0.035, puddle);
  normal = normalize(mix(normal, nonPerturbedNormal, max(puddle, film * 0.35)));
  if (uRain > 0.01) {
    // Fade ripples out where they would alias (far away / grazing).
    float rfade = 1.0 - smoothstep(0.006, 0.03, length(fwidth(vWetPos.xz)));
    vec2 s = wRipple(vWetPos.xz, uTime) * uRain * rfade;
    vec3 tX = normalize((viewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz);
    vec3 tZ = normalize((viewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz);
    normal = normalize(normal - (tX * s.x + tZ * s.y) * 0.5 * (puddle + 0.35 * film) * wFlat);
  }
#ifdef WET_SNOW
  if (uSnowCover > 0.001) {
    float sn = smoothstep(1.0 - uSnowCover, 1.0 - uSnowCover + 0.15, wFbm(vWetPos.xz * 0.6) * 0.5 + 0.5 * uSnowCover) * smoothstep(0.5, 0.9, dot(nonPerturbedNormal, wUp));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.82, 0.84, 0.88), sn);
    roughnessFactor = mix(roughnessFactor, 0.75, sn);
    metalnessFactor = mix(metalnessFactor, 0.0, sn);
  }
#endif
}
`;

/**
 * Patch a MeshStandardMaterial (or Physical) so it reacts to the shared wetness / rain / snow uniforms.
 * Chains any existing onBeforeCompile. Safe to call once per material.
 */
export function patchWetness(material: MeshStandardMaterial, u: WetnessUniforms, opts: WetnessOptions = {}): void {
  const m = material as MeshStandardMaterial & { userData: { envWet?: boolean } };
  if (m.userData.envWet) return;
  m.userData.envWet = true;
  const porosity = { value: opts.porosity ?? 1 };
  const scale = { value: opts.puddleScale ?? 7 };
  const puddles = opts.puddles ?? true;
  const snow = opts.snow ?? true;
  const prev = m.onBeforeCompile;
  const prevKey = m.customProgramCacheKey;
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms, renderer: WebGLRenderer) => {
    prev.call(m, shader, renderer);
    Object.assign(shader.uniforms, u, { uPorosity: porosity, uPuddleScale: scale });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${VERT_MAIN}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${puddles ? '#define WET_PUDDLES\n' : ''}${snow ? '#define WET_SNOW\n' : ''}${FRAG_PARS}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${FRAG_MAIN}`);
  };
  m.customProgramCacheKey = () => `${prevKey.call(m)}|envWet${puddles ? 'P' : ''}${snow ? 'S' : ''}`;
  (m as Material).needsUpdate = true;
}

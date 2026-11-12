/**
 * Water: opaque, nearly mirror-like MeshStandardMaterial (sky reflections come from scene.environment, the sun
 * glint from the directional light) with an animated normal: wind-driven waves (direction and strength from
 * `uWind`), small capillary ripples and expanding rain rings (`uRain`). Fades to a flat normal with distance so
 * there is no shimmer at grazing angles.
 */
import { Color, MeshStandardMaterial, type IUniform, type Vector2, type WebGLProgramParametersWithUniforms } from 'three';

export interface WaterUniforms {
  uTime: IUniform<number>;
  uRain: IUniform<number>;
  uWind: IUniform<Vector2>;
}

const VERT_PARS = /* glsl */ `varying vec3 vWW;`;
const VERT_MAIN = /* glsl */ `vWW = (modelMatrix * vec4(transformed, 1.0)).xyz;`;
const FRAG_PARS = /* glsl */ `
varying vec3 vWW;
uniform float uTime;
uniform float uRain;
uniform vec2 uWind;
float wh(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec2 wh2(vec2 p) { float n = wh(p); return vec2(n, wh(p + n + 17.0)); }
float wn(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(wh(i), wh(i + vec2(1, 0)), u.x), mix(wh(i + vec2(0, 1)), wh(i + vec2(1, 1)), u.x), u.y);
}
// slope (dh/dx, dh/dz) of a sum of directional waves
vec2 waves(vec2 p, float t, vec2 wdir, float wspd) {
  vec2 s = vec2(0.0);
  float amp = 0.012 + 0.02 * clamp(wspd / 8.0, 0.0, 1.5);
  for (int k = 0; k < 6; k++) {
    float fk = float(k);
    float ang = (wh(vec2(fk, 3.1)) - 0.5) * 1.6;
    vec2 d = vec2(cos(ang) * wdir.x - sin(ang) * wdir.y, sin(ang) * wdir.x + cos(ang) * wdir.y);
    float lambda = 0.6 * pow(1.7, fk);
    float kk = 6.2831 / lambda;
    float w = sqrt(9.81 * kk);
    float a = amp * lambda / 6.0;
    float ph = dot(d, p) * kk - w * t + fk * 1.7;
    s += d * kk * a * cos(ph);
  }
  return s;
}
vec2 rings(vec2 p, float t) {
  vec2 slope = vec2(0.0);
  for (int k = 0; k < 3; k++) {
    vec2 q = p * (k == 0 ? 3.0 : k == 1 ? 4.3 : 5.9) + float(k) * 3.7;
    vec2 cell = floor(q), f = fract(q);
    vec2 h = wh2(cell + float(k) * 11.0);
    vec2 c = 0.2 + 0.6 * h;
    float ph = fract(t * (0.9 + 0.5 * h.x) + h.y);
    vec2 dv = f - c;
    float r = length(dv);
    float ring = r - ph * 0.45;
    float env = exp(-ring * ring * 700.0) * (1.0 - ph) * (1.0 - ph);
    slope += (r > 1e-4 ? dv / r : vec2(0.0)) * sin(ring * 60.0) * env;
  }
  return slope * 0.6;
}
`;
const FRAG_NORMAL = /* glsl */ `
{
  float dist = length(vViewPosition);
  float fade = 1.0 - smoothstep(60.0, 900.0, dist);
  float ws = length(uWind);
  vec2 wdir = ws > 0.01 ? uWind / ws : vec2(0.7, 0.7);
  float fw = length(fwidth(vWW.xz));
  // warp the domain so the wave trains do not show a regular interference pattern from above
  vec2 wp = vWW.xz + 6.0 * (vec2(wn(vWW.xz * 0.03), wn(vWW.xz * 0.03 + 9.1)) - 0.5);
  vec2 s = waves(wp, uTime, wdir, ws) * (0.25 + 0.75 * fade) * (1.0 - 0.7 * smoothstep(0.08, 0.6, fw));
  float capF = 1.0 - smoothstep(0.02, 0.12, fw);
  s += (vec2(wn(vWW.xz * 4.0 + uTime * 0.9), wn(vWW.xz * 4.0 - uTime * 0.7 + 5.0)) - 0.5) * 0.12 * capF;
  if (uRain > 0.01) s += rings(vWW.xz, uTime) * uRain * capF * 1.6;
  vec3 tX = normalize((viewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz);
  vec3 tZ = normalize((viewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz);
  normal = normalize(normal - tX * s.x - tZ * s.y);
}
`;

export function createWaterMaterial(u: WaterUniforms): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color: new Color(0.035, 0.05, 0.045), roughness: 0.04, metalness: 0, envMapIntensity: 1.0 });
  m.name = 'ground-water';
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${VERT_MAIN}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAG_PARS}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${FRAG_NORMAL}`);
  };
  m.customProgramCacheKey = () => 'ground-water';
  return m;
}

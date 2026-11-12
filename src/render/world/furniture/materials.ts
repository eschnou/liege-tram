/**
 * Materials of the furniture part. One patched MeshStandardMaterial draws every opaque item of a tile; the emissive
 * behaviour (lamp heads with warm-up flicker, back-lit posters, signal lenses, kiosk window) is selected per vertex by
 * `aData.x` (see geom.ts) and driven by shared uniforms, so nothing is updated per object per frame.
 */
import {
  AdditiveBlending, Color, DoubleSide, MeshStandardMaterial, ShaderMaterial, Vector2, type IUniform, type Texture, type WebGLProgramParametersWithUniforms,
} from 'three';
import type { SkyEnvironment } from '../../env/index.ts';

export const MAX_SIGNAL_GROUPS = 96;

export interface FurnitureUniforms {
  uOn: IUniform<number>;
  uTime: IUniform<number>;
  uSig: IUniform<Float32Array>;
  uPanel: IUniform<number>;
  uLed: IUniform<Color>;
  uNa: IUniform<Color>;
  uWind: IUniform<Vector2>;
}

export function createUniforms(sky: SkyEnvironment): FurnitureUniforms {
  return {
    uOn: sky.uniforms.uStreetLights,
    uTime: sky.uniforms.uTime,
    uSig: { value: new Float32Array(MAX_SIGNAL_GROUPS) },
    uPanel: { value: 0 },
    // lamp-head emissive at night is ~40 in scene units (src/render/env, dev/env.ts)
    uLed: { value: new Color(1.0, 0.86, 0.68).multiplyScalar(40) },
    uNa: { value: new Color(1.0, 0.6, 0.24).multiplyScalar(34) },
    uWind: sky.uniforms.uWind,
  };
}

/** GLSL shared by the opaque material, the pools and the glow sprites. */
export const LAMP_GLSL = /* glsl */ `
float lampLevel(float on, float ph, float t, float sod) {
  float thr = ph * 0.35;
  float L = clamp((on - thr) / 0.5, 0.0, 1.0);
  if (L <= 0.0) return 0.0;
  if (sod > 0.5) return L * L * L;
  if (L < 0.97) {
    float n = fract(sin(floor(t * 9.0 + ph * 50.0) * 12.9898 + ph * 78.233) * 43758.5453);
    float f = n > 0.4 ? 1.0 : 0.15;
    L *= mix(f, 1.0, smoothstep(0.55, 0.97, L));
  }
  return L;
}
`;

/** Same as `lampLevel` for the real lights (JS side). */
export function lampLevel(on: number, ph: number, t: number, sodium: boolean): number {
  const thr = ph * 0.35;
  let L = (on - thr) / 0.5;
  L = L < 0 ? 0 : L > 1 ? 1 : L;
  if (L <= 0) return 0;
  if (sodium) return L * L * L;
  if (L < 0.97) {
    const s = Math.sin(Math.floor(t * 9 + ph * 50) * 12.9898 + ph * 78.233) * 43758.5453;
    const n = s - Math.floor(s);
    const f = n > 0.4 ? 1 : 0.15;
    const k = (L - 0.55) / 0.42;
    const sm = k < 0 ? 0 : k > 1 ? 1 : k * k * (3 - 2 * k);
    L *= f + (1 - f) * sm;
  }
  return L;
}

export function createMainMaterial(atlas: Texture, U: FurnitureUniforms): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ map: atlas, vertexColors: true, roughness: 0.55, metalness: 0.22, alphaTest: 0.5 });
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uOn = U.uOn;
    shader.uniforms.uTime = U.uTime;
    shader.uniforms.uSig = U.uSig;
    shader.uniforms.uPanel = U.uPanel;
    shader.uniforms.uLed = U.uLed;
    shader.uniforms.uNa = U.uNa;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aData;\nflat varying vec4 vData;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvData = aData;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
flat varying vec4 vData;
uniform float uOn; uniform float uTime; uniform float uPanel;
uniform vec3 uLed; uniform vec3 uNa;
uniform vec4 uSig[${MAX_SIGNAL_GROUPS / 4}];
${LAMP_GLSL}`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
{
  int kk = int(vData.x + 0.5);
  if (kk == 1 || kk == 2) {
    float L = lampLevel(uOn, vData.y, uTime, kk == 2 ? 1.0 : 0.0);
    totalEmissiveRadiance += (kk == 1 ? uLed : uNa) * L * (0.55 + 0.45 * diffuseColor.r);
  } else if (kk == 3) {
    totalEmissiveRadiance += diffuseColor.rgb * uPanel;
  } else if (kk == 5) {
    totalEmissiveRadiance += diffuseColor.rgb * 1.8 * uOn;
  } else if (kk == 4) {
    int g = int(vData.y + 0.5);
    int lk = int(vData.z + 0.5);
    vec4 row = uSig[g / 4];
    float code = row[g - (g / 4) * 4];
    float veh = mod(code, 4.0);
    float ped = floor(code / 4.0);
    float lit = 0.0;
    if (lk == 0) lit = (veh > 1.5 && veh < 2.5) ? 1.0 : 0.0;
    else if (lk == 1) lit = (veh > 0.5 && veh < 1.5) ? 1.0 : (veh > 2.5 ? step(0.5, fract(uTime)) : 0.0);
    else if (lk == 2) lit = veh < 0.5 ? 1.0 : 0.0;
    else if (lk == 3) lit = ped > 1.5 ? 1.0 : 0.0;
    else lit = ped < 0.5 ? 1.0 : (ped < 1.5 ? step(0.5, fract(uTime * 1.6)) : 0.0);
    totalEmissiveRadiance += diffuseColor.rgb * (3.5 + 2.0 * uOn) * lit;
    diffuseColor.rgb *= mix(0.1, 1.0, lit);
  }
}`,
      );
  };
  m.customProgramCacheKey = () => 'furniture-main-v1';
  return m;
}

/** Transparent glass (bus shelters, fountain water). */
export function createGlassMaterial(): MeshStandardMaterial {
  const m = new MeshStandardMaterial({
    vertexColors: true, roughness: 0.05, metalness: 0, transparent: true, opacity: 0.28, side: DoubleSide, depthWrite: false, envMapIntensity: 1.4,
  });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 aData;');
  };
  m.customProgramCacheKey = () => 'furniture-glass-v1';
  return m;
}

/**
 * Wind-blown flag. The flag is modelled in its own frame (x along the flag from the pole, y up) around the pivot
 * `aPivot` (top of the pole); the vertex shader swings it to the wind direction and waves it.
 * Attributes: aFlag = (u along the flag 0..1, phase, 0), aPivot = pole top.
 */
export function createFlagMaterial(atlas: Texture, U: FurnitureUniforms): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ map: atlas, roughness: 0.85, metalness: 0, side: DoubleSide });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = U.uTime;
    shader.uniforms.uWind = U.uWind;
    const wave = `
  float sp = length(uWind);
  vec2 wd = sp > 0.3 ? uWind / sp : vec2(0.8, 0.6);
  vec2 pd = vec2(-wd.y, wd.x);
  float k = clamp(sp / 7.0, 0.0, 1.0);
  float u = aFlag.x;
  float w = sin(uTime * (2.5 + 4.0 * k) - u * 7.0 + aFlag.y) * (0.03 + 0.2 * k) * u;
  w += sin(uTime * (4.0 + 6.0 * k) - u * 12.0 + aFlag.y * 2.3) * 0.04 * k * u;
  float dw = cos(uTime * (2.5 + 4.0 * k) - u * 7.0 + aFlag.y) * (0.03 + 0.2 * k) * 7.0;`;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aFlag;\nattribute vec3 aPivot;\nuniform float uTime;\nuniform vec2 uWind;')
      .replace(
        '#include <beginnormal_vertex>',
        `float sp0 = length(uWind);
vec2 wd0 = sp0 > 0.3 ? uWind / sp0 : vec2(0.8, 0.6);
vec3 objectNormal = vec3(-wd0.y, 0.0, wd0.x);
#ifdef USE_TANGENT
  vec3 objectTangent = vec3( tangent.xyz );
#endif`,
      )
      .replace(
        '#include <begin_vertex>',
        `vec3 transformed;
{${wave}
  float droop = (1.0 - 0.8 * k) * u * u * 0.35;
  transformed = vec3(aPivot.x + wd.x * position.x + pd.x * w, aPivot.y + position.y - droop, aPivot.z + wd.y * position.x + pd.y * w);
}`,
      );
  };
  m.customProgramCacheKey = () => 'furniture-flag-v2';
  return m;
}

/** Soft light pools on the ground under each lamp (instanced quads) + wet-asphalt reflection streaks. */
export function createPoolMaterial(U: FurnitureUniforms, sky: SkyEnvironment, nLights: number, lightsU: IUniform<Float32Array>): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: {
      uOn: U.uOn,
      uTime: U.uTime,
      uWet: sky.uniforms.uWetness,
      uFog: sky.uniforms.uFogDensity,
      uLights: lightsU,
      uGain: { value: 1 },
    },
    defines: { NL: Math.max(1, nLights) },
    vertexShader: /* glsl */ `
      attribute vec4 aLamp; // phase, sodium, radius, intensity
      varying vec2 vUv;
      varying vec4 vLamp;
      varying vec3 vWorld;
      varying vec3 vCentre;
      void main() {
        vUv = position.xy;
        vLamp = aLamp;
        vec4 wp = instanceMatrix * vec4(position.x * aLamp.z, 0.0, position.y * aLamp.z, 1.0);
        vCentre = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uOn; uniform float uTime; uniform float uWet; uniform float uFog; uniform float uGain;
      uniform vec4 uLights[NL];
      varying vec2 vUv; varying vec4 vLamp; varying vec3 vWorld; varying vec3 vCentre;
      ${LAMP_GLSL}
      void main() {
        float r = length(vUv);
        if (r >= 1.0) discard;
        float L = lampLevel(uOn, vLamp.x, uTime, vLamp.y);
        if (L <= 0.0) discard;
        float fade = 1.0;
        for (int i = 0; i < NL; i++) {
          vec4 l = uLights[i];
          if (l.z > 0.0 && distance(l.xy, vCentre.xz) < 0.8) fade = min(fade, 1.0 - 0.9 * l.z);
        }
        float fall = pow(1.0 - r, 2.2);
        vec3 col = mix(vec3(1.0, 0.8, 0.58), vec3(1.0, 0.55, 0.2), vLamp.y);
        float I = fall * vLamp.w * 0.4;
        // reflection streak on wet ground: a narrow bright column from the lamp towards the viewer
        vec2 toCam = cameraPosition.xz - vCentre.xz;
        vec2 dir = toCam / max(length(toCam), 0.01);
        vec2 v = vWorld.xz - vCentre.xz;
        float along = dot(v, dir);
        float across = dot(v, vec2(-dir.y, dir.x));
        float wd = 0.18 + 0.1 * max(along, 0.0);
        float streak = exp(-across * across / (2.0 * wd * wd)) * smoothstep(-0.6, 0.4, along) * exp(-max(along, 0.0) * 0.35);
        I += uWet * streak * vLamp.w * 0.55 * (1.0 - r);
        float dist = distance(cameraPosition, vWorld);
        float fogA = exp(-uFog * dist);
        gl_FragColor = vec4(col * I * L * fade * fogA * uGain, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    blending: AdditiveBlending,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: DoubleSide,
    fog: false,
    toneMapped: true,
    polygonOffset: true,
    polygonOffsetFactor: -7,
    polygonOffsetUnits: -28,
  });
}

/** Additive glow sprite per lamp head: reads as a lamp from far away and as a halo in fog and rain. */
export function createGlowMaterial(U: FurnitureUniforms, sky: SkyEnvironment, scaleU: IUniform<number>): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: {
      uOn: U.uOn,
      uTime: U.uTime,
      uFog: sky.uniforms.uFogDensity,
      uRain: sky.uniforms.uRain,
      uScale: scaleU,
    },
    vertexShader: /* glsl */ `
      attribute vec3 aLamp; // phase, sodium, size
      uniform float uFog; uniform float uRain; uniform float uScale;
      varying vec3 vL; varying float vFade;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float dist = max(-mv.z, 0.1);
        mv.xyz += normalize(mv.xyz) * -0.6;
        float halo = 1.0 + min(5.0, 90.0 * uFog) + 1.5 * uRain;
        gl_PointSize = clamp(aLamp.z * halo * uScale / dist, 2.0, 150.0);
        vL = aLamp;
        vFade = smoothstep(3.0, 11.0, dist) * exp(-uFog * dist * 0.7);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uOn; uniform float uTime;
      varying vec3 vL; varying float vFade;
      ${LAMP_GLSL}
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot(p, p);
        if (r2 > 1.0) discard;
        float L = lampLevel(uOn, vL.x, uTime, vL.y);
        float core = exp(-r2 * 14.0);
        float halo = exp(-r2 * 3.2) * 0.22;
        vec3 col = mix(vec3(1.0, 0.82, 0.6), vec3(1.0, 0.55, 0.2), vL.y);
        gl_FragColor = vec4(col * (core * 6.0 + halo) * L * vFade, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    blending: AdditiveBlending,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    fog: false,
    toneMapped: true,
  });
}

/** Faint additive light cones under each lamp, visible only in fog, rain and snow (`uMist` > 0). */
export function createConeMaterial(U: FurnitureUniforms, mistU: IUniform<number>): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { uOn: U.uOn, uTime: U.uTime, uMist: mistU },
    vertexShader: /* glsl */ `
      attribute vec2 aLamp; // phase, sodium
      varying vec2 vL; varying float vT; varying vec3 vN; varying vec3 vV;
      void main() {
        vL = aLamp;
        vT = -position.y;
        vec4 wp = instanceMatrix * vec4(position, 1.0);
        vec4 mv = viewMatrix * wp;
        vV = -mv.xyz;
        vN = normalize(mat3(viewMatrix) * mat3(instanceMatrix) * normal);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uOn; uniform float uTime; uniform float uMist;
      varying vec2 vL; varying float vT; varying vec3 vN; varying vec3 vV;
      ${LAMP_GLSL}
      void main() {
        float L = lampLevel(uOn, vL.x, uTime, vL.y);
        if (L <= 0.0 || uMist <= 0.0) discard;
        float f = abs(dot(normalize(vN), normalize(vV)));
        float a = (1.0 - vT);
        a = a * a * 0.85 + 0.05;
        vec3 col = mix(vec3(1.0, 0.82, 0.6), vec3(1.0, 0.55, 0.2), vL.y);
        float dist = length(vV);
        gl_FragColor = vec4(col * a * pow(f, 2.2) * uMist * L * smoothstep(1.5, 8.0, dist), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    blending: AdditiveBlending,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: DoubleSide,
    fog: false,
    toneMapped: true,
  });
}

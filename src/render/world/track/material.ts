/**
 * The track part's single opaque "uber" material: one MeshStandardMaterial whose fragment stage picks albedo,
 * roughness, metalness, bump and emission per vertex surface id (`aSurf`, see builder.ts SURF). Bed, rails, poles,
 * signal heads and boards of a chunk therefore render in ONE draw call.
 *
 * Surfaces (procedural, track-aligned coordinates aUV = (s, lateral) in metres):
 *   grass     mown lawn: multi-scale colour patches, faint mowing stripes, soil line along the rails
 *   concrete  exposed-aggregate slab (ref14): beige matrix with pebbles, transverse joints, elastomer strips at the rails
 *   setts     granite setts (ref12): transverse rows in running bond, longitudinal rows along the rails, sanded joints
 *   asphalt   fine dense asphalt
 *   ballast   (fallback) crushed stone
 * The outer edge of the bed (aMisc.x = distance to the edge) gets a concrete kerb strip (+ Corten edging on lawn).
 * Rails: polished running band on rusty weathered steel, dirty groove. The groove is real geometry BELOW the ground;
 * its depth is compressed in the depth buffer (aMisc.z) so a road surface drawn under the strip cannot hide it.
 * Lamps (tram-signal lenses) read the live aspect from `uAspect[signal]`; emissive levels are divided by the current
 * exposure so they read the same by day and by night.
 */
import { MeshStandardMaterial, Texture, Vector3, type IUniform, type WebGLProgramParametersWithUniforms } from 'three';
import type { EnvUniforms } from '../../env/index.ts';

export const MAX_SIGNALS = 64;

export const NOISE_GLSL = /* glsl */ `
float tHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float tNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(tHash(i), tHash(i + vec2(1.0, 0.0)), u.x), mix(tHash(i + vec2(0.0, 1.0)), tHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float tFbm(vec2 p) { return tNoise(p) * 0.5 + tNoise(p * 2.03 + 5.7) * 0.3 + tNoise(p * 4.11 + 1.3) * 0.2; }
// Lawn albedo (linear) at world position wp (xz) with track coords uv. Shared by the bed and the grass shells.
vec3 lawnColor(vec2 wp, vec2 uv) {
  float n1 = tFbm(wp * 0.23);
  float n2 = tNoise(wp * 1.3 + 3.1);
  float n3 = tNoise(wp * 7.0 + 7.3);
  vec3 dark = vec3(0.075, 0.122, 0.028);
  vec3 mid = vec3(0.150, 0.232, 0.050);
  vec3 light = vec3(0.230, 0.310, 0.082);
  vec3 dry = vec3(0.250, 0.230, 0.100);
  vec3 c = mix(dark, mid, smoothstep(0.2, 0.7, n1));
  c = mix(c, light, smoothstep(0.45, 0.95, n2) * 0.55);
  c *= 0.86 + 0.28 * n3;
  // mowing stripes running along the track (the mower follows the rails)
  float st = sin(uv.y * 3.3 + 0.6 * tNoise(vec2(uv.x * 0.08, 1.0)));
  c *= 1.0 + 0.07 * st;
  c = mix(c, dry, smoothstep(0.62, 0.9, tFbm(wp * 0.07 + 11.0)) * 0.35);
  return c;
}
`;

const VERT_PARS = /* glsl */ `
attribute float aSurf;
attribute vec2 aUV;
attribute vec4 aMisc;
varying float vSurf;
varying vec2 vUV;
varying vec4 vMisc;
varying vec3 vTWPos;
uniform vec3 uSigPos[${MAX_SIGNALS}];
uniform float uTPx;
`;

/**
 * Legibility magnification of tram-signal heads: beyond ~35 m the head (and its lenses) scales about its centre so that
 * it never subtends less than ~2.3 degrees — what the eye resolves of a real 300 mm signal at 60-100 m, a 1-2 pixel
 * blob on a screen. Model matrices are identity (world-space geometry).
 */
const VERT_BEGIN = /* glsl */ `
{
  float tSi = -1.0;
  if (aSurf > 13.5 && aSurf < 14.5) tSi = aMisc.x;
  else if (aSurf > 10.5 && aSurf < 11.5 && aMisc.w > 0.5) tSi = aMisc.w - 1.0;
  if (tSi >= 0.0) {
    vec3 c = uSigPos[int(tSi + 0.5)];
    float d = distance(c, cameraPosition);
    float k = clamp(0.045 * d / 1.4, 1.0, 2.0);
    // only for street-level viewers (cab, pedestrians), not aerial views
    k = mix(k, 1.0, smoothstep(8.0, 25.0, cameraPosition.y - c.y));
    transformed = c + (transformed - c) * k;
  }
}
`;

const VERT_MAIN = /* glsl */ `
vSurf = aSurf;
vUV = aUV;
vMisc = aMisc;
vTWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
if (aSurf > 9.5 && aSurf < 10.5 && aMisc.z > 0.0) {
  // groove depth compression: rasterise at the true position, depth-test as if 1 % of the true depth
  vec4 tc = projectionMatrix * modelViewMatrix * vec4(transformed + vec3(0.0, aMisc.z * 0.99, 0.0), 1.0);
  gl_Position.z = tc.z / tc.w * gl_Position.w;
}
`;

const FRAG_PARS = /* glsl */ `
varying float vSurf;
varying vec2 vUV;
varying vec4 vMisc;
varying vec3 vTWPos;
uniform float uAspect[${MAX_SIGNALS}];
uniform sampler2D uAtlas;
uniform float uTTime;
uniform float uTExposure;
uniform float uTStreet;
uniform float uTNight;
uniform float uTSplit;
${NOISE_GLSL}

// distance (m) from |v| to the rail strips (0.660..0.7735 m from the centreline), 0 inside
float railDist(float v) {
  float a = abs(v);
  return max(max(0.660 - a, a - 0.7735), 0.0);
}

void tGrass(vec2 uv, vec3 wp, float fw, inout vec3 alb, inout float rough, inout float h) {
  alb = lawnColor(wp.xz, uv);
  // soil / thin grass right against the rails
  float rd = railDist(uv.y);
  float soil = 1.0 - smoothstep(0.004, 0.035, rd + 0.01 * tNoise(vec2(uv.x * 9.0, uv.y * 3.0)));
  alb = mix(alb, vec3(0.055, 0.042, 0.03), soil * 0.85);
  rough = 0.93;
  float aa = smoothstep(0.004, 0.02, fw);
  h = (tNoise(wp.xz * 35.0) * 0.6 + tNoise(wp.xz * 90.0) * 0.4) * 0.006 * (1.0 - aa);
}

void tConcrete(vec2 uv, vec3 wp, float fw, inout vec3 alb, inout float rough, inout float h) {
  float aa = smoothstep(0.004, 0.02, fw);
  vec3 base = vec3(0.36, 0.30, 0.21);
  float big = tFbm(wp.xz * 0.4);
  base *= 0.88 + 0.22 * big;
  // pebbles: 1.4 cm cells, random colour per pebble
  vec2 q = wp.xz * 70.0;
  vec2 c = floor(q);
  vec2 f = fract(q) - 0.5;
  float r = tHash(c);
  vec2 off = vec2(tHash(c + 7.1), tHash(c + 3.7)) - 0.5;
  float d = length(f - off * 0.4);
  float peb = (1.0 - smoothstep(0.25, 0.42, d)) * step(0.25, r);
  vec3 pc = r < 0.45 ? vec3(0.50, 0.45, 0.38) : r < 0.65 ? vec3(0.22, 0.16, 0.11) : r < 0.85 ? vec3(0.38, 0.37, 0.36) : vec3(0.62, 0.58, 0.52);
  float k = peb * (1.0 - aa);
  alb = mix(base, pc, k * 0.8);
  // far: average pebble tint
  alb = mix(alb, base * 1.05, aa * 0.3);
  rough = 0.86 - 0.1 * k;
  h = k * 0.0025 * (1.0 - d);
  // transverse dilatation joints every 5 m
  float jd = abs(fract(uv.x / 5.0 + 0.5) - 0.5) * 5.0;
  float joint = (1.0 - smoothstep(0.003, 0.008, jd)) * (1.0 - smoothstep(0.004, 0.03, fw));
  alb = mix(alb, vec3(0.05, 0.045, 0.04), joint);
  h -= joint * 0.004;
}

void tSetts(vec2 uv, vec3 wp, float fw, inout vec3 alb, inout float rough, inout float h) {
  float a = abs(uv.y);
  vec2 size;
  vec2 q;
  float seed;
  bool along = (a > 0.545 && a < 0.640) || (a > 0.7935 && a < 0.8885);
  if (along) {
    // one row of long setts laid along each side of each rail
    float o = a < 0.7 ? 0.545 : 0.7935;
    size = vec2(0.19, 0.095);
    q = vec2(uv.x + (a < 0.7 ? 0.0 : 0.09) + (uv.y > 0.0 ? 0.05 : 0.0), a - o);
    seed = a < 0.7 ? 17.0 : 29.0;
  } else {
    size = vec2(0.135, 0.15);
    float row = floor(uv.x / size.x);
    q = vec2(uv.x, uv.y + tHash(vec2(row, 3.0)) * size.y);
    seed = 0.0;
  }
  // hand-laid look: warp the grid a little, vary each stone
  q += (vec2(tNoise(q * 4.0 + seed), tNoise(q * 4.0 + seed + 7.7)) - 0.5) * 0.022;
  vec2 cell = floor(q / size);
  vec2 f = q / size - cell;
  float r = tHash(cell + seed);
  float r2 = tHash(cell + seed + 9.3);
  vec2 e = min(f, 1.0 - f) * size;
  // rounded corners (cobbles), radius 2.5 cm
  float rc = 0.025;
  vec2 cq = max(vec2(rc) - e, 0.0);
  float edge = min(min(e.x, e.y), rc - length(cq));
  // joints are ~1.5 cm: replace them by their average darkening once they get sub-pixel; stones last longer
  float ja = smoothstep(0.006, 0.03, fw);
  float aa = smoothstep(0.03, 0.09, fw);
  float joint = mix(1.0 - smoothstep(0.004, 0.011, edge), 0.16, ja);
  vec3 sc = mix(vec3(0.12, 0.118, 0.115), vec3(0.30, 0.285, 0.26), r);
  sc = mix(sc, vec3(0.27, 0.215, 0.165), step(0.75, r2) * 0.7); // warmer stones
  sc = mix(sc, vec3(0.16, 0.17, 0.18), step(r2, 0.15) * 0.8);  // bluish ones
  sc *= 0.85 + 0.3 * tNoise(wp.xz * 40.0) * (1.0 - ja);
  vec3 jc = vec3(0.07, 0.065, 0.055);
  vec3 avg = vec3(0.19, 0.18, 0.165);
  alb = mix(mix(sc, jc, joint), avg * mix(1.0, 0.86, 0.16), aa);
  rough = mix(mix(0.6, 0.95, joint), 0.75, aa);
  h = (sqrt(clamp(edge / 0.035, 0.0, 1.0)) * 0.012 + r2 * 0.003) * (1.0 - ja);
}

void tAsphalt(vec2 uv, vec3 wp, float fw, inout vec3 alb, inout float rough, inout float h) {
  float aa = smoothstep(0.004, 0.02, fw);
  float n = tNoise(wp.xz * 120.0);
  float m = tFbm(wp.xz * 0.5);
  alb = vec3(0.055, 0.055, 0.058) * (0.8 + 0.35 * m) * (1.0 + 0.5 * (n - 0.5) * (1.0 - aa));
  rough = 0.88;
  h = n * 0.0012 * (1.0 - aa);
}

void tBallast(vec2 uv, vec3 wp, float fw, inout vec3 alb, inout float rough, inout float h) {
  float aa = smoothstep(0.01, 0.05, fw);
  vec2 q = wp.xz * 18.0;
  vec2 c = floor(q);
  float r = tHash(c);
  vec2 f = fract(q) - 0.5;
  float d = length(f);
  alb = vec3(0.17, 0.165, 0.16) * (0.6 + 0.7 * r);
  rough = 0.9;
  h = (0.5 - d) * 0.02 * (1.0 - aa);
}
`;

const FRAG_SURFACE = /* glsl */ `
int tSurf = int(vSurf + 0.5);
vec3 tEmissive = vec3(0.0);
float tH = 0.0;
float tDist = length(vViewPosition);
{
  vec3 alb = vec3(1.0);
  float rough = roughnessFactor;
  float metal = metalnessFactor;
  vec2 uv = vUV;
#ifdef TRACK_SPLIT
  // beyond the split distance the far LOD strip draws the bed (and rails are sub-pixel anyway)
  if (tSurf <= 10 && tDist > uTSplit) discard;
#endif
  // metres of surface per pixel: drives the per-pattern antialiasing
  float fw = length(fwidth(uv));
  float aa = smoothstep(0.004, 0.02, fw);
  if (tSurf < 5) {
    if (tSurf == 0) tGrass(uv, vTWPos, fw, alb, rough, tH);
    else if (tSurf == 1) tConcrete(uv, vTWPos, fw, alb, rough, tH);
    else if (tSurf == 2) tSetts(uv, vTWPos, fw, alb, rough, tH);
    else if (tSurf == 3) tAsphalt(uv, vTWPos, fw, alb, rough, tH);
    else tBallast(uv, vTWPos, fw, alb, rough, tH);
    metal = 0.0;
    // dark elastomer filler strips along the rails (paved beds)
    float rd = railDist(uv.y);
    if (tSurf != 0) {
      float fil = 1.0 - smoothstep(0.012, 0.02, rd);
      alb = mix(alb, vec3(0.03, 0.03, 0.03), fil);
      rough = mix(rough, 0.7, fil);
      tH -= fil * 0.003;
      // underbody drips darken the middle of paved beds a little
      alb *= 1.0 - 0.18 * exp(-uv.y * uv.y * 6.0) * (0.6 + 0.4 * tNoise(vec2(uv.x * 0.3, 0.0)));
    }
    // kerb strip at the outer edge of the owned strip
    float ed = vMisc.x;
    if (ed < 0.2) {
      if (tSurf == 0) {
        bool corten = ed > 0.165;
        vec3 kc = corten ? vec3(0.14, 0.05, 0.02) : vec3(0.42, 0.41, 0.38) * (0.9 + 0.15 * tNoise(vTWPos.xz * 20.0));
        float kj = 1.0 - smoothstep(0.002, 0.005, abs(fract(uv.x + 0.5) - 0.5));
        alb = mix(kc, vec3(0.08), kj * (1.0 - aa) * (corten ? 0.0 : 1.0));
        rough = corten ? 0.6 : 0.8;
        metal = corten ? 0.4 : 0.0;
        tH = 0.0;
      } else {
        float kj = 1.0 - smoothstep(0.002, 0.005, abs(fract(uv.x * 0.8 + 0.5) - 0.5) * 1.25);
        alb = mix(vec3(0.40, 0.40, 0.39) * (0.9 + 0.15 * tNoise(vTWPos.xz * 25.0)), vec3(0.06), kj * (1.0 - aa));
        rough = 0.7;
        tH = 0.0;
      }
      float seam = 1.0 - smoothstep(0.0, 0.008, abs(ed - 0.2));
      alb *= 1.0 - 0.6 * seam * (1.0 - aa);
    }
  } else if (tSurf == 10) {
    float polish = vMisc.x;
    float dirt = vMisc.y;
    float streak = tNoise(vec2(uv.x * 0.7, uv.y * 30.0));
    float rustN = tNoise(vec2(uv.x * 2.5, uv.y * 50.0));
    vec3 steel = vec3(0.70, 0.68, 0.65) * (0.92 + 0.12 * streak);
    vec3 rust = vec3(0.105, 0.058, 0.035) * (0.75 + 0.5 * rustN);
    alb = mix(rust, steel, polish);
    metal = mix(0.3, 1.0, polish);
    rough = mix(0.7, 0.3 + 0.12 * streak, polish);
    // specular anti-aliasing: the 70 mm rail head is a few pixels wide beyond ~15 m and sub-pixel beyond ~60 m; a
    // mirror-like head there sparkles and flickers as the tram moves (sun glints that used to flare in the bloom).
    // Widen the lobe with distance so the head reads as a calm satin band.
    rough = max(rough, mix(0.34, 0.62, smoothstep(6.0, 45.0, tDist)));
    alb = mix(alb, vec3(0.028, 0.024, 0.02), dirt);
    rough = mix(rough, 0.95, dirt);
    metal = mix(metal, 0.0, dirt);
  } else if (tSurf == 11) {
    rough = vMisc.x;
    metal = vMisc.y;
    if (vMisc.z > 0.5) {
      // integrated LED luminaire at the top of catenary poles
      tEmissive = vec3(1.0, 0.92, 0.80) * 40.0 * uTStreet;
    }
  } else if (tSurf == 13) {
    alb = texture2D(uAtlas, uv).rgb;
    rough = 0.45;
    metal = 0.0;
    // retro-reflective sheeting lit by the tram's headlights at night
    tEmissive = alb * uTNight * 0.08 / max(uTExposure, 1e-3);
  } else if (tSurf == 14) {
    int si = int(vMisc.x + 0.5);
    int li = int(vMisc.y + 0.5);
    float asp = uAspect[si];
    float on = 0.0;
    vec2 p = uv;
    // symbols keep at least ~1.3 px of thickness and are antialiased (lens units per pixel = fp)
    float fp = max(fwidth(p.x), 1e-4);
    float th = max(0.15, 1.3 * fp);
    float ln = 0.70;
    float mask;
    if (li == 0) mask = (1.0 - smoothstep(th - fp, th + fp, abs(p.y))) * (1.0 - smoothstep(ln - fp, ln + fp, abs(p.x)));
    else if (li == 1) mask = 1.0 - smoothstep(max(0.3, 2.0 * fp) - fp, max(0.3, 2.0 * fp) + fp, length(p));
    else if (li == 2) mask = (1.0 - smoothstep(th - fp, th + fp, abs(p.x))) * (1.0 - smoothstep(ln - fp, ln + fp, abs(p.y)));
    else mask = step(abs(p.x), 0.8) * step(abs(p.y), 0.5) * step(0.5, tHash(floor(p * 6.0)));
    if (li == 0 && asp < 0.5 && asp > -0.5) on = 1.0;
    if (li == 1 && asp > 0.5 && asp < 1.5) on = step(0.5, fract(uTTime * 1.0)) * 0.7 + 0.3;
    if (li == 2 && asp > 1.5) on = 1.0;
    // LED dot matrix, averaged out when tiny
    vec2 g = fract(p * 7.0) - 0.5;
    float dots = mix(1.0 - smoothstep(0.22, 0.36, length(g)), 0.55, smoothstep(0.08, 0.3, length(fwidth(p * 7.0))));
    float lens = step(length(p), 1.0);
    alb = vec3(0.012) + vec3(0.05) * dots * mask * lens;
    rough = 0.2;
    metal = 0.0;
    tEmissive = vec3(1.0, 0.95, 0.86) * (on * mask * dots * lens) * 5.0 / max(uTExposure, 1e-3);
  }
  diffuseColor.rgb *= alb;
  roughnessFactor = rough;
  metalnessFactor = metal;
}
vec3 tPreDiffuse = diffuseColor.rgb;
float tPreRough = roughnessFactor;
float tPreMetal = metalnessFactor;
`;

const FRAG_NORMAL = /* glsl */ `
#ifndef TRACK_NO_BUMP
if (tSurf < 5) {
  // surface-gradient bump from the procedural height (metres)
  float fade = 1.0 - smoothstep(18.0, 45.0, tDist);
  if (fade > 0.0) {
    vec3 pos = -vViewPosition;
    vec3 dpdx = dFdx(pos);
    vec3 dpdy = dFdy(pos);
    vec3 r1 = cross(dpdy, normal);
    vec3 r2 = cross(normal, dpdx);
    float det = dot(dpdx, r1);
    if (abs(det) > 1e-12) {
      vec3 grad = (r1 * dFdx(tH) + r2 * dFdy(tH)) / det;
      normal = normalize(normal - grad * fade);
    }
  }
}
#endif
`;

const FRAG_POSTWET = /* glsl */ `
if (tSurf == 0) {
  // lawn: wet grass gets darker and a little glossy, never mirror-like puddles
  roughnessFactor = max(roughnessFactor, mix(tPreRough, 0.42, uTWet));
  diffuseColor.rgb = mix(diffuseColor.rgb, tPreDiffuse * mix(1.0, 0.7, uTWet), 0.75);
} else if (tSurf == 10) {
  // the running band stays bare steel (no snow, no darkening); wet = smoother
  diffuseColor.rgb = mix(diffuseColor.rgb, tPreDiffuse, vMisc.x);
  metalnessFactor = mix(metalnessFactor, tPreMetal, vMisc.x);
} else if (tSurf > 10) {
  diffuseColor.rgb = mix(diffuseColor.rgb, tPreDiffuse, 0.7);
}
`;

export interface TrackUniforms {
  uAspect: IUniform<number[]>;
  uAtlas: IUniform<Texture | null>;
  uTTime: IUniform<number>;
  uTExposure: IUniform<number>;
  uTStreet: IUniform<number>;
  uTNight: IUniform<number>;
  uTWet: IUniform<number>;
  /** Camera distance beyond which the detailed bed is discarded (far LOD takes over). */
  uTSplit: IUniform<number>;
  /** Signal head centres (world), indexed like uAspect. */
  uSigPos: IUniform<Vector3[]>;
  /** Radians per drawing-buffer pixel (vertical). */
  uTPx: IUniform<number>;
}

export function createTrackUniforms(env: EnvUniforms, atlas: Texture | null, px: IUniform<number>): TrackUniforms {
  const aspect: number[] = new Array<number>(MAX_SIGNALS).fill(0);
  return {
    uAspect: { value: aspect },
    uAtlas: { value: atlas },
    uTTime: env.uTime,
    uTExposure: env.uExposure,
    uTStreet: env.uStreetLights,
    uTNight: env.uNight,
    uTWet: env.uWetness,
    uTSplit: { value: 1e9 },
    uSigPos: { value: Array.from({ length: MAX_SIGNALS }, () => new Vector3(0, -1e4, 0)) },
    uTPx: px,
  };
}

/**
 * Builds an uber material. Call `sky.applyWetness(material)` AFTER this (it chains our onBeforeCompile).
 */
export function createTrackMaterial(u: TrackUniforms, opts: { bump: boolean; tag: string; split?: boolean }): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0 });
  m.name = `track-${opts.tag}`;
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERT_BEGIN}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${VERT_MAIN}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${opts.bump ? '' : '#define TRACK_NO_BUMP\n'}${opts.split ? '#define TRACK_SPLIT\n' : ''}uniform float uTWet;\n${FRAG_PARS}`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>\n${FRAG_SURFACE}`)
      .replace('#include <normal_fragment_maps>', `${FRAG_NORMAL}\n#include <normal_fragment_maps>`)
      .replace('#include <emissivemap_fragment>', `${FRAG_POSTWET}\n#include <emissivemap_fragment>\ntotalEmissiveRadiance += tEmissive;`)
      // Rails: cap the specular so that a sun glint on the polished head stays a highlight (≈ 2–3× sunlit white) and
      // never reaches bloom / glare levels (flashes reported in play). Night lamps' reflections stay well below the cap.
      .replace(
        '#include <lights_fragment_end>',
        '#include <lights_fragment_end>\nif (tSurf == 10) { reflectedLight.directSpecular = min(reflectedLight.directSpecular, vec3(1.6)); reflectedLight.indirectSpecular = min(reflectedLight.indirectSpecular, vec3(0.9)); }',
      );
  };
  m.customProgramCacheKey = () => `track-uber-${opts.bump ? 'b' : 'n'}${opts.split ? 's' : ''}`;
  return m;
}

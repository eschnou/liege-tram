/**
 * Vegetation materials: MeshStandardMaterial / MeshDepthMaterial patched with onBeforeCompile so that trees get the
 * scene's real lighting (sun + shadows, sky environment, the furniture part's lamp lights) plus:
 *  - wind: whole-tree sway (downwind bend + oscillation), branch sway, leaf flutter; gusts travel along the wind
 *    direction; amplitude from `uniforms.uWind` (calm = still);
 *  - seasons: per-pheno colours and state (coverage, autumn, freshness, blossom) in uniform arrays updated when the
 *    day changes; leaves fall leaf by leaf (atlas G channel) and card by card;
 *  - snow on upward-facing bark/needles (`uSnowCover`), rain-darkened, glossier bark (`uWetness`);
 *  - leaf translucency against the sun (scaled by the real sun colour, so nothing glows at night);
 *  - warm light from street lamps on the crown undersides (per-instance lamp proximity × `uStreetLights`);
 *  - LOD cross-fade: complementary screen-door dither on distance from `uViewPos`; fully faded instances are
 *    collapsed in the vertex shader.
 * Instance attribute `aInst` = (pheno index, random, lamp proximity, leaf atlas cell).
 */
import { Color, DataTexture, DoubleSide, FloatType, MeshDepthMaterial, MeshStandardMaterial, NearestFilter, RGBADepthPacking, RGBAFormat, Vector2, Vector3, type IUniform, type Texture, type WebGLProgramParametersWithUniforms } from 'three';
import type { EnvUniforms } from '../../env/index.ts';
import { PHENOS, phenoState, type PhenoState } from './species.ts';

export const NPHENO = 20;

export const TABLE_ROWS = 9;
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface VegShared {
  uniforms: Record<string, IUniform>;
  table: DataTexture;
  /** Recompute the seasonal state (call when the day changes). */
  setDay(day: number): void;
  viewPos: Vector3;
}

export function createVegShared(env: EnvUniforms, leafTex: Texture, barkTex: Texture, atlasSize: number, opts: { shadows: boolean }): VegShared {
  const P = (i: number) => PHENOS[Math.min(i, PHENOS.length - 1)];
  const viewPos = new Vector3();
  // colour / phenology table: one texel per pheno (x) and property (y), linear RGB
  const table = new Float32Array(NPHENO * TABLE_ROWS * 4);
  const c = new Color();
  const put = (row: number, i: number, r: number, g: number, b: number, a = 1) => table.set([r, g, b, a], (row * NPHENO + i) * 4);
  for (let i = 0; i < NPHENO; i++) {
    const ph = P(i);
    const hexes = [ph.summer, ph.fresh, ph.autumnA, ph.autumnB, ph.blossom?.colour ?? 0xffffff, ph.barkA, ph.barkB];
    hexes.forEach((h, row) => {
      c.setHex(h);
      put(row, i, c.r, c.g, c.b);
    });
    put(7, i, ...ph.barkStyle);
    put(8, i, 1, 0, 0, 0);
  }
  const tableTex = new DataTexture(table, NPHENO, TABLE_ROWS, RGBAFormat, FloatType);
  tableTex.minFilter = tableTex.magFilter = NearestFilter;
  tableTex.needsUpdate = true;
  const uniforms: Record<string, IUniform> = {
    uTime: env.uTime,
    uWind: env.uWind,
    uSnowCover: env.uSnowCover,
    uWetness: env.uWetness,
    uStreetLights: env.uStreetLights,
    uSunDir: env.uSunDir,
    uSunColor: env.uSunColor,
    uViewPos: { value: viewPos },
    uLeafTex: { value: leafTex },
    uBarkTex: { value: barkTex },
    uAtlasSize: { value: atlasSize },
    uVegTable: { value: tableTex },
    uLitterDay: { value: 0 },
    uDirectAo: { value: opts.shadows ? 0.45 : 0.7 },
    uLampGain: { value: 1 },
  };
  const st: PhenoState = { coverage: 1, autumn: 0, fresh: 0, blossom: 0, litter: 0 };
  return {
    uniforms,
    viewPos,
    table: tableTex,
    setDay(day: number) {
      for (let i = 0; i < NPHENO; i++) {
        phenoState(P(i), day, st);
        put(8, i, st.coverage, st.autumn, st.fresh, st.blossom);
      }
      tableTex.needsUpdate = true;
      uniforms.uLitterDay.value = (1 - smooth(345, 365, day)) * (day > 200 ? 1 : 0) + (day < 45 ? 0.35 * (1 - smooth(10, 45, day)) : 0);
    },
  };
}

// ───────────────────────── GLSL ─────────────────────────

export const GLSL_COMMON = /* glsl */ `
uniform float uTime;
uniform vec2 uWind;
uniform vec3 uViewPos;
uniform vec2 uLodIn;
uniform vec2 uLodOut;
`;

const VERT_PARS = /* glsl */ `
${GLSL_COMMON}
attribute vec4 aVeg;
attribute vec4 aVeg2;
attribute vec4 aInst;
attribute vec4 aClip;
varying float vKind;
varying float vAo;
varying float vCardRand;
varying float vFadeIn;
varying float vFadeOut;
varying float vInstRand;
varying float vLamp;
varying vec2 vVegUv;
varying vec3 vWPos;
varying float vBaseY;
flat varying int vPheno;
flat varying int vCell;
`;

/** Wind + LOD fade. Expects `transformed` (local) and the attribute `normal`. */
const VERT_WIND = /* glsl */ `
vec3 vegOrigin = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
mat3 vegM = mat3(modelMatrix) * mat3(instanceMatrix);
float vegDist = distance(uViewPos, vegOrigin);
vFadeIn = smoothstep(uLodIn.x, uLodIn.y, vegDist);
vFadeOut = 1.0 - smoothstep(uLodOut.x, uLodOut.y, vegDist);
{
  float wspd = length(uWind);
  vec2 wdir = wspd > 0.05 ? uWind / wspd : vec2(0.7071, 0.7071);
  float str = clamp(wspd / 13.0, 0.0, 1.5);
  float ph = aInst.y * 6.2832;
  float gust = 0.5 + 0.5 * sin(uTime * 0.45 - dot(vegOrigin.xz, wdir) * 0.045 + ph * 0.3);
  gust *= 0.55 + 0.45 * sin(uTime * 0.19 + vegOrigin.x * 0.011 - vegOrigin.z * 0.007);
  float hW = max(0.0, transformed.y) * length(vegM[1]);
  float amp = aVeg.x * str * (0.3 + 0.9 * gust) * (0.011 * hW + 0.04);
  float fr = 1.5 / sqrt(4.0 + hW * 0.5);
  vec3 wd3 = vec3(wdir.x, 0.0, wdir.y);
  vec3 off = wd3 * amp * (0.65 + 0.35 * sin(uTime * fr * 6.2832 * 0.25 + ph));
  off += vec3(-wdir.y, 0.0, wdir.x) * amp * 0.3 * sin(uTime * fr * 1.7 + ph * 1.7);
  off += vec3(wdir.x, 0.25, wdir.y) * aVeg.x * str * 0.09 * sin(uTime * 2.4 + aVeg.y * 3.0 + ph) * (0.35 + gust);
  vec3 nW = normalize(vegM * normal);
  float flut = aVeg.z * (0.006 + 0.045 * str * (0.35 + gust));
  off += nW * flut * sin(uTime * (9.0 + 4.0 * aVeg2.y) + aVeg.y * 17.0 + dot(transformed, vec3(3.1, 2.3, 4.7)));
  // track clearance: crowns are pruned back to a vertical plane beside the tram envelope
  vec3 wp = vegOrigin + vegM * transformed + off;
  float sd = aClip.x * wp.x + aClip.y * wp.z + aClip.z;
  if (sd < 0.0 && wp.y < aClip.w) off += vec3(aClip.x, 0.0, aClip.y) * (-sd) * smoothstep(aClip.w, aClip.w - 1.5, wp.y);
  transformed += vec3(dot(vegM[0], off) / dot(vegM[0], vegM[0]), dot(vegM[1], off) / dot(vegM[1], vegM[1]), dot(vegM[2], off) / dot(vegM[2], vegM[2]));
}
vKind = aVeg.w;
vAo = aVeg2.x;
vCardRand = aVeg2.y;
vInstRand = aInst.y;
vLamp = aInst.z;
vPheno = int(aInst.x + 0.5);
vCell = int(aInst.w + 0.5);
vVegUv = uv;
vBaseY = vegOrigin.y;
`;

const VERT_COLLAPSE = /* glsl */ `
if (vFadeIn <= 0.0 || vFadeOut <= 0.0) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
vWPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
`;

export const GLSL_FRAG_COMMON = /* glsl */ `
uniform sampler2D uLeafTex;
uniform sampler2D uBarkTex;
uniform float uAtlasSize;
uniform sampler2D uVegTable;
uniform float uLitterDay;
#define VT(row, p) texelFetch(uVegTable, ivec2(p, row), 0)
#define SUMMER(p) VT(0, p).rgb
#define FRESH(p) VT(1, p).rgb
#define AUTA(p) VT(2, p).rgb
#define AUTB(p) VT(3, p).rgb
#define BLOSSOM(p) VT(4, p).rgb
#define BARKA(p) VT(5, p).rgb
#define BARKB(p) VT(6, p).rgb
#define BARKSTYLE(p) VT(7, p).rgb
#define PHENO(p) VT(8, p)
uniform float uSnowCover;
uniform float uWetness;
float vegBayer(vec2 p) {
  ivec2 i = ivec2(mod(p, 4.0));
  int k = i.x + i.y * 4;
  float m[16] = float[16](0., 8., 2., 10., 12., 4., 14., 6., 3., 11., 1., 9., 15., 7., 13., 5.);
  return (m[k] + 0.5) / 16.0;
}
float vegHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
/** Leaf colour for pheno p, per-leaf random r, card random cr, instance random ir. Returns alpha multiplier in .a */
vec4 vegLeafColour(int p, float r, float cr, float ir, float lum) {
  vec4 ph = PHENO(p);
  float keep = fract(r * 0.71 + cr * 0.43 + ir * 0.19);
  float a = keep < ph.x ? 1.0 : 0.0;
  vec3 g = mix(SUMMER(p), FRESH(p), ph.z) * (0.86 + 0.28 * ir);
  float turn = smoothstep(r - 0.18, r + 0.18, ph.y * 1.36 - 0.18 + (ir - 0.5) * 0.3 + (cr - 0.5) * 0.2);
  vec3 au = mix(AUTA(p), AUTB(p), fract(r * 5.31 + cr * 0.7));
  return vec4(mix(g, au, turn) * (0.5 + 0.8 * lum), a);
}
vec3 vegBark(int p, vec3 bt) {
  vec3 st = BARKSTYLE(p);
  float l = dot(bt, st) / max(0.001, st.x + st.y + st.z);
  return mix(BARKA(p), BARKB(p), l);
}
`;

const FRAG_PARS = /* glsl */ `
varying float vKind;
varying float vAo;
varying float vCardRand;
varying float vFadeIn;
varying float vFadeOut;
varying float vInstRand;
varying float vLamp;
varying vec2 vVegUv;
varying vec3 vWPos;
varying float vBaseY;
flat varying int vPheno;
flat varying int vCell;
${GLSL_FRAG_COMMON}
`;

/** Albedo + alpha. Defines vegAlb, vegA, vegLeaf, vegRough, vegSnow. */
const FRAG_ALBEDO = /* glsl */ `
float vegDither = vegBayer(gl_FragCoord.xy);
#ifdef VEG_DEPTH
  if (vFadeIn < 0.5 || vFadeOut < 0.5) discard;
#else
  if (vegDither < 1.0 - vFadeIn || vegDither >= vFadeOut) discard;
#endif
vec3 vegAlb = vec3(0.5);
float vegA = 1.0;
float vegLeaf = 0.0;
float vegRough = 0.88;
float vegSnowable = 1.0;
if (vKind < 0.5) {
  vec3 bt = texture2D(uBarkTex, vVegUv).rgb;
  vegAlb = vegBark(vPheno, bt);
  vegAlb *= 0.8 + 0.4 * vegHash(vec2(vInstRand * 91.0, 3.0));
  // green algae on the lower trunk
  float hRel = vWPos.y - vBaseY;
  vegAlb = mix(vegAlb, vegAlb * vec3(0.75, 0.9, 0.62), (1.0 - smoothstep(0.3, 2.5, hRel)) * 0.6 * (0.5 + 0.5 * bt.r));
} else {
  float cell = vKind > 1.5 ? 12.0 : float(vCell);
  vec2 cuv = (vec2(mod(cell, 4.0), floor(cell * 0.25)) + clamp(vVegUv, 0.004, 0.996)) * 0.25;
  vec4 t = texture2D(uLeafTex, cuv);
  vec2 dx = dFdx(cuv * uAtlasSize), dy = dFdy(cuv * uAtlasSize);
  float lod = 0.5 * log2(max(max(dot(dx, dx), dot(dy, dy)), 1e-6));
  // keep leaf coverage through the mips; fine twigs must stay thin (a haze, not blobs) when seen from afar
  vegA = t.a * (vKind > 1.5 ? 1.0 - 0.1 * clamp(lod - 2.0, 0.0, 4.0) : 1.0 + max(0.0, lod) * 0.28);
  // cells that carry petals (chestnut, cherry): mip-averaged petal/leaf texels land at mid B, treat them as petals
  bool petalCell = vKind < 1.5 && (vCell == 1 || vCell == 11);
  if (petalCell && t.b > 0.33) t.b = 1.0;
  if (vKind > 1.5 || (t.b > 0.33 && t.b < 0.75)) {
    vegAlb = BARKA(vPheno) * (0.55 + 0.6 * t.r);
    // fine twigs show through as the leaves fall (hidden inside a full summer crown)
    if (vKind > 1.5 && vCardRand * 0.9 + 0.05 < PHENO(vPheno).x) vegA = 0.0;
  } else if (t.b >= 0.75) {
    float b = PHENO(vPheno).w;
    vegA *= (fract(t.g * 3.7 + vCardRand * 1.3) < b * 1.1) ? 1.0 : 0.0;
    vegAlb = BLOSSOM(vPheno) * (0.72 + 0.32 * t.r);
    vegLeaf = 0.5;
    vegRough = 0.6;
  } else {
#ifdef VEG_LITTER
    vec4 ph = PHENO(vPheno);
    float amount = clamp((1.0 - ph.x) * 1.25 * max(ph.y, 0.6), 0.0, 1.0) * uLitterDay;
    float keep = fract(t.g * 0.71 + vInstRand * 0.37 + vCardRand * 0.21);
    vegA *= keep < amount ? 1.0 : 0.0;
    vec3 au = mix(AUTA(vPheno), AUTB(vPheno), fract(t.g * 5.31));
    au = mix(au, vec3(0.13, 0.08, 0.04), clamp(smoothstep(0.55, 1.0, fract(t.g * 3.3)) * 0.6 + (1.0 - uLitterDay) * 0.4, 0.0, 1.0));
    vegAlb = au * (0.5 + 0.8 * t.r);
    vegLeaf = 0.25;
    vegRough = 0.75;
#else
    vec4 lc = vegLeafColour(vPheno, t.g, vCardRand, vInstRand, t.r);
    vegAlb = lc.rgb;
    vegA *= lc.a;
    vegLeaf = 1.0;
    vegRough = 0.62;
#endif
  }
}
`;

/** Snow and wetness on albedo / roughness (needs the view-space normal `normal`). */
const FRAG_WEATHER = /* glsl */ `
{
  vec3 wn = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
  float up = vKind < 0.5 ? smoothstep(0.15, 0.6, wn.y) : smoothstep(-0.1, 0.55, wn.y) * (vegLeaf > 0.5 ? 0.85 : 0.6);
  float snow = clamp(uSnowCover * 1.3, 0.0, 1.0) * up;
  float wet = uWetness * (1.0 - snow);
  if (vKind < 0.5) {
    diffuseColor.rgb *= mix(1.0, 0.42, wet);
    vegRough = mix(vegRough, 0.38, wet);
  } else {
    diffuseColor.rgb *= mix(1.0, 0.8, wet);
    vegRough = mix(vegRough, 0.42, wet);
  }
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.88, 0.9, 0.94), snow * 0.92);
  vegRough = mix(vegRough, 0.8, snow);
}
`;

const FRAG_LIGHT_EXTRA = /* glsl */ `
{
  vec3 wn = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
  vec3 Vw = normalize(vWPos - cameraPosition);
  if (vegLeaf > 0.0) {
    float back = pow(max(dot(Vw, uSunDir), 0.0), 4.0);
    float wrap = max(-dot(wn, uSunDir), 0.0);
    outgoingLight += diffuseColor.rgb * RECIPROCAL_PI * uSunColor * (0.9 * back + 0.35 * wrap) * vAo * vegLeaf * smoothstep(-0.05, 0.05, uSunDir.y);
  }
  float hRel = vWPos.y - vBaseY;
  float lampH = (1.0 - smoothstep(6.0, 11.0, hRel)) * smoothstep(0.5, 3.0, hRel);
  float down = 0.45 + 0.55 * max(0.0, -wn.y);
  outgoingLight += diffuseColor.rgb * RECIPROCAL_PI * vec3(1.0, 0.72, 0.46) * (uLampGain * 9.0) * vLamp * uStreetLights * lampH * down;
}
`;

function patchVertex(shader: WebGLProgramParametersWithUniforms, beginOverride?: string): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
    .replace('#include <begin_vertex>', `${beginOverride ?? '#include <begin_vertex>'}\n${VERT_WIND}`)
    .replace('#include <project_vertex>', `#include <project_vertex>\n${VERT_COLLAPSE}`);
}

export interface VegMaterialOptions {
  lodIn: Vector2;
  lodOut: Vector2;
  /** Replaces three's begin_vertex (and beginnormal_vertex) for shader-deformed geometry. */
  beginVertex?: string;
  beginNormal?: string;
  vertexPars?: string;
  alphaToCoverage: boolean;
  name: string;
  key: string;
  /** Extra #defines for the fragment shader (e.g. VEG_LITTER). */
  defines?: string[];
}

export function createTreeMaterials(shared: VegShared, o: VegMaterialOptions): { material: MeshStandardMaterial; depth: MeshDepthMaterial } {
  const material = new MeshStandardMaterial({ side: DoubleSide, roughness: 0.85, metalness: 0, alphaTest: 0.5, alphaToCoverage: o.alphaToCoverage });
  material.name = o.name;
  const lod = { uLodIn: { value: o.lodIn }, uLodOut: { value: o.lodOut } };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared.uniforms, lod);
    patchVertex(shader, o.beginVertex);
    if (o.beginNormal) shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>', o.beginNormal);
    if (o.vertexPars) shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${o.vertexPars}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `${(o.defines ?? []).map((d) => `#define ${d}\n`).join('')}#include <common>\n${FRAG_PARS}\nuniform vec3 uSunDir;\nuniform vec3 uSunColor;\nuniform float uStreetLights;\nuniform float uDirectAo;\nuniform float uLampGain;`)
      .replace('#include <map_fragment>', `${FRAG_ALBEDO}\ndiffuseColor.rgb = vegAlb;\ndiffuseColor.a = clamp(vegA, 0.0, 1.0);`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>')
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>\nif (vKind > 0.5) { normal = normalize(vNormal); nonPerturbedNormal = normal; }\n${FRAG_WEATHER}\nroughnessFactor = vegRough;`)
      .replace(
        '#include <aomap_fragment>',
        `float vegSpec = vKind > 0.5 ? mix(0.12, 0.22, uWetness) : 1.0; // cards have bent normals: kill grazing Fresnel sheen
reflectedLight.indirectDiffuse *= vAo;
reflectedLight.indirectSpecular *= vAo * vegSpec;
reflectedLight.directDiffuse *= mix(1.0, vAo, uDirectAo);
reflectedLight.directSpecular *= vAo * vAo * vegSpec;`,
      )
      .replace('#include <opaque_fragment>', `${FRAG_LIGHT_EXTRA}\n#include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => `veg-${o.key}`;

  const depth = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, side: DoubleSide, alphaTest: 0.5 });
  depth.name = `${o.name} depth`;
  depth.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared.uniforms, lod);
    patchVertex(shader, o.beginVertex);
    if (o.beginNormal) shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>', o.beginNormal);
    if (o.vertexPars) shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${o.vertexPars}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#define VEG_DEPTH\n${(o.defines ?? []).map((d) => `#define ${d}\n`).join('')}#include <common>\n${FRAG_PARS}`)
      .replace('#include <map_fragment>', `${FRAG_ALBEDO}\ndiffuseColor.a = vegA;`);
  };
  depth.customProgramCacheKey = () => `veg-depth-${o.key}`;
  return { material, depth };
}

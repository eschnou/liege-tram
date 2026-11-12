/**
 * Crowd material: MeshStandardMaterial (scene lights, sun shadows, environment, fog) with dual-quaternion skinning
 * in the vertex shader. Per instance (data texture, CROWD_TEXELS texels, written by crowd.ts):
 *   t0 = rowA0 rowA1 fracA wB     clip A: two bone-texture rows + blend; weight of clip B
 *   t1 = rowB0 rowB1 fracB accent clip B; accent = packed sRGB 0xRRGGBB (umbrella canopy, backpack)
 *   t2..t4 = rgb multipliers for the clothing clusters 1..3 of the atlas mask (w unused)
 * Fragment: atlas colour; hair cards alpha-tested (alpha to coverage with MSAA); clothing recoloured by the mask;
 * rain darkens fabric; props use flat colours (part ids in assets.ts PART).
 */
import { DoubleSide, MeshDepthMaterial, MeshStandardMaterial, RGBADepthPacking, ShaderChunk, type DataTexture, type IUniform, type Texture } from 'three';
import type { EnvUniforms } from '../../../env/index.ts';
import { BONE_TEX_W, PART } from './assets.ts';
import { injectLife, type InstanceData } from '../shaderUtil.ts';

export const CROWD_TEXELS = 5;

const VERT_PARS = /* glsl */ `
attribute vec4 aBones;
attribute vec4 aWeights;
attribute float aPart;
uniform highp sampler2D uBones;
varying vec2 vAtlasUv;
flat varying float vPart;
flat varying vec3 vT1;
flat varying vec3 vT2;
flat varying vec3 vT3;
flat varying float vAccent;
#define NBONES __NB__
vec4 boneTex(int i) { return texelFetch(uBones, ivec2(i % ${BONE_TEX_W}, i / ${BONE_TEX_W}), 0); }
void dqAcc(inout vec4 R, inout vec4 D, inout vec4 ref, inout bool first, float row, int bone, float w) {
  if (w <= 0.0) return;
  int i = (int(row) * NBONES + bone) * 2;
  vec4 q = boneTex(i);
  vec4 d = boneTex(i + 1);
  if (first) { ref = q; first = false; }
  if (dot(q, ref) < 0.0) w = -w;
  R += q * w;
  D += d * w;
}
`;

const VERT_MAIN = /* glsl */ `
int lifeId = int(getIndirectIndex(gl_DrawID));
vec4 c0 = lifeTex(lifeId, 0);
vec4 c1 = lifeTex(lifeId, 1);
vT1 = lifeTex(lifeId, 2).rgb;
vT2 = lifeTex(lifeId, 3).rgb;
vT3 = lifeTex(lifeId, 4).rgb;
vAccent = c1.w;
vPart = aPart;
vAtlasUv = uv;
vec4 R = vec4(0.0), D = vec4(0.0), ref = vec4(0.0, 0.0, 0.0, 1.0);
bool first = true;
float wB = c0.w;
for (int k = 0; k < 4; k++) {
  float w = aWeights[k];
  if (w <= 0.0) continue;
  int b = int(aBones[k] + 0.5);
  float wa = w * (1.0 - wB);
  dqAcc(R, D, ref, first, c0.x, b, wa * (1.0 - c0.z));
  dqAcc(R, D, ref, first, c0.y, b, wa * c0.z);
  if (wB > 0.0) {
    float wb = w * wB;
    dqAcc(R, D, ref, first, c1.x, b, wb * (1.0 - c1.z));
    dqAcc(R, D, ref, first, c1.y, b, wb * c1.z);
  }
}
float len = length(R);
R /= len; D /= len;
vec3 P0 = position;
vec3 lifePos = P0 + 2.0 * cross(R.xyz, cross(R.xyz, P0) + R.w * P0) + 2.0 * (R.w * D.xyz - D.w * R.xyz + cross(R.xyz, D.xyz));
vec3 N0 = normal.xyz;
vec3 lifeNrm = N0 + 2.0 * cross(R.xyz, cross(R.xyz, N0) + R.w * N0);
`;

const FRAG_PARS = /* glsl */ `
uniform sampler2D uAtlas;
uniform float uWetness;
uniform float uNight;
uniform float uStreetLights;
uniform float uLampFill;
varying vec2 vAtlasUv;
flat varying float vPart;
flat varying vec3 vT1;
flat varying vec3 vT2;
flat varying vec3 vT3;
flat varying float vAccent;
vec3 unpackC(float f) {
  float r = floor(f / 65536.0);
  float g = floor(mod(f, 65536.0) / 256.0);
  float b = mod(f, 256.0);
  return pow(vec3(r, g, b) / 255.0, vec3(2.2));
}
`;

const FRAG_MAIN = /* glsl */ `
float lifeR = 0.8, lifeM = 0.0;
vec3 lifeE = vec3(0.0);
int part = int(vPart + 0.5);
vec3 col;
float cloth = 0.0;
if (part <= ${PART.hair}) {
  vec4 tx = texture2D(uAtlas, vAtlasUv);
  col = tx.rgb;
  if (part == ${PART.body}) {
    // clothing clusters from the mask (255 skin, 224 / 192 / 160 clusters 1..3)
    float m = (1.0 - tx.a) * 255.0 / 32.0;
    int ci = int(m + 0.5);
    vec3 tint = ci == 1 ? vT1 : ci == 2 ? vT2 : ci >= 3 ? vT3 : vec3(1.0);
    col *= tint;
    cloth = ci >= 1 ? 1.0 : 0.0;
    lifeR = mix(0.62, 0.86, cloth);
  } else if (part == ${PART.head}) {
    // alpha 255 = skin, 128 = painted hair, brows, eyes
    lifeR = mix(0.9, 0.56, smoothstep(0.6, 0.95, tx.a));
  } else {
    diffuseColor.a = tx.a;
    lifeR = 0.88;
  }
} else if (part == ${PART.solid}) {
  col = vec3(0.03); lifeR = 0.2;
} else if (part == ${PART.accent}) {
  col = unpackC(vAccent); lifeR = mix(0.62, 0.42, uWetness); cloth = 0.5;
} else if (part == ${PART.screen}) {
  col = vec3(0.02); lifeR = 0.1;
  lifeE = vec3(0.45, 0.6, 0.8) * (0.25 + 1.2 * uNight);
} else if (part == ${PART.fabric}) {
  col = unpackC(vAccent); lifeR = 0.8; cloth = 1.0;
} else {
  col = vec3(0.025); lifeR = 0.4;
}
col *= 1.0 - 0.2 * uWetness * cloth;
diffuseColor.rgb = col;
`;

export interface CrowdMaterials {
  material: MeshStandardMaterial;
  depth: MeshDepthMaterial;
  uniforms: Record<string, IUniform>;
}

export function createCrowdMaterials(data: InstanceData, bones: DataTexture, atlas: Texture, env: EnvUniforms, nBones: number, msaa: boolean): CrowdMaterials {
  const uniforms: Record<string, IUniform> = {
    uLifeData: { value: data.texture },
    uBones: { value: bones },
    uAtlas: { value: atlas },
    uWetness: env.uWetness,
    uNight: env.uNight,
    uStreetLights: env.uStreetLights,
    uLampFill: { value: 1.2 },
  };
  const vertPars = VERT_PARS.replace('__NB__', String(nBones));
  const material = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, metalness: 0, side: DoubleSide });
  material.name = 'life-crowd';
  material.alphaTest = 0.5;
  material.alphaToCoverage = msaa;
  material.onBeforeCompile = (shader) => {
    injectLife(shader, { uniforms, vertPars, vertMain: VERT_MAIN, fragPars: FRAG_PARS, fragMain: FRAG_MAIN, texels: CROWD_TEXELS });
    // double-sided only for the hair cards (normals baked outwards): never flip normals on back faces
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', ShaderChunk.normal_fragment_begin.replaceAll('normal *= faceDirection;', ''));
    // street lighting: the city's lamps light the ground with additive pools and only a few real lights exist near the
    // focus; give people the matching warm overhead fill when the street lights are on (no emission: they stay lit
    // surfaces, darker than the lamp pools they stand in)
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
      {
        vec3 upV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
        float wrap = 0.55 + 0.45 * dot(normal, upV);
        reflectedLight.indirectDiffuse += BRDF_Lambert(diffuseColor.rgb) * vec3(1.0, 0.86, 0.68) * (uLampFill * uStreetLights * uNight * wrap);
      }`,
    );
  };
  material.customProgramCacheKey = () => 'life-crowd-1';
  const depth = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, side: DoubleSide });
  depth.onBeforeCompile = (shader) => {
    injectLife(shader, { uniforms, vertPars, vertMain: VERT_MAIN.replace(/vT[123] = [^;]*;|vAccent = [^;]*;|vPart = [^;]*;|vAtlasUv = [^;]*;/g, ''), texels: CROWD_TEXELS }, true);
  };
  depth.customProgramCacheKey = () => 'life-crowd-depth-1';
  return { material, depth, uniforms };
}

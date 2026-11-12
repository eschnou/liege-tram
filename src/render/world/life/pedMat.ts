/**
 * Figure material: a rigidly skinned skeleton posed in the vertex shader from joint angles computed on the CPU
 * (pose.ts: walk / run / idle / sit / cycle / scooter / stumble / wheelchair, plus arm gestures), clothing colours
 * per region, optional parts toggled per instance, accessories (dog trot, rolling wheels). The same vertex code
 * drives the shadow depth material. Per-instance data layout: pose.ts (FIG_TEXELS texels).
 */
import { MeshDepthMaterial, MeshStandardMaterial, RGBADepthPacking, type IUniform } from 'three';
import type { EnvUniforms } from '../../env/index.ts';
import { BONE, JOINT, OPT, REGION } from './pedGeo.ts';
import { injectLife, type InstanceData } from './shaderUtil.ts';

export const FIG_TEXELS = 8;

export const MODE = { walk: 0, run: 1, idle: 2, sit: 3, cycle: 4, scooter: 5, stumble: 6, wheelchair: 7, dog: 8, object: 9 } as const;
export const GEST = { phone: 1, umbrella: 2, push: 4, leash: 8, suitcase: 16, pole: 32, elder: 64, shortSleeves: 128 } as const;

/** Gait cycle length (two steps) in metres for a figure of height scale hS at speed v. Shared with the CPU integration. */
export function cycleLength(v: number, hS: number, run: boolean): number {
  const vm = v / hS;
  return run ? hS * 2 * (0.75 + 0.28 * Math.min(vm, 4)) : hS * 2 * (0.42 + 0.26 * Math.min(vm, 2));
}

const defs = (o: Record<string, number>, p: string) => Object.entries(o).map(([k, v]) => `#define ${p}${k.toUpperCase()} ${v}`).join('\n');

const COMMON = /* glsl */ `
${defs(BONE, 'B_')}
${defs(REGION, 'R_')}
${defs(MODE, 'M_')}
${defs(GEST, 'G_')}
#define O_SKIRT ${OPT.skirt}
#define O_COAT ${OPT.coat}
#define O_PHONE ${OPT.phone}
`;

const VERT_PARS = /* glsl */ `
${COMMON}
attribute vec3 aInfo;
attribute vec4 aPivot;
uniform float uLifeTime;
flat varying vec4 vC1;
flat varying vec4 vC2;
flat varying vec3 vInfo;
flat varying float vOpts;
flat varying float vGest;
const float TAU = 6.2831853;
const float HIP_Y = ${JOINT.hipY.toFixed(4)};
const float HIP_X = ${JOINT.hipX.toFixed(4)};
const float KNEE_Y = ${JOINT.kneeY.toFixed(4)};
const float ANKLE_Y = ${JOINT.ankleY.toFixed(4)};
const float WAIST_Y = ${JOINT.waistY.toFixed(4)};
const float NECK_Y = ${JOINT.neckY.toFixed(4)};
const float SH_Y = ${JOINT.shY.toFixed(4)};
const float SH_X = ${JOINT.shX.toFixed(4)};
const float ELB_Y = ${JOINT.elbY.toFixed(4)};
mat3 lrx(float a) { float c = cos(a), s = sin(a); return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c); }
mat3 lry(float a) { float c = cos(a), s = sin(a); return mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c); }
mat3 lrz(float a) { float c = cos(a), s = sin(a); return mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0); }
void lrot(inout vec3 P, inout vec3 N, vec3 pv, mat3 R) { P = pv + R * (P - pv); N = R * N; }
`;

const VERT_MAIN = /* glsl */ `
int lifeId = int(getIndirectIndex(gl_DrawID));
vec4 q0 = lifeTex(lifeId, 0);
vec4 q5 = lifeTex(lifeId, 5);
vC1 = lifeTex(lifeId, 6); vC2 = lifeTex(lifeId, 7); vInfo = aInfo; vOpts = q5.z;
int bone = int(aInfo.x + 0.5);
int opts = int(q5.z + 0.5);
int mode = int(mod(q5.w, 16.0) + 0.5);
vGest = floor(q5.w / 16.0 + 0.01);
float hS = max(q5.x, 0.2);
vec3 lifePos = position;
vec3 lifeNrm = normal;
bool hidden = aInfo.z > -0.5 && ((opts >> int(aInfo.z + 0.5)) & 1) == 0;
if (hidden) {
  lifePos = vec3(0.0);
} else if (mode == M_DOG) {
  float amp = clamp(q0.y / 0.5, 0.0, 1.0);
  float ph = q0.x * TAU;
  float tt = uLifeTime + q0.z * 61.0;
  mat3 R = mat3(1.0);
  if (bone == B_LEGFL || bone == B_LEGRR) R = lrx(0.5 * amp * sin(ph));
  else if (bone == B_LEGFR || bone == B_LEGRL) R = lrx(-0.5 * amp * sin(ph));
  else if (bone == B_TAIL) R = lry(0.45 * sin(tt * (7.0 - 3.0 * amp))) * lrx(-0.3 * amp);
  else if (bone == B_DOGHEAD) R = lry(0.35 * sin(tt * 0.37) * (1.0 - amp)) * lrx(0.06 * sin(2.0 * ph) - 0.15 * (1.0 - amp) * step(0.0, sin(tt * 0.2)));
  lrot(lifePos, lifeNrm, aPivot.xyz, R);
  lifePos.y += 0.012 * amp * abs(sin(2.0 * ph));
  lifePos *= hS;
} else if (mode == M_OBJECT) {
  if (bone == B_WHEEL) lrot(lifePos, lifeNrm, aPivot.xyz, lrx(-q0.x / max(aPivot.w, 0.02)));
} else {
  // ───── human skeleton: angles computed on the CPU (pose.ts) ─────
  vec4 q1 = lifeTex(lifeId, 1);
  vec4 q2 = lifeTex(lifeId, 2);
  vec4 q3 = lifeTex(lifeId, 3);
  vec4 q4 = lifeTex(lifeId, 4);
  float hipL = q0.x, kneeL = q0.y, footL = q0.z, hipR = q0.w;
  float kneeR = q1.x, footR = q1.y, shL = q1.z, elL = q1.w;
  float abL = q2.x, shR = q2.y, elR = q2.z, abR = q2.w;
  float lean = q3.x, twist = q3.y, headN = q3.z, headT = q3.w;
  vec3 P = position;
  vec3 N = normal;
  if (bone == B_HEAD) {
    vec3 pn = vec3(0.0, NECK_Y, 0.0);
    P = pn + (P - pn) * q4.w;
    lrot(P, N, pn, lry(headT) * lrx(-headN));
  }
  bool armL = bone == B_UARML || bone == B_FARML;
  bool armR = bone == B_UARMR || bone == B_FARMR;
  if (bone == B_FARML) lrot(P, N, vec3(-SH_X * 1.04, ELB_Y, 0.0), lrx(elL));
  if (bone == B_FARMR) lrot(P, N, vec3(SH_X * 1.04, ELB_Y, 0.0), lrx(elR));
  if (armL) lrot(P, N, vec3(-SH_X, SH_Y, 0.0), lrz(abL) * lrx(shL));
  if (armR) lrot(P, N, vec3(SH_X, SH_Y, 0.0), lrz(abR) * lrx(shR));
  if (bone == B_TORSO || bone == B_HEAD || armL || armR) lrot(P, N, vec3(0.0, WAIST_Y, 0.0), lry(-twist * 1.6) * lrx(-lean));
  if (bone == B_FOOTL) lrot(P, N, vec3(-HIP_X * 1.05, ANKLE_Y, 0.0), lrx(footL - (hipL - kneeL)));
  if (bone == B_FOOTR) lrot(P, N, vec3(HIP_X * 1.05, ANKLE_Y, 0.0), lrx(footR - (hipR - kneeR)));
  if (bone == B_SHINL || bone == B_FOOTL) lrot(P, N, vec3(-HIP_X * 1.05, KNEE_Y, 0.0), lrx(-kneeL));
  if (bone == B_SHINR || bone == B_FOOTR) lrot(P, N, vec3(HIP_X * 1.05, KNEE_Y, 0.0), lrx(-kneeR));
  if (bone == B_THIGHL || bone == B_SHINL || bone == B_FOOTL) lrot(P, N, vec3(-HIP_X, HIP_Y, 0.0), lrx(hipL));
  if (bone == B_THIGHR || bone == B_SHINR || bone == B_FOOTR) lrot(P, N, vec3(HIP_X, HIP_Y, 0.0), lrx(hipR));
  lrot(P, N, vec3(0.0, HIP_Y, 0.0), lry(twist));
  P += q4.xyz;
  float wS = q5.y;
  P.x *= wS; P.z *= mix(1.0, wS, 0.6);
  lifePos = P * hS;
  lifeNrm = N;
}
`;

const FRAG_PARS = /* glsl */ `
${COMMON}
uniform float uWetness;
uniform float uNight;
flat varying vec4 vC1;
flat varying vec4 vC2;
flat varying vec3 vInfo;
flat varying float vOpts;
flat varying float vGest;
vec3 unpackC(float f) {
  float r = floor(f / 65536.0);
  float g = floor(mod(f, 65536.0) / 256.0);
  float b = mod(f, 256.0);
  return pow(vec3(r, g, b) / 255.0, vec3(2.2));
}
`;

const FRAG_MAIN = /* glsl */ `
float lifeR = 0.85, lifeM = 0.0;
vec3 lifeE = vec3(0.0);
int region = int(vInfo.y + 0.5);
int bone = int(vInfo.x + 0.5);
int opts = int(vOpts + 0.5);
int gest = int(vGest + 0.5);
bool coat = ((opts >> O_COAT) & 1) != 0;
bool skirt = ((opts >> O_SKIRT) & 1) != 0;
vec3 col = vec3(0.5);
float cloth = 1.0;
if (region == R_SKIN) { col = unpackC(vC1.x); lifeR = 0.55; cloth = 0.0; }
else if (region == R_HAIR) { col = unpackC(vC1.y); lifeR = 0.55; cloth = 0.0; }
else if (region == R_TOP) { col = coat ? unpackC(vC2.z) : unpackC(vC1.z); }
else if (region == R_BOTTOM) { col = (skirt && (bone == B_THIGHL || bone == B_THIGHR)) ? unpackC(vC2.w) : unpackC(vC1.w); }
else if (region == R_SHOES) { col = unpackC(vC2.x); lifeR = 0.45; }
else if (region == R_ACCENT) { col = unpackC(vC2.y); lifeR = 0.6; }
else if (region == R_LOWERLEG) { col = (skirt || ((gest & G_SHORTSLEEVES) != 0 && false)) ? unpackC(vC2.w) : unpackC(vC2.w); }
else if (region == R_DARK) {
  col = vec3(0.015); lifeR = 0.35; cloth = 0.0;
  if (int(vInfo.z + 0.5) == O_PHONE) lifeE = vec3(0.45, 0.6, 0.8) * (0.4 + 1.6 * uNight);
}
else if (region == R_UMBRELLA) { col = unpackC(vC2.y); lifeR = mix(0.45, 0.12, uWetness); cloth = 0.0; }
else if (region == R_SLEEVE) { col = coat ? unpackC(vC2.z) : ((gest & G_SHORTSLEEVES) != 0 ? unpackC(vC1.x) : unpackC(vC1.z)); }
else if (region == R_OUTER) { col = unpackC(vC2.z); }
else if (region == R_FUR) { col = unpackC(vC1.x); lifeR = 0.8; cloth = 0.0; }
else if (region == R_FUR2) { col = unpackC(vC1.y); lifeR = 0.7; cloth = 0.0; }
else if (region == R_METAL) { col = vec3(0.55); lifeR = 0.3; lifeM = 0.9; cloth = 0.0; }
else if (region == R_FABRIC) { col = unpackC(vC1.z); lifeR = 0.8; }
else if (region == R_WHITE) { col = vec3(0.75); }
// rain soaks clothes a little
col *= 1.0 - 0.18 * uWetness * cloth;
diffuseColor.rgb = col;
`;

export interface PedMaterials {
  material: MeshStandardMaterial;
  depth: MeshDepthMaterial;
}

export function createPedMaterials(data: InstanceData, env: EnvUniforms): PedMaterials {
  const uniforms: Record<string, IUniform> = {
    uLifeData: { value: data.texture },
    uLifeTime: env.uTime,
    uWetness: env.uWetness,
    uNight: env.uNight,
  };
  const material = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0 });
  material.name = 'life-figure';
  material.onBeforeCompile = (shader) => injectLife(shader, { uniforms, vertPars: VERT_PARS, vertMain: VERT_MAIN, fragPars: FRAG_PARS, fragMain: FRAG_MAIN, texels: FIG_TEXELS });
  material.customProgramCacheKey = () => 'life-figure-1';
  const depth = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
  depth.onBeforeCompile = (shader) => injectLife(shader, { uniforms, vertPars: VERT_PARS, vertMain: VERT_MAIN, texels: FIG_TEXELS }, true);
  depth.customProgramCacheKey = () => 'life-figure-depth-1';
  return { material, depth };
}

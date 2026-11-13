/**
 * Road-vehicle materials (BatchedMesh): material classes per vertex (PART), per-instance paint, lights driven by the
 * simulation flags, wheels that roll and steer, body pitch / roll, wet paint, snow on roofs.
 *
 * Lofted car bodies (PART.body, vehicleBody.ts) are classified per pixel (`bodyClass`): windows, pillars, frit, wipers,
 * shut lines, lamp clusters (head / DRL / projector / indicator, tail / brake / reversing / third brake light), grille,
 * cladding, underbody. Paint is a clear-coated base (MeshPhysicalMaterial outside the quest tier) reflecting the sky
 * environment; cabin surfaces (inside of the shell, seats, dashboard) are darkened by an occlusion term. At the near
 * level the window pixels are cut from the opaque body (`vCut`) and drawn by `createVehicleGlassMaterial` (tinted,
 * Fresnel-weighted transparency), so the cabin and the driver show through; other levels shade the windows opaque with
 * a faked interior (`lifeInterior`).
 *
 * Per-instance data (4 texels, see InstanceData):
 *   t0: paint rgb (linear), flags (VehicleFlag bits)
 *   t1: wheel roll angle, steer angle, body pitch, body roll
 *   t2: plate index, variant (display / livery / black roof), random 0..1 (blink phase, rim style), metalness
 *   t3: secondary colour rgb, lean-whole flag (1 = two-wheeler) + 2 * occupancy bits (1, 2 passengers; 4 no driver)
 */
import { DoubleSide, FrontSide, MeshDepthMaterial, MeshPhysicalMaterial, MeshStandardMaterial, RGBADepthPacking, ShaderChunk, type IUniform, type Texture } from 'three';
import type { EnvUniforms } from '../../env/index.ts';
import { DISPLAY_UV } from './atlas.ts';
import { injectLife, type InstanceData } from './shaderUtil.ts';
import { PART } from './vehicleGeo.ts';

const PARTDEF = Object.entries(PART).map(([k, v]) => `#define P_${k.toUpperCase()} ${v}`).join('\n');

const VERT_PARS = /* glsl */ `
${PARTDEF}
attribute float aPart;
attribute vec4 aWheel;
attribute vec2 aUv;
attribute vec4 aBody;
uniform float uCut;
flat varying vec4 vD0;
flat varying vec4 vD2;
flat varying vec4 vD3;
flat varying float vPart;
flat varying float vType;
flat varying float vCut;
varying vec3 vLocal;
varying vec3 vCamL;
varying vec2 vWheel;
varying vec2 vAUv;
varying vec4 vBody;
flat varying vec3 vInt;
`;

const VERT_MAIN = /* glsl */ `
int lifeId = int(getIndirectIndex(gl_DrawID));
vec4 lD0 = lifeTex(lifeId, 0);
vec4 lD1 = lifeTex(lifeId, 1);
vec4 lD2 = lifeTex(lifeId, 2);
vec4 lD3 = lifeTex(lifeId, 3);
float lifeRaw = aPart;
float lifeCutF = step(1023.5, lifeRaw);
lifeRaw -= lifeCutF * 1024.0;
vType = floor((lifeRaw + 0.5) / 32.0);
vPart = lifeRaw - vType * 32.0;
vCut = lifeCutF * uCut;
vD0 = lD0; vD2 = lD2; vD3 = lD3; vAUv = aUv; vBody = aBody;
vec3 lifePos = position;
vec3 lifeNrm = normal;
vLocal = position;
vWheel = vec2(0.0);
vInt = aWheel.xyz;
float wType = floor(aWheel.w + 1e-3);
bool isGlass = int(vPart + 0.5) == P_GLASS || int(vPart + 0.5) == P_BODY;
if (wType > 0.5 && !isGlass) {
  vec3 q = position - aWheel.xyz;
  float R = max(fract(aWheel.w), 0.05);
  vWheel = q.yz / R;
  if (wType < 2.5) {
    float a = lD1.x; float c = cos(a), s = sin(a);
    q = vec3(q.x, c * q.y - s * q.z, s * q.y + c * q.z);
    lifeNrm = vec3(lifeNrm.x, c * lifeNrm.y - s * lifeNrm.z, s * lifeNrm.y + c * lifeNrm.z);
  }
  if (wType > 1.5) {
    float a = lD1.y; float c = cos(a), s = sin(a);
    q = vec3(c * q.x + s * q.z, q.y, -s * q.x + c * q.z);
    lifeNrm = vec3(c * lifeNrm.x + s * lifeNrm.z, lifeNrm.y, -s * lifeNrm.x + c * lifeNrm.z);
  }
  lifePos = q + aWheel.xyz;
} else {
  // body pitch (about X) and roll (about Z) around a centre at 0.5 m
  vec3 q = lifePos - vec3(0.0, 0.5, 0.0);
  float a = lD1.z; float c = cos(a), s = sin(a);
  q = vec3(q.x, c * q.y - s * q.z, s * q.y + c * q.z);
  lifeNrm = vec3(lifeNrm.x, c * lifeNrm.y - s * lifeNrm.z, s * lifeNrm.y + c * lifeNrm.z);
  if (lD3.w < 0.5 || lD3.w > 1.5) {
    float b = lD1.w; float cb = cos(b), sb = sin(b);
    q = vec3(cb * q.x - sb * q.y, sb * q.x + cb * q.y, q.z);
    lifeNrm = vec3(cb * lifeNrm.x - sb * lifeNrm.y, sb * lifeNrm.x + cb * lifeNrm.y, lifeNrm.z);
  }
  lifePos = q + vec3(0.0, 0.5, 0.0);
}
if (lD3.w > 0.5 && lD3.w < 1.5) {
  // two-wheeler: lean the whole vehicle about the ground contact line
  float b = lD1.w; float cb = cos(b), sb = sin(b);
  lifePos = vec3(cb * lifePos.x - sb * lifePos.y, sb * lifePos.x + cb * lifePos.y, lifePos.z);
  lifeNrm = vec3(cb * lifeNrm.x - sb * lifeNrm.y, sb * lifeNrm.x + cb * lifeNrm.y, lifeNrm.z);
}
// camera in the vehicle frame (for the fake interior)
#ifdef USE_BATCHING
  mat3 lR = mat3(batchingMatrix);
  vCamL = transpose(lR) * (cameraPosition - batchingMatrix[3].xyz);
#else
  vCamL = cameraPosition;
#endif
`;

/** Per-pixel classification of the lofted bodies (shared by the body and the glass materials). */
const BODY_GLSL = /* glsl */ `
uniform highp sampler2D uBodyTex;
#define C_PAINT 0
#define C_GLASS 1
#define C_BLACK 2
#define C_HEAD 3
#define C_DRL 4
#define C_INDF 5
#define C_TAIL 6
#define C_INDR 7
#define C_REV 8
#define C_GRILLE 9
#define C_PLASTIC 10
#define C_BRAKE3 11
#define C_UNDER 12
#define C_PROJ 13
#define C_FRIT 14
#define C_ROOF 15
#define C_LIV2 16
#define C_DISP 17
vec4 bP(int t, int k) { return texelFetch(uBodyTex, ivec2(k, t), 0); }
/** signed distance inside a rounded rectangle from the distances to its four edges (positive inside) */
float rrect(float a, float b, float c, float d, float r) {
  vec2 q = vec2(min(a, b), min(c, d));
  if (q.x < r && q.y < r) return r - length(vec2(r) - q);
  return min(q.x, q.y);
}
float segD(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}
/** coverage of a line of half width w at signed distance d (fades out when thinner than a pixel) */
float lineAA(float d, float w, float fw) {
  float aa = max(fw, 1e-5);
  return clamp((w - abs(d)) / aa + 0.5, 0.0, 1.0) * min(1.0, 2.5 * w / aa);
}
/** Buses: windscreen wrapping the front corners, destination displays, window bays, kerb-side doors, lamp clusters, livery band. */
int busClass(float zF, float u, float sB, float sT, vec3 lp, int t, int flags, float L, vec4 fw, float fwy, float fwx, out float line, out float lampT) {
  float ax = abs(lp.x), y = lp.y;
  vec4 b9 = bP(t, 9), b10 = bP(t, 10), b11 = bP(t, 11), q4 = bP(t, 4), q5 = bP(t, 5), q6 = bP(t, 6), q7 = bP(t, 7);
  float wsD = b11.z;
  bool hasF = (flags & 512) == 0, hasR = (flags & 1024) == 0;
  if ((!hasF && zF < 0.12) || (!hasR && zF > L - 0.12)) return C_BLACK;
  bool front = hasF && zF < wsD;
  bool rear = hasR && zF > L - 0.3;
  // kerb-side doors (right, x > 0): two glazed leaves in black frames, full height
  if (lp.x > 0.0 && sT < 0.02 && u > 3.5 / 15.0) {
    for (int k = 0; k < 3; k++) {
      vec2 d = k == 0 ? b10.xy : k == 1 ? b10.zw : b11.xy;
      if (zF > d.x && zF < d.y) {
        float mid = (d.x + d.y) * 0.5;
        line = lineAA(zF - mid, 0.006, fw.x);
        if (sB < 0.0) return y < 0.62 ? C_BLACK : C_FRIT;
        float e = min(min(zF - d.x, d.y - zF), min(abs(zF - mid), -sT));
        return e > 0.045 ? C_GLASS : C_BLACK;
      }
    }
  }
  if (sT >= 0.0) {
    // destination display above the windscreen, side display by the front door, route number at the rear
    if (front && ax < 0.95 && sT > 0.04 && sT < 0.3) { lampT = 0.5 - lp.x / 1.9; line = (sT - 0.04) / 0.26; return C_DISP; }
    if (front && ax < 1.08 && sT < 0.36) return C_BLACK;
    if (lp.x > 0.0 && hasF && zF > 2.0 && zF < 3.4 && sT > 0.05 && sT < 0.22) { lampT = (3.4 - zF) / 1.4; line = (sT - 0.05) / 0.17; return C_DISP; }
    if (rear && ax < 0.42 && sT > 0.04 && sT < 0.22) { lampT = 0.5 + lp.x / 0.84; line = (sT - 0.04) / 0.18; return C_DISP; }
    return u > 13.5 / 15.0 ? C_LIV2 : C_PAINT;
  }
  if (sB > 0.0) {
    if (front) {
      float e = min(min(sB, -sT), wsD - zF);
      vec2 p = vec2(lp.x, y);
      float wd = min(segD(p, vec2(-1.0, 1.1), vec2(-0.2, 1.75)), segD(p, vec2(0.05, 1.1), vec2(0.85, 1.75)));
      if (wd < 0.012) return C_BLACK;
      return e < 0.05 ? C_FRIT : C_GLASS;
    }
    if (rear) return y > 1.8 && ax < 1.05 ? C_FRIT : C_PAINT;
    float c = zF - b9.x;
    if (zF < b9.x || zF > b9.w) return C_FRIT;
    float cell = c - floor(c / b9.y) * b9.y;
    float d = rrect(cell - b9.z * 0.5, b9.y - b9.z * 0.5 - cell, sB - 0.03, -sT - 0.03, 0.06);
    return d > 0.0 ? C_GLASS : C_FRIT;
  }
  // lower body
  if (hasF && zF < 0.5) {
    float hz = q4.w;
    if (ax > q4.z && y > q4.x && y < q4.y && zF < hz) {
      float e = min(min(y - q4.x, q4.y - y), ax - q4.z);
      lampT = (ax - q4.z) * 8.0;
      if (e < 0.012) return C_BLACK;
      if (y > q4.y - 0.035) return C_DRL;
      if (ax > q4.z + 0.3 || zF > hz - 0.08) return C_INDF;
      if (length(vec2(ax - q4.z - 0.1, y - (q4.x + q4.y) * 0.5 + 0.01)) < 0.055 || length(vec2(ax - q4.z - 0.23, y - (q4.x + q4.y) * 0.5 + 0.01)) < 0.055) return C_PROJ;
      return C_HEAD;
    }
    if (y < q6.w) return C_PLASTIC;
  }
  if (rear) {
    if (ax > q5.z && y > q5.x && y < q5.y && zF > L - q5.w - 0.1) {
      float e = min(min(y - q5.x, q5.y - y), ax - q5.z);
      lampT = (y - q5.x) / (q5.y - q5.x);
      if (e < 0.012) return C_BLACK;
      if (lampT < 0.2) return C_INDR;
      if (lampT > 0.45 && lampT < 0.58) return C_REV;
      return C_TAIL;
    }
    if (ax < 0.75 && y > 0.8 && y < 1.45) return C_GRILLE;
    if (y < 0.62) return C_PLASTIC;
  }
  if (u < 3.5 / 15.0) return C_PLASTIC;
  line = lineAA(y - 0.74, 0.008, fwy);
  return y < 0.74 ? C_LIV2 : C_PAINT;
}
int bodyClass(vec4 vb, vec3 lp, int t, vec4 fw, float fwy, float fwx, bool blackRoof, out float line, out float lampT) {
  line = 0.0; lampT = 0.0;
  float zF = vb.x, u = vb.y, sB = vb.z, sT = vb.w;
  float ax = abs(lp.x), y = lp.y;
  vec4 q0 = bP(t, 0), q1 = bP(t, 1), q2 = bP(t, 2), q3 = bP(t, 3), q7 = bP(t, 7);
  float cowl = q2.w, roofF = q3.x, roofR = q3.y, rg = q3.z, L = q3.w;
  int flags = int(q7.y + 0.5);
  float gc = q7.w;
  if (u < 2.5 / 15.0) return (zF < 0.3 || zF > L - 0.3) ? C_PLASTIC : C_UNDER;
  if ((flags & 128) != 0) return busClass(zF, u, sB, sT, lp, t, flags, L, fw, fwy, fwx, line, lampT);
  // ── side windows (between belt and glass top)
  if (sB > 0.0 && sT < 0.0) {
    float hgt = max(sB - sT, 1e-3);
    float tt = clamp(sB / hgt, 0.0, 1.0);
    float zs = q0.x + 0.06 * (1.0 - tt);
    float ze = mix(q0.w, q1.x, tt);
    float lo = zs, hi = ze;
    bool pil = false;
    if (q0.z > q0.y + 0.001) {
      float b0 = q0.y - 0.035 * tt, b1 = q0.z - 0.035 * tt;
      if (zF < b0) hi = min(hi, b0); else if (zF < b1) pil = true; else lo = max(lo, b1);
    }
    if (q1.z > q1.y + 0.001) {
      float d0 = q1.y - 0.03 * tt, d1 = q1.z - 0.03 * tt;
      if (zF < d0) hi = min(hi, d0); else if (zF < d1) pil = true; else lo = max(lo, d1);
    }
    float d = pil ? -1.0 : rrect(zF - lo, hi - zF, sB - 0.016, -sT - 0.012, 0.055);
    if (d > 0.0) return C_GLASS;
    if (pil || d > -0.02 || zF < zs + 0.03) return C_BLACK;
    return C_PAINT;
  }
  // ── windscreen, rear window, roof
  if (sT >= 0.0) {
    if (zF > cowl - 0.01 && zF < roofF + 0.03) {
      float d = rrect(zF - cowl - 0.025, (roofF - 0.04 - zF) * 1.5, sT - q1.w, 9.0, 0.04);
      if (d > 0.0) {
        vec2 p = vec2(lp.x, zF - cowl);
        float wd = min(segD(p, vec2(-0.7, 0.075), vec2(0.04, 0.12)), segD(p, vec2(0.0, 0.07), vec2(0.62, 0.135)));
        if (wd < 0.009) return C_BLACK;
        return d < 0.04 ? C_FRIT : C_GLASS;
      }
      return zF < cowl + 0.035 ? C_BLACK : C_PAINT;
    }
    if (zF > roofR - 0.02 && zF < rg) {
      if (zF < roofR + 0.03 && ax < 0.24 && (flags & 2) == 0) return C_BRAKE3;
      float d = rrect(zF - roofR - 0.03, rg - zF - 0.025, sT - q1.w * 1.25, 9.0, 0.06);
      if (d > 0.0 && (flags & 2) == 0) return d < 0.035 ? C_FRIT : C_GLASS;
      return C_PAINT;
    }
    if (zF >= roofF && zF <= roofR) return blackRoof && (flags & 8) != 0 ? C_ROOF : C_PAINT;
    if (zF < cowl) line = max(lineAA(sT - 0.05, 0.0024, fw.w), lineAA(zF - (cowl - 0.045), 0.0024, fw.x) * step(0.05, sT));
    else if ((flags & 4) != 0) line = max(lineAA(sT - 0.045, 0.0024, fw.w), lineAA(zF - (rg + 0.05), 0.0024, fw.x) * step(0.045, sT));
  }
  vec4 q4 = bP(t, 4), q5 = bP(t, 5), q6 = bP(t, 6), q8 = bP(t, 8);
  // ── headlamps (front corners, wrapping onto the wings)
  float hz = q4.w - (y - q4.x) * 0.7;
  float hy1 = q4.y + (ax - q4.z) * 0.06;
  if (zF < hz && ax > q4.z && y > q4.x && y < hy1) {
    float e = min(min(y - q4.x, hy1 - y), min(ax - q4.z, hz - zF));
    lampT = (ax - q4.z) * 12.0;
    if (e < 0.007) return C_BLACK;
    if (y > hy1 - 0.022 || (ax < q4.z + 0.03 && zF < 0.3)) return C_DRL;
    if (zF > hz - 0.1) return C_INDF;
    if (length(vec2(ax - q4.z - 0.12, y - (q4.x + hy1) * 0.5 + 0.008)) < 0.03) return C_PROJ;
    return C_HEAD;
  }
  // ── tail lamps
  float tz = L - q5.w + (y - q5.x) * 0.25;
  if (zF > tz && ax > q5.z && y > q5.x && y < q5.y) {
    float e = min(min(y - q5.x, q5.y - y), min(ax - q5.z, zF - tz));
    lampT = (y - q5.x) / max(q5.y - q5.x, 0.01);
    if (e < 0.006) return C_BLACK;
    if (ax < q5.z + 0.075 && zF > L - 0.3) return C_REV;
    if (y < q5.x + 0.03) return C_INDR;
    return C_TAIL;
  }
  bool frontFace = zF < 0.4;
  bool rearFace = zF > L - 0.45;
  // ── grille, upper slot, lower lip, rear diffuser
  if (frontFace) {
    if ((flags & 256) != 0 && y < q6.w) return C_PLASTIC;
    if (ax < q4.z && y > q4.x + 0.012 && y < q4.y - 0.028 && zF < 0.3) { lampT = 1.0; return C_GRILLE; }
    float gw = q6.z - (q6.y - y) * 0.35;
    if (y > q6.x && y < q6.y && ax < gw) {
      float e = min(min(y - q6.x, q6.y - y), gw - ax);
      return e < 0.012 ? C_BLACK : C_GRILLE;
    }
    if (y < gc + 0.1) return C_PLASTIC;
  }
  if (rearFace && y < gc + 0.13) return C_PLASTIC;
  // ── cladding (crossovers): rocker and arch lips
  if ((flags & 1) != 0) {
    float da = min(length(vec2(zF - q8.x, y - q8.z)), length(vec2(zF - q8.x - q8.y, y - q8.z))) - q8.w;
    if (u < 5.0 / 15.0 || (da < 0.06 && y > gc + 0.05) || y < gc + 0.2) return C_PLASTIC;
  }
  // ── shut lines
  if (sB < -0.012 && u > 3.5 / 15.0 && zF > 0.6 && zF < L - 0.5) {
    line = max(line, lineAA(zF - q2.x, 0.0022, fw.x));
    line = max(line, lineAA(zF - q2.y, 0.0022, fw.x));
    line = max(line, lineAA(zF - q2.z, 0.0022, fw.x));
  }
  if (zF < q8.x - q8.w - 0.03 && y < q4.x) line = max(line, lineAA(y - q6.w, 0.0022, fwy));
  if (zF > q8.x + q8.y + q8.w + 0.03 && y < q5.y) line = max(line, lineAA(y - q7.x, 0.0022, fwy));
  if (q7.z > 0.0 && zF > L - 0.25 && y > q7.x) line = max(line, lineAA(ax - q7.z, 0.0022, fwx));
  if ((flags & 2) != 0 && zF > L - 0.08 && y > q7.x) line = max(line, lineAA(lp.x, 0.0028, fwx));
  return C_PAINT;
}
`;

const FRAG_PARS = /* glsl */ `
${PARTDEF}
uniform sampler2D uAtlas;
uniform float uLifeTime;
uniform float uWetness;
uniform float uSnowCover;
uniform vec3 uSkyLight;
uniform float uHeadI;
uniform float uStreetLights;
flat varying vec4 vD0;
flat varying vec4 vD2;
flat varying vec4 vD3;
flat varying float vPart;
flat varying float vType;
flat varying float vCut;
varying vec3 vLocal;
varying vec3 vCamL;
varying vec2 vWheel;
varying vec2 vAUv;
varying vec4 vBody;
flat varying vec3 vInt;
${BODY_GLSL}
const vec4 DISP_UV = vec4(${DISPLAY_UV.join(', ')});
// red lamp emission pre-compensated for the cross-talk of three's ACES input matrix (red -> green): stays red when bright
const vec3 RED_E = vec3(1.0, -0.083, -0.02);
float lifeHash(float n) { return fract(sin(n * 127.1) * 43758.5453); }
float sphereHit(vec3 ro, vec3 rd, vec3 c, float r) {
  vec3 oc = ro - c; float b = dot(oc, rd); float h = b * b - (dot(oc, oc) - r * r);
  if (h < 0.0) return 1e9; float t = -b - sqrt(h); return t > 0.0 ? t : 1e9;
}
// light seen through the glass: dark cabin below the seat backs, the far windows above, occupants' heads
vec3 lifeInterior(vec3 ro, vec3 rd, vec3 prm, float occ) {
  float seatTop = prm.x;
  bool bus = prm.z < -50.0;
  float hw = bus ? 1.15 : 0.74;
  float tx = abs(rd.x) > 1e-4 ? (sign(rd.x) * hw - ro.x) / rd.x : 1e9;
  if (tx < 0.0) tx = 1e9;
  float z0 = bus ? -100.0 : prm.y - 0.95, z1 = bus ? 100.0 : max(prm.z, prm.y) + 0.75;
  float tz = abs(rd.z) > 1e-4 ? ((rd.z > 0.0 ? z1 : z0) - ro.z) / rd.z : 1e9;
  if (tz < 0.0) tz = 1e9;
  float te = min(tx, tz);
  vec3 pe = ro + rd * te;
  float through = smoothstep(seatTop - 0.02, seatTop + 0.06, pe.y);
  vec3 col = mix(uSkyLight * 0.03, uSkyLight * 0.32, through);
  float th = 1e9;
  if (bus) {
    // standing / seated passengers along the aisle
    float ta = abs(rd.x) > 1e-4 ? -ro.x / rd.x : 1e9;
    if (ta > 0.0 && ta < te) {
      vec3 pa = ro + rd * ta;
      float cell = floor(pa.z / 0.75);
      float hz = (cell + 0.5) * 0.75;
      float h = lifeHash(cell + occ * 13.0);
      float hy = 1.55 + 0.12 * lifeHash(cell * 3.1 + 1.0);
      if (h < 0.55 && length(vec2(pa.z - hz, (pa.y - hy) * 0.8)) < 0.12) th = ta;
      if (h < 0.55 && abs(pa.z - hz) < 0.2 && pa.y < hy - 0.1 && pa.y > hy - 0.65) th = min(th, ta);
    }
  } else {
    float hy = seatTop + 0.07;
    if (mod(floor(occ / 4.0), 2.0) < 0.5) th = min(th, sphereHit(ro, rd, vec3(-0.37, hy, prm.y + 0.05), 0.09));
    if (mod(occ, 2.0) > 0.5) th = min(th, sphereHit(ro, rd, vec3(0.37, hy, prm.y + 0.05), 0.1));
    if (prm.z > prm.y && mod(floor(occ / 2.0), 2.0) > 0.5) th = min(th, sphereHit(ro, rd, vec3(0.35, hy - 0.03, prm.z + 0.05), 0.1));
  }
  if (th < te) col = uSkyLight * 0.045;
  return col;
}
`;

const FRAG_MAIN = /* glsl */ `
float lifeR = 0.5, lifeM = 0.0;
float lifeAO = 1.0, lifeAOd = 1.0, lifeCC = 0.0, lifeCCR = 0.08;
vec3 lifeE = vec3(0.0);
vec4 fwB = fwidth(vBody);
float fwY = fwidth(vLocal.y), fwX = fwidth(vLocal.x);
int part = int(vPart + 0.5);
int flags = int(vD0.w + 0.5);
bool hl = (flags & 8) != 0;
bool brk = (flags & 1) != 0;
bool indL = (flags & 2) != 0;
bool indR = (flags & 4) != 0;
bool haz = (flags & 16) != 0;
bool siren = (flags & 32) != 0;
bool stopped = (flags & 64) != 0;
bool rev = (flags & 128) != 0;
float blink = step(0.5, fract(uLifeTime * 1.45 + vD2.z));
bool indOn = ((vLocal.x < 0.0 && indL) || (vLocal.x >= 0.0 && indR) || haz) && blink > 0.5;
vec3 col = vD0.rgb;
float upN = dot(normalize(vNormal), normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz));
float snow = 0.0;
float wetR = mix(1.0, 0.45, uWetness);
// lamps stay legible when they shrink to a few pixels (distance-compensated, no effect within 8 m)
float lampBoost = 1.0 + 1.6 * smoothstep(8.0, 28.0, length(vViewPosition));
// buses light their saloon from dusk
bool busI = (int(bP(int(vType + 0.5), 7).y + 0.5) & 128) != 0;
float saloonLit = busI ? uStreetLights : 0.0;
if (part == P_BODY) {
  float line, lampT;
  int c = bodyClass(vBody, vLocal, int(vType + 0.5), fwB, fwY, fwX, vD2.y < 2.5, line, lampT);
  if (c == C_GLASS && vCut > 0.5) discard;
  if (!gl_FrontFacing) {
    // cabin side of the shell: headliner, door cards, floor
    col = vBody.y > 0.72 ? vec3(0.07, 0.068, 0.064) : vec3(0.022);
    lifeR = 0.9; lifeAO = 0.3; lifeAOd = 0.35;
    if (busI) {
      col = vBody.y > 0.72 ? vec3(0.3, 0.29, 0.28) : vec3(0.06, 0.065, 0.075);
      lifeE = col * saloonLit * (vBody.y > 0.8 ? 3.0 : 0.35);
    }
  } else if (c == C_DISP) {
    vec2 uv = vec2(mix(DISP_UV.x, DISP_UV.z, clamp(lampT, 0.0, 1.0)), mix(DISP_UV.y, DISP_UV.w, clamp(line, 0.0, 1.0)));
    uv += vec2(floor(mod(vD2.y, 8.0) / 4.0) * 0.5, -mod(mod(vD2.y, 8.0), 4.0) * 0.0625);
    col = vec3(0.012); lifeR = 0.1; lifeCC = 1.0;
    lifeE = texture(uAtlas, uv).rgb * 3.0;
  } else if (c == C_PAINT || c == C_ROOF || c == C_LIV2) {
    col = c == C_ROOF ? vec3(0.006) : c == C_LIV2 ? vD3.rgb : vD0.rgb;
    lifeM = c == C_ROOF ? 0.0 : vD2.w * 0.75;
    lifeR = mix(0.42, 0.3, vD2.w) * wetR;
    lifeCC = 1.0; lifeCCR = mix(0.06, 0.025, uWetness);
    // road grime on the lower body
    float dirt = (1.0 - smoothstep(0.0, 0.32, vLocal.y - 0.12)) * 0.45;
    col = mix(col, vec3(0.045, 0.04, 0.034), dirt);
    lifeCC *= 1.0 - dirt * 0.8; lifeR = mix(lifeR, 0.7, dirt);
    col *= 1.0 - 0.9 * line; lifeCC *= 1.0 - line; lifeR = mix(lifeR, 0.9, line);
    snow = 1.0;
  } else if (c == C_GLASS) {
    col = vec3(0.006, 0.008, 0.009); lifeR = 0.03;
    vec3 rd = normalize(vLocal - vCamL);
    lifeE = lifeInterior(vLocal, rd, vInt, floor(vD3.w / 2.0)) * 0.6;
    snow = 0.6;
  } else if (c == C_FRIT) {
    col = vec3(0.006); lifeR = 0.06;
    snow = 0.6;
  } else if (c == C_BLACK) {
    col = vec3(0.01); lifeR = 0.16 * wetR; lifeCC = 0.6;
  } else if (c == C_PLASTIC) {
    col = vec3(0.022); lifeR = 0.72 * wetR;
    col *= 1.0 - 0.6 * line;
  } else if (c == C_UNDER) {
    col = vec3(0.014); lifeR = 0.9; lifeAO = 0.3; lifeAOd = 0.5;
  } else if (c == C_GRILLE) {
    vec2 g = vec2(vLocal.x * 30.0, vLocal.y * 34.0);
    g.x += 0.5 * mod(floor(g.y), 2.0);
    vec2 f = abs(fract(g) - 0.5);
    float mesh = smoothstep(0.3, 0.42, max(f.x, f.y));
    col = mix(vec3(0.003), vec3(0.035), mesh); lifeR = mix(0.9, 0.35, mesh); lifeM = 0.3 * mesh;
    lifeAO = mix(0.25, 1.0, mesh);
  } else if (c == C_HEAD || c == C_PROJ || c == C_DRL || c == C_INDF) {
    // clear lens over a chromed reflector
    lifeCC = 1.0; lifeCCR = 0.02;
    bool bike = vD3.w > 0.5 && vD3.w < 1.5;
    bool drl = !stopped && !bike;
    if (c == C_HEAD) {
      col = vec3(0.32) * (0.75 + 0.25 * sin(lampT * 6.0)); lifeM = 1.0; lifeR = 0.14;
      lifeE = vec3(1.0, 0.95, 0.86) * (hl ? 1.2 : 0.0);
    } else if (c == C_PROJ) {
      col = vec3(0.04); lifeR = 0.05;
      lifeE = vec3(1.0, 0.96, 0.9) * (hl ? uHeadI : 0.0);
    } else if (c == C_DRL) {
      col = vec3(0.6); lifeR = 0.2;
      lifeE = vec3(0.95, 0.97, 1.0) * (hl ? 16.0 : drl ? 9.0 : 0.0);
    } else {
      col = vec3(0.42, 0.34, 0.24); lifeM = 0.7; lifeR = 0.15;
      lifeE = vec3(1.0, 0.4, 0.02) * (indOn ? 9.0 : 0.0);
    }
  } else if (c == C_TAIL || c == C_INDR || c == C_REV || c == C_BRAKE3) {
    lifeCC = 1.0; lifeCCR = 0.02;
    if (c == C_TAIL) {
      float guide = 0.6 + 0.4 * smoothstep(0.35, 0.5, abs(fract(lampT * 3.0) - 0.5));
      col = vec3(0.14, 0.004, 0.004) * guide; lifeR = 0.08;
      lifeE = RED_E * ((hl ? 3.0 : 0.0) + (brk && !stopped ? 8.0 : 0.0)) * guide * lampBoost;
    } else if (c == C_INDR) {
      col = vec3(0.2, 0.04, 0.01); lifeR = 0.08;
      lifeE = (indOn ? vec3(1.0, 0.4, 0.02) * 9.0 : RED_E * (hl ? 1.2 : 0.0)) * lampBoost;
    } else if (c == C_REV) {
      col = vec3(0.4); lifeR = 0.08;
      lifeE = vec3(1.0) * (rev ? 8.0 : 0.0);
    } else {
      col = vec3(0.06, 0.003, 0.003); lifeR = 0.1;
      lifeE = RED_E * (brk && !stopped ? 6.0 : 0.0) * lampBoost;
    }
  }
} else if (part == P_GLASS) {
  col = vec3(0.01); lifeR = 0.05; lifeM = 0.0;
  vec3 rd = normalize(vLocal - vCamL);
  lifeE = lifeInterior(vLocal, rd, vInt, floor(vD3.w / 2.0)) * 0.6;
  snow = 0.6;
} else if (part == P_PAINT) {
  lifeR = mix(0.36, 0.14, uWetness); lifeM = vD2.w * 0.75; lifeCC = 1.0; lifeCCR = 0.05;
  snow = 1.0;
} else if (part == P_UNDER) {
  col = vec3(0.018); lifeR = 0.9;
} else if (part == P_TRIM) {
  col = vec3(0.022); lifeR = 0.45;
} else if (part == P_CHROME) {
  col = busI ? vec3(0.75, 0.6, 0.08) : vec3(0.72); lifeR = 0.2; lifeM = busI ? 0.3 : 1.0;
  lifeE = col * saloonLit * 1.5;
} else if (part == P_TYRE) {
  // tread darker and rougher than the sidewall
  float tread = smoothstep(0.96, 0.99, length(vWheel));
  col = vec3(mix(0.03, 0.017, tread)); lifeR = mix(mix(0.7, 0.9, tread), 0.45, uWetness);
} else if (part == P_RIM) {
  float r = length(vWheel) / 0.63;
  float ang = atan(vWheel.y, vWheel.x);
  float style = floor(fract(vD2.z * 7.31) * 4.0);
  float n = style < 0.5 ? 5.0 : style < 1.5 ? 10.0 : style < 2.5 ? 6.0 : 14.0;
  float a = fract(ang * n / 6.28318);
  float spoke;
  if (style < 0.5) spoke = max(1.0 - smoothstep(0.05, 0.09, abs(a - 0.36)), 1.0 - smoothstep(0.05, 0.09, abs(a - 0.64)));
  else if (style < 1.5) spoke = 1.0 - smoothstep(0.16 + 0.12 * (1.0 - r), 0.24 + 0.12 * (1.0 - r), abs(a - 0.5));
  else if (style < 2.5) spoke = 1.0 - smoothstep(0.2 + 0.2 * (1.0 - r), 0.26 + 0.2 * (1.0 - r), abs(a - 0.5));
  else spoke = 1.0 - smoothstep(0.24, 0.3, abs(a - 0.5)) * step(0.55, r) * step(r, 0.8);
  float hole = step(0.3, r) * step(r, 0.86) * (1.0 - spoke);
  if (style > 2.5) hole *= 0.0;
  vec3 alloy = fract(vD2.z * 3.7) < 0.22 ? vec3(0.05) : style > 2.5 ? vec3(0.3) : vec3(0.55);
  vec3 disc = vec3(0.14) * step(0.45, r);
  col = mix(alloy, disc, hole);
  if (r > 0.9) col = alloy * 1.15;
  if (r < 0.2) col = vec3(0.08);
  lifeR = mix(0.28, 0.6, hole); lifeM = mix(0.9, 0.6, hole); lifeAO = mix(1.0, 0.35, hole);
} else if (part == P_BIKERIM) {
  float r = length(vWheel);
  float ang = atan(vWheel.y, vWheel.x);
  float sp = abs(fract(ang * 16.0 / 6.28318) - 0.5);
  if (r < 0.84 && r > 0.07 && sp > 0.06 * (0.3 / max(r, 0.1))) discard;
  col = vec3(0.6); lifeR = 0.3; lifeM = 1.0;
} else if (part == P_HEAD) {
  col = vec3(0.5); lifeR = 0.08; lifeM = 0.6;
  bool bike = vD3.w > 0.5 && vD3.w < 1.5;
  float on = hl ? 1.0 : (!stopped && !bike ? 0.16 : 0.0);
  lifeE = vec3(1.0, 0.94, 0.84) * on * uHeadI;
} else if (part == P_TAIL) {
  col = vec3(0.22, 0.01, 0.01); lifeR = 0.15;
  float on = (hl ? 3.0 : 0.0) + (brk && !stopped ? 8.0 : 0.0);
  lifeE = RED_E * on * lampBoost;
} else if (part == P_BRAKE) {
  col = vec3(0.18, 0.01, 0.01); lifeR = 0.15;
  lifeE = vec3(1.0, 0.04, 0.02) * (brk && !stopped ? 13.0 : 0.0);
} else if (part == P_IND) {
  col = vec3(0.3, 0.14, 0.02); lifeR = 0.15;
  lifeE = vec3(1.0, 0.45, 0.02) * (indOn ? 14.0 : 0.0);
} else if (part == P_REV) {
  col = vec3(0.45); lifeR = 0.15;
  lifeE = vec3(1.0) * (rev ? 8.0 : 0.0);
} else if (part == P_PLATE) {
  float i = vD2.x;
  vec2 uv = vAUv + vec2(mod(i, 4.0) * 0.25, -floor(i / 4.0) * 0.125);
  col = texture(uAtlas, uv).rgb; lifeR = 0.45;
  if (vLocal.z > 0.0 && hl) lifeE = col * 0.35;
} else if (part == P_BEACON) {
  col = vec3(0.04, 0.08, 0.4); lifeR = 0.15;
  float ph = vLocal.x > 0.0 ? 0.5 : 0.0;
  float f = fract(uLifeTime * 2.6 + ph);
  float on = siren ? (step(f, 0.12) + step(0.24, f) * step(f, 0.36)) : 0.0;
  lifeE = vec3(0.1, 0.3, 1.0) * on * 45.0;
} else if (part == P_DISPLAY) {
  vec2 uv = vAUv + vec2(floor(mod(vD2.y, 8.0) / 4.0) * 0.5, -mod(mod(vD2.y, 8.0), 4.0) * 0.0625);
  vec3 t = texture(uAtlas, uv).rgb;
  col = vec3(0.02); lifeR = 0.3;
  lifeE = t * 3.0;
} else if (part == P_DECAL) {
  vec4 t = texture(uAtlas, vAUv);
  if (t.a < 0.5) discard;
  col = t.rgb; lifeR = 0.35;
  snow = 1.0;
} else if (part == P_LIVERY2) {
  col = vD3.rgb; lifeR = mix(0.4, 0.18, uWetness); lifeCC = 0.6;
  snow = 1.0;
} else if (part == P_TAXI) {
  vec4 t = texture(uAtlas, vAUv);
  col = t.a > 0.5 ? t.rgb : vec3(0.85, 0.65, 0.08); lifeR = 0.3;
  lifeE = col * (hl ? 2.2 : 0.6);
} else if (part == P_CHEQUER) {
  float c = mod(floor(vLocal.z / 0.3) + floor(vLocal.y / 0.3 + 0.5), 2.0);
  vec3 a = vD2.y < 0.5 ? vec3(0.85, 0.7, 0.02) : vec3(0.03, 0.1, 0.42);
  vec3 b = vD2.y < 0.5 ? vec3(0.03, 0.3, 0.08) : vec3(0.85, 0.7, 0.02);
  col = mix(a, b, c); lifeR = 0.3;
  lifeE = col * 0.15 * float(hl);
} else if (part == P_SEAT) {
  col = busI ? vec3(0.05, 0.06, 0.1) : vec3(0.03); lifeR = 0.92; lifeAO = 0.4; lifeAOd = 0.5;
  lifeE = col * saloonLit * 3.0;
} else if (part == P_CABIN) {
  col = busI ? vec3(0.06) : vec3(0.02); lifeR = 0.7; lifeAO = 0.35; lifeAOd = 0.45;
  lifeE = col * saloonLit * 3.0;
} else if (part == P_MIRROR) {
  col = vec3(0.03); lifeR = 0.02; lifeM = 1.0;
} else {
  col = vec3(0.1);
}
if (snow > 0.0 && uSnowCover > 0.0) {
  float s = uSnowCover * smoothstep(0.55, 0.85, upN) * snow;
  col = mix(col, vec3(0.92), s); lifeR = mix(lifeR, 0.8, s); lifeM *= 1.0 - s; lifeE *= 1.0 - s; lifeCC *= 1.0 - s;
}
diffuseColor.rgb = col;
`;

/** occlusion of cabin / wheel-well surfaces (replaces three's aomap chunk) */
const AO_FRAG = /* glsl */ `
reflectedLight.indirectDiffuse *= lifeAO;
reflectedLight.indirectSpecular *= lifeAO;
reflectedLight.directDiffuse *= lifeAOd;
reflectedLight.directSpecular *= lifeAOd;
#if defined( USE_CLEARCOAT )
  clearcoatSpecularIndirect *= lifeAO;
#endif
`;

export interface VehicleMaterialOpts {
  data: InstanceData;
  atlas: Texture;
  env: EnvUniforms;
  /** per-body-type parameters (vehicleBody.ts bodyParamTexture) */
  bodyTex: Texture;
  /** cheap tier: standard material, no clear coat, windows opaque */
  quest: boolean;
}

export function createVehicleMaterial(o: VehicleMaterialOpts): MeshStandardMaterial {
  const m = o.quest
    ? new MeshStandardMaterial({ color: 0xffffff, roughness: 0.5, metalness: 0 })
    : new MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.5, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.05 });
  m.name = 'life-vehicle';
  // the near level shows the cabin through cut windows: the inside of the shell must render
  m.side = o.quest ? FrontSide : DoubleSide;
  const uniforms: Record<string, IUniform> = {
    uLifeData: { value: o.data.texture },
    uAtlas: { value: o.atlas },
    uBodyTex: { value: o.bodyTex },
    uCut: { value: o.quest ? 0 : 1 },
    uLifeTime: o.env.uTime,
    uWetness: o.env.uWetness,
    uSnowCover: o.env.uSnowCover,
    uSkyLight: o.env.uAmbient,
    uHeadI: { value: 26 },
    uStreetLights: o.env.uStreetLights,
  };
  m.onBeforeCompile = (shader) => {
    injectLife(shader, { uniforms, vertPars: VERT_PARS, vertMain: VERT_MAIN, fragPars: FRAG_PARS, fragMain: FRAG_MAIN });
    let fs = shader.fragmentShader;
    fs = fs.replace('#include <aomap_fragment>', AO_FRAG);
    fs = fs.replace(
      '#include <lights_physical_fragment>',
      ShaderChunk.lights_physical_fragment
        .replace('material.clearcoat = clearcoat;', 'material.clearcoat = lifeCC;')
        .replace('material.clearcoatRoughness = clearcoatRoughness;', 'material.clearcoatRoughness = lifeCCR;'),
    );
    shader.fragmentShader = fs;
  };
  m.customProgramCacheKey = () => `life-vehicle-4-${o.quest ? 'q' : 'p'}`;
  return m;
}

const GLASS_MAIN = /* glsl */ `
float lifeR = 0.03, lifeM = 0.0;
vec3 lifeE = vec3(0.0);
vec4 fwB = fwidth(vBody);
float fwY = fwidth(vLocal.y), fwX = fwidth(vLocal.x);
int bt = int(vType + 0.5);
float line, lampT;
int c = bodyClass(vBody, vLocal, bt, fwB, fwY, fwX, false, line, lampT);
if (c != C_GLASS) discard;
vec4 g0 = bP(bt, 0), g3 = bP(bt, 3), g7 = bP(bt, 7);
int gFlags = int(g7.y + 0.5);
bool gBus = (gFlags & 128) != 0;
bool screen = gBus ? vBody.x < bP(bt, 11).z : vBody.w > 0.0 && vBody.x < g3.x + 0.1;
bool behindB = !gBus && vBody.x > max(g0.z, g0.x + 0.9) + 0.05;
bool privacy = (gFlags & 64) != 0;
float a = screen ? 0.3 : gBus ? 0.56 : 0.48;
if (behindB && privacy) a = 0.88;
a = mix(a, min(1.0, a + 0.25), uWetness);
float fres = pow(1.0 - clamp(abs(dot(normalize(vNormal), normalize(vViewPosition))), 0.0, 1.0), 4.0);
diffuseColor = vec4(vec3(0.01, 0.013, 0.014), mix(a, 1.0, fres));
`;

/** Transparent windows of the near level (one extra draw call, instances follow the body instances 1:1). */
export function createVehicleGlassMaterial(o: VehicleMaterialOpts): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.03, metalness: 0, transparent: true, depthWrite: false });
  m.name = 'life-vehicle-glass';
  const uniforms: Record<string, IUniform> = {
    uLifeData: { value: o.data.texture },
    uAtlas: { value: o.atlas },
    uBodyTex: { value: o.bodyTex },
    uCut: { value: 1 },
    uLifeTime: o.env.uTime,
    uWetness: o.env.uWetness,
    uSnowCover: o.env.uSnowCover,
    uSkyLight: o.env.uAmbient,
    uHeadI: { value: 26 },
    uStreetLights: o.env.uStreetLights,
  };
  m.onBeforeCompile = (shader) => {
    injectLife(shader, { uniforms, vertPars: VERT_PARS, vertMain: VERT_MAIN, fragPars: FRAG_PARS, fragMain: GLASS_MAIN });
  };
  m.customProgramCacheKey = () => 'life-vehicle-glass-2';
  return m;
}

const DEPTH_FRAG_PARS = /* glsl */ `
${PARTDEF}
flat varying float vPart;
varying vec2 vWheel;
`;
const DEPTH_FRAG_MAIN = /* glsl */ `
{
  int part = int(vPart + 0.5);
  if (part == P_DECAL || part == P_PLATE || part == P_DISPLAY) discard;
  if (part == P_BIKERIM) {
    float r = length(vWheel);
    float ang = atan(vWheel.y, vWheel.x);
    float sp = abs(fract(ang * 16.0 / 6.28318) - 0.5);
    if (r < 0.84 && r > 0.07 && sp > 0.06 * (0.3 / max(r, 0.1))) discard;
  }
}
`;

/** Shadow depth material: same wheel / body motion, see-through bicycle wheels. */
export function createVehicleDepthMaterial(data: InstanceData): MeshDepthMaterial {
  const m = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
  const uniforms: Record<string, IUniform> = { uLifeData: { value: data.texture }, uCut: { value: 0 } };
  m.onBeforeCompile = (shader) => {
    injectLife(shader, { uniforms, vertPars: VERT_PARS, vertMain: VERT_MAIN, fragPars: DEPTH_FRAG_PARS, fragMain: DEPTH_FRAG_MAIN }, true);
  };
  m.customProgramCacheKey = () => 'life-vehicle-depth-2';
  return m;
}


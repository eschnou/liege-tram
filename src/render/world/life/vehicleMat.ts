/**
 * One material for every road vehicle (BatchedMesh): material classes per vertex (PART), per-instance paint,
 * lights driven by the simulation flags, wheels that roll and steer, body pitch / roll, fake interior behind the
 * glass (seats, heads, light through the far windows), wet paint, snow on roofs.
 *
 * Per-instance data (4 texels, see InstanceData):
 *   t0: paint rgb (linear), flags (VehicleFlag bits)
 *   t1: wheel roll angle, steer angle, body pitch, body roll
 *   t2: plate index, variant (display / livery), blink phase, metalness
 *   t3: secondary colour rgb, lean-whole flag (1 = two-wheeler: roll about the ground) + 2 * occupancy bits
 */
import { MeshDepthMaterial, MeshStandardMaterial, RGBADepthPacking, type IUniform, type Texture } from 'three';
import type { EnvUniforms } from '../../env/index.ts';
import { injectLife, type InstanceData } from './shaderUtil.ts';
import { PART } from './vehicleGeo.ts';

const PARTDEF = Object.entries(PART).map(([k, v]) => `#define P_${k.toUpperCase()} ${v}`).join('\n');

const VERT_PARS = /* glsl */ `
${PARTDEF}
attribute float aPart;
attribute vec4 aWheel;
attribute vec2 aUv;
flat varying vec4 vD0;
flat varying vec4 vD2;
flat varying vec4 vD3;
flat varying float vPart;
varying vec3 vLocal;
varying vec3 vCamL;
varying vec2 vWheel;
varying vec2 vAUv;
flat varying vec3 vInt;
`;

const VERT_MAIN = /* glsl */ `
int lifeId = int(getIndirectIndex(gl_DrawID));
vec4 lD0 = lifeTex(lifeId, 0);
vec4 lD1 = lifeTex(lifeId, 1);
vec4 lD2 = lifeTex(lifeId, 2);
vec4 lD3 = lifeTex(lifeId, 3);
vD0 = lD0; vD2 = lD2; vD3 = lD3; vPart = aPart; vAUv = aUv;
vec3 lifePos = position;
vec3 lifeNrm = normal;
vLocal = position;
vWheel = vec2(0.0);
vInt = aWheel.xyz;
float wType = floor(aWheel.w + 1e-3);
bool isGlass = int(aPart + 0.5) == P_GLASS;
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

const FRAG_PARS = /* glsl */ `
${PARTDEF}
uniform sampler2D uAtlas;
uniform float uLifeTime;
uniform float uWetness;
uniform float uSnowCover;
uniform vec3 uSkyLight;
uniform float uHeadI;
flat varying vec4 vD0;
flat varying vec4 vD2;
flat varying vec4 vD3;
flat varying float vPart;
varying vec3 vLocal;
varying vec3 vCamL;
varying vec2 vWheel;
varying vec2 vAUv;
flat varying vec3 vInt;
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
    th = min(th, sphereHit(ro, rd, vec3(-0.37, hy, prm.y + 0.05), 0.09));
    if (mod(occ, 2.0) > 0.5) th = min(th, sphereHit(ro, rd, vec3(0.37, hy, prm.y + 0.05), 0.1));
    if (prm.z > 0.0 && mod(floor(occ / 2.0), 2.0) > 0.5) th = min(th, sphereHit(ro, rd, vec3(0.35, hy - 0.03, prm.z + 0.05), 0.1));
  }
  if (th < te) col = uSkyLight * 0.045;
  return col;
}
`;

const FRAG_MAIN = /* glsl */ `
float lifeR = 0.5, lifeM = 0.0;
vec3 lifeE = vec3(0.0);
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
vec3 col = vD0.rgb;
float upN = dot(normalize(vNormal), normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz));
float snow = 0.0;
if (part == P_PAINT) {
  lifeR = mix(0.36, 0.14, uWetness); lifeM = vD2.w;
  snow = 1.0;
} else if (part == P_GLASS) {
  col = vec3(0.01); lifeR = 0.05; lifeM = 0.0;
  vec3 rd = normalize(vLocal - vCamL);
  lifeE = lifeInterior(vLocal, rd, vInt, floor(vD3.w / 2.0)) * 0.6;
  snow = 0.6;
} else if (part == P_UNDER) {
  col = vec3(0.018); lifeR = 0.9;
} else if (part == P_TRIM) {
  col = vec3(0.028); lifeR = 0.5;
} else if (part == P_CHROME) {
  col = vec3(0.72); lifeR = 0.2; lifeM = 1.0;
} else if (part == P_TYRE) {
  col = vec3(0.022); lifeR = mix(0.85, 0.5, uWetness);
} else if (part == P_RIM) {
  float r = length(vWheel);
  float ang = atan(vWheel.y, vWheel.x);
  float spoke = smoothstep(0.32, 0.4, abs(fract(ang * 5.0 / 6.28318) - 0.5));
  float hole = step(0.22, r) * step(r, 0.56) * (1.0 - spoke);
  col = mix(vec3(0.5), vec3(0.03), hole); lifeR = mix(0.3, 0.8, hole); lifeM = 1.0 - hole;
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
  float on = (hl ? 5.0 : 0.0) + (brk && !stopped ? 16.0 : 0.0);
  lifeE = vec3(1.0, 0.04, 0.02) * on;
} else if (part == P_BRAKE) {
  col = vec3(0.18, 0.01, 0.01); lifeR = 0.15;
  lifeE = vec3(1.0, 0.04, 0.02) * (brk && !stopped ? 13.0 : 0.0);
} else if (part == P_IND) {
  col = vec3(0.3, 0.14, 0.02); lifeR = 0.15;
  bool left = vLocal.x < 0.0;
  float on = ((left && indL) || (!left && indR) || haz) ? blink : 0.0;
  lifeE = vec3(1.0, 0.45, 0.02) * on * 14.0;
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
  col = vD3.rgb; lifeR = mix(0.4, 0.18, uWetness);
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
  col = vec3(0.02); lifeR = 0.7;
} else {
  col = vec3(0.1);
}
if (snow > 0.0 && uSnowCover > 0.0) {
  float s = uSnowCover * smoothstep(0.55, 0.85, upN) * snow;
  col = mix(col, vec3(0.92), s); lifeR = mix(lifeR, 0.8, s); lifeM *= 1.0 - s; lifeE *= 1.0 - s;
}
diffuseColor.rgb = col;
`;

export interface VehicleMaterialOpts {
  data: InstanceData;
  atlas: Texture;
  env: EnvUniforms;
}

export function createVehicleMaterial(o: VehicleMaterialOpts): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.5, metalness: 0 });
  m.name = 'life-vehicle';
  const uniforms: Record<string, IUniform> = {
    uLifeData: { value: o.data.texture },
    uAtlas: { value: o.atlas },
    uLifeTime: o.env.uTime,
    uWetness: o.env.uWetness,
    uSnowCover: o.env.uSnowCover,
    uSkyLight: o.env.uAmbient,
    uHeadI: { value: 26 },
  };
  m.onBeforeCompile = (shader) => {
    injectLife(shader, { uniforms, vertPars: VERT_PARS, vertMain: VERT_MAIN, fragPars: FRAG_PARS, fragMain: FRAG_MAIN });
  };
  m.customProgramCacheKey = () => 'life-vehicle-1';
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
  const uniforms: Record<string, IUniform> = { uLifeData: { value: data.texture } };
  m.onBeforeCompile = (shader) => {
    injectLife(shader, { uniforms, vertPars: VERT_PARS, vertMain: VERT_MAIN, fragPars: DEPTH_FRAG_PARS, fragMain: DEPTH_FRAG_MAIN }, true);
  };
  m.customProgramCacheKey = () => 'life-vehicle-depth-1';
  return m;
}

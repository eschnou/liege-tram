/**
 * Mid-distance crowns: ONE generic geometry for every species, deformed in the vertex shader by the archetype's crown
 * envelope (the same envelope that guided the near model's growth), so all mid trees are a single draw call.
 * Geometry: a trunk, five scaffold limbs and ~200 leaf / twig cards spread through the crown volume, denser near the
 * surface. Card positions are stored in "crown space" (aCrown = radial x, radial z, height fraction, kind) and the
 * shader maps them to the instance's model space with per-instance archetype / model size (aInst2).
 */
import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import { Rng } from './rng.ts';
import { ARCHETYPES, type Archetype } from './species.ts';
import type { TreeSet } from './placement.ts';
import type { TreeModel } from './treegen.ts';

export function createMidCrown(low: boolean): BufferGeometry {
  const rng = new Rng(4242);
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], veg: number[] = [], veg2: number[] = [], crown: number[] = [], corner: number[] = [];
  const idx: number[] = [];
  const vert = (c: [number, number, number, number], k: [number, number, number], n: [number, number, number], u: number, v: number, sway: number, phase: number, flutter: number, kind: number, ao: number, rnd: number) => {
    crown.push(...c);
    corner.push(...k);
    nor.push(...n);
    pos.push(c[0], Math.max(0, c[2]), c[1]);
    uv.push(u, v);
    veg.push(sway, phase, flutter, kind);
    veg2.push(ao, rnd, 0, 0);
    return pos.length / 3 - 1;
  };
  // trunk
  const TR = low ? 6 : 8;
  const rings = 4;
  const b0 = pos.length / 3;
  for (let j = 0; j <= rings; j++) {
    for (let i = 0; i <= TR; i++) {
      const a = (i / TR) * Math.PI * 2;
      vert([Math.cos(a), Math.sin(a), j / rings, 0], [0, 0, 0], [Math.cos(a), 0, Math.sin(a)], (i / TR) * 2, j * 2, (j / rings) * 0.15, 0, 0, 0, 0.6 + 0.2 * (j / rings), 0);
    }
  }
  for (let j = 0; j < rings; j++) for (let i = 0; i < TR; i++) {
    const a = b0 + j * (TR + 1) + i, b = a + TR + 1;
    idx.push(a, b, a + 1, a + 1, b, b + 1);
  }
  // limbs: tubes from the crown base axis to points inside the crown
  const LR = low ? 3 : 5, LS = 4;
  const nL = 5;
  for (let l = 0; l < nL; l++) {
    const phi = (l / nL) * Math.PI * 2 + rng.range(-0.3, 0.3);
    const rf = rng.range(0.45, 0.65), tEnd = rng.range(0.45, 0.75);
    const phase = rng.next() * 6.28;
    const base = pos.length / 3;
    for (let j = 0; j <= LS; j++) {
      const f = j / LS;
      const cx = Math.cos(phi) * rf * Math.pow(f, 0.8), cz = Math.sin(phi) * rf * Math.pow(f, 0.8);
      const t = 0.05 + (tEnd - 0.05) * f;
      const dir = new Vector3(Math.cos(phi) * rf, (tEnd - 0.05) * 1.2, Math.sin(phi) * rf).normalize();
      const a1 = new Vector3().crossVectors(dir, new Vector3(0, 1, 0)).normalize();
      const a2 = new Vector3().crossVectors(dir, a1).normalize();
      const r = 0.22 * (1 - 0.75 * f);
      for (let i = 0; i <= LR; i++) {
        const a = (i / LR) * Math.PI * 2;
        const o = a1.clone().multiplyScalar(Math.cos(a)).addScaledVector(a2, Math.sin(a));
        vert([cx, cz, t, 1], [o.x * r, o.y * r, o.z * r], [o.x, o.y, o.z], i / LR, f * 3, 0.3 + 0.5 * f, phase, 0, 0, 0.45 + 0.3 * f, 0);
      }
    }
    for (let j = 0; j < LS; j++) for (let i = 0; i < LR; i++) {
      const a = base + j * (LR + 1) + i, b = a + LR + 1;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  // cards
  const nLeaf = low ? 140 : 320, nTwig = low ? 16 : 36;
  for (let c = 0; c < nLeaf + nTwig; c++) {
    const twig = c >= nLeaf;
    let t = 0;
    for (let k = 0; k < 8; k++) {
      t = rng.next();
      if (rng.next() < Math.pow(Math.sin(Math.PI * t), 0.6)) break;
    }
    const rf = twig ? rng.range(0.4, 0.85) : 0.35 + Math.pow(rng.next(), 0.45) * 0.6;
    const phi = rng.next() * Math.PI * 2;
    const cx = Math.cos(phi) * rf, cz = Math.sin(phi) * rf;
    const outv = new Vector3(cx, (t - 0.5) * 0.9, cz);
    if (outv.lengthSq() < 1e-4) outv.set(0, 1, 0);
    outv.normalize();
    const va = outv.clone().multiplyScalar(0.7).add(new Vector3(rng.gauss(), rng.gauss() + 0.2, rng.gauss()).multiplyScalar(0.35)).normalize();
    const nTry = outv.clone().add(new Vector3(rng.gauss(), rng.gauss(), rng.gauss()).multiplyScalar(0.6));
    const n = nTry.addScaledVector(va, -nTry.dot(va)).normalize();
    const ua = new Vector3().crossVectors(va, n).normalize();
    const size = rng.range(0.85, 1.2) * (twig ? 1.25 : 1);
    const ao = Math.min(1, (0.3 + 0.7 * Math.pow(rf, 1.6)) * (0.7 + 0.3 * t));
    const rnd = rng.next();
    const phase = rng.next() * 6.28;
    const base = pos.length / 3;
    const cs = [[-0.5, -0.06], [0.5, -0.06], [0.5, 0.94], [-0.5, 0.94]];
    const uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
    for (let k = 0; k < 4; k++) {
      const o = ua.clone().multiplyScalar(cs[k][0] * size).addScaledVector(va, cs[k][1] * size);
      vert([cx, cz, t, 2], [o.x, o.y, o.z], [n.x, n.y, n.z], uvs[k][0], uvs[k][1], Math.min(1.2, 0.35 + 0.5 * t + 0.4 * rf), phase, twig ? 0.3 : k < 2 ? 0.35 : 1, twig ? 2 : 1, ao, rnd);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setAttribute('aVeg', new BufferAttribute(new Float32Array(veg), 4));
  g.setAttribute('aVeg2', new BufferAttribute(new Float32Array(veg2), 4));
  g.setAttribute('aCrown', new BufferAttribute(new Float32Array(crown), 4));
  g.setAttribute('aCorner', new BufferAttribute(new Float32Array(corner), 3));
  g.setIndex(new BufferAttribute(new Uint16Array(idx), 1));
  g.computeBoundingSphere();
  g.name = 'tree mid crown';
  return g;
}

const N = ARCHETYPES.length;
const envA = (a: Archetype) => `vec4(${a.crownBase.toFixed(4)}, ${a.env[0].toFixed(4)}, ${a.env[1].toFixed(4)}, ${a.env[2].toFixed(4)})`;
const envB = (a: Archetype) => `vec4(${a.env[3].toFixed(4)}, ${(a.leafSize * 1.9).toFixed(4)}, ${(a.trunkR / a.nominalH).toFixed(5)}, ${a.excurrent ? 1 : 0})`;

export const MID_PARS = /* glsl */ `
attribute vec4 aCrown;
attribute vec3 aCorner;
attribute vec4 aInst2;
const vec4 MID_ENV_A[${N}] = vec4[${N}](${ARCHETYPES.map(envA).join(', ')});
const vec4 MID_ENV_B[${N}] = vec4[${N}](${ARCHETYPES.map(envB).join(', ')});
float midShape(vec4 A, vec4 B, float t) {
  if (t <= 0.0 || t >= 1.0) return 0.0;
  float p = A.y;
  if (t < p) { float v = 1.0 - t / p; return pow(max(0.0, 1.0 - v * v), A.z); }
  float u = (t - p) / (1.0 - p);
  return pow(max(0.0, 1.0 - pow(u, A.w)), B.x);
}
vec3 midPosition(out vec3 nrm) {
  int ai = int(aInst2.x + 0.5);
  vec4 A = MID_ENV_A[ai];
  vec4 B = MID_ENV_B[ai];
  float mh = aInst2.y, mr = aInst2.z;
  float cb = A.x * mh;
  float ch = mh - cb;
  float kind = aCrown.w;
  if (kind < 0.5) {
    float top = B.w > 0.5 ? mh * 0.9 : cb + ch * 0.22;
    float y = aCrown.z * top;
    float r = B.z * mh * (1.0 - 0.55 * aCrown.z) * (1.0 + 0.4 * exp(-y * 2.0));
    nrm = vec3(aCrown.x, 0.0, aCrown.y);
    return vec3(aCrown.x * r, y, aCrown.y * r);
  }
  float t = clamp(aCrown.z, 0.002, 0.998);
  float y = cb + t * ch;
  float s = midShape(A, B, t);
  vec3 c = vec3(aCrown.x * s * mr, y, aCrown.y * s * mr);
  if (kind < 1.5) {
    nrm = normalize(aCorner + vec3(1e-5));
    return c + aCorner * (B.z * mh * 2.4);
  }
  vec3 cc = vec3(0.0, cb + ch * 0.5, 0.0);
  vec3 o = (c - cc) / vec3(mr * mr, ch * ch * 0.25, mr * mr);
  nrm = normalize(normalize(o + vec3(0.0, 1e-4, 0.0)) * 0.75 + normal * 0.25);
  return c + aCorner * B.y;
}
`;

export const MID_BEGIN_NORMAL = /* glsl */ `
vec3 midNrmTmp;
midPosition(midNrmTmp);
vec3 objectNormal = midNrmTmp;
#ifdef USE_TANGENT
  vec3 objectTangent = vec3(tangent.xyz);
#endif
`;

export const MID_BEGIN = /* glsl */ `
vec3 midNrmTmp2;
vec3 transformed = midPosition(midNrmTmp2);
`;

/** Per-instance (archetype, model height, model radius). */
export function midInstanceData(trees: TreeSet, models: TreeModel[][]): (i: number, out: Float32Array, o: number) => void {
  return (i, out, o) => {
    const m = models[trees.arch[i]][trees.variant[i]];
    out[o] = trees.arch[i];
    out[o + 1] = m.height;
    out[o + 2] = m.radius;
    out[o + 3] = 0;
  };
}

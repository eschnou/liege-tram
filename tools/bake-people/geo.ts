/**
 * Geometry part of the people bake: extract the skinned mesh of a Rocketbox FBX into character space (welded, face
 * bones folded into the head, 4 influences), build levels of detail with meshoptimizer (per material part: body and
 * head keep their borders so the neck seam never opens; hair cards are thinned, then dropped at the far level).
 */
import { MeshoptSimplifier } from 'meshoptimizer';
import { Matrix3, Matrix4, Vector3, type BufferGeometry, type Object3D, type SkinnedMesh } from 'three';
import { RF, keptIndex } from './skeleton.ts';

/** Material parts; `solid` = untextured accessory (glasses), drawn in a flat dark colour. */
export const PART = { body: 0, head: 1, hair: 2, solid: 3 } as const;

export interface CharMesh {
  pos: Float32Array;
  nrm: Float32Array;
  uv: Float32Array;
  part: Uint8Array;
  idx: Uint8Array;
  w: Float32Array;
  /** triangles of each part */
  tris: Uint32Array[];
  height: number;
}

export function extractMesh(root: Object3D): CharMesh {
  root.updateMatrixWorld(true);
  let mesh: SkinnedMesh | null = null;
  root.traverse((o) => {
    if ((o as SkinnedMesh).isSkinnedMesh) mesh = o as SkinnedMesh;
  });
  if (!mesh) throw new Error('no skinned mesh');
  const m = mesh as SkinnedMesh;
  const g = m.geometry as BufferGeometry;
  const P = g.getAttribute('position'), N = g.getAttribute('normal'), T = g.getAttribute('uv');
  const SI = g.getAttribute('skinIndex'), SW = g.getAttribute('skinWeight');
  const mats = (Array.isArray(m.material) ? m.material : [m.material]).map((x) => x.name);
  const partOfMat = mats.map((n) => (/opacity/i.test(n) ? PART.hair : /head/i.test(n) ? PART.head : /body/i.test(n) ? PART.body : (console.warn(`  material ${n} → flat`), PART.solid)));
  const toChar = new Matrix4().multiplyMatrices(RF, new Matrix4().makeScale(0.01, 0.01, 0.01)).multiply(m.matrixWorld);
  const nm = new Matrix3().getNormalMatrix(toChar);
  const boneMap = m.skeleton.bones.map((b) => keptIndex(b));
  const nv = P.count;
  const partOf = new Uint8Array(nv);
  for (const gr of g.groups) partOf.fill(partOfMat[gr.materialIndex ?? 0], gr.start, gr.start + gr.count);
  // weld
  const key = new Map<string, number>();
  const remap = new Uint32Array(nv);
  const pos: number[] = [], nrm: number[] = [], uv: number[] = [], part: number[] = [], idx: number[] = [], w: number[] = [];
  const v = new Vector3(), n = new Vector3();
  let wrapped = 0;
  for (let i = 0; i < nv; i++) {
    v.fromBufferAttribute(P, i).applyMatrix4(toChar);
    n.fromBufferAttribute(N, i).applyMatrix3(nm).normalize();
    let u = T.getX(i), t = T.getY(i);
    if (u < -1e-4 || u > 1.0001 || t < -1e-4 || t > 1.0001) {
      wrapped++;
      u -= Math.floor(u);
      t -= Math.floor(t);
    }
    const k = `${Math.round(v.x * 1e5)},${Math.round(v.y * 1e5)},${Math.round(v.z * 1e5)},${Math.round(n.x * 500)},${Math.round(n.y * 500)},${Math.round(n.z * 500)},${Math.round(u * 1e5)},${Math.round(t * 1e5)},${partOf[i]}`;
    let j = key.get(k);
    if (j === undefined) {
      j = pos.length / 3;
      key.set(k, j);
      pos.push(v.x, v.y, v.z);
      nrm.push(n.x, n.y, n.z);
      uv.push(u, t);
      part.push(partOf[i]);
      // influences: fold dropped bones into their kept ancestor, keep the 4 largest
      const acc = new Map<number, number>();
      for (let q = 0; q < 4; q++) {
        const wq = SW.getComponent(i, q);
        if (wq <= 0) continue;
        const b = boneMap[SI.getComponent(i, q)];
        acc.set(b, (acc.get(b) ?? 0) + wq);
      }
      const list = [...acc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
      const sum = list.reduce((s, e) => s + e[1], 0) || 1;
      for (let q = 0; q < 4; q++) {
        idx.push(list[q] ? list[q][0] : 0);
        w.push(list[q] ? list[q][1] / sum : 0);
      }
    }
    remap[i] = j;
  }
  if (wrapped) console.warn(`  ${wrapped} vertices with UVs outside 0..1 (wrapped)`);
  const tris: number[][] = [[], [], [], []];
  for (let i = 0; i < nv; i += 3) {
    const a = remap[i], b = remap[i + 1], c = remap[i + 2];
    if (a === b || b === c || a === c) continue;
    // untextured extras (Business_Female_02's glasses: lens + frame in one alpha-mapped texture we do not ship) are dropped
    if (partOf[i] === PART.solid) continue;
    tris[partOf[i]].push(a, b, c);
  }
  let top = -Infinity;
  for (let i = 1; i < pos.length; i += 3) top = Math.max(top, pos[i]);
  return {
    pos: new Float32Array(pos), nrm: new Float32Array(nrm), uv: new Float32Array(uv), part: new Uint8Array(part),
    idx: new Uint8Array(idx), w: new Float32Array(w), tris: tris.map((t) => new Uint32Array(t)), height: top,
  };
}

export interface Lod {
  /** vertex indices (into the welded mesh) used by this level, and its triangles re-indexed into that list */
  verts: Uint32Array;
  index: Uint16Array;
}

/**
 * Levels of detail. `budget` is the total triangle target; parts are given shares of it (hair share 0 drops it).
 */
export async function makeLod(m: CharMesh, budget: number, hairShare: number, error: number): Promise<Lod> {
  await MeshoptSimplifier.ready;
  const total = m.tris.reduce((s, t) => s + t.length, 0);
  const nv = m.pos.length / 3;
  const attrs = new Float32Array(nv * 5);
  for (let i = 0; i < nv; i++) {
    attrs.set([m.nrm[i * 3], m.nrm[i * 3 + 1], m.nrm[i * 3 + 2], m.uv[i * 2], m.uv[i * 2 + 1]], i * 5);
  }
  const out: number[] = [];
  const hairT = m.tris[2].length / 3;
  const bodyHeadT = (m.tris[0].length + m.tris[1].length + m.tris[3].length) / 3;
  const hairBudget = Math.min(hairT, Math.round(budget * hairShare));
  const restBudget = budget - hairBudget;
  for (let p = 0; p < 4; p++) {
    const src = m.tris[p];
    if (!src.length) continue;
    const ntri = src.length / 3;
    let target = p === 2 ? hairBudget : Math.round((restBudget * ntri) / Math.max(1, bodyHeadT));
    if (budget >= total / 3) target = ntri; // keep everything
    if (target <= 0) continue;
    if (target >= ntri) {
      out.push(...src);
      continue;
    }
    const flags: ('LockBorder' | 'Prune')[] = p === 2 ? [] : ['LockBorder'];
    const [res] = MeshoptSimplifier.simplifyWithAttributes(src, m.pos, 3, attrs, 5, [0.25, 0.25, 0.25, 1.5, 1.5], null, target * 3, error, flags);
    out.push(...res);
  }
  // compact
  const used = new Map<number, number>();
  const verts: number[] = [];
  const index = new Uint16Array(out.length);
  out.forEach((v, i) => {
    let j = used.get(v);
    if (j === undefined) {
      j = verts.length;
      used.set(v, j);
      verts.push(v);
    }
    index[i] = j;
  });
  if (verts.length > 65535) throw new Error('LOD too large for 16-bit indices');
  return { verts: new Uint32Array(verts), index };
}

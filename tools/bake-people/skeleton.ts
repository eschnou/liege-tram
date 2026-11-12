/**
 * Skeleton handling for the bake: the reduced bone set shared by every Rocketbox character (3ds Max Biped rig, face
 * bones folded into the head), class skeletons (rest pose in character space), clip sampling, forward kinematics,
 * two-bone IK. Character space: metres, +Y up, the character faces -Z (the FBX faces +Z: RF turns it round), right
 * hand towards +X.
 */
import { AnimationMixer, Bone, Matrix4, Object3D, Quaternion, Vector3, type SkinnedMesh } from 'three';

export const norm = (n: string) => n.replace(/^Bip0\d(?=_|$)/, 'Bip01');

const FINGERS = ['Finger0', 'Finger01', 'Finger02', 'Finger1', 'Finger11', 'Finger12', 'Finger2', 'Finger21', 'Finger22', 'Finger3', 'Finger31', 'Finger32', 'Finger4', 'Finger41', 'Finger42'];
const arm = (s: string) => [`Bip01_${s}_Clavicle`, `Bip01_${s}_UpperArm`, `Bip01_${s}_Forearm`, `Bip01_${s}_Hand`, ...FINGERS.map((f) => `Bip01_${s}_${f}`)];
const leg = (s: string) => [`Bip01_${s}_Thigh`, `Bip01_${s}_Calf`, `Bip01_${s}_Foot`, `Bip01_${s}_Toe0`];

/** Kept bones, parents before children. */
export const BONES = ['Bip01', 'Bip01_Pelvis', 'Bip01_Spine', 'Bip01_Spine1', 'Bip01_Spine2', 'Bip01_Neck', 'Bip01_Head', ...arm('L'), ...arm('R'), ...leg('L'), ...leg('R')];
export const NB = BONES.length;
export const BI = Object.fromEntries(BONES.map((n, i) => [n, i])) as Record<string, number>;
/** Bones whose local translation is animated by the mocap (hip sway, shoulder shrug), stored as deltas from rest. */
export const POS_BONES = ['Bip01_Spine', 'Bip01_L_Clavicle', 'Bip01_R_Clavicle', 'Bip01_L_Thigh', 'Bip01_R_Thigh'].map((n) => BI[n]);

export const RF = new Matrix4().makeRotationY(Math.PI);
const CM = 0.01;

export interface Skel {
  parent: number[];
  /** local rest translation (metres; the root's is relative to the FBX origin) */
  restPos: Vector3[];
  restQuat: Quaternion[];
  /** rest world matrices in character space, and their inverses (bind = rest for every Rocketbox character) */
  world: Matrix4[];
  bindInv: Matrix4[];
}

export interface Frame {
  root: Vector3;
  q: Quaternion[];
  /** local translation deltas from the class rest for POS_BONES */
  dpos: Vector3[];
}

/** Bones of an FBX hierarchy by normalized name. */
export function bonesOf(root: Object3D): Map<string, Object3D> {
  const m = new Map<string, Object3D>();
  root.traverse((o) => {
    if ((o as Bone).isBone) m.set(norm(o.name), o);
  });
  return m;
}

/** Nearest kept ancestor index of an FBX object (by name), -1 at the top. */
export function keptIndex(o: Object3D | null): number {
  while (o) {
    const i = BI[norm(o.name)];
    if (i !== undefined) return i;
    o = o.parent;
  }
  return -1;
}

const _m = new Matrix4(), _m2 = new Matrix4(), _s = new Vector3();

/** Local transforms of the kept bones relative to their kept parent, from FBX world matrices (cm). */
function localsFrom(bones: Map<string, Object3D>, pos: Vector3[], quat: Quaternion[]): void {
  for (let i = 0; i < NB; i++) {
    const b = bones.get(BONES[i]);
    if (!b) throw new Error(`missing bone ${BONES[i]}`);
    if (i === 0) _m.copy(b.matrixWorld);
    else _m.copy(bones.get(BONES[keptParentOf(bones, i)])!.matrixWorld).invert().multiply(b.matrixWorld);
    _m.decompose(pos[i], quat[i], _s);
    pos[i].multiplyScalar(CM);
  }
}

const parentCache = new WeakMap<Map<string, Object3D>, number[]>();
function keptParentOf(bones: Map<string, Object3D>, i: number): number {
  let p = parentCache.get(bones);
  if (!p) {
    p = BONES.map((n) => keptIndex(bones.get(n)!.parent));
    parentCache.set(bones, p);
  }
  return p[i];
}

export function skeletonOf(fbxRoot: Object3D): Skel {
  fbxRoot.updateMatrixWorld(true);
  const bones = bonesOf(fbxRoot);
  const parent = BONES.map((n) => keptIndex(bones.get(n)!.parent));
  parent.forEach((p, i) => {
    if (p >= i) throw new Error(`bone order: ${BONES[i]} parent ${p}`);
  });
  const restPos = BONES.map(() => new Vector3());
  const restQuat = BONES.map(() => new Quaternion());
  localsFrom(bones, restPos, restQuat);
  const sk: Skel = { parent, restPos, restQuat, world: BONES.map(() => new Matrix4()), bindInv: [] };
  fk(sk, { root: restPos[0], q: restQuat, dpos: POS_BONES.map(() => new Vector3()) }, 1, sk.world);
  sk.bindInv = sk.world.map((w) => w.clone().invert());
  return sk;
}

const _t = new Vector3();
/** World matrices (character space) of a frame on a class skeleton; `k` scales the root and translation deltas. */
export function fk(sk: Skel, f: Frame, k: number, out: Matrix4[]): Matrix4[] {
  for (let i = 0; i < NB; i++) {
    if (i === 0) _t.copy(f.root).multiplyScalar(k);
    else {
      _t.copy(sk.restPos[i]);
      const j = POS_BONES.indexOf(i);
      if (j >= 0) _t.addScaledVector(f.dpos[j], k);
    }
    _m2.compose(_t, f.q[i], _s.set(1, 1, 1));
    if (i === 0) out[i].multiplyMatrices(RF, _m2);
    else out[i].multiplyMatrices(out[sk.parent[i]], _m2);
  }
  return out;
}

/** Samples an FBX animation at the given times into frames relative to the class rest `ref` (same rig). */
export function sampleClip(animRoot: Object3D, times: number[], ref: Skel): Frame[] {
  const clip = (animRoot as Object3D & { animations: import('three').AnimationClip[] }).animations[0];
  const mixer = new AnimationMixer(animRoot);
  mixer.clipAction(clip).play();
  const bones = bonesOf(animRoot);
  const pos = BONES.map(() => new Vector3());
  const out: Frame[] = [];
  for (const t of times) {
    mixer.setTime(t);
    animRoot.updateMatrixWorld(true);
    const q = BONES.map(() => new Quaternion());
    localsFrom(bones, pos, q);
    out.push({ root: pos[0].clone(), q, dpos: POS_BONES.map((i) => pos[i].clone().sub(ref.restPos[i])) });
  }
  return out;
}

export function cloneFrame(f: Frame): Frame {
  return { root: f.root.clone(), q: f.q.map((q) => q.clone()), dpos: f.dpos.map((p) => p.clone()) };
}

export function blendFrames(a: Frame, b: Frame, w: number): Frame {
  const o = cloneFrame(a);
  o.root.lerp(b.root, w);
  o.q.forEach((q, i) => q.slerp(b.q[i], w));
  o.dpos.forEach((p, i) => p.lerp(b.dpos[i], w));
  return o;
}

/** A posable three.js rig of a class skeleton (character space at the top), for IK and measurements. */
export class Rig {
  readonly top = new Object3D();
  readonly bones: Bone[];
  readonly sk: Skel;
  constructor(sk: Skel) {
    this.sk = sk;
    this.top.quaternion.setFromRotationMatrix(RF);
    this.bones = BONES.map((n) => {
      const b = new Bone();
      b.name = n;
      return b;
    });
    this.bones.forEach((b, i) => (i === 0 ? this.top : this.bones[sk.parent[i]]).add(b));
  }
  set(f: Frame, k = 1): this {
    const sk = this.sk;
    this.bones.forEach((b, i) => {
      if (i === 0) b.position.copy(f.root).multiplyScalar(k);
      else {
        b.position.copy(sk.restPos[i]);
        const j = POS_BONES.indexOf(i);
        if (j >= 0) b.position.addScaledVector(f.dpos[j], k);
      }
      b.quaternion.copy(f.q[i]);
    });
    this.top.updateMatrixWorld(true);
    return this;
  }
  get(): Frame {
    return {
      root: this.bones[0].position.clone(),
      q: this.bones.map((b) => b.quaternion.clone()),
      dpos: POS_BONES.map((i) => this.bones[i].position.clone().sub(this.sk.restPos[i])),
    };
  }
  pos(name: string, out = new Vector3()): Vector3 {
    return out.setFromMatrixPosition(this.bones[BI[name]].matrixWorld);
  }
  update(): void {
    this.top.updateMatrixWorld(true);
  }
}

const _a = new Vector3(), _b = new Vector3(), _c = new Vector3(), _ac = new Vector3(), _ab = new Vector3(), _at = new Vector3(), _ba = new Vector3(), _bc = new Vector3();
const _ax0 = new Vector3(), _ax1 = new Vector3();
const _qa = new Quaternion(), _qb = new Quaternion(), _r = new Quaternion(), _inv = new Quaternion();
const clampAcos = (x: number) => Math.acos(Math.max(-1, Math.min(1, x)));

/**
 * Two-bone IK (D. Holden's analytic solver): rotates `upper` and `lower` so that `end` reaches `target` (character
 * space), bending in the plane that contains `hint` (a point the middle joint should move towards) when given.
 */
export function ik2(rig: Rig, upper: string, lower: string, end: string, target: Vector3, hint?: Vector3): void {
  const A = rig.bones[BI[upper]], B = rig.bones[BI[lower]], C = rig.bones[BI[end]];
  rig.update();
  _a.setFromMatrixPosition(A.matrixWorld);
  _b.setFromMatrixPosition(B.matrixWorld);
  _c.setFromMatrixPosition(C.matrixWorld);
  const lab = _b.distanceTo(_a), lcb = _c.distanceTo(_b);
  const lat = Math.max(0.01, Math.min(lab + lcb - 0.002, target.distanceTo(_a)));
  _ac.subVectors(_c, _a).normalize();
  _ab.subVectors(_b, _a).normalize();
  _at.subVectors(target, _a).normalize();
  _ba.subVectors(_a, _b).normalize();
  _bc.subVectors(_c, _b).normalize();
  const acab0 = clampAcos(_ac.dot(_ab));
  const babc0 = clampAcos(_ba.dot(_bc));
  const acat0 = clampAcos(_ac.dot(_at));
  const acab1 = clampAcos((lcb * lcb - lab * lab - lat * lat) / (-2 * lab * lat));
  const babc1 = clampAcos((lat * lat - lab * lab - lcb * lcb) / (-2 * lab * lcb));
  const d = hint ? _ax1.subVectors(hint, _a) : _ab;
  _ax0.crossVectors(_ac, d).normalize();
  if (_ax0.lengthSq() < 1e-8) _ax0.set(1, 0, 0);
  const ax0 = _ax0.clone();
  _ax1.crossVectors(_ac, _at);
  const ax1 = _ax1.lengthSq() < 1e-10 ? new Vector3(1, 0, 0) : _ax1.normalize().clone();
  A.getWorldQuaternion(_qa);
  B.getWorldQuaternion(_qb);
  const qaG = _qa.clone(), qbG = _qb.clone();
  const rot = (bone: Bone, g: Quaternion, axis: Vector3, ang: number) => {
    // local = local * inv(g) * r * g
    _r.setFromAxisAngle(axis, ang);
    _inv.copy(g).invert();
    bone.quaternion.multiply(_inv.multiply(_r).multiply(g));
  };
  rot(A, qaG, ax0, acab1 - acab0);
  rot(B, qbG, ax0, babc1 - babc0);
  // swing towards the target from the bent configuration (world r2 · r0 · a)
  rig.update();
  A.getWorldQuaternion(_qa);
  rot(A, _qa.clone(), ax1, acat0);
  rig.update();
}

/** Skinned positions of a SkinnedMesh's vertices given world (character space) bone matrices — for measurements. */
export function skinVertices(pos: Float32Array, idx: Uint8Array, w: Float32Array, world: Matrix4[], bindInv: Matrix4[], out: Float32Array): void {
  const S = world.map((m, i) => m.clone().multiply(bindInv[i]));
  const v = new Vector3(), acc = new Vector3(), t = new Vector3();
  for (let i = 0; i < pos.length / 3; i++) {
    v.fromArray(pos, i * 3);
    acc.set(0, 0, 0);
    for (let k = 0; k < 4; k++) {
      const wk = w[i * 4 + k];
      if (wk <= 0) continue;
      acc.addScaledVector(t.copy(v).applyMatrix4(S[idx[i * 4 + k]]), wk);
    }
    acc.toArray(out, i * 3);
  }
}

export type { SkinnedMesh };

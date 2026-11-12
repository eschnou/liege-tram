/**
 * Animation part of the people bake: samples the Rocketbox clips for the female (f) and male (m) sets, makes them
 * loop, aligns the gait clips (phase 0 = left heel strike), removes root motion (stride measured from it), composes
 * the derived clips (arm overlays, IK-authored holds, cycling) and measures per class: ground offset, stride, seat.
 */
import { Matrix4, Quaternion, Vector3, type Object3D } from 'three';
import { join } from 'node:path';
import { loadFbx } from './fbx.ts';
import { CLIPS, type ClipDef } from './clips.ts';
import { BI, BONES, NB, POS_BONES, Rig, blendFrames, cloneFrame, fk, ik2, sampleClip, skinVertices, type Frame, type Skel } from './skeleton.ts';

const BIKE = { saddleY: 0.92, saddleZ: 0.2, barY: 1.0, barZ: -0.42, gripX: 0.27, crankY: 0.3, crankZ: 0.0, crank: 0.17 };
const SCOOTER = { deckY: 0.16, barY: 1.02, barZ: -0.46, gripX: 0.24 };

/** Longest stretch of a source clip used (seconds), by kind. */
const MAX_DUR: Record<string, number> = { idle1: 14, idle2: 14, idle3: 5, phone: 18, sit: 18, sit2: 8, umbrella: 10, rail: 12, wheel: 8, scooter: 4 };
const SEAM = 1.0; // cross-fade seconds for looping non-gait clips

export interface ClipOut {
  def: ClipDef;
  frames: Frame[];
  duration: number;
  /** stride (m) of one gait cycle in the source skeleton, 0 for non-gait */
  stride: number;
}

export interface ClassMeasure {
  yOff: number;
  stride: number;
  /** seated clips: height of the buttocks above the origin, and the pelvis' z (character space) */
  seat: number;
  seatZ: number;
}

const animCache = new Map<string, Object3D>();
function anim(cache: string, name: string): Object3D {
  let a = animCache.get(name);
  if (!a) {
    a = loadFbx(join(cache, 'anim', `${name}.fbx`));
    animCache.set(name, a);
  }
  return a;
}
const durOf = (a: Object3D) => (a as Object3D & { animations: { duration: number }[] }).animations[0].duration;

const ARM_R = BONES.map((n, i) => (n.startsWith('Bip01_R_') && !/Thigh|Calf|Foot|Toe/.test(n) ? i : -1)).filter((i) => i >= 0);
const ARM_L = BONES.map((n, i) => (n.startsWith('Bip01_L_') && !/Thigh|Calf|Foot|Toe/.test(n) ? i : -1)).filter((i) => i >= 0);
const UPPER = [...ARM_L, ...ARM_R, BI.Bip01_Neck, BI.Bip01_Head];

/** Sample one output clip for a set ('f' | 'm'); `ref` is the adult class skeleton of that set. */
export function buildClip(cache: string, set: 'f' | 'm', def: ClipDef, ref: Skel): ClipOut {
  const rig = new Rig(ref);
  let frames: Frame[];
  let duration: number;
  let stride = 0;
  if (def.src) {
    const a = anim(cache, `${set}_${def.src}`);
    const full = durOf(a);
    if (def.gait) {
      // one full cycle: the whole clip (root motion along +Z in FBX space = forward)
      duration = full;
      const n = Math.round(full * def.fps);
      const times = Array.from({ length: n + 1 }, (_, k) => (full * k) / n - (k === n ? 1e-4 : 0));
      const raw = sampleClip(a, times, ref);
      stride = raw[n].root.z - raw[0].root.z;
      const dx = raw[n].root.x - raw[0].root.x;
      raw.length = n;
      raw.forEach((f, k) => {
        f.root.z -= (stride * k) / n;
        f.root.x -= (dx * k) / n;
      });
      // phase 0 = left foot furthest forward (heel strike): character space forward is -Z
      let best = 0, bestV = Infinity;
      raw.forEach((f, k) => {
        rig.set(f);
        const v = rig.pos('Bip01_L_Foot').z - rig.pos('Bip01_R_Foot').z;
        if (v < bestV) { bestV = v; best = k; }
      });
      frames = [...raw.slice(best), ...raw.slice(0, best)];
      // keep the root continuous across the rotation (the detrended root is periodic already)
    } else {
      const maxD = def.range ? def.range[1] - def.range[0] : MAX_DUR[def.name] ?? 8;
      const start = def.range ? def.range[0] : def.loop ? Math.min(SEAM, Math.max(0, full - maxD - 0.05)) : 0;
      duration = Math.min(maxD, full - start - 0.05);
      const n = Math.max(1, Math.round(duration * def.fps));
      duration = n / def.fps;
      const times = Array.from({ length: n }, (_, k) => start + k / def.fps);
      frames = sampleClip(a, times, ref);
      if (def.loop && start > 0) {
        // cross-fade the tail into the frames that precede the start (seamless loop)
        const L = Math.min(n - 1, Math.round(Math.min(start, SEAM) * def.fps));
        const pre = sampleClip(a, Array.from({ length: L }, (_, k) => start + (n - L + k) / def.fps - duration), ref);
        for (let k = 0; k < L; k++) {
          const w = (k + 1) / (L + 1);
          const s = w * w * (3 - 2 * w);
          frames[n - L + k] = blendFrames(frames[n - L + k], pre[k], s);
        }
      }
    }
  } else {
    duration = 1;
    frames = [];
  }
  // overlays: static pose of some bones taken from another clip
  if (def.overlay) {
    const o = anim(cache, `${set}_${def.overlay.src}`);
    const of = sampleClip(o, [def.overlay.at ?? 1], ref)[0];
    const bones = def.overlay.bones === 'armR' ? ARM_R : def.overlay.bones === 'armL' ? ARM_L : def.overlay.bones === 'arms' ? [...ARM_L, ...ARM_R] : UPPER;
    for (const f of frames) for (const i of bones) f.q[i].copy(of.q[i]);
  }
  if (def.pose) frames = authored(cache, set, def, frames, rig, ref);
  return { def, frames, duration: frames.length / def.fps, stride };
}

const v3 = (x: number, y: number, z: number) => new Vector3(x, y, z);

/** IK-authored poses on top of a source clip (or from scratch for cycling). */
function authored(cache: string, set: 'f' | 'm', def: ClipDef, frames: Frame[], rig: Rig, ref: Skel): Frame[] {
  const armIK = (side: 'L' | 'R', t: Vector3, hint: Vector3) => ik2(rig, `Bip01_${side}_UpperArm`, `Bip01_${side}_Forearm`, `Bip01_${side}_Hand`, t, hint);
  const legIK = (side: 'L' | 'R', t: Vector3, hint: Vector3) => ik2(rig, `Bip01_${side}_Thigh`, `Bip01_${side}_Calf`, `Bip01_${side}_Foot`, t, hint);
  const out: Frame[] = [];
  const hip = ref.restPos[0].y; // root height at rest (m)
  const s = hip / 0.92; // scale authored targets (made for a 0.92 m hip height)
  switch (def.pose) {
    case 'push':
      for (const f of frames) {
        rig.set(f);
        armIK('L', v3(-0.21 * s, 1.0 * s, -0.42 * s), v3(-0.45, 0.9, 0.2));
        armIK('R', v3(0.21 * s, 1.0 * s, -0.42 * s), v3(0.45, 0.9, 0.2));
        out.push(rig.get());
      }
      return out;
    case 'suitcase':
      for (const f of frames) {
        rig.set(f);
        armIK('R', v3(0.3 * s, 0.86 * s, 0.2 * s), v3(0.5, 1.0, -0.1));
        out.push(rig.get());
      }
      return out;
    case 'leash':
      for (const [k, f] of frames.entries()) {
        rig.set(f);
        const sw = 0.02 * Math.sin((k / frames.length) * Math.PI * 2);
        armIK('L', v3(-0.27 * s, 0.88 * s + sw, -0.26 * s), v3(-0.5, 0.9, 0.2));
        out.push(rig.get());
      }
      return out;
    case 'rail':
      for (const f of frames) {
        rig.set(f);
        armIK('R', v3(0.16 * s, 1.58 * s, -0.24 * s), v3(0.6, 1.3, 0.1));
        out.push(rig.get());
      }
      return out;
    case 'scooter':
      for (const [k, f] of frames.entries()) {
        rig.set(f);
        // stand on the deck: lift is applied at runtime (SCOOTER.deckY); feet one behind the other
        const b = rig.bones;
        b[0].position.z += (set === 'f' ? 0.04 : 0.05);
        rig.update();
        legIK('L', v3(-0.06, 0.1, -0.12), v3(-0.1, 0.5, -0.6));
        legIK('R', v3(0.07, 0.1, 0.2), v3(0.1, 0.5, -0.4));
        armIK('L', v3(-SCOOTER.gripX, SCOOTER.barY - SCOOTER.deckY, SCOOTER.barZ + 0.02 * Math.sin(k)), v3(-0.6, 0.9, 0.2));
        armIK('R', v3(SCOOTER.gripX, SCOOTER.barY - SCOOTER.deckY, SCOOTER.barZ), v3(0.6, 0.9, 0.2));
        out.push(rig.get());
      }
      return out;
    case 'wheel':
      for (const [k, f] of frames.entries()) {
        rig.set(f);
        const ph = (k / frames.length) * Math.PI * 2;
        const p = rig.pos('Bip01_Pelvis');
        armIK('L', v3(p.x - 0.29, p.y + 0.02 + 0.03 * Math.sin(ph), p.z - 0.06 + 0.05 * Math.cos(ph)), v3(p.x - 0.6, p.y + 0.3, p.z + 0.3));
        armIK('R', v3(p.x + 0.29, p.y + 0.02 + 0.03 * Math.sin(ph), p.z - 0.06 + 0.05 * Math.cos(ph)), v3(p.x + 0.6, p.y + 0.3, p.z + 0.3));
        out.push(rig.get());
      }
      return out;
    case 'cycle': {
      // seated on the saddle, torso leaning forward, hands on the grips, feet on the pedals (one crank turn)
      const base = sampleClip(anim(cache, `${set}_sit_chair_idle_neutral_01`), [2], ref)[0];
      const n = 30;
      for (let k = 0; k < n; k++) {
        const f = cloneFrame(base);
        rig.set(f);
        const b = rig.bones;
        // pelvis on the saddle (root ≈ hip joint height), slightly forward lean
        const lean = new Quaternion().setFromAxisAngle(v3(1, 0, 0), -0.62);
        const spine = b[BI.Bip01_Spine];
        rig.update();
        const ws = new Quaternion();
        spine.getWorldQuaternion(ws);
        spine.quaternion.multiply(ws.clone().invert().multiply(lean).multiply(ws));
        // root: char space → root local (FBX frame: x and z flipped)
        const rootY = BIKE.saddleY + 0.08;
        b[0].position.set(0, rootY, -(BIKE.saddleZ - 0.02));
        rig.update();
        const c = (k / n) * Math.PI * 2;
        const r = BIKE.crank;
        legIK('L', v3(-0.1, BIKE.crankY + 0.075 - r * Math.cos(c), BIKE.crankZ - r * Math.sin(c) + 0.0), v3(-0.1, 0.8, -0.6));
        legIK('R', v3(0.1, BIKE.crankY + 0.075 + r * Math.cos(c), BIKE.crankZ + r * Math.sin(c) + 0.0), v3(0.1, 0.8, -0.6));
        armIK('L', v3(-BIKE.gripX + 0.05, BIKE.barY + 0.06, BIKE.barZ + 0.12), v3(-0.5, 1.0, 0.0));
        armIK('R', v3(BIKE.gripX - 0.05, BIKE.barY + 0.06, BIKE.barZ + 0.12), v3(0.5, 1.0, 0.0));
        out.push(rig.get());
      }
      return out;
    }
  }
  return frames;
}

const _w = BONES.map(() => new Matrix4());

/** Ground offset, stride, seat height of a clip on a class skeleton (root/deltas scaled by k). */
export function measure(c: ClipOut, sk: Skel, k: number, mesh: { pos: Float32Array; idx: Uint8Array; w: Float32Array } | null): ClassMeasure {
  const name = c.def.name;
  const seated = name.startsWith('sit') || name === 'wheel' || name === 'cycle';
  let yOff = 0, seat = 0, seatZ = 0;
  const restFoot = Math.min(sk.world[BI.Bip01_L_Foot].elements[13], sk.world[BI.Bip01_R_Foot].elements[13]);
  if (!seated && name !== 'scooter') {
    let mn = Infinity;
    for (const f of c.frames) {
      fk(sk, f, k, _w);
      mn = Math.min(mn, _w[BI.Bip01_L_Foot].elements[13], _w[BI.Bip01_R_Foot].elements[13]);
    }
    yOff = restFoot - mn;
  }
  if (seated && mesh && name !== 'cycle') {
    fk(sk, c.frames[0], k, _w);
    seatZ = _w[BI.Bip01_Pelvis].elements[14];
    const out = new Float32Array(mesh.pos.length);
    skinVertices(mesh.pos, mesh.idx, mesh.w, _w, sk.bindInv, out);
    // buttocks: lowest vertices dominated by pelvis / thighs, behind the knees
    const ys: number[] = [];
    const pel = new Set([BI.Bip01_Pelvis, BI.Bip01_Spine, BI.Bip01_L_Thigh, BI.Bip01_R_Thigh, BI.Bip01]);
    for (let i = 0; i < out.length / 3; i++) {
      let best = 0, bi = 0;
      for (let q = 0; q < 4; q++) if (mesh.w[i * 4 + q] > best) { best = mesh.w[i * 4 + q]; bi = mesh.idx[i * 4 + q]; }
      if (pel.has(bi) && out[i * 3 + 2] > -0.05) ys.push(out[i * 3 + 1]);
    }
    ys.sort((a, b) => a - b);
    seat = ys[Math.floor(ys.length * 0.01)] ?? 0;
  }
  return { yOff, stride: c.stride * k, seat, seatZ };
}

/** Encode frames: int16 root xyz (1e-4 m), int16 deltas (1e-4 m), int16 quaternions (×32767). */
export const FRAME_I16 = 3 + POS_BONES.length * 3 + NB * 4;
export function encodeFrames(frames: Frame[], out: Int16Array, at: number): number {
  const q16 = (x: number) => Math.max(-32767, Math.min(32767, Math.round(x * 32767)));
  const p16 = (x: number) => {
    const v = Math.round(x * 1e4);
    if (Math.abs(v) > 32767) throw new Error(`translation out of range: ${x}`);
    return v;
  };
  let o = at;
  const prev = BONES.map(() => new Quaternion(0, 0, 0, 1));
  frames.forEach((f, fi) => {
    out[o++] = p16(f.root.x); out[o++] = p16(f.root.y); out[o++] = p16(f.root.z);
    for (const d of f.dpos) { out[o++] = p16(d.x); out[o++] = p16(d.y); out[o++] = p16(d.z); }
    for (let i = 0; i < NB; i++) {
      const q = f.q[i];
      // hemisphere continuity frame to frame
      if (fi > 0 && q.dot(prev[i]) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
      prev[i].copy(q);
      out[o++] = q16(q.x); out[o++] = q16(q.y); out[o++] = q16(q.z); out[o++] = q16(q.w);
    }
  });
  return o;
}

export { CLIPS };

/**
 * The crowd: every person (pedestrians, riders, passengers) is one instance of a GPU-skinned BatchedMesh holding all
 * characters × 3 levels of detail and the hand-held props; one draw call (plus one per shadow pass). Animation
 * lives in the bone texture (assets.ts); per instance the CPU only picks two clip rows + weights (crowd data texture).
 *
 * Per agent state (typed arrays indexed by a caller-provided slot key, no allocation per frame): character, height
 * scale, clothing tints, current / previous clip with a cross-fade, gait phase integrated from the distance walked
 * (stride measured on the clip in the bake → no foot sliding), idle variant and time offset.
 */
import { BatchedMesh, BufferAttribute, BufferGeometry, InstancedMesh, Matrix4, ShaderMaterial, type Material } from 'three';
import { PedKind } from '../../../../core/life/index.ts';
import { hash01 } from '../geo.ts';
import { InstanceData } from '../shaderUtil.ts';
import type { PeopleAssets } from './assets.ts';
import { CROWD_TEXELS } from './material.ts';

/** What a person is doing (chosen by the caller from the simulation). */
export const ACT = { stand: 0, walk: 1, run: 2, sit: 3, rail: 4, cycle: 5, scooter: 6, wheel: 7 } as const;
/** What the hands hold. */
export const HOLD = { none: 0, umbrella: 1, phone: 2, pram: 3, suitcase: 4, leash: 5 } as const;
/** Character pools. */
export const POOL = { adult: 0, child: 1, elderly: 2, jogger: 3, student: 4, rider: 5, passenger: 6 } as const;

const FADE = 0.35;
const TAU = Math.PI * 2;

const TOPS = [0x1b1d22, 0x2a2f3a, 0x3d4250, 0x5d636e, 0x8b9099, 0xd9d6ce, 0xc9c0ad, 0x1f2c4a, 0x34496e, 0x6d8db5, 0x6e1f24, 0x8a3b2a, 0x3f4a2c, 0x6b6a3a, 0xb8963e, 0xa0563a, 0x9f1e2e, 0x2e5b4a, 0x4a3c58, 0x15171b, 0x23262c, 0x504d48, 0x6b5a47, 0x8c7558, 0x1c2638, 0x26344c, 0x3c4a35, 0x5a2a2a, 0x9a8a72, 0x7d7f83];
const BOTTOMS = [0x2a3a5c, 0x34466a, 0x1f2a40, 0x4a5a78, 0x18191c, 0x26272b, 0x3d3f44, 0x6b6e73, 0xb8a888, 0x6e5b44, 0x2d3326, 0x5b5f6a, 0x1c2230];
const BAGS = [0x111214, 0x1a1c20, 0x1d2a44, 0x2e2f33, 0x3d4436, 0x5a2226, 0x3a2a1e, 0x2b3a52, 0x4a4a4e];

const lin = (c: number) => {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
};

export interface PersonIn {
  /** unique key of the agent, its state slot (0..4095, caller-partitioned), seed of its appearance, character pool */
  key: number;
  slot: number;
  seed: number;
  pool: number;
  act: number;
  hold: number;
  /** ground speed (m/s) */
  v: number;
  /** cycle: crank phase 0..1; wheel: distance rolled (m) */
  phase: number;
  /** squared distance to the camera */
  d2: number;
  backpack: boolean;
  /** packed sRGB of the umbrella (when holding one) */
  umbrella: number;
  /** debug: force a character (-1 = from the seed) and no clothing tint */
  char: number;
  /** debug: absolute distance walked (m) → gait phase without integration (-1 = integrate) */
  dist?: number;
}

export class Crowd {
  readonly mesh: BatchedMesh;
  readonly data: InstanceData;
  private readonly A: PeopleAssets;
  private readonly cap: number;
  private readonly cur: Int16Array;
  private readonly geoIds: number[];
  private readonly tris: number[];
  private readonly slots: number;
  private readonly st: {
    owner: Int32Array; char: Uint8Array; scale: Float32Array; tint: Float32Array; main: Int8Array; prev: Int8Array; fade: Float32Array;
    phase: Float32Array; prevPhase: Float32Array; off: Float32Array; accent: Float32Array; bag: Float32Array;
  };
  private readonly pools: number[][];
  private readonly recent = [-1, -1, -1, -1, -1, -1];
  private recentAt = 0;
  private readonly vNat: Float32Array; // natural speed of each (class, clip)
  private readonly nClips: number;
  private readonly clip: Record<string, number>;
  private readonly M = new Matrix4();
  private time = 0;
  private dt = 0;
  // LOD
  private nearR2: number;
  private readonly nearMax2: number;
  private midR2: number;
  private readonly midMax2: number;
  private readonly nearCap: number;
  /** cap of mid-detail people (quest: triangle budget), adaptive radius as for the near level */
  private readonly midCap: number;
  private nearCount = 0;
  private midCount = 0;
  readonly counters = { people: 0, props: 0, lod: [0, 0, 0] };
  /** soft contact shadows under standing / walking people near the camera */
  readonly blobs: InstancedMesh;
  private nBlob = 0;

  constructor(A: PeopleAssets, capacity: number, data: InstanceData, material: Material, quest: boolean) {
    this.A = A;
    this.cap = capacity;
    const instances = capacity * 3;
    let nv = 0, ni = 0;
    for (const g of A.geometries) {
      nv += g.getAttribute('position').count;
      ni += g.getIndex()!.count;
    }
    const mesh = new BatchedMesh(instances, nv, ni, material);
    mesh.name = 'crowd';
    this.geoIds = A.geometries.map((g) => mesh.addGeometry(g));
    for (let i = 0; i < instances; i++) mesh.setVisibleAt(mesh.addInstance(this.geoIds[0]), false);
    mesh.frustumCulled = false;
    mesh.perObjectFrustumCulled = true;
    mesh.sortObjects = false;
    this.mesh = mesh;
    this.cur = new Int16Array(instances).fill(-1);
    this.tris = A.triangles;
    this.data = data;
    if (data.capacity < instances || data.texels !== CROWD_TEXELS) throw new Error('crowd data texture too small');
    const S = (this.slots = 4096);
    this.st = {
      owner: new Int32Array(S).fill(-1), char: new Uint8Array(S), scale: new Float32Array(S), tint: new Float32Array(S * 9), main: new Int8Array(S),
      prev: new Int8Array(S).fill(-1), fade: new Float32Array(S), phase: new Float32Array(S), prevPhase: new Float32Array(S), off: new Float32Array(S),
      accent: new Float32Array(S), bag: new Float32Array(S),
    };
    // pools of characters
    const ch = A.manifest.characters;
    const ids = (f: (c: (typeof ch)[number]) => boolean) => ch.map((c, i) => (f(c) ? i : -1)).filter((i) => i >= 0);
    const adults = ids((c) => c.age === 'adult' || c.age === 'young');
    const notSport = ids((c) => (c.age === 'adult' || c.age === 'young') && !/Sports/.test(c.id));
    this.pools = [];
    this.pools[POOL.adult] = notSport;
    this.pools[POOL.child] = ids((c) => c.age === 'child');
    this.pools[POOL.elderly] = ids((c) => c.age === 'elderly');
    this.pools[POOL.jogger] = ids((c) => /Sports/.test(c.id) || c.id === 'Male_Adult_17' || c.id === 'Female_Adult_12');
    this.pools[POOL.student] = ids((c) => c.age === 'young' && !/Sports/.test(c.id));
    this.pools[POOL.rider] = notSport;
    this.pools[POOL.passenger] = ids((c) => !/Sports/.test(c.id));
    void adults;
    // clips
    this.clip = A.clipIndex;
    this.idleVar = [A.clipIndex.idle1, A.clipIndex.idle2, A.clipIndex.idle3];
    this.nClips = A.manifest.clips.length;
    const nCls = A.manifest.classes.length;
    this.vNat = new Float32Array(nCls * this.nClips);
    for (let c = 0; c < nCls; c++) {
      for (let k = 0; k < this.nClips; k++) {
        const m = A.manifest.classes[c].clips[k];
        const f = A.clipFrames(c, k);
        this.vNat[c * this.nClips + k] = m.stride > 0 ? m.stride / f.duration : 0;
      }
    }
    this.blobs = createPersonBlobs(capacity);
    this.nearMax2 = quest ? 0 : 14 * 14;
    this.nearR2 = this.nearMax2;
    this.midMax2 = this.midR2 = (quest ? 28 : 65) ** 2;
    this.nearCap = quest ? 0 : 26;
    this.midCap = quest ? 18 : 400;
  }

  get capacity(): number {
    return this.cap;
  }

  get characters(): number {
    return this.A.manifest.characters.length;
  }

  /** Start of a frame: global clock and dt (seconds, already scaled by the simulation time scale). */
  begin(time: number, dt: number): void {
    this.time = time;
    this.dt = dt;
    // adapt the near-LOD radius to keep at most nearCap people at full detail
    if (this.nearCount > this.nearCap) this.nearR2 *= 0.9;
    else if (this.nearCount < this.nearCap * 0.75) this.nearR2 = Math.min(this.nearMax2, this.nearR2 * 1.05 + 0.5);
    if (this.midCount > this.midCap) this.midR2 *= 0.9;
    else if (this.midCount < this.midCap * 0.75) this.midR2 = Math.min(this.midMax2, this.midR2 * 1.05 + 0.5);
    this.nearCount = 0;
    this.midCount = 0;
    this.nBlob = 0;
    this.counters.people = this.counters.props = 0;
    this.counters.lod[0] = this.counters.lod[1] = this.counters.lod[2] = 0;
  }

  end(): void {
    this.data.texture.needsUpdate = true;
    this.blobs.count = this.nBlob;
    this.blobs.instanceMatrix.needsUpdate = true;
  }

  private show(inst: number, geo: number): void {
    if (this.cur[inst] === geo) return;
    if (this.cur[inst] < 0) this.mesh.setVisibleAt(inst, true);
    this.mesh.setGeometryIdAt(inst, this.geoIds[geo]);
    this.cur[inst] = geo;
  }

  hideInst(inst: number): void {
    if (this.cur[inst] < 0) return;
    this.mesh.setVisibleAt(inst, false);
    this.cur[inst] = -1;
  }

  /** Hide a person and its props. */
  hide(inst: number): void {
    this.hideInst(inst);
    this.hideInst(this.cap + inst * 2);
    this.hideInst(this.cap + inst * 2 + 1);
  }

  hideAll(): void {
    for (let i = 0; i < this.cur.length; i++) this.hideInst(i);
  }

  /** Height scale of the agent last drawn in this slot (for accessories placed by the caller). */
  scaleOf(slot: number): number {
    return this.st.scale[slot & (this.slots - 1)] || 1;
  }

  private initSlot(s: number, p: PersonIn): void {
    const st = this.st;
    const A = this.A;
    const pool = this.pools[p.pool].length ? this.pools[p.pool] : this.pools[POOL.adult];
    const h = (k: number) => hash01(p.seed, k);
    let c = p.char >= 0 ? p.char : pool[Math.min(pool.length - 1, Math.floor(h(101) * pool.length))];
    // no twins side by side: agents created together (a group, an alighting crowd) avoid the last few characters used
    if (p.char < 0 && pool.length > 3) {
      const start = pool.indexOf(c);
      for (let k = 0; k < pool.length && this.recent.includes(pool[(start + k) % pool.length]); k++) c = pool[(start + k + 1) % pool.length];
      this.recent[this.recentAt] = c;
      this.recentAt = (this.recentAt + 1) % this.recent.length;
    }
    st.char[s] = c;
    const info = A.manifest.characters[c];
    // body height
    const z = (h(3) + h(4) + h(5) - 1.5) * 1.15;
    let H: number;
    if (info.age === 'child') H = 1.08 + 0.3 * h(6);
    else if (info.sex === 'f') H = 1.655 + 0.065 * z - (info.age === 'elderly' ? 0.04 : 0);
    else H = 1.785 + 0.07 * z - (info.age === 'elderly' ? 0.04 : 0);
    let sc = H / info.height;
    if (info.age !== 'child') sc = Math.min(1.06, Math.max(0.9, sc));
    st.scale[s] = sc;
    // clothing tints, one per garment group (all leg clusters share one; a secondary top cluster follows the main top
    // cluster only when it is the same fabric colour), so a garment keeps its texture and never turns patchy
    const cl = info.clusters;
    st.tint.fill(1, s * 9, s * 9 + 9);
    if (p.char < 0) {
      const lum = (m: readonly number[]) => 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2] + 1e-4;
      const chroma = (m: readonly number[]) => {
        const l = m[0] + m[1] + m[2] + 1e-4;
        return [m[0] / l, m[1] / l];
      };
      const similar = (a: readonly number[], b: readonly number[]) => {
        const r = lum(a) / lum(b);
        const ca = chroma(a), cb = chroma(b);
        return r > 0.55 && r < 1.8 && Math.abs(ca[0] - cb[0]) + Math.abs(ca[1] - cb[1]) < 0.07;
      };
      for (const lower of [false, true]) {
        // main cluster of the group
        let main = -1;
        for (let j = 0; j < cl.length; j++) if ((cl[j].lower > 0.5) === lower && cl[j].frac >= 0.08 && (main < 0 || cl[j].frac > cl[main].frac)) main = j;
        if (main < 0 || h(lower ? 51 : 50) < (lower ? 0.45 : 0.35)) continue;
        const pal = lower ? BOTTOMS : TOPS;
        const hex = pal[Math.floor(h(lower ? 61 : 60) * pal.length)];
        const T = [lin((hex >> 16) & 255), lin((hex >> 8) & 255), lin(hex & 255)];
        const M0 = cl[main].mean;
        const ratio = lum(T) / lum(M0);
        const f = Math.min(2.0, Math.max(0.5, ratio)) / ratio;
        const mul = [0, 1, 2].map((q) => Math.min(4, Math.max(0.15, (T[q] * f) / Math.max(1e-3, M0[q]))));
        for (let j = 0; j < cl.length; j++) {
          if ((cl[j].lower > 0.5) !== lower) continue;
          if (j !== main && !(lower || similar(cl[j].mean, M0))) continue;
          if (lower && j !== main && !similar(cl[j].mean, M0) && cl[j].frac < 0.08) continue;
          st.tint.set(mul, s * 9 + j * 3);
        }
      }
    }
    st.off[s] = h(7) * 60;
    st.phase[s] = h(8);
    st.main[s] = -1;
    st.prev[s] = -1;
    st.fade[s] = 1;
    st.bag[s] = BAGS[Math.floor(h(9) * BAGS.length)];
    st.owner[s] = p.key;
  }

  /** Clip indices of the main selection for this frame; returns the "main key" (walk family = walk). */
  private idleVar: number[] = [];
  private choose(s: number, p: PersonIn): number {
    const C = this.clip;
    const idleVar = this.idleVar;
    const v = p.v;
    switch (p.act) {
      case ACT.sit: return hash01(p.seed, 12) < 0.6 ? C.sit : C.sit2;
      case ACT.rail: return C.rail;
      case ACT.cycle: return C.cycle;
      case ACT.scooter: return C.scooter;
      case ACT.wheel: return C.wheel;
      case ACT.run: return C.run;
    }
    const moving = p.act === ACT.walk && v > 0.15;
    if (moving) {
      switch (p.hold) {
        case HOLD.umbrella: return C.walkUmbrella;
        case HOLD.phone: return C.walkPhone;
        case HOLD.pram: return C.walkPush;
        case HOLD.suitcase: return C.walkCase;
        case HOLD.leash: return C.walkLeash;
      }
      return C.walk;
    }
    if (p.hold === HOLD.umbrella) return C.umbrella;
    if (p.hold === HOLD.phone) return C.phone;
    return idleVar[Math.floor(hash01(p.seed, 13) * 3)];
    void s;
  }

  /**
   * Draw one person at (x, y, z) facing `yaw` (+ pitch/roll for riders). For seated acts, y is the top of the seat.
   */
  person(inst: number, p: PersonIn, x: number, y: number, z: number, yaw: number, roll = 0): void {
    const A = this.A;
    const st = this.st;
    const s = p.slot & (this.slots - 1);
    if (st.owner[s] !== p.key) this.initSlot(s, p);
    const c = st.char[s];
    const cls = A.charClass[c];
    const sc = p.act === ACT.cycle || p.act === ACT.scooter ? 1 : st.scale[s];
    // clip selection + cross-fade
    const main = this.choose(s, p);
    if (st.main[s] !== main) {
      if (st.main[s] >= 0) {
        st.prev[s] = st.main[s];
        st.prevPhase[s] = st.phase[s];
        st.fade[s] = 0;
      }
      st.main[s] = main;
    }
    if (st.fade[s] < 1) st.fade[s] = Math.min(1, st.fade[s] + this.dt / FADE);
    // gait phase: distance / stride (walk family: speed-matched blend of slow / normal / fast)
    const C = this.clip;
    const nc = this.nClips;
    let clipA = main, clipB = -1, wAB = 0;
    if (main === C.walk) {
      const vs = this.vNat[cls * nc + C.walkSlow], vn = this.vNat[cls * nc + C.walk], vf = this.vNat[cls * nc + C.walkFast];
      const v = p.v / sc;
      if (v <= vn) {
        clipA = C.walkSlow; clipB = C.walk;
        wAB = Math.min(1, Math.max(0, (v - vs) / Math.max(0.05, vn - vs)));
      } else {
        clipA = C.walk; clipB = C.walkFast;
        wAB = Math.min(1, Math.max(0, (v - vn) / Math.max(0.05, vf - vn)));
      }
    }
    const meas = A.manifest.classes[cls].clips;
    if (A.manifest.clips[clipA].gait) {
      const stride = (clipB >= 0 ? meas[clipA].stride * (1 - wAB) + meas[clipB].stride * wAB : meas[clipA].stride) * sc;
      if (p.dist !== undefined && p.dist >= 0) st.phase[s] = p.dist / Math.max(0.3, stride);
      else st.phase[s] += (p.v * this.dt) / Math.max(0.3, stride);
      st.phase[s] -= Math.floor(st.phase[s]);
    } else if (p.act === ACT.cycle) st.phase[s] = p.phase - Math.floor(p.phase);
    // during a cross-fade: previous selection (single clip) → new main (single clip)
    let rowA0: number, rowA1: number, fA: number, rowB0 = 0, rowB1 = 0, fB = 0, wB = 0;
    const t = this.time + st.off[s];
    if (st.fade[s] < 1 && st.prev[s] >= 0) {
      const pc = st.prev[s] === C.walk ? C.walk : st.prev[s];
      this.rows(cls, pc, A.manifest.clips[pc].gait ? st.phase[s] : t, A.manifest.clips[pc].gait);
      rowA0 = this.r0; rowA1 = this.r1; fA = this.rf;
      const mc = main === C.walk ? (wAB < 0.5 ? clipA : clipB) : main;
      this.rows(cls, mc, A.manifest.clips[mc].gait || mc === C.cycle ? st.phase[s] : t, A.manifest.clips[mc].gait || mc === C.cycle);
      rowB0 = this.r0; rowB1 = this.r1; fB = this.rf;
      const f = st.fade[s];
      wB = f * f * (3 - 2 * f);
    } else {
      const gaitLike = A.manifest.clips[clipA].gait || clipA === C.cycle;
      const tt = clipA === C.wheel ? p.phase / 1.6 : t;
      this.rows(cls, clipA, gaitLike ? st.phase[s] : tt, gaitLike);
      rowA0 = this.r0; rowA1 = this.r1; fA = this.rf;
      if (clipB >= 0 && wAB > 0) {
        this.rows(cls, clipB, st.phase[s], true);
        rowB0 = this.r0; rowB1 = this.r1; fB = this.rf; wB = wAB;
      }
    }
    // placement
    let yy = y;
    if (p.act === ACT.sit || p.act === ACT.wheel) yy -= meas[main].seat * sc;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cr = Math.cos(roll), sr = Math.sin(roll);
    const e = this.M.elements;
    // Ry(yaw)·Rz(roll)·S
    e[0] = cy * cr * sc; e[1] = sr * sc; e[2] = -sy * cr * sc; e[3] = 0;
    e[4] = -cy * sr * sc; e[5] = cr * sc; e[6] = sy * sr * sc; e[7] = 0;
    e[8] = sy * sc; e[9] = 0; e[10] = cy * sc; e[11] = 0;
    e[12] = x; e[13] = yy; e[14] = z; e[15] = 1;
    this.mesh.setMatrixAt(inst, this.M);
    const D = this.data;
    const accent = p.hold === HOLD.umbrella ? p.umbrella : st.bag[s];
    D.set(inst, 0, rowA0, rowA1, fA, wB);
    D.set(inst, 1, rowB0, rowB1, fB, accent);
    const o = s * 9;
    D.set(inst, 2, st.tint[o], st.tint[o + 1], st.tint[o + 2], 0);
    D.set(inst, 3, st.tint[o + 3], st.tint[o + 4], st.tint[o + 5], 0);
    D.set(inst, 4, st.tint[o + 6], st.tint[o + 7], st.tint[o + 8], 0);
    // level of detail
    let lod = 2;
    if (p.d2 < this.nearR2) {
      lod = 0;
      this.nearCount++;
    } else if (p.d2 < this.midR2) {
      lod = 1;
      this.midCount++;
    }
    this.show(inst, A.charGeo(c, lod));
    this.counters.people++;
    if (lod < 2 && p.act !== ACT.sit && p.act !== ACT.wheel && p.act !== ACT.cycle && p.act !== ACT.scooter && this.nBlob < this.cap) {
      const b = this.blobs.instanceMatrix.array as Float32Array, o = this.nBlob++ * 16;
      const r = 0.62 * sc;
      b.fill(0, o, o + 16);
      b[o] = r * cy; b[o + 2] = -r * sy; b[o + 5] = 1; b[o + 8] = r * 1.25 * sy; b[o + 10] = r * 1.25 * cy;
      b[o + 12] = x; b[o + 13] = y + 0.012; b[o + 14] = z; b[o + 15] = 1;
    }
    this.counters.lod[lod]++;
    // props share the person's animation
    const pa = this.cap + inst * 2, pb = pa + 1;
    const hand = p.hold === HOLD.umbrella ? 'umbrella' : p.hold === HOLD.phone && lod < 2 ? 'phone' : null;
    if (hand) {
      this.mesh.setMatrixAt(pa, this.M);
      this.copyData(inst, pa);
      this.show(pa, A.propGeo(hand, cls));
      this.counters.props++;
    } else this.hideInst(pa);
    if (p.backpack && lod < 2) {
      this.mesh.setMatrixAt(pb, this.M);
      this.copyData(inst, pb);
      this.show(pb, A.propGeo('backpack', cls));
      this.counters.props++;
    } else this.hideInst(pb);
  }

  private copyData(from: number, to: number): void {
    const d = this.data.data, n = CROWD_TEXELS * 4;
    d.copyWithin(to * n, from * n, from * n + n);
  }

  private r0 = 0;
  private r1 = 0;
  private rf = 0;
  /** bone-texture rows for clip `k` of class `cls` at normalized phase (gait) or time (seconds, looped) */
  private rows(cls: number, k: number, x: number, normalized: boolean): void {
    const f = this.A.clipFrames(cls, k);
    const n = f.frames;
    let fr = normalized ? x * n : x * this.A.manifest.clips[k].fps;
    fr -= Math.floor(fr / n) * n;
    const f0 = Math.floor(fr);
    const base = this.A.classRow[cls] + f.offset;
    this.r0 = base + f0;
    this.r1 = base + (f0 + 1 < n ? f0 + 1 : 0);
    this.rf = fr - f0;
  }

  /** Triangles of the instances currently shown (for stats), optionally only those passing `inView`. */
  triangles(inView?: (inst: number) => boolean): { instances: number; triangles: number } {
    let n = 0, t = 0;
    for (let i = 0; i < this.cur.length; i++) {
      const g = this.cur[i];
      if (g < 0 || (inView && !inView(i))) continue;
      n++;
      t += this.tris[g];
    }
    return { instances: n, triangles: t };
  }

  dispose(): void {
    this.mesh.dispose();
    this.blobs.geometry.dispose();
    (this.blobs.material as Material).dispose();
    this.data.texture.dispose();
  }
}

export { PedKind, TAU };

/** Round soft contact shadow (ambient occlusion under the feet), one quad per person. */
function createPersonBlobs(capacity: number): InstancedMesh {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5]), 3));
  g.setIndex([0, 2, 1, 0, 3, 2]);
  const m = new ShaderMaterial({
    vertexShader: /* glsl */ `
      varying vec2 vP;
      void main() {
        vP = position.xz * 2.0;
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec2 vP;
      void main() {
        float d = length(vP);
        float a = 0.42 * pow(max(0.0, 1.0 - d), 1.6);
        if (a < 0.004) discard;
        gl_FragColor = vec4(0.0, 0.0, 0.0, a);
      }`,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -8,
    polygonOffsetUnits: -32,
  });
  m.name = 'crowd-contact-shadows';
  const mesh = new InstancedMesh(g, m, Math.max(1, capacity));
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  mesh.name = 'crowd contact shadows';
  return mesh;
}

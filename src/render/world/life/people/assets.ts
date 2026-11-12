/**
 * Loader for the baked crowd (tools/bake-people → public/assets/life/people): manifest, geometry streams, the clip
 * data expanded into a dual-quaternion bone texture (forward kinematics per skeleton class, done once here, time-
 * sliced), the colour atlas, and the hand-held props (umbrella, phone, backpack) built here and bound to the skeleton.
 *
 * Bone texture: RGBA32F, texel (row * NB + bone) * 2 = real part, +1 = dual part, rows = class base + set frame.
 */
import {
  BufferAttribute, BufferGeometry, CylinderGeometry, DataTexture, FloatType, LinearMipmapLinearFilter, LinearFilter, Matrix4, NearestFilter,
  Quaternion, RGBAFormat, SphereGeometry, BoxGeometry, SRGBColorSpace, TextureLoader, Vector3, type Texture,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const PEOPLE_BASE = '/assets/life/people/';
export const BONE_TEX_W = 4096;

export const PART = { body: 0, head: 1, hair: 2, solid: 3, accent: 4, dark: 5, screen: 6, fabric: 7 } as const;

export interface LodInfo { vertices: number; indices: number; radius: number; pos: number; nrm: number; uv: number; bones: number; weights: number; part: number; index: number }
export interface CharInfo {
  id: string; sex: 'f' | 'm'; age: string; note: string; cls: string; height: number;
  skin: number[]; clusters: { mean: [number, number, number]; frac: number; lower: number }[]; hair: boolean; lods: LodInfo[];
}
export interface ClipMeasure { yOff: number; stride: number; seat: number; seatZ: number }
export interface Manifest {
  bones: string[]; parent: number[]; posBones: number[]; frameI16: number;
  clips: { name: string; fps: number; loop: boolean; gait: boolean }[];
  sets: Record<'f' | 'm', { start: number; frames: number; clips: { frames: number; offset: number; duration: number }[] }>;
  classes: { name: string; set: 'f' | 'm'; k: number; restPos: number[]; restQuat: number[]; clips: ClipMeasure[] }[];
  grips: Record<'f' | 'm', { umbrella: { pos: number[]; dir: number[] }; phone: { pos: number[]; dir: number[] } }>;
  atlas: { file: string; quest: string; width: number; height: number };
  characters: CharInfo[];
}

export interface PeopleAssets {
  manifest: Manifest;
  /** geometries: characters × 3 LODs, then props per class */
  geometries: BufferGeometry[];
  /** geometry index of character c, lod l */
  charGeo(c: number, l: number): number;
  /** geometry index of a prop for a class */
  propGeo(prop: 'umbrella' | 'phone' | 'backpack', cls: number): number;
  bones: DataTexture;
  atlas: Texture;
  /** first bone-texture row of each class */
  classRow: number[];
  /** class index of each character */
  charClass: number[];
  clipIndex: Record<string, number>;
  /** clip frame offset (within a set) and frame count, by class then clip */
  clipFrames(cls: number, clip: number): { offset: number; frames: number; duration: number };
  triangles: number[];
  dispose(): void;
}

const yieldFrame = () => new Promise<void>((r) => setTimeout(r, 0));

/** Load everything; resolves when the crowd can be drawn. `quest` picks the half-resolution atlas. */
export async function loadPeople(quest: boolean, maxAnisotropy: number): Promise<PeopleAssets> {
  const [mr, gr, ar] = await Promise.all([fetch(`${PEOPLE_BASE}people.json`), fetch(`${PEOPLE_BASE}people.bin`), fetch(`${PEOPLE_BASE}anim.bin`)]);
  if (!mr.ok || !gr.ok || !ar.ok) throw new Error('people assets missing — run `node tools/bake-people/bake.ts`');
  const manifest = (await mr.json()) as Manifest;
  const bin = await gr.arrayBuffer();
  const anim = new Int16Array(await ar.arrayBuffer());
  const atlasP = new TextureLoader().loadAsync(PEOPLE_BASE + (quest ? manifest.atlas.quest : manifest.atlas.file));

  // ── geometry
  const geometries: BufferGeometry[] = [];
  const triangles: number[] = [];
  for (const c of manifest.characters) {
    for (const L of c.lods) {
      const g = new BufferGeometry();
      const n = L.vertices;
      g.setAttribute('position', new BufferAttribute(new Float32Array(bin, L.pos, n * 3), 3));
      g.setAttribute('normal', new BufferAttribute(new Int8Array(bin, L.nrm, n * 4), 4, true));
      g.setAttribute('uv', new BufferAttribute(new Uint16Array(bin, L.uv, n * 2), 2, true));
      g.setAttribute('aBones', new BufferAttribute(new Uint8Array(bin, L.bones, n * 4), 4, false));
      g.setAttribute('aWeights', new BufferAttribute(new Uint8Array(bin, L.weights, n * 4), 4, true));
      g.setAttribute('aPart', new BufferAttribute(new Uint8Array(bin, L.part, n), 1, false));
      g.setIndex(new BufferAttribute(new Uint16Array(bin, L.index, L.indices), 1));
      g.computeBoundingSphere();
      g.boundingSphere!.center.set(0, 0.85, 0);
      g.boundingSphere!.radius = 1.15;
      geometries.push(g);
      triangles.push(L.indices / 3);
    }
  }
  const nChar = manifest.characters.length;
  const classIndex = new Map(manifest.classes.map((c, i) => [c.name, i]));
  const charClass = manifest.characters.map((c) => classIndex.get(c.cls)!);

  // ── skeleton classes: rest world matrices, bind inverses
  const NB = manifest.bones.length;
  const RF = new Matrix4().makeRotationY(Math.PI);
  const restWorld: Matrix4[][] = [];
  const bindInv: Matrix4[][] = [];
  const _m = new Matrix4(), _p = new Vector3(), _q = new Quaternion(), _s = new Vector3(1, 1, 1);
  for (const cl of manifest.classes) {
    const W: Matrix4[] = [];
    for (let i = 0; i < NB; i++) {
      _p.fromArray(cl.restPos, i * 3);
      _q.fromArray(cl.restQuat, i * 4);
      _m.compose(_p, _q, _s);
      W.push(i === 0 ? new Matrix4().multiplyMatrices(RF, _m) : new Matrix4().multiplyMatrices(W[manifest.parent[i]], _m));
    }
    restWorld.push(W);
    bindInv.push(W.map((w) => w.clone().invert()));
  }

  // ── props, per class (bound rigidly to one bone; built in that bone's rest frame)
  const propStart = geometries.length;
  const PROPS = ['umbrella', 'phone', 'backpack'] as const;
  for (let ci = 0; ci < manifest.classes.length; ci++) {
    const cl = manifest.classes[ci];
    for (const p of PROPS) {
      const g = buildProp(p, manifest, cl.set, restWorld[ci], cl.k);
      geometries.push(g);
      triangles.push(g.getIndex()!.count / 3);
    }
  }

  // ── bone texture (FK of every class over every frame of its clip set → dual quaternions)
  const rows = manifest.classes.reduce((s, c) => s + manifest.sets[c.set].frames, 0);
  const texels = rows * NB * 2;
  const H = Math.ceil(texels / BONE_TEX_W);
  const data = new Float32Array(BONE_TEX_W * H * 4);
  const classRow: number[] = [];
  const W: Matrix4[] = Array.from({ length: NB }, () => new Matrix4());
  const S = new Matrix4(), L = new Matrix4();
  const pos = new Vector3(), q = new Quaternion(), t = new Vector3();
  const prevQ = new Float32Array(NB * 4);
  const posBone = new Int8Array(NB).fill(-1);
  manifest.posBones.forEach((b, j) => (posBone[b] = j));
  const FI = manifest.frameI16;
  let row = 0;
  let tSlice = performance.now();
  for (let ci = 0; ci < manifest.classes.length; ci++) {
    const cl = manifest.classes[ci];
    const set = manifest.sets[cl.set];
    classRow.push(row);
    const k = cl.k;
    for (let f = 0; f < set.frames; f++, row++) {
      const fo = (set.start + f) * FI;
      for (let i = 0; i < NB; i++) {
        const qo = fo + 3 + manifest.posBones.length * 3 + i * 4;
        q.set(anim[qo] / 32767, anim[qo + 1] / 32767, anim[qo + 2] / 32767, anim[qo + 3] / 32767).normalize();
        if (i === 0) pos.set(anim[fo] * 1e-4 * k, anim[fo + 1] * 1e-4 * k, anim[fo + 2] * 1e-4 * k);
        else {
          pos.fromArray(cl.restPos, i * 3);
          const j = posBone[i];
          if (j >= 0) pos.x += anim[fo + 3 + j * 3] * 1e-4 * k, pos.y += anim[fo + 4 + j * 3] * 1e-4 * k, pos.z += anim[fo + 5 + j * 3] * 1e-4 * k;
        }
        L.compose(pos, q, _s);
        if (i === 0) W[0].multiplyMatrices(RF, L);
        else W[i].multiplyMatrices(W[manifest.parent[i]], L);
        S.multiplyMatrices(W[i], bindInv[ci][i]);
        // rigid S → dual quaternion (real r, dual d = ½ (t,0) ⊗ r)
        q.setFromRotationMatrix(S);
        t.setFromMatrixPosition(S);
        // keep each bone's quaternion in one hemisphere from frame to frame (interpolation in the shader)
        if (f > 0 && q.x * prevQ[i * 4] + q.y * prevQ[i * 4 + 1] + q.z * prevQ[i * 4 + 2] + q.w * prevQ[i * 4 + 3] < 0) q.set(-q.x, -q.y, -q.z, -q.w);
        prevQ[i * 4] = q.x; prevQ[i * 4 + 1] = q.y; prevQ[i * 4 + 2] = q.z; prevQ[i * 4 + 3] = q.w;
        const o = ((row * NB + i) * 2) * 4;
        data[o] = q.x; data[o + 1] = q.y; data[o + 2] = q.z; data[o + 3] = q.w;
        data[o + 4] = 0.5 * (t.x * q.w + t.y * q.z - t.z * q.y);
        data[o + 5] = 0.5 * (-t.x * q.z + t.y * q.w + t.z * q.x);
        data[o + 6] = 0.5 * (t.x * q.y - t.y * q.x + t.z * q.w);
        data[o + 7] = -0.5 * (t.x * q.x + t.y * q.y + t.z * q.z);
      }
      if (performance.now() - tSlice > 8) {
        await yieldFrame();
        tSlice = performance.now();
      }
    }
  }
  const bones = new DataTexture(data, BONE_TEX_W, H, RGBAFormat, FloatType);
  bones.minFilter = bones.magFilter = NearestFilter;
  bones.generateMipmaps = false;
  bones.needsUpdate = true;

  const atlas = await atlasP;
  atlas.colorSpace = SRGBColorSpace;
  atlas.minFilter = LinearMipmapLinearFilter;
  atlas.magFilter = LinearFilter;
  atlas.anisotropy = Math.min(4, maxAnisotropy);
  atlas.generateMipmaps = true;

  const clipIndex = Object.fromEntries(manifest.clips.map((c, i) => [c.name, i]));
  return {
    manifest, geometries, bones, atlas, classRow, charClass, clipIndex, triangles,
    charGeo: (c, l) => c * 3 + l,
    propGeo: (p, cls) => propStart + cls * PROPS.length + PROPS.indexOf(p),
    clipFrames: (cls, clip) => manifest.sets[manifest.classes[cls].set].clips[clip],
    dispose() {
      for (const g of geometries) g.dispose();
      bones.dispose();
      atlas.dispose();
    },
  };
  void nChar;
}

// ───────────────────────── props ─────────────────────────

/** Merge simple shapes into the crowd vertex format, all vertices bound to one bone, given in that bone's frame. */
function buildProp(kind: 'umbrella' | 'phone' | 'backpack', m: Manifest, set: 'f' | 'm', rest: Matrix4[], k: number): BufferGeometry {
  const parts: { g: BufferGeometry; part: number }[] = [];
  // the Rocketbox umbrella clips hold it in the left hand, the phone in the right
  const bone = m.bones.indexOf(kind === 'backpack' ? 'Bip01_Spine2' : kind === 'umbrella' ? 'Bip01_L_Hand' : 'Bip01_R_Hand');
  const add = (g: BufferGeometry, part: number, M: Matrix4) => {
    g.applyMatrix4(M);
    parts.push({ g: g.index ? g.toNonIndexed() : g, part });
  };
  // a frame in character space at the bone, then shapes placed along a grip axis
  const B = rest[bone];
  const grip = kind === 'umbrella' ? m.grips[set].umbrella : m.grips[set].phone;
  const gp = new Vector3().fromArray(grip.pos).applyMatrix4(B);
  const dir = new Vector3().fromArray(grip.dir).transformDirection(B).normalize();
  const align = (axis: Vector3, at: Vector3) => new Matrix4().makeRotationFromQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis)).setPosition(at);
  if (kind === 'umbrella') {
    // shaft through the fist along the grip axis, canopy ~0.8 m above the hand (clear of the head); handle below
    const A = align(dir, gp);
    add(new CylinderGeometry(0.008, 0.008, 1.0, 6, 1, true).translate(0, 0.4, 0), PART.dark, A);
    add(new CylinderGeometry(0.014, 0.014, 0.12, 6).translate(0, -0.05, 0), PART.dark, A);
    // canopy: shallow cone of 8 panels with a slight sag between the ribs
    const R = 0.52, segs = 16;
    const canopy = new CylinderGeometry(0.012, R, 0.2, segs, 2, true);
    const p = canopy.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i), y = p.getY(i);
      const a = Math.atan2(z, x);
      const rr = Math.hypot(x, z);
      const sag = 0.035 * (rr / R) * (0.5 - 0.5 * Math.cos(8 * a));
      p.setY(i, y - sag);
    }
    canopy.computeVertexNormals();
    add(canopy.translate(0, 0.8, 0), PART.accent, A);
    // underside (dark) so the canopy is not see-through from below
    const under = new CylinderGeometry(0.012, R * 0.995, 0.2, segs, 1, true);
    under.scale(-1, 1, 1);
    add(under.translate(0, 0.795, 0), PART.accent, A);
    add(new SphereGeometry(0.012, 6, 4).translate(0, 0.92, 0), PART.dark, A);
  } else if (kind === 'phone') {
    // flat in the palm, screen facing the head
    const A = align(dir, gp);
    const ph = new BoxGeometry(0.072, 0.009, 0.15);
    add(ph.translate(0, 0.012, 0.0), PART.dark, A);
    add(new BoxGeometry(0.064, 0.001, 0.138).translate(0, 0.017, 0), PART.screen, A);
  } else {
    // backpack against the upper back (character space: back = +Z), then expressed relative to Spine2's rest
    const sp = new Vector3().setFromMatrixPosition(B);
    const s = k;
    // soft pack: a squashed, slightly tapered capsule (no box corners)
    const body = new SphereGeometry(0.5, 14, 10);
    const pp = body.getAttribute('position');
    for (let i = 0; i < pp.count; i++) {
      let x = pp.getX(i), y = pp.getY(i), z = pp.getZ(i);
      // flatten the top / bottom into a rounded block
      y = Math.sign(y) * Math.min(Math.abs(y) * 1.35, 0.5);
      x = Math.sign(x) * Math.min(Math.abs(x) * 1.25, 0.5);
      const taper = 1 - 0.12 * (y + 0.5);
      pp.setXYZ(i, x * 0.29 * s * taper, y * 0.4 * s, z * 0.13 * s);
    }
    body.computeVertexNormals();
    add(body, PART.fabric, new Matrix4().makeTranslation(sp.x, sp.y - 0.12 * s, sp.z + 0.17 * s));
    for (const x of [-0.08, 0.08]) {
      add(new BoxGeometry(0.04 * s, 0.42 * s, 0.012).translate(0, 0, 0), PART.dark, new Matrix4().makeRotationX(-0.25).setPosition(sp.x + x * s, sp.y + 0.02, sp.z - 0.07 * s));
    }
  }
  // to the crowd vertex format
  const merged = mergeGeometries(parts.map(({ g, part }) => {
    const n = g.getAttribute('position').count;
    const pa = new Uint8Array(n).fill(part);
    const out = new BufferGeometry();
    out.setAttribute('position', g.getAttribute('position'));
    out.setAttribute('normal', g.getAttribute('normal'));
    out.setAttribute('aPartF', new BufferAttribute(pa, 1));
    return out;
  }))!;
  const n = merged.getAttribute('position').count;
  const P = merged.getAttribute('position'), N = merged.getAttribute('normal'), PA = merged.getAttribute('aPartF');
  const g = new BufferGeometry();
  const nrm = new Int8Array(n * 4);
  for (let i = 0; i < n; i++) {
    nrm[i * 4] = Math.round(N.getX(i) * 127); nrm[i * 4 + 1] = Math.round(N.getY(i) * 127); nrm[i * 4 + 2] = Math.round(N.getZ(i) * 127);
  }
  const bones = new Uint8Array(n * 4);
  const weights = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    bones[i * 4] = bone;
    weights[i * 4] = 255;
  }
  const part = new Uint8Array(n);
  for (let i = 0; i < n; i++) part[i] = PA.getX(i);
  g.setAttribute('position', new BufferAttribute(new Float32Array(P.array as ArrayLike<number>), 3));
  g.setAttribute('normal', new BufferAttribute(nrm, 4, true));
  g.setAttribute('uv', new BufferAttribute(new Uint16Array(n * 2), 2, true));
  g.setAttribute('aBones', new BufferAttribute(bones, 4, false));
  g.setAttribute('aWeights', new BufferAttribute(weights, 4, true));
  g.setAttribute('aPart', new BufferAttribute(part, 1, false));
  const idx = new Uint16Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  g.setIndex(new BufferAttribute(idx, 1));
  g.computeBoundingSphere();
  g.boundingSphere!.center.set(0, 1.0, 0);
  g.boundingSphere!.radius = 1.3;
  return g;
}

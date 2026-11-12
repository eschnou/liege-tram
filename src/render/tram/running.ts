/**
 * Running gear and roof: bogies with rotating wheelsets, roof fairings / equipment / rear-view camera pods,
 * the single-arm pantograph (two-link IK driven by state.pantograph) and the articulation bellows
 * (a single deformable world-space mesh following the relative pose of neighbouring modules).
 */
import {
  Bone,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  LatheGeometry,
  type Material,
  Mesh,
  MeshStandardMaterial,
  type Matrix4,
  TorusGeometry,
  Uint16BufferAttribute,
  Vector2,
  Vector3,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { TramSpec } from '../../core/contracts.ts';
import { GAP, gangwayShape, type ModuleLayout, type Profile } from './body.ts';
import { NOSE } from './livery.ts';
import { Bucket, type Buckets, clamp, mat } from './geom.ts';
import { lin } from './geom.ts';
import type { SharedMaterials } from './materials.ts';

// ───────────────────────── bogies ─────────────────────────

export interface BogieRig {
  root: Group;
  meshes: number;
  setWheelAngle(a: number): void;
}

const bogieGeoCache = new Map<string, { frame: BufferGeometry; frameMetal: BufferGeometry; wheelset: BufferGeometry }>();

function wheelsetGeometry(spec: TramSpec, cheap: boolean): Bucket {
  const r = spec.wheelDiameter / 2;
  const seg = cheap ? 14 : 32;
  const b = new Bucket();
  const prof = [
    [0.07, -0.055], [0.16, -0.06], [r - 0.035, -0.065], [r - 0.004, -0.062], [r, -0.04], [r + 0.004, 0.012],
    [r + 0.026, 0.024], [r + 0.03, 0.034], [r + 0.022, 0.045], [r - 0.03, 0.05], [0.2, 0.045], [0.09, 0.06], [0.07, 0.06],
  ].map(([x, y]) => new Vector2(x, y));
  const xw = spec.gauge / 2 + 0.035;
  for (const s of [-1, 1]) {
    // lathe axis = Y; rotate so axis = X; flange toward the track centre
    const lg = new LatheGeometry(prof, seg);
    const m = mat(s * xw, 0, 0, 0, 0, s > 0 ? Math.PI / 2 : -Math.PI / 2);
    b.add(lg, m, { color: 0x8c8f92 });
    // brake disc
    b.add(new CylinderGeometry(0.22, 0.22, 0.035, seg), mat(s * (xw - 0.2), 0, 0, 0, 0, Math.PI / 2), { color: 0x6c6e70 });
    // spokes/plate marking so rotation is visible
    b.add(new BoxGeometry(0.012, 0.36, 0.05), mat(s * (xw + 0.065), 0, 0), { color: 0x3a3a3a });
  }
  b.add(new CylinderGeometry(0.07, 0.07, xw * 2 + 0.1, cheap ? 8 : 16), mat(0, 0, 0, 0, 0, Math.PI / 2), { color: 0x55585b });
  return b;
}

const WB = 1.8;

function bogieBucketsRaw(spec: TramSpec, motored: boolean, cheap: boolean): { fr: Bucket; fm: Bucket } {
  const r = spec.wheelDiameter / 2;
  const wb = WB;
  {
    const fr = new Bucket(), fm = new Bucket();
    const xs = spec.gauge / 2 + 0.24;
    for (const s of [-1, 1]) {
      // outside side frame
      fr.add(new BoxGeometry(0.16, 0.22, wb + 0.75), mat(s * xs, r + 0.02, 0), { color: 0x26282a });
      fr.add(new BoxGeometry(0.2, 0.1, wb + 0.95), mat(s * xs, r + 0.16, 0), { color: 0x202224 });
      for (const a of [-1, 1]) {
        // axle box + primary chevron springs
        fr.add(new BoxGeometry(0.22, 0.2, 0.26), mat(s * (xs - 0.02), r, (a * wb) / 2), { color: 0x2e3032 });
        fr.add(new BoxGeometry(0.18, 0.08, 0.32), mat(s * (xs - 0.02), r + 0.13, (a * wb) / 2), { color: 0x101010 });
        if (motored) {
          // longitudinal traction motor + gearbox outside the wheel
          fm.add(new CylinderGeometry(0.16, 0.16, 0.5, cheap ? 10 : 20), mat(s * (xs + 0.05), r + 0.05, (a * wb) / 2 - a * 0.55, Math.PI / 2), { color: 0x3a3d40 });
          fm.add(new BoxGeometry(0.2, 0.3, 0.22), mat(s * (xs - 0.05), r, (a * wb) / 2 - a * 0.22), { color: 0x45484b });
        }
      }
      // magnetic track brake shoe between the wheels, just above the rail
      fm.add(new BoxGeometry(0.1, 0.07, wb - 0.75), mat(s * (spec.gauge / 2 + 0.035), 0.06, 0), { color: 0x3c3c3c });
      fr.add(new BoxGeometry(0.03, 0.18, 0.12), mat(s * (spec.gauge / 2 + 0.035), 0.16, -0.3), { color: 0x222222 });
      fr.add(new BoxGeometry(0.03, 0.18, 0.12), mat(s * (spec.gauge / 2 + 0.035), 0.16, 0.3), { color: 0x222222 });
      // sand pipes
      for (const a of [-1, 1]) fm.add(new CylinderGeometry(0.012, 0.012, 0.3, 6), mat(s * (spec.gauge / 2 + 0.03), 0.16, a * (wb / 2 + r + 0.05), 0.4 * a), { color: 0x777777 });
    }
    // transoms
    fr.add(new BoxGeometry(xs * 2, 0.14, 0.24), mat(0, r + 0.1, 0.0), { color: 0x26282a });
    fr.add(new BoxGeometry(xs * 2, 0.08, 0.1), mat(0, r + 0.2, 0.45), { color: 0x26282a });
    fr.add(new BoxGeometry(xs * 2, 0.08, 0.1), mat(0, r + 0.2, -0.45), { color: 0x26282a });
    return { fr, fm };
  }
}

/** Static bogie (no wheel rotation) merged into module buckets — cheap variant. z: build-frame. */
export function bogieIntoBuckets(spec: TramSpec, motored: boolean, B: Buckets, z: number): void {
  const { fr, fm } = bogieBucketsRaw(spec, motored, true);
  const ws = wheelsetGeometry(spec, true);
  const r = spec.wheelDiameter / 2;
  B.get('plastic').merge(fr, mat(0, 0, z));
  const M = B.get('metal');
  M.merge(fm, mat(0, 0, z));
  for (const a of [-1, 1]) M.merge(ws, mat(0, r, z + (a * WB) / 2));
}

export function buildBogie(spec: TramSpec, motored: boolean, cheap: boolean, S: SharedMaterials): BogieRig {
  const key = `${spec.wheelDiameter}|${spec.gauge}|${motored}|${cheap}`;
  let g = bogieGeoCache.get(key);
  const r = spec.wheelDiameter / 2;
  const wb = WB;
  if (!g) {
    const { fr, fm } = bogieBucketsRaw(spec, motored, cheap);
    g = { frame: fr.build(), frameMetal: fm.build(), wheelset: wheelsetGeometry(spec, cheap).build() };
    bogieGeoCache.set(key, g);
  }
  const root = new Group();
  root.add(new Mesh(g.frame, S.plastic), new Mesh(g.frameMetal, S.metal));
  const axles: Mesh[] = [];
  for (const a of [-1, 1]) {
    const w = new Mesh(g.wheelset, S.metal);
    w.position.set(0, r, (a * wb) / 2);
    root.add(w);
    axles.push(w);
  }
  return {
    root,
    meshes: 4,
    setWheelAngle(a: number) {
      for (const w of axles) w.rotation.x = a;
    },
  };
}

// ───────────────────────── roof ─────────────────────────

export interface RoofOpts {
  cheap: boolean;
  spec: TramSpec;
}

/** Fairing loft with rounded ends: cross-section rises from the roof shoulder to `top`. */
function fairing(p: Profile, b: Bucket, za: number, zb: number, top: number, inset: number, endLen: number, nz: number, frontOnly = false, color = 0xb9bec3): void {
  const cc: [number, number, number] = lin(color);
  const lv = p.lv;
  const W = lv.W;
  const base = lv.roof - 0.1;
  const sec: [number, number][] = [
    [W - 0.28 - inset, base],
    [W - 0.31 - inset, base + 0.1],
    [W - 0.34 - inset, top - 0.1],
    [W - 0.39 - inset, top - 0.03],
    [W - 0.48 - inset, top],
    [0.0, top + 0.005],
  ];
  const full: [number, number][] = [...sec, ...[...sec].reverse().slice(1).map(([x, y]) => [-x, y] as [number, number])];
  const zs: number[] = [];
  for (let k = 0; k <= nz; k++) {
    const f = k / nz;
    // concentrate samples in the rounded ends
    const e = 0.5 - 0.5 * Math.cos(f * Math.PI);
    zs.push(za + (zb - za) * (frontOnly ? f * f * 0.0 + e * 0 + f : e));
  }
  const hgt = (z: number) => {
    const d0 = (z - za) / endLen, d1 = (zb - z) / endLen;
    const d = Math.min(d0, frontOnly ? 99 : d1);
    return d >= 1 ? 1 : Math.sqrt(Math.max(0, 1 - (1 - d) * (1 - d)));
  };
  const ring = (z: number) => {
    const h = hgt(z);
    return full.map(([x, y]) => new Vector3(x * (0.9 + 0.1 * h), base + (y - base) * h, z));
  };
  const rings = zs.map(ring);
  const idx: number[][] = [];
  const n = new Vector3(), t1 = new Vector3(), t2 = new Vector3();
  for (let k = 0; k < rings.length; k++) {
    idx.push([]);
    for (let i = 0; i < full.length; i++) {
      const prev = rings[k][Math.max(0, i - 1)], next = rings[k][Math.min(full.length - 1, i + 1)];
      t1.subVectors(next, prev);
      const pk = rings[Math.max(0, k - 1)][i], nk = rings[Math.min(rings.length - 1, k + 1)][i];
      t2.subVectors(nk, pk);
      n.crossVectors(t2, t1).normalize();
      if (!isFinite(n.x) || n.lengthSq() < 0.5) n.set(0, 1, 0);
      idx[k].push(b.vert(rings[k][i], n, 0, 0, cc, [0, 0, 0, 0]));
    }
  }
  for (let k = 0; k < rings.length - 1; k++)
    for (let i = 0; i < full.length - 1; i++) b.quad(idx[k][i], idx[k + 1][i], idx[k + 1][i + 1], idx[k][i + 1]);
}

export function buildRoof(p: Profile, lay: ModuleLayout, B: Buckets, o: RoofOpts): void {
  const lv = p.lv;
  const P = B.get('plastic');
  const nz = o.cheap ? 8 : 16;
  // The silver fairings are part of the shell (livery.ts). On top of the flat roof, between the fairings, sit the
  // dark equipment boxes (HVAC, converters, batteries), only visible from above.
  if (lay.kind === 'long') {
    fairing(p, P, -1.6, 1.6, lv.top + 0.06, 0.55, 0.35, nz, false, 0x2b2e33);
    if (!o.cheap) for (let k = -6; k <= 6; k++) P.add(new BoxGeometry(0.9, 0.012, 0.03), mat(0, lv.top + 0.066, k * 0.2), { color: 0x16171a });
  } else if (lay.kind === 'cab') {
    fairing(p, P, lay.noseZ0 + 0.3, lay.z1 - 0.5, lv.top + 0.04, 0.6, 0.4, nz, false, 0x2b2e33);
    // rear-view camera pods on the cab side above the narrow window (photos: round black pod, ~2 m behind the tip)
    const base = lay.noseZ0 - NOSE.len;
    for (const s of [-1, 1]) {
      const z = base + 2.0;
      const y = lv.winTop + 0.25;
      const r = { s: 0, x: 0, y: 0, nx: 0, ny: 0, b: 0 };
      const xb = p.atY(y, r).x;
      P.add(new BoxGeometry(0.05, 0.07, 0.1), mat(s * (xb + 0.02), y, z), { color: 0x0c0c0d });
      P.add(new CylinderGeometry(0.05, 0.055, 0.16, o.cheap ? 10 : 18), mat(s * (xb + 0.07), y - 0.005, z - 0.02, Math.PI / 2), { color: 0x0e0f10 });
      P.add(new CylinderGeometry(0.03, 0.03, 0.01, 12), mat(s * (xb + 0.07), y - 0.005, z + 0.062, Math.PI / 2), { color: 0x050506 });
    }
  } else {
    fairing(p, P, lay.z0 + 0.3, lay.z1 - 0.3, lv.top + 0.03, 0.6, 0.3, nz, false, 0x2b2e33);
  }
}

// ───────────────────────── pantograph ─────────────────────────

let pantoGeo: { base: BufferGeometry; lower: BufferGeometry; upper: BufferGeometry; head: BufferGeometry; cheap: boolean } | null = null;
const L1 = 1.72, L2 = 1.78;

export function pantographGeometry(cheap: boolean): { base: BufferGeometry; lower: BufferGeometry; upper: BufferGeometry; head: BufferGeometry; cheap: boolean } {
  if (pantoGeo && pantoGeo.cheap === cheap) return pantoGeo;
  const seg = cheap ? 6 : 10;
  const tube = (b: Bucket, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, r: number, col = 0x9a9ea2) => {
    const a = new Vector3(x0, y0, z0), c = new Vector3(x1, y1, z1);
    const len = a.distanceTo(c);
    const g = new CylinderGeometry(r, r, len, seg);
    const mid = a.clone().add(c).multiplyScalar(0.5);
    const dir = c.clone().sub(a).normalize();
    const m = mat(mid.x, mid.y, mid.z);
    const q = new Vector3(0, 1, 0);
    const axis = q.clone().cross(dir);
    const ang = Math.acos(clamp(q.dot(dir), -1, 1));
    if (axis.lengthSq() > 1e-8) m.multiply(new (m.constructor as typeof import('three').Matrix4)().makeRotationAxis(axis.normalize(), ang));
    b.add(g, m, { color: col });
  };
  const base = new Bucket();
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      base.add(new CylinderGeometry(0.05, 0.06, 0.26, seg), mat(sx * 0.45, 0.13, sz * 0.5), { color: 0x5a4a3a });
      for (let k = 0; k < 4; k++) base.add(new CylinderGeometry(0.075, 0.075, 0.018, seg), mat(sx * 0.45, 0.05 + k * 0.055, sz * 0.5), { color: 0x6a5846 });
    }
  base.add(new BoxGeometry(1.1, 0.06, 1.2), mat(0, 0.29, 0), { color: 0x7c8084 });
  base.add(new BoxGeometry(0.3, 0.12, 0.25), mat(0, 0.36, -0.8), { color: 0x6a6e72 });
  // lower arm: along +z of its pivot (two tubes converging)
  const lower = new Bucket();
  tube(lower, -0.32, 0, 0, -0.04, 0, L1, 0.03);
  tube(lower, 0.32, 0, 0, 0.04, 0, L1, 0.03);
  tube(lower, -0.32, 0, 0, 0.32, 0, 0, 0.04);
  tube(lower, -0.2, 0, 0.6, 0.2, 0, 0.6, 0.015);
  lower.add(new CylinderGeometry(0.05, 0.05, 0.16, seg), mat(0, 0, L1, 0, 0, Math.PI / 2), { color: 0x8a8e92 });
  // control rod
  tube(lower, 0, -0.08, 0.02, 0, -0.03, L1 - 0.1, 0.012, 0x6a6e72);
  const upper = new Bucket();
  tube(upper, 0, 0, 0, -0.03, 0, L2, 0.025);
  tube(upper, 0, 0, 0, 0.03, 0, L2, 0.025);
  tube(upper, -0.03, 0, L2, 0.03, 0, L2, 0.02);
  const head = new Bucket();
  for (const dz of [-0.16, 0.16]) {
    head.add(new BoxGeometry(1.15, 0.035, 0.05), mat(0, 0.12, dz), { color: 0x2a2a2a }); // carbon strips
    head.add(new BoxGeometry(1.2, 0.02, 0.04), mat(0, 0.09, dz), { color: 0x8a8e92 });
    for (const s of [-1, 1]) {
      const horn = new TorusGeometry(0.2, 0.012, 6, cheap ? 6 : 12, Math.PI / 2);
      head.add(horn, mat(s * 0.58, -0.08, dz, 0, s > 0 ? 0 : Math.PI, 0), { color: 0x8a8e92 });
    }
  }
  tube(head, 0, 0, -0.16, 0, 0.09, -0.16, 0.012);
  tube(head, 0, 0, 0.16, 0, 0.09, 0.16, 0.012);
  tube(head, 0, 0, -0.18, 0, 0, 0.18, 0.02);
  pantoGeo = { base: base.build(), lower: lower.build(), upper: upper.build(), head: head.build(), cheap };
  return pantoGeo;
}

export class Pantograph {
  readonly root = new Group();
  private lower = new Group();
  private upper = new Group();
  private head = new Group();
  private yb: number;
  private zb = -0.75;
  private yFold: number;
  private yWire: number;
  /** With `bones`: no meshes, one Bone per part (base, lower arm, upper arm, head) for a skinned tram mesh. */
  readonly bones: Bone[] = [];
  constructor(p: Profile, S: SharedMaterials, cheap: boolean, wireHeight: number, bones = false) {
    const g = pantographGeometry(cheap);
    const roofY = p.lv.roof;
    const base = bones ? new Bone() : new Mesh(g.base, S.metal);
    base.position.y = roofY - 0.02;
    this.root.add(base);
    this.yb = roofY + 0.33;
    if (bones) {
      const bl = new Bone(), bu = new Bone(), bh = new Bone();
      this.lower.add(bl);
      this.upper.add(bu);
      this.head.add(bh);
      this.bones.push(base as Bone, bl, bu, bh);
    } else {
      this.lower.add(new Mesh(g.lower, S.metal));
      this.upper.add(new Mesh(g.upper, S.metal));
      this.head.add(new Mesh(g.head, S.metal));
    }
    this.root.add(this.lower, this.upper, this.head);
    this.yFold = roofY + 0.5;
    this.yWire = wireHeight - 0.13;
    this.set(0);
  }
  set(raise: number): void {
    const e = raise * raise * (3 - 2 * raise);
    const yh = this.yFold + (this.yWire - this.yFold) * e;
    const zh = this.zb + 0.08;
    const dy = yh - this.yb, dz = zh - this.zb;
    const d = clamp(Math.hypot(dy, dz), Math.abs(L1 - L2) + 1e-3, L1 + L2 - 1e-3);
    const phi = Math.atan2(dy, dz);
    const a = Math.acos(clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1));
    const psi = phi - a;
    const kz = this.zb + L1 * Math.cos(psi), ky = this.yb + L1 * Math.sin(psi);
    this.lower.position.set(0, this.yb, this.zb);
    this.lower.rotation.x = -psi;
    const chi = Math.atan2(yh - ky, zh - kz);
    this.upper.position.set(0, ky, kz);
    this.upper.rotation.x = -chi;
    this.head.position.set(0, yh, zh);
  }
}

// ───────────────────────── bellows ─────────────────────────

/** Bellows cross-section: outer ring (shell profile inset) then the inner gangway octagon; [x, y, nx, ny, side]. */
function bellowsRing(p: Profile, cheap: boolean): { pts: number[][]; nOuter: number } {
  const lv = p.lv;
  const FL = lv.FL;
  const outer: [number, number, number, number][] = [];
  const rows = p.endRows.filter((_, i) => i % (cheap ? 2 : 1) === 0 || i === p.endRows.length - 1);
  const ins = 0.05;
  for (const r of rows) outer.push([r.x - r.nx * ins, r.y - r.ny * ins, r.nx, r.ny]);
  const outerFull = [...[...outer].reverse().map(([x, y, nx, ny]) => [-x, y, -nx, ny] as [number, number, number, number]), ...outer.slice(1)];
  const oct = gangwayShape(lv);
  const inner: [number, number, number, number][] = [];
  for (let k = 0; k <= oct.length; k++) {
    const a = oct[k % oct.length], b = oct[(k + 1) % oct.length];
    const steps = 2;
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
      const len = Math.hypot(x, y - (FL + 1.0)) || 1;
      inner.push([x, y, -x / len, -(y - (FL + 1.0)) / len]);
    }
  }
  inner.push(inner[0]);
  return { pts: [...outerFull.map((q) => [...q, 1]), ...inner.map((q) => [...q, -1])], nOuter: outerFull.length };
}

/**
 * Static skinned version of the bellows (cheap variant): every ring vertex is bound to the end bones of the two
 * neighbouring modules with weights (1 − t, t) — linear blend skinning reproduces Bellows.update() on the GPU.
 * Positions are in the end-bone frames (bone at (0, −FL, zEnd) in the module's body group): (x, y above rail, 0).
 */
export function bellowsSkinGeometry(p: Profile, lays: ModuleLayout[], cheap: boolean, bone: (joint: number, side: 0 | 1) => number): BufferGeometry {
  const FL = p.lv.FL;
  const { pts, nOuter } = bellowsRing(p, cheap);
  const P = pts.length, R = cheap ? 5 : 11, J = lays.length - 1;
  const nv = J * R * P;
  const pos = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3), col = new Float32Array(nv * 3);
  const si = new Uint16Array(nv * 4), sw = new Float32Array(nv * 4);
  const idx: number[] = [];
  for (let j = 0; j < J; j++)
    for (let r = 0; r < R; r++)
      for (let k = 0; k < P; k++) {
        const v = (j * R + r) * P + k;
        const [x, y, nx, ny, side] = pts[k];
        const t = r / (R - 1);
        const rib = r % 2 === 1 ? -0.028 * side : 0;
        pos.set([x + nx * rib, y + ny * rib, 0], v * 3);
        nrm.set([nx, ny, 0], v * 3);
        const ribC = r % 2 === 1 ? 0.55 : 1.0;
        const inner = k >= nOuter;
        const floor = inner && pts[k][1] < FL + 0.01 && (k + 1 < P ? pts[k + 1][1] < FL + 0.01 : false);
        const c = floor ? 0.32 : inner ? 0.09 * ribC : 0.06 * ribC;
        col.set([c, c, c], v * 3);
        si.set([bone(j, 0), bone(j, 1), 0, 0], v * 4);
        sw.set([1 - t, t, 0, 0], v * 4);
        if (r < R - 1 && k < P - 1 && k !== nOuter - 1) {
          const a = v, b = v + 1, cc = v + P + 1, d = v + P;
          if (inner) idx.push(a, d, cc, a, cc, b);
          else idx.push(a, b, cc, a, cc, d);
        }
      }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setAttribute('normal', new BufferAttribute(nrm, 3));
  g.setAttribute('color', new BufferAttribute(col, 3));
  g.setAttribute('skinIndex', new Uint16BufferAttribute(si, 4));
  g.setAttribute('skinWeight', new BufferAttribute(sw, 4));
  g.setIndex(idx);
  return g;
}

/** All articulation bellows of one tram in a single deformable mesh (root/world frame). */
export class Bellows {
  readonly mesh: Mesh;
  private geo: BufferGeometry;
  private pos: Float32Array;
  private nrm: Float32Array;
  private localA: Float32Array; // per joint, per ring-point: x, y, nx, ny (+ rib sign)
  private joints: { a: number; b: number; zA: number; zB: number }[] = [];
  private P: number;
  private rings: number;
  private mat: Material;
  constructor(p: Profile, lays: ModuleLayout[], _plastic: Material, cheap: boolean) {
    const lv = p.lv;
    const FL = lv.FL;
    const { pts, nOuter } = bellowsRing(p, cheap);
    this.P = pts.length;
    this.rings = cheap ? 5 : 11;
    for (let i = 0; i < lays.length - 1; i++) this.joints.push({ a: i, b: i + 1, zA: lays[i].L / 2 - GAP, zB: -lays[i + 1].L / 2 + GAP });
    this.localA = new Float32Array(this.P * 5);
    pts.forEach((q, k) => this.localA.set([q[0], q[1] - FL, q[2], q[3], q[4]], k * 5));
    const nv = this.joints.length * this.rings * this.P;
    this.pos = new Float32Array(nv * 3);
    this.nrm = new Float32Array(nv * 3);
    const col = new Float32Array(nv * 3);
    const idx: number[] = [];
    for (let j = 0; j < this.joints.length; j++)
      for (let r = 0; r < this.rings; r++)
        for (let k = 0; k < this.P; k++) {
          const v = (j * this.rings + r) * this.P + k;
          const rib = r % 2 === 1 ? 0.55 : 1.0;
          const inner = k >= nOuter;
          const floor = inner && pts[k][1] < FL + 0.01 && (k + 1 < this.P ? pts[k + 1][1] < FL + 0.01 : false);
          const c = floor ? 0.32 : inner ? 0.09 * rib : 0.06 * rib;
          col[v * 3] = col[v * 3 + 1] = col[v * 3 + 2] = c;
          if (r < this.rings - 1 && k < this.P - 1 && k !== nOuter - 1) {
            const a = v, b = v + 1, cc = v + this.P + 1, d = v + this.P;
            if (inner) idx.push(a, d, cc, a, cc, b);
            else idx.push(a, b, cc, a, cc, d);
          }
        }
    const g = new BufferGeometry();
    const pa = new BufferAttribute(this.pos, 3);
    pa.setUsage(DynamicDrawUsage);
    const na = new BufferAttribute(this.nrm, 3);
    na.setUsage(DynamicDrawUsage);
    g.setAttribute('position', pa);
    g.setAttribute('normal', na);
    g.setAttribute('color', new BufferAttribute(col, 3));
    g.setIndex(idx);
    this.geo = g;
    this.mat = new MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.85, side: DoubleSide });
    this.mesh = new Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.name = 'bellows';
  }

  /** mods: module body matrices relative to the tram root. */
  update(mods: readonly Matrix4[]): void {
    const L = this.localA, pos = this.pos, nrm = this.nrm, P = this.P, R = this.rings;
    for (let j = 0; j < this.joints.length; j++) {
      const J = this.joints[j];
      const ea = mods[J.a].elements, eb = mods[J.b].elements;
      for (let k = 0; k < P; k++) {
        const x = L[k * 5], y = L[k * 5 + 1], nx = L[k * 5 + 2], ny = L[k * 5 + 3], side = L[k * 5 + 4];
        const ax = ea[0] * x + ea[4] * y + ea[8] * J.zA + ea[12];
        const ay = ea[1] * x + ea[5] * y + ea[9] * J.zA + ea[13];
        const az = ea[2] * x + ea[6] * y + ea[10] * J.zA + ea[14];
        const bx = eb[0] * x + eb[4] * y + eb[8] * J.zB + eb[12];
        const by = eb[1] * x + eb[5] * y + eb[9] * J.zB + eb[13];
        const bz = eb[2] * x + eb[6] * y + eb[10] * J.zB + eb[14];
        const anx = ea[0] * nx + ea[4] * ny, any = ea[1] * nx + ea[5] * ny, anz = ea[2] * nx + ea[6] * ny;
        const bnx = eb[0] * nx + eb[4] * ny, bny = eb[1] * nx + eb[5] * ny, bnz = eb[2] * nx + eb[6] * ny;
        for (let r = 0; r < R; r++) {
          const t = r / (R - 1);
          const rib = r % 2 === 1 ? -0.028 * side : 0;
          const v = ((j * R + r) * P + k) * 3;
          const mx = anx + (bnx - anx) * t, my = any + (bny - any) * t, mz = anz + (bnz - anz) * t;
          pos[v] = ax + (bx - ax) * t + mx * rib;
          pos[v + 1] = ay + (by - ay) * t + my * rib;
          pos[v + 2] = az + (bz - az) * t + mz * rib;
          nrm[v] = mx;
          nrm[v + 1] = my;
          nrm[v + 2] = mz;
        }
      }
    }
    (this.geo.getAttribute('position') as BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('normal') as BufferAttribute).needsUpdate = true;
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
  }
}

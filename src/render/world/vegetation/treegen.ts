/**
 * Procedural tree models. A model is grown once per (archetype, variant) at the archetype's nominal size and
 * instanced (scaled, rotated, recoloured) for every tree of that kind.
 *
 * Growth is guided by the archetype's crown envelope (species.ts), the same envelope that drives the mid-distance
 * crowns, so the three levels of detail share their silhouette:
 *  - excurrent (conifers, birch, columnar, saplings): a leader to the top, whorled/alternate primary branches whose
 *    length reaches the envelope;
 *  - decurrent (plane, chestnut, lime, maple, beech, pine): the trunk forks into 3-5 scaffold limbs growing towards
 *    targets near the envelope, plus low lateral limbs; secondary and tertiary branches fill the crown.
 * Leaves are clustered cards (one card = a twig with 5-20 leaves from the atlas) hung on the outer branches, with
 * normals bent outwards from the crown centre (soft crown shading) and ambient occlusion baked from the depth inside
 * the crown. Fine twigs are "twig cards" (always there, they carry the winter silhouette).
 *
 * Vertex attributes: position, normal, uv, aVeg = (sway weight, branch phase, flutter, kind 0 bark / 1 leaf / 2 twig),
 * aVeg2 = (ambient occlusion, card random, 0, 0).
 */
import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import { Rng, clamp } from './rng.ts';
import { envelope, type Archetype } from './species.ts';

export interface Detail {
  /** Radial segments of the trunk; branches get fewer. */
  trunkRadial: number;
  /** Multiplier on the number of branches of the finest level. */
  branchScale: number;
  /** Grow a third (tertiary) branch level as geometry. */
  tertiary: boolean;
  /** Multiplier on the number of leaf cards. */
  leafScale: number;
}

export const DETAIL_HIGH: Detail = { trunkRadial: 12, branchScale: 1, tertiary: true, leafScale: 1 };
export const DETAIL_QUEST: Detail = { trunkRadial: 7, branchScale: 0.55, tertiary: false, leafScale: 0.55 };

export interface TreeModel {
  geometry: BufferGeometry;
  /** Nominal height / crown radius of the generated model (m). */
  height: number;
  radius: number;
  crownBase: number;
  triangles: number;
}

class Builder {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  veg: number[] = [];
  veg2: number[] = [];
  idx: number[] = [];
  get count(): number {
    return this.pos.length / 3;
  }
  v(p: Vector3, n: Vector3, u: number, w: number, sway: number, phase: number, flutter: number, kind: number, ao: number, rnd: number): number {
    this.pos.push(p.x, p.y, p.z);
    this.nor.push(n.x, n.y, n.z);
    this.uv.push(u, w);
    this.veg.push(sway, phase, flutter, kind);
    this.veg2.push(ao, rnd, 0, 0);
    return this.count - 1;
  }
  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    g.setAttribute('aVeg', new BufferAttribute(new Float32Array(this.veg), 4));
    g.setAttribute('aVeg2', new BufferAttribute(new Float32Array(this.veg2), 4));
    g.setIndex(new BufferAttribute(this.count > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx), 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

interface Branch {
  pts: Vector3[];
  rad: number[];
  level: number;
  phase: number;
  length: number;
}

const UP = new Vector3(0, 1, 0);

function randomUnit(rng: Rng, out = new Vector3()): Vector3 {
  const z = rng.range(-1, 1), a = rng.next() * Math.PI * 2, r = Math.sqrt(1 - z * z);
  return out.set(r * Math.cos(a), z, r * Math.sin(a));
}

/** Any unit vector perpendicular to d. */
function perpendicular(d: Vector3, out = new Vector3()): Vector3 {
  if (Math.abs(d.y) < 0.9) out.crossVectors(d, UP);
  else out.set(1, 0, 0).cross(d);
  return out.normalize();
}

/** Rotate `d` away from itself by `angle` towards azimuth `phi` around it. */
function deviate(d: Vector3, angle: number, phi: number, out = new Vector3()): Vector3 {
  const a = perpendicular(d);
  const b = new Vector3().crossVectors(d, a);
  const s = Math.sin(angle), c = Math.cos(angle);
  out.copy(d).multiplyScalar(c).addScaledVector(a, s * Math.cos(phi)).addScaledVector(b, s * Math.sin(phi));
  return out.normalize();
}

export function generateTree(arch: Archetype, variant: number, detail: Detail): TreeModel {
  const rng = new Rng(arch.index * 7919 + variant * 104729 + 17);
  const H = arch.nominalH * (1 + (rng.next() - 0.5) * 0.06);
  const W = H * arch.widthRatio;
  const y0 = H * arch.crownBase;
  const crownH = H - y0;
  // lumpy envelope: a few angular harmonics per variant
  const ph1 = rng.next() * 6.28, ph2 = rng.next() * 6.28, ph3 = rng.next() * 6.28;
  const lean = new Vector3(rng.gauss() * 0.02 * H, 0, rng.gauss() * 0.02 * H);
  const axisAt = (y: number, out: Vector3) => out.set((lean.x * y) / H, y, (lean.z * y) / H);
  const R = (y: number, theta: number): number => {
    const t = (y - y0) / crownH;
    const base = (W / 2) * envelope(arch, t);
    const lump = 0.55 * Math.cos(2 * theta + ph1 + t * 2) + 0.3 * Math.cos(3 * theta + ph2 - t * 3) + 0.15 * Math.cos(5 * theta + ph3);
    return base * (1 + arch.irregular * lump);
  };
  const tmpA = new Vector3();
  const outside = (p: Vector3, slack = 0): boolean => {
    if (p.y > H + slack || p.y < y0 - 1.5 - slack) return true;
    axisAt(p.y, tmpA);
    const dx = p.x - tmpA.x, dz = p.z - tmpA.z;
    return Math.hypot(dx, dz) > R(p.y, Math.atan2(dz, dx)) + slack;
  };
  const toEnvelope = (p: Vector3, d: Vector3, max: number): number => {
    const q = new Vector3();
    const step = Math.max(0.15, H * 0.012);
    for (let s = step; s < max; s += step) {
      q.copy(p).addScaledVector(d, s);
      if (outside(q)) return s;
    }
    return max;
  };
  /** Normalised distance from the crown centre (0 centre, 1 envelope). */
  const crownCentre = new Vector3(lean.x * 0.6, y0 + crownH * 0.5, lean.z * 0.6);
  const depthIn = (p: Vector3): number => {
    const t = (p.y - y0) / crownH;
    if (t < 0) return 1;
    axisAt(p.y, tmpA);
    const dx = p.x - tmpA.x, dz = p.z - tmpA.z;
    const r = R(p.y, Math.atan2(dz, dx));
    return clamp(r > 0.05 ? Math.hypot(dx, dz) / r : 1, 0, 1.3);
  };
  const outward = (p: Vector3, out: Vector3): Vector3 => {
    // gradient of an ellipsoid around the crown centre
    const ax = Math.max(0.5, W / 2), ay = Math.max(0.5, crownH / 2);
    out.set((p.x - crownCentre.x) / (ax * ax), (p.y - crownCentre.y) / (ay * ay), (p.z - crownCentre.z) / (ax * ax));
    if (out.lengthSq() < 1e-8) out.set(0, 1, 0);
    return out.normalize();
  };

  const branches: Branch[] = [];

  /** Grow a branch as a polyline with gravitropism, wobble and envelope steering. */
  const grow = (start: Vector3, dir0: Vector3, length: number, r0: number, rTip: number, level: number, phase: number, opts: { grav: number; wobble: number; seg: number; target?: Vector3; attract?: number; droopTip?: number }): Branch => {
    const n = Math.max(2, Math.min(12, Math.ceil(length / opts.seg)));
    const step = length / n;
    const pts = [start.clone()];
    const rad = [r0];
    const d = dir0.clone().normalize();
    const p = start.clone();
    const tmp = new Vector3();
    for (let i = 1; i <= n; i++) {
      const f = i / n;
      d.addScaledVector(UP, opts.grav * step * (1 + (opts.droopTip ?? 0) * f * f * (opts.grav < 0 ? 2 : -2)));
      if (opts.droopTip) d.y -= opts.droopTip * step * f;
      d.addScaledVector(randomUnit(rng, tmp), opts.wobble);
      if (opts.target) {
        tmp.subVectors(opts.target, p);
        if (tmp.lengthSq() > 1e-6) d.addScaledVector(tmp.normalize(), opts.attract ?? 0.3);
      }
      d.normalize();
      p.addScaledVector(d, step);
      if (level > 0 && outside(p, 0.2)) {
        // steer back towards the crown axis
        axisAt(p.y, tmp);
        tmp.y = Math.min(p.y, y0 + crownH * 0.6);
        tmp.sub(p).normalize();
        d.addScaledVector(tmp, 0.45).normalize();
      }
      pts.push(p.clone());
      rad.push(r0 + (rTip - r0) * Math.pow(f, 0.85));
    }
    const b: Branch = { pts, rad, level, phase, length };
    branches.push(b);
    return b;
  };

  const pointAt = (b: Branch, u: number, outP: Vector3, outD: Vector3): number => {
    const f = clamp(u, 0, 1) * (b.pts.length - 1);
    const i = Math.min(b.pts.length - 2, Math.floor(f));
    const t = f - i;
    outP.lerpVectors(b.pts[i], b.pts[i + 1], t);
    outD.subVectors(b.pts[i + 1], b.pts[i]).normalize();
    return b.rad[i] + (b.rad[i + 1] - b.rad[i]) * t;
  };

  const trunkTopR = arch.trunkR * 0.55;
  const ds = detail.branchScale;
  const id = arch.id;

  /** Children along a parent branch. */
  const spawn = (parent: Branch, count: number, uMin: number, angle: number, angleVar: number, lenScale: number, lenMax: number, lenMin: number, level: number, opts: { grav: number; wobble: number; seg: number; outwardBias?: number; droopTip?: number; rTipK?: number }) => {
    const n = Math.max(0, Math.round(count));
    const p = new Vector3(), d = new Vector3(), dir = new Vector3(), ow = new Vector3();
    let phi = rng.next() * 6.28;
    for (let i = 0; i < n; i++) {
      const u = uMin + (1 - uMin) * ((i + rng.next() * 0.8) / n);
      const pr = pointAt(parent, u, p, d);
      phi += 2.39996; // golden angle
      deviate(d, angle + rng.gauss() * angleVar, phi, dir);
      if (opts.outwardBias) {
        outward(p, ow);
        dir.addScaledVector(ow, opts.outwardBias).normalize();
      }
      const env = toEnvelope(p, dir, lenMax * 1.6);
      const len = clamp(env * lenScale * rng.range(0.75, 1.05), lenMin, lenMax) * (1 - 0.35 * u * (level === 1 ? 0 : 1));
      if (len < lenMin * 0.9) continue;
      const r = Math.min(pr * 0.78, pr * 0.9 * Math.pow(len / Math.max(0.5, parent.length), 0.45));
      grow(p, dir, len, Math.max(0.006, r), Math.max(0.004, r * (opts.rTipK ?? 0.3)), level, parent.phase + rng.next() * 0.6, opts);
    }
  };

  // ─────────── skeleton ───────────
  const origin = new Vector3(0, 0, 0);
  if (arch.excurrent) {
    const top = new Vector3(lean.x, H * 0.985, lean.z);
    const trunk = grow(origin, new Vector3(0, 1, 0), H * 0.985, arch.trunkR, arch.trunkR * 0.08, 0, 0, {
      grav: 0, wobble: id === 'birch' ? 0.035 : 0.015, seg: H / 10, target: top, attract: 0.12,
    });
    // primary branches along the leader
    const n1 = { birch: 26, columnar: 34, conifer: 64, sapling: 16 }[id as 'birch'] ?? 20;
    const p = new Vector3(), d = new Vector3();
    let phi = rng.next() * 6.28;
    for (let i = 0; i < n1 * Math.max(0.6, ds); i++) {
      const f = (i + rng.next() * 0.7) / (n1 * Math.max(0.6, ds));
      const y = y0 + (H * 0.97 - y0) * Math.pow(f, id === 'conifer' ? 1.0 : 0.85);
      const u = y / (H * 0.985);
      const pr = pointAt(trunk, u, p, d);
      phi += id === 'conifer' ? 2.39996 + (i % 5 === 0 ? 0.5 : 0) : 2.39996;
      const t = (y - y0) / crownH;
      let elev: number;
      let grav: number;
      let droop = 0;
      if (id === 'conifer') {
        elev = (-18 + 30 * t + rng.gauss() * 6) * (Math.PI / 180);
        grav = -0.02;
        droop = 0.04;
      } else if (id === 'birch') {
        elev = (42 + rng.gauss() * 10) * (Math.PI / 180);
        grav = -0.09;
        droop = 0.08;
      } else if (id === 'columnar') {
        elev = (72 + rng.gauss() * 6) * (Math.PI / 180);
        grav = 0.03;
      } else {
        elev = (48 + rng.gauss() * 10) * (Math.PI / 180);
        grav = 0.02;
      }
      const dir = new Vector3(Math.cos(phi) * Math.cos(elev), Math.sin(elev), Math.sin(phi) * Math.cos(elev));
      const env = toEnvelope(p, dir, W * 1.2);
      const len = Math.max(0.3, env * rng.range(0.8, 1.02));
      const r = Math.min(pr * 0.7, arch.trunkR * (id === 'conifer' ? 0.18 : 0.32) * Math.pow(len / (W / 2), 0.7) + 0.006);
      const b = grow(p, dir, len, r, r * 0.25, 1, rng.next() * 6.28, { grav, wobble: 0.06, seg: Math.max(0.4, len / 5), droopTip: droop });
      // secondary
      const n2 = (id === 'conifer' ? 4 : id === 'sapling' ? 2 : 5) * ds * clamp(len / 2.5, 0.4, 2.2);
      spawn(b, n2, 0.2, id === 'columnar' ? 0.35 : 0.75, 0.2, 0.55, len * 0.6, 0.25, 2, {
        grav: id === 'birch' ? -0.12 : id === 'conifer' ? -0.03 : 0.02, wobble: 0.1, seg: 0.5, outwardBias: 0.2, droopTip: id === 'birch' ? 0.12 : 0,
      });
    }
  } else {
    // decurrent: trunk to the fork
    const forkFrac = ({ plane: 0.16, chestnut: 0.1, lime: 0.3, maple: 0.16, beech: 0.1, pine: 0.08 } as Record<string, number>)[id] ?? 0.15;
    const yFork = y0 + crownH * forkFrac;
    const trunk = grow(origin, new Vector3(0, 1, 0), yFork, arch.trunkR, trunkTopR, 0, 0, {
      grav: 0, wobble: 0.02, seg: Math.max(1, yFork / 5), target: new Vector3(lean.x * yFork / H, yFork + 3, lean.z * yFork / H), attract: 0.1,
    });
    const fork = trunk.pts[trunk.pts.length - 1].clone();
    const nLimbs = ({ plane: 4, chestnut: 5, lime: 4, maple: 4, beech: 5, pine: 4 } as Record<string, number>)[id] ?? 4;
    const elevRange = ({ plane: [52, 68], chestnut: [32, 55], lime: [50, 66], maple: [42, 62], beech: [44, 62], pine: [38, 55] } as Record<string, number[]>)[id] ?? [45, 60];
    const limbs: Branch[] = [];
    const phi0 = rng.next() * 6.28;
    for (let i = 0; i < nLimbs; i++) {
      const phi = phi0 + (i / nLimbs) * 6.28 + rng.gauss() * 0.25;
      const elev = rng.range(elevRange[0], elevRange[1]) * (Math.PI / 180);
      const hT = y0 + crownH * rng.range(0.55, 0.92);
      const rT = R(hT, phi) * rng.range(0.4, 0.68);
      const target = new Vector3(Math.cos(phi) * rT + lean.x * hT / H, hT, Math.sin(phi) * rT + lean.z * hT / H);
      const dir = new Vector3(Math.cos(phi) * Math.cos(elev), Math.sin(elev), Math.sin(phi) * Math.cos(elev));
      const len = fork.distanceTo(target) * 1.08;
      const r = trunkTopR * rng.range(0.55, 0.72);
      limbs.push(grow(fork, dir, len, r, r * 0.3, 1, rng.next() * 6.28, { grav: 0.01, wobble: 0.05, seg: Math.max(0.8, len / 7), target, attract: 0.22 }));
    }
    if (id === 'lime' || id === 'maple') {
      // central leader continues
      const len = (H - yFork) * 0.85;
      limbs.push(grow(fork, new Vector3(rng.gauss() * 0.1, 1, rng.gauss() * 0.1), len, trunkTopR * 0.7, trunkTopR * 0.15, 1, rng.next() * 6.28, { grav: 0.02, wobble: 0.04, seg: len / 7 }));
    }
    // low lateral limbs below the fork (inside the crown)
    const nLow = ({ chestnut: 3, beech: 3, lime: 4, maple: 2, plane: 1, pine: 0 } as Record<string, number>)[id] ?? 1;
    {
      const p = new Vector3(), d = new Vector3();
      for (let i = 0; i < nLow; i++) {
        const y = y0 + (yFork - y0) * rng.range(0.05, 0.9);
        if (y >= yFork) continue;
        const pr = pointAt(trunk, y / yFork, p, d);
        const phi = rng.next() * 6.28;
        const elev = rng.range(12, 34) * (Math.PI / 180);
        const dir = new Vector3(Math.cos(phi) * Math.cos(elev), Math.sin(elev), Math.sin(phi) * Math.cos(elev));
        const len = toEnvelope(p, dir, W) * rng.range(0.75, 0.95);
        const r = Math.min(pr * 0.55, trunkTopR * 0.5);
        limbs.push(grow(p, dir, len, r, r * 0.3, 1, rng.next() * 6.28, { grav: id === 'chestnut' ? 0.035 : 0.02, wobble: 0.06, seg: len / 5, droopTip: id === 'chestnut' ? -0.04 : 0 }));
      }
    }
    // secondary on limbs
    for (const L of limbs) {
      const n2 = clamp(L.length * 1.1, 4, 14) * ds;
      spawn(L, n2, 0.18, 0.75, 0.22, 0.85, Math.min(7, W * 0.45), 0.6, 2, { grav: id === 'chestnut' || id === 'beech' ? 0.0 : 0.02, wobble: 0.08, seg: 0.9, outwardBias: 0.35, droopTip: id === 'chestnut' ? 0.03 : 0 });
    }
  }
  // tertiary
  if (detail.tertiary && (!arch.excurrent || id === 'birch')) {
    const secs = branches.filter((b) => b.level === 2);
    for (const b of secs) {
      spawn(b, clamp(b.length * 0.9, 1, 4), 0.3, 0.85, 0.25, 0.65, 2.0, 0.35, 3, { grav: id === 'birch' ? -0.15 : 0.0, wobble: 0.12, seg: 0.6, outwardBias: 0.3, droopTip: id === 'birch' ? 0.2 : 0, rTipK: 0.4 });
    }
  }

  // ─────────── mesh ───────────
  const B = new Builder();
  const pN = new Vector3(), pP = new Vector3(), tA = new Vector3(), tB = new Vector3(), nrm = new Vector3();
  const swayOf = (p: Vector3): number => {
    axisAt(p.y, tA);
    const rr = Math.hypot(p.x - tA.x, p.z - tA.z) / Math.max(0.5, W / 2);
    return clamp(Math.pow(Math.max(0, p.y) / H, 1.6) * 0.65 + rr * 0.45, 0, 1.3);
  };
  const barkAo = (p: Vector3, isTrunk: boolean): number => {
    const ground = clamp(0.55 + p.y * 0.25, 0.55, 1);
    if (p.y < y0 && isTrunk) return ground * 0.92;
    const dpt = depthIn(p);
    return clamp(ground * (0.45 + 0.55 * Math.pow(clamp(dpt, 0, 1), 1.3)) * (0.85 + 0.15 * clamp((p.y - y0) / crownH, 0, 1)), 0.25, 1);
  };

  let tris = 0;
  for (const b of branches) {
    const isTrunk = b.level === 0;
    const radial = Math.max(3, isTrunk ? detail.trunkRadial : b.level === 1 ? Math.round(detail.trunkRadial * 0.6) : b.level === 2 ? (detail.trunkRadial > 8 ? 5 : 4) : 3);
    const n = b.pts.length;
    // parallel transport frames
    const frames: { t: Vector3; a: Vector3; c: Vector3 }[] = [];
    let a = new Vector3();
    for (let i = 0; i < n; i++) {
      const t = new Vector3();
      if (i === 0) t.subVectors(b.pts[1], b.pts[0]);
      else if (i === n - 1) t.subVectors(b.pts[n - 1], b.pts[n - 2]);
      else t.subVectors(b.pts[i + 1], b.pts[i - 1]);
      t.normalize();
      if (i === 0) perpendicular(t, a);
      else {
        a = a.clone().addScaledVector(t, -a.dot(t)).normalize();
      }
      frames.push({ t, a, c: new Vector3().crossVectors(t, a) });
    }
    const circ = Math.PI * 2 * b.rad[0];
    const uRep = Math.max(1, Math.round(circ / 0.9));
    let vAcc = 0;
    const base = B.count;
    for (let i = 0; i < n; i++) {
      if (i > 0) vAcc += b.pts[i].distanceTo(b.pts[i - 1]);
      let r = b.rad[i];
      if (isTrunk) {
        // root flare
        const y = b.pts[i].y;
        r *= 1 + 0.45 * Math.exp(-y / 0.5);
      }
      const f = frames[i];
      const sway = swayOf(b.pts[i]);
      const ao = barkAo(b.pts[i], isTrunk);
      for (let k = 0; k <= radial; k++) {
        const ang = (k / radial) * Math.PI * 2;
        nrm.copy(f.a).multiplyScalar(Math.cos(ang)).addScaledVector(f.c, Math.sin(ang));
        // fluted base / slightly irregular section
        const rr = r * (isTrunk ? 1 + 0.06 * Math.sin(ang * 5 + i) * Math.exp(-b.pts[i].y / 2) : 1);
        pP.copy(b.pts[i]).addScaledVector(nrm, rr);
        B.v(pP, nrm, (k / radial) * uRep, vAcc / 0.9, sway, b.phase, 0, 0, ao * (0.9 + 0.1 * Math.max(0, nrm.y)), 0);
      }
    }
    for (let i = 0; i + 1 < n; i++) {
      for (let k = 0; k < radial; k++) {
        const i0 = base + i * (radial + 1) + k;
        const i1 = i0 + radial + 1;
        B.idx.push(i0, i1, i0 + 1, i0 + 1, i1, i1 + 1);
        tris += 2;
      }
    }
  }

  // ─────────── leaf and twig cards ───────────
  const card = (p: Vector3, vAxis: Vector3, nIn: Vector3, size: number, kind: number, phase: number, rnd: number, aoBias = 0) => {
    const n = nIn.clone().addScaledVector(vAxis, -nIn.dot(vAxis)).normalize();
    const uAxis = new Vector3().crossVectors(vAxis, n).normalize();
    const p0 = p.clone().addScaledVector(vAxis, -0.06 * size);
    const corners = [
      p0.clone().addScaledVector(uAxis, -size / 2),
      p0.clone().addScaledVector(uAxis, size / 2),
      p0.clone().addScaledVector(uAxis, size / 2).addScaledVector(vAxis, size),
      p0.clone().addScaledVector(uAxis, -size / 2).addScaledVector(vAxis, size),
    ];
    const uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const base = B.count;
    for (let k = 0; k < 4; k++) {
      const c = corners[k];
      outward(c, pN);
      const s = Math.sign(n.dot(pN)) || 1;
      const sn = pN.clone().multiplyScalar(0.72).addScaledVector(n, 0.28 * s).normalize();
      const dpt = depthIn(c);
      const tH = clamp((c.y - y0) / crownH, 0, 1);
      const ao = clamp((0.32 + 0.68 * Math.pow(clamp(dpt, 0, 1), 1.6)) * (0.72 + 0.28 * tH) + aoBias, 0.18, 1);
      B.v(c, sn, uvs[k][0], uvs[k][1], swayOf(c), phase, kind === 1 ? (k < 2 ? 0.35 : 1) : 0.4, kind, ao, rnd);
    }
    B.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    tris += 2;
  };

  const leafLevelMin = arch.excurrent ? 1 : 2;
  const maxLevel = Math.max(...branches.map((b) => b.level));
  const p = new Vector3(), d = new Vector3(), ow = new Vector3(), va = new Vector3(), nn = new Vector3(), rv = new Vector3(), q = new Vector3();
  const size0 = arch.leafSize;
  const conifer = id === 'conifer';

  // candidate attachment points along the leaf-bearing branches
  const tpP: Vector3[] = [], tpD: Vector3[] = [], tpPhase: number[] = [], tpDepth: number[] = [];
  for (const b of branches) {
    if (b.level < leafLevelMin && !(b.level === 1 && !arch.excurrent && b.length < W * 0.4)) continue;
    const terminal = b.level === maxLevel || (b.level >= 2 && b.length < 2.5);
    const uStart = conifer ? 0.05 : terminal ? 0.1 : 0.4;
    const n = Math.max(2, Math.ceil((b.length * (1 - uStart)) / 0.25));
    for (let k = 0; k <= n; k++) {
      const u = uStart + ((1 - uStart) * k) / n;
      pointAt(b, u, p, d);
      if (p.y < y0 * 0.85 && !conifer) continue;
      tpP.push(p.clone());
      tpD.push(d.clone());
      tpPhase.push(b.phase);
      tpDepth.push(clamp(depthIn(p), 0, 1));
    }
  }
  // number of cards from the crown shell area (≈ ellipsoid) so that the shell is covered ~1.7 times
  const ea = W / 2, ec = crownH / 2;
  const shell = 4 * Math.PI * Math.pow((Math.pow(ea * ec, 1.6) * 2 + Math.pow(ea, 3.2)) / 3, 1 / 1.6);
  const nCards = Math.round(((shell * 1.7) / (size0 * size0 * 0.45)) * arch.leafDensity * detail.leafScale);
  const minD = size0 * 0.42;
  const hash = new Map<number, number[]>();
  const hk = (x: number, y: number, z: number) => (Math.floor(x / minD) + 512) * 1048576 + (Math.floor(y / minD) + 512) * 1024 + (Math.floor(z / minD) + 512);
  const centres: number[] = [];
  let placed = 0;
  for (let attempt = 0; attempt < nCards * 14 && placed < nCards && tpP.length; attempt++) {
    const k = rng.int(tpP.length);
    const dep = tpDepth[k];
    const w = conifer ? Math.pow(dep, 1.1) : Math.pow(dep, 2.2);
    if (rng.next() > w + 0.03) continue;
    outward(tpP[k], ow);
    q.copy(tpP[k]).addScaledVector(randomUnit(rng, rv), size0 * 0.32).addScaledVector(ow, size0 * 0.12);
    if (outside(q, 0.35)) continue;
    const kx = Math.floor(q.x / minD), ky = Math.floor(q.y / minD), kz = Math.floor(q.z / minD);
    let close = false;
    for (let dz = -1; dz <= 1 && !close; dz++) for (let dy = -1; dy <= 1 && !close; dy++) for (let dx = -1; dx <= 1 && !close; dx++) {
      const l = hash.get(hk((kx + dx) * minD, (ky + dy) * minD, (kz + dz) * minD));
      if (!l) continue;
      for (const c of l) {
        const ex = centres[c] - q.x, ey = centres[c + 1] - q.y, ez = centres[c + 2] - q.z;
        if (ex * ex + ey * ey + ez * ez < minD * minD) {
          close = true;
          break;
        }
      }
    }
    if (close) continue;
    const key = hk(q.x, q.y, q.z);
    let l = hash.get(key);
    if (!l) hash.set(key, (l = []));
    l.push(centres.length);
    centres.push(q.x, q.y, q.z);
    placed++;
    d.copy(tpD[k]);
    const size = size0 * rng.range(0.85, 1.15);
    if (conifer) {
      va.copy(d).addScaledVector(ow, 0.5).addScaledVector(randomUnit(rng, rv), 0.25).normalize();
      nn.copy(UP).addScaledVector(randomUnit(rng, rv), 0.45);
    } else if (id === 'birch') {
      va.copy(d).addScaledVector(ow, 0.3).addScaledVector(UP, -0.9).addScaledVector(randomUnit(rng, rv), 0.3).normalize();
      nn.copy(ow).addScaledVector(randomUnit(rng, rv), 0.6);
    } else if (id === 'chestnut') {
      // shoots turn up at the tips: the flower candles stand upright above the leaves
      va.copy(UP).multiplyScalar(1.1).addScaledVector(ow, 0.45).addScaledVector(randomUnit(rng, rv), 0.25).normalize();
      nn.copy(ow).addScaledVector(randomUnit(rng, rv), 0.5);
    } else {
      va.copy(d).multiplyScalar(0.4).addScaledVector(ow, 0.6).addScaledVector(randomUnit(rng, rv), 0.5).normalize();
      nn.copy(ow).addScaledVector(UP, 0.35).addScaledVector(randomUnit(rng, rv), 0.6);
    }
    if (Math.abs(va.dot(nn.normalize())) > 0.95) nn.copy(perpendicular(va));
    card(q, va, nn, size, 1, tpPhase[k], rng.next());
  }

  // twig cards at branch tips (fine twigs; they carry the winter silhouette)
  for (const b of branches) {
    if (b.level < leafLevelMin) continue;
    const terminal = b.level === maxLevel || (b.level >= 2 && b.length < 2.5);
    if (!terminal && !conifer) continue;
    const e = b.pts[b.pts.length - 1];
    d.subVectors(e, b.pts[b.pts.length - 2]).normalize();
    outward(e, ow);
    va.copy(d).addScaledVector(ow, 0.4).normalize();
    nn.copy(ow).addScaledVector(randomUnit(rng, rv), 0.7);
    if (Math.abs(va.dot(nn.normalize())) > 0.95) nn.copy(perpendicular(va));
    const sz = size0 * rng.range(0.9, 1.2) * (id === 'sapling' ? 0.8 : 1);
    p.copy(e).addScaledVector(d, -sz * 0.35);
    card(p, va, nn, sz, 2, b.phase, rng.next(), -0.05);
  }

  const geometry = B.geometry();
  geometry.name = `tree ${arch.id} v${variant}`;
  return { geometry, height: H, radius: W / 2, crownBase: y0, triangles: tris };
}

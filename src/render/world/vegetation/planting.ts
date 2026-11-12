/**
 * Park and street planting around the trees:
 *  - tree pits for street trees (granite edging + bark mulch) and timber tripod stakes with cross-bars for the young
 *    staked trees (ref15.jpg);
 *  - clipped evergreen hedges (privet / yew) along park and garden edges, with gaps at paths, never within 6 m of a
 *    track; shrubs in clusters along the remaining edges;
 *  - flower beds in the parks near the route (spring bulbs then summer bedding, bare soil in winter);
 *  - autumn leaf litter under the deciduous trees (colour of the tree's own autumn palette, raked away in winter).
 * Everything is instanced; instance lists are rebuilt with the far LOD cadence around the camera (radius per kind),
 * view-cone culled. All foliage uses the shared tree material (seasons, wind, snow, wetness, lamps).
 */
import {
  BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry, Group, Matrix4, Mesh, MeshStandardMaterial, Quaternion, Vector2, Vector3,
  type Material,
} from 'three';
import type { Vec2 } from '../../../core/contracts.ts';
import type { WorldBuildContext } from '../types.ts';
import { LAYER, applyLayer } from '../types.ts';
import { FLAG_PIT, FLAG_STAKED, FLAG_SYNTHETIC, type TreeSet } from './placement.ts';
import { createTreeMaterials, type VegShared } from './materials.ts';
import { InstanceSet } from './lod.ts';
import { CELL, PHENO } from './species.ts';
import { Rng, clamp, hash2 } from './rng.ts';

export interface Planting {
  group: Group;
  setDay(day: number): void;
  rebuild(cam: Vector3, inCone: (dx: number, dy: number, dz: number, d: number, r: number) => boolean): void;
  stats: Record<string, number>;
  dispose(): void;
}

/** A list of instanced items with a spatial grid. */
class Items {
  m: number[] = [];
  i: number[] = [];
  pos: number[] = [];
  matrix = new Float32Array(0);
  inst = new Float32Array(0);
  grid = new Map<number, number[]>();
  private tm = new Matrix4();
  private tq = new Quaternion();
  private tp = new Vector3();
  private ts = new Vector3();
  private up = new Vector3(0, 1, 0);
  get n(): number {
    return this.pos.length / 4;
  }
  add(x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number, inst: [number, number, number, number], radius: number): void {
    this.tq.setFromAxisAngle(this.up, yaw);
    this.tm.compose(this.tp.set(x, y, z), this.tq, this.ts.set(sx, sy, sz));
    this.m.push(...this.tm.elements);
    this.i.push(...inst);
    const k = this.n;
    this.pos.push(x, y, z, radius);
    const g = key(Math.floor(x / 48), Math.floor(z / 48));
    let l = this.grid.get(g);
    if (!l) this.grid.set(g, (l = []));
    l.push(k);
  }
  finalize(): void {
    this.matrix = new Float32Array(this.m);
    this.inst = new Float32Array(this.i);
    this.m = [];
    this.i = [];
  }
  collect(set: InstanceSet, cam: Vector3, radius: number, inCone: Planting['rebuild'] extends (a: Vector3, b: infer F) => void ? F : never): void {
    const g0x = Math.floor((cam.x - radius) / 48), g1x = Math.floor((cam.x + radius) / 48);
    const g0z = Math.floor((cam.z - radius) / 48), g1z = Math.floor((cam.z + radius) / 48);
    for (let gz = g0z; gz <= g1z; gz++) {
      for (let gx = g0x; gx <= g1x; gx++) {
        const l = this.grid.get(key(gx, gz));
        if (!l) continue;
        for (const k of l) {
          const dx = this.pos[k * 4] - cam.x, dy = this.pos[k * 4 + 1] - cam.y, dz = this.pos[k * 4 + 2] - cam.z;
          const d = Math.hypot(dx, dy, dz);
          if (d > radius) continue;
          if (!inCone(dx, dy, dz, d, this.pos[k * 4 + 3] + 2)) continue;
          set.pushRaw(this.matrix, this.inst, k);
        }
      }
    }
  }
}
const key = (gx: number, gz: number) => (gx + 4096) * 8192 + (gz + 4096);

// ───────────────────────── geometries ─────────────────────────

/** Append attributes so a plain geometry can use the tree material (kind 0 = bark-like, 1 = leaf card). */
function vegAttrs(g: BufferGeometry, kind: number, ao: (y: number) => number, sway: (y: number) => number): BufferGeometry {
  const n = g.getAttribute('position').count;
  const veg = new Float32Array(n * 4), veg2 = new Float32Array(n * 4);
  const p = g.getAttribute('position');
  for (let i = 0; i < n; i++) {
    const y = p.getY(i);
    veg.set([sway(y), (i * 0.37) % 6.28, kind === 1 ? 0.6 : 0, kind], i * 4);
    veg2.set([ao(y), ((i * 0.618) % 1), 0, 0], i * 4);
  }
  g.setAttribute('aVeg', new BufferAttribute(veg, 4));
  g.setAttribute('aVeg2', new BufferAttribute(veg2, 4));
  return g;
}

/** Merge non-indexed-compatible geometries (all indexed) into one. */
function merge(parts: BufferGeometry[]): BufferGeometry {
  const names = Object.keys(parts[0].attributes);
  const out = new BufferGeometry();
  let total = 0;
  for (const p of parts) total += p.getAttribute('position').count;
  for (const nm of names) {
    const size = parts[0].getAttribute(nm).itemSize;
    const arr = new Float32Array(total * size);
    let o = 0;
    for (const p of parts) {
      const a = p.getAttribute(nm);
      for (let i = 0; i < a.count; i++) for (let c = 0; c < size; c++) arr[(o + i) * size + c] = a.getComponent(i, c);
      o += a.count;
    }
    out.setAttribute(nm, new BufferAttribute(arr, size));
  }
  const idx: number[] = [];
  let base = 0;
  for (const p of parts) {
    const ix = p.getIndex();
    const cnt = p.getAttribute('position').count;
    if (ix) for (let i = 0; i < ix.count; i++) idx.push(ix.getX(i) + base);
    else for (let i = 0; i < cnt; i++) idx.push(i + base);
    base += cnt;
  }
  out.setIndex(idx);
  out.computeBoundingSphere();
  return out;
}

function colorize(g: BufferGeometry, c: Color, vary = 0.08, seed = 1): BufferGeometry {
  const n = g.getAttribute('position').count;
  const col = new Float32Array(n * 3);
  const r = new Rng(seed);
  const k = 1 + (r.next() - 0.5) * vary;
  for (let i = 0; i < n; i++) col.set([c.r * k, c.g * k, c.b * k], i * 3);
  g.setAttribute('color', new BufferAttribute(col, 3));
  return g;
}

function stakesGeometry(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const wood = new Color(0xb39a74), woodDark = new Color(0x8c7454), tie = new Color(0x2a2a28);
  const R = 0.42;
  const pts: Vector3[] = [];
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + 0.3;
    const x = Math.cos(a) * R, z = Math.sin(a) * R;
    pts.push(new Vector3(x, 0, z));
    const g = new CylinderGeometry(0.035, 0.04, 2.15, 6, 1);
    g.translate(x, 1.075 - 0.25, z);
    parts.push(colorize(g, k % 2 ? wood : woodDark, 0.15, k + 1));
  }
  for (const h of [0.45, 1.65]) {
    for (let k = 0; k < 3; k++) {
      const a = pts[k], b = pts[(k + 1) % 3];
      const len = a.distanceTo(b);
      const g = new BoxGeometry(len + 0.08, 0.07, 0.025);
      const m = new Matrix4().makeRotationY(-Math.atan2(b.z - a.z, b.x - a.x));
      g.applyMatrix4(m);
      g.translate((a.x + b.x) / 2 * 1.06, h, (a.z + b.z) / 2 * 1.06);
      parts.push(colorize(g, wood, 0.1, 10 + k));
    }
  }
  // rubber ties from each stake to the trunk
  for (let k = 0; k < 3; k++) {
    const a = pts[k];
    const g = new BoxGeometry(R, 0.03, 0.012);
    g.applyMatrix4(new Matrix4().makeRotationY(-Math.atan2(a.z, a.x)));
    g.translate(a.x / 2, 1.5, a.z / 2);
    parts.push(colorize(g, tie, 0, 20 + k));
  }
  for (const p of parts) p.deleteAttribute('uv');
  return merge(parts);
}

function pitGeometry(): BufferGeometry {
  const stone = new Color(0x9c9a94), mulch = new Color(0x3b2a1e);
  const parts: BufferGeometry[] = [];
  const S = 1.5, T = 0.1, H = 0.17;
  for (let k = 0; k < 4; k++) {
    const g = new BoxGeometry(S, H, T);
    g.translate(0, H / 2 - 0.04, S / 2 - T / 2);
    g.applyMatrix4(new Matrix4().makeRotationY((k * Math.PI) / 2));
    parts.push(colorize(g, stone, 0.1, k + 1));
  }
  const m = new BoxGeometry(S - 2 * T, 0.06, S - 2 * T);
  m.translate(0, 0.08, 0);
  parts.push(colorize(m, mulch, 0.1, 9));
  for (const p of parts) p.deleteAttribute('uv');
  return merge(parts);
}

/** Hedge segment: 2 m long (x ∈ [-1, 1]), 1 high, 1 wide; core box covered with the hedge texture + fuzzy cards. */
function hedgeGeometry(): BufferGeometry {
  const rng = new Rng(77);
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], veg: number[] = [], veg2: number[] = [], idx: number[] = [];
  const quad = (c: Vector3, u: Vector3, v: Vector3, n: Vector3, su: number, sv: number, ao0: number, ao1: number, rnd: number) => {
    const b = pos.length / 3;
    const cs = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
    for (let k = 0; k < 4; k++) {
      const p = c.clone().addScaledVector(u, cs[k][0] * su).addScaledVector(v, cs[k][1] * sv);
      pos.push(p.x, p.y, p.z);
      nor.push(n.x, n.y, n.z);
      uv.push(cs[k][0] + 0.5, cs[k][1] + 0.5);
      veg.push(clamp(p.y * 0.2, 0, 0.2), rnd * 6.28, 0.25, 1);
      veg2.push(k < 2 ? ao0 : ao1, rnd, 0, 0);
    }
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  };
  const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
  // core: tiles of ~1 m on each face
  for (let i = 0; i < 2; i++) {
    const x = -0.5 + i;
    quad(new Vector3(x, 0.5, 0.5), X, Y, Z, 1.02, 1, 0.45, 0.85, rng.next());
    quad(new Vector3(x, 0.5, -0.5), X.clone().negate(), Y, Z.clone().negate(), 1.02, 1, 0.45, 0.85, rng.next());
    quad(new Vector3(x, 1.0, 0), X, Z.clone().negate(), Y, 1.02, 1.0, 0.9, 0.9, rng.next());
  }
  quad(new Vector3(1, 0.5, 0), Z.clone().negate(), Y, X, 1, 1, 0.45, 0.85, rng.next());
  quad(new Vector3(-1, 0.5, 0), Z, Y, X.clone().negate(), 1, 1, 0.45, 0.85, rng.next());
  // fuzzy cards sticking out
  for (let k = 0; k < 22; k++) {
    const side = rng.int(3);
    const x = rng.range(-0.95, 0.95);
    const c = side === 2 ? new Vector3(x, 1.0 + rng.range(0, 0.06), rng.range(-0.4, 0.4)) : new Vector3(x, rng.range(0.25, 0.95), side === 0 ? 0.52 : -0.52);
    const n = side === 2 ? Y.clone() : side === 0 ? Z.clone() : Z.clone().negate();
    const tilt = new Vector3(rng.gauss(), rng.gauss(), rng.gauss()).multiplyScalar(0.5);
    const nn = n.clone().add(tilt).normalize();
    const u = new Vector3().crossVectors(nn, Y).lengthSq() > 0.01 ? new Vector3().crossVectors(nn, Y).normalize() : X.clone();
    const v = new Vector3().crossVectors(u, nn).normalize();
    quad(c.addScaledVector(n, 0.05), u, v, n, 0.55, 0.55, 0.8, 1, rng.next());
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setAttribute('aVeg', new BufferAttribute(new Float32Array(veg), 4));
  g.setAttribute('aVeg2', new BufferAttribute(new Float32Array(veg2), 4));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

/** Shrub: cluster of leaf cards in a squashed ellipsoid (unit radius, height ~1.2) + a few stems. */
function shrubGeometry(cards: number): BufferGeometry {
  const rng = new Rng(91);
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], veg: number[] = [], veg2: number[] = [], idx: number[] = [];
  const centre = new Vector3(0, 0.6, 0);
  for (let k = 0; k < cards; k++) {
    const dir = new Vector3(rng.gauss(), Math.abs(rng.gauss()) * 0.8 + 0.1, rng.gauss()).normalize();
    const r = Math.pow(rng.next(), 0.35);
    const c = new Vector3(dir.x * r, 0.6 + dir.y * r * 0.62 - 0.05, dir.z * r);
    const out = c.clone().sub(centre).normalize();
    const n = out.clone().add(new Vector3(rng.gauss(), rng.gauss(), rng.gauss()).multiplyScalar(0.6)).normalize();
    const u = new Vector3().crossVectors(n, new Vector3(0, 1, 0));
    if (u.lengthSq() < 0.01) u.set(1, 0, 0);
    u.normalize();
    const v = new Vector3().crossVectors(u, n).normalize();
    const s = rng.range(0.5, 0.75);
    const b = pos.length / 3;
    const cs = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
    const ao = clamp(0.35 + 0.65 * Math.pow(r, 1.5), 0.3, 1) * (0.75 + 0.25 * clamp(c.y, 0, 1));
    const rnd = rng.next();
    for (let q = 0; q < 4; q++) {
      const p = c.clone().addScaledVector(u, cs[q][0] * s).addScaledVector(v, cs[q][1] * s);
      p.y = Math.max(0.02, p.y);
      const sn = out.clone().multiplyScalar(0.75).addScaledVector(n, 0.25).normalize();
      pos.push(p.x, p.y, p.z);
      nor.push(sn.x, sn.y, sn.z);
      uv.push(cs[q][0] + 0.5, cs[q][1] + 0.5);
      veg.push(clamp(p.y * 0.4, 0, 0.5), rnd * 6.28, q < 2 ? 0.3 : 1, 1);
      veg2.push(ao, rnd, 0, 0);
    }
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setAttribute('aVeg', new BufferAttribute(new Float32Array(veg), 4));
  g.setAttribute('aVeg2', new BufferAttribute(new Float32Array(veg2), 4));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

/** Flat quad (litter) or two crossed upright quads (flower clump). */
function quadGeometry(kind: 'flat' | 'cross'): BufferGeometry {
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
  const add = (pts: number[][], n: number[]) => {
    const b = pos.length / 3;
    for (let k = 0; k < 4; k++) {
      pos.push(...pts[k]);
      nor.push(...n);
      uv.push([0, 1, 1, 0][k], [0, 0, 1, 1][k]);
    }
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  };
  if (kind === 'flat') add([[-0.5, 0, -0.5], [0.5, 0, -0.5], [0.5, 0, 0.5], [-0.5, 0, 0.5]], [0, 1, 0]);
  else {
    add([[-0.5, 0, 0], [0.5, 0, 0], [0.5, 1, 0], [-0.5, 1, 0]], [0, 0.6, 0.8]);
    add([[0, 0, -0.5], [0, 0, 0.5], [0, 1, 0.5], [0, 1, -0.5]], [0.8, 0.6, 0]);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setIndex(idx);
  return vegAttrs(g, 1, (y) => (kind === 'flat' ? 0.8 : 0.55 + 0.45 * y), (y) => (kind === 'flat' ? 0 : y * 0.15));
}

// ───────────────────────── geometry helpers on polygons ─────────────────────────

function signedArea(p: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length];
    a += p[i][0] * q[1] - q[0] * p[i][1];
  }
  return a / 2;
}
function inPoly(p: Vec2[], x: number, z: number): boolean {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const a = p[i], b = p[j];
    if ((a[1] > z) !== (b[1] > z) && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

// ───────────────────────── the planting ─────────────────────────

export function createPlanting(build: WorldBuildContext, trees: TreeSet, shared: VegShared, o: { quest: boolean; lowTier: boolean; a2c: boolean; shadows: boolean }): Planting {
  const { world, ground } = build;
  const group = new Group();
  group.name = 'planting';
  const disposables: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(x: T): T => (disposables.push(x), x);
  const stats: Record<string, number> = {};
  const bedShapes: [number, number, number, number, number][] = [];
  let bedSoil: Mesh | null = null;

  // road segment grid (for gaps at paths and to keep beds off carriageways)
  const RG = 16;
  const roadGrid = new Map<number, number[]>();
  const segs: number[] = [];
  for (const r of world.roads) {
    if (r.tunnel || r.bridge) continue;
    const hw = r.width / 2;
    for (let i = 0; i + 1 < r.points.length; i++) {
      const a = r.points[i], b = r.points[i + 1];
      const s = segs.length / 5;
      segs.push(a[0], a[2], b[0], b[2], hw);
      const x0 = Math.floor((Math.min(a[0], b[0]) - hw) / RG), x1 = Math.floor((Math.max(a[0], b[0]) + hw) / RG);
      const z0 = Math.floor((Math.min(a[2], b[2]) - hw) / RG), z1 = Math.floor((Math.max(a[2], b[2]) + hw) / RG);
      for (let gz = z0; gz <= z1; gz++) for (let gx = x0; gx <= x1; gx++) {
        const k = key(gx, gz);
        let l = roadGrid.get(k);
        if (!l) roadGrid.set(k, (l = []));
        l.push(s);
      }
    }
  }
  /** Distance to the nearest road edge (negative inside a carriageway / path). */
  const roadClearance = (x: number, z: number): number => {
    let best = Infinity;
    for (const s of roadGrid.get(key(Math.floor(x / RG), Math.floor(z / RG))) ?? []) {
      const ax = segs[s * 5], az = segs[s * 5 + 1], bx = segs[s * 5 + 2], bz = segs[s * 5 + 3], hw = segs[s * 5 + 4];
      const dx = bx - ax, dz = bz - az;
      const l2 = dx * dx + dz * dz;
      const t = l2 > 0 ? clamp(((x - ax) * dx + (z - az) * dz) / l2, 0, 1) : 0;
      const d = Math.hypot(ax + dx * t - x, az + dz * t - z) - hw;
      if (d < best) best = d;
    }
    return best;
  };
  // tree trunk grid
  const treeGrid = new Map<number, number[]>();
  for (let i = 0; i < trees.n; i++) {
    const k = key(Math.floor(trees.x[i] / 8), Math.floor(trees.z[i] / 8));
    let l = treeGrid.get(k);
    if (!l) treeGrid.set(k, (l = []));
    l.push(i);
  }
  const nearTree = (x: number, z: number, r: number): boolean => {
    const gx = Math.floor(x / 8), gz = Math.floor(z / 8);
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      for (const i of treeGrid.get(key(gx + dx, gz + dz)) ?? []) if (Math.hypot(trees.x[i] - x, trees.z[i] - z) < r) return true;
    }
    return false;
  };
  const trackPts: number[] = [];
  for (const tr of build.tracks.values()) for (let s = 0; s <= tr.length; s += 25) {
    const p = tr.sample(s).pos;
    trackPts.push(p[0], p[2]);
  }
  const trackNear = (x: number, z: number, r: number): boolean => {
    for (let i = 0; i < trackPts.length; i += 2) if (Math.hypot(trackPts[i] - x, trackPts[i + 1] - z) < r) return true;
    return false;
  };

  // ───── items ─────
  const pits = new Items(), stakes = new Items(), hedges = new Items(), shrubs = new Items(), flowers = new Items(), litter = new Items();
  const inst = (pheno: number, rand: number, cell: number, lamp = 0): [number, number, number, number] => [pheno, rand, lamp, cell];

  for (let i = 0; i < trees.n; i++) {
    const f = trees.flags[i];
    if (f & FLAG_SYNTHETIC) continue;
    const x = trees.x[i], z = trees.z[i], y = trees.y[i];
    if (f & FLAG_PIT) pits.add(x, y, z, trees.rot[i], 1, 1, 1, inst(0, 0, 0), 1.2);
    if (f & FLAG_STAKED) stakes.add(x, y, z, trees.rot[i] * 3, 1, 1, 1, inst(0, 0, 0), 1.5);
    // autumn litter under deciduous trees
    const ph = trees.pheno[i];
    if (!o.quest && ph !== PHENO.conifer.index && ph !== PHENO.pine.index) {
      const rng = new Rng(i * 13 + 5);
      const n = Math.round(clamp(trees.w[i] * 0.9, 3, 12));
      for (let k = 0; k < n; k++) {
        const a = rng.next() * Math.PI * 2, r = Math.abs(rng.gauss()) * trees.w[i] * 0.45;
        const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
        if (ground.corridorDistance(px, pz) < 2.0) continue;
        const s = rng.range(0.9, 1.6);
        litter.add(px, ground.heightAt(px, pz) + 0.02, pz, rng.next() * 6.28, s, 1, s, inst(ph, rng.next(), CELL.litter), s);
      }
    }
  }

  // hedges, shrubs, beds in parks and gardens near the route
  let nBeds = 0;
  for (const a of world.areas) {
    if (a.kind !== 'park' && a.kind !== 'garden') continue;
    const poly = a.polygon;
    if (poly.length < 3) continue;
    let cx = 0, cz = 0;
    for (const p of poly) {
      cx += p[0] / poly.length;
      cz += p[1] / poly.length;
    }
    const area = Math.abs(signedArea(poly));
    if (area < 300 || !trackNear(cx, cz, Math.sqrt(area) + 450)) continue;
    const ccw = signedArea(poly) > 0;
    const rng = new Rng(Math.floor(cx * 7 + cz * 13));
    for (let e = 0; e < poly.length; e++) {
      const p = poly[e], q = poly[(e + 1) % poly.length];
      const dx = q[0] - p[0], dz = q[1] - p[1];
      const len = Math.hypot(dx, dz);
      if (len < 4) continue;
      const tx = dx / len, tz = dz / len;
      // inward normal: for a CCW ring seen from +Y with +Z south... test numerically
      let nx = -tz, nz = tx;
      const mx = (p[0] + q[0]) / 2, mz = (p[1] + q[1]) / 2;
      if (!inPoly(poly, mx + nx * 0.5, mz + nz * 0.5)) {
        nx = -nx;
        nz = -nz;
      }
      void ccw;
      const style = hash2(mx, mz, 4);
      if (style < 0.5) {
        // hedge
        const h = 1.1 + hash2(mx, mz, 5) * 0.7, w = 0.85 + hash2(mx, mz, 6) * 0.35;
        const evergreen = hash2(mx, mz, 7) < 0.6 ? PHENO.privet.index : PHENO.conifer.index;
        const inset = 0.9;
        for (let s = 1; s + 1 <= len; s += 1.9) {
          const x = p[0] + tx * s + nx * inset, z = p[1] + tz * s + nz * inset;
          if (ground.corridorDistance(x, z) < 6.5) continue;
          if (roadClearance(x, z) < 0.6) continue;
          if (nearTree(x, z, 0.7)) continue;
          hedges.add(x, ground.heightAt(x, z) - 0.03, z, -Math.atan2(tz, tx), 1, h, w, inst(evergreen, rng.next(), CELL.hedge), 1.5);
        }
      } else if (style < 0.8 && !o.quest) {
        // shrub clusters
        for (let s = rng.range(2, 8); s < len; s += rng.range(9, 18)) {
          const n = 1 + rng.int(3);
          for (let k = 0; k < n; k++) {
            const inset = rng.range(1.8, 4.5);
            const x = p[0] + tx * (s + rng.gauss() * 1.5) + nx * inset, z = p[1] + tz * (s + rng.gauss() * 1.5) + nz * inset;
            if (ground.corridorDistance(x, z) < 7) continue;
            if (roadClearance(x, z) < 1.2) continue;
            if (nearTree(x, z, 1.5)) continue;
            const sz = rng.range(1.0, 2.2);
            const ph = [PHENO.privet.index, PHENO.hornbeam.index, PHENO.cherry.index, PHENO.conifer.index, PHENO.privet.index][rng.int(5)];
            const cell = ph === PHENO.privet.index ? CELL.hedge : ph === PHENO.conifer.index ? CELL.hedge : PHENO[ph === PHENO.cherry.index ? 'cherry' : 'hornbeam'].leafCell;
            shrubs.add(x, ground.heightAt(x, z) - 0.05, z, rng.next() * 6.28, sz * rng.range(0.9, 1.3), sz * rng.range(0.7, 1.0), sz * rng.range(0.9, 1.3), inst(ph, rng.next(), cell), sz * 1.3);
          }
        }
      }
    }
    // flower beds (parks only, a few per park near the track)
    if (a.kind === 'park' && !o.quest && area > 1500 && trackNear(cx, cz, 300)) {
      const want = Math.min(3, Math.floor(area / 6000) + 1);
      let made = 0;
      for (let tries = 0; tries < 60 && made < want; tries++) {
        const x = cx + rng.gauss() * Math.sqrt(area) * 0.3, z = cz + rng.gauss() * Math.sqrt(area) * 0.3;
        const rx = rng.range(2.2, 4.2), rz = rng.range(1.3, 2.2);
        if (![[1, 0], [-1, 0], [0, 1], [0, -1]].every(([u, v]) => inPoly(poly, x + u * (rx + 3), z + v * (rx + 3)))) continue;
        if (ground.corridorDistance(x, z) < 12 || roadClearance(x, z) < rx + 1.5 || nearTree(x, z, rx + 4)) continue;
        const yaw = rng.next() * Math.PI;
        const ph = [PHENO.bedRed.index, PHENO.bedYellow.index, PHENO.bedPink.index][rng.int(3)];
        for (let gz = -rz; gz <= rz; gz += 0.38) {
          for (let gx = -rx; gx <= rx; gx += 0.38) {
            if ((gx / rx) ** 2 + (gz / rz) ** 2 > 0.85) continue;
            const c = Math.cos(yaw), s = Math.sin(yaw);
            const px = x + gx * c - gz * s + rng.gauss() * 0.06, pz = z + gx * s + gz * c + rng.gauss() * 0.06;
            flowers.add(px, ground.heightAt(px, pz) + 0.04, pz, rng.next() * 6.28, rng.range(0.5, 0.65), rng.range(0.32, 0.42), rng.range(0.5, 0.65), inst(ph, rng.next(), CELL.flowers), 0.5);
          }
        }
        bedShapes.push([x, z, rx, rz, yaw]);
        made++;
        nBeds++;
      }
    }
  }
  for (const it of [pits, stakes, hedges, shrubs, flowers, litter]) it.finalize();
  Object.assign(stats, { pits: pits.n, stakes: stakes.n, hedgeSegments: hedges.n, shrubs: shrubs.n, flowerClumps: flowers.n, beds: nBeds, litterPatches: litter.n });

  // ───── meshes ─────
  const lodIn = new Vector2(-2, -1);
  const R = o.quest ? { pits: 45, stakes: 45, hedges: 80, shrubs: 0, flowers: 0, litter: 0 } : { pits: 110, stakes: 110, hedges: 220, shrubs: 160, flowers: 110, litter: 70 };
  const plainMat = own(new MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 }));
  build.sky.applyWetness(plainMat, { porosity: 0.6, puddles: false });
  const foliage = createTreeMaterials(shared, { lodIn, lodOut: new Vector2(R.hedges - 20, R.hedges), alphaToCoverage: o.a2c, name: 'vegetation planting', key: 'planting' });
  own(foliage.material);
  own(foliage.depth);
  const litterMat = createTreeMaterials(shared, { lodIn, lodOut: new Vector2(R.litter - 15, R.litter), alphaToCoverage: o.a2c, name: 'vegetation litter', key: 'litter', defines: ['VEG_LITTER'] });
  applyLayer(litterMat.material, LAYER.decal);
  own(litterMat.material);
  own(litterMat.depth);

  const mk = (geo: BufferGeometry, mat: Material, it: Items, name: string, cast: boolean, depth?: Material) => {
    own(geo);
    const s = new InstanceSet(geo, mat, Math.max(1, it.n), name);
    s.mesh.castShadow = cast && o.shadows;
    s.mesh.receiveShadow = o.shadows;
    if (depth) s.mesh.customDepthMaterial = depth;
    group.add(s.mesh);
    return s;
  };
  const sets = {
    pits: mk(pitGeometry(), plainMat, pits, 'tree pits', false),
    stakes: mk(stakesGeometry(), plainMat, stakes, 'tree stakes', true),
    hedges: mk(hedgeGeometry(), foliage.material, hedges, 'hedges', true, foliage.depth),
    shrubs: mk(shrubGeometry(o.lowTier ? 40 : 70), foliage.material, shrubs, 'shrubs', true, foliage.depth),
    flowers: mk(quadGeometry('cross'), foliage.material, flowers, 'flower beds', false, foliage.depth),
    litter: mk(quadGeometry('flat'), litterMat.material, litter, 'leaf litter', false),
  };

  // bed soil: merged ellipses (decal over the lawn)
  const bedShapesArr = bedShapes;
  if (bedShapesArr.length) {
    const pos: number[] = [], nor: number[] = [], col: number[] = [], idx: number[] = [];
    const soil = new Color(0x2e2219);
    for (const [x, z, rx, rz, yaw] of bedShapesArr) {
      const b = pos.length / 3;
      const c = Math.cos(yaw), s = Math.sin(yaw);
      pos.push(x, ground.heightAt(x, z) + 0.05, z);
      nor.push(0, 1, 0);
      col.push(soil.r, soil.g, soil.b);
      const N = 28;
      for (let k = 0; k <= N; k++) {
        const a = (k / N) * Math.PI * 2;
        const ex = Math.cos(a) * rx, ez = Math.sin(a) * rz;
        const px = x + ex * c - ez * s, pz = z + ex * s + ez * c;
        pos.push(px, ground.heightAt(px, pz) + 0.03, pz);
        nor.push(0, 1, 0);
        col.push(soil.r * 1.1, soil.g * 1.1, soil.b * 1.1);
        if (k > 0) idx.push(b, b + k + 1, b + k);
      }
    }
    const g = own(new BufferGeometry());
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
    g.setIndex(idx);
    g.computeBoundingSphere();
    const m = own(applyLayer(new MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }), LAYER.decal));
    build.sky.applyWetness(m, { porosity: 0.8, puddles: false });
    const mesh = new Mesh(g, m);
    mesh.name = 'flower bed soil';
    mesh.receiveShadow = o.shadows;
    bedSoil = mesh;
    group.add(mesh);
  }

  let litterOn = false;
  let flowersOn = true;
  return {
    group,
    stats,
    setDay(day: number) {
      litterOn = (shared.uniforms.uLitterDay.value as number) > 0.01 && day > 230 || day < 45;
      flowersOn = day > 85 && day < 300;
      if (bedSoil) bedSoil.visible = true;
    },
    rebuild(cam: Vector3, inCone) {
      sets.pits.begin();
      pits.collect(sets.pits, cam, R.pits, inCone);
      sets.pits.end();
      sets.stakes.begin();
      stakes.collect(sets.stakes, cam, R.stakes, inCone);
      sets.stakes.end();
      sets.hedges.begin();
      hedges.collect(sets.hedges, cam, R.hedges, inCone);
      sets.hedges.end();
      sets.shrubs.begin();
      if (R.shrubs) shrubs.collect(sets.shrubs, cam, R.shrubs, inCone);
      sets.shrubs.end();
      sets.flowers.begin();
      if (flowersOn && R.flowers) flowers.collect(sets.flowers, cam, R.flowers, inCone);
      sets.flowers.end();
      sets.litter.begin();
      if (litterOn && R.litter) litter.collect(sets.litter, cam, R.litter, inCone);
      sets.litter.end();
      stats.visiblePits = sets.pits.count;
      stats.visibleHedges = sets.hedges.count;
      stats.visibleLitter = sets.litter.count;
    },
    dispose() {
      for (const d of disposables) d.dispose();
      for (const s of Object.values(sets)) s.mesh.dispose();
    },
  };
}

/**
 * Small indexed geometry builder used by the procedural vehicle and figure generators (build time only).
 * Each vertex carries position, normal and a fixed set of named extra attributes whose "current" values are set with
 * `set(name, ...values)` before emitting vertices (like an immediate-mode GL state).
 */
import { BufferAttribute, BufferGeometry, Matrix3, Matrix4, Vector3 } from 'three';

export type Attrs = Record<string, number>;

export class GeoBuf {
  readonly pos: number[] = [];
  readonly nrm: number[] = [];
  readonly idx: number[] = [];
  readonly extra: Map<string, { size: number; data: number[]; cur: number[] }> = new Map();
  /** optional transform applied to emitted vertices (and normals) */
  private M: Matrix4 | null = null;
  private N = new Matrix3();
  private readonly tp = new Vector3();
  private readonly tn = new Vector3();

  constructor(attrs: Attrs) {
    for (const [k, size] of Object.entries(attrs)) this.extra.set(k, { size, data: [], cur: new Array(size).fill(0) });
  }

  get count(): number {
    return this.pos.length / 3;
  }

  set(name: string, ...v: number[]): this {
    const e = this.extra.get(name);
    if (!e) throw new Error(`GeoBuf: no attribute ${name}`);
    for (let i = 0; i < e.size; i++) e.cur[i] = v[i] ?? 0;
    return this;
  }

  transform(m: Matrix4 | null): this {
    this.M = m;
    if (m) this.N.getNormalMatrix(m);
    return this;
  }

  vert(x: number, y: number, z: number, nx = 0, ny = 1, nz = 0): number {
    const p = this.tp.set(x, y, z);
    const n = this.tn.set(nx, ny, nz);
    if (this.M) {
      p.applyMatrix4(this.M);
      n.applyMatrix3(this.N).normalize();
    }
    this.pos.push(p.x, p.y, p.z);
    this.nrm.push(n.x, n.y, n.z);
    for (const e of this.extra.values()) for (let i = 0; i < e.size; i++) e.data.push(e.cur[i]);
    return this.count - 1;
  }

  /** Copy vertex i's (already transformed) position with a new normal (transformed if a transform is set). */
  private dup(i: number, nx: number, ny: number, nz: number): number {
    const n = this.tn.set(nx, ny, nz);
    if (this.M) n.applyMatrix3(this.N).normalize();
    this.pos.push(this.pos[i * 3], this.pos[i * 3 + 1], this.pos[i * 3 + 2]);
    this.nrm.push(n.x, n.y, n.z);
    for (const e of this.extra.values()) for (let k = 0; k < e.size; k++) e.data.push(e.cur[k]);
    return this.count - 1;
  }

  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c);
  }

  /** Quad a-b-c-d (counter-clockwise seen from the front), flat normal computed. */
  quad(p0: V3, p1: V3, p2: V3, p3: V3): void {
    const n = faceNormal(p0, p1, p2);
    const a = this.vert(p0[0], p0[1], p0[2], n[0], n[1], n[2]);
    const b = this.vert(p1[0], p1[1], p1[2], n[0], n[1], n[2]);
    const c = this.vert(p2[0], p2[1], p2[2], n[0], n[1], n[2]);
    const d = this.vert(p3[0], p3[1], p3[2], n[0], n[1], n[2]);
    this.tri(a, b, c);
    this.tri(a, c, d);
  }

  /** Axis-aligned box centred at (cx, cy, cz), sizes sx, sy, sz (flat shaded). `skip` omits faces: 'px','nx','py','ny','pz','nz'. */
  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, skip: string = ''): void {
    const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2, z0 = cz - sz / 2, z1 = cz + sz / 2;
    if (!skip.includes('px')) this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]);
    if (!skip.includes('nx')) this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
    if (!skip.includes('py')) this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]);
    if (!skip.includes('ny')) this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
    if (!skip.includes('pz')) this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
    if (!skip.includes('nz')) this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]);
  }

  /**
   * Tube along a polyline of rings: each ring = centre (x,y,z), radii (rx, rz) in the plane perpendicular to the
   * local direction (approximated: rings are horizontal ellipses when the path is mostly vertical, else built in
   * the plane perpendicular to the segment). `seg` sides. Caps when requested. Smooth normals.
   */
  tube(rings: { c: V3; rx: number; rz: number }[], seg: number, capStart = true, capEnd = true, phase = 0): void {
    const n = rings.length;
    const base: number[] = [];
    const up = new Vector3();
    const ax = new Vector3();
    const bx = new Vector3();
    const dir = new Vector3();
    for (let r = 0; r < n; r++) {
      const a = rings[Math.max(0, r - 1)].c, b = rings[Math.min(n - 1, r + 1)].c;
      dir.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
      // frame: prefer X as the first axis
      up.set(1, 0, 0);
      if (Math.abs(dir.dot(up)) > 0.9) up.set(0, 0, 1);
      ax.copy(up).addScaledVector(dir, -dir.dot(up)).normalize();
      // bx = ax × dir: ring order ax → bx makes the side faces wind outward whatever the direction
      bx.crossVectors(ax, dir).normalize();
      base.push(this.count);
      const { c, rx, rz } = rings[r];
      for (let k = 0; k <= seg; k++) {
        const t = (k / seg) * Math.PI * 2 + phase;
        const cx = Math.cos(t), sz = Math.sin(t);
        const px = c[0] + ax.x * cx * rx + bx.x * sz * rz;
        const py = c[1] + ax.y * cx * rx + bx.y * sz * rz;
        const pz = c[2] + ax.z * cx * rx + bx.z * sz * rz;
        // ellipse normal
        let nx = ax.x * cx / Math.max(rx, 1e-4) + bx.x * sz / Math.max(rz, 1e-4);
        let ny = ax.y * cx / Math.max(rx, 1e-4) + bx.y * sz / Math.max(rz, 1e-4);
        let nz = ax.z * cx / Math.max(rx, 1e-4) + bx.z * sz / Math.max(rz, 1e-4);
        const l = Math.hypot(nx, ny, nz) || 1;
        nx /= l; ny /= l; nz /= l;
        this.vert(px, py, pz, nx, ny, nz);
      }
    }
    for (let r = 0; r < n - 1; r++)
      for (let k = 0; k < seg; k++) {
        const a = base[r] + k, b = base[r] + k + 1, c = base[r + 1] + k + 1, d = base[r + 1] + k;
        this.tri(a, c, b);
        this.tri(a, d, c);
      }
    const cap = (r: number, sign: number) => {
      const ring = rings[r];
      const a = rings[Math.max(0, r - 1)].c, b = rings[Math.min(n - 1, r + 1)].c;
      dir.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize().multiplyScalar(sign);
      const c0 = this.vert(ring.c[0], ring.c[1], ring.c[2], dir.x, dir.y, dir.z);
      const first = this.count;
      for (let k = 0; k <= seg; k++) {
        const i = base[r] + k;
        this.dup(i, dir.x, dir.y, dir.z);
      }
      for (let k = 0; k < seg; k++) {
        if (sign > 0) this.tri(c0, first + k + 1, first + k);
        else this.tri(c0, first + k, first + k + 1);
      }
    };
    if (capStart) cap(0, -1);
    if (capEnd) cap(n - 1, 1);
  }

  /** Ellipsoid (or part of it: latitude range in [0, π], 0 = top). */
  ellipsoid(c: V3, r: V3, segU: number, segV: number, lat0 = 0, lat1 = Math.PI): void {
    const base = this.count;
    for (let j = 0; j <= segV; j++) {
      const th = lat0 + ((lat1 - lat0) * j) / segV;
      const st = Math.sin(th), ct = Math.cos(th);
      for (let i = 0; i <= segU; i++) {
        const ph = (i / segU) * Math.PI * 2;
        const ux = st * Math.sin(ph), uy = ct, uz = st * Math.cos(ph);
        let nx = ux / r[0], ny = uy / r[1], nz = uz / r[2];
        const l = Math.hypot(nx, ny, nz) || 1;
        nx /= l; ny /= l; nz /= l;
        this.vert(c[0] + ux * r[0], c[1] + uy * r[1], c[2] + uz * r[2], nx, ny, nz);
      }
    }
    for (let j = 0; j < segV; j++)
      for (let i = 0; i < segU; i++) {
        const a = base + j * (segU + 1) + i, b = a + 1, d = a + segU + 1, e = d + 1;
        this.tri(a, d, b);
        this.tri(b, d, e);
      }
  }

  /** Cylinder along the X axis (wheels): centre, radius, half width, segments; caps on both sides. */
  cylX(cx: number, cy: number, cz: number, r: number, hw: number, seg: number, caps = true): void {
    const base = this.count;
    for (let k = 0; k <= seg; k++) {
      const t = (k / seg) * Math.PI * 2;
      const y = Math.cos(t), z = Math.sin(t);
      this.vert(cx - hw, cy + y * r, cz + z * r, 0, y, z);
      this.vert(cx + hw, cy + y * r, cz + z * r, 0, y, z);
    }
    for (let k = 0; k < seg; k++) {
      const a = base + k * 2;
      this.tri(a, a + 2, a + 1);
      this.tri(a + 1, a + 2, a + 3);
    }
    if (!caps) return;
    for (const s of [-1, 1]) {
      const c = this.vert(cx + s * hw, cy, cz, s, 0, 0);
      const f = this.count;
      for (let k = 0; k <= seg; k++) {
        const t = (k / seg) * Math.PI * 2;
        this.vert(cx + s * hw, cy + Math.cos(t) * r, cz + Math.sin(t) * r, s, 0, 0);
      }
      for (let k = 0; k < seg; k++) {
        if (s > 0) this.tri(c, f + k, f + k + 1);
        else this.tri(c, f + k + 1, f + k);
      }
    }
  }

  /** Append another buffer (same attribute set). */
  merge(o: GeoBuf): void {
    const off = this.count;
    this.pos.push(...o.pos);
    this.nrm.push(...o.nrm);
    for (const [k, e] of this.extra) {
      const oe = o.extra.get(k);
      if (!oe) throw new Error('GeoBuf.merge: attribute mismatch');
      for (const v of oe.data) e.data.push(v);
    }
    for (const i of o.idx) this.idx.push(i + off);
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nrm), 3));
    for (const [k, e] of this.extra) g.setAttribute(k, new BufferAttribute(new Float32Array(e.data), e.size));
    g.setIndex(new BufferAttribute(this.count > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx), 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

export type V3 = [number, number, number];

export function faceNormal(a: V3, b: V3, c: V3): V3 {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz) || 1;
  nx /= l; ny /= l; nz /= l;
  return [nx, ny, nz];
}

/** Deterministic hash → [0, 1). */
export function hash01(a: number, b = 0): number {
  let h = (Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

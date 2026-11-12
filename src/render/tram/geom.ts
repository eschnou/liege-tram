/**
 * Build-time geometry accumulation. Every part of the tram is appended into a `Bucket` (one bucket per
 * material) with a transform, an atlas rectangle, a vertex colour and an "extra" attribute
 * (x = door side −1/0/+1, y = door slide direction along z, z = lamp id, w = door plug weight) and a "livery"
 * attribute (see livery.ts: x = distance from the module front, y = surface distance from the cab's arch, z = profile
 * arc length from the roof-cap row, w = packed code: kind, end, side, mode, module length).
 * Buckets are then turned into a single merged BufferGeometry each, which keeps draw calls low.
 */
import { BufferAttribute, BufferGeometry, Color, Matrix3, Matrix4, Vector3 } from 'three';

export type Rect = readonly [u0: number, v0: number, u1: number, v1: number];
export const FULL: Rect = [0, 0, 1, 1];
/** Small plain-white patch of the interior atlas (default for parts without a texture rect). */
export const WHITE_RECT: Rect = [0.008, 0.978, 0.022, 0.992];

const _c = new Color();
/** sRGB hex → linear RGB triple (vertex colours are linear). */
export function lin(hex: number): [number, number, number] {
  _c.setHex(hex);
  return [_c.r, _c.g, _c.b];
}

export interface AddOpts {
  rect?: Rect;
  color?: number | readonly [number, number, number];
  /** extra attribute: door side, slide dir, lamp id, plug weight. */
  extra?: readonly [number, number, number, number];
  /** livery attribute (see livery.ts); zero = no livery. */
  liv?: readonly [number, number, number, number];
  /** Flip winding (for mirrored transforms). Auto-detected from the matrix determinant when omitted. */
  flip?: boolean;
}

const ZERO4: readonly number[] = [0, 0, 0, 0];
const _v = new Vector3();
const _n = new Vector3();
const _nm = new Matrix3();

function rgb(c: AddOpts['color']): [number, number, number] {
  if (c === undefined) return [1, 1, 1];
  if (typeof c === 'number') return lin(c);
  return [c[0], c[1], c[2]];
}

export class Bucket {
  pos: number[] = [];
  nrm: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  ext: number[] = [];
  liv: number[] = [];
  idx: number[] = [];

  get vertexCount(): number {
    return this.pos.length / 3;
  }

  /** Append one vertex (already in bucket space). Returns its index. */
  vert(p: Vector3 | readonly number[], n: Vector3 | readonly number[], u: number, v: number, c: readonly [number, number, number], e: readonly number[], l: readonly number[] = ZERO4): number {
    const i = this.pos.length / 3;
    if (p instanceof Vector3) this.pos.push(p.x, p.y, p.z);
    else this.pos.push(p[0], p[1], p[2]);
    if (n instanceof Vector3) this.nrm.push(n.x, n.y, n.z);
    else this.nrm.push(n[0], n[1], n[2]);
    this.uv.push(u, v);
    this.col.push(c[0], c[1], c[2]);
    this.ext.push(e[0], e[1], e[2], e[3]);
    this.liv.push(l[0], l[1], l[2], l[3]);
    return i;
  }

  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c);
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.idx.push(a, b, c, a, c, d);
  }

  /** Append a three.js geometry transformed by `m`; the geometry is disposed. */
  add(g: BufferGeometry, m: Matrix4 | null, o: AddOpts = {}): this {
    const P = g.getAttribute('position');
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const N = g.getAttribute('normal');
    const U = g.getAttribute('uv');
    const r = o.rect ?? WHITE_RECT;
    const c = rgb(o.color);
    const e = o.extra ?? [0, 0, 0, 0];
    const l = o.liv ?? ZERO4;
    const base = this.pos.length / 3;
    if (m) _nm.getNormalMatrix(m);
    for (let i = 0; i < P.count; i++) {
      _v.fromBufferAttribute(P, i);
      _n.fromBufferAttribute(N, i);
      if (m) {
        _v.applyMatrix4(m);
        _n.applyMatrix3(_nm).normalize();
      }
      const u = U ? U.getX(i) : 0;
      const v = U ? U.getY(i) : 0;
      this.pos.push(_v.x, _v.y, _v.z);
      this.nrm.push(_n.x, _n.y, _n.z);
      this.uv.push(r[0] + u * (r[2] - r[0]), r[1] + v * (r[3] - r[1]));
      this.col.push(c[0], c[1], c[2]);
      this.ext.push(e[0], e[1], e[2], e[3]);
      this.liv.push(l[0], l[1], l[2], l[3]);
    }
    const flip = o.flip ?? (m ? m.determinant() < 0 : false);
    const I = g.getIndex();
    if (I) {
      for (let i = 0; i < I.count; i += 3) {
        const a = I.getX(i), b = I.getX(i + 1), d = I.getX(i + 2);
        if (flip) this.idx.push(base + a, base + d, base + b);
        else this.idx.push(base + a, base + b, base + d);
      }
    } else {
      for (let i = 0; i < P.count; i += 3) {
        if (flip) this.idx.push(base + i, base + i + 2, base + i + 1);
        else this.idx.push(base + i, base + i + 1, base + i + 2);
      }
    }
    g.dispose();
    return this;
  }

  /** Append another bucket transformed by `m`. */
  merge(b: Bucket, m: Matrix4 | null, extraOverride?: (e: number[], i: number) => void, livOverride?: (l: number[]) => void): this {
    const base = this.pos.length / 3;
    if (m) _nm.getNormalMatrix(m);
    for (let i = 0; i < b.pos.length / 3; i++) {
      _v.set(b.pos[i * 3], b.pos[i * 3 + 1], b.pos[i * 3 + 2]);
      _n.set(b.nrm[i * 3], b.nrm[i * 3 + 1], b.nrm[i * 3 + 2]);
      if (m) {
        _v.applyMatrix4(m);
        _n.applyMatrix3(_nm).normalize();
      }
      this.pos.push(_v.x, _v.y, _v.z);
      this.nrm.push(_n.x, _n.y, _n.z);
      this.uv.push(b.uv[i * 2], b.uv[i * 2 + 1]);
      this.col.push(b.col[i * 3], b.col[i * 3 + 1], b.col[i * 3 + 2]);
      const e = [b.ext[i * 4], b.ext[i * 4 + 1], b.ext[i * 4 + 2], b.ext[i * 4 + 3]];
      if (extraOverride) extraOverride(e, i);
      this.ext.push(e[0], e[1], e[2], e[3]);
      const l = [b.liv[i * 4], b.liv[i * 4 + 1], b.liv[i * 4 + 2], b.liv[i * 4 + 3]];
      if (livOverride && l[3] !== 0) livOverride(l);
      this.liv.push(l[0], l[1], l[2], l[3]);
    }
    const flip = m ? m.determinant() < 0 : false;
    for (let i = 0; i < b.idx.length; i += 3) {
      if (flip) this.idx.push(base + b.idx[i], base + b.idx[i + 2], base + b.idx[i + 1]);
      else this.idx.push(base + b.idx[i], base + b.idx[i + 1], base + b.idx[i + 2]);
    }
    return this;
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nrm), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.setAttribute('extra', new BufferAttribute(new Float32Array(this.ext), 4));
    g.setAttribute('liv', new BufferAttribute(new Float32Array(this.liv), 4));
    const n = this.pos.length / 3;
    g.setIndex(new BufferAttribute(n > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx), 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

/** A keyed set of buckets (material key → bucket). */
export class Buckets {
  map = new Map<string, Bucket>();
  get(k: string): Bucket {
    let b = this.map.get(k);
    if (!b) this.map.set(k, (b = new Bucket()));
    return b;
  }
}

// ───────── small math helpers ─────────
const _m = new Matrix4();
const _q = new Matrix4();
export function mat(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1): Matrix4 {
  const m = new Matrix4().makeTranslation(x, y, z);
  if (ry) m.multiply(_m.makeRotationY(ry));
  if (rx) m.multiply(_m.makeRotationX(rx));
  if (rz) m.multiply(_m.makeRotationZ(rz));
  if (sx !== 1 || sy !== 1 || sz !== 1) m.multiply(_q.makeScale(sx, sy, sz));
  return m;
}

export const clamp = (x: number, a: number, b: number): number => (x < a ? a : x > b ? b : x);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smooth = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Catmull-Rom through 2D points, returns a dense polyline. */
export function catmull2(pts: readonly (readonly [number, number])[], segs: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let s = 0; s < segs; s++) {
      const t = s / segs, t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push([pts[pts.length - 1][0], pts[pts.length - 1][1]]);
  return out;
}

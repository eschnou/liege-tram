/**
 * Growable vertex buffer for the track part's "uber" material. Every vertex carries:
 *   position, normal, color (albedo tint), aSurf (surface id, see SURF), aUV (track-aligned u = s, v = lateral, or a
 *   sign-atlas uv), aMisc (vec4, meaning depends on the surface: see material.ts).
 */
import { BufferAttribute, BufferGeometry } from 'three';

export const SURF = {
  grass: 0,
  concrete: 1,
  setts: 2,
  asphalt: 3,
  ballast: 4,
  /** Steel rail: misc.x polish 0..1, misc.y dirt 0..1, misc.z depth below top of rail (m). */
  rail: 10,
  /** Generic PBR hardware: color = albedo, misc.x roughness, misc.y metalness, misc.z emissive kind (1 = luminaire). */
  hard: 11,
  /** Sign face: uv = atlas uv, misc.x = night retro-reflection boost. */
  sign: 13,
  /** Tram-signal lens: uv in -1..1 over the lens, misc.x signal index, misc.y lamp index (0 stop, 1 transition, 2 proceed, 3 detector). */
  lamp: 14,
} as const;

class Grow {
  a: Float32Array;
  n = 0;
  constructor(cap: number) {
    this.a = new Float32Array(cap);
  }
  reserve(k: number): void {
    if (this.n + k <= this.a.length) return;
    let c = this.a.length * 2;
    while (c < this.n + k) c *= 2;
    const b = new Float32Array(c);
    b.set(this.a.subarray(0, this.n));
    this.a = b;
  }
  view(): Float32Array {
    return this.a.slice(0, this.n);
  }
}

export class Builder {
  private pos = new Grow(3 * 1024);
  private nor = new Grow(3 * 1024);
  private col = new Grow(3 * 1024);
  private surf = new Grow(1024);
  private uv = new Grow(2 * 1024);
  private misc = new Grow(4 * 1024);
  private idx: number[] = [];
  /** Current per-vertex state set before calling `v`. */
  s = 0;
  r = 1;
  g = 1;
  b = 1;
  m0 = 0;
  m1 = 0;
  m2 = 0;
  m3 = 0;
  /** Written into misc.w by `hard()` (signal heads: signal index + 1, for the legibility magnification). */
  tag = 0;

  get count(): number {
    return this.pos.n / 3;
  }
  get triangles(): number {
    return this.idx.length / 3;
  }

  color(r: number, g: number, b: number): this {
    this.r = r;
    this.g = g;
    this.b = b;
    return this;
  }
  misc4(a: number, b = 0, c = 0, d = 0): this {
    this.m0 = a;
    this.m1 = b;
    this.m2 = c;
    this.m3 = d;
    return this;
  }
  /** Shorthand for generic hardware: albedo (linear), roughness, metalness, emissive kind. */
  hard(r: number, g: number, b: number, rough: number, metal: number, emissive = 0): this {
    this.s = SURF.hard;
    return this.color(r, g, b).misc4(rough, metal, emissive, this.tag);
  }

  v(x: number, y: number, z: number, nx: number, ny: number, nz: number, u = 0, w = 0): number {
    this.pos.reserve(3);
    this.nor.reserve(3);
    this.col.reserve(3);
    this.surf.reserve(1);
    this.uv.reserve(2);
    this.misc.reserve(4);
    const p = this.pos, n = this.nor, c = this.col, m = this.misc, t = this.uv;
    p.a[p.n++] = x;
    p.a[p.n++] = y;
    p.a[p.n++] = z;
    n.a[n.n++] = nx;
    n.a[n.n++] = ny;
    n.a[n.n++] = nz;
    c.a[c.n++] = this.r;
    c.a[c.n++] = this.g;
    c.a[c.n++] = this.b;
    this.surf.a[this.surf.n++] = this.s;
    t.a[t.n++] = u;
    t.a[t.n++] = w;
    m.a[m.n++] = this.m0;
    m.a[m.n++] = this.m1;
    m.a[m.n++] = this.m2;
    m.a[m.n++] = this.m3;
    return this.count - 1;
  }

  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c);
  }
  quad(a: number, b: number, c: number, d: number): void {
    this.idx.push(a, b, c, a, c, d);
  }

  /** Quad wound so that its geometric normal agrees with (nx, ny, nz). */
  quadN(a: number, b: number, c: number, d: number, nx: number, ny: number, nz: number): void {
    const p = this.pos.a;
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[d * 3] - p[a * 3], vy = p[d * 3 + 1] - p[a * 3 + 1], vz = p[d * 3 + 2] - p[a * 3 + 2];
    const dot = (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz;
    if (dot >= 0) this.quad(a, b, c, d);
    else this.quad(a, d, c, b);
  }

  /** Append another builder's content. */
  append(o: Builder): void {
    const base = this.count;
    const k = o.count;
    this.pos.reserve(k * 3);
    this.nor.reserve(k * 3);
    this.col.reserve(k * 3);
    this.surf.reserve(k);
    this.uv.reserve(k * 2);
    this.misc.reserve(k * 4);
    this.pos.a.set(o.pos.a.subarray(0, o.pos.n), this.pos.n);
    this.pos.n += o.pos.n;
    this.nor.a.set(o.nor.a.subarray(0, o.nor.n), this.nor.n);
    this.nor.n += o.nor.n;
    this.col.a.set(o.col.a.subarray(0, o.col.n), this.col.n);
    this.col.n += o.col.n;
    this.surf.a.set(o.surf.a.subarray(0, o.surf.n), this.surf.n);
    this.surf.n += o.surf.n;
    this.uv.a.set(o.uv.a.subarray(0, o.uv.n), this.uv.n);
    this.uv.n += o.uv.n;
    this.misc.a.set(o.misc.a.subarray(0, o.misc.n), this.misc.n);
    this.misc.n += o.misc.n;
    for (let i = 0; i < o.idx.length; i++) this.idx.push(o.idx[i] + base);
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(this.pos.view(), 3));
    g.setAttribute('normal', new BufferAttribute(this.nor.view(), 3));
    g.setAttribute('color', new BufferAttribute(this.col.view(), 3));
    g.setAttribute('aSurf', new BufferAttribute(this.surf.view(), 1));
    g.setAttribute('aUV', new BufferAttribute(this.uv.view(), 2));
    g.setAttribute('aMisc', new BufferAttribute(this.misc.view(), 4));
    g.setIndex(new BufferAttribute(this.count > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx), 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }

  // ───────────── primitives (world space) ─────────────

  /**
   * Tube / frustum between two points with radii r0 → r1, `sides` segments, optional caps. The current state
   * (surface, colour, misc) applies.
   */
  tube(ax: number, ay: number, az: number, bx: number, by: number, bz: number, r0: number, r1: number, sides: number, capA = false, capB = false): void {
    let dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len;
    dy /= len;
    dz /= len;
    // orthonormal frame
    let ux: number, uy: number, uz: number;
    if (Math.abs(dy) < 0.9) {
      // u = normalize(cross(d, up))
      ux = -dz;
      uy = 0;
      uz = dx;
    } else {
      ux = 0;
      uy = dz;
      uz = -dy;
    }
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul;
    uy /= ul;
    uz /= ul;
    const wx = dy * uz - dz * uy, wy = dz * ux - dx * uz, wz = dx * uy - dy * ux;
    const slope = (r0 - r1) / len;
    const base = this.count;
    for (let i = 0; i <= sides; i++) {
      const t = (i / sides) * Math.PI * 2;
      const c = Math.cos(t), s = Math.sin(t);
      const nx = ux * c + wx * s, ny = uy * c + wy * s, nz = uz * c + wz * s;
      const nnx = nx + dx * slope, nny = ny + dy * slope, nnz = nz + dz * slope;
      const nl = Math.hypot(nnx, nny, nnz);
      this.v(ax + nx * r0, ay + ny * r0, az + nz * r0, nnx / nl, nny / nl, nnz / nl, i / sides, 0);
      this.v(bx + nx * r1, by + ny * r1, bz + nz * r1, nnx / nl, nny / nl, nnz / nl, i / sides, 1);
    }
    for (let i = 0; i < sides; i++) {
      const a = base + i * 2;
      this.quad(a, a + 2, a + 3, a + 1);
    }
    const cap = (cx: number, cy: number, cz: number, r: number, sgn: number) => {
      const c0 = this.v(cx, cy, cz, dx * sgn, dy * sgn, dz * sgn);
      const b0 = this.count;
      for (let i = 0; i <= sides; i++) {
        const t = (i / sides) * Math.PI * 2;
        const c = Math.cos(t), s = Math.sin(t);
        this.v(cx + (ux * c + wx * s) * r, cy + (uy * c + wy * s) * r, cz + (uz * c + wz * s) * r, dx * sgn, dy * sgn, dz * sgn);
      }
      for (let i = 0; i < sides; i++) {
        if (sgn > 0) this.tri(c0, b0 + i, b0 + i + 1);
        else this.tri(c0, b0 + i + 1, b0 + i);
      }
    };
    if (capA) cap(ax, ay, az, r0, -1);
    if (capB) cap(bx, by, bz, r1, 1);
  }

  /**
   * Oriented box: centre c, axes (unit) a1 (half-size h1), a2 (h2), a3 = a1 x a2 (h3).
   */
  box(cx: number, cy: number, cz: number, a1: readonly number[], h1: number, a2: readonly number[], h2: number, h3: number): void {
    const a3 = [a1[1] * a2[2] - a1[2] * a2[1], a1[2] * a2[0] - a1[0] * a2[2], a1[0] * a2[1] - a1[1] * a2[0]];
    const ax = [a1, a2, a3];
    const hs = [h1, h2, h3];
    for (let f = 0; f < 3; f++) {
      for (const sg of [1, -1]) {
        const n = ax[f];
        const p = ax[(f + 1) % 3], q = ax[(f + 2) % 3];
        const hp = hs[(f + 1) % 3], hq = hs[(f + 2) % 3];
        const ox = cx + n[0] * hs[f] * sg, oy = cy + n[1] * hs[f] * sg, oz = cz + n[2] * hs[f] * sg;
        const nx = n[0] * sg, ny = n[1] * sg, nz = n[2] * sg;
        const i0 = this.v(ox - p[0] * hp - q[0] * hq, oy - p[1] * hp - q[1] * hq, oz - p[2] * hp - q[2] * hq, nx, ny, nz);
        const i1 = this.v(ox + p[0] * hp - q[0] * hq, oy + p[1] * hp - q[1] * hq, oz + p[2] * hp - q[2] * hq, nx, ny, nz);
        const i2 = this.v(ox + p[0] * hp + q[0] * hq, oy + p[1] * hp + q[1] * hq, oz + p[2] * hp + q[2] * hq, nx, ny, nz);
        const i3 = this.v(ox - p[0] * hp + q[0] * hq, oy - p[1] * hp + q[1] * hq, oz - p[2] * hp + q[2] * hq, nx, ny, nz);
        // p x q = n for the positive face; flip winding for the negative one
        if (sg > 0) this.quad(i0, i1, i2, i3);
        else this.quad(i0, i3, i2, i1);
      }
    }
  }

  /** Flat quad: centre, right axis (half-width), up axis (half-height); faces along right x up. uv corners given. */
  rect(cx: number, cy: number, cz: number, r: readonly number[], hw: number, u: readonly number[], hh: number, uv0: readonly number[] = [0, 0], uv1: readonly number[] = [1, 1]): void {
    const nx = r[1] * u[2] - r[2] * u[1], ny = r[2] * u[0] - r[0] * u[2], nz = r[0] * u[1] - r[1] * u[0];
    const a = this.v(cx - r[0] * hw - u[0] * hh, cy - r[1] * hw - u[1] * hh, cz - r[2] * hw - u[2] * hh, nx, ny, nz, uv0[0], uv0[1]);
    const b = this.v(cx + r[0] * hw - u[0] * hh, cy + r[1] * hw - u[1] * hh, cz + r[2] * hw - u[2] * hh, nx, ny, nz, uv1[0], uv0[1]);
    const c = this.v(cx + r[0] * hw + u[0] * hh, cy + r[1] * hw + u[1] * hh, cz + r[2] * hw + u[2] * hh, nx, ny, nz, uv1[0], uv1[1]);
    const d = this.v(cx - r[0] * hw + u[0] * hh, cy - r[1] * hw + u[1] * hh, cz - r[2] * hw + u[2] * hh, nx, ny, nz, uv0[0], uv1[1]);
    this.quad(a, b, c, d);
  }
}

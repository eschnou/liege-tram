/**
 * Tiny indexed-mesh builder with primitives, used to bake every furniture item into merged per-tile geometry.
 *
 * Vertex layout (all merged meshes of the part): position, normal, uv (atlas), color (linear), aData (vec4):
 *   aData.x  kind  0 plain | 1 LED lamp | 2 sodium lamp | 3 lit poster panel | 4 signal lens | 5 warm window
 *   aData.y  lamp phase (0..1) / signal group index
 *   aData.z  lens kind (0 red, 1 amber, 2 green, 3 pedestrian red, 4 pedestrian green)
 *   aData.w  spare
 * Local model space: +Y up, the item faces -Z at yaw = 0 (`yaw` convention of the data).
 */
import { BufferAttribute, BufferGeometry, Color } from 'three';

export type V3 = readonly [number, number, number];
export type Rect = readonly [number, number, number, number];

export const K = { plain: 0, led: 1, sodium: 2, panel: 3, lens: 4, window: 5 } as const;

class Grow {
  a: Float32Array;
  n = 0;
  constructor(cap: number) {
    this.a = new Float32Array(cap);
  }
  need(extra: number): void {
    if (this.n + extra <= this.a.length) return;
    let c = this.a.length * 2;
    while (c < this.n + extra) c *= 2;
    const b = new Float32Array(c);
    b.set(this.a.subarray(0, this.n));
    this.a = b;
  }
}

export class Builder {
  private p = new Grow(3 << 12);
  private nrm = new Grow(3 << 12);
  private t = new Grow(2 << 12);
  private c = new Grow(3 << 12);
  private d = new Grow(4 << 12);
  private ix: number[] = [];
  nv = 0;
  // instance transform (yaw about +Y, then translation)
  private co = 1;
  private si = 0;
  private tx = 0;
  private ty = 0;
  private tz = 0;
  // defaults for the next primitives
  rect: Rect;
  readonly white: Rect;
  data: [number, number, number, number] = [0, 0, 0, 0];
  /** Radial segment multiplier (quality). */
  seg = 1;
  private tmp = new Color();

  constructor(white: Rect) {
    this.white = white;
    this.rect = white;
  }

  get triangles(): number {
    return this.ix.length / 3;
  }

  setInstance(x: number, y: number, z: number, yaw: number): void {
    this.co = Math.cos(yaw);
    this.si = Math.sin(yaw);
    this.tx = x;
    this.ty = y;
    this.tz = z;
  }

  setData(kind: number, a = 0, b = 0, c = 0): void {
    this.data[0] = kind;
    this.data[1] = a;
    this.data[2] = b;
    this.data[3] = c;
  }

  /** Emit one vertex given in model space. */
  vert(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, r: number, g: number, b: number): number {
    const co = this.co, si = this.si;
    this.p.need(3);
    this.nrm.need(3);
    this.t.need(2);
    this.c.need(3);
    this.d.need(4);
    const pa = this.p.a, na = this.nrm.a, ta = this.t.a, ca = this.c.a, da = this.d.a;
    let i = this.p.n;
    pa[i] = co * x + si * z + this.tx;
    pa[i + 1] = y + this.ty;
    pa[i + 2] = -si * x + co * z + this.tz;
    this.p.n += 3;
    i = this.nrm.n;
    na[i] = co * nx + si * nz;
    na[i + 1] = ny;
    na[i + 2] = -si * nx + co * nz;
    this.nrm.n += 3;
    i = this.t.n;
    ta[i] = u;
    ta[i + 1] = v;
    this.t.n += 2;
    i = this.c.n;
    ca[i] = r;
    ca[i + 1] = g;
    ca[i + 2] = b;
    this.c.n += 3;
    i = this.d.n;
    da[i] = this.data[0];
    da[i + 1] = this.data[1];
    da[i + 2] = this.data[2];
    da[i + 3] = this.data[3];
    this.d.n += 4;
    return this.nv++;
  }

  tri(a: number, b: number, c: number): void {
    this.ix.push(a, b, c);
  }

  private col(hex: number): Color {
    return this.tmp.setHex(hex);
  }

  private uvAt(u: number, v: number): [number, number] {
    const r = this.rect;
    return [r[0] + (r[2] - r[0]) * u, r[1] + (r[3] - r[1]) * v];
  }

  /**
   * Cone frustum from a (radius r0) to b (radius r1) around an arbitrary axis. `capA`/`capB` add flat end caps.
   * u around the circumference, v along the axis (both in the current atlas rect).
   */
  cyl(a: V3, b: V3, r0: number, r1: number, seg: number, hex: number, capA = false, capB = false): void {
    const n = Math.max(5, Math.round(seg * this.seg));
    let ax = b[0] - a[0], ay = b[1] - a[1], az = b[2] - a[2];
    const len = Math.hypot(ax, ay, az) || 1e-6;
    ax /= len; ay /= len; az /= len;
    // basis perpendicular to the axis
    let ux: number, uy: number, uz: number;
    if (Math.abs(ay) > 0.9) { ux = 1; uy = 0; uz = 0; } else { ux = 0; uy = 1; uz = 0; }
    let vx = ay * uz - az * uy, vy = az * ux - ax * uz, vz = ax * uy - ay * ux;
    let l = Math.hypot(vx, vy, vz) || 1;
    vx /= l; vy /= l; vz /= l;
    ux = vy * az - vz * ay; uy = vz * ax - vx * az; uz = vx * ay - vy * ax;
    l = Math.hypot(ux, uy, uz) || 1;
    ux /= l; uy /= l; uz /= l;
    const c = this.col(hex);
    const slope = (r0 - r1) / len;
    const base = this.nv;
    for (let i = 0; i <= n; i++) {
      const th = (i / n) * Math.PI * 2;
      const cs = Math.cos(th), sn = Math.sin(th);
      const dx = ux * cs + vx * sn, dy = uy * cs + vy * sn, dz = uz * cs + vz * sn;
      let nx = dx + ax * slope, ny = dy + ay * slope, nz = dz + az * slope;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      const [u0, v0] = this.uvAt(i / n, 0);
      const [u1, v1] = this.uvAt(i / n, 1);
      this.vert(a[0] + dx * r0, a[1] + dy * r0, a[2] + dz * r0, nx, ny, nz, u0, v0, c.r, c.g, c.b);
      this.vert(b[0] + dx * r1, b[1] + dy * r1, b[2] + dz * r1, nx, ny, nz, u1, v1, c.r, c.g, c.b);
    }
    for (let i = 0; i < n; i++) {
      const q = base + i * 2;
      this.tri(q, q + 2, q + 1);
      this.tri(q + 1, q + 2, q + 3);
    }
    if (capA && r0 > 0) this.disc(a, [-ax, -ay, -az], r0, n, hex);
    if (capB && r1 > 0) this.disc(b, [ax, ay, az], r1, n, hex);
  }

  /** Vertical cylinder from y0 to y1 at (x, z). */
  vcyl(x: number, z: number, y0: number, y1: number, r0: number, r1: number, seg: number, hex: number, capA = false, capB = false): void {
    this.cyl([x, y0, z], [x, y1, z], r0, r1, seg, hex, capA, capB);
  }

  /** Flat disc facing `normal`. */
  disc(c: V3, normal: V3, r: number, seg: number, hex: number, uvc?: [number, number, number]): void {
    const n = Math.max(5, Math.round(seg * this.seg));
    let nx = normal[0], ny = normal[1], nz = normal[2];
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    let ux: number, uy: number, uz: number;
    if (Math.abs(ny) > 0.9) { ux = 1; uy = 0; uz = 0; } else { ux = 0; uy = 1; uz = 0; }
    let vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux;
    let l = Math.hypot(vx, vy, vz) || 1;
    vx /= l; vy /= l; vz /= l;
    ux = vy * nz - vz * ny; uy = vz * nx - vx * nz; uz = vx * ny - vy * nx;
    l = Math.hypot(ux, uy, uz) || 1;
    ux /= l; uy /= l; uz /= l;
    const col = this.col(hex);
    const [cu, cv] = uvc ? this.uvAt(uvc[0], uvc[1]) : this.uvAt(0.5, 0.5);
    const base = this.nv;
    this.vert(c[0], c[1], c[2], nx, ny, nz, cu, cv, col.r, col.g, col.b);
    const su = uvc ? uvc[2] : 0;
    for (let i = 0; i < n; i++) {
      const th = (i / n) * Math.PI * 2;
      const cs = Math.cos(th), sn = Math.sin(th);
      const [pu, pv] = su ? this.uvAt((uvc as number[])[0] + cs * su, (uvc as number[])[1] + sn * su) : [cu, cv];
      this.vert(c[0] + (ux * cs + vx * sn) * r, c[1] + (uy * cs + vy * sn) * r, c[2] + (uz * cs + vz * sn) * r, nx, ny, nz, pu, pv, col.r, col.g, col.b);
    }
    for (let i = 0; i < n; i++) this.tri(base, base + 1 + i, base + 1 + ((i + 1) % n));
    // winding: normal is (u x v) = n ; ensure CCW seen from the normal side
    this.fixLast(n, [nx, ny, nz]);
  }

  /** Reverse the last `n` triangles when their winding disagrees with `normal` (cheap test on the first one). */
  private fixLast(n: number, normal: V3): void {
    const k = this.ix.length - n * 3;
    const ia = this.ix[k], ib = this.ix[k + 1], ic = this.ix[k + 2];
    const pa = this.p.a;
    const ax = pa[ia * 3], ay = pa[ia * 3 + 1], az = pa[ia * 3 + 2];
    const bx = pa[ib * 3] - ax, by = pa[ib * 3 + 1] - ay, bz = pa[ib * 3 + 2] - az;
    const cx = pa[ic * 3] - ax, cy = pa[ic * 3 + 1] - ay, cz = pa[ic * 3 + 2] - az;
    // geometric normal in world space; compare with the rotated expected normal
    const gx = by * cz - bz * cy, gy = bz * cx - bx * cz, gz = bx * cy - by * cx;
    const ex = this.co * normal[0] + this.si * normal[2], ey = normal[1], ez = -this.si * normal[0] + this.co * normal[2];
    if (gx * ex + gy * ey + gz * ez < 0) {
      for (let i = k; i < this.ix.length; i += 3) {
        const t = this.ix[i + 1];
        this.ix[i + 1] = this.ix[i + 2];
        this.ix[i + 2] = t;
      }
    }
  }

  /** Axis-aligned (in model space) box centred at (cx, cy, cz), optionally rotated about Y by `ry` around its centre. */
  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, hex: number, ry = 0, rects?: { top?: Rect; side?: Rect; front?: Rect }): void {
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const co = Math.cos(ry), si = Math.sin(ry);
    const col = this.col(hex);
    const faces: { n: V3; q: [V3, V3, V3, V3]; rect?: Rect }[] = [
      { n: [0, 0, -1], q: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz]], rect: rects?.front },
      { n: [0, 0, 1], q: [[hx, -hy, hz], [-hx, -hy, hz], [-hx, hy, hz], [hx, hy, hz]], rect: rects?.side },
      { n: [1, 0, 0], q: [[hx, -hy, -hz], [hx, -hy, hz], [hx, hy, hz], [hx, hy, -hz]], rect: rects?.side },
      { n: [-1, 0, 0], q: [[-hx, -hy, hz], [-hx, -hy, -hz], [-hx, hy, -hz], [-hx, hy, hz]], rect: rects?.side },
      { n: [0, 1, 0], q: [[-hx, hy, -hz], [hx, hy, -hz], [hx, hy, hz], [-hx, hy, hz]], rect: rects?.top },
      { n: [0, -1, 0], q: [[-hx, -hy, hz], [hx, -hy, hz], [hx, -hy, -hz], [-hx, -hy, -hz]] },
    ];
    const saved = this.rect;
    for (const f of faces) {
      if (f.rect) this.rect = f.rect;
      else this.rect = saved;
      const nx = f.n[0] * co + f.n[2] * si, nz = -f.n[0] * si + f.n[2] * co;
      const b = this.nv;
      const uvs: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
      for (let i = 0; i < 4; i++) {
        const q = f.q[i];
        const [u, v] = this.uvAt(uvs[i][0], uvs[i][1]);
        this.vert(cx + q[0] * co + q[2] * si, cy + q[1], cz - q[0] * si + q[2] * co, nx, f.n[1], nz, u, v, col.r, col.g, col.b);
      }
      const q0 = f.q[0], q1 = f.q[1], q3 = f.q[3];
      const gx = (q1[1] - q0[1]) * (q3[2] - q0[2]) - (q1[2] - q0[2]) * (q3[1] - q0[1]);
      const gy = (q1[2] - q0[2]) * (q3[0] - q0[0]) - (q1[0] - q0[0]) * (q3[2] - q0[2]);
      const gz = (q1[0] - q0[0]) * (q3[1] - q0[1]) - (q1[1] - q0[1]) * (q3[0] - q0[0]);
      if (gx * f.n[0] + gy * f.n[1] + gz * f.n[2] >= 0) {
        this.tri(b, b + 1, b + 2);
        this.tri(b, b + 2, b + 3);
      } else {
        this.tri(b, b + 2, b + 1);
        this.tri(b, b + 3, b + 2);
      }
    }
    this.rect = saved;
  }

  /** Planar quad p0..p3 (counter-clockwise seen from the front), uv spans the current rect; set `flipU` to mirror. */
  quad(p0: V3, p1: V3, p2: V3, p3: V3, hex: number, rect?: Rect, double = false): void {
    const saved = this.rect;
    if (rect) this.rect = rect;
    const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
    const e2x = p3[0] - p0[0], e2y = p3[1] - p0[1], e2z = p3[2] - p0[2];
    let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    const col = this.col(hex);
    const pts = [p0, p1, p2, p3];
    const uvs: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
    for (const sign of double ? [1, -1] : [1]) {
      const b = this.nv;
      for (let i = 0; i < 4; i++) {
        const [u, v] = this.uvAt(uvs[i][0], uvs[i][1]);
        this.vert(pts[i][0], pts[i][1], pts[i][2], nx * sign, ny * sign, nz * sign, u, v, col.r, col.g, col.b);
      }
      if (sign > 0) { this.tri(b, b + 1, b + 2); this.tri(b, b + 2, b + 3); } else { this.tri(b, b + 2, b + 1); this.tri(b, b + 3, b + 2); }
    }
    this.rect = saved;
  }

  /** Surface of revolution about the vertical axis through (cx, cz). profile = [[radius, y], ...] bottom to top. */
  lathe(cx: number, cz: number, profile: readonly (readonly [number, number])[], seg: number, hex: number, y0 = 0): void {
    const n = Math.max(6, Math.round(seg * this.seg));
    const col = this.col(hex);
    const m = profile.length;
    const base = this.nv;
    for (let j = 0; j < m; j++) {
      const p = profile[j];
      const pn = profile[Math.min(m - 1, j + 1)], pp = profile[Math.max(0, j - 1)];
      // outward normal from the profile tangent
      let tr = pn[0] - pp[0], ty = pn[1] - pp[1];
      const tl = Math.hypot(tr, ty) || 1;
      tr /= tl; ty /= tl;
      const nr = ty, ny = -tr; // rotate tangent by -90deg (outward for bottom-to-top profiles)
      for (let i = 0; i <= n; i++) {
        const th = (i / n) * Math.PI * 2;
        const cs = Math.cos(th), sn = Math.sin(th);
        const [u, v] = this.uvAt(i / n, j / (m - 1));
        this.vert(cx + cs * p[0], y0 + p[1], cz + sn * p[0], cs * nr, ny, sn * nr, u, v, col.r, col.g, col.b);
      }
    }
    for (let j = 0; j < m - 1; j++) {
      for (let i = 0; i < n; i++) {
        const a = base + j * (n + 1) + i, b = a + 1, c = a + (n + 1), d = c + 1;
        this.tri(a, c, b);
        this.tri(b, c, d);
      }
    }
  }

  sphere(c: V3, rx: number, ry: number, rz: number, seg: number, hex: number): void {
    const n = Math.max(6, Math.round(seg * this.seg));
    const m = Math.max(4, Math.round(n / 2));
    const col = this.col(hex);
    const base = this.nv;
    for (let j = 0; j <= m; j++) {
      const ph = (j / m) * Math.PI;
      const y = Math.cos(ph), r = Math.sin(ph);
      for (let i = 0; i <= n; i++) {
        const th = (i / n) * Math.PI * 2;
        const x = r * Math.cos(th), z = r * Math.sin(th);
        const [u, v] = this.uvAt(i / n, j / m);
        this.vert(c[0] + x * rx, c[1] + y * ry, c[2] + z * rz, x / rx, y / ry, z / rz, u, v, col.r, col.g, col.b);
      }
    }
    for (let j = 0; j < m; j++) {
      for (let i = 0; i < n; i++) {
        const a = base + j * (n + 1) + i, b = a + 1, c2 = a + (n + 1), d = c2 + 1;
        this.tri(a, b, c2);
        this.tri(b, d, c2);
      }
    }
  }

  /** Torus-like ring (wheel) in the plane spanned by (dir1, dir2) at centre c. */
  ring(c: V3, d1: V3, d2: V3, R: number, r: number, segR: number, segr: number, hex: number): void {
    const n = Math.max(8, Math.round(segR * this.seg));
    const m = Math.max(3, Math.round(segr * this.seg));
    const col = this.col(hex);
    const base = this.nv;
    // normal of the ring plane
    const px = d1[1] * d2[2] - d1[2] * d2[1], py = d1[2] * d2[0] - d1[0] * d2[2], pz = d1[0] * d2[1] - d1[1] * d2[0];
    for (let i = 0; i <= n; i++) {
      const th = (i / n) * Math.PI * 2;
      const cs = Math.cos(th), sn = Math.sin(th);
      const rx = d1[0] * cs + d2[0] * sn, ry = d1[1] * cs + d2[1] * sn, rz = d1[2] * cs + d2[2] * sn;
      for (let j = 0; j <= m; j++) {
        const ph = (j / m) * Math.PI * 2;
        const cp = Math.cos(ph), sp = Math.sin(ph);
        const nx = rx * cp + px * sp, ny = ry * cp + py * sp, nz = rz * cp + pz * sp;
        const [u, v] = this.uvAt(i / n, j / m);
        this.vert(c[0] + rx * R + nx * r, c[1] + ry * R + ny * r, c[2] + rz * R + nz * r, nx, ny, nz, u, v, col.r, col.g, col.b);
      }
    }
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < m; j++) {
        const a = base + i * (m + 1) + j, b = a + 1, c2 = a + (m + 1), d = c2 + 1;
        this.tri(a, c2, b);
        this.tri(b, c2, d);
      }
    }
  }

  /** Finish into a BufferGeometry (null when empty). */
  build(): BufferGeometry | null {
    if (this.nv === 0) return null;
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(this.p.a.slice(0, this.p.n), 3));
    g.setAttribute('normal', new BufferAttribute(this.nrm.a.slice(0, this.nrm.n), 3));
    g.setAttribute('uv', new BufferAttribute(this.t.a.slice(0, this.t.n), 2));
    g.setAttribute('color', new BufferAttribute(this.c.a.slice(0, this.c.n), 3));
    g.setAttribute('aData', new BufferAttribute(this.d.a.slice(0, this.d.n), 4));
    g.setIndex(new BufferAttribute(this.nv > 65535 ? new Uint32Array(this.ix) : new Uint16Array(this.ix), 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

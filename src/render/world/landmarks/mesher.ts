/**
 * Small geometry accumulator for the hand-modelled landmarks: everything is emitted in world space into one
 * non-indexed-friendly indexed buffer per material (one draw call per mesh), with
 *   position, normal, uv (metres along the surface, for procedural shading), color (linear albedo tint, alpha = a
 *   free 0..1 "kind" channel each material interprets: lit-glass id, wet porosity, emissive mask, …).
 */
import { BufferAttribute, BufferGeometry, Color, ShapeUtils, Vector2, Vector3 } from 'three';

export type V3 = [number, number, number];

const _a = new Vector3();
const _b = new Vector3();
const _c = new Vector3();
const _n = new Vector3();
const _col = new Color();

export class Mesher {
  pos: number[] = [];
  nrm: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  idx: number[] = [];
  /** Current vertex colour (sRGB hex in, stored linear) and kind channel. */
  r = 1;
  g = 1;
  b = 1;
  k = 0;

  get vertexCount(): number {
    return this.pos.length / 3;
  }

  get empty(): boolean {
    return this.idx.length === 0;
  }

  color(hex: number, kind = this.k): this {
    _col.setHex(hex).convertSRGBToLinear();
    this.r = _col.r;
    this.g = _col.g;
    this.b = _col.b;
    this.k = kind;
    return this;
  }

  kind(k: number): this {
    this.k = k;
    return this;
  }

  vert(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number): number {
    this.pos.push(x, y, z);
    this.nrm.push(nx, ny, nz);
    this.uv.push(u, v);
    this.col.push(this.r, this.g, this.b, this.k);
    return this.pos.length / 3 - 1;
  }

  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c);
  }

  /** Flat quad a-b-c-d (counter-clockwise seen from the front), uv in metres from a along a→b and a→d. */
  quad(a: V3, b: V3, c: V3, d: V3, uScale = 1, flip = false): void {
    _a.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    _b.set(d[0] - a[0], d[1] - a[1], d[2] - a[2]);
    _n.crossVectors(_a, _b).normalize();
    if (flip) _n.negate();
    const lu = _a.length() * uScale;
    const lv = _b.length();
    const i = this.vert(a[0], a[1], a[2], _n.x, _n.y, _n.z, 0, 0);
    this.vert(b[0], b[1], b[2], _n.x, _n.y, _n.z, lu, 0);
    this.vert(c[0], c[1], c[2], _n.x, _n.y, _n.z, lu, lv);
    this.vert(d[0], d[1], d[2], _n.x, _n.y, _n.z, 0, lv);
    if (flip) {
      this.tri(i, i + 2, i + 1);
      this.tri(i, i + 3, i + 2);
    } else {
      this.tri(i, i + 1, i + 2);
      this.tri(i, i + 2, i + 3);
    }
  }

  /**
   * Oriented box: centre c, local axes ax (length direction), ay (up), az (third) as unit vectors, half sizes.
   * Faces get uv in metres. `skipBottom` drops the face facing -ay.
   */
  box(c: V3, ax: V3, ay: V3, az0: V3, hx: number, hy: number, hz: number, skipBottom = false): void {
    // the box is symmetric: flip the third axis if the frame is left-handed so faces stay outward
    const det = (ax[1] * ay[2] - ax[2] * ay[1]) * az0[0] + (ax[2] * ay[0] - ax[0] * ay[2]) * az0[1] + (ax[0] * ay[1] - ax[1] * ay[0]) * az0[2];
    const az: V3 = det < 0 ? [-az0[0], -az0[1], -az0[2]] : az0;
    const P =(sx: number, sy: number, sz: number): V3 => [
      c[0] + ax[0] * hx * sx + ay[0] * hy * sy + az[0] * hz * sz,
      c[1] + ax[1] * hx * sx + ay[1] * hy * sy + az[1] * hz * sz,
      c[2] + ax[2] * hx * sx + ay[2] * hy * sy + az[2] * hz * sz,
    ];
    const p000 = P(-1, -1, -1), p100 = P(1, -1, -1), p110 = P(1, 1, -1), p010 = P(-1, 1, -1);
    const p001 = P(-1, -1, 1), p101 = P(1, -1, 1), p111 = P(1, 1, 1), p011 = P(-1, 1, 1);
    this.quad(p001, p101, p111, p011); // +z
    this.quad(p100, p000, p010, p110); // -z
    this.quad(p101, p100, p110, p111); // +x
    this.quad(p000, p001, p011, p010); // -x
    this.quad(p011, p111, p110, p010); // +y
    if (!skipBottom) this.quad(p000, p100, p101, p001); // -y
  }

  /** Axis-aligned box from min corner to max corner, optionally rotated by yaw about its base centre. */
  aabox(cx: number, y0: number, cz: number, sx: number, sy: number, sz: number, yaw = 0, skipBottom = true): void {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    this.box([cx, y0 + sy / 2, cz], [c, 0, -s], [0, 1, 0], [s, 0, c], sx / 2, sy / 2, sz / 2, skipBottom);
  }

  /**
   * Prism: horizontal polygon (x, z pairs, any winding, may be concave) extruded from y0 to y1, walls + top
   * (+ bottom when asked). uv on walls: (perimeter metres, height metres).
   */
  prism(poly: [number, number][], y0: number, y1: number, top = true, bottom = false): void {
    const n = poly.length;
    let area = 0;
    for (let i = 0; i < n; i++) {
      const [x0, z0] = poly[i];
      const [x1, z1] = poly[(i + 1) % n];
      area += x0 * z1 - x1 * z0;
    }
    // ccw seen from above (+y) in x/z means area < 0 with +z south; make it so
    const pts = area > 0 ? [...poly].reverse() : poly;
    let per = 0;
    for (let i = 0; i < n; i++) {
      const [x0, z0] = pts[i];
      const [x1, z1] = pts[(i + 1) % n];
      const L = Math.hypot(x1 - x0, z1 - z0);
      if (L < 1e-4) continue;
      const nx = (z1 - z0) / L, nz = -(x1 - x0) / L;
      // outward normal for this winding
      const a = this.vert(x0, y0, z0, -nx, 0, -nz, per, y0);
      this.vert(x1, y0, z1, -nx, 0, -nz, per + L, y0);
      this.vert(x1, y1, z1, -nx, 0, -nz, per + L, y1);
      this.vert(x0, y1, z0, -nx, 0, -nz, per, y1);
      this.tri(a, a + 2, a + 1);
      this.tri(a, a + 3, a + 2);
      per += L;
    }
    if (top || bottom) {
      const contour = pts.map(([x, z]) => new Vector2(x, z));
      const tris = ShapeUtils.triangulateShape(contour, []);
      if (top) {
        const base = this.vertexCount;
        for (const [x, z] of pts) this.vert(x, y1, z, 0, 1, 0, x, z);
        for (const t of tris) this.orientTri(base + t[0], base + t[1], base + t[2], 1);
      }
      if (bottom) {
        const base = this.vertexCount;
        for (const [x, z] of pts) this.vert(x, y0, z, 0, -1, 0, x, z);
        for (const t of tris) this.orientTri(base + t[0], base + t[1], base + t[2], -1);
      }
    }
  }

  /** Emit triangle a,b,c so that its geometric normal has the sign `sy` in y. */
  orientTri(a: number, b: number, c: number, sy: number): void {
    const p = this.pos;
    _a.set(p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2]);
    _b.set(p[c * 3] - p[a * 3], p[c * 3 + 1] - p[a * 3 + 1], p[c * 3 + 2] - p[a * 3 + 2]);
    _c.crossVectors(_a, _b);
    if (_c.y * sy >= 0) this.tri(a, b, c);
    else this.tri(a, c, b);
  }

  /**
   * Parametric surface grid: f(i, j, out) fills out with the point for i in 0..nu, j in 0..nv. Normals from the
   * grid (central differences), uv = accumulated metres along u and v. `flip` reverses the facing.
   */
  grid(nu: number, nv: number, f: (i: number, j: number, out: V3) => void, flip = false, uvf?: (i: number, j: number) => [number, number]): void {
    const P: V3[] = [];
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
      const o: V3 = [0, 0, 0];
      f(i, j, o);
      P.push(o);
    }
    const at = (i: number, j: number) => P[Math.max(0, Math.min(nv, j)) * (nu + 1) + Math.max(0, Math.min(nu, i))];
    // arc lengths
    const us: number[] = new Array(P.length).fill(0);
    const vs: number[] = new Array(P.length).fill(0);
    for (let j = 0; j <= nv; j++) for (let i = 1; i <= nu; i++) {
      const a = at(i - 1, j), b = at(i, j);
      us[j * (nu + 1) + i] = us[j * (nu + 1) + i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    }
    for (let i = 0; i <= nu; i++) for (let j = 1; j <= nv; j++) {
      const a = at(i, j - 1), b = at(i, j);
      vs[j * (nu + 1) + i] = vs[(j - 1) * (nu + 1) + i] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    }
    const base = this.vertexCount;
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
      const pu1 = at(i + 1, j), pu0 = at(i - 1, j), pv1 = at(i, j + 1), pv0 = at(i, j - 1);
      _a.set(pu1[0] - pu0[0], pu1[1] - pu0[1], pu1[2] - pu0[2]);
      _b.set(pv1[0] - pv0[0], pv1[1] - pv0[1], pv1[2] - pv0[2]);
      _n.crossVectors(_a, _b);
      if (_n.lengthSq() < 1e-12) _n.set(0, 1, 0);
      _n.normalize();
      if (flip) _n.negate();
      const p = at(i, j);
      const [u, v] = uvf ? uvf(i, j) : [us[j * (nu + 1) + i], vs[j * (nu + 1) + i]];
      this.vert(p[0], p[1], p[2], _n.x, _n.y, _n.z, u, v);
    }
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const a = base + j * (nu + 1) + i, b = a + 1, c = a + nu + 2, d = a + nu + 1;
      if (flip) {
        this.tri(a, c, b);
        this.tri(a, d, c);
      } else {
        this.tri(a, b, c);
        this.tri(a, c, d);
      }
    }
  }

  /**
   * Swept tube / tapered profile along a polyline: ring of `sides` vertices, radius r(i). Ends left open unless
   * capped. `up` gives the frame's reference direction (default world up; falls back to x for vertical paths).
   */
  tube(path: V3[], radius: number | ((i: number) => number), sides = 8, cap = false, rx = 1): void {
    const n = path.length;
    const R = typeof radius === 'number' ? () => radius : radius;
    const base = this.vertexCount;
    const T = new Vector3(), Nn = new Vector3(), B = new Vector3(), up = new Vector3();
    let len = 0;
    for (let i = 0; i < n; i++) {
      const p0 = path[Math.max(0, i - 1)], p1 = path[Math.min(n - 1, i + 1)];
      T.set(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]).normalize();
      up.set(0, 1, 0);
      if (Math.abs(T.y) > 0.95) up.set(1, 0, 0);
      B.crossVectors(T, up).normalize();
      Nn.crossVectors(B, T).normalize();
      if (i > 0) len += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1], path[i][2] - path[i - 1][2]);
      const r = R(i);
      for (let k = 0; k <= sides; k++) {
        const a = (k / sides) * Math.PI * 2;
        const cx = Math.cos(a) * rx, cy = Math.sin(a);
        const nx = Nn.x * cy + B.x * cx, ny = Nn.y * cy + B.y * cx, nz = Nn.z * cy + B.z * cx;
        this.vert(path[i][0] + nx * r, path[i][1] + ny * r, path[i][2] + nz * r, nx, ny, nz, (k / sides) * 2 * Math.PI * r, len);
      }
    }
    for (let i = 0; i < n - 1; i++) for (let k = 0; k < sides; k++) {
      const a = base + i * (sides + 1) + k, b = a + sides + 1;
      this.tri(a, b, b + 1);
      this.tri(a, b + 1, a + 1);
    }
    if (cap) {
      for (const [i, s] of [[0, -1], [n - 1, 1]] as const) {
        const p0 = path[Math.max(0, i - 1)], p1 = path[Math.min(n - 1, i + 1)];
        T.set(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]).normalize().multiplyScalar(s);
        const c = this.vert(path[i][0], path[i][1], path[i][2], T.x, T.y, T.z, 0, 0);
        const ring = base + i * (sides + 1);
        const p = this.pos;
        const first = this.vertexCount;
        for (let k = 0; k <= sides; k++) {
          const v = ring + k;
          this.vert(p[v * 3], p[v * 3 + 1], p[v * 3 + 2], T.x, T.y, T.z, 0, 0);
        }
        for (let k = 0; k < sides; k++) {
          if (s > 0) this.tri(c, first + k, first + k + 1);
          else this.tri(c, first + k + 1, first + k);
        }
      }
    }
  }

  /** Lathe: profile of (radius, y) pairs revolved around a vertical axis at (cx, cz), `seg` segments. */
  lathe(cx: number, cz: number, prof: [number, number][], seg = 16, sx = 1, sz = 1, a0 = 0, a1 = Math.PI * 2): void {
    const base = this.vertexCount;
    const m = prof.length;
    let len = 0;
    const lens: number[] = [0];
    for (let i = 1; i < m; i++) lens.push((len += Math.hypot(prof[i][0] - prof[i - 1][0], prof[i][1] - prof[i - 1][1])));
    for (let s = 0; s <= seg; s++) {
      const a = a0 + ((a1 - a0) * s) / seg;
      const ca = Math.cos(a), sa = Math.sin(a);
      for (let i = 0; i < m; i++) {
        const [r, y] = prof[i];
        // profile normal from neighbours
        const p0 = prof[Math.max(0, i - 1)], p1 = prof[Math.min(m - 1, i + 1)];
        let nr = p1[1] - p0[1], ny = -(p1[0] - p0[0]);
        const L = Math.hypot(nr, ny) || 1;
        nr /= L;
        ny /= L;
        this.vert(cx + ca * r * sx, y, cz + sa * r * sz, ca * nr, ny, sa * nr, (a * Math.max(r, 0.1)) , lens[i]);
      }
    }
    for (let s = 0; s < seg; s++) for (let i = 0; i < m - 1; i++) {
      const a = base + s * m + i, b = a + m;
      this.tri(a, a + 1, b + 1);
      this.tri(a, b + 1, b);
    }
  }

  /** Append another mesher's content rotated by `yaw` about +y (same convention as ModulePose.yaw), scaled, then translated. */
  appendXf(o: Mesher, x: number, y: number, z: number, yaw: number, scale = 1): void {
    const base = this.vertexCount;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (let i = 0; i < o.pos.length; i += 3) {
      const px = o.pos[i] * scale, py = o.pos[i + 1] * scale, pz = o.pos[i + 2] * scale;
      this.pos.push(x + c * px + s * pz, y + py, z - s * px + c * pz);
      const nx = o.nrm[i], ny = o.nrm[i + 1], nz = o.nrm[i + 2];
      this.nrm.push(c * nx + s * nz, ny, -s * nx + c * nz);
    }
    for (const v of o.uv) this.uv.push(v * scale);
    for (const v of o.col) this.col.push(v);
    for (const i of o.idx) this.idx.push(i + base);
  }

  /** Ellipsoid (radii rx, ry, rz) centred at c; `seg` around, `rings` from pole to pole. */
  ellipsoid(c: V3, rx: number, ry: number, rz: number, seg = 10, rings = 7): void {
    const prof: [number, number][] = [];
    for (let i = 0; i <= rings; i++) {
      const a = -Math.PI / 2 + (Math.PI * i) / rings;
      prof.push([Math.cos(a), Math.sin(a)]);
    }
    const base = this.vertexCount;
    this.lathe(0, 0, prof, seg);
    for (let v = base; v < this.vertexCount; v++) {
      const p = v * 3;
      this.pos[p] = c[0] + this.pos[p] * rx;
      this.pos[p + 1] = c[1] + this.pos[p + 1] * ry;
      this.pos[p + 2] = c[2] + this.pos[p + 2] * rz;
      // normal of a scaled sphere: divide by the radii
      let nx = this.nrm[p] / rx, ny = this.nrm[p + 1] / ry, nz = this.nrm[p + 2] / rz;
      const L = Math.hypot(nx, ny, nz) || 1;
      nx /= L; ny /= L; nz /= L;
      this.nrm[p] = nx; this.nrm[p + 1] = ny; this.nrm[p + 2] = nz;
    }
  }

  /** Capsule-ish limb: tapered tube through points with rounded end caps (small ellipsoids). */
  limb(pts: V3[], r0: number, r1: number, sides = 7): void {
    const n = pts.length;
    this.tube(pts, (i) => r0 + ((r1 - r0) * i) / Math.max(1, n - 1), sides);
    this.ellipsoid(pts[0], r0, r0, r0, sides, 4);
    this.ellipsoid(pts[n - 1], r1, r1, r1, sides, 4);
  }

  /** Append another mesher's content. */
  append(o: Mesher): void {
    const base = this.vertexCount;
    for (const v of o.pos) this.pos.push(v);
    for (const v of o.nrm) this.nrm.push(v);
    for (const v of o.uv) this.uv.push(v);
    for (const v of o.col) this.col.push(v);
    for (const i of o.idx) this.idx.push(i + base);
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nrm), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 4));
    const n = this.vertexCount;
    g.setIndex(new BufferAttribute(n > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx), 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

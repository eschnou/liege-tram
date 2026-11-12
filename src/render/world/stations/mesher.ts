/**
 * Tiny merged-geometry builder for the stations part.
 *
 * Every vertex carries: position, normal, uv, colour (linear) and `surf` = (glow, roughness, metalness). `glow` is a
 * multiplier of the diffuse colour that the shared station shader turns into emission at night (lamp heads ≈ 40,
 * LED strips ≈ 6), `roughness`/`metalness` override the material's, so one draw call can hold steel, granite, rubber
 * and lamp diffusers.
 *
 * A `Frame` is a local coordinate system standing on the platform: a = along the track (direction of travel), b =
 * outward from the track (to the right of the direction of travel for all platforms in the data), c = up (tilted with
 * the platform's grade). Note (a, b, c) is left-handed; all faces are wound from their explicit normal.
 */
import { BufferAttribute, BufferGeometry, Color, Vector3 } from 'three';

export type V3 = [number, number, number];

export interface Style {
  color: Color;
  glow: number;
  rough: number;
  metal: number;
}

export function style(hex: number, rough = 0.6, metal = 0, glow = 0): Style {
  return { color: new Color(hex), glow, rough, metal };
}

/** UV rectangle in texture space, v up (use `px` to build it from canvas pixels). */
export interface Rect {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}
export function px(W: number, H: number, x: number, y: number, w: number, h: number): Rect {
  return { u0: x / W, u1: (x + w) / W, v1: 1 - y / H, v0: 1 - (y + h) / H };
}

export class Mesher {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  srf: number[] = [];
  idx: number[] = [];
  get count(): number {
    return this.pos.length / 3;
  }
  get empty(): boolean {
    return this.idx.length === 0;
  }
  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, s: Style): number {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.uv.push(u, v);
    this.col.push(s.color.r, s.color.g, s.color.b);
    this.srf.push(s.glow, s.rough, s.metal);
    return this.count - 1;
  }
  /** Triangle wound so that its geometric normal agrees with (nx, ny, nz). */
  tri(a: number, b: number, c: number, nx: number, ny: number, nz: number): void {
    const p = this.pos;
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    const d = (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz;
    if (d >= 0) this.idx.push(a, b, c);
    else this.idx.push(a, c, b);
  }
  quadIdx(a: number, b: number, c: number, d: number, nx: number, ny: number, nz: number): void {
    this.tri(a, b, c, nx, ny, nz);
    this.tri(a, c, d, nx, ny, nz);
  }
  /** Planar quad with explicit corners (world), p0..p3 in order, uv per corner. */
  quad(
    p0: Vector3, p1: Vector3, p2: Vector3, p3: Vector3, n: Vector3, s: Style, uv?: [number, number, number, number, number, number, number, number],
    glows?: [number, number, number, number],
  ): void {
    const u = uv ?? [0, 0, 1, 0, 1, 1, 0, 1];
    const a = this.vertex(p0.x, p0.y, p0.z, n.x, n.y, n.z, u[0], u[1], s);
    const b = this.vertex(p1.x, p1.y, p1.z, n.x, n.y, n.z, u[2], u[3], s);
    const c = this.vertex(p2.x, p2.y, p2.z, n.x, n.y, n.z, u[4], u[5], s);
    const d = this.vertex(p3.x, p3.y, p3.z, n.x, n.y, n.z, u[6], u[7], s);
    if (glows) {
      this.srf[a * 3] = glows[0];
      this.srf[b * 3] = glows[1];
      this.srf[c * 3] = glows[2];
      this.srf[d * 3] = glows[3];
    }
    this.quadIdx(a, b, c, d, n.x, n.y, n.z);
  }
  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.setAttribute('aSurf', new BufferAttribute(new Float32Array(this.srf), 3));
    g.setIndex(new BufferAttribute(this.count > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx), 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

export type Face = '+a' | '-a' | '+b' | '-b' | '+c' | '-c';

const _p = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];

export class Frame {
  readonly o = new Vector3();
  readonly t = new Vector3();
  readonly n = new Vector3();
  readonly u = new Vector3();
  constructor(o?: Vector3, t?: Vector3, n?: Vector3, u?: Vector3) {
    if (o) this.o.copy(o);
    if (t) this.t.copy(t);
    if (n) this.n.copy(n);
    if (u) this.u.copy(u);
  }
  /** Frame moved by local (a, b, c). */
  at(a: number, b: number, c: number): Frame {
    const f = new Frame(this.o, this.t, this.n, this.u);
    f.o.addScaledVector(this.t, a).addScaledVector(this.n, b).addScaledVector(this.u, c);
    return f;
  }
  /** Same origin, rotated about the up axis by `yaw` (radians; positive turns a towards b). */
  rotated(yaw: number): Frame {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const f = new Frame(this.o, this.t, this.n, this.u);
    f.t.copy(this.t).multiplyScalar(c).addScaledVector(this.n, s);
    f.n.copy(this.n).multiplyScalar(c).addScaledVector(this.t, -s);
    return f;
  }
  w(a: number, b: number, c: number, out: Vector3): Vector3 {
    return out.copy(this.o).addScaledVector(this.t, a).addScaledVector(this.n, b).addScaledVector(this.u, c);
  }
}

/**
 * Axis-aligned (in the frame) box. `uv` gives a texture rectangle for a face, as seen from outside (right-handed
 * viewer, v up); faces without one get uv 0. `skip` omits faces (e.g. the bottom).
 */
export function box(
  M: Mesher, F: Frame, S: Style, a0: number, a1: number, b0: number, b1: number, c0: number, c1: number,
  uv?: Partial<Record<Face, Rect>>, skip?: Face[],
): void {
  const corners: Record<Face, [V3, V3, V3, V3]> = {
    '+a': [[a1, b1, c0], [a1, b0, c0], [a1, b0, c1], [a1, b1, c1]],
    '-a': [[a0, b0, c0], [a0, b1, c0], [a0, b1, c1], [a0, b0, c1]],
    '+b': [[a0, b1, c0], [a1, b1, c0], [a1, b1, c1], [a0, b1, c1]],
    '-b': [[a1, b0, c0], [a0, b0, c0], [a0, b0, c1], [a1, b0, c1]],
    '+c': [[a0, b0, c1], [a0, b1, c1], [a1, b1, c1], [a1, b0, c1]],
    '-c': [[a0, b1, c0], [a0, b0, c0], [a1, b0, c0], [a1, b1, c0]],
  };
  const nrm: Record<Face, Vector3> = {
    '+a': F.t, '-a': new Vector3().copy(F.t).negate(), '+b': F.n, '-b': new Vector3().copy(F.n).negate(), '+c': F.u, '-c': new Vector3().copy(F.u).negate(),
  };
  for (const f of ['+a', '-a', '+b', '-b', '+c', '-c'] as Face[]) {
    if (skip?.includes(f)) continue;
    const cs = corners[f];
    for (let i = 0; i < 4; i++) F.w(cs[i][0], cs[i][1], cs[i][2], _p[i]);
    const r = uv?.[f];
    M.quad(_p[0], _p[1], _p[2], _p[3], nrm[f], S, r ? [r.u0, r.v0, r.u1, r.v0, r.u1, r.v1, r.u0, r.v1] : undefined);
  }
}

/** Quad from four local points (a,b,c) with an explicit local normal and optional uv corners. */
export function quadL(M: Mesher, F: Frame, S: Style, p0: V3, p1: V3, p2: V3, p3: V3, nl: V3, uv?: [number, number, number, number, number, number, number, number]): void {
  for (const [i, p] of [p0, p1, p2, p3].entries()) F.w(p[0], p[1], p[2], _p[i]);
  const n = new Vector3().copy(F.t).multiplyScalar(nl[0]).addScaledVector(F.n, nl[1]).addScaledVector(F.u, nl[2]).normalize();
  M.quad(_p[0], _p[1], _p[2], _p[3], n, S, uv);
}

const _d = new Vector3();
const _e1 = new Vector3();
const _e2 = new Vector3();
const _q0 = new Vector3();
const _q1 = new Vector3();

/**
 * Cylinder (or cone frustum) between two local points. `uv`: rectangle wrapped once around (u) and along (v).
 * `caps`: 0 none, 1 start, 2 end, 3 both.
 */
export function cyl(
  M: Mesher, F: Frame, S: Style, p0: V3, p1: V3, r0: number, r1: number, segs: number, caps = 3, uv?: Rect,
): void {
  F.w(p0[0], p0[1], p0[2], _q0);
  F.w(p1[0], p1[1], p1[2], _q1);
  _d.copy(_q1).sub(_q0);
  const len = _d.length();
  if (len < 1e-6) return;
  _d.divideScalar(len);
  // perpendicular basis
  _e1.set(1, 0, 0);
  if (Math.abs(_d.x) > 0.9) _e1.set(0, 0, 1);
  _e2.crossVectors(_d, _e1).normalize();
  _e1.crossVectors(_e2, _d).normalize();
  const slope = (r0 - r1) / len;
  const base = M.count;
  for (let i = 0; i <= segs; i++) {
    const th = (i / segs) * Math.PI * 2;
    const cx = Math.cos(th), sx = Math.sin(th);
    const rx = _e1.x * cx + _e2.x * sx, ry = _e1.y * cx + _e2.y * sx, rz = _e1.z * cx + _e2.z * sx;
    let nx = rx + _d.x * slope, ny = ry + _d.y * slope, nz = rz + _d.z * slope;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    const u = uv ? uv.u0 + (uv.u1 - uv.u0) * (i / segs) : 0;
    M.vertex(_q0.x + rx * r0, _q0.y + ry * r0, _q0.z + rz * r0, nx, ny, nz, u, uv ? uv.v0 : 0, S);
    M.vertex(_q1.x + rx * r1, _q1.y + ry * r1, _q1.z + rz * r1, nx, ny, nz, u, uv ? uv.v1 : 0, S);
  }
  for (let i = 0; i < segs; i++) {
    const a = base + i * 2;
    const nx = M.nor[a * 3], ny = M.nor[a * 3 + 1], nz = M.nor[a * 3 + 2];
    M.tri(a, a + 2, a + 3, nx, ny, nz);
    M.tri(a, a + 3, a + 1, nx, ny, nz);
  }
  const cap = (centre: Vector3, r: number, sign: number) => {
    const nx = _d.x * sign, ny = _d.y * sign, nz = _d.z * sign;
    const c0 = M.vertex(centre.x, centre.y, centre.z, nx, ny, nz, uv ? (uv.u0 + uv.u1) / 2 : 0, uv ? (uv.v0 + uv.v1) / 2 : 0, S);
    const ring: number[] = [];
    for (let i = 0; i <= segs; i++) {
      const th = (i / segs) * Math.PI * 2;
      const cx = Math.cos(th), sx = Math.sin(th);
      ring.push(M.vertex(centre.x + (_e1.x * cx + _e2.x * sx) * r, centre.y + (_e1.y * cx + _e2.y * sx) * r, centre.z + (_e1.z * cx + _e2.z * sx) * r, nx, ny, nz, uv ? (uv.u0 + uv.u1) / 2 : 0, uv ? (uv.v0 + uv.v1) / 2 : 0, S));
    }
    for (let i = 0; i < segs; i++) M.tri(c0, ring[i], ring[i + 1], nx, ny, nz);
  };
  if (caps & 1) cap(_q0.clone(), r0, -1);
  if (caps & 2) cap(_q1.clone(), r1, 1);
}

/** Polyline tube of constant radius through local points (separate cylinders, rounded joints by overlap). */
export function tube(M: Mesher, F: Frame, S: Style, pts: V3[], r: number, segs: number): void {
  for (let i = 0; i + 1 < pts.length; i++) cyl(M, F, S, pts[i], pts[i + 1], r, r, segs, i === 0 ? 1 : i === pts.length - 2 ? 2 : 0);
}

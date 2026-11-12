/**
 * Compact growable mesh builder shared by the shell (far LOD) and façade (near LOD) generators.
 *
 * Vertex layout (40-42 bytes):
 *   position f32x3 · normal i8x4 (normalized) · uv f32x2 (metres, meaning depends on the material)
 *   aCol u8x4 (sRGB albedo tint, a = ageing amount) · aM u8x4 (material id, building seed, flags, window hash)
 *   aW u8x4 / aW2 u8x4 (window grid or per-material parameters, see material.ts) · aTile u16 (shell only)
 *
 * Everything is in world coordinates. A "wall frame" maps (u along the wall, y world height, d outward) to world.
 */
import { BufferAttribute, BufferGeometry, Box3, Sphere, Vector3 } from 'three';

export const MAT = {
  // walls (< 16 can carry painted windows)
  BRICK: 0,
  STONE: 1, // Mosan blue limestone ("pierre bleue", petit granit)
  LIME: 2, // cream limestone ashlar
  RENDER: 3,
  CONCRETE: 4,
  CURTAIN: 5, // glass curtain wall
  CLAD: 6, // ribbed metal cladding
  BOARD: 7, // white contemporary cladding boards
  // roofs
  SLATE: 16,
  TILE: 17,
  ZINC: 18,
  BITUMEN: 19,
  COPPER: 20,
  // details
  PAINT: 32, // painted wood/metal (frames, doors, fascias, cornices)
  IRON: 33, // dark wrought iron (railings)
  GLASS: 34, // window glass, interior mapped
  SHOP: 35, // shop window, interior mapped
  SIGN: 36, // shop sign text (atlas)
  AWNING: 37,
  METAL: 38, // zinc pipes, machinery
} as const;

/** Flags (aM.z). */
export const FL = {
  REPLACE: 1, // shell wall replaced by the near-LOD façade when its tile is detailed
  WINDOWS: 2, // paint windows procedurally (shell)
  SHOPGF: 4, // painted shop ground floor
  OFFICE: 8, // lighting behaviour of offices
  NOAGE: 16,
  LIT: 32, // illuminated sign / always-lit element
  VACANT: 64,
} as const;

export interface WallFrame {
  ox: number;
  oz: number;
  /** Tangent (u axis, to the right of a viewer facing the wall) and outward normal, unit, in xz. */
  tx: number;
  tz: number;
  nx: number;
  nz: number;
}

export function frameFromNormal(ox: number, oz: number, nx: number, nz: number): WallFrame {
  return { ox, oz, tx: nz, tz: -nx, nx, nz };
}

export class Mesher {
  pos: Float32Array;
  nrm: Int8Array;
  uv: Float32Array;
  col: Uint8Array;
  m: Uint8Array;
  w: Uint8Array;
  w2: Uint8Array;
  tile: Uint16Array | null;
  idx: Uint32Array;
  nv = 0;
  ni = 0;
  // pen state
  c = [200, 200, 200, 128];
  mm = [0, 0, 0, 0];
  ww = [0, 0, 0, 0];
  ww2 = [0, 0, 0, 0];
  tileIdx = 0;

  constructor(withTile: boolean, cap = 4096) {
    this.pos = new Float32Array(cap * 3);
    this.nrm = new Int8Array(cap * 4);
    this.uv = new Float32Array(cap * 2);
    this.col = new Uint8Array(cap * 4);
    this.m = new Uint8Array(cap * 4);
    this.w = new Uint8Array(cap * 4);
    this.w2 = new Uint8Array(cap * 4);
    this.tile = withTile ? new Uint16Array(cap) : null;
    this.idx = new Uint32Array(cap * 2);
  }

  private grow(nv: number, ni: number): void {
    const cap = this.pos.length / 3;
    if (this.nv + nv > cap) {
      const nc = Math.max(cap * 2, this.nv + nv + 1024);
      const g = <T extends Float32Array | Int8Array | Uint8Array | Uint16Array>(a: T, k: number, C: new (n: number) => T): T => {
        const b = new C(nc * k);
        b.set(a);
        return b;
      };
      this.pos = g(this.pos, 3, Float32Array);
      this.nrm = g(this.nrm, 4, Int8Array);
      this.uv = g(this.uv, 2, Float32Array);
      this.col = g(this.col, 4, Uint8Array);
      this.m = g(this.m, 4, Uint8Array);
      this.w = g(this.w, 4, Uint8Array);
      this.w2 = g(this.w2, 4, Uint8Array);
      if (this.tile) this.tile = g(this.tile, 1, Uint16Array);
    }
    if (this.ni + ni > this.idx.length) {
      const b = new Uint32Array(Math.max(this.idx.length * 2, this.ni + ni + 4096));
      b.set(this.idx);
      this.idx = b;
    }
  }

  // ───── pen ─────
  /** sRGB colour 0..1 and ageing 0..1. */
  color(r: number, g: number, b: number, age = 0.5): this {
    this.c[0] = clamp255(r * 255);
    this.c[1] = clamp255(g * 255);
    this.c[2] = clamp255(b * 255);
    this.c[3] = clamp255(age * 255);
    return this;
  }
  colorArr(c: readonly number[], age = 0.5): this {
    return this.color(c[0], c[1], c[2], age);
  }
  mat(id: number, seed: number, flags = 0, whash = 0): this {
    this.mm[0] = id;
    this.mm[1] = seed & 255;
    this.mm[2] = flags & 255;
    this.mm[3] = whash & 255;
    return this;
  }
  flags(f: number): this {
    this.mm[2] = f & 255;
    return this;
  }
  win(a: number, b: number, c: number, d: number): this {
    this.ww[0] = clamp255(a);
    this.ww[1] = clamp255(b);
    this.ww[2] = clamp255(c);
    this.ww[3] = clamp255(d);
    return this;
  }
  win2(a: number, b: number, c: number, d: number): this {
    this.ww2[0] = clamp255(a);
    this.ww2[1] = clamp255(b);
    this.ww2[2] = clamp255(c);
    this.ww2[3] = clamp255(d);
    return this;
  }

  // ───── raw ─────
  v(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, w: number): number {
    if (this.nv + 1 > this.pos.length / 3) this.grow(1, 0);
    const i = this.nv++;
    this.pos[i * 3] = x;
    this.pos[i * 3 + 1] = y;
    this.pos[i * 3 + 2] = z;
    this.nrm[i * 4] = Math.round(nx * 127);
    this.nrm[i * 4 + 1] = Math.round(ny * 127);
    this.nrm[i * 4 + 2] = Math.round(nz * 127);
    this.uv[i * 2] = u;
    this.uv[i * 2 + 1] = w;
    const c = this.c, m = this.mm, a = this.ww, b = this.ww2;
    for (let k = 0; k < 4; k++) {
      this.col[i * 4 + k] = c[k];
      this.m[i * 4 + k] = m[k];
      this.w[i * 4 + k] = a[k];
      this.w2[i * 4 + k] = b[k];
    }
    if (this.tile) this.tile[i] = this.tileIdx;
    return i;
  }
  tri(a: number, b: number, c: number): void {
    if (this.ni + 3 > this.idx.length) this.grow(0, 3);
    this.idx[this.ni++] = a;
    this.idx[this.ni++] = b;
    this.idx[this.ni++] = c;
  }
  /** Quad a-b-c-d given counter-clockwise as seen from the front. */
  quad(a: number, b: number, c: number, d: number): void {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }
  /** Triangle wound so its geometric normal agrees with (nx, ny, nz). */
  triN(a: number, b: number, c: number, nx: number, ny: number, nz: number): void {
    const p = this.pos;
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    const d = (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz;
    if (d >= 0) this.tri(a, b, c);
    else this.tri(a, c, b);
  }

  // ───── wall-frame primitives ─────
  /** World point of frame coordinates. */
  fx(f: WallFrame, u: number, d: number): number {
    return f.ox + f.tx * u + f.nx * d;
  }
  fz(f: WallFrame, u: number, d: number): number {
    return f.oz + f.tz * u + f.nz * d;
  }

  /** Rectangle in the wall plane at depth d facing outward (+N). uv = (u, y - vRef). */
  fquad(f: WallFrame, u0: number, u1: number, y0: number, y1: number, d: number, vRef = 0): void {
    const a = this.v(this.fx(f, u0, d), y0, this.fz(f, u0, d), f.nx, 0, f.nz, u0, y0 - vRef);
    const b = this.v(this.fx(f, u1, d), y0, this.fz(f, u1, d), f.nx, 0, f.nz, u1, y0 - vRef);
    const c = this.v(this.fx(f, u1, d), y1, this.fz(f, u1, d), f.nx, 0, f.nz, u1, y1 - vRef);
    const e = this.v(this.fx(f, u0, d), y1, this.fz(f, u0, d), f.nx, 0, f.nz, u0, y1 - vRef);
    this.triN(a, b, c, f.nx, 0, f.nz);
    this.triN(a, c, e, f.nx, 0, f.nz);
  }

  /**
   * Axis-aligned box in a wall frame: u ∈ [u0,u1], y ∈ [y0,y1], d ∈ [d0,d1] (d outward).
   * faces bitmask: 1 front(+N) 2 top 4 bottom 8 left(-T) 16 right(+T) 32 back(-N). uv auto (metres).
   */
  fbox(f: WallFrame, u0: number, u1: number, y0: number, y1: number, d0: number, d1: number, faces = 31): void {
    const P = (u: number, y: number, d: number, nx: number, ny: number, nz: number, uu: number, vv: number) =>
      this.v(this.fx(f, u, d), y, this.fz(f, u, d), nx, ny, nz, uu, vv);
    const N = [f.nx, 0, f.nz], T = [f.tx, 0, f.tz];
    if (faces & 1) {
      const a = P(u0, y0, d1, N[0], 0, N[2], u0, y0), b = P(u1, y0, d1, N[0], 0, N[2], u1, y0);
      const c = P(u1, y1, d1, N[0], 0, N[2], u1, y1), e = P(u0, y1, d1, N[0], 0, N[2], u0, y1);
      this.triN(a, b, c, N[0], 0, N[2]);
      this.triN(a, c, e, N[0], 0, N[2]);
    }
    if (faces & 32) {
      const a = P(u0, y0, d0, -N[0], 0, -N[2], -u0, y0), b = P(u1, y0, d0, -N[0], 0, -N[2], -u1, y0);
      const c = P(u1, y1, d0, -N[0], 0, -N[2], -u1, y1), e = P(u0, y1, d0, -N[0], 0, -N[2], -u0, y1);
      this.triN(a, b, c, -N[0], 0, -N[2]);
      this.triN(a, c, e, -N[0], 0, -N[2]);
    }
    if (faces & 2) {
      const a = P(u0, y1, d0, 0, 1, 0, u0, d0), b = P(u1, y1, d0, 0, 1, 0, u1, d0);
      const c = P(u1, y1, d1, 0, 1, 0, u1, d1), e = P(u0, y1, d1, 0, 1, 0, u0, d1);
      this.triN(a, b, c, 0, 1, 0);
      this.triN(a, c, e, 0, 1, 0);
    }
    if (faces & 4) {
      const a = P(u0, y0, d0, 0, -1, 0, u0, d0), b = P(u1, y0, d0, 0, -1, 0, u1, d0);
      const c = P(u1, y0, d1, 0, -1, 0, u1, d1), e = P(u0, y0, d1, 0, -1, 0, u0, d1);
      this.triN(a, b, c, 0, -1, 0);
      this.triN(a, c, e, 0, -1, 0);
    }
    if (faces & 8) {
      const a = P(u0, y0, d0, -T[0], 0, -T[2], -d0, y0), b = P(u0, y0, d1, -T[0], 0, -T[2], -d1, y0);
      const c = P(u0, y1, d1, -T[0], 0, -T[2], -d1, y1), e = P(u0, y1, d0, -T[0], 0, -T[2], -d0, y1);
      this.triN(a, b, c, -T[0], 0, -T[2]);
      this.triN(a, c, e, -T[0], 0, -T[2]);
    }
    if (faces & 16) {
      const a = P(u1, y0, d0, T[0], 0, T[2], d0, y0), b = P(u1, y0, d1, T[0], 0, T[2], d1, y0);
      const c = P(u1, y1, d1, T[0], 0, T[2], d1, y1), e = P(u1, y1, d0, T[0], 0, T[2], d0, y1);
      this.triN(a, b, c, T[0], 0, T[2]);
      this.triN(a, c, e, T[0], 0, T[2]);
    }
  }

  /**
   * Extrude a 2D profile [(d, y)...] (open polyline, from the wall outward and back) along u ∈ [u0,u1].
   * Flat shaded segments; ends capped with a fan when `caps`.
   */
  fprofile(f: WallFrame, u0: number, u1: number, prof: readonly number[], yBase: number, caps = true): void {
    const n = prof.length / 2;
    for (let i = 0; i + 1 < n; i++) {
      const d0 = prof[i * 2], y0 = yBase + prof[i * 2 + 1], d1 = prof[i * 2 + 2], y1 = yBase + prof[i * 2 + 3];
      // segment normal in (d,y): perpendicular to (dd, dy), pointing outward/up
      let sd = y1 - y0, sy = -(d1 - d0);
      const l = Math.hypot(sd, sy) || 1;
      sd /= l;
      sy /= l;
      if (sd * 0.7 + sy * 0.3 < 0 && Math.abs(sd) + Math.abs(sy) > 0) {
        sd = -sd;
        sy = -sy;
      }
      const nx = f.nx * sd, nz = f.nz * sd;
      const ua = 0;
      const a = this.v(this.fx(f, u0, d0), y0, this.fz(f, u0, d0), nx, sy, nz, u0, y0 + d0 + ua);
      const b = this.v(this.fx(f, u1, d0), y0, this.fz(f, u1, d0), nx, sy, nz, u1, y0 + d0);
      const c = this.v(this.fx(f, u1, d1), y1, this.fz(f, u1, d1), nx, sy, nz, u1, y1 + d1);
      const e = this.v(this.fx(f, u0, d1), y1, this.fz(f, u0, d1), nx, sy, nz, u0, y1 + d1);
      this.triN(a, b, c, nx, sy, nz);
      this.triN(a, c, e, nx, sy, nz);
    }
    if (!caps) return;
    for (const [u, s] of [[u0, -1], [u1, 1]] as const) {
      const base = this.nv;
      for (let i = 0; i < n; i++) {
        const d = prof[i * 2], y = yBase + prof[i * 2 + 1];
        this.v(this.fx(f, u, d), y, this.fz(f, u, d), f.tx * s, 0, f.tz * s, d * s, y);
      }
      // fan from the wall-side points (profile starts and ends at d≈0)
      for (let i = 1; i + 1 < n; i++) this.triN(base, base + i, base + i + 1, f.tx * s, 0, f.tz * s);
    }
  }

  get empty(): boolean {
    return this.ni === 0;
  }

  geometry(): BufferGeometry {
    const nv = this.nv;
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(this.pos.slice(0, nv * 3), 3));
    g.setAttribute('normal', new BufferAttribute(this.nrm.slice(0, nv * 4), 4, true));
    g.setAttribute('aUv', new BufferAttribute(this.uv.slice(0, nv * 2), 2));
    g.setAttribute('aCol', new BufferAttribute(this.col.slice(0, nv * 4), 4, true));
    g.setAttribute('aM', new BufferAttribute(this.m.slice(0, nv * 4), 4, false));
    g.setAttribute('aW', new BufferAttribute(this.w.slice(0, nv * 4), 4, false));
    g.setAttribute('aW2', new BufferAttribute(this.w2.slice(0, nv * 4), 4, false));
    if (this.tile) g.setAttribute('aTile', new BufferAttribute(this.tile.slice(0, nv), 1, false));
    g.setIndex(new BufferAttribute(nv > 65535 ? this.idx.slice(0, this.ni) : Uint16Array.from(this.idx.subarray(0, this.ni)), 1));
    g.boundingBox = new Box3();
    g.boundingBox.setFromBufferAttribute(g.getAttribute('position') as BufferAttribute);
    g.boundingSphere = g.boundingBox.getBoundingSphere(new Sphere(new Vector3(), 0));
    return g;
  }
}

function clamp255(x: number): number {
  return x < 0 ? 0 : x > 255 ? 255 : Math.round(x);
}

/**
 * The piecewise-linear ground surface PL(x, z) every ground vertex lies on (see format.ts).
 * Lattice heights are `ground.heightAt` sampled on a per-block cell size (fine / medium / far), computed lazily and
 * cached. Points on the boundary of a coarser neighbouring block are forced onto that block's edge so that blocks of
 * different resolution meet without cracks. Each cell is split along its (x0, z0)–(x0 + c, z0 + c) diagonal.
 */
import type { GroundModel } from '../../../world/ground.ts';
import { BLOCK } from './format.ts';

export interface LatticeSizes { near: number; fine: number; medium: number; far: number }

export class Lattice {
  readonly x0: number;
  readonly z0: number;
  readonly cols: number;
  readonly rows: number;
  private readonly kinds: Uint8Array;
  private readonly sizeOfKind: number[];
  private readonly grids = new Map<number, { data: Float32Array; nx: number; nz: number }>();
  rawCalls = 0;
  private readonly ground: GroundModel;

  constructor(
    ground: GroundModel,
    blocks: { x0: number; z0: number; cols: number; rows: number },
    kinds: Uint8Array,
    sizes: LatticeSizes,
  ) {
    this.ground = ground;
    this.x0 = blocks.x0;
    this.z0 = blocks.z0;
    this.cols = blocks.cols;
    this.rows = blocks.rows;
    this.kinds = kinds;
    this.sizeOfKind = [sizes.far, sizes.medium, sizes.fine, sizes.medium, sizes.near];
  }

  /** Cell size of block (bi, bj); outside the grid: the far size. */
  cellOfBlock(bi: number, bj: number): number {
    if (bi < 0 || bj < 0 || bi >= this.cols || bj >= this.rows) return this.sizeOfKind[0];
    return this.sizeOfKind[this.kinds[bj * this.cols + bi]];
  }
  kindOfBlock(bi: number, bj: number): number {
    if (bi < 0 || bj < 0 || bi >= this.cols || bj >= this.rows) return 0;
    return this.kinds[bj * this.cols + bi];
  }

  private grid(c: number) {
    let g = this.grids.get(c);
    if (!g) {
      const nx = Math.round((this.cols * BLOCK) / c) + 1;
      const nz = Math.round((this.rows * BLOCK) / c) + 1;
      g = { data: new Float32Array(nx * nz).fill(NaN), nx, nz };
      this.grids.set(c, g);
    }
    return g;
  }

  /** Lattice height at integer lattice coordinates (i, j) of cell size c. */
  H(c: number, i: number, j: number): number {
    const g = this.grid(c);
    const ii = i < 0 ? 0 : i >= g.nx ? g.nx - 1 : i;
    const jj = j < 0 ? 0 : j >= g.nz ? g.nz - 1 : j;
    const k = jj * g.nx + ii;
    const v = g.data[k];
    if (v === v) return v;
    const h = this.compute(c, ii, jj);
    g.data[k] = h;
    return h;
  }

  private compute(c: number, i: number, j: number): number {
    const px = i * c, pz = j * c; // relative to the grid origin
    const bi = Math.floor(px / BLOCK), bj = Math.floor(pz / BLOCK);
    const onX = px % BLOCK === 0, onZ = pz % BLOCK === 0;
    let cmax = this.cellOfBlock(bi, bj);
    if (onX) cmax = Math.max(cmax, this.cellOfBlock(bi - 1, bj));
    if (onZ) cmax = Math.max(cmax, this.cellOfBlock(bi, bj - 1));
    if (onX && onZ) cmax = Math.max(cmax, this.cellOfBlock(bi - 1, bj - 1));
    if (cmax <= c) {
      this.rawCalls++;
      return this.ground.heightAt(this.x0 + px, this.z0 + pz);
    }
    const ix = px / cmax, iz = pz / cmax;
    const fx = Math.floor(ix + 1e-9), fz = Math.floor(iz + 1e-9);
    const ax = ix - fx, az = iz - fz;
    if (ax < 1e-9 && az < 1e-9) return this.H(cmax, fx, fz);
    if (ax < 1e-9) return this.H(cmax, fx, fz) * (1 - az) + this.H(cmax, fx, fz + 1) * az;
    if (az < 1e-9) return this.H(cmax, fx, fz) * (1 - ax) + this.H(cmax, fx + 1, fz) * ax;
    // not on a coarse line (cannot happen for a valid block layout): fall back to the raw height
    this.rawCalls++;
    return this.ground.heightAt(this.x0 + px, this.z0 + pz);
  }

  /** PL(x, z). */
  heightAt(x: number, z: number): number {
    const rx = x - this.x0, rz = z - this.z0;
    let bi = Math.floor(rx / BLOCK), bj = Math.floor(rz / BLOCK);
    if (bi < 0) bi = 0; else if (bi >= this.cols) bi = this.cols - 1;
    if (bj < 0) bj = 0; else if (bj >= this.rows) bj = this.rows - 1;
    const c = this.cellOfBlock(bi, bj);
    const n = BLOCK / c;
    let fx = (rx - bi * BLOCK) / c, fz = (rz - bj * BLOCK) / c;
    // outside the grid: extend the edge cells linearly (clamped)
    let ci = Math.floor(fx), cj = Math.floor(fz);
    if (ci < 0) ci = 0; else if (ci >= n) ci = n - 1;
    if (cj < 0) cj = 0; else if (cj >= n) cj = n - 1;
    let u = fx - ci, v = fz - cj;
    if (u < 0) u = 0; else if (u > 1) u = 1;
    if (v < 0) v = 0; else if (v > 1) v = 1;
    void fx; void fz;
    const gi = bi * n + ci, gj = bj * n + cj;
    const h00 = this.H(c, gi, gj), h11 = this.H(c, gi + 1, gj + 1);
    if (u >= v) {
      const h10 = this.H(c, gi + 1, gj);
      return h00 + u * (h10 - h00) + v * (h11 - h10);
    }
    const h01 = this.H(c, gi, gj + 1);
    return h00 + v * (h01 - h00) + u * (h11 - h01);
  }

  private readonly ngrids = new Map<number, Float32Array>();
  /** Cached lattice-point slope (dh/dx, dh/dz) by central differences at cell size c. */
  private slope(c: number, i: number, j: number, out: number[], o: number): void {
    const g = this.grid(c);
    let ng = this.ngrids.get(c);
    if (!ng) {
      ng = new Float32Array(g.nx * g.nz * 2).fill(NaN);
      this.ngrids.set(c, ng);
    }
    const ii = i < 0 ? 0 : i >= g.nx ? g.nx - 1 : i;
    const jj = j < 0 ? 0 : j >= g.nz ? g.nz - 1 : j;
    const k = (jj * g.nx + ii) * 2;
    if (ng[k] !== ng[k]) {
      ng[k] = (this.H(c, ii + 1, jj) - this.H(c, ii - 1, jj)) / (2 * c);
      ng[k + 1] = (this.H(c, ii, jj + 1) - this.H(c, ii, jj - 1)) / (2 * c);
    }
    out[o] = ng[k];
    out[o + 1] = ng[k + 1];
  }
  private readonly sl = [0, 0, 0, 0, 0, 0, 0, 0];

  /** Smooth unit normal: bilinear blend of the cached lattice-point slopes of the cell containing (x, z). */
  normalAt(x: number, z: number, out: Float32Array, o: number): void {
    const rx = x - this.x0, rz = z - this.z0;
    let bi = Math.floor(rx / BLOCK), bj = Math.floor(rz / BLOCK);
    if (bi < 0) bi = 0; else if (bi >= this.cols) bi = this.cols - 1;
    if (bj < 0) bj = 0; else if (bj >= this.rows) bj = this.rows - 1;
    const c = this.cellOfBlock(bi, bj);
    const n = BLOCK / c;
    let ci = Math.floor((rx - bi * BLOCK) / c), cj = Math.floor((rz - bj * BLOCK) / c);
    if (ci < 0) ci = 0; else if (ci >= n) ci = n - 1;
    if (cj < 0) cj = 0; else if (cj >= n) cj = n - 1;
    let u = (rx - bi * BLOCK) / c - ci, v = (rz - bj * BLOCK) / c - cj;
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    v = v < 0 ? 0 : v > 1 ? 1 : v;
    const gi = bi * n + ci, gj = bj * n + cj;
    const s = this.sl;
    this.slope(c, gi, gj, s, 0);
    this.slope(c, gi + 1, gj, s, 2);
    this.slope(c, gi, gj + 1, s, 4);
    this.slope(c, gi + 1, gj + 1, s, 6);
    const sx = (s[0] * (1 - u) + s[2] * u) * (1 - v) + (s[4] * (1 - u) + s[6] * u) * v;
    const sz = (s[1] * (1 - u) + s[3] * u) * (1 - v) + (s[5] * (1 - u) + s[7] * u) * v;
    const inv = 1 / Math.sqrt(sx * sx + 1 + sz * sz);
    out[o] = -sx * inv;
    out[o + 1] = inv;
    out[o + 2] = -sz * inv;
  }
}

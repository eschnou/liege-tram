/** Spatial indices. `StaticGrid` for build-time geometry, `DynGrid` for per-tick agent positions (allocation-free). */

/** Static point/object grid: ids are inserted once, queried by disc. */
export class StaticGrid {
  readonly cell: number;
  private readonly map = new Map<number, number[]>();
  constructor(cell: number) {
    this.cell = cell;
  }
  private key(ix: number, iz: number): number {
    return (ix + 32768) * 65536 + (iz + 32768);
  }
  insert(id: number, x: number, z: number): void {
    const k = this.key(Math.floor(x / this.cell), Math.floor(z / this.cell));
    let l = this.map.get(k);
    if (l === undefined) this.map.set(k, (l = []));
    l.push(id);
  }
  insertBox(id: number, x0: number, z0: number, x1: number, z1: number): void {
    const c = this.cell;
    const ix0 = Math.floor(Math.min(x0, x1) / c);
    const ix1 = Math.floor(Math.max(x0, x1) / c);
    const iz0 = Math.floor(Math.min(z0, z1) / c);
    const iz1 = Math.floor(Math.max(z0, z1) / c);
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const k = this.key(ix, iz);
        let l = this.map.get(k);
        if (l === undefined) this.map.set(k, (l = []));
        if (l[l.length - 1] !== id) l.push(id);
      }
    }
  }
  /** Calls fn(id) for every id stored in cells overlapping the square [x-r,x+r]x[z-r,z+r] (ids may repeat across cells). */
  query(x: number, z: number, r: number, fn: (id: number) => void): void {
    const c = this.cell;
    const ix0 = Math.floor((x - r) / c);
    const ix1 = Math.floor((x + r) / c);
    const iz0 = Math.floor((z - r) / c);
    const iz1 = Math.floor((z + r) / c);
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const l = this.map.get(this.key(ix, iz));
        if (l !== undefined) for (let i = 0; i < l.length; i++) fn(l[i]);
      }
    }
  }
  cellList(ix: number, iz: number): number[] | undefined {
    return this.map.get(this.key(ix, iz));
  }
}

/** Per-tick grid of moving agents (linked cells in a fixed hash table, no allocation after construction). */
export class DynGrid {
  private readonly head: Int32Array;
  private readonly next: Int32Array;
  private readonly mask: number;
  private readonly inv: number;
  private readonly xs: Float32Array;
  private readonly zs: Float32Array;
  n = 0;
  readonly cell: number;
  constructor(cell: number, capacity: number, bits = 11) {
    this.cell = cell;
    this.head = new Int32Array(1 << bits).fill(-1);
    this.mask = (1 << bits) - 1;
    this.next = new Int32Array(capacity);
    this.xs = new Float32Array(capacity);
    this.zs = new Float32Array(capacity);
    this.inv = 1 / cell;
  }
  clear(): void {
    this.head.fill(-1);
    this.n = 0;
  }
  private h(ix: number, iz: number): number {
    return (Math.imul(ix, 73856093) ^ Math.imul(iz, 19349663)) & this.mask;
  }
  /** Inserts agent `idx` (index in the caller's array) at (x,z). */
  add(idx: number, x: number, z: number): void {
    if (idx >= this.next.length) return;
    const h = this.h(Math.floor(x * this.inv), Math.floor(z * this.inv));
    this.next[idx] = this.head[h];
    this.head[h] = idx;
    this.xs[idx] = x;
    this.zs[idx] = z;
    this.n++;
  }
  /** Visits every agent whose stored position lies within r of (x,z). */
  query(x: number, z: number, r: number, fn: (idx: number) => void): void {
    const inv = this.inv;
    const ix0 = Math.floor((x - r) * inv);
    const ix1 = Math.floor((x + r) * inv);
    const iz0 = Math.floor((z - r) * inv);
    const iz1 = Math.floor((z + r) * inv);
    const r2 = r * r;
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        for (let i = this.head[this.h(ix, iz)]; i >= 0; i = this.next[i]) {
          const dx = this.xs[i] - x;
          const dz = this.zs[i] - z;
          if (dx * dx + dz * dz <= r2 && Math.floor(this.xs[i] * inv) === ix && Math.floor(this.zs[i] * inv) === iz) fn(i);
        }
      }
    }
  }
}

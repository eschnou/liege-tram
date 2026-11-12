/** Elevation access in the local frame (DTM / DSM through the LiDAR samplers). */
import type { Vec2 } from '../../src/core/contracts.ts';
import type { LocalFrame } from './geo.ts';
import { toLambert2008 } from './geo.ts';
import { LidarSampler } from './lidar.ts';

export class Elevation {
  readonly frame: LocalFrame;
  readonly dtm: LidarSampler;
  readonly dsm: LidarSampler;
  /** True when the Walloon services were reachable (heights measured). */
  lidar = true;

  constructor(frame: LocalFrame, concurrency = 12) {
    this.frame = frame;
    this.dtm = new LidarSampler('MNT', concurrency);
    this.dsm = new LidarSampler('MNS', concurrency);
  }

  toL08(p: Vec2): [number, number] {
    const ll = this.frame.toLatLon(p[0], p[1]);
    return toLambert2008(ll.lat, ll.lon);
  }

  async init(): Promise<void> {
    const o = this.toL08([0, 0]);
    const ok = (await this.dtm.probe(o[0], o[1])) && (await this.dsm.probe(o[0], o[1]));
    if (!ok) {
      console.warn('  !! Walloon LiDAR services unreachable: falling back to AWS terrarium (DTM only, no DSM)');
      this.lidar = false;
      this.dtm.fallback = true;
    }
  }

  /** Absolute DTM heights (m TAW) at local points; NaN where no data. */
  async ground(pts: Vec2[], label = ''): Promise<Float64Array> {
    return this.dtm.sample(pts.map((p) => this.toL08(p)), label);
  }

  /** Absolute DSM heights; all NaN when LiDAR is unavailable. */
  async surface(pts: Vec2[], label = ''): Promise<Float64Array> {
    if (!this.lidar) return new Float64Array(pts.length).fill(NaN);
    return this.dsm.sample(pts.map((p) => this.toL08(p)), label);
  }
}

/** Bilinear heightfield over a regular grid (used for cheap ground lookups). */
export class HeightGrid {
  readonly originX: number;
  readonly originZ: number;
  readonly cell: number;
  readonly cols: number;
  readonly rows: number;
  readonly h: Float32Array;
  constructor(originX: number, originZ: number, cell: number, cols: number, rows: number, h: Float32Array) {
    this.originX = originX;
    this.originZ = originZ;
    this.cell = cell;
    this.cols = cols;
    this.rows = rows;
    this.h = h;
  }
  at(x: number, z: number): number {
    const fx = Math.min(this.cols - 1.001, Math.max(0, (x - this.originX) / this.cell));
    const fz = Math.min(this.rows - 1.001, Math.max(0, (z - this.originZ) / this.cell));
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const u = fx - i;
    const v = fz - j;
    const g = (a: number, b: number) => this.h[b * this.cols + a];
    return (g(i, j) * (1 - u) + g(i + 1, j) * u) * (1 - v) + (g(i, j + 1) * (1 - u) + g(i + 1, j + 1) * u) * v;
  }
}

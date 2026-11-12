/**
 * Spatial index over all tram tracks (resampled every 2 m from the real `TrackPath`s). Used to find road/footway crossings,
 * pavement cut-outs, and "how far is this agent from rails".
 */
import type { ITrackPathEx } from '../track/path.ts';
import { StaticGrid } from './grid.ts';
import { hyp, segIntersect } from './geom.ts';
import * as G from './geom.ts';

export const GAUGE_HALF_WIDTH = 2.65 / 2;

export interface TrackGeom {
  readonly index: number;
  readonly id: string;
  readonly path: ITrackPathEx;
  readonly step: number;
  readonly n: number;
  readonly xs: Float64Array;
  readonly zs: Float64Array;
  readonly ys: Float64Array;
}

export interface TrackHit {
  track: number;
  s: number;
  dist: number;
  /** positive = left of the direction of travel */
  lateral: number;
  x: number;
  z: number;
}

export class TrackIndex {
  readonly tracks: TrackGeom[] = [];
  private readonly grid = new StaticGrid(24);
  private readonly hit: TrackHit = { track: -1, s: 0, dist: Infinity, lateral: 0, x: 0, z: 0 };

  constructor(paths: Iterable<ITrackPathEx>, step = 2) {
    for (const path of paths) {
      const n = Math.max(2, Math.ceil(path.length / step) + 1);
      const st = path.length / (n - 1);
      const xs = new Float64Array(n);
      const zs = new Float64Array(n);
      const ys = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const sp = path.sample(i * st);
        xs[i] = sp.pos[0];
        ys[i] = sp.pos[1];
        zs[i] = sp.pos[2];
      }
      const index = this.tracks.length;
      this.tracks.push({ index, id: path.id, path, step: st, n, xs, zs, ys });
      for (let i = 0; i < n - 1; i++) this.grid.insertBox(index * 1_000_000 + i, xs[i], zs[i], xs[i + 1], zs[i + 1]);
    }
  }

  trackByIndex(i: number): TrackGeom {
    return this.tracks[i];
  }

  /** Nearest track point within maxDist. Result object is reused. */
  nearest(x: number, z: number, maxDist: number): TrackHit | null {
    const h = this.hit;
    let best = maxDist * maxDist;
    let found = false;
    const grid = this.grid;
    const c = grid.cell;
    const ix0 = Math.floor((x - maxDist) / c);
    const ix1 = Math.floor((x + maxDist) / c);
    const iz0 = Math.floor((z - maxDist) / c);
    const iz1 = Math.floor((z + maxDist) / c);
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const list = grid.cellList(ix, iz);
        if (list === undefined) continue;
        for (let q = 0; q < list.length; q++) {
          const id = list[q];
          const ti = (id / 1_000_000) | 0;
          const i = id - ti * 1_000_000;
          const T = this.tracks[ti];
          const ax = T.xs[i];
          const az = T.zs[i];
          const dx = T.xs[i + 1] - ax;
          const dz = T.zs[i + 1] - az;
          const l2 = dx * dx + dz * dz;
          let t = l2 > 0 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const px = ax + dx * t;
          const pz = az + dz * t;
          const d2 = (px - x) * (px - x) + (pz - z) * (pz - z);
          if (d2 < best) {
            best = d2;
            found = true;
            h.track = ti;
            h.s = (i + t) * T.step;
            h.x = px;
            h.z = pz;
            const l = Math.sqrt(l2) || 1;
            // left normal = (tz, -tx)
            h.lateral = ((x - px) * dz - (z - pz) * dx) / l;
          }
        }
      }
    }
    if (!found) return null;
    h.dist = Math.sqrt(best);
    return h;
  }

  /** Visits every intersection of segment AB with any track polyline: fn(track, s, x, z, t, cosAngleBetween). */
  crossings(ax: number, az: number, bx: number, bz: number, fn: (track: number, s: number, x: number, z: number, t: number, cosA: number) => void): void {
    const mx = (ax + bx) / 2;
    const mz = (az + bz) / 2;
    const r = hyp(bx - ax, bz - az) / 2 + 1;
    const seen = new Set<number>();
    this.grid.query(mx, mz, r, (id) => {
      if (seen.has(id)) return;
      seen.add(id);
      const ti = Math.floor(id / 1_000_000);
      const i = id - ti * 1_000_000;
      const T = this.tracks[ti];
      const t = segIntersect(ax, az, bx, bz, T.xs[i], T.zs[i], T.xs[i + 1], T.zs[i + 1]);
      if (t < 0) return;
      const u = G.segU;
      const x = ax + (bx - ax) * t;
      const z = az + (bz - az) * t;
      const l1 = hyp(bx - ax, bz - az) || 1;
      const l2 = hyp(T.xs[i + 1] - T.xs[i], T.zs[i + 1] - T.zs[i]) || 1;
      const cosA = ((bx - ax) * (T.xs[i + 1] - T.xs[i]) + (bz - az) * (T.zs[i + 1] - T.zs[i])) / (l1 * l2);
      fn(ti, (i + u) * T.step, x, z, t, cosA);
    });
  }

  /** Distance from (x,z) to the nearest rail centreline, Infinity beyond `max`. */
  distance(x: number, z: number, max: number): number {
    const h = this.nearest(x, z, max);
    return h === null ? Infinity : h.dist;
  }
}

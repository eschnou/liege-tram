/**
 * Ground elevation: the single source of truth for the height of the earth at any (x, z).
 * Pure TypeScript (no three.js, no DOM): usable by the simulation core, by tests and by every render part.
 *
 *   heightAt(x, z) = T'(x, z) + w(d) * (H(x, z) - T'(x, z))
 *
 *   d   horizontal distance to the nearest track centreline (both tracks considered).
 *   T   the 20 m terrain grid (`terrain.bin`), bilinear, edge-clamped outside the grid (always finite).
 *   H   "corridor height": top-of-rail height interpolated along the tracks and between them.
 *       Within 6 m of a track it is an inverse-distance blend of the foot points on each track, so it is EXACTLY the
 *       rail height on a centreline (error < 0.1 mm) and varies smoothly between the two tracks. Beyond 16 m it is a
 *       Gaussian-weighted average (sigma 14 m) of all nearby track heights (a smooth field with no seams at the
 *       medial axes of tight curves); in between the two are cross-faded.
 *   w   1 within BLEND.full (12 m) of a track, 0 beyond BLEND.end (64 m), quintic smootherstep in between.
 *   T'  the terrain with construction pits removed: the 2021-22 LiDAR contains trenches up to 3.5 m deep along the
 *       route. Inside the blend zone terrain is not allowed to be more than `pitCap(d)` below H (soft maximum, so no
 *       crease); the cap grows with distance (0.5 m at 12 m, 2.0 m at 36 m) and the whole correction fades out
 *       between 36 m and 64 m, so real hillsides and river banks farther away are untouched. Terrain ABOVE the corridor (hills, embankments) is left alone: the blend
 *       handles it.
 *
 * Why the result is smooth: w, the exact/far cross-fade and the pit cap are all C1 or better in d; d itself is
 * 1-Lipschitz and continuous; H is continuous everywhere. The only creases are those of the bilinear terrain grid
 * (20 m cells) outside the blend zone.
 *
 * Performance: uniform grid of 2 m track segments (12 m cells, CSR layout), expanding-ring nearest search that stops
 * as soon as the answer is certain, plus a precomputed mask so points farther than 64 m from any track cost one
 * bilinear terrain lookup. ~0.5-1.5 us per call near the tracks, ~0.1 us far away; no allocation per call.
 */
import type { ITrackPath, Vec3 } from '../core/contracts.ts';
import type { WorldData } from './schema.ts';

/** What the world parts need. */
export interface GroundSampler {
  /** Ground elevation in metres above origin.alt (same datum as track Y and terrain). Always finite. */
  heightAt(x: number, z: number): number;
  /** Unit surface normal (central differences over 1 m); writes into `out` when given. */
  normalAt?(x: number, z: number, out?: Vec3): Vec3;
}

/** The concrete sampler returned by `createGroundSampler`, with a few extras. */
export interface GroundModel extends GroundSampler {
  normalAt(x: number, z: number, out?: Vec3): Vec3;
  /** Raw terrain grid height (bilinear, edge-clamped), without the corridor blend. */
  terrainAt(x: number, z: number): number;
  /** Horizontal distance to the nearest track centreline, metres; `Infinity` when farther than BLEND.end. */
  corridorDistance(x: number, z: number): number;
}

/** Distances (metres from the nearest track centreline) that shape the blend. Exposed for the ground part. */
export const BLEND = { full: 12, end: 64 } as const;

const EXACT0 = 6; // Hexact fully weighted up to here ...
const EXACT1 = 16; // ... and gone beyond
const RCUT = 40; // track influence radius in the exact interpolation
const PIT_FADE0 = 36; // the pit cap fades out between here and BLEND.end (no step at the end of the blend)
const EPS2 = 0.05 * 0.05;
const SEG = 2; // track sampling step, m
const CELL = 12; // segment grid cell, m
const FAR_CELL = 6; // far-height grid cell, m
const FAR_SIGMA = 14;
const FAR_RADIUS = 90;

const smoothstep = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const smootherstep = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * t * (t * (t * 6 - 15) + 10));

/** Soft maximum, smooth within `k` of the crossover (k = 0.15 m). */
function smax(a: number, b: number): number {
  const d = a - b;
  return 0.5 * (a + b + Math.sqrt(d * d + 0.0225));
}

/** Largest depth below corridor height that terrain keeps at distance d. */
function pitCap(d: number): number {
  return 0.5 + 0.06 * (d - BLEND.full);
}

export function createGroundSampler(
  world: Pick<WorldData, 'terrain'>,
  terrain: Float32Array,
  tracks: Iterable<ITrackPath> | ReadonlyMap<string, ITrackPath>,
): GroundModel {
  const T = world.terrain;
  const { cols, rows, originX, originZ, cellSize } = T;
  if (terrain.length < cols * rows) throw new Error(`createGroundSampler: terrain has ${terrain.length} samples, need ${cols * rows}`);

  // ───────── terrain ─────────
  const invCell = 1 / cellSize;
  const terrainAt = (x: number, z: number): number => {
    let fx = (x - originX) * invCell;
    let fz = (z - originZ) * invCell;
    fx = fx < 0 ? 0 : fx > cols - 1 ? cols - 1 : fx;
    fz = fz < 0 ? 0 : fz > rows - 1 ? rows - 1 : fz;
    let i = fx | 0;
    let j = fz | 0;
    if (i > cols - 2) i = cols - 2;
    if (j > rows - 2) j = rows - 2;
    const a = fx - i;
    const b = fz - j;
    const k = j * cols + i;
    const h00 = terrain[k];
    const h10 = terrain[k + 1];
    const h01 = terrain[k + cols];
    const h11 = terrain[k + cols + 1];
    return h00 + (h10 - h00) * a + (h01 - h00) * b + (h00 - h10 - h01 + h11) * a * b;
  };

  // ───────── track segments ─────────
  const list: ITrackPath[] = tracks instanceof Map ? [...tracks.values()] : [...(tracks as Iterable<ITrackPath>)];
  const nTracks = list.length;
  const sx: number[] = [];
  const sz: number[] = [];
  const sdx: number[] = [];
  const sdz: number[] = [];
  const sy: number[] = [];
  const sdy: number[] = [];
  const stk: number[] = [];
  const samples: { x: number; y: number; z: number }[] = []; // for the far field
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const tmp = { s: 0, pos: [0, 0, 0] as Vec3, tangent: [0, 0, -1] as Vec3, curvature: 0, grade: 0 };
  for (let k = 0; k < nTracks; k++) {
    const tr = list[k];
    const n = Math.max(2, Math.ceil(tr.length / SEG));
    let px = 0, py = 0, pz = 0;
    for (let i = 0; i <= n; i++) {
      tr.sample((i / n) * tr.length, tmp);
      const [x, y, z] = tmp.pos;
      if (i > 0) {
        sx.push(px); sz.push(pz); sdx.push(x - px); sdz.push(z - pz); sy.push(py); sdy.push(y - py); stk.push(k);
        samples.push({ x: (x + px) / 2, y: (y + py) / 2, z: (z + pz) / 2 });
      }
      px = x; py = y; pz = z;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
  }
  const nSeg = sx.length;
  if (nSeg === 0) {
    // No track: pure terrain.
    return finish(terrainAt, () => Infinity, terrainAt);
  }
  const segInv = new Float64Array(nSeg);
  for (let i = 0; i < nSeg; i++) segInv[i] = 1 / Math.max(1e-12, sdx[i] * sdx[i] + sdz[i] * sdz[i]);

  // Uniform grid, CSR.
  const margin = BLEND.end + 2 * CELL;
  const gx0 = minX - margin;
  const gz0 = minZ - margin;
  const nx = Math.ceil((maxX + margin - gx0) / CELL) + 1;
  const nz = Math.ceil((maxZ + margin - gz0) / CELL) + 1;
  const counts = new Int32Array(nx * nz + 1);
  const forEachCell = (i: number, fn: (c: number) => void) => {
    const xa = Math.min(sx[i], sx[i] + sdx[i]);
    const xb = Math.max(sx[i], sx[i] + sdx[i]);
    const za = Math.min(sz[i], sz[i] + sdz[i]);
    const zb = Math.max(sz[i], sz[i] + sdz[i]);
    const c0 = Math.floor((xa - gx0) / CELL), c1 = Math.floor((xb - gx0) / CELL);
    const r0 = Math.floor((za - gz0) / CELL), r1 = Math.floor((zb - gz0) / CELL);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) fn(r * nx + c);
  };
  for (let i = 0; i < nSeg; i++) forEachCell(i, (c) => counts[c + 1]++);
  for (let c = 0; c < nx * nz; c++) counts[c + 1] += counts[c];
  const cellStart = counts;
  const fill = new Int32Array(nx * nz);
  const items = new Int32Array(cellStart[nx * nz]);
  for (let i = 0; i < nSeg; i++) forEachCell(i, (c) => (items[cellStart[c] + fill[c]++] = i));

  // Mask: cells within BLEND.end of any segment (Chebyshev dilation of occupied cells, conservative).
  const kR = Math.ceil(BLEND.end / CELL) + 1;
  const occ = new Uint8Array(nx * nz);
  for (let c = 0; c < nx * nz; c++) occ[c] = cellStart[c + 1] > cellStart[c] ? 1 : 0;
  const mask = new Uint8Array(nx * nz);
  const tmpMask = new Uint8Array(nx * nz);
  for (let r = 0; r < nz; r++) {
    for (let c = 0; c < nx; c++) {
      if (!occ[r * nx + c]) continue;
      for (let cc = Math.max(0, c - kR); cc <= Math.min(nx - 1, c + kR); cc++) tmpMask[r * nx + cc] = 1;
    }
  }
  for (let r = 0; r < nz; r++) {
    for (let c = 0; c < nx; c++) {
      if (!tmpMask[r * nx + c]) continue;
      for (let rr = Math.max(0, r - kR); rr <= Math.min(nz - 1, r + kR); rr++) mask[rr * nx + c] = 1;
    }
  }

  // ───────── far corridor-height field: Gaussian average of track heights on a 6 m grid ─────────
  const fx0 = minX - FAR_RADIUS - FAR_CELL;
  const fz0 = minZ - FAR_RADIUS - FAR_CELL;
  const fnx = Math.ceil((maxX + FAR_RADIUS + FAR_CELL - fx0) / FAR_CELL) + 1;
  const fnz = Math.ceil((maxZ + FAR_RADIUS + FAR_CELL - fz0) / FAR_CELL) + 1;
  const num = new Float64Array(fnx * fnz);
  const den = new Float64Array(fnx * fnz);
  const inv2s2 = 1 / (2 * FAR_SIGMA * FAR_SIGMA);
  const rc = Math.ceil(FAR_RADIUS / FAR_CELL);
  for (const p of samples) {
    const ci = Math.round((p.x - fx0) / FAR_CELL);
    const cj = Math.round((p.z - fz0) / FAR_CELL);
    for (let j = Math.max(0, cj - rc); j <= Math.min(fnz - 1, cj + rc); j++) {
      const dz = fz0 + j * FAR_CELL - p.z;
      for (let i = Math.max(0, ci - rc); i <= Math.min(fnx - 1, ci + rc); i++) {
        const dx = fx0 + i * FAR_CELL - p.x;
        const d2 = dx * dx + dz * dz;
        if (d2 > FAR_RADIUS * FAR_RADIUS) continue;
        const w = Math.exp(-d2 * inv2s2);
        num[j * fnx + i] += w * p.y;
        den[j * fnx + i] += w;
      }
    }
  }
  const far = new Float32Array(fnx * fnz);
  for (let i = 0; i < far.length; i++) far[i] = den[i] > 0 ? num[i] / den[i] : NaN;
  const farAt = (x: number, z: number): number => {
    let u = (x - fx0) / FAR_CELL;
    let v = (z - fz0) / FAR_CELL;
    u = u < 0 ? 0 : u > fnx - 1.001 ? fnx - 1.001 : u;
    v = v < 0 ? 0 : v > fnz - 1.001 ? fnz - 1.001 : v;
    const i = u | 0;
    const j = v | 0;
    const a = u - i;
    const b = v - j;
    const k = j * fnx + i;
    const h00 = far[k], h10 = far[k + 1], h01 = far[k + fnx], h11 = far[k + fnx + 1];
    return h00 + (h10 - h00) * a + (h01 - h00) * b + (h00 - h10 - h01 + h11) * a * b;
  };

  // ───────── query ─────────
  const bestD2 = new Float64Array(nTracks);
  const bestY = new Float64Array(nTracks);
  const ringR = Math.ceil(BLEND.end / CELL) + 1;
  const full = BLEND.full;
  const span = BLEND.end - BLEND.full;

  /** Nearest-segment search. Fills bestD2/bestY per track; returns the overall nearest distance (Infinity if > end). */
  function search(x: number, z: number, cx: number, cz: number): number {
    bestD2.fill(Infinity);
    let best2 = Infinity;
    for (let r = 0; r <= ringR; r++) {
      const r0 = cz - r, r1 = cz + r, c0 = cx - r, c1 = cx + r;
      for (let rr = r0 < 0 ? 0 : r0; rr <= r1 && rr < nz; rr++) {
        const edgeRow = rr === r0 || rr === r1;
        const step = edgeRow ? 1 : c1 - c0; // interior rows: only the two end cells
        for (let cc = c0; cc <= c1; cc += step) {
          if (cc < 0 || cc >= nx) continue;
          const cell = rr * nx + cc;
          for (let k = cellStart[cell], e = cellStart[cell + 1]; k < e; k++) {
            const i = items[k];
            const ddx = sdx[i], ddz = sdz[i];
            const px = x - sx[i], pz = z - sz[i];
            let t = (px * ddx + pz * ddz) * segInv[i];
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            const ex = px - ddx * t, ez = pz - ddz * t;
            const d2 = ex * ex + ez * ez;
            const tk = stk[i];
            if (d2 < bestD2[tk]) {
              bestD2[tk] = d2;
              bestY[tk] = sy[i] + sdy[i] * t;
              if (d2 < best2) best2 = d2;
            }
          }
        }
      }
      // Unvisited cells are at least r*CELL away.
      const lim = r * CELL;
      if (best2 <= lim * lim) {
        if (best2 > EXACT1 * EXACT1) break; // far zone: only the distance matters
        // near the tracks: also wait until every track's foot point is certain (or out of influence)
        let ok = lim >= RCUT;
        if (!ok) {
          ok = true;
          for (let k = 0; k < nTracks; k++) if (bestD2[k] > lim * lim) ok = false;
        }
        if (ok) break;
      }
      if (lim >= BLEND.end) break;
    }
    return best2 === Infinity ? Infinity : Math.sqrt(best2);
  }

  function locate(x: number, z: number): number {
    const cx = Math.floor((x - gx0) / CELL);
    const cz = Math.floor((z - gz0) / CELL);
    if (cx < 0 || cz < 0 || cx >= nx || cz >= nz || mask[cz * nx + cx] === 0) return Infinity;
    return search(x, z, cx, cz);
  }

  function heightAt(x: number, z: number): number {
    const t = terrainAt(x, z);
    const cx = Math.floor((x - gx0) / CELL);
    const cz = Math.floor((z - gz0) / CELL);
    if (cx < 0 || cz < 0 || cx >= nx || cz >= nz || mask[cz * nx + cx] === 0) return t;
    const d = search(x, z, cx, cz);
    if (d >= BLEND.end) return t;
    // corridor height
    let h = farAt(x, z);
    if (d < EXACT1) {
      let sw = 0;
      let sh = 0;
      for (let k = 0; k < nTracks; k++) {
        const dk2 = bestD2[k];
        if (dk2 >= RCUT * RCUT) continue;
        const q = 1 - dk2 / (RCUT * RCUT);
        const w = (q * q) / (dk2 + EPS2);
        sw += w;
        sh += w * bestY[k];
      }
      const a = 1 - smoothstep((d - EXACT0) / (EXACT1 - EXACT0));
      h += a * (sh / sw - h);
    }
    // pit removal, then blend
    const tp = d > full ? t + (smax(t, h - pitCap(d)) - t) * (1 - smootherstep((d - PIT_FADE0) / (BLEND.end - PIT_FADE0))) : t;
    const w = d <= full ? 1 : 1 - smootherstep((d - full) / span);
    return tp + w * (h - tp);
  }

  return finish(heightAt, (x, z) => {
    const d = locate(x, z);
    return d >= BLEND.end ? Infinity : d;
  }, terrainAt);
}

function finish(
  heightAt: (x: number, z: number) => number,
  corridorDistance: (x: number, z: number) => number,
  terrainAt: (x: number, z: number) => number,
): GroundModel {
  const H = 0.5;
  return {
    heightAt,
    terrainAt,
    corridorDistance,
    normalAt(x, z, out: Vec3 = [0, 1, 0]) {
      const dx = heightAt(x + H, z) - heightAt(x - H, z);
      const dz = heightAt(x, z + H) - heightAt(x, z - H);
      // surface y = h(x, z): normal ∝ (-dh/dx, 1, -dh/dz); dh/dx = dx / 2H
      const nx = -dx / (2 * H);
      const nz = -dz / (2 * H);
      const inv = 1 / Math.sqrt(nx * nx + 1 + nz * nz);
      out[0] = nx * inv;
      out[1] = inv;
      out[2] = nz * inv;
      return out;
    },
  };
}

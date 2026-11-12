/**
 * Place hints for the audio engine (`AudioFrame.openness`, `AudioFrame.greenery`), estimated cheaply from the world data
 * where the tram is. Re-sampled about once per second (a few dozen ray / point tests against pre-built grids), then eased
 * so the ambience beds crossfade instead of jumping.
 *
 *  - openness 0 (narrow street) … 1 (open plaza / wide boulevard): lateral distance from the track to the nearest
 *    building front on each side (3 rays per side, 90° and ±20° off the perpendicular, capped at 60 m), summed to a
 *    "front to front" width: <= 18 m -> 0, >= 80 m -> 1; standing inside a plaza polygon raises it to at least 0.85.
 *  - greenery 0…1: share of parks / forest / gardens / cemeteries (full weight) and grass (half) within 40 m of the tram
 *    (17 sample points) plus the number of trees within 35 m (street trees count too: an avenue reads ~0.4).
 */
import type { Vec2 } from '../core/contracts.ts';
import type { WorldData } from '../world/schema.ts';

const CELL = 24;
const MAX_RAY = 60;
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const cellKey = (cx: number, cz: number) => (cx + 4096) * 8192 + (cz + 4096);

interface Poly {
  ring: Vec2[];
  holes: Vec2[][];
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  w: number;
}

function inRing(ring: Vec2[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function inPoly(p: Poly, x: number, z: number): boolean {
  if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ) return false;
  if (!inRing(p.ring, x, z)) return false;
  for (const h of p.holes) if (inRing(h, x, z)) return false;
  return true;
}

export interface PlaceHints {
  openness: number;
  greenery: number;
}

export function createPlaceHints(data: WorldData) {
  // building edges in a grid (each edge registered in every cell its bounding box touches)
  const edgeList: number[] = [];
  const grid = new Map<number, number[]>();
  const addEdge = (ax: number, az: number, bx: number, bz: number) => {
    const id = edgeList.length / 4;
    edgeList.push(ax, az, bx, bz);
    const c0 = Math.floor(Math.min(ax, bx) / CELL), c1 = Math.floor(Math.max(ax, bx) / CELL);
    const d0 = Math.floor(Math.min(az, bz) / CELL), d1 = Math.floor(Math.max(az, bz) / CELL);
    for (let cz = d0; cz <= d1; cz++) {
      for (let cx = c0; cx <= c1; cx++) {
        const k = cellKey(cx, cz);
        let a = grid.get(k);
        if (!a) grid.set(k, (a = []));
        a.push(id);
      }
    }
  };
  for (const b of data.buildings) {
    const f = b.footprint;
    for (let i = 0; i < f.length; i++) {
      const p = f[i];
      const q = f[(i + 1) % f.length];
      addEdge(p[0], p[1], q[0], q[1]);
    }
  }
  const edges = Float64Array.from(edgeList);
  const stamp = new Int32Array(edges.length / 4);
  let stampN = 0;

  /** Distance along the ray (ox, oz) + t (dx, dz) to the nearest building edge, MAX_RAY when none. */
  function rayHit(ox: number, oz: number, dx: number, dz: number): number {
    stampN++;
    let best = MAX_RAY;
    for (let s = 0; s <= MAX_RAY; s += CELL / 2) {
      const a = grid.get(cellKey(Math.floor((ox + dx * s) / CELL), Math.floor((oz + dz * s) / CELL)));
      if (!a) continue;
      for (let k = 0; k < a.length; k++) {
        const id = a[k];
        if (stamp[id] === stampN) continue;
        stamp[id] = stampN;
        const ax = edges[id * 4], az = edges[id * 4 + 1];
        const ex = edges[id * 4 + 2] - ax, ez = edges[id * 4 + 3] - az;
        const den = dx * ez - dz * ex;
        if (Math.abs(den) < 1e-9) continue;
        const wx = ax - ox, wz = az - oz;
        const t = (wx * ez - wz * ex) / den;
        const u = (wx * dz - wz * dx) / den;
        if (t > 0.3 && t < best && u >= 0 && u <= 1) best = t;
      }
    }
    return best;
  }

  // trees
  const treeGrid = new Map<number, number[]>();
  data.trees.forEach((t, i) => {
    const k = cellKey(Math.floor(t.pos[0] / CELL), Math.floor(t.pos[2] / CELL));
    let a = treeGrid.get(k);
    if (!a) treeGrid.set(k, (a = []));
    a.push(i);
  });

  // green areas and plazas
  const mk = (ring: Vec2[], holes: Vec2[][] | undefined, w: number): Poly => {
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const [x, z] of ring) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    return { ring, holes: holes ?? [], minX, minZ, maxX, maxZ, w };
  };
  const green: Poly[] = [];
  const plazas: Poly[] = [];
  for (const a of data.areas) {
    if (a.kind === 'park' || a.kind === 'forest' || a.kind === 'garden' || a.kind === 'cemetery') green.push(mk(a.polygon, a.holes, 1));
    else if (a.kind === 'grass') green.push(mk(a.polygon, a.holes, 0.5));
    else if (a.kind === 'plaza') plazas.push(mk(a.polygon, a.holes, 1));
  }

  // 17 sample points: centre, 8 at 20 m, 8 at 40 m
  const ring: [number, number][] = [[0, 0]];
  for (const r of [20, 40]) for (let i = 0; i < 8; i++) ring.push([Math.cos((i * Math.PI) / 4) * r, Math.sin((i * Math.PI) / 4) * r]);

  const raw: PlaceHints = { openness: 0.6, greenery: 0.3 };
  const out: PlaceHints = { openness: 0.6, greenery: 0.3 };
  let acc = 1e9;
  let first = true;

  function measure(x: number, z: number, tx: number, tz: number): void {
    const len = Math.hypot(tx, tz) || 1;
    const fx = tx / len, fz = tz / len; // forward
    const lx = -fz, lz = fx; // left (perpendicular)
    // lateral distance to the fronts on each side: three rays, averaged (a gap between two buildings counts as open)
    const side = (sgn: number): number => {
      let sum = 0;
      for (const ang of [-0.35, 0, 0.35]) {
        const c = Math.cos(ang), s = Math.sin(ang);
        const dx = (lx * c + fx * s) * sgn, dz = (lz * c + fz * s) * sgn;
        sum += rayHit(x, z, dx, dz) * c; // lateral component
      }
      return sum / 3;
    };
    const width = side(1) + side(-1);
    let open = clamp01((width - 18) / 62);
    for (const p of plazas) if (inPoly(p, x, z)) {
      open = Math.max(open, 0.85);
      break;
    }
    raw.openness = open;
    // greenery: area coverage + trees
    let cover = 0;
    for (const [ox, oz] of ring) {
      let w = 0;
      for (const g of green) if (g.w > w && inPoly(g, x + ox, z + oz)) w = g.w;
      cover += w;
    }
    cover /= ring.length;
    let trees = 0;
    const c0 = Math.floor((x - 35) / CELL), c1 = Math.floor((x + 35) / CELL);
    const d0 = Math.floor((z - 35) / CELL), d1 = Math.floor((z + 35) / CELL);
    for (let cz = d0; cz <= d1; cz++) {
      for (let cx = c0; cx <= c1; cx++) {
        for (const i of treeGrid.get(cellKey(cx, cz)) ?? []) {
          const p = data.trees[i].pos;
          if ((p[0] - x) ** 2 + (p[2] - z) ** 2 < 35 * 35) trees++;
        }
      }
    }
    raw.greenery = clamp01(cover * 1.1 + 0.45 * clamp01(trees / 18));
  }

  return {
    /** Call every frame with the tram's position and heading (tangent); returns the eased hints (shared object). */
    update(dt: number, x: number, z: number, tx: number, tz: number): PlaceHints {
      acc += dt;
      if (acc >= 1) {
        acc = 0;
        measure(x, z, tx, tz);
        if (first) {
          first = false;
          out.openness = raw.openness;
          out.greenery = raw.greenery;
        }
      }
      const k = 1 - Math.exp(-dt / 2.5);
      out.openness += (raw.openness - out.openness) * k;
      out.greenery += (raw.greenery - out.greenery) * k;
      return out;
    },
    /** Forget the eased values (after a restart / teleport): the next sample is taken at once. */
    reset(): void {
      acc = 1e9;
      first = true;
    },
    /** One immediate raw measurement (debug / tests). */
    probe(x: number, z: number, tx: number, tz: number): PlaceHints {
      measure(x, z, tx, tz);
      return { openness: raw.openness, greenery: raw.greenery };
    },
  };
}

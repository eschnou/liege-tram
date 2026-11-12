/**
 * Speed-limit zones of a tram track, from per-metre raw limits.
 *
 * The raw profile mirrors the OSM `maxspeed` of each way (50 / 40 / 30 flip-flopping every 50-100 m where ways are split) and the
 * curve limits at the lookahead of the pipeline. A real tram line has zones of a few hundred metres with a board at each change:
 *
 *   1. tag zones (the `base` profile) shorter than `minZone` that are not genuinely low (> `lowKmh`) are merged into their
 *      lower-limit neighbour;
 *   2. curve limits become zones that start `curvePre` before the curve and end `curvePost` after it, curves separated by less
 *      than `curveGap` form one zone, short zones inside a curve section are absorbed by the lower neighbour;
 *   3. the result is min(tag zones, curve zones); fragments (not curve-motivated, > lowKmh) shorter than `minZone` are merged again;
 *   4. boundaries are kept clear of platforms (nothing changes between `platformPre` before the platform and `platformPost`
 *      after it: the lower limit extends over the platform) and of pedestrianised / street-running sections (the low zone starts
 *      `streetPre` before them and ends `streetPost` after them).
 *
 * `harmoniseProfiles` makes the two tracks of a double-track line agree at the same place before the zones are cut.
 */

export interface Zone {
  s0: number;
  s1: number;
  kmh: number;
}

export interface ZoneOptions {
  minZone: number;
  /** limits at or below this are "genuinely low" (stations, pedestrian streets, curves) and are never merged away */
  lowKmh: number;
  curvePre: number;
  curvePost: number;
  curveGap: number;
  curveMin: number;
  platformPre: number;
  platformPost: number;
  streetPre: number;
  streetPost: number;
  /** zones shorter than this (m) are always absorbed */
  tiny: number;
}

export const ZONE_DEFAULTS: ZoneOptions = {
  minZone: 150,
  lowKmh: 30,
  curvePre: 15,
  curvePost: 15,
  curveGap: 60,
  curveMin: 40,
  platformPre: 20,
  platformPost: 20,
  streetPre: 15,
  streetPost: 15,
  tiny: 40,
};

export interface ZoneInput {
  /** track length, m */
  length: number;
  /** limit from tags / defaults (km/h) per metre cell */
  base: number[];
  /** curve limit (km/h) per metre cell, Infinity where the curve does not restrict */
  curve: number[];
  /** 1 where the track runs in the street (pedestrianised or shared with the road) */
  street: number[];
  /** platform extents along the track */
  platforms: { s0: number; s1: number }[];
}

interface Z extends Zone {
  /** the limit comes from a curve */
  curve: boolean;
}

const NONE = 999;

function runs(vals: number[], flags?: boolean[]): Z[] {
  const out: Z[] = [];
  for (let i = 0; i < vals.length; i++) {
    const f = flags?.[i] ?? false;
    const l = out[out.length - 1];
    if (l && l.kmh === vals[i] && l.curve === f) l.s1 = i + 1;
    else out.push({ s0: i, s1: i + 1, kmh: vals[i], curve: f });
  }
  return out;
}

function coalesce(zs: Z[]): Z[] {
  const out: Z[] = [];
  for (const z of zs) {
    if (z.s1 - z.s0 <= 0) continue;
    const l = out[out.length - 1];
    if (l && l.kmh === z.kmh && l.curve === z.curve) l.s1 = z.s1;
    else out.push({ ...z });
  }
  return out;
}

/** Merge zones shorter than minLen that `keep` does not protect into the lower-limit neighbour, shortest first. */
function mergeShort(zs: Z[], minLen: number, keep: (z: Z) => boolean): Z[] {
  let a = coalesce(zs);
  for (let guard = 0; guard < 10000; guard++) {
    let best = -1;
    let bl = Infinity;
    for (let i = 0; i < a.length; i++) {
      const l = a[i].s1 - a[i].s0;
      if (l < minLen && l < bl && !keep(a[i]) && (i > 0 || i < a.length - 1)) {
        best = i;
        bl = l;
      }
    }
    if (best < 0) break;
    const prev = a[best - 1];
    const next = a[best + 1];
    const target = Math.min(prev ? prev.kmh : Infinity, next ? next.kmh : Infinity);
    const src = prev && prev.kmh === target ? prev : next;
    a[best] = { ...a[best], kmh: target, curve: src.curve };
    a = coalesce(a);
  }
  return a;
}

/** Curve limits as zones: gaps closed, short zones absorbed, `pre`/`post` margins added (lower limit wins where they overlap). */
function curveZones(curve: number[], o: ZoneOptions): number[] {
  const n = curve.length;
  let a = runs(curve.map((v) => (Number.isFinite(v) ? v : NONE)));
  // close gaps between two restricted zones
  for (let i = 1; i < a.length - 1; i++) {
    if (a[i].kmh === NONE && a[i].s1 - a[i].s0 < o.curveGap) a[i] = { ...a[i], kmh: Math.min(a[i - 1].kmh, a[i + 1].kmh) };
  }
  a = coalesce(a);
  // absorb short restricted zones between restricted neighbours (20 | 25 (short) | 40 -> 20)
  for (let guard = 0; guard < 1000; guard++) {
    let k = -1;
    for (let i = 1; i < a.length - 1; i++) {
      if (a[i].kmh !== NONE && a[i - 1].kmh !== NONE && a[i + 1].kmh !== NONE && a[i].s1 - a[i].s0 < o.curveMin) {
        k = i;
        break;
      }
    }
    if (k < 0) break;
    a[k] = { ...a[k], kmh: Math.min(a[k - 1].kmh, a[k + 1].kmh) };
    a = coalesce(a);
  }
  const out = new Array<number>(n).fill(NONE);
  for (const z of a) {
    if (z.kmh === NONE) continue;
    const s0 = Math.max(0, z.s0 - o.curvePre);
    const s1 = Math.min(n, z.s1 + o.curvePost);
    for (let g = Math.floor(s0); g < s1; g++) if (z.kmh < out[g]) out[g] = z.kmh;
  }
  return out;
}

/** Move boundaries that fall inside a window around a feature to the window edge, the lower zone extending over the feature. */
function clearWindow(zs: Z[], w0: number, w1: number): Z[] {
  const a = zs.map((z) => ({ ...z }));
  for (let i = 0; i + 1 < a.length; i++) {
    const b = a[i].s1;
    if (b <= w0 || b >= w1) continue;
    if (a[i].kmh <= a[i + 1].kmh) {
      // left zone is the lower one: it runs on to the end of the window
      a[i].s1 = Math.min(w1, a[i + 1].s1);
      a[i + 1].s0 = a[i].s1;
    } else {
      a[i + 1].s0 = Math.max(w0, a[i].s0);
      a[i].s1 = a[i + 1].s0;
    }
  }
  return coalesce(a);
}

/** Zones of one track. */
export function buildZones(inp: ZoneInput, opts: Partial<ZoneOptions> = {}): Zone[] {
  const o = { ...ZONE_DEFAULTS, ...opts };
  const n = Math.max(1, Math.ceil(inp.length));
  const cell = (arr: number[], g: number, def: number): number => (g < arr.length ? arr[g] : arr.length ? arr[arr.length - 1] : def);
  const base = Array.from({ length: n }, (_, g) => cell(inp.base, g, 50));
  const curve = Array.from({ length: n }, (_, g) => cell(inp.curve, g, Infinity));
  // 1. tag zones
  const tagZones = mergeShort(runs(base), o.minZone, (z) => z.kmh <= o.lowKmh);
  const tag = new Array<number>(n).fill(50);
  for (const z of tagZones) for (let g = z.s0; g < z.s1; g++) tag[g] = z.kmh;
  // 2. curve zones
  const cz = curveZones(curve, o);
  // 3. combine
  const comb = tag.map((v, g) => Math.min(v, cz[g]));
  const flags = comb.map((v, g) => cz[g] < tag[g] || (cz[g] === v && v <= o.lowKmh && cz[g] !== NONE));
  let zones = mergeShort(runs(comb, flags), o.minZone, (z) => z.curve || z.kmh <= o.lowKmh);
  // 4. platforms and street running: boundaries at a sensible distance from the feature
  for (const p of inp.platforms) zones = clearWindow(zones, p.s0 - o.platformPre, p.s1 + o.platformPost);
  const st = runs(inp.street.length ? Array.from({ length: n }, (_, g) => cell(inp.street, g, 0)) : new Array<number>(n).fill(0));
  for (const r of st) {
    if (r.kmh !== 1 || r.s1 - r.s0 < 20) continue;
    zones = snapBoundary(zones, r.s0, r.s0 - o.streetPre, 90, 30);
    zones = snapBoundary(zones, r.s1, r.s1 + o.streetPost, 30, 90);
  }
  zones = mergeShort(zones, o.minZone, (z) => z.curve || z.kmh <= o.lowKmh);
  // nothing shorter than a board is worth (whatever its origin): absorbed by the lower-limit neighbour
  zones = mergeShort(zones.map((z) => ({ ...z, curve: false })), o.tiny, () => false);
  const len = inp.length;
  return coalesce(zones).map((z, i, all) => ({ s0: i === 0 ? 0 : z.s0, s1: i === all.length - 1 ? len : z.s1, kmh: z.kmh }));
}

/** The boundary lying within [at - before, at + after] (a change to a lower limit) moves to `to`. */
function snapBoundary(zs: Z[], at: number, to: number, before: number, after: number): Z[] {
  const a = zs.map((z) => ({ ...z }));
  let best = -1;
  let bd = Infinity;
  for (let i = 0; i + 1 < a.length; i++) {
    const b = a[i].s1;
    if (b < at - before || b > at + after) continue;
    if (a[i + 1].kmh === a[i].kmh) continue;
    const d = Math.abs(b - at);
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  if (best < 0) return zs;
  const lo = a[best].s0 + 5;
  const hi = a[best + 1].s1 - 5;
  const t = Math.max(lo, Math.min(hi, to));
  a[best].s1 = t;
  a[best + 1].s0 = t;
  return coalesce(a);
}

/** Limit at metre cell g of a zone list. */
export function zoneAt(zs: readonly Zone[], s: number): number {
  for (const z of zs) if (s >= z.s0 && s < z.s1) return z.kmh;
  return zs.length ? zs[zs.length - 1].kmh : 50;
}

/**
 * Make the raw profiles of the two tracks agree where they run side by side: limits (min) and street running (max) are exchanged
 * through the nearest-point mapping `mapAB[g]` (cell of the other track facing cell g of this one, or -1 where not parallel).
 */
export function harmoniseProfiles(a: ZoneInput, b: ZoneInput, mapAB: Int32Array | number[], mapBA: Int32Array | number[]): void {
  const keep = (x: ZoneInput) => ({ base: x.base.slice(), curve: x.curve.slice(), street: x.street.slice() });
  const A = keep(a);
  const B = keep(b);
  for (let g = 0; g < a.base.length; g++) {
    const j = mapAB[g] ?? -1;
    if (j < 0 || j >= B.base.length) continue;
    a.base[g] = Math.min(A.base[g], B.base[j]);
    a.curve[g] = Math.min(A.curve[g], B.curve[j]);
    a.street[g] = Math.max(A.street[g], B.street[j]);
  }
  for (let g = 0; g < b.base.length; g++) {
    const j = mapBA[g] ?? -1;
    if (j < 0 || j >= A.base.length) continue;
    b.base[g] = Math.min(B.base[g], A.base[j]);
    b.curve[g] = Math.min(B.curve[g], A.curve[j]);
    b.street[g] = Math.max(B.street[g], A.street[j]);
  }
}

/** Per-metre cells of a zone list. */
export function zonesToCells(zs: readonly Zone[], length: number): number[] {
  const n = Math.max(1, Math.ceil(length));
  const out = new Array<number>(n).fill(50);
  for (const z of zs) for (let g = Math.max(0, Math.floor(z.s0)); g < Math.min(n, Math.ceil(z.s1)); g++) out[g] = z.kmh;
  return out;
}

/** Zone list of per-metre cells, zones shorter than `tiny` absorbed by the lower-limit neighbour. */
export function cellsToZones(cells: number[], length: number, tiny = ZONE_DEFAULTS.tiny): Zone[] {
  const z = mergeShort(runs(cells), tiny, () => false);
  return z.map((q, i, all) => ({ s0: i === 0 ? 0 : q.s0, s1: i === all.length - 1 ? length : q.s1, kmh: q.kmh }));
}

/** Final agreement of the finished limits of two tracks where they face each other: the lower limit applies in both directions. */
export function agreeZones(a: Zone[], la: number, b: Zone[], lb: number, mapAB: ArrayLike<number>, mapBA: ArrayLike<number>): [Zone[], Zone[]] {
  const A = zonesToCells(a, la);
  const B = zonesToCells(b, lb);
  const A2 = A.slice();
  const B2 = B.slice();
  for (let g = 0; g < A.length; g++) {
    const j = mapAB[g];
    if (j >= 0 && j < B.length) A2[g] = Math.min(A[g], B[j]);
  }
  for (let g = 0; g < B.length; g++) {
    const j = mapBA[g];
    if (j >= 0 && j < A.length) B2[g] = Math.min(B[g], A[j]);
  }
  return [cellsToZones(A2, la), cellsToZones(B2, lb)];
}

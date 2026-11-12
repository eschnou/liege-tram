/**
 * Overhead contact line, only inside `TrackData.catenary` ranges.
 *
 * Style (docs/reference + ref2/ref14/ref15): slim tapered light-grey tubular steel poles (#9a9ea3) ~9 m with an
 * integrated LED luminaire column at the top, one pole per site carrying a horizontal tubular cantilever over both
 * tracks (tie rod from the upper pole), vertical hangers with insulators and registration arms holding a single
 * grooved copper contact wire per track at DIM.wireHeight with ±0.2 m stagger (pulled outwards in curves).
 *
 * Siting: span ≤ 36 m, shorter in curves so the chord stays over the pantograph; never in a crossing; never on a
 * platform (pushed behind the platform or to the other side); never on a carriageway; on the side with more room
 * (park side on the boulevards), keeping the previous side when both are fine. Where the tracks part or only one is
 * wired, a track gets its own poles. Wire ends: an anchor pole just inside the range, the wire runs up to it through
 * an in-line insulator and a tensioning spring.
 */
import type { TrackPath } from '../../../core/track/index.ts';
import type { GroundModel } from '../../../world/ground.ts';
import type { WorldData } from '../../../world/schema.ts';
import { DIM } from '../types.ts';
import type { Builder } from './builder.ts';
import { CHUNK_LEN, distToPolygon, OWN, type RoadIndex } from './layout.ts';
import type { WireBuilder } from './wires.ts';

const POLE_COL = [0.323, 0.341, 0.366];
const STEEL = [0.30, 0.315, 0.335];
const COPPER = [0.11, 0.08, 0.06];
const INSUL = [0.07, 0.035, 0.02];
const MAX_SPAN = 36;
const POLE_CLEAR = OWN + 0.55; // pole axis from the outer track centreline

interface Support {
  track: string;
  s: number;
  lat: number;
  pole: number;
}

interface Pole {
  x: number;
  z: number;
  /** Unit horizontal direction from the pole towards the tracks. */
  dx: number;
  dz: number;
  railY: number;
  refS: number;
  supports: Support[];
  /** Anchor pole of a wire end. */
  anchor: { track: string; s: number } | null;
}

export interface OverheadInfo {
  poles: number;
  supports: number;
  wireLength: number;
  anchors: number;
  /** Wire start/end arc-lengths per track, for the pantograph boards. */
  ends: { track: string; s: number; kind: 'start' | 'end' }[];
  /** Pole positions (x, z) and main-out arc-length, for checks. */
  sites: [number, number, number][];
}

export function buildOverhead(
  world: WorldData,
  tracks: Map<string, TrackPath>,
  ground: GroundModel,
  roads: RoadIndex,
  quest: boolean,
  hard: (chunk: number) => Builder,
  wires: WireBuilder,
): OverheadInfo {
  const ids = [...tracks.keys()];
  const refId = tracks.has('main-out') ? 'main-out' : ids[0];
  const ref = tracks.get(refId)!;
  const ranges = new Map<string, { s0: number; s1: number }[]>();
  for (const id of ids) {
    const td = world.tracks.find((t) => t.id === id);
    const L = tracks.get(id)!.length;
    const r = td?.catenary ?? [{ s0: 0, s1: L }];
    ranges.set(id, r.map((g) => ({ s0: Math.max(0, Math.min(g.s0, g.s1)), s1: Math.min(L, Math.max(g.s0, g.s1)) })).filter((g) => g.s1 - g.s0 > 20));
  }
  const wired = (id: string, s: number) => (ranges.get(id) ?? []).some((g) => s >= g.s0 && s <= g.s1);
  const crossings = new Map<string, { s0: number; s1: number }[]>();
  for (const c of world.crossings) {
    let l = crossings.get(c.trackId);
    if (!l) crossings.set(c.trackId, (l = []));
    l.push({ s0: c.s - c.width / 2 - 1.5, s1: c.s + c.width / 2 + 1.5 });
  }
  const inCrossing = (id: string, s: number) => (crossings.get(id) ?? []).some((g) => s >= g.s0 && s <= g.s1);
  const platforms = world.stations.flatMap((st) => st.platforms.map((p) => p.polygon));
  const onPlatform = (x: number, z: number, margin: number) => platforms.some((poly) => distToPolygon(x, z, poly) < margin);

  const poles: Pole[] = [];
  const supports = new Map<string, Support[]>(ids.map((id) => [id, []]));
  const ends: OverheadInfo['ends'] = [];
  let lastSide = -1;

  const frame = (tr: TrackPath, s: number) => {
    const sp = tr.sample(s);
    const h = Math.hypot(sp.tangent[0], sp.tangent[2]) || 1;
    const tx = sp.tangent[0] / h, tz = sp.tangent[2] / h;
    return { x: sp.pos[0], y: sp.pos[1], z: sp.pos[2], tx, tz, lx: tz, lz: -tx, k: sp.curvature };
  };
  const maxSpanAt = (tr: TrackPath, s: number) => {
    let k = 0;
    for (let d = 0; d <= MAX_SPAN; d += 2) k = Math.max(k, Math.abs(tr.sample(s + d).curvature));
    return Math.max(9, Math.min(MAX_SPAN, k > 1e-5 ? Math.sqrt(1.6 / k) : MAX_SPAN));
  };
  const hints = new Map<string, number>();
  /** Nearest point on track `o`, searched around the last answer first (full scan when that fails). */
  const nearestHinted = (o: string, x: number, z: number) => {
    const P = tracks.get(o)!;
    const h = hints.get(o);
    let n = h === undefined ? P.nearest(x, z) : P.nearest(x, z, h, 80);
    if (n.distance > 9 && h !== undefined) n = P.nearest(x, z);
    hints.set(o, n.s);
    return n;
  };
  /** Partner track abeam of (track, s), if close, parallel and wired. */
  const partnerAt = (id: string, s: number): { id: string; s: number; lat: number } | null => {
    const f = frame(tracks.get(id)!, s);
    for (const o of ids) {
      if (o === id) continue;
      const P = tracks.get(o)!;
      const n = nearestHinted(o, f.x, f.z);
      if (n.distance > 9) continue;
      const g = frame(P, n.s);
      if (Math.abs(g.tx * f.tx + g.tz * f.tz) < 0.95) continue;
      if (!wired(o, n.s)) continue;
      return { id: o, s: n.s, lat: (g.x - f.x) * f.lx + (g.z - f.z) * f.lz };
    }
    return null;
  };

  /**
   * Tries to site a pole serving `id` at s (and its partner when `shared`). Returns the lateral offset (relative to
   * track `id`, + = left) or null when no valid spot exists.
   */
  const sitePole = (id: string, s: number, lats: number[]): { lat: number; side: number } | null => {
    const tr = tracks.get(id)!;
    if (inCrossing(id, s)) return null;
    const f = frame(tr, s);
    const lo = Math.min(...lats), hi = Math.max(...lats);
    const cands: { lat: number; side: number; score: number }[] = [];
    for (const side of [-1, 1]) {
      const base = side > 0 ? hi + POLE_CLEAR : lo - POLE_CLEAR;
      for (let push = 0; push <= 7; push += 0.5) {
        const lat = base + side * push;
        const x = f.x + f.lx * lat, z = f.z + f.lz * lat;
        if (onPlatform(x, z, 0.35)) continue;
        // kinematic envelope of every track (the other one too where they part)
        if (ground.corridorDistance(x, z) < 2.0) continue;
        const rc = roads.clearance(x, z);
        if (rc < 0.35) break; // pushing further only goes deeper into the road
        cands.push({ lat, side, score: push * 3 - Math.min(rc, 12) * 0.25 + (side === lastSide ? -1.5 : 0) });
        break;
      }
    }
    if (!cands.length) return null;
    cands.sort((a, b) => a.score - b.score);
    return cands[0];
  };

  const addPole = (id: string, s: number, lat: number, refS: number): number => {
    const f = frame(tracks.get(id)!, s);
    const side = Math.sign(lat) || 1;
    poles.push({ x: f.x + f.lx * lat, z: f.z + f.lz * lat, dx: -f.lx * side, dz: -f.lz * side, railY: f.y, refS, supports: [], anchor: null });
    return poles.length - 1;
  };

  const refSOf = (id: string, s: number) => {
    if (id === refId) return s;
    const f = frame(tracks.get(id)!, s);
    return nearestHinted(refId, f.x, f.z).s;
  };

  /** Walks [a, b] on track `id` placing support sites. `shareable` lets a site also serve an abeam partner. */
  const walk = (id: string, a: number, b: number, shareable: boolean, skipShared: boolean) => {
    const tr = tracks.get(id)!;
    let s = a;
    let first = true;
    while (s < b - 0.5) {
      let target = first ? a : s + maxSpanAt(tr, s);
      if (!first && target > b - 4) target = b;
      if (!first && b - target < 9 && b - target > 0) target = Math.max(s + 9, (s + b) / 2 + 2); // avoid a stub span
      first = false;
      let placed = false;
      for (const d of [0, -1, -2, -3, -4, -5, -6, 1, 2, 3, 4, -7, -8, 5, 6]) {
        const ss = target + d;
        if (ss <= s + 3 || ss > b + 0.01 || ss < a - 0.01) continue;
        const partner = shareable ? partnerAt(id, ss) : null;
        if (skipShared && partner) {
          // the reference walk already covers this place
          placed = true;
          s = ss;
          break;
        }
        if (partner && inCrossing(partner.id, partner.s)) continue;
        const lats = partner ? [0, partner.lat] : [0];
        const site = sitePole(id, ss, lats);
        if (!site) continue;
        lastSide = site.side;
        const pi = addPole(id, ss, site.lat, refSOf(id, ss));
        const sup: Support = { track: id, s: ss, lat: 0, pole: pi };
        supports.get(id)!.push(sup);
        poles[pi].supports.push(sup);
        if (partner) {
          const sp: Support = { track: partner.id, s: partner.s, lat: 0, pole: pi };
          supports.get(partner.id)!.push(sp);
          poles[pi].supports.push(sp);
        }
        s = ss;
        placed = true;
        break;
      }
      if (!placed) s = target; // accept a longer span
      if (target >= b) break;
    }
  };

  // reference track: all of its wired ranges (sharing poles with the partner where abeam)
  for (const g of ranges.get(refId) ?? []) walk(refId, g.s0 + 12, g.s1 - 12, true, false);
  // other tracks: only where the reference walk did not serve them
  for (const id of ids) {
    if (id === refId) continue;
    for (const g of ranges.get(id) ?? []) {
      // split into runs that are not served by shared poles
      const served = (s: number) => {
        const f = frame(tracks.get(id)!, s);
        const n = nearestHinted(refId, f.x, f.z);
        return n.distance < 9 && wired(refId, n.s);
      };
      let runStart = -1;
      let lastFree = -1;
      const lo = g.s0 + 12, hi = g.s1 - 12;
      for (let s = lo; s <= hi + 0.01; s += 2) {
        const free = !served(s);
        if (free) {
          if (runStart < 0) runStart = s;
          lastFree = s;
        }
        if ((!free || s + 2 > hi) && runStart >= 0) {
          if (lastFree - runStart > 6) walk(id, runStart, lastFree, false, false);
          runStart = -1;
        }
      }
    }
  }

  // anchors at both ends of every wired range (not at the very ends of the data)
  for (const id of ids) {
    const tr = tracks.get(id)!;
    for (const g of ranges.get(id) ?? []) {
      for (const [s, kind] of [[g.s0, 'start'], [g.s1, 'end']] as const) {
        if (s < 1 || s > tr.length - 1) continue;
        ends.push({ track: id, s, kind });
        let placed = false;
        for (const d of [0, 1, -1, 2, -2, 3, 4, 5]) {
          const ss = kind === 'start' ? s + d : s - d;
          const site = sitePole(id, ss, [0]);
          if (!site) continue;
          const pi = addPole(id, ss, site.lat, refSOf(id, ss));
          poles[pi].anchor = { track: id, s: ss };
          placed = true;
          break;
        }
        if (!placed) console.warn(`[track] no anchor site for the wire ${kind} of ${id} at ${s.toFixed(0)}`);
      }
    }
  }

  // stagger, wire geometry
  let wireLength = 0;
  const wireY = DIM.wireHeight;
  for (const id of ids) {
    const tr = tracks.get(id)!;
    const list = supports.get(id)!.sort((a, b) => a.s - b.s);
    for (let i = 0; i < list.length; i++) {
      const sp = list[i];
      const span = i + 1 < list.length ? list[i + 1].s - sp.s : i > 0 ? sp.s - list[i - 1].s : 30;
      const k = tr.sample(sp.s).curvature;
      const dev = (span * span * Math.abs(k)) / 8;
      sp.lat = dev > 0.1 ? -Math.sign(k) * Math.min(0.3, dev / 2 + 0.05) : i % 2 === 0 ? 0.2 : -0.2;
    }
    // runs of supports within the same wired range
    for (const g of ranges.get(id) ?? []) {
      const run = list.filter((sp) => sp.s >= g.s0 && sp.s <= g.s1);
      if (run.length < 1) continue;
      const pts: number[] = [];
      const wp = (s: number, lat: number) => {
        const f = frame(tr, s);
        return [f.x + f.lx * lat, f.y + wireY, f.z + f.lz * lat];
      };
      for (let i = 0; i < run.length; i++) {
        const a = wp(run[i].s, run[i].lat);
        if (i === 0) pts.push(a[0], a[1], a[2]);
        if (i + 1 < run.length) {
          const b = wp(run[i + 1].s, run[i + 1].lat);
          const span = run[i + 1].s - run[i].s;
          const seg = Math.max(2, Math.ceil(span / (quest ? 6 : 2.5)));
          const sag = 0.035 * (span / 30) * (span / 30);
          for (let j = 1; j <= seg; j++) {
            const t = j / seg;
            pts.push(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - 4 * sag * t * (1 - t), a[2] + (b[2] - a[2]) * t);
          }
          wireLength += span;
        }
      }
      // terminations: from the outermost support up to the anchor pole
      const anchorAt = (kind: 'start' | 'end') => {
        const ss = kind === 'start' ? g.s0 : g.s1;
        let best: Pole | null = null;
        for (const p of poles) if (p.anchor && p.anchor.track === id && Math.abs(p.anchor.s - ss) < 6) best = p;
        return best;
      };
      const term = (p: Pole, from: number[], prepend: boolean) => {
        const ax = p.x + p.dx * 0.25, az = p.z + p.dz * 0.25, ay = p.railY + wireY + 0.45;
        // wire to the insulator, insulator, then a short tensioner to the pole
        const L = Math.hypot(ax - from[0], az - from[2]);
        const ti = Math.max(0.1, 1 - 1.4 / Math.max(L, 2));
        const ix = from[0] + (ax - from[0]) * ti, iy = from[1] + (ay - from[1]) * ti, iz = from[2] + (az - from[2]) * ti;
        const seg: number[] = [];
        const n = 6;
        for (let j = 0; j <= n; j++) {
          const t = j / n;
          seg.push(from[0] + (ix - from[0]) * t, from[1] + (iy - from[1]) * t, from[2] + (iz - from[2]) * t);
        }
        if (prepend) {
          const rev: number[] = [];
          for (let j = n; j >= 1; j--) rev.push(seg[j * 3], seg[j * 3 + 1], seg[j * 3 + 2]);
          pts.unshift(...rev);
        } else for (let j = 1; j <= n; j++) pts.push(seg[j * 3], seg[j * 3 + 1], seg[j * 3 + 2]);
        wires.span(ix, iy, iz, ax, ay, az, 0, 1, 0.028, INSUL);
        wireLength += L;
      };
      const pa = anchorAt('start');
      if (pa && g.s0 > 1) term(pa, [pts[0], pts[1], pts[2]], true);
      const pb = anchorAt('end');
      if (pb && g.s1 < tr.length - 1) term(pb, [pts[pts.length - 3], pts[pts.length - 2], pts[pts.length - 1]], false);
      wires.line(pts, 0.0065, COPPER);
    }
  }

  // pole hardware
  const sides = quest ? 8 : 12;
  for (const p of poles) {
    const b = hard(Math.max(0, Math.floor(p.refS / CHUNK_LEN)));
    const g = ground.heightAt(p.x, p.z);
    const armY = p.railY + 6.55;
    const top = Math.max(g + 8.2, armY + 1.7);
    b.hard(0.33, 0.32, 0.3, 0.92, 0);
    b.tube(p.x, g - 0.05, p.z, p.x, g + 0.1, p.z, 0.24, 0.24, sides, false, true);
    b.hard(POLE_COL[0], POLE_COL[1], POLE_COL[2], 0.42, 0.55);
    b.tube(p.x, g + 0.1, p.z, p.x, g + 0.36, p.z, 0.175, 0.165, sides, false, true);
    b.tube(p.x, g + 0.36, p.z, p.x, top, p.z, 0.135, 0.095, sides);
    // integrated luminaire column + cap
    b.hard(0.78, 0.78, 0.76, 0.3, 0, 1);
    b.tube(p.x, top, p.z, p.x, top + 0.85, p.z, 0.092, 0.092, sides);
    b.hard(POLE_COL[0], POLE_COL[1], POLE_COL[2], 0.42, 0.55);
    b.tube(p.x, top + 0.85, p.z, p.x, top + 0.93, p.z, 0.105, 0.1, sides, true, true);
    if (p.anchor) {
      // tensioning spring housing + clamp at the anchor
      const ay = p.railY + DIM.wireHeight + 0.45;
      b.hard(0.2, 0.2, 0.21, 0.5, 0.6);
      b.tube(p.x + p.dx * 0.12, ay, p.z + p.dz * 0.12, p.x + p.dx * 0.3, ay, p.z + p.dz * 0.3, 0.05, 0.05, 8, true, true);
      continue;
    }
    if (!p.supports.length) continue;
    // arm: from the pole across all its wires
    let reach = 0;
    const wpts: { x: number; y: number; z: number; d: number }[] = [];
    for (const sp of p.supports) {
      const tr = tracks.get(sp.track)!;
      const f = frame(tr, sp.s);
      const x = f.x + f.lx * sp.lat, z = f.z + f.lz * sp.lat;
      const d = (x - p.x) * p.dx + (z - p.z) * p.dz;
      reach = Math.max(reach, d);
      wpts.push({ x, y: f.y + DIM.wireHeight, z, d });
    }
    const armLen = reach + 0.35;
    const ex = p.x + p.dx * armLen, ez = p.z + p.dz * armLen;
    wires.span(p.x + p.dx * 0.1, armY, p.z + p.dz * 0.1, ex, armY, ez, 0, 1, 0.04, STEEL);
    // tie rod from the upper pole to 60 % of the arm
    wires.span(p.x + p.dx * 0.1, p.railY + 8.05, p.z + p.dz * 0.1, p.x + p.dx * armLen * 0.62, armY + 0.02, p.z + p.dz * armLen * 0.62, 0, 1, 0.014, STEEL);
    // clamps on the pole
    b.hard(POLE_COL[0] * 0.8, POLE_COL[1] * 0.8, POLE_COL[2] * 0.8, 0.5, 0.5);
    b.tube(p.x, armY - 0.09, p.z, p.x, armY + 0.09, p.z, 0.125, 0.125, sides, true, true);
    b.tube(p.x, p.railY + 7.97, p.z, p.x, p.railY + 8.12, p.z, 0.112, 0.112, sides, true, true);
    for (const w of wpts) {
      // hanger 0.45 m pole-side of the wire point, insulator, registration arm to the wire
      const hd = Math.max(0.3, w.d - 0.45);
      const hx = p.x + p.dx * hd, hz = p.z + p.dz * hd;
      wires.span(hx, armY, hz, hx, armY - 0.22, hz, 0, 1, 0.022, STEEL);
      b.hard(INSUL[0], INSUL[1], INSUL[2], 0.25, 0);
      b.tube(hx, armY - 0.22, hz, hx, armY - 0.52, hz, 0.032, 0.032, quest ? 6 : 8, true, true);
      if (!quest) for (let k = 0; k < 3; k++) b.tube(hx, armY - 0.27 - k * 0.1, hz, hx, armY - 0.3 - k * 0.1, hz, 0.055, 0.055, 8, true, true);
      wires.span(hx, armY - 0.52, hz, w.x, w.y + 0.03, w.z, 0, 1, 0.016, STEEL);
    }
  }

  let nSup = 0;
  for (const l of supports.values()) nSup += l.length;
  return { poles: poles.length, supports: nSup, wireLength: Math.round(wireLength), anchors: poles.filter((p) => p.anchor).length, ends, sites: poles.map((p) => [+p.x.toFixed(2), +p.z.toFixed(2), +p.refS.toFixed(1)]) };
}

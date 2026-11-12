/**
 * Where things stand: spatial indices over roads / tracks / platforms / buildings, spot validation (not on a
 * carriageway, not on the tram strip, not on a platform), orientation rules, and the procedural street lamps that
 * fill the gaps in the OpenStreetMap data.
 */
import type { Vec2 } from '../../../core/contracts.ts';
import type { FurnitureData, WorldData } from '../../../world/schema.ts';
import type { GroundModel } from '../../../world/ground.ts';
import type { TrackPath } from '../../../core/track/index.ts';
import { HAND_MODELLED_STATUE_NAMES } from '../landmark-ids.ts';

export type LampClass = 'tram' | 'mast' | 'post';

export interface Placed {
  kind: FurnitureData['kind'] | 'sign' | 'mupi';
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** Stable pseudo-random 0..1 for variation. */
  r: number;
  src?: FurnitureData;
  /** Unit vector from the item towards the nearest carriageway point, and the travel direction there. */
  nx: number;
  nz: number;
  tx: number;
  tz: number;
  roadD: number;
  /** Distance to the nearest track centreline (Infinity beyond 64 m). */
  trackD: number;
  // lamps
  lamp?: LampClass;
  sodium?: boolean;
  // signs
  signs?: string[];
  // signals
  crossingId?: string;
  /** Signal group index (see signals.ts). */
  group?: number;
  sigKind?: 'veh' | 'ped';
  /** Items that need extra data (bus stop shelter, benches...). */
  flag?: boolean;
  /** Signal facing is roughly parallel to the tram track (traffic running alongside) rather than crossing it. */
  parallel?: boolean;
  cluster?: number;
}

const VEHICLE = new Set([
  'motorway', 'motorway_link', 'trunk', 'primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'residential',
  'unclassified', 'service', 'living_street',
]);

export function hash2(x: number, z: number): number {
  let h = Math.imul(Math.round(x * 16) | 0, 374761393) ^ Math.imul(Math.round(z * 16) | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

class SegGrid {
  readonly cell: number;
  private cells = new Map<number, number[]>();
  ax: number[] = [];
  az: number[] = [];
  bx: number[] = [];
  bz: number[] = [];
  id: number[] = [];
  constructor(cell: number) {
    this.cell = cell;
  }
  private key(cx: number, cz: number): number {
    return (cx + 4096) * 8192 + (cz + 4096);
  }
  add(ax: number, az: number, bx: number, bz: number, id: number): void {
    const i = this.ax.length;
    this.ax.push(ax);
    this.az.push(az);
    this.bx.push(bx);
    this.bz.push(bz);
    this.id.push(id);
    const c = this.cell;
    const x0 = Math.floor(Math.min(ax, bx) / c), x1 = Math.floor(Math.max(ax, bx) / c);
    const z0 = Math.floor(Math.min(az, bz) / c), z1 = Math.floor(Math.max(az, bz) / c);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        const k = this.key(cx, cz);
        let l = this.cells.get(k);
        if (!l) this.cells.set(k, (l = []));
        l.push(i);
      }
    }
  }
  /** Nearest segment within maxR whose id passes `ok`; result in `out`. */
  nearest(x: number, z: number, maxR: number, out: SegHit, ok?: (id: number) => boolean): boolean {
    const c = this.cell;
    const cx0 = Math.floor(x / c), cz0 = Math.floor(z / c);
    const rings = Math.ceil(maxR / c);
    let best = maxR;
    let found = false;
    for (let r = 0; r <= rings; r++) {
      if (found && (r - 1) * c > best) break;
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const l = this.cells.get(this.key(cx0 + dx, cz0 + dz));
          if (!l) continue;
          for (let k = 0; k < l.length; k++) {
            const i = l[k];
            if (ok && !ok(this.id[i])) continue;
            const ex = this.bx[i] - this.ax[i], ez = this.bz[i] - this.az[i];
            const l2 = ex * ex + ez * ez;
            let t = l2 > 0 ? ((x - this.ax[i]) * ex + (z - this.az[i]) * ez) / l2 : 0;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            const px = this.ax[i] + t * ex, pz = this.az[i] + t * ez;
            const d = Math.hypot(x - px, z - pz);
            if (d < best) {
              best = d;
              found = true;
              out.d = d;
              out.qx = px;
              out.qz = pz;
              const el = Math.sqrt(l2) || 1;
              out.tx = ex / el;
              out.tz = ez / el;
              out.id = this.id[i];
            }
          }
        }
      }
    }
    return found;
  }
}

export interface SegHit {
  d: number;
  qx: number;
  qz: number;
  tx: number;
  tz: number;
  id: number;
}
const newHit = (): SegHit => ({ d: 0, qx: 0, qz: 0, tx: 0, tz: 1, id: -1 });

function pointInRing(x: number, z: number, ring: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], zi = ring[i][1], xj = ring[j][0], zj = ring[j][1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

interface PolyEntry {
  ring: Vec2[];
  holes?: Vec2[][];
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  kind: string;
}

class PolyGrid {
  private cells = new Map<number, PolyEntry[]>();
  readonly cell = 40;
  add(ring: Vec2[], kind: string, holes?: Vec2[][]): void {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const p of ring) {
      x0 = Math.min(x0, p[0]);
      x1 = Math.max(x1, p[0]);
      z0 = Math.min(z0, p[1]);
      z1 = Math.max(z1, p[1]);
    }
    const e: PolyEntry = { ring, holes, x0, z0, x1, z1, kind };
    const c = this.cell;
    for (let cz = Math.floor(z0 / c); cz <= Math.floor(z1 / c); cz++) {
      for (let cx = Math.floor(x0 / c); cx <= Math.floor(x1 / c); cx++) {
        const k = (cx + 4096) * 8192 + (cz + 4096);
        let l = this.cells.get(k);
        if (!l) this.cells.set(k, (l = []));
        l.push(e);
      }
    }
  }
  /** First entry containing the point, optionally restricted to kinds. */
  at(x: number, z: number, kinds?: Set<string>): PolyEntry | null {
    const c = this.cell;
    const l = this.cells.get((Math.floor(x / c) + 4096) * 8192 + (Math.floor(z / c) + 4096));
    if (!l) return null;
    for (const e of l) {
      if (kinds && !kinds.has(e.kind)) continue;
      if (x < e.x0 || x > e.x1 || z < e.z0 || z > e.z1) continue;
      if (!pointInRing(x, z, e.ring)) continue;
      if (e.holes?.some((h) => pointInRing(x, z, h))) continue;
      return e;
    }
    return null;
  }
}

export interface RoadInfo {
  vehicle: boolean;
  width: number;
  oneway: boolean;
  kind: string;
  name?: string;
}

export interface Spatial {
  roads: RoadInfo[];
  vehGrid: SegGrid;
  anyGrid: SegGrid;
  trackGrid: SegGrid;
  platforms: PolyGrid;
  buildings: PolyGrid;
  areas: PolyGrid;
  hit: SegHit;
  trackDist(x: number, z: number): number;
  /** Resolve (x, z) to a legal standing spot; null = skip the item. */
  resolve(x: number, z: number, nudge?: boolean): [number, number] | null;
  roadInfo(x: number, z: number, maxR: number, out: Placed): void;
}

export function buildSpatial(world: WorldData, tracks: Map<string, TrackPath>, ground: GroundModel): Spatial {
  const roads: RoadInfo[] = [];
  const vehGrid = new SegGrid(24);
  const anyGrid = new SegGrid(24);
  const trackGrid = new SegGrid(16);
  world.roads.forEach((r, idx) => {
    if (r.tunnel) {
      roads.push({ vehicle: false, width: r.width, oneway: r.oneway, kind: r.kind, name: r.name });
      return;
    }
    const vehicle = VEHICLE.has(r.kind);
    roads.push({ vehicle, width: r.width, oneway: r.oneway, kind: r.kind, name: r.name });
    for (let i = 0; i + 1 < r.points.length; i++) {
      const a = r.points[i], b = r.points[i + 1];
      if (vehicle) vehGrid.add(a[0], a[2], b[0], b[2], idx);
      if (r.kind !== 'steps') anyGrid.add(a[0], a[2], b[0], b[2], idx);
    }
  });
  for (const t of tracks.values()) {
    const step = 2;
    let px = 0, pz = 0, first = true;
    for (let s = 0; s <= t.length; s += step) {
      const p = t.sample(s).pos;
      if (!first) trackGrid.add(px, pz, p[0], p[2], 0);
      px = p[0];
      pz = p[2];
      first = false;
    }
  }
  const platforms = new PolyGrid();
  for (const st of world.stations) for (const pl of st.platforms) if (pl.polygon.length >= 3) platforms.add(pl.polygon, 'platform');
  const buildings = new PolyGrid();
  for (const b of world.buildings) if (b.footprint.length >= 3) buildings.add(b.footprint, 'building', b.holes);
  const areas = new PolyGrid();
  for (const a of world.areas) if (a.polygon.length >= 3) areas.add(a.polygon, a.kind, a.holes);

  const hit = newHit();
  const hit2 = newHit();
  const sp: Spatial = {
    roads, vehGrid, anyGrid, trackGrid, platforms, buildings, areas, hit,
    trackDist(x, z) {
      return ground.corridorDistance(x, z);
    },
    resolve(x, z, nudge = true) {
      if (platforms.at(x, z)) return null;
      for (let it = 0; it < 4; it++) {
        let moved = false;
        // tram strip
        const td = ground.corridorDistance(x, z);
        if (td < 2.7 && trackGrid.nearest(x, z, 4, hit2)) {
          if (!nudge) return null;
          const dx = x - hit2.qx, dz = z - hit2.qz;
          const dl = Math.hypot(dx, dz);
          const ux = dl > 1e-3 ? dx / dl : -hit2.tz, uz = dl > 1e-3 ? dz / dl : hit2.tx;
          x = hit2.qx + ux * 3.0;
          z = hit2.qz + uz * 3.0;
          moved = true;
        }
        // carriageway
        if (vehGrid.nearest(x, z, 12, hit2)) {
          const ri = roads[hit2.id];
          const half = ri.width / 2 + 0.25;
          if (hit2.d < half) {
            if (!nudge || half - hit2.d > 4.2) return null;
            const dx = x - hit2.qx, dz = z - hit2.qz;
            const dl = Math.hypot(dx, dz);
            // ambiguous when on the centreline: push to the left of the line
            const ux = dl > 0.05 ? dx / dl : -hit2.tz, uz = dl > 0.05 ? dz / dl : hit2.tx;
            x = hit2.qx + ux * (half + 0.2);
            z = hit2.qz + uz * (half + 0.2);
            moved = true;
          }
        }
        if (platforms.at(x, z)) return null;
        if (!moved) return [x, z];
      }
      return null;
    },
    roadInfo(x, z, maxR, out) {
      out.roadD = Infinity;
      out.nx = 0;
      out.nz = -1;
      out.tx = 0;
      out.tz = 1;
      let found = anyGrid.nearest(x, z, maxR, hit2);
      let oneway = false;
      if (found) {
        oneway = roads[hit2.id].oneway;
      } else if (trackGrid.nearest(x, z, maxR, hit2)) {
        found = true;
      }
      out.trackD = ground.corridorDistance(x, z);
      if (!found) return;
      const dx = hit2.qx - x, dz = hit2.qz - z;
      const dl = Math.hypot(dx, dz);
      out.roadD = hit2.d;
      if (dl > 0.05) {
        out.nx = dx / dl;
        out.nz = dz / dl;
      } else {
        out.nx = hit2.tz;
        out.nz = -hit2.tx;
      }
      // travel direction (right-hand traffic): the item must stand on the right of the direction of travel
      let tx = hit2.tx, tz = hit2.tz;
      if (!oneway) {
        const rightX = -tz, rightZ = tx; // right of (tx, tz) in the x east / z south frame
        const side = (x - hit2.qx) * rightX + (z - hit2.qz) * rightZ;
        if (side < 0) {
          tx = -tx;
          tz = -tz;
        }
      }
      out.tx = tx;
      out.tz = tz;
    },
  };
  return sp;
}

// ─────────────────────────── orientation ───────────────────────────

/** yaw such that the model's front (-Z) points along (dx, dz). */
/**
 * Monuments modelled by hand in the `landmarks` part (`HAND_MODELLED_STATUE_NAMES`, located there by their OSM statue
 * nodes; the equestrian Charlemagne has no node and stands at a fixed spot, see landmarks/monuments.ts). Returns a
 * predicate true for statue items the furniture part must not draw: a listed name, or any statue within `radius` of
 * one of those monuments (duplicate / unnamed nodes of the same group).
 */
export function handModelledStatueFilter(world: WorldData, radius = 6): (f: FurnitureData) => boolean {
  const spots: Vec2[] = [[-26, -1143]]; // Charlemagne (landmarks/monuments.ts)
  for (const f of world.furniture) if (f.kind === 'statue' && f.name && HAND_MODELLED_STATUE_NAMES.has(f.name)) spots.push([f.pos[0], f.pos[2]]);
  return (f) =>
    f.kind === 'statue' && ((!!f.name && HAND_MODELLED_STATUE_NAMES.has(f.name)) || spots.some(([x, z]) => Math.hypot(f.pos[0] - x, f.pos[2] - z) < radius));
}

export const yawToward = (dx: number, dz: number): number => Math.atan2(-dx, -dz);

type Mode = 'toward' | 'away' | 'traffic' | 'free';
const MODE: Partial<Record<Placed['kind'], Mode>> = {
  bench: 'toward', bollard: 'free', wasteBasket: 'toward', bicycleParking: 'toward', busStop: 'traffic', postBox: 'away', hydrant: 'toward',
  kiosk: 'toward', statue: 'toward', trafficSignal: 'traffic', fountain: 'free', flagpole: 'free', advertColumn: 'toward', mupi: 'toward',
};

export function orient(p: Placed, sp: Spatial): void {
  sp.roadInfo(p.x, p.z, 14, p);
  const mode = MODE[p.kind] ?? 'free';
  const src = p.src;
  if (src?.yaw !== undefined && src.kind !== 'bench') {
    p.yaw = src.yaw;
    return;
  }
  if (src?.yaw !== undefined) {
    p.yaw = src.yaw;
    return;
  }
  if (p.roadD === Infinity || mode === 'free') {
    p.yaw = p.r * Math.PI * 2;
    return;
  }
  switch (mode) {
    case 'toward':
      p.yaw = yawToward(p.nx, p.nz);
      break;
    case 'away':
      p.yaw = yawToward(-p.nx, -p.nz);
      break;
    case 'traffic':
      // face the oncoming traffic: opposite to the travel direction
      p.yaw = yawToward(-p.tx, -p.tz);
      break;
  }
}

// ─────────────────────────── lamps ───────────────────────────

const OLD_STREET = new Set(['residential', 'unclassified', 'service', 'living_street']);
const WALKWAY = new Set(['footway', 'path', 'cycleway', 'pedestrian', 'steps', 'track']);
const PARKISH = new Set(['park', 'plaza', 'garden']);

export interface LampSpec {
  x: number;
  z: number;
  cls: LampClass;
  sodium: boolean;
  /** Direction the lantern arm points to (towards the carriageway), unit vector. */
  ax: number;
  az: number;
}

/**
 * All street lamps: OSM nodes (classified) + procedural ones along the tram corridor and the streets near it.
 * Returns also counts for reporting.
 */
export function planLamps(world: WorldData, tracks: Map<string, TrackPath>, sp: Spatial): { lamps: LampSpec[]; osm: number; procTram: number; procStreet: number } {
  const lamps: LampSpec[] = [];
  const cellSz = 12;
  const grid = new Map<number, number[]>();
  const key = (cx: number, cz: number) => (cx + 4096) * 8192 + (cz + 4096);
  const near = (x: number, z: number, r: number): boolean => {
    const c0 = Math.floor((x - r) / cellSz), c1 = Math.floor((x + r) / cellSz);
    const d0 = Math.floor((z - r) / cellSz), d1 = Math.floor((z + r) / cellSz);
    for (let cz = d0; cz <= d1; cz++) {
      for (let cx = c0; cx <= c1; cx++) {
        const l = grid.get(key(cx, cz));
        if (!l) continue;
        for (const i of l) if (Math.hypot(lamps[i].x - x, lamps[i].z - z) < r) return true;
      }
    }
    return false;
  };
  const push = (l: LampSpec): void => {
    const i = lamps.length;
    lamps.push(l);
    const k = key(Math.floor(l.x / cellSz), Math.floor(l.z / cellSz));
    let a = grid.get(k);
    if (!a) grid.set(k, (a = []));
    a.push(i);
  };
  const hit = newHit();

  const classify = (x: number, z: number): { cls: LampClass; sodium: boolean } => {
    const td = sp.trackDist(x, z);
    const r = hash2(x + 3.1, z - 7.7);
    if (td < 15) return { cls: 'tram', sodium: false };
    const area = sp.areas.at(x, z, PARKISH);
    let nearKind = '';
    if (sp.anyGrid.nearest(x, z, 10, hit)) nearKind = sp.roads[hit.id].kind;
    if (area || WALKWAY.has(nearKind)) return { cls: 'post', sodium: false };
    return { cls: 'mast', sodium: (OLD_STREET.has(nearKind) && r < 0.5) || (nearKind === 'tertiary' && r < 0.15) };
  };
  const armDir = (x: number, z: number): [number, number] => {
    if (sp.vehGrid.nearest(x, z, 25, hit) || sp.trackGrid.nearest(x, z, 25, hit)) {
      const dx = hit.qx - x, dz = hit.qz - z;
      const l = Math.hypot(dx, dz) || 1;
      return [dx / l, dz / l];
    }
    return [0, -1];
  };

  // 1) OSM lamps
  let osm = 0;
  for (const f of world.furniture) {
    if (f.kind !== 'streetLamp') continue;
    const s = sp.resolve(f.pos[0], f.pos[2]);
    if (!s) continue;
    if (near(s[0], s[1], 4)) continue; // duplicate nodes
    const c = classify(s[0], s[1]);
    const [ax, az] = armDir(s[0], s[1]);
    push({ x: s[0], z: s[1], cls: c.cls, sodium: c.sodium, ax, az });
    osm++;
  }

  // 2) the tram corridor: a column every ~26 m, alternating sides, where the data has none
  const ok = (x: number, z: number): boolean => {
    if (sp.platforms.at(x, z)) return false;
    if (sp.trackDist(x, z) < 2.9) return false;
    if (sp.areas.at(x, z, new Set(['water']))) return false;
    if (sp.buildings.at(x, z)) return false;
    if (sp.vehGrid.nearest(x, z, 14, hit) && hit.d < sp.roads[hit.id].width / 2 + 0.35) return false;
    return true;
  };
  const crossingZones: { x: number; z: number; r: number }[] = [];
  for (const c of world.crossings) {
    const t = tracks.get(c.trackId);
    if (!t) continue;
    const p = t.sample(c.s).pos;
    crossingZones.push({ x: p[0], z: p[2], r: c.width / 2 + 2.2 });
  }
  const nearCrossing = (x: number, z: number): boolean => crossingZones.some((c) => Math.hypot(c.x - x, c.z - z) < c.r);
  let procTram = 0;
  const STEP = 26;
  for (const t of tracks.values()) {
    let k = 0;
    for (let s = 8; s < t.length - 4; s += STEP, k++) {
      const smp = t.sample(s);
      const px = smp.pos[0], pz = smp.pos[2];
      const h = Math.hypot(smp.tangent[0], smp.tangent[2]) || 1;
      const lx = smp.tangent[2] / h, lz = -smp.tangent[0] / h; // left
      const first = k % 2 === 0 ? 1 : -1;
      let done = false;
      for (const side of [first, -first]) {
        for (let off = 3.4; off <= 13 && !done; off += 0.6) {
          const x = px + lx * side * off, z = pz + lz * side * off;
          if (!ok(x, z) || nearCrossing(x, z)) continue;
          if (near(x, z, 15)) {
            done = true; // lit already by a neighbour
            break;
          }
          push({ x, z, cls: 'tram', sodium: false, ax: -lx * side, az: -lz * side });
          procTram++;
          done = true;
        }
        if (done) break;
      }
    }
  }

  // 3) streets near the route
  let procStreet = 0;
  const lit = new Set(['primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'pedestrian', 'primary_link', 'secondary_link']);
  for (const r of world.roads) {
    if (r.tunnel || !lit.has(r.kind) || r.bridge) continue;
    // near the corridor only
    let nearRoute = false;
    for (let i = 0; i < r.points.length && !nearRoute; i += 2) nearRoute = sp.trackGrid.nearest(r.points[i][0], r.points[i][2], 110, hit);
    if (!nearRoute) continue;
    const ped = r.kind === 'pedestrian';
    const spacing = ped ? 22 : r.kind === 'residential' || r.kind === 'living_street' || r.kind === 'unclassified' ? 30 : 34;
    let acc = spacing * 0.5;
    let side = hash2(r.points[0][0], r.points[0][2]) < 0.5 ? 1 : -1;
    for (let i = 0; i + 1 < r.points.length; i++) {
      const a = r.points[i], b = r.points[i + 1];
      const dx = b[0] - a[0], dz = b[2] - a[2];
      const len = Math.hypot(dx, dz);
      if (len < 0.5) continue;
      const ux = dx / len, uz = dz / len;
      while (acc < len) {
        const cx = a[0] + ux * acc, cz = a[2] + uz * acc;
        acc += spacing;
        side = -side;
        if (sp.trackGrid.nearest(cx, cz, 110, hit) === false) continue;
        const off = ped ? 0.9 : r.width / 2 + 0.9;
        const x = cx - uz * side * off, z = cz + ux * side * off;
        if (!ok(x, z)) continue;
        if (near(x, z, 18)) continue;
        const rr = hash2(x, z);
        push({
          x, z, cls: ped ? 'post' : sp.areas.at(x, z, PARKISH) ? 'post' : 'mast',
          sodium: !ped && OLD_STREET.has(r.kind) && rr < 0.5, ax: uz * side, az: -ux * side,
        });
        procStreet++;
      }
      acc -= len;
    }
  }
  return { lamps, osm, procTram, procStreet };
}

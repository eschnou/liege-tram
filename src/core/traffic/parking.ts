/** Static parked vehicles: along kerbs where the lane geometry leaves a strip, and in `parking` areas. */
import type { AreaData } from '../../world/schema.ts';
import { hash01 } from '../life/rng.ts';
import { StaticGrid } from '../life/grid.ts';
import { hyp, pointInPolygon, ringArea, ringBounds, yawOf } from '../life/geom.ts';
import type { RoadNetwork } from './network.ts';
import { KIND_SPECS, VehicleKind } from './vehicle.ts';

export interface ParkedBuffers {
  count: number;
  x: Float32Array;
  z: Float32Array;
  yaw: Float32Array;
  kind: Uint8Array;
  colour: Uint32Array;
  length: Float32Array;
  width: Float32Array;
  /** 1 when the slot is occupied at the current time of day (night and weekends fill the streets) */
  active: Uint8Array;
  /** per slot occupancy threshold (internal) */
  u: Float32Array;
}

export function buildParked(net: RoadNetwork, areas: readonly AreaData[], density: number, seed: number): ParkedBuffers {
  const xs: number[] = [];
  const zs: number[] = [];
  const yaws: number[] = [];
  const kinds: number[] = [];
  const cols: number[] = [];
  const us: number[] = [];
  const avoid = new StaticGrid(12);
  const pts: [number, number][] = [];
  const addAvoid = (x: number, z: number) => {
    avoid.insert(pts.length, x, z);
    pts.push([x, z]);
  };
  for (const z of net.zones) addAvoid(z.x, z.z);
  for (const b of net.busStops) addAvoid(b.x, b.z);
  for (const n of net.nodes) if (n.in.length + n.out.length >= 3) addAvoid(n.x, n.z);
  const near = (x: number, z: number, r: number): boolean => {
    let hit = false;
    avoid.query(x, z, r, (id) => {
      if (!hit && hyp(pts[id][0] - x, pts[id][1] - z) < r) hit = true;
    });
    return hit;
  };
  const kindFor = (h: number): number => (h < 0.62 ? VehicleKind.Car : h < 0.82 ? VehicleKind.Suv : h < 0.93 ? VehicleKind.Van : h < 0.97 ? VehicleKind.Taxi : VehicleKind.Truck);
  const push = (x: number, z: number, yaw: number, key: number) => {
    const h = hash01(seed, key, 1);
    xs.push(x);
    zs.push(z);
    yaws.push(yaw);
    kinds.push(kindFor(hash01(seed, key, 2)));
    cols.push(Math.floor(hash01(seed, key, 3) * 4294967296) >>> 0);
    us.push(h);
  };
  // kerb parking
  for (const e of net.edges) {
    if (e.parkOff <= 0 || !e.car) continue;
    const lane = e.lanes[0];
    const p = lane.poly;
    // use the lane-0 polyline shifted to the parking offset: lane 0 is the right-most lane
    const pitch = 5.8;
    const margin = 12;
    for (let s = margin; s < e.length - margin; s += pitch) {
      const key = e.id * 1000 + Math.floor(s / pitch);
      const pose = { x: 0, z: 0, tx: 0, tz: 0 };
      p.at(s, pose);
      const d = e.parkOff - e.lane0Off;
      const x = pose.x + -pose.tz * d;
      const z = pose.z + pose.tx * d;
      if (near(x, z, 7)) continue;
      if (hash01(seed, key, 9) > 0.8) continue;
      push(x, z, yawOf(pose.tx, pose.tz), key);
    }
  }
  // parking areas
  let ai = 0;
  for (const a of areas) {
    ai++;
    if (a.kind !== 'parking') continue;
    const area = ringArea(a.polygon);
    if (area < 60) continue;
    const [x0, z0, x1, z1] = ringBounds(a.polygon);
    // orientation: along the longest edge
    let best = 0;
    let bx = 1;
    let bz = 0;
    for (let i = 0; i < a.polygon.length; i++) {
      const p0 = a.polygon[i];
      const p1 = a.polygon[(i + 1) % a.polygon.length];
      const l = hyp(p1[0] - p0[0], p1[1] - p0[1]);
      if (l > best) {
        best = l;
        bx = (p1[0] - p0[0]) / l;
        bz = (p1[1] - p0[1]) / l;
      }
    }
    const nx = -bz;
    const nz = bx;
    const cx = (x0 + x1) / 2;
    const cz = (z0 + z1) / 2;
    const R = hyp(x1 - x0, z1 - z0) / 2;
    const yaw = yawOf(nx, nz);
    // rows of bays (2.6 m wide, 5.2 m deep) with an aisle every two rows
    let k = 0;
    for (let a2 = -R; a2 <= R; a2 += 2.6) {
      for (let b = -R; b <= R; b += 5.4) {
        // aisle every 2 rows
        const row = Math.floor((b + R) / 5.4);
        if (row % 3 === 2) continue;
        const x = cx + bx * a2 + nx * b;
        const z = cz + bz * a2 + nz * b;
        const inset = 1.4;
        if (!pointInPolygon(x, z, a.polygon, a.holes)) continue;
        if (!pointInPolygon(x + bx * inset, z + bz * inset, a.polygon, a.holes) || !pointInPolygon(x - bx * inset, z - bz * inset, a.polygon, a.holes)) continue;
        if (!pointInPolygon(x + nx * 2.6, z + nz * 2.6, a.polygon, a.holes) || !pointInPolygon(x - nx * 2.6, z - nz * 2.6, a.polygon, a.holes)) continue;
        const key = 5_000_000 + ai * 400 + k++;
        if (hash01(seed, key, 9) > 0.85) continue;
        push(x, z, yaw, key);
      }
    }
  }
  const n = xs.length;
  const out: ParkedBuffers = {
    count: n,
    x: new Float32Array(n),
    z: new Float32Array(n),
    yaw: new Float32Array(n),
    kind: new Uint8Array(n),
    colour: new Uint32Array(n),
    length: new Float32Array(n),
    width: new Float32Array(n),
    active: new Uint8Array(n),
    u: new Float32Array(n),
  };
  for (let i = 0; i < n; i++) {
    out.x[i] = xs[i];
    out.z[i] = zs[i];
    out.yaw[i] = yaws[i];
    out.kind[i] = kinds[i];
    out.colour[i] = cols[i];
    out.length[i] = KIND_SPECS[kinds[i]].length;
    out.width[i] = KIND_SPECS[kinds[i]].width;
    out.u[i] = us[i] * (1 / Math.max(0.05, density));
    out.active[i] = 1;
  }
  return out;
}

/** Fraction of kerb slots in use: highest at night, lowest in the working day. */
export function parkedOccupancy(hour: number, weekend: boolean): number {
  const h = ((hour % 24) + 24) % 24;
  const night = h < 6.5 || h >= 20.5 ? 1 : h < 9 ? 0.85 - (h - 6.5) * 0.1 : h < 17 ? 0.55 : 0.55 + (h - 17) * 0.12;
  return Math.min(1, night * (weekend ? 1.12 : 1));
}

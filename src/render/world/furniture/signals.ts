/**
 * Traffic-signal state for the whole part. Signal heads carry a group index; the group's state code
 * (vehicle 0 green / 1 amber / 2 red / 3 flashing amber, pedestrian 0 walk / 1 clearing / 2 don't walk;
 * code = vehicle + 4 * pedestrian) lives in one uniform array read by the lens shader, so a state change costs
 * nothing per object. Groups at a tram crossing mirror the simulation's `roadState`; others run a fixed cycle.
 */
import type { CrossingData } from '../../../world/schema.ts';
import type { Simulation } from '../../../core/sim/index.ts';
import type { TrackPath } from '../../../core/track/index.ts';
import { MAX_SIGNAL_GROUPS } from './materials.ts';
import type { Placed } from './placement.ts';

interface Group {
  /** Crossing id for simulation-driven groups. */
  crossingId: string | null;
  /** True for groups whose signal faces traffic running alongside the track. */
  parallel: boolean;
  /** Fixed-cycle phase offset, seconds. */
  offset: number;
  /** Axis B of a fixed junction (the cross street). */
  axisB: boolean;
}

export interface SignalSystemView {
  groups: Group[];
  /** Assign `group` / `parallel` / `crossingId` on every signal item. */
  assign(items: Placed[]): void;
  update(time: number): void;
  readonly tramGroups: number;
  readonly fixedGroups: number;
}

const CYCLE = 82;

export function createSignalView(
  crossings: CrossingData[], tracks: Map<string, TrackPath>, sim: Simulation, out: Float32Array,
): SignalSystemView {
  const groups: Group[] = [];
  const crossGroup = new Map<string, number>();
  const parGroup = new Map<string, number>();
  const sigCross = crossings.filter((c) => c.signalised && (c.kind === 'road' || c.kind === 'pedestrian') && sim.signals.hasCrossing(c.id));
  const cpos = sigCross.map((c) => {
    const t = tracks.get(c.trackId)!;
    const s = t.sample(c.s);
    return { c, x: s.pos[0], z: s.pos[2], tx: s.tangent[0], tz: s.tangent[2] };
  });
  const clusters: { x: number; z: number; rx: number; rz: number; id: number }[] = [];
  let tram = 0;
  let fixed = 0;

  const newGroup = (g: Group): number => {
    if (groups.length >= MAX_SIGNAL_GROUPS) return groups.length - 1;
    groups.push(g);
    return groups.length - 1;
  };

  const assign = (items: Placed[]): void => {
    for (const p of items) {
      if (p.kind !== 'trafficSignal') continue;
      // facing direction of the head (front is -Z at yaw)
      const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw);
      // nearest signalised tram crossing within 30 m
      let best = -1, bd = 30;
      for (let i = 0; i < cpos.length; i++) {
        const d = Math.hypot(cpos[i].x - p.x, cpos[i].z - p.z);
        if (d < bd) {
          bd = d;
          best = i;
        }
      }
      if (best >= 0) {
        const cp = cpos[best];
        const tl = Math.hypot(cp.tx, cp.tz) || 1;
        const par = Math.abs((fx * cp.tx + fz * cp.tz) / tl) > 0.7;
        const map = par ? parGroup : crossGroup;
        let gi = map.get(cp.c.id);
        if (gi === undefined) {
          gi = newGroup({ crossingId: cp.c.id, parallel: par, offset: 0, axisB: false });
          map.set(cp.c.id, gi);
          tram++;
        }
        p.group = gi;
        p.crossingId = cp.c.id;
        p.parallel = par;
        continue;
      }
      // fixed-cycle junction: cluster signals within 32 m
      let cl = clusters.find((c) => Math.hypot(c.x - p.x, c.z - p.z) < 32);
      if (!cl) {
        const id = clusters.length;
        cl = { x: p.x, z: p.z, rx: fx, rz: fz, id };
        clusters.push(cl);
      }
      const axisB = Math.abs(fx * cl.rx + fz * cl.rz) < 0.7;
      const key = `${cl.id}:${axisB ? 'b' : 'a'}`;
      let gi = fixedMap.get(key);
      if (gi === undefined) {
        gi = newGroup({ crossingId: null, parallel: false, offset: (cl.id * 17) % CYCLE, axisB });
        fixedMap.set(key, gi);
        fixed++;
      }
      p.group = gi;
    }
  };
  const fixedMap = new Map<string, number>();

  const view: SignalSystemView = {
    groups,
    assign,
    update(time) {
      for (let i = 0; i < groups.length; i++) {
        const g = groups[i];
        let veh = 2, ped = 2;
        if (g.crossingId !== null) {
          const st = sim.signals.roadState(g.crossingId);
          if (st.vehicle === 'green') veh = 0;
          else if (st.vehicle === 'amber') veh = 1;
          else if (st.vehicle === 'red') veh = 2;
          else veh = 3;
          ped = st.pedestrian === 'walk' ? 0 : st.pedestrian === 'clearing' ? 1 : st.pedestrian === 'dontWalk' ? 2 : 2;
          if (g.parallel) {
            // traffic running alongside the track goes while the cross street is held for the tram
            veh = st.phase === 'tram' || st.phase === 'tramEnding' ? 0 : 2;
            ped = 2;
          }
        } else {
          const t = (time + g.offset) % CYCLE;
          // axis A green [0,30) amber [30,33); axis B green [41,71) amber [71,74)
          const u = g.axisB ? (t + 41 >= CYCLE ? t + 41 - CYCLE : t + 41) : t;
          if (u < 30) veh = 0;
          else if (u < 33) veh = 1;
          else veh = 2;
          // pedestrians on this axis cross the other axis' road: walk while the other axis is green
          const o = g.axisB ? t : (t + 41) % CYCLE;
          ped = o < 26 ? 0 : o < 30 ? 1 : 2;
          ped = ped === 0 && u < 33 ? 2 : ped;
        }
        out[i] = veh + 4 * ped;
      }
    },
    get tramGroups() {
      return tram;
    },
    get fixedGroups() {
      return fixed;
    },
  };
  return view;
}

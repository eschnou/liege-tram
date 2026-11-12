/**
 * Feeds the audio engine's world emitters from the city: the nearest road vehicles (cars, buses, sirens) and the AI
 * trams. Runs at 10 Hz; the engine keeps only the nearest voices within its budget.
 */
import type { AudioEngine, EmitterKind } from '../audio/index.ts';
import type { Vec3 } from '../core/contracts.ts';
import { VehicleFlag, VehicleKind, type CityLife } from '../core/life/index.ts';
import type { Simulation } from '../core/sim/index.ts';

const RADIUS = 90;
const MAX = 14;

export function createSoundscape(audio: AudioEngine, sim: Simulation, life: CityLife | null) {
  const live = new Map<string, number>(); // id -> last seen tick
  let acc = 0;
  let tick = 0;
  const pos: Vec3 = [0, 0, 0];
  const vel: Vec3 = [0, 0, 0];
  const params: Record<string, number> = { speed: 0, throttle: 0.3, level: 1 };
  const cand: { id: number; d: number; i: number }[] = [];
  for (let i = 0; i < MAX * 3; i++) cand.push({ id: 0, d: 0, i: 0 });

  function kindOf(k: number, flags: number): EmitterKind | null {
    if (flags & VehicleFlag.Siren) return 'siren';
    if (k === VehicleKind.Bus || k === VehicleKind.ArticulatedBus || k === VehicleKind.Truck) return 'bus';
    if (k === VehicleKind.Bicycle) return null;
    return 'car';
  }

  function touch(id: string, kind: EmitterKind): void {
    if (!live.has(id)) audio.spatial.add(id, kind, pos);
    live.set(id, tick);
    audio.spatial.set(id, pos, vel, params);
  }

  return {
    update(dt: number, listener: { x: number; y: number; z: number }): void {
      acc += dt;
      if (acc < 0.1) return;
      const step = acc;
      acc = 0;
      tick++;
      if (life) {
        const V = life.vehicles;
        let n = 0;
        for (let i = 0; i < V.count; i++) {
          const dx = V.x[i] - listener.x;
          const dz = V.z[i] - listener.z;
          const d = dx * dx + dz * dz;
          if (d > RADIUS * RADIUS) continue;
          if (n < cand.length) {
            const c = cand[n++];
            c.id = V.id[i];
            c.d = d;
            c.i = i;
          } else {
            // replace the farthest candidate
            let far = 0;
            for (let k = 1; k < n; k++) if (cand[k].d > cand[far].d) far = k;
            if (d < cand[far].d) {
              cand[far].id = V.id[i];
              cand[far].d = d;
              cand[far].i = i;
            }
          }
        }
        const lim = Math.min(n, MAX);
        if (n > MAX) {
          // partial sort: nearest MAX first
          for (let a = 0; a < lim; a++) {
            let best = a;
            for (let b = a + 1; b < n; b++) if (cand[b].d < cand[best].d) best = b;
            const t = cand[a];
            cand[a] = cand[best];
            cand[best] = t;
          }
        }
        for (let k = 0; k < lim; k++) {
          const i = cand[k].i;
          const kind = kindOf(V.kind[i], V.flags[i]);
          if (!kind) continue;
          pos[0] = V.x[i];
          pos[1] = listener.y - 1.2;
          pos[2] = V.z[i];
          const dtTick = 1 / life.options.tickHz;
          vel[0] = (V.x[i] - V.px[i]) / dtTick;
          vel[1] = 0;
          vel[2] = (V.z[i] - V.pz[i]) / dtTick;
          params.speed = Math.abs(V.speed[i]);
          params.throttle = V.flags[i] & VehicleFlag.Brake ? 0.05 : 0.35;
          params.level = 1;
          touch(`v${V.id[i]}`, kind);
        }
      }
      // other trams
      for (let i = 1; i < sim.trams.length; i++) {
        const t = sim.trams[i];
        if (t.hidden) continue;
        const tr = sim.tracks.get(t.trackId)!;
        const smp = tr.sample(Math.max(0, t.tram.state.s - t.length * 0.5));
        const dx = smp.pos[0] - listener.x;
        const dz = smp.pos[2] - listener.z;
        if (dx * dx + dz * dz > 220 * 220) continue;
        pos[0] = smp.pos[0];
        pos[1] = smp.pos[1] + 0.6;
        pos[2] = smp.pos[2];
        const v = t.tram.state.v;
        vel[0] = smp.tangent[0] * v;
        vel[1] = 0;
        vel[2] = smp.tangent[2] * v;
        params.speed = Math.abs(v);
        params.throttle = Math.max(0, t.tram.state.motorLoad);
        params.level = 1;
        touch(`t${t.id}`, 'tramPassBy');
      }
      for (const [id, seen] of live) {
        if (seen !== tick) {
          audio.spatial.remove(id);
          live.delete(id);
        }
      }
      void step;
    },
    clear(): void {
      for (const id of live.keys()) audio.spatial.remove(id);
      live.clear();
    },
  };
}

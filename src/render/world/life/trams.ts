/**
 * Other trams (AI trams of the simulation, cheap CAF Urbos models posed from their interpolated state) and the
 * passenger seat / standing layout inside the player's tram (same layout rules as src/render/tram/interior.ts,
 * module frame of src/render/tram/index.ts: origin at floor height, nose towards -Z).
 */
import { Frustum, Matrix4, Sphere, type Group, type PerspectiveCamera } from 'three';
import type { QualitySettings, TramState } from '../../../core/contracts.ts';
import type { Simulation, SimTram } from '../../../core/sim/index.ts';
import { createTramModel, type TramModel } from '../../tram/index.ts';
import { layoutModules, makeProfile } from '../../tram/body.ts';
import type { EnvState } from '../../../core/contracts.ts';
import { hash01 } from './geo.ts';

interface AiTram {
  t: SimTram;
  model: TramModel;
  view: TramState;
  modules: { pos: [number, number, number]; yaw: number; pitch: number; roll: number }[];
}

export class OtherTrams {
  private readonly trams: AiTram[] = [];
  private readonly sim: Simulation;
  constructor(sim: Simulation, quality: QualitySettings, group: Group) {
    this.sim = sim;
    for (const t of sim.trams) {
      if (t.role !== 'ai') continue;
      const tr = sim.tracks.get(t.trackId);
      if (!tr) continue;
      const model = createTramModel(sim.spec, quality, { variant: 'cheap', trackYaw: (s) => tr.yawAt(s) });
      model.root.visible = false;
      model.root.name = `ai-tram ${t.id}`;
      group.add(model.root);
      const modules = t.tram.state.modules.map(() => ({ pos: [0, 0, 0] as [number, number, number], yaw: 0, pitch: 0, roll: 0 }));
      const view = { ...t.tram.state, modules } as TramState;
      this.trams.push({ t, model, view, modules });
    }
  }

  get count(): number {
    return this.trams.length;
  }

  visibleCount(): number {
    let n = 0;
    for (const a of this.trams) if (a.model.root.visible) n++;
    return n;
  }

  private readonly frustum = new Frustum();
  private readonly pv = new Matrix4();
  private readonly sphere = new Sphere();

  /** Poses the AI trams; trams out of the camera frustum or beyond `maxDist` are hidden (each model is ~40 draw calls). */
  update(env: EnvState, dt: number, camera: PerspectiveCamera, maxDist: number): void {
    const sim = this.sim;
    this.pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pv);
    const live = sim.trams;
    for (let i = 0; i < this.trams.length; i++) {
      const a = this.trams[i];
      // `sim.restart()` rebuilds every SimTram: follow the live object with the same id, never a stale one
      // (a stale one would stay drawn, frozen where it stood before the restart).
      if (!live.includes(a.t)) {
        const id = a.t.id;
        let found: SimTram | undefined;
        for (let k = 0; k < live.length; k++) if (live[k].id === id && live[k].role === 'ai') found = live[k];
        if (!found) {
          a.model.root.visible = false;
          continue;
        }
        a.t = found;
      }
      const t = a.t;
      const st = t.tram.state;
      let vis = !t.hidden && st.modules.length > 0;
      if (vis) {
        const m = st.modules[Math.floor(st.modules.length / 2)];
        this.sphere.center.set(m.pos[0], m.pos[1] + 1.5, m.pos[2]);
        this.sphere.radius = t.length * 0.55 + 2;
        const d = this.sphere.center.distanceTo(camera.position);
        vis = d < maxDist && this.frustum.intersectsSphere(this.sphere);
      }
      a.model.root.visible = vis;
      if (!vis) continue;
      // interpolate between fixed steps: shift the module poses along their heading
      const ds = sim.interpolatedS(t) - st.s;
      Object.assign(a.view, st);
      a.view.modules = a.modules as TramState['modules'];
      const n = Math.min(a.modules.length, st.modules.length);
      for (let k = 0; k < n; k++) {
        const m = st.modules[k];
        const o = a.modules[k];
        const fx = -Math.sin(m.yaw), fz = -Math.cos(m.yaw);
        o.pos[0] = m.pos[0] + fx * ds;
        o.pos[1] = m.pos[1];
        o.pos[2] = m.pos[2] + fz * ds;
        o.yaw = m.yaw;
        o.pitch = m.pitch;
        o.roll = m.roll;
      }
      a.model.update(a.view, t.driver.controls, env, dt);
    }
  }

  dispose(): void {
    for (const a of this.trams) {
      a.model.root.removeFromParent();
      a.model.dispose();
    }
    this.trams.length = 0;
  }
}

/** One passenger place inside the tram: module index, module-frame position, yaw, seated or standing. */
export interface PaxSpot {
  m: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  seated: boolean;
  /** standing: holds the overhead rail */
  pole: boolean;
}

/** Seats (in a stable random fill order) then standing places, door zones first. */
export function passengerSpots(sim: Simulation, quality: QualitySettings): PaxSpot[] {
  const spec = sim.spec;
  const prof = makeProfile(spec, quality);
  const lays = layoutModules(spec, prof);
  const FL = spec.floorHeight;
  const row = { s: 0, x: 0, y: 0, nx: 0, ny: 0, b: 0 };
  const xw = prof.atY(FL + 0.6, row).x - 0.065;
  const seats: PaxSpot[] = [];
  const stand: PaxSpot[] = [];
  lays.forEach((lay, mi) => {
    const flip = lay.flipped ? -1 : 1;
    const put = (list: PaxSpot[], x: number, y: number, z: number, yaw: number, seated: boolean, pole = false) =>
      list.push({ m: mi, x: x * flip, y, z: z * flip, yaw: yaw + (lay.flipped ? Math.PI : 0), seated, pole });
    const bog = (z: number) => lay.bogies.some((b) => Math.abs((lay.flipped ? -b.z : b.z) - z) < 1.3);
    const xs = [-(xw - 0.27), -(xw - 0.72), xw - 0.72, xw - 0.27];
    const seatRow = (z: number, facing: number, which: readonly boolean[], podium: boolean) => {
      for (let k = 0; k < 4; k++) {
        if (!which[k]) continue;
        // the hips sit a little towards the seat back
        put(seats, xs[k], podium ? 0.26 : 0, z + facing * -0.05, facing < 0 ? 0 : Math.PI, true);
      }
    };
    const ALL = [true, true, true, true];
    if (lay.kind === 'long') {
      seatRow(-0.42, -1, ALL, false);
      seatRow(0.42, 1, ALL, false);
      seatRow(lay.z0 + 0.72, 1, ALL, false);
      seatRow(lay.z1 - 0.72, -1, [true, true, false, false], false);
    } else if (lay.kind === 'cab') {
      const d = lay.doors[0];
      const a = d + lay.doorW / 2 + 0.55;
      seatRow(a + 0.2, -1, ALL, bog(a + 0.2));
      seatRow(a + 1.05, 1, ALL, bog(a + 1.05));
    } else seatRow(0, -1, [true, false, false, true], true);
    // standing: around the door poles and in the aisle
    for (const d of lay.doors) {
      for (const [x, dz] of [[-0.25, -0.35], [0.3, 0.3], [-0.2, 0.45], [0.25, -0.5], [0.6, 0.0], [-0.6, -0.1]] as [number, number][]) {
        put(stand, x, 0, d + dz, hash01(mi * 31 + Math.round(d * 10), Math.round(x * 100 + dz * 1000)) * Math.PI * 2, false, hash01(mi, Math.round(dz * 100)) < 0.35);
      }
    }
    if (lay.kind === 'long')
      for (const z of [-1.2, 1.2, 0.0])
        put(stand, (hash01(mi, z * 10) - 0.5) * 0.4, 0, z, hash01(mi + 7, z * 10) < 0.5 ? 0 : Math.PI, false, true);
  });
  // stable random order for the seats
  const order = seats.map((s, i) => ({ s, k: hash01(i * 7 + 3, 11) }));
  order.sort((a, b) => a.k - b.k);
  return [...order.map((o) => o.s), ...stand];
}

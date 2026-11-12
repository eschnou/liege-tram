/**
 * Street lighting runtime. Three layers, cheapest first:
 *  1. emissive lamp heads (in the merged tile meshes, driven by uniforms),
 *  2. one instanced mesh of soft additive light pools on the ground + one Points object of glow sprites for ALL lamps
 *     (2 draw calls for the whole city, shader-side warm-up flicker),
 *  3. a FIXED pool of `maxDynamicLights` real PointLights, handed to the lamps nearest the focus with a smooth
 *     cross-fade (the number of lights never changes after start: that would recompile every shader).
 */
import {
  BufferAttribute, BufferGeometry, Color, ConeGeometry, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, PointLight, Points, Quaternion, Vector3, type IUniform,
} from 'three';
import type { GroundModel } from '../../../world/ground.ts';
import type { SkyEnvironment } from '../../env/index.ts';
import type { RenderContext } from '../../context.ts';
import { LAYER } from '../types.ts';
import { createConeMaterial, createGlowMaterial, createPoolMaterial, lampLevel, type FurnitureUniforms } from './materials.ts';
import type { LampClass } from './placement.ts';

export interface Lamp {
  /** Ground position and the head (light source) position. */
  x: number;
  y: number;
  z: number;
  hx: number;
  hy: number;
  hz: number;
  phase: number;
  sodium: boolean;
  cls: LampClass;
}

const POOL_R: Record<LampClass, number> = { tram: 6.5, mast: 9, post: 4.8 };
const POOL_I: Record<LampClass, number> = { tram: 0.9, mast: 1.0, post: 0.7 };
const GLOW: Record<LampClass, number> = { tram: 1.0, mast: 1.3, post: 0.8 };
/** Candela of the real light, scaled with the mounting height so that ground illuminance is comparable. */
const CD: Record<LampClass, number> = { tram: 28, mast: 56, post: 14 };

const LED = new Color(1.0, 0.86, 0.68);
const SODIUM = new Color(1.0, 0.6, 0.25);

export interface Lighting {
  group: Group;
  update(dt: number, focus: Vector3, camera: RenderContext['camera'], time: number): void;
  readonly lights: PointLight[];
  /**
   * The pool of real lights is switched as one block (`visible`), on while the street lights are lit (dusk → dawn),
   * off by day: an invisible light costs nothing, whereas a visible one at intensity 0 still runs in every lit
   * fragment. Toggling all of them together keeps exactly two light setups (= two shader variants per material); the
   * app makes the tram's own lights follow this switch.
   */
  readonly poolOn: boolean;
  readonly lampCount: number;
  dispose(): void;
}

export function createLighting(ctx: RenderContext, lamps: Lamp[], ground: GroundModel, sky: SkyEnvironment, U: FurnitureUniforms): Lighting {
  const group = new Group();
  group.name = 'lighting';
  const n = lamps.length;
  const NL = ctx.quality.maxDynamicLights;
  const lightsU: IUniform<Float32Array> = { value: new Float32Array(4 * Math.max(1, NL)) };

  // ── pools ──
  const quad = new BufferGeometry();
  quad.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  quad.setIndex([0, 1, 2, 0, 2, 3]);
  const poolMat = createPoolMaterial(U, sky, NL, lightsU);
  const pools = new InstancedMesh(quad, poolMat, n);
  pools.name = 'light pools';
  pools.frustumCulled = false;
  pools.renderOrder = LAYER.decal;
  const aLamp = new Float32Array(n * 4);
  const m = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const nrm = new Vector3();
  const pos = new Vector3();
  const one = new Vector3(1, 1, 1);
  const tmp: [number, number, number] = [0, 1, 0];
  for (let i = 0; i < n; i++) {
    const l = lamps[i];
    ground.normalAt(l.x, l.z, tmp);
    nrm.set(tmp[0], tmp[1], tmp[2]).normalize();
    q.setFromUnitVectors(up, nrm);
    pos.set(l.x, ground.heightAt(l.x, l.z) + 0.04, l.z);
    m.compose(pos, q, one);
    pools.setMatrixAt(i, m);
    aLamp[i * 4] = l.phase;
    aLamp[i * 4 + 1] = l.sodium ? 1 : 0;
    aLamp[i * 4 + 2] = POOL_R[l.cls];
    aLamp[i * 4 + 3] = POOL_I[l.cls];
  }
  quad.setAttribute('aLamp', new InstancedBufferAttribute(aLamp, 4));
  pools.instanceMatrix.needsUpdate = true;
  pools.visible = false;
  group.add(pools);

  // ── light cones (fog / rain only) ──
  const mistU: IUniform<number> = { value: 0 };
  const coneGeo = new ConeGeometry(1, 1, 10, 1, true);
  coneGeo.translate(0, -0.5, 0);
  const coneMat = createConeMaterial(U, mistU);
  const cones = new InstancedMesh(coneGeo, coneMat, n);
  cones.name = 'light cones';
  cones.frustumCulled = false;
  const cLamp = new Float32Array(n * 2);
  const cs = new Vector3();
  const identity = new Quaternion();
  for (let i = 0; i < n; i++) {
    const l = lamps[i];
    const h = l.hy - 0.3 - ground.heightAt(l.hx, l.hz);
    const rad = Math.max(1.8, h * 0.5);
    pos.set(l.hx, l.hy - 0.3, l.hz);
    cs.set(rad, h, rad);
    m.compose(pos, identity, cs);
    cones.setMatrixAt(i, m);
    cLamp[i * 2] = l.phase;
    cLamp[i * 2 + 1] = l.sodium ? 1 : 0;
  }
  coneGeo.setAttribute('aLamp', new InstancedBufferAttribute(cLamp, 2));
  cones.instanceMatrix.needsUpdate = true;
  cones.visible = false;
  group.add(cones);

  // ── glow sprites ──
  const gpos = new Float32Array(n * 3);
  const glamp = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const l = lamps[i];
    gpos[i * 3] = l.hx;
    gpos[i * 3 + 1] = l.hy;
    gpos[i * 3 + 2] = l.hz;
    glamp[i * 3] = l.phase;
    glamp[i * 3 + 1] = l.sodium ? 1 : 0;
    glamp[i * 3 + 2] = GLOW[l.cls];
  }
  const gg = new BufferGeometry();
  gg.setAttribute('position', new BufferAttribute(gpos, 3));
  gg.setAttribute('aLamp', new BufferAttribute(glamp, 3));
  const scaleU: IUniform<number> = { value: 800 };
  const glow = new Points(gg, createGlowMaterial(U, sky, scaleU));
  glow.name = 'lamp glow';
  glow.frustumCulled = false;
  glow.visible = false;
  group.add(glow);

  // ── spatial grid for the real-light assignment ──
  const CELL = 32;
  const cells = new Map<number, number[]>();
  const key = (cx: number, cz: number) => (cx + 4096) * 8192 + (cz + 4096);
  for (let i = 0; i < n; i++) {
    const k = key(Math.floor(lamps[i].x / CELL), Math.floor(lamps[i].z / CELL));
    let a = cells.get(k);
    if (!a) cells.set(k, (a = []));
    a.push(i);
  }

  // ── the fixed pool of real lights ──
  const lights: PointLight[] = [];
  const slot = { lamp: new Int32Array(NL).fill(-1), target: new Int32Array(NL).fill(-1), w: new Float32Array(NL) };
  for (let i = 0; i < NL; i++) {
    const pl = new PointLight(LED, 0, 46, 2);
    pl.castShadow = false;
    pl.position.set(0, -1000, 0);
    group.add(pl);
    lights.push(pl);
  }
  const bestIdx = new Int32Array(NL);
  const bestD = new Float32Array(NL);
  const aim = new Vector3();
  const fwd = new Vector3();
  let selT = 1e9;
  let scaleT = 0;
  let live = false;
  let poolOn = true;
  let offFor = 0;
  const setPool = (v: boolean) => {
    if (v === poolOn) return;
    poolOn = v;
    for (const pl of lights) pl.visible = v;
  };

  function select(): void {
    let cnt = 0;
    const R = 64;
    const c0 = Math.floor((aim.x - R) / CELL), c1 = Math.floor((aim.x + R) / CELL);
    const d0 = Math.floor((aim.z - R) / CELL), d1 = Math.floor((aim.z + R) / CELL);
    for (let cz = d0; cz <= d1; cz++) {
      for (let cx = c0; cx <= c1; cx++) {
        const a = cells.get(key(cx, cz));
        if (!a) continue;
        for (let k = 0; k < a.length; k++) {
          const i = a[k];
          const dx = lamps[i].x - aim.x, dz = lamps[i].z - aim.z;
          const dd = dx * dx + dz * dz;
          if (dd > R * R) continue;
          if (cnt < NL || dd < bestD[cnt - 1]) {
            let j = cnt < NL ? cnt++ : cnt - 1;
            while (j > 0 && bestD[j - 1] > dd) {
              bestD[j] = bestD[j - 1];
              bestIdx[j] = bestIdx[j - 1];
              j--;
            }
            bestD[j] = dd;
            bestIdx[j] = i;
          }
        }
      }
    }
    // keep lamps that are chosen and already held; free the rest
    for (let s = 0; s < NL; s++) {
      let keep = false;
      for (let j = 0; j < cnt; j++) if (bestIdx[j] === slot.target[s]) keep = true;
      if (!keep) slot.target[s] = -1;
    }
    for (let j = 0; j < cnt; j++) {
      const lamp = bestIdx[j];
      let held = false;
      for (let s = 0; s < NL; s++) if (slot.target[s] === lamp) held = true;
      if (held) continue;
      // free slot with the smallest weight
      let bs = -1;
      for (let s = 0; s < NL; s++) if (slot.target[s] === -1 && (bs < 0 || slot.w[s] < slot.w[bs])) bs = s;
      if (bs >= 0) slot.target[bs] = lamp;
    }
  }

  const lightsArr = lightsU.value;
  return {
    group,
    lights,
    lampCount: n,
    get poolOn() {
      return poolOn;
    },
    update(dt, focus, camera, time) {
      const on = U.uOn.value;
      const active = on > 0.003;
      // pool switch with a short hold-off so that a lamp fading out does not flip it back and forth
      if (active) {
        offFor = 0;
        setPool(true);
      } else if (!live) {
        offFor += dt;
        if (offFor > 1.5) setPool(false);
      }
      pools.visible = active;
      glow.visible = active;
      const mist = Math.min(1.4, sky.uniforms.uFogDensity.value * 45 + sky.uniforms.uRain.value * 0.55 + sky.uniforms.uSnow.value * 0.5);
      mistU.value = mist > 0.06 ? mist * 0.14 : 0;
      cones.visible = active && mistU.value > 0;
      if (!active && !live) return;
      // glow sprite scale: pixels per metre at 1 m
      scaleT -= dt;
      if (scaleT <= 0) {
        scaleT = 0.5;
        const h = ctx.renderer.domElement.height;
        scaleU.value = (h * 0.5) / Math.tan((camera.fov * Math.PI) / 360);
      }
      selT += dt;
      if (selT >= 0.1) {
        selT = 0;
        camera.getWorldDirection(fwd);
        fwd.y = 0;
        if (fwd.lengthSq() > 1e-6) fwd.normalize();
        aim.copy(focus).addScaledVector(fwd, 12);
        if (active) select();
        else slot.target.fill(-1);
      }
      const rate = dt / 0.45;
      live = false;
      for (let s = 0; s < NL; s++) {
        const pl = lights[s];
        if (slot.target[s] !== slot.lamp[s]) {
          slot.w[s] -= rate;
          if (slot.w[s] <= 0) {
            slot.w[s] = 0;
            slot.lamp[s] = slot.target[s];
            if (slot.lamp[s] >= 0) {
              const l = lamps[slot.lamp[s]];
              pl.position.set(l.hx, l.hy - 0.25, l.hz);
              pl.color.copy(l.sodium ? SODIUM : LED);
            } else pl.position.set(0, -1000, 0);
          }
        } else if (slot.lamp[s] >= 0) slot.w[s] = Math.min(1, slot.w[s] + rate);
        const li = slot.lamp[s];
        if (li >= 0 && slot.w[s] > 0) {
          const l = lamps[li];
          pl.intensity = CD[l.cls] * slot.w[s] * lampLevel(on, l.phase, time, l.sodium);
          live = true;
          lightsArr[s * 4] = l.x;
          lightsArr[s * 4 + 1] = l.z;
          lightsArr[s * 4 + 2] = slot.w[s];
        } else {
          pl.intensity = 0;
          lightsArr[s * 4 + 2] = 0;
        }
      }
    },
    dispose() {
      quad.dispose();
      poolMat.dispose();
      pools.dispose();
      gg.dispose();
      coneGeo.dispose();
      coneMat.dispose();
      cones.dispose();
      (glow.material as { dispose(): void }).dispose();
    },
  };
}

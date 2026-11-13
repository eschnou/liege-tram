/**
 * Camera rig: the six desktop views and everything that moves them (look, zoom, head motion, follow, depth planes).
 *
 *   cab        driver's eye at the tram model's `cabEye`, inertial head motion (longitudinal / lateral acceleration,
 *              jerk, rail-joint bumps), mouse / right-stick free look with comfortable limits and a lean toward the
 *              side windows when looking sideways, zoom = field of view
 *   saloon     passenger on a window seat of the first long module, platform side
 *   chase      behind and above the tram, look / zoom orbit around it
 *   trackside  a fixed camera on the verge ahead of the tram, re-placed after each pass (fly-by), auto-framing zoom
 *   drone      high aerial following the tram
 *   orbit      free orbit (OrbitControls) around the moving tram
 *
 * VR seam: the rig only writes `camera` (position, quaternion, fov, near/far). A WebXR session replaces it by its own
 * head pose — the rest of the app reads the camera through `CameraRig.pose`, never the other way round.
 */
import { Euler, MathUtils, Object3D, type PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { TramState, Vec3 } from '../core/contracts.ts';
import type { TrackPath } from '../core/track/index.ts';
import type { TramModel } from '../render/tram/index.ts';
import type { GroundModel } from '../world/ground.ts';

export type CameraId = 'cab' | 'saloon' | 'chase' | 'trackside' | 'drone' | 'orbit';

export const CAMERAS: { id: CameraId; label: string }[] = [
  { id: 'cab', label: 'Cabine de conduite' },
  { id: 'saloon', label: 'Voyageur · place côté fenêtre' },
  { id: 'chase', label: 'Poursuite' },
  { id: 'trackside', label: 'Bord de voie' },
  { id: 'drone', label: 'Drone' },
  { id: 'orbit', label: 'Orbite libre' },
];

/** Near/far planes (copied from src/render/world/harness.ts `planesFor`, see its DEPTH STRATEGY). */
export function planesFor(inCab: boolean, height: number, drawDistance: number): { near: number; far: number } {
  const near = inCab ? 0.1 : Math.min(3, Math.max(0.3, 0.2 * height));
  return { near, far: Math.max(2000, 1.6 * drawDistance) };
}

export interface RigFrame {
  dt: number;
  /** Interpolated nose arc length on the player's track. */
  noseS: number;
  state: TramState;
  track: TrackPath;
  /** Track curvature at the nose, 1/m. */
  curvature: number;
}

export interface CameraPose {
  /** Camera inside the tram (cab or saloon): near plane 0.1, interior audio, precipitation occlusion. */
  inside: boolean;
  /** Point the shadow map and LOD should concentrate on. */
  focus: Vector3;
  /** Horizontal view direction. */
  forward: Vector3;
}

const DEG = Math.PI / 180;
const DEFAULT_FOV: Record<CameraId, number> = { cab: 66, saloon: 62, chase: 55, trackside: 40, drone: 50, orbit: 55 };
/** Look limits: [yawMin, yawMax, pitchMin, pitchMax] radians. */
const LIMITS: Partial<Record<CameraId, [number, number, number, number]>> = {
  cab: [-105 * DEG, 105 * DEG, -50 * DEG, 30 * DEG],
  saloon: [-150 * DEG, 150 * DEG, -50 * DEG, 35 * DEG],
};

export class CameraRig {
  readonly camera: PerspectiveCamera;
  readonly pose: CameraPose = { inside: true, focus: new Vector3(), forward: new Vector3(0, 0, -1) };
  current: CameraId = 'cab';
  /** Free-look offsets (radians) and zoom (fov for inside views, distance factor outside). */
  yaw = 0;
  pitch = 0;
  zoom = 1;
  readonly orbit: OrbitControls;
  /** Called when the view changes (label for a toast). */
  onChange: ((id: CameraId, label: string) => void) | null = null;
  /** Scripted camera (deterministic capture, capture.ts): when set, it overrides the selected view's pose every frame. */
  director: ((cam: PerspectiveCamera, pose: CameraPose, f: RigFrame) => void) | null = null;

  private model: TramModel | null;
  private readonly ground: GroundModel;
  private readonly drawDistance: number;
  private readonly tramLength: number;
  private saloonAnchor: Object3D | null = null;
  private fov = DEFAULT_FOV.cab;
  // head (cab) spring state, body frame metres: x right, y up, z back
  private readonly head = new Vector3();
  private readonly headV = new Vector3();
  private headPitch = 0;
  private aSmooth = 0;
  private lean = 0;
  // trackside anchor
  private sideS = -1e9;
  private sideLat = 7;
  private readonly sidePos = new Vector3();
  private sideToggle = false;
  // orbit follow
  private readonly orbitPrev = new Vector3();
  private orbitInit = false;
  private autoOrbit = 0;
  // smoothed outside-view yaw/pitch so that keyboard / stick look is not jerky
  private sYaw = 0;
  private sPitch = 0;
  private lastPlanes = '';
  // temporaries
  private readonly q = new Quaternion();
  private readonly q2 = new Quaternion();
  private readonly e = new Euler(0, 0, 0, 'YXZ');
  private readonly v = new Vector3();
  private readonly v2 = new Vector3();
  private readonly target = new Vector3();
  private readonly tA: Vec3 = [0, 0, 0];
  private readonly tB: Vec3 = [0, 0, 0];

  constructor(camera: PerspectiveCamera, dom: HTMLElement, opts: { model: TramModel | null; ground: GroundModel; drawDistance: number; tramLength: number }) {
    this.camera = camera;
    this.model = opts.model;
    this.ground = opts.ground;
    this.drawDistance = opts.drawDistance;
    this.tramLength = opts.tramLength;
    this.orbit = new OrbitControls(camera, dom);
    this.orbit.enabled = false;
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.minDistance = 6;
    this.orbit.maxDistance = 400;
    this.orbit.maxPolarAngle = 88 * DEG;
    this.attachSaloon();
  }

  setModel(m: TramModel | null): void {
    this.model = m;
    this.attachSaloon();
  }

  /** Slow automatic orbit (title screen backdrop): radians per second, 0 = off. */
  setAutoOrbit(rate: number): void {
    this.autoOrbit = rate;
  }

  select(id: CameraId, quiet = false): void {
    const changed = id !== this.current;
    this.current = id;
    this.orbit.enabled = id === 'orbit';
    this.resetLook();
    this.sideS = -1e9;
    this.orbitInit = false;
    this.head.set(0, 0, 0);
    this.headV.set(0, 0, 0);
    if ((changed || !quiet) && this.onChange) this.onChange(id, CAMERAS.find((c) => c.id === id)!.label);
  }

  step(dir: 1 | -1): void {
    const i = CAMERAS.findIndex((c) => c.id === this.current);
    this.select(CAMERAS[(i + dir + CAMERAS.length) % CAMERAS.length].id);
  }

  selectIndex(i: number): void {
    if (i >= 0 && i < CAMERAS.length) this.select(CAMERAS[i].id);
  }

  /** Pointer / stick look, CSS-pixel-equivalent deltas. */
  look(dx: number, dy: number): void {
    if (this.current === 'orbit') return; // OrbitControls has its own pointer handling
    const k = 0.0022 * (this.inside ? this.fov / 66 : 1);
    this.yaw -= dx * k;
    this.pitch -= dy * k;
    const lim = LIMITS[this.current];
    if (lim) {
      this.yaw = MathUtils.clamp(this.yaw, lim[0], lim[1]);
      this.pitch = MathUtils.clamp(this.pitch, lim[2], lim[3]);
    } else {
      this.pitch = MathUtils.clamp(this.pitch, -60 * DEG, 50 * DEG);
    }
  }

  wheel(delta: number): void {
    if (this.current === 'orbit') return;
    this.zoom = MathUtils.clamp(this.zoom * Math.exp(delta * 0.0012), this.inside ? 0.42 : 0.35, this.inside ? 1.18 : 3);
  }

  resetLook(): void {
    this.yaw = this.current === 'saloon' ? -62 * DEG : 0;
    this.pitch = this.current === 'saloon' ? -4 * DEG : 0;
    this.zoom = 1;
  }

  /** Rail joint / points knock under the leading bogie: a small vertical head impulse. */
  bump(speed: number): void {
    if (!this.inside) return;
    this.headV.y -= Math.min(0.05, 0.004 + speed * 0.0016);
  }

  get inside(): boolean {
    return this.current === 'cab' || this.current === 'saloon';
  }

  get label(): string {
    return CAMERAS.find((c) => c.id === this.current)!.label;
  }

  private attachSaloon(): void {
    this.saloonAnchor?.removeFromParent();
    this.saloonAnchor = null;
    const body = this.model?.root.getObjectByName('body-1');
    if (!body) return;
    const a = new Object3D();
    a.name = 'saloonEye';
    // window seat on the right (platform side on this line), seated eye height above the floor, rear half of the module
    a.position.set(0.74, 1.2, 1.7);
    body.add(a);
    this.saloonAnchor = a;
  }

  private setFov(f: number): void {
    if (Math.abs(this.camera.fov - f) > 1e-3) {
      this.camera.fov = f;
      this.camera.updateProjectionMatrix();
    }
  }

  /** Point at arc length s (extrapolated beyond the ends), displaced laterally (+ = left) and up. */
  private railPoint(tr: TrackPath, s: number, lateral: number, up: number, out: Vec3): Vec3 {
    const sc = Math.max(0, Math.min(tr.length, s));
    tr.offsetPoint(sc, lateral, up, out);
    if (s !== sc) {
      const t = tr.sample(sc).tangent;
      out[0] += t[0] * (s - sc);
      out[2] += t[2] * (s - sc);
    }
    return out;
  }

  update(f: RigFrame): CameraPose {
    const cam = this.camera;
    const dt = Math.min(f.dt, 0.1);
    const tr = f.track;
    const L = this.tramLength;
    const kLook = 1 - Math.exp(-dt / 0.08);
    this.sYaw += (this.yaw - this.sYaw) * kLook;
    this.sPitch += (this.pitch - this.sPitch) * kLook;
    const pose = this.pose;
    pose.inside = this.inside;
    const mid = this.railPoint(tr, f.noseS - L * 0.5, 0, 1.7, this.tB);
    switch (this.current) {
      case 'cab':
      case 'saloon': {
        const anchor = this.current === 'cab' ? this.model?.cabEye : this.saloonAnchor;
        if (!anchor) {
          const p = this.railPoint(tr, f.noseS - 1.4, 0, 2.3, this.tA);
          cam.position.set(p[0], p[1], p[2]);
          this.e.set(0, tr.yawAt(Math.max(0, f.noseS)), 0, 'YXZ');
          cam.quaternion.setFromEuler(this.e);
          break;
        }
        anchor.updateWorldMatrix(true, false);
        anchor.getWorldQuaternion(this.q);
        anchor.getWorldPosition(this.v);
        // inertial head: spring-damper driven by the vehicle's acceleration in the body frame
        const st = f.state;
        this.aSmooth += (st.a - this.aSmooth) * (1 - Math.exp(-dt / 0.25));
        const aLat = st.v * st.v * f.curvature; // centripetal, + = toward the left of travel
        const seated = this.current === 'saloon' ? 1.25 : 1;
        const tx = MathUtils.clamp(-aLat * 0.018, -0.05, 0.05) * seated; // head pushed outward of the curve
        const tz = MathUtils.clamp(st.a * 0.014, -0.04, 0.04) * seated; // accelerating → head lags backward (+z)
        const w = 2 * Math.PI * 1.3;
        const zeta = 0.55;
        const ax = w * w * (tx - this.head.x) - 2 * zeta * w * this.headV.x;
        const ay = w * w * (0 - this.head.y) - 2 * zeta * w * this.headV.y;
        const az = w * w * (tz - this.head.z) - 2 * zeta * w * this.headV.z;
        this.headV.x += ax * dt;
        this.headV.y += ay * dt;
        this.headV.z += az * dt;
        this.head.addScaledVector(this.headV, dt);
        this.head.clampScalar(-0.08, 0.08);
        this.headPitch = MathUtils.clamp(this.aSmooth * 0.0045 + this.headV.z * -0.06, -0.03, 0.03);
        // lean toward the side windows when looking far sideways (cab), forward a bit to see past the pillars
        const leanT = this.current === 'cab' ? MathUtils.clamp((Math.abs(this.sYaw) - 35 * DEG) / (60 * DEG), 0, 1) : 0;
        this.lean += (leanT * Math.sign(this.sYaw) - this.lean) * (1 - Math.exp(-dt / 0.3));
        this.v2.set(this.head.x - this.lean * 0.22, this.head.y, this.head.z - Math.abs(this.lean) * 0.12 + (this.pitch < -25 * DEG ? -0.08 : 0));
        this.v2.applyQuaternion(this.q);
        cam.position.copy(this.v).add(this.v2);
        // a seated / standing person keeps the horizon steadier than the car body: half of the body's roll and pitch
        this.e.setFromQuaternion(this.q, 'YXZ');
        const bodyYaw = this.e.y;
        this.q2.setFromEuler(this.e.set(0, bodyYaw, 0, 'YXZ'));
        this.q2.slerp(this.q, 0.5);
        this.e.set(this.sPitch + this.headPitch, this.sYaw, -this.head.x * 0.25, 'YXZ');
        this.q.setFromEuler(this.e);
        cam.quaternion.copy(this.q2).multiply(this.q);
        this.fov = DEFAULT_FOV[this.current] * this.zoom;
        this.setFov(this.fov);
        pose.focus.copy(cam.position);
        break;
      }
      case 'chase':
      case 'drone': {
        const drone = this.current === 'drone';
        const back = (drone ? 70 : 13) * this.zoom;
        const up = (drone ? 48 : 5.4) * Math.sqrt(this.zoom);
        const behind = this.railPoint(tr, f.noseS - L - back, 0, up, this.tA);
        this.target.set(mid[0], mid[1], mid[2]);
        if (drone) {
          const ahead = this.railPoint(tr, f.noseS + 30, 0, 0, this.tB);
          this.target.set(ahead[0], ahead[1], ahead[2]);
        }
        // orbit the base position around the target by the look offsets
        this.v.set(behind[0], behind[1], behind[2]).sub(this.target);
        const r = this.v.length();
        const baseYaw = Math.atan2(this.v.x, this.v.z);
        const baseEl = Math.asin(MathUtils.clamp(this.v.y / Math.max(1e-3, r), -1, 1));
        const yaw = baseYaw + this.sYaw;
        const el = MathUtils.clamp(baseEl - this.sPitch, 2 * DEG, 85 * DEG);
        cam.position.set(this.target.x + r * Math.cos(el) * Math.sin(yaw), this.target.y + r * Math.sin(el), this.target.z + r * Math.cos(el) * Math.cos(yaw));
        const gy = this.ground.heightAt(cam.position.x, cam.position.z) + 1.2;
        if (cam.position.y < gy) cam.position.y = gy;
        cam.up.set(0, 1, 0);
        cam.lookAt(this.target);
        this.setFov(DEFAULT_FOV[this.current]);
        pose.focus.copy(drone ? this.target : this.v.set(mid[0], mid[1], mid[2]));
        break;
      }
      case 'trackside': {
        // a fixed camera on the verge ahead; re-placed once the tram's tail has gone past it
        if (f.noseS - L - 30 > this.sideS || this.sideS - f.noseS > 260) {
          this.sideToggle = !this.sideToggle;
          this.sideS = Math.min(tr.length + 40, f.noseS + 110 + Math.abs(f.state.v) * 4);
          this.sideLat = this.sideToggle ? 6.5 : -7.5;
          const p = this.railPoint(tr, this.sideS, this.sideLat, 0, this.tA);
          this.sidePos.set(p[0], this.ground.heightAt(p[0], p[2]) + 1.75, p[2]);
        }
        cam.position.copy(this.sidePos);
        const look = this.railPoint(tr, f.noseS - 6, 0, 1.6, this.tA);
        this.target.set(look[0], look[1], look[2]);
        cam.up.set(0, 1, 0);
        cam.lookAt(this.target);
        // apply free look on top
        this.e.setFromQuaternion(cam.quaternion, 'YXZ');
        this.e.y += this.sYaw;
        this.e.x = MathUtils.clamp(this.e.x + this.sPitch, -80 * DEG, 80 * DEG);
        this.e.z = 0;
        cam.quaternion.setFromEuler(this.e);
        // auto-framing: keep about 30 m of tram in view
        const d = cam.position.distanceTo(this.target);
        this.setFov(MathUtils.clamp((2 * Math.atan(16 / Math.max(1, d)) * 180) / Math.PI, 14, 62) * this.zoom);
        pose.focus.copy(this.target);
        break;
      }
      case 'orbit': {
        this.target.set(mid[0], mid[1], mid[2]);
        if (!this.orbitInit) {
          this.orbitInit = true;
          this.orbit.target.copy(this.target);
          const yaw = tr.yawAt(Math.max(0, f.noseS - L * 0.5));
          // three-quarter front view, from the left
          cam.position.set(this.target.x - Math.sin(yaw + 0.9) * 26, this.target.y + 9, this.target.z - Math.cos(yaw + 0.9) * 26);
          this.orbitPrev.copy(this.target);
          this.setFov(DEFAULT_FOV.orbit);
        }
        this.v.copy(this.target).sub(this.orbitPrev);
        this.orbitPrev.copy(this.target);
        cam.position.add(this.v);
        this.orbit.target.add(this.v);
        if (this.autoOrbit !== 0) {
          this.v.copy(cam.position).sub(this.orbit.target).applyAxisAngle(this.v2.set(0, 1, 0), this.autoOrbit * dt);
          cam.position.copy(this.orbit.target).add(this.v);
        }
        this.orbit.update(dt);
        const gy = this.ground.heightAt(cam.position.x, cam.position.z) + 0.8;
        if (cam.position.y < gy) cam.position.y = gy;
        pose.focus.copy(this.orbit.target);
        break;
      }
    }
    if (this.director) this.director(cam, pose, f);
    cam.getWorldDirection(pose.forward);
    pose.forward.y = 0;
    if (pose.forward.lengthSq() < 1e-6) pose.forward.set(0, 0, -1);
    pose.forward.normalize();
    // depth planes (dynamic near, see harness DEPTH STRATEGY)
    const h = Math.max(0.3, cam.position.y - this.ground.heightAt(cam.position.x, cam.position.z));
    const pl = planesFor(pose.inside, h, this.drawDistance);
    const key = `${pl.near.toFixed(2)}/${pl.far}`;
    if (key !== this.lastPlanes) {
      this.lastPlanes = key;
      cam.near = pl.near;
      cam.far = pl.far;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
    return pose;
  }

  dispose(): void {
    this.orbit.dispose();
    this.saloonAnchor?.removeFromParent();
  }
}

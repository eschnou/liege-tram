/**
 * Deterministic frame capture (teaser video, marketing/teaser): `window.app.capture`.
 *
 * `begin()` stops the real-time animation loop; from then on every `step()` runs exactly one `frame()` of the game with a
 * fixed time step (simulation, environment, city life, camera, post-processing all advance by `dt`, default 1/30 s) and
 * can return the rendered canvas as a data URL, read in the same task as the render (no preserveDrawingBuffer needed).
 * `end()` gives the loop back to real time. Audio is not updated while capturing (the film's sound is mixed offline).
 *
 * Scripted camera (`path()`): keyframes of position / target / fov (and roll), Catmull-Rom between keys with a global
 * easing, in one of three frames:
 *   world   x, y, z in metres (+X east, +Y up, +Z south)
 *   tram    [along, left, up] from the player's interpolated nose, following the track (moves with the tram)
 *   track   the same at a fixed arc length `s` of the player's track (a camera planted beside the line)
 * Position and target may use different frames (a planted camera panning with the passing tram). Optional handheld sway.
 * Without a path the selected rig camera (cab, chase, ...) is used, with keyframed free look (`look()`).
 *
 * Events: every simulation event emitted while rolling is logged with its frame index (`events()`), so that the sound
 * design can be placed on the exact frame (doors, departure gong, announcements).
 */
import { MathUtils, Vector3, type PerspectiveCamera, type WebGLRenderer } from 'three';
import type { AudioFrame } from '../audio/index.ts';
import type { SimEvent, Vec3 } from '../core/contracts.ts';
import type { Simulation } from '../core/sim/index.ts';
import type { TrackPath } from '../core/track/index.ts';
import type { GroundModel } from '../world/ground.ts';
import type { CameraPose, CameraRig, RigFrame } from './cameras.ts';

export type CamFrame = 'world' | 'tram' | 'track';
export type Ease = 'linear' | 'in' | 'out' | 'inOut' | 'outQuint';

export interface CamKey {
  /** Seconds from the first rolled frame. */
  t: number;
  pos: Vec3;
  target: Vec3;
  /** Vertical field of view, degrees (default 50). */
  fov?: number;
  /** Degrees, positive = clockwise as seen by the camera. */
  roll?: number;
}

export interface CamPath {
  frame: CamFrame;
  /** Arc length of the 'track' frame. */
  s?: number;
  targetFrame?: CamFrame;
  targetS?: number;
  keys: CamKey[];
  ease?: Ease;
  /** Handheld sway amplitude in metres (≈ 0.02–0.1). */
  shake?: number;
  /** Inside the tram: near plane 0.1, precipitation occluded by the car bodies. */
  inside?: boolean;
  /** Minimum height above the ground (default 0.35 m, ignored inside). */
  minClearance?: number;
}

export interface LookKey {
  t: number;
  /** Degrees, + = left. */
  yaw: number;
  /** Degrees, + = up. */
  pitch: number;
  zoom?: number;
}

export interface CaptureDeps {
  frame(): void;
  setFixedDt(dt: number | null): void;
  /** HUD presentation override ('drive' shows the normal driving HUD while the autopilot drives). */
  setHudMode(m: 'drive' | 'ride' | null): void;
  /** Receives each stepped frame's audio inputs (the live audio graph is not run while capturing). */
  setAudioTap(fn: ((f: AudioFrame, dt: number) => void) | null): void;
  startLoop(): void;
  stopLoop(): void;
  renderer: WebGLRenderer;
  rig: CameraRig;
  sim: Simulation;
  track: TrackPath;
  ground: GroundModel;
}

const DEG = Math.PI / 180;

function ease(k: Ease, u: number): number {
  const x = MathUtils.clamp(u, 0, 1);
  switch (k) {
    case 'in':
      return x * x * x;
    case 'out':
      return 1 - (1 - x) ** 3;
    case 'inOut':
      return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
    case 'outQuint':
      return 1 - (1 - x) ** 5;
    default:
      return x;
  }
}

/** Catmull-Rom through keyed values at (eased) time t. */
function spline(keys: readonly CamKey[], t: number, get: (k: CamKey) => number): number {
  const n = keys.length;
  if (n === 1 || t <= keys[0].t) return get(keys[0]);
  if (t >= keys[n - 1].t) return get(keys[n - 1]);
  let i = 0;
  while (i < n - 2 && t > keys[i + 1].t) i++;
  const k1 = keys[i];
  const k2 = keys[i + 1];
  const k0 = keys[Math.max(0, i - 1)];
  const k3 = keys[Math.min(n - 1, i + 2)];
  const u = (t - k1.t) / Math.max(1e-6, k2.t - k1.t);
  const p0 = get(k0);
  const p1 = get(k1);
  const p2 = get(k2);
  const p3 = get(k3);
  const u2 = u * u;
  const u3 = u2 * u;
  return 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
}

export function createCapture(d: CaptureDeps) {
  let active = false;
  let dt = 1 / 30;
  let rolling = false;
  let rollFrame = 0;
  let camPath: CamPath | null = null;
  let lookKeys: LookKey[] | null = null;
  const log: { f: number; e: Record<string, unknown> }[] = [];
  /** Recorded audio inputs while rolling (one per frame), for an offline render of the simulator's own sound. */
  let audioRec: AudioFrame[] | null = null;
  const pa: Vec3 = [0, 0, 0];
  const pb: Vec3 = [0, 0, 0];
  const pos = new Vector3();
  const tgt = new Vector3();
  const fwd = new Vector3();

  d.sim.bus.onAny((e: SimEvent) => {
    if (!active || !rolling) return;
    // keep it JSON-small: scalar fields only
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(e)) if (typeof v !== 'object' || v === null) o[k] = v;
    log.push({ f: rollFrame, e: o });
  });

  const camTime = () => (rolling ? rollFrame * dt : 0);

  /** A frame-space point → world, for the 'tram' / 'track' frames: [along, left, up] from the base arc length. */
  function toWorld(frame: CamFrame, base: number, p: Vec3, out: Vector3): Vector3 {
    if (frame === 'world') return out.set(p[0], p[1], p[2]);
    const tr = d.track;
    const s = base + p[0];
    const sc = MathUtils.clamp(s, 0, tr.length);
    tr.offsetPoint(sc, p[1], p[2], pa);
    if (s !== sc) {
      const tan = tr.sample(sc).tangent;
      pa[0] += tan[0] * (s - sc);
      pa[2] += tan[2] * (s - sc);
    }
    return out.set(pa[0], pa[1], pa[2]);
  }

  function direct(cam: PerspectiveCamera, pose: CameraPose, f: RigFrame): void {
    const p = camPath;
    if (!p || !p.keys.length) return;
    const k0 = p.keys[0].t;
    const k1 = p.keys[p.keys.length - 1].t;
    const raw = camTime();
    const t = k1 > k0 ? k0 + ease(p.ease ?? 'inOut', (raw - k0) / (k1 - k0)) * (k1 - k0) : k0;
    const base = (fr: CamFrame, s?: number) => (fr === 'track' ? (s ?? 0) : f.noseS);
    pb[0] = spline(p.keys, t, (k) => k.pos[0]);
    pb[1] = spline(p.keys, t, (k) => k.pos[1]);
    pb[2] = spline(p.keys, t, (k) => k.pos[2]);
    toWorld(p.frame, base(p.frame, p.s), pb, pos);
    const tf = p.targetFrame ?? p.frame;
    pb[0] = spline(p.keys, t, (k) => k.target[0]);
    pb[1] = spline(p.keys, t, (k) => k.target[1]);
    pb[2] = spline(p.keys, t, (k) => k.target[2]);
    toWorld(tf, base(tf, p.targetS ?? p.s), pb, tgt);
    if (p.shake) {
      // slow, deterministic handheld sway (sum of incommensurate sines)
      const a = p.shake;
      pos.x += a * (Math.sin(raw * 0.73 + 1.1) + 0.5 * Math.sin(raw * 1.91 + 0.3));
      pos.y += a * 0.6 * (Math.sin(raw * 0.97 + 2.3) + 0.4 * Math.sin(raw * 2.37));
      pos.z += a * (Math.sin(raw * 0.61 + 4.2) + 0.5 * Math.sin(raw * 1.53 + 1.7));
      tgt.x += a * 0.5 * Math.sin(raw * 0.83 + 0.9);
      tgt.y += a * 0.4 * Math.sin(raw * 1.13 + 2.9);
    }
    if (!p.inside) {
      const gy = d.ground.heightAt(pos.x, pos.z) + (p.minClearance ?? 0.35);
      if (pos.y < gy) pos.y = gy;
    }
    cam.position.copy(pos);
    cam.up.set(0, 1, 0);
    cam.lookAt(tgt);
    const roll = spline(p.keys, t, (k) => k.roll ?? 0);
    if (roll) cam.rotateZ(-roll * DEG);
    const fov = spline(p.keys, t, (k) => k.fov ?? 50);
    if (Math.abs(cam.fov - fov) > 1e-4) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
    pose.inside = !!p.inside;
    // shadows / LOD concentrate between the camera and what it looks at
    fwd.copy(tgt).sub(pos);
    const dist = fwd.length();
    pose.focus.copy(pos).addScaledVector(fwd.normalize(), Math.min(dist, 60));
  }

  function applyLook(): void {
    if (!lookKeys || !lookKeys.length) return;
    const t = camTime();
    const ks = lookKeys.map((k) => ({ t: k.t, pos: [k.yaw, k.pitch, k.zoom ?? 1] as Vec3, target: [0, 0, 0] as Vec3 }));
    const r = d.rig;
    r.yaw = spline(ks, t, (k) => k.pos[0]) * DEG;
    r.pitch = spline(ks, t, (k) => k.pos[1]) * DEG;
    r.zoom = spline(ks, t, (k) => k.pos[2]);
  }

  return {
    get active() {
      return active;
    },
    get frameIndex() {
      return rollFrame;
    },
    /** Freeze the real-time loop; frames now advance only through step(). */
    begin(o: { fps?: number } = {}) {
      dt = 1 / (o.fps ?? 30);
      active = true;
      rolling = false;
      rollFrame = 0;
      log.length = 0;
      d.stopLoop();
      d.setFixedDt(dt);
      d.rig.director = direct;
      return { dt };
    },
    end() {
      active = false;
      audioRec = null;
      d.setAudioTap(null);
      d.setHudMode(null);
      rolling = false;
      camPath = null;
      lookKeys = null;
      d.rig.director = null;
      d.setFixedDt(null);
      d.startLoop();
    },
    /** Scripted camera (null: back to the selected rig view). */
    path(p: CamPath | null) {
      camPath = p ? { ...p, keys: [...p.keys].sort((a, b) => a.t - b.t) } : null;
      d.rig.director = camPath ? direct : null;
      return !!camPath;
    },
    /** Keyframed free look for the rig cameras (cab, saloon...): yaw / pitch in degrees, zoom factor. */
    look(keys: LookKey[] | null) {
      lookKeys = keys ? [...keys].sort((a, b) => a.t - b.t) : null;
      if (!lookKeys) d.rig.resetLook();
      return !!lookKeys;
    },
    /** Start (or restart) the shot clock: the next step() is frame 0 of the shot; events are logged from here. */
    roll() {
      rolling = true;
      rollFrame = 0;
      log.length = 0;
    },
    /**
     * Run n frames (warm-up when not rolling). With `grab`, return the last one as a data URL (JPEG quality 0–1 or PNG).
     */
    step(n = 1, grab?: { type?: 'image/jpeg' | 'image/png' | 'image/webp'; quality?: number }): string | null {
      if (!active) throw new Error('capture.begin() first');
      for (let i = 0; i < n; i++) {
        applyLook();
        d.frame();
        if (rolling) rollFrame++;
      }
      return grab ? d.renderer.domElement.toDataURL(grab.type ?? 'image/jpeg', grab.quality ?? 0.95) : null;
    },
    /** Present the HUD as in manual driving ('drive') while the autopilot drives; null = the real mode. */
    hudMode(m: 'drive' | 'ride' | null) {
      d.setHudMode(m);
      return m;
    },
    /** Record the audio inputs of every rolled frame (see audioFrames()). */
    recordAudio(on = true) {
      audioRec = on ? [] : null;
      d.setAudioTap(
        on
          ? (f) => {
              if (rolling && audioRec) audioRec.push(structuredClone(f));
            }
          : null,
      );
      return on;
    },
    /** Recorded audio frames (index = rolled frame) — JSON-safe deep copies. */
    audioFrames() {
      return audioRec ?? [];
    },
    /** Simulation events logged while rolling: { f: frame index (0 = first rolled frame), e: event }. */
    events() {
      return log.slice();
    },
  };
}

export type Capture = ReturnType<typeof createCapture>;

import type { SamplesApi, SamplesOptions } from './samples.ts';
import type { EnvState, SimEvent, TrackSurface, TramControlState, TramState, Vec3 } from '../core/contracts.ts';

/** Everything the audio engine needs for one frame. Built by the app from core state; plain data. */
export interface AudioFrame {
  tram: TramState;
  controls: TramControlState;
  env: EnvState;
  listener: { pos: Vec3; forward: Vec3; up: Vec3; inCab: boolean };
  /** Surface under the tram right now (from ITrackPath.surfaceAt). */
  surface: TrackSurface;
  /** Signed track curvature under the tram, 1/m. */
  curvature: number;
  /** Optional: 0 = narrow street canyon .. 1 = open boulevard/square. Default 0.6. */
  openness?: number;
  /** Optional: 0..1 amount of greenery (parks) nearby, drives birds. Default 0.3. */
  greenery?: number;
}

export type EmitterKind = 'car' | 'bus' | 'tramPassBy' | 'crowd' | 'crossingBell' | 'siren' | 'churchBell';

/** Free-form per-kind parameters. Known keys: `speed` (m/s, car/bus/tramPassBy), `throttle` 0..1, `rate` (church bell/crossing bell), `level` 0..2. */
export type EmitterParams = Record<string, number>;

export interface SpatialApi {
  add(id: string, kind: EmitterKind, pos: Vec3): void;
  /** vel in m/s (world) enables doppler. Unspecified params are kept. */
  set(id: string, pos: Vec3, vel?: Vec3, params?: EmitterParams): void;
  remove(id: string): void;
  clear(): void;
  /** Max simultaneous voices (nearest win). Default 10. */
  setBudget(n: number): void;
  readonly activeCount: number;
  readonly emitterCount: number;
}

export interface AudioOptions {
  /** Use an existing context (e.g. OfflineAudioContext). Default: new AudioContext. */
  context?: BaseAudioContext;
  masterVolume?: number;
  /** Max simultaneous world emitter voices. */
  maxSpatialVoices?: number;
  /** Disable speechSynthesis (always off for offline contexts). */
  speech?: boolean;
  /** Random seed for procedural buffers. */
  seed?: number;
  /**
   * Sample layer (pre-recorded announcements, effects and beds from `/assets/audio/manifest.json`).
   * Default: on for a live AudioContext in a browser, off for offline contexts and tests. `false` forces off;
   * `true` or an object forces on (`baseUrl`, or a `manifest`/`buffers` to inject). Missing files fall back to procedural sound.
   */
  samples?: boolean | SamplesOptions;
}

/** Sound groups, individually solo-able for measurement. */
export const GROUPS = [
  'traction', 'brakes', 'rolling', 'joints', 'squeal', 'slip', 'sanding', 'trackBrake', 'hvac', 'wind', 'creaks',
  'doors', 'chimes', 'bell', 'horn', 'alerts', 'cabFx', 'pantograph', 'wipers', 'rain', 'thunder', 'ambience',
  'spatial', 'announce', 'impacts',
] as const;
export type GroupName = (typeof GROUPS)[number];

export interface AudioEngine {
  readonly context: BaseAudioContext;
  resume(): Promise<void>;
  update(dt: number, frame: AudioFrame): void;
  onEvent(e: SimEvent): void;
  setMasterVolume(v: number): void;
  spatial: SpatialApi;
  /** Sample layer status; `await engine.samples.ready` before rendering offline. */
  samples: SamplesApi;
  dispose(): void;
  /** Measurement helpers. */
  debug: {
    /** Only these groups audible (null = all). */
    solo(groups: GroupName[] | null): void;
    /** Analyser on the master output (before destination). */
    master: AnalyserNode;
    /** Approx. count of live nodes created by the engine. */
    nodeCount(): number;
    /** Smoothed cab factor 0 outside .. 1 inside. */
    cab(): number;
  };
}

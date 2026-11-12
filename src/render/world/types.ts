/**
 * Contract for world render parts (track, ground, buildings, props, stations, landmarks, life).
 * OWNED BY THE ORCHESTRATOR. Each part lives in src/render/world/<part>/index.ts and default-exports a
 * `WorldPartFactory`; the loader in src/render/world/index.ts builds them all from the same context.
 */
import type { Group, Material, PerspectiveCamera, Vector3 } from 'three';
import type { EnvState } from '../../core/contracts.ts';
import type { CityLife } from '../../core/life/index.ts';
import type { Simulation } from '../../core/sim/index.ts';
import type { TrackPath } from '../../core/track/index.ts';
import type { GroundModel } from '../../world/ground.ts';
import type { SurfaceMap } from '../../world/surface.ts';
import type { WorldData } from '../../world/schema.ts';
import type { RenderContext } from '../context.ts';
import type { createSkyEnvironment } from '../env/index.ts';

export interface WorldBuildContext {
  ctx: RenderContext;
  world: WorldData;
  /** Track paths by id ('main-out', 'main-in'). */
  tracks: Map<string, TrackPath>;
  /**
   * Single source of truth for ground elevation. EVERYTHING that touches the ground (roads, areas, building
   * bases, trees, furniture, platforms, pedestrians, cars) takes its Y from `ground.heightAt(x, z)`, not from
   * the Y stored in the data, so that parts built independently meet without gaps. At a track centreline the
   * ground equals top-of-rail.
   */
  ground: GroundModel;
  /** Sky module: shared uniforms (wetness, night, …) and `applyWetness(material)` for ground-like surfaces. */
  sky: ReturnType<typeof createSkyEnvironment>;
  /** The running simulation (signals, trams, line). Always present: sandboxes run one on autopilot. */
  sim: Simulation;
  /** Road traffic and pedestrians (src/core/life), already registered with `sim`. Absent when city life is disabled. */
  life?: CityLife;
  /** Finished-surface map near the route (raised pavements): finished surface = ground.heightAt + surface.offsetAt. */
  surface?: SurfaceMap;
}

export interface WorldFrame {
  env: EnvState;
  dt: number;
  /** Seconds of simulation time. */
  time: number;
  camera: PerspectiveCamera;
  /** Player tram nose arc-length on 'main-out' and world position: the centre of interest for LOD/streaming. */
  focusS: number;
  focusPos: Vector3;
}

export interface WorldPart {
  name: string;
  group: Group;
  /** Called every rendered frame. Must not allocate. */
  update?(frame: WorldFrame): void;
  dispose(): void;
}

export type WorldPartFactory = (build: WorldBuildContext) => WorldPart | Promise<WorldPart>;

/**
 * Stacking order for coplanar ground surfaces. Geometry of different layers may overlap at the same height;
 * the higher layer must win without z-fighting. Use `applyLayer(material, LAYER.x)`; never raise geometry by
 * arbitrary epsilons instead. Real height differences (kerbs +0.12 m, platforms +0.30 m) are real geometry.
 *
 * Ownership of the surface: the track part owns everything within 1.6 m of a track centreline (rails + bed);
 * the ground part owns the rest and may draw underneath the track bed (it will be covered).
 */
export const LAYER = { terrain: 0, area: 1, road: 2, sidewalk: 3, marking: 4, trackBed: 5, rail: 6, decal: 7 } as const;

export function applyLayer<T extends Material>(material: T, layer: number): T {
  material.polygonOffset = layer > 0;
  material.polygonOffsetFactor = -layer;
  material.polygonOffsetUnits = -layer * 4;
  return material;
}

/** Real-world vertical dimensions shared by parts, metres. */
export const DIM = { kerb: 0.12, platform: 0.32, railHead: 0.0, wireHeight: 5.9, gauge: 1.435, trackOwnHalfWidth: 1.6 } as const;

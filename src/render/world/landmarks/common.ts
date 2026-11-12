/** Shared types and helpers for the landmark builders. */
import { Group, Mesh, type Material } from 'three';
import type { GroundModel } from '../../../world/ground.ts';
import type { WorldData } from '../../../world/schema.ts';
import type { LandmarkMaterials } from './materials.ts';
import { Mesher } from './mesher.ts';

export interface BuildEnv {
  ground: GroundModel;
  world: WorldData;
  mats: LandmarkMaterials;
  /** quest tier: fewer segments, no shadows. */
  cheap: boolean;
  shadows: boolean;
  /** Nearest distance from (x, z) to the player's track centrelines (both tracks), metres. */
  trackDist(x: number, z: number): number;
}

/** One landmark: a near and an optional far representation, switched on the camera distance to `center`. */
export interface Landmark {
  name: string;
  center: [number, number, number];
  near: Group;
  far: Group | null;
  /** Camera distance beyond which `far` replaces `near`. */
  farFrom: number;
  /** Camera distance beyond which nothing is drawn. */
  hideFrom: number;
}

/** A set of meshers, one per material, turned into meshes of a group. */
export class Batch {
  readonly m = new Map<Material, Mesher>();
  get(mat: Material): Mesher {
    let x = this.m.get(mat);
    if (!x) this.m.set(mat, (x = new Mesher()));
    return x;
  }
  build(name: string, opts: { cast?: boolean; receive?: boolean; noCast?: Set<Material> } = {}): Group {
    const g = new Group();
    g.name = name;
    for (const [mat, ms] of this.m) {
      if (ms.empty) continue;
      const mesh = new Mesh(ms.geometry(), mat);
      mesh.name = `${name}:${(mat as Material & { name: string }).name || mat.type}`;
      mesh.castShadow = !!opts.cast && !opts.noCast?.has(mat) && !(mat.transparent);
      mesh.receiveShadow = !!opts.receive;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      g.add(mesh);
    }
    return g;
  }
}

export const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

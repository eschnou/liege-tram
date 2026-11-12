/**
 * Far LOD of the track bed: one coarse strip per track (rows every ~6 m, vertex colour = mean albedo of the surface)
 * for everything beyond the split distance, where rails are sub-pixel. Fragments closer than the split are discarded
 * and the detailed chunks discard theirs beyond it, so the two never overlap. One draw call for the whole line.
 */
import { MeshStandardMaterial, type IUniform, type WebGLProgramParametersWithUniforms } from 'three';
import type { TrackSurface } from '../../../core/contracts.ts';
import type { GroundModel } from '../../../world/ground.ts';
import type { Builder } from './builder.ts';
import type { TrackLayout } from './layout.ts';

const MEAN: Record<TrackSurface, number[]> = {
  grass: [0.125, 0.195, 0.042],
  concrete: [0.31, 0.26, 0.185],
  paved: [0.2, 0.185, 0.165],
  asphalt: [0.055, 0.055, 0.058],
  ballast: [0.17, 0.165, 0.16],
};

export function buildFar(layouts: TrackLayout[], ground: GroundModel, b: Builder): void {
  for (const L of layouts) {
    const st = L.stations;
    let prev: number[] | null = null;
    let prevKind: TrackSurface | null = null;
    let lastS = -1e9;
    for (let i = 0; i + 1 < st.length; i++) {
      const kind = L.surf[i];
      const last = i + 2 === st.length;
      const boundary = kind !== prevKind;
      if (!boundary && !last && st[i + 1].s - lastS < 6 && L.surf[i + 1] === kind) continue;
      const c = MEAN[kind];
      b.hard(c[0], c[1], c[2], kind === 'grass' ? 0.95 : 0.85, 0);
      const row = (k: number) => {
        const a = st[k];
        const ids: number[] = [];
        for (const lat of [-a.eR, 0, a.eL]) {
          const x = a.x + a.lx * lat, z = a.z + a.lz * lat;
          ids.push(b.v(x, ground.heightAt(x, z), z, 0, 1, 0));
        }
        return ids;
      };
      const r0 = boundary || !prev ? row(i) : prev;
      const r1 = row(i + 1);
      b.quadN(r0[0], r0[1], r1[1], r1[0], 0, 1, 0);
      b.quadN(r0[1], r0[2], r1[2], r1[1], 0, 1, 0);
      prev = r1;
      prevKind = kind;
      lastS = st[i + 1].s;
    }
  }
}

export function createFarMaterial(split: IUniform<number>): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 });
  m.name = 'track-far';
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uTSplit = split;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aMisc;\nvarying float vRough;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRough = aMisc.x;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uTSplit;\nvarying float vRough;')
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nif (length(vViewPosition) < uTSplit) discard;')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = vRough;');
  };
  m.customProgramCacheKey = () => 'track-far';
  return m;
}

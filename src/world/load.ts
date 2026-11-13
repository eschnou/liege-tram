/** Fetches the world data written by tools/pipeline (world.json + terrain.bin). No three.js, browser or Node 18+. */
import { applyFacades, loadFacades } from './facades.ts';
import type { WorldData } from './schema.ts';

export interface LoadedWorld {
  world: WorldData;
  /** `world.terrain.cols * world.terrain.rows` heights, row-major from the north-west corner. */
  terrain: Float32Array;
}

/** `facades: false` skips the surveyed street fronts (to compare with the purely procedural city). */
export async function loadWorld(baseUrl = '/data/', opts: { facades?: boolean } = {}): Promise<LoadedWorld> {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const jr = await fetch(`${base}world.json`);
  if (!jr.ok) throw new Error(`loadWorld: ${base}world.json -> HTTP ${jr.status}`);
  const world = (await jr.json()) as WorldData;
  if (opts.facades !== false) applyFacades(world, await loadFacades(base));
  const tr = await fetch(`${base}${world.terrain.file}`);
  if (!tr.ok) throw new Error(`loadWorld: ${base}${world.terrain.file} -> HTTP ${tr.status}`);
  const buf = await tr.arrayBuffer();
  const need = world.terrain.cols * world.terrain.rows;
  if (buf.byteLength < need * 4) throw new Error(`loadWorld: terrain file has ${buf.byteLength / 4} samples, expected ${need}`);
  return { world, terrain: new Float32Array(buf, 0, need) };
}

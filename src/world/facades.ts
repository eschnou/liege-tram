/**
 * Surveyed street fronts (`facades.json`, written by tools/facade-survey): a small optional file keyed by building id,
 * merged into the world data at load so that regenerating world.json does not lose it. No three.js, browser or Node.
 */
import type { FacadeSurveyFile, WorldData } from './schema.ts';

/** Sets `building.facade` for every surveyed building that still exists; returns how many were applied. */
export function applyFacades(world: Pick<WorldData, 'buildings'>, file: FacadeSurveyFile | null | undefined): number {
  if (!file || file.version !== 1) return 0;
  let n = 0;
  for (const b of world.buildings) {
    const f = file.buildings[b.id];
    if (!f) continue;
    b.facade = f;
    n++;
  }
  return n;
}

/** Fetches the survey; a missing file is not an error (the grammar then guesses everything). */
export async function loadFacades(baseUrl = '/data/'): Promise<FacadeSurveyFile | null> {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  try {
    const r = await fetch(`${base}facades.json`);
    if (!r.ok || !(r.headers.get('content-type') ?? '').includes('json')) return null;
    return (await r.json()) as FacadeSurveyFile;
  } catch {
    return null;
  }
}

/**
 * Download the selected Microsoft Rocketbox characters and animation clips (MIT licence) into the git-ignored cache
 * tools/bake-people/.cache/. Only what `cast.json` and `clips.ts` name is fetched; files already present are skipped.
 *
 *   node tools/bake-people/fetch.ts
 *
 * Source: https://github.com/microsoft/Microsoft-Rocketbox (master), raw files from raw.githubusercontent.com.
 * Requests carry a generic User-Agent and nothing else.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SOURCE_CLIPS } from './clips.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE = join(HERE, '.cache');
const REPO = 'microsoft/Microsoft-Rocketbox';
const RAW = `https://raw.githubusercontent.com/${REPO}/master/`;
const UA = { 'User-Agent': 'Mozilla/5.0 (asset-fetch)' };

export interface CastEntry { id: string; dir: string; sex: 'f' | 'm'; age: string; note: string }
export const CAST: CastEntry[] = JSON.parse(readFileSync(join(HERE, 'cast.json'), 'utf8'));

async function tree(): Promise<{ path: string; size?: number; type: string }[]> {
  const f = join(CACHE, 'tree.json');
  if (!existsSync(f)) {
    const r = await fetch(`https://api.github.com/repos/${REPO}/git/trees/master?recursive=1`, { headers: UA });
    if (!r.ok) throw new Error(`tree: ${r.status}`);
    writeFileSync(f, Buffer.from(await r.arrayBuffer()));
  }
  return JSON.parse(readFileSync(f, 'utf8')).tree;
}

async function get(path: string, out: string, size?: number): Promise<void> {
  if (existsSync(out) && (size === undefined || statSync(out).size === size)) return;
  mkdirSync(dirname(out), { recursive: true });
  const url = RAW + path.split('/').map(encodeURIComponent).join('/');
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(url, { headers: UA });
    if (r.ok) {
      const b = Buffer.from(await r.arrayBuffer());
      writeFileSync(out, b);
      console.log(`  ${path} (${(b.length / 1e6).toFixed(1)} MB)`);
      return;
    }
    console.warn(`  retry ${path}: ${r.status}`);
  }
  throw new Error(`failed: ${path}`);
}

/** Files of one character we use: the skinned mesh (Export/<id>.fbx) and the colour + opacity textures. */
export function characterFiles(t: { path: string; size?: number }[], c: CastEntry) {
  const base = `Assets/Avatars/${c.dir}/${c.id}/`;
  const want = (p: string) => p === `${base}Export/${c.id}.fbx` || (p.startsWith(`${base}Textures/`) && /_(body|head|opacity)_color\.tga$/.test(p) && !/glasses/.test(p));
  return t.filter((e) => want(e.path));
}

async function main(): Promise<void> {
  const t = await tree();
  await get('LICENSE.md', join(CACHE, 'LICENSE.md'));
  for (const c of CAST) {
    console.log(c.id);
    for (const e of characterFiles(t, c)) await get(e.path, join(CACHE, 'rb', c.id, e.path.split('/').pop()!), e.size);
  }
  console.log('clips');
  for (const name of SOURCE_CLIPS) {
    const e = t.find((x) => x.path.startsWith('Assets/Animations/') && x.path.endsWith(`/${name}.max.fbx`));
    if (!e) throw new Error(`clip not found: ${name}`);
    await get(e.path, join(CACHE, 'anim', `${name}.fbx`), e.size);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();

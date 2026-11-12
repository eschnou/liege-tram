/**
 * People bake: Microsoft Rocketbox characters (MIT) → crowd assets for the 'life' world part.
 *
 *   node tools/bake-people/fetch.ts      # once: download the cast and clips into .cache/
 *   node tools/bake-people/bake.ts       # writes public/assets/life/people/*
 *
 * Output (public/assets/life/people/):
 *   people.json      manifest: bones, classes (rest skeletons + per-clip measures), clips, characters (atlas slot,
 *                    clothing clusters, LOD ranges in people.bin)
 *   people.bin       geometry: per character and LOD, separate attribute streams (position f32×3, normal i8×4,
 *                    atlas uv u16×2, bone indices u8×4, weights u8×4, part u8) + u16 indices
 *   anim.bin         clips for the female and male sets: per frame int16 root, translation deltas, quaternions
 *                    (expanded into dual-quaternion bone textures at load, per skeleton class)
 *   atlas.webp       desktop colour atlas (slot per character: body 512², head 512², hair 512²; body alpha = clothing mask)
 *   atlas-quest.webp the same at half resolution
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { Matrix4, Vector3 } from 'three';
import { loadFbx } from './fbx.ts';
import { CAST } from './fetch.ts';
import { CLIPS, type ClipDef } from './clips.ts';
import { BI, BONES, NB, POS_BONES, Rig, skeletonOf, type Skel } from './skeleton.ts';
import { extractMesh, makeLod, PART, type CharMesh, type Lod } from './geo.ts';
import { blit, slotImages } from './tex.ts';
import { buildClip, encodeFrames, FRAME_I16, measure, type ClipOut } from './anim.ts';
import { readdirSync, statSync } from 'node:fs';
import { SOURCE_CLIPS } from './clips.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE = join(HERE, '.cache');
const OUT = join(HERE, '../../public/assets/life/people');
mkdirSync(OUT, { recursive: true });

const S = 512, H = 512, SLOT_W = 2 * S + H, SLOT_H = S, COLS = 4;
const ROWS = Math.ceil(CAST.length / COLS);
const AW = COLS * SLOT_W, AH = ROWS * SLOT_H;
const LODS = [
  { budget: 6000, hair: -1, error: 0.01 }, // near: everything up to 6k triangles (hair kept in proportion)
  { budget: 1100, hair: 0.14, error: 1 },
  { budget: 300, hair: 0, error: 1 },
];

// ───────── binary writer
const chunks: Buffer[] = [];
let binLen = 0;
function put(a: ArrayBufferView): number {
  const off = binLen;
  const b = Buffer.from(a.buffer, a.byteOffset, a.byteLength);
  chunks.push(b);
  binLen += b.length;
  const pad = (4 - (binLen % 4)) % 4;
  if (pad) {
    chunks.push(Buffer.alloc(pad));
    binLen += pad;
  }
  return off;
}

interface ClassInfo { name: string; set: 'f' | 'm'; sk: Skel; rep: CharMesh }
const classes = new Map<string, ClassInfo>();
const classOf = (c: (typeof CAST)[number]) => (c.age === 'child' ? (c.sex === 'f' ? 'girl' : 'boy') : c.sex);

function texFiles(id: string) {
  const dir = join(CACHE, 'rb', id);
  const f = readdirSync(dir);
  const find = (re: RegExp) => f.find((n) => re.test(n) && !/glasses/.test(n));
  const body = find(/_body_color\.tga$/), head = find(/_head_color\.tga$/), hair = find(/_opacity_color\.tga$/);
  if (!body || !head) throw new Error(`${id}: textures missing`);
  return { body: join(dir, body), head: join(dir, head), hair: hair ? join(dir, hair) : null };
}

function lodStreams(m: CharMesh, lod: Lod, slot: [number, number]) {
  const n = lod.verts.length;
  const pos = new Float32Array(n * 3), nrm = new Int8Array(n * 4), uv = new Uint16Array(n * 2), bones = new Uint8Array(n * 4), weights = new Uint8Array(n * 4), part = new Uint8Array(n);
  const [sx, sy] = slot;
  let r = 0;
  for (let i = 0; i < n; i++) {
    const v = lod.verts[i];
    for (let k = 0; k < 3; k++) {
      pos[i * 3 + k] = m.pos[v * 3 + k];
      nrm[i * 4 + k] = Math.round(m.nrm[v * 3 + k] * 127);
    }
    const p = m.part[v];
    part[i] = p;
    const rx = sx + (p === PART.head ? S : p === PART.hair ? 2 * S : 0), rw = p === PART.hair ? H : S;
    const u = (rx + m.uv[v * 2] * rw) / AW;
    const yTop = sy + (1 - m.uv[v * 2 + 1]) * rw;
    const t = 1 - yTop / AH;
    uv[i * 2] = Math.round(Math.max(0, Math.min(1, u)) * 65535);
    uv[i * 2 + 1] = Math.round(Math.max(0, Math.min(1, t)) * 65535);
    let sum = 0, big = 0;
    for (let k = 0; k < 4; k++) {
      bones[i * 4 + k] = m.idx[v * 4 + k];
      weights[i * 4 + k] = Math.round(m.w[v * 4 + k] * 255);
      sum += weights[i * 4 + k];
      if (weights[i * 4 + k] > weights[i * 4 + big]) big = k;
    }
    weights[i * 4 + big] += 255 - sum;
    r = Math.max(r, Math.hypot(pos[i * 3], pos[i * 3 + 1] - 0.9, pos[i * 3 + 2]));
  }
  return {
    vertices: n, indices: lod.index.length, radius: +r.toFixed(3),
    pos: put(pos), nrm: put(nrm), uv: put(uv), bones: put(bones), weights: put(weights), part: put(part), index: put(lod.index),
  };
}

async function main(): Promise<void> {
  const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
  const t0 = performance.now();
  const atlas = new Uint8Array(AW * AH * 4);
  const chars: unknown[] = [];
  for (const [ci, c] of CAST.entries()) {
    if (only && c.id !== only && ci > 0) continue;
    const t1 = performance.now();
    const root = loadFbx(join(CACHE, 'rb', c.id, `${c.id}.fbx`));
    const mesh = extractMesh(root);
    const cls = classOf(c);
    if (!classes.has(cls)) classes.set(cls, { name: cls, set: c.sex, sk: skeletonOf(root), rep: mesh });
    // hair cards: bend their normals towards the skull's radial direction (soft, volume-like lighting, no facets)
    {
      const hw = classes.get(cls)!.sk.world[BI.Bip01_Head].elements;
      const hc = new Vector3(hw[12], hw[13] + 0.09, hw[14]);
      const r = new Vector3(), n = new Vector3();
      for (let v = 0; v < mesh.part.length; v++) {
        if (mesh.part[v] !== PART.hair) continue;
        r.fromArray(mesh.pos, v * 3).sub(hc).normalize();
        n.fromArray(mesh.nrm, v * 3);
        if (n.dot(r) < 0) n.negate();
        n.multiplyScalar(0.3).addScaledVector(r, 0.7).normalize().toArray(mesh.nrm, v * 3);
      }
    }
    const slot: [number, number] = [(ci % COLS) * SLOT_W, Math.floor(ci / COLS) * SLOT_H];
    const total = mesh.tris.reduce((s, t) => s + t.length, 0) / 3;
    const lods = [];
    for (const L of LODS) {
      const hairShare = L.hair < 0 ? mesh.tris[2].length / 3 / total : L.hair;
      const lod = await makeLod(mesh, L.budget, hairShare, L.error);
      lods.push(lodStreams(mesh, lod, slot));
    }
    const img = await slotImages(texFiles(c.id), mesh, S, H);
    blit(atlas, AW, slot[0], slot[1], img.body, S);
    blit(atlas, AW, slot[0] + S, slot[1], img.head, S);
    if (img.hair) blit(atlas, AW, slot[0] + 2 * S, slot[1], img.hair, H);
    chars.push({
      id: c.id, sex: c.sex, age: c.age, note: c.note, cls, height: +mesh.height.toFixed(3),
      skin: img.skin, clusters: img.clusters, hair: img.hair !== null, lods,
    });
    console.log(`${c.id.padEnd(20)} ${cls.padEnd(4)} tris ${total} → ${lods.map((l) => l.indices / 3).join(' / ')}  h ${mesh.height.toFixed(2)} m  clusters ${img.clusters.map((k) => `${k.frac}${k.lower > 0.5 ? 'L' : 'U'}`).join(' ')}  ${((performance.now() - t1) / 1000).toFixed(1)} s`);
  }

  // ───────── animation
  const sets = { f: classes.get('f')!.sk, m: classes.get('m')!.sk };
  const clipOut: Record<'f' | 'm', ClipOut[]> = { f: [], m: [] };
  let nFrames = 0;
  for (const s of ['f', 'm'] as const) {
    for (const def of CLIPS) {
      const c = buildClip(CACHE, s, def, sets[s]);
      clipOut[s].push(c);
      nFrames += c.frames.length;
    }
  }
  const anim = new Int16Array(nFrames * FRAME_I16);
  let o = 0;
  const setInfo: Record<string, unknown> = {};
  for (const s of ['f', 'm'] as const) {
    const start = o / FRAME_I16;
    const list = clipOut[s].map((c) => {
      const off = o / FRAME_I16 - start;
      o = encodeFrames(c.frames, anim, o);
      return { frames: c.frames.length, offset: off, duration: +c.duration.toFixed(4) };
    });
    setInfo[s] = { start, frames: o / FRAME_I16 - start, clips: list };
  }
  writeFileSync(join(OUT, 'anim.bin'), Buffer.from(anim.buffer));

  // props grips (per set, in the right hand's bone frame): umbrella shaft, phone
  const grips: Record<string, unknown> = {};
  for (const s of ['f', 'm'] as const) {
    const rig = new Rig(sets[s]);
    const grip = (clipName: string, frame: number, side: 'L' | 'R', dirOf: (r: Rig) => Vector3) => {
      const c = clipOut[s][CLIPS.findIndex((d) => d.name === clipName)];
      rig.set(c.frames[Math.min(frame, c.frames.length - 1)]);
      const hand = rig.bones[BI[`Bip01_${side}_Hand`]].matrixWorld;
      const inv = new Matrix4().copy(hand).invert();
      const palm = rig.pos(`Bip01_${side}_Hand`).add(rig.pos(`Bip01_${side}_Finger2`)).multiplyScalar(0.5);
      const rot = new Matrix4().extractRotation(inv);
      return { pos: palm.applyMatrix4(inv).toArray().map((v) => +v.toFixed(4)), dir: dirOf(rig).applyMatrix4(rot).normalize().toArray().map((v) => +v.toFixed(4)) };
    };
    grips[s] = {
      umbrella: grip('walkUmbrella', 0, 'L', () => new Vector3(0, 1, 0.12)),
      phone: grip('phone', 40, 'R', (r) => r.pos('Bip01_Head').sub(r.pos('Bip01_R_Hand'))),
    };
  }

  const clsList = [...classes.values()].map((c) => {
    const ref = sets[c.set];
    const k = c.sk.restPos[0].y / ref.restPos[0].y;
    const mes = clipOut[c.set].map((clip) => measure(clip, c.sk, k, c.rep));
    return {
      name: c.name, set: c.set, k: +k.toFixed(4),
      restPos: c.sk.restPos.flatMap((p) => p.toArray().map((v) => +v.toFixed(5))),
      restQuat: c.sk.restQuat.flatMap((q) => q.toArray().map((v) => +v.toFixed(6))),
      clips: mes.map((m) => ({ yOff: +m.yOff.toFixed(4), stride: +m.stride.toFixed(4), seat: +m.seat.toFixed(4), seatZ: +m.seatZ.toFixed(4) })),
    };
  });

  writeFileSync(join(OUT, 'people.bin'), Buffer.concat(chunks));
  const manifest = {
    version: 1,
    source: 'Microsoft Rocketbox Avatar Library (MIT) — see ../SOURCES.md',
    bones: BONES,
    parent: classes.get('f')!.sk.parent,
    posBones: POS_BONES,
    frameI16: FRAME_I16,
    clips: CLIPS.map((d: ClipDef) => ({ name: d.name, fps: d.fps, loop: d.loop, gait: !!d.gait })),
    sets: setInfo,
    classes: clsList,
    grips,
    atlas: { file: 'atlas.webp', quest: 'atlas-quest.webp', width: AW, height: AH, slot: [SLOT_W, SLOT_H], body: S, hair: H },
    characters: chars,
  };
  writeFileSync(join(OUT, 'people.json'), JSON.stringify(manifest));

  // ───────── atlases
  const raw = { raw: { width: AW, height: AH, channels: 4 as const } };
  const webp = { quality: 86, alphaQuality: 100, effort: 5, exact: true };
  await sharp(Buffer.from(atlas.buffer), raw).webp(webp).toFile(join(OUT, 'atlas.webp'));
  // half resolution: colour and alpha resized separately (no premultiplication through the mask / hair alpha)
  const half = { width: AW / 2, height: AH / 2 };
  const rgb = await sharp(Buffer.from(atlas.buffer), raw).removeAlpha().resize(half.width, half.height, { kernel: 'lanczos3' }).raw().toBuffer();
  const alpha = await sharp(Buffer.from(atlas.buffer), raw).extractChannel(3).resize(half.width, half.height, { kernel: 'lanczos3' }).raw().toBuffer();
  const q = Buffer.alloc(half.width * half.height * 4);
  for (let i = 0; i < half.width * half.height; i++) {
    q[i * 4] = rgb[i * 3]; q[i * 4 + 1] = rgb[i * 3 + 1]; q[i * 4 + 2] = rgb[i * 3 + 2]; q[i * 4 + 3] = alpha[i];
  }
  await sharp(q, { raw: { ...half, channels: 4 } }).webp({ ...webp, quality: 84 }).toFile(join(OUT, 'atlas-quest.webp'));
  writeSources(clipOut);
  console.log(`bones ${NB}, frames ${nFrames}, geometry ${(binLen / 1e6).toFixed(2)} MB, anim ${(anim.byteLength / 1e6).toFixed(2)} MB, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
}

await main();

/** public/assets/life/SOURCES.md: every source file of the baked people, with its author and licence. */
function writeSources(_clips: unknown): void {
  const raw = 'https://raw.githubusercontent.com/microsoft/Microsoft-Rocketbox/master/';
  const tree: { path: string }[] = JSON.parse(readFileSync(join(CACHE, 'tree.json'), 'utf8')).tree;
  const lines: string[] = [];
  lines.push('# City life assets — sources and licences', '');
  lines.push('Everything under `public/assets/life/people/` is generated by `tools/bake-people/` (fetch.ts downloads, bake.ts converts:');
  lines.push('decimated levels of detail, downscaled colour atlases with a clothing mask, motion clips re-timed and retargeted to');
  lines.push('four skeleton classes, a few clips composed / IK-adjusted from the originals). Props (umbrella, phone, backpack) are');
  lines.push('generated in code (`src/render/world/life/people/assets.ts`).', '');
  lines.push('## Microsoft Rocketbox Avatar Library', '');
  lines.push('- Repository: https://github.com/microsoft/Microsoft-Rocketbox (branch master, archived; commit tree read on 2026-11-12)');
  lines.push('- Authors: Microsoft Research and the Rocketbox Studios team (Markus Wojcik et al.); animations released 4/2022.');
  lines.push('- Licence: MIT — full text below. Paper: Gonzalez-Franco M. et al., "The Rocketbox library and the utility of freely');
  lines.push('  available rigged avatars", Frontiers in Virtual Reality (2020), doi:10.3389/frvir.2020.561558.', '');
  lines.push('### Characters (mesh `Export/<id>.fbx`, textures `*_body_color.tga`, `*_head_color.tga`, `*_opacity_color.tga`)', '');
  lines.push('| character | used as | files |', '|---|---|---|');
  for (const c of CAST) {
    const base = `Assets/Avatars/${c.dir}/${c.id}/`;
    const files = tree.filter((e) => e.path.startsWith(base) && (e.path.endsWith(`Export/${c.id}.fbx`) || (/_(body|head|opacity)_color\.tga$/.test(e.path) && !/glasses/.test(e.path))));
    lines.push(`| ${c.id} | ${c.age}, ${c.note} | ${files.map((f) => `[${f.path.slice(base.length)}](${raw}${f.path.split('/').map(encodeURIComponent).join('/')})`).join('<br>')} |`);
  }
  lines.push('', '### Animation clips (`Assets/Animations/…/<name>.max.fbx`)', '');
  for (const n of SOURCE_CLIPS) {
    const e = tree.find((x) => x.path.startsWith('Assets/Animations/') && x.path.endsWith(`/${n}.max.fbx`));
    if (e) lines.push(`- [${e.path.slice('Assets/Animations/'.length)}](${raw}${e.path.split('/').map(encodeURIComponent).join('/')})`);
  }
  lines.push('', 'Derived clips: walkUmbrella (walk + left arm of umbrella_idle_01), walkPhone (walk_slow + arms/head of');
  lines.push('cell_phone_textmessage), walkPush / walkCase / walkLeash / rail / scooter / wheel (source clip + two-bone IK on the');
  lines.push('arms), cycle (sit_chair pose + IK legs on the crank, arms on the bars).', '');
  lines.push('### MIT licence (LICENSE.md of the repository)', '', '```', readFileSync(join(CACHE, 'LICENSE.md'), 'utf8').trim(), '```', '');
  const out = join(OUT, '..', 'SOURCES.md');
  writeFileSync(out, lines.join('\n'));
  void statSync;
}

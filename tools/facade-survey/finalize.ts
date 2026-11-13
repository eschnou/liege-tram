/**
 * Step 3 of the façade survey: readings → public/data/facades.json.
 *
 *   node tools/facade-survey/finalize.ts [--exclude=<building>_<edge>,...]   (fronts whose reading is not trusted)
 *
 * Reads .cache/readings/<building>_<edge>.json (one JSON object per street front, written by the reader following
 * prompt.md), validates and clamps every field, keeps one front per building (the longest) and writes the small
 * file the game merges into the world at load. A lone shop with unreadable lettering keeps its OpenStreetMap name.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import type { FacadeFamily, FacadeMaterial, FacadeSurvey, FacadeSurveyFile, GroundItem } from '../../src/world/schema.ts';
import type { CropInfo } from './rectify.ts';
import { CACHE } from './world.ts';

const FAMILIES: readonly FacadeFamily[] = ['terrace', 'bourgeois', 'interwar', 'slab', 'modern', 'office', 'contemporary', 'institutional', 'industrial', 'house'];
const MATERIALS: readonly FacadeMaterial[] = ['brick', 'bluestone', 'limestone', 'render', 'concrete', 'glass', 'metal', 'boards'];
const col = (c: unknown): string | undefined => (typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c.toLowerCase() : undefined);
const num = (v: unknown, a: number, b: number): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : undefined);
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | undefined => (typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : undefined);
const mat = (m: unknown): { material: FacadeMaterial; colour: string } | undefined => {
  const o = m as { material?: unknown; colour?: unknown } | undefined;
  const material = oneOf(o?.material, MATERIALS);
  const colour = col(o?.colour);
  return material && colour ? { material, colour } : undefined;
};

/** Drops undefined values so the file stays small. */
function clean<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k];
  return o;
}

export function validate(raw: Record<string, unknown>, info: CropInfo): FacadeSurvey | null {
  if (raw.skip || raw.unsure) return null;
  const w = raw.window as Record<string, unknown> | undefined;
  const c = raw.cornice as Record<string, unknown> | undefined;
  const ground: GroundItem[] = [];
  for (const it of (Array.isArray(raw.ground) ? raw.ground : []) as Record<string, unknown>[]) {
    const type = oneOf(it.type, ['shop', 'door', 'garage', 'window', 'wall'] as const);
    const width = num(it.w, 0.05, 100);
    if (!type || !width) continue;
    const name = typeof it.name === 'string' && it.name.trim().length > 0 && it.name.length <= 40 ? it.name.trim() : undefined;
    ground.push(clean({
      type, w: width,
      name: type === 'shop' ? name : undefined,
      trade: type === 'shop' && typeof it.trade === 'string' ? it.trade.toLowerCase().replace(/[^a-z_]/g, '') : undefined,
      fascia: type === 'shop' ? col(it.fascia) : undefined,
      text: type === 'shop' ? col(it.text) : undefined,
      awning: type === 'shop' ? col(it.awning) : undefined,
      colour: type === 'door' || type === 'garage' ? col(it.colour) : undefined,
    }));
  }
  const cornKind = oneOf(c?.kind, ['wood', 'stone', 'slab', 'none'] as const);
  return clean<FacadeSurvey>({
    edge: info.edge,
    len: info.len,
    family: oneOf(raw.family, FAMILIES),
    upperFloors: num(raw.upperFloors, 0, 40) !== undefined ? Math.round(num(raw.upperFloors, 0, 40)!) : undefined,
    groundRatio: num(raw.groundRatio, 0.05, 0.95),
    bays: num(raw.bays, 1, 60) !== undefined ? Math.round(num(raw.bays, 1, 60)!) : undefined,
    wall: mat(raw.wall),
    trim: mat(raw.trim),
    plinth: col(raw.plinth),
    frame: col(raw.frame),
    window: w && oneOf(w.kind, ['punched', 'ribbon', 'curtain'] as const)
      ? clean({
          kind: oneOf(w.kind, ['punched', 'ribbon', 'curtain'] as const)!,
          w: num(w.w, 0.15, 0.98), h: num(w.h, 0.15, 0.95),
          lintel: oneOf(w.lintel, ['flat', 'keystone', 'segmental', 'none'] as const),
          surround: typeof w.surround === 'boolean' ? w.surround : undefined,
        })
      : undefined,
    bands: typeof raw.bands === 'boolean' ? raw.bands : undefined,
    cornice: cornKind ? clean({ kind: cornKind, colour: col(c?.colour) }) : undefined,
    balcony: oneOf(raw.balcony, ['none', 'piano', 'balconnets', 'ribbon', 'loggia'] as const),
    bow: typeof raw.bow === 'boolean' ? raw.bow : undefined,
    dormers: typeof raw.dormers === 'boolean' ? raw.dormers : undefined,
    ground: ground.length ? ground : undefined,
    src: { pano: info.pano, date: info.date },
  });
}

if (import.meta.main) {
  const dir = `${CACHE}/readings`;
  const index = JSON.parse(readFileSync(`${CACHE}/crops/index.json`, 'utf8')) as CropInfo[];
  const byKey = new Map(index.filter((c) => c.view === 0).map((c) => [`${c.building}_${c.edge}`, c]));
  const out: FacadeSurveyFile = {
    version: 1,
    attribution: 'Street fronts described from Panoramax photos (CC BY-SA 4.0, contributors named in tools/facade-survey) — https://panoramax.xyz',
    buildings: {},
  };
  let skipped = 0, bad = 0, fronts = 0;
  const authors = new Set<string>();
  const exclude = new Set((process.argv.find((a) => a.startsWith('--exclude='))?.slice(10) ?? '').split(',').filter(Boolean));
  let excluded = 0;
  for (const f of existsSync(dir) ? readdirSync(dir).filter((x) => x.endsWith('.json')).sort() : []) {
    if (exclude.has(f.replace(/\.json$/, ''))) {
      excluded++;
      continue;
    }
    const info = byKey.get(f.replace(/\.json$/, ''));
    if (!info) continue;
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')) as Record<string, unknown>;
    } catch {
      bad++;
      continue;
    }
    const s = validate(raw, info);
    if (!s) {
      skipped++;
      continue;
    }
    fronts++;
    authors.add(info.author);
    // a single shop whose lettering could not be read keeps the name the map already knows
    const shops = (s.ground ?? []).filter((g) => g.type === 'shop');
    if (shops.length === 1 && !shops[0].name && info.current.shopName && /^(shop|amenity|craft)=/.test(info.current.groundUse ?? '')) {
      shops[0].name = info.current.shopName;
      shops[0].trade ??= info.current.groundUse!.split('=')[1];
    }
    const prev = out.buildings[info.building];
    if (!prev || prev.len < s.len) out.buildings[info.building] = s;
  }
  out.attribution = `Street fronts described from Panoramax photos (CC BY-SA 4.0) by ${[...authors].sort().join(', ')} — https://panoramax.xyz`;
  writeFileSync('public/data/facades.json', JSON.stringify(out));
  console.log(`${fronts} fronts read, ${skipped} skipped or flagged unsure by the reader, ${excluded} excluded, ${bad} unreadable files → ${Object.keys(out.buildings).length} buildings in public/data/facades.json`);
}

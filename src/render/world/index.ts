/**
 * City renderer foundation: discovers world parts, builds them from one `WorldBuildContext`, isolates their failures
 * and reports what each one costs.
 *
 *   const world = await createWorld(build);            // all parts except 'massing'
 *   const world = await createWorld(build, { parts: ['massing', 'track'] });
 *   scene.add(world.group);
 *   // per rendered frame, after the camera has been placed:
 *   world.update(frame);                               // WorldFrame, see types.ts
 *   world.measure();                                   // refresh triangles / draw calls
 *   world.parts.forEach((p) => console.log(p.name, p.status, p.buildMs, p.triangles, p.drawCalls));
 *
 * A part is `src/render/world/<name>/index.ts` with `export default (build) => WorldPart | Promise<WorldPart>`
 * (`WorldPartFactory`, types.ts). Parts are found with `import.meta.glob('./*\/index.ts')` (lazy: nothing is
 * imported, so a half-written part cannot break the others, and nothing unrequested is bundled into the first
 * paint). Each part's `group` is added to `world.group`.
 *
 * Failure policy: a part that throws while being imported, built, updated or disposed is logged with its name
 * (`console.error('[world] part "x" ...')`), marked `status: 'failed'` (build) or `'disabled'` (update), its group is
 * hidden/removed, and every other part keeps running.
 */
import { Group, InstancedMesh, type BufferGeometry, type Material, type Mesh, type Object3D } from 'three';
import type { WorldBuildContext, WorldFrame, WorldPart, WorldPartFactory } from './types.ts';

export type { WorldBuildContext, WorldFrame, WorldPart, WorldPartFactory } from './types.ts';
export { LAYER, DIM, applyLayer } from './types.ts';

const loaders = import.meta.glob<{ default: WorldPartFactory }>('./*/index.ts');
const NAME_RE = /^\.\/([^/]+)\/index\.ts$/;

/** Part names found on disk (alphabetical). */
export function availableParts(): string[] {
  return Object.keys(loaders).map((k) => NAME_RE.exec(k)?.[1] ?? k).sort();
}

export interface WorldPartInfo {
  name: string;
  /** 'ok' = running; 'failed' = import/build threw; 'disabled' = update (or dispose) threw. */
  status: 'ok' | 'failed' | 'disabled';
  error?: string;
  /** Import + factory time in ms (awaits included). */
  buildMs: number;
  /** Exponential moving average of `update()` in ms. */
  updateMs: number;
  /** Visible triangles in the main pass (instances counted). Refreshed by `World.measure()`. */
  triangles: number;
  /** Visible draw calls in the main pass (one per mesh/line/points, one per geometry group for multi-material). */
  drawCalls: number;
  /** Subset of `drawCalls` that also render in the sun shadow pass (castShadow). */
  shadowDrawCalls: number;
  part: WorldPart | null;
}

export interface World {
  group: Group;
  parts: WorldPartInfo[];
  update(frame: WorldFrame): void;
  /** Recount triangles and draw calls of every part (traverses the part groups; call occasionally, not per frame). */
  measure(): void;
  dispose(): void;
}

export interface CreateWorldOptions {
  /** Names of `src/render/world/<name>/` directories, in build order. Default: every part except 'massing'. */
  parts?: string[];
  /** Extra factories not on disk (sandboxes, tests), built after the named parts. */
  extraParts?: Record<string, WorldPartFactory>;
  /**
   * Progress hook (loading screens): awaited before each part starts (`info` = null, `done` parts finished so far) and
   * after it finished (`info` = its record). Return a promise (e.g. one animation frame) to let the page repaint.
   */
  onPart?: (name: string, done: number, total: number, info: WorldPartInfo | null) => void | Promise<void>;
}

function describe(e: unknown): string {
  return e instanceof Error ? `${e.message}` : String(e);
}

const nowMs = () => performance.now();

export function countObject(root: Object3D): { triangles: number; drawCalls: number; shadowDrawCalls: number } {
  let triangles = 0;
  let drawCalls = 0;
  let shadowDrawCalls = 0;
  root.traverseVisible((o) => {
    const m = o as Mesh & { isMesh?: boolean; isLine?: boolean; isPoints?: boolean; isSprite?: boolean };
    if (!m.isMesh && !m.isLine && !m.isPoints && !m.isSprite) return;
    const geo = m.geometry as BufferGeometry | undefined;
    if (!geo) return;
    const mat = m.material as Material | Material[];
    const calls = Array.isArray(mat) ? Math.max(1, geo.groups.length) : 1;
    const inst = (o as InstancedMesh).isInstancedMesh ? (o as InstancedMesh).count : 1;
    if (inst === 0) return;
    const verts = geo.index ? geo.index.count : (geo.getAttribute('position')?.count ?? 0);
    const prim = m.isMesh ? verts / 3 : m.isLine ? verts - 1 : verts;
    triangles += m.isMesh ? prim * inst : 0;
    drawCalls += calls;
    if (o.castShadow) shadowDrawCalls += calls;
  });
  return { triangles: Math.round(triangles), drawCalls, shadowDrawCalls };
}

export async function createWorld(build: WorldBuildContext, opts: CreateWorldOptions = {}): Promise<World> {
  const group = new Group();
  group.name = 'world';
  const infos: WorldPartInfo[] = [];
  const names = opts.parts ?? availableParts().filter((n) => n !== 'massing');

  const total = names.length + Object.keys(opts.extraParts ?? {}).length;
  let done = 0;
  const add = async (name: string, load: () => Promise<WorldPartFactory>) => {
    await opts.onPart?.(name, done, total, null);
    const info: WorldPartInfo = { name, status: 'ok', buildMs: 0, updateMs: 0, triangles: 0, drawCalls: 0, shadowDrawCalls: 0, part: null };
    infos.push(info);
    const t0 = nowMs();
    try {
      const factory = await load();
      const part = await factory(build);
      part.group.name = part.group.name || name;
      group.add(part.group);
      info.part = part;
    } catch (e) {
      info.status = 'failed';
      info.error = describe(e);
      console.error(`[world] part "${name}" failed to build and is disabled:`, e);
    }
    info.buildMs = nowMs() - t0;
    done++;
    await opts.onPart?.(name, done, total, info);
  };

  for (const name of names) {
    const loader = loaders[`./${name}/index.ts`];
    if (!loader) {
      console.warn(`[world] unknown part "${name}" (available: ${availableParts().join(', ') || 'none'})`);
      continue;
    }
    await add(name, async () => {
      const mod = await loader();
      if (typeof mod.default !== 'function') throw new Error('no default export (expected a WorldPartFactory)');
      return mod.default;
    });
  }
  for (const [name, f] of Object.entries(opts.extraParts ?? {})) await add(name, async () => f);

  const measure = () => {
    for (const i of infos) {
      if (!i.part || i.status !== 'ok') continue;
      const c = countObject(i.part.group);
      i.triangles = c.triangles;
      i.drawCalls = c.drawCalls;
      i.shadowDrawCalls = c.shadowDrawCalls;
    }
  };
  measure();

  const fail = (i: WorldPartInfo, what: string, e: unknown) => {
    i.status = 'disabled';
    i.error = describe(e);
    if (i.part) i.part.group.visible = false;
    console.error(`[world] part "${i.name}" ${what} and is disabled:`, e);
  };

  return {
    group,
    parts: infos,
    measure,
    update(frame) {
      for (let k = 0; k < infos.length; k++) {
        const i = infos[k];
        const p = i.part;
        if (i.status !== 'ok' || !p || !p.update) continue;
        const t0 = nowMs();
        try {
          p.update(frame);
        } catch (e) {
          fail(i, 'threw in update', e);
          continue;
        }
        i.updateMs += (nowMs() - t0 - i.updateMs) * 0.05;
      }
    },
    dispose() {
      for (const i of infos) {
        if (!i.part) continue;
        try {
          i.part.dispose();
        } catch (e) {
          console.error(`[world] part "${i.name}" threw in dispose:`, e);
        }
        group.remove(i.part.group);
      }
    },
  };
}

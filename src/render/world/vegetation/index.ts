/**
 * 'vegetation' world part: trees (procedural species archetypes, three levels of detail), forests, park and street
 * planting, seasons, wind, snow, rain and night response. See README-like notes in each module:
 *   species.ts    archetypes (growth) + phenology/colour tables
 *   placement.ts  data trees → classified, sized, grounded instances (+ synthetic forest trees)
 *   treegen.ts    procedural tree models (near LOD)
 *   midcrown.ts   generic shader-deformed crown (mid LOD, one draw call for every species)
 *   impostor.ts   billboards baked from the near models (far LOD, one draw call)
 *   planting.ts   hedges, shrubs, flower beds, tree pits, stakes, fallen leaves
 *   materials.ts  shared shader patches (wind, seasons, snow, wetness, translucency, lamps, LOD dither)
 */
import { Group, Matrix4, Quaternion, Vector2, Vector3 } from 'three';
import type { WorldBuildContext, WorldFrame, WorldPart, WorldPartFactory } from '../types.ts';
import { ARCHETYPES } from './species.ts';
import { createBarkTexture, createLeafAtlas } from './textures.ts';
import { DETAIL_HIGH, DETAIL_QUEST, generateTree, type TreeModel } from './treegen.ts';
import { createTreeMaterials, createVegShared } from './materials.ts';
import { collectTrees, type TreeSet } from './placement.ts';
import { InstanceSet } from './lod.ts';
import { createMidCrown, MID_PARS, MID_BEGIN, MID_BEGIN_NORMAL, midInstanceData } from './midcrown.ts';
import { createImpostors } from './impostor.ts';
import { createPlanting } from './planting.ts';
import { finishedGround } from '../../../world/surface.ts';

interface Bands {
  nearOut: [number, number];
  midOut: [number, number];
  /** Extra distance and angle allowance for camera motion between two rebuilds. */
  margin: number;
}

const factory: WorldPartFactory = async (build: WorldBuildContext): Promise<WorldPart> => {
  // stand everything on the finished surface (raised pavements are DIM.kerb above ground.heightAt)
  build = { ...build, ground: finishedGround(build.ground, build.surface) };
  const t0 = performance.now();
  const { ctx, sky } = build;
  const q = ctx.quality;
  const quest = q.tier === 'quest';
  const lowTier = quest || q.tier === 'low';
  const group = new Group();
  group.name = 'vegetation';
  const disposables: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(o: T): T => (disposables.push(o), o);
  const timings: Record<string, number> = {};
  const lap = (k: string, t: number) => (timings[k] = Math.round(performance.now() - t));

  // ───── textures + shared uniforms ─────
  let t = performance.now();
  const atlas = createLeafAtlas(lowTier ? 1024 : 2048);
  lap('atlas', t);
  const bark = createBarkTexture(lowTier ? 256 : 384);
  own(atlas.texture);
  own(bark);
  const shared = createVegShared(sky.uniforms, atlas.texture, bark, atlas.size, { shadows: q.shadows });
  lap('textures', t);

  // ───── models ─────
  t = performance.now();
  const V = lowTier ? 1 : 2;
  const detail = lowTier ? DETAIL_QUEST : DETAIL_HIGH;
  const models: TreeModel[][] = ARCHETYPES.map((a) => Array.from({ length: V }, (_, v) => generateTree(a, v, detail)));
  for (const row of models) for (const m of row) own(m.geometry);
  lap('models', t);

  // ───── placement ─────
  t = performance.now();
  const pre = collectTrees(build, V, quest);
  const trees: TreeSet = pre.finalize({ height: models.map((r) => r.map((m) => m.height)), radius: models.map((r) => r.map((m) => m.radius)) });
  lap('placement', t);

  const bands: Bands = quest
    ? { nearOut: [20, 25], midOut: [60, 68], margin: 5 }
    : lowTier
      ? { nearOut: [32, 38], midOut: [90, 100], margin: 5 }
      : { nearOut: [50, 56], midOut: [126, 136], margin: 5 };
  // Alpha-to-coverage gives the softest foliage edges, but it leaves fractional alpha in the framebuffer: with the
  // current premultiplied `alpha: true` canvas the page background shows through as sparkles. Opt-in until the
  // renderer is created with `alpha: false` (or the canvas sits on an opaque background).
  // On when the renderer has an opaque drawing buffer (the app creates it with `alpha: false`); `?a2c=0|1` overrides.
  const a2cParam = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('a2c') : null;
  const opaqueCanvas = build.ctx.renderer.getContext().getContextAttributes()?.alpha === false;
  const a2c = !lowTier && (a2cParam === '1' || (a2cParam !== '0' && opaqueCanvas));
  const shadows = q.shadows;

  // ───── near: one InstancedMesh per archetype × variant ─────
  const nearMat = createTreeMaterials(shared, { lodIn: new Vector2(-2, -1), lodOut: new Vector2(...bands.nearOut), alphaToCoverage: a2c, name: 'vegetation near', key: 'near' });
  own(nearMat.material);
  own(nearMat.depth);
  const counts = new Map<number, number>();
  for (let i = 0; i < trees.n; i++) {
    const k = trees.arch[i] * V + trees.variant[i];
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const nearSets: InstanceSet[] = [];
  const nearGroup = new Group();
  nearGroup.name = 'trees near';
  group.add(nearGroup);
  for (let a = 0; a < ARCHETYPES.length; a++) {
    for (let v = 0; v < V; v++) {
      const cap = Math.min(counts.get(a * V + v) ?? 0, quest ? 80 : 400);
      const s = new InstanceSet(models[a][v].geometry, nearMat.material, cap, `trees near ${ARCHETYPES[a].id} v${v}`);
      s.mesh.customDepthMaterial = nearMat.depth;
      s.mesh.castShadow = shadows;
      s.mesh.receiveShadow = shadows;
      nearSets.push(s);
      nearGroup.add(s.mesh);
    }
  }

  // ───── mid: generic crown, one draw call ─────
  t = performance.now();
  const midGeo = own(createMidCrown(lowTier));
  const midMat = createTreeMaterials(shared, {
    lodIn: new Vector2(...bands.nearOut), lodOut: new Vector2(...bands.midOut), alphaToCoverage: a2c, name: 'vegetation mid', key: 'mid',
    vertexPars: MID_PARS, beginVertex: MID_BEGIN, beginNormal: MID_BEGIN_NORMAL,
  });
  own(midMat.material);
  own(midMat.depth);
  const midSet = new InstanceSet(midGeo, midMat.material, quest ? 1500 : 4000, 'trees mid', true);
  midSet.mesh.customDepthMaterial = midMat.depth;
  midSet.mesh.castShadow = shadows;
  midSet.mesh.receiveShadow = shadows;
  group.add(midSet.mesh);
  const midExtra = midInstanceData(trees, models);
  lap('mid', t);

  // ───── far: impostors baked from the near models ─────
  t = performance.now();
  const imp = createImpostors(ctx.renderer, models, nearMat.material, shared, { cell: lowTier ? 64 : 128, lodIn: new Vector2(...bands.midOut), alphaToCoverage: a2c });
  own(imp);
  const farSet = new InstanceSet(imp.geometry, imp.material, trees.n, 'trees far', true);
  group.add(farSet.mesh);
  const farExtra = imp.instanceData(trees);
  lap('impostors', t);

  // ───── planting ─────
  t = performance.now();
  const planting = createPlanting(build, trees, shared, { quest, lowTier, a2c, shadows });
  own(planting);
  group.add(planting.group);
  lap('planting', t);

  // ───── spatial grid ─────
  const CELL = 48;
  const gridMap = new Map<number, number[]>();
  const key = (gx: number, gz: number) => (gx + 4096) * 8192 + (gz + 4096);
  for (let i = 0; i < trees.n; i++) {
    const k = key(Math.floor(trees.x[i] / CELL), Math.floor(trees.z[i] / CELL));
    let l = gridMap.get(k);
    if (!l) gridMap.set(k, (l = []));
    l.push(i);
  }
  const grid = new Map<number, Int32Array>();
  for (const [k, l] of gridMap) grid.set(k, Int32Array.from(l));

  // ───── LOD rebuild ─────
  const camPos = new Vector3();
  const camFwd = new Vector3();
  const lastNear = new Vector3(1e9, 0, 0);
  const lastNearFwd = new Vector3();
  const lastFar = new Vector3(1e9, 0, 0);
  const lastFarFwd = new Vector3();
  let lastFov = 0;
  const drawDist = q.drawDistance;
  const stats = { rebuildsNear: 0, rebuildsFar: 0, lastRebuildMs: 0, near: 0, mid: 0, far: 0 };

  /** View-cone test: sphere (centre, radius) at distance d. */
  let cosHalf = 0.5;
  let sinHalf = 0.86;
  const inCone = (dx: number, dy: number, dz: number, d: number, radius: number): boolean => {
    if (d < radius + 2) return true;
    const c = (dx * camFwd.x + dy * camFwd.y + dz * camFwd.z) / d;
    // angle to the centre minus the sphere's angular radius < half angle
    const s = Math.min(1, radius / d);
    const cr = Math.sqrt(1 - s * s);
    // cos(a - b) = cos a cos b + sin a sin b
    return c >= cosHalf * cr - sinHalf * s;
  };

  const rebuildNear = () => {
    const tt = performance.now();
    for (const s of nearSets) s.begin();
    midSet.begin();
    const m = bands.margin;
    const nearMax = bands.nearOut[1] + m;
    const midMin = bands.nearOut[0] - m;
    const midMax = bands.midOut[1] + m;
    const r = midMax + 40;
    const g0x = Math.floor((camPos.x - r) / CELL), g1x = Math.floor((camPos.x + r) / CELL);
    const g0z = Math.floor((camPos.z - r) / CELL), g1z = Math.floor((camPos.z + r) / CELL);
    for (let gz = g0z; gz <= g1z; gz++) {
      for (let gx = g0x; gx <= g1x; gx++) {
        const l = grid.get(key(gx, gz));
        if (!l) continue;
        for (let j = 0; j < l.length; j++) {
          const i = l[j];
          const h = trees.h[i];
          const dx = trees.x[i] - camPos.x, dz = trees.z[i] - camPos.z;
          const dy = trees.y[i] + h * 0.55 - camPos.y;
          const dO = Math.hypot(dx, trees.y[i] - camPos.y, dz); // distance to the instance origin (as in the shader)
          if (dO > midMax) continue;
          const d = Math.hypot(dx, dy, dz);
          const rad = Math.max(h * 0.55, trees.w[i] * 0.6);
          if (dO < nearMax) {
            if (inCone(dx, dy, dz, d, rad + (shadows ? 14 : 4))) nearSets[trees.arch[i] * V + trees.variant[i]].push(trees, i);
          }
          if (dO > midMin && inCone(dx, dy, dz, d, rad + 3)) midSet.push(trees, i, midExtra);
        }
      }
    }
    let near = 0;
    for (const s of nearSets) {
      s.end();
      near += s.count;
    }
    midSet.end();
    stats.near = near;
    stats.mid = midSet.count;
    stats.rebuildsNear++;
    stats.lastRebuildMs = performance.now() - tt;
  };

  const rebuildFar = () => {
    farSet.begin();
    const min = bands.midOut[0] - bands.margin * 3;
    const max = drawDist + 50;
    for (let i = 0; i < trees.n; i++) {
      const dx = trees.x[i] - camPos.x, dz = trees.z[i] - camPos.z;
      const h = trees.h[i];
      const dy = trees.y[i] + h * 0.55 - camPos.y;
      const dO = Math.hypot(dx, trees.y[i] - camPos.y, dz);
      if (dO < min || dO > max) continue;
      const d = Math.hypot(dx, dy, dz);
      if (inCone(dx, dy, dz, d, Math.max(h, trees.w[i]) * 0.6 + 12)) farSet.push(trees, i, farExtra);
    }
    farSet.end();
    stats.far = farSet.count;
    stats.rebuildsFar++;
  };

  let lastDay = -1;
  const update = (frame: WorldFrame) => {
    const cam = frame.camera;
    cam.getWorldPosition(camPos);
    cam.getWorldDirection(camFwd);
    shared.viewPos.copy(camPos);
    const day = frame.env.dayOfYear;
    if (day !== lastDay) {
      lastDay = day;
      shared.setDay(day);
      planting.setDay(day);
      lastFar.set(1e9, 0, 0);
    }
    if (cam.fov !== lastFov || cam.aspect !== (update as { aspect?: number }).aspect) {
      lastFov = cam.fov;
      (update as { aspect?: number }).aspect = cam.aspect;
      const vh = Math.tan(((cam.fov * Math.PI) / 180) / 2);
      const half = Math.atan(Math.hypot(vh, vh * cam.aspect)) + 0.14; // diagonal half angle + motion margin
      cosHalf = Math.cos(half);
      sinHalf = Math.sin(half);
      lastNear.set(1e9, 0, 0);
      lastFar.set(1e9, 0, 0);
    }
    if (camPos.distanceToSquared(lastNear) > 3 * 3 || camFwd.dot(lastNearFwd) < 0.9945) {
      lastNear.copy(camPos);
      lastNearFwd.copy(camFwd);
      rebuildNear();
    }
    if (camPos.distanceToSquared(lastFar) > 12 * 12 || camFwd.dot(lastFarFwd) < 0.985) {
      lastFar.copy(camPos);
      lastFarFwd.copy(camFwd);
      rebuildFar();
      planting.rebuild(camPos, inCone);
    }
  };

  const buildMs = Math.round(performance.now() - t0);
  const triangles = models.map((r) => r.map((m) => m.triangles));

  /** Debug: one tree per archetype in a row at (x, z) (pheno per archetype default), returns a camera suggestion. */
  let lineupGroup: Group | null = null;
  const lineup = (x = 1500, z = -1200, spacing = 26, phenos?: number[], lod: 'near' | 'mid' | 'far' = 'near') => {
    if (lineupGroup) {
      group.remove(lineupGroup);
      lineupGroup = null;
    }
    const g = new Group();
    g.name = 'lineup';
    const defaults = [0, 1, 3, 4, 6, 9, 8, 13, 14, 3];
    const heights = [24, 20, 20, 17, 22, 15, 14, 16, 18, 6];
    ARCHETYPES.forEach((a, k) => {
      const px = x + (k - (ARCHETYPES.length - 1) / 2) * spacing;
      const tmp: TreeSet = { ...trees, n: 1, x: new Float32Array([px]), z: new Float32Array([z]), y: new Float32Array([build.ground.heightAt(px, z)]), h: new Float32Array([heights[k]]), w: new Float32Array([heights[k] * a.widthRatio]), rot: new Float32Array([0.3 * k]), rand: new Float32Array([0.5]), lamp: new Float32Array([0]), arch: new Uint8Array([k]), pheno: new Uint8Array([phenos?.[k] ?? defaults[k]]), variant: new Uint8Array([0]), cell: new Uint8Array([0]), flags: new Uint8Array([0]), clip: new Float32Array([0, 0, -1e9, -1e9]), matrix: new Float32Array(16) };
      tmp.cell[0] = [0, 1, 1, 2, 3, 3, 4, 4, 6, 5, 10, 9, 11, 7, 8, 7][tmp.pheno[0]];
      const fin = { ...tmp };
      const m = models[k][0];
      const sy = heights[k] / m.height;
      const mtx = new Matrix4().compose(new Vector3(px, tmp.y[0], z), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.3 * k), new Vector3(sy, sy, sy));
      mtx.toArray(fin.matrix, 0);
      const geo = lod === 'near' ? m.geometry.clone() : lod === 'mid' ? midGeo.clone() : imp.geometry.clone();
      const mat = lod === 'near' ? lineupNear.material : lod === 'mid' ? lineupMid.material : imp.material;
      const s = new InstanceSet(geo, mat, 1, `lineup ${a.id}`, lod !== 'near');
      s.begin();
      s.push(fin, 0, lod === 'mid' ? (_i, out, o) => { out[o] = k; out[o + 1] = m.height; out[o + 2] = m.radius; } : lod === 'far' ? (_i, out, o) => { out[o] = k * V; } : undefined);
      s.end();
      s.mesh.castShadow = shadows;
      s.mesh.receiveShadow = shadows;
      if (lod !== 'far') s.mesh.customDepthMaterial = lod === 'near' ? lineupNear.depth : lineupMid.depth;
      g.add(s.mesh);
    });
    group.add(g);
    lineupGroup = g;
    const y = build.ground.heightAt(x, z);
    return { cam: [x, y + 9, z + 95], target: [x, y + 8, z] };
  };
  /** Debug: frame tree k of the line-up. */
  const frameTree = (k: number, x = 1500, z = -1200, spacing = 26, dist = 1.7, az = 0) => {
    const heights = [24, 20, 20, 17, 22, 15, 14, 16, 18, 6];
    const px = x + (k - (ARCHETYPES.length - 1) / 2) * spacing;
    const y = build.ground.heightAt(px, z);
    const h = heights[k];
    return { cam: [px + Math.sin(az) * h * dist, y + h * 0.42, z + Math.cos(az) * h * dist], target: [px, y + h * 0.48, z] };
  };
  const lineupNear = createTreeMaterials(shared, { lodIn: new Vector2(-2, -1), lodOut: new Vector2(1e5, 1e5 + 1), alphaToCoverage: a2c, name: 'lineup near', key: 'lineup-near' });
  const lineupMid = createTreeMaterials(shared, { lodIn: new Vector2(-2, -1), lodOut: new Vector2(1e5, 1e5 + 1), alphaToCoverage: a2c, name: 'lineup mid', key: 'lineup-mid', vertexPars: MID_PARS, beginVertex: MID_BEGIN, beginNormal: MID_BEGIN_NORMAL });
  own(lineupNear.material);
  own(lineupNear.depth);
  own(lineupMid.material);
  own(lineupMid.depth);

  /** Debug: overlay the leaf atlas (channel: 'rgb' | 'a' | 'r' | 'g' | 'b'). */
  const showAtlas = (ch = 'rgb', size = 900) => {
    const img = atlas.texture.image as { data: Uint8Array; width: number; height: number };
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const id = new ImageData(img.width, img.height);
    for (let i = 0; i < img.width * img.height; i++) {
      const r = img.data[i * 4], g = img.data[i * 4 + 1], b = img.data[i * 4 + 2], a = img.data[i * 4 + 3];
      const v = ch === 'a' ? [a, a, a] : ch === 'r' ? [r, r, r] : ch === 'g' ? [g, g, g] : ch === 'b' ? [b, b, b] : [r, g, b];
      const bg = ((i % img.width) >> 4) % 2 ^ ((i / img.width / 16) | 0) % 2 ? 60 : 90;
      const k = ch === 'rgb' ? a / 255 : 1;
      id.data.set([v[0] * k + bg * (1 - k), v[1] * k + bg * (1 - k), v[2] * k + bg * (1 - k), 255], i * 4);
    }
    c.getContext('2d')!.putImageData(id, 0, 0);
    Object.assign(c.style, { position: 'fixed', left: '0', top: '0', width: `${size}px`, height: `${size}px`, zIndex: '99' });
    document.body.appendChild(c);
    return 'ok';
  };
  const debug = { showAtlas, trees, stats, timings, buildMs, triangles, models, nearSets, midSet, farSet, shared, bands, imp, planting, placementStats: trees.stats, lineup, frameTree };
  (globalThis as Record<string, unknown>).vegetation = debug;
  console.info(`[vegetation] ${trees.n} trees (${trees.stats.synthetic} synthetic), build ${buildMs} ms`, timings, trees.stats);

  return {
    name: 'vegetation',
    group,
    update,
    dispose() {
      for (const d of disposables) d.dispose();
      for (const s of [...nearSets, midSet, farSet]) s.mesh.dispose();
    },
  };
};

export default factory;

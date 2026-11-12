/**
 * 'track' world part: grooved rails, track bed (lawn / exposed concrete / setts / asphalt) within the owned strip,
 * turnouts and crossovers, overhead contact line (catenary ranges only), tram signals with live aspects, speed boards,
 * stop-position and pantograph boards.
 *
 * Draw-call layout (cab view on the boulevard ≈ 3 chunks in view):
 *   per 300 m chunk of main-out arc-length: 1 mesh bed+rails (receives shadows) + 1 mesh poles/signals/boards (casts;
 *   merged into the bed mesh on quest) — both use the same "uber" material (material.ts);
 *   global: 1 wire mesh (screen-space-min-width ribbons), 1 mesh per crossover (inlay layer), ≤ 2 near grass-shell
 *   slices (desktop tiers).
 * `update` only toggles chunk visibility (frustum + distance), picks the shell slices, writes the signal aspects into
 * a uniform array and the pixel size for the wire ribbons. No allocation.
 *
 * Debug: `window.trackDebug` = { info, at(s, lateral, up, lookS, lookLat, lookUp, fov?, track?) } (free camera relative
 * to a track), see dev/world-track.ts.
 */
import { Frustum, Group, Matrix4, Mesh, Sphere, Vector2, Vector3, type BufferGeometry, type Material } from 'three';
import type { TrackSurface } from '../../../core/contracts.ts';
import { applyLayer, LAYER, type WorldBuildContext, type WorldFrame, type WorldPart, type WorldPartFactory } from '../types.ts';
import { buildBed, buildCrossover, buildRails } from './bed.ts';
import { Builder } from './builder.ts';
import { buildFar, createFarMaterial } from './far.ts';
import { createShellMaterial, SHELL_SLICE, ShellBuilder } from './grass.ts';
import { CHUNK_LEN, computeLayout, findTurnouts, RoadIndex, type Crossover } from './layout.ts';
import { createTrackMaterial, createTrackUniforms } from './material.ts';
import { buildOverhead } from './overhead.ts';
import { aspectCode, buildPantoBoards, buildSigns, SignAtlas } from './signs.ts';
import { createWireMaterial, WireBuilder } from './wires.ts';

interface ChunkMesh {
  mesh: Mesh;
  center: Vector3;
  radius: number;
  maxDist: number;
  /** extra radius for the visibility test (shadow casters just outside the view) */
  pad: number;
}

const factory: WorldPartFactory = (build: WorldBuildContext): WorldPart => {
  const t0 = performance.now();
  const { ctx, world, tracks, ground, sky, sim } = build;
  const quest = ctx.quality.tier === 'quest';
  const shadows = ctx.quality.shadows;
  const group = new Group();
  group.name = 'track';
  const disposables: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(o: T): T => (disposables.push(o), o);

  const ids = [...tracks.keys()];
  const refId = tracks.has('main-out') ? 'main-out' : ids[0];
  const ref = tracks.get(refId)!;
  let refHint: number | undefined;
  const refS = (track: string, s: number): number => {
    if (track === refId) return s;
    const p = tracks.get(track)!.sample(s).pos;
    let n = refHint === undefined ? ref.nearest(p[0], p[2]) : ref.nearest(p[0], p[2], refHint, 120);
    if (n.distance > 12 && refHint !== undefined) n = ref.nearest(p[0], p[2]);
    refHint = n.s;
    return n.s;
  };

  // ───── turnouts: switches always sit in a concrete slab ─────
  const turnouts = findTurnouts(tracks);
  const crossovers: Crossover[] = [];
  const overrides: { track: string; s0: number; s1: number; kind: TrackSurface }[] = [];
  for (const t of turnouts) {
    if (t.crossover && !crossovers.includes(t.crossover)) crossovers.push(t.crossover);
    const len = t.crossover ? t.crossover.length : 12;
    const a = t.s - t.dir * 6, b = t.s + t.dir * (len + 6);
    overrides.push({ track: t.track, s0: Math.min(a, b), s1: Math.max(a, b), kind: 'concrete' });
  }

  // ───── layout ─────
  const layouts = computeLayout(tracks, quest, overrides, new Map());
  const nChunks = Math.ceil(ref.length / CHUNK_LEN) + 1;
  const bedB: (Builder | null)[] = new Array<Builder | null>(nChunks).fill(null);
  const hardB: (Builder | null)[] = new Array<Builder | null>(nChunks).fill(null);
  const clampChunk = (c: number) => Math.max(0, Math.min(nChunks - 1, c));
  const bed = (c: number) => bedB[clampChunk(c)] ?? (bedB[clampChunk(c)] = new Builder());
  const hard = (c: number) => (quest ? bed(c) : (hardB[clampChunk(c)] ?? (hardB[clampChunk(c)] = new Builder())));
  const nSlices = Math.ceil(ref.length / SHELL_SLICE) + 1;
  const shellB: (ShellBuilder | null)[] = new Array<ShellBuilder | null>(nSlices).fill(null);
  const tLayout = performance.now();

  for (const L of layouts) {
    buildBed(L, ground, quest, bed, quest ? undefined : (_ch, r0, r1) => {
      // slice k covers [k, k + 2) x SHELL_SLICE: every interval lives in two slices, one slice is shown at a time
      const k = Math.max(0, Math.min(nSlices - 1, Math.floor(0.5 * (r0.ref + r1.ref) / SHELL_SLICE)));
      for (const j of [k - 1, k]) if (j >= 0) (shellB[j] ?? (shellB[j] = new ShellBuilder())).addInterval(r0, r1);
    });
    buildRails(L, ground, quest, bed);
  }
  const tBed = performance.now();

  // ───── overhead line ─────
  const roads = new RoadIndex(world);
  const wires = new WireBuilder();
  const ohInfo = buildOverhead(world, tracks, ground, roads, quest, hard, wires);
  const tOh = performance.now();

  // ───── signals and boards ─────
  const atlas = new SignAtlas();
  const signs = buildSigns(world, tracks, ground, quest, atlas, hard, refS);
  const panto = buildPantoBoards(ohInfo.ends, tracks, ground, world, atlas, hard, refS, quest);
  const atlasTex = own(atlas.finish(Math.min(8, ctx.renderer.capabilities.getMaxAnisotropy())));
  const tSigns = performance.now();

  // ───── materials ─────
  const uPx = { value: 0.001 };
  const uniforms = createTrackUniforms(sky.uniforms, atlasTex, uPx);
  signs.signals.forEach((sg, i) => uniforms.uSigPos.value[i].set(sg.head[0], sg.head[1], sg.head[2]));
  // detailed bed up to `split` metres from the camera, far LOD strip beyond (desktop tiers with long draw distances)
  const useFar = ctx.quality.drawDistance > 800;
  const split = 520;
  uniforms.uTSplit.value = useFar ? split : 1e9;
  const mat = own(createTrackMaterial(uniforms, { bump: !quest, tag: 'bed', split: useFar }));
  applyLayer(mat, LAYER.trackBed);
  sky.applyWetness(mat, { porosity: 0.75, puddles: true, puddleScale: 6 });
  const inlayMat = own(createTrackMaterial(uniforms, { bump: !quest, tag: 'inlay' }));
  applyLayer(inlayMat, LAYER.rail);
  sky.applyWetness(inlayMat, { porosity: 0, puddles: false });
  const wireMat = own(createWireMaterial(uPx));

  // ───── meshes ─────
  const chunks: ChunkMesh[] = [];
  const addChunk = (b: Builder, name: string, cast: boolean, maxDist: number, pad: number, m: Material = mat): Mesh => {
    const g = own(b.geometry());
    const mesh = new Mesh(g, m);
    mesh.name = name;
    mesh.matrixAutoUpdate = false;
    mesh.receiveShadow = shadows;
    mesh.castShadow = shadows && cast;
    group.add(mesh);
    const bs = g.boundingSphere!;
    chunks.push({ mesh, center: bs.center.clone(), radius: bs.radius, maxDist, pad });
    return mesh;
  };
  let tris = 0;
  const draw = ctx.quality.drawDistance;
  for (let c = 0; c < nChunks; c++) {
    const b = bedB[c];
    if (b && b.count) {
      tris += b.triangles;
      addChunk(b, `track bed ${c}`, false, useFar ? split : Math.min(draw, quest ? 450 : draw), 0);
    }
    const h = hardB[c];
    if (h && h.count) {
      tris += h.triangles;
      addChunk(h, `track hardware ${c}`, true, Math.min(draw, 650), shadows ? 25 : 0);
    }
  }
  crossovers.forEach((cx, i) => {
    const b = new Builder();
    buildCrossover(b, cx, ground, quest);
    tris += b.triangles;
    addChunk(b, `crossover ${i}`, false, Math.min(draw, quest ? 250 : 500), 0, inlayMat);
  });
  if (useFar) {
    const fb = new Builder();
    buildFar(layouts, ground, fb);
    const farMat = own(createFarMaterial(uniforms.uTSplit));
    applyLayer(farMat, LAYER.trackBed);
    sky.applyWetness(farMat, { porosity: 0.7, puddles: false, snow: true });
    const far = new Mesh(own(fb.geometry()), farMat);
    far.name = 'track far LOD';
    far.matrixAutoUpdate = false;
    far.receiveShadow = false;
    group.add(far);
    tris += fb.triangles;
  }
  const wireGeo: BufferGeometry = own(wires.geometry());
  const wireMesh = new Mesh(wireGeo, wireMat);
  wireMesh.name = 'track wires';
  wireMesh.matrixAutoUpdate = false;
  wireMesh.renderOrder = 2;
  group.add(wireMesh);
  tris += wires.triangles;

  const shells: { mesh: Mesh; k: number }[] = [];
  if (!quest) {
    const shellMat = own(createShellMaterial(sky.uniforms));
    applyLayer(shellMat, LAYER.trackBed);
    for (let k = 0; k < nSlices; k++) {
      const sb = shellB[k];
      if (!sb || sb.empty) continue;
      const mesh = new Mesh(own(sb.geometry()), shellMat);
      mesh.name = `grass shells ${k}`;
      mesh.matrixAutoUpdate = false;
      mesh.receiveShadow = shadows;
      mesh.visible = false;
      group.add(mesh);
      shells.push({ mesh, k });
    }
  }
  group.matrixAutoUpdate = false;
  group.updateMatrixWorld(true);

  const info = {
    buildMs: Math.round(performance.now() - t0),
    phases: { layout: Math.round(tLayout - t0), bedRails: Math.round(tBed - tLayout), overhead: Math.round(tOh - tBed), signs: Math.round(tSigns - tOh), meshes: Math.round(performance.now() - tSigns) },
    triangles: tris,
    chunks: chunks.length,
    shellSlices: shells.length,
    crossovers: crossovers.map((c) => ({ a: c.a, b: c.b, length: +c.length.toFixed(1) })),
    unpairedTurnouts: turnouts.filter((t) => !t.crossover).map((t) => ({ track: t.track, s: t.s })),
    overhead: ohInfo,
    signals: signs.signals.map((s) => ({ track: s.track, s: +s.s.toFixed(1), crossings: s.crossings })),
    speedBoards: signs.speedBoards,
    stopBoards: signs.stopBoards,
    pantoBoards: panto,
  };

  // ───── debug hooks ─────
  const dbg = {
    info,
    /** Free camera relative to a track: eye at (s, lateral, up above rail), looking at (lookS, lookLat, lookUp). */
    at(s: number, lateral: number, up: number, lookS: number, lookLat = 0, lookUp = 1.5, fov = 55, track = refId): string {
      const tr = tracks.get(track)!;
      const e = tr.offsetPoint(s, lateral, up);
      const t = tr.offsetPoint(lookS, lookLat, lookUp);
      const w = (globalThis as { world?: { cam?: (p: number[], t: number[], f: number) => string } }).world;
      return w?.cam ? w.cam(e as number[], t as number[], fov) : 'no world.cam';
    },
  };
  (globalThis as Record<string, unknown>).trackDebug = dbg;

  // ───── per-frame ─────
  const frustum = new Frustum();
  const pm = new Matrix4();
  const sph = new Sphere();
  const camPos = new Vector3();
  const buf = new Vector2();
  const signals = signs.signals;
  const aspect = uniforms.uAspect.value;
  const sigSys = sim.signals;

  function update(frame: WorldFrame): void {
    const cam = frame.camera;
    pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    frustum.setFromProjectionMatrix(pm);
    camPos.setFromMatrixPosition(cam.matrixWorld);
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      const d = camPos.distanceTo(c.center) - c.radius;
      let vis = d < c.maxDist;
      if (vis) {
        sph.center.copy(c.center);
        sph.radius = c.radius + c.pad;
        vis = frustum.intersectsSphere(sph);
      }
      c.mesh.visible = vis;
    }
    const f = frame.focusS;
    // the one slice [k, k+2) x SHELL_SLICE that holds [f - 10, f + 40]
    const want = Math.floor((f - 10) / SHELL_SLICE);
    for (let i = 0; i < shells.length; i++) shells[i].mesh.visible = shells[i].k === want;
    ctx.renderer.getDrawingBufferSize(buf);
    uPx.value = (2 * Math.tan((cam.fov * Math.PI) / 360)) / Math.max(1, buf.y);
    for (let i = 0; i < signals.length; i++) {
      const sg = signals[i];
      let code = 2;
      for (let k = 0; k < sg.crossings.length; k++) {
        const a = aspectCode(sigSys.tramAspect(sg.crossings[k], sg.track));
        if (a < code) code = a;
      }
      aspect[i] = code;
    }
  }

  return {
    name: 'track',
    group,
    update,
    dispose() {
      for (const d of disposables) d.dispose();
      if ((globalThis as Record<string, unknown>).trackDebug === dbg) delete (globalThis as Record<string, unknown>).trackDebug;
    },
  };
};

export default factory;

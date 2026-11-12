/**
 * 'furniture' world part: street lighting and street furniture (everything in `FurnitureData` except shelters,
 * ticket machines, tram signals and catenary poles) plus procedurally added lamps and road signs.
 *
 *  - geometry: every item is baked into merged meshes per 160 m tile (one patched material, vertex colours + one
 *    procedural atlas), glass in a second transparent mesh; flags in one wind-animated mesh;
 *  - lighting: see lights.ts (emissive heads, pools + glow for all lamps, fixed pool of real PointLights);
 *  - traffic signals: lens state from the simulation (`roadState`) or a fixed cycle, see signals.ts;
 *  - update(): tile LOD / shadow flags at 3 Hz, signal state at 20 Hz, light pool hand-over at 10 Hz.
 *
 * Debug hook: `window.furnitureDebug` (counts, lights, tile info).
 */
import { BufferAttribute, BufferGeometry, Frustum, Group, Matrix4, Mesh, MeshStandardMaterial, Vector3, type PointLight } from 'three';
import type { FurnitureData } from '../../../world/schema.ts';
import type { WorldBuildContext, WorldFrame, WorldPart, WorldPartFactory } from '../types.ts';
import { createAtlas } from './atlas.ts';
import { Builder } from './geom.ts';
import { createLighting, type Lamp } from './lights.ts';
import { createFlagMaterial, createGlassMaterial, createMainMaterial, createUniforms } from './materials.ts';
import * as M from './models.ts';
import { buildSpatial, handModelledStatueFilter, hash2, orient, planLamps, yawToward, type Placed } from './placement.ts';
import { createSignalView } from './signals.ts';
import { finishedGround } from '../../../world/surface.ts';

const SKIP = new Set<FurnitureData['kind']>(['shelter', 'ticketMachine', 'tramSignal', 'catenaryPole', 'streetLamp']);
const TILE = 200;
const LAMP_TILE = 400;

interface Tile {
  key: string;
  far: boolean;
  b: Builder;
  glass: Builder | null;
  cx: number;
  cz: number;
  mesh?: Mesh;
  glassMesh?: Mesh;
  radius: number;
}

const factory: WorldPartFactory = (build: WorldBuildContext): WorldPart => {
  // stand everything on the finished surface (raised pavements are DIM.kerb above ground.heightAt)
  build = { ...build, ground: finishedGround(build.ground, build.surface) };
  const { ctx, world, ground, tracks, sky, sim } = build;
  const quest = ctx.quality.tier === 'quest';
  const group = new Group();
  group.name = 'furniture';
  const disposables: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(o: T): T => (disposables.push(o), o);

  const atlas = createAtlas(Math.min(1024, ctx.quality.textureSize), ctx.renderer);
  disposables.push({ dispose: () => atlas.texture.dispose() });
  const mctx: M.ModelCtx = { rect: (n) => atlas.rect(n), low: quest };
  const U = createUniforms(sky);
  const mainMat = own(createMainMaterial(atlas.texture, U));
  const glassMat = own(createGlassMaterial());
  const flagMat = own(createFlagMaterial(atlas.texture, U));

  const sp = buildSpatial(world, tracks, ground);

  // ───────────── tiles ─────────────
  const tiles = new Map<string, Tile>();
  const tileFor = (x: number, z: number, size: number, far: boolean): Tile => {
    const cx = Math.floor(x / size), cz = Math.floor(z / size);
    const k = `${far ? 'L' : 'N'}${cx},${cz}`;
    let t = tiles.get(k);
    if (!t) {
      const b = new Builder(atlas.rect('white'));
      b.seg = quest ? 0.5 : 1;
      t = { key: k, far, b, glass: null, cx: (cx + 0.5) * size, cz: (cz + 0.5) * size, radius: size * 0.75 };
      tiles.set(k, t);
    }
    return t;
  };
  const tileAt = (x: number, z: number): Tile => tileFor(x, z, TILE, false);
  /** Lamps live in their own coarse tiles: they stay visible much farther than the small furniture. */
  const lampTileAt = (x: number, z: number): Tile => tileFor(x, z, LAMP_TILE, true);
  const glassOf = (t: Tile): Builder => {
    if (!t.glass) {
      t.glass = new Builder(atlas.rect('white'));
      t.glass.seg = quest ? 0.65 : 1;
    }
    return t.glass;
  };
  const place = (t: Tile, p: Builder, x: number, z: number, yaw: number, dy = -0.02): number => {
    const y = ground.heightAt(x, z) + dy;
    p.setInstance(x, y, z, yaw);
    return y;
  };

  // ───────────── lamps ─────────────
  const plan = planLamps(world, tracks, sp);
  const lamps: Lamp[] = [];
  for (const l of plan.lamps) {
    const t = lampTileAt(l.x, l.z);
    const phase = hash2(l.x * 1.7, l.z * 0.9);
    const yaw = l.cls === 'mast' ? yawToward(l.ax, l.az) : 0;
    const y = place(t, t.b, l.x, l.z, yaw);
    if (l.cls === 'tram') M.tramColumn(t.b, phase);
    else if (l.cls === 'mast') M.roadMast(t.b, phase, l.sodium);
    else M.postTop(t.b, phase);
    const hh = l.cls === 'tram' ? 5.2 : l.cls === 'mast' ? 8.5 : 4.0;
    const reach = l.cls === 'mast' ? 1.6 : 0;
    lamps.push({
      x: l.x, y, z: l.z, hx: l.x + l.ax * reach, hy: y + hh, hz: l.z + l.az * reach, phase, sodium: l.sodium, cls: l.cls,
    });
  }

  // ───────────── other furniture ─────────────
  const placed: Placed[] = [];
  const mk = (kind: Placed['kind'], x: number, z: number, src?: FurnitureData): Placed => ({
    kind, x, y: 0, z, yaw: 0, r: hash2(x, z), src, nx: 0, nz: -1, tx: 0, tz: 1, roadD: Infinity, trackD: Infinity,
  });
  const nearby = new Map<string, number[]>();
  const nkey = (k: string, x: number, z: number) => `${k}:${Math.floor(x / 8)},${Math.floor(z / 8)}`;
  const addNear = (k: string, x: number, z: number) => {
    const key = nkey(k, x, z);
    let a = nearby.get(key);
    if (!a) nearby.set(key, (a = []));
    a.push(x, z);
  };
  const hasNear = (k: string, x: number, z: number, r: number): boolean => {
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const a = nearby.get(nkey(k, x + dx * 8, z + dz * 8));
        if (!a) continue;
        for (let i = 0; i < a.length; i += 2) if (Math.hypot(a[i] - x, a[i + 1] - z) < r) return true;
      }
    }
    return false;
  };
  const counts: Record<string, number> = {};
  let skippedPlatform = 0;
  let dropped = 0;
  const handModelled = handModelledStatueFilter(world); // drawn by the landmarks part
  for (const f of world.furniture) {
    if (SKIP.has(f.kind) || handModelled(f)) continue;
    const s = sp.resolve(f.pos[0], f.pos[2], f.kind !== 'statue' && f.kind !== 'fountain');
    if (!s) {
      if (sp.platforms.at(f.pos[0], f.pos[2])) skippedPlatform++;
      else dropped++;
      continue;
    }
    const p = mk(f.kind, s[0], s[1], f);
    orient(p, sp);
    placed.push(p);
    addNear(f.kind, p.x, p.z);
    counts[f.kind] = (counts[f.kind] ?? 0) + 1;
  }

  // road signs at tram crossings + a few common signs
  const roadById = new Map(world.roads.map((r) => [r.id, r]));
  const addSign = (x: number, z: number, yaw: number, faces: string[]): void => {
    const s = sp.resolve(x, z, false);
    if (!s) return;
    const p = mk('sign', s[0], s[1]);
    p.yaw = yaw;
    p.signs = faces;
    placed.push(p);
    counts.sign = (counts.sign ?? 0) + 1;
  };
  for (const c of world.crossings) {
    if (c.kind !== 'road' || !c.roadId) continue;
    const r = roadById.get(c.roadId);
    const t = tracks.get(c.trackId);
    if (!r || !t) continue;
    const cp = t.sample(c.s).pos;
    // nearest point on the road polyline
    let bi = -1, bd = Infinity, bt = 0;
    for (let i = 0; i + 1 < r.points.length; i++) {
      const a = r.points[i], b = r.points[i + 1];
      const ex = b[0] - a[0], ez = b[2] - a[2];
      const l2 = ex * ex + ez * ez || 1;
      const tt = Math.max(0, Math.min(1, ((cp[0] - a[0]) * ex + (cp[2] - a[2]) * ez) / l2));
      const d = Math.hypot(a[0] + ex * tt - cp[0], a[2] + ez * tt - cp[2]);
      if (d < bd) {
        bd = d;
        bi = i;
        bt = tt;
      }
    }
    if (bi < 0 || bd > 20) continue;
    const a = r.points[bi], b = r.points[bi + 1];
    const ex = b[0] - a[0], ez = b[2] - a[2];
    const el = Math.hypot(ex, ez) || 1;
    const tx = ex / el, tz = ez / el;
    const qx = a[0] + ex * bt, qz = a[2] + ez * bt;
    const faces = c.signalised ? ['tram'] : ['tram', 'giveway'];
    const reach = c.width / 2 + 11;
    const off = r.width / 2 + 1.1;
    // traffic along +T: sign before the crossing, facing -T, on the right of +T
    addSign(qx - tx * reach - tz * off, qz - tz * reach + tx * off, yawToward(-tx, -tz), faces);
    if (!r.oneway) addSign(qx + tx * reach + tz * off, qz + tz * reach - tx * off, yawToward(tx, tz), faces);
  }
  // speed limits and one-way entries on streets near the route
  let speedSigns = 0;
  for (const r of world.roads) {
    if (!r.maxSpeedKmh || r.points.length < 2 || speedSigns > 60) continue;
    if (r.kind === 'motorway' || r.kind === 'motorway_link' || r.tunnel) continue;
    const a = r.points[0], b = r.points[1];
    if (!sp.trackGrid.nearest(a[0], a[2], 120, sp.hit)) continue;
    const face = r.maxSpeedKmh === 30 ? 'speed30' : r.maxSpeedKmh === 50 ? 'speed50' : '';
    if (!face) continue;
    const ex = b[0] - a[0], ez = b[2] - a[2];
    const el = Math.hypot(ex, ez) || 1;
    const tx = ex / el, tz = ez / el;
    const off = r.width / 2 + 1.0;
    addSign(a[0] + tx * 3 - tz * off, a[2] + tz * 3 + tx * off, yawToward(-tx, -tz), [face]);
    speedSigns++;
  }

  // back-lit advertising stands on the pavement beside the corridor, every few lamps
  let tramIdx = 0;
  for (const l of plan.lamps) {
    if (l.cls !== 'tram') continue;
    if (tramIdx++ % 9 !== 4) continue;
    const x = l.x - l.az * 3.6, z = l.z + l.ax * 3.6;
    const s = sp.resolve(x, z, false);
    if (!s || sp.buildings.at(s[0], s[1]) || sp.trackDist(s[0], s[1]) < 3.4) continue;
    const p = mk('mupi', s[0], s[1]);
    p.yaw = yawToward(l.ax, l.az);
    placed.push(p);
    counts.mupi = (counts.mupi ?? 0) + 1;
  }

  // signals: groups and state
  const sig = createSignalView(world.crossings, tracks, sim, U.uSig.value);
  const signals = placed.filter((p) => p.kind === 'trafficSignal');
  for (const p of signals) p.sigKind = p.src?.tags?.highway === 'crossing' ? 'ped' : 'veh';
  sig.assign(signals);

  // ───────────── emit ─────────────
  const flags: { x: number; y: number; z: number; h: number; kind: number; r: number }[] = [];
  const benchNodes = placed.filter((p) => p.kind === 'bench');
  const benchNear = (x: number, z: number) => benchNodes.some((b) => Math.hypot(b.x - x, b.z - z) < 6);
  for (const p of placed) {
    const t = tileAt(p.x, p.z);
    const b = t.b;
    const y = place(t, b, p.x, p.z, p.yaw);
    p.y = y;
    const tags = p.src?.tags ?? {};
    switch (p.kind) {
      case 'bench': M.bench(b, p); break;
      case 'wasteBasket': M.wasteBasket(b, mctx, p.trackD < 70 || p.r < 0.35, p.r); break;
      case 'bollard': M.bollard(b, p); break;
      case 'bicycleParking': M.bicycleParking(b, mctx, p); break;
      case 'postBox': M.postBox(b); break;
      case 'hydrant': M.hydrant(b); break;
      case 'kiosk': M.kiosk(b, mctx, p.r); break;
      case 'statue': M.statue(b, p); break;
      case 'fountain': M.fountain(b, glassOf(t), p.r); break;
      case 'sign': M.roadSign(b, mctx, p.signs ?? ['tram']); break;
      case 'mupi': M.mupi(b, mctx, p.r); break;
      case 'flagpole': {
        const h = 6 + Math.floor(p.r * 4);
        M.flagpole(b, h);
        flags.push({ x: p.x, y: y + h - 0.15, z: p.z, h: 1.0 + p.r * 0.2, kind: Math.floor(hash2(p.z, p.x) * 4), r: p.r });
        break;
      }
      case 'trafficSignal': {
        const ped = p.sigKind === 'ped';
        M.signal(b, mctx, p.group ?? 0, !ped, ped || p.r < 0.3);
        break;
      }
      case 'busStop': {
        M.busStopPole(b, mctx, p.r);
        if (tags.shelter === 'yes') {
          // shelter behind the pole, upstream, opening to the road
          const sx = p.x - p.nx * 0.75 - p.tx * 2.4, sz = p.z - p.nz * 0.75 - p.tz * 2.4;
          if (sp.resolve(sx, sz, false) && p.roadD !== Infinity) {
            place(t, b, sx, sz, yawToward(p.nx, p.nz));
            M.busShelter(b, glassOf(t), mctx, tags.bench === 'yes' && !benchNear(p.x, p.z), p.r);
          }
        }
        break;
      }
      default: break;
    }
  }

  // ───────────── meshes ─────────────
  const tileGroup = new Group();
  tileGroup.name = 'furniture tiles';
  group.add(tileGroup);
  let triangles = 0;
  for (const t of tiles.values()) {
    const g = t.b.build();
    if (g) {
      triangles += t.b.triangles;
      own(g);
      t.mesh = new Mesh(g, mainMat);
      t.mesh.name = `furniture ${t.key}`;
      t.mesh.receiveShadow = ctx.quality.shadows;
      t.mesh.castShadow = false;
      tileGroup.add(t.mesh);
    }
    if (t.glass) {
      const gg = t.glass.build();
      if (gg) {
        own(gg);
        t.glassMesh = new Mesh(gg, glassMat);
        t.glassMesh.name = `furniture glass ${t.key}`;
        t.glassMesh.renderOrder = 2;
        tileGroup.add(t.glassMesh);
      }
    }
    t.b = null as unknown as Builder;
    t.glass = null;
  }

  // flags
  let flagMesh: Mesh | null = null;
  if (flags.length) {
    const nu = quest ? 5 : 10, nv = quest ? 2 : 4;
    const per = (nu + 1) * (nv + 1);
    const pos = new Float32Array(flags.length * per * 3);
    const uv = new Float32Array(flags.length * per * 2);
    const aFlag = new Float32Array(flags.length * per * 3);
    const aPivot = new Float32Array(flags.length * per * 3);
    const nrm = new Float32Array(flags.length * per * 3);
    const idx: number[] = [];
    flags.forEach((f, i) => {
      const rc = atlas.rect(`flag${f.kind}`);
      const L = f.h * 1.5;
      for (let v = 0; v <= nv; v++) {
        for (let u = 0; u <= nu; u++) {
          const k = i * per + v * (nu + 1) + u;
          pos[k * 3] = 0.07 + (u / nu) * L;
          pos[k * 3 + 1] = -(v / nv) * f.h;
          pos[k * 3 + 2] = 0;
          nrm[k * 3 + 2] = 1;
          uv[k * 2] = rc[0] + (rc[2] - rc[0]) * (u / nu);
          uv[k * 2 + 1] = rc[3] - (rc[3] - rc[1]) * (v / nv);
          aFlag[k * 3] = u / nu;
          aFlag[k * 3 + 1] = f.r * 6.28;
          aPivot[k * 3] = f.x;
          aPivot[k * 3 + 1] = f.y;
          aPivot[k * 3 + 2] = f.z;
        }
      }
      for (let v = 0; v < nv; v++) {
        for (let u = 0; u < nu; u++) {
          const a = i * per + v * (nu + 1) + u, b = a + 1, c = a + nu + 1, d = c + 1;
          idx.push(a, c, b, b, c, d);
        }
      }
    });
    const fg = own(new BufferGeometry());
    fg.setAttribute('position', new BufferAttribute(pos, 3));
    fg.setAttribute('normal', new BufferAttribute(nrm, 3));
    fg.setAttribute('uv', new BufferAttribute(uv, 2));
    fg.setAttribute('aFlag', new BufferAttribute(aFlag, 3));
    fg.setAttribute('aPivot', new BufferAttribute(aPivot, 3));
    fg.setIndex(idx);
    flagMesh = new Mesh(fg, flagMat);
    flagMesh.name = 'flags';
    flagMesh.frustumCulled = false;
    group.add(flagMesh);
    triangles += idx.length / 3;
  }

  // lighting
  const lighting = createLighting(ctx, lamps, ground, sky, U);
  group.add(lighting.group);
  disposables.push({ dispose: () => lighting.dispose() });

  // ───────────── update ─────────────
  let lodT = 1e9;
  let sigT = 1e9;
  const R_NEAR = quest ? 130 : 330;
  const R_FAR = Math.min(ctx.quality.drawDistance, quest ? 420 : 1300);
  const R_SHADOW = 130;
  const tileList = [...tiles.values()].filter((t) => t.mesh);
  const update = (frame: WorldFrame): void => {
    const dt = frame.dt;
    U.uPanel.value = 0.25 + 2.2 * U.uOn.value;
    sigT += dt;
    if (sigT >= 0.05) {
      sigT = 0;
      sig.update(frame.time);
    }
    lodT += dt;
    if (lodT >= 0.33) {
      lodT = 0;
      const fp = frame.focusPos;
      const cx = frame.camera.position.x, cz = frame.camera.position.z;
      for (const t of tileList) {
        const d = Math.min(Math.hypot(cx - t.cx, cz - t.cz), Math.hypot(fp.x - t.cx, fp.z - t.cz)) - t.radius;
        const vis = d < (t.far ? R_FAR : R_NEAR);
        t.mesh!.visible = vis;
        if (t.glassMesh) t.glassMesh.visible = vis && d < 250;
        t.mesh!.castShadow = ctx.quality.shadows && d < R_SHADOW;
      }
      if (flagMesh) {
        let near = false;
        for (let k = 0; k < flags.length && !near; k++) near = Math.hypot(flags[k].x - cx, flags[k].z - cz) < R_NEAR + 60;
        flagMesh.visible = near;
      }
    }
    lighting.update(dt, frame.focusPos, frame.camera, frame.time);
  };

  // debug
  const dbg = {
    lamps: lamps.length,
    osmLamps: plan.osm,
    proceduralTramLamps: plan.procTram,
    proceduralStreetLamps: plan.procStreet,
    placed: counts,
    skippedOnPlatform: skippedPlatform,
    droppedInCarriageway: dropped,
    signalGroups: { tram: sig.tramGroups, fixed: sig.fixedGroups },
    triangles,
    tiles: tileList.length,
    lights: lighting.lights as PointLight[],
    lightCount: () => {
      let n = 0;
      ctx.scene.traverse((o) => {
        if ((o as { isLight?: boolean }).isLight) n++;
      });
      return n;
    },
    inFrustum: () => {
      const f = new Frustum();
      f.setFromProjectionMatrix(new Matrix4().multiplyMatrices(ctx.camera.projectionMatrix, ctx.camera.matrixWorldInverse));
      let n = 0, tr = 0;
      group.traverse((o) => {
        const m = o as Mesh;
        if (!m.isMesh || !m.visible) return;
        if (!m.frustumCulled || f.intersectsObject(m)) {
          n++;
          tr += m.geometry.index ? m.geometry.index.count / 3 : 0;
        }
      });
      return { drawCalls: n, triangles: Math.round(tr) };
    },
    meshInfo: () => {
      const f = new Frustum();
      f.setFromProjectionMatrix(new Matrix4().multiplyMatrices(ctx.camera.projectionMatrix, ctx.camera.matrixWorldInverse));
      const out: string[] = [];
      group.traverse((o) => {
        const m = o as Mesh;
        if (!m.isMesh || !m.visible) return;
        if (!m.frustumCulled || f.intersectsObject(m)) out.push(`${m.name}:${m.geometry.index ? m.geometry.index.count / 3 : 0}`);
      });
      return out;
    },
    sigState: U.uSig.value,
    sigGroups: sig.groups,
    lampList: lamps,
    items: placed,
    signalItems: signals,
    focusOn: (i: number) => new Vector3(lamps[i].x, lamps[i].y, lamps[i].z),
    mats: [mainMat, glassMat, flagMat] as MeshStandardMaterial[],
  };
  (globalThis as Record<string, unknown>).furnitureDebug = dbg;

  return {
    name: 'furniture',
    group,
    update,
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
};

export default factory;

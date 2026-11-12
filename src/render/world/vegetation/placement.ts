/**
 * Tree placement and classification: turns `world.trees` (+ synthetic trees for tree-less forest areas) into a flat
 * struct-of-arrays with archetype, pheno, size, ground height, lamp proximity, track-clearance plane and a
 * precomputed instance matrix.
 *
 * Species: 71 % of the trees have no species (all of them near the route). They are inferred from context:
 *  - LiDAR-defaulted young trees (height 6.0 m, crown 3.6 m) → staked saplings (lime / hornbeam / maple / cherry);
 *  - aligned street trees (two neighbours on opposite sides at 4-15 m) → mostly London planes when tall, limes,
 *    hornbeams, maples when small (Boulevard d'Avroy and Sauvenière alignments are planes);
 *  - trees inside parks (Parc d'Avroy...) → horse chestnut, plane, lime, maple, beech, copper beech, birch, conifers by
 *    height class; the cluster around the Rogier monument is chestnuts with a copper beech (ref2.jpg);
 *  - elsewhere (gardens, hillsides) → a mixed broadleaf palette with some conifers.
 * Known species map by genus (Platanus, Aesculus, Tilia, Acer, Fagus, Betula, Carpinus, Quercus, Pinus, ...).
 */
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { Vec2 } from '../../../core/contracts.ts';
import type { WorldBuildContext } from '../types.ts';
import { ARCH, PHENO, type ArchetypeId, type PhenoId } from './species.ts';
import { Rng, clamp, hash2 } from './rng.ts';

export const FLAG_STAKED = 1;
export const FLAG_PIT = 2;
export const FLAG_SYNTHETIC = 4;
export const FLAG_PARK = 8;

export interface TreeSet {
  n: number;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  h: Float32Array;
  w: Float32Array;
  rot: Float32Array;
  rand: Float32Array;
  lamp: Float32Array;
  arch: Uint8Array;
  pheno: Uint8Array;
  variant: Uint8Array;
  cell: Uint8Array;
  flags: Uint8Array;
  /** Track clearance plane per tree (nx, nz, c, yTop): world points with nx·x + nz·z + c < 0 and y < yTop are pushed back. */
  clip: Float32Array;
  /** Instance matrix (column-major) per tree, model scaled to the tree. */
  matrix: Float32Array;
  stats: { data: number; synthetic: number; relocated: number; pruned: number; defaultedYoung: number; inferred: number };
}

function inPoly(p: Vec2[], x: number, z: number): boolean {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const a = p[i], b = p[j];
    if ((a[1] > z) !== (b[1] > z) && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

function polyArea(p: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length];
    a += p[i][0] * q[1] - q[0] * p[i][1];
  }
  return Math.abs(a / 2);
}

type Weighted = [PhenoId, number][];
function pick(w: Weighted, r: number): PhenoId {
  let tot = 0;
  for (const [, v] of w) tot += v;
  let acc = 0;
  for (const [k, v] of w) {
    acc += v / tot;
    if (r < acc) return k;
  }
  return w[w.length - 1][0];
}

function phenoFromSpecies(sp: string): { pheno: PhenoId; columnar?: boolean } | null {
  const s = sp.toLowerCase();
  const columnar = /fastigiata|italica|pyramidal|columnar|'fastigiata'/.test(s);
  const g = s.split(/[\s']/)[0];
  const purple = /atropurpure|crimson|faassen|nigra'|purpure|atropunicea|royal red|schwedleri/.test(s);
  let pheno: PhenoId | null = null;
  switch (g) {
    case 'platanus': pheno = 'plane'; break;
    case 'aesculus': pheno = s.includes('carnea') ? 'chestnutRed' : 'chestnut'; break;
    case 'tilia': pheno = 'lime'; break;
    case 'acer': pheno = purple ? 'purple' : 'maple'; break;
    case 'fagus': pheno = purple ? 'copperBeech' : 'beech'; break;
    case 'carpinus': pheno = 'hornbeam'; break;
    case 'betula': pheno = 'birch'; break;
    case 'quercus': case 'castanea': case 'juglans': case 'ulmus': case 'zelkova': case 'liriodendron': case 'liquidambar': pheno = 'oak'; break;
    case 'fraxinus': case 'robinia': case 'gleditsia': case 'sophora': case 'styphnolobium': case 'ailanthus': case 'koelreuteria': case 'sorbus': pheno = 'ash'; break;
    case 'prunus': pheno = purple ? 'purple' : 'cherry'; break;
    case 'malus': case 'pyrus': case 'crataegus': case 'magnolia': case 'cercis': pheno = 'cherry'; break;
    case 'populus': case 'salix': case 'alnus': case 'corylus': case 'ginkgo': case 'catalpa': case 'paulownia': pheno = 'lime'; break;
    case 'pinus': pheno = 'pine'; break;
    case 'larix': case 'taxodium': case 'metasequoia': pheno = 'larch'; break;
    case 'picea': case 'abies': case 'cedrus': case 'taxus': case 'thuya': case 'thuja': case 'chamaecyparis': case 'juniperus': case 'sequoiadendron': case 'sequoia': case 'pseudotsuga': case 'cupressus': case 'tsuga': case 'cryptomeria': case 'araucaria': pheno = 'conifer'; break;
    default: pheno = null;
  }
  if (!pheno) return null;
  return { pheno, columnar };
}

function archFor(pheno: PhenoId, h: number, columnar: boolean, r: number): ArchetypeId {
  if (columnar) return 'columnar';
  switch (pheno) {
    case 'plane': return 'plane';
    case 'chestnut': case 'chestnutRed': return 'chestnut';
    case 'lime': return 'lime';
    case 'maple': case 'purple': case 'ash': case 'cherry': return 'maple';
    case 'oak': return r < 0.5 ? 'maple' : 'beech';
    case 'copperBeech': case 'beech': return 'beech';
    case 'hornbeam': return h < 12 && r < 0.3 ? 'columnar' : 'beech';
    case 'birch': return 'birch';
    case 'conifer': case 'larch': return 'conifer';
    case 'pine': return 'pine';
  }
  return 'maple';
}

export interface ModelInfo {
  /** [arch index][variant] → nominal height and crown radius of the generated model. */
  height: number[][];
  radius: number[][];
}

export function collectTrees(build: WorldBuildContext, variants: number, quest: boolean): Omit<TreeSet, 'matrix'> & { finalize(models: ModelInfo): TreeSet } {
  const { world, ground, tracks } = build;
  const green = world.areas.filter((a) => a.kind === 'park' || a.kind === 'garden' || a.kind === 'forest' || a.kind === 'cemetery');
  const greenBoxes = green.map((a) => {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const p of a.polygon) {
      x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]);
    }
    return [x0, z0, x1, z1];
  });
  const areaAt = (x: number, z: number) => {
    for (let i = 0; i < green.length; i++) {
      const b = greenBoxes[i];
      if (x < b[0] || x > b[2] || z < b[1] || z > b[3]) continue;
      if (inPoly(green[i].polygon, x, z)) return green[i];
    }
    return null;
  };

  // ───── raw list: data trees + synthetic forest trees ─────
  interface Raw { x: number; z: number; h: number; crown?: number; species?: string; leafType?: string; synthetic: boolean }
  const raw: Raw[] = world.trees.map((t) => ({ x: t.pos[0], z: t.pos[2], h: t.height, crown: t.crown, species: t.species, leafType: t.leafType, synthetic: false }));
  // forests (and the large tree-less parks of the hillsides) with no LiDAR trees: scatter trees
  const dataGrid = new Map<string, number>();
  for (const t of raw) {
    const k = `${Math.floor(t.x / 40)},${Math.floor(t.z / 40)}`;
    dataGrid.set(k, (dataGrid.get(k) ?? 0) + 1);
  }
  let synthetic = 0;
  for (const a of world.areas) {
    if (a.kind !== 'forest' && a.kind !== 'park') continue;
    const area = polyArea(a.polygon);
    if (area < 1500) continue;
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const p of a.polygon) {
      x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]);
    }
    const forest = a.kind === 'forest';
    const spacing = (forest ? 7.5 : 13) * (quest ? 1.35 : 1);
    const rng = new Rng(Math.floor(x0 * 31 + z0 * 17));
    for (let z = z0 + spacing / 2; z < z1; z += spacing) {
      for (let x = x0 + spacing / 2; x < x1; x += spacing) {
        const px = x + (rng.next() - 0.5) * spacing * 0.9, pz = z + (rng.next() - 0.5) * spacing * 0.9;
        if (!inPoly(a.polygon, px, pz)) continue;
        if (a.holes?.some((h) => inPoly(h, px, pz))) continue;
        // skip where the LiDAR already found trees (the corridor)
        if ((dataGrid.get(`${Math.floor(px / 40)},${Math.floor(pz / 40)}`) ?? 0) > 0) continue;
        if (!forest && rng.next() < 0.35) continue; // parks are open
        raw.push({ x: px, z: pz, h: forest ? rng.range(12, 24) : rng.range(9, 22), synthetic: true, leafType: forest && rng.next() < 0.12 ? 'needleleaved' : undefined });
        synthetic++;
      }
    }
  }

  const n = raw.length;
  const set = {
    n,
    x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n), h: new Float32Array(n), w: new Float32Array(n),
    rot: new Float32Array(n), rand: new Float32Array(n), lamp: new Float32Array(n),
    arch: new Uint8Array(n), pheno: new Uint8Array(n), variant: new Uint8Array(n), cell: new Uint8Array(n), flags: new Uint8Array(n),
    clip: new Float32Array(n * 4),
    stats: { data: world.trees.length, synthetic, relocated: 0, pruned: 0, defaultedYoung: 0, inferred: 0 },
  };

  // neighbour grid for alignment detection
  const G = 16;
  const grid = new Map<string, number[]>();
  raw.forEach((t, i) => {
    if (t.synthetic) return;
    const k = `${Math.floor(t.x / G)},${Math.floor(t.z / G)}`;
    let l = grid.get(k);
    if (!l) grid.set(k, (l = []));
    l.push(i);
  });
  const aligned = (i: number): boolean => {
    const t = raw[i];
    const gx = Math.floor(t.x / G), gz = Math.floor(t.z / G);
    const dirs: [number, number][] = [];
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      for (const j of grid.get(`${gx + dx},${gz + dz}`) ?? []) {
        if (j === i) continue;
        const ex = raw[j].x - t.x, ez = raw[j].z - t.z;
        const d = Math.hypot(ex, ez);
        if (d > 3.5 && d < 15) dirs.push([ex / d, ez / d]);
      }
    }
    for (let a = 0; a < dirs.length; a++) for (let b = a + 1; b < dirs.length; b++) {
      if (dirs[a][0] * dirs[b][0] + dirs[a][1] * dirs[b][1] < -0.94) return true;
    }
    return false;
  };

  const rogier = world.furniture.find((f) => f.kind === 'statue' && f.name === 'Charles Rogier');
  let rogierBig = -1;
  if (rogier) {
    let best = 0;
    raw.forEach((t, i) => {
      const d = Math.hypot(t.x - rogier.pos[0], t.z - rogier.pos[2]);
      if (d < 32 && !t.synthetic && t.h > best && t.h !== 6) {
        best = t.h;
        rogierBig = i;
      }
    });
  }

  const lamps = world.furniture.filter((f) => f.kind === 'streetLamp');
  const lampGrid = new Map<string, number[]>();
  lamps.forEach((l, i) => {
    const k = `${Math.floor(l.pos[0] / 20)},${Math.floor(l.pos[2] / 20)}`;
    let a = lampGrid.get(k);
    if (!a) lampGrid.set(k, (a = []));
    a.push(i);
  });
  const trackList = [...tracks.values()];

  for (let i = 0; i < n; i++) {
    const t = raw[i];
    let x = t.x, z = t.z;
    const r = hash2(x, z, 1), r2 = hash2(x, z, 2), r3 = hash2(x, z, 3);
    const area = areaAt(x, z);
    const inGreen = !!area;
    let flags = inGreen && area.kind !== 'forest' ? FLAG_PARK : 0;
    if (t.synthetic) flags |= FLAG_SYNTHETIC;
    let h = clamp(t.h, 2, 40);
    const defaulted = !t.synthetic && !t.species && Math.abs(t.h - 6) < 0.05 && (t.crown === undefined || Math.abs(t.crown - 3.6) < 0.05);
    let pheno: PhenoId;
    let archId: ArchetypeId;
    let columnar = false;
    const known = t.species ? phenoFromSpecies(t.species) : null;
    if (known) {
      pheno = known.pheno;
      columnar = !!known.columnar;
      archId = archFor(pheno, h, columnar, r2);
      if (h <= 7 && !columnar && pheno !== 'conifer' && pheno !== 'pine') archId = 'sapling';
    } else {
      set.stats.inferred++;
      if (defaulted) {
        set.stats.defaultedYoung++;
        pheno = pick([['lime', 0.4], ['hornbeam', 0.25], ['maple', 0.2], ['cherry', 0.1], ['ash', 0.05]], r);
        archId = 'sapling';
        h = 4.5 + r2 * 3;
      } else if (t.leafType === 'needleleaved') {
        pheno = r < 0.3 ? 'pine' : 'conifer';
        archId = pheno === 'pine' ? 'pine' : 'conifer';
      } else if (i === rogierBig) {
        pheno = 'copperBeech';
        archId = 'beech';
      } else if (rogier && Math.hypot(x - rogier.pos[0], z - rogier.pos[2]) < 48 && h > 9) {
        pheno = r < 0.8 ? 'chestnut' : 'lime';
        archId = pheno === 'chestnut' ? 'chestnut' : 'lime';
      } else if (inGreen && area.kind !== 'forest' && !t.synthetic) {
        const w: Weighted = h >= 22
          ? [['plane', 0.3], ['chestnut', 0.24], ['beech', 0.14], ['lime', 0.14], ['copperBeech', 0.06], ['oak', 0.08], ['conifer', 0.04]]
          : h >= 12
            ? [['chestnut', 0.24], ['lime', 0.17], ['maple', 0.18], ['plane', 0.1], ['copperBeech', 0.05], ['beech', 0.05], ['birch', 0.06], ['hornbeam', 0.05], ['conifer', 0.06], ['ash', 0.04]]
            : [['maple', 0.22], ['birch', 0.14], ['cherry', 0.14], ['hornbeam', 0.14], ['conifer', 0.14], ['purple', 0.06], ['lime', 0.1], ['pine', 0.06]];
        pheno = pick(w, r);
        archId = archFor(pheno, h, false, r2);
      } else if (!t.synthetic && aligned(i)) {
        pheno = h >= 13 ? pick([['plane', 0.72], ['lime', 0.2], ['chestnut', 0.08]], r) : pick([['lime', 0.35], ['hornbeam', 0.25], ['maple', 0.25], ['cherry', 0.15]], r);
        archId = archFor(pheno, h, false, r2);
        if (h <= 7.5) archId = 'sapling';
      } else if (t.synthetic && area?.kind === 'forest') {
        pheno = t.leafType === 'needleleaved' ? 'conifer' : pick([['oak', 0.3], ['beech', 0.22], ['maple', 0.2], ['ash', 0.13], ['birch', 0.08], ['hornbeam', 0.07]], r);
        archId = archFor(pheno, h, false, r2);
      } else {
        pheno = pick([['maple', 0.24], ['ash', 0.14], ['lime', 0.1], ['birch', 0.12], ['chestnut', 0.08], ['oak', 0.1], ['conifer', 0.1], ['cherry', 0.06], ['purple', 0.03], ['pine', 0.03]], r);
        archId = archFor(pheno, h, false, r2);
        if (h <= 6.5 && pheno !== 'conifer' && pheno !== 'pine') archId = 'sapling';
      }
    }
    const arch = ARCH[archId];
    // crown width: measured when it is not the pipeline default (0.6 h)
    const measured = t.crown !== undefined && Math.abs(t.crown - 0.6 * t.h) > 0.2;
    let w = measured ? clamp(t.crown!, h * 0.25, h * 1.1) : h * arch.widthRatio * (0.85 + 0.3 * r3);
    if (archId === 'sapling') w = h * (0.45 + 0.2 * r3);
    if (archId === 'columnar') w = Math.min(w, h * 0.38);

    // ── track clearance ──
    let cx = 0, cz = 0, cc = -1e9, cyTop = -1e9;
    const cd = ground.corridorDistance(x, z);
    if (cd < 12) {
      let best: { tr: (typeof trackList)[number]; s: number; distance: number; lateral: number } | null = null;
      for (const tr of trackList) {
        const nn = tr.nearest(x, z);
        if (!best || nn.distance < best.distance) best = { tr, ...nn };
      }
      if (best) {
        const sp = best.tr.sample(best.s);
        const tx = sp.tangent[0], tz = sp.tangent[2];
        const tl = Math.hypot(tx, tz) || 1;
        // left normal of the direction of travel (+X east, +Z south: left of (1, 0) is (0, -1))
        let lx = tz / tl, lz = -tx / tl;
        const side = best.lateral >= 0 ? 1 : -1;
        lx *= side;
        lz *= side;
        const minD = archId === 'sapling' ? 2.6 : 3.0;
        if (best.distance < minD) {
          x = sp.pos[0] + lx * minD;
          z = sp.pos[2] + lz * minD;
          set.stats.relocated++;
        }
        // clearance plane 2.1 m from the centreline, up to 6.8 m above the rail (tram + catenary)
        const px = sp.pos[0] + lx * 2.1, pz = sp.pos[2] + lz * 2.1;
        cx = lx;
        cz = lz;
        cc = -(lx * px + lz * pz);
        cyTop = sp.pos[1] + 6.8;
        if (w / 2 > Math.max(best.distance, minD) - 2.1) set.stats.pruned++;
      }
    }

    const y = ground.heightAt(x, z);
    // lamp proximity (lamp heads ~8 m; light reaches a crown within ~12 m)
    // Packed as `azimuthBin + proximity` (bin 0..15 of the direction tree -> strongest lamp, proximity < 1): the shaders
    // recover the lamp's side so only leaves facing and close to it get the warm fill (see FRAG_LIGHT_EXTRA).
    let lamp = 0;
    let lampAz = 0;
    {
      const gx = Math.floor(x / 20), gz = Math.floor(z / 20);
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        for (const li of lampGrid.get(`${gx + dx},${gz + dz}`) ?? []) {
          const l = lamps[li];
          const d = Math.hypot(l.pos[0] - x, l.pos[2] - z);
          const pr = clamp(1 - (d - w * 0.3) / 12, 0, 1);
          if (pr > lamp) {
            lamp = pr;
            lampAz = Math.atan2(l.pos[2] - z, l.pos[0] - x);
          }
        }
      }
    }
    if (lamp > 0) lamp = (Math.floor((((lampAz / (Math.PI * 2)) % 1) + 1) % 1 * 16) % 16) + Math.min(lamp, 0.999);
    if (archId === 'sapling' && !t.synthetic && (!inGreen || cd < 15)) flags |= FLAG_STAKED;
    if (!inGreen && !t.synthetic && cd > 2.5) flags |= FLAG_PIT;

    set.x[i] = x;
    set.y[i] = y;
    set.z[i] = z;
    set.h[i] = h;
    set.w[i] = w;
    set.rot[i] = r2 * Math.PI * 2;
    set.rand[i] = r3;
    set.lamp[i] = lamp;
    set.arch[i] = arch.index;
    set.pheno[i] = PHENO[pheno].index;
    set.variant[i] = Math.floor(hash2(x, z, 9) * variants) % variants;
    set.cell[i] = PHENO[pheno].leafCell;
    set.flags[i] = flags;
    set.clip[i * 4] = cx;
    set.clip[i * 4 + 1] = cz;
    set.clip[i * 4 + 2] = cc;
    set.clip[i * 4 + 3] = cyTop;
  }

  return {
    ...set,
    finalize(models: ModelInfo): TreeSet {
      const matrix = new Float32Array(n * 16);
      const m = new Matrix4(), q = new Quaternion(), p = new Vector3(), s = new Vector3(), up = new Vector3(0, 1, 0);
      for (let i = 0; i < n; i++) {
        const a = set.arch[i], v = set.variant[i];
        const mh = models.height[a][v], mr = models.radius[a][v];
        const sy = set.h[i] / mh;
        const sxz = clamp(set.w[i] / (2 * mr), sy * 0.7, sy * 1.45);
        q.setFromAxisAngle(up, set.rot[i]);
        p.set(set.x[i], set.y[i] - 0.05, set.z[i]);
        s.set(sxz, sy, sxz);
        m.compose(p, q, s);
        m.toArray(matrix, i * 16);
      }
      return { ...set, matrix };
    },
  };
}

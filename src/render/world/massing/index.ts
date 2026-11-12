/**
 * 'massing': a deliberately plain context part for sandboxes. Part authors enable it (`?massing=1` in the harness)
 * to see their own work in context until the real parts exist. Never shipped in the app.
 *
 *  - buildings: untextured light-grey extrusions (footprint, holes, LiDAR height) with a darker roof block for
 *    non-flat roofs; walls go down to the ground at each footprint vertex (`ground.heightAt`), merged per 600 m tile
 *    (about 10 draw calls for the whole city).
 *  - ground: flat-shaded mesh following `ground.heightAt`: 5 m grid within 150 m of the tracks, 20 m grid (= the data
 *    grid) elsewhere over the whole terrain extent. Corridor (< 12 m from a track) tinted brown-grey.
 *  - lines: track centrelines as thin ribbons (main-out red, main-in blue), road centrelines (yellow, orange for
 *    major roads, grey-green for foot/cycle paths), area outlines (water blue, parks green, plazas/parking grey).
 *  - stations: platforms extruded by their height + a magenta pole at each platform centre.
 */
import {
  BufferAttribute, BufferGeometry, Color, DoubleSide, Group, LineBasicMaterial, LineSegments, Mesh, MeshStandardMaterial, ShapeUtils, Vector2,
  type Material,
} from 'three';
import type { Vec2, Vec3 } from '../../../core/contracts.ts';
import type { GroundModel } from '../../../world/ground.ts';
import type { WorldBuildContext, WorldPart, WorldPartFactory } from '../types.ts';

// ───────────────────────── tiny mesh builder ─────────────────────────

class Mesher {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  idx: number[] = [];
  get count(): number {
    return this.pos.length / 3;
  }
  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, c: Color): number {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.col.push(c.r, c.g, c.b);
    return this.count - 1;
  }
  /** Triangle wound so that its geometric normal agrees with (nx, ny, nz). */
  tri(a: number, b: number, c: number, nx: number, ny: number, nz: number): void {
    const p = this.pos;
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    const d = (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz;
    if (d >= 0) this.idx.push(a, b, c);
    else this.idx.push(a, c, b);
  }
  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.setIndex(new BufferAttribute(this.count > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx), 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

function signedArea(ring: Vec2[]): number {
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const p = ring[i], q = ring[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/**
 * Vertical prism: walls from per-vertex `bottoms` up to `top`, flat cap at `top`. Holes optional.
 * Rings are used as given (any winding); wall normals point away from the solid.
 */
function prism(m: Mesher, ring: Vec2[], holes: Vec2[][] | undefined, bottoms: number[][], top: number, wall: Color, cap: Color): void {
  const rings = [ring, ...(holes ?? [])];
  // walls
  for (let r = 0; r < rings.length; r++) {
    const rg = rings[r];
    const n = rg.length;
    const sa = signedArea(rg);
    const sgn = (sa >= 0 ? 1 : -1) * (r === 0 ? 1 : -1);
    for (let i = 0; i < n; i++) {
      const p = rg[i], q = rg[(i + 1) % n];
      const dx = q[0] - p[0], dz = q[1] - p[1];
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) continue;
      const nx = (sgn * dz) / len, nz = (-sgn * dx) / len;
      const bp = bottoms[r][i], bq = bottoms[r][(i + 1) % n];
      const a = m.vertex(p[0], bp, p[1], nx, 0, nz, wall);
      const b = m.vertex(q[0], bq, q[1], nx, 0, nz, wall);
      const c = m.vertex(q[0], Math.max(top, bq), q[1], nx, 0, nz, wall);
      const d = m.vertex(p[0], Math.max(top, bp), p[1], nx, 0, nz, wall);
      m.tri(a, b, c, nx, 0, nz);
      m.tri(a, c, d, nx, 0, nz);
    }
  }
  // cap
  const flat: Vec2[] = [];
  for (const rg of rings) for (const p of rg) flat.push(p);
  const tris = ShapeUtils.triangulateShape(
    ring.map((p) => new Vector2(p[0], p[1])),
    (holes ?? []).map((h) => h.map((p) => new Vector2(p[0], p[1]))),
  );
  const base = m.count;
  for (const p of flat) m.vertex(p[0], top, p[1], 0, 1, 0, cap);
  for (const t of tris) m.tri(base + t[0], base + t[1], base + t[2], 0, 1, 0);
}

function centroid(ring: Vec2[]): Vec2 {
  let x = 0, z = 0;
  for (const p of ring) {
    x += p[0];
    z += p[1];
  }
  return [x / ring.length, z / ring.length];
}

function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10007) / 10007;
}

// ───────────────────────── the part ─────────────────────────

const factory: WorldPartFactory = (build: WorldBuildContext): WorldPart => {
  const { world, ground, tracks, ctx } = build;
  const shadows = ctx.quality.shadows;
  const group = new Group();
  group.name = 'massing';
  const disposables: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(o: T): T => (disposables.push(o), o);

  // ───── buildings, merged per 600 m tile ─────
  const wallMat = own(new MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 }));
  const tiles = new Map<string, Mesher>();
  const TILE = 600;
  const col = new Color();
  const colRoof = new Color();
  for (const b of world.buildings) {
    if (b.footprint.length < 3) continue;
    const c = centroid(b.footprint);
    const key = `${Math.floor(c[0] / TILE)},${Math.floor(c[1] / TILE)}`;
    let m = tiles.get(key);
    if (!m) tiles.set(key, (m = new Mesher()));
    const rings = [b.footprint, ...(b.holes ?? [])];
    const bottoms = rings.map((rg) => rg.map((p) => ground.heightAt(p[0], p[1])));
    let gMin = Infinity;
    for (const bt of bottoms) for (const y of bt) gMin = Math.min(gMin, y);
    const top = gMin + Math.max(2.5, b.height);
    const v = 0.74 + 0.16 * hash01(b.id);
    col.setRGB(v, v, v * 0.98);
    colRoof.setRGB(v * 0.62, v * 0.62, v * 0.6);
    prism(m, b.footprint, b.holes, bottoms, top, col, colRoof);
    if (b.roof.shape !== 'flat' && b.roof.height > 0.4 && !b.holes) {
      // simple roof block: footprint shrunk 40 % towards its centroid, raised by the roof height
      const k = 0.6;
      const inner = b.footprint.map((p): Vec2 => [c[0] + (p[0] - c[0]) * k, c[1] + (p[1] - c[1]) * k]);
      prism(m, inner, undefined, [inner.map(() => top)], top + b.roof.height * 0.85, colRoof, colRoof);
    }
  }
  const buildings = new Group();
  buildings.name = 'buildings';
  for (const [key, m] of tiles) {
    const mesh = new Mesh(own(m.geometry()), wallMat);
    mesh.name = `buildings ${key}`;
    mesh.castShadow = shadows;
    mesh.receiveShadow = shadows;
    buildings.add(mesh);
  }
  group.add(buildings);

  // ───── ground ─────
  const T = world.terrain;
  const trackPts: number[] = [];
  for (const tr of tracks.values()) for (let s = 0; s <= tr.length; s += 20) {
    const p = tr.sample(s).pos;
    trackPts.push(p[0], p[2]);
  }
  const nearTrack = (x: number, z: number, r: number): boolean => {
    const r2 = r * r;
    for (let i = 0; i < trackPts.length; i += 2) {
      const dx = trackPts[i] - x, dz = trackPts[i + 1] - z;
      if (dx * dx + dz * dz < r2) return true;
    }
    return false;
  };
  const corridorDistance = (ground as Partial<GroundModel>).corridorDistance?.bind(ground) ?? (() => Infinity);
  const gm = new Mesher();
  const gcol = new Color();
  const TS = 100; // tile size, aligned with the terrain grid so that fine/coarse seams coincide
  const x0 = Math.floor(T.originX / TS) * TS, z0 = Math.floor(T.originZ / TS) * TS;
  const x1 = T.originX + (T.cols - 1) * T.cellSize, z1 = T.originZ + (T.rows - 1) * T.cellSize;
  for (let tz = z0; tz < z1; tz += TS) {
    for (let tx = x0; tx < x1; tx += TS) {
      const fine = nearTrack(tx + TS / 2, tz + TS / 2, 150);
      const n = fine ? TS / 5 : TS / T.cellSize;
      const step = TS / n;
      const base = gm.count;
      for (let j = 0; j <= n; j++) {
        for (let i = 0; i <= n; i++) {
          const x = tx + i * step, z = tz + j * step;
          const y = ground.heightAt(x, z);
          const d = corridorDistance(x, z);
          if (d < 12) gcol.setRGB(0.42, 0.4, 0.37);
          else {
            const t = Math.min(1, Math.max(0, d < 64 ? (d - 12) / 52 : 1));
            gcol.setRGB(0.42 + (0.3 - 0.42) * t, 0.4 + (0.42 - 0.4) * t, 0.37 + (0.27 - 0.37) * t);
          }
          gm.vertex(x, y, z, 0, 1, 0, gcol);
        }
      }
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const a = base + j * (n + 1) + i;
          gm.tri(a, a + n + 1, a + 1, 0, 1, 0);
          gm.tri(a + 1, a + n + 1, a + n + 2, 0, 1, 0);
        }
      }
    }
  }
  const groundMat = own(new MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, flatShading: true }));
  const groundMesh = new Mesh(own(gm.geometry()), groundMat);
  groundMesh.name = 'ground';
  groundMesh.receiveShadow = shadows;
  group.add(groundMesh);

  // ───── track ribbons ─────
  const rm = new Mesher();
  const tcols = [new Color(0xd23030), new Color(0x2f6fe0), new Color(0x2fb34a)];
  let ti = 0;
  for (const tr of tracks.values()) {
    const c = tcols[ti++ % tcols.length];
    const n = Math.ceil(tr.length / 2);
    let prev = -1;
    for (let i = 0; i <= n; i++) {
      const sp = tr.sample((i / n) * tr.length);
      const tx = sp.tangent[0], tz = sp.tangent[2];
      const h = Math.hypot(tx, tz) || 1;
      const lx = tz / h, lz = -tx / h; // left
      const w = 0.2;
      const y = sp.pos[1] + 0.1;
      const a = rm.vertex(sp.pos[0] + lx * w, y, sp.pos[2] + lz * w, 0, 1, 0, c);
      const b = rm.vertex(sp.pos[0] - lx * w, y, sp.pos[2] - lz * w, 0, 1, 0, c);
      if (prev >= 0) {
        rm.tri(prev, prev + 1, a, 0, 1, 0);
        rm.tri(prev + 1, b, a, 0, 1, 0);
      }
      prev = a;
    }
  }
  const ribbonMat = own(new MeshStandardMaterial({ vertexColors: true, roughness: 0.6, emissive: 0x222222, side: DoubleSide }));
  const ribbons = new Mesh(own(rm.geometry()), ribbonMat);
  ribbons.name = 'track lines';
  group.add(ribbons);

  // ───── road and area lines ─────
  const lp: number[] = [];
  const lc: number[] = [];
  const seg = (a: Vec3 | Vec2, b: Vec3 | Vec2, c: Color, lift: number) => {
    const ax = a[0], az = a.length === 3 ? a[2] : a[1], bx = b[0], bz = b.length === 3 ? b[2] : b[1];
    const len = Math.hypot(bx - ax, bz - az);
    const n = Math.max(1, Math.ceil(len / 8));
    for (let i = 0; i < n; i++) {
      const t0 = i / n, t1 = (i + 1) / n;
      const x0_ = ax + (bx - ax) * t0, z0_ = az + (bz - az) * t0, x1_ = ax + (bx - ax) * t1, z1_ = az + (bz - az) * t1;
      lp.push(x0_, ground.heightAt(x0_, z0_) + lift, z0_, x1_, ground.heightAt(x1_, z1_) + lift, z1_);
      lc.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
  };
  const major = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'motorway_link', 'trunk_link', 'primary_link']);
  const minor = new Set(['footway', 'path', 'cycleway', 'pedestrian', 'steps', 'track', 'bridleway', 'corridor']);
  const cMajor = new Color(0xf08a24), cStreet = new Color(0xe8d24a), cMinor = new Color(0x7fa07a);
  for (const r of world.roads) {
    if (r.tunnel) continue;
    const c = major.has(r.kind) ? cMajor : minor.has(r.kind) ? cMinor : cStreet;
    for (let i = 0; i + 1 < r.points.length; i++) seg(r.points[i], r.points[i + 1], c, 0.2);
  }
  const areaCol: Record<string, Color> = {
    water: new Color(0x2a78d6), park: new Color(0x2f9e44), forest: new Color(0x1f6f33), grass: new Color(0x6cc070), garden: new Color(0x6cc070),
    pitch: new Color(0x6cc070), cemetery: new Color(0x4d7f5b), plaza: new Color(0xb5b5bd), parking: new Color(0x8a8a92), railway: new Color(0x444444), construction: new Color(0xc0482e),
  };
  for (const a of world.areas) {
    const c = areaCol[a.kind] ?? cStreet;
    const poly = a.polygon;
    for (let i = 0; i < poly.length; i++) seg(poly[i], poly[(i + 1) % poly.length], c, 0.25);
  }
  const lg = new BufferGeometry();
  lg.setAttribute('position', new BufferAttribute(new Float32Array(lp), 3));
  lg.setAttribute('color', new BufferAttribute(new Float32Array(lc), 3));
  const lineMat: Material = own(new LineBasicMaterial({ vertexColors: true, fog: true }));
  const lines = new LineSegments(own(lg), lineMat);
  lines.name = 'road and area lines';
  lines.frustumCulled = false;
  group.add(lines);

  // ───── stations ─────
  const sm = new Mesher();
  const platCol = new Color(0x9aa7bd);
  const poleCol = new Color(0xe0208c);
  for (const st of world.stations) {
    for (const pl of st.platforms) {
      const ring = pl.polygon;
      if (ring.length < 3) continue;
      const bottoms = [ring.map((p) => ground.heightAt(p[0], p[1]))];
      const gMin = Math.min(...bottoms[0]);
      prism(sm, ring, undefined, bottoms, gMin + pl.height, platCol, platCol);
      const c = centroid(ring);
      const y = ground.heightAt(c[0], c[1]);
      const r = 0.3;
      const sq: Vec2[] = [[c[0] - r, c[1] - r], [c[0] + r, c[1] - r], [c[0] + r, c[1] + r], [c[0] - r, c[1] + r]];
      prism(sm, sq, undefined, [[y, y, y, y]], y + 9, poleCol, poleCol);
    }
  }
  const stationMesh = new Mesh(own(sm.geometry()), own(new MeshStandardMaterial({ vertexColors: true, roughness: 0.8 })));
  stationMesh.name = 'stations';
  group.add(stationMesh);

  return {
    name: 'massing',
    group,
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
};

export default factory;

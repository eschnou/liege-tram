/**
 * Walking-surface lift above `ground.heightAt`: raised pavements (+DIM.kerb, from the ground part's baked partition
 * `public/data/ground.*`, triangles flagged `raised`) and tram platforms (+DIM.platform with the end ramps, same
 * geometry rule as the stations part). Sparse 0.5 m grid in 64 m tiles, lift stored in centimetres.
 * Tolerant: when the ground bake is missing or of another format, only platforms are lifted.
 */
import type { TrackPath } from '../../../core/track/index.ts';
import type { GroundModel } from '../../../world/ground.ts';
import type { WorldData } from '../../../world/schema.ts';
import { DIM } from '../types.ts';

const CELL = 0.5;
const TILE = 128; // cells per tile edge (64 m)
const TILE_M = CELL * TILE;

export class SurfaceLift {
  private readonly tiles = new Map<number, Uint8Array>();
  kerbTriangles = 0;
  platformCells = 0;
  source = 'none';

  private key(ti: number, tj: number): number {
    return (ti + 32768) * 65536 + (tj + 32768);
  }
  private tile(ti: number, tj: number, create: boolean): Uint8Array | undefined {
    const k = this.key(ti, tj);
    let t = this.tiles.get(k);
    if (!t && create) {
      t = new Uint8Array(TILE * TILE);
      this.tiles.set(k, t);
    }
    return t;
  }
  private offsetFn: ((x: number, z: number) => number) | null = null;
  /** Use the shared surface map (`build.surface.offsetAt`) for pavements instead of the ground bake. */
  useSurfaceMap(fn: (x: number, z: number) => number): void {
    this.offsetFn = fn;
    this.source = 'surface map';
  }
  /** Lift in metres above ground.heightAt at (x, z): pavements and platforms. No allocation. */
  lift(x: number, z: number): number {
    const ci = Math.floor(x / CELL), cj = Math.floor(z / CELL);
    const ti = Math.floor(ci / TILE), tj = Math.floor(cj / TILE);
    const t = this.tiles.get(this.key(ti, tj));
    const g = t ? t[(cj - tj * TILE) * TILE + (ci - ti * TILE)] * 0.01 : 0;
    if (this.offsetFn === null) return g;
    const o = this.offsetFn(x, z);
    return o > g ? o : g;
  }
  private put(ci: number, cj: number, cm: number): void {
    const ti = Math.floor(ci / TILE), tj = Math.floor(cj / TILE);
    const t = this.tile(ti, tj, true)!;
    const k = (cj - tj * TILE) * TILE + (ci - ti * TILE);
    if (cm > t[k]) t[k] = cm;
  }

  /** Rasterise one triangle (world x, z) with the given lift. */
  private triangle(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, cm: number): void {
    const area = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
    if (Math.abs(area) < 1e-6) return;
    const s = area > 0 ? 1 : -1;
    const i0 = Math.floor(Math.min(ax, bx, cx) / CELL), i1 = Math.floor(Math.max(ax, bx, cx) / CELL);
    const j0 = Math.floor(Math.min(az, bz, cz) / CELL), j1 = Math.floor(Math.max(az, bz, cz) / CELL);
    for (let j = j0; j <= j1; j++) {
      const pz = (j + 0.5) * CELL;
      for (let i = i0; i <= i1; i++) {
        const px = (i + 0.5) * CELL;
        const w0 = ((bx - ax) * (pz - az) - (bz - az) * (px - ax)) * s;
        const w1 = ((cx - bx) * (pz - bz) - (cz - bz) * (px - bx)) * s;
        const w2 = ((ax - cx) * (pz - cz) - (az - cz) * (px - cx)) * s;
        if (w0 >= 0 && w1 >= 0 && w2 >= 0) this.put(i, j, cm);
      }
    }
  }

  /** Raised pieces of the ground bake (format: src/render/world/ground/format.ts, v1). */
  async loadKerbs(base = '/data/'): Promise<void> {
    try {
      const fmt = await import('../ground/format.ts');
      const [mr, br] = await Promise.all([fetch(`${base}ground.json`), fetch(`${base}ground.bin`)]);
      if (!mr.ok || !br.ok) return;
      const meta = (await mr.json()) as { version: number; chunks: { x0: number; z0: number; lod: Record<string, { vOff: number; vCount: number; iOff: number; iCount: number }> }[] };
      if (meta.version !== 1) return;
      const bin = await br.arrayBuffer();
      const VB = fmt.VERTEX_BYTES, XS = fmt.XZ_SCALE, RAISED = fmt.FLAG.raised;
      const cm = Math.round(DIM.kerb * 100);
      for (const c of meta.chunks) {
        const s = c.lod.quest ?? c.lod.high;
        if (!s || s.vCount === 0) continue;
        const dv = new DataView(bin, s.vOff, s.vCount * VB);
        const xs = new Float32Array(s.vCount), zs = new Float32Array(s.vCount);
        const raised = new Uint8Array(s.vCount);
        for (let k = 0; k < s.vCount; k++) {
          const o = k * VB;
          xs[k] = c.x0 + dv.getUint16(o, true) * XS;
          zs[k] = c.z0 + dv.getUint16(o + 2, true) * XS;
          raised[k] = dv.getUint8(o + 13) & RAISED;
        }
        const idx = new Uint32Array(bin, s.iOff, s.iCount);
        for (let t = 0; t < s.iCount; t += 3) {
          const a = idx[t], b = idx[t + 1], d = idx[t + 2];
          if (!raised[a] || !raised[b] || !raised[d]) continue;
          this.triangle(xs[a], zs[a], xs[b], zs[b], xs[d], zs[d], cm);
          this.kerbTriangles++;
        }
      }
      this.source = 'ground.bin';
    } catch (e) {
      console.warn('[life] no kerb data, pedestrians stay at carriageway level:', e);
    }
  }

  /** Platforms: top = rail + h between the platform edge and its outer edge, end ramps down to the ground. */
  addPlatforms(world: WorldData, tracks: Map<string, TrackPath>, ground: GroundModel): void {
    const EDGE_IN = 1.4, RAMP = 4.0;
    for (const st of world.stations)
      for (const pl of st.platforms) {
        const tr = tracks.get(pl.trackId);
        if (!tr) continue;
        const h = Math.abs(pl.height - DIM.platform) < 0.1 ? DIM.platform : pl.height;
        const sgn = pl.side === 'right' ? 1 : -1;
        let s0 = Infinity, s1 = -Infinity, dMax = 0;
        for (const q of pl.polygon) {
          const nn = tr.nearest(q[0], q[1]);
          s0 = Math.min(s0, nn.s);
          s1 = Math.max(s1, nn.s);
          dMax = Math.max(dMax, -sgn * nn.lateral);
        }
        const dOut = Math.max(dMax, EDGE_IN + 2.4);
        for (let s = s0; s <= s1; s += 0.25) {
          const sp = tr.sample(s);
          const tl = Math.hypot(sp.tangent[0], sp.tangent[2]) || 1;
          const tx = sp.tangent[0] / tl, tz = sp.tangent[2] / tl;
          const top = sp.pos[1] + h;
          const ramp = Math.min(1, Math.min(s - s0, s1 - s) / RAMP);
          // from inside the tram's door threshold (boarding figures keep the floor level) to the outer edge
          for (let lat = 0.7; lat <= dOut + 1e-3; lat += 0.25) {
            const x = sp.pos[0] - tz * sgn * lat, z = sp.pos[2] + tx * sgn * lat;
            const g = ground.heightAt(x, z);
            const y = g + (top - g) * Math.max(0, ramp);
            const cm = Math.round(Math.max(0, Math.min(2.5, y - g)) * 100);
            if (cm > 0) {
              this.put(Math.floor(x / CELL), Math.floor(z / CELL), cm);
              this.platformCells++;
            }
          }
        }
      }
  }

  get tileCount(): number {
    return this.tiles.size;
  }
}

export { TILE_M };

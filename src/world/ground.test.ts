import { readFileSync, existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ITrackPath, Vec3 } from '../core/contracts.ts';
import { createTrackPath, type TrackPath } from '../core/track/index.ts';
import { BLEND, createGroundSampler } from './ground.ts';
import type { WorldData } from './schema.ts';

const haveData = existsSync('public/data/world.json') && existsSync('public/data/terrain.bin');
const real = haveData
  ? (() => {
      const world = JSON.parse(readFileSync('public/data/world.json', 'utf8')) as WorldData;
      const b = readFileSync('public/data/terrain.bin');
      const terrain = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
      const tracks = new Map<string, TrackPath>(world.tracks.map((t) => [t.id, createTrackPath(t)]));
      return { world, terrain, tracks, ground: createGroundSampler(world, terrain, tracks) };
    })()
  : null;

describe.skipIf(!real)('ground sampler on the real data', () => {
  const { world, terrain, tracks, ground } = real!;
  const T = world.terrain;

  it('equals top-of-rail on both centrelines', () => {
    let worst = 0;
    const p: Vec3 = [0, 0, 0];
    for (const tr of tracks.values()) {
      for (let s = 0; s <= tr.length; s += 7.3) {
        const sp = tr.sample(s);
        p[0] = sp.pos[0]; p[1] = sp.pos[1]; p[2] = sp.pos[2];
        worst = Math.max(worst, Math.abs(ground.heightAt(p[0], p[2]) - p[1]));
      }
    }
    expect(worst).toBeLessThan(0.002); // 2 mm: the 2 m chord sampling of the track path
  });

  it('stays between the two rail heights (+-0.1 m) up to the full-blend distance', () => {
    // NB: the data has places where the two tracks' rail heights disagree by up to 0.6 m (s 1600-1680), so the bound
    // is the envelope of the two tracks' heights, not one track's.
    const tr = tracks.get('main-out')!;
    const ti = tracks.get('main-in')!;
    let worst = 0;
    for (let s = 5; s < tr.length - 5; s += 11) {
      const y0 = tr.sample(s).pos[1];
      for (const lat of [-12, -8, -4, -1.5, 1.5, 3, 4.5, 8, 12]) {
        const q = tr.offsetPoint(s, lat, 0);
        const y1 = ti.sample(ti.nearest(q[0], q[2]).s).pos[1];
        const y = ground.heightAt(q[0], q[2]);
        worst = Math.max(worst, Math.min(y0, y1) - y, y - Math.max(y0, y1));
      }
    }
    expect(worst).toBeLessThan(0.1);
  });

  it('hides the LiDAR trenches near the corridor', () => {
    // wherever raw terrain is >1.5 m below the rail within 30 m, the result must be much closer
    const tr = tracks.get('main-out')!;
    let found = 0;
    let worstRaw = 0;
    let worstGround = 0;
    for (let s = 0; s < tr.length; s += 5) {
      const sp = tr.sample(s);
      for (let lat = -40; lat <= 40; lat += 2) {
        const q = tr.offsetPoint(s, lat, 0);
        const d = ground.corridorDistance(q[0], q[2]);
        if (d > 30) continue;
        const raw = ground.terrainAt(q[0], q[2]);
        const deficit = sp.pos[1] - raw;
        if (deficit > 1.5) {
          found++;
          worstRaw = Math.max(worstRaw, deficit);
          worstGround = Math.max(worstGround, sp.pos[1] - ground.heightAt(q[0], q[2]));
        }
      }
    }
    console.log(`trench cells found: ${found}, raw deficit up to ${worstRaw.toFixed(2)} m, after ground blend ${worstGround.toFixed(2)} m`);
    expect(found).toBeGreaterThan(0);
    expect(worstGround).toBeLessThan(worstRaw * 0.6);
    expect(worstGround).toBeLessThan(1.2);
  });

  it('is continuous: no step larger than the slope bound across the corridor and along it', () => {
    const tr = tracks.get('main-out')!;
    let worst = 0;
    const h = 0.05;
    for (let s = 3; s < tr.length - 3; s += 37) {
      let prev = NaN;
      for (let lat = -90; lat <= 90; lat += h) {
        const q = tr.offsetPoint(s, lat, 0);
        const y = ground.heightAt(q[0], q[2]);
        if (!Number.isNaN(prev)) worst = Math.max(worst, Math.abs(y - prev) / h);
        prev = y;
      }
    }
    // steepest legitimate surface slope: the terrain grid hillsides (< 1:1.5)
    expect(worst).toBeLessThan(1.5);
  });

  it('is continuous around tight curves (medial axes)', () => {
    // min radius ~25 m near s=3158 on main-out: walk a circle of radius ~R on the inside
    const tr = tracks.get('main-out')!;
    const sp = tr.sample(3158);
    const left = tr.offsetPoint(3158, 25, 0); // roughly the centre of curvature when the curve is to the left
    let worst = 0;
    for (const r of [5, 15, 25, 35]) {
      let prev = NaN;
      for (let a = 0; a < Math.PI * 2; a += 0.002) {
        const x = left[0] + r * Math.cos(a);
        const z = left[2] + r * Math.sin(a);
        const y = ground.heightAt(x, z);
        if (!Number.isNaN(prev)) worst = Math.max(worst, Math.abs(y - prev) / (r * 0.002));
        prev = y;
      }
    }
    void sp;
    expect(worst).toBeLessThan(1.0);
  });

  it('is fast: 1.5 M random corridor queries (<~1 us each)', () => {
    const tr = tracks.get('main-in')!;
    let acc = 0;
    // warm-up
    for (let i = 0; i < 20000; i++) acc += ground.heightAt(i, i);
    const N = 1_500_000;
    const t0 = performance.now();
    let seed = 1;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < N; i++) {
      const sp = tr.sample(rnd() * tr.length);
      acc += ground.heightAt(sp.pos[0] + (rnd() - 0.5) * 140, sp.pos[2] + (rnd() - 0.5) * 140);
    }
    const ms = performance.now() - t0;
    expect(Number.isFinite(acc)).toBe(true);
    console.log(`ground.heightAt: ${((ms * 1000) / N).toFixed(2)} us/call (incl. track.sample)`);
    expect(ms).toBeLessThan(4000);
  });

  it('far away it is exactly the raw terrain, and finite / edge-clamped outside the grid', () => {
    expect(ground.heightAt(-1500, -3500)).toBeCloseTo(ground.terrainAt(-1500, -3500), 9);
    const edges: [number, number][] = [
      [T.originX - 5000, T.originZ - 5000], [T.originX + T.cols * T.cellSize + 5000, T.originZ + T.rows * T.cellSize + 5000],
      [T.originX - 1, 0], [0, T.originZ - 1e6], [1e7, 1e7],
    ];
    for (const [x, z] of edges) {
      const y = ground.heightAt(x, z);
      expect(Number.isFinite(y)).toBe(true);
    }
    expect(ground.heightAt(T.originX - 3000, T.originZ + 1000)).toBeCloseTo(ground.heightAt(T.originX, T.originZ + 1000), 9);
    expect(terrain.length).toBe(T.cols * T.rows);
  });

  it('beyond the blend distance it is raw terrain; normals are unit and point up', () => {
    const tr = tracks.get('main-out')!;
    const q = tr.offsetPoint(1500, 90, 0);
    expect(ground.corridorDistance(q[0], q[2])).toBeGreaterThan(BLEND.end - 1);
    const n = ground.normalAt(q[0], q[2]);
    expect(Math.hypot(...n)).toBeCloseTo(1, 6);
    expect(n[1]).toBeGreaterThan(0.5);
  });
});

describe('ground sampler on a synthetic flat corridor', () => {
  const terrainData = { file: '', cols: 50, rows: 50, originX: -500, originZ: -500, cellSize: 20 };
  const terrain = new Float32Array(50 * 50).fill(10);
  // a 3 m deep trench 25 m east of the line z = 0
  for (let j = 0; j < 50; j++) for (let i = 0; i < 50; i++) if (Math.abs(i * 20 - 500 - 25) < 12) terrain[j * 50 + i] = 7;
  const mk = (y: number): ITrackPath => ({
    id: 't', length: 800,
    sample(s, out) {
      const o = out ?? { s: 0, pos: [0, 0, 0] as Vec3, tangent: [0, 0, 0] as Vec3, curvature: 0, grade: 0 };
      o.s = s; o.pos[0] = 0; o.pos[1] = y; o.pos[2] = -400 + s; o.tangent[2] = 1;
      return o;
    },
    speedLimitAt: () => 10, surfaceAt: () => 'paved', hasCatenaryAt: () => true,
  });
  const g = createGroundSampler({ terrain: terrainData } as never, terrain, [mk(10)]);
  it('rail height on the line, terrain far away, monotone-ish blend between', () => {
    expect(g.heightAt(0, 0)).toBeCloseTo(10, 6);
    expect(g.heightAt(300, 0)).toBeCloseTo(g.terrainAt(300, 0), 6);
    expect(g.heightAt(-300, 100)).toBeCloseTo(10, 6);
  });
  it('trench at 25 m is largely filled', () => {
    expect(g.terrainAt(20, 0)).toBeCloseTo(7, 6);
    expect(g.heightAt(20, 0)).toBeGreaterThan(9.3);
  });
  it('is outside the grid safe', () => {
    expect(Number.isFinite(g.heightAt(1e6, -1e6))).toBe(true);
  });
});

/**
 * Tour Paradis / Tour des Finances (2014, 118 m + mast to 136 m), on its OSM footprint (w368951511): a shield-shaped
 * plan with a flat south face and a point at the north. The "sail": every horizontal section is the footprint
 * scaled towards the north point by s(y) = sqrt(1 - (y/H)^5.6), so the north edge rises straight to the apex
 * (where the mast stands) while the south face rolls over into the sloping, curved top — seen from the Guillemins
 * stop (ref1/ref16) the left edge is vertical and the right one curves in; seen end-on it is an ogive.
 * Curtain wall: reflective blue glass with silver mullions and staggered white fins (materials.ts `tower`).
 */
import { Batch, type BuildEnv, type Landmark } from './common.ts';
import type { V3 } from './mesher.ts';

const H = 118;
const MAST = 18;

export function buildParadis(env: BuildEnv): Landmark {
  const { ground, mats, cheap, world } = env;
  const b = world.buildings.find((x) => x.id === 'w368951511');
  const fp: [number, number][] = b
    ? b.footprint.map((p) => [p[0], p[1]] as [number, number])
    : [[243.5, -157.7], [245.5, -166.8], [245.5, -173.8], [244.9, -180.9], [241.4, -190.9], [235.7, -201.4], [225.9, -193.9], [218.6, -185.2], [213.1, -173.2], [211.2, -163.4], [209.9, -154.1], [240.9, -148.6]];
  // the north point (minimum z) is the anchor of the sail
  let tipI = 0;
  fp.forEach((p, i) => { if (p[1] < fp[tipI][1]) tipI = i; });
  const ring = [...fp.slice(tipI), ...fp.slice(0, tipI)];
  const A = ring[0];
  let base = Infinity;
  for (const p of fp) base = Math.min(base, ground.heightAt(p[0], p[1]));
  const y0 = ground.heightAt(A[0], A[1]);

  // resample the outline: corners kept, long edges subdivided, curved parts smoothed by a light Chaikin pass
  const resample = (step: number): { p: [number, number]; corner: boolean }[] => {
    const out: { p: [number, number]; corner: boolean }[] = [];
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i], c = ring[(i + 1) % n];
      const L = Math.hypot(c[0] - a[0], c[1] - a[1]);
      const k = Math.max(1, Math.round(L / step));
      for (let s = 0; s < k; s++) out.push({ p: [a[0] + ((c[0] - a[0]) * s) / k, a[1] + ((c[1] - a[1]) * s) / k], corner: s === 0 });
    }
    return out;
  };

  const s = (y: number) => Math.sqrt(Math.max(0, 1 - Math.pow(Math.min(1, Math.max(0, y) / H), 5.6)));

  const build = (step: number, K: number, far: boolean) => {
    const batch = new Batch();
    const tw = batch.get(mats.tower);
    const pts = resample(step);
    const M = pts.length;
    // which samples are the two south corners (for the silver edge members)
    const per: number[] = [0];
    for (let i = 1; i <= M; i++) {
      const a = pts[i - 1].p, c = pts[i % M].p;
      per.push(per[i - 1] + Math.hypot(c[0] - a[0], c[1] - a[1]));
    }
    let area = 0;
    for (let i = 0; i < M; i++) {
      const a = pts[i].p, c = pts[(i + 1) % M].p;
      area += a[0] * c[1] - c[0] * a[1];
    }
    const ys: number[] = [base - 1.5 - y0];
    for (let k = 0; k <= K; k++) {
      const u = k / K;
      ys.push(H * (1 - Math.pow(1 - u, 1.9)));
    }
    tw.color(0xffffff, 0);
    tw.grid(
      M,
      ys.length - 1,
      (i, j, o) => {
        const p = pts[i % M].p;
        const y = ys[j];
        const k = s(y);
        o[0] = A[0] + (p[0] - A[0]) * k;
        o[1] = y0 + y;
        o[2] = A[1] + (p[1] - A[1]) * k;
      },
      area > 0,
      (i, j) => [per[i], ys[j] - (base - y0)],
    );
    const st = batch.get(mats.steel);
    st.color(0xd5d9de, 0);
    // silver edge members: the north arris, the two south corners, rolling over to the apex
    const edge = (p: [number, number], r: number) => {
      const line: V3[] = [];
      for (const y of ys) {
        const k = s(y);
        line.push([A[0] + (p[0] - A[0]) * k, y0 + y, A[1] + (p[1] - A[1]) * k]);
      }
      st.tube(line, r, far ? 4 : 8);
    };
    edge(A, 0.45);
    // the south-west and south-east corners: the two points of the outline farthest from the tip
    const byDist = ring.map((p, i) => ({ i, d: Math.hypot(p[0] - A[0], p[1] - A[1]) })).sort((x, y) => y.d - x.d);
    edge(ring[byDist[0].i], 0.6);
    edge(ring[byDist[1].i], 0.95);
    // mast on the apex
    const top: V3 = [A[0], y0 + H, A[1]];
    st.tube([top, [top[0], top[1] + MAST * 0.5, top[2]], [top[0], top[1] + MAST, top[2]]], (k) => [0.45, 0.25, 0.06][k], far ? 4 : 8, true);
    if (!far) {
      // podium canopy over the entrance (south face)
      const sw = ring[byDist[0].i], se = ring[byDist[1].i];
      const mx = (sw[0] + se[0]) / 2, mz = (sw[1] + se[1]) / 2;
      const dx = mx - A[0], dz = mz - A[1];
      const L = Math.hypot(dx, dz);
      const yaw = Math.atan2(-(se[0] - sw[0]), -(se[1] - sw[1]));
      st.aabox(mx + (dx / L) * 2.5, y0 + 5.4, mz + (dz / L) * 2.5, Math.hypot(se[0] - sw[0], se[1] - sw[1]) * 0.6, 0.35, 5, yaw);
    }
    return batch.build(far ? 'paradis-far' : 'paradis', { cast: !far && env.shadows, receive: !far && env.shadows });
  };

  const near = build(cheap ? 6 : 2.2, cheap ? 18 : 44, false);
  const far = build(cheap ? 12 : 6, cheap ? 10 : 16, true);
  return { name: 'paradis', center: [A[0] + 5, y0 + 50, A[1] + 25], near, far, farFrom: cheap ? 300 : 700, hideFrom: Infinity };
}

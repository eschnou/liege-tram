/**
 * Place Saint-Lambert: Palais des Princes-Évêques (r557864 with its main courtyard, and the 1849 neo-Gothic west
 * wing w55616460). Simplified but faithful in mass: three storeys of grey limestone with tall windows (cornice
 * ≈ 17.5 m), slate mansard roofs on every wing around the courtyard, the central avant-corps of the south façade
 * with its segmental pediment, coat of arms and the clock turret, and the darker, steeper neo-Gothic wing with
 * pinnacles. The façade faces the square and the tram stop ~100 m away, so detail is at window scale.
 */
import { ShapeUtils, Vector2 } from 'three';
import { Batch, type BuildEnv, type Landmark } from './common.ts';
import { masKind, MAS } from './materials.ts';
import type { Mesher, V3 } from './mesher.ts';

type P2 = [number, number];

function signedArea(p: P2[]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const [x0, z0] = p[i], [x1, z1] = p[(i + 1) % p.length];
    a += x0 * z1 - x1 * z0;
  }
  return a / 2;
}

/** Remove near-duplicate and collinear points. */
function clean(p: P2[]): P2[] {
  const out: P2[] = [];
  for (const q of p) {
    const l = out[out.length - 1];
    if (!l || Math.hypot(q[0] - l[0], q[1] - l[1]) > 0.8) out.push(q);
  }
  if (out.length > 2 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) < 0.8) out.pop();
  const res: P2[] = [];
  for (let i = 0; i < out.length; i++) {
    const a = out[(i + out.length - 1) % out.length], b = out[i], c = out[(i + 1) % out.length];
    const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cr) > 0.05 * Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(c[0] - b[0], c[1] - b[1])) res.push(b);
  }
  return res;
}

/** Miter offset of a closed polygon: positive d moves edges to their left (for ccw in x/z with +z south … sign by area). */
function offset(p: P2[], d: number): P2[] {
  const n = p.length;
  const out: P2[] = [];
  for (let i = 0; i < n; i++) {
    const a = p[(i + n - 1) % n], b = p[i], c = p[(i + 1) % n];
    const e0 = [b[0] - a[0], b[1] - a[1]], e1 = [c[0] - b[0], c[1] - b[1]];
    const l0 = Math.hypot(e0[0], e0[1]), l1 = Math.hypot(e1[0], e1[1]);
    const n0 = [-e0[1] / l0, e0[0] / l0], n1 = [-e1[1] / l1, e1[0] / l1];
    let mx = n0[0] + n1[0], mz = n0[1] + n1[1];
    const ml = Math.hypot(mx, mz) || 1;
    mx /= ml; mz /= ml;
    const cos = mx * n0[0] + mz * n0[1];
    const k = d / Math.max(0.35, cos);
    out.push([b[0] + mx * k, b[1] + mz * k]);
  }
  return out;
}

interface WingOpts { cornice: number; roofRise: number; roofDepth: number; stone: number; stoneKind: number; storeys: [number, number][]; bay: number; gothic: boolean }

/**
 * A building ring: outer polygon (+ optional courtyard), walls to the cornice, a cornice band, mansard-like roof
 * strips rising inwards from every eave and a flat slate top; windows on every wall.
 */
function wing(st: Mesher, win: Mesher, outer0: P2[], holes0: P2[][], g0: number, o: WingOpts): void {
  // orientation: outer ring with negative area (ccw seen from above in this frame, see Mesher.prism), holes positive
  const outer = clean(signedArea(outer0) > 0 ? [...outer0].reverse() : outer0);
  const holes = holes0.map((h) => clean(signedArea(h) < 0 ? [...h].reverse() : h)).filter((h) => h.length >= 3);
  const yE = g0 + o.cornice;
  const rings = [outer, ...holes];
  for (const ring of rings) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i], b = ring[(i + 1) % n];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 0.5) continue;
      const tx = (b[0] - a[0]) / L, tz = (b[1] - a[1]) / L;
      // outward normal (outer ring is negative-area → normal = (tz, −tx)); holes reversed so the same formula points into the courtyard
      const nx = -tz, nz = tx;
      st.color(o.stone, o.stoneKind);
      st.quad([a[0], g0 - 1.5, a[1]], [b[0], g0 - 1.5, b[1]], [b[0], yE, b[1]], [a[0], yE, a[1]], 1, false);
      // plinth and cornice bands
      st.color(0x8e8b84, masKind(MAS.bluestone, true));
      st.box([(a[0] + b[0]) / 2 + nx * 0.15, g0 + 0.2, (a[1] + b[1]) / 2 + nz * 0.15], [tx, 0, tz], [0, 1, 0], [nx, 0, nz], L / 2, 1.4, 0.2, true);
      st.color(0xc9c4b8, masKind(MAS.limestone, true));
      st.box([(a[0] + b[0]) / 2 + nx * 0.35, yE - 0.4, (a[1] + b[1]) / 2 + nz * 0.35], [tx, 0, tz], [0, 1, 0], [nx, 0, nz], L / 2 + 0.3, 0.45, 0.45, true);
      // windows: per storey, bays along the wall
      const nb = Math.floor((L - 1.5) / o.bay);
      if (nb < 1) continue;
      const pad = (L - nb * o.bay) / 2;
      win.color(o.gothic ? 0x9a9c98 : 0xe6e3dc, 0);
      for (let k = 0; k < nb; k++) {
        const c = pad + (k + 0.5) * o.bay;
        const cx = a[0] + tx * c + nx * 0.06, cz = a[1] + tz * c + nz * 0.06;
        for (const [y0, h] of o.storeys) {
          const w = o.gothic ? 1.3 : 1.75;
          const p0: V3 = [cx - tx * w / 2, g0 + y0, cz - tz * w / 2];
          const p1: V3 = [cx + tx * w / 2, g0 + y0, cz + tz * w / 2];
          win.quad(p0, p1, [p1[0], g0 + y0 + h, p1[2]], [p0[0], g0 + y0 + h, p0[2]], 1, false);
          // stone surround
          st.color(0xd2cdc1, masKind(MAS.limestone, true));
          st.box([cx + nx * 0.02, g0 + y0 + h + 0.2, cz + nz * 0.02], [tx, 0, tz], [0, 1, 0], [nx, 0, nz], w / 2 + 0.25, 0.2, 0.08, true);
        }
      }
    }
  }
  // roof: strips from the eaves rising inwards (outer ring inset, courtyard ring outset), flat top between
  const yR = yE + o.roofRise;
  const ins = (ring: P2[], d: number) => offset(ring, d);
  const outerIn = ins(outer, -o.roofDepth); // negative-area ring: left normal points outward → negative moves inward
  const holesOut = holes.map((h) => ins(h, -o.roofDepth));
  st.color(0x50555c, masKind(MAS.slate));
  const strip = (r0: P2[], r1: P2[]) => {
    for (let i = 0; i < r0.length; i++) {
      const j = (i + 1) % r0.length;
      st.quad([r0[i][0], yE, r0[i][1]], [r0[j][0], yE, r0[j][1]], [r1[j][0], yR, r1[j][1]], [r1[i][0], yR, r1[i][1]], 1, false);
    }
  };
  strip(outer, outerIn);
  holes.forEach((h, k) => strip(h, holesOut[k]));
  const contour = outerIn.map(([x, z]) => new Vector2(x, z));
  const hv = holesOut.map((h) => h.map(([x, z]) => new Vector2(x, z)));
  const tris = ShapeUtils.triangulateShape(contour, hv);
  const all = [...outerIn, ...holesOut.flat()];
  const base = st.vertexCount;
  for (const [x, z] of all) st.vert(x, yR, z, 0, 1, 0, x, z);
  for (const t of tris) st.orientTri(base + t[0], base + t[1], base + t[2], 1);
  // dormers on the roof strips of the outer ring
  if (!o.gothic) {
    for (let i = 0; i < outer.length; i++) {
      const a = outer[i], b = outer[(i + 1) % outer.length];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const tx = (b[0] - a[0]) / L, tz = (b[1] - a[1]) / L;
      const nx = -tz, nz = tx;
      const nb = Math.floor((L - 4) / (o.bay * 2));
      for (let k = 0; k < nb; k++) {
        const c = 2 + (k + 0.5) * ((L - 4) / nb);
        const cx = a[0] + tx * c - nx * 1.6, cz = a[1] + tz * c - nz * 1.6;
        st.color(0xd2cdc1, masKind(MAS.limestone));
        st.box([cx, yE + 1.4, cz], [tx, 0, tz], [0, 1, 0], [nx, 0, nz], 0.85, 1.2, 0.9, true);
        win.color(0x8a8f92, 0);
        win.quad([cx - tx * 0.55 + nx * 0.91, yE + 0.6, cz - tz * 0.55 + nz * 0.91], [cx + tx * 0.55 + nx * 0.91, yE + 0.6, cz + tz * 0.55 + nz * 0.91], [cx + tx * 0.55 + nx * 0.91, yE + 2.1, cz + tz * 0.55 + nz * 0.91], [cx - tx * 0.55 + nx * 0.91, yE + 2.1, cz - tz * 0.55 + nz * 0.91], 1, false);
      }
    }
  }
}

export function buildLambert(env: BuildEnv): Landmark | null {
  const { ground, mats, world, cheap } = env;
  const main = world.buildings.find((b) => b.id === 'r557864');
  const west = world.buildings.find((b) => b.id === 'w55616460');
  if (!main) return null;
  const batch = new Batch();
  const st = batch.get(mats.masonry);
  const win = batch.get(mats.windows);
  const g0 = ground.heightAt(384, -2306);

  wing(st, win, main.footprint as P2[], (main.holes ?? []) as P2[][], g0, {
    cornice: 17.5, roofRise: 6.5, roofDepth: 6.5, stone: 0xc6c0b1, stoneKind: masKind(MAS.limestone, true),
    storeys: [[1.5, 3.9], [6.4, 4.3], [12.0, 3.4]], bay: 4.3, gothic: false,
  });
  if (west) {
    wing(st, win, west.footprint as P2[], [], ground.heightAt(300, -2340), {
      cornice: 17, roofRise: 9, roofDepth: 7, stone: 0x8f8c84, stoneKind: masKind(MAS.bluestone, true),
      storeys: [[1.4, 3.8], [6.5, 4.2], [12.0, 3.4]], bay: 3.6, gothic: true,
    });
    // pinnacles along the square-facing gable
    st.color(0x8f8c84, masKind(MAS.bluestone, true));
    for (const [x, z] of [[279, -2302], [293, -2302], [307.5, -2302]] as P2[]) {
      st.lathe(x, z, ([[0.7, 0], [0.7, 21], [0.45, 23], [0, 26.5]] as P2[]).map(([r, h]) => [r, g0 + h] as P2), 6);
    }
  }
  // central avant-corps of the south façade: projecting bay, segmental pediment, coat of arms, clock turret
  {
    const ax = 384.5, az = -2306.4; // middle of the south façade
    const tx = 0.996, tz = -0.0853; // façade direction (east-south-east)
    const nx = tz, nz = -tx; // outward is south (+z): flip
    const ox = -nx, oz = -nz;
    const at = (u: number, out: number): P2 => [ax + tx * u + ox * out, az + tz * u + oz * out];
    const c = at(0, 1.2);
    st.color(0xbdb8ac, masKind(MAS.limestone, true));
    st.box([c[0], g0 + 9.5, c[1]], [tx, 0, tz], [0, 1, 0], [ox, 0, oz], 11, 11, 2.0, true);
    // pilasters
    st.color(0xcfcabd, masKind(MAS.limestone, true));
    for (const u of [-10.5, -6, 6, 10.5]) {
      const p = at(u, 3.3);
      st.box([p[0], g0 + 9.5, p[1]], [tx, 0, tz], [0, 1, 0], [ox, 0, oz], 0.55, 9.5, 0.2, true);
    }
    // gateway arch and the windows of the avant-corps
    win.color(0x3a3b3d, 0);
    const gw = at(0, 3.25);
    win.quad([gw[0] - tx * 2.2, g0, gw[1] - tz * 2.2], [gw[0] + tx * 2.2, g0, gw[1] + tz * 2.2], [gw[0] + tx * 2.2, g0 + 6.2, gw[1] + tz * 2.2], [gw[0] - tx * 2.2, g0 + 6.2, gw[1] - tz * 2.2], 1, false);
    win.color(0xe6e3dc, 0);
    for (const u of [-8.2, -3.6, 3.6, 8.2]) for (const [y0, h] of [[1.5, 3.9], [6.4, 4.3], [12.0, 3.4]] as P2[]) {
      const q = at(u, 3.25);
      win.quad([q[0] - tx * 0.85, g0 + y0, q[1] - tz * 0.85], [q[0] + tx * 0.85, g0 + y0, q[1] + tz * 0.85], [q[0] + tx * 0.85, g0 + y0 + h, q[1] + tz * 0.85], [q[0] - tx * 0.85, g0 + y0 + h, q[1] - tz * 0.85], 1, false);
    }
    for (const [y0, h] of [[7.4, 5.5], [13.2, 3.2]] as P2[]) {
      const q = at(0, 3.25);
      win.quad([q[0] - tx * 1.0, g0 + y0, q[1] - tz * 1.0], [q[0] + tx * 1.0, g0 + y0, q[1] + tz * 1.0], [q[0] + tx * 1.0, g0 + y0 + h, q[1] + tz * 1.0], [q[0] - tx * 1.0, g0 + y0 + h, q[1] - tz * 1.0], 1, false);
    }
    // balcony over the gateway
    st.color(0x5a5c5e, masKind(MAS.bluestone));
    const bc = at(0, 3.9);
    st.box([bc[0], g0 + 7.0, bc[1]], [tx, 0, tz], [0, 1, 0], [ox, 0, oz], 3.4, 0.5, 0.7, true);
    // segmental pediment: a flattened half-disc slab
    const pd = at(0, 2.6);
    const seg = 14;
    const r = 11.5;
    const cy = g0 + 20.5 - r * 0.62;
    const ring: V3[] = [];
    for (let k = 0; k <= seg; k++) {
      const a = Math.PI * 0.2 + (Math.PI * 0.6 * k) / seg;
      ring.push([pd[0] + tx * Math.cos(a) * r, cy + Math.sin(a) * r, pd[1] + tz * Math.cos(a) * r]);
    }
    const yb = g0 + 20.5 - r * 0.62 + Math.sin(Math.PI * 0.2) * r;
    for (let k = 0; k < seg; k++) {
      const p = ring[k], q = ring[k + 1];
      st.quad([p[0], yb, p[2]], [q[0], yb, q[2]], q, p, 1, true);
      // depth
      st.quad(p, q, [q[0] - ox * 1.2, q[1], q[2] - oz * 1.2], [p[0] - ox * 1.2, p[1], p[2] - oz * 1.2], 1, true);
    }
    // coat of arms (gilded blazon) in the pediment and the clock turret behind
    const ca = at(0, 2.75);
    st.color(0xb59a5a, masKind(MAS.granite, true));
    st.box([ca[0], yb + 2.2, ca[1]], [tx, 0, tz], [0, 1, 0], [ox, 0, oz], 1.6, 1.9, 0.25, true);
    const tw = at(0, -3);
    st.color(0xd2cdc1, masKind(MAS.limestone, true));
    st.box([tw[0], g0 + 26.5, tw[1]], [tx, 0, tz], [0, 1, 0], [ox, 0, oz], 1.9, 3.0, 1.9, true);
    // clock faces
    win.color(0xf2efe6, 1);
    const cf = at(0, -1.08);
    win.quad([cf[0] - tx * 0.9, g0 + 26.2, cf[1] - tz * 0.9], [cf[0] + tx * 0.9, g0 + 26.2, cf[1] + tz * 0.9], [cf[0] + tx * 0.9, g0 + 28, cf[1] + tz * 0.9], [cf[0] - tx * 0.9, g0 + 28, cf[1] - tz * 0.9], 1, false);
    st.color(0x50555c, masKind(MAS.slate));
    st.lathe(tw[0], tw[1], ([[2.0, 29.5], [1.6, 30.5], [1.1, 31.2], [0.9, 32.6], [0.25, 34], [0.05, 36.5]] as P2[]).map(([rr, h]) => [rr, g0 + h] as P2), 8, 1, 1, Math.PI / 8, Math.PI / 8 + Math.PI * 2);
  }
  const near = batch.build('palais', { cast: env.shadows, receive: env.shadows, noCast: new Set([mats.windows]) });
  return { name: 'palais', center: [384, g0 + 15, -2340], near, far: null, farFrom: Infinity, hideFrom: cheap ? 500 : 1000 };
}

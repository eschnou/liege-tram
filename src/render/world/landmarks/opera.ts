/**
 * Opéra Royal de Wallonie (Dukers 1820, Rémont 1861, renovated 2009–12), on its OSM footprint (w55801871).
 * Front (north-east, onto Place de la République Française): a 22.5 m avant-corps with a ground-floor arcade of
 * seven arches carrying a balustraded terrace, eight marble columns over two floors, entablature with the
 * "THÉÂTRE ROYAL · OPÉRA ROYAL DE WALLONIE" band, attic and a sculpted pediment; side wings set back. Sides: arched
 * ground-floor openings, two rows of tall windows, cornice ≈ 17 m. Behind the pediment the 2012 stage box clad in a
 * bronze-brown metal mesh rises to ≈ 33 m. In front, the statue of Grétry on its pedestal.
 * Local frame: u from the back (0) to the front (64), v across (±16.7).
 */
import { Batch, type BuildEnv, type Landmark } from './common.ts';
import { masKind, MAS } from './materials.ts';
import { Mesher, type V3 } from './mesher.ts';

export function buildOpera(env: BuildEnv): Landmark | null {
  const { ground, mats, world, cheap } = env;
  const b = world.buildings.find((x) => x.id === 'w55801871');
  if (!b) return null;
  // frame from the footprint: back short side mid-point and the front direction
  const D = [0.808, -0.589];
  const L = Math.hypot(D[0], D[1]);
  const dx = D[0] / L, dz = D[1] / L;
  const px = -dz, pz = dx; // v axis
  const ox = 79.9, oz = -2006.15;
  const W = (u: number, v: number, y: number): V3 => [ox + dx * u + px * v, y, oz + dz * u + pz * v];
  let g0 = Infinity;
  for (const p of b.footprint) g0 = Math.min(g0, ground.heightAt(p[0], p[1]));
  const yb = g0; // ground floor level (the square slopes slightly: plinth hides the rest)
  const yaw = Math.atan2(-dx, -dz); // local −Z → front

  const batch = new Batch();
  const st = batch.get(mats.masonry);
  const win = batch.get(mats.windows);
  const loc = new Mesher(); // stone, built in a local frame (x = v, z = −u + 64: front at z = 0 facing −Z)
  const lw = new Mesher(); // windows, same local frame
  const toLocal = (u: number) => 64 - u; // local z of a given u (front face at u = 64 → z = 0)
  const WHITE = 0xf2efe8, CREAM = 0xe2dccf, MARBLE = 0x9c827a;

  // ───── masses
  loc.color(WHITE, masKind(MAS.render, true));
  // main body (sides and back), u 0..59, v ±16.7, cornice 17 m
  const box = (u0: number, u1: number, v0: number, v1: number, y0: number, y1: number) => {
    loc.aabox((v0 + v1) / 2, y0, toLocal((u0 + u1) / 2), v1 - v0, y1 - y0, u1 - u0);
  };
  box(0, 59, -16.7, 16.7, -1.5, 17);
  loc.color(CREAM, masKind(MAS.limestone, true));
  box(-0.2, 59.2, -16.9, 16.9, -1.5, 1.2); // rusticated plinth
  box(-0.3, 59.3, -17.0, 17.0, 16.6, 17.6); // cornice
  loc.color(WHITE, masKind(MAS.render, true));
  box(0.5, 58.5, -16.2, 16.2, 17.6, 18.6); // attic
  // slate roof (low hip) behind the attic
  loc.color(0x4d5157, masKind(MAS.slate));
  loc.prism([[-16, toLocal(1)], [16, toLocal(1)], [16, toLocal(58)], [-16, toLocal(58)]].map(([x, z]) => [x, z] as [number, number]), 18.6, 19.4);
  // avant-corps u 59..64, v ±11.25
  loc.color(WHITE, masKind(MAS.render, true));
  box(57, 61.5, -11.25, 11.25, -1.5, 6.6); // arcade block (arches painted as openings)
  box(57, 64, -11.25, 11.25, 6.6, 7.3); // terrace slab
  // balustrade on the terrace
  loc.color(CREAM, masKind(MAS.limestone, true));
  box(63.3, 63.9, -11.2, 11.2, 7.3, 8.3);
  // upper recessed wall and the colonnade
  loc.color(WHITE, masKind(MAS.render, true));
  box(57, 60.3, -11.25, 11.25, 7.3, 16.2);
  const ncol = 8;
  for (let k = 0; k < ncol; k++) {
    const v = -10.2 + (20.4 * k) / (ncol - 1);
    loc.color(CREAM, masKind(MAS.limestone, true));
    loc.lathe(v, toLocal(62.4), [[0, 7.3], [0.62, 7.3], [0.62, 7.75], [0.5, 7.85]], cheap ? 8 : 12);
    loc.color(MARBLE, masKind(MAS.granite, true));
    loc.lathe(v, toLocal(62.4), [[0.5, 7.85], [0.46, 12], [0.42, 15.3]], cheap ? 8 : 14);
    loc.color(CREAM, masKind(MAS.limestone, true));
    loc.lathe(v, toLocal(62.4), [[0.42, 15.3], [0.55, 15.5], [0.62, 15.9], [0.66, 16.2], [0, 16.2]], cheap ? 8 : 12);
  }
  // entablature (with the inscription band), attic over the avant-corps, pediment
  loc.color(WHITE, masKind(MAS.render, true));
  box(57, 63.6, -11.6, 11.6, 16.2, 18.0);
  loc.color(CREAM, masKind(MAS.limestone, true));
  box(57, 63.9, -11.9, 11.9, 18.0, 18.5);
  {
    // pediment: triangular prism, tympanum recessed, raking cornices
    const apex = 23.6, base = 18.5, hw = 11.9;
    const z0 = toLocal(63.9), z1 = toLocal(57);
    loc.color(WHITE, masKind(MAS.render, true));
    const tri = (z: number, sgn: number) => {
      const a = loc.vert(-hw, base, z, 0, 0, sgn, 0, base);
      loc.vert(hw, base, z, 0, 0, sgn, 2 * hw, base);
      loc.vert(0, apex, z, 0, 0, sgn, hw, apex);
      if (sgn < 0) loc.tri(a, a + 2, a + 1);
      else loc.tri(a, a + 1, a + 2);
    };
    tri(z0 + 0.6, -1); // recessed tympanum
    tri(z1, 1);
    loc.color(0x4d5157, masKind(MAS.slate));
    loc.quad([-hw - 0.3, base, z0], [-hw - 0.3, base, z1], [0, apex + 0.3, z1], [0, apex + 0.3, z0]);
    loc.quad([0, apex + 0.3, z0], [0, apex + 0.3, z1], [hw + 0.3, base, z1], [hw + 0.3, base, z0]);
    loc.color(CREAM, masKind(MAS.limestone, true));
    const slope = Math.atan2(apex - base, hw);
    for (const s of [-1, 1]) {
      const cx = (s * hw) / 2, cy = (base + apex) / 2;
      loc.box([cx, cy, z0 + 0.25], [Math.cos(slope), -s * Math.sin(slope), 0], [s * Math.sin(slope), Math.cos(slope), 0], [0, 0, 1], Math.hypot(hw, apex - base) / 2 + 0.3, 0.32, 0.4);
    }
    // sculpture group in the tympanum (Berchmans): a few figures as soft masses
    loc.color(0xd6d1c6, masKind(MAS.limestone, true));
    for (let k = -3; k <= 3; k++) {
      const h = (apex - base - 0.6) * (1 - Math.abs(k) / 4.2);
      loc.ellipsoid([k * 2.4, base + 0.25 + h * 0.36, z0 + 0.4], 0.95, h * 0.36, 0.25, 8, 5);
    }
  }
  // ───── stage box (2012): bronze-brown metal mesh, ≈ 33 m
  loc.color(0x8c6450, masKind(MAS.mesh, true));
  box(12, 52, -15.6, 15.6, 18.6, 33);
  // ───── openings (windows material, slightly proud of the wall)
  const arch = (m: Mesher, cx: number, z: number, w: number, y0: number, h: number, facing: 'front' | 'left' | 'right', seg = 8) => {
    // rectangle + semicircular head, in a vertical plane; facing tells the normal
    const r = w / 2;
    const pts: [number, number][] = [[-r, 0], [r, 0], [r, h - r]];
    for (let k = 1; k < seg; k++) {
      const a = (Math.PI * k) / seg;
      pts.push([r * Math.cos(a), h - r + r * Math.sin(a)]);
    }
    pts.push([-r, h - r]);
    const c0 = m.vertexCount;
    for (const [a, yy] of pts) {
      if (facing === 'front') m.vert(cx + a, y0 + yy, z, 0, 0, -1, a + r, yy);
      else if (facing === 'left') m.vert(cx, y0 + yy, z + a, -1, 0, 0, a + r, yy);
      else m.vert(cx, y0 + yy, z - a, 1, 0, 0, a + r, yy);
    }
    for (let k = 1; k < pts.length - 1; k++) {
      if (facing === 'front') m.tri(c0, c0 + k + 1, c0 + k);
      else m.tri(c0, c0 + k, c0 + k + 1);
    }
  };
  const rect = (m: Mesher, cx: number, z: number, w: number, y0: number, h: number, facing: 'front' | 'left' | 'right') => arch(m, cx, z, w, y0, h + w / 2, facing, 1);
  lw.color(0x8a8f92, 1);
  // front arcade (7 arches) and the upper windows between the columns
  const zF = toLocal(61.5) - 0.03;
  for (let k = 0; k < 7; k++) arch(lw, -9.6 + k * 3.2, zF, 2.3, 0.3, 5.6, 'front');
  const zU = toLocal(60.3) - 0.03;
  for (let k = 0; k < 7; k++) {
    rect(lw, -8.75 + k * 2.92, zU, 1.5, 8.6, 3.2, 'front');
    rect(lw, -8.75 + k * 2.92, zU, 1.2, 13.0, 1.6, 'front');
  }
  // the set-back front wings
  const zW = toLocal(59) - 0.03;
  for (const s of [-1, 1]) {
    arch(lw, s * 14, zW, 2.2, 1.3, 4.6, 'front');
    rect(lw, s * 14, zW, 1.5, 8.2, 3.0, 'front');
    rect(lw, s * 14, zW, 1.4, 12.6, 2.2, 'front');
  }
  // sides: arched ground floor and two rows of windows every 3.6 m
  lw.color(0x8a8f92, 0);
  for (const s of [-1, 1]) {
    const x = s * 16.73;
    for (let u = 3; u < 56; u += 3.6) {
      const z = toLocal(u);
      const f = s < 0 ? 'left' : 'right';
      arch(lw, x, z, 2.1, 1.3, 4.6, f);
      rect(lw, x, z, 1.3, 8.0, 3.0, f);
      rect(lw, x, z, 0.75, 14.6, 0.75, f);
    }
  }
  // ───── statue of Grétry on its pedestal, in front of the façade
  const gre = new Mesher();
  gre.color(0x9f9a8f, masKind(MAS.limestone, true));
  gre.aabox(0, -0.5, 0, 3.2, 1.0, 3.2);
  gre.aabox(0, 0.5, 0, 2.2, 0.6, 2.2);
  gre.aabox(0, 1.1, 0, 1.5, 2.6, 1.5);
  gre.aabox(0, 3.7, 0, 1.9, 0.35, 1.9);
  st.appendXf(loc, ox + dx * 64, yb, oz + dz * 64, yaw);
  win.appendXf(lw, ox + dx * 64, yb, oz + dz * 64, yaw);
  const gx = ox + dx * 80 + px * 3, gz = oz + dz * 80 + pz * 3;
  const gy = ground.heightAt(gx, gz);
  st.appendXf(gre, gx, gy, gz, yaw + Math.PI);
  const br = batch.get(mats.bronze);
  const fig = new Mesher();
  fig.color(0x3b3f36, 0.5);
  for (const s of [-1, 1]) fig.limb([[0.14 * s, 0, 0], [0.13 * s, 0.85, 0], [0.15 * s, 1.35, 0]], 0.1, 0.13);
  fig.ellipsoid([0, 1.75, 0], 0.32, 0.55, 0.22, 10, 6);
  fig.ellipsoid([0, 1.35, 0.05], 0.36, 0.5, 0.3, 10, 5); // coat tails
  fig.ellipsoid([0, 2.48, 0], 0.13, 0.17, 0.14, 10, 6);
  fig.limb([[0.3, 2.15, 0], [0.45, 1.85, -0.25], [0.4, 1.95, -0.5]], 0.08, 0.06);
  fig.limb([[-0.3, 2.15, 0], [-0.38, 1.7, 0.05], [-0.33, 1.35, 0.0]], 0.08, 0.06);
  br.appendXf(fig, gx, gy + 3.9, gz, yaw + Math.PI, 1.15);

  const near = batch.build('opera', { cast: env.shadows, receive: env.shadows, noCast: new Set([mats.windows]) });
  const c = W(32, 0, yb + 15);
  return { name: 'opera', center: c, near, far: null, farFrom: Infinity, hideFrom: cheap ? 450 : 900 };
}

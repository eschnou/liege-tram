/**
 * Passenger saloon: wood-look floor, yellow door thresholds, ceiling with LED light coves and vent grilles,
 * seats in the Liège moquettes (red / navy / grey with curved lines) on light-grey shells, stainless
 * stanchions and handrails, door surrounds with push buttons and warning lamps, passenger information
 * screens, side destination display. The cheap variant gets a light proxy (floor, seat blocks, lit ceiling).
 */
import { BoxGeometry, CatmullRomCurve3, CylinderGeometry, Matrix4, PlaneGeometry, TubeGeometry, Vector3 } from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { TramSpec } from '../../core/contracts.ts';
import type { ModuleLayout, Profile, Row } from './body.ts';
import { type Buckets, mat, type Rect } from './geom.ts';
import { LAMP } from './lamps.ts';
import { ATLAS, DISP } from './textures.ts';

export interface InteriorOpts {
  variant: 'full' | 'cheap';
  cheap: boolean;
  spec: TramSpec;
}

const LIN = 0.065;
const SHELL = 0xb7babe;
const WHITE = 0xffffff;

function hash(i: number): number {
  const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

export function buildInterior(p: Profile, lay: ModuleLayout, B: Buckets, o: InteriorOpts): void {
  const lv = p.lv;
  const r: Row = { s: 0, x: 0, y: 0, nx: 0, ny: 0, b: 0 };
  const xin = (y: number) => p.atY(y, r).x - LIN;
  const cab = lay.kind === 'cab';
  const zA = cab ? lay.bulkhead + 0.06 : lay.z0 + 0.1;
  const zB = lay.z1 - 0.1;
  const I = B.get('interior');
  const full = o.variant === 'full';
  const seg = 1;
  const rbox = (w: number, h: number, d: number, r: number) => (o.cheap ? new BoxGeometry(w, h, d) : new RoundedBoxGeometry(w, h, d, seg, r));

  // ── floor ──
  {
    const hw = xin(lv.FL + 0.05) - 0.005;
    const tile = 1.2;
    for (let z = zA; z < zB - 1e-3; z += tile) {
      const z2 = Math.min(zB, z + tile);
      for (let x = -hw; x < hw - 1e-3; x += tile) {
        const x2 = Math.min(hw, x + tile);
        const fu = (x2 - x) / tile, fv = (z2 - z) / tile;
        const rect: Rect = [ATLAS.floor[0], ATLAS.floor[1], ATLAS.floor[0] + (ATLAS.floor[2] - ATLAS.floor[0]) * fu, ATLAS.floor[1] + (ATLAS.floor[3] - ATLAS.floor[1]) * fv];
        I.add(new PlaneGeometry(x2 - x, z2 - z), mat((x + x2) / 2, lv.FL + 0.003, (z + z2) / 2, -Math.PI / 2), { rect, color: full ? 0xffffff : 0x9a948c });
      }
    }
    // door thresholds
    for (const d of lay.doors)
      for (const s of [-1, 1]) {
        I.add(new PlaneGeometry(0.16, lay.doorW), mat(s * (hw - 0.08), lv.FL + 0.006, d, -Math.PI / 2), { rect: ATLAS.yellow });
      }
  }

  // ── ceiling with light coves ──
  {
    const xc = xin(lv.ceil);
    const y0 = lv.ceil;
    const pts: [number, number, string, Rect, number][] = [
      // [x, y, bucket, rect, color] — segment from this point to the next uses this bucket
      [xc, y0, 'interior', ATLAS.white, 0xf1f1ef],
      [xc - 0.1, y0 + 0.05, 'lamp', ATLAS.white, 0xffffff],
      [xc - 0.2, y0 + 0.055, 'interior', ATLAS.white, 0xf1f1ef],
      [xc - 0.24, y0 + 0.08, 'interior', ATLAS.vent, 0xffffff],
      [xc - 0.38, y0 + 0.09, 'interior', ATLAS.white, 0xf1f1ef],
      [xc - 0.4, y0 + 0.13, 'interior', ATLAS.ceiling, 0xffffff],
      [0, y0 + 0.15, '', ATLAS.white, 0],
    ];
    const tile = 1.6;
    for (const side of [-1, 1])
      for (let k = 0; k < pts.length - 1; k++) {
        const [xa, ya, key, rect, col] = pts[k];
        const [xb, yb] = pts[k + 1];
        if (!key) continue;
        if (!full && key === 'interior' && rect !== ATLAS.white) continue;
        const bk = B.get(key);
        const w = Math.hypot(xb - xa, yb - ya);
        const ang = Math.atan2(yb - ya, xb - xa);
        for (let z = zA; z < zB - 1e-3; z += key === 'lamp' ? zB - zA : tile) {
          const z2 = key === 'lamp' ? zB : Math.min(zB, z + tile);
          const g = new PlaneGeometry(w, z2 - z);
          const xA = new Vector3(side * (xb - xa), yb - ya, 0).normalize();
          const yA = new Vector3(0, 0, side > 0 ? -1 : 1);
          const zA2 = new Vector3().crossVectors(xA, yA);
          const mm = new Matrix4().makeBasis(xA, yA, zA2).setPosition(side * (xa + xb) / 2, (ya + yb) / 2, (z + z2) / 2);
          void ang;
          bk.add(g, mm, { rect, color: col, extra: key === 'lamp' ? [0, 0, LAMP.saloon, 0] : [0, 0, 0, 0] });
        }
      }
  }

  if (!full) {
    // cheap proxy: seat blocks along both walls
    for (const side of [-1, 1]) {
      const segs: [number, number][] = [];
      let cur = zA + 0.2;
      const doors = [...lay.doors].sort((a, b) => a - b);
      for (const d of doors) {
        if (d - 0.95 > cur) segs.push([cur, d - 0.95]);
        cur = d + 0.95;
      }
      if (zB - 0.2 > cur) segs.push([cur, zB - 0.2]);
      for (const [a, b] of segs) {
        const xw = xin(lv.FL + 0.5);
        I.add(new BoxGeometry(0.85, 0.45, b - a), mat(side * (xw - 0.45), lv.FL + 0.225, (a + b) / 2), { color: 0x8a2a2c });
        I.add(new BoxGeometry(0.85, 0.5, 0.08), mat(side * (xw - 0.45), lv.FL + 0.7, (a + b) / 2), { color: 0x3a3c48 });
      }
    }
    sideDisplay(p, lay, B);
    return;
  }

  // ── seats ──
  const S = B.get('stainless');
  const tubeSeg = o.cheap ? 5 : 8;
  const fabrics = [ATLAS.seatRed, ATLAS.seatNavy, ATLAS.seatGrey];
  const seat = (x: number, z: number, facing: number, baseY: number, fab: Rect, grab: boolean, id: number) => {
    // facing: −1 = faces −z (forward), +1 = faces +z
    const ry = facing < 0 ? 0 : Math.PI;
    const T = mat(x, baseY, z, 0, ry);
    const add = (g: import('three').BufferGeometry, m: import('three').Matrix4, opt: Parameters<typeof I.add>[2]) => I.add(g, T.clone().multiply(m), opt);
    // shell: pan + back
    add(rbox(0.45, 0.06, 0.44, 0.02), mat(0, 0.42, 0), { color: SHELL });
    add(rbox(0.45, 0.68, 0.05, 0.02), mat(0, 0.78, 0.235, -0.16), { color: SHELL });
    // cushions (moquette)
    add(rbox(0.4, 0.05, 0.4, 0.018), mat(0, 0.47, -0.01), { rect: fab });
    add(rbox(0.4, 0.52, 0.04, 0.016), mat(0, 0.79, 0.2, -0.16), { rect: fab });
    // pedestal
    add(new BoxGeometry(0.06, 0.4, 0.3), mat(0, 0.2, 0.04), { color: 0x45484c });
    if (grab) {
      const top = new Vector3(0, 1.13, 0.29);
      S.add(new TubeGeometry(new CatmullRomCurve3([new Vector3(-0.15, 1.08, 0.27), new Vector3(-0.1, top.y, top.z), new Vector3(0.1, top.y, top.z), new Vector3(0.15, 1.08, 0.27)]), 8, 0.014, tubeSeg, false), T.clone());
    }
    void id;
  };
  let seatId = lay.index * 100;
  const xw = xin(lv.FL + 0.6);
  const row = (z: number, facing: number, which: readonly boolean[], podium: boolean) => {
    const baseY = lv.FL + (podium ? 0.26 : 0);
    // which = [L outer, L inner, R inner, R outer]
    const xs = [-(xw - 0.27), -(xw - 0.72), xw - 0.72, xw - 0.27];
    for (let k = 0; k < 4; k++) {
      if (!which[k]) continue;
      const h = hash(seatId++);
      const fab = fabrics[h < 0.42 ? 0 : h < 0.75 ? 1 : 2];
      seat(xs[k], z, facing, baseY, fab, k === 1 || k === 2, seatId);
    }
    if (podium) {
      for (const s of [-1, 1]) if (which[s < 0 ? 0 : 3] || which[s < 0 ? 1 : 2]) I.add(new BoxGeometry(0.95, 0.26, 0.78), mat(s * (xw - 0.48), lv.FL + 0.13, z + facing * 0.05), { color: 0xc9cbcd });
    }
  };
  const ALL = [true, true, true, true];
  const bog = (z: number) => lay.bogies.some((b) => Math.abs((lay.flipped ? -b.z : b.z) - z) < 1.3);
  if (lay.kind === 'long') {
    // facing bay between the doors, single rows toward the ends
    row(-0.42, -1, ALL, false);
    row(0.42, 1, ALL, false);
    row(lay.z0 + 0.72, 1, ALL, false);
    row(lay.z1 - 0.72, -1, [true, true, false, false], false);
  } else if (lay.kind === 'cab') {
    const d = lay.doors[0];
    const a = d + lay.doorW / 2 + 0.55;
    row(a + 0.2, -1, ALL, bog(a + 0.2));
    row(a + 1.05, 1, ALL, bog(a + 1.05));
  } else {
    row(0, -1, [true, false, false, true], true);
  }

  // ── stanchions & handrails ──
  const yC = lv.ceil + 0.06;
  const pole = (x: number, z: number, y0 = lv.FL) => S.add(new CylinderGeometry(0.018, 0.018, yC - y0, tubeSeg), mat(x, (y0 + yC) / 2, z));
  for (const side of [-1, 1]) {
    // longitudinal ceiling handrails above the aisle edges
    const xr = side * 0.48;
    S.add(new CylinderGeometry(0.016, 0.016, zB - zA - 0.3, tubeSeg), mat(xr, yC - 0.1, (zA + zB) / 2, Math.PI / 2));
    for (let z = zA + 0.4; z < zB - 0.2; z += 1.6) S.add(new CylinderGeometry(0.012, 0.012, 0.12, 6), mat(xr, yC - 0.04, z));
  }
  for (const d of lay.doors) {
    // door-zone poles + curved poles to the ceiling
    for (const side of [-1, 1]) {
      pole(side * 0.42, d - 0.75);
      pole(side * 0.42, d + 0.75);
    }
    pole(0, d);
  }
  if (lay.kind === 'long') {
    for (const side of [-1, 1]) {
      const c = new CatmullRomCurve3([new Vector3(side * 0.5, lv.FL + 1.12, -0.1), new Vector3(side * 0.47, lv.FL + 1.7, -0.05), new Vector3(side * 0.46, yC - 0.1, 0)]);
      S.add(new TubeGeometry(c, 10, 0.018, tubeSeg, false), null);
    }
  }

  // ── door surrounds (inside): posts with push buttons, warning lamps above ──
  for (const d of lay.doors)
    for (const side of [-1, 1]) {
      const xp = side * (xin(lv.FL + 1.0) - 0.04);
      for (const e of [-1, 1]) {
        const zp = d + e * (lay.doorW / 2 + 0.06);
        I.add(new BoxGeometry(0.1, lv.doorTop - lv.FL, 0.1), mat(xp, (lv.doorTop + lv.FL) / 2, zp), { color: 0x9da0a4 });
        if (e > 0)
          B.get('lamp').add(new CylinderGeometry(0.028, 0.03, 0.02, 16), mat(xp - side * 0.05, lv.FL + 1.05, zp, 0, 0, Math.PI / 2), { color: 0x1a3a20, extra: [0, 0, LAMP.doorBtn(side > 0 ? 1 : 0), 0] });
      }
      // lintel with warning lamp strip
      const xl = side * (xin(lv.doorTop + 0.1) - 0.03);
      I.add(new BoxGeometry(0.08, 0.14, lay.doorW + 0.2), mat(xl, lv.doorTop + 0.07, d), { color: 0x9da0a4 });
      B.get('lamp').add(new BoxGeometry(0.01, 0.025, lay.doorW * 0.7), mat(xl - side * 0.042, lv.doorTop + 0.07, d), { color: 0x401010, extra: [0, 0, LAMP.doorWarn(side > 0 ? 1 : 0), 0] });
    }

  // ── passenger information screens (stretched LCD hanging at each door zone, back-to-back) ──
  const D = B.get('display');
  for (const d of lay.doors) {
    const y = lv.ceil - 0.14;
    I.add(new BoxGeometry(0.95, 0.31, 0.07), mat(0, y, d), { color: 0xdedfe0 });
    I.add(new BoxGeometry(0.04, 0.12, 0.03), mat(0, lv.ceil + 0.06, d), { color: 0xdedfe0 });
    for (const f of [-1, 1]) D.add(new PlaneGeometry(0.86, 0.26), mat(0, y, d + f * 0.0365, 0, f < 0 ? Math.PI : 0), { rect: DISP.pis });
  }
  // camera dome + info sticker near the doors
  for (const d of lay.doors) {
    I.add(new CylinderGeometry(0.06, 0.07, 0.05, 16), mat(0.3, lv.ceil + 0.1, d + 0.9), { color: 0xe8e8e8 });
  }
  sideDisplay(p, lay, B);
}

/** Side destination display, behind the first window after the front door of each cab module. */
function sideDisplay(p: Profile, lay: ModuleLayout, B: Buckets): void {
  if (lay.kind !== 'cab') return;
  const lv = p.lv;
  const r: Row = { s: 0, x: 0, y: 0, nx: 0, ny: 0, b: 0 };
  const y = lv.winTop - 0.12;
  const pr = p.atY(y, r);
  const z = lay.doors[0] + lay.doorW / 2 + 0.75;
  const D = B.get('display');
  const I = B.get('interior');
  for (const side of [-1, 1]) {
    const x = side * (pr.x - 0.05);
    D.add(new PlaneGeometry(0.95, 0.13), mat(x, y, z, 0, side * Math.PI / 2), { rect: DISP.side });
    I.add(new BoxGeometry(0.03, 0.16, 1.0), mat(x - side * 0.02, y, z), { color: 0x202124 });
  }
}

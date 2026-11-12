/**
 * Station furniture, modelled after the Liège T1 stops: slim flat-roofed shelter with glass panels and a solid
 * name panel, yellow-headed "TRAM" totem, backlit information stele, ticket machine, validator, round lighting
 * columns with a lit diffuser, perforated bins, CCTV mast, loudspeaker, bicycle hoops.
 */
import { type Frame, type Mesher, type Rect, type V3, box, cyl, quadL, style, tube } from './mesher.ts';
import { DISP_H, GLASS_H, type AtlasRects } from './textures.ts';

export interface Buckets {
  solid: Mesher;
  glass: Mesher;
  atlas: Mesher;
  display: Mesher;
  quest: boolean;
  rects: AtlasRects;
  /** Index of the real-time display slot (row of the display canvas) of the platform being built, and slot count. */
  dispSlot: number;
  dispSlots: number;
}

export const ST = {
  steelDark: style(0x4e5258, 0.5, 0.25),
  steelMid: style(0x8b8f95, 0.5, 0.25),
  steelLight: style(0xa9adb2, 0.45, 0.25),
  roofTop: style(0x3b3e42, 0.6, 0.3),
  black: style(0x1b1c1e, 0.7, 0.1),
  rubber: style(0x26272a, 0.85, 0),
  seat: style(0x3a3c40, 0.55, 0.2),
  lampBody: style(0x93969b, 0.5, 0.25),
  lampHead: style(0xfff1d6, 0.35, 0, 40),
  led: style(0xfff4e0, 0.5, 0, 7),
  ceilingLit: style(0xd9dbdd, 0.7, 0, 2.0),
  blueLit: style(0x4aa8ff, 0.4, 0, 2.5),
  yellow: style(0xf2c200, 0.5, 0),
  white: style(0xffffff, 0.6, 0),
  dispBody: style(0x1a1b1d, 0.5, 0.4),
};

const GLASS_STYLE = style(0xffffff, 0.05, 0);

function glassQuad(M: Mesher, F: Frame, p0: V3, p1: V3, p2: V3, p3: V3, n: V3, aOfU: (p: V3) => number): void {
  // uv: u = metres along the panel (a or b), v = c / GLASS_H
  const uv = (p: V3): [number, number] => [aOfU(p), p[2] / GLASS_H];
  const a = uv(p0), b = uv(p1), c = uv(p2), d = uv(p3);
  quadL(M, F, GLASS_STYLE, p0, p1, p2, p3, n, [a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]]);
}

export interface ShelterOpts {
  L: number;
  D: number;
  /** Which end carries the solid name panel. */
  panelEnd: '-a' | '+a';
  named: boolean;
}

/** Shelter on a frame whose origin is the middle of the front edge (b = 0 front, b = D rear), c = 0 platform. */
export function shelter(B: Buckets, F: Frame, o: ShelterOpts): void {
  const { L, D } = o;
  const S = B.solid;
  const hl = L / 2;
  const roofB = 2.38;
  const flip = o.panelEnd === '+a' ? -1 : 1; // mirrors a so the panel is always built at -a
  const fa = (a: number) => a * flip;
  const ab = (a0: number, a1: number): [number, number] => (flip > 0 ? [a0, a1] : [fa(a1), fa(a0)]);
  const bx = (a0: number, a1: number, b0: number, b1: number, c0: number, c1: number, st = ST.steelDark) => {
    const [x0, x1] = ab(a0, a1);
    box(S, F, st, x0, x1, b0, b1, c0, c1);
  };
  // roof: light fascia with dark cap
  bx(-hl - 0.2, hl + 0.2, -0.5, D + 0.15, roofB, roofB + 0.2, ST.steelLight);
  bx(-hl - 0.2, hl + 0.2, -0.5, D + 0.15, roofB + 0.2, roofB + 0.23, ST.roofTop);
  // lit ceiling and front LED strip
  {
    const [x0, x1] = ab(-hl, hl);
    box(S, F, ST.ceilingLit, x0, x1, 0.05, D - 0.05, roofB - 0.012, roofB, undefined, ['+a', '-a', '+b', '-b', '+c']);
    box(S, F, ST.led, x0, x1, -0.42, -0.36, roofB - 0.02, roofB, undefined, ['+c']);
  }
  // rear posts and front posts
  const nPosts = Math.max(2, Math.round(L / 1.9));
  for (let i = 0; i <= nPosts; i++) {
    const a = -hl + (L * i) / nPosts;
    bx(a - 0.035, a + 0.035, D - 0.07, D + 0.01, 0, roofB);
  }
  bx(hl - 0.1, hl, 0.0, 0.1, 0, roofB, ST.steelDark);
  // rear glass wall between posts
  for (let i = 0; i < nPosts; i++) {
    const a0 = -hl + (L * i) / nPosts + 0.035, a1 = -hl + (L * (i + 1)) / nPosts - 0.035;
    const [x0, x1] = ab(a0, a1);
    glassQuad(B.glass, F, [x0, D - 0.03, 0.1], [x1, D - 0.03, 0.1], [x1, D - 0.03, roofB], [x0, D - 0.03, roofB], [0, 1, 0], (p) => p[0]);
  }
  // bottom rail and mid rail
  bx(-hl, hl, D - 0.08, D, 0.0, 0.1);
  // side glass at the open end (+a)
  {
    const a = hl - 0.02;
    const [x] = ab(a, a);
    glassQuad(B.glass, F, [x, 0.1, 0.1], [x, D - 0.03, 0.1], [x, D - 0.03, roofB], [x, 0.1, roofB], [1 * flip, 0, 0], (p) => p[1]);
    bx(hl - 0.04, hl, 0.1, D, roofB - 0.06, roofB);
  }
  // solid end panel carrying the stop name (at -a)
  {
    const r = B.rects.name;
    const [x0, x1] = ab(-hl - 0.16, -hl);
    box(B.atlas, F, ST.white, x0, x1, 0.1, 1.2, 0, roofB, { '+a': r, '-a': r });
    // metal frame lip
    box(S, F, ST.steelMid, x0, x1, 0.06, 0.1, 0, roofB);
    box(S, F, ST.steelMid, x0, x1, 1.2, 1.24, 0, roofB);
  }
  // bench with perch rail
  {
    bx(-hl + 1.2, hl - 0.8, D - 0.6, D - 0.14, 0.44, 0.48, ST.seat);
    bx(-hl + 1.2, hl - 0.8, D - 0.2, D - 0.16, 0.48, 0.78, ST.steelDark);
    for (const a of [-hl + 1.5, 0, hl - 1.1]) bx(a - 0.025, a + 0.025, D - 0.5, D - 0.2, 0, 0.44, ST.steelDark);
    // leaning rail
    bx(-hl + 0.5, hl - 0.5, D - 0.3, D - 0.2, 0.9, 0.94, ST.steelMid);
  }
  // hanging real-time display, double sided, near the open end
  {
    const a = hl - 1.6;
    const dw = 0.66, dh = 0.23, c1 = roofB - 0.14, c0 = c1 - dh;
    const [x0, x1] = ab(a - 0.04, a + 0.04);
    box(S, F, ST.dispBody, x0, x1, 0.62 - dw / 2 - 0.02, 0.62 + dw / 2 + 0.02, c0 - 0.02, c1 + 0.02);
    for (const rod of [0.62 - dw / 2 + 0.05, 0.62 + dw / 2 - 0.05]) bx(a - 0.008, a + 0.008, rod - 0.008, rod + 0.008, c1 + 0.02, roofB, ST.steelMid);
    // the two faces (a = +x1 side faces +a (flip-aware), the other faces -a)
    const v0 = 1 - ((B.dispSlot + 1) * DISP_H) / (B.dispSlots * DISP_H);
    const v1 = 1 - (B.dispSlot * DISP_H) / (B.dispSlots * DISP_H);
    const uv: [number, number, number, number, number, number, number, number] = [0, v0, 1, v0, 1, v1, 0, v1];
    const D1 = B.display;
    // face towards +a
    quadL(D1, F, ST.white, [x1 + 0.002, 0.62 + dw / 2, c0], [x1 + 0.002, 0.62 - dw / 2, c0], [x1 + 0.002, 0.62 - dw / 2, c1], [x1 + 0.002, 0.62 + dw / 2, c1], [1, 0, 0], uv);
    quadL(D1, F, ST.white, [x0 - 0.002, 0.62 - dw / 2, c0], [x0 - 0.002, 0.62 + dw / 2, c0], [x0 - 0.002, 0.62 + dw / 2, c1], [x0 - 0.002, 0.62 - dw / 2, c1], [-1, 0, 0], uv);
  }
}

/** Totem with the yellow "TRAM" header; origin at the platform surface, faces along ±a. */
export function totem(B: Buckets, F: Frame): void {
  box(B.solid, F, ST.steelMid, -0.05, 0.05, -0.24, 0.24, 0, 2.32);
  box(B.solid, F, ST.steelDark, -0.055, 0.055, -0.25, 0.25, 2.3, 2.34);
  const r = B.rects.totem;
  for (const sgn of [1, -1]) {
    quadL(B.atlas, F, ST.white, sgn > 0 ? [0.0525, 0.22, 0.82] : [-0.0525, -0.22, 0.82], sgn > 0 ? [0.0525, -0.22, 0.82] : [-0.0525, 0.22, 0.82],
      sgn > 0 ? [0.0525, -0.22, 2.28] : [-0.0525, 0.22, 2.28], sgn > 0 ? [0.0525, 0.22, 2.28] : [-0.0525, -0.22, 2.28], [sgn, 0, 0], [r.u0, r.v0, r.u1, r.v0, r.u1, r.v1, r.u0, r.v1]);
  }
  // foot plate
  box(B.solid, F, ST.steelDark, -0.08, 0.08, -0.27, 0.27, 0, 0.04);
}

/** Lit information stele (T1 diagram on +a, neighbourhood map on -a). */
export function stele(B: Buckets, F: Frame): void {
  const S = B.solid;
  for (const b of [-0.3, 0.3]) box(S, F, ST.steelDark, -0.04, 0.04, b - 0.025, b + 0.025, 0, 1.95);
  box(S, F, ST.steelMid, -0.05, 0.05, -0.33, 0.33, 0.5, 1.88);
  box(S, F, ST.steelLight, -0.06, 0.06, -0.34, 0.34, 1.88, 1.93);
  const mk = (sgn: 1 | -1, r: Rect) => {
    const x = 0.0515 * sgn;
    quadL(B.atlas, F, ST.white, [x, sgn > 0 ? 0.25 : -0.25, 0.58], [x, sgn > 0 ? -0.25 : 0.25, 0.58], [x, sgn > 0 ? -0.25 : 0.25, 1.83], [x, sgn > 0 ? 0.25 : -0.25, 1.83], [sgn, 0, 0], [r.u0, r.v0, r.u1, r.v0, r.u1, r.v1, r.u0, r.v1]);
  };
  mk(1, B.rects.diag);
  mk(-1, B.rects.map);
}

/** Ticket machine facing -b (towards the track). Origin at the platform surface, centred on a and b. */
export function ticketMachine(B: Buckets, F: Frame): void {
  box(B.solid, F, ST.steelDark, -0.3, 0.3, -0.2, 0.2, 0, 0.1);
  box(B.solid, F, ST.steelMid, -0.28, 0.28, -0.17, 0.17, 0.1, 1.52);
  box(B.solid, F, ST.yellow, -0.285, 0.285, -0.175, 0.175, 1.46, 1.54);
  const r = B.rects.ticket;
  quadL(B.atlas, F, ST.white, [0.26, -0.1725, 0.15], [-0.26, -0.1725, 0.15], [-0.26, -0.1725, 1.5], [0.26, -0.1725, 1.5], [0, -1, 0], [r.u0, r.v0, r.u1, r.v0, r.u1, r.v1, r.u0, r.v1]);
}

/** Validator post. */
export function validator(B: Buckets, F: Frame): void {
  box(B.solid, F, ST.steelMid, -0.05, 0.05, -0.05, 0.05, 0, 1.0);
  box(B.solid, F, ST.steelDark, -0.09, 0.09, -0.07, 0.07, 1.0, 1.2);
  box(B.solid, F, ST.blueLit, -0.06, 0.06, -0.075, -0.07, 1.07, 1.15, undefined, ['+a', '-a', '+b', '+c', '-c']);
}

/** Round lighting column with a lit diffuser near the top. */
export function lampColumn(B: Buckets, F: Frame, H: number): void {
  const segs = B.quest ? 8 : 14;
  cyl(B.solid, F, ST.lampBody, [0, 0, 0], [0, 0, 0.18], 0.16, 0.16, segs, 2);
  cyl(B.solid, F, ST.lampBody, [0, 0, 0.18], [0, 0, H - 0.8], 0.115, 0.1, segs, 0);
  cyl(B.solid, F, ST.lampHead, [0, 0, H - 0.8], [0, 0, H - 0.08], 0.135, 0.135, segs, 0);
  cyl(B.solid, F, ST.lampBody, [0, 0, H - 0.8], [0, 0, H - 0.78], 0.145, 0.145, segs, 1);
  cyl(B.solid, F, ST.lampBody, [0, 0, H - 0.08], [0, 0, H], 0.145, 0.125, segs, 2);
}

/** Perforated litter bin (diameter 0.46, height 0.95). */
export function bin(B: Buckets, F: Frame): void {
  const segs = B.quest ? 10 : 18;
  cyl(B.atlas, F, ST.white, [0, 0, 0.04], [0, 0, 0.9], 0.23, 0.23, segs, 0, B.rects.bin);
  cyl(B.solid, F, ST.steelDark, [0, 0, 0.9], [0, 0, 0.95], 0.235, 0.235, segs, 3);
  cyl(B.solid, F, ST.steelDark, [0, 0, 0], [0, 0, 0.04], 0.24, 0.24, segs, 3);
}

/** CCTV mast with a camera head. */
export function cctvMast(B: Buckets, F: Frame, facing: 1 | -1): void {
  const segs = B.quest ? 6 : 10;
  cyl(B.solid, F, ST.lampBody, [0, 0, 0], [0, 0, 4.2], 0.055, 0.045, segs, 2);
  box(B.solid, F, ST.black, facing * 0.02, facing * 0.3, -0.045, 0.045, 3.95, 4.08);
  cyl(B.solid, F, ST.black, [facing * 0.3, 0, 4.015], [facing * 0.36, 0, 4.015], 0.045, 0.05, 8, 3);
}

/** Round perforated loudspeaker on a pole at height c, pointing along `dir` (a axis). */
export function loudspeaker(B: Buckets, F: Frame, c: number, dir: 1 | -1): void {
  cyl(B.solid, F, ST.steelDark, [dir * 0.1, 0, c], [dir * 0.2, 0, c], 0.1, 0.1, 12, 3);
  cyl(B.solid, F, ST.black, [dir * 0.2, 0, c], [dir * 0.205, 0, c], 0.075, 0.075, 12, 2);
}

/** Bicycle hoop (inverted U, plane spanning b and c). */
export function hoop(B: Buckets, F: Frame): void {
  const pts: V3[] = [[0, -0.3, 0]];
  pts.push([0, -0.3, 0.45]);
  for (let i = 1; i <= 6; i++) {
    const th = Math.PI - (i / 6) * Math.PI;
    pts.push([0, 0.3 * Math.cos(th), 0.45 + 0.3 * Math.sin(th)]);
  }
  pts.push([0, 0.3, 0]);
  tube(B.solid, F, ST.steelMid, pts, 0.02, 6);
}

/**
 * Furniture models: each function emits one item into a `Builder` (opaque or glass channel) in model space,
 * front = -Z. Dimensions are real-world metres. See geom.ts for the vertex layout.
 */
import type { Builder, Rect, V3 } from './geom.ts';
import { K } from './geom.ts';
import type { Placed } from './placement.ts';

export interface ModelCtx {
  rect(name: string): Rect;
  /** Quest tier: fewer triangles (no parked bicycles, simpler hoops). */
  low: boolean;
}

const GREY = 0x8d9094; // RAL 9007 grey aluminium, as on the tram project's lighting columns
const GREY_D = 0x4a4d51;
const ANTHRA = 0x2c2f33;
const GALV = 0xa3a7aa;
const BLACK = 0x16181a;
const PALE = 0xe9e6dc;
const WOOD = 0x7a5230;

const ledSeg = 16;

/** Quad facing -Z (the front), texture upright for a viewer in front. */
const frontQ = (b: Builder, x0: number, x1: number, y0: number, y1: number, z: number, hex: number, rect?: Rect): void =>
  b.quad([x1, y0, z], [x0, y0, z], [x0, y1, z], [x1, y1, z], hex, rect);
/** Quad facing +Z. */
const backQ = (b: Builder, x0: number, x1: number, y0: number, y1: number, z: number, hex: number, rect?: Rect): void =>
  b.quad([x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z], hex, rect);

/** The slim cylindrical column of the Liège tram project: grey shaft, luminous opal tube near the top, domed cap. */
export function tramColumn(b: Builder, phase: number): void {
  b.setData(K.plain);
  b.vcyl(0, 0, 0, 0.05, 0.14, 0.14, 12, GREY_D, false, true);
  b.vcyl(0, 0, 0.05, 4.75, 0.092, 0.066, 14, GREY);
  b.vcyl(0, 0, 4.75, 4.82, 0.082, 0.082, 12, GREY_D);
  b.setData(K.led, phase);
  b.vcyl(0, 0, 4.82, 5.6, 0.112, 0.112, ledSeg, PALE);
  b.setData(K.plain);
  b.cyl([0, 5.6, 0], [0, 5.77, 0], 0.126, 0.03, 14, GREY, false, true);
}

/** Road lantern on a 8.5 m mast with a bent arm over the carriageway (arm points to -Z). */
export function roadMast(b: Builder, phase: number, sodium: boolean): void {
  b.setData(K.plain);
  b.vcyl(0, 0, 0, 0.05, 0.16, 0.16, 12, GREY_D, false, true);
  b.vcyl(0, 0, 0.05, 8.2, 0.105, 0.062, 14, 0x6c7075);
  // bent arm
  b.cyl([0, 8.0, 0], [0, 8.55, -0.55], 0.045, 0.04, 8, 0x6c7075);
  b.cyl([0, 8.55, -0.55], [0, 8.62, -1.45], 0.04, 0.04, 8, 0x6c7075);
  // lantern: housing and the lit underside
  b.box(0, 8.62, -1.62, 0.34, 0.11, 0.86, 0x585c61);
  b.box(0, 8.68, -1.4, 0.26, 0.08, 0.5, 0x585c61);
  b.setData(sodium ? K.sodium : K.led, phase);
  b.quad([-0.14, 8.558, -2.0], [0.14, 8.558, -2.0], [0.14, 8.558, -1.25], [-0.14, 8.558, -1.25], sodium ? 0xe8c58e : PALE);
  b.setData(K.plain);
}

/** Post-top lantern for parks and pedestrian streets, 4 m. */
export function postTop(b: Builder, phase: number): void {
  b.setData(K.plain);
  b.vcyl(0, 0, 0, 0.05, 0.12, 0.12, 12, ANTHRA, false, true);
  b.vcyl(0, 0, 0.05, 3.75, 0.075, 0.048, 12, ANTHRA);
  b.vcyl(0, 0, 3.75, 3.82, 0.1, 0.16, 12, ANTHRA);
  b.setData(K.led, phase);
  b.vcyl(0, 0, 3.82, 4.18, 0.165, 0.165, ledSeg, PALE);
  b.setData(K.plain);
  b.cyl([0, 4.18, 0], [0, 4.34, 0], 0.2, 0.05, 14, ANTHRA, false, true);
}

// ───────────────────────── traffic signals ─────────────────────────

function lens(b: Builder, group: number, kind: number, c: V3, r: number, colour: number): void {
  b.setData(K.lens, group, kind);
  b.disc(c, [0, 0, -1], r, 10, colour);
  b.setData(K.plain);
}

/**
 * Belgian signal post: grey 3.6 m pole, black head of three lenses with visors on a black/yellow hazard-striped
 * backing board; pedestrian head (red/green man) and push-button box where `ped`.
 */
export function signal(b: Builder, m: ModelCtx, group: number, veh: boolean, ped: boolean): void {
  b.setData(K.plain);
  const poleH = veh ? 3.6 : 3.0;
  b.vcyl(0, 0, 0, 0.05, 0.1, 0.1, 10, GREY_D, false, true);
  b.vcyl(0, 0, 0.05, poleH, 0.058, 0.05, 12, GREY);
  b.vcyl(0, 0, poleH, poleH + 0.02, 0.06, 0.06, 12, GREY_D, false, true);
  if (veh) {
    const cy = 3.0;
    // backing board with hazard-striped border
    frontQ(b, -0.23, 0.23, cy - 0.58, cy + 0.58, -0.145, 0xffffff, m.rect('plate'));
    b.box(0, cy, -0.115, 0.46, 1.16, 0.03, BLACK);
    b.box(0, cy, -0.04, 0.3, 0.96, 0.17, BLACK);
    const z = -0.18;
    lens(b, group, 0, [0, cy + 0.3, z - 0.005], 0.09, 0xff2a18);
    lens(b, group, 1, [0, cy, z - 0.005], 0.09, 0xffa000);
    lens(b, group, 2, [0, cy - 0.3, z - 0.005], 0.09, 0x2cff7a);
    b.setData(K.plain);
    for (const dy of [0.3, 0, -0.3]) {
      b.box(0, cy + dy + 0.105, z - 0.05, 0.22, 0.012, 0.11, BLACK);
      b.box(-0.115, cy + dy + 0.03, z - 0.045, 0.012, 0.15, 0.1, BLACK);
      b.box(0.115, cy + dy + 0.03, z - 0.045, 0.012, 0.15, 0.1, BLACK);
    }
    // post-top tram-priority bar? no: ordinary head only.
  }
  if (ped) {
    const py = veh ? 2.1 : 2.45;
    const side = veh ? 0 : 0;
    b.box(side, py, -0.07, 0.21, 0.44, 0.11, BLACK);
    b.setData(K.lens, group, 3);
    frontQ(b, side - 0.085, side + 0.085, py + 0.02, py + 0.2, -0.13, 0xffffff, m.rect('pedr'));
    b.setData(K.lens, group, 4);
    frontQ(b, side - 0.085, side + 0.085, py - 0.2, py - 0.02, -0.13, 0xffffff, m.rect('pedg'));
    b.setData(K.plain);
    // push-button box with the tactile arrow plate
    b.box(0, 1.15, -0.085, 0.11, 0.2, 0.07, GREY_D);
    b.box(0, 1.2, -0.125, 0.055, 0.055, 0.012, 0xf0c400);
    b.box(0, 1.1, -0.125, 0.07, 0.03, 0.012, BLACK);
  }
}

// ───────────────────────── road signs ─────────────────────────

/** A post with up to two plates stacked; `face` names atlas rects; plate size 0.6 (triangles/circles), post 2.6 m. */
export function roadSign(b: Builder, m: ModelCtx, faces: string[]): void {
  b.setData(K.plain);
  const n = faces.length;
  const h = n > 1 ? 3.0 : 2.5;
  b.vcyl(0, 0, 0, h, 0.03, 0.03, 8, GALV, false, true);
  for (let i = 0; i < n; i++) {
    const cy = h - 0.4 - i * 0.68;
    const sz = faces[i] === 'tram' || faces[i] === 'giveway' ? 0.7 : 0.6;
    frontQ(b, -sz / 2, sz / 2, cy - sz / 2, cy + sz / 2, -0.04, 0xffffff, m.rect(faces[i]));
    backQ(b, -sz / 2, sz / 2, cy - sz / 2, cy + sz / 2, -0.036, GALV, m.rect(faces[i]));
    b.box(0, cy, -0.02, 0.05, sz * 0.8, 0.02, GALV);
  }
}

// ───────────────────────── small furniture ─────────────────────────

export function bench(b: Builder, p: Placed): void {
  const t = p.src?.tags ?? {};
  const solid = t.material === 'stone' || t.material === 'concrete';
  const back = t.backrest !== 'no';
  const col = t.colour === 'green' ? 0x365f3d : t.colour === 'gray' || t.colour === 'grey' ? 0x8a8d90 : t.colour === 'brown' ? 0x6b4526 : WOOD * 1;
  const L = 1.8;
  b.setData(K.plain);
  if (solid) {
    b.box(0, 0.22, 0, L, 0.44, 0.5, t.material === 'stone' ? 0xa7a398 : 0xa4a4a0);
    return;
  }
  for (let i = 0; i < 4; i++) b.box(0, 0.45, -0.17 + i * 0.115, L - 0.1, 0.035, 0.095, col);
  for (const x of [-0.78, 0.78]) {
    b.box(x, 0.22, 0, 0.05, 0.44, 0.5, ANTHRA);
    if (back) b.box(x, 0.66, 0.2, 0.05, 0.46, 0.04, ANTHRA, 0);
  }
  if (back) for (let i = 0; i < 3; i++) b.box(0, 0.58 + i * 0.14, 0.215, L - 0.1, 0.1, 0.03, col);
  b.box(0, 0.3, 0.22, L - 0.2, 0.04, 0.04, ANTHRA);
}

/** Perforated cylindrical litter bin of the tram project, or a plain municipal one. */
export function wasteBasket(b: Builder, m: ModelCtx, tramStyle: boolean, r: number): void {
  b.setData(K.plain);
  const tint = tramStyle ? 0xffffff : r < 0.5 ? 0x7a8a78 : 0x59616a;
  b.rect = m.rect('bin');
  b.vcyl(0, 0, 0.1, 0.9, 0.205, 0.205, 20, tint);
  b.rect = b.white;
  b.lathe(0, 0, [[0.16, 0], [0.2, 0.03], [0.205, 0.1]], 20, GREY_D, 0);
  b.lathe(0, 0, [[0.205, 0.9], [0.225, 0.92], [0.225, 0.95], [0.19, 0.96], [0.15, 0.94]], 20, tramStyle ? GREY : 0x3a3f44, 0);
  b.disc([0, 0.935, 0], [0, 1, 0], 0.15, 12, 0x0d0e0f);
}

export function bollard(b: Builder, p: Placed): void {
  const t = p.src?.tags ?? {};
  b.setData(K.plain);
  const h = Math.min(1.1, Math.max(0.4, Number(t.height) || 0.85));
  if (t.material === 'stone' || t.material === 'concrete') {
    b.vcyl(0, 0, 0, h * 0.7, 0.16, 0.16, 12, 0xa9a69d, false, true);
    b.lathe(0, 0, [[0.16, h * 0.7], [0.12, h * 0.7 + 0.05], [0, h * 0.7 + 0.07]], 12, 0xa9a69d);
    return;
  }
  const col = t.material === 'wood' ? 0x6b4a2b : t.colour === '#9d9b9b' ? 0x9d9b9b : 0x24272a;
  b.vcyl(0, 0, 0, h - 0.06, 0.055, 0.055, 12, col, false, false);
  b.lathe(0, 0, [[0.055, h - 0.06], [0.045, h - 0.02], [0, h]], 12, col);
  if (t.material !== 'wood') b.vcyl(0, 0, h - 0.24, h - 0.16, 0.0575, 0.0575, 12, 0xe8e8e8);
}

/** Inverted-U racks in a short row with a few parked bicycles. */
export function bicycleParking(b: Builder, m: ModelCtx, p: Placed): void {
  b.setData(K.plain);
  const n = (m.low ? 2 : 3) + Math.floor(p.r * 3);
  const gap = 0.9;
  const w = 0.42; // half width of a hoop
  const x0 = -((n - 1) * gap) / 2;
  const tube = 0.02;
  const ring = (x: number) => {
    b.cyl([x, 0, -w], [x, 0.66, -w], tube, tube, 7, GALV);
    b.cyl([x, 0, w], [x, 0.66, w], tube, tube, 7, GALV);
    if (m.low) {
      b.cyl([x, 0.66, -w], [x, 0.8, 0], tube, tube, 5, GALV);
      b.cyl([x, 0.8, 0], [x, 0.66, w], tube, tube, 5, GALV);
      return;
    }
    b.cyl([x, 0.66, -w], [x, 0.8, -w + 0.14], tube, tube, 7, GALV);
    b.cyl([x, 0.66, w], [x, 0.8, w - 0.14], tube, tube, 7, GALV);
    b.cyl([x, 0.8, -w + 0.14], [x, 0.8, w - 0.14], tube, tube, 7, GALV);
  };
  for (let i = 0; i < n; i++) ring(x0 + i * gap);
  // parked bikes between hoops (axis along the hoop plane, i.e. along Z)
  const cols = [0x2a3a5a, 0x7a1f1f, 0x1c1c1c, 0x4a5a3a, 0xc8c8c8, 0x8a5a2a];
  for (let i = 0; i < n - 1 && !m.low; i++) {
    const rr = hash(p.r * 97.13 + i * 3.7);
    if (rr > 0.5) continue;
    bike(b, x0 + (i + 0.5) * gap + (rr - 0.25) * 0.1, cols[Math.floor(rr * 12) % cols.length]);
  }
}

function hash(v: number): number {
  const s = Math.sin(v * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function bike(b: Builder, x: number, col: number): void {
  const R = 0.34;
  b.ring([x, R, -0.55], [0, 0, 1], [0, 1, 0], R, 0.018, 14, 4, 0x1a1a1a);
  b.ring([x, R, 0.55], [0, 0, 1], [0, 1, 0], R, 0.018, 14, 4, 0x1a1a1a);
  const f = (a: V3, c: V3, r = 0.017) => b.cyl(a, c, r, r, 6, col);
  f([x, R, -0.55], [x, 0.62, -0.22]);
  f([x, 0.62, -0.22], [x, 0.9, -0.55], 0.014);
  f([x, R, 0.55], [x, 0.62, 0.15]);
  f([x, 0.62, 0.15], [x, 0.62, -0.22]);
  f([x, 0.62, 0.15], [x, 0.9, 0.12], 0.014);
  f([x, R, -0.55], [x, 0.9, -0.55], 0.014);
  b.box(x, 0.93, 0.12, 0.08, 0.03, 0.2, 0x151515);
  b.box(x, 0.97, -0.55, 0.5, 0.025, 0.025, 0x1a1a1a);
}

/** bpost letter box: red steel pillar with a rounded top. */
export function postBox(b: Builder): void {
  b.setData(K.plain);
  b.box(0, 0.06, 0, 0.56, 0.12, 0.46, 0x2a2c2e);
  b.box(0, 0.62, 0, 0.5, 1.0, 0.4, 0xc8161c);
  b.cyl([0, 1.12, -0.2], [0, 1.12, 0.2], 0.25, 0.25, 14, 0xc8161c, true, true);
  b.box(0, 0.92, -0.205, 0.3, 0.045, 0.012, 0x101010);
  b.box(0, 0.75, -0.205, 0.34, 0.1, 0.01, 0xf2efe6);
  b.box(0, 0.42, -0.205, 0.22, 0.16, 0.01, 0xf2efe6);
}

export function hydrant(b: Builder): void {
  b.setData(K.plain);
  b.lathe(0, 0, [[0.13, 0], [0.1, 0.05], [0.085, 0.12], [0.085, 0.62], [0.11, 0.66], [0.11, 0.7], [0.08, 0.74], [0.0, 0.78]], 12, 0xb3191f, 0);
  b.cyl([-0.13, 0.45, 0], [0.13, 0.45, 0], 0.04, 0.04, 8, 0xb3191f, true, true);
  b.cyl([0, 0.4, -0.08], [0, 0.4, -0.16], 0.05, 0.05, 8, 0xb3191f, false, true);
  b.vcyl(0, 0, 0.3, 0.34, 0.09, 0.09, 12, 0x222222);
}

/** Flagpole shaft only (the flag is a separate wind-animated mesh). */
export function flagpole(b: Builder, h: number): void {
  b.setData(K.plain);
  b.vcyl(0, 0, 0, 0.06, 0.12, 0.12, 12, GREY_D, false, true);
  b.vcyl(0, 0, 0.06, h, 0.075, 0.035, 12, 0xd8dadb);
  b.sphere([0, h + 0.05, 0], 0.06, 0.06, 0.06, 10, 0xc9a43a);
  b.cyl([0.05, h - 0.5, 0], [0.05, h - 4.8, 0], 0.006, 0.006, 4, 0x444444);
}

/** Newsagent kiosk. */
export function kiosk(b: Builder, m: ModelCtx, r: number): void {
  const col = r < 0.5 ? 0x24402f : 0x3a2a1f;
  b.setData(K.plain);
  b.box(0, 0.1, 0, 2.3, 0.2, 1.9, 0x3a3d40);
  b.box(0, 1.3, 0.05, 2.1, 2.2, 1.7, col);
  // front counter opening, lit at night
  b.setData(K.window);
  frontQ(b, -0.85, 0.85, 1.15, 2.0, -0.81, 0xe8d4a8);
  b.setData(K.plain);
  b.box(0, 1.1, -0.9, 2.0, 0.06, 0.26, 0x5a5d60);
  b.box(0, 2.46, -0.02, 2.5, 0.1, 2.1, 0x2a2d30);
  b.box(0, 2.3, -0.92, 2.1, 0.22, 0.04, 0xe0b422);
  for (let i = 0; i < 4; i++) {
    b.setData(K.panel);
    frontQ(b, -0.95 + i * 0.5, -0.5 + i * 0.5, 0.35, 0.95, -0.81, 0xffffff, m.rect(`poster${(i + Math.floor(r * 8)) % 8}`));
  }
  b.setData(K.plain);
}

/** Back-lit advertising stand ("mupi"), 1.2 x 1.75 m double-sided. */
export function mupi(b: Builder, m: ModelCtx, r: number): void {
  b.setData(K.plain);
  const i0 = Math.floor(r * 8) % 8, i1 = (i0 + 3) % 8;
  b.box(0, 1.1, 0, 1.3, 1.9, 0.14, ANTHRA);
  b.box(0, 0.07, 0, 1.0, 0.14, 0.3, ANTHRA);
  b.setData(K.panel);
  frontQ(b, -0.6, 0.6, 0.25, 1.95, -0.075, 0xffffff, m.rect(`poster${i0}`));
  backQ(b, -0.6, 0.6, 0.25, 1.95, 0.075, 0xffffff, m.rect(`poster${i1}`));
  b.setData(K.plain);
}

// ───────────────────────── bus stop ─────────────────────────

/** TEC stop pole: grey post, round yellow plate, timetable case. */
export function busStopPole(b: Builder, m: ModelCtx, r: number): void {
  b.setData(K.plain);
  b.vcyl(0, 0, 0, 0.05, 0.1, 0.1, 10, GREY_D, false, true);
  b.vcyl(0, 0, 0.05, 3.1, 0.045, 0.045, 10, GREY);
  frontQ(b, -0.27, 0.27, 2.65, 3.19, -0.06, 0xffffff, m.rect('busstop'));
  b.box(0, 2.92, -0.035, 0.06, 0.06, 0.04, GREY);
  // timetable case
  b.box(0, 1.75, -0.08, 0.34, 0.5, 0.05, ANTHRA);
  frontQ(b, -0.14, 0.14, 1.52, 1.98, -0.108, 0xffffff, m.rect(r < 0.5 ? 'tt0' : 'tt1'));
}

/** Glass bus shelter (front opens to -Z), with an end advertising panel and optionally a bench. Glass into `glass`. */
export function busShelter(b: Builder, glass: Builder, m: ModelCtx, bench: boolean, r: number): void {
  const L = 2.9, D = 1.35, H = 2.4;
  b.setData(K.plain);
  // roof
  b.box(0, H + 0.04, 0, L + 0.2, 0.08, D + 0.25, ANTHRA);
  // posts
  for (const x of [-L / 2, L / 2]) for (const z of [-D / 2 + 0.03, D / 2 - 0.03]) b.vcyl(x, z, 0, H, 0.04, 0.04, 8, ANTHRA);
  // back panel frame and glass; side glass
  b.box(0, 0.12, D / 2 - 0.03, L, 0.04, 0.05, ANTHRA);
  b.box(0, 1.0, D / 2 - 0.03, L, 0.05, 0.05, ANTHRA);
  glass.setData(K.plain);
  glass.box(0, 1.2, D / 2 - 0.03, L - 0.1, 2.2, 0.012, 0xcfe0e0);
  glass.box(-L / 2 + 0.02, 1.2, 0, 0.012, 2.2, D - 0.1, 0xcfe0e0);
  // advertising panel at the right end (lit at night)
  b.box(L / 2 - 0.03, 1.2, 0, 0.08, 1.9, D - 0.08, ANTHRA);
  b.setData(K.panel);
  const pr = m.rect(`poster${Math.floor(r * 8) % 8}`);
  b.quad([L / 2 + 0.012, 0.35, D / 2 - 0.12], [L / 2 + 0.012, 0.35, -D / 2 + 0.12], [L / 2 + 0.012, 2.05, -D / 2 + 0.12], [L / 2 + 0.012, 2.05, D / 2 - 0.12], 0xffffff, pr);
  b.setData(K.plain);
  if (bench) {
    b.box(0, 0.46, 0.3, 1.8, 0.04, 0.4, 0x6a6e72);
    b.box(-0.8, 0.22, 0.3, 0.05, 0.44, 0.4, ANTHRA);
    b.box(0.8, 0.22, 0.3, 0.05, 0.44, 0.4, ANTHRA);
  }
  // timetable board inside, on the back posts
  b.box(-L / 4, 1.5, D / 2 - 0.08, 0.5, 0.7, 0.03, ANTHRA);
  frontQ(b, -L / 4 - 0.23, -L / 4 + 0.23, 1.17, 1.83, D / 2 - 0.094, 0xffffff, m.rect('tt0'));
}

// ───────────────────────── statues, fountain ─────────────────────────

const BRONZE = 0x4b3d2c;
const PATINA = 0x5f7c6c;

export function statue(b: Builder, p: Placed): void {
  const t = p.src?.tags ?? {};
  b.setData(K.plain);
  const stone = 0xb3aea2, dark = 0x8d8a83;
  const bronze = t.material === 'stone' ? 0xb0aca2 : p.r < 0.5 ? BRONZE : PATINA;
  if (t.memorial === 'stele') {
    b.box(0, 0.1, 0, 1.0, 0.2, 0.5, dark);
    b.box(0, 1.0, 0, 0.9, 1.6, 0.25, stone);
    return;
  }
  if (t.memorial === 'war_memorial') {
    b.box(0, 0.15, 0, 2.6, 0.3, 2.6, dark);
    b.box(0, 0.5, 0, 1.9, 0.4, 1.9, stone);
    b.box(0, 2.2, 0, 0.9, 3.0, 0.9, stone);
    b.cyl([0, 3.7, 0], [0, 4.5, 0], 0.45, 0.0, 4, stone);
    return;
  }
  if (t.artwork_type === 'sculpture') {
    // abstract piece: polished arch / blob on a low plinth
    b.box(0, 0.2, 0, 1.5, 0.4, 1.5, dark);
    const col = t.material === 'stainless_steel' ? 0xc4c8cc : bronze;
    b.sphere([0, 1.2, 0], 0.7, 0.8, 0.55, 12, col);
    b.sphere([0.45, 1.9, 0.1], 0.35, 0.4, 0.3, 10, col);
    return;
  }
  const bust = t.memorial === 'bust' || t.artwork_type === 'bust';
  if (bust) {
    b.box(0, 0.1, 0, 0.9, 0.2, 0.9, dark);
    b.box(0, 0.8, 0, 0.6, 1.2, 0.6, stone);
    b.box(0, 1.46, 0, 0.7, 0.1, 0.7, stone);
    b.sphere([0, 1.72, 0], 0.25, 0.3, 0.26, 10, bronze); // head
    b.sphere([0, 1.55, 0.02], 0.34, 0.14, 0.2, 10, bronze); // shoulders
    return;
  }
  // standing figure on a plinth, ~1.9 m
  b.box(0, 0.2, 0, 2.2, 0.4, 2.2, dark);
  b.box(0, 0.65, 0, 1.7, 0.5, 1.7, stone);
  b.box(0, 1.75, 0, 1.15, 1.7, 1.15, stone);
  b.box(0, 2.7, 0, 1.4, 0.2, 1.4, dark);
  const y0 = 2.8;
  b.cyl([-0.14, y0, 0], [-0.17, y0 + 0.9, 0], 0.1, 0.08, 8, bronze, false, false);
  b.cyl([0.14, y0, 0], [0.17, y0 + 0.9, 0], 0.1, 0.08, 8, bronze, false, false);
  b.cyl([0, y0 + 0.85, 0], [0, y0 + 1.45, 0], 0.22, 0.2, 10, bronze, false, false);
  b.sphere([0, y0 + 1.65, 0], 0.13, 0.16, 0.14, 10, bronze);
  b.cyl([-0.24, y0 + 1.4, 0], [-0.4, y0 + 0.95, -0.2], 0.06, 0.05, 6, bronze);
  b.cyl([0.24, y0 + 1.4, 0], [0.4, y0 + 1.1, -0.1], 0.06, 0.05, 6, bronze);
  b.cyl([0, y0 + 1.45, 0], [0, y0 + 1.5, 0], 0.3, 0.3, 10, bronze, false, false);
}

/** Fountain: stone basin, central column with bowl, water surface and jets in the glass channel. */
export function fountain(b: Builder, glass: Builder, r: number): void {
  b.setData(K.plain);
  const R = 1.6 + r * 1.2;
  const stone = 0xb7b2a6;
  b.lathe(0, 0, [[R + 0.25, 0], [R + 0.25, 0.55], [R + 0.05, 0.58], [R, 0.5], [R - 0.2, 0.4]], 24, stone, 0);
  b.disc([0, 0.38, 0], [0, 1, 0], R, 20, 0x6f7d7f);
  b.lathe(0, 0, [[0.5, 0.35], [0.3, 0.6], [0.16, 0.9], [0.12, 1.3], [0.55, 1.5], [0.8, 1.65], [0.55, 1.45], [0.0, 1.4]], 16, stone, 0);
  glass.setData(K.plain);
  glass.disc([0, 0.5, 0], [0, 1, 0], R - 0.05, 24, 0x7fa3b3);
  glass.disc([0, 1.52, 0], [0, 1, 0], 0.6, 14, 0x9fc3d3);
  // jets
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    glass.cyl([0, 1.5, 0], [Math.cos(a) * 0.9, 1.75, Math.sin(a) * 0.9], 0.012, 0.03, 5, 0xe8f4f8);
    glass.cyl([Math.cos(a) * 0.9, 1.75, Math.sin(a) * 0.9], [Math.cos(a) * 1.3, 0.55, Math.sin(a) * 1.3], 0.03, 0.01, 5, 0xe8f4f8);
  }
  glass.cyl([0, 1.5, 0], [0, 2.9, 0], 0.045, 0.012, 6, 0xf2fbff);
}

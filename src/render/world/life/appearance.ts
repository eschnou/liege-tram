/**
 * Appearance of figures and vehicles from the simulation's seeds: heights, builds, clothing, colours (packed sRGB
 * integers for the figure shader), car colours with a realistic distribution. Pure functions, no allocation when
 * writing into the caller's `out` object.
 */
import { PedKind } from '../../../core/life/index.ts';
import { OPT } from './pedGeo.ts';
import { GEST } from './pedMat.ts';
import { hash01 } from './geo.ts';

export interface Look {
  hS: number;
  wS: number;
  opts: number;
  gest: number;
  skin: number;
  hair: number;
  top: number;
  bottom: number;
  shoes: number;
  accent: number;
  outer: number;
  lowerLeg: number;
}

export function newLook(): Look {
  return { hS: 1, wS: 1, opts: 0, gest: 0, skin: 0, hair: 0, top: 0, bottom: 0, shoes: 0, accent: 0, outer: 0, lowerLeg: 0 };
}

const SKIN = [0xf1c8a8, 0xe8b894, 0xdba582, 0xc68a64, 0xa86a48, 0x7b4a30, 0x5a3422, 0xf3d0b8];
const SKIN_W = [0.2, 0.22, 0.16, 0.12, 0.09, 0.08, 0.05, 0.08];
const HAIR = [0x1a1210, 0x2b1d14, 0x4a3020, 0x6b4a2e, 0x9a7a52, 0xc7a978, 0x7a3a1e, 0x101010];
const HAIR_W = [0.2, 0.22, 0.18, 0.12, 0.08, 0.07, 0.05, 0.08];
const GREY_HAIR = [0x8c8a86, 0xb5b2ac, 0xd8d5ce, 0x6c6a66];
const TOPS = [0x1b1d22, 0x2a2f3a, 0x3d4250, 0x5d636e, 0x8b9099, 0xe8e6e0, 0xc9c0ad, 0x1f2c4a, 0x34496e, 0x6d8db5, 0x6e1f24, 0x8a3b2a, 0x3f4a2c, 0x6b6a3a, 0xc9a24a, 0xb85c3c, 0xd9d1c0, 0x9f1e2e, 0x2e5b4a, 0x4a3c58];
const COATS = [0x15171b, 0x23262c, 0x2f3239, 0x3b3f47, 0x504d48, 0x6b5a47, 0x8c7558, 0x1c2638, 0x26344c, 0x3c4a35, 0x5a2a2a, 0x9a8a72, 0x7d7f83];
const BOTTOMS = [0x2a3a5c, 0x34466a, 0x1f2a40, 0x4a5a78, 0x18191c, 0x26272b, 0x3d3f44, 0x6b6e73, 0xb8a888, 0x6e5b44, 0x2d3326, 0x5b5f6a];
const SHOES = [0xeeeeea, 0xdedad2, 0x17171a, 0x222225, 0x3a2a1e, 0x5a3e28, 0x6a6e76, 0x1f2a44];
const ACCENTS = [0x111214, 0x3a2416, 0x6a4022, 0x8a1c22, 0x1d3256, 0xc8b89a, 0x2e2f33, 0x5a6b3a, 0xb03a2e, 0x2a5a8a, 0xd8a03a, 0x6d2c5a];
const LEGWEAR = [0x1a1a1c, 0x2a2420, 0x3a332e];
const UMBRELLAS = [0x121316, 0x121316, 0x1c2a4a, 0x6a1a22, 0x2f3a2a, 0x3a3a40, 0xb02a2a, 0x2a6aa0, 0xd8b030];

function pick(arr: readonly number[], u: number): number {
  return arr[Math.min(arr.length - 1, Math.floor(u * arr.length))];
}
function pickW(arr: readonly number[], w: readonly number[], u: number): number {
  let acc = 0;
  for (let i = 0; i < arr.length; i++) {
    acc += w[i];
    if (u < acc) return arr[i];
  }
  return arr[arr.length - 1];
}

/**
 * Figure look from the simulation's seed and kind. `cold` 0..1 (winter → coats, hats), `rain` → umbrella colour.
 */
export function lookFor(seed: number, kind: number, cold: number, out: Look): Look {
  const h = (k: number) => hash01(seed, k);
  const femme = h(1) < 0.5;
  out.opts = 0;
  out.gest = 0;
  out.skin = pickW(SKIN, SKIN_W, h(2));
  // height (m) → scale of the 1.75 m model
  let H: number;
  const z = (h(3) + h(4) + h(5) - 1.5) * 1.15; // ≈ N(0, 0.58)
  if (kind === PedKind.Child) H = 1.05 + 0.32 * h(6);
  else if (kind === PedKind.Elderly) H = (femme ? 1.6 : 1.7) + 0.06 * z;
  else if (kind === PedKind.Student) H = (femme ? 1.66 : 1.78) + 0.07 * z;
  else H = (femme ? 1.65 : 1.78) + 0.07 * z;
  out.hS = H / 1.75;
  out.wS = kind === PedKind.Child ? 0.9 + 0.1 * h(7) : (femme ? 0.88 : 0.96) + 0.22 * h(7) * h(7) + (kind === PedKind.Elderly ? 0.06 : 0);
  // hair
  const elderly = kind === PedKind.Elderly;
  out.hair = elderly ? pick(GREY_HAIR, h(8)) : pickW(HAIR, HAIR_W, h(8));
  const hr = h(9);
  if (femme) {
    if (hr < 0.62) out.opts |= 1 << OPT.hairLong;
    else out.opts |= 1 << OPT.hairShort;
    if (hr < 0.2) out.opts |= 1 << OPT.ponytail;
  } else if (hr < (elderly ? 0.7 : 0.9)) out.opts |= 1 << OPT.hairShort;
  // clothes
  const coat = h(10) < 0.2 + 0.65 * cold;
  out.top = pick(TOPS, h(11));
  out.outer = pick(COATS, h(12));
  out.bottom = h(13) < 0.5 ? pick(BOTTOMS, h(14) * 0.33) : pick(BOTTOMS, h(14));
  out.shoes = pick(SHOES, h(15));
  out.accent = pick(ACCENTS, h(16));
  out.lowerLeg = out.bottom;
  if (coat) out.opts |= 1 << OPT.coat;
  if (femme && h(17) < 0.22 && kind !== PedKind.Jogger) {
    out.opts |= 1 << OPT.skirt;
    out.lowerLeg = cold > 0.4 || h(18) < 0.6 ? pick(LEGWEAR, h(18)) : out.skin;
  }
  if (!coat && cold < 0.35 && h(19) < 0.5) out.gest |= GEST.shortSleeves;
  if (h(20) < 0.08 + 0.3 * cold) out.opts |= 1 << OPT.beanie;
  else if (!femme && h(20) < 0.16 + 0.3 * cold) out.opts |= 1 << OPT.cap;
  if (cold > 0.5 && h(21) < 0.25) out.opts |= 1 << OPT.scarf;
  if (h(22) < 0.12) out.opts |= 1 << OPT.glasses;
  if (femme && h(23) < 0.3 && kind !== PedKind.Child) out.opts |= 1 << OPT.handbag;
  else if (h(23) < 0.18) out.opts |= 1 << OPT.shoulderBag;
  if ((kind === PedKind.Student && h(24) < 0.75) || (kind === PedKind.Child && h(24) < 0.6) || (kind === PedKind.Adult && h(24) < 0.12)) out.opts |= 1 << OPT.backpack;
  if (elderly) out.gest |= GEST.elder;
  if (kind === PedKind.Jogger) {
    out.opts &= ~((1 << OPT.coat) | (1 << OPT.handbag) | (1 << OPT.shoulderBag) | (1 << OPT.backpack) | (1 << OPT.skirt) | (1 << OPT.scarf));
    out.top = pick([0xd8402a, 0x2a7ad8, 0x18a070, 0xe8e6e0, 0x222226, 0xf0c020], h(25));
    out.bottom = 0x1a1a1e;
    out.lowerLeg = h(26) < 0.5 ? out.skin : 0x1a1a1e;
    out.shoes = pick([0xeeeeea, 0x3a6ad8, 0xe84a2a, 0x222226], h(27));
    out.gest |= cold < 0.5 ? GEST.shortSleeves : 0;
  }
  // umbrella colour shares the accent slot when the umbrella is up
  return out;
}

export function umbrellaColour(seed: number): number {
  return pick(UMBRELLAS, hash01(seed, 31));
}

// ───────────────────────── vehicles ─────────────────────────

/** Car paint colours (sRGB) and weights: Belgian fleet, mostly grey / black / white / silver. */
const PAINT: [number, number, number][] = [
  // colour, weight, metallic (0..1)
  [0x5d6066, 0.12, 0.6], // dark grey
  [0x7e8288, 0.1, 0.7], // mid grey
  [0x3a3c40, 0.07, 0.6], // anthracite
  [0x0e0f11, 0.17, 0.4], // black
  [0xe9eae8, 0.14, 0.05], // white
  [0xf4f4f1, 0.06, 0.2], // pearl white
  [0xa9adb2, 0.11, 0.85], // silver
  [0x1d2b4a, 0.06, 0.6], // dark blue
  [0x2f5d94, 0.03, 0.6], // blue
  [0x8c1a1e, 0.04, 0.4], // red
  [0xb32a22, 0.02, 0.2], // bright red
  [0x6b5a48, 0.02, 0.6], // brown / bronze
  [0xc0b49a, 0.02, 0.5], // beige
  [0x2f4a36, 0.015, 0.6], // green
  [0xd88a1a, 0.005, 0.3], // orange
  [0x5a7a9a, 0.01, 0.6], // grey-blue
];

export function carPaint(colour: number, out: { rgb: number; metal: number }): void {
  const u = hash01(colour, 3);
  let acc = 0;
  for (const [c, w, m] of PAINT) {
    acc += w;
    if (u < acc) {
      out.rgb = c;
      out.metal = m;
      return;
    }
  }
  out.rgb = PAINT[0][0];
  out.metal = PAINT[0][1];
}

/** sRGB hex → linear float triple written into `o` at index `i`. */
export function srgbToLinear(hex: number, o: Float32Array | number[], i: number): void {
  const f = (c: number) => {
    const x = c / 255;
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  o[i] = f((hex >> 16) & 255);
  o[i + 1] = f((hex >> 8) & 255);
  o[i + 2] = f(hex & 255);
}

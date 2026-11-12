/**
 * Species archetypes (geometry: how a tree grows) and phenology/colour tables (how it looks through the year).
 * One archetype can wear several "pheno" entries (a maple-shaped tree can be a sycamore, a purple Norway maple or an
 * ash), so geometry and colour are indexed separately. Colours are sRGB hex, converted to linear when uploaded.
 */

export type ArchetypeId = 'plane' | 'chestnut' | 'lime' | 'maple' | 'beech' | 'birch' | 'columnar' | 'conifer' | 'pine' | 'sapling';

export interface Archetype {
  id: ArchetypeId;
  index: number;
  /** Nominal model height (m): the model is generated at this size and scaled per instance. */
  nominalH: number;
  /** Crown diameter / height. */
  widthRatio: number;
  /** Crown base as a fraction of the height. */
  crownBase: number;
  /**
   * Crown envelope profile, t ∈ [0,1] from crown base to top: radius ∝ before the peak p: (1-(1-t/p)²)^b1,
   * after it: (1-u^c2)^b2 with u = (t-p)/(1-p).
   */
  env: [p: number, b1: number, c2: number, b2: number];
  /** 0..1 lumpiness of the crown outline. */
  irregular: number;
  /** Excurrent = a leader runs to the top (conifers, birch); decurrent = trunk splits into scaffold limbs. */
  excurrent: boolean;
  /** Trunk radius at the base for the nominal height (m). */
  trunkR: number;
  /** Leaf card edge length at nominal size (m). */
  leafSize: number;
  /** Relative leaf density (cards per metre of twig). */
  leafDensity: number;
  /** Default atlas cell for the leaves. */
  leafCell: number;
}

export const ARCHETYPES: Archetype[] = [
  { id: 'plane', index: 0, nominalH: 24, widthRatio: 0.72, crownBase: 0.24, env: [0.42, 0.55, 1.8, 0.62], irregular: 0.28, excurrent: false, trunkR: 0.4, leafSize: 1.9, leafDensity: 1.0, leafCell: 0 },
  { id: 'chestnut', index: 1, nominalH: 20, widthRatio: 0.85, crownBase: 0.16, env: [0.34, 0.45, 2.0, 0.55], irregular: 0.12, excurrent: false, trunkR: 0.42, leafSize: 1.8, leafDensity: 1.15, leafCell: 1 },
  { id: 'lime', index: 2, nominalH: 20, widthRatio: 0.6, crownBase: 0.14, env: [0.34, 0.6, 1.5, 0.75], irregular: 0.1, excurrent: false, trunkR: 0.34, leafSize: 1.6, leafDensity: 1.1, leafCell: 2 },
  { id: 'maple', index: 3, nominalH: 17, widthRatio: 0.78, crownBase: 0.2, env: [0.45, 0.6, 2.0, 0.55], irregular: 0.16, excurrent: false, trunkR: 0.3, leafSize: 1.6, leafDensity: 1.0, leafCell: 3 },
  { id: 'beech', index: 4, nominalH: 22, widthRatio: 0.85, crownBase: 0.12, env: [0.4, 0.5, 2.0, 0.5], irregular: 0.1, excurrent: false, trunkR: 0.44, leafSize: 1.6, leafDensity: 1.15, leafCell: 4 },
  { id: 'birch', index: 5, nominalH: 15, widthRatio: 0.45, crownBase: 0.22, env: [0.4, 0.7, 1.4, 0.8], irregular: 0.2, excurrent: true, trunkR: 0.17, leafSize: 1.1, leafDensity: 0.8, leafCell: 5 },
  { id: 'columnar', index: 6, nominalH: 16, widthRatio: 0.3, crownBase: 0.08, env: [0.5, 0.45, 3.0, 0.4], irregular: 0.08, excurrent: true, trunkR: 0.22, leafSize: 1.1, leafDensity: 1.1, leafCell: 6 },
  { id: 'conifer', index: 7, nominalH: 16, widthRatio: 0.42, crownBase: 0.05, env: [0.04, 1.0, 1.1, 1.0], irregular: 0.08, excurrent: true, trunkR: 0.27, leafSize: 1.4, leafDensity: 1.2, leafCell: 7 },
  { id: 'pine', index: 8, nominalH: 18, widthRatio: 0.5, crownBase: 0.5, env: [0.38, 0.55, 2.0, 0.6], irregular: 0.22, excurrent: false, trunkR: 0.27, leafSize: 1.7, leafDensity: 1.8, leafCell: 8 },
  { id: 'sapling', index: 9, nominalH: 6, widthRatio: 0.55, crownBase: 0.4, env: [0.45, 0.6, 1.6, 0.7], irregular: 0.15, excurrent: true, trunkR: 0.065, leafSize: 0.8, leafDensity: 0.55, leafCell: 2 },
];
export const ARCH: Record<ArchetypeId, Archetype> = Object.fromEntries(ARCHETYPES.map((a) => [a.id, a])) as Record<ArchetypeId, Archetype>;

/** Envelope profile in [0,1]. */
export function envelope(a: Archetype, t: number): number {
  if (t <= 0 || t >= 1) return 0;
  const [p, b1, c2, b2] = a.env;
  if (t < p) {
    const v = 1 - t / p;
    return Math.pow(Math.max(0, 1 - v * v), b1);
  }
  const u = (t - p) / (1 - p);
  return Math.pow(Math.max(0, 1 - Math.pow(u, c2)), b2);
}

// ───────────────────────── phenology / colours ─────────────────────────

export type PhenoId =
  | 'plane' | 'chestnut' | 'chestnutRed' | 'lime' | 'maple' | 'purple' | 'copperBeech' | 'beech' | 'hornbeam' | 'birch'
  | 'oak' | 'ash' | 'cherry' | 'conifer' | 'pine' | 'larch' | 'privet' | 'bedRed' | 'bedYellow' | 'bedPink';

export interface Pheno {
  id: PhenoId;
  index: number;
  summer: number;
  fresh: number;
  autumnA: number;
  autumnB: number;
  /** Day of year when half the leaves are out. */
  leafOut: number;
  /** Days for autumn colouring: start .. full. */
  colour: [number, number];
  /** Day when half the leaves have fallen, and the spread (days). */
  fall: number;
  fallSpan: number;
  evergreen?: boolean;
  /** Blossom window (day of year) and petal colour. */
  blossom?: { start: number; end: number; colour: number };
  barkA: number;
  barkB: number;
  /** Weights of the bark texture channels: fissures, smooth/lenticels, plates/mottle. */
  barkStyle: [number, number, number];
  leafCell: number;
}

export const PHENOS: Pheno[] = [
  { id: 'plane', index: 0, summer: 0x5d7a36, fresh: 0x93b44c, autumnA: 0xc09a42, autumnB: 0x8e6232, leafOut: 120, colour: [282, 318], fall: 318, fallSpan: 22, barkA: 0x6c6a52, barkB: 0xd2c9a6, barkStyle: [0.15, 0, 0.85], leafCell: 0 },
  { id: 'chestnut', index: 1, summer: 0x3f5e26, fresh: 0x7ea442, autumnA: 0xc68a30, autumnB: 0x8c4c22, leafOut: 104, colour: [255, 292], fall: 296, fallSpan: 18, blossom: { start: 116, end: 142, colour: 0xf3eee0 }, barkA: 0x38322b, barkB: 0x726a5d, barkStyle: [0.9, 0.1, 0], leafCell: 1 },
  { id: 'chestnutRed', index: 2, summer: 0x3d5a26, fresh: 0x78a040, autumnA: 0xb88030, autumnB: 0x8a4c24, leafOut: 106, colour: [258, 294], fall: 298, fallSpan: 18, blossom: { start: 120, end: 146, colour: 0xd9808f }, barkA: 0x3a332c, barkB: 0x6e675b, barkStyle: [0.8, 0.2, 0], leafCell: 1 },
  { id: 'lime', index: 3, summer: 0x587a30, fresh: 0x9cc252, autumnA: 0xd8b642, autumnB: 0xa88c30, leafOut: 112, colour: [268, 298], fall: 300, fallSpan: 16, barkA: 0x3d3933, barkB: 0x7a7362, barkStyle: [1, 0, 0], leafCell: 2 },
  { id: 'maple', index: 4, summer: 0x4c6c2c, fresh: 0x8fb34a, autumnA: 0xe2a224, autumnB: 0xc2522a, leafOut: 108, colour: [270, 300], fall: 300, fallSpan: 16, barkA: 0x4a4640, barkB: 0x8d887a, barkStyle: [0.45, 0.2, 0.35], leafCell: 3 },
  { id: 'purple', index: 5, summer: 0x3e1a1e, fresh: 0x652a27, autumnA: 0x6e2c1c, autumnB: 0x3e1c16, leafOut: 110, colour: [280, 305], fall: 305, fallSpan: 16, barkA: 0x3c3632, barkB: 0x6d665d, barkStyle: [0.7, 0.3, 0], leafCell: 3 },
  { id: 'copperBeech', index: 6, summer: 0x3e1519, fresh: 0x6a2626, autumnA: 0x9c5c2a, autumnB: 0x6a3a1e, leafOut: 114, colour: [285, 315], fall: 318, fallSpan: 20, barkA: 0x6c6c66, barkB: 0xa2a29a, barkStyle: [0, 0.85, 0.15], leafCell: 4 },
  { id: 'beech', index: 7, summer: 0x4f6e2a, fresh: 0xa0c654, autumnA: 0xc48c2c, autumnB: 0x8a5424, leafOut: 114, colour: [285, 312], fall: 314, fallSpan: 20, barkA: 0x6c6c66, barkB: 0xa2a29a, barkStyle: [0, 0.85, 0.15], leafCell: 4 },
  { id: 'hornbeam', index: 8, summer: 0x4e7030, fresh: 0x9bc05a, autumnA: 0xd2b244, autumnB: 0xa27c2e, leafOut: 106, colour: [275, 305], fall: 306, fallSpan: 18, barkA: 0x55554f, barkB: 0x8e8e86, barkStyle: [0.15, 0.6, 0.25], leafCell: 6 },
  { id: 'birch', index: 9, summer: 0x68893a, fresh: 0xaaca5a, autumnA: 0xe2c444, autumnB: 0xc8a232, leafOut: 100, colour: [262, 290], fall: 294, fallSpan: 18, barkA: 0x1e1c1a, barkB: 0xe8e4da, barkStyle: [0.15, 0.85, 0], leafCell: 5 },
  { id: 'oak', index: 10, summer: 0x4a6628, fresh: 0x9ab84a, autumnA: 0xaa762e, autumnB: 0x7a5022, leafOut: 118, colour: [290, 322], fall: 322, fallSpan: 22, barkA: 0x38332c, barkB: 0x706959, barkStyle: [1, 0, 0], leafCell: 10 },
  { id: 'ash', index: 11, summer: 0x5a7a32, fresh: 0xa2c25a, autumnA: 0xc8b242, autumnB: 0x9e9232, leafOut: 120, colour: [275, 300], fall: 296, fallSpan: 14, barkA: 0x494539, barkB: 0x8c8676, barkStyle: [0.9, 0.1, 0], leafCell: 9 },
  { id: 'cherry', index: 12, summer: 0x4f6e2e, fresh: 0x8aa844, autumnA: 0xd26232, autumnB: 0xb03c2a, leafOut: 104, colour: [268, 296], fall: 298, fallSpan: 14, blossom: { start: 92, end: 114, colour: 0xf6dce4 }, barkA: 0x3a2622, barkB: 0x6c4c42, barkStyle: [0.1, 0.9, 0], leafCell: 11 },
  { id: 'conifer', index: 13, summer: 0x2b4324, fresh: 0x4a6e30, autumnA: 0x2b4324, autumnB: 0x2b4324, leafOut: 0, colour: [400, 401], fall: 999, fallSpan: 1, evergreen: true, barkA: 0x3a2e26, barkB: 0x6c5646, barkStyle: [0.6, 0, 0.4], leafCell: 7 },
  { id: 'pine', index: 14, summer: 0x3a5028, fresh: 0x587a34, autumnA: 0x3a5028, autumnB: 0x3a5028, leafOut: 0, colour: [400, 401], fall: 999, fallSpan: 1, evergreen: true, barkA: 0x4a3022, barkB: 0x9c6c4a, barkStyle: [0.2, 0, 0.8], leafCell: 8 },
  { id: 'larch', index: 15, summer: 0x5a7a30, fresh: 0x8ab448, autumnA: 0xc27c32, autumnB: 0xa0582a, leafOut: 110, colour: [285, 310], fall: 315, fallSpan: 16, barkA: 0x4a3a2e, barkB: 0x7a6250, barkStyle: [0.7, 0, 0.3], leafCell: 7 },
  { id: 'privet', index: 16, summer: 0x34502a, fresh: 0x5a7e34, autumnA: 0x34502a, autumnB: 0x3a4a26, leafOut: 0, colour: [400, 401], fall: 999, fallSpan: 1, evergreen: true, barkA: 0x3a3228, barkB: 0x5e5446, barkStyle: [0.5, 0.5, 0], leafCell: 14 },
  { id: 'bedRed', index: 17, summer: 0x3e6a2c, fresh: 0x5e8a34, autumnA: 0x6a6a2c, autumnB: 0x5a4a24, leafOut: 95, colour: [285, 300], fall: 300, fallSpan: 10, blossom: { start: 100, end: 290, colour: 0xc8202a }, barkA: 0x3a3228, barkB: 0x5e5446, barkStyle: [0.5, 0.5, 0], leafCell: 15 },
  { id: 'bedYellow', index: 18, summer: 0x3e6a2c, fresh: 0x5e8a34, autumnA: 0x6a6a2c, autumnB: 0x5a4a24, leafOut: 95, colour: [285, 300], fall: 300, fallSpan: 10, blossom: { start: 100, end: 290, colour: 0xf0c020 }, barkA: 0x3a3228, barkB: 0x5e5446, barkStyle: [0.5, 0.5, 0], leafCell: 15 },
  { id: 'bedPink', index: 19, summer: 0x3e6a2c, fresh: 0x5e8a34, autumnA: 0x6a6a2c, autumnB: 0x5a4a24, leafOut: 95, colour: [285, 300], fall: 300, fallSpan: 10, blossom: { start: 100, end: 290, colour: 0xd8508c }, barkA: 0x3a3228, barkB: 0x5e5446, barkStyle: [0.5, 0.5, 0], leafCell: 15 },
];
export const PHENO: Record<PhenoId, Pheno> = Object.fromEntries(PHENOS.map((p) => [p.id, p])) as Record<PhenoId, Pheno>;

/** Atlas cells (4 x 4). */
export const CELL = {
  plane: 0, chestnut: 1, lime: 2, maple: 3, beech: 4, birch: 5, hornbeam: 6, spruce: 7, pine: 8, pinnate: 9, oak: 10, cherry: 11,
  twigs: 12, litter: 13, hedge: 14, flowers: 15,
} as const;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface PhenoState {
  /** Fraction of leaves on the tree. */
  coverage: number;
  /** Fraction of leaves that have turned. */
  autumn: number;
  /** Spring freshness (light green). */
  fresh: number;
  /** Blossom amount. */
  blossom: number;
  /** Fallen leaves on the ground (litter). */
  litter: number;
}

/** Seasonal state of one pheno entry on a day of the year (1..365). */
export function phenoState(p: Pheno, day: number, out: PhenoState): PhenoState {
  if (p.evergreen) {
    out.coverage = 1;
    out.autumn = 0;
    out.fresh = smooth(125, 140, day) * (1 - smooth(165, 200, day)) * 0.6;
    out.blossom = 0;
    out.litter = 0;
    return out;
  }
  const leafIn = smooth(p.leafOut - 10, p.leafOut + 10, day);
  const leafFall = smooth(p.fall - p.fallSpan, p.fall + p.fallSpan, day);
  out.coverage = leafIn * (1 - leafFall);
  out.autumn = smooth(p.colour[0], p.colour[1], day);
  out.fresh = 0.65 * (1 - smooth(p.leafOut + 8, p.leafOut + 40, day)) * leafIn;
  out.blossom = p.blossom ? smooth(p.blossom.start - 4, p.blossom.start + 6, day) * (1 - smooth(p.blossom.end - 6, p.blossom.end + 4, day)) : 0;
  // litter builds up while leaves fall and is raked/rots away over the winter
  out.litter = leafFall * (1 - smooth(345, 365, day)) + (day < 60 ? 0.25 * (1 - smooth(20, 60, day)) : 0);
  return out;
}

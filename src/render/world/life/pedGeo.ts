/**
 * Procedural figure geometry for pedestrians, cyclists and passengers, plus their accessories (dog, pram, wheelchair,
 * suitcase). Rigidly skinned: every vertex belongs to one bone (aInfo.x), has a colour region (aInfo.y) and an
 * optional-part bit (aInfo.z, -1 = always shown). The vertex shader (pedMat.ts) poses the bones analytically.
 *
 * Unit figure: 1.75 m tall, facing -Z, feet on y = 0. Joint table JOINT is shared with the shader.
 */
import { Matrix4, type BufferGeometry } from 'three';
import { GeoBuf, type V3 } from './geo.ts';

export const JOINT = {
  hipY: 0.93, hipX: 0.088, kneeY: 0.51, ankleY: 0.085, waistY: 1.0, neckY: 1.5, shY: 1.43, shX: 0.185, elbY: 1.14, wristY: 0.89,
  thigh: 0.42, shin: 0.425,
} as const;

export const BONE = { pelvis: 0, torso: 1, head: 2, thighL: 3, shinL: 4, footL: 5, thighR: 6, shinR: 7, footR: 8, uarmL: 9, farmL: 10, uarmR: 11, farmR: 12, wheel: 13, legFL: 14, legFR: 15, legRL: 16, legRR: 17, tail: 18, dogHead: 19, static: 20 } as const;
export const REGION = { skin: 0, hair: 1, top: 2, bottom: 3, shoes: 4, accent: 5, lowerLeg: 6, dark: 7, umbrella: 8, sleeve: 9, outer: 10, fur: 11, fur2: 12, metal: 13, fabric: 14, white: 15 } as const;
export const OPT = { hairShort: 0, hairLong: 1, beanie: 2, cap: 3, skirt: 4, coat: 5, backpack: 6, shoulderBag: 7, handbag: 8, phone: 9, umbrella: 10, ponytail: 11, glasses: 12, scarf: 13 } as const;

/** Umbrella pose: right shoulder flexion and elbow flexion (rad) used by the shader when the umbrella gesture is on. */
export const UMBRELLA_POSE = { shoulder: 0.42, elbow: 1.3, tiltBack: 0.32 } as const;

const PATTR = { aInfo: 3, aPivot: 4 };

function part(b: GeoBuf, bone: number, region: number, opt = -1): GeoBuf {
  return b.set('aInfo', bone, region, opt).set('aPivot', 0, 0, 0, 0);
}

function limb(b: GeoBuf, pts: [number, number, number, number][], seg: number, capS = true, capE = true): void {
  b.tube(pts.map(([x, y, z, r]) => ({ c: [x, y, z] as V3, rx: r, rz: r })), seg, capS, capE);
}

export function buildHuman(lod: 0 | 1 | 2): GeoBuf {
  const b = new GeoBuf(PATTR);
  const J = JOINT;
  const s = lod === 0 ? 8 : lod === 1 ? 6 : 4; // tube sides
  const hs = lod === 0 ? [10, 8] : lod === 1 ? [7, 5] : [4, 3];
  // ── head & hair
  part(b, BONE.head, REGION.skin);
  b.ellipsoid([0, 1.64, 0.0], [0.078, 0.108, 0.096], hs[0], hs[1]);
  if (lod === 0) {
    b.box(0, 1.622, -0.096, 0.022, 0.04, 0.03); // nose
    part(b, BONE.head, REGION.dark);
    for (const x of [-0.031, 0.031]) b.box(x, 1.655, -0.088, 0.02, 0.011, 0.012); // eyes
    b.box(0, 1.588, -0.088, 0.03, 0.006, 0.01); // mouth
    part(b, BONE.head, REGION.hair);
    for (const x of [-0.032, 0.032]) b.box(x, 1.674, -0.088, 0.03, 0.008, 0.012); // brows
    part(b, BONE.head, REGION.skin);
    b.ellipsoid([0, 1.565, -0.045], [0.06, 0.04, 0.055], 8, 4); // jaw/chin mass
  }
  part(b, BONE.head, REGION.skin);
  limb(b, [[0, 1.44, 0.01, 0.048], [0, 1.56, 0.01, 0.044]], Math.max(4, s - 2), false, false); // neck
  const tilt = (ry: number) => new Matrix4().makeTranslation(0, 1.65, 0.0).multiply(new Matrix4().makeRotationX(ry)).multiply(new Matrix4().makeTranslation(0, -1.65, 0));
  part(b, BONE.head, REGION.hair, OPT.hairShort);
  b.transform(tilt(0.45));
  b.ellipsoid([0, 1.655, 0.006], [0.085, 0.108, 0.102], hs[0], Math.max(2, hs[1] - 2), 0, 1.45);
  b.transform(null);
  part(b, BONE.head, REGION.hair, OPT.hairLong);
  b.transform(tilt(0.35));
  b.ellipsoid([0, 1.655, 0.006], [0.088, 0.11, 0.104], hs[0], Math.max(2, hs[1] - 2), 0, 1.6);
  b.transform(null);
  b.ellipsoid([0, 1.5, 0.055], [0.092, 0.16, 0.058], Math.max(4, hs[0] - 2), Math.max(2, hs[1] - 3));
  if (lod < 2) {
    part(b, BONE.head, REGION.hair, OPT.ponytail);
    b.ellipsoid([0, 1.6, 0.11], [0.035, 0.09, 0.035], 5, 3);
  }
  part(b, BONE.head, REGION.accent, OPT.beanie);
  b.transform(tilt(0.3));
  b.ellipsoid([0, 1.665, 0.004], [0.091, 0.11, 0.106], hs[0], Math.max(2, hs[1] - 3), 0, 1.25);
  b.transform(null);
  part(b, BONE.head, REGION.accent, OPT.cap);
  b.ellipsoid([0, 1.675, 0.004], [0.088, 0.085, 0.1], hs[0], Math.max(2, hs[1] - 3), 0, 1.35);
  b.box(0, 1.69, -0.12, 0.15, 0.012, 0.09);
  if (lod === 0) {
    part(b, BONE.head, REGION.dark, OPT.glasses);
    b.box(0, 1.655, -0.094, 0.15, 0.03, 0.012);
  }
  // ── torso
  part(b, BONE.torso, REGION.top);
  b.tube(
    [
      { c: [0, 0.98, 0.005], rx: 0.142, rz: 0.094 },
      { c: [0, 1.12, 0.0], rx: 0.148, rz: 0.1 },
      { c: [0, 1.28, -0.006], rx: 0.165, rz: 0.108 },
      { c: [0, 1.38, 0.0], rx: 0.168, rz: 0.1 },
      { c: [0, 1.45, 0.008], rx: 0.125, rz: 0.075 },
      { c: [0, 1.485, 0.01], rx: 0.06, rz: 0.05 },
    ],
    s, false, true,
  );
  part(b, BONE.torso, REGION.outer, OPT.scarf);
  limb(b, [[0, 1.43, 0.01, 0.07], [0, 1.5, 0.01, 0.062]], s, false, true);
  // backpack
  part(b, BONE.torso, REGION.accent, OPT.backpack);
  b.box(0, 1.22, 0.17, 0.27, 0.38, 0.14);
  if (lod < 2) b.box(0, 1.1, 0.25, 0.22, 0.12, 0.04);
  // ── pelvis
  part(b, BONE.pelvis, REGION.bottom);
  b.tube(
    [
      { c: [0, 0.84, 0.0], rx: 0.12, rz: 0.085 },
      { c: [0, 0.92, 0.0], rx: 0.143, rz: 0.094 },
      { c: [0, 1.03, 0.004], rx: 0.143, rz: 0.094 },
    ],
    s, true, false,
  );
  // coat skirt and skirt
  part(b, BONE.pelvis, REGION.outer, OPT.coat);
  b.tube(
    [
      { c: [0, 1.04, 0.004], rx: 0.155, rz: 0.106 },
      { c: [0, 0.85, 0.01], rx: 0.17, rz: 0.12 },
      { c: [0, 0.62, 0.015], rx: 0.19, rz: 0.14 },
    ],
    s, false, false,
  );
  part(b, BONE.pelvis, REGION.bottom, OPT.skirt);
  b.tube(
    [
      { c: [0, 1.0, 0.004], rx: 0.15, rz: 0.1 },
      { c: [0, 0.78, 0.006], rx: 0.17, rz: 0.125 },
      { c: [0, 0.56, 0.01], rx: 0.2, rz: 0.16 },
    ],
    s, false, false,
  );
  part(b, BONE.pelvis, REGION.accent, OPT.shoulderBag);
  b.box(0.2, 0.96, 0.03, 0.07, 0.22, 0.28);
  // ── legs
  for (const side of [-1, 1]) {
    const L = side < 0;
    const x = side * J.hipX;
    part(b, L ? BONE.thighL : BONE.thighR, REGION.bottom);
    limb(b, [[x, 0.97, 0.0, 0.074], [x, 0.78, 0.0, 0.07], [x * 1.05, 0.52, 0.0, 0.052]], s, false, false);
    part(b, L ? BONE.shinL : BONE.shinR, REGION.lowerLeg);
    limb(b, [[x * 1.05, 0.54, 0.0, 0.052], [x * 1.05, 0.33, 0.012, 0.047], [x * 1.05, 0.11, 0.0, 0.033]], s, false, true);
    part(b, L ? BONE.footL : BONE.footR, REGION.shoes);
    if (lod === 0) {
      b.tube(
        [
          { c: [x * 1.05, 0.05, 0.055], rx: 0.04, rz: 0.035 },
          { c: [x * 1.05, 0.052, -0.02], rx: 0.048, rz: 0.045 },
          { c: [x * 1.06, 0.035, -0.15], rx: 0.044, rz: 0.03 },
        ],
        8, true, true,
      );
      // flat sole so that the foot reads on the ground
      b.box(x * 1.05, 0.012, -0.045, 0.092, 0.024, 0.25);
    } else b.box(x * 1.05, 0.04, -0.045, 0.09, 0.08, 0.24);
  }
  // ── arms
  for (const side of [-1, 1]) {
    const L = side < 0;
    const x = side * J.shX;
    part(b, L ? BONE.uarmL : BONE.uarmR, REGION.top);
    if (lod < 2) b.ellipsoid([side * 0.165, 1.415, 0.0], [0.062, 0.058, 0.062], s, Math.max(3, s - 4));
    limb(b, [[x, 1.44, 0.0, 0.048], [x * 1.04, 1.15, 0.0, 0.038]], s, false, false);
    part(b, L ? BONE.farmL : BONE.farmR, REGION.sleeve);
    limb(b, [[x * 1.04, 1.16, 0.0, 0.038], [x * 1.04, 0.9, -0.005, 0.029]], s, false, false);
    part(b, L ? BONE.farmL : BONE.farmR, REGION.skin);
    if (lod === 0) {
      b.ellipsoid([x * 1.04, 0.85, -0.005], [0.024, 0.05, 0.037], 6, 5);
      b.ellipsoid([x * 1.04 - side * 0.022, 0.865, -0.03], [0.012, 0.03, 0.012], 4, 3); // thumb
    } else b.box(x * 1.04, 0.855, -0.005, 0.045, 0.09, 0.07);
  }
  part(b, BONE.farmL, REGION.accent, OPT.handbag);
  b.box(-J.shX * 1.04, 0.74, 0.0, 0.08, 0.2, 0.26);
  if (lod < 2) b.box(-J.shX * 1.04, 0.86, 0.0, 0.015, 0.06, 0.12);
  part(b, BONE.farmR, REGION.dark, OPT.phone);
  b.box(J.shX * 1.04, 0.83, -0.04, 0.045, 0.085, 0.01);
  // umbrella: in the rest pose the forearm hangs down; posed, the shaft must stand (tilted back by tiltBack).
  {
    const th = UMBRELLA_POSE.shoulder + UMBRELLA_POSE.elbow;
    const hand: V3 = [J.shX * 1.04, 0.85, -0.01];
    // rest-space frame: rotate an upright umbrella (shaft along +Y from the hand) by rx(-th) about the hand, after tilting it back
    const M = new Matrix4()
      .makeTranslation(hand[0], hand[1], hand[2])
      .multiply(new Matrix4().makeRotationX(-th))
      .multiply(new Matrix4().makeRotationX(UMBRELLA_POSE.tiltBack))
      .multiply(new Matrix4().makeTranslation(-hand[0], -hand[1], -hand[2]));
    b.transform(M);
    part(b, BONE.farmR, REGION.dark, OPT.umbrella);
    limb(b, [[hand[0], hand[1] - 0.1, hand[2], 0.012], [hand[0], hand[1] + 0.86, hand[2], 0.01]], 4, true, true);
    part(b, BONE.farmR, REGION.umbrella, OPT.umbrella);
    const cs = lod === 0 ? 8 : lod === 1 ? 8 : 6;
    const top: V3 = [hand[0], hand[1] + 0.84, hand[2]];
    const R = 0.52;
    // canopy: shallow cone with a scalloped rim, double-sided by two fans
    const ringY = top[1] - 0.2;
    const c0 = b.vert(top[0], top[1], top[2], 0, 1, 0);
    const first = b.count;
    for (let k = 0; k <= cs; k++) {
      const a = (k / cs) * Math.PI * 2;
      const nx = Math.sin(a) * 0.45, nz = Math.cos(a) * 0.45;
      b.vert(top[0] + Math.sin(a) * R, ringY, top[2] + Math.cos(a) * R, nx, 0.9, nz);
    }
    for (let k = 0; k < cs; k++) b.tri(c0, first + k, first + k + 1);
    const c1 = b.vert(top[0], top[1] - 0.012, top[2], 0, -1, 0);
    const f2 = b.count;
    for (let k = 0; k <= cs; k++) {
      const a = (k / cs) * Math.PI * 2;
      b.vert(top[0] + Math.sin(a) * R, ringY - 0.012, top[2] + Math.cos(a) * R, 0, -1, 0);
    }
    for (let k = 0; k < cs; k++) b.tri(c1, f2 + k + 1, f2 + k);
    b.transform(null);
  }
  return b;
}

// ───────────────────────── accessories ─────────────────────────

/** Dog (medium size, ~0.55 m at the shoulder before scaling), facing -Z, origin between its feet. */
export function buildDog(lod: 0 | 1): GeoBuf {
  const b = new GeoBuf(PATTR);
  const s = lod === 0 ? 8 : 5;
  const by = 0.42; // body centre height
  part(b, BONE.static, REGION.fur);
  b.ellipsoid([0, by, 0.0], [0.13, 0.13, 0.33], s, Math.max(3, s - 3));
  // chest
  b.ellipsoid([0, by + 0.02, -0.2], [0.12, 0.14, 0.14], s, Math.max(3, s - 3));
  // head + snout + ears (head bone pivots at the neck)
  b.set('aInfo', BONE.dogHead, REGION.fur, -1).set('aPivot', 0, by + 0.12, -0.3, 0);
  b.ellipsoid([0, by + 0.24, -0.4], [0.075, 0.08, 0.09], s, Math.max(3, s - 3));
  b.set('aInfo', BONE.dogHead, REGION.fur2, -1);
  b.ellipsoid([0, by + 0.2, -0.5], [0.04, 0.04, 0.07], Math.max(4, s - 2), 3);
  b.box(0, by + 0.21, -0.565, 0.03, 0.025, 0.02);
  for (const x of [-0.05, 0.05]) b.box(x, by + 0.31, -0.38, 0.03, 0.08, 0.04);
  // neck
  b.set('aInfo', BONE.static, REGION.fur, -1).set('aPivot', 0, 0, 0, 0);
  limb(b, [[0, by + 0.06, -0.24, 0.07], [0, by + 0.2, -0.36, 0.06]], s, false, false);
  // collar
  b.set('aInfo', BONE.static, REGION.accent, -1);
  limb(b, [[0, by + 0.16, -0.33, 0.068], [0, by + 0.19, -0.35, 0.068]], s, false, false);
  // tail
  b.set('aInfo', BONE.tail, REGION.fur, -1).set('aPivot', 0, by + 0.06, 0.3, 0);
  limb(b, [[0, by + 0.06, 0.3, 0.025], [0, by + 0.2, 0.46, 0.015]], 4, false, true);
  // legs: bones 14..17, pivots at the shoulders / hips
  const legs: [number, number, number][] = [[BONE.legFL, -0.07, -0.2], [BONE.legFR, 0.07, -0.2], [BONE.legRL, -0.07, 0.24], [BONE.legRR, 0.07, 0.24]];
  for (const [bone, x, z] of legs) {
    b.set('aInfo', bone, REGION.fur, -1).set('aPivot', x, by, z, 0);
    limb(b, [[x, by, z, 0.04], [x, by * 0.45, z + 0.01, 0.028], [x, 0.03, z - 0.01, 0.024]], Math.max(4, s - 3), false, true);
    b.set('aInfo', bone, REGION.fur2, -1);
    b.box(x, 0.02, z - 0.03, 0.045, 0.04, 0.07);
  }
  // leash (from the collar back towards the walker's left hand: the walker is beside and behind the dog)
  if (lod === 0) {
    b.set('aInfo', BONE.static, REGION.dark, -1).set('aPivot', 0, 0, 0, 0);
    limb(b, [[0, by + 0.18, -0.34, 0.006], [0.25, 0.75, 0.25, 0.006], [0.42, 0.86, 0.62, 0.006]], 3, false, false);
  }
  return b;
}

/** Pram pushed in front of the walker; origin between the rear wheels, handle at z = +0.38 (towards the walker). */
export function buildPram(): GeoBuf {
  const b = new GeoBuf(PATTR);
  // wheels
  for (const [z, r] of [[-0.42, 0.13], [0.22, 0.15]] as [number, number][])
    for (const x of [-0.24, 0.24]) {
      b.set('aInfo', BONE.wheel, REGION.dark, -1).set('aPivot', x, r, z, r);
      b.cylX(x, r, z, r, 0.025, 10, true);
    }
  b.set('aInfo', BONE.static, REGION.metal, -1).set('aPivot', 0, 0, 0, 0);
  limb(b, [[-0.24, 0.15, 0.22, 0.012], [-0.2, 0.55, -0.05, 0.012], [-0.24, 0.13, -0.42, 0.012]], 4, false, false);
  limb(b, [[0.24, 0.15, 0.22, 0.012], [0.2, 0.55, -0.05, 0.012], [0.24, 0.13, -0.42, 0.012]], 4, false, false);
  limb(b, [[-0.2, 0.55, -0.05, 0.012], [-0.22, 1.0, 0.38, 0.013]], 4, false, false);
  limb(b, [[0.2, 0.55, -0.05, 0.012], [0.22, 1.0, 0.38, 0.013]], 4, false, false);
  b.set('aInfo', BONE.static, REGION.dark, -1);
  limb(b, [[-0.25, 1.0, 0.38, 0.018], [0.25, 1.0, 0.38, 0.018]], 5, true, true);
  // basket (carrycot) and hood
  b.set('aInfo', BONE.static, REGION.fabric, -1);
  b.tube([{ c: [0, 0.55, -0.32], rx: 0.2, rz: 0.06 }, { c: [0, 0.6, -0.1], rx: 0.22, rz: 0.17 }, { c: [0, 0.6, 0.15], rx: 0.21, rz: 0.15 }], 8, true, true);
  b.transform(new Matrix4().makeTranslation(0, 0.66, 0.12).multiply(new Matrix4().makeRotationX(-0.4)));
  b.ellipsoid([0, 0, 0], [0.22, 0.22, 0.2], 8, 4, 0, Math.PI / 2);
  b.transform(null);
  return b;
}

/** Wheelchair; origin on the ground under the seat. Occupant sits at y = 0.5, pusher's handles at z = +0.45. */
export function buildWheelchair(): GeoBuf {
  const b = new GeoBuf(PATTR);
  for (const x of [-0.31, 0.31]) {
    b.set('aInfo', BONE.wheel, REGION.dark, -1).set('aPivot', x, 0.3, 0.12, 0.3);
    b.cylX(x, 0.3, 0.12, 0.3, 0.018, 16, false);
    b.set('aInfo', BONE.wheel, REGION.metal, -1);
    b.cylX(x * 1.04, 0.3, 0.12, 0.26, 0.004, 16, true);
  }
  for (const x of [-0.22, 0.22]) {
    b.set('aInfo', BONE.wheel, REGION.dark, -1).set('aPivot', x, 0.07, -0.38, 0.07);
    b.cylX(x, 0.07, -0.38, 0.07, 0.015, 8, true);
  }
  b.set('aInfo', BONE.static, REGION.metal, -1).set('aPivot', 0, 0, 0, 0);
  for (const x of [-0.24, 0.24]) {
    limb(b, [[x, 0.48, -0.25, 0.012], [x, 0.48, 0.2, 0.012], [x, 0.98, 0.3, 0.012], [x, 1.0, 0.45, 0.014]], 4, false, true);
    limb(b, [[x, 0.48, -0.25, 0.012], [x, 0.14, -0.38, 0.012]], 4, false, false);
    limb(b, [[x, 0.1, -0.45, 0.01], [x * 0.6, 0.1, -0.5, 0.01]], 4, false, false);
  }
  b.set('aInfo', BONE.static, REGION.fabric, -1);
  b.box(0, 0.49, -0.02, 0.44, 0.04, 0.42);
  b.transform(new Matrix4().makeTranslation(0, 0.75, 0.22).multiply(new Matrix4().makeRotationX(-0.12)));
  b.box(0, 0, 0, 0.44, 0.48, 0.03);
  b.transform(null);
  b.box(0, 0.09, -0.5, 0.36, 0.015, 0.12);
  return b;
}

/** Trolley suitcase pulled behind the walker's right hand. Origin under its wheels; handle top towards -Z. */
export function buildSuitcase(): GeoBuf {
  const b = new GeoBuf(PATTR);
  // the case is tilted ~35° when pulled: build upright then rotate about the wheels
  const M = new Matrix4().makeRotationX(-0.6);
  b.transform(M);
  b.set('aInfo', BONE.static, REGION.accent, -1).set('aPivot', 0, 0, 0, 0);
  b.box(0, 0.36, 0.0, 0.4, 0.62, 0.24);
  b.set('aInfo', BONE.static, REGION.dark, -1);
  limb(b, [[-0.08, 0.66, 0.1, 0.008], [-0.08, 0.98, 0.1, 0.008]], 4, false, false);
  limb(b, [[0.08, 0.66, 0.1, 0.008], [0.08, 0.98, 0.1, 0.008]], 4, false, false);
  limb(b, [[-0.09, 0.98, 0.1, 0.014], [0.09, 0.98, 0.1, 0.014]], 4, true, true);
  b.transform(null);
  for (const x of [-0.16, 0.16]) {
    b.set('aInfo', BONE.wheel, REGION.dark, -1).set('aPivot', x, 0.035, 0.0, 0.035);
    b.cylX(x, 0.035, 0.0, 0.035, 0.015, 6, true);
  }
  return b;
}

export interface PedGeometries {
  human: BufferGeometry[]; // lod 0..2
  dog: BufferGeometry[]; // lod 0..1
  pram: BufferGeometry;
  wheelchair: BufferGeometry;
  suitcase: BufferGeometry;
}

export function buildPedGeometries(): PedGeometries {
  return {
    human: [buildHuman(0).build(), buildHuman(1).build(), buildHuman(2).build()],
    dog: [buildDog(0).build(), buildDog(1).build()],
    pram: buildPram().build(),
    wheelchair: buildWheelchair().build(),
    suitcase: buildSuitcase().build(),
  };
}

/**
 * Figure poses computed on the CPU once per figure per frame (a few dozen flops), written into the figure data
 * texture; the vertex shader only applies the joint rotations (pedMat.ts). Angles in radians:
 *   hip / shoulder flexion > 0 swings the limb forward (-Z), knee flexion bends the shin back, elbow flexion lifts the
 *   forearm forward, foot > 0 lifts the toes (absolute foot pitch), lean > 0 bends the torso forward, headN > 0 looks
 *   down, headT turns the head left, ab* abduct the arms (left arm negative = outward).
 *
 * Figure texels (FIG_TEXELS = 8):
 *   t0 hipL kneeL footL hipR | t1 kneeR footR shL elL | t2 abL shR elR abR | t3 lean twist headN headT
 *   t4 swayX pelvY pelvZ headScale | t5 hS wS opts mode + 16 * gest | t6 skin hair top bottom | t7 shoes accent outer lowerLeg
 * Accessories (dog / rolling objects) use t0 = (phase or distance, speed, seed, 0) and t5, t6, t7.
 */
import { BIKE, SCOOTER } from './vehicleGeo.ts';
import { JOINT, UMBRELLA_POSE } from './pedGeo.ts';
import { FIG_TEXELS, GEST, MODE } from './pedMat.ts';

export { FIG_TEXELS };
const TAU = Math.PI * 2;
const { thigh: T, shin: S, hipY: HIP_Y } = JOINT;

const g1 = (x: number, m: number, w: number) => {
  const d = (x - m) / w;
  return Math.exp(-d * d);
};
const fract = (x: number) => x - Math.floor(x);
const legH = (h: number, k: number) => T * Math.cos(h) + S * Math.cos(h - k);
const gaitKnee = (p: number, amp: number) => amp * (0.2 * g1(p, 0.12, 0.08) + 1.05 * g1(p, 0.71, 0.12)) + 0.04;
const gaitFoot = (p: number, amp: number) => amp * (0.2 * (g1(p, 0, 0.05) + g1(p, 1, 0.05)) - 0.38 * g1(p, 0.6, 0.06) + 0.1 * g1(p, 0.86, 0.07));
const runKnee = (p: number) => 0.55 * g1(p, 0.15, 0.09) + 1.8 * g1(p, 0.66, 0.14) + 0.15;

const ikOut = { h: 0, k: 0 };
/** two-bone IK in the sagittal plane (y, z) → hip flexion, knee flexion */
function ik(hy: number, hz: number, ay: number, az: number): typeof ikOut {
  const dy = ay - hy, dz = az - hz;
  const L = Math.min(T + S - 0.002, Math.max(0.3, Math.hypot(dy, dz)));
  const hD = Math.atan2(-dz, -dy);
  const beta = Math.acos(Math.max(-1, Math.min(1, (T * T + L * L - S * S) / (2 * T * L))));
  const knee = Math.PI - Math.acos(Math.max(-1, Math.min(1, (T * T + S * S - L * L) / (2 * T * S))));
  ikOut.h = hD + beta;
  ikOut.k = knee;
  return ikOut;
}

export interface FigureIn {
  /** gait cycle fraction (walk / run), crank revolutions (cycle), distance (wheelchair) */
  phase: number;
  speed: number;
  mode: number;
  gest: number;
  opts: number;
  hS: number;
  wS: number;
  /** sit: seat height above the instance origin (m) */
  extra: number;
  /** seconds, already offset per figure */
  t: number;
  skin: number; hair: number; top: number; bottom: number; shoes: number; accent: number; outer: number; lowerLeg: number;
}

export function writeFigurePose(d: Float32Array, inst: number, f: FigureIn): void {
  const o = inst * FIG_TEXELS * 4;
  const hS = Math.max(0.2, f.hS);
  const vm = f.speed / hS;
  const tt = f.t;
  const mode = f.mode, gest = f.gest;
  let hipL = 0, hipR = 0, kneeL = 0.04, kneeR = 0.04, footL = 0, footR = 0;
  let shL = 0.03, shR = 0.03, elL = 0.16, elR = 0.16, abL = -0.06, abR = 0.06;
  let lean = 0.03, twist = 0, swayX = 0, pelvZ = 0, headN = 0, headT = 0, lift = 0, pelvY = 0;
  let ground = true;
  const ph = f.phase;
  if (mode === MODE.walk || mode === MODE.stumble) {
    const amp = Math.min(1, vm / 0.8);
    const cyc = 2 * (0.42 + 0.26 * Math.min(vm, 2));
    const A = Math.min(0.5, 0.3 * cyc) * amp;
    const pL = fract(ph), pR = fract(ph + 0.5);
    hipL = A * Math.cos(TAU * pL) + 0.02;
    hipR = A * Math.cos(TAU * pR) + 0.02;
    kneeL = gaitKnee(pL, amp);
    kneeR = gaitKnee(pR, amp);
    footL = gaitFoot(pL, amp);
    footR = gaitFoot(pR, amp);
    const armA = 0.55 + 0.45 * amp;
    shL = -0.85 * armA * (hipL - 0.02) + 0.02;
    shR = -0.85 * armA * (hipR - 0.02) + 0.02;
    elL = 0.2 + 0.45 * Math.max(shL, 0);
    elR = 0.2 + 0.45 * Math.max(shR, 0);
    twist = 0.07 * amp * Math.cos(TAU * ph);
    swayX = -0.02 * amp * Math.sin(TAU * ph);
    lean = 0.035 + 0.025 * Math.min(vm, 2);
    headT = 0.25 * Math.sin(tt * 0.13) * smooth(0.75, 1, Math.sin(tt * 0.071 + 1.3)) * (1 - amp * 0.5);
    if (mode === MODE.stumble) {
      shL = 1.5 + 0.4 * Math.sin(tt * 9); shR = 1.3 + 0.4 * Math.sin(tt * 8.3); elL = 0.5; elR = 0.4; abL = -0.6; abR = 0.6;
      lean = 0.25 + 0.15 * Math.sin(tt * 5); headN = -0.2;
    }
  } else if (mode === MODE.run) {
    const pL = fract(ph), pR = fract(ph + 0.5);
    hipL = 0.55 * Math.cos(TAU * pL) + 0.15;
    hipR = 0.55 * Math.cos(TAU * pR) + 0.15;
    kneeL = runKnee(pL);
    kneeR = runKnee(pR);
    footL = 0.15 * g1(pL, 0, 0.08) - 0.5 * g1(pL, 0.45, 0.08);
    footR = 0.15 * g1(pR, 0, 0.08) - 0.5 * g1(pR, 0.45, 0.08);
    shL = -0.75 * (hipL - 0.15) + 0.1;
    shR = -0.75 * (hipR - 0.15) + 0.1;
    elL = 1.45; elR = 1.45; abL = -0.12; abR = 0.12;
    twist = 0.12 * Math.cos(TAU * ph);
    lean = 0.18;
    lift = 0.055 * Math.max(0, Math.sin(TAU * 2 * ph - 0.9));
    headN = -0.1;
  } else if (mode === MODE.idle) {
    const w = Math.sin(tt * 0.42) + 0.5 * Math.sin(tt * 0.153 + 2);
    const wl = Math.max(0, Math.min(1, w)), wr = Math.max(0, Math.min(1, -w));
    kneeL = 0.04 + 0.16 * wl; hipL = 0.08 * wl;
    kneeR = 0.04 + 0.16 * wr; hipR = 0.08 * wr;
    swayX = 0.032 * Math.max(-1, Math.min(1, w));
    shL = 0.03 + 0.03 * Math.sin(tt * 0.31); shR = 0.03 + 0.03 * Math.sin(tt * 0.29 + 1);
    elL = 0.16 + 0.06 * Math.sin(tt * 0.23); elR = 0.16 + 0.06 * Math.sin(tt * 0.27);
    headT = 0.55 * Math.sin(tt * 0.19) * smooth(0.2, 0.9, Math.sin(tt * 0.083 + 0.7));
    headN = 0.06 * Math.sin(tt * 0.11);
    lean = 0.02;
  } else if (mode === MODE.sit || mode === MODE.wheelchair) {
    ground = false;
    hipL = 1.48; hipR = 1.42; kneeL = 1.42; kneeR = 1.5;
    pelvY = f.extra / hS + 0.075 - HIP_Y;
    shL = 0.38; shR = 0.4; elL = 0.95; elR = 0.9; abL = -0.14; abR = 0.14;
    lean = -0.06;
    headT = 0.5 * Math.sin(tt * 0.17) * smooth(0.3, 0.95, Math.sin(tt * 0.07 + 0.4));
    headN = 0.12 + 0.08 * Math.sin(tt * 0.13);
    if (mode === MODE.wheelchair) {
      shL = 0.05 + 0.3 * Math.sin(ph * 1.4); shR = shL; elL = 0.75; elR = 0.75; abL = -0.3; abR = 0.3; lean = 0.05; headN = 0;
    }
  } else if (mode === MODE.cycle) {
    ground = false;
    const hy = (BIKE.saddleY + 0.06) / hS, hz = (BIKE.saddleZ - 0.02) / hS;
    pelvY = hy - HIP_Y;
    pelvZ = hz;
    const c = TAU * ph;
    const r = BIKE.crank;
    let a = ik(hy, hz, (BIKE.crankY - r * Math.cos(c) + 0.075) / hS, (BIKE.crankZ - r * Math.sin(c) + 0.02) / hS);
    hipL = a.h; kneeL = a.k;
    a = ik(hy, hz, (BIKE.crankY + r * Math.cos(c) + 0.075) / hS, (BIKE.crankZ + r * Math.sin(c) + 0.02) / hS);
    hipR = a.h; kneeR = a.k;
    footL = -0.15 + 0.15 * Math.sin(c); footR = -0.15 - 0.15 * Math.sin(c);
    lean = 0.42; shL = 1.05; shR = 1.05; elL = 0.45; elR = 0.45; abL = -0.13; abR = 0.13; headN = -0.3;
    twist = 0.03 * Math.sin(c);
  } else if (mode === MODE.scooter) {
    hipL = 0.1; kneeL = 0.1; hipR = -0.14; kneeR = 0.08;
    lift = SCOOTER.deckY / hS + 0.03;
    shL = 0.82; shR = 0.82; elL = 0.5; elR = 0.5; abL = -0.12; abR = 0.12; lean = 0.08;
  }
  if (gest & GEST.elder) { lean += 0.17; kneeL += 0.07; kneeR += 0.07; headN -= 0.12; }
  if (gest & GEST.push) { shL = 0.7; shR = 0.7; elL = 0.3; elR = 0.3; abL = -0.1; abR = 0.1; lean += 0.05; }
  if (gest & GEST.leash) { shL = 0.42 + 0.06 * Math.sin(tt * 1.3); elL = 0.3; abL = -0.18; }
  if (gest & GEST.suitcase) { shR = -0.4; elR = 0.08; abR = 0.14; }
  if (gest & GEST.pole) { shR = 2.8; elR = 0.25; abR = 0.22; }
  if (gest & GEST.phone) { shR = 0.5; elR = 1.85; abR = 0.18; headN = Math.max(headN, 0) + 0.38; headT *= 0.2; }
  if (gest & GEST.umbrella) { shR = UMBRELLA_POSE.shoulder; elR = UMBRELLA_POSE.elbow; abR = 0; }
  if (ground) pelvY = Math.max(legH(hipL, kneeL), legH(hipR, kneeR)) - (T + S) + lift;
  else pelvY += lift;
  const hd = Math.min(1.35, Math.max(0.92, Math.pow(hS, -0.55)));
  d[o] = hipL; d[o + 1] = kneeL; d[o + 2] = footL; d[o + 3] = hipR;
  d[o + 4] = kneeR; d[o + 5] = footR; d[o + 6] = shL; d[o + 7] = elL;
  d[o + 8] = abL; d[o + 9] = shR; d[o + 10] = elR; d[o + 11] = abR;
  d[o + 12] = lean; d[o + 13] = twist; d[o + 14] = headN; d[o + 15] = headT;
  d[o + 16] = swayX; d[o + 17] = pelvY; d[o + 18] = pelvZ; d[o + 19] = hd;
  writeCommon(d, o, f, hS);
}

function writeCommon(d: Float32Array, o: number, f: FigureIn, hS: number): void {
  d[o + 20] = hS; d[o + 21] = f.wS; d[o + 22] = f.opts; d[o + 23] = f.mode + 16 * f.gest;
  d[o + 24] = f.skin & 0xffffff; d[o + 25] = f.hair & 0xffffff; d[o + 26] = f.top & 0xffffff; d[o + 27] = f.bottom & 0xffffff;
  d[o + 28] = f.shoes & 0xffffff; d[o + 29] = f.accent & 0xffffff; d[o + 30] = f.outer & 0xffffff; d[o + 31] = f.lowerLeg & 0xffffff;
}

/** Dog / rolling object: phase (dog) or distance (wheels), speed, seed; colours in the usual slots. */
export function writeAccessory(d: Float32Array, inst: number, mode: number, phase: number, speed: number, seed: number, scale: number, c1: number, c2: number, c3: number, accent: number): void {
  const o = inst * FIG_TEXELS * 4;
  d[o] = phase; d[o + 1] = speed; d[o + 2] = seed; d[o + 3] = 0;
  d[o + 20] = scale; d[o + 21] = 1; d[o + 22] = 0; d[o + 23] = mode;
  d[o + 24] = c1; d[o + 25] = c2; d[o + 26] = c3; d[o + 27] = 0;
  d[o + 28] = 0; d[o + 29] = accent; d[o + 30] = 0; d[o + 31] = 0;
}

function smooth(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

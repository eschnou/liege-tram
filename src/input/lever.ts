/**
 * Master controller (combined traction/brake lever). Pure logic, no DOM.
 * The lever stays where it is put. A held direction moves it at `rate` per second; crossing coast (0)
 * from either side pauses for `detent` seconds as long as the key stays held (a physical detent).
 */
export interface LeverParams {
  /** Lever travel in units/s for a fully held key (1 unit = full travel from coast). */
  rate: number;
  /** Seconds of pause at the coast detent when crossing it. */
  detent: number;
}

export interface LeverState {
  pos: number;
  detentLeft: number;
  detentDir: number;
}

export const DEFAULT_LEVER: LeverParams = { rate: 0.8, detent: 0.3 };

export function createLever(pos = 0): LeverState {
  return { pos, detentLeft: 0, detentDir: 0 };
}

const clamp1 = (x: number) => (x > 1 ? 1 : x < -1 ? -1 : x);

/** Move by a held direction `dir` (-1..1) for `dt` seconds. */
export function stepLever(l: LeverState, dir: number, dt: number, p: LeverParams = DEFAULT_LEVER): void {
  if (dir === 0 || dt <= 0) {
    if (dir === 0) l.detentLeft = 0;
    return;
  }
  const sgn = Math.sign(dir);
  if (l.detentLeft > 0 && l.detentDir !== sgn) l.detentLeft = 0;
  let remaining = dt;
  if (l.detentLeft > 0) {
    const used = Math.min(l.detentLeft, remaining);
    l.detentLeft -= used;
    remaining -= used;
    if (l.detentLeft > 0) return;
    l.pos = 0;
  }
  const speed = p.rate * Math.abs(dir);
  const next = l.pos + sgn * speed * remaining;
  if (l.pos !== 0 && Math.sign(l.pos) !== sgn && Math.sign(next) !== Math.sign(l.pos)) {
    // Reached coast from the far side: stop there and start the detent.
    const overshoot = Math.abs(next) / speed;
    l.pos = 0;
    l.detentLeft = p.detent;
    l.detentDir = sgn;
    if (overshoot > 0) stepLever(l, dir, overshoot, p);
    return;
  }
  l.pos = clamp1(next);
}

/** Follow an absolute target (trigger, VR hand) at `slew` units/s. */
export function slewLever(l: LeverState, target: number, dt: number, slew: number): void {
  l.detentLeft = 0;
  const t = clamp1(target);
  const maxStep = slew * dt;
  const d = t - l.pos;
  l.pos = Math.abs(d) <= maxStep ? t : l.pos + Math.sign(d) * maxStep;
}

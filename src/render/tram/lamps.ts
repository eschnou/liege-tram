/**
 * Lamp ids (index into the per-instance `uLamp` uniform array). Left/right are tram-frame sides
 * (tram faces −z, left = −x). End 0 = front cab (C1), end 1 = rear cab (C2).
 */
export const LAMP = {
  head: (end: number, right: number) => end * 8 + right, // dipped / DRL
  strip: (end: number) => end * 8 + 2, // LED corner lines (white position light at the leading end, red at the trailing end)
  ind: (end: number, right: number) => end * 8 + 3 + right,
  main: (end: number, right: number) => end * 8 + 5 + right,
  /** red tail dots at the top of the lamp clusters (both sides) */
  tail: (end: number) => end * 8 + 7,
  doorBtn: (right: number) => 16 + right,
  doorWarn: (right: number) => 18 + right,
  sideInd: (right: number) => 22 + right,
  saloon: 20,
  cabDome: 21,
  /** cab panel lamps 24..47 */
  panel: (k: number) => 24 + k,
  mirror(id: number): number {
    if (id < 16) {
      const e = Math.floor(id / 8), k = id % 8;
      const sw: Record<number, number> = { 0: 1, 1: 0, 3: 4, 4: 3, 5: 6, 6: 5 };
      return e * 8 + (sw[k] ?? k);
    }
    if (id === 16 || id === 18 || id === 22) return id + 1;
    if (id === 17 || id === 19 || id === 23) return id - 1;
    return id;
  },
};

/** Cab panel lamp slots. */
export const PANEL = {
  doorL: 0,
  doorR: 1,
  doorClose: 2,
  bell: 3,
  sand: 4,
  pantoUp: 5,
  headlights: 6,
  wiper: 7,
  indL: 8,
  indR: 9,
  hazard: 10,
  saloon: 11,
  cab: 12,
  trackBrake: 13,
  horn: 14,
  emergency: 15,
  fault: 16,
  doorsOk: 17,
  line: 18,
  vigilance: 19,
  battery: 20,
  parkBrake: 21,
  stopReq: 22,
  reverser: 23,
} as const;

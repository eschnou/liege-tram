import type { Xing } from './network.ts';
import type { PlatformRT } from './platform.ts';
import type { BusStop } from '../traffic/types.ts';

/** Pedestrian kinds (values of `PedestrianBuffers.kind`). */
export const PedKind = {
  Adult: 0,
  Child: 1,
  Elderly: 2,
  Jogger: 3,
  DogWalker: 4,
  Pram: 5,
  Wheelchair: 6,
  Suitcase: 7,
  Student: 8,
} as const;
export type PedKind = (typeof PedKind)[keyof typeof PedKind];

/** Values of `PedestrianBuffers.state`. */
export const PedState = {
  Walking: 0,
  Waiting: 1,
  Boarding: 2,
  Running: 3,
  Crossing: 4,
  Idle: 5,
  Alighting: 6,
  Stumbling: 7,
} as const;
export type PedState = (typeof PedState)[keyof typeof PedState];

export const PedFlag = {
  Umbrella: 1,
  Phone: 2,
  Headphones: 4,
  Bag: 8,
  /** carries on a private trip (no group) */
  Alone: 16,
} as const;

export const PATH_CAP = 56;

export const Purpose = { Wander: 0, Platform: 1, BusStop: 2, Shop: 3, Park: 4, Leave: 5, Alight: 6 } as const;

export class Ped {
  id = 0;
  active = false;
  kind = 0;
  seed = 0;
  state = 0;
  flags = 0;
  x = 0;
  z = 0;
  yaw = 0;
  px = 0;
  pz = 0;
  pyaw = 0;
  speed = 0;
  vmax = 1.4;
  phase = 0;
  // graph motion
  edge = -1;
  dir = 1;
  s = 0;
  lat = 0;
  readonly path = new Int32Array(PATH_CAP);
  pn = 0;
  pi = 0;
  // free motion
  free = false;
  fx = 0;
  fz = 0;
  // behaviour
  purpose = 0;
  timer = 0;
  destNode = -1;
  spotX = 0;
  spotZ = 0;
  hasSpot = false;
  platform: PlatformRT | null = null;
  stop: BusStop | null = null;
  leader: Ped | null = null;
  leaderId = 0;
  along = 0;
  side = 0;
  daring = 0;
  attention = 1;
  hurry = 1;
  // crossing
  xing: Xing | null = null;
  xingChain = -1;
  chainEdge = -1;
  committed = false;
  waitSince = 0;
  // evade / react
  evading = false;
  ex = 0;
  ez = 0;
  reactUntil = 0;
  hitUntil = 0;
  // passengers
  boardAt = 0;
  doorX = 0;
  doorZ = 0;
  boarding = false;
  boardEx: import('./platform.ts').Exchange | null = null;
  /** virtual: counted but not simulated (budget) */
  ride = 0;
  born = 0;
  stuck = 0;
  /** scripted walker (tests / dev): removed on arrival */
  script = false;

  copyPrev(): void {
    this.px = this.x;
    this.pz = this.z;
    this.pyaw = this.yaw;
  }
}

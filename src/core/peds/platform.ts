import type { PlatformInfo } from './network.ts';
import type { Ped } from './ped.ts';

export interface Exchange {
  tramIndex: number;
  startT: number;
  duration: number;
  alight: number;
  board: number;
  alightSpawned: number;
  boardersAssigned: number;
  boarded: number;
  boardedVirtual: number;
  boarders: Ped[];
  /** door positions (x,z) */
  doors: Float64Array;
  nDoors: number;
  done: boolean;
  runnersDone: boolean;
  finishedAt: number;
  /** the platform left the simulated disc during the exchange (people there are not simulated) */
  partial: boolean;
}

/** Runtime state of one platform (one side of one track at a station). */
export class PlatformRT {
  readonly info: PlatformInfo;
  readonly waiting: Ped[] = [];
  active = false;
  nextArrival = 0;
  lastDepart = -200;
  exchange: Exchange | null = null;
  /** visits completed: boarding counts reported to tests */
  readonly visits: { alight: number; board: number; boarded: number; alightSpawned: number; time: number; tramId: string; partial: boolean }[] = [];
  key: string;
  stopIndex = -1;
  importance = 1;
  constructor(info: PlatformInfo) {
    this.info = info;
    this.key = info.trackId + '|' + info.stationId;
  }
}

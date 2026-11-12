import type { TramControlState } from '../contracts.ts';

/** Cold-and-dark cab: everything off, master at coast, reverser neutral, dead-man NOT held. */
export function defaultControls(): TramControlState {
  return {
    master: 0,
    emergency: false,
    deadman: false,
    reverser: 0,
    pantographUp: false,
    bell: false,
    horn: false,
    sand: false,
    trackBrake: false,
    doorRelease: 'none',
    doorClose: false,
    wiper: 0,
    headlights: 0,
    indicators: 0,
    cabLight: false,
    saloonLights: false,
  };
}

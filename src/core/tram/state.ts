import type { ModulePose, TramSpec, TramState } from '../contracts.ts';

/** Allocates a fully populated `TramState`. The tram mutates it in place every step; never replace its arrays. */
export function createTramState(spec: TramSpec, trackId: string): TramState {
  const modules: ModulePose[] = spec.moduleLengths.map(() => ({ pos: [0, 0, 0], yaw: 0, pitch: 0, roll: 0 }));
  return {
    trackId,
    s: 0,
    v: 0,
    a: 0,
    jerk: 0,
    tractionForce: 0,
    brakeForce: 0,
    motorLoad: 0,
    motorSpeed: 0,
    slip: 0,
    squeal: 0,
    lineVoltage: 0,
    pantograph: 0,
    powerSource: 'battery',
    battery: 1,
    holdingBrake: true,
    indicatorLit: false,
    sanding: false,
    trackBrakeApplied: false,
    emergencyApplied: false,
    vigilance: 0,
    doorsLeft: { phase: 'closed', open: 0 },
    doorsRight: { phase: 'closed', open: 0 },
    doorsLocked: true,
    modules,
    bogies: spec.bogieOffsets.map(() => 0),
    sway: 0,
    passengers: 0,
    odometer: 0,
  };
}

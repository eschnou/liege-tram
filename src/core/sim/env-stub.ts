import type { EnvState } from '../contracts.ts';

/** Minimal environment contract the simulation needs. The real `Environment` class satisfies it. */
export interface EnvLike {
  state: EnvState;
  step(dt: number): void;
}

/** A frozen clear-weather environment (tests, headless runs). */
export function createStubEnv(over: Partial<EnvState> = {}): EnvLike {
  const state: EnvState = {
    timeOfDay: 12,
    dayOfYear: 172,
    sunDir: [0.3, 0.8, 0.5],
    moonDir: [0, -1, 0],
    sunElevation: 0.9,
    moonPhase: 0.5,
    weather: 'clear',
    daylight: 1,
    cloudCover: 0.1,
    rain: 0,
    snow: 0,
    fog: 0,
    snowCover: 0,
    wetness: 0,
    wind: [0, 0],
    lightning: 0,
    streetLights: false,
    windowsLit: 0,
    adhesion: 1,
    ...over,
  };
  return {
    state,
    step(dt: number) {
      state.timeOfDay = (state.timeOfDay + dt / 3600) % 24;
    },
  };
}

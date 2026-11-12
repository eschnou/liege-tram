/**
 * Blends any number of input sources into the single TramControlState. Pure logic, no DOM.
 */
import type { TramControlState } from '../core/contracts.ts';
import { createLever, DEFAULT_LEVER, slewLever, stepLever, type LeverParams, type LeverState } from './lever.ts';
import type { Assists, ControlCommand, SourceFrame } from './types.ts';

export function createSourceFrame(): SourceFrame {
  return {
    lever: 0,
    leverRate: 0,
    leverTarget: null,
    leverSlew: 4,
    deadman: false,
    bell: false,
    horn: false,
    sand: false,
    doorClose: false,
    commands: [],
    set: {},
    actions: [],
  };
}

/** Clear everything a source writes (keeps the `lever` feedback value). */
export function resetSourceFrame(f: SourceFrame): void {
  f.leverRate = 0;
  f.leverTarget = null;
  f.leverSlew = 4;
  f.deadman = f.bell = f.horn = f.sand = f.doorClose = false;
  f.commands.length = 0;
  f.actions.length = 0;
  for (const k in f.set) delete (f.set as Record<string, unknown>)[k];
}

export function defaultAssists(): Assists {
  return { autoDeadman: false, autoStart: true, autoPantograph: true, simplifiedDoors: false };
}

export function coldControls(c: TramControlState): TramControlState {
  c.master = 0;
  c.emergency = false;
  c.deadman = false;
  c.reverser = 0;
  c.pantographUp = false;
  c.bell = c.horn = c.sand = false;
  c.trackBrake = false;
  c.doorRelease = 'none';
  c.doorClose = false;
  c.wiper = 0;
  c.headlights = 0;
  c.indicators = 0;
  c.cabLight = false;
  c.saloonLights = false;
  return c;
}

export interface Mixer {
  readonly state: TramControlState;
  readonly lever: LeverState;
  readonly assists: Assists;
  /** Overhead wire at/ahead of the pantograph, for the `autoPantograph` assist (undefined = unknown). */
  setCatenary(hasCatenary: boolean | undefined): void;
  /** Prepare a frame for a source: clears it and publishes the current lever. */
  prepare(f: SourceFrame): void;
  /** Combine the (already filled) frames and advance. Drains each frame's `commands`. */
  update(dt: number, frames: readonly SourceFrame[]): TramControlState;
  apply(cmd: ControlCommand): void;
  applyAssists(): void;
  reset(): void;
}

export function createMixer(assists: Assists = defaultAssists(), params: LeverParams = DEFAULT_LEVER): Mixer {
  const state = coldControls({} as TramControlState);
  const lever = createLever();
  let prevDoorClose = false;
  let catenary: boolean | undefined;

  const hasRelease = (side: 'left' | 'right') => state.doorRelease === side || state.doorRelease === 'both';
  const setRelease = (l: boolean, r: boolean) => {
    state.doorRelease = l && r ? 'both' : l ? 'left' : r ? 'right' : 'none';
  };

  function apply(cmd: ControlCommand): void {
    switch (cmd) {
      case 'leverCoast':
        lever.pos = 0;
        lever.detentLeft = 0;
        break;
      case 'leverFullBrake':
        lever.pos = -1;
        lever.detentLeft = 0;
        break;
      case 'reverserUp':
        state.reverser = state.reverser === -1 ? 0 : 1;
        break;
      case 'reverserDown':
        state.reverser = state.reverser === 1 ? 0 : -1;
        break;
      case 'pantographToggle':
        state.pantographUp = !state.pantographUp;
        break;
      case 'doorLeftToggle':
      case 'doorRightToggle': {
        const side = cmd === 'doorLeftToggle' ? 'left' : 'right';
        if (assists.simplifiedDoors) {
          const on = !(hasRelease('left') && hasRelease('right'));
          setRelease(on, on);
        } else if (side === 'left') setRelease(!hasRelease('left'), hasRelease('right'));
        else setRelease(hasRelease('left'), !hasRelease('right'));
        break;
      }
      case 'emergencyToggle':
        state.emergency = !state.emergency;
        if (state.emergency) {
          lever.pos = 0; // traction demand is dropped when the mushroom is hit
          lever.detentLeft = 0;
        }
        break;
      case 'trackBrakeToggle':
        state.trackBrake = !state.trackBrake;
        break;
      case 'wiperCycle':
        state.wiper = ((state.wiper + 1) % 3) as 0 | 1 | 2;
        break;
      case 'headlightsCycle':
        state.headlights = ((state.headlights + 1) % 3) as 0 | 1 | 2;
        break;
      case 'indicatorLeft':
        state.indicators = state.indicators === -1 ? 0 : -1;
        break;
      case 'indicatorRight':
        state.indicators = state.indicators === 1 ? 0 : 1;
        break;
      case 'hazardToggle':
        state.indicators = state.indicators === 2 ? 0 : 2;
        break;
      case 'cabLightToggle':
        state.cabLight = !state.cabLight;
        break;
      case 'saloonLightsToggle':
        state.saloonLights = !state.saloonLights;
        break;
    }
  }

  function applyAssists(): void {
    if (assists.autoStart) {
      // up, unless the auto-pantograph knows there is no wire here
      state.pantographUp = assists.autoPantograph && catenary !== undefined ? catenary : true;
      if (state.reverser === 0) state.reverser = 1;
    }
  }

  function update(dt: number, frames: readonly SourceFrame[]): TramControlState {
    let rate = 0;
    let target: number | null = null;
    let slew = 4;
    let deadman = false, bell = false, horn = false, sand = false, close = false;
    for (const f of frames) {
      rate += f.leverRate;
      if (f.leverTarget !== null) {
        target = f.leverTarget;
        slew = f.leverSlew;
      }
      deadman ||= f.deadman;
      bell ||= f.bell;
      horn ||= f.horn;
      sand ||= f.sand;
      close ||= f.doorClose;
    }
    rate = rate > 1 ? 1 : rate < -1 ? -1 : rate;
    // Lever motion first, then commands, so "coast now" / "full brake" win over a key held in the same frame.
    if (target !== null) slewLever(lever, target, dt, slew);
    else stepLever(lever, rate, dt, params);
    for (const f of frames) {
      for (let i = 0; i < f.commands.length; i++) apply(f.commands[i]);
      f.commands.length = 0;
      const s = f.set as Record<string, unknown>;
      for (const k in s) (state as unknown as Record<string, unknown>)[k] = s[k];
    }
    if (close && !prevDoorClose) state.doorRelease = 'none';
    prevDoorClose = close;

    if (assists.autoPantograph && catenary !== undefined) state.pantographUp = catenary;
    state.master = Math.abs(lever.pos) < 1e-4 ? 0 : lever.pos;
    state.deadman = deadman || assists.autoDeadman;
    state.bell = bell;
    state.horn = horn;
    state.sand = sand;
    state.doorClose = close;
    return state;
  }

  return {
    state,
    lever,
    assists,
    prepare(f) {
      resetSourceFrame(f);
      f.lever = lever.pos;
    },
    update,
    apply,
    applyAssists,
    setCatenary(has) {
      catenary = has;
    },
    reset() {
      coldControls(state);
      lever.pos = 0;
      lever.detentLeft = 0;
      prevDoorClose = false;
      applyAssists();
    },
  };
}

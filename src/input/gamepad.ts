/**
 * Gamepad source (standard mapping). `createGamepadLogic` is pure (testable); `createGamepadSource` polls
 * `navigator.getGamepads()` and handles hot-plug.
 */
import { actionFor, FUNCTIONS, PAD, type FunctionDef } from './bindings.ts';
import type { InputAction, InputSource, SourceFrame } from './types.ts';

export interface PadSnapshot {
  /** Button values 0..1 (index = standard mapping). */
  buttons: ArrayLike<number>;
  axes: ArrayLike<number>;
}

const TRIGGER_DEADZONE = 0.04;
const STICK_DEADZONE = 0.15;
const PRESS = 0.5;
/** Free-look speed at full stick, CSS-pixel-equivalents per second. */
const LOOK_SPEED = 700;
/** Lever follow speed for analogue triggers, units/s. */
const TRIGGER_SLEW = 5;

export interface GamepadLogic {
  process(snap: PadSnapshot | null, dt: number, frame: SourceFrame): void;
  /** Forget edge state (pad unplugged / input disabled). */
  reset(): void;
}

export function createGamepadLogic(defs: readonly FunctionDef[] = FUNCTIONS): GamepadLogic {
  const mapped = defs.filter((d) => d.pad?.button !== undefined);
  const prev = new Array<boolean>(20).fill(false);
  let springBack = false;
  const lookAction = { type: 'look', dx: 0, dy: 0 } as Extract<InputAction, { type: 'look' }>;

  const val = (a: ArrayLike<number>, i: number) => (i < a.length ? a[i] : 0);

  return {
    reset() {
      prev.fill(false);
      springBack = false;
    },
    process(snap, dt, f) {
      if (!snap) return;
      // Analogue lever: RT pulls toward traction, LT toward brake. The lever follows while a trigger is used,
      // springs back to coast when both are released, and is left alone otherwise (keyboard keeps its notch).
      const rt = val(snap.buttons, PAD.RT);
      const lt = val(snap.buttons, PAD.LT);
      const t = (rt > TRIGGER_DEADZONE ? rt : 0) - (lt > TRIGGER_DEADZONE ? lt : 0);
      if (t !== 0) {
        f.leverTarget = t;
        f.leverSlew = TRIGGER_SLEW;
        springBack = true;
      } else if (springBack) {
        if (Math.abs(f.lever) < 1e-3 || f.leverRate !== 0) springBack = false;
        else {
          f.leverTarget = 0;
          f.leverSlew = TRIGGER_SLEW;
        }
      }

      for (const d of mapped) {
        const i = d.pad!.button!;
        const down = val(snap.buttons, i) > PRESS;
        const was = prev[i];
        if (d.hold && down) {
          switch (d.hold) {
            case 'deadman': f.deadman = true; break;
            case 'bell': f.bell = true; break;
            case 'horn': f.horn = true; break;
            case 'sand': f.sand = true; break;
            case 'doorClose': f.doorClose = true; break;
          }
        }
        if (down && !was) {
          if (d.command) f.commands.push(d.command);
          if (d.action) f.actions.push(actionFor(d, ''));
        }
      }
      for (const d of mapped) prev[d.pad!.button!] = val(snap.buttons, d.pad!.button!) > PRESS;

      // Right stick = look.
      let x = val(snap.axes, 2);
      let y = val(snap.axes, 3);
      const m = Math.hypot(x, y);
      if (m > STICK_DEADZONE) {
        const k = ((m - STICK_DEADZONE) / (1 - STICK_DEADZONE)) ** 2 / m;
        x *= k;
        y *= k;
        lookAction.dx = x * LOOK_SPEED * dt;
        lookAction.dy = y * LOOK_SPEED * dt;
        f.actions.push(lookAction);
      }
    },
  };
}

export interface GamepadSource extends InputSource {
  status(): { connected: boolean; name: string };
}

export function createGamepadSource(): GamepadSource {
  const logic = createGamepadLogic();
  let enabled = true;
  let connected = false;
  let name = '';
  let pendingEvents: InputAction[] = [];
  const snap: PadSnapshot = { buttons: [], axes: [] };
  const btn: number[] = new Array(20).fill(0);

  const pick = (): Gamepad | null => {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return null;
    let fallback: Gamepad | null = null;
    for (const g of navigator.getGamepads()) {
      if (!g || !g.connected) continue;
      if (g.mapping === 'standard') return g;
      fallback ??= g;
    }
    return fallback;
  };
  const refresh = () => {
    const g = pick();
    const now = g !== null;
    if (now !== connected || (g && g.id !== name)) {
      connected = now;
      name = g?.id ?? '';
      logic.reset();
      pendingEvents.push({ type: 'gamepad', connected, name: shortName(name) });
    }
  };
  const onChange = () => refresh();
  if (typeof window !== 'undefined') {
    window.addEventListener('gamepadconnected', onChange);
    window.addEventListener('gamepaddisconnected', onChange);
  }

  return {
    id: 'gamepad',
    status: () => ({ connected, name: shortName(name) }),
    update(dt, frame) {
      if (pendingEvents.length) {
        for (const e of pendingEvents) frame.actions.push(e);
        pendingEvents = [];
      }
      if (!enabled) return;
      const g = pick();
      if (!g) return;
      for (let i = 0; i < g.buttons.length && i < btn.length; i++) btn[i] = g.buttons[i].value;
      snap.buttons = btn;
      snap.axes = g.axes;
      logic.process(snap, dt, frame);
    },
    setEnabled(e) {
      enabled = e;
      logic.reset();
    },
    dispose() {
      window.removeEventListener('gamepadconnected', onChange);
      window.removeEventListener('gamepaddisconnected', onChange);
    },
  };
}

/** "Xbox 360 Controller (STANDARD GAMEPAD Vendor: 045e Product: 028e)" → "Xbox 360 Controller". */
function shortName(id: string): string {
  return id.replace(/\s*\(.*$/, '').trim() || id;
}

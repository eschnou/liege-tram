/**
 * Keyboard source. `createKeyboardLogic` is pure (testable); `createKeyboardSource` adds the DOM listeners.
 */
import { actionFor, FUNCTIONS, indexByCode, type FunctionDef } from './bindings.ts';
import type { ControlCommand, InputAction, InputSource, SourceFrame } from './types.ts';

export interface KeyboardLogic {
  /** Returns true when the code is bound (caller should preventDefault). */
  keyDown(code: string, repeat?: boolean): boolean;
  keyUp(code: string): boolean;
  releaseAll(): void;
  setEnabled(enabled: boolean): void;
  fill(frame: SourceFrame): void;
}

export function createKeyboardLogic(defs: readonly FunctionDef[] = FUNCTIONS): KeyboardLogic {
  const byCode = indexByCode(defs);
  const held = new Set<string>();
  const holdDefs = defs.filter((d) => d.hold);
  const pendingCommands: ControlCommand[] = [];
  const pendingActions: InputAction[] = [];
  let enabled = true;

  const live = (d: FunctionDef) => enabled || d.always === true;

  return {
    keyDown(code, repeat = false) {
      const ds = byCode.get(code);
      if (!ds) return false;
      let handled = false;
      for (const d of ds) {
        if (!live(d)) continue;
        handled = true;
        if (d.hold) held.add(code);
        if (repeat && !d.repeat) continue;
        if (d.command && !repeat) pendingCommands.push(d.command);
        if (d.action) pendingActions.push(actionFor(d, code));
      }
      return handled;
    },
    keyUp(code) {
      const had = held.delete(code);
      return had || byCode.has(code);
    },
    releaseAll() {
      held.clear();
    },
    setEnabled(e) {
      enabled = e;
      if (!e) {
        held.clear();
        pendingCommands.length = 0;
      }
    },
    fill(f) {
      if (enabled) {
        for (const d of holdDefs) {
          let on = false;
          for (const c of d.codes) if (held.has(c)) on = true;
          if (!on) continue;
          switch (d.hold) {
            case 'leverUp': f.leverRate += 1; break;
            case 'leverDown': f.leverRate -= 1; break;
            case 'deadman': f.deadman = true; break;
            case 'bell': f.bell = true; break;
            case 'horn': f.horn = true; break;
            case 'sand': f.sand = true; break;
            case 'doorClose': f.doorClose = true; break;
          }
        }
        for (const c of pendingCommands) f.commands.push(c);
      }
      pendingCommands.length = 0;
      for (const a of pendingActions) f.actions.push(a);
      pendingActions.length = 0;
    },
  };
}

const MODIFIED = (e: KeyboardEvent) => e.ctrlKey || e.metaKey || e.altKey;
const isTextField = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

export function createKeyboardSource(keyTarget: Window | HTMLElement = window): InputSource {
  const logic = createKeyboardLogic();
  const down = (ev: Event) => {
    const e = ev as KeyboardEvent;
    if (MODIFIED(e) || isTextField(e.target)) return; // never fight browser shortcuts or form fields
    if (logic.keyDown(e.code, e.repeat)) e.preventDefault();
  };
  const up = (ev: Event) => {
    const e = ev as KeyboardEvent;
    logic.keyUp(e.code);
  };
  const blur = () => logic.releaseAll();
  keyTarget.addEventListener('keydown', down);
  keyTarget.addEventListener('keyup', up);
  window.addEventListener('blur', blur);
  document.addEventListener('visibilitychange', blur);
  return {
    id: 'keyboard',
    update(_dt, frame) {
      logic.fill(frame);
    },
    setEnabled: (e) => logic.setEnabled(e),
    dispose() {
      keyTarget.removeEventListener('keydown', down);
      keyTarget.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', blur);
    },
  };
}

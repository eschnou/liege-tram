/**
 * Input layer: keyboard / gamepad / future XR sources blended into one TramControlState, plus the
 * non-driving actions (camera, pause, help, …) the app reacts to.
 */
import type { TramControlState } from '../core/contracts.ts';
import { FUNCTIONS } from './bindings.ts';
import { createGamepadSource } from './gamepad.ts';
import { createKeyboardSource } from './keyboard.ts';
import { createKeyLabeler, type LayoutMapLike } from './labels.ts';
import { createMixer, createSourceFrame, defaultAssists } from './mixer.ts';
import type { Assists, BindingInfo, Input, InputAction, InputOptions, InputSource, SourceFrame } from './types.ts';

export * from './types.ts';
export { FUNCTIONS } from './bindings.ts';
export { createLever, stepLever, slewLever, DEFAULT_LEVER } from './lever.ts';
export { createMixer, createSourceFrame } from './mixer.ts';

export function createInput(target: HTMLElement, opts: InputOptions = {}): Input {
  const assists: Assists = { ...defaultAssists(), ...opts.assists };
  const mixer = createMixer(assists);
  mixer.applyAssists();

  const sources: InputSource[] = [];
  const frames: SourceFrame[] = [];
  const listeners = new Set<(a: InputAction) => void>();
  const emit = (a: InputAction) => {
    for (const fn of listeners) fn(a);
  };
  let enabled = true;

  const add = (src: InputSource) => {
    sources.push(src);
    frames.push(createSourceFrame());
    src.setEnabled?.(enabled);
    return () => {
      const i = sources.indexOf(src);
      if (i >= 0) {
        sources.splice(i, 1);
        frames.splice(i, 1);
        src.dispose?.();
      }
    };
  };

  let gamepad: ReturnType<typeof createGamepadSource> | null = null;
  if (opts.keyboard !== false) add(createKeyboardSource(opts.keyTarget ?? window));
  if (opts.gamepad !== false) add((gamepad = createGamepadSource()));

  // ── bindings with the user's actual key labels ──
  const labeler = createKeyLabeler();
  const bindings: BindingInfo[] = FUNCTIONS.map((d) => ({
    id: d.id,
    group: d.group,
    label: d.label,
    keys: [],
    codes: d.codes,
    pad: d.pad?.label,
    hold: d.hold !== undefined,
  }));
  const refreshLabels = () => {
    FUNCTIONS.forEach((d, i) => {
      bindings[i].keys = d.summary ? [d.summary] : d.codes.map((c) => labeler.label(c));
    });
  };
  refreshLabels();
  const kb = (navigator as unknown as { keyboard?: { getLayoutMap?: () => Promise<LayoutMapLike> } }).keyboard;
  kb?.getLayoutMap?.().then(
    (m) => {
      labeler.setMap(m);
      refreshLabels();
    },
    () => {},
  );

  // ── pointer: free-look drag, wheel zoom, pointer lock ──
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  const onDown = (e: PointerEvent) => {
    if (!enabled || e.button > 2) return;
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic events */
    }
  };
  const onMove = (e: PointerEvent) => {
    if (!enabled) return;
    const locked = document.pointerLockElement === target;
    if (!dragging && !locked) return;
    const dx = locked ? e.movementX : e.clientX - lastX;
    const dy = locked ? e.movementY : e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    if (dx !== 0 || dy !== 0) emit({ type: 'look', dx, dy });
  };
  const onUp = (e: PointerEvent) => {
    dragging = false;
    try {
      target.releasePointerCapture(e.pointerId);
    } catch {
      /* not captured */
    }
  };
  const onWheel = (e: WheelEvent) => {
    if (!enabled) return;
    e.preventDefault();
    emit({ type: 'zoom', delta: e.deltaY });
  };
  const onContext = (e: Event) => e.preventDefault();
  target.addEventListener('pointerdown', onDown);
  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', onUp);
  target.addEventListener('pointercancel', onUp);
  target.addEventListener('wheel', onWheel, { passive: false });
  target.addEventListener('contextmenu', onContext);

  return {
    update(dt) {
      for (let i = 0; i < sources.length; i++) mixer.prepare(frames[i]);
      for (let i = 0; i < sources.length; i++) sources[i].update(dt, frames[i]);
      // Actions first-in order, then merge the driving state.
      for (let i = 0; i < frames.length; i++) {
        const acts = frames[i].actions;
        for (let k = 0; k < acts.length; k++) emit(acts[k]);
        acts.length = 0;
      }
      return mixer.update(dt, frames);
    },
    onAction(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    bindings,
    addSource: add,
    setEnabled(b) {
      enabled = b;
      dragging = false;
      for (const s of sources) s.setEnabled?.(b);
    },
    assists,
    setAssists(a) {
      const wasAuto = assists.autoStart;
      const wasPanto = assists.autoPantograph;
      Object.assign(assists, a);
      if ((assists.autoStart && !wasAuto) || (assists.autoPantograph && !wasPanto && assists.autoStart)) mixer.applyAssists();
    },
    setCatenary: (has) => mixer.setCatenary(has),
    reset: () => mixer.reset(),
    controls: mixer.state,
    gamepadStatus: () => gamepad?.status() ?? { connected: false, name: '' },
    lockPointer(lock) {
      if (lock) void target.requestPointerLock?.();
      else if (document.pointerLockElement === target) document.exitPointerLock();
    },
    dispose() {
      for (const s of sources) s.dispose?.();
      sources.length = 0;
      frames.length = 0;
      listeners.clear();
      target.removeEventListener('pointerdown', onDown);
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      target.removeEventListener('wheel', onWheel);
      target.removeEventListener('contextmenu', onContext);
    },
  };
}

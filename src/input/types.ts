/**
 * Public types of the input module. Pure data, no DOM.
 */
import type { TramControlState } from '../core/contracts.ts';

/**
 * Non-driving actions, delivered through `input.onAction`.
 * `look` deltas are in CSS-pixel-equivalent units (pointer drag, or right stick scaled by time); the consumer
 * multiplies by its own sensitivity. The `look` object emitted for the gamepad stick is reused between frames:
 * read it synchronously, do not retain it.
 */
export type InputAction =
  | { type: 'camera'; op: 'next' | 'prev' }
  | { type: 'camera'; op: 'select'; index: number }
  | { type: 'look'; dx: number; dy: number }
  | { type: 'lookReset' }
  | { type: 'zoom'; delta: number }
  | { type: 'pause' }
  | { type: 'help' }
  | { type: 'toggleHud' }
  | { type: 'timeOfDay'; dir: 1 | -1 }
  | { type: 'cycleWeather' }
  | { type: 'toggleRide' }
  | { type: 'restart' }
  | { type: 'photoMode' }
  | { type: 'gamepad'; connected: boolean; name: string };

/** Discrete driver commands (edge-triggered). */
export type ControlCommand =
  | 'leverCoast'
  | 'leverFullBrake'
  | 'reverserUp'
  | 'reverserDown'
  | 'pantographToggle'
  | 'doorLeftToggle'
  | 'doorRightToggle'
  | 'emergencyToggle'
  | 'trackBrakeToggle'
  | 'wiperCycle'
  | 'headlightsCycle'
  | 'indicatorLeft'
  | 'indicatorRight'
  | 'hazardToggle'
  | 'cabLightToggle'
  | 'saloonLightsToggle';

/** Continuous "while held" controls an input source can drive. */
export type HoldKind = 'deadman' | 'bell' | 'horn' | 'sand' | 'doorClose' | 'leverUp' | 'leverDown';

/** Toggle-like cab controls a source with physical switches (VR cab) may set absolutely. */
export type AbsoluteControls = Partial<
  Pick<
    TramControlState,
    'reverser' | 'pantographUp' | 'doorRelease' | 'wiper' | 'headlights' | 'indicators' | 'cabLight' | 'saloonLights' | 'trackBrake' | 'emergency'
  >
>;

/**
 * What one input source contributes during one frame. The mixer owns and recycles these objects: sources only
 * write to them (never allocate), and read `lever` if they need the current lever position.
 */
export interface SourceFrame {
  /** Read-only: current master lever position (-1..1), so a source can spring a trigger back to rest. */
  lever: number;
  /** Held lever direction, -1..1 (digital keys give ±1). Moves the lever at the configured rate with a coast detent. */
  leverRate: number;
  /** Absolute lever target (analogue trigger, grabbed VR lever); null = this source does not touch the lever. */
  leverTarget: number | null;
  /** Speed (units/s) at which the lever follows `leverTarget`; `Infinity` = follows instantly (VR hand). */
  leverSlew: number;
  deadman: boolean;
  bell: boolean;
  horn: boolean;
  sand: boolean;
  doorClose: boolean;
  /** Edge-triggered commands, applied in order. */
  commands: ControlCommand[];
  /** Absolute switch positions, applied after commands. */
  set: AbsoluteControls;
  /** Non-driving actions raised this frame. */
  actions: InputAction[];
}

/**
 * Anything that can drive the tram: keyboard, gamepad, and later a WebXR hand-controller module (virtual lever,
 * switches). Register with `input.addSource`. `update` is called once per frame, with a frame pre-cleared.
 */
export interface InputSource {
  readonly id: string;
  update(dt: number, frame: SourceFrame): void;
  /** Called when the input module is enabled/disabled (menu open): release everything. */
  setEnabled?(enabled: boolean): void;
  dispose?(): void;
}

export interface Assists {
  /** Vigilance device is considered always held. */
  autoDeadman: boolean;
  /** Pantograph raised and reverser set forward at start (and whenever this assist is switched on / `reset()`). */
  autoStart: boolean;
  /**
   * Pantograph raised under wire and lowered on catenary-free sections, automatically (default on). Needs the app to
   * feed `input.setCatenary(hasCatenary)` every frame; the manual toggle is then overridden each frame. Without any
   * `setCatenary` call the assist does nothing.
   */
  autoPantograph: boolean;
  /** Left/right door keys both release/withdraw release of both sides. */
  simplifiedDoors: boolean;
}

/** One row of the help screen / rebinding display. */
export interface BindingInfo {
  id: string;
  /** French group title, e.g. "Manipulateur et freins". */
  group: string;
  /** French action label. */
  label: string;
  /** Keyboard labels as printed on the user's keys (layout-aware where the browser tells us). */
  keys: string[];
  /** Physical `KeyboardEvent.code` values bound to the action. */
  codes: string[];
  /** Gamepad control label (Xbox-style), when mapped. */
  pad?: string;
  /** True for controls that act only while held. */
  hold: boolean;
}

export interface InputOptions {
  assists?: Partial<Assists>;
  keyboard?: boolean;
  gamepad?: boolean;
  /** Element receiving key events; defaults to `window`. */
  keyTarget?: Window | HTMLElement;
}

export interface Input {
  /** Advance by dt seconds and return the (same, mutated) control state. */
  update(dt: number): TramControlState;
  /** Subscribe to non-driving actions. Returns an unsubscribe function. */
  onAction(fn: (a: InputAction) => void): () => void;
  /** Help-screen data; the array is updated in place when the keyboard layout is learnt. */
  readonly bindings: BindingInfo[];
  /** Plug an extra source (e.g. WebXR). Returns a remover. */
  addSource(src: InputSource): () => void;
  /** Disable while a menu is open: momentary controls are released; only Escape / help keys stay live. */
  setEnabled(enabled: boolean): void;
  /**
   * Feed for the `autoPantograph` assist, call it every frame: whether there is overhead wire where the pantograph
   * should be in about 3 to 4 s (e.g. `track.hasCatenaryAt(tram.pantographS + max(v, 2) * 3.5)` for the raise and the
   * wire end just ahead of the arm for the lowering: simplest is that one lookahead sample). `undefined` = unknown.
   */
  setCatenary(hasCatenary: boolean | undefined): void;
  /** Mutable assist flags; call `setAssists` to change them so the auto-start assist applies. */
  readonly assists: Assists;
  setAssists(a: Partial<Assists>): void;
  /** Back to cold-cab defaults (lever at coast, everything off), then re-apply assists. */
  reset(): void;
  readonly controls: TramControlState;
  gamepadStatus(): { connected: boolean; name: string };
  /** Request/release pointer lock on the target for free-look. */
  lockPointer(lock: boolean): void;
  dispose(): void;
}

import type { EnvState, QualityTier, SimEvent, TramControlState, TramState, WeatherKind } from '../core/contracts.ts';

export type { SimEvent, QualityTier, WeatherKind };

/** Everything the driving HUD needs for one frame. */
export interface HudView {
  tram: TramState;
  controls: TramControlState;
  env: EnvState;
  speedLimitKmh: number;
  /** Distance is metres along the track to the stopping mark (>= 0 ahead, negative once overrun). */
  nextStation?: { name: string; distance: number };
  lineName: string;
  destination: string;
  /** Formatted simulation clock, e.g. "14:32". */
  clock: string;
  mode: 'drive' | 'ride';
  fps?: number;
  /** Timetable (all times in seconds; clocks preformatted "HH:MM"). Absent = no timetable shown. */
  schedule?: HudSchedule;
}

/** Why the tram may not leave yet (mirror of the line service's `DepartBlocker`; first applicable reason). */
export type HudDepartBlocker = 'none' | 'doors' | 'exchange' | 'minDwell' | 'schedule';

/** Timetable data, straight from the line service's `view` (all "in" values are seconds from now). */
export interface HudSchedule {
  /** Seconds until the scheduled arrival at the next stop (negative = overdue), and its clock time. */
  arrivalIn: number;
  arrivalClock: string;
  /** Schedule deviation, seconds, positive = late; `punctual` = within `onTimeTolerance` (the service's own verdict). */
  deviation: number;
  punctual: boolean;
  onTimeTolerance: number;
  /** Standing at a platform: the departure fields below apply. */
  atPlatform: boolean;
  /** Seconds until the scheduled departure (negative = overdue), its clock time. */
  departureIn: number;
  departureClock: string;
  /** Seconds the doors must still stay open at least. */
  minDwellRemaining: number;
  /** Leaving is allowed now; otherwise `departBlocker` says why. */
  departurePermitted: boolean;
  departBlocker: HudDepartBlocker;
  /** Platform-side doors are open / released. */
  doorsOpen: boolean;
  /** Remaining stops after the next one (full layout strip), at most a few. */
  upcoming: { name: string; clock: string }[];
}

/**
 * HUD layouts: 'full' (external cameras), 'minimal' (in the cab: peripheral — next stop and stopping aid, speed limit,
 * master-controller position, alerts, toasts, clock; the cab's own displays show speed, voltage and doors), 'off'
 * (only safety alerts).
 */
export type HudLayout = 'full' | 'minimal' | 'off';

/** One help row. Structurally identical to `BindingInfo` from src/input, so it can be passed straight in. */
export interface HelpBinding {
  group: string;
  label: string;
  keys: string[];
  pad?: string;
}

export interface Hud {
  update(view: HudView): void;
  notify(e: SimEvent): void;
  showHelp(show: boolean): void;
  isHelpOpen(): boolean;
  /** Bindings shown by the help overlay (re-read each time it opens, so late layout detection is picked up). */
  setBindings(b: readonly HelpBinding[]): void;
  /** Hides/shows the whole HUD (photo mode, Tab). The help overlay is independent. */
  setVisible(visible: boolean): void;
  setLayout(layout: HudLayout): void;
  readonly layout: HudLayout;
  dispose(): void;
}

export interface HudOptions {
  /** Called when the user closes the help overlay with its own button / backdrop. */
  onHelpClose?: () => void;
}

export interface MenuAssists {
  autoDeadman: boolean;
  autoStart: boolean;
  autoPantograph: boolean;
  simplifiedDoors: boolean;
}

export interface MenuSettings {
  mode: 'drive' | 'ride';
  /** Hours, 0..24. */
  timeOfDay: number;
  weather: WeatherKind;
  quality: QualityTier;
  /** 0..1 */
  volume: number;
  assists: MenuAssists;
  /** Glow of light sources at night (bloom + glare): 0 off … 1 normal … 1.5 strong. Never by day. */
  bloom: number;
}

export type MenuScreen = 'title' | 'pause';

export interface MenuCallbacks {
  /** Title screen: "Commencer". */
  onStart(settings: MenuSettings): void;
  /** Pause screen: "Reprendre". */
  onResume(): void;
  /** "Recommencer à <arrêt>" (the stop picked in the "Départ" list). */
  onRestart(): void;
  /** A stop was picked in the "Départ" list (index into the list given to `setStops`). */
  onStartStop?(index: number): void;
  /** Fired live for every change (the app applies it immediately). */
  onChange(settings: MenuSettings, changed: keyof MenuSettings): void;
  /** "Mode VR" button. */
  onVR?(): void;
  /** Pause screen: "Quitter" (back to the landing page). */
  onQuit?(): void;
}

export interface Menu {
  show(screen: MenuScreen): void;
  hide(): void;
  readonly visible: boolean;
  readonly screen: MenuScreen;
  getSettings(): MenuSettings;
  /** Update the displayed values without firing callbacks. */
  setSettings(s: Partial<MenuSettings>): void;
  /** Stops offered in the "Départ" list (in line order) and the selected one; `disabled` ones are shown greyed. */
  setStops(stops: readonly { name: string; disabled?: boolean }[], selected: number): void;
  /** Enables the VR button when WebXR immersive-vr is supported. */
  setVrAvailable(available: boolean): void;
  dispose(): void;
}

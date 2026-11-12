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
}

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
}

export type MenuScreen = 'title' | 'pause';

export interface MenuCallbacks {
  /** Title screen: "Commencer". */
  onStart(settings: MenuSettings): void;
  /** Pause screen: "Reprendre". */
  onResume(): void;
  /** "Recommencer à la gare". */
  onRestart(): void;
  /** Fired live for every change (the app applies it immediately). */
  onChange(settings: MenuSettings, changed: keyof MenuSettings): void;
  /** "Mode VR" button. */
  onVR?(): void;
}

export interface Menu {
  show(screen: MenuScreen): void;
  hide(): void;
  readonly visible: boolean;
  readonly screen: MenuScreen;
  getSettings(): MenuSettings;
  /** Update the displayed values without firing callbacks. */
  setSettings(s: Partial<MenuSettings>): void;
  /** Enables the VR button when WebXR immersive-vr is supported. */
  setVrAvailable(available: boolean): void;
  dispose(): void;
}

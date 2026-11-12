/**
 * Single source of truth for the control layout: keyboard codes (physical keys, so identical on AZERTY and
 * QWERTY) and gamepad buttons (standard mapping). Everything user-facing is French.
 */
import type { ControlCommand, HoldKind, InputAction } from './types.ts';

export interface FunctionDef {
  id: string;
  group: string;
  label: string;
  /** `KeyboardEvent.code` values. */
  codes: string[];
  hold?: HoldKind;
  command?: ControlCommand;
  action?: InputAction | ((code: string) => InputAction);
  /** Auto-repeat of the key re-triggers the action (time of day). */
  repeat?: boolean;
  /** Stays live while input is disabled (menu open). */
  always?: boolean;
  /** Gamepad: standard-mapping button index and its label. */
  pad?: { button?: number; label: string };
  /** Help-screen key summary overriding the per-key labels (e.g. "1 – 6"). */
  summary?: string;
}

export const G_LEVER = 'Manipulateur et freins';
export const G_SAFETY = 'Veille et urgence';
export const G_SIGNAL = 'Signalisation';
export const G_DOORS = 'Portes';
export const G_CAB = 'Cabine et équipement';
export const G_VIEW = 'Vue';
export const G_SIM = 'Simulation';

/** Standard-mapping button indices. */
export const PAD = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9, L3: 10, R3: 11, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 } as const;

export const FUNCTIONS: FunctionDef[] = [
  // Manipulateur
  { id: 'leverUp', group: G_LEVER, label: 'Manipulateur vers la traction', codes: ['KeyW', 'ArrowUp'], hold: 'leverUp', pad: { label: 'RT' } },
  { id: 'leverDown', group: G_LEVER, label: 'Manipulateur vers le freinage', codes: ['KeyS', 'ArrowDown'], hold: 'leverDown', pad: { label: 'LT' } },
  { id: 'leverCoast', group: G_LEVER, label: 'Point mort (marche sur l’erre)', codes: ['KeyX'], command: 'leverCoast' },
  { id: 'leverFullBrake', group: G_LEVER, label: 'Freinage de service maximal', codes: ['KeyC'], command: 'leverFullBrake' },
  { id: 'trackBrake', group: G_LEVER, label: 'Frein magnétique sur rail', codes: ['KeyT'], command: 'trackBrakeToggle' },
  { id: 'sand', group: G_LEVER, label: 'Sablage (maintenir)', codes: ['KeyZ'], hold: 'sand', pad: { button: PAD.L3, label: 'L3' } },
  { id: 'reverserUp', group: G_LEVER, label: 'Inverseur : avant', codes: ['KeyR'], command: 'reverserUp' },
  { id: 'reverserDown', group: G_LEVER, label: 'Inverseur : arrière', codes: ['KeyF'], command: 'reverserDown' },
  { id: 'pantograph', group: G_LEVER, label: 'Pantographe (lever / baisser)', codes: ['KeyP'], command: 'pantographToggle' },
  // Sécurité
  { id: 'deadman', group: G_SAFETY, label: 'Veille (maintenir appuyé)', codes: ['Space'], hold: 'deadman', pad: { button: PAD.A, label: 'A' } },
  { id: 'emergency', group: G_SAFETY, label: 'Freinage d’urgence (verrouillé)', codes: ['Backspace'], command: 'emergencyToggle', pad: { button: PAD.B, label: 'B' } },
  // Signalisation
  { id: 'bell', group: G_SIGNAL, label: 'Cloche (maintenir)', codes: ['KeyE'], hold: 'bell', pad: { button: PAD.X, label: 'X' } },
  { id: 'horn', group: G_SIGNAL, label: 'Avertisseur (maintenir)', codes: ['KeyQ'], hold: 'horn', pad: { button: PAD.Y, label: 'Y' } },
  { id: 'indLeft', group: G_SIGNAL, label: 'Clignotant gauche', codes: ['ArrowLeft'], command: 'indicatorLeft', pad: { button: PAD.LEFT, label: 'Croix ←' } },
  { id: 'indRight', group: G_SIGNAL, label: 'Clignotant droit', codes: ['ArrowRight'], command: 'indicatorRight', pad: { button: PAD.RIGHT, label: 'Croix →' } },
  { id: 'hazard', group: G_SIGNAL, label: 'Feux de détresse', codes: ['KeyK'], command: 'hazardToggle' },
  // Portes
  { id: 'doorLeft', group: G_DOORS, label: 'Libérer les portes de gauche', codes: ['KeyA'], command: 'doorLeftToggle', pad: { button: PAD.LB, label: 'LB' } },
  { id: 'doorRight', group: G_DOORS, label: 'Libérer les portes de droite', codes: ['KeyD'], command: 'doorRightToggle', pad: { button: PAD.RB, label: 'RB' } },
  { id: 'doorClose', group: G_DOORS, label: 'Fermer et verrouiller les portes', codes: ['KeyG'], hold: 'doorClose', pad: { button: PAD.BACK, label: 'Back' } },
  // Cabine
  { id: 'headlights', group: G_CAB, label: 'Phares : éteints / croisement / route', codes: ['KeyL'], command: 'headlightsCycle', pad: { button: PAD.UP, label: 'Croix ↑' } },
  { id: 'wiper', group: G_CAB, label: 'Essuie-glace : arrêt / lent / rapide', codes: ['KeyU'], command: 'wiperCycle', pad: { button: PAD.DOWN, label: 'Croix ↓' } },
  { id: 'cabLight', group: G_CAB, label: 'Éclairage de cabine', codes: ['KeyI'], command: 'cabLightToggle' },
  { id: 'saloonLights', group: G_CAB, label: 'Éclairage du salon', codes: ['KeyO'], command: 'saloonLightsToggle' },
  // Vue
  { id: 'camNext', group: G_VIEW, label: 'Caméra suivante', codes: ['KeyV'], action: { type: 'camera', op: 'next' }, pad: { button: PAD.R3, label: 'R3' } },
  { id: 'camPrev', group: G_VIEW, label: 'Caméra précédente', codes: ['KeyB'], action: { type: 'camera', op: 'prev' } },
  {
    id: 'camSelect',
    group: G_VIEW,
    label: 'Choisir une caméra',
    codes: ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6'],
    action: (code) => ({ type: 'camera', op: 'select', index: Number(code.slice(5)) - 1 }),
    summary: '1 – 6',
  },
  { id: 'lookReset', group: G_VIEW, label: 'Recentrer le regard', codes: ['Digit0', 'Home'], action: { type: 'lookReset' } },
  { id: 'look', group: G_VIEW, label: 'Regarder autour', codes: [], pad: { label: 'Stick droit' }, summary: 'Souris (glisser)' },
  { id: 'photo', group: G_VIEW, label: 'Mode photo (masquer l’interface)', codes: ['KeyM'], action: { type: 'photoMode' } },
  // Simulation
  { id: 'pause', group: G_SIM, label: 'Pause / menu', codes: ['Escape'], action: { type: 'pause' }, always: true, pad: { button: PAD.START, label: 'Start' } },
  { id: 'help', group: G_SIM, label: 'Aide', codes: ['KeyH', 'F1'], action: { type: 'help' }, always: true },
  { id: 'hud', group: G_SIM, label: 'Afficher / masquer l’affichage tête haute', codes: ['Tab'], action: { type: 'toggleHud' } },
  { id: 'timeFaster', group: G_SIM, label: 'Heure : avancer', codes: ['Period'], action: { type: 'timeOfDay', dir: 1 }, repeat: true },
  { id: 'timeSlower', group: G_SIM, label: 'Heure : reculer', codes: ['Comma'], action: { type: 'timeOfDay', dir: -1 }, repeat: true },
  { id: 'weather', group: G_SIM, label: 'Changer la météo', codes: ['KeyY'], action: { type: 'cycleWeather' } },
  { id: 'ride', group: G_SIM, label: 'Balade automatique (on / off)', codes: ['KeyN'], action: { type: 'toggleRide' } },
  { id: 'restart', group: G_SIM, label: 'Recommencer à la gare', codes: ['Backquote'], action: { type: 'restart' } },
];

export function actionFor(def: FunctionDef, code: string): InputAction {
  const a = def.action!;
  return typeof a === 'function' ? a(code) : a;
}

/** code → definitions bound to it (a code could in theory carry several). */
export function indexByCode(defs: readonly FunctionDef[] = FUNCTIONS): Map<string, FunctionDef[]> {
  const m = new Map<string, FunctionDef[]>();
  for (const d of defs) for (const c of d.codes) (m.get(c) ?? m.set(c, []).get(c)!).push(d);
  return m;
}

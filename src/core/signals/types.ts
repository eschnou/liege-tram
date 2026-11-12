import type { CrossingData } from '../../world/schema.ts';

/**
 * Tram signal aspects (white-bar "F" signals as used in Belgium):
 *  - 'stop'       horizontal bar: do not pass the signal.
 *  - 'proceed'    vertical bar: proceed (the track is protected: road traffic and pedestrians are stopped).
 *  - 'transition' the proceed aspect is ending (bar changing back to horizontal): stop if you can do so comfortably,
 *                 a tram that is too close to stop may continue. Passing it is not a violation.
 * Unsignalised crossings have no signal head: the tram has priority, `tramAspect` reports 'proceed'.
 */
export type TramAspect = 'stop' | 'transition' | 'proceed';

/** Road vehicle (and cycle) lamps. Belgian cycle: green, amber, red. 'giveWay' = no lamps, tram has priority. */
export type RoadLight = 'green' | 'amber' | 'red';
/** Pedestrian lamps: 'walk' steady green man, 'clearing' flashing green man (finish crossing), 'dontWalk' red man. */
export type PedLight = 'walk' | 'clearing' | 'dontWalk';

export type JunctionPhase = 'roadGreen' | 'roadAmber' | 'clearToTram' | 'tram' | 'tramEnding' | 'clearToRoad';

export interface RoadSignalState {
  /** False for unsignalised crossings (tram priority, road users give way). */
  controlled: boolean;
  vehicle: RoadLight | 'giveWay';
  pedestrian: PedLight | 'giveWay';
  phase: JunctionPhase | 'unsignalised';
  /** Seconds spent in the current phase. */
  timeInPhase: number;
  /** Always true: the tram has absolute priority over road users on every crossing. */
  tramPriority: boolean;
  /** A tram is approaching (requested, or within ~15 s of the crossing for unsignalised ones). */
  tramApproaching: boolean;
  /** A tram body is on the crossing right now. */
  tramOccupied: boolean;
  /** Seconds until the nearest tram reaches the crossing edge (Infinity when none is coming). */
  tramEta: number;
}

/** What a driver sees when looking down the track. */
export interface SignalAhead {
  signalId: string;
  crossingId: string;
  /** Arc-length of the stop line. */
  stopLine: number;
  /** Metres from the nose to the stop line. */
  distance: number;
  aspect: TramAspect;
}

export interface SpadRecord {
  tramId: string;
  signalId: string;
  time: number;
  speed: number;
}

/** The tram signal stands this far before the crossing edge. The stop line is where a tram must stop short of. */
export const STOP_LINE_MARGIN = 3.5;

/** Arc-length of the tram signal / stop line of a crossing. */
export function stopLineS(c: Pick<CrossingData, 's' | 'width'>): number {
  return c.s - c.width / 2 - STOP_LINE_MARGIN;
}

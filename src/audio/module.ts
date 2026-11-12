import type { SimEvent } from '../core/contracts.ts';
import type { Buses } from './buses.ts';
import type { Rng } from './dsp.ts';
import type { Kit } from './graph.ts';
import type { AudioFrame } from './types.ts';

export interface Derived {
  now: number;
  dt: number;
  /** |v| m/s */
  speed: number;
  /** Traction and auxiliaries have power (overhead line or battery; false only with an empty battery). */
  powered: boolean;
  /** Pantograph in contact with the wire: line choke, arcing and line-fed hum only exist here. */
  onLine: boolean;
  /** Smoothed in-cab factor 0..1. */
  cab: number;
  /** Frame the update belongs to. */
  frame: AudioFrame;
}

export interface Rig {
  kit: Kit;
  buses: Buses;
  rng: Rng;
  /** Last derived state (valid inside onEvent). */
  d: Derived;
}

export interface AudioModule {
  update(f: AudioFrame, d: Derived): void;
  onEvent?(e: SimEvent, d: Derived): void;
}

/**
 * Sampled ambience beds (street, night city, park birds, platform murmur, pedestrian crowd, rain on the roof) mixed
 * with the procedural ambience according to time of day, weather and place (`openness`, `greenery`, tram at a stop).
 * Beds are fetched lazily the first time their target level is audible and crossfaded through smoothed gains.
 */
import { clamp, smoothstep, ambienceMix, type AmbienceMix } from '../mapping.ts';
import { Sm } from '../graph.ts';
import type { AudioModule, Rig } from '../module.ts';
import { LoopVoice, type Samples } from '../samples.ts';

export type Bed = 'street-day' | 'night-city' | 'park' | 'platform' | 'crowd' | 'rain-light' | 'rain-heavy';
export const BEDS: Bed[] = ['street-day', 'night-city', 'park', 'platform', 'crowd', 'rain-light', 'rain-heavy'];
/** Output gain per bed at target 1 (the files are normalised to about -24 LUFS). Calibrated with the `samples` offline scenario. */
const LEVEL: Record<Bed, number> = { 'street-day': 0.2, 'night-city': 0.22, park: 0.2, platform: 0.24, crowd: 0.15, 'rain-light': 0.17, 'rain-heavy': 0.22 };
const IDLE_STOP = 25; // seconds below the audibility floor before the voice is released

export type BedTargets = Record<Bed, number>;

export interface BedHints {
  tod: number;
  rain: number;
  wetness: number;
  snow: number;
  greenery: number;
  openness: number;
  /** tram speed, m/s */
  speed: number;
  /** 0..1 how far the doors are open */
  doorsOpen: number;
}

/** Pure mapping from the frame hints to bed levels (0..1), exported for tests. */
export function bedTargets(h: BedHints, out: BedTargets = {} as BedTargets, mix: AmbienceMix = {} as AmbienceMix): BedTargets {
  ambienceMix(h.tod, h.rain, h.greenery, h.wetness, h.snow, mix);
  const night = mix.night;
  const day = 1 - night;
  const rain = clamp(h.rain, 0, 1);
  const green = smoothstep(0.25, 0.8, h.greenery);
  out['street-day'] = day * mix.traffic * (1 - 0.7 * green) * (1 - 0.35 * h.snow);
  out['night-city'] = night * (1 - 0.3 * rain) * (1 - 0.5 * green);
  out.park = clamp(mix.birds * 1.5, 0, 1) * (0.5 + 0.5 * green);
  const stopped = 1 - smoothstep(0.3, 1.5, h.speed);
  out.platform = stopped * smoothstep(0.1, 0.5, h.doorsOpen) * day;
  // pedestrian zone: open, not green, daytime, slow
  out.crowd = day * smoothstep(0.65, 0.85, h.openness) * (1 - green) * (1 - smoothstep(4, 9, h.speed)) * (1 - 0.8 * rain);
  out['rain-light'] = smoothstep(0.02, 0.22, rain) * (1 - smoothstep(0.45, 0.8, rain));
  out['rain-heavy'] = smoothstep(0.4, 0.85, rain);
  return out;
}

export function createSampleBeds(rig: Rig, samples: Samples): AudioModule {
  const { kit, buses } = rig;
  const ctx = kit.ctx;
  // ambience beds go to the world bus (muffled inside the cab); rain is heard on the roof inside and, less, outside
  const world = buses.worldOut('ambience');
  const roof = buses.tramOut('rain', { cab: 1.0, ext: 0.25, path: 'direct', extPos: 'all' });
  const beds = BEDS.map((id) => {
    const gain = kit.gain(0);
    gain.connect(id.startsWith('rain') ? roof : world);
    return { id, sm: new Sm(gain.gain, ctx, 0, 1e-4), voice: new LoopVoice(ctx, gain), idle: 0, requested: false };
  });
  const tg = {} as BedTargets;
  const mix = {} as AmbienceMix;
  return {
    update(f, d) {
      const e = f.env;
      const doorsOpen = Math.max(f.tram.doorsLeft.open, f.tram.doorsRight.open);
      bedTargets({ tod: e.timeOfDay, rain: e.rain, wetness: e.wetness, snow: e.snow, greenery: f.greenery ?? 0.3, openness: f.openness ?? 0.6, speed: d.speed, doorsOpen }, tg, mix);
      for (const b of beds) {
        const t = tg[b.id] * LEVEL[b.id];
        const rec = samples.get(b.id);
        if (t > 0.004) {
          b.idle = 0;
          if (!rec) {
            if (!b.requested) {
              b.requested = true;
              void samples.request(b.id);
            }
            continue;
          }
          if (!b.voice.active) b.voice.start(rec, samples.entry(b.id)!, 1, 0.01, rig.rng());
          b.sm.set(t, b.id.startsWith('rain') ? 0.8 : 2.2);
        } else if (b.voice.active) {
          b.sm.set(0, 1.2);
          b.idle += d.dt;
          if (b.idle > IDLE_STOP) {
            b.voice.stop(0.05);
            b.idle = 0;
          }
        }
      }
    },
  };
}

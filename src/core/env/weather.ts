import type { WeatherKind } from '../contracts.ts';

/** Continuous weather parameters a WeatherKind settles to. */
export interface WeatherParams {
  cloudCover: number;
  rain: number;
  snow: number;
  fog: number;
  /** Mean wind speed, m/s. */
  windSpeed: number;
  /** 0..1 gust strength (fraction of mean speed added by gusts). */
  gust: number;
  /** Expected lightning strikes per second (visible ones, any distance). */
  lightningRate: number;
}

export const WEATHER_PRESETS: Record<WeatherKind, WeatherParams> = {
  clear: { cloudCover: 0.06, rain: 0, snow: 0, fog: 0.02, windSpeed: 2.0, gust: 0.25, lightningRate: 0 },
  partlyCloudy: { cloudCover: 0.42, rain: 0, snow: 0, fog: 0.04, windSpeed: 3.5, gust: 0.35, lightningRate: 0 },
  overcast: { cloudCover: 0.9, rain: 0, snow: 0, fog: 0.1, windSpeed: 4.5, gust: 0.35, lightningRate: 0 },
  drizzle: { cloudCover: 0.95, rain: 0.22, snow: 0, fog: 0.22, windSpeed: 3.5, gust: 0.3, lightningRate: 0 },
  rain: { cloudCover: 1, rain: 0.65, snow: 0, fog: 0.25, windSpeed: 6, gust: 0.45, lightningRate: 0 },
  storm: { cloudCover: 1, rain: 1, snow: 0, fog: 0.3, windSpeed: 11, gust: 0.8, lightningRate: 1 / 9 },
  fog: { cloudCover: 0.7, rain: 0, snow: 0, fog: 0.92, windSpeed: 0.6, gust: 0.1, lightningRate: 0 },
  snow: { cloudCover: 0.97, rain: 0, snow: 0.75, fog: 0.35, windSpeed: 3, gust: 0.35, lightningRate: 0 },
};

export const WEATHER_KINDS = Object.keys(WEATHER_PRESETS) as WeatherKind[];

/** Markov chain for automatic evolution: relative weights of the next weather from the current one. */
export const WEATHER_NEXT: Record<WeatherKind, Partial<Record<WeatherKind, number>>> = {
  clear: { clear: 3, partlyCloudy: 4, fog: 0.6 },
  partlyCloudy: { clear: 2.5, partlyCloudy: 2, overcast: 3, drizzle: 0.6 },
  overcast: { partlyCloudy: 2.5, overcast: 1.5, drizzle: 2, rain: 2, snow: 0.3 },
  drizzle: { overcast: 2, drizzle: 1, rain: 2 },
  rain: { overcast: 1.5, drizzle: 1.5, rain: 1, storm: 0.8 },
  storm: { rain: 3, overcast: 1 },
  fog: { fog: 1, overcast: 1.5, partlyCloudy: 1.5 },
  snow: { snow: 1, overcast: 2 },
};

export function lerpParams(a: WeatherParams, b: WeatherParams, t: number, out: WeatherParams): WeatherParams {
  out.cloudCover = a.cloudCover + (b.cloudCover - a.cloudCover) * t;
  out.rain = a.rain + (b.rain - a.rain) * t;
  out.snow = a.snow + (b.snow - a.snow) * t;
  out.fog = a.fog + (b.fog - a.fog) * t;
  out.windSpeed = a.windSpeed + (b.windSpeed - a.windSpeed) * t;
  out.gust = a.gust + (b.gust - a.gust) * t;
  out.lightningRate = a.lightningRate + (b.lightningRate - a.lightningRate) * t;
  return out;
}

export function copyParams(src: WeatherParams, out: WeatherParams): WeatherParams {
  return lerpParams(src, src, 0, out);
}

import { describe, expect, it } from 'vitest';
import type { SimEvent } from '../contracts.ts';
import { LIEGE, brusselsUtcOffset, daysSinceJ2000, moonIllumination, sunHorizontal } from './astro.ts';
import { Environment } from './Environment.ts';

const DEG = 180 / Math.PI;

/** Geometric solar altitude (deg) at Belgian civil time. */
function sunAlt(year: number, doy: number, local: number): number {
  const utc = local - brusselsUtcOffset(year, doy, local);
  return sunHorizontal(daysSinceJ2000(year, doy, utc), LIEGE.lat, LIEGE.lon, { altitude: 0, azimuth: 0 }).altitude * DEG;
}

/** First local time (h) in [from, to) at which the altitude crosses `target` in the given direction. */
function crossing(year: number, doy: number, target: number, from: number, to: number, rising: boolean): number {
  let prev = sunAlt(year, doy, from);
  for (let t = from + 1 / 600; t < to; t += 1 / 600) {
    const a = sunAlt(year, doy, t);
    if (rising ? prev < target && a >= target : prev > target && a <= target) return t;
    prev = a;
  }
  return NaN;
}

const hm = (h: number) => `${Math.floor(h)}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;

class TestBus {
  events: SimEvent[] = [];
  emit(e: SimEvent) {
    this.events.push(e);
  }
  on() {
    return () => {};
  }
  onAny() {
    return () => {};
  }
}

describe('astronomy (Liège 50.63 N 5.58 E)', () => {
  it('summer solstice: noon altitude, sunrise, sunset, civil dusk', () => {
    // Highest altitude ≈ 90 - 50.63 + 23.44 = 62.8°, culmination ≈ 13:39 CEST.
    let best = -90;
    let bestT = 0;
    for (let t = 11; t < 16; t += 1 / 120) {
      const a = sunAlt(2026, 172, t);
      if (a > best) [best, bestT] = [a, t];
    }
    expect(best).toBeCloseTo(62.8, 0);
    expect(Math.abs(bestT - (13 + 39 / 60))).toBeLessThan(4 / 60);
    // Day length 16 h 29 min around culmination 13:40 CEST ⇒ sunrise 05:25, sunset 21:54, civil dusk ≈ 22:40.
    expect(Math.abs(crossing(2026, 172, -0.833, 3, 9, true) - (5 + 25 / 60)), hm(crossing(2026, 172, -0.833, 3, 9, true))).toBeLessThan(3 / 60);
    expect(Math.abs(crossing(2026, 172, -0.833, 18, 23.9, false) - (21 + 54 / 60))).toBeLessThan(3 / 60);
    expect(Math.abs(crossing(2026, 172, -6, 20, 23.9, false) - (22 + 40 / 60))).toBeLessThan(4 / 60);
  });

  it('winter solstice: sunrise 08:37, sunset 16:35 CET, noon altitude 15.9°', () => {
    expect(Math.abs(crossing(2026, 355, -0.833, 6, 11, true) - (8 + 37 / 60))).toBeLessThan(3 / 60);
    expect(Math.abs(crossing(2026, 355, -0.833, 14, 19, false) - (16 + 35 / 60))).toBeLessThan(3 / 60);
    let best = -90;
    for (let t = 11; t < 14; t += 1 / 120) best = Math.max(best, sunAlt(2026, 355, t));
    expect(best).toBeCloseTo(15.9, 0);
  });

  it('equinox: sun rises due east-ish and DST switches on the last Sunday of March', () => {
    // 2026-03-29 is the last Sunday of March (doy 88).
    expect(brusselsUtcOffset(2026, 87, 12)).toBe(1);
    expect(brusselsUtcOffset(2026, 88, 12)).toBe(2);
    expect(brusselsUtcOffset(2026, 298, 12)).toBe(1); // 2026-10-25 is the last Sunday of October
    expect(brusselsUtcOffset(2026, 297, 12)).toBe(2);
    const env = new Environment({ dayOfYear: 79, timeOfDay: 7.0 });
    const [x, , z] = env.state.sunDir;
    const az = Math.atan2(x, -z) * DEG;
    expect(az).toBeGreaterThan(80);
    expect(az).toBeLessThan(100);
  });

  it('sunDir is unit, consistent with sunElevation, and points south at culmination', () => {
    const env = new Environment({ dayOfYear: 172, timeOfDay: 13.65 });
    const [x, y, z] = env.state.sunDir;
    expect(Math.hypot(x, y, z)).toBeCloseTo(1, 6);
    expect(Math.asin(y)).toBeCloseTo(env.state.sunElevation, 6);
    expect(z).toBeGreaterThan(0.4); // +Z is south
    expect(Math.abs(x)).toBeLessThan(0.05);
  });

  it('moon phase: full moon 2026-05-31 08:45 UTC, new moon 2026-06-15 02:54 UTC', () => {
    expect(moonIllumination(daysSinceJ2000(2026, 151, 8.75)).fraction).toBeGreaterThan(0.98);
    expect(moonIllumination(daysSinceJ2000(2026, 166, 2.9)).fraction).toBeLessThan(0.02);
    const env = new Environment({ dayOfYear: 151, timeOfDay: 1 });
    expect(env.state.moonPhase).toBeGreaterThan(0.95);
    const [x, y, z] = env.state.moonDir;
    expect(Math.hypot(x, y, z)).toBeCloseTo(1, 6);
  });
});

describe('Environment', () => {
  it('advances the clock with timeScale and rolls the day over', () => {
    const env = new Environment({ timeOfDay: 23.5, dayOfYear: 365, timeScale: 60 });
    for (let i = 0; i < 60 * 120; i++) env.step(1 / 120); // 60 real s = 1 h
    expect(env.state.timeOfDay).toBeCloseTo(0.5, 3);
    expect(env.state.dayOfYear).toBe(1);
  });

  it('weather transitions are smooth, complete, and clouds lead the rain', () => {
    const env = new Environment({ weather: 'clear' });
    env.setWeather('rain', 100);
    let prevCloud = env.state.cloudCover;
    let maxJump = 0;
    let cloudAtHalf = 0;
    let rainAtHalf = 0;
    for (let i = 1; i <= 100 * 60; i++) {
      env.step(1 / 60);
      maxJump = Math.max(maxJump, Math.abs(env.state.cloudCover - prevCloud));
      prevCloud = env.state.cloudCover;
      if (i === 50 * 60) [cloudAtHalf, rainAtHalf] = [env.state.cloudCover, env.state.rain];
    }
    expect(maxJump).toBeLessThan(0.01);
    expect(cloudAtHalf).toBeGreaterThan(0.8);
    expect(rainAtHalf).toBeLessThan(0.25);
    expect(env.state.cloudCover).toBeCloseTo(1, 5);
    expect(env.state.rain).toBeCloseTo(0.65, 5);
    expect(env.transitionProgress).toBe(1);
  });

  it('wetness builds with rain and dries slowly', () => {
    const env = new Environment({ weather: 'clear', timeOfDay: 14 });
    env.setWeather('rain', 0.001);
    env.setWetness(0);
    for (let i = 0; i < 600 * 10; i++) env.step(0.1); // 10 min of rain
    expect(env.state.wetness).toBeGreaterThan(0.95);
    env.setWeather('clear', 1);
    for (let i = 0; i < 600 * 10; i++) env.step(0.1); // 10 min later: still clearly wet
    expect(env.state.wetness).toBeGreaterThan(0.5);
    for (let i = 0; i < 36000 * 2; i++) env.step(0.1); // 2 h later (afternoon sun): dry-ish
    expect(env.state.wetness).toBeLessThan(0.15);
  });

  it('street lights switch at dusk with hysteresis, earlier under a dark overcast', () => {
    const switchOn = (weather: 'clear' | 'rain') => {
      const env = new Environment({ dayOfYear: 172, timeOfDay: 21, weather, timeScale: 60 });
      while (!env.state.streetLights) env.step(0.5);
      return env.state.timeOfDay;
    };
    const clearOn = switchOn('clear');
    const rainOn = switchOn('rain');
    expect(clearOn).toBeGreaterThan(21.85); // around sunset (21:54) …
    expect(clearOn).toBeLessThan(22.5); // … before the end of civil twilight
    expect(rainOn).toBeLessThan(clearOn - 0.15);
    // Hysteresis: once on, a small brightness increase does not toggle it back.
    const env = new Environment({ dayOfYear: 172, timeOfDay: 21, timeScale: 60 });
    while (!env.state.streetLights) env.step(0.5);
    env.timeScale = -60; // run the clock backwards a little
    for (let i = 0; i < 4; i++) env.step(0.5); // 2 minutes earlier
    expect(env.state.streetLights).toBe(true);
  });

  it('street lights are on at 21:36 in June rain (dark scene), off at noon in a storm, and on by civil dusk in every weather', () => {
    for (const weather of ['rain', 'storm', 'fog', 'snow'] as const) {
      const env = new Environment({ dayOfYear: 172, timeOfDay: 12, weather });
      env.setTime(12);
      expect(env.state.streetLights).toBe(false); // heavy overcast at noon: still bright enough
      env.setTime(21.6); // jump (setTime), sun ~2 degrees above the horizon
      if (weather === 'rain' || weather === 'storm') expect(env.state.streetLights).toBe(true);
      // civil dusk: sun below -6 degrees, every weather
      for (const w of ['clear', 'rain', 'storm', 'fog', 'snow'] as const) {
        const e2 = new Environment({ dayOfYear: 172, timeOfDay: 12, weather: w });
        e2.setTime(23.2);
        expect(e2.state.sunElevation).toBeLessThan((-6 * Math.PI) / 180);
        expect(e2.state.streetLights).toBe(true);
      }
    }
    // stepping through the evening in rain: on before the clear-sky switch-on time and well before sunset + 20 min
    const env = new Environment({ dayOfYear: 172, timeOfDay: 21, weather: 'rain', timeScale: 60 });
    while (!env.state.streetLights) env.step(0.5);
    expect(env.state.timeOfDay).toBeLessThan(21.6);
  });

  it('windows: few lit at noon, many in the evening, few at 4 am', () => {
    const env = new Environment({ dayOfYear: 355 });
    env.setTime(12);
    const noon = env.state.windowsLit;
    env.setTime(19.5);
    const evening = env.state.windowsLit;
    env.setTime(4);
    const night = env.state.windowsLit;
    expect(noon).toBeLessThan(0.1);
    expect(evening).toBeGreaterThan(0.6);
    expect(night).toBeLessThan(0.1);
  });

  it('adhesion: first drizzle on a dry rail is worse than steady rain', () => {
    const env = new Environment({ weather: 'clear', timeOfDay: 12 });
    env.railContamination = 0.9;
    env.setWetness(0);
    expect(env.state.adhesion).toBeCloseTo(1, 5);
    env.setWeather('drizzle', 30);
    let minAdh = 1;
    for (let i = 0; i < 10 * 60 * 20; i++) {
      env.step(0.05);
      minAdh = Math.min(minAdh, env.state.adhesion);
    }
    env.setWeather('rain', 30);
    for (let i = 0; i < 40 * 60 * 20; i++) env.step(0.05);
    const steady = env.state.adhesion;
    expect(minAdh).toBeLessThan(0.65);
    expect(steady).toBeGreaterThan(minAdh + 0.08);
    expect(steady).toBeLessThan(0.8);
  });

  it('storm produces lightning flashes and thunder events', () => {
    const bus = new TestBus();
    const env = new Environment({ weather: 'storm', seed: 7, bus });
    let flashFrames = 0;
    for (let i = 0; i < 120 * 120; i++) {
      env.step(1 / 120);
      if (env.state.lightning > 0) flashFrames++;
      expect(env.state.lightning).toBeLessThanOrEqual(1);
    }
    const thunders = bus.events.filter((e) => e.type === 'thunder');
    expect(thunders.length).toBeGreaterThan(4);
    expect(thunders.length).toBeLessThan(40);
    expect(flashFrames).toBeGreaterThan(thunders.length * 3);
    for (const t of thunders) if (t.type === 'thunder') expect(t.distance).toBeGreaterThan(300);
    for (const t of thunders) if (t.type === 'thunder') expect(Math.abs(t.bearing ?? 99)).toBeLessThanOrEqual(Math.PI);
    expect(new Set(thunders.map((t) => (t.type === 'thunder' ? t.bearing : 0))).size).toBeGreaterThan(2);
  });

  it('wind is gusty but bounded', () => {
    const env = new Environment({ weather: 'storm' });
    let min = Infinity;
    let max = 0;
    for (let i = 0; i < 60 * 300; i++) {
      env.step(1 / 60);
      const s = Math.hypot(...env.state.wind);
      min = Math.min(min, s);
      max = Math.max(max, s);
    }
    expect(max).toBeGreaterThan(14);
    expect(max).toBeLessThan(40);
    expect(min).toBeLessThan(10);
  });

  it('is deterministic for a seed, including automatic weather', () => {
    const run = (seed: number) => {
      const bus = new TestBus();
      const env = new Environment({ seed, weather: 'rain', autoWeather: true, timeScale: 120, bus });
      const trace: string[] = [];
      for (let i = 0; i < 20000; i++) {
        env.step(1 / 30);
        if (i % 500 === 0) trace.push(JSON.stringify(env.state));
      }
      return trace.join('|') + bus.events.length;
    };
    expect(run(42)).toBe(run(42));
    expect(run(42)).not.toBe(run(43));
  });

  it('automatic weather evolves over simulated hours', () => {
    const env = new Environment({ seed: 3, weather: 'clear', autoWeather: true, timeScale: 600 });
    const seen = new Set<string>();
    for (let i = 0; i < 30 * 60 * 10; i++) {
      env.step(0.1);
      seen.add(env.state.weather);
    }
    expect(seen.size).toBeGreaterThan(2);
  });

  it('daylight: 0 at night, smooth through twilight, 1 in bright sun, reduced by overcast', () => {
    const env = new Environment({ dayOfYear: 172, weather: 'clear' });
    env.setTime(1);
    expect(env.state.daylight).toBe(0);
    let prev = 0;
    let maxStep = 0;
    for (let h = 3; h <= 8; h += 1 / 60) {
      env.setTime(h);
      maxStep = Math.max(maxStep, Math.abs(env.state.daylight - prev));
      prev = env.state.daylight;
    }
    expect(maxStep).toBeLessThan(0.03); // per minute
    env.setTime(13);
    const clear = env.state.daylight;
    expect(clear).toBeGreaterThan(0.99);
    env.setWeather('storm', 0);
    expect(env.state.daylight).toBeLessThan(clear - 0.1);
    expect(env.state.daylight).toBeGreaterThan(0.5);
    env.setWeather('overcast', 0);
    expect(env.state.daylight).toBeLessThan(clear);
  });

  it('snowCover builds in snowfall, melts slowly afterwards and is washed away by rain', () => {
    const env = new Environment({ weather: 'clear', dayOfYear: 20, timeOfDay: 13 });
    expect(env.state.snowCover).toBe(0);
    env.setWeather('snow', 0);
    env.setSnowCover(0);
    for (let i = 0; i < 20 * 60; i++) env.step(1);
    expect(env.state.snowCover).toBeGreaterThan(0.6);
    const peak = env.state.snowCover;
    env.setWeather('clear', 0);
    for (let i = 0; i < 600; i++) env.step(1);
    expect(env.state.snowCover).toBeLessThan(peak);
    expect(env.state.snowCover).toBeGreaterThan(peak - 0.7);
    env.setWeather('rain', 0);
    for (let i = 0; i < 1200; i++) env.step(1);
    expect(env.state.snowCover).toBe(0);
  });
});

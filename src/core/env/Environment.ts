import type { EnvState, IEventBus, WeatherKind } from '../contracts.ts';
import { LIEGE, brusselsUtcOffset, daysSinceJ2000, horizontalToDir, isLeapYear, moonHorizontal, moonIllumination, refraction, sunHorizontal, type Horizontal } from './astro.ts';
import { daylightLevel, naturalIlluminance, type NaturalLightInput } from './light.ts';
import { ValueNoise1D, mulberry32 } from './rng.ts';
import { WEATHER_NEXT, WEATHER_PRESETS, copyParams, type WeatherParams } from './weather.ts';

export interface EnvironmentOptions {
  /** RNG seed: same seed + same call sequence ⇒ identical states. */
  seed?: number;
  /** Calendar year used for DST rules and the moon (default 2026). */
  year?: number;
  lat?: number;
  lon?: number;
  /** Hours [0,24). Default 12. */
  timeOfDay?: number;
  /** 1..365. Default 172 (21 June). */
  dayOfYear?: number;
  /** Simulated seconds per real second for the clock, wetness and automatic weather. Default 1. */
  timeScale?: number;
  weather?: WeatherKind;
  /** Let the weather evolve by itself (Markov chain, holds of 30–120 simulated minutes). */
  autoWeather?: boolean;
  /**
   * 'civil' (default): timeOfDay is Belgian wall-clock time (CET/CEST) — sunset in June is ~22:00.
   * 'solar': timeOfDay is local mean solar time (sun highest near 12:00).
   */
  clock?: 'civil' | 'solar';
  bus?: IEventBus;
}

const K_WET = 1 / 90; // 1/s at rain = 1
const K_DRY = 1 / 2400; // 1/s base drying
const K_WASH = 1 / 600; // rail contamination washed off by heavy rain
const K_SOIL = 1 / 172800; // rail re-contaminates over ~2 dry days
const LUX_ON = 55;
const LUX_OFF = 110;
/** End of civil twilight: street lighting is on in every weather below this solar elevation (rad). */
const CIVIL_DUSK = (-6 * Math.PI) / 180;

// Fraction of homes with someone awake who wants light, by hour (index 0..24).
const OCCUPANCY = [0.18, 0.1, 0.06, 0.05, 0.05, 0.08, 0.25, 0.42, 0.36, 0.26, 0.24, 0.24, 0.26, 0.26, 0.25, 0.27, 0.33, 0.45, 0.6, 0.7, 0.72, 0.7, 0.56, 0.36, 0.18];

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

interface Pulse {
  start: number;
  dur: number;
  amp: number;
}

export class Environment {
  readonly state: EnvState;
  timeScale: number;
  autoWeather: boolean;
  readonly year: number;
  readonly lat: number;
  readonly lon: number;
  readonly clock: 'civil' | 'solar';
  bus: IEventBus | undefined;

  /** Extra outputs not in EnvState (handy for HUD/debug). */
  moonWaxing = true;
  /** 0..1 rail-head contamination (dust, grease) that makes the first moisture so slippery. */
  railContamination = 0.6;
  /** Natural horizontal illuminance, lux (sun + sky + moon + city glow). */
  illuminance = 0;
  /** Current gust strength 0..1 (render can use it for tree sway etc.). */
  gustiness = 0;
  /** Bearing of the latest lightning strike (same value as the `thunder` event), radians, yaw convention. */
  strikeBearing = 0;

  private readonly rng: () => number;
  private readonly gustNoise: ValueNoise1D;
  private readonly dirNoise: ValueNoise1D;
  private readonly from: WeatherParams = copyParams(WEATHER_PRESETS.clear, {} as WeatherParams);
  private readonly to: WeatherParams = copyParams(WEATHER_PRESETS.clear, {} as WeatherParams);
  private readonly cur: WeatherParams = copyParams(WEATHER_PRESETS.clear, {} as WeatherParams);
  private transDur = 0;
  private transT = 0;
  private realTime = 0;
  private hold = 0;
  private readonly pulses: Pulse[] = [0, 1, 2, 3].map(() => ({ start: 0, dur: 0, amp: 0 }));
  private strikeT = -1;
  private readonly hz: Horizontal = { altitude: 0, azimuth: 0 };
  private readonly mz: Horizontal = { altitude: 0, azimuth: 0 };
  private moonAlt = 0;
  private readonly lightIn: NaturalLightInput = { sunElevation: 0, moonElevation: 0, moonPhase: 0, cloudCover: 0, rain: 0, fog: 0, snow: 0 };

  constructor(opts: EnvironmentOptions = {}) {
    const seed = opts.seed ?? 1;
    this.rng = mulberry32(seed);
    this.gustNoise = new ValueNoise1D(mulberry32(seed ^ 0x9e3779b9));
    this.dirNoise = new ValueNoise1D(mulberry32(seed ^ 0x85ebca6b));
    this.year = opts.year ?? 2026;
    this.lat = opts.lat ?? LIEGE.lat;
    this.lon = opts.lon ?? LIEGE.lon;
    this.clock = opts.clock ?? 'civil';
    this.timeScale = opts.timeScale ?? 1;
    this.autoWeather = opts.autoWeather ?? false;
    this.bus = opts.bus;
    const w = opts.weather ?? 'clear';
    this.state = {
      timeOfDay: 12,
      dayOfYear: 172,
      sunDir: [0, 1, 0],
      moonDir: [0, -1, 0],
      sunElevation: 0,
      moonPhase: 0,
      weather: w,
      daylight: 1,
      cloudCover: 0,
      rain: 0,
      snow: 0,
      fog: 0,
      snowCover: 0,
      wetness: 0,
      wind: [0, 0],
      lightning: 0,
      streetLights: false,
      windowsLit: 0,
      adhesion: 1,
    };
    this.state.timeOfDay = wrap24(opts.timeOfDay ?? 12);
    this.state.dayOfYear = clampDay(opts.dayOfYear ?? 172);
    this.setWeather(w, 0);
    this.hold = this.nextHold();
    this.updateSky();
    this.updateDerived(0, true);
  }

  // ───────────── public API ─────────────

  setTime(hours: number): void {
    this.state.timeOfDay = wrap24(hours);
    this.updateSky();
    this.updateDerived(0, true);
  }

  setDay(dayOfYear: number): void {
    this.state.dayOfYear = clampDay(dayOfYear);
    this.updateSky();
    this.updateDerived(0, true);
  }

  /**
   * Change the weather. The transition runs in real seconds (not scaled by timeScale); clouds lead
   * precipitation when it builds up and lag it when it clears. transitionSeconds <= 0 switches instantly
   * and also settles the ground (wetness, rail contamination) to that weather's steady state.
   */
  setWeather(kind: WeatherKind, transitionSeconds = 90): void {
    copyParams(this.cur, this.from);
    copyParams(WEATHER_PRESETS[kind], this.to);
    this.state.weather = kind;
    if (transitionSeconds <= 0) {
      this.transDur = 0;
      this.transT = 0;
      copyParams(this.to, this.cur);
      this.settleGround();
      this.updateDerived(0, true);
    } else {
      this.transDur = transitionSeconds;
      this.transT = 0;
    }
    this.applyWeather();
  }

  /** Force the snow lying on the ground (0..1). */
  setSnowCover(c: number): void {
    this.state.snowCover = clamp01(c);
  }

  /** Force ground wetness (0..1), e.g. "it rained an hour ago". */
  setWetness(w: number): void {
    this.state.wetness = clamp01(w);
    this.updateDerived(0, true);
  }

  /** Target weather params of the current kind (read-only view). */
  get weatherTarget(): Readonly<WeatherParams> {
    return this.to;
  }

  /** 0..1 progress of the running weather transition (1 when settled). */
  get transitionProgress(): number {
    return this.transDur <= 0 ? 1 : Math.min(1, this.transT / this.transDur);
  }

  /** Advance by dt real seconds. */
  step(dt: number): void {
    if (dt <= 0) return;
    const worldDt = dt * this.timeScale;
    const s = this.state;
    this.realTime += dt;

    // Clock.
    let t = s.timeOfDay + worldDt / 3600;
    while (t >= 24) {
      t -= 24;
      s.dayOfYear = s.dayOfYear >= 365 ? 1 : s.dayOfYear + 1;
    }
    while (t < 0) {
      t += 24;
      s.dayOfYear = s.dayOfYear <= 1 ? 365 : s.dayOfYear - 1;
    }
    s.timeOfDay = t;

    // Weather transition.
    if (this.transDur > 0 && this.transT < this.transDur) {
      this.transT = this.transT + dt > this.transDur - 1e-9 ? this.transDur : this.transT + dt;
      this.blend(this.transT / this.transDur);
    }
    if (this.autoWeather) {
      this.hold -= worldDt;
      if (this.hold <= 0) {
        this.hold = this.nextHold();
        const next = this.pickNext();
        this.setWeather(next, Math.min(900, Math.max(30, 900 / Math.max(1, this.timeScale))));
      }
    }
    this.applyWeather();
    this.updateLightning(dt);
    this.updateSky();
    this.updateGround(worldDt);
    this.updateDerived(worldDt, false);
  }

  // ───────────── internals ─────────────

  private nextHold(): number {
    return 1800 + this.rng() * 5400;
  }

  private pickNext(): WeatherKind {
    const table = WEATHER_NEXT[this.state.weather];
    let total = 0;
    for (const k in table) total += table[k as WeatherKind] ?? 0;
    let r = this.rng() * total;
    for (const k in table) {
      r -= table[k as WeatherKind] ?? 0;
      if (r <= 0) return k as WeatherKind;
    }
    return this.state.weather;
  }

  private blend(p: number): void {
    const a = this.from;
    const b = this.to;
    const c = this.cur;
    // Clouds come before rain and leave after it.
    const upLead = smooth(0, 0.65, p);
    const downLead = smooth(0.35, 1, p);
    const upLag = smooth(0.35, 1, p);
    const downLag = smooth(0, 0.6, p);
    const mid = smooth(0, 1, p);
    c.cloudCover = a.cloudCover + (b.cloudCover - a.cloudCover) * (b.cloudCover > a.cloudCover ? upLead : downLead);
    c.rain = a.rain + (b.rain - a.rain) * (b.rain > a.rain ? upLag : downLag);
    c.snow = a.snow + (b.snow - a.snow) * (b.snow > a.snow ? upLag : downLag);
    c.lightningRate = a.lightningRate + (b.lightningRate - a.lightningRate) * (b.lightningRate > a.lightningRate ? upLag : downLag);
    c.fog = a.fog + (b.fog - a.fog) * mid;
    c.windSpeed = a.windSpeed + (b.windSpeed - a.windSpeed) * mid;
    c.gust = a.gust + (b.gust - a.gust) * mid;
  }

  private applyWeather(): void {
    const s = this.state;
    const c = this.cur;
    s.cloudCover = clamp01(c.cloudCover);
    s.rain = clamp01(c.rain);
    s.snow = clamp01(c.snow);
    s.fog = clamp01(c.fog);
    // Wind: prevailing south-westerly (blowing toward north-east), slowly veering, with gusts.
    const tt = this.realTime;
    const dir = Math.atan2(-1, 1) + 0.6 * this.dirNoise.fbm(tt / 420);
    const g = this.gustNoise.fbm(tt / 3.5);
    const gust = Math.max(0, g) ** 1.4 * 2.2;
    this.gustiness = clamp01(gust * c.gust);
    const speed = c.windSpeed * Math.max(0.2, 1 + c.gust * (gust - 0.3));
    s.wind[0] = Math.cos(dir) * speed;
    s.wind[1] = Math.sin(dir) * speed;
  }

  private updateLightning(dt: number): void {
    const s = this.state;
    const rate = this.cur.lightningRate;
    if (this.strikeT < 0 && rate > 0 && this.rng() < rate * dt) {
      this.strikeT = 0;
      const distance = 400 * Math.pow(25, this.rng()); // 0.4 – 10 km, log-uniform
      const base = Math.min(1, Math.max(0.15, 1.25 / (1 + Math.pow(distance / 2500, 1.3))));
      const n = 1 + Math.floor(this.rng() * 4);
      let start = 0;
      let amp = base;
      for (let i = 0; i < 4; i++) {
        const p = this.pulses[i];
        if (i < n) {
          p.start = start;
          p.dur = 0.035 + this.rng() * 0.06;
          p.amp = amp;
          start += p.dur + 0.03 + this.rng() * 0.12;
          amp *= 0.45 + this.rng() * 0.5;
        } else p.amp = 0;
      }
      // Strike direction in the world frame (yaw convention: 0 = north/-Z, counter-clockwise positive), in (-pi, pi].
      const bearing = (this.rng() * 2 - 1) * Math.PI;
      this.strikeBearing = bearing;
      this.bus?.emit({ type: 'thunder', distance, bearing });
    }
    if (this.strikeT >= 0) {
      this.strikeT += dt;
      let v = 0;
      let alive = false;
      for (const p of this.pulses) {
        if (p.amp <= 0) continue;
        const x = this.strikeT - p.start;
        if (x < -1e-6) {
          alive = true;
          continue;
        }
        if (x < p.dur * 4) alive = true;
        const e = x < 0.008 ? x / 0.008 : Math.exp(-(x - 0.008) / p.dur);
        v = Math.max(v, p.amp * e);
      }
      s.lightning = v < 0.01 ? 0 : v;
      if (!alive) {
        this.strikeT = -1;
        s.lightning = 0;
      }
    } else s.lightning = 0;
  }

  private updateSky(): void {
    const s = this.state;
    const local = s.timeOfDay;
    const utc = this.clock === 'civil' ? local - brusselsUtcOffset(this.year, s.dayOfYear, local) : local - this.lon / 15;
    const doy = Math.min(s.dayOfYear, isLeapYear(this.year) ? 366 : 365);
    const d = daysSinceJ2000(this.year, doy, utc);
    sunHorizontal(d, this.lat, this.lon, this.hz);
    const sunAlt = this.hz.altitude + refraction(this.hz.altitude);
    s.sunElevation = sunAlt;
    horizontalToDir(sunAlt, this.hz.azimuth, s.sunDir);
    moonHorizontal(d, this.lat, this.lon, this.mz);
    this.moonAlt = this.mz.altitude + refraction(this.mz.altitude);
    horizontalToDir(this.moonAlt, this.mz.azimuth, s.moonDir);
    const ill = moonIllumination(d);
    s.moonPhase = ill.fraction;
    this.moonWaxing = ill.waxing;
  }

  private moistureRate(rain: number, snow: number, fog: number): number {
    return (rain + 0.25 * snow) * K_WET + Math.max(0, fog - 0.5) * 0.03 * K_WET;
  }

  private dryRate(): number {
    const s = this.state;
    const sun = Math.max(0, Math.sin(s.sunElevation)) * (1 - 0.8 * s.cloudCover);
    const wind = Math.hypot(s.wind[0], s.wind[1]);
    return K_DRY * (0.35 + 1.4 * sun + 0.08 * wind) * (1 - 0.7 * s.fog);
  }

  private updateGround(worldDt: number): void {
    const s = this.state;
    // Fog dampens surfaces but never makes puddles.
    const wetIn = this.moistureRate(s.rain, s.snow, s.wetness < 0.3 ? s.fog : 0);
    const precip = s.rain + 0.25 * s.snow;
    const dry = this.dryRate() * (1 - Math.min(1, precip * 8));
    // Exact integration of dw/dt = a(1-w) - b w over the step (stable for any timeScale).
    const a = wetIn;
    const b = dry;
    if (a + b > 0) {
      const eq = a / (a + b);
      s.wetness = eq + (s.wetness - eq) * Math.exp(-(a + b) * worldDt);
    }
    // Snow lying on the ground: builds up in snowfall (full cover after ~7 min of heavy snow), melts when the snow has
    // stopped (faster in sunshine), is washed away by rain.
    const melt = s.snow < 0.05 ? (1 + 2 * Math.max(0, s.sunDir[1])) / 2400 : 0;
    s.snowCover = clamp01(s.snowCover + worldDt * (s.snow / 400 - melt - s.rain / 300));
    // Rail contamination: washed off by sustained rain, rebuilds slowly when the rail is dry.
    const wash = s.rain * K_WASH * smooth(0.3, 0.8, s.wetness);
    const soil = s.wetness < 0.15 ? K_SOIL : 0;
    if (wash + soil > 0) {
      const eq = soil / (wash + soil);
      this.railContamination = eq + (this.railContamination - eq) * Math.exp(-(wash + soil) * worldDt);
    }
  }

  private settleGround(): void {
    const c = this.cur;
    const a = this.moistureRate(c.rain, c.snow, c.fog);
    const s = this.state;
    s.cloudCover = c.cloudCover;
    s.fog = c.fog;
    if (c.snow > 0.2) s.snowCover = Math.min(1, c.snow * 1.1);
    else if (c.rain > 0.2) s.snowCover = 0;
    const b = this.dryRate() * (1 - Math.min(1, (c.rain + 0.25 * c.snow) * 8));
    s.wetness = a + b > 0 ? a / (a + b) : 0;
    if (c.rain + c.snow < 0.02) s.wetness = Math.min(s.wetness, 0.3);
    if (c.rain > 0.3) this.railContamination = 0.05;
    else if (s.wetness < 0.15) this.railContamination = Math.max(this.railContamination, 0.6);
  }

  private updateDerived(_worldDt: number, jump: boolean): void {
    const s = this.state;
    const L = this.lightIn;
    L.sunElevation = s.sunElevation;
    L.moonElevation = this.moonAlt;
    L.moonPhase = s.moonPhase;
    L.cloudCover = s.cloudCover;
    L.rain = s.rain;
    L.fog = s.fog;
    L.snow = s.snow;
    s.daylight = daylightLevel(s.sunElevation, s.cloudCover, s.rain, s.fog, s.snow);
    const lux = naturalIlluminance(L);
    this.illuminance = lux;
    // Photocell with hysteresis; on a discontinuous jump (setTime) use the midpoint. Real cells read the (shaded, vertical)
    // street-level light and the perceived gloom of a heavy overcast / rain / fog is far darker than the horizontal lux
    // suggests, so the thresholds rise with the weather: lamps come on up to ~8x brighter (≈25 min before sunset in a June
    // downpour), and are in every case on by the end of civil twilight (sun below -6°).
    const gloom = clamp01(Math.pow(s.cloudCover, 2) * (0.55 + 0.45 * Math.max(s.rain, s.fog)) + 0.6 * Math.min(1, s.snow) + 0.5 * Math.min(1, s.fog));
    const onLux = LUX_ON * (1 + 7 * gloom);
    const offLux = LUX_OFF * (1 + 7 * gloom);
    if (s.sunElevation < CIVIL_DUSK) s.streetLights = true;
    else if (jump) s.streetLights = lux < Math.sqrt(onLux * offLux);
    else if (s.streetLights && lux > offLux) s.streetLights = false;
    else if (!s.streetLights && lux < onLux) s.streetLights = true;

    // Windows: occupancy over the day × need for artificial light.
    const h = s.timeOfDay;
    const i = Math.floor(h);
    const f = h - i;
    const occ = OCCUPANCY[i] + (OCCUPANCY[i + 1] - OCCUPANCY[i]) * (f * f * (3 - 2 * f));
    const dark = clamp01((Math.log10(3000) - Math.log10(lux)) / (Math.log10(3000) - Math.log10(20)));
    s.windowsLit = clamp01(occ * (0.1 + 0.9 * dark));

    // Rail adhesion multiplier.
    const w = s.wetness;
    const paste = smooth(0.02, 0.12, w) * (1 - smooth(0.35, 0.8, w)); // thin moisture + contamination
    const doy = s.dayOfYear;
    const leaves = doy >= 270 && doy <= 340 ? Math.sin(((doy - 270) / 70) * Math.PI) : 0;
    let adh = 1 - 0.28 * w - 0.45 * this.railContamination * paste - 0.3 * leaves * smooth(0.05, 0.3, w) - 0.35 * Math.min(1, s.snow * 1.5);
    adh = Math.min(1, Math.max(0.2, adh));
    s.adhesion = adh;
  }
}

function wrap24(h: number): number {
  const r = h % 24;
  return r < 0 ? r + 24 : r;
}

function clampDay(d: number): number {
  return Math.min(365, Math.max(1, Math.round(d)));
}


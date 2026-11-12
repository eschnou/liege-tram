/**
 * Shared contracts between all modules. OWNED BY THE ORCHESTRATOR — do not edit from a module;
 * propose changes in your report instead. Module-local extensions belong in the module.
 *
 * Coordinate frame (everywhere: data files, core, render): local tangent plane in metres,
 * +X = east, +Y = up, +Z = south (north is -Z). Right-handed, identical to three.js world space.
 * Units are SI: metres, seconds, m/s, m/s², newtons, radians. Speeds shown to humans are km/h.
 */

export type Vec2 = [x: number, z: number];
export type Vec3 = [x: number, y: number, z: number];

// ───────────────────────── Track ─────────────────────────

export interface TrackSample {
  /** Arc-length position along the track, metres from its start. */
  s: number;
  /** Top-of-rail centreline position. */
  pos: Vec3;
  /** Unit tangent, pointing toward increasing s. */
  tangent: Vec3;
  /** Signed horizontal curvature in 1/m; positive = curving to the left when travelling toward +s. */
  curvature: number;
  /** Gradient as rise/run; positive = uphill toward +s. */
  grade: number;
}

export type TrackSurface = 'grass' | 'paved' | 'asphalt' | 'ballast' | 'concrete';

export interface ITrackPath {
  readonly id: string;
  readonly length: number;
  /** Clamps s to [0, length]. Reuses `out` when given (hot path, no allocation). */
  sample(s: number, out?: TrackSample): TrackSample;
  /** Line speed limit in m/s at s. */
  speedLimitAt(s: number): number;
  surfaceAt(s: number): TrackSurface;
  /** False on catenary-free sections (run on battery, pantograph lowered). */
  hasCatenaryAt(s: number): boolean;
}

// ───────────────────────── Tram: driver inputs ─────────────────────────

/**
 * Everything the driver can act on. Produced by src/input (keyboard, gamepad, XR hands),
 * consumed by the core tram model each fixed step. Plain data so it can be recorded/replayed.
 */
export interface TramControlState {
  /** Combined traction/brake master controller: -1 = full service brake, 0 = coast, +1 = full traction. */
  master: number;
  /** Emergency brake mushroom latched. */
  emergency: boolean;
  /** Dead-man's vigilance device currently held. */
  deadman: boolean;
  /** Reverser key: 1 forward, 0 neutral, -1 reverse. */
  reverser: -1 | 0 | 1;
  /** Pantograph raise command. */
  pantographUp: boolean;
  /** Momentary controls (true while held). */
  bell: boolean;
  horn: boolean;
  sand: boolean;
  /** Magnetic track brake manual application. */
  trackBrake: boolean;
  /** Door side released to passengers; doors actually open only when released and at standstill. */
  doorRelease: 'none' | 'left' | 'right' | 'both';
  /** Momentary: forced close + lock request. */
  doorClose: boolean;
  wiper: 0 | 1 | 2;
  /** 0 off, 1 dipped, 2 main beam. */
  headlights: 0 | 1 | 2;
  /** -1 left, 0 off, 1 right, 2 hazard. */
  indicators: -1 | 0 | 1 | 2;
  cabLight: boolean;
  saloonLights: boolean;
}

// ───────────────────────── Tram: simulated state ─────────────────────────

export interface ModulePose {
  /** Centre of the car-body module at floor height. */
  pos: Vec3;
  /** Heading about +Y, radians; 0 = facing -Z (north), positive = counter-clockwise seen from above. */
  yaw: number;
  pitch: number;
  roll: number;
}

export type DoorPhase = 'closed' | 'released' | 'opening' | 'open' | 'warning' | 'closing';

export interface TramState {
  trackId: string;
  /** Arc-length of the leading end of the vehicle (driver's nose). */
  s: number;
  /** Signed speed along the track, m/s. */
  v: number;
  /** Longitudinal acceleration, m/s². */
  a: number;
  /** Rate of change of acceleration, m/s³ (comfort / body sway cue). */
  jerk: number;
  /** Net tractive effort at the wheels, N (negative while electrically braking). */
  tractionForce: number;
  /** Friction + magnetic brake force, N (>= 0). */
  brakeForce: number;
  /** -1..1 normalised motor/inverter load (sign = regenerating). Drives the traction whine. */
  motorLoad: number;
  /** Motor electrical frequency proxy, 0..1 of max speed. */
  motorSpeed: number;
  /** 0..1 wheel slip/slide intensity. */
  slip: number;
  /** 0..1 flange squeal intensity (tight curve + speed). */
  squeal: number;
  /** Overhead line voltage seen at the pantograph, V (0 when lowered). */
  lineVoltage: number;
  /** 0 lowered .. 1 fully raised in contact. */
  pantograph: number;
  /** Where traction/auxiliary power currently comes from. */
  powerSource: 'line' | 'battery' | 'none';
  /** On-board traction battery state of charge, 0..1. */
  battery: number;
  /** Holding (parking) brake applied at standstill. */
  holdingBrake: boolean;
  /** Indicator lamps currently in the lit half of their flash cycle. */
  indicatorLit: boolean;
  sanding: boolean;
  trackBrakeApplied: boolean;
  emergencyApplied: boolean;
  /** Vigilance alarm: 0 quiet, 1 warning sounding, 2 penalty brake. */
  vigilance: 0 | 1 | 2;
  doorsLeft: { phase: DoorPhase; open: number };
  doorsRight: { phase: DoorPhase; open: number };
  /** True when all doors are closed and locked (traction interlock). */
  doorsLocked: boolean;
  /** One pose per car-body module, front to rear. */
  modules: ModulePose[];
  /** Arc-length of each bogie centre, front to rear. */
  bogies: number[];
  /** Lateral body sway in metres and its velocity, for cab camera and suspension animation. */
  sway: number;
  passengers: number;
  /** Total distance run, metres. */
  odometer: number;
}

/** Static description of the vehicle. Values for the CAF Urbos used in Liège live in src/core/tram. */
export interface TramSpec {
  name: string;
  /** Module lengths front to rear, metres. */
  moduleLengths: number[];
  /** Distance from the nose to each bogie centre, metres. */
  bogieOffsets: number[];
  /** Which bogies are motored. */
  motored: boolean[];
  width: number;
  height: number;
  floorHeight: number;
  gauge: number;
  wheelDiameter: number;
  emptyMass: number;
  maxPassengers: number;
  maxSpeed: number;
  maxPower: number;
  maxTractiveEffort: number;
  serviceDecel: number;
  emergencyDecel: number;
  maxAccel: number;
  jerkLimit: number;
  doorsPerSide: number;
  seats: number;
  /** Nominal overhead line voltage, V DC. */
  lineVoltage: number;
  /** Usable traction battery energy, joules. */
  batteryCapacity: number;
  /** Traction power available on battery, W. */
  batteryPower: number;
}

// ───────────────────────── Environment ─────────────────────────

export type WeatherKind = 'clear' | 'partlyCloudy' | 'overcast' | 'drizzle' | 'rain' | 'storm' | 'fog' | 'snow';

export interface EnvState {
  /** Local civil (wall-clock, CET/CEST) time, hours [0, 24). */
  timeOfDay: number;
  /** 1..365. */
  dayOfYear: number;
  /** Unit vector from the scene toward the sun / moon, world frame. */
  sunDir: Vec3;
  moonDir: Vec3;
  /** Radians above the horizon (negative = below). */
  sunElevation: number;
  /** 0 new .. 1 full. */
  moonPhase: number;
  weather: WeatherKind;
  /** 0..1 natural light level: 0 = full night, 1 = bright day (smooth through twilight, reduced by heavy overcast). */
  daylight: number;
  /** All 0..1. */
  cloudCover: number;
  rain: number;
  snow: number;
  fog: number;
  /** 0..1 snow lying on the ground. */
  snowCover: number;
  /** Ground wetness, lags behind rain and dries slowly. */
  wetness: number;
  /** Horizontal wind, m/s. */
  wind: Vec2;
  /** 0..1, >0 for the frame(s) a lightning flash is visible. */
  lightning: number;
  /** Street lighting / illuminated signs switched on. */
  streetLights: boolean;
  /** 0..1 fraction of building windows lit. */
  windowsLit: number;
  /** Rail adhesion coefficient multiplier 0..1 (wet leaves, rain, ice). */
  adhesion: number;
}

// ───────────────────────── Events ─────────────────────────

/** Discrete things that happened this step. Emitted by core, consumed by audio / ui / render. */
export type SimEvent =
  | { type: 'bell'; on: boolean }
  | { type: 'horn'; on: boolean }
  | { type: 'doorChime'; kind: 'release' | 'open' | 'closeWarning' | 'closed' }
  | { type: 'doorMotion'; side: 'left' | 'right'; opening: boolean }
  | { type: 'pantograph'; up: boolean }
  | { type: 'railJoint'; bogie: number; speed: number }
  | { type: 'pointsClatter'; bogie: number; speed: number }
  | { type: 'emergencyBrake'; on: boolean }
  | { type: 'trackBrake'; on: boolean }
  | { type: 'sanding'; on: boolean }
  | { type: 'vigilance'; level: 0 | 1 | 2 }
  | { type: 'wiper'; stroke: 'out' | 'back' }
  | { type: 'indicatorTick'; on: boolean }
  | { type: 'switchClick'; control: string }
  | { type: 'stationApproach'; stationId: string; name: string }
  | { type: 'stationArrived'; stationId: string; name: string; stopError: number }
  | { type: 'stationDeparted'; stationId: string }
  | { type: 'announcement'; text: string; lang: 'fr' | 'nl' | 'en' }
  | { type: 'overspeed'; limit: number; speed: number }
  | { type: 'signalPassedAtDanger'; signalId: string }
  | { type: 'collision'; with: 'car' | 'pedestrian' | 'tram' | 'buffer'; speed: number }
  | { type: 'thunder'; distance: number; /** Compass-style heading of the strike in the world frame, radians (yaw convention). */ bearing?: number }
  | { type: 'powerSource'; source: 'line' | 'battery' | 'none' }
  | { type: 'score'; reason: string; delta: number };

export interface IEventBus {
  emit(e: SimEvent): void;
  on<T extends SimEvent['type']>(type: T, fn: (e: Extract<SimEvent, { type: T }>) => void): () => void;
  onAny(fn: (e: SimEvent) => void): () => void;
}

// ───────────────────────── Rendering context ─────────────────────────

/** 'quest' = standalone headset budget (no post-processing, ~150k tris, 72 Hz stereo). */
export type QualityTier = 'quest' | 'low' | 'medium' | 'high' | 'ultra';

export interface QualitySettings {
  tier: QualityTier;
  shadows: boolean;
  shadowMapSize: number;
  postProcessing: boolean;
  /** Metres. */
  drawDistance: number;
  /** 0..1 scale for instance counts (trees, pedestrians, cars, rain drops). */
  density: number;
  maxDynamicLights: number;
  textureSize: number;
  pixelRatioCap: number;
}

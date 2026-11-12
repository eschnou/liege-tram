/** Tuning constants of the vehicle model (everything not already in `TramSpec`). SI units. */
export interface TramTuning {
  /** kg per passenger. */
  passengerMass: number;
  /** Equivalent mass factor for rotating parts (wheels, gears, rotors). */
  rotatingMassFactor: number;

  // Running resistance: W * (r0 + r1 * v) + aeroK * v^2 (W = weight in N, v in m/s)
  rollR0: number;
  rollR1: number;
  /** 0.5 * rho * Cd * A, N / (m/s)^2. */
  aeroK: number;
  /** Curve resistance per unit weight = curveK * min(curvature, 1 / curveRMin). */
  curveK: number;
  curveRMin: number;

  // Adhesion, Curtius-Kniffler: mu = muA + muB / (v_kmh + muC), scaled by env.adhesion
  muA: number;
  muB: number;
  muC: number;
  /** Fraction of mu lost at wetness = 1 (on top of env.adhesion). */
  wetnessMuLoss: number;
  muMax: number;
  /** Sanding: mu += sandLevel * max(sandRelGain * mu, sandAbsGain). */
  sandRelGain: number;
  sandAbsGain: number;
  /** Seconds for the sand to reach the rail / to wear off. */
  sandRise: number;
  sandFall: number;
  /** Effort is cut to this fraction of the adhesion limit while slipping/sliding (wheel-slip protection)... */
  slipCut: number;
  /** ...and normal operation resumes when the demand drops below this fraction. */
  slipRelease: number;

  // Braking
  /** Electro-dynamic brake: fully faded below edFadeV0, full above edFadeV1 (m/s). */
  edFadeV0: number;
  edFadeV1: number;
  /** ED brake power limit as a multiple of spec.maxPower. */
  edPowerFactor: number;
  /** Magnetic track brake force (N), reached over trackBrakeRamp seconds. */
  trackBrakeForce: number;
  trackBrakeRamp: number;
  /** Friction brake pressure response time constants (s), applying / releasing. */
  frictionTauUp: number;
  frictionTauDown: number;
  /** Emergency brake: delay before the build-up starts (s) and build-up jerk (m/s^3). */
  emergencyDelay: number;
  emergencyJerk: number;
  /** Below this speed (m/s) the holding brake takes over. */
  holdSpeed: number;
  /** Service brake taper for a jerk-free stop: decel limit = base + gain * v (m/s^2, 1/s). */
  stopTaperBase: number;
  stopTaperGain: number;
  /** Master controller dead band. */
  masterDeadband: number;

  // Electrical
  lineVoltageNominal: number;
  /** Equivalent supply resistance, ohm (sag = I * R). */
  lineResistance: number;
  auxPower: number;
  drivelineEfficiency: number;
  pantographRaiseTime: number;
  pantographLowerTime: number;
  /** Distance from the nose to the pantograph (first passenger module), m. */
  pantographOffset: number;
  /** Traction battery: charging power from the line (W) up to `batteryTaperSoc`, then tapering to 0 at full. */
  batteryChargePower: number;
  batteryTaperSoc: number;
  /** Charge efficiency into the battery (line charging and regeneration). */
  batteryEfficiency: number;
  /** Traction power on battery is derated linearly below this state of charge. */
  batteryDerateSoc: number;

  // Dead-man
  vigilanceMovingSpeed: number;
  vigilanceWarnDelay: number;
  vigilancePenaltyDelay: number;

  // Doors
  doorStandstillSpeed: number;
  doorAutoOpenDelay: number;
  doorOpenTime: number;
  doorWarningTime: number;
  doorCloseTime: number;

  // Ride
  swayFrequency: number;
  swayDamping: number;
  /** RMS lateral acceleration from track irregularities at >= 10 m/s (m/s^2). */
  irregularityAccel: number;
  swayMax: number;
  /** Sway velocity kicks (m/s) from rail joints and turnouts. */
  jointKick: number;
  pointsKick: number;
  /** Rail joints: spacing on jointed track (m) and the surfaces that are jointed. */
  jointSpacing: number;
  jointedSurfaces: readonly string[];

  // Cab fittings
  indicatorHalfPeriod: number;
  wiperPeriods: readonly [number, number, number];
}

export const DEFAULT_TUNING: TramTuning = {
  passengerMass: 75,
  rotatingMassFactor: 1.07,

  rollR0: 0.0025,
  rollR1: 0.0001,
  aeroK: 4.0,
  curveK: 0.55,
  curveRMin: 20,

  muA: 0.161,
  muB: 7.5,
  muC: 44,
  wetnessMuLoss: 0.15,
  muMax: 0.35,
  sandRelGain: 0.6,
  sandAbsGain: 0.06,
  sandRise: 0.8,
  sandFall: 1.5,
  slipCut: 0.85,
  slipRelease: 0.8,

  edFadeV0: 0.3,
  edFadeV1: 1.5,
  edPowerFactor: 1.1,
  trackBrakeForce: 65_000,
  trackBrakeRamp: 0.3,
  frictionTauUp: 0.15,
  frictionTauDown: 0.1,
  emergencyDelay: 0.2,
  emergencyJerk: 5,
  holdSpeed: 0.008,
  stopTaperBase: 0.08,
  stopTaperGain: 2.2,
  masterDeadband: 0.02,

  lineVoltageNominal: 750,
  lineResistance: 0.06,
  auxPower: 30_000,
  drivelineEfficiency: 0.9,
  pantographRaiseTime: 4,
  pantographLowerTime: 3,
  pantographOffset: 11,
  batteryChargePower: 150_000,
  batteryTaperSoc: 0.8,
  batteryEfficiency: 0.95,
  batteryDerateSoc: 0.05,

  vigilanceMovingSpeed: 0.5,
  vigilanceWarnDelay: 2.5,
  vigilancePenaltyDelay: 2.5,

  doorStandstillSpeed: 0.1,
  doorAutoOpenDelay: 1.0,
  doorOpenTime: 2.4,
  doorWarningTime: 2.0,
  doorCloseTime: 3.0,

  swayFrequency: 0.9,
  swayDamping: 0.3,
  irregularityAccel: 0.2,
  swayMax: 0.08,
  jointKick: 0.004,
  pointsKick: 0.02,
  jointSpacing: 18,
  jointedSurfaces: ['ballast', 'grass'],

  indicatorHalfPeriod: 1 / 3,
  wiperPeriods: [0, 2.4, 1.2],
};

export interface TramOptions {
  /** Seeds track irregularities and joint placement (default 1). */
  seed?: number;
  /** Initial battery state of charge, 0..1 (default 0.8). */
  battery?: number;
  /** Initial passenger count (default 90). */
  passengers?: number;
  tuning?: Partial<TramTuning>;
}

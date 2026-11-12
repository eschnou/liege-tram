/**
 * CAF Urbos as delivered for Liège line T1 (7 modules, 100 % low floor, bidirectional).
 * OWNED BY THE ORCHESTRATOR. Layout: C1 – S1 – B1 – S2 – B2 – S3 – C2 where C = cab module on a bogie,
 * S = suspended passenger module (two double doors per side), B = short intermediate module on a bogie.
 * Geometry is a best estimate pending docs/reference/vehicle.md; models must read these values, not hard-code them.
 */
import type { TramSpec } from '../contracts.ts';

export const URBOS_LIEGE: TramSpec = {
  name: 'CAF Urbos — TEC Liège T1',
  moduleLengths: [7.0, 8.2, 3.4, 8.2, 3.4, 8.2, 7.0], // 45.4 m
  bogieOffsets: [4.7, 16.9, 28.5, 40.7],
  motored: [true, true, false, true],
  width: 2.65,
  height: 3.6,
  floorHeight: 0.35,
  gauge: 1.435,
  wheelDiameter: 0.59,
  emptyMass: 64_000,
  maxPassengers: 310,
  maxSpeed: 70 / 3.6,
  maxPower: 720_000,
  maxTractiveEffort: 105_000,
  serviceDecel: 1.3,
  emergencyDecel: 2.8,
  maxAccel: 1.2,
  jerkLimit: 1.2,
  doorsPerSide: 8,
  seats: 62,
  lineVoltage: 750,
  batteryCapacity: 45 * 3.6e6, // ~45 kWh usable, estimate (not published)
  batteryPower: 500_000, // estimate
};

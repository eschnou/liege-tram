/**
 * Per-pano pose corrections (written by calibrate.ts). Consumer 360° cameras are not level (helmet, bike, mast) and
 * their compass / GPS are a few degrees / metres off, which is enough to skew a rectified wall badly.
 *
 * Frames: the "pano frame" is the equirectangular image as stored (x right, y up, -z towards the image centre); the
 * "level frame" is the same after the tilt correction (y = true up); the world is x east, y up, z south.
 */
import { existsSync, readFileSync } from 'node:fs';
import { CACHE } from './world.ts';

export interface PoseFix {
  /** True up expressed in the pano frame (unit). [0, 1, 0] = the camera was level. */
  up: [number, number, number];
  /** Added to the metadata azimuth, degrees. */
  dYaw: number;
  /** Added to the metadata position, metres. */
  dx: number;
  dz: number;
  /** Tilt of the camera, degrees (information). */
  tilt: number;
  /** Alignment quality: share of straight edges explained by the vertical direction, and contrast of the heading peak. */
  vScore: number;
  yawScore: number;
  /** Heading as found in the picture, before the sequence pass (degrees added to the metadata azimuth). */
  dYawImage?: number;
  /** 'image' = heading from the picture, 'motion' = from the direction of travel of the sequence. */
  yawFrom?: 'image' | 'motion';
  /** Heading could not be trusted (turning on the spot, no usable picture evidence): do not use this pano. */
  bad?: boolean;
}

export const POSES_FILE = `${CACHE}/poses.json`;

export function loadPoses(file = POSES_FILE): Map<string, PoseFix> {
  if (!existsSync(file)) return new Map();
  return new Map(Object.entries(JSON.parse(readFileSync(file, 'utf8')) as Record<string, PoseFix>));
}

export type Mat3 = [number, number, number, number, number, number, number, number, number];

/** Rotation (row-major) taking the unit vector `up` onto +Y by the shortest arc: pano frame → level frame. */
export function tiltMatrix(up: readonly number[]): Mat3 {
  const [x, y, z] = up;
  // Rodrigues about k = up × Y = (-z, 0, x) / s, angle acos(y)
  const s = Math.hypot(x, z);
  if (s < 1e-9) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const ax = -z / s, az = x / s;
  const c = y, si = s, t = 1 - c;
  return [
    t * ax * ax + c, -si * az, t * ax * az,
    si * az, c, -si * ax,
    t * ax * az, si * ax, t * az * az + c,
  ];
}

/**
 * World direction → pixel coordinates (floating) in an equirectangular image of size W x H.
 * `az` is the corrected azimuth of the image centre in radians, `R` the tilt matrix (pano → level).
 */
export function worldToPano(dx: number, dy: number, dz: number, az: number, R: Mat3, W: number, H: number, out: Float64Array): void {
  const ca = Math.cos(az), sa = Math.sin(az);
  // world → level
  const X = ca * dx + sa * dz, Y = dy, Z = -sa * dx + ca * dz;
  // level → pano (transpose of R)
  const px = R[0] * X + R[3] * Y + R[6] * Z;
  const py = R[1] * X + R[4] * Y + R[7] * Z;
  const pz = R[2] * X + R[5] * Y + R[8] * Z;
  const yaw = Math.atan2(px, -pz);
  const pitch = Math.atan2(py, Math.hypot(px, pz));
  out[0] = (yaw / (2 * Math.PI) + 0.5) * W - 0.5;
  out[1] = (0.5 - pitch / Math.PI) * H - 0.5;
}

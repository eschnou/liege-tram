/**
 * Articulated-vehicle geometry (allocation-free).
 *
 * Layout along the vehicle, measured from the nose backwards (x grows toward the tail):
 *   module j occupies [xf_j, xf_j + L_j]; the joint between module j and j+1 sits at x = xf_{j+1};
 *   bogie i sits at x = bogieOffsets[i] and follows the track at arc-length  nose.s - bogieOffsets[i].
 *
 * Modules standing on a bogie (C1, B1, B2, C2 in the Urbos) are rigid bodies pivoting on it: the body axis is the
 * track tangent at the bogie (several bogies inside one module: the chord between the first and the last), so a
 * point at distance x is `bogiePos + axis * (xBogie - x)`. The cab overhang therefore swings outward in curves and
 * a module stands off the rail by d^2 * curvature / 2 at distance d from its bogie, like the real thing.
 *
 * Articulation joints are the points where the bodies meet. A joint is computed from the neighbouring module that
 * stands on a bogie (average when both do). Suspended modules (S1..S3) have no bogie: they span between the joints
 * of their neighbours. Their centre is the midpoint of the two joints, their axis the line joint-to-joint, so they
 * yaw and pitch with the vehicle through curves and over crests/sags. A suspended module's ends end up a few cm
 * from the joints (hinge distance is not exactly its length when the neighbours are skewed).
 *
 * If track ends before a bogie, the track is extended straight so the vehicle can overhang the end without NaN.
 *
 * Pose conventions (see ModulePose): yaw = atan2(-dx, -dz) of the module axis (pointing at the nose), pitch > 0 is
 * nose up, roll = 0 (the track has no cant; lateral sway is `TramState.sway`, applied by the renderer).
 * `pos` is the module centre at floor height (rail top + spec.floorHeight).
 */
import type { ITrackPath, TrackSample, TramSpec, TramState } from '../contracts.ts';
import { createTrackSample } from '../track/path.ts';

export class Articulation {
  /** Aggregates over the bogies, refreshed by `update`. */
  meanCurvature = 0;
  meanAbsCurvature = 0;
  maxAbsCurvature = 0;
  meanGrade = 0;

  private readonly spec: TramSpec;
  private readonly track: ITrackPath;
  private readonly nMod: number;
  private readonly nBog: number;
  private readonly xFront: Float64Array;
  /** Index of the module each bogie lies in. */
  private readonly bogieModule: Int32Array;
  /** First/last bogie index in each module, -1 if suspended. */
  private readonly firstBogie: Int32Array;
  private readonly lastBogie: Int32Array;

  private readonly bp: Float64Array; // bogie rail positions (3 each)
  private readonly bt: Float64Array; // bogie tangents
  private readonly origin: Float64Array; // per supported module: pivot point (3)
  private readonly axis: Float64Array; // per supported module: unit axis toward the nose (3)
  private readonly xOrigin: Float64Array;
  private readonly hinge: Float64Array; // per joint (3)
  private readonly tmp: TrackSample = createTrackSample();
  /** Pose of each module for external inspection (axis direction), same layout as `axis`. */
  readonly moduleAxis: Float64Array;

  constructor(spec: TramSpec, track: ITrackPath) {
    this.spec = spec;
    this.track = track;
    this.nMod = spec.moduleLengths.length;
    this.nBog = spec.bogieOffsets.length;
    this.xFront = new Float64Array(this.nMod + 1);
    for (let j = 0; j < this.nMod; j++) this.xFront[j + 1] = this.xFront[j] + spec.moduleLengths[j];
    this.bogieModule = new Int32Array(this.nBog);
    this.firstBogie = new Int32Array(this.nMod).fill(-1);
    this.lastBogie = new Int32Array(this.nMod).fill(-1);
    for (let i = 0; i < this.nBog; i++) {
      const x = spec.bogieOffsets[i];
      let m = this.nMod - 1;
      for (let j = 0; j < this.nMod; j++) {
        if (x < this.xFront[j + 1]) {
          m = j;
          break;
        }
      }
      this.bogieModule[i] = m;
      if (this.firstBogie[m] < 0) this.firstBogie[m] = i;
      this.lastBogie[m] = i;
    }
    this.bp = new Float64Array(3 * this.nBog);
    this.bt = new Float64Array(3 * this.nBog);
    this.origin = new Float64Array(3 * this.nMod);
    this.axis = new Float64Array(3 * this.nMod);
    this.moduleAxis = this.axis;
    this.xOrigin = new Float64Array(this.nMod);
    this.hinge = new Float64Array(3 * Math.max(0, this.nMod - 1));
  }

  update(noseS: number, state: TramState): void {
    const { spec, track, nMod, nBog, bp, bt, tmp } = this;
    const L = track.length;

    // 1. Bogie positions and tangents on the (straight-extended) track.
    let sumK = 0;
    let sumAbsK = 0;
    let maxAbsK = 0;
    let sumG = 0;
    for (let i = 0; i < nBog; i++) {
      const sb = noseS - spec.bogieOffsets[i];
      state.bogies[i] = sb;
      const sc = sb < 0 ? 0 : sb > L ? L : sb;
      track.sample(sc, tmp);
      const over = sb - sc; // overhang beyond the track end, metres (signed)
      bp[3 * i] = tmp.pos[0] + tmp.tangent[0] * over;
      bp[3 * i + 1] = tmp.pos[1] + tmp.tangent[1] * over;
      bp[3 * i + 2] = tmp.pos[2] + tmp.tangent[2] * over;
      bt[3 * i] = tmp.tangent[0];
      bt[3 * i + 1] = tmp.tangent[1];
      bt[3 * i + 2] = tmp.tangent[2];
      sumK += tmp.curvature;
      const ak = Math.abs(tmp.curvature);
      sumAbsK += ak;
      if (ak > maxAbsK) maxAbsK = ak;
      sumG += tmp.grade;
    }
    this.meanCurvature = sumK / nBog;
    this.meanAbsCurvature = sumAbsK / nBog;
    this.maxAbsCurvature = maxAbsK;
    this.meanGrade = sumG / nBog;

    // 2. Rigid frames of the bogie-supported modules.
    for (let j = 0; j < nMod; j++) {
      const b0 = this.firstBogie[j];
      if (b0 < 0) continue;
      const b1 = this.lastBogie[j];
      let ax = bt[3 * b0];
      let ay = bt[3 * b0 + 1];
      let az = bt[3 * b0 + 2];
      if (b1 !== b0) {
        const cx = bp[3 * b0] - bp[3 * b1];
        const cy = bp[3 * b0 + 1] - bp[3 * b1 + 1];
        const cz = bp[3 * b0 + 2] - bp[3 * b1 + 2];
        const cl = Math.hypot(cx, cy, cz);
        if (cl > 1e-6) {
          ax = cx / cl;
          ay = cy / cl;
          az = cz / cl;
        }
      }
      this.axis[3 * j] = ax;
      this.axis[3 * j + 1] = ay;
      this.axis[3 * j + 2] = az;
      this.origin[3 * j] = bp[3 * b0];
      this.origin[3 * j + 1] = bp[3 * b0 + 1];
      this.origin[3 * j + 2] = bp[3 * b0 + 2];
      this.xOrigin[j] = spec.bogieOffsets[b0];
    }

    // 3. Articulation joints. joint k sits between module k and k+1 at x = xFront[k+1].
    for (let k = 0; k < nMod - 1; k++) {
      const x = this.xFront[k + 1];
      const aSup = this.firstBogie[k] >= 0;
      const bSup = this.firstBogie[k + 1] >= 0;
      if (aSup && bSup) {
        for (let c = 0; c < 3; c++) {
          this.hinge[3 * k + c] = 0.5 * (this.pointAt(k, x, c) + this.pointAt(k + 1, x, c));
        }
      } else if (aSup) {
        for (let c = 0; c < 3; c++) this.hinge[3 * k + c] = this.pointAt(k, x, c);
      } else if (bSup) {
        for (let c = 0; c < 3; c++) this.hinge[3 * k + c] = this.pointAt(k + 1, x, c);
      }
    }
    // Joints between two suspended modules: interpolate between the nearest solved joints (or extrapolate).
    for (let k = 0; k < nMod - 1; k++) {
      if (this.firstBogie[k] >= 0 || this.firstBogie[k + 1] >= 0) continue;
      let lo = k - 1;
      while (lo >= 0 && this.firstBogie[lo] < 0 && this.firstBogie[lo + 1] < 0) lo--;
      let hi = k + 1;
      while (hi < nMod - 1 && this.firstBogie[hi] < 0 && this.firstBogie[hi + 1] < 0) hi++;
      const xk = this.xFront[k + 1];
      if (lo >= 0 && hi < nMod - 1) {
        const xl = this.xFront[lo + 1];
        const xh = this.xFront[hi + 1];
        const t = (xk - xl) / (xh - xl);
        for (let c = 0; c < 3; c++) this.hinge[3 * k + c] = this.hinge[3 * lo + c] * (1 - t) + this.hinge[3 * hi + c] * t;
      } else {
        for (let c = 0; c < 3; c++) this.hinge[3 * k + c] = bp[c];
      }
    }

    // 4. Module poses.
    for (let j = 0; j < nMod; j++) {
      const len = spec.moduleLengths[j];
      const xc = this.xFront[j] + len / 2;
      const pose = state.modules[j];
      let px: number;
      let py: number;
      let pz: number;
      let dx: number;
      let dy: number;
      let dz: number;
      if (this.firstBogie[j] >= 0) {
        px = this.pointAt(j, xc, 0);
        py = this.pointAt(j, xc, 1);
        pz = this.pointAt(j, xc, 2);
        dx = this.axis[3 * j];
        dy = this.axis[3 * j + 1];
        dz = this.axis[3 * j + 2];
      } else {
        const hasF = j > 0;
        const hasR = j < nMod - 1;
        if (hasF && hasR) {
          const f = 3 * (j - 1);
          const r = 3 * j;
          px = 0.5 * (this.hinge[f] + this.hinge[r]);
          py = 0.5 * (this.hinge[f + 1] + this.hinge[r + 1]);
          pz = 0.5 * (this.hinge[f + 2] + this.hinge[r + 2]);
          dx = this.hinge[f] - this.hinge[r];
          dy = this.hinge[f + 1] - this.hinge[r + 1];
          dz = this.hinge[f + 2] - this.hinge[r + 2];
        } else {
          // End module without a bogie: continue the axis of the nearest supported neighbour.
          const nb = this.nearestSupported(j);
          dx = nb >= 0 ? this.axis[3 * nb] : bt[0];
          dy = nb >= 0 ? this.axis[3 * nb + 1] : bt[1];
          dz = nb >= 0 ? this.axis[3 * nb + 2] : bt[2];
          if (hasR) {
            const r = 3 * j;
            px = this.hinge[r] + dx * (len / 2);
            py = this.hinge[r + 1] + dy * (len / 2);
            pz = this.hinge[r + 2] + dz * (len / 2);
          } else if (hasF) {
            const f = 3 * (j - 1);
            px = this.hinge[f] - dx * (len / 2);
            py = this.hinge[f + 1] - dy * (len / 2);
            pz = this.hinge[f + 2] - dz * (len / 2);
          } else {
            px = bp[0];
            py = bp[1];
            pz = bp[2];
          }
        }
        const dl = Math.hypot(dx, dy, dz);
        if (dl > 1e-9) {
          dx /= dl;
          dy /= dl;
          dz /= dl;
        } else {
          dx = 0;
          dy = 0;
          dz = -1;
        }
        this.axis[3 * j] = dx;
        this.axis[3 * j + 1] = dy;
        this.axis[3 * j + 2] = dz;
      }
      pose.pos[0] = px;
      pose.pos[1] = py + spec.floorHeight;
      pose.pos[2] = pz;
      pose.yaw = Math.atan2(-dx, -dz);
      pose.pitch = Math.asin(Math.max(-1, Math.min(1, dy)));
      pose.roll = 0;
    }
  }

  /** Coordinate `c` of the point at distance x from the nose on the body axis of supported module j. */
  private pointAt(j: number, x: number, c: number): number {
    return this.origin[3 * j + c] + this.axis[3 * j + c] * (this.xOrigin[j] - x);
  }

  private nearestSupported(j: number): number {
    for (let d = 1; d < this.nMod; d++) {
      if (j - d >= 0 && this.firstBogie[j - d] >= 0) return j - d;
      if (j + d < this.nMod && this.firstBogie[j + d] >= 0) return j + d;
    }
    return -1;
  }
}

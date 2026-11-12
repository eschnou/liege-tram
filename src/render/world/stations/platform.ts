/**
 * Platform geometry: a slab following the track (height above top-of-rail = `h`), crisp granite edge 1.40 m from the
 * track centre, tactile warning paving, paving, kerb faces down to the ground, and end ramps down to pavement level.
 */
import { Color, Vector3 } from 'three';
import type { Vec2 } from '../../../core/contracts.ts';
import type { TrackPath } from '../../../core/track/index.ts';
import type { GroundSampler } from '../../../world/ground.ts';
import { Frame, Mesher, style, type Style } from './mesher.ts';
import { PAVING_TILE, type PavingKind } from './textures.ts';

export const EDGE_IN = 1.4; // platform edge from the track centre
export const KERB_W = 0.22; // granite edge stone
export const TACTILE_W = 0.5; // tactile warning band
export const RAMP = 4.0; // end ramp length

export interface PlatformGeo {
  track: TrackPath;
  trackId: string;
  stopS: number;
  s0: number;
  s1: number;
  /** Outer edge, lateral distance from the track centre (m, positive towards the platform side). */
  dOut: number;
  h: number;
  /** +1 = platform on the right of the direction of travel, -1 = left. */
  side: 1 | -1;
  /** Usable interior range (outside the ramps). */
  uA: number;
  uB: number;
  frameAt(s: number, lat: number): Frame;
  pointAt(s: number, lat: number, out: Vector3): Vector3;
}

export function analysePlatform(track: TrackPath, trackId: string, polygon: Vec2[], stopS: number, side: 'left' | 'right', height: number): PlatformGeo {
  let s0 = Infinity, s1 = -Infinity, dMax = 0;
  const sgn = side === 'right' ? 1 : -1;
  for (const q of polygon) {
    const nn = track.nearest(q[0], q[1]);
    s0 = Math.min(s0, nn.s);
    s1 = Math.max(s1, nn.s);
    dMax = Math.max(dMax, -sgn * nn.lateral);
  }
  const dOut = Math.max(dMax, EDGE_IN + 2.4);
  const pos = new Vector3();
  const tan = new Vector3();
  const geo: PlatformGeo = {
    track, trackId, stopS, s0, s1, dOut, h: height, side: sgn as 1 | -1,
    uA: s0 + RAMP + 0.8, uB: s1 - RAMP - 0.8,
    pointAt(s, lat, out) {
      const sp = track.sample(s);
      pos.set(sp.pos[0], sp.pos[1], sp.pos[2]);
      tan.set(sp.tangent[0], 0, sp.tangent[2]).normalize();
      return out.set(pos.x - tan.z * sgn * lat, pos.y + height, pos.z + tan.x * sgn * lat);
    },
    frameAt(s, lat) {
      const sp = track.sample(s);
      const t = new Vector3(sp.tangent[0], sp.tangent[1], sp.tangent[2]).normalize();
      const th = new Vector3(t.x, 0, t.z).normalize();
      // right of the direction of travel = (-tz, tx); the platform side flips it
      const n = new Vector3(-th.z * sgn, 0, th.x * sgn);
      const u = new Vector3().crossVectors(t, n).negate().normalize();
      const o = new Vector3(sp.pos[0], sp.pos[1] + height, sp.pos[2]).addScaledVector(n, lat);
      return new Frame(o, t, n, u);
    },
  };
  return geo;
}

export interface PlatformMeshers {
  paving: Mesher;
  tactile: Mesher;
  solid: Mesher;
}

const GRANITE = style(0xc8c9c7, 0.55, 0);
const GRANITE_FACE = style(0xb4b5b4, 0.6, 0);
const WHITE = style(0xffffff, 0.85, 0);
const TACTILE_FLAT = style(0x37383b, 0.8, 0);

/** Builds the slab, kerb, tactile band, ramps and kerb faces. Returns nothing: geometry goes into the meshers. */
export function buildPlatform(
  geo: PlatformGeo, ground: GroundSampler, M: PlatformMeshers, kind: PavingKind, glowAt?: (x: number, z: number) => number, flatTactile = false,
): void {
  const { s0, s1, dOut, h, track } = geo;
  const sgn = geo.side;
  const len = s1 - s0;
  const n = Math.max(2, Math.ceil(len / 0.8));
  const lats = [EDGE_IN, EDGE_IN + KERB_W, EDGE_IN + KERB_W + TACTILE_W, dOut];
  const tile = PAVING_TILE[kind];
  const p = new Vector3();
  const col = new Color();
  type Row = { s: number; pts: Vector3[]; nrm: Vector3; y: number[] };
  const rows: Row[] = [];
  for (let i = 0; i <= n; i++) {
    const s = s0 + (len * i) / n;
    const sp = track.sample(s);
    const th = new Vector3(sp.tangent[0], 0, sp.tangent[2]).normalize();
    const right = new Vector3(-th.z * sgn, 0, th.x * sgn);
    const top = sp.pos[1] + h;
    const d0 = s - s0, d1 = s1 - s;
    const ramp = Math.min(1, Math.min(d0, d1) / RAMP);
    const pts: Vector3[] = [];
    const ys: number[] = [];
    for (const lat of lats) {
      p.set(sp.pos[0] + right.x * lat, 0, sp.pos[2] + right.z * lat);
      const g = ground.heightAt(p.x, p.z);
      p.y = ramp >= 1 ? top : g + (top - g) * ramp;
      pts.push(p.clone());
      ys.push(g);
    }
    rows.push({ s, pts, nrm: right, y: ys });
  }
  const up = new Vector3(0, 1, 0);
  const band = (b: number, mesher: Mesher, st: Style, uvTile: number, tactile: boolean, jitter: boolean) => {
    for (let i = 0; i < n; i++) {
      const r0 = rows[i], r1 = rows[i + 1];
      const a0 = r0.pts[b], a1 = r0.pts[b + 1], c0 = r1.pts[b], c1 = r1.pts[b + 1];
      let s = st;
      if (jitter) {
        const v = 0.96 + 0.06 * (((Math.floor(i / 1.25) * 7919) % 13) / 13);
        col.copy(st.color).multiplyScalar(v);
        s = { ...st, color: col.clone() };
      }
      const uv = (row: Row, lat: number): [number, number] => (tactile ? [lat / uvTile, row.s / uvTile] : [row.s / uvTile, lat / uvTile]);
      const l0 = lats[b], l1 = lats[b + 1];
      const u00 = uv(r0, l0), u01 = uv(r0, l1), u11 = uv(r1, l1), u10 = uv(r1, l0);
      const gl = glowAt ? ([glowAt(a0.x, a0.z), glowAt(a1.x, a1.z), glowAt(c1.x, c1.z), glowAt(c0.x, c0.z)] as [number, number, number, number]) : undefined;
      mesher.quad(a0, a1, c1, c0, up, s, [u00[0], u00[1], u01[0], u01[1], u11[0], u11[1], u10[0], u10[1]], gl);
    }
  };
  band(0, M.solid, GRANITE, 1, false, true);
  band(1, flatTactile ? M.solid : M.tactile, flatTactile ? TACTILE_FLAT : WHITE, 0.6, true, false);
  band(2, M.paving, WHITE, tile, false, false);

  // kerb face (towards the track) and outer face, down to the ground
  for (let i = 0; i < n; i++) {
    const r0 = rows[i], r1 = rows[i + 1];
    for (const side of [0, 3] as const) {
      const t0 = r0.pts[side], t1 = r1.pts[side];
      const g0 = Math.min(r0.y[side], t0.y) - 0.04, g1 = Math.min(r1.y[side], t1.y) - 0.04;
      if (t0.y - g0 < 0.01 && t1.y - g1 < 0.01) continue;
      const b0 = new Vector3(t0.x, g0, t0.z), b1 = new Vector3(t1.x, g1, t1.z);
      const nrm = new Vector3().copy(r0.nrm).multiplyScalar(side === 0 ? -1 : 1);
      M.solid.quad(b0, b1, t1, t0, nrm, side === 0 ? GRANITE : GRANITE_FACE);
    }
  }
}

/** A tactile guidance strip across the platform (decal layer), from the tactile band towards `latTo` at s. */
export function guidanceStrip(geo: PlatformGeo, M: Mesher, s: number, latTo: number, width = 0.4): void {
  const lat0 = EDGE_IN + KERB_W + TACTILE_W;
  const f = geo.frameAt(s, 0);
  const pts = [
    f.w(-width / 2, lat0, 0, new Vector3()),
    f.w(-width / 2, latTo, 0, new Vector3()),
    f.w(width / 2, latTo, 0, new Vector3()),
    f.w(width / 2, lat0, 0, new Vector3()),
  ];
  const up = f.u.clone();
  M.quad(pts[0], pts[1], pts[2], pts[3], up, WHITE, [0, 0, (latTo - lat0) / 0.6, 0, (latTo - lat0) / 0.6, width / 0.6, 0, width / 0.6]);
}

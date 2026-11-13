/**
 * Step 0 of the façade survey: recover the true orientation of every pano from the picture itself.
 *
 *   node tools/facade-survey/calibrate.ts [--only=<panoId>]
 *
 * 1. Tilt. Straight edges are extracted from four perspective views of the pano. Each edge pixel defines the plane
 *    through the camera that contains its line; lines that are vertical in the world all meet at the zenith, so true
 *    up is the direction perpendicular to the largest number of such planes (voting on a 40° cap around the nominal up).
 * 2. Heading. After levelling, the horizontal edges of façades (sills, cornices, fascias) vanish on the horizon in
 *    the direction of their wall. The histogram of horizon votes is correlated with the wall directions of the
 *    footprints around the camera, within ±30° of the metadata azimuth.
 *
 * 3. Sequence pass. The cameras are fixed to a bike or a car, so heading minus direction of travel is one constant per
 *    sequence: it is taken as the median over the panos whose picture evidence is strong, and replaces the picture
 *    estimate wherever that one disagrees by more than 8° (weak evidence: trees, open squares). Panos taken while
 *    turning, with weak evidence, are flagged bad.
 *
 * Position is NOT corrected: it stays the GPS fix of the metadata, which is several metres off in places (up to a
 * house width along the street). That is the main weakness of this source; see the note in rectify.ts.
 * Output (git-ignored): .cache/poses.json.
 */
import { writeFileSync } from 'node:fs';
import { listPanos, loadPano, type Pano, type PanoImage } from './panos.ts';
import { POSES_FILE, loadPoses, tiltMatrix, type PoseFix } from './pose.ts';
import { loadSurveyWorld, type SurveyWorld } from './world.ts';

const N = 640; // face size, px
const FOV = (100 * Math.PI) / 180;
const SIG = Math.sin((0.8 * Math.PI) / 180);

/** Unit normals of the interpretation planes of straight-edge pixels, in the pano frame (flat xyz array). */
export function edgePlanes(img: PanoImage, maxEdges = 40000): Float32Array {
  const fl = N / 2 / Math.tan(FOV / 2);
  const normals: number[] = [];
  const gray = new Float32Array(N * N);
  const gx = new Float32Array(N * N), gy = new Float32Array(N * N);
  const jxx = new Float32Array(N * N), jxy = new Float32Array(N * N), jyy = new Float32Array(N * N);
  const { data, w: SW, h: SH } = img;
  for (let k = 0; k < 4; k++) {
    const psi = (k * Math.PI) / 2;
    const F = [Math.sin(psi), 0, -Math.cos(psi)], Rt = [Math.cos(psi), 0, Math.sin(psi)];
    // resample the face (bilinear, luma)
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        const a = i - N / 2 + 0.5, b = N / 2 - j - 0.5;
        const x = F[0] * fl + Rt[0] * a, y = b, z = F[2] * fl + Rt[2] * a;
        const yaw = Math.atan2(x, -z), pitch = Math.atan2(y, Math.hypot(x, z));
        const sx = (yaw / (2 * Math.PI) + 0.5) * SW - 0.5, sy = Math.min(SH - 1.001, Math.max(0, (0.5 - pitch / Math.PI) * SH - 0.5));
        const x0 = Math.floor(sx), y0 = Math.floor(sy), ax = sx - x0, ay = sy - y0;
        const xa = ((x0 % SW) + SW) % SW, xb = (xa + 1) % SW;
        const l = (o: number) => 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
        gray[j * N + i] = (l((y0 * SW + xa) * 3) * (1 - ax) + l((y0 * SW + xb) * 3) * ax) * (1 - ay) + (l(((y0 + 1) * SW + xa) * 3) * (1 - ax) + l(((y0 + 1) * SW + xb) * 3) * ax) * ay;
      }
    // Sobel
    for (let j = 1; j < N - 1; j++)
      for (let i = 1; i < N - 1; i++) {
        const o = j * N + i;
        gx[o] = gray[o - N + 1] + 2 * gray[o + 1] + gray[o + N + 1] - gray[o - N - 1] - 2 * gray[o - 1] - gray[o + N - 1];
        gy[o] = gray[o + N - 1] + 2 * gray[o + N] + gray[o + N + 1] - gray[o - N - 1] - 2 * gray[o - N] - gray[o - N + 1];
      }
    // structure tensor over a 7x7 window: keep pixels on long straight edges only (coherent orientation)
    const Rw = 3;
    const mags: number[] = [];
    for (let j = Rw + 1; j < N - Rw - 1; j++)
      for (let i = Rw + 1; i < N - Rw - 1; i++) {
        let a = 0, b = 0, c = 0;
        for (let v = -Rw; v <= Rw; v++)
          for (let u = -Rw; u <= Rw; u++) {
            const o = (j + v) * N + i + u;
            a += gx[o] * gx[o];
            b += gx[o] * gy[o];
            c += gy[o] * gy[o];
          }
        const o = j * N + i;
        jxx[o] = a; jxy[o] = b; jyy[o] = c;
      }
    for (let j = Rw + 1; j < N - Rw - 1; j += 2)
      for (let i = Rw + 1; i < N - Rw - 1; i += 2) {
        const o = j * N + i;
        const tr = jxx[o] + jyy[o];
        if (tr < 49 * 60 * 60) continue; // weak
        const dd = jxx[o] - jyy[o];
        const coh = Math.sqrt(dd * dd + 4 * jxy[o] * jxy[o]) / tr;
        if (coh < 0.75) continue;
        if (Math.hypot(gx[o], gy[o]) < 50) continue; // on the edge itself
        mags.push(o);
      }
    for (const o of mags) {
      const i = o % N, j = (o - i) / N;
      // dominant gradient orientation → line direction (perpendicular), image coords (y down)
      const th = 0.5 * Math.atan2(2 * jxy[o], jxx[o] - jyy[o]);
      const lx = -Math.sin(th), ly = Math.cos(th);
      const a = i - N / 2 + 0.5, b = N / 2 - j - 0.5;
      const r = [F[0] * fl + Rt[0] * a, b, F[2] * fl + Rt[2] * a];
      const d = [Rt[0] * lx, -ly, Rt[2] * lx];
      let nx = r[1] * d[2] - r[2] * d[1], ny = r[2] * d[0] - r[0] * d[2], nz = r[0] * d[1] - r[1] * d[0];
      const nn = Math.hypot(nx, ny, nz);
      if (nn < 1e-9) continue;
      nx /= nn; ny /= nn; nz /= nn;
      normals.push(nx, ny, nz);
    }
  }
  const total = normals.length / 3;
  if (total <= maxEdges) return Float32Array.from(normals);
  const out = new Float32Array(maxEdges * 3);
  for (let q = 0; q < maxEdges; q++) {
    const s = Math.floor((q * total) / maxEdges) * 3;
    out[q * 3] = normals[s]; out[q * 3 + 1] = normals[s + 1]; out[q * 3 + 2] = normals[s + 2];
  }
  return out;
}

function vote(n: Float32Array, vx: number, vy: number, vz: number): number {
  let s = 0;
  const k = 1 / (2 * SIG * SIG);
  for (let i = 0; i < n.length; i += 3) {
    const d = n[i] * vx + n[i + 1] * vy + n[i + 2] * vz;
    const e = d * d * k;
    if (e < 4.5) s += Math.exp(-e);
  }
  return s;
}

/** True up in the pano frame. */
export function findUp(n: Float32Array): { up: [number, number, number]; score: number } {
  let best = -1, bx = 0, bz = 0;
  const search = (cx: number, cz: number, half: number, step: number) => {
    for (let x = cx - half; x <= cx + half + 1e-9; x += step)
      for (let z = cz - half; z <= cz + half + 1e-9; z += step) {
        const r2 = x * x + z * z;
        if (r2 > 0.64 * 0.64) continue;
        const s = vote(n, x, Math.sqrt(1 - r2), z);
        if (s > best) (best = s), (bx = x), (bz = z);
      }
  };
  search(0, 0, 0.64, 0.02);
  search(bx, bz, 0.02, 0.004);
  search(bx, bz, 0.004, 0.001);
  return { up: [bx, Math.sqrt(1 - bx * bx - bz * bz), bz], score: best / (n.length / 3) };
}

/** Heading correction (degrees) from horizon votes vs the wall directions around the camera. */
export function findYaw(w: SurveyWorld, pano: Pano, n: Float32Array, up: [number, number, number]): { dYaw: number; score: number } {
  const R = tiltMatrix(up);
  // level the plane normals, drop those of vertical lines (they would vote for their own azimuth)
  const lv: number[] = [];
  for (let i = 0; i < n.length; i += 3) {
    const x = R[0] * n[i] + R[1] * n[i + 1] + R[2] * n[i + 2];
    const y = R[3] * n[i] + R[4] * n[i + 1] + R[5] * n[i + 2];
    const z = R[6] * n[i] + R[7] * n[i + 1] + R[8] * n[i + 2];
    if (Math.abs(y) < Math.sin((4 * Math.PI) / 180)) continue;
    lv.push(x, y, z);
  }
  const ln = Float32Array.from(lv);
  const STEP = 0.5;
  const S = new Float32Array(360); // 0..180° in half degrees
  for (let q = 0; q < 360; q++) {
    const th = (q * STEP * Math.PI) / 180;
    S[q] = vote(ln, Math.sin(th), 0, -Math.cos(th));
  }
  // wall directions near the camera, weighted by length and proximity
  const walls: number[] = [];
  for (const p of w.preps) {
    if (Math.hypot(p.cx - pano.x, p.cz - pano.z) > 70) continue;
    for (const e of p.edges) {
      if (e.len < 3) continue;
      const mx = (e.ax + e.bx) / 2 - pano.x, mz = (e.az + e.bz) / 2 - pano.z;
      const d = Math.hypot(mx, mz);
      if (d > 60 || mx * e.nx + mz * e.nz > 0) continue; // facing away
      const az = (Math.atan2(e.bx - e.ax, -(e.bz - e.az)) * 180) / Math.PI;
      walls.push(az, e.len / Math.max(8, d));
    }
  }
  let best = -Infinity, bd = 0;
  const all: number[] = [];
  for (let d = -30; d <= 30; d += 0.5) {
    let c = 0;
    for (let i = 0; i < walls.length; i += 2) {
      let th = walls[i] - pano.azimuth - d;
      th = ((th % 180) + 180) % 180;
      const q = th / STEP;
      const q0 = Math.floor(q) % 360, q1 = (q0 + 1) % 360, a = q - Math.floor(q);
      c += walls[i + 1] * (S[q0] * (1 - a) + S[q1] * a);
    }
    all.push(c);
    if (c > best) (best = c), (bd = d);
  }
  const sorted = [...all].sort((a, b) => a - b);
  const med = sorted[sorted.length >> 1];
  return { dYaw: bd, score: med > 0 ? best / med : 0 };
}

export async function calibrate(w: SurveyWorld, pano: Pano): Promise<PoseFix> {
  const img = await loadPano(pano, 'sd');
  const n = edgePlanes(img);
  const { up, score } = findUp(n);
  const { dYaw, score: yawScore } = findYaw(w, pano, n, up);
  return { up, dYaw, dx: 0, dz: 0, tilt: +((Math.acos(up[1]) * 180) / Math.PI).toFixed(2), vScore: +score.toFixed(3), yawScore: +yawScore.toFixed(2) };
}

const wrap = (a: number): number => ((((a + 180) % 360) + 360) % 360) - 180;

/** Step 3: make headings consistent along each sequence (mutates the fixes). */
export function sequencePass(panos: Pano[], poses: Map<string, PoseFix>): { motion: number; bad: number; offsets: Record<string, number> } {
  const seqs = new Map<string, Pano[]>();
  for (const p of panos) {
    if (!seqs.has(p.seq)) seqs.set(p.seq, []);
    seqs.get(p.seq)!.push(p);
  }
  let motion = 0, bad = 0;
  const offsets: Record<string, number> = {};
  for (const [id, ps] of seqs) {
    ps.sort((a, b) => a.date.localeCompare(b.date));
    const dir: (number | null)[] = ps.map((_, i) => {
      const a = ps[Math.max(0, i - 2)], b = ps[Math.min(ps.length - 1, i + 2)], c = ps[i];
      if (Math.hypot(b.x - a.x, b.z - a.z) < 5) return null;
      const d1 = Math.atan2(c.x - a.x, -(c.z - a.z)), d2 = Math.atan2(b.x - c.x, -(b.z - c.z));
      const straight = a === c || b === c || Math.abs(wrap(((d2 - d1) * 180) / Math.PI)) < 25;
      return straight ? (Math.atan2(b.x - a.x, -(b.z - a.z)) * 180) / Math.PI : null;
    });
    const strong: number[] = [];
    ps.forEach((p, i) => {
      const f = poses.get(p.id);
      if (f && dir[i] !== null && f.yawScore >= 1.8) strong.push(wrap(p.azimuth + (f.dYawImage ?? f.dYaw) - dir[i]!));
    });
    strong.sort((a, b) => a - b);
    const off = strong.length >= 3 ? strong[strong.length >> 1] : null;
    if (off !== null) offsets[id.slice(0, 8)] = off;
    ps.forEach((p, i) => {
      const f = poses.get(p.id);
      if (!f) return;
      f.dYawImage ??= f.dYaw;
      f.bad = undefined;
      const m = dir[i];
      if (m === null || off === null) {
        f.dYaw = f.dYawImage;
        f.yawFrom = 'image';
        if (f.yawScore < 2) (f.bad = true), bad++;
        return;
      }
      const expected = wrap(m + off - p.azimuth);
      if (Math.abs(wrap(f.dYawImage - expected)) <= 8) (f.dYaw = f.dYawImage), (f.yawFrom = 'image');
      else (f.dYaw = +expected.toFixed(1)), (f.yawFrom = 'motion'), motion++;
    });
  }
  return { motion, bad, offsets };
}

if (import.meta.main) {
  const w = loadSurveyWorld();
  const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
  const panos = (await listPanos(w)).filter((p) => !only || p.id.startsWith(only));
  const poses = loadPoses();
  let k = 0;
  for (const p of panos) {
    if (poses.has(p.id) && !only && !process.argv.includes('--force')) continue;
    const fix = await calibrate(w, p);
    poses.set(p.id, fix);
    if (++k % 10 === 0 || only) console.log(`${k} ${p.id.slice(0, 8)} s=${p.s.toFixed(0)} tilt ${fix.tilt}° up ${fix.up.map((v) => v.toFixed(3)).join(',')} dYaw ${fix.dYaw}° v ${fix.vScore} yaw ${fix.yawScore}`);
    if (k % 20 === 0) writeFileSync(POSES_FILE, JSON.stringify(Object.fromEntries(poses)));
  }
  const sp = sequencePass(await listPanos(w), poses);
  writeFileSync(POSES_FILE, JSON.stringify(Object.fromEntries(poses)));
  console.log(`calibrated ${k} panos (${poses.size} in ${POSES_FILE}); sequence pass: heading from motion for ${sp.motion}, ${sp.bad} flagged bad, camera-vs-travel offsets ${JSON.stringify(sp.offsets)}`);
}

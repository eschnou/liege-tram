/**
 * Step 1 of the façade survey: one fronto-parallel picture per street front.
 *
 *   node tools/facade-survey/rectify.ts [--s0=0] [--s1=900] [--dist=45] [--views=2] [--only=<buildingId>]
 *
 * For every street-front wall the game details (same analysis as the renderer), the best open 360° photos are chosen
 * (close, facing the wall, line of sight clear of other footprints) and resampled onto the wall plane: the wall is
 * known in world coordinates (OSM footprint edge, street level, LiDAR eaves height), the camera pose comes from the
 * photo metadata, so each output pixel is a ray through the equirectangular image. Scale is uniform (PX_PER_M), with
 * a margin around the wall; magenta corner marks show where the wall is expected.
 *
 * Known limit: the camera position is the GPS fix of the photo. Where it is several metres off along the street the
 * marks sit on the neighbouring house, and nothing here detects it (two attempts at registering the position on the
 * city model, by skyline and by party walls, were not reliable enough to keep). Footage shot from the tram does not
 * have this problem in the same form: the camera is on the track, so only its arc-length is unknown.
 *
 * Output (git-ignored): .cache/crops/<building>_<edge>_<n>.jpg and .cache/crops/index.json.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';
import { EDGE, pointInRing, type Edge, type Prepared } from '../../src/render/world/buildings/prep.ts';
import { wallFrame, wallGrid } from '../../src/render/world/buildings/shell.ts';
import { FL } from '../../src/render/world/buildings/mesh.ts';
import { listPanos, loadPano, type Pano, type PanoImage } from './panos.ts';
import { loadPoses, tiltMatrix, worldToPano, type PoseFix } from './pose.ts';
import { CACHE, loadSurveyWorld, type SurveyWorld } from './world.ts';

const PX_PER_M = 44;
const MAX_W = 2600;
const MARGIN_U = 2.0;
const MARGIN_TOP = 2.5;
const MARGIN_BOTTOM = 1.0;
/** Camera height above the ground (helmet / mast mounted action cameras). */
export const CAM_H = 2.0;

export interface CropInfo {
  file: string;
  building: string;
  edge: number;
  view: number;
  pano: string;
  date: string;
  author: string;
  /** Camera distance to the wall centre (m) and cosine of the incidence angle. */
  dist: number;
  cos: number;
  /** Wall size and where it sits in the picture. */
  len: number;
  height: number;
  roofH: number;
  pxPerM: number;
  wallPx: { x0: number; x1: number; yGround: number; yEaves: number };
  /** What the game draws today (for comparison by the reader). */
  current: { family: string; floors: number; bays: number; shop: boolean; shopName?: string; groundUse?: string; kind: string };
  s: number;
  trackDist: number;
}

interface Target {
  p: Prepared;
  e: Edge;
  ei: number;
}

function arg(name: string, def: string): string {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : def;
}

/** Segment (camera → point) crosses a building footprint other than `self`? */
function blocked(near: Prepared[], self: Prepared, cx: number, cz: number, px: number, pz: number): boolean {
  const n = 14;
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const x = cx + (px - cx) * t, z = cz + (pz - cz) * t;
    for (const q of near) {
      if (q === self) continue;
      if (pointInRing(x, z, q.ring) && q.eavesY - q.gStreet > 3) return true;
    }
  }
  return false;
}

export function chooseViews(w: SurveyWorld, panos: Pano[], t: Target, maxViews: number, poses: Map<string, PoseFix>): { pano: Pano; dist: number; cos: number; score: number }[] {
  const { e, p } = t;
  const mx = (e.ax + e.bx) / 2, mz = (e.az + e.bz) / 2;
  const near = w.preps.filter((q) => Math.hypot(q.cx - mx, q.cz - mz) < 90);
  const cands: { pano: Pano; dist: number; cos: number; score: number }[] = [];
  for (const pano of panos) {
    const fix = poses.get(pano.id);
    if (fix?.bad) continue;
    const cx = pano.x + (fix?.dx ?? 0), cz = pano.z + (fix?.dz ?? 0);
    const dx = cx - mx, dz = cz - mz;
    const dist = Math.hypot(dx, dz);
    if (dist < 4 || dist > 45) continue;
    const cos = (dx * e.nx + dz * e.nz) / dist;
    if (cos < 0.45) continue;
    // the camera must be outside every building and see both ends and the middle of the wall
    let vis = 0;
    for (const f of [0.15, 0.5, 0.85]) {
      const px = e.ax + (e.bx - e.ax) * f + e.nx * 0.3, pz = e.az + (e.bz - e.az) * f + e.nz * 0.3;
      if (!blocked(near, p, cx, cz, px, pz)) vis++;
    }
    if (vis < 3) continue;
    // resolution falls with distance; very close views distort tall walls; oblique views foreshorten
    const H = p.eavesY - p.gStreet;
    const ideal = Math.max(8, Math.min(22, Math.max(e.len, H) * 0.8));
    const dPenalty = dist < ideal ? 0.6 + 0.4 * (dist / ideal) : ideal / dist;
    const score = cos * cos * dPenalty * (fix ? 1 : 0.8);
    cands.push({ pano, dist, cos, score });
  }
  cands.sort((a, b) => b.score - a.score);
  // distinct viewpoints: a second view must come from a clearly different position (it helps with occluders)
  const out: typeof cands = [];
  for (const c of cands) {
    if (out.length >= maxViews) break;
    if (out.every((o) => Math.hypot(o.pano.x - c.pano.x, o.pano.z - c.pano.z) > 4)) out.push(c);
  }
  return out;
}

export function renderCrop(img: PanoImage, pano: Pano, fix: PoseFix | undefined, t: Target): { data: Buffer; w: number; h: number; pxPerM: number; x0: number; x1: number; yGround: number; yEaves: number } {
  const { e, p } = t;
  const { f } = wallFrame(e);
  const L = e.len;
  const yBot = p.gStreet - MARGIN_BOTTOM;
  const yTop = p.eavesY + Math.min(p.roofH, 6) + MARGIN_TOP;
  const wM = L + 2 * MARGIN_U, hM = yTop - yBot;
  const scale = Math.min(PX_PER_M, MAX_W / wM, 2200 / hM);
  const W = Math.round(wM * scale), H = Math.round(hM * scale);
  const out = Buffer.alloc(W * H * 3);
  const cx = pano.x + (fix?.dx ?? 0), cz = pano.z + (fix?.dz ?? 0), cy = pano.gy + CAM_H;
  const az0 = ((pano.azimuth + (fix?.dYaw ?? 0)) * Math.PI) / 180;
  const R = tiltMatrix(fix?.up ?? [0, 1, 0]);
  const pix = new Float64Array(2);
  const src = img.data, SW = img.w, SH = img.h;
  for (let j = 0; j < H; j++) {
    const y = yTop - (j + 0.5) / scale;
    for (let i = 0; i < W; i++) {
      const u = -MARGIN_U + (i + 0.5) / scale;
      worldToPano(f.ox + f.tx * u - cx, y - cy, f.oz + f.tz * u - cz, az0, R, SW, SH, pix);
      const sx = pix[0];
      let sy = pix[1];
      if (sy < 0) sy = 0;
      if (sy > SH - 1.001) sy = SH - 1.001;
      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      const ax = sx - x0, ay = sy - y0;
      const xa = ((x0 % SW) + SW) % SW, xb = (xa + 1) % SW;
      const o = (j * W + i) * 3;
      const r0 = (y0 * SW + xa) * 3, r1 = (y0 * SW + xb) * 3, r2 = ((y0 + 1) * SW + xa) * 3, r3 = ((y0 + 1) * SW + xb) * 3;
      for (let c = 0; c < 3; c++) {
        out[o + c] = (src[r0 + c] * (1 - ax) + src[r1 + c] * ax) * (1 - ay) + (src[r2 + c] * (1 - ax) + src[r3 + c] * ax) * ay;
      }
    }
  }
  const x0 = Math.round(MARGIN_U * scale), x1 = Math.round((MARGIN_U + L) * scale);
  const yGround = Math.round((yTop - p.gStreet) * scale), yEaves = Math.round((yTop - p.eavesY) * scale);
  // corner marks of the expected wall rectangle
  const mark = (x: number, y: number, dx: number, dy: number) => {
    for (let k = 0; k < 26; k++)
      for (let tt = -1; tt <= 1; tt++) {
        for (const [px, py] of [[x + dx * k, y + tt], [x + tt, y + dy * k]]) {
          if (px < 0 || py < 0 || px >= W || py >= H) continue;
          const o = (py * W + px) * 3;
          out[o] = 255; out[o + 1] = 0; out[o + 2] = 255;
        }
      }
  };
  mark(x0, yEaves, -1, -1);
  mark(x1, yEaves, 1, -1);
  mark(x0, yGround, -1, 1);
  mark(x1, yGround, 1, 1);
  return { data: out, w: W, h: H, pxPerM: scale, x0, x1, yGround, yEaves };
}

/**
 * Heading touch-up for one wall: the calibrated heading is good to a few degrees, which still makes the horizontals
 * of a rectified wall converge. Among headings within ±7°, keep the one where rows of the wall picture are most
 * uniform (sills, cornices and fascias then run along pixel rows, so the vertical gradient adds up along each row).
 */
export function refineYaw(img: PanoImage, pano: Pano, fix: PoseFix | undefined, t: Target): number {
  const { e, p } = t;
  const { f } = wallFrame(e);
  const sc = 7;
  const y0 = p.gStreet + 0.8, y1 = Math.max(y0 + 2, p.eavesY - 0.3);
  const W = Math.max(8, Math.round(e.len * sc)), H = Math.max(8, Math.round((y1 - y0) * sc));
  const R = tiltMatrix(fix?.up ?? [0, 1, 0]);
  const cx = pano.x + (fix?.dx ?? 0), cz = pano.z + (fix?.dz ?? 0), cy = pano.gy + CAM_H;
  const pix = new Float64Array(2);
  const lum = new Float32Array(W * H);
  let best = -1, bd = 0;
  for (let d = -7; d <= 7.001; d += 0.5) {
    const az = ((pano.azimuth + (fix?.dYaw ?? 0) + d) * Math.PI) / 180;
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++) {
        const u = (i + 0.5) / sc, y = y1 - (j + 0.5) / sc;
        worldToPano(f.ox + f.tx * u - cx, y - cy, f.oz + f.tz * u - cz, az, R, img.w, img.h, pix);
        const sx = ((Math.round(pix[0]) % img.w) + img.w) % img.w, sy = Math.max(0, Math.min(img.h - 1, Math.round(pix[1])));
        const o = (sy * img.w + sx) * 3;
        lum[j * W + i] = 0.299 * img.data[o] + 0.587 * img.data[o + 1] + 0.114 * img.data[o + 2];
      }
    let coh = 0, tot = 1e-6;
    for (let j = 0; j + 1 < H; j++) {
      let row = 0;
      for (let i = 0; i < W; i++) {
        const g = lum[(j + 1) * W + i] - lum[j * W + i];
        row += g;
        tot += g * g;
      }
      coh += (row * row) / W;
    }
    const score = (coh / tot) * (1 - 0.004 * d * d); // mild preference for the calibrated heading
    if (score > best) (best = score), (bd = d);
  }
  return bd;
}

export function targets(w: SurveyWorld, s0: number, s1: number, maxDist: number, only?: string): Target[] {
  const out: Target[] = [];
  for (const p of w.preps) {
    if (only ? p.b.id !== only : !p.detailed || p.b.trackDist > maxDist || p.routeS < s0 || p.routeS > s1) continue;
    for (let ei = 0; ei < p.edges.length; ei++) {
      const e = p.edges[ei];
      if (e.kind !== EDGE.FRONT || e.len < 3) continue;
      if (!(wallGrid(p, e, ei).flags & FL.REPLACE)) continue;
      out.push({ p, e, ei });
    }
  }
  return out;
}

if (import.meta.main) {
  const w = loadSurveyWorld();
  const panos = await listPanos(w);
  const poses = loadPoses();
  const ts = targets(w, Number(arg('s0', '0')), Number(arg('s1', '900')), Number(arg('dist', '45')), arg('only', '') || undefined);
  const views = Number(arg('views', '2'));
  console.log(`${ts.length} street fronts, ${panos.length} panos, ${poses.size} refined poses`);
  mkdirSync(`${CACHE}/crops`, { recursive: true });
  // group the work by pano so each image is decoded once
  const jobs: { t: Target; v: ReturnType<typeof chooseViews>[number]; view: number }[] = [];
  let unseen = 0;
  for (const t of ts) {
    const vs = chooseViews(w, panos, t, views, poses);
    if (!vs.length) unseen++;
    vs.forEach((v, view) => jobs.push({ t, v, view }));
  }
  jobs.sort((a, b) => a.v.pano.id.localeCompare(b.v.pano.id));
  console.log(`${jobs.length} crops from ${new Set(jobs.map((j) => j.v.pano.id)).size} panos; ${unseen} fronts not visible from any pano`);
  const index: CropInfo[] = [];
  for (const j of jobs) {
    const { p, e, ei } = j.t;
    const img = await loadPano(j.v.pano);
    const base = poses.get(j.v.pano.id);
    const fix = base ? { ...base, dYaw: base.dYaw + refineYaw(img, j.v.pano, base, j.t) } : undefined;
    const c = renderCrop(img, j.v.pano, fix, j.t);
    const file = `${p.b.id}_${ei}_${j.view}.jpg`;
    await sharp(c.data, { raw: { width: c.w, height: c.h, channels: 3 } }).jpeg({ quality: 86 }).toFile(`${CACHE}/crops/${file}`);
    const g = wallGrid(p, e, ei);
    index.push({
      file, building: p.b.id, edge: ei, view: j.view, pano: j.v.pano.id, date: j.v.pano.date.slice(0, 10), author: j.v.pano.author,
      dist: +j.v.dist.toFixed(1), cos: +j.v.cos.toFixed(2), len: +e.len.toFixed(2), height: +(p.eavesY - p.gStreet).toFixed(2), roofH: +p.roofH.toFixed(2),
      pxPerM: +c.pxPerM.toFixed(2), wallPx: { x0: c.x0, x1: c.x1, yGround: c.yGround, yEaves: c.yEaves },
      current: { family: p.style.family, floors: g.floors + 1, bays: g.nb, shop: (g.flags & FL.SHOPGF) !== 0, shopName: p.b.shopName, groundUse: p.b.groundUse, kind: p.b.kind },
      s: Math.round(p.routeS), trackDist: +p.b.trackDist.toFixed(1),
    });
  }
  // partial runs (another section, --only) replace their own fronts and keep the rest of the index
  const done = new Set(index.map((c) => `${c.building}_${c.edge}`));
  const file = `${CACHE}/crops/index.json`;
  const kept = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as CropInfo[]).filter((c) => !done.has(`${c.building}_${c.edge}`)) : [];
  const all = [...kept, ...index];
  all.sort((a, b) => a.s - b.s || a.building.localeCompare(b.building) || a.edge - b.edge || a.view - b.view);
  writeFileSync(file, JSON.stringify(all, null, 1));
  console.log(`wrote ${index.length} crops to ${CACHE}/crops (${all.length} in the index)`);
}

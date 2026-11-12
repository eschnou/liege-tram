/**
 * Validates public/data/world.json against the schema invariants and prints summary statistics.
 *   node tools/pipeline/validate.ts [path/to/world.json]
 * Exit code 1 when an error-level check fails.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Vec2 } from '../../src/core/contracts.ts';
import type { WorldData } from '../../src/world/schema.ts';
import type { LineOverview } from '../../src/world/line.ts';
import { ringSelfIntersects } from './buildings.ts';
import { signedAreaCCW, segDist, cumulative } from './geom.ts';
import { curvature3, projectS, spacingProfile } from './tracks.ts';

const file = resolve(process.argv[2] ?? join(import.meta.dirname, '../../public/data/world.json'));
const w = JSON.parse(readFileSync(file, 'utf8')) as WorldData;
const errors: string[] = [];
const warns: string[] = [];
const err = (m: string) => errors.push(m);
const warn = (m: string) => warns.push(m);

// ── No NaN / Infinity / null numbers anywhere.
let nums = 0;
(function walk(v: unknown, path: string) {
  if (typeof v === 'number') {
    nums++;
    if (!Number.isFinite(v)) err(`non-finite number at ${path}`);
  } else if (v === null) err(`null at ${path}`);
  else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
  else if (typeof v === 'object') for (const [k, x] of Object.entries(v as object)) walk(x, `${path}.${k}`);
})(w, 'world');

// ── Unique ids.
const uniq = (name: string, ids: string[]) => {
  const s = new Set<string>();
  for (const id of ids) {
    if (s.has(id)) err(`duplicate ${name} id ${id}`);
    s.add(id);
  }
};
uniq('track', w.tracks.map((t) => t.id));
uniq('station', w.stations.map((s) => s.id));
uniq('building', w.buildings.map((b) => b.id));
uniq('road', w.roads.map((r) => r.id));
uniq('area', w.areas.map((a) => a.id));
uniq('crossing', w.crossings.map((c) => c.id));
uniq('landmark', w.landmarks.map((l) => l.id));

// ── Rings.
let badCCW = 0;
let badHole = 0;
let selfX = 0;
let degenerate = 0;
const ringCheck = (r: Vec2[], what: string, hole = false) => {
  if (r.length < 3) {
    degenerate++;
    err(`${what}: ring with ${r.length} points`);
    return;
  }
  const a = signedAreaCCW(r);
  if (hole ? a > 0 : a < 0) {
    if (hole) badHole++;
    else badCCW++;
  }
  const f = r[0];
  const l = r[r.length - 1];
  if (f[0] === l[0] && f[1] === l[1]) err(`${what}: ring is closed (first point repeated)`);
};
for (const b of w.buildings) {
  ringCheck(b.footprint, `building ${b.id}`);
  for (const h of b.holes ?? []) ringCheck(h, `building ${b.id} hole`, true);
  if (ringSelfIntersects(b.footprint)) selfX++;
}
for (const a of w.areas) {
  ringCheck(a.polygon, `area ${a.id}`);
  for (const h of a.holes ?? []) ringCheck(h, `area ${a.id} hole`, true);
}
for (const s of w.stations) for (const p of s.platforms) ringCheck(p.polygon, `platform ${s.id}`);
for (const l of w.landmarks) if (l.outline) ringCheck(l.outline, `landmark ${l.id}`);
if (badCCW) err(`${badCCW} outer rings not counter-clockwise`);
if (badHole) err(`${badHole} holes not clockwise`);
if (selfX) warn(`${selfX} building footprints self-intersect`);

// ── Tracks.
const trackStats: string[] = [];
const L = new Map<string, number>();
for (const t of w.tracks) {
  const xz = t.points.map((p) => [p[0], p[2]] as Vec2);
  const cum = cumulative(xz);
  const len = cum[cum.length - 1];
  L.set(t.id, len);
  let dmin = Infinity;
  let dmax = 0;
  for (let i = 1; i < xz.length; i++) {
    const d = cum[i] - cum[i - 1];
    dmin = Math.min(dmin, d);
    dmax = Math.max(dmax, d);
  }
  if (dmin < 0.5 || dmax > 1.5) err(`${t.id}: point spacing ${dmin.toFixed(2)}–${dmax.toFixed(2)} m (expected ~1 m)`);
  const k = curvature3(xz, 3);
  let rmin = Infinity;
  let rAt = 0;
  k.forEach((v, i) => {
    const r = 1 / Math.max(1e-9, Math.abs(v));
    if (r < rmin) {
      rmin = r;
      rAt = i;
    }
  });
  if (rmin < 18) err(`${t.id}: radius ${rmin.toFixed(1)} m < 18 m at s=${rAt}`);
  let dkMax = 0;
  for (let i = 1; i < k.length; i++) dkMax = Math.max(dkMax, Math.abs(k[i] - k[i - 1]));
  // Vertical: grade and bumpiness (second difference of Y over 1 m).
  let gmax = 0;
  let bump = 0;
  // Over 10 m chords (Y is rounded to 1 cm, so per-metre differences are quantised).
  const P = t.points;
  for (let i = 10; i < P.length; i++) gmax = Math.max(gmax, Math.abs(P[i][1] - P[i - 10][1]) / (cum[i] - cum[i - 10] || 1));
  for (let i = 10; i < P.length - 10; i++) bump = Math.max(bump, Math.abs(P[i + 10][1] - 2 * P[i][1] + P[i - 10][1]) / 100);
  const rVert = 1 / Math.max(1e-9, bump);
  if (gmax > 0.08) err(`${t.id}: grade ${(gmax * 100).toFixed(1)} % > 8 %`);
  if (rVert < 300) warn(`${t.id}: vertical curve radius down to ${rVert.toFixed(0)} m (< 300 m: bumpy?)`);
  const cover = (rs: { s0: number; s1: number }[], what: string) => {
    if (!rs.length) return err(`${t.id}: no ${what}`);
    if (Math.abs(rs[0].s0) > 0.5 || Math.abs(rs[rs.length - 1].s1 - len) > 1.5) err(`${t.id}: ${what} do not cover [0, ${len.toFixed(1)}] (${rs[0].s0}..${rs[rs.length - 1].s1})`);
    for (let i = 0; i < rs.length; i++) {
      if (rs[i].s1 <= rs[i].s0) err(`${t.id}: empty ${what} range ${i}`);
      if (i && Math.abs(rs[i].s0 - rs[i - 1].s1) > 0.01) err(`${t.id}: ${what} gap/overlap at ${rs[i].s0}`);
    }
  };
  cover(t.surfaces, 'surfaces');
  cover(t.speedLimits, 'speedLimits');
  for (const r of [...t.streetRunning, ...(t.catenary ?? [])]) if (r.s0 < -0.01 || r.s1 > len + 1.5 || r.s1 <= r.s0) err(`${t.id}: bad range ${r.s0}..${r.s1}`);
  for (const s of t.points_s) if (s < 0 || s > len) err(`${t.id}: turnout outside track at ${s}`);
  const surf: Record<string, number> = {};
  for (const s of t.surfaces) surf[s.kind] = (surf[s.kind] ?? 0) + s.s1 - s.s0;
  const wired = (t.catenary ?? [{ s0: 0, s1: len }]).reduce((a, r) => a + r.s1 - r.s0, 0);
  trackStats.push(
    `${t.id}: ${len.toFixed(1)} m, ${t.points.length} pts, min R ${rmin.toFixed(1)} m (s=${rAt}), max dκ/ds ${dkMax.toExponential(1)}, max grade ${(gmax * 100).toFixed(1)} %, min vertical radius ${rVert.toFixed(0)} m, Y ${Math.min(...t.points.map((p) => p[1])).toFixed(1)}…${Math.max(...t.points.map((p) => p[1])).toFixed(1)} m\n` +
      `    surfaces ${Object.entries(surf).map(([k2, v]) => `${k2} ${v.toFixed(0)} m`).join(', ')}; street running ${t.streetRunning.reduce((a, r) => a + r.s1 - r.s0, 0).toFixed(0)} m; wired ${wired.toFixed(0)} m ${JSON.stringify((t.catenary ?? []).map((r) => [Math.round(r.s0), Math.round(r.s1)]))}\n` +
      `    speed ${t.speedLimits.map((s) => `${Math.round(s.s0)}:${s.kmh}`).join(' ')}\n    turnouts ${t.points_s.map(Math.round).join(', ') || '—'}`,
  );
}
// Parallel spacing.
const out = w.tracks.find((t) => t.id === 'main-out');
const inn = w.tracks.find((t) => t.id === 'main-in');
let spacingLine = '';
let heightLine = '';
if (out && inn) {
  const a = out.points.map((p) => [p[0], p[2]] as Vec2);
  const b = inn.points.map((p) => [p[0], p[2]] as Vec2);
  const sp = spacingProfile(a, b);
  const v = sp.lat.filter((x, i) => sp.parallel[i] && x > 2 && x < 9);
  const neg = sp.lat.filter((x, i) => sp.parallel[i] && x < -0.5).length;
  if (neg > 20) err(`main-in is on the RIGHT of main-out over ${neg} m (Belgium drives on the right: should be left)`);
  let jump = 0;
  // Only between the end stations (beyond them the routes diverge on purpose).
  const stops = w.stations.flatMap((st) => st.platforms.filter((p) => p.trackId === 'main-out').map((p) => p.stopS));
  const sLo = Math.min(...stops) - 50;
  const sHi = Math.max(...stops) + 5;
  for (let i = Math.max(1, Math.ceil(sLo)); i < Math.min(sp.lat.length, sHi); i++) if (sp.parallel[i] && sp.parallel[i - 1]) jump = Math.max(jump, Math.abs(sp.lat[i] - sp.lat[i - 1]));
  const mean = v.reduce((x, y) => x + y, 0) / v.length;
  if (Math.min(...v) < 2.9) err(`track spacing down to ${Math.min(...v).toFixed(2)} m (< 2.9 m: kinematic envelopes overlap)`);
  if (jump > 0.05) warn(`track spacing changes by up to ${jump.toFixed(3)} m per metre`);
  // Rail level: on double track both rails sit at the same height.
  const cumB = cumulative(b);
  let dyMax = 0;
  let dyAt = 0;
  let dySum = 0;
  let dyN = 0;
  for (let i = 0; i < a.length; i++) {
    if (!sp.parallel[i] || sp.lat[i] < 2 || sp.lat[i] > 6) continue;
    const sb = sp.sb[i];
    let j = 0;
    while (j < cumB.length - 2 && cumB[j + 1] < sb) j++;
    const f = (sb - cumB[j]) / (cumB[j + 1] - cumB[j] || 1);
    const yb = inn.points[j][1] + f * (inn.points[j + 1][1] - inn.points[j][1]);
    const dy = Math.abs(out.points[i][1] - yb);
    dySum += dy;
    dyN++;
    if (dy > dyMax) {
      dyMax = dy;
      dyAt = i;
    }
  }
  if (dyMax > 0.03) err(`rail heights of parallel tracks differ by ${dyMax.toFixed(3)} m at main-out s=${dyAt} (> 3 cm)`);
  heightLine = `rail height difference on parallel track: max ${(dyMax * 100).toFixed(1)} cm (s=${dyAt}), mean ${((dySum / (dyN || 1)) * 100).toFixed(1)} cm`;
  spacingLine = `parallel over ${v.length} m: spacing mean ${mean.toFixed(2)} m, min ${Math.min(...v).toFixed(2)}, max ${Math.max(...v).toFixed(2)}, max change ${(jump * 100).toFixed(1)} cm/m`;
}

// ── Stations.
const stationLines: string[] = [];
for (const s of w.stations) {
  const parts: string[] = [];
  for (const p of s.platforms) {
    const t = w.tracks.find((x) => x.id === p.trackId);
    if (!t) {
      err(`station ${s.id}: unknown track ${p.trackId}`);
      continue;
    }
    const xz = t.points.map((q) => [q[0], q[2]] as Vec2);
    const cum = cumulative(xz);
    const len = cum[cum.length - 1];
    if (p.stopS < 0 || p.stopS > len) err(`station ${s.id}: stopS ${p.stopS} outside ${p.trackId}`);
    // Platform near edge distance to the track, and platform extent vs stopS.
    const pr = p.polygon.map((q) => projectS(xz, cum, q));
    const near = Math.min(...pr.map((r) => r.d));
    const s0 = Math.min(...pr.map((r) => r.s));
    const s1 = Math.max(...pr.map((r) => r.s));
    if (near < 1.3 || near > 1.6) err(`station ${s.id} ${p.trackId}: platform edge ${near.toFixed(2)} m from track centre`);
    if (p.stopS < s0 - 1 || p.stopS > s1 + 5) err(`station ${s.id} ${p.trackId}: stopS ${p.stopS} outside platform ${s0.toFixed(0)}..${s1.toFixed(0)}`);
    const sideOk = pr.every((r) => (p.side === 'left' ? r.lat > 0 : r.lat < 0));
    if (!sideOk) err(`station ${s.id} ${p.trackId}: side ${p.side} inconsistent with polygon`);
    if (p.height < 0.15 || p.height > 0.45) warn(`station ${s.id}: platform height ${p.height}`);
    // Platform top = rail + height: the rail must be near-level and smooth along the platform.
    const i0 = Math.max(0, Math.floor(s0));
    const i1 = Math.min(t.points.length - 1, Math.ceil(s1));
    const ys = t.points.slice(i0, i1 + 1).map((q) => q[1]);
    const g = Math.abs(ys[ys.length - 1] - ys[0]) / Math.max(1, i1 - i0);
    if (g > 0.025) warn(`station ${s.id} ${p.trackId}: rail grade ${(g * 100).toFixed(1)} % along the platform`);
    parts.push(`${p.trackId} stopS=${p.stopS.toFixed(1)} ${p.side} (${(s1 - s0).toFixed(0)} m)`);
  }
  if (!s.platforms.length) err(`station ${s.id} has no platform`);
  stationLines.push(`  ${s.name.padEnd(22)} ${parts.join(' | ')}`);
}

// ── Heights.
const terrainPath = join(dirname(file), w.terrain.file);
let tH: Float32Array | undefined;
if (!existsSync(terrainPath)) err(`terrain file missing: ${terrainPath}`);
else {
  const buf = readFileSync(terrainPath);
  if (buf.length !== w.terrain.cols * w.terrain.rows * 4) err(`terrain.bin size ${buf.length} ≠ ${w.terrain.cols}×${w.terrain.rows}×4`);
  tH = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
  for (const v of tH) if (!Number.isFinite(v) || v < -100 || v > 400) {
    err(`terrain value out of range: ${v}`);
    break;
  }
}
const terrainAt = (x: number, z: number) => {
  if (!tH) return NaN;
  const T = w.terrain;
  const fx = Math.min(T.cols - 1.001, Math.max(0, (x - T.originX) / T.cellSize));
  const fz = Math.min(T.rows - 1.001, Math.max(0, (z - T.originZ) / T.cellSize));
  const i = Math.floor(fx);
  const j = Math.floor(fz);
  const u = fx - i;
  const v = fz - j;
  const g = (a: number, b: number) => tH![b * T.cols + a];
  return (g(i, j) * (1 - u) + g(i + 1, j) * u) * (1 - v) + (g(i, j + 1) * (1 - u) + g(i + 1, j + 1) * u) * v;
};
let badH = 0;
let badBase = 0;
const src: Record<string, number> = {};
const roofs: Record<string, number> = {};
for (const b of w.buildings) {
  src[b.heightSource] = (src[b.heightSource] ?? 0) + 1;
  roofs[b.roof.shape] = (roofs[b.roof.shape] ?? 0) + 1;
  if (b.height < 2 || b.height > 250 || b.roof.height < 0 || b.roof.height > 50) badH++;
  const c = b.footprint[0];
  if (Math.abs(b.baseY - terrainAt(c[0], c[1])) > 20) badBase++;
}
if (badH) err(`${badH} buildings with implausible heights`);
if (badBase) warn(`${badBase} buildings with baseY > 20 m from the terrain grid (cliffs / steep slopes?)`);
let badTree = 0;
for (const t of w.trees) if (t.height < 1 || t.height > 45 || Math.abs(t.pos[1] - terrainAt(t.pos[0], t.pos[2])) > 20) badTree++;
if (badTree) warn(`${badTree} trees with implausible height or base`);
for (const c of w.crossings) {
  const len = L.get(c.trackId);
  if (len === undefined) err(`crossing ${c.id}: unknown track`);
  else if (c.s < 0 || c.s > len) err(`crossing ${c.id}: s outside track`);
  if (c.kind === 'road' && !c.roadId) warn(`crossing ${c.id}: road crossing without roadId`);
}

// ── Tracks vs buildings (tracks must not run through buildings, except roofs/canopies/bridges).
let through = 0;
const throughIds: string[] = [];
for (const b of w.buildings) {
  if (b.trackDist > 0.01) continue;
  if (b.kind === 'roof' || b.kind === 'bridge' || b.kind === 'canopy' || (b.minHeight ?? 0) > 3.5) continue;
  through++;
  throughIds.push(b.id);
}
if (through) warn(`${through} buildings touched by a track centreline: ${throughIds.slice(0, 10).join(', ')}`);

// ── line.json
const linePath = join(dirname(file), 'line.json');
let lineSummary = 'line.json missing';
if (existsSync(linePath)) {
  const line = JSON.parse(readFileSync(linePath, 'utf8')) as LineOverview;
  lineSummary = `line.json: ${line.stations.length} stations, ${line.routes.length} routes, branches ${line.branches.map((b) => `${b.id}(${b.stationIds.length})`).join(' ')}`;
}

// ── Summary.
const mb = (p: string) => (existsSync(p) ? `${(statSync(p).size / 1e6).toFixed(2)} MB` : '—');
console.log(`world.json ${mb(file)}, terrain.bin ${mb(terrainPath)}, ortho ${w.terrain.orthophoto ? mb(join(dirname(file), w.terrain.orthophoto)) : '—'}; ${nums} numbers`);
console.log(`segment ${w.meta.segment.from} → ${w.meta.segment.to}; origin ${w.meta.origin.lat}, ${w.meta.origin.lon}, alt ${w.meta.origin.alt} m`);
console.log(`counts: tracks ${w.tracks.length}, stations ${w.stations.length}, buildings ${w.buildings.length}, roads ${w.roads.length}, areas ${w.areas.length}, trees ${w.trees.length}, furniture ${w.furniture.length}, crossings ${w.crossings.length}, landmarks ${w.landmarks.length}`);
console.log(`building heights: ${Object.entries(src).map(([k, v]) => `${k} ${v}`).join(', ')}; roofs: ${Object.entries(roofs).map(([k, v]) => `${k} ${v}`).join(', ')}`);
const hs = w.buildings.map((b) => b.height + b.roof.height).sort((a, b) => a - b);
console.log(`  total height median ${hs[hs.length >> 1]?.toFixed(1)} m, p95 ${hs[Math.floor(hs.length * 0.95)]?.toFixed(1)} m, max ${hs[hs.length - 1]?.toFixed(1)} m; with shop/amenity ${w.buildings.filter((b) => b.groundUse).length}`);
const ak: Record<string, number> = {};
for (const a of w.areas) ak[a.kind] = (ak[a.kind] ?? 0) + 1;
console.log(`areas: ${Object.entries(ak).map(([k, v]) => `${k} ${v}`).join(', ')}`);
const fk: Record<string, number> = {};
for (const f of w.furniture) fk[f.kind] = (fk[f.kind] ?? 0) + 1;
console.log(`furniture: ${Object.entries(fk).map(([k, v]) => `${k} ${v}`).join(', ')}`);
const ck: Record<string, number> = {};
for (const c of w.crossings) ck[`${c.trackId}/${c.kind}${c.signalised ? '*' : ''}`] = (ck[`${c.trackId}/${c.kind}${c.signalised ? '*' : ''}`] ?? 0) + 1;
console.log(`crossings (* = signalised): ${Object.entries(ck).map(([k, v]) => `${k} ${v}`).join(', ')}`);
console.log(`trees: height median ${[...w.trees.map((t) => t.height)].sort((a, b) => a - b)[w.trees.length >> 1]} m`);
console.log(`landmarks: ${w.landmarks.map((l) => `${l.name}${l.wikidata ? ` (${l.wikidata})` : ''}`).join('; ')}`);
console.log(`terrain ${w.terrain.cols}×${w.terrain.rows} @ ${w.terrain.cellSize} m from (${w.terrain.originX}, ${w.terrain.originZ})`);
console.log('tracks:\n  ' + trackStats.join('\n  '));
console.log('  ' + spacingLine);
console.log('  ' + heightLine);
if (out) {
  const xz = out.points.map((q) => [q[0], q[2]] as Vec2);
  const s0 = projectS(xz, cumulative(xz), [0, 0]).s;
  console.log(`stations (main-out chainage from the origin = stopS − ${s0.toFixed(1)}):`);
} else console.log('stations:');
console.log(stationLines.join('\n'));
console.log(lineSummary);
for (const m of warns) console.log(`WARN  ${m}`);
for (const m of errors.slice(0, 60)) console.log(`ERROR ${m}`);
if (errors.length > 60) console.log(`… ${errors.length - 60} more errors`);
console.log(errors.length ? `\n${errors.length} error(s)` : '\nall checks passed');
process.exit(errors.length ? 1 : 0);
void segDist;

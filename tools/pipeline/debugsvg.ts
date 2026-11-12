/** Top-down SVG renders of world.json for visual checks (public/data/debug*.svg). */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Vec2 } from '../../src/core/contracts.ts';
import type { WorldData } from '../../src/world/schema.ts';

const AREA_FILL: Record<string, string> = {
  park: '#b7d9a0', grass: '#c9e5b0', water: '#8fc1e3', plaza: '#e6dfd3', parking: '#d9d9d9', forest: '#8fbf7f',
  railway: '#d8cfe0', pitch: '#a8d8a0', garden: '#cde8b8', cemetery: '#b8ccb0', construction: '#e8d8b0',
};
const SURF: Record<string, string> = { grass: '#3c9a3c', paved: '#8a7d6b', asphalt: '#444', ballast: '#9a8f80', concrete: '#b0b0b0' };

function path(pts: Vec2[], close = true): string {
  return pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('') + (close ? 'Z' : '');
}

function heightColour(h: number): string {
  const t = Math.max(0, Math.min(1, (h - 3) / 40));
  const r = Math.round(250 - t * 150);
  const g = Math.round(220 - t * 160);
  const b = Math.round(180 - t * 60);
  return `rgb(${r},${g},${b})`;
}

export function renderSvg(w: WorldData, view: { minX: number; minZ: number; maxX: number; maxZ: number }, opts: { labels?: boolean; detail?: boolean } = {}): string {
  const W = view.maxX - view.minX;
  const H = view.maxZ - view.minZ;
  const k = Math.max(W, H) / 2400; // metres per output pixel at 2400 px
  const inView = (pts: Vec2[]) => pts.some((p) => p[0] >= view.minX - 50 && p[0] <= view.maxX + 50 && p[1] >= view.minZ - 50 && p[1] <= view.maxZ + 50);
  const o: string[] = [];
  o.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${view.minX} ${view.minZ} ${W} ${H}" width="100%" height="100%" preserveAspectRatio="xMidYMid meet" style="background:#f4f1ea">`);
  o.push(`<g stroke="none">`);
  for (const a of w.areas) {
    if (!inView(a.polygon)) continue;
    const d = path(a.polygon) + (a.holes ?? []).map((h) => path(h)).join('');
    o.push(`<path d="${d}" fill="${AREA_FILL[a.kind] ?? '#eee'}" fill-rule="evenodd" opacity="0.9"/>`);
  }
  o.push(`</g><g fill="none" stroke-linecap="round" stroke-linejoin="round">`);
  const roadCol = (k: string) => (/footway|path|pedestrian|steps|cycleway/.test(k) ? (k === 'cycleway' ? '#7aa7d8' : '#d8c8b0') : '#ffffff');
  for (const r of [...w.roads].sort((a, b) => a.width - b.width)) {
    const pts = r.points.map((p) => [p[0], p[2]] as Vec2);
    if (!inView(pts)) continue;
    o.push(`<path d="${path(pts, false)}" stroke="#999" stroke-width="${r.width + 2 * k}"/>`);
    o.push(`<path d="${path(pts, false)}" stroke="${roadCol(r.kind)}" stroke-width="${r.width}"/>`);
  }
  o.push(`</g><g stroke="#555" stroke-width="${0.6 * k}">`);
  for (const b of w.buildings) {
    if (!inView(b.footprint)) continue;
    const d = path(b.footprint) + (b.holes ?? []).map((h) => path(h)).join('');
    const stroke = b.heightSource === 'lidar' ? '#555' : b.heightSource === 'guess' ? '#d00' : '#a0a';
    o.push(`<path d="${d}" fill="${heightColour(b.height + b.roof.height)}" fill-rule="evenodd" stroke="${stroke}"/>`);
  }
  o.push(`</g>`);
  // Stations
  for (const s of w.stations) for (const p of s.platforms) o.push(`<path d="${path(p.polygon)}" fill="#ffcc33" stroke="#a07000" stroke-width="${0.5 * k}"/>`);
  // Tracks with surfaces + catenary
  for (const t of w.tracks) {
    const pts = t.points.map((p) => [p[0], p[2]] as Vec2);
    const sAt = (s: number) => Math.max(0, Math.min(pts.length - 1, Math.round(s)));
    for (const s of t.surfaces) o.push(`<path d="${path(pts.slice(sAt(s.s0), sAt(s.s1) + 1), false)}" fill="none" stroke="${SURF[s.kind]}" stroke-width="2.4"/>`);
    for (const s of t.streetRunning) o.push(`<path d="${path(pts.slice(sAt(s.s0), sAt(s.s1) + 1), false)}" fill="none" stroke="#ff8800" stroke-width="0.8" stroke-dasharray="2 2"/>`);
    o.push(`<path d="${path(pts, false)}" fill="none" stroke="${t.id === 'main-out' ? '#d50911' : '#1040c0'}" stroke-width="${Math.max(0.35, 1.2 * k)}"/>`);
    for (const c of t.catenary ?? []) o.push(`<path d="${path(pts.slice(sAt(c.s0), sAt(c.s1) + 1), false)}" fill="none" stroke="#000" stroke-width="0.25" stroke-dasharray="0.6 1.2"/>`);
    for (const s of t.points_s) {
      const p = pts[sAt(s)];
      o.push(`<circle cx="${p[0]}" cy="${p[1]}" r="${2.2 * Math.max(1, k)}" fill="none" stroke="#000" stroke-width="${0.5 * Math.max(1, k)}"/>`);
    }
    if (opts.labels) {
      for (let s = 0; s < pts.length; s += 100) {
        const p = pts[s];
        o.push(`<text x="${p[0] + 3 * k}" y="${p[1]}" font-size="${8 * k}" fill="${t.id === 'main-out' ? '#d50911' : '#1040c0'}">${t.id === 'main-out' ? '' : '·'}${s}</text>`);
      }
    }
  }
  // Crossings
  for (const c of w.crossings) {
    const t = w.tracks.find((x) => x.id === c.trackId)!;
    const p = t.points[Math.max(0, Math.min(t.points.length - 1, Math.round(c.s)))];
    const col = c.kind === 'road' ? '#000' : c.kind === 'cycle' ? '#06c' : '#c0c';
    o.push(`<rect x="${p[0] - 1.2}" y="${p[2] - 1.2}" width="2.4" height="2.4" fill="${c.signalised ? col : 'none'}" stroke="${col}" stroke-width="0.4"/>`);
  }
  // Trees, furniture
  for (const tr of w.trees) o.push(`<circle cx="${tr.pos[0]}" cy="${tr.pos[2]}" r="${(tr.crown ?? 4) / 2}" fill="#2e7d32" fill-opacity="0.45" stroke="#1b5e20" stroke-width="${0.3 * k}"/>`);
  if (opts.detail)
    for (const f of w.furniture) {
      const col = f.kind === 'streetLamp' ? '#f0a000' : f.kind === 'trafficSignal' || f.kind === 'tramSignal' ? '#e00' : f.kind === 'catenaryPole' ? '#000' : '#666';
      o.push(`<circle cx="${f.pos[0]}" cy="${f.pos[2]}" r="0.5" fill="${col}"/>`);
    }
  if (opts.labels) {
    for (const s of w.stations) {
      const p = s.platforms[0]?.polygon[0];
      if (p) o.push(`<text x="${p[0] + 6 * k}" y="${p[1]}" font-size="${14 * k}" font-family="sans-serif" font-weight="bold" fill="#000" stroke="#fff" stroke-width="${3 * k}" paint-order="stroke">${s.name}</text>`);
    }
    for (const l of w.landmarks) {
      if (l.pos[0] < view.minX || l.pos[0] > view.maxX || l.pos[2] < view.minZ || l.pos[2] > view.maxZ) continue;
      o.push(`<text x="${l.pos[0]}" y="${l.pos[2]}" font-size="${10 * k}" font-family="sans-serif" fill="#603" stroke="#fff" stroke-width="${2.5 * k}" paint-order="stroke" text-anchor="middle">${l.name.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>`);
    }
  }
  // Scale bar 100 m
  const sx = view.minX + W * 0.03;
  const sz = view.maxZ - H * 0.03;
  o.push(`<path d="M${sx} ${sz}h100" stroke="#000" stroke-width="${3 * k}"/><text x="${sx}" y="${sz - 5 * k}" font-size="${12 * k}" font-family="sans-serif">100 m</text>`);
  o.push(`</svg>`);
  return o.join('\n');
}

export function writeDebugSvgs(w: WorldData, outDir: string) {
  const all = w.tracks.flatMap((t) => t.points.map((p) => [p[0], p[2]] as Vec2));
  const minX = Math.min(...all.map((p) => p[0])) - 250;
  const maxX = Math.max(...all.map((p) => p[0])) + 250;
  const minZ = Math.min(...all.map((p) => p[1])) - 150;
  const maxZ = Math.max(...all.map((p) => p[1])) + 150;
  const cx = (minX + maxX) / 2;
  const half = Math.max(maxX - minX, maxZ - minZ) / 2;
  const cz = (minZ + maxZ) / 2;
  writeFileSync(join(outDir, 'debug.svg'), renderSvg(w, { minX: cx - half, maxX: cx + half, minZ: cz - half, maxZ: cz + half }, { labels: true }));
  const zoom = (name: string, c: Vec2, r: number) =>
    writeFileSync(join(outDir, `debug-${name}.svg`), renderSvg(w, { minX: c[0] - r, maxX: c[0] + r, minZ: c[1] - r, maxZ: c[1] + r }, { labels: true, detail: true }));
  const stCentre = (id: string): Vec2 | undefined => {
    const s = w.stations.find((x) => x.id === id);
    const p = s?.platforms[0]?.polygon;
    if (!p) return undefined;
    return [p.reduce((a, q) => a + q[0], 0) / p.length, p.reduce((a, q) => a + q[1], 0) / p.length];
  };
  w.stations.forEach((s, i) => {
    const c = stCentre(s.id);
    if (c && (i === 0 || i === w.stations.length - 1)) zoom(s.id, c, 220);
  });
  // Mid-route zooms every ~700 m along main-out.
  const out = w.tracks.find((t) => t.id === 'main-out')!;
  for (let s = 700; s < out.points.length - 300; s += 700) zoom(`s${s}`, [out.points[s][0], out.points[s][2]], 200);
}

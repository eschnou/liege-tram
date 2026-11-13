#!/usr/bin/env node
// Photo / before / after sheets for surveyed street fronts, rendered by the world sandbox (npm run dev must be running).
//   node tools/facade-survey/compare.mjs [--ids=w1,w2,...] [--max=12] [--page=dev/world.html] [--time=13] [--weather=overcast]
// For each building: the rectified photo, the purely procedural front (?facades=0) and the surveyed front, from the
// same camera straight in front of the wall. Output: shots/facade-survey/<id>.jpg and sheet-<n>.jpg.
import { chromium } from 'playwright';
import { mkdirSync, readFileSync } from 'node:fs';
import sharp from 'sharp';

const opt = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split(/=(.*)/s).slice(0, 2)));
const CACHE = 'tools/facade-survey/.cache';
const OUT = 'shots/facade-survey';
const survey = JSON.parse(readFileSync('public/data/facades.json', 'utf8')).buildings;
const crops = JSON.parse(readFileSync(`${CACHE}/crops/index.json`, 'utf8')).filter((c) => c.view === 0);
let ids = opt.ids ? opt.ids.split(',') : Object.keys(survey);
const cropOf = (id) => crops.find((c) => c.building === id && c.edge === survey[id]?.edge);
ids = ids.filter((id) => survey[id] && cropOf(id)).sort((a, b) => cropOf(a).s - cropOf(b).s);
if (opt.max) {
  const n = Number(opt.max), step = Math.max(1, ids.length / n);
  ids = Array.from({ length: Math.min(n, ids.length) }, (_, i) => ids[Math.floor(i * step)]);
}
mkdirSync(OUT, { recursive: true });
const W = 900, H = 1000;
const browser = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });

async function shoot(facades) {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  page.on('pageerror', (e) => console.error('page error:', String(e)));
  const url = `http://localhost:5173/${opt.page ?? 'dev/world.html'}?view=free&life=0&tram=0&ai=0&time=${opt.time ?? 13}&weather=${opt.weather ?? 'overcast'}&day=100&facades=${facades}`;
  await page.goto(url, { waitUntil: 'load' });
  await page.evaluate('window.world.whenReady()');
  const out = {};
  for (const id of ids) {
    const c = cropOf(id);
    const ok = await page.evaluate(({ id, edge, height }) => {
      const p = globalThis.buildings.preps.find((q) => q.b.id === id);
      if (!p) return false;
      const e = p.edges[edge];
      const mx = (e.ax + e.bx) / 2, mz = (e.az + e.bz) / 2;
      // straight on from mid-height (like the rectified photo), far enough to frame the whole front with a 50° lens
      const dist = Math.max(8, Math.min(40, Math.max(e.len / 2 / 0.42, height / 2 / 0.466) * 1.15));
      const y = p.gStreet + height * 0.5;
      window.world.cam([mx + e.nx * dist, y, mz + e.nz * dist], [mx, y, mz], 50);
      return true;
    }, { id, edge: c.edge, height: c.height + Math.min(c.roofH, 4) });
    if (!ok) continue;
    // near façades are meshed in background slices as the camera arrives
    await page.waitForFunction('globalThis.buildings.stats.queued() === 0', null, { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(700);
    out[id] = await page.screenshot({ type: 'png' });
  }
  await page.close();
  return out;
}

const before = await shoot(0);
const after = await shoot(1);
await browser.close();

const label = (text, w) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="34"><rect width="100%" height="100%" fill="#111"/><text x="10" y="23" font-family="Helvetica, Arial, sans-serif" font-size="18" fill="#fff">${text}</text></svg>`);
const CH = 640;
const files = [];
for (const id of ids) {
  if (!before[id] || !after[id]) continue;
  const c = cropOf(id);
  const fit = async (input) => sharp(input).resize({ height: CH, width: Math.round((CH * W) / H), fit: 'contain', background: '#222' }).toBuffer();
  const photo = await sharp(`${CACHE}/crops/${c.file}`).resize({ height: CH, width: Math.round((CH * W) / H), fit: 'contain', background: '#222' }).toBuffer();
  const cw = Math.round((CH * W) / H);
  const parts = [[photo, `photo ${c.date} · ${id}`], [await fit(before[id]), 'avant (procédural)'], [await fit(after[id]), 'après (relevé)']];
  const comp = [];
  parts.forEach(([buf, text], k) => {
    comp.push({ input: label(text, cw), left: k * (cw + 6), top: 0 });
    comp.push({ input: buf, left: k * (cw + 6), top: 34 });
  });
  const file = `${OUT}/${id}.jpg`;
  await sharp({ create: { width: 3 * cw + 12, height: CH + 34, channels: 3, background: '#111' } }).composite(comp).jpeg({ quality: 88 }).toFile(file);
  files.push(file);
}
console.log(`wrote ${files.length} comparisons to ${OUT}`);

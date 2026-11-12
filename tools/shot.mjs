#!/usr/bin/env node
// Headless GPU screenshot of a page served by the shared dev server (npm run dev, port 5173).
// Usage: node tools/shot.mjs <path-or-url> <out.png> [--wait=3000] [--size=1600x900] [--eval="js"] [--keys=KeyW,KeyW]
// Exits 1 and prints console errors if the page logged any.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const [target, out = 'shots/shot.png', ...rest] = process.argv.slice(2);
if (!target) {
  console.error('usage: node tools/shot.mjs <path-or-url> <out.png> [--wait=ms] [--size=WxH] [--eval=js] [--keys=a,b]');
  process.exit(2);
}
const opt = Object.fromEntries(rest.map((a) => a.replace(/^--/, '').split(/=(.*)/s).slice(0, 2)));
const [w, h] = (opt.size ?? '1600x900').split('x').map(Number);
const url = target.startsWith('http') ? target : `http://localhost:5173/${target.replace(/^\//, '')}`;

const browser = await chromium.launch({
  headless: true,
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width: w, height: h } });
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
  else if (opt.verbose) console.log(`[${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(url, { waitUntil: 'load' });
await page.waitForTimeout(Number(opt.wait ?? 3000));
if (opt.keys) for (const k of opt.keys.split(',')) await page.keyboard.press(k);
if (opt.eval) console.log('eval →', JSON.stringify(await page.evaluate(opt.eval)));
if (opt.keys || opt.eval) await page.waitForTimeout(500);
mkdirSync(dirname(out), { recursive: true });
await page.screenshot({ path: out });
await browser.close();
console.log(`saved ${out} (${w}x${h}) from ${url}`);
if (errors.length) {
  console.error(`console errors (${errors.length}):\n` + errors.slice(0, 20).join('\n'));
  process.exit(1);
}

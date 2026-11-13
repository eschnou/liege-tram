/**
 * Capture one teaser shot, deterministically, from the real app (index.html) with real GPU rendering (headless Chromium,
 * same flags as tools/shot.mjs) against the shared dev server on :5173. One browser, closed at the end (machine-load rule).
 *
 *   node marketing/teaser/capture.ts <shot-id> [--stills=0,60,120] [--frames=a-b]
 *
 *   (no option)      capture every frame of the shot → marketing/teaser/work/frames/<id>/f00000.jpg … + events.json
 *   --stills=…       rehearsal: step through the shot, save only these frames → work/stills/<id>-fNNNNN.jpg, print state
 *
 * The shot list (camera paths, time, weather, set-up) is in shots.ts. The page side is `window.app.capture`
 * (src/app/capture.ts): the real-time loop is frozen and each step advances everything by exactly 1/30 s.
 */
import { chromium } from 'playwright';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SHOTS, HELPERS, type Shot } from './shots.ts';

const HERE = import.meta.dirname;
const args = process.argv.slice(2);
const opt = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => a.replace(/^--/, '').split(/=(.*)/s).slice(0, 2)));
const id = args.find((a) => !a.startsWith('--'));
const shot: Shot | undefined = SHOTS.find((s) => s.id === id);
if (!shot) {
  console.error(`usage: node marketing/teaser/capture.ts <shot-id> [--stills=0,60]\nshots: ${SHOTS.map((s) => s.id).join(', ')}`);
  process.exit(2);
}
const FPS = 30;
const total = Math.round(shot.dur * FPS);
const stills = opt.stills !== undefined ? opt.stills.split(',').map(Number) : null;
const outDir = stills ? join(HERE, 'work', 'stills') : join(HERE, 'work', 'frames', shot.id);
if (!stills) rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const q = new URLSearchParams({ q: 'high', dynres: '0', mute: '1', play: '1', mode: 'ride', ...Object.fromEntries(Object.entries(shot.query).map(([k, v]) => [k, String(v)])) });
const url = `http://localhost:5173/index.html?${q}`;
const t0 = Date.now();
const browser = await chromium.launch({
  headless: true,
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
});
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  await page.routeWebSocket(/.*/, () => {}); // no Vite HMR reload under the capture
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => (window as unknown as { app?: { state: string } }).app?.state === 'running', null, { timeout: 180_000, polling: 250 });
  await page.evaluate(`window.lifeRender ? window.lifeRender.peopleReady() : true`);
  await page.evaluate(HELPERS);
  const info = await page.evaluate(`(() => { const r = window.app.renderer; return { buffer: [r.domElement.width, r.domElement.height], pr: r.getPixelRatio(), post: !!window.app.post, programs: window.app.programCount }; })()`);
  console.log(`[${shot.id}] loaded in ${((Date.now() - t0) / 1000).toFixed(0)} s · ${JSON.stringify(info)}`);
  await page.evaluate(`window.app.capture.begin({ fps: ${FPS} })`);
  if (shot.hud) await page.evaluate(`(T.hudPrep(), window.app.capture.hudMode(${JSON.stringify(shot.hudMode ?? 'drive')}))`);
  if (shot.audio && !stills) await page.evaluate(`window.app.capture.recordAudio(true)`);
  if (shot.setup) await page.evaluate(shot.setup);
  await page.evaluate(`window.app.capture.path(${JSON.stringify(shot.path ?? null)})`);
  await page.evaluate(`window.app.capture.look(${JSON.stringify(shot.look ?? null)})`);
  // warm-up: city life settles, exposure adapts, building tiles stream in (their builder runs between our calls)
  const warm = shot.warm ?? 90;
  const wa = [...(shot.warmActions ?? [])].sort((x, y) => x.f - y.f);
  for (let i = 0; i < warm; ) {
    while (wa.length && wa[0].f <= i) await page.evaluate(wa.shift()!.js);
    const n = Math.min(10, warm - i, wa.length ? wa[0].f - i : 10);
    await page.evaluate(`window.app.capture.step(${n})`);
    i += n;
    await page.waitForTimeout(30);
  }
  for (let i = 0; i < 100; i++) {
    const queued = await page.evaluate(`window.buildings ? window.buildings.stats.queued() : 0`);
    if (!queued) break;
    await page.waitForTimeout(100);
  }
  if (shot.preroll) await page.evaluate(shot.preroll);
  await page.evaluate(`window.app.capture.roll()`);
  const probe = shot.probe ?? `T.probe()`;
  const tc = Date.now();
  const want = new Set(stills ?? []);
  const last = stills ? Math.min(total - 1, Math.max(...stills)) : total - 1;
  for (let f = 0; f <= last; f++) {
    for (const a of shot.actions ?? []) if (a.f === f) await page.evaluate(a.js);
    const grab = !stills || want.has(f);
    const name = stills ? `${shot.id}-f${String(f).padStart(5, '0')}.jpg` : `f${String(f).padStart(5, '0')}.jpg`;
    if (shot.hud) {
      await page.evaluate(`(window.app.capture.step(1), T.tickHud())`);
      if (grab) await page.screenshot({ path: join(outDir, name), type: 'jpeg', quality: 95 });
    } else if (grab) {
      const data = (await page.evaluate(`window.app.capture.step(1, { type: 'image/jpeg', quality: 0.95 })`)) as string;
      writeFileSync(join(outDir, name), Buffer.from(data.slice(data.indexOf(',') + 1), 'base64'));
    } else await page.evaluate(`window.app.capture.step(1)`);
    if (stills && want.has(f)) console.log(`  f${f} ${JSON.stringify(await page.evaluate(probe))}`);
    if (!stills && f % 60 === 0) console.log(`  f${f}/${total} ${((Date.now() - tc) / Math.max(1, f) ).toFixed(0)} ms/frame ${JSON.stringify(await page.evaluate(probe))}`);
  }
  const events = await page.evaluate(`window.app.capture.events()`);
  if (!stills) {
    writeFileSync(join(outDir, 'events.json'), JSON.stringify({ shot: shot.id, fps: FPS, frames: total, url, events }, null, 1));
    if (shot.audio) writeFileSync(join(outDir, 'audio.json'), JSON.stringify(await page.evaluate(`window.app.capture.audioFrames()`)));
    console.log(`[${shot.id}] ${total} frames in ${((Date.now() - tc) / 1000).toFixed(0)} s → ${outDir}`);
  } else console.log(`[${shot.id}] events: ${JSON.stringify(events).slice(0, 1500)}`);
} finally {
  await browser.close();
}
if (errors.length) console.error(`console errors (${errors.length}):\n${errors.slice(0, 10).join('\n')}`);

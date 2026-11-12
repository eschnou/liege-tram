/**
 * End-to-end drive of the real app (index.html) through Playwright, with real GPU rendering (same flags as
 * tools/shot.mjs) against the shared dev server on :5173.
 *
 *   node dev/app-e2e.ts [scenario ...] [--out=shots/app] [--size=1600x900] [--dpr=1] [--q=high]
 *
 * Scenarios (default: all): title, drive, ride, views, dusk, night, rain, summary, perf
 * Every console error / page error fails the run (listed at the end). Screenshots go to --out.
 */
import { chromium, type Page } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => a.replace(/^--/, '').split(/=(.*)/s).slice(0, 2)));
const scenarios = args.filter((a) => !a.startsWith('--'));
const want = (s: string) => scenarios.length === 0 || scenarios.includes(s);
const out = opt.out ?? 'shots/app';
const [W, H] = (opt.size ?? '1600x900').split('x').map(Number);
const dpr = Number(opt.dpr ?? 1);
const BASE = 'http://localhost:5173/index.html';
mkdirSync(out, { recursive: true });

const errors: string[] = [];
const log: string[] = [];
const note = (s: string) => {
  console.log(s);
  log.push(s);
};

const browser = await chromium.launch({
  headless: true,
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--autoplay-policy=no-user-gesture-required'],
});

/** Other agents edit files while we drive: never let Vite's HMR reload the page under the test. */
async function noHmr(page: Page): Promise<void> {
  await page.routeWebSocket(/.*/, () => {
    /* swallow: the Vite client sees a silent socket */
  });
}

async function open(query: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: dpr });
  await noHmr(page);
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[${query}] ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`[${query}] ${String(e)}`));
  const t0 = Date.now();
  await page.goto(`${BASE}?${query}`, { waitUntil: 'load' });
  await page.waitForFunction(() => (window as unknown as { app?: { state: string } }).app?.state !== undefined, null, { timeout: 120_000, polling: 250 });
  const timings = await page.evaluate(() => (window as unknown as { app: { timings: unknown } }).app.timings);
  note(`opened ?${query} in ${Date.now() - t0} ms · app timings ${JSON.stringify(timings)}`);
  return page;
}

const shot = async (page: Page, name: string) => {
  await page.screenshot({ path: `${out}/${name}.png` });
  note(`  shot ${out}/${name}.png`);
};
const ev = <T>(page: Page, js: string): Promise<T> => page.evaluate(js) as Promise<T>;
const appState = (page: Page) =>
  ev<{ state: string; s: number; v: number; doors: string; next: string; dist: number; panto: number; src: string; score: number; mode: string; cam: string }>(
    page,
    `(() => { const a = window.app, st = a.sim.player.state, lv = a.sim.line.view; return { state: a.state, s: +st.s.toFixed(1), v: +(st.v*3.6).toFixed(1), doors: st.doorsRight.phase, next: lv.hasNextStop ? lv.nextStop.name : '-', dist: lv.hasNextStop ? +lv.nextStop.distance.toFixed(1) : 0, panto: +st.pantograph.toFixed(2), src: st.powerSource, score: a.sim.line.score.total, mode: a.sim.mode, cam: a.rig.current }; })()`,
  );
const hold = async (page: Page, key: string, ms: number) => {
  await page.keyboard.down(key);
  await page.waitForTimeout(ms);
  await page.keyboard.up(key);
};
const tap = async (page: Page, key: string) => {
  await page.keyboard.press(key);
  await page.waitForTimeout(120);
};
/** Settle the frame (sky adaptation, streaming, AO/bloom) before a screenshot. */
const settle = (page: Page, ms = 1500) => page.waitForTimeout(ms);

/** Drive with the master controller toward a stop `distance` metres ahead: accelerate, coast, brake to the mark. */
async function driveToStop(page: Page, target: string): Promise<void> {
  const t0 = Date.now();
  let phase = 'accel';
  while (Date.now() - t0 < 180_000) {
    const s = await appState(page);
    const v = s.v / 3.6;
    // until the target is the next stop (still standing at the previous one), the distance to brake for is far away
    const d = s.next === target ? s.dist : 1e4;
    const brakeDist = (v * v) / (2 * 0.9) + v * 1.2; // comfortable 0.9 m/s² plus reaction
    if (s.next === '-' || (s.next === target && d < 1.2 && v < 0.3)) break;
    if (d - brakeDist < 4 || d < 3) {
      if (phase !== 'brake') {
        phase = 'brake';
        await tap(page, 'KeyX');
      }
      // proportional braking by holding S briefly
      const need = v > 0.1 ? (v * v) / (2 * Math.max(0.5, d - 0.6)) : 0;
      if (need > 0.7) await hold(page, 'KeyS', 140);
      else if (need < 0.4 && v > 1.5) await hold(page, 'KeyW', 60);
      else await page.waitForTimeout(100);
      if (v < 0.05 && d > 2) {
        // stopped short: creep
        await tap(page, 'KeyX');
        await hold(page, 'KeyW', 400);
        phase = 'creep';
      }
    } else if (v < 11.5) {
      if (phase !== 'accel') {
        phase = 'accel';
        await tap(page, 'KeyX');
      }
      await hold(page, 'KeyW', 250);
    } else {
      if (phase !== 'coast') {
        phase = 'coast';
        await tap(page, 'KeyX');
      }
      await page.waitForTimeout(200);
    }
  }
  // hold the brake at standstill
  await tap(page, 'KeyC');
  const s = await appState(page);
  note(`  → ${target}: stopped at ${s.dist} m from the mark (${s.next}), ${((Date.now() - t0) / 1000).toFixed(0)} s real time`);
}

// ───────────────────────────── scenarios ─────────────────────────────

if (want('title')) {
  const page = await open('time=12.5&weather=clear');
  await settle(page, 2500);
  await shot(page, '01-title');
  await page.close();
}

if (want('drive')) {
  const page = await open('time=12.5&weather=clear&mode=drive');
  await page.click('text=Commencer la conduite');
  await settle(page, 3000);
  await shot(page, '02-cab-departure-noon');
  note(`  state ${JSON.stringify(await appState(page))}`);
  // serve Guillemins: release right doors, wait for the exchange, close, depart
  await tap(page, 'KeyD');
  await page.waitForTimeout(6000);
  await shot(page, '03-guillemins-doors-open');
  for (let i = 0; i < 20; i++) {
    const ex = await ev<number>(page, 'window.app.sim.line.view.exchangeRemaining');
    if (ex <= 0) break;
    await page.waitForTimeout(1000);
  }
  await hold(page, 'KeyG', 1500);
  await page.waitForTimeout(4000);
  note(`  after closing: ${JSON.stringify(await appState(page))}`);
  await tap(page, 'Escape');
  await settle(page, 800);
  await shot(page, '04-pause-menu');
  await tap(page, 'Escape');
  await page.waitForTimeout(500);
  await driveToStop(page, 'Petit Paradis');
  await shot(page, '05-arrival-petit-paradis');
  await tap(page, 'KeyD');
  await page.waitForTimeout(7000);
  await shot(page, '06-petit-paradis-doors-open');
  await tap(page, 'Digit2');
  await settle(page, 2000);
  await shot(page, '07-saloon-window-seat');
  await tap(page, 'Digit3');
  await settle(page, 2000);
  await shot(page, '08-chase-at-stop');
  note(`  final ${JSON.stringify(await appState(page))}`);
  await page.close();
}

if (want('views')) {
  const page = await open('time=14&weather=partlyCloudy&mode=ride&play=1');
  await ev(page, 'window.app.teleport(1300, 10)');
  await settle(page, 4000);
  await tap(page, 'Digit1');
  await settle(page, 2000);
  await shot(page, '10-cab-avroy-grass');
  await tap(page, 'Digit3');
  await settle(page, 1500);
  await shot(page, '11-chase-avroy');
  await tap(page, 'Digit5');
  await settle(page, 2500);
  await shot(page, '12-drone-avroy');
  await tap(page, 'Digit4');
  await settle(page, 3000);
  await shot(page, '13-trackside');
  await tap(page, 'Digit6');
  await settle(page, 2000);
  await shot(page, '14-orbit');
  await tap(page, 'KeyM');
  await settle(page, 500);
  await shot(page, '15-photo-mode');
  await tap(page, 'KeyM');
  // take control back from the autopilot
  await tap(page, 'KeyN');
  await page.waitForTimeout(800);
  note(`  after N: ${JSON.stringify(await appState(page))}`);
  await page.close();
}

if (want('dusk')) {
  const page = await open('time=21.3&weather=clear&mode=ride&play=1');
  await ev(page, 'window.app.teleport(1500, 9)');
  await settle(page, 5000);
  await shot(page, '20-cab-dusk');
  await tap(page, 'Digit3');
  await settle(page, 2000);
  await shot(page, '21-chase-dusk');
  await page.close();
}

if (want('night')) {
  const page = await open('time=23.4&weather=clear&mode=ride&play=1');
  await ev(page, 'window.app.teleport(2300, 9)');
  await settle(page, 5000);
  await shot(page, '22-cab-night');
  await tap(page, 'Digit6');
  await settle(page, 2500);
  await shot(page, '23-orbit-night');
  await page.close();
}

if (want('rain')) {
  const page = await open('time=23&weather=rain&mode=ride&play=1');
  await ev(page, 'window.app.teleport(1700, 8)');
  await settle(page, 6000);
  await shot(page, '24-cab-rain-night');
  await tap(page, 'Digit2');
  await settle(page, 2500);
  await shot(page, '25-saloon-rain-night');
  await tap(page, 'Digit3');
  await settle(page, 2000);
  await shot(page, '26-chase-rain-night');
  await page.close();
}

if (want('weather')) {
  const page = await open('time=12.5&weather=clear&mode=ride&play=1');
  await ev(page, 'window.app.teleport(1000, 9)');
  await settle(page, 3000);
  for (let i = 0; i < 4; i++) await tap(page, 'KeyY'); // clear → … → rain (20 s transition)
  for (let i = 0; i < 8; i++) await tap(page, 'Period'); // +2 h
  await page.waitForTimeout(22000);
  await shot(page, '27-weather-and-time-hotkeys');
  note(`  env ${JSON.stringify(await ev(page, '({w: window.app.env.state.weather, rain: +window.app.env.state.rain.toFixed(2), t: +window.app.env.state.timeOfDay.toFixed(2)})'))}`);
  await page.close();
}

if (want('summary')) {
  // drive the last leg ourselves: Opéra → Place Saint-Lambert, serve the terminus, get the summary
  const page = await open('time=16&weather=overcast&mode=drive&play=1');
  await ev(page, 'window.app.teleport(2850, 0)');
  await settle(page, 2000);
  await tap(page, 'KeyX');
  await driveToStop(page, 'Place Saint-Lambert');
  await tap(page, 'KeyD');
  await shot(page, '30-saint-lambert-arrival');
  for (let i = 0; i < 60; i++) {
    const ex = await ev<{ ex: number; phase: string; doors: string }>(page, '({ex: window.app.sim.line.view.exchangeRemaining, phase: window.app.sim.line.view.phase, doors: window.app.sim.player.state.doorsRight.phase})');
    if (ex.doors === 'open' && ex.ex <= 0) break;
    await page.waitForTimeout(1000);
  }
  await hold(page, 'KeyG', 1500);
  for (let i = 0; i < 20; i++) {
    if ((await ev<string>(page, 'window.app.state')) === 'summary') break;
    await page.waitForTimeout(500);
  }
  await settle(page, 800);
  await shot(page, '31-summary');
  note(`  state ${await ev<string>(page, 'window.app.state')}`);
  await page.close();
}

if (want('perf')) {
  const results: unknown[] = [];
  const sizes: [string, number, number, number][] = opt.perfsizes
    ? (JSON.parse(opt.perfsizes) as [string, number, number, number][])
    : [
        ['high', 1600, 900, 1],
        ['high', 1440, 900, 2],
        ['quest', 1600, 900, 1],
      ];
  for (const [q, w, h, d] of sizes) {
    const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: d });
    await noHmr(page);
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(`[perf ${q}] ${m.text()}`);
    });
    const t0 = Date.now();
    await page.goto(`${BASE}?q=${q}&time=14&weather=clear&mode=ride&play=1&dynres=0&cam=cab${opt.perfq ? `&${opt.perfq}` : ""}`, { waitUntil: 'load' });
    await page.waitForFunction(() => (window as unknown as { app?: { state: string } }).app?.state === 'running', null, { timeout: 120_000, polling: 250 });
    const loadMs = Date.now() - t0;
    for (const [where, s] of [
      ['Guillemins', 203],
      ['Boulevard d’Avroy', 1400],
    ] as const) {
      await ev(page, `window.app.teleport(${s}, 0)`);
      await ev(page, 'window.app.sim.timeScale = 0');
      await page.waitForTimeout(4000);
      const live = await ev<Record<string, number>>(page, 'window.app.measure(5)');
      const r = await ev<Record<string, unknown>>(page, 'window.app.bench(20)');
      results.push({ q, size: `${w}x${h}@${d}`, where, loadMs, live, ...r });
      note(`  perf ${q} ${w}x${h}@${d} ${where}: live ${JSON.stringify(live)} · gpu-synced ${r.frameMs} ms · main ${JSON.stringify(r.mainPass)} +shadow ${JSON.stringify(r.withShadowPass)}`);
      await page.screenshot({ path: `${out}/perf-${q}-${w}x${h}@${d}-${s}.png` });
    }
    await page.close();
  }
  writeFileSync(`${out}/perf.json`, JSON.stringify(results, null, 2));
  note(`  wrote ${out}/perf.json`);
}

await browser.close();
writeFileSync(`${out}/e2e-log.txt`, log.join('\n') + '\n\nERRORS:\n' + errors.join('\n'));
if (errors.length) {
  console.error(`console errors (${errors.length}):\n${errors.slice(0, 30).join('\n')}`);
  process.exit(1);
}
console.log('e2e ok');

/**
 * Render the teaser's title cards / lower thirds to transparent PNGs (one headless browser, closed at the end).
 *   node marketing/teaser/render-cards.ts [id ...]   → marketing/teaser/work/cards/<id>.png
 * Needs the shared dev server on :5173 (cards.html is served from the project root).
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const IDS = ['place-guillemins', 'claim-physics', 'place-tour', 'claim-battery', 'claim-opendata', 'claim-living', 'word-night', 'word-rain', 'word-snow', 'word-autumn', 'place-saint-lambert', 'land-guillemins', 'land-tour', 'land-opera', 'end', 'poster'];
const want = process.argv.slice(2);
const out = join(import.meta.dirname, 'work', 'cards');
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  await page.routeWebSocket(/.*/, () => {});
  for (const id of want.length ? want : IDS) {
    await page.goto(`http://localhost:5173/marketing/teaser/cards.html?id=${id}`, { waitUntil: 'load' });
    await page.waitForFunction(() => (window as unknown as { cardReady?: boolean }).cardReady === true);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(out, `${id}.png`), omitBackground: true });
    console.log(`card ${id}`);
  }
} finally {
  await browser.close();
}

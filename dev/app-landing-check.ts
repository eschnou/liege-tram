/** Landing page screenshots: node dev/app-landing-check.ts → shots/app/landing-<w>x<h>.png (+ full page at 1600). */
import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: true });
const errors: string[] = [];
for (const [w, h, full, mobile] of [[1600, 900, true, false], [1280, 720, false, false], [390, 844, true, true]] as const) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile });
  const page = await ctx.newPage();
  await page.routeWebSocket(/.*/, () => {});
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('http://localhost:5173/', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  const three = await page.evaluate(() => performance.getEntriesByType('resource').filter((r) => /three|world\.json|ground\.bin/.test(r.name)).map((r) => r.name));
  console.log(`${w}x${h}: three/world requests before start: ${three.length}`);
  await page.screenshot({ path: `shots/app/landing-${w}x${h}.png` });
  if (full) await page.screenshot({ path: `shots/app/landing-${w}x${h}-full.png`, fullPage: true });
  await ctx.close();
}
await browser.close();
console.log(errors.length ? `errors:\n${errors.join('\n')}` : 'no console errors');

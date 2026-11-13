// Landing page scroll / navigation check: node dev/app-landing-scroll.mjs [baseUrl]
import { chromium } from 'playwright';
const base = process.argv[2] ?? 'http://localhost:5173/';
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto(base, { waitUntil: 'load' });
await page.waitForTimeout(800);
const probe = () => page.evaluate(() => {
  const cs = (e) => { const s = getComputedStyle(e); return `${s.overflowX}/${s.overflowY} h=${Math.round(e.getBoundingClientRect().height)}`; };
  return { y: Math.round(scrollY), docH: document.documentElement.scrollHeight, html: cs(document.documentElement), body: cs(document.body),
    top: (() => { const e = document.elementFromPoint(640, 400); return e ? `${e.tagName}.${e.className}` : null; })() };
});
console.log('initial', await probe());
await page.mouse.move(640, 400); await page.mouse.wheel(0, 900); await page.waitForTimeout(600);
console.log('after wheel', await probe());
await page.evaluate(() => scrollTo(0, 0));
for (const sel of ['a[href="#features"]', 'a[href="#controls"]', 'a[href="#config"]', 'a[href="#top"]']) {
  await page.locator(sel).first().click({ timeout: 3000 }).catch((e) => console.log('click failed', sel, String(e).slice(0, 80)));
  await page.waitForTimeout(700);
  console.log(sel, await probe());
}
await page.evaluate(() => scrollTo(0, 0));
await page.locator('.lp-start').first().hover(); await page.waitForTimeout(2500);
console.log('after hover on start', await probe());
await page.mouse.move(640, 400); await page.mouse.wheel(0, 900); await page.waitForTimeout(600);
console.log('wheel after hover', await probe());
await browser.close();

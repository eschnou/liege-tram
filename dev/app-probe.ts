// Ad-hoc probe of the running app: node dev/app-probe.ts '<query>' 'js;;key:KeyN;;wait:500;;shot:path.png;;js' [final.png] [initialWaitMs]
import { chromium } from 'playwright';
const [query, js, shot, wait='3000'] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true, args: ['--use-angle=metal','--enable-gpu','--ignore-gpu-blocklist','--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
await page.routeWebSocket(/.*/, () => {});
page.on('console', (m) => { if (m.type()==='error') console.log('ERR', m.text()); });
page.on('pageerror', (e) => console.log('PAGEERR', String(e)));
await page.goto('http://localhost:5173/index.html?' + query, { waitUntil: 'load' });
await page.waitForFunction(() => (window as any).app?.state !== undefined, null, { timeout: 120000, polling: 250 });
await page.waitForTimeout(Number(wait));
for (const step of js.split(';;')) {
  if (step.startsWith('key:')) { await page.keyboard.press(step.slice(4)); await page.waitForTimeout(300); continue; }
  if (step.startsWith('wait:')) { await page.waitForTimeout(Number(step.slice(5))); continue; }
  if (step.startsWith('shot:')) { await page.screenshot({ path: step.slice(5) }); continue; }
  console.log(JSON.stringify(await page.evaluate(step)));
}
if (shot) await page.screenshot({ path: shot });
await browser.close();

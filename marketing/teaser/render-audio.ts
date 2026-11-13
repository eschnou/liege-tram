/**
 * Render the simulator's own sound for captured shots (one headless browser, closed at the end).
 *   node marketing/teaser/render-audio.ts <shot-id> [...]   → marketing/teaser/work/frames/<id>/sim-audio.wav (48 kHz, stereo, float)
 * Needs the shot captured with `audio: true` (audio.json + events.json) and the shared dev server on :5173.
 */
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ids = process.argv.slice(2);
const browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage();
  await page.routeWebSocket(/.*/, () => {});
  page.on('pageerror', (e) => console.error(String(e)));
  await page.goto('http://localhost:5173/marketing/teaser/audio.html', { waitUntil: 'load' });
  await page.waitForFunction(() => 'renderShot' in window);
  for (const id of ids) {
    const t0 = Date.now();
    const r = (await page.evaluate(`window.renderShot(${JSON.stringify(id)})`)) as { sr: number; data: string; n: number };
    const pcm = Buffer.from(r.data, 'base64');
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
    h.writeUInt32LE(16, 16); h.writeUInt16LE(3, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(r.sr, 24);
    h.writeUInt32LE(r.sr * 8, 28); h.writeUInt16LE(8, 32); h.writeUInt16LE(32, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
    const out = join(import.meta.dirname, 'work', 'frames', id, 'sim-audio.wav');
    writeFileSync(out, Buffer.concat([h, pcm]));
    console.log(`${id}: ${(r.n / r.sr).toFixed(2)} s rendered in ${((Date.now() - t0) / 1000).toFixed(1)} s → ${out}`);
  }
} finally {
  await browser.close();
}

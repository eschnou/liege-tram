/** Debug: one wall seen from chosen panos with the current poses, side by side.  node tools/facade-survey/peek.ts <building> <edge> <out.jpg> <panoIdPrefix>... */
import sharp from 'sharp';
import { loadSurveyWorld } from './world.ts';
import { listPanos, loadPano } from './panos.ts';
import { loadPoses } from './pose.ts';
import { targets, renderCrop, refineYaw } from './rectify.ts';
const [bid, ei, out, ...ids] = process.argv.slice(2);
const w = loadSurveyWorld();
const panos = await listPanos(w);
const poses = loadPoses();
const t = targets(w, 0, 1e9, 1e9, bid).find((x) => x.ei === Number(ei))!;
const bufs: { data: Buffer; w: number; h: number }[] = [];
for (const id of ids) {
  const pano = panos.find((p) => p.id.startsWith(id))!;
  const img = await loadPano(pano);
  const base = poses.get(pano.id)!;
  const fix = { ...base, dYaw: base.dYaw + refineYaw(img, pano, base, t) };
  const c = renderCrop(img, pano, fix, t);
  bufs.push(c);
}
const H = Math.max(...bufs.map((b) => b.h)), W = bufs.reduce((a, b) => a + b.w + 8, 0);
const comp = [];
let x = 0;
for (const b of bufs) {
  comp.push({ input: await sharp(b.data, { raw: { width: b.w, height: b.h, channels: 3 } }).png().toBuffer(), left: x, top: 0 });
  x += b.w + 8;
}
await sharp({ create: { width: W, height: H, channels: 3, background: '#000' } }).composite(comp).jpeg({ quality: 85 }).toFile(out);
console.log('wrote', out);

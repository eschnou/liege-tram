/** Minimal TGA decoder (true-colour, raw or RLE, 24/32 bit) → RGBA8, top-left origin. */
import { readFileSync } from 'node:fs';

export interface Image { width: number; height: number; data: Uint8Array }

export function readTga(file: string): Image {
  const b = readFileSync(file);
  const idLen = b[0];
  const type = b[2];
  const w = b.readUInt16LE(12), h = b.readUInt16LE(14);
  const bpp = b[16] >> 3;
  const desc = b[17];
  if ((type !== 2 && type !== 10) || (bpp !== 3 && bpp !== 4)) throw new Error(`${file}: unsupported TGA type ${type} / ${bpp * 8} bit`);
  const topOrigin = (desc & 0x20) !== 0;
  const out = new Uint8Array(w * h * 4);
  let p = 18 + idLen + (b[1] ? b.readUInt16LE(5) * Math.ceil(b[7] / 8) : 0);
  const n = w * h;
  let i = 0;
  const put = (k: number, o: number) => {
    const y = Math.floor(k / w), x = k % w;
    const row = topOrigin ? y : h - 1 - y;
    const q = (row * w + x) * 4;
    out[q] = b[o + 2];
    out[q + 1] = b[o + 1];
    out[q + 2] = b[o];
    out[q + 3] = bpp === 4 ? b[o + 3] : 255;
  };
  if (type === 2) {
    for (; i < n; i++, p += bpp) put(i, p);
  } else {
    while (i < n) {
      const c = b[p++];
      const cnt = (c & 0x7f) + 1;
      if (c & 0x80) {
        for (let k = 0; k < cnt; k++) put(i++, p);
        p += bpp;
      } else {
        for (let k = 0; k < cnt; k++, p += bpp) put(i++, p);
      }
    }
  }
  return { width: w, height: h, data: out };
}

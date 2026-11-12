/**
 * Text atlas for shop fascia signs: the real OSM `shopName`s of the buildings near the track, rendered once with
 * canvas 2D into a single-channel mipmapped texture (the façade material mixes background / letter colours itself).
 */
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RedFormat, UnsignedByteType } from 'three';
import { hashStr } from './style.ts';

export interface SignSlot {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  /** width / height of the text box */
  aspect: number;
}

export interface SignAtlas {
  texture: DataTexture;
  get(name: string): SignSlot | null;
  dispose(): void;
}

const SW = 512;
const SH = 64;
const FONTS = [
  (px: number) => `700 ${px}px "Helvetica Neue", Helvetica, Arial, sans-serif`,
  (px: number) => `italic 700 ${px}px Georgia, "Times New Roman", serif`,
  (px: number) => `600 ${px}px "Avenir Next Condensed", "Arial Narrow", Arial, sans-serif`,
  (px: number) => `700 ${px}px Futura, "Trebuchet MS", sans-serif`,
  (px: number) => `400 ${px}px Didot, "Bodoni 72", Georgia, serif`,
];

/** Shorten long official names to what a fascia would carry. */
export function signText(name: string): string {
  let s = name.split(/\s[:|–-]\s|:\s/)[0].trim();
  if (s.length > 26) s = s.slice(0, 26).replace(/\s+\S*$/, '');
  return s;
}

export function createSignAtlas(names: string[], cols = 4): SignAtlas {
  const uniq = [...new Set(names.map(signText).filter((s) => s.length > 0))];
  const extra = ['À LOUER', 'Jupiler', 'PHARMACIE', '+'];
  const all = [...uniq, ...extra];
  const rows = Math.max(1, Math.ceil(all.length / cols));
  const W = SW * cols, H = SH * rows;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#fff';
  g.textBaseline = 'middle';
  g.textAlign = 'center';
  const slots = new Map<string, SignSlot>();
  all.forEach((text, i) => {
    const cx = (i % cols) * SW, cy = Math.floor(i / cols) * SH;
    let tw: number;
    if (text === '+') {
      // pharmacy cross
      const s = SH * 0.84, t = s / 3;
      const x = cx + SW / 2 - s / 2, y = cy + (SH - s) / 2;
      g.fillRect(x + t, y, t, s);
      g.fillRect(x, y + t, s, t);
      tw = s;
    } else {
      const font = text === 'Jupiler' ? FONTS[1] : FONTS[hashStr(text) % FONTS.length];
      let px = 46;
      g.font = font(px);
      let w = g.measureText(text).width;
      if (w > SW - 24) {
        px = Math.max(16, Math.floor((px * (SW - 24)) / w));
        g.font = font(px);
        w = g.measureText(text).width;
      }
      g.fillText(text, cx + SW / 2, cy + SH / 2 + 2, SW - 16);
      tw = Math.min(SW - 16, w + 18);
    }
    const u0 = (cx + SW / 2 - tw / 2) / W, u1 = (cx + SW / 2 + tw / 2) / W;
    slots.set(text, { u0, u1, v0: cy / H, v1: (cy + SH) / H, aspect: tw / SH });
  });
  const img = g.getImageData(0, 0, W, H).data;
  const data = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) data[i] = img[i * 4];
  const tex = new DataTexture(data, W, H, RedFormat, UnsignedByteType);
  tex.generateMipmaps = true;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return {
    texture: tex,
    get: (name) => slots.get(name === '+' || name === 'À LOUER' || name === 'Jupiler' || name === 'PHARMACIE' ? name : signText(name)) ?? null,
    dispose: () => tex.dispose(),
  };
}

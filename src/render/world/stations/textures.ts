/**
 * Procedural canvas textures of the stations part: paving (setts, pavers, granite slabs), tactile paving, glass with
 * manifestation dots, and the per-station information atlas (totem poster, stop-name panel, T1 diagram, neighbourhood
 * map, perforated bin, ticket machine front).
 */
import { CanvasTexture, NoColorSpace, RepeatWrapping, SRGBColorSpace, LinearMipmapLinearFilter, LinearFilter, type Texture } from 'three';
import type { WorldData } from '../../../world/schema.ts';
import { px, type Rect } from './mesher.ts';

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function canvas(w: number, h: number): { c: HTMLCanvasElement; g: CanvasRenderingContext2D } {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return { c, g: c.getContext('2d', { willReadFrequently: false })! };
}

function tex(c: HTMLCanvasElement, srgb: boolean, aniso: number, repeat = true): CanvasTexture {
  const t = new CanvasTexture(c);
  t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
  if (repeat) t.wrapS = t.wrapT = RepeatWrapping;
  t.anisotropy = aniso;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  return t;
}

export type PavingKind = 'setts' | 'pavers' | 'slabs';

/** Physical size in metres of one texture tile. */
export const PAVING_TILE: Record<PavingKind, number> = { setts: 0.96, pavers: 0.8, slabs: 1.8 };

function rgb(r: number, g: number, b: number): string {
  return `rgb(${Math.round(Math.max(0, Math.min(255, r)))},${Math.round(Math.max(0, Math.min(255, g)))},${Math.round(Math.max(0, Math.min(255, b)))})`;
}

function speckle(g: CanvasRenderingContext2D, w: number, h: number, rnd: () => number, n: number, amt: number): void {
  for (let i = 0; i < n; i++) {
    const v = rnd() < 0.5 ? 0 : 255;
    g.fillStyle = `rgba(${v},${v},${v},${rnd() * amt})`;
    const s = rnd() < 0.8 ? 1 : 2;
    g.fillRect(rnd() * w, rnd() * h, s, s);
  }
}

/** Albedo + bump for a paving kind. `size` is the canvas edge in pixels. */
export function makePaving(kind: PavingKind, size: number, aniso: number): { map: Texture; bump: Texture } {
  const rnd = rng(kind === 'setts' ? 11 : kind === 'pavers' ? 23 : 37);
  const a = canvas(size, size);
  const b = canvas(size, size);
  a.g.fillStyle = kind === 'setts' ? '#85847f' : '#9a9b9c';
  a.g.fillRect(0, 0, size, size);
  b.g.fillStyle = '#000';
  b.g.fillRect(0, 0, size, size);
  const block = (x: number, y: number, w: number, h: number, base: [number, number, number], joint: number) => {
    const v = (rnd() - 0.5) * 2;
    const tint = (rnd() - 0.5) * 6;
    const amp = kind === 'setts' ? 7 : 5;
    a.g.fillStyle = rgb(base[0] + v * amp + tint, base[1] + v * amp, base[2] + v * amp - tint * 0.6);
    a.g.fillRect(x + joint, y + joint, w - 2 * joint, h - 2 * joint);
    // soft shading across the block (rounded setts catch light at the top)
    const gr = a.g.createLinearGradient(x, y, x, y + h);
    gr.addColorStop(0, 'rgba(255,255,255,0.08)');
    gr.addColorStop(1, 'rgba(0,0,0,0.10)');
    a.g.fillStyle = gr;
    a.g.fillRect(x + joint, y + joint, w - 2 * joint, h - 2 * joint);
    const hv = 150 + rnd() * 60;
    b.g.fillStyle = rgb(hv, hv, hv);
    b.g.fillRect(x + joint, y + joint, w - 2 * joint, h - 2 * joint);
    // bevel
    b.g.fillStyle = 'rgba(0,0,0,0.5)';
    b.g.fillRect(x + joint, y + joint, w - 2 * joint, 1);
  };
  if (kind === 'setts') {
    const rows = 8;
    const rh = size / rows;
    for (let r = 0; r < rows; r++) {
      let x = -rnd() * rh;
      const widths: number[] = [];
      let sum = 0;
      while (sum < size - rh * 1.3) {
        const w = rh * (1.15 + rnd() * 0.75);
        widths.push(w);
        sum += w;
      }
      widths.push(size - sum);
      x = 0;
      for (const w of widths) {
        block(x, r * rh, w, rh, [152, 152, 153], Math.max(1.5, size / 170));
        x += w;
      }
    }
  } else if (kind === 'pavers') {
    const rows = 8;
    const rh = size / rows;
    const cw = size / 4;
    for (let r = 0; r < rows; r++) {
      const off = r % 2 ? cw / 2 : 0;
      for (let c = -1; c < 4; c++) {
        const x = c * cw + off;
        block(x, r * rh, cw, rh, [196, 194, 188], Math.max(1, size / 256));
        if (x + cw > size) block(x - size, r * rh, cw, rh, [196, 194, 188], Math.max(1, size / 256)); // wrap (same colour draw is fine)
      }
    }
  } else {
    // granite slabs 0.9 x 0.6 m, running bond
    const cols = 2;
    const rows = 3;
    const cw = size / cols;
    const rh = size / rows;
    for (let r = 0; r < rows; r++) {
      const off = r % 2 ? cw / 2 : 0;
      for (let c = -1; c < cols; c++) {
        const x = c * cw + off;
        block(x, r * rh, cw, rh, [199, 201, 204], Math.max(1.5, size / 400));
        if (x + cw > size) block(x - size, r * rh, cw, rh, [199, 201, 204], Math.max(1.5, size / 400));
      }
    }
    speckle(a.g, size, size, rnd, size * 3, 0.45);
  }
  speckle(a.g, size, size, rnd, size * (kind === 'slabs' ? 1 : 2), 0.18);
  // dirt in the joints
  return { map: tex(a.c, true, aniso), bump: tex(b.c, false, aniso) };
}

/** Dark tactile paving: truncated domes on a 0.6 m tile (10 x 10). */
export function makeTactile(size: number, aniso: number): { map: Texture; bump: Texture } {
  const a = canvas(size, size);
  const b = canvas(size, size);
  a.g.fillStyle = '#2d2e31';
  a.g.fillRect(0, 0, size, size);
  b.g.fillStyle = '#202020';
  b.g.fillRect(0, 0, size, size);
  const n = 10;
  const cell = size / n;
  const rnd = rng(5);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const cx = (i + 0.5) * cell, cy = (j + 0.5) * cell, r = cell * 0.36;
      const gr = a.g.createRadialGradient(cx - r * 0.3, cy - r * 0.3, r * 0.1, cx, cy, r);
      gr.addColorStop(0, '#5d5f64');
      gr.addColorStop(1, '#38393d');
      a.g.fillStyle = gr;
      a.g.beginPath();
      a.g.arc(cx, cy, r, 0, 7);
      a.g.fill();
      const gb = b.g.createRadialGradient(cx, cy, 0, cx, cy, r);
      gb.addColorStop(0, '#ffffff');
      gb.addColorStop(0.8, '#d0d0d0');
      gb.addColorStop(1, '#303030');
      b.g.fillStyle = gb;
      b.g.beginPath();
      b.g.arc(cx, cy, r, 0, 7);
      b.g.fill();
    }
  }
  speckle(a.g, size, size, rnd, size * 2, 0.12);
  return { map: tex(a.c, true, aniso), bump: tex(b.c, false, aniso) };
}

/** Glass: nearly clear, with the manifestation dots band. 1.0 m wide x 2.4 m tall per tile (u = a metres, v = c / 2.4). */
export const GLASS_H = 2.4;
export function makeGlass(aniso: number): Texture {
  const W = 256, H = 512;
  const { c, g } = canvas(W, H);
  g.clearRect(0, 0, W, H);
  g.fillStyle = 'rgba(170,196,204,0.16)';
  g.fillRect(0, 0, W, H);
  // darker foot band (printed ceramic frit at the bottom 12 cm) and top
  g.fillStyle = 'rgba(90,100,106,0.32)';
  g.fillRect(0, H - (0.12 / GLASS_H) * H, W, (0.12 / GLASS_H) * H);
  // dots band 1.00-1.62 m, 5 cm pitch, dot size decreasing towards the edges of the band
  const y0 = H - (1.62 / GLASS_H) * H, y1 = H - (1.0 / GLASS_H) * H;
  const pitch = (0.05 / 1.0) * W;
  for (let y = y0, j = 0; y < y1; y += pitch * 0.9, j++) {
    const t = (y - y0) / (y1 - y0);
    const rr = pitch * 0.34 * (0.35 + 0.65 * Math.sin(Math.PI * t));
    for (let x = (j % 2) * pitch * 0.5; x < W; x += pitch) {
      g.fillStyle = 'rgba(245,248,250,0.88)';
      g.beginPath();
      g.arc(x, y, rr, 0, 7);
      g.fill();
    }
  }
  return tex(c, true, aniso);
}

// ───────────────────────────── information atlas ─────────────────────────────

export const ATLAS_W = 2048;
export const ATLAS_H = 1024;
const R = {
  totem: [0, 0, 300, 1000],
  name: [310, 0, 440, 940],
  diag: [760, 0, 400, 1000],
  map: [1170, 0, 400, 1000],
  bin: [1580, 0, 256, 256],
  ticket: [1580, 270, 256, 664],
  misc: [1850, 0, 190, 300],
} as const;
export interface AtlasRects {
  totem: Rect;
  name: Rect;
  diag: Rect;
  map: Rect;
  bin: Rect;
  ticket: Rect;
  /** Plain dark-grey patch (used for solid-colour atlas faces). */
  plain: Rect;
}
export function atlasRects(): AtlasRects {
  const r = (a: readonly number[]) => px(ATLAS_W, ATLAS_H, a[0], a[1], a[2], a[3]);
  return { totem: r(R.totem), name: r(R.name), diag: r(R.diag), map: r(R.map), bin: r(R.bin), ticket: r(R.ticket), plain: r([1860, 600, 16, 16]) };
}

const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';
const YELLOW = '#f2c200';
const TEC_RED = '#d71920';
export const T1_RED = '#d50911';

function fitText(g: CanvasRenderingContext2D, text: string, maxW: number, size: number, weight = 'bold'): number {
  let s = size;
  g.font = `${weight} ${s}px ${FONT}`;
  while (g.measureText(text).width > maxW && s > 8) {
    s -= 2;
    g.font = `${weight} ${s}px ${FONT}`;
  }
  return s;
}

function tecLogo(g: CanvasRenderingContext2D, cx: number, cy: number, size: number): void {
  g.save();
  g.translate(cx, cy);
  g.transform(1, 0, -0.18, 1, 0, 0);
  g.font = `900 ${size}px ${FONT}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = TEC_RED;
  g.fillText('TEC', 0, 0);
  g.fillStyle = YELLOW;
  g.fillRect(-size * 0.8, -size * 0.045, size * 1.6, size * 0.09);
  g.restore();
}

function paintTotem(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  g.save();
  g.translate(x, y);
  g.fillStyle = '#e9b800';
  g.fillRect(0, 0, w, h);
  g.fillStyle = YELLOW;
  g.fillRect(0, 0, w, 86);
  g.fillStyle = '#111';
  g.font = `900 62px ${FONT}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('TRAM', w / 2, 44);
  g.fillStyle = YELLOW;
  g.fillRect(0, 86, w, h - 86);
  g.fillStyle = '#111';
  g.fillRect(14, 88, w - 28, 3);
  g.font = `bold 21px ${FONT}`;
  g.textAlign = 'left';
  g.fillText('PLAN CITY PASS', 18, 118);
  g.font = `13px ${FONT}`;
  const para = ['Ce plan vous guide pour vous', 'déplacer facilement dans l’agglo-', 'mération liégeoise en bus, train', 'et tram.'];
  para.forEach((t, i) => g.fillText(t, 18, 142 + i * 16));
  // map card
  g.fillStyle = '#f7f4ec';
  g.fillRect(18, 214, w - 36, 250);
  const rr = rng(3);
  g.strokeStyle = '#b9b4a6';
  g.lineWidth = 1.5;
  for (let i = 0; i < 26; i++) {
    g.beginPath();
    g.moveTo(18 + rr() * (w - 36), 214 + rr() * 250);
    g.lineTo(18 + rr() * (w - 36), 214 + rr() * 250);
    g.stroke();
  }
  g.fillStyle = '#b9d3ea';
  g.beginPath();
  g.ellipse(w * 0.4, 380, 120, 22, -0.5, 0, 7);
  g.fill();
  g.strokeStyle = T1_RED;
  g.lineWidth = 5;
  g.beginPath();
  g.moveTo(40, 440);
  g.bezierCurveTo(90, 380, 90, 320, 150, 300);
  g.bezierCurveTo(200, 285, 220, 250, 255, 232);
  g.stroke();
  g.fillStyle = '#222';
  g.font = `bold 14px ${FONT}`;
  g.fillText('T1', 150, 330);
  g.font = `bold 23px ${FONT}`;
  g.fillStyle = '#111';
  g.fillText('UN DOUTE,', 18, 510);
  g.fillText('UNE QUESTION ?', 18, 538);
  g.fillStyle = '#f7f4ec';
  g.fillRect(18, 556, w - 36, 250);
  g.fillStyle = '#222';
  g.font = `12px ${FONT}`;
  const lines = [['Site web', 'letec.be'], ['Application', 'TEC'], ['Horaires', 'et perturbations'], ['Points TEC', 'Liège-Guillemins']];
  lines.forEach((l, i) => {
    const yy = 590 + i * 54;
    g.fillStyle = '#d0c9b8';
    g.beginPath();
    g.arc(46, yy, 15, 0, 7);
    g.fill();
    g.fillStyle = '#222';
    g.font = `bold 13px ${FONT}`;
    g.fillText(l[0], 74, yy - 5);
    g.font = `12px ${FONT}`;
    g.fillText(l[1], 74, yy + 12);
  });
  tecLogo(g, w / 2, 930, 52);
  g.restore();
}

function paintName(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, name: string): void {
  g.save();
  g.translate(x, y);
  g.fillStyle = '#868b91';
  g.fillRect(0, 0, w, h);
  // subtle vertical brushing
  const r = rng(9);
  for (let i = 0; i < 400; i++) {
    g.fillStyle = `rgba(${r() < 0.5 ? 255 : 0},${r() < 0.5 ? 255 : 0},255,${r() * 0.04})`;
    g.fillRect(r() * w, 0, 1, h);
  }
  const words = name.split(/\s+/);
  // break into up to three balanced lines of at most ~11 characters
  const lines: string[] = [];
  let cur = '';
  for (const wd of words) {
    if (cur && (cur + ' ' + wd).length > 11) {
      lines.push(cur);
      cur = wd;
    } else cur = cur ? cur + ' ' + wd : wd;
  }
  if (cur) lines.push(cur);
  g.fillStyle = '#f4f4f2';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  let size = 80;
  for (const l of lines) size = Math.min(size, fitText(g, l, w - 56, 80, '600'));
  const lh = size * 1.12;
  const y0 = 150 - ((lines.length - 1) * lh) / 2;
  g.font = `600 ${size}px ${FONT}`;
  lines.forEach((l, i) => g.fillText(l, w / 2, y0 + i * lh));
  // thin vertical rule with ticks, as on the real panels
  g.fillStyle = 'rgba(245,245,245,0.85)';
  g.fillRect(w / 2 - 1.5, 340, 3, 520);
  for (let i = 0; i < 4; i++) g.fillRect(w / 2 - 10, 380 + i * 150, 20, 3);
  // T1 badge
  g.fillStyle = T1_RED;
  g.beginPath();
  g.arc(w / 2, 900, 22, 0, 7);
  g.fill();
  g.fillStyle = '#fff';
  g.font = `bold 24px ${FONT}`;
  g.fillText('T1', w / 2, 901);
  g.restore();
}

function paintBin(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  g.save();
  g.beginPath();
  g.rect(x, y, w, h);
  g.clip();
  g.fillStyle = '#7b7f85';
  g.fillRect(x, y, w, h);
  const r = rng(17);
  g.fillStyle = '#17181a';
  for (let i = 0; i < 70; i++) {
    const cx = x + r() * w, cy = y + h * 0.08 + r() * h * 0.84, rx = 6 + r() * 15, ry = 3 + r() * 7, rot = r() * Math.PI;
    for (const dx of [-w, 0, w]) {
      g.beginPath();
      g.ellipse(cx + dx, cy, rx, ry, rot, 0, 7);
      g.fill();
    }
  }
  g.fillStyle = '#6a6e73';
  g.fillRect(x, y, w, h * 0.07);
  g.fillRect(x, y + h * 0.93, w, h * 0.07);
  g.restore();
}

function paintTicket(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  g.save();
  g.translate(x, y);
  g.fillStyle = '#7d8187';
  g.fillRect(0, 0, w, h);
  g.fillStyle = YELLOW;
  g.fillRect(0, 0, w, 88);
  tecLogo(g, w / 2, 40, 44);
  g.fillStyle = '#111';
  g.font = `bold 15px ${FONT}`;
  g.textAlign = 'center';
  g.fillText('DISTRIBUTEUR DE TITRES', w / 2, 76);
  // screen
  g.fillStyle = '#0b0f14';
  g.fillRect(24, 112, w - 48, 190);
  g.fillStyle = '#2f89d6';
  g.fillRect(32, 120, w - 64, 26);
  g.fillStyle = '#e8eef4';
  g.font = `bold 14px ${FONT}`;
  g.fillText('Choisissez votre titre', w / 2, 138);
  const items = ['Ticket 1 voyage', 'Ticket 10 voyages', 'Pass journée', 'Autres titres'];
  items.forEach((t, i) => {
    g.fillStyle = i === 0 ? '#e8a900' : '#3a4a5c';
    g.fillRect(36, 156 + i * 34, w - 72, 28);
    g.fillStyle = '#fff';
    g.font = `13px ${FONT}`;
    g.fillText(t, w / 2, 175 + i * 34);
  });
  // keypad
  g.fillStyle = '#4a4d52';
  for (let j = 0; j < 4; j++) for (let i = 0; i < 3; i++) g.fillRect(40 + i * 56, 330 + j * 36, 46, 28);
  // card reader and slots
  g.fillStyle = '#1c1d20';
  g.fillRect(w - 78, 330, 54, 54);
  g.fillStyle = '#2f89d6';
  g.fillRect(w - 68, 340, 34, 34);
  g.fillStyle = '#111';
  g.fillRect(36, 500, w - 72, 12);
  g.fillRect(36, 540, 120, 36);
  g.fillStyle = '#f0f0f0';
  g.font = `bold 12px ${FONT}`;
  g.fillText('Pièces • Cartes • Sans contact', w / 2, 604);
  g.restore();
}

// ── T1 diagram ──
export interface LineInfo {
  trunk: { id: string; name: string }[];
  branches: { id: string; name: string }[][];
}

export function fallbackLine(): LineInfo {
  const n = (...names: string[]) => names.map((s) => ({ id: s.toLowerCase(), name: s }));
  return {
    trunk: n('Standard', 'Place Ferrer', 'Petit Bourgogne', 'Val Benoît', 'Général Leman', 'Gare des Guillemins', 'Petit Paradis', 'Blonden', 'Charlemagne', "Pont d'Avroy", 'Sauvenière', 'Opéra', 'Place Saint-Lambert', 'La Batte', 'Curtius', 'Marengo', 'Pont Atlas'),
    branches: [n('Parc Reine Astrid', 'Coronmeuse'), n('Droixhe', 'Liège Expo')],
  };
}

function paintDiagram(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, line: LineInfo, currentName: string): void {
  g.save();
  g.translate(x, y);
  g.fillStyle = '#fbfaf6';
  g.fillRect(0, 0, w, h);
  g.fillStyle = T1_RED;
  g.fillRect(0, 0, w, 96);
  g.fillStyle = '#fff';
  g.beginPath();
  g.roundRect(18, 18, 60, 60, 12);
  g.fill();
  g.fillStyle = T1_RED;
  g.font = `900 40px ${FONT}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('T1', 48, 50);
  g.fillStyle = '#fff';
  g.textAlign = 'left';
  g.font = `bold 20px ${FONT}`;
  g.fillText('Standard', 96, 36);
  g.font = `16px ${FONT}`;
  g.fillText('⇄  Coronmeuse / Liège Expo', 96, 64);
  const lx = 58;
  const y0 = 132;
  const step = 43.5;
  const stop = (px_: number, py: number, name: string, major: boolean) => {
    const cur = name === currentName;
    g.fillStyle = '#fff';
    g.strokeStyle = cur ? '#111' : T1_RED;
    g.lineWidth = cur ? 5 : 4;
    g.beginPath();
    g.arc(px_, py, cur ? 11 : major ? 8 : 6.5, 0, 7);
    g.fill();
    g.stroke();
    if (cur) {
      g.fillStyle = T1_RED;
      g.beginPath();
      g.arc(px_, py, 5, 0, 7);
      g.fill();
    }
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.fillStyle = cur ? '#000' : '#333';
    g.font = `${cur ? '800' : major ? '600' : '500'} ${cur ? 22 : 19}px ${FONT}`;
    g.fillText(name, px_ + 24, py);
    if (cur) {
      g.fillStyle = T1_RED;
      g.font = `italic 600 13px ${FONT}`;
      g.fillText('Vous êtes ici', px_ + 24, py + 17);
    }
  };
  const n = line.trunk.length;
  const yEnd = y0 + (n - 1) * step;
  g.strokeStyle = T1_RED;
  g.lineWidth = 9;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(lx, y0);
  g.lineTo(lx, yEnd + (line.branches[0]?.length ?? 0) * step);
  g.stroke();
  if (line.branches[1]) {
    g.beginPath();
    g.moveTo(lx, yEnd);
    g.bezierCurveTo(lx + 60, yEnd + 6, lx + 118, yEnd + 6, lx + 130, yEnd + 36);
    g.lineTo(lx + 130, yEnd + step * line.branches[1].length - 6);
    g.stroke();
  }
  line.trunk.forEach((s, i) => stop(lx, y0 + i * step, s.name, i === 0 || i === n - 1));
  line.branches[0]?.forEach((s, i) => stop(lx, yEnd + (i + 1) * step, s.name, i === line.branches[0].length - 1));
  line.branches[1]?.forEach((s, i) => stop(lx + 130, yEnd + (i + 1) * step - 6, s.name, i === line.branches[1].length - 1));
  g.restore();
}

// ── neighbourhood map from the world data ──
const ROAD_W: Record<string, number> = { primary: 11, secondary: 9, tertiary: 8, residential: 6, unclassified: 6, service: 3, living_street: 5, pedestrian: 5, footway: 1.6, path: 1.4, cycleway: 1.6, steps: 1.4, trunk: 12, motorway: 12 };

function paintMap(
  g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, world: WorldData, cx: number, cz: number, name: string, note: string,
): void {
  g.save();
  g.translate(x, y);
  g.beginPath();
  g.rect(0, 0, w, h);
  g.clip();
  g.fillStyle = '#fbfaf6';
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#111';
  g.fillRect(0, 0, w, 62);
  g.fillStyle = '#fff';
  g.font = `bold 24px ${FONT}`;
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.fillText('PLAN DU QUARTIER', 16, 32);
  const mapTop = 62;
  const mh = h - 62 - 250;
  const scale = 0.95; // px per metre
  const toX = (wx: number) => w / 2 + (wx - cx) * scale;
  const toY = (wz: number) => mapTop + mh / 2 + (wz - cz) * scale;
  g.save();
  g.beginPath();
  g.rect(0, mapTop, w, mh);
  g.clip();
  g.fillStyle = '#efebe0';
  g.fillRect(0, mapTop, w, mh);
  const halfW = w / 2 / scale + 30, halfH = mh / 2 / scale + 30;
  const inBox = (px_: number, pz: number) => Math.abs(px_ - cx) < halfW && Math.abs(pz - cz) < halfH;
  const poly = (pts: [number, number][]) => {
    g.beginPath();
    pts.forEach((p, i) => (i ? g.lineTo(toX(p[0]), toY(p[1])) : g.moveTo(toX(p[0]), toY(p[1]))));
    g.closePath();
  };
  for (const a of world.areas) {
    if (a.kind !== 'park' && a.kind !== 'water' && a.kind !== 'garden' && a.kind !== 'grass' && a.kind !== 'plaza' && a.kind !== 'forest') continue;
    if (!a.polygon.some((p) => inBox(p[0], p[1]))) continue;
    g.fillStyle = a.kind === 'water' ? '#b3d0ea' : a.kind === 'plaza' ? '#e4dfd0' : '#cfe2bb';
    poly(a.polygon);
    g.fill();
  }
  g.fillStyle = '#d8d2c4';
  for (const b of world.buildings) {
    const f = b.footprint;
    if (f.length < 3 || !inBox(f[0][0], f[0][1])) continue;
    poly(f);
    g.fill();
  }
  g.lineCap = 'round';
  g.lineJoin = 'round';
  const roads = world.roads.filter((r) => !r.tunnel && r.points.some((p) => inBox(p[0], p[2])));
  const drawRoads = (pass: 0 | 1) => {
    for (const r of roads) {
      const rw = (ROAD_W[r.kind] ?? 5) * scale;
      const foot = rw < 3;
      if (foot && pass === 0) continue;
      g.strokeStyle = pass === 0 ? '#bdb7a8' : foot ? '#cbbfa5' : '#ffffff';
      g.lineWidth = pass === 0 ? rw + 2 : foot ? rw : rw;
      if (foot) g.setLineDash([3, 3]);
      g.beginPath();
      r.points.forEach((p, i) => (i ? g.lineTo(toX(p[0]), toY(p[2])) : g.moveTo(toX(p[0]), toY(p[2]))));
      g.stroke();
      g.setLineDash([]);
    }
  };
  drawRoads(0);
  drawRoads(1);
  // street names on the longer major roads
  g.fillStyle = '#4b4b4b';
  g.font = `600 12px ${FONT}`;
  g.textAlign = 'center';
  const named = new Set<string>();
  for (const r of roads) {
    if (!r.name || named.has(r.name) || (ROAD_W[r.kind] ?? 5) < 6 || r.points.length < 3) continue;
    const i = r.points.findIndex((p, k) => k > 0 && k < r.points.length - 1 && Math.abs(toX(p[0]) - w / 2) < w / 2 - 40 && Math.abs(toY(p[2]) - (mapTop + mh / 2)) < mh / 2 - 20);
    if (i < 0) continue;
    const p = r.points[i], q = r.points[i + 1];
    let ang = Math.atan2(q[2] - p[2], q[0] - p[0]);
    if (ang > Math.PI / 2) ang -= Math.PI;
    if (ang < -Math.PI / 2) ang += Math.PI;
    named.add(r.name);
    g.save();
    g.translate(toX(p[0]), toY(p[2]));
    g.rotate(ang);
    g.lineWidth = 3;
    g.strokeStyle = 'rgba(255,255,255,0.85)';
    g.strokeText(r.name, 0, 4);
    g.fillText(r.name, 0, 4);
    g.restore();
    if (named.size > 6) break;
  }
  // tram tracks (one stroke per track) and stops
  g.strokeStyle = T1_RED;
  g.lineWidth = 5;
  for (const t of world.tracks) {
    g.beginPath();
    let on = false;
    for (let i = 0; i < t.points.length; i += 3) {
      const p = t.points[i];
      if (!inBox(p[0], p[2])) { on = false; continue; }
      if (!on) { g.moveTo(toX(p[0]), toY(p[2])); on = true; } else g.lineTo(toX(p[0]), toY(p[2]));
    }
    g.stroke();
    break; // the two tracks are 3 m apart: a single line reads better at this scale
  }
  for (const st of world.stations) {
    const pl = st.platforms[0];
    if (!pl) continue;
    let sx = 0, sz = 0;
    for (const p of pl.polygon) { sx += p[0]; sz += p[1]; }
    sx /= pl.polygon.length; sz /= pl.polygon.length;
    if (!inBox(sx, sz)) continue;
    const cur = st.name === name;
    g.fillStyle = '#fff';
    g.strokeStyle = cur ? '#000' : T1_RED;
    g.lineWidth = 4;
    g.beginPath();
    g.arc(toX(sx), toY(sz), cur ? 10 : 7, 0, 7);
    g.fill();
    g.stroke();
    if (!cur) {
      g.fillStyle = '#222';
      g.font = `bold 13px ${FONT}`;
      g.textAlign = 'left';
      g.lineWidth = 3;
      g.strokeStyle = 'rgba(255,255,255,0.9)';
      g.strokeText(st.name, toX(sx) + 12, toY(sz) - 12);
      g.fillText(st.name, toX(sx) + 12, toY(sz) - 12);
    }
  }
  // landmarks
  g.font = `600 11.5px ${FONT}`;
  g.textAlign = 'center';
  let nl = 0;
  const near = world.landmarks
    .filter((l) => inBox(l.pos[0], l.pos[2]))
    .sort((a, b) => Math.hypot(a.pos[0] - cx, a.pos[2] - cz) - Math.hypot(b.pos[0] - cx, b.pos[2] - cz));
  for (const l of near) {
    if (nl >= 5 || l.name.length > 30) continue;
    nl++;
    const lx = toX(l.pos[0]), ly = toY(l.pos[2]);
    g.fillStyle = '#6b4f9a';
    g.beginPath();
    g.arc(lx, ly, 4.5, 0, 7);
    g.fill();
    g.lineWidth = 3;
    g.strokeStyle = 'rgba(255,255,255,0.9)';
    g.strokeText(l.name, lx, ly + 15);
    g.fillStyle = '#4a3672';
    g.fillText(l.name, lx, ly + 15);
  }
  // walking circle (5 min = 400 m)
  g.strokeStyle = 'rgba(0,0,0,0.35)';
  g.setLineDash([6, 5]);
  g.lineWidth = 1.5;
  g.beginPath();
  g.arc(w / 2, mapTop + mh / 2, 400 * scale * 0.5, 0, 7);
  g.stroke();
  g.setLineDash([]);
  // "you are here"
  g.fillStyle = '#d50911';
  g.beginPath();
  g.arc(w / 2, mapTop + mh / 2 - 38, 13, 0, 7);
  g.fill();
  g.beginPath();
  g.moveTo(w / 2 - 8, mapTop + mh / 2 - 30);
  g.lineTo(w / 2 + 8, mapTop + mh / 2 - 30);
  g.lineTo(w / 2, mapTop + mh / 2 - 12);
  g.fill();
  g.fillStyle = '#fff';
  g.beginPath();
  g.arc(w / 2, mapTop + mh / 2 - 38, 5, 0, 7);
  g.fill();
  g.restore();
  // north arrow + scale
  g.fillStyle = '#222';
  g.font = `bold 16px ${FONT}`;
  g.textAlign = 'center';
  g.fillText('N', w - 28, mapTop + 22);
  g.beginPath();
  g.moveTo(w - 28, mapTop + 30);
  g.lineTo(w - 22, mapTop + 52);
  g.lineTo(w - 34, mapTop + 52);
  g.fill();
  // footer
  const fy = h - 250;
  g.fillStyle = '#fbfaf6';
  g.fillRect(0, fy, w, 250);
  g.textAlign = 'left';
  g.fillStyle = '#d50911';
  g.beginPath();
  g.arc(32, fy + 34, 13, 0, 7);
  g.fill();
  g.fillStyle = '#111';
  g.font = `800 25px ${FONT}`;
  g.fillText('Vous êtes ici', 56, fy + 28);
  g.font = `600 20px ${FONT}`;
  const sz = fitText(g, name, w - 32, 22, '600');
  g.font = `600 ${sz}px ${FONT}`;
  g.fillText(name, 16, fy + 66);
  g.font = `italic 14px ${FONT}`;
  g.fillStyle = '#555';
  g.fillText(note, 16, fy + 90);
  g.font = `15px ${FONT}`;
  g.fillStyle = '#444';
  const legend = ['Ligne T1 du tram', 'Autre arrêt T1', 'Cercle : 400 m (5 min à pied)', 'Point d’intérêt'];
  const lcol = [T1_RED, '#fff', '#555', '#6b4f9a'];
  legend.forEach((t, i) => {
    const yy = fy + 124 + i * 28;
    g.fillStyle = lcol[i];
    g.strokeStyle = i === 1 ? T1_RED : lcol[i];
    g.lineWidth = i === 1 ? 3 : 2;
    if (i === 0) g.fillRect(16, yy - 3, 28, 6);
    else if (i === 2) { g.setLineDash([4, 3]); g.beginPath(); g.moveTo(16, yy); g.lineTo(44, yy); g.stroke(); g.setLineDash([]); }
    else { g.beginPath(); g.arc(30, yy, i === 1 ? 7 : 5, 0, 7); g.fill(); if (i === 1) g.stroke(); }
    g.fillStyle = '#333';
    g.font = `15px ${FONT}`;
    g.fillText(t, 58, yy + 1);
  });
  g.restore();
}

export interface AtlasInput {
  name: string;
  world: WorldData;
  centre: [number, number];
  line: LineInfo;
  note: string;
}

/** Paints the station's information atlas into `c` (size ATLAS_W x ATLAS_H scaled by c.width / ATLAS_W). */
export function paintAtlas(c: HTMLCanvasElement, input: AtlasInput): void {
  const g = c.getContext('2d')!;
  const k = c.width / ATLAS_W;
  g.setTransform(k, 0, 0, k, 0, 0);
  g.fillStyle = '#2a2c2f';
  g.fillRect(0, 0, ATLAS_W, ATLAS_H);
  paintTotem(g, R.totem[0], R.totem[1], R.totem[2], R.totem[3]);
  paintName(g, R.name[0], R.name[1], R.name[2], R.name[3], input.name);
  paintDiagram(g, R.diag[0], R.diag[1], R.diag[2], R.diag[3], input.line, input.name);
  paintMap(g, R.map[0], R.map[1], R.map[2], R.map[3], input.world, input.centre[0], input.centre[1], input.name, input.note);
  paintBin(g, R.bin[0], R.bin[1], R.bin[2], R.bin[3]);
  paintTicket(g, R.ticket[0], R.ticket[1], R.ticket[2], R.ticket[3]);
  g.fillStyle = '#3a3c40';
  g.fillRect(1860, 600, 16, 16);
}

export function atlasTexture(c: HTMLCanvasElement, aniso: number): CanvasTexture {
  return tex(c, true, aniso, false);
}

// ───────────────────────────── real-time display ─────────────────────────────

export const DISP_W = 512;
export const DISP_H = 176;
const DOT = 4;
const DOTS_X = DISP_W / DOT;
const DOTS_Y = DISP_H / DOT;

export interface DisplayPainter {
  canvas: HTMLCanvasElement;
  texture: CanvasTexture;
  /** Paint rows [y0, y0 + DISP_H) with up to 3 (left, right) text pairs. */
  paint(slot: number, rows: [string, string][]): void;
}

export function createDisplayCanvas(slots: number, aniso: number): DisplayPainter {
  const c = document.createElement('canvas');
  c.width = DISP_W;
  c.height = DISP_H * slots;
  const g = c.getContext('2d')!;
  const mask = document.createElement('canvas');
  mask.width = DOTS_X;
  mask.height = DOTS_Y;
  const mg = mask.getContext('2d', { willReadFrequently: true })!;
  const texture = tex(c, true, aniso, false);
  g.fillStyle = '#050505';
  g.fillRect(0, 0, c.width, c.height);
  return {
    canvas: c,
    texture,
    paint(slot, rows) {
      mg.clearRect(0, 0, DOTS_X, DOTS_Y);
      mg.fillStyle = '#fff';
      mg.textBaseline = 'middle';
      const rowH = DOTS_Y / 3;
      rows.slice(0, 3).forEach(([l, r], i) => {
        mg.font = `bold ${Math.round(rowH * 0.78)}px ${FONT}`;
        mg.textAlign = 'left';
        mg.fillText(l, 2, rowH * (i + 0.5) + 0.5);
        mg.textAlign = 'right';
        mg.fillText(r, DOTS_X - 2, rowH * (i + 0.5) + 0.5);
      });
      const data = mg.getImageData(0, 0, DOTS_X, DOTS_Y).data;
      const y0 = slot * DISP_H;
      g.fillStyle = '#060605';
      g.fillRect(0, y0, DISP_W, DISP_H);
      g.fillStyle = '#1b1306';
      for (let j = 0; j < DOTS_Y; j++) for (let i = 0; i < DOTS_X; i++) g.fillRect(i * DOT + 1, y0 + j * DOT + 1, DOT - 2, DOT - 2);
      g.fillStyle = '#ffa31a';
      for (let j = 0; j < DOTS_Y; j++) {
        for (let i = 0; i < DOTS_X; i++) {
          if (data[(j * DOTS_X + i) * 4 + 3] > 120) g.fillRect(i * DOT + 0.5, y0 + j * DOT + 0.5, DOT - 1, DOT - 1);
        }
      }
      texture.needsUpdate = true;
    },
  };
}

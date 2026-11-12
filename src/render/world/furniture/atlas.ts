/**
 * Procedural texture atlas shared by every furniture mesh: road signs, signal backing plates, timetables, invented
 * posters, flags and the perforated litter-bin pattern. Drawn once on a canvas at load (a few ms).
 * `rect(name)` returns [u0, v0, u1, v1] in texture space (v up), already inset to avoid bleeding.
 */
import { CanvasTexture, LinearMipmapLinearFilter, SRGBColorSpace, type Texture, type WebGLRenderer } from 'three';
import type { Rect } from './geom.ts';

export interface Atlas {
  texture: Texture;
  rect(name: string): Rect;
  names: string[];
}

interface Cell {
  name: string;
  w: number;
  h: number;
  draw: (g: CanvasRenderingContext2D, w: number, h: number) => void;
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rrect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

const RED = '#c4161c';
const BLUE = '#1b4f9c';

function triangleSign(g: CanvasRenderingContext2D, w: number, h: number, down: boolean, inner: (g: CanvasRenderingContext2D) => void): void {
  const pts = (k: number): [number, number][] => {
    const cx = w / 2, cy = h / 2, R = (w / 2) * k;
    const out: [number, number][] = [];
    for (let i = 0; i < 3; i++) {
      const a = (down ? Math.PI / 2 : -Math.PI / 2) + (i * 2 * Math.PI) / 3;
      out.push([cx + Math.cos(a) * R, cy + Math.sin(a) * R + (down ? -R * 0.12 : R * 0.12)]);
    }
    return out;
  };
  const path = (p: [number, number][]) => {
    g.beginPath();
    g.moveTo(p[0][0], p[0][1]);
    g.lineTo(p[1][0], p[1][1]);
    g.lineTo(p[2][0], p[2][1]);
    g.closePath();
  };
  g.lineJoin = 'round';
  path(pts(0.98));
  g.fillStyle = '#ffffff';
  g.fill();
  path(pts(0.98));
  g.strokeStyle = RED;
  g.lineWidth = w * 0.11;
  g.stroke();
  g.save();
  inner(g);
  g.restore();
}

function drawTramFront(g: CanvasRenderingContext2D, w: number, h: number): void {
  g.fillStyle = '#111';
  const cx = w / 2, cy = h * 0.56, tw = w * 0.2, th = h * 0.24;
  rrect(g, cx - tw, cy - th, tw * 2, th * 2, w * 0.04);
  g.fill();
  g.fillStyle = '#fff';
  g.fillRect(cx - tw * 0.7, cy - th * 0.7, tw * 1.4, th * 0.7);
  g.fillStyle = '#111';
  g.fillRect(cx - tw * 0.08, cy - th * 0.7, tw * 0.16, th * 0.7);
  // wire and pantograph
  g.strokeStyle = '#111';
  g.lineWidth = w * 0.025;
  g.beginPath();
  g.moveTo(cx - tw * 1.4, cy - th * 1.5);
  g.lineTo(cx + tw * 1.4, cy - th * 1.5);
  g.moveTo(cx, cy - th * 1.5);
  g.lineTo(cx - tw * 0.5, cy - th);
  g.lineTo(cx + tw * 0.5, cy - th);
  g.closePath();
  g.stroke();
  // rails
  g.beginPath();
  g.moveTo(cx - tw * 0.8, cy + th);
  g.lineTo(cx - tw * 1.2, cy + th * 1.5);
  g.moveTo(cx + tw * 0.8, cy + th);
  g.lineTo(cx + tw * 1.2, cy + th * 1.5);
  g.stroke();
}

function drawWalker(g: CanvasRenderingContext2D, cx: number, cy: number, s: number): void {
  g.fillStyle = '#fff';
  g.strokeStyle = '#fff';
  g.lineCap = 'round';
  g.lineWidth = s * 0.14;
  g.beginPath();
  g.arc(cx, cy - s * 0.6, s * 0.14, 0, Math.PI * 2);
  g.fill();
  g.beginPath();
  g.moveTo(cx, cy - s * 0.42);
  g.lineTo(cx - s * 0.05, cy + s * 0.1);
  g.lineTo(cx - s * 0.3, cy + s * 0.55);
  g.moveTo(cx - s * 0.05, cy + s * 0.1);
  g.lineTo(cx + s * 0.25, cy + s * 0.55);
  g.moveTo(cx, cy - s * 0.35);
  g.lineTo(cx - s * 0.3, cy - s * 0.05);
  g.moveTo(cx, cy - s * 0.35);
  g.lineTo(cx + s * 0.3, cy - s * 0.1);
  g.stroke();
}

function speedSign(n: string): (g: CanvasRenderingContext2D, w: number, h: number) => void {
  return (g, w, h) => {
    g.beginPath();
    g.arc(w / 2, h / 2, w * 0.48, 0, Math.PI * 2);
    g.fillStyle = RED;
    g.fill();
    g.beginPath();
    g.arc(w / 2, h / 2, w * 0.36, 0, Math.PI * 2);
    g.fillStyle = '#fff';
    g.fill();
    g.fillStyle = '#111';
    g.font = `bold ${w * 0.38}px sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(n, w / 2, h / 2 + h * 0.02);
  };
}

function blueSquare(g: CanvasRenderingContext2D, w: number, h: number): void {
  rrect(g, w * 0.03, h * 0.03, w * 0.94, h * 0.94, w * 0.08);
  g.fillStyle = '#fff';
  g.fill();
  rrect(g, w * 0.07, h * 0.07, w * 0.86, h * 0.86, w * 0.06);
  g.fillStyle = BLUE;
  g.fill();
}

function pedLens(g: CanvasRenderingContext2D, w: number, h: number, col: string, walking: boolean): void {
  g.fillStyle = '#0c0d0e';
  g.fillRect(0, 0, w, h);
  g.fillStyle = col;
  g.strokeStyle = col;
  g.lineCap = 'round';
  g.lineWidth = w * 0.085;
  const cx = w / 2, s = h * 0.5;
  g.beginPath();
  g.arc(cx, h * 0.2, w * 0.085, 0, Math.PI * 2);
  g.fill();
  g.beginPath();
  g.moveTo(cx, h * 0.3);
  g.lineTo(cx, h * 0.58);
  if (walking) {
    g.lineTo(cx - s * 0.3, h * 0.88);
    g.moveTo(cx, h * 0.58);
    g.lineTo(cx + s * 0.28, h * 0.88);
    g.moveTo(cx, h * 0.36);
    g.lineTo(cx - s * 0.3, h * 0.55);
    g.moveTo(cx, h * 0.36);
    g.lineTo(cx + s * 0.3, h * 0.5);
  } else {
    g.lineTo(cx - s * 0.12, h * 0.88);
    g.moveTo(cx, h * 0.58);
    g.lineTo(cx + s * 0.12, h * 0.88);
    g.moveTo(cx - s * 0.28, h * 0.4);
    g.lineTo(cx + s * 0.28, h * 0.4);
  }
  g.stroke();
}

function poster(seed: number, kind: number): (g: CanvasRenderingContext2D, w: number, h: number) => void {
  const palette = [
    ['#f2e8d5', '#d9552b', '#1c2a4a'],
    ['#1c2a4a', '#f2b632', '#f2e8d5'],
    ['#2c6e63', '#f2e8d5', '#d9552b'],
    ['#e8e2d0', '#3a5a8c', '#c43d4b'],
    ['#7a3b5a', '#f2d9a0', '#2a2a3a'],
    ['#f2b632', '#1c1c1c', '#e8e2d0'],
    ['#3a6ea5', '#f0f0f0', '#f08a24'],
    ['#d9d0c0', '#2f4f3a', '#b83a2a'],
  ][kind % 8];
  const words = ['FESTIVAL', 'EXPOSITION', 'CONCERT', 'SOLDES', 'THEATRE', 'MARCHE', 'CINEMA', 'SALON'][kind % 8];
  const sub = ['de la ville', 'Grand Palais', 'en plein air', '-30 %', 'saison 24', 'de la Batte', 'nuit blanche', 'du livre'][kind % 8];
  return (g, w, h) => {
    const r = rng(seed);
    g.fillStyle = palette[0];
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 6; i++) {
      g.fillStyle = palette[1 + (i % 2)];
      g.globalAlpha = 0.5 + r() * 0.5;
      const x = r() * w, y = r() * h * 0.7, s = w * (0.2 + r() * 0.5);
      if (kind % 3 === 0) {
        g.beginPath();
        g.arc(x, y, s * 0.5, 0, Math.PI * 2);
        g.fill();
      } else if (kind % 3 === 1) g.fillRect(x - s / 2, y - s * 0.2, s, s * 0.4);
      else {
        g.beginPath();
        g.moveTo(x, y - s * 0.5);
        g.lineTo(x + s * 0.45, y + s * 0.4);
        g.lineTo(x - s * 0.45, y + s * 0.4);
        g.closePath();
        g.fill();
      }
    }
    g.globalAlpha = 1;
    g.fillStyle = palette[2];
    g.fillRect(0, h * 0.72, w, h * 0.28);
    g.fillStyle = palette[0];
    g.font = `bold ${w * 0.16}px sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(words, w / 2, h * 0.82);
    g.font = `${w * 0.1}px sans-serif`;
    g.fillText(sub, w / 2, h * 0.93);
  };
}

function flag(kind: number): (g: CanvasRenderingContext2D, w: number, h: number) => void {
  return (g, w, h) => {
    if (kind === 0) {
      g.fillStyle = '#111';
      g.fillRect(0, 0, w / 3, h);
      g.fillStyle = '#f7d117';
      g.fillRect(w / 3, 0, w / 3, h);
      g.fillStyle = '#d2232a';
      g.fillRect((2 * w) / 3, 0, w / 3, h);
    } else if (kind === 1) {
      g.fillStyle = '#0b3d91';
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#ffd400';
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        g.beginPath();
        g.arc(w / 2 + Math.cos(a) * h * 0.32, h / 2 + Math.sin(a) * h * 0.32, h * 0.045, 0, Math.PI * 2);
        g.fill();
      }
    } else if (kind === 2) {
      g.fillStyle = '#c4161c';
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#f2d02c';
      rrect(g, w * 0.38, h * 0.2, w * 0.24, h * 0.6, w * 0.05);
      g.fill();
    } else {
      g.fillStyle = '#f2c500';
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#c4161c';
      g.beginPath();
      g.ellipse(w / 2, h / 2, w * 0.16, h * 0.28, 0.4, 0, Math.PI * 2);
      g.fill();
    }
  };
}

function binPattern(g: CanvasRenderingContext2D, w: number, h: number): void {
  const r = rng(91);
  g.fillStyle = '#8b8e93';
  g.fillRect(0, 0, w, h);
  // plain bands top and bottom, lace-like organic perforation (leaf shaped holes joined by thin stems) in between
  g.fillStyle = '#25272b';
  g.strokeStyle = '#25272b';
  g.lineCap = 'round';
  const y0 = h * 0.1, y1 = h * 0.92;
  const leaf = (x: number, y: number, len: number, wid: number, a: number) => {
    g.save();
    g.translate(x, y);
    g.rotate(a);
    g.beginPath();
    g.moveTo(-len / 2, 0);
    g.quadraticCurveTo(0, -wid, len / 2, 0);
    g.quadraticCurveTo(0, wid, -len / 2, 0);
    g.fill();
    g.restore();
  };
  for (let i = 0; i < 520; i++) {
    const x = r() * w, y = y0 + r() * (y1 - y0);
    const len = 8 + r() * 14, wid = 2 + r() * 4, a = (r() - 0.5) * 2.4 + (r() < 0.5 ? 0 : Math.PI / 2);
    for (const dx of [0, x < 16 ? w : x > w - 16 ? -w : 0]) leaf(x + dx, y, len, wid, a);
    if (r() < 0.4) {
      g.lineWidth = 1.5 + r() * 1.5;
      g.beginPath();
      g.moveTo(x, y);
      g.quadraticCurveTo(x + (r() - 0.5) * 30, y + (r() - 0.5) * 30, x + (r() - 0.5) * 40, y + (r() - 0.5) * 40);
      g.stroke();
    }
  }
}

function timetable(seed: number): (g: CanvasRenderingContext2D, w: number, h: number) => void {
  return (g, w, h) => {
    const r = rng(seed);
    g.fillStyle = '#f4f1e8';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#f2c200';
    g.fillRect(0, 0, w, h * 0.14);
    g.fillStyle = '#1a1a1a';
    g.font = `bold ${h * 0.085}px sans-serif`;
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillText('TEC', w * 0.06, h * 0.07);
    g.font = `${h * 0.045}px sans-serif`;
    g.fillText('Horaires', w * 0.45, h * 0.07);
    for (let row = 0; row < 11; row++) {
      const y = h * 0.18 + row * h * 0.07;
      g.fillStyle = row % 2 ? '#e4e0d4' : '#f4f1e8';
      g.fillRect(0, y, w, h * 0.07);
      g.fillStyle = '#c4161c';
      g.fillRect(w * 0.04, y + h * 0.012, w * 0.14, h * 0.046);
      g.fillStyle = '#222';
      for (let c = 0; c < 5; c++) g.fillRect(w * (0.26 + c * 0.14), y + h * 0.02, w * 0.09, h * 0.028 * (0.6 + r() * 0.4));
    }
  };
}

function platePattern(g: CanvasRenderingContext2D, w: number, h: number): void {
  g.fillStyle = '#16181a';
  g.fillRect(0, 0, w, h);
  // hazard-striped border, yellow / black diagonals
  const b = w * 0.16;
  g.save();
  g.beginPath();
  g.rect(0, 0, w, h);
  g.rect(b, b, w - 2 * b, h - 2 * b);
  g.clip('evenodd');
  g.fillStyle = '#f0c400';
  g.fillRect(0, 0, w, h);
  g.strokeStyle = '#16181a';
  g.lineWidth = b * 0.55;
  for (let k = -h; k < w + h; k += b * 1.1) {
    g.beginPath();
    g.moveTo(k, 0);
    g.lineTo(k + h, h);
    g.stroke();
  }
  g.restore();
}

export function createAtlas(size: number, renderer?: WebGLRenderer): Atlas {
  const S = 1024;
  const scale = size / S;
  const cells: Cell[] = [
    { name: 'white', w: 16, h: 16, draw: (g, w, h) => { g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); } },
    { name: 'bin', w: 256, h: 192, draw: binPattern },
    { name: 'plate', w: 64, h: 160, draw: platePattern },
    {
      name: 'tram', w: 128, h: 128, draw: (g, w, h) => triangleSign(g, w, h, false, (gg) => drawTramFront(gg, w, h)),
    },
    { name: 'giveway', w: 128, h: 128, draw: (g, w, h) => triangleSign(g, w, h, true, () => undefined) },
    {
      name: 'crossing', w: 128, h: 128, draw: (g, w, h) => {
        blueSquare(g, w, h);
        g.fillStyle = '#fff';
        g.beginPath();
        g.moveTo(w * 0.5, h * 0.17);
        g.lineTo(w * 0.83, h * 0.8);
        g.lineTo(w * 0.17, h * 0.8);
        g.closePath();
        g.fill();
        g.fillStyle = '#111';
        drawWalker(g, w * 0.5, h * 0.55, h * 0.34);
        g.fillStyle = '#16181a';
      },
    },
    { name: 'speed30', w: 128, h: 128, draw: speedSign('30') },
    { name: 'speed50', w: 128, h: 128, draw: speedSign('50') },
    {
      name: 'noentry', w: 128, h: 128, draw: (g, w, h) => {
        g.beginPath();
        g.arc(w / 2, h / 2, w * 0.48, 0, Math.PI * 2);
        g.fillStyle = RED;
        g.fill();
        g.fillStyle = '#fff';
        g.fillRect(w * 0.2, h * 0.43, w * 0.6, h * 0.14);
      },
    },
    {
      name: 'oneway', w: 128, h: 128, draw: (g, w, h) => {
        blueSquare(g, w, h);
        g.fillStyle = '#fff';
        g.beginPath();
        g.moveTo(w * 0.5, h * 0.2);
        g.lineTo(w * 0.78, h * 0.5);
        g.lineTo(w * 0.58, h * 0.5);
        g.lineTo(w * 0.58, h * 0.8);
        g.lineTo(w * 0.42, h * 0.8);
        g.lineTo(w * 0.42, h * 0.5);
        g.lineTo(w * 0.22, h * 0.5);
        g.closePath();
        g.fill();
      },
    },
    {
      name: 'parking', w: 128, h: 128, draw: (g, w, h) => {
        blueSquare(g, w, h);
        g.fillStyle = '#fff';
        g.font = `bold ${w * 0.6}px sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('P', w / 2, h * 0.54);
      },
    },
    {
      name: 'busstop', w: 128, h: 128, draw: (g, w, h) => {
        g.beginPath();
        g.arc(w / 2, h / 2, w * 0.48, 0, Math.PI * 2);
        g.fillStyle = '#f2c200';
        g.fill();
        g.fillStyle = '#1a1a1a';
        g.font = `bold ${w * 0.3}px sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('TEC', w / 2, h * 0.38);
        g.fillStyle = '#c4161c';
        g.fillRect(w * 0.2, h * 0.52, w * 0.6, h * 0.07);
        g.fillStyle = '#1a1a1a';
        rrect(g, w * 0.26, h * 0.63, w * 0.48, h * 0.2, w * 0.04);
        g.fill();
        g.fillStyle = '#f2c200';
        g.fillRect(w * 0.31, h * 0.67, w * 0.38, h * 0.06);
      },
    },
    { name: 'pedr', w: 64, h: 64, draw: (g, w, h) => pedLens(g, w, h, '#ff2418', false) },
    { name: 'pedg', w: 64, h: 64, draw: (g, w, h) => pedLens(g, w, h, '#22ff66', true) },
    { name: 'tt0', w: 128, h: 256, draw: timetable(5) },
    { name: 'tt1', w: 128, h: 256, draw: timetable(17) },
    ...Array.from({ length: 8 }, (_, i): Cell => ({ name: `poster${i}`, w: 128, h: 192, draw: poster(100 + i, i) })),
    ...Array.from({ length: 4 }, (_, i): Cell => ({ name: `flag${i}`, w: 192, h: 128, draw: flag(i) })),
  ];

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d')!;
  const rects = new Map<string, Rect>();
  // shelf packing
  let x = 0, y = 0, rowH = 0;
  const pad = 4;
  for (const c of cells) {
    const w = Math.round(c.w * (c.name === 'white' ? 1 : 1)), h = c.h;
    if (x + w + pad > S) {
      x = 0;
      y += rowH + pad;
      rowH = 0;
    }
    g.save();
    g.scale(scale, scale);
    g.translate(x, y);
    g.beginPath();
    g.rect(0, 0, w, h);
    g.clip();
    c.draw(g, w, h);
    g.restore();
    const inset = c.name === 'white' ? 4 : 1;
    // v is flipped: canvas y grows downwards, texture v upwards (CanvasTexture.flipY = true)
    rects.set(c.name, [(x + inset) / S, 1 - (y + h - inset) / S, (x + w - inset) / S, 1 - (y + inset) / S]);
    x += w + pad;
    rowH = Math.max(rowH, h);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.anisotropy = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 4;
  texture.generateMipmaps = true;
  return {
    texture,
    rect: (n) => rects.get(n) ?? (rects.get('white') as Rect),
    names: [...rects.keys()],
  };
}

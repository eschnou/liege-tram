/**
 * Canvas atlas for the vehicles: Belgian number plates (invented numbers), TEC lettering, bus destination displays,
 * taxi sign, police / ambulance lettering. Generated at runtime, 1024 x 512.
 *
 * Layout (pixels, origin top-left):
 *   plates        16 cells of 256 x 64 at (col * 256, row * 64), rows 0..3        index = row * 4 + col
 *   displays      8 cells of 512 x 32 at (col * 512, 256 + row * 32), rows 0..3   index = col * 4 + row
 *   decals        4 cells of 256 x 64 at (k * 256, 384)                           TEC, TAXI, POLICE, AMBULANCE
 */
import { CanvasTexture, LinearMipmapLinearFilter, SRGBColorSpace, type Texture } from 'three';

export const ATLAS_W = 1024;
export const ATLAS_H = 512;
export const PLATE_COUNT = 16;
export const DISPLAY_COUNT = 8;
export const DECAL = { tec: 0, taxi: 1, police: 2, ambulance: 3 } as const;

/** uv rect [u0, v0, u1, v1] (v up, three's flipY convention) of a pixel rect. */
export function uvRect(x: number, y: number, w: number, h: number): [number, number, number, number] {
  return [x / ATLAS_W, 1 - (y + h) / ATLAS_H, (x + w) / ATLAS_W, 1 - y / ATLAS_H];
}
export const PLATE_UV = uvRect(0, 0, 256, 64); // cell 0; the shader offsets by plate index
export const DISPLAY_UV = uvRect(0, 256, 512, 32); // cell 0; offset by display index
export function decalUV(k: number): [number, number, number, number] {
  return uvRect(k * 256, 384, 256, 64);
}

const LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';
const DESTS = ['1  Coronmeuse', '4  Guillemins', '48  Opéra', '27  Saint-Lambert', '13  Sart-Tilman', '20  Gare Guillemins', '33  Liège Expo', '65  Boncelles'];

export function createVehicleAtlas(): Texture {
  const cv = document.createElement('canvas');
  cv.width = ATLAS_W;
  cv.height = ATLAS_H;
  const g = cv.getContext('2d')!;
  g.clearRect(0, 0, ATLAS_W, ATLAS_H);
  // ── plates: white, red characters, thin red border, blue EU band with "B"
  let s = 12345;
  const rnd = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296);
  for (let i = 0; i < PLATE_COUNT; i++) {
    const x = (i % 4) * 256, y = Math.floor(i / 4) * 64;
    g.fillStyle = '#f4f4f0';
    g.fillRect(x, y, 256, 64);
    g.strokeStyle = '#b0121b';
    g.lineWidth = 3;
    g.strokeRect(x + 3, y + 3, 250, 58);
    g.fillStyle = '#123c9c';
    g.fillRect(x + 5, y + 5, 26, 54);
    g.fillStyle = '#f2d21b';
    g.beginPath();
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      g.moveTo(x + 18 + Math.cos(a) * 8, y + 22 + Math.sin(a) * 8);
      g.arc(x + 18 + Math.cos(a) * 8, y + 22 + Math.sin(a) * 8, 1.4, 0, Math.PI * 2);
    }
    g.fill();
    g.fillStyle = '#ffffff';
    g.font = 'bold 15px sans-serif';
    g.textAlign = 'center';
    g.fillText('B', x + 18, y + 52);
    const L = () => LETTERS[Math.floor(rnd() * LETTERS.length)];
    const D = () => String(Math.floor(rnd() * 10));
    const txt = `${1 + Math.floor(rnd() * 2)}-${L()}${L()}${L()}-${D()}${D()}${D()}`;
    g.fillStyle = '#b0121b';
    g.font = 'bold 40px "DIN Alternate", "Arial Narrow", Arial, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(txt, x + 143, y + 34, 212);
  }
  // ── LED destination displays: amber dots on black
  for (let i = 0; i < DISPLAY_COUNT; i++) {
    const x = Math.floor(i / 4) * 512, y = 256 + (i % 4) * 32;
    g.fillStyle = '#050505';
    g.fillRect(x, y, 512, 32);
    g.fillStyle = '#ffa21f';
    g.font = 'bold 24px "Arial Narrow", Arial, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(DESTS[i], x + 256, y + 17, 490);
    // dot-matrix look: darken a grid
    g.fillStyle = 'rgba(0,0,0,0.45)';
    for (let k = 0; k < 512; k += 3) g.fillRect(x + k, y, 1, 32);
    for (let k = 0; k < 32; k += 3) g.fillRect(x, y + k, 512, 1);
  }
  // ── decals (transparent background)
  const decal = (k: number, text: string, fill: string, bg: string | null, font: string) => {
    const x = k * 256, y = 384;
    if (bg) {
      g.fillStyle = bg;
      g.fillRect(x, y, 256, 64);
    }
    g.fillStyle = fill;
    g.font = font;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, x + 128, y + 34, 240);
  };
  decal(DECAL.tec, 'TEC', '#d71920', null, 'italic bold 60px Arial, sans-serif');
  decal(DECAL.taxi, 'TAXI', '#111111', '#f6d23a', 'bold 50px Arial, sans-serif');
  decal(DECAL.police, 'POLICE', '#ffffff', null, 'bold 52px Arial, sans-serif');
  decal(DECAL.ambulance, 'AMBULANCE', '#1d5f2b', null, 'bold 40px Arial, sans-serif');
  const tex = new CanvasTexture(cv);
  tex.colorSpace = SRGBColorSpace;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.anisotropy = 4;
  return tex;
}

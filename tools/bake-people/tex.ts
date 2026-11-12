/**
 * Texture part of the people bake: downscale each character's body / head / hair textures into its atlas slot,
 * dilate colours past the UV islands (no dark seams in the mip chain), and write a clothing mask in the body alpha:
 * 255 = skin or unused, 224 / 192 / 160 = clothing colour clusters 1..3 (k-means; alpha never near 0 so a
 * premultiplying image decoder cannot lose the colour), so the runtime can recolour a
 * character's garments per instance while skin and hair keep their texture.
 */
import sharp from 'sharp';
import { readTga, type Image } from './tga.ts';
import { PART, type CharMesh } from './geo.ts';
import { BI } from './skeleton.ts';

export interface Cluster {
  /** mean colour, linear RGB 0..1 */
  mean: [number, number, number];
  /** share of the clothing texels */
  frac: number;
  /** share of its texels on the legs (trousers / skirt) */
  lower: number;
}

export interface SlotImages {
  body: Uint8Array; // S×S RGBA (alpha = cluster mask)
  head: Uint8Array; // S×S RGBA
  hair: Uint8Array | null; // H×H RGBA (alpha = opacity)
  clusters: Cluster[];
  skin: [number, number, number];
}

async function resize(img: Image, size: number): Promise<Uint8Array> {
  const b = await sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), { raw: { width: img.width, height: img.height, channels: 4 } })
    .resize(size, size, { kernel: 'lanczos3' })
    .raw()
    .toBuffer();
  return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
}

const lin = (c: number) => {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
};

/** Rasterize the UV triangles of a part into an S×S coverage grid; `label` gets 1 where the triangle is on the legs. */
function rasterize(m: CharMesh, part: number, S: number, cover: Uint8Array, label: Uint8Array | null): void {
  const t = m.tris[part];
  const legs = new Set([BI.Bip01_L_Thigh, BI.Bip01_R_Thigh, BI.Bip01_L_Calf, BI.Bip01_R_Calf, BI.Bip01_L_Foot, BI.Bip01_R_Foot, BI.Bip01_L_Toe0, BI.Bip01_R_Toe0]);
  const feet = new Set([BI.Bip01_L_Foot, BI.Bip01_R_Foot, BI.Bip01_L_Toe0, BI.Bip01_R_Toe0]);
  for (let k = 0; k < t.length; k += 3) {
    const ids = [t[k], t[k + 1], t[k + 2]];
    let leg = 0;
    for (const v of ids) {
      for (let q = 0; q < 4; q++) if (legs.has(m.idx[v * 4 + q])) leg += m.w[v * 4 + q];
    }
    let foot = 0;
    for (const v of ids) for (let q = 0; q < 4; q++) if (feet.has(m.idx[v * 4 + q])) foot += m.w[v * 4 + q];
    const isLeg = foot / 3 > 0.5 ? 2 : leg / 3 > 0.5 ? 1 : 0;
    const px = ids.map((v) => m.uv[v * 2] * S), py = ids.map((v) => (1 - m.uv[v * 2 + 1]) * S);
    const x0 = Math.max(0, Math.floor(Math.min(...px)) - 1), x1 = Math.min(S - 1, Math.ceil(Math.max(...px)) + 1);
    const y0 = Math.max(0, Math.floor(Math.min(...py)) - 1), y1 = Math.min(S - 1, Math.ceil(Math.max(...py)) + 1);
    const area = (px[1] - px[0]) * (py[2] - py[0]) - (px[2] - px[0]) * (py[1] - py[0]);
    if (Math.abs(area) < 1e-9) continue;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const cx = x + 0.5, cy = y + 0.5;
        // conservative: expand by half a texel
        let inside = true;
        for (let e = 0; e < 3; e++) {
          const ax = px[e], ay = py[e], bx = px[(e + 1) % 3], by = py[(e + 1) % 3];
          const ex = bx - ax, ey = by - ay;
          const len = Math.hypot(ex, ey) || 1;
          const d = (ex * (cy - ay) - ey * (cx - ax)) * Math.sign(area) / len;
          if (d < -0.75) { inside = false; break; }
        }
        if (!inside) continue;
        const o = y * S + x;
        cover[o] = 1;
        if (label) label[o] = isLeg;
      }
    }
  }
}

/** Fill uncovered texels with the average of covered neighbours, `passes` rings outwards. */
function dilate(rgba: Uint8Array, S: number, cover: Uint8Array, passes: number): void {
  let cur = cover.slice();
  for (let p = 0; p < passes; p++) {
    const next = cur.slice();
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const o = y * S + x;
      if (cur[o]) continue;
      let r = 0, g = 0, b = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= S || yy >= S) continue;
        const q = yy * S + xx;
        if (!cur[q]) continue;
        r += rgba[q * 4]; g += rgba[q * 4 + 1]; b += rgba[q * 4 + 2]; n++;
      }
      if (!n) continue;
      rgba[o * 4] = r / n; rgba[o * 4 + 1] = g / n; rgba[o * 4 + 2] = b / n;
      next[o] = 1;
    }
    cur = next;
  }
}

export async function slotImages(files: { body: string; head: string; hair: string | null }, m: CharMesh, S: number, H: number): Promise<SlotImages> {
  const bodyI = readTga(files.body), headI = readTga(files.head);
  const body = await resize(bodyI, S);
  const head = await resize(headI, S);
  // skin tone: median of both cheeks of the face texture
  const samples: number[][] = [];
  for (const [u0, u1] of [[0.36, 0.42], [0.58, 0.64]]) {
    for (let y = Math.floor(0.33 * S); y < 0.4 * S; y++) for (let x = Math.floor(u0 * S); x < u1 * S; x++) {
      const o = (y * S + x) * 4;
      samples.push([head[o], head[o + 1], head[o + 2]]);
    }
  }
  const med = (k: number) => samples.map((s) => s[k]).sort((a, b) => a - b)[samples.length >> 1];
  const skin: [number, number, number] = [med(0), med(1), med(2)];
  const sSum = skin[0] + skin[1] + skin[2];
  const sr = skin[0] / sSum, sg = skin[1] / sSum;
  // coverage + legs label of the body islands
  const cover = new Uint8Array(S * S), legs = new Uint8Array(S * S);
  rasterize(m, PART.body, S, cover, legs);
  // cloth texels
  const cloth: number[] = [];
  const mask = new Uint8Array(S * S);
  for (let o = 0; o < S * S; o++) {
    if (!cover[o]) continue;
    const r = body[o * 4], g = body[o * 4 + 1], b = body[o * 4 + 2];
    const sum = r + g + b + 1e-3;
    const dc = Math.abs(r / sum - sr) + Math.abs(g / sum - sg);
    const lr = sum / sSum;
    // skin and shoes are never recoloured
    const isSkin = (dc < 0.045 && lr > 0.45 && lr < 1.7) || legs[o] === 2;
    if (!isSkin) {
      mask[o] = 1;
      cloth.push(o);
    }
  }
  // k-means (k = 3) on linear colour
  const K = 3;
  const col = (o: number) => [lin(body[o * 4]), lin(body[o * 4 + 1]), lin(body[o * 4 + 2])];
  const lum = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const sorted = cloth.slice().sort((a, b) => lum(col(a)) - lum(col(b)));
  let cent = [0.2, 0.5, 0.8].map((q) => col(sorted[Math.floor(q * (sorted.length - 1))] ?? 0));
  const assign = new Uint8Array(S * S);
  for (let it = 0; it < 12; it++) {
    const acc = cent.map(() => [0, 0, 0, 0]);
    for (const o of cloth) {
      const c = col(o);
      let best = 0, bd = Infinity;
      cent.forEach((m2, k) => {
        const d = (c[0] - m2[0]) ** 2 + (c[1] - m2[1]) ** 2 + (c[2] - m2[2]) ** 2;
        if (d < bd) { bd = d; best = k; }
      });
      assign[o] = best;
      acc[best][0] += c[0]; acc[best][1] += c[1]; acc[best][2] += c[2]; acc[best][3]++;
    }
    cent = acc.map((a, k) => (a[3] ? [a[0] / a[3], a[1] / a[3], a[2] / a[3]] : cent[k]));
  }
  const stats = cent.map((m2, k) => {
    let n = 0, low = 0;
    for (const o of cloth) if (assign[o] === k) { n++; low += legs[o] ? 1 : 0; }
    return { k, mean: m2 as [number, number, number], frac: n / Math.max(1, cloth.length), lower: n ? low / n : 0 };
  });
  stats.sort((a, b) => b.frac - a.frac);
  const rank = new Uint8Array(K);
  stats.forEach((s, r) => (rank[s.k] = r));
  for (let o = 0; o < S * S; o++) body[o * 4 + 3] = mask[o] ? [224, 192, 160][rank[assign[o]]] : 255;
  dilate(body, S, cover, 6);
  const hc = new Uint8Array(S * S);
  rasterize(m, PART.head, S, hc, null);
  dilate(head, S, hc, 6);
  // head alpha: 255 skin, 128 hair / brows / eyes (rougher, no plastic sheen on painted hair)
  for (let o = 0; o < S * S; o++) {
    const r = head[o * 4], g = head[o * 4 + 1], b = head[o * 4 + 2];
    const sum = r + g + b + 1e-3;
    const dc = Math.abs(r / sum - sr) + Math.abs(g / sum - sg);
    const lr = sum / sSum;
    head[o * 4 + 3] = dc < 0.06 && lr > 0.4 && lr < 1.8 ? 255 : 128;
  }
  // hair cards: colour + opacity; push colour into transparent texels
  let hair: Uint8Array | null = null;
  if (files.hair) {
    hair = await resize(readTga(files.hair), H);
    const hcov = new Uint8Array(H * H);
    // only solid strands keep their colour; everything thinner is repainted from them (no light fringes)
    for (let o = 0; o < H * H; o++) hcov[o] = hair[o * 4 + 3] > 140 ? 1 : 0;
    dilate(hair, H, hcov, 12);
    // whatever is still empty gets the mean hair colour (no dark fringes when filtering)
    let r = 0, g = 0, b = 0, n = 0;
    for (let o = 0; o < H * H; o++) if (hcov[o]) { r += hair[o * 4]; g += hair[o * 4 + 1]; b += hair[o * 4 + 2]; n++; }
    const near = hcov.slice();
    dilate(hair, H, near, 0);
    // texels the dilation did not reach: mean strand colour
    const reach = new Uint8Array(H * H);
    for (let o = 0; o < H * H; o++) reach[o] = hcov[o];
    for (let p = 0; p < 12; p++) {
      const nx = reach.slice();
      for (let y = 0; y < H; y++) for (let x = 0; x < H; x++) {
        const o = y * H + x;
        if (reach[o]) continue;
        if ((x > 0 && reach[o - 1]) || (x < H - 1 && reach[o + 1]) || (y > 0 && reach[o - H]) || (y < H - 1 && reach[o + H])) nx[o] = 1;
      }
      reach.set(nx);
    }
    for (let o = 0; o < H * H; o++) if (!reach[o] && n) { hair[o * 4] = r / n; hair[o * 4 + 1] = g / n; hair[o * 4 + 2] = b / n; }
  }
  return { body, head, hair, clusters: stats.map((s) => ({ mean: s.mean, frac: +s.frac.toFixed(3), lower: +s.lower.toFixed(2) })), skin };
}

/** Copy an S×S RGBA block into an atlas at (x, y). */
export function blit(atlas: Uint8Array, AW: number, x: number, y: number, src: Uint8Array, S: number): void {
  for (let r = 0; r < S; r++) atlas.set(src.subarray(r * S * 4, (r + 1) * S * 4), ((y + r) * AW + x) * 4);
}

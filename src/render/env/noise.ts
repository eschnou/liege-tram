import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, RepeatWrapping, UnsignedByteType } from 'three';

/**
 * Tileable cloud noise, generated once at start-up (deterministic):
 *  R: Perlin fBm (large-scale coverage), G: inverted Worley fBm (billowy cumulus cells),
 *  B: high-frequency Perlin (detail / erosion), A: anisotropic streaks (cirrus).
 */
export function createCloudNoise(size = 256, seed = 1337): DataTexture {
  const data = new Uint8Array(size * size * 4);
  const perm = makePerm(seed);
  const pts = worleyPoints(seed + 1, 32);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const r = fbmPerlin(perm, u, v, 4, 4, 5, 0.5);
      const g = 1 - (worley(pts, u, v, 6) * 0.625 + worley(pts, u, v, 12) * 0.25 + worley(pts, u, v, 24) * 0.125);
      const b = fbmPerlin(perm, u + 0.37, v + 0.71, 16, 16, 3, 0.55);
      const a = fbmPerlin(perm, u + 0.13, v + 0.29, 3, 24, 4, 0.5) * 0.65 + fbmPerlin(perm, u, v, 6, 6, 2, 0.5) * 0.35;
      const i = (y * size + x) * 4;
      data[i] = to8(r * 0.5 + 0.5);
      data[i + 1] = to8(g);
      data[i + 2] = to8(b * 0.5 + 0.5);
      data[i + 3] = to8(a * 0.5 + 0.5);
    }
  }
  stretch(data, size);
  const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

const to8 = (x: number) => Math.max(0, Math.min(255, Math.round(x * 255)));

/**
 * Histogram-equalise each channel so values are uniformly distributed in 0..255: a coverage threshold
 * of (1 - c) in the shader then covers exactly a fraction c of the sky.
 */
function stretch(data: Uint8Array, size: number) {
  const n = size * size;
  for (let c = 0; c < 4; c++) {
    const hist = new Uint32Array(256);
    for (let i = c; i < n * 4; i += 4) hist[data[i]]++;
    const map = new Uint8Array(256);
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      map[v] = Math.round(((acc + hist[v] * 0.5) / n) * 255);
      acc += hist[v];
    }
    for (let i = c; i < n * 4; i += 4) data[i] = map[data[i]];
  }
}

function makePerm(seed: number): Uint8Array {
  const p = new Uint8Array(512);
  let s = seed >>> 0;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const a = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  for (let i = 0; i < 512; i++) p[i] = a[i & 255];
  return p;
}

function grad(h: number, x: number, y: number): number {
  const a = (h & 7) * (Math.PI / 4);
  return Math.cos(a) * x + Math.sin(a) * y;
}

const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

/** Periodic Perlin noise with periods (px, py) lattice cells over the unit square. */
function perlin(perm: Uint8Array, u: number, v: number, px: number, py: number): number {
  const x = u * px;
  const y = v * py;
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const h = (i: number, j: number) => perm[(perm[(((xi + i) % px) + px) % px & 255] + ((((yi + j) % py) + py) % py)) & 511];
  const n00 = grad(h(0, 0), xf, yf);
  const n10 = grad(h(1, 0), xf - 1, yf);
  const n01 = grad(h(0, 1), xf, yf - 1);
  const n11 = grad(h(1, 1), xf - 1, yf - 1);
  const fx = fade(xf);
  const fy = fade(yf);
  return (n00 + (n10 - n00) * fx + (n01 - n00 + (n11 - n10 - n01 + n00) * fx) * fy) * 1.4;
}

function fbmPerlin(perm: Uint8Array, u: number, v: number, px: number, py: number, oct: number, gain: number): number {
  let s = 0;
  let a = 1;
  let n = 0;
  for (let o = 0; o < oct; o++) {
    s += perlin(perm, u, v, px << o, py << o) * a;
    n += a;
    a *= gain;
  }
  return s / n;
}

function worleyPoints(seed: number, n: number): Float32Array {
  // One jittered feature point per cell of an n×n grid; coarser grids subsample it.
  const out = new Float32Array(n * n * 2);
  let s = seed >>> 0;
  const rnd = () => ((s = (Math.imul(s, 22695477) + 1) >>> 0) / 4294967296);
  for (let i = 0; i < n * n * 2; i++) out[i] = rnd();
  return out;
}

/** Periodic Worley F1 distance (0..~1) with `cells` cells per side. */
function worley(pts: Float32Array, u: number, v: number, cells: number): number {
  const x = u * cells;
  const y = v * cells;
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  let best = 9;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = (((xi + i) % cells) + cells) % cells;
      const cy = (((yi + j) % cells) + cells) % cells;
      const k = ((cy * 32 + cx) % (32 * 32)) * 2;
      const fx = xi + i + pts[k];
      const fy = yi + j + pts[k + 1];
      const d = (fx - x) * (fx - x) + (fy - y) * (fy - y);
      if (d < best) best = d;
    }
  }
  return Math.min(1, Math.sqrt(best));
}

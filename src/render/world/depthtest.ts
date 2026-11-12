/**
 * Depth-precision test for stacked coplanar ground layers (see the DEPTH STRATEGY note in harness.ts).
 *
 * Builds one square ground (tiled in 60-210 m squares, different per layer (rotated, shifted, alternate diagonals), like independently built ground meshes) stacked 8 times at y = 0, one copy per
 * `LAYER` value, each with `applyLayer`, drawn in the WORST order (top layer first, so that every depth tie is won by
 * a lower layer drawn later). Renders it from a street-level and an aerial camera and reads the frame back: for every
 * pixel it knows the analytic ground distance, and checks that the winner is the top layer. Reports, per distance band,
 * the fraction of pixels where the top layer won.
 */
import {
  BufferAttribute, BufferGeometry, Color, LinearSRGBColorSpace, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene, type WebGLRenderer,
} from 'three';
import { applyLayer, LAYER } from './types.ts';

export interface DepthBand {
  band: string;
  pixels: number;
  /** Fraction of pixels where the highest layer is the visible one (1 = perfect). */
  topWins: number;
}
export interface DepthTestResult {
  near: number;
  far: number;
  reversed: boolean;
  logarithmic: boolean;
  cases: { camHeight: number; pitchDeg: number; bands: DepthBand[] }[];
  /** Worst top-layer win fraction over all bands that had at least 200 pixels. */
  worst: number;
}

const LAYERS = Object.values(LAYER);
const BANDS: [number, number][] = [[2, 10], [10, 50], [50, 200], [200, 800], [800, 2500], [2500, 5500]];

/** A square at y = 0, tiled, rotated about +Y and shifted so that no two layers share vertices or edges. */
function tiledPlane(size: number, tile: number, angle: number, shift: number, flip: boolean): BufferGeometry {
  const n = Math.round(size / tile);
  const pos: number[] = [];
  const idx: number[] = [];
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      const x = -size / 2 + i * tile + shift;
      const z = -size / 2 + j * tile - shift * 0.7;
      pos.push(x * c - z * s, 0, x * s + z * c);
    }
  }
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      if (flip) idx.push(a, a + n + 1, a + n + 2, a, a + n + 2, a + 1);
      else idx.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  return g;
}

export function runDepthTest(renderer: WebGLRenderer, opts: { near: number; far: number; width?: number; height?: number }): DepthTestResult {
  const gl = renderer.getContext();
  const W = renderer.domElement.width;
  const H = renderer.domElement.height;
  const scene = new Scene();
  const TILES = [97, 133, 61, 173, 211, 83, 151, 119];
  const geoms = LAYERS.map((_, i) => tiledPlane(16000, TILES[i % TILES.length], i * 0.19, i * 13.7, i % 2 === 1));
  const meshes: Mesh[] = LAYERS.map((layer, i) => {
    const m = new Mesh(geoms[i], applyLayer(new MeshBasicMaterial({ color: new Color().setRGB((i + 1) / 10, 0, 0, LinearSRGBColorSpace), toneMapped: false, fog: false }), layer));
    m.renderOrder = LAYERS.length - i; // top layer first
    m.frustumCulled = false;
    scene.add(m);
    return m;
  });
  const cam = new PerspectiveCamera(60, W / H, opts.near, opts.far);
  const px = new Uint8Array(W * H * 4);

  // palette: render each layer alone and read the centre pixel's R
  const readAll = () => gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
  cam.position.set(0, 1.8, 0);
  cam.lookAt(0, 0, -10);
  cam.updateMatrixWorld();
  const palette: number[] = [];
  const prevTM = renderer.toneMapping;
  renderer.toneMapping = 0; // NoToneMapping
  for (let i = 0; i < meshes.length; i++) {
    meshes.forEach((m, k) => (m.visible = k === i));
    renderer.render(scene, cam);
    readAll();
    palette.push(px[((H >> 1) * W + (W >> 1)) * 4]);
  }
  meshes.forEach((m) => (m.visible = true));

  const cases: DepthTestResult['cases'] = [];
  const tanHalf = Math.tan((cam.fov * Math.PI) / 360);
  for (const [camHeight, pitchDeg] of [[1.8, -1.5], [8, -3], [100, -10]] as const) {
    cam.position.set(0, camHeight, 0);
    cam.rotation.set((pitchDeg * Math.PI) / 180, 0, 0, 'YXZ');
    cam.updateMatrixWorld();
    renderer.render(scene, cam);
    readAll();
    const pitch = (pitchDeg * Math.PI) / 180;
    const tot = BANDS.map(() => 0);
    const ok = BANDS.map(() => 0);
    for (let y = 0; y < H; y++) {
      // GL rows start at the bottom; ndc y of this row
      const ndcY = ((y + 0.5) / H) * 2 - 1;
      const ang = Math.atan(ndcY * tanHalf) + pitch; // elevation of the ray (negative = down)
      if (ang >= -1e-4) continue; // sky
      const dist = camHeight / -Math.tan(ang); // horizontal distance of the ground hit (central column)
      const b = BANDS.findIndex(([a, z]) => dist >= a && dist < z);
      if (b < 0) continue;
      for (let x = W >> 2; x < W - (W >> 2); x++) {
        const r = px[(y * W + x) * 4];
        let best = 0;
        for (let k = 1; k < palette.length; k++) if (Math.abs(palette[k] - r) < Math.abs(palette[best] - r)) best = k;
        tot[b]++;
        if (best === palette.length - 1) ok[b]++;
      }
    }
    cases.push({
      camHeight,
      pitchDeg,
      bands: BANDS.map(([a, z], b) => ({ band: `${a}-${z} m`, pixels: tot[b], topWins: tot[b] ? +(ok[b] / tot[b]).toFixed(4) : NaN })),
    });
  }
  renderer.toneMapping = prevTM;
  let worst = 1;
  for (const c of cases) for (const b of c.bands) if (b.pixels >= 200) worst = Math.min(worst, b.topWins);
  meshes.forEach((m) => ((m.material as MeshBasicMaterial).dispose()));
  geoms.forEach((g) => g.dispose());
  const caps = renderer.capabilities;
  return { near: opts.near, far: opts.far, reversed: caps.reversedDepthBuffer, logarithmic: caps.logarithmicDepthBuffer, cases, worst: +worst.toFixed(4) };
}

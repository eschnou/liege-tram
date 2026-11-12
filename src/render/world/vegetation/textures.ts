/**
 * Runtime-generated textures for the vegetation:
 *  - leaf atlas (4 x 4 cells, see CELL in species.ts). Each cell is a twig cluster drawn with Canvas 2D. Channels are
 *    DATA, not colour: R = leaf luminance detail, G = per-leaf random (drives autumn colouring and leaf fall leaf by
 *    leaf), B = 0 leaf / 0.5 stem-twig (bark coloured) / 1 petal (blossom), A = coverage. Card space: v = 0 is the
 *    attachment point (bottom edge centre), v = 1 the far end.
 *  - bark: tileable RGB, R = vertical fissures, G = smooth bark with horizontal lenticels, B = plates / mottled patches.
 */
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RepeatWrapping, ClampToEdgeWrapping, RGBAFormat, UnsignedByteType } from 'three';
import { Rng } from './rng.ts';
import { CELL } from './species.ts';

type Ctx = CanvasRenderingContext2D;

const TAU = Math.PI * 2;

function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement | OffscreenCanvas; ctx: Ctx } {
  const canvas: HTMLCanvasElement | OffscreenCanvas =
    typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as unknown as Ctx;
  return { canvas, ctx };
}

const rgb = (lum: number, rnd: number, flag: number) =>
  `rgb(${Math.round(Math.min(1, Math.max(0, lum)) * 255)},${Math.round(Math.min(1, Math.max(0.01, rnd)) * 255)},${Math.round(flag * 255)})`;

// ───────────── leaf outlines in leaf space: x from 0 (petiole) to 1 (tip), y = half width ─────────────

type Outline = [number, number][];

function outline(n: number, half: (s: number) => number, serr = 0, serrN = 0): Outline {
  const pts: Outline = [];
  for (let i = 0; i <= n; i++) {
    const s = i / n;
    const z = serr > 0 ? 1 + serr * Math.abs(Math.sin(s * serrN * Math.PI)) : 1;
    pts.push([s, half(s) * z]);
  }
  for (let i = n; i >= 0; i--) {
    const s = i / n;
    const z = serr > 0 ? 1 + serr * Math.abs(Math.sin(s * serrN * Math.PI + 0.7)) : 1;
    pts.push([s, -half(s) * z]);
  }
  return pts;
}

const SHAPES = {
  ovate: outline(18, (s) => 0.36 * Math.pow(Math.sin(Math.PI * Math.pow(s, 0.85)), 0.85)),
  obovate: outline(18, (s) => 0.3 * Math.pow(Math.sin(Math.PI * Math.pow(s, 1.35)), 0.8)),
  lanceolate: outline(16, (s) => 0.17 * Math.pow(Math.sin(Math.PI * Math.pow(s, 0.9)), 0.9)),
  beech: outline(20, (s) => 0.33 * Math.pow(Math.sin(Math.PI * Math.pow(s, 0.8)), 0.9), 0.05, 7),
  hornbeam: outline(22, (s) => 0.3 * Math.pow(Math.sin(Math.PI * Math.pow(s, 0.8)), 0.9), 0.08, 14),
  birch: outline(16, (s) => 0.4 * (s < 0.3 ? Math.pow(s / 0.3, 0.7) : Math.pow((1 - s) / 0.7, 1.15)), 0.1, 10),
  heart: ((): Outline => {
    const pts: Outline = [];
    for (let i = 0; i <= 40; i++) {
      const t = (i / 40) * TAU;
      // cardioid-like heart with a pointed tip at +x
      const x = 0.5 - 0.5 * Math.cos(t) * (1 - 0.25 * Math.cos(t)) + 0.0;
      const y = 0.42 * Math.sin(t) * (1 - 0.2 * Math.cos(t)) * (1 + 0.04 * Math.sin(t * 13));
      pts.push([x * 1.0, y]);
    }
    return pts;
  })(),
  oak: outline(40, (s) => 0.26 * Math.pow(Math.sin(Math.PI * Math.pow(s, 0.9)), 0.7) * (0.62 + 0.38 * Math.abs(Math.sin(s * 4.5 * Math.PI)))),
} as const;

/** Palmate lobed outline (maple, plane): radius as a function of the angle around the petiole point. */
function palmate(lobes: number, depth: number, sharp: number, spread: number): Outline {
  const pts: Outline = [[0, 0]];
  const n = 90;
  for (let i = 0; i <= n; i++) {
    const a = -spread + (2 * spread * i) / n;
    const l = Math.abs(Math.cos((a / spread) * (lobes / 2) * Math.PI));
    const r = (1 - depth) + depth * Math.pow(l, sharp);
    const teeth = 1 + 0.035 * Math.sin(i * 1.7);
    pts.push([Math.cos(a) * r * 0.55 * teeth + 0.08, Math.sin(a) * r * 0.55 * teeth]);
  }
  return pts;
}
const PALM = { plane: palmate(5, 0.38, 0.7, 2.5), maple: palmate(5, 0.55, 2.2, 2.45) };

function drawOutline(ctx: Ctx, o: Outline, x: number, y: number, ang: number, len: number, lum: number, rnd: number, midrib = true): void {
  const c = Math.cos(ang), s = Math.sin(ang);
  ctx.beginPath();
  for (let i = 0; i < o.length; i++) {
    const px = o[i][0] * len, py = o[i][1] * len;
    const X = x + px * c - py * s, Y = y + px * s + py * c;
    if (i === 0) ctx.moveTo(X, Y);
    else ctx.lineTo(X, Y);
  }
  ctx.closePath();
  ctx.fillStyle = rgb(lum, rnd, 0);
  ctx.fill();
  // the half facing away from the light a bit darker (folded leaf)
  ctx.save();
  ctx.clip();
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + c * len * 1.2, y + s * len * 1.2);
  ctx.lineTo(x + c * len * 1.2 - s * len, y + s * len * 1.2 + c * len);
  ctx.lineTo(x - s * len, y + c * len);
  ctx.closePath();
  ctx.fillStyle = rgb(lum * 0.84, rnd, 0);
  ctx.fill();
  if (midrib) {
    ctx.strokeStyle = rgb(lum * 1.15, rnd, 0);
    ctx.lineWidth = Math.max(1, len * 0.025);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + c * len * 0.95, y + s * len * 0.95);
    ctx.stroke();
  }
  ctx.restore();
}

/** Woody stem (B = 0.5, stays all year) or, with `leafRnd`, a petiole that falls with its leaf (B = 0). */
function stem(ctx: Ctx, pts: [number, number][], w0: number, w1: number, lum = 0.45, leafRnd = -1): void {
  for (let i = 0; i + 1 < pts.length; i++) {
    const t = i / Math.max(1, pts.length - 2);
    ctx.strokeStyle = leafRnd >= 0 ? rgb(lum * 1.1, leafRnd, 0) : rgb(lum, 0.5, 0.5);
    ctx.lineWidth = w0 + (w1 - w0) * t;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[i][0], pts[i][1]);
    ctx.lineTo(pts[i + 1][0], pts[i + 1][1]);
    ctx.stroke();
  }
}

/** A wavy twig polyline from (x0,y0) heading `ang` for `len`. */
function twigLine(rng: Rng, x0: number, y0: number, ang: number, len: number, n = 6, wig = 0.25): [number, number][] {
  const pts: [number, number][] = [[x0, y0]];
  let x = x0, y = y0, a = ang;
  for (let i = 0; i < n; i++) {
    a += rng.gauss() * wig * 0.5;
    x += Math.cos(a) * (len / n);
    y += Math.sin(a) * (len / n);
    pts.push([x, y]);
  }
  return pts;
}

// ───────────── cells ─────────────

interface CellPainter {
  (ctx: Ctx, S: number, rng: Rng): void;
}

/** Generic alternate-leaf cluster: main twig + side twigs, leaves along them. */
function cluster(opts: { shape: Outline; leafLen: number; perTwig: number; sides: number; lum?: number; petiole?: number; spread?: number; droop?: number }): CellPainter {
  return (ctx, S, rng) => {
    const lum0 = opts.lum ?? 0.62;
    const main = twigLine(rng, S * 0.5, 0, Math.PI / 2 + rng.gauss() * 0.08, S * 0.82, 7, 0.18);
    const twigs: [number, number][][] = [main];
    for (let k = 0; k < opts.sides; k++) {
      const i = 1 + Math.floor(((k + 0.5) / opts.sides) * (main.length - 3));
      const side = k % 2 === 0 ? 1 : -1;
      const p = main[i];
      twigs.push(twigLine(rng, p[0], p[1], Math.PI / 2 + side * (0.55 + rng.range(0, 0.35)), S * rng.range(0.28, 0.42), 5, 0.25));
    }
    twigs.forEach((t, ti) => stem(ctx, t, ti === 0 ? S * 0.018 : S * 0.011, S * 0.005));
    const leaves: (() => void)[] = [];
    twigs.forEach((t, ti) => {
      const n = ti === 0 ? opts.perTwig + 1 : opts.perTwig;
      for (let j = 0; j < n; j++) {
        const f = (j + 1) / (n + 0.3);
        const idx = Math.min(t.length - 2, Math.floor(f * (t.length - 1)));
        const a = t[idx], b = t[idx + 1];
        const lt = f * (t.length - 1) - idx;
        const x = a[0] + (b[0] - a[0]) * lt, y = a[1] + (b[1] - a[1]) * lt;
        const dir = Math.atan2(b[1] - a[1], b[0] - a[0]);
        const side = j % 2 === 0 ? 1 : -1;
        const ang = dir + side * (opts.spread ?? 0.9) * rng.range(0.7, 1.2) + (opts.droop ?? 0);
        const len = opts.leafLen * S * rng.range(0.78, 1.12) * (ti === 0 && j === n - 1 ? 1.05 : 1);
        const pet = (opts.petiole ?? 0.12) * len;
        const lum = lum0 * rng.range(0.82, 1.12);
        const rnd = rng.range(0.02, 0.98);
        leaves.push(() => {
          const px = x + Math.cos(ang) * pet, py = y + Math.sin(ang) * pet;
          if (pet > 1) stem(ctx, [[x, y], [px, py]], Math.max(1, S * 0.004), Math.max(1, S * 0.003), 0.55, rnd);
          drawOutline(ctx, opts.shape, px, py, ang, len, lum, rnd);
        });
      }
      // terminal leaf
      const e = t[t.length - 1], d = t[t.length - 2];
      const dir = Math.atan2(e[1] - d[1], e[0] - d[0]);
      const rnd = rng.range(0.02, 0.98);
      leaves.push(() => drawOutline(ctx, opts.shape, e[0], e[1], dir, opts.leafLen * S * 0.95, lum0, rnd));
    });
    // draw in random order so overlaps vary
    for (let i = leaves.length - 1; i > 0; i--) {
      const j = rng.int(i + 1);
      [leaves[i], leaves[j]] = [leaves[j], leaves[i]];
    }
    leaves.forEach((f) => f());
  };
}



const paintChestnut: CellPainter = (ctx, S, rng) => {
  const main = twigLine(rng, S * 0.5, 0, Math.PI / 2, S * 0.42, 4, 0.1);
  stem(ctx, main, S * 0.026, S * 0.016);
  const tip = main[main.length - 1];
  // two or three palmate compound leaves in opposite pairs + the terminal one
  const leafAt = (x: number, y: number, a: number, size: number) => {
    const pet = size * 0.42;
    const cx = x + Math.cos(a) * pet, cy = y + Math.sin(a) * pet;
    const n = 7;
    const rnd = rng.range(0.02, 0.98);
    stem(ctx, [[x, y], [cx, cy]], S * 0.008, S * 0.006, 0.55, rnd);
    for (let i = 0; i < n; i++) {
      const la = a + (i - (n - 1) / 2) * 0.48;
      const len = size * (1 - Math.abs(i - (n - 1) / 2) * 0.13);
      drawOutline(ctx, SHAPES.obovate, cx, cy, la, len, 0.58 * rng.range(0.9, 1.1), Math.min(0.98, Math.max(0.02, rnd + rng.gauss() * 0.05)), true);
    }
  };
  const mid = main[2];
  // side shoots, each ending in a pair of compound leaves
  for (const side of [-1, 1]) {
    const sh = twigLine(rng, main[1][0], main[1][1], Math.PI / 2 + side * 0.9, S * 0.3, 3, 0.15);
    stem(ctx, sh, S * 0.014, S * 0.01);
    const e = sh[sh.length - 1];
    leafAt(e[0], e[1], Math.PI / 2 + side * 1.2, S * 0.16);
    leafAt(e[0], e[1], Math.PI / 2 + side * 0.3, S * 0.15);
  }
  leafAt(mid[0], mid[1], Math.PI / 2 - 1.15, S * 0.18);
  leafAt(mid[0], mid[1], Math.PI / 2 + 1.15, S * 0.18);
  leafAt(tip[0], tip[1], Math.PI / 2 - 0.5, S * 0.17);
  leafAt(tip[0], tip[1], Math.PI / 2 + 0.5, S * 0.17);
  // blossom candles (B = 1): upright conical panicles of small florets at the shoot tips
  const candle = (cx: number, cy: number, h: number, w0: number) => {
    for (let i = 0; i < 110; i++) {
      const t = Math.pow(rng.next(), 0.8);
      const w = (1 - t) * w0 + S * 0.008;
      const x = cx + rng.gauss() * w * 0.5;
      const y = cy + t * h;
      ctx.fillStyle = rgb(0.72 + rng.next() * 0.28, rng.next(), 1);
      ctx.beginPath();
      ctx.arc(x, y, S * rng.range(0.012, 0.022), 0, TAU);
      ctx.fill();
    }
  };
  candle(tip[0], tip[1] + S * 0.02, S * 0.5, S * 0.11);
  candle(tip[0] - S * 0.3, tip[1] - S * 0.12, S * 0.36, S * 0.08);
};

const paintBirch: CellPainter = (ctx, S, rng) => {
  // pendulous: several thin hanging twigs fanning out, many small leaves
  for (let k = 0; k < 5; k++) {
    const t = twigLine(rng, S * (0.35 + 0.075 * k), 0, Math.PI / 2 + (k - 2) * 0.22, S * rng.range(0.75, 0.95), 8, 0.12);
    stem(ctx, t, S * 0.008, S * 0.003, 0.3);
    for (let j = 1; j < t.length; j++) {
      const p = t[j];
      for (const side of [-1, 1]) {
        if (rng.next() < 0.25) continue;
        const a = Math.PI / 2 + side * rng.range(0.5, 1.2);
        drawOutline(ctx, SHAPES.birch, p[0], p[1], a, S * rng.range(0.09, 0.13), 0.66 * rng.range(0.85, 1.1), rng.range(0.02, 0.98), false);
      }
    }
  }
};

const paintNeedles = (long: boolean): CellPainter => (ctx, S, rng) => {
  const main = twigLine(rng, S * 0.5, 0, Math.PI / 2, S * 0.9, 8, 0.12);
  const shoots: [number, number][][] = [main];
  for (let k = 0; k < (long ? 4 : 8); k++) {
    const p = main[1 + Math.floor((k / (long ? 4 : 8)) * (main.length - 2))];
    const side = k % 2 ? 1 : -1;
    shoots.push(twigLine(rng, p[0], p[1], Math.PI / 2 + side * rng.range(0.5, 0.9), S * rng.range(0.25, 0.4), 4, 0.1));
  }
  for (const sh of shoots) stem(ctx, sh, S * 0.012, S * 0.005, 0.35);
  for (const sh of shoots) {
    for (let j = 0; j + 1 < sh.length; j++) {
      const a = sh[j], b = sh[j + 1];
      const dir = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const steps = long ? 2 : 9;
      for (let q = 0; q < steps; q++) {
        const t = q / steps;
        const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
        const nNeedles = long ? 14 : 2;
        for (let n = 0; n < nNeedles; n++) {
          const side = long ? rng.gauss() * 0.9 : n % 2 ? 1 : -1;
          const ang = dir + (long ? side * 0.6 : side * rng.range(0.7, 1.2));
          const len = S * (long ? rng.range(0.1, 0.16) : rng.range(0.035, 0.055));
          ctx.strokeStyle = rgb(0.55 * rng.range(0.8, 1.15), rng.range(0.02, 0.98), 0);
          ctx.lineWidth = Math.max(1, S * (long ? 0.006 : 0.007));
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
          ctx.stroke();
        }
      }
    }
  }
};

const paintPinnate: CellPainter = (ctx, S, rng) => {
  const main = twigLine(rng, S * 0.5, 0, Math.PI / 2, S * 0.35, 3, 0.1);
  stem(ctx, main, S * 0.018, S * 0.012);
  const tip = main[main.length - 1];
  for (let k = 0; k < 5; k++) {
    const a = Math.PI / 2 + (k - 2) * 0.55 + rng.gauss() * 0.08;
    const rach = twigLine(rng, tip[0], tip[1], a, S * rng.range(0.4, 0.55), 6, 0.08);
    const rnd = rng.range(0.02, 0.98);
    stem(ctx, rach, S * 0.006, S * 0.003, 0.55, rnd);
    for (let j = 1; j < rach.length; j++) {
      const p = rach[j];
      const dir = Math.atan2(p[1] - rach[j - 1][1], p[0] - rach[j - 1][0]);
      for (const side of j === rach.length - 1 ? [0] : [-1, 1]) {
        drawOutline(ctx, SHAPES.lanceolate, p[0], p[1], dir + side * 1.15, S * rng.range(0.11, 0.14), 0.62 * rng.range(0.9, 1.1), Math.min(0.98, Math.max(0.02, rnd + rng.gauss() * 0.06)), false);
      }
    }
  }
};

const paintCherry: CellPainter = (ctx, S, rng) => {
  cluster({ shape: SHAPES.ovate, leafLen: 0.2, perTwig: 4, sides: 2, petiole: 0.2 })(ctx, S, rng);
  // flower clusters (B = 1): 5-petal flowers, lum = petal shading
  for (let k = 0; k < 9; k++) {
    const cx = S * rng.range(0.2, 0.8), cy = S * rng.range(0.2, 0.92);
    for (let f = 0; f < 4; f++) {
      const x = cx + rng.gauss() * S * 0.04, y = cy + rng.gauss() * S * 0.04;
      const r = S * rng.range(0.02, 0.028);
      const rot = rng.next() * TAU;
      for (let p = 0; p < 5; p++) {
        const a = rot + (p / 5) * TAU;
        ctx.fillStyle = rgb(0.8 + 0.2 * rng.next(), rng.next(), 1);
        ctx.beginPath();
        ctx.ellipse(x + Math.cos(a) * r * 0.8, y + Math.sin(a) * r * 0.8, r * 0.75, r * 0.55, a, 0, TAU);
        ctx.fill();
      }
    }
  }
};

/** Winter twig spray: fine branching twigs, all bark coloured (B = 0.5). */
const paintTwigs: CellPainter = (ctx, S, rng) => {
  const rec = (x: number, y: number, a: number, len: number, w: number, depth: number) => {
    const pts = twigLine(rng, x, y, a, len, 4, 0.3);
    stem(ctx, pts, w, w * 0.6, 0.35 + rng.next() * 0.2);
    if (depth <= 0) return;
    const n = depth > 2 ? 3 : 2;
    for (let i = 0; i < n; i++) {
      const p = pts[1 + Math.floor(((i + 1) / (n + 1)) * (pts.length - 2))];
      rec(p[0], p[1], a + (i % 2 ? 1 : -1) * rng.range(0.35, 0.8), len * rng.range(0.5, 0.7), w * 0.62, depth - 1);
    }
    const e = pts[pts.length - 1];
    rec(e[0], e[1], a + rng.gauss() * 0.2, len * 0.6, w * 0.7, depth - 1);
  };
  rec(S * 0.5, 0, Math.PI / 2, S * 0.36, S * 0.02, 4);
};

const paintLitter: CellPainter = (ctx, S, rng) => {
  const shapes = [SHAPES.ovate, SHAPES.heart, SHAPES.oak, PALM.maple, PALM.plane, SHAPES.beech, SHAPES.birch];
  for (let i = 0; i < 70; i++) {
    const o = shapes[rng.int(shapes.length)];
    const len = S * rng.range(0.07, 0.15);
    const x = S * 0.5 + rng.gauss() * S * 0.2, y = S * 0.5 + rng.gauss() * S * 0.2;
    if (Math.hypot(x - S / 2, y - S / 2) > S * 0.44) continue;
    drawOutline(ctx, o, x, y, rng.next() * TAU, len, 0.55 * rng.range(0.7, 1.15), rng.range(0.02, 0.98), true);
  }
};

const paintHedge: CellPainter = (ctx, S, rng) => {
  // dense privet / hornbeam surface: fills most of the card
  for (let i = 0; i < 420; i++) {
    const x = rng.next() * S, y = rng.next() * S;
    const e = Math.min(x, y, S - x, S - y) / S;
    if (e < 0.03 && rng.next() < 0.6) continue;
    drawOutline(ctx, i % 3 ? SHAPES.ovate : SHAPES.hornbeam, x, y, rng.next() * TAU, S * rng.range(0.05, 0.085), 0.58 * rng.range(0.7, 1.15), rng.range(0.02, 0.98), false);
  }
};

const paintFlowers: CellPainter = (ctx, S, rng) => {
  // bedding plants seen from above/side: leafy base + round flower heads (B = 1, G = colour pick)
  for (let i = 0; i < 90; i++) {
    const x = S * rng.range(0.05, 0.95), y = S * rng.range(0.0, 0.55);
    drawOutline(ctx, SHAPES.ovate, x, y, Math.PI / 2 + rng.gauss() * 0.7, S * rng.range(0.06, 0.12), 0.55 * rng.range(0.8, 1.1), rng.range(0.02, 0.98), false);
  }
  for (let i = 0; i < 45; i++) {
    const x = S * rng.range(0.06, 0.94), y = S * rng.range(0.25, 0.78);
    const r = S * rng.range(0.025, 0.045);
    const pick = rng.range(0.02, 0.98);
    for (let p = 0; p < 6; p++) {
      const a = (p / 6) * TAU + rng.next();
      ctx.fillStyle = rgb(0.75 + 0.25 * rng.next(), pick, 1);
      ctx.beginPath();
      ctx.ellipse(x + Math.cos(a) * r * 0.55, y + Math.sin(a) * r * 0.55, r * 0.55, r * 0.38, a, 0, TAU);
      ctx.fill();
    }
    ctx.fillStyle = rgb(0.35, pick, 1);
    ctx.beginPath();
    ctx.arc(x, y, r * 0.25, 0, TAU);
    ctx.fill();
  }
};

const PAINTERS: Record<number, CellPainter> = {
  [CELL.plane]: cluster({ shape: PALM.plane, leafLen: 0.25, perTwig: 3, sides: 4, petiole: 0.28, spread: 0.85 }),
  [CELL.chestnut]: paintChestnut,
  [CELL.lime]: cluster({ shape: SHAPES.heart, leafLen: 0.15, perTwig: 5, sides: 5, petiole: 0.3, spread: 1.1 }),
  [CELL.maple]: cluster({ shape: PALM.maple, leafLen: 0.22, perTwig: 3, sides: 5, petiole: 0.35, spread: 0.85 }),
  [CELL.beech]: cluster({ shape: SHAPES.beech, leafLen: 0.13, perTwig: 7, sides: 5, petiole: 0.06, spread: 1.0 }),
  [CELL.birch]: paintBirch,
  [CELL.hornbeam]: cluster({ shape: SHAPES.hornbeam, leafLen: 0.13, perTwig: 7, sides: 5, petiole: 0.06, spread: 1.0 }),
  [CELL.spruce]: paintNeedles(false),
  [CELL.pine]: paintNeedles(true),
  [CELL.pinnate]: paintPinnate,
  [CELL.oak]: cluster({ shape: SHAPES.oak, leafLen: 0.17, perTwig: 4, sides: 5, petiole: 0.03, spread: 0.8 }),
  [CELL.cherry]: paintCherry,
  [CELL.twigs]: paintTwigs,
  [CELL.litter]: paintLitter,
  [CELL.hedge]: paintHedge,
  [CELL.flowers]: paintFlowers,
};

/**
 * Canvas pixels are premultiplied 8-bit: partially transparent edge pixels come back with garbage data in RGB. Replace
 * the data of every texel below `solid` alpha by the average of solid neighbours (growing outwards), keeping alpha.
 */
function dilate(px: Uint8ClampedArray, w: number, h: number, passes: number, solid = 160): void {
  const done = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) done[i] = px[i * 4 + 3] >= solid ? 1 : 0;
  // frontier: non-solid texels with a solid 4-neighbour
  let frontier: number[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (done[i]) continue;
      if ((x > 0 && done[i - 1]) || (x < w - 1 && done[i + 1]) || (y > 0 && done[i - w]) || (y < h - 1 && done[i + w])) frontier.push(i);
    }
  }
  const DX = [1, -1, 0, 0, 1, 1, -1, -1], DY = [0, 0, 1, -1, 1, -1, 1, -1];
  for (let p = 0; p < passes && frontier.length; p++) {
    const filled: number[] = [];
    for (const i of frontier) {
      if (done[i]) continue;
      const x = i % w, y = (i / w) | 0;
      let r = 0, g = 0, b = 0, n = 0;
      for (let k = 0; k < 8; k++) {
        const xx = x + DX[k], yy = y + DY[k];
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = yy * w + xx;
        if (done[j] !== 1) continue;
        r += px[j * 4];
        g += px[j * 4 + 1];
        b += px[j * 4 + 2];
        n++;
      }
      if (!n) continue;
      px[i * 4] = r / n;
      px[i * 4 + 1] = g / n;
      px[i * 4 + 2] = b / n;
      filled.push(i);
    }
    const next: number[] = [];
    for (const i of filled) done[i] = 2;
    for (const i of filled) {
      done[i] = 1;
      const x = i % w, y = (i / w) | 0;
      if (x > 0 && !done[i - 1]) next.push(i - 1);
      if (x < w - 1 && !done[i + 1]) next.push(i + 1);
      if (y > 0 && !done[i - w]) next.push(i - w);
      if (y < h - 1 && !done[i + w]) next.push(i + w);
    }
    frontier = next;
  }
}

export interface LeafAtlas {
  texture: DataTexture;
  size: number;
}

export function createLeafAtlas(size: number, seed = 7): LeafAtlas {
  const C = size / 4;
  const { ctx } = makeCanvas(size, size);
  ctx.clearRect(0, 0, size, size);
  for (let cell = 0; cell < 16; cell++) {
    const cx = (cell % 4) * C, cy = Math.floor(cell / 4) * C;
    ctx.save();
    ctx.beginPath();
    ctx.rect(cx, cy, C, C);
    ctx.clip();
    ctx.translate(cx, cy);
    const p = PAINTERS[cell];
    if (p) p(ctx, C, new Rng(seed * 101 + cell * 7919));
    ctx.restore();
  }
  const img = ctx.getImageData(0, 0, size, size);
  dilate(img.data, size, size, 4);
  // flatten: rows as drawn (row 0 = v 0 within each cell row) — three's DataTexture is not flipped
  const tex = new DataTexture(new Uint8Array(img.data.buffer.slice(0)), size, size, RGBAFormat, UnsignedByteType);
  tex.colorSpace = NoColorSpace;
  tex.wrapS = tex.wrapT = ClampToEdgeWrapping;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.flipY = false;
  tex.needsUpdate = true;
  tex.name = 'vegetation leaf atlas';
  return { texture: tex, size };
}

// ───────────── bark ─────────────

function periodicNoise(period: number, seed: number): (x: number, y: number) => number {
  const lat = new Float32Array(period * period);
  const r = new Rng(seed);
  for (let i = 0; i < lat.length; i++) lat[i] = r.next();
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const fx = x - xi, fy = y - yi;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const m = (v: number) => ((v % period) + period) % period;
    const a = lat[m(yi) * period + m(xi)], b = lat[m(yi) * period + m(xi + 1)];
    const c = lat[m(yi + 1) * period + m(xi)], d = lat[m(yi + 1) * period + m(xi + 1)];
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  };
}

export function createBarkTexture(size: number): DataTexture {
  const data = new Uint8Array(size * size * 4);
  const n4 = periodicNoise(4, 11), n8 = periodicNoise(8, 12), n16 = periodicNoise(16, 13), n32 = periodicNoise(32, 14), n64 = periodicNoise(64, 15);
  const nX = periodicNoise(12, 21);
  // Voronoi seeds on a periodic 8 x 8 grid for plates
  const G = 7;
  const r = new Rng(31);
  const seeds: number[] = [];
  for (let i = 0; i < G * G; i++) seeds.push(r.next(), r.next(), r.next());
  // lenticels: horizontal dashes
  const lent = new Float32Array(size * size);
  for (let k = 0; k < size * 0.9; k++) {
    const x0 = r.next() * size, y0 = r.next() * size;
    const len = size * r.range(0.015, 0.05), th = Math.max(1, size * r.range(0.002, 0.005));
    for (let dx = -len; dx <= len; dx++) {
      for (let dy = -th; dy <= th; dy++) {
        const x = Math.floor(((x0 + dx) % size + size) % size), y = Math.floor(((y0 + dy) % size + size) % size);
        const f = 1 - Math.abs(dx / len);
        lent[y * size + x] = Math.max(lent[y * size + x], f);
      }
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      // fissures: vertically stretched ridges with a domain warp
      const warp = n8(u * 8, v * 8) * 0.6;
      const f = n16(u * 16 + warp * 2, v * 4) * 0.6 + n32(u * 32 + warp * 3, v * 8) * 0.3 + n64(u * 64, v * 16) * 0.1;
      const ridge = 1 - Math.abs(2 * f - 1);
      const fiss = Math.pow(Math.min(1, ridge * 1.25), 1.8) * (0.75 + 0.25 * n64(u * 64, v * 64));
      // smooth bark with lenticels and faint horizontal banding
      const band = n4(u * 4, v * 32) * 0.15;
      const smooth = Math.max(0, Math.min(1, 0.82 + band - 0.1 * n32(u * 32, v * 32) - lent[y * size + x] * 0.75 - Math.max(0, nX(u * 12, v * 6) - 0.72) * 2.2));
      // plates / mottled patches (Voronoi with cell value and dark borders)
      let d1 = 9, d2 = 9, val = 0;
      const gx = u * G, gy = v * G;
      const ix = Math.floor(gx), iy = Math.floor(gy);
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const cx = ix + ox, cy = iy + oy;
          const k = ((((cy % G) + G) % G) * G + (((cx % G) + G) % G)) * 3;
          const px = cx + seeds[k], py = cy + seeds[k + 1] * 0.8 + 0.1;
          const d = Math.hypot((px - gx) * 0.9, (py - gy) * 0.6);
          if (d < d1) {
            d2 = d1;
            d1 = d;
            val = seeds[k + 2];
          } else if (d < d2) d2 = d;
        }
      }
      const edge = Math.min(1, (d2 - d1) * 6);
      const plates = Math.max(0, Math.min(1, (0.25 + 0.75 * val) * (0.55 + 0.45 * edge) + (n32(u * 32, v * 32) - 0.5) * 0.15));
      const i = (y * size + x) * 4;
      data[i] = fiss * 255;
      data[i + 1] = smooth * 255;
      data[i + 2] = plates * 255;
      data[i + 3] = 255;
    }
  }
  const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  tex.colorSpace = NoColorSpace;
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  tex.name = 'vegetation bark';
  return tex;
}

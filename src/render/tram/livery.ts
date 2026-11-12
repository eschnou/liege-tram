/**
 * TEC Liège livery, drawn per fragment from a "livery coordinate" vertex attribute (see geom.ts):
 *   liv.x = zl   distance from the module's front end (cab: from the bumper tip), nose-first build frame
 *   liv.y = wRel surface distance from the centre line of the silver arch (cab nose only): < 0 on the front face,
 *                > 0 on the side; elsewhere a large positive number
 *   liv.z = sRel profile arc length minus the arc length of the roof-cap row (≥ 0 = roof edge / roof)
 *   liv.w = code = kind + 10·end + 100·right + 1000·mode + 10000·round(L·100)
 *             kind 0 plain, 1 cab, 2 long, 3 short; end = tram end of a cab (lamp ids); right = build-frame x > 0;
 *             mode 0 colour only, 1 nose skin (shader holes), 2 glass (keep side windows), 3 windscreen (keep
 *             screen), 4 inner lining (holes)
 * Height above rail comes from the object-space position (doors slide in z only).
 *
 * All shapes were read from photographs (docs/reference/photos, Commons side views "Rame Tramway Liège Ligne 1
 * Rue Bex"): the arch band, the trapezoid black mask with LED corner lines and headlight dots, the black cheek and
 * the sweeping silver waves of the cab module, the silver lower panels / roof fairings of the passenger modules,
 * the TEC / CAF lettering. TS twins of the window functions are used at build time to decide where glass is needed.
 */
import { Color } from 'three';

export const LIV = {
  /** half width of the silver arch band, m (surface distance) */
  HA: 0.12,
  /** corner radius where the arch legs meet the roof-cap row, m */
  RC: 0.45,
  /** height of the roof-cap row (top edge of the black front face) */
  capY: 3.588,
  // windscreen
  gGap: 0.035,
  gBot: 1.38,
  gTopS: -0.32,
  /** windscreen top edge height and its corner radius */
  gTopY: 3.2,
  gTopR: 0.24,
  // black mask (rounded trapezoid)
  mBot: 0.9,
  mSlant: 0.26,
  mR: 0.3,
  mGap: 0.035,
  // cab side glazing (zl, y)
  w1Rear: 1.37,
  w1Bot: 1.3,
  w1Top: 2.6,
  w2: [1.43, 1.74, 1.42, 2.47] as const,
  winR: 0.05,
  // cab side paint
  cheekY: 0.42,
  cheekR: 0.5,
  waveZ0: 3.85,
  lowEnd: 1.0,
  fairZ0: 3.5,
  fairY0: 3.43,
  fairY1: 2.98,
  roofEdge: -0.05,
  // passenger modules
  sideLow: 1.0,
  sideFair: 2.98,
  // lettering rects
  tecBig: [0.62, 1.82, 0.6, 1.04] as const, // zl0, zl1, y0, y1 (cab side)
  tecSmall: [0.36, 0.11, 1.075] as const, // width, height, centre y (front mask)
  caf: [0.2, 0.07, 0.56] as const, // width, height, centre y (front bumper)
  cafSide: [1.98, 2.22, 2.15] as const,
  fleetSide: [1.48, 1.72, 2.69] as const,
};

/** Nose geometry facts shared with the shell builder (nose-first frame, m from the bumper tip). */
export const NOSE = {
  /** z (from the tip) where the straight side wall is reached at every height: end of the nose region. */
  len: 2.55,
  /** cab door: opening centre and width */
  doorC: 3.37,
  /** cab rear wall (bulkhead) */
  bulkhead: 2.45,
};

export const LivMode = {
  Colour: 0,
  NoseSkin: 1,
  Glass: 2,
  Screen: 3,
  Lining: 4,
} as const;

export function livCode(kind: number, end: number, right: boolean, mode: number, L: number): number {
  return kind + 10 * end + 100 * (right ? 1 : 0) + 1000 * mode + 10000 * Math.round(L * 100);
}

/** Flip the 'right' digit of a packed code (mirroring a half shell). */
export function livMirror(code: number): number {
  if (code === 0) return 0;
  const right = Math.floor((code % 1000) / 100);
  return right ? code - 100 : code + 100;
}

/** Replace the mode digit. */
export function livWithMode(code: number, mode: number): number {
  const m = Math.floor((code % 10000) / 1000);
  return code + (mode - m) * 1000;
}

// ───────── TS twins of the shape functions (build-time classification) ─────────

export function sdCorner(qx: number, qy: number, r: number): number {
  qx += r;
  qy += r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}
function sdRound4(a: number, b: number, c: number, d: number, r: number): number {
  const A = Math.max(a + r, 0), B = Math.max(b + r, 0), C = Math.max(c + r, 0), D = Math.max(d + r, 0);
  return Math.sqrt(A * A + B * B + C * C + D * D) + Math.min(Math.max(Math.max(a, b), Math.max(c, d)) + r, 0) - r;
}
export function sdFace(wRel: number, sRel: number): number {
  return sdCorner(wRel, sRel, LIV.RC);
}
export function sdScreen(y: number, wRel: number, sRel: number): number {
  const f = sdFace(wRel, sRel);
  const top = sdCorner(f + LIV.HA + LIV.gGap, y - LIV.gTopY, LIV.gTopR);
  return sdRound4(top, LIV.gBot - y, sRel - LIV.gTopS, -9, 0.06);
}
export function sdSideWin(zl: number, y: number, wRel: number, sRel: number): number {
  const f = sdFace(wRel, sRel);
  const w1 = sdRound4(LIV.HA + 0.06 - f, zl - LIV.w1Rear, LIV.w1Bot - y, y - LIV.w1Top, LIV.winR);
  const [a, b, c, d] = LIV.w2;
  const w2 = sdRound4(a - zl, zl - b, c - y, y - d, LIV.winR);
  return Math.min(w1, w2);
}
export function sdMask(y: number, wRel: number): number {
  const e1 = wRel + LIV.HA + LIV.mGap + LIV.mSlant * (LIV.gBot - y);
  const e2 = LIV.mBot - y;
  return sdCorner(e1, e2, LIV.mR);
}

/** Headlight / marker dots along the outside of the mask's lower corner: [wRel, y, lampKind] (0 tail, 1 ind, 2 main, 3 head). */
export function lampDots(): [number, number, number][] {
  // walk the iso-line sdMask = off from the top of the mask downward / inward
  const off = 0.085;
  const pts: [number, number][] = [];
  for (let y = LIV.gBot - 0.05; y > LIV.mBot - off - 0.02; y -= 0.004) {
    // solve sdMask(y, w) = off for w in [-1.2, 0]
    let lo = -1.4, hi = 0.2;
    if (sdMask(y, lo) > off) continue;
    for (let k = 0; k < 40; k++) {
      const m = (lo + hi) / 2;
      if (sdMask(y, m) > off) hi = m;
      else lo = m;
    }
    pts.push([(lo + hi) / 2, y]);
  }
  const out: [number, number, number][] = [];
  const kinds = [0, 1, 2, 2, 3, 3, 3];
  let acc = 0, next = 0;
  for (let i = 0; i < pts.length && out.length < kinds.length; i++) {
    if (i > 0) acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (acc >= next) {
      out.push([pts[i][0], pts[i][1], kinds[out.length]]);
      next += out.length === 1 ? 0.075 : 0.05;
    }
  }
  return out;
}

// ───────── GLSL ─────────

const f = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : String(+x.toFixed(5)));
function linRGB(hex: number): string {
  const c = new Color().setHex(hex); // linear (ColorManagement converts sRGB hex → linear working space)
  return `vec3(${f(c.r)}, ${f(c.g)}, ${f(c.b)})`;
}

export const LIV_VERT_DECL = /* glsl */ `
attribute vec4 liv;
varying vec3 vLiv;
flat varying float vLivK;
`;
export const LIV_VERT = /* glsl */ `
vLiv = liv.xyz;
vLivK = liv.w;
`;

/** Shape functions + decoding (fragment). */
export function livFragDecl(): string {
  const L = LIV;
  const dots = lampDots();
  const dotsGl = dots.map(([w, y, k]) => `vec3(${f(w)}, ${f(y)}, ${f(k)})`).join(', ');
  return /* glsl */ `
varying vec3 vLiv;
flat varying float vLivK;
#define LIV_HA ${f(L.HA)}
#define LIV_RC ${f(L.RC)}
#define LIV_NDOTS ${dots.length}
const vec3 LIV_DOTS[${dots.length}] = vec3[${dots.length}](${dotsGl});
struct LivCode { float kind; float end; float right; float mode; float len; };
LivCode livDecode(float k) {
  LivCode c;
  k = floor(k + 0.5);
  c.len = floor(k / 10000.0) * 0.01;
  float r = k - floor(k / 10000.0) * 10000.0;
  c.mode = floor(r / 1000.0); r -= c.mode * 1000.0;
  c.right = floor(r / 100.0); r -= c.right * 100.0;
  c.end = floor(r / 10.0); r -= c.end * 10.0;
  c.kind = r;
  return c;
}
float livCorner(vec2 q, float r) { q += r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
float livRound4(float a, float b, float c, float d, float r) {
  vec4 q = max(vec4(a, b, c, d) + r, 0.0);
  return length(q) + min(max(max(a, b), max(c, d)) + r, 0.0) - r;
}
float livFace(vec3 l) { return livCorner(l.yz, LIV_RC); }
float livScreen(vec3 l, float y) {
  float top = livCorner(vec2(livFace(l) + LIV_HA + ${f(L.gGap)}, y - ${f(L.gTopY)}), ${f(L.gTopR)});
  return livRound4(top, ${f(L.gBot)} - y, l.z - (${f(L.gTopS)}), -9.0, 0.06);
}
float livSideWin(vec3 l, float y) {
  float fc = livFace(l);
  float w1 = livRound4(LIV_HA + 0.06 - fc, l.x - ${f(L.w1Rear)}, ${f(L.w1Bot)} - y, y - ${f(L.w1Top)}, ${f(L.winR)});
  float w2 = livRound4(${f(L.w2[0])} - l.x, l.x - ${f(L.w2[1])}, ${f(L.w2[2])} - y, y - ${f(L.w2[3])}, ${f(L.winR)});
  return min(w1, w2);
}
float livMask(float y, float wRel) {
  float e1 = wRel + LIV_HA + ${f(L.mGap)} + ${f(L.mSlant)} * (${f(L.gBot)} - y);
  return livCorner(vec2(e1, ${f(L.mBot)} - y), ${f(L.mR)});
}
#ifdef TRAM_LIVERY
vec4 livTex(vec4 rect, vec2 uv) {
  vec2 c = clamp(uv, 0.0, 1.0);
  vec4 t = texture2D(uLogo, mix(rect.xy, rect.zw, mix(vec2(0.015), vec2(0.985), c)));
  float m = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
  return t * m;
}
#endif
// 1 inside (d < 0), anti-aliased with the pixel footprint measured in uniform control flow (livPx, metres):
// fwidth() inside the lamp branches is undefined and produced sparkles along triangle edges.
float livPx = 0.002;
float livIn(float d) { return 1.0 - smoothstep(-livPx, livPx, d); }
/** Returns true if this fragment must be discarded for the given mode. */
bool livDiscard(LivCode c, vec3 l, float y) {
  if (c.kind != 1.0 || c.mode == 0.0) return false;
  if (c.mode == 1.0 || c.mode == 4.0) return livScreen(l, y) < 0.0 || livSideWin(l, y) < 0.0;
  if (c.mode == 2.0) return livSideWin(l, y) >= 0.0;
  if (c.mode == 3.0) return livScreen(l, y) >= 0.0;
  return false;
}
`;
}

/** Paint shading: sets diffuse colour, metalness, roughness and lamp emission. Needs uLogo, uLogoRects, uLamp. */
export function livPaintFrag(): string {
  const L = LIV;
  return /* glsl */ `
{
  livPx = 0.6 * max(max(fwidth(vObjPos.x), fwidth(vObjPos.y)), fwidth(vObjPos.z)) + 1e-5;
  LivCode lc = livDecode(vLivK);
  vec3 l = vLiv;
  float y = vObjPos.y;
  vec3 BLACK = ${linRGB(0x0f1114)};
  vec3 SILVER = ${linRGB(0xaab0b6)};
  vec3 SILVER_HI = ${linRGB(0xc3c7cb)};
  vec3 RUBBER = ${linRGB(0x2a2b2e)};
  float sv = 0.0;           // silver amount
  vec3 silverCol = SILVER;
  vec3 overCol = vec3(0.0); float overA = 0.0; // lettering on top
  vec3 emi = vec3(0.0);
  float dark = 0.0;         // rubber amount
  float grille = 0.0;       // louvre slats
  if (lc.kind == 1.0) {
    float fc = livFace(l);
    float face = livIn(fc + LIV_HA);
    float side = livIn(LIV_HA - fc);
    // arch band
    sv = livIn(abs(fc) - LIV_HA);
    // ── side ──
    float roofE = livIn(${f(L.roofEdge)} - l.z);
    float fu = clamp((l.x - ${f(L.fairZ0)}) / max(lc.len - ${f(L.fairZ0)}, 0.5), 0.0, 1.0);
    float yF = ${f(L.fairY1)} + ${f(L.fairY0 - L.fairY1)} * pow(1.0 - fu, 2.2);
    float fair = livIn(max(${f(L.fairZ0)} - l.x, yF - y));
    float wu = clamp((l.x - ${f(L.waveZ0)}) / max(lc.len - ${f(L.waveZ0)}, 0.5), 0.0, 1.0);
    float yLow = ${f(L.cheekY)} + ${f(L.lowEnd - L.cheekY)} * (0.5 * wu + 0.5 * wu * wu * (3.0 - 2.0 * wu));
    float cheek = livCorner(vec2(LIV_HA - fc, yLow - y), ${f(L.cheekR)});
    float low = livIn(-cheek);
    sv = max(sv, side * max(roofE, max(fair, low)));
    // ── front face ──
    float below = livIn(y - ${f(L.gBot)});
    float m = livMask(y, l.y);
    sv = max(sv, face * below * livIn(-m));
    // bumper detail: lighter upper band, two creases, rubber at the bottom
    float bump = livIn(fc - LIV_HA);
    silverCol = mix(SILVER, SILVER_HI, bump * livIn(y - ${f(L.mBot)}) * livIn(0.665 - y));
    float crease = bump * (livIn(abs(y - 0.665) - 0.005) + livIn(abs(y - 0.44) - 0.004));
    silverCol *= 1.0 - 0.55 * clamp(crease, 0.0, 1.0);
    dark = max(dark, livIn(y - 0.31));
    // cap grille (louvres) above the windscreen
    float gw = abs(l.y + uLivW.y);
    float gr = face * livIn(max(gw - 0.5, abs(l.z + 0.2) - 0.075));
    float slat = smoothstep(0.35, 0.45, fract((l.z + 0.2) / 0.028)) * smoothstep(0.95, 0.85, fract((l.z + 0.2) / 0.028));
    grille = gr * slat;
#ifdef TRAM_LAMP
    // LED corner lines + headlight dots (lamp ids: end*8 + k)
    if (face > 0.0 && y < ${f(L.gBot)} && l.y > -0.85) {
      float tramRight = abs(lc.right - lc.end);
      float base = lc.end * 8.0;
      float led = livIn(abs(m - 0.042) - 0.0075) * smoothstep(-0.85, -0.55, l.y) * livIn(-(${f(L.gBot)} - 0.015 - y));
      emi += uLamp[int(base + 2.0 + 0.5)] * led;
      silverCol = mix(silverCol, vec3(0.04), livIn(abs(m - 0.042) - 0.011) * smoothstep(-0.85, -0.55, l.y) * 0.8);
      for (int i = 0; i < LIV_NDOTS; i++) {
        vec3 d = LIV_DOTS[i];
        float r = length(vec2(l.y - d.x, y - d.y));
        float id = d.z == 0.0 ? 7.0 : d.z == 1.0 ? 3.0 + tramRight : d.z == 2.0 ? 5.0 + tramRight : tramRight;
        float inD = livIn(r - 0.017);
        float ring = livIn(r - 0.024);
        silverCol = mix(silverCol, vec3(0.03), ring);
        emi += uLamp[int(base + id + 0.5)] * inD;
        silverCol = mix(silverCol, vec3(0.35), inD * 0.6);
      }
    }
#endif
    // lettering (sampled unconditionally so the texture derivatives stay continuous at the rect edges)
    {
      float xs = lc.right > 0.5 ? 1.0 : -1.0;
      // big TEC on the cheek: always reads left-to-right for the viewer
      vec4 r = vec4(${f(L.tecBig[0])}, ${f(L.tecBig[1])}, ${f(L.tecBig[2])}, ${f(L.tecBig[3])});
      vec2 uv = vec2((l.x - r.x) / (r.y - r.x), (y - r.z) / (r.w - r.z));
      if (xs > 0.0) uv.x = 1.0 - uv.x;
      vec4 t = livTex(uLogoTec, uv) * side;
      overCol = t.rgb; overA = t.a;
      // small TEC on the mask, CAF on the bumper (lateral coordinate from the centre line)
      float wc = l.y + uLivW.x;
      vec3 ts = vec3(${f(L.tecSmall[0])}, ${f(L.tecSmall[1])}, ${f(L.tecSmall[2])});
      t = livTex(uLogoTec, vec2(0.5 - xs * wc / ts.x, (y - ts.z) / ts.y + 0.5)) * face;
      overCol = mix(overCol, t.rgb, t.a); overA = max(overA, t.a);
      vec3 cf = vec3(${f(L.caf[0])}, ${f(L.caf[1])}, ${f(L.caf[2])});
      t = livTex(uLogoCaf, vec2(0.5 - xs * wc / cf.x, (y - cf.z) / cf.y + 0.5)) * face;
      overCol = mix(overCol, silverCol * 0.55, t.a); overA = max(overA, t.a * 0.85);
      vec3 cs = vec3(${f(L.cafSide[0])}, ${f(L.cafSide[1])}, ${f(L.cafSide[2])});
      uv = vec2((l.x - cs.x) / (cs.y - cs.x), (y - cs.z) / 0.06 + 0.5);
      if (xs > 0.0) uv.x = 1.0 - uv.x;
      t = livTex(uLogoCaf, uv) * side;
      overCol = mix(overCol, vec3(0.8), t.a); overA = max(overA, t.a);
      vec3 fs = vec3(${f(L.fleetSide[0])}, ${f(L.fleetSide[1])}, ${f(L.fleetSide[2])});
      uv = vec2((l.x - fs.x) / (fs.y - fs.x), (y - fs.z) / 0.055 + 0.5);
      if (xs > 0.0) uv.x = 1.0 - uv.x;
      t = livTex(uLogoFleet, uv) * side;
      overCol = mix(overCol, vec3(0.8), t.a); overA = max(overA, t.a);
    }
  } else if (lc.kind >= 2.0) {
    sv = max(livIn(y - ${f(L.sideLow)}), livIn(${f(L.sideFair)} - y));
    if (lc.kind == 3.0 && y > ${f(L.sideFair)} + 0.06) {
      // slatted roof fairing of the short bogie modules: light diagonal stripes
      float st = fract((l.x * 0.85 + y * 0.9) / 0.24);
      silverCol = mix(SILVER, SILVER_HI * 1.18, smoothstep(0.62, 0.66, st) * smoothstep(0.98, 0.94, st));
    }
    // lower panel seam
    silverCol *= 1.0 - 0.4 * livIn(abs(y - 0.6) - 0.003);
  }
  vec3 col = mix(BLACK, silverCol, sv);
  col = mix(col, RUBBER, dark);
  col = mix(col, ${linRGB(0x55585d)}, grille);
  col = mix(col, overCol, overA);
  diffuseColor.rgb = col;
  livSilver = sv * (1.0 - overA) * (1.0 - dark);
  livEmissive = emi;
  if (!gl_FrontFacing) { diffuseColor.rgb = vec3(0.01); livSilver = 0.0; }

}
`;
}

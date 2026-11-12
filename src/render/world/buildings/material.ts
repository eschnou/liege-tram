/**
 * One uber-material for every building surface (one draw call per mesh): MeshStandardMaterial patched with
 * procedural materials selected per vertex (aM.x), so there are no textures to tile and nothing repeats.
 *
 *   walls      brick (stretcher bond, per-brick tone, burnt headers, mortar), blue limestone and cream ashlar, render,
 *              concrete panels, curtain-wall glass, ribbed cladding, white boards — plus ageing: soot under sills,
 *              rain streaks, splash zone, large-scale mottling, mismatched repairs.
 *   windows    painted on shell walls from a per-wall grid (aW/aW2) with frames, T-transoms, sills; glass is shaded by
 *              interior mapping (a room box behind each window: walls, floor, ceiling, furniture, depth falloff) with
 *              curtains / blinds, lit at night per window from `uWindowsLit` (colour/intensity variation, TV flicker,
 *              offices dark late at night). Shop windows: deep lit interiors.
 *   roofs      slate, clay tiles, zinc standing seam, bitumen/gravel, copper.
 *   details    paint, iron, metal, shop signs (text atlas, illuminated at dusk), striped awnings.
 *
 * Emissive levels follow docs/ARCHITECTURE.md: windows ≈ 1.2, signs 2-6, all driven by shared sky uniforms.
 * SHELL variant: vertices flagged REPLACE are collapsed when their tile's near façade is shown (uTileState).
 * CHEAP variant (quest): no interior mapping, no bump.
 */
import { DataTexture, MeshStandardMaterial, RedFormat, UnsignedByteType, type Texture, type WebGLProgramParametersWithUniforms } from 'three';
import type { SkyEnvironment } from '../../env/index.ts';
import { FRAMES } from './style.ts';

export function createTileStateTexture(): DataTexture {
  const t = new DataTexture(new Uint8Array(64 * 64), 64, 64, RedFormat, UnsignedByteType);
  t.needsUpdate = true;
  return t;
}

const frameCols = FRAMES.map((c) => `vec3(${c.map((v) => Math.pow(v, 2.2).toFixed(4)).join(',')})`).join(',');

const VERT_PARS = /* glsl */ `
attribute vec2 aUv;
attribute vec4 aCol;
attribute vec4 aM;
attribute vec4 aW;
attribute vec4 aW2;
varying vec2 vUv2;
varying vec4 vCol;
varying vec4 vM;
varying vec4 vW;
varying vec4 vW2;
varying vec3 vWPos;
varying vec3 vWNrm;
#ifdef SHELL
attribute float aTile;
uniform sampler2D uTileState;
#endif
`;

const VERT_MAIN = /* glsl */ `
vUv2 = aUv; vCol = aCol; vM = aM; vW = aW; vW2 = aW2;
vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
vWNrm = normalize(mat3(modelMatrix) * objectNormal);
#ifdef SHELL
{
  int fl = int(aM.z + 0.5);
  if ((fl & 1) != 0) {
    ivec2 tc = ivec2(int(mod(aTile, 64.0)), int(floor(aTile / 64.0)));
    if (texelFetch(uTileState, tc, 0).r > 0.5) gl_Position = vec4(0.0, 0.0, -2.0, 1.0);
  }
}
#endif
`;

const FRAG_PARS = /* glsl */ `
varying vec2 vUv2;
varying vec4 vCol;
varying vec4 vM;
varying vec4 vW;
varying vec4 vW2;
varying vec3 vWPos;
varying vec3 vWNrm;
uniform float uBTime;
uniform float uWindowsLit;
uniform float uNight;
uniform float uStreetLights;
uniform vec3 uAmbient;
uniform sampler2D uSignAtlas;
const vec3 FRAME_COLS[8] = vec3[8](${frameCols});

vec3 bAlbedo; float bRough; float bMetal; float bHeight; float bBump; vec3 bEmit;

float bh21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float bh11(float x) { return bh21(vec2(x, x * 0.37 + 1.7)); }
float bnoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(bh21(i), bh21(i + vec2(1, 0)), u.x), mix(bh21(i + vec2(0, 1)), bh21(i + vec2(1, 1)), u.x), u.y);
}
float bfbm(vec2 p) { return bnoise(p) * 0.5 + bnoise(p * 2.03 + 5.1) * 0.3 + bnoise(p * 4.11 + 1.3) * 0.2; }
vec3 bLin(vec3 c) { return c * c * (0.3 + 0.7 * c); }

// running-bond blocks: returns (mask 0 joint..1 block, block hash); size = block+joint, joint fraction j
vec2 bBlocks(vec2 uv, vec2 size, vec2 j, float offset, float seed) {
  vec2 b = uv / size;
  float row = floor(b.y);
  b.x += fract(row * offset);
  vec2 id = vec2(floor(b.x), row);
  vec2 f = fract(b);
  vec2 fw = fwidth(b) + 1e-4;
  float mx = smoothstep(j.x - fw.x, j.x + fw.x, f.x);
  float my = smoothstep(j.y - fw.y, j.y + fw.y, f.y);
  float far = smoothstep(0.25, 0.7, max(fw.x, fw.y));
  return vec2(mix(mx * my, 1.0 - (j.x + j.y) * 0.6, far), bh21(id + seed));
}

// ───────────── interior mapping ─────────────
// wp: point on the glass in window space (m, origin bottom-left), wsz window size, room (w, h, d), sill: floor→window bottom.
vec3 bInterior(vec2 wp, vec2 wsz, vec3 room, float sill, float id, float kind) {
  float lit = 0.0;
  float occ = kind > 1.5 ? 1.0 : (kind > 0.5 ? clamp(uWindowsLit * (1.15 - 0.85 * uNight), 0.0, 1.0) : uWindowsLit);
  lit = step(bh11(id * 1.31 + 0.7), occ);
  vec3 lc = vec3(1.0, 0.72, 0.45);
  float lsel = bh11(id * 3.7);
  if (kind > 0.5) lc = vec3(0.86, 0.93, 1.0);
  else if (lsel > 0.75) lc = vec3(1.0, 0.88, 0.72);
  else if (lsel > 0.65) lc = vec3(0.85, 0.9, 1.0);
  float inten = 1.2 * (0.55 + 0.9 * bh11(id * 5.3));
  vec3 wall = bLin(vec3(0.75, 0.72, 0.66) + 0.18 * (vec3(bh11(id), bh11(id + 1.0), bh11(id + 2.0)) - 0.5));
  vec3 col;
  float shade = 1.0;
  vec3 radiance;
#ifdef CHEAP
  col = wall * 0.6;
  shade = 0.8;
#else
  vec3 N = normalize(vWNrm);
  vec3 T = normalize(vec3(N.z, 0.0, -N.x));
  vec3 V = normalize(vWPos - cameraPosition);
  vec3 d = vec3(dot(V, T), V.y, dot(V, N));
  d.z = min(d.z, -0.05);
  float x0 = -(room.x - wsz.x) * 0.5, x1 = wsz.x + (room.x - wsz.x) * 0.5;
  float y0 = -sill, y1 = room.y - sill;
  float tx = ((d.x > 0.0 ? x1 : x0) - wp.x) / (abs(d.x) > 1e-4 ? d.x : 1e-4);
  float ty = ((d.y > 0.0 ? y1 : y0) - wp.y) / (abs(d.y) > 1e-4 ? d.y : 1e-4);
  float tz = room.z / -d.z;
  float t = min(min(abs(tx), abs(ty)), tz);
  vec3 h = vec3(wp, 0.0) + d * t;
  float depth = -h.z / room.z;
  if (t == tz) {
    col = wall;
    // furniture silhouettes on the back wall
    float fx = (h.x - x0) / room.x;
    float fy = h.y - y0;
    float furn = step(bh11(id + 9.0), 0.7) * step(fy, 0.6 + 1.2 * bh11(id + 4.0)) * step(abs(fx - bh11(id + 3.0)), 0.18 + 0.15 * bh11(id + 6.0));
    col = mix(col, bLin(vec3(0.25, 0.2, 0.17)) * (0.6 + bh11(id + 8.0)), furn);
    float pic = step(abs(fx - 0.5 + 0.2 * (bh11(id + 2.0) - 0.5)), 0.12) * step(abs(fy - 1.6), 0.25) * step(0.5, bh11(id + 12.0));
    col = mix(col, bLin(vec3(0.3, 0.35, 0.4)) * 1.4, pic);
    if (kind > 0.5) col = mix(col, vec3(0.08), step(abs(fy - 0.75), 0.04)); // desks
  } else if (t == abs(tx)) {
    col = wall * 0.82;
  } else if (d.y > 0.0) {
    col = vec3(0.8);
    if (kind > 0.5) col = mix(col, vec3(1.0), step(0.7, fract(h.z * 0.6)) * step(0.3, fract(h.x * 0.5)));
  } else {
    col = kind > 0.5 ? vec3(0.18, 0.18, 0.2) : bLin(vec3(0.42, 0.3, 0.2)) * (0.7 + 0.3 * bnoise(h.xz * vec2(8.0, 1.0)));
  }
  shade = mix(1.0, 0.45, clamp(depth, 0.0, 1.0));
#endif
  float day = 0.9 * (1.0 - uNight);
  radiance = col * shade * uAmbient * (0.3 + 0.35 * day);
  if (lit > 0.5) {
    vec3 L = lc * inten;
    float tv = step(0.96, bh11(id * 7.1)) * (kind < 0.5 ? 1.0 : 0.0);
    if (tv > 0.5) L = vec3(0.35, 0.45, 1.0) * (0.5 + 0.5 * sin(uBTime * (5.0 + 6.0 * bh11(id)) + sin(uBTime * 13.0)));
    radiance += col * L * shade;
  }
  // curtains and blinds (just behind the glass, no parallax)
  float ct = floor(bh11(id * 2.3 + 0.1) * 6.0);
  vec2 q = wp / wsz;
  float cov = 0.0;
  vec3 cc = bLin(vec3(0.9, 0.88, 0.82));
  if (kind > 0.5) {
    float drop = bh11(id + 21.0);
    cov = step(1.0 - drop * 0.8, q.y) * (0.75 + 0.25 * step(0.5, fract(wp.y * 14.0)));
    cc = bLin(vec3(0.75, 0.75, 0.72));
  } else if (ct < 1.0) {
    cov = 0.72 * step(q.y, 0.92); // net curtain
  } else if (ct < 2.0) {
    cov = step(abs(q.x - 0.5), 0.5) * step(0.32, abs(q.x - 0.5)) * 0.97; // side drapes
    cc = bLin(mix(vec3(0.62, 0.58, 0.52), vec3(bh11(id + 30.0), bh11(id + 31.0), bh11(id + 32.0)), 0.3));
  } else if (ct < 3.0) {
    cov = step(1.0 - bh11(id + 40.0) * 0.9, q.y) * 0.97; // roller blind
    cc = bLin(vec3(0.85, 0.8, 0.68));
  } else if (ct < 4.0) {
    cov = max(0.65 * step(q.y, 0.95), step(0.34, abs(q.x - 0.5)) * 0.97);
  }
  vec3 curt = cc * uAmbient * (0.25 + 0.3 * day) + (lit > 0.5 ? cc * lc * inten * 0.7 : vec3(0.0));
  return mix(radiance, curt, cov);
}

vec3 bShop(vec2 wp, vec2 wsz, float depthM, float id, float kind) {
  // kind: 0 generic, 1 food & drink (warm, tables), 2 retail (racks, mannequins), 3 vacant (whitewashed), 4 office/bank (frosted film)
  float open = step(bh11(id + 0.3), 0.88);
  float lit = max(1.0 - uNight, uStreetLights * step(bh11(id + 1.7), 0.7 + 0.25 * (1.0 - uNight))) * open;
  vec3 lc = kind > 0.5 && kind < 1.5 ? vec3(1.0, 0.7, 0.42) : vec3(1.0, 0.92, 0.8);
  vec3 hue = vec3(bh11(id + 11.0), bh11(id + 12.0), bh11(id + 13.0));
  vec3 col;
  float occl = 1.0;
#ifdef CHEAP
  col = bLin(vec3(0.55, 0.52, 0.48));
#else
  vec3 N = normalize(vWNrm);
  vec3 T = normalize(vec3(N.z, 0.0, -N.x));
  vec3 V = normalize(vWPos - cameraPosition);
  vec3 d = vec3(dot(V, T), V.y, dot(V, N));
  d.z = min(d.z, -0.05);
  float ceilY = wsz.y + 0.4, floorY = -0.42;
  float tz = depthM / -d.z;
  float ty = ((d.y > 0.0 ? ceilY : floorY) - wp.y) / (abs(d.y) > 1e-4 ? d.y : 1e-4);
  float t = min(abs(ty), tz);
  vec3 h = vec3(wp, 0.0) + d * t;
  float fd = clamp(-h.z / depthM, 0.0, 1.0);
  vec3 wallC = bLin(mix(vec3(0.85, 0.83, 0.79), 0.4 + 0.5 * hue, 0.25));
  if (t == tz) {
    col = wallC;
    float y = h.y - floorY;
    if (kind > 4.5) {
      // boutique: plain wall, framed pictures, spot-lit
      col = wallC * (0.9 + 0.2 * step(0.5, fract(h.x * 0.25)));
      col = mix(col, bLin(0.3 + 0.5 * hue), step(abs(fract(h.x * 0.4) - 0.5), 0.15) * step(abs(y - 1.9), 0.35) * 0.8);
    } else if (kind > 1.5 && kind < 2.5) {
      // shelving with muted goods
      float shelf = step(0.9, fract(y * 1.8));
      float cell = floor(h.x * 4.0);
      vec3 goods = bLin(mix(vec3(0.45, 0.43, 0.4), vec3(bh11(cell + id), bh11(cell + id + 3.0), bh11(cell + id + 7.0)), 0.28)) * (0.6 + 0.4 * bnoise(vec2(h.x * 12.0, floor(y * 1.8))));
      col = mix(col, goods, step(0.3, bnoise(vec2(h.x * 5.0, floor(y * 1.8) + id))) * step(y, 2.3) * step(0.5, y));
      col *= 1.0 - 0.6 * shelf * step(y, 2.4);
    } else if (kind > 0.5 && kind < 1.5) {
      // bar counter / bottles / blackboard
      col = mix(col, bLin(vec3(0.35, 0.22, 0.14)), step(y, 1.1));
      col = mix(col, bLin(vec3(0.2, 0.3, 0.2) + 0.3 * hue) * 0.6, step(1.5, y) * step(y, 2.1) * step(0.6, bnoise(vec2(h.x * 9.0, 2.0))));
    }
  } else if (d.y > 0.0) {
    col = vec3(0.8);
    col += step(0.85, fract(h.z * 0.9)) * step(0.5, fract(h.x * 0.6)) * 3.0 * lit; // ceiling lights
  } else {
    col = bLin(vec3(0.55, 0.52, 0.48)) * (0.85 + 0.15 * step(0.5, fract(h.x * 1.6 + floor(h.z * 1.6) * 0.5)));
    if (kind > 0.5 && kind < 1.5) col = bLin(vec3(0.42, 0.3, 0.2));
  }
  col *= mix(1.0, 0.55, fd);
  // silhouettes standing in the room (racks, tables, mannequins), parallax at a fixed depth
  float sd = depthM * (0.3 + 0.25 * bh11(id + 21.0));
  float ts = sd / -d.z;
  vec2 sp = wp + d.xy * ts;
  if (ts < t) {
    float occ = 0.0;
    if (kind > 0.5 && kind < 1.5) occ = step(abs(fract(sp.x / 1.6) - 0.5), 0.28) * step(abs(sp.y - 0.35), 0.4) * step(fract(sp.x / 1.6) , 2.0);
    else if (kind > 4.5) {
      // garment rails (muted hanging clothes) and mannequins
      float g = step(abs(fract(sp.x / 2.2) - 0.5), 0.36) * step(abs(sp.y - 0.75), 0.42) * (0.55 + 0.45 * step(0.35, fract(sp.x * 9.0)));
      float mq = step(abs(fract(sp.x / 3.1 + 0.3) - 0.5), 0.035) * step(-0.3, sp.y) * step(sp.y, 1.4);
      occ = min(1.0, g + mq);
      col = mix(col, bLin(mix(vec3(0.35, 0.33, 0.31), vec3(bh11(floor(sp.x * 9.0) + id), bh11(floor(sp.x * 9.0) + id + 2.0), bh11(floor(sp.x * 9.0) + id + 4.0)), 0.35)) * 0.9, g);
      occ = mq;
    }
    else if (kind > 1.5 && kind < 2.5) occ = step(abs(fract(sp.x / 1.3 + bh11(id)) - 0.5), 0.07) * step(sp.y, 1.45) * step(-0.4, sp.y) + step(abs(fract(sp.x / 2.1) - 0.5), 0.25) * step(abs(sp.y - 0.1), 0.45);
    else occ = step(abs(fract(sp.x / 2.4) - 0.5), 0.3) * step(abs(sp.y - 0.2), 0.35);
    occ = min(occ, 1.0);
    col = mix(col, bLin(vec3(0.18, 0.16, 0.15) + 0.25 * hue) * 0.7, occ);
  }
#endif
  vec3 rad = col * (uAmbient * 0.12 + lc * (0.35 + 2.2 * uNight) * lit);
  // window dressing: posters / opening-hours stickers / frosted band
  vec2 q = wp / wsz;
  float poster = step(abs(q.x - 0.15 - 0.6 * bh11(id + 5.0)), 0.08) * step(abs(q.y - 0.55), 0.13) * step(0.55, bh11(id + 6.0));
  vec3 pc = bLin(vec3(0.85, 0.82, 0.75) * (0.6 + 0.4 * hue));
  rad = mix(rad, pc * (uAmbient * 0.35 + lc * 0.6 * lit), poster);
  if (kind > 3.5) {
    float film = step(q.y, 0.55) * step(0.08, q.y);
    rad = mix(rad, bLin(vec3(0.8, 0.82, 0.83)) * (uAmbient * 0.4 + lc * 0.4 * lit), film * 0.85);
  }
  if (kind > 2.5 && kind < 3.5) {
    vec3 ww = bLin(vec3(0.86, 0.86, 0.83)) * (0.8 + 0.2 * bnoise(wp * vec2(2.0, 6.0)));
    rad = ww * uAmbient * 0.55;
  }
  return rad;
}

void bWallMat(int mat, vec2 uv, vec3 base, float seed) {
  float age = vCol.a;
  bRough = 0.85; bMetal = 0.0; bHeight = 0.5; bBump = 0.0;
  vec3 c = base;
  if (mat == 0) { // brick
    vec2 bb = bBlocks(uv, vec2(0.23, 0.075), vec2(0.045, 0.14), 0.5, seed);
    vec3 bc = base * (0.78 + 0.42 * bb.y);
    bc.r *= 0.94 + 0.12 * bh11(bb.y * 7.0);
    bc *= mix(1.0, 0.55, step(0.93, bh11(bb.y * 13.0)));
    float rpatch = smoothstep(0.66, 0.7, bfbm(uv * 0.35 + seed));
    bc *= mix(vec3(1.0), vec3(1.12, 1.0, 0.92), rpatch);
    vec3 mortar = mix(vec3(0.33, 0.32, 0.3), base, 0.25);
    c = mix(mortar, bc, bb.x);
    bHeight = bb.x; bBump = 1.6; bRough = 0.9;
  } else if (mat == 1) { // blue limestone (petit granit): fine-grained, ashlar courses
    vec2 bb = bBlocks(uv, vec2(0.95, 0.42), vec2(0.005, 0.01), 0.37, seed);
    float sp = bnoise(uv * 90.0);
    c = base * (0.93 + 0.12 * bb.y) * (0.94 + 0.1 * bnoise(uv * 5.0));
    c += smoothstep(0.82, 0.95, sp) * 0.03 * (1.0 - smoothstep(0.003, 0.01, length(fwidth(uv))));
    c = mix(c * 0.82, c, bb.x);
    bHeight = bb.x; bBump = 0.5; bRough = 0.72;
  } else if (mat == 2) { // cream limestone ashlar
    vec2 bb = bBlocks(uv, vec2(0.9, 0.38), vec2(0.006, 0.014), 0.43, seed);
    c = base * (0.93 + 0.1 * bb.y) * (0.9 + 0.14 * bfbm(uv * 1.7));
    c = mix(c * 0.82, c, bb.x);
    bHeight = bb.x; bBump = 0.5; bRough = 0.82;
  } else if (mat == 3) { // render / painted brick
    c = base * (0.93 + 0.08 * bfbm(uv * 1.3 + seed)) * (0.97 + 0.03 * bnoise(uv * 40.0));
    bRough = 0.88;
    // painted brick sometimes shows its coursing
    if (bh11(seed) > 0.55) { vec2 bb = bBlocks(uv, vec2(0.23, 0.075), vec2(0.04, 0.13), 0.5, seed); c *= 0.94 + 0.06 * bb.x; bHeight = bb.x; bBump = 0.6; }
  } else if (mat == 4) { // concrete panels
    vec2 pn = bBlocks(uv, vec2(3.6, 2.85), vec2(0.006, 0.008), 0.0, seed);
    c = base * (0.88 + 0.12 * pn.y) * (0.86 + 0.18 * bfbm(uv * 2.1 + seed));
    c *= 0.97 + 0.03 * step(0.5, fract(uv.y * 6.5));
    c = mix(c * 0.6, c, pn.x);
    bHeight = pn.x; bBump = 0.6; bRough = 0.9;
  } else if (mat == 5) { // curtain wall spandrel glass
    c = base * 0.35;
    bRough = 0.12; bMetal = 0.5;
  } else if (mat == 6) { // ribbed cladding
    float rib = abs(fract(uv.x / 0.26) - 0.5) * 2.0;
    bHeight = smoothstep(0.3, 0.5, rib);
    c = base * (0.9 + 0.1 * bHeight);
    bBump = 3.0; bRough = 0.5; bMetal = 0.35;
  } else if (mat == 7) { // white boards
    vec2 bb = bBlocks(uv, vec2(1.8, 0.24), vec2(0.004, 0.04), 0.31, seed);
    c = base * (0.95 + 0.05 * bb.y);
    c = mix(c * 0.75, c, bb.x);
    bHeight = bb.x; bBump = 0.5; bRough = 0.6;
  }
  bAlbedo = c;
}

void bRoofMat(int mat, vec2 uv, vec3 base, float seed) {
  bRough = 0.8; bMetal = 0.0; bHeight = 0.5; bBump = 0.0;
  vec3 c = base;
  if (mat == 16) { // slate
    vec2 b = uv / vec2(0.3, 0.19);
    float row = floor(b.y);
    b.x += fract(row * 0.5);
    vec2 f = fract(b);
    float id = bh21(vec2(floor(b.x), row) + seed);
    vec2 fw = fwidth(b);
    float far = smoothstep(0.3, 0.8, max(fw.x, fw.y));
    float edge = smoothstep(0.0, 0.08 + fw.y, f.y) * smoothstep(0.0, 0.04 + fw.x, f.x);
    c = base * (0.8 + 0.4 * id) * mix(0.75 + 0.25 * f.y, 1.0, far);
    c = mix(c * 0.55, c, mix(edge, 0.9, far));
    c *= 0.85 + 0.25 * bfbm(uv * 0.4 + seed); // moss / weathering
    bHeight = f.y * edge; bBump = 1.2; bRough = 0.5 + 0.2 * id;
  } else if (mat == 17) { // clay tiles
    vec2 b = uv / vec2(0.21, 0.32);
    float row = floor(b.y);
    vec2 f = fract(b);
    float id = bh21(vec2(floor(b.x), row) + seed);
    float wave = 0.5 + 0.5 * cos(f.x * 6.2832);
    c = base * (0.82 + 0.3 * id) * (0.75 + 0.25 * wave) * mix(0.8, 1.0, f.y);
    c *= 0.85 + 0.25 * bfbm(uv * 0.5 + seed);
    bHeight = wave * 0.6 + f.y * 0.4; bBump = 1.5; bRough = 0.75;
  } else if (mat == 18) { // zinc standing seam
    float s = abs(fract(uv.x / 0.45) - 0.5) * 2.0;
    float seam = smoothstep(0.93, 0.98, s);
    c = base * (0.92 + 0.12 * bnoise(uv * vec2(0.5, 3.0) + seed)) * (1.0 + 0.15 * seam);
    bHeight = seam; bBump = 1.0; bRough = 0.45; bMetal = 0.45;
  } else if (mat == 19) { // bitumen / gravel
    c = base * (0.75 + 0.35 * bfbm(uv * 0.8 + seed)) * (0.9 + 0.2 * bnoise(uv * 30.0));
    bRough = 0.95;
  } else if (mat == 20) { // copper
    c = base * (0.85 + 0.3 * bfbm(uv * 1.5 + seed));
    bRough = 0.6; bMetal = 0.1;
  }
  bAlbedo = c;
}

// painted window grid; returns true when the fragment is glass (bEmit set) or frame
bool bPaintWindows(vec2 uv, float seed, int flags, inout vec3 col) {
  float storeyH = vW.x / 50.0, groundH = vW.y / 25.0, bayW = max(0.5, vW.z / 25.0), winW = vW.w / 50.0;
  float winH = vW2.x / 50.0, sillH = vW2.y / 50.0, floors = vW2.z;
  int wk = int(vW2.w + 0.5) & 7;
  int fi = int(vW2.w + 0.5) >> 3;
  vec3 frameC = FRAME_COLS[fi];
  float bay = floor(uv.x / bayW);
  float lx = uv.x - (bay + 0.5) * bayW;
  bool shopGF = (flags & 4) != 0;
  float office = float((flags & 8) != 0);
  vec2 fw = fwidth(uv) + 1e-4;
  if (uv.y < groundH) {
    if (uv.y < 0.0) return false;
    if (shopGF) {
      float pw = bayW * 0.5 - 0.22;
      float top = groundH - 0.75;
      if (uv.y > top + 0.08 && uv.y < groundH - 0.12) { col = bLin(vec3(0.12 + 0.3 * bh11(seed), 0.12 + 0.2 * bh11(seed + 1.0), 0.14 + 0.2 * bh11(seed + 2.0))); bRough = 0.5; bBump = 0.0; return true; }
      if (abs(lx) < pw && uv.y > 0.45 && uv.y < top) {
        vec2 wp = vec2(lx + pw, uv.y - 0.45);
        float id = bay * 7.31 + seed * 3.1 + floor(vWPos.x * 0.1) + floor(vWPos.z * 0.1) * 3.0;
        float fr = step(min(min(wp.x, 2.0 * pw - wp.x), min(wp.y, top - 0.45 - wp.y)), 0.06);
        if (fr > 0.5) { col = bLin(vec3(0.15)); bRough = 0.4; bMetal = 0.5; bBump = 0.0; return true; }
        bEmit += bShop(wp, vec2(2.0 * pw, top - 0.45), 6.0, id, 0.0);
        col = vec3(0.01); bRough = 0.06; bMetal = 0.0; bBump = 0.0;
        return true;
      }
      return false;
    }
    // residential ground floor: windows on a raised sill
    float gs = max(0.9, groundH - winH - 0.45);
    if (abs(lx) < winW * 0.5 && uv.y > gs && uv.y < gs + winH && wk == 0) {
      vec2 wp = vec2(lx + winW * 0.5, uv.y - gs);
      float id = bay * 3.17 + seed * 11.0 - 5.0 + floor(vWPos.x * 0.2) * 1.3 + floor(vWPos.z * 0.2);
      float fr = step(min(min(wp.x, winW - wp.x), min(wp.y, winH - wp.y)), 0.07);
      fr = max(fr, step(abs(wp.x - winW * 0.5), 0.03) * step(wp.y, winH * 0.72));
      fr = max(fr, step(abs(wp.y - winH * 0.72), 0.03));
      if (fr > 0.5) { col = frameC; bRough = 0.45; bBump = 0.0; return true; }
      bEmit += bInterior(wp, vec2(winW, winH), vec3(bayW, groundH, 4.5), gs, id, office);
      col = vec3(0.012); bRough = 0.07; bBump = 0.0;
      return true;
    }
    return false;
  }
  float fl = floor((uv.y - groundH) / storeyH);
  if (fl >= floors) return false;
  float ly = uv.y - groundH - fl * storeyH;
  float id = bay * 3.17 + fl * 17.3 + seed * 11.0 + floor(vWPos.x * 0.2) * 1.3 + floor(vWPos.z * 0.2);
  vec2 wsz = vec2(winW, winH);
  float x0 = -winW * 0.5;
  float sill = sillH;
  if (wk == 1) { wsz.x = bayW - 0.06; x0 = -wsz.x * 0.5; }
  if (wk == 2) { wsz = vec2(bayW - 0.05, storeyH - 0.12); x0 = -wsz.x * 0.5; sill = 0.06; }
  vec2 wp = vec2(lx - x0, ly - sill);
  bool inside = wp.x > 0.0 && wp.x < wsz.x && wp.y > 0.0 && wp.y < wsz.y;
  if (wk == 4) { // arched (churches)
    vec2 c = vec2(wsz.x * 0.5, wsz.y - wsz.x * 0.5);
    inside = wp.x > 0.0 && wp.x < wsz.x && wp.y > 0.0 && (wp.y < c.y || length(wp - c) < wsz.x * 0.5);
  }
  if (!inside) {
    // stone sill under punched windows
    if (wk == 0 && abs(lx) < winW * 0.5 + 0.06 && ly > sill - 0.09 && ly < sill) { col = bLin(vec3(0.5, 0.52, 0.54)) * 1.1; bBump = 0.0; return true; }
    return false;
  }
  if (wk == 2) {
    float sp = step(wp.y, 0.85);
    float mul = step(min(wp.x, wsz.x - wp.x), 0.04);
    if (mul > 0.5) { col = frameC; bRough = 0.35; bMetal = 0.6; bBump = 0.0; return true; }
    if (sp > 0.5) { col = col * 0.45; bRough = 0.1; bMetal = 0.4; bBump = 0.0; return true; }
    bEmit += bInterior(wp - vec2(0.0, 0.85), wsz - vec2(0.0, 0.85), vec3(bayW, storeyH, 7.0), 0.9, id, 1.0);
    col = vec3(0.02, 0.025, 0.03); bRough = 0.05; bMetal = 0.0; bBump = 0.0;
    return true;
  }
  float fwid = wk == 1 ? 0.05 : 0.07;
  float aa = max(fw.x, fw.y) * 0.75;
  float dEdge = min(min(wp.x, wsz.x - wp.x), min(wp.y, wsz.y - wp.y));
  float fr = 1.0 - smoothstep(fwid - aa, fwid + aa, dEdge);
  if (wk == 0) {
    fr = max(fr, (1.0 - smoothstep(0.03 - aa, 0.03 + aa, abs(wp.x - wsz.x * 0.5))) * step(wp.y, wsz.y * 0.72));
    fr = max(fr, 1.0 - smoothstep(0.03 - aa, 0.03 + aa, abs(wp.y - wsz.y * 0.72)));
  } else if (wk == 1) {
    fr = max(fr, 1.0 - smoothstep(0.025 - aa, 0.025 + aa, abs(fract(wp.x / 1.2) - 0.5) * 1.2));
  }
  // when a window covers only a few pixels the frames blend into an average (no moire)
  fr = mix(fr, 0.3, smoothstep(0.08, 0.25, aa));
  vec3 em = bInterior(wp, wsz, vec3(wk == 1 ? 3.0 : bayW, storeyH, 4.0 + 2.0 * bh11(id + 3.0)), sill, id, office);
  // recess shadow along the top of the opening
  float rs = 1.0 - 0.5 * smoothstep(0.18, 0.0, wsz.y - wp.y);
  bEmit += em * mix(1.0, rs, 0.5) * (1.0 - fr);
  col = mix(vec3(0.012) * rs, frameC, fr);
  bRough = mix(0.07, 0.45, fr); bMetal = 0.0; bBump = 0.0;
  return true;
}

void bAgeing(vec2 uv, float seed, int flags) {
  float age = vCol.a;
  vec3 c = bAlbedo;
  c *= 0.86 + 0.26 * bfbm(vWPos.xz * 0.12 + vWPos.y * 0.07 + seed);
  float splash = (1.0 - smoothstep(0.0, 0.8, uv.y)) * age;
  c = mix(c, c * vec3(0.62, 0.66, 0.6), splash);
  float streak = smoothstep(0.55, 0.95, bnoise(vec2(uv.x * 5.0 + seed * 10.0, uv.y * 0.22))) * age;
  c *= 1.0 - 0.28 * streak;
  // soot below window sills (needs the window grid)
  float storeyH = vW.x / 50.0, groundH = vW.y / 25.0, bayW = max(0.5, vW.z / 25.0), winW = vW.w / 50.0;
  float sillH = vW2.y / 50.0, floors = vW2.z;
  if (storeyH > 0.5 && uv.y > groundH) {
    float fl = floor((uv.y - groundH) / storeyH);
    float ly = uv.y - groundH - fl * storeyH;
    float lx = uv.x - (floor(uv.x / bayW) + 0.5) * bayW;
    float below = sillH - ly;
    if (fl <= floors && below > 0.0 && abs(lx) < winW * 0.5 + 0.08) {
      float s = exp(-below * 1.4) * (0.5 + 0.5 * bnoise(vec2(lx * 9.0, uv.y * 2.0)));
      s *= smoothstep(winW * 0.5 + 0.08, winW * 0.3, abs(lx));
      c *= 1.0 - 0.45 * s * age;
    }
    // grime collecting under the eaves
    float topY = groundH + floors * storeyH;
    c *= 1.0 - 0.25 * age * smoothstep(topY - 2.0, topY + 1.0, uv.y);
  }
  bAlbedo = c;
}

vec3 bPerturb(vec3 surf_pos, vec3 surf_norm, vec2 dHdxy, float faceDirection) {
  vec3 vSigmaX = dFdx(surf_pos);
  vec3 vSigmaY = dFdy(surf_pos);
  vec3 R1 = cross(vSigmaY, surf_norm);
  vec3 R2 = cross(surf_norm, vSigmaX);
  float fDet = dot(vSigmaX, R1) * faceDirection;
  vec3 vGrad = sign(fDet) * (dHdxy.x * R1 + dHdxy.y * R2);
  return normalize(abs(fDet) * surf_norm - vGrad);
}

void bSurface() {
  int mat = int(vM.x + 0.5);
  float seed = vM.y / 255.0 * 7.13;
  int flags = int(vM.z + 0.5);
  vec2 uv = vUv2;
  vec3 base = bLin(vCol.rgb);
  bEmit = vec3(0.0);
  bRough = 0.8; bMetal = 0.0; bHeight = 0.5; bBump = 0.0;
  bAlbedo = base;
  if (mat < 16) {
    bWallMat(mat, uv, base, seed);
    if ((flags & 16) == 0) bAgeing(uv, seed, flags);
    if ((flags & 2) != 0) {
      vec3 c = bAlbedo;
      if (bPaintWindows(uv, seed, flags, c)) bAlbedo = c;
    }
    // street lighting spilling on the lower façade at night
    bEmit += bAlbedo * uStreetLights * vec3(1.0, 0.8, 0.6) * 0.07 * (1.0 - smoothstep(1.0, 9.0, uv.y));
  } else if (mat < 32) {
    bRoofMat(mat, uv, base, seed);
  } else if (mat == 32) { // paint
    bAlbedo = base * (0.94 + 0.08 * bnoise(uv * 3.0 + seed));
    bRough = 0.5;
    bEmit += bAlbedo * uStreetLights * vec3(1.0, 0.8, 0.6) * 0.06;
  } else if (mat == 33) { // iron
    bAlbedo = vec3(0.025, 0.026, 0.028); bRough = 0.45; bMetal = 0.7;
  } else if (mat == 34) { // window glass (near LOD)
    vec2 wsz = vec2(vW.x, vW.y) / 50.0;
    float id = vM.w * 1.37 + seed * 31.0 + floor(vWPos.y * 0.3) * 7.0;
    float pattern = vW2.x;
    vec2 wp = clamp(uv, vec2(0.0), wsz);
    vec3 frameC = FRAME_COLS[int(vW2.z + 0.5) & 7];
    float mw = 0.035;
    float fr = 0.0;
    if (pattern > 0.5 && pattern < 2.5) fr = step(abs(wp.x - wsz.x * 0.5), mw) * (pattern > 1.5 ? step(wp.y, wsz.y * 0.72) : 1.0);
    if (pattern > 1.5 && pattern < 2.5) fr = max(fr, step(abs(wp.y - wsz.y * 0.72), mw));
    if (pattern > 2.5 && pattern < 3.5) fr = max(step(abs(fract(wp.x / (wsz.x / 2.0) + 0.5) - 0.5) * wsz.x / 2.0, mw * 0.7), step(abs(fract(wp.y / (wsz.y / 3.0) + 0.5) - 0.5) * wsz.y / 3.0, mw * 0.7));
    if (pattern > 3.5) fr = step(abs(fract(wp.x / 1.25 + 0.5) - 0.5) * 1.25, mw);
    if (fr > 0.5) { bAlbedo = frameC; bRough = 0.45; }
    else {
      bEmit += bInterior(wp, wsz, vec3(max(wsz.x + 1.0, 3.0), vW.w / 25.0 + 0.01, 4.0 + 2.5 * bh11(id)), vW2.y / 50.0, id, vW2.w);
      bAlbedo = vec3(0.012); bRough = 0.05;
    }
  } else if (mat == 35) { // shop window
    vec2 wsz = vec2(vW.x / 25.0, vW.y / 50.0);
    float id = vM.w * 1.71 + seed * 13.0;
    bEmit += bShop(clamp(uv, vec2(0.0), wsz), wsz, max(2.0, vW.z / 25.0), id, vW2.x);
    bAlbedo = vec3(0.01); bRough = 0.05;
  } else if (mat == 36) { // sign text
    float msk = texture2D(uSignAtlas, uv).r;
    vec3 tc = bLin(vW.rgb / 255.0);
    bAlbedo = mix(base, tc, msk);
    bRough = 0.4;
    if ((flags & 32) != 0) bEmit += tc * msk * 3.0 * uStreetLights + base * 0.6 * uStreetLights * (1.0 - msk) * step(0.5, vW2.x);
  } else if (mat == 37) { // awning canvas
    float st = step(0.5, fract(uv.x / 0.32)) * step(0.5, vW2.x);
    bAlbedo = mix(base, bLin(vW.rgb / 255.0), st) * (0.9 + 0.1 * bnoise(uv * 4.0));
    bRough = 0.9;
  } else if (mat == 38) { // metal
    bAlbedo = base; bRough = 0.4; bMetal = 0.6;
  }
}
`;

export interface BuildingMaterialOptions {
  shell: boolean;
  cheap: boolean;
  tileState: Texture;
  signAtlas: Texture;
}

export function createBuildingMaterial(sky: SkyEnvironment, o: BuildingMaterialOptions): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0 });
  const u = sky.uniforms;
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, {
      uBTime: u.uTime, uWindowsLit: u.uWindowsLit, uNight: u.uNight, uStreetLights: u.uStreetLights, uAmbient: u.uAmbient,
      uSignAtlas: { value: o.signAtlas }, uTileState: { value: o.tileState },
    });
    const defs = `${o.shell ? '#define SHELL\n' : ''}${o.cheap ? '#define CHEAP\n' : ''}`;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${defs}${VERT_PARS}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${VERT_MAIN}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${defs}${FRAG_PARS}`)
      .replace('#include <color_fragment>', '#include <color_fragment>\nbSurface();\ndiffuseColor.rgb = bAlbedo;')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = bRough;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = bMetal;')
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>\n${o.cheap ? '' : 'if (bBump > 0.0) { float bfade = 1.0 - smoothstep(25.0, 70.0, length(vViewPosition)); vec2 dh = vec2(dFdx(bHeight), dFdy(bHeight)) * bBump * 0.012 * bfade; normal = bPerturb(-vViewPosition, normal, dh, faceDirection); }'}`,
      )
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += bEmit;');
  };
  m.customProgramCacheKey = () => `liege-buildings-${o.shell ? 's' : 'd'}${o.cheap ? 'c' : ''}`;
  sky.applyWetness(m, { porosity: 0.55, puddles: false, snow: true });
  return m;
}

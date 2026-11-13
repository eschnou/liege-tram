/**
 * Near-LOD street façades (storey scale), generated per street-front wall of detailed buildings:
 *  wall with real openings · reveals · frames · glass (interior mapped, T-transoms) · stone sills, flat / keystone /
 *  segmental lintels, surrounds · plinth · string courses · wooden or stone cornice with modillions · downpipe ·
 *  balconies with wrought-iron railings, balconnets, ribbon balconies of 1960s slabs, bow windows ·
 *  doors with steps and transoms · shopfronts (stall riser, mullions, door, fascia with the real shop name from the
 *  text atlas, awnings, pharmacy crosses, Jupiler blade signs, lit interiors) · dormers on the front roof slope.
 * The wall outline is the shell's (same bottom and roof profile) so the swap is seamless.
 */
import { FL, MAT, Mesher, frameFromNormal, type WallFrame } from './mesh.ts';
import type { Edge, Prepared } from './prep.ts';
import { evalH } from './roof.ts';
import { wallFrame, wallGrid, wallTop, type WallGrid } from './shell.ts';
import type { SignAtlas } from './signs.ts';
import type { GroundItem } from '../../../world/schema.ts';
import { FRAMES, rng, surveyColour, type Style } from './style.ts';

export interface FacadeContext {
  atlas: SignAtlas;
  /** Quest: fewer small parts. */
  lite: boolean;
  heightAt(x: number, z: number): number;
}

interface Opening {
  u0: number;
  u1: number;
  y0: number;
  y1: number;
  kind: 'win' | 'french' | 'door' | 'shop' | 'lobby' | 'garage';
  bay: number;
  floor: number;
  /** Leaf colour of a surveyed door / garage. */
  col?: number[];
  /** Surveyed shop unit. */
  unit?: ShopUnit;
}

interface ShopUnit {
  look: ShopLook;
  name?: string;
}

const hexc = (h: number): number[] => [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];

interface ShopLook {
  bg: number[];
  text: number[];
  awning: number[] | null;
  stripes: boolean;
  kind: number; // 0 generic, 1 warm (food/drink), 2 bright retail, 3 vacant, 4 office/bank
  blade: 'none' | 'pharmacy' | 'jupiler';
  lit: boolean;
}

function shopLook(use: string | undefined, r: () => number): ShopLook {
  const u = use ?? '';
  const pickc = (a: number[]) => hexc(a[Math.floor(r() * a.length)]);
  const dark = [0x1f3a2c, 0x4a1c1c, 0x1c2433, 0x111111, 0x3a2a1e, 0x2e2e33];
  const light = [0xf2efe6, 0xe8e2d0, 0xffffff];
  const gold = [0xd9b45a, 0xeadfc0, 0xffffff];
  if (/vacant/.test(u)) return { bg: [0.92, 0.92, 0.9], text: [0.75, 0.1, 0.1], awning: null, stripes: false, kind: 3, blade: 'none', lit: false };
  if (/pharmacy/.test(u)) return { bg: [0.95, 0.96, 0.95], text: [0.05, 0.55, 0.25], awning: null, stripes: false, kind: 2, blade: 'pharmacy', lit: true };
  if (/restaurant|cafe|bar|pub|ice_cream|biergarten/.test(u)) {
    const aw = r() < 0.65 ? pickc([0x5a1a1a, 0x1f3a2c, 0x7a1f1f, 0x222222, 0x2a3550, 0x8a6a2a]) : null;
    return { bg: pickc(dark), text: pickc(gold), awning: aw, stripes: aw !== null && r() < 0.3, kind: 1, blade: /bar|pub|cafe/.test(u) && r() < 0.6 ? 'jupiler' : 'none', lit: r() < 0.8 };
  }
  if (/fast_food/.test(u)) return { bg: pickc([0xb81d1d, 0x1d1d1d, 0xd9a21b, 0x0f5a2e]), text: pickc([0xffffff, 0xffd84a]), awning: r() < 0.3 ? hexc(0xb81d1d) : null, stripes: false, kind: 1, blade: 'none', lit: true };
  if (/bakery|pastry|chocolate|confectionery|butcher|deli|greengrocer/.test(u)) {
    const aw = r() < 0.6 ? pickc([0x6b3b22, 0x8a1f1f, 0x1f3a2c, 0x2a3550]) : null;
    return { bg: pickc([0x6b3b22, 0xf2efe6, 0x1f3a2c, 0x3a2a1e]), text: pickc(gold), awning: aw, stripes: aw !== null && r() < 0.5, kind: 1, blade: 'none', lit: r() < 0.6 };
  }
  if (/bank|insurance|financial|estate_agent|travel_agency|office|coworking|company/.test(u)) return { bg: pickc([0x1c2a4a, 0xf2efe6, 0x0f4a6a, 0x222222]), text: pickc([0xffffff, 0x1c2a4a, 0xf2c200]), awning: null, stripes: false, kind: 4, blade: 'none', lit: r() < 0.7 };
  if (/clothes|shoes|jewelry|beauty|boutique|bag|cosmetics|perfumery|optician|hairdresser/.test(u)) {
    const inv = r() < 0.5;
    return { bg: inv ? pickc(light) : pickc([0x111111, 0x2e2e33, 0x3a2a1e]), text: inv ? hexc(0x111111) : pickc(light), awning: r() < 0.2 ? hexc(0x222222) : null, stripes: false, kind: /clothes|shoes|boutique|bag/.test(u) ? 5 : 2, blade: 'none', lit: r() < 0.7 };
  }
  return { bg: pickc([...dark, ...light, 0x7a1f1f, 0x0f5a2e]), text: pickc([0xffffff, 0xf2c200, 0x111111]), awning: r() < 0.25 ? pickc([0x2a3550, 0x7a1f1f, 0x1f3a2c]) : null, stripes: r() < 0.3, kind: 2, blade: 'none', lit: r() < 0.6 };
}

/** A shop as it was seen: trade drives the interior and the defaults, observed colours replace the random ones. */
function surveyedShop(it: GroundItem, r: () => number): ShopUnit {
  const look = shopLook(it.trade ? `shop=${it.trade}` : undefined, r);
  look.bg = surveyColour(it.fascia) ?? look.bg;
  look.text = surveyColour(it.text) ?? look.text;
  look.awning = surveyColour(it.awning);
  if (!look.awning) look.stripes = false;
  return { look, name: it.name };
}

export function emitFacades(m: Mesher, p: Prepared, fc: FacadeContext): void {
  for (let i = 0; i < p.edges.length; i++) {
    const e = p.edges[i];
    const g = wallGrid(p, e, i);
    if (!(g.flags & FL.REPLACE)) continue;
    emitFront(m, p, e, i, g, fc);
  }
}

function emitFront(m: Mesher, p: Prepared, e: Edge, ei: number, g: WallGrid, fc: FacadeContext): void {
  const s = p.style;
  const r = rng(p.seed * 31 + ei * 977 + 5);
  const { f } = wallFrame(e);
  const L = e.len;
  const top = wallTop(p, e);
  const bottom = p.gMin;
  const y0 = p.gStreet;
  const seed = p.seed;
  const lite = fc.lite;
  const topAt = (u: number): number => {
    for (let i = 0; i + 2 < top.length; i += 2) {
      if (u <= top[i + 2] + 1e-6) {
        const t = (u - top[i]) / Math.max(1e-6, top[i + 2] - top[i]);
        return top[i + 1] + (top[i + 3] - top[i + 1]) * Math.min(1, Math.max(0, t));
      }
    }
    return top[top.length - 1];
  };
  const eaveFront = Math.abs(top[1] - p.eavesY) < 0.05 && Math.abs(top[top.length - 1] - p.eavesY) < 0.05 && top.length === 4;
  const groundAt = (u: number): number => {
    const x = m.fx(f, u, 0.3), z = m.fz(f, u, 0.3);
    return Math.min(y0 + 0.8, Math.max(bottom + 0.15, fc.heightAt(x, z)));
  };
  const ground = Math.max(bottom + 0.15, groundAt(L / 2));
  const yFloor = y0; // storeys are counted from the street level
  const H = p.eavesY - yFloor;
  const floors = g.floors;
  const bayW = g.bayW;
  const nb = g.nb;
  const fam = s.family;
  const wk = g.winKind;
  const wallFlags = (g.flags & ~(FL.REPLACE | FL.WINDOWS | FL.SHOPGF)) & 255;
  const wh = (bay: number, fl: number) => (bay * 7 + fl * 13 + ei * 29 + (seed & 63)) & 255;

  // ── pens
  const penWall = () => m.colorArr(s.wall, s.age).mat(s.wallMat, seed, wallFlags, 0).win(...g.w).win2(...g.w2);
  const penTrim = () => m.colorArr(s.trim, s.age * 0.7).mat(s.trimMat, seed, 0, 0).win(0, 0, 0, 0).win2(0, 0, 0, 0);
  const penPlinth = () => m.colorArr(s.plinth, 0.8).mat(s.plinthMat, seed, 0, 0).win(0, 0, 0, 0).win2(0, 0, 0, 0);
  const penPaint = (c: number[], age = 0.4) => m.colorArr(c, age).mat(MAT.PAINT, seed, 0, 0).win(0, 0, 0, 0).win2(0, 0, 0, 0);
  const penIron = () => m.color(0.1, 0.1, 0.1, 0).mat(MAT.IRON, seed, 0, 0).win(0, 0, 0, 0).win2(0, 0, 0, 0);
  const penMetal = (c: number[]) => m.colorArr(c, 0).mat(MAT.METAL, seed, 0, 0).win(0, 0, 0, 0).win2(0, 0, 0, 0);
  const frameCol = s.frame;

  // ── layout
  const openings: Opening[] = [];
  let shop = (g.flags & FL.SHOPGF) !== 0 && L > 2.6;
  const groundH = Math.min(s.groundH, H - 1.2);
  // surveyed ground floor of this very wall (same edge, same length), else the generic layouts below
  const sv = p.b.facade;
  const items = sv?.ground?.length && sv.edge === ei && Math.abs(sv.len - L) < 1.5 ? sv.ground : null;
  let glazTop = ground + 2.6;
  let fasciaTop = yFloor + groundH - 0.12;
  const pier = L > 4 ? 0.35 + r() * 0.25 : 0.2;
  const lobby = !items && !shop && (fam === 'slab' || fam === 'office') && L > 4;
  if (items) {
    shop = items.some((it) => it.type === 'shop');
    if (shop) {
      glazTop = Math.max(ground + 2.3, Math.min(yFloor + groundH - 0.85, ground + 3.6));
      fasciaTop = Math.max(glazTop + 0.45, Math.min(fasciaTop, glazTop + 0.95));
    }
    let tot = 0;
    for (const it of items) tot += Math.max(0.05, it.w);
    let acc = 0, unit = 0;
    for (const it of items) {
      const a = (acc / tot) * L;
      acc += Math.max(0.05, it.w);
      const b = (acc / tot) * L;
      const c = (a + b) / 2, wd = b - a;
      const gd = groundAt(c);
      const headMax = yFloor + groundH - 0.35;
      if (it.type === 'shop') {
        if (wd > 1.2) openings.push({ u0: Math.max(a + 0.18, 0.2), u1: Math.min(b - 0.18, L - 0.2), y0: ground, y1: glazTop, kind: 'shop', bay: unit++, floor: -1, unit: surveyedShop(it, r) });
      } else if (it.type === 'door') {
        const dw = Math.min(1.25, wd - 0.25);
        const dh = Math.min(2.6, headMax - gd);
        if (dw > 0.7 && dh > 1.9) openings.push({ u0: c - dw / 2, u1: c + dw / 2, y0: gd, y1: gd + dh, kind: 'door', bay: 0, floor: -1, col: surveyColour(it.colour) ?? undefined });
      } else if (it.type === 'garage') {
        const gw = Math.min(3.4, wd - 0.3);
        const gh = Math.min(3.0, headMax - gd);
        if (gw > 1.6 && gh > 1.9) openings.push({ u0: c - gw / 2, u1: c + gw / 2, y0: gd + 0.02, y1: gd + gh, kind: 'garage', bay: 0, floor: -1, col: surveyColour(it.colour) ?? undefined });
      } else if (it.type === 'window') {
        const n = Math.max(1, Math.round(wd / bayW));
        const gs = Math.max(0.9, groundH - s.winH - 0.45);
        for (let k = 0; k < n; k++) {
          const cc = a + ((k + 0.5) * wd) / n;
          const w = Math.min(s.winW, wd / n - 0.35);
          const yb = yFloor + gs, yt = Math.min(yb + s.winH, headMax + 0.05);
          if (w > 0.4 && yt - yb > 0.8 && yb > groundAt(cc) + 0.4) openings.push({ u0: cc - w / 2, u1: cc + w / 2, y0: yb, y1: yt, kind: 'win', bay: k, floor: -1 });
        }
      }
    }
  } else if (shop || lobby) {
    glazTop = Math.min(yFloor + groundH - (shop ? 0.85 : 0.35), ground + 3.6);
    glazTop = Math.max(glazTop, ground + 2.3);
    fasciaTop = Math.max(glazTop + 0.45, Math.min(fasciaTop, glazTop + 0.95));
    // long frontages: several shop units separated by piers, the named one first or last
    const span = L - 2 * pier;
    const units = shop ? Math.max(1, Math.round(span / 8.5)) : 1;
    const uw = (span - (units - 1) * 0.5) / units;
    for (let k = 0; k < units; k++) {
      const a = pier + k * (uw + 0.5);
      openings.push({ u0: a, u1: a + uw, y0: ground, y1: glazTop, kind: shop ? 'shop' : 'lobby', bay: k, floor: -1 });
    }
  } else if (fam !== 'industrial') {
    const doorBay = nb === 1 ? 0 : r() < 0.5 ? 0 : nb - 1;
    const gs = Math.max(0.9, groundH - s.winH - 0.45);
    for (let b = 0; b < nb; b++) {
      const c = (b + 0.5) * bayW;
      if (b === doorBay && (nb > 1 || L > 2.8) && fam !== 'contemporary') {
        const dw = Math.min(1.15, bayW - 0.4);
        const gd = groundAt(c);
        const dh = Math.min(2.5, yFloor + groundH - 0.35 - gd);
        if (dh > 1.9) openings.push({ u0: c - dw / 2, u1: c + dw / 2, y0: gd, y1: gd + dh, kind: 'door', bay: b, floor: -1 });
        continue;
      }
      if (wk === 3) continue;
      const w = Math.min(s.winW, bayW - 0.4);
      const yb = yFloor + gs, yt = Math.min(yb + s.winH, yFloor + groundH - 0.3);
      if (yt - yb > 0.8 && yb > groundAt(c) + 0.4) openings.push({ u0: c - w / 2, u1: c + w / 2, y0: yb, y1: yt, kind: 'win', bay: b, floor: -1 });
    }
  }
  // bow window on the central bay of bourgeois fronts
  const bow = !lite && s.bow && nb >= 3 && floors >= 2 && eaveFront;
  const bowBay = Math.floor(nb / 2);
  const bowFloors = Math.min(floors - 1, 2);
  // balconies
  const pianoBays = s.balcony === 'piano' && floors >= 2 ? (nb <= 3 ? [0, nb - 1] : [Math.floor((nb - 1) / 2) - (nb >= 5 ? 1 : 0), Math.ceil((nb - 1) / 2) + (nb >= 5 ? 1 : 0)]) : null;
  const ribbon = (s.balcony === 'ribbon' || s.balcony === 'loggia') && floors >= 2 && L > 5;
  const ribbonA = ribbon ? (r() < 0.5 ? 0.25 : L * (0.1 + 0.2 * r())) : 0;
  const ribbonB = ribbon ? (r() < 0.5 ? L - 0.25 : L - L * (0.1 + 0.2 * r())) : 0;
  const balconnets = s.balcony === 'balconnets';
  if (wk !== 3) {
    for (let k = 0; k < floors; k++) {
      const yb0 = yFloor + groundH + k * s.storeyH;
      if (wk === 1 || wk === 2) {
        // ribbon / curtain: long openings split into panes ≤ 3 m
        const a = wk === 2 ? 0.08 : 0.35, b = L - a;
        const yb = wk === 2 ? yb0 + 0.9 : ribbon ? yb0 + 0.05 : yb0 + s.sillH;
        const yt = wk === 2 ? yb0 + s.storeyH - 0.1 : ribbon ? yb0 + s.storeyH - 0.4 : yb0 + s.sillH + s.winH;
        if (yt > topAt(a) - 0.15 || yt > topAt(b) - 0.15) break;
        const n = Math.max(1, Math.ceil((b - a) / 3));
        const w = (b - a) / n;
        for (let i = 0; i < n; i++) openings.push({ u0: a + i * w + 0.03, u1: a + (i + 1) * w - 0.03, y0: yb, y1: yt, kind: ribbon ? 'french' : 'win', bay: i, floor: k });
        continue;
      }
      for (let b = 0; b < nb; b++) {
        if (bow && b === bowBay && k <= bowFloors) continue;
        const c = (b + 0.5) * bayW;
        const w = Math.min(s.winW, bayW - 0.35);
        let yb = yb0 + s.sillH;
        const yt = yb + s.winH;
        let kind: Opening['kind'] = 'win';
        const onPiano = pianoBays && k === 0 && b >= pianoBays[0] && b <= pianoBays[1];
        const onRibbon = ribbon && c > ribbonA && c < ribbonB;
        if (onPiano || (balconnets && k <= 1) || onRibbon) {
          yb = yb0 + 0.05;
          kind = 'french';
        }
        if (yt > topAt(c - w / 2) - 0.2 || yt > topAt(c + w / 2) - 0.2) continue;
        openings.push({ u0: c - w / 2, u1: c + w / 2, y0: yb, y1: Math.max(yt, yb + 1.9), kind, bay: b, floor: k });
      }
    }
  }
  // keep only openings well inside the wall outline
  let topLow = Infinity;
  for (let i = 1; i < top.length; i += 2) topLow = Math.min(topLow, top[i]);
  const ops = openings.filter((o) => o.u0 > 0.05 && o.u1 < L - 0.05 && o.y0 > bottom + 0.06 && o.y1 < topLow - 0.08 && o.u1 - o.u0 > 0.3);

  // ── wall with holes: rectangle grid below the eaves line (robust with many openings), gable polygon above
  penWall();
  {
    let topMin = Infinity;
    for (let i = 1; i < top.length; i += 2) topMin = Math.min(topMin, top[i]);
    const us = [0, L], ys = [bottom, topMin];
    for (const o of ops) us.push(o.u0, o.u1), ys.push(o.y0, o.y1);
    const su = [...new Set(us.map((v) => Math.round(v * 1e4) / 1e4))].sort((x, y) => x - y);
    const sy = [...new Set(ys.map((v) => Math.round(v * 1e4) / 1e4))].filter((v) => v <= topMin + 1e-3).map((v) => Math.min(v, topMin)).sort((x, y) => x - y);
    const quad = (ua: number, ub: number, ya: number, yb: number) => {
      const a = m.v(m.fx(f, ua, 0), ya, m.fz(f, ua, 0), f.nx, 0, f.nz, ua, ya - yFloor);
      const b2 = m.v(m.fx(f, ub, 0), ya, m.fz(f, ub, 0), f.nx, 0, f.nz, ub, ya - yFloor);
      const c = m.v(m.fx(f, ub, 0), yb, m.fz(f, ub, 0), f.nx, 0, f.nz, ub, yb - yFloor);
      const d = m.v(m.fx(f, ua, 0), yb, m.fz(f, ua, 0), f.nx, 0, f.nz, ua, yb - yFloor);
      m.triN(a, b2, c, f.nx, 0, f.nz);
      m.triN(a, c, d, f.nx, 0, f.nz);
    };
    for (let j = 0; j + 1 < sy.length; j++) {
      const ya = sy[j], yb = sy[j + 1];
      if (yb - ya < 1e-4) continue;
      const ym = (ya + yb) / 2;
      let run = -1;
      for (let i = 0; i + 1 < su.length; i++) {
        const um = (su[i] + su[i + 1]) / 2;
        let hole = false;
        for (const o of ops) if (um > o.u0 && um < o.u1 && ym > o.y0 && ym < o.y1) { hole = true; break; }
        if (!hole && run < 0) run = i;
        if (hole && run >= 0) { quad(su[run], su[i], ya, yb); run = -1; }
      }
      if (run >= 0) quad(su[run], su[su.length - 1], ya, yb);
    }
    // gable / roof-following part above the lowest top point
    if (top.length > 4 || Math.abs(top[1] - top[3]) > 1e-3) {
      for (let i = 0; i + 2 < top.length; i += 2) {
        const ua = top[i], ub = top[i + 2], ta = top[i + 1], tb = top[i + 3];
        if (ub - ua < 1e-4 || (ta <= topMin + 1e-4 && tb <= topMin + 1e-4)) continue;
        const a = m.v(m.fx(f, ua, 0), topMin, m.fz(f, ua, 0), f.nx, 0, f.nz, ua, topMin - yFloor);
        const b2 = m.v(m.fx(f, ub, 0), topMin, m.fz(f, ub, 0), f.nx, 0, f.nz, ub, topMin - yFloor);
        const c = m.v(m.fx(f, ub, 0), tb, m.fz(f, ub, 0), f.nx, 0, f.nz, ub, tb - yFloor);
        const d = m.v(m.fx(f, ua, 0), ta, m.fz(f, ua, 0), f.nx, 0, f.nz, ua, ta - yFloor);
        m.triN(a, b2, c, f.nx, 0, f.nz);
        m.triN(a, c, d, f.nx, 0, f.nz);
      }
    }
  }

  // ── openings
  const rdBase = fam === 'bourgeois' ? 0.24 : fam === 'terrace' || fam === 'institutional' ? 0.2 : fam === 'contemporary' ? 0.25 : 0.14;
  for (const o of ops) {
    const shopLike = o.kind === 'shop' || o.kind === 'lobby';
    const rd = shopLike ? 0.18 : o.kind === 'door' || o.kind === 'garage' ? rdBase + 0.08 : rdBase;
    // reveals
    if (s.surround || fam === 'bourgeois') penTrim();
    else penWall();
    m.flags(m.mm[2] & ~FL.WINDOWS);
    revealBox(m, f, o.u0, o.u1, o.y0, o.y1, rd);
    const w = o.u1 - o.u0, h = o.y1 - o.y0;
    if (o.kind === 'win' || o.kind === 'french') {
      const fw = lite ? 0 : 0.065;
      if (fw > 0) {
        penPaint(frameCol, 0.3);
        frameRing(m, f, o.u0, o.u1, o.y0, o.y1, -rd, fw, 0.08);
      }
      const pattern = wk === 2 || wk === 1 ? 4 : o.kind === 'french' ? 1 : w > 1.6 ? 3 : 2;
      glassQuad(m, f, o.u0 + fw, o.u1 - fw, o.y0 + fw, o.y1 - fw, -rd + 0.035, seed, wh(o.bay, o.floor), s, pattern, o.y0 - (yFloor + groundH + Math.max(0, o.floor) * s.storeyH) + fw, s.office ? 1 : 0);
      // sill
      if (o.kind === 'win' && wk === 0 && !lite) {
        if (fam === 'slab' || fam === 'modern' || fam === 'office') penMetal([0.55, 0.56, 0.57]);
        else penTrim();
        m.fbox(f, o.u0 - 0.07, o.u1 + 0.07, o.y0 - 0.08, o.y0 + 0.005, -rd * 0.6, 0.06, 1 | 2 | 4 | 8 | 16);
      }
      // lintel / surround
      if (wk === 0 && !lite) lintel(m, f, o, s, penTrim, r);
      // balconnet railing
      if (o.kind === 'french' && (balconnets || (pianoBays === null && !ribbon)) && o.floor >= 0) {
        penIron();
        railing(m, f, o.u0 - 0.05, o.u1 + 0.05, o.y0, 0.95, 0.12, lite);
      }
    } else if (o.kind === 'door') {
      // door leaf, transom
      const dh = Math.min(h, 2.25);
      penPaint(o.col ?? s.door, 0.5);
      m.fquad(f, o.u0, o.u1, o.y0, o.y0 + dh, -rd);
      if (!lite) {
        const pw = (w - 0.3) / 2;
        for (let k = 0; k < 2; k++) {
          m.fbox(f, o.u0 + 0.1 + k * (pw + 0.1), o.u0 + 0.1 + k * (pw + 0.1) + pw, o.y0 + 0.25, o.y0 + 1.0, -rd, -rd + 0.03, 1 | 2 | 4 | 8 | 16);
          m.fbox(f, o.u0 + 0.1 + k * (pw + 0.1), o.u0 + 0.1 + k * (pw + 0.1) + pw, o.y0 + 1.2, o.y0 + dh - 0.15, -rd, -rd + 0.03, 1 | 2 | 4 | 8 | 16);
        }
        penMetal([0.75, 0.65, 0.35]);
        m.fbox(f, o.u1 - 0.18, o.u1 - 0.12, o.y0 + 1.0, o.y0 + 1.12, -rd, -rd + 0.06, 1 | 2 | 4 | 8 | 16);
      }
      if (h - dh > 0.3) {
        penPaint(frameCol, 0.3);
        m.fbox(f, o.u0, o.u1, o.y0 + dh, o.y0 + dh + 0.06, -rd, -rd + 0.08, 1 | 2 | 4);
        glassQuad(m, f, o.u0 + 0.05, o.u1 - 0.05, o.y0 + dh + 0.06, o.y1 - 0.04, -rd + 0.03, seed, wh(o.bay, 9), s, 3, 2.3, 0);
      }
      // blue-stone step(s)
      penPlinth();
      const gd = o.y0;
      m.fbox(f, o.u0 - 0.12, o.u1 + 0.12, bottom, gd, -rd, 0.32, 1 | 2 | 8 | 16);
      if (!lite) lintel(m, f, o, s, penTrim, r);
    } else if (o.kind === 'garage') {
      // sectional / carriage door: one leaf with horizontal ribs, stone threshold
      penPaint(o.col ?? s.door, 0.55);
      m.fquad(f, o.u0, o.u1, o.y0, o.y1, -rd);
      if (!lite) for (let y = o.y0 + 0.5; y < o.y1 - 0.15; y += 0.5) m.fbox(f, o.u0 + 0.03, o.u1 - 0.03, y - 0.02, y + 0.02, -rd, -rd + 0.025, 1 | 2 | 4);
      penPlinth();
      m.fbox(f, o.u0, o.u1, bottom, o.y0, -rd, 0.02, 1 | 2);
    } else {
      shopfront(m, f, o, rd, p, fc, r, o.kind === 'lobby', fasciaTop, penPaint, penMetal, ground);
    }
  }

  // ── plinth (split around doors and shopfronts)
  if (s.plinthH > 0.05) {
    penPlinth();
    const yt = ground + s.plinthH;
    hband(m, f, ops, 0, L, bottom, yt, 0, 0.035, true);
  }
  // ── string courses and floor bands
  if (s.bands && !lite) {
    penTrim();
    for (let k = 0; k < floors; k++) {
      const yb = yFloor + groundH + k * s.storeyH + s.sillH - 0.14;
      if (yb + 0.14 > topAt(0) - 0.4) break;
      hband(m, f, ops, 0, L, yb, yb + 0.12, 0, 0.035, false);
    }
    // band between ground floor and first floor
    const yg = yFloor + groundH - 0.05;
    if (!shop) hband(m, f, ops, 0, L, yg - 0.18, yg, 0, 0.05, false);
  }
  // ── ribbon balconies (1960s slabs)
  if (ribbon) {
    const proj = s.balcony === 'loggia' ? 0.45 : 1.25;
    const panel = r();
    for (let k = 0; k < floors; k++) {
      const yfl = yFloor + groundH + k * s.storeyH;
      if (yfl + 1.1 > topAt(ribbonA) - 0.3) break;
      m.colorArr(s.trim, s.age).mat(MAT.CONCRETE, seed, 0, 0).win(0, 0, 0, 0).win2(0, 0, 0, 0);
      m.fbox(f, ribbonA, ribbonB, yfl - 0.2, yfl, 0, proj, 1 | 2 | 4 | 8 | 16);
      if (panel < 0.45) penPaint([0.62, 0.7, 0.68], 0.3); // frosted green glass
      else if (panel < 0.75) m.colorArr(s.trim, s.age).mat(MAT.CONCRETE, seed, 0, 0);
      else penPaint([0.85, 0.85, 0.83], 0.5);
      m.fbox(f, ribbonA, ribbonB, yfl, yfl + 1.0, proj - 0.07, proj, 1 | 2 | 8 | 16 | 32);
      penIron();
      m.fbox(f, ribbonA, ribbonB, yfl + 1.0, yfl + 1.05, proj - 0.09, proj + 0.01, 1 | 2 | 4);
      m.colorArr(s.trim, s.age).mat(MAT.CONCRETE, seed, 0, 0);
      m.fbox(f, ribbonA - 0.06, ribbonA, yfl, yfl + s.storeyH - 0.2, 0, proj, 1 | 8 | 16);
      m.fbox(f, ribbonB, ribbonB + 0.06, yfl, yfl + s.storeyH - 0.2, 0, proj, 1 | 8 | 16);
    }
  }
  // ── piano-nobile balcony (bourgeois)
  if (pianoBays && floors >= 1) {
    const ua = pianoBays[0] * bayW + 0.15, ub = (pianoBays[1] + 1) * bayW - 0.15;
    const yfl = yFloor + groundH;
    penTrim();
    m.fbox(f, ua, ub, yfl - 0.22, yfl + 0.02, 0, 0.75, 1 | 2 | 4 | 8 | 16);
    if (!lite) for (let u = ua + 0.25; u < ub - 0.1; u += 0.9) m.fbox(f, u - 0.08, u + 0.08, yfl - 0.55, yfl - 0.22, 0, 0.55, 1 | 4 | 8 | 16);
    penIron();
    railing(m, f, ua + 0.02, ub - 0.02, yfl + 0.02, 1.0, 0.72, lite, true);
  }
  // ── bow window
  if (bow) emitBow(m, f, s, bowBay, bayW, yFloor + groundH, bowFloors, seed, penTrim, penPaint, wh);
  // ── cornice
  if (eaveFront && s.cornice !== 'none') {
    const yc = p.eavesY;
    if (lite) {
      penPaint(s.corniceCol, 0.5);
      m.fbox(f, -0.02, L + 0.02, yc - 0.4, yc, 0, 0.3, 1 | 4 | 8 | 16);
    } else if (s.cornice === 'wood') {
      penPaint(s.corniceCol, 0.5);
      m.fprofile(f, -0.02, L + 0.02, [0, -0.42, 0.04, -0.42, 0.04, -0.32, 0.12, -0.28, 0.3, -0.12, 0.36, -0.1, 0.36, 0, 0, 0], yc, true);
      if (!lite) for (let u = 0.25; u < L - 0.1; u += 0.55) m.fbox(f, u - 0.035, u + 0.035, yc - 0.4, yc - 0.15, 0.04, 0.26, 1 | 4 | 8 | 16);
    } else if (s.cornice === 'stone') {
      penTrim();
      m.fprofile(f, -0.02, L + 0.02, [0, -0.62, 0.06, -0.62, 0.06, -0.48, 0.18, -0.4, 0.42, -0.18, 0.5, -0.15, 0.5, 0, 0, 0], yc, true);
      if (!lite) for (let u = 0.3; u < L - 0.1; u += 0.45) m.fbox(f, u - 0.06, u + 0.06, yc - 0.55, yc - 0.32, 0.06, 0.3, 1 | 4 | 8 | 16);
    } else {
      m.colorArr(s.trim, s.age).mat(fam === 'contemporary' ? MAT.RENDER : MAT.CONCRETE, seed, 0, 0).win(0, 0, 0, 0).win2(0, 0, 0, 0);
      m.fbox(f, -0.02, L + 0.02, yc - 0.3, yc + 0.02, 0, 0.3, 1 | 2 | 4 | 8 | 16);
    }
  }
  // ── downpipe from the gutter
  if (eaveFront && p.roof && !lite) {
    const u = r() < 0.5 ? 0.12 : L - 0.12;
    penMetal([0.55, 0.57, 0.58]);
    m.fbox(f, u - 0.045, u + 0.045, ground - 0.05, p.eavesY - 0.15, 0.06, 0.15, 1 | 8 | 16);
    m.fbox(f, u - 0.05, u + 0.05, p.eavesY - 0.2, p.eavesY - 0.05, 0.06, 0.45, 1 | 2 | 4 | 8 | 16);
  }
  // ── dormers
  if (s.dormers && p.roof && eaveFront && p.roof.eave[ei] && p.roof.slope > 0.45) emitDormers(m, f, p, s, nb, bayW, L, seed, r, penPaint, wh);
}

/** Four reveal faces of an opening from the wall plane to depth rd. */
function revealBox(m: Mesher, f: WallFrame, u0: number, u1: number, y0: number, y1: number, rd: number): void {
  // left reveal faces +T, right faces -T, head faces down, bottom faces up
  m.fbox(f, u0 - 0.001, u0, y0, y1, -rd, 0, 16);
  m.fbox(f, u1, u1 + 0.001, y0, y1, -rd, 0, 8);
  m.fbox(f, u0, u1, y1, y1 + 0.001, -rd, 0, 4);
  m.fbox(f, u0, u1, y0 - 0.001, y0, -rd, 0, 2);
}

function frameRing(m: Mesher, f: WallFrame, u0: number, u1: number, y0: number, y1: number, d: number, fw: number, depth: number): void {
  const F = 1 | 2 | 4 | 8 | 16;
  m.fbox(f, u0, u0 + fw, y0, y1, d, d + depth, F & ~8);
  m.fbox(f, u1 - fw, u1, y0, y1, d, d + depth, F & ~16);
  m.fbox(f, u0 + fw, u1 - fw, y1 - fw, y1, d, d + depth, 1 | 4);
  m.fbox(f, u0 + fw, u1 - fw, y0, y0 + fw, d, d + depth, 1 | 2);
}

function glassQuad(m: Mesher, f: WallFrame, u0: number, u1: number, y0: number, y1: number, d: number, seed: number, whash: number, s: Style, pattern: number, sill: number, kind: number): void {
  const w = u1 - u0, h = y1 - y0;
  if (w <= 0.05 || h <= 0.05) return;
  m.color(0.02, 0.02, 0.02, 0).mat(MAT.GLASS, seed, 0, whash).win(w * 50, h * 50, 0, s.storeyH * 25).win2(pattern, Math.max(0, sill) * 50, s.frameIdx, kind);
  const a = m.v(m.fx(f, u0, d), y0, m.fz(f, u0, d), f.nx, 0, f.nz, 0, 0);
  const b = m.v(m.fx(f, u1, d), y0, m.fz(f, u1, d), f.nx, 0, f.nz, w, 0);
  const c = m.v(m.fx(f, u1, d), y1, m.fz(f, u1, d), f.nx, 0, f.nz, w, h);
  const e = m.v(m.fx(f, u0, d), y1, m.fz(f, u0, d), f.nx, 0, f.nz, 0, h);
  m.triN(a, b, c, f.nx, 0, f.nz);
  m.triN(a, c, e, f.nx, 0, f.nz);
}

function lintel(m: Mesher, f: WallFrame, o: Opening, s: Style, penTrim: () => void, r: () => number): void {
  const F = 1 | 2 | 4 | 8 | 16;
  penTrim();
  const w = o.u1 - o.u0;
  if (s.surround) {
    const b = 0.13;
    m.fbox(f, o.u0 - b, o.u0, o.y0, o.y1, 0, 0.03, F);
    m.fbox(f, o.u1, o.u1 + b, o.y0, o.y1, 0, 0.03, F);
    m.fbox(f, o.u0 - b - 0.05, o.u1 + b + 0.05, o.y1, o.y1 + 0.22, 0, 0.05, F);
    if (r() < 0.6) m.fbox(f, o.u0 - b - 0.12, o.u1 + b + 0.12, o.y1 + 0.22, o.y1 + 0.32, 0, 0.12, F); // little cornice over the window
    return;
  }
  switch (s.lintel) {
    case 'flat':
      m.fbox(f, o.u0 - 0.1, o.u1 + 0.1, o.y1, o.y1 + 0.24, 0, 0.025, F);
      break;
    case 'keystone':
      m.fbox(f, o.u0 - 0.12, o.u1 + 0.12, o.y1, o.y1 + 0.22, 0, 0.025, F);
      m.fbox(f, (o.u0 + o.u1) / 2 - 0.11, (o.u0 + o.u1) / 2 + 0.11, o.y1 - 0.06, o.y1 + 0.34, 0, 0.055, F);
      break;
    case 'segmental': {
      // segmental arch of brick/stone voussoirs above a flat head
      const cx = (o.u0 + o.u1) / 2;
      const half = w / 2 + 0.1;
      const rise = Math.min(0.28, w * 0.18);
      const R = (half * half + rise * rise) / (2 * rise);
      const cy = o.y1 - (R - rise);
      const a0 = Math.asin(Math.min(1, half / R));
      const n = 7;
      const th = 0.2;
      const base = m.nv;
      for (let i = 0; i <= n; i++) {
        const a = -a0 + (2 * a0 * i) / n;
        const xi = cx + Math.sin(a) * R, yi = cy + Math.cos(a) * R;
        const xo = cx + Math.sin(a) * (R + th), yo = cy + Math.cos(a) * (R + th);
        m.v(m.fx(f, xi, 0.03), Math.max(o.y1, yi), m.fz(f, xi, 0.03), f.nx, 0, f.nz, xi, yi);
        m.v(m.fx(f, xo, 0.03), yo, m.fz(f, xo, 0.03), f.nx, 0, f.nz, xo, yo);
      }
      for (let i = 0; i < n; i++) {
        const a = base + i * 2;
        m.triN(a, a + 2, a + 3, f.nx, 0, f.nz);
        m.triN(a, a + 3, a + 1, f.nx, 0, f.nz);
      }
      // the fill between the head and the arch, slightly recessed tympanum is the wall itself; add a keystone
      m.fbox(f, cx - 0.09, cx + 0.09, o.y1 + rise - 0.02, o.y1 + rise + th + 0.06, 0, 0.06, F);
      // arch edge (thickness)
      const eb = m.nv;
      for (let i = 0; i <= n; i++) {
        const a = -a0 + (2 * a0 * i) / n;
        const xo = cx + Math.sin(a) * (R + th), yo = cy + Math.cos(a) * (R + th);
        m.v(m.fx(f, xo, 0), yo, m.fz(f, xo, 0), Math.sin(a) * f.tx, Math.cos(a), Math.sin(a) * f.tz, xo, 0);
        m.v(m.fx(f, xo, 0.03), yo, m.fz(f, xo, 0.03), Math.sin(a) * f.tx, Math.cos(a), Math.sin(a) * f.tz, xo, 0.03);
      }
      for (let i = 0; i < n; i++) {
        const a = eb + i * 2;
        const am = -a0 + (2 * a0 * (i + 0.5)) / n;
        m.triN(a, a + 2, a + 3, Math.sin(am) * f.tx, Math.cos(am), Math.sin(am) * f.tz);
        m.triN(a, a + 3, a + 1, Math.sin(am) * f.tx, Math.cos(am), Math.sin(am) * f.tz);
      }
      break;
    }
    default:
      break;
  }
}

/** Horizontal band from u0 to u1, split around openings that intersect [y0, y1]. */
function hband(m: Mesher, f: WallFrame, ops: Opening[], u0: number, u1: number, y0: number, y1: number, d0: number, d1: number, onlyTall: boolean): void {
  const cuts: number[][] = [];
  for (const o of ops) {
    if (o.y0 < y1 - 0.01 && o.y1 > y0 + 0.01) {
      if (onlyTall && !(o.kind === 'door' || o.kind === 'shop' || o.kind === 'lobby' || o.kind === 'garage')) continue;
      cuts.push([o.u0 - (o.kind === 'door' ? 0.12 : 0), o.u1 + (o.kind === 'door' ? 0.12 : 0)]);
    }
  }
  cuts.sort((a, b) => a[0] - b[0]);
  let u = u0;
  const F = 1 | 2 | 4 | 8 | 16;
  for (const c of cuts) {
    if (c[0] > u + 0.02) m.fbox(f, u, Math.min(c[0], u1), y0, y1, d0, d1, F);
    u = Math.max(u, c[1]);
  }
  if (u1 > u + 0.02) m.fbox(f, u, u1, y0, y1, d0, d1, F);
}

/** Wrought-iron railing: top rail, bottom rail, balusters (or a solid panel in lite mode). */
function railing(m: Mesher, f: WallFrame, u0: number, u1: number, y0: number, h: number, proj: number, lite: boolean, sides = false): void {
  const F = 1 | 2 | 4 | 8 | 16 | 32;
  const d = proj;
  m.fbox(f, u0, u1, y0 + h - 0.04, y0 + h, d - 0.04, d, F);
  m.fbox(f, u0, u1, y0 + 0.08, y0 + 0.11, d - 0.03, d, F);
  if (lite) {
    m.fbox(f, u0, u1, y0 + 0.11, y0 + h - 0.04, d - 0.015, d - 0.01, 1 | 32);
    return;
  }
  const n = Math.max(2, Math.round((u1 - u0) / 0.12));
  for (let i = 0; i <= n; i++) {
    const u = u0 + ((u1 - u0) * i) / n;
    m.fbox(f, u - 0.008, u + 0.008, y0, y0 + h - 0.04, d - 0.025, d - 0.01, 1 | 8 | 16 | 32);
  }
  // a band of scrolls (simple diamonds) under the top rail
  for (let u = u0 + 0.2; u < u1 - 0.1; u += 0.4) m.fbox(f, u - 0.1, u + 0.1, y0 + h - 0.22, y0 + h - 0.2, d - 0.025, d - 0.01, 1 | 32);
  if (sides && proj > 0.2) {
    for (const u of [u0, u1]) {
      m.fbox(f, u - 0.012, u + 0.012, y0 + h - 0.04, y0 + h, 0, d, F);
      for (let dd = 0.1; dd < d - 0.05; dd += 0.12) m.fbox(f, u - 0.008, u + 0.008, y0, y0 + h - 0.04, dd, dd + 0.016, 1 | 8 | 16 | 32);
    }
  }
}

function shopfront(
  m: Mesher, f: WallFrame, o: Opening, rd: number, p: Prepared, fc: FacadeContext, r: () => number, lobby: boolean, fasciaTop: number,
  penPaint: (c: number[], a?: number) => void, penMetal: (c: number[]) => void, ground: number,
): void {
  const s = p.style;
  const seed = p.seed;
  const named = o.bay === 0;
  const look = lobby
    ? { bg: [0.2, 0.2, 0.2], text: [1, 1, 1], awning: null, stripes: false, kind: 4, blade: 'none' as const, lit: false }
    : o.unit ? o.unit.look : shopLook(named ? p.b.groundUse : r() < 0.2 ? 'shop=vacant' : undefined, r);
  const w = o.u1 - o.u0;
  const F = 1 | 2 | 4 | 8 | 16;
  const d = -rd;
  const frameC = lobby ? FRAMES[2] : r() < 0.5 ? [0.12, 0.12, 0.13] : r() < 0.5 ? look.bg : [0.75, 0.76, 0.77];
  const riser = lobby ? 0.06 : 0.42;
  // stall riser
  if (!lobby) {
    m.colorArr(r() < 0.5 ? s.plinth : look.bg, 0.6).mat(r() < 0.5 ? MAT.STONE : MAT.PAINT, seed, 0, 0).win(0, 0, 0, 0).win2(0, 0, 0, 0);
    m.fquad(f, o.u0, o.u1, ground - 0.3, ground + riser, d);
  }
  // panes, door, transom
  const n = Math.max(1, Math.round(w / 2.0));
  const pw = w / n;
  const doorPane = n === 1 ? -1 : r() < 0.5 ? 0 : n - 1;
  const transom = o.y1 - o.y0 > 3.0 ? o.y1 - 0.55 : o.y1;
  for (let i = 0; i < n; i++) {
    const a = o.u0 + i * pw, b = a + pw;
    const isDoor = i === doorPane;
    const yb = isDoor ? ground : ground + riser;
    const mw = 0.05;
    m.color(0.01, 0.01, 0.01, 0).mat(MAT.SHOP, seed, 0, (i * 31 + (seed & 127)) & 255)
      .win((b - a - 2 * mw) * 25, (transom - yb - mw) * 50, 7 * 25, 0).win2(look.kind, 0, 0, 0);
    const g0 = a + mw, g1 = b - mw;
    const v0 = m.v(m.fx(f, g0, d + 0.02), yb, m.fz(f, g0, d + 0.02), f.nx, 0, f.nz, 0, 0);
    const v1 = m.v(m.fx(f, g1, d + 0.02), yb, m.fz(f, g1, d + 0.02), f.nx, 0, f.nz, g1 - g0, 0);
    const v2 = m.v(m.fx(f, g1, d + 0.02), transom, m.fz(f, g1, d + 0.02), f.nx, 0, f.nz, g1 - g0, transom - yb);
    const v3 = m.v(m.fx(f, g0, d + 0.02), transom, m.fz(f, g0, d + 0.02), f.nx, 0, f.nz, 0, transom - yb);
    m.triN(v0, v1, v2, f.nx, 0, f.nz);
    m.triN(v0, v2, v3, f.nx, 0, f.nz);
    penPaint(frameC, 0.3);
    if (i === 0) m.fbox(f, a, a + mw, ground, o.y1, d, d + 0.09, F);
    m.fbox(f, b - mw, b, ground, o.y1, d, d + 0.09, F);
    m.fbox(f, a + mw, b - mw, yb - 0.04, yb + 0.02, d, d + 0.09, F);
    if (isDoor && !fc.lite) {
      penMetal([0.7, 0.71, 0.72]);
      m.fbox(f, b - 0.25, b - 0.2, ground + 0.8, ground + 1.6, d + 0.09, d + 0.14, F);
    }
  }
  if (transom < o.y1) {
    penPaint(frameC, 0.3);
    m.fbox(f, o.u0, o.u1, transom, transom + 0.06, d, d + 0.09, F);
    m.color(0.01, 0.01, 0.01, 0).mat(MAT.GLASS, seed, 0, (seed >> 3) & 255).win(Math.min(5, w - 0.1) * 50, (o.y1 - transom - 0.08) * 50, 0, 4 * 25).win2(4, 2.6 * 50, 2, 1);
    const g0 = o.u0 + 0.05, g1 = o.u1 - 0.05, y0 = transom + 0.06, y1 = o.y1 - 0.02;
    const v0 = m.v(m.fx(f, g0, d + 0.02), y0, m.fz(f, g0, d + 0.02), f.nx, 0, f.nz, 0, 0);
    const v1 = m.v(m.fx(f, g1, d + 0.02), y0, m.fz(f, g1, d + 0.02), f.nx, 0, f.nz, g1 - g0, 0);
    const v2 = m.v(m.fx(f, g1, d + 0.02), y1, m.fz(f, g1, d + 0.02), f.nx, 0, f.nz, g1 - g0, y1 - y0);
    const v3 = m.v(m.fx(f, g0, d + 0.02), y1, m.fz(f, g0, d + 0.02), f.nx, 0, f.nz, 0, y1 - y0);
    m.triN(v0, v1, v2, f.nx, 0, f.nz);
    m.triN(v0, v2, v3, f.nx, 0, f.nz);
  }
  penPaint(frameC, 0.3);
  m.fbox(f, o.u0, o.u1, o.y1 - 0.06, o.y1, d, d + 0.09, 1 | 4);
  if (lobby) return;

  // fascia + sign
  const fy0 = o.y1 + 0.06, fy1 = fasciaTop;
  if (fy1 - fy0 > 0.25) {
    penPaint(look.bg, 0.4);
    m.fbox(f, o.u0 - 0.1, o.u1 + 0.1, fy0, fy1, 0, 0.09, F);
    if (!fc.lite) {
      m.fbox(f, o.u0 - 0.16, o.u1 + 0.16, fy1, fy1 + 0.07, 0, 0.16, F);
    }
    const name = o.unit ? o.unit.name : look.kind === 3 ? 'À LOUER' : named ? p.b.shopName : undefined;
    const slot = name ? fc.atlas.get(name) : null;
    if (slot) {
      const fh = fy1 - fy0;
      let th = Math.min(0.62, fh * 0.78);
      let tw = th * slot.aspect;
      const maxW = o.u1 - o.u0 - 0.2;
      if (tw > maxW) {
        th *= maxW / tw;
        tw = maxW;
      }
      const cu = (o.u0 + o.u1) / 2, cy = (fy0 + fy1) / 2;
      emitSignQuad(m, f, cu - tw / 2, cu + tw / 2, cy - th / 2, cy + th / 2, 0.092, slot, look.bg, look.text, seed, look.lit);
    }
  }
  // awning
  if (look.awning) {
    const ay = o.y1 + 0.02;
    const proj = 1.1 + r() * 0.4, drop = 0.55;
    m.colorArr(look.awning, 0.4).mat(MAT.AWNING, seed, 0, 0).win(235, 228, 205, 0).win2(look.stripes ? 1 : 0, 0, 0, 0);
    const a0 = o.u0 - 0.05, a1 = o.u1 + 0.05;
    const P = (u: number, y: number, dd: number, ny: number, nn: number, uu: number, vv: number) =>
      m.v(m.fx(f, u, dd), y, m.fz(f, u, dd), f.nx * nn, ny, f.nz * nn, uu, vv);
    const sl = Math.hypot(proj, drop);
    const nn = drop / sl, ny = proj / sl;
    const q0 = P(a0, ay, 0.02, ny, nn, a0, 0), q1 = P(a1, ay, 0.02, ny, nn, a1, 0);
    const q2 = P(a1, ay - drop, proj, ny, nn, a1, sl), q3 = P(a0, ay - drop, proj, ny, nn, a0, sl);
    m.triN(q0, q1, q2, f.nx * nn, ny, f.nz * nn);
    m.triN(q0, q2, q3, f.nx * nn, ny, f.nz * nn);
    // underside
    const u0i = P(a0, ay - 0.01, 0.02, -ny, -nn, a0, 0), u1i = P(a1, ay - 0.01, 0.02, -ny, -nn, a1, 0);
    const u2i = P(a1, ay - drop - 0.01, proj, -ny, -nn, a1, sl), u3i = P(a0, ay - drop - 0.01, proj, -ny, -nn, a0, sl);
    m.triN(u0i, u1i, u2i, -f.nx * nn, -ny, -f.nz * nn);
    m.triN(u0i, u2i, u3i, -f.nx * nn, -ny, -f.nz * nn);
    // valance
    m.fbox(f, a0, a1, ay - drop - 0.25, ay - drop, proj - 0.01, proj, 1 | 32 | 8 | 16);
    // side cheeks
    for (const [u, sgn] of [[a0, -1], [a1, 1]] as const) {
      const nx = f.tx * sgn, nz = f.tz * sgn;
      const c0 = m.v(m.fx(f, u, 0.02), ay, m.fz(f, u, 0.02), nx, 0, nz, 0, 0);
      const c1 = m.v(m.fx(f, u, proj), ay - drop, m.fz(f, u, proj), nx, 0, nz, proj, 0);
      const c2 = m.v(m.fx(f, u, 0.02), ay - drop, m.fz(f, u, 0.02), nx, 0, nz, 0, 0);
      m.triN(c0, c1, c2, nx, 0, nz);
      m.triN(c0, c2, c1, -nx, 0, -nz);
    }
  }
  // blade sign
  if (look.blade !== 'none' && !fc.lite) {
    const u = o.u0 < 0.6 ? o.u1 + 0.05 : o.u0 - 0.05;
    const y = fasciaTop + 0.6;
    const pharm = look.blade === 'pharmacy';
    const slot = fc.atlas.get(pharm ? '+' : 'Jupiler');
    const sz = pharm ? 0.75 : 0.55;
    const bw = pharm ? sz : sz * 2.2;
    penMetal([0.2, 0.2, 0.2]);
    m.fbox(f, u - 0.02, u + 0.02, y + sz * 0.5 - 0.02, y + sz * 0.5 + 0.02, 0, 0.25, F);
    // a thin double-faced panel perpendicular to the wall, both faces carry the sign
    const bg = pharm ? [0.05, 0.12, 0.08] : [0.72, 0.08, 0.1];
    const tx = pharm ? [0.1, 0.95, 0.35] : [1, 0.97, 0.9];
    if (slot) {
      for (const sgn of [1, -1]) {
        const ff = frameFromNormal(m.fx(f, u, 0.25 + bw / 2), m.fz(f, u, 0.25 + bw / 2), f.tx * sgn, f.tz * sgn);
        penPaint(bg, 0.2);
        m.fbox(ff, -bw / 2, bw / 2, y, y + sz, -0.03, 0, 1 | 2 | 4);
        const sw = pharm ? sz * 0.85 : bw * 0.85, sh = sw / slot.aspect;
        emitSignQuad(m, ff, -sw / 2, sw / 2, y + sz / 2 - sh / 2, y + sz / 2 + sh / 2, 0.003, slot, bg, tx, seed, true, pharm);
      }
    }
  }
}

function emitSignQuad(m: Mesher, f: WallFrame, u0: number, u1: number, y0: number, y1: number, d: number, slot: { u0: number; v0: number; u1: number; v1: number }, bg: number[], text: number[], seed: number, lit: boolean, backlit = false): void {
  m.colorArr(bg, 0).mat(MAT.SIGN, seed, lit ? FL.LIT : 0, 0).win(text[0] * 255, text[1] * 255, text[2] * 255, 0).win2(backlit ? 1 : 0, 0, 0, 0);
  const a = m.v(m.fx(f, u0, d), y0, m.fz(f, u0, d), f.nx, 0, f.nz, slot.u0, slot.v1);
  const b = m.v(m.fx(f, u1, d), y0, m.fz(f, u1, d), f.nx, 0, f.nz, slot.u1, slot.v1);
  const c = m.v(m.fx(f, u1, d), y1, m.fz(f, u1, d), f.nx, 0, f.nz, slot.u1, slot.v0);
  const e = m.v(m.fx(f, u0, d), y1, m.fz(f, u0, d), f.nx, 0, f.nz, slot.u0, slot.v0);
  m.triN(a, b, c, f.nx, 0, f.nz);
  m.triN(a, c, e, f.nx, 0, f.nz);
}

function emitBow(
  m: Mesher, f: WallFrame, s: Style, bay: number, bayW: number, yBase: number, nFloors: number, seed: number,
  penTrim: () => void, penPaint: (c: number[], a?: number) => void, wh: (b: number, k: number) => number,
): void {
  const c = (bay + 0.5) * bayW;
  const bw = Math.min(bayW * 1.25, 2.8);
  const proj = 0.7;
  const u0 = c - bw / 2, u1 = c + bw / 2;
  const yb = yBase - 0.05, yt = yBase + (nFloors + 1) * s.storeyH - 0.15;
  const F = 1 | 2 | 4 | 8 | 16;
  // corbel and cap
  penTrim();
  m.fbox(f, u0 - 0.05, u1 + 0.05, yb - 0.35, yb, 0, proj + 0.05, F);
  m.fbox(f, u0 + 0.2, u1 - 0.2, yb - 0.8, yb - 0.35, 0, proj - 0.2, F);
  m.colorArr([0.42, 0.45, 0.48], 0.3).mat(MAT.ZINC, seed, 0, 0).win(0, 0, 0, 0).win2(0, 0, 0, 0);
  m.fbox(f, u0 - 0.08, u1 + 0.08, yt, yt + 0.18, 0, proj + 0.1, F);
  // body: side panels in trim, front with one window per floor
  penTrim();
  m.fbox(f, u0, u0 + 0.12, yb, yt, 0, proj, 1 | 8);
  m.fbox(f, u1 - 0.12, u1, yb, yt, 0, proj, 1 | 16);
  const fw = 0.06;
  for (let k = 0; k <= nFloors; k++) {
    const y0 = yBase + k * s.storeyH;
    const wy0 = y0 + 0.75, wy1 = Math.min(y0 + s.storeyH - 0.3, wy0 + s.winH);
    penTrim();
    m.fbox(f, u0 + 0.12, u1 - 0.12, y0 - 0.05, wy0, proj - 0.1, proj, 1 | 2 | 4);
    m.fbox(f, u0 + 0.12, u1 - 0.12, wy1, y0 + s.storeyH - 0.05, proj - 0.1, proj, 1 | 2 | 4);
    penPaint(s.frame, 0.3);
    frameRing(m, f, u0 + 0.12, u1 - 0.12, wy0, wy1, proj - 0.12, fw, 0.06);
    glassQuad(m, f, u0 + 0.12 + fw, u1 - 0.12 - fw, wy0 + fw, wy1 - fw, proj - 0.1, seed, wh(bay, k + 20), s, 3, 0.75, 0);
    // side windows
    const sf0 = frameFromNormal(m.fx(f, u0, 0), m.fz(f, u0, 0), -f.tx, -f.tz);
    const sf1 = frameFromNormal(m.fx(f, u1, proj), m.fz(f, u1, proj), f.tx, f.tz);
    for (const sf of [sf0, sf1]) glassQuad(m, sf, 0.12, proj - 0.12, wy0 + 0.05, wy1 - 0.05, 0.012, seed, wh(bay, k + 40), s, 0, 0.8, 0);
  }
}

function emitDormers(
  m: Mesher, f: WallFrame, p: Prepared, s: Style, nb: number, bayW: number, L: number, seed: number, r: () => number,
  penPaint: (c: number[], a?: number) => void, wh: (b: number, k: number) => number,
): void {
  const roof = p.roof!;
  const bays: number[] = [];
  if (nb <= 2) bays.push(nb === 1 ? 0 : r() < 0.5 ? 0 : 1);
  else for (let b = nb % 2 === 1 ? 0 : 0; b < nb; b += 2) bays.push(b + (nb % 2 === 1 ? 0 : 0.5));
  const k = roof.slope;
  const F = 1 | 2 | 4 | 8 | 16;
  const tf = 0.55;
  const flatRoofed = r() < 0.35;
  for (const b of bays.slice(0, 4)) {
    const c = (b + 0.5) * bayW;
    const wd = Math.min(1.35, bayW * 0.75);
    if (c - wd / 2 < 0.3 || c + wd / 2 > L - 0.3) continue;
    // roof height at the dormer front and depth where its top meets the roof
    const xF = m.fx(f, c, -tf), zF = m.fz(f, c, -tf);
    const hF = evalH(roof.planes, xF, zF);
    if (!(hF > 0.1 && hF < roof.ridgeH - 1.6)) continue;
    const yb = p.eavesY + hF - 0.05;
    const yt = yb + 1.55;
    const back = tf + (yt - yb + 0.05) / Math.max(0.3, k) + 0.25;
    const u0 = c - wd / 2, u1 = c + wd / 2;
    // cheeks (slate), front (painted)
    m.colorArr(s.roof, 0.4).mat(s.roofMat === MAT.TILE ? MAT.TILE : MAT.SLATE, seed, 0, 0).win(0, 0, 0, 0).win2(0, 0, 0, 0);
    m.fbox(f, u0, u1, yb - 0.6, yt, -back, -tf, 8 | 16);
    penPaint(s.corniceCol === s.trim ? [0.9, 0.9, 0.88] : s.corniceCol, 0.5);
    // front frame around the window
    const fw = 0.1;
    m.fbox(f, u0, u1, yb - 0.3, yb + 0.25, -tf - 0.05, -tf, F);
    m.fbox(f, u0, u0 + fw, yb + 0.25, yt, -tf - 0.05, -tf, F);
    m.fbox(f, u1 - fw, u1, yb + 0.25, yt, -tf - 0.05, -tf, F);
    m.fbox(f, u0, u1, yt - 0.12, yt, -tf - 0.05, -tf, F);
    glassQuad(m, f, u0 + fw, u1 - fw, yb + 0.25, yt - 0.12, -tf - 0.04, seed, wh(b, 50), s, 1, 0.9, 0);
    // dormer roof
    m.colorArr(s.roof, 0.4).mat(flatRoofed ? MAT.ZINC : s.roofMat === MAT.TILE ? MAT.TILE : MAT.SLATE, seed, 0, 0);
    if (flatRoofed) {
      m.fbox(f, u0 - 0.08, u1 + 0.08, yt, yt + 0.12, -back, -tf + 0.12, F);
    } else {
      const rh = wd * 0.45;
      const P = (u: number, y: number, d: number, nx: number, ny: number, nz: number) => m.v(m.fx(f, u, d), y, m.fz(f, u, d), nx, ny, nz, u, d);
      const sl = Math.hypot(wd / 2 + 0.08, rh);
      for (const sgn of [-1, 1]) {
        const nx = f.tx * sgn * (rh / sl), ny = (wd / 2 + 0.08) / sl, nz = f.tz * sgn * (rh / sl);
        const ue = sgn < 0 ? u0 - 0.08 : u1 + 0.08;
        const a = P(ue, yt - 0.04, -tf + 0.12, nx, ny, nz), b2 = P(c, yt + rh, -tf + 0.12, nx, ny, nz);
        const c2 = P(c, yt + rh, -back, nx, ny, nz), d2 = P(ue, yt - 0.04, -back, nx, ny, nz);
        m.triN(a, b2, c2, nx, ny, nz);
        m.triN(a, c2, d2, nx, ny, nz);
      }
      penPaint([0.88, 0.88, 0.86], 0.5);
      const g0 = P(u0, yt, -tf, f.nx, 0, f.nz), g1 = P(u1, yt, -tf, f.nx, 0, f.nz), g2 = P(c, yt + rh - 0.04, -tf, f.nx, 0, f.nz);
      m.triN(g0, g1, g2, f.nx, 0, f.nz);
    }
  }
}

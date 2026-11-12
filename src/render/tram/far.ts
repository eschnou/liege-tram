/**
 * Far level of detail: the whole tram as ONE skinned mesh (one draw call, one more in the shadow pass).
 *
 * Every module is a low-poly loft of the body profile (cab modules with their raked nose), the TEC Liège livery
 * baked per face into vertex colours (black body, silver lower panels / roof fairings / cab arch and waves, dark
 * glazing, red-yellow TEC wordmark), bellows rings between the modules, dark bogie blocks, the roof equipment strip
 * and the real pantograph parts. Each vertex carries `skinIndex` = its module bone (see `boneLayout`), so the
 * modules articulate exactly like the detailed model; the bellows rings are bound to the two neighbouring modules'
 * end bones and the pantograph to its four link bones.
 *
 * Material data per vertex (`farPbr`): metalness, roughness, emission source, emission scale. Emission source:
 * −1 none, 0..47 an entry of the per-tram `uLamp` array (head / main / tail lamps and LED corner lines, white at
 * the leading end and red at the trailing end exactly as in the detailed model), 100 = saloon light (`uSaloon`,
 * lit windows at night), 101 = amber destination display. Lamps are drawn as small quads slightly larger than the
 * real dots so they stay visible a few pixels wide.
 *
 * Geometry is built in each module's build frame (origin at the module centre on the rail plane, nose toward −z);
 * the rear cab is built as a front cab and turned by π, exactly as the detailed shell.
 */
import { BufferAttribute, BufferGeometry, MeshStandardMaterial, Uint16BufferAttribute, Vector3 } from 'three';
import { archArc, GAP, noseArc, noseFrame, nosePoint, thetaAtArc, type ModuleLayout, type Profile, type Row } from './body.ts';
import { LIV, NOSE, lampDots, sdCorner, sdFace, sdMask, sdScreen, sdSideWin } from './livery.ts';
import { lin } from './geom.ts';
import { LAMP_COUNT, type TramUniforms } from './materials.ts';
import { pantographGeometry } from './running.ts';

/** Bone indices of the shared tram skeleton (cheap variant): modules, pantograph links, bellows ends. */
export function boneLayout(nModules: number): { panto: number; joint: (j: number, side: 0 | 1) => number; count: number } {
  const panto = nModules;
  const j0 = nModules + 4;
  return { panto, joint: (j, side) => j0 + 2 * j + side, count: j0 + 2 * Math.max(0, nModules - 1) };
}

// ───────── surfaces ─────────

const E_SALOON = 100;
const E_DISPLAY = 101;

interface Surf {
  c: readonly [number, number, number];
  m: number;
  r: number;
  /** emission source (see header), base id when `sided` */
  e: number;
  k: number;
  /** lamp id gets + tram-frame right flag (head / main lamps) */
  sided: boolean;
}
const surf = (hex: number, m: number, r: number, e = -1, k = 0, sided = false): Surf => ({ c: lin(hex), m, r, e, k, sided });

const BLACK = surf(0x0f1114, 0.08, 0.3);
const SILVER = surf(0xaab0b6, 0.72, 0.3);
const SILVER_HI = surf(0xc3c7cb, 0.72, 0.28);
const RUBBER = surf(0x2a2b2e, 0, 0.8);
const GLASS_SALOON = surf(0x2e343a, 0, 0.12, E_SALOON, 0.02);
const GLASS_CAB = surf(0x15181b, 0, 0.08);
const SCREEN = surf(0x101417, 0, 0.05);
const BELLOWS = surf(0x17181a, 0, 0.85);
const UNDER = surf(0x0d0e0f, 0.1, 0.85);
const ROOFBOX = surf(0x2b2e33, 0.2, 0.6);
const GRILLE = surf(0x3a3d41, 0.2, 0.5);
const DISPLAY = surf(0x0a0806, 0, 0.5, E_DISPLAY, 0.16);
const TEC_RED = surf(0xe42a3c, 0.05, 0.35);
const TEC_YELLOW = surf(0xf5c400, 0.05, 0.35);
const LAMP_OFF = 0x34373b;
const lampSurf = (id: number, k: number, sided: boolean): Surf => surf(LAMP_OFF, 0.2, 0.2, id, k, sided);

/** Livery of a cab module at (distance from the bumper tip, height, arch-relative surface distance, roof-cap-relative arc). */
function cabSurf(zl: number, y: number, wRel: number, sRel: number, L: number): Surf {
  if (y < 0.31) return RUBBER;
  const fc = sdFace(wRel, sRel);
  if (fc < -LIV.HA) {
    // front face
    if (sdScreen(y, wRel, sRel) < 0) return SCREEN;
    if (y < LIV.gBot) return sdMask(y, wRel) < 0 ? BLACK : y < 0.665 && y > LIV.mBot - 0.4 ? SILVER_HI : SILVER;
    return BLACK;
  }
  if (sdSideWin(zl, y, wRel, sRel) < 0) return GLASS_CAB;
  if (Math.abs(fc) < LIV.HA) return SILVER; // arch band
  // side
  if (sRel > LIV.roofEdge) return SILVER;
  const fu = Math.min(1, Math.max(0, (zl - LIV.fairZ0) / Math.max(L - LIV.fairZ0, 0.5)));
  const yF = LIV.fairY1 + (LIV.fairY0 - LIV.fairY1) * Math.pow(1 - fu, 2.2);
  if (zl > LIV.fairZ0 && y > yF) return SILVER;
  const wu = Math.min(1, Math.max(0, (zl - LIV.waveZ0) / Math.max(L - LIV.waveZ0, 0.5)));
  const yLow = LIV.cheekY + (LIV.lowEnd - LIV.cheekY) * (0.5 * wu + 0.5 * wu * wu * (3 - 2 * wu));
  if (sdCorner(LIV.HA - fc, yLow - y, LIV.cheekR) > 0) return SILVER;
  return BLACK;
}

/** Doors and windows of the saloon (rectangular openings of the layout), or null. */
function openingSurf(p: Profile, lay: ModuleLayout, y: number, z: number): Surf | null {
  const lv = p.lv;
  for (const d of lay.doors)
    if (Math.abs(z - d) < lay.doorW / 2 && y > lv.FL && y < lv.doorTop) return y > lv.doorGlassBot && y < lv.doorGlassTop && Math.abs(z - d) > 0.03 ? GLASS_SALOON : BLACK;
  for (const [a, b] of lay.windows) if (z > a && z < b && y > lv.winBot && y < lv.winTop) return GLASS_SALOON;
  return null;
}

// ───────── builder ─────────

const _a = new Vector3(), _b = new Vector3(), _c = new Vector3(), _n = new Vector3();

class FarBuilder {
  pos: number[] = [];
  nrm: number[] = [];
  col: number[] = [];
  pbr: number[] = [];
  bone: number[] = [];
  idx: number[] = [];
  /** current bone, rear-cab flip (rotation by π about y), tram end of the current cab (lamp ids) */
  b = 0;
  flip = false;
  end = 0;

  private put(p: Vector3, n: Vector3, s: Surf, mirror: boolean, bone: number): void {
    let x = mirror ? -p.x : p.x, z = p.z, nx = mirror ? -n.x : n.x, nz = n.z;
    if (this.flip) {
      x = -x;
      z = -z;
      nx = -nx;
      nz = -nz;
    }
    this.pos.push(x, p.y, z);
    this.nrm.push(nx, n.y, nz);
    this.col.push(s.c[0], s.c[1], s.c[2]);
    let e = s.e;
    if (s.sided && e >= 0) e += Math.abs((mirror ? 0 : 1) - this.end);
    this.pbr.push(s.m, s.r, e, s.k);
    this.bone.push(bone);
  }

  /**
   * Quad (any winding: it is turned to face along the normals, or along `orient` when the bind-pose positions are
   * degenerate) and, when `both`, its mirror image x → −x.
   */
  quad(P: readonly Vector3[], N: readonly Vector3[], s: Surf, both = true, bones?: readonly number[], orient?: Vector3): void {
    _a.subVectors(P[1], P[0]);
    _b.subVectors(P[2], P[0]);
    _c.crossVectors(_a, _b);
    if (_c.lengthSq() < 1e-12) {
      _a.subVectors(P[2], P[0]);
      _b.subVectors(P[3], P[0]);
      _c.crossVectors(_a, _b);
    }
    _n.copy(N[0]).add(N[1]).add(N[2]).add(N[3]);
    const rev = _c.dot(orient ?? _n) < 0;
    for (const mirror of both ? [false, true] : [false]) {
      const i0 = this.pos.length / 3;
      for (let k = 0; k < 4; k++) this.put(P[k], N[k], s, mirror, bones ? bones[k] : this.b);
      if (rev !== mirror) this.idx.push(i0, i0 + 2, i0 + 1, i0, i0 + 3, i0 + 2);
      else this.idx.push(i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 3);
    }
  }

  /** Append an indexed geometry with vertex colours (pantograph parts) bound to one bone. */
  geometry(g: BufferGeometry, bone: number, m: number, r: number): void {
    const P = g.getAttribute('position'), N = g.getAttribute('normal'), C = g.getAttribute('color');
    const base = this.pos.length / 3;
    for (let i = 0; i < P.count; i++) {
      this.pos.push(P.getX(i), P.getY(i), P.getZ(i));
      this.nrm.push(N.getX(i), N.getY(i), N.getZ(i));
      if (C) this.col.push(C.getX(i), C.getY(i), C.getZ(i));
      else this.col.push(0.5, 0.5, 0.5);
      this.pbr.push(m, r, -1, 0);
      this.bone.push(bone);
    }
    const I = g.getIndex();
    if (I) for (let i = 0; i < I.count; i++) this.idx.push(base + I.getX(i));
    else for (let i = 0; i < P.count; i++) this.idx.push(base + i);
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    const n = this.pos.length / 3;
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nrm), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.setAttribute('farPbr', new BufferAttribute(new Float32Array(this.pbr), 4));
    const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      si[i * 4] = this.bone[i];
      sw[i * 4] = 1;
    }
    g.setAttribute('skinIndex', new Uint16BufferAttribute(si, 4));
    g.setAttribute('skinWeight', new BufferAttribute(sw, 4));
    g.setIndex(new BufferAttribute(n > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx), 1));
    return g;
  }
}

const v3 = () => new Vector3();

// ───────── public ─────────

/** One skinned geometry for the whole tram (bones: `boneLayout`). `profile` should be the cheap profile. */
export function buildFarGeometry(p: Profile, layouts: ModuleLayout[]): BufferGeometry {
  const B = new FarBuilder();
  const lv = p.lv;
  const rows = p.rows;
  const NR = rows.length;
  const bl = boneLayout(layouts.length);

  layouts.forEach((lay, mi) => {
    B.b = mi;
    B.flip = lay.flipped;
    B.end = lay.flipped ? 1 : 0;
    const cab = lay.kind === 'cab';
    const L = lay.L;
    const zStart = cab ? lay.noseZ0 : lay.z0;
    const zEnd = lay.z1;

    // ── side loft (right half; mirrored) ──
    const zs = new Set<number>([zStart, zEnd]);
    for (const d of lay.doors) {
      zs.add(d - lay.doorW / 2);
      zs.add(d - 0.03);
      zs.add(d + 0.03);
      zs.add(d + lay.doorW / 2);
    }
    for (const [a, b] of lay.windows) {
      zs.add(a);
      zs.add(b);
    }
    if (cab) for (let z = zStart; z < zEnd; z += 0.25) zs.add(z);
    const zl = [...zs].filter((z) => z >= zStart && z <= zEnd).sort((a, b) => a - b);
    const P = [v3(), v3(), v3(), v3()], N = [v3(), v3(), v3(), v3()];
    for (let i = 0; i < NR - 1; i++) {
      const r0 = rows[i], r1 = rows[i + 1];
      const ym = (r0.y + r1.y) / 2;
      const zSb = lay.noseZ0 - NOSE.len + ((r0.zS ?? 0) + (r1.zS ?? 0)) / 2;
      const wOff = ((r0.wSide ?? 0) - (r0.wArch ?? 0) + (r1.wSide ?? 0) - (r1.wArch ?? 0)) / 2;
      const sRel = (r0.s + r1.s) / 2 - p.sCap;
      const cls = (za: number, zb: number): Surf => {
        const zm = (za + zb) / 2;
        const o = openingSurf(p, lay, ym, zm);
        if (o) return o;
        if (cab) return cabSurf(zm + L / 2, ym, wOff + (zm - zSb), sRel, L);
        return ym < LIV.sideLow || ym > LIV.sideFair ? SILVER : BLACK;
      };
      let k = 0;
      while (k < zl.length - 1) {
        const s = cls(zl[k], zl[k + 1]);
        let k2 = k + 1;
        while (k2 < zl.length - 1 && cls(zl[k2], zl[k2 + 1]) === s) k2++;
        const za = zl[k], zb = zl[k2];
        P[0].set(r0.x, r0.y, za);
        P[1].set(r0.x, r0.y, zb);
        P[2].set(r1.x, r1.y, zb);
        P[3].set(r1.x, r1.y, za);
        N[0].set(r0.nx, r0.ny, 0);
        N[1].copy(N[0]);
        N[2].set(r1.nx, r1.ny, 0);
        N[3].copy(N[2]);
        B.quad(P, N, s);
        k = k2;
      }
    }

    // ── cab nose (grid over profile rows × plan parameter) ──
    if (cab) buildNose(B, p, lay);

    // ── underbody plate, bogie blocks, roof equipment strip ──
    const zU0 = cab ? lay.noseZ0 - NOSE.len + 0.45 : zStart;
    const xu = lv.W - 0.07;
    const up = new Vector3(0, 1, 0), down = new Vector3(0, -1, 0);
    P[0].set(-xu, lv.skirtBot, zU0);
    P[1].set(xu, lv.skirtBot, zU0);
    P[2].set(xu, lv.skirtBot, zEnd);
    P[3].set(-xu, lv.skirtBot, zEnd);
    B.quad(P, [down, down, down, down], UNDER, false);
    for (const bg of lay.bogies) {
      const zc = lay.flipped ? -bg.z : bg.z;
      box(B, 0, 0.36, zc, 1.0, 0.3, 1.25, UNDER, false);
    }
    // dark equipment box between the roof fairings (long modules; only visible from above)
    const zr0 = -1.6, zr1 = 1.6;
    if (lay.kind === 'long') {
      P[0].set(-0.5, lv.top + 0.012, zr0);
      P[1].set(0.5, lv.top + 0.012, zr0);
      P[2].set(0.5, lv.top + 0.012, zr1);
      P[3].set(-0.5, lv.top + 0.012, zr1);
      B.quad(P, [up, up, up, up], ROOFBOX, false);
    }
  });

  // ── bellows: one ring per joint, bound to the end bones of both modules ──
  B.flip = false;
  for (let j = 0; j < layouts.length - 1; j++) {
    const ba = bl.joint(j, 0), bb = bl.joint(j, 1);
    const ins = 0.05;
    const P = [v3(), v3(), v3(), v3()], N = [v3(), v3(), v3(), v3()];
    for (let i = 0; i < NR - 1; i++) {
      const r0 = rows[i], r1 = rows[i + 1];
      if (r1.y < p.lv.skirtBot + 0.05) continue;
      P[0].set(r0.x - r0.nx * ins, r0.y - r0.ny * ins, 0);
      P[1].copy(P[0]);
      P[2].set(r1.x - r1.nx * ins, r1.y - r1.ny * ins, 0);
      P[3].copy(P[2]);
      N[0].set(r0.nx, r0.ny, 0);
      N[1].copy(N[0]);
      N[2].set(r1.nx, r1.ny, 0);
      N[3].copy(N[2]);
      // bind pose is degenerate (both ends at z = 0 in their bone frames): orient with the outward normal using a
      // nominal gap along +z (module a in front, module b behind)
      const o = _n.set(0, 0, 0);
      _a.set(0, 0, 0.3); // P1 - P0 nominal
      _b.subVectors(P[2], P[0]).add(_a);
      o.crossVectors(_a, _b);
      const sign = o.dot(N[0]) < 0 ? -1 : 1;
      B.quad(P, N, BELLOWS, true, [ba, bb, bb, ba], new Vector3().copy(o).multiplyScalar(sign));
    }
  }

  // ── pantograph (real parts, cheap tessellation) on its link bones ──
  const pg = pantographGeometry(true);
  B.geometry(pg.base, bl.panto, 0.7, 0.45);
  B.geometry(pg.lower, bl.panto + 1, 0.7, 0.45);
  B.geometry(pg.upper, bl.panto + 2, 0.7, 0.45);
  B.geometry(pg.head, bl.panto + 3, 0.7, 0.45);
  return B.build();
}

/** Axis-aligned box (4 sides + top), centred at (x, y, z) with half sizes. */
function box(B: FarBuilder, x: number, y: number, z: number, hx: number, hy: number, hz: number, s: Surf, top: boolean): void {
  const P = [v3(), v3(), v3(), v3()];
  const nx = new Vector3(1, 0, 0), nz = new Vector3(0, 0, 1), nzm = new Vector3(0, 0, -1), ny = new Vector3(0, 1, 0);
  P[0].set(x + hx, y - hy, z - hz);
  P[1].set(x + hx, y - hy, z + hz);
  P[2].set(x + hx, y + hy, z + hz);
  P[3].set(x + hx, y + hy, z - hz);
  B.quad(P, [nx, nx, nx, nx], s, true);
  for (const [zz, n] of [[z + hz, nz], [z - hz, nzm]] as [number, Vector3][]) {
    P[0].set(x - hx, y - hy, zz);
    P[1].set(x + hx, y - hy, zz);
    P[2].set(x + hx, y + hy, zz);
    P[3].set(x - hx, y + hy, zz);
    B.quad(P, [n, n, n, n], s, false);
  }
  if (top) {
    P[0].set(x - hx, y + hy, z - hz);
    P[1].set(x + hx, y + hy, z - hz);
    P[2].set(x + hx, y + hy, z + hz);
    P[3].set(x - hx, y + hy, z + hz);
    B.quad(P, [ny, ny, ny, ny], s, false);
  }
}

/** Cab nose surface, lamps, LED corner lines, destination display and the TEC wordmark on the cheeks. */
function buildNose(B: FarBuilder, p: Profile, lay: ModuleLayout): void {
  const rows = p.rows;
  const NR = rows.length;
  const L = lay.L;
  const tauB = 1 - p.thetaB / (Math.PI / 2);
  // columns: front arc, corner fillet (plan parameter θ), then stretch columns up to the straight side wall
  type Col = { k: 'nose' | 'stretch'; t: number };
  const cols: Col[] = [];
  const nA = 7, nF = 3, nS = 3;
  for (let k = 0; k < nA; k++) cols.push({ k: 'nose', t: (Math.PI / 2) * (1 - (tauB * k) / nA) });
  for (let k = 0; k <= nF; k++) cols.push({ k: 'nose', t: (Math.PI / 2) * (1 - tauB - ((1 - tauB) * k) / nF) });
  for (let k = 1; k <= nS; k++) cols.push({ k: 'stretch', t: k / nS });
  const NC = cols.length;
  const G: Vector3[][] = [], GN: Vector3[][] = [], LV: [number, number, number][][] = [];
  for (let i = 0; i < NR; i++) {
    const r = rows[i];
    const zSb = lay.noseZ0 - NOSE.len + (r.zS ?? 0);
    G.push([]);
    GN.push([]);
    LV.push([]);
    for (const c of cols) {
      const v = new Vector3();
      let wRel: number;
      if (c.k === 'nose') {
        nosePoint(p, r, c.t, lay.noseZ0, v);
        wRel = noseArc(r, c.t) - (r.wArch ?? 0);
      } else {
        v.set(r.x, r.y, zSb + (lay.noseZ0 - zSb) * c.t);
        wRel = (r.wSide ?? 0) - (r.wArch ?? 0) + (v.z - zSb);
      }
      G[i].push(v);
      GN[i].push(new Vector3());
      LV[i].push([v.z + L / 2, wRel, r.s - p.sCap]);
    }
  }
  // normals by finite differences, turned outward (away from a point inside the cab)
  const inside = new Vector3(0, p.lv.FL + 1.4, lay.noseZ0 + 0.8);
  const du = new Vector3(), dv = new Vector3(), mir = new Vector3(), out = new Vector3();
  for (let i = 0; i < NR; i++)
    for (let j = 0; j < NC; j++) {
      du.subVectors(G[Math.min(NR - 1, i + 1)][j], G[Math.max(0, i - 1)][j]);
      let c0: Vector3;
      if (j === 0) {
        mir.copy(G[i][Math.min(1, NC - 1)]);
        mir.x = -mir.x;
        c0 = mir;
      } else c0 = G[i][j - 1];
      dv.subVectors(G[i][Math.min(NC - 1, j + 1)], c0);
      const n = GN[i][j].crossVectors(du, dv);
      if (n.lengthSq() < 1e-12) n.set(0, 1, 0);
      n.normalize();
      if (n.dot(out.subVectors(G[i][j], inside)) < 0) n.negate();
    }
  const P = [v3(), v3(), v3(), v3()], N = [v3(), v3(), v3(), v3()];
  for (let i = 0; i < NR - 1; i++)
    for (let j = 0; j < NC - 1; j++) {
      const a = LV[i][j], b = LV[i][j + 1], c = LV[i + 1][j + 1], d = LV[i + 1][j];
      const zl = (a[0] + b[0] + c[0] + d[0]) / 4, wRel = (a[1] + b[1] + c[1] + d[1]) / 4, sRel = (a[2] + b[2] + c[2] + d[2]) / 4;
      const y = (rows[i].y + rows[i + 1].y) / 2;
      let s = cabSurf(zl, y, wRel, sRel, L);
      // louvre grille in the black cap above the windscreen
      if (s === BLACK && sRel > -0.3 && sRel < -0.1 && wRel < -0.35) s = GRILLE;
      P[0].copy(G[i][j]);
      P[1].copy(G[i][j + 1]);
      P[2].copy(G[i + 1][j + 1]);
      P[3].copy(G[i + 1][j]);
      N[0].copy(GN[i][j]);
      N[1].copy(GN[i][j + 1]);
      N[2].copy(GN[i + 1][j + 1]);
      N[3].copy(GN[i + 1][j]);
      B.quad(P, N, s);
    }

  // ── lamps (decals 15 mm proud of the skin) ──
  const OFF = 0.015;
  const row: Row = { s: 0, x: 0, y: 0, nx: 0, ny: 0, b: 0 };
  const onNose = (wRel: number, y: number, pos: Vector3, n: Vector3) => {
    p.atY(y, row);
    const th = thetaAtArc(p, y, Math.max(0, wRel + archArc(p, y)));
    noseFrame(p, lay.noseZ0, y, th, pos, n);
  };
  const upV = new Vector3(0, 1, 0);
  const dot = (wRel: number, y: number, sx: number, sy: number, s: Surf) => {
    const c = new Vector3(), n = new Vector3();
    onNose(wRel, y, c, n);
    const u = new Vector3().crossVectors(upV, n).normalize();
    const v = new Vector3().crossVectors(n, u).normalize();
    c.addScaledVector(n, OFF);
    P[0].copy(c).addScaledVector(u, -sx).addScaledVector(v, -sy);
    P[1].copy(c).addScaledVector(u, sx).addScaledVector(v, -sy);
    P[2].copy(c).addScaledVector(u, sx).addScaledVector(v, sy);
    P[3].copy(c).addScaledVector(u, -sx).addScaledVector(v, sy);
    for (const q of N) q.copy(n);
    B.quad(P, N, s);
  };
  const base = B.end * 8;
  const dots = lampDots();
  const avg = (kind: number): [number, number] => {
    const d = dots.filter((q) => q[2] === kind);
    return [d.reduce((a, q) => a + q[0], 0) / d.length, d.reduce((a, q) => a + q[1], 0) / d.length];
  };
  const head = avg(3), main = avg(2), tail = avg(0);
  dot(head[0], head[1], 0.085, 0.06, lampSurf(base, 0.45, true));
  dot(main[0], main[1], 0.06, 0.045, lampSurf(base + 5, 0.45, true));
  dot(tail[0], tail[1], 0.05, 0.05, lampSurf(base + 7, 0.9, false));

  // LED corner line along the iso-line sdMask = 0.042 (top of the mask down and round the lower corner)
  {
    const pts: [number, number][] = [];
    const Q: [number, number] = [-1.0, 1.25];
    const nRay = 14;
    for (let k = 0; k <= nRay; k++) {
      const ang = (12 - (72 * k) / nRay) * (Math.PI / 180);
      const dw = Math.cos(ang), dy = Math.sin(ang);
      let lo = 0, hi = 2.5;
      for (let it = 0; it < 40; it++) {
        const m = (lo + hi) / 2;
        if (sdMask(Q[1] + dy * m, Q[0] + dw * m) > 0.042) hi = m;
        else lo = m;
      }
      const w = Q[0] + dw * lo, y = Q[1] + dy * lo;
      if (y <= LIV.gBot - 0.015 && w >= -0.78) pts.push([w, y]);
    }
    const s = lampSurf(base + 2, 0.7, false);
    const A = new Vector3(), An = new Vector3(), C = new Vector3(), Cn = new Vector3(), seg = new Vector3(), perp = new Vector3();
    const hw = 0.022;
    for (let k = 0; k < pts.length - 1; k++) {
      onNose(pts[k][0], pts[k][1], A, An);
      onNose(pts[k + 1][0], pts[k + 1][1], C, Cn);
      A.addScaledVector(An, OFF);
      C.addScaledVector(Cn, OFF);
      seg.subVectors(C, A);
      perp.crossVectors(An, seg).normalize().multiplyScalar(hw);
      P[0].copy(A).sub(perp);
      P[1].copy(A).add(perp);
      P[2].copy(C).add(perp);
      P[3].copy(C).sub(perp);
      N[0].copy(An);
      N[1].copy(An);
      N[2].copy(Cn);
      N[3].copy(Cn);
      B.quad(P, N, s);
    }
  }

  // ── destination display behind the top of the windscreen (centred: not mirrored) ──
  {
    const yD = p.lv.screenTop - 0.27;
    const c = new Vector3(), n = new Vector3();
    noseFrame(p, lay.noseZ0, yD, Math.PI / 2, c, n);
    c.addScaledVector(n, 0.012);
    const u = new Vector3(1, 0, 0);
    const v = new Vector3().crossVectors(n, u).normalize();
    const sx = 0.47, sy = 0.075;
    P[0].copy(c).addScaledVector(u, -sx).addScaledVector(v, -sy);
    P[1].copy(c).addScaledVector(u, sx).addScaledVector(v, -sy);
    P[2].copy(c).addScaledVector(u, sx).addScaledVector(v, sy);
    P[3].copy(c).addScaledVector(u, -sx).addScaledVector(v, sy);
    for (const q of N) q.copy(n);
    B.quad(P, N, DISPLAY, false);
  }

  // ── TEC wordmark on both cheeks (bold italic red letters crossed by a yellow bar), reading left to right ──
  {
    const [z0, z1, y0, y1] = LIV.tecBig;
    // strokes in the box (u across, v up), letters T, E, C
    const red: [number, number, number, number][] = [
      [0.13, 0.37, 0.72, 0.86], [0.22, 0.28, 0.2, 0.86], // T
      [0.4, 0.46, 0.2, 0.86], [0.4, 0.63, 0.72, 0.86], [0.4, 0.6, 0.2, 0.34], // E
      [0.67, 0.73, 0.2, 0.86], [0.67, 0.93, 0.72, 0.86], [0.67, 0.93, 0.2, 0.34], // C
    ];
    const yellow: [number, number, number, number][] = [[0.05, 1.0, 0.47, 0.6]];
    for (const side of [1, -1]) {
      const pt = (u: number, v: number, out: Vector3, n: Vector3, off: number) => {
        const uu = u + (v - 0.53) * 0.09; // italic slant
        const zlv = side > 0 ? z1 - uu * (z1 - z0) : z0 + uu * (z1 - z0);
        const y = y0 + v * (y1 - y0);
        p.atY(y, row);
        n.set(side * row.nx, row.ny, 0);
        out.set(side * row.x, y, zlv - L / 2).addScaledVector(n, off);
      };
      const strokes = (list: [number, number, number, number][], s: Surf, off: number) => {
        for (const [ua, ub, va, vb] of list) {
          pt(ua, va, P[0], N[0], off);
          pt(ub, va, P[1], N[1], off);
          pt(ub, vb, P[2], N[2], off);
          pt(ua, vb, P[3], N[3], off);
          B.quad(P, N, s, false);
        }
      };
      strokes(red, TEC_RED, 0.012);
      strokes(yellow, TEC_YELLOW, 0.018);
    }
  }
}

/** Per-tram material of the far LOD (vertex colours + per-vertex PBR + lamp / saloon emission from the tram uniforms). */
export function farMaterial(U: TramUniforms): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color: 0xffffff, vertexColors: true, metalness: 1, roughness: 1 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uLamp = U.uLamp;
    sh.uniforms.uSaloon = U.uSaloon;
    sh.vertexShader =
      `attribute vec4 farPbr;\nuniform vec3 uLamp[${LAMP_COUNT}];\nuniform vec3 uSaloon;\nvarying vec2 vFarMR;\nvarying vec3 vFarEmi;\n` +
      sh.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vFarMR = farPbr.xy;
vFarEmi = vec3(0.0);
if (farPbr.z > ${E_SALOON - 0.5} && farPbr.z < ${E_SALOON + 0.5}) vFarEmi = uSaloon * farPbr.w;
else if (farPbr.z > ${E_DISPLAY - 0.5}) vFarEmi = vec3(1.0, 0.42, 0.04) * farPbr.w;
else if (farPbr.z > -0.5) vFarEmi = uLamp[int(farPbr.z + 0.5)] * farPbr.w;`,
      );
    sh.fragmentShader =
      'varying vec2 vFarMR;\nvarying vec3 vFarEmi;\n' +
      sh.fragmentShader
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = vFarMR.x;')
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = vFarMR.y;')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vFarEmi;');
  };
  m.customProgramCacheKey = () => 'tramFar';
  return m;
}

export { GAP };

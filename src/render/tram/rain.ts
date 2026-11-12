/**
 * Windscreen water and wipers. A CPU "time since wiped" grid (128×64, metric windscreen space: 2.9 m × 1.75 m)
 * is uploaded as a texture; the windscreen shader (materials.ts, TRAM_RAIN) spawns procedural drops whose
 * appearance threshold is that age, so water accumulates with env.rain and is cleared exactly where the blades
 * swept. One large wiper (photos: pivot low right of centre, parked upright along the right-hand pillar), blade geometry
 * projected onto the curved, raked glass every frame (no allocation).
 */
import { BufferAttribute, BufferGeometry, DataTexture, DynamicDrawUsage, Group, type Material, Mesh, Vector3 } from 'three';
import type { ModuleLayout, Profile, Row } from './body.ts';
import { nosePoint } from './body.ts';

const GW = 128, GH = 64;
const MW = 2.9, MH = 1.75; // metric extent of the wipe map
const MAX_AGE = 40; // "rain-seconds" encoded in the texture
const CENTER = 1.45;
// Photos (docs/reference/photos/ref14.jpg, ref2.jpg): ONE wiper, pivot on the bottom edge right of centre (u ≈ 2.0 m,
// seen from the driver's seat; on the left of a photo taken from the front), parked almost upright alongside the
// right-hand pillar so it stays out of the driver's line of sight; it sweeps leftwards across the driver's field.
// (A single straight arm + blade: the pivot sits a little closer to the pillar than on the real car so that the
// straight blade hugs the pillar the way the real cranked arm does.)
const PIVOT_U = 2.2;
const PARK = 0.3; // rad from vertical, toward the right-hand pillar
const OUT = -1.32; // end of the stroke, toward the left

interface Wiper {
  pivot: [number, number]; // metric (u, v)
  r0: number;
  r1: number;
  out: number; // end-of-stroke angle (rad from vertical)
  park: number; // parked angle
  a: number; // current angle
  pa: number; // previous angle
}

export class RainScreen {
  readonly root = new Group();
  meshes = 0;
  private tex: DataTexture | null;
  private age = new Float32Array(GW * GH);
  private cellAng: Float32Array[] = [];
  private cellRad: Float32Array[] = [];
  private wipers: Wiper[];
  private angle = 0; // stroke position 0 (parked, pointing left, horizontal) .. 1
  private prevAngle = this.angle;
  private phase = 0; // 0..1 cycle
  private pause = 0;
  private geo: BufferGeometry;
  private pos: Float32Array;
  private nrm: Float32Array;
  private p: Profile;
  private lay: ModuleLayout;
  private row: Row = { s: 0, x: 0, y: 0, nx: 0, ny: 0, b: 0 };
  private vCum: Float32Array; // centreline arc length table: v(y)
  private yTab: Float32Array;
  private tmp = new Vector3();
  private tmp2 = new Vector3();
  private dirty = true;

  constructor(p: Profile, lay: ModuleLayout, tex: DataTexture | null, plastic: Material, cheap: boolean) {
    this.p = p;
    this.lay = lay;
    this.tex = tex;
    const lv = p.lv;
    // centreline v(y) table
    const N = 64;
    this.yTab = new Float32Array(N);
    this.vCum = new Float32Array(N);
    let prev = new Vector3();
    for (let i = 0; i < N; i++) {
      const y = lv.screenBot + ((lv.screenTop - lv.screenBot) * i) / (N - 1);
      p.atY(y, this.row);
      const pt = nosePoint(p, this.row, Math.PI / 2, lay.noseZ0, new Vector3());
      this.yTab[i] = y;
      this.vCum[i] = i === 0 ? 0 : this.vCum[i - 1] + pt.distanceTo(prev);
      prev = pt;
    }
    this.wipers = [{ pivot: [PIVOT_U, -0.02], r0: 0.1, r1: 1.12, out: OUT, park: PARK, a: PARK, pa: PARK }];
    for (const w of this.wipers) {
      const A = new Float32Array(GW * GH), R = new Float32Array(GW * GH);
      for (let j = 0; j < GH; j++)
        for (let i = 0; i < GW; i++) {
          const u = ((i + 0.5) / GW) * MW - w.pivot[0], v = ((j + 0.5) / GH) * MH - w.pivot[1];
          A[j * GW + i] = Math.atan2(u, v); // angle from vertical, positive to the right
          R[j * GW + i] = Math.hypot(u, v);
        }
      this.cellAng.push(A);
      this.cellRad.push(R);
    }
    // blade + arm geometry: per wiper, NB points along blade (2 verts each: front/back strip) + arm strip
    const NB = cheap ? 6 : 12;
    const nv = this.wipers.length * (NB * 2 + 4) * 2;
    this.pos = new Float32Array(nv * 3);
    this.nrm = new Float32Array(nv * 3);
    const idx: number[] = [];
    const per = (NB * 2 + 4) * 2;
    for (let w = 0; w < this.wipers.length; w++) {
      const b0 = w * per;
      // blade: NB segments, two strips (rubber low + spine high) as a thin ribbon pair
      for (let s = 0; s < 2; s++) {
        const o = b0 + s * (NB * 2 + 4);
        for (let k = 0; k < NB - 1; k++) {
          const a = o + k * 2;
          idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
        }
        const a = o + NB * 2;
        idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
      }
    }
    this.NB = NB;
    const g = new BufferGeometry();
    const pa = new BufferAttribute(this.pos, 3);
    pa.setUsage(DynamicDrawUsage);
    const na = new BufferAttribute(this.nrm, 3);
    na.setUsage(DynamicDrawUsage);
    g.setAttribute('position', pa);
    g.setAttribute('normal', na);
    const col = new Float32Array(nv * 3).fill(0.04);
    g.setAttribute('color', new BufferAttribute(col, 3));
    g.setIndex(idx);
    this.geo = g;
    const mesh = new Mesh(g, plastic);
    mesh.frustumCulled = false;
    mesh.name = 'wipers';
    this.root.add(mesh);
    this.meshes = 1;
    this.layoutBlades();
  }
  private NB = 12;

  /** Metric windscreen coordinates (u from left edge, v up from the screen bottom) → point + normal on the glass. */
  private screenPoint(u: number, v: number, out: Vector3, nout: Vector3): void {
    const p = this.p, lv = p.lv;
    // y from v (table inversion)
    let y = lv.screenBot;
    const vt = this.vCum;
    if (v <= 0) y = lv.screenBot + v * 0.9;
    else if (v >= vt[vt.length - 1]) y = lv.screenTop;
    else
      for (let i = 1; i < vt.length; i++)
        if (vt[i] >= v) {
          const t = (v - vt[i - 1]) / (vt[i] - vt[i - 1]);
          y = this.yTab[i - 1] + (this.yTab[i] - this.yTab[i - 1]) * t;
          break;
        }
    p.atY(Math.max(lv.skirtTop, y), this.row);
    if (v < 0) this.row.y = y;
    // θ from horizontal arc length |u - centre|
    const target = Math.abs(u - CENTER);
    const side = u < CENTER ? -1 : 1;
    let theta = Math.PI / 2, acc = 0;
    nosePoint(p, this.row, theta, this.lay.noseZ0, out);
    const step = 0.01;
    while (acc < target && theta > 0.02) {
      const nt = theta - step;
      nosePoint(p, this.row, nt, this.lay.noseZ0, this.tmp2);
      const d = this.tmp2.distanceTo(out);
      if (acc + d >= target) {
        const f = (target - acc) / d;
        out.lerp(this.tmp2, f);
        theta = theta - step * f;
        acc = target;
        break;
      }
      acc += d;
      out.copy(this.tmp2);
      theta = nt;
    }
    // normal from local finite differences
    nosePoint(p, this.row, Math.max(0.01, theta - 0.01), this.lay.noseZ0, this.tmp2);
    const tx = this.tmp2.x - out.x, tz = this.tmp2.z - out.z;
    // horizontal tangent (tx, 0, tz) → outward normal in plan; tilt by the rake (profile normal ny)
    const hl = Math.hypot(tx, tz) || 1;
    let nx = tz / hl, nz = -tx / hl;
    if (nz > 0) {
      nx = -nx;
      nz = -nz;
    }
    const ny = 0.32;
    nout.set(nx, ny, nz).normalize();
    out.x *= side;
    nout.x *= side;
  }

  private layoutBlades(): void {
    const NB = this.NB, per = (NB * 2 + 4) * 2;
    const P = this.pos, N = this.nrm;
    const n = this.tmp;
    for (let w = 0; w < this.wipers.length; w++) {
      const W = this.wipers[w];
      const sa = Math.sin(W.a), ca = Math.cos(W.a);
      for (let s = 0; s < 2; s++) {
        const o = (w * per + s * (NB * 2 + 4)) * 3;
        const lift = s === 0 ? 0.012 : 0.03;
        const half = s === 0 ? 0.006 : 0.012;
        for (let k = 0; k < NB + 2; k++) {
          // k < NB: blade points; NB, NB+1: arm (from pivot to blade start)
          let r: number;
          if (k < NB) r = W.r0 + 0.12 + ((W.r1 - W.r0 - 0.12) * k) / (NB - 1);
          else r = k === NB ? 0 : W.r0 + 0.12;
          const u = W.pivot[0] + sa * r, v = W.pivot[1] + ca * r;
          this.screenPoint(u, v, this._p, n);
          // perpendicular across the blade in screen plane ≈ (cos, -sin) in (u, v) → approximate with horizontal/vertical mix
          for (let e = 0; e < 2; e++) {
            const sgn = e === 0 ? -1 : 1;
            const i = o + (k * 2 + e) * 3;
            const across = (k < NB ? half : 0.01) * sgn;
            P[i] = this._p.x + n.x * lift + ca * across * (this._p.x >= 0 ? 1 : 1);
            P[i + 1] = this._p.y + n.y * lift - sa * across;
            P[i + 2] = this._p.z + n.z * lift;
            N[i] = n.x;
            N[i + 1] = n.y;
            N[i + 2] = n.z;
          }
        }
      }
    }
    (this.geo.getAttribute('position') as BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('normal') as BufferAttribute).needsUpdate = true;
  }
  private _p = new Vector3();

  /** wiper: 0 off, 1 slow, 2 fast. rain 0..1. */
  update(wiper: number, rain: number, _v: number, dt: number): void {
    this.prevAngle = this.angle;
    if (wiper > 0 || this.phase > 0) {
      if (this.pause > 0) this.pause -= dt;
      else {
        const period = wiper === 2 ? 1.05 : 1.6;
        this.phase += dt / period;
        if (this.phase >= 1) {
          this.phase = wiper > 0 ? this.phase - 1 : 0;
          if (wiper === 1) this.pause = 0.35;
        }
      }
      this.angle = 0.5 - 0.5 * Math.cos(this.phase * Math.PI * 2); // stroke 0 → 1 → 0
    } else this.angle = 0;
    for (const w of this.wipers) {
      w.pa = w.a;
      w.a = w.park + (w.out - w.park) * this.angle;
    }
    if (this.angle !== this.prevAngle || this.dirty) {
      this.layoutBlades();
      this.dirty = false;
    }
    if (!this.tex) return;
    // water accumulation + wiping
    const A = this.age;
    const add = dt * rain * 2.2;
    const moving = this.angle !== this.prevAngle;
    const data = this.tex.image.data as Uint8Array;
    if (add === 0 && !moving) return;
    for (let k = 0; k < A.length; k++) {
      let a = A[k] + add;
      if (moving)
        for (let w = 0; w < this.wipers.length; w++) {
          const W = this.wipers[w];
          const ang = this.cellAng[w][k], rad = this.cellRad[w][k];
          const lo = (W.a < W.pa ? W.a : W.pa) - 0.025, hi = (W.a > W.pa ? W.a : W.pa) + 0.025;
          if (ang >= lo && ang <= hi && rad >= W.r0 && rad <= W.r1) a = 0;
        }
      if (a > MAX_AGE) a = MAX_AGE;
      A[k] = a;
      data[k] = (a / MAX_AGE) * 255;
    }
    this.tex.needsUpdate = true;
  }

  dispose(): void {
    this.geo.dispose();
  }
}

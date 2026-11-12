/**
 * Driver's cab (CAF Urbos layout as documented in docs/reference/vehicle.md §5): raised cab floor, low curved
 * dark-grey desk following the windscreen, central instrument hood with two TFT displays, labelled backlit
 * pushbutton rows (centre + left wing), right-hand armrest console with the combined traction/brake master
 * controller, red emergency mushroom and reverser key, A-pillar camera monitors, roller sun blind, driver's
 * seat, glazed bulkhead with the cab door. Also the exterior front lamps and the LED destination sign
 * (shared by both variants).
 */
import {
  BoxGeometry,
  CanvasTexture,
  CatmullRomCurve3,
  TubeGeometry,
  ExtrudeGeometry,
  Shape,
  ShapeGeometry,
  CylinderGeometry,
  Group,
  type Material,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  SphereGeometry,
  SRGBColorSpace,
  type Texture,
  Vector3,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { TramControlState, TramState } from '../../core/contracts.ts';
import { archArc, type ModuleLayout, noseFrame, type Profile, type Row, thetaAtArc } from './body.ts';
import { Bucket, type Buckets, mat, type Rect } from './geom.ts';
import { lin } from './geom.ts';
import { LAMP, PANEL } from './lamps.ts';
import { LIV, NOSE } from './livery.ts';
import { ATLAS, CABDISP, DISP, type LabelName } from './textures.ts';

const DESK = 0x2b2d31;
const DESK_DARK = 0x1c1d20;
const CAB_RISE = 0.25; // cab floor above saloon floor
/** right armrest console (master controller): centre x, top height above the cab floor, z offset from the eye */
const CON = { x: 0.5, top: 0.76, dz: -0.34, len: 0.62 };
/** master controller pivot, relative to the console centre (z toward the desk) */
const MC_DZ = -0.17;
const MUSH = { x: 0.22, dz: -0.66 };

export interface CabGeomOpts {
  cheap: boolean;
  end: 0 | 1;
}

/** Orientation matrix whose local +Y is `n` and local −Z faces roughly `fwd`. */
function frameAt(pos: Vector3, n: Vector3, fwdHint = new Vector3(0, 0, -1)): Matrix4 {
  const y = n.clone().normalize();
  const x = Math.abs(y.y) < 0.9 ? new Vector3().crossVectors(new Vector3(0, 1, 0), y).normalize() : new Vector3().crossVectors(y, fwdHint).normalize();
  if (x.lengthSq() < 1e-6) x.set(1, 0, 0);
  const z = new Vector3().crossVectors(x, y).normalize();
  return new Matrix4().makeBasis(x, y, z).setPosition(pos);
}

/** Eye point (build frame, above rail). */
export function cabEyePoint(p: Profile, lay: ModuleLayout): Vector3 {
  return new Vector3(0, p.lv.FL + CAB_RISE + 1.22, lay.noseZ0 - NOSE.len + 1.32);
}

// ───────────────────────── exterior front: LED sign, fleet number ─────────────────────────
// (front lamps, mask, arch and lettering are drawn by the livery shader, see livery.ts)

/** z (build frame) of the windscreen centre line at height y. */
function screenZ(p: Profile, lay: ModuleLayout, y: number): number {
  const pos = new Vector3(), n = new Vector3();
  noseFrame(p, lay.noseZ0, y, Math.PI / 2, pos, n);
  return pos.z;
}

export function buildFront(p: Profile, lay: ModuleLayout, B: Buckets, _o: CabGeomOpts): void {
  const lv = p.lv;
  // amber LED destination sign: vertical box hanging behind the top of the raked windscreen
  const h = 0.17, w = 0.98;
  const yD = lv.screenTop - 0.27;
  const zD = screenZ(p, lay, yD + h / 2) + 0.025;
  B.get('display').add(new PlaneGeometry(w - 0.04, h - 0.03), mat(0, yD, zD - 0.001, 0, Math.PI), { rect: DISP.front });
  B.get('plastic').add(new BoxGeometry(w, h, 0.07), mat(0, yD, zD + 0.035), { color: 0x0a0a0b });
  // dark band behind the top of the glass (sign housing / sun visor), following the screen in plan; around the sign
  // itself it stays at the sides so the sign shows through
  {
    const b = B.get('plastic');
    const col = lin(0x0b0c0e);
    const pos = new Vector3(), n = new Vector3();
    const strip = (y0: number, y1: number, xMin: number) => {
      const NT = 16, NY = 3;
      for (const side of [-1, 1]) {
        const base = b.vertexCount;
        const xs: number[] = [];
        for (let iy = 0; iy <= NY; iy++)
          for (let k = 0; k <= NT; k++) {
            const th = Math.PI / 2 - ((Math.PI / 2 - 0.5) * k) / NT;
            noseFrame(p, lay.noseZ0, y0 + ((y1 - y0) * iy) / NY, th, pos, n);
            pos.addScaledVector(n, -0.03);
            xs.push(pos.x);
            b.vert([pos.x * side, pos.y, pos.z], [n.x * side, n.y, n.z], 0, 0, col, [0, 0, 0, 0]);
          }
        for (let iy = 0; iy < NY; iy++)
          for (let k = 0; k < NT; k++) {
            const a = base + iy * (NT + 1) + k, c = a + NT + 1;
            if (xs[iy * (NT + 1) + k + 1] < xMin) continue;
            if (side > 0) b.quad(a, c, c + 1, a + 1);
            else b.quad(a, a + 1, c + 1, c);
          }
      }
    };
    strip(yD + h / 2 - 0.01, lv.screenTop + 0.02, -1);
    strip(yD - h / 2 - 0.08, yD + h / 2, w / 2 + 0.03);
  }
  // fleet number: white numerals right of the sign (seen from outside), on the inside of the glass
  const yF = yD - 0.01;
  const zF = screenZ(p, lay, yF) + 0.03;
  B.get('decal').add(new PlaneGeometry(0.17, 0.085), mat(-0.66, yF, zF, -0.5, Math.PI), { rect: DISP.fleet });
}

/** Side marker / indicator repeaters near the module ends, low on the body (all modules). */
export function buildSideMarkers(p: Profile, lay: ModuleLayout, B: Buckets): void {
  const lv = p.lv;
  const r: Row = { s: 0, x: 0, y: 0, nx: 0, ny: 0, b: 0 };
  const y = lv.skirtTop + 0.09;
  p.atY(y, r);
  const zs = lay.kind === 'cab' ? [lay.z1 - 0.35] : [lay.z0 + 0.3, lay.z1 - 0.3];
  for (const z of zs)
    for (const s of [-1, 1]) B.get('lamp').add(new BoxGeometry(0.01, 0.035, 0.09), mat(s * (r.x + 0.003), y, z), { color: 0x5a3a10, extra: [0, 0, LAMP.sideInd(s > 0 ? 1 : 0), 0] });
}

/**
 * Cheap variant: opaque cab bulkhead (dark on the cab side, full cross-section up to the roof) and a desk block, so
 * the lit saloon ceiling does not show through the windscreen as a white "lamp" (most visible at the rear end).
 */
export function buildCabProxy(p: Profile, lay: ModuleLayout, B: Buckets): void {
  const lv = p.lv;
  const I = B.get('interior');
  const cab = [0, 0, 1, 0] as const;
  const ins = 0.07;
  const half: [number, number][] = [];
  for (const r of p.rows) if (r.y >= lv.FL - 1e-3) half.push([Math.max(0, r.x - r.nx * ins), r.y - r.ny * ins]);
  const sh = new Shape();
  sh.moveTo(half[0][0], half[0][1]);
  for (const q of half.slice(1)) sh.lineTo(q[0], q[1]);
  for (let i = half.length - 1; i >= 0; i--) if (half[i][0] > 1e-3) sh.lineTo(-half[i][0], half[i][1]);
  // ShapeGeometry faces +z; turned to face the nose (−z)
  I.add(new ShapeGeometry(sh), mat(0, 0, lay.bulkhead, 0, Math.PI), { color: 0x2c2e32, extra: cab });
  const eye = cabEyePoint(p, lay);
  I.add(new BoxGeometry(2.1, 0.5, 0.75), mat(0, lv.FL + CAB_RISE + 0.55, eye.z - 0.55), { color: DESK, extra: cab });
  I.add(new BoxGeometry(2.2, 0.03, lay.bulkhead - (eye.z - 1.2)), mat(0, lv.FL + CAB_RISE, (lay.bulkhead + eye.z - 1.2) / 2), { color: 0x26272a, extra: cab });
}

// ───────────────────────── static cab interior ─────────────────────────

interface Btn {
  label: LabelName;
  lamp: number;
  color: number; // unlit cap colour
  round?: boolean;
}

/** Buttons on a planar panel; panel local frame: +Y normal, +X right, −Z away from the driver. */
function panel(B: Buckets, M: Matrix4, w: number, d: number, btns: (Btn | null)[], cols: number, panelLamps: boolean, cheap: boolean): void {
  const I = B.get('interior');
  I.add(new BoxGeometry(w, 0.02, d), M.clone().multiply(mat(0, -0.01, 0)), { color: DESK, rect: ATLAS.desk, extra: [0, 0, 1, 0] });
  const rows = Math.ceil(btns.length / cols);
  const cw = w / cols, rh = d / rows;
  btns.forEach((b, i) => {
    if (!b) return;
    const cx = -w / 2 + cw * (i % cols + 0.5);
    const cz = -d / 2 + rh * (Math.floor(i / cols) + 0.42);
    const seg = cheap ? 10 : 18;
    B.get('plastic').add(new CylinderGeometry(0.019, 0.021, 0.008, seg), M.clone().multiply(mat(cx, 0.004, cz)), { color: 0x111214 });
    const cap = b.round === false ? new RoundedBoxGeometry(0.026, 0.012, 0.026, 1, 0.004) : new CylinderGeometry(0.0135, 0.0135, 0.012, seg);
    B.get(panelLamps ? 'lamp' : 'plastic').add(cap, M.clone().multiply(mat(cx, 0.01, cz)), { color: b.color, extra: [0, 0, panelLamps ? b.lamp : 0, 0] });
    // label plate under the button
    const lab = ATLAS.label(b.label);
    I.add(new PlaneGeometry(Math.min(cw * 0.95, 0.07), 0.016), M.clone().multiply(mat(cx, 0.0015, cz + rh * 0.36, -Math.PI / 2)), { rect: lab, color: 0xffffff, extra: [0, 0, 1, 0] });
  });
}

export function buildCabStatic(p: Profile, lay: ModuleLayout, B: Buckets, o: CabGeomOpts): void {
  const lv = p.lv;
  const I = B.get('interior');
  const P = B.get('plastic');
  const pl = o.end === 0;
  const cf = lv.FL + CAB_RISE;
  const zBulk = lay.bulkhead;
  const r: Row = { s: 0, x: 0, y: 0, nx: 0, ny: 0, b: 0 };
  const xIn = (y: number) => p.atY(y, r).x - 0.07;
  const cab = [0, 0, 1, 0] as const;
  const pos = new Vector3(), n = new Vector3();

  // raised floor following the nose plan
  {
    const sh = new Shape();
    const pts: [number, number][] = [];
    const NT = 16;
    for (let k = 0; k <= NT; k++) {
      const th = Math.PI / 2 - (Math.PI / 2 * k) / NT;
      noseFrame(p, lay.noseZ0, cf, th, pos, n);
      pos.addScaledVector(n, -0.075);
      pts.push([Math.max(0, pos.x), pos.z]);
    }
    pts.push([xIn(cf) - 0.005, zBulk]);
    const all = [...pts, ...[...pts].reverse().map(([x, z]) => [-x, z] as [number, number])];
    sh.moveTo(all[0][0], -all[0][1]);
    for (const q of all.slice(1)) sh.lineTo(q[0], -q[1]);
    const g = new ExtrudeGeometry(sh, { depth: CAB_RISE, bevelEnabled: false, curveSegments: 1 });
    I.add(g, mat(0, lv.FL, 0, -Math.PI / 2), { color: 0x26272a, extra: cab });
  }

  // desk: curved top following the windscreen (grid over θ), front face down to the knee
  {
    const top = lv.screenBot - 0.02;
    const NT = o.cheap ? 8 : 18;
    const ths: number[] = [];
    for (let k = 0; k <= NT; k++) ths.push(Math.PI / 2 - ((Math.PI / 2 - (p.thetaA - 0.05)) * k) / NT);
    const b = new Bucket();
    const inner: Vector3[] = [], outer: Vector3[] = [];
    for (const th of ths) {
      noseFrame(p, lay.noseZ0, top, th, pos, n);
      const pin = pos.clone().addScaledVector(n, -0.08);
      pin.y = top;
      // depth toward the driver: deep in the centre, shallower on the wings
      const depth = 0.42 + 0.3 * Math.pow(Math.sin(th), 3);
      const hn = new Vector3(n.x, 0, n.z).normalize();
      const pout = pin.clone().addScaledVector(hn, -depth);
      pout.y = top - 0.04;
      inner.push(pin);
      outer.push(pout);
    }
    const col = lin(0x2b2d31);
    const D0 = ATLAS.desk;
    // fine-grain texture stretched once over the whole desk (the atlas region does not tile)
    const z0d = lay.noseZ0 - NOSE.len;
    const du = (x: number, z: number): [number, number] => {
      const fx = Math.min(1, Math.max(0, (x + 1.35) / 2.7)), fz = Math.min(1, Math.max(0, (z - z0d) / 2.4));
      return [D0[0] + 0.005 + (D0[2] - D0[0] - 0.01) * fx, D0[1] + 0.005 + (D0[3] - D0[1] - 0.01) * fz];
    };
    for (const side of [-1, 1]) {
      const base = b.vertexCount;
      const fy = cf + 0.62;
      for (let k = 0; k <= NT; k++) {
        const a = inner[k], c = outer[k];
        const ua = du(a.x * side, a.z), uc = du(c.x * side, c.z), uf = du(c.x * side, fy);
        b.vert([a.x * side, a.y, a.z], [0, 1, 0], ua[0], ua[1], col, cab);
        b.vert([c.x * side, c.y, c.z], [0, 1, 0], uc[0], uc[1], col, cab);
        // front face bottom
        b.vert([c.x * side, fy, c.z + 0.06], [-(c.x - a.x) * side, 0, -(c.z - a.z)], uf[0], uf[1], col, cab);
        b.vert([c.x * side, c.y, c.z], [-(c.x - a.x) * side, 0, -(c.z - a.z)], uc[0], uc[1], col, cab);
      }
      for (let k = 0; k < NT; k++) {
        const v0 = base + k * 4, v1 = base + (k + 1) * 4;
        if (side > 0) {
          b.quad(v0, v0 + 1, v1 + 1, v1);
          b.quad(v0 + 3, v0 + 2, v1 + 2, v1 + 3);
        } else {
          b.quad(v0, v1, v1 + 1, v0 + 1);
          b.quad(v0 + 3, v1 + 3, v1 + 2, v0 + 2);
        }
      }
    }
    // fix normals of the front face: recompute from geometry
    I.merge(b, null);
  }

  // central instrument hood with two displays (tilted toward the driver)
  const eye = cabEyePoint(p, lay);
  const hoodZ = eye.z - 0.6, hoodY = lv.screenBot + 0.06;
  const tilt = -0.95; // display plane tilt (rad from vertical, facing up/back)
  const H = mat(0, hoodY, hoodZ, tilt);
  I.add(new RoundedBoxGeometry(0.66, 0.24, 0.1, 2, 0.02), H.clone().multiply(mat(0, 0, -0.03)), { color: DESK_DARK, rect: ATLAS.desk, extra: cab });
  I.add(new BoxGeometry(0.7, 0.03, 0.14), H.clone().multiply(mat(0, 0.13, 0.0, 0.3)), { color: DESK_DARK, rect: ATLAS.desk, extra: cab }); // anti-glare visor
  const D = B.get('cabDisplay');
  D.add(new PlaneGeometry(0.3, 0.2), H.clone().multiply(mat(-0.163, 0, 0.022)), { rect: CABDISP.main });
  D.add(new PlaneGeometry(0.3, 0.2), H.clone().multiply(mat(0.163, 0, 0.022)), { rect: CABDISP.aux });
  P.add(new BoxGeometry(0.004, 0.2, 0.004), H.clone().multiply(mat(0, 0, 0.024)), { color: 0x0a0a0a });

  // button row under the displays (centre slope)
  const C = mat(0, hoodY - 0.12, hoodZ + 0.17, 0.42);
  panel(B, C, 0.6, 0.11, [
    { label: 'GONG', lamp: LAMP.panel(PANEL.bell), color: 0x5a5020 },
    { label: 'SABLE', lamp: LAMP.panel(PANEL.sand), color: 0x5a5020 },
    { label: 'FREIN RAIL', lamp: LAMP.panel(PANEL.trackBrake), color: 0x5a5020 },
    { label: 'PANTO', lamp: LAMP.panel(PANEL.pantoUp), color: 0x204a28 },
    { label: 'ÉCL. SALLE', lamp: LAMP.panel(PANEL.saloon), color: 0x204a28 },
    { label: 'ÉCL. CABINE', lamp: LAMP.panel(PANEL.cab), color: 0x204a28 },
    { label: 'DÉTRESSE', lamp: LAMP.panel(PANEL.hazard), color: 0x5a1a14 },
    { label: 'KLAXON', lamp: LAMP.panel(PANEL.horn), color: 0x5a5020 },
  ], 8, pl, o.cheap);
  // knob labels (rotary switches FEUX / ESSUIE-GL. are rig parts)
  panel(B, mat(0, hoodY - 0.175, hoodZ + 0.3, 0.3), 0.34, 0.07, [null, null], 2, pl, o.cheap);
  for (const [k, name] of [[-1, 'FEUX'], [1, 'ESSUIE-GL.']] as const) {
    I.add(new PlaneGeometry(0.07, 0.016), mat(k * 0.085, hoodY - 0.17, hoodZ + 0.33, 0.3 - Math.PI / 2), { rect: ATLAS.label(name), extra: cab });
    I.add(new PlaneGeometry(0.06, 0.014), mat(k * 0.085, hoodY - 0.163, hoodZ + 0.268, 0.3 - Math.PI / 2), { rect: ATLAS.label('0   1   2'), extra: cab });
  }

  // left wing panel: doors + indicators + status lamps
  const Lw = new Matrix4().makeRotationY(0.62).premultiply(mat(-0.5, lv.screenBot - 0.09, eye.z - 0.36)).multiply(mat(0, 0, 0, 0.3));
  panel(B, Lw, 0.36, 0.27, [
    { label: 'PORTES G', lamp: LAMP.panel(PANEL.doorL), color: 0x204a28 },
    { label: 'PORTES D', lamp: LAMP.panel(PANEL.doorR), color: 0x204a28 },
    { label: 'FERMETURE', lamp: LAMP.panel(PANEL.doorClose), color: 0x5a5020 },
    { label: 'CLIGNO G', lamp: LAMP.panel(PANEL.indL), color: 0x204a28, round: false },
    { label: 'CLIGNO D', lamp: LAMP.panel(PANEL.indR), color: 0x204a28, round: false },
    { label: 'DÉBLOCAGE', lamp: LAMP.panel(PANEL.stopReq), color: 0x5a5020 },
    { label: 'PORTES', lamp: LAMP.panel(PANEL.doorsOk), color: 0x204a28, round: false },
    { label: 'LIGNE', lamp: LAMP.panel(PANEL.line), color: 0x204a28, round: false },
    { label: 'BATTERIE', lamp: LAMP.panel(PANEL.battery), color: 0x5a5020, round: false },
    { label: 'DÉFAUT', lamp: LAMP.panel(PANEL.fault), color: 0x5a1a14, round: false },
    { label: 'VEILLE', lamp: LAMP.panel(PANEL.vigilance), color: 0x5a1a14, round: false },
    { label: 'ESSAI LAMPES', lamp: LAMP.panel(PANEL.headlights), color: 0x204a28 },
  ], 3, pl, o.cheap);
  I.add(new BoxGeometry(0.36, 0.5, 0.3), Lw.clone().multiply(mat(0, -0.27, 0.02)), { color: DESK, rect: ATLAS.desk, extra: cab });

  // right armrest console (master controller console)
  const Rc = mat(CON.x, cf + CON.top, eye.z + CON.dz);
  I.add(new RoundedBoxGeometry(0.24, CON.top, CON.len, 2, 0.03), Rc.clone().multiply(mat(0, -CON.top / 2, 0)), { color: DESK, rect: ATLAS.desk, extra: cab });
  // padded armrest behind the controller
  I.add(new RoundedBoxGeometry(0.15, 0.06, 0.26, 2, 0.025), Rc.clone().multiply(mat(0.02, 0.03, 0.17)), { rect: ATLAS.seatNavy, extra: cab });
  panel(B, Rc, 0.2, 0.6, [
    null, null,
    null, null,
    { label: 'FREIN PARC', lamp: LAMP.panel(PANEL.parkBrake), color: 0x5a5020 },
    { label: 'RADIO', lamp: LAMP.panel(PANEL.reverser), color: 0x204a28 },
    { label: 'CAMÉRAS', lamp: LAMP.panel(PANEL.reverser), color: 0x204a28 },
    { label: 'ARRÊT DEM.', lamp: LAMP.panel(PANEL.stopReq), color: 0x5a5020 },
  ], 2, pl, o.cheap);
  // master controller gate
  // controller gate: raised bezel with a slot along the console, notch scale
  I.add(new RoundedBoxGeometry(0.12, 0.03, 0.3, 2, 0.01), Rc.clone().multiply(mat(0, 0.012, MC_DZ)), { color: 0x16171a, rect: ATLAS.desk, extra: cab });
  P.add(new BoxGeometry(0.022, 0.006, 0.24), Rc.clone().multiply(mat(0, 0.028, MC_DZ)), { color: 0x030303 });
  for (let k = -5; k <= 5; k++) P.add(new BoxGeometry(0.018, 0.003, 0.004), Rc.clone().multiply(mat(0.04, 0.028, MC_DZ + k * 0.022)), { color: k === 0 ? 0xe8e8e8 : k < 0 ? 0x38c060 : 0xe08a2a });
  I.add(new PlaneGeometry(0.07, 0.016), Rc.clone().multiply(mat(-0.075, 0.03, MC_DZ - 0.1, -Math.PI / 2)), { rect: ATLAS.label('TRACTION'), extra: cab });
  I.add(new PlaneGeometry(0.07, 0.016), Rc.clone().multiply(mat(-0.075, 0.03, MC_DZ + 0.1, -Math.PI / 2)), { rect: ATLAS.label('FREIN'), extra: cab });
  // reverser key switch
  P.add(new CylinderGeometry(0.025, 0.025, 0.01, 16), Rc.clone().multiply(mat(-0.06, 0.005, 0.04)), { color: 0x9a9da0 });
  I.add(new PlaneGeometry(0.07, 0.016), Rc.clone().multiply(mat(-0.06, 0.002, 0.08, -Math.PI / 2)), { rect: ATLAS.label('AR  0  AV'), extra: cab });
  // emergency mushroom pod (front of console)
  I.add(new RoundedBoxGeometry(0.12, 0.1, 0.12, 2, 0.02), mat(MUSH.x, lv.screenBot - 0.05, eye.z + MUSH.dz), { color: 0xd9b400, extra: cab });
  I.add(new PlaneGeometry(0.07, 0.016), mat(MUSH.x, lv.screenBot + 0.001, eye.z + MUSH.dz + 0.05, -Math.PI / 2), { rect: ATLAS.label('URGENCE'), extra: cab });

  // A-pillars and windscreen header: trim following the inside of the silver arch, plus the header above the glass
  {
    const tube = (pts: Vector3[], rad: number, col: number) => {
      const c = new CatmullRomCurve3(pts);
      I.add(new TubeGeometry(c, o.cheap ? 8 : 20, rad, o.cheap ? 5 : 8, false), null, { color: col, rect: ATLAS.desk, extra: cab });
    };
    for (const side of [-1, 1]) {
      const pts: Vector3[] = [];
      for (let k = 0; k <= 10; k++) {
        const y = lv.screenBot - 0.05 + ((LIV.gTopY - 0.05 - (lv.screenBot - 0.05)) * k) / 10;
        noseFrame(p, lay.noseZ0, y, thetaAtArc(p, y, archArc(p, y)), pos, n);
        pos.addScaledVector(n, -0.1);
        pts.push(new Vector3(pos.x * side, pos.y, pos.z));
      }
      tube(pts, 0.07, 0x26282c);
    }
    const hp: Vector3[] = [];
    const yH = LIV.gTopY + 0.02;
    const wA = archArc(p, yH);
    for (let k = -8; k <= 8; k++) {
      const w = (wA * k) / 8;
      noseFrame(p, lay.noseZ0, yH, thetaAtArc(p, yH, Math.abs(w)), pos, n);
      pos.addScaledVector(n, -0.1);
      hp.push(new Vector3(pos.x * Math.sign(w || 1), pos.y, pos.z));
    }
    tube(hp, 0.06, 0x26282c);
  }

  // foot area: kick panel under the desk, footrest with the gong pedal and the dead-man pedal
  {
    const zk = eye.z - 0.72;
    I.add(new BoxGeometry(1.3, 0.62, 0.03), mat(0, cf + 0.31, zk), { color: DESK_DARK, rect: ATLAS.desk, extra: cab });
    I.add(new BoxGeometry(0.9, 0.04, 0.32), mat(0, cf + 0.09, zk + 0.18, 0.5), { color: 0x2a2b2e, rect: ATLAS.desk, extra: cab });
    for (const [x, col] of [[-0.18, 0x3a3b3e], [0.17, 0x3a3b3e]] as const) {
      I.add(new RoundedBoxGeometry(0.11, 0.025, 0.2, 2, 0.008), mat(x, cf + 0.15, zk + 0.2, 0.55), { color: col, extra: cab });
      for (let k = 0; k < 4; k++) P.add(new BoxGeometry(0.09, 0.004, 0.006), mat(x, cf + 0.165 - k * 0.022, zk + 0.13 + k * 0.04, 0.55), { color: 0x151516 });
    }
  }

  // A-pillar camera monitors (housing; screens are rig parts)
  for (const s of [-1, 1]) {
    const m = monitorFrame(p, lay, s);
    P.add(new RoundedBoxGeometry(0.21, 0.15, 0.04, 2, 0.01), m.clone().multiply(mat(0, 0, -0.022)), { color: 0x111214 });
    P.add(new CylinderGeometry(0.012, 0.012, 0.12, 8), m.clone().multiply(mat(0, -0.1, -0.04)), { color: 0x222222 });
  }

  // roller sun blind (housing + partly lowered light-grey blind)
  {
    const yb = lv.screenTop - 0.03;
    noseFrame(p, lay.noseZ0, yb, Math.PI / 2, pos, n);
    const m = frameAt(pos.clone().addScaledVector(n, -0.2), n).multiply(mat(0, 0, 0, -Math.PI / 2));
    P.add(new CylinderGeometry(0.035, 0.035, 1.5, 12), m.clone().multiply(mat(0, 0, -0.02, 0, 0, Math.PI / 2)), { color: 0x2a2b2e });
    P.add(new PlaneGeometry(1.42, 0.22), m.clone().multiply(mat(0, -0.12, 0.0, 0.18)), { color: 0x9a9ca0 });
    P.add(new PlaneGeometry(1.42, 0.22), m.clone().multiply(mat(0, -0.12, -0.001, 0.18, Math.PI)), { color: 0x9a9ca0 });
  }

  // driver's seat (grey fabric, pedestal)
  {
    const S = mat(0, cf, eye.z + 0.2);
    I.add(new CylinderGeometry(0.06, 0.12, 0.3, 14), S.clone().multiply(mat(0, 0.15, 0)), { color: 0x1a1b1d, extra: cab });
    I.add(new RoundedBoxGeometry(0.5, 0.11, 0.5, 2, 0.04), S.clone().multiply(mat(0, 0.38, -0.02)), { rect: ATLAS.seatNavy, extra: cab });
    I.add(new RoundedBoxGeometry(0.5, 0.66, 0.11, 2, 0.04), S.clone().multiply(mat(0, 0.8, 0.25, -0.16)), { rect: ATLAS.seatNavy, extra: cab });
    I.add(new RoundedBoxGeometry(0.3, 0.2, 0.1, 2, 0.04), S.clone().multiply(mat(0, 1.25, 0.33, -0.12)), { rect: ATLAS.seatNavy, extra: cab });
    I.add(new RoundedBoxGeometry(0.08, 0.05, 0.36, 1, 0.02), S.clone().multiply(mat(-0.3, 0.62, 0.02)), { color: 0x1a1b1d, extra: cab });
  }

  // cab dome light
  B.get('lamp').add(new CylinderGeometry(0.09, 0.1, 0.02, 20), mat(0, p.atY(lv.roof - 0.25, r).y - 0.12, eye.z + 0.35), { color: 0xd8d8d8, extra: [0, 0, pl ? LAMP.cabDome : LAMP.cabDome, 0] });

  // bulkhead: cab side dark, saloon side white, cab door (right) with glass upper part
  {
    const yTop = lv.ceil + 0.12;
    const xw = xIn(lv.FL + 1.2);
    const doorX0 = 0.12, doorX1 = 0.86;
    const wall = (x0: number, x1: number, y0: number, y1: number) => {
      I.add(new BoxGeometry(x1 - x0, y1 - y0, 0.04), mat((x0 + x1) / 2, (y0 + y1) / 2, zBulk), { color: 0xe8e6df, extra: [0, 0, 0, 0] });
      I.add(new PlaneGeometry(x1 - x0, y1 - y0), mat((x0 + x1) / 2, (y0 + y1) / 2, zBulk - 0.021, 0, Math.PI), { color: 0x3a3c40, extra: cab });
    };
    wall(-xw, doorX0, lv.FL, yTop);
    wall(doorX1, xw, lv.FL, yTop);
    wall(doorX0, doorX1, lv.FL + 2.0, yTop);
    // glazed panel left of the door (upper half glass like the production partition)
    // door leaf
    const dz = zBulk + 0.005;
    I.add(new BoxGeometry(doorX1 - doorX0 - 0.02, 0.95, 0.035), mat((doorX0 + doorX1) / 2, cf + 0.475 - CAB_RISE * 0.5, dz), { color: 0xdcdcd8 });
    // cab face of the door leaf: dark and lit by the cab zone (the white saloon-lit leaf glowed through the rear
    // windscreen like a white lamp at the trailing end)
    I.add(new PlaneGeometry(doorX1 - doorX0 - 0.02, 0.95), mat((doorX0 + doorX1) / 2, cf + 0.475 - CAB_RISE * 0.5, dz - 0.0185, 0, Math.PI), { color: 0x3a3c40, extra: cab });
    const fr = (x0: number, x1: number, y0: number, y1: number) => I.add(new BoxGeometry(x1 - x0, y1 - y0, 0.04), mat((x0 + x1) / 2, (y0 + y1) / 2, dz), { color: 0x3c3e42 });
    const gy0 = lv.FL + 1.08, gy1 = lv.FL + 1.98;
    fr(doorX0 + 0.01, doorX0 + 0.06, gy0, gy1);
    fr(doorX1 - 0.06, doorX1 - 0.01, gy0, gy1);
    fr(doorX0 + 0.01, doorX1 - 0.01, gy1, lv.FL + 2.0);
    B.get('glass').add(new PlaneGeometry(doorX1 - doorX0 - 0.12, gy1 - gy0), mat((doorX0 + doorX1) / 2, (gy0 + gy1) / 2, dz));
    P.add(new BoxGeometry(0.025, 0.14, 0.05), mat(doorX0 + 0.1, lv.FL + 1.02, dz + 0.04), { color: 0x9a9da0 });
    // PIS screen + module plate on the saloon side
    I.add(new BoxGeometry(0.95, 0.31, 0.06), mat(-0.25, lv.ceil - 0.05, zBulk + 0.05), { color: 0xdedfe0 });
    B.get('display').add(new PlaneGeometry(0.86, 0.26), mat(-0.25, lv.ceil - 0.05, zBulk + 0.081), { rect: DISP.pis });
    B.get('decal').add(new PlaneGeometry(0.22, 0.11), mat(-0.95 + 0.25, lv.FL + 1.75, zBulk + 0.025), { rect: DISP.module });
    I.add(new PlaneGeometry(0.16, 0.16), mat(-0.95 + 0.25, lv.FL + 1.5, zBulk + 0.025), { rect: ATLAS.sticker });
  }
}

/** A-pillar monitor frame (screen plane at local z = 0 facing +Z toward the driver). */
function monitorFrame(p: Profile, lay: ModuleLayout, side: number): Matrix4 {
  const eye = cabEyePoint(p, lay);
  const pos = new Vector3(), n = new Vector3();
  noseFrame(p, lay.noseZ0, p.lv.screenBot + 0.26, p.thetaB - 0.02, pos, n);
  pos.addScaledVector(n, -0.2);
  pos.x *= side;
  const look = new Vector3().subVectors(eye, pos).normalize();
  const m = new Matrix4().lookAt(new Vector3(0, 0, 0), look.clone().negate(), new Vector3(0, 1, 0));
  m.setPosition(pos);
  return m;
}

// ───────────────────────── cab rig (moving parts) ─────────────────────────

export interface CabRig {
  root: Group;
  meshes: number;
  eye: Vector3;
  update(c: TramControlState, s: TramState, dt: number): void;
  setMirrorTextures(left: Texture, right: Texture): void;
  dispose(): void;
}

export interface CabRigMats {
  interior: Material;
  plastic: Material;
  metal: Material;
  stainless: Material;
  lamp: Material;
}

export function createCabRig(p: Profile, lay: ModuleLayout, M: CabRigMats, cheap: boolean): CabRig {
  const lv = p.lv;
  const root = new Group();
  root.name = 'cab-rig';
  const eye = cabEyePoint(p, lay);
  const cf = lv.FL + CAB_RISE;
  const seg = cheap ? 12 : 24;
  const build = (fn: (b: Bucket) => void) => {
    const b = new Bucket();
    fn(b);
    return b.build();
  };
  // master controller: pivot in the console gate, lever + handle with dead-man button
  const master = new Group();
  master.position.set(CON.x, cf + CON.top + 0.01, eye.z + CON.dz + MC_DZ);
  const lever = new Mesh(
    build((b) => {
      b.add(new CylinderGeometry(0.03, 0.034, 0.025, 16), mat(0, 0.015, 0), { color: 0x1a1a1a }); // boot
      b.add(new CylinderGeometry(0.01, 0.012, 0.1, 12), mat(0, 0.07, 0), { color: 0x9a9ea2 });
      // grip with a forward lip (Urbos style), dead-man collar under it
      b.add(new RoundedBoxGeometry(0.055, 0.06, 0.075, 3, 0.022), mat(0, 0.145, -0.004, -0.18), { color: 0x141414 });
      b.add(new RoundedBoxGeometry(0.062, 0.016, 0.036, 2, 0.007), mat(0, 0.18, -0.033, -0.3), { color: 0x202020 });
    }),
    M.plastic,
  );
  const dm = new Mesh(build((b) => b.add(new CylinderGeometry(0.019, 0.019, 0.012, 20), mat(0, 0.112, 0.0), { color: 0xd8b400 })), M.plastic);
  master.add(lever, dm);
  root.add(master);
  // emergency mushroom
  const mush = new Mesh(
    build((b) => {
      b.add(new SphereGeometry(0.036, seg, 8, 0, Math.PI * 2, 0, Math.PI / 2), mat(0, 0.012, 0, 0, 0, 0, 1, 0.55, 1), { color: 0xc8140f });
      b.add(new CylinderGeometry(0.016, 0.016, 0.03, 12), mat(0, -0.004, 0), { color: 0x101010 });
    }),
    M.plastic,
  );
  mush.position.set(MUSH.x, lv.screenBot + 0.005, eye.z + MUSH.dz);
  root.add(mush);
  // reverser key
  const key = new Mesh(
    build((b) => {
      b.add(new BoxGeometry(0.008, 0.035, 0.03), mat(0, 0.02, 0), { color: 0xb0b4b8 });
      b.add(new BoxGeometry(0.03, 0.02, 0.008), mat(0, 0.045, 0), { color: 0x202020 });
    }),
    M.metal,
  );
  key.position.set(CON.x - 0.06, cf + CON.top + 0.008, eye.z + CON.dz + 0.04);
  root.add(key);
  // rotary knobs (headlights, wiper) on the slope panel
  const hoodZ = eye.z - 0.6, hoodY = lv.screenBot + 0.06;
  const knobGeo = build((b) => {
    b.add(new CylinderGeometry(0.019, 0.022, 0.022, 20), mat(0, 0.011, 0), { color: 0x121212 });
    b.add(new BoxGeometry(0.006, 0.006, 0.03), mat(0, 0.023, -0.008), { color: 0xeeeeee });
  });
  const knobs: Mesh[] = [];
  for (const k of [-1, 1]) {
    const g = new Group();
    g.position.set(k * 0.085, hoodY - 0.175, hoodZ + 0.3);
    g.rotation.x = 0.3;
    const m = new Mesh(knobGeo, M.plastic);
    g.add(m);
    root.add(g);
    knobs.push(m);
  }
  // A-pillar camera monitor screens
  const ph = document.createElement('canvas');
  ph.width = 256;
  ph.height = 192;
  const g2 = ph.getContext('2d');
  if (g2) {
    const grd = g2.createLinearGradient(0, 0, 0, 192);
    grd.addColorStop(0, '#6d7a88');
    grd.addColorStop(0.55, '#97a0a7');
    grd.addColorStop(0.56, '#4b4e50');
    grd.addColorStop(1, '#2f3132');
    g2.fillStyle = grd;
    g2.fillRect(0, 0, 256, 192);
    g2.fillStyle = '#fff';
    g2.font = '18px monospace';
    g2.fillText('CAMÉRA', 10, 24);
  }
  const phTex = new CanvasTexture(ph);
  phTex.colorSpace = SRGBColorSpace;
  const monMats = [new MeshBasicMaterial({ map: phTex }), new MeshBasicMaterial({ map: phTex })];
  const monGeo = new PlaneGeometry(0.19, 0.13);
  for (const s of [-1, 1]) {
    const m = new Mesh(monGeo, monMats[s < 0 ? 0 : 1]);
    m.applyMatrix4(monitorFrame(p, lay, s));
    root.add(m);
  }

  let flippedUv = false;
  return {
    root,
    meshes: 7,
    eye,
    update(c: TramControlState, s: TramState) {
      const m = s.emergencyApplied || c.emergency ? -1.15 : c.master;
      master.rotation.x = -0.5 * m;
      dm.position.y = c.deadman ? -0.008 : 0;
      mush.position.y = lv.screenBot + 0.005 - (c.emergency ? 0.008 : 0);
      key.rotation.y = c.reverser * 0.7;
      knobs[0].rotation.y = -(c.headlights - 1) * 0.7;
      knobs[1].rotation.y = -(c.wiper - 1) * 0.7;
    },
    setMirrorTextures(left: Texture, right: Texture) {
      // monitors show mirrored camera images (like a mirror)
      monMats[0].map = left;
      monMats[1].map = right;
      for (const mm of monMats) mm.needsUpdate = true;
      if (!flippedUv) {
        flippedUv = true;
        const uv = monGeo.getAttribute('uv');
        for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i));
        uv.needsUpdate = true;
      }
    },
    dispose() {
      for (const ch of root.children) if (ch instanceof Mesh) ch.geometry.dispose();
      lever.geometry.dispose();
      dm.geometry.dispose();
      mush.geometry.dispose();
      key.geometry.dispose();
      knobGeo.dispose();
      monGeo.dispose();
      phTex.dispose();
      for (const mm of monMats) mm.dispose();
    },
  };
}

export type { Rect };

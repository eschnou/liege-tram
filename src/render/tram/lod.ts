/**
 * Level-of-detail plumbing for the cheap (AI) tram:
 *  - `TramLod`: a three.js `LOD` whose distance is measured from the rendering camera to the tram's axis (segment
 *    between the first and last module), not to the root origin (module poses are absolute, the root stays put).
 *    The renderer calls `update(camera)` while projecting the scene, i.e. before the shadow pass, so the shadow
 *    map always uses the level chosen for the main camera. Hysteresis ±4 %.
 *  - `mergeSkinned`: merges per-module geometries of one material into a single skinned geometry (one draw call
 *    per material for the whole articulated tram; each module is a bone).
 */
import { BufferAttribute, BufferGeometry, type Camera, LOD, Uint16BufferAttribute, Vector3 } from 'three';

const _cam = new Vector3(), _a = new Vector3(), _b = new Vector3(), _ab = new Vector3();

export class TramLod extends LOD {
  /** root-local ends of the vehicle axis, kept up to date by the model's update() */
  readonly axisA = new Vector3();
  readonly axisB = new Vector3();
  /** switch distance to the far level, m (≤ 0: never) */
  farDistance: number;
  /** −1 automatic, otherwise the forced level (debugging, screenshots) */
  force = -1;
  level = 0;
  /** last measured distance, m */
  distance = 0;

  constructor(farDistance: number) {
    super();
    this.farDistance = farDistance;
    this.name = 'tram-lod';
  }

  override update(camera: Camera): void {
    const levels = this.levels;
    if (levels.length < 2) return;
    _cam.setFromMatrixPosition(camera.matrixWorld);
    _a.copy(this.axisA).applyMatrix4(this.matrixWorld);
    _b.copy(this.axisB).applyMatrix4(this.matrixWorld);
    _ab.subVectors(_b, _a);
    const l2 = _ab.lengthSq();
    const t = l2 > 1e-6 ? Math.min(1, Math.max(0, ((_cam.x - _a.x) * _ab.x + (_cam.y - _a.y) * _ab.y + (_cam.z - _a.z) * _ab.z) / l2)) : 0;
    _a.addScaledVector(_ab, t);
    const zoom = (camera as Camera & { zoom?: number }).zoom ?? 1;
    const d = _a.distanceTo(_cam) / (zoom || 1);
    this.distance = d;
    let lv = this.level;
    if (this.force >= 0) lv = Math.min(levels.length - 1, this.force);
    else if (this.farDistance <= 0) lv = 0;
    else if (lv === 0 && d > this.farDistance * 1.04) lv = 1;
    else if (lv === 1 && d < this.farDistance * 0.96) lv = 0;
    this.level = lv;
    for (let i = 0; i < levels.length; i++) levels[i].object.visible = i === lv;
  }

  override getCurrentLevel(): number {
    return this.level;
  }
}

export interface SkinPart {
  geo: BufferGeometry;
  /** bone index for every vertex, or null when the geometry carries its own skinIndex / skinWeight */
  bone: number | null;
}

const ATTRS: [string, number, number][] = [
  ['position', 3, 0],
  ['normal', 3, 0],
  ['uv', 2, 0],
  ['color', 3, 1],
  ['extra', 4, 0],
  ['liv', 4, 0],
];

/** Merge geometries into one skinned geometry (missing attributes filled with defaults). */
export function mergeSkinned(parts: SkinPart[]): BufferGeometry {
  let n = 0, ni = 0;
  for (const p of parts) {
    const c = p.geo.getAttribute('position').count;
    n += c;
    ni += p.geo.getIndex()?.count ?? c;
  }
  const out = new BufferGeometry();
  const arrays = ATTRS.map(([, size, def]) => new Float32Array(n * size).fill(def));
  const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
  const idx = n > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
  let vo = 0, io = 0;
  for (const p of parts) {
    const g = p.geo;
    const c = g.getAttribute('position').count;
    ATTRS.forEach(([name, size], ai) => {
      const a = g.getAttribute(name);
      if (!a) return;
      const dst = arrays[ai];
      for (let i = 0; i < c; i++) for (let k = 0; k < size; k++) dst[(vo + i) * size + k] = a.getComponent(i, k);
    });
    if (p.bone === null) {
      const gi = g.getAttribute('skinIndex'), gw = g.getAttribute('skinWeight');
      for (let i = 0; i < c; i++)
        for (let k = 0; k < 4; k++) {
          si[(vo + i) * 4 + k] = gi.getComponent(i, k);
          sw[(vo + i) * 4 + k] = gw.getComponent(i, k);
        }
    } else
      for (let i = 0; i < c; i++) {
        si[(vo + i) * 4] = p.bone;
        sw[(vo + i) * 4] = 1;
      }
    const I = g.getIndex();
    if (I) for (let i = 0; i < I.count; i++) idx[io++] = vo + I.getX(i);
    else for (let i = 0; i < c; i++) idx[io++] = vo + i;
    vo += c;
  }
  ATTRS.forEach(([name, size], ai) => out.setAttribute(name, new BufferAttribute(arrays[ai], size)));
  out.setAttribute('skinIndex', new Uint16BufferAttribute(si, 4));
  out.setAttribute('skinWeight', new BufferAttribute(sw, 4));
  out.setIndex(new BufferAttribute(idx, 1));
  return out;
}

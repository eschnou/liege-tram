/**
 * Dynamic instance sets for the levels of detail. Each set is an InstancedMesh whose instance list is rebuilt on the
 * CPU when the camera has moved / turned enough (not every frame): trees are tested against distance bands and a
 * widened view cone, and their precomputed matrices + attributes are copied in. The shader cross-fades between the
 * bands (coverage-alpha fade with MSAA, complementary dither without, see materials.ts), so the bands overlap by the fade width plus a margin covering the camera motion
 * between two rebuilds.
 */
import { DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, type BufferGeometry, type Material } from 'three';
import type { TreeSet } from './placement.ts';

export class InstanceSet {
  mesh: InstancedMesh;
  inst: InstancedBufferAttribute;
  clip: InstancedBufferAttribute;
  extra: InstancedBufferAttribute | null;
  count = 0;
  readonly capacity: number;
  constructor(geometry: BufferGeometry, material: Material, capacity: number, name: string, extra = false) {
    this.capacity = Math.max(1, capacity);
    this.inst = new InstancedBufferAttribute(new Float32Array(this.capacity * 4), 4);
    this.clip = new InstancedBufferAttribute(new Float32Array(this.capacity * 4), 4);
    this.inst.setUsage(DynamicDrawUsage);
    this.clip.setUsage(DynamicDrawUsage);
    geometry.setAttribute('aInst', this.inst);
    geometry.setAttribute('aClip', this.clip);
    this.extra = null;
    if (extra) {
      this.extra = new InstancedBufferAttribute(new Float32Array(this.capacity * 4), 4);
      this.extra.setUsage(DynamicDrawUsage);
      geometry.setAttribute('aInst2', this.extra);
    }
    this.mesh = new InstancedMesh(geometry, material, this.capacity);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.name = name;
  }
  begin(): void {
    this.count = 0;
  }
  push(t: TreeSet, i: number, extra?: (i: number, out: Float32Array, o: number) => void): void {
    if (this.count >= this.capacity) return;
    const k = this.count++;
    this.mesh.instanceMatrix.array.set(t.matrix.subarray(i * 16, i * 16 + 16), k * 16);
    const a = this.inst.array as Float32Array;
    a[k * 4] = t.pheno[i];
    a[k * 4 + 1] = t.rand[i];
    a[k * 4 + 2] = t.lamp[i];
    a[k * 4 + 3] = t.cell[i];
    (this.clip.array as Float32Array).set(t.clip.subarray(i * 4, i * 4 + 4), k * 4);
    if (extra && this.extra) extra(i, this.extra.array as Float32Array, k * 4);
  }
  /** Push item i of a generic item list (matrix 16 floats, inst 4 floats per item). */
  pushRaw(matrix: Float32Array, inst: Float32Array, i: number): void {
    if (this.count >= this.capacity) return;
    const k = this.count++;
    this.mesh.instanceMatrix.array.set(matrix.subarray(i * 16, i * 16 + 16), k * 16);
    (this.inst.array as Float32Array).set(inst.subarray(i * 4, i * 4 + 4), k * 4);
    const c = this.clip.array as Float32Array;
    c[k * 4] = 0;
    c[k * 4 + 1] = 0;
    c[k * 4 + 2] = -1e9;
    c[k * 4 + 3] = -1e9;
  }
  end(): void {
    const c = this.count;
    this.mesh.count = c;
    if (c === 0) return;
    const m = this.mesh.instanceMatrix;
    m.clearUpdateRanges();
    m.addUpdateRange(0, c * 16);
    m.needsUpdate = true;
    for (const at of [this.inst, this.clip, this.extra]) {
      if (!at) continue;
      at.clearUpdateRanges();
      at.addUpdateRange(0, c * 4);
      at.needsUpdate = true;
    }
  }
}

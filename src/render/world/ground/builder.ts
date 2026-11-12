/** Growable geometry builder in the ground surface vertex layout (position, normal, pat, surf). */
import { BufferAttribute, BufferGeometry, Uint8BufferAttribute } from 'three';

export class GeoBuilder {
  pos: number[] = [];
  nor: number[] = [];
  pat: number[] = [];
  surf: number[] = [];
  idx: number[] = [];
  get count(): number {
    return this.pos.length / 3;
  }
  v(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, w: number, cls: number, flags = 0, kd = 255, hw = 0): number {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.pat.push(u, w);
    this.surf.push(cls, flags, kd, hw);
    return this.count - 1;
  }
  /** Triangle wound so that its geometric normal agrees with (nx, ny, nz). */
  tri(a: number, b: number, c: number, nx: number, ny: number, nz: number): void {
    const p = this.pos;
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    const d = (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz;
    if (d >= 0) this.idx.push(a, b, c);
    else this.idx.push(a, c, b);
  }
  /** Quad a-b-c-d (in order around) facing n. */
  quad(a: number, b: number, c: number, d: number, nx: number, ny: number, nz: number): void {
    this.tri(a, b, c, nx, ny, nz);
    this.tri(a, c, d, nx, ny, nz);
  }
  /** Axis-free box between two points along the ground (centreline a→b), width w, from y0 to y1 (per end). */
  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('pat', new BufferAttribute(new Float32Array(this.pat), 2));
    g.setAttribute('surf', new Uint8BufferAttribute(new Uint8Array(this.surf), 4));
    g.setIndex(new BufferAttribute(this.count > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx), 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

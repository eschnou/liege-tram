/**
 * Thin cylindrical things (contact wire, tie rods, cantilever tubes, hangers, registration arms) as camera-facing
 * ribbons. The vertex shader widens each ribbon to at least ~1.2 pixel and lowers its alpha by the coverage ratio, so
 * a 12 mm contact wire neither vanishes nor shimmers at 80 m, and keeps its true thickness near the camera. Shaded as
 * a cylinder (fake normal across the ribbon), MeshStandard-lit, fogged, one draw call for the whole line.
 */
import { BufferAttribute, BufferGeometry, MeshStandardMaterial, type IUniform, type WebGLProgramParametersWithUniforms } from 'three';

export class WireBuilder {
  pos: number[] = [];
  tan: number[] = [];
  side: number[] = [];
  rad: number[] = [];
  col: number[] = [];
  idx: number[] = [];

  /** Polyline of points [x, y, z, ...] with radius r and linear colour. */
  line(p: number[], r: number, c: readonly number[]): void {
    const n = p.length / 3;
    if (n < 2) return;
    const base = this.pos.length / 3;
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      let tx = p[b * 3] - p[a * 3], ty = p[b * 3 + 1] - p[a * 3 + 1], tz = p[b * 3 + 2] - p[a * 3 + 2];
      const l = Math.hypot(tx, ty, tz) || 1;
      tx /= l;
      ty /= l;
      tz /= l;
      for (const sd of [-1, 1]) {
        this.pos.push(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
        this.tan.push(tx, ty, tz);
        this.side.push(sd);
        this.rad.push(r);
        this.col.push(c[0], c[1], c[2]);
      }
    }
    for (let i = 0; i + 1 < n; i++) {
      const a = base + i * 2;
      // wound so that the camera-facing ribbon is front-facing (side offset = tangent x viewDir)
      this.idx.push(a, a + 3, a + 1, a, a + 2, a + 3);
    }
  }

  /** Straight segment with sag (catenary approximated by a parabola), `seg` subdivisions. */
  span(ax: number, ay: number, az: number, bx: number, by: number, bz: number, sag: number, seg: number, r: number, c: readonly number[]): void {
    const p: number[] = [];
    for (let i = 0; i <= seg; i++) {
      const t = i / seg;
      p.push(ax + (bx - ax) * t, ay + (by - ay) * t - 4 * sag * t * (1 - t), az + (bz - az) * t);
    }
    this.line(p, r, c);
  }

  get triangles(): number {
    return this.idx.length / 3;
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.pos.length).fill(0), 3));
    g.setAttribute('aTan', new BufferAttribute(new Float32Array(this.tan), 3));
    g.setAttribute('aSide', new BufferAttribute(new Float32Array(this.side), 1));
    g.setAttribute('aRadius', new BufferAttribute(new Float32Array(this.rad), 1));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    const n = this.pos.length / 3;
    g.setIndex(new BufferAttribute(n > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx), 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    // ribbons are widened in the vertex shader: pad the bounds a little
    if (g.boundingSphere) g.boundingSphere.radius += 2;
    return g;
  }
}

export function createWireMaterial(uPx: IUniform<number>): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.55, transparent: true, depthWrite: false });
  m.name = 'track-wires';
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uPx = uPx;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec3 aTan;
attribute float aSide;
attribute float aRadius;
uniform float uPx;
varying float vCov;`,
      )
      .replace(
        '#include <project_vertex>',
        `vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
{
  vec3 tv = normalize((modelViewMatrix * vec4(aTan, 0.0)).xyz);
  vec3 vd = normalize(mvPosition.xyz);
  vec3 sd = cross(tv, vd);
  float sl = length(sd);
  sd = sl > 1e-5 ? sd / sl : vec3(0.0, 1.0, 0.0);
  float pw = uPx * max(-mvPosition.z, 0.05) * 0.6;
  float w = max(aRadius, pw);
  mvPosition.xyz += sd * aSide * w;
  vCov = clamp(aRadius / w, 0.0, 1.0);
  vNormal = normalize(-vd + sd * aSide * 0.9);
}
gl_Position = projectionMatrix * mvPosition;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vCov;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= sqrt(vCov);');
  };
  m.customProgramCacheKey = () => 'track-wire';
  return m;
}

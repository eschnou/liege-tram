/**
 * Near-camera lawn: shell layers (copies of the grass bed raised 5..45 mm) whose fragments keep only tapering blade
 * cross-sections, so the rails visibly emerge from a real turf when seen from the cab. Built per 50 m slice of
 * main-out arc-length; `update` shows only the slices around the player (≤ 2 draw calls). Desktop tiers only.
 */
import { BufferAttribute, BufferGeometry, MeshStandardMaterial, type WebGLProgramParametersWithUniforms } from 'three';
import type { EnvUniforms } from '../../env/index.ts';
import type { RowOut } from './bed.ts';
import { RAIL_IN, RAIL_OUT } from './layout.ts';
import { NOISE_GLSL } from './material.ts';

export const SHELL_SLICE = 50;
export const SHELLS = 7;
const H = 0.045;

export class ShellBuilder {
  pos: number[] = [];
  uv: number[] = [];
  sh: number[] = [];
  idx: number[] = [];
  /** Adds the shells of one bed interval (two rows of the same column layout). */
  addInterval(r0: RowOut, r1: RowOut): void {
    const n = Math.min(r0.lat.length, r1.lat.length);
    for (let k = 0; k + 1 < n; k++) {
      const a0 = r0.lat[k], a1 = r0.lat[k + 1];
      // skip the rail holes (adjacent columns on both sides of a rail) and the kerb strips
      const absMid = Math.abs(0.5 * (a0 + a1));
      if (Math.sign(a0) !== Math.sign(a1) && a0 !== 0 && a1 !== 0) continue;
      if (absMid > RAIL_IN && absMid < RAIL_OUT) continue;
      if (Math.min(r0.edge[k], r0.edge[k + 1]) < 0.19) continue;
      for (let l = 1; l <= SHELLS; l++) {
        const f = l / SHELLS;
        const h = H * f;
        const base = this.pos.length / 3;
        const put = (r: RowOut, j: number) => {
          this.pos.push(r.x[j], r.y[j] + h, r.z[j]);
          this.uv.push(r.s, r.lat[j]);
          this.sh.push(f);
        };
        put(r0, k);
        put(r0, k + 1);
        put(r1, k + 1);
        put(r1, k);
        // up-facing winding (checked against the actual corner positions)
        const p = this.pos;
        const ux = p[(base + 1) * 3] - p[base * 3], uz = p[(base + 1) * 3 + 2] - p[base * 3 + 2];
        const vx = p[(base + 3) * 3] - p[base * 3], vz = p[(base + 3) * 3 + 2] - p[base * 3 + 2];
        const ny = uz * vx - ux * vz;
        if (ny >= 0) this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
        else this.idx.push(base, base + 3, base + 2, base, base + 2, base + 1);
      }
    }
  }
  get empty(): boolean {
    return this.idx.length === 0;
  }
  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    const nor = new Float32Array(this.pos.length);
    for (let i = 1; i < nor.length; i += 3) nor[i] = 1;
    g.setAttribute('normal', new BufferAttribute(nor, 3));
    g.setAttribute('aUV', new BufferAttribute(new Float32Array(this.uv), 2));
    g.setAttribute('aShell', new BufferAttribute(new Float32Array(this.sh), 1));
    const n = this.pos.length / 3;
    g.setIndex(new BufferAttribute(n > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx), 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

export function createShellMaterial(env: EnvUniforms): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ roughness: 0.9, metalness: 0 });
  m.name = 'track-grass-shells';
  m.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uTTime = env.uTime;
    shader.uniforms.uWind = env.uWind;
    shader.uniforms.uTWet = env.uWetness;
    shader.uniforms.uTSnow = env.uSnowCover;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec2 aUV;
attribute float aShell;
uniform float uTTime;
uniform vec2 uWind;
varying vec2 vGUV;
varying float vShell;
varying vec3 vGW;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
{
  vec3 wp0 = (modelMatrix * vec4(transformed, 1.0)).xyz;
  float sway = sin(uTTime * 2.1 + wp0.x * 0.9 + wp0.z * 0.7) * (0.3 + length(uWind) * 0.08);
  transformed.xz += (normalize(uWind + vec2(1e-3)) * 0.006 + vec2(0.003, 0.002)) * sway * aShell * aShell;
  vGUV = aUV;
  vShell = aShell;
  vGW = wp0;
}`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTWet;
uniform float uTSnow;
varying vec2 vGUV;
varying float vShell;
varying vec3 vGW;
${NOISE_GLSL}
float bladeMask(vec2 p, float scale, float seed, float shell, out float hRel) {
  vec2 q = p * scale;
  vec2 c = floor(q);
  vec2 f = fract(q);
  vec2 o = vec2(tHash(c + seed), tHash(c + seed + 1.7)) * 0.6 + 0.2;
  float bh = 0.35 + 0.65 * tHash(c + seed + 4.2);
  hRel = shell / bh;
  float rad = 0.36 * (1.0 - hRel * 0.85);
  // blades lean a little: shift the cross-section with height
  vec2 lean = (vec2(tHash(c + seed + 8.1), tHash(c + seed + 2.9)) - 0.5) * 0.5 * hRel;
  float d = length(f - o - lean);
  return step(hRel, 1.0) * (1.0 - smoothstep(rad * 0.75, rad, d));
}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  float dist = length(vViewPosition);
  // fade the turf out with distance (the bed shading takes over)
  float keep = 1.0 - smoothstep(14.0, 34.0, dist);
  // shorter, sparser grass right against the rails
  float rd = max(max(${RAIL_IN.toFixed(4)} - abs(vGUV.y), abs(vGUV.y) - ${RAIL_OUT.toFixed(4)}), 0.0);
  float nearRail = smoothstep(0.012, 0.06, rd);
  float patchH = 0.65 + 0.5 * tNoise(vGW.xz * 0.9);
  float shell = vShell / max(0.05, patchH * mix(0.35, 1.0, nearRail));
  float h1, h2;
  float m1 = bladeMask(vGW.xz, 150.0, 0.0, shell, h1);
  float m2 = bladeMask(vGW.xz * mat2(0.8, 0.6, -0.6, 0.8), 115.0, 13.0, shell, h2);
  float m = max(m1, m2);
  float hRel = m1 > m2 ? h1 : h2;
  if (m < 0.5 || keep * 1.15 < vShell + tHash(floor(vGW.xz * 300.0)) * 0.25) discard;
  vec3 lawn = lawnColor(vGW.xz, vGUV);
  vec3 col = lawn * mix(0.45, 1.35, clamp(hRel, 0.0, 1.0));
  col = mix(col, col * vec3(1.15, 1.1, 0.7), step(0.85, tHash(floor(vGW.xz * 150.0) + 3.0)) * 0.5);
  col *= mix(1.0, 0.72, clamp(uTWet, 0.0, 1.0));
  col = mix(col, vec3(0.8, 0.82, 0.86), smoothstep(0.2, 0.8, uTSnow) * vShell);
  diffuseColor.rgb = col;
}`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.85, 0.45, clamp(uTWet, 0.0, 1.0));');
  };
  m.customProgramCacheKey = () => 'track-grass-shells';
  return m;
}

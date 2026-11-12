/**
 * Shared shader plumbing for the life part: a per-instance float data texture read in the vertex shader by the
 * BatchedMesh instance id, and the injection of a custom vertex deformation into three's standard / depth shaders.
 */
import { DataTexture, FloatType, NearestFilter, RGBAFormat, type IUniform, type WebGLProgramParametersWithUniforms } from 'three';

export const TEXELS = 4;
const ROW = 1024; // texels per row

/** Per-instance data: TEXELS RGBA float texels per instance id. */
export class InstanceData {
  readonly data: Float32Array;
  readonly texture: DataTexture;
  readonly capacity: number;
  readonly texels: number;
  constructor(capacity: number, texels = TEXELS) {
    this.capacity = capacity;
    this.texels = texels;
    const h = Math.max(1, Math.ceil((capacity * texels) / ROW));
    this.data = new Float32Array(ROW * h * 4);
    this.texture = new DataTexture(this.data, ROW, h, RGBAFormat, FloatType);
    this.texture.minFilter = NearestFilter;
    this.texture.magFilter = NearestFilter;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;
  }
  set(id: number, k: number, x: number, y: number, z: number, w: number): void {
    const o = (id * this.texels + k) * 4;
    const d = this.data;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = z;
    d[o + 3] = w;
  }
}

export function dataFetch(texels: number): string {
  return /* glsl */ `
uniform highp sampler2D uLifeData;
vec4 lifeTex(int id, int k) {
  int j = id * ${texels} + k;
  return texelFetch(uLifeData, ivec2(j % ${ROW}, j / ${ROW}), 0);
}
`;
}

export interface InjectOpts {
  uniforms: Record<string, IUniform>;
  /** declarations (vertex) */
  vertPars: string;
  /** code after batching_vertex; must declare `vec3 lifePos` and `vec3 lifeNrm` (object space) */
  vertMain: string;
  fragPars?: string;
  /** replaces `#include <map_fragment>`; must declare lifeR, lifeM (float) and lifeE (vec3) */
  fragMain?: string;
  /** texels per instance in the data texture (default TEXELS) */
  texels?: number;
}

/** Patch a standard (physical) or depth shader. */
export function injectLife(shader: WebGLProgramParametersWithUniforms, o: InjectOpts, depth = false): void {
  Object.assign(shader.uniforms, o.uniforms);
  let vs = shader.vertexShader;
  vs = vs.replace('#include <batching_pars_vertex>', `#include <batching_pars_vertex>\n${dataFetch(o.texels ?? TEXELS)}\n${o.vertPars}`);
  vs = vs.replace('#include <batching_vertex>', `#include <batching_vertex>\n${o.vertMain}`);
  vs = vs.replace('#include <beginnormal_vertex>', 'vec3 objectNormal = lifeNrm;\n#ifdef USE_TANGENT\nvec3 objectTangent = vec3( tangent.xyz );\n#endif');
  vs = vs.replace('#include <begin_vertex>', 'vec3 transformed = lifePos;\n#ifdef USE_ALPHAHASH\nvPosition = vec3( position );\n#endif');
  shader.vertexShader = vs;
  if (!depth && o.fragMain) {
    let fs = shader.fragmentShader;
    fs = fs.replace('#include <common>', `#include <common>\n${o.fragPars ?? ''}`);
    fs = fs.replace('#include <map_fragment>', o.fragMain);
    fs = fs.replace('#include <roughnessmap_fragment>', 'float roughnessFactor = lifeR;');
    fs = fs.replace('#include <metalnessmap_fragment>', 'float metalnessFactor = lifeM;');
    fs = fs.replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = lifeE;');
    shader.fragmentShader = fs;
  } else if (depth && o.fragPars && o.fragMain) {
    // depth pass: only the discard logic matters (fragMain is expected to be discard-only code)
    let fs = shader.fragmentShader;
    fs = fs.replace('#include <common>', `#include <common>\n${o.fragPars}`);
    fs = fs.replace('#include <alphatest_fragment>', `#include <alphatest_fragment>\n${o.fragMain}`);
    shader.fragmentShader = fs;
  }
}

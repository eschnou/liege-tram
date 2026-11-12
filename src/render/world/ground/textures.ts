/**
 * Ground material textures, generated ONCE on the GPU at load (a few ms): two 2D-array render targets with mipmaps.
 *   albedo array : rgb = linear albedo, a = height (0..1)
 *   detail array : rg = tangent-space normal xy (0.5-centred), b = roughness, a = ambient occlusion
 * Layers (tile size in metres = TILE[layer]): every pattern is periodic over its tile so it repeats seamlessly.
 */
import {
  ClampToEdgeWrapping, LinearFilter, LinearMipmapLinearFilter, Mesh, OrthographicCamera, PlaneGeometry, RepeatWrapping, Scene, ShaderMaterial,
  WebGLArrayRenderTarget, type DataArrayTexture, type WebGLRenderer, GLSL3, NoColorSpace,
} from 'three';

export const LAYER_TEX = { asphalt: 0, setts: 1, pavers: 2, slabs: 3, grass: 4, gravel: 5, concrete: 6, macro: 7 } as const;
export const LAYER_COUNT = 8;
/** Physical tile size of each layer, metres. */
export const TILE = [4, 2.4, 2.0, 2.4, 2.0, 1.5, 4.0, 64];
/** Height range of each layer, metres (for the normal pass). */
const HSCALE = [0.004, 0.018, 0.006, 0.003, 0.012, 0.012, 0.0015, 0.0];

const COMMON = /* glsl */ `
precision highp float;
uniform int uLayer;
uniform float uTile;
in vec2 vUv;
float h21(vec2 p) { p = fract(p * vec2(233.34, 851.73)); p += dot(p, p + 23.45); return fract(p.x * p.y); }
vec2 h22(vec2 p) { float n = h21(p); return vec2(n, h21(p + n + 7.13)); }
// periodic value noise: p in cells, period in cells
float pn(vec2 p, vec2 per) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec2 i0 = mod(i, per), i1 = mod(i + 1.0, per);
  float a = h21(i0), b = h21(vec2(i1.x, i0.y)), c = h21(vec2(i0.x, i1.y)), d = h21(i1);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float fbm(vec2 p, vec2 per, int oct) {
  float s = 0.0, a = 0.5, n = 0.0;
  for (int k = 0; k < 6; k++) { if (k >= oct) break; s += a * pn(p, per); n += a; p *= 2.0; per *= 2.0; a *= 0.5; }
  return s / n;
}
// periodic Worley: returns (F1, F2, cell id hash)
vec3 worley(vec2 p, vec2 per) {
  vec2 i = floor(p), f = fract(p);
  float f1 = 9.0, f2 = 9.0, id = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y));
    vec2 c = mod(i + g, per);
    vec2 o = h22(c);
    float d = length(g + o - f);
    if (d < f1) { f2 = f1; f1 = d; id = h21(c + 3.1); } else if (d < f2) f2 = d;
  }
  return vec3(f1, f2, id);
}
`;

const GEN_FRAG = /* glsl */ `${COMMON}
layout(location = 0) out vec4 outColor;

// returns rgb albedo (linear) and height
vec4 asphalt(vec2 q) {
  // q in metres over a 4 m tile; aggregate ~6 mm, binder dark, sun-faded mottling
  vec2 per = vec2(uTile);
  float mott = fbm(q * 0.8, per * 0.8, 4);
  float fine = pn(q * 260.0, per * 260.0);
  float grit = pn(q * 140.0 + 3.0, per * 140.0);
  float stones = smoothstep(0.55, 0.85, grit) * 0.7 + smoothstep(0.8, 0.95, fine) * 0.6;
  float base = 0.085 + 0.035 * mott;
  vec3 col = vec3(base) + vec3(0.16, 0.155, 0.15) * stones * (0.5 + 0.5 * pn(q * 60.0 + 9.0, per * 60.0));
  col *= vec3(1.0, 0.99, 0.975);
  float h = 0.35 + 0.45 * stones + 0.2 * fine;
  return vec4(col, h);
}
vec4 setts(vec2 q) {
  // rows across the direction of travel: u = along (row index), v = across; 19 rows and 17 stones per 2.4 m
  float rows = 19.0, cols = 17.0;
  vec2 g = q / uTile * vec2(rows, cols);
  float row = floor(g.x);
  float offs = h21(vec2(mod(row, rows), 1.7));
  float gy = g.y + offs * 3.0;
  float col = floor(gy);
  vec2 id = vec2(mod(row, rows), mod(col, cols));
  vec2 f = vec2(fract(g.x), fract(gy));
  // irregular joints: jitter the stone edges
  float jx = (h21(id + 0.3) - 0.5) * 0.12, jy = (h21(id + 0.7) - 0.5) * 0.14;
  vec2 c = f - 0.5 - vec2(jx, jy) * 0.5;
  vec2 halfSize = vec2(0.5 - 0.075, 0.5 - 0.085) + vec2(jx, jy) * 0.25;
  vec2 d = abs(c) - halfSize;
  float edge = max(d.x, d.y); // < 0 inside the stone
  float inside = smoothstep(0.02, -0.03, edge);
  float bulge = clamp(-edge * 7.0, 0.0, 1.0);
  bulge = sqrt(bulge);
  vec2 per = vec2(uTile);
  float speck = pn(q * 180.0, per * 180.0);
  float tone = h21(id + 5.0);
  vec3 granite = mix(vec3(0.24, 0.24, 0.245), vec3(0.42, 0.415, 0.40), tone);
  granite = mix(granite, granite * vec3(1.05, 0.98, 0.92), step(0.8, h21(id + 9.0)));
  granite *= 0.85 + 0.3 * speck;
  vec3 joint = vec3(0.17, 0.16, 0.14) * (0.75 + 0.5 * pn(q * 40.0, per * 40.0));
  vec3 colr = mix(joint, granite, inside);
  float h = inside * (0.55 + 0.4 * bulge) + 0.05 * speck;
  return vec4(colr, h);
}
vec4 pavers(vec2 q) {
  // 20 x 10 cm concrete pavers, stretcher bond: 10 along u, 20 rows along v per 2 m
  vec2 g = q / uTile * vec2(10.0, 20.0);
  float row = floor(g.y);
  float gx = g.x + 0.5 * mod(row, 2.0);
  vec2 id = vec2(mod(floor(gx), 10.0), mod(row, 20.0));
  vec2 f = vec2(fract(gx), fract(g.y));
  vec2 e = min(f, 1.0 - f) * vec2(0.2, 0.1); // distance to edge in metres
  float de = min(e.x, e.y);
  float inside = smoothstep(0.002, 0.006, de);
  float chamfer = smoothstep(0.002, 0.009, de);
  vec2 per = vec2(uTile);
  float speck = pn(q * 220.0, per * 220.0);
  float tone = h21(id + 1.3);
  vec3 c = vec3(0.30, 0.29, 0.275) * (0.86 + 0.28 * tone) * (0.9 + 0.2 * speck);
  vec3 joint = vec3(0.12, 0.115, 0.105);
  vec3 colr = mix(joint, c, inside);
  float h = 0.3 + 0.6 * chamfer + 0.1 * speck;
  return vec4(colr, h);
}
vec4 slabs(vec2 q) {
  // 60 x 40 cm stone slabs (4 x 6 per 2.4 m), half-bond rows
  vec2 g = q / uTile * vec2(4.0, 6.0);
  float row = floor(g.y);
  float gx = g.x + 0.5 * mod(row, 2.0);
  vec2 id = vec2(mod(floor(gx), 4.0), mod(row, 6.0));
  vec2 f = vec2(fract(gx), fract(g.y));
  vec2 e = min(f, 1.0 - f) * vec2(0.6, 0.4);
  float de = min(e.x, e.y);
  float inside = smoothstep(0.0015, 0.004, de);
  vec2 per = vec2(uTile);
  float speck = pn(q * 300.0, per * 300.0);
  float vein = fbm(q * 6.0 + id * 3.0, per * 6.0, 3);
  float tone = h21(id + 2.1);
  vec3 c = vec3(0.42, 0.42, 0.41) * (0.88 + 0.22 * tone) * (0.88 + 0.24 * speck) * (0.95 + 0.1 * vein);
  vec3 joint = vec3(0.16, 0.155, 0.15);
  return vec4(mix(joint, c, inside), 0.35 + 0.55 * inside + 0.1 * speck);
}
vec4 grass(vec2 q) {
  vec2 per = vec2(uTile);
  float blades = pn(q * vec2(90.0, 260.0), per * vec2(90.0, 260.0));
  float blades2 = pn(q * vec2(240.0, 80.0) + 4.0, per * vec2(240.0, 80.0));
  float patchy = fbm(q * 1.5, per * 1.5, 4);
  float clover = smoothstep(0.62, 0.8, fbm(q * 7.0 + 2.0, per * 7.0, 3));
  float b = max(blades, blades2);
  vec3 dark = vec3(0.045, 0.07, 0.025), mid = vec3(0.12, 0.165, 0.055), dry = vec3(0.2, 0.19, 0.1);
  vec3 c = mix(dark, mid, b);
  c = mix(c, dry, smoothstep(0.6, 0.85, patchy) * 0.5 * b);
  c = mix(c, vec3(0.055, 0.1, 0.04), clover * 0.6);
  return vec4(c, 0.2 + 0.8 * b);
}
vec4 gravel(vec2 q) {
  vec2 per = vec2(uTile);
  vec3 w = worley(q * 90.0, per * 90.0);
  vec3 w2 = worley(q * 45.0 + 0.5, per * 45.0);
  float stone = smoothstep(0.0, 0.25, w.y - w.x);
  float big = smoothstep(0.05, 0.3, w2.y - w2.x) * step(0.7, w2.z);
  vec3 c = mix(vec3(0.42, 0.38, 0.31), vec3(0.58, 0.55, 0.49), w.z) * (0.6 + 0.4 * stone);
  c = mix(c, mix(vec3(0.5, 0.48, 0.44), vec3(0.32, 0.3, 0.28), w2.z), big * 0.8);
  c *= 0.85 + 0.3 * fbm(q * 3.0, per * 3.0, 3);
  float h = stone * (0.5 + 0.5 * (1.0 - w.x)) * 0.7 + big * 0.3;
  return vec4(c, h);
}
vec4 concrete(vec2 q) {
  vec2 per = vec2(uTile);
  float m = fbm(q * 1.2, per * 1.2, 5);
  float pores = smoothstep(0.75, 0.9, pn(q * 300.0, per * 300.0));
  float broom = pn(vec2(q.x * 2.0, q.y * 400.0), vec2(per.x * 2.0, per.y * 400.0));
  vec3 c = vec3(0.34, 0.335, 0.32) * (0.85 + 0.25 * m) * (1.0 - 0.25 * pores) * (0.96 + 0.06 * broom);
  return vec4(c, 0.5 + 0.3 * broom - 0.4 * pores);
}
vec4 macro(vec2 q) {
  vec2 per = vec2(uTile);
  float a = fbm(q / 16.0, per / 16.0, 5);
  float b = fbm(q / 5.0 + 11.0, per / 5.0, 5);
  // crack network: ridges of noise
  float n1 = fbm(q / 2.5 + 3.0, per / 2.5, 4);
  float n2 = fbm(q / 1.1 + 7.0, per / 1.1, 3);
  float cr = (1.0 - smoothstep(0.0, 0.02, abs(n1 - 0.5))) * smoothstep(0.4, 0.7, n2);
  float d = fbm(q / 1.5 + 5.0, per / 1.5, 4);
  return vec4(a, b, cr, d);
}
void main() {
  vec2 q = vUv * uTile;
  vec4 r;
  if (uLayer == 0) r = asphalt(q);
  else if (uLayer == 1) r = setts(q);
  else if (uLayer == 2) r = pavers(q);
  else if (uLayer == 3) r = slabs(q);
  else if (uLayer == 4) r = grass(q);
  else if (uLayer == 5) r = gravel(q);
  else if (uLayer == 6) r = concrete(q);
  else r = macro(q);
  outColor = r;
}
`;

const NRM_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray uSrc;
uniform int uLayer;
uniform float uTile, uH, uSize;
in vec2 vUv;
layout(location = 0) out vec4 outColor;

float H(vec2 uv) { return texture(uSrc, vec3(uv, float(uLayer))).a; }
void main() {
  vec4 s = texture(uSrc, vec3(vUv, float(uLayer)));
  float px = 1.0 / uSize;
  float hx = H(vUv + vec2(px, 0.0)) - H(vUv - vec2(px, 0.0));
  float hy = H(vUv + vec2(0.0, px)) - H(vUv - vec2(0.0, px));
  float mpp = uTile / uSize; // metres per pixel
  vec3 n = normalize(vec3(-hx * uH / (2.0 * mpp), -hy * uH / (2.0 * mpp), 1.0));
  // cavity AO from the local height relative to a wider neighbourhood
  float wide = 0.0;
  for (int k = 0; k < 8; k++) { float a = float(k) * 0.785398; wide += H(vUv + vec2(cos(a), sin(a)) * px * 4.0); }
  wide /= 8.0;
  float ao = clamp(1.0 + (s.a - wide) * (uLayer == 4 ? 0.8 : 1.6), 0.45, 1.0);
  float rough;
  if (uLayer == 0) rough = mix(0.92, 0.72, s.a);
  else if (uLayer == 1) rough = mix(0.95, 0.62, s.a);
  else if (uLayer == 2) rough = mix(0.95, 0.78, s.a);
  else if (uLayer == 3) rough = mix(0.9, 0.62, s.a);
  else if (uLayer == 4) rough = 0.97;
  else if (uLayer == 5) rough = 0.95;
  else if (uLayer == 6) rough = 0.85;
  else rough = 1.0;
  outColor = vec4(n.xy * 0.5 + 0.5, rough, ao);
}
`;

const VERT = /* glsl */ `
out vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

export interface GroundTextures {
  albedo: DataArrayTexture;
  detail: DataArrayTexture;
  dispose(): void;
}

export function createGroundTextures(renderer: WebGLRenderer, size: number): GroundTextures {
  const make = () => {
    const rt = new WebGLArrayRenderTarget(size, size, LAYER_COUNT, { depthBuffer: false, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter });
    rt.texture.wrapS = rt.texture.wrapT = RepeatWrapping;
    rt.texture.colorSpace = NoColorSpace;
    rt.texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    return rt;
  };
  const rtA = make();
  const rtD = make();
  const scene = new Scene();
  const cam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new Mesh(new PlaneGeometry(2, 2));
  quad.frustumCulled = false;
  scene.add(quad);
  const gen = new ShaderMaterial({ glslVersion: GLSL3, vertexShader: VERT, fragmentShader: GEN_FRAG, uniforms: { uLayer: { value: 0 }, uTile: { value: 1 } }, depthTest: false, depthWrite: false });
  const nrm = new ShaderMaterial({
    glslVersion: GLSL3, vertexShader: VERT, fragmentShader: NRM_FRAG,
    uniforms: { uSrc: { value: rtA.texture }, uLayer: { value: 0 }, uTile: { value: 1 }, uH: { value: 0 }, uSize: { value: size } }, depthTest: false, depthWrite: false,
  });
  const prevRT = renderer.getRenderTarget();
  const prevXR = renderer.xr.enabled;
  const prevTM = renderer.toneMapping;
  const prevAuto = renderer.autoClear;
  renderer.xr.enabled = false;
  renderer.autoClear = false;
  quad.material = gen;
  for (let l = 0; l < LAYER_COUNT; l++) {
    gen.uniforms.uLayer.value = l;
    gen.uniforms.uTile.value = TILE[l];
    renderer.setRenderTarget(rtA, l);
    renderer.render(scene, cam);
  }
  quad.material = nrm;
  for (let l = 0; l < LAYER_COUNT; l++) {
    nrm.uniforms.uLayer.value = l;
    nrm.uniforms.uTile.value = TILE[l];
    nrm.uniforms.uH.value = HSCALE[l];
    renderer.setRenderTarget(rtD, l);
    renderer.render(scene, cam);
  }
  renderer.setRenderTarget(prevRT);
  renderer.xr.enabled = prevXR;
  renderer.toneMapping = prevTM;
  renderer.autoClear = prevAuto;
  gen.dispose();
  nrm.dispose();
  quad.geometry.dispose();
  void ClampToEdgeWrapping;
  return {
    albedo: rtA.texture,
    detail: rtD.texture,
    dispose() {
      rtA.dispose();
      rtD.dispose();
    },
  };
}

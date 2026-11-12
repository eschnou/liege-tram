/**
 * Far LOD: view-dependent impostors baked at load time from the near models (so the look matches).
 * Each archetype × variant is rendered from 8 azimuths with an orthographic camera into two atlases:
 *   leaf layer   R = baked shade (AO × leaf luminance), G = per-leaf random, B = leaf-keep value (< 0.5) or
 *                0.5 + keep for blossom petals, A = coverage (branches drawn first as depth-only occluders);
 *   branch layer R = baked shade, G = 0, B = 1 for twig cards, A = coverage.
 * The values are premultiplied by coverage (background 0) so mip-mapping stays consistent; the shader divides by A.
 * At runtime a camera-facing quad blends the two nearest azimuths (alpha-weighted on the MSAA / alpha-to-coverage
 * tiers, screen-door dithered on quest / low; same for the fade-in from the mid LOD), composites the season's leaves over
 * the bare structure (so autumn thinning and winter branches work at any distance) and is lit with a spherical crown
 * normal through three's standard lighting. One InstancedMesh, 2 triangles per tree.
 */
import {
  BufferAttribute, BufferGeometry, DoubleSide, LinearFilter, LinearMipmapLinearFilter, Mesh, MeshStandardMaterial, NoColorSpace, OrthographicCamera,
  Scene, ShaderMaterial, Color, Vector2, Vector4, WebGLRenderTarget, type Material, type Texture, type WebGLRenderer,
} from 'three';
import type { TreeSet } from './placement.ts';
import type { TreeModel } from './treegen.ts';
import { GLSL_FRAG_COMMON, GLSL_LAMP_FILL, NPHENO, setupCoverageFade, VEG_LIGHTS_FRAGMENT_BEGIN, type VegShared } from './materials.ts';
import { PHENOS, ARCHETYPES } from './species.ts';

export const VIEWS = 8;

const BAKE_VERT = /* glsl */ `
attribute vec4 aVeg;
attribute vec4 aVeg2;
varying vec2 vUv2;
varying float vKind;
varying float vAo;
varying float vCardRand;
varying float vUp;
void main() {
  vUv2 = uv;
  vKind = aVeg.w;
  vAo = aVeg2.x;
  vCardRand = aVeg2.y;
  vUp = normal.y;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const BAKE_FRAG = /* glsl */ `
uniform sampler2D uLeafTex;
uniform sampler2D uBarkTex;
uniform float uCell;
uniform int uPass; // 0 leaves, 1 branches, 2 depth-only occluder
varying vec2 vUv2;
varying float vKind;
varying float vAo;
varying float vCardRand;
varying float vUp;
void main() {
  float shade = vAo * (0.85 + 0.15 * vUp);
  if (vKind < 0.5) {
    if (uPass == 0) discard;
    float l = dot(texture2D(uBarkTex, vUv2).rgb, vec3(0.33));
    gl_FragColor = vec4(shade * (0.75 + 0.5 * l), 0.0, 0.0, 1.0);
    return;
  }
  float cell = vKind > 1.5 ? 12.0 : uCell;
  vec2 cuv = (vec2(mod(cell, 4.0), floor(cell * 0.25)) + clamp(vUv2, 0.004, 0.996)) * 0.25;
  vec4 t = texture2D(uLeafTex, cuv);
  if (t.a < 0.5) discard;
  bool petalCell = vKind < 1.5 && (uCell == 1.0 || uCell == 11.0);
  if (petalCell && t.b > 0.33) t.b = 1.0;
  bool stemPx = vKind > 1.5 || (t.b > 0.33 && t.b < 0.75);
  if (uPass == 1) {
    if (!stemPx) discard;
    gl_FragColor = vec4(shade * (0.6 + 0.6 * t.r), 0.0, 1.0, 1.0);
    return;
  }
  if (uPass == 2) discard;
  if (stemPx) discard;
  float keep = fract(t.g * 0.71 + vCardRand * 0.43);
  bool petal = t.b >= 0.75;
  gl_FragColor = vec4(shade * (0.5 + 0.8 * t.r) / 1.3, t.g, petal ? 0.5 + 0.49 * keep : 0.49 * keep, 1.0);
}
`;

export interface Impostors {
  geometry: BufferGeometry;
  material: MeshStandardMaterial;
  leafTex: Texture;
  branchTex: Texture;
  instanceData(trees: TreeSet): (i: number, out: Float32Array, o: number) => void;
  dispose(): void;
}

export function createImpostors(
  renderer: WebGLRenderer, models: TreeModel[][], _near: Material, shared: VegShared,
  o: { cell: number; lodIn: Vector2; alphaToCoverage: boolean },
): Impostors {
  const V = models[0].length;
  const nModels = models.length * V;
  const cols = 16;
  const cellsTotal = nModels * VIEWS;
  const rows = Math.ceil(cellsTotal / cols);
  const W = cols * o.cell, H = rows * o.cell;
  const mk = () => {
    // allocate WITH a mip chain (immutable storage), then switch automatic mip generation off for the bake
    const rt = new WebGLRenderTarget(W, H, { generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter, depthBuffer: true });
    rt.texture.colorSpace = NoColorSpace;
    renderer.initRenderTarget(rt);
    rt.texture.generateMipmaps = false;
    return rt;
  };
  const rtLeaf = mk(), rtBranch = mk();

  // per model: half size S and centre height yc of the square ortho frame (model units)
  const boxes: Vector4[] = [];
  const bakeMat = new ShaderMaterial({
    vertexShader: BAKE_VERT, fragmentShader: BAKE_FRAG, side: DoubleSide,
    uniforms: { uLeafTex: shared.uniforms.uLeafTex, uBarkTex: shared.uniforms.uBarkTex, uCell: { value: 0 }, uPass: { value: 0 } },
  });
  const occMat = bakeMat.clone();
  occMat.uniforms = { ...bakeMat.uniforms, uPass: { value: 2 } };
  occMat.colorWrite = false;
  const scene = new Scene();
  const mesh = new Mesh(models[0][0].geometry, bakeMat);
  mesh.frustumCulled = false;
  scene.add(mesh);
  const cam = new OrthographicCamera(-1, 1, 1, -1, 0.1, 200);

  const prevTarget = renderer.getRenderTarget();
  const prevClear = renderer.getClearColor(new Color());
  const prevAlpha = renderer.getClearAlpha();
  const prevAuto = renderer.autoClear;
  const prevTone = renderer.toneMapping;
  const prevShadow = renderer.shadowMap.autoUpdate;
  renderer.shadowMap.autoUpdate = false;
  renderer.toneMapping = 0;
  renderer.autoClear = false;
  renderer.setClearColor(0x000000, 0);
  for (const rt of [rtLeaf, rtBranch]) {
    renderer.setRenderTarget(rt);
    renderer.clear(true, true, true);
  }
  for (let a = 0; a < models.length; a++) {
    for (let v = 0; v < V; v++) {
      const m = models[a][v];
      const bb = m.geometry.boundingBox!;
      const rx = Math.max(Math.abs(bb.min.x), Math.abs(bb.max.x), Math.abs(bb.min.z), Math.abs(bb.max.z));
      const S = Math.max(bb.max.y / 2, rx) * 1.04;
      const yc = Math.max(S, bb.max.y / 2) - (S - bb.max.y / 2) * 0.0;
      const ycc = bb.max.y - S; // top of the tree touches the top of the frame
      const centre = Math.max(ycc, S * 0.0 + bb.max.y / 2);
      boxes.push(new Vector4(S, centre, 0, 0));
      void yc;
      mesh.geometry = m.geometry;
      bakeMat.uniforms.uCell.value = ARCHETYPES[a].leafCell;
      const mi = a * V + v;
      for (let k = 0; k < VIEWS; k++) {
        const phi = (k / VIEWS) * Math.PI * 2;
        cam.left = -S; cam.right = S; cam.top = S; cam.bottom = -S;
        cam.position.set(Math.cos(phi) * 100, centre, Math.sin(phi) * 100);
        cam.up.set(0, 1, 0);
        cam.lookAt(0, centre, 0);
        cam.updateProjectionMatrix();
        cam.updateMatrixWorld();
        const c = mi * VIEWS + k;
        const x = (c % cols) * o.cell, y = Math.floor(c / cols) * o.cell;
        for (const [rt, pass] of [[rtLeaf, 0], [rtBranch, 1]] as const) {
          renderer.setRenderTarget(rt);
          rt.viewport.set(x, y, o.cell, o.cell);
          rt.scissor.set(x, y, o.cell, o.cell);
          rt.scissorTest = true;
          renderer.setRenderTarget(rt);
          if (pass === 0) {
            mesh.material = occMat;
            renderer.render(scene, cam);
          }
          mesh.material = bakeMat;
          bakeMat.uniforms.uPass.value = pass;
          renderer.render(scene, cam);
        }
      }
    }
  }
  // one more (empty) render per atlas with mip-mapping on, so the mip chain is generated once
  const empty = new Scene();
  for (const rt of [rtLeaf, rtBranch]) {
    rt.scissorTest = false;
    rt.viewport.set(0, 0, W, H);
    rt.scissor.set(0, 0, W, H);
    rt.texture.generateMipmaps = true;
    renderer.setRenderTarget(rt);
    renderer.render(empty, cam);
  }
  renderer.setRenderTarget(prevTarget);
  renderer.setClearColor(prevClear, prevAlpha);
  renderer.autoClear = prevAuto;
  renderer.toneMapping = prevTone;
  renderer.shadowMap.autoUpdate = prevShadow;
  bakeMat.dispose();
  occMat.dispose();

  // ───── runtime geometry: one quad, corners in [-1, 1] ─────
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.name = 'tree impostor quad';

  const boxArr = boxes.map((b) => new Vector2(b.x, b.y));
  while (boxArr.length < 64) boxArr.push(new Vector2(1, 1));
  const material = new MeshStandardMaterial({ roughness: 0.9, metalness: 0, alphaTest: 0.5, alphaToCoverage: o.alphaToCoverage, side: DoubleSide });
  material.name = 'vegetation impostor';
  const uniforms = {
    uImpLeaf: { value: rtLeaf.texture },
    uImpBranch: { value: rtBranch.texture },
    uImpBox: { value: boxArr },
    uImpGrid: { value: new Vector2(cols, rows) },
    uImpTexSize: { value: new Vector2(W, H) },
    uLodIn: { value: o.lodIn },
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
uniform vec3 uViewPos;
uniform vec2 uLodIn;
uniform vec2 uImpBox[64];
uniform vec2 uImpGrid;
attribute vec4 aInst;
attribute vec4 aInst2;
varying vec2 vImpUvA;
varying vec2 vImpUvB;
varying float vImpBlend;
varying vec3 vImpN;
varying float vFadeIn;
varying vec3 vWPos;
varying float vBaseY;
varying vec3 vOrigin;
varying float vInstRand;
varying float vLamp;
varying vec2 vQ;
flat varying int vPheno;
`)
      .replace('#include <begin_vertex>', `
vec3 transformed = vec3(position);
vec3 impO = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
mat3 impM = mat3(modelMatrix) * mat3(instanceMatrix);
float sxz = length(impM[0]);
float sy = length(impM[1]);
float yaw = atan(-impM[0].z, impM[0].x);
int mi = int(aInst2.x + 0.5);
vec2 box = uImpBox[mi];
vec3 centre = impO + vec3(0.0, box.y * sy, 0.0);
vec3 toCam = cameraPosition - centre;
float dist = length(uViewPos - impO);
vFadeIn = clamp((dist - uLodIn.x) / (uLodIn.y - uLodIn.x), 0.0, 1.0); // linear; shaped in the fragment shader
// view-aligned quad, world up kept
vec3 fwd = normalize(toCam);
vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), fwd));
vec3 upv = cross(fwd, right);
// azimuth of the camera in model space
float cs = cos(yaw), sn = sin(yaw);
vec2 l = vec2(toCam.x * cs - toCam.z * sn, toCam.x * sn + toCam.z * cs);
float phi = atan(l.y, l.x);
float f = phi / (6.2831853 / ${VIEWS}.0);
f = f < 0.0 ? f + ${VIEWS}.0 : f;
float k0 = floor(f);
vImpBlend = f - k0;
float k1 = mod(k0 + 1.0, ${VIEWS}.0);
float c0 = float(mi) * ${VIEWS}.0 + k0, c1 = float(mi) * ${VIEWS}.0 + k1;
vec2 cell0 = vec2(mod(c0, uImpGrid.x), floor(c0 / uImpGrid.x));
vec2 cell1 = vec2(mod(c1, uImpGrid.x), floor(c1 / uImpGrid.x));
vec2 q = position.xy;
vQ = q;
// the baked image's x axis is the bake camera's right = -(model right as seen) : mirror to match
vec2 cuv = vec2(q.x * 0.5 + 0.5, q.y * 0.5 + 0.5);
vImpUvA = (cell0 + cuv) / uImpGrid;
vImpUvB = (cell1 + cuv) / uImpGrid;
vec3 impWorld = centre + right * (q.x * box.x * sxz) + upv * (q.y * box.x * sy);
vImpN = vec3(q.x * 0.9, q.y * 0.75 + 0.15, 0.55);
vWPos = impWorld;
vBaseY = impO.y;
vOrigin = impO;
vInstRand = aInst.y;
vLamp = aInst.z;
vPheno = int(aInst.x + 0.5);
`)
      .replace('#include <project_vertex>', `
vec4 mvPosition = viewMatrix * vec4(impWorld, 1.0);
gl_Position = projectionMatrix * mvPosition;
if (vFadeIn <= 0.0) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
`)
      .replace('#include <worldpos_vertex>', 'vec4 worldPosition = vec4(impWorld, 1.0);');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
${GLSL_FRAG_COMMON}
uniform sampler2D uImpLeaf;
uniform sampler2D uImpBranch;
uniform vec2 uImpTexSize;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uStreetLights;
uniform float uLampGain;
varying vec2 vImpUvA;
varying vec2 vImpUvB;
varying float vImpBlend;
varying vec3 vImpN;
varying float vFadeIn;
varying vec3 vWPos;
varying float vBaseY;
varying vec3 vOrigin;
varying float vInstRand;
varying float vLamp;
varying vec2 vQ;
flat varying int vPheno;
${GLSL_LAMP_FILL}
/** One baked view: albedo, shade, leaf flag (out) and alpha (returned). */
float impSample(vec2 uv, vec2 gdx, vec2 gdy, float boost, vec4 ph, out vec3 alb, out float shade, out float leaf) {
  vec4 tl = textureGrad(uImpLeaf, uv, gdx, gdy);
  vec4 tb = textureGrad(uImpBranch, uv, gdx, gdy);
  vec3 ld = tl.rgb / max(tl.a, 1e-3);
  vec3 bd = tb.rgb / max(tb.a, 1e-3);
  tl.a = min(1.0, tl.a * boost);
  tb.a = min(1.0, tb.a * boost);
  alb = vec3(0.0);
  shade = 1.0;
  leaf = 0.0;
  bool petal = ld.b >= 0.5;
  float keep = petal ? (ld.b - 0.5) / 0.49 : ld.b / 0.49;
  if (tl.a > 0.3 && (petal ? keep < ph.w * 1.1 : keep < ph.x)) {
    alb = petal ? BLOSSOM(vPheno) * 0.85 : vegLeafColour(vPheno, ld.g, 0.5, vInstRand, 0.6).rgb;
    shade = ld.r * 1.3;
    leaf = 1.0;
    return tl.a;
  }
  if (tb.a > 0.3) {
    alb = mix(BARKA(vPheno), BARKB(vPheno), 0.35);
    shade = bd.r;
    return max(tb.a, 0.5) * 1.1;
  }
  return 0.0;
}
`)
      .replace('#include <alphatest_fragment>', `#include <alphatest_fragment>
#ifdef ALPHA_TO_COVERAGE
  diffuseColor.a *= impCov;
  if (diffuseColor.a <= 0.0) discard;
#endif
`)
      .replace('#include <map_fragment>', `
// gradients from the continuous UV (a per-pixel A/B view choice would make them explode at every switch)
vec2 gdx = dFdx(vImpUvA), gdy = dFdy(vImpUvA);
// coverage preservation: mip-averaged alpha of a crown drops towards 0.5; boost it with the mip level
vec2 tdx = gdx * uImpTexSize, tdy = gdy * uImpTexSize;
float impLod = max(0.0, 0.5 * log2(max(max(dot(tdx, tdx), dot(tdy, tdy)), 1e-6)));
float boost = 1.0 + impLod * 0.35;
vec4 ph = PHENO(vPheno);
float impShade = 1.0;
float vegLeaf = 0.0;
vec3 alb = vec3(0.0);
#ifdef ALPHA_TO_COVERAGE
  // MSAA tiers: blend the two nearest baked azimuths continuously (alpha-weighted) and fade in through the coverage
  // alpha (applied after the alpha test below): no screen-door pattern.
  float impCov = vegCoverage(clamp(vFadeIn * 2.0, 0.0, 1.0));
  vec3 albB; float shB, lfB;
  float aA = impSample(vImpUvA, gdx, gdy, boost, ph, alb, impShade, vegLeaf);
  float aB = impSample(vImpUvB, gdx, gdy, boost, ph, albB, shB, lfB);
  float wA = aA * (1.0 - vImpBlend), wB = aB * vImpBlend;
  float alpha = wA + wB;
  float wn = 1.0 / max(alpha, 1e-4);
  alb = (alb * wA + albB * wB) * wn;
  impShade = (impShade * wA + shB * wB) * wn;
  vegLeaf = (vegLeaf * wA + lfB * wB) * wn;
#else
  // no MSAA (quest / low): screen-door dither for the fade-in and the azimuth blend
  float vegDither = vegBayer(gl_FragCoord.xy);
  if (vegDither < 1.0 - smoothstep(0.0, 1.0, vFadeIn)) discard;
  float alpha = impSample(vegDither < vImpBlend ? vImpUvB : vImpUvA, gdx, gdy, boost, ph, alb, impShade, vegLeaf);
#endif
// the baked shade is ambient occlusion × leaf luminance: apply it once, through the lighting (vAo)
diffuseColor.rgb = alb * (0.85 + 0.25 * impShade);
diffuseColor.a = alpha;
float vAo = clamp(impShade * 1.1, 0.3, 1.0);
`)
      .replace('#include <normal_fragment_begin>', `
vec3 normal = normalize(vImpN);
vec3 nonPerturbedNormal = normal;
{
  vec3 wn = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
  float snow = clamp(uSnowCover * 1.3, 0.0, 1.0) * smoothstep(0.0, 0.6, wn.y) * (vegLeaf > 0.5 ? 0.7 : 0.5);
  diffuseColor.rgb *= mix(1.0, 0.75, uWetness * (1.0 - snow));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.88, 0.9, 0.94), snow);
}
`)
      .replace(
        '#include <aomap_fragment>',
        `reflectedLight.indirectDiffuse *= vAo;\nreflectedLight.indirectSpecular *= vAo * 0.12;\nreflectedLight.directSpecular *= 0.12;\nreflectedLight.directDiffuse *= mix(1.0, vAo, 0.5);`,
      )
      .replace('#include <lights_fragment_begin>', VEG_LIGHTS_FRAGMENT_BEGIN)
      .replace('#include <opaque_fragment>', `
{
  vec3 Vw = normalize(vWPos - cameraPosition);
  if (vegLeaf > 0.0) {
    float back = pow(max(dot(Vw, uSunDir), 0.0), 4.0);
    outgoingLight += diffuseColor.rgb * RECIPROCAL_PI * uSunColor * 0.8 * back * vAo * smoothstep(-0.05, 0.05, uSunDir.y);
  }
  if (uStreetLights > 0.001 && vLamp > 0.0) {
    vec3 lwn = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
    outgoingLight += vegLampFill(vLamp, vOrigin, vWPos, lwn, diffuseColor.rgb, uLampGain * 0.8) * uStreetLights;
  }
}
#include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => 'veg-impostor';
  if (o.alphaToCoverage) setupCoverageFade(material, shared);

  const phenoCount = Math.min(NPHENO, PHENOS.length);
  void phenoCount;

  return {
    geometry,
    material,
    leafTex: rtLeaf.texture,
    branchTex: rtBranch.texture,
    instanceData(trees: TreeSet) {
      return (i, out, off) => {
        out[off] = trees.arch[i] * V + trees.variant[i];
        out[off + 1] = 0;
        out[off + 2] = 0;
        out[off + 3] = 0;
      };
    },
    dispose() {
      rtLeaf.dispose();
      rtBranch.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}

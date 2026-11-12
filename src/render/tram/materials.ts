/**
 * Materials for the tram. Static materials are shared by every tram (cached per quality tier);
 * stateful ones (doors, lamps, interior light, displays, windscreen rain) are cloned per instance and
 * read their uniforms from a per-instance `TramUniforms` object. All patches use a fixed
 * customProgramCacheKey so the clones share compiled programs.
 */
import {
  Color,
  DataTexture,
  DoubleSide,
  FrontSide,
  type IUniform,
  type Material,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  RedFormat,
  type Texture,
  UnsignedByteType,
  Vector2,
  LinearFilter,
} from 'three';
import type { QualitySettings } from '../../core/contracts.ts';
import { MeshDepthMaterial, RGBADepthPacking, Vector4 } from 'three';
import { LIV_VERT, LIV_VERT_DECL, livFragDecl, livPaintFrag } from './livery.ts';

export const LAMP_COUNT = 48;

export interface TramUniforms {
  uDoor: IUniform<Vector2>;
  uDoorTravel: IUniform<Vector2>; // plug-out, slide distance
  uSaloon: IUniform<Color>;
  uCab: IUniform<Color>;
  uLamp: IUniform<Color[]>;
  uRain: IUniform<number>;
  uTime: IUniform<number>;
  uWipe: IUniform<Texture>;
  uDropTint: IUniform<Color>;
  uFloorY: IUniform<number>;
  /** livery lettering atlas (the per-instance display canvas) + rects (u0, v0, u1, v1) */
  uLogo: IUniform<Texture | null>;
  uLogoTec: IUniform<Vector4>;
  uLogoCaf: IUniform<Vector4>;
  uLogoFleet: IUniform<Vector4>;
  /** arch-centre lateral distance at the mask (x) and at the cap grille (y) */
  uLivW: IUniform<Vector2>;
}

export function createUniforms(floorY: number, wipe: Texture): TramUniforms {
  const lamps: Color[] = [];
  for (let i = 0; i < LAMP_COUNT; i++) lamps.push(new Color(0, 0, 0));
  return {
    uDoor: { value: new Vector2(0, 0) },
    uDoorTravel: { value: new Vector2(0.05, 0.66) },
    uSaloon: { value: new Color(0, 0, 0) },
    uCab: { value: new Color(0, 0, 0) },
    uLamp: { value: lamps },
    uRain: { value: 0 },
    uTime: { value: 0 },
    uWipe: { value: wipe },
    uDropTint: { value: new Color(0.2, 0.2, 0.22) },
    uFloorY: { value: floorY },
    uLogo: { value: null },
    uLogoTec: { value: new Vector4(0, 0, 1, 1) },
    uLogoCaf: { value: new Vector4(0, 0, 1, 1) },
    uLogoFleet: { value: new Vector4(0, 0, 1, 1) },
    uLivW: { value: new Vector2(1.2, 0.8) },
  };
}

export function createWipeTexture(w: number, h: number): DataTexture {
  const t = new DataTexture(new Uint8Array(w * h), w, h, RedFormat, UnsignedByteType);
  t.magFilter = LinearFilter;
  t.minFilter = LinearFilter;
  t.needsUpdate = true;
  return t;
}

interface PatchFlags {
  door?: boolean;
  light?: boolean; // interior fake lighting (emissive = albedo * zone light)
  lamp?: boolean;
  glass?: boolean; // premultiplied: reflections at full strength, transmission by (1 - alpha)
  rain?: boolean;
  /** livery paint shading (implies livmask) */
  livery?: boolean;
  /** discard by livery mode (nose glazing / holes) */
  livmask?: boolean;
}

const VERT_DECL = /* glsl */ `
attribute vec4 extra;
varying vec4 vExtra;
varying vec3 vObjPos;
varying vec3 vObjN;
uniform vec2 uDoor;
uniform vec2 uDoorTravel;
`;

const VERT_DOOR = /* glsl */ `
vExtra = extra;
vObjPos = position;
vObjN = normal;
#ifdef TRAM_DOOR
{
  float dOpen = extra.x < -0.5 ? uDoor.x : (extra.x > 0.5 ? uDoor.y : 0.0);
  float plug = smoothstep(0.0, 0.16, dOpen) - 0.35 * smoothstep(0.85, 1.0, dOpen);
  float slide = smoothstep(0.1, 0.97, dOpen);
  transformed.x += extra.w * plug * uDoorTravel.x;
  transformed.z += extra.y * slide * uDoorTravel.y * abs(extra.w);
}
#endif
`;

const LIV_UNIFORMS = /* glsl */ `
uniform sampler2D uLogo;
uniform vec4 uLogoTec;
uniform vec4 uLogoCaf;
uniform vec4 uLogoFleet;
uniform vec2 uLivW;
`;

const FRAG_DECL = /* glsl */ `
varying vec4 vExtra;
varying vec3 vObjPos;
varying vec3 vObjN;
uniform vec3 uSaloon;
uniform vec3 uCab;
uniform float uFloorY;
#ifdef TRAM_LAMP
uniform vec3 uLamp[${LAMP_COUNT}];
#endif
#ifdef TRAM_RAIN
uniform float uRain;
uniform float uTime;
uniform sampler2D uWipe;
uniform vec3 uDropTint;
float tramHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
// One layer of drops. Returns (dx, dy, mask) in drop-local normal-gradient form.
vec3 dropLayer(vec2 uv, float cell, float age, float fill, float seed) {
  vec2 g = uv / cell;
  vec2 id = floor(g);
  vec2 f = fract(g) - 0.5;
  float h = tramHash(id + seed);
  float h2 = tramHash(id * 1.7 + seed + 3.1);
  float t0 = h * fill;                  // age at which this drop appears
  if (age < t0) return vec3(0.0);
  float grow = clamp((age - t0) / (fill * 0.35 + 0.5), 0.0, 1.0);
  vec2 c = (vec2(h2, fract(h * 7.3)) - 0.5) * 0.55;
  float r = (0.18 + 0.22 * fract(h2 * 13.1)) * (0.55 + 0.45 * grow);
  vec2 d = (f - c) / r;
  float q = dot(d, d);
  if (q > 1.0) return vec3(0.0);
  float z = sqrt(1.0 - q);
  return vec3(d * 0.9, z);
}
#endif
`;

const FRAG_NORMAL = /* glsl */ `
#ifdef TRAM_RAIN
float tramDrop = 0.0;
{
  vec2 ruv = vExtra.zw; // windscreen metric uv (metres)
  if (ruv.x > -50.0) {
    float age = texture2D(uWipe, vec2(ruv.x / 2.9, ruv.y / 1.75)).r * 40.0;
    vec3 a = dropLayer(ruv, 0.009, age, 22.0, 1.0);
    vec3 b = dropLayer(ruv + 0.37, 0.02, age, 34.0, 7.0);
    // running streaks (column based), only after enough water accumulated
    float col = floor(ruv.x / 0.03);
    float hc = tramHash(vec2(col, 9.0));
    float sp = 0.05 + 0.12 * hc;
    float yy = fract(ruv.y / 1.6 + uTime * sp + hc * 5.0);
    float run = step(18.0 + 40.0 * hc, age) * step(0.75, hc);
    float fx = fract(ruv.x / 0.03) - 0.5;
    float head = smoothstep(0.03, 0.0, abs(yy - 0.5)) * smoothstep(0.25, 0.0, abs(fx));
    float trail = smoothstep(0.5, 0.52, yy) * (1.0 - smoothstep(0.52, 0.9, yy)) * smoothstep(0.08, 0.0, abs(fx)) * 0.5;
    vec3 dsum = a + b;
    tramDrop = clamp(max(a.z, b.z) + (head + trail) * run, 0.0, 1.0);
    if (tramDrop > 0.0) {
      vec3 bump = vec3(-dsum.x, -dsum.y, 0.0) * 0.9 + vec3(fx * 2.0 * head * run, 0.0, 0.0);
      normal = normalize(normal + bump.x * normalize(cross(normal, vec3(0.0, 1.0, 0.0))) + bump.y * vec3(0.0, 1.0, 0.0) * 0.6);
    }
  }
}
#endif
`;

const FRAG_EMISSIVE = /* glsl */ `
#ifdef TRAM_LIGHT
{
  float zone = vExtra.z;
  vec3 L = zone > 0.5 ? uCab : uSaloon;
  float hy = vObjPos.y - uFloorY;
  // light comes from the ceiling coves: floor and seat tops get direct light, walls less, ceiling is lit by bounce
  float up = normalize(vObjN).y;
  float f = (0.3 + 0.7 * smoothstep(-0.1, 2.2, hy)) * (0.7 + 0.3 * max(up, 0.0)) * (hy > 2.1 ? 0.75 : 1.0);
  totalEmissiveRadiance += diffuseColor.rgb * L * f;
}
#endif
#ifdef TRAM_LIVERY
totalEmissiveRadiance += livEmissive;
#elif defined(TRAM_LAMP)
totalEmissiveRadiance += uLamp[int(vExtra.z + 0.5)];
#endif
#ifdef TRAM_RAIN
// drops: lensing darkens the rim and slightly brightens the core (they refract the bright sky)
{
  float rim = tramDrop * (1.0 - tramDrop) * 4.0;
  diffuseColor.a = clamp(diffuseColor.a + rim * 0.35 + tramDrop * 0.08, 0.0, 1.0);
  totalEmissiveRadiance += uDropTint * smoothstep(0.55, 1.0, tramDrop) * 0.5;
}
#endif
`;

function patch(m: Material, flags: PatchFlags, uniforms: TramUniforms | null): void {
  const key = 'tram' + (flags.door ? 'D' : '') + (flags.light ? 'L' : '') + (flags.lamp ? 'P' : '') + (flags.glass ? 'G' : '') + (flags.rain ? 'R' : '') + (flags.livery ? 'V' : '') + (flags.livmask ? 'M' : '');
  const liv = flags.livery || flags.livmask;
  if (flags.glass) m.premultipliedAlpha = true;
  m.onBeforeCompile = (sh) => {
    if (uniforms) Object.assign(sh.uniforms, uniforms);
    else {
      // static materials still need the declared uniforms
      sh.uniforms.uDoor = { value: new Vector2() };
      sh.uniforms.uDoorTravel = { value: new Vector2() };
      sh.uniforms.uSaloon = { value: new Color() };
      sh.uniforms.uCab = { value: new Color() };
      sh.uniforms.uFloorY = { value: 0 };
    }
    let defs = '';
    if (flags.door) defs += '#define TRAM_DOOR\n';
    if (flags.light) defs += '#define TRAM_LIGHT\n';
    if (flags.lamp) defs += '#define TRAM_LAMP\n';
    if (flags.rain) defs += '#define TRAM_RAIN\n';
    if (flags.livery) defs += '#define TRAM_LIVERY\n';
    sh.vertexShader = defs + VERT_DECL + (liv ? LIV_VERT_DECL : '') + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n' + VERT_DOOR + (liv ? LIV_VERT : ''));
    let fs = defs + FRAG_DECL + (liv ? LIV_UNIFORMS + livFragDecl() : '') + sh.fragmentShader;
    if (liv) {
      fs = fs.replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n{ LivCode lcD = livDecode(vLivK); if (livDiscard(lcD, vLiv, vObjPos.y)) discard; }');
    }
    if (flags.livery) {
      fs = fs.replace('#include <color_fragment>', '#include <color_fragment>\nfloat livSilver = 0.0; vec3 livEmissive = vec3(0.0);\n' + livPaintFrag());
      fs = fs.replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = mix(metalnessFactor, 0.72, livSilver);');
      fs = fs.replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, roughnessFactor * 0.8 + 0.03, livSilver);');
    }
    fs = fs.replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + FRAG_NORMAL);
    fs = fs.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + FRAG_EMISSIVE);
    if (flags.light) {
      // inside the car body the sky is seen only through the windows: damp ambient/indirect light
      fs = fs.replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.indirectDiffuse *= 0.65; reflectedLight.indirectSpecular *= 0.6;');
    }
    if (flags.glass) {
      fs = fs.replace(
        '#include <opaque_fragment>',
        'gl_FragColor = vec4( (totalDiffuse + totalEmissiveRadiance) * diffuseColor.a + totalSpecular * (gl_FrontFacing ? 1.0 : 0.14), diffuseColor.a );',
      );
      fs = fs.replace('#include <premultiplied_alpha_fragment>', '');
    }
    sh.fragmentShader = fs;
  };
  m.customProgramCacheKey = () => key;
}

export interface SharedMaterials {
  silver: MeshPhysicalMaterial;
  plastic: MeshStandardMaterial;
  metal: MeshStandardMaterial;
  blackStatic: MeshPhysicalMaterial;
}

export interface InstanceMaterials {
  black: MeshPhysicalMaterial;
  glass: MeshStandardMaterial;
  screen: MeshStandardMaterial;
  interior: MeshStandardMaterial;
  stainless: MeshStandardMaterial;
  lamp: MeshStandardMaterial;
  display: MeshBasicMaterial;
  decal: MeshStandardMaterial;
  cabDisplay: MeshBasicMaterial | null;
}

const sharedCache = new Map<string, SharedMaterials>();

export function sharedMaterials(q: QualitySettings): SharedMaterials {
  let s = sharedCache.get(q.tier);
  if (s) return s;
  const cheap = q.tier === 'quest';
  const silver = new MeshPhysicalMaterial({
    color: 0xffffff,
    vertexColors: true,
    metalness: 0.55,
    roughness: 0.3,
    clearcoat: cheap ? 0 : 1,
    clearcoatRoughness: 0.06,
  });
  const blackStatic = new MeshPhysicalMaterial({ color: 0x1d1f24, metalness: 0.1, roughness: 0.38, clearcoat: cheap ? 0 : 1, clearcoatRoughness: 0.04 });
  const plastic = new MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.62, metalness: 0 });
  const metal = new MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.42, metalness: 0.85 });
  s = { silver, plastic, metal, blackStatic };
  sharedCache.set(q.tier, s);
  return s;
}

/** Wet sheen: called once per frame with env.wetness; affects the shared paints. */
export function applyWetness(s: SharedMaterials, inst: InstanceMaterials, wet: number): void {
  s.silver.roughness = 0.3 - 0.16 * wet;
  inst.black.roughness = 0.36 - 0.22 * wet;
  s.blackStatic.roughness = inst.black.roughness;
}

export function instanceMaterials(
  q: QualitySettings,
  U: TramUniforms,
  maps: { interior: Texture; display: Texture; cabDisplay: Texture | null },
): InstanceMaterials {
  const cheap = q.tier === 'quest';
  const black = new MeshPhysicalMaterial({ color: 0xffffff, metalness: 0.08, roughness: 0.36, clearcoat: cheap ? 0 : 1, clearcoatRoughness: 0.04, side: DoubleSide });
  patch(black, { door: true, lamp: true, livery: true }, U);
  // Tinted body-side glazing. opacity = 1 - visible transmission (premultiplied blend, see patch()): ~35 % here.
  // The side windows still read dark from outside because the saloon is far darker than the street, but from a
  // window seat the city is visible (0.9 = 10 % transmission made the outside look like night).
  const glass = new MeshStandardMaterial({
    color: 0x050607,
    metalness: 0,
    roughness: 0.04,
    transparent: true,
    opacity: 0.65,
    side: DoubleSide,
    depthWrite: false,
    envMapIntensity: 1.0,
  });
  patch(glass, { door: true, glass: true, livmask: true }, U);
  // Laminated windscreen: ≥ 75 % visible transmission (EU minimum for windscreens); 0.4 (60 %) made noon look like dusk.
  const screen = new MeshStandardMaterial({
    color: 0x0b0e0f,
    metalness: 0,
    roughness: 0.03,
    transparent: true,
    opacity: 0.18,
    side: DoubleSide,
    depthWrite: false,
    envMapIntensity: 0.55,
  });
  patch(screen, { glass: true, rain: true, livmask: true }, U);
  const interior = new MeshStandardMaterial({ map: maps.interior, vertexColors: true, roughness: 0.66, metalness: 0 });
  patch(interior, { door: true, light: true, livmask: true }, U);
  const stainless = new MeshStandardMaterial({ color: 0xc9cdd1, metalness: 1, roughness: 0.22 });
  patch(stainless, { light: true }, U);
  const lamp = new MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.2, metalness: 0 });
  patch(lamp, { lamp: true, door: true }, U);
  const display = new MeshBasicMaterial({ map: maps.display, color: 0xffffff, side: FrontSide, toneMapped: true });
  const decal = new MeshStandardMaterial({ map: maps.display, transparent: true, roughness: 0.5, metalness: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  const cabDisplay = maps.cabDisplay ? new MeshBasicMaterial({ map: maps.cabDisplay, color: 0xffffff }) : null;
  return { black, glass, screen, interior, stainless, lamp, display, decal, cabDisplay };
}

export function disposeInstanceMaterials(m: InstanceMaterials): void {
  for (const k of Object.keys(m) as (keyof InstanceMaterials)[]) m[k]?.dispose();
}

/**
 * Shadow-depth material honouring the livery holes (nose glazing), shared by every tram. A separate instance is
 * used for skinned meshes (cheap variant) so one material does not switch programs between skinned and rigid users.
 */
const depthMats: (MeshDepthMaterial | null)[] = [null, null];
export function liveryDepthMaterial(skinned = false): MeshDepthMaterial {
  const cached = depthMats[skinned ? 1 : 0];
  if (cached) return cached;
  const m = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = 'varying vec3 vObjPos;\n' + LIV_VERT_DECL + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvObjPos = position;\n' + LIV_VERT);
    sh.fragmentShader =
      'varying vec3 vObjPos;\n' +
      livFragDecl() +
      sh.fragmentShader.replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n{ LivCode lcD = livDecode(vLivK); if (livDiscard(lcD, vLiv, vObjPos.y)) discard; }');
  };
  m.customProgramCacheKey = () => 'tramLivDepth';
  depthMats[skinned ? 1 : 0] = m;
  return m;
}

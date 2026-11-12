/**
 * Materials of the hand-modelled landmarks: a handful of MeshStandardMaterials patched with procedural shading
 * (no textures), all driven by the shared sky uniforms so nothing is updated per object per frame.
 *
 *   steel    white painted steel (Calatrava ribs, arches, tubes) — vertex colour; colour alpha = floodlight mask
 *            (night: lit from below at architectural levels).
 *   glass    the Guillemins glazing: tinted, fresnel-weighted alpha with premultiplied blending so the sky
 *            reflection is never dimmed by the transparency, mullion grid, warm interior glow at night.
 *   masonry  stone / concrete / slate / metal cladding selected per vertex (colour alpha = type / 10, +0.05 = floodlit):
 *            0 white concrete, 1 pale limestone ashlar, 2 blue limestone, 3 polished granite / marble, 4 slate,
 *            5 bronze-brown metal mesh, 6 brick, 7 painted render, 8 rail bed (ballast + rails), 9 platform paving.
 *   bronze   cast bronze with green patina streaks (colour = base tone).
 *   windows  glazing of classical façades and the station hall: dark reflective glass with a room behind, lit at night
 *            (colour alpha: 0 = dwelling/office (uWindowsLit), 1 = public hall always lit after dusk).
 *   tower    the Tour Paradis curtain wall: reflective blue glass, silver mullions every 1.35 m, staggered white
 *            fins, floor slabs, offices lit at night (uv = perimeter metres, height metres).
 */
import { CustomBlending, DoubleSide, MeshStandardMaterial, OneFactor, OneMinusSrcAlphaFactor, type WebGLProgramParametersWithUniforms } from 'three';
import type { SkyEnvironment } from '../../env/index.ts';

export interface LandmarkMaterials {
  steel: MeshStandardMaterial;
  glass: MeshStandardMaterial;
  glassFar: MeshStandardMaterial;
  masonry: MeshStandardMaterial;
  bronze: MeshStandardMaterial;
  windows: MeshStandardMaterial;
  tower: MeshStandardMaterial;
  dispose(): void;
}

const COMMON = /* glsl */ `
varying vec3 vLWPos;
varying vec3 vLWNrm;
varying vec2 vLUv;
uniform float uLTime;
uniform float uLNight;
uniform float uLStreet;
uniform float uLWin;
uniform vec3 uLAmb;
uniform float uLSnow;
float lh21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float lh11(float x) { return lh21(vec2(x, x * 0.37 + 1.7)); }
float lnoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(lh21(i), lh21(i + vec2(1, 0)), u.x), mix(lh21(i + vec2(0, 1)), lh21(i + vec2(1, 1)), u.x), u.y);
}
float lfbm(vec2 p) { return lnoise(p) * 0.5 + lnoise(p * 2.03 + 5.1) * 0.3 + lnoise(p * 4.11 + 1.3) * 0.2; }
// anti-aliased line mask: 1 on lines of half-width w (same unit as x) repeating every period
float lgrid(float x, float period, float w) {
  float d = abs(fract(x / period + 0.5) - 0.5) * period;
  float fw = fwidth(x) * 0.75 + 1e-4;
  float m = 1.0 - smoothstep(w - fw, w + fw, d);
  return mix(m, w * 2.0 / period, smoothstep(0.3, 0.9, fw / period * 2.0));
}
`;

const VERT_PARS = /* glsl */ `
varying vec3 vLWPos;
varying vec3 vLWNrm;
varying vec2 vLUv;
`;
const VERT_MAIN = /* glsl */ `
vLWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
vLWNrm = normalize(mat3(modelMatrix) * objectNormal);
vLUv = uv;
`;

interface Patch {
  pars?: string;
  /** Runs after color_fragment; may set lAlbedo, lRough, lMetal, lEmit, and read vColor. */
  surface: string;
  defines?: string;
}

function patch(m: MeshStandardMaterial, sky: SkyEnvironment, key: string, p: Patch, extra?: (s: WebGLProgramParametersWithUniforms) => void): void {
  const u = sky.uniforms;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uLTime: u.uTime, uLNight: u.uNight, uLStreet: u.uStreetLights, uLWin: u.uWindowsLit, uLAmb: u.uAmbient, uLSnow: u.uSnowCover });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${VERT_MAIN}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${p.defines ?? ''}${COMMON}${p.pars ?? ''}\nvec3 lAlbedo; float lRough; float lMetal; vec3 lEmit;`)
      .replace('#include <color_fragment>', `#include <color_fragment>\nlAlbedo = diffuseColor.rgb; lRough = roughness; lMetal = metalness; lEmit = vec3(0.0);\n${p.surface}\ndiffuseColor.rgb = lAlbedo;`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = lRough;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = lMetal;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += lEmit;');
    extra?.(shader);
  };
  m.customProgramCacheKey = () => `liege-landmarks-${key}`;
}

export function createLandmarkMaterials(sky: SkyEnvironment, cheap: boolean): LandmarkMaterials {
  const cheapDef = cheap ? '#define CHEAP\n' : '';

  // ───────────── white painted steel ─────────────
  const steel = new MeshStandardMaterial({ vertexColors: true, roughness: 0.38, metalness: 0.1, side: DoubleSide });
  patch(steel, sky, `steel${cheap}`, {
    defines: cheapDef,
    surface: /* glsl */ `
      float flood = vColor.a;
      lAlbedo *= 0.94 + 0.06 * lnoise(vLWPos.xz * 0.7 + vLWPos.y * 0.3);
      float below = clamp(-vLWNrm.y, 0.0, 1.0);
      // architectural floodlights from below (Guillemins): cool white, brightest on downward faces
      lEmit = lAlbedo * vec3(0.82, 0.9, 1.0) * uLStreet * flood * (0.03 + 1.3 * smoothstep(0.05, 0.8, below));
    `,
  });

  sky.applyWetness(steel, { porosity: 0.0, puddles: false, snow: true });

  // ───────────── vault glazing ─────────────
  const mkGlass = (far: boolean) => {
    const g = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.06, metalness: 0.0, transparent: true, depthWrite: false, side: DoubleSide, vertexColors: true });
    g.blending = CustomBlending;
    g.blendSrc = OneFactor;
    g.blendDst = OneMinusSrcAlphaFactor;
    g.blendSrcAlpha = OneFactor;
    g.blendDstAlpha = OneMinusSrcAlphaFactor;
    patch(
      g,
      sky,
      `glass${far ? 'far' : ''}${cheap}`,
      {
        defines: cheapDef + (far ? '#define FAR\n' : ''),
        pars: 'float gA;',
        surface: /* glsl */ `
          // uv: x = metres along the station axis, y = metres across along the ribs
          vec3 tint = vec3(0.78, 0.88, 0.9);
          float pane = lh21(floor(vec2(vLUv.x / 5.26, vLUv.y / 1.55)));
          lEmit = vec3(0.0);
          lAlbedo = tint * (0.42 + 0.06 * pane);
          lRough = 0.08 + 0.06 * pane;
          float mull = max(lgrid(vLUv.y, 1.55, 0.03), 0.6 * lgrid(vLUv.x, 1.315, 0.025));
          gA = 0.5 + 0.08 * pane;
          #ifdef FAR
          // ribs drawn in the shader on the far version
          float rib = lgrid(vLUv.x + 0.0, 5.263, 0.3);
          mull = max(mull, rib);
          #endif
          lAlbedo = mix(lAlbedo, vec3(0.86, 0.87, 0.86), mull);
          lRough = mix(lRough, 0.4, mull);
          if (gl_FrontFacing) {
            // seen from above / outside: milky silver sheen (fritted laminated glass)
            gA = mix(0.72 + 0.08 * pane, 1.0, mull);
          } else {
            // seen from underneath: bright, the sky light comes through
            gA = mix(0.2, 1.0, mull);
            lAlbedo *= 0.6;
            lEmit += (1.0 - mull) * tint * uLAmb * 1.3 * (1.0 - uLNight);
          }
          // snow settling on the gentler parts of the vault
          float snowy = uLSnow * smoothstep(0.45, 0.85, vLWNrm.y) * (0.75 + 0.25 * lnoise(vLWPos.xz * 0.15));
          lAlbedo = mix(lAlbedo, gl_FrontFacing ? vec3(0.86, 0.88, 0.92) : vec3(0.35, 0.37, 0.4), snowy);
          lRough = mix(lRough, 0.85, snowy);
          gA = mix(gA, 0.97, snowy);
          // warm interior light seen through the glass at night + floodlit rib undersides behind it
          float hall = vColor.a;
          float fromBelow = gl_FrontFacing ? 0.0 : 1.0;
          lEmit += (vec3(1.0, 0.86, 0.66) * (0.05 + 0.1 * fromBelow) * hall + vec3(0.85, 0.92, 1.0) * 0.08 * fromBelow) * uLStreet * (1.0 - mull);
          lEmit += mull * vec3(0.85, 0.92, 1.0) * (0.06 + 0.4 * fromBelow) * uLStreet;
        `,
      },
      (s) => {
        s.fragmentShader = s.fragmentShader
          .replace(
            '#include <opaque_fragment>',
            /* glsl */ `
            float nv = abs(dot(normalize(normal), normalize(vViewPosition)));
            float fres = pow(1.0 - nv, 5.0);
            float a = clamp(mix(gA, 1.0, fres * 0.85), 0.0, 1.0);
            gl_FragColor = vec4(totalDiffuse * a + totalSpecular * (0.85 + 0.6 * fres) + totalEmissiveRadiance, a);`,
          )
          .replace('#include <fog_fragment>', 'gl_FragColor.rgb /= max(gl_FragColor.a, 1e-3);\n#include <fog_fragment>\ngl_FragColor.rgb *= gl_FragColor.a;');
      },
    );
    return g;
  };
  const glass = mkGlass(false);
  const glassFar = mkGlass(true);

  // ───────────── masonry (stone, concrete, slate, cladding) ─────────────
  const masonry = new MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, side: DoubleSide });
  patch(masonry, sky, `masonry${cheap}`, {
    defines: cheapDef,
    surface: /* glsl */ `
      float code = vColor.a * 10.0;
      int mt = int(floor(code + 0.01));
      float flood = step(0.35, fract(code + 0.01));
      vec2 uv = vLUv;
      vec3 c = lAlbedo;
      float n1 = lfbm(vLWPos.xz * 0.08 + vLWPos.y * 0.05);
      if (mt == 0) { // white architectural concrete: board marks, faint staining
        c *= 0.93 + 0.07 * n1;
        c *= 1.0 - 0.06 * lgrid(uv.y, 1.2, 0.012) - 0.04 * lgrid(uv.x, 2.4, 0.01);
        lRough = 0.75;
      } else if (mt == 1 || mt == 2) { // ashlar
        float h = mt == 1 ? 0.42 : 0.38;
        float row = floor(uv.y / h);
        float jx = lgrid(uv.x + row * 0.37, 0.95, 0.008);
        float jy = lgrid(uv.y, h, 0.008);
        float id = lh21(vec2(floor((uv.x + row * 0.37) / 0.95), row));
        c *= (0.9 + 0.12 * id) * (0.88 + 0.16 * n1);
        c *= 1.0 - 0.22 * max(jx, jy);
        // dark weathering streaks below ledges
        c *= 1.0 - 0.12 * smoothstep(0.55, 0.9, lnoise(vec2(uv.x * 1.3, uv.y * 0.15)));
        lRough = mt == 1 ? 0.82 : 0.7;
      } else if (mt == 3) { // polished granite / marble
        c *= 0.85 + 0.25 * lnoise(uv * vec2(3.0, 0.6)) ;
        lRough = 0.3;
      } else if (mt == 4) { // slate
        float row = floor(uv.y / 0.19);
        float id = lh21(vec2(floor(uv.x / 0.3 + row * 0.5), row));
        c *= (0.8 + 0.35 * id) * (1.0 - 0.3 * lgrid(uv.y, 0.19, 0.01));
        lRough = 0.55;
      } else if (mt == 5) { // bronze-brown metal mesh (Opéra extension)
        // irregular horizontal slats with open gaps showing the dark wall behind
        float row = floor(uv.y / 0.55);
        float slat = 1.0 - smoothstep(0.32, 0.4, abs(fract(uv.y / 0.55) - 0.5)) ;
        float gap = step(0.62, lnoise(vec2(uv.x * 0.35 + row * 3.1, row)));
        c *= mix(0.25, 1.05 + 0.25 * lh21(vec2(floor(uv.x / 1.7), row)), slat * (1.0 - gap * 0.8));
        lRough = 0.6; lMetal = 0.2;
      } else if (mt == 6) { // brick
        float row = floor(uv.y / 0.075);
        float id = lh21(vec2(floor(uv.x / 0.23 + row * 0.5), row));
        c *= (0.8 + 0.35 * id) * (1.0 - 0.35 * max(lgrid(uv.y, 0.075, 0.006), lgrid(uv.x + row * 0.115, 0.23, 0.006)));
        lRough = 0.9;
      } else if (mt == 7) { // painted render
        c *= 0.95 + 0.06 * n1;
        lRough = 0.8;
      } else if (mt == 8) { // rail bed seen through the roof: ballast with two rails per track (uv.y = metres across)
        float bal = 0.7 + 0.5 * lnoise(vLWPos.xz * 3.0);
        c *= bal;
        float r = max(lgrid(uv.y - 0.72, 4.5, 0.04), lgrid(uv.y + 0.72, 4.5, 0.04));
        c = mix(c, vec3(0.32, 0.3, 0.28), r);
        lRough = mix(0.95, 0.3, r); lMetal = r * 0.8;
      } else if (mt == 9) { // platform paving with the white safety line
        c *= 0.92 + 0.1 * lnoise(vLWPos.xz * 0.6);
        c *= 1.0 - 0.08 * max(lgrid(uv.x, 0.6, 0.01), lgrid(uv.y, 0.6, 0.01));
        lRough = 0.7;
      }
      lAlbedo = c;
      // façade lighting at night (opera, palace, station undercroft): warm wash from below
      float up = 1.0 - smoothstep(0.0, 22.0, vLUv.y);
      lEmit = c * vec3(1.0, 0.86, 0.68) * uLStreet * flood * (0.22 + 0.25 * up) * (1.0 - abs(vLWNrm.y));
    `,
  });
  sky.applyWetness(masonry, { porosity: 0.5, puddles: false, snow: true });

  // ───────────── bronze with patina ─────────────
  const bronze = new MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.55, side: DoubleSide });
  patch(bronze, sky, `bronze${cheap}`, {
    defines: cheapDef,
    surface: /* glsl */ `
      vec3 base = lAlbedo;
      float st = lnoise(vec2(vLWPos.x * 7.0 + vLWPos.z * 5.0, vLWPos.y * 0.8));
      float pat = smoothstep(0.35, 0.8, lfbm(vLWPos.xz * 3.0 + vLWPos.y * 2.0) + 0.35 * vLWNrm.y);
      vec3 green = vec3(0.16, 0.30, 0.24);
      vec3 dark = vec3(0.07, 0.06, 0.045);
      lAlbedo = mix(base, green, pat * vColor.a) * (0.8 + 0.3 * st);
      lAlbedo = mix(lAlbedo, dark, (1.0 - vColor.a) * 0.3 * (1.0 - pat));
      lMetal = mix(0.65, 0.15, pat * vColor.a);
      lRough = mix(0.42, 0.75, pat);
      lEmit = lAlbedo * uLStreet * 0.35 * smoothstep(-0.2, 0.6, -vLWNrm.y + 0.4);
    `,
  });
  sky.applyWetness(bronze, { porosity: 0.15, puddles: false, snow: true });

  // ───────────── window glazing of classical façades / station hall ─────────────
  const windows = new MeshStandardMaterial({ vertexColors: true, roughness: 0.08, metalness: 0.0, side: DoubleSide });
  patch(windows, sky, `windows${cheap}`, {
    defines: cheapDef,
    surface: /* glsl */ `
      // uv in metres on the pane; per-pane id from its position
      float id = lh21(floor(vLWPos.xz * 0.37) + floor(vLWPos.y / 3.5) * 7.1);
      float hall = vColor.a;
      vec3 room = mix(vec3(0.5, 0.45, 0.38), vec3(0.75, 0.72, 0.66), lh11(id * 3.1));
      float lit = hall > 0.5 ? step(0.02, uLStreet) : step(id, uLWin * 0.9);
      vec3 lc = hall > 0.5 ? vec3(1.0, 0.9, 0.72) * 0.9 : mix(vec3(1.0, 0.76, 0.5), vec3(1.0, 0.9, 0.78), lh11(id * 5.0)) * 1.2;
      float day = 1.0 - uLNight;
      // parallax-free room: darker towards the top of the pane, glazing bars
      float bars = hall > 0.5 ? max(lgrid(vLUv.x, 1.5, 0.03), lgrid(vLUv.y, 2.2, 0.04)) : max(lgrid(vLUv.x, 0.6, 0.025), lgrid(vLUv.y, 0.75, 0.02));
      lAlbedo = mix(vec3(0.015, 0.017, 0.02), lAlbedo * 0.6, bars);
      lRough = mix(0.05, 0.5, bars);
      vec3 inner = room * (uLAmb * (0.08 + 0.12 * day) + lc * lit * (0.6 + 0.4 * lh11(id * 9.0)));
      lEmit = inner * (1.0 - bars);
    `,
  });

  // ───────────── Tour Paradis curtain wall ─────────────
  const tower = new MeshStandardMaterial({ vertexColors: true, roughness: 0.06, metalness: 0.85 });
  patch(tower, sky, `tower${cheap}`, {
    defines: cheapDef,
    surface: /* glsl */ `
      // uv.x: metres along the ring perimeter, uv.y: metres above the base
      float storey = 3.9;
      float fl = floor((vLUv.y - 6.0) / storey);
      float ly = vLUv.y - 6.0 - fl * storey;
      float col = floor(vLUv.x / 1.35);
      float id = lh21(vec2(col, fl));
      float mull = lgrid(vLUv.x, 1.35, 0.03);
      float slab = lgrid(ly, storey, 0.06); // thin transom at the floor line
      // staggered light fins on a subset of mullions, shifted every floor (the facade's irregular vertical rhythm)
      float fin = step(0.74, lh21(vec2(col + mod(fl, 3.0) * 0.5, floor(fl / 2.0)))) * lgrid(vLUv.x, 1.35, 0.09);
      vec3 glass = vec3(0.05, 0.1, 0.22) * (0.85 + 0.3 * id);
      vec3 silver = vec3(0.72, 0.75, 0.8);
      lAlbedo = glass;
      lRough = 0.03 + 0.04 * id;
      lMetal = 0.92;
      float frame = max(mull * 0.8, slab * 0.6);
      lAlbedo = mix(lAlbedo, silver * 0.8, frame);
      lAlbedo = mix(lAlbedo, vec3(0.8, 0.83, 0.86), fin * 0.8);
      lRough = mix(lRough, 0.35, max(frame, fin));
      lMetal = mix(lMetal, 0.5, max(frame, fin));
      // offices at night: whole bays of a floor lit, some floors dark late
      float floorLit = step(lh21(vec2(fl, 3.0)), 0.25 + 0.75 * uLWin);
      float bayLit = step(lh21(vec2(floor(vLUv.x / 8.1), fl)), 0.35 + 0.65 * uLWin);
      float lit = floorLit * bayLit * step(0.0, fl) * (1.0 - frame) * (1.0 - fin);
      float ceil = smoothstep(2.6, 3.4, ly);
      lEmit = vec3(0.86, 0.93, 1.0) * 1.2 * lit * (0.55 + 0.45 * ceil) * uLNight;
      // ground-floor lobby always lit after dusk
      lEmit += vec3(1.0, 0.9, 0.75) * 1.0 * uLStreet * (1.0 - step(6.0, vLUv.y)) * (1.0 - mull);
      // daytime: a hint of the interior behind the reflection
      lEmit += vec3(0.04, 0.05, 0.06) * uLAmb * (1.0 - frame) * (1.0 - uLNight) * (0.5 + id);
    `,
  });

  return {
    steel, glass, glassFar, masonry, bronze, windows, tower,
    dispose() {
      for (const m of [steel, glass, glassFar, masonry, bronze, windows, tower]) m.dispose();
    },
  };
}

/** Colour-alpha code for the masonry material. */
export const MAS = { concrete: 0, limestone: 1, bluestone: 2, granite: 3, slate: 4, mesh: 5, brick: 6, render: 7, railbed: 8, platform: 9 } as const;
export function masKind(type: number, floodlit = false): number {
  return (type + (floodlit ? 0.5 : 0)) / 10;
}

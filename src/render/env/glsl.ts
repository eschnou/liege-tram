/**
 * GLSL shared by the atmosphere LUT passes, the sky dome, the environment-map capture and the probe.
 * Atmosphere after Hillaire, "A Scalable and Production Ready Sky and Atmosphere Rendering Technique"
 * (EGSR 2020): transmittance LUT + multiple-scattering LUT + per-frame sky-view LUT, with ozone, so that
 * sunset, the Earth's shadow / Belt of Venus and the blue hour come out of the physics.
 * Distances in km inside the atmosphere code; radiance in scene units (relative irradiance × uGain).
 */

export const ATMO_COMMON = /* glsl */ `
#define PI 3.14159265359
const float R_GROUND = 6360.0;
const float R_TOP = 6460.0;
const vec3 RAYLEIGH_SCAT = vec3(5.802, 13.558, 33.1) * 1e-3;
const float MIE_SCAT = 3.996e-3;
const float MIE_ABS = 0.50e-3; // urban aerosol single-scattering albedo ≈ 0.89
// Ozone (Chappuis band, peak ≈ 600 nm) sampled at display-primary wavelengths (≈610/550/465 nm),
// 300 DU: this is what keeps the twilight zenith blue instead of mauve (Hulburt 1953).
const vec3 OZONE_ABS = vec3(2.4, 2.1, 0.12) * 1e-3;
const vec3 GROUND_ALBEDO = vec3(0.12);

uniform float uMieScale;

float raySphere(vec3 ro, vec3 rd, float rad) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - rad * rad;
  if (c > 0.0 && b > 0.0) return -1.0;
  float disc = b * b - c;
  if (disc < 0.0) return -1.0;
  float s = sqrt(disc);
  if (-b - s > 0.0) return -b - s;
  return -b + s;
}

void scattering(vec3 pos, out vec3 rayleigh, out float mie, out vec3 ext) {
  float h = max(0.0, length(pos) - R_GROUND);
  float rd = exp(-h / 8.0);
  // Boundary-layer aerosol (1.2 km) + free-tropospheric background (4 km) that keeps the after-glow.
  float md = exp(-h / 1.2) + 0.12 * exp(-h / 4.0);
  rayleigh = RAYLEIGH_SCAT * rd;
  mie = MIE_SCAT * uMieScale * md;
  float mieA = MIE_ABS * uMieScale * md;
  vec3 oz = OZONE_ABS * max(0.0, 1.0 - abs(h - 25.0) / 15.0);
  ext = rayleigh + vec3(mie + mieA) + oz;
}

float rayleighPhase(float c) { return 3.0 * (1.0 + c * c) / (16.0 * PI); }
float hgPhase(float c, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * PI * pow(max(1e-4, 1.0 + g2 - 2.0 * g * c), 1.5));
}
float miePhase(float c) { return mix(hgPhase(c, 0.8), hgPhase(c, -0.1), 0.15); }

// Transmittance LUT mapping: sqrt concentrates texels near the horizon and near the ground.
vec2 tlutUv(float r, float cosZ) {
  float u = 0.5 + 0.5 * sign(cosZ) * sqrt(abs(cosZ));
  float v = sqrt(clamp((r - R_GROUND) / (R_TOP - R_GROUND), 0.0, 1.0));
  return vec2(u, v);
}
vec2 mslutUv(float r, float cosZ) {
  return vec2(0.5 + 0.5 * cosZ, clamp((r - R_GROUND) / (R_TOP - R_GROUND), 0.0, 1.0));
}
`;

export const ATMO_LOOKUPS = /* glsl */ `
uniform sampler2D uTransLUT;
uniform sampler2D uMultiLUT;
vec3 transmittanceTo(vec3 pos, vec3 dir) {
  float r = length(pos);
  return texture2D(uTransLUT, tlutUv(r, dot(pos / r, dir))).rgb;
}
vec3 multiScatter(vec3 pos, vec3 dir) {
  float r = length(pos);
  return texture2D(uMultiLUT, mslutUv(r, dot(pos / r, dir))).rgb;
}
`;

/** Fullscreen-triangle vertex shader for LUT passes. */
export const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const TRANSMITTANCE_FRAG = /* glsl */ `
${ATMO_COMMON}
varying vec2 vUv;
void main() {
  float x = vUv.x * 2.0 - 1.0;
  float cosZ = sign(x) * x * x;
  float r = R_GROUND + vUv.y * vUv.y * (R_TOP - R_GROUND);
  vec3 ro = vec3(0.0, r, 0.0);
  vec3 rd = vec3(sqrt(max(0.0, 1.0 - cosZ * cosZ)), cosZ, 0.0);
  if (raySphere(ro, rd, R_GROUND) > 0.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  float tMax = raySphere(ro, rd, R_TOP);
  vec3 od = vec3(0.0);
  const int N = 48;
  float t = 0.0;
  for (int i = 0; i < N; i++) {
    float nt = tMax * pow((float(i) + 0.5) / float(N), 1.6);
    float dt = nt - t;
    t = nt;
    vec3 ray; float mie; vec3 ext;
    scattering(ro + rd * t, ray, mie, ext);
    od += ext * dt;
  }
  gl_FragColor = vec4(exp(-od), 1.0);
}
`;

export const MULTISCATTER_FRAG = /* glsl */ `
${ATMO_COMMON}
${ATMO_LOOKUPS}
varying vec2 vUv;
void main() {
  float cosS = vUv.x * 2.0 - 1.0;
  float r = R_GROUND + vUv.y * (R_TOP - R_GROUND) + 0.01;
  vec3 pos = vec3(0.0, r, 0.0);
  vec3 sunDir = normalize(vec3(0.0, cosS, -sqrt(max(0.0, 1.0 - cosS * cosS))));
  vec3 lumTotal = vec3(0.0);
  vec3 fms = vec3(0.0);
  const int SQ = 8;
  const int STEPS = 20;
  for (int i = 0; i < SQ; i++) {
    for (int j = 0; j < SQ; j++) {
      float theta = 2.0 * PI * (float(i) + 0.5) / float(SQ);
      float phi = acos(1.0 - 2.0 * (float(j) + 0.5) / float(SQ));
      vec3 rd = vec3(cos(theta) * sin(phi), cos(phi), sin(theta) * sin(phi));
      float tG = raySphere(pos, rd, R_GROUND);
      float tT = raySphere(pos, rd, R_TOP);
      float tMax = tG > 0.0 ? tG : tT;
      float c = dot(rd, sunDir);
      float pr = rayleighPhase(c);
      float pm = miePhase(c);
      vec3 lum = vec3(0.0);
      vec3 lumF = vec3(0.0);
      vec3 trans = vec3(1.0);
      float t = 0.0;
      for (int s = 0; s < STEPS; s++) {
        float nt = (float(s) + 0.3) / float(STEPS) * tMax;
        float dt = nt - t;
        t = nt;
        vec3 p = pos + t * rd;
        vec3 ray; float mie; vec3 ext;
        scattering(p, ray, mie, ext);
        vec3 st = exp(-dt * ext);
        vec3 scatNoPhase = ray + vec3(mie);
        vec3 scatF = (scatNoPhase - scatNoPhase * st) / ext;
        lumF += trans * scatF;
        vec3 sunT = transmittanceTo(p, sunDir);
        vec3 inS = (ray * pr + mie * pm) * sunT;
        lum += trans * (inS - inS * st) / ext;
        trans *= st;
      }
      if (tG > 0.0) {
        vec3 hp = pos + tG * rd;
        if (dot(pos, sunDir) > 0.0) {
          hp = normalize(hp) * R_GROUND;
          lum += trans * GROUND_ALBEDO * transmittanceTo(hp, sunDir) * max(0.0, dot(normalize(hp), sunDir)) / PI;
        }
      }
      fms += lumF;
      lumTotal += lum;
    }
  }
  fms /= float(SQ * SQ);
  lumTotal /= float(SQ * SQ);
  gl_FragColor = vec4(lumTotal / (1.0 - fms), 1.0);
}
`;

/** Sky-view LUT: clear-atmosphere radiance around the viewer, sun + moon, in scene units. */
export const SKYVIEW_FRAG = /* glsl */ `
${ATMO_COMMON}
${ATMO_LOOKUPS}
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform float uSunE;
uniform float uMoonE;
uniform float uCamH;
const float SKY_CAL = 1.0;
varying vec2 vUv;
void main() {
  float az = vUv.x * 2.0 * PI;
  float x = vUv.y * 2.0 - 1.0;
  float el = sign(x) * x * x * 0.5 * PI;
  vec3 rd = vec3(sin(az) * cos(el), sin(el), -cos(az) * cos(el));
  vec3 ro = vec3(0.0, R_GROUND + uCamH, 0.0);
  float tG = raySphere(ro, rd, R_GROUND);
  float tT = raySphere(ro, rd, R_TOP);
  float tMax = tG > 0.0 ? tG : tT;
  float cs = dot(rd, uSunDir);
  float cm = dot(rd, uMoonDir);
  float prS = rayleighPhase(cs), pmS = miePhase(cs);
  float prM = rayleighPhase(cm), pmM = miePhase(cm);
  vec3 lum = vec3(0.0);
  vec3 trans = vec3(1.0);
  const int N = 36;
  float t = 0.0;
  for (int i = 0; i < N; i++) {
    float nt = tMax * pow((float(i) + 0.3) / float(N), 2.0);
    float dt = nt - t;
    t = nt;
    vec3 p = ro + rd * t;
    vec3 ray; float mie; vec3 ext;
    scattering(p, ray, mie, ext);
    vec3 st = exp(-dt * ext);
    vec3 scatNoPhase = ray + vec3(mie);
    vec3 inS = uSunE * ((ray * prS + mie * pmS) * transmittanceTo(p, uSunDir) + scatNoPhase * multiScatter(p, uSunDir));
    if (uMoonE > 0.0)
      inS += uMoonE * ((ray * prM + mie * pmM) * transmittanceTo(p, uMoonDir) + scatNoPhase * multiScatter(p, uMoonDir));
    lum += trans * (inS - inS * st) / ext;
    trans *= st;
  }
  // Calibration: single+multiple scattering alone gives a diffuse/direct ratio ~2× below measured
  // clear-sky values (aerosol forward scattering, ground bounce from a city); match the measurements.
  gl_FragColor = vec4(lum * SKY_CAL, 1.0);
}
`;

/**
 * Composite sky: atmosphere LUT + cloud deck (2.5D, light-marched toward the sun) + cirrus + fog +
 * city glow + lightning. Used by the dome (with sun/moon/stars), the env capture and the probe.
 */
export const SKY_COMMON = /* glsl */ `
${ATMO_COMMON}
${ATMO_LOOKUPS}
uniform sampler2D uSkyLUT;
uniform sampler2D uNoise;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform float uSunE;        // scene units (TOA sun irradiance × gain)
uniform float uMoonE;
uniform float uCamH;        // km above sea level
uniform vec3 uCamPos;       // metres, world
uniform float uCloudCover;
uniform float uCloudBase;   // km above camera
uniform float uCloudThick;  // km
uniform float uCloudTau;    // optical depth of a full-density column
uniform float uCirrus;
uniform vec4 uCloudOffset;  // xy: base layer offset (km), zw: detail offset
uniform vec2 uCirrusOffset;
uniform vec3 uAmbient;      // average sky radiance seen from the ground (scene units)
uniform vec3 uCityGlow;     // light-pollution radiance at the horizon (scene units)
uniform vec3 uFogMedium;    // in-scattered radiance of fog / rain haze
uniform float uFogExcess;   // extinction beyond clear-air haze, 1/m
uniform float uFogHeight;   // m
uniform float uLightning;
uniform vec3 uFlashDir;
uniform float uTime;
uniform float uStorm;
uniform float uSunVis;     // 0..1 direct sun reaching the ground (clouds), smoothed on the CPU

vec3 skyLut(vec3 d) {
  float el = asin(clamp(d.y, -1.0, 1.0));
  float az = atan(d.x, -d.z);
  float u = az / (2.0 * PI);
  float v = 0.5 + 0.5 * sign(el) * sqrt(abs(el) / (0.5 * PI));
  return texture2D(uSkyLUT, vec2(u, v)).rgb;
}

// Base-layer cloud density 0..1 at a point of the layer (km, world xz). Noise channels are
// histogram-equalised, so threshold (1 - cover) covers a fraction "cover" of the sky.
float cloudShape(vec2 p, float lod) {
  vec2 uv = (p + uCloudOffset.xy) / 10.0;
  float cells = texture2D(uNoise, uv).g;                       // billowy cells ≈ 1.7 km
  float large = texture2D(uNoise, uv * 0.21 + 0.37).r;         // regional variation ≈ 50 km
  float cov = clamp(uCloudCover + (large - 0.5) * 0.6 * uCloudCover * (1.0 - uCloudCover), 0.0, 1.0);
  float n = cells * 0.85 + texture2D(uNoise, uv * 0.5 + 0.11).g * 0.15;
#ifndef CHEAP_CLOUDS
  if (lod < 1.0) {
    float det = texture2D(uNoise, (p + uCloudOffset.zw) / 1.9).b;   // turrets / ragged edges
    n += (det - 0.5) * 0.1 * (1.0 - lod) * smoothstep(0.04, 0.3, uCloudCover);
  }
#endif
  float th = 1.0 - min(1.08, cov * (1.0 + 0.25 * smoothstep(0.6, 0.9, cov)));
  float soft = mix(0.3, 0.5, smoothstep(0.7, 1.0, uCloudCover));
  return smoothstep(th - 0.02, th + soft, n);
}

// Returns premultiplied cloud radiance (rgb) and alpha; dist = km to the layer.
vec4 cloudLayer(vec3 d, out float dist) {
  dist = 1e4;
  if (uCloudCover < 0.01 || d.y < -0.02) return vec4(0.0);
  vec3 ro = vec3(0.0, R_GROUND + uCamH, 0.0);
  float t = raySphere(ro, d, R_GROUND + uCamH + uCloudBase);
  if (t < 0.0) return vec4(0.0);
  dist = t;
  vec2 p = uCamPos.xz * 0.001 + d.xz * t;
  float lod = smoothstep(25.0, 60.0, t);
  float den = cloudShape(p, lod);
  if (den < 0.003) return vec4(0.0);
  // Soft, wispy edges; dense cores; slow thickness undulation (visible as darker patches in a deck).
  float undul = texture2D(uNoise, (p + uCloudOffset.xy) / 6.0 + 0.53).r;
  float tau = pow(den, 1.5) * uCloudTau * (0.55 + 0.9 * undul);
  float alpha = 1.0 - exp(-tau);

  // Light march toward the sun (or moon) across the layer.
  vec3 L = uSunDir.y > -0.05 || uMoonE <= 0.0 ? uSunDir : uMoonDir;
  vec2 lh = L.xz / max(1e-3, length(L.xz));
  float run = min(uCloudThick / max(abs(L.y), 0.08), 6.0);
  float tl = 0.0;
#ifdef CHEAP_CLOUDS
  tl = cloudShape(p + lh * run * 0.35, 1.0) * 1.6;
#else
  tl += cloudShape(p + lh * run * 0.12, 1.0) * 0.5;
  tl += cloudShape(p + lh * run * 0.35, 1.0) * 0.8;
  tl += cloudShape(p + lh * run * 0.8, 1.0) * 0.9;
#endif
  float tauL = tl * uCloudTau * 0.5 + tau * 0.3;
  float lightT = max(exp(-tauL), 0.25 * exp(-0.12 * tauL));   // Beer + multiple-scattering octave
  // Diffuse (multiply scattered) transmission to the cloud base: 1 / (1 + 0.75 τ (1 - g)), g ≈ 0.85.
  float diffT = 1.0 / (1.0 + 0.11 * (tau + tl * uCloudTau * 0.35));

  vec3 cp = ro + d * t;
  vec3 sunC = uSunE * transmittanceTo(cp, uSunDir);
  vec3 moonC = uMoonE * transmittanceTo(cp, uMoonDir);
  float cS = dot(d, uSunDir);
  float cM = dot(d, uMoonDir);
  float phS = mix(hgPhase(cS, 0.8), hgPhase(cS, -0.2), 0.35) * 4.0 * PI;
  float phM = mix(hgPhase(cM, 0.8), hgPhase(cM, -0.2), 0.35) * 4.0 * PI;
  float thin = exp(-tau * 0.5);                         // thin parts: single scattering (silver lining)
  float muS = clamp(uSunDir.y, 0.0, 1.0);
  // Sun-facing sides and thin edges.
  vec3 side = sunC * lightT * (0.22 + phS * thin * 0.08) * (0.35 + 0.65 * smoothstep(-0.02, 0.15, uSunDir.y))
            + moonC * lightT * (0.22 + phM * thin * 0.08);
  // Base lit by light diffusing through the cloud.
  vec3 base = (sunC * (0.3 + 0.7 * muS) + moonC * (0.3 + 0.7 * max(uMoonDir.y, 0.0))) * diffT * (0.9 / PI);
  vec3 amb = uAmbient * (0.6 + 0.4 * (1.0 - den)) + uCityGlow * (0.6 + 1.6 * uCloudCover);
  vec3 col = side * (1.0 - 0.6 * smoothstep(0.7, 1.0, uCloudCover)) + base + amb;
  col *= mix(1.0, 0.45, uStorm * den);
  // Lightning lights the cloud deck from inside around the strike.
  float fl = pow(max(0.0, dot(normalize(vec3(d.x, 0.0, d.z) + 1e-4), normalize(vec3(uFlashDir.x, 0.0, uFlashDir.z) + 1e-4)) * 0.5 + 0.5), 6.0);
  col += vec3(0.85, 0.88, 1.0) * uLightning * (0.4 + 4.0 * fl) * (0.3 + 0.7 * den) * 3.0;
  return vec4(col * alpha, alpha);
}

vec4 cirrusLayer(vec3 d) {
  if (uCirrus < 0.01 || d.y < 0.0) return vec4(0.0);
  vec3 ro = vec3(0.0, R_GROUND + uCamH, 0.0);
  float t = raySphere(ro, d, R_GROUND + uCamH + 8.5);
  vec2 p = uCamPos.xz * 0.001 + d.xz * t;
  vec2 uv = (p + uCirrusOffset) / 40.0;
  float n = texture2D(uNoise, uv).a * 0.7 + texture2D(uNoise, uv * 2.7 + 0.31).a * 0.3;
  float den = smoothstep(0.6 - 0.2 * uCirrus, 0.98, n) * uCirrus;
  float a = (1.0 - exp(-den * 0.45)) * (1.0 - smoothstep(60.0, 300.0, t) * 0.7);
  vec3 cp = ro + d * t;
  vec3 sunC = uSunE * transmittanceTo(cp, uSunDir);
  float ph = mix(hgPhase(dot(d, uSunDir), 0.7), hgPhase(dot(d, uSunDir), -0.2), 0.3) * 4.0 * PI;
  vec3 col = sunC * (0.06 + ph * 0.025) + uAmbient * 0.6 + uMoonE * transmittanceTo(cp, uMoonDir) * 0.2;
  return vec4(col * a, a);
}

// Full sky radiance for a direction (no sun disc / moon disc / stars).
vec3 skyComposite(vec3 d, out float cloudAlpha) {
  vec3 dd = d;
  if (dd.y < 0.0) dd.y *= 0.25;                      // keep below-horizon close to the horizon colour
  vec3 sky = skyLut(normalize(dd));
  // City light pollution: strongest at the horizon, scattered by haze and fog.
  float el = max(d.y, 0.0);
  sky += uCityGlow * (exp(-el * 5.0) * 0.7 + 0.3);
  // Ground below the horizon (beyond the modelled world).
  if (d.y < 0.0) {
    vec3 g = GROUND_ALBEDO * uAmbient * 1.2;
    sky = mix(sky, g, smoothstep(0.0, -0.08, d.y));
  }
  vec4 ci = cirrusLayer(d);
  sky = sky * (1.0 - ci.a) + ci.rgb;
  float dist;
  vec4 cl = cloudLayer(d, dist);
  // Aerial perspective over the distance to the cloud.
  float air = exp(-dist / mix(55.0, 12.0, uCloudCover));
  sky = sky * (1.0 - cl.a * air) + cl.rgb * air;
  cloudAlpha = cl.a * air;
  // Excess fog / rain haze: a layer of height uFogHeight in front of everything.
  float path = d.y > 0.002 ? min(uFogHeight / d.y, 2.0e5) : 2.0e5;
  float fogA = 1.0 - exp(-uFogExcess * path);
  float cs = dot(d, uSunDir);
  vec3 fogC = uFogMedium + uSunE * transmittanceTo(vec3(0.0, R_GROUND + uCamH, 0.0), uSunDir) * hgPhase(cs, 0.7) * 0.25 * uSunVis;
  sky = mix(sky, fogC, fogA);
  return sky;
}
`;

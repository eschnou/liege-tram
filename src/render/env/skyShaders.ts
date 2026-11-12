import { FULLSCREEN_VERT, SKY_COMMON } from './glsl.ts';

export { FULLSCREEN_VERT };

export const DOME_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}
`;

const STARS = /* glsl */ `
uniform mat3 uStarRot;
uniform float uStarVis;
uniform float uMoonRad;   // radiance of the full-moon disc, scene units
uniform float uMoonSize;  // angular radius, rad
vec3 hash33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}
vec3 stars(vec3 d, float px) {
  vec3 s = uStarRot * d;
  const float SCALE = 110.0;
  vec3 cell = floor(s * SCALE);
  vec3 h = hash33(cell);
  if (h.x > 0.075) return vec3(0.0);
  vec3 sp = cell + 0.3 + 0.4 * hash33(cell + 17.31);
  vec3 sd = normalize(sp);
  if (any(notEqual(floor(sd * SCALE), cell))) return vec3(0.0);
  float a = length(s - sd);
  float w = max(px, 1.5e-4);
  float blob = exp(-a * a / (w * w * 0.55));
  float mag = 6.6 + log(max(h.y, 1e-4)) / (0.46 * 2.302585);
  mag = max(mag, -1.4);
  float flux = pow(10.0, -0.4 * mag) * 1.7e-11 * uSunE;
  float rad = flux / (PI * w * w * 0.55);
  float tw = 1.0 + 0.35 * sin(uTime * (7.0 + 9.0 * h.z) + h.y * 40.0) * smoothstep(0.6, 0.0, d.y);
  vec3 tint = mix(vec3(0.75, 0.85, 1.0), vec3(1.0, 0.82, 0.62), h.z);
  return tint * rad * blob * tw;
}
vec3 moonDisc(vec3 d, float px, out float cover) {
  cover = 0.0;
  vec3 m = uMoonDir;
  float r = uMoonSize;
  float c = dot(d, m);
  if (c < cos(r * 1.6)) return vec3(0.0);
  vec3 mu = normalize(cross(m, vec3(0.0, 1.0, 0.0)));
  vec3 mv = cross(mu, m);
  vec2 q = vec2(dot(d, mu), dot(d, mv)) / r;
  float rr = dot(q, q);
  float edge = 1.0 - smoothstep(1.0 - px / r, 1.0 + px / r, sqrt(rr));
  cover = edge;
  if (edge <= 0.0) return vec3(0.0);
  float z = sqrt(max(0.0, 1.0 - rr));
  vec3 n = q.x * mu + q.y * mv - z * m;
  float mu0 = dot(n, uSunDir);
  // Maria: large dark patches.
  float mar = texture2D(uNoise, q * 0.22 + vec2(0.31, 0.57)).r;
  float alb = mix(1.15, 0.62, smoothstep(0.48, 0.62, mar)) * (0.9 + 0.2 * texture2D(uNoise, q * 0.9).b);
  float ls = mu0 > 0.0 ? 2.0 * mu0 / (mu0 + z + 1e-3) : 0.0;  // Lommel–Seeliger
  float earthshine = 0.0025;
  return vec3(1.0, 0.96, 0.9) * uMoonRad * alb * (ls * 0.5 + earthshine) * edge;
}
`;

export const DOME_FRAG = /* glsl */ `
${SKY_COMMON}
${STARS}
uniform float uSunRad;    // disc radiance cap, scene units
#ifdef SKY_FROM_CUBE
uniform samplerCube uSkyCube;
uniform float uCloudVis;  // global cloud transmittance toward sun / sky (cheap path)
#endif
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float ca;
#ifdef SKY_FROM_CUBE
  // Cheap path (Quest): the sky is pre-rendered into a cube map, one face per frame.
  vec3 col = textureCube(uSkyCube, d).rgb;
  ca = 1.0 - uCloudVis;
#else
  vec3 col = skyComposite(d, ca);
#endif
  float px = length(fwidth(d));
  vec3 cam = vec3(0.0, R_GROUND + uCamH, 0.0);
  float path = d.y > 0.002 ? min(uFogHeight / d.y, 2.0e5) : 2.0e5;
  float clearT = exp(-uFogExcess * path) * (1.0 - ca);
  if (d.y > -0.01) {
    vec3 airT = transmittanceTo(cam, d);
    // Sun disc with limb darkening.
    float sr = 0.00465;
    float a = sqrt(max(0.0, 2.0 - 2.0 * dot(d, uSunDir)));
    if (a < sr * 2.0) {
      float rr = clamp(a / sr, 0.0, 1.0);
      float limb = 1.0 - 0.6 * (1.0 - sqrt(1.0 - rr * rr));
      float e = 1.0 - smoothstep(sr - px, sr + px, a);
      vec3 sun = uSunE * airT / (PI * sr * sr) * limb;
      sun *= min(1.0, uSunRad / max(1e-6, max(sun.r, max(sun.g, sun.b))));
      col += sun * e * clearT;
    }
    float mc;
    vec3 moon = moonDisc(d, px, mc);
    col += moon * airT * clearT * step(0.0, uMoonDir.y + 0.01);
    if (uStarVis > 0.0) col += stars(d, px) * airT * clearT * uStarVis * (1.0 - mc);
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export const ENV_FRAG = /* glsl */ `
${SKY_COMMON}
uniform vec3 uGroundRad;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float ca;
  vec3 col = skyComposite(d, ca);
  if (d.y < 0.0) col = mix(col, uGroundRad, smoothstep(0.0, -0.06, d.y) * (1.0 - min(1.0, uFogExcess * 300.0)));
  gl_FragColor = vec4(col, 1.0);
}
`;

/** 64×2 probe: row 0 = horizon colour at 64 azimuths; row 1 = [ambient, cloud transmittance sun/moon, zenith]. */
export const PROBE_FRAG = /* glsl */ `
${SKY_COMMON}
varying vec2 vUv;
void main() {
  vec2 px = floor(gl_FragCoord.xy);
  float ca;
  if (px.y < 0.5) {
    float az = (px.x + 0.5) / 64.0 * 2.0 * PI;
    float el = 0.012;
    vec3 d = vec3(sin(az) * cos(el), sin(el), -cos(az) * cos(el));
    gl_FragColor = vec4(skyComposite(d, ca), 1.0);
    return;
  }
  if (px.x < 0.5) {
    vec3 acc = vec3(0.0);
    const int N = 48;
    for (int i = 0; i < N; i++) {
      float u = (float(i) + 0.5) / float(N);
      float ct = sqrt(1.0 - u);           // cosine-weighted hemisphere
      float st = sqrt(u);
      float ph = float(i) * 2.39996323;
      vec3 d = vec3(cos(ph) * st, ct, sin(ph) * st);
      acc += skyComposite(d, ca);
    }
    gl_FragColor = vec4(acc / float(N), 1.0);
  } else if (px.x < 1.5) {
    float cs, cm, dist;
    vec4 a = cloudLayer(normalize(vec3(uSunDir.x, max(uSunDir.y, 0.02), uSunDir.z)), dist);
    vec4 b = cloudLayer(normalize(vec3(uMoonDir.x, max(uMoonDir.y, 0.02), uMoonDir.z)), dist);
    vec4 c = cirrusLayer(normalize(vec3(uSunDir.x, max(uSunDir.y, 0.02), uSunDir.z)));
    gl_FragColor = vec4((1.0 - a.a) * (1.0 - c.a * 0.5), 1.0 - b.a, 0.0, 1.0);
  } else {
    gl_FragColor = vec4(skyComposite(vec3(0.0, 1.0, 0.0), ca), 1.0);
  }
}
`;

/**
 * Cheap light pools on the road under vehicle lamps (no real lights): one instanced additive quad pair per vehicle,
 * a long warm pool ahead of the headlights and a short red glow behind the tail lamps, visible in the dark and
 * stretched on wet roads. Per instance: iPool = (head, tail, halfLength, halfWidth).
 */
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, InstancedBufferAttribute, InstancedMesh, ShaderMaterial, type IUniform,
} from 'three';
import type { EnvUniforms } from '../../env/index.ts';

const VS = /* glsl */ `
attribute vec3 aQ; // x: across (-1..1), y: along (0..1), z: 1 = front pool, -1 = rear pool
attribute vec4 iPool;
uniform float uWetness;
varying vec3 vQ;
varying float vI;
varying float vFog;
uniform float uFogDensity;
void main() {
  float front = aQ.z;
  float hl = iPool.x, tail = iPool.y, hL = iPool.z, hW = iPool.w;
  float len = front > 0.0 ? mix(11.0, 17.0, uWetness) : mix(2.4, 4.5, uWetness);
  float w = front > 0.0 ? mix(hW * 0.9, hW * 3.2, aQ.y) : hW * 1.1;
  vec3 p = vec3(aQ.x * w, 0.0, front > 0.0 ? -hL - 0.3 - aQ.y * len : hL + aQ.y * len);
  vQ = aQ;
  vI = front > 0.0 ? hl : tail;
  vec4 wp = modelMatrix * instanceMatrix * vec4(p, 1.0);
  vec4 mv = viewMatrix * wp;
  vFog = exp(-uFogDensity * length(mv.xyz));
  gl_Position = projectionMatrix * mv;
}
`;

const FS = /* glsl */ `
uniform float uNight;
uniform float uWetness;
varying vec3 vQ;
varying float vI;
varying float vFog;
void main() {
  if (vI <= 0.0) discard;
  // clamped: with MSAA, edge pixels are shaded at the pixel centre outside the quad (extrapolated varyings) and
  // pow(negative) is NaN — which the bloom used to spread over the whole frame
  float along = clamp(vQ.y, 0.0, 1.0), across = min(abs(vQ.x), 1.0);
  float f;
  vec3 c;
  if (vQ.z > 0.0) {
    f = smoothstep(0.0, 0.12, along) * pow(1.0 - along, 1.6) * (1.0 - smoothstep(0.35, 1.0, across));
    c = vec3(1.0, 0.86, 0.66) * 0.55;
  } else {
    f = pow(1.0 - along, 2.0) * (1.0 - smoothstep(0.2, 1.0, across));
    c = vec3(1.0, 0.05, 0.02) * 0.35;
  }
  float dark = smoothstep(0.25, 0.85, uNight);
  float k = f * vI * dark * (1.0 + 1.3 * uWetness) * vFog;
  if (k < 0.002) discard;
  gl_FragColor = vec4(c * k, 1.0);
}
`;

export function createPools(capacity: number, env: EnvUniforms & { uFogDensity: IUniform<number> }): InstancedMesh {
  const g = new BufferGeometry();
  const q: number[] = [];
  const idx: number[] = [];
  const NA = 6, NX = 4;
  for (const side of [1, -1]) {
    const base = q.length / 3;
    for (let j = 0; j <= NA; j++)
      for (let i = 0; i <= NX; i++) q.push((i / NX) * 2 - 1, j / NA, side);
    for (let j = 0; j < NA; j++)
      for (let i = 0; i < NX; i++) {
        const a = base + j * (NX + 1) + i, b = a + 1, c = a + NX + 1, d = c + 1;
        // facing up: (a, c, b), (b, c, d) for the front pool (along -z); mirrored for the rear
        if (side > 0) idx.push(a, b, c, b, d, c);
        else idx.push(a, c, b, b, c, d);
      }
  }
  g.setAttribute('aQ', new BufferAttribute(new Float32Array(q), 3));
  g.setAttribute('position', new BufferAttribute(new Float32Array(q.length), 3));
  g.setIndex(idx);
  const pool = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  g.setAttribute('iPool', pool);
  const m = new ShaderMaterial({
    vertexShader: VS,
    fragmentShader: FS,
    uniforms: { uNight: env.uNight, uWetness: env.uWetness, uFogDensity: env.uFogDensity },
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -8,
    polygonOffsetUnits: -32,
  });
  m.name = 'life-light-pools';
  const mesh = new InstancedMesh(g, m, capacity);
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  mesh.name = 'light pools';
  return mesh;
}

/** Soft contact shadow under every vehicle (ambient occlusion blob): grounds the bodies in overcast light. */
export function createBlobs(capacity: number): InstancedMesh {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5]), 3));
  g.setIndex([0, 2, 1, 0, 3, 2]);
  const m = new ShaderMaterial({
    vertexShader: /* glsl */ `
      varying vec2 vP;
      void main() {
        vP = position.xz * 2.0;
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec2 vP;
      void main() {
        vec2 q = abs(vP);
        float d = length(max(q - vec2(0.55), 0.0)) / 0.45;
        float a = 0.62 * (1.0 - smoothstep(0.0, 1.0, d));
        if (a < 0.01) discard;
        gl_FragColor = vec4(0.0, 0.0, 0.0, a);
      }`,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -8,
    polygonOffsetUnits: -32,
  });
  m.name = 'life-contact-shadows';
  const mesh = new InstancedMesh(g, m, capacity);
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  mesh.name = 'contact shadows';
  return mesh;
}

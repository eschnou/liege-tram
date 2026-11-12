/**
 * Automatic quality tier: GPU name + a short fill-rate benchmark on the real WebGL2 context, measured once per GPU
 * and remembered. Apple-Silicon Macs at Retina resolution are the primary target: the base M1/M2 land on 'high'
 * (with dynamic resolution keeping the frame rate), faster GPUs on 'ultra', integrated/older ones lower.
 * `?q=` always wins. The headset browser gets 'quest'.
 */
import type { QualityTier } from '../core/contracts.ts';

export interface GpuInfo {
  renderer: string;
  vendor: string;
  /** Milliseconds for the fixed benchmark workload (lower is faster); NaN if it could not run. */
  benchMs: number;
}

const VERT = `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;
const FRAG = `#version 300 es
precision highp float;
uniform float t;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy * 0.003;
  vec3 c = vec3(0.0);
  for (int i = 0; i < 40; i++) {
    float fi = float(i);
    uv = vec2(uv.x * cos(fi + t) - uv.y * sin(fi), uv.x * sin(fi) + uv.y * cos(fi + t)) + 0.1;
    c += abs(sin(vec3(uv, fi) * 3.1)) * 0.02;
  }
  o = vec4(fract(c), 1.0);
}`;

export function gpuInfo(gl: WebGL2RenderingContext): GpuInfo {
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  const vendor = String(ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR));
  return { renderer, vendor, benchMs: bench(gl) };
}

function bench(gl: WebGL2RenderingContext): number {
  try {
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const prog = gl.createProgram()!;
    const vs = sh(gl.VERTEX_SHADER, VERT);
    const fs = sh(gl.FRAGMENT_SHADER, FRAG);
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return NaN;
    const size = 1024;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, size, size);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(prog);
    gl.viewport(0, 0, size, size);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    const tl = gl.getUniformLocation(prog, 't');
    const px = new Uint8Array(4);
    const run = (n: number) => {
      for (let i = 0; i < n; i++) {
        gl.uniform1f(tl, i * 0.37);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    };
    run(2); // compile + warm-up
    let best = Infinity;
    for (let k = 0; k < 3; k++) {
      const t0 = performance.now();
      run(6);
      best = Math.min(best, performance.now() - t0);
    }
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.useProgram(null);
    gl.deleteVertexArray(vao);
    gl.deleteBuffer(buf);
    gl.deleteFramebuffer(fb);
    gl.deleteTexture(tex);
    gl.deleteProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return best;
  } catch {
    return NaN;
  }
}

/** Reference: Apple M1 (8-core GPU) in Chrome/Metal ≈ M1_MS for the benchmark above (measured during integration). */
const M1_MS = 5.3;

export function chooseTier(info: GpuInfo): { tier: QualityTier; reason: string } {
  const ua = navigator.userAgent;
  if (/OculusBrowser|Quest/i.test(ua)) return { tier: 'quest', reason: 'navigateur de casque' };
  if (/Android|iPhone|iPad/i.test(ua)) return { tier: 'low', reason: 'appareil mobile' };
  const r = info.renderer;
  const sw = /SwiftShader|llvmpipe|Software|Basic Render/i.test(r);
  if (sw) return { tier: 'low', reason: `rendu logiciel (${r})` };
  const t = info.benchMs;
  if (!Number.isFinite(t)) return { tier: 'medium', reason: 'mesure impossible' };
  const rel = t / M1_MS; // 1 = Apple M1
  let tier: QualityTier;
  if (rel < 0.45) tier = 'ultra';
  else if (rel < 1.7) tier = 'high';
  else if (rel < 3.5) tier = 'medium';
  else tier = 'low';
  return { tier, reason: `${r} · test ${t.toFixed(1)} ms (×${rel.toFixed(2)} M1)` };
}

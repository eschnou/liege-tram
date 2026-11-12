/**
 * Luminance trace (dev hook `app.lumTrace(seconds)`): every frame, the final image on the canvas is blitted down to
 * 64×36 and read back asynchronously (pixel-pack buffer + fence, no pipeline stall), and its mean / p50 / p95 display
 * luminance and the fraction of clipped pixels are recorded next to the renderer state of that frame (exposure, bloom
 * and glare settings, dynamic-resolution scale, environment-map rebuilds, the real-lights switch, lightning, camera…).
 * Used to hunt temporal artefacts (flashes, pumping, pops) that screenshots cannot show.
 */
import type { WebGLRenderer } from 'three';

const TW = 64;
const TH = 36;

export interface LumSample {
  mean: number;
  p50: number;
  p95: number;
  clip: number;
  /** Mean of the top third of the image (sky / upper façades) and of the bottom third (track, desk). */
  top: number;
  bottom: number;
  /**
   * Local flashes in the PREVIOUS sampled frame: cells (of 64×36, each ≈ 25×25 px) that were near white (> 200) while
   * dimmer by > 50 both one frame before and one frame after — a one-frame bright blip (glint flare), not motion of a
   * steadily bright object. `sparkMax` = the largest such blip height.
   */
  spark: number;
  sparkMax: number;
  /** Cell of the largest blip: x 0..63 from the left, y 0..35 from the TOP. */
  sparkX: number;
  sparkY: number;
}

interface Slot {
  pbo: WebGLBuffer;
  sync: WebGLSync | null;
  idx: number;
}

export class LumTrace {
  private readonly gl: WebGL2RenderingContext;
  private readonly fbo: WebGLFramebuffer;
  private readonly tex: WebGLTexture;
  private readonly slots: Slot[] = [];
  private readonly buf = new Uint8Array(TW * TH * 4);
  private readonly lum = new Float32Array(TW * TH);
  private readonly prevLum = new Float32Array(TW * TH);
  private readonly prev2Lum = new Float32Array(TW * TH);
  private havePrev = 0;
  private active = false;
  private t0 = 0;
  readonly samples: (LumSample | null)[] = [];
  readonly state: Record<string, number | string>[] = [];

  constructor(renderer: WebGLRenderer) {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    this.gl = gl;
    this.tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, TW, TH);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    for (let i = 0; i < 6; i++) {
      const pbo = gl.createBuffer()!;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, TW * TH * 4, gl.STREAM_READ);
      this.slots.push({ pbo, sync: null, idx: -1 });
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    renderer.resetState();
  }

  get capturing(): boolean {
    return this.active;
  }

  start(): void {
    this.samples.length = 0;
    this.havePrev = 0;
    this.state.length = 0;
    this.t0 = performance.now();
    this.active = true;
  }

  stop(): void {
    this.active = false;
  }

  /** Call right after the frame was rendered to the canvas, with the state to record for this frame. */
  capture(state: Record<string, number | string>): void {
    if (!this.active) return;
    this.poll();
    const gl = this.gl;
    const idx = this.state.length;
    state.t = Math.round(performance.now() - this.t0);
    this.state.push(state);
    this.samples.push(null);
    const slot = this.slots.find((s) => s.sync === null);
    if (!slot) return; // GPU too far behind: this frame has no sample
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.fbo);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, TW, TH, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fbo);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.pbo);
    gl.readPixels(0, 0, TW, TH, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    slot.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    slot.idx = idx;
  }

  /** Collect finished read-backs (also called by capture()). */
  poll(): void {
    const gl = this.gl;
    for (const s of this.slots) {
      if (!s.sync) continue;
      const st = gl.getSyncParameter(s.sync, gl.SYNC_STATUS);
      if (st !== gl.SIGNALED) continue;
      gl.deleteSync(s.sync);
      s.sync = null;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, s.pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.buf);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      this.samples[s.idx] = this.stats();
    }
  }

  private stats(): LumSample {
    const b = this.buf;
    const L = this.lum;
    let sum = 0;
    let clip = 0;
    let top = 0;
    let bottom = 0;
    const third = Math.floor(TH / 3);
    for (let i = 0; i < TW * TH; i++) {
      // display-referred (sRGB-encoded) luma, 0..255
      const l = 0.2126 * b[i * 4] + 0.7152 * b[i * 4 + 1] + 0.0722 * b[i * 4 + 2];
      L[i] = l;
      sum += l;
      if (l > 250) clip++;
      const row = Math.floor(i / TW); // row 0 = bottom of the image (GL origin)
      if (row < third) bottom += l;
      else if (row >= TH - third) top += l;
    }
    let spark = 0;
    let sparkMax = 0;
    let sparkAt = -1;
    if (this.havePrev >= 2)
      for (let i = 0; i < TW * TH; i++) {
        const p = this.prevLum[i];
        if (p < 200) continue;
        const blip = p - Math.max(this.prev2Lum[i], L[i]);
        if (blip > 50) {
          spark++;
          if (blip > sparkMax) {
            sparkMax = blip;
            sparkAt = i;
          }
        }
      }
    this.prev2Lum.set(this.prevLum);
    this.prevLum.set(L);
    this.havePrev++;
    const sorted = Array.from(L).sort((x, y) => x - y);
    const n = TW * TH;
    return {
      mean: +(sum / n).toFixed(2),
      p50: +sorted[Math.floor(n * 0.5)].toFixed(1),
      p95: +sorted[Math.floor(n * 0.95)].toFixed(1),
      clip: +(clip / n).toFixed(4),
      top: +(top / (third * TW)).toFixed(2),
      bottom: +(bottom / (third * TW)).toFixed(2),
      spark,
      sparkMax: +sparkMax.toFixed(1),
      sparkX: sparkAt < 0 ? -1 : sparkAt % TW,
      sparkY: sparkAt < 0 ? -1 : TH - 1 - Math.floor(sparkAt / TW),
    };
  }
}

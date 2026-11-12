/** Small Web Audio helpers: node factory with counting, smoothed params, noise bank, one-shot player. */
import { brownNoise, makeLoopable, mulberry32, normalize, pinkNoise, whiteNoise } from './dsp.ts';

/** AudioParam wrapper: setTargetAtTime smoothing with change-dedupe (no zipper noise, few automation events). */
export class Sm {
  private last: number;
  readonly param: AudioParam;
  private ctx: BaseAudioContext;
  private eps: number;
  constructor(param: AudioParam, ctx: BaseAudioContext, init: number, eps = 1e-4) {
    this.param = param;
    this.ctx = ctx;
    this.eps = eps;
    this.last = init;
    param.setValueAtTime(init, 0);
  }
  /** Exponential-approach smoothing with time constant tc (s). */
  set(v: number, tc = 0.05): void {
    if (!Number.isFinite(v)) return;
    if (Math.abs(v - this.last) <= this.eps * Math.max(1, Math.abs(v))) return;
    this.last = v;
    this.param.setTargetAtTime(v, this.ctx.currentTime, tc);
  }
  get value(): number {
    return this.last;
  }
}

export type NoiseKind = 'white' | 'pink' | 'brown' | 'white2' | 'pink2';

export class Kit {
  count = 0;
  activeShots = 0;
  private bufs = new Map<string, AudioBuffer>();
  private noises = new Map<NoiseKind, AudioBufferSourceNode>();
  readonly sr: number;
  readonly ctx: BaseAudioContext;
  readonly seed: number;
  constructor(ctx: BaseAudioContext, seed = 1) {
    this.ctx = ctx;
    this.seed = seed;
    this.sr = ctx.sampleRate;
  }

  gain(v = 1): GainNode {
    this.count++;
    const g = this.ctx.createGain();
    g.gain.value = v;
    return g;
  }
  osc(type: OscillatorType, f: number, start = true): OscillatorNode {
    this.count++;
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.value = f;
    if (start) o.start(0);
    return o;
  }
  filt(type: BiquadFilterType, f: number, q = 0.707): BiquadFilterNode {
    this.count++;
    const b = this.ctx.createBiquadFilter();
    b.type = type;
    b.frequency.value = f;
    b.Q.value = q;
    return b;
  }
  stereoPan(p = 0): StereoPannerNode {
    this.count++;
    const s = this.ctx.createStereoPanner();
    s.pan.value = p;
    return s;
  }
  panner(ref: number, rolloff: number, maxDist = 10000): PannerNode {
    this.count++;
    const p = this.ctx.createPanner();
    p.panningModel = 'equalpower';
    p.distanceModel = 'inverse';
    p.refDistance = ref;
    p.rolloffFactor = rolloff;
    p.maxDistance = maxDist;
    return p;
  }
  /** Chain nodes a -> b -> c and return the last. */
  chain(...nodes: AudioNode[]): AudioNode {
    for (let i = 0; i < nodes.length - 1; i++) nodes[i]!.connect(nodes[i + 1]!);
    return nodes[nodes.length - 1]!;
  }

  // ───────── buffers ─────────
  buffer(name: string, make: () => Float32Array): AudioBuffer {
    let b = this.bufs.get(name);
    if (!b) {
      const d = make();
      b = this.ctx.createBuffer(1, d.length, this.sr);
      b.copyToChannel(d as Float32Array<ArrayBuffer>, 0);
      this.bufs.set(name, b);
    }
    return b;
  }

  /** Shared looping noise source (one node per colour; fan out into filters). */
  noise(kind: NoiseKind): AudioBufferSourceNode {
    let n = this.noises.get(kind);
    if (!n) {
      const seconds = 5;
      const len = Math.floor(this.sr * seconds);
      const fade = Math.floor(this.sr * 0.25);
      const b = this.buffer('noise-' + kind, () => {
        const r = mulberry32(this.seed * 977 + kind.length * 31 + kind.charCodeAt(0));
        let d: Float32Array;
        if (kind.startsWith('pink')) d = pinkNoise(len + fade, r);
        else if (kind === 'brown') d = brownNoise(len + fade, r);
        else d = whiteNoise(len + fade, r);
        return normalize(makeLoopable(d, fade), kind === 'white' || kind === 'white2' ? 0.7 : 0.6);
      });
      n = this.ctx.createBufferSource();
      this.count++;
      n.buffer = b;
      n.loop = true;
      n.start(0);
      this.noises.set(kind, n);
    }
    return n;
  }

  /** Looping buffer source started now. */
  loop(buf: AudioBuffer, rate = 1, offset = 0): AudioBufferSourceNode {
    this.count++;
    const s = this.ctx.createBufferSource();
    s.buffer = buf;
    s.loop = true;
    s.playbackRate.value = rate;
    s.start(0, offset % buf.duration);
    return s;
  }

  /** Fire-and-forget one-shot. Returns the shot gain node (for extra automation) or null if over the polyphony cap. */
  shot(buf: AudioBuffer, dest: AudioNode, when: number, gain = 1, rate = 1): GainNode | null {
    if (this.activeShots > 80) return null;
    const s = this.ctx.createBufferSource();
    const g = this.ctx.createGain();
    this.count += 2;
    s.buffer = buf;
    s.playbackRate.value = rate;
    g.gain.value = gain;
    s.connect(g).connect(dest);
    this.activeShots++;
    s.onended = () => {
      this.activeShots--;
      this.count -= 2;
      s.disconnect();
      g.disconnect();
    };
    s.start(Math.max(when, this.ctx.currentTime));
    return g;
  }

  /** Create a noise-driven band (shared noise -> filter -> gain). Returns [filter, gain]. */
  band(kind: NoiseKind, type: BiquadFilterType, f: number, q: number, g = 0): { f: BiquadFilterNode; g: GainNode } {
    const filt = this.filt(type, f, q);
    const gn = this.gain(g);
    this.noise(kind).connect(filt);
    filt.connect(gn);
    return { f: filt, g: gn };
  }
}

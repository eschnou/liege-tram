/**
 * Frame profiler for hitch hunting (dev hook `app.profile(seconds)`; zero cost while not capturing).
 *
 * Per frame it records the wall-clock interval, the CPU time of each subsystem (`lap(slot)` marks between phases of
 * `frame()`, plus wrapped world-part updates), the GPU time of the render (EXT_disjoint_timer_query_webgl2 when the
 * browser exposes it; results arrive a few frames late and are matched by frame number), shader programs created
 * (`renderer.info.programs` growth), environment-map rebuilds, JS heap drops (≈ major GC) and long tasks.
 * `report()` gives percentiles and the breakdown of the slowest frames.
 */
import type { WebGLRenderer } from 'three';

interface GpuQuery {
  q: WebGLQuery;
  frame: number;
}

export interface ProfileReport {
  seconds: number;
  frames: number;
  interval: { p50: number; p90: number; p95: number; p99: number; max: number; mean: number; over33: number; over50: number };
  cpu: { p50: number; p95: number; max: number };
  gpu: { available: boolean; p50: number; p95: number; max: number };
  /** Mean ms per frame of each slot, and its p95 / max. */
  slots: Record<string, { mean: number; p95: number; max: number }>;
  programsCreated: number;
  envRebuilds: number;
  heapDrops: number;
  longTasks: { start: number; ms: number }[];
  /** The slowest frames (interval), with the slots that took > 1 ms. */
  worst: { t: number; interval: number; cpu: number; gpu: number; programs: number; env: number; heapDropMB: number; slots: Record<string, number> }[];
}

export class FrameProfiler {
  readonly slots: string[] = [];
  private readonly slotIdx = new Map<string, number>();
  private active = false;
  private cap = 0;
  private n = 0;
  private t0 = 0;
  private last = 0;
  private interval = new Float32Array(0);
  private cpu = new Float32Array(0);
  private gpu = new Float32Array(0);
  private programs = new Int16Array(0);
  private env = new Int16Array(0);
  private heap = new Float32Array(0);
  private tstamp = new Float32Array(0);
  private data = new Float32Array(0);
  private cur = new Float64Array(64);
  private lapT = 0;
  private frameStart = 0;
  private lastPrograms = 0;
  private lastEnv = 0;
  private longTasks: { start: number; ms: number }[] = [];
  private obs: PerformanceObserver | null = null;
  private readonly gl: WebGL2RenderingContext;
  private readonly ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private readonly pool: WebGLQuery[] = [];
  private readonly pending: GpuQuery[] = [];
  private open: GpuQuery | null = null;
  private frameNo = 0;
  private readonly renderer: WebGLRenderer;
  private readonly envCount: () => number;

  constructor(renderer: WebGLRenderer, envCount: () => number) {
    this.renderer = renderer;
    this.envCount = envCount;
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.ext = this.gl.getExtension('EXT_disjoint_timer_query_webgl2') as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  }

  get capturing(): boolean {
    return this.active;
  }

  slot(name: string): number {
    let i = this.slotIdx.get(name);
    if (i === undefined) {
      i = this.slots.length;
      this.slots.push(name);
      this.slotIdx.set(name, i);
    }
    return i;
  }

  start(seconds: number): void {
    this.cap = Math.ceil(seconds * 130) + 16;
    this.interval = new Float32Array(this.cap);
    this.cpu = new Float32Array(this.cap);
    this.gpu = new Float32Array(this.cap).fill(-1);
    this.programs = new Int16Array(this.cap);
    this.env = new Int16Array(this.cap);
    this.heap = new Float32Array(this.cap);
    this.tstamp = new Float32Array(this.cap);
    this.data = new Float32Array(this.cap * 64);
    this.n = 0;
    this.t0 = this.last = performance.now();
    this.lastPrograms = this.renderer.info.programs?.length ?? 0;
    this.lastEnv = this.envCount();
    this.longTasks = [];
    try {
      this.obs = new PerformanceObserver((l) => {
        for (const e of l.getEntries()) this.longTasks.push({ start: Math.round(e.startTime - this.t0), ms: Math.round(e.duration) });
      });
      this.obs.observe({ type: 'longtask', buffered: false });
    } catch {
      this.obs = null;
    }
    this.active = true;
  }

  stop(): void {
    this.active = false;
    this.obs?.disconnect();
    this.obs = null;
  }

  /** Call at the very start of frame(). */
  begin(): void {
    if (!this.active) return;
    this.frameStart = this.lapT = performance.now();
    this.cur.fill(0);
  }

  /** Time since the previous lap (or begin) is charged to `slot`. */
  lap(slot: number): void {
    if (!this.active) return;
    const t = performance.now();
    this.cur[slot] += t - this.lapT;
    this.lapT = t;
  }

  /** Charge an externally measured duration (wrapped calls). */
  add(slot: number, ms: number): void {
    if (this.active) this.cur[slot] += ms;
  }

  gpuBegin(): void {
    if (!this.active || !this.ext || this.open) return;
    const q = this.pool.pop() ?? this.gl.createQuery();
    if (!q) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.open = { q, frame: this.n };
  }

  gpuEnd(): void {
    if (!this.open || !this.ext) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push(this.open);
    this.open = null;
  }

  private pollGpu(): void {
    if (!this.ext) return;
    const gl = this.gl;
    const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT) as boolean;
    while (this.pending.length) {
      const p = this.pending[0];
      if (!gl.getQueryParameter(p.q, gl.QUERY_RESULT_AVAILABLE)) break;
      const ns = gl.getQueryParameter(p.q, gl.QUERY_RESULT) as number;
      if (!disjoint && p.frame < this.cap) this.gpu[p.frame] = ns / 1e6;
      this.pending.shift();
      this.pool.push(p.q);
    }
  }

  /** Call at the very end of frame(). */
  end(): void {
    if (!this.active) return;
    this.frameNo++;
    this.pollGpu();
    const i = this.n;
    if (i >= this.cap) return;
    const now = performance.now();
    this.interval[i] = this.frameStart - this.last;
    this.last = this.frameStart;
    this.cpu[i] = now - this.frameStart;
    this.tstamp[i] = this.frameStart - this.t0;
    const pr = this.renderer.info.programs?.length ?? 0;
    this.programs[i] = pr - this.lastPrograms;
    this.lastPrograms = pr;
    const ec = this.envCount();
    this.env[i] = ec - this.lastEnv;
    this.lastEnv = ec;
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    this.heap[i] = mem ? mem.usedJSHeapSize / 1e6 : 0;
    this.data.set(this.cur.subarray(0, 64), i * 64);
    this.n++;
  }

  /** Raw per-frame series (interval, cpu, gpu, slot) for the first `count` frames of the capture. */
  raw(count = 300, slot?: string): { interval: number[]; cpu: number[]; gpu: number[]; slot: number[] } {
    const n = Math.min(this.n, count);
    const si = slot !== undefined ? this.slotIdx.get(slot) : undefined;
    const r = (a: Float32Array) => Array.from(a.subarray(0, n), (x) => +x.toFixed(1));
    return { interval: r(this.interval), cpu: r(this.cpu), gpu: r(this.gpu), slot: si === undefined ? [] : Array.from({ length: n }, (_, i) => +this.data[i * 64 + si].toFixed(2)) };
  }

  report(): ProfileReport {
    const n = this.n;
    const q = (a: Float32Array | number[], p: number) => {
      const s = Array.from(a).sort((x, y) => x - y);
      return s.length ? +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2) : 0;
    };
    const iv = this.interval.subarray(1, n);
    const cpu = this.cpu.subarray(1, n);
    const gpuVals = Array.from(this.gpu.subarray(1, n)).filter((x) => x >= 0);
    const slots: ProfileReport['slots'] = {};
    for (let s = 0; s < this.slots.length; s++) {
      const v: number[] = [];
      for (let i = 1; i < n; i++) v.push(this.data[i * 64 + s]);
      const mean = v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
      slots[this.slots[s]] = { mean: +mean.toFixed(3), p95: q(v, 0.95), max: +Math.max(0, ...v).toFixed(2) };
    }
    let programsCreated = 0;
    let envRebuilds = 0;
    let heapDrops = 0;
    for (let i = 1; i < n; i++) {
      programsCreated += this.programs[i];
      envRebuilds += this.env[i];
      if (this.heap[i] && this.heap[i - 1] - this.heap[i] > 1) heapDrops++;
    }
    const order = Array.from({ length: Math.max(0, n - 1) }, (_, k) => k + 1).sort((a, b) => this.interval[b] - this.interval[a]);
    const worst = order.slice(0, 15).map((i) => {
      const sl: Record<string, number> = {};
      for (let s = 0; s < this.slots.length; s++) {
        const v = this.data[i * 64 + s];
        if (v > 1) sl[this.slots[s]] = +v.toFixed(1);
      }
      // the frame *before* a long interval did the work that delayed it, and the GC may land in either
      const prev = i - 1;
      if (prev >= 1)
        for (let s = 0; s < this.slots.length; s++) {
          const v = this.data[prev * 64 + s];
          if (v > 4) sl[`prev:${this.slots[s]}`] = +v.toFixed(1);
        }
      return {
        t: Math.round(this.tstamp[i]),
        interval: +this.interval[i].toFixed(1),
        cpu: +this.cpu[i].toFixed(1),
        gpu: +this.gpu[i].toFixed(1),
        programs: this.programs[i] + (prev >= 1 ? this.programs[prev] : 0),
        env: this.env[i] + (prev >= 1 ? this.env[prev] : 0),
        heapDropMB: +Math.max(0, this.heap[i - 1] - this.heap[i], prev >= 1 ? this.heap[prev - 1] - this.heap[prev] : 0).toFixed(1),
        slots: sl,
      };
    });
    const mean = iv.reduce((a, b) => a + b, 0) / Math.max(1, iv.length);
    return {
      seconds: +((this.tstamp[n - 1] ?? 0) / 1000).toFixed(1),
      frames: n,
      interval: {
        p50: q(iv, 0.5), p90: q(iv, 0.9), p95: q(iv, 0.95), p99: q(iv, 0.99), max: +Math.max(0, ...iv).toFixed(1), mean: +mean.toFixed(2),
        over33: Array.from(iv).filter((x) => x > 33.4).length, over50: Array.from(iv).filter((x) => x > 50).length,
      },
      cpu: { p50: q(cpu, 0.5), p95: q(cpu, 0.95), max: +Math.max(0, ...cpu).toFixed(1) },
      gpu: { available: !!this.ext, p50: q(gpuVals, 0.5), p95: q(gpuVals, 0.95), max: +Math.max(0, ...gpuVals).toFixed(1) },
      slots,
      programsCreated,
      envRebuilds,
      heapDrops,
      longTasks: this.longTasks.slice(0, 40),
      worst,
    };
  }
}

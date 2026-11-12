/**
 * Optional sample layer: pre-recorded (generated offline, see tools/audio-gen) announcements, effects and ambience beds
 * described by `public/assets/audio/manifest.json`. Everything is optional: with no manifest, no network or an unknown id
 * every query answers "absent" and the procedural engine behaves exactly as before.
 */

export interface ManifestEntry {
  id: string;
  kind: 'announcement' | 'sfx' | 'bed' | 'music';
  /** Path relative to the manifest directory. */
  file: string;
  text?: string;
  duration: number;
  loop?: boolean;
  /** Loop region in seconds inside the file (the margin outside absorbs mp3 padding). */
  loopStart?: number;
  loopEnd?: number;
  /** Attack followed by a sustain loop (horn): play from 0, loop [loopStart, loopEnd], then fade out `release` seconds. */
  sustain?: boolean;
  release?: number;
}
export interface Manifest { version: number; files: ManifestEntry[] }

export interface SamplesOptions {
  /** Directory URL of the audio assets. Default `/assets/audio/` on the current origin. */
  baseUrl?: string;
  /** Provide the manifest directly instead of fetching it. */
  manifest?: Manifest;
  /** Provide buffers directly (tests): id -> AudioBuffer. */
  buffers?: Record<string, AudioBuffer>;
}

/** Public, read-only view on the sample layer (for tools and tests). */
export interface SamplesApi {
  /** Resolves when the manifest is known and the one-shot effects are decoded. Never rejects. */
  readonly ready: Promise<void>;
  readonly enabled: boolean;
  has(id: string): boolean;
  /** Ids of the decoded buffers. */
  loaded(): string[];
  /** Load (and decode) the given ids or a whole kind; never rejects. */
  preload(what: string[] | ManifestEntry['kind']): Promise<void>;
}

export const normText = (s: string): string => s.normalize('NFC').replace(/[’‘`]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();

export class Samples implements SamplesApi {
  readonly enabled: boolean;
  readonly ready: Promise<void>;
  private ctx: BaseAudioContext;
  private base: string;
  private entries = new Map<string, ManifestEntry>();
  private byText = new Map<string, string>();
  private bufs = new Map<string, AudioBuffer>();
  private pending = new Map<string, Promise<AudioBuffer | null>>();
  private failed = new Set<string>();

  constructor(ctx: BaseAudioContext, opts: SamplesOptions | false) {
    this.ctx = ctx;
    this.enabled = opts !== false;
    const o = opts === false ? {} : opts;
    this.base = o.baseUrl ?? (typeof location !== 'undefined' ? new URL('/assets/audio/', location.href).href : '/assets/audio/');
    if (!this.base.endsWith('/')) this.base += '/';
    if (o.buffers) for (const [k, v] of Object.entries(o.buffers)) this.bufs.set(k, v);
    this.ready = this.enabled ? this.init(o.manifest) : Promise.resolve();
  }

  private async init(given?: Manifest): Promise<void> {
    try {
      let m = given;
      if (!m) {
        const r = await fetch(this.base + 'manifest.json');
        if (!r.ok) return;
        m = (await r.json()) as Manifest;
      }
      if (!m || !Array.isArray(m.files)) return;
      for (const e of m.files) {
        this.entries.set(e.id, e);
        if (e.kind === 'announcement' && e.text) this.byText.set(normText(e.text), e.id);
      }
      await this.preload('sfx');
      await this.preload(['svc-doors-closing']);
    } catch {
      /* no samples: procedural engine only */
    }
  }

  entry(id: string): ManifestEntry | undefined { return this.entries.get(id); }
  has(id: string): boolean { return this.bufs.has(id); }
  get(id: string): AudioBuffer | null { return this.bufs.get(id) ?? null; }
  loaded(): string[] { return [...this.bufs.keys()]; }
  /** Id of the announcement recorded for exactly this text, if the manifest knows it. */
  announcementId(text: string): string | null { return this.byText.get(normText(text)) ?? null; }

  /** Decode one file (cached, de-duplicated). Resolves null when unknown or on any error. */
  request(id: string): Promise<AudioBuffer | null> {
    const have = this.bufs.get(id);
    if (have) return Promise.resolve(have);
    const e = this.entries.get(id);
    if (!e || this.failed.has(id)) return Promise.resolve(null);
    let p = this.pending.get(id);
    if (!p) {
      p = (async () => {
        try {
          const r = await fetch(this.base + e.file);
          if (!r.ok) throw new Error(String(r.status));
          const b = await this.ctx.decodeAudioData(await r.arrayBuffer());
          this.bufs.set(id, b);
          return b;
        } catch {
          this.failed.add(id);
          return null;
        } finally {
          this.pending.delete(id);
        }
      })();
      this.pending.set(id, p);
    }
    return p;
  }

  async preload(what: string[] | ManifestEntry['kind']): Promise<void> {
    const ids = Array.isArray(what) ? what : [...this.entries.values()].filter((e) => e.kind === what).map((e) => e.id);
    await Promise.all(ids.map((i) => this.request(i)));
  }
}

/** A single sustained/looping voice (horn, door-warning beeps, ambience bed) with fade in/out. */
export class LoopVoice {
  private ctx: BaseAudioContext;
  private dest: AudioNode;
  private src: AudioBufferSourceNode | null = null;
  private g: GainNode | null = null;
  constructor(ctx: BaseAudioContext, dest: AudioNode) {
    this.ctx = ctx;
    this.dest = dest;
  }
  get active(): boolean { return this.src !== null; }
  /** `phase` 0..1 starts inside the loop region (beds); undefined starts at 0 (attack included). */
  start(buf: AudioBuffer, e: ManifestEntry, gain: number, fade = 0.01, phase?: number): void {
    if (this.src) return;
    const s = this.ctx.createBufferSource();
    const g = this.ctx.createGain();
    s.buffer = buf;
    const ls = e.loopStart ?? 0, le = e.loopEnd ?? buf.duration;
    s.loop = true;
    s.loopStart = ls;
    s.loopEnd = le;
    const t = this.ctx.currentTime;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + fade);
    s.connect(g).connect(this.dest);
    s.start(t, phase === undefined ? 0 : ls + phase * (le - ls));
    this.src = s;
    this.g = g;
  }
  setGain(v: number, tc = 0.5): void {
    if (this.g) this.g.gain.setTargetAtTime(v, this.ctx.currentTime, tc);
  }
  stop(release = 0.06): void {
    const s = this.src, g = this.g;
    if (!s || !g) return;
    const t = this.ctx.currentTime;
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.linearRampToValueAtTime(0, t + release);
    s.stop(t + release + 0.02);
    s.onended = () => { s.disconnect(); g.disconnect(); };
    this.src = null;
    this.g = null;
  }
}

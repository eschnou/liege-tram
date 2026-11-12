/**
 * Error reporting and the dev overlay.
 *
 * - Every uncaught error / rejection and every `console.error` is collected. A small red badge (always) shows the
 *   count; clicking it lists the messages. Subsystems that throw are disabled by the game loop and reported here,
 *   so a failure shows up on screen instead of as a black page.
 * - `?debug=1` adds the dev overlay: frame-time graph, renderer counters, per-part build/update cost, triangles and
 *   draw calls, simulation / city-life / sky state. `F3` toggles it.
 */
export interface DebugSource {
  /** Lines of text for the state panel (called ~4×/s while visible). */
  text(): string;
  /** Rows for the parts table. */
  parts(): { name: string; status: string; buildMs: number; updateMs: number; triangles: number; drawCalls: number; shadowDrawCalls: number; error?: string }[];
}

export interface ErrorEntry {
  at: number;
  source: string;
  message: string;
}

export class ErrorReporter {
  readonly entries: ErrorEntry[] = [];
  private readonly badge: HTMLButtonElement;
  private readonly list: HTMLElement;
  private readonly origError = console.error.bind(console);

  constructor(parent: HTMLElement) {
    this.badge = document.createElement('button');
    this.badge.type = 'button';
    this.badge.className = 'app-errbadge lt-ui';
    this.badge.hidden = true;
    this.list = document.createElement('div');
    this.list.className = 'app-errlist lt-ui';
    this.list.hidden = true;
    this.badge.addEventListener('click', () => {
      this.list.hidden = !this.list.hidden;
      this.render();
    });
    parent.append(this.badge, this.list);
    addEventListener('error', (e) => this.report('page', e.error ?? e.message));
    addEventListener('unhandledrejection', (e) => this.report('promise', e.reason));
    console.error = (...args: unknown[]) => {
      this.origError(...args);
      this.push('console', args.map((a) => (a instanceof Error ? `${a.message}` : typeof a === 'string' ? a : safeJson(a))).join(' '));
    };
  }

  report(source: string, e: unknown): void {
    const msg = e instanceof Error ? `${e.name}: ${e.message}${e.stack ? `\n${e.stack.split('\n').slice(1, 4).join('\n')}` : ''}` : String(e);
    this.origError(`[${source}]`, e);
    this.push(source, msg);
  }

  private push(source: string, message: string): void {
    this.entries.push({ at: performance.now(), source, message });
    if (this.entries.length > 60) this.entries.shift();
    this.badge.hidden = false;
    this.badge.textContent = `⚠ ${this.entries.length} erreur${this.entries.length > 1 ? 's' : ''}`;
    if (!this.list.hidden) this.render();
  }

  private render(): void {
    this.list.innerHTML = '';
    for (const e of this.entries.slice(-20)) {
      const row = document.createElement('div');
      const b = document.createElement('b');
      b.textContent = e.source;
      const pre = document.createElement('pre');
      pre.textContent = e.message;
      row.append(b, pre);
      this.list.append(row);
    }
  }

  setVisible(v: boolean): void {
    this.badge.style.display = v ? '' : 'none';
    this.list.style.display = v ? '' : 'none';
  }
}

function safeJson(a: unknown): string {
  try {
    return JSON.stringify(a);
  } catch {
    return String(a);
  }
}

export class DebugOverlay {
  private readonly root: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly g: CanvasRenderingContext2D;
  private readonly state: HTMLElement;
  private readonly table: HTMLElement;
  private readonly frames = new Float32Array(240);
  private head = 0;
  private acc = 0;
  visible: boolean;
  private readonly src: DebugSource;

  constructor(parent: HTMLElement, src: DebugSource, visible: boolean) {
    this.src = src;
    this.visible = visible;
    this.root = document.createElement('div');
    this.root.className = 'app-debug';
    this.canvas = document.createElement('canvas');
    this.canvas.width = 240;
    this.canvas.height = 60;
    this.g = this.canvas.getContext('2d')!;
    this.state = document.createElement('pre');
    this.table = document.createElement('div');
    this.root.append(this.canvas, this.state, this.table);
    this.root.hidden = !visible;
    parent.append(this.root);
    addEventListener('keydown', (e) => {
      if (e.code === 'F3') {
        e.preventDefault();
        this.setVisible(!this.visible);
      }
    });
  }

  setVisible(v: boolean): void {
    this.visible = v;
    this.root.hidden = !v;
  }

  frame(ms: number, dt: number): void {
    this.frames[this.head] = ms;
    this.head = (this.head + 1) % this.frames.length;
    if (!this.visible) return;
    this.acc += dt;
    if (this.acc < 0.25) return;
    this.acc = 0;
    this.draw();
    this.state.textContent = this.src.text();
    const rows = this.src.parts();
    this.table.innerHTML =
      '<table><tr><th>part</th><th>état</th><th>build</th><th>upd ms</th><th>tris</th><th>draws</th><th>shadow</th></tr>' +
      rows
        .map(
          (r) =>
            `<tr class="${r.status}" title="${(r.error ?? '').replace(/"/g, '&quot;')}"><td>${r.name}</td><td>${r.status}</td><td>${Math.round(r.buildMs)}</td><td>${r.updateMs.toFixed(2)}</td><td>${(r.triangles / 1000).toFixed(0)}k</td><td>${r.drawCalls}</td><td>${r.shadowDrawCalls}</td></tr>`,
        )
        .join('') +
      '</table>';
  }

  private draw(): void {
    const g = this.g;
    const W = this.canvas.width;
    const H = this.canvas.height;
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(0,0,0,0.55)';
    g.fillRect(0, 0, W, H);
    const scale = H / 50; // 50 ms full height
    g.strokeStyle = 'rgba(255,255,255,0.25)';
    for (const ms of [16.7, 33.3]) {
      g.beginPath();
      g.moveTo(0, H - ms * scale);
      g.lineTo(W, H - ms * scale);
      g.stroke();
    }
    const n = this.frames.length;
    let sum = 0;
    let max = 0;
    for (let i = 0; i < n; i++) {
      const v = this.frames[(this.head + i) % n];
      sum += v;
      max = Math.max(max, v);
      g.fillStyle = v > 33.4 ? '#ff5252' : v > 16.8 ? '#ffc83d' : '#5fe3a1';
      const h = Math.min(H, v * scale);
      g.fillRect((i * W) / n, H - h, Math.max(1, W / n), h);
    }
    g.fillStyle = '#fff';
    g.font = '10px ui-monospace, monospace';
    g.fillText(`moy ${(sum / n).toFixed(1)} ms · max ${max.toFixed(1)} ms`, 4, 11);
  }
}

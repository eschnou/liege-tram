import type { WalkGraph } from './network.ts';
import { EdgeKind } from './network.ts';
import { hyp } from '../life/geom.ts';

/** A* on the walk graph with preallocated buffers. Paths are written as signed edge refs: (edgeId << 1) | reverseBit. */
export class Router {
  private readonly g: Float32Array;
  private readonly stamp: Int32Array;
  private readonly parent: Int32Array;
  private readonly closed: Uint8Array;
  private readonly heapNode: Int32Array;
  private readonly heapF: Float32Array;
  private hn = 0;
  private cur = 0;
  private readonly graph: WalkGraph;
  expansions = 0;

  constructor(graph: WalkGraph) {
    this.graph = graph;
    const n = graph.nodes.length;
    this.g = new Float32Array(n);
    this.stamp = new Int32Array(n);
    this.parent = new Int32Array(n);
    this.closed = new Uint8Array(n);
    this.heapNode = new Int32Array(graph.edges.length * 2 + 64);
    this.heapF = new Float32Array(graph.edges.length * 2 + 64);
  }

  private push(n: number, f: number): void {
    let i = this.hn++;
    const hn = this.heapNode;
    const hf = this.heapF;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hf[p] <= f) break;
      hn[i] = hn[p];
      hf[i] = hf[p];
      i = p;
    }
    hn[i] = n;
    hf[i] = f;
  }

  private pop(): number {
    const hn = this.heapNode;
    const hf = this.heapF;
    const top = hn[0];
    this.hn--;
    if (this.hn > 0) {
      const n = hn[this.hn];
      const f = hf[this.hn];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= this.hn) break;
        if (c + 1 < this.hn && hf[c + 1] < hf[c]) c++;
        if (hf[c] >= f) break;
        hn[i] = hn[c];
        hf[i] = hf[c];
        i = c;
      }
      hn[i] = n;
      hf[i] = f;
    }
    return top;
  }

  /** Returns the number of edge refs written to `out` (0 when from === to), or -1 when no path was found. */
  route(from: number, to: number, out: Int32Array, maxExpansions = 3500): number {
    const g = this.graph;
    if (from === to) return 0;
    const stamp = ++this.cur;
    this.hn = 0;
    const tx = g.nodes[to].x;
    const tz = g.nodes[to].z;
    this.g[from] = 0;
    this.stamp[from] = stamp;
    this.parent[from] = -1;
    this.closed[from] = 0;
    this.push(from, hyp(g.nodes[from].x - tx, g.nodes[from].z - tz));
    let exp = 0;
    let found = false;
    while (this.hn > 0 && exp < maxExpansions) {
      const n = this.pop();
      if (this.stamp[n] === stamp && this.closed[n] === 1) continue;
      this.closed[n] = 1;
      exp++;
      if (n === to) {
        found = true;
        break;
      }
      const node = g.nodes[n];
      const gn = this.g[n];
      for (let k = 0; k < node.edges.length; k++) {
        const eid = node.edges[k];
        const e = g.edges[eid];
        if (e.a < 0) continue;
        const o = e.a === n ? e.b : e.a;
        let cost = e.len / e.speed;
        if (e.xings.length > 0) cost += 9 * e.xings.length;
        if (e.kind === EdgeKind.Crosswalk) cost += 4;
        const ng = gn + cost;
        if (this.stamp[o] !== stamp) {
          this.stamp[o] = stamp;
          this.closed[o] = 0;
          this.g[o] = Infinity;
        }
        if (ng < this.g[o]) {
          this.g[o] = ng;
          this.parent[o] = (eid << 1) | (e.a === n ? 0 : 1);
          const on = g.nodes[o];
          this.push(o, ng + hyp(on.x - tx, on.z - tz));
        }
      }
    }
    this.expansions = exp;
    if (!found) return -1;
    // reconstruct
    let len = 0;
    let n = to;
    const tmp = this.heapNode; // reuse as scratch (heap is idle now)
    while (n !== from) {
      const ref = this.parent[n];
      tmp[len++] = ref;
      const e = g.edges[ref >> 1];
      n = (ref & 1) === 0 ? e.a : e.b;
    }
    const cap = out.length;
    if (len > cap) {
      // keep the first `cap` edges (the walker will re-route from where it ends)
      for (let i = 0; i < cap; i++) out[i] = tmp[len - 1 - i];
      return cap;
    }
    for (let i = 0; i < len; i++) out[i] = tmp[len - 1 - i];
    return len;
  }
}

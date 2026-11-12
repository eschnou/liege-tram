/** Overpass JSON parsing and OSM geometry assembly (ways, multipolygons). */
import type { LocalFrame } from './geo.ts';
import type { Vec2 } from '../../src/core/contracts.ts';

export type Tags = Record<string, string>;

export interface OsmNode {
  type: 'node';
  id: number;
  lat: number;
  lon: number;
  tags?: Tags;
}
export interface OsmWay {
  type: 'way';
  id: number;
  nodes: number[];
  geometry?: ({ lat: number; lon: number } | null)[];
  tags?: Tags;
}
export interface OsmMember {
  type: 'node' | 'way' | 'relation';
  ref: number;
  role: string;
  geometry?: ({ lat: number; lon: number } | null)[];
}
export interface OsmRelation {
  type: 'relation';
  id: number;
  members: OsmMember[];
  tags?: Tags;
}
export type OsmElement = OsmNode | OsmWay | OsmRelation;

export interface OsmResponse {
  elements: OsmElement[];
}

export class OsmIndex {
  nodes = new Map<number, OsmNode>();
  ways = new Map<number, OsmWay>();
  rels = new Map<number, OsmRelation>();

  add(resp: OsmResponse): this {
    for (const e of resp.elements) {
      if (e.type === 'node') {
        const prev = this.nodes.get(e.id);
        if (!prev || (!prev.tags && e.tags)) this.nodes.set(e.id, e);
      } else if (e.type === 'way') {
        const prev = this.ways.get(e.id);
        if (!prev || (!prev.geometry && e.geometry) || (!prev.tags && e.tags)) this.ways.set(e.id, { ...prev, ...e });
        // Register geometry coordinates as nodes so nodes can be looked up by id.
        if (e.geometry)
          e.nodes.forEach((nid, i) => {
            const g = e.geometry![i];
            if (g && !this.nodes.has(nid)) this.nodes.set(nid, { type: 'node', id: nid, lat: g.lat, lon: g.lon });
          });
      } else {
        const prev = this.rels.get(e.id);
        if (!prev) this.rels.set(e.id, e);
        else {
          // Keep geometry carried by members if any.
          if (e.members.some((m) => m.geometry) && !prev.members.some((m) => m.geometry)) this.rels.set(e.id, e);
        }
      }
    }
    return this;
  }

  wayLatLon(w: OsmWay): { lat: number; lon: number }[] {
    if (w.geometry && w.geometry.every((g) => g)) return w.geometry as { lat: number; lon: number }[];
    const out: { lat: number; lon: number }[] = [];
    for (const id of w.nodes) {
      const n = this.nodes.get(id);
      if (n) out.push(n);
    }
    return out;
  }

  wayXZ(w: OsmWay, frame: LocalFrame): Vec2[] {
    return this.wayLatLon(w).map((p) => frame.toXZ(p.lat, p.lon));
  }
}

/** Join open ways (lists of node ids + coordinates) into closed rings. */
export function assembleRings(parts: { ids: number[]; pts: Vec2[] }[]): Vec2[][] {
  const rings: Vec2[][] = [];
  const open = parts.map((p) => ({ ids: [...p.ids], pts: [...p.pts] })).filter((p) => p.pts.length >= 2);
  const key = (p: Vec2) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`;
  while (open.length) {
    const cur = open.shift()!;
    let guard = 0;
    while (key(cur.pts[0]) !== key(cur.pts[cur.pts.length - 1]) && guard++ < 10_000) {
      const endK = key(cur.pts[cur.pts.length - 1]);
      let found = false;
      for (let i = 0; i < open.length; i++) {
        const o = open[i];
        if (key(o.pts[0]) === endK) {
          cur.pts.push(...o.pts.slice(1));
          open.splice(i, 1);
          found = true;
          break;
        }
        if (key(o.pts[o.pts.length - 1]) === endK) {
          cur.pts.push(...o.pts.slice(0, -1).reverse());
          open.splice(i, 1);
          found = true;
          break;
        }
      }
      if (!found) break;
    }
    if (key(cur.pts[0]) === key(cur.pts[cur.pts.length - 1]) && cur.pts.length >= 4) rings.push(cur.pts.slice(0, -1));
  }
  return rings;
}

export interface OsmPolygon {
  id: string;
  tags: Tags;
  outer: Vec2[];
  holes: Vec2[][];
}

/** Closed ways and multipolygon relations → polygons in the local frame. */
export function polygonsOf(idx: OsmIndex, frame: LocalFrame, filter: (t: Tags) => boolean): OsmPolygon[] {
  const out: OsmPolygon[] = [];
  const usedAsOuterOfTaggedRel = new Set<number>();
  for (const r of idx.rels.values()) {
    const t = r.tags ?? {};
    if (t.type !== 'multipolygon' && t.type !== 'building') continue;
    if (!filter(t)) continue;
    const outers: { ids: number[]; pts: Vec2[] }[] = [];
    const inners: { ids: number[]; pts: Vec2[] }[] = [];
    for (const m of r.members) {
      if (m.type !== 'way') continue;
      const w = idx.ways.get(m.ref);
      let pts: Vec2[] = [];
      let ids: number[] = [];
      if (w) {
        pts = idx.wayXZ(w, frame);
        ids = w.nodes;
      } else if (m.geometry) {
        pts = m.geometry.filter((g): g is { lat: number; lon: number } => !!g).map((g) => frame.toXZ(g.lat, g.lon));
      }
      if (pts.length < 2) continue;
      (m.role === 'inner' ? inners : outers).push({ ids, pts });
      if (m.role !== 'inner' && w && (!w.tags || Object.keys(w.tags).length === 0)) usedAsOuterOfTaggedRel.add(w.id);
    }
    const oRings = assembleRings(outers);
    const iRings = assembleRings(inners);
    oRings.forEach((o, k) => {
      const holes = iRings.filter((h) => h.length && pointInRing(h[0], o));
      out.push({ id: `r${r.id}${oRings.length > 1 ? '_' + k : ''}`, tags: t, outer: o, holes });
    });
  }
  for (const w of idx.ways.values()) {
    const t = w.tags;
    if (!t || !filter(t)) continue;
    if (w.nodes.length < 4 || w.nodes[0] !== w.nodes[w.nodes.length - 1]) continue;
    const pts = idx.wayXZ(w, frame);
    if (pts.length < 4) continue;
    out.push({ id: `w${w.id}`, tags: t, outer: pts.slice(0, -1), holes: [] });
  }
  return out;
}

export function pointInRing(p: Vec2, ring: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > p[1] !== zj > p[1] && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

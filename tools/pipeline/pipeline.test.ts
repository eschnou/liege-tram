import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../../src/core/contracts.ts';
import { LocalFrame, fromLambert2008, haversine, toLambert2008, toLambert72 } from './geo.ts';
import { ensureCCW, resample, signedAreaCCW } from './geom.ts';
import { OsmIndex } from './osm.ts';
import { curvature3, equaliseSpacing, minRadius, projectS, smoothTrack, spacingProfile, stitchRoute } from './tracks.ts';
import { cumulative } from './geom.ts';

describe('projections', () => {
  // Reference values from the SPW GeometryServer (Utilities/Geometry/GeometryServer/project), 2026-11-12.
  it('Lambert 2008 matches the Walloon geometry service to < 1 mm', () => {
    const [e, n] = toLambert2008(50.6245, 5.5667);
    expect(e).toBeCloseTo(734763.575, 2);
    expect(n).toBeCloseTo(646677.823, 2);
    const [e2, n2] = toLambert2008(50.6455, 5.5735);
    expect(e2).toBeCloseTo(735206.467, 2);
    expect(n2).toBeCloseTo(649021.273, 2);
    const ll = fromLambert2008(e2, n2);
    expect(ll.lat).toBeCloseTo(50.6455, 8);
    expect(ll.lon).toBeCloseTo(5.5735, 8);
  });
  it('Lambert 72 matches the Walloon geometry service to < 1 cm', () => {
    const [x, y] = toLambert72(50.6245, 5.5667);
    expect(Math.abs(x - 234761.795)).toBeLessThan(0.01);
    expect(Math.abs(y - 146667.124)).toBeLessThan(0.01);
  });
  it('local frame: +X east, +Z south, distances consistent with Lambert 2008', () => {
    const f = new LocalFrame(50.6245, 5.5667);
    const [x, z] = f.toXZ(50.6455, 5.5735);
    expect(x).toBeGreaterThan(0); // east
    expect(z).toBeLessThan(0); // north = −Z
    const d = Math.hypot(x, z);
    const [e1, n1] = toLambert2008(50.6245, 5.5667);
    const [e2, n2] = toLambert2008(50.6455, 5.5735);
    // LCC scale factor near 50.6° N is ≈ 0.99993; compare to 0.05 %.
    expect(Math.abs(d - Math.hypot(e2 - e1, n2 - n1)) / d).toBeLessThan(5e-4);
    expect(Math.abs(d - haversine({ lat: 50.6245, lon: 5.5667 }, { lat: 50.6455, lon: 5.5735 })) / d).toBeLessThan(2e-3);
    const back = f.toLatLon(x, z);
    expect(back.lat).toBeCloseTo(50.6455, 8);
    expect(back.lon).toBeCloseTo(5.5735, 8);
  });
  it('ring orientation: CCW seen from above is positive', () => {
    // east, then north (−Z), then west: counter-clockwise on a north-up map.
    const r: Vec2[] = [[0, 0], [10, 0], [10, -10], [0, -10]];
    expect(signedAreaCCW(r)).toBeGreaterThan(0);
    expect(signedAreaCCW(ensureCCW([...r].reverse()))).toBeGreaterThan(0);
  });
});

function fakeIndex(): OsmIndex {
  // Two ways, the second drawn backwards, forming an L with a 90° corner at (lat0+0.001, lon0).
  const lat0 = 50.62;
  const lon0 = 5.57;
  const nodes = [
    { id: 1, lat: lat0, lon: lon0 },
    { id: 2, lat: lat0 + 0.0005, lon: lon0 },
    { id: 3, lat: lat0 + 0.001, lon: lon0 },
    { id: 4, lat: lat0 + 0.001, lon: lon0 + 0.0008 },
    { id: 5, lat: lat0 + 0.001, lon: lon0 + 0.0016 },
  ];
  return new OsmIndex().add({
    elements: [
      ...nodes.map((n) => ({ type: 'node' as const, ...n, tags: n.id === 1 ? { name: 'A' } : n.id === 5 ? { name: 'B' } : undefined })),
      { type: 'way', id: 10, nodes: [1, 2, 3], tags: { railway: 'tram' } },
      { type: 'way', id: 11, nodes: [5, 4, 3], tags: { railway: 'tram' } },
      {
        type: 'relation',
        id: 100,
        tags: { type: 'route' },
        members: [
          { type: 'node', ref: 1, role: 'stop' },
          { type: 'way', ref: 10, role: '' },
          { type: 'way', ref: 11, role: '' },
          { type: 'node', ref: 5, role: 'stop' },
        ],
      },
    ],
  });
}

describe('track stitching and smoothing', () => {
  it('stitches ways in relation order, reversing as needed', () => {
    const idx = fakeIndex();
    const f = new LocalFrame(50.62, 5.57);
    const r = stitchRoute(idx, idx.rels.get(100)!, f);
    expect(r.nodeIds).toEqual([1, 2, 3, 4, 5]);
    expect(r.stops.map((s) => s.name)).toEqual(['A', 'B']);
    expect(r.stops[1].s).toBeCloseTo(r.s[r.s.length - 1], 6);
    expect(r.edgeWay).toEqual([10, 10, 11, 11]);
  });

  it('smoothing removes the kink, keeps the geometry close and yields a tram-like radius', () => {
    const idx = fakeIndex();
    const f = new LocalFrame(50.62, 5.57);
    const r = stitchRoute(idx, idx.rels.get(100)!, f);
    const sm = smoothTrack(r.pts, 4);
    const cum = cumulative(sm);
    // ~1 m spacing
    for (let i = 1; i < sm.length; i++) expect(Math.abs(cum[i] - cum[i - 1] - 1)).toBeLessThan(0.05);
    // a raw 90° corner becomes a curve; with σ = 4 m the minimum radius stays above 4 m (≈ 1.2 σ) and the curve is a right turn
    const mr = minRadius(sm);
    expect(mr.r).toBeGreaterThan(4);
    const k = curvature3(sm, 3);
    expect(k[mr.i]).toBeLessThan(0); // going north then east = right turn = negative curvature
    // corner cut is bounded
    const corner = r.pts[2];
    expect(projectS(sm, cum, corner).d).toBeLessThan(4);
    // straight parts untouched
    expect(projectS(sm, cum, r.pts[0]).d).toBeLessThan(0.05);
  });

  it('curvature of a sampled circle is 1/R with left-turn positive', () => {
    const R = 30;
    // Counter-clockwise seen from above (x = R cos t, z = −R sin t) is a left turn.
    const pts: Vec2[] = Array.from({ length: 60 }, (_, i) => [R * Math.cos(i / R), -R * Math.sin(i / R)]);
    const k = curvature3(pts, 3);
    expect(k[30]).toBeCloseTo(1 / R, 3);
  });

  it('equalises the spacing of jittery parallel tracks', () => {
    const a: Vec2[] = resample([[0, 0], [0, -400]], 1);
    // In-track 3.3 m to the west (left of a northbound track), with ±0.25 m jitter, running south.
    const b: Vec2[] = resample(
      Array.from({ length: 41 }, (_, i) => [-3.3 + (i % 2 ? 0.25 : -0.25), -400 + i * 10] as Vec2),
      1,
    );
    const before = spacingProfile(a, b).lat.slice(50, 350);
    const eq = equaliseSpacing(a, b);
    const after = spacingProfile(eq.a, eq.b).lat.slice(50, 350);
    const spread = (v: number[]) => Math.max(...v) - Math.min(...v);
    expect(before[0]).toBeGreaterThan(0); // b on the left of a
    expect(spread(after)).toBeLessThan(spread(before) * 0.3);
    expect(Math.abs(after.reduce((x, y) => x + y, 0) / after.length - 3.3)).toBeLessThan(0.05);
  });
});

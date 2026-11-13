import { describe, expect, it } from 'vitest';
import type { BuildingData, FacadeSurvey } from '../../../world/schema.ts';
import { FL } from './mesh.ts';
import { EDGE, type Edge, type Prepared } from './prep.ts';
import { wallGrid } from './shell.ts';
import { classify } from './style.ts';

/** A street front of `len` x `height` metres as the renderer would prepare it. */
function front(len: number, height: number, facade?: FacadeSurvey, extra: Partial<BuildingData> = {}): { p: Prepared; e: Edge } {
  const b: BuildingData = {
    id: 'w1', footprint: [[0, 0], [len, 0], [len, 9], [0, 9]], baseY: 0, height, heightSource: 'lidar',
    roof: { shape: 'gabled', height: 3 }, kind: 'yes', trackDist: 12, facade, ...extra,
  };
  const style = classify({ b, height, area: len * 9, frontage: len, partyEdges: 2, routeS: 400, trackDist: 12, block: 0.3, seed: 1234 });
  const e: Edge = { ax: 0, az: 0, bx: len, bz: 0, len, nx: 0, nz: -1, kind: EDGE.FRONT };
  const p = { b, seed: 1234, style, eavesY: height, gStreet: 0, detailed: true, edges: [e] } as unknown as Prepared;
  return { p, e };
}

describe('surveyed street fronts', () => {
  it('divides the measured wall into the observed storeys and bays', () => {
    for (const height of [6.5, 9, 10.4, 13, 17, 24, 38]) {
      for (let n = 0; n <= 12; n++) {
        if (height < 2.6 + n * 2.5) continue; // more storeys than the wall can hold
        for (const bays of [1, 2, 3, 5, 8]) {
          const len = 6.5 + bays;
          const { p, e } = front(len, height, { edge: 0, len, upperFloors: n, bays, groundRatio: 0.34 });
          const g = wallGrid(p, e, 0);
          expect(g.floors, `floors for h=${height} n=${n}`).toBe(n);
          expect(g.nb, `bays for len=${len}`).toBe(bays);
          expect(p.style.winH).toBeGreaterThan(0.5);
          expect(p.style.sillH + p.style.winH).toBeLessThan(p.style.storeyH);
        }
      }
    }
  });

  it('takes family, materials, colours and the ground floor from the survey', () => {
    const { p, e } = front(7, 10, {
      edge: 0, len: 7, family: 'interwar', wall: { material: 'render', colour: '#d0c8b0' }, trim: { material: 'limestone', colour: '#c0b090' },
      frame: '#3a3d40', cornice: { kind: 'none' }, balcony: 'balconnets', dormers: false,
      ground: [{ type: 'shop', w: 3, name: 'Chez Lucien', trade: 'restaurant' }, { type: 'door', w: 1 }],
    });
    const s = p.style;
    expect(s.family).toBe('interwar');
    expect(s.wall.map((c) => Math.round(c * 255))).toEqual([0xd0, 0xc8, 0xb0]);
    expect(s.frameIdx).toBe(2);
    expect(s.cornice).toBe('none');
    expect(s.balcony).toBe('balconnets');
    expect(s.shopGround).toBe(true);
    expect(wallGrid(p, e, 0).flags & FL.SHOPGF).toBeTruthy();
  });

  it('a surveyed front without a shop overrides a shop guessed from map data', () => {
    const { p } = front(7, 10, { edge: 0, len: 7, ground: [{ type: 'window', w: 2 }, { type: 'door', w: 1 }] }, { groundUse: 'shop=clothes', shopName: 'X' });
    expect(p.style.shopGround).toBe(false);
  });

  it('leaves the grammar alone without a survey', () => {
    const a = front(7, 10).p.style, b = front(7, 10).p.style;
    expect(a).toEqual(b);
    expect(a.floors).toBeUndefined();
  });
});

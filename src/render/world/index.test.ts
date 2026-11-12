import { Group, Mesh, BoxGeometry, MeshBasicMaterial } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { availableParts, createWorld } from './index.ts';
import type { WorldBuildContext, WorldFrame, WorldPart } from './types.ts';

const build = {} as WorldBuildContext;
const frame = {} as WorldFrame;

describe('createWorld', () => {
  it('discovers massing and excludes it by default', async () => {
    expect(availableParts()).toContain('massing');
    const w = await createWorld(build, {});
    expect(w.parts.find((p) => p.name === 'massing')).toBeUndefined();
  });

  it('isolates failures at build and update, and counts triangles / draw calls', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    let goodUpdates = 0;
    const good = (): WorldPart => {
      const group = new Group();
      group.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial()));
      return { name: 'good', group, update: () => void goodUpdates++, dispose() {} };
    };
    const bad = (): WorldPart => {
      throw new Error('boom');
    };
    const flaky = (): WorldPart => ({
      name: 'flaky', group: new Group(), update() { throw new Error('update boom'); }, dispose() {},
    });
    const w = await createWorld(build, { parts: [], extraParts: { good, bad, flaky } });
    const by = Object.fromEntries(w.parts.map((p) => [p.name, p]));
    expect(by.bad.status).toBe('failed');
    expect(by.good.triangles).toBe(12);
    expect(by.good.drawCalls).toBe(1);
    w.update(frame);
    w.update(frame);
    expect(by.flaky.status).toBe('disabled');
    expect(by.good.status).toBe('ok');
    expect(goodUpdates).toBe(2);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});

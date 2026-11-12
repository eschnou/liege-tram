/**
 * Load a binary FBX in Node with three's FBXLoader (textures are not loaded: the bake reads the TGA files itself).
 * The loader only needs a DOM for its image loader; a tiny stub makes it create inert texture objects.
 */
import { readFileSync } from 'node:fs';
import type { Group } from 'three';

const g = globalThis as Record<string, unknown>;
if (!g.document) {
  const el = () => ({ addEventListener() {}, removeEventListener() {}, setAttribute() {}, style: {} });
  g.document = { createElementNS: el, createElement: el };
}
if (!g.self) g.self = globalThis;
if (!g.window) g.window = globalThis;

const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js');

const quiet = console.warn;
export function loadFbx(file: string): Group {
  const buf = readFileSync(file);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  console.warn = () => {};
  try {
    return new FBXLoader().parse(ab, '') as Group;
  } finally {
    console.warn = quiet;
  }
}

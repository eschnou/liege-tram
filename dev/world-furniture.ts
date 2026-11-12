/**
 * Furniture part sandbox (street lighting + street furniture).
 * e.g. dev/world-furniture.html?massing=1&view=cab&s=1300&time=17.2&day=320   (?parts=furniture,ground once it exists)
 */
import { createWorldSandbox } from '../src/render/world/harness.ts';

void createWorldSandbox({ parts: ['furniture'] });

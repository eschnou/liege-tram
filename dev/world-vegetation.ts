/** Vegetation part sandbox. e.g. dev/world-vegetation.html?massing=1&view=cab&s=1400&day=172&time=12 (hooks: window.world, window.vegetation) */
import { createWorldSandbox } from '../src/render/world/harness.ts';

void createWorldSandbox({ parts: ['vegetation'] });

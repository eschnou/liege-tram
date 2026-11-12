// Track part sandbox: dev/world-track.html?massing=1&view=cab&s=1400&time=15 — hooks: window.world, window.trackDebug
import { createWorldSandbox } from '../src/render/world/harness.ts';

void createWorldSandbox({ parts: ['track'] });

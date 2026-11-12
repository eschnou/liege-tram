// Buildings sandbox: dev/world-buildings.html?massing=1&view=cab&s=2300&time=15 (see src/render/world/harness.ts)
import { createWorldSandbox } from '../src/render/world/harness.ts';
const sb = await createWorldSandbox({ parts: ['buildings'] });
// with ?massing=1 keep its ground and lines but hide its grey building blocks
sb.scene.getObjectByName('massing')?.getObjectByName('buildings')?.removeFromParent();

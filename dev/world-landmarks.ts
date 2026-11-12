// Landmarks sandbox: dev/world-landmarks.html?parts=landmarks,buildings,track,stations,ground,vegetation&view=cab&s=203 (see src/render/world/harness.ts)
import { createWorldSandbox } from '../src/render/world/harness.ts';
const sb = await createWorldSandbox({ parts: ['landmarks'] });
// with ?massing=1 keep the context but hide the grey blocks of the buildings this part replaces
(globalThis as Record<string, unknown>).landmarks = sb.scene.getObjectByName('landmarks');

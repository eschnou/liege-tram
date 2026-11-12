// Ground part sandbox. e.g. dev/world-ground.html?massing=1&view=cab&s=1300&time=15  (see src/render/world/harness.ts)
import { createWorldSandbox } from '../src/render/world/harness.ts';

const sb = await createWorldSandbox({ parts: ['ground'] });
// with ?massing=1 keep only the context buildings / stations: its own flat ground and line overlays would fight ours
for (const p of sb.world.parts) if (p.name === 'massing') for (const n of ['ground', 'road and area lines']) { const o = p.part?.group.getObjectByName(n); if (o) o.visible = false; }

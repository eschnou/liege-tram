// City life sandbox: vehicles, pedestrians, other trams, passengers. e.g. dev/world-life.html?view=cab&s=2300&time=17.5
// Whole street: ?parts=life,ground,track,stations,buildings,furniture,vegetation   Debug: window.lifeRender.stats()
import { createWorldSandbox } from '../src/render/world/harness.ts';

void createWorldSandbox({ parts: ['life'] });

/**
 * Stations sandbox. e.g. dev/world-stations.html?massing=1&view=walk&s=203.2&hold=1&time=15
 * Stop positions (main-out stopS): Guillemins 203.2, Petit Paradis 549.7, Blonden 919.0, Charlemagne 1558.8,
 * Pont d'Avroy 2007.2, Sauvenière 2361.3, Opéra 2844.0, Saint-Lambert 3129.9.
 */
import { createWorldSandbox } from '../src/render/world/harness.ts';
import stations from '../src/render/world/stations/index.ts';

void createWorldSandbox({ parts: [], extraParts: [stations] }).then((sb) => {
  // the massing part draws its own magenta platforms: hide them, ours are the real ones
  sb.world.group.traverse((o) => {
    if ((o as { isMesh?: boolean }).isMesh && o.name === 'stations') o.visible = false;
  });
});

/**
 * Landing page (index.html without parameters): instant, no three.js and no world data until the visitor clicks
 * « Démarrer » — the simulator (src/app/main.ts) is a separate chunk loaded by dynamic import at that moment; that click
 * is also the user gesture that lets the simulator's audio start.
 *
 * Direct entry (automation, links): any URL parameter (e.g. `?play=1`, `?q=high`, `?direct=1`) skips the landing page
 * and boots the simulator at once, as before. The pause menu's « Quitter » comes back here (index.html, no parameters).
 */
import '../brand/brand.css';
import './landing.css';
import { renderLanding } from './landing.ts';

async function startSimulator(): Promise<void> {
  const { boot } = await import('../app/main.ts');
  await boot();
}

const direct = location.search.length > 1;
if (direct) {
  document.getElementById('landing')?.remove();
  void startSimulator();
} else {
  renderLanding(document.getElementById('landing')!, {
    onStart: async () => {
      await startSimulator();
    },
  });
}

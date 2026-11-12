/**
 * The simulator's boot (loaded on demand by the landing page, src/landing/main.ts, or directly with URL parameters).
 * Boot sequence and failure screens; the game itself is in game.ts. URL parameters: see settings.ts.
 */
import { createGame } from './game.ts';
import { DEFAULTS, loadSettings, urlOptions } from './settings.ts';
import { createLoadingScreen, showFatal } from './screens.ts';
import { ErrorReporter } from './debug.ts';

export async function boot(): Promise<void> {
  const root = document.getElementById('app') ?? document.body;
  const errors = new ErrorReporter(root);
  const loading = createLoadingScreen(root);
  const url = urlOptions();
  const settings = loadSettings();
  void DEFAULTS;
  try {
    const game = await createGame({ root, url, settings, errors, loading });
    game.start();
  } catch (e) {
    console.error('[app] start-up failed', e);
    loading.done();
    const webgl = /WebGL/i.test(String(e));
    showFatal(
      root,
      webgl ? 'Carte graphique non prise en charge' : 'Le simulateur n’a pas pu démarrer',
      webgl
        ? 'Ce simulateur a besoin de WebGL 2 (Chrome, Edge, Firefox ou Safari récents, accélération matérielle activée).'
        : 'Une erreur est survenue pendant le chargement. Les détails ci-dessous aident au diagnostic.',
      e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e),
    );
  }
}


/**
 * Teaser shot list: what capture.ts renders, shot by shot. Times are seconds of the shot (frame = t × 30).
 * Camera frames (src/app/capture.ts): 'tram' = [along, left, up] from the player's nose, following the track;
 * 'track' = the same at a fixed arc length s of main-out; 'world' = metres (+X east, +Y up, +Z south).
 * Every shot runs in ride mode (autopilot) on the 'high' tier, 1920×1080, post-processing on, dynamic resolution off.
 */
import type { CamPath, LookKey } from '../../src/app/capture.ts';

export interface Shot {
  id: string;
  /** Rolled seconds (the edit takes its cut from inside, see edit.py). */
  dur: number;
  /** URL parameters on top of q=high&dynres=0&mute=1&play=1&mode=ride (time, weather, day, start, cam…). */
  query: Record<string, string | number>;
  /** JS run once in the page after load (teleport, AI tram placement…), before the warm-up. */
  setup?: string;
  /** Warm-up frames before the roll (default 90). */
  warm?: number;
  /** JS at a given warm-up frame (e.g. release the departure so that the tram leaves just after the roll). */
  warmActions?: { f: number; js: string }[];
  /** JS run right before the roll (after the warm-up). */
  preroll?: string;
  path?: CamPath;
  look?: LookKey[];
  /** JS expression printed at rehearsal stills (default T.probe()). */
  probe?: string;
  /** Capture the page (DOM HUD included) instead of the canvas; the HUD is presented in this mode (default 'drive'). */
  hud?: boolean;
  hudMode?: 'drive' | 'ride';
  /** Record the simulator's audio inputs per frame (work/frames/<id>/audio.json) for render-audio.ts. */
  audio?: boolean;
  /** JS at a given rolled frame (run before that frame is stepped). */
  actions?: { f: number; js: string }[];
}

/** Page-side helpers (window.T), injected by capture.ts after load. */
export const HELPERS = `(() => {
  const app = window.app;
  window.T = {
    probe() {
      const st = app.sim.player.state, lv = app.sim.line.view, e = app.env.state;
      return { s: +st.s.toFixed(1), v: +(st.v * 3.6).toFixed(1), doors: st.doorsRight.phase, panto: +st.pantograph.toFixed(2), src: st.powerSource,
        next: lv.hasNextStop ? lv.nextStop.name + ' ' + lv.nextStop.distance.toFixed(0) : '-', phase: lv.phase, tod: +e.timeOfDay.toFixed(3),
        lamps: e.streetLights, day: +e.daylight.toFixed(2), expo: +app.sky.stats.exposure.toFixed(2),
        ai: app.sim.trams.filter((t) => t.role === 'ai').map((t) => (t.hidden ? 'hidden' : +t.tram.state.s.toFixed(0) + '@' + (t.tram.state.v * 3.6).toFixed(0))),
        peds: app.life ? app.life.pedestrians.count : 0, veh: app.life ? app.life.vehicles.count : 0 };
    },
    /** Put AI tram i (on main-in) at arc length s, speed v m/s. */
    ai(i, s, v = 0) {
      const tr = app.sim.trams.filter((t) => t.role === 'ai')[i];
      tr.hidden = false;
      tr.tram.reset(s, true);
      tr.driver.reset();
      tr.line.reset();
      tr.prevS = tr.tram.state.s;
      app.sim.signals.syncTram(tr.id);
      if (v > 0) tr.tram.setSpeed(v);
      return tr.tram.state.s;
    },
    /** Debug: AI tram i's middle module position and render visibility, next to the player's nose. */
    aiInfo(i) {
      const tr = app.sim.trams.filter((t) => t.role === 'ai')[i];
      const m = tr.tram.state.modules[Math.floor(tr.tram.state.modules.length / 2)];
      let vis = null;
      app.scene.traverse((o) => { if (o.name === 'ai-tram ' + tr.id) vis = o.visible; });
      const p = app.sim.player.state.modules[0];
      return { id: tr.id, track: tr.trackId, s: +tr.tram.state.s.toFixed(1), mid: m ? m.pos.map((x) => +x.toFixed(1)) : null, vis, player: p ? p.pos.map((x) => +x.toFixed(1)) : null, n: tr.tram.state.modules.length };
    },
    /** Hide AI tram i (out of the picture). */
    aiHide(i) {
      const tr = app.sim.trams.filter((t) => t.role === 'ai')[i];
      tr.tram.reset(5, true);
      tr.hidden = true;
    },
    /**
     * HUD shots: hide the coaching hint and camera notices, and run the page's long timers (toasts) and CSS animations
     * on the frame clock (T.tickHud() after each stepped frame) so that they last as long on film as in the game.
     */
    hudPrep() {
      const st = document.createElement('style');
      st.textContent = '.app-hint, .app-notice { display: none !important; }';
      document.head.append(st);
      const real = window.setTimeout.bind(window), realClear = window.clearTimeout.bind(window);
      const q = new Map();
      let next = 1e7;
      T.hudFrame = 0;
      window.setTimeout = (fn, ms = 0, ...a) => {
        if (!(ms >= 100)) return real(fn, ms, ...a);
        const k = next++;
        q.set(k, { due: T.hudFrame + Math.round((ms / 1000) * 30), fn, a });
        return k;
      };
      window.clearTimeout = (k) => { if (q.has(k)) q.delete(k); else realClear(k); };
      const t0 = new WeakMap();
      T.tickHud = () => {
        T.hudFrame++;
        for (const [k, t] of [...q]) if (t.due <= T.hudFrame) { q.delete(k); t.fn(...t.a); }
        for (const an of document.getAnimations()) {
          if (!t0.has(an)) { t0.set(an, T.hudFrame); an.pause(); }
          an.currentTime = ((T.hudFrame - t0.get(an)) * 1000) / 30;
        }
        return T.hudFrame;
      };
      return true;
    },
    /** End the passenger exchange and waive the timetable at this stop (the autopilot then closes and leaves). */
    depart() { app.sim.line.forceDeparture(); },
  };
  return true;
})()`;

const tour: [number, number, number] = [229.6, 32, -171.6];

export const SHOTS: Shot[] = [
  {
    // GAMEPLAY 1: the cab exactly as the player sees it, with the game's HUD in its driving state: leaving Guillemins
    id: 'g1-cab-depart',
    dur: 7,
    query: { time: 8.5, weather: 'clear', start: 0, cam: 'cab' },
    warm: 720,
    warmActions: [{ f: 530, js: 'T.depart()' }],
    hud: true,
    audio: true,
  },
  {
    // GAMEPLAY 2: Boulevard d'Avroy at 47 km/h, an oncoming tram crosses (AI tram placed on main-in to meet here)
    id: 'g2-cab-meet',
    dur: 6,
    query: { time: 12.5, weather: 'partlyCloudy', cam: 'cab' },
    setup: 'window.app.teleport(1262, 11); T.ai(0, 1925, 12.5)',
    warm: 90,
    hud: true,
    audio: true,
  },
  {
    // GAMEPLAY 3: braking onto the Charlemagne stop marker ("À l'arrêt, sur le repère"), doors released
    id: 'g3-cab-arrive',
    dur: 9,
    query: { time: 16.5, weather: 'clear', cam: 'cab' },
    setup: 'window.app.teleport(1500, 8)',
    warm: 180,
    hud: true,
    audio: true,
  },
  {
    // cold open: dawn on the grass track of Boulevard d'Avroy, lens between the rails, the tram's lights coming
    id: 's01-dawn-rails',
    audio: true,
    dur: 5.5,
    query: { time: 5.05, weather: 'clear' },
    setup: 'window.app.teleport(1190, 11)',
    warm: 120,
    path: { frame: 'tram', ease: 'out', keys: [
      { t: 0, pos: [36, 0.4, 0.42], target: [0, 0, 2.2], fov: 32 },
      { t: 7, pos: [21, 0.3, 0.55], target: [0, 0, 2.3], fov: 34 },
    ] },
  },
  {
    // the Calatrava vault, the tram at its stop: slow lateral drift
    id: 's02-guillemins-vault',
    dur: 6.5,
    query: { time: 8.5, weather: 'clear', start: 0 },
    warm: 150,
    path: { frame: 'track', s: 203, ease: 'inOut', keys: [
      { t: 0, pos: [36, -19, 4.5], target: [-45, 26, 6], fov: 44 },
      { t: 7, pos: [30, -27, 5.5], target: [-45, 26, 6], fov: 44 },
    ] },
  },
  {
    // Guillemins platform: warning beeps, doors close, gong, the tram leaves (departure gate forced, the exchange is over)
    id: 's03-guillemins-doors',
    dur: 8,
    query: { time: 8.5, weather: 'clear', start: 0 },
    warm: 400,
    preroll: 'T.depart()',
    path: { frame: 'track', s: 203, ease: 'inOut', keys: [
      { t: 0, pos: [-9, -3.3, 1.8], target: [-26, -0.8, 1.4], fov: 42 },
      { t: 8, pos: [-6.5, -3.0, 1.75], target: [-24, -0.6, 1.5], fov: 42 },
    ] },
  },
  {
    // (v1 only, not in v2) driver's cab: master controller and displays, then up to the road as the tram pulls out of Guillemins
    id: 's04-cab-depart',
    dur: 6,
    query: { time: 8.5, weather: 'clear', start: 0, cam: 'cab' },
    warm: 720,
    warmActions: [{ f: 530, js: 'T.depart()' }],
    look: [
      { t: 0, yaw: -24, pitch: -27, zoom: 0.9 },
      { t: 2.2, yaw: -20, pitch: -22, zoom: 0.92 },
      { t: 5.5, yaw: -2, pitch: -6, zoom: 1 },
      { t: 7, yaw: 0, pitch: -5, zoom: 1 },
    ],
  },
  {
    // LANDMARK Tour Paradis (Tour des Finances) in evening light: crane up from the tram arriving at Petit Paradis
    id: 's05-tour-paradis',
    dur: 6,
    query: { time: 17.8, weather: 'clear' },
    setup: 'window.app.teleport(470, 8)',
    warm: 60,
    path: { frame: 'track', s: 560, targetFrame: 'world', ease: 'inOut', keys: [
      { t: 0, pos: [0, 9.5, 1.1], target: [229.6, 22, -171.6], fov: 52 },
      { t: 6, pos: [2, 9, 6.5], target: tour, fov: 52 },
    ] },
  },
  {
    // the wire begins: the pantograph rises (battery before, line voltage after)
    id: 's06-pantograph',
    audio: true,
    dur: 6,
    query: { time: 9.6, weather: 'clear' },
    setup: 'window.app.teleport(817, 7)',
    warm: 60,
    path: { frame: 'tram', ease: 'inOut', keys: [
      { t: 0, pos: [-5.5, 2.4, 4.7], target: [-11.5, -0.3, 4.9], fov: 42 },
      { t: 7, pos: [-7.0, 2.6, 4.6], target: [-11.8, -0.3, 5.1], fov: 42 },
    ] },
  },
  {
    // drone over Boulevard d'Avroy: grass track, overhead wires, mature trees
    id: 's07-avroy-drone',
    dur: 5,
    query: { time: 11, weather: 'partlyCloudy' },
    setup: 'window.app.teleport(1262, 11)',
    warm: 90,
    path: { frame: 'tram', ease: 'inOut', keys: [
      { t: 0, pos: [-62, 28, 42], target: [50, -4, 0], fov: 50 },
      { t: 7, pos: [-72, 32, 54], target: [70, -4, 0], fov: 50 },
    ] },
  },
  {
    // low fly-by on the grass track (the oncoming-tram pass is not drawn in this build: see storyboard.md, bugs)
    id: 's08-flyby',
    audio: true,
    dur: 6,
    query: { time: 12.5, weather: 'partlyCloudy' },
    setup: 'window.app.teleport(1300, 11)',
    warm: 90,
    path: { frame: 'track', s: 1385, targetFrame: 'tram', ease: 'linear', keys: [
      { t: 0, pos: [0, -3.4, 0.7], target: [-6, 0, 1.9], fov: 38 },
      { t: 7, pos: [1, -3.6, 0.8], target: [-14, 0, 1.9], fov: 46 },
    ] },
  },
  {
    // signalised junction, close: cars with drivers wait while the tram crosses (rebuilt vehicles)
    id: 's09-junction',
    dur: 7,
    query: { time: 14, weather: 'clear' },
    setup: 'window.app.teleport(1760, 10)',
    warm: 240,
    audio: true,
    path: { frame: 'track', s: 1856, targetFrame: 'tram', ease: 'inOut', keys: [
      { t: 0, pos: [12, -17, 1.75], target: [-8, 0, 1.6], fov: 46 },
      { t: 7, pos: [11, -17.5, 1.7], target: [-14, 0, 1.6], fov: 46 },
    ] },
  },
  {
    // Charlemagne: doors open, passengers board, close on the platform
    id: 's10-charlemagne-boarding',
    audio: true,
    dur: 5,
    query: { time: 16.5, weather: 'clear' },
    setup: 'window.app.teleport(1500, 8)',
    warm: 390,
    path: { frame: 'track', s: 1559, ease: 'inOut', keys: [
      { t: 0, pos: [-14, -3.6, 1.7], target: [-26, -0.6, 1.4], fov: 40 },
      { t: 8, pos: [-11.5, -3.4, 1.65], target: [-26, -0.6, 1.4], fov: 40 },
    ] },
  },
  {
    // dusk at Pont d'Avroy, street level: time-lapse (x180), the lamps come on as the tram pulls into the stop
    id: 's11-dusk-lamps',
    dur: 6,
    query: { time: 22.08, weather: 'clear' },
    setup: 'window.app.teleport(1925, 8)',
    warm: 90,
    preroll: 'window.app.env.timeScale = 180',
    path: { frame: 'track', s: 2030, targetFrame: 'tram', ease: 'inOut', keys: [
      { t: 0, pos: [0, -6.5, 1.8], target: [-14, 0, 2.2], fov: 46 },
      { t: 6, pos: [-2, -6.8, 1.8], target: [-12, 0, 2.2], fov: 46 },
    ] },
  },
  {
    // night on Boulevard de la Sauvenière: lit windows, lamps, the tram's glow
    id: 's12-night-sauveniere',
    dur: 4,
    query: { time: 23.2, weather: 'clear' },
    setup: 'window.app.teleport(2235, 9)',
    warm: 90,
    path: { frame: 'track', s: 2300, targetFrame: 'tram', ease: 'inOut', keys: [
      { t: 0, pos: [0, 11, 4.6], target: [-12, 0, 1.6], fov: 46 },
      { t: 7, pos: [-3, 12, 4.0], target: [-18, 0, 1.6], fov: 50 },
    ] },
  },
  {
    // rain at night through the windscreen, the wiper sweeping
    id: 's13-rain-cab',
    audio: true,
    dur: 4,
    query: { time: 23, weather: 'rain', cam: 'cab' },
    setup: 'window.app.teleport(1620, 9)',
    warm: 150,
    look: [{ t: 0, yaw: 0, pitch: 2, zoom: 0.95 }, { t: 6, yaw: 3, pitch: 1, zoom: 0.92 }],
  },
  {
    // snow at the Opéra stop: the tram pulls in past people waiting on the platform
    id: 's14-snow',
    dur: 4.5,
    query: { time: 11, weather: 'snow' },
    setup: 'window.app.env.setSnowCover(0.9); window.app.teleport(2785, 7)',
    warm: 90,
    path: { frame: 'track', s: 2822, targetFrame: 'tram', ease: 'inOut', keys: [
      { t: 0, pos: [0, 6, 1.7], target: [-8, 0, 2.0], fov: 48 },
      { t: 4.5, pos: [-1, 6.4, 1.7], target: [-10, 0, 2.0], fov: 48 },
    ] },
  },
  {
    // autumn colours
    id: 's15-autumn',
    dur: 4,
    query: { time: 15.5, weather: 'clear', day: 296 },
    setup: 'window.app.teleport(1225, 9)',
    warm: 120,
    path: { frame: 'tram', ease: 'inOut', keys: [
      { t: 0, pos: [-42, 7, 9], target: [-8, 0, 1.8], fov: 45 },
      { t: 6, pos: [-38, 6, 8.6], target: [-6, 0, 1.8], fov: 45 },
    ] },
  },
  {
    // arrival at Place Saint-Lambert (terminus), evening light
    id: 's16-saint-lambert',
    audio: true,
    dur: 8,
    query: { time: 20.5, weather: 'clear' },
    setup: 'window.app.teleport(3088, 4)',
    warm: 60,
    path: { frame: 'track', s: 3130, ease: 'inOut', keys: [
      { t: 0, pos: [12, -4.2, 2.3], target: [-34, -0.2, 2.0], fov: 26 },
      { t: 8, pos: [10, -4.4, 2.1], target: [-14, -0.2, 1.9], fov: 30 },
    ] },
  },
  {
    // finale under the end card: Guillemins at sunset, the tram at its stop, slow pull-back and rise
    id: 's17-finale-drone',
    dur: 6.5,
    query: { time: 21.25, weather: 'partlyCloudy', start: 0 },
    warm: 150,
    path: { frame: 'track', s: 203, ease: 'out', keys: [
      { t: 0, pos: [30, -16, 3.5], target: [-45, 26, 6], fov: 44 },
      { t: 6.5, pos: [46, -27, 9], target: [-45, 26, 4], fov: 46 },
    ] },
  },
  {
    // (captured, not used in v2: the canopy reads only as a sliver at the frame edge) Guillemins along the canopy, platform level
    id: 'l1-gare-canopy',
    dur: 5.5,
    query: { time: 18, weather: 'clear', start: 0 },
    warm: 150,
    path: { frame: 'world', ease: 'inOut', keys: [
      { t: 0, pos: [-30, 1.75, 42], target: [-40, 22, 200], fov: 60 },
      { t: 5.5, pos: [-30, 2.0, 55], target: [-42, 24, 200], fov: 58 },
    ] },
  },
  {
    // LANDMARK Opéra Royal de Wallonie, morning light on the portico, slow push-in
    id: 'l3-opera',
    dur: 5.5,
    query: { time: 10, weather: 'clear' },
    setup: 'window.app.teleport(2815, 4)',
    warm: 90,
    path: { frame: 'world', ease: 'inOut', keys: [
      { t: 0, pos: [180, 1.8, -2087], target: [105, 14, -2028], fov: 50 },
      { t: 5.5, pos: [168, 2.2, -2077], target: [105, 15, -2027], fov: 50 },
    ] },
  },
];

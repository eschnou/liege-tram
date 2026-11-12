import './base.css';
import './menu.css';
import type { QualityTier, WeatherKind } from '../core/contracts.ts';
import { h, html } from './dom.ts';
import { WEATHER_FR, WEATHER_ORDER } from './format.ts';
import { ICON } from './icons.ts';
import { BRAND, wordmarkHTML } from '../brand/brand.ts';
import type { Menu, MenuCallbacks, MenuScreen, MenuSettings } from './types.ts';

const WEATHER_ICON: Record<WeatherKind, keyof typeof ICON> = {
  clear: 'sun', partlyCloudy: 'partlyCloudy', overcast: 'overcast', drizzle: 'drizzle', rain: 'rain', storm: 'storm', fog: 'fog', snow: 'snow',
};

const QUALITY: { id: QualityTier; label: string; hint: string }[] = [
  { id: 'quest', label: 'Casque', hint: 'Budget Meta Quest' },
  { id: 'low', label: 'Basse', hint: 'Ordinateurs modestes' },
  { id: 'medium', label: 'Moyenne', hint: 'Équilibrée' },
  { id: 'high', label: 'Élevée', hint: 'Recommandée' },
  { id: 'ultra', label: 'Ultra', hint: 'Puces récentes' },
];

const TIME_PRESETS = [
  { label: 'Aube', t: 7 },
  { label: 'Midi', t: 12.5 },
  { label: 'Crépuscule', t: 19 },
  { label: 'Nuit', t: 23.5 },
];

const MODES = [
  { id: 'drive' as const, label: 'Conduite', hint: 'Vous pilotez le tram.' },
  { id: 'ride' as const, label: 'Balade automatique', hint: 'Le tram roule seul, vous regardez.' },
];

export const DEFAULT_SETTINGS: MenuSettings = {
  mode: 'drive',
  timeOfDay: 12.5,
  weather: 'clear',
  quality: 'high',
  volume: 0.8,
  assists: { autoDeadman: false, autoStart: true, autoPantograph: true, simplifiedDoors: false },
  bloom: 1,
};

const BLOOM_LEVELS = [
  { id: '0', label: 'Aucun' },
  { id: '0.5', label: 'Discret' },
  { id: '1', label: 'Normal' },
  { id: '1.5', label: 'Fort' },
];

const hhmm = (t: number) => {
  const m = Math.round(t * 60) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')} h ${String(m % 60).padStart(2, '0')}`;
};

function segmented<T extends string>(opts: { id: T; label: string }[], onPick: (id: T) => void, cls = '') {
  const el = h('div', `mn-seg ${cls}`);
  el.setAttribute('role', 'radiogroup');
  const btns = new Map<T, HTMLButtonElement>();
  for (const o of opts) {
    const b = h('button', 'mn-seg-btn', o.label);
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.addEventListener('click', () => onPick(o.id));
    btns.set(o.id, b);
    el.append(b);
  }
  return {
    el,
    set(id: T | null) {
      for (const [k, b] of btns) {
        b.classList.toggle('on', k === id);
        b.setAttribute('aria-checked', String(k === id));
      }
    },
  };
}

export function createMenu(root: HTMLElement, cb: MenuCallbacks): Menu {
  const s: MenuSettings = { ...DEFAULT_SETTINGS, assists: { ...DEFAULT_SETTINGS.assists } };
  let screen: MenuScreen = 'title';
  let visible = false;
  let vrAvailable = false;

  const fire = (k: keyof MenuSettings) => cb.onChange({ ...s, assists: { ...s.assists } }, k);

  // ── controls ──
  const mode = segmented(MODES, (id) => { s.mode = id; sync(); fire('mode'); }, 'big');
  const modeHint = h('p', 'mn-hint');

  const timeLabel = h('span', 'mn-val');
  const timeSlider = h('input', 'mn-range');
  timeSlider.type = 'range';
  timeSlider.min = '0';
  timeSlider.max = '24';
  timeSlider.step = '0.25';
  timeSlider.setAttribute('aria-label', 'Heure de la journée');
  timeSlider.addEventListener('input', () => { s.timeOfDay = Number(timeSlider.value) % 24; sync(); fire('timeOfDay'); });
  const presets = segmented(TIME_PRESETS.map((p) => ({ id: String(p.t), label: p.label })), (id) => { s.timeOfDay = Number(id); sync(); fire('timeOfDay'); });

  const weatherGrid = h('div', 'mn-weather');
  const weatherBtns = new Map<WeatherKind, HTMLButtonElement>();
  for (const w of WEATHER_ORDER) {
    const b = h('button', 'mn-wx');
    b.type = 'button';
    b.innerHTML = `${ICON[WEATHER_ICON[w]]}<span>${WEATHER_FR[w]}</span>`;
    b.addEventListener('click', () => { s.weather = w; sync(); fire('weather'); });
    weatherBtns.set(w, b);
    weatherGrid.append(b);
  }

  const quality = segmented(QUALITY.map((q) => ({ id: q.id, label: q.label })), (id) => { s.quality = id; sync(); fire('quality'); });
  const qualityHint = h('p', 'mn-hint');

  const bloomSeg = segmented(BLOOM_LEVELS, (id) => { s.bloom = Number(id); sync(); fire('bloom'); });
  const bloomHint = h('p', 'mn-hint', 'Halo autour des lampadaires et des phares, la nuit uniquement.');

  const volLabel = h('span', 'mn-val');
  const volSlider = h('input', 'mn-range');
  volSlider.type = 'range';
  volSlider.min = '0';
  volSlider.max = '100';
  volSlider.step = '1';
  volSlider.setAttribute('aria-label', 'Volume');
  volSlider.addEventListener('input', () => { s.volume = Number(volSlider.value) / 100; sync(); fire('volume'); });

  const assistDefs: { key: keyof MenuSettings['assists']; label: string; hint: string }[] = [
    { key: 'autoDeadman', label: 'Veille automatique', hint: 'Plus besoin de maintenir la touche de veille.' },
    { key: 'autoStart', label: 'Démarrage automatique', hint: 'Pantographe levé (sous caténaire) et inverseur en avant dès le départ.' },
    { key: 'autoPantograph', label: 'Pantographe automatique', hint: 'Levé sous caténaire, baissé sur les sections sans caténaire (marche sur batterie).' },
    { key: 'simplifiedDoors', label: 'Portes simplifiées', hint: 'Une seule touche libère ou ferme les deux côtés.' },
  ];
  const assistInputs = new Map<string, HTMLInputElement>();
  const assistList = h('div', 'mn-toggles');
  for (const a of assistDefs) {
    const label = html<HTMLLabelElement>(`<label class="mn-toggle"><input type="checkbox"><span class="sw"></span><span class="tx"><b>${a.label}</b><small>${a.hint}</small></span></label>`);
    const input = label.querySelector('input')!;
    input.addEventListener('change', () => { s.assists[a.key] = input.checked; fire('assists'); });
    assistInputs.set(a.key, input);
    assistList.append(label);
  }

  // ── departure stop ──
  let stops: { name: string; disabled?: boolean }[] = [];
  let stopSel = 0;
  const stopGrid = h('div', 'mn-stops');
  stopGrid.setAttribute('role', 'radiogroup');
  stopGrid.setAttribute('aria-label', 'Arrêt de départ');
  const stopBtns: HTMLButtonElement[] = [];
  function paintStops() {
    stopGrid.textContent = '';
    stopBtns.length = 0;
    stops.forEach((st, i) => {
      const b = h('button', 'mn-stop');
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.innerHTML = `<i>${i + 1}</i><span></span>`;
      b.querySelector('span')!.textContent = st.name;
      b.disabled = !!st.disabled;
      if (st.disabled) b.title = 'Terminus du tronçon';
      b.addEventListener('click', () => {
        if (st.disabled) return;
        stopSel = i;
        syncStops();
        cb.onStartStop?.(i);
      });
      stopBtns.push(b);
      stopGrid.append(b);
    });
    syncStops();
  }
  function syncStops() {
    stopBtns.forEach((b, i) => {
      b.classList.toggle('on', i === stopSel);
      b.setAttribute('aria-checked', String(i === stopSel));
    });
    const name = stops[stopSel]?.name;
    restart.innerHTML = `${ICON.restart}<span>${name ? 'Recommencer à ' : 'Recommencer à la gare'}</span>`;
    if (name) restart.querySelector('span')!.textContent = `Recommencer à ${name}`;
  }
  const stopSection = h('section', 'mn-sec', [h('h3', 'lt-cap', 'Départ'), stopGrid]);
  stopSection.hidden = true;

  const section = (title: string, ...kids: (Node | string)[]) => h('section', 'mn-sec', [h('h3', 'lt-cap', title), ...kids]);
  const row = (...kids: Node[]) => h('div', 'mn-row', kids);

  const grid = h('div', 'mn-grid', [
    h('div', 'mn-col', [
      section('Mode', mode.el, modeHint),
      section('Heure de la journée', row(h('span', 'mn-grow'), timeLabel), timeSlider, presets.el),
      section('Météo', weatherGrid),
    ]),
    h('div', 'mn-col', [
      stopSection,
      section('Qualité graphique', quality.el, qualityHint),
      section('Halo des lumières', bloomSeg.el, bloomHint),
      section('Volume', row(h('span', 'mn-grow'), volLabel), volSlider),
      section('Assistances', assistList),
    ]),
  ]);

  // ── header / footer ──
  const title = h('h1', 'mn-title');
  const sub = h('p', 'mn-sub');
  const badge = h('div', 'mn-badge', 'T1');

  const primary = h('button', 'mn-btn primary');
  primary.type = 'button';
  const restart = h('button', 'mn-btn');
  restart.type = 'button';
  restart.innerHTML = `${ICON.restart}<span>Recommencer à la gare</span>`;
  const quit = h('button', 'mn-btn quit');
  quit.type = 'button';
  quit.innerHTML = `<span>Quitter</span>`;
  quit.addEventListener('click', () => cb.onQuit?.());
  const vr = h('button', 'mn-btn vr');
  vr.type = 'button';
  const resume = () => (screen === 'title' ? cb.onStart({ ...s, assists: { ...s.assists } }) : cb.onResume());
  primary.addEventListener('click', resume);
  restart.addEventListener('click', () => cb.onRestart());
  vr.addEventListener('click', () => vrAvailable && cb.onVR?.());

  const foot = h('footer', 'mn-foot', [quit, vr, h('span', 'mn-grow'), restart, primary]);
  const brandEl = h('div', 'mn-brand');
  brandEl.innerHTML = wordmarkHTML({ size: 'md', badge: true });
  const card = h('div', 'mn-card', [brandEl, h('header', 'mn-head', [badge, h('div', '', [title, sub])]), grid, foot]);
  const wrap = h('div', 'lt-menu lt-ui', [card]);
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-modal', 'true');
  root.append(wrap);

  function sync() {
    mode.set(s.mode);
    modeHint.textContent = MODES.find((m) => m.id === s.mode)!.hint;
    timeSlider.value = String(s.timeOfDay);
    timeSlider.style.setProperty('--fill', `${(s.timeOfDay / 24) * 100}%`);
    timeLabel.textContent = hhmm(s.timeOfDay);
    const near = TIME_PRESETS.find((p) => Math.abs(p.t - s.timeOfDay) < 0.26);
    presets.set(near ? String(near.t) : null);
    for (const [k, b] of weatherBtns) {
      b.classList.toggle('on', k === s.weather);
      b.setAttribute('aria-pressed', String(k === s.weather));
    }
    quality.set(s.quality);
    qualityHint.textContent = QUALITY.find((q) => q.id === s.quality)!.hint;
    volSlider.value = String(Math.round(s.volume * 100));
    volSlider.style.setProperty('--fill', `${s.volume * 100}%`);
    volLabel.textContent = `${Math.round(s.volume * 100)} %`;
    bloomSeg.set(String(s.bloom));
    for (const [k, i] of assistInputs) i.checked = s.assists[k as keyof MenuSettings['assists']];
  }

  function paintScreen() {
    wrap.dataset.screen = screen;
    brandEl.hidden = screen !== 'title';
    badge.hidden = screen === 'title';
    if (screen === 'title') {
      title.textContent = '';
      sub.textContent = '';
      primary.innerHTML = `${ICON.play}<span>Commencer la conduite</span>`;
    } else {
      title.textContent = 'Pause';
      sub.textContent = BRAND.name;
      primary.innerHTML = `${ICON.play}<span>Reprendre</span>`;
    }
    restart.hidden = screen === 'title';
    quit.hidden = screen === 'title';
    vr.innerHTML = `${ICON.vr}<span>${vrAvailable ? 'Entrer en mode VR' : 'Mode VR'}</span>${vrAvailable ? '' : '<em>bientôt</em>'}`;
    vr.classList.toggle('off', !vrAvailable);
    vr.setAttribute('aria-disabled', String(!vrAvailable));
    vr.title = vrAvailable ? '' : 'Le mode VR n’est pas encore disponible';
  }

  sync();
  paintScreen();

  return {
    show(sc) {
      screen = sc;
      visible = true;
      paintScreen();
      wrap.classList.add('open');
      primary.focus({ preventScroll: true });
    },
    hide() {
      visible = false;
      wrap.classList.remove('open');
      (document.activeElement as HTMLElement | null)?.blur?.();
    },
    get visible() { return visible; },
    get screen() { return screen; },
    getSettings: () => ({ ...s, assists: { ...s.assists } }),
    setSettings(p) {
      Object.assign(s, p);
      if (p.assists) s.assists = { ...s.assists, ...p.assists };
      sync();
    },
    setStops(list, selected) {
      stops = list.map((x) => ({ ...x }));
      stopSel = Math.max(0, Math.min(stops.length - 1, selected));
      stopSection.hidden = stops.length === 0;
      paintStops();
    },
    setVrAvailable(a) {
      vrAvailable = a;
      paintScreen();
    },
    dispose() {
      wrap.remove();
    },
  };
}

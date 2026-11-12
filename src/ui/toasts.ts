import type { SimEvent } from '../core/contracts.ts';
import { fmt0, fmt1 } from './format.ts';
import { h } from './dom.ts';

export type ToastKind = 'info' | 'good' | 'warn' | 'danger';
export interface ToastSpec {
  /** Same key replaces the visible toast instead of stacking. */
  key?: string;
  kind: ToastKind;
  title: string;
  sub?: string;
  /** Milliseconds on screen. */
  ms?: number;
}

const MAX = 4;

/** SimEvent → toast text, French. Returns null for events that are not worth a message. */
export function describeEvent(e: SimEvent): ToastSpec | null {
  switch (e.type) {
    case 'stationApproach':
      return { key: 'station', kind: 'info', title: `Approche de ${e.name}`, ms: 4000 };
    case 'stationArrived': {
      const err = e.stopError;
      const a = Math.abs(err);
      const title = a < 0.3 ? 'Arrêt parfait' : a < 1 ? 'Très bon arrêt' : a < 3 ? 'Arrêt correct' : err > 0 ? 'Arrêt trop loin' : 'Arrêt trop court';
      const side = a < 0.05 ? 'sur le repère' : `${fmt1(a)} m ${err > 0 ? 'au-delà du' : 'avant le'} repère`;
      return { key: 'station', kind: a < 1 ? 'good' : a < 3 ? 'info' : 'warn', title: `${title} · ${e.name}`, sub: side, ms: 6000 };
    }
    case 'stationDeparted':
      return null;
    case 'overspeed':
      return { key: 'overspeed', kind: 'warn', title: 'Survitesse', sub: `${fmt0(e.speed * 3.6)} km/h pour ${fmt0(e.limit * 3.6)} km/h`, ms: 3500 };
    case 'vigilance':
      if (e.level === 1) return { key: 'vigilance', kind: 'warn', title: 'Veille', sub: 'Maintenez la commande de veille', ms: 5000 };
      if (e.level === 2) return { key: 'vigilance', kind: 'danger', title: 'Freinage de veille', sub: 'Le conducteur ne répond plus', ms: 6000 };
      return null;
    case 'signalPassedAtDanger':
      return { kind: 'danger', title: 'Signal franchi à l’arrêt', ms: 6000 };
    case 'collision': {
      const who = { car: 'une voiture', pedestrian: 'un piéton', tram: 'un autre tram', buffer: 'un heurtoir' }[e.with];
      return { kind: 'danger', title: `Collision avec ${who}`, sub: `${fmt0(e.speed * 3.6)} km/h`, ms: 7000 };
    }
    case 'emergencyBrake':
      return { key: 'emergency', kind: e.on ? 'danger' : 'info', title: e.on ? 'Freinage d’urgence' : 'Freinage d’urgence relâché', ms: 3500 };
    case 'pantograph':
      return { key: 'panto', kind: 'info', title: e.up ? 'Pantographe levé' : 'Pantographe baissé', ms: 2500 };
    case 'powerSource':
      if (e.source === 'line') return { key: 'power', kind: 'info', title: 'Alimentation par la caténaire', sub: 'Recharge de la batterie', ms: 3500 };
      if (e.source === 'battery') return { key: 'power', kind: 'info', title: 'Marche sur batterie', sub: 'Plus de tension de ligne', ms: 3500 };
      return { key: 'power', kind: 'danger', title: 'Batterie vide', sub: 'Plus de traction — levez le pantographe sous caténaire', ms: 7000 };
    case 'doorChime':
      if (e.kind === 'closeWarning') return { key: 'doors', kind: 'warn', title: 'Fermeture des portes', ms: 2500 };
      return null;
    case 'announcement':
      return e.lang === 'fr' ? { key: 'announce', kind: 'info', title: e.text, ms: 6000 } : null;
    case 'score':
      return { kind: e.delta >= 0 ? 'good' : 'warn', title: `${e.delta >= 0 ? '+' : '−'}${fmt0(Math.abs(e.delta))} · ${e.reason}`, ms: 3500 };
    default:
      return null;
  }
}

export function createToasts(container: HTMLElement) {
  const byKey = new Map<string, HTMLElement>();
  const timers = new Map<HTMLElement, number>();

  const remove = (el: HTMLElement) => {
    const t = timers.get(el);
    if (t) clearTimeout(t);
    timers.delete(el);
    for (const [k, v] of byKey) if (v === el) byKey.delete(k);
    el.classList.add('out');
    setTimeout(() => el.remove(), 260);
  };

  return {
    push(s: ToastSpec) {
      let el = s.key ? byKey.get(s.key) : undefined;
      if (el && el.isConnected && !el.classList.contains('out')) {
        clearTimeout(timers.get(el));
        el.className = `lt-toast k-${s.kind}`;
        (el.querySelector('.t-title') as HTMLElement).textContent = s.title;
        (el.querySelector('.t-sub') as HTMLElement).textContent = s.sub ?? '';
        (el.querySelector('.t-sub') as HTMLElement).hidden = !s.sub;
        void el.offsetWidth;
        el.classList.add('pulse');
      } else {
        el = h('div', `lt-toast k-${s.kind}`, [h('div', 't-bar'), h('div', 't-body', [h('div', 't-title', s.title), h('div', 't-sub', s.sub ?? '')])]);
        (el.querySelector('.t-sub') as HTMLElement).hidden = !s.sub;
        container.prepend(el);
        if (s.key) byKey.set(s.key, el);
        while (container.querySelectorAll('.lt-toast:not(.out)').length > MAX) {
          const all = container.querySelectorAll<HTMLElement>('.lt-toast:not(.out)');
          remove(all[all.length - 1]);
        }
      }
      timers.set(el, window.setTimeout(() => remove(el!), s.ms ?? 4000));
    },
    clear() {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      byKey.clear();
      container.replaceChildren();
    },
  };
}



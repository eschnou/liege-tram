import type { DoorPhase, WeatherKind } from '../core/contracts.ts';

const nf0 = new Intl.NumberFormat('fr-BE', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('fr-BE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat('fr-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const fmt0 = (v: number) => nf0.format(v);
export const fmt1 = (v: number) => nf1.format(v);
export const fmt2 = (v: number) => nf2.format(v);

/** Signed with a real minus sign, French decimal comma. */
export const signed1 = (v: number) => (v < 0 ? '−' : v > 0 ? '+' : '') + nf1.format(Math.abs(v));
export const signed2 = (v: number) => (v < 0 ? '−' : v > 0 ? '+' : '') + nf2.format(Math.abs(v));

/** Value and unit separately, so the unit can be styled smaller. */
export function distanceParts(m: number): [string, string] {
  const a = Math.abs(m);
  const sign = m < 0 ? '−' : '';
  if (a >= 1000) return [`${sign}${nf1.format(a / 1000)}`, 'km'];
  if (a >= 100) return [`${sign}${nf0.format(Math.round(a / 5) * 5)}`, 'm'];
  if (a >= 20) return [`${sign}${nf0.format(a)}`, 'm'];
  return [`${sign}${nf1.format(a)}`, 'm'];
}

/** "340 m", "18,5 m", "1,2 km" — a narrow no-break space before the unit, as French typography wants. */
export function distance(m: number): string {
  const a = Math.abs(m);
  const sign = m < 0 ? '−' : '';
  if (a >= 1000) return `${sign}${nf1.format(a / 1000)} km`;
  if (a >= 100) return `${sign}${nf0.format(Math.round(a / 5) * 5)} m`;
  if (a >= 20) return `${sign}${nf0.format(a)} m`;
  return `${sign}${nf1.format(a)} m`;
}

export const WEATHER_FR: Record<WeatherKind, string> = {
  clear: 'Dégagé',
  partlyCloudy: 'Éclaircies',
  overcast: 'Couvert',
  drizzle: 'Bruine',
  rain: 'Pluie',
  storm: 'Orage',
  fog: 'Brouillard',
  snow: 'Neige',
};

export const WEATHER_ORDER: WeatherKind[] = ['clear', 'partlyCloudy', 'overcast', 'drizzle', 'rain', 'storm', 'fog', 'snow'];

export const DOOR_FR: Record<DoorPhase, string> = {
  closed: 'Fermées',
  released: 'Libérées',
  opening: 'Ouverture',
  open: 'Ouvertes',
  warning: 'Attention',
  closing: 'Fermeture',
};

export const HEADLIGHTS_FR = ['Éteints', 'Croisement', 'Route'] as const;
export const WIPER_FR = ['Arrêt', 'Lent', 'Rapide'] as const;

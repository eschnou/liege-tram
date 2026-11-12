/** Minimal stroke icons (24x24, currentColor). */
const svg = (body: string, extra = '') =>
  `<svg class="lt-ico" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${body}</svg>`;

const cloud = (dy: number) =>
  `<g transform="translate(0 ${dy})"><path d="M7 18h9.5a3.5 3.5 0 0 0 .4-6.97A5 5 0 0 0 7.3 10.1 4 4 0 0 0 7 18z"/></g>`;

export const ICON = {
  pantograph: svg('<path d="M5 20h14M8.5 20 12 12l3.5 8M12 12V6M7.5 6h9"/>'),
  battery: svg('<rect x="2.5" y="7" width="17" height="10" rx="2"/><path d="M22 10.5v3M10.5 9.5 8.5 12.5h3.2l-2 3"/>'),
  headlight: svg('<path d="M4 7c4.5 0 7.5 2 7.5 5S8.5 17 4 17z"/><path d="M15 8.5h5M15 12h5M15 15.5h5"/>'),
  wiper: svg('<path d="M3 19.5C6 9 18 9 21 19.5"/><path d="M12 19.5 6.5 9"/>'),
  bulb: svg('<path d="M9.5 18h5M10.5 21h3M12 3.5a5.5 5.5 0 0 0-3.3 9.9c.6.5.8 1.1.8 1.9v.2h5v-.2c0-.8.2-1.4.8-1.9A5.5 5.5 0 0 0 12 3.5z"/>'),
  saloon: svg('<path d="M3 4.5h18M6 4.5 4.5 10h15L18 4.5M8 14l-1.5 4M12 14v5M16 14l1.5 4"/>'),
  sand: svg('<path d="M4 20h16l-3.2-9H7.2z"/><path d="M12 3.5v4M8.5 5l1.3 3M15.5 5l-1.3 3"/>'),
  magnet: svg('<path d="M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4z"/><path d="M6 8h4M14 8h4"/>'),
  alert: svg('<path d="M12 3.5 22 20.5H2z"/><path d="M12 10v4.5M12 17.4v.2"/>'),
  stop: svg('<circle cx="12" cy="12" r="9"/><path d="M8 8l8 8M16 8l-8 8"/>'),
  arrowL: svg('<path d="M20 12H5M11 6l-6 6 6 6"/>'),
  arrowR: svg('<path d="M4 12h15M13 6l6 6-6 6"/>'),
  eye: svg('<path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.8"/>'),
  vr: svg('<path d="M3 8.5h18v7a2 2 0 0 1-2 2h-3.5l-1.7-2.5h-3.6L8.5 17.5H5a2 2 0 0 1-2-2z"/>'),
  close: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
  pin: svg('<path d="M12 21s6.5-6.1 6.5-11A6.5 6.5 0 0 0 5.5 10c0 4.9 6.5 11 6.5 11z"/><circle cx="12" cy="10" r="2.3"/>'),
  play: svg('<path d="M7 4.5v15l12-7.5z"/>'),
  restart: svg('<path d="M4 12a8 8 0 1 0 2.6-5.9M4 4v4.5h4.5"/>'),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>'),
  partlyCloudy: svg('<path d="M8.5 4v1.5M3.3 6.3l1.1 1.1M2.5 11.5H4M13.7 6.3l-1.1 1.1"/><path d="M6 12.2a3.5 3.5 0 0 1 5.6-3.6"/><path d="M9 20h8.5a3.2 3.2 0 0 0 .3-6.4A4.5 4.5 0 0 0 9.5 12.8 3.6 3.6 0 0 0 9 20z"/>'),
  overcast: svg(cloud(0)),
  drizzle: svg(`${cloud(-2.5)}<path d="M8.5 18.5v1.4M12 18.5v1.4M15.5 18.5v1.4"/>`),
  rain: svg(`${cloud(-3)}<path d="M8 17.5l-.9 2.8M12 17.5l-.9 2.8M16 17.5l-.9 2.8"/>`),
  storm: svg(`${cloud(-3.5)}<path d="M12.6 15 10.4 18.8h3.2L11.6 22"/>`),
  fog: svg('<path d="M4 9h16M3 13h14M6 17h15"/>'),
  snow: svg('<path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9M9.5 4.5 12 6.5l2.5-2M9.5 19.5l2.5-2 2.5 2"/>'),
} as const;

export type IconName = keyof typeof ICON;

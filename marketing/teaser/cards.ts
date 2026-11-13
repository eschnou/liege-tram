/**
 * Title cards and lower thirds of the teaser, rendered as transparent 1920×1080 PNGs (render-cards.ts screenshots
 * http://localhost:5173/marketing/teaser/cards.html?id=<card>). Typography = the brand (src/brand): gold letter-spaced
 * kicker, heavy italic uppercase title, red rail underline. All text sits inside the 10 % title-safe area.
 * Every claim is listed with its source in storyboard.md.
 */
import { badgeHTML, wordmarkHTML } from '../../src/brand/brand.ts';

type Card =
  | { kind: 'claim'; kicker?: string; title: string[]; sub?: string; top?: boolean }
  | { kind: 'place'; kicker: string; title: string }
  | { kind: 'word'; title: string; scrim?: number }
  | { kind: 'end' }
  | { kind: 'poster' };

export const CARDS: Record<string, Card> = {
  'place-guillemins': { kind: 'place', kicker: 'Liège · Line T1', title: 'Gare des Guillemins' },
  'claim-physics': { kind: 'claim', kicker: 'In the cab', title: ['Real tram physics'], top: true },
  'place-tour': { kind: 'place', kicker: 'Liège-Guillemins', title: 'Tour Paradis' },
  'claim-battery': { kind: 'claim', kicker: 'Pantograph up where the wire begins', title: ['Battery running', 'where there is no wire'] },
  'claim-opendata': { kind: 'claim', kicker: 'OpenStreetMap · Walloon LiDAR', title: ['Built from open data'], sub: '8,261 buildings · 3,721 trees' },
  'claim-living': { kind: 'claim', kicker: 'Traffic · signals · pedestrians', title: ['A living city'] },
  'word-night': { kind: 'word', title: 'Night' },
  'word-rain': { kind: 'word', title: 'Rain' },
  'word-snow': { kind: 'word', title: 'Snow', scrim: 0.62 },
  'word-autumn': { kind: 'word', title: 'Autumn' },
  'land-guillemins': { kind: 'place', kicker: 'Santiago Calatrava’s station', title: 'Gare des Guillemins' },
  'land-tour': { kind: 'place', kicker: 'Liège landmarks', title: 'Tour Paradis' },
  'land-opera': { kind: 'place', kicker: 'Liège landmarks', title: 'Opéra Royal de Wallonie' },
  'place-saint-lambert': { kind: 'place', kicker: 'Line T1 · 8 stops · 3.3 km of track', title: 'Place Saint-Lambert' },
  end: { kind: 'end' },
  poster: { kind: 'poster' },
};

const CSS = `
:root { --gold: #f2b84b; --red: #e2232f; }
* { box-sizing: border-box; }
body { font-family: ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Inter, Roboto, 'Helvetica Neue', Arial, sans-serif; color: #fff; -webkit-font-smoothing: antialiased; }
.safe { position: absolute; left: 192px; right: 192px; top: 108px; bottom: 108px; }
.scrim-bl { position: absolute; inset: 0; background: radial-gradient(120% 90% at 0% 100%, rgba(4,5,8,0.62) 0%, rgba(4,5,8,0.32) 32%, rgba(4,5,8,0) 58%); }
.scrim-c { position: absolute; inset: 0; background: radial-gradient(50% 40% at 50% 52%, rgba(4,5,8,0.40) 0%, rgba(4,5,8,0) 100%); }
.scrim-tl { position: absolute; inset: 0; background: radial-gradient(120% 90% at 0% 0%, rgba(4,5,8,0.66) 0%, rgba(4,5,8,0.34) 32%, rgba(4,5,8,0) 58%); }
.upper { position: absolute; left: 0; top: 0; display: grid; justify-items: start; gap: 18px; text-shadow: 0 2px 18px rgba(0,0,0,0.55); }
.lower { position: absolute; left: 0; bottom: 0; display: grid; justify-items: start; gap: 18px; text-shadow: 0 2px 18px rgba(0,0,0,0.55); }
.kicker { font-size: 26px; font-weight: 700; letter-spacing: 0.32em; text-transform: uppercase; color: var(--gold); display: flex; align-items: center; gap: 18px; }
.kicker .brand-badge { font-size: 20px; }
.title { font-size: 92px; line-height: 0.98; font-weight: 850; font-style: italic; text-transform: uppercase; letter-spacing: -0.03em; transform: skewX(-4deg); transform-origin: left bottom; }
.title.small { font-size: 64px; }
.sub { font-size: 34px; font-weight: 550; letter-spacing: 0.04em; color: rgba(255,255,255,0.86); }
.rail { width: 360px; height: 14px; }
.rail path { stroke: var(--red); stroke-width: 3; fill: none; }
.word { position: absolute; inset: 0; display: grid; place-items: center; }
.word span { font-size: 168px; font-weight: 850; font-style: italic; text-transform: uppercase; letter-spacing: 0.06em; transform: skewX(-4deg); text-shadow: 0 4px 40px rgba(0,0,0,0.6); }
.end { position: absolute; inset: 0; display: grid; place-items: center; text-align: center; }
.end .stack { display: grid; justify-items: center; gap: 34px; }
.end .brand-wordmark { font-size: 132px; }
.end .tag { font-size: 38px; font-weight: 500; letter-spacing: 0.02em; color: rgba(255,255,255,0.9); }
.end .play { margin-top: 8px; padding: 18px 40px 18px 34px; border-radius: 18px; font-size: 34px; font-weight: 750; letter-spacing: 0.02em; background: linear-gradient(180deg, #ee3440, #c41d28); box-shadow: 0 16px 48px rgba(226,35,47,0.38), inset 0 1px 0 rgba(255,255,255,0.25); display: inline-flex; gap: 16px; align-items: center; }
.end .play svg { width: 30px; height: 30px; }
.fine { position: absolute; left: 0; right: 0; bottom: 0; text-align: center; font-size: 24px; line-height: 1.6; color: rgba(255,255,255,0.62); letter-spacing: 0.02em; }
`;

const rail = `<svg class="rail" viewBox="0 0 360 14" preserveAspectRatio="none"><path d="M0 13 L360 5"/><path d="M0 5 L360 2"/></svg>`;

function render(id: string): string {
  const c = CARDS[id];
  if (!c) return `<p>unknown card ${id}</p>`;
  switch (c.kind) {
    case 'place':
      return `<div class="scrim-bl"></div><div class="safe"><div class="lower">
        <div class="kicker">${badgeHTML()}<span>${c.kicker}</span></div>
        <div class="title small">${c.title}</div>${rail}</div></div>`;
    case 'claim':
      return `<div class="${c.top ? 'scrim-tl' : 'scrim-bl'}"></div><div class="safe"><div class="${c.top ? 'upper' : 'lower'}">
        ${c.kicker ? `<div class="kicker"><span>${c.kicker}</span></div>` : ''}
        <div class="title">${c.title.join('<br>')}</div>${rail}
        ${c.sub ? `<div class="sub">${c.sub}</div>` : ''}</div></div>`;
    case 'word':
      return `<div class="scrim-c"${c.scrim ? ` style="background: radial-gradient(48% 34% at 50% 52%, rgba(4,5,8,${c.scrim}) 0%, rgba(4,5,8,0) 100%)"` : ''}></div><div class="word"><span>${c.title}</span></div>`;
    case 'end':
      return `<div class="end"><div class="stack">
          ${wordmarkHTML({ size: 'lg', subtitle: false, badge: true })}
          <div class="tag">Drive tram line T1 through Liège, from Gare des Guillemins to Place Saint-Lambert.</div>
          <div class="play"><svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>Play in your browser</div>
        </div></div>
        <div class="safe"><div class="fine">Unofficial fan project — not affiliated with TEC or CAF<br>Map data © OpenStreetMap contributors · Terrain and LiDAR © Service public de Wallonie</div></div>`;
    case 'poster':
      return `<div class="scrim-bl" style="background: radial-gradient(110% 95% at 0% 100%, rgba(4,5,8,0.78) 0%, rgba(4,5,8,0.4) 38%, rgba(4,5,8,0) 62%)"></div>
        <div class="safe"><div class="lower" style="gap: 30px">
          <div style="font-size: 38px">${wordmarkHTML({ size: 'lg', subtitle: false, badge: true })}</div>
          <div class="play" style="padding: 16px 34px 16px 28px; border-radius: 16px; font-size: 30px; font-weight: 750; background: linear-gradient(180deg, #ee3440, #c41d28); display: inline-flex; gap: 14px; align-items: center"><svg viewBox="0 0 24 24" style="width: 26px; height: 26px"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>Play in your browser</div>
        </div></div>`;
  }
}

const style = document.createElement('style');
style.textContent = CSS;
document.head.append(style);
const id = new URLSearchParams(location.search).get('id') ?? 'end';
document.getElementById('card')!.innerHTML = render(id);
(window as unknown as { cardReady: boolean }).cardReady = true;

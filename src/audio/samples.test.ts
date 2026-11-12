import { describe, expect, it } from 'vitest';
import { bedTargets, type BedHints } from './modules/beds.ts';
import { normText, Samples, type Manifest } from './samples.ts';

const manifest: Manifest = {
  version: 1,
  files: [
    { id: 'next-sauveniere', kind: 'announcement', file: 'announcements/next-sauveniere.mp3', text: 'Prochain arrêt : Sauvenière', duration: 1.7 },
    { id: 'next-pont-d-avroy', kind: 'announcement', file: 'announcements/next-pont-d-avroy.mp3', text: "Prochain arrêt : Pont d'Avroy", duration: 1.7 },
  ],
};
const unreachable = 'http://127.0.0.1:9/assets/audio/';

describe('samples', () => {
  it('matches announcement text exactly, ignoring case, spacing and apostrophe style', () => {
    const s = new Samples({} as BaseAudioContext, { manifest, baseUrl: unreachable });
    expect(normText('  Prochain  arrêt : Sauvenière ')).toBe('prochain arrêt : sauvenière');
    return s.ready.then(() => {
      expect(s.announcementId('Prochain arrêt : Sauvenière')).toBe('next-sauveniere');
      expect(s.announcementId('prochain arrêt : pont d’avroy')).toBe('next-pont-d-avroy');
      expect(s.announcementId('Prochain arrêt : Inconnu')).toBeNull();
    });
  });
  it('is inert when disabled or when files cannot be loaded', async () => {
    const off = new Samples({} as BaseAudioContext, false);
    await off.ready;
    expect(off.enabled).toBe(false);
    expect(off.get('gong-a')).toBeNull();
    expect(off.announcementId('Prochain arrêt : Sauvenière')).toBeNull();
    const broken = new Samples({} as BaseAudioContext, { manifest, baseUrl: unreachable });
    await broken.ready;
    expect(await broken.request('next-sauveniere')).toBeNull();
    expect(broken.has('next-sauveniere')).toBe(false);
    expect(await broken.request('nope')).toBeNull();
  });
});

describe('bed targets', () => {
  const h = (o: Partial<BedHints> = {}): BedHints => ({ tod: 12, rain: 0, wetness: 0, snow: 0, greenery: 0.1, openness: 0.5, speed: 10, doorsOpen: 0, ...o });
  it('follows time of day', () => {
    const noon = bedTargets(h());
    expect(noon['street-day']).toBeGreaterThan(0.4);
    expect(noon['night-city']).toBeLessThan(0.05);
    const night = bedTargets(h({ tod: 23.5 }));
    expect(night['night-city']).toBeGreaterThan(0.6);
    expect(night['street-day']).toBeLessThan(0.3);
    expect(night.park).toBe(0);
  });
  it('places birds in green places only, never in rain', () => {
    expect(bedTargets(h({ tod: 7, greenery: 0.9 })).park).toBeGreaterThan(0.5);
    expect(bedTargets(h({ tod: 7, greenery: 0.0 })).park).toBeLessThan(0.45);
    expect(bedTargets(h({ tod: 7, greenery: 0.9, rain: 0.8 })).park).toBeLessThan(0.05);
  });
  it('platform murmur needs a stopped tram with open doors; crowd needs an open pedestrian place', () => {
    expect(bedTargets(h({ speed: 0, doorsOpen: 1 })).platform).toBeGreaterThan(0.8);
    expect(bedTargets(h({ speed: 10, doorsOpen: 1 })).platform).toBeLessThan(0.05);
    expect(bedTargets(h({ speed: 0, doorsOpen: 0 })).platform).toBe(0);
    expect(bedTargets(h({ openness: 0.95, speed: 3, greenery: 0 })).crowd).toBeGreaterThan(0.5);
    expect(bedTargets(h({ openness: 0.3 })).crowd).toBe(0);
  });
  it('crossfades light to heavy rain', () => {
    const light = bedTargets(h({ rain: 0.2 }));
    const heavy = bedTargets(h({ rain: 0.9 }));
    expect(light['rain-light']).toBeGreaterThan(0.8);
    expect(light['rain-heavy']).toBe(0);
    expect(heavy['rain-heavy']).toBeGreaterThan(0.9);
    expect(heavy['rain-light']).toBe(0);
    expect(bedTargets(h())['rain-light']).toBe(0);
  });
});

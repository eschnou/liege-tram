import { describe, expect, it } from 'vitest';
import { bandDb, dominantPeaks, metrics, peakTrack, spectrogram } from './analysis.ts';

const SR = 16000;
const tone = (f: number, sec: number, a = 0.5) => Float32Array.from({ length: SR * sec }, (_, i) => a * Math.sin((2 * Math.PI * f * i) / SR));

describe('analysis', () => {
  it('finds a sine at the right frequency and level', () => {
    const x = tone(1000, 1);
    const sg = spectrogram(x, SR, 2048, 512);
    const p = dominantPeaks(sg).peaks[0]!;
    expect(Math.abs(p.hz - 1000)).toBeLessThan(10);
    const m = metrics(x, SR);
    expect(m.rms).toBeCloseTo(0.5 / Math.SQRT2, 2);
    expect(m.nan).toBe(0);
    expect(m.clicks).toBe(0);
  });
  it('tracks a sweep', () => {
    let ph = 0;
    const x = new Float32Array(SR * 2);
    for (let i = 0; i < x.length; i++) {
      ph += (2 * Math.PI * (500 + 500 * (i / SR))) / SR;
      x[i] = 0.5 * Math.sin(ph);
    }
    const tr = peakTrack(spectrogram(x, SR, 2048, 512), 100, 3000);
    expect(tr[3]!.hz).toBeLessThan(tr[tr.length - 4]!.hz - 600);
  });
  it('detects a click and NaN', () => {
    const x = tone(200, 1, 0.1);
    x[8000] = 0.9;
    expect(metrics(x, SR).clicks).toBeGreaterThan(0);
    x[10] = NaN;
    expect(metrics(x, SR).nan).toBe(1);
  });
  it('band level', () => {
    const sg = spectrogram(tone(3000, 1), SR, 2048, 512);
    expect(bandDb(sg, 2800, 3200)).toBeGreaterThan(bandDb(sg, 500, 900) + 40);
  });
});

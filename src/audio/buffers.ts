/** Lazy, cached AudioBuffers for all one-shot / loop sounds (rendered from dsp.ts at the context's sample rate). */
import * as d from './dsp.ts';
import type { Kit } from './graph.ts';

export function createBuffers(kit: Kit) {
  const sr = kit.sr;
  const B = (name: string, make: () => Float32Array) => kit.buffer(name, make);
  return {
    thump: (v: number) => B('thump' + (v % 4), () => d.thump(sr, v % 4, kit.seed)),
    clatter: () => B('clatter', () => d.clatter(sr, kit.seed)),
    holdBrake: () => B('holdBrake', () => d.clunk(sr, { f: 78, ring: 520, dur: 0.4, noise: 0.8, tail: 0.1 })),
    brakeRelease: () => B('brakeRelease', () => d.clunk(sr, { f: 110, ring: 900, dur: 0.25, noise: 0.5, tail: 0.05, seed: 8 })),
    trackBrakeOn: () => B('tbOn', () => d.clunk(sr, { f: 46, ring: 380, dur: 0.7, noise: 1.0, tail: 0.18, seed: 4 })),
    trackBrakeOff: () => B('tbOff', () => d.clunk(sr, { f: 62, ring: 650, dur: 0.45, noise: 0.9, tail: 0.09, seed: 9 })),
    contactor: () => B('contactor', () => d.clunk(sr, { f: 140, ring: 1100, dur: 0.22, noise: 1.2, tail: 0.04, seed: 12 })),
    doorStop: () => B('doorStop', () => d.clunk(sr, { f: 95, ring: 420, dur: 0.3, noise: 0.5, tail: 0.07, seed: 14 })),
    doorSeal: () => B('doorSeal', () => d.clunk(sr, { f: 70, ring: 250, dur: 0.22, noise: 0.35, tail: 0.05, seed: 15 })),
    latch: () => B('latch', () => d.click(sr, 0.7, 17)),
    sigh: () => B('sigh', () => d.airHiss(sr, { dur: 1.3, attack: 0.04, decay: 0.45, f0: 2600, f1: 900, q: 0.9, seed: 21 })),
    pssht: () => B('pssht', () => d.airHiss(sr, { dur: 0.6, attack: 0.012, decay: 0.16, f0: 4200, f1: 2200, q: 0.8, seed: 22 })),
    valve: () => B('valve', () => d.airHiss(sr, { dur: 0.35, attack: 0.008, decay: 0.09, f0: 5200, f1: 3800, q: 0.9, seed: 23 })),
    dump: () => B('dump', () => d.airHiss(sr, { dur: 2.6, attack: 0.03, decay: 0.9, f0: 3500, f1: 1100, q: 0.6, seed: 24, sustain: 0.15 })),
    recharge: () => B('recharge', () => d.airHiss(sr, { dur: 1.8, attack: 0.3, decay: 0.7, f0: 1400, f1: 3000, q: 0.8, seed: 25 })),
    pantoRise: () =>
      B('pantoRise', () => {
        const n = Math.floor(sr * 3.4);
        const x = new Float32Array(n);
        const h = d.airHiss(sr, { dur: 2.6, attack: 0.05, decay: 1.2, f0: 3800, f1: 1800, q: 0.8, seed: 26, sustain: 0.3 });
        for (let i = 0; i < h.length; i++) x[i]! += h[i]! * 0.7;
        // compressor/pump whirr sweeping up
        let ph = 0;
        for (let i = 0; i < Math.floor(sr * 2.4); i++) {
          const t = i / sr;
          ph += (2 * Math.PI * (70 + 38 * t)) / sr;
          x[i]! += (Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.25 * Math.sin(3 * ph)) * 0.18 * Math.min(1, t / 0.1) * Math.min(1, (2.4 - t) / 0.3);
        }
        const c = d.clunk(sr, { f: 60, ring: 700, dur: 0.35, noise: 1, tail: 0.08, seed: 27 });
        const i0 = Math.floor(sr * 2.6);
        for (let i = 0; i < c.length && i0 + i < n; i++) x[i0 + i]! += c[i]! * 0.9;
        return d.normalize(x, 0.85);
      }),
    pantoFall: () =>
      B('pantoFall', () => {
        const n = Math.floor(sr * 2.0);
        const x = new Float32Array(n);
        const h = d.airHiss(sr, { dur: 1.6, attack: 0.02, decay: 0.5, f0: 3000, f1: 1500, q: 0.8, seed: 28 });
        for (let i = 0; i < h.length; i++) x[i]! += h[i]! * 0.6;
        const c = d.clunk(sr, { f: 55, ring: 500, dur: 0.4, noise: 1, tail: 0.1, seed: 29 });
        const i0 = Math.floor(sr * 1.1);
        for (let i = 0; i < c.length && i0 + i < n; i++) x[i0 + i]! += c[i]! * 1.0;
        return d.normalize(x, 0.85);
      }),
    arcing: () => B('arcing', () => d.arcing(sr, kit.seed)),
    gravel: () => B('gravel', () => d.gravel(sr, kit.seed + 1)),
    bell: (k: number) => B('bell' + k, () => d.bellStrike(sr, k === 0 ? 720 : 760, 1.9)),
    creak: (v: number) => B('creak' + (v % 6), () => d.creak(sr, v % 6)),
    wiper: (wet: boolean) => B('wiper' + wet, () => d.wiperStroke(sr, wet, wet ? 2 : 3)),
    clickOn: () => B('clickOn', () => d.click(sr, 1.0, 31)),
    clickOff: () => B('clickOff', () => d.click(sr, 0.75, 32)),
    switchClick: (k: number) => B('sw' + k, () => d.click(sr, 0.85 + k * 0.09, 40 + k)),
    crash: () => B('crash', () => d.crash(sr)),
    thunder: (v: number) => B('thunder' + (v % 3), () => d.thunder(sr, 70 + (v % 3) * 13, 9)),
    droplets: (kind: 'sparse' | 'dense' | 'roof' | 'glass') =>
      B('drops-' + kind, () =>
        kind === 'sparse' ? d.droplets(sr, 70, 61, [3000, 7000]) :
        kind === 'dense' ? d.droplets(sr, 700, 62, [2500, 8000]) :
        kind === 'roof' ? d.droplets(sr, 260, 63, [900, 2600]) : d.droplets(sr, 90, 64, [3500, 6500]),
      ),
    bird: (v: number) => B('bird' + (v % 8), () => d.birdChirp(sr, v % 8)),
    babble: () => B('babble', () => d.babble(sr)),
    church: () => B('church', () => d.churchLoop(sr)),
    crossing: () => B('crossing', () => d.crossingLoop(sr)),
    siren: () => B('siren', () => d.sirenLoop(sr)),
    // door chimes and PA
    chimeRelease: () => B('chRel', () => d.toneSeq(sr, [{ f: 1174, t: 0, dur: 0.18 }, { f: 1568, t: 0.16, dur: 0.3 }], { bell: true })),
    chimeOpen: () => B('chOpen', () => d.toneSeq(sr, [{ f: 1319, t: 0, dur: 0.45 }], { bell: true })),
    chimeClosed: () => B('chClosed', () => d.toneSeq(sr, [{ f: 1047, t: 0, dur: 0.16 }, { f: 784, t: 0.14, dur: 0.3 }], { bell: true })),
    beep: () => B('beep', () => d.toneSeq(sr, [{ f: 1850, t: 0, dur: 0.13 }])),
    alertBeep: () => B('alertBeep', () => d.toneSeq(sr, [{ f: 1000, t: 0, dur: 0.18 }, { f: 1000, t: 0.26, dur: 0.18 }])),
    paChime: () => B('paChime', () => d.toneSeq(sr, [{ f: 784, t: 0, dur: 0.5 }, { f: 988, t: 0.33, dur: 0.5 }, { f: 784, t: 0.66, dur: 0.8 }], { bell: true })),
  };
}
export type Buffers = ReturnType<typeof createBuffers>;

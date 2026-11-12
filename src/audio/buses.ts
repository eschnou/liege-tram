/**
 * Mixing topology.
 *
 *  tram sounds ──► tramOut(group) ──┬─► cabDirect ──────────────► cabMix (gain = sin(cab·π/2))
 *                                   ├─► cabBody → LP (cab shell) ┘                     │
 *                                   └─► ext.{all,front,mid,rear} → PannerNode(s) → extMix → LP(air) (gain = cos(cab·π/2))
 *  world sounds ─► worldOut(group) ─► world → LP (cab muffle) → worldGain ─────────────┤
 *  reverb: (ext + world) → send → Convolver → wet ───────────────────────────────────►│
 *                                                       preMaster → comp → limiter → soft-clip → master gain → analyser → out
 */
import type { Vec3 } from '../core/contracts.ts';
import { impulseResponse } from './dsp.ts';
import { Kit, Sm } from './graph.ts';
import { clamp, lerp } from './mapping.ts';
import type { GroupName } from './types.ts';

export type ExtPos = 'all' | 'front' | 'mid' | 'rear';
export interface TramOpts {
  cab: number;
  ext: number;
  path: 'direct' | 'body';
  extPos?: ExtPos;
}

class Emitter3 {
  readonly panner: PannerNode;
  private x: Sm;
  private y: Sm;
  private z: Sm;
  constructor(kit: Kit, ref: number, rolloff: number) {
    this.panner = kit.panner(ref, rolloff);
    this.x = new Sm(this.panner.positionX, kit.ctx, 0, 1e-5);
    this.y = new Sm(this.panner.positionY, kit.ctx, 0, 1e-5);
    this.z = new Sm(this.panner.positionZ, kit.ctx, 0, 1e-5);
  }
  set(p: Vec3, tc = 0.03): void {
    this.x.set(p[0], tc);
    this.y.set(p[1], tc);
    this.z.set(p[2], tc);
  }
}

export class Buses {
  readonly preMaster: GainNode;
  readonly masterGain: GainNode;
  readonly analyser: AnalyserNode;
  readonly cabDirect: GainNode;
  readonly cabBody: GainNode;
  readonly cabMix: GainNode;
  readonly extIn: Record<ExtPos, GainNode>;
  readonly extMix: GainNode;
  readonly extAir: BiquadFilterNode;
  readonly world: GainNode;
  readonly worldLP: BiquadFilterNode;
  readonly worldGain: GainNode;
  readonly reverbSend: GainNode;
  private emitters: Emitter3[] = [];
  private cabMixG: Sm;
  private extMixG: Sm;
  private worldLPf: Sm;
  private worldG: Sm;
  private airF: Sm;
  private revSend: Sm;
  private masterG: Sm;
  private solos = new Map<GroupName, GainNode[]>();
  private lx: [Sm, Sm, Sm];
  private fw: [Sm, Sm, Sm];
  private up: [Sm, Sm, Sm];

  readonly kit: Kit;
  constructor(kit: Kit, volume: number) {
    this.kit = kit;
    const { ctx } = kit;
    this.preMaster = kit.gain(1);

    // master chain
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20;
    comp.knee.value = 14;
    comp.ratio.value = 3.5;
    comp.attack.value = 0.012;
    comp.release.value = 0.3;
    const makeup = kit.gain(1.25);
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -4;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.08;
    const shaper = ctx.createWaveShaper();
    const N = 2049;
    const curve = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const x = (i / (N - 1)) * 2 - 1;
      const a = Math.abs(x);
      curve[i] = Math.sign(x) * (a < 0.8 ? a : 0.8 + 0.17 * Math.tanh((a - 0.8) / 0.17));
    }
    shaper.curve = curve;
    this.masterGain = kit.gain(volume);
    this.masterG = new Sm(this.masterGain.gain, ctx, volume, 1e-4);
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    kit.count += 4;
    kit.chain(this.preMaster, comp, makeup, limiter, shaper, this.masterGain, this.analyser);
    this.analyser.connect(ctx.destination);

    // cab
    this.cabDirect = kit.gain(1);
    this.cabBody = kit.gain(1);
    const shell = kit.filt('lowpass', 3000, 0.6);
    const shell2 = kit.filt('highshelf', 2500, 0.7);
    shell2.gain.value = -6;
    this.cabMix = kit.gain(0);
    this.cabBody.connect(shell).connect(shell2).connect(this.cabMix);
    this.cabDirect.connect(this.cabMix);
    this.cabMix.connect(this.preMaster);
    this.cabMixG = new Sm(this.cabMix.gain, ctx, 0, 1e-3);

    // exterior tram sources
    this.extMix = kit.gain(1);
    this.extAir = kit.filt('lowpass', 16000, 0.5);
    this.extMix.connect(this.extAir).connect(this.preMaster);
    this.extMixG = new Sm(this.extMix.gain, ctx, 1, 1e-3);
    this.airF = new Sm(this.extAir.frequency, ctx, 16000, 1e-3);
    const mk = (): [GainNode, Emitter3] => {
      const e = new Emitter3(kit, 6, 1.1);
      const g = kit.gain(1);
      g.connect(e.panner);
      e.panner.connect(this.extMix);
      this.emitters.push(e);
      return [g, e];
    };
    const [fr] = mk();
    const [mi] = mk();
    const [re] = mk();
    const all = kit.gain(1);
    const gF = kit.gain(0.32), gM = kit.gain(0.4), gR = kit.gain(0.32);
    all.connect(gF).connect(fr);
    all.connect(gM).connect(mi);
    all.connect(gR).connect(re);
    this.extIn = { all, front: fr, mid: mi, rear: re };

    // world
    this.world = kit.gain(1);
    this.worldLP = kit.filt('lowpass', 20000, 0.5);
    this.worldGain = kit.gain(1);
    this.world.connect(this.worldLP).connect(this.worldGain).connect(this.preMaster);
    this.worldLPf = new Sm(this.worldLP.frequency, ctx, 20000, 1e-3);
    this.worldG = new Sm(this.worldGain.gain, ctx, 1, 1e-3);

    // reverb (street canyon IR; send level follows openness)
    const conv = ctx.createConvolver();
    kit.count++;
    const ir = kit.buffer('ir-canyon', () => impulseResponse(kit.sr, 1.3, 0.38, kit.seed + 5, [0.011, 0.019, 0.032, 0.047, 0.071], 4500));
    conv.buffer = ir;
    this.reverbSend = kit.gain(0.2);
    const wet = kit.gain(0.7);
    this.reverbSend.connect(conv).connect(wet).connect(this.preMaster);
    this.extMix.connect(this.reverbSend);
    this.worldGain.connect(this.reverbSend);
    this.revSend = new Sm(this.reverbSend.gain, ctx, 0.2, 1e-3);

    // listener
    const L = ctx.listener;
    this.lx = [new Sm(L.positionX, ctx, 0, 1e-5), new Sm(L.positionY, ctx, 0, 1e-5), new Sm(L.positionZ, ctx, 0, 1e-5)];
    this.fw = [new Sm(L.forwardX, ctx, 0, 1e-5), new Sm(L.forwardY, ctx, 0, 1e-5), new Sm(L.forwardZ, ctx, -1, 1e-5)];
    this.up = [new Sm(L.upX, ctx, 0, 1e-5), new Sm(L.upY, ctx, 1, 1e-5), new Sm(L.upZ, ctx, 0, 1e-5)];
  }

  /** Input node for a tram-borne sound group. Voices connect into the returned node. */
  tramOut(name: GroupName, o: TramOpts): GainNode {
    const k = this.kit;
    const inn = k.gain(1);
    this.registerSolo(name, inn);
    if (o.cab > 0) {
      const s = k.gain(o.cab);
      inn.connect(s).connect(o.path === 'direct' ? this.cabDirect : this.cabBody);
    }
    if (o.ext > 0) {
      const s = k.gain(o.ext);
      inn.connect(s).connect(this.extIn[o.extPos ?? 'all']);
    }
    return inn;
  }

  /** Input for non-positional world sounds (ambience, weather). */
  worldOut(name: GroupName, level = 1): GainNode {
    const inn = this.kit.gain(level);
    this.registerSolo(name, inn);
    inn.connect(this.world);
    return inn;
  }

  /** Input for already-spatialised world voices (after their own panner). */
  worldRaw(name: GroupName): GainNode {
    const inn = this.kit.gain(1);
    this.registerSolo(name, inn);
    inn.connect(this.world);
    return inn;
  }

  private soloSet: GroupName[] | null = null;
  private registerSolo(name: GroupName, n: GainNode): void {
    if (this.soloSet) n.gain.value = this.soloSet.includes(name) ? 1 : 0;
    const l = this.solos.get(name) ?? [];
    l.push(n);
    this.solos.set(name, l);
  }
  solo(groups: GroupName[] | null): void {
    this.soloSet = groups;
    for (const [name, nodes] of this.solos) {
      const on = !groups || groups.includes(name);
      for (const n of nodes) n.gain.value = on ? 1 : 0;
    }
  }

  setVolume(v: number): void {
    this.masterG.set(clamp(v, 0, 1.5), 0.05);
  }

  /** cab: 0..1 smoothed in-cab factor. */
  update(cab: number, openness: number, tramPos: Vec3[], listener: { pos: Vec3; forward: Vec3; up: Vec3 }): void {
    const a = cab * Math.PI * 0.5;
    this.cabMixG.set(Math.sin(a), 0.03);
    this.extMixG.set(Math.cos(a), 0.03);
    this.worldLPf.set(lerp(20000, 1300, Math.sqrt(cab)), 0.05);
    this.worldG.set(lerp(1, 0.42, cab), 0.05);
    this.revSend.set((0.07 + 0.32 * (1 - openness)) * (1 - 0.5 * cab), 0.3);
    const p = listener.pos;
    for (let i = 0; i < 3; i++) {
      this.lx[i]!.set(p[i]!, 0.02);
      this.fw[i]!.set(listener.forward[i]!, 0.02);
      this.up[i]!.set(listener.up[i]!, 0.02);
    }
    this.emitters[0]!.set(tramPos[0]!);
    this.emitters[1]!.set(tramPos[1]!);
    this.emitters[2]!.set(tramPos[2]!);
    const dx = tramPos[1]![0] - p[0], dy = tramPos[1]![1] - p[1], dz = tramPos[1]![2] - p[2];
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    this.airF.set(clamp(16000 / (1 + d / 55), 2500, 16000), 0.1);
  }
}

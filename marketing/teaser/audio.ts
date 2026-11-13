/**
 * Offline render of the simulator's own sound for one captured shot (render-audio.ts drives this page).
 * Replays the shot's recorded audio inputs (work/frames/<id>/audio.json: one AudioFrame per film frame, recorded by
 * window.app.capture.recordAudio) and its simulation events (events.json) into the real audio engine (src/audio) on an
 * OfflineAudioContext, so traction, rolling, brakes, doors, gong and announcements land on the exact frames.
 */
import { createAudio, type AudioFrame } from '../../src/audio/index.ts';
import type { SimEvent } from '../../src/core/contracts.ts';

const SR = 48000;
const STEP = 1280 / SR; // 10 render quanta: suspend() granularity; frame index = floor(t × 30)

async function render(id: string, opts: { master?: number; samples?: boolean } = {}): Promise<{ sr: number; data: string; n: number }> {
  const base = `/marketing/teaser/work/frames/${id}`;
  const frames = (await (await fetch(`${base}/audio.json`)).json()) as AudioFrame[];
  const evs = ((await (await fetch(`${base}/events.json`)).json()).events as { f: number; e: SimEvent }[]).sort((a, b) => a.f - b.f);
  const dur = frames.length / 30;
  const len = Math.ceil(dur * SR);
  const ctx = new OfflineAudioContext(2, len, SR);
  const audio = createAudio({ context: ctx, speech: false, seed: 7, masterVolume: opts.master ?? 0.8, samples: opts.samples ?? true });
  if (opts.samples ?? true) {
    await audio.samples.ready;
    await audio.samples.preload('announcement');
    await audio.samples.preload('bed');
  }
  let ei = 0;
  const tick = (t: number) => {
    const k = Math.min(frames.length - 1, Math.floor(t * 30 + 1e-6));
    while (ei < evs.length && evs[ei].f <= k) audio.onEvent(evs[ei++].e);
    audio.update(STEP, frames[k]);
  };
  const steps = Math.floor(dur / STEP);
  tick(0);
  for (let i = 1; i < steps; i++) {
    const t = i * STEP;
    void ctx.suspend(t).then(() => {
      tick(t);
      void ctx.resume();
    });
  }
  const buf = await ctx.startRendering();
  audio.dispose();
  const inter = new Float32Array(buf.length * 2);
  const l = buf.getChannelData(0), r = buf.getChannelData(1);
  for (let i = 0; i < buf.length; i++) {
    inter[2 * i] = l[i];
    inter[2 * i + 1] = r[i];
  }
  const bytes = new Uint8Array(inter.buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { sr: SR, data: btoa(bin), n: buf.length };
}

(window as unknown as { renderShot: typeof render }).renderShot = render;

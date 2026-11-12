// Objective verification of every shipped file (no listening): duration, peak, LUFS, silence, clipping, spectral centroid,
// and the loop-seam metrics for loops. node tools/audio-gen/verify.ts  -> prints a table, writes .cache/analysis.json
import { readFileSync } from 'node:fs';
import { analyze } from './analyze.ts';
import { CACHE, ROOT, writeJson } from './lib.ts';
const man = JSON.parse(readFileSync(`${ROOT}/public/assets/audio/manifest.json`, 'utf8'));
const rows: unknown[] = [];
const issues: string[] = [];
for (const f of man.files) {
  const loop: [number, number | null] | undefined = f.loop ? [f.loopStart ?? 0, f.loopEnd ?? null] : undefined;
  const m = analyze(`${ROOT}/public/assets/audio/${f.file}`, loop);
  rows.push({ id: f.id, kind: f.kind, ...m });
  const s = m.seam;
  console.log(`${f.kind.padEnd(12)} ${f.id.padEnd(30)} ${m.duration.toFixed(2).padStart(6)}s pk ${m.peakDb.toFixed(1).padStart(6)} lufs ${String(m.lufs).padStart(6)} lead ${m.leadSilence.toFixed(2)} trail ${m.trailSilence.toFixed(2)} clip ${m.clipped} cent ${m.centroidHz}Hz` +
    (s ? ` | seam wrapRms pctile ${s.wrapRmsPercentile} rmsΔ ${s.rmsDeltaDb}dB centΔ ${s.centroidBefore}->${s.centroidAfter} step×${s.wrapStepVsTypical}` : ''));
  if (m.clipped) issues.push(`${f.id}: clipped samples`);
  if (m.peakDb > -0.9) issues.push(`${f.id}: peak ${m.peakDb}`);
  if (f.kind === 'announcement' && (m.leadSilence > 0.12 || m.trailSilence > 0.35)) issues.push(`${f.id}: silence lead ${m.leadSilence} trail ${m.trailSilence}`);
}
writeJson(`${CACHE}/analysis.json`, rows);
console.log('issues:', issues.length ? issues.join('; ') : 'none');

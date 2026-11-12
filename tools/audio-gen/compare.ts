// Intended vs recognised text for every announcement (transcripts from stt.py). node tools/audio-gen/compare.ts <stt.json>
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { ROOT, lev, norm } from './lib.ts';
const man = JSON.parse(readFileSync(`${ROOT}/public/assets/audio/manifest.json`, 'utf8'));
const stt: Record<string, string> = JSON.parse(readFileSync(process.argv[2]!, 'utf8'));
const byFile = new Map<string, string>(Object.entries(stt).map(([k, v]) => [basename(k), v]));
let bad = 0;
for (const f of man.files.filter((f: any) => f.kind === 'announcement')) {
  const got = byFile.get(basename(f.file)) ?? '(missing)';
  const a = norm(f.text), b = norm(got);
  const d = lev(a, b) / Math.max(a.length, 1);
  const flag = d > 0.12 ? 'CHECK' : d > 0 ? 'minor' : 'ok';
  if (flag === 'CHECK') bad++;
  console.log(`${flag.padEnd(5)} ${d.toFixed(2)} | ${f.text} | ${got}`);
}
console.log('flagged:', bad);

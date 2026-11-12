// Generates one short test line per candidate voice (and model) so they can be compared objectively.
// Run: node --env-file=.env tools/audio-gen/voicetest.ts
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { CACHE, ensureRaw, usage } from './lib.ts';

const CANDIDATES = [
  { key: 'lucie', id: 'YxrwjAKoUKULGd0g8K9Y', name: 'Lucie - Support Agent' },
  { key: 'anna', id: 'PSVUmed8NvS8aUA3d5oO', name: 'Anna - Audiobook Narrator' },
  { key: 'audrey', id: 'McVZB9hVxVSk3Equu8EH', name: 'Audrey' },
];
const LINES = ['Prochain arrêt : Sauvenière.', 'Terminus : Place Saint-Lambert. Tous les voyageurs descendent.'];
const MODEL = process.argv[2] ?? 'eleven_multilingual_v2';
const u0 = await usage();
mkdirSync(join(CACHE, 'voicetest'), { recursive: true });
for (const c of CANDIDATES) {
  for (const [i, text] of LINES.entries()) {
    const { file } = await ensureRaw(`voicetest-${c.key}-${i}`, {
      path: `/v1/text-to-speech/${c.id}`,
      query: { output_format: 'mp3_44100_128' },
      body: { text, model_id: MODEL, voice_settings: { stability: 0.65, similarity_boost: 0.8, style: 0, use_speaker_boost: false, speed: 0.97 }, seed: 7 },
      ext: 'mp3',
    });
    copyFileSync(file, join(CACHE, 'voicetest', `${c.key}-${MODEL}-${i}.mp3`));
  }
}
const u1 = await usage();
console.log('credits used by this run:', u1.used - u0.used, `(now ${u1.used}/${u1.limit})`);

// Tries respellings (aliases) for names the model may mispronounce; cached like everything else.
// node --env-file=.env tools/audio-gen/pronunciation-test.ts   then: python3 tools/audio-gen/stt.py out.json .cache/pron/*.mp3
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { TTS_MODEL, VOICE, VOICE_SETTINGS } from './catalog.ts';
import { CACHE, ensureRaw } from './lib.ts';
const V: Record<string, string[]> = {
  guillemins: ['Gare des Guillemins', 'Gare des Guimin', 'Gare des Ghi-mins', 'Gare des Guille-mains'],
  sauveniere: ['Sauvenière', 'Sovenière', 'Sauv-nière', 'Sauve-nière'],
  coronmeuse: ['Coronmeuse', 'Coron-meuse', 'Coronne-meuse', 'Corrone-Meuse'],
  droixhe: ['Droixhe', 'Droiche', 'Droixe', 'Droi-che'],
};
mkdirSync(join(CACHE, 'pron'), { recursive: true });
for (const [k, vs] of Object.entries(V)) for (const [i, v] of vs.entries()) {
  const { file } = await ensureRaw(`pron-${k}-${i}`, { path: `/v1/text-to-speech/${VOICE.id}`, query: { output_format: 'mp3_44100_128' }, body: { text: `Prochain arrêt : ${v}`, model_id: TTS_MODEL, voice_settings: VOICE_SETTINGS, seed: 7 }, ext: 'mp3' });
  copyFileSync(file, join(CACHE, 'pron', `${k}-${i}.mp3`));
}

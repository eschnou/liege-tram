// Read-only account probe: plan, remaining credits, models, voices. Run: node --env-file=.env tools/audio-gen/probe.ts
import { api } from './lib.ts';

const sub = await api('GET', '/v1/user/subscription');
if (!sub.ok) { console.log('subscription refused', sub.status, sub.text.slice(0, 300)); process.exit(1); }
const s = sub.json;
console.log('subscription:', JSON.stringify({ tier: s.tier, status: s.status, used: s.character_count, limit: s.character_limit, resets: s.next_character_count_reset_unix, can_use_instant_voice_cloning: s.can_use_instant_voice_cloning }));
const models = await api('GET', '/v1/models');
if (models.ok) console.log('models:', models.json.filter((m: any) => m.can_do_text_to_speech).map((m: any) => `${m.model_id}${m.languages?.some((l: any) => l.language_id === 'fr') ? '(fr)' : ''}`).join(', '));
const voices = await api('GET', '/v2/voices?page_size=100&include_total_count=true');
if (voices.ok) {
  console.log('voices total', voices.json.total_count);
  for (const v of voices.json.voices) {
    const l = v.labels ?? {};
    const ver = (v.verified_languages ?? []).map((x: any) => x.language).join('/');
    console.log([v.voice_id, v.name, v.category, l.gender, l.age, l.accent, l.descriptive ?? l.description, l.use_case, 'langs=' + ver].join(' | '));
  }
} else console.log('voices refused', voices.status, voices.text.slice(0, 300));

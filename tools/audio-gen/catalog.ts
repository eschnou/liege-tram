// What gets generated. All texts/prompts are sent to ElevenLabs as-is; nothing else about the project is sent.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Req } from './lib.ts';
import { ROOT } from './lib.ts';

export type Kind = 'announcement' | 'sfx' | 'bed' | 'music';
/** Post-processing recipe understood by process.py. */
export interface Post {
  /** announcement: trim + LUFS; oneshot: trim + peak; loop: seamless periodic bed; sustain: attack + sustain loop; music: seamless loop. */
  mode: 'speech' | 'oneshot' | 'loop' | 'sustain' | 'music';
  lufs?: number;
  peakDb?: number;
  /** sustain: loop body [start,end] seconds of the raw clip. */
  body?: [number, number];
  /** loop: cut to a whole number of beats (rhythmic one-shot loops such as beeps) */
  rhythm?: boolean;
  /** high-pass corner (Hz) applied before normalisation, to remove rumble */
  hp?: number;
  /** crossfade seconds for seams */
  xfade?: number;
  bitrate: string;
  stereo?: boolean;
}
export interface Job {
  id: string;
  kind: Kind;
  /** relative path under public/assets/audio */
  out: string;
  text?: string;
  prompt?: string;
  lang?: string;
  req: Req;
  post: Post;
  model: string;
  voice?: string;
  /** estimated credits (informational; the real figure is measured from the subscription endpoint) */
  credits: number | null;
  note?: string;
}

// ───────── voice ─────────
/** Chosen after comparing three French female candidates (see docs in the manifest / report). */
export const VOICE = { id: 'McVZB9hVxVSk3Equu8EH', name: 'Audrey' };
export const TTS_MODEL = 'eleven_multilingual_v2';
export const VOICE_SETTINGS = { stability: 0.7, similarity_boost: 0.8, style: 0, use_speaker_boost: false, speed: 0.97 };
export const ALTERNATIVES = [
  { id: 'YxrwjAKoUKULGd0g8K9Y', name: 'Lucie - Support Agent' },
  { id: 'PSVUmed8NvS8aUA3d5oO', name: 'Anna - Audiobook Narrator' },
];
/** Respelling for names the model mispronounces (alias applied to the spoken text only; the manifest keeps the real text). */
export const SPOKEN: Record<string, string> = { 'Sauvenière': 'Sovenière', 'Droixhe': 'Droiche', 'Coronmeuse': 'Coronne-meuse' };

const tts = (text: string): Req => ({
  path: `/v1/text-to-speech/${VOICE.id}`,
  query: { output_format: 'mp3_44100_128' },
  body: { text: spoken(text), model_id: TTS_MODEL, voice_settings: VOICE_SETTINGS, seed: 7 },
  ext: 'mp3',
});
function spoken(text: string): string {
  let t = text;
  for (const [k, v] of Object.entries(SPOKEN)) t = t.split(k).join(v);
  return t;
}
export const slug = (s: string): string => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const SPEECH: Post = { mode: 'speech', lufs: -18, peakDb: -1.5, bitrate: '64k' };

export function announcementJobs(): Job[] {
  const line = JSON.parse(readFileSync(join(ROOT, 'public/data/line.json'), 'utf8'));
  const names: string[] = line.stations.map((s: { name: string }) => s.name);
  const jobs: Job[] = [];
  const add = (id: string, text: string, note?: string) =>
    jobs.push({ id, kind: 'announcement', out: `announcements/${id}.mp3`, text, lang: 'fr', req: tts(text), post: SPEECH, model: TTS_MODEL, voice: VOICE.name, credits: spoken(text).length, note });
  // exactly the strings src/core/line/line-service.ts emits (emitApproach)
  for (const n of names) add(`next-${slug(n)}`, `Prochain arrêt : ${n}`, 'simulation event text');
  for (const n of names) add(`terminus-${slug(n)}`, `Terminus : ${n}. Tous les voyageurs descendent.`, 'simulation event text');
  // service messages
  add('svc-doors-closing', 'Attention, fermeture des portes.', 'played with the door-closing warning');
  add('svc-welcome-coronmeuse', 'Bienvenue à bord. Ligne T1, direction Coronmeuse.');
  add('svc-welcome-standard', 'Bienvenue à bord. Ligne T1, direction Standard.');
  add('svc-terminus-descendre', 'Terminus, veuillez descendre de la rame.');
  add('svc-ce-tram-terminus', 'Ce tram est terminus. Merci de votre voyage, et à bientôt sur le réseau T.E.C. Liège-Verviers.');
  add('svc-line-t1-coronmeuse', 'Ligne T1, direction Coronmeuse.');
  add('svc-line-t1-standard', 'Ligne T1, direction Standard.');
  add('svc-attention-depart', 'Attention au départ.');
  add('svc-laisser-descendre', 'Merci de laisser descendre avant de monter.');
  add('svc-barres-appui', 'Pour votre sécurité, veuillez vous tenir aux barres d’appui.');
  add('svc-valider', 'N’oubliez pas de valider votre titre de transport.');
  add('svc-correspondance-trains', 'Correspondance avec les trains.');
  add('svc-liberer-portes', 'Veuillez libérer les portes.');
  return jobs;
}

// ───────── sound effects (SFX v3) ─────────
const SFX_MODEL = 'eleven_text_to_sound_v3';
const sfx = (text: string, duration: number, loop = false, influence = 0.5): Req => ({
  path: '/v1/sound-generation',
  query: { output_format: 'mp3_44100_128' },
  body: { text, duration_seconds: duration, prompt_influence: influence, loop, model_id: SFX_MODEL },
  ext: 'mp3',
});
const one = (id: string, kind: Kind, text: string, dur: number, post: Post, loop = false, note?: string): Job => ({
  id, kind, out: `${kind === 'bed' ? 'beds' : 'sfx'}/${id}.mp3`, prompt: text, req: sfx(text, dur, loop), post, model: SFX_MODEL, credits: 40 * dur, note,
});
const ONESHOT: Post = { mode: 'oneshot', peakDb: -3, bitrate: '96k' };
const BED: Post = { mode: 'loop', lufs: -24, peakDb: -3, xfade: 2, bitrate: '80k' };

export function sfxJobs(): Job[] {
  const quiet = ', no background noise, no voices';
  return [
    one('gong-a', 'sfx', 'A single strike of a tram warning gong: a bright, resonant metallic bell hit once with a hammer, clear brass ding-dong tone, natural ring-out' + quiet, 2.5, ONESHOT),
    one('gong-b', 'sfx', 'A single strike of a tram warning bell, slightly lower and rounder brass gong tone, struck once, natural ring-out, dry' + quiet, 2.5, ONESHOT),
    one('gong-pattern', 'sfx', 'Tram warning gong rung rapidly four times in a row, ding ding ding ding, bright brass bell, evenly spaced about 0.3 seconds apart, urgent, dry' + quiet, 3, ONESHOT),
    one('horn', 'sfx', 'Loud electric tram horn: one long steady two-tone blast held for about two seconds then released, harsh electric klaxon, close recording' + quiet, 3, { mode: 'sustain', peakDb: -3, bitrate: '96k' }),
    one('door-warning', 'sfx', 'Rapid electronic warning beeps of a tram door about to close: short sharp high-pitched beeps repeating about three times per second, clean synthetic tone' + quiet, 2, { mode: 'loop', peakDb: -3, bitrate: '96k', xfade: 0.01, rhythm: true }, true, 'loops while the doors are in the warning phase'),
    one('chime-release', 'sfx', 'Short soft two-tone rising electronic chime of a tram, ding-dong, doors unlocked, clean bell-like tone' + quiet, 1.5, ONESHOT),
    one('chime-open', 'sfx', 'A single soft high ding of a tram door-open chime, clean electronic bell tone, short' + quiet, 1.2, ONESHOT),
    one('chime-closed', 'sfx', 'Short two-tone falling electronic chime of a tram, dong-ding, doors closed confirmation, clean bell-like tone' + quiet, 1.2, ONESHOT),
    one('pa-chime', 'sfx', 'Passenger information jingle on a modern tram: a gentle three-note melodic ding-dong-ding on a soft bell-like electronic tone, public transport announcement chime' + quiet, 2.5, ONESHOT),
    one('door-open', 'sfx', 'Sliding plug doors of a modern tram opening: electric motor whirr, short pneumatic hiss, soft thud when fully open, close recording' + quiet, 2.5, ONESHOT),
    one('door-close', 'sfx', 'Double doors of a modern tram closing: electric motor whirr, rubber seals pressing together, solid thump and a latch click at the end, close recording' + quiet, 3, ONESHOT),
  ];
}

export function bedJobs(): Job[] {
  const b = (id: string, text: string, dur = 30): Job => one(id, 'bed', text, dur, BED, true);
  return [
    b('street-day', 'Daytime city street ambience in a European city: steady distant traffic hum, an occasional car passing in the distance, faint urban murmur, no music, nothing close-up, continuous'),
    b('night-city', 'Quiet city at night ambience: very faint distant traffic, soft low urban hum, one distant car now and then, no voices, no music, calm and continuous'),
    { ...b('park', 'Birdsong in a quiet city park on a spring morning: several songbirds, blackbirds and sparrows singing and chirping nearby, leaves rustling softly, no traffic, no engine hum, no voices, no music, continuous'), post: { ...BED, hp: 120 } },
    b('rain-light', 'Light rain falling on the roof of a vehicle heard from inside: soft steady patter of fine raindrops on a metal roof, no thunder, no voices, continuous'),
    b('rain-heavy', 'Heavy rain pouring on the roof of a vehicle heard from inside: loud dense drumming on a metal roof, water streaming, no thunder, no voices, continuous'),
    b('platform', 'Tram station platform ambience: quiet murmur of a few waiting passengers, soft footsteps, faint distant traffic, no music, no intelligible speech, continuous'),
    b('crowd', 'Pedestrian shopping street crowd ambience: many people walking and chatting, indistinct chatter, footsteps on paving stones, distant street noise, no intelligible words, no music, continuous'),
  ];
}

// ───────── music ─────────
export const MUSIC_MODEL = 'music_v2_5';
export const MUSIC_PROMPT =
  'Calm modern ambient electronic instrumental for a quiet tram ride through a European city at dusk. Slow tempo around 70 BPM, warm analog synth pads, soft felt piano notes, gentle deep sub bass, subtle airy shimmer and granular textures, very soft pulse only. Unobtrusive, steady dynamics, no sudden changes, no climax, no intro or outro, no vocals, no drums fills, seamless and loopable.';
export function musicJob(): Job {
  return {
    id: 'landing', kind: 'music', out: 'music/landing.mp3', prompt: MUSIC_PROMPT,
    req: { path: '/v1/music', query: { output_format: 'mp3_44100_128' }, body: { prompt: MUSIC_PROMPT, music_length_ms: 100000, model_id: MUSIC_MODEL, force_instrumental: true }, ext: 'mp3' },
    post: { mode: 'music', lufs: -20, peakDb: -2, xfade: 4, bitrate: '128k', stereo: true }, model: MUSIC_MODEL, credits: null,
  };
}

export function allJobs(): Job[] {
  return [...announcementJobs(), ...sfxJobs(), ...bedJobs(), musicJob()];
}

// ───────── offline-only jobs (never post-processed into public/: not in allJobs / jobs.json) ─────────
/** Teaser video cue (marketing/teaser): the raw master is read from the cache by marketing/teaser/edit.py. */
export const TEASER_PROMPT =
  'Modern cinematic trailer score for a realistic city tram-driving simulator, instrumental, 92 seconds, polished and confident. ' +
  '0:00 to 0:12: quiet atmospheric opening, soft sustained synth pads, a few distant felt piano notes, airy shimmering textures, no drums. ' +
  '0:12: a steady pulse enters, ticking muted synth arpeggio and a low heartbeat sub pulse at 100 BPM, string ostinato slowly building, light percussion. ' +
  '0:45: a clear lift, full cinematic drums and big toms, wide soaring strings, warm brass swells, rising energy, hopeful and heroic. ' +
  '1:12 to 1:24: peak at full intensity, then one huge final orchestral impact hit at 1:24 followed by a short reverberant tail fading out to silence by 1:32. ' +
  'No vocals, no choir, no spoken words.';
export function teaserMusicJob(): Job {
  return {
    id: 'teaser', kind: 'music', out: '', prompt: TEASER_PROMPT,
    req: { path: '/v1/music', query: { output_format: 'mp3_44100_192' }, body: { prompt: TEASER_PROMPT, music_length_ms: 92000, model_id: MUSIC_MODEL, force_instrumental: true }, ext: 'mp3' },
    post: { mode: 'music', bitrate: '192k', stereo: true }, model: MUSIC_MODEL, credits: null, note: 'teaser video cue (not shipped in the app)',
  };
}
export function offlineJobs(): Job[] {
  return [teaserMusicJob()];
}

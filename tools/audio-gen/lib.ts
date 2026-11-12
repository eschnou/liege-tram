// Shared helpers for the offline ElevenLabs audio generator. The key is read from the environment only
// (node --env-file=.env) and never printed or stored. Nothing here is imported by browser code.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const ROOT = join(import.meta.dirname, '..', '..');
export const CACHE = join(ROOT, 'tools', 'audio-gen', '.cache');
export const BASE = 'https://api.elevenlabs.io';

function key(): string {
  const k = process.env.ELEVENLABS_API_KEY;
  if (!k) throw new Error('ELEVENLABS_API_KEY missing: run with node --env-file=.env');
  return k;
}

export interface ApiResult { ok: boolean; status: number; json: any; text: string; bytes?: Buffer }

/** One request, no retries. Returns bytes for audio responses. Errors never include the key. */
export async function api(method: string, path: string, body?: unknown, form?: FormData): Promise<ApiResult> {
  const headers: Record<string, string> = { 'xi-api-key': key() };
  let payload: BodyInit | undefined;
  if (form) payload = form;
  else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + path, { method, headers, body: payload });
  const ct = res.headers.get('content-type') ?? '';
  if (ct.startsWith('audio/') || ct.includes('octet-stream')) {
    return { ok: res.ok, status: res.status, json: null, text: '', bytes: Buffer.from(await res.arrayBuffer()) };
  }
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { ok: res.ok, status: res.status, json, text };
}

export function hash(o: unknown): string {
  return createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 16);
}

export function readJson<T>(p: string, fallback: T): T {
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : fallback;
}
export function writeJson(p: string, o: unknown): void {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(o, null, 2) + '\n');
}

/** Stop-and-report errors: quota / permission refusals must not be worked around. */
export class RefusedError extends Error {}
export function checkRefusal(r: ApiResult, what: string): void {
  if (r.ok) return;
  const msg = `${what}: HTTP ${r.status} ${r.text.slice(0, 300)}`;
  if ([401, 402, 403, 429].includes(r.status) || /quota|credit|permission|subscription|limit/i.test(r.text)) throw new RefusedError(msg);
  throw new Error(msg);
}

// ───────── request cache (idempotency) ─────────
export interface Req { path: string; query?: Record<string, string>; body: Record<string, unknown>; ext: string }
export interface CacheEntry { hash: string; id: string; path: string; body: Record<string, unknown>; query?: Record<string, string>; file: string; bytes: number; at: string }
const INDEX = join(CACHE, 'requests.json');
const RAW = join(CACHE, 'raw');

export function loadIndex(): Record<string, CacheEntry> { return readJson(INDEX, {}); }
export function reqHash(r: Req): string { return hash({ path: r.path, query: r.query ?? {}, body: r.body }); }
export function rawPath(h: string, ext: string): string { return join(RAW, `${h}.${ext}`); }

/** Generate once: skip when the hash is already cached and the file exists. Returns the raw file path. */
export async function ensureRaw(id: string, r: Req, dry = false): Promise<{ file: string; fresh: boolean }> {
  const h = reqHash(r);
  const idx = loadIndex();
  const file = rawPath(h, r.ext);
  if (idx[h] && existsSync(file)) return { file, fresh: false };
  if (dry) return { file, fresh: true };
  const q = r.query ? '?' + new URLSearchParams(r.query).toString() : '';
  const res = await api('POST', r.path + q, r.body);
  checkRefusal(res, `${id} (${r.path})`);
  if (!res.bytes) throw new Error(`${id}: no audio returned`);
  mkdirSync(RAW, { recursive: true });
  writeFileSync(file, res.bytes);
  const again = loadIndex();
  again[h] = { hash: h, id, path: r.path, body: r.body, query: r.query, file: `raw/${h}.${r.ext}`, bytes: res.bytes.length, at: new Date().toISOString() };
  writeJson(INDEX, again);
  return { file, fresh: true };
}

export async function usage(): Promise<{ used: number; limit: number; tier: string }> {
  const r = await api('GET', '/v1/user/subscription');
  checkRefusal(r, 'subscription');
  return { used: r.json.character_count, limit: r.json.character_limit, tier: r.json.tier };
}

/** Lowercase, strip accents/punctuation, unify apostrophes and hyphens: for comparing intended vs recognised text. */
export function norm(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[’‘`]/g, "'").replace(/[-–—]/g, ' ').replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim();
}
export function lev(a: string, b: string): number {
  const m = a.length, n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0]![j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m]![n]!;
}

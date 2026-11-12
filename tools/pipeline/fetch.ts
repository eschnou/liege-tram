/**
 * Cached HTTP access with retry + exponential backoff. Every raw response is stored under
 * tools/pipeline/.cache/ keyed by a hash of the request, so reruns are fully offline.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const CACHE_DIR = join(import.meta.dirname, '.cache');
export const USER_AGENT = 'tram-sim-dev/0.1';

export function cachePath(...parts: string[]): string {
  const p = join(CACHE_DIR, ...parts);
  mkdirSync(dirname(p), { recursive: true });
  return p;
}

export function hashKey(s: string): string {
  return createHash('sha1').update(s).digest('hex').slice(0, 16);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface FetchOpts {
  method?: 'GET' | 'POST';
  body?: string;
  contentType?: string;
  timeoutMs?: number;
  retries?: number;
  /** Validate the payload before caching (throw to retry). */
  validate?: (buf: Buffer) => void;
  quiet?: boolean;
}

/** Fetch raw bytes without cache, with retries. */
export async function fetchRetry(url: string, opts: FetchOpts = {}): Promise<Buffer> {
  const retries = opts.retries ?? 6;
  let delay = 2000;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 300_000);
      const res = await fetch(url, {
        method: opts.method ?? 'GET',
        body: opts.body,
        headers: {
          'User-Agent': USER_AGENT,
          ...(opts.contentType ? { 'Content-Type': opts.contentType } : {}),
        },
        signal: ctl.signal,
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
      const buf = Buffer.from(await res.arrayBuffer());
      opts.validate?.(buf);
      return buf;
    } catch (e) {
      lastErr = e;
      if (attempt < retries) {
        if (!opts.quiet) console.warn(`  fetch failed (${String((e as Error).message ?? e)}), retry ${attempt + 1}/${retries} in ${delay / 1000}s`);
        await sleep(delay);
        delay = Math.min(delay * 2, 60_000);
      }
    }
  }
  throw new Error(`fetch ${url.slice(0, 120)} failed: ${String(lastErr)}`);
}

/** Fetch with a persistent on-disk cache. `name` is a readable prefix for the cache file. */
export async function cachedFetch(name: string, url: string, opts: FetchOpts = {}, ext = 'bin'): Promise<Buffer> {
  const key = hashKey(`${opts.method ?? 'GET'} ${url} ${opts.body ?? ''}`);
  const file = cachePath('http', `${name}-${key}.${ext}`);
  if (existsSync(file)) return readFileSync(file);
  const buf = await fetchRetry(url, opts);
  writeFileSync(file, buf);
  return buf;
}

const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

/** Run an Overpass QL query (cached). Cycles through mirrors with exponential backoff between rounds. */
export async function overpass<T = unknown>(name: string, query: string, maxRounds = 8): Promise<T> {
  const key = hashKey(query);
  const file = cachePath('overpass', `${name}-${key}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as T;
  let lastErr: unknown;
  let wait = 5000;
  for (let round = 0; round < maxRounds; round++) {
    for (const endpoint of OVERPASS) {
      try {
        console.log(`  overpass ${name} via ${new URL(endpoint).host} (round ${round + 1}) …`);
        const buf = await fetchRetry(endpoint, {
          method: 'POST',
          body: 'data=' + encodeURIComponent(query),
          contentType: 'application/x-www-form-urlencoded',
          timeoutMs: 200_000,
          retries: 0,
          quiet: true,
          validate: (b) => {
            const head = b.subarray(0, 200).toString('utf8');
            if (!head.trimStart().startsWith('{')) throw new Error('non-JSON overpass response');
            const j = JSON.parse(b.toString('utf8'));
            if (j.remark && /runtime error|timed out|out of memory/i.test(j.remark)) throw new Error(`overpass remark: ${j.remark}`);
          },
        });
        writeFileSync(file, buf);
        return JSON.parse(buf.toString('utf8')) as T;
      } catch (e) {
        lastErr = e;
        console.warn(`    failed: ${String((e as Error).message ?? e).slice(0, 160)}`);
      }
    }
    if (round < maxRounds - 1) await sleep(wait);
    wait = Math.min(wait * 2, 120_000);
  }
  throw new Error(`overpass ${name} failed: ${String(lastErr)}`);
}

/** Run async jobs with bounded concurrency. */
export async function pool<T, R>(items: T[], concurrency: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

/** True when a query result is already cached (no network). */
export function overpassCached(name: string, query: string): boolean {
  return existsSync(cachePath('overpass', `${name}-${hashKey(query)}.json`));
}

/** True when cachedFetch(name, url) would be served from disk. */
export function isCached(name: string, url: string, opts: FetchOpts = {}, ext = 'bin'): boolean {
  const key = hashKey(`${opts.method ?? 'GET'} ${url} ${opts.body ?? ''}`);
  return existsSync(join(CACHE_DIR, 'http', `${name}-${key}.${ext}`));
}

/** Write a file atomically (temp name in the same directory, then rename) so readers never see a partial file. */
export function writeAtomic(file: string, data: string | Uint8Array): void {
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

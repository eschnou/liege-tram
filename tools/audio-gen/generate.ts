// Idempotent generator. Raw API results are cached by request hash in tools/audio-gen/.cache (reruns skip them),
// then jobs.json is written for process.py. No retries; a quota/permission refusal stops the run.
//   node --env-file=.env tools/audio-gen/generate.ts [--dry] [--kind=announcement|sfx|bed|music] [--only=id,id]
import { join } from 'node:path';
import { allJobs, offlineJobs } from './catalog.ts';
import { CACHE, ensureRaw, RefusedError, reqHash, usage, writeJson } from './lib.ts';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=') as [string, string | undefined]));
const dry = 'dry' in args;
const kinds = args.kind?.split(',');
const only = args.only?.split(',');
const all = allJobs();
// offline-only jobs (teaser music) are generated on request (--only=<id>) and never written to jobs.json
const jobs = [...all, ...offlineJobs().filter((j) => only?.includes(j.id))].filter((j) => (!kinds || kinds.includes(j.kind)) && (!only || only.includes(j.id)));

const est = jobs.reduce((a, j) => a + (j.credits ?? 0), 0);
console.log(`${jobs.length} jobs, estimated credits ${est}${jobs.some((j) => j.credits === null) ? ' (+ music, unmetered estimate)' : ''}`);
const u0 = dry ? null : await usage();
if (u0) console.log(`plan ${u0.tier}, used ${u0.used}/${u0.limit} (${u0.limit - u0.used} remaining)`);
let fresh = 0;
try {
  for (const j of jobs) {
    const r = await ensureRaw(j.id, j.req, dry);
    if (r.fresh) { fresh++; console.log(`${dry ? 'would generate' : 'generated'} ${j.id}`); }
  }
} catch (e) {
  if (e instanceof RefusedError) { console.error('STOP: API refused (quota/permission). Not working around it.\n' + e.message); process.exitCode = 3; }
  else throw e;
}
if (!dry) {
  await new Promise((r) => setTimeout(r, 15000)); // the usage counter lags a few seconds
  const u1 = await usage();
  console.log(`generated ${fresh} new; credits used by this run: ${u1.used - u0!.used} (now ${u1.used}/${u1.limit})`);
}
// job list for post-processing (all jobs, so process.py always sees the whole catalogue)
writeJson(join(CACHE, 'jobs.json'), all.map((j) => ({ ...j, hash: reqHash(j.req), raw: `raw/${reqHash(j.req)}.${j.req.ext}` })));

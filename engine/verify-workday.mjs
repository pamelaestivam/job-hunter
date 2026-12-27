#!/usr/bin/env node
/**
 * verify-workday.mjs: check the pages of the shared list's Workday jobs on Workday's shared address, after the feed's reads are done (2026-12-26).
 *
 *   node engine/verify-workday.mjs --feeds a.json.gz,b.json.gz [--known liveness-*.json.gz,...] --out liveness-workday.json.gz [--budget-min 75]
 *   node engine/verify-workday.mjs --merge liveness-workday.json.gz --into data/liveness.json --feed data/feed/postings.json.gz
 *
 * WHY. An employer's own Workday address refuses a runner after a few pages: on verify-feed run 52001301985, 5,167 of the 6,262 Bay Area jobs with no
 * answer were Workday jobs refused that way. The shared address (wdN.myworkdaysite.com) answers one request every 8 seconds, and only one reader
 * may use it. So this runs as the LAST job of the feed workflow, when no job of it is reading and its concurrency group lets no other start
 * (the owner's yes, 2026-12-26: "the page check uses the same address when no read is running").
 *
 * One lane per Workday server, the lanes at once, each paced by the same scheduler as the sweep. Jobs never answered go first, then the oldest
 * answer; a job with a fresh answer is not asked. The employer's own address is never asked here, a refusal ends its lane, and a job nothing was
 * asked about gets no verdict. The result is its own file, so the page check that runs beside it (verify-feed) cannot overwrite it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { readFeed } from './lib/feed.mjs';
import { loadRegistry } from './lib/registry.mjs';
import { jobKey } from './lib/store.mjs';
import { writeFileAtomic } from './lib/atomic-write.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { scheduler, workdaySharedApiUrl, workdaySharedLaneKey, familyOf } from './lib/politeness.mjs';
import { setWorkdaySharedOnly, setWorkdaySharedRoute, WORKDAY_SHARED_HOST } from './lib/feeds.mjs';
import { LIVE, GONE, CLOSED, UNKNOWN, isFresh, keepsKnownVerdict, mergeLiveness } from './lib/liveness.mjs';
import { adapterJobFor, verifyOne } from './verify-live.mjs';

export const WORKDAY_VERDICTS_FILE = 'liveness-workday.json.gz';
const KNOWN = [LIVE, GONE, CLOSED];

/** The shared lane a job is asked on (`workday:wd5:site`), or null when it is not a Workday job or nothing can address it there. */
export function sharedLaneOf(row, company) {
  if (company?.ats !== 'workday' || !company.host) return null;
  const handle = adapterJobFor(row, company)._enrich;
  if (!handle) return null;
  const own = `https://${company.host}/wday/cxs/${company.tenant}/${company.site}${handle}`;
  const shared = workdaySharedApiUrl(own);
  if (shared) return { lane: familyOf(new URL(shared).host), key: workdaySharedLaneKey(shared, own) };
  const f = familyOf(company.host);
  return f.endsWith(':site') ? { lane: f, key: own } : null;
}

/** The jobs to ask, by lane, the ones that need it most first. Every job left out is counted. */
export function planWorkdayChecks(rows, byCompany, checks, { nowISO }) {
  const lanes = new Map(), left = { not_workday: 0, no_address: 0, fresh: 0 }, seen = new Set();
  for (const r of rows) {
    const key = r.key ?? jobKey(r);
    if (seen.has(key)) continue;
    seen.add(key);
    const company = byCompany.get(r.company_id) ?? null;
    if (company?.ats !== 'workday') { left.not_workday++; continue; }
    const lane = sharedLaneOf({ ...r, key }, company);
    if (!lane) { left.no_address++; continue; }
    const v = checks[key];
    if (KNOWN.includes(v?.state) && isFresh(v, { nowISO })) { left.fresh++; continue; }
    // An answer that has expired is worth less than none only by its age; a job never answered has no age, so it is first.
    const at = KNOWN.includes(v?.state) ? Date.parse(v.checked_at) || 0 : 0;
    (lanes.get(lane.lane) ?? lanes.set(lane.lane, []).get(lane.lane)).push({ row: { ...r, key }, company, lane, at });
  }
  for (const list of lanes.values()) list.sort((a, b) => a.at - b.at);
  return { lanes, left, jobs: seen.size };
}

/** Ask, one lane per server. `verify` and `healthy` are replaceable so the order and the stops can be proved without a network. */
export async function runWorkdayChecks(plan, { nowISO, deadline, now = () => Date.now(), verify = verifyOne, healthy = key => scheduler.healthy(key, 'search'), known = {} } = {}) {
  const checks = {}, by_lane = {};
  await Promise.all([...plan.lanes].map(async ([name, list]) => {
    const c = by_lane[name] = { wanted: list.length, asked: 0, [LIVE]: 0, [GONE]: 0, [CLOSED]: 0, [UNKNOWN]: 0, stopped: null };
    for (const { row, company, lane } of list) {
      if (now() >= deadline) { c.stopped = 'time'; break; }
      if (!healthy(lane.key)) { c.stopped = 'refused'; break; }
      const v = await verify(row, { nowISO: new Date(now()).toISOString(), company, pageRefused: 'only the shared Workday address is asked in this pass' });
      if (v.nothing_asked) continue;
      c.asked++; c[v.state]++;
      if (!keepsKnownVerdict(known[row.key], v)) checks[row.key] = v;
    }
  }));
  return { checks, by_lane };
}

const readVerdicts = path => {
  if (!existsSync(path)) return { checks: {} };
  const buf = readFileSync(path);
  return JSON.parse((path.endsWith('.gz') ? gunzipSync(buf) : buf).toString('utf8'));
};
/** Only the verdicts about jobs the list holds: the file never grows past the list it describes. */
export const onlyListed = (doc, keys) => ({ ...doc, checks: Object.fromEntries(Object.entries(doc?.checks ?? {}).filter(([k]) => keys.has(k))) });

export async function main(argv = process.argv.slice(2)) {
  const arg = k => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
  const rowsOf = paths => paths.filter(p => existsSync(p)).flatMap(p => (readFeed(p).rows ?? []).map(r => ({ ...r, key: jobKey(r) })));
  if (arg('merge')) {
    if (!arg('into') || !arg('feed')) { console.error('verify-workday: --merge needs --into <liveness.json> and --feed <the list>'); return 2; }
    const incoming = onlyListed(readVerdicts(arg('merge')), new Set(rowsOf([arg('feed')]).map(r => r.key)));
    const m = mergeLiveness(readVerdicts(arg('into')), incoming);
    await writeFileAtomic(arg('into'), JSON.stringify(m.doc, null, 2) + '\n');
    console.log(`verify-workday: merged ${JSON.stringify(m.counters)}`);
    return 0;
  }
  const feeds = (arg('feeds') ?? '').split(',').filter(Boolean), out = arg('out');
  if (!feeds.length || !out) { console.error('verify-workday: pass --feeds <list,list> and --out <file>'); return 2; }
  const minutes = Number(arg('budget-min') ?? 75);
  if (!(minutes > 0)) { console.error(`verify-workday: --budget-min ${arg('budget-min')} is not a number of minutes`); return 2; }
  const rows = rowsOf(feeds);
  if (!rows.length) { console.error('verify-workday: none of the lists holds a job'); return 1; }
  const nowISO = new Date().toISOString();
  const registry = await loadRegistry();
  const byCompany = new Map();
  // The lists carry the employer rows they were read with, whichever region's registry that was.
  for (const c of [...feeds.filter(p => existsSync(p)).flatMap(p => readFeed(p).registry ?? []), ...(registry.companies ?? registry)]) byCompany.set(c.id, c);
  const keys = new Set(rows.map(r => r.key));
  const earlier = onlyListed(readVerdicts(out), keys);
  let known = earlier;
  for (const p of (arg('known') ?? '').split(',').filter(Boolean)) known = mergeLiveness(known, readVerdicts(p)).doc;
  const plan = planWorkdayChecks(rows, byCompany, known.checks, { nowISO });
  const deadline = Date.now() + minutes * 60_000;
  setWorkdaySharedRoute(true); setWorkdaySharedOnly(true); scheduler.setDeadline(deadline);
  let run;
  try { run = await runWorkdayChecks(plan, { nowISO, deadline, known: known.checks }); }
  finally { setWorkdaySharedOnly(false); setWorkdaySharedRoute(false); scheduler.setDeadline(null); }
  const doc = { generated_at: nowISO, checks: { ...earlier.checks, ...run.checks }, last_batch: { jobs: plan.jobs, left_out: plan.left, by_lane: run.by_lane, shared_host: { ...WORKDAY_SHARED_HOST } } };
  await writeFileAtomic(out, gzipSync(Buffer.from(JSON.stringify(doc))));
  console.log(JSON.stringify({ verdicts: Object.keys(doc.checks).length, ...doc.last_batch }));
  return 0;
}

if (isEntrypoint(import.meta.url)) runAsCommand(main);

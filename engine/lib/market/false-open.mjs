/**
 * False-open sample (lake integrity round 6, docs/46 section 6.1): of the lake rows we show as open, how many has the employer already closed?
 * The only truth is the employer's own page, fetched by the same classifier every published row goes through (verify-live.mjs verifyOne), so this module only
 * (1) DRAWS a stratified, seeded sample of open lake rows, (2) PACES the page checks (one request per host per HOST_GAP_MS, the politeness floor), and (3) SUMMARISES the
 * verdicts per system and per age with a Wilson interval and a stratified overall rate. `unknown` is never read as dead; the rate is over decided checks only, and the
 * share that could not be decided is printed beside it.
 */
import { createHash } from 'node:crypto';
import { wilson, Z_TWO_SIDED_95 } from '../wilson.mjs';
import { verifyRows } from './verify-queue.mjs';
import { verifyOne, makeBoardCache, IDENTITIES } from '../../verify-live.mjs';
import { BOARD_URL } from '../board-readers.mjs';
import { ROW_PARSERS } from './harvest.mjs';
import { checkRobots } from '../robots.mjs';
import { ADAPTERS } from '../feeds.mjs';
import { netFetch } from '../net-client.mjs';
import { readJsonFileSync } from '../loaders.mjs';
import { writeJsonAtomicSync } from '../atomic-write.mjs';

export const HOST_GAP_MS = 8000;
/** The page check asks with the honest scout identity only (owners' rule: no browser identity). The two earlier samples asked as a browser first; their verdicts are not re-decided. */
export const SAMPLE_IDENTITIES = Object.freeze(IDENTITIES.filter(i => i.label === 'scout'));
/**
 * The control a page verdict needs (lake integrity evaluation 2026-12-22): Gem's own list carried postings whose published address answered 404 to a plain fetch,
 * so "gone" read off a page can be the site's answer to the fetch and not the job's state. For a harvested row of a system whose board list is plain JSON, a gone or
 * closed verdict is checked against that list (one request per board, paced and robots-gated like every other); if the list still carries the posting the verdict
 * becomes unknown, marked `contradicted_by_list`. The list is the employer's own, so it is outside truth for this question, not our record of it.
 */
export const LIST_CONTROL_SYSTEMS = Object.freeze(['greenhouse', 'lever', 'ashby', 'gem', 'bamboohr']);
const splitKey = key => { const a = String(key).split(':'); return { ats: a[0], token: a[1], id: a.slice(2).join(':') }; };
/** Age of a row = days since the board listed it last. The first bucket is inside valid-until (48 h); the rest are past it and shown as plain open today. */
export const AGE_BUCKETS = [['le_2d', 2], ['d2_7', 7], ['d7_30', 30], ['gt_30d', Infinity]];
export const ageBucket = days => AGE_BUCKETS.find(([, max]) => days <= max)[0];
const hashOf = (seed, key) => createHash('sha1').update(`${seed}|${key}`).digest('hex');
const hostOf = u => { try { return new URL(u).host.toLowerCase(); } catch { return ''; } };

/**
 * Draw `n` open default-partition rows: equal allocation over the system x age strata that exist (a stratum smaller than its share gives all it has and the surplus is
 * spread over the larger ones), chosen by a seeded hash so the same lake and seed give the same sample. Population counts per stratum are returned so the summary can weight.
 */
export function drawSample(db, { n = 400, seed = 'lake-false-open-1', nowISO = new Date().toISOString() } = {}) {
  const now = Date.parse(nowISO);
  const strata = new Map();
  for (const r of db.prepare("SELECT key, source, title, employer_name, url, last_seen, board FROM postings WHERE closed_at IS NULL AND partition = 'default' AND url LIKE 'http%'").iterate()) {
    const t = Date.parse(r.last_seen ?? ''); const days = Number.isFinite(t) ? Math.max(0, (now - t) / 86400000) : Infinity;   // an undated row is the oldest bucket, by design
    const cls = r.board ? 'harvest' : 'corpus';   // corpus rows belong to a registered employer (its descriptor can prove live); harvested rows earn live only from declared markup (verify-queue.mjs)
    const id = `${r.source}|${cls}|${ageBucket(days)}`;
    let s = strata.get(id); if (!s) strata.set(id, s = { id, system: r.source, cls, age: ageBucket(days), population: 0, top: [] });
    s.population++;
    const h = hashOf(seed, r.key); s.top.push({ h, r: { key: r.key, title: r.title, employer: r.employer_name, url: r.url, source: r.source, board: r.board, last_seen: r.last_seen } });
    if (s.top.length > 3 * n) { s.top.sort((a, b) => a.h < b.h ? -1 : 1); s.top.length = n; }   // keep memory bounded: only the n smallest hashes of a stratum can ever be drawn
  }
  const list = [...strata.values()].sort((a, b) => a.id < b.id ? -1 : 1);
  const take = new Map(list.map(s => [s.id, 0])); let left = n; let open = list.filter(s => s.population > 0);
  while (left > 0 && open.length) {   // water-filling: equal shares, a small stratum capped at its size
    const share = Math.max(1, Math.floor(left / open.length)); let gave = 0;
    for (const s of open) { const g = Math.min(share, s.population - take.get(s.id), left - gave); take.set(s.id, take.get(s.id) + g); gave += g; if (gave >= left) break; }
    left -= gave; open = open.filter(s => take.get(s.id) < s.population); if (!gave) break;
  }
  const rows = []; const out = [];
  for (const s of list) { s.top.sort((a, b) => a.h < b.h ? -1 : 1); const t = take.get(s.id); for (const x of s.top.slice(0, t)) rows.push({ ...x.r, age: s.age, cls: s.cls }); out.push({ system: s.system, cls: s.cls, age: s.age, population: s.population, drawn: t }); }
  return { seed, now: nowISO, n_requested: n, n_drawn: rows.length, population: list.reduce((a, s) => a + s.population, 0), strata: out, rows };
}

/** The list control as a function (verdict in, verdict out), one board list per board per run. `fetchVia` is the paced fetch; `listFetch` replaces it in tests. */
export function makeListControl({ robotsImpl = checkRobots, fetchVia = netFetch, listFetch = null } = {}) {
  const lists = new Map();
  const boardIds = async (ats, token) => {
    const k = `${ats}:${token}`; if (lists.has(k)) return lists.get(k);
    let ids = null;
    try {
      const url = BOARD_URL[ats](token);
      const gate = await robotsImpl(url, { fetchImpl: fetchVia });
      if (gate?.verdict !== 'disallowed') {   // the same reading of robots.txt as verifyOne: a Disallow is final, an unreadable file is not a refusal
        const res = await (listFetch ?? fetchVia)(url, { headers: { 'user-agent': SAMPLE_IDENTITIES[0]?.ua ?? 'youwork', accept: 'application/json' } });
        if (res && res.ok) { const parsed = ROW_PARSERS[ats](await res.json(), { token }); if (Array.isArray(parsed)) ids = new Set(parsed.map(r => String(r.id))); }
      }
    } catch { ids = null; }
    lists.set(k, ids); return ids;
  };
  return async (r, v) => {
    if (!v || !['gone', 'closed'].includes(v.state) || !r.board) return v;
    const { ats, token, id } = splitKey(r.key); if (!LIST_CONTROL_SYSTEMS.includes(ats)) return v;
    const ids = await boardIds(ats, token);
    if (ids == null) return { ...v, list_control: 'list_unreadable' };
    if (!ids.has(id)) return { ...v, list_control: 'not_listed' };
    return { ...v, state: 'unknown', contradicted_by_list: true, list_control: 'still_listed', page_said: { state: v.state, status: v.status ?? null, reason: v.reason ?? null }, reason: `the board's own list still carries this posting, so the page answer (${v.state}, HTTP ${v.status ?? '?'}) is not the job's state` };
  };
}

/** Apply the list control to verdicts already held (a sample checked before the control existed). One request per host per gapMs. Returns how many were controlled and contradicted. */
export async function controlHeld(rows, results, { gapMs = HOST_GAP_MS, sleep = ms => new Promise(r => setTimeout(r, ms)), clock = () => Date.now(), robotsImpl = checkRobots, listFetch = null, base = netFetch } = {}) {
  const last = new Map();
  const paced = async (u, init) => { const h = hostOf(String(u)); const wait = gapMs - (clock() - (last.get(h) ?? -Infinity)); if (wait > 0) await sleep(wait); last.set(h, clock()); return (listFetch ?? base)(u, init); };
  const control = makeListControl({ robotsImpl, fetchVia: paced });
  const n = { checked: 0, contradicted: 0, not_listed: 0, list_unreadable: 0 };
  for (const r of rows) {
    const v = results[r.key]; if (!v || !['gone', 'closed'].includes(v.state) || v.list_control || !r.board) continue;
    const { ats } = splitKey(r.key); if (!LIST_CONTROL_SYSTEMS.includes(ats)) continue;
    const out = await control(r, v); results[r.key] = out; n.checked++;
    if (out.contradicted_by_list) n.contradicted++; else if (out.list_control === 'not_listed') n.not_listed++; else n.list_unreadable++;
  }
  return n;
}

/**
 * Order the checks so no host is asked twice within gapMs, and wait only when every remaining row's host is still cooling down. A single verdict can send several requests (robots.txt, a second
 * identity, a redirect target, an ATS API host), so every request a verdict makes goes through `pace`, which sleeps until its own host has been quiet for gapMs. `done` = verdicts already held
 * (a rerun skips them); `onProgress(results)` is called every `every` rows so a killed run keeps what it read.
 */
export async function runSample(rows, { gapMs = HOST_GAP_MS, liveness = { checks: {} }, nowISO = new Date().toISOString(), verify, sleep = ms => new Promise(r => setTimeout(r, ms)), clock = () => Date.now(), companies = new Map(), done = {}, onProgress = null, every = 25, verifyOneImpl = verifyOne, robotsImpl = checkRobots, deadlineMs = Infinity, keep = {}, listFetch = null } = {}) {
  const queue = rows.filter(r => !(r.key in done)); const last = new Map(); const out = { ...keep, ...done }; let waited = 0; let n = 0;
  const pace = async host => { const wait = gapMs - (clock() - (last.get(host) ?? -Infinity)); if (wait > 0) { await sleep(wait); waited += wait; } last.set(host, clock()); };
  const shared = makeBoardCache(); const started = clock(); let stopped = false;   // one board cache for the whole run, not one per row
  const pacedFetch = base => async (u, init) => { await pace(hostOf(String(u))); return (base ?? netFetch)(u, init); };
  // robots.txt is cached per origin by checkRobots: only a real GET of it goes through `pace`, so a cached answer costs no wait
  // The detail route (a second request to the hiring system) waits its turn like every other request of this run; it used to go out unpaced.
  const pacedDetail = o => async (company, job) => { await pace(company?.host ?? hostOf(job.apply_url)); const a = ADAPTERS[company.ats]; return (a.verifyDetail ?? a.enrich).call(a, company, job); };
  const real = verify ?? ((job, o) => verifyOneImpl(job, { ...o, identities: SAMPLE_IDENTITIES, board: shared, enrichImpl: pacedDetail(o), fetchImpl: pacedFetch(o.fetchImpl), robotsImpl: u => robotsImpl(u, { fetchImpl: pacedFetch(o.fetchImpl) }) }));
  const control = makeListControl({ robotsImpl, fetchVia: pacedFetch(null), listFetch });

  while (queue.length) {
    const now = clock(); if (now - started > deadlineMs) { stopped = true; break; }
    const i = queue.findIndex(r => now - (last.get(hostOf(r.url)) ?? -Infinity) >= gapMs);
    if (i < 0) { const wait = Math.min(...queue.map(r => gapMs - (now - (last.get(hostOf(r.url)) ?? -Infinity)))); await sleep(Math.max(50, wait)); waited += Math.max(50, wait); continue; }
    const r = queue.splice(i, 1)[0];
    const res = await verifyRows([r], liveness, { nowISO, companies, verify: real });
    out[r.key] = await control(r, res.checks[r.key]); n++; last.set(hostOf(r.url), clock());   // the scheduler's own floor (the pacing wrapper stamps each real request earlier)
    if (onProgress && n % every === 0) onProgress(out);
  }
  return { results: out, waited_ms: waited, stopped_at_deadline: stopped, not_asked: queue.length };
}

const interval = (k, n) => { const w = wilson(k, n, { z: Z_TWO_SIDED_95 }); return n ? { k, n, p: Math.round(1000 * k / n) / 10, lower: Math.round(1000 * w.lower) / 10, upper: Math.round(1000 * w.upper) / 10 } : { k, n, p: null, lower: null, upper: null }; };

/** Stratified rate over a set of strata: weight = open rows held, only strata with decided checks, finite-population correction for a stratum that was (nearly) fully sampled, bound clamped to 0..100. */
function stratified(strataList, byStratum, { unknownIsLive = false } = {}) {
  let W = 0; let P = 0; for (const s of strataList) P += s.population;
  const dn = t => unknownIsLive ? t.asked : t.live + t.gone + t.closed;
  const live = strataList.filter(s => { const t = byStratum.get(s.id); return t && dn(t) > 0; });
  for (const s of live) W += s.population;
  if (!W) return { false_open_pct: null, lower: null, upper: null, population_covered: 0, population: P, covered_share_pct: 0 };
  let p = 0; let v = 0;
  for (const s of live) { const t = byStratum.get(s.id); const d = dn(t); const w = s.population / W; const ph = (t.gone + t.closed) / d; p += w * ph; const pa = (t.gone + t.closed + 0.5) / (d + 1); const fpc = Math.max(0, 1 - Math.min(d, s.population) / s.population); v += w * w * pa * (1 - pa) / d * fpc; }
  const se = Math.sqrt(v); const r1 = x => Math.round(1000 * x) / 10;
  return { false_open_pct: r1(p), lower: Math.max(0, r1(p - 1.96 * se)), upper: Math.min(100, r1(p + 1.96 * se)), population_covered: W, population: P, covered_share_pct: Math.round(1000 * W / P) / 10 };
}

/** sample = what drawSample returned; results = { key: verdict }. The headline is the STRATIFIED rate, reported separately for corpus rows (a registered employer's descriptor can prove live) and harvested rows (live only from declared markup, so live is under-counted by construction and the rate is an UPPER bound). */
export function summarize(sample, results) {
  const tally = () => ({ asked: 0, live: 0, gone: 0, closed: 0, unknown: 0, contradicted_by_list: 0 });
  const bySys = {}; const byAge = {}; const byCls = {}; const byStratum = new Map(); const total = tally(); let no_result = 0;
  for (const r of sample.rows) {
    const v = results[r.key]; if (!v) { no_result++; continue; } const st = ['live', 'gone', 'closed'].includes(v.state) ? v.state : 'unknown';
    const sid = `${r.source}|${r.cls}|${r.age}`;
    for (const t of [total, (bySys[r.source] ??= tally()), (byAge[r.age] ??= tally()), (byCls[r.cls] ??= tally()), (byStratum.get(sid) ?? (byStratum.set(sid, tally()), byStratum.get(sid)))]) { t.asked++; t[st]++; if (v.contradicted_by_list) t.contradicted_by_list++; }
  }
  const sid = s => `${s.system}|${s.cls}|${s.age}`; const strata = sample.strata.map(s => ({ ...s, id: sid(s) }));
  const fin = t => { const decided = t.live + t.gone + t.closed; return { ...t, decided, undecided_pct: t.asked ? Math.round(1000 * t.unknown / t.asked) / 10 : null, false_open: interval(t.gone + t.closed, decided) }; };
  const sub = f => strata.filter(f);
  return { n_asked: total.asked, no_result,
    headline_stratified: { all: stratified(strata, byStratum), corpus_registered: stratified(sub(s => s.cls === 'corpus'), byStratum), harvested_upper_bound: stratified(sub(s => s.cls === 'harvest'), byStratum) },
    lower_bound_if_unknown_is_live: stratified(strata, byStratum, { unknownIsLive: true }),
    sample_rate_not_population: fin(total), by_class: Object.fromEntries(Object.entries(byCls).map(([k, t]) => [k, fin(t)])),
    by_system: Object.fromEntries(Object.entries(bySys).sort().map(([k, t]) => [k, { ...fin(t), stratified: stratified(sub(s => s.system === k), byStratum) }])),
    by_age: Object.fromEntries(AGE_BUCKETS.map(([k]) => [k, byAge[k] ? { ...fin(byAge[k]), stratified: stratified(sub(s => s.age === k), byStratum) } : null])),
    method: 'strata = system x class x age, weighted by open rows held; decided checks only; normal bound with finite-population correction, clamped to 0..100',
    caveat: 'unknown (a refused page, a length-only read of a harvested employer, a timeout) is never counted as dead; harvested rows can earn live only from declared posting markup while a 404 or closed phrase still decides, so their rate is an upper bound; the markup-norm defence against a generic dead-page template is off here, so a registered mixed-markup employer (Meta, Google) may read live too often' };
}

/**
 * Page-check a drawn sample from its file into a results file, resumably: verdicts of the SAME draw are kept, rows never asked come first, and undecided ones are
 * asked again only after them (a system that cannot be page-checked would otherwise eat every run). Returns counts only.
 */
export async function runSampleFile(samplePath, outPath, { companies = new Map(), deadlineMs = 80 * 60 * 1000 } = {}) {
  const sample = readJsonFileSync(samplePath, null);
  if (!sample?.rows) throw new Error(`no sample at ${samplePath}`);
  const prev = readJsonFileSync(outPath, null);
  const held = prev && prev.sample_seed === sample.seed && prev.sample_now === sample.now ? prev.results ?? {} : {};
  // verdicts held from before the list control existed get it now (a gone page answer whose board still lists the posting is not a closed job: evaluation 2026-12-22)
  const controlled = await controlHeld(sample.rows, held);
  const done = Object.fromEntries(Object.entries(held).filter(([, v]) => v?.state !== 'unknown'));
  sample.rows = [...sample.rows.filter(r => !(r.key in held)), ...sample.rows.filter(r => r.key in held && !(r.key in done))];
  const doc = (results, extra = {}) => ({ at: new Date().toISOString(), sample_seed: sample.seed, sample_now: sample.now, n: Object.keys(results).length, ...extra, results });
  const save = results => writeJsonAtomicSync(outPath, doc(results), { verifyJson: true });
  const run = await runSample(sample.rows, { companies, done, keep: held, onProgress: save, deadlineMs });
  writeJsonAtomicSync(outPath, doc(run.results, { waited_ms: run.waited_ms }), { verifyJson: true });
  const sm = summarize(sample, run.results);
  return { list_control_on_held: controlled, asked: sm.n_asked, no_result: sm.no_result, headline: sm.headline_stratified, sample_rate: sm.sample_rate_not_population.false_open };
}

/**
 * shared-reads.mjs: one job of the shared feed reads an employer, and the other two use what it read (2026-12-26).
 *
 * WHY. The feed has three jobs (Bay Area, remote, extended). Until this file each read every employer itself, all at the same hour. Two things were
 * wrong with that, measured on feed run 51998840433:
 *   - The feed's Bay Area region IS the whole Bay Area, San Francisco included, so the extended job asked 545 employers the same question the Bay
 *     Area job was asking them at that moment (668 employers in its list, 123 of them its own), and the busy ones refused both.
 *   - Workday's shared address may be asked by one process only (8 seconds between requests). The Bay Area job is that one, so the remote job left 87
 *     of 133 Workday employers unread and the extended job 73, nearly all of which the Bay Area job had read minutes earlier.
 *
 * HOW. The Bay Area job writes its list (postings.json.gz) and this file beside it (shared-reads.json.gz): each employer's own count of its jobs, and
 * the REMOTE seats of the Workday employers, which it asked for with one more question per employer (feeds.mjs workday._listRemote). The jobs
 * run one after another (feed.yml), and the later two take an employer from here when it was read here, and ask the employer themselves only
 * when it was not. Nothing is asked twice, and an employer that refused the first job is asked once more, later, by another machine.
 *
 * An adopted read says exactly what the first read said: whole stays whole (so a job gone from it can close), a cut read stays cut (closes nothing).
 * WHOLE BOARDS (2026-12-28). Eightfold's employers are one vendor's servers: on run 52163632670 the remote job walked NVIDIA's board a second time and NVIDIA,
 * Lam, Qualcomm and Micron then refused it. The Bay Area job reads such a board whole anyway, so it hands every row over as listed (`whole`), and the
 * remote job decides which are remote exactly as if it had asked. Those rows keep no `read_route`: the remote job reads the few descriptions itself. A board
 * cut short, or asked for one place only, is not handed over.
 *
 * Rows keep `read_route: 'shared_read'`, and their descriptions are the first job's work, never asked for again (feeds.mjs enrichWouldFetch).
 */
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { feedIndex, feedRow } from './feed.mjs';

export const SHARED_READS_FILE = 'shared-reads.json.gz';
export const SHARED_READS_VERSION = 1;
/** Older than this and the employer is asked again: the jobs run in one workflow, so a usable file is minutes to a few hours old. */
export const SHARED_READS_MAX_HOURS = 12;
/** What lib/own-counts.mjs needs to know about an employer's own number of jobs, copied with the read it describes. */
const COUNT_FIELDS = ['board_reported', 'selection', 'incremental', 'board_complete'];

/** The values of one filter in an employer's own Workday catalogue as [{ id, label, count }], wherever it is nested. Null when it has no such filter. */
export function facetValues(catalogue, param) {
  const out = new Map(); let found = false;
  walkFacets(catalogue, (p, v) => { if (p !== param) return; found = true; if (!out.has(v.id)) out.set(v.id, v); });
  return found ? [...out.values()] : null;
}

function walkFacets(node, each, param = null) {
  for (const f of Array.isArray(node) ? node : []) {
    const p = f?.facetParameter ?? param;
    if (Array.isArray(f?.values)) { walkFacets(f.values, each, p); continue; }
    if (p && f?.id && f?.descriptor) each(p, { id: f.id, label: String(f.descriptor), count: Number.isFinite(f.count) ? f.count : null });
  }
}

const PLACE_FILTER = /location|region|country|state|city/i;
const REMOTE_TYPE_FILTER = /remote/i;
const SAYS_REMOTE = /^\W*(?:fully |100% ?)?(?:remote|virtual|work from home|home[- ]based|tele(?:work|commut))/i;
const SAYS_OFFICE = /hybrid|on-? ?site|office|in[- ]person|\bnot\b|\bnon|ineligible|flex|field|^\W*no\b/i;
/** "Remote or Hybrid": some of these seats are remote, so they are asked for, and each row carries the employer's own words, never "Remote". */
const SAYS_EITHER = /^\W*(?:remote\s*(?:or|and|\/|&)\s*hybrid|hybrid\s*(?:or|and|\/|&)\s*remote)\W*$/i;
/** A yes-or-no filter named "Remote" (Target: isRemote, False 10,146 and True 18). */
const YES = /^\W*(?:true|yes)\W*$/i, NO = /^\W*(?:false|no)\W*$/i;
/**
 * The questions that ask an employer for its remote seats, from its own filter list: every place filter that names remote places ("California -
 * Remote"), and the separate "Remote type" filter some employers have. `names_places` says whether the list has a place filter at all;
 * `not_understood` lists the values of a "Remote type" filter that say neither remote nor office: such a read is never called whole.
 * `word` is what a row found by a "Remote type" question says about itself. A yes-or-no filter is asked last: a seat
 * the worded filter already gave keeps the words of that one.
 */
export function remoteFacetQueries(catalogue, { isRemote }) {
  const places = new Map(), types = new Map(), either = new Map(), yes = new Map(), not_understood = []; let names_places = false;
  const add = (m, p, v) => (m.get(p) ?? m.set(p, []).get(p)).push(v);
  walkFacets(catalogue, (p, v) => {
    if (REMOTE_TYPE_FILTER.test(p)) { if (SAYS_EITHER.test(v.label)) return add(either, p, v); if (YES.test(v.label)) return add(yes, p, v); if (NO.test(v.label) || SAYS_OFFICE.test(v.label)) return; if (SAYS_REMOTE.test(v.label)) add(types, p, v); else not_understood.push(v.label); return; }
    if (!PLACE_FILTER.test(p)) return;
    names_places = true;
    if (isRemote(v.label)) add(places, p, v);
  });
  const ask = (kind, word) => ([param, vs]) => ({ kind, param, ...(kind === 'remote_type' ? { word: word ?? vs[0].label.trim() } : {}), values: [...new Set(vs.map(v => v.id))], labels: vs.map(v => v.label) });
  return { names_places, not_understood, queries: [...[...places].sort((a, b) => b[1].length - a[1].length).map(ask('place')), ...[...types].map(ask('remote_type', 'Remote')), ...[...either].map(ask('remote_type')),
    ...[...yes].map(ask('remote_type', 'Remote'))] };
}

/**
 * The remote rows whose descriptions the first job still has to read. A seat that is also in its own list (a remote seat with an office in the
 * area) is read once, there: when that copy still says remote the later job takes it from the list, otherwise the two rows are paired and
 * `settle` copies the description over after it was read. Returns { rows, settle }.
 */
export function remoteRowsToRead(remoteReads, own, { keyOf, isRemote, namesNoPlace = () => false }) {
  const mine = new Map(own.map(j => [keyOf(j), j])), rows = [], pairs = [];
  for (const r of remoteReads.values()) for (const j of r.jobs ?? []) {
    const twin = mine.get(keyOf(j));
    if (!twin) rows.push(j); else if (twin !== j) pairs.push([j, twin]);
  }
  return { rows, settle() {
    for (const [j, twin] of pairs) if (String(twin.description ?? '').length > String(j.description ?? '').length) j.description = twin.description;
    // The detail page names the office and not the "Remote type", so a seat known to be remote by that filter keeps the word.
    for (const r of remoteReads.values()) for (const j of r.jobs ?? []) if ((j.remote_type || (j._remote_place && namesNoPlace(j.location_raw))) && !isRemote(j.location_raw)) j.location_raw = [...[j.location_raw].flat().filter(Boolean), typeof j.remote_type === 'string' ? j.remote_type : 'Remote'];
  } };
}

/** Take the remote reads off the results (they are not this region's rows) and keep them for the file. */
export function takeRemoteReads(results) {
  const out = new Map();
  for (const r of results) if (r?.remote_read) { out.set(r.company, r.remote_read); delete r.remote_read; }
  return out;
}

/**
 * The remote-only Workday employers the first job asks (registry rows), the ones without an answer in the last run's file first, so a run that is cut
 * reaches the others next time. `previous` is that file or null. Pure.
 */
export function remoteOnlyOrder(rows, previous = null) {
  const answered = c => ['full', 'partial'].includes(previous?.remote?.employers?.[c.id]?.state);
  const wd = rows.filter(c => c.ats === 'workday' && c.host && c.tenant && c.site);
  return [...wd.filter(c => !answered(c)), ...wd.filter(answered)];
}

/** What asking them came to. One whose request was never sent (no time left on its server, or the server had refused) is `not_reached`, not asked. */
export function remoteOnlyCount(rows, reads) {
  const got = rows.map(c => reads.get(c.id)).filter(r => r && (r.ok || !/^skipped:/.test(r.error ?? '')));
  const ok = got.filter(r => r.ok);
  return { employers: rows.length, asked: got.length, answered: ok.length, rows: ok.reduce((n, r) => n + r.jobs.length, 0), not_reached: rows.length - got.length };
}

/** The whole boards the first job read, as listed, off the results and kept for the file. */
export function takeWholeReads(results) {
  const out = new Map();
  for (const r of results) if (r?.whole_read) { if (r.ok && !r.truncated) out.set(r.company, r.whole_read); delete r.whole_read; }
  return out;
}

/** Jobs the first job's ledger closed this recently are never held by a later one, which holds what it cannot see closed for up to 45 days. */
export const CLOSED_DAYS = 60;

/** Build the file. `perCompany` is health.per_company of the same run, `seen` the ledger it started from. Pure. */
export function buildSharedReads({ generatedAt, perCompany = [], remoteReads = new Map(), wholeReads = new Map(), boards = null, producedBy = null, seen = {}, runId = null }) {
  const closed = Object.entries(seen).filter(([, v]) => v?.closed && Date.parse(generatedAt) - Date.parse(v.closed_at) < CLOSED_DAYS * 864e5).map(([k]) => k);
  const counts = {}, employers = {}, rows = [];
  for (const e of perCompany) counts[e.company] = Object.fromEntries(COUNT_FIELDS.filter(k => e[k] != null).map(k => [k, e[k]]));
  for (const [id, r] of remoteReads) {
    employers[id] = r.ok ? { state: r.truncated ? 'partial' : 'full', ...(r.truncated ? { reason: String(r.truncated_reason ?? 'cut').slice(0, 200) } : {}), from: r.from, read: r.jobs.length, ...(r.board_reported ? { board_reported: r.board_reported } : {}) }
      : { state: 'failed', reason: String(r.error ?? 'did not answer').slice(0, 200) };
    for (const j of r.jobs ?? []) rows.push(feedRow(j));
  }
  const by_state = {};
  for (const e of Object.values(employers)) by_state[e.state] = (by_state[e.state] ?? 0) + 1;
  return { version: SHARED_READS_VERSION, generated_at: generatedAt, run_id: runId, produced_by_commit: producedBy, counts, closed, remote: { employers, rows },
    whole: Object.fromEntries([...wholeReads].map(([id, w]) => [id, { route: w.route ?? null, board_reported: w.board_reported ?? null, rows: w.jobs.map(feedRow) }])),
    ...(boards ? { board_memory: boards } : {}),   // every job of the boards read from an address file, without its text: the next read asks only for what changed (lib/address-file.mjs)
    summary: { whole_boards: wholeReads.size, whole_rows: [...wholeReads.values()].reduce((n, w) => n + w.jobs.length, 0), remote_rows: rows.length, remote_employers: by_state, no_description: rows.filter(r => String(r.description ?? '').length < 200).length } };
}
export const encodeSharedReads = doc => gzipSync(Buffer.from(JSON.stringify(doc)));

/** The file of a later job: only its board memory (lib/address-file.mjs joinBoardMemory), in the same envelope, so the same reader opens it. */
export const boardMemoryDoc = ({ generatedAt, boards, runId = null }) => ({ version: SHARED_READS_VERSION, generated_at: generatedAt, run_id: runId, board_memory: boards });

/** The file, or null when it is missing, unreadable or another version (the later jobs then read every employer themselves, as before). */
export function readSharedReads(path, { log = () => {} } = {}) {
  if (!path || !existsSync(path)) return null;
  try {
    const doc = JSON.parse(gunzipSync(readFileSync(path)).toString('utf8'));
    if (doc.version !== SHARED_READS_VERSION) throw new Error(`version ${doc.version}, this engine reads ${SHARED_READS_VERSION}`);
    return doc;
  } catch (e) { log(`▸ shared reads: the file is unreadable and nothing is taken from it: ${e.message}`); return null; }
}

/**
 * The reader the later jobs ask first: `(company) => a listJobs result, or null` (null = ask the employer). `bay` is the Bay Area list just
 * published, `reads` this file, both of one run. Region `extended` takes every employer the Bay Area list read (the same area); region
 * `remote` takes the Workday employers, from the remote question, and the boards the first job read whole.
 */
export function sharedReader({ region, bay, reads, isRemote = () => true, runId = null, now = Date.now(), log = () => {} }) {
  const none = why => { log(`▸ shared reads: ${why}; every employer is asked by this job`); return Object.assign(() => null, { why }); };
  if (region !== 'extended' && region !== 'remote') return none('this region takes nothing from another');
  if (!bay || !reads) return none('no Bay Area read to take from');
  if (bay.generated_at !== reads.generated_at) return none(`the list (${bay.generated_at}) and the reads (${reads.generated_at}) are from different runs`);
  // Runs are six hours apart, so the last run's files are still young when this run's Bay Area job has failed: taking them would print an old read
  // under a new date (review 2026-12-26).
  if (runId && reads.run_id !== runId) return none('the Bay Area job of this run published nothing');
  const age = (now - Date.parse(bay.generated_at)) / 36e5;
  if (!(age <= SHARED_READS_MAX_HOURS)) return none(`the Bay Area read is ${Math.round(age)} hours old`);
  const index = feedIndex(bay);
  const remoteRows = Map.groupBy ? Map.groupBy(reads.remote.rows, r => r.company_id) : groupBy(reads.remote.rows);
  const mark = r => ({ ...r, _enrich: r.ats_handle ?? null, read_route: 'shared_read' });
  return company => {
    const id = company.id;
    if (region === 'extended') {
      const state = bay.employers?.[id]?.state;
      if (state !== 'full' && state !== 'partial') return null;
      const r = index.resultFor(id);
      return { ...r, ...(reads.counts[id] ?? {}), jobs: r.jobs.map(mark), read_route: 'shared_read', shared_from: bay.region };
    }
    const w = reads.whole?.[id];
    if (w) {
      if (w.route) company.eightfold_route = w.route;   // its description route follows the list's, which this job never asked (feeds.mjs eightfold.enrich)
      return { ok: true, company: id, ms: 0, jobs: w.rows.map(r => ({ ...r, _enrich: r.ats_handle ?? null, _position_id: r.ats_position_id ?? null })), shared_from: bay.region, truncated: false, location_scoped: false, ...(w.board_reported ? { board_reported: w.board_reported } : {}) };
    }
    if (company.ats !== 'workday') return null;
    const e = reads.remote.employers[id];
    if (!e || e.state === 'failed') return null;
    // A seat that is remote AND has an office in the area sits in the Bay Area list, with the description read there.
    const local = index.resultFor(id).jobs.filter(r => isRemote(r.location_raw));
    const seen = new Set(local.map(r => String(r.ats_id)));
    const jobs = [...local, ...(remoteRows.get(id) ?? []).filter(r => !seen.has(String(r.ats_id)))].map(mark);
    return { ok: true, company: id, ms: 0, jobs, read_route: 'shared_read', shared_from: bay.region, ...(e.from ? { remote_from: e.from } : {}), ...(e.board_reported ? { board_reported: e.board_reported } : {}),
      ...(e.state === 'partial' ? { truncated: true, truncated_reason: e.reason } : {}) };
  };
}
const groupBy = rows => { const m = new Map(); for (const r of rows) (m.get(r.company_id) ?? m.set(r.company_id, []).get(r.company_id)).push(r); return m; };

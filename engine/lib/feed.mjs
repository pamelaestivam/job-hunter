/**
 * feed.mjs: the shared postings feed, one definition of its format, its writer and its reader.
 *
 * Why it exists (the owners, 2026-12-12): one public sweep reads every employer once a day and publishes what it read; each
 * client scores that feed against their own private profile in their own repository. No client key is stored anywhere and no
 * runner opens a private repository. The sweep's reading is therefore shared, and everything personal (the commute box, the
 * tracks, the score) happens on the client's side.
 *
 * WRITE (the public sweep, `scout.mjs --emit-feed`): after the commute gate, enrichment and the held corpus, every posting the
 * sweep holds is written in the pipeline's raw shape (what an adapter returns), with everything derived from the sweep's own
 * profile removed (score, band, box verdict, pick code), plus one record per employer saying whether it was read in full.
 *
 * READ (a client's search, YOUWORK_FEED=<file>): lib/feeds.mjs listJobs serves each employer's postings from the feed instead of
 * the network, and enrichJob returns the posting unchanged (the feed already holds the description). The client's own title
 * gate, commute box, scoring, ledger and digest then run exactly as for any sweep. An employer the shared sweep did not read in
 * full is served as a truncated read, so the client's own search never expires a requisition on the strength of a partial read.
 *
 * Counters on both sides: the writer reports rows written and employers by state; the reader reports rows served per employer
 * and employers absent from the feed, so a client search that read nothing says why.
 */
import { gunzipSync, gzipSync } from 'node:zlib';
import { existsSync, readFileSync } from 'node:fs';
import { knownOutage, outageText } from './outage.mjs';

export const FEED_VERSION = 1;
export const FEED_FILE = 'postings.json.gz';
/** The Bay Area region keeps the original file name; another region (remote, extended) publishes beside it as postings-<region>.json.gz. */
export const feedFileFor = region => (!region || region === 'bay-area') ? FEED_FILE : `postings-${String(region).replace(/[^a-z0-9-]/gi, '')}.json.gz`;
/** The regions the shared feed publishes. */
export const FEED_REGIONS = Object.freeze(['bay-area', 'remote', 'extended']);

/**
 * One employer as the feed (and the public employer list) publishes it: how to READ it, nothing about why it matters to anyone.
 * KEEP is an allowlist, so a registry field added later stays private until someone decides it is operational; tier, tracks,
 * notes and evidence never leave (a client's own judgment). Prose keys are removed at every depth of a descriptor.
 */
const KEEP = ['form_link', 'id', 'name', 'ats', 'host', 'tenant', 'site', 'sites', 'token', 'domain', 'eightfold_route', 'address_file', 'careers_url', 'descriptor', 'search_template',
  'location_facets', 'locations', 'radius_miles', 'max_offset', 'max_offset_scoped', 'max_pages', 'max_ms', 'page_pause_ms', 'page_vendor',
  'merged_into', 'terminal', 'second_board'];
const FACET_KEEP = ['param', 'values', 'granularity'];
const DESCRIPTOR_DROP = /^(note|hypothesis|confidence|keyword_history|probe_sample|\$.*|.*_note|.*_comment|.*_why)$/;

/** Prose keys are removed at every depth of a descriptor (a pagination block carries its own `$max_pages_comment`). */
const strip = v => Array.isArray(v) ? v.map(strip)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !DESCRIPTOR_DROP.test(k)).map(([k, x]) => [k, strip(x)]))
  : v;

export function publicRow(c) {
  const out = {};
  for (const k of KEEP) if (c[k] !== undefined) out[k] = c[k];
  if (c.confidence === 'unverified') out.confidence = c.confidence;   // which rows the monthly repair looks at (evidence.yml); the other labels stay here
  if (out.location_facets) out.location_facets = Object.fromEntries(FACET_KEEP.filter(k => c.location_facets[k] !== undefined).map(k => [k, c.location_facets[k]]));
  if (out.descriptor) out.descriptor = strip(c.descriptor);
  // The employer's own careers site as a second way to read it (lib/second-board.mjs): how to read it is operational, the evidence prose is not.
  if (out.second_board) out.second_board = { kind: c.second_board.kind, descriptor: strip(c.second_board.descriptor) };
  return out;
}


/** Fields derived from the sweep's own profile, box or ledger: never published, always recomputed by the reader. */
const DERIVED = new Set(['geo', 'fit', 'key', 'pick_id', 'rescued', 'liveness', 'first_seen', 'held_from', 'band', 'campaign',
  'location', 'pulse_added_at', 'score', 'track', 'read_route', 'held_reason']);

/** One posting as the feed publishes it: the raw pipeline shape, no adapter-private state, nothing derived. */
export function feedRow(j) {
  const out = {};
  for (const [k, v] of Object.entries(j)) {
    if (k.startsWith('_') || DERIVED.has(k)) continue;
    out[k] = v;
  }
  // The handle the employer's detail route needs. Private to the adapter in the pipeline (`_enrich`), public in the published shape
  // (`ats_handle`, payloadRowsStage), and dropped here until 2026-12-25: every row a client took from the shared list answered "this row predates
  // ats_handle" on the page check's second route (7,372 Bay Area verdicts that day, 175 of them on her own list). A client never fetches with it
  // during a search (feeds.mjs enrichWouldFetch is false when a feed is read); verify-live does, one posting at a time.
  const handle = j._enrich ?? j.ats_handle, position = j._position_id ?? j.ats_position_id;
  if (handle != null) out.ats_handle = handle;
  if (position != null) out.ats_position_id = position;
  if (out.location_raw === undefined && j.location !== undefined) out.location_raw = j.location;
  if (out.ats_id === undefined && typeof j.key === 'string' && j.company_id) out.ats_id = j.key.slice(j.company_id.length + 1);
  return out;
}

/**
 * Whether the shared sweep read an employer in full. `readInFull` is scout's own predicate (readInFullResult), passed in so the
 * feed does not carry a second definition of it.
 */
export function employerState(r, readInFull, { ats = null } = {}) {
  if (!r) return { state: 'absent' };
  if (!r.ok) {
    const outage = knownOutage({ company: r.company, ats, error: r.error });
    return { state: 'failed', reason: `${outage ? `${outageText(outage)}: ` : ''}${String(r.error ?? 'did not answer')}`.slice(0, 300), ...(outage ? { outage } : {}) };
  }
  if (r.skipped) return { state: 'skipped', reason: String(r.skipped).slice(0, 200) };
  // How many postings the board answered with, whatever area they are in; an incremental read is only what changed, so it says nothing.
  const read = Array.isArray(r.jobs) && !r.incremental ? { read: r.jobs.length } : {};
  if (readInFull(r)) return { state: 'full', ...read };
  // Its complete list was read and every job on it is already known, so only what changed was fetched. It stays "partial" (nothing may be closed
  // by its silence), and it says so instead of looking like a gap: 17 of 28 partial employers on feed run 51998840433.
  if (knownWhole(r)) return { state: 'partial', known_whole: true, reason: KNOWN_WHOLE };
  return { state: 'partial', reason: String(r.truncated_reason ?? r.board_incomplete_why ?? 'not read in full').slice(0, 200), ...read };
}

/** Exported because lib/employer-state.mjs reads this sentence as "nothing is missing" (partialCauses). */
export const KNOWN_WHOLE = 'its complete list was read and every job on it is already known';
export function knownWhole(r) {
  if (r?.ok && r.truncated_reason === KNOWN_WHOLE) return true;   // taken from another region's list, which said so
  const s = r?.selection;
  return !!(r?.ok && r.incremental && (r.board_complete || (s?.stated_total > 0 && s.total >= s.stated_total)) && !r.truncated && !r.skipped && s && !s.never_read_left && !s.skipped_waiting && !(r.detail_reads?.refused || r.detail_reads?.unparsed));
}

/**
 * The postings a board answered with that this feed does not carry (outside its area, or a filter took them), as employer id -> posting ids.
 *
 * Found 2026-12-25 on the first refresh from a fresh feed: the client reads "absent from an employer read in full" as "the employer closed
 * it", and the feed file holds only the rows that passed its own area check, so 10 of 64 closures were postings still on their board that the
 * shared sweep had merely filtered (Proofpoint, Stryker and HP were opened and answered). Ids only, and only for an employer read in full:
 * a partial read closes nothing anyway. Pure.
 */
export function listedOnly({ rows = [], results = [], readInFull }) {
  const carried = new Set(rows.map(r => `${r.company_id}:${r.ats_id}`));
  const out = {};
  for (const r of results) {
    if (!r?.company || !readInFull(r)) continue;
    const ids = new Set();
    for (const j of r.jobs ?? []) if (j?.ats_id !== undefined && !carried.has(`${j.company_id}:${j.ats_id}`) && j.company_id === r.company) ids.add(j.ats_id);
    if (ids.size) out[r.company] = [...ids];
  }
  return out;
}

/**
 * The title, place, date and link of the postings `listed_only` names by number, for the job-market lake (lib/market/shared-list.mjs), which holds the whole
 * market and not one area. Written beside the feed as `elsewhere*.json.gz`, so no client downloads it. An employer whose list is read one page at a
 * time (`selection`: a site map) is left out: a later read of it brings only what changed, and its silence about the rest would read as closed. Pure.
 */
export function elsewhereList({ doc, results = [] }) {
  const rows = [];
  for (const r of results) {
    if (!doc.listed_only?.[r?.company] || r.selection || r.incremental) continue;
    const want = new Set(doc.listed_only[r.company]);
    for (const j of r.jobs ?? []) if (want.delete(j.ats_id) && j.title) rows.push([r.company, j.ats_id, j.title, j.location_raw ?? j.location ?? null, departmentText(j.department), j.posted_at_precision === 'exact' ? j.posted_at : null, j.apply_url ?? null]);
  }
  return { feed_version: FEED_VERSION, generated_at: doc.generated_at, region: doc.region, rows };
}
export const elsewhereFileFor = region => feedFileFor(region).replace(/^postings/, 'elsewhere');

/** Build the feed document. Pure. */
/**
 * The date the shared sweep itself first saw a posting, published as `feed_first_seen` when its own ledger observed it (a new posting
 * between two reads, an employer date, or a repost of one it held) and never when that date is only its own cold-start guess.
 * Found 2026-12-25: a client with no history dates a posting the employer did not date seven days back (lib/store.mjs, the
 * cold-start floor), so Google postings the feed had seen appear on 12-23 and 12-24 lost 6 to 8 freshness points and fell under
 * her review bar. The feed's own observation is a fact about the posting that every client can share; a reader's history is not.
 */
export function feedFirstSeen(entry) {
  // A repost inherits its predecessor's date, which may itself have been a guess (review 2026-12-25): not published.
  if (!entry?.first_seen || entry.origin === 'cold_start_floor' || entry.origin === 'repost') return null;
  return Number.isFinite(Date.parse(entry.first_seen)) ? entry.first_seen : null;
}

export function buildFeed({ rows, results, readInFull, generatedAt, producedBy = null, region = null, registry = [], seen = null }) {
  const employers = {}, atsOf = new Map((registry ?? []).map(c => [c?.id, c?.ats]));
  for (const r of results ?? []) if (r?.company) employers[r.company] = employerState(r, readInFull, { ats: atsOf.get(r.company) });
  // The employer list travels with the feed, so a client's search knows every employer the shared sweep read without a copy of
  // anyone's registry (mergeRegistry below keeps the client's own tier and notes for an employer it already lists).
  const listed = (registry ?? []).filter(c => c?.id && employers[c.id]).map(publicRow);
  const out = rows.map(feedRow).filter(r => r.company_id && r.ats_id !== undefined);
  if (seen) {
    // The ledger is the one BEFORE this run's sightings (scout.mjs builds the feed first), so a posting first seen in THIS run has no entry
    // yet (review 2026-12-25). It is dated by this run when the sweep had already read its employer (what recordSightings calls observed_new),
    // and left undated when the employer itself is new to the sweep (a cold start, never published).
    const polled = new Set(Object.values(seen).map(v => v?.company_id).filter(Boolean));
    for (const r of out) {
      const e = seen[`${r.company_id}:${r.ats_id}`];
      const at = e ? feedFirstSeen(e) : (polled.has(r.company_id) && Number.isFinite(Date.parse(generatedAt)) ? generatedAt : null);
      // Never a stale value carried on a held row from an earlier feed.
      if (at) r.feed_first_seen = at; else delete r.feed_first_seen;
    }
  }
  // How many postings carry no read description (under 200 characters): a client scores those on the title and the list text
  // only, so the gap is published as a number rather than left for each client to discover.
  const listed_only = listedOnly({ rows: out, results: results ?? [], readInFull });
  const counts = { rows: out.length, listed_only: Object.values(listed_only).reduce((n, ids) => n + ids.length, 0), employers: Object.keys(employers).length, by_state: {},
    no_description: out.filter(r => String(r.description ?? '').length < 200).length };
  for (const e of Object.values(employers)) {
    counts.by_state[e.state] = (counts.by_state[e.state] ?? 0) + 1;
    if (e.known_whole) counts.known_whole = (counts.known_whole ?? 0) + 1;
    if (e.outage) counts.vendor_offline = (counts.vendor_offline ?? 0) + 1;
  }
  return { feed_version: FEED_VERSION, generated_at: generatedAt, produced_by_commit: producedBy, region, counts, employers, registry: listed, listed_only, rows: out };
}

export const encodeFeed = doc => gzipSync(Buffer.from(JSON.stringify(doc)));

export function readFeed(path) {
  if (!existsSync(path)) throw new Error(`the feed file ${path} does not exist; download it first (node engine/feed-pull.mjs)`);
  return parseFeed(readFileSync(path), path);
}

/**
 * The previous feed's rows, back in the shape the held-corpus step carries (the published feed row plus its `key` and `location`).
 *
 * Found 2026-12-16 (measured on the runner's own state): the shared sweep has no scored corpus of its own (its jobs.json holds 0
 * rows), so the step that carries an unfinished employer's earlier rows forward had nothing to carry. A sitemap employer that reads
 * a few pages a run therefore kept only THIS run's pages in the feed (Google 10 rows, Meta 43 short, Intuit, Cisco, Applied
 * Materials), while every page it had read before sat in the read log as "known" and was never read again. The previous feed is
 * the corpus the shared sweep must hold forward. Pure.
 */
export function feedRowsAsJobs(doc) {
  const out = [];
  for (const r of doc?.rows ?? []) {
    // A borrowed row is never held forward: it is taken again from the other region's newest list each run, so it cannot outlive it.
    if (!r?.company_id || r.ats_id === undefined || r.borrowed_from) continue;
    out.push({ ...r, key: `${r.company_id}:${r.ats_id}`, location: r.location_raw });
  }
  return out;
}

/**
 * An employer this region could not read in full, and another region of the same shared sweep did: its jobs from there are added.
 *
 * Found 2026-12-26: the extended job was refused (HTTP 403, before its first answer) by NVIDIA, KLA, Qualcomm, Broadcom and others, while the
 * Bay Area job of the same hours had read them in full. The extended area contains the Bay Area one, so every Bay Area row belongs to it.
 * Only for a region that CONTAINS the other. The employer keeps its own state (failed or partial), so a client treats the read as short and
 * expires nothing; each row is marked `borrowed_from`. Counted per employer. Pure: returns a new document.
 */
export const BORROWS_FROM = Object.freeze({ extended: 'bay-area' });

export function borrowFromSibling(doc, sibling) {
  const none = { doc, borrowed: {} };
  if (!doc || !sibling || BORROWS_FROM[doc.region] !== sibling.region) return none;
  // A list older than a list is allowed to be (or with no date) is not borrowed from: its jobs may be long closed.
  if (!(Date.parse(doc.generated_at) - Date.parse(sibling.generated_at) <= FEED_STALE_HOURS * 36e5)) return none;
  const have = new Set(doc.rows.map(r => `${r.company_id}:${r.ats_id}`));
  const added = [], borrowed = {};
  for (const r of sibling.rows ?? []) {
    const state = doc.employers?.[r.company_id]?.state;
    if ((state !== 'failed' && state !== 'partial' && state !== 'skipped') || have.has(`${r.company_id}:${r.ats_id}`) || r.borrowed_from) continue;
    have.add(`${r.company_id}:${r.ats_id}`);
    added.push({ ...r, borrowed_from: sibling.region });
    borrowed[r.company_id] = (borrowed[r.company_id] ?? 0) + 1;
  }
  const rows = [...doc.rows, ...added];
  const counts = { ...doc.counts, rows: rows.length, borrowed: added.length, no_description: rows.filter(r => String(r.description ?? '').length < 200).length };
  return { doc: { ...doc, rows, counts }, borrowed };
}

/** Parse a feed from its bytes (plain or gzipped JSON), refusing another feed version. */
export function parseFeed(buf, label = 'the feed') {
  const text = buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf).toString('utf8') : buf.toString('utf8');
  const doc = JSON.parse(text);
  if (doc.feed_version !== FEED_VERSION) throw new Error(`${label} is feed version ${doc.feed_version}; this engine reads version ${FEED_VERSION}`);
  return doc;
}

/**
 * The reader's index: employer id -> { result, rows }. A listJobs result for an employer is what the feed says about it, in the
 * shape listJobs returns: a full read is ok and complete; a partial read is ok and truncated (so nothing expires); a failed or
 * absent employer is a failure with the reason.
 */
/**
 * A department is one line of text or nothing. Workable answers a list (["Marketing"], 283 rows on 2026-12-27), and the corpus format refuses
 * one. Used where a row is made (feeds.mjs job) and where a published list is read back, so a list published before the fix reads right too.
 */
export const departmentText = d => (Array.isArray(d) ? d.filter(x => typeof x === 'string' && x.trim()).join(' / ') : d) || null;

export function feedIndex(doc) {
  const byCompany = new Map();
  for (const r of doc.rows ?? []) {
    if (!byCompany.has(r.company_id)) byCompany.set(r.company_id, []);
    byCompany.get(r.company_id).push(r);
  }
  const resultFor = companyId => {
    const e = doc.employers?.[companyId] ?? { state: 'absent' };
    const jobs = (byCompany.get(companyId) ?? []).map(r => ({ ...r, department: departmentText(r.department), read_route: 'feed' }));   // provenance (docs/36 5.4): this client read the row from the shared feed
    const base = { company: companyId, jobs, ms: 0, feed: { state: e.state, generated_at: doc.generated_at, ...(e.read === undefined ? {} : { read: e.read }) },
      // Still on the employer's board, not in this file: never a closure (expiryInputs in scout.mjs). Absent on a feed built before 2026-12-25.
      ...(doc.listed_only?.[companyId]?.length ? { listed_only: doc.listed_only[companyId] } : {}) };
    if (e.state === 'full') return { ok: true, ...base };
    if (e.state === 'partial' || ((e.state === 'failed' || e.state === 'skipped') && jobs.length)) {
      return { ok: true, truncated: true, truncated_reason: e.known_whole ? KNOWN_WHOLE : `the shared sweep did not read this employer in full (${e.state}${e.reason ? `: ${e.reason}` : ''})`, ...base };
    }
    if (e.state === 'skipped') return { ok: true, skipped: `shared sweep: ${e.reason ?? 'skipped'}`, ...base };
    return { ok: false, error: e.state === 'absent' ? 'not in the shared feed' : `shared sweep: ${e.reason ?? 'did not answer'}`, ...base };
  };
  return { resultFor, rows: doc.rows?.length ?? 0, meta: { generated_at: doc.generated_at ?? null, region: doc.region ?? null, produced_by_commit: doc.produced_by_commit ?? null, counts: doc.counts ?? null } };
}

/** How old a feed may be before a search over it is named stale: the same 48 hours /top20 allows a corpus (lib/liveness.mjs). */
export const FEED_STALE_HOURS = 48;
/** The shared list is replaced every 6 hours (feed.yml). Older than this means a shared read since did not finish, which is otherwise silent. */
export const FEED_MISSED_HOURS = 10;

/**
 * The contract between a feed and the client scoring it (2026-12-13). A feed built for another region is REFUSED: its sweep's
 * place lists decided what it read, so scoring it against another client's box would publish a list that cannot see the client's
 * area and say nothing. A feed older than 48 hours is NAMED stale (the search runs, and says so). Returns { refuse, stale, age_hours, notes }.
 */
export function feedContract(meta, { region = null, now = Date.now() } = {}) {
  const notes = [];
  let refuse = null;
  if (region && meta?.region && meta.region !== region) refuse = `the feed was read for the region "${meta.region}", and this profile's feed_region is "${region}"`;
  if (!region) notes.push('this profile names no feed_region, so the feed\'s region was not checked');
  else if (!meta?.region) notes.push('the feed records no region, so it could not be checked against this profile\'s feed_region');
  const at = Date.parse(meta?.generated_at ?? '');
  const age = Number.isFinite(at) ? Math.round((now - at) / 36e5) : null;
  const stale = age === null || age > FEED_STALE_HOURS;
  if (stale) notes.push(age === null ? 'the feed carries no generated_at, so its age is unknown' : `the feed is ${age} hours old, older than ${FEED_STALE_HOURS}`);
  const missed = age !== null && age > FEED_MISSED_HOURS;
  if (missed && !stale) notes.push(`this list was read ${age} hours ago and it is replaced every 6 hours, so at least one shared read since did not finish; the shared repository's feed runs say why`);
  return { refuse, stale, age_hours: age, notes };
}

/**
 * The client's employer list after a feed is installed: every employer the feed lists, in its public shape, with the client's
 * own fields (tier, tracks, notes, anything else) kept for an employer the client already lists. An employer the client lists
 * that the feed does not is kept as is (the client may read it some other way). Returns { doc, added, kept, updated }.
 */
export function mergeRegistry(own, feedRegistry) {
  const mine = new Map((own?.companies ?? []).map(c => [c.id, c]));
  let added = 0, updated = 0;
  const seen = new Set();
  const companies = [];
  for (const f of feedRegistry ?? []) {
    seen.add(f.id);
    const m = mine.get(f.id);
    if (!m) { added++; companies.push({ ...f }); continue; }
    const next = { ...m, ...f };
    if (JSON.stringify(next) !== JSON.stringify(m)) updated++;
    companies.push(next);
  }
  for (const c of own?.companies ?? []) if (!seen.has(c.id)) companies.push(c);
  return { doc: { ...(own ?? {}), companies }, added, updated, kept: companies.length - added };
}

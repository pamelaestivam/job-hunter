/**
 * Ingest adapters (plan 97 milestone M1.2): what already exists goes into the lake, every row accounted for.
 *
 * Every adapter runs its rows through engine/lib/stage.mjs: rows in = rows written + rows dropped by NAMED reason.
 * Strings from employers pass through house-style.stripEmDashes at the boundary (CLAUDE.md section 4).
 * The lake holds public facts only: the adapters read NOTHING from `fit` (track included: it comes from her profile and lives in rank.json only, plan 5.7).
 *
 * Order matters and is fixed by `ingestAll`: the box inventory first (title and place only), then the published
 * corpora, which REPLACE an inventory row with the same key (a published row has the richer facts and defines agreement),
 * then the extended corpus into its isolated partition (INSERT OR IGNORE: a requisition already in the default partition stays there).
 */
import { createStageRecorder } from '../stage.mjs';
import { recordFingerprint } from './harvest.mjs';
import { stripEmDashes } from '../house-style.mjs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { eventWriter, reconcile, voidClosures, VOIDED_CLOSURES } from './events.mjs';
import { fillIdentity, applyJoins } from './identity.mjs';

import { clean, normTitle } from './norm.mjs';
export { normTitle };

export const BOX_FOR_VERDICT = { in_box: 'normal', ambiguous: 'unclear', out_of_box: 'out' };

const COLS = ['key', 'partition', 'board', 'employer_id', 'employer_name', 'title', 'title_norm', 'department', 'location_raw', 'location_class', 'box', 'city',
  'url', 'apply_url', 'posted_at', 'posted_precision', 'first_seen', 'last_seen', 'last_listed_run', 'closed_at', 'family', 'family_conf', 'body_sha', 'source', 'record_fp'];

function upsertStmt(db, mode) {
  const verb = mode === 'ignore' ? 'INSERT OR IGNORE' : 'INSERT OR REPLACE';
  return db.prepare(`${verb} INTO postings (${COLS.join(',')}) VALUES (${COLS.map(c => '@' + c).join(',')})`);
}
const blank = () => Object.fromEntries(COLS.map(c => [c, null]));

function insertAll(db, stmt, rows) {
  db.exec('BEGIN');
  try {
    let changed = 0;
    const bst = db.prepare('INSERT OR IGNORE INTO bodies (body_sha, gz, length, fetched_at) VALUES (?,?,?,?)');
    for (const { _body, ...r } of rows) {
      changed += Number(stmt.run(r).changes);
      if (_body && r.body_sha) bst.run(r.body_sha, gzipSync(Buffer.from(_body, 'utf8')), _body.length, r.first_seen ?? null);
    }
    db.exec('COMMIT');
    return changed;
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function touchEmployers(db, rows) {
  const st = db.prepare('INSERT OR IGNORE INTO employers (employer_id, name, name_source, first_seen) VALUES (?,?,?,?)');
  db.exec('BEGIN');
  for (const r of rows) if (r.employer_id) st.run(r.employer_id, r.employer_name, 'corpus', r.first_seen);
  db.exec('COMMIT');
}

/** A published corpus document (data/jobs.json, data/remote/jobs.json, data/extended/jobs.json). */
/**
 * Provenance of a corpus row (lake clear ledger 2026-12-22: 34,356 open corpus rows named no run and carried no fingerprint, so none could be complete).
 * The run is the corpus FILE VERSION that listed it, `corpus:<name>:<generated_at>`, registered in the runs ledger by registerCorpusRuns; a carried or
 * held row was not listed by that version and names no run. The fingerprint is the record as read from the file (the same recordFingerprint as a board read).
 */
export const corpusRunId = (name, generatedAt) => `corpus:${name}:${generatedAt}`;
const corpusFp = r => recordFingerprint(`corpus:${r.source ?? ''}`, { id: r.key, title: r.title, location_raw: r.location_raw, url: r.url, posted_at: r.posted_at, department: r.department });

export function mapCorpusRow(j, { partition, forcedBox = null, listedAt = null, runId = null }) {
  const geo = j.geo ?? {};
  const loc = Array.isArray(j.location) ? j.location : (j.location ? [j.location] : []);
  const row = blank();
  Object.assign(row, {
    key: clean(j.key), partition, employer_id: clean(j.company_id), employer_name: clean(j.company), title: clean(j.title), title_norm: normTitle(j.title),
    department: clean(j.department), location_raw: clean([...new Set(loc.map(clean).filter(Boolean))].join(' | ')),
    location_class: geo.remote ? 'remote' : (geo.onsite ? 'onsite' : (geo.verdict ?? null)),
    box: forcedBox ?? BOX_FOR_VERDICT[geo.verdict] ?? null, city: clean(geo.matched?.[0]),
    url: clean(j.apply_url), apply_url: clean(j.apply_url), posted_at: j.posted_at ?? null, posted_precision: j.posted_at_precision ?? null,
    first_seen: j.first_seen ?? null, // A pulse corpus (pulse_run) keeps every earlier row beside the few it added, so its time says nothing about the old rows: no corpus stamp then.
    // A row in a published corpus was LISTED by the sweep that wrote the corpus, so its listed time is the corpus's generated_at; a page check or first sight is
    // not a listing (red team round 1, 2026-12-20: stamping those held 935 of 1,347 rows the sweep had just listed).
    // A carried or held row (carried_from, held_from) was NOT listed by that sweep: its own marker is its true age (second review: 468 of 1,347 rows hold held_from).
    last_seen: j.carried_from ?? j.held_from ?? listedAt ?? j.liveness?.checked_at ?? j.first_seen ?? null, source: clean(j.source),
    last_listed_run: !j.carried_from && !j.held_from && listedAt ? runId : null,
  });
  row.record_fp = corpusFp(row);
  const body = typeof j.description === 'string' ? stripEmDashes(j.description).trim() : '';
  if (body.length > 0) { row.body_sha = createHash('sha1').update(body).digest('hex'); row._body = body; }
  return row;
}

/**
 * A corpus that does not overwrite a stored row (the box inventory, the extended corpus: mode 'ignore') still LISTED it: its listing time must reach
 * the stored row, or the row reads as unconfirmed for ever although every new corpus lists it (lake clear ledger 2026-12-22: 17,799 inventory rows
 * the sweep had just listed carried no time at all, and rows from earlier builds kept their first time). Moves last_seen forward only, on open
 * corpus rows (no board) of the same partition; never touches a harvested row. Returns how many rows moved.
 */
function refreshListed(db, rows, partition) {
  const up = db.prepare('UPDATE postings SET last_seen = ?, last_listed_run = COALESCE(?, last_listed_run), record_fp = COALESCE(?, record_fp) WHERE key = ? AND partition = ? AND board IS NULL AND closed_at IS NULL AND (last_seen IS NULL OR last_seen < ?)');
  let n = 0; for (const r of rows) if (r.last_seen) n += Number(up.run(r.last_seen, r.last_listed_run ?? null, r.record_fp ?? null, r.key, partition, r.last_seen).changes || 0);
  return n;
}

/** `skipKeys`: keys another corpus owns outright (counted as dropped.owned_by_in_box_corpus, never silent). The remote corpus skips the in-box corpus's keys so a hybrid seat keeps its commute-gate verdict. */
export function ingestCorpus(db, doc, { name, partition = 'default', forcedBox = null, mode = 'replace', skipKeys = null, rec = createStageRecorder() }) {
  const jobs = doc?.jobs ?? [];
  const seen = new Set();
  const stmt = upsertStmt(db, mode);
  let written = 0; let listedRefreshed = 0;
  const res = rec.run(`${name}:ingest`, (rows) => {
    const ok = [];
    const dropped = { no_key: 0, no_title: 0, duplicate_key_in_source: 0, no_box_verdict: 0, already_in_default_partition: 0, owned_by_in_box_corpus: 0 };
    for (const j of rows) {
      const listedAt = Number.isFinite(Date.parse(doc?.generated_at)) && !doc?.pulse_run ? doc.generated_at : null;
      const r = mapCorpusRow(j, { partition, forcedBox, listedAt, runId: listedAt ? corpusRunId(name, listedAt) : null });
      if (!r.key) { dropped.no_key++; continue; }
      if (!r.title) { dropped.no_title++; continue; }
      if (!r.box) { dropped.no_box_verdict++; continue; }
      if (seen.has(r.key)) { dropped.duplicate_key_in_source++; continue; }
      seen.add(r.key);
      if (skipKeys?.has(r.key)) { dropped.owned_by_in_box_corpus++; continue; }
      ok.push(r);
    }
    written = insertAll(db, stmt, ok);
    if (mode === 'ignore') listedRefreshed = refreshListed(db, ok, partition);
    if (mode === 'ignore') {
      dropped.already_in_default_partition = ok.length - written;
      ok.length = written; // the stage's rows_out must equal what is in the lake
    }
    touchEmployers(db, ok);
    return { rows: ok, dropped };
  }, jobs);
  return { name, rows_in: jobs.length, written: res.rows.length, dropped: res.dropped, last_seen_refreshed: listedRefreshed };
}

export function ingestBoxInventory(db, inv, { name = 'box-inventory', rec = createStageRecorder() } = {}) {
  const jobs = inv?.jobs ?? [];
  const stmt = upsertStmt(db, 'ignore'); // a published row ingested later REPLACES it; an inventory row never overwrites one already there
  // Rows the sweep that wrote the inventory LISTED carry its generated_at (the same rule as mapCorpusRow); a carried row keeps its own older time.
  const listedAt = Number.isFinite(Date.parse(inv?.generated_at)) && !inv?.partial ? inv.generated_at : null;
  let listedRefreshed = 0;
  const res = rec.run(`${name}:ingest`, (rows) => {
    const ok = [];
    const dropped = { no_key: 0, no_title: 0, no_verdict: 0, duplicate_key_in_source: 0, already_present: 0 };
    const seen = new Set();
    for (const j of rows) {
      const key = clean(j.key);
      if (!key) { dropped.no_key++; continue; }
      if (!clean(j.title)) { dropped.no_title++; continue; }
      const box = BOX_FOR_VERDICT[j.verdict];
      if (!box) { dropped.no_verdict++; continue; }
      if (seen.has(key)) { dropped.duplicate_key_in_source++; continue; }
      seen.add(key);
      const r = blank();
      Object.assign(r, { key, partition: 'default', employer_id: clean(j.company_id), employer_name: clean(j.company), title: clean(j.title), title_norm: normTitle(j.title),
        location_raw: clean(j.location), location_class: j.verdict, box, url: clean(j.apply_url), apply_url: clean(j.apply_url), posted_at: j.posted_at ?? null,
        source: clean(j.source), last_seen: j.carried_from ?? listedAt, last_listed_run: !j.carried_from && listedAt ? corpusRunId(name, listedAt) : null });
      r.record_fp = corpusFp(r);
      ok.push(r);
    }
    const changed = insertAll(db, stmt, ok);
    listedRefreshed = refreshListed(db, ok, 'default');
    dropped.already_present = ok.length - changed;
    ok.length = changed;
    touchEmployers(db, ok);
    return { rows: ok, dropped };
  }, jobs);
  return { name, rows_in: jobs.length, written: res.rows.length, dropped: res.dropped, last_seen_refreshed: listedRefreshed };
}

/** The board sweep's evidence: one row per board read, in the sweep's own status vocabulary. */
export function ingestBoardSweep(db, sweep, { name = 'board-sweep', rec = createStageRecorder() } = {}) {
  const entries = Object.values(sweep?.results ?? {});
  // An upsert that touches only the columns the sweep owns: INSERT OR REPLACE deleted the row and erased what a harvest merge had written on it (read state, declared and scoped totals,
  // fingerprint, last read run), and an older sweep time must never overwrite a newer harvest read (lake integrity round 2 red team).
  // Nor may it overwrite what a later read found (2026-12-29): the public harvest ingests the same 2026-11-23 file before every run, which would put a board
  // a read had since found live back to the sweep's `not_found`, never to be asked again. A sweep no newer than the board's last read changes nothing on it.
  const stmt = db.prepare(`INSERT INTO boards (board, ats, token, status, robots, postings, last_read_at, error) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(board) DO UPDATE SET ats = excluded.ats, token = excluded.token, status = excluded.status, robots = excluded.robots, postings = excluded.postings, error = excluded.error, last_read_at = COALESCE(excluded.last_read_at, boards.last_read_at)
      WHERE boards.last_read_at IS NULL OR excluded.last_read_at > boards.last_read_at`);
  const res = rec.run(`${name}:ingest`, (rows) => {
    const ok = [];
    const dropped = { no_ats_or_token: 0 };
    db.exec('BEGIN');
    for (const b of rows) {
      if (!b.ats || !b.token) { dropped.no_ats_or_token++; continue; }
      stmt.run(`${b.ats}:${b.token}`, b.ats, String(b.token), b.status ?? null, b.status === 'robots_disallowed' ? 'disallow' : null, b.postings ?? 0, b.probed_at ?? null, b.error ? String(b.error).slice(0, 300) : null);
      ok.push(b);
    }
    db.exec('COMMIT');
    return { rows: ok, dropped };
  }, entries);
  return { name, rows_in: entries.length, written: res.rows.length, dropped: res.dropped };
}

/** One call, fixed order. `sources` = { inventory, normal, remote, extended, sweep } (parsed documents; any may be null). */
export function ingestAll(db, sources, opts = {}) {
  const rec = createStageRecorder();
  const out = [];
  if (sources.inventory) out.push(ingestBoxInventory(db, sources.inventory, { rec }));
  if (sources.normal) out.push(ingestCorpus(db, sources.normal, { name: 'jobs', partition: 'default', rec }));
  if (sources.remote) out.push(ingestCorpus(db, sources.remote, { name: 'remote', partition: 'default', forcedBox: 'remote', skipKeys: new Set((sources.normal?.jobs ?? []).map(j => j.key)), rec }));
  if (sources.extended) out.push(ingestCorpus(db, sources.extended, { name: 'extended', partition: 'extended', forcedBox: 'extended', mode: 'ignore', rec }));
  if (sources.sweep) out.push(ingestBoardSweep(db, sources.sweep, { rec }));
  const corpus_runs = registerCorpusRuns(db, { 'box-inventory': sources.inventory, jobs: sources.normal, remote: sources.remote, extended: sources.extended });
  const corpus_close = closeLeftCorpus(db, sources, { catchUp: !!opts.corpusCatchUp });
  return { sources: out, stages: rec.list(), corpus_close, corpus_runs };
}

/** Each corpus file version that listed rows is a run in the runs ledger: started and finished at its generated_at, commit and row count from the file itself. */
export function registerCorpusRuns(db, docs) {
  const ins = db.prepare("INSERT OR IGNORE INTO runs (run_id, started, finished, shards, counters, commit_sha, harvest_version) VALUES (?, ?, ?, NULL, ?, ?, 'corpus')");
  let n = 0;
  for (const [name, d] of Object.entries(docs)) {
    if (!d || !Number.isFinite(Date.parse(d.generated_at)) || d.pulse_run || !Array.isArray(d.jobs)) continue;
    n += Number(ins.run(corpusRunId(name, d.generated_at), d.generated_at, d.generated_at, JSON.stringify({ source: `data/${name === 'jobs' ? 'jobs.json' : name === 'box-inventory' ? 'box-inventory.json' : name + '/jobs.json'}`, rows: d.jobs.length }), d.produced_by_commit ?? null).changes);
  }
  return n;
}

/**
 * A corpus row (a row with no board: it came from jobs.json, remote/jobs.json or box-inventory.json) that no current corpus lists any more is
 * CLOSED, never deleted; a closed corpus row whose key a corpus lists again is reopened. Before 2026-12-20 nothing closed these rows, so the lake
 * held 9,399 of them open with nothing listing them (lake integrity report, docs/46 section 4.2), the 1,371 NVIDIA rows left on the old Workday
 * route among them.
 *
 * Blast radius (gate 6): only `closed_at` changes, which the next build reverses for a key that comes back. Still guarded: nothing closes unless all
 * three default corpora were loaded with at least one row each, and nothing closes when more than CORPUS_CLOSE_MAX_SHARE of the open corpus rows
 * would close at once, OVERALL OR WITHIN ANY ONE BOX (a truncated remote file is a small share of the whole and most of the remote rows; the
 * per-box check catches it, red team 2026-12-20), and nothing closes from a file its writer marked partial. A refusal is printed on stderr, not
 * only recorded, and never blocks reopening. Counters on both sides: open_before = kept + closed, per partition. The extended partition is judged
 * on its own and is never skipped because the default one refused.
 */
export const CORPUS_CLOSE_MAX_SHARE = 0.5;
/** A box with fewer open rows than this is not judged on its own share (three closings out of four is not evidence of a truncated file). */
export const CORPUS_CLOSE_BOX_MIN = 20;
/**
 * Second review, 2026-12-20: (1) a refusal must not block REOPENING (inventory and extended rows are inserted with IGNORE, so only the reopen pass
 * can reopen one), so every listed key is reopened first, whatever the guards say; (2) a file its writer marked partial (`partial_run` on a corpus,
 * `partial` on the inventory) never closes anything; (3) there is no automatic "catch-up" escape: the first version compared the file's key count
 * with the partition's open rows, and 1,318 of the extended file's 1,942 keys live in the default partition, so the escape let a truncated file
 * through. A deliberate first catch-up (the extended partition had never been closed: 692 of its 1,276 open rows are in no current file) is run
 * with `catchUp: true` (`market.mjs build --keep --corpus-catch-up`), and the output says it was.
 */
export function closeLeftCorpus(db, sources, { nowISO = new Date().toISOString(), maxShare = CORPUS_CLOSE_MAX_SHARE, boxMin = CORPUS_CLOSE_BOX_MIN, catchUp = false, warn = m => process.stderr.write(m + '\n') } = {}) {
  const docs = { inventory: sources.inventory, normal: sources.normal, remote: sources.remote };
  const missing = Object.entries(docs).filter(([, d]) => !Array.isArray(d?.jobs) || d.jobs.length === 0).map(([k]) => k);
  const partialDocs = Object.entries(docs).filter(([k, d]) => d && (d.partial_run || (k === 'inventory' && d.partial != null))).map(([k]) => k);
  const defJobs = Object.values(docs).flatMap(d => (Array.isArray(d?.jobs) ? d.jobs : []));
  const refusal = missing.length ? `not every default corpus was loaded with rows: ${missing.join(', ')}`
    : partialDocs.length ? `a corpus file says it is partial: ${partialDocs.join(', ')}` : null;
  // A corpus row whose employer page said gone or closed AFTER the row's last listing is closed, and a later carry older than that check does not reopen it
  // (lake clear ledger 2026-12-22: 27 rows stayed open for months after their own page said gone, because a carried row is reopened on every build).
  const checks = sources.liveness?.checks ?? {};
  const listTime = new Map();
  for (const d of Object.values(docs)) for (const j of (Array.isArray(d?.jobs) ? d.jobs : [])) { const k = clean(j?.key); const t = j?.carried_from ?? j?.held_from ?? d?.generated_at ?? null; if (k && t && !(listTime.get(k) >= t)) listTime.set(k, t); }
  const goneAfter = (key, t) => { const x = checks[key]; return Boolean(x && (x.state === 'gone' || x.state === 'closed') && x.checked_at && (!t || x.checked_at > t)); };
  const voided = voidClosures(db, VOIDED_CLOSURES, { at: nowISO });   // before any close, as in the harvest merge
  const c = closeUnlisted(db, 'default', defJobs, { nowISO, maxShare, boxMin, catchUp, refusal, skipReopen: k => goneAfter(k, listTime.get(k)) });
  c.page_gone_closed = closePageGone(db, goneAfter, listTime, nowISO);
  const ext = sources.extended;
  const extRefusal = !Array.isArray(ext?.jobs) || ext.jobs.length === 0 ? 'the extended corpus was not loaded with rows' : ext.partial_run ? 'the extended corpus file says it is partial' : null;
  c.extended = closeUnlisted(db, 'extended', Array.isArray(ext?.jobs) ? ext.jobs : [], { nowISO, maxShare, boxMin, catchUp, refusal: extRefusal });
  c.catch_up = catchUp; c.closures_voided = voided;
  c.identity_filled = fillIdentity(db).filled; c.joins = applyJoins(db, { at: nowISO });
  c.events_reconciled = reconcile(db, { at: nowISO });   // corpus rows get their first_seen here; a forgetting path is counted
  if (c.refused) warn(`market build: corpus close REFUSED for the default partition: ${c.refused}`);
  if (c.extended.refused && Array.isArray(ext?.jobs) && ext.jobs.length) warn(`market build: corpus close REFUSED for the extended partition: ${c.extended.refused}`);
  if (catchUp) warn(`market build: corpus close ran as a CATCH-UP (share guards off): default closed ${c.closed}, extended closed ${c.extended.closed}`);
  return c;
}

/** Close open default corpus rows (no board) whose own page said gone or closed after their last listing (the lake's last_seen or the corpus listing time, the later). */
function closePageGone(db, goneAfter, listTime, nowISO) {
  const rows = db.prepare("SELECT key, last_seen FROM postings WHERE board IS NULL AND partition = 'default' AND closed_at IS NULL").all();
  const close = db.prepare("UPDATE postings SET closed_at = ? WHERE key = ? AND board IS NULL AND partition = 'default' AND closed_at IS NULL");
  const ev = eventWriter(db); let n = 0;
  db.exec('BEGIN');
  for (const r of rows) { const lt = listTime.get(r.key); const t = [r.last_seen, lt].filter(Boolean).sort().at(-1) ?? null; if (!goneAfter(r.key, t)) continue; const ch = Number(close.run(nowISO, r.key).changes); if (ch) ev.add(r.key, nowISO, null, 'closed', { reason: 'page_gone_after_last_listing' }); n += ch; }
  db.exec('COMMIT');
  return n;
}

function closeUnlisted(db, partition, jobs, { nowISO, maxShare, boxMin, catchUp, refusal, skipReopen = () => false }) {
  const c = { open_before: 0, kept: 0, closed: 0, reopened: 0, refused: null, by_box: {} };
  const listed = new Set(jobs.map(j => clean(j?.key)).filter(Boolean));
  // reopening is the safe direction and never waits on a guard
  const reopen = db.prepare('UPDATE postings SET closed_at = NULL WHERE key = ? AND board IS NULL AND partition = ? AND closed_at IS NOT NULL');
  const ev = eventWriter(db);
  db.exec('BEGIN'); for (const k of listed) { if (skipReopen(k)) continue; const n = Number(reopen.run(k, partition).changes); if (n) ev.add(k, nowISO, null, 'reopened', { reason: 'listed_again_in_corpus' }); c.reopened += n; } db.exec('COMMIT');
  const open = db.prepare('SELECT key, box FROM postings WHERE board IS NULL AND partition = ? AND closed_at IS NULL').all(partition);
  c.open_before = open.length; c.kept = open.length;
  if (refusal) { c.refused = refusal; return c; }
  const toClose = open.filter(r => !listed.has(r.key));
  for (const r of open) { const b = r.box ?? 'none'; (c.by_box[b] ??= { open: 0, closing: 0 }).open++; if (!listed.has(r.key)) c.by_box[b].closing++; }
  const share = (n, d) => (d ? n / d : 0);
  if (!catchUp && share(toClose.length, open.length) > maxShare) {
    c.refused = `${toClose.length} of ${open.length} open ${partition} corpus rows would close at once (over ${maxShare * 100} percent): a corpus file is probably truncated (a deliberate first catch-up runs with --corpus-catch-up)`; return c;
  }
  const bad = catchUp ? [] : Object.entries(c.by_box).filter(([, v]) => v.open >= boxMin && share(v.closing, v.open) > maxShare);
  if (bad.length) {
    c.refused = `within one box too many ${partition} rows would close at once (${bad.map(([b, v]) => `${b}: ${v.closing} of ${v.open}`).join('; ')}): a corpus file is probably truncated`; return c;
  }
  const close = db.prepare('UPDATE postings SET closed_at = ? WHERE key = ? AND board IS NULL AND partition = ? AND closed_at IS NULL');
  db.exec('BEGIN');
  for (const r of toClose) { const n = Number(close.run(nowISO, r.key, partition).changes); if (n) ev.add(r.key, nowISO, null, 'closed', { reason: 'unlisted_in_corpus' }); c.closed += n; }
  db.exec('COMMIT');
  c.kept = c.open_before - c.closed;
  if (c.open_before !== c.kept + c.closed) throw new Error(`corpus close counter broke (${partition}): ${c.open_before} != ${c.kept} + ${c.closed}`);
  return c;
}

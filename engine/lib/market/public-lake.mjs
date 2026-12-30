/**
 * public-lake.mjs: the job-market lake in two parts, one anyone may read and one that stays in a client's private repository
 * (owners, 2026-12-25: "Yes, job market can be public"; docs/48 has the design).
 *
 *   PUBLIC   what employers publish on their own job boards: the postings a harvest read, the boards, when each was read, what changed.
 *            Written by `writePublicLake` from an ALLOWLIST of tables and columns into a NEW file: a table or column not named here never
 *            leaves, so one added to the lake later stays private until someone decides otherwise. Nothing is deleted "in place", because a
 *            deleted row survives in a database file's free pages.
 *   PRIVATE  what one client's own search added: the rows of their corpora (no board), their employer list, the descriptions fetched for
 *            their short list, the runs of their own files. Written by `writePrivateLayer`, put back by `applyPrivateLayer`.
 *
 * A verdict of place (`box`, `location_class`, `city`, the commute and where facets) is computed from somebody's commute, and a family from
 * somebody's profile, so neither is copied: every row leaves with its place UNDECIDED, the public harvest decides it against the shared
 * feed's own Bay Area box, and a client decides it again against their own box after the download (`settle --rejudge`).
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync, rmSync } from 'node:fs';
import { openLake, integrityCheck } from './schema.mjs';
import { classifyFamily } from './families.mjs';
import { sweepByLakeBoard } from './sweep-keys.mjs';
import { scanForLeaks } from '../leak-scan.mjs';
import { rowsInPages } from './table-walk.mjs';

/** Tables and columns that may leave, and nothing else. `requisition` is the employer's own number for the seat. */
export const PUBLIC_COLUMNS = Object.freeze({
  postings: ['key', 'board', 'employer_id', 'employer_name', 'title', 'title_norm', 'department', 'location_raw', 'url', 'apply_url', 'posted_at', 'posted_precision',
    'first_seen', 'last_seen', 'last_listed_run', 'closed_at', 'source', 'record_fp', 'parser_version', 'requisition'],
  boards: ['board', 'ats', 'token', 'status', 'robots', 'postings', 'fingerprint', 'etag', 'last_read_at', 'read_ms', 'error', 'last_read_state', 'declared', 'rows_read', 'window_reason', 'last_read_run'],
  events: ['key', 'at', 'run', 'kind', 'field', 'old', 'new', 'reason'],
  runs: ['run_id', 'started', 'finished', 'shards', 'harvest_version'],
  close_holds: ['board', 'run', 'at', 'would_close', 'open'],
  board_attempts: ['board', 'at'],
  host_cooldowns: ['key', 'until', 'said'],
});
/** A harvest run's own id. Every other run is a version of a client's file. */
const HARVEST_RUN = "run_id LIKE 'h-%'";
const UNDECIDED = { box: 'unclear', location_class: 'ambiguous' };
const LAYER_BODIES = 'layer_bodies';

const has = (db, table, schema = 'main') => Boolean(db.prepare(`SELECT 1 x FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`).get(table));
const count = (db, sql) => Number(db.prepare(sql).get().c);
const fresh = path => { for (const s of ['', '-wal', '-shm']) rmSync(path + s, { force: true }); };
const attach = (db, path, as) => { if (!existsSync(path)) throw new Error(`no lake at ${path}`); db.prepare(`ATTACH DATABASE ? AS ${as}`).run(path); };
/** Tables the harvest creates lazily (they are not in the schema's migrations). */
function ensureLazy(db) {
  db.exec('CREATE TABLE IF NOT EXISTS board_attempts (board TEXT PRIMARY KEY, at TEXT); CREATE TABLE IF NOT EXISTS host_cooldowns (key TEXT PRIMARY KEY, until TEXT, said TEXT)');
}

/** Write the public part of the lake at `from` into a new file at `to`. Counters on both sides; throws when they disagree or when the result fails `publicProblems`. */
export function writePublicLake(from, to, { terms = new Map() } = {}) {
  fresh(to);
  const db = openLake(to); ensureLazy(db);
  attach(db, from, 'src');
  const c = { postings_in: 0, postings_kept_private: 0, postings_out: 0, events_out: 0, boards_out: 0, runs_out: 0 };
  db.exec('BEGIN');
  try {
    const P = PUBLIC_COLUMNS.postings;
    db.exec(`INSERT INTO postings (${P.join(',')}, partition, box, location_class, job_id)
      SELECT ${P.join(',')}, 'default', '${UNDECIDED.box}', '${UNDECIDED.location_class}', key FROM src.postings WHERE board IS NOT NULL AND partition = 'default' ORDER BY rowid`);
    const E = PUBLIC_COLUMNS.events;
    // `joined` events name another row's id, which can be a client's own row; the public harvest joins again on its own rows
    db.exec(`INSERT INTO events (${E.join(',')}) SELECT ${E.map(x => 'e.' + x).join(',')} FROM src.events e JOIN postings p ON p.key = e.key WHERE e.kind <> 'joined' ORDER BY e.id`);
    db.exec(`INSERT INTO runs (${PUBLIC_COLUMNS.runs.join(',')}) SELECT ${PUBLIC_COLUMNS.runs.join(',')} FROM src.runs WHERE ${HARVEST_RUN}`);
    for (const t of ['boards', 'close_holds', 'board_attempts', 'host_cooldowns']) {
      if (!has(db, t, 'src')) continue;
      db.exec(`INSERT INTO ${t} (${PUBLIC_COLUMNS[t].join(',')}) SELECT ${PUBLIC_COLUMNS[t].join(',')} FROM src.${t}`);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  c.postings_in = count(db, 'SELECT COUNT(*) c FROM src.postings');
  c.postings_kept_private = count(db, "SELECT COUNT(*) c FROM src.postings WHERE board IS NULL OR partition <> 'default'");
  c.postings_out = count(db, 'SELECT COUNT(*) c FROM postings'); c.open_out = count(db, 'SELECT COUNT(*) c FROM postings WHERE closed_at IS NULL');
  c.events_out = count(db, 'SELECT COUNT(*) c FROM events'); c.boards_out = count(db, 'SELECT COUNT(*) c FROM boards'); c.runs_out = count(db, 'SELECT COUNT(*) c FROM runs');
  db.exec('DETACH DATABASE src');
  const problems = publicProblems(db, { terms, seed: true });
  if (c.postings_in !== c.postings_kept_private + c.postings_out) problems.push(`rows do not add up: ${c.postings_in} in, ${c.postings_kept_private} kept private, ${c.postings_out} out`);
  const integrity = integrityCheck(db); problems.push(...integrity.problems);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close();
  if (problems.length) { fresh(to); throw new Error(`refused to write a public lake: ${problems.join('; ')}`); }
  return c;
}

/**
 * What in this lake must not be public. Empty = nothing found. `seed` = the file `writePublicLake` just wrote, where no verdict of place or
 * family may exist yet; without it, the lake a public harvest built (its verdicts come from the shared feed's box and profile).
 * `terms` is the client's own list of protected strings (lib/leak-scan.mjs); it is read against every text an engine of ours writes.
 */
export function publicProblems(db, { terms = new Map(), seed = false } = {}) {
  const out = []; const none = (what, sql) => { const n = count(db, sql); if (n) out.push(`${n} ${what}`); };
  none('postings of a client\'s own corpus (no board)', 'SELECT COUNT(*) c FROM postings WHERE board IS NULL');
  none('postings outside the default partition', "SELECT COUNT(*) c FROM postings WHERE partition <> 'default'");
  none('postings whose key is not its board\'s own', "SELECT COUNT(*) c FROM postings WHERE board IS NOT NULL AND substr(key, 1, length(board) + 1) <> board || ':'");
  none('employers from a client\'s list', 'SELECT COUNT(*) c FROM employers');
  none('runs that are not a harvest', `SELECT COUNT(*) c FROM runs WHERE NOT (${HARVEST_RUN})`);
  none('events of a posting that is not here', 'SELECT COUNT(*) c FROM events e LEFT JOIN postings p ON p.key = e.key WHERE p.key IS NULL');
  none('events of a client\'s own corpus', "SELECT COUNT(*) c FROM events WHERE reason LIKE '%corpus%' OR reason LIKE '%page_gone%' OR run LIKE 'corpus:%'");
  none('postings joined to a row that is not here', 'SELECT COUNT(*) c FROM postings p LEFT JOIN postings q ON q.key = p.job_id WHERE p.job_id IS NOT NULL AND q.key IS NULL');
  none('page checks of a client', 'SELECT COUNT(*) c FROM liveness');
  if (seed) {
    none('postings with a decided place', "SELECT COUNT(*) c FROM postings WHERE box <> 'unclear' OR city IS NOT NULL OR location_class <> 'ambiguous'");
    none('postings with a family or a description', 'SELECT COUNT(*) c FROM postings WHERE family IS NOT NULL OR body_sha IS NOT NULL');
    for (const t of ['facets', 'bodies', 'joins', 'raw_index']) none(`rows of ${t}`, `SELECT COUNT(*) c FROM ${t}`);
    none('runs naming a commit or counters', 'SELECT COUNT(*) c FROM runs WHERE commit_sha IS NOT NULL OR counters IS NOT NULL');
    none('boards read through somebody\'s places', 'SELECT COUNT(*) c FROM boards WHERE scoped_declared IS NOT NULL OR employer_id IS NOT NULL');
  }
  const known = new Set([...Object.keys(PUBLIC_COLUMNS), 'employers', 'bodies', 'facets', 'liveness', 'joins', 'raw_index', 'board_reads', 'sqlite_sequence']);
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'postings_fts%'").all()) if (!known.has(name)) out.push(`a table nobody has cleared: ${name}`);
  if (terms.size) {
    const hits = new Set();
    const texts = ["SELECT DISTINCT COALESCE(error,'') || ' ' || COALESCE(window_reason,'') || ' ' || COALESCE(last_read_run,'') t FROM boards", "SELECT COALESCE(run_id,'') || ' ' || COALESCE(counters,'') || ' ' || COALESCE(harvest_version,'') t FROM runs", "SELECT DISTINCT COALESCE(run,'') t FROM close_holds", "SELECT DISTINCT COALESCE(run,'') || ' ' || COALESCE(reason,'') t FROM events", "SELECT DISTINCT COALESCE(source,'') || ' ' || COALESCE(last_listed_run,'') t FROM postings"];
    for (const sql of texts) for (const { t } of db.prepare(sql).iterate()) for (const h of scanForLeaks(t, terms)) hits.add(h);
    if (hits.size) out.push(`protected strings, from: ${[...hits].join(', ')}`);
  }
  return out;
}

/**
 * The board list the public harvest plans from: what each board answered, never whose search it matters to. No area flag either (2026-12-25: the private sweep's
 * `in_box` is one person's commute box, and published it drew its northern limit); the harvest marks nearby boards itself, from the public lake (`markBoardsInBox`).
 */
export function publicBoards(doc) {
  const results = {}; const c = { boards: 0 };
  for (const [board, e] of Object.entries(sweepByLakeBoard(doc?.results))) {
    if (!e?.ats || e.token == null) continue;
    results[board] = { ats: e.ats, token: e.token, probed_at: e.probed_at ?? null, status: e.status ?? null, postings: Number(e.postings ?? 0), ...(e.error ? { error: String(e.error).slice(0, 300) } : {}) };
    c.boards++;
  }
  return { doc: { generated_at: doc?.generated_at ?? null, results }, counters: c };
}

/** Write the private part (see the head of this file) of the lake at `from` into a new file at `to`. */
export function writePrivateLayer(from, to) {
  fresh(to);
  const db = openLake(to); attach(db, from, 'src');
  const cols = t => db.prepare(`PRAGMA src.table_info(${t})`).all().map(r => r.name).filter(n => db.prepare(`PRAGMA main.table_info(${t})`).all().some(m => m.name === n));
  const copy = (t, where, skip = []) => { const k = cols(t).filter(n => !skip.includes(n)); db.exec(`INSERT INTO ${t} (${k.join(',')}) SELECT ${k.join(',')} FROM src.${t} WHERE ${where}`); };
  const own = "(board IS NULL OR partition <> 'default')";
  db.exec('BEGIN');
  try {
    copy('postings', own);
    copy('events', `(kind = 'joined' OR key IN (SELECT key FROM src.postings WHERE ${own})) ORDER BY id`, ['id']);   // the join entries are what the public copy leaves out
    copy('employers', '1'); copy('bodies', '1'); copy('joins', '1'); copy('runs', `NOT (${HARVEST_RUN})`);
    db.exec(`CREATE TABLE ${LAYER_BODIES} (key TEXT PRIMARY KEY, body_sha TEXT NOT NULL); INSERT INTO ${LAYER_BODIES} SELECT key, body_sha FROM src.postings WHERE NOT ${own} AND body_sha IS NOT NULL`);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  const c = { postings: count(db, 'SELECT COUNT(*) c FROM postings'), events: count(db, 'SELECT COUNT(*) c FROM events'), employers: count(db, 'SELECT COUNT(*) c FROM employers'), bodies: count(db, 'SELECT COUNT(*) c FROM bodies'), bodies_of_public_rows: count(db, `SELECT COUNT(*) c FROM ${LAYER_BODIES}`) };
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close();
  return c;
}

/** Put a private layer back on a downloaded public lake. Safe to repeat: a row, event list or description already there is never replaced. */
export function applyPrivateLayer(lakePath, layerPath) {
  const db = openLake(lakePath, { create: false }); attach(db, layerPath, 'layer');
  const c = {}; const cols = t => db.prepare(`PRAGMA layer.table_info(${t})`).all().map(r => r.name);
  const put = (t, where = '1', skip = []) => { const k = cols(t).filter(n => !skip.includes(n)); return Number(db.prepare(`INSERT OR IGNORE INTO main.${t} (${k.join(',')}) SELECT ${k.join(',')} FROM layer.${t} WHERE ${where}`).run().changes); };
  db.exec('BEGIN');
  try {
    c.events = put('events', `key NOT IN (SELECT key FROM main.postings) OR (kind = 'joined' AND NOT EXISTS (SELECT 1 FROM main.events e WHERE e.key = layer.events.key AND e.kind = 'joined')) ORDER BY id`, ['id']);   // before the rows: a row already here brought its own events
    c.postings = put('postings'); c.employers = put('employers'); c.runs = put('runs'); c.bodies = put('bodies');
    c.bodies_of_public_rows = Number(db.prepare(`UPDATE main.postings SET body_sha = (SELECT b.body_sha FROM layer.${LAYER_BODIES} b WHERE b.key = main.postings.key) WHERE body_sha IS NULL AND key IN (SELECT key FROM layer.${LAYER_BODIES})`).run().changes);
    c.joins = put('joins');
    db.exec('UPDATE main.postings SET job_id = (SELECT j.job_id FROM main.joins j WHERE j.key = main.postings.key) WHERE key IN (SELECT key FROM layer.joins)');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  db.exec('DETACH DATABASE layer'); db.close();
  return c;
}

/** Open a lake file read-only for a check (a public file must be judged as it is, never migrated first). */
export const openForCheck = path => new DatabaseSync(path, { readOnly: true });

/** The function family of every posting, by the loaded profile's words (families.mjs, the one definition), written only where it changed. The public harvest needs it to choose which postings get a description. */
export function classifyFamilies(db, { profile, bodyOf = () => '' } = {}) {
  const c = { rows: 0, changed: 0 };
  const up = db.prepare('UPDATE postings SET family = ?, family_conf = ? WHERE key = ?');
  db.exec('BEGIN');
  try {
    for (const r of rowsInPages(db, 'key, title, department, body_sha, family, family_conf', "partition = 'default'")) {
      c.rows++;
      const f = classifyFamily({ title: r.title, department: r.department, description: r.body_sha ? bodyOf(db, r.body_sha) : '' }, { profile });
      if (f.family !== r.family || f.conf !== r.family_conf) { up.run(f.family, f.conf, r.key); c.changed++; }
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return c;
}

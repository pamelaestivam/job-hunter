/**
 * The Market lake schema (plan 97 section 5.4, milestone M1.1). ONE module owns it: open, create, migrate, integrity.
 * Storage is node:sqlite (zero dependencies). The lake holds PUBLIC market facts only (plan section 5.7): nothing in this
 * file may take a column from the profile, the pipeline or the signals. `assertNoPrivateColumns` enforces it and a test calls it.
 *
 * Extended-box rows live in the `extended` partition. Every default read goes through the `postings_default` view, which
 * excludes it; code that wants the extended partition has to say so by name (`postings_extended`).
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

import { fillIdentity } from './identity.mjs';
import { renormTitles } from './norm.mjs';
export const SCHEMA_VERSION = 5;

const V1 = `
CREATE TABLE boards (
  board TEXT PRIMARY KEY,            -- "ats:token"
  ats TEXT NOT NULL, token TEXT NOT NULL, employer_id TEXT,
  status TEXT, robots TEXT, postings INTEGER DEFAULT 0, fingerprint TEXT, etag TEXT,
  last_read_at TEXT, read_ms INTEGER, error TEXT
);
CREATE TABLE employers (
  employer_id TEXT PRIMARY KEY, name TEXT, name_source TEXT,
  registry_normal TEXT, registry_remote TEXT, registry_extended TEXT,
  tier INTEGER, category TEXT, size_bucket TEXT, notable_lists TEXT, yc_batch TEXT,
  ai_native INTEGER, bay_area INTEGER, remote_share REAL, velocity REAL, first_seen TEXT
);
CREATE TABLE postings (
  key TEXT PRIMARY KEY,              -- corpus key "<employer>:<requisition>", else "ats:token:id"
  partition TEXT NOT NULL DEFAULT 'default' CHECK (partition IN ('default','extended')),
  board TEXT, employer_id TEXT, employer_name TEXT,
  title TEXT NOT NULL, title_norm TEXT, department TEXT,
  location_raw TEXT, location_class TEXT, box TEXT CHECK (box IN ('normal','remote','extended','out','unclear')), city TEXT,
  url TEXT, apply_url TEXT,
  posted_at TEXT, posted_precision TEXT,
  first_seen TEXT, last_seen TEXT, last_listed_run TEXT, closed_at TEXT,
  family TEXT, family_conf REAL,
  body_sha TEXT, source TEXT
);
CREATE INDEX postings_employer ON postings(employer_id);
CREATE INDEX postings_board ON postings(board);
CREATE INDEX postings_box ON postings(partition, box);
CREATE INDEX postings_family ON postings(family);
CREATE VIEW postings_default AS SELECT rowid AS rid, * FROM postings WHERE partition = 'default';
CREATE VIEW postings_extended AS SELECT rowid AS rid, * FROM postings WHERE partition = 'extended';
CREATE TABLE bodies (body_sha TEXT PRIMARY KEY, gz BLOB, length INTEGER, fetched_at TEXT);
CREATE TABLE facets (
  key TEXT NOT NULL, facet TEXT NOT NULL, value TEXT, confidence REAL, evidence TEXT, extractor TEXT,
  PRIMARY KEY (key, facet)
);
CREATE TABLE liveness (key TEXT NOT NULL, at TEXT NOT NULL, verdict TEXT, evidence_kind TEXT, http INTEGER, PRIMARY KEY (key, at));
CREATE TABLE runs (run_id TEXT PRIMARY KEY, started TEXT, finished TEXT, shards INTEGER, counters TEXT, commit_sha TEXT, harvest_version TEXT);
CREATE VIRTUAL TABLE postings_fts USING fts5(title, employer, department, content='');
`;

/** migrations[n] upgrades a database at user_version n to n+1. Add the next one here and bump SCHEMA_VERSION. */
/**
 * v2 (lake integrity round 2, docs/46 section 5): provenance and counted windows. A posting carries the fingerprint of the record as read and the version of the parser that read it;
 * a board carries how its LAST read ended (complete, window, held) with the counts that explain a window; close_holds moves here from a lazy create; a ledger of runs is written by the merge.
 */
const V2 = `
ALTER TABLE postings ADD COLUMN record_fp TEXT;
ALTER TABLE postings ADD COLUMN parser_version INTEGER;
ALTER TABLE boards ADD COLUMN last_read_state TEXT;
ALTER TABLE boards ADD COLUMN declared INTEGER;
ALTER TABLE boards ADD COLUMN scoped_declared INTEGER;
ALTER TABLE boards ADD COLUMN rows_read INTEGER;
ALTER TABLE boards ADD COLUMN window_reason TEXT;
ALTER TABLE boards ADD COLUMN last_read_run TEXT;
CREATE TABLE IF NOT EXISTS close_holds (board TEXT PRIMARY KEY, run TEXT, at TEXT, would_close INTEGER, open INTEGER);
CREATE TABLE IF NOT EXISTS board_reads (board TEXT PRIMARY KEY, state TEXT, declared INTEGER, scoped_declared INTEGER, rows_read INTEGER, window_reason TEXT, fingerprint TEXT, at TEXT, run TEXT);
`;
/**
 * v3 (lake integrity round 3): an append-only history. Backfill writes one first_seen event per posting and one closed event per closed posting, marked
 * reason 'backfill', so the lake's past is replayable from the day this runs (the earlier history was never recorded and is not invented).
 */
const V3 = `
CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, at TEXT, run TEXT, kind TEXT NOT NULL, field TEXT, old TEXT, new TEXT, reason TEXT);
CREATE INDEX IF NOT EXISTS events_key ON events(key, id);
INSERT INTO events (key, at, run, kind, reason) SELECT key, first_seen, NULL, 'first_seen', 'backfill' FROM postings;
INSERT INTO events (key, at, run, kind, reason) SELECT key, closed_at, NULL, 'closed', 'backfill' FROM postings WHERE closed_at IS NOT NULL;
`;
/** v4 (round 4): stable identity. requisition and job_id columns; the migration fills them (job_id = key until a join says otherwise). */
const V4 = `
ALTER TABLE postings ADD COLUMN requisition TEXT;
ALTER TABLE postings ADD COLUMN job_id TEXT;
CREATE INDEX IF NOT EXISTS postings_job_id ON postings(job_id);
CREATE TABLE IF NOT EXISTS joins (key TEXT PRIMARY KEY, job_id TEXT NOT NULL, at TEXT, run TEXT, evidence TEXT, requisition TEXT, title_norm TEXT);
`;
/** v5 (round 5): the raw store's index. The bytes live in per-run part assets, never in the lake; `holder` names the asset that holds a board's last raw payload. */
const V5 = `
CREATE TABLE IF NOT EXISTS raw_index (board TEXT PRIMARY KEY, sha TEXT NOT NULL, bytes INTEGER, parser_version INTEGER, run TEXT, at TEXT, holder TEXT);
`;
export const MIGRATIONS = [db => db.exec(V1), db => db.exec(V2), db => db.exec(V3), db => { db.exec(V4); fillIdentity(db, { transaction: false }); renormTitles(db, { transaction: false }); }, db => db.exec(V5)];

/** Column names or table names that would put something about HER into the public lake. */
const PRIVATE_NAMES = /(^|_)(fit|score|interest|rank|signal|pipeline|profile|campaign|attest|resume|rating|decision)(_|$)/i;
const ALLOWED_EXCEPTIONS = new Set(['family_conf']);

export function assertNoPrivateColumns(db) {
  const bad = [];
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'postings_fts%'").all()) {
    if (PRIVATE_NAMES.test(name)) bad.push(name);
    for (const c of db.prepare(`PRAGMA table_info(${name})`).all()) if (PRIVATE_NAMES.test(c.name) && !ALLOWED_EXCEPTIONS.has(c.name)) bad.push(`${name}.${c.name}`);
  }
  if (bad.length) throw new Error(`the lake schema carries private-looking columns (plan 97 section 5.7): ${bad.join(', ')}`);
  return true;
}

export function userVersion(db) { return db.prepare('PRAGMA user_version').get().user_version; }

export function migrate(db, { migrations = MIGRATIONS } = {}) {
  let v = userVersion(db);
  if (v > migrations.length) throw new Error(`database is at schema ${v}, this code knows ${migrations.length}: refusing to open a newer lake`);
  while (v < migrations.length) {
    db.exec('BEGIN');
    try { migrations[v](db); db.exec(`PRAGMA user_version = ${v + 1}`); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
    v += 1;
  }
  return v;
}

/** Open (and create or migrate) the lake at `path`. */
export function openLake(path, { create = true, migrations = MIGRATIONS, readonly = false } = {}) {
  if (!existsSync(path)) {
    if (!create) throw new Error(`no lake at ${path}`);
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path, readonly ? { readOnly: true } : {});
  if (!readonly) {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    migrate(db, { migrations });
  }
  return db;
}

/** PRAGMA integrity_check plus the shape checks the harvest and the gate rely on. */
export function integrityCheck(db) {
  const problems = [];
  const ic = db.prepare('PRAGMA integrity_check').all().map(r => r.integrity_check);
  if (ic.length !== 1 || ic[0] !== 'ok') problems.push(`sqlite integrity_check: ${ic.slice(0, 3).join('; ')}`);
  const orphanFacets = db.prepare('SELECT COUNT(*) c FROM facets f LEFT JOIN postings p ON p.key = f.key WHERE p.key IS NULL').get().c;
  if (orphanFacets) problems.push(`${orphanFacets} facet rows point at no posting`);
  const noTitle = db.prepare("SELECT COUNT(*) c FROM postings WHERE title IS NULL OR title = ''").get().c;
  if (noTitle) problems.push(`${noTitle} postings without a title`);
  const extendedLeak = db.prepare("SELECT COUNT(*) c FROM postings WHERE (box = 'extended') <> (partition = 'extended')").get().c;
  if (extendedLeak) problems.push(`${extendedLeak} postings whose box and partition disagree about the extended box`);
  try { assertNoPrivateColumns(db); } catch (e) { problems.push(e.message); }
  return { ok: problems.length === 0, problems, version: userVersion(db) };
}

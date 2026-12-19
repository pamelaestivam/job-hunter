/**
 * debt-store.mjs: where the work ledger lives on disk. ONE definition (delivery gate 3); every reader and writer goes through it.
 *
 * Two forms, and the directory form wins when it exists:
 *   single file  data/coverage-debt.json                      { updated, rows: [...], stop_list }
 *   one file per row  data/coverage-debt/<id>.json            one row each
 *                     data/coverage-debt/_meta.json           { stop_list }   (anything on the ledger that is not a row)
 *
 * Why (owners, 2026-12-19, "Proceed"): the single file was one 960 KB document that every session and every runner edited, so
 * two sessions that each added one attempt to different rows still conflicted, and the conflict arrived whole. With one file
 * per row, git merges edits to different rows without a conflict, and a conflict means two sessions edited the SAME row.
 *
 * `updated` is not stored: it was the one field every write changed, so it conflicted every time. It is derived on read as the
 * latest date any row records (opened_at, an attempt's `at`, a closure or sign-off date), which is what it always meant.
 *
 * A row id that is not a safe file name is refused on write (no path separators, no leading dot), never silently renamed.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomicSync } from './atomic-write.mjs';

export const META_FILE = '_meta.json';
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/;
// Windows device names and a trailing dot are not usable file names on every system a client may use.
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/** `<dir>/coverage-debt.json` -> `<dir>/coverage-debt`. Accepts either form of the path. */
export const shardDirFor = path => String(path).replace(/\.json$/, '');
export const isSharded = path => { try { return statSync(shardDirFor(path)).isDirectory(); } catch { return false; } };

const DATE = /(\d{4}-\d{2}-\d{2})/;
/** The latest ISO date any row records. Every date the ledger writes starts with YYYY-MM-DD. */
export function latestDate(rows) {
  let best = null;
  const see = v => { const m = typeof v === 'string' ? v.match(DATE) : null; if (m && (!best || m[1] > best)) best = m[1]; };
  for (const r of rows) {
    see(r.opened_at); see(r.closed_at); see(r.updated_at); see(r.reopened_at); see(r.conceded_at); see(r.deferred_at);
    for (const a of r.attempts ?? []) see(a.at);
    for (const k of ['closure', 'signoff', 'deferral', 'concession']) { const o = r[k]; if (o && typeof o === 'object') { see(o.at); see(o.date); see(o.signed_at); see(o.lifted_at); } }
  }
  return best;
}

/** Read the ledger from its directory form. Throws on a row file that does not parse, so no writer ever saves a ledger it half read. */
export function readSharded(path, { ignoreSingle = false } = {}) {
  const dir = shardDirFor(path);
  // Both forms at once means someone's edit to the single file is being ignored (a branch from before the split merged back in): say so.
  if (!ignoreSingle && existsSync(path)) throw new Error(`both ${path} and ${dir}/ exist: the single file is the older form and its edits would be ignored. Copy any row you still need from the single file into the directory (one file per row, named by its id), then delete the single file.`);
  const files = readdirSync(dir).filter(f => f.endsWith('.json')).sort();
  const rows = [];
  let meta = {};
  for (const f of files) {
    let v;
    try { v = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch (e) { throw new SyntaxError(`${join(dir, f)} is not valid JSON (${e.message})`); }
    if (f === META_FILE) { meta = v ?? {}; continue; }
    if (!v || typeof v !== 'object' || Array.isArray(v) || `${v.id}.json` !== f) throw new SyntaxError(`${join(dir, f)} is not a ledger row whose id is the file name (id ${JSON.stringify(v?.id)})`);
    rows.push(v);
  }
  const ledger = { ...meta, updated: latestDate(rows), rows };
  return ledger;
}

/** The ledger as JSON text, whichever form is on disk (null when neither exists). The loaders use this so no caller parses a ledger itself. */
export function readLedgerText(path) {
  if (isSharded(path)) return JSON.stringify(readSharded(path));
  return null;
}

const text = v => JSON.stringify(v, null, 2) + '\n';

/** Write the directory form: only rows whose text changed, and remove files of rows that are gone. Returns counts. */
export function writeSharded(path, ledger) {
  const dir = shardDirFor(path);
  mkdirSync(dir, { recursive: true });
  const { rows, updated: _updated, ...meta } = ledger;
  const want = new Map();
  const seenLower = new Set();
  for (const r of rows) {
    if (!SAFE_ID.test(String(r.id)) || RESERVED.test(String(r.id)) || /[.]$/.test(String(r.id))) throw new Error(`ledger row id ${JSON.stringify(r.id)} is not a safe file name (letters, digits, dot, dash, underscore; no path separators)`);
    const key = `${r.id}.json`.toLowerCase();
    if (seenLower.has(key)) throw new Error(`ledger row id ${r.id} appears twice (ids are compared without case, so Foo and foo would share one file on some systems)`);
    seenLower.add(key);
    want.set(`${r.id}.json`, text(r));
  }
  want.set(META_FILE, text(meta));
  const have = new Set(readdirSync(dir).filter(f => f.endsWith('.json')));
  let written = 0, removed = 0;
  for (const [f, body] of want) {
    const p = join(dir, f);
    if (!have.has(f) || readFileSync(p, 'utf8') !== body) { writeFileAtomicSync(p, body, 'utf8'); written++; }
  }
  for (const f of have) if (!want.has(f)) { rmSync(join(dir, f)); removed++; }
  return { rows: rows.length, written, removed };
}

/** Convert the single file into the directory form (and delete the single file). Idempotent. */
export function shardLedgerFile(path) {
  if (isSharded(path)) return { already: true, ...writeSharded(path, readSharded(path)) };
  if (!existsSync(path)) throw new Error(`no ledger at ${path}`);
  const ledger = JSON.parse(readFileSync(path, 'utf8'));
  const r = writeSharded(path, ledger);
  const back = readSharded(path, { ignoreSingle: true });
  if (back.rows.length !== ledger.rows.length) throw new Error(`sharding lost rows: ${ledger.rows.length} before, ${back.rows.length} after; the single file was kept`);
  rmSync(path);
  return { already: false, ...r };
}

/** The ledger object from whichever form is on disk, synchronously (tests and tools that cannot await). Throws when neither exists. */
export function readLedgerAny(path) {
  if (isSharded(path)) return readSharded(path);
  return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * workable-file.mjs: every open job on Workable, from the one file Workable publishes of them (2026-12-29).
 *
 * Reading Workable employer by employer never worked: apply.workable.com stops answering after a few boards, for 10 to 23 hours (ledger `workable-long-block`), so the lake
 * held 3,073 of its jobs. MEASURED 2026-12-29: `https://www.workable.com/boards/workable.xml` (robots.txt allows it) answers in one request, rewritten daily, 139 MB
 * compressed, 893 MB open: 172,038 entries, one per job AND place, 107,047 jobs, 5,096 employers, each with title, date, place, employer, link and the full description.
 * Checked against the boards read one by one: 2,777 of 3,073 open jobs were in it and 0 of 408 closed ones.
 *
 * The file is one board, `workablefile:all`. It is read as a stream (it is longer than the longest string the runtime allows). It counts as whole only when its last tag arrived,
 * so a cut download closes nothing. A job keeps the row it has here; the row the same job has under its employer's own board is folded into it (foldWorkableRows), and
 * a later read of that board leaves out the jobs this file holds (workableHeldByFile), so no job is counted twice.
 */
import { eventWriter } from './events.mjs';
import { countryName, employerSlug } from './open-boards.mjs';
export { countryName, employerSlug };
export { openTextStream, parseWorkableJob, readWorkableFile, WORKABLE_FILE_TRIES } from '../workable-xml.mjs';   // the reading of the file is shared with the daily search (lib/feeds.mjs)

export const WORKABLE_FILE_BOARD = 'workablefile:all';
/** How recently the file must have listed a job for it to stand for the employer's own copy. */
const FRESH_DAYS = 3;

/** The jobs the file listed in the last days: an employer's own board leaves them out. */
export function workableHeldByFile(lake, { now = Date.now() } = {}) {
  const since = new Date(now - FRESH_DAYS * 864e5).toISOString();
  return new Set(lake.prepare('SELECT key FROM postings WHERE board = ? AND closed_at IS NULL AND last_seen >= ?').all(WORKABLE_FILE_BOARD, since).map(r => r.key.slice(WORKABLE_FILE_BOARD.length + 1)));
}

/** One row per job: the open row under the employer's own board closes, with its reason, and the file's row keeps the earlier first sight. */
export function foldWorkableRows(db, { run, at }) {
  const twin = db.prepare('SELECT key, first_seen FROM postings WHERE key = ? AND closed_at IS NULL'); const ev = eventWriter(db); const c = { folded: 0 };
  const close = db.prepare('UPDATE postings SET closed_at = ? WHERE key = ?'); const first = db.prepare('UPDATE postings SET first_seen = ? WHERE key = ?');
  db.exec('BEGIN');
  for (const r of db.prepare("SELECT key, first_seen FROM postings WHERE key LIKE 'workable:%' AND closed_at IS NULL").all()) {
    const t = twin.get(`${WORKABLE_FILE_BOARD}:${r.key.slice(r.key.lastIndexOf(':') + 1)}`); if (!t) continue;
    if (r.first_seen && (!t.first_seen || r.first_seen < t.first_seen)) first.run(r.first_seen, t.key);
    close.run(at, r.key); ev.add(r.key, at, run, 'closed', { reason: 'same_job_in_workable_file' }); c.folded++;
  }
  db.exec('COMMIT'); return c;
}

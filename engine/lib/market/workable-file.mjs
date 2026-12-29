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
import { checkRobots } from '../robots.mjs';
import { LIST_READER_UA, netFetch, networkErrorText, retryAfterSeconds } from '../net-client.mjs';
import { decodeEntities, htmlToText } from '../html.mjs';
import { eventWriter } from './events.mjs';
import { countryName, employerSlug } from './open-boards.mjs';
export { countryName, employerSlug };

export const WORKABLE_FILE_BOARD = 'workablefile:all';
const TIMEOUT_MS = 12 * 60_000;
/** How recently the file must have listed a job for it to stand for the employer's own copy. */
const FRESH_DAYS = 3;

/** Robots-gated GET whose body is handed over as it arrives. */
export async function openTextStream(url, { timeoutMs = TIMEOUT_MS } = {}) {
  const gate = await checkRobots(url); if (gate.verdict === 'disallowed') return { status: 0, robots: 'disallowed', error: gate.reason };
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs); timer.unref?.();
  try {
    const res = await netFetch(url, { signal: ctl.signal, headers: { 'user-agent': LIST_READER_UA, accept: 'application/xml' } });
    if (!res.ok || !res.body) { clearTimeout(timer); await res.body?.cancel?.().catch(() => {}); const ra = res.headers.get('retry-after'); return { status: res.status || 0, error: `HTTP ${res.status}`, ...(res.status === 429 ? { retryAfter: ra, retryAfterSec: retryAfterSeconds(ra) } : {}) }; }
    const chunks = (async function* () { const d = new TextDecoder(); try { for await (const b of res.body) yield d.decode(b, { stream: true }); yield d.decode(); } finally { clearTimeout(timer); } })();
    return { status: res.status, chunks };
  } catch (e) { clearTimeout(timer); return { status: 0, error: networkErrorText(e, timeoutMs) }; }
}

/** A copy that does not keep the piece of the file it was cut from alive (107,047 jobs held 2 GB of it). */
const own = s => Buffer.from(s, 'utf8').toString('utf8');
const FIELD = /<(\w+)>\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*<\/\1>/g;
export function parseWorkableJob(xml, wants = () => false) {
  const f = {}; for (const m of xml.matchAll(FIELD)) f[m[1]] = m[1] === 'description' ? m[2] : own(m[2].trim());
  const id = f.referencenumber || /\/j\/([A-Za-z0-9]+)/.exec(f.url ?? '')?.[1]; if (!id) return null;
  const place = [...new Set([f.city, f.state, countryName(f.country)].filter(Boolean))].join(', ');
  return { id, title: decodeEntities(f.title ?? ''), url: f.url, company: decodeEntities(f.company ?? '') || null, department: f.category || null, date: f.date ?? null,
    places: [place, f.remote === 'true' ? 'Remote' : null].filter(Boolean), ...(wants(id) && f.description ? { description: htmlToText(f.description) } : {}) };
}

/** How often the file may be opened in one run, and the wait before each further try. */
export const WORKABLE_FILE_TRIES = 3;
const TRY_WAIT_MS = 30_000;

/** One pass over the file. */
async function readOnce(r, wants) {
  const jobs = new Map(); let buf = ''; let entries = 0; let unread = 0; let ended = false; let failed = null; let head = null;
  const take = xml => { const i = xml.lastIndexOf('<job>'); if (i < 0) return; entries++; const j = parseWorkableJob(xml.slice(i), wants); if (!j) { unread++; return; } const held = jobs.get(j.id); if (!held) jobs.set(j.id, j); else for (const p of j.places) if (!held.places.includes(p)) held.places.push(p); };
  try {
    for await (const chunk of r.chunks) { head ??= chunk.slice(0, 300); buf += chunk; let from = 0; for (let k = buf.indexOf('</job>'); k >= 0; k = buf.indexOf('</job>', from)) { take(buf.slice(from, k)); from = k + 6; } if (from) buf = buf.slice(from); }
    ended = /<\/source>\s*$/.test(buf);
  } catch (e) { failed = networkErrorText(e, TIMEOUT_MS); }
  return { jobs, entries, unread, ended, failed, head };
}

/**
 * The whole file: { jobs: [...one per job, every place on it...], declared_total, partial? }. A download whose connection drops is opened again, up to WORKABLE_FILE_TRIES
 * times (2026-12-29, harvest run 52521253847: the server hung up after 95,586 of 107,097 jobs, and 11,511 open jobs waited a day for their next read). Only a dropped
 * connection earns another try: a refusal is the answer, and a file that arrived without its last tag would arrive the same way again. The longest pass is kept.
 */
export async function readWorkableFile(url, c, open, { wants = () => false, pause = ms => new Promise(res => setTimeout(res, ms)) } = {}) {
  let best = null; let refused = null;
  for (let n = 1; n <= WORKABLE_FILE_TRIES; n++) {
    if (n > 1) await pause(TRY_WAIT_MS * (n - 1));
    const r = await open(url); if (r.status !== 200 || r.robots === 'disallowed' || !r.chunks) { refused = r; if (r.status || r.robots) break; continue; }   // status 0 = no connection
    const got = await readOnce(r, wants); if (n > 1) c.workable_file_tries = n;
    if (!best || !got.failed || got.jobs.size > best.jobs.size) best = got;
    if (!got.failed) break;
  }
  if (!best) return refused;
  const { jobs, entries, unread, ended, failed, head } = best;
  c.workable_file_entries = entries; c.workable_file_jobs = jobs.size; c.workable_file_unread = unread; if (failed) c.workable_file_cut = failed;
  if (!jobs.size) return { status: failed ? 0 : 200, data: null, error: failed ?? 'the answer is not a file of jobs', fail_evidence: { headers: {}, head } };
  return { status: 200, data: { jobs: [...jobs.values()], declared_total: jobs.size, ...(ended && !failed && !unread ? {} : { partial: true }) } };
}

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

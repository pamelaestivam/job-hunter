/**
 * store.mjs, the durable state, as plain JSON committed to the repo.
 *
 * There is no database and there is no server. The repo IS the database, git IS the
 * audit log, and a GitHub Action is the cron. That choice is deliberate: this survives
 * a container being reclaimed, costs nothing, is diffable in a pull request, and can be
 * read by a Claude session, by the candidate, and by the coach without any infrastructure.
 *
 * Files under data/:
 *   seen.json       job_key → { first_seen, last_seen, title, company }   (never rewritten backwards)
 *   jobs.json       the current live, gated, scored result set
 *   decisions.json  job_key → { verdict: yes|no|maybe, at, note }         (the candidate's picks)
 *   pipeline.json   job_key → application state machine
 *   health.json     per-company fetch health from the last run
 */

import { rm, readdir } from 'node:fs/promises';
import { loadData } from './loaders.mjs';
import { writeJsonAtomic, writeManyAtomic } from './atomic-write.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { BOX_MODE } from './geo.mjs';
import { pageKey } from './page-memory.mjs';

// fileURLToPath, not URL.pathname: the raw pathname keeps percent-encoding, so a checkout
// under a directory with a space in it resolved to a path that does not exist.
export const DATA_DIR = process.env.YOUWORK_DATA_DIR
  || join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'data');

/**
 * A path under the data directory, resolved through DATA_DIR. The ONE way for a tool to name a
 * file in data/ that is not one of the named loaders below (probes, repairs, captures, title-check,
 * inbox). Hardcoding `join(HERE, '..', 'data', ...)` instead ignores YOUWORK_DATA_DIR, which is how
 * the first extended-box run read the normal corpus and dirtied a tracked file outside
 * data/extended; gate.mjs's checkNoHardcodedDataPaths fails the build on it.
 */
export const dataPath = (...segments) => join(DATA_DIR, ...segments);

const paths = {
  seen: () => join(DATA_DIR, 'seen.json'),
  jobs: () => join(DATA_DIR, 'jobs.json'),
  decisions: () => join(DATA_DIR, 'decisions.json'),
  pipeline: () => join(DATA_DIR, 'pipeline.json'),
  health: () => join(DATA_DIR, 'health.json'),
  boxInventory: () => join(DATA_DIR, 'box-inventory.json'),
  readLog: () => join(DATA_DIR, 'read-log.json'),
  liveness: () => join(DATA_DIR, 'liveness.json'),
};

export function jobKey(j) {
  return `${j.company_id}:${j.ats_id}`;
}

/**
 * A content-derived key that survives a delete-and-relist.
 *
 * Employers routinely close a stale requisition and immediately repost it, which mints
 * a fresh ATS id. Keyed on the id alone, a 74-day-old req would come back tomorrow
 * wearing a "posted today" badge and take the top of her list off a role that really is
 * new. Freshness is the strongest single signal in the ranking, so it is also the one
 * most worth protecting from being gamed by accident.
 */
export function contentKey(j) {
  const city = (j.geo?.matched?.[0] ?? '').toLowerCase();
  const title = String(j.title ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `${j.company_id}|${title}|${city}`;
}

/**
 * Write via a temp file and rename. rename(2) is atomic within a filesystem, so a crash
 * mid-write leaves the previous good file rather than a half-written one, which matters
 * most for seen.json, the only file here that cannot be re-derived by fetching again.
 */
async function writeJson(p, value) {
  await writeJsonAtomic(p, value, { verifyJson: true });
}

// seen.json is strict: it is the only file here that a fresh fetch cannot rebuild.
export const loadSeen = () => loadData('seen', { path: paths.seen(), fallback: {}, strict: true });
export const loadJobs = () => loadData('jobs', { path: paths.jobs(), fallback: { generated_at: null, jobs: [] }, corrupt: 'fallback' });
/**
 * The liveness ledger, loaded through the same seam as every other data file so that
 * YOUWORK_DATA_DIR still redirects it. Hardcoding `data/liveness.json` in a caller would
 * quietly read the REAL ledger during a --fixtures run against a copied data directory,
 * which is the class of leak the write floor exists to stop.
 */
export const loadLiveness = () => loadData('liveness', { path: paths.liveness(), fallback: { checks: {} }, corrupt: 'fallback' });
// Written by hand, never rebuilt by a fetch: a damaged file must stop the command. Read as empty, the next save replaced it with one entry (2026-12-24).
export const loadDecisions = () => loadData('decisions', { path: paths.decisions(), fallback: {}, strict: true });
export const loadPipeline = () => loadData('pipeline', { path: paths.pipeline(), fallback: {}, strict: true });
export const loadHealth = () => loadData('health', { path: paths.health(), fallback: {}, corrupt: 'fallback' });

export const saveSeen = v => writeJson(paths.seen(), v);
export const saveJobs = v => writeJson(paths.jobs(), v);
export const saveDecisions = v => writeJson(paths.decisions(), v);
export const savePipeline = v => writeJson(paths.pipeline(), v);
export const saveHealth = v => writeJson(paths.health(), v);

/**
 * Publish a whole run's output, or publish none of it.
 *
 * A sweep writes six files that only mean anything together: the corpus, the ledger, health,
 * and three digests. They were six independent `writeJson` calls. Each one is atomic on its
 * own, and that is not the property that matters here: the window between them is the whole
 * serialisation of a 12MB corpus, and a runner killed inside it leaves `jobs.json` from this
 * run beside a `seen.json` from the last one, with `latest.md` describing whichever got
 * through. That is precisely the state `verify-data.mjs` was written to detect, arrived at
 * from the other direction.
 *
 * A filesystem does not offer a cross-file transaction, so this does the two things that are
 * actually available:
 *
 *   1. **Every file is fully written before ANY of them is published.** The staging phase can
 *      fail on a full disk or a serialisation error, and when it does, nothing has moved: the
 *      temp files are removed and the committed set is exactly as it was.
 *   2. **Publication is renames only.** rename(2) is a metadata operation, so the window in
 *      which the set can be seen half-published shrinks from the duration of the writes to
 *      the duration of six renames.
 *
 * It cannot be made a true transaction, and pretending otherwise would be worse than saying
 * so. What closes the remaining gap is the post-write `verify-data.mjs` step in scout.yml and
 * pulse.yml: if a run is killed between renames, nothing commits the result.
 *
 * @param {Array<[string, any]>} entries [absolute path, value]. A string value is written as
 *   text; anything else is serialised as JSON, matching writeJson.
 */
export async function commitAll(entries) {
  // One definition of "stage everything, then move everything": lib/atomic-write.mjs.
  return writeManyAtomic(entries.map(([p, value]) => [p, typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n']));
}

/**
 * Keep the dated digest archive bounded.
 *
 * `data/digest/` gains a 40 to 150KB dated file every day and nothing ever removed one. That
 * is the only genuinely unbounded growth in `data/`: roughly 18MB of working tree a year,
 * forever, for files nobody opens after the week they describe.
 *
 * Measured 2026-08-19, which is why the OTHER three growth suspicions were dismissed rather
 * than acted on: pretty-printing `jobs.json` costs 0.15MB per commit compressed (1.10MB
 * against 0.95MB minified, a 14% saving for all of its readability); 471 of 529 descriptions
 * are byte-identical between two runs, so git already stores them essentially once; and
 * `health.json` has cost 199KB across the entire history. This one is different because it
 * accumulates FILES rather than revisions of one file, and git compresses revisions, not
 * accumulation.
 *
 * Deleting from the working tree loses nothing: every pruned digest stays in git history, and
 * `latest.md` plus the corpus are what any reader actually uses. The default keeps a quarter
 * of a year, which comfortably covers the campaign arc a debrief would look back over.
 *
 * @returns {Promise<string[]>} the files removed
 */
export async function pruneDigests(dir = join(DATA_DIR, 'digest'), keep = 90) {
  let entries;
  try { entries = await readdir(dir); } catch { return []; }
  const dated = entries.filter(f => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort();
  if (dated.length <= keep) return [];
  const doomed = dated.slice(0, dated.length - keep);
  for (const f of doomed) await rm(join(dir, f), { force: true });
  return doomed;
}

/**
 * Remove debris from a previous run that died mid-write.
 *
 * `writeJson` and `commitAll` both stage as `<path>.tmp`. A process killed between the write
 * and the rename leaves one behind, and `git add -A data/` in both writing workflows would
 * commit it: a file that looks like a backup, is not one, and is the same size as the corpus.
 * Cheap to sweep, and the count is worth reporting rather than swallowing.
 */
export async function sweepTempFiles(dir = DATA_DIR) {
  const swept = [];
  const walk = async d => {
    let entries;
    try { entries = await readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.name.endsWith('.tmp')) { await rm(p, { force: true }); swept.push(p); }
    }
  };
  await walk(dir);
  return swept;
}

/**
 * Every requisition inside the commute box, whatever track it belongs to.
 *
 * jobs.json is the CURATED view: it holds what survived the title prefilter, the review bar
 * and the scorer, which is the right thing for her to read. This file is the CENSUS, and it
 * exists because the coach asked for access to all job positions from all Tier 1 and Tier 2
 * employers within the box, and the curated view cannot answer that by construction: the title
 * prefilter discards a median 93% of everything fetched, and it used to run BEFORE the commute
 * box, so no employer in this repo could report how many roles it has open inside her box.
 *
 * Keeping the two separate is the point. Flooding her digest with every in-box accountant req
 * would be a worse product; being unable to say what the box contains is a worse search.
 */
export const loadBoxInventory = () => loadData('boxInventory', { path: paths.boxInventory(), fallback: { generated_at: null, employers: {}, jobs: [] }, corrupt: 'fallback' });
export const saveBoxInventory = v => writeJson(paths.boxInventory(), v);

/**
 * THE READ LOG: every requisition page rung 3 has actually fetched, and when.
 *
 * ## The bug it exists to fix, measured on the 2026-08-20 corpus
 *
 * the page memory (lib/page-memory.mjs), which stops rung 3 re-fetching a page whose posting we already hold,
 * was built from `seen.json`. But `seen.json` only ever receives requisitions that survived
 * the TITLE PREFILTER and the commute box, because `recordSightings` is handed `gated`. So a
 * page we fetched, read, and correctly discarded left no trace anywhere, and the next run
 * selected it again. Every run. Forever.
 *
 *   AMD      fetched 1,140 requisition pages;  ledger held 19
 *   Meta     fetched   432;                    ledger held 80
 *   Rivian   fetched   390;                    ledger held  8
 *
 * Rung 3 costs one request per requisition, so that is 1,121 wasted requests per run at AMD
 * alone, and it is the actual reason Meta never finishes inside its 480-second budget: it is
 * not a slow employer, it is re-reading the same 350 pages it read yesterday. The budget
 * message named the clock and hid the cause, which is this repo's recurring failure shape,
 * a coverage bug wearing a success message.
 *
 * A sitemap `lastmod` would solve it for free, and `selectJobUrls` already uses one where it
 * exists. These boards do not publish one, and the code correctly keeps an entry with no
 * lastmod rather than assuming it is unchanged. So the memory has to be ours.
 *
 * ## Why it is a LEDGER and not a derived file
 *
 * A fetch cannot rebuild it: it records what we did, not what an employer published. That puts
 * it in `seen.json`'s class, so `merge-data.mjs` UNIONS it rather than taking a side, and
 * `.gitattributes` stops git line-merging it.
 *
 * ## The two ways an entry stops counting, both deliberate
 *
 * A page is re-read after `ttlDays`, because a live requisition can be edited and a sitemap
 * without lastmod will never tell us. And the WHOLE log is dropped when her track vocabulary
 * changes, because every entry in it encodes a decision that vocabulary made. Widening a track
 * and then not re-reading the pages the old vocabulary rejected would make the widening
 * invisible, which is the same silent-absence failure in a new place.
 */
/**
 * Loud on corruption, but never fatal.
 *
 * This is a CACHE of what we fetched, so unlike `seen.json` it can be rebuilt: the cost is one
 * expensive run that re-reads every rung-3 board, not lost history. Refusing to run would be
 * the wrong trade. Silently rebuilding would be the other wrong trade, because the symptom is
 * "the run budget blew up for no reason" appearing weeks later with nothing connecting it to
 * the cause. So: rebuild, and say so where a runner log will show it.
 */
export async function loadReadLog() {
  const p = paths.readLog();
  const empty = { profile_fingerprint: null, urls: {} };
  let parsed;
  try { parsed = await loadData('readLog', { path: p, fallback: empty, shape: 'off' }); } catch (e) {
    console.error(`▸ ${p} is not valid JSON (${e.message}), so the rung-3 read cache is being `
      + 'REBUILT. Expect one expensive run: every requisition page is read again. This file is '
      + 'a cache, not a ledger, so nothing is lost; restore it with `git checkout HEAD -- '
      + `${p}` + '` if you would rather not pay for the re-read.');
    return empty;
  }
  // A file that parses but is not the shape we wrote is the same problem wearing a
  // different hat, and `Object.keys(undefined)` would throw two stages later.
  if (!parsed || typeof parsed !== 'object' || typeof parsed.urls !== 'object' || !parsed.urls) {
    console.error(`▸ ${p} parsed but carries no urls map, so the rung-3 read cache is being `
      + 'REBUILT. Expect one expensive run: every requisition page is read again.');
    return empty;
  }
  return parsed;
}
export const saveReadLog = v => writeJson(paths.readLog(), v);

/**
 * Fold this run's reads in, drop what has aged out, and reset entirely on a vocabulary change.
 *
 * Pure, so the suite can assert every branch of it without a filesystem.
 */
export function updateReadLog(log, { read = [], missed = [], nowISO, fingerprint, ttlDays = 30 } = {}) {
  const now = Date.parse(nowISO);
  const changed = Boolean(log?.profile_fingerprint) && log.profile_fingerprint !== fingerprint;
  const urls = changed ? {} : { ...(log?.urls ?? {}) };
  const cutoff = now - ttlDays * 864e5;
  let expired = 0;
  for (const [u, at] of Object.entries(urls)) {
    const t = Date.parse(at);
    if (!Number.isFinite(t) || t < cutoff) { delete urls[u]; expired++; }
  }
  // DAY precision, not full ISO, and it is about git rather than about time.
  //
  // This file is rewritten by every sweep and every hourly pulse. With a full timestamp, a URL
  // re-read on the same day produces a diff on its line every single run, so a 550KB file churns
  // ten times a day for no information: the TTL is 30 days and cannot tell 09:00 from 23:00.
  // With a date, an unchanged read is a byte-identical line and git stores nothing new.
  //
  // Backwards compatible on purpose: `Date.parse` reads both forms, so an existing log written
  // with full timestamps keeps working and converts itself as entries are re-read.
  const day = String(nowISO).slice(0, 10);
  // Keys as lib/page-memory.mjs spells them, so an address with a long dash is one page here and in the lookup.
  for (const u of read) if (u) urls[pageKey(u)] = day;
  /**
   * The pages that were asked and did not give their posting (404, a refusal, no answer, declined by robots.txt), each with how many times
   * running and the last day. Needed since a page nothing has read is always due (page-memory.mjs): without it a dead page still on the
   * employer's list would be asked on every run. It is only a wait, never a closure, and a page read since leaves the list.
   */
  const misses = {};
  for (const [u, m] of Object.entries(log?.misses ?? {})) {
    const t = Date.parse(m?.at);
    if (Number.isFinite(t) && t >= cutoff) misses[u] = m;
  }
  for (const { url, why = null } of missed) {
    if (!url) continue;
    const k = pageKey(url);
    misses[k] = { n: (misses[k]?.n ?? 0) + 1, at: day, why };
  }
  for (const u of read) if (u) delete misses[pageKey(u)];
  return {
    log: { profile_fingerprint: fingerprint, updated_at: nowISO, urls, ...(Object.keys(misses).length ? { misses } : {}) },
    // Reported, never silent: this is a gate that decides what is never fetched, and the house
    // rule is a counter on both sides of one.
    stats: { held: Object.keys(urls).length, added: read.length, expired, reset_on_vocabulary_change: changed,
      missed: missed.length, misses_held: Object.keys(misses).length },
  };
}

/**
 * The fingerprint is the TRACK VOCABULARY and nothing else.
 *
 * It is the only part of the profile that decides whether a fetched page was discarded, so
 * keying on the whole file would reset the log on an unrelated edit (a threshold, a comment)
 * and buy a full re-read of every rung-3 board for nothing.
 */
export function vocabularyFingerprint(profile) {
  const vocab = (profile?.tracks ?? []).map(t => [
    t.key ?? t.id ?? '', ...(t.title_exact ?? []), ...(t.title_strong ?? []), ...(t.title_adjacent ?? []),
  ].join('\u0000'));
  return createHash('sha1').update(vocab.join('\u0001')).digest('hex').slice(0, 16);
}

/**
 * Record sightings. `first_seen` is written once and never moved backwards, that is
 * what makes the freshness bonus trustworthy across runs.
 *
 * Three things this has to get right, each of which was a real bug:
 *
 * 1. **Cold start.** The first time a company is ever polled, every one of its
 *    postings is new *to us* and none of them are new *to the market*. Without a
 *    floor, adding sixty employers at once produces a digest where everything is
 *    "posted today" and the freshness signal, the most valuable one she has, is
 *    pure noise on exactly the run she first sees.
 *
 * 2. **Reposts.** A req deleted and relisted gets a fresh ATS id. Matching on the
 *    content key inherits the original first_seen, so a 74-day-old role cannot
 *    reappear at the top of the list wearing a NEW badge.
 *
 * 3. **Failed polls must not expire anything.** One HTTP 500 from Adobe would
 *    otherwise mark every Adobe req closed and drop them out of her pipeline. Expiry
 *    runs only for companies whose fetch actually succeeded.
 *
 * 4. **"Closed" means gone from the board, not gone from our filter.** `jobs` here is
 *    the gated, title-filtered survivor set. Expiring against it meant a req that was
 *    still open but had merely stopped matching, a retitle, a location edit that moved
 *    it out of the box, a scoring change on our side, was recorded as CLOSED. That is
 *    a lie in the ledger and it is sticky: `closed` entries never come back. Pass
 *    `liveKeys` (every key the feed returned, before any filtering) and expiry means
 *    what it says.
 *
 * @param {Set<string>} okCompanies company ids whose feed was read end to end
 * @param {Set<string>} liveKeys    every job key seen in this run's raw feed output
 */
export function recordSightings(seen, jobs, nowISO, okCompanies = null, liveKeys = null) {
  const now = Date.parse(nowISO);
  const COLD_START_FLOOR_DAYS = 7;

  // Which companies have we ever successfully seen before this run?
  const knownCompanies = new Set(Object.values(seen).map(v => v.company_id).filter(Boolean));

  // Content-key index over everything we have ever seen, for repost matching. The key
  // travels with the entry so a candidate repost can be tested for still being live.
  const byContent = new Map();
  for (const [k, v] of Object.entries(seen)) {
    if (v.content_key && !byContent.has(v.content_key)) byContent.set(v.content_key, { ...v, key: k });
  }

  // Computed up front, not as we go: the sibling that proves a "repost" is really a
  // second concurrent req can appear later in the list than the job being judged.
  const currentKeys = new Set(jobs.map(j => jobKey(j)));

  const live = new Set();
  let brandNew = 0, reposts = 0, coldStarted = 0, feedDated = 0;

  for (const j of jobs) {
    const k = jobKey(j);
    const ck = contentKey(j);
    live.add(k);

    if (seen[k]) {
      /**
       * `last_seen` is the most recent record; `last_confirmed` is the most recent SIGHTING.
       *
       * A HELD role was not observed this run: its employer was not read in full, so the row was
       * carried from the previous corpus rather than returned by a feed. `last_seen` still
       * advances, because the record genuinely is the most current one we hold and seen-merge
       * uses it to pick a winner between two runs.
       *
       * That is exactly why a second field is needed. Ageing a held row against `last_seen`
       * could never expire anything: the row would keep renewing its own lease every run, for
       * ever, at precisely the employers that are never read in full. `last_confirmed` only
       * moves when a feed actually returned the requisition, so heldCorpus can bound how long a
       * row may be carried on inference alone.
       *
       * The first time an entry that predates this field is held, `last_seen` still holds its
       * genuine last sighting, so it is seeded from there before being advanced. Seeding after
       * the advance would hand every legacy row a fresh lease on the run this shipped.
       */
      if (j.held_from) {
        seen[k].last_confirmed ??= seen[k].last_seen ?? seen[k].first_seen;
        seen[k].last_held = nowISO;
      } else {
        seen[k].last_confirmed = nowISO;
        delete seen[k].last_held;
      }
      seen[k].last_seen = nowISO;
      // Clear the whole closed/filtered record, not just the flag. Leaving a stale
      // `closed_at` on a req that is demonstrably open again makes every later reading
      // of the ledger wrong about when, or whether, it ever went away.
      seen[k].closed = false;
      delete seen[k].closed_at;
      delete seen[k].filtered_out;
      delete seen[k].filtered_at;
      continue;
    }

    const priorPost = j.posted_at && Date.parse(j.posted_at) < now ? j.posted_at : null;
    // A repost inherits its predecessor's date ONLY if that predecessor is actually gone.
    // contentKey is company|title|city, so two distinct reqs open at the same time with
    // the same title, common for a team hiring two of the same role, collapsed to one
    // key, and the genuinely new one inherited the older one's first_seen and lost its
    // freshness bonus. A live sibling is not a repost of anything.
    const candidate = byContent.get(ck);
    const repost = candidate && (candidate.closed || !currentKeys.has(candidate.key)) ? candidate : null;
    const firstCompanyPoll = !knownCompanies.has(j.company_id);

    let first_seen;
    let origin;
    if (repost?.first_seen) {
      first_seen = repost.first_seen;      // inherit, this role is not new
      origin = 'repost';
      reposts++;
    } else if (priorPost) {
      first_seen = priorPost;              // the ATS told us the real date; trust it
      origin = 'ats_posted_at';
    } else if (j.feed_first_seen && Date.parse(j.feed_first_seen) <= now) {
      // The shared feed's own sighting date (lib/feed.mjs feedFirstSeen): better than a guess, and never a reader's history.
      first_seen = j.feed_first_seen;
      origin = 'feed_first_seen';
      feedDated++;
      // New to this reader either way; on an employer it already polled it is also what the digest calls brand new (review 2026-12-25).
      if (!firstCompanyPoll) brandNew++;
    } else if (firstCompanyPoll) {
      first_seen = new Date(now - COLD_START_FLOOR_DAYS * 864e5).toISOString();
      origin = 'cold_start_floor';
      coldStarted++;
    } else {
      first_seen = nowISO;                 // genuinely appeared between two polls
      origin = 'observed_new';
      brandNew++;
    }

    seen[k] = {
      first_seen, origin, last_seen: nowISO, last_confirmed: nowISO, content_key: ck,
      company_id: j.company_id, company: j.company, title: j.title, apply_url: j.apply_url,
      // Only set by page-fetching adapters (rung 3). It is the address we READ, which is what
      // the incremental dedup needs, and it is not always the address we send her to.
      ...(j.source_url && j.source_url !== j.apply_url ? { source_url: j.source_url } : {}),
    };
  }

  // Expiry, but only where we actually looked, and only for reqs the FEED dropped.
  let closed = 0, filtered = 0, reopened = 0;
  const stillOnBoard = liveKeys ?? live;
  for (const [k, v] of Object.entries(seen)) {
    if (live.has(k)) continue;
    if (v.closed) {
      // The board, read in full this run, still lists it: the closure was wrong (or the employer took it back). `closed` is only ever written
      // from a list, below, so a list may undo it. 2026-12-25: a client closed postings the shared feed had only filtered.
      if (v.company_id && okCompanies?.has(v.company_id) && stillOnBoard.has(k)) {
        v.closed = false; delete v.closed_at;
        v.filtered_out = true; v.filtered_at = nowISO; reopened++;
      }
      continue;
    }
    // An entry with no company_id predates that field; expiring it would be guesswork.
    if (okCompanies && (!v.company_id || !okCompanies.has(v.company_id))) continue;
    if (stillOnBoard.has(k)) {
      // Still posted, just no longer a match for us. Record it as such, not closed.
      if (!v.filtered_out) { v.filtered_out = true; v.filtered_at = nowISO; filtered++; }
      continue;
    }
    v.closed = true;
    v.closed_at = nowISO;
    closed++;
  }

  return { brandNew, closed, filtered, reopened, reposts, coldStarted, feedDated, liveCount: live.size };
}

/**
 * Assign pick codes. A code is an IDENTITY, not a rank.
 *
 * It is minted once per requisition and stored in the ledger, so it means the same job
 * tomorrow as it does today. Codes used to be re-derived from score order on every run,
 * and CI runs the scout several times a weekday: she reads a digest, replies "A4" an hour
 * later, and by then A4 is a different job, kit.mjs resolves the code against whatever
 * jobs.json currently says, so she gets a kit for a role she never chose.
 *
 * The LETTER still reflects the current band, because that is the signal she reads at a
 * glance. Only the number is fixed, so a role can move A7 → B7 as it ages: same job, new
 * advice. `resolvePick` matches on the NUMBER for exactly that reason, so a letter that has
 * moved since she read the digest can never cost her a kit.
 *
 * THE LADDER, and every rung of it was measured wrong on 2026-08-27:
 *
 *   W  she is already working on it (in flight, or submitted). The strongest signal on the
 *      card, so it wins over every band below. A submitted role was once rendered "apply now" in
 *      the digest of the day it was submitted.
 *   D  the rescue band: under the review bar, in a starved high-EV lane, surfaced anyway.
 *   C  the posting never said where the desk is.
 *   A  clears the cold-apply bar.
 *   B  clears the referral bar. THE LEGEND HAS ALWAYS PROMISED THIS AND THE CODE NEVER
 *      DELIVERED IT: `assignPickIds` was handed only the apply threshold, so everything
 *      below it became `B`, and 349 of 554 `B` codes were under the referral bar, wearing a
 *      letter whose printed meaning is "worth it with a referral".
 *   E  inside the box, above the review floor, below the referral bar. Real, pickable, and
 *      until now indistinguishable from a referral-grade role.
 *
 * `taken` is seeded from the WHOLE ledger, not just this run's roles. Scoping it to live
 * jobs let a closed req's number be handed to a new one and then reclaimed by the original
 * on reopen, two live requisitions holding one code, exactly the failure durable codes
 * exist to prevent. A number stays retired for as long as the ledger remembers it;
 * pruneSeen releases it long after any req could plausibly come back.
 */
/** First number minted for a requisition seen only by an extended-box run. */
export const EXTENDED_PICK_BASE = 100000;
export const REMOTE_PICK_BASE = 200000;

export function assignPickIds(jobs, seen, applyThreshold, referralThreshold = null) {
  const taken = new Set(Object.values(seen).map(v => v?.pick_n).filter(n => Number.isInteger(n)));
  /**
   * An extended-box run mints from a separate number space. A requisition is identified by its
   * NUMBER everywhere (the tracker merges on it, `resolvePick` matches on it), and the normal
   * sweep and an extended run are two writers that never see each other's ledger once they have
   * diverged. Both minting "the lowest free number" would hand one number to two different
   * requisitions, and a tracker row or a pick would then silently mean the wrong role. Numbers
   * an extended run mints for requisitions only IT sees start at EXTENDED_PICK_BASE, far above
   * anything the normal sweep will reach; a requisition the normal ledger already numbered keeps
   * that number, because the extended directory is seeded from it.
   */
  let nextN = BOX_MODE === 'extended' ? EXTENDED_PICK_BASE : BOX_MODE === 'remote' ? REMOTE_PICK_BASE : 1;
  const mintN = () => { while (taken.has(nextN)) nextN++; taken.add(nextN); return nextN; };

  for (const j of jobs) {
    let n = seen[j.key]?.pick_n;
    if (!Number.isInteger(n)) {
      n = mintN();
      // Persist even if this key has no ledger entry yet, or the code is re-minted (and
      // therefore may differ) on the very next run, which is the bug this function exists
      // to remove.
      seen[j.key] = { ...(seen[j.key] ?? {}), pick_n: n };
    }
    // `D` is the rescue band: in box, in a starved high-EV track, scored under the review bar
    // and surfaced deliberately. It is read from the job rather than from the score, because
    // that is the whole point of the band, by score alone it is indistinguishable from the
    // 600-odd roles that stay unshown.
    j.pick_id = `${pickLetter(j, applyThreshold, referralThreshold)}${n}`;
  }
  return jobs;
}

/**
 * The band letter for one job. Split out so the digest legend and the code that mints the
 * letter can be checked against each other by a test rather than by reading two files.
 */
export function pickLetter(j, applyThreshold, referralThreshold = null) {
  // Campaign first. Everything below is advice about a cold application, and there is no
  // such advice to give about a requisition she has already sent or is midway through.
  const disposition = j.campaign?.disposition;
  if (disposition && disposition !== 'open') return 'W';
  // `D` is the rescue band: in box, in a starved high-EV track, scored under the review bar
  // and surfaced deliberately. It is read from the job rather than from the score, because
  // that is the whole point of the band, by score alone it is indistinguishable from the
  // 600-odd roles that stay unshown.
  // `F` is the stretch band: a lower-fit role at a top employer, shown with its score (scout.mjs selectStretchBand). It rides the rescued flag.
  if (j.rescued) return j.stretch ? 'F' : 'D';
  if (j.geo?.verdict === 'ambiguous') return 'C';
  // A remote seat whose country is only inferred from its office list is never advised as "apply now": referral band at most.
  if (j.geo?.country_unconfirmed) return referralThreshold == null || j.fit.score >= referralThreshold ? 'B' : 'E';
  if (j.fit.score >= applyThreshold) return 'A';
  // A null referral threshold keeps the pre-2026-08-27 behaviour rather than inventing a
  // band boundary a caller never supplied. Callers inside this repo always supply it.
  if (referralThreshold == null || j.fit.score >= referralThreshold) return 'B';
  return 'E';
}

/**
 * Resolve a code she typed to a job, matching on the NUMBER.
 *
 * The letter is advice and the docs tell her so: "Only the letter can move. Match on the
 * number." Every consumer nonetheless matched on the whole code, so a role that crossed a
 * threshold between the digest she read and the moment she replied simply could not be
 * picked, and the error she got was "nothing matched" rather than anything true. Matching
 * on the number makes the documented rule the implemented one.
 *
 * A bare number is accepted too, and so is a full code with the wrong letter. What is NOT
 * accepted is an ambiguous string: two jobs can never hold one number, so there is nothing
 * to disambiguate, and a non-numeric code returns nothing rather than guessing.
 */
export function resolvePick(jobs, code) {
  const n = String(code ?? '').match(/(\d+)\s*$/)?.[1];
  if (!n) return null;
  return (jobs ?? []).find(j => String(j.pick_id ?? '').match(/(\d+)\s*$/)?.[1] === n) ?? null;
}

/** Merge a batch of candidate verdicts (yes/no/maybe) into the decision ledger. */
export function applyDecisions(decisions, entries, nowISO) {
  for (const e of entries) {
    decisions[e.key] = {
      verdict: e.verdict,
      at: nowISO,
      note: e.note ?? null,
      title: e.title ?? decisions[e.key]?.title ?? null,
      company: e.company ?? decisions[e.key]?.company ?? null,
      // Kept so a verdict can still be read back by the code she actually spoke.
      pick_id: e.pick_id ?? decisions[e.key]?.pick_id ?? null,
    };
  }
  return decisions;
}

export const PIPELINE_STATES = [
  'shortlisted',   // engine surfaced it
  'liked',         // the candidate said yes
  'kit_ready',     // resume + application kit generated and in Drive
  'applied',       // she clicked submit on the company's own site
  'responded',
  'interviewing',
  'offer',
  'closed',
  // Set aside by her or the coach, never submitted (2026-11-04, "those old ones should already be
  // considered ignored"). Last in the order on purpose: kit_ready -> ignored is a forward move.
  // campaign.mjs maps it to `closed`, so no list re-proposes it, and leaving it is never counted as a
  // regression (a set-aside job she later wants is simply picked up again with `apply.mjs log`).
  'ignored',
];

export function advance(pipeline, key, state, meta = {}, nowISO = new Date().toISOString()) {
  // Validate. An unrecognised state was accepted silently and then never matched any
  // reader, so an application could sit in a state nothing in the system reports on.
  if (!PIPELINE_STATES.includes(state)) {
    throw new Error(`unknown pipeline state "${state}", expected one of: ${PIPELINE_STATES.join(', ')}`);
  }
  const cur = pipeline[key] ?? { key, history: [] };
  // These ledgers are meant to be hand-editable (that is the point of plain JSON in git),
  // and a hand-written entry with no `history` array made this throw.
  if (!Array.isArray(cur.history)) cur.history = [];

  /**
   * A BACKWARDS transition has to be asked for in words.
   *
   * PIPELINE_STATES is ordered, and until 2026-08-27 nothing read that order. `kit.mjs`
   * called `advance(..., 'kit_ready')` unconditionally for every pick, so `/pick` on a
   * requisition she had already submitted rewrote `applied` back to `kit_ready` and the
   * only record that she had applied was gone. Nothing warned; `verify-data`'s history
   * check compares TIMESTAMPS, not states, so it would not have caught it either.
   *
   * Regression is still a legitimate move and is not forbidden here. outcomes.mjs already
   * documents the case: a req is reposted, or the resume is retailored, and a new kit is
   * genuinely built after an application. What changes is that the caller has to say so,
   * and the reason is written into the history entry, so the ledger keeps the audit trail
   * rather than quietly losing a state.
   */
  const from = cur.state ? PIPELINE_STATES.indexOf(cur.state) : -1;
  const to = PIPELINE_STATES.indexOf(state);
  const backwards = from >= 0 && to < from && cur.state !== 'ignored';
  const reason = typeof meta.regression_reason === 'string' && meta.regression_reason.trim()
    ? meta.regression_reason.trim() : null;
  if (backwards && !reason) {
    throw new Error(
      `refusing to move ${key} backwards from "${cur.state}" to "${state}": that would erase the `
      + `fact that it reached "${cur.state}". If this is a deliberate rebuild (the req was `
      + 'reposted, or the resume was retailored), pass meta.regression_reason saying why.');
  }

  cur.key = cur.key ?? key;
  cur.state = state;
  cur.updated_at = nowISO;
  Object.assign(cur, meta);
  cur.history.push({ state, at: nowISO, ...(backwards ? { regressed_from: PIPELINE_STATES[from], reason } : {}) });
  pipeline[key] = cur;
  return cur;
}

/**
 * Record a note on an entry that is ALREADY in `state`, without touching its state clock.
 *
 * `apply.mjs log <key> applied --note "..."` on an application that is already `applied` used to call
 * advance(), which pushed a second `applied` history row and reset `updated_at`. Two readers measure
 * from those (campaign.mjs daysInState, outcomes.mjs lastReached), so a referral note logged on day 9
 * made a 9-day-old application read as 0 days old (found 2026-11-05 while wiring referral asks to the
 * log). A note is information about the application, not a new transition, so it is appended to
 * `debriefs` only. Returns true when it handled the call, false when the state really changes.
 */
export function noteOnly(pipeline, key, state, debrief) {
  const cur = pipeline[key];
  if (!cur || cur.state !== state || !debrief) return false;
  const prior = Array.isArray(cur.debriefs) ? cur.debriefs : [];
  cur.debriefs = [...prior, debrief];
  return true;
}

/**
 * Drop long-closed entries so the ledger does not grow without bound.
 *
 * seen.json is rewritten in full on every run and committed, so each entry costs a diff
 * line twice a weekday forever. Entries are only ever dropped once a req has been gone
 * long enough that its first_seen can no longer affect a ranking, well past any repost
 * window we would want to honour.
 */
export function pruneSeen(seen, nowISO, retainDays = 180) {
  const cutoff = Date.parse(nowISO) - retainDays * 864e5;
  let pruned = 0;
  for (const [k, v] of Object.entries(seen)) {
    if (!v.closed || !v.closed_at) continue;
    if (Date.parse(v.closed_at) > cutoff) continue;
    delete seen[k];
    pruned++;
  }
  return pruned;
}

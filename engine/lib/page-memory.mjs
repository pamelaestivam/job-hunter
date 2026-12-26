/**
 * page-memory.mjs: what the sweep remembers about each requisition PAGE of an employer read page by page (lib/jsonld-feed.mjs), and the
 * one answer to "is this page due to be read?". Pure: no file, no network, no clock of its own.
 *
 * ## The defect this replaces (2026-12-25)
 *
 * The decision used to be one date window: a page we did not hold was read only when the employer's own `lastmod` was newer than the
 * LAST RUN. So a page that was not read on the run it appeared (a cap, a time budget, a refusal, a title word added later) looked
 * "unchanged" on the next run and on every run after it, for ever, and nothing said so. And a page we DID hold was never read again,
 * whatever the employer changed on it. Measured on the shared feed's own state against the employers' published lists: Google 38 pages
 * never read and 97 edited since we read them, two of the never-read ones on her list (77628344111112902, 116285901633397446);
 * Lam Research 203 never read, Cisco 585 and Abbott 1,599 in the remote region, HPE 275 in the extended one.
 *
 * ## The rule
 *
 * The memory is per page, not per run. A page is due when:
 *   never_read   nothing has ever read it, or its memory aged out (store.mjs updateReadLog, 30 days). Its date is irrelevant.
 *   relisted     the ledger closed its requisition, the employer lists the page, and nothing has read it since the closure. Read once:
 *                an open posting is seen again and reopens its entry (store.mjs recordSightings), a dead one stays closed.
 *   edited       the employer's date says it changed after our last read (a date a whole board shares says nothing, see rebuildStamps).
 * and not due when:
 *   waiting      it answered 404, refused or did not answer lately: asked again after a growing wait, never every run (missWaitDays).
 *   known        read, and unchanged since.
 *
 * The caps, the time budgets, robots.txt and the politeness gap are the caller's and are unchanged: this decides WHICH pages the same
 * number of requests is spent on.
 */
import { createHash } from 'node:crypto';
import { stripEmDashesStored } from './house-style.mjs';

/**
 * One page, one key, however its address was written down. Stored files carry no U+2014 (house-style.mjs), so an address that contains
 * one is stored with a hyphen and never matched the employer's own spelling again: the page read as never seen, and its held row as gone
 * from the board (measured 2026-12-25: Adobe 5, Cisco 3, HPE 1 job pages). The percent-encoded form is the same address too.
 */
export const pageKey = url => stripEmDashesStored(String(url ?? '').trim().replace(/%E2%80%94/gi, '-'));
/** The addresses of a set or list, as page keys. */
export const pageKeys = urls => new Set([...(urls ?? [])].map(pageKey));
/** An address as it is stored: a long dash is percent-encoded, which is the same address, so the house style never alters it. */
export const storableAddress = url => (typeof url === 'string' ? url.replace(/\u2014/g, '%E2%80%94') : url);

const day = at => (at ? String(at).slice(0, 10) : null);
const later = (a, b) => (!a ? b : !b ? a : a > b ? a : b);

/**
 * address -> { read, closed }: the day we last read the page and the day the ledger closed its requisition (null when it is open).
 * `has()` answers "have we dealt with this page", so this map stands in for the plain set of known addresses everywhere.
 *
 * @param {object}   seen      the sightings ledger
 * @param {object}   readUrls  the read log's address -> day (store.mjs); pass {} when the log must not be used (a changed vocabulary)
 * @param {Function} isLost    (key, entry) => true for an entry whose requisition was read and never carried: it does not make its page known
 * @param {Set}      except    page keys left out on purpose (pages the caller wants read again)
 */
export function pageMemory({ seen = {}, readUrls = {}, isLost = () => false, except = new Set() } = {}) {
  const memory = new Map();
  for (const [u, at] of Object.entries(readUrls ?? {})) {
    const k = pageKey(u);
    if (k && !except.has(k)) memory.set(k, { read: later(memory.get(k)?.read ?? null, day(at)), closed: null });
  }
  for (const [key, v] of Object.entries(seen ?? {})) {
    const lost = isLost(key, v);
    for (const u of [v?.source_url, v?.apply_url]) {
      const k = u ? pageKey(u) : null;
      if (!k || except.has(k)) continue;
      const held = memory.get(k);
      if (lost && !held) continue;
      const read = lost ? held.read : later(held?.read ?? null, day(v.last_confirmed ?? v.last_seen ?? v.first_seen));
      memory.set(k, { read, closed: v.closed ? later(held?.closed ?? null, day(v.closed_at)) : held?.closed ?? null });
    }
  }
  return memory;
}

/**
 * The dates that say nothing about a single page: one minute (or one day, when the employer gives only days) stamped on more than
 * REBUILD_MIN pages and more than a fifth of the dated list is the site being rebuilt, not that many postings being edited. Measured
 * 2026-12-25: all 1,489 of Meta's pages carry one stamp, 610 of Cisco's 1,228 fall in three seconds; Google's 2,563 are all different.
 */
export const REBUILD_MIN = 20;
export const REBUILD_SHARE = 0.2;
const stampKey = lastmod => {
  const s = String(lastmod ?? '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 16) : null;
};
export function rebuildStamps(entries = []) {
  const by = new Map();
  let dated = 0;
  for (const e of entries) {
    const k = stampKey(e.lastmod);
    if (!k) continue;
    dated++;
    by.set(k, (by.get(k) ?? 0) + 1);
  }
  return new Set([...by].filter(([, n]) => n > REBUILD_MIN && n > REBUILD_SHARE * dated).map(([k]) => k));
}

/**
 * How long a page that failed `n` times running waits before it is asked again: the next run after the first failure, then 1, 2, 4 and at
 * most 7 days. A page robots.txt declines is looked at again after a week. A failure is never read as closed, only as "not now".
 */
const MISS_WAIT = [0, 1, 2, 4, 7];
export const missWaitDays = m => (m?.why === 'robots' ? 7 : MISS_WAIT[Math.min(Math.max(m?.n ?? 1, 1), MISS_WAIT.length) - 1]);

/**
 * @param {{loc: string, lastmod?: string}} e one entry of the employer's published list
 * @param {object} ctx { known: Map|Set of page keys, misses: {pageKey: {n, at, why}}, since: ISO of the last run, today: ISO, rebuilt: Set }
 * @returns {'never_read'|'relisted'|'edited'|'waiting'|'known'}
 */
export function pageDecision(e, { known = new Map(), misses = {}, since = null, today = null, rebuilt = new Set() } = {}) {
  const k = pageKey(e.loc);
  const stamp = stampKey(e.lastmod);
  // This page has a date of its own. A date later than today is not one: it would make the page due on every run.
  const told = stamp !== null && !rebuilt.has(stamp) && !(day(today) && stamp.slice(0, 10) > day(today));
  const editedAt = told ? Date.parse(e.lastmod) : NaN;
  const editedDay = told ? stamp.slice(0, 10) : null;

  const miss = misses?.[k];
  if (miss?.at) {
    const waited = (Date.parse(day(today) ?? '') - Date.parse(miss.at)) / 864e5;
    if (Number.isFinite(waited) && waited < missWaitDays(miss) && !(editedDay && editedDay > miss.at)) return 'waiting';
  }
  // A plain set may hold the address as the employer writes it.
  if (!known.has(k) && !known.has(e.loc)) return 'never_read';
  const m = typeof known.get === 'function' ? known.get(k) ?? known.get(e.loc) : null;
  if (m?.closed && (!m.read || m.read <= m.closed)) return 'relisted';   // days, not hours: the same day may be before the closing
  if (told && ((m?.read && editedDay > m.read) || (since && editedAt >= Date.parse(since)))) return 'edited';
  return 'known';
}

/** An employer's own published list as a lookup, whatever spelling the stored address has. */
export function boardSet(urls) {
  const keys = pageKeys(urls);
  return { size: keys.size, has: url => keys.has(pageKey(url)) };
}

/**
 * The lists of this run that may retire a posting: company -> its complete published list. An incomplete list proves nothing, and a second
 * board's list is not the employer's board of record (scout.mjs isSecondBoardRead). One definition for the four readers that ask
 * "is this address still on the employer's list" (the census merge, the held rows, the ledger's expiry, the list against the page).
 */
export function boardsOfRecord(results, isSecondBoard = () => false) {
  const boards = new Map();
  for (const r of results ?? []) {
    if (r?.ok !== false && r?.board_complete && Array.isArray(r.board_urls) && !isSecondBoard(r)) boards.set(r.company, boardSet(r.board_urls));
  }
  return boards;
}

/**
 * A complete list that would retire MOST of an employer's open postings at once is not believed the first time.
 *
 * Absence from the employer's list closes a ledger entry, and that is silent. A list that answers short on one run would close live jobs
 * by the hundred: Meta's list answered with 170 general pages and no posting on 2 of 8 runs in November 2026. So when more than
 * BOARD_SHRINK_MIN of an employer's open entries, and more than half of them, are absent, the list is treated as incomplete for this run:
 * nothing is retired, the count and a short hash of every absent address are on the employer's health row (`board_withheld`), and the next
 * run believes its list only if it says the same again: at least BOARD_SHRINK_SAME of what it would retire was absent the time before.
 * A second short list that is short in another way is not the same answer. This holds for a read that fetched every page it selected too: a
 * list of 10 new postings read "in full" closed 100 of 100 (review 2026-12-25), so such a read is marked incremental while it is withheld.
 * Below that line the list is believed at once (Meta, 2026-12-25: 150 of 1,087 absent, every one of them opened and closed).
 * Marks the results in place, so every reader above sees one answer. Returns what was withheld.
 */
export const BOARD_SHRINK_MIN = 20;
export const BOARD_SHRINK_SHARE = 0.5;
export const BOARD_SHRINK_SAME = 0.9;
const addressHash = url => createHash('sha1').update(pageKey(url)).digest('hex').slice(0, 10);
export function withholdShrunkBoards(results, { seen = {}, previousHealth = null, isSecondBoard = () => false } = {}) {
  const saidBefore = new Map((previousHealth?.per_company ?? []).filter(r => r?.board_withheld)
    .map(r => [r.company, new Set(r.board_withheld.addresses ?? [])]));
  const boards = boardsOfRecord(results, isSecondBoard);
  const tally = new Map();
  for (const v of Object.values(seen ?? {})) {
    const board = v && !v.closed ? boards.get(v.company_id) : null;
    const url = v?.source_url ?? v?.apply_url;
    if (!board || !url) continue;
    const n = tally.get(v.company_id) ?? tally.set(v.company_id, { open: 0, gone: [] }).get(v.company_id);
    n.open++;
    if (!board.has(url)) n.gone.push(addressHash(url));
  }
  const withheld = [];
  for (const r of results ?? []) {
    const n = boards.has(r?.company) ? tally.get(r.company) : null;
    const absent = n?.gone.length ?? 0;
    if (absent <= BOARD_SHRINK_MIN || absent <= n.open * BOARD_SHRINK_SHARE) continue;
    const before = saidBefore.get(r.company);
    if (before && n.gone.filter(h => before.has(h)).length >= absent * BOARD_SHRINK_SAME) { r.board_shrink_confirmed = { open: n.open, absent }; continue; }
    const counts = { open: n.open, absent, listed: r.board_urls.length };
    r.board_complete = false;
    r.incremental = true;     // a read "in full" is judged by its jobs, not its list (scout.mjs readInFullResult): it must not close them either
    r.board_withheld = { ...counts, addresses: n.gone };
    r.board_incomplete_why = `the list has ${r.board_urls.length} address(es) and would retire ${absent} of ${n.open} open postings at once; believed only if the next run says the same`;
    withheld.push({ company: r.company, ...counts });
  }
  return withheld;
}

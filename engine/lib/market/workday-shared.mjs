/**
 * workday-shared.mjs: a whole Workday board in one request, from Workday's shared address (2026-12-27).
 *
 * WHY. 723,800 of the 733,860 jobs the lake was missing sat on 4,061 Workday boards, nearly all on wd1, wd3, wd5 and wd103, whose employers' own
 * addresses answer a runner with a bot check. The shared address answers (politeness.mjs workdaySharedApiUrl), at one request per 8 seconds per
 * server, and only when no other read uses it (owners, 2026-12-26 and 2026-12-27). Read 20 jobs at a time that is 47,598 requests, five days. The
 * same address also serves the site's own list file, `wdN.myworkdaysite.com/recruiting/<tenant>/<site>/siteMap.xml`, every job in ONE request
 * (measured on Tempur Sealy: the same addresses as the employer's own file), so the first fill is about 4,000 requests.
 *
 * ORDER OF A BOARD.
 *   1. The employer's word. robots.txt is per host and the shared host's names no employer, so the site's page there is read first: a site its
 *      employer closed to automatic readers carries `<meta name="robots" content="noindex">`. Checked 2026-12-27 on ten sites of three servers whose own
 *      robots.txt could be read: all five with `Disallow: /<site>/` carry it and none of the five with `Allow` does (robots.txt is matched by capitals
 *      and our tokens are not, so the page is also the safer question). A no, or a page that does not say, and the list is not asked for.
 *      The answer is kept on the board (`boards.robots`) for SITE_SAYS_DAYS; a no is asked again then, never overridden.
 *   2. The site list. Every entry is a posting (title and place from its address, census rows: they never overwrite a richer stored row and never
 *      close anything).
 *   3. When the list has fewer jobs than the count we hold, that count may be weeks old: the board's own total is asked for (one request). A list
 *      that reaches it is whole. One that does not is a window, and its board is read from the paged list on a later turn (`list: true`).
 */
import { workdayParts } from '../board-readers.mjs';
import { workdaySharedApiUrl, workdaySharedLaneKey } from '../politeness.mjs';
import { readWorkdaySitemapBoard } from './workday-sitemap.mjs';

/** A site list this close to the board's own total is the whole board: the two are asked seconds apart and boards move. */
export const SHARED_WHOLE_SHARE = 0.98;
/** Some employers publish exactly this many entries whatever they have open. */
const LIST_WINDOW = 100;
/** A board is paged only when at least this many jobs are missing: below it the next site list costs less than the pages. */
export const LIST_MIN_GAP = 20;
/** A list shows at most this many jobs, and most servers write exactly this number for a board that has more: such a count is a floor, never a total. */
export const LIST_CEILING = 2000;

export const sharedSitemapUrl = token => { const w = workdayParts(token); return `https://${w.shard}.myworkdaysite.com/recruiting/${w.tenant}/${w.site}/siteMap.xml`; };
export const sharedSiteUrl = token => sharedSitemapUrl(token).replace(/\/siteMap\.xml$/, '');
export const SITE_SAYS_DAYS = 45;

/** 'open', 'declined', or null when the answer is not the career site's own page (so it says nothing). */
export function siteSays(html) {
  const metas = String(html ?? '').match(/<meta\b[^>]*>/gi) ?? [];
  if (metas.some(m => /\bname\s*=\s*["']?(?:robots|youwork-jobscout)\b/i.test(m) && /\b(?:noindex|none)\b/i.test(m))) return 'declined';
  return metas.some(m => /og:url/i.test(m) && /myworkday(?:site|jobs)\.com\//i.test(m)) ? 'open' : null;
}
/** The kept answer ("open 2026-12-27") while it is young enough, else null. */
export function keptSays(robots, now = Date.now()) {
  const m = /^(open|declined) (\d{4}-\d{2}-\d{2})$/.exec(String(robots ?? ''));
  return m && now - Date.parse(m[2]) < SITE_SAYS_DAYS * 864e5 ? m[1] : null;
}

const tenantUrl = token => `https://${workdayParts(token).host}/`;
/** The politeness key of any shared request of this board: the shared server's lane, the employer's own record. */
export const sharedLane = token => workdaySharedLaneKey(sharedSitemapUrl(token), tenantUrl(token));

/** A run lasts at most 320 minutes, and a board's read time is the start of its run: an attempt this close to it belongs to the read that was stored. */
const SAME_RUN_MS = 6 * 36e5;
/** A first read costs about three requests and a page of a list returns 20 jobs in one: a board never read goes before the pages only from this size. */
export const FIRST_READ_MIN = 50;
/**
 * The order of a run, most jobs per request first: large boards never read, then boards whose site list is known to be cut short (most missing first, paged),
 * then small boards never read, then the oldest. A board asked in the last `restDays` goes last, EXCEPT one whose stored read is that same site list, cut
 * short: its pages are the second half of one read (found 2026-12-27: 1,240 boards with 331,872 missing jobs would have waited two days, then been paged late).
 */
export function orderSharedBoards(boards, { sizeOf = () => 0, openOf = () => 0, triedAt = () => '', now = Date.now(), restDays = 2, maxPages = LIST_CEILING / 20 } = {}) {
  const halfRead = b => b.last_read_state === 'window' && b.window_reason === 'sitemap_window' && Date.parse(triedAt(b.token)) - Date.parse(b.last_read_at) < SAME_RUN_MS;
  const rested = b => { const t = Date.parse(triedAt(b.token)); return !(now - t < restDays * 864e5); };
  const atCeiling = b => Number(b.declared) === LIST_CEILING;   // how many it really has is not known until it is read by category (readWorkdayBoard)
  // Already read by category: its site list says nothing new (100 entries and "2000"), and reading it first would only forget the size and cost a turn.
  const overCeiling = b => b.last_read_state === 'window' && b.window_reason === 'list_ceiling' && Number(b.declared) > LIST_CEILING;
  const group = b => {
    const waits = !rested(b);   // asked in the last two days: whatever came back, others go first
    if (waits && !halfRead(b)) return 4;
    if (b.last_read_state == null) return sizeOf(b.token) >= FIRST_READ_MIN ? 0 : 2;
    if (atCeiling(b) && !waits) return 1;
    if (b.last_read_state === 'window' && Number(b.declared) - openOf(b.token) >= Math.max(LIST_MIN_GAP, (1 - SHARED_WHOLE_SHARE) * Number(b.declared)) && (!waits || paged(b))) return 1;
    return waits ? 4 : 3;
  };
  // Paged only when the last read was a site list cut short and the pages can reach the end within this run (`maxPages` requests); otherwise the one-request
  // list is read again. A board the pages cannot finish would else cost the same requests on every run and keep the others waiting (review 2026-12-27).
  const paged = b => (b.window_reason === 'sitemap_window' || overCeiling(b) || (atCeiling(b) && b.last_read_state === 'complete')) && Number(b.declared) / 20 <= maxPages;
  return boards.map(b => { const g = group(b); return { ...b, list: (g === 1 || (g === 3 && overCeiling(b))) && paged(b), g, size: g === 1 ? (atCeiling(b) ? LIST_CEILING : Number(b.declared) - openOf(b.token)) : sizeOf(b.token) }; })
    .sort((a, b) => a.g - b.g || (a.g >= 3 ? triedAt(a.token).localeCompare(triedAt(b.token)) : 0) || b.size - a.size || (a.token < b.token ? -1 : 1));
}

/** What a site list left out, for its pages to be read in the same run: jobs missing (0 = it only confirms what is held), or null when the list was whole or the board says no size. */
export function secondHalfGap(board, data) {
  if (board.list || !data?.census || data.sitemap_complete !== false || data.deferred_cxs) return null;
  const declared = Number(data.declared_total); const listed = (data.jobPostings ?? []).length; if (!(declared - listed >= LIST_MIN_GAP)) return null;
  const gap = declared - Math.max(listed, Number(board.held_open) || 0); return gap >= Math.max(LIST_MIN_GAP, (1 - SHARED_WHOLE_SHARE) * declared) || declared === LIST_CEILING ? Math.max(gap, 1) : 0;
}

/** Read one board. `fetchText(url, opts)` and `fetchJson(url, opts)` are the caller's paced fetchers; `readList` is market-harvest's paged reader. */
export async function readWorkdaySharedBoard(token, c, { fetchText, fetchJson, known = null, expected = {}, list = false, readList, says = null, onSays = () => {} } = {}) {
  const inc = (k, n = 1) => { c[k] = (c[k] || 0) + n; };
  const viaShared = (url, o) => fetchJson(workdaySharedApiUrl(url), o);
  if (!says) {
    const page = await fetchText(sharedSiteUrl(token), { accept: 'text/html' });
    if (page.status !== 200 || page.robots === 'disallowed') return { ...page, data: null };
    says = siteSays(page.text); inc('shared_site_pages');
    if (says) onSays(says); else { inc('shared_site_page_unclear'); return { status: 0, data: null, error: 'the site page does not say whether it may be read' }; }
  }
  if (says === 'declined') return { status: 0, robots: 'disallowed', data: null, error: 'the employer closed this career site to automatic readers' };
  if (list) { inc('shared_paged_boards'); return readList(viaShared); }
  const sm = await readWorkdaySitemapBoard(token, c, { fetchText, census: true, known, expected, maxPages: 0, listUrl: sharedSitemapUrl(token) });
  if (sm.status !== 200 || !sm.data) return sm;
  inc('shared_site_lists');
  const entries = sm.data.total;
  if (sm.data.sitemap_complete && entries !== LIST_WINDOW) return sm;   // exactly 100 may be the cut, whatever small count an old sweep left
  const w = workdayParts(token);
  const first = await viaShared(`https://${w.host}/wday/cxs/${w.tenant}/${w.site}/jobs`, { method: 'POST', body: { appliedFacets: {}, limit: 20, offset: 0, searchText: '' } });
  // a refusal is the board's own answer: the shard stores the server's wait, and the site list already read is kept
  if (first.status === 429) return { ...sm, data: { ...sm.data, deferred_cxs: { retryAfter: first.retryAfter ?? null, retryAfterSec: first.retryAfterSec ?? null } } };
  const total = first.status === 200 && Number.isFinite(Number(first.data?.total)) ? Number(first.data.total) : null;
  // An unanswered count, or a total of nothing beside a list of jobs, says nothing: the board keeps the count it had.
  if (total == null || (total === 0 && entries > 0)) { inc('shared_total_unknown'); return sm; }
  inc('shared_totals_asked');
  const whole = total !== LIST_CEILING && entries >= SHARED_WHOLE_SHARE * total && !(entries === LIST_WINDOW && total > LIST_WINDOW);
  inc(whole ? 'shared_whole_by_total' : 'shared_window_by_total');
  if (!whole) inc('shared_missing_by_total', total - entries);
  return { ...sm, data: { ...sm.data, sitemap_complete: whole, window_why: whole ? null : 'short_vs_total', declared_total: total } };
}

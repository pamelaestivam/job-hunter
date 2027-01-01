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
 *
 * THE QUICK LOOK (2026-12-30). One whole pass of the server wd1 is about 17,000 requests, 39 hours, and a run gives it four, so its large boards were read every four days and
 * nothing said which of them had changed. The paged list is newest first (306 of 308 boards tested) and names its total on every page:
 *   - a board of SMALL_BOARD jobs or fewer is read from the list, whole, for the one or two requests its site list costs, and such a read also closes what is gone;
 *   - a board whose site list is known to be cut short is not asked for that list again for SHORT_LIST_DAYS: its newest page is read, and the next ones until a page brings nothing
 *     new. Every new job for one or two requests, and the total says whether anything closed (harvest.mjs confirmByCount);
 *   - the whole read is for the boards whose count disagrees, and for each one every WHOLE_DAYS.
 * FAIR TURNS (2026-12-31). Boards with missing jobs went first, all of them, and on wd1 (2,911 boards, 1,800 requests a run) nobody else ever had a turn: 2,718 were not asked, 1,246 of them
 * with 99,152 jobs not confirmed for two days. Now each server spends its requests evenly on the two lists (fairTurns).
 * WHOLE READS FALL DUE (2027-01-01). A board whose count differs from ours by a few jobs was never read whole: its looks confirm the newest 20 to 100 jobs, and no number of visits
 * confirms, or closes, the rest. On wd1, wd3 and wd5 that was 2,184 boards with 221,000 jobs nobody had confirmed for two days. Now the boards whose pages were read longest ago, never
 * first, have a third list of their own in the same turns (dueWhole); one that does not fit in this run keeps its look.
 * PLACES THAT MOVED (2027-01-01). Every first answer says how many jobs each place has. After a look, and before a board is read by its pages, only the places whose count differs from ours
 * are read (workday-places.mjs): a board of 1,900 with three changes costs about five requests and not 95.
 */
import { workdayParts } from '../board-readers.mjs';
import { workdaySharedApiUrl, workdaySharedLaneKey } from '../politeness.mjs';
import { readWorkdaySitemapBoard } from './workday-sitemap.mjs';
import { lakeIdOf } from './harvest.mjs';
import { readByPlaces } from './workday-places.mjs';

/** A site list this close to the board's own total is the whole board: the two are asked seconds apart and boards move. */
export const SHARED_WHOLE_SHARE = 0.98;
/** Some employers publish exactly this many entries whatever they have open. */
const LIST_WINDOW = 100;
/** A board is paged only when at least this many jobs are missing: below it the next site list costs less than the pages. */
export const LIST_MIN_GAP = 20;
/** A list shows at most this many jobs, and most servers write exactly this number for a board that has more: such a count is a floor, never a total. */
export const LIST_CEILING = 2000;

/** Read from the paged list, whole: at 20 jobs a page this is what the site list and the total cost. */
export const SMALL_BOARD = 40;
export const SHORT_LIST_DAYS = 30;
/** The places of a board are asked from this size, and a quick look may spend this many requests on them. */
export const PLACES_MIN = SMALL_BOARD; export const PLACES_PAGES = 12;
export const WHOLE_DAYS = 7;
/** Pages of one quick look: a board with more new jobs than this is read whole in the second half. */
export const LOOK_PAGES = 5;
/** 'Posted Today' 0, 'Posted 3 Days Ago' 3, 'Posted 30+ Days Ago' 30; null when the employer shows no date (or another language), so the order is not known. */
export function postedAge(text) {
  const t = String(text ?? '').toLowerCase(); if (/\btoday\b/.test(t)) return 0; if (/\byesterday\b/.test(t)) return 1;
  const m = /\b(\d+)\+?\s+days?\b/.exec(t); return m ? Number(m[1]) : null;
}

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
 * The order of a run, most jobs per request first: large boards never read, then boards whose site list is known to be cut short (most jobs per request first, paged),
 * then one line of small boards never read and boards read before, the longest waiting first. A board asked in the last `restDays` goes last, EXCEPT one whose stored read is that same site list, cut
 * short: its pages are the second half of one read (found 2026-12-27: 1,240 boards with 331,872 missing jobs would have waited two days, then been paged late).
 */
export function orderSharedBoards(boards, { sizeOf = () => 0, openOf = () => 0, triedAt = () => '', now = Date.now(), restDays = 1.5, maxPages = LIST_CEILING / 20, pagesAt = null } = {}) {
  const halfRead = b => b.last_read_state === 'window' && b.window_reason === 'sitemap_window' && Date.parse(triedAt(b.token)) - Date.parse(b.last_read_at) < SAME_RUN_MS;
  const rested = b => { const t = Date.parse(triedAt(b.token)); return !(now - t < restDays * 864e5); };
  const atCeiling = b => Number(b.declared) === LIST_CEILING;   // how many it really has is not known until it is read by category (readWorkdayBoard)
  // Already read by category: its site list says nothing new (100 entries and "2000"), and reading it first would only forget the size and cost a turn.
  const overCeiling = b => b.last_read_state === 'window' && b.window_reason === 'list_ceiling' && Number(b.declared) > LIST_CEILING;
  const group = b => {
    const waits = !rested(b);   // asked in the last day and a half (a read is good for two days): whatever came back, others go first
    if (waits && !halfRead(b)) return 4;
    if (b.last_read_state == null) return sizeOf(b.token) >= FIRST_READ_MIN ? 0 : 2;
    if (atCeiling(b) && !waits) return 1;
    if (b.last_read_state === 'window' && Number(b.declared) - openOf(b.token) >= Math.max(LIST_MIN_GAP, (1 - SHARED_WHOLE_SHARE) * Number(b.declared)) && (!waits || paged(b))) return 1;
    if (surplus(b) >= Math.max(LIST_MIN_GAP, (1 - SHARED_WHOLE_SHARE) * Number(b.declared)) && paged(b)) return 1;   // more open here than the employer counts: closed jobs still shown, and only a whole read closes them
    return waits ? 4 : 3;
  };
  const surplus = b => (b.last_read_state === 'window' && b.window_reason === 'sitemap_window' && Number(b.declared) > 0 && !atCeiling(b) ? openOf(b.token) - Number(b.declared) : 0);
  // Paged only when the last read was a site list cut short and the pages can reach the end within this run (`maxPages` requests); otherwise the one-request
  // list is read again. A board the pages cannot finish would else cost the same requests on every run and keep the others waiting (review 2026-12-27).
  const paged = b => (b.window_reason === 'sitemap_window' || overCeiling(b) || (atCeiling(b) && b.last_read_state === 'complete')) && Number(b.declared) / 20 <= maxPages;
  const small = b => { const n = Number(b.declared) || Number(sizeOf(b.token)) || 0; return n > 0 && n <= SMALL_BOARD; };
  // Small boards never read and boards to be read again stand in ONE line, by the day they were last asked and then the larger first (2027-01-01): in front of it, 332 small boards
  // that mostly hold nothing took every turn of the line on wd1, and 115 boards with jobs (Ameren, Elevance, Altasciences) had never been asked on this address.
  const place = b => (b.g === 2 ? 3 : b.g);
  const perRequest = b => b.size / turnCost(b, Infinity, now);   // 900 requests bring 14,929 missing jobs in this order, 1,434 brought 11,569 with the largest gap first (wd1, 2026-12-31)
  return fairTurns(boards.map(b => { const g = group(b); return { ...b, list: small(b) || ((g === 1 || (g === 3 && overCeiling(b))) && paged(b)), g, size: g === 1 ? (atCeiling(b) ? LIST_CEILING : Math.abs(Number(b.declared) - openOf(b.token))) : sizeOf(b.token) }; })
    .sort((a, b) => place(a) - place(b) || (a.g >= 2 ? triedAt(a.token).localeCompare(triedAt(b.token)) : 0) || (a.g === 1 ? perRequest(b) - perRequest(a) : 0) || b.size - a.size || (a.token < b.token ? -1 : 1)), { most: maxPages / 2, now, due: pagesAt ? list => dueWhole(list, { pagesAt, triedAt, openOf, now, requests: maxPages / 0.8 }) : null });
}

/**
 * Of one server's boards, the ones to read whole in this run because their pages were not read for WHOLE_DAYS: first those holding jobs their last read did not list, never read whole
 * before longest ago, the most jobs first; then the boards a site list shows entirely (only a whole read closes what is gone). Only boards asked on this address before (their site list
 * is asked first: it may be the whole board), not closed by their employer, with a count and under the list's ceiling. They get a third of the run, or what the other two lists leave.
 */
export function dueWhole(list, { pagesAt, triedAt = () => '', openOf = () => 0, now = Date.now(), requests }) {
  const others = list.filter(b => b.g < 4).reduce((s, b) => s + turnCost(b, requests / 2, now), 0); let room = Math.max(requests / 3, requests - others);
  const at = b => String(pagesAt(b.token) ?? ''); const shown = b => b.last_read_state !== 'complete' && openOf(b.token) - (Number(b.listed) || 0) < LIST_MIN_GAP; const chosen = new Set();
  for (const b of list.filter(b => (b.g === 3 || b.g === 4) && !b.list && !b.recheck && triedAt(b.token) && keptSays(b.robots, now) !== 'declined' && Number(b.declared) > SMALL_BOARD && Number(b.declared) < LIST_CEILING
    && !(now - Date.parse(at(b)) < WHOLE_DAYS * 864e5)).sort((a, b) => shown(a) - shown(b) || at(a).localeCompare(at(b)) || openOf(b.token) - openOf(a.token) || (a.token < b.token ? -1 : 1))) {
    const cost = Math.ceil(Number(b.declared) / 20); if (cost <= room) { room -= cost; chosen.add(b.token); }
  }
  return chosen;
}

/** What a turn costs in requests: a board read by its pages, a quick look (two), or a site list with its total and a first look (three). */
const turnCost = (b, most, now) => (b.list ? Math.min(most, Math.max(1, Math.ceil((Number(b.declared) || 0) / 20))) : isCut(b, now) ? 2 : 3);
/** Its site list is known to be cut short: the newest page and the total say more than asking for that list again. */
export const isCut = (b, now = Date.now()) => b.short === true || (b.last_read_state === 'window' && b.window_reason === 'sitemap_window' && now - Date.parse(b.last_read_at) < SHORT_LIST_DAYS * 864e5);
/** One order for each server: its boards with much to gain, its whole reads that are due and its boards in line take turns, whichever has used fewest requests so far; boards asked lately stay last. */
export function fairTurns(boards, { most = LIST_CEILING / 20, now = Date.now(), due = null } = {}) {
  const servers = new Map(); for (const b of boards) { const k = String(b.token).split('|')[1] ?? ''; if (!servers.has(k)) servers.set(k, []); servers.get(k).push(b); }
  return [...servers.values()].flatMap(all => {
    const whole = due?.(all) ?? new Set(); const byToken = new Map(all.map(b => [b.token, b]));
    const lists = [all.filter(b => b.g < 2), [...whole].map(t => ({ ...byToken.get(t), list: true, due: true, g: 1 })), all.filter(b => b.g >= 2 && b.g < 4 && !whole.has(b.token))];
    const out = []; const spent = [0, 0, 0]; const next = [0, 0, 0];
    for (;;) {
      let k = -1; for (let i = 0; i < 3; i++) if (next[i] < lists[i].length && (k < 0 || spent[i] < spent[k])) k = i;
      if (k < 0) break; const b = lists[k][next[k]++]; spent[k] += turnCost(b, most, now); out.push(b);
    }
    return [...out, ...all.filter(b => b.g >= 4 && !whole.has(b.token))];
  });
}

/** What a site list left out, for its pages to be read in the same run: jobs missing (0 = it only confirms what is held), or null when the list was whole or the board says no size. */
export function secondHalfGap(board, data) {
  if (board.list || !data?.census || data.sitemap_complete !== false || data.deferred_cxs) return null;
  const declared = Number(data.declared_total); const listed = (data.jobPostings ?? []).length; if (!(declared - listed >= LIST_MIN_GAP)) return null;
  const gap = declared - Math.max(listed, (Number(board.held_open) || 0) + (Number(data.look_new) || 0)); return gap >= Math.max(LIST_MIN_GAP, (1 - SHARED_WHOLE_SHARE) * declared) || declared === LIST_CEILING ? Math.max(gap, 1) : 0;
}

/** Read one board. `fetchText(url, opts)` and `fetchJson(url, opts)` are the caller's paced fetchers; `readList` is market-harvest's paged reader. */
export async function readWorkdaySharedBoard(token, c, { fetchText, fetchJson, known = null, expected = {}, list = false, short = false, onShort = () => {}, readList, says = null, onSays = () => {}, places = true, sizeOf = () => null } = {}) {
  const inc = (k, n = 1) => { c[k] = (c[k] || 0) + n; };
  const viaShared = (url, o) => fetchJson(workdaySharedApiUrl(url), o);
  if (!says) {
    const page = await fetchText(sharedSiteUrl(token), { accept: 'text/html' });
    if (page.status !== 200 || page.robots === 'disallowed') return { ...page, data: null };
    says = siteSays(page.text); inc('shared_site_pages');
    if (says) onSays(says); else { inc('shared_site_page_unclear'); return { status: 0, data: null, error: 'the site page does not say whether it may be read' }; }
  }
  if (says === 'declined') return { status: 0, robots: 'disallowed', data: null, error: 'the employer closed this career site to automatic readers' };
  const w = workdayParts(token); const page = (offset, appliedFacets = {}) => viaShared(`https://${w.host}/wday/cxs/${w.tenant}/${w.site}/jobs`, { method: 'POST', body: { appliedFacets, limit: 20, offset, searchText: '' } });
  const held = Number(expected.lake) || 0; const look = async (first, siteList, o = {}) => quickLook(first, { page, known, inc, siteList, held, places: places && known?.size ? { sizeOf, ...o } : null });
  if (list) {
    // A board we hold most of: its places first, when they add up exactly and cost less than half of its pages. Everything else is read by its pages.
    const said = Number(expected.declared) || 0;
    if (places && known?.size && said > PLACES_MIN && held >= 0.7 * said) {
      const first = await page(0); if (first.status !== 200 || !Array.isArray(first.data?.jobPostings) || !Number.isFinite(Number(first.data.total))) return { ...first, data: null, error: first.error ?? 'no list' };
      const r = await look(first, [], { most: Math.floor(Math.max(Number(first.data.total), said) / 40), excess: 0, only: true }); if (r) return r;
    }
    inc('shared_paged_boards'); return readList(viaShared);
  }
  if (short) {   // its site list was cut short last time: the newest jobs and the total are asked for instead
    const first = await page(0); if (first.status !== 200 || !Array.isArray(first.data?.jobPostings) || !Number.isFinite(Number(first.data.total))) return { ...first, data: null, error: first.error ?? 'no list' };
    inc('shared_quick_looks'); return look(first, []);
  }
  const sm = await readWorkdaySitemapBoard(token, c, { fetchText, census: true, known, expected, maxPages: 0, listUrl: sharedSitemapUrl(token) });
  if (sm.status !== 200 || !sm.data) return sm;
  inc('shared_site_lists');
  const entries = sm.data.total;
  if (sm.data.sitemap_complete && entries !== LIST_WINDOW) return sm;   // exactly 100 may be the cut, whatever small count an old sweep left
  const first = await page(0);
  // a refusal is the board's own answer: the shard stores the server's wait, and the site list already read is kept
  if (first.status === 429) return { ...sm, data: { ...sm.data, deferred_cxs: { retryAfter: first.retryAfter ?? null, retryAfterSec: first.retryAfterSec ?? null } } };
  const total = first.status === 200 && Number.isFinite(Number(first.data?.total)) ? Number(first.data.total) : null;
  // An unanswered count, or a total of nothing beside a list of jobs, says nothing: the board keeps the count it had.
  if (total == null || (total === 0 && entries > 0)) { inc('shared_total_unknown'); return sm; }
  inc('shared_totals_asked');
  const whole = total !== LIST_CEILING && entries >= SHARED_WHOLE_SHARE * total && !(entries === LIST_WINDOW && total > LIST_WINDOW);
  inc(whole ? 'shared_whole_by_total' : 'shared_window_by_total');
  if (!whole) { inc('shared_missing_by_total', total - entries); onShort(); return look(first, sm.data.jobPostings); }
  return { ...sm, data: { ...sm.data, sitemap_complete: whole, window_why: whole ? null : 'short_vs_total', declared_total: total } };
}

/**
 * The top of a newest-first list, down to the first page that brings nothing new. `count_total` is given only when the read can carry the claim: it reached jobs already held (or the
 * end), the pages were in order by their own dates, and the total is a count and not the list's ceiling. A refusal keeps what was read and is the board's own answer.
 */
async function quickLook(first, { page, known, inc, siteList, held, places = null }) {
  const total = Number(first.data.total); const listed = new Map(); let fresh = 0; let reached = false; let sorted = true; let age = -1; let refused = null; let r = first; let n = 0;
  const isNew = j => !lakeIdOf(known, j.externalPath);
  for (;;) {
    const rows = (r.data.jobPostings ?? []).filter(j => j?.externalPath); let here = 0; n++;
    for (const j of rows) { const a = postedAge(j.postedOn); if (a == null || a < age) sorted = false; else age = a; if (listed.has(j.externalPath)) { sorted = false; continue; } listed.set(j.externalPath, j); if (isNew(j)) { fresh++; here++; } }
    if (rows.length === 0 && n * 20 < total) { sorted = false; break; }
    if (!here || n * 20 >= total) { reached = true; break; }
    if (n >= LOOK_PAGES || total - held > LOOK_PAGES * 20) break;   // more is missing than a look can bring: its pages are read whole in the second half
    r = await page(n * 20); inc('shared_look_pages');
    if (r.status !== 200 || !r.data) { refused = r; break; }
  }
  const only = places?.only === true;   // asked for the places alone: when they say nothing the caller reads the pages
  if (only && (!reached || !sorted || refused)) return refused?.status === 429 ? refused : null;
  inc('shared_look_new', fresh); if (!reached) inc('shared_look_not_reached'); if (!sorted) inc('shared_look_unordered');
  const has = new Set([...listed.keys()].map(p => String(p).toLowerCase()));   // the list's own title and place, never the address's, when both name a job
  const rest = siteList.filter(j => !has.has(String(j.externalPath).toLowerCase()));
  const counted = reached && sorted && total > 0 && total < LIST_CEILING;
  if (places && reached && sorted && !refused && total > PLACES_MIN) {
    const by = await readByPlaces(first, [...listed.values(), ...rest], { known, page, inc, most: places.most ?? PLACES_PAGES, ...(places.excess != null ? { excess: places.excess } : {}), size: total >= LIST_CEILING ? places.sizeOf(first.data.facets) : null });
    if (by) { if (counted) by.data.count_total = total; by.data.look_new = fresh + rest.filter(isNew).length; return by; }
  }
  if (only) return null;
  return { status: 200, data: { jobPostings: [...listed.values(), ...rest], total: listed.size + rest.length, partial: true, census: true, sitemap_complete: false, window_why: 'short_vs_total', declared_total: total, look_new: fresh + rest.filter(isNew).length,
    ...(counted ? { count_total: total } : {}), ...(refused?.status === 429 ? { deferred_cxs: { retryAfter: refused.retryAfter ?? null, retryAfterSec: refused.retryAfterSec ?? null } } : {}) } };
}

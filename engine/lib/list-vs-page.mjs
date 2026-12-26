/**
 * list-vs-page.mjs: an employer's list, read whole, no longer carries a job whose own page was open a few days ago. Which one is right?
 *
 * Neither can be trusted alone. A list goes wrong in ways a page does not (a renamed location filter, a second careers site, a capped
 * search): on 2026-12-25 the shared list dropped five jobs that were open, and a job no list carries is closed in every client's ledger.
 * But an old page check is older than the list: kept on its word, two jobs that had really closed stayed on show (review 2026-12-25).
 * So the old check only NOMINATES the job, and its page is opened again in this same run. That answer decides.
 *
 * TWO CALLERS, ONE RULE. The sweep that reads employers nominates only jobs with a recent proof. A client's own search over the shared feed
 * (`everyDropped`, lib/feed.mjs) nominates EVERY job leaving that client's list: it is a short list a person reads, and `closed` in the ledger
 * is never taken back, so no job is closed there on the list's word alone (measured 2026-12-25: 8 of 59 closed that way were open). The
 * difference is what "no answer" means: with a recent proof the job stays, without one the list stands, or a dead job would never leave.
 * TOO MANY REQUESTS (HTTP 429) is not an answer in either case: we were not let in, so the job counts as not asked and stays for the next run
 * (2026-12-25: one refresh closed 47 jobs on it, while 8 of the 12 pages that did answer were open). After three in a row the site is left alone.
 *
 * AN OPEN PAGE ALSO SAYS WHERE THE JOB IS. A row held with no place ("2 Locations", or nothing) takes the places its page names, and when they
 * are all outside the area the row is not kept: the list left it out for that reason. Measured 2026-12-25: an eBay job in Bengaluru and one in
 * Austin had stayed on a Bay Area list for eight days as "location unclear", re-opened and kept every run, and the page said the place each time.
 * A list that counts more offices than the page names ("3 Locations", New York) has not been answered: the job stays, unclear (lib/geo.mjs).
 */
import { isFresh, LIVE, UNKNOWN } from './liveness.mjs';
import { boardsOfRecord } from './page-memory.mjs';
import { classifyLocation, joinPlaces, namesNoPlace, officesUnnamed, VERDICT } from './geo.mjs';

/** How old a check may be and still nominate. Longer than any gap between two page checks, so a job kept today is asked about again. */
export const NOMINATE_HOURS = 7 * 24;
export const MAX_PAGES = 300;
/** Pause between two pages of one hiring system or site; different sites are read side by side. */
export const LANE_PAUSE_MS = 1500;

/** "Live" answers that prove nothing here: a page judged by its length alone, and a list verdict, which is the same list only older. */
const NOT_PROOF = /^HTTP \d+, \d+ characters of posting text|is still listed on the employer's own/;
export const provesOpen = v => v?.state === LIVE && !NOT_PROOF.test(String(v.reason ?? ''));

export const recentProof = (check, nowISO) => Boolean(provesOpen(check) && isFresh(check, { nowISO, hours: NOMINATE_HOURS }));

/** The rows the lists dropped that deserve a second look, newest check first. `droppedByList(row)` is the held step's own rule. */
export function nominate({ previousJobs = [], droppedByList, skipKeys = new Set(), freshJobs = [], seen = {}, checks = {}, nowISO, everyDropped = false }) {
  const freshUrls = new Set(freshJobs.map(j => j.apply_url).filter(Boolean));   // the same posting under a new number is not a lost job
  return previousJobs
    .filter(r => r?.key && r.apply_url && !skipKeys.has(r.key) && !seen[r.key]?.closed && !freshUrls.has(r.apply_url)
      && (everyDropped || recentProof(checks[r.key], nowISO)) && droppedByList(r))
    .sort((a, b) => (a.held_reason === 'page_open') - (b.held_reason === 'page_open')   // a page that answered last time waits behind the ones nobody got to ask
      || recentProof(checks[b.key], nowISO) - recentProof(checks[a.key], nowISO)
      || String(checks[b.key]?.checked_at ?? '').localeCompare(String(checks[a.key]?.checked_at ?? '')));
}

const throttled = v => v?.state === UNKNOWN && /\bHTTP 429\b/.test(String(v.reason ?? ''));
export const THROTTLE_STOP = 3;

const laneOf = url => { try { return new URL(url).hostname.split('.').slice(-2).join('.'); } catch { return 'none'; } };

/** A server that stalls in the middle of a page must not hold the sweep: past this, the page gave no answer. */
export const PAGE_TIMEOUT_MS = 45000;

/**
 * Open each nominated page once. `verify(row)` returns a liveness verdict. Kept: proved open now, or no answer at all (a refusal says
 * nothing about the job, and the next run asks again). A check that CRASHED is our own bug, never an answer: the list decides and it is
 * counted apart (the first wiring crashed on every row and read as "no answer", so it kept them all; second review 2026-12-25). Not
 * reached inside the budget: nobody asked, so nothing is closed; the row stays for the next run, which starts with fewer, and the 45 day limit
 * of the held step still ends it.
 */
export async function recheck(rows, { verify, silenceKeeps = () => true, budgetMs = 240000, max = MAX_PAGES, pauseMs = LANE_PAUSE_MS, pageTimeoutMs = PAGE_TIMEOUT_MS, now = () => Date.now() }) {
  const until = now() + budgetMs;
  const verdicts = {};
  const crashed = new Set();
  let first_error = null;
  const lanes = new Map();
  for (const r of rows.slice(0, max)) { const l = laneOf(r.apply_url); (lanes.get(l) ?? lanes.set(l, []).get(l)).push(r); }
  await Promise.all([...lanes.values()].map(async lane => {
    let refused = 0;
    for (const [i, r] of lane.entries()) {
      if (now() >= until || refused >= THROTTLE_STOP) return;
      if (i && pauseMs) await new Promise(res => setTimeout(res, pauseMs));
      let timer;
      const stalled = new Promise(res => { timer = setTimeout(() => res({ state: UNKNOWN, reason: `no page within ${pageTimeoutMs} ms` }), pageTimeoutMs); });
      try { verdicts[r.key] = await Promise.race([verify(r), stalled]); } catch (e) { crashed.add(r.key); first_error ??= e.message; } finally { clearTimeout(timer); }
      refused = throttled(verdicts[r.key]) ? refused + 1 : 0;
    }
  }));
  const unasked = r => !verdicts[r.key] && !crashed.has(r.key);
  // Why each job stays, which is also what the list says beside it: its page is open, it gave no answer after a recent proof, or nobody got to ask.
  const placed = r => provesOpen(verdicts[r.key]) && officesUnnamed(r.location) && !namesNoPlace(verdicts[r.key].places);
  const places = new Map(rows.filter(placed).map(r => { const v = verdicts[r.key]; return [r.key, joinPlaces(r.location, v.places, { complete: v.places_complete === true })]; }));
  const elsewhere = new Set([...places].filter(([, p]) => classifyLocation(p).verdict === VERDICT.OUT_OF_BOX).map(([k]) => k));
  const reason = r => { const v = verdicts[r.key]; return unasked(r) || throttled(v) ? 'page_not_asked' : elsewhere.has(r.key) ? null : provesOpen(v) ? 'page_open' : v?.state === UNKNOWN && silenceKeeps(r) ? 'page_silent' : null; };
  const keep = new Map(rows.map(r => [r.key, reason(r)]).filter(([, why]) => why));
  const n = f => Object.values(verdicts).filter(f).length;
  return { keep, places, elsewhere, verdicts, first_error, stats: { nominated: rows.length, asked: n(() => true), open: n(provesOpen), outside_area: elsewhere.size, no_answer: n(v => v.state === UNKNOWN && !throttled(v)), throttled: n(throttled),
    list_was_right: n(v => v.state !== UNKNOWN && !provesOpen(v)), check_failed: crashed.size, not_reached: rows.filter(unasked).length } };
}

/**
 * The whole step, as the sweep runs it. `byId` is the sweep's plain object of employers by id. A row counts as dropped by its list on exactly
 * the two grounds heldCorpus uses: the employer was read in full, or its whole address list is known and does not carry the row.
 */
export async function listVsPage({ previousJobs, results = [], freshJobs = [], seen, checks, nowISO, byId = {}, jobKey, readInFull, isSecondBoard, verifyOne, board = null, everyDropped = false, ...limits }) {
  const byResult = new Map(results.filter(r => r?.company).map(r => [r.company, r]));
  const boards = boardsOfRecord(results, isSecondBoard);
  const readNow = results.flatMap(r => (Array.isArray(r?.jobs) ? r.jobs : []).filter(j => String(j?.title ?? '').trim()));
  const rows = nominate({
    previousJobs, freshJobs, seen, checks, nowISO, everyDropped, skipKeys: new Set([...freshJobs, ...readNow].map(j => jobKey(j))),
    droppedByList: row => {
      const r = byResult.get(row.company_id), urls = boards.get(row.company_id);
      return Boolean(r) && (readInFull(r) || Boolean(urls && !urls.has(row.source_url ?? row.apply_url)));
    },
  });
  return recheck(rows, { ...limits, silenceKeeps: row => !everyDropped || recentProof(checks[row.key], nowISO), verify: row => verifyOne(row, { nowISO, company: byId[row.company_id] ?? null, board, wantPlaces: officesUnnamed(row.location) }) });
}

#!/usr/bin/env node
/**
 * verify-live.mjs: fetch requisitions and record whether they are still open.
 *
 *   node engine/verify-live.mjs --picks picks.json     the rows about to be shown to her
 *   node engine/verify-live.mjs --keys a,b,c           specific corpus keys
 *   node engine/verify-live.mjs --company rivian       one employer's published rows
 *   node engine/verify-live.mjs --band                 everything at or above the review bar
 *   node engine/verify-live.mjs --stale                every published row with no fresh verdict
 *   node engine/verify-live.mjs --kits                 every finished-but-unsent kit in data/pipeline.json
 *   node engine/verify-live.mjs --feed <file> --stale  the SHARED half: every posting of a shared feed file (no person's rows), written to liveness.json in the data directory
 *   node engine/verify-live.mjs --limit 200            cap the work (default 400)
 *   node engine/verify-live.mjs --keys a,b --workday-shared-route   ask a refused Workday tenant on its shared domain, only while no feed run reads
 *
 * ## Why
 *
 * The coach clicked a Rivian link off her list on 2026-08-27 and got a 404. Nothing in this system
 * had ever fetched that requisition's own page after first reading it: the employer's sitemap
 * still listed the URL, so `skipped_known` excluded it from every subsequent run, and the corpus
 * held it as live for 26 days. See lib/liveness.mjs for the full diagnosis.
 *
 * It runs in two places: the public repository's scheduled check opens the pages of the shared feed, and a session opens the few it is about
 * to show (`--keys=`). It writes `data/liveness.json`, which the emit gate reads.
 *
 * ## What it will not do
 *
 * It checks robots.txt before every request and a Disallow ends it for that URL, per rule 8. A
 * declined URL is recorded as `unknown` with the reason, never as dead: an employer asking us not
 * to fetch a page has said nothing whatever about whether the job is open.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePick, jobKey, DATA_DIR } from './lib/store.mjs';
import { classifyLiveness, classifyAtsVerdict, isFresh, waitsForAnswer, distrustDeadRoute, distrustMaintenance, markupRateByCompany, markupIsNormFor, deadForRow, keepsKnownVerdict, OFF_LIST_MEANS_CLOSED, LIVE, GONE, CLOSED, UNKNOWN } from './lib/liveness.mjs';
import { ADAPTERS, SCOUT_UA, setWorkdaySharedRoute, setWorkdaySharedOnly, WORKDAY_SHARED_HOST } from './lib/feeds.mjs';
import { feedRunActive } from './lib/feed-guard.mjs';
import { scheduler, familyOf, workdaySharedApiUrl, workdaySharedLaneKey } from './lib/politeness.mjs';
import { FEED_REPO } from './lib/paths.mjs';
import { checkRobots } from './lib/robots.mjs';
import { netFetch, networkErrorText, withBody, VERIFY_PACE_MS } from './lib/net-client.mjs';
import { extractJsonLdJobs } from './lib/endpoint-discovery.mjs';
import { workdayHandleFromLink } from './lib/workday-pages.mjs';
import { readPostingsFromPage } from './lib/jsonld-feed.mjs';
import { officeCount } from './lib/geo.mjs';
import { employersById } from './lib/registry.mjs';
import { writeFileAtomic } from './lib/atomic-write.mjs';
import { loadData } from './lib/loaders.mjs';
import { loadDataOr, readJsonFileExact } from './lib/loaders.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { readFeed } from './lib/feed.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
// Through the same seam as every other data file (store.mjs), so YOUWORK_DATA_DIR redirects it. This
// was a hardcoded `data/liveness.json`: the first extended-box run read the NORMAL corpus and wrote
// its verdicts into the real ledger, which dirtied a tracked file outside data/extended and
// blocked the run's own rebase.
const OUT = join(DATA_DIR, 'liveness.json');

const TIMEOUT_MS = 20_000;

/**
 * How much of a fetched body fetchPosting keeps.
 *
 * Was a bare 400,000 with no comment. Google's requisition pages run ~1.29MB, so that cut
 * landed inside an `AF_initDataCallback` script block on every one of them, and
 * `normaliseText`'s script-stripper (which needs BOTH the opening and closing tag present)
 * let the dangling raw JavaScript source fall through as "posting text" instead. 385,347
 * characters of minified JS then cleared the shell-detection floor and was reported live,
 * every time, regardless of what the actual page said. `normaliseText` now also strips a
 * dangling opening `<script>`/`<style>` with no close (lib/liveness.mjs), which is the fix
 * that matters for ANY employer's page, at ANY cut point. This constant is raised alongside
 * it so Google specifically is not truncated at all under normal conditions, not because the
 * cap itself was the root cause.
 */
const TEXT_LIMIT_CHARS = 2_000_000;

/**
 * The identity this sweep asks with: ONLY the honest scout one (owners' rule, no browser identity; applied 2026-12-23).
 * Until 2026-12-23 a plain Chrome user agent asked first and the scout identity second; the history below explains why the
 * scout identity was added, and it is also the evidence that the scout identity reads pages the browser string could not
 * (Meta answered HTTP 400 to the Chrome string and 200 to SCOUT_UA). The guard test `no-browser-identity` fails the build if a
 * request header pretending to be a browser comes back anywhere in the engine.
 *
 * The history, as written when there were two:
 *
 * Measured 2026-09-04 against the committed `data/liveness.json`: all 38 Meta requisitions read
 * `unknown` with the reason `HTTP 400, unrecognised`, on the exact URLs the scout had fetched
 * successfully hours earlier. The scout reads Meta at rung 3, one GET per requisition page for
 * its JSON-LD, and those GETs answer 200. The only difference between the two requests was who
 * they said they were: the scout sends `SCOUT_UA`, this file sent a Chrome string.
 *
 * So the second identity is not a disguise, it is the opposite of one. It is the honest scout
 * user-agent, the same one that is already reading that employer's board, applied to the same
 * origin. Rule 8 is untouched: robots.txt is still checked once, before either attempt, and a
 * Disallow still ends it before a single request.
 *
 * (History: until 2026-12-23 the browser identity was FIRST.) Some origins answer a browser
 * string and refuse a bot one, and 805 rows already hold verdicts obtained with it; reversing
 * the order would re-decide all of them on an untested identity. The second attempt fires only
 * where the first could not decide, so it can rescue an `unknown` and can never overturn a
 * verdict the first identity already reached.
 */
export const IDENTITIES = [
  {
    label: 'scout',
    ua: SCOUT_UA,
    accept: 'text/html,application/xhtml+xml,application/xml',
  },
];

/**
 * A fetch that keeps what the classifier needs and what makeFetchText throws away: the FINAL url
 * after redirects, and the body on a non-2xx.
 *
 * Both omissions matter here and in no other caller, which is why this is its own function rather
 * than a widening of the shared one. A dead requisition that 302s to the board is invisible
 * without the final url, and a 404 page's own wording is the evidence a human re-checks.
 */
export async function fetchPosting(url, { fetchImpl = netFetch, identity = IDENTITIES[0] } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      signal: ctl.signal,
      redirect: 'follow',
      headers: { 'user-agent': identity.ua, accept: identity.accept, 'accept-language': 'en-US,en;q=0.9' },
    });
    clearTimeout(timer);
    let body = '';
    try { body = (await withBody(ctl, () => res.text())).slice(0, TEXT_LIMIT_CHARS); } catch { /* body unreadable is not fatal */ }
    return { url, status: res.status, final_url: res.url || url, body, identity: identity.label };
  } catch (e) {
    clearTimeout(timer);
    return { url, status: 0, final_url: null, body: '', error: networkErrorText(e, TIMEOUT_MS), identity: identity.label };
  }
}

/**
 * Rebuild the shape an adapter's `enrich` expects, from what the corpus actually keeps.
 *
 * The corpus is a projection: it holds `key` and `apply_url` and drops everything an adapter
 * attached for its own use. `ats_handle` exists precisely so this reconstruction is possible and
 * is not a guess, and `ats_id` comes off the key, which is `company_id:ats_id` by one definition
 * in store.mjs.
 *
 * A row from before that field existed has no handle. Rather than invent one, this returns null
 * for the handle and the adapter's own `if (!j._enrich) return null` guard turns it into an
 * honest "nothing to judge". The next sweep fills it in.
 */
export function adapterJobFor(row, company = null) {
  const key = String(row.key ?? '');
  const atsId = key.slice(key.indexOf(':') + 1) || null;
  return {
    ats_id: atsId,
    apply_url: row.apply_url,
    title: row.title,
    company_id: row.company_id,
    /**
     * THE HANDLE ONLY. NEVER the id as a stand-in, and this is the sharpest edge in the file.
     *
     * Caught before it ran, 2026-08-27, with a sweep already queued. Workday's detail route is
     * `/wday/cxs/{tenant}/{site}{externalPath}`, so falling back to the ats_id builds
     * `.../external_experienced/R123456`, which is not a requisition and answers 404. The
     * classifier reads 404 as GONE, correctly, and roughly ninety live Adobe, Cisco, NVIDIA and
     * Applied Materials rows would have been retired from her corpus by a URL this file made up.
     *
     * The id happens to BE the handle for greenhouse, ashby, httpjson and eightfold, which is
     * what made the fallback look harmless. It is exactly the reasoning that makes this class of
     * bug ship: right for most adapters, catastrophic for the largest one. A row with no handle
     * is unverifiable by this route until the next sweep writes one, and saying so costs a
     * twelve-hour wait where guessing costs live roles.
     */
    _enrich: row.ats_handle ?? workdayHandleFromLink(row, company),
    _position_id: row.ats_position_id ?? null,
    // Some adapters skip the detail fetch when the row already looks complete. Liveness wants
    // the fetch, always, so the row is presented as one with nothing in hand.
    description: '',
    geo: row.geo,
  };
}

/**
 * The employer's whole board, fetched ONCE per employer per run.
 *
 * `liveIds` is one request that answers for every row of that employer, so caching it is not an
 * optimisation, it is the difference between one call and two hundred. The cache stores the
 * REJECTION too: an employer whose board is down should be asked once, not once per row.
 */
export function makeBoardCache() {
  const cache = new Map();
  // The promise is kept, not the answer: two lanes that ask for one employer at the same time share one read (2027-01-02).
  return (company, { liveIdsImpl = null } = {}) => {
    if (!cache.has(company.id)) {
      cache.set(company.id, (async () => {
        const adapter = ADAPTERS[company.ats];
        const impl = liveIdsImpl ?? adapter?.liveIds?.bind(adapter);
        try { return { ids: await impl(company), error: null }; } catch (e) { return { ids: null, error: e }; }
      })());
    }
    return cache.get(company.id);
  };
}

/**
 * Ask the ATS directly, by whichever route this adapter has.
 *
 * Two routes, and which one an employer gets is a property of its adapter rather than a choice:
 *
 *   liveIds   the whole board, for adapters whose list already carries every description and
 *             therefore have no per-requisition endpoint (greenhouse, ashby: 22 employers)
 *   enrich    the per-requisition detail endpoint (workday, httpjson, eightfold, workable,
 *             smartrecruiters, srcareersite: 45 employers)
 *
 * See classifyAtsVerdict for what either one is allowed to conclude.
 */
export async function verifyViaAts(row, company, { enrichImpl = null, board = null, liveIdsImpl = null, listImpl = null, page = null, siblings = [], wantPlaces = false, offListCloses = OFF_LIST_MEANS_CLOSED.has(company?.id) } = {}) {
  const adapter = ADAPTERS[company?.ats];
  const key = String(row.key ?? '');
  const atsId = key.slice(key.indexOf(':') + 1);

  if ((adapter?.liveIds || liveIdsImpl) && board) {
    const { ids, error } = await board(company, { liveIdsImpl });
    if (error) return classifyAtsVerdict(null, { error });
    if (ids.has(String(row.ats_handle ?? atsId)) || ids.has(String(atsId))) {
      return { state: LIVE, reason: `this requisition is still listed on the employer's own ${company.ats} board (${ids.size} open)`, status: 200, evidence: null };
    }
    return {
      state: GONE,
      reason: `this requisition is absent from the employer's own ${company.ats} board, which lists ${ids.size} open requisition(s)`,
      status: 200,
      evidence: `absent from ${ids.size}`,
    };
  }

  /**
   * An adapter whose descriptions are already complete has a no-op `enrich`, so asking it would
   * return null and read as "no answer" forever. Saying so is the honest outcome, and jsonld is
   * the one that lands here: its detail route IS the posting page, which the HTML route already
   * fetched.
   *
   * The one exception is an af_initdata-shaped descriptor (Google today): unlike a genuine
   * ld+json employer, its "posting page" and its per-requisition data blob are two different
   * things read by two different extractors (jsonld vs boq), so `jsonld.enrich` (lib/feeds.mjs)
   * genuinely has a second answer for this shape and is worth calling. Every other jsonld
   * employer still short-circuits here exactly as before.
   */
  if (adapter?.publishedList && board && page?.status === 200 && company?.descriptor?.page_format !== 'af_initdata') {
    return viaPublishedList(row, company, { board, siblings, read: listImpl ?? adapter.publishedList, closes: offListCloses });
  }
  // A detail route that only fetches the posting page again is no second route: that second read has no closed phrase, expiry or markup
  // check, so a closed page came back "live" through it (review 2026-12-25).
  if (!adapter?.enrich || adapter.detailIsPage
    || (adapter.completeDescriptions && !adapter.liveIds && company?.descriptor?.page_format !== 'af_initdata')) {
    return { state: UNKNOWN, reason: `no second route exists for ${company?.ats ?? 'this employer'}: its posting page is the only address this requisition has`, status: null, evidence: null, not_sent: true };
  }
  const job = adapterJobFor(row, company);
  /**
   * The handle requirement is real for an adapter that must RECONSTRUCT a detail URL from an
   * id (Workday's `/wday/cxs/{tenant}/{site}{externalPath}` and friends), where a guessed
   * fallback has already deleted ~90 live requisitions once. It is not real for af_initdata:
   * the requisition's OWN URL already addresses it, `job.apply_url` is always the same address
   * `ats_handle` would have named for this shape, and `ats_handle` is never populated for
   * Google rows in the first place, so requiring it here would refuse this route forever.
   */
  if (!job._enrich && company?.descriptor?.page_format !== 'af_initdata') {
    return { state: UNKNOWN, reason: 'this row predates ats_handle, so nothing can address it at the ATS until the next sweep', status: null, evidence: null, not_sent: true };
  }
  try {
    // `verifyDetail` where the adapter has one (Workday): the page was already asked by verifyOne, and an employer's page that has just refused is
    // not asked a second time for the same row (until 2026-12-25 `enrich` did exactly that).
    const out = await (enrichImpl ?? (adapter.verifyDetail ?? adapter.enrich).bind(adapter))(company, job);
    const verdict = classifyAtsVerdict(out);
    return wantPlaces && verdict.state === LIVE && out?.locations?.length ? { ...verdict, places: out.locations, ...(out.places_complete ? { places_complete: true } : {}) } : verdict;
  } catch (e) {
    return classifyAtsVerdict(null, { error: e });
  }
}

/**
 * A page that ANSWERED and carried no posting, at an employer that publishes a list of its open jobs (its sitemap): that list is the second signal.
 *
 * Meta's closed pages answer HTTP 200 with an empty page, so its closed postings read "unknown" for good: 146 of them in the shared check of
 * 2026-12-25. Measured that day against the list Meta publishes: 63 of 63 of the candidate's Meta jobs with an open page were on it, and 13 of 13
 * with an empty page were not. Neither signal is enough alone: a page can come back empty for a machine it does not like, and a list can answer
 * wrong (Meta's did on 2 runs of 8 in November 2026). So three things have to hold: the page carries no posting, the list, read whole, no
 * longer has its address, AND that list still has at least half of the jobs we hold there (`siblings`), which a wrong or re-addressed list
 * would not. WHETHER THAT MEANS CLOSED IS THE OWNERS' DECISION, employer by employer (lib/liveness.mjs OFF_LIST_MEANS_CLOSED, Meta since
 * 2026-12-26); elsewhere the answer is `unknown` with the evidence beside it. Closed is about the address only (deadForRow): a posting that
 * moved is asked at its new one.
 */
async function viaPublishedList(row, company, { board, siblings, read, closes = OFF_LIST_MEANS_CLOSED.has(company?.id) }) {
  const unsettled = reason => ({ state: UNKNOWN, reason, status: 200, evidence: null });
  const { ids: list, error } = await board(company, { liveIdsImpl: read });
  if (error) return unsettled(`the employer's own list of open jobs could not settle it: ${error.message}`);
  if (list.has(row.apply_url)) return unsettled(`the employer's own list of ${list.size} open jobs still has it`);
  const on = siblings.filter(u => list.has(u)).length;
  if (!on || on * 2 < siblings.length) return unsettled(`it is not on the employer's own list of ${list.size} open jobs, but only ${on} of the ${siblings.length} jobs we hold there are, so that list settles nothing`);
  const why = `its page carries no posting, and the employer's own complete list of ${list.size} open jobs no longer has it`;
  const off_list = { list: list.size, held: siblings.length, held_on_list: on };
  if (!closes) return { ...unsettled(`${why} (the owners' decision to read those two together as closed does not cover this employer, so it stays unknown)`), off_list };
  return { state: GONE, reason: why, status: 200, evidence: `absent from ${list.size}`, address_only: true, via: 'page+list', off_list };
}

/**
 * One row: the posting page first, the ATS detail route second.
 *
 * The order is deliberate. The page is the thing SHE will click, so a page that 404s is the
 * finding that matters most and no ATS answer should paper over it. The ATS is consulted only
 * when the page could not decide, which is what the fallback is for and is also what keeps the
 * request count honest: 269 of the first 400 never reach it.
 */
export async function verifyOne(job, { nowISO, fetchImpl, robotsImpl = checkRobots, company = null, enrichImpl = null, board = null, liveIdsImpl = null, listImpl = null, siblings = [], markupIsNorm = false, identities = IDENTITIES, pageRefused = null, wantPlaces = false, offListCloses = OFF_LIST_MEANS_CLOSED.has(company?.id) } = {}) {
  const url = job.apply_url;
  const viaAts = async (base) => {
    if (!company) return base;
    const ats = await verifyViaAts(job, company, { enrichImpl, board, liveIdsImpl, listImpl, siblings, page: base, wantPlaces, offListCloses });
    if (ats.state === UNKNOWN) {
      // Both routes failed. Report BOTH reasons: "HTTP 200 but 0 characters" plus "the ATS
      // answered 403" is a diagnosis, either one alone is a shrug.
      return { ...base, reason: `${base.reason}; and ${ats.reason}`, via: 'html+ats', ...(ats.off_list ? { off_list: ats.off_list } : {}), ...(ats.not_sent && pageRefused ? { not_sent: true } : {}) };
    }
    return { ...ats, via: ats.via ?? 'ats', checked_at: nowISO, url, page_reason: base.reason, ...(base.attempts ? { attempts: base.attempts } : {}) };
  };

  if (!url) {
    return viaAts({ state: UNKNOWN, reason: 'the row carries no apply_url', status: null, checked_at: nowISO, url: null, via: 'html' });
  }
  // The host group behind this page refused this machine earlier in the run (workdayWall): its page is not asked, and the row goes to its other route.
  if (pageRefused) {
    const v = await viaAts({ state: UNKNOWN, reason: `the page was not asked: ${pageRefused}`, status: null, checked_at: nowISO, url, via: 'html' });
    // Only the shared Workday host was asked, and its "nothing at this address" says nothing about the employer's own address: it closed
    // logitech 148331 and 148454 (review 2026-12-25). Workday's closed-posting code (S22) is about the requisition and still closes.
    if (v.state === GONE && v.address_only && company?.ats === 'workday') return { state: UNKNOWN, reason: `the page was not asked: ${pageRefused}; the shared Workday host has nothing at this address, which says nothing about the employer's own page`, status: v.status, checked_at: nowISO, url, via: 'html+ats' };
    return v.not_sent ? { ...v, nothing_asked: true } : v;
  }
  const gate = await robotsImpl(url);
  if (gate.verdict === 'disallowed') {
    // Rule 8. Declined is not dead, and recording it as dead would delete live roles at any
    // employer that decided to close its posting pages to crawlers. The ATS route is a
    // DIFFERENT origin with its own robots.txt, and asking it is not a way around this one.
    return viaAts({ state: UNKNOWN, reason: `robots.txt declines this URL (${gate.reason})`, status: null, checked_at: nowISO, url, via: 'html' });
  }
  /**
   * Ask the page, once per identity, and stop at the first identity that can decide.
   *
   * `attempts` is on the record whether or not the retry was needed, because a verdict that
   * does not say who asked cannot be re-derived by the next session. That is the whole reason
   * the Meta defect survived a full sweep: `HTTP 400, unrecognised` named the status and never
   * named the request that earned it.
   */
  const attempts = [];
  let base = null;
  let body = '';   // the page in hand, for the second look below
  for (const identity of identities) {   // a caller may ask with the honest scout identity alone (the lake's page check does: no browser identity, owners' rule)
    const r = await fetchPosting(url, { fetchImpl, identity });
    body = r.body ?? '';
    const jsonLd = r.body ? safeJsonLd(r.body) : null;
    const verdict = classifyLiveness({ ...r, json_ld: jsonLd }, { nowISO, markupIsNorm });
    attempts.push({ identity: identity.label, status: r.status ?? null, state: verdict.state });
    base = {
      state: verdict.state,
      reason: verdict.reason,
      status: verdict.status,
      evidence: verdict.evidence ?? null,
      ...(verdict.address_only ? { address_only: true } : {}),
      final_url: r.final_url && r.final_url !== url ? r.final_url : null,
      checked_at: nowISO,
      url,
      via: 'html',
      identity: identity.label,
      attempts,
    };
    if (verdict.state !== UNKNOWN) break;
  }
  if (base.state === UNKNOWN && attempts.length > 1) {
    // Both identities failed, so say what each one got. "HTTP 400 as browser, HTTP 400 as
    // scout" and "HTTP 400 as browser, HTTP 403 as scout" want different next actions.
    base.reason = `${base.reason} (asked as ${attempts.map(a => `${a.identity}: HTTP ${a.status}`).join(', ')})`;
  }
  if (base.state === UNKNOWN) return viaAts(base);
  // A caller holding this job with no place, or not all of them, is told the places its page names (lib/list-vs-page.mjs). One posting on the page,
  // or none. A Workday page names the first office only, so unless the list counted just one, the detail route is asked for them all.
  if (base.state === LIVE && wantPlaces) {
    const { postings } = readPostingsFromPage(body, url, company?.descriptor);
    if (postings.length === 1 && postings[0].locations?.length) base.places = postings[0].locations;
    if (company?.ats === 'workday' && officeCount(job.location).counted !== 1) {
      const all = await verifyViaAts(job, company, { enrichImpl, wantPlaces });
      if (all.places_complete) Object.assign(base, { places: all.places, places_complete: true });
    }
  }

  /**
   * af_initdata-shaped employers (Google today, and the same shape is Next.js `__NEXT_DATA__`,
   * Nuxt `__NUXT__` or Angular `TransferState`, so this is keyed on the descriptor rather than
   * on the employer's name) get one more check even when the HTML route already said LIVE.
   *
   * The reason this employer shape needs it and most do not: this shape publishes no ld+json
   * at all, so `classifyLiveness`'s declared-markup branch can never fire for it, and for a
   * requisition whose page has died, the shape's own client-side app swaps in a generic
   * fallback view (a real, substantial page, not an error) rather than a 404, a redirect, or a
   * closed-phrase banner. So an HTML "live" verdict here is ALWAYS the generic length-based
   * fallback, never a strong signal, and this employer shape happens to carry a genuine,
   * authoritative second answer: does the page's own embedded data blob for THIS requisition id
   * exist on the page at all. `jsonld.enrich` (lib/feeds.mjs) answers exactly that for a
   * descriptor with `page_format: 'af_initdata'`, and is a no-op (returns null immediately) for
   * every other jsonld employer, so this changes nothing for the other ~59.
   *
   * Confirmed empirically before this shipped, on the committed corpus (2026-09-05): the ATS
   * route found a real blob for the Google rows already known to be genuinely open, and found
   * none for the one the candidate reported closed. A miss here can only ever downgrade LIVE to
   * UNKNOWN, never promote it to GONE, so a real requisition surviving on this route's own
   * false negative still reaches her rather than being silently expired.
   */
  if (base.state === LIVE && company?.descriptor?.page_format === 'af_initdata') {
    const ats = await verifyViaAts(job, company, { enrichImpl, board, liveIdsImpl });
    if (ats.state !== LIVE) {
      // The page in hand holds no posting under this number either (the second read above may only have been refused): then the employer's own
      // list is the second signal, as it is for a page that came back empty. Measured 2026-12-25: 4 of 4 such recent Google pages were off
      // Google's list, and 534 of 537 open ones on it.
      const read = listImpl ?? ADAPTERS[company.ats]?.publishedList;
      const listed = board && read && !readPostingsFromPage(body, url, company.descriptor).postings.length ? await viaPublishedList(job, company, { board, siblings, read, closes: offListCloses }) : null;
      if (listed?.state === GONE) return { ...listed, checked_at: nowISO, url, page_reason: base.reason, attempts };
      return {
        ...base,
        state: UNKNOWN,
        reason: `the page answered live by its generic length check, but its own embedded data `
          + `carries no blob for this requisition id (${ats.reason}), so this route cannot `
          + `confirm the job itself is still there`,
        via: 'html+ats',
        ats_reason: ats.reason,
        ...(listed?.off_list ? { off_list: listed.off_list } : {}),
      };
    }
  }
  return base;
}

function safeJsonLd(html) {
  try { return extractJsonLdJobs(html); } catch { return null; }
}

/**
 * The rows to check, and the reason each selector exists.
 *
 * `--picks` is the one that matters most: it is the list about to be put in front of her, and
 * checking exactly that set is what makes "verified before sharing" affordable rather than a
 * whole-corpus sweep every time.
 */
export function selectRows(jobs, liveness, args, { nowISO = null, reviewBar = 41, pipeline = null } = {}) {
  const all = jobs?.jobs ?? [];
  if (args.kits) {
    /**
     * The kits she built and has not sent (`kit_ready`), straight from the pipeline.
     *
     * Added 2026-10-24: 17 kits sat unsent, 12 flagged "req may have closed", and nothing was
     * checking whether the rest were still open: a kit's requisition has usually LEFT the corpus, so
     * `--stale` and `--band` can never reach it. The corpus row is preferred when there is one (it
     * carries the full record); otherwise the row is rebuilt from the pipeline entry, which holds the
     * apply URL. Selected here, from the private checkout, because a pick id typed into a public
     * dispatch is shown on a public run page.
     */
    const byKey = new Map(all.map(j => [j.key, j]));
    const rows = Object.values(pipeline ?? {})
      .filter(p => p?.state === 'kit_ready' && p.apply_url)
      .map(p => byKey.get(p.key) ?? { key: p.key, company_id: String(p.key).split(':')[0], company: p.company, title: p.title, apply_url: p.apply_url });
    return { rows, missing: [] };
  }
  const byPick = new Map(all.map(j => [j.pick_id, j]));
  if (args.picks?.length) {
    // Only the NUMBER identifies a requisition (lib/store.mjs resolvePick): the letter moves
    // when the campaign does, and a B code becomes a W code the day its kit is built. Matching the
    // full code made verify-live answer "not in the run" for a row it held (2026-10-11).
    const find = id => byPick.get(id) ?? all.find(j => j.key === id) ?? resolvePick(all, id);
    const rows = args.picks.map(find).filter(Boolean);
    return { rows, missing: args.picks.filter(id => !find(id)) };
  }
  if (args.keys?.length) {
    // A key matches exactly; a code matches by its number, as in --picks above. A key that matches nothing is named, never dropped,
    // and is not read as a code: "acme:123" must not answer with requisition 123 of another employer.
    const byKey = new Map(all.map(j => [j.key, j]));
    const find = id => byKey.get(id) ?? (/^[A-Z]?\d+$/i.test(id) ? byPick.get(id.toUpperCase()) ?? resolvePick(all, id) : null);
    return { rows: [...new Set(args.keys.map(find).filter(Boolean))], missing: args.keys.filter(id => !find(id)) };
  }
  if (args.company) return { rows: all.filter(j => j.company_id === args.company), missing: [] };
  if (args.band) return { rows: all.filter(j => (j.fit?.score ?? 0) >= reviewBar), missing: [] };
  if (args.stale) {
    const checks = liveness?.checks ?? {};
    // A dead verdict about a posting's OLD address is not one about this row (deadForRow), so a renamed job is asked at its new address now.
    const moved = j => [GONE, CLOSED].includes(checks[j.key]?.state) && !deadForRow(checks[j.key], j);
    const due = j => !isFresh(checks[j.key], { nowISO, ...(args.dueHours ? { hours: args.dueHours } : {}) }) || moved(j);
    // The one that waited longest goes first. In list order the bottom of a long list never got its turn: on 2027-01-02, 12,000 San Francisco jobs were last asked 5 to 7 days before.
    const asked = j => Date.parse(checks[j.key]?.checked_at ?? '') || 0; const oldest = (a, b) => asked(a) - asked(b);
    // Then the ones asked lately that got no answer: after the due ones, so a --limit never spends itself on them first.
    return { rows: [...all.filter(due).sort(oldest), ...all.filter(j => !due(j) && waitsForAnswer(checks[j.key], { nowISO })).sort(oldest)], missing: [] };
  }
  return { rows: [], missing: [] };
}

/**
 * What a selection of zero rows means, as an exit code and a sentence.
 *
 * Failing is the default and it is deliberate: an unresolvable pick, a company that matches no row
 * or a band nothing clears used to check nothing and report success (2026-10-11), and a green run
 * that did no work is the defect the zero-rows tests pin. The ONE exception is a bare `--stale`
 * over a non-empty corpus: "every row already has a fresh verdict" is the healthy end state of the
 * scheduled run, which passes no other selector, and it must not turn that workflow red. An empty
 * corpus under `--stale` still fails, because then nothing stale is indistinguishable from nothing
 * loaded.
 */
export function emptySelection(args, corpusSize) {
  const bareStale = args.stale && !args.kits && !args.picks?.length && !args.keys?.length && !args.company && !args.band;
  if (bareStale && corpusSize > 0) {
    return { code: 0, message: `nothing is stale: all ${corpusSize} published requisition(s) have a fresh verdict.` };
  }
  return { code: 2, message: 'nothing selected. Pass --picks, --keys, --company, --band, --stale or --kits.' };
}

/** Politeness between requests to the same host, so a sweep is not a burst. */
const PAUSE_MS = VERIFY_PACE_MS;
const pause = ms => new Promise(r => setTimeout(r, ms));

/**
 * The shared-domain switch for one run. ON only after the runner's public run list says no feed run is queued, waiting or in progress
 * (lib/feed-guard.mjs); re-asked every RECHECK_MS, so a feed run that starts mid-check turns it OFF within that time. While ON the
 * scheduler has a deadline, so the shared lane WAITS its 8 s turn instead of skipping a row (review 2026-12-25: without one, about one row
 * per 8 s window was asked and the rest read unknown). `end()` turns both off; main calls it in a finally.
 */
export const SHARED_RECHECK_MS = 90_000;
export function sharedRouteGuard({ check = () => feedRunActive({ repo: FEED_REPO }), setRoute = setWorkdaySharedRoute, sched = scheduler,
  now = () => Date.now(), log = console.log, deadlineMs = 6 * 3600_000 } = {}) {
  let on = false; let last = -Infinity;
  const apply = v => { on = v; setRoute(v); sched.setDeadline(v ? now() + deadlineMs : null); };
  return {
    get on() { return on; },
    async check(when) {
      if (when !== 'start' && now() - last < SHARED_RECHECK_MS) return on;
      last = now();
      const g = await check();
      const want = g.active === false;
      if (want !== on || when === 'start') log(`Workday shared domain ${want ? 'ON' : 'OFF'} (${when}): ${g.why}`);
      apply(want);
      return on;
    },
    end() { apply(false); },
  };
}

const groupOf = row => { try { return familyOf(new URL(row.apply_url).host); } catch { return 'none'; } };

/**
 * Each host group's rows spread evenly over the run (a Workday cluster is one group, any other host its own). The list used to be asked in its own
 * order, employer by employer, so a cluster got its rows in one burst and Workday refuses a burst: on verify-feed run 51780270469 (2026-12-25) 749
 * of 910 pages on wd5 answered 429 and only 5 of 41 on the small wd503. Spreading costs no time. Same rows, nothing dropped.
 */
export function spreadByHost(rows) {
  const n = {}; const k = {};
  for (const r of rows) { const g = groupOf(r); n[g] = (n[g] ?? 0) + 1; }
  return rows.map((r, i) => { const g = groupOf(r); k[g] = (k[g] ?? 0) + 1; return { r, i, at: (k[g] - 0.5) / n[g] }; }).sort((a, b) => a.at - b.at || a.i - b.i).map(x => x.r);
}

/**
 * A Workday cluster that refused one page is not asked for another in the same run: with the shared-domain route ON its other rows go straight to
 * that route, and only to it (`setWorkdaySharedOnly`). A row is walled only when it HAS that route: its own page is on a Workday cluster, it
 * has a handle, its employer has a shared address and that shared lane has not refused (review 2026-12-25: an employer's own careers host
 * was walled too, and after one shared refusal every later walled row sent nothing and still got a new verdict). Without the route every row
 * asks its own page, because that page is the only one it has.
 */
export function workdayWall({ isOn = () => false, setSharedOnly = setWorkdaySharedOnly, sharedHealthy = key => scheduler.healthy(key, 'search') } = {}) {
  const refused = new Set(); let skipped = 0;
  const clusterOf = (row, company) => {
    if (!isOn() || company?.ats !== 'workday') return null;
    const g = groupOf(row);
    return /^workday:wd\d+$/.test(g) ? g : null;
  };
  const hasSharedRoute = (row, company) => {
    const handle = adapterJobFor(row, company)._enrich;   // stored, or read off the row's own link
    if (!handle) return false;
    const own = `https://${company.host}/wday/cxs/${company.tenant}/${company.site}${handle}`;
    const shared = workdaySharedApiUrl(own);
    return Boolean(shared) && sharedHealthy(workdaySharedLaneKey(shared, own));
  };
  return {
    before(row, company) {
      const c = clusterOf(row, company); const walled = c != null && refused.has(c) && hasSharedRoute(row, company);
      setSharedOnly(walled); if (walled) skipped++;
      return walled ? `${c} refused this machine earlier in this run` : null;
    },
    after(row, company, verdict) { const c = clusterOf(row, company); if (c && verdict?.attempts?.some(a => a.status === 429)) refused.add(c); },
    end() { setSharedOnly(false); return { clusters: [...refused], pages_not_asked: skipped }; },
  };
}

/**
 * A host group that refused PAGE_REFUSALS pages in a row, with no answer between, is asked for no more pages in this run: its other rows go straight
 * to the employer's own job list, or keep what they had. Same rule as the page reader's BLOCK_STOP (lib/jsonld-feed.mjs). A Workday cluster holds
 * hundreds of employers and refuses them one by one, so it takes more in a row there. A refusal is HTTP 401, 403, 429, 202 (a check page), 5xx or no response.
 */
export const PAGE_REFUSALS = 5; export const PAGE_REFUSALS_WORKDAY = 20;
export function refusingHosts() {
  const inRow = new Map(); let skipped = 0;
  const limit = g => (g.startsWith('workday:') ? PAGE_REFUSALS_WORKDAY : PAGE_REFUSALS);
  return {
    before(row) {
      const g = groupOf(row); const n = inRow.get(g) ?? 0;
      if (g === 'none' || n < limit(g)) return null;
      skipped++; return `${g} refused ${n} pages in a row in this run`;
    },
    after(row, verdict) {
      if (!verdict?.attempts?.length) return;   // its page was not asked
      const refused = verdict.attempts.every(a => a.state === UNKNOWN && (a.status == null || [202, 401, 403, 429].includes(a.status) || a.status >= 500));
      const g = groupOf(row); inRow.set(g, refused ? (inRow.get(g) ?? 0) + 1 : 0);
    },
    end: () => ({ hosts: [...inRow].filter(([g, n]) => n >= limit(g)).map(([g]) => g), pages_not_asked: skipped }),
  };
}

/**
 * Rows asked in lanes: one lane per host group, each asked one page at a time with its own pause, and at most `lanes` pages open at once. No server is asked faster than in one
 * line; servers that have nothing to do with each other no longer wait for each other (2027-01-02: 6,000 pages took 170 minutes, 24,176 were due). A Workday cluster refuses a
 * burst, so it keeps WORKDAY_LANE_PAUSE_MS. `ask(row)` never throws. Returns how many rows nobody got to.
 */
export const WORKDAY_LANE_PAUSE_MS = 8000;
export const lanePause = (group, n, budgetMs = null) => (group.startsWith('workday:') ? WORKDAY_LANE_PAUSE_MS : budgetMs ? Math.round(Math.min(8000, Math.max(PAUSE_MS, (0.35 * budgetMs) / n))) : PAUSE_MS);
export async function inLanes(rows, { lanes, ask, outOfTime = () => false, budgetMs = null, wait = pause }) {
  const by = new Map(); for (const r of rows) { const g = groupOf(r); (by.get(g) ?? by.set(g, []).get(g)).push(r); }
  let open = 0; const queue = []; let notReached = 0;
  const enter = () => (open < lanes ? (open++, Promise.resolve()) : new Promise(r => queue.push(r)));
  const leave = () => { const next = queue.shift(); if (next) next(); else open--; };
  await Promise.all([...by].map(async ([g, list]) => {
    const ms = lanePause(g, list.length, budgetMs);
    for (let i = 0; i < list.length; i++) {
      await enter(); let sent = true;
      try { if (outOfTime()) { notReached += list.length - i; return; } sent = await ask(list[i]); } finally { leave(); }
      if (sent !== false && i < list.length - 1 && !outOfTime()) await wait(ms);
    }
  }));
  return notReached;
}

/**
 * An employer whose server made SLOW_IN_ROW checks in a row take longer than SLOW_MS each is left for the next run. 2027-01-02: Microsoft's answered one check a minute, held the San Francisco page check for four
 * hours, and the limit of the machine then threw away every answer of that run.
 */
export const SLOW_MS = 30_000; export const SLOW_IN_ROW = 5;
export function slowEmployers() {
  const inRow = new Map(); const left = new Map();
  return {
    left(row) { const k = row.company_id ?? null; if (k === null || (inRow.get(k) ?? 0) < SLOW_IN_ROW) return false; left.set(k, (left.get(k) ?? 0) + 1); return true; },
    after(row, tookMs) { const k = row.company_id ?? null; if (k !== null) inRow.set(k, tookMs > SLOW_MS ? (inRow.get(k) ?? 0) + 1 : 0); },
    end: () => Object.fromEntries(left),
  };
}

export async function main(argv = process.argv.slice(2)) {
  const opt = (name, dflt = '') => {
    const eq = argv.find(a => a.startsWith(`--${name}=`));
    if (eq) return eq.slice(name.length + 3);
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
  };
  const flag = name => argv.includes(`--${name}`);
  const nowISO = new Date().toISOString();
  // The shared half (docs/40 step 5): the rows are every posting of a shared feed file, not one person's corpus, so nobody's picks ever
  // reach a public run. A feed row's key is the same company_id:ats_id key a client's corpus uses, so a client merges the verdicts by key.
  const feedPath = opt('feed');
  let jobs;
  if (feedPath) {
    const doc = readFeed(feedPath);
    jobs = { generated_at: doc.generated_at, jobs: (doc.rows ?? []).map(r => ({ ...r, key: jobKey(r) })) };
  } else jobs = await loadData('jobs', { dir: DATA_DIR });
  const byCompany = await employersById();
  const liveness = await loadDataOr('liveness', { checks: {} }, DATA_DIR);   // first run: none yet
  liveness.checks ??= {};
  const listedKeys = (jobs.jobs ?? []).map(j => j.key); const distrusted = distrustDeadRoute(liveness.checks, listedKeys);
  const fromMaintenance = distrustMaintenance(liveness.checks); if (fromMaintenance) console.log(`${fromMaintenance} stored answer(s) came from a maintenance page and are asked again`);
  // Frozen BEFORE this sweep writes a single new verdict, so no row in this run can ever vote on
  // its own classification. See lib/liveness.mjs's markupRateByCompany for why this exists.
  const markupRates = markupRateByCompany(liveness);

  const args = {
    picks: opt('picks') ? (await readJsonFileExact(opt('picks'))).map(p => p.id ?? p) : null,
    keys: opt('keys') ? opt('keys').split(',').map(k => k.trim()).filter(Boolean) : null,
    company: opt('company') || null,
    band: flag('band'),
    stale: flag('stale'),
    dueHours: Number(opt('due-hours')) || null,   // ask again before the 36 hours are over, so an answer does not run out between two runs
    kits: flag('kits'),
  };
  const limit = Number(opt('limit', '400')) || 400;
  const endsAt = Number(opt('minutes')) > 0 ? Date.now() + Number(opt('minutes')) * 60_000 : null;   // the run's own clock: it stops asking and saves, before the machine's limit throws everything away

  let pipeline = null;
  if (args.kits) { try { pipeline = await loadData('pipeline', { dir: DATA_DIR }); } catch { pipeline = {}; } }
  const { rows: chosen, missing } = selectRows(jobs, liveness, args, { nowISO, pipeline });
  // Jobs another list also holds are that list's work: its check asks them in the same run and its answers are merged (verify-feed.yml). Every Bay Area job is also in the San Francisco list.
  const theirs = new Set(opt('except-feeds').split(',').filter(p => p && existsSync(p)).flatMap(p => (readFeed(p).rows ?? []).map(jobKey)));
  const rows = theirs.size ? chosen.filter(r => !theirs.has(r.key)) : chosen; const leftToOtherLists = chosen.length - rows.length;
  if (leftToOtherLists) console.log(`${leftToOtherLists} due requisition(s) are checked by the other lists' part of this run`);
  if (leftToOtherLists && !rows.length) return 0;
  if (missing.length) {
    console.error(`these ids are not in the ${jobs.generated_at} run: ${missing.join(', ')}`);
    return 2;
  }
  if (!rows.length) {
    const empty = emptySelection(args, jobs?.jobs?.length ?? 0);
    (empty.code === 0 ? console.log : console.error)(empty.message);
    return empty.code;
  }

  const work = spreadByHost(rows.slice(0, limit));
  // Workday's shared domain (ledger verify-live-shared-route, 2026-12-25): a held row whose employer's own Workday address refuses this
  // machine is asked on wdN.myworkdaysite.com. Only with --workday-shared-route, and only while no feed run is reading (sharedRouteGuard).
  const wantShared = flag('workday-shared-route');
  const guard = wantShared ? sharedRouteGuard({}) : null;
  if (guard) await guard.check('start');
  const wall = workdayWall({ isOn: () => Boolean(guard?.on) });
  let walledClusters = null; const refusing = refusingHosts();
  console.log(`verifying ${work.length} requisition(s)${rows.length > work.length ? ` of ${rows.length} selected (--limit ${limit})` : ''}\n`);

  const counts = { [LIVE]: 0, [GONE]: 0, [CLOSED]: 0, [UNKNOWN]: 0 };
  // How many verdicts the page could not give us and the ATS could. The number that says
  // whether the second route is earning its request budget.
  let decidedByAts = 0;
  // Jobs whose page answered empty and whose employer's own complete list no longer has them (viaPublishedList): how many were seen, and how many of
  // those were closed on it (only at the employers in lib/liveness.mjs OFF_LIST_MEANS_CLOSED, by the owners' decision).
  let emptyPageOffList = 0; let decidedByList = 0;
  const addresses = new Map();   // per employer, every address we hold there: what its list has to agree with before its absence counts
  for (const j of jobs.jobs ?? []) if (j.apply_url) (addresses.get(j.company_id) ?? addresses.set(j.company_id, []).get(j.company_id)).push(j.apply_url);
  // Gate 4: a counter on both sides. How many verdicts the FIRST identity could not give and
  // the second could. If this is zero across a whole sweep the retry is dead weight and should
  // be argued about; if it is 38 it is the Meta rescue.
  let decidedBySecondIdentity = 0;
  // One board fetch per employer for the whole run, not one per row. See makeBoardCache.
  const board = makeBoardCache();
  const dead = [];
  // Gate 4: a counter for the new markup-anomaly downgrade, so a sweep that never exercises it
  // is visible as such rather than silently doing nothing.
  let downgradedByMarkupAnomaly = 0;
  let decidedByWorkdayS22 = 0;
  // Rows nothing was asked about (walled, and the shared route sent nothing): no verdict is written for them. Unknown answers that did not
  // replace a fresh known verdict (lib/liveness.mjs keepsKnownVerdict).
  let rowsNotReached = 0; let rowsFailed = 0; let firstError = null; const slow = slowEmployers();
  let rowsNotAsked = 0; let unknownKeptPrior = 0; const brokenPages = {};
  // Of the dead verdicts, how many are about the ADDRESS only (HTTP 404, a redirect, Workday's own "no posting here"): they stop applying if the row
  // comes back at a new address (lib/liveness.mjs deadForRow).
  let deadAddressOnly = 0;
  try {
  // One requisition, asked and recorded. False: nothing was sent, so there is nothing to wait for.
  const askOne = async (job, i) => {
    if (slow.left(job)) { rowsNotAsked++; return false; }
    if (guard) await guard.check(`row ${i}`);
    const asked = Date.now();
    const markupIsNorm = markupIsNormFor(job.company_id, markupRates);
    const company = byCompany.get(job.company_id) ?? null;
    const v = await verifyOne(job, { nowISO, company, board, markupIsNorm, siblings: addresses.get(job.company_id) ?? [], pageRefused: wall.before(job, company) ?? refusing.before(job) });
    wall.after(job, company, v); refusing.after(job, v); slow.after(job, Date.now() - asked);
    if (v.nothing_asked) { rowsNotAsked++; return false; }   // nothing was sent, so nothing to wait for and nothing to record
    // A dead page for a job the hiring system still lists: the employer's own pages are broken, or it moved. Counted by employer, so it is seen.
    if (v.state === GONE && v.address_only && ADAPTERS[company?.ats]?.liveIds) {
      const { ids } = await board(company);
      if (ids?.has(String(job.key).slice(String(job.key).indexOf(':') + 1))) { v.still_listed = true; brokenPages[company.id] = (brokenPages[company.id] ?? 0) + 1; }
    }
    if (keepsKnownVerdict(liveness.checks[job.key], v)) unknownKeptPrior++; else liveness.checks[job.key] = v;
    counts[v.state] = (counts[v.state] ?? 0) + 1;
    if (v.via === 'ats') decidedByAts++;
    if (v.off_list) emptyPageOffList++;
    if (v.via === 'page+list') decidedByList++;
    if (v.state === GONE && /\bS22\b/.test(v.evidence ?? '')) decidedByWorkdayS22++;
    if (v.state === GONE && v.address_only) deadAddressOnly++;
    if ((v.attempts?.length ?? 0) > 1 && v.state !== UNKNOWN) decidedBySecondIdentity++;   // one identity since 2026-12-23: stays 0 unless a caller passes two
    if (v.state === UNKNOWN && /anomalous for this employer/.test(v.reason ?? '')) downgradedByMarkupAnomaly++;
    if (v.state === GONE || v.state === CLOSED) {
      dead.push({ key: job.key, company: job.company, title: job.title, ...v });
      console.log(`  ${v.state.toUpperCase().padEnd(7)} ${job.company}: ${job.title}\n            ${v.reason}`);
    }
    return true;
  };
  const outOfTime = () => endsAt !== null && Date.now() >= endsAt;
  const lanes = Number(opt('lanes')) || 1;
  if (lanes > 1) {
    let i = 0;
    // One check that crashes is our own bug and costs its own row, not the other lanes' answers; it is counted, and many of them fail the run below.
    const ask = async job => { try { return await askOne(job, i++); } catch (e) { rowsFailed++; firstError ??= `${job.key}: ${e.message}`; return true; } };
    rowsNotReached = await inLanes(work, { lanes, ask, outOfTime, budgetMs: endsAt === null ? null : endsAt - Date.now() });
  } else {
    for (const [i, job] of work.entries()) {
      if (outOfTime()) { rowsNotReached = work.length - i; break; }
      if (await askOne(job, i) && i < work.length - 1) await pause(PAUSE_MS);
    }
  }
  } finally {
    walledClusters = wall.end(); Object.assign(distrusted, distrustDeadRoute(liveness.checks, listedKeys));
    if (guard) guard.end();
  }

  liveness.generated_at = nowISO;
  liveness.last_batch = {
    checked: work.length - rowsNotAsked - rowsNotReached - rowsFailed, ...counts,
    selected: rows.length, left_to_other_lists: leftToOtherLists, rows_failed: rowsFailed, ...(firstError ? { first_error: firstError } : {}),
    rows_not_reached: rowsNotReached, slow_employers: slow.end(),
    rows_not_asked: rowsNotAsked,
    refusing_hosts: refusing.end(),
    dead_page_still_listed: brokenPages,
    route_not_trusted: distrusted,
    unknown_kept_previous: unknownKeptPrior,
    decided_by_ats: decidedByAts,
    empty_page_off_list: emptyPageOffList,
    decided_by_page_and_list: decidedByList,
    decided_by_second_identity: decidedBySecondIdentity,
    downgraded_by_markup_anomaly: downgradedByMarkupAnomaly,
    decided_by_workday_s22: decidedByWorkdayS22,
    dead_address_only: deadAddressOnly,
    ...(guard ? { workday_shared_host: { ...WORKDAY_SHARED_HOST }, workday_walled: walledClusters } : {}),
  };
  await mkdir(dirname(OUT), { recursive: true });
  await writeFileAtomic(OUT, `${JSON.stringify(liveness, null, 2)}\n`);

  console.log(`\n${counts[LIVE]} live, ${counts[GONE]} gone, ${counts[CLOSED]} closed, ${counts[UNKNOWN]} unknown`);
  console.log(`${decidedByAts} of those were decided by the ATS detail route after the posting page could not.`);
  console.log(`${emptyPageOffList} had an empty page AND are missing from the employer's own complete list; ${decidedByList} of them were read as closed on that (the owners' decision, lib/liveness.mjs OFF_LIST_MEANS_CLOSED).`);
  console.log(`${decidedByWorkdayS22} were decided by Workday's closed-posting code (403 S22).`);
  console.log(`${rowsNotAsked} were not asked at all and keep what they had; ${unknownKeptPrior} unknown answer(s) left a fresh live or dead verdict in place.`);
  if (rowsFailed) console.log(`${rowsFailed} check(s) crashed in our own code, first: ${firstError}`);
  console.log(`${rowsNotReached} were not reached before the time was up; employers left because their server took more than ${SLOW_MS / 1000} s a check: ${JSON.stringify(slow.end())}`);
  console.log(`${deadAddressOnly} of the dead verdicts are about the address only: the job closed, or was renamed and has a new link.`);
  console.log(`dead pages for jobs their hiring system still lists, by employer: ${JSON.stringify(brokenPages)}`);
  console.log(`hosts that refused page after page and were left alone: ${JSON.stringify(refusing.end())}`);
  if (guard) console.log(`Workday shared domain: ${JSON.stringify(WORKDAY_SHARED_HOST)}; clusters that refused, whose other pages were not asked: ${JSON.stringify(walledClusters)}`);
  console.log(`${decidedBySecondIdentity} were decided by the second identity after the first was refused.`);
  console.log(`${downgradedByMarkupAnomaly} were downgraded from the generic length fallback because this `
    + 'employer\'s own history says a live row normally carries declared JobPosting markup and this one did not.');
  if (dead.length) {
    console.log(`\n${dead.length} requisition(s) must not be shown to the candidate. Run scout to rebuild the corpus,`);
    console.log('or node engine/verify-live.mjs --stale after the next run to re-check the rest.');
  }
  return rowsFailed > work.length / 10 ? 1 : 0;
}

if (isEntrypoint(import.meta.url)) runAsCommand(main);

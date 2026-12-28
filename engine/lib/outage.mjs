/**
 * Vendor outages and held bodies (framework robustness plan 94, action 1).
 *
 * The 2026-11-14 pulse ran while Workday answered HTTP 521 for 87 employers. Detail fetches failed, rows were published with
 * the list endpoint's empty body, and from that moment the delivery gate and two suite tests failed on master for a reason no
 * code change caused. Three pure functions, no network and no clock, so the suite proves them with plain arrays:
 *
 *   carryHeldBodies   a row whose detail fetch failed (or was never attempted) keeps the full body the corpus already held for the
 *                     same requisition, marked `body_not_refreshed`, instead of publishing the empty one. The row is still
 *                     counted, by employer, so a stale body is a number in health.json and not a silent substitution.
 *   carryHeldPlaces   the same for the places read with that body, when the employer's list names none, or counts more than this run named.
 *   classifyOutages   when several employers fail with the same error class in one run, that is ONE outage at a host and not N
 *                     employer problems. It is named in health.json with the employers it covers.
 */

import { fullestPlaces, namesNoPlace, officesUnnamed } from './geo.mjs';

/** A body shorter than this is a list teaser or nothing, never a posting (the same floor `bodyCoverageByCompany` uses). */
export const FULL_BODY_CHARS = 200;

/**
 * Carry the previously published body onto rows that are about to ship thinner than what the corpus already holds.
 * Mutates the rows (the scout stage works on its own copies) and returns the counters.
 *
 * Only a row that is thin or flagged (`enrich_failed`) is touched: a row whose fresh read produced a real body keeps it, even if
 * the previous one was longer, because the fresh read is the employer's current text.
 *
 * @param {object[]} rows               this run's rows, after enrichment
 * @param {Map<string,string>} prevBody previous published description by requisition key (full bodies only)
 * @param {(row:object)=>string} keyOf  the one key function the caller already uses
 */
export function carryHeldBodies(rows, prevBody, keyOf, { minChars = FULL_BODY_CHARS } = {}) {
  const by_company = {};
  let carried = 0;
  for (const j of rows ?? []) {
    const prev = prevBody?.get?.(keyOf(j));
    if (!prev || prev.length < minChars) continue;
    const have = String(j.description ?? '').length;
    const thin = have < minChars;
    const flagged = !!j.enrich_failed;
    if (!thin && !flagged) continue;
    if (prev.length <= have) continue;          // nothing better is held
    const err = j.enrich_error ?? null;
    j.description = prev;
    j.body_not_refreshed = true;
    if (err) j.body_not_refreshed_reason = err;
    delete j.enrich_failed; delete j.enrich_error;
    carried++;
    const c = (by_company[j.company_id] ??= { carried: 0, keys: [], sample_error: null });
    c.carried++;
    if (c.keys.length < 25) c.keys.push(keyOf(j));
    if (!c.sample_error && err) c.sample_error = err;
  }
  return { carried, by_company };
}

/**
 * The places an earlier run read on a job's own page, kept when this run could not name them: the employer's list names none ("41 Locations", or
 * nothing), or it counts more offices than this run named. The description had been kept since 2026-11-13 and the places read in the same answer
 * were dropped, so on feed run 51775136720 (2026-12-25) 1,567 jobs shipped with their text and no place, and 32 of her jobs with a known office
 * read "location unclear". A place this run did read is never replaced, unless the earlier read named more of the offices the list counts (a
 * Workday page names the first one only). Mutates the rows. `still_unknown` is what neither run could place at all, `partly_named` what has some
 * of its offices named and not others.
 */
export function carryHeldPlaces(rows, prevPlaces, keyOf) {
  const by_company = {};
  let carried = 0, still_unknown = 0, partly_named = 0;
  for (const j of rows ?? []) {
    if (!officesUnnamed(j.location_raw)) continue;
    const best = fullestPlaces(j.location_raw, prevPlaces?.get?.(keyOf(j)));
    if (best.held) {
      j.location_raw = best.places;
      j.location_resolved = true;          // the commute gate reads the place again (sweep-stages.mjs regateStage)
      j.location_not_refreshed = true;
      carried++;
      by_company[j.company_id] = (by_company[j.company_id] ?? 0) + 1;
    }
    if (namesNoPlace(j.location_raw)) still_unknown++;
    else if (officesUnnamed(j.location_raw)) partly_named++;
  }
  return { carried, still_unknown, partly_named, by_company };
}

/** The error class of one failed employer read: what it has in common with the others that failed the same way. */
export function errorSignature(result) {
  const e = String(result?.error ?? '');
  const http = /HTTP (\d{3})/.exec(e);
  if (http) return `HTTP ${http[1]}`;
  if (/timed? ?out|ETIMEDOUT|aborted/i.test(e)) return 'timeout';
  if (/ECONN|ENOTFOUND|EAI_AGAIN|socket|network|fetch failed/i.test(e)) return 'network';
  if (/sitemap/i.test(e) && /no URL entries|matched none|no sitemap/i.test(e)) return 'sitemap wrong or empty';
  return 'other';
}

/**
 * Group this run's failures by error class and name the classes wide enough to be an outage.
 * "Wide enough" is at least `minEmployers` employers AND at least `minShare` of the employers actually attempted, so one
 * broken board never reads as an outage and a small run is not judged by a single failure.
 * `other` is never an outage: an unclassified failure says nothing about a shared cause.
 */
export function classifyOutages(results, { minEmployers = 5, minShare = 0.1 } = {}) {
  const attempted = (results ?? []).filter(r => !r.skipped).length;
  const failed = (results ?? []).filter(r => !r.ok && !r.skipped);
  const groups = new Map();
  for (const r of failed) {
    const s = errorSignature(r);
    if (!groups.has(s)) groups.set(s, []);
    groups.get(s).push(r.company);
  }
  const outages = [...groups.entries()]
    .filter(([s, ids]) => s !== 'other' && ids.length >= minEmployers && attempted > 0 && ids.length / attempted >= minShare)
    .map(([signature, employers]) => ({
      signature, count: employers.length, share: Number((employers.length / attempted).toFixed(3)),
      employers: employers.slice(0, 120),
    }))
    .sort((a, b) => b.count - a.count);
  return { detected: outages.length > 0, attempted, failed: failed.length, outages };
}

/**
 * Hiring systems that are switched off for everybody, so a failed read says "nobody can read this now" and not "our reader is broken". An entry
 * only labels an employer that FAILED in this run, so it stops applying by itself the day the employer answers, and it never changes what is held.
 *   iCIMS took every customer's career site offline on 2026-12-17 after a possible security incident (its own notice: not back before 2026-12-29).
 *   Public DNS still ends at dist-sdl-prd.cloud.icims.tools with no address. AMD's site runs on iCIMS's career-site product and Rivian's now points
 *   to an "interim" page; both went dark in the same runs, so for those two the cause is likely and not proven.
 *   Gem was listed here from 2026-12-24 and removed on 2026-12-28, when it answered again (feed run 52295013595: all six employers read in the remote and
 *   extended lists; harvest 52300959010: 347 of 358 boards). A 5xx from it is an employer failure again, so a new outage is seen and not excused.
 */
export const KNOWN_OUTAGES = Object.freeze([
  { system: 'iCIMS', since: '2026-12-17', test: r => /\.icims\.com\b/.test(r.error) && errorSignature(r) !== 'other' && !/HTTP 4\d\d/.test(r.error) },
  { system: 'iCIMS', since: '2026-12-17', likely: true, test: r => ['amd', 'rivian'].includes(r.company) },
]);
export function knownOutage({ company = null, ats = null, error = null } = {}) {
  if (!error) return null;
  const hit = KNOWN_OUTAGES.find(o => o.test({ company, ats, error: String(error) }));
  return hit ? { system: hit.system, since: hit.since, ...(hit.likely ? { likely: true } : {}) } : null;
}
export const outageText = o => `${o.likely ? 'probably ' : ''}its hiring system (${o.system}) is offline for everybody since ${o.since}; its jobs are held until it returns`;

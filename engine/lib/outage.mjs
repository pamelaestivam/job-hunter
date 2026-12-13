/**
 * Vendor outages and held bodies (framework robustness plan 94, action 1).
 *
 * The 2026-11-14 pulse ran while Workday answered HTTP 521 for 87 employers. Detail fetches failed, rows were published with
 * the list endpoint's empty body, and from that moment the delivery gate and two suite tests failed on master for a reason no
 * code change caused. Two pure functions, no network and no clock, so the suite proves them with plain arrays:
 *
 *   carryHeldBodies   a row whose detail fetch failed (or was never attempted) keeps the full body the corpus already held for the
 *                     same requisition, marked `body_not_refreshed`, instead of publishing the empty one. The row is still
 *                     counted, by employer, so a stale body is a number in health.json and not a silent substitution.
 *   classifyOutages   when several employers fail with the same error class in one run, that is ONE outage at a host and not N
 *                     employer problems. It is named in health.json with the employers it covers.
 */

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

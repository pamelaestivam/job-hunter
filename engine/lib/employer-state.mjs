/**
 * employer-state.mjs: ONE state per employer, and what each report calls it (WP-0.3, WP-0.4).
 *
 * ## Why this file exists
 *
 * `coverage.mjs` (live, quiet, partial, silent, unreachable, dark, merged) and `census.mjs`
 * (read, quiet, partial, no route, skipped) each re-derived "what is this employer's access
 * state" from `health.json` with their own logic and their own words, and they disagreed on far
 * more than four employers (measured 2026-10-16: servicenow was `partial` in one and `no route`
 * in the other, tesla `unreachable` and `skipped`). A third copy lives in `coverage-audit-data.mjs`
 * and a fourth in `verify-employer.mjs`. `run-state.mjs` already settled one question of this
 * kind ("is it converged"); this file settles the rest, and the two reports now PRINT from it.
 *
 * ## The canonical vocabulary (L1 of the completeness master plan, section 2)
 *
 *   reading         the board answered and was read in full. It may still contribute nothing:
 *                   contribution is a separate number (`scored`), not a separate state.
 *   converged       an incremental read found nothing new; the board is already held in full.
 *   partial         a BUDGET or a CAP cut the read, or a cause was not recorded. Nothing else.
 *   detail_blocked  the list reads, and the requisition pages refuse us (HTTP 4xx/5xx, a robots
 *                   Disallow) or answer without a posting. Counts against L1, with its own
 *                   diagnostic, and is NOT a smaller kind of partial.
 *   empty           answered, was not incremental, and returned nothing at all.
 *   dark            did not answer (or answered an error).
 *   unreachable     no data path (a manual link only). `terminal` says whether it is closed.
 *   merged          its roles arrive under an acquirer's row.
 *   not_attempted   no health record, or skipped this run.
 *
 * Complete for L1 means reading, converged or merged (`COMPLETE_STATES`). A terminal
 * `unreachable` whose reason is a robots Disallow is "closed by the employer": a stated wish,
 * counted separately by the caller, never as reading.
 *
 * ## The mapping to each report's words (so neither report invents a second vocabulary)
 *
 *   state            coverage.mjs status                    census.mjs state
 *   reading          live (scored>0) / silent (scored=0)    read
 *   converged        quiet                                  quiet
 *   partial          partial                                partial
 *   detail_blocked   detail_blocked                         detail blocked
 *   empty            live (rows held) / silent              no route
 *   dark             dark                                   no route
 *   unreachable      unreachable                            skipped
 *   merged           merged                                 (not listed)
 *   not_attempted    not-fetched                            skipped
 *
 * ## The partial predicate (WP-0.4), and why a denominator floor alone would be vacuous
 *
 * One failed page used to mark a whole employer `partial` (servicenow 1 of 1 HTTP 403, uber, kaiser
 * 1 of 5 HTTP 404), and every reason text also carried prefilter statistics that are not causes of
 * anything. The rules now:
 *
 *   - a 404 or 410 on a requisition URL is CLOSED: the employer took the posting down. Not a read
 *     failure, not in the denominator.
 *   - of the pages that should have been readable (read + refused + no-posting + robots-declined),
 *     if AT LEAST HALF failed, the employer is `detail_blocked`, at any sample size. A floor on the
 *     sample ("at least 5 pages before we call it") would let a 100 percent failure on the only
 *     page read as healthy, which is the exact defect this replaces.
 *   - a minority of failures leaves the state `reading` and names the count in `caveat`, because
 *     the unread pages are retried next run and the number is on the row.
 *   - `partial` is reserved for budget, cap and unrecorded causes. Prefilter statistics are
 *     reported (they are the L3 "dropped before fetch" bucket) and are never a reason.
 */

import { isQuietIncremental, QUIET_NOTE } from './run-state.mjs';
import { KNOWN_WHOLE } from './feed.mjs';

export const STATE = Object.freeze({
  READING: 'reading',
  CONVERGED: 'converged',
  PARTIAL: 'partial',
  DETAIL_BLOCKED: 'detail_blocked',
  EMPTY: 'empty',
  DARK: 'dark',
  UNREACHABLE: 'unreachable',
  MERGED: 'merged',
  NOT_ATTEMPTED: 'not_attempted',
});

/** The states that satisfy L1 on their own. Everything else counts against it. */
export const COMPLETE_STATES = new Set([STATE.READING, STATE.CONVERGED, STATE.MERGED]);

/** At or above this share of the readable pages failing, the requisition pages are blocked. */
export const DETAIL_BLOCKED_SHARE = 0.5;

/** Each report's word for each canonical state. The ONLY place these words are chosen. */
export const CENSUS_WORD = Object.freeze({
  [STATE.READING]: 'read',
  [STATE.CONVERGED]: 'quiet',
  [STATE.PARTIAL]: 'partial',
  [STATE.DETAIL_BLOCKED]: 'detail blocked',
  [STATE.EMPTY]: 'no route',
  [STATE.DARK]: 'no route',
  [STATE.UNREACHABLE]: 'skipped',
  [STATE.NOT_ATTEMPTED]: 'skipped',
  [STATE.MERGED]: 'skipped',
});

/** Is a census state a blind spot? `quiet` is healthy: the board is held, nothing changed. */
export const CENSUS_HEALTHY = new Set(['read', 'quiet']);

/**
 * The clauses an adapter writes into `truncated_reason` that describe something other than WHY the
 * read was cut short. Removing them leaves the real causes (a budget, a cap, an unrecorded
 * reason). Exported so the adapter writes exactly what this reads, and the suite can pin both.
 */
export const PREFILTER_CLAUSE = /\d+ URL\(s\) dropped by the slug (?:COMMUTE BOX|commute-box|title) prefilter before any fetch(?: \(e\.g\. [^)]*\))?/g;
export const DETAIL_FAILURE_CLAUSE = /\d+ of \d+ page\(s\) yielded no JobPosting(?: \(.*\))?/g;
export const ROBOTS_CLAUSE = /\d+ requisition page\(s\) declined by robots\.txt, and those stay unread by design/g;

/**
 * The causes in a truncation reason that are neither prefilter statistics nor requisition-page
 * failures, as a list of clauses. Empty means nothing here is a budget, cap or unrecorded cause.
 */
export function partialCauses(reason) {
  if (reason == null || String(reason).trim() === '') return ['truncated read, cause not recorded'];
  const rest = String(reason)
    .replace(DETAIL_FAILURE_CLAUSE, '')
    .replace(PREFILTER_CLAUSE, '')
    .replace(ROBOTS_CLAUSE, '')
    .replace(KNOWN_WHOLE, '')
    .split(';').map(s => s.trim()).filter(Boolean);
  return rest;
}

/**
 * Requisition-page reads for one employer, normalised from whichever shape health.json holds.
 *
 * Structured (`per.detail_reads`, written by the jsonld adapter since WP-0.4) is preferred. A
 * health.json written before it carries the same facts only inside `truncated_reason`; that is
 * parsed here, labelled `source: 'parsed_from_reason'`, and is exact only when every failure is
 * named in the (at most three) samples the old text kept. Returns null when there is nothing to
 * say, which is the common case (non-sitemap employers read no requisition pages).
 */
export function detailReads(per) {
  const d = per?.detail_reads;
  if (d && Number.isFinite(d.read) ) {
    const refused = d.refused ?? 0, unparsed = d.unparsed ?? 0, robots = d.robots_declined ?? 0;
    const examined = d.read + refused + unparsed + robots;
    const failed = refused + unparsed + robots;
    return {
      source: 'structured', read: d.read, closed: d.closed ?? 0, refused, unparsed, robots, failed, examined,
      share: examined ? failed / examined : 0,
      statuses: d.statuses ?? {}, samples: d.samples ?? [], compare: d.compare ?? null,
    };
  }
  const reason = per?.truncated_reason;
  if (!per?.truncated || typeof reason !== 'string') return null;
  const m = /(\d+) of (\d+) page\(s\) yielded no JobPosting(?: \((.*)\))?/.exec(reason);
  const rb = /(\d+) requisition page\(s\) declined by robots\.txt/.exec(reason);
  if (!m && !rb) return null;
  const nFail = m ? Number(m[1]) : 0;
  const nPages = m ? Number(m[2]) : 0;
  const body = m?.[3] ?? '';
  const statuses = {};
  for (const s of body.matchAll(/HTTP (\d{3})/g)) statuses[s[1]] = (statuses[s[1]] ?? 0) + 1;
  // Closed pages are only knowable when the old text named every failure.
  const named = (body.match(/ → /g) ?? []).length;
  const closed = named >= nFail ? (statuses['404'] ?? 0) + (statuses['410'] ?? 0) : 0;
  const refused = Object.entries(statuses).filter(([k]) => k !== '404' && k !== '410').reduce((n, [, v]) => n + v, 0);
  const robots = rb ? Number(rb[1]) : 0;
  const failedReal = Math.max(0, nFail - closed);
  const read = Math.max(0, nPages - nFail);
  const examined = read + failedReal + robots;
  return {
    source: 'parsed_from_reason', read, closed, refused, unparsed: Math.max(0, failedReal - refused), robots,
    failed: failedReal + robots, examined, share: examined ? (failedReal + robots) / examined : 0,
    statuses, samples: [], compare: null,
  };
}

/** What kind of blocking, in the words the diagnostic uses. */
export function blockedKind(d) {
  if (!d) return null;
  const kinds = [];
  if (d.refused) kinds.push('refused');
  if (d.robots) kinds.push('robots');
  if (d.unparsed) kinds.push('no_markup');
  return kinds.length === 1 ? kinds[0] : kinds.join('+');
}

function describeBlocked(d) {
  const st = Object.entries(d.statuses).map(([k, v]) => `HTTP ${k} x${v}`).join(', ');
  const parts = [];
  if (d.refused) parts.push(`${d.refused} refused${st ? ` (${st})` : ''}`);
  if (d.unparsed) parts.push(`${d.unparsed} answered with no JobPosting`);
  if (d.robots) parts.push(`${d.robots} declined by robots.txt`);
  return `${d.failed} of ${d.examined} requisition page(s) could not be read: ${parts.join(', ')}`
    + `${d.closed ? `; ${d.closed} more were closed (404/410) and are not counted` : ''}`
    + `${d.source === 'parsed_from_reason' ? ' [parsed from a pre-WP-0.4 reason text]' : ''}`;
}

/**
 * THE state function. Pure: no I/O, no clock.
 *
 * @param {object}  p.company  the registry row (merged_into, ats, terminal)
 * @param {object}  p.per      the `health.per_company` row, or undefined if there is none
 * @param {number}  p.fetched  rows fetched this run (census passes its own count); defaults to
 *                             `per.count`
 * @returns {{state:string, note:string|null, caveat:string|null, terminal:string|null,
 *            detail:object|null}}
 */
export function employerState({ company = null, per = undefined, fetched = null } = {}) {
  const out = (state, note = null, extra = {}) => ({
    state, note, caveat: null, terminal: company?.terminal ?? null, detail: null, ...extra,
  });

  if (company?.merged_into || company?.ats === 'merged') {
    return out(STATE.MERGED, `merged into \`${company.merged_into ?? 'another row'}\``);
  }
  if (company?.ats === 'manual_search') return out(STATE.UNREACHABLE, 'manual link only');
  if (!per) return out(STATE.NOT_ATTEMPTED, 'no health record from the last run');
  if (per.skipped) return out(STATE.NOT_ATTEMPTED, String(per.skipped));
  if (!per.ok) return out(STATE.DARK, per.error ?? 'feed did not answer');

  const d = detailReads(per);
  if (d && d.examined > 0 && d.share >= DETAIL_BLOCKED_SHARE) {
    return out(STATE.DETAIL_BLOCKED, describeBlocked(d), {
      detail: { kind: blockedKind(d), ...d },
    });
  }

  let caveat = null;
  if (d && d.failed > 0) {
    caveat = `${d.failed} of ${d.examined} requisition page(s) unreadable this run and retried next run`
      + `${d.closed ? `; ${d.closed} closed (404/410)` : ''}`;
  } else if (d && d.closed > 0 && d.read === 0) {
    // Every page this run looked at was closed and none was readable. A few closed pages beside
    // readable ones are routine (kaiser, 1 of 5) and stay silent; a run that read NOTHING while
    // pages died should say so. Three or more already arrive here as a mass-404 truncation.
    caveat = `${d.closed} requisition page(s) closed (404/410) and none could be read this run`;
  }

  if (per.truncated) {
    const causes = partialCauses(per.truncated_reason);
    // Only prefilter statistics and requisition-page failures remain: the read was complete up to
    // those pages, which `caveat` already names. Anything else is a budget, a cap or unrecorded.
    if (causes.length) return out(STATE.PARTIAL, causes.join('; '), { caveat });
  }

  const n = fetched ?? per.count ?? 0;
  if (!n && isQuietIncremental(per)) return out(STATE.CONVERGED, QUIET_NOTE, { caveat });
  // Read whole by the shared sweep with nothing in this area, by a feed that does not say how many postings the board has (run-state.mjs boardCount).
  if (!n && per.feed && per.count === null) return out(STATE.READING, null, { caveat });
  if (!n) return out(STATE.EMPTY, 'the feed answered with nothing', { caveat });
  return out(STATE.READING, null, { caveat });
}

/**
 * Which CODE reads each `health.per_company` diagnostic field, or the plain statement that none
 * does. Written because the programme has repeatedly built diagnostics that answered rows nobody
 * read (cause C3 of the master plan), and "human" is not a consumer anyone can be held to. A
 * field that nothing reads is not forbidden; it is NAMED as one, so deleting it is a decision and
 * not an accident. Checked against the tree on 2026-10-16 by grep, not recalled.
 * `coverage.mjs --diagnostics` lists every field in the committed health.json missing here.
 */
const NO_CODE = 'none in code: read by a person';
export const FIELD_CONSUMERS = Object.freeze({
  ok: 'employerState', company: 'every report', count: 'employerState (fetched), coverage.mjs (n)',
  skipped: 'employerState, coverage.mjs', error: 'employerState',
  incremental: 'employerState (isQuietIncremental), scout readInFullResult',
  read_pages: 'employerState (isQuietIncremental)',
  truncated: 'employerState, scout readInFullResult (expiry, census carry, corpus hold)',
  truncated_reason: 'employerState (partialCauses, and detailReads for pre-WP-0.4 text)',
  detail_reads: 'employerState (detailReads), coverage.mjs detail line',
  prefilter_note: 'none yet beyond a person; coverage.mjs prints the numeric slug_dropped and place_dropped',
  slug_dropped: 'coverage.mjs detail line', place_dropped: 'coverage.mjs detail line',
  board_complete: 'scout expiryInputs and heldCorpus, mergeCensus (board_confirmed), liveness.mjs',
  board_incomplete_why: 'a person: why a published job list could not be used to retire rows (lib/jsonld-feed.mjs)',
  board_withheld: 'scout withholdShrunkBoards (this list closed nothing this run, and why)', board_shrink_confirmed: 'scout withholdShrunkBoards',
  selection: 'verify-employer.mjs (the live board arithmetic); scout health.read_log (never_read_left)',
  missed_pages: 'a person: pages asked that gave no posting; the pages themselves are in read-log.json `misses`',
  board_urls_count: NO_CODE, urls_known: NO_CODE, urls_fetched: NO_CODE, urls_prioritised: NO_CODE,
  sitemaps_read: NO_CODE, ms: NO_CODE,
  sampled_urls: 'probe.mjs (the first request it investigates)', failed_urls: 'probe.mjs (the first request it investigates)',
  robots: NO_CODE, location_scoped: 'scout buildBoxCensus (via scopedHeld)', facet_check: 'scout buildBoxCensus (via scopedHeld)',
  location_facet_available: NO_CODE, location_facet_none: NO_CODE, location_facet_drift: NO_CODE,
  board_reported: 'boards.mjs', unlinkable: NO_CODE, unlinkable_reason: NO_CODE,
  token_health: 'scout needs_investigation (cause and action)', eightfold_route: 'probe.mjs',
  status: NO_CODE, terms: NO_CODE, pages_read: NO_CODE, groups_expanded: NO_CODE,
  groups_skipped_out_of_box: NO_CODE, rows_declared: NO_CODE, groups_without_location: NO_CODE, stopped: NO_CODE,
});

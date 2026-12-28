/**
 * sweep-stages.mjs: the named stages of the scout sweep, one function each (plan 94 action 7).
 *
 * Every stage takes an array of rows plus an explicit `ctx`, and returns `{ rows, dropped, ...outputs }` for the wrapper in
 * lib/stage.mjs, which checks `rows in + added = rows out + dropped` and records one line per stage in health.json under
 * `stages`. A stage that loses a row without a reason throws a StageInvariantError that names it.
 *
 * What a stage may touch is stated in its own comment, and only what it is handed: the rows (mutated in place where the old
 * code did so), the run's funnel and census (passed in), and the health fields it returns as `health`. The caller applies that
 * object to the run's health record with Object.assign at the same point the old inline code assigned each key, so the key
 * order of health.json is exactly what it was. Helpers that live in scout.mjs (the title predicate, markTitleHidden and so on)
 * are passed in through ctx rather than imported, because scout.mjs is an entrypoint with side effects at import.
 *
 * Nothing here reads a clock, the network or a file, except where a stage's comment says so.
 */

import { rowVerdict } from './liveness.mjs';
import { fullestPlaces, namesNoPlace, officeCount } from './geo.mjs';
import { carryHeldPlaces } from './outage.mjs';
import { familyOf } from './politeness.mjs';
import { workdayHandleFromLink } from './workday-pages.mjs';
import { NOT_FILLED } from './career-site-bodies.mjs';

/** The stage map. Kept as data so a test and the doc comment in scout.mjs cannot drift apart. */
export const STAGE_MAP = [
  { name: 'title_filter', status: 'extracted' },
  { name: 'location_gate', status: 'extracted' },
  { name: 'enrich', status: 'extracted' },
  { name: 'regate', status: 'extracted' },
  { name: 'held_corpus', status: 'extracted' },
  { name: 'liveness_drop', status: 'extracted' },
  { name: 'score', status: 'extracted' },
  { name: 'band', status: 'extracted' },
  { name: 'pulse_merge', status: 'extracted' },
  { name: 'payload_rows', status: 'extracted' },
];

/**
 * STAGE 2: the title prefilter, plus the two diagnostics that read what it dropped (test-sandbox boards, boards cut entirely).
 *
 * In: every posting fetched. Out: the postings whose title a track recognises, or whose body states a language requirement
 * a language-gated track names (`language_admitted`). Dropped: the rest, under one reason.
 * Touches: funnel (`title_passed`), census (`title_hidden`, through ctx.markTitleHidden).
 * Health keys, in the order the old inline code wrote them: language_admitted, title_filtered_out, title_filtered_distinct,
 * title_filtered_sample, title_filtered_by_company, suspected_fixture_boards, boards_entirely_title_filtered.
 */
/**
 * THE one admission rule of the title gate, shared by the sweep (titleFilterStage below) and every test that asks "would the sweep
 * keep this row". A title a track recognises passes. A title NO track recognises is admitted when the body states a language
 * requirement a language-gated track names (the Portuguese ruling, 2026-11-03). A title carrying a hard-drop word (engineer, architect,
 * attorney, ...) is NEVER admitted by a language requirement: The coach's ruling, 2026-12-11 ("To the question, no"), after three published
 * seats came in that way (a Salesforce Success Architect, an Instructure L1 Support Engineer, a Lilt AI Benchmark Engineer).
 * Returns { admitted, by: 'title' | 'language' | null, languages, reason }.
 * `explainTitle` is required (scout.mjs explainTitle): the rule needs the REASON a title failed, not only that it failed.
 */
export function titleGateAdmits(j, { profile, explainTitle, languageAdmits }) {
  if (typeof explainTitle !== 'function') throw new Error('titleGateAdmits needs explainTitle: the reason a title failed decides whether a language may admit it');
  const e = explainTitle(j.title, profile);
  if (e.passes) return { admitted: true, by: 'title', languages: [], reason: e.reason };
  if (e.reason === 'hard-title-drop') return { admitted: false, by: null, languages: [], reason: e.reason };
  const ids = languageAdmits(profile, j.title, j.description);
  if (ids.length) return { admitted: true, by: 'language', languages: ids, reason: e.reason };
  return { admitted: false, by: null, languages: [], reason: e.reason };
}

export function titleFilterStage(all, {
  profile, explainTitle, languageAdmits, jobKey, funnel, census, markTitleHidden, testFixtureTitle, log = console.error,
}) {
  const languageAdmitted = [];
  const admitted = (j) => {
    const v = titleGateAdmits(j, { profile, explainTitle, languageAdmits });
    if (v.by === 'language') languageAdmitted.push({ key: jobKey(j), company_id: j.company_id, title: j.title, languages: v.languages });
    return v.admitted;
  };
  const titled = all.filter(admitted);
  for (const j of titled) funnel.bump(j.company_id, 'title_passed');
  // The complement is taken by object, not by key: distinct requisitions can share a key (see key_collisions in scout.mjs).
  const titledSet = new Set(titled);
  const droppedTitles = all.filter(j => !titledSet.has(j));
  const health = {};
  health.language_admitted = {
    count: languageAdmitted.length,
    by_company: Object.fromEntries(Object.entries(languageAdmitted.reduce((m, x) => ((m[x.company_id] = (m[x.company_id] ?? 0) + 1), m), {}))),
    sample: languageAdmitted.slice(0, 12).map(x => `${x.company_id} | ${x.title}`),
    note: 'seats whose title no track recognises but whose body states a language requirement a language-gated track names',
  };
  health.title_filtered_out = droppedTitles.length;
  markTitleHidden(census, droppedTitles);
  // A STRIDE sample across the sorted set, not its alphabetical head. See the note in scout.mjs history: `.sort().slice(0,40)`
  // showed only titles beginning with a digit or the letter A, so a vocabulary gap past "AI Product Designer" was never observable.
  const distinctDropped = [...new Set(droppedTitles.map(j => j.title))].sort();
  const stride = Math.max(1, Math.ceil(distinctDropped.length / 40));
  health.title_filtered_distinct = distinctDropped.length;
  health.title_filtered_sample = distinctDropped.filter((_, i) => i % stride === 0).slice(0, 40);

  // The same sample PER COMPANY, because the global one cannot answer the question that actually gets asked of it: whether one
  // employer's whole board is being cut (LinkedIn: 53 fetched, none passed, registry said confidence high).
  const droppedByCompany = {};
  for (const j of droppedTitles) {
    const seen = (droppedByCompany[j.company_id] ??= { count: 0, titles: [] });
    seen.count++;
    if (seen.titles.length < 12 && !seen.titles.includes(j.title)) seen.titles.push(j.title);
  }
  health.title_filtered_by_company = droppedByCompany;

  // A board made of TEST FIXTURES is not a board, and it is worse than a dark one (LinkedIn's Easy Apply sandbox answered every run
  // with 53 healthy-looking postings). So the shape gets its own check.
  // Read from the titles the gate dropped, because a fixture never matches a client's tracks. A gate that admits every title (the
  // shared feed, title_gate "all") drops none, so there the check reads every fetched title instead, or a sandbox would flow in.
  let fixtureBasis = droppedByCompany;
  if (profile?.title_gate === 'all') {
    fixtureBasis = {};
    for (const j of all) {
      const seen = (fixtureBasis[j.company_id] ??= { count: 0, titles: [] });
      seen.count++;
      if (seen.titles.length < 12 && !seen.titles.includes(j.title)) seen.titles.push(j.title);
    }
  }
  const fixtureBoards = [];
  for (const [id, d] of Object.entries(fixtureBasis)) {
    if (d.count < 10 || !d.titles.length) continue;
    const fixtures = d.titles.filter(t => testFixtureTitle.test(String(t)));
    if (fixtures.length / d.titles.length < 0.5) continue;
    fixtureBoards.push({ id, count: d.count, fixture_ratio: Number((fixtures.length / d.titles.length).toFixed(2)), sample: fixtures.slice(0, 5) });
    log(`▸ ${id}: this board looks like a TEST SANDBOX, not a careers board. `
      + `${fixtures.length} of ${d.titles.length} sampled titles are fixtures: ${fixtures.slice(0, 4).join(' | ')}. `
      + 'Verify the token before trusting any coverage number that counts this employer.');
  }
  health.suspected_fixture_boards = fixtureBoards;

  const allCut = Object.entries(droppedByCompany)
    .filter(([id, d]) => d.count >= 20 && !titled.some(j => j.company_id === id));
  for (const [id, d] of allCut) {
    log(`▸ ${id}: ${d.count} postings read, NOT ONE passed the title filter. `
      + `Either the candidate has no lane there, or this is the wrong board. Saw: ${d.titles.slice(0, 5).join(' | ')}`);
  }
  health.boards_entirely_title_filtered = allCut.map(([id, d]) => ({ id, count: d.count, sample: d.titles.slice(0, 5) }));

  return { rows: titled, dropped: { title_not_in_any_track: droppedTitles.length }, droppedRows: droppedTitles, health };
}

/**
 * STAGE 3: the commute-box gate, applied to the title survivors.
 *
 * In: title survivors. Out: the rows whose location is inside the box or could not be resolved either way (`ambiguous` is KEPT, not
 * dropped: the re-gate after enrichment settles it). Dropped: rows whose location is positively out of box.
 * Touches: each row's `geo` (set in place, reusing the one the census computed at stage 1c when present), funnel (`in_box`,
 * `ambiguous`, `out_of_box`). Health keys in order: in_box, out_of_box, ambiguous, out_of_box_places.
 * Also returns `counts` ({inBox, outBox, ambig}) for the run log line.
 */
export function locationGateStage(titled, { funnel, classifyLocation, VERDICT }) {
  let inBox = 0, outBox = 0, ambig = 0;
  const gated = [];
  // WHICH places the box gate rejected, per employer, and not just how many (2026-08-26: a Snorkel conclusion was drawn from a count nobody could check).
  const outOfBoxPlaces = {};
  for (const j of titled) {
    // Already computed by the census at stage 1c, on every fetched row rather than only these.
    const geo = j.geo ?? classifyLocation(j.location_raw);
    j.geo = geo;
    if (geo.verdict === VERDICT.IN_BOX) { inBox++; funnel.bump(j.company_id, 'in_box'); gated.push(j); }
    else if (geo.verdict === VERDICT.AMBIGUOUS) { ambig++; funnel.bump(j.company_id, 'ambiguous'); gated.push(j); }
    else {
      outBox++;
      funnel.bump(j.company_id, 'out_of_box');
      const seen = (outOfBoxPlaces[j.company_id] ??= new Set());
      // The employer's OWN location string, not our classification of it.
      if (seen.size < 8) for (const p of [j.location_raw].flat().filter(Boolean)) seen.add(String(p).slice(0, 60));
    }
  }
  const health = {};
  health.in_box = inBox;
  health.out_of_box = outBox;   // every titled job lands in exactly one of the three
  health.ambiguous = ambig;
  health.out_of_box_places = Object.fromEntries(
    Object.entries(outOfBoxPlaces).map(([id, set]) => [id, [...set]]));
  return { rows: gated, dropped: { out_of_box: outBox }, health, counts: { inBox, outBox, ambig } };
}

/**
 * STAGE 4: description enrichment for the survivors (one detail request per role, bounded by two time budgets).
 *
 * In: the gated rows. Out: the SAME rows, mutated in place (`description`, `enrich_failed`, `location_raw`, `location_resolved`...);
 * enrichment drops nothing, a role that misses its detail fetch ships on the list endpoint's text or its previous body.
 * Touches: the rows, the per-employer breaker, and the network through ctx.enrichJob. Reads previousRun for held bodies and pulse keys.
 * Health keys, in the order the old inline code wrote them: body_not_refreshed, [body_not_refreshed_by_company], [places_not_refreshed], [enrich_throttled],
 * [pulse_enrich_skipped_carried], [enrich_budget_spent], body_coverage_by_company, [bodyless_employers],
 * [pulse_enrich_failed_on_carried], [enrich_failed_by_company], with [career_site_bodies] and [spaced_refill] first when the pass ran. Bracketed keys are written only when their condition holds.
 */
/** Server errors or time-outs in a row that stop a slow-refill lane (a 429, a refusal or a challenge stops it at once). */
export const LANE_STOP_ERRORS = 3;

export async function enrichStage(gated, {
  byId, previousRun, extraBodies = null, extraPlaces = null, PULSE, CONCURRENCY, ENRICH_BUDGET_MS, ENRICH_RETRY_BUDGET_MS, ENRICH_PER_COMPANY,
  enrichJob, jobKey, pool, interleaveByCompany, makeCompanyLimiter, noteEnrichTiming, slowestEnrichers,
  bodyCoverageByCompany, enrichFailuresByCompany, createEnrichBreaker, carryHeldBodies, log = console.error,
  RETRY_GAP_MS = 8000, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)),
  SPACED_REFILL_MS = 0, SPACED_REFILL_END_AT = Infinity, setPaceDeadline = null, setSharedOnly = null,
  careerSiteFor = null, applyDetail = null, enrichWouldFetch = () => true, lastCompanies = new Set(),
}) {
  const health = {};
  const enrichStarted = Date.now();
  let enrichSkipped = 0;
  const prevBodyByKey = new Map((previousRun.jobs ?? []).filter(r => (r.description ?? '').length >= 200).map(r => [r.key, r.description]));
  // The shared sweep also carries the bodies its own previous FEED held (2026-12-13): its jobs.json keeps only the rows its
  // neutral profile banded, so without this every other posting's description was read again from scratch, or not at all.
  for (const [k, d] of extraBodies ?? []) if (!prevBodyByKey.has(k) && String(d ?? '').length >= 200) prevBodyByKey.set(k, d);
  // And the places read with those bodies, for a job whose employer's list names none ("41 Locations"), or whose page named the first office
  // only: see lib/outage.mjs carryHeldPlaces.
  const prevPlaceByKey = new Map((previousRun.jobs ?? []).filter(r => !namesNoPlace(r.location)).map(r => [r.key, r.location]));
  for (const [k, l] of extraPlaces ?? []) if (!prevPlaceByKey.has(k) && !namesNoPlace(l)) prevPlaceByKey.set(k, l);
  const enrichTiming = {};
  const companyLimit = makeCompanyLimiter(ENRICH_PER_COMPANY);
  /**
   * A PULSE keeps the previously published row for every key the corpus already holds and discards the fresh
   * one (6a), so fetching a detail page for those keys buys nothing and, for Apple, meant hundreds of requests
   * per pulse to keep about five (2026-11-05: 115 refused with HTTP 436 in one run). A pulse enriches only the
   * keys it can publish. Counted on both sides: skipped here, and `pulse_enrich_failed_on_carried` below must
   * therefore be zero; a non-zero value means a carried key was fetched after all.
   */
  const pulseCarried = PULSE ? new Set((previousRun.jobs ?? []).map(j => j.key)) : null;
  let pulseEnrichSkipped = 0;
  const breaker = createEnrichBreaker();
  /**
   * Rows that have NO description from any earlier run are asked for first (2026-12-24). Every row is fetched again each run, and a row
   * that already has a body keeps it if this run cannot read the page (carryHeldBodies), so when time or an employer's patience runs out
   * it must run out on those, not on a row that would otherwise ship with nothing. Measured on feed run 51629748902: 18 of her rows sat
   * in the Bay Area feed with no description, six of them NVIDIA, PayPal and Qualcomm rows refused in a burst. Order only: every row is
   * still asked for, and within each group the order is the one the caller gave.
   */
  const needsBody = j => !prevBodyByKey.has(jobKey(j)) && String(j.description ?? '').length < 200;
  const bestPlaces = j => fullestPlaces(j.location_raw, prevPlaceByKey.get(jobKey(j)));
  const needsPlace = j => !bestPlaces(j).settled;
  const bodilessFirst = rows => [...rows.filter(needsBody), ...rows.filter(j => !needsBody(j) && needsPlace(j)), ...rows.filter(j => !needsBody(j) && !needsPlace(j))];
  { const n = gated.filter(needsBody).length; if (n) log(`▸ enrichment: ${n} of ${gated.length} role(s) with no description from any earlier run are asked for first`); }
  // Rows of the employers in `lastCompanies` (remote-only ones, asked for another job of the shared feed) never take the time of this job's own rows.
  const isLast = j => lastCompanies.has(j.company_id);
  const ownFirst = rows => [...interleaveByCompany(rows.filter(j => !isLast(j))), ...interleaveByCompany(rows.filter(isLast))];
  await pool(ownFirst(bodilessFirst(gated)), CONCURRENCY, (j) => companyLimit(j.company_id, async () => {
    if (Date.now() - enrichStarted > ENRICH_BUDGET_MS) {
      enrichSkipped++;
      // The budget ran out before this role's detail page was asked for; carryHeldBodies below keeps its previous body. A role with none from
      // any run says so on the row (2026-12-25): it shipped with an empty description and no reason, which reads as a thin posting.
      if (needsBody(j) && enrichWouldFetch(byId[j.company_id], j)) { j.enrich_failed = true; j.enrich_error ??= 'not asked: the time this run gives to descriptions was spent before its turn'; }
      return null;
    }
    if (pulseCarried?.has(jobKey(j))) { pulseEnrichSkipped++; return null; }
    if (breaker.isPaused(j.company_id)) {
      // The employer has just refused three in a row: do not ask again now, and do not sit on a worker slot the
      // other employers need. Flagged honestly in case the end-of-stage pass never reaches it, retried there.
      j.enrich_failed = true; j.enrich_error = 'detail fetch deferred: employer throttled (HTTP 436 class)';
      breaker.defer(j.company_id, j);
      return null;
    }
    const t0 = Date.now();
    const out = await enrichJob(byId[j.company_id], j);
    noteEnrichTiming(enrichTiming, j.company_id, Date.now() - t0);
    breaker.record(j.company_id, j);
    return out;
  }));
  /**
   * Second chance for the rows an employer refused with a throttle status, once the pause has passed. One
   * try per row, in order, and an employer that refuses a retry again is left alone: hammering it is how a
   * block window got longer than it needed to be. Bounded by its own budget so it can never cost the run.
   */
  // Bodiless rows first, interleaved across employers, and one employer is asked again no sooner than RETRY_GAP_MS after its last retry
  // (the owners' 8 seconds per host): the retry follows a refusal, so asking at full speed is how it is refused again.
  const retryStarted = now();
  const lastRetryAt = new Map();
  for (const j of ownFirst(bodilessFirst(breaker.retryList()))) {
    if (now() - retryStarted > ENRICH_RETRY_BUDGET_MS || breaker.gaveUp(j.company_id)) continue;
    await breaker.waitClear(j.company_id);
    const wait = (lastRetryAt.get(j.company_id) ?? -Infinity) + RETRY_GAP_MS - now();
    if (wait > 0) await sleep(wait);
    if (now() - retryStarted > ENRICH_RETRY_BUDGET_MS) continue;   // the waits above can spend the budget too
    lastRetryAt.set(j.company_id, now());
    delete j.enrich_failed; delete j.enrich_error;
    await enrichJob(byId[j.company_id], j);
    breaker.settle(j.company_id, j, !j.enrich_failed);
  }
  /**
   * SPACED REFILL (2026-12-25, measured on feed run 51669189947): on Workday's shared domain a request inside the host's 8 s gap is not
   * sent (politeness.mjs, 'spacing'), and the pool above asks hundreds of rows a second, so 2035 of the Bay Area feed's 2208 rows without
   * a description had never been ASKED: no answer, no refusal. Here the rows that have no body from any run and were spaced out are
   * asked again, one lane after another in order, with the scheduler given a deadline so each WAITS its turn (still one request per
   * gap on that host; a refusal still stops the lane). Bounded by SPACED_REFILL_MS; bodies carry to the next run, so the backlog
   * clears over runs. Counted in health.spaced_refill (wanted, asked, filled, still_empty, out_of_time).
   */
  const SPACED = /\b(\S+) spaced \(one request per gap on that host\), not sent/;
  /**
   * And the rows never asked because the employer's OWN Workday cluster refused earlier in the run (2026-12-25, feed run 51694873369:
   * 37 of the 54 of her rows the feed held with no description said "workday:wdN refused earlier (run_stop), not asked again"; only 13
   * were spaced out). They are asked on Workday's shared domain only (shared-only mode below), never on the cluster that refused, one
   * request per gap, the same as the spaced rows. A refusal by the shared domain itself ("workday:wdN:site refused") is not matched.
   * The reason in brackets is the cluster's state: a refusal (run_stop, tenant_refused, cooldown) or the lane's own time running out
   * (time_budget). Either way the row was never asked, hence the counter's name (review 2026-12-25).
   */
  const CLUSTER_REFUSED = /\bworkday:(wd\d+) refused earlier \([a-z_]+\), not asked again/;
  const refillLane = j => {
    const e = j.enrich_error ?? '';
    const sp = SPACED.exec(e);
    if (sp) return sp[1];
    const cr = CLUSTER_REFUSED.exec(e);
    return cr ? `workday:${cr[1]}:site` : null;
  };
  const answersNow = j => !breaker.gaveUp(j.company_id) && !breaker.isPaused(j.company_id);
  const refillCandidates = gated.filter(j => refillLane(j) && needsBody(j));
  const spacedRows = refillCandidates.filter(answersNow);
  const refillBreakerExcluded = refillCandidates.length - spacedRows.length;
  /**
   * AND THE ROWS WITH A DESCRIPTION BUT NO PLACE (2026-12-25): kept text, and a list that says "41 Locations" or nothing. 1,567 of them on feed
   * run 51775136720, 525 at Accenture alone, each shown as "location unclear" to every client. Only the job's own page names the offices, so they
   * are asked for after every row without a description, on the same lanes and in the same time; once read, carryHeldPlaces keeps the answer.
   * AND, LAST, THE ROWS WITH SOME OF THEIR OFFICES NAMED (same day, run 51846420357): where the employer's own Workday address answers, the page was
   * read and named the first office of "3 Locations", and 67 jobs Capital One offers in San Jose or Santa Clara read as New York or McLean. Only
   * the detail route names them all. Nothing refused those rows, so their lane comes from the employer's own host and not from an error.
   * The lane is taken here, before any read changes what a row says of itself.
   */
  const placeLane = j => {
    const c = byId[j.company_id], family = c?.ats === 'workday' && c.host && !j.second_board ? familyOf(c.host) : '';
    return family.startsWith('workday:') ? (family.endsWith(':site') ? family : `${family}:site`) : null;
  };
  const laneRows = new Map();
  for (const j of gated) {
    const lane = refillLane(j) ?? (!needsBody(j) && needsPlace(j) ? placeLane(j) : null);
    if (!lane || !answersNow(j) || !(needsBody(j) || needsPlace(j))) continue;
    if (!laneRows.has(lane)) laneRows.set(lane, []);
    laneRows.get(lane).push(j);
  }
  /**
   * THE EMPLOYER'S OWN CAREERS SITE, BESIDE THE WORKDAY LANES (2026-12-25, lib/career-site-bodies.mjs). On feed run 51775136720 one Workday
   * lane was asked for 1,224 descriptions and had time for 300, while HPE, Cisco, Abbott and Palo Alto Networks (605 of the 1,232 postings
   * without one) publish the same text on sites of their own, each on another host. A row whose requisition has a page there is read there, one
   * request per gap per host, at the same time as the Workday lanes; a row that has no page, or whose page did not give its text, stays with
   * (or goes back to) its Workday lane. Any row without a body at such an employer is a candidate, whatever refused it on Workday.
   */
  const siteRows = new Map();
  if (SPACED_REFILL_MS > 0 && careerSiteFor && applyDetail) for (const j of gated) {
    if (j.second_board || !needsBody(j)) continue;   // a row read FROM the careers site already had its page read
    if (!siteRows.has(j.company_id)) siteRows.set(j.company_id, { reader: careerSiteFor(byId[j.company_id]), rows: [] });
    if (siteRows.get(j.company_id).reader) siteRows.get(j.company_id).rows.push(j);
  }
  for (const [id, s] of siteRows) if (!s.reader) siteRows.delete(id);
  if (SPACED_REFILL_MS > 0 && setPaceDeadline && (laneRows.size || siteRows.size)) {
    // The end is an absolute time the caller computed (the job's limit less time to publish), taken here when the pass STARTS, so the
    // main pass and the retry above cannot push it past that end (review 2026-12-25).
    const deadline = Math.min(now() + SPACED_REFILL_MS, SPACED_REFILL_END_AT);
    const report = { wanted: 0, asked: 0, filled: 0, still_empty: 0, out_of_time: 0, lanes: {},
      from_spaced: spacedRows.filter(j => SPACED.test(j.enrich_error ?? '')).length,
      from_cluster_not_asked: spacedRows.filter(j => !SPACED.test(j.enrich_error ?? '')).length,
      breaker_excluded: refillBreakerExcluded,
      places: { wanted: 0, asked: 0, filled: 0, still_empty: 0, out_of_time: 0, lanes: {} } };
    const sites = {};
    if (deadline - now() < 10_000) {
      report.wanted = report.out_of_time = spacedRows.length; report.skipped = 'no time left before the job must publish';
      report.places.wanted = report.places.out_of_time = [...laneRows.values()].flat().filter(j => !needsBody(j)).length;
      for (const [id, s] of siteRows) sites[id] = { ...s.reader.report, wanted: s.rows.length, out_of_time: s.rows.length };
    }
    else {
      const stopped = new Map(), askedHere = new Set(), errorsInARow = new Map();
      /**
       * Ask one Workday lane for these rows, in order. `needs` says what a row still lacks and `book` is where it is counted (descriptions in the
       * report itself, places beside them). A lane that stopped, because nothing was sent or the host refused, stays stopped for both.
       */
      const askLane = async (lane, list, needs, book) => {
        if (!list.length) return;
        const r = book.lanes[lane] ??= { wanted: 0, asked: 0, filled: 0, out_of_time: 0, stopped: stopped.get(lane) ?? null };
        const count = (k, n = 1) => { book[k] += n; if (k in r) r[k] += n; };
        const stop = why => { stopped.set(lane, why); r.stopped = why; };
        count('wanted', list.length);
        for (const j of interleaveByCompany(list)) {
          // What a stopped lane did not reach is left for the next run, still marked as spaced out.
          if (stopped.has(lane) || now() >= deadline) { count('out_of_time'); continue; }
          const before = { enrich_failed: j.enrich_failed, enrich_error: j.enrich_error }, hadBody = !needsBody(j);
          delete j.enrich_failed; delete j.enrich_error;
          askedHere.add(j);
          await enrichJob(byId[j.company_id], j, { wantPlaces: needsPlace(j) });
          if (!needs(j)) { errorsInARow.set(lane, 0); count('asked'); count('filled'); continue; }
          const said = j.enrich_error ?? '', unsent = /not sent/.test(said);
          // Nothing was sent (time budget, or the shared host refused earlier), or the row has its description and only its offices were asked for:
          // it goes back exactly as it was, so a question about places never marks a good description as failed.
          if (unsent || hadBody) for (const [k, v] of Object.entries(before)) { if (v === undefined) delete j[k]; else j[k] = v; }
          if (unsent) { count('out_of_time'); stop('not sent'); continue; }
          count('asked'); count('still_empty');
          // A host that says "stop" is not asked again. One server error or time-out is one page's trouble, not the host's answer: the lane stops
          // only when several come in a row (2026-12-26: one HTTP 504 left 199 of 436 rows of a lane unasked).
          if (/HTTP 429|refus|challenge/i.test(said)) stop(said.slice(0, 120));
          else if (/HTTP 5\d\d|timed? ?out/i.test(said)) {
            const n = (errorsInARow.get(lane) ?? 0) + 1;
            errorsInARow.set(lane, n); r.server_errors = (r.server_errors ?? 0) + 1; book.server_errors = (book.server_errors ?? 0) + 1;
            if (n >= LANE_STOP_ERRORS) stop(`${n} in a row, last: ${said}`.slice(0, 120));
          } else errorsInARow.set(lane, 0);
        }
      };
      setPaceDeadline(deadline); setSharedOnly?.(true);
      try {
        // A careers site that breaks our reader costs its own rows a turn, never the run: the error is recorded and they stay with Workday.
        const failed = (id, s, e) => {
          const r = s.reader.report, counted = ['filled', 'no_page', 'list_unread', ...NOT_FILLED].reduce((n, k) => n + (r[k] ?? 0), 0);
          sites[id] = { ...r, wanted: s.rows.length, reader_failed: s.rows.length - counted, error: String(e?.message ?? e).slice(0, 200) }; log(`▸ ${id}: its careers site could not be read for descriptions: ${sites[id].error}`); };
        const onSite = new Set();   // rows with a page on their employer's site, known once that site's list is read
        const siteOpen = new Map([...siteRows].map(([id, s]) => [id, (async () => {
          try { const { matched } = await s.reader.open(s.rows); for (const m of matched) onSite.add(m.j); return matched; } catch (e) { failed(id, s, e); return null; }
        })()]));
        const siteDone = new Map([...siteRows].map(([id, s]) => [id, siteOpen.get(id).then(async (matched) => {
          if (!matched) return;
          try {
            await s.reader.readAll(matched, (j, out) => { delete j.enrich_failed; delete j.enrich_error; applyDetail(byId[j.company_id], j, out); });
            sites[id] = s.reader.report;
          } catch (e) { failed(id, s, e); }
        })]));
        const sitesDone = Promise.all(siteDone.values());
        // The lanes run at the same time, each through its own lists: no description at an employer with no careers site, then what a site does
        // not list, then what a site listed and did not give, then the places. No lane waits for another's list to end, and a lane waits only
        // for the careers sites that hold its own rows (review 2026-12-25: every lane waited for every site before its first request).
        await Promise.all([sitesDone, ...[...laneRows].map(async ([lane, all]) => {
          const rows = all.filter(j => !isLast(j)), later = all.filter(isLast);
          const mine = [...new Set(rows.map(j => j.company_id))].filter(id => siteRows.has(id));
          await askLane(lane, rows.filter(j => needsBody(j) && !siteRows.has(j.company_id)), needsBody, report);
          await Promise.all(mine.map(id => siteOpen.get(id)));
          await askLane(lane, rows.filter(j => needsBody(j) && siteRows.has(j.company_id) && !onSite.has(j)), needsBody, report);
          await Promise.all([...new Set(rows.filter(j => onSite.has(j)).map(j => j.company_id))].map(id => siteDone.get(id)));
          await askLane(lane, rows.filter(j => needsBody(j) && onSite.has(j)), needsBody, report);
          // No office known, then one (what a page names), then several. Taken before any of them is asked, because an answer moves a row.
          const known = new Map(rows.filter(j => !needsBody(j) && needsPlace(j) && !askedHere.has(j)).map(j => [j, Math.min(2, officeCount(bestPlaces(j).places).named)]));
          for (const n of [0, 1, 2]) await askLane(lane, [...known].filter(([, k]) => k === n).map(([j]) => j), needsPlace, report.places);
          const placesLater = later.filter(j => !needsBody(j));
          await askLane(lane, later.filter(needsBody), needsBody, report);
          await askLane(lane, placesLater, needsPlace, report.places);
        })]);
      } finally { setPaceDeadline(null); setSharedOnly?.(false); }
    }
    if (Object.keys(sites).length) {
      const sum = k => Object.values(sites).reduce((n, r) => n + (r[k] ?? 0), 0);
      health.career_site_bodies = { wanted: sum('wanted'), matched: sum('matched_by_number') + sum('matched_by_title'), pages_asked: sum('pages_asked'), filled: sum('filled'), out_of_time: sum('out_of_time'), sites };
      log(`▸ careers sites: ${sum('filled')} of ${sum('wanted')} role(s) with no description got one from the employer's own site (${Object.entries(sites).map(([id, r]) => `${id} ${r.filled} of ${r.wanted}`).join(', ')})`);
    }
    health.spaced_refill = report;
    log(`▸ spaced refill: ${report.filled} of ${report.wanted} role(s) with no description got one (${report.asked} asked, ${report.out_of_time} left for the next run)`);
    if (report.places.wanted) log(`▸ spaced refill: ${report.places.filled} of ${report.places.wanted} role(s) with offices not named, or not all, got them (${report.places.asked} asked, ${report.places.out_of_time} left for the next run)`);
  }

  /**
   * A role whose detail fetch failed, was deferred or was never attempted (budget) ships with the list endpoint's teaser or nothing.
   * The corpus already holds a real body for the same requisition from an earlier run, and that is better than an empty one
   * (2026-11-13: NVIDIA rows blanked by a Workday outage turned gate 4 red on master for every branch). It is carried, marked
   * `body_not_refreshed`, and counted by employer. Runs BEFORE enrichFailuresByCompany, so a carried row is no longer flagged as a
   * teaser (the gate's own contradiction check would otherwise call it a flag set on a successful read).
   */
  const heldBodies = carryHeldBodies(gated, prevBodyByKey, jobKey);
  health.body_not_refreshed = heldBodies.carried;
  if (heldBodies.carried) {
    health.body_not_refreshed_by_company = heldBodies.by_company;
    log(`▸ ${heldBodies.carried} role(s) kept their previous full body because this run could not read the detail page`);
  }
  const heldPlaces = carryHeldPlaces(gated, prevPlaceByKey, jobKey);
  if (heldPlaces.carried || heldPlaces.still_unknown || heldPlaces.partly_named) {
    health.places_not_refreshed = heldPlaces;
    log(`▸ ${heldPlaces.carried} role(s) kept the places an earlier run read, because the employer's list names none or not all; ${heldPlaces.still_unknown} still have no place, ${heldPlaces.partly_named} have offices nobody named`);
  }
  const softReport = breaker.softReport?.() ?? {};
  if (Object.keys(softReport).length) log(`▸ detail pages refused with 403 by a route that answered this run, retried once: ${Object.entries(softReport).map(([id, c]) => `${id} ${c.recovered} of ${c.refused} recovered, ${c.still_failed} refused again, ${c.not_retried} not retried`).join('; ')}`);
  const breakerReport = breaker.report();
  if (Object.keys(breakerReport).length) health.enrich_throttled = breakerReport;
  if (pulseCarried) {
    health.pulse_enrich_skipped_carried = pulseEnrichSkipped;
    log(`▸ pulse enrichment: ${pulseEnrichSkipped} carried role(s) not re-fetched, ${gated.length - pulseEnrichSkipped - enrichSkipped} read (new keys only)`);
  }
  if (enrichSkipped) {
    health.enrich_budget_spent = {
      skipped: enrichSkipped, of: gated.length,
      note: `${enrichSkipped} of ${gated.length} role(s) ship without a fetched description because `
        + `the ${Math.round(ENRICH_BUDGET_MS / 60000)}min enrichment budget was spent. They are `
        + 'scored on the list endpoint\'s own text, so they score LOW rather than being dropped. '
        + 'Raise --enrich-budget-ms, or read why the fetch left so little of the run.',
    };
    // WHO spent it: a budget that runs out names the employers whose detail fetches took the time, so the next round starts from a number.
    health.enrich_budget_spent.slowest = slowestEnrichers(enrichTiming);
    health.enrich_budget_spent.body_carried_from_previous_run = heldBodies.carried;
    log(`▸ enrichment budget spent: ${enrichSkipped} of ${gated.length} role(s) ship `
      + 'without a fetched description (scored on less, never dropped)');
  }

  /* Body coverage, which is a different question from whether a fetch failed. See
   * bodyCoverageByCompany: an adapter that declares completeDescriptions never attempts a fetch,
   * so it can never record a failure, and every one of its roles can be scored on an empty body
   * while this file reports a clean run. */
  const bodyCoverage = bodyCoverageByCompany(gated);
  health.body_coverage_by_company = bodyCoverage;
  const bodyless = Object.entries(bodyCoverage).filter(([, c]) => c.mostly_thin);
  if (bodyless.length) {
    for (const [id, c] of bodyless) {
      log(`▸ ${id}: ${c.thin} of ${c.roles} role(s) carry under 200 characters of `
        + `description (median ${c.median_chars}). Body text is worth up to 25 of the scorer's `
        + '136 raw points, so these are scored below an identical readable role and sink under '
        + 'the review bar with nothing saying why.');
    }
    health.bodyless_employers = bodyless.map(([id]) => id);
  }

  // In a pulse, a key the corpus already publishes keeps its swept row, so its re-enrichment
  // outcome is not part of what ships. Both sides of that gate are counted (gate 4).
  const pulseCarriedKeys = PULSE ? new Set((previousRun.jobs ?? []).map(j => j.key)) : null;
  const enrichFailedByCompany = enrichFailuresByCompany(gated, { carriedKeys: pulseCarriedKeys });
  if (pulseCarriedKeys) {
    health.pulse_enrich_failed_on_carried = gated.filter(j => j.enrich_failed && pulseCarriedKeys.has(jobKey(j))).length;
  }
  if (Object.keys(enrichFailedByCompany).length) {
    health.enrich_failed_by_company = enrichFailedByCompany;
    for (const [id, c] of Object.entries(enrichFailedByCompany)) {
      log(`▸ ${id}: detail-page enrichment failed on ${c.failed} role(s)`
        + `${c.sample_error ? ` (e.g. ${c.sample_error})` : ''}`);
    }
  }
  return { rows: gated, dropped: {}, health };
}

/**
 * STAGE 4b: the re-gate. Enrichment can resolve a location the list endpoint hid behind "2 locations", and a body can state a
 * mandatory office outside the box, so the commute gate runs again on what the detail pages said.
 *
 * In: the enriched rows. Out: the rows still inside the box or still unclear. Dropped, by reason: `body_requires_out_of_box_office`
 * (a stated office outside the box beats an HQ string in the location array), `remote_body_foreign_or_onsite` (remote box only: the body
 * settles "remote, country not stated" as another country or hybrid or on site), `location_resolved_out_of_box`.
 * Touches: row `geo` (in place), funnel. Health keys in order: [remote_body_settle], [resolved_in, resolved_out],
 * [office_out_of_box, office_out_of_box_places]. The three headline counters written at stage 3 (in_box, out_of_box, ambiguous) change
 * by the returned `adjust` amounts, which the caller adds to health at the same point the old inline code did.
 */
export function regateStage(gated, { funnel, BOX_MODE, VERDICT, classifyLocation, mandatoryOfficeOutOfBox, settleRemoteCountry, log = console.error }) {
  const health = {};
  const adjust = { ambiguous: 0, in_box: 0, out_of_box: 0 };
  let resolvedOut = 0, resolvedIn = 0;
  const remoteBody = { considered: 0, us: 0, office_list: 0, foreign: 0, onsite: 0, silent: 0 };
  let remoteBodyIn = 0, remoteBodyOut = 0;
  let officeOut = 0, officeOutFromInBox = 0, officeOutFromAmbiguous = 0;
  let carriedResolvedOut = 0, carriedRemoteOut = 0;
  const officeOutPlaces = {};
  const regated = [];
  for (const j of gated) {
    // A job carried from an earlier list was never counted by this run's area check (it is counted under `held`), so it moves no counter here;
    // and the shared list stores only the employer's own fields, so it has no verdict yet. Without this the re-check of one carried job threw
    // and the whole region's read was lost (feed run 51935695170, 2026-12-26).
    const counted = !j.held_from;
    const bump = counted ? (...a) => funnel.bump(...a) : () => {};
    const unjudged = !j.geo;
    if (unjudged) j.geo = classifyLocation(j.location_raw);
    /**
     * The body can also OVERRULE the location field, and this is the only stage that has it.
     *
     * `mandatoryOfficeOutOfBox` reads the sentence that says where the person must physically
     * be. Glean listed "Mountain View, CA (HQ)" and required four days a week in San Francisco;
     * three such rows were sitting in her referral band on 2026-08-29. The commute box is the
     * one gate CLAUDE.md says never to soften, so a stated office outside it is dispositive
     * over an HQ string in a location array.
     */
    const insisted = mandatoryOfficeOutOfBox(j.description);
    if (insisted && j.geo?.verdict !== VERDICT.OUT_OF_BOX) {
      const wasAmbiguous = j.geo?.verdict === VERDICT.AMBIGUOUS;
      officeOut++;
      if (counted) { if (wasAmbiguous) officeOutFromAmbiguous++; else officeOutFromInBox++; }
      (officeOutPlaces[j.company_id] ??= new Set()).add(insisted.city);
      bump(j.company_id, wasAmbiguous ? 'ambiguous' : 'in_box', -1);
      bump(j.company_id, 'out_of_box');
      continue;
    }
    /* Remote box only (plan 93 phase 3): "remote, country not stated" is settled by the posting body when a sentence says so.
       One definition in lib/remote-body.mjs; every row considered lands in exactly one counter. */
    if (BOX_MODE === 'remote' && j.geo?.verdict === VERDICT.AMBIGUOUS && j.geo?.tier === 'remote') {
      const settled = settleRemoteCountry(j.description, j.location_raw);
      remoteBody.considered++; remoteBody[settled.outcome] = (remoteBody[settled.outcome] ?? 0) + 1;
      if (settled.outcome === 'us' || settled.outcome === 'office_list') {
        j.geo = { ...j.geo, verdict: VERDICT.IN_BOX, matched: ['remote (United States)'], reason: settled.outcome === 'us' ? 'remote, and the posting body says United States' : 'remote, country inferred from a United States office in the location list (not stated by the posting)', settled_by: settled.outcome === 'us' ? 'body' : 'office_list', ...(settled.outcome === 'office_list' ? { country_unconfirmed: true } : {}), settled_evidence: settled.evidence.slice(0, 240) };
        bump(j.company_id, 'ambiguous', -1);
        bump(j.company_id, 'in_box');
        if (counted) remoteBodyIn++;
        regated.push(j); continue; // settled by the body: the location field cannot say more, so do not re-classify it
      } else if (settled.outcome === 'foreign' || settled.outcome === 'onsite') {
        bump(j.company_id, 'ambiguous', -1);
        bump(j.company_id, 'out_of_box');
        remoteBodyOut++;
        if (!counted) carriedRemoteOut++;
        continue;
      }
    }
    if (!j.location_resolved) { regated.push(j); continue; }
    const geo = unjudged ? j.geo : classifyLocation(j.location_raw);
    if (geo.verdict === VERDICT.OUT_OF_BOX) {
      resolvedOut++;
      // Keep the funnel consistent with the re-gate: this posting was counted as unclear
      // before enrichment resolved it to Colorado. A funnel whose stages stop being strict
      // subsets of each other is worse than no funnel, because it reads as authoritative.
      bump(j.company_id, j.geo.verdict === VERDICT.AMBIGUOUS ? 'ambiguous' : 'in_box', -1);
      bump(j.company_id, 'out_of_box');
      if (!counted) carriedResolvedOut++;
      continue;
    }
    // The employer's own list, limited to the area, offered this job (scout.mjs buildBoxCensus `by_scoping`): a page that names some of its other
    // offices does not take that back (2026-12-25, Capital One).
    if (geo.verdict === VERDICT.AMBIGUOUS && j.geo.by_scoping) { regated.push(j); continue; }
    if (j.geo.verdict === VERDICT.AMBIGUOUS && geo.verdict === VERDICT.IN_BOX) {
      if (counted) resolvedIn++;
      bump(j.company_id, 'ambiguous', -1);
      bump(j.company_id, 'in_box');
    }
    j.geo = geo;
    regated.push(j);
  }
  if (remoteBody.considered) {
    log(`▸ remote body settle: ${remoteBody.considered} unclear → ${remoteBody.us} United States by the body, ${remoteBody.office_list} United States by the office list, ${remoteBody.foreign} other country, ${remoteBody.onsite} hybrid or on-site, ${remoteBody.silent} still unclear`);
    health.remote_body_settle = remoteBody;
    adjust.ambiguous -= (remoteBodyIn + remoteBodyOut - carriedRemoteOut);
    adjust.in_box += remoteBodyIn;
    adjust.out_of_box += remoteBodyOut - carriedRemoteOut;
  }
  if (resolvedOut || resolvedIn) {
    log(`▸ re-gate after enrichment: ${resolvedIn} unclear → in box, ${resolvedOut} unclear → dropped`);
    health.resolved_in = resolvedIn;
    health.resolved_out = resolvedOut;
    adjust.ambiguous -= (resolvedIn + resolvedOut - carriedResolvedOut);
    adjust.in_box += resolvedIn;
    adjust.out_of_box += resolvedOut - carriedResolvedOut;
  }
  /**
   * A COUNTER ON BOTH SIDES OF THE NEW GATE (CLAUDE.md 6a, gate 4). A role dropped silently is
   * a coverage bug wearing a success message, and this gate drops roles that otherwise looked
   * perfectly in box, which is the easiest kind of drop to never notice.
   */
  if (officeOut) {
    const where = Object.entries(officeOutPlaces)
      .map(([id, cities]) => `${id} (${[...cities].join(', ')})`).join('; ');
    log(`▸ re-gate on the stated office: ${officeOut} role(s) dropped whose BODY requires `
      + `an out-of-box office their location field did not name: ${where}`);
    health.office_out_of_box = officeOut;
    health.office_out_of_box_places = Object.fromEntries(
      Object.entries(officeOutPlaces).map(([id, c]) => [id, [...c]]));
    adjust.ambiguous -= officeOutFromAmbiguous;
    adjust.in_box -= officeOutFromInBox;
    adjust.out_of_box += officeOutFromInBox + officeOutFromAmbiguous;
  }
  return {
    rows: regated,
    dropped: {
      body_requires_out_of_box_office: officeOut,
      remote_body_foreign_or_onsite: remoteBodyOut,
      location_resolved_out_of_box: resolvedOut,
    },
    health, adjust,
  };
}

/**
 * STAGE 4c: hold the corpus this run did not read.
 *
 * In: the re-gated rows read this run. Out: those rows plus, on a SWEEP, the previous corpus's rows for every employer that was not
 * read in full (incremental, truncated, skipped or failed), so a partial read never makes her list shrink. Nothing is dropped; the
 * carried rows are `added` and counted as such. A PULSE returns its input unchanged (it already carries the whole previous corpus
 * in its own additive merge, so holding here would double every row). `heldCorpus` (scout.mjs) owns the rules and its own counters,
 * including the rows it declined to carry because they are gone from the employer's board (`off_board`, in health.held_corpus).
 * Touches: funnel (`held`). Health key: [held_corpus], sweep only.
 */
export function heldCorpusStage(gated, { PULSE, heldCorpus, previousRun, results, seenForFetch, nowISO, jobKey, funnel, pageOpenKeys = new Map(), pagePlaces = new Map(), log = console.error }) {
  if (PULSE) return { rows: gated, dropped: {}, added: 0, health: {} };
  const health = {};
  const holdResult = heldCorpus({
    previousJobs: previousRun.jobs ?? [],
    results,
    fetchedKeys: new Set(gated.map(j => jobKey(j))),
    // read this run, before any gate: the fresh copy decides where the row is, so the old copy is not carried. A row read with no title is not a
    // fresh copy (a markup change can blank every title, and the title filter would then drop the row): its old copy may still be held (re-review 2026-12-23).
    readKeys: new Set((results ?? []).flatMap(r => (Array.isArray(r?.jobs) ? r.jobs : []).filter(j => String(j?.title ?? '').trim()).map(j => jobKey(j)))),
    seen: seenForFetch,
    heldFrom: previousRun.generated_at ?? nowISO,
    nowISO,
    freshJobs: gated,
    pageOpenKeys,
    pagePlaces,
  });
  const heldStats = holdResult.stats;
  for (const j of holdResult.jobs) funnel.bump(j.company_id, 'held');
  health.held_corpus = heldStats;
  if (heldStats.held || heldStats.off_board) {
    const top = Object.entries(heldStats.by_company).sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([id, n]) => `${id} ${n}`).join(', ');
    log(`▸ held ${heldStats.held} role(s) from the previous corpus for employer(s) not `
      + `read in full this run${top ? ` (${top})` : ''}; ${heldStats.off_board} dropped as gone `
      + 'from the employer\'s own board');
  }
  if (heldStats.page_open) log(`▸ kept ${heldStats.page_open} role(s) their employer's list left out, because their own page is still open, or could not be asked: `
    + Object.entries(heldStats.page_open_by ?? {}).map(([id, n]) => `${id} ${n}`).join(', '));
  // a SmartRecruiters career-site row the fixed reader never produced is not carried (its city is unproven): said per employer, never silent
  if (heldStats.unproven_location) log(`▸ not carried, city unproven (read before the 2026-12-23 city-route fix): ${heldStats.unproven_location} row(s): `
    + Object.entries(heldStats.unproven_location_by ?? {}).map(([id, n]) => `${id} ${n}`).join(', '));
  return { rows: [...gated, ...holdResult.jobs], dropped: {}, added: holdResult.jobs.length, health };
}

/**
 * STEP 4c (part of the held-corpus step, not a stage of its own): a held role with no description gets a detail fetch.
 *
 * Found 2026-12-13 (owners: "descriptions would be recorded always for all positions"): 14 of 1,410 published roles carried an empty
 * description. Each had failed its detail fetch on an earlier run, and on every run since its employer was not read in full, so the row
 * was HELD from the previous corpus. Held rows join after the enrich stage, so nothing ever asked for their description again, and the
 * gate described them as "an employer writing a thin posting". This step asks once per run, bounded by its own budget, and reports
 * what it filled and what is still empty, by employer and by key, so an empty description is a named gap and never a silent one.
 *
 * In: every row after the held-corpus step. Out: the same rows, mutated in place. Touches the network through ctx.enrichJob only.
 */
export async function fillHeldBodies(rows, {
  byId, enrichJob, enrichWouldFetch = () => true, createEnrichBreaker = null, skipCompanies = new Set(),
  pool, makeCompanyLimiter, CONCURRENCY, ENRICH_PER_COMPANY, BUDGET_MS, jobKey, thinFloor = 200, log = console.error,
}) {
  const empty = rows.filter(j => j.held_from && String(j.description ?? '').length < thinFloor && byId[j.company_id]);
  // A row nothing would fetch (the employer's list already carries the whole description, or it has no detail route) is a thin
  // posting by the employer, never a failed fetch; an employer that refused or throttled this run is not asked again now.
  // A held row is the PUBLISHED shape, which drops adapter-private fields: `_enrich`, the handle a detail fetch needs, survives
  // only as `ats_handle` (payloadRowsStage). Restored here, because without it an adapter's enrich returns nothing WITHOUT
  // making a request. Measured on the first runner proof, 2026-12-13 (run 49073646475): 14 held Workday rows "attempted", none
  // filled, no request sent.
  // The shared list's rows carried no handle at all until 2026-12-25 (lib/feed.mjs feedRow), so this step asked for NONE of the 1,829 carried
  // rows without a description that three regions held on feed run 51775136720: a Workday row's is read off its own link instead.
  for (const j of empty) if (j._enrich == null) { const h = j.ats_handle ?? workdayHandleFromLink(j, byId[j.company_id]); if (h != null) j._enrich = h; }
  const noRoute = empty.filter(j => !enrichWouldFetch(byId[j.company_id], j));
  const noHandle = empty.filter(j => !noRoute.includes(j) && j._enrich == null);
  const throttled = empty.filter(j => !noHandle.includes(j) && !noRoute.includes(j) && skipCompanies.has(j.company_id));
  const want = empty.filter(j => !noHandle.includes(j) && !noRoute.includes(j) && !throttled.includes(j));
  // Not asked is said on the row too, never only in the run's report: rows went out with no description and no reason (2026-12-25).
  for (const j of noHandle) { j.enrich_failed = true; j.enrich_error ??= 'carried from an earlier list, with no address its description could be asked at'; }
  for (const j of throttled) { j.enrich_failed = true; j.enrich_error ??= 'carried from an earlier list; its employer refused or did not answer this run, so its description was not asked for'; }
  const breaker = createEnrichBreaker ? createEnrichBreaker() : null;
  const started = Date.now();
  const limit = makeCompanyLimiter(ENRICH_PER_COMPANY);
  let attempted = 0, out_of_time = 0, breaker_deferred = 0;
  const filled = [];
  await pool(want, CONCURRENCY, (j) => limit(j.company_id, async () => {
    const notAsked = why => { j.enrich_failed = true; j.enrich_error ??= `carried from an earlier list; ${why}, so its description was not asked for this run`; return null; };
    if (Date.now() - started > BUDGET_MS) { out_of_time++; return notAsked("this step's time ran out"); }
    if (breaker?.isPaused(j.company_id)) { breaker_deferred++; return notAsked('its employer stopped answering'); }
    attempted++;
    const before = { f: j.enrich_failed, e: j.enrich_error };
    delete j.enrich_failed; delete j.enrich_error;
    try { await enrichJob(byId[j.company_id], j); } catch (e) { j.enrich_failed = true; j.enrich_error = String(e?.message ?? e).slice(0, 200); }
    breaker?.record(j.company_id, j);
    if (String(j.description ?? '').length >= thinFloor) { filled.push(j); return null; }
    if (!j.enrich_failed) {
      // The page was read and carried no real body: say so rather than calling it a success.
      j.enrich_failed = true; j.enrich_error = 'detail page read, no description in it';
    }
    if (j.enrich_error == null && before.e != null) j.enrich_error = before.e;
    return null;
  }));
  const still = want.filter(j => String(j.description ?? '').length < thinFloor);
  const byCompany = {};
  for (const j of still) (byCompany[j.company_id] ??= []).push(jobKey(j));
  const report = {
    wanted: want.length, attempted, filled: filled.length, still_empty: still.length, out_of_time, breaker_deferred,
    not_tried_employer_throttled: throttled.map(jobKey), thin_by_employer: noRoute.map(jobKey), no_detail_handle: noHandle.map(jobKey),
    still_empty_by_company: byCompany,
  };
  if (empty.length) log(`▸ held roles without a description: ${empty.length}; asked ${want.length}, filled ${filled.length}, still empty ${still.length}`
    + `${out_of_time + breaker_deferred ? ` (${out_of_time + breaker_deferred} not tried: budget or breaker)` : ''}`
    + `${throttled.length ? `, ${throttled.length} held back (employer throttled this run)` : ''}${noRoute.length ? `, ${noRoute.length} thin by the employer` : ''}`);
  return { report, filled };
}

/**
 * STAGE 5a: anything a fetch of the posting itself PROVED dead leaves the corpus before the ledger, the score, the digest or the census
 * are built from it (rule 9). `dropDeadRows` (scout.mjs) owns the rule; `unknown` is never read as dead.
 * In: the gated rows (fresh and held). Out: the rows not proven dead. Dropped: `proven_dead`.
 * Health keys in order: dead_dropped, dead_dropped_by_company, liveness_checked_at. The caller loads data/liveness.json (disk) and passes it.
 */
export function livenessDropStage(gated, { liveness, dropDeadRows, jobKey, log = console.error }) {
  const health = {};
  const dead = dropDeadRows(gated, liveness, { keyOf: jobKey });
  if (dead.dropped.length) {
    log(`▸ ${dead.dropped.length} requisition(s) dropped: a fetch of the posting itself `
      + `said gone or closed (${Object.entries(dead.by_company).map(([c, n]) => `${c} ${n}`).join(', ')})`);
    for (const d of dead.dropped.slice(0, 8)) log(`    ${d.company_id}: ${d.title} (${d.reason})`);
  }
  health.dead_dropped = dead.dropped.length;
  health.dead_dropped_by_company = dead.by_company;
  health.liveness_checked_at = liveness.generated_at ?? null;
  return { rows: dead.kept, dropped: { proven_dead: dead.dropped.length }, health };
}

/**
 * STAGE 5b: score every surviving row against the profile. Runs AFTER recordSightings in scout.mjs, because freshness reads `first_seen`.
 * In: the rows. Out: the same rows as new objects `{ ...row, key, fit }`, one for one. Drops nothing (a fatal row is kept here and
 * leaves at the band stage, counted there).
 * Touches: funnel (`scored`, `fatal`, `below_review`, fresh rows only: a held row was not READ this run and is counted under `held`).
 * Health key: fatal.
 */
export function scoreStage(gated, { profile, byId, seen, nowISO, scoreJob, jobKey, funnel }) {
  const scored = gated.map(j => {
    const key = jobKey(j);
    const fit = scoreJob(j, profile, byId[j.company_id], seen[key]?.first_seen, nowISO);
    // A held row is scored, but it was not READ this run, so it is counted under `held` and nowhere else. Bumping `scored` here would put
    // it above `fetched` and break the one property that makes the funnel readable: each stage a strict subset of the one above.
    if (!j.held_from) {
      funnel.bump(j.company_id, 'scored');
      if (fit.fatal) funnel.bump(j.company_id, 'fatal');
      else if (fit.score < profile.thresholds.review) funnel.bump(j.company_id, 'below_review');
    }
    return { ...j, key, fit };
  });
  const fatal = scored.filter(j => j.fit.fatal).length;
  return { rows: scored, dropped: {}, health: { fatal } };
}

/**
 * STAGE 5c: the bands. Splits the scored rows into the banded corpus (`alive`, sorted into in-box and ambiguous) and the shown-outside-
 * the-band rescue and stretch rows, and drops the rest by reason.
 * In: the scored rows. Out (`rows`): `alive` followed by `rescued`. Dropped, by reason: `fatal` (a disqualifier fired), `declined` (she said
 * no to it and it would have been banded), `below_review` (non-fatal, under the review bar and not shown by the rescue or stretch band).
 * The rescue and stretch rows are COPIES of scored rows below the review bar, so they are counted as kept; `below_review` is the
 * below-bar rows minus those. Each reason is counted by its own pass over the input, so the wrapper's arithmetic is a real check.
 * Extra outputs: alive, rescued, inBoxJobs, ambiguousJobs (the sorted in-box and unclear bands).
 * Health keys in order: declined_suppressed (a counter the callbacks keep raising), below_review, rescue_band, stretch_band, lane_report.
 */
export function bandStage(scored, { decisions, profile, byId, VERDICT, selectRescueBand, selectStretchBand, buildLaneReport }) {
  const health = {};
  const declined = new Set(
    Object.entries(decisions).filter(([, d]) => d.verdict === 'no').map(([k]) => k)
  );
  health.declined_suppressed = 0;
  let declinedAlive = 0;

  // Freshness is worth 15 of 118 raw points and the review cutoff is applied AFTER it,
  // so a still-open role can drop off the list purely by ageing, with nothing said. Count
  // them so ageing-out is visible rather than silent.
  health.below_review = scored.filter(j => !j.fit.fatal && j.fit.score < profile.thresholds.review).length;

  const alive = scored
    .filter(j => !j.fit.fatal)
    .filter(j => j.fit.score >= profile.thresholds.review)
    .filter(j => {
      if (!declined.has(j.key)) return true;
      health.declined_suppressed++;
      declinedAlive++;
      return false;
    });

  /**
   * THE RESCUE BAND: her two starved lanes, below the review bar, in a band of their own.
   *
   * The census was counted in aggregate for two days ("5,262 in-box roles held back by our own
   * vocabulary") and read per track for the first time on 2026-08-20. What it says is that the
   * vocabulary is mostly RIGHT: of 7,794 rows it holds back, 5,443 are also hard title drops
   * (engineer, scientist, intern) and the residue is genuinely not her lane. The real number is
   * a different one. 688 in-box requisitions were scored and fell below the review bar, and 24
   * of them are eval-analyst against 12 published. Her highest evidence-backed track, the one
   * the registry starves 3:1, has twice as many roles under the bar as over it.
   *
   * A low score in a starved lane is usually a thin posting body or a stale date rather than a
   * bad fit, which is why CLAUDE.md protocol item 2 tells a human to rescue them by hand. This
   * does it in the engine, and it is deliberately NOT a lower review bar: dropping `review`
   * would rescue all 688 across every track and flood the digest, which is the failure mode the
   * handoff predicted for exactly this fix.
   *
   * They get their own pick letter (`D`) so a code still says at a glance what it is, and they
   * are kept OUT of `inBoxJobs`, so no count, band or market figure moves because of them.
   */
  const rescue = selectRescueBand(scored, profile, {
    declined,
    onDeclined: () => { health.declined_suppressed++; },
  });
  // The stretch band rides in the same array as the rescue band (rows carry `stretch: true`), so every carry, count and filter that already
  // treats a rescued row as "shown outside the banded list" treats these the same way.
  const stretch = selectStretchBand(scored, profile, byId, {
    declined, taken: new Set(rescue.shown.map(j => j.key)), onDeclined: () => { health.declined_suppressed++; },
  });
  const rescued = [...rescue.shown, ...stretch.shown];
  health.rescue_band = rescue.report;
  health.stretch_band = stretch.report;
  // Every scored seat with lane evidence and what became of it, by name (lib/lane.mjs). The rescue band
  // report above only COUNTS what the cap and the floor cost; this lists who, so a real seat that is being
  // lost is read off health.json instead of inferred. `seats` equals the sum of `by_outcome` per lane.
  health.lane_report = buildLaneReport(scored, profile, {
    publishedKeys: new Set(alive.map(j => j.key)),
    rescuedKeys: new Set(rescued.map(j => j.key)),
    eligibleKeys: rescue.eligibleKeys ?? new Set(),
    declined,
  }, { maxRows: 120 });

  const inBoxJobs = alive.filter(j => j.geo.verdict === VERDICT.IN_BOX)
    .sort((a, b) => b.fit.score - a.fit.score);
  // Every unclear-location role that clears the review threshold is KEPT. This used to
  // be .slice(0, 25) while the digest told her all 61 were "held for review rather than
  // dropped", so 36 were dropped, silently, under an explicit promise they were not.
  // The ambiguous bucket is where the Cupertino and Santa Clara reqs hide; truncating it
  // defeats the entire reason it exists. The digest caps DISPLAY and says so.
  const ambiguousJobs = alive.filter(j => j.geo.verdict === VERDICT.AMBIGUOUS)
    .sort((a, b) => b.fit.score - a.fit.score);
  const fatalN = scored.filter(j => j.fit.fatal).length;
  const belowBar = scored.filter(j => !j.fit.fatal && j.fit.score < profile.thresholds.review).length;
  const rows = [...alive, ...rescued];
  return {
    rows,
    dropped: { fatal: fatalN, declined: declinedAlive, below_review: belowBar - rescued.length },
    alive, rescued, inBoxJobs, ambiguousJobs, health,
  };
}

/**
 * STAGE 6a: the pulse merge. A SWEEP passes the banded rows straight through. A PULSE keeps every previously published role EXACTLY as the
 * last sweep scored it and adds only keys it has not seen (additive only: it cannot close, re-score or remove anything).
 * In: the freshly banded rows (in-box, ambiguous, rescued). Out: the corpus bands, concatenated (merged in-box, ambiguous, rescued).
 * For a pulse: `added` is the number of previous-corpus rows carried through; dropped are the fresh rows the corpus already holds
 * (`already_in_corpus`, or a repeated key in one feed) and the fresh rescue rows (`rescue_never_rescored_by_a_pulse`, the carried rescue band stays).
 * Touches: `pulse_added_at` on each added row. Extra outputs: mergedIn, mergedAmb, mergedRescued, pulseAdded. Health key: [pulse], pulse only.
 */
export function pulseMergeStage(freshRows, { PULSE, inBoxJobs, ambiguousJobs, rescued, previous, nowISO, VERDICT, log = console.error }) {
  let mergedIn = inBoxJobs;
  let mergedAmb = ambiguousJobs;
  let mergedRescued = rescued;
  let pulseAdded = [];
  let carriedCount = 0;
  const health = {};
  if (PULSE) {
    const priorJobs = previous.jobs ?? [];
    const priorKeys = new Set(priorJobs.map(j => j.key));
    // First occurrence wins: a feed that lists one requisition twice must not add it twice.
    const addedOnce = new Set();
    pulseAdded = [...inBoxJobs, ...ambiguousJobs].filter(j => {
      if (priorKeys.has(j.key) || addedOnce.has(j.key)) return false;
      addedOnce.add(j.key);
      return true;
    });
    // WP-0.1: the box inventory is written by sweeps only, so a row a pulse adds is in the corpus
    // and not in the inventory until the next sweep. Stamped, so the census check can tell a
    // pulse's addition from a row the inventory lost, relative to the inventory's own clock.
    for (const j of pulseAdded) j.pulse_added_at = nowISO;
    const addedKeys = new Set(pulseAdded.map(j => j.key));
    // Previously published roles are carried through untouched, including their score and
    // their pick code. Only genuinely new keys are appended.
    // A rescued role is carried in its OWN band. Folding it back into carriedIn would put it
    // in the below-the-bar list on the next pulse, which is the band it was pulled out of.
    // Carried once per key too, so a duplicate the previous corpus already holds is healed here.
    const carriedKeys = new Set();
    const carriedOnce = j => !carriedKeys.has(j.key) && carriedKeys.add(j.key);
    const carriedIn = priorJobs.filter(j => j.geo?.verdict !== VERDICT.AMBIGUOUS && !j.rescued && carriedOnce(j));
    const carriedAmb = priorJobs.filter(j => j.geo?.verdict === VERDICT.AMBIGUOUS && !j.rescued && carriedOnce(j));
    mergedIn = [...carriedIn, ...pulseAdded.filter(j => j.geo.verdict === VERDICT.IN_BOX && addedKeys.has(j.key))]
      .sort((a, b) => b.fit.score - a.fit.score);
    mergedAmb = [...carriedAmb, ...pulseAdded.filter(j => j.geo.verdict === VERDICT.AMBIGUOUS && addedKeys.has(j.key))]
      .sort((a, b) => b.fit.score - a.fit.score);
    // A pulse never rescores, so the rescue band is carried verbatim like every other band.
    mergedRescued = priorJobs.filter(j => j.rescued && carriedOnce(j));
    carriedCount = carriedIn.length + carriedAmb.length + mergedRescued.length;
    health.pulse = {
      added: pulseAdded.length,
      carried: priorJobs.length,
      expired: 0,
      // Marks a health.json whose enrich_failed_by_company already excludes carried keys (see
      // enrichFailuresByCompany). gate.mjs reads it: a pulse health WITHOUT it predates the fix.
      enrich_scope: 'new_keys_only',
      note: 'pulse runs are additive only; they cannot close, re-score or remove a requisition',
    };
    log(`▸ PULSE: ${pulseAdded.length} new requisition(s), ${priorJobs.length} carried unchanged`);
  }
  const rows = [...mergedIn, ...mergedAmb, ...mergedRescued];
  if (!PULSE) return { rows, dropped: {}, added: 0, mergedIn, mergedAmb, mergedRescued, pulseAdded, health };
  return {
    rows,
    dropped: {
      already_in_corpus: inBoxJobs.length + ambiguousJobs.length - pulseAdded.length,
      rescue_never_rescored_by_a_pulse: rescued.length,
    },
    added: carriedCount,
    mergedIn, mergedAmb, mergedRescued, pulseAdded, health,
  };
}

/**
 * STAGE 8 (first half): project every banded row into the shape written to jobs.json, one for one.
 * In: the merged bands (in-box, ambiguous, rescued). Out: the published rows. Drops nothing; a PULSE then swaps in the previously published
 * object for every key the corpus already held (its score and geo must survive verbatim) while keeping the fresh `campaign` and `pick_id`.
 * Reads: `seen` (first_seen) and the liveness record (what the last check said). Touches nothing.
 */
export function payloadRowsStage(merged, { seen, liveness, PULSE, previous }) {
  const project = j => ({
      key: j.key, pick_id: j.pick_id, title: j.title, company: j.company,
      ...(j.rescued ? { rescued: true } : {}),
      ...(j.stretch ? { stretch: true } : {}),
      // An employer's record may name one city once per office there (lib/geo.mjs officeCount); a person reads it once.
      company_id: j.company_id, location: Array.isArray(j.location_raw) ? [...new Set(j.location_raw)] : j.location_raw, geo: j.geo,
      apply_url: j.apply_url, posted_at: j.posted_at,
      // Whether that date is a date or a bound. Without it every consumer is back to reading a
      // floored "30+ days ago" as though the employer had written it, which was true of 60 of
      // the 354 dated rows in the corpus this shipped against.
      posted_at_precision: j.posted_at_precision ?? (j.posted_at ? 'exact' : null),
      first_seen: seen[j.key]?.first_seen,
      department: j.department, source: j.source, compensation: j.compensation,
      // A body that is the list's TEASER because the detail fetch failed (Apple, HTTP 436, 2026-11-05). Kept on the
      // published row so a reader can tell it from a full posting; the next SWEEP re-fetches every role and clears
      // it (a pulse never rescores, so it cannot heal a carried row without letting a score drift).
      ...(j.enrich_failed ? { enrich_failed: true } : {}),
      // The body is the previous run's full text because this run could not read the detail page (outage, throttle, spent budget).
      ...(j.body_not_refreshed ? { body_not_refreshed: true, ...(j.body_not_refreshed_reason ? { body_not_refreshed_reason: j.body_not_refreshed_reason } : {}) } : {}),
      // The address we READ, kept beside the one we send her to. heldCorpus matches a carried
      // row against its employer's own sitemap on the next run, and `apply_url` is the
      // employer's canonical link, which is free to differ from the page we fetched. Without
      // this the two would be compared across different address spaces and every held row at
      // such an employer would read as gone from the board.
      ...(j.source_url && j.source_url !== j.apply_url ? { source_url: j.source_url } : {}),
      /**
       * THE ADAPTER'S OWN HANDLE FOR THIS REQUISITION, kept so a later stage can re-address it.
       *
       * Added 2026-08-27 for the liveness route, and it is the fix for a real dead end. The
       * corpus kept `key` (`company_id:ats_id`) and nothing else, so asking the ATS "is this
       * requisition still open" was impossible for Workday, whose detail route needs
       * `externalPath` and not the id: 28 registry employers, and the largest block of the 127
       * rows a plain page fetch could not decide.
       *
       * Deliberately OPAQUE. Nothing outside the adapter that minted it may interpret it, which
       * is why it is not called `path` or `slug`: eightfold's is a number, workday's is a URL
       * path, ashby's is a uuid, and the day one of them changes shape only its own adapter
       * should care.
       *
       * `j.ats_handle` in the fallback is not redundant. A HELD row is a previously projected
       * row passed through this map a second time, where `_enrich` is long gone; without it,
       * every carried row would lose its handle and the employers most likely to need holding
       * (the truncated and the incremental) would be exactly the ones that could not be
       * verified. That is the fifth allowlist in this file to eat a field, and the first one
       * caught before it shipped rather than after.
       */
      /**
       * WHAT THE LAST CHECK SAID, carried on the row so every consumer reads one answer.
       *
       * The digest labels its Apply links from this, the audit report dates its own verification
       * sentence from it, and neither has to open a second file or invent a phrasing. A row a
       * fetch PROVED dead never gets here: dropDeadRows removed it before the corpus was built.
       * So the only states that reach a reader are live and undecided, which is exactly the
       * distinction a label has to carry.
       */
      // (Nor is a dead verdict about an address this posting no longer has: rowVerdict, lib/liveness.mjs.)
      ...(rowVerdict(liveness.checks[j.key], j) ? { liveness: rowVerdict(liveness.checks[j.key], j) } : {}),
      ...(j._enrich ?? j.ats_handle ? { ats_handle: j._enrich ?? j.ats_handle } : {}),
      ...(j._position_id ?? j.ats_position_id ? { ats_position_id: j._position_id ?? j.ats_position_id } : {}),
      ...(j.remote_basis ? { remote_basis: j.remote_basis } : {}),
      ...(j.location_proof ? { location_proof: j.location_proof } : {}),
      ...(j.held_from ? { held_from: j.held_from } : {}),
      ...(j.from_feed && j.held_from ? { from_feed: true } : {}),
      // Provenance (docs/36 5.4): which route read this row this run, and for a carried row why it was not read. Never empty.
      read_route: j.held_from ? 'held' : (j.read_route ?? 'list'),
      ...(j.held_from ? { held_reason: j.held_reason ?? 'partial_read' } : {}),
      ...(j.pulse_added_at ? { pulse_added_at: j.pulse_added_at } : {}),
      // What she has already done about this requisition, from data/pipeline.json. Carried on
      // the row rather than left in a second file, so every consumer reads one definition.
      ...(j.campaign ? { campaign: j.campaign } : {}),
      fit: j.fit,
      description: j.description?.slice(0, 12_000) ?? '',
  });
  let jobs = merged.map(project);
  // A carried pulse entry is already in payload shape; re-mapping it would blank the fields
  // the sweep filled in (first_seen resolves from `seen`, which still holds it, but `fit`
  // and `geo` must survive verbatim or the corpus silently loses a sweep's work).
  if (PULSE) {
    const byKey = new Map((previous.jobs ?? []).map(j => [j.key, j]));
    /**
     * TWO FIELDS ARE EXEMPT FROM THE CARRY, and the reason is the whole point of the pulse.
     *
     * A pulse must not re-score or re-band a carried role: `fit` and `geo` come from the sweep
     * that fetched it and are none of a pulse's business. `campaign` is not like that. It is
     * read from data/pipeline.json, which a pulse reads as freshly as a sweep does, and it
     * changes when SHE acts rather than when a board does. A stale one would mean an
     * application she submitted at ten in the morning was still being advertised to her as
     * "apply now" by the eleven o'clock pulse, and by every pulse until the evening sweep,
     * which is the exact defect this whole change exists to remove, reintroduced through the
     * one path that runs most often.
     *
     * `pick_id` follows it, because the letter is derived from the campaign (see pickLetter).
     * The NUMBER is unchanged by this: it comes from seen.json and a pulse never mints one.
     *
     * BE HONEST ABOUT WHAT THIS FIXES. It fixes nothing today. `priorJobs` is `previous.jobs`,
     * the same array of the same objects, so `annotateCampaign` and `assignPickIds` mutate the
     * very rows `byKey` then hands back and the stamp is already current. The adversarial pass
     * predicted a live bug here and measuring it found an accident instead.
     *
     * It stays because an invariant that holds by aliasing across two thousand lines is one
     * nobody can see and anybody can break: cloning `previous.jobs` at load time, or rebuilding
     * priorJobs from the file, would silently reintroduce a twelve-hour-stale campaign stamp
     * with no test failing. Written down, the rule is checkable; the test below asserts the
     * PROPERTY rather than claiming to catch a defect that was never there.
     */
    const fresh = new Map(merged.map(j => [j.key, j]));
    jobs = jobs.map(j => {
      const carried = byKey.get(j.key);
      if (!carried) return j;
      const now = fresh.get(j.key);
      if (!now) return carried;
      const { campaign, ...rest } = carried;
      return { ...rest, ...(now.campaign ? { campaign: now.campaign } : {}), pick_id: now.pick_id };
    });
  }
  return { rows: jobs, dropped: {} };
}

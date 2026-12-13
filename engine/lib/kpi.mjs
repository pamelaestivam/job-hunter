/**
 * kpi.mjs: the scoreboard, and the order of it is the argument.
 *
 * Why this exists
 * ---------------
 * This repo can already measure almost everything about itself. `coverage.mjs` says which
 * employers answered, `census.mjs` says how much of her commute box we can see,
 * `debt.mjs --resume` says what is broken, `apply.mjs status` says what came back. Four
 * excellent instruments, and no dial.
 *
 * That is not a gap in reporting, it is a gap in accountability, and the CTO brief already
 * names the shape of it: coverage went from 25 dark employers to 3 while applications
 * submitted stayed at zero, and the system looked productive the whole time. `44-cto-brief.md`
 * states the rule this file is built around, in as many words: never let the first number be
 * a coverage number.
 *
 * So the KPIs are ORDERED, and the order is fixed in code rather than left to whoever renders
 * them. Conversion first, because it is the constraint that actually binds. Integrity second,
 * because a number nobody can trust is worse than no number. Truthfulness third, because this
 * system's product is advice and advice that overstates its confidence is a defect. Coverage
 * LAST, and it is last on purpose: every employer we light up multiplies a figure that is
 * currently being multiplied by one application.
 *
 * The house rules that shape every metric here
 * --------------------------------------------
 * 1. **A KPI states its own definition.** A number whose derivation lives in a session's head
 *    stops being comparable the moment the session ends. `definition` travels with the value.
 * 2. **Under the minimum sample, refuse to name a rate.** Straight from lib/outcomes.mjs and
 *    from `/log` step 5. `enough` rides beside every rate so a caller cannot quote one without
 *    the sample size, and a rate of null is never rendered as 0%: "she applies and nobody
 *    answers" and "she has not applied yet" are different claims and must not look alike.
 * 3. **A threshold is a promise, not a decoration.** Every KPI carries `direction` and a
 *    `target`, and `status` is derived from them. A KPI nobody could fail is a KPI nobody
 *    reads, so a metric that goes permanently green should be deleted rather than kept for
 *    the look of it, which is the rule gate.mjs already states about itself.
 * 4. **Pure.** No I/O and no clock of its own, so a fifteen-day stall is testable without
 *    waiting fifteen days, and so kpi.mjs can run the same computation over a temp directory.
 */

import { LANES } from './lanes.mjs';
import { annotate, partition, DISPOSITION } from './campaign.mjs';
import { funnelCounts, stalledKits, responseStats, unreadableRows, MIN_SAMPLE } from './outcomes.mjs';
import { pickLetter } from './store.mjs';
import { countRedundant } from './openings.mjs';
import { planDelivery } from './drive-delivery.mjs';
import { PRECISION } from './posted.mjs';
import { leadTrackLosses, LEAD_TRACKS } from './term-accounting.mjs';
import { staleCarried } from './census-agreement.mjs';
import { zeroAttemptRows, ZERO_ATTEMPT_DAYS } from './ledger-rules.mjs';
import { latestReviewedAudit } from './audit-sample.mjs';
import { APPLICATIONS_DIR_REL } from './paths.mjs';

/** Ordered, and the order is the argument. Conversion first, coverage last. */
export const CATEGORIES = ['conversion', 'integrity', 'truthfulness', 'coverage'];

const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);

/**
 * One metric.
 *
 * `status` is derived, never passed in, so a caller cannot mark its own number green.
 *  - `up`   higher is better, red below target
 *  - `down` lower is better, red above target
 *  - `flat` no target: reported for context and never coloured
 */
function kpi({ id, category, label, definition, value, unit = null, target = null, direction = 'flat', sample = null, note = null, detail = null, extra = null }) {
  let status = 'info';
  if (value == null) status = 'unmeasured';
  else if (direction === 'up' && target != null) status = value >= target ? 'green' : 'red';
  else if (direction === 'down' && target != null) status = value <= target ? 'green' : 'red';
  // A rate computed from too small a sample is reported and never graded. Grading it would
  // manufacture exactly the pattern the minimum-sample rule exists to refuse.
  if (sample != null && sample < MIN_SAMPLE) status = 'too_early';
  // `detail` rides along only when a KPI has one, so the committed time series does not gain a
  // null column on every other KPI.
  return { id, category, label, definition, value, unit, target, direction, sample, status, note, ...(detail ? { detail } : {}), ...(extra ?? {}) };
}

/**
 * Build the whole scoreboard.
 *
 * @param {object}   input.jobs      data/jobs.json
 * @param {object}   input.pipeline  data/pipeline.json
 * @param {object}   input.health    data/health.json
 * @param {string[]} input.kitDirs   directory names under applications/
 * @param {object}   input.debt      data/coverage-debt.json
 * @param {string}   input.latestDigest  data/digest/latest.md, the artifact she actually opens
 * @param {Array}    input.deliveryRows  resume-delivery-status.mjs's rows (kit, resumeTxt, driveRecord)
 * @param {Array}    input.audits  parsed data/audits/*.json files (loadAudits); none means "not measured"
 * @param {string}   input.nowISO
 */
export function buildKpis({ jobs, pipeline = {}, health = {}, kitDirs = [], debt = null, latestDigest = null, deliveryRows = null, inventory = null, audits = [], nowISO }) {
  const out = [];
  const rows = (jobs?.jobs ?? []).map(j => ({ ...j }));
  const T = jobs?.thresholds ?? {};

  /**
   * Recompute the campaign stamps rather than trusting the ones on the row.
   *
   * `annotate` is a pure function of the corpus and the ledger, so this file can always answer
   * what the CURRENT rule says, whether or not the committed corpus was written under it. That
   * distinction is itself a KPI (`corpus_campaign_stamp_current` below): the rule's answer and
   * the corpus's answer are two different facts and conflating them would hide a stale corpus.
   */
  const stamped = rows.map(j => ({ ...j, campaign: undefined }));
  const campaign = annotate(stamped, pipeline, nowISO, {
    applyThreshold: T.apply, referralThreshold: T.apply_with_referral,
  });
  const banded = stamped.filter(j => j.geo?.verdict !== 'ambiguous' && !j.rescued);
  const { actionable } = partition(banded);
  const applyBand = banded.filter(j => (j.fit?.score ?? 0) >= (T.apply ?? Infinity));
  const coldApplyBand = actionable.filter(j => (j.fit?.score ?? 0) >= (T.apply ?? Infinity));

  /* ── 1. CONVERSION. The constraint that binds. ─────────────────────────────────────── */

  const funnel = funnelCounts(pipeline);
  const submitted = ['applied', 'responded', 'interviewing', 'offer'].reduce((n, s) => n + funnel[s], 0);
  const stalled = stalledKits(pipeline, nowISO);

  out.push(kpi({
    id: 'submitted_total', category: 'conversion',
    label: 'Applications actually submitted',
    definition: 'pipeline entries that have ever reached applied, responded, interviewing or offer',
    value: submitted, unit: 'applications', target: null, direction: 'up',
    note: 'The only number that produces an interview. Everything else in this file is upstream of it.',
  }));

  out.push(kpi({
    id: 'kits_built_unsent', category: 'conversion',
    label: 'Finished kits built and never sent',
    definition: 'pipeline entries in kit_ready: the resume is written, attested, rendered and in Drive',
    value: funnel.kit_ready, unit: 'kits', target: 0, direction: 'down',
    note: 'The most expensive state in the system. Everything has been spent except the click.',
  }));

  out.push(kpi({
    id: 'oldest_unsent_kit_days', category: 'conversion',
    label: 'Age of the oldest unsent kit',
    definition: 'days since the oldest kit_ready entry last entered that state',
    value: stalled.length ? stalled[0].days_waiting : 0, unit: 'days', target: 7, direction: 'down',
    note: 'A Bay Area requisition is commonly refilled or pulled inside 30 days, so an ageing kit is not merely idle, it is decaying.',
  }));

  /**
   * Is the resume SHE would actually open the current one?
   *
   * Found on 2026-08-19: a resume delivered to Drive was the wrong track, and nothing
   * noticed until a session happened to compare it by hand. `deliveryRows` is optional
   * because computing it requires walking the applications/ directory, which kpi.mjs's
   * CLI does and a unit test may not want to; passing null reports this KPI as unmeasured
   * rather than silently green.
   */
  if (deliveryRows) {
    /**
     * TWO NUMBERS, because `skip` used to mean two opposite things and this filter believed it.
     *
     * `action !== 'skip'` read a kit with NO RESUME AT ALL as delivered and healthy, since
     * `planDelivery` returned `skip` both for "Drive already holds this exact content" and for
     * "tailoring has not run". Measured 2026-09-07: the Waymo kit had been `kit_ready` for 29
     * days holding no resume.json, no resume.txt and no drive.json, and this KPI counted it
     * green while the stall banner told her the resume was written and waiting in Drive.
     *
     * They are graded apart because they are not the same defect and they do not have the same
     * fix. A stale Drive copy means re-upload; an untailored kit means the expensive work the
     * stall alarm claims is finished was never done, so the kit is not ready in the only sense
     * the word is used anywhere else in this system.
     */
    const stale = deliveryRows.filter(r => r.action === 'create' || r.action === 'replace');
    out.push(kpi({
      id: 'resumes_stale_in_drive', category: 'integrity',
      label: 'Resumes in Drive that do not match the current kit',
      definition: 'kits whose local resume.txt content differs from what drive.json records as delivered (or was never delivered at all)',
      value: stale.length, unit: 'kits', target: 0, direction: 'down',
      note: 'Found once by luck (2026-08-19, the wrong-track Google resume). This is the check that replaces luck. `node engine/resume-delivery-status.mjs` names each one and what to do.',
    }));
    const untailored = deliveryRows.filter(r => r.action === 'untailored');
    out.push(kpi({
      id: 'kits_never_tailored', category: 'integrity',
      label: 'Kits marked ready that have no tailored resume at all',
      definition: `${APPLICATIONS_DIR_REL}/<dir>/ with no resume.txt, while the ledger calls the kit ready`,
      value: untailored.length, unit: 'kits', target: 0, direction: 'down',
      note: 'Worse than a stale Drive copy and it used to read as healthy: `skip` meant both "already delivered" and "never started". The stall alarm calls these finished work and tells the candidate the only remaining step is hers, which for these is not true.',
    }));
  }

  /**
   * THE DEFECT NUMBER, and it is measured on the ARTIFACT rather than on the corpus.
   *
   * These two were one metric in the first draft of this file and it measured the wrong thing.
   * "Apply-band roles she has already worked" is not a defect: those requisitions are open,
   * they score well, and she genuinely is working on them. It is a supply fact and it will
   * never be zero while she has live kits, so grading it would have put a permanent red on a
   * healthy campaign, which is rule 3 of this file violated by this file.
   *
   * The defect is narrower and it lives in `data/digest/latest.md`: does the document she
   * opens list those roles under "Apply now" as though they were new work? That is what the
   * 2026-08-27 review found, and it is the only version of this question with a right answer
   * of zero. So it is read off the rendered artifact, which is also the only way to catch a
   * renderer that stops honouring the split.
   */
  out.push(kpi({
    id: 'digest_reproposes_worked_roles', category: 'conversion',
    label: 'Worked roles the digest still lists under "Apply now"',
    definition: 'pick codes in latest.md\'s Apply-now section whose pipeline state is past shortlisted',
    value: digestReproposals(latestDigest, stamped, pipeline), unit: 'roles', target: 0, direction: 'down',
    note: 'Read from the rendered document, not from the corpus, because the document is what the candidate acts on.',
  }));

  out.push(kpi({
    id: 'apply_band_already_worked', category: 'conversion',
    label: 'Apply-band roles the candidate is already working on',
    definition: 'roles scoring into the apply band whose pipeline state is past shortlisted',
    value: applyBand.length - coldApplyBand.length, unit: 'roles', target: null, direction: 'flat',
    note: 'Context, not a defect: these are open requisitions the candidate has kits for. They belong in the "Already yours" section, not in the apply band.',
  }));

  out.push(kpi({
    id: 'apply_band_fresh_opportunity', category: 'conversion',
    label: 'Apply-band roles that are new work',
    definition: 'apply-band roles with no campaign record, the size of what the candidate could start today',
    value: coldApplyBand.length, unit: 'roles', target: null, direction: 'up',
  }));

  const stats = responseStats(pipeline, nowISO);
  out.push(kpi({
    id: 'response_rate', category: 'conversion',
    label: 'Employers who came back',
    definition: 'responded/interviewing/offer over everything submitted',
    value: stats.rate == null ? null : Math.round(stats.rate * 1000) / 10, unit: '%',
    target: null, direction: 'up', sample: stats.submitted,
    note: `Never graded under ${MIN_SAMPLE} submissions: a rate of zero reads as "the candidate applies and nobody answers", which is a different and much more discouraging claim than "the candidate has not applied yet".`,
  }));

  /* ── 2. INTEGRITY. A number nobody can trust is worse than no number. ──────────────── */

  out.push(kpi({
    id: 'orphan_kits', category: 'integrity',
    label: 'Kits on disk the ledger does not claim',
    definition: `${APPLICATIONS_DIR_REL}/ directories with no matching pipeline entry`,
    value: kitDirs.filter(d => !claimedBy(pipeline, d)).length, unit: 'kits', target: 0, direction: 'down',
    note: 'Invisible to the stall alarm. The last two found this way were synthetic rows a --fixtures run had committed.',
  }));

  out.push(kpi({
    id: 'ledger_rows_unmatched', category: 'integrity',
    label: 'Tracked requisitions the corpus no longer holds',
    definition: 'pipeline keys absent from jobs.json: the req closed, or stopped matching',
    value: campaign.unmatched_keys.length, unit: 'rows', target: 0, direction: 'down',
    note: 'A kit for a closed requisition is dead work, and the stall clock keeps counting days on it.',
  }));

  out.push(kpi({
    id: 'ledger_rows_unreadable', category: 'integrity',
    label: 'Ledger rows in a state no reader matches',
    definition: 'pipeline entries whose state is not in PIPELINE_STATES',
    value: unreadableRows(pipeline).length, unit: 'rows', target: 0, direction: 'down',
  }));

  /**
   * Does the committed corpus agree with the rule the code currently applies?
   *
   * Distinct from `reproposed_apply_band` on purpose. That one asks what is TRUE; this one asks
   * whether the artifact she opens has been rebuilt since the rule changed. A corpus written
   * before a banding change is not wrong, it is stale, and the two failures need different
   * responses: one is a bug, the other is a scout run.
   */
  const stale = rows.filter((j, i) => {
    const want = pickLetter(stamped[i], T.apply, T.apply_with_referral);
    return String(j.pick_id ?? '')[0] !== want;
  });
  out.push(kpi({
    id: 'pick_code_band_agreement', category: 'integrity',
    label: 'Pick codes whose letter matches the band it names',
    definition: 'published pick_id letters that equal what pickLetter() mints for the same row today',
    value: pct(rows.length - stale.length, rows.length), unit: '%', target: 100, direction: 'up',
    note: 'Below 100 means the corpus predates the current banding rule and the next scout sweep restates it. The legend the candidate reads promises what the letter means.',
  }));

  out.push(kpi({
    id: 'corpus_campaign_stamp_current', category: 'integrity',
    label: 'Corpus carries campaign stamps',
    definition: 'whether jobs.json was written by a run that joined the campaign ledger',
    value: jobs?.counts && 'in_flight' in jobs.counts ? 100 : 0, unit: '%', target: 100, direction: 'up',
    note: 'A corpus written before 2026-08-27 answers correctly here only after the next sweep.',
  }));

  /**
   * Redundant CARDS, not redundant requisitions.
   *
   * The first draft counted company + title + office collisions and reported 43. That number
   * is wrong in the direction that matters: Adobe carries three separate "Senior Product
   * Manager" requisitions whose descriptions differ by two thousand characters, and calling
   * those duplicates would have argued for hiding two real openings. Twenty-five of the thirty
   * collision groups were of that kind. The description fingerprint is the honest test, and it
   * finds 8 groups and 10 redundant rows. See lib/openings.mjs.
   *
   * Target zero is about the RENDERING, and it is reached by folding rather than deleting: the
   * requisitions stay in the corpus, the codes stay pickable, and the card says how many
   * openings it stands for.
   */
  /**
   * Measured over the rows the digest actually turns into CARDS, which is the cold in-box set.
   *
   * Like for like, and the first version was not: it counted redundancy across the whole corpus
   * and compared it to a folded count taken from the carded subset, so it reported two phantom
   * duplicates that were Oracle rows in the location-unclear list. That list is one line per
   * role with its own cap, not a card, so folding there buys nothing and counting it as a
   * defect would have made this KPI permanently and wrongly red.
   */
  const carded = countRedundant(actionable.filter(j => j.geo?.verdict === 'in_box'));
  const all = countRedundant(rows);
  out.push(kpi({
    id: 'unfolded_duplicate_cards', category: 'integrity',
    label: 'Requisitions that would each take their own card',
    definition: 'redundant rows among the cards the digest renders, minus those the corpus records as folded',
    value: Math.max(0, carded.redundant - (jobs?.counts?.folded_openings ?? 0)), unit: 'cards', target: 0, direction: 'down',
    note: `${all.redundant} requisition(s) in ${all.groups} group(s) across the whole corpus are the same posting opened more than once, ${carded.redundant} of them among the cards. Folding is a rendering fact; nothing leaves the corpus.`,
  }));

  /* ── 3. TRUTHFULNESS. This system's product is advice. ─────────────────────────────── */

  const dated = rows.filter(j => j.posted_at);
  const censored = dated.filter(j => j.posted_at_precision === PRECISION.AT_LEAST);
  const unmarked = dated.filter(j => j.posted_at_precision == null);

  out.push(kpi({
    id: 'dates_published_as_stated', category: 'truthfulness',
    label: 'Rows carrying the employer\'s own posted date',
    definition: 'rows with a posted_at, over the whole corpus',
    value: pct(dated.length, rows.length), unit: '%', target: null, direction: 'flat',
    note: 'Context, not a target. Many boards publish no date, and the fix for that is to say so, not to invent one.',
  }));

  out.push(kpi({
    id: 'dates_censored_unmarked', category: 'truthfulness',
    label: 'Dated rows carrying no precision at all',
    definition: 'rows with a posted_at and no posted_at_precision, so a floor is indistinguishable from a date',
    value: unmarked.length, unit: 'rows', target: 0, direction: 'down',
    note: 'Every consumer reads an unmarked date as exact. 60 of 354 dated rows were floored "30+ days" values before this was carried.',
  }));

  out.push(kpi({
    id: 'dates_that_are_floors', category: 'truthfulness',
    label: 'Dated rows whose date is a floor, correctly marked',
    definition: 'rows with posted_at_precision at_least: the employer said "30+ days", true age unknown and larger',
    value: censored.length, unit: 'rows', target: null, direction: 'flat',
    note: 'Not a defect once marked. Reported because it sizes how much of the corpus has an unknown true age.',
  }));

  /**
   * How concentrated is the in-box supply, and in which track?
   *
   * This used to be `lowest_priority_track_share`, hard-wired to product-management with the
   * definition "priority 7 of 7" and a note reading "Open ledger row track-supply-vs-priority; the
   * call is the coach's". The coach made the call on 2026-09-07 (product-management became priority 1,
   * the ledger row closed) and the KPI went on printing all three claims, because every word of
   * them was a string literal nobody re-derived. Three ways to be wrong at once, and the scoreboard
   * is the one place that is supposed to say what is true now.
   *
   * So nothing here is quoted. The track is whichever holds the most in-box roles, and the note
   * states no priority and cites no ledger row: a priority lives in engine/profile/<profile>.json and
   * three callers build this scoreboard (kpi.mjs, notify-email.mjs, merge-data.mjs), so a claim
   * about it would be true in one writer of data/kpi.json and absent in another. The question it
   * answers is unchanged: how much of what she can apply to is one lane's vocabulary rather than
   * a judgement that the lane is where she should be.
   */
  const inBox = rows.filter(j => j.geo?.verdict === 'in_box');
  const byTrack = {};
  for (const j of inBox) byTrack[j.fit?.track ?? 'unknown'] = (byTrack[j.fit?.track ?? 'unknown'] ?? 0) + 1;
  const highEv = LANES.highEv.reduce((n, t) => n + (byTrack[t] ?? 0), 0);
  const [topTrack, topCount] = Object.entries(byTrack).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? [null, 0];
  out.push(kpi({
    id: 'largest_track_share', category: 'truthfulness',
    label: 'In-box share held by the single largest track',
    definition: 'in-box roles whose best track is the most common one, over all in-box roles; the track is named in the note',
    value: pct(topCount, inBox.length), unit: '%', target: null, direction: 'flat',
    note: topTrack
      ? `${topTrack} holds ${topCount} of ${inBox.length}. `
        + 'Vocabulary supply, not scoring weight: a broad title matches an enormous share of Bay Area postings.'
      : 'No in-box roles to measure.',
  }));

  out.push(kpi({
    id: 'high_ev_track_supply', category: 'truthfulness',
    label: 'In-box roles in the highest-EV lanes',
    definition: `in-box roles on ${LANES.highEv.join(' or ') || 'no lane (the profile names none in lanes.high_ev)'}, the tracks the strategy calls winnable now`,
    value: highEv, unit: 'roles', target: null, direction: 'up',
    note: 'The registry supplies these least and the candidate is most likely to win them. Registry work aimed here is the only option that increases what the candidate can apply to.',
  }));

  /* ── 4. COVERAGE. Last, on purpose. ───────────────────────────────────────────────── */

  out.push(kpi({
    id: 'feeds_answering', category: 'coverage',
    label: 'Employer feeds that answered',
    definition: 'health.companies_ok over health.companies_total',
    value: pct(health.companies_ok ?? 0, health.companies_total ?? 0), unit: '%', target: 90, direction: 'up',
  }));

  /**
   * Reported, not graded. A partial read at Apple, TikTok and Oracle is the per-employer wall
   * clock doing its job under a 41-term vocabulary, not a fault, and it is tracked as its own
   * ledger row. A target of zero here would sit permanently red and teach whoever reads this
   * file to skip the red lines, which is rule 3 of lib/kpi.mjs turned against itself.
   */
  out.push(kpi({
    id: 'employers_partly_read', category: 'coverage',
    label: 'Employers read only part-way',
    definition: 'health.truncated: a page failed or a cap was hit, so roles there may be missing',
    value: (health.truncated ?? []).length, unit: 'employers', target: null, direction: 'down',
    note: 'Any list produced from this run is incomplete by exactly this much, and should say so.',
  }));

  /**
   * The co-lead lanes' share of the search vocabulary an employer's wall clock cut off.
   *
   * `employers_partly_read` above says THAT a board was read part-way; this says whether the part
   * she never saw was her lead lanes. Apple, TikTok and Oracle each stopped partway through a
   * 41-term vocabulary and the cut tail was always the same, which until 2026-10-16 was
   * product-management (priority 1) because the terms followed array order, not her ranking.
   *
   * Class: KPI, allowed to be red (plan section 4.0). It is a statement about the campaign and
   * about this sweep's budget, not a structural fault the build can fix, so it is never a gate.
   * `null`, not 0, until a sweep has carried the accounting: nothing measured must not read as
   * nothing lost.
   */
  const termBudget = health.term_budget;
  const termLosses = termBudget?.measured ? leadTrackLosses(termBudget) : null;
  out.push(kpi({
    id: 'lead_track_terms_unreached', category: 'coverage',
    label: 'Employers that never asked a lead-track search term',
    definition: `health.term_budget: employers whose term sweep ended (budget spent, or the board stopped answering) before a ${LEAD_TRACKS.join(' / ')} term was queried`,
    value: termLosses ? termLosses.length : null, unit: 'employers', target: 0, direction: 'down',
    note: termLosses
      ? (termLosses.length
        ? termLosses.slice(0, 6).map(l => `${l.company} (${l.cut_reason ?? 'cut'}): ${l.terms.slice(0, 3).join(', ')}${l.terms.length > 3 ? ` +${l.terms.length - 3}` : ''}`).join(' | ')
        : 'every employer that sweeps by term reached all of its lead-track terms')
      : 'unmeasured until the first sweep after the term accounting landed; health.per_company[].term_accounting is the source',
  }));

  /**
   * WP-0.2a. Carried inventory rows older than 30 days that no board evidence confirms, as of NOW.
   *
   * Reporting only, and deliberately not a gate: "we are behind" is a statement about the clock
   * and the gate takes its clock from the artifact. The rows are FLAGGED and KEPT, never removed
   * (a `closed` in seen.json is sticky and silent), so this number is how an ageing board shows
   * up without anyone deleting anything. Without a target on purpose: the cure is a full read of
   * the employers named in `note`, and WP-0.2b decides the cadence once the cost is measured.
   */
  if (inventory) {
    const sc = staleCarried(inventory, { asOf: nowISO });
    const top = Object.entries(sc.by_employer).sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([id, n]) => `${id} ${n}`).join(', ');
    out.push(kpi({
      id: 'stale_carried_inventory_rows', category: 'coverage',
      label: 'Carried inventory rows older than 30 days',
      definition: 'box-inventory rows carried from an earlier read (employer not read in full since), '
        + 'older than 30 days at the time of this run, with no board_confirmed evidence',
      value: sc.total, unit: 'rows', target: null, direction: 'down',
      note: sc.total
        ? `${sc.carried} rows are carried in all; the oldest is ${sc.oldest_days} days old. By employer: ${top}.`
          + `${sc.legacy ? ' This inventory predates board evidence, so the count is an upper bound until the next sweep.' : ''}`
        : null,
    }));
  }

  out.push(hiddenRelevantKpi(audits));

  out.push(kpi({
    id: 'open_debt_rows', category: 'coverage',
    label: 'Open deficiencies in the work ledger',
    definition: 'data/coverage-debt.json rows not in a resolved state',
    value: (debt?.rows ?? debt?.deficiencies ?? []).filter(r => r.state && r.state !== 'resolved').length,
    unit: 'rows', target: null, direction: 'down',
  }));

  /**
   * The forcing function on the ledger (plan 61 cause C4, WP-0.5): rows that preserve thought and
   * have no clock. ONE threshold, ZERO_ATTEMPT_DAYS, for every tier, with tier 1 listed first.
   *
   * Red on purpose and allowed to stay red: a stale row is a statement about the campaign, not a
   * broken build (plan section 4.0), which is why this is a KPI and not a gate check. A row that
   * is deferred under a CTO signature is counted out and reported separately, so the way to turn
   * this green is to do the work or to sign a dated reason, never to stop looking.
   */
  const debtRows = debt?.rows ?? debt?.deficiencies ?? null;
  const zero = debtRows ? zeroAttemptRows(debtRows, nowISO, { days: ZERO_ATTEMPT_DAYS }) : null;
  out.push(kpi({
    id: 'zero_attempt_age', category: 'coverage',
    label: `Open ledger rows with no attempt for over ${ZERO_ATTEMPT_DAYS} days`,
    definition: `open (not resolved, not conceded) rows with zero attempts since their clock started (opened_at, or the last reopening), older than ${ZERO_ATTEMPT_DAYS} days, signed deferrals excluded`,
    value: zero ? zero.rows.length : null, unit: 'rows', target: 0, direction: 'down',
    note: zero
      ? (zero.rows.length
        ? `tier 1 first: ${zero.rows.slice(0, 8).map(r => `${r.id} (t${r.tier ?? '?'}, ${r.age_days == null ? 'age unknown, no opened_at' : `${r.age_days}d`})`).join(', ')}${zero.rows.length > 8 ? `, and ${zero.rows.length - 8} more` : ''}. Route to the CTO.`
        : 'every open row has an attempt or a signed deferral')
        + (zero.deferred.length ? ` Deferred under signature: ${zero.deferred.join(', ')}.` : '')
      : 'no ledger to read',
    detail: zero ? { threshold_days: ZERO_ATTEMPT_DAYS, rows: zero.rows, deferred: zero.deferred } : null,
  }));

  return out.sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category));
}

/**
 * The relevance audit's headline: of the in-box roles the title gate hides, what share would she
 * apply to, with a Wilson upper bound (master plan WP-2.2, layer L4).
 *
 * Silent until a REVIEWED audit exists. A sample that was drawn and fetched but never read
 * measures nothing, and printing a rate from it (or 0%) is the exact error this KPI exists to
 * catch in the other direction. So the states are distinct: no audit run; an audit run and not
 * yet reviewed; an audit run that failed; a reviewed audit. Every one but the last reads
 * "not measured", with the reason, so silence is never mistaken for a clean result.
 *
 * Reported, not graded: no target has been set (a target is a decision about how much a missed
 * role costs, and the plan leaves it to the measurement), so it never goes red.
 */
export function hiddenRelevantKpi(audits) {
  const { reviewed, others } = latestReviewedAudit(audits);
  const base = {
    id: 'hidden_relevant_rate', category: 'coverage',
    label: 'Hidden in-box roles the candidate would apply to (upper bound)',
    definition: 'of a seeded sample of fresh in-box requisitions the title gate hides, the share a reviewer scores at or '
      + 'above the referral bar; value is the sample rate, `upper_bound` the Wilson one-sided 95% limit (data/audits/)',
    unit: '%', target: null, direction: 'down',
  };
  if (!reviewed) {
    const latest = others[0] ?? null;
    const why = !latest
      ? 'no audit has been run (workflow audit-sample, or node engine/audit-sample.mjs)'
      : latest.status === 'unreviewed'
        ? `${latest.file} has a drawn sample (${latest.read ?? 0} bodies read) and no completed review, so it measures nothing yet`
        : `${latest.file} is ${latest.status}: ${(latest.problems ?? []).slice(0, 2).join('; ') || 'no detail'}`;
    return kpi({
      ...base, value: null, note: `not measured: ${why}`,
      extra: { upper_bound: null, unmeasured_label: 'not measured' },
    });
  }
  const pctOf = x => Math.round(x * 1000) / 10;
  const gap = reviewed.frame_incomplete_employers.length
    ? ` The frame is blind to ${reviewed.frame_incomplete_employers.length} employer(s) that drop URLs before any fetch `
      + `(${reviewed.frame_incomplete_employers.join(', ')}), so this does not cover them.`
    : '';
  const ambiguous = reviewed.frame_excluded_ambiguous
    ? ` ${reviewed.frame_excluded_ambiguous} row(s) with an unresolved location are outside the frame.`
    : '';
  const unread = reviewed.unreadable
    ? ` ${reviewed.unreadable} sampled role(s) could not be read; if every one were a miss the bound would be ${pctOf(reviewed.upper_if_unreadable_all_miss)}%.`
    : '';
  return kpi({
    ...base,
    value: pctOf(reviewed.rate), sample: reviewed.n,
    note: `${reviewed.k} miss(es) in ${reviewed.n} reviewed (${reviewed.file}, seed "${reviewed.seed}"): `
      + `Wilson one-sided 95% upper bound ${pctOf(reviewed.upper)}%.${unread}${ambiguous}${gap}`,
    extra: { upper_bound: pctOf(reviewed.upper), misses: reviewed.k, weighted_rate: reviewed.weighted_rate == null ? null : pctOf(reviewed.weighted_rate) },
  });
}

/**
 * How many worked roles does the rendered digest still list under "Apply now"?
 *
 * Reads the DOCUMENT, by pick code, because a corpus-level check cannot see a renderer that
 * stopped honouring the split. Returns null rather than 0 when there is no digest to read: an
 * unmeasured KPI and a passing one must never look the same.
 */
export function digestReproposals(digestText, rows, pipeline) {
  if (!digestText) return null;
  const section = (String(digestText).split('## ✅ Apply now')[1] ?? '').split('\n## ')[0];
  if (!section) return 0;
  const worked = new Set(Object.entries(pipeline ?? {})
    .filter(([, v]) => v && typeof v === 'object' && v.state && v.state !== 'shortlisted')
    .map(([k]) => k));
  return (rows ?? [])
    .filter(j => worked.has(j.key) && j.pick_id && section.includes(`\`${j.pick_id}\``))
    .length;
}

/** Is this kit directory claimed by the ledger, by dir name or by its own requisition key? */
function claimedBy(pipeline, dir) {
  for (const v of Object.values(pipeline ?? {})) {
    if (v && typeof v === 'object' && String(v.dir ?? '').replace(/^applications\//, '') === dir) return true;
  }
  return false;
}

/** The one line a caller should lead with, chosen by the same order the categories are in. */
export function headline(kpis) {
  const red = kpis.filter(k => k.status === 'red');
  if (red.length) return red[0];
  return kpis.find(k => k.id === 'submitted_total') ?? kpis[0];
}

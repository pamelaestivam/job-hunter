/**
 * outcomes.mjs: what happened AFTER the engine found the role.
 *
 * Why this exists
 * ---------------
 * The engine reads ~18,500 postings a run and scores them well. Then nothing happens.
 * Measured 2026-08-23, and it is the finding that opens `44-cto-brief.md`: of 26 tracked
 * roles, 21 are "not started" and NONE has been submitted through the engine. The top role
 * has had a finished, attested kit since 2026-08-08 and has been top-ranked for five
 * consecutive runs. Sixteen days. Nothing in the system noticed, because nothing in the
 * system was looking.
 *
 * That is the binding constraint, and it is not coverage. Every employer we light up
 * multiplies a number that is currently being multiplied by zero.
 *
 * So this module answers the three questions the corpus cannot:
 *
 *   1. What did she build and then not send?          stalledKits()
 *   2. Of what she DID send, what came back?          responseStats()
 *   3. Does any of it say something true about         readTargeting()
 *      where to aim next?
 *
 * The house rule that shapes every function here: **under five data points, say it is too
 * early and refuse to name a pattern.** `/log` step 5 states it, and the temptation to
 * read three events as a trend is exactly how a feedback loop starts lying to the person
 * relying on it. `enough` is returned beside every rate so a caller cannot quote the rate
 * without the sample size.
 *
 * Pure functions over a pipeline object. No I/O, no clock of their own: `nowISO` is always
 * passed in, so the suite can test a sixteen-day stall without waiting sixteen days.
 */

import { PIPELINE_STATES } from './store.mjs';
import { showable } from './liveness.mjs';

/** States that mean she has actually put an application in front of an employer. */
export const SUBMITTED_STATES = ['applied', 'responded', 'interviewing', 'offer'];

/** States that mean an employer has come back, whatever the answer was. */
export const RESPONDED_STATES = ['responded', 'interviewing', 'offer'];

/**
 * The sample below which this module refuses to name a pattern.
 * `/log` step 5: "Under 5 data points → say explicitly that it is too early to read, and
 * don't manufacture a pattern out of three events."
 */
export const MIN_SAMPLE = 5;

const DAY_MS = 864e5;

/** Whole days between two ISO timestamps, or null if either is unreadable. */
export function daysBetween(fromISO, toISO) {
  const a = Date.parse(fromISO);
  const b = Date.parse(toISO);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.floor((b - a) / DAY_MS);
}

/** Median of a numeric array, or null when empty. Even-length averages the two middles. */
export function median(xs) {
  const v = xs.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/**
 * Normalise the ledger into an array, tolerating the shapes a hand-edited JSON file grows.
 *
 * pipeline.json is deliberately plain JSON in git so a human can fix it with an editor
 * (store.mjs says so, and `advance` already defends against a hand-written entry with no
 * `history`). The same courtesy has to extend here: a malformed row must not take the
 * whole report down, because the report is what tells her an application is rotting.
 */
export function entriesOf(pipeline) {
  if (!pipeline || typeof pipeline !== 'object') return [];
  return Object.entries(pipeline)
    .filter(([, v]) => v && typeof v === 'object')
    .map(([key, v]) => ({ ...v, key: v.key ?? key }))
    .filter(e => typeof e.state === 'string' && PIPELINE_STATES.includes(e.state));
}

/**
 * Rows whose `state` is not a state. Reported rather than silently dropped.
 *
 * entriesOf() filters these out so a typo cannot corrupt a rate, but a row the reports
 * cannot see is exactly the kind of silent loss this repo keeps getting bitten by, so the
 * caller is told the row exists and is told its key.
 */
export function unreadableRows(pipeline) {
  if (!pipeline || typeof pipeline !== 'object') return [];
  return Object.entries(pipeline)
    .filter(([, v]) => !v || typeof v !== 'object' || !PIPELINE_STATES.includes(v.state))
    .map(([key, v]) => ({ key, state: (v && typeof v === 'object' ? v.state : undefined) ?? null }));
}

/** Count of entries in each pipeline state, every state present even at zero. */
export function funnelCounts(pipeline) {
  const counts = Object.fromEntries(PIPELINE_STATES.map(s => [s, 0]));
  for (const e of entriesOf(pipeline)) counts[e.state]++;
  return counts;
}

/** When did this entry first reach `state`? Reads `history`, which is append-only. */
export function firstReached(entry, state) {
  const h = Array.isArray(entry.history) ? entry.history : [];
  const hit = h.find(x => x && x.state === state && x.at);
  if (hit) return hit.at;
  // A hand-written row may carry the current state and no history for it.
  return entry.state === state ? (entry.updated_at ?? null) : null;
}

/**
 * When did this entry MOST RECENTLY enter `state`?
 *
 * Distinct from firstReached, and the distinction is load-bearing for the stall clock. A
 * kit can be rebuilt: kit_ready, then applied, then kit_ready again when the req is
 * reposted or the resume is retailored. Measuring the stall from the FIRST kit_ready
 * would report the age of a kit that has since been superseded, so the alarm would say
 * "60 days" about a kit built yesterday. Dwell time is always measured from the last
 * entry into the state.
 */
export function lastReached(entry, state) {
  const h = Array.isArray(entry.history) ? entry.history : [];
  for (let i = h.length - 1; i >= 0; i--) {
    if (h[i] && h[i].state === state && h[i].at) return h[i].at;
  }
  return entry.state === state ? (entry.updated_at ?? null) : null;
}

/** Has this entry ever been in `state`, now or historically? */
export function everReached(entry, state) {
  return firstReached(entry, state) !== null;
}

/**
 * Kits built and never sent, oldest first.
 *
 * THE function this module exists for. `kit_ready` means the resume is written, attested,
 * rendered, layout-checked and sitting in her Drive folder. Everything expensive is done
 * and the only remaining step is the one the system is forbidden to take for her (gate 5:
 * the human clicks submit). An entry parked here is the single most wasteful state in the
 * campaign, and until now nothing counted the days.
 *
 * A requisition also expires. A kit that sat long enough may be pointing at a closed req,
 * which is why `stale_risk` is flagged rather than left for her to discover on the form.
 */
export function stalledKits(pipeline, nowISO, days = 3, { jobs = null, liveness = null } = {}) {
  const inCorpus = jobs ? new Map((jobs.jobs ?? []).map(j => [j.key, j])) : null;
  const out = [];
  for (const e of entriesOf(pipeline)) {
    if (e.state !== 'kit_ready') continue;
    // lastReached, not firstReached: a rebuilt kit must be timed from the rebuild.
    const since = lastReached(e, 'kit_ready') ?? e.updated_at;
    const age = daysBetween(since, nowISO);
    if (age === null || age < days) continue;
    out.push({
      key: e.key,
      company: e.company ?? null,
      title: e.title ?? null,
      apply_url: e.apply_url ?? null,
      // The kit directory, so a caller can join resume-delivery status onto this row. The
      // stall banner asserts the resume is in her Drive folder, and only this join can tell
      // it whether the copy sitting there is the one the kit currently holds.
      dir: e.dir ?? null,
      resume_variant: e.resume_variant ?? null,
      score: Number.isFinite(e.score) ? e.score : null,
      kit_ready_at: since,
      days_waiting: age,
      // 30 days is well inside the window where a Bay Area req is commonly refilled or pulled.
      stale_risk: age >= 30,
      // The list's row first: its address is the one the posting has now. A check that found an earlier address dead says nothing about it.
      ...requisitionStanding(e.key, { inCorpus, liveness, nowISO, row: inCorpus?.get(e.key) ?? e }),
    });
  }
  return out.sort((a, b) => b.days_waiting - a.days_waiting);
}

/**
 * Kits that should be set aside as `ignored` (2026-11-04, "those old ones should already be
 * considered ignored"). A kit qualifies when it was never sent AND either has waited 30 days
 * (the same `stale_risk` line the stalled list already prints as "[req may have closed]") or
 * the employer's own board no longer offers the requisition. Pure; the caller writes the state.
 * Never touches an entry that is not `kit_ready`, so nothing she submitted can be ignored.
 */
export function staleKitsToIgnore(pipeline, nowISO, { days = 30, jobs = null, liveness = null } = {}) {
  return stalledKits(pipeline, nowISO, days, { jobs, liveness })
    .filter(k => k.stale_risk || REQ_STANDING_ALARMING.includes(k.req_status));
}

/**
 * Other applications at the same employer, so a session can SAY SO before building another
 * (the candidate and the coach, 2026-11-04: one application per company at a time "makes sense").
 * A warning, never a block: nobody has measured how recruiters read several applications, and
 * without reply feedback we cannot yet. The company is the key's prefix (`tiktok:7676...`).
 */
export function sameCompanyApplications(pipeline, key) {
  const company = String(key).split(':')[0];
  return entriesOf(pipeline)
    .filter(e => e.key !== key && String(e.key).split(':')[0] === company)
    .filter(e => SUBMITTED_STATES.includes(e.state) || e.state === 'kit_ready' || e.state === 'liked')
    .map(e => ({ key: e.key, title: e.title ?? null, state: e.state, track: e.track ?? null }));
}

/**
 * Is the requisition this kit points at still there? Answered from EVIDENCE, not from age.
 *
 * Found in the 2026-09-06 audit, and it is the most user-facing defect that pass turned up.
 * `stalledKits` is the highest-priority nudge in the whole system: the session hook opens with
 * it, `notify-email.mjs` puts it in the subject line, and `/status` leads on it. It urged her
 * to go and submit a requisition, 19
 * days waiting, printing the apply URL with nothing beside it. Meanwhile the system's own data
 * held two independent signals that the job was gone: `seen.json` had marked it
 * `closed: true` on the 2026-09-06 sweep after the board stopped listing it for eight days,
 * and `data/liveness.json` carried `unknown` because Google's af_initdata blob no longer
 * carries a record for that requisition id, which is precisely the dead-page signature the
 * 2026-09-05 incident added that check to catch.
 *
 * The reason it could not know is architectural rather than an oversight: `stalledKits` took
 * only `pipeline`, so the one signal available to it was the clock, and it proxied the
 * question with `stale_risk: age >= 30`. That proxy is silent at 19 days, and it is the wrong
 * instrument anyway when two direct answers are sitting in the same `data/` directory. It also
 * reinvented a rule that already has exactly one home: gate 3 says "one definition, and say
 * where it lives", and "may this row be put in front of her" lives in `showable()`.
 *
 * So this reuses `showable()` rather than restating it, and reports the corpus half beside it.
 * Deliberately conservative in the direction CLAUDE.md item 9 fixes hard: an `unknown` verdict
 * is NEVER called dead, because a 403, a timeout or a client-rendered page says something
 * about the server and nothing about the job. It is called `unconfirmed`, which is what it is,
 * and the caller tells her to check the link before spending time on the form rather than
 * deleting her kit for her.
 *
 * Both inputs are optional and the fields are absent without them, so every existing caller
 * keeps its current behaviour until it opts in. `stale_risk` stays exactly as it was: it
 * answers a different question (how long has this been rotting) and it is still the right
 * answer when no corpus is at hand.
 */
export function requisitionStanding(key, { inCorpus = null, liveness = null, nowISO = null, row = null } = {}) {
  if (!inCorpus && !liveness) return {};
  const verdict = liveness ? showable(key, liveness, { nowISO, row }) : null;
  const held = inCorpus ? inCorpus.has(key) : null;

  if (verdict && (verdict.state === 'gone' || verdict.state === 'closed')) {
    return { req_status: 'gone', req_note: `a fetch proved this requisition is no longer open (${verdict.why}). The kit cannot be sent; log it closed.` };
  }
  if (held === false) {
    return {
      req_status: 'unlisted',
      req_note: verdict && verdict.ok
        ? 'the employer\'s board stopped listing this requisition, though its posting page still answers. Open the link before spending time on the form.'
        : `the employer's board stopped listing this requisition and nothing has confirmed it is still open (${verdict?.why ?? 'no liveness verdict'}). Open the link before spending time on the form.`,
    };
  }
  if (verdict && !verdict.ok) {
    return { req_status: 'unconfirmed', req_note: `the board still lists it, but the last check is old (${verdict.why}). Re-run verify-live on it.` };
  }
  return { req_status: 'open', req_note: null };
}

/**
 * Which standings are worth WAKING somebody over, and which are routine.
 *
 * Graded deliberately, because gate 4's other half is that an alarm firing on healthy rows is
 * one nobody reads. `unconfirmed` means the board still carries the requisition and only our
 * own verdict has aged past FRESH_HOURS, which on the 2026-09-06 data was true of five of the
 * six stalled kits purely because verify-live last swept them 46 hours earlier. That resolves
 * itself on the next sweep and must not shout. `gone` and `unlisted` are different in kind:
 * the employer's own board no longer offers the job, which no amount of waiting fixes.
 */
export const REQ_STANDING_ALARMING = ['gone', 'unlisted'];

/**
 * Response statistics over everything she has actually submitted.
 *
 * `rate` is null, never 0, when nothing has been submitted: a rate of zero reads as "she
 * applies and nobody answers", which is a different and much more discouraging claim than
 * "she has not applied yet". Those two must never render the same.
 */
export function responseStats(pipeline, nowISO) {
  const all = entriesOf(pipeline);
  // Reaching ANY of these means the application went out, whether or not `applied` itself
  // was ever recorded. Requiring the literal `applied` step reported `submitted: 0` under
  // a funnel showing a live interview, because logging a role straight to `interviewing`
  // is a thing the corpus-seeding path explicitly supports: she tells us about it when the
  // recruiter calls, not when she clicked submit. SUBMITTED_STATES encoded this rule from
  // the start and nothing used it, which is how the two drifted apart.
  const submitted = all.filter(e => SUBMITTED_STATES.some(s => everReached(e, s)));
  const responded = submitted.filter(e => RESPONDED_STATES.some(s => everReached(e, s)));

  /** When the application went out: the earliest submitted-state stamp we have. */
  const submittedAt = e => SUBMITTED_STATES.map(s => firstReached(e, s)).filter(Boolean).sort()[0] ?? null;

  const lags = [];
  for (const e of responded) {
    const from = firstReached(e, 'applied');
    const to = RESPONDED_STATES.map(s => firstReached(e, s)).filter(Boolean).sort()[0];
    // Only measurable when `applied` was actually recorded. A role logged straight to
    // `interviewing` has no submit date, and inventing one from the response date would
    // report a zero-day turnaround, which is the flattering direction and the wrong one.
    const d = from ? daysBetween(from, to) : null;
    if (d !== null && d >= 0) lags.push(d);
  }

  // Waiting time on submissions nobody has answered yet. Without this the median lag is
  // survivorship bias wearing a number: it can only ever describe the employers that replied.
  const waiting = submitted
    .filter(e => !RESPONDED_STATES.some(s => everReached(e, s)))
    .map(e => daysBetween(submittedAt(e), nowISO))
    .filter(d => d !== null && d >= 0);

  return {
    submitted: submitted.length,
    responded: responded.length,
    rate: submitted.length ? responded.length / submitted.length : null,
    enough: submitted.length >= MIN_SAMPLE,
    median_days_to_response: median(lags),
    awaiting: waiting.length,
    median_days_waiting: median(waiting),
    offers: all.filter(e => everReached(e, 'offer')).length,
    interviews: all.filter(e => everReached(e, 'interviewing')).length,
  };
}

/**
 * Response rate split by one field of the entry, e.g. `resume_variant` or `track`.
 *
 * This is the feedback the CTO brief names as missing: nothing anywhere tells her whether
 * the eval-analyst resume converts better than the marketing one. Each bucket carries its
 * own `enough`, because an aggregate that clears five while every bucket holds two is the
 * exact shape that invites a false read.
 */
export function byDimension(pipeline, field, nowISO) {
  const buckets = new Map();
  for (const e of entriesOf(pipeline)) {
    // Same rule as responseStats, and it has to be the same rule: a per-dimension split
    // that counted a different population than the total would not sum to it.
    if (!SUBMITTED_STATES.some(s => everReached(e, s))) continue;
    const k = e[field] ?? 'unknown';
    if (!buckets.has(k)) buckets.set(k, {});
    buckets.get(k)[e.key] = e;
  }
  const out = [];
  for (const [value, sub] of buckets) {
    const s = responseStats(sub, nowISO);
    out.push({ value, submitted: s.submitted, responded: s.responded, rate: s.rate, enough: s.enough });
  }
  return out.sort((a, b) => b.submitted - a.submitted);
}

/**
 * The honest read on targeting: a list of statements that are TRUE of this data.
 *
 * Every statement carries `confident`. A caller that renders an unconfident line must mark
 * it as provisional, and `apply.mjs` does. This function will return an empty list rather
 * than reach for something to say, which is the intended behaviour on a young campaign.
 */
export function readTargeting(pipeline, nowISO) {
  const notes = [];
  const stats = responseStats(pipeline, nowISO);
  const stalled = stalledKits(pipeline, nowISO, 3);

  // The loudest thing first, and it needs no sample size to be true: it is a fact about
  // work already paid for and not yet spent.
  if (stalled.length) {
    const worst = stalled[0];
    notes.push({
      confident: true,
      kind: 'stalled',
      text: `${stalled.length} finished kit${stalled.length > 1 ? 's are' : ' is'} built and unsent, the oldest ${worst.days_waiting} days (${worst.company ?? worst.key}). The resume is written and in Drive; the only remaining step is hers.`,
    });
  }

  if (!stats.submitted) {
    notes.push({
      confident: true,
      kind: 'no-submissions',
      text: 'Nothing has been submitted through the engine yet, so there is no response data to read. Every targeting number below is unmeasured, not zero.',
    });
    return notes;
  }

  if (!stats.enough) {
    notes.push({
      confident: false,
      kind: 'too-early',
      text: `${stats.submitted} application${stats.submitted > 1 ? 's' : ''} submitted, which is under the ${MIN_SAMPLE} needed to read anything into a rate. Too early to retarget.`,
    });
    return notes;
  }

  if (stats.responded === 0) {
    notes.push({
      confident: true,
      kind: 'zero-response',
      text: `${stats.submitted} submitted and zero responses. That is enough to say the current targeting or the resume top-third is not landing, and it is worth changing one of them deliberately rather than sending more of the same.`,
    });
  } else {
    notes.push({
      confident: true,
      kind: 'rate',
      text: `${stats.responded} of ${stats.submitted} submissions drew a response (${Math.round(stats.rate * 100)}%)${stats.median_days_to_response !== null ? `, median ${stats.median_days_to_response} days to reply` : ''}.`,
    });
  }

  // Per-dimension reads, only where the bucket itself clears the bar.
  for (const field of ['resume_variant', 'track']) {
    const rows = byDimension(pipeline, field, nowISO).filter(r => r.enough);
    if (rows.length < 2) continue;
    const ranked = rows.slice().sort((a, b) => b.rate - a.rate);
    if (ranked[0].rate > ranked[ranked.length - 1].rate) {
      notes.push({
        confident: true,
        kind: `by-${field}`,
        text: `By ${field.replace('_', ' ')}: ${ranked[0].value} responds best at ${Math.round(ranked[0].rate * 100)}% of ${ranked[0].submitted}, against ${ranked[ranked.length - 1].value} at ${Math.round(ranked[ranked.length - 1].rate * 100)}% of ${ranked[ranked.length - 1].submitted}.`,
      });
    }
  }

  return notes;
}

/**
 * Kit directories on disk that no pipeline entry claims.
 *
 * Found in review, 2026-08-24, and it is the failure shape this repo keeps getting bitten
 * by: `applications/` held four kits and `pipeline.json` held two. `/status` is told to
 * read the directory listing, so it would have reported four kits built. The two extras
 * turned out to be synthetic leftovers (sequential ids R0099 and R0100, apply URLs that
 * resolve to nothing, and absent from both jobs.json and seen.json), so nothing real was
 * lost this time.
 *
 * The general case is what matters. A kit that gets built and never reaches the ledger is
 * invisible to the stall alarm, which means the single most expensive state in the
 * campaign has a blind spot. Reconciling the two is cheap and it fails loudly.
 *
 * @param dirs      directory names under applications/
 * @param pipeline  the ledger
 * @param keyOf     dirname -> requisition key, from that kit's own job.json
 */
export function orphanKits(dirs, pipeline, keyOf) {
  const tracked = new Set(Object.keys(pipeline ?? {}));
  for (const e of entriesOf(pipeline)) if (e.dir) tracked.add(e.dir.replace(/^applications\//, ''));
  return (dirs ?? [])
    .filter(d => !tracked.has(d))
    .map(d => ({ dir: d, key: keyOf ? keyOf(d) : null }))
    .filter(o => !o.key || !tracked.has(o.key));
}

/**
 * Everything a status renderer needs, in one call, so two callers cannot drift apart.
 */
export function outcomeReport(pipeline, nowISO, stallDays = 3) {
  return {
    generated_at: nowISO,
    counts: funnelCounts(pipeline),
    stalled: stalledKits(pipeline, nowISO, stallDays),
    stats: responseStats(pipeline, nowISO),
    by_resume_variant: byDimension(pipeline, 'resume_variant', nowISO),
    by_track: byDimension(pipeline, 'track', nowISO),
    notes: readTargeting(pipeline, nowISO),
    unreadable: unreadableRows(pipeline),
  };
}

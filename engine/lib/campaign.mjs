/**
 * campaign.mjs: the ONE definition of the candidate's relationship to a requisition.
 *
 * Why this exists
 * ---------------
 * `data/pipeline.json` is the only record of what she has actually done, and until
 * 2026-08-27 nothing on the reading side of the system opened it. Measured that morning
 * against the committed corpus: `data/digest/latest.md` listed six roles under "Apply now"
 * whose kits were already built, and one that she had submitted the same day.
 * `shortlist.mjs` wrote "not started" into the shared tracker beside all of them.
 *
 * The compensation was a paragraph in the session-start hook telling the model not to
 * re-propose them. That is delivery gate 3's exact failure: one rule, two definitions, and
 * one of them is a human's memory. So the rule moves here, once, and every consumer reads
 * it off the corpus instead of deriving it a second time.
 *
 * What this module is NOT
 * -----------------------
 * It never writes. It never opens a file. `annotate()` is handed a pipeline object and an
 * array of jobs and stamps a field; the clock is always passed in, so the suite can test a
 * sixteen-day stall without waiting sixteen days. Everything about persistence stays in
 * store.mjs, which is the module that already owns it.
 */

import { PIPELINE_STATES } from './store.mjs';

/**
 * The four things a requisition can be to her, and the only vocabulary any consumer sees.
 *
 * Deliberately coarser than PIPELINE_STATES. A consumer that needs to know "may she still
 * apply to this" must not have to enumerate eight states and get one of them wrong; that
 * enumeration is what this module exists to stop being copied around.
 */
export const DISPOSITION = {
  OPEN: 'open',             // nothing has happened, or the engine merely surfaced it
  IN_FLIGHT: 'in_flight',   // she said yes, or a kit is built. Work is done and unsent
  SUBMITTED: 'submitted',   // it is in front of an employer
  CLOSED: 'closed',         // finished, whatever the answer was
};

/**
 * Pipeline state to disposition. Exhaustive over PIPELINE_STATES by assertion, not by hope:
 * `assertTotal()` below fails the suite if a state is ever added without a mapping, because
 * an unmapped state would silently fall through to `open` and put a submitted application
 * back on her apply list. That is the very defect this file was written for.
 */
const BY_STATE = {
  shortlisted: DISPOSITION.OPEN,
  liked: DISPOSITION.IN_FLIGHT,
  kit_ready: DISPOSITION.IN_FLIGHT,
  applied: DISPOSITION.SUBMITTED,
  responded: DISPOSITION.SUBMITTED,
  interviewing: DISPOSITION.SUBMITTED,
  offer: DISPOSITION.SUBMITTED,
  closed: DISPOSITION.CLOSED,
  // Set aside, never sent (the candidate and the coach, 2026-11-04: "those old ones should already be considered
  // ignored"). Closed for every consumer, so the digest never re-proposes it: the headline test counts any
  // ledger entry past `shortlisted` as work she has already done. `apply.mjs log <key> liked` brings one back.
  ignored: DISPOSITION.CLOSED,
};

/** Every pipeline state that has no mapping here. Must always be empty. */
export function unmappedStates() {
  return PIPELINE_STATES.filter(s => !(s in BY_STATE));
}

export function dispositionOf(state) {
  return BY_STATE[state] ?? null;
}

/**
 * May she still be told to apply to this, cold, today?
 *
 * Takes the whole campaign record rather than a bare disposition, and that is deliberate:
 * three different things map to a null disposition and only two of them are safe. A role the
 * ledger has never heard of is hers to take. A row in a state no reader recognises is NOT,
 * because we do not know what it is, and defaulting an unreadable row to "go ahead and apply"
 * is the same class of silent fall-through this module was written to remove. The first
 * version of this function took the disposition alone and got exactly that wrong.
 *
 * `open` yes. Everything else no, and for different reasons: in_flight because the expensive
 * work is already done and telling her to start again wastes the only thing this system
 * spends, which is her afternoon; submitted and closed because the answer is simply no.
 */
export function isActionable(campaign) {
  if (campaign == null) return true;               // never tracked: hers to take
  if (typeof campaign === 'string') return campaign === DISPOSITION.OPEN;  // a bare disposition
  if (campaign.unreadable) return false;           // we do not know what this is. Do not advise
  return campaign.disposition === DISPOSITION.OPEN;
}

const DAY_MS = 864e5;

/**
 * How long has this entry been sitting in its current state?
 *
 * lastReached semantics, deliberately, and for the reason outcomes.mjs already documents:
 * a kit can legitimately be rebuilt, so measuring from the FIRST entry into a state would
 * report the age of a kit that has since been superseded.
 */
function daysInState(entry, nowISO) {
  const h = Array.isArray(entry.history) ? entry.history : [];
  let since = entry.updated_at ?? null;
  for (let i = h.length - 1; i >= 0; i--) {
    if (h[i] && h[i].state === entry.state && h[i].at) { since = h[i].at; break; }
  }
  const a = Date.parse(since);
  const b = Date.parse(nowISO);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return { since: since ?? null, days: null };
  return { since, days: Math.max(0, Math.floor((b - a) / DAY_MS)) };
}

/**
 * The campaign record for one requisition, or null when the ledger has never heard of it.
 *
 * `stalled` mirrors the threshold `apply.mjs stalled` already uses, so the digest and the
 * status command cannot disagree about which kits are rotting. It is a property of
 * in_flight work only: a submitted application waiting on an employer is not stalled, it is
 * waiting, and conflating the two would put an alarm on the one thing that is going right.
 */
export function campaignOf(entry, nowISO, stallDays = 3) {
  if (!entry || typeof entry !== 'object') return null;
  const disposition = dispositionOf(entry.state);
  // A row in a state no reader recognises is reported by outcomes.unreadableRows and must
  // not be guessed at here. Returning null would quietly mark it actionable, so it is
  // returned with a null disposition and callers treat that as "do not advise on this".
  if (!disposition) return { state: entry.state ?? null, disposition: null, unreadable: true };
  const { since, days } = daysInState(entry, nowISO);
  return {
    state: entry.state,
    disposition,
    since,
    days_in_state: days,
    dir: entry.dir ?? null,
    apply_url: entry.apply_url ?? null,
    stalled: disposition === DISPOSITION.IN_FLIGHT && days != null && days >= stallDays,
  };
}

/**
 * Stamp `campaign` onto every job the ledger knows about, and count what that changed.
 *
 * MUTATES the job rows, which is how the rest of scout.mjs already works (assignPickIds does
 * the same), and returns a counter block rather than a boolean. Gate 4: every gate needs a
 * counter on both sides of it, and this one moves roles out of the band she reads first.
 *
 * `applyThreshold` and `referralThreshold` are passed so the counters can say WHICH band a
 * row was moved out of. They are not used to decide anything: the disposition decides, and
 * the thresholds only describe where the row was standing when it did.
 */
export function annotate(jobs, pipeline, nowISO, { stallDays = 3, applyThreshold = null, referralThreshold = null } = {}) {
  const entries = pipeline && typeof pipeline === 'object' ? pipeline : {};
  const counts = {
    ledger_rows: Object.keys(entries).length,
    matched: 0,
    unmatched_keys: [],
    open: 0,
    in_flight: 0,
    submitted: 0,
    closed: 0,
    unreadable: 0,
    stalled: 0,
    moved_out_of_apply: 0,
    moved_out_of_referral: 0,
  };
  const byKey = new Map();
  for (const j of jobs ?? []) byKey.set(j.key, j);

  for (const j of jobs ?? []) {
    const c = campaignOf(entries[j.key], nowISO, stallDays);
    if (!c) continue;
    j.campaign = c;
    counts.matched++;
    if (c.unreadable) { counts.unreadable++; continue; }
    counts[c.disposition]++;
    if (c.stalled) counts.stalled++;
    if (!isActionable(c)) {
      const score = j.fit?.score ?? 0;
      if (applyThreshold != null && score >= applyThreshold) counts.moved_out_of_apply++;
      else if (referralThreshold != null && score >= referralThreshold) counts.moved_out_of_referral++;
    }
  }

  /**
   * Ledger keys the corpus cannot match.
   *
   * NOT noise. A kit built for a requisition that has since closed is dead work, and she has
   * no way to learn that from anywhere else: `apply.mjs stalled` will keep counting the days
   * on a req nobody can apply to any more. Named rather than counted, because the next action
   * differs per row.
   */
  for (const key of Object.keys(entries)) {
    if (!byKey.has(key)) counts.unmatched_keys.push(key);
  }
  return counts;
}

/**
 * Split a scored list into what she can act on and what is already in flight.
 *
 * One function, so the digest and the brief cannot draw the line in two places. Order is
 * preserved inside each half; ranking is not this module's business.
 */
export function partition(jobs) {
  const actionable = [];
  const inFlight = [];
  for (const j of jobs ?? []) {
    if (isActionable(j.campaign)) actionable.push(j);
    else inFlight.push(j);
  }
  return { actionable, inFlight };
}

/**
 * One short sentence naming what she already did, for a card that must not read as new work.
 *
 * Written here rather than in digest.mjs because `apply.mjs status` needs the same phrasing,
 * and two renderers describing the same ledger row differently is how a candidate stops
 * trusting either of them.
 */
export function describe(campaign) {
  if (!campaign || campaign.unreadable) return null;
  const d = campaign.days_in_state;
  const age = d == null ? '' : d === 0 ? ' today' : d === 1 ? ' yesterday' : ` ${d} days ago`;
  switch (campaign.state) {
    case 'shortlisted': return 'the engine has surfaced this before and you have not ruled on it';
    case 'liked': return `you said yes to this${age}, and the kit has not been built yet`;
    case 'kit_ready': return `the kit and the tailored resume were built${age}, so the only step left is yours`;
    case 'applied': return `you applied${age}`;
    case 'responded': return `they came back to you${age}`;
    case 'interviewing': return `you are interviewing${age}`;
    case 'offer': return `there is an offer on this${age}`;
    case 'closed': return `this one is closed${age}`;
    case 'ignored': return `you set this one aside${age}; it was never sent`;
    default: return null;
  }
}

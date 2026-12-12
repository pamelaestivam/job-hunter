/**
 * ledger-rules.mjs: what the work ledger's fields MEAN, defined once (WP-0.5).
 *
 * Three consumers ask questions about a ledger row: `debt.mjs` (the verbs and `--resume`),
 * `lib/kpi.mjs` (the scoreboard) and `gate.mjs` (the delivery gate). If each re-derived "how old
 * is this row's clock" or "has anyone asked for a second opinion" the three would drift, which is
 * exactly the failure delivery gate 3 exists for. So the definitions live here and are pure: no
 * I/O, no wall clock. Every function that needs a date is handed one.
 *
 * ## Fields this file defines
 *
 *   opened_at        when the row was opened (YYYY-MM-DD). May be MISSING on old rows; every
 *                    reader here tolerates that rather than crashing or silently dropping the row.
 *   reopened[]       { at, actor, why, prior }  appended by `--reopen`. The LAST one restarts the
 *                    row's clock, so a reopened row with no new attempt reads as untouched again.
 *   attempts[]       append only. May carry `actor` and `consult`.
 *   deferred_until   a date before which a zero-attempt row is excused. Counts only when
 *                    `approved_by` names a signer, because an unsigned deferral is just shelving.
 *   retest_after     a date by which a CONCEDED row must be measured again. At most 90 days.
 *   approved_by      who signed the deferral or the concession.
 *   signoffs[]       { at, actor, says }  appended by `--signoff`. Never edited.
 *   closure          { kind, ... }  the typed proof a row was closed on (lib/evidence.mjs).
 */
import { LEDGER_APPROVERS, PEOPLE } from './paths.mjs';

/** Open rows with no attempt for longer than this are the forcing function's business. ONE number. */
export const ZERO_ATTEMPT_DAYS = 14;

/**
 * Attempts since the last consult before a row is flagged `unconsulted`.
 *
 * The coach, 2026-08-16: two failed attempts on one obstacle is the trigger to ask someone else.
 * The ledger's own rule 2 says to write an attempt down when it fails, so the TOOL must never
 * refuse to record one; the plan (WP-0.5) therefore flags the row at the third instead, and the
 * flag is cleared only by an attempt that names who or what was consulted.
 */
export const UNCONSULTED_AT = 3;

/** Longest a deferral or a concession may run before it must be looked at again. */
export const MAX_HORIZON_DAYS = 90;

/** Who may sign a deferral, a stop-list item or a concession. Bookkeeping, not authentication. */
export const SIGNERS = ['cto', ...LEDGER_APPROVERS, ...PEOPLE.filter(p => !LEDGER_APPROVERS.includes(p))];

/** States in which a row is still somebody's work. `conceded` is parked, resolved is done. */
export const WORKING_STATES = ['blocked', 'investigating', 'hypothesis_ready', 'awaiting_probe'];

const DAY = 86_400_000;
const dayOf = iso => {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(iso ?? ''));
  if (!m) return null;
  const t = Date.parse(`${m[1]}T00:00:00Z`);
  return Number.isNaN(t) ? null : Math.floor(t / DAY);
};

/** Whole days from `from` to `to`; null if either is not a date. Accepts a date or an ISO timestamp. */
export function daysBetween(from, to) {
  const a = dayOf(from), b = dayOf(to);
  return a == null || b == null ? null : b - a;
}

/** `date` plus n days, as YYYY-MM-DD. */
export function addDays(date, n) {
  const d = dayOf(date);
  return d == null ? null : new Date((d + n) * DAY).toISOString().slice(0, 10);
}

/** Is the row still open work (not done, not parked)? */
/**
 * What an attempt concluded. The ledger's own writer (`--attempt --result`) always sets `result`,
 * but three rows written by hand on 2026-08-24 carry the same text under `outcome`, and a renderer
 * that read only `result` printed "offline suite -> undefined" into the resume point. One reader,
 * so no render site can disagree about it; an attempt with neither says so in words.
 */
export const attemptResult = a => a?.result ?? a?.outcome ?? '(no result recorded)';

export const isWorking = row => row.state !== 'resolved' && row.state !== 'conceded';

/** The date this row's clock started: the last reopening if there is one, else opened_at (maybe null). */
export function clockStart(row) {
  const re = Array.isArray(row.reopened) && row.reopened.length ? row.reopened[row.reopened.length - 1].at : null;
  return re ?? row.opened_at ?? null;
}

/**
 * Attempts that count toward THIS stretch of work. After a reopening, what was tried before the
 * closure does not excuse the row from having been untouched since it was reopened.
 */
export function attemptsSinceClock(row) {
  const all = row.attempts ?? [];
  const reopenedAt = Array.isArray(row.reopened) && row.reopened.length ? row.reopened[row.reopened.length - 1].at : null;
  if (!reopenedAt) return all;
  return all.filter(a => String(a.at ?? '') >= reopenedAt);
}

/** Attempts recorded since the last one that carried a consult (all of them if none did). */
export function attemptsSinceConsult(row) {
  const all = row.attempts ?? [];
  let last = -1;
  all.forEach((a, i) => { if (a.consult) last = i; });
  return all.slice(last + 1);
}

/** Three or more attempts with nobody asked for a second perspective. */
export function isUnconsulted(row) {
  return isWorking(row) && attemptsSinceConsult(row).length >= UNCONSULTED_AT;
}

/** Is a signed deferral in force on `today`? An unsigned or lapsed one is not. */
export function isDeferred(row, today) {
  if (!row.deferred_until || !SIGNERS.includes(String(row.approved_by ?? '').toLowerCase())) return false;
  const left = daysBetween(today, row.deferred_until);
  return left != null && left >= 0;
}

/**
 * Open rows nobody has tried anything on for longer than `days`, tier 1 first.
 *
 * A row with no `opened_at` has no clock to measure, which is not the same as having a young one:
 * it is reported with `age_days: null` and counted, because a row that cannot show its age cannot
 * claim to be recent either. Silently dropping it would make the forcing function weakest on
 * exactly the rows with the worst bookkeeping.
 *
 * @returns {{ rows: Array, deferred: string[], total_zero_attempt: number }}
 */
export function zeroAttemptRows(rows, nowISO, { days = ZERO_ATTEMPT_DAYS } = {}) {
  const out = [];
  const deferred = [];
  let zero = 0;
  for (const r of rows ?? []) {
    if (!isWorking(r)) continue;
    if (attemptsSinceClock(r).length) continue;
    zero++;
    if (isDeferred(r, nowISO)) { deferred.push(r.id); continue; }
    const age = daysBetween(clockStart(r), nowISO);
    if (age == null || age > days) {
      out.push({ id: r.id, tier: r.tier ?? null, age_days: age, state: r.state, owner: r.owner ?? null });
    }
  }
  out.sort((a, b) =>
    (a.tier ?? 9) - (b.tier ?? 9)
    || (b.age_days ?? Infinity) - (a.age_days ?? Infinity)
    || a.id.localeCompare(b.id));
  return { rows: out, deferred, total_zero_attempt: zero };
}

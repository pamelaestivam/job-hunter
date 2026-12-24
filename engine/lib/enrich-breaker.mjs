/**
 * Per-employer circuit breaker for the detail-fetch stage (2026-11-05, Apple).
 *
 * The 2026-11-05 pulse got HTTP 436 from Apple's detail route on 115 roles in one run. The route had answered
 * 200 for the seven sweeps before and answers 200 again now, so it was a block window, and with no pause every
 * role that came after the first refusal was refused too. This keeps the stage from hammering an employer that
 * has just said "slow down", and gives the rows that were refused a second chance once the window has had time
 * to pass.
 *
 * Pure and clock-injectable: nothing here reads the wall clock or waits unless the caller hands it a `now` and
 * a `sleep`, which is how the suite proves it without a single real second.
 *
 *   isPaused(id)      true while the employer is inside a pause. The caller DEFERS the row instead of waiting, so a
 *                     block window at one employer never holds a shared worker slot that other employers need.
 *   defer(id, job)    put a row aside without a request; it is retried by the end-of-stage pass.
 *   record(id, job)   after a request: a throttle-class failure counts toward a pause, a success resets it.
 *   waitClear(id)     the end-of-stage pass waits here for a pause to run out before its one retry.
 *   retryList()       the rows refused or deferred for a throttle reason, in order, to be re-read once at the end.
 *   report()          the counters that go to health.json (both sides of the gate, CLAUDE.md 6b).
 */
// 520 to 524 are the CDN's "the host behind me is down" family (Workday answered 521 for 87 employers on 2026-11-14): a window, like 503.
// 403 is deliberately absent: a route that always answers 403 is a decision about us, not a window that will pass.
export const THROTTLE_STATUS = new Set([429, 436, 502, 503, 504, 520, 521, 522, 523, 524]);

/** The HTTP status a failed enrichment recorded, or null. enrichJob keeps only the message: "detail route HTTP 436 ...". */
export function throttleStatus(job) {
  if (!job?.enrich_failed) return null;
  const m = /HTTP (\d{3})/.exec(job.enrich_error ?? '');
  const n = m ? Number(m[1]) : null;
  return n && THROTTLE_STATUS.has(n) ? n : null;
}

/**
 * A 403 from an employer whose detail route already answered in this run (2026-12-24: NVIDIA, PayPal and Qualcomm answered 200 on most
 * detail requests and 403 on 121, 19 and 66; two refused NVIDIA rows answered 200 when asked once, 9 s apart). It is NOT a throttle: it
 * never pauses the employer and never enters report() (which decides who the held-body fill skips). The row only gets one retry in the
 * end-of-stage pass, spaced and bodiless rows first (second review 2026-12-24: pausing on it deferred most of NVIDIA unasked).
 */
export function softRefusal(job, { answeredBefore = false } = {}) {
  if (!job?.enrich_failed || !answeredBefore) return false;
  return /HTTP 403\b/.test(job.enrich_error ?? '');
}

export function createEnrichBreaker({ threshold = 3, basePauseMs = 15_000, maxPauseMs = 60_000, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const state = new Map();   // id -> { consecutive, pausedUntil, pauses, throttled, successes, retried }
  const refused = [];        // jobs refused for a throttle reason, in the order they were refused
  const soft = [];           // jobs refused with a 403 by a route that answered this run (softRefusal): one retry, no pause
  const get = id => state.get(id) ?? state.set(id, { consecutive: 0, pausedUntil: 0, pauses: 0, throttled: 0, deferred: 0, successes: 0, recovered: 0, gave_up: 0, soft: 0, fail_streak: 0, soft_recovered: 0, soft_failed: 0 }).get(id);
  return {
    isPaused(id) { return get(id).pausedUntil > now(); },
    defer(id, job) {
      get(id).deferred++;
      refused.push(job);
    },
    async waitClear(id) {
      const wait = get(id).pausedUntil - now();
      if (wait > 0) await sleep(wait);
    },
    record(id, job) {
      const s = get(id);
      const status = throttleStatus(job);
      if (status == null) {
        s.consecutive = 0;
        if (!job?.enrich_failed) s.successes++;
        else if (softRefusal(job, { answeredBefore: s.successes > 0 })) { soft.push(job); s.soft++; }
        return;
      }
      s.throttled++;
      s.consecutive++;
      refused.push(job);
      if (s.consecutive >= threshold) {
        s.pauses++;
        s.pausedUntil = now() + Math.min(maxPauseMs, basePauseMs * 2 ** (s.pauses - 1));
        s.consecutive = 0;
      }
    },
    retryList() { return [...refused, ...soft]; },
    /**
     * Mark a retried row's outcome. Three refused retries in a row end the retries for that employer (second review 2026-12-24: ending
     * on the first refusal meant one unlucky retry among many good ones stopped them all).
     */
    settle(id, job, ok) {
      const s = get(id);
      const isSoft = soft.includes(job);
      if (ok) { s.fail_streak = 0; if (isSoft) s.soft_recovered++; else s.recovered++; }
      else { s.fail_streak++; if (isSoft) s.soft_failed++; else s.gave_up++; }
    },
    gaveUp(id) { return get(id).fail_streak >= 3; },
    /** The soft refusals (softRefusal) and what their retry did, per employer. Kept out of report() on purpose. */
    softReport() {
      const out = {};
      for (const [id, s] of state) if (s.soft) out[id] = { refused: s.soft, recovered: s.soft_recovered, still_failed: s.soft_failed, not_retried: s.soft - s.soft_recovered - s.soft_failed };
      return out;
    },
    report() {
      const out = {};
      for (const [id, s] of state) if (s.throttled || s.pauses) out[id] = { throttled: s.throttled, deferred: s.deferred, pauses: s.pauses, recovered: s.recovered, still_failed: s.gave_up, ok: s.successes };
      return out;
    },
  };
}

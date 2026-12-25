/**
 * probe-merge.mjs: keep a SCOPED probe run from destroying the evidence it did not refresh.
 *
 * ## The failure this exists to prevent
 *
 * `node engine/probe.mjs --only=cisco,tiktok` wrote a `latest.json` containing five employers,
 * and the coverage ledger then reported Uber, Microsoft and LinkedIn as "never probed, candidate
 * descriptor needed". All three HAD been probed. Uber's row even carried a robots.txt decline,
 * which is a permanent finding about an employer's stated wish and not something a later round
 * can rediscover cheaply.
 *
 * That is evidence loss wearing the shape of a normal write: the file it produced looked
 * perfectly well-formed, so nothing raised an error and nobody noticed for a week.
 *
 * ## Why this is a MODULE and not four lines inside probe.mjs
 *
 * It was four lines inside probe.mjs, and the test that covered it re-implemented those four
 * lines in the test body and asserted against its own copy. That test passes whether or not
 * probe.mjs merges anything at all, which makes it a test of arithmetic rather than of this
 * repo. `probe.mjs` calls `main()` unconditionally at import, so a test could not reach the real
 * function without running a live probe; extracting it is what makes the behaviour testable at
 * all.
 */

/**
 * Fresh results merged over prior ones, by id, fresh winning, with one exception.
 *
 * ## The exception, and why it exists
 *
 * A `not_reached` row is a STUB, not a result: the round hit its own wall-clock budget before
 * getting to that employer, and `attempts` is empty. Review found that the caller only invoked
 * this merge for a SCOPED run (`--only`, `--from-health`, `--live-only`); an ordinary, unscoped
 * full run that hit its own deadline mid-walk was writing `payload.results = results` directly,
 * unmerged. That is the identical evidence-loss shape this module exists to prevent, just
 * reached from the other door: a `not_reached` stub for an employer with real prior evidence
 * (`resolved: true`, a working `descriptor`, a robots.txt decline) would silently overwrite it,
 * and the coverage ledger would report that employer as never probed.
 *
 * So a `not_reached` id is treated as MISSING from the fresh set for merge purposes: if prior
 * evidence exists for it, that evidence wins over the empty stub. If none exists, the stub is
 * kept, because `not_reached` is still real information (we did not get to this employer, as
 * opposed to absence, which reads as nothing was found).
 *
 * @param {Array} fresh   results from this run
 * @param {Array} prior   results from the previous evidence file
 * @returns {{results: Array, carried: number}}
 */
export function mergeProbeResults(fresh, prior) {
  const freshRows = fresh ?? [];
  const priorById = new Map((prior ?? []).map(r => [r.id, r]));

  const merged = freshRows.map(r => {
    const before = priorById.get(r.id);
    if (r.verdict === 'not_reached' && before) return before;
    // A transient refusal (429, 5xx, timeout) on every attempt says something about the server
    // that hour and nothing about whether the route or its mapping is right, so it must not erase
    // a prior confirmation. The prior row is kept, and the refusal is attached rather than
    // dropped, so the failed refresh stays visible.
    if (isTransientRefusal(r) && confirmedRoute(before)) {
      return { ...before, transient_refresh: { attempts: r.attempts, investigation: r.investigation ?? null } };
    }
    return r;
  });

  // A row this run never even LISTED (only relevant to a scoped run) is carried forward too.
  const freshIds = new Set(freshRows.map(r => r.id));
  const carried = (prior ?? []).filter(r => !freshIds.has(r.id));

  return { results: [...merged, ...carried], carried: carried.length };
}

/**
 * True when a fresh row learned nothing about the route: not resolved, at least one attempt, and
 * every attempt a rate limit, a server error or a timeout.
 *
 * Found 2026-10-03: the 2026-10-02 monthly probe got HTTP 429 from Microsoft's pcsx endpoint, and
 * that row replaced the 2026-09-06 row whose attempt had confirmed the mapping on a 200. Gate 2
 * reads latest.json only, so it reported Microsoft's descriptor as "never confirmed by a probe"
 * and turned master red over a rate limit. 401, 403 and robots declines are deliberately NOT
 * here: those can be a lasting stance by the employer, and a later round has to see them.
 */
export function isTransientRefusal(row) {
  const attempts = row?.attempts ?? [];
  if (row?.resolved || !attempts.length) return false;
  return attempts.every(a => {
    if (a.mapping || a.verdict === 'ok') return false;
    const status = Number(a.status);
    if (status === 429 || status >= 500) return true;
    return !a.status && /timeout|timed out|abort|ETIMEDOUT|ECONNRESET/i.test(String(a.error ?? ''));
  });
}

function confirmedRoute(row) {
  return Boolean(row?.resolved && (row.attempts ?? []).some(a => a.mapping || a.verdict === 'ok'));
}

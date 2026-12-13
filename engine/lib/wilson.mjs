/**
 * wilson.mjs: a proportion and the bound that makes it honest. Pure, no I/O.
 *
 * Why this exists
 * ---------------
 * The relevance audit (master plan WP-2.x, docs/21-relevance-audit-protocol.md) reads a seeded
 * sample of the roles the title gate hides and counts how many she would have applied to. A
 * point estimate from a sample that small is the "zero misses, so the gate is fine" mistake
 * wearing a number: 0 misses in 12 reads is 0%, and the true rate could still be one in four.
 * The bound is the claim; the rate is only context.
 *
 * Wilson, not the normal approximation. The normal ("Wald") interval collapses to [0, 0] at
 * k = 0, which is precisely the case this audit hopes to land in and precisely where a
 * collapsed interval says the most false thing. Wilson's upper bound at k = 0 is
 * z^2 / (n + z^2): honest, finite, and shrinking as clean reads accumulate.
 *
 * ## Which "95 percent"
 *
 * The plan says "Wilson 95% upper bound" and quotes two figures: zero misses in 30 reads bounds
 * the rate "only below about 10%", and getting "under 2%" needs "roughly 150" clean reads. Those
 * are the rule-of-three figures (3/30 = 10%, 3/150 = 2%), which is a ONE-SIDED 95% bound. This
 * module therefore defaults to the one-sided 95% upper limit (z = 1.6449), because the claim being
 * made is "the miss rate is no more than X", and a one-sided statement is the one that claim needs.
 *
 *     0 misses in 30   one-sided 95%: 8.3%    two-sided 95% endpoint: 11.3%
 *     0 misses in 150  one-sided 95%: 1.8%    two-sided 95% endpoint: 2.5%
 *     clean reads for under 2%:  one-sided 133,  two-sided 189
 *
 * The two-sided endpoint is stricter and is available by passing `Z_TWO_SIDED_95`. Whichever is
 * used is written into the audit file next to the number (`bound.method`), because a bound whose
 * confidence level is not stated cannot be compared with another one. The plan's "roughly 150"
 * is a safe round-up of the one-sided 133, and is NOT enough for the two-sided 189.
 */

/** One-sided 95%: P(rate <= upper) >= 0.95. */
export const Z_ONE_SIDED_95 = 1.6448536269514722;
/** Two-sided 95%: the endpoints of the central 95% interval. */
export const Z_TWO_SIDED_95 = 1.959963984540054;

/**
 * Wilson score interval for k successes in n trials.
 *
 * Returns null for n = 0: no sample is not a rate, and a caller must not be able to render 0%
 * from it (the same rule lib/kpi.mjs states about a rate under the minimum sample).
 *
 * @returns {{k:number, n:number, p:number, lower:number, upper:number, z:number}|null}
 */
export function wilson(k, n, { z = Z_ONE_SIDED_95 } = {}) {
  if (!Number.isInteger(n) || !Number.isInteger(k) || n < 0 || k < 0 || k > n) {
    throw new RangeError(`wilson: need integers with 0 <= k <= n, got k=${k} n=${n}`);
  }
  if (n === 0) return null;
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z / denom) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  // Clamped: floating point can land a hair outside [0, 1] at the boundaries, and k = 0 must
  // report a lower limit of exactly 0, not -1e-17.
  return {
    k, n, p,
    lower: k === 0 ? 0 : Math.max(0, centre - half),
    upper: k === n ? 1 : Math.min(1, centre + half),
    z,
  };
}

/** The upper limit alone, which is the number the KPI quotes. */
export const wilsonUpper = (k, n, opts) => wilson(k, n, opts)?.upper ?? null;

/**
 * The fewest clean reads (zero misses) that bring the upper bound to or under `target`.
 *
 * Answers "how big does the sample have to be" before anyone spends runner minutes on it, which
 * is the question the plan's 150 was standing in for. Searched, not derived, so it stays correct
 * if the interval ever changes.
 */
export function cleanReadsNeeded(target, { z = Z_ONE_SIDED_95, ceiling = 100_000 } = {}) {
  if (!(target > 0 && target < 1)) throw new RangeError('cleanReadsNeeded: target must be in (0, 1)');
  // Closed form for k = 0 (upper = z^2 / (n + z^2)), then confirmed against wilson() itself so
  // the two cannot disagree.
  let n = Math.max(1, Math.floor((z * z) * (1 / target - 1)) - 1);
  while (wilson(0, n, { z }).upper > target) {
    n++;
    if (n > ceiling) return null;
  }
  return n;
}

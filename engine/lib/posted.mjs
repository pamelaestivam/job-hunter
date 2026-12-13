/**
 * posted.mjs: the ONE reader of "when was this requisition posted", and the one place that
 * knows the difference between a date and a bound.
 *
 * Why this exists
 * ---------------
 * Workday does not publish a posting date. It publishes a phrase: "Posted Today", "Posted 5
 * Days Ago", "Posted 30+ Days Ago". The last of those is a CEILING with no floor, and until
 * 2026-08-27 `parseWorkdayPostedOn` turned it into an exact timestamp thirty days back and
 * handed it on as though the employer had written it.
 *
 * Measured on the committed corpus that morning: 60 of 354 dated rows, 17%, sat at exactly
 * thirty days. Not a distribution, a wall. Seven rows sat at 28 days and about six at each
 * neighbouring value. Every one of those 60 could be any age at all, and the corpus holds
 * requisitions up to 1,107 days old, so "posted a month ago" was frequently off by years.
 *
 * That number is not decorative. The coach asked for the posted date on 2026-08-14 precisely
 * because it is the one that tells her whether she is early or late, and `top20.md` prints it
 * in its own tracker column beside the first-seen date for exactly that reason. A floored
 * value in that column is worse than a blank one, because a blank prompts her to look.
 *
 * The repo already had the right precedent and this file just applies it consistently:
 * `lib/feeds.mjs` flags a Workday board total of exactly 2000 as `capped_report` rather than
 * believing it, because 2000 is where Workday censors the count. A relative date with a `+`
 * in it is the same censoring on a different field.
 *
 * The rule
 * --------
 * Never smooth a censored value into a precise one. Carry the bound and say which it is:
 *
 *   { at: '2026-07-28T…', precision: 'exact' }      the source stated a date
 *   { at: '2026-07-28T…', precision: 'at_least' }   the source stated a floor: posted ON OR
 *                                                   BEFORE this, true age unknown and larger
 *   null                                            the source said nothing
 *
 * The clock is a PARAMETER. `parseWorkdayPostedOn` read `Date.now()` inside itself, which is
 * the one thing every other stage of this pipeline is careful not to do: scout threads one
 * `nowISO` through fetching, sighting, scoring, naming and persistence so a run is
 * reproducible across a midnight boundary, and this function opted out of it silently.
 */

export const PRECISION = {
  EXACT: 'exact',
  /** The source gave a floor. The requisition is this old OR OLDER, and we cannot say more. */
  AT_LEAST: 'at_least',
};

/** Anything below ~3e10 is plainly seconds, not milliseconds. */
const EPOCH_MS_FLOOR = 3e10;

const UNIT_MS = {
  day: 864e5,
  week: 7 * 864e5,
  // Calendar months vary; 30 is what every board that writes "months ago" means by it, and a
  // value already declared imprecise does not get more honest by being computed more carefully.
  month: 30 * 864e5,
  year: 365 * 864e5,
};

/**
 * Parse whatever an ATS published into a bounded posting date.
 *
 * @param {string|number|null|undefined} value  the raw field
 * @param {number} nowMs                        the run's clock, threaded in, never read here
 * @returns {{at: string, precision: string}|null}
 */
export function parsePostedAt(value, nowMs = Date.now()) {
  if (value == null || value === '') return null;

  // Epoch, in seconds or milliseconds. Numeric and unambiguous, so it is exact.
  if (typeof value === 'number' || /^\d+$/.test(String(value).trim())) {
    const n = Number(value);
    const d = new Date(n < EPOCH_MS_FLOOR ? n * 1000 : n);
    return Number.isNaN(d.getTime()) ? null : { at: d.toISOString(), precision: PRECISION.EXACT };
  }

  const raw = String(value).trim();
  const t = raw.toLowerCase();

  /**
   * RELATIVE FORMS FIRST, and this order is load-bearing.
   *
   * `new Date('Posted 30+ Days Ago')` is Invalid Date, so the old code was safe by accident
   * on that one. It is not safe in general: Date's string parser accepts a startling range of
   * partial inputs, and a phrase that happens to begin with a month name would be parsed as a
   * date rather than recognised as prose.
   */
  if (/\btoday\b|\bjust posted\b/.test(t)) return { at: new Date(nowMs).toISOString(), precision: PRECISION.EXACT };
  if (/\byesterday\b/.test(t)) return { at: new Date(nowMs - UNIT_MS.day).toISOString(), precision: PRECISION.EXACT };

  // "30+ Days Ago", "5 days ago", "2 weeks ago", "3+ months ago".
  const m = t.match(/(\d{1,4})\s*(\+)?\s*(day|week|month|year)s?\b/);
  if (m) {
    const n = Number(m[1]);
    const censored = Boolean(m[2]);
    const ms = UNIT_MS[m[3]];
    if (!Number.isFinite(n) || !ms) return null;
    return {
      at: new Date(nowMs - n * ms).toISOString(),
      precision: censored ? PRECISION.AT_LEAST : PRECISION.EXACT,
    };
  }

  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : { at: d.toISOString(), precision: PRECISION.EXACT };
}

/**
 * Is this bound safe to compare against a recency cutoff?
 *
 * An `at_least` date is an UPPER bound on the posting date: the requisition is that old or
 * older. So `posted_at >= cutoff` is not evidence that it is recent, it is only evidence that
 * we cannot rule out that it is. Any filter that means "posted since X" has to know this or
 * it will quietly admit a three-year-old requisition to a sixty-day window.
 */
export function isPreciseEnoughToFilter(precision) {
  return precision !== PRECISION.AT_LEAST;
}

/** The tracker cell and any other place a human reads the date. Never invents precision. */
export function formatPostedDate(postedAt, precision) {
  if (!postedAt) return '';
  const day = String(postedAt).slice(0, 10);
  return precision === PRECISION.AT_LEAST ? `${day} or earlier` : day;
}

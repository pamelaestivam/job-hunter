/**
 * years-floor.mjs: what a posting's stated years floor means for HER, in one place.
 *
 * The candidate and the coach, 2026-11-04 ("Sure, why not"), after two independent reads of seven shipped
 * resumes named a stated years floor she cannot meet as the most common reason to be rejected
 * (six of seven postings). The role tables now say the floor beside the row, so nobody has to open
 * the posting to learn that a seat wants five years of work she does not have.
 *
 * The thresholds are measured, not guessed: her directly relevant stretches are about two years
 * (evaluation work 24 months, marketing-titled work 22 months, product-management titled work 0).
 * More than twice that is a long shot; up to twice that is a stretch; two or fewer is in her band.
 *
 * `fit.years_required` is the engine's own read of the posting and it MISSES floors written in prose
 * (top20-tables.mjs `entryTier` documents a "3+ years" it missed), so a missing figure says "not
 * stated" and never "no floor". This labels; it does not drop or re-rank anything.
 */

/** Years of directly relevant work she can show, for the thresholds below. */
export const RELEVANT_YEARS = 2;
/** More than twice her relevant years: a long shot. */
export const LONG_SHOT_FROM = RELEVANT_YEARS * 2 + 1; // 5
/** Above her band but within twice her relevant years: a stretch. */
export const STRETCH_FROM = RELEVANT_YEARS + 1; // 3

/** `{ years, label, kind }` for a corpus row. `kind` is one of: in_band, stretch, long_shot, not_stated. */
export function yearsFloor(job) {
  const years = Number.isFinite(job?.fit?.years_required) ? job.fit.years_required : null;
  if (years == null) return { years: null, label: 'not stated', kind: 'not_stated' };
  if (years >= LONG_SHOT_FROM) return { years, label: `${years}+ (long shot)`, kind: 'long_shot' };
  if (years >= STRETCH_FROM) return { years, label: `${years}+ (stretch)`, kind: 'stretch' };
  return { years, label: `${years}+`, kind: 'in_band' };
}

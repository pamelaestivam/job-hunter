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

import { existsSync, readFileSync } from 'node:fs';
import { profilePath } from './paths.mjs';

/**
 * Years of directly relevant work the candidate can show: the profile's `level.relevant_years` (moved here from a constant on
 * 2026-12-13, because another client's years are not hers). A profile without it gets the floor printed with no judgement.
 */
// Read once, through the one profile path. A missing file is a checkout with no client yet (no labels); a file that does not parse is
// an error, never a silent "no labels", because that would drop every stretch and long-shot label from every table without a word.
const fromProfile = () => {
  const f = profilePath();
  if (!existsSync(f)) return undefined;
  return JSON.parse(readFileSync(f, 'utf8'))?.level?.relevant_years;
};
const YEARS = fromProfile();
if (YEARS != null && !(Number.isFinite(YEARS) && YEARS >= 0)) throw new Error(`profile: level.relevant_years must be a number of years or null, got ${JSON.stringify(YEARS)}`);
export const RELEVANT_YEARS = YEARS ?? null;
/** More than twice the relevant years: a long shot. */
export const LONG_SHOT_FROM = RELEVANT_YEARS == null ? null : RELEVANT_YEARS * 2 + 1;
/** Above the band but within twice the relevant years: a stretch. */
export const STRETCH_FROM = RELEVANT_YEARS == null ? null : RELEVANT_YEARS + 1;

/** `{ years, label, kind }` for a corpus row. `kind` is one of: in_band, stretch, long_shot, stated (no relevant_years), not_stated. */
export function yearsFloor(job) {
  const years = Number.isFinite(job?.fit?.years_required) ? job.fit.years_required : null;
  if (years == null) return { years: null, label: 'not stated', kind: 'not_stated' };
  if (RELEVANT_YEARS == null) return { years, label: `${years}+`, kind: 'stated' };
  if (years >= LONG_SHOT_FROM) return { years, label: `${years}+ (long shot)`, kind: 'long_shot' };
  if (years >= STRETCH_FROM) return { years, label: `${years}+ (stretch)`, kind: 'stretch' };
  return { years, label: `${years}+`, kind: 'in_band' };
}

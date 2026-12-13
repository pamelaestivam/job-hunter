/**
 * house-style.mjs, the writing rules that apply to every character we generate.
 *
 * Right now that is one rule, stated in CLAUDE.md section 4. It began as hers and is now UNIVERSAL: every client, every
 * repository (the owners', the toolkit, each client's own) and every artifact (the coach, 2026-12-11: "Make the no em dashes
 * hardcoded, this must be a rule for all clients and repos and artifacts and all"). So this module imports nothing and reads
 * no profile, layout or environment value: there is no switch to turn it off, and engine/lib/paths.mjs refuses a layout
 * key that looks like one. The toolkit ships this file and its tests as protected invariants (docs/33 DR-3):
 *
 *   > NO EM DASHES (U+2014), anywhere. Chat replies, repo docs, resumes, notes, commit
 *   > messages. Use commas, colons, semicolons or parentheses. En dashes in numeric ranges
 *   > ($120k-$300k) are fine. This rule is hard.
 *
 * It lives in its own module because it was being enforced in one place and broken in three.
 * Measured 2026-08-19: `data/digest/latest.md` carried 223 em dashes, the 17 committed
 * digests carried 2,926 between them, and every generated `KIT.md`, `TAILOR.md`, `job.json`
 * and `answers.json` under `applications/` carried between 4 and 19 each. A test named "the
 * digest GENERATOR emits no em dash into the document she reads" was green throughout,
 * because it rendered a hand-built fixture that never exercised the scoring notes producing
 * them.
 *
 * Two lessons, both encoded here rather than written down somewhere:
 *
 *  1. **Apply it at the write boundary, not at each string.** Source strings are fixed too,
 *     with the punctuation each sentence actually wanted, but source edits cannot reach text
 *     that arrives from an employer's own board and is printed verbatim. Only the boundary
 *     sees everything.
 *  2. **One implementation.** Four generators each deciding for themselves is how three of
 *     them end up not deciding at all.
 *
 * A hyphen is the substitution, because it is the only one that never changes the meaning of
 * somebody else's sentence whether the dash was spaced or not. Our own strings do not rely on
 * it: they are written without em dashes in the first place.
 */

/** U+2014 only. U+2013 (en dash) is legal in numeric ranges and must survive untouched. */
export const stripEmDashes = text => String(text).replace(/\u2014/g, '-');

/** For a file writer: text is cleaned, bytes (a Buffer) pass through untouched. */
export const stripEmDashesText = value => (typeof value === 'string' ? stripEmDashes(value) : value);

/**
 * For STORED data (what engine/lib/atomic-write.mjs writes): the HTML entity forms print as an em dash too, so a stored page
 * or description loses them the same way. Never used on source code: a decoder that names the entity must keep it
 * (engine/lib/html.mjs, engine/lib/comp.mjs), so the packaging writers use stripEmDashesText.
 */
export const stripEmDashesStored = value =>
  (typeof value === 'string' ? stripEmDashes(value).replace(/&(?:mdash|#8212|#x2014);/gi, '-') : value);

/**
 * The same rule for a structure on its way to JSON. Keys as well as values: a generated
 * object can carry an employer's phrasing in either position.
 */
export function stripEmDashesDeep(value) {
  if (typeof value === 'string') return stripEmDashes(value);
  if (Array.isArray(value)) return value.map(stripEmDashesDeep);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [stripEmDashes(k), stripEmDashesDeep(v)]));
  }
  return value;
}

/** How many the text still carries. Used by the gates so a failure can say how bad it is. */
export const countEmDashes = text => (String(text).match(/\u2014/g) ?? []).length;

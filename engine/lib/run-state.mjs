/**
 * run-state.mjs: the questions every reader of a run asks, answered in ONE place.
 *
 * ## Why this file exists
 *
 * Four things independently classify an employer's run outcome: `census.mjs` (read / partial /
 * no route), `coverage.mjs` (live / dark / silent / partial), scout's `coverageDrops`, and
 * `debt.mjs`. Each re-derived "is this employer healthy?" from raw `health.json` fields with its
 * own logic, so a change to what those fields MEAN had to be found and fixed four times, and the
 * copies nobody remembered went on lying with total confidence.
 *
 * That is not hypothetical. The rung-3 read log landed on 2026-08-20 and made a converged
 * employer fetch nothing, which had previously been impossible. Within one run:
 *
 *   - `scoped_coverage_drop` reported amd, google, meta, intuit and netapp as collapsed
 *   - `census.mjs` reported them as `no route: the feed answered with nothing`
 *   - `coverage.mjs` reported amd as `silent: 0 postings, not one matched any track vocabulary`
 *
 * Three reports, three different false statements, one underlying fact: the board was already
 * read. Each was fixed separately, which is the cost this file exists to stop paying. The
 * predicate lives here now; a fifth reader gets it right by importing it.
 *
 * ## The rule for adding to this file
 *
 * Only questions with ONE right answer across every reader. "Is this employer converged" is one.
 * "What should we call it in the digest" is not: census and coverage deliberately use different
 * vocabularies for different audiences, and forcing those together would be a worse file than
 * the duplication it replaced.
 */

/**
 * Did this employer read INCREMENTALLY and find nothing new?
 *
 * True means: the board is already held in full, so fetching nothing is convergence and not a
 * failure. False means the ordinary thing, including "this feed is broken".
 *
 * Accepts either shape a caller has to hand, because scout holds the live adapter result and
 * every downstream reader holds the `health.per_company` row, and requiring one to reshape into
 * the other is how the second copy of this logic gets written.
 *
 *   scout:      { ok, incremental, jobs: [...], read_urls: [...] }
 *   downstream: { ok, incremental, count, read_pages }
 */
export function isQuietIncremental(r) {
  if (!r || !r.ok || !r.incremental) return false;
  const fetched = Array.isArray(r.read_urls) ? r.read_urls.length : (r.read_pages ?? 0);
  const produced = Array.isArray(r.jobs) ? r.jobs.length : (r.count ?? 0);
  return !fetched && !produced;
}

/**
 * The sentence to print for a converged employer, so all three reports say the same thing.
 *
 * Shared deliberately. Three readers writing three descriptions of one state is how they drifted
 * in the first place, and a reader comparing two of them cannot tell a wording difference from a
 * disagreement about the facts.
 */
export const QUIET_NOTE = 'incremental read, nothing changed since the last run: the board is '
  + 'already held in full, so this is convergence rather than a gap';

/**
 * How many postings the employer's own board answered with. In a search over the shared feed that is NOT how many this search received: the feed
 * carries one area, so a board of 22 with none here arrives as zero, and read as a dead board (couchbase and harmony, 2026-12-25). The feed says
 * how many were read (`read`, toolkit 0.6.6). An older feed or an incremental read does not, and then the answer is null: not known, never zero.
 */
export const boardCount = r => (r?.feed ? (r.feed.read ?? (r.jobs?.length || null)) : (r?.jobs?.length ?? 0));

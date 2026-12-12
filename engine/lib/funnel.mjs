/**
 * funnel.mjs, per-employer drop accounting.
 *
 * The bug this closes is not a crash, it is an epistemics failure. On the 2026-08-15 run:
 *
 *   Pure Storage   293 postings fetched → 0 published
 *   Databricks     808 postings fetched → 0 published
 *   Harvey         393 postings fetched → 0 published
 *   Netflix        100 postings fetched → 0 published
 *
 * and nothing anywhere in `health.json` said so. The health record had whole-run counters
 * (11,482 fetched, 10,734 dropped on title) and a per-company posting count, but no per
 * company *funnel*, so "this employer genuinely has nothing for her" and "our own filters
 * ate this employer" produced byte-identical output: absence.
 *
 * That is the single reason the coverage gap could be felt and not proven. An employer
 * contributing zero roles is a completely normal outcome AND the signature of a broken
 * title vocabulary, a wrong location parse, or a feed returning the wrong board. Without
 * the stage-by-stage counts, no one can tell which, and the largest filter in the whole
 * pipeline (the title prefilter, ~93% of everything fetched) stays the least auditable.
 *
 * Stages, in pipeline order. Each is a strict subset of the one above it:
 *
 *   fetched        the feed returned it
 *   title_passed   it survived the title prefilter
 *   in_box         its location resolved inside the commute box
 *   ambiguous      its location could not be resolved either way (kept, not dropped)
 *   scored         it was scored (in_box + ambiguous, post re-gate)
 *   published      it cleared the review threshold and reached jobs.json
 *
 * And one counter outside that chain:
 *
 *   held           carried into the corpus from an earlier read, because this employer was
 *                  not read in full this run (incremental, truncated, skipped or failed)
 */

/** A fresh, zeroed funnel row. */
function row() {
  return {
    fetched: 0,
    title_passed: 0,
    in_box: 0,
    ambiguous: 0,
    out_of_box: 0,
    scored: 0,
    fatal: 0,
    below_review: 0,
    published: 0,
    /**
     * Roles carried into this run's corpus from an earlier read, NOT read this run.
     *
     * Held rows are counted here and nowhere else, deliberately. Bumping `fetched` for a
     * requisition no request was made for would be a lie, and bumping `published` without
     * bumping `fetched` would break the one property that makes this table worth reading:
     * every stage above is a strict subset of the one above it, describing THIS RUN'S READ.
     * `held` sits outside that chain and says how much of the corpus came from earlier ones.
     */
    held: 0,
  };
}

/**
 * Accumulator threaded through a scout run.
 *
 * Deliberately dumb: it counts what it is told and computes nothing about the pipeline.
 * Every stage in scout.mjs reports into it, so the numbers cannot drift from what actually
 * happened the way a re-derived summary would.
 */
export function newFunnel() {
  const rows = new Map();
  const at = id => {
    if (!id) return row();               // orphan record rather than throwing mid-run
    if (!rows.has(id)) rows.set(id, row());
    return rows.get(id);
  };
  return {
    bump(companyId, stage, n = 1) { at(companyId)[stage] += n; },
    ensure(companyId) { at(companyId); },
    /** Plain object, sorted by biggest unexplained drop first. */
    toJSON() {
      return [...rows.entries()]
        .map(([company, v]) => ({ company, ...v }))
        .sort((a, b) => (b.fetched - b.published) - (a.fetched - a.published));
    },
    get size() { return rows.size; },
  };
}

/**
 * The silent-zero tripwire.
 *
 * Fires when an employer returned a substantial board and yet nothing of hers survived to
 * be scored. One run of that is ordinary, a semiconductor company really can have 300 open
 * reqs and no marketing seat in the box. TWO consecutive runs of it, at an employer we
 * added precisely because we believed it hosts her tracks, is a defect until proven
 * otherwise, and it is exactly the state that was invisible before.
 *
 * The check is deliberately conservative about what it calls suspicious:
 *   - only employers that returned more than `minFetched` postings, so a small board that
 *     happens to have nothing does not cry wolf,
 *   - only when NOTHING reached the scoring stage, not merely when nothing published; a
 *     role that scored and fell below the bar is a judgement we made on purpose,
 *   - and only when the previous run said the same thing, which is what separates a quiet
 *     week from a broken pipe.
 *
 * @param {Array}  current   this run's funnel rows
 * @param {Array}  previous  last run's funnel rows (from the committed health.json)
 * @param {object} opts
 * @returns {Array<{company:string, fetched:number, stage:string, message:string}>}
 */
export function silentZeros(current, previous = [], { minFetched = 100 } = {}) {
  const prev = new Map((previous ?? []).map(r => [r.company, r]));
  const out = [];
  for (const r of current) {
    if (r.fetched <= minFetched) continue;
    if (r.scored > 0) continue;
    const before = prev.get(r.company);
    const repeated = before && before.fetched > minFetched && before.scored === 0;
    if (!repeated) continue;
    // Name the stage that ate it. "Nothing survived" is not actionable; "884 postings and
    // not one title matched" points straight at the vocabulary, and "41 titles matched and
    // every one was out of the box" points straight at the registry's site list.
    const stage = r.title_passed === 0
      ? 'title prefilter, not one posting matched any track vocabulary'
      : 'commute box, titles matched, but every one resolved outside the box';
    out.push({
      company: r.company,
      fetched: r.fetched,
      title_passed: r.title_passed,
      stage,
      message: `${r.company}: ${r.fetched} postings fetched, 0 scored, two runs running (${stage})`,
    });
  }
  return out;
}

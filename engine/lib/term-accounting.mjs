/**
 * term-accounting.mjs: the counter on both sides of the search-term budget gate.
 *
 * ## Why this exists (CLAUDE.md 6b item 3, delivery gate 4)
 *
 * The two adapters that sweep a board by search term (`feeds.mjs` Workday and `httpjson.mjs`
 * descriptor) both stop asking when an employer's wall-clock budget is spent. Until now the only
 * trace of that was a sentence inside `truncated_reason`: "budget exhausted before X: 10 of 41
 * term(s) never queried, namely a, b, c, ..." with the list cut at eight names. So nobody could
 * say, per employer, WHICH terms were never asked, which TRACK they belonged to, how long each
 * term that did run cost, or what budget was actually applied. Measured 2026-10-15 from
 * `data/health.json`:
 *
 *   apple   187,217 ms against a budget nobody had set, 10 of 41 terms unreached, PM among them
 *   tiktok  186,007 ms, 12 of 41
 *   oracle  180,408 ms, 24 of 41, trust-safety among them
 *
 * A gate that drops work silently is a coverage bug wearing a success message, so this module
 * is the counter: terms PLANNED (the list the adapter was handed), terms QUERIED (the ones it
 * began), terms UNREACHED (the ones it cut), and the identity planned = queried + unreached,
 * which `engine/gate.mjs` asserts on the committed health file.
 *
 * ## The three numbers are counted on separate paths on purpose
 *
 * `planned` is `terms.length`, taken before the loop. `queried` is the number of `start()` calls.
 * `unreached` is the length of the list the adapter hands to `cut()` at the break site. If a
 * later change adds a `continue` that skips a term without recording it, the three stop adding
 * up and the gate goes red. Deriving one from the other two would make the identity true by
 * construction, which is a check that cannot fail.
 *
 * ## One definition (gate 3)
 *
 * The default budget lived as a literal `180_000` in two adapters. It is named here once, and a
 * row that does not set `max_ms` is reported as `budget_source: 'adapter default'` so a reader
 * of health.json can tell a deliberate budget from a fallback nobody chose.
 */
import { LANES } from './lanes.mjs';

/** The wall-clock budget an employer gets when its registry row sets no `max_ms`. */
export const EMPLOYER_BUDGET_DEFAULT_MS = 180_000;

/**
 * The tracks whose unreached terms are a lead-lane loss, by her priority (CLAUDE.md section 5:
 * product-management and eval-analyst co-lead, trust-safety is third). Named once so the KPI and
 * the tests read one list; a test pins it against `engine/profile/<profile>.json` priorities <= 3 so
 * it cannot drift when she re-ranks.
 */
export const LEAD_TRACKS = LANES.lead;

/** The bucket for a term that belongs to no track: the four generic nets, or a registry row's own list. */
export const UNATTRIBUTED = 'generic-or-registry';

/**
 * The budget actually applied to a row, and where it came from.
 *
 * @param {object} c       the registry row
 * @param {number} [fallback]  the adapter's own default, when it differs from the shared one
 */
export function employerBudget(c, fallback = EMPLOYER_BUDGET_DEFAULT_MS) {
  const set = Number.isFinite(c?.max_ms) && c.max_ms > 0;
  return {
    budget_ms: set ? c.max_ms : fallback,
    budget_source: set ? 'registry max_ms' : 'adapter default',
  };
}

/**
 * Open a ledger for one employer's term sweep.
 *
 * @param {string[]} terms       the list the adapter will iterate, in order
 * @param {object}   [opts]
 * @param {object}   [opts.termTracks]  { term: [trackId, ...] } from `searchTermPlan(profile)`
 * @param {number}   [opts.budgetMs]
 * @param {string}   [opts.budgetSource]
 * @param {() => number} [opts.now]  injected clock, for tests
 */
export function newTermLedger(terms, { termTracks = {}, budgetMs = EMPLOYER_BUDGET_DEFAULT_MS, budgetSource = 'adapter default', now = Date.now } = {}) {
  let planned = terms.length;
  const startedAtMs = now();
  const perTerm = [];
  let open = null;
  let unreached = [];
  let cutReason = null;

  const close = (end) => {
    if (!open) return;
    open.ms = now() - open.t0;
    open.end = open.end ?? end ?? 'complete';
    delete open.t0;
    open = null;
  };

  return {
    /** The adapter is about to query `term`. */
    start(term) {
      close('complete');
      open = { term, t0: now(), ms: 0, pages: 0, rows: 0, end: null };
      perTerm.push(open);
    },
    /**
     * One page of results was served for the open term.
     *
     * `newRows` is how many of those rows NO EARLIER TERM had already contributed (the adapter's
     * own distinct-set size after the page minus before it). It is optional on purpose: an adapter
     * that cannot know it passes nothing, and the term then carries no `new_rows` at all. UNKNOWN
     * IS NEVER ZERO. A zero says "this term added nothing", which is the verdict a budget planner
     * acts on by dropping the term, and an unmeasured term must not be able to earn it.
     */
    page(rows = 0, newRows) {
      if (!open) return;
      open.pages++;
      open.rows += Number(rows) || 0;
      if (Number.isFinite(newRows) && newRows >= 0) open.new_rows = (open.new_rows ?? 0) + newRows;
    },
    /** Why the open term stopped, when it is not simply "ran to its natural end". */
    end(reason) {
      if (open) open.end = reason;
    },
    /**
     * The adapter stopped before `remaining` were asked. `remaining` is the adapter's own slice of
     * the planned list, never derived here, so the identity in `summary()` can actually fail.
     */
    /** More terms join the plan after it started (the Workday reader's fallback when a whole-board read did not finish, 2026-12-25 review). */
    extend(more) { planned += more.length; },
    cut(remaining, reason) {
      close('complete');
      unreached = [...remaining];
      cutReason = reason ?? null;
    },
    /**
     * @param {object} [opts]
     * @param {number} [opts.distinct]  the adapter's count of DISTINCT rows across every term (its
     *   dedupe set's size). Omit it when the adapter cannot know it; the redundancy fields are
     *   then null rather than a number that looks measured.
     */
    summary({ distinct } = {}) {
      close('complete');
      const byTrack = {};
      for (const term of unreached) {
        // Looked up as given, then normalised: a registry row's own list (amazon's) is not
        // lower-cased by scout, and "Trust and Safety" there is the same query as the profile's
        // "trust and safety", so it belongs to the same lane. Missing this under-reports the KPI.
        const owned = termTracks[term] ?? termTracks[String(term).trim().toLowerCase()];
        const tracks = owned?.length ? owned : [UNATTRIBUTED];
        for (const tr of tracks) (byTrack[tr] ??= []).push(term);
      }
      const queried = perTerm.length;
      // Rows the board SERVED, summed over terms, against rows that were DISTINCT. Their ratio is
      // how many times the sweep paid for the same requisition: 1.00 for a read of the whole board
      // once, 4.02 for Oracle's eight overlapping keywords (measured 2026-10-16). Null, never
      // NaN or Infinity, when there is nothing to divide by.
      const rowsServed = perTerm.reduce((n, p) => n + p.rows, 0);
      const rowsDistinct = Number.isFinite(distinct) && distinct >= 0 ? distinct : null;
      const redundancy = rowsDistinct > 0 ? Math.round((rowsServed / rowsDistinct) * 100) / 100 : null;
      return {
        planned,
        queried,
        unreached: unreached.length,
        unreached_terms: unreached,
        unreached_by_track: byTrack,
        balanced: planned === queried + unreached.length,
        cut_reason: cutReason,
        budget_ms: budgetMs,
        budget_source: budgetSource,
        elapsed_ms: now() - startedAtMs,
        rows_served: rowsServed,
        rows_distinct: rowsDistinct,
        redundancy,
        per_term: perTerm.map(p => ({
          term: p.term, ms: p.ms, pages: p.pages, rows: p.rows, end: p.end,
          // Present only when the adapter measured it (see page()).
          ...(p.new_rows != null ? { new_rows: p.new_rows } : {}),
        })),
      };
    },
  };
}

/**
 * The health.json roll-up: employers with any unreached term, keyed by company, so the KPI and a
 * human read one place instead of scanning sixty rows. Only employers that carry accounting AND
 * have unreached terms appear; `measured` says how many carried accounting at all, so "nothing
 * unreached" and "nothing measured yet" are never the same sentence.
 */
export function rollUpUnreached(perCompany) {
  const out = { measured: 0, employers: {} };
  for (const r of perCompany ?? []) {
    const a = r?.term_accounting;
    if (!a) continue;
    out.measured++;
    if (a.unreached > 0) {
      out.employers[r.company] = {
        planned: a.planned,
        queried: a.queried,
        unreached: a.unreached,
        by_track: a.unreached_by_track,
        cut_reason: a.cut_reason ?? null,
        feed_ok: r.ok !== false,
        budget_ms: a.budget_ms,
        budget_source: a.budget_source,
        elapsed_ms: a.elapsed_ms,
      };
    }
  }
  return out;
}

/** Employers at or above this redundancy ratio, with at least this many terms queried, are listed. */
export const REDUNDANCY_MIN_RATIO = 2;
export const REDUNDANCY_MIN_QUERIED = 3;

/**
 * The health.json roll-up of how often a keyword sweep re-reads the same requisition.
 *
 * INFORMATIONAL, never a failure: a high ratio on a read that completed (Stanford, 6.65 on 41 of 41
 * terms) costs only time. What it names is where a termless read, or a budget planner that orders
 * terms by their `new_rows`, would pay back. `measured` counts employers whose accounting could
 * state a ratio at all, so "nothing redundant" and "nothing measured" are never the same sentence.
 */
export function rollUpRedundancy(perCompany) {
  const out = { measured: 0, employers: {} };
  for (const r of perCompany ?? []) {
    const a = r?.term_accounting;
    if (!a || !Number.isFinite(a.redundancy)) continue;
    out.measured++;
    if (a.redundancy >= REDUNDANCY_MIN_RATIO && a.queried >= REDUNDANCY_MIN_QUERIED) {
      out.employers[r.company] = {
        planned: a.planned,
        queried: a.queried,
        served: a.rows_served,
        distinct: a.rows_distinct,
        ratio: a.redundancy,
      };
    }
  }
  return out;
}

/** Employers with unreached terms in a lead track, from a roll-up. */
export function leadTrackLosses(rollUp, leadTracks = LEAD_TRACKS) {
  const losses = [];
  for (const [company, e] of Object.entries(rollUp?.employers ?? {})) {
    const hit = leadTracks.filter(tr => (e.by_track?.[tr] ?? []).length);
    if (hit.length) losses.push({ company, tracks: hit, terms: hit.flatMap(tr => e.by_track[tr]), cut_reason: e.cut_reason ?? null });
  }
  return losses;
}

/** Every value `budget_source` may carry in a term accounting: the one list the gate audits against (feeds.mjs writes 'paced lane share' when the run's shared deadline shortens an employer's own budget). */
export const BUDGET_SOURCES = ['registry max_ms', 'adapter default', 'paced lane share'];

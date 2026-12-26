/**
 * census-agreement.mjs: does the box inventory agree with the corpus? (WP-0.1, WP-0.2a)
 *
 * Two artifacts describe the same requisitions and were never compared: `data/jobs.json`, which
 * is what she reads, and `data/box-inventory.json`, whose per-employer `published` column the
 * census prints as "shown". On 2026-10-16 they disagreed for 23 of the employers that have a
 * corpus row at all (google 3 against 171, meta 0 against 44, apple 59 against 94), and 260 of
 * the corpus's 840 rows had no inventory row. The cause is in `mergeCensus` (scout.mjs), which
 * now joins the corpus to the inventory at the write boundary; this file is the standing check
 * that the join holds, and the one definition of "stale carried row".
 *
 * ## What is checked, and relative to what clock
 *
 * The inventory is written by SWEEPS only; a pulse adds corpus rows hourly and rerender drops
 * rows a liveness verdict has proven dead. So the check is evaluated relative to the inventory's
 * OWN `generated_at` (plan section 4.0 item 3), never the wall clock:
 *
 *   - a corpus row stamped `pulse_added_at` later than the inventory is a pulse's addition, not a
 *     violation (and has a test that runs a pulse after a sweep and expects green);
 *   - an inventory row flagged `published` that is gone from the corpus is explained only by a
 *     committed liveness verdict of gone or closed; anything else is a row that vanished;
 *   - every other corpus row must have an inventory row, flagged `published`;
 *   - each employer's recorded `published` must equal the number of flagged rows.
 *
 * ## Ratchet, not a cliff (plan section 4.0 item 2)
 *
 * An inventory written before WP-0.1 carries no `published_basis` marker and cannot be judged by
 * the new rule: its numbers were produced by the rule being replaced. That is `legacy` mode. It
 * REPORTS the per-employer gaps and passes, and the by-name remainder is committed in
 * `engine/baselines/census-agreement.json` with the cause. The first sweep after the merge
 * writes the new basis and the check becomes strict, with the baseline's `tolerated` map (empty
 * at the start) as the only allowance. It never fails on "we are behind"; it fails on a
 * regression of a structural property.
 */

import { deadForRow } from './liveness.mjs';

export const STALE_CARRIED_DAYS = 30;
/** The marker that says `employers[id].published` means corpus rows including held ones. */
export const PUBLISHED_BASIS = 'corpus_rows_including_held';

const ms = (iso) => Date.parse(iso);

/**
 * Carried inventory rows older than `days` as of `asOf` that no board evidence confirms.
 *
 * WP-0.2a. FLAGGED, never removed: `closed` in seen.json is sticky and silent (delivery gate 6),
 * so a row leaves the inventory only by the paths that already authorise it. `asOf` defaults to
 * the inventory's own clock (the gate's rule) and kpi.mjs passes the wall clock, because "we are
 * behind" is a statement about now. `legacy` is true when the inventory predates the
 * `board_confirmed` evidence, in which case the count is an upper bound.
 */
export function staleCarried(inventory, { asOf = null, days = STALE_CARRIED_DAYS } = {}) {
  const now = ms(asOf ?? inventory?.generated_at);
  const by_employer = {};
  let total = 0, oldest = 0, carried = 0;
  for (const r of inventory?.jobs ?? []) {
    if (!r.carried_from) continue;
    carried++;
    if (r.board_confirmed === true) continue;
    const age = (now - ms(r.carried_from)) / 864e5;
    if (!Number.isFinite(age) || age <= days) continue;
    total++;
    oldest = Math.max(oldest, age);
    by_employer[r.company_id] = (by_employer[r.company_id] ?? 0) + 1;
  }
  return {
    total, carried, oldest_days: Math.round(oldest), by_employer,
    legacy: inventory?.published_basis !== PUBLISHED_BASIS,
  };
}

/**
 * Compare the inventory with the corpus, per employer.
 *
 * @param {object} p.inventory  data/box-inventory.json
 * @param {object} p.jobs       data/jobs.json
 * @param {object} p.liveness   data/liveness.json (optional)
 * @param {object} p.baseline   engine/baselines/census-agreement.json (optional)
 * @returns {{mode:'strict'|'legacy', ok:boolean, employers:object, mismatching:string[],
 *   total_gap:number, regressions:string[], inventory_generated_at:string}}
 */
export function checkCensusAgreesWithCorpus({ inventory, jobs, liveness = null, baseline = null }) {
  const strict = inventory?.published_basis === PUBLISHED_BASIS;
  const T = ms(inventory?.generated_at);
  const corpus = jobs?.jobs ?? [];
  const invRows = new Map((inventory?.jobs ?? []).map(r => [r.key, r]));
  const corpusKeys = new Set(corpus.map(j => j.key));
  const emp = {};
  const get = (id) => (emp[id] ??= {
    recorded: inventory?.employers?.[id]?.published ?? 0,
    corpus: 0, held: 0, pulse_after: 0, missing: [], unflagged: [], vanished: [],
    explained_dead: 0, flagged: 0, consistency: 0, gap: 0,
  });
  for (const id of Object.keys(inventory?.employers ?? {})) get(id);

  const seenKeys = new Set();
  for (const j of corpus) {
    const e = get(j.company_id);
    // The inventory is keyed by requisition key, so a key the corpus holds twice (servicenow
    // JB0075367 on 2026-10-16: two requisitions minted with one id, which health.key_collisions
    // exists to report) is ONE row there. Counted and named here, outside the gap, because the
    // defect is the colliding id and not the census.
    if (seenKeys.has(j.key)) { (e.duplicate_keys ??= []).push(j.key); continue; }
    seenKeys.add(j.key);
    if (j.held_from) e.held++;
    if (j.pulse_added_at && ms(j.pulse_added_at) > T) { e.pulse_after++; continue; }
    e.corpus++;
    const inv = invRows.get(j.key);
    if (!inv) e.missing.push(j.key);
    else if (strict && !inv.published) e.unflagged.push(j.key);
  }
  for (const r of inventory?.jobs ?? []) {
    if (!r.published) continue;
    const e = get(r.company_id);
    e.flagged++;
    if (corpusKeys.has(r.key)) continue;
    if (deadForRow(liveness?.checks?.[r.key], r)) e.explained_dead++;
    else e.vanished.push(r.key);
  }

  const mismatching = [];
  let total = 0;
  for (const [id, e] of Object.entries(emp)) {
    if (strict) {
      e.consistency = e.recorded === e.flagged ? 0 : Math.abs(e.recorded - e.flagged);
      e.gap = e.missing.length + e.unflagged.length + e.vanished.length + e.consistency;
    } else {
      // Legacy: nothing here is a violation, but the size of the disagreement is the baseline.
      e.gap = Math.abs(e.recorded - (e.corpus + e.pulse_after)) + e.missing.length;
    }
    if (e.gap) { mismatching.push(id); total += e.gap; }
  }

  const tolerated = baseline?.tolerated ?? {};
  const regressions = strict
    ? mismatching.filter(id => emp[id].gap > (tolerated[id]?.gap ?? 0))
    : [];
  return {
    mode: strict ? 'strict' : 'legacy',
    ok: regressions.length === 0,
    employers: emp, mismatching: mismatching.sort(), total_gap: total, regressions,
    inventory_generated_at: inventory?.generated_at ?? null,
  };
}

/** The baseline document `census.mjs --agreement --write-baseline` commits. */
export function baselineFrom(result, { corpusGeneratedAt }) {
  const rows = {};
  for (const id of result.mismatching) {
    const e = result.employers[id];
    rows[id] = {
      recorded_published: e.recorded, corpus_rows: e.corpus + e.pulse_after, held_rows: e.held,
      corpus_rows_without_inventory_row: e.missing.length, gap: e.gap,
      cause: causeOf(e),
    };
  }
  return {
    $comment: 'WP-0.1 ratchet baseline. `legacy_remainder` is the by-name list of employers whose '
      + 'inventory figure disagreed with the corpus when the inventory predated the corpus-basis '
      + '`published` (informational: it is what the first sweep after the merge removes). '
      + '`tolerated` is the allowance the STRICT check honours, per employer, and starts empty: '
      + 'a strict-mode gap that is not listed here is a regression and fails the gate. '
      + 'Shrink these, never grow them.',
    measured_inventory_generated_at: result.inventory_generated_at,
    measured_corpus_generated_at: corpusGeneratedAt,
    mode_when_measured: result.mode,
    legacy_remainder: rows,
    tolerated: {},
  };
}

function causeOf(e) {
  const parts = [];
  if (e.held) parts.push(`${e.held} held row(s) were excluded from the old per-run published counter`);
  if (e.missing.length) parts.push(`${e.missing.length} corpus row(s) have no inventory row (found by a pulse, never re-fetched by a sweep, so never in buildBoxCensus's input)`);
  if (e.recorded > e.corpus + e.pulse_after) parts.push('the inventory counts rows the corpus no longer holds (rerender dropped them on a liveness verdict, or a later pulse run re-banded them)');
  if (e.pulse_after) parts.push(`${e.pulse_after} row(s) were added by pulses after the inventory`);
  // Every corpus row HAS an inventory row, yet the recorded figure is lower than the corpus. Found
  // on waymo (2026-10-16, 16 recorded against 17, traced through git history to the pulse commit
  // 919b6bb): the sweep fetched the whole board, so the row was in the inventory, but did not
  // publish it; a later pulse added it to the corpus. Pulses did not stamp their rows then, so
  // nothing on the row says so, and the figure was never recounted because only sweeps write it.
  if (!parts.length && !e.missing.length && e.recorded < e.corpus + e.pulse_after) {
    parts.push(`${e.corpus + e.pulse_after - e.recorded} corpus row(s) already have an inventory row but were not counted `
      + 'as published: the sweep fetched them without publishing them and a later pulse added them to the corpus '
      + '(only sweeps write this figure, and pulses did not stamp their additions before WP-0.1)');
  }
  return parts.join('; ') || 'unexplained';
}

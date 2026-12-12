/**
 * stage.mjs: the wrapper every named sweep stage runs through (plan 94 action 7).
 *
 * The house rule "a counter on both sides of every filter" used to be kept by discipline: each filter in
 * scout.mjs main() wrote its own counters by hand, so a stage that dropped a row and forgot to count it
 * looked exactly like a stage that dropped nothing. This wrapper makes the rule hold by construction.
 *
 * A stage is a function `fn(rows, ctx)` that takes an array of rows and returns an object:
 *
 *     {
 *       rows,                 the array that goes on to the next stage (required)
 *       dropped: { reason: n }  how many rows left the run at this stage, by reason (required, may be {})
 *       added: n,             rows that ENTERED at this stage from somewhere else, such as a corpus
 *                             carried from the previous run (optional, default 0)
 *       ...anything else      the stage's own outputs; they pass through to the caller untouched
 *     }
 *
 * `run` records one line per stage and checks the one equation that matters:
 *
 *     rows_in + added === rows_out + sum(dropped)
 *
 * When it does not hold the run fails LOUDLY with a StageInvariantError that names the stage and both sides
 * of the equation. A stage can therefore not lose a row without saying why, and cannot invent one either.
 * Nothing here ever changes a row; it only counts. The records are written to health.json under the new key
 * `stages` (added only: no existing key moves), so a later session reads the arithmetic off the file.
 *
 * Why the equation counts REASONS and not just totals: `rows_out` is measured by the wrapper from the array
 * the stage returned, and `dropped` is claimed by the stage. If the claim and the measurement disagree the
 * stage has a silent drop (or a silent duplicate), which is the defect class this exists to stop.
 */

export class StageInvariantError extends Error {
  constructor(stage, detail) {
    super(`stage "${stage}" broke its row accounting: ${detail}`);
    this.name = 'StageInvariantError';
    this.stage = stage;
  }
}

/** Sum a `{ reason: n }` map, refusing anything that is not a non-negative integer. */
export function sumDropped(stage, dropped) {
  if (dropped === null || typeof dropped !== 'object' || Array.isArray(dropped)) {
    throw new StageInvariantError(stage, `dropped must be an object of reason -> count, got ${JSON.stringify(dropped)}`);
  }
  let total = 0;
  for (const [reason, n] of Object.entries(dropped)) {
    if (!Number.isInteger(n) || n < 0) {
      throw new StageInvariantError(stage, `dropped["${reason}"] must be a non-negative integer, got ${JSON.stringify(n)}`);
    }
    total += n;
  }
  return total;
}

/** The record for one finished stage, with the equation checked. Exported so a test can call it without a recorder. */
export function settle(name, rowsIn, result, ms) {
  if (result === null || typeof result !== 'object' || !Array.isArray(result.rows)) {
    throw new StageInvariantError(name, 'the stage must return an object with a `rows` array');
  }
  const added = result.added ?? 0;
  if (!Number.isInteger(added) || added < 0) {
    throw new StageInvariantError(name, `added must be a non-negative integer, got ${JSON.stringify(added)}`);
  }
  const dropped = result.dropped ?? null;
  const droppedTotal = sumDropped(name, dropped);
  const rowsOut = result.rows.length;
  if (rowsIn + added !== rowsOut + droppedTotal) {
    throw new StageInvariantError(name,
      `${rowsIn} in + ${added} added = ${rowsIn + added}, but ${rowsOut} out + ${droppedTotal} dropped = ${rowsOut + droppedTotal}`
      + ` (dropped by reason: ${JSON.stringify(dropped)}). A row was lost or created without a reason.`);
  }
  return {
    name,
    rows_in: rowsIn,
    rows_added: added,
    rows_out: rowsOut,
    dropped: { ...dropped },
    dropped_total: droppedTotal,
    ms,
  };
}

/** A per-run list of stage records. One recorder per scout run; `list()` is what goes into health.json. */
export function createStageRecorder({ clock = Date.now } = {}) {
  const records = [];
  const names = new Set();
  const claim = name => {
    if (typeof name !== 'string' || !name) throw new StageInvariantError(String(name), 'a stage needs a name');
    if (names.has(name)) throw new StageInvariantError(name, 'a stage name may be recorded only once per run');
    names.add(name);
  };
  return {
    /** Run a synchronous stage. Returns the stage's own result object (rows, dropped, extras). */
    run(name, fn, rows, ctx = {}) {
      claim(name);
      if (!Array.isArray(rows)) throw new StageInvariantError(name, 'the input must be an array of rows');
      const t0 = clock();
      const result = fn(rows, ctx);
      records.push(settle(name, rows.length, result, clock() - t0));
      return result;
    },
    /** Run an asynchronous stage (one that awaits a network or disk read). Same contract. */
    async runAsync(name, fn, rows, ctx = {}) {
      claim(name);
      if (!Array.isArray(rows)) throw new StageInvariantError(name, 'the input must be an array of rows');
      const t0 = clock();
      const result = await fn(rows, ctx);
      records.push(settle(name, rows.length, result, clock() - t0));
      return result;
    },
    list() { return records.map(r => ({ ...r, dropped: { ...r.dropped } })); },
  };
}

/** Re-check a recorded list (what a gate or a test reads back out of health.json). Returns the broken stage names. */
export function brokenStages(list) {
  if (!Array.isArray(list)) return ['(stages is not an array)'];
  return list.filter(s => {
    try { return !(Number.isInteger(s.rows_in) && s.rows_in + (s.rows_added ?? 0) === s.rows_out + sumDropped(s.name, s.dropped)); }
    catch { return true; }
  }).map(s => s.name);
}

/**
 * evidence.mjs: what counts as evidence, defined once.
 *
 * Ledger rule 4 in CLAUDE.md: close a row only against evidence, naming the probe run or the
 * coverage number that proves it. Closing on belief is how the list stops being true.
 *
 * Two callers enforce that rule and they must not drift apart: `debt.mjs --close` refuses to
 * close a row whose evidence names nothing, and `gate.mjs` audits the whole ledger for rows
 * closed before that check existed. A rule checked in two places with two definitions is
 * precisely the drift that closed 106 live requisitions on 2026-08-20, when mergeCensus and
 * okCompanies held the same epistemic rule and one of them was updated.
 */

import { createHash } from 'node:crypto';

/**
 * Does this text name something a person could go and look up?
 *
 * Deliberately generous about FORM and strict about substance. It is not trying to grade the
 * argument, only to refuse the empty claim: "fixed" must not close a row as well as a run
 * timestamp does. Any of a date, a commit sha, a status the server actually returned, or a
 * named run is enough, because each of those is re-findable months later by someone with no
 * memory of the conversation, which is the whole property being protected.
 */
export function citesARun(text) {
  const e = String(text ?? '');
  if (e.length < 30) return false;
  return /\d{4}-\d{2}-\d{2}/.test(e)                                  // a date
    || citesARunNotADate(e);
}

/**
 * The same question with the DATE clause removed.
 *
 * A date alone is the weakest thing citesARun accepts: "Fixed 2026-08-17" names a day, not a
 * change and not a run, so a person cannot go and look at what proved it. WP-0.5 found eleven
 * resolved rows that pass citesARun through the date clause and nothing else, which is why this
 * is a separate export rather than a flag: the gate audit and `debt.mjs --close` both ask it,
 * and one definition is the point of this file.
 *
 * The sha clause demands a digit. A real abbreviated sha of seven or more hex characters
 * contains one with probability 99.9%, and without the demand an English word made only of
 * a-f ("defaced", "effaced") passed as a commit.
 */
export function citesARunNotADate(text) {
  const e = String(text ?? '');
  if (e.length < 30) return false;
  return /\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/.test(e)                  // a commit sha
    || /\bHTTP \d{3}\b/.test(e)                                        // a status the server returned
    || /run \d+|probe run|scout run|capture run|verdict ok/i.test(e);  // a named run
}

/* Closure kinds (WP-0.5)
 *
 * A row can leave the open list for four different reasons and each needs a different proof.
 * One `--evidence` string could not tell them apart, so "Closed 2026-08-17" closed a row as well
 * as a commit and a run did. The kind says WHICH proof is owed; `validateClosure` says whether it
 * was paid, and it names the missing citation so the refusal is a next step rather than a wall.
 *
 *   fix         the defect is gone: cites the commit that fixed it and a run whose commit contains it
 *   ruling      a human with the authority decided: cites the quote and the date
 *   superseded  another row now owns the question: names that row
 *   merged      the employer is read through an acquirer's board: names the acquirer
 *
 * One definition, used by `debt.mjs --close` at the moment of closing and by `gate.mjs` over the
 * whole ledger, for the same reason `citesARun` is: two copies of a rule do not stay equal.
 */
export const CLOSURE_KINDS = ['fix', 'ruling', 'superseded', 'merged'];

export const isSha = s => typeof s === 'string' && /^[0-9a-f]{7,40}$/.test(s) && /\d/.test(s);
export const isIsoDate = s => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/**
 * What is wrong with this closure record? An empty array means it carries the proof its kind owes.
 *
 * @param {object} c    { kind, fix_commit, run_commit, quote, ruling_date, superseded_by, acquirer }
 * @param {object} ctx  { id, rowIds, today }: the row being closed, every row id, today's date
 */
export function validateClosure(c, { id = null, rowIds = [], today = null } = {}) {
  const need = [];
  const kind = c?.kind;
  if (!kind) {
    return [`closure kind is missing: pass --kind ${CLOSURE_KINDS.join('|')} (fix needs --fix-commit and --run-commit; `
      + 'ruling needs --quote and --ruling-date; superseded needs --superseded-by <row id>; merged needs --acquirer <employer>)'];
  }
  if (!CLOSURE_KINDS.includes(kind)) {
    return [`unknown closure kind "${kind}": one of ${CLOSURE_KINDS.join(', ')}`];
  }
  if (kind === 'fix') {
    if (!isSha(c.fix_commit)) need.push('--fix-commit <sha>: the commit that fixed it (7 to 40 hex characters)');
    if (!isSha(c.run_commit)) need.push('--run-commit <sha>: the commit a run read (health.produced_by_commit) when it showed the fix working');
  } else if (kind === 'ruling') {
    if (String(c.quote ?? '').trim().length < 15) need.push('--quote "<the ruling in the decider\'s own words>" (at least 15 characters)');
    if (!isIsoDate(c.ruling_date)) need.push('--ruling-date YYYY-MM-DD: when it was said');
    else if (today && c.ruling_date > today) need.push(`--ruling-date ${c.ruling_date}, which is in the future (today is ${today})`);
  } else if (kind === 'superseded') {
    const by = c.superseded_by;
    if (!by) need.push('--superseded-by <row id>: the row that now owns the question');
    else if (by === id) need.push(`--superseded-by ${by}, which is the row itself`);
    else if (!rowIds.includes(by)) need.push(`--superseded-by ${by}, which names no row in the ledger`);
  } else if (kind === 'merged') {
    if (String(c.acquirer ?? '').trim().length < 2) need.push('--acquirer <employer id or name>: whose board now carries these requisitions');
  }
  return need.map(n => `${kind} closure is missing ${n}`);
}

/**
 * The text a resolved row is judged on: BOTH places the ledger records proof, because it has two.
 * `--close --evidence` writes the closing proof to `evidence`, but `attempts` is the append-only
 * record where a measurement lands the moment it is made, so a row closed straight after a decisive
 * attempt has its proof there and nowhere else. Defined here so the two gate checks and the
 * grandfather list cannot disagree about what a row "says".
 */
export function closureEvidenceText(row) {
  const attempts = row?.attempts ?? [];
  const last = attempts[attempts.length - 1] ?? {};
  return [row?.evidence, row?.resolution, last.result].filter(Boolean).join(' ');
}

/** A short stable hash of that text. A grandfather entry pins it, so editing the closure re-opens the question. */
export function evidenceFingerprint(row) {
  return createHash('sha256').update(closureEvidenceText(row)).digest('hex').slice(0, 16);
}

#!/usr/bin/env node
/**
 * debt.mjs: the work ledger, so a session that dies loses no reasoning.
 *
 *   node engine/debt.mjs --resume            what a fresh session should read first
 *   node engine/debt.mjs                     the full ledger, grouped by state
 *   node engine/debt.mjs --render            write <client folder>/39-work-ledger.md (a local view; not committed once the ledger is one file per row)
 *   node engine/debt.mjs --shard             split data/coverage-debt.json into data/coverage-debt/<id>.json, one file per row (idempotent)
 *   node engine/debt.mjs --open <id> --title "..." --tier 1 --next "..." [--owner <agent>] [--actor <who>]
 *   node engine/debt.mjs --attempt <id> --what "..." --result "..." [--ruled-out] [--actor <who>] [--consult "<who or what was asked>"]
 *   node engine/debt.mjs --hypothesis <id> --says "..."
 *   node engine/debt.mjs --next <id> --says "..."
 *   node engine/debt.mjs --state <id> --says <working state>
 *
 * Closing a row names WHY it may leave the list, and each reason owes its own citation:
 *
 *   node engine/debt.mjs --close <id> --kind fix --actor <who> --fix-commit <sha> --run-commit <sha> --evidence "..."
 *   node engine/debt.mjs --close <id> --kind ruling --actor <who> --quote "..." --ruling-date YYYY-MM-DD [--ruled-by <who>]
 *   node engine/debt.mjs --close <id> --kind superseded --actor <who> --superseded-by <row id>
 *   node engine/debt.mjs --close <id> --kind merged --actor <who> --acquirer <employer> [--evidence "..."]
 *
 * And the rest of the lifecycle (WP-0.5, <client folder>/61-completeness-master-plan.md):
 *
 *   node engine/debt.mjs --reopen <id> --actor <who> --why "..." --next "..." [--state investigating]
 *   node engine/debt.mjs --signoff <id> --actor <who> --says "..." [--sweeps "<run>,<run>"]
 *   node engine/debt.mjs --defer <id> --until YYYY-MM-DD --approved-by cto|<approver id> --why "..."
 *   node engine/debt.mjs --concede <id> --retest-after YYYY-MM-DD --approved-by <approver id> --actor <who> --why "..."
 *   node engine/debt.mjs --stop-add --what "..." --why "..." --signed-by cto|<approver id> [--until YYYY-MM-DD]
 *   node engine/debt.mjs --stop-lift <n> --signed-by cto|<approver id> --why "..."
 *   node engine/debt.mjs --verify-closure <id>   re-check a fix closure recorded unverified on a shallow clone
 *
 * ## Why this file exists
 *
 * A session can hit its usage limit mid-investigation, and what it was carrying that matters
 * is not the code. The code is committed. What is lost is the REASONING: the four endpoint
 * shapes already tried, what the server said each time, which hypothesis survived, and what
 * the next command was going to be. That lives in a transcript, and a transcript is not a
 * handoff.
 *
 * The measured cost of not having this: Apple took five rounds of endpoint guessing, and at
 * least two of those rounds re-tried a shape an earlier round had already ruled out, because
 * nothing recorded the ruling. A thing proven false is worth as much as a thing proven true
 * and it is exactly as expensive to establish.
 *
 * So `attempts` is APPEND ONLY and every row carries a `next_action` written to be executed by
 * someone with no memory of the conversation at all.
 *
 * ## What WP-0.5 added, and why each piece is shaped the way it is
 *
 * The ledger preserved thought and had no clock (plan cause C4). The additions give it one
 * without making it a wall:
 *
 *  - A THIRD attempt is never refused. Ledger rule 2 says to write an attempt down when it
 *    fails, and a tool that blocks the write makes the next session re-derive what was learned.
 *    The row is flagged UNCONSULTED instead and `--resume` prints it first, until an attempt
 *    carries `--consult` naming who or what was asked (the coach, 2026-08-16: ask someone else at
 *    the second failure).
 *  - A closure owes a typed citation (lib/evidence.mjs). A `fix` cites the fix commit and a run
 *    commit that contains it, checked with `git merge-base --is-ancestor` LOCALLY, because a
 *    runner lands on a different commit than the one it read. On a shallow clone that check
 *    degrades loudly instead of failing (lib/ancestry.mjs).
 *  - `actor` is recorded so the separation of roles is enforceable: the auditor does not close a
 *    row it worked on, and nobody signs off their own closure.
 *  - `--reopen` restarts a row's clock, and `--signoff` appends rather than edits.
 *  - The ledger can carry a signed `stop_list`, printed before anything else, so a session starts
 *    from what is barred as well as from what is open.
 *
 * `YOUWORK_DATA_DIR` redirects the ledger like every other tool here, which is what lets the
 * suite exercise every verb against a copy in a temp directory.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateClosure, isIsoDate } from './lib/evidence.mjs';
import {
  SIGNERS, MAX_HORIZON_DAYS, UNCONSULTED_AT, attemptResult, isWorking, isUnconsulted, isDeferred, attemptsSinceConsult,
  daysBetween, addDays,
} from './lib/ledger-rules.mjs';
import { checkAncestry } from './lib/ancestry.mjs';
import { writeFileAtomic } from './lib/atomic-write.mjs';
import { loadData } from './lib/loaders.mjs';
import { isSharded, writeSharded, shardLedgerFile } from './lib/debt-store.mjs';
import { CLIENT_DIR_REL } from './lib/paths.mjs';
import { LEDGER_APPROVERS } from './lib/paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RENDER = join(HERE, '..', CLIENT_DIR_REL, '39-work-ledger.md');

/** The ledger lives in the data directory, which a caller may redirect (the suite does). */
export const ledgerPath = () => join(process.env.YOUWORK_DATA_DIR || join(HERE, '..', 'data'), 'coverage-debt.json');

/** Argument access over an explicit argv, so the verbs can be driven from a test as well as a shell. */
export function makeArgs(argv) {
  const flag = n => argv.includes(`--${n}`);
  const opt = (n, d = null) => {
    const i = argv.indexOf(`--${n}`);
    if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
    const eq = argv.find(a => a.startsWith(`--${n}=`));
    return eq ? eq.split('=').slice(1).join('=') : d;
  };
  return { flag, opt };
}

/**
 * States a row can be in, ordered by how much attention each deserves.
 *
 * `conceded` is new: an employer the arc has given up on FOR NOW, with a retest date and a named
 * approver. It is never counted as done (plan section 2), which is why it is its own state and not
 * a flavour of `resolved`.
 */
export const STATES = ['blocked', 'investigating', 'hypothesis_ready', 'awaiting_probe', 'conceded', 'resolved'];
/** The states `--state` and `--open` may set directly. `resolved` and `conceded` each owe a proof. */
const SETTABLE = STATES.filter(s => s !== 'resolved' && s !== 'conceded');

/**
 * Only a MISSING file is an empty ledger. A file that exists and does not parse is corrupt, and treating it as empty meant the
 * next --open or --attempt wrote a one-row ledger over every row, every attempt and every ruled-out hypothesis the programme
 * had recorded. Now it throws, so no writer reaches save() with a ledger it did not read.
 */
export async function load(path = ledgerPath()) {
  try { return await loadData('coverageDebt', { path, fallback: { updated: null, rows: [] } }); } catch (e) {
    if (e instanceof SyntaxError) {
      throw new Error(`the work ledger at ${path} exists but is not valid JSON (${e.message}). Nothing was written. Restore it from git (git checkout -- ${isSharded(path) ? path.replace(/\.json$/, '') : path}) rather than letting a writer overwrite it.`);
    }
    throw e;
  }
}

export async function save(ledger, today, path = ledgerPath()) {
  ledger.updated = today ?? ledger.updated;
  await mkdir(dirname(path), { recursive: true });
  // The directory form (one file per row, lib/debt-store.mjs) wins when it exists: only the rows that changed are written.
  if (isSharded(path)) { writeSharded(path, ledger); return; }
  await writeFileAtomic(path, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
}

/**
 * Priority: tier first, then how stuck it is.
 *
 * Tier 1 outranks everything, because a tier-1 employer contributing nothing is a hole in the
 * part of the board she most wants to be in. Within a tier, a row that is BLOCKED outranks one
 * that is merely awaiting a probe, because the probe will run by itself and the block will not.
 */
export function priority(row) {
  const stateRank = { blocked: 0, investigating: 1, hypothesis_ready: 2, awaiting_probe: 3, conceded: 6, resolved: 9 };
  return (row.tier ?? 9) * 10 + (stateRank[row.state] ?? 5);
}

export function openRows(ledger) {
  return ledger.rows.filter(r => r.state !== 'resolved').sort((a, b) => priority(a) - priority(b));
}

const actorOf = (opt) => {
  const a = opt('actor', process.env.YOUWORK_ACTOR ?? null);
  return a ? String(a).trim().toLowerCase() : null;
};
const need = (v, min = 1) => typeof v === 'string' && v.trim().length >= min;

/* ───────────────────────────── the handoff ───────────────────────────── */

function stopListLines(ledger, today) {
  const items = (ledger.stop_list?.items ?? []).filter(i => !i.lifted_at);
  const L = [];
  if (!items.length) {
    L.push('STOP LIST: none signed. Nothing is barred, so nothing has been ruled out of this round on purpose.');
    L.push('  (plan 61 section 7.5: the CTO signs one with `node engine/debt.mjs --stop-add`.)');
    L.push('');
    return L;
  }
  L.push(`STOP LIST (${items.length} item${items.length === 1 ? '' : 's'} barred; do not start any of this without the signer lifting it)`);
  for (const i of items) {
    const lapsed = i.until && daysBetween(today, i.until) != null && daysBetween(today, i.until) < 0;
    L.push(`  ${i.n}. ${i.what}`);
    L.push(`     why: ${i.why} | signed: ${i.signed_by} ${i.signed_at}${i.until ? ` | until ${i.until}${lapsed ? ' (LAPSED: re-sign or lift it)' : ''}` : ''}`);
  }
  L.push('');
  return L;
}

function rowLines(r, today) {
  const L = [];
  const flagged = isUnconsulted(r);
  L.push(`## ${flagged ? '[UNCONSULTED] ' : ''}t${r.tier ?? '?'} ${r.id}: ${r.title}`);
  const extra = [];
  if (r.owner) extra.push(`owner: ${r.owner}`);
  if (r.deferred_until) extra.push(`${isDeferred(r, today) ? 'DEFERRED until' : 'deferral LAPSED, was until'} ${r.deferred_until} (approved_by ${r.approved_by ?? 'nobody'})`);
  if (r.state === 'conceded') {
    const late = r.retest_after ? daysBetween(r.retest_after, today) : null;
    extra.push(`CONCEDED, retest after ${r.retest_after ?? '(none: invalid)'} (approved_by ${r.approved_by ?? 'nobody'})`
      + (late != null && late > 0 ? ` | RETEST OVERDUE by ${late} day${late === 1 ? '' : 's'}: measure it again or --reopen it` : ''));
  }
  L.push(`state: ${r.state}${extra.length ? ` | ${extra.join(' | ')}` : ''}`);
  if (flagged) {
    L.push(`UNCONSULTED: ${attemptsSinceConsult(r).length} attempts since the last consult. Record one with --attempt ${r.id} ... --consult "<who or what was asked>".`);
  }
  if (Array.isArray(r.reopened) && r.reopened.length) {
    const last = r.reopened[r.reopened.length - 1];
    L.push(`reopened ${r.reopened.length}x, last ${last.at} by ${last.actor ?? '?'}: ${last.why}`);
  }
  if (r.failing_request) L.push(`failing request: ${r.failing_request}`);
  if (r.server_said) L.push(`server said: ${r.server_said}`);
  if (r.hypothesis) L.push(`hypothesis: ${r.hypothesis}`);
  const tag = a => `${a.actor ? ` [${a.actor}]` : ''}${a.consult ? ` (consulted: ${a.consult})` : ''}`;
  const ruled = (r.attempts ?? []).filter(a => a.ruled_out);
  if (ruled.length) {
    L.push(`already RULED OUT (do not retry):`);
    for (const a of ruled) L.push(`  - ${a.what} → ${attemptResult(a)}${tag(a)}`);
  }
  const other = (r.attempts ?? []).filter(a => !a.ruled_out);
  if (other.length) {
    L.push(`other attempts:`);
    for (const a of other) L.push(`  - ${a.what} → ${attemptResult(a)}${tag(a)}`);
  }
  if (Array.isArray(r.signoffs) && r.signoffs.length) {
    L.push('signoffs:');
    for (const s of r.signoffs) L.push(`  - ${s.at} ${s.actor}: ${s.says}`);
  }
  L.push(`NEXT: ${r.next_action ?? '(none recorded, so this row is not resumable; fix that first)'}`);
  L.push('');
  return L;
}

/**
 * The handoff. This output alone has to be enough to continue the work.
 *
 * Deliberately prints the ruled-out list in full rather than a count. "Four things tried" tells
 * the next session nothing; naming them stops it trying a fifth that is really the second.
 *
 * Order: the signed stop list (what is barred), then rows nobody has asked a second perspective
 * about (the plan's forcing function, so they cannot be missed at the bottom of 260 lines), then
 * everything else by priority, then conceded rows, which are parked and never counted as done.
 */
export function resumeLines(ledger, today) {
  const open = openRows(ledger);
  const L = [...stopListLines(ledger, today)];
  L.push(`# Resume point, ${open.length} open, ledger updated ${ledger.updated ?? 'never'}\n`);
  if (!open.length) {
    L.push('Nothing open. Measure with `node engine/coverage.mjs` before believing that.');
    return L;
  }
  if (open.some(r => /\b(dispatch|run|after)\b[^.]{0,60}\b[a-z-]+\.yml/i.test(String(r.next_action ?? '')))) {
    L.push('Rows written before 2026-12-25 may say to dispatch a workflow of this repository (scout.yml, probe.yml, ingest.yml ...). There are none left: run the script of the same name');
    L.push('  from the session (node engine/probe.mjs --only=<id>, node engine/ingest.mjs <url>, node engine/verify-live.mjs --keys=<...>), and for a sweep start the public feed and pull it.');
    L.push('');
  }
  const flagged = open.filter(isUnconsulted);
  if (flagged.length) {
    L.push(`UNCONSULTED ROWS FIRST (${flagged.length}): ${UNCONSULTED_AT} or more attempts and nobody was asked for a second perspective.`);
    L.push('  Wall protocol (plan 61 section 7.2): at the second failure, dispatch agents with the MEASUREMENT, not the task,');
    L.push('  then record it so the flag clears: node engine/debt.mjs --attempt <id> --what "..." --result "..." --consult "<who or what was asked>"');
    L.push('');
  }
  const conceded = open.filter(r => r.state === 'conceded');
  const rest = open.filter(r => !isUnconsulted(r) && r.state !== 'conceded');
  for (const r of [...flagged, ...rest, ...conceded]) L.push(...rowLines(r, today));
  return L;
}

function printResume(ledger, today) {
  console.log(resumeLines(ledger, today).join('\n'));
}

/* ───────────────────────────── the verbs ───────────────────────────── */
/*
 * Each verb mutates the ledger it is handed and returns { message } or { error }. None touches the
 * disk, so each can be tested against an object, and the CLI below is a thin shell over them.
 */

export function attemptRow(ledger, id, { what, result, ruledOut = false, actor = null, consult = null }, today) {
  const row = ledger.rows.find(r => r.id === id);
  if (!row) return { error: `no row ${id}` };
  if (consult !== null && !need(consult, 10)) {
    return { error: '--consult needs text naming who or what was asked (at least 10 characters), e.g. --consult "cto + coverage-auditor control probe". A bare flag is not a consult.' };
  }
  // Append only. An attempt that is edited away is a ruling the next session has to re-earn.
  const a = { at: today, what: what ?? '(unspecified)', result: result ?? '(unspecified)', ruled_out: !!ruledOut };
  if (actor) a.actor = actor;
  if (consult) a.consult = consult;
  (row.attempts ??= []).push(a);
  let message = `recorded attempt on ${id} (${row.attempts.length} total)`;
  // NEVER refuse the write: ledger rule 2. Flag instead, loudly.
  if (isUnconsulted(row)) {
    message += `\nNOTE: ${id} is now UNCONSULTED (${attemptsSinceConsult(row).length} attempts since the last consult, threshold ${UNCONSULTED_AT}). `
      + '--resume will print it first until an attempt carries --consult "<who or what was asked>".';
  } else if (consult) {
    message += '\nconsult recorded: the unconsulted flag is cleared.';
  }
  return { message };
}

function closureFromOpts(opt) {
  return {
    kind: opt('kind'),
    fix_commit: opt('fix-commit'), run_commit: opt('run-commit'),
    quote: opt('quote'), ruling_date: opt('ruling-date'), ruled_by: opt('ruled-by'),
    superseded_by: opt('superseded-by'), acquirer: opt('acquirer'),
  };
}

export function closeRow(ledger, id, { closure, evidence = null, actor }, today, { ancestry = checkAncestry } = {}) {
  const row = ledger.rows.find(r => r.id === id);
  if (!row) return { error: `no row ${id}` };
  if (row.state === 'resolved') return { error: `${id} is already resolved. To work it again use --reopen ${id} --why "..." --next "..."` };
  // Every refusal that can be known up front is reported TOGETHER, so a caller who forgot both the
  // actor and the kind learns that from one run rather than from two.
  const problems = validateClosure(closure, { id, rowIds: ledger.rows.map(r => r.id), today });
  if (!actor) problems.push('--close needs --actor <who>: the separation of roles (the auditor never closes a row it worked on) cannot be enforced against nobody.');
  if (actor === 'coverage-auditor' && (row.attempts ?? []).some(a => a.actor === 'coverage-auditor')) {
    return { error: `coverage-auditor worked on ${id} and may not close it (plan 61 section 7.4). Another actor closes; the auditor signs off with --signoff.` };
  }
  if (problems.length) {
    return { error: `${id} was not closed. ${problems.join('\n')}\nLedger rule 4: close a row only against evidence a person with no memory of the conversation can look up.` };
  }
  if (closure.kind === 'superseded') {
    const target = ledger.rows.find(r => r.id === closure.superseded_by);
    if (target?.closure?.kind === 'superseded' && target.closure.superseded_by === id) {
      return { error: `${closure.superseded_by} is already superseded by ${id}: a supersession cannot point in a circle.` };
    }
  }
  const rec = { kind: closure.kind, actor };
  let ev = evidence;
  let message = `closed ${id} as ${closure.kind}`;
  if (closure.kind === 'fix') {
    if (!need(evidence, 30)) return { error: `${id} was not closed. A fix closure needs --evidence "<what the run showed, as a number>" (at least 30 characters) beside the two commits.` };
    const anc = ancestry(closure.fix_commit, closure.run_commit);
    if (anc.status === 'refused') return { error: `${id} was not closed. ${anc.problems.join(' ')}` };
    rec.fix_commit = anc.fix; rec.run_commit = anc.run; rec.ancestry = anc.status;
    if (anc.note) message += `\nWARNING: ${anc.note}`;
    ev = `${evidence} (fix ${anc.fix.slice(0, 12)}, proving run read ${anc.run.slice(0, 12)}, ancestry ${anc.status})`;
  } else if (closure.kind === 'ruling') {
    Object.assign(rec, { quote: closure.quote.trim(), ruling_date: closure.ruling_date });
    if (closure.ruled_by) rec.ruled_by = closure.ruled_by;
    ev = `Ruling${closure.ruled_by ? ` (${closure.ruled_by})` : ''} ${closure.ruling_date}: "${closure.quote.trim()}"${evidence ? ` ${evidence}` : ''}`;
  } else if (closure.kind === 'superseded') {
    rec.superseded_by = closure.superseded_by;
    ev = `Superseded by ${closure.superseded_by} (closed ${today})${evidence ? `: ${evidence}` : ''}`;
  } else if (closure.kind === 'merged') {
    rec.acquirer = closure.acquirer.trim();
    ev = `Merged into ${rec.acquirer}'s board (closed ${today})${evidence ? `: ${evidence}` : ''}`;
  }
  row.state = 'resolved';
  row.evidence = ev;
  row.closed_at = today;
  row.closed_by = actor;
  row.closure = rec;
  return { message };
}

export function reopenRow(ledger, id, { why, next, state = 'investigating', actor }, today) {
  const row = ledger.rows.find(r => r.id === id);
  if (!row) return { error: `no row ${id}` };
  if (row.state !== 'resolved' && row.state !== 'conceded') return { error: `${id} is ${row.state}, not closed or conceded, so there is nothing to reopen.` };
  if (!actor) return { error: '--reopen needs --actor <who>' };
  if (!need(why, 20)) return { error: '--reopen needs --why "<what the re-check found, at least 20 characters>": a reopening is a finding, and it is the first thing the next session reads.' };
  if (!need(next, 10)) return { error: '--reopen needs --next "<the executable next action>": a reopened row with no next action is not resumable (ledger rule 3).' };
  if (!SETTABLE.includes(state)) return { error: `--state ${state} is not a working state. Known: ${SETTABLE.join(', ')}` };
  // The proof it WAS closed on is kept, not deleted: a reopening that erases the closure erases the
  // evidence of what was believed, and the next session re-earns it.
  const prior = { state: row.state };
  for (const k of ['closed_at', 'closed_by', 'evidence', 'closure', 'conceded_at', 'conceded_by', 'conceded_why', 'retest_after', 'approved_by']) {
    if (row[k] !== undefined) { prior[k] = row[k]; delete row[k]; }
  }
  (row.reopened ??= []).push({ at: today, actor, why: why.trim(), prior });
  row.state = state;
  row.next_action = next;
  return { message: `reopened ${id} as ${state}; its clock restarts today (a row with no attempt after ${today} is untouched again)` };
}

export function signoffRow(ledger, id, { says, actor, sweeps = null }, today) {
  const row = ledger.rows.find(r => r.id === id);
  if (!row) return { error: `no row ${id}` };
  if (!actor) return { error: '--signoff needs --actor <who>' };
  if (!need(says, 15)) return { error: '--signoff needs --says "<what you re-measured and found, at least 15 characters>": a signoff is a statement, not a click.' };
  const closer = row.closed_by ?? row.closure?.actor ?? null;
  if (row.state === 'resolved' && closer && closer === actor) {
    return { error: `${actor} closed ${id} and may not sign off its own closure (plan 61 section 7.4: nobody audits their own work).` };
  }
  const s = { at: today, actor, says: says.trim() };
  if (sweeps) s.sweeps = String(sweeps).split(',').map(x => x.trim()).filter(Boolean);
  (row.signoffs ??= []).push(s);
  return { message: `signoff recorded on ${id} by ${actor} (${row.signoffs.length} total)` };
}

export function deferRow(ledger, id, { until, approvedBy, why }, today) {
  const row = ledger.rows.find(r => r.id === id);
  if (!row) return { error: `no row ${id}` };
  if (!isWorking(row)) return { error: `${id} is ${row.state}; only an open row can be deferred.` };
  if (!isIsoDate(until)) return { error: '--defer needs --until YYYY-MM-DD' };
  const left = daysBetween(today, until);
  if (left == null || left < 1) return { error: `--until ${until} is not after today (${today}).` };
  if (left > MAX_HORIZON_DAYS) return { error: `--until ${until} is ${left} days away. A deferral runs at most ${MAX_HORIZON_DAYS} days (the latest is ${addDays(today, MAX_HORIZON_DAYS)}); beyond that it is shelving, which is what the zero-attempt clock exists to stop.` };
  const by = String(approvedBy ?? '').toLowerCase();
  if (!['cto', ...LEDGER_APPROVERS].includes(by)) return { error: `--defer needs --approved-by ${['cto', ...LEDGER_APPROVERS].join('|')}: an unsigned deferral is not an excuse.` };
  if (!need(why, 20)) return { error: '--defer needs --why "<the reason, at least 20 characters>"' };
  row.deferred_until = until;
  row.deferred_why = why.trim();
  row.approved_by = by;
  return { message: `deferred ${id} until ${until}, approved by ${by}` };
}

export function concedeRow(ledger, id, { retestAfter, approvedBy, why, actor }, today) {
  const row = ledger.rows.find(r => r.id === id);
  if (!row) return { error: `no row ${id}` };
  if (!isWorking(row)) return { error: `${id} is ${row.state}; only an open row can be conceded.` };
  if (!actor) return { error: '--concede needs --actor <who>' };
  if (!isIsoDate(retestAfter)) return { error: '--concede needs --retest-after YYYY-MM-DD: a concession with no retest date is a closure by another name.' };
  const left = daysBetween(today, retestAfter);
  if (left == null || left < 1 || left > MAX_HORIZON_DAYS) {
    return { error: `--retest-after ${retestAfter} must fall within ${MAX_HORIZON_DAYS} days after today (${today}), no later than ${addDays(today, MAX_HORIZON_DAYS)}.` };
  }
  const approver = String(approvedBy ?? '').toLowerCase();
  if (!LEDGER_APPROVERS.includes(approver)) return { error: `--concede needs --approved-by ${LEDGER_APPROVERS.join('|')}: the CTO proposes, the auditor verifies, an owner confirms (plan 61 section 7.4, D5; either owner since 2026-12-11).` };
  if (!need(why, 20)) return { error: '--concede needs --why "<which method classes were graded and what each returned, at least 20 characters>"' };
  // A signoff made before the last reopening certified a closure that has since been undone, so it
  // does not vouch for the row as it stands now.
  const since = Array.isArray(row.reopened) && row.reopened.length ? String(row.reopened[row.reopened.length - 1].at ?? '') : '';
  const verified = (row.signoffs ?? []).some(s => s.actor === 'coverage-auditor' && s.actor !== actor && String(s.at ?? '') >= since);
  if (!verified) return { error: `${id} has no coverage-auditor signoff${since ? ` since it was reopened on ${since}` : ''}. Conceding needs the auditor to have re-measured it: node engine/debt.mjs --signoff ${id} --actor coverage-auditor --says "..."` };
  row.state = 'conceded';
  row.conceded_at = today;
  row.conceded_by = actor;
  row.conceded_why = why.trim();
  row.retest_after = retestAfter;
  row.approved_by = approver;
  return { message: `conceded ${id}; it is NOT complete and is retested after ${retestAfter}` };
}

export function stopAdd(ledger, { what, why, signedBy, until = null }, today) {
  const by = String(signedBy ?? '').toLowerCase();
  if (!SIGNERS.includes(by)) return { error: `--signed-by must be one of ${SIGNERS.join(', ')}: an unsigned stop list is a suggestion.` };
  if (!need(what, 10) || !need(why, 10)) return { error: '--stop-add needs --what "<the work that is barred>" and --why "<the number it waits on>"' };
  if (until !== null && !isIsoDate(until)) return { error: '--until must be YYYY-MM-DD' };
  const list = (ledger.stop_list ??= { items: [] });
  const n = Math.max(0, ...list.items.map(i => i.n ?? 0)) + 1;
  list.items.push({ n, what: what.trim(), why: why.trim(), signed_by: by, signed_at: today, ...(until ? { until } : {}) });
  return { message: `stop-list item ${n} signed by ${by}` };
}

export function stopLift(ledger, n, { signedBy, why }, today) {
  const by = String(signedBy ?? '').toLowerCase();
  if (!SIGNERS.includes(by)) return { error: `--signed-by must be one of ${SIGNERS.join(', ')}` };
  const item = (ledger.stop_list?.items ?? []).find(i => i.n === Number(n));
  if (!item) return { error: `no stop-list item ${n}` };
  if (item.lifted_at) return { error: `stop-list item ${n} is already lifted` };
  if (!need(why, 10)) return { error: '--stop-lift needs --why "<the number that moved>"' };
  Object.assign(item, { lifted_at: today, lifted_by: by, lifted_why: why.trim() });
  return { message: `stop-list item ${n} lifted by ${by}` };
}

export function verifyClosure(ledger, id, { ancestry = checkAncestry } = {}) {
  const row = ledger.rows.find(r => r.id === id);
  if (!row) return { error: `no row ${id}` };
  const c = row.closure;
  if (!c || c.kind !== 'fix') return { error: `${id} has no fix closure to verify.` };
  const anc = ancestry(c.fix_commit, c.run_commit);
  if (anc.status === 'refused') return { error: `${id}: closure does NOT verify. ${anc.problems.join(' ')} Reopen it: node engine/debt.mjs --reopen ${id} --actor <who> --why "..." --next "..."` };
  c.fix_commit = anc.fix; c.run_commit = anc.run; c.ancestry = anc.status;
  return { message: anc.status === 'verified' ? `${id}: ancestry verified` : `${id}: still unverified. ${anc.note}` };
}

/* ───────────────────────────── rendering ───────────────────────────── */

export function render(ledger) {
  const open = openRows(ledger);
  const done = ledger.rows.filter(r => r.state === 'resolved');
  const out = [];
  out.push('# The work ledger');
  out.push('');
  out.push('Generated by `node engine/debt.mjs --render`. Do not hand-edit: the source of truth is');
  out.push("`data/coverage-debt/` (one file per row; the older single file is `data/coverage-debt.json`), and a fresh session should start with");
  out.push('`node engine/debt.mjs --resume` rather than with this file.');
  out.push('');
  out.push(`**${open.length} open, ${done.length} resolved.** Ledger updated ${ledger.updated ?? 'never'}.`);
  out.push('');
  const stops = (ledger.stop_list?.items ?? []).filter(i => !i.lifted_at);
  if (stops.length) {
    out.push('## Stop list (signed; barred until lifted)');
    out.push('');
    for (const i of stops) out.push(`${i.n}. ${i.what} *(why: ${i.why}; signed ${i.signed_by} ${i.signed_at}${i.until ? `; until ${i.until}` : ''})*`);
    out.push('');
  }
  out.push('## Open, in priority order');
  out.push('');
  out.push('| Tier | Id | What is wrong | State | Next action |');
  out.push('|---|---|---|---|---|');
  for (const r of open) {
    const next = String(r.next_action ?? '').replace(/\|/g, '\\|').slice(0, 160);
    out.push(`| ${r.tier ?? '?'} | \`${r.id}\` | ${String(r.title).replace(/\|/g, '\\|')} | ${r.state} | ${next} |`);
  }
  out.push('');
  for (const r of open) {
    out.push(`### \`${r.id}\`: ${r.title}`);
    out.push('');
    if (r.state === 'conceded') out.push(`- **Conceded, NOT complete.** Retest after ${r.retest_after ?? '(missing)'}, approved by ${r.approved_by ?? '(nobody)'}.`);
    if (r.failing_request) out.push(`- **Failing request:** \`${r.failing_request}\``);
    if (r.server_said) out.push(`- **Server said:** ${r.server_said}`);
    if (r.hypothesis) out.push(`- **Live hypothesis:** ${r.hypothesis}`);
    out.push(`- **Next action:** ${r.next_action ?? 'NOT RESUMABLE, no next action recorded'}`);
    const ruled = (r.attempts ?? []).filter(a => a.ruled_out);
    if (ruled.length) {
      out.push('- **Ruled out, do not retry:**');
      for (const a of ruled) out.push(`  - ${a.what} → ${attemptResult(a)}${a.at ? ` (${a.at})` : ''}`);
    }
    const other = (r.attempts ?? []).filter(a => !a.ruled_out);
    if (other.length) {
      out.push('- **Other attempts:**');
      for (const a of other) out.push(`  - ${a.what} → ${attemptResult(a)}${a.at ? ` (${a.at})` : ''}`);
    }
    out.push('');
  }
  if (done.length) {
    out.push('## Resolved');
    out.push('');
    out.push('| Id | What it was | Evidence that closed it |');
    out.push('|---|---|---|');
    for (const r of done) {
      const kind = r.closure?.kind ? `[${r.closure.kind}] ` : '';
      out.push(`| \`${r.id}\` | ${String(r.title).replace(/\|/g, '\\|')} | ${kind}${String(r.evidence ?? '').replace(/\|/g, '\\|')} |`);
    }
    out.push('');
  }
  return out.join('\n') + '\n';
}

function summarise(ledger) {
  const byState = {};
  for (const r of ledger.rows) (byState[r.state] ??= []).push(r);
  console.log(`ledger updated ${ledger.updated ?? 'never'}, ${ledger.rows.length} rows\n`);
  for (const s of STATES) {
    const rows = byState[s] ?? [];
    if (!rows.length) continue;
    console.log(`${s} (${rows.length})`);
    for (const r of rows.sort((a, b) => priority(a) - priority(b))) {
      console.log(`  t${r.tier ?? '?'} ${r.id.padEnd(22)} ${String(r.title).slice(0, 78)}`);
    }
    console.log('');
  }
}

/* ───────────────────────────── the shell ───────────────────────────── */

export async function main(argv = process.argv.slice(2)) {
  const { flag, opt } = makeArgs(argv);
  const path = ledgerPath();
  const ledger = await load(path);
  const today = opt('today', new Date().toISOString().slice(0, 10));
  // Every date this tool writes comes from here, so a typo would corrupt the clock of every row it touches.
  if (!isIsoDate(today)) { console.error(`--today ${today} is not a YYYY-MM-DD date`); process.exitCode = 1; return; }
  const actor = actorOf(opt);
  const done = async r => {
    if (r.error) { console.error(r.error); process.exitCode = 1; return; }
    await save(ledger, today, path);
    console.log(r.message);
  };

  const openId = opt('open');
  if (openId) {
    const existing = ledger.rows.find(r => r.id === openId);
    const row = existing ?? { id: openId, attempts: [] };
    const asked = opt('state');
    // `--open --state resolved` would close a row with no proof. Same hole `--state` had.
    if (asked && !SETTABLE.includes(asked)) {
      console.error(`--state ${asked} cannot be set here. Working states: ${SETTABLE.join(', ')}. A row is closed with --close and conceded with --concede.`);
      process.exitCode = 1; return;
    }
    // Updating the text of a closed or conceded row is fine; changing its state around --reopen is not.
    if (asked && existing && !isWorking(existing)) {
      console.error(`${openId} is ${existing.state}. Use --reopen ${openId} --actor <who> --why "..." --next "..." so the reopening is recorded.`);
      process.exitCode = 1; return;
    }
    row.title = opt('title', row.title ?? openId);
    row.tier = Number(opt('tier', row.tier ?? 3));
    row.state = asked ?? row.state ?? 'investigating';
    row.opened_at = row.opened_at ?? today;
    if (!existing && actor) row.opened_by = actor;
    if (opt('owner')) row.owner = opt('owner');
    if (opt('request')) row.failing_request = opt('request');
    if (opt('said')) row.server_said = opt('said');
    if (opt('hypothesis')) row.hypothesis = opt('hypothesis');
    if (opt('next')) row.next_action = opt('next');
    if (!existing) ledger.rows.push(row);
    await save(ledger, today, path);
    console.log(`${existing ? 'updated' : 'opened'} ${openId}`);
    return;
  }

  const attemptId = opt('attempt');
  if (attemptId) {
    if (flag('consult') && !opt('consult')) {
      console.error('--consult needs text naming who or what was asked, e.g. --consult "cto + coverage-auditor control probe"');
      process.exitCode = 1; return;
    }
    return done(attemptRow(ledger, attemptId, {
      what: opt('what', '(unspecified)'), result: opt('result', '(unspecified)'), ruledOut: flag('ruled-out'),
      actor, consult: opt('consult'),
    }, today));
  }

  // These verbs carry their own --next / --state / --says options, so they are matched BEFORE the
  // three single-field setters below, which would otherwise read those as a row id.
  const closeId = opt('close');
  if (closeId) {
    return done(closeRow(ledger, closeId, { closure: closureFromOpts(opt), evidence: opt('evidence'), actor }, today));
  }

  const reopenId = opt('reopen');
  if (reopenId) return done(reopenRow(ledger, reopenId, { why: opt('why'), next: opt('next'), state: opt('state', 'investigating'), actor }, today));

  const signoffId = opt('signoff');
  if (signoffId) return done(signoffRow(ledger, signoffId, { says: opt('says'), actor, sweeps: opt('sweeps') }, today));

  const deferId = opt('defer');
  if (deferId) return done(deferRow(ledger, deferId, { until: opt('until'), approvedBy: opt('approved-by'), why: opt('why') }, today));

  const concedeId = opt('concede');
  if (concedeId) return done(concedeRow(ledger, concedeId, { retestAfter: opt('retest-after'), approvedBy: opt('approved-by'), why: opt('why'), actor }, today));

  if (flag('stop-add')) return done(stopAdd(ledger, { what: opt('what'), why: opt('why'), signedBy: opt('signed-by'), until: opt('until') }, today));
  const liftN = opt('stop-lift');
  if (liftN) return done(stopLift(ledger, liftN, { signedBy: opt('signed-by'), why: opt('why') }, today));

  const verifyId = opt('verify-closure');
  if (verifyId) return done(verifyClosure(ledger, verifyId));

  for (const [f, key] of [['hypothesis', 'hypothesis'], ['next', 'next_action'], ['state', 'state']]) {
    const id = opt(f);
    if (!id) continue;
    const row = ledger.rows.find(r => r.id === id);
    if (!row) { console.error(`no row ${id}`); process.exitCode = 1; return; }
    /**
     * Refuse an EMPTY write. `opt('says', opt('to', ''))` returned '' when the flag was
     * forgotten, so `node engine/debt.mjs --next cisco` erased the one field this ledger's own
     * rule 3 says must be executable by a session with no memory, and printed "next set on
     * cisco" as if it had worked. A tool whose whole purpose is to preserve reasoning must not
     * have a one-typo path that deletes it.
     */
    const value = opt('says', opt('to', null));
    if (value == null || value === '') {
      console.error(`--${f} needs --says "..." (refusing to blank ${key} on ${id})`);
      process.exitCode = 1; return;
    }
    if (key === 'state' && !STATES.includes(value)) {
      console.error(`unknown state "${value}". Known: ${STATES.join(', ')}`);
      process.exitCode = 1; return;
    }
    /**
     * `--state <id> --says resolved` used to close a row with no evidence at all, around the one
     * check ledger rule 4 depends on. Closing and conceding each owe a typed proof, so neither is
     * reachable from here.
     */
    if (key === 'state' && !SETTABLE.includes(value)) {
      console.error(`--state cannot set "${value}". Use --close ${id} --kind ... for a closure or --concede ${id} for a concession; each owes a citation.`);
      process.exitCode = 1; return;
    }
    if (key === 'state' && (row.state === 'resolved' || row.state === 'conceded')) {
      console.error(`${id} is ${row.state}. Use --reopen ${id} --actor <who> --why "..." --next "..." so the reopening is recorded.`);
      process.exitCode = 1; return;
    }
    row[key] = value;
    await save(ledger, today, path);
    console.log(`${f} set on ${id}`);
    return;
  }

  if (flag('shard')) {
    const r = shardLedgerFile(path);
    console.log(`${r.already ? 'already one file per row' : 'split the ledger into one file per row'}: ${r.rows} rows, ${r.written} files written, ${r.removed} removed`);
    return;
  }
  if (flag('render')) {
    await writeFileAtomic(RENDER, render(ledger), 'utf8');
    console.log(`rendered ${RENDER}`);
    return;
  }
  if (flag('resume')) { printResume(ledger, today); return; }
  summarise(ledger);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try { await main(); } catch (e) { console.error(e.message); process.exitCode = 1; }
}

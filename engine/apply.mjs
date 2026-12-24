#!/usr/bin/env node
/**
 * apply.mjs: the half of the campaign that happens after the engine finds the role.
 *
 *   node engine/apply.mjs status              the funnel, the response rate, the honest read
 *   node engine/apply.mjs stalled [--days N]  kits built and never sent, oldest first
 *   node engine/apply.mjs log <id> <state> [--reason "..."] [--stage ...] [--note "..."]
 *   node engine/apply.mjs --json              machine-readable, for the session hook
 *
 * Why this exists
 * ---------------
 * `/log` has been a prose command with nothing underneath it: it told a session to resolve
 * an application, advance a state and capture a debrief, and left the shape of all three to
 * whichever session happened to run it. So no two sessions would have written the same
 * record, and `verify-data.mjs` could not check a shape nobody had committed to.
 *
 * More to the point, nothing ever READ the ledger back. Measured 2026-08-23: 26 tracked
 * roles, 21 not started, zero submitted, and one finished kit sitting untouched
 * since 2026-08-08 while ranking top of the list five runs running. The engine had no way
 * to notice, because noticing was nobody's job.
 *
 * This is that job. `status` is the feedback loop the CTO brief says is missing; `stalled`
 * is the alarm that would have fired on day three of that kit.
 *
 * What it will NOT do, ever: submit anything. Gate 5 is absolute, and this file only
 * records what a human already did.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPipeline, savePipeline, loadJobs, loadLiveness, advance, noteOnly, PIPELINE_STATES } from './lib/store.mjs';
import { outcomeReport, stalledKits, orphanKits, MIN_SAMPLE, staleKitsToIgnore } from './lib/outcomes.mjs';
import { isEntrypoint, runAsCommand, ExitCode, catchExit } from './lib/entrypoint.mjs';
import { APPLICATIONS_DIR_REL, roleName } from './lib/paths.mjs';

/**
 * The words people use for a state. The command names one application and one word, so there is no sentence to misread here (the email
 * reader, lib/email-parse.mjs, has that problem and keeps its own shorter list). Silence is not a word: nothing maps "ghosted".
 */
export const STATE_WORDS = Object.freeze({
  sent: 'applied', submitted: 'applied', replied: 'responded', 'heard back': 'responded', screen: 'interviewing', 'phone screen': 'interviewing', 'recruiter screen': 'interviewing',
  interview: 'interviewing', rejected: 'closed', rejection: 'closed', declined: 'closed', withdrawn: 'closed', withdrew: 'closed', skip: 'ignored', skipped: 'ignored',
});
/** Names come from the team in youwork.json; the code names roles, never people. */
const CAND = roleName('candidate'), COACH = roleName('coach');

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Reconcile the kits on disk against the ledger.
 *
 * Best-effort by design: a missing or unreadable applications/ directory must not take
 * `status` down, because status is the thing that reports the damage.
 */
function readOrphanKits(pipeline) {
  const root = join(REPO, APPLICATIONS_DIR_REL);
  let dirs;
  try {
    dirs = readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && d.name !== 'base').map(d => d.name);   // applications/base is the base resume, for no job
  } catch { return []; }
  const keyOf = d => {
    try { return JSON.parse(readFileSync(join(root, d, 'job.json'), 'utf8')).key ?? null; } catch { return null; }
  };
  return orphanKits(dirs, pipeline, keyOf);
}

/**
 * Parse argv ONCE, consuming each flag's value so it can never be read as a positional.
 *
 * The bug this replaces was live and it corrupted the ledger rather than erroring:
 * `log --reason "not a fit" A13 applied` filtered `--reason` out of the positionals and
 * left its VALUE behind, so the parser read "not a fit" as the application and "A13" as
 * the state. Flags after the positionals happened to work, which is the worst version of
 * this: it behaves correctly right up until someone types the arguments in the other
 * order, and then it writes an outcome against the wrong requisition.
 *
 * `--flag=value` and `--flag value` both work; a flag with no value is boolean true.
 * VALUE_FLAGS is what makes it unambiguous: only these consume a following token, so a
 * boolean flag can never swallow the positional after it.
 */
const VALUE_FLAGS = new Set(['reason', 'stage', 'note', 'days', 'why']);

export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { positional.push(a); continue; }
    const body = a.slice(2);
    if (body.includes('=')) {
      flags[body.slice(0, body.indexOf('='))] = body.slice(body.indexOf('=') + 1);
      continue;
    }
    if (VALUE_FLAGS.has(body) && i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      flags[body] = argv[++i];
      continue;
    }
    flags[body] = true;
  }
  return { positional, flags };
}

const pct = r => (r === null ? 'unmeasured' : `${Math.round(r * 100)}%`);

/**
 * Resolve what she typed to a pipeline key.
 *
 * She speaks in pick codes ("A13"), which is the whole point of pick codes, but the ledger
 * is keyed by requisition. Company names are accepted too and are the likeliest thing to be
 * ambiguous, so an ambiguous match REFUSES and lists the candidates rather than guessing:
 * logging a rejection against the wrong application corrupts the only feedback loop the
 * system has, and it does it silently.
 */
export function resolveKey(input, pipeline, jobs) {
  const needle = String(input ?? '').trim();
  if (!needle) return { error: 'no application given' };
  const lower = needle.toLowerCase();

  if (pipeline[needle]) return { key: needle };

  const hits = new Set();
  /**
   * Pick code, via the corpus, matched on the NUMBER.
   *
   * This used to compare the whole code, and that made the feedback loop hostage to a letter
   * that is documented as moving. `A13` becomes `W13` the moment its kit is built, which is
   * exactly the moment she is most likely to type it into `/log`, and the answer she got was
   * "no application matches A13" about a requisition sitting in front of her. Only the number
   * belongs to the requisition; the docs have always said so.
   */
  for (const j of jobs?.jobs ?? []) {
    if (samePick(j.pick_id, needle) && pipeline[j.key]) hits.add(j.key);
  }
  // Key fragment or company/title text, via the ledger itself.
  for (const [key, e] of Object.entries(pipeline)) {
    if (!e || typeof e !== 'object') continue;
    const hay = [key, e.company, e.title].filter(Boolean).join(' ').toLowerCase();
    if (key.toLowerCase() === lower || hay.includes(lower)) hits.add(key);
  }

  const found = [...hits];
  if (found.length === 1) return { key: found[0] };
  if (found.length > 1) {
    return {
      error: `"${needle}" matches ${found.length} applications, so it is ambiguous. Name one of:\n` +
        found.map(k => `  ${k}  ${pipeline[k]?.company ?? ''} ${pipeline[k]?.title ?? ''}`.trimEnd()).join('\n'),
    };
  }

  // Nothing in the ledger. Fall back to the CORPUS, so an outcome can be logged for a role
  // she applied to straight from the digest without going through /pick first.
  //
  // This is the common case, not an edge case, and without it the feedback loop is
  // unusable for most of what she does: measured 2026-08-24, she has 19 roles in the apply
  // band and 2 kits. `/log B40 applied` answered "no application matches B40" for a live
  // Rubrik requisition sitting in the corpus she was reading it from.
  //
  // Deliberately narrower than the ledger lookup above: only an EXACT pick code or an
  // EXACT key may create an entry. Company-name text matching would be wildly ambiguous
  // across a 365-role corpus, and creating a wrong entry is worse than refusing, so a
  // precise identifier can create and a fuzzy one cannot.
  const corpus = (jobs?.jobs ?? []).filter(j =>
    samePick(j.pick_id, needle) || String(j.key ?? '').toLowerCase() === lower);
  if (corpus.length === 1) return { key: corpus[0].key, fromCorpus: corpus[0] };
  if (corpus.length > 1) {
    return {
      error: `"${needle}" matches ${corpus.length} live requisitions. Name the key:\n` +
        corpus.map(j => `  ${j.key}  ${j.company ?? ''} ${j.title ?? ''}`.trimEnd()).join('\n'),
    };
  }

  return {
    error: `no application matches "${needle}", and no live requisition carries that pick number or key.\n` +
      'A pick NUMBER belongs to its requisition for as long as the req is open, so if this one does ' +
      'not resolve the requisition has most likely closed. Try the requisition key ' +
      '(e.g. rubrik:7985010), which never changes.',
  };
}

/**
 * Do two pick codes name the same requisition?
 *
 * The NUMBER is the identity and the LETTER is the band, which moves when a score crosses a
 * threshold or when she acts on the role. A bare number is accepted too, because she has been
 * told to match on the number and should not then be refused for doing it.
 */
function samePick(a, b) {
  const n = c => String(c ?? '').match(/(\d+)\s*$/)?.[1] ?? null;
  const x = n(a);
  return x !== null && x === n(b) && /^[A-Za-z]?\d+$/.test(String(b ?? '').trim());
}

/** Seed a new ledger entry from a corpus record, so a first log carries its own context. */
export function seedFromJob(job) {
  return {
    title: job.title ?? null,
    company: job.company ?? null,
    apply_url: job.apply_url ?? null,
    resume_variant: job.fit?.resume_variant ?? null,
    track: job.fit?.track ?? null,
    score: Number.isFinite(job.fit?.score) ? job.fit.score : null,
  };
}

function renderStatus(report, orphans = []) {
  const { counts, stats, stalled, notes, by_resume_variant: byVariant, by_track: byTrack, unreadable } = report;
  const lines = [];

  lines.push('# Application funnel\n');
  const live = PIPELINE_STATES.filter(s => counts[s] > 0);
  if (!live.length) {
    lines.push('The pipeline is empty. Nothing has been shortlisted into it yet.\n');
  } else {
    for (const s of PIPELINE_STATES) {
      if (!counts[s]) continue;
      lines.push(`  ${String(counts[s]).padStart(3)}  ${s}`);
    }
    lines.push('');
  }

  // The alarm, and it goes above the statistics because it is actionable and they are not.
  if (stalled.length) {
    lines.push(`## ${stalled.length} finished kit${stalled.length > 1 ? 's' : ''}, built and not sent\n`);
    for (const k of stalled) {
      const risk = k.stale_risk ? '  [req may have closed]' : '';
      lines.push(`  ${String(k.days_waiting).padStart(3)}d  ${k.company ?? '?'}, ${k.title ?? k.key}${risk}`);
      if (k.apply_url) lines.push(`        ${k.apply_url}`);
    }
    lines.push('');
  }

  lines.push('## Response\n');
  if (!stats.submitted) {
    lines.push('  Nothing submitted yet, so the response rate is UNMEASURED rather than zero.');
    lines.push('  A rate of 0% would mean employers are not answering. That is not what this says.\n');
  } else {
    lines.push(`  submitted            ${stats.submitted}`);
    lines.push(`  responded            ${stats.responded}  (${pct(stats.rate)})${stats.enough ? '' : `  [under ${MIN_SAMPLE}, too early to read]`}`);
    if (stats.median_days_to_response !== null) lines.push(`  median days to reply ${stats.median_days_to_response}`);
    if (stats.awaiting) lines.push(`  still waiting        ${stats.awaiting}${stats.median_days_waiting !== null ? `  (median ${stats.median_days_waiting}d so far)` : ''}`);
    if (stats.interviews) lines.push(`  reached interview    ${stats.interviews}`);
    if (stats.offers) lines.push(`  offers               ${stats.offers}`);
    lines.push('');
  }

  for (const [label, rows] of [['resume variant', byVariant], ['track', byTrack]]) {
    if (!rows.length) continue;
    lines.push(`## By ${label}\n`);
    for (const r of rows) {
      lines.push(`  ${String(r.submitted).padStart(3)} sent  ${String(r.responded).padStart(3)} back  ${pct(r.rate).padStart(10)}  ${r.value}${r.enough ? '' : '  [too few to read]'}`);
    }
    lines.push('');
  }

  lines.push('## What this says\n');
  if (!notes.length) lines.push('  Nothing yet that is true enough to act on.');
  for (const n of notes) lines.push(`  ${n.confident ? '*' : '?'} ${n.text}`);
  lines.push('');

  if (orphans.length) {
    lines.push('## Kits on disk that the ledger does not know about\n');
    for (const o of orphans) lines.push(`  applications/${o.dir}${o.key ? `  (${o.key})` : ''}`);
    lines.push(
      '  A kit nothing tracks is invisible to the stall alarm and inflates any count taken\n' +
      '  from the directory listing. Either log it into the pipeline, or delete the directory\n' +
      '  if it was never a real requisition.\n');
  }

  if (unreadable.length) {
    lines.push('## Rows the reports cannot read\n');
    for (const r of unreadable) lines.push(`  ${r.key}  state: ${r.state ?? '(missing)'}`);
    lines.push(`  A row with an unrecognised state is invisible to every number above. Fix it with\n  \`node engine/apply.mjs log <key> <state>\`, or correct data/pipeline.json by hand.\n`);
  }

  return lines.join('\n');
}

export async function main(argv = process.argv.slice(2)) {
  return catchExit(() => run(argv));
}

async function run(argv) {
  const { positional, flags } = parseArgs(argv);
  /** A flag's value, or null. `true` (given with no value) is not a value. */
  const flag = name => (typeof flags[name] === 'string' ? flags[name] : null);
  const has = name => name in flags;

  /**
   * A flag that must be a positive number, e.g. `--days 7`.
   * `--days` with no value used to become `true`, and `Number(true)` is 1, which silently
   * reported every kit over a day old as stalled.
   */
  const numFlag = (name, fallback) => {
    const v = flag(name);
    if (v === null) return fallback;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) {
      console.error(`--${name} needs a number, got "${v}"`);
      throw new ExitCode(2);
    }
    return n;
  };
  const cmd = positional[0] ?? 'status';
  const pipeline = await loadPipeline();
  const now = new Date().toISOString();

  if (cmd === 'log') {
    const [, who, said] = positional;
    const state = STATE_WORDS[String(said ?? '').toLowerCase().trim()] ?? said;
    if (!who || !state) {
      console.error('usage: node engine/apply.mjs log <pick-id|key|company> <state> [--reason "..."] [--stage ...] [--note "..."]');
      console.error(`states: ${PIPELINE_STATES.join(', ')}`);
      return 2;
    }
    if (!PIPELINE_STATES.includes(state)) {
      console.error(`unknown state "${said}". Expected one of: ${PIPELINE_STATES.join(', ')} (or a plain word: ${Object.keys(STATE_WORDS).join(', ')})`);
      return 2;
    }
    const jobs = await loadJobs().catch(() => ({ jobs: [] }));
    const { key, error, fromCorpus } = resolveKey(who, pipeline, jobs);
    if (error) { console.error(error); return 2; }

    // A role logged straight from the digest arrives with no ledger entry, so it is seeded
    // from the corpus. Without company, title, track and resume_variant, the new row would
    // be invisible to every per-dimension breakdown the feedback loop is built on.
    const meta = fromCorpus ? seedFromJob(fromCorpus) : {};
    // The word that was said, kept beside the state: "withdrawn" and "rejected" both end an application, and only one is the employer's answer.
    if (String(said ?? '').toLowerCase().trim() !== state) meta.said = String(said).toLowerCase().trim();
    else if (pipeline[key]?.said) meta.said = undefined;
    const reason = flag('reason');
    const stage = flag('stage');
    const note = flag('note');
    // A rejection reason is the single most useful sentence the campaign produces, and
    // /log is explicit that it is never paraphrased. It is stored verbatim, on the entry
    // itself rather than in a second file, so a debrief can never be orphaned from the
    // application it describes.
    if (typeof reason === 'string' || typeof stage === 'string' || typeof note === 'string') {
      const debrief = {
        at: now,
        state,
        stage: typeof stage === 'string' ? stage : null,
        reason_verbatim: typeof reason === 'string' ? reason : null,
        her_read: typeof note === 'string' ? note : null,
      };
      // APPEND, never replace. advance() does Object.assign(entry, meta), so a single
      // `debrief` field meant a second debrief silently destroyed the first. An application
      // legitimately produces several: a recruiter screen that went nowhere, then a panel
      // rejection with a different reason. Losing the earlier one loses the more useful one,
      // because the pattern across stages is the whole point of collecting them.
      const prior = Array.isArray(pipeline[key]?.debriefs) ? pipeline[key].debriefs : [];
      meta.debriefs = [...prior, debrief];
    }

    const before = pipeline[key]?.state ?? null;
    // A note on an application already in this state is not a transition: leave its state clock alone.
    const noted = !fromCorpus && noteOnly(pipeline, key, state, meta.debriefs?.[meta.debriefs.length - 1]);
    if (!noted) advance(pipeline, key, state, meta, now);
    // A correction with a note ("rejected", then "withdrawn, with a note") keeps the state and still changes the word.
    else if ('said' in meta) pipeline[key].said = meta.said;
    await savePipeline(pipeline);
    const e = pipeline[key];
    console.log(`${e.company ?? key}, ${e.title ?? ''}`.trimEnd());
    console.log(`  ${before ?? '(new, seeded from the corpus)'} -> ${state}`);
    const latest = meta.debriefs?.[meta.debriefs.length - 1];
    if (latest?.reason_verbatim) console.log(`  reason recorded verbatim: "${latest.reason_verbatim}"`);

    const report = outcomeReport(pipeline, now);
    const fresh = report.notes.filter(n => n.confident && n.kind !== 'stalled');
    if (fresh.length) {
      console.log('');
      for (const n of fresh) console.log(`  * ${n.text}`);
    }
    return 0;
  }

  if (cmd === 'stalled') {
    const days = numFlag('days', 3);
    const rows = stalledKits(pipeline, now, days, { jobs: await loadJobs(), liveness: await loadLiveness() });
    if (has('json')) { console.log(JSON.stringify(rows, null, 2)); return 0; }
    if (!rows.length) { console.log(`No kit has been sitting unsent for ${days}+ days.`); return 0; }
    for (const k of rows) {
      console.log(`${String(k.days_waiting).padStart(3)}d  ${k.company ?? '?'}, ${k.title ?? k.key}${k.stale_risk ? '  [req may have closed]' : ''}`);
      if (k.apply_url) console.log(`      ${k.apply_url}`);
      // The evidence, printed under the link it qualifies. A bare apply URL reads as an
      // instruction to go and use it, so anything we already know against it belongs here.
      if (k.req_status && k.req_status !== 'open') console.log(`      ⚠️  ${k.req_note}`);
    }
    // Exit non-zero so a workflow step can gate on it. A stalled kit is a real deficiency,
    // not an informational line, and this is what lets `scout.yml` surface it without a human.
    return 1;
  }

  // `ignore --stale [--days N] [--dry-run]` sets aside every kit that was never sent and is old or
  // whose requisition left the employer's board; `ignore <key> --why "..."` sets one aside. Only a
  // `kit_ready` entry can be ignored, so an application she submitted is never touched. The
  // requisition itself is not judged, but an ignored row counts as closed so no list re-proposes it; `log <key> liked` brings one back.
  if (cmd === 'ignore') {
    const why = (flag('why') ?? '').trim();
    const dry = has('dry-run');
    let targets;
    if (has('stale')) {
      targets = staleKitsToIgnore(pipeline, now, { days: numFlag('days', 30), jobs: await loadJobs(), liveness: await loadLiveness() })
        .map(k => ({ key: k.key, label: `${k.company ?? '?'}, ${k.title ?? k.key}`, age: k.days_waiting }));
    } else {
      const key = positional[1];
      const e = key ? pipeline[key] : null;
      if (!e) { console.error('usage: node engine/apply.mjs ignore --stale [--days N] [--dry-run]   |   ignore <pipeline key> --why="reason"'); return 2; }
      if (e.state !== 'kit_ready') { console.error(`${key} is "${e.state}"; only a kit that was built and never sent can be ignored.`); return 2; }
      targets = [{ key, label: `${e.company ?? '?'}, ${e.title ?? key}`, age: null }];
    }
    for (const t of targets) {
      console.log(`${dry ? 'would ignore' : 'ignored'}  ${t.age != null ? String(t.age).padStart(3) + 'd  ' : ''}${t.label}`);
      if (!dry) advance(pipeline, t.key, 'ignored', { ignored_reason: why || 'old unsent kit, set aside 2026-11-04 (' + CAND + ' and ' + COACH + ')' }, now);
    }
    if (!dry && targets.length) await savePipeline(pipeline);
    console.log(`${targets.length} kit${targets.length === 1 ? '' : 's'} ${dry ? 'would be' : ''} set aside`.replace('  ', ' '));
    return 0;
  }

  if (cmd === 'status') {
    const report = outcomeReport(pipeline, now, numFlag('days', 3));
    const orphans = readOrphanKits(pipeline);
    if (has('json')) { console.log(JSON.stringify({ ...report, orphan_kits: orphans }, null, 2)); return 0; }
    console.log(renderStatus(report, orphans));
    return 0;
  }

  console.error(`unknown command "${cmd}". Try: status, stalled, ignore, log`);
  return 2;
}

// Only run when invoked directly, so the suite can import resolveKey and renderStatus.
if (isEntrypoint(import.meta.url)) runAsCommand(main, { onError: e => console.error(e.stack || e.message) });

export { renderStatus };

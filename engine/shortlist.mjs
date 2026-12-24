#!/usr/bin/env node
// Emit a curated shortlist as BOTH the tracker CSV and the chat markdown table, from one source.
//
// WHY THIS FILE EXISTS. On 2026-08-15 nine of the ten apply links printed in chat were wrong.
// The CSV that round was generated from `data/jobs.json` and was correct; the markdown table beside
// it was typed by hand, and hand-typing a Workday or Greenhouse URL produces something that looks
// exactly like a real requisition link and is not one. The round before, all twenty links were
// right, because that table came out of a script. So the failure is not carelessness that can be
// promised away, it is a manual step that should not exist.
//
// THE RULE: never type a URL, a company name, a title or a posted date into a list for her. Curate
// the ids and the judgment; let this emit everything that comes from the data.
//
// Usage: node engine/shortlist.mjs <picks.json> [--csv path] [--md path] [--merge-into tracker.csv] [--allow-unverified] [--allow-stale-corpus]
//
// picks.json is an array of curated rows:
//   { id, fit, track, door, priority, why, status, next, office?, band?, state? }
// Everything else (employer, title, apply_url, source, posted_at, first_seen, engine score, geo
// verdict) is read from data/jobs.json by id and can never disagree with it.

import { readFileSync, writeFileSync } from 'node:fs';
import { stripEmDashes } from './lib/house-style.mjs';
import { showable, FRESH_HOURS, MAX_AGE_HOURS } from './lib/liveness.mjs';
import { corpusFreshness } from './lib/top20-tables.mjs';
import { replacementFor } from './lib/supersede.mjs';
import { campaignOf, describe as describeCampaign } from './lib/campaign.mjs';
import { yearsFloor } from './lib/years-floor.mjs';
import { parseCsv, mergeTracker, countHumanCells, officeOf, RATERS, ratingCol, notesCol } from './lib/tracker.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomicSync } from './lib/atomic-write.mjs';
import './lib/geo.mjs';   // side effect: an extended-box process without its own data dir fails here

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
import { loadDataSync } from './lib/loaders.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { route, pullCommand, verifyCommand } from './lib/routes.mjs';
// The corpus to emit from. Honours YOUWORK_DATA_DIR exactly as store.mjs does, which is how an
// extended-box list is built from data/extended/ (YOUWORK_BOX=extended YOUWORK_DATA_DIR=data/extended).
// Unset, it is the committed data/ and nothing about the default changes. Importing geo.mjs for its
// side effect makes an extended-box process without its own data directory fail here too.
const DATA = process.env.YOUWORK_DATA_DIR || join(ROOT, 'data');
export function main(args = process.argv.slice(2)) {
  const picksPath = args.find(a => !a.startsWith('--'));
  const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };

  if (!picksPath) {
    console.error('usage: node engine/shortlist.mjs <picks.json> [--csv path] [--md path]');
    return 2;
  }

  const jobs = loadDataSync('jobs', { dir: DATA });
  const picks = JSON.parse(readFileSync(picksPath, 'utf8'));
  // Match on the NUMBER. The letter is advice and moves when a role crosses a band, which is
  // documented and which every consumer nonetheless ignored: a curated pick written as `B164`
  // stopped resolving the moment the role became `A164`, and the error said "not in this run",
  // which is a different and much more alarming claim than "the letter moved".
  const num = c => String(c ?? '').match(/(\d+)\s*$/)?.[1] ?? null;

  const byId = new Map(jobs.jobs.map(j => [num(j.pick_id), j]));
  let pipeline = {};
  try { pipeline = loadDataSync('pipeline', { dir: DATA }); } catch { pipeline = {}; }
  const nowISO = new Date().toISOString();

  // A pick that names a requisition the run does not contain is a hard error, never a blank row.
  // A closed req and a typo look identical downstream, and both must stop the emit.
  const missing = picks.filter(p => !byId.has(num(p.id))).map(p => p.id);
  if (missing.length) {
    console.error(`these ids are not in the ${jobs.generated_at} run: ${missing.join(', ')}`);
    console.error('either the requisition closed or the id is wrong. Both need a human decision.');
    return 1;
  }

  /**
   * THE SUPERSESSION GATE. A requisition the employer re-issued under a new id is dead on its old one.
   *
   * 2026-10-24: a requisition went out on its old id and the link was broken; the employer
   * had re-posted it a month later under a new id with rewritten text. The liveness check said `live` for the old id
   * (markup outlives the closing banner), so this refuses on the evidence in the corpus itself.
   * Rule and measurement: lib/supersede.mjs.
   */
  const seenLedger = (() => {
    try { return loadDataSync('seen', { dir: DATA }); } catch { return {}; }
  })();
  const replaced = picks
    .map(p => ({ p, j: byId.get(num(p.id)) }))
    .map(x => ({
      ...x,
      twin: replacementFor(x.j, jobs.jobs, {
        confirmedAt: k => seenLedger[k]?.last_confirmed ?? seenLedger[k]?.last_seen ?? seenLedger[k]?.first_seen,
      }),
    }))
    .filter(x => x.twin);
  if (replaced.length) {
    console.error(`${replaced.length} of these requisition(s) were RE-ISSUED by the employer under a new id, so the old link is dead:\n`);
    for (const { p, j, twin } of replaced) {
      console.error(`  ${p.id}  ${j.company} ${j.title}\n         replaced by ${twin.pick_id} (${twin.apply_url}), posted ${twin.gap_days} days later, ${Math.round(twin.overlap * 100)}% of the text shared`);
    }
    console.error('\nSwap the pick for its replacement, or run scout so the corpus rebuilds without the old id.');
    return 1;
  }

  /**
   * THE LIVENESS GATE. Nothing reaches her that nothing has fetched.
   *
   * The coach clicked a Rivian link off her list on 2026-08-27 and got a 404. The link was exactly
   * the one the employer published; what was wrong was that presence in a sitemap had been treated
   * as evidence a posting is live. It is not, and 26 days had passed since anything fetched it.
   *
   * This file already refuses to emit a pick that is missing from the run, on the reasoning that a
   * closed requisition and a typo look identical downstream and both need a human. A requisition
   * that is PRESENT in the run and dead on the employer's site is the same failure wearing a
   * complete row, and it now stops the emit in the same way.
   *
   * `--allow-unverified` exists and prints what it is waiving, because the alternative is that
   * someone in a hurry deletes this check rather than passing a flag. It never waives a verdict of
   * gone or closed: those are not a missing check, they are an answer.
   */
  const liveness = (() => {
    try { return loadDataSync('liveness', { dir: DATA }); }
    catch { return { checks: {} }; }
  })();

  const allowUnverified = args.includes('--allow-unverified');
  // `num(p.id)` because master rekeyed byId on the NUMBER: the letter is a band that moves.
  const verdicts = picks.map(p => {
    const j = byId.get(num(p.id));
    return { p, j, v: showable(j.key, liveness) };
  });
  const deadRows = verdicts.filter(x => x.v.state === 'gone' || x.v.state === 'closed');
  const uncheckedRows = verdicts.filter(x => !x.v.ok && x.v.state !== 'gone' && x.v.state !== 'closed');

  if (deadRows.length) {
    console.error(`${deadRows.length} of these requisition(s) are NOT open, so they must not be sent to the candidate:\n`);
    for (const { p, j, v } of deadRows) console.error(`  ${v.state.toUpperCase()}  ${p.id}  ${j.company} ${j.title}\n         ${v.why}\n         ${j.apply_url}`);
    console.error('\nDrop them from the picks file, or run scout so the corpus rebuilds without them.');
    return 1;
  }
  if (uncheckedRows.length && !allowUnverified) {
    console.error(`${uncheckedRows.length} of these requisition(s) have no fresh liveness check, so nothing knows they are still open:\n`);
    for (const { p, j, v } of uncheckedRows) console.error(`  ${v.state.padEnd(10)} ${p.id}  ${j.company} ${j.title}  (${v.why})`);
    console.error(route('verify-live.yml',
      `\nVerify them first, which takes about a minute on a runner:\n  Actions -> verify-live -> Run workflow, picks = ${picks.map(p => p.id).join(',')}\n  or: node engine/verify-live.mjs --keys ${uncheckedRows.map(x => x.j.key).join(',')}`,
      `\nVerify them first, from this session:\n  ${verifyCommand(uncheckedRows.map(x => x.j.key))}`));
    console.error(`\nA verdict is good for ${FRESH_HOURS}h. Pass --allow-unverified to emit anyway, and say so when you send it.`);
    return 1;
  }
  if (uncheckedRows.length) {
    console.error(`WAIVED: ${uncheckedRows.length} row(s) emitted with no fresh liveness check (--allow-unverified).`);
    for (const { p, v } of uncheckedRows) console.error(`  ${p.id}: ${v.why}`);
    console.error('');
  }

  /**
   * THE CORPUS-AGE GATE. Nothing is shown from a sweep older than two days (MAX_AGE_HOURS).
   *
   * The coach, 2026-11-01: "make sure the job positions displayed are all latest, at max 2-days fresh,
   * meaning runners would have confirmed and give complete market availability." The row gate above
   * asks whether THIS requisition's own page was fetched recently. This one asks whether the corpus the
   * list is being built from was swept recently, because a row can have a fresh page fetch and still
   * come from a corpus whose employer lists were last read weeks ago (the extended corpus sat at 20 days
   * on 2026-11-01 and was being delivered "labelled stale"). A stale corpus is now a stop, not a label.
   * `--allow-stale-corpus` exists for the offline suite and for re-printing an old run on purpose; it
   * prints what it waives and stamps the table, so it can never pass for fresh.
   */
  const corpusClock = corpusFreshness(jobs.generated_at, Date.now());
  const allowStaleCorpus = args.includes('--allow-stale-corpus');
  if (!corpusClock.ok && !allowStaleCorpus) {
    console.error(`REFUSED: the corpus behind this list is not fresh. ${corpusClock.why}.`);
    console.error(`Nothing is shown from a sweep older than ${MAX_AGE_HOURS}h. Refresh it first:`);
    console.error(route('scout.yml',
      '  normal box   -> scout.yml (about 2 minutes), then verify-live.yml for these picks\n  extended box -> extended-scout.yml (about 20 minutes)\n  remote box   -> remote-scout.yml (about 15 minutes)',
      `  ${pullCommand(jobs.box ?? 'normal')}   (about a minute; it downloads the shared feed and scores it here)`));
    console.error('Pass --allow-stale-corpus only to re-print an old run on purpose; the table is then stamped STALE.');
    return 1;
  }
  if (!corpusClock.ok) console.error(`WAIVED: corpus not fresh (${corpusClock.why}); the table is stamped STALE (--allow-stale-corpus).`);

  const HEADER = ['ID','Employer','Role (best-fit family)','Office','In-box?','Track','Door','Fit /100',
    'Priority','Why it fits (and the gap)','Web link','Source','Date posted','Date found','Referral',
    'Application status', ...RATERS.flatMap(p => [ratingCol(p), notesCol(p)]), 'Next action'];

  const esc = (s) => {
    const v = String(s ?? '');
    return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  const day = (iso) => (iso || '').slice(0, 10);
  /**
   * The Date posted cell, and it never prints a date the employer did not publish.
   *
   * Two failures, both measured on the 2026-08-27 corpus. 285 of 639 rows carry no employer
   * date at all, and 60 carry one that was floored from "Posted 30+ Days Ago" and stored as an
   * exact timestamp. The coach asked for this column on 2026-08-14 because it is the one that
   * says whether she is early or late, so a fabricated or floored value in it is worse than a
   * blank. `or earlier` is the honest rendering of a floor: the req was posted on or before it.
   */
  const postedCell = (j) => {
    if (!j.posted_at) return '';
    const d = day(j.posted_at);
    return j.posted_at_precision === 'at_least' ? `${d} or earlier` : d;
  };

  const csv = [HEADER.map(esc).join(',')];
  const md = [
    // A list built from the extended corpus says so above the table, so it can never be forwarded
    // as though it were her normal commute box.
    ...(jobs.box === 'extended'
      ? ['**EXTENDED BOX (the Peninsula up to and including San Francisco). Not the candidate\'s default commute box; built only because the candidate asked to extend.**', '']
      : jobs.box === 'remote'
        ? ['**REMOTE SEATS at top and high tier employers. Not the candidate\'s commute box; a "remote, country not stated" row needs its posting read before the candidate relies on it.**', '']
        : []),
    '| # | ID | Role | Employer | Office | Track | Posted | Engine | Fit | Band | Yrs asked | Link |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|'];

  for (const [i, p] of picks.entries()) {
    const j = byId.get(num(p.id));
    /**
     * APPLICATION STATUS IS READ, NEVER TYPED.
     *
     * `p.status ?? 'not started'` was the whole implementation, and on 2026-08-27 that wrote
     * "not started" into the shared tracker beside six requisitions whose kits were built and
     * one she had submitted that morning. The ledger knew; this file never asked it. A curated
     * status is still allowed, because a session may know something the ledger has not been
     * told yet, but it now has to be an explicit OVERRIDE rather than a default that silently
     * outranks the record.
     */
    const campaign = campaignOf(pipeline[j.key], nowISO);
    const ledgerStatus = campaign && !campaign.unreadable ? campaign.state : null;
    if (p.status && ledgerStatus && p.status !== ledgerStatus && !p.status_override) {
      console.error(`${p.id} (${j.company}): picks.json says status "${p.status}" and data/pipeline.json says "${ledgerStatus}".`);
      console.error('The ledger is the record of what the candidate actually did. Fix the pick, log the outcome with');
      console.error('`node engine/apply.mjs log`, or set "status_override": true if the pick is deliberately ahead of it.');
      return 1;
    }
    const status = p.status ?? ledgerStatus ?? 'not started';
    /**
     * A row from the EXTENDED box says so in the two places a reader looks: the office cell and the
     * In-box? column. `geo.tier === 'extension'` only exists in a corpus an extended-box run wrote
     * (lib/geo.mjs), and means every matched place is one her normal commute box rejects. Without
     * this the tracker would print "yes" beside a San Francisco desk, which is the one thing the
     * extended box must never be mistaken for.
     */
    const extension = j.geo?.tier === 'extension';
    const remoteSeat = j.geo?.tier === 'remote';
    const office = (p.office ?? officeOf(j))
      + (extension ? ' [EXTENDED BOX, outside the candidate\'s normal commute]' : '')
      + (remoteSeat ? (j.geo.verdict === 'in_box' ? ' [REMOTE, United States]' : ' [REMOTE, country not stated]') + (Array.isArray(j.remote_basis) && j.remote_basis.length ? ` (employer: ${j.remote_basis.join('; ')})` : '') : '');
    const band = p.band ?? 'not posted';
    const inBox = extension ? 'extended' : remoteSeat ? 'remote' : (j.geo.verdict === 'in_box' ? 'yes' : 'unconfirmed');

    csv.push([
      p.id, j.company, j.title, office, inBox, p.track, p.door, p.fit, p.priority,
      `${p.why} Posted band ${band}. Engine score ${j.fit.score}.`,
      j.apply_url, j.source, postedCell(j), day(j.first_seen), '',
      status,
      // A picks file may carry a rater's words as `<id>_rating` and `<id>_notes`.
      ...RATERS.flatMap(r => [p[`${r.id}_rating`] ?? '', p[`${r.id}_notes`] ?? '']),
      p.next ?? (campaign?.stalled
        ? `kit built ${campaign.days_in_state}d ago and not sent: submit it`
        : campaign?.disposition === 'in_flight' ? 'kit is built, submit it'
          : campaign?.disposition === 'submitted' ? 'waiting on the employer'
            : 'review and rate'),
    ].map(esc).join(','));

    // Pipes inside a markdown cell would silently split the row.
    const cell = (s) => String(s ?? '').replace(/\|/g, '\\|');
    const already = describeCampaign(campaign);
    md.push(`| ${i + 1} | ${p.id} | ${cell(j.title)}${already ? ` 📌 ${cell(already)}` : ''} | ${cell(j.company)} | ${cell(office)} | ${p.track} | ${postedCell(j)} | ${j.fit.score} | **${p.fit}** | ${cell(band)} | ${yearsFloor(j).label} | [apply](${j.apply_url}) |`);
  }

  /**
   * The freshness stamp under every table: when the corpus was swept and when the OLDEST row on this
   * list had its own page fetched. Printed from the data, so a reader sees the evidence for "at most
   * two days old" instead of taking it on trust.
   */
  const checkedAges = verdicts.map(x => liveness.checks?.[x.j.key]?.checked_at).filter(Boolean).sort();
  const oldestCheck = checkedAges[0] ?? null;
  const hoursAgo = (iso) => Math.round((Date.now() - Date.parse(iso)) / 3600e3 * 10) / 10;
  md.push('');
  md.push(corpusClock.ok
    ? `*Freshness: corpus swept ${jobs.generated_at} (${corpusClock.age_hours}h ago, ceiling ${MAX_AGE_HOURS}h); ${uncheckedRows.length ? `${uncheckedRows.length} row(s) NOT page-verified (waived)` : `${oldestCheck ? `every row's own page was fetched live by a runner, oldest ${oldestCheck} (${hoursAgo(oldestCheck)}h ago, window ${FRESH_HOURS}h)` : 'no rows on this list'}`}.*`
    : `*STALE CORPUS (waived): swept ${jobs.generated_at}, ${corpusClock.why}. Do not present this table as current.*`);

  const csvPath = flag('--csv');
  const mdPath = flag('--md');
  /**
   * `--merge-into <tracker.csv>`, the only safe way to write the shared spreadsheet.
   *
   * `--csv` writes a fresh file, which is right for a scratch emit and wrong for
   * `<client folder>/34-job-tracker.csv`: that one carries columns people wrote by hand. The merge
   * rule and the reason it exists live in `lib/tracker.mjs`, one definition, because this is the
   * kind of rule that gets re-implemented slightly differently by the next caller.
   */
  const mergePath = flag('--merge-into');
  if (mergePath) {
    let existingText = '';
    try { existingText = readFileSync(mergePath, 'utf8'); } catch { existingText = ''; }
    const freshRows = csv.slice(1).map(line => parseCsv(line)[0]);
    const merged = mergeTracker(existingText, HEADER, freshRows);

    // A COUNTER ON BOTH SIDES OF THE GATE (CLAUDE.md 6a, gate 4). Anything that can silently drop
    // a human's sentence gets counted rather than trusted: count the non-empty human cells going
    // in and coming out, and refuse the write if the number fell.
    const before = countHumanCells(existingText ? parseCsv(existingText) : []);
    const after = countHumanCells(merged);
    if (after < before) {
      console.error(`REFUSED: the merge would drop ${before - after} human-authored cell(s) from ${mergePath}.`);
      console.error(`Those are ${RATERS.map(r => `${r.name}'s`).join(' and ')} own words and they are not reconstructible. Nothing was written.`);
      return 1;
    }
    writeFileAtomicSync(mergePath, stripEmDashes(merged.map(r => r.map(esc).join(',')).join('\n') + '\n'));
    console.error(`merged ${freshRows.length} row(s) into ${mergePath}: ${merged.length - 1} rows total, ${after} human-authored cell(s) preserved (was ${before}).`);
  }
  // The tracker rows go into a spreadsheet she shares, so the house rule applies here too.
  // Employer titles arrive verbatim from the corpus and are the likeliest source.
  if (csvPath) writeFileAtomicSync(csvPath, stripEmDashes(csv.join('\n') + '\n'));
  if (mdPath) writeFileAtomicSync(mdPath, stripEmDashes(md.join('\n') + '\n'));
  // stdout is a write boundary too, and it is the one whose output gets PASTED INTO CHAT. It
  // bypassed the rule while the file paths applied it, so the same rows carried employer em
  // dashes in one form and not the other, and the source-level test still passed because the
  // module did contain the call.
  if (!csvPath && !mdPath) process.stdout.write(stripEmDashes(md.join('\n') + '\n'));

  console.error(`emitted ${picks.length} rows against the ${jobs.generated_at} run`);
  console.error('every URL, employer, title and date above came from data/jobs.json. None was typed.');
  return 0;
}

if (isEntrypoint(import.meta.url)) runAsCommand(main, { onError: false });

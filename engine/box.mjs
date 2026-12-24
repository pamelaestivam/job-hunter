#!/usr/bin/env node
/**
 * box.mjs, query the census: everything open inside her commute box.
 *
 * `jobs.json` is the CURATED view. It holds what survived the title prefilter, the commute box,
 * the scorer and the review bar, and it is the right thing for her to read every morning.
 *
 * This reads the other file. `data/box-inventory.json` is every requisition inside the commute
 * box regardless of track, which on the 2026-08-19 run is 7,022 rows against 159 published. That
 * gap is not a bug: 5,878 of those rows are held back by her track vocabulary and most of them
 * genuinely are not her lane. But it is OUR filter rather than the employer's, and the brief was
 * access to all job positions from all Tier 1 and Tier 2 employers within the box. A file nobody
 * can query is not access, so this is the query.
 *
 * It never scores and never ranks. Scoring is what the curated view is for, and a search that
 * quietly ranks a census turns it back into a shortlist.
 *
 *   node engine/box.mjs --employer nvidia
 *   node engine/box.mjs --title "content"           any in-box title containing content
 *   node engine/box.mjs --track eval-analyst        her track vocabulary, from the profile
 *   node engine/box.mjs --employer meta --hidden    only the ones the digest never showed her
 *   node engine/box.mjs --track eval-analyst --why  which GATE held each one back, with counts
 *   node engine/box.mjs --tier 1 --new 7            posted or first seen in the last 7 days
 *   node engine/box.mjs --employer adobe --csv out.csv
 *
 * Rule: this prints URLs read from the data, never typed. A fabricated ATS URL is
 * indistinguishable from a real one until she clicks it.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPreciseEnoughToFilter, formatPostedDate } from './lib/posted.mjs';
import { stripEmDashes } from './lib/house-style.mjs';
import { writeFileAtomic } from './lib/atomic-write.mjs';
import { loadCoreRegistry } from './lib/registry.mjs';
import { loadData, loadDataOr } from './lib/loaders.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { route, pullCommand } from './lib/routes.mjs';
import { PROFILE_ID } from './lib/paths.mjs';

/**
 * Every line here that can carry an EMPLOYER's own words goes through the house style.
 *
 * This file reads box-inventory.json, whose company and title fields are printed verbatim off a
 * board, and the 2026-09-06 census carried 30 em dashes in exactly those fields. stdout is the
 * path whose output gets pasted into chat, which is the same reason shortlist.mjs strips there,
 * and the CSV is the path she opens in a spreadsheet. Our OWN strings do not rely on the
 * character in the first place: the separator on the row below used to be an em dash and is now
 * a colon, matching the --why branch that already read that way.
 */
const say = line => console.log(stripEmDashes(line));

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = process.env.YOUWORK_DATA_DIR || join(HERE, '..', 'data');

/**
 * The track's own vocabulary, read from the profile rather than restated here.
 *
 * A second copy of her track words is a second thing to keep in sync, and the one that drifts is
 * always the copy nobody looks at. This is the same list the title prefilter uses, which is the
 * point: `--track` shows exactly what the vocabulary would have kept, so a track that is starved
 * can be inspected against the box rather than argued about.
 */
async function trackVocabulary(profileId, trackKey) {
  const profile = JSON.parse(await readFile(join(HERE, 'profile', `${profileId}.json`), 'utf8'));
  const track = (profile.tracks ?? []).find(t => t.key === trackKey || t.id === trackKey || t.name === trackKey);
  if (!track) {
    const known = (profile.tracks ?? []).map(t => t.key ?? t.id ?? t.name).join(', ');
    throw new Error(`unknown track "${trackKey}". Known: ${known}`);
  }
  return [...(track.title_exact ?? []), ...(track.title_strong ?? []), ...(track.title_adjacent ?? [])];
}

const csvCell = v => `"${String(v ?? '').replace(/"/g, '""')}"`;

/**
 * Has her profile been edited since the run that produced the corpus we are reading?
 *
 * `health.produced_by_commit` exists because a runner resolves its ref when the job STARTS and
 * then rebases its data commit onto the current tip, so the commit a run LANDS ON is not the
 * commit it READ. Everything in this file that compares the vocabulary against the census
 * depends on those being the same, and when they are not the difference is silent.
 *
 * Best effort by design: no git, no repo, no stamp: say so and carry on. A missing check that
 * announces itself is fine; one that fails closed and reports "no drift" is not.
 */
async function profileDrift(profilePath) {
  let commit = null;
  try {
    const health = await loadData('health', { dir: DATA });
    commit = health.produced_by_commit ?? null;
  } catch { return { changed: false, note: 'health.json unreadable' }; }
  if (!commit) return { changed: false, note: 'the run left no produced_by_commit stamp' };
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const rel = profilePath.slice(join(HERE, '..').length + 1);
  try {
    const then = (await run('git', ['rev-parse', `${commit}:${rel}`], { cwd: join(HERE, '..') })).stdout.trim();
    const now = (await run('git', ['hash-object', profilePath], { cwd: join(HERE, '..') })).stdout.trim();
    return { changed: then !== now, commit, note: null };
  } catch (e) {
    return { changed: false, commit, note: `git could not compare the profile (${e.message.split('\n')[0]})` };
  }
}

export async function main(argv = process.argv.slice(2)) {
  const flag = n => argv.includes(`--${n}`);
  const opt = (n, d = '') => {
    const i = argv.indexOf(`--${n}`);
    if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
    const eq = argv.find(a => a.startsWith(`--${n}=`));
    return eq ? eq.slice(n.length + 3) : d;
  };
  const inventory = await loadDataOr('boxInventory', null, DATA);
  if (!inventory) { console.error(`No list yet. ${route('scout.yml', 'Trigger the scout workflow first.', `Run ${pullCommand()} first.`)}`); return 2; }
  const registry = await loadCoreRegistry();
  const tierOf = Object.fromEntries(registry.companies.map(c => [c.id, c.tier]));

  let rows = inventory.jobs ?? [];
  const employer = opt('employer');
  const title = opt('title').toLowerCase();
  const tier = opt('tier');
  const days = Number(opt('new', '0'));
  const track = opt('track');

  if (employer) rows = rows.filter(r => r.company_id === employer);
  if (tier) {
    const want = tier.split(',').map(Number);
    rows = rows.filter(r => want.includes(tierOf[r.company_id]));
  }
  if (title) rows = rows.filter(r => (r.title ?? '').toLowerCase().includes(title));
  if (track) {
    /**
     * Looser than the title prefilter ON PURPOSE, and the difference is worth knowing.
     *
     * The prefilter also applies the profile title_drops, so it removes "Senior Applied ML Engineer,
     * Search & Relevance" from her digest on the word engineer. That is right for a shortlist
     * and wrong for a census: the whole reason to query the box is to see what the vocabulary
     * is deciding on her behalf, and a query that reapplies the same drops can only ever agree
     * with itself. So this matches vocabulary and nothing else, and the engineer rows show up.
     */
    const vocab = (await trackVocabulary(opt('profile', PROFILE_ID), track)).map(v => v.toLowerCase());
    rows = rows.filter(r => vocab.some(v => (r.title ?? '').toLowerCase().includes(v)));
  }
  if (days > 0) {
    // A row with no posted_at is KEPT. The alternative silently drops every employer whose feed
    // omits a date, which is most of the rung-3 ones, and a freshness filter that deletes a whole
    // read route is worse than no freshness filter.
    //
    // A row whose date is `at_least` is DROPPED, and that asymmetry is deliberate. An at_least
    // date is an upper bound: the requisition was posted on or before it, so it is that old or
    // OLDER. Comparing it to a cutoff the way an exact date is compared admits a three-year-old
    // requisition to a sixty-day window on the strength of a phrase that only ever said "more
    // than thirty days". Unknown-age is not the same as no-date: no-date says nothing, at_least
    // says "older than this", and a recency filter has to honour the direction of the bound.
    const cutoff = Date.parse(inventory.generated_at ?? Date.now()) - days * 864e5;
    const before = rows.length;
    rows = rows.filter(r => !r.posted_at
      || (isPreciseEnoughToFilter(r.posted_at_precision) && Date.parse(r.posted_at) >= cutoff));
    const dropped = before - rows.length;
    if (dropped) console.error(`(${dropped} row(s) dropped by --since; any whose date was a "30+ days" floor are older than they look)`);
  }
  if (flag('in-box-only')) rows = rows.filter(r => r.verdict === 'in_box');

  if (flag('hidden')) {
    // Only the rows the curated view never showed her. This is the one comparison that says
    // what the track vocabulary is costing at a specific employer, which is a judgement she and
    // The coach make, not one the engine should make silently.
    const jobs = await loadData('jobs', { dir: DATA });
    const published = new Set((jobs.jobs ?? []).map(j => j.key));
    rows = rows.filter(r => !published.has(r.key));
  }

  /**
   * WHY each hidden row is hidden. The point of the census is not the number, it is the number
   * with a reason attached.
   *
   * `--hidden` alone answers "how much is the vocabulary costing" with a count, and a count is
   * exactly what cannot be acted on: 5,262 held-back roles is either a scandal or correct
   * behaviour and the number is identical either way. This splits them by the gate that fired,
   * using scout's OWN `explainTitle` rather than a second copy of the rules, so the report can
   * never disagree with the engine it is reporting on.
   */
  if (flag('why')) {
    const { explainTitle } = await import('./scout.mjs');
    const profileId = opt('profile', PROFILE_ID);
    const profilePath = join(HERE, 'profile', `${profileId}.json`);
    const profile = JSON.parse(await readFile(profilePath, 'utf8'));
    const jobs = await loadData('jobs', { dir: DATA });
    const seen = await loadData('seen', { dir: DATA });
    const published = new Set((jobs.jobs ?? []).map(j => j.key));
    const drift = await profileDrift(profilePath);
    const buckets = new Map();
    const add = (label, row) => {
      if (!buckets.has(label)) buckets.set(label, []);
      buckets.get(label).push(row);
    };
    for (const r of rows) {
      if (published.has(r.key)) { add('published: the candidate has already seen it', r); continue; }
      const why = explainTitle(r.title, profile);
      if (why.reason === 'no-track-vocabulary') { add('title: no track vocabulary matched it', r); continue; }
      if (why.reason === 'hard-title-drop') { add(`title: hard drop on "${why.drops[0]}"`, r); continue; }
      if (r.verdict !== 'in_box') { add(`geo: verdict ${r.verdict}, so it never reached scoring`, r); continue; }
      if (r.carried_from) { add('carried: its employer was not read in this run', r); continue; }
      // Scored and judged, which is a completely different statement from held back. The
      // review bar is the LAST gate and the corpus keeps everything above it, so a row the
      // ledger knows about was seen, scored and found wanting.
      if (seen[r.key]) {
        add(seen[r.key].closed
          ? 'closed: the employer took the requisition down'
          : `scored, and fell below the review bar of ${profile.thresholds.review}`, r);
        continue;
      }
      // The residual, and it is deliberately NOT swallowed into a neighbouring bucket. A row
      // that passes the title filter, is inside the box, was read this run and is unknown to
      // the ledger was never scored at all. Every one is either profile drift (the corpus was
      // built by a run whose vocabulary did not include this track yet) or a defect, and it
      // has to be countable before anyone can look for it.
      add(drift.changed
        ? 'NEVER SCORED: title-passing under today\'s vocabulary, but the corpus predates it'
        : 'NEVER SCORED, and the profile has not changed since the run: this is a defect', r);
    }
    const ordered = [...buckets.entries()].sort((a, b) => b[1].length - a[1].length);
    console.log(`${rows.length} in-box requisition(s)${track ? ` matching ${track} vocabulary` : ''}, `
      + `census written ${inventory.generated_at}\n`);
    /**
     * Say it BEFORE the numbers, not in a footnote.
     *
     * This report compares TODAY's vocabulary against a corpus scored by whichever commit the
     * run was on, and CLAUDE.md's standing warning is that those are not the same commit. The
     * first run of this tool measured a 763-row residual and it was mostly the product-management
     * track, added the day AFTER the run that produced the census. A tool that cannot see that
     * reports profile drift as a pipeline defect, with a number attached, convincingly.
     */
    if (drift.changed) {
      console.log(`⚠ THE PROFILE HAS CHANGED SINCE THE RUN THAT PRODUCED THIS CENSUS.`);
      console.log(`  corpus produced by ${drift.commit}; ${profileId}.json has been edited since.`);
      console.log('  Every row below is classified with TODAY\'s vocabulary against YESTERDAY\'s scoring,');
      console.log('  so a track added after that run shows up as never scored. ' + route('scout.yml', 'Trigger scout.yml', 'Refresh the list') + ' to settle it.\n');
    } else if (drift.note) {
      console.log(`  (profile drift not checked: ${drift.note})\n`);
    }
    for (const [label, list] of ordered) {
      console.log(`${String(list.length).padStart(5)}  ${label}`);
      for (const r of list.slice(0, Number(opt('samples', '3')))) {
        say(`         · ${r.company}: ${r.title}`);
      }
    }
    return 0;
  }

  const csv = opt('csv');
  if (csv) {
    const head = 'company,title,location,verdict,posted_at,apply_url\n';
    const body = rows.map(r => [r.company, r.title, r.location, r.verdict,
      formatPostedDate(r.posted_at, r.posted_at_precision), r.apply_url]
      .map(csvCell).join(',')).join('\n');
    await writeFileAtomic(csv, stripEmDashes(head + body + '\n'), 'utf8');
    console.log(`${rows.length} row(s) → ${csv}`);
    return 0;
  }

  const stale = inventory.generated_at
    ? Math.round((Date.now() - Date.parse(inventory.generated_at)) / 36e5) : null;
  console.log(`${rows.length} requisition(s) in the commute box, census written ${inventory.generated_at}`
    + (stale !== null ? ` (${stale}h old)` : ''));
  if (inventory.partial) console.log(`PARTIAL CENSUS: only ${inventory.partial.join(', ')} were read.`);
  console.log('');
  for (const r of rows.slice(0, Number(opt('limit', '60')))) {
    say(`${r.company}: ${r.title}`);
    say(`   ${r.location || 'location not stated'}`
      + (r.verdict === 'ambiguous' ? '  [location unresolved, verify before applying]' : '')
      + (r.posted_at ? `  posted ${formatPostedDate(r.posted_at, r.posted_at_precision)}` : ''));
    say(`   ${r.apply_url}`);
  }
  if (rows.length > Number(opt('limit', '60'))) {
    console.log(`\n...and ${rows.length - Number(opt('limit', '60'))} more. Narrow it, or use --csv.`);
  }
  return 0;
}

if (isEntrypoint(import.meta.url)) runAsCommand(main, { onError: e => console.error(e.message) });

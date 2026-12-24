#!/usr/bin/env node
/**
 * census.mjs, how much of her commute box can we actually see?
 *
 * `coverage.mjs` answers "which feeds answered and what did they contribute". That is a
 * question about US. This answers the question the coach actually asked, which is about the
 * MARKET: for each Tier 1 and Tier 2 employer, how many requisitions are open inside her box,
 * and how many of them reach her.
 *
 * The two questions come apart badly, and that gap is the reason this file exists. An employer
 * can be `live` in coverage, contributing published roles every run, while nine tenths of its
 * in-box board never reaches any stage that could report it: the title prefilter cuts a median
 * 93% of everything fetched, and until 2026-08-19 it ran BEFORE the commute box, so nothing in
 * the repo could state an employer's in-box total at all.
 *
 * Four numbers per employer, and each one is a different kind of missing:
 *
 *   in_box       requisitions the board gave us that resolve inside the commute box
 *   ambiguous    ...and the ones whose location we could not resolve either way
 *   title_hidden IN-BOX roles cut by our own track vocabulary before anything reported them
 *   published    what reached her curated digest
 *
 * `title_hidden` is ours to own: those roles are in the box, she could physically take them,
 * and they are held out by our vocabulary rather than by anything the employer did. They are
 * all in `data/box-inventory.json`, so the census stays complete while the digest stays
 * readable. A large `title_hidden` is not automatically a bug, she does not want the in-box
 * accountant reqs, but a large one at an employer in a starved track is exactly the signal
 * the old pipeline could not produce.
 *
 * What this file deliberately does NOT do is guess a denominator. An employer whose board we
 * read partially reports `partial`, and an employer we cannot read at all reports `no route`.
 * Neither is rounded up into a percentage, because a coverage figure computed over a truncated
 * read is the exact failure this programme keeps finding: a number that reads as complete.
 *
 * Usage:
 *   node engine/census.mjs                 all tiers
 *   node engine/census.mjs --tier 1,2      only the tiers the brief names
 *   node engine/census.mjs --json          machine-readable, for the suite and the digest
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { employerState, CENSUS_WORD, CENSUS_HEALTHY } from './lib/employer-state.mjs';
import { checkCensusAgreesWithCorpus, baselineFrom, staleCarried, PUBLISHED_BASIS } from './lib/census-agreement.mjs';
import { explainTitle } from './scout.mjs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from './lib/atomic-write.mjs';
import { loadCoreRegistry, isMergedRow } from './lib/registry.mjs';
import { loadDataOr, readJsonFile as readJson } from './lib/loaders.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { route, pullCommand } from './lib/routes.mjs';
import { profilePath } from './lib/paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = process.env.YOUWORK_DATA_DIR || join(HERE, '..', 'data');

const argv = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
};
const TIERS = opt('tier', '').split(',').filter(Boolean).map(Number);
const JSON_OUT = argv.includes('--json');
const flag = n => argv.includes(`--${n}`);

/**
 * Why an employer contributes nothing, in the employer's own terms rather than ours.
 *
 * The distinction that matters here is between "the box is empty at this employer" and "we
 * cannot see the box at this employer". Both used to render as a zero.
 */
export function state(row, health, id, company = null) {
  const per = (health.per_company ?? []).find(p => p.company === id);
  /**
   * The state is lib/employer-state.mjs's, the same function coverage.mjs prints from (WP-0.3).
   * This file keeps its own WORDS (CENSUS_WORD) and nothing else: it no longer decides what an
   * employer's state IS, which is how it came to disagree with coverage.mjs on 8 of 67 rows.
   *
   * The convergence rule lives there too, and it is worth keeping the reason with it: an
   * INCREMENTAL read that fetched nothing read nothing NEW, which is not a dead feed. Introduced
   * by the rung-3 read log on 2026-08-20; AMD went from 1,133 pages to 7 and Google to 0.
   * Reporting that as `no route` says a healthy employer is unreachable, the more dangerous
   * direction of this repo's recurring failure: not a silent absence but a LOUD false one.
   */
  // `fetched` comes from the SAME health row coverage.mjs reads. It used to come from the inventory,
  // which is written by sweeps only, while health.json is rewritten by every pulse: the two were
  // describing different runs, and that alone made servicenow `no route` here and `partial` there.
  const es = employerState({ company, per, fetched: per?.count ?? row?.fetched ?? 0 });
  return {
    state: CENSUS_WORD[es.state], canonical: es.state,
    note: es.note ?? es.caveat, caveat: es.caveat,
  };
}

const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : '  -');

/**
 * Inventory rows the LEDGER has closed, per employer, split by what they were counted as.
 *
 * Added 2026-10-24 after a CTO read found 435 of 14,398 inventory rows (331 of them Google, closed
 * since 2026-10-03) still counted as "in box": the inventory carries rows of an employer that was
 * read incrementally, and a carried row survives the ledger closing it. The denominator of every
 * completeness claim was therefore too large by those rows. They are NOT removed from the inventory:
 * a requisition the ledger closed on weak evidence is exactly what an audit needs to find, and
 * dropping the row would hide it. They are excluded from the headline and reported on their own line.
 * A published row is never counted here (the corpus holds no closed requisition).
 */
export function ledgerClosed(inventory, seen, profile) {
  const out = {};
  const memo = new Map();
  const hidden = title => {
    if (!memo.has(title)) memo.set(title, !explainTitle(title, profile).passes);
    return memo.get(title);
  };
  for (const r of inventory?.jobs ?? []) {
    if (r.published || !seen?.[r.key]?.closed) continue;
    const e = (out[r.company_id] ??= { in_box: 0, ambiguous: 0, title_hidden: 0 });
    if (r.verdict === 'in_box') e.in_box++;
    else if (r.verdict === 'ambiguous') e.ambiguous++;
    else continue;
    if (hidden(r.title)) e.title_hidden++;
  }
  return out;
}

export async function main() {
  const registry = await loadCoreRegistry();
  const inventory = await loadDataOr('boxInventory', null, DATA);
  const health = await loadDataOr('health', {}, DATA);

  if (!inventory) {
    console.error('No data/box-inventory.json yet. It is written by a full `scout` run (not a');
    console.error('pulse, which is additive and would replace the census with an hourly slice).');
    console.error(`${route('scout.yml', 'Trigger scout.yml on the runner', `Run ${pullCommand()}`)}, then read this again.`);
    return 2;
  }

  const corpus = await loadDataOr('jobs', { jobs: [] }, DATA);
  const liveness = await loadDataOr('liveness', { checks: {} }, DATA);
  const baseline = await readJson(join(HERE, 'baselines', 'census-agreement.json'), null);

  // WP-0.1: the numerator is the CORPUS, counted by company_id. The inventory's own `published`
  // is kept beside it as `published_recorded` and compared by the gate, but the figure printed as
  // "pub" is what she can actually read, held rows included, so the two columns cannot drift.
  // Counted by distinct requisition KEY: the inventory is keyed that way, and a key the corpus
  // holds twice is a colliding id that health.key_collisions reports, not two census rows.
  const inCorpus = {};
  const seenKeys = new Set();
  for (const j of corpus.jobs ?? []) {
    if (seenKeys.has(j.key)) continue;
    seenKeys.add(j.key);
    inCorpus[j.company_id] = (inCorpus[j.company_id] ?? 0) + 1;
  }
  const agreement = checkCensusAgreesWithCorpus({ inventory, jobs: corpus, liveness, baseline });
  const stale = staleCarried(inventory);
  const profile = await readJson(profilePath(), { tracks: [] });
  const closedByEmployer = ledgerClosed(inventory, await loadDataOr('seen', {}, DATA), profile);
  const closedTotal = Object.values(closedByEmployer).reduce((n, e) => n + e.in_box + e.ambiguous, 0);

  if (flag('agreement')) {
    printAgreement(agreement, inventory, corpus);
    if (flag('write-baseline')) {
      const out = join(HERE, 'baselines', 'census-agreement.json');
      await mkdir(dirname(out), { recursive: true });
      await writeFileAtomic(out, JSON.stringify(baselineFrom(agreement, { corpusGeneratedAt: corpus.generated_at }), null, 2) + '\n');
      console.log(`\nwrote ${out}`);
    }
    return 0;
  }

  const rows = [];
  for (const c of registry.companies) {
    if (isMergedRow(c)) continue;
    if (TIERS.length && !TIERS.includes(c.tier)) continue;
    const cen = (inventory.employers ?? {})[c.id];
    const st = state(cen, health, c.id, c);
    const cl = closedByEmployer[c.id] ?? { in_box: 0, ambiguous: 0, title_hidden: 0 };
    rows.push({
      id: c.id, tier: c.tier, ats: c.ats,
      fetched: cen?.fetched ?? 0,
      in_box: Math.max(0, (cen?.in_box ?? 0) - cl.in_box),
      ambiguous: Math.max(0, (cen?.ambiguous ?? 0) - cl.ambiguous),
      title_hidden: Math.max(0, (cen?.title_hidden ?? 0) - cl.title_hidden),
      ledger_closed: cl.in_box + cl.ambiguous,
      published: inCorpus[c.id] ?? 0,
      published_recorded: cen?.published ?? 0,
      stale_carried: stale.by_employer[c.id] ?? 0,
      ...st,
    });
  }

  if (JSON_OUT) {
    console.log(JSON.stringify({
      generated_at: inventory.generated_at, published_basis: inventory.published_basis ?? null,
      agreement: { mode: agreement.mode, ok: agreement.ok, mismatching: agreement.mismatching, total_gap: agreement.total_gap },
      stale_carried: { total: stale.total, oldest_days: stale.oldest_days, legacy: stale.legacy },
      ledger_closed: { total: closedTotal, by_employer: Object.fromEntries(Object.entries(closedByEmployer).map(([k, v]) => [k, v.in_box + v.ambiguous])) },
      rows,
    }, null, 2));
    return 0;
  }

  const byTier = {};
  for (const r of rows) (byTier[r.tier] ??= []).push(r);

  console.log(`box census, from data/box-inventory.json, written ${inventory.generated_at}`);
  if (inventory.partial) console.log(`PARTIAL: this census covers only ${inventory.partial.join(', ')}`);
  if (inventory.carried_rows) console.log(inventory.carried_note);
  // WP-0.1 and WP-0.2a, said where the numbers are read.
  console.log(`"pub" is the corpus (data/jobs.json) counted by employer, held rows included. `
    + (agreement.mode === 'legacy'
      ? `The inventory on disk predates that definition, so its own column disagrees for ${agreement.mismatching.length} employer(s) (node engine/census.mjs --agreement); the next sweep re-bases it.`
      : agreement.ok ? 'The inventory agrees with it.'
        : `The inventory DISAGREES for ${agreement.regressions.join(', ')}.`));
  if (stale.total) {
    console.log(`${stale.total} carried row(s) are older than 30 days with no board evidence (oldest ${stale.oldest_days} days)`
      + `${stale.legacy ? ', counted without board evidence because this inventory predates it' : ''}: flagged and kept, never removed.`);
  }
  if (closedTotal) {
    const top = Object.entries(closedByEmployer).map(([k, v]) => [k, v.in_box + v.ambiguous]).sort((a, b) => b[1] - a[1]).slice(0, 5);
    console.log(`${closedTotal} inventory row(s) the ledger has CLOSED are excluded from every "in box" figure below (`
      + `${top.map(([k, n]) => `${k} ${n}`).join(', ')}): kept in the inventory for audit, never counted as open.`);
  }
  /**
   * What "in box" MEASURES, said once rather than assumed.
   *
   * 35% of in-box rows on the 2026-08-19 run name several locations or none. They count because
   * the requisition is AVAILABLE in her box, which is the right question for a job search and is
   * not the same as "this job sits in Santa Clara". A reader who takes the total for the latter
   * will over-read it, and the difference is a third of the number.
   */
  console.log('"in box" counts requisitions AVAILABLE in the commute box, which includes a');
  console.log('multi-site req that lists one of the candidate\'s cities among several. That is the right');
  console.log('question for the candidate, and it is not the same as "located in Santa Clara".');
  console.log('');

  for (const tier of Object.keys(byTier).sort()) {
    const list = byTier[tier].sort((a, b) => (b.in_box + b.ambiguous) - (a.in_box + a.ambiguous));
    const box = list.reduce((n, r) => n + r.in_box, 0);
    const amb = list.reduce((n, r) => n + r.ambiguous, 0);
    const hid = list.reduce((n, r) => n + r.title_hidden, 0);
    const pub = list.reduce((n, r) => n + r.published, 0);
    const blind = list.filter(r => !CENSUS_HEALTHY.has(r.state)).length;
    console.log(`tier ${tier}: ${box} in box (+${amb} unresolved), ${pub} published, `
      + `${hid} in-box roles held back by our own title vocabulary, `
      + `${blind}/${list.length} employers not fully read`);
    console.log('    employer            ats        state          in box  unres  hidden   pub  shown stale');
    for (const r of list) {
      console.log(`    ${r.id.padEnd(19)} ${String(r.ats).padEnd(10)} ${r.state.padEnd(14)} `
        + `${String(r.in_box).padStart(6)} ${String(r.ambiguous).padStart(6)} `
        + `${String(r.title_hidden).padStart(7)} ${String(r.published).padStart(5)} `
        + `${pct(r.published, r.in_box + r.ambiguous).padStart(6)} ${String(r.stale_carried || '').padStart(5)}`
        + (r.note ? `   ${r.note.slice(0, 70)}` : ''));
    }
    console.log('');
  }

  // `quiet` is a healthy state, not a blind spot: the board is held, nothing changed.
  const unread = rows.filter(r => !CENSUS_HEALTHY.has(r.state));
  if (unread.length) {
    console.log(`Blind spots, and any completeness claim is wrong by at least this much:`);
    for (const r of unread) console.log(`  t${r.tier} ${r.id.padEnd(19)} ${r.state}: ${r.note}`);
  }
  // A read employer with unreadable requisition pages is not a blind spot by the 50 percent rule,
  // and it is not silent either: the count is the caveat on its row.
  const caveats = rows.filter(r => CENSUS_HEALTHY.has(r.state) && r.caveat);
  if (caveats.length) {
    console.log('Read, with a named caveat:');
    for (const r of caveats) console.log(`  t${r.tier} ${r.id.padEnd(19)} ${r.caveat}`);
  }
  return 0;
}

/**
 * Every employer whose inventory figure disagrees with the corpus, by name with the cause
 * (WP-0.1). This is the table the ratchet baseline is written from.
 */
function printAgreement(a, inventory, corpus) {
  console.log(`census agreement, inventory ${a.inventory_generated_at} against corpus ${corpus.generated_at}`);
  console.log(`mode: ${a.mode}${a.mode === 'legacy' ? ` (no published_basis marker: this inventory predates WP-0.1, so the figures are reported and not judged)` : ` (basis ${PUBLISHED_BASIS})`}`);
  console.log(`${a.mismatching.length} employer(s) disagree; total gap ${a.total_gap}; regressions against the baseline: ${a.regressions.length}`);
  console.log('    employer         recorded  corpus  held  pulse+  no inv row  vanished  gap');
  for (const id of a.mismatching) {
    const e = a.employers[id];
    console.log(`    ${id.padEnd(16)} ${String(e.recorded).padStart(8)} ${String(e.corpus + e.pulse_after).padStart(7)} `
      + `${String(e.held).padStart(5)} ${String(e.pulse_after).padStart(7)} ${String(e.missing.length).padStart(11)} `
      + `${String(e.vanished.length).padStart(9)} ${String(e.gap).padStart(4)}`);
  }
}

if (isEntrypoint(import.meta.url)) runAsCommand(main);

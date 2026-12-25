#!/usr/bin/env node
/**
 * coverage.mjs, the audit the registry cannot perform on itself.
 *
 *   node coverage.mjs            print the ledger
 *   node coverage.mjs --md       write <client folder>/38-coverage-ledger.md
 *
 * ## The gap this closes
 *
 * The registry answers "who are we watching". Nothing in the repo answered **"who should we
 * be watching, and are we?"**, so coverage could be inventoried but never audited, and the
 * 2026-08-15 finding (6 of 21 tier-1 employers producing any role at all) took a session of
 * hand-crossing three JSON files to establish. That is exactly the kind of question that
 * should be one command.
 *
 * This joins the registry against the last run's health and the committed corpus, and states
 * for every employer: what data path we have, whether it answered, and what it actually
 * contributed. An employer contributing zero is not marked as a failure, sometimes zero is
 * the truth, but it is never left ambiguous either, because the funnel says which stage
 * ended it.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { QUIET_NOTE } from './lib/run-state.mjs';
import {
  employerState, STATE, COMPLETE_STATES, FIELD_CONSUMERS,
} from './lib/employer-state.mjs';
import { deliveredByEmployer, deliveredCell, DELIVERED_WINDOW_DAYS } from './lib/delivered.mjs';
import { declinedOnServingOrigin, loadProbeHistory } from './lib/probe-history.mjs';
import { join, dirname } from 'node:path';
import { dataPath } from './lib/store.mjs';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from './lib/atomic-write.mjs';
import { loadCoreRegistry } from './lib/registry.mjs';
import { isOwnersRepo, pullCommand } from './lib/routes.mjs';
import { loadData, loadDataOr } from './lib/loaders.mjs';
import { profilePath, CLIENT_DIR_REL } from './lib/paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = n => argv.includes(`--${n}`);

/**
 * This report's word for a canonical state (lib/employer-state.mjs holds the mapping table).
 * `scored` decides live versus silent, because contribution is a number and not a state.
 */
export function statusFor(state, scored, skipped = false) {
  switch (state) {
    case STATE.MERGED: return 'merged';
    case STATE.UNREACHABLE: return 'unreachable';
    // A SKIPPED employer (no in-box site, by design) is not a stuck one: `neverInvestigated`
    // treats `not-fetched` as stuck, and a deliberate skip must not raise that alarm.
    case STATE.NOT_ATTEMPTED: return skipped ? 'skipped' : 'not-fetched';
    case STATE.DARK: return 'dark';
    case STATE.DETAIL_BLOCKED: return 'detail_blocked';
    case STATE.PARTIAL: return 'partial';
    case STATE.CONVERGED: return scored > 0 ? 'live' : 'quiet';
    default: return scored > 0 ? 'live' : 'silent';   // reading, empty
  }
}

/** How an employer's data reaches us, and how strong that path is. */
const RUNG = {
  feed: { n: 1, label: 'ATS feed' },
  httpjson: { n: 2, label: 'employer careers API' },
  // Added when rungs 3 and 4 were actually built. Without it a jsonld employer was reported
  // as an "ATS feed" on rung 1, which is the one number this whole ledger exists to get right:
  // it hides that Meta is read through a fundamentally different and more fragile mechanism
  // than eBay is.
  jsonld: { n: 3, label: 'sitemap + JobPosting markup' },
  manual: { n: 5, label: 'manual link only' },
};

function rungFor(c) {
  if (c.ats === 'manual_search') return RUNG.manual;
  if (c.ats === 'httpjson') return RUNG.httpjson;
  if (c.ats === 'jsonld') return RUNG.jsonld;
  return RUNG.feed;
}

/**
 * `history` is the cumulative probe history (lib/probe-history.mjs loadProbeHistory), the same one
 * the delivery gate judges a closed_by_employer row with. Without it this falls back to the single
 * probe each row carries, which sees only the newest file: a Disallow recorded in an earlier dated
 * probe then reads as "not a stated wish" here while the gate still accepts the closure.
 */
export function buildLedger({ registry, health, jobs, probes, history = null }) {
  const per = Object.fromEntries((health.per_company ?? []).map(c => [c.company, c]));
  const funnel = Object.fromEntries((health.funnel ?? []).map(f => [f.company, f]));
  const scored = {};
  for (const j of jobs) scored[j.company_id] = (scored[j.company_id] ?? 0) + 1;
  // Prefer the REGISTRY row over a candidate row for the same employer. Object.fromEntries is
  // last-key-wins, and candidates are appended after live rows, so this graded the descriptor
  // scout does NOT run. Explicit beats array order.
  const probed = {};
  for (const r of probes?.results ?? []) {
    if (!probed[r.id] || r.source === 'registry') probed[r.id] = r;
  }

  return registry.companies.map(c => {
    const p = per[c.id];
    const f = funnel[c.id];
    const n = scored[c.id] ?? 0;
    const rung = rungFor(c);

    /**
     * THE STATE comes from lib/employer-state.mjs, the one function census.mjs also prints from
     * (WP-0.3). This function keeps its own WORDS (`status`) for the report's readers and its own
     * detail text, but it no longer decides what an employer's state IS.
     */
    const es = employerState({ company: c, per: p });
    let status = statusFor(es.state, n, Boolean(p?.skipped));
    let detail;
    if (es.state === STATE.MERGED) {
      // Not dark, not silent, and emphatically not a hole: this employer's postings ARE being
      // read, under the acquiring company's row. Counting it as dark would overstate the gap
      // by one and send someone to repair a board that is working perfectly.
      detail = `merged into \`${c.merged_into ?? 'another row'}\`${c.merged_reason ? `: ${c.merged_reason}` : ''}`;
    } else if (es.state === STATE.UNREACHABLE) {
      const pr = probed[c.id];
      /**
       * A row that has REACHED a terminal state says which one and why.
       *
       * "probed, no working descriptor yet" is an effort state, and section 5 of the definition
       * of done is explicit that terminal states are not effort states. It was being printed
       * for arista, navan, tesla and nutanix, every one of which had been driven to a measured
       * terminal condition and had the evidence written on its registry row. The line read as
       * "we have not finished" for four employers that were finished.
       *
       * Three distinct ways to be terminal, and they are NOT the same sentence:
       *   closed_by_employer      a robots.txt Disallow. Rule 8, a stated wish.
       *   unreachable_by_defence  a 403 with no robots.txt to read. A defence, not a wish.
       *   unreachable_no_route    every route graded and answered, nothing left to try.
       */
      detail = c.terminal
        ? `TERMINAL, ${TERMINAL_REASON[c.terminal] ?? c.terminal}`
          + (c.search_template ? '. The candidate has a pre-filtered deep link.' : '. NO deep link yet, so the candidate gets a bare careers page.')
        /**
         * "Stated wish" needs the Disallow to be on the origin that SERVES the requisitions.
         * This branch used to read ANY disallowed attempt as the employer's wish, which is how
         * arista kept saying so after its closure was found to rest on api.smartrecruiters.com,
         * a sibling of the board origin. Same rule, same function as the gate's check
         * (lib/probe-history.mjs, gate 3: one definition), asked of the probe this row carries.
         */
        : (pr || history) && declinedOnServingOrigin(c, history ?? [{ file: 'probe', data: { robots_survey: probes?.robots_survey ?? [], results: [pr] } }])
          ? 'robots.txt declines automated access at the board origin, manual by the employer\'s own stated wish'
          : pr?.attempts?.some(a => a.verdict === 'disallowed')
            ? 'a sibling origin declines automated access, but the origin that serves the candidate\'s requisitions was not refused: not a stated wish, still open work'
            : (pr ? 'probed, no working descriptor yet' : 'never probed, candidate descriptor needed');
    } else if (es.state === STATE.NOT_ATTEMPTED) {
      detail = es.note;
    } else if (es.state === STATE.DARK) {
      detail = es.note;
    } else if (es.state === STATE.DETAIL_BLOCKED) {
      /**
       * The list reads and the requisition pages refuse us (WP-0.4). Its own state, because
       * calling it `partial` told the reader to raise a cap and it is not a cap. The diagnostic
       * the plan asks for (status, headers, first 500 bytes, a second requisition to compare)
       * is on the per_company row as `detail_reads.samples` and `.compare`; the first line of
       * it is printed here so the report is enough to start from.
       */
      const s0 = p.detail_reads?.samples?.[0];
      detail = `${n} scored, but the requisition pages are blocked: ${es.note}`
        + (s0 ? `. First refusal: ${s0.url} -> ${s0.status === 0 ? (s0.error ?? 'no response') : `HTTP ${s0.status}`}`
          + `${s0.head ? `, body begins ${JSON.stringify(s0.head.slice(0, 120))}` : ''}` : '');
    } else if (n > 0) {
      detail = es.state === STATE.PARTIAL
        ? `${n} scored, but only partly readable: ${es.note}`
        : `${n} scored`;
    } else if (es.state === STATE.PARTIAL) {
      detail = `nothing scored, and the read was only partial: ${es.note}`;
    } else if (es.state === STATE.CONVERGED) {
      /**
       * CONVERGED, not silent. Before the rung-3 read log an employer that fetched nothing
       * could only be broken; now it can simply be finished. Reporting AMD as "0 postings, not
       * one matched any track vocabulary" was materially false the moment its board was fully
       * read, and it is the kind of false statement that sends the next session to repair a
       * feed that is working perfectly. See lib/run-state.mjs.
       */
      status = 'quiet';
      detail = QUIET_NOTE;
    } else {
      status = 'silent';
      // The distinction that used to be impossible to make from committed data.
      // Name what was cut, not just how much. "Not one matched any track vocabulary" is the
      // same sentence whether the board is genuinely irrelevant to her or is the wrong
      // employer's board entirely, and those need opposite responses. The titles decide it in
      // one glance, so print them.
      const cut = health.title_filtered_by_company?.[c.id];
      // The adapter's own explanation, when it produced one. Preferring a computed reason over
      // "no funnel row" is the whole point of forwarding it out of listJobs.
      detail = p?.note ? p.note
        : !f ? 'answered but produced nothing (no funnel row)'
        : (f.fetched ?? 0) === 0 && p?.feed && p.count !== 0
          ? `the shared list read it${p.count ? ` (${p.count} postings)` : ''}: nothing from it in this area`
        : (f.fetched ?? 0) === 0
          ? 'the board answered with ZERO postings: a dark board wearing a healthy status, not an employer with nothing for the candidate'
        : f.title_passed === 0
          ? `${f.fetched} postings, not one matched any track vocabulary`
            + (cut?.titles?.length ? ` (saw: ${cut.titles.slice(0, 4).join('; ')})` : '')
          : f.in_box + f.ambiguous === 0
            ? `${f.fetched} postings, ${f.title_passed} title matches, none inside the commute box`
            : `${f.fetched} postings, ${f.scored} scored, none cleared the review bar`;
    }

    // A read that is complete up to a few unreadable requisition pages says so on its row, whatever
    // else the row says. The count is the caveat (WP-0.4); nothing here is hidden by being small.
    if (es.caveat && !detail.includes(es.caveat)) detail += `; ${es.caveat}`;

    // The L3 "dropped before fetch, location unknown" bucket, on every row that has one. These
    // were folded into `truncated_reason` and made a complete read look partial; they are
    // statistics about what was never fetched, so they are reported as exactly that.
    if (p && (p.slug_dropped || p.place_dropped)) {
      detail += `. Never fetched (dropped from the sitemap by slug): ${p.place_dropped ?? 0} by the commute-box prefilter, ${p.slug_dropped ?? 0} by the title prefilter`;
    }

    return {
      id: c.id, name: c.name, tier: c.tier ?? null, tracks: c.tracks ?? [],
      rung: rung.n, path: rung.label, ats: c.ats,
      state: es.state, caveat: es.caveat, terminal: es.terminal,
      status, detail, scored: n,
      fetched: (p?.feed ? p.count : f?.fetched) ?? p?.count ?? 0,
      location_scoped: p?.location_scoped ?? null,
    };
  }).sort((a, b) => (a.tier ?? 9) - (b.tier ?? 9) || b.scored - a.scored || a.id.localeCompare(b.id));
}

/**
 * Employers that cannot contribute and that NOTHING will ever look at.
 *
 * `probe.yml` investigates two populations: registry rows carrying an httpjson descriptor, and
 * the rows in `engine/registry/candidates.json`. An employer that is dark, unreachable or
 * never fetched, and appears in NEITHER, is not a hard problem. It is an employer no tool in
 * this repo is pointed at, and every run will report it as dark for ever without a single
 * request being made on its behalf.
 *
 * Found by measurement, 2026-08-20: glean, tier 2, `confidence: high` in the registry and in
 * `health.failures` with "board not found (bad token?)". The definition of done says its next
 * action is "never investigated. Run probe.yml and read the investigation before proposing
 * anything" -- and running probe.yml would have done nothing at all, because there is no
 * candidate row naming it. One employer today; the point is that nothing said so, which is the
 * silent-absence shape this programme keeps paying for.
 *
 * Pure, and separate from buildLedger, because it answers a question about our own coverage of
 * the problem rather than about the employer.
 */
export function neverInvestigated({ rows, candidates, registry }) {
  const named = new Set((candidates?.candidates ?? []).map(c => c.id));
  const hasDescriptor = new Set((registry?.companies ?? [])
    .filter(c => c.ats === 'httpjson' && c.descriptor).map(c => c.id));
  const STUCK = new Set(['dark', 'unreachable', 'not-fetched']);
  return rows
    .filter(r => STUCK.has(r.status) && !named.has(r.id) && !hasDescriptor.has(r.id))
    .map(r => ({ id: r.id, tier: r.tier, status: r.status, detail: r.detail }));
}

/**
 * Every terminal state a registry row may declare, and what it means to a human.
 *
 * Module scope, and exported, for one measured reason: this map was written inline with THREE
 * keys, a fourth value (`merged_into_unread_employer`) was added to the registry later in the
 * same session, and coverage.mjs printed the raw snake_case identifier into the report the coach
 * reads. The test that was supposed to cover this hand-wrote the same three values, so it could
 * never have caught a fourth. The suite now asserts over THIS object against the committed
 * registry, which is the only version of that check that can fail when someone adds a fifth.
 */
export const TERMINAL_REASON = {
        closed_by_employer: 'closed by the employer: robots.txt declines, which is a stated wish and is final',
        unreachable_by_defence: 'unreachable by defence: the origin refuses automated access and there is no robots.txt to read, so this is a defence rather than a stated wish',
        unreachable_no_route: 'no route left: every surface graded and answered',
        merged_into_unread_employer: 'merged into an employer we do NOT read, so the candidate\'s roles are on '
          + 'a board outside the registry and the deep link is the only way the candidate sees them',
};

/** Headline numbers, which are the actual answer to "are we reaching the best employers?" */
export function summarise(rows) {
  const byTier = {};
  for (const r of rows) {
    const t = r.tier ?? 9;
    byTier[t] ??= { total: 0, contributing: 0, dark: 0, unreachable: 0, silent: 0, partial: 0, detail_blocked: 0, merged: 0, quiet: 0, roles: 0 };
    const b = byTier[t];
    // A merged row is NOT part of the denominator. Counting it would permanently depress the
    // "contributing" ratio with a row that cannot contribute by design and whose postings are
    // already counted under the acquiring employer.
    if (r.status === 'merged') { b.merged++; continue; }
    b.total++;
    b.roles += r.scored;
    if (r.scored > 0) b.contributing++;
    if (r.status === 'dark') b.dark++;
    if (r.status === 'unreachable') b.unreachable++;
    if (r.status === 'silent') b.silent++;
    // Counted on its own line rather than folded into `contributing` or into `silent`. A
    // converged employer produced nothing THIS RUN and its requisitions are live in the corpus
    // from previous ones, so neither existing bucket is true of it, and forcing it into one
    // would make that bucket mean two things. See lib/run-state.mjs.
    if (r.status === 'quiet') b.quiet++;
    if (r.status === 'partial') b.partial++;
    // Its own bucket (WP-0.4). Counted against L1 and never folded into `partial`, whose remedy
    // is a bigger cap and is the wrong instruction for a page that refuses us.
    if (r.status === 'detail_blocked') b.detail_blocked++;
  }
  return byTier;
}

function md(rows, summary, generatedAt) {
  const out = [];
  out.push('# Coverage ledger');
  out.push('');
  out.push(`*Generated by \`node engine/coverage.mjs --md\` against the run of ${generatedAt}.`);
  out.push('Every number here is joined from `data/health.json` and `data/jobs.json`. Nothing is typed.*');
  out.push('');
  out.push('**The question this file exists to answer: are we actually reaching the best employers');
  out.push('inside the candidate\'s commute box?** The registry can only say who we watch. This says who');
  out.push('answered, and what they contributed.');
  out.push('');
  out.push('| Tier | Employers | Contributing | Dark | Unreachable | Silent | Partial | Detail blocked | Merged | Roles |');
  out.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const [t, b] of Object.entries(summary).sort()) {
    out.push(`| ${t} | ${b.total} | **${b.contributing}** | ${b.dark} | ${b.unreachable} | ${b.silent} | ${b.partial} | ${b.detail_blocked ?? 0} | ${b.merged ?? 0} | ${b.roles} |`);
  }
  out.push('');
  out.push('- **contributing**, produced at least one scored requisition.');
  out.push('- **dark**, the feed did not answer at all.');
  out.push('- **unreachable**, no data path exists yet (a manual link only).');
  out.push('- **merged**: acquired, and its postings now arrive under the acquiring employer\'s row.');
  out.push('  Not a gap, and deliberately not in the denominator: the roles are counted once, there.');
  out.push('- **converged** (quiet): read incrementally and found nothing new. Its board is already');
  out.push('  held in full, so this is the OPPOSITE of a gap. Before the rung-3 read log this state');
  out.push('  could not occur, which is why three separate reports called it a failure on 2026-08-20.');
  out.push('- **silent**, answered, and nothing survived. The `detail` column says which stage ended it,');
  out.push('  which is the distinction that was impossible to make from committed data before the funnel.');
  out.push('- **partial**: contributing, but a BUDGET or a CAP cut the read (or no cause was recorded), so this is a floor.');
  out.push('- **detail blocked**: the list reads and the requisition pages refuse us or answer with no posting.');
  out.push('  Counts against L1 and has its own diagnostic; the remedy is not a bigger cap.');
  out.push('');

  let tier = null;
  for (const r of rows) {
    if (r.tier !== tier) {
      tier = r.tier;
      out.push('');
      out.push(`## Tier ${tier ?? 'unranked'}`);
      out.push('');
      out.push('| Employer | Path | Status | Roles | What happened |');
      out.push('|---|---|---|---:|---|');
    }
    out.push(`| \`${r.id}\` | ${r.path} | ${r.status} | ${r.scored} | ${r.detail} |`);
  }
  out.push('');
  return out.join('\n') + '\n';
}

/** What was read and what was not, in words a session can say to the person looking for work. Every employer is in exactly one line. */
export function plainCoverage(rows, generatedAt = null) {
  const names = l => l.map(r => r.name ?? r.id).sort((a, b) => a.localeCompare(b)).join(', ');
  const dark = rows.filter(r => ['dark', 'unreachable'].includes(r.status));
  const part = rows.filter(r => ['partial', 'detail_blocked'].includes(r.status));
  // An answer with nothing in it is not a reading: a board that was not asked, or one that says it is healthy and lists no job at all.
  const empty = rows.filter(r => !dark.includes(r) && !part.includes(r) && (['not-fetched', 'skipped'].includes(r.status) || (r.status === 'silent' && /dark board|\b0 postings\b/.test(r.detail ?? ''))));
  const whole = rows.length - dark.length - part.length - empty.length;
  const withRoles = rows.filter(r => r.scored > 0);
  const L = [`${rows.length} employers in this search${generatedAt ? `, list of ${String(generatedAt).slice(0, 10)}` : ''}: ${whole} read in full, ${part.length} in part, ${dark.length} not readable this time${empty.length ? `, ${empty.length} with no job at all` : ''}. ${withRoles.length} of them have a role in your towns that fits your titles.`];
  if (dark.length) L.push(`Not readable this time, so a role there would be missing from the list: ${names(dark)}.`);
  if (empty.length) L.push(`No job came back at all, which can mean none is open or that the page was not really read: ${names(empty)}.`);
  if (part.length) L.push(`Read only in part, so a role there may be missing: ${names(part)}.`);
  return L;
}

async function main() {
  if (flag('layers')) {
    // The completeness dial (docs/36 section 5.5): the six layers, from the last run's health.json.
    const { renderLayers } = await import('./lib/completeness.mjs');
    const h = await loadData('health');
    if (!h.completeness?.layers) { console.log('no completeness record in the last run\'s health.json: the next sweep writes it'); return; }
    console.log(`completeness of the run of ${h.generated_at}`);
    console.log(renderLayers(h.completeness));
    return;
  }
  const health = await loadDataOr('health', null);
  if (!health) { console.error(`No sweep to report on yet. Run ${pullCommand()} first.`); process.exitCode = 2; return; }
  const registry = await loadCoreRegistry();
  const corpus = await loadData('jobs');
  let probes = null;
  try { probes = JSON.parse(await readFile(dataPath('probes', 'latest.json'), 'utf8')); } catch { /* none yet */ }
  let candidates = { candidates: [] };
  try { candidates = JSON.parse(await readFile(join(HERE, 'registry', 'candidates.json'), 'utf8')); } catch { /* none yet */ }

  let history = null;
  try { history = loadProbeHistory(dataPath('probes')); } catch { /* no probe directory yet */ }
  const rows = buildLedger({ registry, health, jobs: corpus.jobs ?? [], probes, history });
  const summary = summarise(rows);

  if (flag('md')) {
    const path = join(HERE, '..', CLIENT_DIR_REL, '38-coverage-ledger.md');
    await writeFileAtomic(path, md(rows, summary, corpus.generated_at ?? health.generated_at), 'utf8');
    console.log(`wrote ${path}`);
    return;
  }

  if (flag('diagnostics')) {
    // C3 of the master plan: every diagnostic field names its consumer. This lists the ones in the
    // committed health.json that do not, so adding a field without naming a reader is visible.
    const seen = new Set();
    for (const p of health.per_company ?? []) for (const k of Object.keys(p)) seen.add(k);
    const orphan = [...seen].filter(k => !(k in FIELD_CONSUMERS)).sort();
    console.log(`per_company diagnostic fields in health.json: ${seen.size}; with a named consumer: ${seen.size - orphan.length}`);
    const unread = [...seen].filter(k => /^none/.test(FIELD_CONSUMERS[k] ?? '')).sort();
    console.log(`of those, ${unread.length} are read by no code, only by a person: ${unread.join(', ')}`);
    for (const k of orphan) console.log(`  NO CONSUMER NAMED: ${k}   (add it to FIELD_CONSUMERS in engine/lib/employer-state.mjs)`);
    return;
  }

  // A client's session quotes this to the candidate, and the owners' table (tiers, probes, budgets) means nothing there. --table prints it.
  if (!isOwnersRepo() && !flag('table')) { for (const l of plainCoverage(rows, corpus.generated_at ?? health.generated_at)) console.log(l); return; }

  for (const [t, b] of Object.entries(summary).sort()) {
    console.log(`tier ${t}: ${b.contributing}/${b.total} contributing, ${b.roles} roles `
      + `(${b.dark} dark, ${b.unreachable} unreachable, ${b.silent} silent, ${b.partial} partial`
      + `${b.detail_blocked ? `, ${b.detail_blocked} detail blocked` : ''}`
      + `${b.quiet ? `, ${b.quiet} converged` : ''}`
      + `${b.merged ? `, ${b.merged} merged` : ''})`);
  }

  // delivered(employer), defined once in lib/delivered.mjs (WP-0.3). The column is the number the
  // CTO ranks the employer queue by, so it is printed on every row rather than computed on request.
  const { explainTitle } = await import('./scout.mjs');
  const { classifyLocation, VERDICT } = await import('./lib/geo.mjs');
  const profile = JSON.parse(await readFile(profilePath(), 'utf8'));
  const delivered = deliveredByEmployer({
    jobs: corpus.jobs ?? [], generatedAt: corpus.generated_at ?? health.generated_at, profile, probes,
    states: Object.fromEntries(rows.map(r => [r.id, r.state])),
    titlePasses: title => explainTitle(title, profile).passes,
    inBox: locs => classifyLocation(locs).verdict === VERDICT.IN_BOX,
  });
  const complete = rows.filter(r => COMPLETE_STATES.has(r.state)).length;
  console.log(`L1 complete (reading, converged or merged): ${complete} of ${rows.length} employers. `
    + 'delivered = apply or referral band, three lead tracks, first seen in the last '
    + `${DELIVERED_WINDOW_DAYS} days of the corpus (a probe floor for employers we cannot read).`);
  console.log('');
  for (const r of rows) {
    const dlv = deliveredCell(delivered[r.id]);
    console.log(`  t${r.tier ?? '?'} ${r.id.padEnd(20)} ${r.status.padEnd(14)} ${String(r.scored).padStart(3)}  dlv ${dlv.padStart(5)}  ${r.detail}`);
  }

  // The counter on the other side of the gate. A stuck employer that no tool is pointed at is
  // a gap in OUR coverage of the problem, not a fact about the employer, and it reads exactly
  // like a hard one until someone checks by hand.
  const blind = neverInvestigated({ rows, candidates, registry });
  if (blind.length) {
    console.log('');
    console.log(`${blind.length} stuck employer(s) have NO candidate row and no registry descriptor, `
      + 'so the monthly check (evidence.yml, public repository) does not look at them and never will:');
    for (const b of blind) {
      console.log(`  t${b.tier ?? '?'} ${b.id.padEnd(20)} ${b.status.padEnd(12)} ${b.detail}`);
    }
    if (isOwnersRepo()) console.log('  Fix: add an entry to engine/registry/candidates.json with the employer\'s '
      + 'careers_url, then from this session: NODE_USE_ENV_PROXY=1 node engine/probe.mjs --only=<id>');
  }
}

const isEntrypoint = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isEntrypoint) main().catch(e => { console.error(e); process.exit(1); });

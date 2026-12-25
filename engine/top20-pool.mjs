#!/usr/bin/env node
/**
 * top20-pool.mjs: The candidate pool and the FRESHNESS ENVELOPE of every table a `/top20` answers with.
 *
 *   node engine/top20-pool.mjs                       the DEFAULT corpora (in-box and remote), every table
 *   node engine/top20-pool.mjs --with-extended       the default corpora plus the extended box (Section B), only when it was asked for
 *   node engine/top20-pool.mjs --corpus extended     just the extended box (an explicit request)
 *   node engine/top20-pool.mjs --corpus all          every corpus, including the extended box
 *   node engine/top20-pool.mjs --corpus normal       just the in-box tables
 *   node engine/top20-pool.mjs --summary             the freshness envelope only, no candidate rows
 *   node engine/top20-pool.mjs --n 25                the in-box overall table shows 25 (others scale)
 *   node engine/top20-pool.mjs --json <path>         also write everything machine-readable
 *   node engine/top20-pool.mjs --strict              exit 1 when any selected corpus is past the ceiling
 *   node engine/top20-pool.mjs --now <ISO>           the clock (tests, and re-reading an old run)
 *
 * It reads the three corpora under the data root (data/, data/extended, data/remote), which is DATA_DIR from
 * lib/store.mjs. Do not set YOUWORK_DATA_DIR to one corpus for this tool; it wants the root that holds all three.
 *
 * Design of record: .claude/commands/top20.md (Step 0 to Step 2) and lib/top20-tables.mjs.
 *
 * This reads committed files only. It fetches nothing (no network from a session, CLAUDE.md section 6)
 * and it judges no job description. It answers two questions per corpus, before a session spends an
 * hour reading:
 *
 *   1. Is the corpus inside the two-day ceiling, or must a runner refresh it first? (the coach,
 *      2026-11-01: everything displayed is at most two days old, confirmed by a runner.)
 *   2. For each table (overall, entry level, last 7 days, one per track), which requisitions are the
 *      candidates, and which of those still need a runner to fetch their page?
 */

import { hasWorkflow, route, pullCommand, verifyCommand } from './lib/routes.mjs';
import { boxPrefix } from './lib/geo.mjs';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripEmDashes } from './lib/house-style.mjs';
import { parseCsv } from './lib/tracker.mjs';
import { variantLabel } from './lib/language-seat.mjs';
import { DATA_DIR } from './lib/store.mjs';
import { writeFileAtomicSync } from './lib/atomic-write.mjs';
import { loadCoreRegistrySync } from './lib/registry.mjs';
import {
  CORPORA, CUTS, DEFAULT_CORPUS_IDS, FRESH_HOURS, MAX_AGE_HOURS, buildCorpusReport, corpusFreshness, marketCoverage, trackerIndex, sizeOfCut, sizesFor,
} from './lib/top20-tables.mjs';
import { loadDataOrSync, readJsonFileSync as readJson } from './lib/loaders.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { LAYOUT, RUNNER_REPO, profilePath, CLIENT_DIR_REL } from './lib/paths.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');


/** One corpus, from disk to report. Exported so the suite can drive it with a temp directory. */
export function reportFor(corpusId, { dataRoot = DATA_DIR, nowMs = Date.now(), n = null, depth = 3, profile = null, tierOf = null, trackerRows = null } = {}) {
  const c = CORPORA[corpusId];
  const dir = join(dataRoot, c.sub);
  const shown = (relative(ROOT, dir) || '.').split('\\').join('/');
  const jobsDoc = loadDataOrSync('jobs', null, dir);
  if (!jobsDoc) {
    return {
      corpus: corpusId, label: c.label, dir: shown, status: 'missing',
      freshness: { generated_at: null, age_hours: null, ok: false, why: `${shown}/jobs.json does not exist: no runner has produced this corpus` },
      refresh: c.refresh,
    };
  }
  const liveness = loadDataOrSync('liveness', { checks: {} }, dir);
  const seen = loadDataOrSync('seen', {}, dir);
  const pipeline = loadDataOrSync('pipeline', {}, dir);
  const health = loadDataOrSync('health', {}, dir);
  const freshness = corpusFreshness(jobsDoc.generated_at, nowMs);
  const report = buildCorpusReport({
    corpusId, jobsDoc, liveness, seen, pipeline, profile, nowMs, n, depth, tierOf,
    tracker: trackerIndex(trackerRows),
  });
  const coverage = marketCoverage({ health, jobsDoc, seen, nowMs, generatedAt: jobsDoc.generated_at });
  const pickIds = Object.keys(report.needs_page_check);
  return {
    corpus: corpusId, label: c.label, dir: shown, status: freshness.ok ? 'fresh' : 'stale',
    produced_by_commit: health?.produced_by_commit ?? null,
    freshness, coverage, refresh: c.refresh,
    verify: {
      row_window_hours: FRESH_HOURS,
      pool_rows_needing_a_page_fetch: pickIds.length,
      pick_ids: pickIds,
      // verify-live.yml reads picks from the NORMAL corpus only; the other two bring the shared page checks with
      // their pull, and the few rows still without one are fetched from the session.
      dispatch: corpusId === 'normal' && pickIds.length
        ? route('verify-live.yml', `verify-live.yml, input picks = ${pickIds.join(',')}`, verifyCommand(pickIds))
        : (pickIds.length ? 'verify-live.mjs from this session' : null),
    },
    ...report,
  };
}

const fmtRow = (r, cut) => {
  const v = r.verdict.ok ? `live ${r.verdict.age_hours}h` : `NEEDS CHECK (${r.verdict.state}${r.verdict.age_hours != null ? `, last ${r.verdict.age_hours}h` : ''})`;
  const extra = cut === 'entry' && r.entry ? ` | ${r.entry.tier}: ${r.entry.basis}${r.entry.student_cohort ? ' | STUDENT COHORT' : ''}`
    : cut === 'recent' && r.recent ? ` | ${r.recent.basis === 'employer_date' ? 'posted' : 'FIRST SEEN (no employer date)'} ${r.recent.age_days}d ago`
      : (cut.startsWith('track:') && r.track_basis && (r.track_basis !== 'winning track' || r.language)) ? ` | ${r.track_basis}${r.language ? `: ${variantLabel(r.language.variant, r.language.id)}, stated in the ${r.language.where}${r.language.kind === 'alternative' ? ', one of two accepted languages' : ''}` : ''}` : '';
  const alsoIn = (r.in_cuts ?? []).filter(x => x !== cut);
  const flags = r.flags.filter(f => !f.startsWith('needs-page-check'));
  return `  ${String(r.pick_id).padEnd(7)} ${String(r.cut_score).padStart(3)}  ${r.company} | ${r.title} | ${r.office || 'no office'} | ${r.posted ? `posted ${r.posted}` : `first seen ${r.first_seen}`} | ${r.years_required != null ? `${r.years_required}+y` : 'no floor'} | ${v}${extra}${r.family_size > 1 ? ` | programme of ${r.family_size}: read one body` : ''}${alsoIn.length ? ` | also in ${alsoIn.join(', ')}` : ''}${flags.length ? ` | ${flags.join(', ')}` : ''}`;
};

export function render(reports, { summary = false } = {}) {
  const out = [];
  for (const r of reports) {
    out.push(`== ${r.label} (${r.dir}/) ==`);
    if (r.status === 'missing') {
      out.push(`  NOT AVAILABLE: ${r.freshness.why}`);
      out.push(`  refresh: ${route(r.refresh.workflow, `dispatch ${r.refresh.workflow} (about ${r.refresh.minutes} minutes)`, pullCommand(r.corpus))}`);
      out.push('');
      continue;
    }
    out.push(`  sweep: ${r.freshness.generated_at} (${r.freshness.age_hours}h ago) ${r.status === 'fresh' ? 'FRESH' : 'STALE: DO NOT SHOW THIS TABLE'}  [ceiling ${MAX_AGE_HOURS}h]${r.produced_by_commit ? `  commit ${String(r.produced_by_commit).slice(0, 9)}` : ''}`);
    if (r.status === 'stale') {
      out.push(`  ${r.freshness.why}`);
      out.push(!hasWorkflow(r.refresh.workflow) ? `  refresh: ${pullCommand(r.corpus)}` : `  refresh: dispatch ${r.refresh.workflow} (about ${r.refresh.minutes} minutes${r.refresh.public_runner ? `; also runs from ${RUNNER_REPO} if this repository is out of Actions minutes` : '; private repository only, so a failure in under 5 seconds with no steps means the minutes are spent'}). Then: ${r.refresh.then}.`);
    }
    const c = r.coverage;
    out.push(`  coverage: ${c.employers_answered ?? '?'} of ${c.employers_in_registry ?? '?'} employers answered; failed ${c.employers_failed ?? '?'}, cut short ${c.employers_truncated ?? '?'}, skipped ${c.employers_skipped ?? '?'}${c.employers_unread_by_design != null ? `, unread by design ${c.employers_unread_by_design}` : ''}`);
    out.push(`  carried: ${c.rows_carried_from_earlier_sweeps} of ${c.rows_total} rows were NOT re-listed by the latest sweep${c.carried_by_employer.length ? ` (most at: ${c.carried_by_employer.slice(0, 6).map(x => `${x.employer} ${x.rows}`).join(', ')})` : ''}`);
    const ids = r.verify.pick_ids;
    const shownIds = ids.length > 24 ? `${ids.slice(0, 24).join(',')} ... (${ids.length - 24} more: node engine/top20-pool.mjs --corpus ${r.corpus} --verify-picks)` : ids.join(',');
    out.push(`  pages: ${r.verify.pool_rows_needing_a_page_fetch} candidate row(s) have no live page fetch inside ${r.verify.row_window_hours}h${r.verify.dispatch ? (r.corpus === 'normal' ? route('verify-live.yml', `; dispatch verify-live.yml, input picks = ${shownIds}`, `; fetch them from this session: ${verifyCommand(ids)}`) : `; fetch the ones you will show from this session: ${boxPrefix(r.corpus, r.dir)}${verifyCommand(ids.slice(0, 24))}${ids.length > 24 ? `   (first 24 of ${ids.length}; all: node engine/top20-pool.mjs --corpus ${r.corpus} --verify-picks)` : ''}`) : ''}`);
    out.push('  tables (eligible / shown / candidates):');
    for (const cut of CUTS) {
      const t = r.cuts[cut];
      out.push(`    ${cut.padEnd(26)} ${String(t.eligible).padStart(5)} / ${String(t.table_size).padStart(2)} / ${String(t.pool.length).padStart(3)}${t.already_shown_elsewhere != null ? `   (${t.already_shown_elsewhere} eligible rows already shown by another table, never repeated here)` : ''}`);
    }
    if (!summary) {
      for (const cut of CUTS) {
        const t = r.cuts[cut];
        out.push('');
        out.push(`  -- ${r.label}: ${cut} (show ${t.table_size}, ${t.pool.length} candidates of ${t.eligible} eligible) --`);
        if (!t.pool.length) out.push('  (none: say so in one line; never pad this table from another)');
        for (const row of t.pool) out.push(fmtRow(row, cut));
      }
    }
    out.push('');
  }
  return stripEmDashes(out.join('\n'));
}

/**
 * The inputs every table build needs besides the corpus itself: her profile, each employer's registry tier and the
 * shared tracker. One definition, so the command line and engine/funnel-roles.mjs (the funnel page's tables) cannot disagree.
 */
export function poolContext() {
  const profile = readJson(profilePath());
  const registry = loadCoreRegistrySync({ companies: [] });
  const tiers = new Map((registry.companies ?? []).map(c => [c.id, c.tier]));
  const trackerPath = join(ROOT, CLIENT_DIR_REL, '34-job-tracker.csv');
  const trackerRows = existsSync(trackerPath) ? parseCsv(readFileSync(trackerPath, 'utf8')) : [];
  return { profile, tierOf: (cid) => tiers.get(cid), trackerRows };
}

export function main(args = process.argv.slice(2)) {
  const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const pick = flag('--corpus') ?? 'default';
  if (!['default', 'all', ...Object.keys(CORPORA)].includes(pick)) {
    console.error(`--corpus must be one of: default, all, ${Object.keys(CORPORA).join(', ')}`);
    return 2;
  }
  const nowMs = flag('--now') ? Date.parse(flag('--now')) : Date.now();
  if (!Number.isFinite(nowMs)) { console.error('--now is not a date'); return 2; }
  const n = flag('--n') ? Number(flag('--n')) : LAYOUT.preferences?.list_size ?? null;   // a client's own setting (engine/customize.mjs)
  const depth = flag('--depth') ? Number(flag('--depth')) : 3;
  const { profile, tierOf, trackerRows } = poolContext();

  // Section B (the extended box) is OFF unless asked for: The candidate, 2026-11-03. Only an explicit --corpus extended|all or --with-extended builds it.
  const ids = pick === 'all' ? Object.keys(CORPORA)
    : pick === 'default' ? (args.includes('--with-extended') ? Object.keys(CORPORA) : DEFAULT_CORPUS_IDS)
    : [pick];
  const reports = ids.map(id => reportFor(id, { nowMs, n, depth, profile, tierOf, trackerRows }));
  // Just the comma list for the verify-live `picks` input, so a dispatch never means retyping ids.
  if (args.includes('--verify-picks')) {
    process.stdout.write(reports.flatMap(r => r.verify?.pick_ids ?? []).join(',') + '\n');
    return 0;
  }
  process.stdout.write(render(reports, { summary: args.includes('--summary') }) + '\n');
  if (flag('--json')) writeFileAtomicSync(flag('--json'), JSON.stringify({ now: new Date(nowMs).toISOString(), ceiling_hours: MAX_AGE_HOURS, row_window_hours: FRESH_HOURS, reports }, null, 2) + '\n');
  if (args.includes('--strict') && reports.some(r => r.status !== 'fresh')) {
    console.error(`STALE OR MISSING: ${reports.filter(r => r.status !== 'fresh').map(r => r.corpus).join(', ')}. Nothing from those corpora may be shown until a runner refreshes them.`);
    return 1;
  }
  return 0;
}

if (isEntrypoint(import.meta.url)) runAsCommand(main, { onError: false });

export { sizeOfCut, sizesFor };

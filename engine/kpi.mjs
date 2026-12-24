#!/usr/bin/env node
/**
 * kpi.mjs: the dial. One command, the whole system's health, in the order that matters.
 *
 *   node engine/kpi.mjs                  print the scoreboard
 *   node engine/kpi.mjs --json           machine-readable
 *   node engine/kpi.mjs --write          also write data/kpi.json, the time series
 *   node engine/kpi.mjs --check          exit non-zero if any KPI is red
 *   node engine/kpi.mjs --compare <file> print the delta against an earlier data/kpi.json
 *
 * Why a fifth instrument
 * ----------------------
 * There were already four, and they are good: `coverage.mjs` says who answered, `census.mjs`
 * says how much of the box we can see, `debt.mjs --resume` says what is broken, `apply.mjs
 * status` says what came back. None of them is a dial, because none of them puts a number
 * next to a target, and a number with no target cannot be failed.
 *
 * The absence had a measured cost, and `44-cto-brief.md` names it: coverage went from 25 dark
 * employers to 3 while applications submitted stayed at zero, and every report in the repo
 * looked healthy throughout. That is the failure this file exists to make impossible, which is
 * why `lib/kpi.mjs` fixes the CATEGORY ORDER in code rather than leaving it to a renderer.
 *
 * ## The time series lives in git
 *
 * `--write` puts today's scoreboard in `data/kpi.json`, which the scout workflow commits with
 * everything else. The repo is the database and git is the log, and that is exactly what a
 * trend needs: `git log -p data/kpi.json` is the history of whether this system got better,
 * with the commit that changed each number sitting beside it. No dashboard to keep alive, no
 * second store to fall out of sync with `data/`.
 *
 * ## Why --check is not wired into npm test
 *
 * Deliberate, and it is the same distinction verify-data draws about itself. A red KPI is a
 * statement about the CAMPAIGN, and the campaign is allowed to be in a bad state: six unsent
 * kits is a true and important number, not a broken build. Gating the suite on it would push
 * whoever is trying to merge a fix toward suppressing the measurement. `--check` exists for a
 * caller that genuinely wants the exit code, and the build gates stay on the things that are
 * the CODE's fault: the suite, attest, verify-data and gate.
 */

import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildKpis, CATEGORIES, headline } from './lib/kpi.mjs';
import { deliveryStatus } from './resume-delivery-status.mjs';
import { loadAudits } from './lib/audit-sample.mjs';
import { writeFileAtomic } from './lib/atomic-write.mjs';
import { trendNumbers, evaluateTrend, trendLines } from './lib/kpi-trend.mjs';
import { loadDataOr, readJsonFile as readJson } from './lib/loaders.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { route, pullCommand } from './lib/routes.mjs';
import { APPLICATIONS_DIR_REL } from './lib/paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');
const DATA = process.env.YOUWORK_DATA_DIR || join(REPO, 'data');

const CATEGORY_BLURB = {
  conversion: 'the constraint that binds. An application is the only thing here that produces an interview',
  integrity: 'whether the numbers above can be trusted at all',
  truthfulness: 'whether the advice overstates its own confidence',
  coverage: 'last on purpose: every employer we light up multiplies the conversion figure',
};

const MARK = { green: '✓', red: '✗', too_early: '?', unmeasured: '·', info: '·' };

function render(kpis, previous) {
  const prev = new Map((previous?.kpis ?? []).map(k => [k.id, k.value]));
  const L = [];
  L.push('');
  L.push('YouWork KPIs. Conversion first, coverage last, and that order is the point.');
  const lead = headline(kpis);
  L.push('');
  L.push(`  ▸ ${lead.status === 'red' ? 'WORST NUMBER' : 'HEADLINE'}: ${lead.label} = ${fmt(lead)}`);

  for (const cat of CATEGORIES) {
    const inCat = kpis.filter(k => k.category === cat);
    if (!inCat.length) continue;
    L.push('');
    L.push(`${cat.toUpperCase()}  (${CATEGORY_BLURB[cat]})`);
    L.push('');
    for (const k of inCat) {
      const delta = deltaOf(k, prev);
      L.push(`  ${MARK[k.status]} ${k.label.padEnd(52)} ${fmt(k).padStart(12)}${delta}`);
      if (k.target != null) {
        L.push(`      target ${k.direction === 'up' ? '>=' : '<='} ${k.target}${k.unit === '%' ? '%' : ''}`
          + (k.sample != null ? `  ·  sample ${k.sample}` : ''));
      }
      if (k.status === 'too_early') L.push('      too few data points to read; a rate from this sample would be invented');
      if (k.note) L.push(`      ${k.note}`);
    }
  }

  const red = kpis.filter(k => k.status === 'red');
  L.push('');
  L.push(red.length
    ? `${red.length} KPI(s) red: ${red.map(k => k.id).join(', ')}`
    : 'No KPI is red.');
  L.push('');
  L.push('  Definitions travel with the values: `node engine/kpi.mjs --json`.');
  L.push('  The trend is in git: `git log -p data/kpi.json`.');
  L.push('');
  return L.join('\n');
}

const fmt = k => (k.value == null ? (k.unmeasured_label ?? 'unmeasured') : `${k.value}${k.unit === '%' ? '%' : k.unit ? ` ${k.unit}` : ''}`);

/** The change since the last written scoreboard, with the direction read from the KPI itself. */
function deltaOf(k, prev) {
  if (!prev.has(k.id) || k.value == null || prev.get(k.id) == null) return '';
  const d = Math.round((k.value - prev.get(k.id)) * 10) / 10;
  if (d === 0) return '   =';
  const better = k.direction === 'down' ? d < 0 : k.direction === 'up' ? d > 0 : null;
  return `   ${d > 0 ? '+' : ''}${d}${better === null ? '' : better ? ' better' : ' worse'}`;
}

export async function main(argv = process.argv.slice(2)) {
  const flag = n => argv.includes(`--${n}`);
  const opt = n => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : null; };
  const jobs = await loadDataOr('jobs', null, DATA);
  if (!jobs) {
    console.error(`No corpus at ${join(DATA, 'jobs.json')}. ${route('scout.yml', 'Trigger the scout workflow first.', `Run ${pullCommand()} first.`)}`);
    return 2;
  }
  const pipeline = await loadDataOr('pipeline', {}, DATA);
  const health = await loadDataOr('health', {}, DATA);
  const debt = await loadDataOr('coverageDebt', null, DATA);
  let kitDirs = [];
  try {
    kitDirs = (await readdir(join(REPO, APPLICATIONS_DIR_REL), { withFileTypes: true }))
      .filter(d => d.isDirectory()).map(d => d.name);
  } catch { /* no applications/ yet */ }

  // The artifact she actually opens, read as text. A corpus-level check cannot see a renderer
  // that stopped honouring the campaign split, and the renderer is what she acts on.
  let latestDigest = null;
  try { latestDigest = await readFile(join(DATA, 'digest', 'latest.md'), 'utf8'); } catch { /* no digest yet */ }
  const deliveryRows = await deliveryStatus(join(REPO, APPLICATIONS_DIR_REL));

  const nowISO = new Date().toISOString();
  const inventory = await loadDataOr('boxInventory', null, DATA);
  const audits = await loadAudits(DATA);
  const kpis = buildKpis({ jobs, pipeline, health, kitDirs, debt, latestDigest, deliveryRows, inventory, audits, nowISO });

  const payload = {
    generated_at: nowISO,
    // WHICH corpus these were measured against. A scoreboard whose corpus is not named cannot
    // be compared with another one, and `git log -p data/kpi.json` is the whole point.
    corpus_generated_at: jobs.generated_at ?? null,
    corpus_size: jobs.jobs?.length ?? 0,
    kpis,
  };

  // The trend block (plan 94 action 17), appended AFTER `kpis` so every earlier field keeps its place. It is read against the
  // kpi.json being replaced, never against --compare, because the baseline it carries lives in that file.
  const boxName = ['extended', 'remote'].includes(basename(DATA)) ? basename(DATA) : 'normal';
  const siblings = {};
  if (boxName === 'normal') {
    for (const b of ['extended', 'remote']) siblings[b] = await loadDataOr('jobs', null, join(DATA, b));
  }
  const earlier = await loadDataOr('kpi', null, DATA);
  payload.trend = evaluateTrend({
    numbers: trendNumbers({ jobs, health, box: boxName, siblings }),
    health, previous: earlier?.trend ?? null, box: boxName,
  });

  // The completeness dial's reach, description and freshness numbers (docs/36 section 5.5), appended AFTER the trend so no earlier field moves.
  // They follow conversion in the series; they are never a KPI that can turn the scoreboard red (a statement about reach, not a broken build).
  const cl = health?.completeness?.layers;
  if (cl) payload.completeness = { L2_pct: cl.L2?.pct ?? null, L2w_pct: cl.L2w?.pct ?? null, L5_pct: cl.L5?.pct ?? null, L6_pct_other: cl.L6?.pct_other ?? null };

  const comparePath = opt('compare');
  const previous = comparePath
    ? await readJson(comparePath.startsWith('/') ? comparePath : join(REPO, comparePath), null)
    : await loadDataOr('kpi', null, DATA);

  if (flag('json')) console.log(JSON.stringify(payload, null, 2));
  else {
    console.log(render(kpis, previous));
    // An alarm is a printed line and a field in the series. It never changes the exit code (`--check` stays about the KPIs).
    for (const l of trendLines(payload.trend)) console.log(l);
    console.log('');
  }

  if (flag('write')) {
    // The Market dial (engine/market-kpi.mjs) lives under its own key in this file; a rewrite here must not drop it.
    if (earlier?.market) payload.market = earlier.market;
    await writeFileAtomic(join(DATA, 'kpi.json'), JSON.stringify(payload, null, 2) + '\n');
    console.error(`▸ wrote ${join(DATA, 'kpi.json')}`);
  }
  if (flag('check') && kpis.some(k => k.status === 'red')) return 1;
  return 0;
}

if (isEntrypoint(import.meta.url)) await runAsCommand(main, { onError: false });

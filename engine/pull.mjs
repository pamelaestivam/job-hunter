#!/usr/bin/env node
/**
 * pull.mjs: the personal half of the two-planes design (docs/40), as ONE deterministic command with no model, no schedule and no
 * GitHub minutes. It downloads the shared feed of each region from the public runner repository and scores it against this
 * client's own profile, in this client's own data directory. A session start hook or a person may run it; nothing here depends on
 * either.
 *
 *   node engine/pull.mjs [--region bay-area|remote|extended|all] [--profile <id>] [--repo owner/name] [--dry-run]
 *                        [--from-dir <dir holding postings*.json.gz>]  (a feed already on disk, for a proof with no network)
 *
 * Per region it runs, in order, with the region's own box and data directory (so one region can never write another's corpus):
 *   1. node engine/feed-pull.mjs --region <r>             download and check the feed (another region's feed is refused)
 *   2. YOUWORK_FEED=<file> node engine/scout.mjs ...      score it with the client's own profile and box, no employer contacted
 * The bay-area region is the normal corpus in data/; remote lands in data/remote/, extended in data/extended/.
 *
 * Counters: per region, the exit code of each step. A region whose step fails is reported and the others still run; the command
 * exits 1 if any region failed, so a failure is loud and never a silent stale corpus.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { feedFileFor, FEED_REGIONS } from './lib/feed.mjs';
import { FEED_REPO, LAYOUT } from './lib/paths.mjs';
import { preference } from './lib/settings.mjs';
import { townsNamed } from './intake-status.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** What each region needs: the box that reads it and the directory it lives in. */
export const REGION_SETUP = Object.freeze({
  'bay-area': { box: '', dir: 'data' },
  remote: { box: 'remote', dir: 'data/remote' },
  extended: { box: 'extended', dir: 'data/extended' },
});

/** The settings under which every tool reads and writes this region's list and no other. */
export const regionEnv = (region, root = ROOT) => { const { box, dir } = REGION_SETUP[region]; return box ? { YOUWORK_BOX: box, YOUWORK_DATA_DIR: join(root, dir) } : {}; };

/** Pure: the steps for the chosen regions. */
export function plan({ regions = ['bay-area'], profile = null, repo = FEED_REPO, root = ROOT, fromDir = null } = {}) {
  const steps = [];
  for (const region of regions) {
    if (!FEED_REGIONS.includes(region)) throw new Error(`"${region}" is not a feed region (${FEED_REGIONS.join(', ')})`);
    const { box, dir } = REGION_SETUP[region];
    const absDir = join(root, dir);
    const file = join(absDir, 'feed', feedFileFor(region));
    const env = regionEnv(region, root);
    const pull = fromDir
      ? ['engine/feed-pull.mjs', '--region', region, '--from', join(fromDir, feedFileFor(region)), '--out', file]
      : ['engine/feed-pull.mjs', '--region', region, '--repo', repo, '--out', file];
    const score = ['engine/scout.mjs', ...(profile ? [`--profile=${profile}`] : [])];
    steps.push({ region, dir: absDir, file, seed: box !== '', pull: { argv: pull, env }, score: { argv: score, env: { ...env, YOUWORK_FEED: file } } });
  }
  return steps;
}

/** Parse --region (a name or "all") into the list of regions. With no --region: the normal search, plus remote when the client asked for it (setting search_remote). */
export function regionsFrom(arg, { remote = false } = {}) {
  if (!arg) return remote ? ['bay-area', 'remote'] : ['bay-area'];
  if (arg === 'all') return [...FEED_REGIONS];
  return arg.split(',').map(s => s.trim()).filter(Boolean);
}

/**
 * Run the plan. `run(argv, env)` returns an exit code; the default spawns node. Injectable so a test proves the order and the
 * counters without a network.
 */
export function execute(steps, { run, log = console.log, seedFrom = join(ROOT, 'data') } = {}) {
  const results = [];
  for (const s of steps) {
    log(`pull: region ${s.region}`);
    if (s.seed) {
      // A remote or extended corpus starts from what the client has already done (their pipeline), never from the normal corpus
      // (docs/40 and remote-scout.yml: a seed from the normal corpus would carry in-box rows into a table that must not hold them).
      mkdirSync(join(s.dir, 'digest'), { recursive: true });
      for (const f of ['pipeline.json', 'decisions.json']) if (existsSync(join(seedFrom, f))) cpSync(join(seedFrom, f), join(s.dir, f));
    }
    const pullCode = run(s.pull.argv, s.pull.env);
    let scoreCode = null;
    if (pullCode === 0) scoreCode = run(s.score.argv, s.score.env);
    else log(`pull: region ${s.region}: the feed was not installed (exit ${pullCode}); its corpus was not rebuilt`);
    results.push({ region: s.region, pull: pullCode, score: scoreCode, ok: pullCode === 0 && scoreCode === 0 });
  }
  return results;
}

const spawnRun = (argv, env) => {
  const r = spawnSync(process.execPath, argv, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env } });
  return r.status ?? 1;
};

export async function main(argv = process.argv.slice(2)) {
  const arg = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  let steps;
  try { steps = plan({ regions: regionsFrom(arg('--region'), { remote: preference(LAYOUT, 'search_remote') }), profile: arg('--profile') ?? null, repo: arg('--repo') ?? FEED_REPO, fromDir: arg('--from-dir') ? resolve(arg('--from-dir')) : null }); }
  catch (e) { console.error(`pull: ${e.message}`); return 2; }
  if (argv.includes('--dry-run')) {
    for (const s of steps) console.log(`${s.region}: node ${s.pull.argv.join(' ')}  then  ${Object.entries(s.score.env).map(([k, v]) => `${k}=${v}`).join(' ')} node ${s.score.argv.join(' ')}`);
    return 0;
  }
  const towns = townsNamed();
  if (towns && !towns.length) { console.error('Nothing was downloaded: no town is set yet, so every role would be left out. Name the towns first: node engine/customize.mjs add towns "<town>, <town>"'); return 1; }
  const results = execute(steps, { run: spawnRun });
  for (const r of results) console.log(`pull: ${r.region}: feed ${r.pull === 0 ? 'installed' : 'FAILED (' + r.pull + ')'}, search ${r.score === null ? 'not run' : r.score === 0 ? 'ok' : 'FAILED (' + r.score + ')'}`);
  return results.every(r => r.ok) ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) process.exit(await main());

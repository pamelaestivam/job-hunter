#!/usr/bin/env node
/**
 * dispatch-public.mjs: start one of the owners' GitHub workflows, in the repository it lives in.
 *
 *   node engine/ci/dispatch-public.mjs harvest|verify-market|feed [--set key=value ...]        the PUBLIC repository: free minutes, no stored key, nothing personal
 *   node engine/ci/dispatch-public.mjs scout|remote-scout|extended-scout|pulse|verify-live|test|... --private [--ref <branch>] [--set key=value ...]
 *                                                                                             THIS repository: spends its 2,000 free minutes a month
 *   add --dry-run to print the request without sending it
 *
 * Since 2026-12-25 the public repository holds no key to this one (docs/38), so whatever reads or writes this repository's data runs here. The allowance
 * ran out twice (2026-10-22, 2026-11-15), both times on dispatches nobody needed, so a private run has to be asked for with --private; the daily sweep and
 * link check are on a schedule and need none. Inputs of a public run show on its page, so nothing about a person's search may be one.
 */
import { spawnSync } from 'node:child_process';
import { isEntrypoint, runAsCommand } from '../lib/entrypoint.mjs';
import { GITHUB_OWNER, PRIVATE_REPO, RUNNER_REPO } from '../lib/paths.mjs';

export const PUBLIC_REPO = RUNNER_REPO;
/** Neutral workflows of the public repository (engine/release/feed-workspace). */
export const PUBLIC_WORKFLOWS = { harvest: 'harvest.yml', 'verify-market': 'verify-market.yml', feed: 'feed.yml', 'market-publish': 'market-publish.yml' };
/** Workflows of this repository, which spend its own minutes. `test` and the three sweeps also carry the guard input that stops a dispatch made by accident. */
export const PRIVATE_WORKFLOWS = { test: 'test.yml', scout: 'scout.yml', 'remote-scout': 'remote-scout.yml', 'extended-scout': 'extended-scout.yml', pulse: 'pulse.yml', 'verify-live': 'verify-live.yml', 'board-sweep': 'board-sweep.yml', discover: 'discover.yml', 'probe-candidates': 'probe-candidates.yml', capture: 'capture.yml' };
const GUARDED = new Set(['test', 'scout', 'remote-scout', 'extended-scout']);

export function buildRequest(argv) {
  const [name, ...rest] = argv;
  const own = Object.hasOwn(PRIVATE_WORKFLOWS, name ?? '');
  const file = own ? PRIVATE_WORKFLOWS[name] : Object.hasOwn(PUBLIC_WORKFLOWS, name ?? '') ? PUBLIC_WORKFLOWS[name] : null;
  if (!file) throw new Error(`unknown workflow "${name}"; public: ${Object.keys(PUBLIC_WORKFLOWS).join(', ')}; private (with --private): ${Object.keys(PRIVATE_WORKFLOWS).join(', ')}`);
  const inputs = {}; let ref = null; let asked = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--ref') ref = rest[++i];
    else if (a === '--private') asked = true;
    else if (a === '--set') {
      const [k, ...v] = String(rest[++i] ?? '').split('=');
      if (!k || !v.length) throw new Error('--set needs key=value');
      inputs[k] = v.join('=');
    } else if (a !== '--dry-run') throw new Error(`unexpected argument ${a}`);
  }
  if (own) {
    if (!asked) throw new Error(`${name} runs in this repository and spends its 2,000 free minutes a month: add --private to mean it (a session often needs none: node engine/pull.mjs, node engine/verify-live.mjs --keys=...)`);
    if (name === 'test' && !ref) throw new Error('test needs --ref <branch>');
    if (GUARDED.has(name)) inputs.use_private_minutes = 'true';
    return { repo: PRIVATE_REPO, file, body: { ref: ref ?? 'master', inputs } };
  }
  if (asked) throw new Error(`${name} is a public workflow: drop --private`);
  if (name === 'market-publish') inputs.ref = ref ?? 'master';
  else if (ref) throw new Error(`${name} reads no data branch: drop --ref`);
  return { repo: PUBLIC_REPO, file, body: { ref: 'main', inputs } };
}

/** A workspace may start runs only in a runner its own owner holds: a client reads the shared feed and starts nothing there. */
export const ownsRunner = (owner, repo) => String(repo).split('/')[0].toLowerCase() === String(owner).toLowerCase();

export function main(argv) {
  if (!ownsRunner(GITHUB_OWNER, PUBLIC_REPO)) { console.error('This search has no runner of its own. Get today\'s list with: node engine/pull.mjs'); return 2; }
  const req = buildRequest(argv);
  const path = `repos/${req.repo}/actions/workflows/${req.file}/dispatches`;
  if (argv.includes('--dry-run')) { console.log(`POST ${path} ${JSON.stringify(req.body)}`); return 0; }
  const r = spawnSync('gh', ['api', '-X', 'POST', path, '--input', '-'], { input: JSON.stringify(req.body), encoding: 'utf8' });
  if (r.status !== 0) { console.error(`dispatch failed (gh exit ${r.status}): ${r.stderr || r.stdout}`); return 1; }
  console.log(`dispatched ${req.file} in ${req.repo} on ${req.body.ref}; watch it with: gh api "repos/${req.repo}/actions/workflows/${req.file}/runs?per_page=1"`);
  return 0;
}
if (isEntrypoint(import.meta.url)) runAsCommand(() => main(process.argv.slice(2)));

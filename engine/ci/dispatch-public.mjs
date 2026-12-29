#!/usr/bin/env node
/**
 * dispatch-public.mjs: start one of the workflows of the owners' PUBLIC repository now, instead of waiting for its timer.
 *
 *   node engine/ci/dispatch-public.mjs feed|verify-feed|harvest|verify-market|evidence|gap-probe|career-hosts [--set key=value ...] [--dry-run]
 *
 * Every workflow lives there: free minutes, no stored key, nothing about anyone's search. The owners' private repository runs none (owners' ruling
 * 2026-12-25, "we should be using the public repo, that is the whole point of it"; docs/40), so there is nothing private to start: a person's own
 * list is refreshed by a session (node engine/pull.mjs, or engine/refresh.mjs in the owners' repository).
 * Inputs of a public run show on its page, so nothing about a person's search may be one.
 */
import { spawnSync } from 'node:child_process';
import { isEntrypoint, runAsCommand } from '../lib/entrypoint.mjs';
import { GITHUB_OWNER, RUNNER_REPO } from '../lib/paths.mjs';

export const PUBLIC_REPO = RUNNER_REPO;
/** The workflows a person may start (their sources: engine/release/feed-workspace). */
export const PUBLIC_WORKFLOWS = { feed: 'feed.yml', 'verify-feed': 'verify-feed.yml', harvest: 'harvest.yml', 'verify-market': 'verify-market.yml', evidence: 'evidence.yml', 'gap-probe': 'gap-probe.yml', 'career-hosts': 'career-hosts.yml' };

export function buildRequest(argv) {
  const [name, ...rest] = argv;
  if (!Object.hasOwn(PUBLIC_WORKFLOWS, name ?? '')) throw new Error(`unknown workflow "${name}"; the public repository has: ${Object.keys(PUBLIC_WORKFLOWS).join(', ')}. A person's own list is refreshed by a session: node engine/pull.mjs`);
  const inputs = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--set') {
      const [k, ...v] = String(rest[++i] ?? '').split('=');
      if (!k || !v.length) throw new Error('--set needs key=value');
      inputs[k] = v.join('=');
    } else if (a !== '--dry-run') throw new Error(`unexpected argument ${a}`);
  }
  return { repo: PUBLIC_REPO, file: PUBLIC_WORKFLOWS[name], body: { ref: 'main', inputs } };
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

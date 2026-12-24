#!/usr/bin/env node
/**
 * dispatch-public.mjs: start a runner workflow in the PUBLIC runner repository (free minutes) instead of the private one.
 *
 *   node engine/ci/dispatch-public.mjs ci-test --ref <branch>
 *   node engine/ci/dispatch-public.mjs scout|remote-scout|extended-scout [--ref <data branch, default master>] [--set key=value ...]
 *   add --dry-run to print the request without sending it
 *
 * Why: the private repository's Actions allowance ran out on 2026-11-15 and most of it was dispatches of test.yml and the sweeps. The same
 * workflow files run free in the public repository (docs/24), so a session dispatches THERE (CLAUDE.md section 7). The private copies now
 * fail in one step unless `use_private_minutes=true`, so a dispatch sent to the wrong repository costs a minute and says where to go.
 * The dispatch always names the public repository's `main` branch as the workflow ref; `--ref` is the DATA branch the run reads.
 * Dispatch inputs show on a public run page, so a value for `only` or `recrawl` is refused here (dispatch those from the private repo).
 */
import { spawnSync } from 'node:child_process';
import { isEntrypoint, runAsCommand } from '../lib/entrypoint.mjs';
import { GITHUB_OWNER, RUNNER_REPO } from '../lib/paths.mjs';

export const PUBLIC_REPO = RUNNER_REPO;
export const WORKFLOWS = { 'ci-test': 'ci-test.yml', scout: 'scout.yml', 'remote-scout': 'remote-scout.yml', 'extended-scout': 'extended-scout.yml', pulse: 'pulse.yml', 'verify-live': 'verify-live.yml', 'board-sweep': 'board-sweep.yml' };
const PRIVATE_ONLY_INPUTS = new Set(['only', 'recrawl', 'picks', 'company', 'url']);

export function buildRequest(argv) {
  const [name, ...rest] = argv;
  const file = WORKFLOWS[name];
  if (!file) throw new Error(`unknown workflow "${name}"; one of: ${Object.keys(WORKFLOWS).join(', ')}`);
  const inputs = {};
  let ref = null;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--ref') ref = rest[++i];
    else if (a === '--set') {
      const [k, ...v] = String(rest[++i] ?? '').split('=');
      if (!k || !v.length) throw new Error('--set needs key=value');
      if (PRIVATE_ONLY_INPUTS.has(k)) throw new Error(`input "${k}" would be shown on a public run page; dispatch that run from the private repository with use_private_minutes=true`);
      inputs[k] = v.join('=');
    } else if (a !== '--dry-run') throw new Error(`unexpected argument ${a}`);
  }
  if (name === 'ci-test' && !ref) throw new Error('ci-test needs --ref <branch of the private repository>');
  if (ref) inputs.ref = ref;
  else if (name !== 'ci-test') inputs.ref = 'master';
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
  console.log(`dispatched ${req.file} in ${req.repo} (data ref ${req.body.inputs.ref ?? 'n/a'}); watch it with: gh api "repos/${req.repo}/actions/workflows/${req.file}/runs?per_page=1"`);
  return 0;
}
if (isEntrypoint(import.meta.url)) runAsCommand(() => main(process.argv.slice(2)));

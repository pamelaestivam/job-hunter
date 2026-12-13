#!/usr/bin/env node
/**
 * public-repo-guard.mjs: can anyone but the owners change what an owners' PUBLIC repository runs? (docs/33 DR-22)
 *
 *   node engine/ci/public-repo-guard.mjs [--repo owner/name]   read only; exit 1 when a protection is missing
 *
 * A client may PROPOSE a pull request to a shared owners' repository; only the owners' side merges it, which since 2026-12-13 is an
 * owner's Claude session after its review (the owners never merge by hand, CLAUDE.md section 7). GitHub enforces that two ways,
 * and this reads both through public endpoints (it changes nothing; the owners flip the settings):
 *   1. the rules on the default branch: a pull request is required, force pushes and deletion are blocked, so every change reaches
 *      main through a reviewed pull request. No APPROVAL is required (owners' ruling, 2026-12-13):
 *      the reviewing session merges its own pull request and GitHub does not let an author approve it. Clients are kept out by
 *      never being collaborators.
 *   2. no workflow starts on an event a stranger can cause (engine/export-runner-shells.mjs strangerTriggers), because every
 *      workflow there holds a token that reaches the private repository.
 * What it cannot read through this session's proxy: the collaborator list. The owners confirm in the repository's settings that
 * no client is a collaborator, and the report says so every time.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RUNNER_REPO } from '../lib/paths.mjs';
import { strangerTriggers } from '../export-runner-shells.mjs';

const api = (path, accept) => execFileSync('gh', ['api', path, ...(accept ? ['-H', `Accept: ${accept}`] : [])], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

export function judgeRules(rules) {
  const types = new Set((rules ?? []).map(r => r.type));
  const pr = (rules ?? []).find(r => r.type === 'pull_request');
  const missing = [];
  if (!pr) missing.push('require a pull request before merging');
  if (!types.has('non_fast_forward')) missing.push('block force pushes');
  if (!types.has('deletion')) missing.push('restrict deletions');
  return missing;
}

function main(argv) {
  const repo = argv.includes('--repo') ? argv[argv.indexOf('--repo') + 1] : RUNNER_REPO;
  const meta = JSON.parse(api(`repos/${repo}`));
  const branch = meta.default_branch;
  const problems = [];
  if (!meta.private) {
    const missing = judgeRules(JSON.parse(api(`repos/${repo}/rules/branches/${branch}`)));
    for (const m of missing) problems.push(`${branch}: no rule to ${m}`);
  }
  const wfs = JSON.parse(api(`repos/${repo}/contents/.github/workflows`)).filter(f => /\.ya?ml$/.test(f.name));
  for (const f of wfs) {
    const ev = strangerTriggers(api(`repos/${repo}/contents/.github/workflows/${f.name}`, 'application/vnd.github.raw'));
    if (ev.length) problems.push(`${f.name} starts on ${ev.join(', ')}`);
  }
  console.log(`${repo} (${meta.private ? 'private' : 'public'}, default branch ${branch}): ${wfs.length} workflows read, ${problems.length} problem(s)`);
  for (const p of problems) console.log(`  MISSING ${p}`);
  if (problems.some(p => p.startsWith(branch))) console.log(`  To fix: Settings, Rules, Rulesets, New branch ruleset on "${branch}": require a pull request (no required approval), block force pushes, restrict deletions; bypass list: the two owners only.`);
  console.log('  Not readable here: the collaborator list. An owner confirms in Settings, Collaborators that no client has write access.');
  return problems.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main(process.argv.slice(2)));

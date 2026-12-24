#!/usr/bin/env node
/**
 * public-repo-guard.mjs: can anyone but the owners change what an owners' PUBLIC repository runs? (docs/33 DR-22)
 *
 *   node engine/ci/public-repo-guard.mjs [--repo owner/name]   read only; exit 1 when a protection is missing
 *   node engine/ci/public-repo-guard.mjs --access              may somebody outside the owners be given a role on the FEED repository?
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
import { FEED_REPO, RUNNER_REPO } from '../lib/paths.mjs';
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

/**
 * The stored keys a workflow names, apart from the one GitHub makes for the run itself. Write access to a repository is enough to use
 * any key stored in it (a changed workflow on a branch can print it), so a repository that people outside the owners may write to
 * must hold none (owners, 2026-12-24: "You delete the token, so we can give access to that repo to them as well").
 */
export function storedKeys(yaml) {
  const text = String(yaml);
  const names = [];
  // Every expression is read, one inside a comment too: a "#" line in a run block is a shell comment and GitHub still fills it in.
  for (const [, inside] of text.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
    let rest = inside.replace(/\bsecrets\s*(?:\.\s*([A-Za-z_][\w-]*)|\[\s*(['"])([^'"]+)\2\s*\])/gi, (_, a, q, b) => { names.push(a ?? b); return ' '; });
    if (/\bsecrets\b/i.test(rest)) names.push('every stored key');
  }
  const lines = text.split('\n').filter(l => !/^\s*#/.test(l));
  if (lines.some(l => /(?:^|[\s{,])['"]?secrets['"]?\s*:\s*['"]?inherit\b/i.test(l))) names.push('every stored key');
  // "if:" takes an expression without the braces.
  for (const l of lines.filter(x => /^\s*(?:-\s*)?if\s*:/.test(x))) for (const m of l.replace(/\$\{\{[\s\S]*?\}\}/g, '').matchAll(/\bsecrets\s*(?:\.\s*([A-Za-z_][\w-]*)|\[\s*['"]([^'"]+)['"])/gi)) names.push(m[1] ?? m[2]);
  return [...new Set(names.filter(n => n.toUpperCase() !== 'GITHUB_TOKEN'))];
}

/** How many keys are stored in the repository: a number, or null when this session may not read it (the usual case). */
function keysStored(repo) {
  try { return JSON.parse(api(`repos/${repo}/actions/secrets`)).total_count ?? null; } catch { return null; }
}

/** The last line of the --access report. A workflow that names no key is not proof that none is stored: a changed one on a branch could use it. */
export function accessVerdict(repo, problems, stored) {
  if (problems || stored) return `NOT YET: nobody outside the owners gets a role on ${repo} while ${problems ? 'a line above says TO FIX' : `${stored} key(s) are still stored there`}.`;
  if (stored === null) return `NOT CONFIRMED: ${repo} names no stored key and its main branch is protected, but this session cannot see whether keys are still stored. READY once an owner has opened Settings, Secrets and variables, Actions and the list is empty.`;
  return `READY: ${repo} names no stored key, stores none, and its main branch is protected.`;
}

function main(argv) {
  const access = argv.includes('--access');
  const repo = argv.includes('--repo') ? argv[argv.indexOf('--repo') + 1] : access ? FEED_REPO : RUNNER_REPO;
  const meta = JSON.parse(api(`repos/${repo}`));
  const branch = meta.default_branch;
  const problems = [];
  if (!meta.private) {
    const missing = judgeRules(JSON.parse(api(`repos/${repo}/rules/branches/${branch}`)));
    for (const m of missing) problems.push(`${branch}: no rule to ${m}`);
  }
  const wfs = JSON.parse(api(`repos/${repo}/contents/.github/workflows`)).filter(f => /\.ya?ml$/.test(f.name));
  for (const f of wfs) {
    const text = api(`repos/${repo}/contents/.github/workflows/${f.name}`, 'application/vnd.github.raw');
    const ev = strangerTriggers(text);
    if (ev.length) problems.push(`${f.name} starts on ${ev.join(', ')}`);
    const keys = access ? storedKeys(text) : [];
    if (keys.length) problems.push(`${f.name} uses a stored key (${keys.join(', ')})`);
  }
  console.log(`${repo} (${meta.private ? 'private' : 'public'}, default branch ${branch}): ${wfs.length} workflows read, ${problems.length} problem(s)`);
  for (const p of problems) console.log(`  TO FIX  ${p}`);
  if (problems.some(p => p.startsWith(branch))) console.log(`  To fix: Settings, Rules, Rulesets, New branch ruleset on "${branch}": require a pull request (no required approval), block force pushes, restrict deletions; bypass list: the two owners only.`);
  if (access) {
    const stored = keysStored(repo);
    console.log(`  ${accessVerdict(repo, problems.length, stored)}`);
    return problems.length || stored !== 0 ? 1 : 0;
  }
  console.log('  Not readable here: the collaborator list. An owner confirms in Settings, Collaborators that no client has write access.');
  return problems.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main(process.argv.slice(2)));

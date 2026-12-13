/**
 * ancestry.mjs: "does the run's commit CONTAIN the fix?", asked of the local clone only (WP-0.5).
 *
 * CLAUDE.md section 7: a runner resolves its ref when the job STARTS, so the commit a run lands on
 * is not the commit it READ, and two wrong conclusions on 2026-08-19 came from runs that never
 * contained the fix. A `fix` closure therefore cites the fix commit AND the commit the proving run
 * read, and this checks that the first is an ancestor of the second.
 *
 * It asks git locally and never over the network. A shallow clone (the cloud sessions' default)
 * cannot answer a negative: "not an ancestor" in a clone that has cut off the history is
 * indistinguishable from "not in the history we kept". So:
 *
 *   - a positive answer is trusted in any clone (the ancestry was found);
 *   - a negative or a missing commit in a FULL clone is a refusal;
 *   - a negative or a missing commit in a SHALLOW clone DEGRADES: the closure is accepted, marked
 *     `unverified_shallow`, and the message says exactly how to verify it later
 *     (`git fetch --unshallow`, then `node engine/debt.mjs --verify-closure <id>`).
 *
 * Silent acceptance would be the defect this exists to stop, so a degrade is a loud status on the
 * closure itself, not just a line in the terminal.
 */

import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function git(repoDir, args) {
  try {
    return { ok: true, out: execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() };
  } catch (e) {
    return { ok: false, code: e.status ?? null, out: String(e.stderr ?? e.message ?? '').trim() };
  }
}

/**
 * @returns {{ status: 'verified'|'unverified_shallow'|'refused', fix: string, run: string, problems: string[], note: string|null }}
 */
export function checkAncestry(fix, run, { repoDir = REPO } = {}) {
  const shallowQ = git(repoDir, ['rev-parse', '--is-shallow-repository']);
  if (!shallowQ.ok) {
    return {
      status: 'refused', fix, run, note: null,
      problems: [`cannot check ancestry: git did not answer in ${repoDir} (${shallowQ.out.slice(0, 120) || 'not a repository'}). `
        + 'Run this from a clone of the repository.'],
    };
  }
  const shallow = shallowQ.out === 'true';
  const resolved = {};
  const missing = [];
  for (const [label, sha] of [['fix', fix], ['run', run]]) {
    const r = git(repoDir, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]);
    if (r.ok && r.out) resolved[label] = r.out; else missing.push(`--${label}-commit ${sha}`);
  }
  const degrade = why => ({
    status: 'unverified_shallow', fix: resolved.fix ?? fix, run: resolved.run ?? run, problems: [],
    note: `${why} This clone is shallow, so ancestry cannot be disproved here and the closure is recorded as `
      + 'UNVERIFIED. Run `git fetch --unshallow`, then `node engine/debt.mjs --verify-closure <id>` to settle it.',
  });
  if (missing.length) {
    if (shallow) return degrade(`${missing.join(' and ')} not found in the local history.`);
    return {
      status: 'refused', fix, run, note: null,
      problems: [`${missing.join(' and ')} is not a commit in this repository, so it cannot prove anything. `
        + 'Check the sha (git log --oneline) and that the branch carrying it has been fetched.'],
    };
  }
  const anc = git(repoDir, ['merge-base', '--is-ancestor', resolved.fix, resolved.run]);
  if (anc.ok) return { status: 'verified', fix: resolved.fix, run: resolved.run, problems: [], note: null };
  if (anc.code === 1) {
    if (shallow) return degrade(`fix ${fix} was not found beneath run ${run} in the local history.`);
    return {
      status: 'refused', fix: resolved.fix, run: resolved.run, note: null,
      problems: [`the fix commit ${fix} is NOT an ancestor of the run commit ${run}: that run did not contain the fix, `
        + 'so it cannot be evidence the fix works. Cite a run whose produced_by_commit descends from the fix '
        + '(a runner resolves its ref when the job starts, so the commit it lands on is not the commit it read).'],
    };
  }
  return {
    status: 'refused', fix, run, note: null,
    problems: [`git merge-base --is-ancestor failed unexpectedly (${anc.out.slice(0, 160)})`],
  };
}

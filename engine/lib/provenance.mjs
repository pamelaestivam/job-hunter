/**
 * provenance.mjs, stamp WHICH ruleset produced a score.
 *
 * Why this exists (TECH-DEBT: `branch-scout-runs-bake-experimental-scoring-into-the-corpus`):
 * scout runs on a push to any `claude/**` branch, deliberately, so the search can be
 * exercised before merge. The side effect is that the run scores the corpus with whatever
 * profile is on that branch at that moment, and commits it. On 2026-08-15 a retracted
 * `level.leadership_titles` change left every Adobe Principal req scored 12 points low in
 * the committed corpus, and the only reason it was caught is that a merge reviewer asked
 * why two roles had moved upward.
 *
 * The danger was never permanence, the next run rescores from scratch. The danger is that
 * **the window is invisible**: nothing in the data says "these scores came from an
 * experiment". A reader cannot tell a corpus scored by master's ruleset from one scored by
 * a branch's.
 *
 * So every write of jobs.json now carries the git identity of the three inputs that decide
 * a score: the profile, the registry, and the scoring engine itself. Cheap, and it turns
 * "why did this move?" from an investigation into a diff of two SHAs.
 */

import { execFileSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENGINE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = join(ENGINE_DIR, '..');

/**
 * Last commit that touched a path, plus whether the working tree is dirty for it.
 *
 * `dirty` matters more than the SHA on a branch run: a scout fired by a push has a clean
 * tree, but a scout run by hand mid-edit does not, and its scores correspond to no commit
 * at all. Saying so is the whole point.
 */
function gitFacts(path) {
  try {
    const rel = relative(REPO_ROOT, path) || '.';
    const sha = execFileSync('git', ['log', '-1', '--format=%H', '--', rel], {
      cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const status = execFileSync('git', ['status', '--porcelain', '--', rel], {
      cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return { sha: sha || null, dirty: status.length > 0 };
  } catch {
    // Not a git checkout, or git is unavailable. A missing stamp is honest; a fabricated
    // one would be worse than none, because the whole value here is being able to trust it.
    return { sha: null, dirty: null };
  }
}

function branchName() {
  try {
    const b = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return b === 'HEAD' ? null : b;
  } catch {
    return null;
  }
}

/**
 * The provenance block written into jobs.json.
 *
 * @param {string} profileId  which profile scored this corpus
 * @returns {object}
 */
export function provenance(profileId) {
  const branch = branchName();
  const profile = gitFacts(join(ENGINE_DIR, 'profile', `${profileId}.json`));
  const registry = gitFacts(join(ENGINE_DIR, 'registry', 'companies.json'));
  const scorer = gitFacts(join(ENGINE_DIR, 'lib', 'score.mjs'));

  // A run is "experimental" when it was not produced from the default branch, or when any
  // scoring input had uncommitted edits. Both mean: do not compare these scores with
  // yesterday's without checking why.
  const experimental = Boolean(
    (branch && branch !== 'master' && branch !== 'main')
    || profile.dirty || registry.dirty || scorer.dirty
  );

  return {
    branch,
    experimental,
    profile_sha: profile.sha,
    registry_sha: registry.sha,
    scorer_sha: scorer.sha,
    dirty: {
      profile: profile.dirty,
      registry: registry.dirty,
      scorer: scorer.dirty,
    },
    ...(experimental
      ? {
        note: 'Scored off the default branch or with uncommitted scoring inputs. These scores '
          + 'may reflect a rule that is not (or is no longer) in master. Compare the SHAs above '
          + 'before treating a score movement as a market movement.',
      }
      : {}),
  };
}

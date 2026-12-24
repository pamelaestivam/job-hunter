/**
 * workspace-git.mjs: is any of this client's work sitting somewhere the next session will not see?
 *
 * Every cloud session works on a branch of its own. When it ends without merging, the answers a person gave are on that branch and the
 * next session opens the main copy without them: the person is asked everything again. Nothing named that until 2026-12-24, and it is
 * the worst thing that can happen to somebody on their first day.
 *
 * Read-only except for `git fetch`. Every call has a time limit, and a check that could not run says so instead of saying "all saved".
 */
import { execFileSync } from 'node:child_process';

export const git = (root, args, { timeout = 15000 } = {}) => execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).replace(/\s+$/, '');   // never the start: a status line begins with a space, and losing it cuts the first letter off the path
const attempt = fn => { try { return fn(); } catch { return null; } };

/** Every path git calls changed, exactly as it is spelled (accents and spaces included). A rename is its new name. */
export function changedPaths(root) {
  const parts = git(root, ['status', '--porcelain', '-uall', '-z']).split('\0');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].length < 4) continue;
    out.push(parts[i].slice(3));
    if (/^[RC]|^.[RC]/.test(parts[i])) i++;   // the old name follows as its own part
  }
  return out;
}
const list = (root, args) => git(root, args).split('\0').filter(Boolean);
export const conflictedPaths = root => list(root, ['diff', '--name-only', '--diff-filter=U', '-z']);

/** Everything origin has, with the whole history: a copy cut short cannot tell what two branches have in common. */
export function refreshOrigin(root, { timeout = 120000 } = {}) {
  const shallow = git(root, ['rev-parse', '--is-shallow-repository']) === 'true';
  git(root, ['fetch', '--quiet', ...(shallow ? ['--unshallow'] : []), 'origin', '+refs/heads/*:refs/remotes/origin/*'], { timeout });
}

export const currentBranch = root => attempt(() => git(root, ['rev-parse', '--abbrev-ref', 'HEAD']));

/** The branch everything has to reach: what origin calls its head, else main, else master. */
export function mainBranch(root) {
  const head = attempt(() => git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']));
  if (head) return head.replace(/^origin\//, '');
  for (const b of ['main', 'master']) if (attempt(() => git(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${b}`]))) return b;
  const remote = attempt(() => git(root, ['ls-remote', '--symref', 'origin', 'HEAD']));
  return remote?.match(/refs\/heads\/(\S+)\s+HEAD/)?.[1] ?? 'main';
}

/** Files a branch changed whose content is not in the main copy: a merged branch, squashed or not, has none. */
export function unmergedFiles(root, branchRef, mainRef) {
  const base = attempt(() => git(root, ['merge-base', branchRef, mainRef]));
  const names = list(root, ['diff', '--name-only', '--no-renames', '-z', base ?? mainRef, branchRef]);
  const blob = (ref, f) => attempt(() => git(root, ['rev-parse', '--verify', '--quiet', `${ref}:${f}`]));
  return names.filter(f => {
    const theirs = blob(branchRef, f);
    if (theirs === blob(mainRef, f)) return false;
    // The main copy moved on after the merge: the branch's version is in its history, so nothing is lost.
    return !(theirs && base && attempt(() => git(root, ['log', '--format=%H', `--find-object=${theirs}`, '-n', '1', `${base}..${mainRef}`])));
  });
}

/**
 * { checked, main, branches: [{ branch, files, at }], local: [paths not committed] }. `checked: false` with a reason when origin could
 * not be asked: never read as "nothing is unsaved".
 */
export function unsavedWork(root, { refresh = true, timeout = 20000 } = {}) {
  const here = currentBranch(root);
  if (!here) return { checked: false, why: 'this folder is not a git copy', main: null, branches: [], local: [] };
  const local = attempt(() => changedPaths(root)) ?? [];
  let why = null;
  if (refresh) {
    try { refreshOrigin(root, { timeout }); } catch (e) { why = `the saved copies could not be read (${String(e.stderr || e.message).trim().split('\n').at(-1).slice(0, 120)})`; }
  }
  const main = mainBranch(root);
  const refs = (attempt(() => git(root, ['for-each-ref', '--format=%(refname:short) %(committerdate:iso-strict)', 'refs/remotes/origin'])) ?? '').split('\n').filter(Boolean)
    .map(l => l.split(' ')).filter(([r]) => r !== 'origin' && r !== 'origin/HEAD' && r !== `origin/${main}`);
  const branches = [];
  for (const [ref, at] of refs) {
    const files = attempt(() => unmergedFiles(root, ref, `origin/${main}`));
    if (files === null) { why ??= `${ref} could not be compared`; continue; }
    if (files.length) branches.push({ branch: ref.replace(/^origin\//, ''), files, at });
  }
  return { checked: why === null, why, main, here, branches: branches.sort((a, b) => String(b.at).localeCompare(String(a.at))), local };
}

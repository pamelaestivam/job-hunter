#!/usr/bin/env node
/**
 * save.mjs: save everything in this workspace to the main copy, so the next session has it. One command, no git knowledge needed.
 *
 *   node engine/save.mjs "<what changed, in a few words>"
 *   node engine/save.mjs --check          is anything from an earlier session missing from the main copy? changes nothing
 *   node engine/save.mjs --bring <branch>  take that work into this copy
 *   node engine/save.mjs --leave <branch>  the person does not want that work: record it as dealt with, so it is not named again
 *
 * In order: check the files (every changed JSON file parses, nothing private or built is included, no toolkit file was edited), commit,
 * push this branch, take in what other sessions put in the main copy meanwhile, then merge into the main branch through a pull request, so
 * the history says what each session did. Two sessions that touched the same thing are joined by engine/lib/workspace-merge.mjs; only
 * words that both changed are left for the session to read, and the next save finishes that. When a step cannot run, it stops there and
 * says what is safe and what is not: "saved on this branch, not yet in the main copy" is a state a person must hear, never a silence. It
 * never force-pushes and never rewrites history.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { changedPaths, currentBranch, git, mainBranch, refreshOrigin, unsavedWork } from './lib/workspace-git.mjs';
import { hasMarkers, mergeOpen, takeIn } from './lib/workspace-merge.mjs';
import { PRIVATE_REPO, ROOT } from './lib/paths.mjs';
import { isOwnersRepo } from './lib/routes.mjs';
import { writeFileAtomicSync } from './lib/atomic-write.mjs';
import { countEmDashes } from './lib/house-style.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';

const MAX_BYTES = 20 * 1024 * 1024;
const NEVER = [
  [/^data\/(?:[a-z]+\/)?feed\//, 'the downloaded feed; it is fetched again when needed'],
  [/(?:^|\/)answers\.local\.json$/, 'private answers kept out of git'],
  [/(?:^|\/)\.env(?:\.|$)|\.(?:token|secret|pem|key)$/, 'it looks like a password or a key'],
  [/^applications\/.*\.(?:docx|pdf|png)$/, 'a built file; the delivered resume is in Drive'],
];
const WORDS = /\.(?:md|json|csv|txt)$/;
const READ_BYTES = 4 * 1024 * 1024;
const PRIVATE_ANSWERS = 'engine/kit/answers.local.json';
const SECRET = /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|sk-[A-Za-z0-9_-]{30,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;

/** What is wrong with a set of changed files. `read(f)` returns text or null (deleted). Pure apart from the reader it is given. */
export function fileProblems(files, { read, size = () => 0, shipped = new Map() } = {}) {
  const bad = [];
  const fix = [];
  for (const f of files) {
    const no = NEVER.find(([re]) => re.test(f));
    if (no) { bad.push(`${f}: ${no[1]}`); continue; }
    if (size(f) > MAX_BYTES) { bad.push(`${f}: too large to keep here`); continue; }
    // Every file is looked at for a key, whatever it is called; only a very large one that is not words is passed over.
    if (!WORDS.test(f) && !shipped.has(f) && size(f) > READ_BYTES) continue;
    const text = read(f);
    if (text === null) { if (shipped.has(f)) bad.push(`${f}: a toolkit file was deleted`); continue; }
    if (SECRET.test(text)) { bad.push(`${f}: it holds something that looks like a password or a key`); continue; }
    if (shipped.has(f)) {
      if (createHash('sha256').update(text).digest('hex') !== shipped.get(f)) bad.push(`${f}: a toolkit file was edited; the next update would overwrite it. Put the change in CLAUDE.md or a setting (node engine/customize.mjs)`);
      continue;
    }
    if (!WORDS.test(f)) continue;
    if (hasMarkers(text)) { bad.push(`${f}: two versions of the same lines are still in it. Keep what each one adds and delete the lines starting with <<<<<<<, ======= and >>>>>>>`); continue; }
    if (/\.json$/.test(f)) { try { JSON.parse(text); } catch (e) { bad.push(`${f}: not valid (${e.message})`); continue; } }
    if (countEmDashes(text)) fix.push(f);
  }
  return { bad, fix };
}

const shippedFiles = () => {
  const f = join(ROOT, 'engine/release/RELEASE.json');
  if (!existsSync(f)) return new Map();
  return new Map(JSON.parse(readFileSync(f, 'utf8')).files.filter(x => x.kind !== 'starter').map(x => [x.path, x.sha256]));
};
const g = (args, o) => git(ROOT, args, o);
const said = e => String(e.stderr || e.message);
/** The line that says why, not git's advice after it. */
const why = e => { const l = said(e).trim().split('\n').filter(x => x.trim() && !/^hint:/.test(x)); return (l.find(x => /^\s*!|^fatal:|\(HTTP \d+\)|^remote: .*(?:denied|error)/i.test(x)) ?? l.at(-1) ?? 'no reason given').trim().slice(0, 200); };
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function retry(fn, tries = 4) {
  for (let i = 0; ; i++) { try { return fn(); } catch (e) { if (i + 1 >= tries || /rejected|denied|403|protected/i.test(said(e))) throw e; pause(2000 * 2 ** i); } }
}
const api = (args, input) => JSON.parse(execFileSync('gh', ['api', ...args], { cwd: ROOT, encoding: 'utf8', timeout: 60000, input, stdio: ['pipe', 'pipe', 'pipe'] }) || '{}');

/** Merge this branch into main through a pull request. Returns the merge commit; throws with the reason. */
export function mergeToMain(branch, main, title, body = 'Saved by engine/save.mjs.') {
  const repo = PRIVATE_REPO;
  const owner = repo.split('/')[0];
  const open = api([`repos/${repo}/pulls?state=open&head=${owner}:${encodeURIComponent(branch)}&base=${encodeURIComponent(main)}`]);
  const pr = open[0] ?? api(['-X', 'POST', `repos/${repo}/pulls`, '--input', '-'], JSON.stringify({ title, head: branch, base: main, body }));
  // GitHub works out whether a new pull request can merge a moment after it opens; a merge asked for too soon is refused.
  return retry(() => api(['-X', 'PUT', `repos/${repo}/pulls/${pr.number}/merge`, '-f', 'merge_method=merge']).sha);
}

function check() {
  const w = unsavedWork(ROOT);
  const others = w.branches.filter(b => b.branch !== w.here);
  const mine = w.branches.find(b => b.branch === w.here);
  if (!w.checked) console.log(`Could not check everything: ${w.why}.`);
  if (w.local.length) console.log(`Not saved yet, in this session: ${w.local.length} file(s): ${w.local.slice(0, 6).join(', ')}`);
  if (mine) console.log(`On this branch and not in the main copy yet: ${mine.files.length} file(s).`);
  for (const b of others) console.log(`From an earlier session and missing from the main copy: ${b.branch}, ${b.files.length} file(s), last saved ${String(b.at).slice(0, 10)}: ${b.files.slice(0, 4).join(', ')}\n  bring it in: node engine/save.mjs --bring ${quoted(b.branch)}`);
  if (existsSync(join(ROOT, PRIVATE_ANSWERS))) console.log(`${PRIVATE_ANSWERS} is never saved, on purpose: it goes when this session closes.`);
  if (w.checked && !w.local.length && !w.branches.length) console.log('Everything is saved in the main copy.');
  return w.checked ? 0 : 1;
}
const quoted = b => (/^[\w./-]+$/.test(b) ? b : `'${b.replaceAll("'", "'\\''")}'`);

/** Say what a merge left for the session to read. Used by --bring and by save, so the way out is always the same. */
function tellOpen(files, again, command = 'node engine/save.mjs') {
  console.error(`Two sessions changed the same lines in ${files.length} file(s): ${files.join(', ')}.\nNothing is lost: both versions are in each file, between lines starting with <<<<<<< and >>>>>>>. Read them, keep what each one adds (ask the person when they disagree), delete those marker lines, then run: ${command} "${again}"`);
  return 1;
}

function bring(branch, leave) {
  const flag = leave ? '--leave' : '--bring';
  let known = Boolean(branch) && !branch.startsWith('-');
  if (known) try { g(['check-ref-format', `refs/heads/${branch}`]); } catch { known = false; }
  if (!known) { console.error(`usage: node engine/save.mjs ${flag} <branch>`); return 2; }
  if (changedPaths(ROOT).length || mergeOpen(ROOT)) { console.error('Save this session first (node engine/save.mjs "<what changed>"), then come back to the other work.'); return 1; }
  refreshOrigin(ROOT);
  const ref = `refs/remotes/origin/${branch}`;
  try { g(['rev-parse', '--verify', '--quiet', ref]); } catch { console.error(`There is no saved branch called ${branch}. The names: node engine/save.mjs --check`); return 1; }
  if (leave) {
    g(['merge', '--quiet', '-s', 'ours', '--no-ff', '-m', `Left out on purpose: ${branch}`, ref]);
    console.log(`Nothing from ${branch} was taken, and it will not be named again. It still exists if they change their mind. Now: node engine/save.mjs "Left out ${branch}"`);
    return 0;
  }
  const r = takeIn(ROOT, ref, `Work from an earlier session: ${branch}`);
  for (const n of r.notes ?? []) console.log(`  ${n}`);
  if (r.open) return tellOpen(r.open, 'Work from an earlier session');
  if (!r.ok) { console.error(`Not brought in: ${r.why}. This copy is as it was.`); return 1; }
  console.log(`Brought in ${branch}. Look at it, then: node engine/save.mjs "Work from an earlier session"`);
  return 0;
}

/**
 * Everything after the commit: push this branch, take in what other sessions put in the main copy meanwhile, merge through a pull request, and
 * look that the main copy really holds it. `command` is what a person or session runs to finish when it stops half way. Used by save and refresh.
 */
export function landBranch({ root = ROOT, branch, mainName, message, body, command = 'node engine/save.mjs', merge = mergeToMain }) {
  const g = (args, o) => git(root, args, o);
  const push = () => retry(() => g(['push', '--quiet', '-u', 'origin', branch], { timeout: 120000 }));
  const joined = (ref, what) => {
    const r = takeIn(root, ref, what);
    for (const n of r.notes ?? []) console.log(`  ${n}`);
    return r;
  };
  try {
    try { push(); } catch (e) {
      if (!/fetch first|non-fast-forward/i.test(said(e))) throw e;
      // Another session saved on this same branch since: take its work in, then push both.
      refreshOrigin(root);
      const r = joined(`refs/remotes/origin/${branch}`, 'Work saved on this branch by another session');
      if (r.open) return tellOpen(r.open, message, command);
      if (!r.ok) throw new Error(r.why);
      push();
    }
  } catch (e) {
    console.error(`Kept in this session only: the push failed (${why(e)}). It is lost when the session closes, so solve this before stopping.`);
    return 1;
  }
  if (branch === mainName) { console.log('Saved in the main copy.'); return 0; }
  const notYet = reason => { console.error(`Saved on the branch ${branch}, and NOT yet in the main copy (${reason}). Run this again before stopping; until it says "Saved in the main copy" the next session will not see this work, though it will name the branch.`); return 1; };
  try { refreshOrigin(root); } catch (e) { return notYet(why(e)); }
  if (!Number(g(['rev-list', '--count', `origin/${mainName}..HEAD`]))) { console.log('Saved: the main copy already has everything.'); return 0; }
  if (Number(g(['rev-list', '--count', `HEAD..origin/${mainName}`]))) {
    const r = joined(`refs/remotes/origin/${mainName}`, 'What other sessions saved meanwhile');
    if (r.open) { console.error(`Your work is safe on the branch ${branch}, and not in the main copy yet.`); return tellOpen(r.open, message, command); }
    if (!r.ok) return notYet(r.why);
    try { push(); } catch (e) { return notYet(why(e)); }
  }
  try { merge(branch, mainName, message, body); } catch (e) { return notYet(why(e)); }
  g(['fetch', '--quiet', 'origin', `+refs/heads/${mainName}:refs/remotes/origin/${mainName}`], { timeout: 60000 });
  if (Number(g(['rev-list', '--count', `origin/${mainName}..HEAD`]))) { console.error(`The merge was accepted but ${mainName} does not hold this work yet. Run this again.`); return 1; }
  console.log('Saved in the main copy.');
  return 0;
}

export async function main(argv = process.argv.slice(2)) {
  if (isOwnersRepo()) { console.error("This is the owners' repository: it merges through its own review (CLAUDE.md section 7), not through this command. For the refreshed job lists: node engine/refresh.mjs"); return 2; }
  if (argv.includes('--check')) return check();
  for (const f of ['--bring', '--leave']) if (argv.includes(f)) return bring(argv[argv.indexOf(f) + 1], f === '--leave');
  const message = argv.filter(a => !a.startsWith('--')).join(' ').trim();
  if (!message) { console.error('usage: node engine/save.mjs "<what changed, in a few words>"'); return 2; }

  const branch = currentBranch(ROOT);
  const mainName = mainBranch(ROOT);
  if (!branch || branch === 'HEAD') { console.error('This copy is not on a branch, so nothing can be saved from it yet: git checkout -b claude/save-<date>, then run this again.'); return 1; }
  // What is not committed, and what this branch holds that the main copy does not (work brought in, or committed by hand).
  let ahead = [];
  try { ahead = g(['diff', '--name-only', '--no-renames', '-z', `origin/${mainName}...HEAD`]).split('\0').filter(Boolean); } catch { /* the main copy is not here yet */ }
  const loose = changedPaths(ROOT);
  const read = f => (existsSync(join(ROOT, f)) ? readFileSync(join(ROOT, f), 'utf8') : null);
  const p = fileProblems([...new Set([...loose, ...ahead])], { read, size: f => (existsSync(join(ROOT, f)) ? statSync(join(ROOT, f)).size : 0), shipped: shippedFiles() });
  if (p.bad.length) { console.error(`Nothing was saved. Fix ${p.bad.length === 1 ? 'this' : 'these'} first:\n${p.bad.map(x => `  - ${x}`).join('\n')}`); return 1; }
  for (const f of p.fix) writeFileAtomicSync(join(ROOT, f), read(f));   // the writer turns the forbidden dash into a hyphen

  const changed = changedPaths(ROOT);
  if (changed.length || mergeOpen(ROOT)) {
    g(['add', '-A']);
    g(['commit', '--quiet', '-m', message]);
    console.log(`Kept ${changed.length} changed file(s): ${message}`);
  } else console.log('No new changes in this session.');

  return landBranch({ branch, mainName, message });
}

if (isEntrypoint(import.meta.url)) runAsCommand(main);

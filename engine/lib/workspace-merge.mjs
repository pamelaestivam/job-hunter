/**
 * workspace-merge.mjs: join two sessions' work without asking a person to read two 12 MB files side by side.
 *
 * Three kinds of file, three rules, and each one is here:
 *   the list and what is built from it (data/)   engine/merge-data.mjs settles it: the ledger is joined, the rest comes from the newer list
 *   records (JSON a person or a session wrote)   joined entry by entry against the version both started from, so two applications logged
 *                                                in two sessions are both kept; a value both changed to something different is a real question
 *   words (notes, answers)                       git joins them; where both changed the same lines the merge is left OPEN with both versions
 *                                                in the file, and the next save finishes it once the marker lines are gone
 *
 * Nothing is ever chosen silently: every record settled by "the later one" is named in the result.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { changedPaths, conflictedPaths, git } from './workspace-git.mjs';
import { writeFileAtomicSync } from './atomic-write.mjs';
import { dataFileFor } from './loaders.mjs';

/** Files under data/ that a person's own work is in. Everything else there is built from the feed. */
const RECORD = /^data\/(?:pipeline|decisions|practice|interview[\w-]*|liveness)\.json$|^data\/inbox\/.*\.json$/;
/** What engine/merge-data.mjs settles. */
const LIST = /^data\/(?:jobs|seen|health|box-inventory|read-log|kpi|net-cooldowns)\.json$|^data\/digest\//;
const ATTRIBUTES = 'data/** -merge';

const isObject = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const stamp = x => (isObject(x) ? String(x.updated_at ?? x.at ?? x.checked_at ?? x.generated_at ?? '') : '');

/**
 * Join two versions of a JSON value against the one both started from. Entries added by either side stay, an entry one side removed and the
 * other left alone goes, and a value both changed differently is taken from the later entry and listed in `questions`.
 */
export function joinJson(base, ours, theirs, { at = '', later = 'ours', questions = [] } = {}) {
  const done = value => ({ value, questions });
  if (same(ours, theirs) || same(theirs, base)) return done(ours);
  if (same(ours, base)) return done(theirs);
  if (isObject(ours) && isObject(theirs)) {
    const b = isObject(base) ? base : {};
    const [so, st] = [stamp(ours), stamp(theirs)];
    const now = so === st ? later : st > so ? 'theirs' : 'ours';
    const out = {};
    for (const k of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
      const [o, t, was] = [k in ours, k in theirs, k in b];
      if (o && t) out[k] = joinJson(b[k], ours[k], theirs[k], { at: at ? `${at}.${k}` : k, later: now, questions }).value;
      else if (!was || !same(o ? ours[k] : theirs[k], b[k])) out[k] = o ? ours[k] : theirs[k];   // added, or changed on the side that kept it
    }
    return done(out);
  }
  if (Array.isArray(ours) && Array.isArray(theirs)) {
    const b = Array.isArray(base) ? base : [];
    // A list of named things (employers, tracks) is joined by name: two edits of one entry are one entry, never two.
    const id = ['id', 'key', 'name'].find(k => [ours, theirs, b].every(l => l.every(x => isObject(x) && typeof x[k] === 'string') && new Set(l.map(x => x[k])).size === l.length));
    if (id && ours.length && theirs.length) {
      const map = l => Object.fromEntries(l.map(x => [x[id], x]));
      return done(Object.values(joinJson(map(b), map(ours), map(theirs), { at, later, questions }).value));
    }
    const has = (arr, x) => arr.some(y => same(x, y));
    const joined = [...ours.filter(x => !has(b, x) || has(theirs, x)), ...theirs.filter(x => !has(b, x) && !has(ours, x))];
    return done(joined.length && joined.every(x => isObject(x) && x.at) ? joined.sort((x, y) => String(x.at).localeCompare(String(y.at))) : joined);
  }
  if (!/(?:^|\.)(?:updated_at|generated_at|at)$/.test(at)) questions.push(at || 'the whole file');
  return done(later === 'theirs' ? theirs : ours);
}

const stage = (root, n, f) => { try { return git(root, ['show', `:${n}:${f}`]); } catch { return null; } };
const parse = s => { try { return s === null ? undefined : JSON.parse(s); } catch { return null; } };
const listDate = (root, n, dir) => { const f = dataFileFor('jobs', dir); const raw = stage(root, n, f) ?? stage(root, 0, f); return parse(raw)?.generated_at ?? ''; };

/** Marker lines a merge left in a file. A file that only talks about them (one kind of marker) is not one. */
export const hasMarkers = text => /^<{7} /m.test(text) && /^>{7} /m.test(text);
export const mergeOpen = root => existsSync(resolve(root, git(root, ['rev-parse', '--git-path', 'MERGE_HEAD'])));

/**
 * Merge `ref` into this copy. { ok: true, notes } when it is finished, { ok: false, open: [files] } when a person's words need reading and
 * the merge is waiting, { ok: false, why } when it could not be done and this copy is as it was.
 */
export function takeIn(root, ref, message) {
  // Said to this copy of git only: a file under data/ that both sides changed is handed over whole, never joined line by line.
  const attributes = resolve(root, git(root, ['rev-parse', '--git-path', 'info/attributes']));
  const had = existsSync(attributes) ? readFileSync(attributes, 'utf8') : '';
  if (!had.split('\n').includes(ATTRIBUTES)) { mkdirSync(dirname(attributes), { recursive: true }); writeFileAtomicSync(attributes, `${had}${had && !had.endsWith('\n') ? '\n' : ''}${ATTRIBUTES}\n`); }
  const clean = changedPaths(root).length === 0;
  const undo = why => {
    try { git(root, ['merge', '--abort']); } catch { /* nothing to undo */ }
    if (clean) git(root, ['clean', '-fdq', '--', 'data']);   // what joining the lists wrote; there was nothing uncommitted before it
    return { ok: false, why };
  };
  let failure = null;
  try { git(root, ['merge', '--no-edit', '-m', message, ref], { timeout: 120000 }); } catch (e) { failure = String(e.stderr || e.stdout || e.message).trim().split('\n').filter(l => !/^hint:/.test(l)).at(-1); }
  if (failure === null) return { ok: true, notes: [] };
  const files = conflictedPaths(root);
  if (!files.length) return undo(failure);

  try { return settle(root, files, message); } catch (e) { return undo(String(e.stderr || e.message).trim().split('\n').at(-1)); }   // never left half joined
}

function settle(root, files, message) {
  const notes = [];
  const put = f => git(root, ['add', '-A', '--', f]);
  for (const f of files.filter(x => x.endsWith('.json') && (RECORD.test(x) || !x.startsWith('data/')))) {
    const [b, o, t] = [1, 2, 3].map(n => parse(stage(root, n, f)));
    if (o == null || t == null) continue;
    const { value, questions } = joinJson(b ?? undefined, o, t);
    if (questions.length && !RECORD.test(f)) continue;   // two different answers to one setting: a person decides
    writeFileAtomicSync(join(root, f), JSON.stringify(value, null, 2) + '\n');
    put(f);
    notes.push(`${f}: both sessions' entries kept${questions.length ? `; changed in both, so the later one stands: ${questions.slice(0, 5).join(', ')}` : ''}`);
  }
  if (files.some(f => LIST.test(f))) {
    let joined = true;
    try { execFileSync(process.execPath, [join(root, 'engine/merge-data.mjs')], { cwd: root, encoding: 'utf8', timeout: 180000, stdio: ['ignore', 'pipe', 'pipe'] }); } catch { joined = false; }
    if (!joined) {
      // The two do not fit together (one was damaged, or came from an older version). The list is fetched again every day, so the newer one is
      // taken whole, every file of it from the same side: better than stopping a person over files they never read.
      const ref = listDate(root, 3, 'data') > listDate(root, 2, 'data') ? 'MERGE_HEAD' : 'HEAD';
      const there = git(root, ['ls-tree', '-r', '--name-only', '-z', ref, 'data']).split('\0').filter(f => LIST.test(f));
      for (const f of git(root, ['ls-files', '-z', '-c', '-o', '--exclude-standard', 'data']).split('\0').filter(f => LIST.test(f) && !there.includes(f))) rmSync(join(root, f), { force: true });
      if (there.length) git(root, ['checkout', ref, '--', ...there]);
    }
    git(root, ['add', '-A', '--', 'data', ...conflictedPaths(root).filter(f => !LIST.test(f)).map(f => `:!${f}`)]);
    notes.push(joined ? 'the list of roles: the newer one, with everything either had seen before' : 'the list of roles: the newer one, whole, because the two could not be joined');
  }
  for (const f of conflictedPaths(root).filter(x => x.startsWith('data/') && !RECORD.test(x))) {
    const dir = f.match(/^data\/(?:remote|extended)(?=\/)/)?.[0] ?? 'data';
    const side = listDate(root, 3, dir) > listDate(root, 2, dir) ? 'theirs' : 'ours';
    try { git(root, ['checkout', `--${side}`, '--', f]); } catch { git(root, ['rm', '-q', '--cached', '--', f]); }
    put(f);
    notes.push(`${f}: from the newer list`);
  }
  const open = conflictedPaths(root);
  if (open.length) return { ok: false, open, notes };
  git(root, ['commit', '--quiet', '--no-edit', '-m', message]);
  return { ok: true, notes };
}

/**
 * The ONE way this repository writes a file under data/ (action 5 of
 * <client folder>/94-framework-robustness-plan.md, "One way to write a data file").
 *
 * Why it exists: a plain writeFile truncates the target and then fills it, so a crash, a full disk
 * or a killed runner in the middle leaves a half-written jobs.json or seen.json, and seen.json is
 * the one file a fetch cannot rebuild. Writing a temporary file beside the target and renaming it
 * over the target is atomic within one filesystem: a reader sees the whole old file or the whole
 * new one, never a piece of either.
 *
 * Contract:
 *   - the temporary file is `<path>.tmp`, in the SAME directory (rename must not cross a
 *     filesystem), the name `sweepTempFiles` in lib/store.mjs already cleans up;
 *   - an optional `verify(text)` callback runs on the finished temporary file's text BEFORE the
 *     rename; if it throws, the temporary file is removed and the old file is untouched;
 *   - `exclusive: true` creates the file only if it does not exist (hard link, then drop the temporary
 *     file) and throws EEXIST otherwise, the atomic form of fs's `wx` flag;
 *   - `verifyJson: true` is the common verify: the text must parse as JSON;
 *   - on ANY failure the temporary file is removed, so nothing is left beside a real file.
 *
 * The gate (engine/gate.mjs, checkNoDirectDataWrites) fails the build if a module that touches
 * data/ calls writeFile or writeFileSync itself instead of coming through here.
 */
import { writeFile, mkdir, rename, rm, open, readFile, link } from 'node:fs/promises';
import { writeFileSync, mkdirSync, renameSync, rmSync, openSync, fsyncSync, closeSync, readFileSync, linkSync } from 'node:fs';
import { dirname } from 'node:path';
import { stripEmDashesStored as house } from './house-style.mjs';

// No em dash is ever written to a file (owners' rule, 2026-12-13: no exception). Text passes through
// the house-style replacement here, so every writer that comes through this module obeys it.

export const tempPathFor = path => `${path}.tmp`;

// A bare string third argument is the encoding, as with fs.writeFile.
const norm = o => (typeof o === 'string' ? { encoding: o } : (o ?? {}));

function check(text, { verify, verifyJson }) {
  if (verifyJson) JSON.parse(text);
  if (verify) verify(text);
}

/** Write `text` to `path` atomically. Resolves to the path. */
export async function writeFileAtomic(path, rawText, options = {}) {
  const text = house(rawText);
  const { verify = null, verifyJson = false, fsync = false, exclusive = false, encoding = 'utf8' } = norm(options);
  await mkdir(dirname(path), { recursive: true });
  const tmp = tempPathFor(path);
  try {
    await writeFile(tmp, text, encoding);
    if (fsync) { const h = await open(tmp, 'r+'); try { await h.sync(); } finally { await h.close(); } }
    if (verify || verifyJson) check(await readFile(tmp, 'utf8'), { verify, verifyJson });
    if (exclusive) { await link(tmp, path); await rm(tmp, { force: true }); } else await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
  return path;
}

export function writeFileAtomicSync(path, rawText, options = {}) {
  const text = house(rawText);
  const { verify = null, verifyJson = false, fsync = false, exclusive = false, encoding = 'utf8' } = norm(options);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = tempPathFor(path);
  try {
    writeFileSync(tmp, text, encoding);
    if (fsync) { const fd = openSync(tmp, 'r+'); try { fsyncSync(fd); } finally { closeSync(fd); } }
    if (verify || verifyJson) check(readFileSync(tmp, 'utf8'), { verify, verifyJson });
    if (exclusive) { linkSync(tmp, path); rmSync(tmp, { force: true }); } else renameSync(tmp, path);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* nothing to clean */ }
    throw e;
  }
  return path;
}

/** JSON.stringify(value, null, indent) + newline, written atomically. The default is the repo's house style. */
export const writeJsonAtomic = (path, value, opts = {}) =>
  writeFileAtomic(path, JSON.stringify(value, null, opts.indent ?? 2) + '\n', opts);
export const writeJsonAtomicSync = (path, value, opts = {}) =>
  writeFileAtomicSync(path, JSON.stringify(value, null, opts.indent ?? 2) + '\n', opts);

/**
 * Write several files so that none moves until every one is fully written (the half-published
 * state `commitAll` in lib/store.mjs exists to prevent). entries: [path, text]. Returns the count.
 */
export async function writeManyAtomic(entries, opts = {}) {
  const staged = [];
  try {
    for (const [p, rawText] of entries) {
      const text = house(rawText);
      await mkdir(dirname(p), { recursive: true });
      const tmp = tempPathFor(p);
      await writeFile(tmp, text, 'utf8');
      staged.push([tmp, p]);
      if (opts.verifyJson && p.endsWith('.json')) JSON.parse(text);
    }
  } catch (e) {
    for (const [tmp] of staged) await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
  for (const [tmp, p] of staged) await rename(tmp, p);
  return staged.length;
}

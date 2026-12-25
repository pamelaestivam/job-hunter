#!/usr/bin/env node
/**
 * liveness-rebase.mjs: lay a page-check run's own verdicts over the data directory as it is NOW, so the run can commit on top of
 * whatever landed while it was checking pages.
 *
 *   node engine/liveness-rebase.mjs <the run's own verdict file>
 *
 * Why this exists (measured 2026-12-24): verify-live failed to commit on 2026-12-23 and 2026-12-24. Her sweep, scheduled 13:10, ran at
 * about 19:30 and the page check, scheduled 14:10, at 19:57; both write the corpus and the digest, and they are in different
 * concurrency groups. The workflow's retry ran `git pull --rebase`, which can never resolve a conflict in files `.gitattributes` marks
 * unmergeable, so it aborted and pushed the same stale commit four times, and two days of verdicts existed only in a run log.
 *
 * The page check writes ONE file of observations; everything else it commits is re-derived from it by rerender.mjs. So after
 * `git reset --hard` to the current branch, this merges the run's verdicts into the current ledger (rebaseLiveness in lib/liveness.mjs,
 * the newer verdict per requisition wins) and the workflow runs rerender.mjs again. Nothing else is touched.
 */
import { readFile } from 'node:fs/promises';
import { rebaseOntoBranch } from './lib/liveness-store.mjs';
import { DATA_DIR } from './lib/store.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';

export { rebaseLiveness } from './lib/liveness.mjs';

export async function main(argv = process.argv.slice(2)) {
  const src = argv[0];
  if (!src) { console.error('usage: node engine/liveness-rebase.mjs <the run\'s own verdict file>'); return 2; }
  const counters = await rebaseOntoBranch(DATA_DIR, JSON.parse(await readFile(src, 'utf8')));
  console.log(`liveness rebased onto the current branch: ${counters.added} added, ${counters.taken} newer taken, ${counters.kept} kept (the branch's were as new or newer)`);
  return 0;
}

if (isEntrypoint(import.meta.url)) runAsCommand(main);

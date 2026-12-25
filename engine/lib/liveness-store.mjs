/**
 * liveness-store.mjs: install the shared verdicts (a public run's liveness over a shared feed) into a client's own ledger. The IO half of
 * mergeLiveness (lib/liveness.mjs, pure): read through the loaders, write through the atomic writer, return the counters.
 */
import { join } from 'node:path';
import { loadDataOr } from './loaders.mjs';
import { writeFileAtomic } from './atomic-write.mjs';
import { mergeLiveness, rebaseLiveness } from './liveness.mjs';

export async function installSharedVerdicts(dir, incoming) {
  const local = await loadDataOr('liveness', { checks: {} }, dir);
  const m = mergeLiveness(local, incoming);
  await writeFileAtomic(join(dir, 'liveness.json'), JSON.stringify(m.doc, null, 2) + '\n');
  return m.counters;
}

/** Lay a page-check run's own verdicts over the ledger as the branch holds it now (engine/liveness-rebase.mjs); the IO half of rebaseLiveness. */
export async function rebaseOntoBranch(dir, ours) {
  const current = await loadDataOr('liveness', { checks: {} }, dir);
  const m = rebaseLiveness(current, ours);
  await writeFileAtomic(join(dir, 'liveness.json'), JSON.stringify(m.doc, null, 2) + '\n');
  return m.counters;
}

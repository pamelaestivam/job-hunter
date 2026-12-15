/**
 * cooldown-store.mjs: carry a Retry-After cooldown from one run to the next (docs/36 WP2, ledger row politeness-scheduler).
 * The IO half of the scheduler's exportCooldowns / loadCooldowns and of mergeCooldowns (lib/politeness.mjs, pure). Only a cooldown
 * that came from a real Retry-After above RETRY_AFTER_STOP_SEC is ever stored: a bare stop never reaches the next run.
 */
import { join } from 'node:path';
import { loadDataOr } from './loaders.mjs';
import { writeFileAtomic } from './atomic-write.mjs';
import { mergeCooldowns } from './politeness.mjs';

/** Load the stored cooldowns into the scheduler; returns how many lanes were stopped by them. */
export async function installStoredCooldowns(dir, scheduler, now = Date.now()) {
  const stored = await loadDataOr('netCooldowns', { cooldowns: {} }, dir);
  const live = mergeCooldowns(stored, null, now).cooldowns;
  scheduler.loadCooldowns(live);
  return Object.keys(live).length;   // each is a lane that gets one probe request this run, not a lane that is skipped
}

/**
 * The document to write after a run: the stored cooldowns still in force plus this run's. Returns null when there is nothing to say
 * and nothing stored (no file is created for an empty record) and the document otherwise, with `pruned` when it only drops expired entries.
 */
export async function cooldownDocument(dir, scheduler, now = Date.now()) {
  const stored = await loadDataOr('netCooldowns', null, dir);
  const merged = mergeCooldowns(stored, { cooldowns: scheduler.exportCooldowns() }, now);
  for (const k of scheduler.exportCleared?.() ?? []) delete merged.cooldowns[k];   // an answered probe ended that wait
  if (!stored && Object.keys(merged.cooldowns).length === 0) return null;
  return merged;
}

export async function writeCooldowns(dir, doc) {
  await writeFileAtomic(join(dir, 'net-cooldowns.json'), JSON.stringify(doc, null, 2) + '\n');
}

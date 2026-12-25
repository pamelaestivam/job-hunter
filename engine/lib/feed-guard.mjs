/**
 * Is a shared-feed run reading the employers right now? One definition, asked before anything else in the repository uses Workday's
 * shared domain (`wdN.myworkdaysite.com`), because the feed's bay-area job paces that host at one request per 8 seconds from its own
 * process and a second process asking it at the same time would break that spacing (ledger `verify-live-shared-route`, 2026-12-25).
 *
 * It reads the runner repository's public run list (no key is sent; the repository is public). Any answer it cannot read is NOT
 * "idle": the caller treats `active: null` like `active: true` and leaves the shared host alone.
 */
import { requestJson } from './net-client.mjs';

export const FEED_WORKFLOW = 'feed.yml';

export async function feedRunActive({ repo, request = requestJson } = {}) {
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return { active: null, why: `no runner repository named (${repo ?? 'none'})` };
  // One request for the newest runs, whatever their state: a run that is queued, requested, waiting or pending can start between two
  // checks, so anything not `completed` is busy (review 2026-12-25). Unauthenticated, about 60 an hour per address: a refusal is busy.
  let r;
  try {
    r = await request(`https://api.github.com/repos/${repo}/actions/workflows/${FEED_WORKFLOW}/runs?per_page=10`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
  } catch (e) { return { active: null, why: `the run list did not answer (${e.message})` }; }
  if (!r?.ok) return { active: null, why: `the run list answered ${r?.status ? `HTTP ${r.status}` : (r?.error ?? 'nothing')}` };
  if (!Array.isArray(r.data?.workflow_runs)) return { active: null, why: 'the run list carried no workflow_runs' };
  const runs = r.data.workflow_runs.filter(w => w.status !== 'completed').map(w => ({ id: w.id, status: w.status, created_at: w.created_at }));
  return { active: runs.length > 0, runs, why: runs.length ? `${runs.length} feed run(s) ${runs.map(x => `${x.id} ${x.status}`).join(', ')}` : 'no feed run in progress or queued' };
}

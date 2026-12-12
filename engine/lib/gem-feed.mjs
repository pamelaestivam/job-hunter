/**
 * gem-feed.mjs: read a Gem job board through the JSON its own public API serves.
 *
 * Shape MEASURED on the public runner 2026-10-28 (data/ci-logs, `board-sweep.mjs --ats=observe`, endpoint probe on the Groq board), never recalled:
 *
 *   GET https://api.gem.com/job_board/v0/{slug}/job_posts/
 *     [ { "id": "am9i...", "title": "...", "absolute_url": "https://jobs.gem.com/groq/am9i...", "content": "<div>...</div>", "content_plain": "...",
 *         "first_published_at": "2026-09-22T01:02:11.972Z", "created_at": ..., "updated_at": ..., "employment_type": "full_time",
 *         "location": { "name": "Dallas, United States" }, "location_type": "in_office",
 *         "offices": [ { "name": "San Francisco Bay Area", "location": { "name": "San Francisco, United States" } } ],
 *         "departments": [ { "id", "name" } ], "requisition_id": "R794" } ]       (37 rows, one request, the whole board with its descriptions)
 *
 * The board is a top-level ARRAY, the description is in the list, and a board with nothing open answers an empty array. A non-array answer is a
 * shape change and is reported as one. The request is robots-gated per origin like every other.
 */
import { htmlToText } from './html.mjs';
import { robotsDeclined } from './net-client.mjs';

export const listUrlOf = slug => `https://api.gem.com/job_board/v0/${encodeURIComponent(slug)}/job_posts/`;

async function gate(c, checkRobots, robotsFetch) {
  return robotsDeclined(listUrlOf(c.token), { check: checkRobots, fetchImpl: robotsFetch });
}

/** The place strings of one posting: its own location, then every office it lists. */
export function locationsOf(p) {
  return [...new Set([p.location?.name, ...(p.offices ?? []).map(o => o.location?.name)].filter(Boolean).map(String))];
}

export async function listViaGem(c, { req, job, checkRobots, robotsFetch }) {
  if (!c.token) return { ok: false, status: 0, error: 'no token: a Gem job board is keyed by its slug', jobs: [] };
  const blocked = await gate(c, checkRobots, robotsFetch);
  if (blocked) return { ok: false, status: 0, robots: blocked, error: `robots.txt disallows this path: ${blocked.reason}`, jobs: [] };
  const r = await req(listUrlOf(c.token));
  if (!r.ok) return r;
  if (!Array.isArray(r.data)) return { ok: false, status: r.status ?? 200, error: 'Gem answered without a top-level array (shape changed, or this is not a job board)', jobs: [] };
  const jobs = r.data.filter(p => p?.id != null).map(p => job(c, {
    ats_id: p.id,
    title: p.title,
    location_raw: locationsOf(p),
    department: (p.departments ?? []).map(d => d.name).join(' / ') || null,
    employment_type: p.employment_type || null,
    posted_at: p.first_published_at || p.created_at || p.updated_at || null,
    apply_url: p.absolute_url,
    description: p.content ? htmlToText(p.content) : String(p.content_plain ?? ''),
  }));
  return { ok: true, jobs };
}

/** Every open requisition id on the board, in one request: the liveness route (the board IS the answer). */
export async function liveIdsViaGem(c, { req, enrichFailure, checkRobots, robotsFetch }) {
  const blocked = await gate(c, checkRobots, robotsFetch);
  if (blocked) { const e = new Error(`board declined by robots.txt (${blocked.reason})`); e.robots_declined = true; throw e; }
  const r = await req(listUrlOf(c.token));
  if (!r.ok) throw enrichFailure('gem board', r);
  if (!Array.isArray(r.data)) { const e = new Error('the gem board answered without a top-level array, which is a shape change rather than an empty employer'); e.status = r.status ?? 200; e.shape_changed = true; throw e; }
  // An empty board is refused, as Greenhouse's is: it is indistinguishable from a stale slug, and reading it as an answer would retire every row.
  if (!r.data.length) { const e = new Error('the gem board answered with zero requisitions, which is a stale slug or an outage rather than an empty employer'); e.status = r.status ?? 200; e.shape_changed = true; throw e; }
  return new Set(r.data.map(p => String(p.id)));
}

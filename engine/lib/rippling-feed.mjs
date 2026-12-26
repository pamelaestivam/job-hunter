/**
 * rippling-feed.mjs: read a Rippling job board through the JSON its public board API serves.
 *
 * Measured 2026-12-26 on the Aerospike board. The hosted pages (ats.rippling.com) answered HTTP 403 with a bot challenge to the runner and to a
 * session, so both Rippling employers read as failed on every run. The board API answered:
 *
 *   GET https://api.rippling.com/platform/api/ats/v1/board/{slug}/jobs
 *     [ { "uuid", "name", "department": { "label" }, "url", "workLocation": { "label": "Mountain View, CA" } }, ... ]
 *     one row per job AND PLACE: 64 rows, 48 jobs. The host publishes no robots.txt.
 *   GET .../jobs/{uuid}
 *     { "description": { "company", "role" }, "workLocations": ["Mountain View, CA", "Remote (United States)"], "createdOn", "employmentType", "url" }
 *
 * A non-array list is a shape change and is reported as one, never as an empty board.
 */
import { htmlToText } from './html.mjs';
import { robotsDeclined } from './net-client.mjs';

export const listUrlOf = slug => `https://api.rippling.com/platform/api/ats/v1/board/${encodeURIComponent(slug)}/jobs`;
export const detailUrlOf = (slug, uuid) => `${listUrlOf(slug)}/${encodeURIComponent(uuid)}`;

const gate = (url, checkRobots, robotsFetch) => robotsDeclined(url, { check: checkRobots, fetchImpl: robotsFetch });

/** One row per job: the list repeats a job once per place, so its places are joined. */
export function foldPlaces(rows) {
  const byId = new Map();
  for (const p of rows) {
    if (p?.uuid == null) continue;
    const place = p.workLocation?.label ? String(p.workLocation.label) : null;
    const held = byId.get(p.uuid);
    if (!held) byId.set(p.uuid, { ...p, places: place ? [place] : [] });
    else if (place && !held.places.includes(place)) held.places.push(place);
  }
  return [...byId.values()];
}

async function board(c, { req, checkRobots, robotsFetch }) {
  if (!c.token) return { ok: false, status: 0, error: 'no token: a Rippling job board is keyed by its slug' };
  const blocked = await gate(listUrlOf(c.token), checkRobots, robotsFetch);
  if (blocked) return { ok: false, status: 0, robots: blocked, error: `robots.txt disallows this path: ${blocked.reason}` };
  const r = await req(listUrlOf(c.token));
  if (!r.ok) return r;
  if (!Array.isArray(r.data)) return { ok: false, status: r.status ?? 200, error: 'Rippling answered without a top-level array (shape changed, or this is not a job board)' };
  return { ok: true, status: r.status ?? 200, rows: foldPlaces(r.data) };
}

export async function listViaRippling(c, deps) {
  const r = await board(c, deps);
  if (!r.ok) return { ...r, jobs: [] };
  return {
    ok: true,
    jobs: r.rows.map(p => deps.job(c, { ats_id: p.uuid, title: p.name, location_raw: p.places, department: p.department?.label ?? null, apply_url: p.url, description: '', _enrich: p.uuid })),
  };
}

/** The description, the places and the date are on the job's own record, not in the list. */
export async function enrichViaRippling(c, j, { req, enrichFailure, checkRobots, robotsFetch }) {
  if (!j._enrich) return null;
  const url = detailUrlOf(c.token, j._enrich);
  const blocked = await gate(url, checkRobots, robotsFetch);
  if (blocked) { const e = new Error(`posting declined by robots.txt (${blocked.reason})`); e.robots_declined = true; throw e; }
  const r = await req(url);
  if (!r.ok) throw enrichFailure('rippling', r);
  const d = r.data?.description;
  if (!d) throw enrichFailure('rippling', { status: r.status ?? 200, error: 'the job record carries no description (shape changed)' });
  const text = [d.role, d.company].filter(Boolean).map(h => htmlToText(String(h))).join('\n\n').trim();
  const places = (Array.isArray(r.data.workLocations) ? r.data.workLocations : []).filter(x => typeof x === 'string' && x);
  return { text, ...(places.length ? { locations: places, places_complete: true } : {}), ...(r.data.createdOn ? { posted_at_raw: r.data.createdOn } : {}) };
}

/** Every open job id on the board, in one request: the board IS the answer to whether a job is still open. */
export async function liveIdsViaRippling(c, deps) {
  const r = await board(c, deps);
  if (!r.ok) {
    if (r.robots) { const e = new Error(`board declined by robots.txt (${r.robots.reason})`); e.robots_declined = true; throw e; }
    throw deps.enrichFailure('rippling board', r);
  }
  // An empty board is refused, as Greenhouse's is: it reads the same as a stale slug, and taking it as an answer would retire every row.
  if (!r.rows.length) { const e = new Error('the Rippling board answered with no jobs, which is a stale slug or an outage rather than an empty employer'); e.status = r.status; e.shape_changed = true; throw e; }
  return new Set(r.rows.map(p => String(p.uuid)));
}

/**
 * bamboohr-feed.mjs: read a BambooHR career site through the JSON its own page consumes.
 *
 * Shapes MEASURED on the public runner 2026-10-27 (data/ci-logs, `board-sweep.mjs --ats=observe`), never recalled:
 *
 *   GET https://{token}.bamboohr.com/careers/list
 *     {"meta":{"totalCount":34},"result":[{"id":"11","jobOpeningName":"Regional Sales Manager - Bay Area","departmentId":"18225",
 *       "departmentLabel":"Sales","employmentStatusLabel":"Full Time","employmentType":null,
 *       "location":{"city":"Fremont","state":"California"},"atsLocation":{"country":null,"state":null,"province":null,"city":null},
 *       "isRemote":null,"locationType":"2"}]}
 *   GET https://{token}.bamboohr.com/careers/{id}/detail
 *     {"meta":{},"result":{"jobOpening":{"jobOpeningShareUrl":"https://{token}.bamboohr.com/careers/11","jobOpeningName":...,
 *       "jobOpeningStatus":"Open","location":{"city","state","postalCode","addressCountry"},"description":"<p>...</p>", ...}}}
 *   GET https://{token}.bamboohr.com/careers/{id}    the human page (a script app, no JSON-LD): the apply address.
 *
 * `locationType` is BambooHR's own code: "0" in person, "1" remote, "2" hybrid. A board with nothing open answers 200 with
 * totalCount 0 and an empty result, which is a real answer (every unseen requisition is then closed), while a 200 with no
 * `result` array at all is a shape change and is reported as one.
 *
 * Every request is robots-gated per tenant host (each BambooHR tenant has its own robots.txt; rule 8 is final per host).
 */
import { htmlToText } from './html.mjs';
import { robotsDeclined } from './net-client.mjs';

const LOCATION_TYPE = { '1': 'Remote', '2': 'Hybrid' };

const place = loc => [loc?.city, loc?.state && loc.state !== loc.city ? loc.state : null].filter(Boolean).join(', ');

/** The place strings of one list row: the posting's own location, the ATS location when that is all there is, and the work mode. */
export function locationsOf(row) {
  const own = place(row.location);
  const ats = place({ city: row.atsLocation?.city, state: row.atsLocation?.state ?? row.atsLocation?.province });
  const mode = row.isRemote === true || row.isRemote === 'true' ? 'Remote' : LOCATION_TYPE[String(row.locationType)] ?? null;
  return [own || ats, mode].filter(Boolean);
}

export const originOf = token => `https://${encodeURIComponent(token)}.bamboohr.com`;
export const applyUrlOf = (token, id) => `${originOf(token)}/careers/${encodeURIComponent(id)}`;

async function gate(c, checkRobots, robotsFetch) {
  return robotsDeclined(`${originOf(c.token)}/careers/list`, { check: checkRobots, fetchImpl: robotsFetch });
}

/**
 * @param {object} c registry row { id, name, token }
 * @param {object} deps { req, job, checkRobots, robotsFetch }
 */
export async function listViaBambooHr(c, { req, job, checkRobots, robotsFetch }) {
  if (!c.token) return { ok: false, status: 0, error: 'no token: a BambooHR career site is keyed by its subdomain', jobs: [] };
  const blocked = await gate(c, checkRobots, robotsFetch);
  if (blocked) return { ok: false, status: 0, robots: blocked, error: `robots.txt disallows this path: ${blocked.reason}`, jobs: [] };
  const r = await req(`${originOf(c.token)}/careers/list`);
  if (!r.ok) return r;
  const rows = r.data?.result;
  if (!Array.isArray(rows)) return { ok: false, status: r.status ?? 200, error: 'BambooHR list answered without a result array (shape changed, or this is not a career site)', jobs: [] };
  const jobs = rows.filter(x => x?.id != null).map(x => job(c, {
    ats_id: x.id,
    title: x.jobOpeningName,
    location_raw: locationsOf(x),
    department: x.departmentLabel || null,
    employment_type: x.employmentStatusLabel || null,
    apply_url: applyUrlOf(c.token, x.id),
    description: '',                 // the list carries none; enrich() reads the detail route
    _enrich: String(x.id),
  }));
  const declared = r.data?.meta?.totalCount;
  return { ok: true, jobs, ...(Number.isFinite(declared) && declared !== jobs.length ? { declared_total: declared } : {}) };
}

/** The description of one requisition, with the pay when the board states it and the date it was posted (the list states none). */
export async function enrichViaBambooHr(c, j, { req, enrichFailure, checkRobots, robotsFetch }) {
  if (!j._enrich) return null;
  const blocked = await gate(c, checkRobots, robotsFetch);
  if (blocked) { const e = new Error(`posting declined by robots.txt (${blocked.reason})`); e.robots_declined = true; throw e; }
  const r = await req(`${originOf(c.token)}/careers/${encodeURIComponent(j._enrich)}/detail`);
  if (!r.ok) throw enrichFailure('bamboohr', r);
  const o = r.data?.result?.jobOpening;
  if (!o) throw enrichFailure('bamboohr', { status: r.status ?? 200, error: 'detail answered without result.jobOpening (shape changed)' });
  const parts = [htmlToText(o.description ?? '')];
  const pay = o.compensation ? (typeof o.compensation === 'string' ? o.compensation : JSON.stringify(o.compensation)) : null;
  if (pay) parts.push(`Compensation: ${htmlToText(pay)}`);
  const text = parts.filter(Boolean).join('\n\n');
  return { text, ...(o.datePosted ? { posted_at_raw: o.datePosted } : {}) };
}

/** Every open requisition id on the board, in one request: the liveness route (the board IS the answer). */
export async function liveIdsViaBambooHr(c, { req, enrichFailure, checkRobots, robotsFetch }) {
  const blocked = await gate(c, checkRobots, robotsFetch);
  if (blocked) { const e = new Error(`board declined by robots.txt (${blocked.reason})`); e.robots_declined = true; throw e; }
  const r = await req(`${originOf(c.token)}/careers/list`);
  if (!r.ok) throw enrichFailure('bamboohr board', r);
  const rows = r.data?.result;
  if (!Array.isArray(rows)) { const e = new Error('the bamboohr list answered without a result array, which is a shape change rather than an empty employer'); e.status = r.status ?? 200; e.shape_changed = true; throw e; }
  // Zero open requisitions is a real answer only when the board SAYS zero; an empty array beside a non-zero total is not.
  if (!rows.length && Number(r.data?.meta?.totalCount ?? 0) > 0) { const e = new Error('the bamboohr list is empty but declares a non-zero total'); e.status = r.status ?? 200; e.shape_changed = true; throw e; }
  return new Set(rows.map(x => String(x.id)));
}

/**
 * workday-places.mjs: a whole Workday board from the places whose count moved (2027-01-01).
 *
 * WHY. 246,000 open jobs on 1,958 Workday boards had not been confirmed for two days. Most of those boards differ from ours by a handful of jobs, and a list of 1,900 is 95 requests at one
 * request per 8 seconds: a pass over one server takes longer than the two days a confirmation is good for. The first answer of every list already says how many jobs each place has
 * (its `facets`), and that was thrown away.
 *
 * HOW. Every job's own address names its main place (`/job/{place}/{title}_{number}`), for the jobs the lake holds and for the ones just listed. A place where both counts are equal keeps
 * its jobs. All the other places are asked for in ONE filtered list, read to its end. Kept plus read is the board.
 *
 * WHAT IT MAY CLAIM. The newest jobs were taken first, down to a page the lake held whole (the caller's quick look), so a job nobody saw cannot stand in for one that closed. The result is called
 * the whole board, which closes what it does not name, only when kept and read together are EXACTLY the number the employer states. One job more or less and it is a window: it confirms
 * and closes nothing. A job with several places is counted in each of them, so the places add up to more than the board; above MOST_EXCESS of that the counts say too little and the board keeps its
 * whole read. The caller reads such a board by its pages every WHOLE_DAYS as before; only a board whose places add up exactly needs no other proof.
 */
import { flattenFacets, isLocationFacet } from '../board-readers.mjs';
import { safeDecode, slugText, titleFromTail } from '../workday-pages.mjs';

/** Places may add up to this share more than the board has. */
export const MOST_EXCESS = 0.1;
const CEILING = 2000; const PAGE = 20; const MOST_VALUES = 100;   // place values named in one question
/** "St. Louis, MO", "St-Louis-MO" -> one key. Letters outside a-z are left out on both sides. */
export const placeKey = text => safeDecode(text).toLowerCase().replace(/[^a-z0-9]/g, '');
const split = path => { const m = /^\/job\/([^/]+)\/([^/]+)$/.exec(String(path ?? '')); return m ? { place: placeKey(m[1]), slug: m[1], tail: safeDecode(m[2]).toLowerCase() } : null; };

/** Every job we can name on the board, once: held ones (`known`: address -> the lake's id, with its decoded twins) and the ones the first pages listed, whose address wins. */
export function namedJobs(known, listed) {
  const jobs = new Map(); const ids = new Set();
  for (const [path, id] of known ?? []) { if (ids.has(id)) continue; const s = split(path); if (!s) continue; ids.add(id); jobs.set(s.tail, { ...s, path, id }); }
  for (const j of listed) { const s = split(j.externalPath); if (s) jobs.set(s.tail, { ...s, path: j.externalPath, id: jobs.get(s.tail)?.id ?? null, row: j }); }
  return jobs;
}

/** Which places to ask for. Of the employer's place categories the one that leaves the fewest jobs to read. null when none covers the board. */
export function placePlan(facets, total, jobs, { excess: most = MOST_EXCESS } = {}) {
  const held = new Map(); for (const j of jobs.values()) held.set(j.place, (held.get(j.place) ?? 0) + 1); let best = null;
  for (const f of flattenFacets(facets)) {
    if (!isLocationFacet(f.param, f.values) || f.values.some(v => !Number.isFinite(v.count) || !v.id)) continue; const sum = f.values.reduce((n, v) => n + v.count, 0);
    if (sum < total || sum > total * (1 + most)) continue;
    const places = new Map(); for (const v of f.values) { const k = placeKey(v.descriptor); const p = places.get(k) ?? { n: 0, ids: [] }; p.n += v.count; p.ids.push(v.id); places.set(k, p); }
    const same = new Set([...places].filter(([k, p]) => k && held.get(k) === p.n).map(([k]) => k)); const moved = [...places].filter(([k]) => !same.has(k)).map(([, p]) => p);
    const plan = { param: f.param, same, ids: moved.flatMap(p => p.ids), jobs: moved.reduce((n, p) => n + p.n, 0), places: places.size, excess: sum - total };
    if (!best || plan.jobs < best.jobs) best = plan;
  }
  return best;
}

/**
 * `first`: the board's first answer. `page(offset, facets)` asks for one more. `size`: how many jobs the board has when its list says "2000". `most`: requests this may cost.
 * Returns the payload of a board read, or null when the places cannot say it or it would cost more; nothing was asked for then.
 */
export async function readByPlaces(first, listed, { known, page, size = null, most = 10, excess = MOST_EXCESS, inc = () => {} }) {
  const said = Number(first.data?.total); const total = said >= CEILING ? Number(size) : said; if (!(total > 0)) return null;
  const jobs = namedJobs(known, listed); const plan = placePlan(first.data.facets, total, jobs, { excess });
  if (!plan) { inc('places_say_nothing'); return null; }
  if (Math.ceil(plan.jobs / PAGE) > most || plan.jobs >= CEILING || plan.ids.length > MOST_VALUES) { inc('places_too_many_moved'); return null; }
  const read = new Map(); let refused = null; let ended = plan.ids.length === 0;
  for (let at = 0, n = null; !ended; at += PAGE) {
    const r = await page(at, { [plan.param]: plan.ids }); inc('places_requests');
    if (r.status !== 200 || !Array.isArray(r.data?.jobPostings)) { refused = r; break; }
    if (n === null) { n = Number(r.data.total); if (!(n <= plan.jobs * 1.05 + 5)) { inc('places_not_held'); return null; } }   // more jobs than those places have: the server did not take the filter
    for (const j of r.data.jobPostings) { const s = split(j?.externalPath); if (s) read.set(s.tail, j); }
    ended = at + PAGE >= n; if (ended && read.size < n) { inc('places_list_moved'); ended = false; break; } if (!r.data.jobPostings.length) break;
  }
  const out = new Map(read); let kept = 0;
  for (const [tail, j] of jobs) {
    if (out.has(tail)) continue;
    if (plan.same.has(j.place)) { kept++; out.set(tail, j.row ?? { title: titleFromTail(j.path) || slugText(j.slug), externalPath: j.path, locationsText: slugText(j.slug), bulletFields: [j.id], lake_id: j.id, census: true }); } else if (j.row && !ended) out.set(tail, j.row);
  }
  const whole = ended && out.size === total; inc('places_boards'); inc('places_kept', kept); inc('places_read', read.size); if (whole) inc('places_whole');
  const near = out.size >= 0.98 * total;
  return { status: 200, data: { jobPostings: [...out.values()], total: out.size, declared_total: total, partial: !(whole && said < CEILING), by_places: true, places_exact: plan.excess === 0 && near, ...(said < CEILING ? { census: true, sitemap_complete: near, window_why: whole ? null : 'short_vs_total' } : {}),
    ...(refused?.status === 429 ? { deferred_cxs: { retryAfter: refused.retryAfter ?? null, retryAfterSec: refused.retryAfterSec ?? null } } : {}) } };
}

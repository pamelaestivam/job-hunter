/**
 * radancy-lists.mjs: the jobs a Radancy site map leaves out (2026-12-30).
 *
 * MEASURED 2026-12-30: jobs.walgreens.com hands over a site map of 500 jobs and lists 20,762; Allied Universal's and Great Clips' maps end at 10,000 (10,297 and 12,404 in the United States alone), The Fresh Market's
 * at 500 of 743. A map of a round 500 was known to be a window; nobody had asked the site how many jobs it has.
 *
 * Two ways to the rest, and the site's own robots.txt says which:
 *   1. its search (`/search-jobs/results`), only where robots.txt closes nothing at all. Many sites say `Disallow: /search-jobs/` and serve the search under a language folder too (`/en/search-jobs/`), which the
 *      letter of that line does not cover and its meaning does: the first run asked ten of them (2026-12-31), and must not again. Where it is open: 500 jobs an answer, 10,000 at most for one question, so a longer list is asked state by state. Walgreens whole: about 90 requests.
 *   2. its location pages, which its map names and robots.txt allows, 10 to 20 jobs a page (each page says how many): whole for a short list, else a share of the states a run, starting elsewhere every eight hours. What was read before stays in
 *      the lake (a window closes nothing), so the list fills over some days.
 * Only job addresses are collected; the map's own parser reads title and town from them. One question to each site says how many jobs it has, whatever its map holds (`radancy_short`).
 */
import { decodeEntities } from '../html.mjs';

const RESULTS = 500, DEPTH = 10000; const SLOT_MS = 8 * 36e5;
const JOB = /^https?:\/\/[^/]+((?:\/[a-z]{2}(?:-[a-z]{2})?)?)\/(?!location|employment|category|business)[^/]+\/[^/]+\/[^/]+\/(\d+)\/\d{8,}\/?$/i;
const AREA = /\/[a-z]+\/([^/]+)\/\d+\/(\d+(?:-\d+)*)\/([23])\/?$/;
const plain = t => String(t ?? '').replace(/\\"/g, '"');
export const totalOf = t => { const m = /data-total-(?:job-)?results="(\d+)"/.exec(plain(t)); return m ? Number(m[1]) : null; };
/** Pages of a list, in the page's own words, else from the jobs it shows. */
const pagesOf = (t, n) => Number(/data-total-pages="(\d+)"/.exec(plain(t))?.[1] ?? 0) || Math.ceil(n / Math.max(1, jobLinks(t, 'https://x.y').length));
export const closesNothing = robots => !/^\s*disallow\s*:\s*[^\s#]/im.test(robots);
/** The jobs a list page links to, with the place it prints: only links marked with the job's own number, so a menu or a "similar page" link is none. [{ id, url, place }] */
export function jobLinks(t, origin) {
  const text = plain(t); const out = new Map(); const found = [...text.matchAll(/<a\b[^>]*>/g)].map(m => ({ at: m.index, id: /data-job-id="(\d{8,})"/.exec(m[0])?.[1], href: /href="([^"]+)"/.exec(m[0])?.[1] })).filter(x => x.id && x.href && x.href.replace(/\/$/, '').endsWith(`/${x.id}`));
  found.forEach((x, i) => { if (out.has(x.id)) return; const said = /class="[^"]*\bjob-location\b[^"]*"[^>]*>\s*([^<]{2,120}?)\s*</.exec(text.slice(x.at, found[i + 1]?.at ?? x.at + 3000))?.[1]; out.set(x.id, { id: x.id, url: new URL(x.href, origin).href, place: said ? decodeEntities(said.replace(/\\r|\\n/g, ' ')).trim() : null }); });
  return [...out.values()];
}

/** `urls`: every address of the site map. Returns { total, extra: job addresses the map does not have, said: job number -> the place the list prints, whole } or null when the site says nothing more than its map. */
export async function moreOfRadancy(urls, c, fetchText, { pause = async () => {}, late = () => false, pages = 150, now = Date.now() } = {}) {
  const bump = (k, n = 1) => { c[k] = (c[k] || 0) + n; }; const areas = new Map(); let first = null; const idOf = u => /\/(\d{8,})\/?$/.exec(u)?.[1]; const inMap = new Set();
  for (const u of urls) { const j = JOB.exec(u); if (j) { first ??= { origin: new URL(u).origin, prefix: j[1], org: j[2] }; inMap.add(idOf(u)); continue; } const a = AREA.exec(u); if (a && !areas.has(a[2])) areas.set(a[2], { url: u, ids: a[2], level: Number(a[3]), name: a[1] }); }
  if (!first) return null; const got = new Map(), said = new Map(); const add = t => { let n = 0; for (const j of jobLinks(t, first.origin)) { n++; if (j.place) said.set(j.id, j.place); if (!inMap.has(j.id)) got.set(j.id, j.url); } return n; };
  let refused = false;
  const ask = async u => { if (refused || late()) return null; await pause(); bump('radancy_list_requests'); const r = await fetchText(u); if (r.status === 429 || r.status === 403) { refused = true; bump('radancy_refused'); }   // a site that refused is not asked again
    return r.status === 200 && r.robots !== 'disallowed' && typeof r.text === 'string' ? r : { refused: true, robots: r.robots }; };
  const round = inMap.size > 0 && inMap.size % RESULTS === 0; const agrees = n => !round && n <= inMap.size * 1.02 + 5;   // the map is written once a day: a few jobs behind is a whole map, and a whole map may close what it no longer names
  const countries = [...areas.values()].filter(a => a.level === 2), states = [...areas.values()].filter(a => a.level === 3); const statesOf = k => states.filter(s => s.ids.startsWith(`${k.ids}-`)); const done = (total, whole) => ({ total, extra: [...got.values()], said, whole: whole && inMap.size + got.size >= total - Math.max(2, total * 0.002) });

  const search = (page, area) => `${first.origin}${first.prefix}/search-jobs/results?ActiveFacetID=0&CurrentPage=${page}&RecordsPerPage=${RESULTS}&Distance=50&RadiusUnitType=0&Keywords=&Location=&ShowRadius=False&IsPagination=False&CustomFacetName=&FacetTerm=&FacetType=0&SearchResultsModuleName=Search+Results&SearchFiltersModuleName=&SortCriteria=0&SortDirection=0&SearchType=5&OrganizationIds=${first.org}`
    + (area ? `&FacetFilters%5B0%5D.ID=${area.ids}&FacetFilters%5B0%5D.FacetType=${area.level}&FacetFilters%5B0%5D.Count=1&FacetFilters%5B0%5D.Display=${encodeURIComponent(area.name)}&FacetFilters%5B0%5D.IsApplied=true&FacetFilters%5B0%5D.FieldName=` : '');
  const said0 = await fetchText(`${first.origin}/robots.txt`); const open = said0.status === 404 || (said0.status === 200 && typeof said0.text === 'string' && closesNothing(said0.text));   // unread: taken for closed
  const one = open ? await ask(search(1)) : null; const total = one?.text ? totalOf(one.text) : null;
  if (total != null && add(one.text)) {
    if (total <= inMap.size || agrees(total)) return null; bump('radancy_short'); let whole = true;
    const walk = async (area, r) => {   // every page of one question; false when an answer did not come
      r ??= await ask(search(1, area)); const n = r?.text ? totalOf(r.text) : null; if (n == null) return false; add(r.text);
      if (n > DEPTH && (!area || (area.level === 2 && statesOf(area).length))) { let ok = true; for (const x of area ? statesOf(area) : countries) ok = await walk(x) && ok; return ok; }
      for (let p = 2; p <= Math.ceil(Math.min(n, DEPTH) / RESULTS); p++) { r = await ask(search(p, area)); if (!r?.text || !add(r.text)) return false; } return n <= DEPTH;
    };
    whole = await walk(null, one); return done(total, whole);
  }
  // The search is closed: the location pages. The country with the most states first says whether the map is short.
  if (!countries.length) return null; const main = countries.map(k => [k, statesOf(k).length]).sort((a, b) => b[1] - a[1])[0][0]; const r1 = await ask(main.url); const n1 = r1?.text ? totalOf(r1.text) : null; if (n1 == null) return null;
  add(r1.text); if (n1 <= inMap.size && !round) return null; if (agrees(n1)) return null; bump('radancy_short'); let left = pages - 1; let sum = 0, all = true;
  const list = async (area, r) => {
    const base = area.url.replace(/\/$/, ''); r ??= left-- > 0 ? await ask(area.url) : null; const n = r?.text ? totalOf(r.text) : null; if (n == null) { all = false; return; } sum += n; add(r.text); const first1 = r.text;
    for (let p = 2; p <= pagesOf(first1, Math.min(n, DEPTH)); p++) { if (left-- <= 0) { all = false; return; } r = await ask(`${base}/${p}`); if (!r?.text || !add(r.text)) { all = false; return; } } if (n > DEPTH) all = false;
  };
  if (pagesOf(r1.text, n1) <= pages) { await list(main, r1); for (const k of countries) if (k !== main) await list(k); const have = inMap.size + got.size; return { ...done(all ? have : Math.max(sum, have), all), whole: all }; }   // a job open in two countries stands in both lists, so their sum is no total: every list read to its end is
  const order = [...countries.filter(k => k !== main), ...statesOf(main)]; const from = order.length ? (Math.floor(now / SLOT_MS) * 7) % order.length : 0; const turn = [...order.slice(from), ...order.slice(0, from)];
  // What the map leaves out stands at the END of each list, two thirds of which the map has (MEASURED 2027-01-02 on Great Clips: in Texas, Florida and Ohio pages 20 to 41 nothing new, the last ones nothing else;
  // 689 pages read from the front had found 276 jobs). So every list is read from its last page back, until two pages in a row bring nothing.
  let counted = n1, every = true; const news = t => { const had = got.size; return add(t) ? got.size - had : -1; };
  for (const a of turn) {
    if (left-- <= 0) { every = false; break; } const r = await ask(a.url); const n = r?.text ? totalOf(r.text) : null; if (n == null) { every = false; if (refused) break; continue; } add(r.text); if (a.level === 2) counted += n; const base = a.url.replace(/\/$/, '');
    for (let p = pagesOf(r.text, Math.min(n, DEPTH)), dry = 0; p > 1 && dry < 2; p--) { if (left-- <= 0) { every = false; break; } const q = await ask(`${base}/${p}`); const k = q?.text ? news(q.text) : -1; if (k < 0) { every = false; break; } bump('radancy_tail_pages'); dry = k ? 0 : dry + 1; }
  }
  if (every && inMap.size + got.size >= counted - Math.max(2, counted * 0.002)) return done(Math.max(counted, inMap.size + got.size), true);   // every list was asked and its jobs are here
  for (const a of turn) { if (left <= 0) break; await list(a); }
  return { total: Math.max(counted, inMap.size + got.size), extra: [...got.values()], said, whole: false };
}

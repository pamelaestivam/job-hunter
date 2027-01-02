/**
 * paradox-board.mjs: an employer's open jobs from its own career site, for sites built by Paradox (2026-12-30).
 *
 * MEASURED that day on the 118 sites the DNS question found (engine/experiments/career-hosts.mjs): 103 list jobs, about 143,000 in all, and most were not in the lake (Dunkin' 23,333, Sonic
 * 15,379, Baskin-Robbins 6,308, Arby's 5,857, Regis 5,307, Jimmy John's 3,952). robots.txt closes nothing on them. `https://<host>/jobs/page/<n>` is drawn on the server and carries its jobs as data
 * (`window.__PRELOAD_STATE__`): title, every place, the employer's requisition number and the address of the hiring system behind "apply", ten to fifty a page (the site decides), and the total.
 * It answers nothing past the 10,000th job, so a longer list is asked by state (`?filter[state][0]=New Jersey`).
 *
 * The site map holds the number of every job (ten sites of ten checked: every counted job is in it; FedEx adds translations of the same jobs, which the total does not count). So a job the lake
 * already holds from this site is confirmed by the map, and only the new ones are asked for: by their own page when they are few, by the list when they are many.
 *
 * Behind some of these sites stands Workday, SmartRecruiters or Greenhouse: those jobs go under that board (phenom-board.mjs filePhenomJobs), the rest under `paradox:<host>`.
 */
import { decodeEntities } from '../html.mjs';
import { jobOfPage } from './happydance-board.mjs';
import { showSlug } from './site-map-boards.mjs';

export const PARADOX_WINDOW = 10000;
const MARK = 'window.__PRELOAD_STATE__ = ';
const words = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const locs = xml => [...String(xml).matchAll(/<loc>\s*([^<]*?)\s*<\/loc>/g)].map(m => decodeEntities(m[1])).filter(Boolean);
/** The number that ends a job's address on the site; it is in the site map and in every list. */
const pageId = u => { const m = /\/job\/([^/?#]+)\/?$/.exec(String(u ?? '')); if (!m) return null; try { return decodeURIComponent(m[1]); } catch { return m[1]; } };

/** The data a page carries, or null. The object ends where its braces close: more script follows on some sites. */
export function stateOfPage(html) {
  const s = String(html ?? ''); const i = s.indexOf(MARK); if (i < 0) return null; const from = i + MARK.length; let depth = 0, quoted = false;
  for (let k = from; k < s.length; k++) {
    const ch = s.charCodeAt(k);
    if (quoted) { if (ch === 92) k++; else if (ch === 34) quoted = false; continue; }
    if (ch === 34) quoted = true; else if (ch === 123) depth++; else if (ch === 125 && !--depth) { try { return JSON.parse(s.slice(from, k + 1)); } catch { return null; } }
  }
  return null;
}
const DATE_FIELD = /^cf_(external_)?post(ed|ing)?_date$/;
/** "2026-12-29-08:00", "12/29/26" and "Sat, 25 Apr 2026 22:14:23 GMT" -> the day; anything else says nothing. */
export function dayOf(v) {
  const s = String(v ?? ''); let m;
  if ((m = /^(\d{4}-\d\d-\d\d)/.exec(s))) return m[1];
  if ((m = /^(\d\d)\/(\d\d)\/(\d{4}|\d\d)$/.exec(s))) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[1]}-${m[2]}`;
  const t = /^[A-Z][a-z]{2}, \d/.test(s) ? Date.parse(s) : NaN; return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
}
export function paradoxJob(j, host) {
  const own = pageId(j?.originalURL); const id = own ?? (words(j?.uniqueID) || null); const title = words(j?.title); if (!id || !title) return null;   // KFC Australia has no page of its own for a job: this is the address behind "apply"
  const places = (j.locations ?? []).map(l => [...new Set([l.city, l.state || l.stateAbbr, l.country].map(words).filter(Boolean))].join(', ')); if (j.isRemote === true || (j.locations ?? []).some(l => l.isRemote === true)) places.push('Remote');
  return { row_id: id, seq: id, number: words(j.requisitionID || j.reference) || id, title, page: own ? `https://${host}/${String(j.originalURL).replace(/^\//, '')}` : null, url: /^https?:\/\//.test(j.applyURL ?? '') ? j.applyURL : null,
    department: words(j.brandName) || null, posted: dayOf((j.customFields ?? []).find(f => DATE_FIELD.test(f.cfKey) && dayOf(f.value))?.value), places: [...new Set(places.filter(Boolean))] };
}

/** A map may stand under another name of the same employer: that of careers.loves.com is on jobs.loves.com and names its 2,688 jobs (2027-01-02). */
const sister = (u, host) => { try { const h = new URL(u).hostname; return u.startsWith('https://') && (h === host || h.slice(h.indexOf('.')) === host.slice(host.indexOf('.')) && host.split('.').length > 2); } catch { return false; } };

/**
 * One site -> { jobs, declared_total, partial? }. `held`: id -> { title, places, posted } of the rows the lake has under this site. `behind(url)`: is this the address of a board the lake reads?
 * Whole when every job the site counts was seen, or is in the map and held, or is in the map alone (then with the title its address gives and no place).
 */
export async function readParadoxBoard(url, host, c, fetchText, { held = new Map(), behind = () => false, pause = async () => {}, late = () => false, day = Math.floor(Date.now() / 864e5) } = {}) {
  const bump = (k, n = 1) => { if (n) c[k] = (c[k] || 0) + n; }; const ok = r => r.status === 200 && r.robots !== 'disallowed' && typeof r.text === 'string';
  const first = await fetchText(url); if (!ok(first)) return first;
  let start = stateOfPage(first.text)?.jobSearch; let blank = false;
  // A front page that counts no job is not believed alone: Marriott's said 0 while its second page listed 12,137 (2027-01-02).
  if (start && Array.isArray(start.jobs) && !Number(start.totalJob)) { await pause(); const p = await fetchText(`https://${host}/jobs/page/2`); if (!ok(p) && p.status !== 404) return p; const s = ok(p) ? stateOfPage(p.text)?.jobSearch : null; if (Number(s?.totalJob) > 0 && s.jobs?.length) { start = s; blank = true; bump('paradox_front_page_blank'); } }
  if (!start || !Array.isArray(start.jobs) || !Number.isFinite(Number(start.totalJob))) return { status: 200, data: null, error: 'the page carries no list of jobs' };
  const total = Number(start.totalJob); const size = start.jobs.length; const found = new Map();
  const take = l => { for (const j of l) { const x = paradoxJob(j, host); if (!x) bump('paradox_unread'); else if (!found.has(x.row_id)) found.set(x.row_id, x); } };
  take(start.jobs); if (!total) return { status: 200, data: { host, jobs: [], declared_total: 0 } };
  if (!size) return { status: 200, data: null, error: `the site counts ${total} jobs and lists none` };

  // The map: id -> address. Null when any part of it could not be read, and then it decides nothing.
  let map = null; await pause(); const top = await fetchText(`https://${host}/sitemap.xml`);
  if (ok(top) && /<\/sitemapindex>\s*$/.test(top.text)) {
    map = new Map();
    for (const u of locs(top.text)) {
      if (/sitemap-content/.test(u) || !sister(u, host)) continue; await pause(); const p = await fetchText(u);
      if (!ok(p) || !/<\/urlset>\s*$/.test(p.text)) { map = null; bump('paradox_map_unread'); break; }
      for (const a of locs(p.text)) { const id = pageId(a); if (id && !map.has(id)) map.set(id, a); }
    }
  } else bump('paradox_map_unread');
  if (map && map.size < total / 2) { map = null; bump('paradox_map_empty'); }   // KFC Australia's names no job at all: such a map confirms nothing
  const owed = () => (map ? [...map.keys()].filter(id => !found.has(id) && !held.has(id)) : null);
  const done = () => found.size >= total || (map !== null && held.size > 0 && !owed().length);

  const pages = Math.ceil(total / size); const few = held.size * 2 >= total ? owed() : null;
  if (few && few.length < pages) {
    for (const id of few) {
      if (late()) break; await pause(); bump('paradox_job_pages'); const p = await fetchText(map.get(id)); if (p.status === 404 || p.status === 410) { map.delete(id); continue; }   // gone since the map was written
      if (p.status === 429 || p.status === 403) break; const got = ok(p) ? jobOfPage(p.text) : null; if (got) found.set(id, { row_id: id, seq: id, number: id, page: map.get(id), url: null, department: null, title: got.title ?? showSlug(map.get(id).split('/').at(-3)), posted: got.posted, places: got.places });
    }
  } else {
    // By state or by country, whichever accounts for more of the jobs and has no part longer than the site shows: most countries have no states (Marriott 2027-01-02: 8,391 of 12,137 by state, all by country).
    const facet = k => ((start.facets ?? []).find(f => f.field === k)?.facet_field_keyvalue ?? []).map(x => ({ k, ...x })); const sum = l => (l.some(x => Number(x.doc_count) > PARADOX_WINDOW) ? 0 : l.reduce((n, x) => n + Number(x.doc_count), 0));
    const [byState, byCountry] = [facet('state'), facet('country')]; const states = Math.min(sum(byCountry), total) > Math.min(sum(byState), total) ? byCountry : byState; let open = true;
    // One page of the middle can fail, or be answered with the empty front page (MEASURED 2026-12-30: page 200 of Jimmy John's 396; the read had ended at page 42 there and at 898 of 2,330 of Dunkin').
    // So such a page is asked again at the end, once, and only three of them in a row end the walk. A refusal (403, 429) ends the whole read at once.
    const again = []; const ask = async (p, filter) => {
      await pause(); bump('paradox_pages'); const r = await fetchText(`https://${host}/jobs/page/${p}${filter ? `?filter%5B${filter.k}%5D%5B0%5D=${encodeURIComponent(filter.original_value)}` : ''}`); if ([403, 429].includes(r.status) || r.robots === 'disallowed') open = false;
      const l = ok(r) ? stateOfPage(r.text)?.jobSearch?.jobs : null; if (Array.isArray(l) && l.length) { take(l); return true; } bump(Array.isArray(l) ? 'paradox_blank_page' : 'paradox_page_failed'); return false;
    };
    if (blank) again.push([1, null]);
    const walk = async (n, filter, from) => {
      let bad = 0;
      for (let p = from; open && p <= Math.ceil(Math.min(n, PARADOX_WINDOW) / size) && !done(); p++) {
        if (late()) { open = false; bump('paradox_cut'); return; }
        if (await ask(p, filter)) bad = 0; else { again.push([p, filter]); if (++bad === 3) return; }
      }
    };
    if (total <= PARADOX_WINDOW || !states.length) await walk(total, null, 2);
    else { bump('paradox_split'); const turn = day % states.length; for (const s of [...states.slice(turn), ...states.slice(0, turn)]) await walk(Number(s.doc_count), s, 1); }
    for (const [p, filter] of again) { if (!open || late() || done()) break; if (await ask(p, filter)) bump('paradox_page_again'); }
  }

  const jobs = [...found.values()]; const known = map ? [...map.keys()].filter(id => !found.has(id) && held.has(id)) : [];
  for (const id of known) jobs.push({ row_id: id, seq: id, number: id, page: map.get(id), url: null, department: null, ...held.get(id) }); bump('paradox_by_map', known.length);
  const rest = owed() ?? []; const near = n => (map && n >= total * 0.98 ? 0 : Math.max(0, total - n));   // every job of the map is here: the count held one twice (Americold 170 for 169, Bath & Body Works 2,421 for 2,417)
  let short = rest.length ? Math.max(0, total - jobs.length) : near(jobs.length);
  // What only the map names is written with the title of its address, but not when it is more than the site still owes (translations), nor when the jobs belong under another board.
  if (short && rest.length && rest.length <= short + 5 && jobs.filter(j => j.url && behind(j.url)).length * 2 < jobs.length) {
    for (const id of rest) jobs.push({ row_id: id, seq: id, number: id, page: map.get(id), url: null, department: null, title: showSlug(map.get(id).split('/').at(-3)), posted: null, places: [] }); bump('paradox_no_place', rest.length); short = near(jobs.length);
  } else bump('paradox_other_language', short ? 0 : rest.length);
  bump('paradox_short', short); return { status: 200, data: { host, jobs, declared_total: total, ...(short > 0 ? { partial: true } : {}) } };
}

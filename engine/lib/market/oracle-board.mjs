/**
 * oracle-board.mjs: read every open job of an employer whose career site runs on Oracle (2026-12-29).
 *
 * MEASURED that day, one request at a time, on Marriott, Oracle, CHS, UGS, Fortinet and two UK councils (`*.fa.*.oraclecloud.com`, no robots.txt, HTTP 404):
 *   GET /hcmRestApi/resources/latest/recruitingCESites           the server's career sites: { SiteNumber, SiteURLName, SiteName, StatusCode: ORA_ACTIVE | ORA_INACTIVE }
 *   GET /hcmRestApi/resources/latest/recruitingCEJobRequisitions the site's open jobs, 200 a request at most, with date and every place, and TotalJobsCount
 * Three things the answers do not say about themselves:
 *   1. offset + limit past 10,000 answers HTTP 200 with a total of 0 and no jobs (Marriott, 11,623 jobs). A bigger site is read once per job category instead: the
 *      26 categories added up to the whole board, and none came near the limit. An empty page is never the end of a list: the total is.
 *      Dollar General (91,434 jobs, two categories of 63,868 and 21,490) needs one more cut: such a category is read once per state (`byRegion`). The server names only
 *      its ten biggest places with their numbers; the number of any other state is on the answer to a search for a town of it. A state's word as a search is no
 *      substitute: IN and OR are dropped as ordinary words and answer 0.
 *   2. a site number that does not exist also answers 200 with a total of 0, so a site counts as empty only while the server's own list says it is active.
 *   3. one server can serve several employers (Leicestershire County Council and Nottingham City Council), so a job takes its employer's name from its site.
 *
 * The board is the SERVER (`oracle:<host>`), because its sites list many of the same jobs: a job is kept once, under its requisition number.
 * Sites are the ones the public web address index names (oracle-sites.mjs). A site whose name says internal, referral or test is not read.
 */
import { BOARD_URL } from '../board-readers.mjs';
import { ORACLE_SITES } from './oracle-sites.mjs';

export const PAGE = 200;
/** Pages overlap by ten rows, so a job taken down while the list is being read cannot push another one out of sight between two pages. */
export const STEP = PAGE - 10;
export const DEPTH = 10000;
const HIDDEN = /internal|intranet|referral|\btest(ing)?\b|sandbox|\buat\b|\bdemo\b|do not use|reference only|backup|colleagues? only|employees? only/i;

const api = (host, path) => `https://${host}/hcmRestApi/resources/latest/${path}`;
export const oracleListUrl = (host, site, offset, category = null, region = null) => api(host, 'recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations'
  + `&finder=findReqs;siteNumber=${encodeURIComponent(site)},facetsList=NONE,${category ? `lastSelectedFacet=${region ? 'LOCATIONS' : 'CATEGORIES'},selectedCategoriesFacet=${encodeURIComponent(category)},` : ''}${region ? `selectedLocationsFacet=${encodeURIComponent(region)},` : ''}limit=${PAGE},offset=${offset},sortBy=POSTING_DATES_DESC`);
export const oracleCategoriesUrl = (host, site) => api(host, `recruitingCEJobRequisitions?onlyData=true&expand=categoriesFacet&finder=findReqs;siteNumber=${encodeURIComponent(site)},facetsList=CATEGORIES,limit=1,offset=0`);
export const oracleRegionsUrl = (host, site, category, town = null) => api(host, `recruitingCEJobRequisitions?onlyData=true&expand=locationsFacet&finder=findReqs;siteNumber=${encodeURIComponent(site)},facetsList=LOCATIONS,lastSelectedFacet=CATEGORIES,selectedCategoriesFacet=${encodeURIComponent(category)},${town ? `keyword=${encodeURIComponent(town)},` : ''}limit=1,offset=0`);
export const oracleJobUrl = (host, site, id) => `https://${host}/hcmUI/CandidateExperience/en/sites/${encodeURIComponent(site)}/job/${encodeURIComponent(id)}`;

/** The employer in a site's name: "Careers at Marriott" is Marriott, "CHS Career Site" is CHS, and "Candidate Experience site" names nobody (null). */
export function employerOfSite(name) {
  let s = String(name ?? '').replace(/[_|]+/g, ' ').replace(/\s+/g, ' ').trim(); let before;
  const EDGE = '(?:external|global|new|main|public|default|official|corporate|minimal|modern|redwood|oracle recruiting|careers?|jobs?|vacanc(?:y|ies)|recruitment|recruiting|candidates?|candidate experience|experience|opportunities|employment|sites?|page|portal|cent(?:er|re)|website|web|cs|cx|cxs|ce)';
  do { before = s; s = s.replace(new RegExp(`^(?:welcome to|work(?:ing)? (?:at|with|for)|join|(?:careers?|jobs?|vacancies|life|opportunities) (?:at|with|in)|the)\\s+`, 'i'), '')
    .replace(new RegExp(`[\\s,:-]+${EDGE}(?:\\s*\\d{0,4})?$`, 'i'), '').replace(new RegExp(`^${EDGE}[\\s,:-]+`, 'i'), '').replace(/^[\s,:-]+|[\s,:-]+$/g, ''); } while (s !== before);
  s = s.replace(/^for\s.*$/i, '');
  return !s || /^\d*$/.test(s) || new RegExp(`^${EDGE}\\s*\\d*$`, 'i').test(s) ? null : s;
}
/** What a server is called while its sites name nobody: the employer's own word in the server's name (`cargolux-iajigs.fa...`), else said as unnamed, never a guess. */
export const oracleFallbackName = host => { const own = /^([a-z]{3,})-i[a-z]{5}\./.exec(host)?.[1]; return own ? own[0].toUpperCase() + own.slice(1) : `Unnamed employer (Oracle ${String(host).split('.')[0].replace(/^fa-|-saasfaprod\d+$/g, '')})`; };

/** How many jobs a list may be short of its own total and still be whole: Oracle counts up to five it does not list on a big board (measured 2026-12-13). */
const slack = total => Math.min(5, Math.floor(total * 0.02));
const slim = (r, site, name) => ({ id: String(r.Id), title: r.Title, posted: r.PostedDate ?? null, site, ...(name ? { name } : {}),
  places: [...new Set([r.PrimaryLocation, ...(r.secondaryLocations ?? []).map(x => x?.Name), /remote/i.test(r.WorkplaceType ?? '') ? 'Remote' : null].filter(Boolean).map(String))] });

/**
 * One server, whole. `fetchJson(url)` answers { status, data, robots, error }. A refusal of the first request is the board's answer; a failure after it leaves what was
 * read, marked `partial`, so the merge closes nothing.
 */
export async function readOracleBoard(host, c, fetchJson, { sites = ORACLE_SITES[host], pause = async () => {}, deadlineAt = Infinity, now = Date.now } = {}) {
  const bump = (k, n = 1) => { c[k] = (c[k] || 0) + n; };
  const first = await fetchJson(BOARD_URL.oracle(host)); if (first.status !== 200 || first.robots === 'disallowed') return first;
  if (!Array.isArray(first.data?.items)) return { ...first, data: null, error: 'the server answered without a list of career sites' };
  const listed = first.data.items.map(s => ({ number: String(s.SiteNumber), path: s.SiteURLName || null, name: s.SiteName ?? '', active: s.StatusCode === 'ORA_ACTIVE' }));
  const find = s => listed.find(l => [l.number, l.path].some(x => x && x.toLowerCase() === s.toLowerCase()));
  const wanted = new Map(); let unsure = false; let shut = 0;   // `shut`: a site we knew that the server's whole list marks inactive, or no longer has: its jobs are offered nowhere
  for (const s of sites ?? listed.filter(l => l.active).slice(0, 1).map(l => l.number)) {
    const l = find(s); if (!l) { bump('oracle_sites_not_listed'); if (first.data.hasMore) unsure = true; else shut++; continue; }
    if (!l.active) { bump('oracle_sites_inactive'); shut++; continue; }
    if (HIDDEN.test(l.name)) { bump('oracle_sites_hidden'); continue; }
    wanted.set(l.number, l);
  }
  bump('oracle_sites_active_unasked', listed.filter(l => l.active && !wanted.has(l.number)).length);
  const jobs = new Map(); let partial = unsure || !(wanted.size || shut); let declared = null; let last = null;
  const page = async (site, offset, category, region) => { if (now() > deadlineAt) return null; await pause(); const r = await fetchJson(oracleListUrl(host, site, offset, category, region)); last = r; bump('oracle_pages'); const i = r.status === 200 ? r.data?.items?.[0] : null; return i && Array.isArray(i.requisitionList) ? { total: Number(i.TotalJobsCount) || 0, rows: i.requisitionList } : null; };
  /** One list, by its own total. Returns the rows it named, and whether that is all of them. */
  const readList = async (l, category, p0 = null, region = null) => {
    const seen = new Set(); let total = null; const top = () => Math.min(total, DEPTH);
    for (let offset = 0; total === null || offset < top(); offset += STEP) {
      const at = Math.min(offset, DEPTH - PAGE); const p = offset === 0 && p0 ? p0 : await page(l.number, at, category, region); if (!p) return { seen, total, whole: false };
      if (total === null) total = p.total; else if (!p.rows.length) return { seen, total, whole: seen.size >= total - slack(total) };   // an empty page says nothing about the end: the total does
      for (const r of p.rows) if (r?.Id != null) { seen.add(String(r.Id)); if (!jobs.has(String(r.Id))) jobs.set(String(r.Id), slim(r, l.path ?? l.number, employerOfSite(l.name))); }
      if (at + PAGE >= total || at !== offset) break;
    }
    return { seen, total, whole: seen.size >= total - slack(total) };
  };
  /** A category past the limit, once per state (or province, or country) its jobs name; `top` is what its own first 10,000 gave. */
  const byRegion = async (l, category, top) => {
    const towns = new Map(); const seen = new Set(top.seen); const numbers = new Map(); bump('oracle_categories_by_region');
    const note = id => { for (const p of jobs.get(id)?.places ?? []) { const i = p.indexOf(', '); if (i < 0) continue; const r = p.slice(i + 2); if (!towns.has(r)) towns.set(r, new Set()); if (towns.get(r).size < 3) towns.get(r).add(p.slice(0, i)); } };
    const learn = async town => { await pause(); const f = await fetchJson(oracleRegionsUrl(host, l.number, category, town)); bump('oracle_region_searches'); for (const x of f.status === 200 ? f.data?.items?.[0]?.locationsFacet ?? [] : []) if (x?.Name && x.Id != null) numbers.set(x.Name, String(x.Id)); };
    for (const id of top.seen) note(id);
    await learn(null); const done = new Set();
    for (let more = true; more && now() <= deadlineAt;) {   // a state first met while another was read is asked too
      more = false;
      for (const [r, names] of towns) {
        if (done.has(r) || now() > deadlineAt) continue; done.add(r); more = true;
        for (const town of names) { if (numbers.has(r) || now() > deadlineAt) break; await learn(town); }
        if (!numbers.has(r)) { bump('oracle_regions_without_number'); continue; }
        for (const id of (await readList(l, category, null, numbers.get(r))).seen) if (!seen.has(id)) { seen.add(id); note(id); }
      }
    }
    return { seen, total: top.total, whole: seen.size >= top.total - slack(top.total) };
  };
  for (const l of wanted.values()) {
    const p0 = await page(l.number, 0); if (!p0) { partial = true; bump('oracle_sites_failed'); if (last?.status === 429 || last?.robots === 'disallowed') break; continue; }
    declared = Math.max(declared ?? 0, p0.total); if (!p0.total) { bump('oracle_sites_empty'); continue; }
    if (p0.total <= DEPTH) { const r = await readList(l, null, p0); if (!r.whole) { partial = true; bump('oracle_sites_short'); } continue; }
    await pause(); const f = await fetchJson(oracleCategoriesUrl(host, l.number)); const cats = f.status === 200 ? f.data?.items?.[0]?.categoriesFacet ?? [] : [];
    const all = new Set(); let whole = cats.length > 0; bump('oracle_sites_by_category');
    for (const k of cats) { let r = await readList(l, String(k.Id)); if (r.total > DEPTH) r = await byRegion(l, String(k.Id), r); whole &&= r.whole; for (const id of r.seen) all.add(id); if (now() > deadlineAt) { whole = false; break; } }
    if (!cats.length) for (const id of (await readList(l, null, p0)).seen) all.add(id);
    if (!whole || all.size < p0.total - slack(p0.total)) { partial = true; bump('oracle_sites_short'); }
  }
  // nothing was read because the server refused or failed: that is the answer, not an empty board
  if (!jobs.size && partial && last && last.status !== 200) return last;
  bump('oracle_jobs', jobs.size); if (jobs.size && ![...jobs.values()].some(j => j.name)) bump('oracle_unnamed_boards');
  return { status: 200, data: { host, jobs: [...jobs.values()], declared_total: Math.max(declared ?? 0, partial ? 0 : jobs.size), ...(partial ? { partial: true } : {}) } };
}

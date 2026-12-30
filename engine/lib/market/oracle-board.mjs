/**
 * oracle-board.mjs: read every open job of an employer whose career site runs on Oracle (2026-12-29).
 *
 * MEASURED that day, one request at a time, on Marriott, Oracle, CHS, UGS, Fortinet and two UK councils (`*.fa.*.oraclecloud.com`, no robots.txt, HTTP 404):
 *   GET /hcmRestApi/resources/latest/recruitingCESites           the server's career sites: { SiteNumber, SiteURLName, SiteName, StatusCode: ORA_ACTIVE | ORA_INACTIVE }
 *   GET /hcmRestApi/resources/latest/recruitingCEJobRequisitions the site's open jobs, 200 a request at most, with date and every place, and TotalJobsCount
 * Five things the answers do not say about themselves:
 *   1. offset + limit past 10,000 answers HTTP 200 with a total of 0 and no jobs (Marriott, 11,623 jobs). A bigger site is read once per job category instead: the
 *      26 categories added up to the whole board, and none came near the limit. An empty page is never the end of a list: the total is.
 *      Dollar General (91,434 jobs, two categories of 63,868 and 21,490) is read once per state instead (`byRegion`), without a category, so a job that carries none
 *      is found too: one Indian board had 494 of 14,631 such jobs. The server names only its ten biggest places with their numbers; the number of
 *      any other state is on the answer to a search for a town of it. A state's word as a search is no substitute: IN and OR are dropped as ordinary words and answer 0.
 *      There is no oldest-first order: POSTING_DATES_ASC answers, in another order that is not one (2026-12-30).
 *   2. a site number that does not exist also answers 200 with a total of 0, so a site counts as empty only while the server's own list says it is active.
 *   3. the total counts jobs the site does not show, and an offset counts them too: asked for all 124 a site answered 55, and from the 55th on 15 of the same 55
 *      (2026-12-30, five sites). So a list is whole when every position of it was answered, not when the rows reach the total.
 *   4. two sites of one server can be one list under two names (Dollar General and pOpshelf, 91,433 jobs each): it is read once.
 *   5. one server can serve several employers (Leicestershire County Council and Nottingham City Council), so a job takes its employer's name from its site.
 *
 * The board is the SERVER (`oracle:<host>`), because its sites list many of the same jobs: a job is kept once, under its requisition number.
 * Sites are the ones the public web address index names (oracle-sites.mjs). A site whose name says internal, referral or test is not read.
 */
import { nameOfBoard } from './name-in-text.mjs';
import { BOARD_URL } from '../board-readers.mjs';
import { ORACLE_SITES } from './oracle-sites.mjs';

export const PAGE = 200;
/** Pages overlap by ten rows, so a job taken down while the list is being read cannot push another one out of sight between two pages. */
export const STEP = PAGE - 10;
export const DEPTH = 10000;
const HIDDEN = /internal|intranet|referral|\btest(ing)?\b|sandbox|\buat\b|\bdemo\b|do not use|reference only|backup|colleagues? only|employees? only/i;

const api = (host, path) => `https://${host}/hcmRestApi/resources/latest/${path}`;
export const oracleListUrl = (host, site, offset, category = null, region = null) => api(host, 'recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations'
  + `&finder=findReqs;siteNumber=${encodeURIComponent(site)},facetsList=NONE,${category ? `lastSelectedFacet=${region ? 'LOCATIONS' : 'CATEGORIES'},selectedCategoriesFacet=${encodeURIComponent(category)},` : ''}${region ? `${category ? '' : 'lastSelectedFacet=LOCATIONS,'}selectedLocationsFacet=${encodeURIComponent(region)},` : ''}limit=${PAGE},offset=${offset},sortBy=POSTING_DATES_DESC`);
export const oracleCategoriesUrl = (host, site) => api(host, `recruitingCEJobRequisitions?onlyData=true&expand=categoriesFacet&finder=findReqs;siteNumber=${encodeURIComponent(site)},facetsList=CATEGORIES,limit=1,offset=0`);
export const oracleRegionsUrl = (host, site, town = null) => api(host, `recruitingCEJobRequisitions?onlyData=true&expand=locationsFacet&finder=findReqs;siteNumber=${encodeURIComponent(site)},facetsList=LOCATIONS,${town ? `keyword=${encodeURIComponent(town)},` : ''}limit=1,offset=0`);
const DETAIL_TEXT = ['CorporateDescriptionStr', 'OrganizationDescriptionStr', 'ExternalDescriptionStr', 'ExternalResponsibilitiesStr', 'ExternalQualificationsStr'];
export const oracleDetailUrl = (host, site, id) => api(host, `recruitingCEJobRequisitionDetails?finder=ById;Id=${encodeURIComponent(id)},siteNumber=${encodeURIComponent(site)}&onlyData=true&expand=all`);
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
export async function readOracleBoard(host, c, fetchJson, { sites = ORACLE_SITES[host], pause = async () => {}, deadlineAt = Infinity, now = Date.now, named = null, day } = {}) {   // named: what the lake already calls this server's employer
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
  const refused = () => last?.status === 429 || last?.robots === 'disallowed';   // a server that refused is not asked again in this run
  const page = async (site, offset, category, region) => { if (now() > deadlineAt || refused()) return null; await pause(); const r = await fetchJson(oracleListUrl(host, site, offset, category, region)); last = r; bump('oracle_pages'); const i = r.status === 200 ? r.data?.items?.[0] : null; return i && Array.isArray(i.requisitionList) ? { total: Number(i.TotalJobsCount) || 0, rows: i.requisitionList } : null; };
  /** One list. Returns the rows it named, whether every position of it was answered, and how many jobs its total counts that the site does not show. */
  const readList = async (l, category = null, p0 = null, region = null, pages = Infinity) => {
    const seen = new Set(); let total = null; let n = 0; const end = whole => { const hidden = whole ? Math.max(0, total - seen.size) : 0; if (hidden) bump('oracle_jobs_not_shown', hidden); return { seen, total, whole, hidden }; };
    for (let offset = 0; total === null || offset < Math.min(total, DEPTH); offset += STEP) {
      if (n++ >= pages) return end(false);
      const at = Math.min(offset, DEPTH - PAGE); const p = offset === 0 && p0 ? p0 : await page(l.number, at, category, region); if (!p) return end(false);
      if (total === null) total = p.total;
      if (!p.rows.length) return end(seen.size >= total - slack(total) || (offset === 0 && total <= 5));   // an empty page says nothing about the end: the total does
      for (const r of p.rows) if (r?.Id != null) { seen.add(String(r.Id)); if (!jobs.has(String(r.Id))) jobs.set(String(r.Id), slim(r, l.path ?? l.number, employerOfSite(l.name))); }
      if (at + PAGE >= total || at !== offset) break;
    }
    return end(total <= DEPTH);
  };
  /** A site past the limit, once per state (or province, or country) its jobs name, beginning with the jobs already in `all`. Returns the hidden jobs counted. */
  const byRegion = async (l, all, cats) => {
    const towns = new Map(); const numbers = new Map(); let hidden = 0; bump('oracle_sites_by_region');
    const note = id => { for (const p of jobs.get(id)?.places ?? []) { const i = p.indexOf(', '); if (i < 0) continue; const r = p.slice(i + 2); if (!towns.has(r)) towns.set(r, new Set()); if (towns.get(r).size < 3) towns.get(r).add(p.slice(0, i)); } };
    const learn = async town => { if (refused()) return; await pause(); const f = await fetchJson(oracleRegionsUrl(host, l.number, town)); last = f; bump('oracle_region_searches'); for (const x of f.status === 200 ? f.data?.items?.[0]?.locationsFacet ?? [] : []) if (x?.Name && x.Id != null) numbers.set(x.Name, { id: String(x.Id), n: town ? 0 : Number(x.TotalCount) || 0 }); };
    const add = r => { hidden += r.hidden; for (const id of r.seen) if (!all.has(id)) { all.add(id); note(id); } };
    for (const id of all) note(id);
    await learn(null); const done = new Set(); const readWhole = new Set(); const under = r => r.slice(r.indexOf(', ') + 2);
    for (let more = true; more && now() <= deadlineAt;) {   // a state first met while another was read is asked too
      more = false;
      for (const [r, names] of towns) {
        if (done.has(r) || now() > deadlineAt) continue; done.add(r); more = true;
        for (const town of names) { if (numbers.has(r) || now() > deadlineAt) break; await learn(town); }
        const at = numbers.get(r); if (!at) { bump('oracle_regions_without_number'); continue; }
        if (at.n > DEPTH && !r.includes(', ')) { bump('oracle_countries_past_limit'); continue; }   // the whole country: its states are read
        const got = await readList(l, null, null, at.id); add(got); readWhole.add(r);
        if (got.total > DEPTH && r.includes(', ')) for (const k of cats) add(await readList(l, String(k.Id), null, at.id));   // a state past the limit: once per category
      }
      // a place the server named that no job read so far led to, unless it is a town of a state already read
      if (!more) for (const r of numbers.keys()) if (!done.has(r) && !readWhole.has(under(r)) && !towns.has(r)) { towns.set(r, new Set()); more = true; }
    }
    return hidden;
  };
  /** A site past the limit: by category while each one fits, by state when one does not or when jobs without a category are missing. */
  const readBig = async (l, p0) => {
    await pause(); const f = await fetchJson(oracleCategoriesUrl(host, l.number)); const cats = f.status === 200 ? f.data?.items?.[0]?.categoriesFacet ?? [] : []; bump('oracle_sites_by_category');
    const all = new Set(); let hidden = 0; const add = r => { for (const id of r.seen) all.add(id); return r.hidden; };   // `hidden` is one route's count, never two routes' added up: that would hide missing jobs
    const whole = () => all.size + hidden >= p0.total - slack(p0.total); const late = () => now() > deadlineAt || refused();
    const fits = k => (Number(k.TotalCount) || 0) <= DEPTH; const byCategory = async () => { let n = 0; for (const k of cats) if (fits(k) && !late()) n += add(await readList(l, String(k.Id))); hidden = Math.max(hidden, n); };
    const first = cats.length > 0 && cats.every(fits); if (first) await byCategory();
    if (!whole() && !late()) { if (!all.size) add(await readList(l, null, p0, null, 5)); hidden = Math.max(hidden, await byRegion(l, all, cats)); }
    if (!whole() && !late() && !first) await byCategory();
    if (!whole() && !late()) add(await readList(l, null, p0));   // what is left has neither: the newest 10,000 hold some of it
    return whole();
  };
  const lists = [];
  for (const l of wanted.values()) {
    const p0 = await page(l.number, 0); if (!p0) { partial = true; bump('oracle_sites_failed'); if (refused()) break; continue; }
    declared = Math.max(declared ?? 0, p0.total); if (!p0.total) { bump('oracle_sites_empty'); continue; }
    const ids = new Set(p0.rows.map(r => String(r?.Id))); const same = o => { const strict = p0.total <= DEPTH; return p0.total > PAGE && Math.abs(o.p0.total - p0.total) <= (strict ? 0 : 5) && [...ids].filter(i => !o.ids.has(i)).length <= (strict ? 0 : 3); };
    if (lists.some(same)) { bump('oracle_sites_same_list'); continue; }
    lists.push({ l, p0, ids });
  }
  for (const { l, p0 } of lists) if (!(p0.total <= DEPTH ? (await readList(l, null, p0)).whole : await readBig(l, p0))) { partial = true; bump('oracle_sites_short'); }
  // nothing was read because the server refused or failed: that is the answer, not an empty board
  if (!jobs.size && partial && last && last.status !== 200) return last;
  if (jobs.size && ![...jobs.values()].some(j => j.name)) {   // no career site of this server names the employer: its jobs do
    const number = new Map([...wanted.values()].map(l => [l.path ?? l.number, l.number]));
    const says = named ?? await nameOfBoard([...jobs.values()], async j => { if (now() > deadlineAt || refused()) return false; await pause(); const r = await fetchJson(oracleDetailUrl(host, number.get(j.site) ?? j.site, j.id)); last = r; const d = r.status === 200 ? r.data?.items?.[0] : null;
      return refused() ? false : d ? DETAIL_TEXT.map(k => d[k]).filter(Boolean).join('<br>') : null; }, { day, count: bump });
    if (says) for (const j of jobs.values()) j.name = says;
  }
  bump('oracle_jobs', jobs.size); if (jobs.size && ![...jobs.values()].some(j => j.name)) bump('oracle_unnamed_boards');
  return { status: 200, data: { host, jobs: [...jobs.values()], declared_total: partial ? declared ?? 0 : jobs.size, ...(partial ? { partial: true } : {}) } };
}

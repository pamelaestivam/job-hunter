/**
 * Lidl's career sites (2026-12-30): one program in every country, and every site answers its own search at /api/v1/search, 100 jobs to a page. Germany 14,689 jobs, the Netherlands 1,421, 21 sites together
 * about 18,000, none of them held: they were listed as SuccessFactors sites, whose file of jobs they do not have.
 *   general={"page":2,"resultsPerPage":100} -> { jobs: [{ requisitionId, title, company, location: { city, state, country }, onlineFrom, availableLanguages: [{ href }] }], meta: { totalCount } }
 */
import { decodeEntities } from '../html.mjs';
import { countryName, employerSlug } from './open-boards.mjs';

export const SCHWARZ_PAGE = 100;
export const schwarzUrl = (host, page) => `https://${host}/api/v1/search?general=${encodeURIComponent(JSON.stringify({ page, resultsPerPage: SCHWARZ_PAGE }))}`;

/** -> { jobs, total, short } or an answer of fetchText that ended the read before the first page. */
export async function readSchwarzList(host, fetchText, { pause = async () => {}, late = () => false } = {}) {
  const jobs = new Map(); let total = null;
  for (let page = 1; total === null || (page - 1) * SCHWARZ_PAGE < total; page++) {
    if (page > 1) { if (late()) break; await pause(); } const r = await fetchText(schwarzUrl(host, page)); let d = null; try { d = JSON.parse(r.text); } catch { /* below */ }
    if (r.status !== 200 || !Array.isArray(d?.jobs) || !Number.isInteger(d.meta?.totalCount)) { if (page === 1) return { answer: r }; break; }
    total = d.meta.totalCount; const before = jobs.size;
    for (const j of d.jobs) {
      const id = String(j.requisitionId ?? ''), title = String(j.title ?? '').replace(/\s+/g, ' ').trim(); if (!/^\d+$/.test(id) || !title) continue; const l = j.location ?? {}; let path = null; try { path = new URL((j.availableLanguages ?? []).find(x => x?.href)?.href).pathname; } catch { /* no page of its own */ }
      const at = [l.city, l.state, l.country && countryName(l.country)].map(x => String(x ?? '').trim()).filter(Boolean).join(', ');   // the link names a sister site (jobs.kaufland.de); the page is on this one
      jobs.set(id, { id, title, url: `https://${host}${path ?? `/suche?query=${id}`}`, department: j.employmentArea || null, posted: /^\d{4}-\d\d-\d\d/.exec(j.onlineFrom ?? '')?.[0] ?? null, places: at ? [at] : [] });
    }
    if (jobs.size === before) break;
  }
  return { jobs: [...jobs.values()], total, short: Math.max(0, total - jobs.size) };
}

/**
 * Deutsche Bank (2026-12-30): its career site draws its jobs from a service of its own (BeeSite), which hands over the whole list in one answer: 1,754 jobs in 35 countries, 1.1 MB. The words are English
 * only when the language is written "EN"; "en" is answered in German. A job whose application goes to the bank's Workday board is held there already (1,310 of them) and is left out here.
 */
export const beesiteUrl = () => `https://api-deutschebank.beesite.de/search/?data=${encodeURIComponent(JSON.stringify({ LanguageCode: 'EN', SearchParameters: { FirstItem: 1, CountItem: 9999, MatchedObjectDescriptor: ['PositionID', 'PositionTitle', 'PositionLocation.CountryName', 'PositionLocation.CityName', 'PublicationStartDate', 'JobCategory.Name', 'ApplyURI'] }, SearchCriteria: [] }))}`;
export async function readBeesiteList(host, fetchText, { count = () => {} } = {}) {
  const r = await fetchText(beesiteUrl()); let d = null; try { d = JSON.parse(r.text).SearchResult; } catch { /* below */ } if (r.status !== 200 || !Array.isArray(d?.SearchResultItems) || !Number.isInteger(d.SearchResultCountAll)) return { answer: r };
  const jobs = new Map(); let there = 0; const said = x => String(x ?? '').replace(/\s+/g, ' ').trim();
  for (const { MatchedObjectDescriptor: j = {} } of d.SearchResultItems) {
    const id = said(j.PositionID), title = said(j.PositionTitle); if (!/^\d+$/.test(id) || !title) continue; if ([j.ApplyURI ?? []].flat().some(u => /\.myworkdayjobs\.com\//.test(u))) { there++; continue; }
    jobs.set(id, { id, title, url: `https://${host}/professionals/search-roles/#/professional/job/${id}`, department: [j.JobCategory ?? []].flat()[0]?.Name || null, posted: /^\d{4}-\d\d-\d\d/.exec(j.PublicationStartDate ?? '')?.[0] ?? null,
      places: [...new Set([j.PositionLocation ?? []].flat().map(p => [p.CityName, p.CountryName].map(said).filter(Boolean).join(', ')).filter(Boolean))] });
  }
  count('happydance_on_other_board', there); const total = d.SearchResultCountAll - there; return { jobs: [...jobs.values()], total, short: Math.max(0, total - jobs.size) };
}

/** Tencent (2026-12-30): the service its own career site asks, 1,880 jobs with their text, 500 to a page. Its Workday board, which held 318 of them, asks not to be read since 2026-12-29.
 *  The day it gives is that of the last change, not of the posting, so none is taken. */
export const TENCENT_PAGE = 500;
export const tencentUrl = page => `https://careers.tencent.com/tencentcareer/api/post/Query?pageIndex=${page}&pageSize=${TENCENT_PAGE}&language=en-us&area=`;
export async function readTencentList(host, fetchText, { pause = async () => {}, late = () => false } = {}) {
  const jobs = new Map(); let total = null; const said = x => String(x ?? '').replace(/\s+/g, ' ').trim();
  for (let page = 1; total === null || (page - 1) * TENCENT_PAGE < total; page++) {
    if (page > 1) { if (late()) break; await pause(); } const r = await fetchText(tencentUrl(page)); let d = null; try { d = JSON.parse(r.text).Data; } catch { /* below */ }
    if (r.status !== 200 || !Array.isArray(d?.Posts) || !Number.isInteger(d.Count)) { if (page === 1) return { answer: r }; break; } total = d.Count; const before = jobs.size;
    for (const j of d.Posts) {
      const id = said(j.PostId), title = said(j.RecruitPostName); if (!/^\d+$/.test(id) || !title) continue;
      jobs.set(id, { id, title, url: `https://${host}/jobdesc.html?postId=${id}`, department: said(j.CategoryName) || null, posted: null, places: [[j.LocationName, j.CountryName].map(said).filter((x, i, a) => x && a.indexOf(x) === i).join(', ')].filter(Boolean) });
    }
    if (jobs.size === before) break;
  }
  return { jobs: [...jobs.values()], total, short: Math.max(0, total - jobs.size) };
}

/**
 * governmentjobs.com (2026-12-30): NEOGOV, the hiring system of American cities, counties, states, water districts, colleges and school districts, shows the open jobs of all of them in one list, ten to a
 * page: 31,532 jobs, none of them held. Its robots.txt refused every reader until 2026-12-03 and has not existed since 2026-12-25. Oldest first, so what is posted during the read lands at the end. When the
 * total falls, a job before this page was taken down and every later one moved up by one: the page before is asked again. One page that fails is asked again, then left out; a refusal ends the read.
 */
export const NEOGOV_PAGE = 10;
export const neogovUrl = (host, page) => `https://${host}/jobs?page=${page}&sort=date&isDescendingSort=False`;
export async function readNeogovList(host, fetchText, { pause = async () => {}, late = () => false, count = () => {} } = {}) {
  const jobs = new Map(); let total = null; let again = 0; let lost = 0; const said = x => decodeEntities(String(x ?? '')).replace(/\s+/g, ' ').trim();
  for (let page = 1; total === null || (page - 1) * NEOGOV_PAGE < total; page++) {
    if (page > 1) { if (late()) break; await pause(); } const r = await fetchText(neogovUrl(host, page), { listOnly: true }); const n = Number(/>\s*(\d+) jobs found/.exec(r.text ?? '')?.[1] ?? NaN);
    if (r.status !== 200 || !Number.isInteger(n)) { if (page === 1 && !again) return { answer: r }; if ([401, 403, 429].includes(r.status) || r.robots === 'disallowed' || lost > 20) break; if (again !== page) { again = page; page--; continue; } lost++; count('neogov_pages_lost'); continue; }
    const fell = total !== null && n < total; total = n;
    for (const [tag] of r.text.matchAll(/<li class="job-item"[^>]*>/g)) {
      const at = k => said(new RegExp(` data-job-${k}="([^"]*)"`).exec(tag)?.[1]); const id = at('id'), title = at('title'), name = at('employer'); if (!/^\d+-\d+$/.test(id) || !title || !name || name === 'Dell') continue;   // the one job of "Dell" is the vendor's own trial
      const path = new RegExp(`href="(/jobs/${id}/[^"?#]*)`).exec(r.text)?.[1] ?? `/jobs/${id}`; jobs.set(id, { id, title, url: `https://${host}${path}`, department: at('department') || at('category') || null, posted: null, places: [at('location')].filter(Boolean), name, employer_id: employerSlug(name) });
    }
    if (fell && page > 1 && again !== page) { again = page; page -= 2; count('neogov_steps_back'); }
  }
  return { jobs: [...jobs.values()], total, short: Math.max(0, total - jobs.size) };
}

/** `list` of a site in NAMED_JOBS -> its reader. */
export const OWN_LISTS = Object.freeze({ schwarz: readSchwarzList, beesite: readBeesiteList, tencent: readTencentList, neogov: readNeogovList });

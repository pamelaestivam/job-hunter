/**
 * Lidl's career sites (2026-12-30): one program in every country, and every site answers its own search at /api/v1/search, 100 jobs to a page. Germany 14,689 jobs, the Netherlands 1,421, 21 sites together
 * about 18,000, none of them held: they were listed as SuccessFactors sites, whose file of jobs they do not have.
 *   general={"page":2,"resultsPerPage":100} -> { jobs: [{ requisitionId, title, company, location: { city, state, country }, onlineFrom, availableLanguages: [{ href }] }], meta: { totalCount } }
 */
import { decodeEntities, htmlToText } from '../html.mjs';
import { countryName, employerSlug } from './open-boards.mjs';
import { readHireologyList, readJobscoreList } from './tenant-map-board.mjs';

export const SCHWARZ_PAGE = 100;
/** `base`: a site in several languages answers its pages only under one of them (team.lidl.ch, 2027-01-02: without "/de" every page was the first, 17 of 261 jobs). */
export const SCHWARZ_LANGUAGES = Object.freeze(['/de', '/fr', '/nl', '/en']);
export const schwarzUrl = (host, page, base = '') => `https://${host}${base}/api/v1/search?general=${encodeURIComponent(JSON.stringify({ page, resultsPerPage: SCHWARZ_PAGE }))}`;

/** -> { jobs, total, short } or an answer of fetchText that ended the read before the first page. */
export async function readSchwarzList(host, fetchText, { pause = async () => {}, late = () => false } = {}) {
  const jobs = new Map(); let total = null; let base = ''; const ask = async (page, at) => { const r = await fetchText(schwarzUrl(host, page, at)); let d = null; try { d = JSON.parse(r.text); } catch { /* below */ } return { r, d }; };
  for (let page = 1; total === null || (page - 1) * SCHWARZ_PAGE < total; page++) {
    if (page > 1) { if (late()) break; await pause(); } let { r, d } = await ask(page, base);
    if (page === 1 && d?.meta?.resultsPerPage < SCHWARZ_PAGE && d.meta.totalCount > d.meta.resultsPerPage) for (const at of SCHWARZ_LANGUAGES) { if (late()) break; await pause(); const x = await ask(1, at); if (x.r.status === 200 && Array.isArray(x.d?.jobs) && x.d.meta?.resultsPerPage === SCHWARZ_PAGE) { base = at; r = x.r; d = x.d; break; } if ([403, 429].includes(x.r.status)) break; }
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
 * page: 31,532 jobs, none of them held. Its robots.txt refused every reader until 2026-12-03 and has not existed since 2026-12-25. When the
 * total falls, a job before this page was taken down and every later one moved up by one: the page before is asked again. One page that fails is asked again, then left out; a refusal ends the read.
 *
 * By TITLE since 2027-01-02. By date, hundreds of jobs share a day and the site changes their order during the hour a read takes: 3,031 pages held 2,500 jobs twice and missed 2,273 of 30,062, most of them
 * of the last days (two reads a day apart held 30,147 together). Few jobs share a title. What is still short afterwards is looked for from the newest day back, until the count is met or sixty pages bring nothing.
 */
export const NEOGOV_PAGE = 10;
export const neogovUrl = (host, page, newest = false) => `https://${host}/jobs?page=${page}&sort=${newest ? 'date' : 'PositionTitle'}&isDescendingSort=${newest ? 'True' : 'False'}`;
export async function readNeogovList(host, fetchText, { pause = async () => {}, late = () => false, count = () => {} } = {}) {
  const jobs = new Map(); let total = null; let again = 0; let lost = 0; const said = x => decodeEntities(String(x ?? '')).replace(/\s+/g, ' ').trim();
  const read = text => { const before = jobs.size;
    for (const [tag] of text.matchAll(/<li class="job-item"[^>]*>/g)) {
      const at = k => said(new RegExp(` data-job-${k}="([^"]*)"`).exec(tag)?.[1]); const id = at('id'), title = at('title'), name = at('employer'); if (!/^\d+-\d+$/.test(id) || !title || !name || name === 'Dell') continue;   // the one job of "Dell" is the vendor's own trial
      const path = new RegExp(`href="(/jobs/${id}/[^"?#]*)`).exec(text)?.[1] ?? `/jobs/${id}`; jobs.set(id, { id, title, url: `https://${host}${path}`, department: at('department') || at('category') || null, posted: null, places: [at('location')].filter(Boolean), name, employer_id: employerSlug(name) });
    } return jobs.size - before; };
  let ended = false; const stated = text => Number(/>\s*(\d+) jobs found/.exec(text ?? '')?.[1] ?? NaN); const refused = r => [401, 403, 429].includes(r.status) || r.robots === 'disallowed';
  for (let page = 1; total === null || (page - 1) * NEOGOV_PAGE < total; page++) {
    if (page > 1) { if (late()) break; await pause(); } const r = await fetchText(neogovUrl(host, page), { listOnly: true }); const n = stated(r.text);
    if (r.status !== 200 || !Number.isInteger(n)) { if (page === 1 && !again) return { answer: r }; if (refused(r) || lost > 20) { ended = true; break; } if (again !== page) { again = page; page--; continue; } lost++; count('neogov_pages_lost'); continue; }
    const fell = total !== null && n < total; total = n;
    read(r.text);
    if (fell && page > 1 && again !== page) { again = page; page -= 2; count('neogov_steps_back'); }
  }
  for (let page = 1, idle = 0; !ended && !late() && total - jobs.size > Math.max(2, total * 0.002) && idle < 60 && (page - 1) * NEOGOV_PAGE < total; page++) {
    await pause(); const r = await fetchText(neogovUrl(host, page, true), { listOnly: true }); if (refused(r)) break; const n = r.status === 200 ? stated(r.text) : NaN; if (!Number.isInteger(n)) { idle += 10; continue; }
    total = n; const more = read(r.text); idle = more ? 0 : idle + 1; count('neogov_newest_pages'); count('neogov_newest_found', more);
  }
  return { jobs: [...jobs.values()], total, short: Math.max(0, total - jobs.size) };
}

/**
 * Amazon (2027-01-01): its own search answers 100 jobs at a time and stops at 10,000, so each of its 37 job categories is read, the largest of which has 3,395: 20,341 jobs. Every job is in one category, and the
 * first answer says how many each has, which is the number the read is held against. The same answer's countries add up to the same jobs; towns do not (one job, several towns).
 * A category is asked for BY THE NAME THE SITE SHOWS. Its page address is a word of its own that cannot be worked out from the name (Applied Science is machine-learning-science, PR is
 * public-relations): the first read used a guessed word, five categories answered 0 and 1,685 jobs were missing. By name all 37 answer their own number (measured 2027-01-01).
 * A category that says 0 after the site counted jobs in it is asked once more by the worked-out word, then counted as unread.
 */
export const AMAZON_PAGE = 100;
export const amazonUrl = (host, category, offset) => `https://${host}/en/search.json?base_query=&sort=recent&result_limit=${category ? AMAZON_PAGE : 1}&offset=${offset}${category ? `&category%5B%5D=${encodeURIComponent(category)}` : '&facets%5B%5D=category'}`;
export const amazonSlug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const monthDay = x => { const at = Date.parse(`${x ?? ''} UTC`); return Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : null; };
export async function readAmazonList(host, fetchText, { pause = async () => {}, late = () => false, count = () => {}, wants = () => false } = {}) {
  const ask = async u => { const r = await fetchText(u); let d = null; try { d = JSON.parse(r.text); } catch { /* below */ } return { r, d: r.status === 200 && Number.isInteger(d?.hits) ? d : null }; };
  const first = await ask(amazonUrl(host, null, 0)); const cats = (first.d?.facets?.category_facet ?? []).flatMap(x => Object.entries(x)); if (!cats.length) return { answer: first.r };
  const jobs = new Map(); const said = x => String(x ?? '').replace(/\s+/g, ' ').trim(); let total = 0; let refused = false;
  for (const [name, n] of cats) {
    total += Number(n); let got = 0; let word = name;
    for (let at = 0, hits = Number(n); at < hits && !refused && !late(); at += AMAZON_PAGE) {
      await pause(); let a = await ask(amazonUrl(host, word, at)); if (!a.d && ![401, 403, 429].includes(a.r.status) && a.r.robots !== 'disallowed') { await pause(); a = await ask(amazonUrl(host, word, at)); }
      if (a.d?.hits === 0 && at === 0 && word === name) { word = amazonSlug(name); await pause(); a = await ask(amazonUrl(host, word, at)); }
      if (!a.d) { count('amazon_pages_lost'); refused = [401, 403, 429].includes(a.r.status) || a.r.robots === 'disallowed'; continue; } hits = a.d.hits; if (!a.d.jobs?.length) break;
      for (const j of a.d.jobs) {
        const id = said(j.id_icims), title = said(j.title); if (!/^[A-Za-z]*\d+$/.test(id) || !title) continue; got++;
        const places = [j.normalized_location, ...(Array.isArray(j.locations) ? j.locations : []).map(l => { try { return JSON.parse(l).normalizedLocation; } catch { return null; } })].map(said).filter((x, i, l) => x && l.indexOf(x) === i);
        jobs.set(id, { id, title, url: `https://${host}${/^\/[a-z-]+\/jobs\//i.test(j.job_path ?? '') ? j.job_path : `/en/jobs/${id}`}`, department: said(j.job_category) || null, posted: monthDay(j.posted_date), places: places.length ? places : [said(j.location)].filter(Boolean),
          ...(wants(id) ? { description: [j.description, j.basic_qualifications, j.preferred_qualifications].filter(Boolean).map(x => htmlToText(String(x))).join('\n\n') } : {}) });
      }
    }
    if (!got) count('amazon_categories_unread');
  }
  return { jobs: [...jobs.values()], total: Math.max(total, jobs.size), short: Math.max(0, total - jobs.size) };
}

/** Apple (2027-01-01): every page of its search carries its answer as data, 20 jobs to a page and no end before the last: 6,774 jobs, the shops of every country included. */
export const appleUrl = (host, page) => `https://${host}/en-us/search?sort=newest&page=${page}`;
export function appleAnswer(html) {
  const m = /__staticRouterHydrationData = JSON\.parse\((".*?[^\\]")\);/s.exec(String(html ?? '')); if (!m) return null;
  try { const s = JSON.parse(JSON.parse(m[1])).loaderData?.search; return Array.isArray(s?.searchResults) && Number.isInteger(s.totalRecords) ? s : null; } catch { return null; }
}
export async function readAppleList(host, fetchText, { pause = async () => {}, late = () => false, count = () => {}, wants = () => false } = {}) {
  const jobs = new Map(); let total = null; let lost = 0; const said = x => String(x ?? '').replace(/\s+/g, ' ').trim();
  for (let page = 1; total === null || (page - 1) * 20 < total; page++) {
    if (page > 1) { if (late()) break; await pause(); } let r = await fetchText(appleUrl(host, page)); let s = r.status === 200 ? appleAnswer(r.text) : null;
    if (!s) { if (page === 1) return { answer: r }; if ([401, 403, 429].includes(r.status) || r.robots === 'disallowed' || ++lost > 5) break; await pause(); r = await fetchText(appleUrl(host, page)); s = r.status === 200 ? appleAnswer(r.text) : null; if (!s) { count('apple_pages_lost'); continue; } }
    total = s.totalRecords; if (!s.searchResults.length) break;
    for (const j of s.searchResults) {
      const number = said(j.id).replace(/^PIPE-/, ''), title = said(j.postingTitle); if (!/^\d{6,}(-\d+)?$/.test(number) || !title) continue;
      const places = (j.locations ?? []).map(l => [...new Set([l.city || l.name, l.stateProvince, l.countryName].map(said).filter(Boolean))].join(', ')).filter((x, i, l) => x && l.indexOf(x) === i);
      jobs.set(number, { id: number, title, url: `https://${host}/en-us/details/${number}`, department: said(j.team?.teamName) || null, posted: /^\d{4}-\d\d-\d\d/.exec(j.postDateInGMT ?? '')?.[0] ?? monthDay(j.postingDate), places: j.homeOffice ? [...places, 'Remote'] : places,
        ...(wants(number) && j.jobSummary ? { description: said(j.jobSummary) } : {}) });
    }
  }
  return { jobs: [...jobs.values()], total, short: Math.max(0, total - jobs.size) };
}

/** `list` of a site in NAMED_JOBS -> its reader. */
export const OWN_LISTS = Object.freeze({ schwarz: readSchwarzList, beesite: readBeesiteList, tencent: readTencentList, neogov: readNeogovList, amazon: readAmazonList, apple: readAppleList, hireology: readHireologyList, jobscore: readJobscoreList });

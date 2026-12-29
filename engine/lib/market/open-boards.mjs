/**
 * open-boards.mjs: hiring systems whose whole board is public without an account (2026-12-29). In ONE answer: Paylocity, Personio, Breezy, Recruitee, Teamtailor, Pinpoint and
 * JazzHR. In pages of 20: ADP Workforce Now (readAdpBoard).
 *
 * The lake had no reader for them, so about 37,000 employers were missing with no number saying so. Each publishes its board to anyone, without an account:
 *   paylocity   the employer's own jobs page, which carries the full list as data (`window.pageData`); mostly employers in the United States
 *   personio    /xml          breezy   /json          recruitee   /api/offers/          teamtailor   /jobs.rss          pinpoint   /postings.json
 *   jazzhr      /apply, the employer's own list of openings (its page count matched JazzHR's own file of open jobs for six employers of six)
 *   adp         the list its own career page reads; the token is `<employer id>|<career center id>`, for one employer can run several with different jobs
 * Observed 2026-12-29 on a sample of seven to twelve employers each; robots.txt of each allows the address (Paylocity has none) and is asked again before every read.
 * The employers come from the public address indexes of Common Crawl, JazzHR's from the site maps its robots.txt names (crawl-boards.mjs).
 *
 * A Teamtailor or Recruitee employer on its own web address (careers.acme.com) answers there with the same list; its token is that address (career-site-hosts.mjs, 2026-12-29).
 *
 * One reader for all: an answer that is not the system's own list is an error, never an empty board; an empty list is empty. Jobs marked internal are left out and counted.
 */
import { decodeEntities, htmlToText } from '../html.mjs';
import { ownAddress } from '../board-readers.mjs';

const NAMES = new Intl.DisplayNames(['en'], { type: 'region' });
/** A country written as two letters is spelled out: "CA" as a country is Canada, never California. */
export function countryName(code) { const s = String(code ?? '').trim(); if (!/^[A-Za-z]{2}$/.test(s)) return s; try { return NAMES.of(s.toUpperCase()) ?? s; } catch { return s; } }
export const employerSlug = name => String(name ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || null;

/** The employer's own name in its address: jobs.netapp.com -> netapp, careers.acme.co.uk -> acme. */
export function employerOfHost(host) {
  const l = String(host).toLowerCase().split('.'); l.pop(); if (l.length > 2 && /^(co|com|org|net|ac|gov|gob|edu)$/.test(l.at(-1))) l.pop(); return employerSlug(l.at(-1));
}
/** The same as a name to show: careers.td.com -> Td. */
export const nameOfHost = host => (employerOfHost(host) ?? host).split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');

const uniq = l => [...new Set(l.filter(Boolean))];
const place = (...p) => uniq(p.map(x => String(x ?? '').trim())).join(', ');
const text = v => { const s = htmlToText(String(v ?? '')); return s && s.trim() ? s : null; };
const tag = (x, n) => { const m = new RegExp(`<${n}>\\s*(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([\\s\\S]*?))\\s*</${n}>`).exec(x); return m ? (m[1] ?? decodeEntities(m[2])).trim() || null : null; };
const tags = (x, n) => [...x.matchAll(new RegExp(`<${n}>([\\s\\S]*?)</${n}>`, 'g'))].map(m => m[1]);
const json = s => { try { return JSON.parse(s); } catch { return null; } };

/** One per system: the answer's text -> [{ id, title, department, places, url, posted, name, body }] or null when it is not the list. `internal: true` marks a job not meant for applicants. */
export const READ = {
  paylocity: s => {
    const d = json(/window\.pageData\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/.exec(s)?.[1]); if (!Array.isArray(d?.Jobs)) return null;
    const name = decodeEntities(/<title>([^<]*?)\s*-\s*Job Opportunities\s*<\/title>/.exec(s)?.[1] ?? '').trim() || null;
    return d.Jobs.map(j => { const l = j.JobLocation ?? {}; return { id: j.JobId, title: j.JobTitle, department: j.HiringDepartment, url: `https://recruiting.paylocity.com/Recruiting/Jobs/Details/${j.JobId}`, posted: j.PublishedDate, name, internal: j.IsInternal === true,
      places: [l.City ? place(l.City, l.State, /^usa?$/i.test(l.Country ?? '') ? 'United States' : countryName(l.Country)) : j.LocationName, j.IsRemote === true ? 'Remote' : null] }; });
  },
  personio: (s, t) => (/<workzag-jobs\b/.test(s) && /<\/workzag-jobs>\s*$|<workzag-jobs\s*\/>/.test(s) ? tags(s, 'position').map(x => {
    const top = x.replace(/<jobDescriptions>[\s\S]*?<\/jobDescriptions>/, '').replace(/<jobDescriptionCombined>[\s\S]*?<\/jobDescriptionCombined>/, ''); const id = tag(top, 'id');
    return { id, title: tag(top, 'name'), department: tag(top, 'department'), places: [tag(top.replace(/<additionalOffices>[\s\S]*?<\/additionalOffices>/, ''), 'office'), ...tags(tags(top, 'additionalOffices')[0] ?? '', 'office').map(o => decodeEntities(o).trim())], url: tag(top, 'applyUrl') ?? `https://${t}.jobs.personio.de/job/${id}`, posted: tag(top, 'createdAt'), body: () => tag(x, 'jobDescriptionCombined') };
  }) : null),
  breezy: s => { const d = json(s); return Array.isArray(d) ? d.map(j => { const ls = j.locations?.length ? j.locations : [j.location].filter(Boolean);
    return { id: j.id, title: j.name, department: typeof j.department === 'string' ? j.department : j.department?.name, url: j.url, posted: j.published_date, name: j.company?.name, places: [...ls.map(l => place(l.city, l.state?.name, l.country?.name) || l.name), ls.some(l => l.is_remote === true) ? 'Remote' : null] }; }) : null; },
  recruitee: s => { const d = json(s); return Array.isArray(d?.offers) ? d.offers.map(j => { const ls = j.locations?.length ? j.locations : [{ city: j.city, state: j.state_name, country_code: j.country_code, name: j.location }];
    return { id: j.id, title: j.title, department: j.department, url: j.careers_url, posted: j.published_at ?? j.created_at, name: j.company_name, internal: Boolean(j.status && j.status !== 'published'), places: [...ls.map(l => place(l.city, l.state, countryName(l.country_code) || l.country) || l.name), j.remote === true ? 'Remote' : null], body: () => [j.description, j.requirements].filter(Boolean).join('\n') }; }) : null; },
  teamtailor: s => { if (!/<rss\b[^>]*teamtailor/.test(s) || !/<\/rss>\s*$/.test(s)) return null; const name = tag(s.split('<item>')[0], 'title');
    return tags(s, 'item').map(x => { const top = x.replace(/<description>[\s\S]*?<\/description>/, ''); const url = tag(top, 'link'); return { id: /\/jobs\/(\d+)/.exec(url ?? '')?.[1] ?? tag(top, 'guid'), title: tag(top, 'title'), department: tag(top, 'tt:department'), url, posted: tag(top, 'pubDate'), name,
      places: [...tags(top, 'tt:location').map(l => place(tag(l, 'tt:city'), tag(l, 'tt:country')) || tag(l, 'tt:name')), tag(top, 'remoteStatus') === 'fully' ? 'Remote' : null], body: () => tag(x, 'description') }; }); },
  pinpoint: s => { const d = json(s); return Array.isArray(d?.data) ? d.data.map(j => ({ id: j.id, title: j.title, department: j.job?.department?.name, url: j.url, posted: null, places: [place(j.location?.city, j.location?.province) || j.location?.name, j.workplace_type === 'remote' ? 'Remote' : null], body: () => [j.description, j.key_responsibilities, j.skills_knowledge_expertise].filter(Boolean).join('\n') })) : null; },
};
READ.jazzhr = s => {
  const old = s.indexOf('resumator-home-joblist'); const at = old >= 0 ? old : s.indexOf("jobs-list'"); if (at < 0 || !/<title>[^<]*- Career Page\s*<\/title>/.test(s)) return null;   // a switched-off page has no list
  const name = decodeEntities(/<title>([^<]*?)\s*- Career Page/.exec(s)[1]).trim() || null; const icon = (x, i) => decodeEntities((new RegExp(`${i}'></i>([^<]*)`).exec(x)?.[1] ?? '')).trim() || null;
  // some employers keep JazzHR's older page (2026-12-29: about 5 in 100): same links, the place and team written as "Location:" and "Department:"
  const said = (x, w) => decodeEntities(new RegExp(`${w}:</span>\\s*([^<]*)`).exec(x)?.[1] ?? '').trim() || null;
  return s.slice(at).split(old >= 0 ? 'class="resumator-job ' : "list-group-item-heading'>").slice(1).map(x => { const m = /<a href="([^"]*\/apply\/([A-Za-z0-9]+)[^"]*)"[^>]*>([\s\S]*?)<\/a>/.exec(x); return { id: m?.[2], title: m ? decodeEntities(m[3]).trim() : null, url: m?.[1], department: icon(x, 'fa-sitemap') ?? said(x, 'Department'), posted: null, name, places: [icon(x, 'fa-map-marker') ?? said(x, 'Location')] }; });
};
export const OPEN_BOARD_SYSTEMS = Object.freeze(Object.keys(READ));

/** The whole board: { jobs, declared_total }. A description is kept only for a job `wants` names. */
export async function readOpenBoard(ats, url, token, c, fetchText, { wants = () => false } = {}) {
  const r = await fetchText(url); if (r.status !== 200 || r.robots === 'disallowed' || typeof r.text !== 'string') return r;
  if (/\/JobNotFound\b|jazzhr\.com\/job-seekers/i.test(r.final_url ?? '') || (ats === 'jazzhr' && /<title>JazzHR - Inactive Career Page/.test(r.text ?? ''))) return { status: 404, error: 'the employer has no job page any more' };   // Paylocity and JazzHR say it with a redirect
  const all = READ[ats](r.text, token); if (!all) return { status: 200, data: null, error: 'the answer is not the list of jobs', fail_evidence: { headers: {}, head: r.text.slice(0, 300) } };
  const jobs = all.filter(j => !j.internal); if (all.length > jobs.length) c.internal_jobs_left_out = (c.internal_jobs_left_out || 0) + all.length - jobs.length;
  const at = ownAddress(token) ? { employer_id: employerOfHost(token) } : {};   // a board under the employer's own address
  return { status: 200, data: { jobs: jobs.map(({ body, internal, places, ...j }) => ({ ...j, ...at, places: uniq(places), ...(body && wants(String(j.id)) ? { description: text(body()) } : {}) })), declared_total: jobs.length } };
}

const ADP_PAGES = 100;
const adpFlag = (j, n) => j.customFieldGroup?.indicatorFields?.find(f => f.nameCode?.codeValue === n)?.indicatorValue === true;
const adpPlace = l => { const n = l.nameCode?.shortName?.trim() ?? ''; const a = l.address ?? {}; return a.cityName ? place(a.cityName, a.countrySubdivisionLevel1?.codeValue, countryName(/,\s*([A-Z]{2})$/.exec(n)?.[1])) : n; };
/** ADP: the first job is number 1, 20 a page, and every page states the total. A list that ends short of its total is a window, never the whole board. */
export async function readAdpBoard(url, token, c, fetchJson, { pause = async () => {}, late = () => false } = {}) {
  const [cid, cc] = token.split('|'); const jobs = new Map(); let total = null; let raw = 0; let internal = 0;
  for (let p = 0; p < ADP_PAGES && !(p && late()); p++) {
    if (p) await pause();
    const r = await fetchJson(`${url}&$top=20&$skip=${1 + p * 20}`); const l = r.data?.jobRequisitions;
    if (r.status !== 200 || r.robots === 'disallowed' || !Array.isArray(l)) { if (!p) return r.status === 200 && r.data ? { status: 200, data: null, error: 'the answer is not the list of jobs' } : r; break; }
    total ??= Number(r.data.meta?.totalNumber ?? 0); raw += l.length;
    for (const j of l) { if (adpFlag(j, 'InternalPostingFlag')) { internal++; continue; } const ext = j.customFieldGroup?.stringFields?.find(f => f.nameCode?.codeValue === 'ExternalJobID')?.stringValue;
      jobs.set(j.itemID, { id: j.itemID, title: j.requisitionTitle, department: null, posted: j.postDate, name: `Unnamed employer (ADP ${cid.slice(0, 8)})`, places: uniq((j.requisitionLocations ?? []).map(adpPlace)), url: `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${cid}&ccId=${cc}&lang=en_US&jobId=${encodeURIComponent(ext ?? j.itemID)}` }); }
    if (raw >= total || !l.length) break;
  }
  if (internal) c.internal_jobs_left_out = (c.internal_jobs_left_out || 0) + internal;
  return { status: 200, data: { jobs: [...jobs.values()], declared_total: total - internal, ...(raw < total ? { partial: true } : {}) } };
}

/** Rows for the lake. A Paylocity address names no employer, so there the employer's id is its name. */
export const openBoardRows = (ats, iso) => data => (data && Array.isArray(data.jobs) ? data.jobs.map(j => ({ id: j.id, title: j.title, department: j.department ?? null, location_raw: j.places.join(' | ') || null, url: j.url ?? null, posted_at: iso(j.posted), description: j.description ?? null, employer_name: j.name ?? null, ...(ats === 'paylocity' && j.name ? { employer_id: employerSlug(j.name) } : {}), ...(j.employer_id ? { employer_id: j.employer_id } : {}) })) : null);

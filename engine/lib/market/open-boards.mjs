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
import { nameOfBoard, nameTurn } from './name-in-text.mjs';
import { decodeEntities, htmlToText } from '../html.mjs';
import { ownAddress } from '../board-readers.mjs';
import { countryName } from '../workable-xml.mjs';

export { countryName };
export const employerSlug = name => String(name ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || null;

/** The employer's own name in its address: jobs.netapp.com -> netapp, careers.acme.co.uk -> acme. */
export function employerOfHost(host) {
  const shared = /^([^.]+)\.(?:dejobs\.org|softgarden\.io|career\.softgarden\.de|homerun\.co)$/i.exec(host); if (shared) return employerSlug(shared[1]);   // kimley-horn.dejobs.org: the site is the vendor's, the first word is the employer
  const l = String(host).toLowerCase().split('.'); l.pop(); if (l.length > 2 && /^(co|com|org|net|ac|gov|gob|edu)$/.test(l.at(-1))) l.pop(); return employerSlug(l.at(-1));
}
/** The same as a name to show: careers.td.com -> Td. */
export const nameOfHost = host => (employerOfHost(host) ?? host).split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');

const uniq = l => [...new Set(l.filter(Boolean))];
const place = (...p) => uniq(p.map(x => String(x ?? '').trim())).join(', ');
const text = v => { const s = htmlToText(String(v ?? '')); return s && s.trim() ? s : null; };
const tag = (x, n) => { const m = new RegExp(`<${n}>\\s*(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([\\s\\S]*?))\\s*</${n}>`).exec(x); return m ? (m[1] ?? decodeEntities(m[2])).trim() || null : null; };
const tags = (x, n) => [...x.matchAll(new RegExp(`<${n}>([\\s\\S]*?)</${n}>`, 'g'))].map(m => m[1]);
const ended = s => /<\/html>\s*$/.test(s);   // a page cut off on its way is no list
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
  // A third page (2027-01-01, MagnaCare, First Federal Bank of Kansas City): one table, a row for a job with its team and place in named columns. A page that links more jobs than its rows hold is no answer.
  if (/<table class="resumator-job-listings">/.test(s) && /<title>[^<]*- Career Page\s*<\/title>/.test(s)) {
    const who = decodeEntities(/<title>([^<]*?)\s*- Career Page/.exec(s)[1]).trim() || null; const cell = (x, w) => { const v = text(new RegExp(`<td class="resumator-${w}-column">([\\s\\S]*?)</td>`).exec(x)?.[1] ?? '').trim(); return v && v !== '(none)' ? v : null; };
    const rows = s.split('<tr class="resumator-table-row').slice(1).map(x => { const m = /<a href="([^"]*\/apply\/([A-Za-z0-9]+)[^"]*)"[^>]*>([\s\S]*?)<\/a>/.exec(x); return { id: m?.[2], title: m ? decodeEntities(m[3]).trim() : null, url: m?.[1], department: cell(x, 'department'), posted: null, name: who, places: [cell(x, 'job-location')] }; });
    return new Set(rows.map(j => j.id)).size < new Set([...s.matchAll(/\.applytojob\.com\/apply\/([A-Za-z0-9]{4,14})\/[A-Za-z0-9]/g)].map(m => m[1])).size ? null : rows;
  }
  const old = s.indexOf('resumator-home-joblist'); const at = old >= 0 ? old : s.indexOf("jobs-list'"); if (at < 0 || !/<title>[^<]*- Career Page\s*<\/title>/.test(s)) return null;   // a switched-off page has no list
  const name = decodeEntities(/<title>([^<]*?)\s*- Career Page/.exec(s)[1]).trim() || null; const icon = (x, i) => decodeEntities((new RegExp(`${i}'></i>([^<]*)`).exec(x)?.[1] ?? '')).trim() || null;
  // some employers keep JazzHR's older page (2026-12-29: about 5 in 100): same links, the place and team written as "Location:" and "Department:"
  const said = (x, w) => decodeEntities(new RegExp(`${w}:</span>\\s*([^<]*)`).exec(x)?.[1] ?? '').trim() || null;
  return s.slice(at).split(old >= 0 ? 'class="resumator-job ' : "list-group-item-heading'>").slice(1).map(x => { const m = /<a href="([^"]*\/apply\/([A-Za-z0-9]+)[^"]*)"[^>]*>([\s\S]*?)<\/a>/.exec(x); return { id: m?.[2], title: m ? decodeEntities(m[3]).trim() : null, url: m?.[1], department: icon(x, 'fa-sitemap') ?? said(x, 'Department'), posted: null, name, places: [icon(x, 'fa-map-marker') ?? said(x, 'Location')] }; });
};
/**
 * SOFTGARDEN (2026-12-30; 1,342 employers at <name>.softgarden.io, 167 at <name>.career.softgarden.de, 74 on their own address). The first kind draws its whole list on one page, which also states every job's number
 * (`complete_job_id_list`): a page that draws fewer jobs than it numbers is no answer. The others hand over `/jobs.feed.json`, one schema.org entry for each job with its date, places and words, and say how many.
 * Three employers that have both gave the same count in both (25, 27, 31). The same job has the same number everywhere, so an employer with two addresses is filed once (`unclaimed`).
 */
READ.softgarden = (s, t) => {
  if (/^\s*\{/.test(s)) {
    const d = json(s); if (d?.['@type'] !== 'DataFeed' || !Array.isArray(d.dataFeedElement) || (d.numberOfItems ?? 0) > d.dataFeedElement.length) return null;
    return d.dataFeedElement.map(e => { const j = e.item ?? e; const ls = [j.jobLocation ?? []].flat(); return { id: /\/jobs?\/(\d+)/.exec(j.url ?? j['@id'] ?? '')?.[1] ?? j.identifier?.value, title: decodeEntities(j.title ?? ''), department: null, url: j.url ?? (j['@id'] ? String(j['@id']).split('#')[0] : null), posted: j.datePosted ?? null, name: j.hiringOrganization?.name ?? null,
      places: [...ls.map(l => place(l.address?.addressLocality, l.address?.addressRegion === l.address?.addressLocality ? null : l.address?.addressRegion, countryName(l.address?.addressCountry?.name ?? l.address?.addressCountry))), j.jobLocationType === 'TELECOMMUTE' ? 'Remote' : null], body: () => j.description }; });
  }
  const said = /complete_job_id_list\s*=\s*(?:jobs_selected\s*=\s*)?\[([\d,\s]*)\]/.exec(s); if (!said) return /staffit\.webclient\.webfrontend/.test(s) && /<\/html>\s*$/.test(s) && !/\/job\/\d/.test(s) ? [] : null; const ids = said[1].split(',').map(x => x.trim()).filter(Boolean);
  const twice = x => text(decodeEntities(x ?? '')); const name = twice(/<title>[^<|]*\|\s*([^<]*)<\/title>/.exec(s)?.[1]);
  const jobs = s.split(/<div class="matchElement" id="job_id_/).slice(1).map(x => { const id = /^\d+/.exec(x)?.[0]; const a = new RegExp(`<a href="[^"]*?/job/(${id}/[^"?]*)[^"]*"[^>]*>([\\s\\S]*?)</a>`).exec(x); const day = /matchValue date">\s*(?:(\d{1,2})\.(\d{1,2})|(\d{1,2})\/(\d{1,2}))[./](\d{2})\s*</.exec(x);
    return { id, title: a ? decodeEntities(a[2]).trim() : null, department: null, url: a ? `https://${t}/job/${decodeEntities(a[1])}` : null, posted: day ? `20${day[5]}-${(day[2] ?? day[3]).padStart(2, '0')}-${(day[1] ?? day[4]).padStart(2, '0')}` : null, name, places: [...x.matchAll(/location-view-item">([^<]*)</g)].map(m => decodeEntities(m[1]).trim().replace(/\s*,$/, '')) }; });
  return new Set(jobs.filter(j => j.title).map(j => j.id)).size < new Set(ids).size ? null : jobs;
};
/** HOMERUN (2026-12-30; about 630 employers, mostly Dutch): the front page carries the whole list as data, with its places and departments. The same job has the same number at both of an employer's addresses. */
READ.homerun = s => {
  const m = /<job-list\s+v-bind=(?:"([^"]*)"|'([^']*)')/.exec(s); const d = m?.[1] ? json(decodeEntities(m[1])) : json((m?.[2] ?? '').replace(/&#0?39;/g, "'")); const c = d?.content; if (!Array.isArray(c?.vacancies)) return null; const of = l => new Map((l ?? []).map(x => [x.id, x])); const at = of(c.locations), dep = of(c.departments);
  const name = text(/og:site_name"\s+content="([^"]*)"/.exec(s)?.[1]) ?? text(/<title>([^<]*)/.exec(s)?.[1]);
  return c.vacancies.map(j => { const l = at.get(j.location_id); return { id: j.id, title: j.title, department: dep.get(j.department_id)?.name ?? null, url: j.url, posted: null, name, places: [l?.locality ? place(l.locality, l.region, countryName(l.country)) : l?.name] }; });
};
/** Gupy (Brazil, 2027-01-01): the employer's page carries the whole list as data, 345 jobs in one answer for Ambev. 14 employers taken at regular steps of its 1,282 addresses held 433 jobs. */
READ.gupy = (s, t) => {
  const p = json(/id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(s)?.[1])?.props?.pageProps; if (!Array.isArray(p?.jobs) || !p.careerPage) return null; const shut = (p.careerPage.visibility ?? 'public') !== 'public';
  return p.jobs.map(j => { const a = j.workplace?.address ?? {}; return { id: j.id, title: j.title, department: j.department || null, url: `https://${t}.gupy.io/jobs/${j.id}`, posted: null, name: String(p.careerPage.name ?? '').trim() || null, internal: shut,
    places: [place(a.city, a.state, /^brasil$/i.test(a.country ?? '') ? 'Brazil' : a.country), j.workplace?.workplaceType === 'remote' ? 'Remote' : null] }; });
};
/** Traffit (Poland, 2027-01-01): the file its own career pages are drawn from. */
READ.traffit = s => { const d = json(s); return Array.isArray(d) ? d.filter(j => j?.advert).map(({ advert: a, ...j }) => ({ id: j.id, title: a.name, department: null, url: j.url, posted: j.valid_start ? j.valid_start.slice(0, 10) : null,
  places: [...(a.locations ?? []).map(l => place(l.locality, l.region1, countryName(l.iso?.toUpperCase()) || l.country)), j.options?.remote === '1' ? 'Remote' : null], body: () => (a.values ?? []).filter(v => v.field_id !== 'geolocation').map(v => v.value).join('\n') })) : null; };
/** Trakstar Hire (2027-01-01): the employer's front page draws its first 25 jobs, the next stand at ?p=2. */
READ.trakstar = (s, t) => {
  const name = decodeEntities(/<title>\s*([^<]*?)\s+jobs\s*\|/.exec(s)?.[1] ?? '').trim(); if (!name || !/<\/html>\s*$/.test(s)) return null; const cell = (x, k) => text(new RegExp(`js-job-list-${k}[^>]*>([\\s\\S]*?)</(?:h3|div)>`).exec(x)?.[1])?.replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim() || null;
  return s.split(/data-href="\/jobs\//).slice(1).map(x => { const id = /^[a-z0-9]+/i.exec(x)?.[0]; return { id, title: cell(x, 'opening-name'), department: null, url: `https://${t}.hire.trakstar.com/jobs/${id}/`, posted: null, name, places: [cell(x, 'opening-loc')] }; });
};
/** HERP (Japan, 2027-01-01): the employer's page draws every open job with its title; the town stands on the job's own page only. An employer with nothing open says so. */
READ.herp = (s, t) => {
  const name = /<title>([^<]*?)\s*の全ての求人一覧/.exec(s)?.[1]; if (name === undefined || !ended(s)) return null; const cards = s.split('class="card requisition-list-card"').slice(1); if (!cards.length && !/現在公開中の求人はありません/.test(s)) return null;
  return cards.map(x => { const id = /href="\/v1\/[^"/]+\/([A-Za-z0-9_-]+)"/.exec(x)?.[1]; return { id, title: text(/<h2[^>]*>([\s\S]*?)<\/h2>/.exec(x)?.[1]), department: null, url: `https://herp.careers/v1/${t}/${id}`, posted: null, name: decodeEntities(name).trim() || null, places: ['Japan'] }; });
};
/** HRMOS (Japan, 2027-01-01): 100 jobs a page, and every page says how many there are in all. */
READ.hrmos = (s, t) => {
  if (!ended(s)) return null;
  const said = /全\s*([\d,]+)\s*件中/.exec(s)?.[1]; if (said === undefined && !/公開されている[^<]*の求人はありません/.test(s)) return null; const name = text(/<title[^>]*>([^<]*)/.exec(s)?.[1])?.trim() ?? null;
  const rows = s.split('jsc-joblist-cassette"').slice(1).map(x => { const id = /href="https:\/\/hrmos\.co\/pages\/[^"/]+\/jobs\/([^"/?]+)"/.exec(x)?.[1]; const at = text(/sg-tag-location">([^<]*)/.exec(x)?.[1])?.trim();
    return { id, title: text(/<h2[^>]*>([\s\S]*?)<\/h2>/.exec(x)?.[1]), department: null, url: `https://hrmos.co/pages/${t}/jobs/${id}`, posted: null, name, places: [at ? `${at}, Japan` : 'Japan'] }; });
  return Object.assign(rows, { stated: said === undefined ? 0 : Number(said.replace(/,/g, '')) });
};
/** Manatal (www.careers-page.com, 2027-01-01): each job with its full place. The employer sets how many a page holds (20, 25, 30 or 50), so only the page's own link to the next one says whether the list goes on (2027-01-02: 421 boards were
 * called whole at exactly 20, 25 or 30 jobs). Staffing companies and employers in India, South-East Asia and the United States. */
READ.manatal = (s, t) => {
  const name = /<title>\s*-?\s*([^<]*?)\s*\|\s*(?:Career Page|[^<|]*carr[^<|]*)\s*<\/title>/i.exec(s)?.[1]; if (!name || !ended(s)) return null;
  // A second layout (177 employers, run 53192237160): 10 jobs a page in two columns, and the page says how many in all.
  const said = /text-align:\s*right;\s*margin:\s*auto;?">\s*([\d,]+)\s/.exec(s)?.[1];
  if (said !== undefined && !s.includes('<li class="media">')) return Object.assign(s.split('class="row job-element-in-list"').slice(1).flatMap(x => { const a = /href="\/[^"]*\/job\/([A-Z0-9]{6,12})"[^>]*>([\s\S]*?)<\/a>/.exec(x); if (!a) return [];
    return [{ id: a[1], title: text(a[2])?.replace(/\s+/g, ' ').trim(), department: text(/<p>\s*Department:\s*([^<]*)/.exec(x)?.[1])?.trim() || null, url: `https://www.careers-page.com/${t}/job/${a[1]}`, posted: null, name: decodeEntities(name), places: [text(/fa-map-marker'>\s*<\/span>([^<]*)/.exec(x)?.[1])?.replace(/\s+/g, ' ').trim()] }]; }), { stated: Number(said.replace(/,/g, '')) });
  const last = /v-if="display_django_pagination"/.test(s) ? Math.max(0, ...[...s.matchAll(/href="\?(?:[^"]*&(?:amp;)?)?page=(\d+)/g)].map(m => Number(m[1]))) : undefined;
  return Object.assign(s.split('<li class="media">').slice(1).flatMap(x => { const id = new RegExp('/job/([A-Z0-9]{6,12})"').exec(x)?.[1]; if (!id) return []; return [{ id, title: text(/<h5[^>]*>([\s\S]*?)<\/h5>/.exec(x)?.[1]), department: null, url: `https://www.careers-page.com/${t}/job/${id}`, posted: null, name: decodeEntities(name), places: [text(/fa-map-marker-alt"\s*><\/i>([^<]*)/.exec(x)?.[1])?.replace(/\s+/g, ' ').trim()] }]; }), last === undefined ? {} : { last });
};
/** Zoho Recruit (2027-01-01): the page carries the whole list as data, 139 jobs in one answer for one employer. A job not published, or locked, is left out. */
READ.zoho = s => {
  const d = json(decodeEntities(/value="([^"]*)"\s+id="jobs"/.exec(s)?.[1] ?? '')); if (!Array.isArray(d)) return null; const title = decodeEntities(/<title>([^<]*)/.exec(s)?.[1] ?? '').trim(); const name = /^Jobs at (.+)$/.exec(title)?.[1]?.trim() ?? null; const base = /https:\/\/[a-z0-9-]+\.zohorecruit\.[a-z.]+\/jobs\/[^"'&?<>/\s]+/i.exec(s)?.[0] ?? null;
  return d.map(j => ({ id: j.id, title: j.Posting_Title ?? j.Job_Opening_Name, department: j.Industry ?? null, url: base ? `${base}/${j.id}` : null, posted: j.Date_Opened ?? null, name, internal: j.Publish === false || j.Is_Locked === true, places: [place(j.City, j.State, j.Country), j.Remote_Job === true ? 'Remote' : null], body: () => j.Job_Description }));
};
/** HiringThing (2027-01-01): every open job on the employer's front page with its place and its words, 108 in one answer for TheraCare. */
READ.hiringthing = (s, t) => {
  const name = /<title>\s*([^<]*?)\s*Career Opportunities\s*<\/title>/.exec(s)?.[1]; if (name === undefined || !/HiringThing/.test(s) || !ended(s)) return null;
  const parts = s.split(/<div class="job-container" data-job-id="/).slice(1); if (!parts.length && !/No open positions/i.test(s)) return null;
  return parts.map(x => { const id = /^\d+/.exec(x)?.[0]; return { id, title: text(/<h2[^>]*>([\s\S]*?)<\/h2>/.exec(x)?.[1]), department: null, url: `https://${t}.hiringthing.com${/href="(\/job\/[^"]+)"/.exec(x)?.[1] ?? `/job/${id}`}`, posted: null, name: decodeEntities(name).trim() || null,
    places: [text(/class="job-location">([^<]*)/.exec(x)?.[1])?.replace(/\s+/g, ' ').trim()], body: () => /<div class="job-description">([\s\S]*)/.exec(x)?.[1] }; });
};
/** Talentsoft (France and Germany, 2027-01-01): 10 jobs a page, the title of the page says how many in all. The last line of a job is its place; a line that is a date, a reference, a contract or the employer's own name is not one, and where the first line repeats the title with its number (WildBrain) the last is the department and the place stands before it. */
READ.talentsoft = (s, t) => {
  const head = decodeEntities(/<title>([^<]*)/.exec(s)?.[1] ?? '').replace(/\s+/g, ' ').trim(); const said = /\((\d[\d\s.,\u00a0\u202f]*)[^()\d,]+(?:,\s*\S+\s+)?\d+\)/.exec(head)?.[1];   // English sites: "(11 vacancies/1)" and "(17 job openings 1)" (17 employers, run 53192237160)
  if (said === undefined || !ended(s)) return null; const name = /^(.+?)\s+-\s+/.exec(head)?.[1]?.trim() ?? null;
  const rows = s.split('ts-offer-list-item offerlist-item').slice(1).map(x => { const a = /<a class="ts-offer-list-item__title-link[^"]*"\s+href="([^"]*_(\d+)\.aspx)[^"]*"[^>]*>([\s\S]*?)<\/a>/.exec(x); const l = [...(/<ul class="ts-offer-list-item__description[^>]*>([\s\S]*?)<\/ul>/.exec(x)?.[1] ?? '').matchAll(/<li[^>]*>([^<]*)<\/li>/g)].map(m => decodeEntities(m[1]).replace(/\s+/g, ' ').trim()).filter(Boolean);
    const day = l.map(v => /^(\d{2})[./](\d{2})[./](20\d{2})$/.exec(v)).find(Boolean); const own = /^(?!R[ée]f\b)\S.* : \d{4}-\d+$/.test(l[0] ?? '') && l.length > 2; const at = own ? l.at(-2) : l.at(-1) === name ? null : l.at(-1); return { id: a?.[2], title: text(a?.[3])?.trim() ?? null, department: own ? l.at(-1) : null, url: a ? `https://${t}.talent-soft.com${decodeEntities(a[1])}` : null, posted: day && Number(day[2]) <= 12 ? `${day[3]}-${day[2]}-${day[1]}` : null, name, places: [!at || /^\d{2}[./]\d{2}[./]20|^R[ée]f\b|^(CDI|CDD|Stage|Alternance|Vollzeit|Teilzeit|Full[- ]time|Part[- ]time)\b/i.test(at) ? null : at] }; });
  return Object.assign(rows, { stated: Number(said.replace(/\D/g, '')) });
};
/** Comeet, now Spark Hire Recruit (2027-01-01; many technology firms from Israel): the hosted page carries every job as data, words included, 76 in one answer for Snapscale. The token is `<name>|<its number>`. */
READ.comeet = s => {
  const of = w => /COMPANY_POSITIONS_DATA\s*=/.test(s) && json(new RegExp(`\\b${w}\\s*=\\s*([\\[{][\\s\\S]*?[\\]}]);?\\s*\\n`).exec(s)?.[1]); const d = of('COMPANY_POSITIONS_DATA'); if (!Array.isArray(d) || !ended(s)) return null; const firm = of('COMPANY_DATA')?.name;
  return d.map(j => { const l = j.location ?? {}; const words = j.custom_fields?.details; return { id: j.uid, title: j.name, department: j.department, url: j.url_comeet_hosted_page ?? j.url_active_page, posted: null, name: (j.company_name ?? firm)?.trim() || null, internal: j.is_internal === true,
    places: [place(l.city, l.state, countryName(l.country)) || l.name, l.is_remote === true ? 'Remote' : null], body: () => (Array.isArray(words) ? words.map(x => x?.value).filter(Boolean).join('\n') : null) }; });
};
/** Jobs of one softgarden or Homerun board that no other board holds. `claims` = job number -> board, filled from the lake and by this run; the board that holds a number keeps it. */
export function unclaimed(claims, token, jobs) {
  return jobs.filter(j => { const id = String(j.id); const by = claims.get(id); if (by && by !== token) return false; claims.set(id, token); return true; });
}
export const OPEN_BOARD_SYSTEMS = Object.freeze(Object.keys(READ));

/** The most jobs one answer of a feed holds: a list exactly this long may go on, so it closes nothing. */
const FEED_FULL = { teamtailor: 1000 };
/** Lists drawn in pages: how many jobs a full page holds, the address of page p, and how far to go. Seen 2027-01-01: Trakstar 25 and 6 (Elliott-Lewis), Manatal 50 and 24 (Next Move Healthcare), HRMOS 100 a page of 1,021 (Ain), Talentsoft 10 of 269 (Elis). */
const PAGES = { trakstar: { full: 25, max: 40, at: (u, p) => `${u}?p=${p}` }, manatal: { full: 50, max: 300, at: (u, p) => `${u}?page=${p}` }, hrmos: { full: 100, max: 60, at: (u, p) => `${u}?page=${p}` }, talentsoft: { full: 10, max: 150, at: (u, p) => `${u}&page=${p}` } };
/** Whether page `p` ends a list that states no total: by the page's own link to a later one where it draws such links (`last`), else by being shorter than a full page. */
const endsAt = (rows, p, full) => (rows.last === undefined ? rows.length < full : rows.last <= p);
/** The whole board: { jobs, declared_total, partial? }. A description is kept only for a job `wants` names. */
export async function readOpenBoard(ats, url, token, c, fetchText, { wants = () => false, pause = async () => {}, late = () => false } = {}) {
  const r = await fetchText(url); if (r.status !== 200 || r.robots === 'disallowed' || typeof r.text !== 'string') return r;
  if (/\/JobNotFound\b|jazzhr\.com\/job-seekers/i.test(r.final_url ?? '') || (ats === 'jazzhr' && /<title>JazzHR - Inactive Career Page/.test(r.text ?? '')) || (ats === 'trakstar' && /This employer is no longer using Trakstar Hire/.test(r.text ?? '')) || (ats === 'comeet' && /<title>\s*Spark Hire Recruit - The Applicant Tracking System|This Spark Hire Recruit account has been deactivated/.test(r.text ?? ''))) return { status: 404, error: 'the employer has no job page any more' };   // Paylocity and JazzHR say it with a redirect
  const all = READ[ats](r.text, token); if (!all) return { status: 200, data: null, error: 'the answer is not the list of jobs', fail_evidence: { headers: {}, head: r.text.slice(0, 300) } };
  // A list drawn in pages (PAGES) is whole when it holds the number the employer states, or, where none is stated, when a page with fewer than the full number ended it. A page that fails or adds nothing new leaves a window.
  const pages = PAGES[ats]; const said = Number.isFinite(all.stated) ? all.stated : null; const seen = new Set(all.map(j => String(j.id))); let whole = said != null ? seen.size >= said : all.length !== FEED_FULL[ats] && (!pages || endsAt(all, 1, pages.full));
  if (pages && !whole) for (let p = 2; p <= pages.max && !whole && !late(); p++) {
    await pause(); const n = await fetchText(pages.at(url, p)); const more = n.status === 200 && n.robots !== 'disallowed' && typeof n.text === 'string' ? READ[ats](n.text, token) : null; if (!more) break;
    const fresh = more.filter(j => !seen.has(String(j.id))); for (const j of fresh) { seen.add(String(j.id)); all.push(j); } c.further_pages = (c.further_pages || 0) + 1; whole = said != null ? seen.size >= said : endsAt(more, p, pages.full); if (!fresh.length) break;
  }
  const jobs = all.filter(j => !j.internal); if (all.length > jobs.length) c.internal_jobs_left_out = (c.internal_jobs_left_out || 0) + all.length - jobs.length;
  const at = ownAddress(token) ? { employer_id: employerOfHost(token) } : {};   // a board under the employer's own address
  return { status: 200, data: { jobs: jobs.map(({ body, internal, places, ...j }) => ({ ...j, ...at, places: uniq(places), ...(body && wants(String(j.id)) ? { description: text(body()) } : {}) })), declared_total: jobs.length, ...(whole ? {} : { partial: true }) } };
}

const ADP_PAGES = 100;
const adpFlag = (j, n) => j.customFieldGroup?.indicatorFields?.find(f => f.nameCode?.codeValue === n)?.indicatorValue === true;
const adpPlace = l => { const n = l.nameCode?.shortName?.trim() ?? ''; const a = l.address ?? {}; return a.cityName ? place(a.cityName, a.countrySubdivisionLevel1?.codeValue, countryName(/,\s*([A-Z]{2})$/.exec(n)?.[1])) : n; };
/** ADP: the first job is number 1, 20 a page, and every page states the total. A list that ends short of its total is a window, never the whole board. */
export async function readAdpBoard(url, token, c, fetchJson, { pause = async () => {}, late = () => false, named = null, day } = {}) {   // named: what the lake already calls this employer
  const [cid, cc] = token.split('|'); const jobs = new Map(); let total = null; let raw = 0; let internal = 0; let blank = 0;
  for (let p = 0; p < ADP_PAGES && !(p && late()); p++) {
    if (p) await pause();
    const r = await fetchJson(`${url}&$top=20&$skip=${1 + p * 20}`); const l = r.data?.jobRequisitions;
    if (r.status !== 200 || r.robots === 'disallowed' || !Array.isArray(l)) { if (!p) return r.status === 200 && r.data ? { status: 200, data: null, error: 'the answer is not the list of jobs' } : r; break; }
    total ??= Number(r.data.meta?.totalNumber ?? 0); raw += l.length;
    for (const j of l) { if (adpFlag(j, 'InternalPostingFlag')) { internal++; continue; } const ext = j.customFieldGroup?.stringFields?.find(f => f.nameCode?.codeValue === 'ExternalJobID')?.stringValue;
      jobs.set(j.itemID, { id: j.itemID, title: j.requisitionTitle, department: null, posted: j.postDate, name: `Unnamed employer (ADP ${cid.slice(0, 8)})`, places: uniq((j.requisitionLocations ?? []).map(adpPlace)), url: `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${cid}&ccId=${cc}&lang=en_US&jobId=${encodeURIComponent(ext ?? j.itemID)}` }); }
    if (raw >= total) break; if (!l.length) { if (!p || blank++) break; p--; }   // one empty page before the total is asked once more
  }
  if (internal) c.internal_jobs_left_out = (c.internal_jobs_left_out || 0) + internal;
  const list = [...jobs.values()]; const count = k => { c[k] = (c[k] || 0) + 1; };
  if (named == null && list.length && !nameTurn(token, day)) count('name_boards_another_day');
  const says = named ?? (!nameTurn(token, day) ? null : await nameOfBoard(list, async j => { if (late()) return false; await pause(); const r = await fetchJson(url.replace('/job-requisitions?', `/job-requisitions/${encodeURIComponent(j.id)}?`)); return r.status === 429 || r.status === 403 || r.robots === 'disallowed' ? false : r.data?.requisitionDescription ?? null; }, { day, count }));
  if (says) for (const j of list) j.name = says;
  return { status: 200, data: { jobs: list, declared_total: total - internal, ...(raw < total ? { partial: true } : {}) } };
}

/** Rows for the lake. A Paylocity address names no employer, so there the employer's id is its name. */
export const openBoardRows = (ats, iso) => data => (data && Array.isArray(data.jobs) ? data.jobs.map(j => ({ id: j.id, title: j.title, department: j.department ?? null, location_raw: j.places.join(' | ') || null, url: j.url ?? null, posted_at: iso(j.posted), description: j.description ?? null, employer_name: j.name ?? null, ...(ats === 'paylocity' && j.name ? { employer_id: employerSlug(j.name) } : {}), ...(j.employer_id ? { employer_id: j.employer_id } : {}) })) : null);

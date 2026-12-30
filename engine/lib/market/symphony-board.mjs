/**
 * A career site Symphony Talent (formerly Findly, "m-cloud") builds, read the way its own page reads it (2026-12-30).
 *
 * The site map this system was read by (site-map-boards.mjs) is missing on half of the sites (NYU Langone, UPMC, Northwell and Rio Tinto answer 404), and where it exists it carries no place and no day,
 * only the words of the address. The front page states where its jobs come from:
 *   cws_opts = {"org":"companies/4c0b...","smartPost_org":"2450","api":"https://jobsapi-google.m-cloud.io/api/", ...}
 * and that address answers without a key, with the same job numbers as the site map, plus title, place, day and department. There are two of them (observed 2026-12-30):
 *   org "companies/..."  jobsapi-google.m-cloud.io/api/job/search?pageSize=100&companyName=<org>              -> { totalHits, nextPageToken, searchResults: [{ job }] }   a page above 100 answers 10
 *                        the next page is asked with pageToken: `offset` stands still at 5,000 without saying so (Home Depot: 25,066 jobs, the pages at 6,000 and 20,000 are the same bytes)
 *   org "1637"           jobsapi-internal.m-cloud.io/api/job?Organization=1637&limit=100&offset=1              -> { totalHits, queryResult: [job] }        offset counts from 1
 * Neither host publishes a robots.txt (404). A site whose page names no such address keeps its site map.
 */
import { countryName, employerOfHost } from './open-boards.mjs';

export const SYMPHONY_PAGE = 100;
/** The front page -> { org, api } or null. */
export function symphonyOptions(html) {
  const at = String(html).search(/cws_opts\s*=\s*\{/); if (at < 0) return null; const s = String(html).slice(at, at + 4000); const say = n => new RegExp(`"${n}"\\s*:\\s*"([^"]*)"`).exec(s)?.[1].replace(/\\\//g, '/') ?? null;
  const org = say('org'), api = say('api'); if (!org || !/^(companies\/[\w-]+|\d+)$/.test(org) || !/^https:\/\/jobsapi-(google|internal)\.m-cloud\.io\/api\/$/.test(api ?? '')) return null; return { org, api };
}
const pageUrl = ({ org, api }, n, token) => (org.startsWith('companies/') ? `${api}job/search?pageSize=${SYMPHONY_PAGE}&companyName=${org}${token ? `&pageToken=${encodeURIComponent(token)}` : ''}` : `${api}job?Organization=${org}&limit=${SYMPHONY_PAGE}&offset=${n + 1}`);
const placeOf = (city, state, country) => [city, state, country && country.length === 2 ? countryName(country) : country].map(x => String(x ?? '').trim()).filter(Boolean).join(', ');
/** One job of either answer -> the row the lake keeps, or null for one that is not on the site. */
export function symphonyJob(j, host) {
  const id = String(j?.id ?? ''); const title = String(j?.title ?? '').replace(/\s+/g, ' ').trim(); if (!/^\d+$/.test(id) || !title || j.hidden === 'true' || j.publish_to_cws === 'false' || j.is_posted === 'false') return null;
  let url = `https://${host}/job/${id}/`; try { const u = new URL(j.url); if (u.pathname.includes(id)) url = `https://${host}${u.pathname}`; } catch { /* the number alone opens the page */ }
  const more = (j.addtnl_locations ?? []).map(l => placeOf(l?.addtnl_city ?? l?.city, l?.addtnl_state ?? l?.state, l?.addtnl_country ?? l?.country)); const places = [...new Set([placeOf(j.primary_city, j.primary_state, j.primary_country), ...more].filter(Boolean))]; if (/^remote$/i.test(j.location_type ?? '')) places[0] = `Remote, ${places[0] ?? ''}`.replace(/, $/, '');
  return { id, title, department: j.primary_category || null, posted: /^\d{4}-\d\d-\d\d/.exec(j.open_date ?? '')?.[0] ?? null, name: j.company_name || null, employer_id: employerOfHost(host), url, places };
}

/** One site -> { status, data: { jobs, declared_total, partial? } }, or null when its page names no address of this kind. */
export async function readSymphonyBoard(host, c, fetchText, { pause = async () => {}, late = () => false } = {}) {
  const front = await fetchText(`https://${host}/`); if (front.status !== 200 || typeof front.text !== 'string') return null; const o = symphonyOptions(front.text); if (!o) return null;
  const bump = (k, n = 1) => { c[k] = (c[k] || 0) + n; }; const jobs = new Map(), seen = new Set(); let total = null, off = 0, token = null;
  for (let n = 0; total === null || n < total; n += SYMPHONY_PAGE) {
    if (n && late()) break; await pause(); const r = await fetchText(pageUrl(o, n, token)); let d = null; try { d = JSON.parse(r.text); } catch { /* below */ }
    const list = d?.searchResults?.map(x => x.job) ?? d?.queryResult; if (r.status !== 200 || !Array.isArray(list) || !Number.isInteger(d.totalHits)) { if (!n) return r.status === 200 ? { status: 200, data: null, error: 'the answer is not the job list of this system', fail_evidence: { headers: {}, head: String(r.text).slice(0, 300) } } : r; break; }
    total = d.totalHits; const before = seen.size; for (const j of list) { if (seen.has(j?.id)) continue; seen.add(j?.id); const row = symphonyJob(j, host); if (row) jobs.set(row.id, row); else off++; }
    token = d.nextPageToken || null; if (seen.size === before || (o.org.startsWith('companies/') && !token)) break;   // a page with nothing new is the end, whatever the total says
  }
  bump('symphony_sites'); bump('symphony_jobs', jobs.size); bump('symphony_not_on_site', off); const short = Math.max(0, total - seen.size); bump('symphony_short', short);
  return { status: 200, data: { jobs: [...jobs.values()], declared_total: total - off, ...(short > Math.max(2, total * 0.002) ? { partial: true } : {}) } };
}

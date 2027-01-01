/**
 * A career site Symphony Talent (formerly Findly, "m-cloud") builds, read the way its own page reads it (2026-12-30).
 *
 * The site map this system was read by (site-map-boards.mjs) is missing on half of the sites (NYU Langone, UPMC, Northwell and Rio Tinto answer 404), and where it exists it carries no place and no day,
 * only the words of the address. The front page states where its jobs come from:
 *   cws_opts = {"org":"companies/4c0b...","smartPost_org":"2450","api":"https://jobsapi-google.m-cloud.io/api/", ...}
 * and that address answers without a key, with the same job numbers as the site map, plus title, place, day and department. There are two of them (observed 2026-12-30):
 *   org "companies/..."  jobsapi-google.m-cloud.io/api/job/search?pageSize=100&companyName=<org>              -> { totalHits, nextPageToken, searchResults: [{ job }] }   a page above 100 answers 10
 *                        the next page is asked with pageToken: `offset` stands still at 5,000 without saying so (Home Depot: 25,066 jobs, the pages at 6,000 and 20,000 are the same bytes)
 *                        and the tokens go round after 5,100 jobs (AdventHealth, 2027-01-01: 7,440 jobs, 51 pages of new ones, then nothing new). `id` is a number the address takes ranges of
 *                        (`id < 24000000` 4,394 + `id >= 24000000` 3,046 = 7,440, and the same at three other cuts), so a longer list is cut by job number until each piece fits.
 *   org "1637"           jobsapi-internal.m-cloud.io/api/job?Organization=1637&limit=100&offset=1              -> { totalHits, queryResult: [job] }        offset counts from 1
 *                        asked in a fixed order: without one the pages shift and jobs fall between them (NYU Langone, 2027-01-01: 1,491 of 1,519; sorted by id 1,519)
 * Neither host publishes a robots.txt (404). A site whose page names no such address keeps its site map.
 */
import { countryName, employerOfHost } from './open-boards.mjs';

export const SYMPHONY_PAGE = 100;
export const SYMPHONY_MOST = 5000;   // what one question gives, whatever its total says
/** The front page -> { org, api } or null. */
export function symphonyOptions(html) {
  const at = String(html).search(/cws_opts\s*=\s*\{/); if (at < 0) return null; const s = String(html).slice(at, at + 4000); const say = n => new RegExp(`"${n}"\\s*:\\s*"([^"]*)"`).exec(s)?.[1].replace(/\\\//g, '/') ?? null;
  const org = say('org'), api = say('api'); if (!org || !/^(companies\/[\w-]+|\d+)$/.test(org) || !/^https:\/\/jobsapi-(google|internal)\.m-cloud\.io\/api\/$/.test(api ?? '')) return null; return { org, api };
}
const pageUrl = ({ org, api }, n, token, ids) => (org.startsWith('companies/')
  ? `${api}job/search?pageSize=${SYMPHONY_PAGE}&companyName=${org}${ids ? `&customAttributeFilter=${encodeURIComponent(ids)}` : ''}${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`
  : `${api}job?Organization=${org}&sortfield=id&sortorder=ascending&limit=${SYMPHONY_PAGE}&offset=${n + 1}`);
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
  const bump = (k, n = 1) => { c[k] = (c[k] || 0) + n; }; const jobs = new Map(), seen = new Set(); let total = null, off = 0, asked = 0, stop = false; const big = o.org.startsWith('companies/');
  // One piece of the list: job numbers from `lo` (kept) to `hi` (not kept). A piece longer than one question gives is cut at the middle number of its own first page. Returns the answer that failed when it was the very first one.
  const piece = async (lo, hi) => {
    const ids = [lo === null ? null : `id >= ${lo}`, hi === null ? null : `id < ${hi}`].filter(Boolean).join(' AND '); const mine = new Set(); let here = null, token = null;
    for (let n = 0; here === null || n < here; n += SYMPHONY_PAGE) {
      if (asked && late()) { stop = true; return null; } await pause(); const first = !asked++; const r = await fetchText(pageUrl(o, n, token, ids)); let d = null; try { d = JSON.parse(r.text); } catch { /* below */ }
      const list = d?.searchResults?.map(x => x.job) ?? d?.queryResult ?? (d?.totalHits === 0 ? [] : null);
      if (r.status !== 200 || !Array.isArray(list) || !Number.isInteger(d.totalHits)) { stop = true; return !first ? null : r.status === 200 ? { status: 200, data: null, error: 'the answer is not the job list of this system', fail_evidence: { headers: {}, head: String(r.text).slice(0, 300) } } : r; }
      here = d.totalHits; total ??= here; const before = mine.size; for (const j of list) { mine.add(j?.id); if (seen.has(j?.id)) continue; seen.add(j?.id); const row = symphonyJob(j, host); if (row) jobs.set(row.id, row); else off++; }
      if (big && !n && here > SYMPHONY_MOST) {
        const nums = list.map(j => Number(j?.id)).filter(x => Number.isSafeInteger(x) && x > 0).sort((a, b) => a - b); const cut = nums[nums.length >> 1];
        if (cut > (nums[0] ?? 0)) { bump('symphony_cuts'); await piece(lo, cut); if (!stop) await piece(cut, hi); return null; }
      }
      token = d.nextPageToken || null; if (mine.size === before || (big && !token)) return null;   // a page with nothing new to this piece is the end, whatever the total says
    }
    return null;
  };
  const failed = await piece(null, null); if (failed) return failed;
  bump('symphony_sites'); bump('symphony_jobs', jobs.size); bump('symphony_not_on_site', off); const short = Math.max(0, total - seen.size); bump('symphony_short', short);
  return { status: 200, data: { jobs: [...jobs.values()], declared_total: total - off, ...(stop || short > Math.max(2, total * 0.002) ? { partial: true } : {}) } };
}

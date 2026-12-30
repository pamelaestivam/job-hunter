/**
 * site-map-boards.mjs: an employer's open jobs from the site map of its own career site, for three systems that write the job's title and town in its address (2026-12-29).
 *
 * RADANCY (TalentBrew). MEASURED 2026-12-29 on 23 employers found by the DNS question (engine/experiments/career-hosts.mjs): 20 answered with one uniform file, `https://<host>/sitemap.xml`, 16,000 jobs in all
 * (UnitedHealth 6,534, IKEA 1,276, Palo Alto Networks 1,168, Intuit 588). Their robots.txt refuses `/search-jobs/` and nothing else, so the search is never asked and the file is.
 * A job is `/job/<town>/<title>/<organisation>/<number>`; the town's state and country come from the file's own location pages, `/location/<town-state-country>-jobs/<organisation>/<ids>/<level>`,
 * whose ids run country, state, county, town. The file gives no posting date and no requisition number.
 *
 * A file of exactly 500 jobs, or a whole multiple of it, is a window (Mayo Clinic and Walgreens, both 500): it closes nothing.
 *
 * FINDLY (now Radancy's too). `https://<host>/jobsitemap` hands over the file its vendor writes each day: `/job/<number>/<title>-<town>-<two letters>/`. MEASURED 2026-12-29: Home Depot 25,066 jobs,
 * Cleveland Clinic 2,643, DXC 1,382; eleven listed jobs of eleven opened were live. The two letters are a state or a country, and only the whole file says which (`codeReader`).
 *
 * PAGEUP. `https://<host>/sitemap.xml`, `/jobs/<title>-<town>-<state>-<country>-<id>` (Michigan State 474). Mostly universities and hospitals.
 */
import { decodeEntities } from '../html.mjs';
import { splitAddressWords } from './eightfold-board.mjs';
import { countryName, employerOfHost } from './open-boards.mjs';

const CAP = 500;
/** /job/<town>/<title>/<organisation>/<number>; a site in another language writes its own word for job, and only a job ends in a number this long. */
const JOB = /\/(?!location|employment|category|business)[^/]+\/([^/]+)\/([^/]+)\/\d+\/(\d{8,})\/?$/;
const US = '6252001';   // the number of the United States in the ids: some sites write its name in their own language
const CAPS = new Set(['ai', 'ml', 'hr', 'it', 'ui', 'ux', 'us', 'usa', 'uk', 'uae', 'emea', 'apac', 'ii', 'iii', 'iv', 'vp', 'sap', 'qa', 'crm', 'erp', 'aws', 'sql', 'rn', 'lpn', 'cna', 'icu', 'cdl', 'pt']);
const SMALL = new Set(['of', 'and', 'or', 'the', 'for', 'to', 'in', 'on', 'at', 'with', 'a', 'de', 'la', 'du', 'des', 'et']);
const unslug = s => { let x = s; try { x = decodeURIComponent(s); } catch { /* kept as written */ } return x.replace(/-+/g, ' ').trim(); };
export const showSlug = s => unslug(s).split(' ').filter(Boolean).map((w, i) => (CAPS.has(w) ? w.toUpperCase() : SMALL.has(w) && i ? w : w[0].toUpperCase() + w.slice(1))).join(' ');

/** What the location pages say: slug of a town (or state, or country) -> the one place it can be, as words. A name that is several places keeps only what they share. */
export function placesOfMap(urls) {
  const byIds = new Map();
  for (const u of urls) { const m = /\/[a-z]+\/([^/]+)\/\d+\/(\d+(?:-\d+)*)\/([234])$/.exec(u); if (m && !JOB.test(u)) byIds.set(m[2], { slug: m[1].replace(/-(jobs|emplois|stellenangebote|vacatures|empleos|lavori|vagas)$/, ''), level: Number(m[3]) }); }
  const out = new Map(); const cut = (slug, tail) => (tail && slug.endsWith(`-${tail}`) ? slug.slice(0, -tail.length - 1) : null);
  for (const [ids, { slug, level }] of byIds) {
    const p = ids.split('-'); const country = byIds.get(p[0])?.level === 2 ? byIds.get(p[0]).slug : p[0] === US && slug.endsWith('-united-states') ? 'united-states' : null; const nation = p[0] === US ? 'United States' : country ? showSlug(country) : null;
    const region = level === 4 && p.length > 2 ? byIds.get(p.slice(0, 2).join('-'))?.slug ?? null : null;
    let name, place;
    if (level === 2) { name = slug; place = [showSlug(slug)]; if (p[0] === US) place = ['United States']; if (p[0] === '1000000000100') place = ['Remote']; }
    else if (level === 3) { name = cut(slug, country); if (!name) continue; place = [showSlug(name), nation]; }
    else { name = cut(slug, region); const r = region && country ? cut(region, country) : null; if (!name || !r || !nation) continue; place = [showSlug(name), showSlug(r), nation]; }
    const had = out.get(name); if (!had) out.set(name, place); else if (had.join() !== place.join()) out.set(name, had.at(-1) === place.at(-1) ? [place[0], place.at(-1)].filter((x, i, l) => l.indexOf(x) === i) : [place[0]]);
  }
  return out;
}

/** The file -> { jobs, declared_total, partial? }, or null when it is not a site map of this kind. */
export function parseRadancyMap(xml, host) {
  if (!/<urlset\b/.test(xml) || !/<\/urlset>\s*$/.test(xml)) return null;
  const urls = [...xml.matchAll(/<loc>\s*([^<]*?)\s*<\/loc>/g)].map(m => decodeEntities(m[1])); const places = placesOfMap(urls); const jobs = new Map(); const employer_id = employerOfHost(host); let unplaced = 0;
  for (const url of urls) {
    const m = JOB.exec(url); if (!m || jobs.has(m[3])) continue; const at = places.get(m[1]); if (!at) unplaced++;
    jobs.set(m[3], { id: m[3], title: showSlug(m[2]), department: null, posted: null, name: null, employer_id, url, places: [(at ?? [showSlug(m[1])]).join(', ')] });
  }
  if (!jobs.size && !urls.some(u => /\/(search-jobs|job-location|category|location|employment)\b/.test(u))) return null;
  return { jobs: [...jobs.values()], unplaced, declared_total: jobs.size, ...(jobs.size && jobs.size % CAP === 0 ? { partial: true } : {}) };
}

const STATES = Object.freeze(Object.fromEntries('al Alabama|ak Alaska|az Arizona|ar Arkansas|ca California|co Colorado|ct Connecticut|de Delaware|dc District of Columbia|fl Florida|ga Georgia|hi Hawaii|id Idaho|il Illinois|in Indiana|ia Iowa|ks Kansas|ky Kentucky|la Louisiana|me Maine|md Maryland|ma Massachusetts|mi Michigan|mn Minnesota|ms Mississippi|mo Missouri|mt Montana|ne Nebraska|nv Nevada|nh New Hampshire|nj New Jersey|nm New Mexico|ny New York|nc North Carolina|nd North Dakota|oh Ohio|ok Oklahoma|or Oregon|pa Pennsylvania|ri Rhode Island|sc South Carolina|sd South Dakota|tn Tennessee|tx Texas|ut Utah|vt Vermont|va Virginia|wa Washington|wv West Virginia|wi Wisconsin|wy Wyoming'.split('|').map(x => [x.slice(0, 2), x.slice(3)])));
const TERRITORY = new Set(['pr', 'gu', 'vi']);
/** Letters that are a state and never a country's code here, and the reverse. `in`, `ca`, `de`, `co` and the like can be both. */
const isCountry = code => countryName(code) !== code && countryName(code).length > 2;
/** Reads the two letters at the end of an address the way this employer's whole file uses them: a file with states only, countries only, or both. A code that can be either in a file with both names nothing. */
export function codeReader(codes) {
  let states = 0, countries = 0; for (const c of codes) { const s = Boolean(STATES[c]), n = isCountry(c); if (TERRITORY.has(c)) continue; if (s && !n) states++; else if (n && !s) countries++; }
  if (countries * 50 < states) countries = 0; if (states * 50 < countries) states = 0;   // a handful among thousands is a slip or one office abroad
  return c => { const s = STATES[c], n = isCountry(c); if (s && n) return !countries ? [s, 'United States'] : !states ? [countryName(c)] : []; return s ? [s, 'United States'] : n ? [countryName(c)] : null; };
}
const list = xml => (/<urlset\b/.test(xml) && /<\/urlset>\s*$/.test(xml) ? [...xml.matchAll(/<loc>\s*([^<]*?)\s*<\/loc>/g)].map(m => decodeEntities(m[1])).filter(Boolean) : null);
const words = s => (s ?? []).map(x => showSlug(x)).filter((x, i, l) => l.indexOf(x) === i);

export function parseFindlyMap(xml, host, towns) {
  const urls = list(xml); if (!urls) return null; const found = urls.map(u => [u, /\/job\/(\d+)\/(.*?)\/?$/.exec(u)]).filter(x => x[1]); if (!found.length && urls.length) return null;
  const codeOf = slug => /-([a-z]{2})$/.exec(slug)?.[1] ?? null; const read = codeReader(found.map(x => codeOf(x[1][2])).filter(Boolean)); const jobs = new Map(); const employer_id = employerOfHost(host); let unplaced = 0;
  for (const [url, m] of found) {
    const slug = m[2]; const code = codeOf(slug); const region = code ? read(code) : null; const rest = region ? slug.slice(0, -3) : slug; let title = rest, place = region ?? [];
    if (/-remote$/.test(rest) || slug === 'remote') { title = rest.replace(/-remote$/, ''); place = [...place, 'Remote']; }
    else if (region) { const s = splitAddressWords(`${rest}-${(region.length ? region : ['United States']).join('-')}`, towns); if (s.place) { title = s.title; const town = words(s.place.slice(0, 1)); if (town[0] === (region[0] ?? 'United States')) unplaced++; place = [...(town[0] === 'United States' ? [] : town), ...region]; } else unplaced++; }
    if (!showSlug(title)) title = rest; jobs.set(m[1], { id: m[1], title: showSlug(title), department: null, posted: null, name: null, employer_id, url, places: place.length ? [[...new Set(place)].join(', ')] : [] });
  }
  return { jobs: [...jobs.values()], unplaced, declared_total: jobs.size };
}

export function parsePageUpMap(xml, host, towns) {
  const urls = list(xml); if (!urls) return null; const jobs = new Map(); const employer_id = employerOfHost(host); let unplaced = 0;
  for (const url of urls) {
    const slug = /\/jobs\/([^/?#]+)\/?$/.exec(url)?.[1]; if (!slug || slug === 'search') continue; const id = /-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(slug)?.[1] ?? null; const said = id ? slug.slice(0, -id.length - 1) : slug;
    const s = splitAddressWords(said, towns); if (!s.place) unplaced++; const title = showSlug(s.title || said); if (!title) continue;
    jobs.set(id ?? slug, { id: id ?? slug, title, department: null, posted: null, name: null, employer_id, url, places: s.place ? [words(s.place).join(', ')] : [] });
  }
  if (!jobs.size && !urls.some(u => u.includes(`://${host}/`))) return null;   // two sites of four hand over a file with one empty address: no list, not an empty one
  return { jobs: [...jobs.values()], unplaced, declared_total: jobs.size };
}

const PARSE = { radancy: parseRadancyMap, findly: parseFindlyMap, pageup: parsePageUpMap };
export const SITE_MAP_SYSTEMS = Object.freeze(Object.keys(PARSE));

/** One board, one request. `towns` comes from the lake the shard reads (placeNames of eightfold-board.mjs). */
export async function readSiteMapBoard(ats, url, c, fetchText, towns) {
  const r = await fetchText(url); if (r.status !== 200 || r.robots === 'disallowed' || typeof r.text !== 'string') return r;
  const d = PARSE[ats](r.text.replace(/^\uFEFF/, ''), new URL(url).hostname, towns); if (!d) return { status: 200, data: null, error: 'the answer is not the site map of this system', fail_evidence: { headers: {}, head: r.text.slice(0, 300) } };
  c.site_map_jobs = (c.site_map_jobs || 0) + d.jobs.length; c.site_map_place_unread = (c.site_map_place_unread || 0) + d.unplaced; if (d.partial) c.site_map_windows = (c.site_map_windows || 0) + 1;
  const { unplaced, ...data } = d; return { status: 200, data };
}

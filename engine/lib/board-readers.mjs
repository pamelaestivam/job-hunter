/**
 * board-readers.mjs: how a public job board is addressed and what its list looks like, with nothing about anybody's search.
 *
 * Moved out of board-sweep.mjs, discover.mjs and board-universe.mjs on 2026-12-25 (which re-export every name, so their callers did not
 * change), because the market harvest runs from the public runner repository and needs these and none of the rest of those three files.
 */
import { listUrlOf as pageUpList } from './pageup-feed.mjs';
import { gatedFetchJson, gatedFetchText } from './net-client.mjs';
import { isRecognisedPlace } from './geo.mjs';
import { decodeEntities } from './html.mjs';
import { AVATURE_SITES } from './market/career-site-hosts.mjs';
import { listUrlOf as ripplingListUrl } from './rippling-feed.mjs';

/** Names of the Bay Area as a location facet writes them. */
export const BOX_HINTS = [
  'san jose', 'santa clara', 'sunnyvale', 'cupertino', 'mountain view', 'palo alto',
  'milpitas', 'campbell', 'los gatos', 'saratoga', 'fremont', 'newark', 'union city',
  'redwood city', 'menlo park', 'san carlos', 'belmont', 'morgan hill', 'gilroy',
  'san mateo county', 'santa clara county', 'silicon valley', 'bay area', 'california',
];

export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const jitter = (base = 90) => sleep(base + Math.floor(Math.random() * base));

/** A token that is the employer's own web address (careers.acme.com), not its name on the system (`acme`, or `acme.na` on Teamtailor's American server). */
export const ownAddress = token => String(token).split('.').length > 2;

export const BOARD_URL = {
  greenhouse: t => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(t)}/jobs`,
  // Lever runs a second, European server; a board there answers 404 on the first one. Its token is written `eu~name` (2026-12-29: Mobileye, Quantinuum, OLX ... were never read)
  lever: t => `https://api.${/^eu~/.test(t) ? 'eu.' : ''}lever.co/v0/postings/${encodeURIComponent(String(t).replace(/^eu~/, ''))}?mode=json`,
  ashby: t => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(t)}`,
  workday: t => { const w = workdayParts(t); return `https://${w.host}/wday/cxs/${w.tenant}/${w.site}/jobs`; },
  bamboohr: t => `https://${t}.bamboohr.com/careers/list`,
  icims: t => `https://${t}.icims.com/jobs/search?ss=1&in_iframe=1&pr=0`,
  smartrecruiters: t => srGroupsUrl(t, 0),   // the groups list starts at page 0 (observed 2026-12-22)
  jobvite: t => jobviteUrl(t),
  gem: t => `https://api.gem.com/job_board/v0/${encodeURIComponent(t)}/job_posts/`,
  workable: t => `https://apply.workable.com/api/v3/accounts/${encodeURIComponent(t)}/jobs`,
  rippling: t => ripplingListUrl(t),   // the hosted pages ask for a browser check; the public board API answers (lib/rippling-feed.mjs)
  oracle: host => `https://${host}/hcmRestApi/resources/latest/recruitingCESites?onlyData=true&limit=200`,   // the server's own list of career sites; the reader goes on from it (lib/market/oracle-board.mjs)
  // systems whose whole board is public without an account (lib/market/open-boards.mjs)
  paylocity: t => `https://recruiting.paylocity.com/recruiting/jobs/All/${encodeURIComponent(t)}`,
  personio: t => `https://${t}.jobs.personio.de/xml`,
  breezy: t => `https://${t}.breezy.hr/json`,
  recruitee: t => `https://${ownAddress(t) ? t : `${t}.recruitee.com`}/api/offers/`,
  teamtailor: t => `https://${ownAddress(t) ? t : `${t}.teamtailor.com`}/jobs.rss?per_page=1000`,   // without a number the feed stops at 100 jobs and does not say so: 71 boards stood at exactly 100 on 2026-12-30, Autoliv at 100 of 311
  pinpoint: t => `https://${ownAddress(t) ? t : `${t}.pinpointhq.com`}/postings.json`,
  homerun: host => `https://${host}/`,
  softgarden: host => `https://${host}/${/\.softgarden\.io$/.test(host) ? '' : 'jobs.feed.json'}`,   // the token is the host
  jazzhr: t => `https://${t}.applytojob.com/apply`,
  gupy: t => `https://${t}.gupy.io/`, traffit: t => `https://${t}.traffit.com/public/job_posts/published`, trakstar: t => `https://${t}.hire.trakstar.com/`,   // 2027-01-01, lib/market/open-boards.mjs
  herp: t => `https://herp.careers/v1/${t}`, hrmos: t => `https://hrmos.co/pages/${t}/jobs`, manatal: t => `https://www.careers-page.com/${t}`, hiringthing: t => `https://${t}.hiringthing.com/`, talentsoft: t => `https://${t}.talent-soft.com/offre-de-emploi/liste-toutes-offres.aspx?all=1&mode=list`,
  zoho: t => { const [n, ...d] = String(t).split('.'); return `https://${n}.zohorecruit.${d.join('.') || 'com'}/jobs/Careers`; },   // `acme` or, in the system's other regions, `acme.in`, `acme.eu`
  comeet: t => `https://www.comeet.com/jobs/${String(t).replace('|', '/')}`,
  applitrack: t => `https://www.applitrack.com/${t}/onlineapp/jobpostings/Output.asp?all=1`,   // lib/market/applitrack-board.mjs
  adp: t => { const [cid, cc] = String(t).split('|'); return `https://workforcenow.adp.com/mascsr/default/careercenter/public/events/staffing/v1/job-requisitions?cid=${encodeURIComponent(cid)}&ccId=${encodeURIComponent(cc ?? '')}&lang=en_US&locale=en_US`; },
  phenom: host => `https://${host}/widgets`,   // what the employer's own career site asks for its list; the token is the host (lib/market/phenom-board.mjs)
  radancy: host => `https://${host}/sitemap.xml`, dejobs: host => `https://${host}/sitemaps/jobs_1.xml`, findly: host => `https://${host}/jobsitemap`, pageup: host => (/^\d+~/.test(host) ? pageUpList(host) : `https://${host}/sitemap.xml`), attrax: host => `https://${host}/sitemap.xml`, happydance: host => `https://${host}/sitemap.xml`,   // the employer's own site map; the token is the host (lib/market/site-map-boards.mjs)
  careerplug: t => `https://${t}.careerplug.com/jobs`,   // lib/market/careerplug-board.mjs
  taleo: t => `https://${t}.taleo.net/careersection/`,   // one employer, all its career sections (lib/market/taleo-board.mjs)
  nas: host => `https://${host}/search/searchresultslist`,   // what the site itself asks for its list of jobs (lib/market/nas-board.mjs)
  paradox: host => `https://${host}/jobs`, avature: host => `https://${host}/${AVATURE_SITES[host] ?? 'careers'}/`.replace(/(?<!JobOpenings)\/$/, '/SearchJobs/'),   // the employer's own list of jobs, drawn on its server (lib/market/paradox-board.mjs, avature-board.mjs)
  successfactors: host => `https://${host}/sitemal.xml`,   // the employer's own file of every open job; the token is the host (lib/market/successfactors-file.mjs)
  workablefile: () => 'https://www.workable.com/boards/workable.xml',   // every open job on Workable in one published file (lib/market/workable-file.mjs)
  eightfold: host => `https://${host}/careers/sitemap.xml`,   // every open job in one file; the token is the host (lib/market/eightfold-board.mjs)
};

/** The SmartRecruiters CAREER SITE (not the API, whose robots.txt is closed for good): postings grouped under a city heading. */
export const SR_MAX_PAGES = 12;
export const srGroupsUrl = (slug, page) => `https://careers.smartrecruiters.com/${encodeURIComponent(slug)}/api/groups?page=${page}`;

/** A Jobvite board: one page lists every posting, grouped under department headings (measured on three boards, 2026-10-27). */
export const jobviteUrl = slug => `https://jobs.jobvite.com/${encodeURIComponent(slug)}/jobs`;
/** The address a Jobvite board embedded in an employer's own page loads in its iframe (measured on SiMa AI, 2026-10-28). */
export const jobviteEmbedUrl = slug => `https://jobs.jobvite.com/${encodeURIComponent(slug)}/?nl=1&fr=false`;

/** How many list pages of an iCIMS portal one screen reads. A bigger portal is a SAMPLE and its entry says so. */
export const ICIMS_MAX_PAGES = 6;
/** Systems whose every board is its own host, and so has its own robots.txt. */
export const PER_TENANT_HOST = new Set(['workday', 'bamboohr', 'icims', 'eightfold', 'oracle', 'personio', 'breezy', 'recruitee', 'teamtailor', 'pinpoint', 'jazzhr', 'successfactors', 'phenom', 'radancy', 'findly', 'pageup', 'dejobs', 'attrax', 'softgarden', 'homerun', 'happydance', 'nas', 'paradox', 'avature', 'careerplug', 'taleo', 'gupy', 'traffit', 'trakstar', 'zoho', 'hiringthing', 'talentsoft']);
export const icimsPageUrl = (t, page) => `https://${t}.icims.com/jobs/search?ss=1&in_iframe=1&pr=${page}`;

export const strip = h => decodeEntities(String(h ?? '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, '\n').replace(/&nbsp;/g, ' ')).replace(/[ \t]+/g, ' ');

/**
 * The rows of one iCIMS list page: [{id, title, location}]. iCIMS renders each posting as a link to /jobs/<id>/<slug>/job with
 * the title inside, followed by a "Job Locations" label and the value on the next line ("US-CA-San Jose"). The markup is NOT
 * observed from this container (it cannot reach an iCIMS host), so the parser is tolerant, works on text between one posting
 * link and the next, and reports (`unlocated`) every row it could not place so a wrong guess is a number, not a silence.
 * The first runner read (2026-10-27) found the real structure; the fixtures in the suite are copied from it.
 */
export function parseIcimsList(html) {
  const text = String(html ?? '');
  const anchors = [...text.matchAll(/<a\b[^>]*href="([^"]*\/jobs\/(\d+)\/[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)];
  const rows = [];
  const seen = new Map();
  anchors.forEach((m, i) => {
    const id = m[2];
    // The heading inside the anchor is the title; the anchor's first TEXT is a screen-reader label ("Position Title"), observed on a runner.
    const head = /<h\d\b[^>]*>([\s\S]*?)<\/h\d>/i.exec(m[3]);
    const title = (head ? strip(head[1]) : strip(m[3])).split('\n').map(s => s.trim()).filter(Boolean).filter(s => !/^((job|position) title|apply|view|learn more)$/i.test(s))[0] ?? '';
    const end = i + 1 < anchors.length ? anchors[i + 1].index : Math.min(text.length, m.index + 3000);
    const lines = strip(text.slice(m.index + m[0].length, end)).split('\n').map(s => s.trim()).filter(Boolean);
    let location = null;
    // PRIMARY, by the map-marker icon: every template that shows a place puts a glyphicons-map-marker in the field's <dt>, whatever the
    // portal calls the field ("Location", "Job Locations", "Site : City" + "Site : State", ...). Observed on 2,543 portals 2026-10-27.
    {
      const region = text.slice(m.index + m[0].length, end);
      const locs = [];
      for (const f of region.matchAll(/<dt\b[^>]*>([\s\S]*?)<\/dt>\s*<dd\b[^>]*>([\s\S]*?)<\/dd>/gi)) {
        if (!/map-marker/i.test(f[1])) continue;
        const label = strip(f[1]).replace(/\s+/g, ' ').trim();
        const vals = strip(f[2]).split('\n').map(x => x.replace(/,\s*$/, '').trim()).filter(Boolean);
        if (!vals.length) continue;
        // A state, province, region or country field completes the city before it ("Hickory" + "NC"); any other field is a place of its own.
        if (/\b(state|province|region|country)\b/i.test(label) && locs.length) locs[locs.length - 1] += `, ${vals.join(', ')}`;
        else locs.push(...vals);
      }
      if (locs.length) location = locs.slice(0, 6).join(' | ');
    }
    // FALLBACK, from the first observation (abudhabi-nyu): <dt class="iCIMS_JobHeaderField"> ... <span class="sr-only field-label">Location</span></dt>
    // <dd class="iCIMS_JobHeaderData"><span> AE-Abu Dhabi,</span> ... so the label is "Location" (older templates: "Job Locations") and
    // a value that ends in a comma continues on the next line (several places).
    const k = location ? -1 : lines.findIndex(l => /^(job )?locations?\b/i.test(l));
    if (k >= 0) {
      const parts = [];
      const first = lines[k].replace(/^(job )?locations?\s*[:\-]?\s*/i, '');
      if (first) parts.push(first);
      for (let j = k + 1; j < lines.length && parts.length < 6; j++) {
        parts.push(lines[j]);
        if (!/,\s*$/.test(lines[j])) break;
      }
      location = parts.map(x => x.replace(/,\s*$/, '').trim()).filter(Boolean).join(' | ') || null;
    }
    if (!location) location = lines.find(l => /\b[A-Z]{2}-[A-Z]{2}-[A-Za-z]/.test(l)) ?? null;
    const prev = seen.get(id);
    if (prev) { if (!prev.title && title) prev.title = title; if (!prev.location && location) prev.location = location; return; }
    const row = { id, title, location };
    seen.set(id, row);
    rows.push(row);
  });
  const pages = /Page\s+\d+\s+of\s+(\d+)/i.exec(strip(text))?.[1];
  return { rows, total_pages: pages ? Number(pages) : null };
}

/**
 * The rows of one Jobvite list page: [{id, title, location}]. Two layouts were observed and both are read: a table
 * (`<td class="jv-job-list-name"><a href="/{slug}/job/{id}">Title</a></td><td class="jv-job-list-location">Place</td>`) and a list
 * (`<a href="/{slug}/job/{id}"><div class="jv-job-list-name">Title</div><div class="jv-job-id">(Req #)</div><div class="jv-job-list-location">Place</div></a>`).
 * Found by recognition: a posting is an anchor to `/{slug}/job/{id}`; its place is the first `jv-job-list-location` element before the next posting.
 */
export function parseJobviteList(html, slug) {
  const text = String(html ?? '');
  const re = new RegExp(`<a\\b[^>]*href="(?:https?://jobs\\.jobvite\\.com)?/${String(slug).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/job/([A-Za-z0-9]+)[^"]*"[^>]*>([\\s\\S]*?)</a>`, 'gi');
  const anchors = [...text.matchAll(re)];
  const seen = new Set();
  const rows = [];
  anchors.forEach((m, i) => {
    const id = m[1];
    if (seen.has(id)) return;
    seen.add(id);
    const inner = m[2];
    const named = /class="[^"]*jv-job-list-name[^"]*"[^>]*>([\s\S]*?)<\/(?:div|td|span)>/i.exec(inner);
    const title = strip(named ? named[1] : inner).split('\n').map(x => x.trim()).filter(Boolean)[0] ?? '';
    const end = i + 1 < anchors.length ? anchors[i + 1].index : Math.min(text.length, m.index + m[0].length + 1200);
    const region = text.slice(m.index, end);
    const loc = /class="[^"]*jv-job-list-location[^"]*"[^>]*>([\s\S]*?)<\/(?:div|td|span)>/i.exec(region);
    const location = loc ? strip(loc[1]).split('\n').map(x => x.trim()).filter(Boolean).join(' | ') || null : null;
    rows.push({ id, title, location });
  });
  return { rows };
}

/** `tenant|wd5|site` -> the pieces of the Workday address. */
export function workdayParts(token) {
  const [first, shard, ...rest] = String(token).split('|');
  // `hostlabel~tenant`: the web address spells the tenant differently from the path (vhr-jazz.wd1 serves tenant vhr_jazz).
  const [label, tenant] = first.includes('~') ? first.split('~') : [first, first];
  return { tenant, shard, site: rest.join('|'), host: `${label}.${shard}.myworkdayjobs.com` };
}

// The robots-gated reads moved to lib/net-client.mjs (plan 94 action 9); the old names stay exported.
export const liveFetchJson = gatedFetchJson;
export const liveFetchText = gatedFetchText;

export const LIVE_DEPS = { fetchJson: liveFetchJson, fetchText: liveFetchText, pause: () => jitter(90) };

/**
 * Workday nests location facets: a group value can carry its own `facetParameter` and `values`. Flatten to a list of
 * {param, values:[{id, descriptor, count}]} so the matcher sees every level, whatever the tenant calls them.
 */
export function flattenFacets(facets) {
  const out = [];
  const walk = (f, param) => {
    const p = f.facetParameter ?? f.id ?? param;
    const vals = [];
    for (const v of f.values ?? []) {
      if (Array.isArray(v.values) && v.facetParameter) walk(v, v.facetParameter);
      else vals.push({ id: v.id ?? v.descriptor, descriptor: String(v.descriptor ?? v.id ?? ''), count: Number.isFinite(v.count) ? v.count : null });
    }
    if (p && vals.length) out.push({ param: p, values: vals });
  };
  for (const f of facets ?? []) walk(f, null);
  return out;
}

/**
 * Is this facet about PLACE? Decided by its values, not by its name.
 *
 * The name test was `/location/i` on the parameter, and it is the reason Applied Materials
 * reported "no in-box location facet offered" while offering `State_Region_Province`, `Country`
 * and `distance`: not one of those three contains the word location, so all three were skipped
 * before their values were ever looked at. The filter was keyed on our naming assumption rather
 * than on what the facet holds, which is the same defect class as reading a payload by array
 * index instead of by recognition.
 *
 * Two ways in, because either alone is wrong. A name that talks about geography is kept even if
 * its values are opaque, and a facet with any other name is kept when its values are mostly
 * places. `jobFamilyGroup` ("Marketing", "Engineering"), `workerSubType` ("Regular") and
 * `timeType` ("Full time") clear neither test, which is what makes the value test safe.
 */
export function isLocationFacet(param, values) {
  if (/location|country|state|region|province|city|distance|geo|site|office/i.test(param)) return true;
  if (!values.length) return false;
  const placeish = values.filter(v => looksLikePlaceName(v.descriptor)).length;
  return placeish / values.length >= 0.5;
}

/**
 * Is this Workday facet value inside the box? geo.mjs only treats a state or country as disqualifying when it FOLLOWS the
 * city ("Newark, NJ"), and Workday writes places both ways round and with other separators ("United States - New Jersey -
 * Newark", "Chile, San Jose de Maipo, Santiago", "US-CA-Santa Clara"). So the value is classified as written AND with its
 * segments reversed, and must be in-box in both: a qualifier in either order revokes it. geo.mjs itself is untouched
 * because the scout depends on it; the scout still filters every posting precisely, so this only keeps the SWEEP honest.
 */
export function facetValueInBox(descriptor, classify) {
  const d = String(descriptor ?? '').trim();
  if (!d || classify([d]).verdict !== 'in_box') return false;
  const parts = (/^[A-Za-z]{2,3}-[A-Za-z]{2}-/.test(d) ? d.split('-') : d.split(/\s*(?:,|>|:|\s-\s|\s\u2013\s)\s*/)).map(s => s.trim()).filter(Boolean);
  if (parts.length < 2) return true;
  return classify([parts.slice().reverse().join(', ')]).verdict === 'in_box';
}

/**
 * A permissive place test, wider than geo's commute classifier on purpose.
 *
 * `isRecognisedPlace` answers "did we recognise a place", and it says NO to "California",
 * because California is vague for a commute verdict. Here vagueness is irrelevant: the question
 * is whether this facet is about geography at all, and "California" is a decisive yes. HP and
 * Cadence both resolved on exactly that value.
 */
export function looksLikePlaceName(descriptor) {
  const d = String(descriptor ?? '').toLowerCase();
  if (!d) return false;
  if (BOX_HINTS.some(h => d.includes(h))) return true;
  if (/\b(county|region|state|province|city|area|metro|campus|remote|hybrid|onsite)\b/.test(d)) return true;
  return isRecognisedPlace(d);
}

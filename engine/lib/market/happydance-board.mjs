/**
 * happydance-board.mjs: an employer's open jobs from its own career site, for sites built by Happydance (2026-12-30).
 *
 * MEASURED that day on 14 of the 46 sites the DNS question found (engine/experiments/career-hosts.mjs): robots.txt says `Allow: /` and names the site map. The map lists every job, in every
 * language of the site (Caterpillar 807 jobs in twelve, Cognizant 1,972, Cushman & Wakefield 1,936, ADP 916, Fidelity 782, MGM Resorts 501), as `/<language>/<word for jobs>/<number>/<title>/`;
 * some sites split it (`/sitemap.xml` names `/en/jobs/sitemap.xml` and its sisters). The site's own search ignores every parameter a plain client sends (page 2 is page 1), so it is not used.
 *
 * The map says no place. A job's own page does, in its JobPosting data (seven pages of eight) or in its head line, so a page is opened ONCE, when the job is new: `held` is what the lake already
 * knows. A job whose page this read did not get to is still in the list, with the title its address gives and no place, so the list is whole every time and closes what it must.
 *
 * The first public read (harvest 52658553947) got all 18 lists whole, 12,725 jobs, and at the first job page of every site a check that a person is there. A refusal ends the pages of that site for
 * the run and is recorded (`happydance_refusals`); nothing is done to get around it. The jobs stay listed with title and address, and without a place.
 *
 * Several of these employers' Workday addresses refuse readers in robots.txt. That stays so: this reads another site, which allows it.
 */
import { decodeEntities, htmlToText, jsonLdBlocks, parseJsonLdBody } from '../html.mjs';
import { placeInAddress, readWendysPlaces } from './address-places.mjs';
import { NAMED_JOBS } from './career-site-hosts.mjs';
import { readPostingsFromPage } from '../jsonld-feed.mjs';
import { countryName, employerOfHost } from './open-boards.mjs';
import { OWN_LISTS } from './schwarz-board.mjs';
import { showSlug } from './site-map-boards.mjs';

/** /<...>/<word>/<number>/<title>/ ; a number has four digits or more (Pratt writes `132-25384`) and is not a year (`/events/2026/open-day/`); Hilti adds the language to it (`21056-en`). */
const JOB = /^https?:\/\/[^/]+\/(?:([^/]+)\/)?[^/]+\/((?!(?:19|20)\d\d\/)[A-Za-z]{0,6}[-_]?\d[\d-]{2,}\d)(?:-[a-z]{2})?\/([^/]+)\/?$/;
/** A part of a site map that speaks of jobs. The search for such maps (engine/market-job-maps.mjs) chooses its parts with the same words. */
export const SPEAKS_OF_JOBS = /job|career|vacan|position|opening|requisition|stelle|emploi|empleo|vaga/i;
const locs = xml => [...xml.matchAll(/<loc>\s*([^<]*?)\s*<\/loc>/g)].map(m => decodeEntities(m[1])).filter(Boolean);
const english = lang => (/^(en|en-us|us-en|usa|us)$/i.test(lang) ? 0 : /^(en-[a-z]{2}|[a-z]{2,4}-en)$/i.test(lang) || !lang ? 1 : 2);

/** The addresses of a map -> number -> { id, url, title }, the English page of each job first. */
export function jobsOfMap(urls, host = null) {
  const jobs = new Map(); const named = NAMED_JOBS[host];
  if (named) {
    for (const url of urls) {
      let u; try { u = new URL(url.replace(/^http:/, 'https:')); } catch { continue; } const m = u.hostname === host ? named.job.exec(u.pathname + u.search) : null; if (!m) continue; const lang = /^\/en(US)?\//.test(u.pathname) ? 0 : 1;
      const id = m.groups?.id ?? m[1], said = m.groups?.title ?? m[2] ?? id;
      if (!jobs.has(id) || lang < jobs.get(id).lang) jobs.set(id, { id, url: url.replace(/^http:/, 'https:'), ...(m.groups?.state ? { at: `${showSlug(m.groups.town)}, ${m.groups.state.toUpperCase()}` } : {}), title: named.bare ? null : showSlug(said.replace(/-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, '').replace(/_/g, '-')), lang });
    }
    return jobs;
  }
  for (const url of urls) { const m = JOB.exec(url); if (!m || (host && new URL(url).hostname !== host)) continue; const lang = english(m[1] ?? ''); const had = jobs.get(m[2]); if (!had || lang < had.lang) jobs.set(m[2], { id: m[2], url, title: showSlug(m[3]), lang }); }
  return jobs;
}

/** A feed whose items say "US, Arizona, Buckeye | Hair Stylist | $10 - $25 | Ref: AZ1545453W00CB2" -> jobs. */
export function jobsOfFeed(xml, host) {
  const jobs = new Map(); const field = (x, n) => decodeEntities(new RegExp(`<${n}>\\s*(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?\\s*</${n}>`).exec(x)?.[1] ?? '').trim();
  for (const [, x] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    let u; try { u = new URL(field(x, 'link')); } catch { continue; } const id = /\/(\d+)\/?$/.exec(u.pathname)?.[1]; const title = field(x, 'title'); if (u.hostname !== host || !id || !title) continue;
    const [land, state, ...town] = field(x, 'description').split(' | ')[0].split(',').map(p => p.trim()); const at = [town.join(', '), state, land === 'US' ? 'United States' : land ? countryName(land) : null].filter(Boolean).join(', '); const day = Date.parse(field(x, 'pubDate'));
    jobs.set(id, { id, title, url: u.origin + u.pathname, places: at ? [at] : [], posted: Number.isFinite(day) ? new Date(day).toISOString().slice(0, 10) : null });
  }
  return [...jobs.values()];
}

/** "Jan 29, 2024" (Wendy's) -> 2024-01-29; a day already written the common way stays as it is. */
const dayOf = x => { const t = String(x ?? '').trim(); if (!t || /^\d{4}-\d\d-\d\d/.test(t)) return t || null; const at = Date.parse(`${t} UTC`); return Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : null; };

/** Three employers' own pages, which carry no job data but name its parts (2027-01-01): a mark of the page -> where title, places and day stand. Sainsbury's writes a hidden block for readers, Danone its head lines, Publix its apply button. */
const MARKED = [
  { mark: 'class="hidden scraping"', title: /<div class="title">([^<]*)/, at: [/<div class="location">([^<]*)/] },
  { mark: 'dn-jobdetails__meta-head', title: /dn-jobdetails__meta-head">\s*<h1>([\s\S]*?)<\/h1>/, at: [/__procedure-icon--city">([^<]*)/, /dn-jobdetails__countries">([\s\S]*?)<\/span>/], day: /__posteddate">\s*Posted:([^<]*)/ },
  { mark: 'data-gtm-jn="', title: /data-gtm-jn="([^"]*)"/, at: [/data-gtm-jl="([^"]*)"/], day: /data-gtm-jdt="([^"]*)"/ },
];
export function jobOfMarks(html) {
  const m = MARKED.find(x => html.includes(x.mark)); if (!m) return null; const s = re => decodeEntities((re.exec(html)?.[1] ?? '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  const title = s(m.title), place = m.at.map(s).filter(Boolean).join(', '); return title && place ? { title, places: [place], posted: m.day ? dayOf(s(m.day)) : null, description: null } : null;
}

/** A job's own page -> { title, places, posted, description }, or null when it names no place. */
export function jobOfPage(html) {
  for (const block of jsonLdBlocks(html)) {   // the tag here is written `application/ld&#x2B;json`: the shared reader knows
    const d = parseJsonLdBody(block); if (!d) continue; const j = [d, ...(d?.['@graph'] ?? [])].flat().find(x => x?.['@type'] === 'JobPosting'); if (!j) continue;
    const places = [j.jobLocation ?? []].flat().map(l => { const a = l?.address ?? {}; const c = typeof a.addressCountry === 'string' ? a.addressCountry : a.addressCountry?.name; return [...new Set([a.addressLocality, a.addressRegion, /^[A-Za-z]{2}$/.test(c ?? '') ? countryName(c) : c].map(x => decodeEntities(String(x ?? '')).trim()).filter(x => x && x !== 'unavailable'))].join(', '); });
    if (j.jobLocationType === 'TELECOMMUTE') places.push('Remote');
    const out = [...new Set(places.filter(Boolean))]; if (out.length) return { title: j.title ? decodeEntities(String(j.title)).trim() : null, places: out, posted: dayOf(j.datePosted), description: j.description ? htmlToText(String(j.description)) : null };
  }
  const marked = /itemprop="jobLocation"[\s\S]{0,400}?itemprop="address" content="([^"]+)"/.exec(/itemtype="https?:\/\/schema\.org\/JobPosting"/.test(html) ? html : '');   // the same data written into the page's own tags (Shopify)
  if (marked) { const h = htmlToText(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? '').trim(); return { title: h || null, places: [decodeEntities(marked[1]).trim()], posted: dayOf(/itemprop="datePosted" content="([^"]+)"/.exec(html)?.[1]), description: null }; }
  const li = [...html.matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/g)].map(m => m[0]).find(x => /#map-marker|job-meta-location/.test(x)); if (!li) return null;
  const place = decodeEntities(li.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').replace(/^\s*Location\s+/, '').trim().split(' / ').map(x => x.trim()).filter(Boolean).join(', ');
  const title = /<meta property="og:title" content="([^"]*)"/.exec(html)?.[1]; return place ? { title: title ? decodeEntities(title).trim() : null, places: [place], posted: null, description: null } : null;
}

/** The last two parts of a job's address, in lower case: the same job under two addresses of one employer. */
export const addressKey = url => { try { return new URL(url).pathname.toLowerCase().split('/').filter(Boolean).slice(-2).join('/'); } catch { return null; } };
/** A page whose job is in a form the shared list's reader knows (Google's `af_initdata`), or null. */
export function jobOfOwnPage(html, url, page_format) {
  const x = readPostingsFromPage(html, url, { page_format }).postings[0]; const places = (x?.locations ?? []).map(l => (typeof l === 'string' ? l : [l.locality, l.region, l.country].filter(Boolean).join(', '))).filter(Boolean);
  return x?.title && places.length ? { title: x.title, places: [...new Set(places)], posted: dayOf(x.datePosted), description: x.description ?? null } : null;
}

/** A page without job data whose address says the town ("x-ray-technologist-us-vt-berlin-130-fisher-rd", UVM Health, 2026-12-30): its headline and that town, or null. */
export function jobOfAddress(url, html) {
  const m = /-us-([a-z]{2})-([a-z][a-z-]*?)-\d[^/]*\/?$/.exec(url); const h = decodeEntities(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1]?.replace(/<[^>]+>/g, ' ') ?? '').replace(/\s+/g, ' ').trim();
  return m && h ? { title: h, places: [`${showSlug(m[2])}, ${m[1].toUpperCase()}`], posted: null, description: null } : null;
}

/** A page without job data that names one job behind its "apply" (https://x.wd3.myworkdayjobs.com/Careers/job/Falmouth-UK/Electrician_R0032553-1/apply): its headline and the place that address says, or null. Fugro,
 *  Sandvik and Cygnet, 2026-12-30: their Workday boards ask not to be read and their own sites, which allow it, hold every job. The Workday address is only looked at, never asked. */
export function jobOfApplyLink(html) {
  const s = String(html ?? ''); const there = new Map([...s.matchAll(/https:\/\/[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com\/(?:[^"'\s<>?#]*?\/)?job\/([^/"'\s<>?#]+)\/[^/"'\s<>?#]*_([A-Za-z0-9-]+)/g)].map(m => [m[2], m[1]]));
  const h = decodeEntities(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(s)?.[1]?.replace(/<[^>]+>/g, ' ') ?? '').replace(/\s+/g, ' ').trim(); if (there.size !== 1 || !h) return null;
  let at; try { at = decodeURIComponent([...there.values()][0]); } catch { return null; } const place = at.replace(/^USA?-([A-Z]{2})-(.+)$/, '$2---$1').replace(/---/g, ', ').replace(/-/g, ' ').replace(/\s+/g, ' ').trim(); return place ? { title: h, places: [place], posted: null, description: null } : null;
}

/**
 * One site. `held`: number -> { title, places, posted } of the jobs whose page an earlier read opened. At most `pages` job pages are opened, `pause` apart, until `late()`.
 * A site whose map cannot be read whole answers with the failure and closes nothing.
 */
export async function readHappydanceBoard(url, host, c, fetchText, { held = new Map(), titled = new Map(), seed = null, pages = 100, pause = async () => {}, late = () => false, wants = () => false, day = Math.floor(Date.now() / 864e5), elsewhere = () => new Set(), towns = new Set() } = {}) {
  const named = NAMED_JOBS[host] ?? {}; if (named.index) url = /^https:/.test(named.index) ? named.index : `https://${host}${named.index}`; pages = pages && (named.pages ?? pages);
  const bump = (k, n = 1) => { c[k] = (c[k] || 0) + n; }; const whole = s => /<\/(urlset|sitemapindex)>(\s|<!--[^>]*-->)*$|<urlset\b[^>]*\/>\s*$/.test(s); const bad = (t, why) => ({ status: 200, data: null, error: why, fail_evidence: { headers: {}, head: String(t).slice(0, 300) } });
  if (named.list) {   // the site's own search answers, a hundred jobs to a page
    // One page without an answer used to end the list there: Lidl France stood at 100 of 286 jobs, seven Lidl countries at once (2027-01-02). Asked once more, for every list of this kind; a refusal is never asked again.
    const again = async (...q) => { const r = await fetchText(...q); if (r.robots === 'disallowed' || !(r.status === 0 || r.status >= 500)) return r; bump('happydance_list_page_again'); await pause(); return fetchText(...q); };
    const d = await OWN_LISTS[named.list](host, again, { pause, late, count: bump, wants, held, titled, jobOf: jobOfPage }); if (d.answer) return d.answer.status === 200 ? bad(d.answer.text, 'the answer is not the list of this site') : d.answer; bump('happydance_jobs', d.jobs.length); bump('happydance_list_short', d.short);
    return { status: 200, data: { jobs: d.jobs.map(j => ({ name: named.name ?? null, employer_id: named.employer ?? employerOfHost(host), ...j })), declared_total: d.total, ...(d.owed ? { pages_owed: d.owed } : {}), ...(d.short > Math.max(2, d.total * 0.002) ? { partial: true } : {}) } };
  }
  if (named.feed) {   // the employer's own feed of open jobs, everything in one answer
    const f = await fetchText(`https://${host}${named.feed}`); if (f.status !== 200 || f.robots === 'disallowed' || typeof f.text !== 'string') return f; if (!/<\/rss>\s*$/.test(f.text)) return bad(f.text, 'the answer is not a whole feed');
    const all = jobsOfFeed(f.text, host); bump('happydance_jobs', all.length); return { status: 200, data: { jobs: all.map(j => ({ ...j, department: null, name: named.name ?? null, employer_id: employerOfHost(host) })), declared_total: all.length } };
  }
  const r = await fetchText(url); if (r.status !== 200 || r.robots === 'disallowed' || typeof r.text !== 'string') return r;
  if (!whole(r.text)) return bad(r.text, 'the answer is not a whole site map');
  let urls = locs(r.text);
  if (/<sitemapindex\b/.test(r.text)) {
    const spoken = named.parts === 'any' ? urls.filter(u => SPEAKS_OF_JOBS.test(new URL(u).pathname + new URL(u).search)) : []; const parts = named.parts === 'any' ? (spoken.length ? spoken : urls.slice(0, 12)) : urls.filter(u => named.parts ? named.parts.test(u) : /\/[^/]+\/[^/]+\/sitemap\.xml$|\/jobs?\/sitemap\.xml$/.test(new URL(u).pathname)); if (!parts.length) return bad(r.text, 'the site map names no list of jobs'); urls = [];
    for (const u of parts) {
      if (new URL(u).hostname !== new URL(url).hostname) continue; await pause(); const p = await fetchText(u); if (p.status !== 200 || p.robots === 'disallowed' || typeof p.text !== 'string') return p;
      if (!whole(p.text)) return bad(p.text, 'a part of the site map is not whole'); urls.push(...locs(p.text));
    }
  }
  // Eploy builds the site and writes its own server into the map (nplweb.eploy.net): the same path on the employer's address is the page a person opens.
  const at = u => { try { return new URL(u).hostname; } catch { return null; } }; if (named.parts === 'any' && urls.length && !urls.some(u => at(u) === host) && new Set(urls.map(at)).size === 1) urls = urls.map(u => u.replace(`://${at(u)}/`, `://${host}/`));
  const days = named.days ? new Map([...r.text.matchAll(/<loc>\s*([^<]*?)\s*<\/loc>\s*<lastmod>(\d{4}-\d\d-\d\d)/g)].map(m => [decodeEntities(m[1]), m[2]])) : null;   // the map says the day of each job
  if (named.at) urls = urls.map(u => u.replace(named.at[0], named.at[1]));   // the map writes the address that leads to this one
  const found = jobsOfMap(urls, host); if (!found.size && !urls.some(u => u.includes(`://${host}/`))) return bad(r.text, 'the site map names no page of this site');
  if (named.parts === 'any' && !found.size) return bad(r.text, 'no address in the map reads like a job of this site');   // the site changed how it writes them: not an empty list
  const employer_id = named.employer ?? employerOfHost(host); const jobs = []; let stopped = false, opened = 0, gone = 0; bump('happydance_jobs', found.size);
  // `twin`: the numbers the lake holds on the employer's other board are listed there and not here.
  if (named.twin) { const there = elsewhere(named.twin); let n = 0; for (const id of [...found.keys()]) if (there.has(id.toUpperCase())) { found.delete(id); n++; } bump('happydance_on_other_board', n); }
  // What the shared list already read off these pages (Google, Meta: every job near the candidate), found by the job's address: not opened a second time.
  if (seed && named.seed) { const was = seed(named.seed); let n = 0; for (const j of found.values()) { const x = held.has(j.id) ? null : was.get(addressKey(j.url)); if (x) { if (!n) held = new Map(held); held.set(j.id, x); n++; } } bump('happydance_seeded', n); }
  // Wendy's own search says where its jobs are, ten at a time.
  if (named.search === 'wendys') { const want = new Set([...found.keys()].filter(id => !held.has(id))); if (want.size) held = new Map([...held, ...await readWendysPlaces(host, want, fetchText, { towns, pause, late, bump })]); }
  // What an address says of the place stands until the page is read. Such a job is known by what the page would have changed: it has no day, and its title and place are the address's.
  const said = new Map(); for (const j of found.values()) { const x = placeInAddress(j.url, towns); if (x) said.set(j.id, x); }
  const waits = id => { const had = held.get(id), x = said.get(id); return !had || Boolean(x && !had.posted && had.title === x.title && had.places?.[0] === x.place); };
  // Which pages: the next `pages` of the unknown ones, starting elsewhere each day, because a job the lake holds under another system stays unknown here and must not be opened first forever.
  const unknown = [...found.keys()].filter(waits); const lead = named.first ? unknown.filter(id => named.first.test(found.get(id).url)) : []; const rest = lead.length ? unknown.filter(id => !named.first.test(found.get(id).url)) : unknown;
  const leads = new Set(lead); const from = unknown.length > pages && rest.length ? (day * pages) % rest.length : 0; const open = new Set([...lead, ...rest.slice(from), ...rest.slice(0, from)].slice(0, pages));
  const inOrder = named.first ? [...lead, ...found.keys()].filter((id, i) => i < lead.length || !leads.has(id)).map(id => found.get(id)) : found.values();
  let busy = 0;   // answers in a row without a page
  for (const { lang, at, ...j } of inOrder) {
    const x = said.get(j.id); const base = { ...j, ...(x ? { title: x.title } : {}), department: null, name: named.name ?? null, employer_id, posted: days?.get(j.url) ?? null, places: at ? [at] : x ? [x.place] : [] }; if (!waits(j.id)) { jobs.push({ ...base, ...held.get(j.id) }); continue; }
    if (stopped || !open.has(j.id) || late()) { bump('happydance_pages_owed'); jobs.push(base); continue; }
    await pause(); bump('happydance_pages'); opened++; const p = await fetchText(j.url);
    if (p.status === 404 || p.status === 410) { bump('happydance_page_gone'); gone++; if (gone >= 5 && gone === opened) return bad(r.text, 'the map names pages that are not there: every job page asked was gone'); continue; }   // taken down since the map was written
    if (p.status === 429 || p.status === 403 || p.robots === 'disallowed') { stopped = true; bump('happydance_pages_refused'); (c.happydance_refusals ??= []).push({ host, status: p.status, robots: p.robots ?? null, said: String(p.refusal?.head ?? p.fail_evidence?.head ?? p.text ?? p.error ?? '').replace(/\s+/g, ' ').slice(0, 160) }); jobs.push(base); continue; }   // the list is read; the pages wait for another day
    // A server that is busy is left alone for ten turns after every third answer, and for the day after the ninth: on 2027-01-02 893 pages in a row were asked of servers that had said so.
    if (!(p.status > 0 && p.status < 500)) { bump('happydance_page_busy'); jobs.push(base); busy++; if (busy >= 9) { stopped = true; bump('happydance_sites_busy'); } else if (busy % 3 === 0) for (let i = 0; i < 10 && !late(); i++) await pause(); continue; } busy = 0;
    const got = p.status === 200 && typeof p.text === 'string' ? (named.page ? jobOfOwnPage(p.text, j.url, named.page) : null) ?? jobOfPage(p.text) ?? jobOfMarks(p.text) ?? jobOfAddress(j.url, p.text) ?? jobOfApplyLink(p.text) : null; if (!got) { bump('happydance_page_unread'); jobs.push(base); continue; }
    const { description, title, ...rest } = got; jobs.push({ ...base, ...rest, ...(title ? { title } : {}), ...(description && wants(j.id) ? { description } : {}) });
  }
  if (named.bare) for (const j of jobs) j.title ??= titled.get(j.id) ?? null;
  const listed = named.bare ? jobs.filter(j => j.title) : jobs; if (named.bare) bump('happydance_untitled_owed', jobs.length - listed.length);   // a number alone says nothing to a reader
  // The number says every job the site lists, also those whose page (the only place that names them) is still to be opened: Accenture's list was called whole with 2,319 jobs while 10,000 were waiting (2027-01-01).
  return { status: 200, data: { jobs: listed, declared_total: jobs.length, ...(listed.length < jobs.length ? { pages_owed: jobs.length - listed.length } : {}) } };
}

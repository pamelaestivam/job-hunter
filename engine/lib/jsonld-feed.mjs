/**
 * jsonld-feed.mjs, rungs 3 and 4 of the access ladder, as a real adapter.
 *
 * ## Why this exists, and why it is not a fallback
 *
 * After three probe rounds, six tier-1 employers had no working private API: Google, LinkedIn,
 * Meta, Apple, Microsoft, TikTok. Each round cost a runner trip and returned a different 404.
 * That loop does not converge, because a private search API is undocumented, unstable, and
 * shaped differently at every employer, so it can only ever be found by search.
 *
 * `JobPosting` JSON-LD is the opposite kind of thing. Employers publish it on every requisition
 * page **specifically so that machines can read it**, it is what Google for Jobs indexes, it is
 * schema.org, it is documented, and it is stable across employers because it is a standard. One
 * adapter reads all of them, and it guesses nothing.
 *
 * It also sits squarely inside rule 7: the employer publishing their own requisitions, on their
 * own domain, in a format they chose in order to be read.
 *
 * ## The cost model, which is the entire design
 *
 * This costs one request PER REQUISITION rather than per page of results. Naively that is
 * unaffordable for an employer with 4,000 openings. Three things make it cheap:
 *
 *   1. **`lastmod`**, the sitemap says which URLs changed. Fetch only those.
 *   2. **`seen.json`**, a URL whose posting we already hold is never re-fetched.
 *   3. **a hard cap**, reported as truncation when it binds, never silently.
 *
 * Steady state is therefore one sitemap request plus the genuinely new postings, which makes
 * this a BETTER fit for the hourly pulse than a search API: a search API has to re-read page
 * one every single time just to notice that something new appeared.
 */

import { robotsGate, retryAfterSeconds } from './net-client.mjs';
import { scheduler as politeness } from './politeness.mjs';
import {
  extractJsonLdJobs, extractMicrodataJobs, extractNextDataJobPost, extractSitemaps, extractEmbeddedState, extractAfInitData,
  describeAfInitData,
} from './endpoint-discovery.mjs';
import { extractBoqPosting } from './boq-posting.mjs';
import { extractAvaturePosting } from './avature-page.mjs';
import { describeJobPostingShape, describeShapeLine } from './microdata.mjs';
import { htmlToText, jsonLdBlocks } from './html.mjs';
import { classifyLocation, VERDICT } from './geo.mjs';
import {
  sitemapKind, parseSitemapIndex, parseUrlset, rankJobSitemaps, selectJobUrls, maybeGunzip,
} from './sitemap.mjs';
import { boardSet } from './page-memory.mjs';
import { addressKey } from './liveness.mjs';

/**
 * Resolve the sitemap(s) that list this employer's requisitions.
 *
 * Order of preference: what the registry states, then what robots.txt advertises. A configured
 * sitemap is trusted because a human put it there; a discovered one is ranked by name, because
 * a large employer's index lists dozens of children and fetching all of them to find the jobs
 * one is both slow and rude.
 */
/**
 * Conventional sitemap locations, tried when robots.txt does not advertise one.
 *
 * The 2026-08-15 rung-3 probe failed on FOUR employers with "robots.txt advertises no
 * sitemap" (Microsoft, TikTok, LinkedIn) or "robots.txt unreadable, 404" (Apple). Every one
 * of those was this function giving up too early: advertising a sitemap in robots.txt is
 * optional and always has been, and `/sitemap.xml` is the conventional location precisely so
 * that it does not need advertising. Treating "not advertised" as "does not exist" is the
 * same absence-is-not-evidence mistake the whole programme exists to remove.
 */
const CONVENTIONAL_SITEMAPS = [
  '/sitemap.xml', '/sitemap_index.xml', '/sitemap-index.xml',
  '/jobs/sitemap.xml', '/careers/sitemap.xml', '/sitemap-jobs.xml',
];

async function resolveSitemaps(c, fetchText) {
  const d = c.descriptor ?? {};
  if (d.sitemaps?.length) return { sitemaps: d.sitemaps, via: 'registry' };

  const origin = d.origin ?? (d.careers_url ? new URL(d.careers_url).origin : null);
  if (!origin) return { sitemaps: [], via: 'none', error: 'no sitemaps configured and no origin to discover from' };

  const tried = [];

  // 0. EXPLICIT candidates first, before robots.txt.
  //
  // Google exposed this ordering bug on 2026-08-15. Its robots.txt does advertise a sitemap,
  // so we took it and never tried the configured careers-path candidates, but the advertised
  // one is the whole-site index, whose children are `gmail/sitemap.xml`, `forms/sitemap.xml`
  // and so on, with no careers child anywhere. A configured candidate exists precisely because
  // someone established that the generic answer is the wrong one, so it has to outrank it.
  if (d.sitemap_candidates?.length) {
    for (const path of d.sitemap_candidates) {
      const url = path.startsWith('http') ? path : `${origin}${path}`;
      const r = await fetchText(url, { binary: true });
      if (!r.ok) { tried.push(`${path} ${r.error ?? r.status}`); continue; }
      const xml = maybeGunzip(r.buffer ?? Buffer.from(r.text ?? '')).toString('utf8');
      if (sitemapKind(xml) === 'unknown') { tried.push(`${path} answered 200 but is not a sitemap`); continue; }
      return { sitemaps: [url], via: `configured (${path})` };
    }
  }

  // 1. What robots.txt advertises, if it serves one at all. A 404 here is not fatal.
  const robots = await fetchText(`${origin}/robots.txt`);
  if (robots.ok) {
    const advertised = extractSitemaps(robots.text);
    if (advertised.length) return { sitemaps: advertised, via: 'robots.txt' };
    tried.push('robots.txt advertises none');
  } else {
    tried.push(`robots.txt ${robots.error ?? robots.status}`);
  }

  // 2. The conventional locations. One HEAD-ish GET each, stopping at the first that parses
  //    as a sitemap, an HTML 200 from a catch-all route is not a sitemap and must not count.
  for (const path of (d.sitemap_candidates ?? CONVENTIONAL_SITEMAPS)) {
    const url = `${origin}${path}`;
    const r = await fetchText(url, { binary: true });
    if (!r.ok) { tried.push(`${path} ${r.error ?? r.status}`); continue; }
    const xml = maybeGunzip(r.buffer ?? Buffer.from(r.text ?? '')).toString('utf8');
    if (sitemapKind(xml) === 'unknown') { tried.push(`${path} answered 200 but is not a sitemap`); continue; }
    return { sitemaps: [url], via: `conventional (${path})` };
  }

  return {
    sitemaps: [], via: 'none',
    error: `no sitemap found (${tried.slice(0, 4).join('; ')})`,
  };
}

/**
 * Walk a sitemap (following one level of index) into requisition URL entries.
 *
 * Only ONE level of index is followed on purpose. Sitemap indexes nest arbitrarily in theory,
 * and an unbounded walk over an employer's whole site is exactly the kind of crawl this
 * programme has no business doing. One level covers every real-world jobs sitemap.
 */
export async function collectUrls(sitemapUrls, fetchText, { maxSitemaps = 4, urlPattern }) {
  const entries = [];
  const visited = new Set();
  const notes = [];
  // An index-driven queue, NOT `for...of` over a reassigned array.
  //
  // The first version did `for (const sm of queue)` and then `queue = queue.concat(children)`
  // when it found an index. Reassigning the binding leaves the live iterator walking the OLD
  // array, so the child sitemaps were appended to something nothing was reading and every
  // index-style employer silently returned zero requisitions. Caught by the index test.
  const queue = sitemapUrls.slice(0, maxSitemaps);
  let followedIndex = false;
  // A job-shaped child sitemap we chose not to follow is a piece of the board we never saw.
  let childrenTruncated = sitemapUrls.length > maxSitemaps;

  for (let qi = 0; qi < queue.length; qi++) {
    const sm = queue[qi];
    if (visited.has(sm) || entries.length > 20_000) continue;
    visited.add(sm);
    const r = await fetchText(sm, { binary: true });
    if (!r.ok) { notes.push(`${sm} → ${r.error ?? `HTTP ${r.status}`}`); continue; }
    const xml = maybeGunzip(r.buffer ?? Buffer.from(r.text ?? '')).toString('utf8');
    const kind = sitemapKind(xml);
    if (kind === 'index' && !followedIndex) {
      followedIndex = true;
      if (!/<\/sitemapindex\s*>/i.test(xml)) notes.push(`${sm} was cut before its end (no closing </sitemapindex>)`);
      const jobShaped = rankJobSitemaps(parseSitemapIndex(xml)).filter(x => x.score > 0);
      if (jobShaped.length > maxSitemaps) childrenTruncated = true;
      const children = jobShaped.slice(0, maxSitemaps).map(x => x.loc);
      if (!children.length) {
        // Name what the index DID contain. "No job-shaped child" is unactionable; the actual
        // child names tell whoever reads this whether the careers sitemap lives elsewhere
        // entirely (Google) or is just named unexpectedly.
        const seenNames = parseSitemapIndex(xml).slice(0, 6).map(x => x.loc);
        notes.push(`${sm} is an index with no job-shaped child sitemap (saw: ${seenNames.join(', ') || 'nothing'})`);
        continue;
      }
      queue.push(...children);
      continue;
    }
    if (kind === 'urlset') {
      entries.push(...parseUrlset(xml));
      // A file cut in the middle still answers HTTP 200 and still parses: its pages are read, and the list is not whole (it closed 46 jobs
      // in a reproduction, review 2026-12-25).
      if (!/<\/urlset\s*>/i.test(xml)) notes.push(`${sm} was cut before its end (no closing </urlset>)`);
      continue;
    }
    notes.push(`${sm} was neither a sitemapindex nor a urlset`);
  }
  /**
   * Did we see the WHOLE index, or a ranked slice of it?
   *
   * `board_complete` downstream authorises expiry against the sitemap, so it must be false
   * whenever this enumeration could have missed a requisition: a child sitemap that failed to
   * fetch or did not parse (both land in `notes`), an index with more job-shaped children than
   * `maxSitemaps` lets us follow, or the 20,000-entry ceiling binding.
   */
  const complete = notes.length === 0 && entries.length <= 20_000 && !childrenTruncated;
  // WHY it is not complete, for health.json: an employer whose list is never complete never retires a posting by its list, and until
  // 2026-12-25 nothing said so (Meta: a second list that always answers HTTP 403 kept 150 closed postings of 1,087 in the shared list).
  const incompleteWhy = complete ? null
    : notes.length ? notes.slice(0, 3).join('; ')
      : childrenTruncated ? `the index names more job lists than the ${maxSitemaps} this reader follows` : 'more than 20,000 addresses';
  return { entries, notes, sitemapsRead: visited.size, complete, incompleteWhy };
}


/**
 * The addresses of an employer's open postings, as its own published list gives them now: `{ size, has(url) }` (lib/page-memory.mjs boardSet).
 * For a page check (verify-live.mjs) of a posting whose page answered and carried no posting. Throws with the reason when the list cannot
 * speak: none is published, robots.txt declines it, it was not read whole, or it holds no job address (Meta's list answered with 170 general
 * pages and no job on 2 of 8 runs in November 2026). Its answer closes a job, so a mere difference in spelling (a final slash, a tracking
 * parameter) counts as "on the list".
 */
export async function publishedList(c, fetchText) {
  const d = c?.descriptor ?? {};
  if (d.link_pages) throw new Error('this employer publishes no list of addresses');
  const found = await resolveSitemaps(c, fetchText);
  if (!found.sitemaps.length) throw new Error(found.error ?? 'no list could be found');
  const gate = await robotsGate(found.sitemaps[0], { fetchText });
  if (gate.verdict === 'disallowed') throw new Error(`robots.txt declines it, ${gate.reason}`);
  const got = await collectUrls(found.sitemaps, fetchText, { maxSitemaps: d.max_sitemaps ?? 4, urlPattern: d.url_pattern });
  if (!got.complete) throw new Error(`it was not read whole: ${got.incompleteWhy}`);
  const urls = selectJobUrls(got.entries, { urlPattern: d.url_pattern }).board;
  if (!urls.length) throw new Error('it holds no job address');
  const list = boardSet(urls); const loose = new Set(urls.map(addressKey));
  return { size: list.size, has: u => list.has(u) || loose.has(addressKey(u)) };
}

/**
 * Requisition URLs read from the employer's HTML LISTING pages, for boards that publish no sitemap.
 *
 * iCIMS and Jobvite serve their lists as server-rendered HTML with no JSON call (captures plat-icims-* and
 * plat-jobvite-*, 2026-10-25), and the Jobvite probe found no sitemap at any conventional path (every one answered
 * 200 with an HTML page that is not a sitemap). The links on the list page ARE the board, so they are read the way
 * the sitemap's `<loc>` entries are, and every requisition still goes through the same JSON-LD page read below.
 *
 * `descriptor.link_pages` is `{ url, start, max_pages }` where `{page}` in `url` is the page counter, or
 * `{ urls: [...] }` for fixed pages. Paging stops on the first page that adds no new link, so `complete` means the
 * board ran out, not that a cap bound. A page that fails to fetch is noted and makes the read incomplete.
 *
 * `states_empty` is the employer's own sentence for "no openings", copied from its page. A list page that answers, holds no job link and
 * carries that sentence is a successful read of zero, not a failed read (2026-12-26: SunPower and Cursor counted as never read for that).
 *
 * `states_total` is a pattern for the number of jobs the employer's own list page states (PG&E, Stanford Children's, EA). It is the yardstick
 * for "did we read them all" and closes nothing: a paged list stays incomplete for closing by absence.
 */
export function extractLinks(html, baseUrl, urlPattern) {
  const re = urlPattern ? new RegExp(urlPattern) : null;
  const out = new Set();
  for (const m of String(html || '').matchAll(/href\s*=\s*["']([^"'#]+)[^"']*["']/gi)) {
    let u;
    try { u = new URL(m[1].replace(/&amp;/g, '&'), baseUrl); } catch { continue; }
    u.hash = ''; u.search = '';
    if (!/^https?:$/.test(u.protocol)) continue;
    if (re && !re.test(u.pathname) && !re.test(u.href)) continue;
    out.add(u.href);
  }
  return [...out];
}

export async function collectLinkPages(spec, fetchText, { urlPattern }) {
  const seen = new Map();
  const notes = [];
  const maxPages = spec.max_pages ?? 15;
  // `step` is for a list addressed by offset (Avature: jobOffset=0, 20, 40) rather than by page number.
  const pages = spec.urls ?? Array.from({ length: maxPages }, (_, i) => spec.url.replace('{page}', String((spec.start ?? 0) + i * (spec.step ?? 1))));
  let ranOut = false;
  let read = 0;
  let statedEmpty = false;
  let statedTotal = null;
  for (const url of pages) {
    const r = await fetchText(url);
    if (!r.ok) { notes.push(`${url} → ${r.error ?? `HTTP ${r.status}`}`); break; }
    read++;
    if (statedTotal === null && spec.states_total) { const n = Number((new RegExp(spec.states_total).exec(r.text)?.[1] ?? '').replace(/,/g, '')); if (n > 0) statedTotal = n; }
    const before = seen.size;
    for (const loc of extractLinks(r.text, url, urlPattern)) if (!seen.has(loc)) seen.set(loc, { loc });
    if (!seen.size && spec.states_empty && r.text.includes(spec.states_empty)) statedEmpty = true;
    if (seen.size === before) { ranOut = true; break; }
  }
  if (spec.urls) ranOut = notes.length === 0;
  // A PAGED list is never `complete`. "A page added nothing new" is also what a page that answered 200 with a thinned or
  // empty body looks like, and `complete` authorises expiry by absence, which is sticky and silent. A fixed list of
  // pages (one request, the whole board on it) can vouch for itself; a paged one leaves closure to the liveness fetch.
  const complete = Boolean(spec.urls) && notes.length === 0 && ranOut;
  return { entries: [...seen.values()], notes, sitemapsRead: read, complete, ...(statedTotal ? { statedTotal } : {}), statedEmpty: statedEmpty && !seen.size && !notes.length,
    incompleteWhy: complete ? null : notes.length ? notes.slice(0, 3).join('; ') : 'a paged list cannot say it is whole' };
}

/**
 * Map one schema.org JobPosting into the normalised Job shape.
 *
 * `identifier` is preferred over the URL for the id: an employer that moves a requisition to a
 * new URL slug has not created a new job, and keying on the URL would mint a fresh id, reset
 * first_seen, and put a stale role back at the top of her list wearing a NEW badge.
 */
function toJob(posting, url, c, job) {
  const id = posting.identifier || url;
  const j = job(c, {
    ats_id: String(id),
    title: posting.title ?? '',
    location_raw: posting.locations?.length ? posting.locations : [],
    posted_at: posting.datePosted ? safeIso(posting.datePosted) : null,
    apply_url: posting.url || url,
    description: posting.description ?? '',
  });
  // The URL we FETCHED, kept separately from the one we send her to.
  //
  // The incremental dedup keys on "have we already read this page", and the page address is
  // the sitemap `loc`. `apply_url` is the JSON-LD `url` field, which the employer is free to
  // make different, a canonical form, a tracking variant, a locale prefix. Meta's happen to
  // be identical, which is luck, and relying on that luck means the first employer where they
  // differ silently re-fetches its entire board on every single run with nothing reporting it.
  j.source_url = url;
  return j;
}

/**
 * Fold rows that carry the same identifier into one (see the call in listViaJsonLd). Exported for the test.
 * @returns {{jobs: object[], pages: number, sample: string[]}} `pages` is how many extra pages were folded into an earlier row.
 */
export function foldSameRequisition(rows) {
  const byId = new Map(); const out = []; let pages = 0; const sample = [];
  for (const j of rows) {
    // the title must match too: one identifier under two DIFFERENT titles is an adapter reading a field that is not unique (the Intel
    // "Spotlight Job" badge, scout.mjs key collisions), and folding it would hide a distinct requisition, so it is left for the alarm
    const norm = t => String(t ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    const id = j?.ats_id == null ? null : `${j.ats_id}\u0000${norm(j.title)}`;
    const first = id != null ? byId.get(id) : undefined;
    if (!first) { if (id != null) byId.set(id, j); out.push(j); continue; }
    pages++;
    if (sample.length < 5) sample.push(`${j.ats_id}: ${j.source_url ?? j.apply_url ?? ''}`);
    const locs = [...(first.location_raw ?? [])];
    for (const l of j.location_raw ?? []) if (!locs.includes(l)) locs.push(l);
    first.location_raw = locs;
    for (const f of ['title', 'description', 'posted_at', 'apply_url']) if (!first[f] && j[f]) first[f] = j[f];
  }
  return { jobs: out, pages, sample };
}

function safeIso(v) {
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Pages answering 404/410 in one read before the pattern stops being "taken down" (see listViaJsonLd). */
export const MASS_CLOSED_MIN = 3;

/**
 * The JobPostings one requisition PAGE carries, and which format they were read from.
 *
 * Extracted from the per-page loop of `listViaJsonLd` so a second caller (the relevance audit,
 * `engine/audit-sample.mjs`, which reads a sampled requisition's body and nothing else) shares
 * the reader instead of copying it. A copy is how two readers come to disagree about what the
 * same page says, and gate 3 exists to stop that.
 *
 * Extracting it also removed a latent defect. In the inline version `via` was ASSIGNED inside
 * the microdata branch and DECLARED with `let` on the line after it, so the first microdata
 * page to answer 200 threw "Cannot access 'via' before initialization" out of the whole
 * adapter. ServiceNow is the employer that publishes microdata, and it never hit the branch
 * only because every requisition page it served us was a 403.
 *
 * Order, and why: JSON-LD first, because it is the standard and what most employers publish;
 * then microdata, which is the same vocabulary as attributes and is SNIFFED because it carries
 * an explicit `itemtype=".../JobPosting"` assertion; then `af_initdata`, which is only tried
 * when the descriptor DECLARES it, because a boq blob can merely happen to be present.
 *
 * @returns {{postings: object[], via: 'jsonld'|'microdata'|'af_initdata'}}
 */
export function readPostingsFromPage(html, url, descriptor = {}) {
  let via = 'jsonld';
  let postings = extractJsonLdJobs(html);

  // schema.org MICRODATA: Google for Jobs accepts either, so an employer using it is being just
  // as public as one using JSON-LD; we simply could not read it until 2026-08-20.
  if (!postings.length) {
    const md = extractMicrodataJobs(html);
    if (md.length) { postings = md; via = 'microdata'; }
  }

  // Google publishes no ld+json at all, so a second page format is what makes its requisition
  // pages readable. Declared per employer rather than sniffed. This is the ENRICHMENT path for
  // Google rather than the listing path: lib/boq-results.mjs reads a whole page of roles per
  // request off the results page, which is rung 2.5.
  if (!postings.length && descriptor?.page_format === 'af_initdata') {
    const one = extractBoqPosting(html, url, {
      extractAfInitData, htmlToText, classifyLocation, VERDICT,
    });
    if (one) { postings = [one]; via = 'af_initdata'; }
  }
  // A Next.js page that holds the posting in its __NEXT_DATA__ blob at a declared path (Rippling). Declared per employer, like af_initdata.
  if (!postings.length && descriptor?.page_format === 'next_data_job_post') {
    const one = extractNextDataJobPost(html, descriptor.post_path);
    if (one.length) { postings = one; via = 'next_data'; }
  }
  // An Avature job page carries no markup at all; its title, places and text are read from the page's own layout. Declared per employer.
  if (!postings.length && descriptor?.page_format === 'avature') {
    const one = extractAvaturePosting(html, url);
    if (one.length) { postings = one; via = 'avature'; }
  }
  return { postings, via };
}

/**
 * What a requisition page holds beyond the body its structured data gave us.
 *
 * Added 2026-10-24 (ledger row meta-short-bodies). Meta's JobPosting `description` is only the opening
 * paragraph (median 1,095 characters against Google's 4,540): no Responsibilities, no Minimum
 * Qualifications, so years-required and keyword evidence never reach the scorer and its roles are likely
 * underscored. Whether the rest of the posting is somewhere else in the same 460KB page, and under which
 * heading, is NOT observed from this container, so this reports structure only (no page text): the size, the
 * length of the structured body, which section headings occur in the HTML, and the script types present.
 * Run by the reader on the first few short-bodied pages of a run, and printed to the quiet log.
 */
export function bodyDepthProbe(html, postings) {
  const text = String(html ?? '');
  const low = text.toLowerCase();
  const scripts = {};
  for (const m of text.matchAll(/<script\b([^>]*)>/gi)) {
    const t = (m[1].match(/type=["']([^"']+)["']/i) ?? [])[1] ?? '(no type)';
    scripts[t] = (scripts[t] ?? 0) + 1;
  }
  const HEADINGS = ['minimum qualifications', 'preferred qualifications', 'responsibilities', 'about the team', 'what you will do'];
  return {
    html_bytes: text.length,
    structured_body_chars: Math.max(0, ...(postings ?? []).map(p => String(p?.description ?? '').length)),
    headings_in_html: HEADINGS.filter(h => low.includes(h)),
    script_types: scripts,
    json_blocks: jsonBlockDepth(text),
    scripts_mentioning: scriptsMentioning(text),
  };
}

/**
 * Inline scripts of ANY type whose text mentions a qualifications or responsibilities heading: type, length and the
 * number of mentions, largest five. The second half of the Meta question (2026-10-24): the JSON blocks held no
 * description, and the other 72 scripts are untyped, which is where a server-rendered Relay payload would sit.
 */
export function scriptsMentioning(html) {
  const out = [];
  for (const m of String(html ?? '').matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const body = m[2];
    const n = (body.match(/qualifications|responsibilities/gi) ?? []).length;
    if (!n) continue;
    out.push({ type: (m[1].match(/type=["']([^"']+)["']/i) ?? [])[1] ?? '(no type)', chars: body.length, mentions: n });
  }
  return out.sort((a, b) => b.chars - a.chars).slice(0, 5);
}

/**
 * Where is the FULL description when the page's JobPosting carries only the opening paragraph (Meta, 2026-10-24)?
 * For the five largest application/json script blocks: the block's length, and the length of the longest STRING
 * VALUE inside it that mentions a qualifications or responsibilities heading, with the key it sits under. Lengths
 * and key names only, never the text, so a public log can carry it. Returns [] when no block parses.
 */
export function jsonBlockDepth(html) {
  const out = [];
  for (const m of String(html ?? '').matchAll(/<script\b([^>]*type=["']application\/json["'][^>]*)>([\s\S]*?)<\/script>/gi)) {
    const raw = m[2];
    if (raw.length < 2000) continue;
    let best = { key: null, chars: 0 };
    try {
      const walk = (v, key) => {
        if (typeof v === 'string') {
          if (v.length > best.chars && /qualifications|responsibilities|what you.?ll do/i.test(v)) best = { key, chars: v.length };
        } else if (Array.isArray(v)) v.forEach(x => walk(x, key));
        else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
      };
      walk(JSON.parse(raw), null);
    } catch { best = { key: '(unparseable)', chars: 0 }; }
    out.push({ block_chars: raw.length, body_key: best.key, body_chars: best.chars });
  }
  return out.sort((a, b) => b.block_chars - a.block_chars).slice(0, 5);
}

/**
 * Fetch one employer's requisitions via sitemap + JSON-LD.
 *
 * @param {object}   c          registry entry with `descriptor`
 * @param {object}   opts       { knownUrls: the page memory (lib/page-memory.mjs pageMemory; a plain Set of addresses still works), pageMisses: { url: { on, times } }, since: ISO string }
 * @param {Function} fetchText  injectable fetcher, so this is testable with no network
 * @param {Function} job        the shared Job normaliser from feeds.mjs
 */
export async function listViaJsonLd(c, opts, fetchText, job) {
  const d = c.descriptor ?? {};
  // The shared feed sweep (--emit-feed) has a public runner's whole job budget, so it reads further than her private daily sweep, which
  // shares these registry values. An employer that REFUSES (Uber, HTTP 429) is exempt: a refusal is never answered with more requests.
  const scale = d.no_feed_scale ? { cap: 1, ms: 1 } : (opts.feedScale ?? { cap: 1, ms: 1 });
  const cap = Math.round((d.max_pages_per_run ?? 200) * scale.cap);

  const linkPages = d.link_pages ?? null;
  const found = linkPages
    ? { sitemaps: [linkPages.urls?.[0] ?? linkPages.url.replace('{page}', String(linkPages.start ?? 0))], via: 'link_pages' }
    : await resolveSitemaps(c, fetchText);
  if (!found.sitemaps.length) {
    return { ok: false, status: 0, error: found.error ?? 'no sitemap could be resolved' };
  }

  // robots.txt gates the sitemap itself as well as the pages. An employer that declines
  // automated access to its jobs path declines it here too.
  const gate = await robotsGate(found.sitemaps[0], { fetchText });
  if (gate.verdict === 'disallowed') {
    return { ok: false, status: 0, robots: gate, error: `robots.txt disallows this path, ${gate.reason}` };
  }

  /**
   * A sitemap that answers with the WRONG file or a 403 on some runs (Meta, plan 93 phase 8: 2 of the last 8 runs read 170 generic pages
   * and no requisition, or HTTP 403, while the other six read the board) is asked again, a bounded number of times, with a growing wait.
   * Opt-in per employer (`descriptor.sitemap_retry: {attempts, delay_ms}`): an employer whose sitemap is simply empty or wrong gets the same
   * answer each time and costs one extra pair of requests; a host that is down is not hammered (attempts is small, the wait grows).
   */
  const retry = d.sitemap_retry ?? { attempts: 0, delay_ms: 0 };
  // A practice run (canned answers, no host asked) has nothing to wait for: Meta's three waits made every fixture run 60 s long (2026-12-27).
  const wait = opts.sleep ?? (ms => (process.env.YOUWORK_FIXTURES ? Promise.resolve() : new Promise(r => setTimeout(r, ms))));
  const collect = () => (linkPages
    ? collectLinkPages(linkPages, fetchText, { urlPattern: d.url_pattern })
    : collectUrls(found.sitemaps, fetchText, { maxSitemaps: d.max_sitemaps ?? 4, urlPattern: d.url_pattern }));
  let got = await collect();
  let sitemapAttempts = 1;
  const shapedIn = list => (d.url_pattern ? list.some(e => new RegExp(d.url_pattern).test(e.loc)) : list.length > 0);
  while ((!got.entries.length || !shapedIn(got.entries)) && sitemapAttempts <= (retry.attempts ?? 0)) {
    await wait((retry.delay_ms ?? 0) * sitemapAttempts);
    got = await collect();
    sitemapAttempts++;
  }
  const { entries, notes, sitemapsRead, complete: sitemapComplete, incompleteWhy = null } = got;
  if (!entries.length && got.statedEmpty) {
    // The employer's page says it has no openings. Nothing is closed on the strength of that alone: held rows are left to the page check.
    return { ok: true, jobs: [], robots: gate, incremental: true, truncated: false, board_urls: [], board_complete: false,
      board_incomplete_why: 'the employer\'s page states it has no openings; held jobs are closed only by their own pages', urls_known: 0, urls_fetched: 0, states_empty: true };
  }
  if (!entries.length) {
    return {
      ok: false, status: 0, robots: gate,
      error: `no URL entries found in ${sitemapsRead} sitemap(s)${notes.length ? `: ${notes.slice(0, 2).join('; ')}` : ''}${sitemapAttempts > 1 ? ` (asked ${sitemapAttempts} times)` : ''}`,
    };
  }

  const sel = selectJobUrls(entries, {
    urlPattern: d.url_pattern,
    since: opts.since ?? null,
    known: opts.knownUrls ?? new Set(),
    cap,
    // The title prefilter every other adapter gets for free, applied to the URL slug before
    // anything is fetched. Opt-in per employer (`slug_prefilter`), and it is scout's OWN
    // predicate rather than a second word list, so it can only drop what the next stage would.
    titleFilter: d.slug_prefilter ? (opts.titlePasses ?? null) : null,
    // The slugs that filter drops which still read like a lane seat are named in the result.
    laneWatch: d.slug_prefilter ? (opts.laneWatch ?? null) : null,
    trackWatch: d.slug_prefilter ? (opts.trackWatch ?? null) : null,
    // And the commute box, from the same slug, one request before we would otherwise learn it.
    // Gated on the same `slug_prefilter` opt-in, and it only ever drops a place the classifier
    // positively rules OUT of box, so an employer whose URLs carry no city is unaffected.
    placeFilter: d.slug_prefilter ? (opts.placeInBox ?? null) : null,
    // Only for the report: a first read of this employer is labelled one (which pages are read is decided page by page).
    hasHistory: opts.hasHistory !== false,
    // The URLs the cumulative census already confirms are inside her commute box. They are read
    // before anything else, because on a recovery run they are the whole point. See sitemap.mjs.
    priority: opts.priorityUrls ?? new Set(),
    // Pages that must be read again whatever the memory says (scout.mjs reopenedPagesToRead).
    mustRead: opts.mustReadUrls ?? new Set(),
    // Pages that failed lately wait before they are asked again (lib/page-memory.mjs missWaitDays).
    misses: opts.pageMisses ?? {},
    today: opts.nowMs ? new Date(opts.nowMs).toISOString() : new Date().toISOString(),
  });
  // Which rule took or left each listed page, reported on BOTH ways out of this function: a read that fetched something used to say
  // nothing about the pages it left, so an employer with a backlog looked like one with none.
  const selection = {
    ...(got.statedTotal ? { stated_total: got.statedTotal } : {}),
    total: sel.total, pattern_dropped: sel.pattern_dropped ?? 0, slug_dropped: sel.slug_dropped ?? 0, place_dropped: sel.place_dropped ?? 0,
    listed_twice: sel.listed_twice ?? 0, must_read: sel.must_read ?? 0, never_read: sel.never_read ?? 0, relisted: sel.relisted ?? 0,
    edited: sel.edited ?? 0, skipped_known: sel.skipped_known ?? 0, skipped_waiting: sel.skipped_waiting ?? 0,
    rebuilt_stamps: sel.rebuilt_stamps ?? 0, asked: sel.selected.length,
  };

  // The url_pattern matched NOTHING, while the sitemap plainly had entries. That is a wrong
  // pattern, not an employer with no jobs, and the two must never report the same way.
  //
  // Meta hit exactly this on 2026-08-15 and the message was "0 requisition URLs known", which
  // says nothing a person can act on. Sample the URLs that ARE there instead: the correct
  // pattern is then one edit away rather than another runner round trip. Same principle as
  // reporting a JSON body's real top-level keys when map.root misses.
  if (entries.length && sel.shaped === 0) {
    const samples = entries.slice(0, 6).map(e => e.loc);
    return {
      ok: false, status: 0, robots: gate,
      error: `url_pattern "${d.url_pattern}" matched none of ${entries.length} sitemap entries. `
        + `Actual URLs look like: ${samples.join(', ')}${sitemapAttempts > 1 ? ` (asked ${sitemapAttempts} times)` : ''}`,
      sample_urls: samples,
    };
  }

  if (!sel.selected.length) {
    // Genuinely nothing to fetch. That is a healthy incremental result, not a failure, and it
    // must not read as an empty board or store.mjs would expire everything this employer has.
    //
    // But it MUST say which stage emptied it. Google returned `fetched: 0` with no failure
    // recorded on 2026-08-16, and a zero with no explanation is the precise silent absence
    // this programme exists to remove. There are four different reasons the selection can be
    // empty and they want four different fixes: a wrong url_pattern, a slug prefilter that is
    // too strict, pages that failed lately and are waiting, or a board we have already
    // read in full. Reporting one number for all four is reporting nothing.
    const why = [
      `${sel.total} URL(s) in the sitemap`,
      sel.pattern_dropped ? `${sel.pattern_dropped} dropped by url_pattern` : null,
      sel.place_dropped
        ? `${sel.place_dropped} dropped by the slug COMMUTE BOX prefilter`
          + `${sel.place_dropped_sample?.length ? ` (e.g. ${sel.place_dropped_sample.slice(0, 3).join('; ')})` : ''}`
        : null,
      sel.slug_dropped
        ? `${sel.slug_dropped} dropped by the slug title prefilter`
          + `${sel.slug_dropped_sample?.length ? ` (e.g. ${sel.slug_dropped_sample.slice(0, 3).join('; ')})` : ''}`
        : null,
      sel.skipped_known ? `${sel.skipped_known} already read and unchanged since` : null,
      sel.skipped_waiting ? `${sel.skipped_waiting} failed lately and wait before they are asked again` : null,
    ].filter(Boolean).join('; ');
    return {
      ok: true, jobs: [], robots: gate, incremental: true,
      truncated: false,
      board_urls: sel.board,
      board_complete: sitemapComplete,
      ...(incompleteWhy ? { board_incomplete_why: incompleteWhy } : {}),
      selection: { ...selection, never_read_left: sel.waiting_never_read ?? 0 },
      slug_dropped_lane: sel.slug_dropped_lane ?? 0,
      slug_dropped_lane_sample: sel.slug_dropped_lane_sample ?? [],
      slug_dropped_track: sel.slug_dropped_track ?? {},
      slug_dropped_track_sample: sel.slug_dropped_track_sample ?? {},
      note: `nothing selected to fetch: ${why}`,
      ...(sel.cold_start ? { cold_start: true } : {}),
    };
  }

  const jobs = [];
  let failed = 0;
  let blocked = 0;
  const failures = [];
  /**
   * Every requisition-page read, counted by what it ended in (WP-0.4).
   *
   * One failed page used to mark the whole employer `partial`, which told the reader to raise a
   * cap when the true state was "the requisition pages refuse us". The counts below are what
   * lib/employer-state.mjs classifies: a 404 or 410 is CLOSED (the employer took the posting
   * down), a refusal or a page with no posting is a failure, and at half or more failing the
   * employer is `detail_blocked` at any sample size. `samples` and `compare` are the diagnostic:
   * the first refusals with status, the headers that name who answered and the first 500 bytes,
   * and a page from the same run that DID read, to compare against. No extra request is made for
   * any of it.
   */
  const detail = { read: 0, closed: 0, refused: 0, unparsed: 0, robots_declined: 0, statuses: {}, samples: [], compare: null };

  /**
   * A wall-clock budget, which this adapter did not have and now needs most of all.
   *
   * Workday has one (`max_ms`, 180s) and httpjson has one. Rung 3 had none, and it is the
   * heaviest reader in the engine: one request PER REQUISITION, and Google's pages are 1.29MB
   * each. A 120-page cap is 155MB and roughly two and a half minutes when everything is well,
   * and unbounded when it is not.
   *
   * That matters more here than anywhere else because of how a scout run fails. `timeout-minutes`
   * cancels the JOB, and a cancelled job writes nothing at all: `seen.json` does not advance and
   * her digest is silently yesterday's. So one slow employer does not degrade one employer, it
   * degrades the entire run, which is the precise silent failure this repo already documents for
   * the Workday adapter and had left open on the newest one.
   *
   * Stopping early is reported as truncation with the count reached, never as a clean finish.
   */
  const DEADLINE_MS = Math.round((c.max_ms ?? 150_000) * scale.ms);
  const startedAt = Date.now();
  let ranOutOfTime = false;
  // A host that refuses (HTTP 429, or a 403 challenge) is not asked again at the same speed: the page loop used to go on at full speed after the
  // first 429 (Uber: 94 of 400 pages refused on 2026-12-13). The scheduler cools the host, and a host that keeps refusing is left for the next run.
  let refusalStop = null;
  // A host that answers NOTHING (connection reset, a captcha 403 the scheduler does not count as a refusal) is not asked page after page:
  // after FAIL_STOP failures in a row with no answer at all in this run, reading stops and the rest waits for the next run (second review
  // 2026-12-24: pages the shared sweep must read again could otherwise be retried hundreds of times a run on AMD and Rivian).
  const FAIL_STOP = 5;
  let failStreak = 0;
  let answeredAny = false;
  let failStop = false;
  // Two shape reports is plenty; they are verbose and every page of a board has the same shape.
  let shapesReported = 0;
  // Short-bodied pages described so far this run (bodyDepthProbe); three is enough to see the shape.
  let depthReported = 0;
  // Every requisition page this run actually read, for the incremental ledger. A gated
  // requisition already lands in seen.json; this is the other 90%, which had no memory at all.
  const readUrls = [];
  // The pages asked that did not give their posting, with why: they wait before they are asked again (store.mjs updateReadLog).
  const missed = [];
  // A host that answers and then starts refusing (Abbott, 2026-12-26: 979 pages read, then 231 pages in a row answered 403 "Request blocked",
  // every one of them asked) is not asked again in this run.
  const BLOCK_STOP = 5;
  let blockStreak = 0;
  let neverReadAnswered = 0;
  for (const e of sel.selected) {
    if (Date.now() - startedAt > DEADLINE_MS) { ranOutOfTime = true; break; }
    // Per-page, not just per-sitemap. robots.mjs caches per origin so this is one lookup, and
    // an employer may allow the sitemap while disallowing the requisition pages themselves.
    const pageGate = await robotsGate(e.loc, { fetchText });
    if (pageGate.verdict === 'disallowed') { blocked++; detail.robots_declined++; missed.push({ url: e.loc, why: 'robots' }); continue; }
    // `page_query` is fetched but never published: iCIMS serves the posting itself only inside its iframe document
    // (`?in_iframe=1`), and the clean URL is the shell around it, with no markup. The posting keeps the clean URL.
    if (!politeness.healthy(e.loc, 'page')) {
      const adm = await politeness.pace(e.loc, 'page');
      if (!adm.ok) { refusalStop = adm.why; break; }
    }
    // An employer whose pages are on a server other employers of this search use asks them slowly (registry `page_pause_ms`, Lam Research 2026-12-28).
    if (c.page_pause_ms && (answeredAny || failStreak)) await wait(c.page_pause_ms);
    const r = await fetchText(d.page_query ? `${e.loc}${e.loc.includes('?') ? '&' : '?'}${d.page_query}` : e.loc);
    politeness.note(e.loc, 'page', r.ok ? 200 : (r.status ?? 0), retryAfterSeconds(r.headers?.['retry-after']), r.status === 429 || r.status === 403 ? { headers: r.headers, head: r.head } : null);
    if (!r.ok) {
      // A requisition URL that answers 404 or 410 has been taken down: CLOSED, not a failed read.
      // It is not retried as a failure and it does not make the employer partial. It is not written
      // to the read log as read either: it is a miss, asked again next run and then after a growing wait.
      missed.push({ url: e.loc, why: r.status || 'no answer' });
      if (r.status === 404 || r.status === 410) { detail.closed++; continue; }
      failed++;
      detail.refused++;
      const sk = String(r.status || 'network');
      detail.statuses[sk] = (detail.statuses[sk] ?? 0) + 1;
      if (detail.samples.length < 2) {
        detail.samples.push({
          url: e.loc, status: r.status ?? 0, kind: 'refused', error: r.error ?? null,
          headers: r.headers ?? null, head: (r.head ?? '').slice(0, 500),
        });
      }
      if (failures.length < 5) failures.push(`${e.loc} → ${r.error ?? `HTTP ${r.status}`}`);
      failStreak++;
      if (!answeredAny && failStreak >= FAIL_STOP) { failStop = true; break; }
      blockStreak = r.status === 403 || r.status === 429 ? blockStreak + 1 : 0;
      if (answeredAny && blockStreak >= BLOCK_STOP) { refusalStop = `HTTP ${r.status} on ${BLOCK_STOP} pages in a row`; break; }
      continue;
    }
    blockStreak = 0;
    failStreak = 0;
    answeredAny = true;
    /**
     * READ, whatever the gates downstream decide about it. See `updateReadLog` in store.mjs.
     *
     * Recorded here and not after the extraction, because a page that answered 200 and carried
     * no posting is exactly the page we must not fetch again tomorrow: it is the majority of
     * every board and it was the whole cost. Recorded only on `r.ok`, so a 403 or a timeout
     * stays retryable rather than being remembered as read.
     */
    readUrls.push(e.loc);
    if (sel.never_read_urls.has(e.loc)) neverReadAnswered++;
    // The page's postings, by whichever format it publishes. One definition, shared with the
    // relevance audit (engine/audit-sample.mjs), so the two can never read a page differently.
    const { postings, via } = readPostingsFromPage(r.text, e.loc, d);
    if (postings.length && depthReported < 3) {
      // An instrument must never be able to break the read it describes.
      try {
        const probe = bodyDepthProbe(r.text, postings);
        if (probe.structured_body_chars < 1300) {
          depthReported++;
          console.error(`${c.id}: short structured body, page holds ${JSON.stringify(probe)}`);
        }
      } catch { depthReported++; }
    }

    if (!postings.length) {
      failed++;
      detail.unparsed++;
      if (detail.samples.length < 2) {
        detail.samples.push({
          url: e.loc, status: r.status ?? 200, kind: 'no_markup', error: null,
          headers: null, head: (r.text ?? '').slice(0, 500),
        });
      }
      // Say WHAT the page contained, not just that it lacked what we wanted.
      //
      // Google hit this: 3,605 requisition URLs resolved and every sampled page reported
      // "no JobPosting JSON-LD", which is indistinguishable between three very different
      // situations, the page renders entirely client-side, or it ships ld+json that our
      // extractor failed to parse, or it ships JobPosting under markup we do not read. Those
      // want completely different fixes, so the diagnostic has to separate them.
      if (failures.length < 5) {
        const body = r.text ?? '';
        // Through the decoder, for the same reason the extractor is. A raw-literal count made
        // ServiceNow report "no ld+json anywhere" on a page carrying a valid JobPosting.
        const ldBlocks = jsonLdBlocks(body).length;
        const mentionsJobPosting = /JobPosting/.test(body);
        // "Renders client-side" is where the diagnosis used to stop, and it is only half a
        // finding. Google's requisition pages carry 1.29MB with no ld+json, and that reads as
        // "rung 3 is closed, nothing more to do" when the posting is plainly on the page in
        // SOME shape. Naming the shape is the difference between a dead end and a next step:
        // an `AF_initDataCallback` blob is a JS object literal that a small extractor could
        // read, and a `__NEXT_DATA__` blob is already JSON.
        const stateFull = extractEmbeddedState(body);
        const state = stateFull.map(x => x.name);
        // Where the posting sits inside a Next.js blob, by path and field names (never text), so a reader can be written from it.
        const where = stateFull.flatMap(x => (x.posting_shaped_objects ?? []).map(o => `${x.name} ${o.path} {${o.fields.join(',')}} text lengths ${JSON.stringify({ ...o.long_text, ...o.nested_text })}`)).slice(0, 3);
        let alsoCarries = state.length
          ? `, but the page DOES carry ${state.join(', ')}, so the posting is there in a shape this adapter does not read yet${where.length ? ` (${where.join('; ')})` : ''}`
          : '';
        // And when it is a Google boq blob, say what is IN it. Naming the format was enough to
        // stop calling Google a dead end; naming the longest strings and their paths is what a
        // field mapping actually gets written from. Guessing the positions blind is the same
        // recall-not-evidence mistake that cost three probe rounds on Apple.
        if (state.includes('AF_initDataCallback') && shapesReported < 2) {
          const shapes = extractAfInitData(body).map(b => describeAfInitData(b, { topN: 3 }))
            .filter(x => x.parsed && x.string_count)
            .sort((a, b) => b.bytes - a.bytes)
            .slice(0, 2);
          if (shapes.length) {
            shapesReported++;
            alsoCarries += `. Its blobs: ${shapes.map(sh =>
              `${sh.key} (${sh.bytes}B, depth ${sh.max_depth}, ${sh.string_count} strings; `
              // A small blob is the requisition itself, so its whole inventory is the mapping.
              // A large one is the related-jobs carousel, and three examples of it is plenty.
              + (sh.all_strings
                ? `ALL: ${sh.all_strings.map(t => `${t.path}=${t.length}ch "${t.head.slice(0, 34)}"`).join(', ')}`
                : `longest ${sh.longest_strings.map(t => `${t.path}=${t.length}ch "${t.head.slice(0, 34)}"`).join(', ')}`)
              + ')').join('; ')}`;
          }
        }
        // And when the word IS on the page in some shape, say WHICH shape. "mentions
        // JobPosting but not inside an ld+json script" names the absence and not the
        // presence, and it cost ServiceNow a whole probe round: the answer was microdata,
        // which is one attribute convention away and which the page states explicitly.
        const shapeLine = mentionsJobPosting ? describeShapeLine(describeJobPostingShape(body)) : '';
        const why = ldBlocks === 0 && !mentionsJobPosting
          ? `no ld+json anywhere in ${body.length} bytes, so the page renders client-side${alsoCarries}`
          : ldBlocks > 0
            ? `${ldBlocks} ld+json block(s) present but none parsed as a JobPosting, the extractor needs widening`
            : `no ld+json script, but the page carries ${shapeLine || 'the word JobPosting in a shape this reader does not recognise'}`;
        failures.push(`${e.loc} → ${why}`);
      }
      continue;
    }
    detail.read++;
    detail.compare ??= { url: e.loc, status: r.status ?? 200, bytes: (r.text ?? '').length, postings: postings.length };
    for (const p of postings) {
      const j = toJob(p, e.loc, c, job);
      j.page_format = via;
      jobs.push(j);
    }
  }

  // ONE requisition published on several pages (Cisco's careers site lists a multi-location requisition once per city, scout run
  // 51248217131 and 51255103104 on 2026-12-23: two pages, one identifier 2034310) is ONE row: the same employer, the same identifier,
  // so the same key. Two rows with one key were published twice and failed the data check, which stopped the day's commit. The first
  // page's row is kept, its locations take the union of every copy, an empty field is filled from a later copy, and the fold is
  // counted. Distinct identifiers are never merged; a row keyed on its URL (no identifier) is unique by construction.
  const folded = foldSameRequisition(jobs);
  jobs.length = 0; jobs.push(...folded.jobs);

  // A page that answered but carried no JobPosting is the signature of a descriptor pointed at
  // the wrong URL pattern, and it is the failure most likely to look like "this employer is
  // quiet". Surfaced as truncation with the actual URLs, never swallowed.
  // A few 404/410 pages are requisitions the employer took down (WP-0.4). A MASS of them is not:
  // a WAF or a moved site answering 404 to every unrecognised client reads exactly like an
  // employer that closed its whole board, and a read that counted it as clean would, on any
  // non-incremental sweep, hand `expiryInputs` an empty board and close every held requisition
  // (sticky, silent, delivery gate 6). Unknown is never read as dead, so a wall of 404s is
  // truncation. Three is the smallest count that can be a wall; half is where it dominates.
  const examinedAll = detail.read + detail.refused + detail.unparsed + detail.closed;
  const massClosed = detail.closed >= MASS_CLOSED_MIN && detail.closed * 2 >= examinedAll;
  const truncated = sel.capped > 0 || failed > 0 || blocked > 0 || ranOutOfTime || massClosed || refusalStop != null || failStop;
  const reasons = [];
  if (massClosed) {
    reasons.push(`${detail.closed} of ${examinedAll} requisition page(s) answered 404 or 410; that many at once says `
      + 'more about the site than about the jobs, so none is treated as taken down and expiry is withheld');
  }
  if (ranOutOfTime) {
    reasons.push(`the ${Math.round(DEADLINE_MS / 1000)}s employer budget ran out after `
      + `${jobs.length} posting(s) of ${sel.selected.length} selected. The rest are picked up next run, `
      + 'and stopping early beats a cancelled job that writes nothing at all');
  }
  if (refusalStop) {
    reasons.push(`the host asked us to slow down and kept refusing (${refusalStop}); reading stopped after ${jobs.length} posting(s) of ${sel.selected.length} selected, `
      + 'and the rest are picked up next run at a gentler pace. Never read harder (docs/41)');
  }
  if (failStop) reasons.push(`the first ${FAIL_STOP} requisition pages failed with no answer at all, so reading stopped after ${FAIL_STOP} requests; the rest are read next run`);
  if (blocked) reasons.push(`${blocked} requisition page(s) declined by robots.txt, and those stay unread by design`);
  if (sel.capped) reasons.push(`${sel.capped} page(s) due to be read are past the per-run cap of ${cap}, raise max_pages_per_run`);
  // Named, counted and sampled, exactly like the title prefilter. A geo filter that runs before
  // the fetch can never be allowed to cut quietly: the dropped page is never fetched, so no row
  // exists downstream for anyone to notice missing.
  //
  // But these are STATISTICS about what was never fetched, not causes of a partial read, and
  // they used to ride inside `truncated_reason`: a board read in full except one 403 then read
  // "truncated: 575 URL(s) dropped by the slug title prefilter" (servicenow), which sent people to
  // the prefilter for a problem that was a refused page (WP-0.4). They are reported on their own
  // field, in the same words lib/employer-state.mjs strips when it classifies a reason.
  const prefilterParts = [];
  if (sel.place_dropped) {
    prefilterParts.push(`${sel.place_dropped} URL(s) dropped by the slug commute-box prefilter before any fetch`
      + `${sel.place_dropped_sample?.length ? ` (e.g. ${sel.place_dropped_sample.slice(0, 3).join('; ')})` : ''}`);
  }
  if (sel.slug_dropped) {
    // Reported, never silent. This filter decides what is never fetched, so it is the one place
    // in the adapter where a mistake is invisible by construction.
    prefilterParts.push(`${sel.slug_dropped} URL(s) dropped by the slug title prefilter before any fetch`
      + `${sel.slug_dropped_sample?.length ? ` (e.g. ${sel.slug_dropped_sample.slice(0, 3).join('; ')})` : ''}`);
  }
  // `sel.selected.length` includes pages never reached because the budget ran out, so it is not
  // the denominator of "pages that yielded nothing"; the pages actually examined are.
  const examined = detail.read + detail.refused + detail.unparsed;
  if (failed) reasons.push(`${failed} of ${examined} page(s) yielded no JobPosting (${failures.slice(0, 3).join('; ')})`);

  return {
    ok: true,
    jobs,
    robots: gate,
    // A read that left any listed page unread is a DELTA, with or without a date window. Until 2026-12-25 this was `Boolean(opts.since)`, so on a
    // run with no window (the run that finds the title words changed) an employer whose known pages were skipped counted as "read in full",
    // and every requisition behind a skipped page was closed as absent (scout.mjs readInFullResult, expiryInputs). A page our title or place
    // filter left unfetched is unread in the same way.
    incremental: Boolean(opts.since) || selection.skipped_known > 0 || selection.skipped_waiting > 0 || selection.slug_dropped > 0 || selection.place_dropped > 0,
    sitemaps_read: sitemapsRead,
    /**
     * The whole board this employer publishes, and whether we are sure we saw all of it.
     *
     * An incremental read returns a DELTA. Every downstream consumer that treats absence as
     * closure therefore needs a separate statement of what is still posted, or it concludes
     * that a board which simply did not change overnight has emptied. On 2026-08-20T01:42:11.141Z
     * that is exactly what happened: Meta read incrementally, returned nothing, and 89 live
     * requisitions were marked closed in one batch, three of which the coach later opened by hand.
     *
     * `board_urls` is the answer, and it is free: the sitemap was already enumerated in full to
     * decide what to fetch. `board_complete` is the honesty flag beside it, false whenever the
     * enumeration could have missed something, in which case the caller must fall back to
     * expiring nothing rather than expiring against a partial board.
     */
    board_urls: sel.board,
    board_complete: sitemapComplete,
    ...(incompleteWhy ? { board_incomplete_why: incompleteWhy } : {}),
    // `never_read_left` is the number this reader is judged by: pages of the employer's own list that nothing has read yet.
    selection: { ...selection, never_read_left: sel.never_read - neverReadAnswered + (sel.waiting_never_read ?? 0) },
    urls_known: sel.shaped,
    urls_fetched: sel.selected.length,
    urls_prioritised: sel.prioritised ?? 0,
    urls_must_read: sel.must_read_selected ?? 0,
    read_urls: readUrls,
    missed_urls: missed,
    slug_dropped: sel.slug_dropped ?? 0,
    slug_dropped_lane: sel.slug_dropped_lane ?? 0,
    slug_dropped_lane_sample: sel.slug_dropped_lane_sample ?? [],
    slug_dropped_track: sel.slug_dropped_track ?? {},
    slug_dropped_track_sample: sel.slug_dropped_track_sample ?? {},
    place_dropped: sel.place_dropped ?? 0,
    ...(prefilterParts.length ? { prefilter_note: prefilterParts.join('; ') } : {}),
    ...(folded.pages ? { same_requisition_pages: folded.pages, same_requisition_sample: folded.sample } : {}),
    // Consumer: lib/employer-state.mjs (detailReads), printed by coverage.mjs and census.mjs.
    ...(detail.read + detail.closed + detail.refused + detail.unparsed + detail.robots_declined
      ? { detail_reads: { attempted: detail.read + detail.closed + detail.refused + detail.unparsed, ...detail } }
      : {}),
    /**
     * The requisition URLs this read actually touched, and the ones that yielded nothing.
     *
     * Exposed because "the sitemap resolved and the pages render client-side" is a dead end only
     * while those URLs stay trapped inside an error string. A page that renders client-side is a
     * page that CALLS something, and the thing it calls is named in that page. The careers
     * LANDING page, which is what the probe investigates today, is the one page on the whole site
     * that does not carry a requisition's API call, so the tool was looking in the only place the
     * answer could not be.
     *
     * ServiceNow earned this: its sitemap yields 491 requisition URLs and our pattern matches
     * every one, so the route works and the markup is simply absent.
     */
    sampled_urls: sel.selected.slice(0, 10).map(e => e.loc),
    failed_urls: failures.slice(0, 5).map(f => String(f).split(' \u2192 ')[0]),
    truncated,
    ...(truncated ? { truncated_reason: reasons.join('; ') } : {}),
  };
}

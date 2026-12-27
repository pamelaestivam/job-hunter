/**
 * Workday, second surface (plan 97, build session 3, item A2.3). OBSERVED 2026-11-19 on 2020companies, accenture, pwc, walmart, ghr and hpe tenants:
 *   - robots.txt on {tenant}.{wd}.myworkdayjobs.com Allows /{site}/ and Disallows only /refreshFacet/; it names /{site}/siteMap.xml itself.
 *   - /{site}/siteMap.xml lists EVERY job of the board (2020companies: 1,117; the CXS list stops at 2,000) as /{site}/job/{Place-slug}/{Title}_{REQ}.
 *   - each job page carries one schema.org JobPosting in ld+json: title, identifier, exact datePosted, jobLocation, the whole description.
 *   - 13 of 13 in-box pages answered 200 at one request per 1.2 s with no 429 (the CXS list answers 429 per address for hours).
 * So the sitemap names the places, the place slug picks the postings that can ever be shown (a commute-box city, a US remote seat, or a "N Locations"
 * slug that only the page can settle), and each chosen page gives the row AND its description. Every request is robots-gated (gatedFetchText); a Disallow
 * ends the board (rule 8). One URL, one page: nothing is followed off the sitemap.
 */
import { parseSitemap, slugText, candidatesFromSitemap, workdayPathKey, titleFromTail, safeDecode } from '../workday-pages.mjs';
export { parseSitemap, slugText, candidatesFromSitemap, workdayPathKey, titleFromTail };
import { workdayParts } from '../board-readers.mjs';
import { extractJsonLdJobs } from '../endpoint-discovery.mjs';
import { workdayReqId } from '../feeds.mjs';
import { SITEMAP_COMPLETE_SHARE } from '../workday-incremental.mjs';

export const sitemapUrl = token => { const w = workdayParts(token); return `https://${w.host}/${w.site}/siteMap.xml`; };

/** A page's JobPosting as a CXS-shaped posting, so ROW_PARSERS.workday reads both surfaces and the lake key is the same. Returns null when the page declares none. */
/**
 * `ids` (census mode): { known, fallback }. The id is `known` (the key the lake already holds for this exact posting address) first, then the page's own
 * JobPosting identifier, then `fallback` (censusId). Without `ids` the order is unchanged: the identifier, then the URL's requisition, then the path.
 */
export function postingFromPage(html, entry, ids = null) {
  const jp = extractJsonLdJobs(html)[0];
  if (!jp || !jp.title) return null;
  const places = (jp.locations ?? []).map(l => (typeof l === 'string' ? l : [l.locality, l.region, l.country].filter(Boolean).join(', '))).filter(Boolean);
  const id = ids ? (ids.known || jp.identifier || ids.fallback) : (jp.identifier || entry.req || entry.path);
  return { title: jp.title, externalPath: entry.path, url: entry.url, locationsText: places.join(' | ') || slugText(entry.slug), bulletFields: [id],
    // the stored key is carried verbatim (`lake_id`): the row parser's id rule rejects some ids an older parser stored (`JR - 118`), and re-deriving
    // the id then minted a SECOND key for one posting (harvest run 51268921869, 2026-12-23)
    ...(ids?.known ? { lake_id: ids.known } : {}),
    description: jp.description || null, postedAt: jp.datePosted ?? null };
}

/** The shape of an id, for comparing ids of one board: letter runs become A, digit runs 9 (`R-102204` and `R-123456` share `A-9`). */
export const idShape = q => String(q ?? '').replace(/[A-Za-z]+/g, 'A').replace(/\d+/g, '9');
/** The id shapes a board's sitemap entries use (from each entry's URL requisition). */
export const boardShapes = entries => new Set(entries.filter(e => e.req).map(e => idShape(e.req)));

/**
 * The lake id of a sitemap entry the lake has never seen (no stored key for its address): the requisition from the URL tail, with a trailing repost
 * suffix `-N` dropped when the base is the board's requisition and the suffix is Workday's repost counter. The suffix is dropped when
 *   (a) the base has an id shape the board's other entries use and holds a run of 3 or more digits (`R-102204-1` on a board of `R-123456` ids), or
 *   (b) N has 1 or 2 digits and the base ends in 5 or more digits (`REQ_00242859-1`).
 * `2026-79` keeps its suffix: its base `2026` has neither the board's shape nor 5 trailing digits. Measured 2026-12-22 against the 136,740 open lake rows
 * whose search-interface id is known: this reproduces that id for 99.5 percent. The rest is why a stored key for the exact address is always used first.
 * The result goes through the sweep's own id rule (workdayReqId, lib/feeds.mjs), exactly as ROW_PARSERS.workday reads bulletFields; the path is the last resort.
 */
export function censusId(entry, shapes = new Set()) {
  let q = entry?.req ?? null;
  const m = q && q.match(/^(.+)-(\d{1,3})$/);
  if (m) { const base = m[1]; if ((shapes.has(idShape(base)) && /\d{3,}/.test(base)) || (m[2].length <= 2 && /\d{5,}$/.test(base))) q = base; }
  return (q ? workdayReqId([q]) : null) || entry.path;
}

/**
 * Is a census sitemap the WHOLE board? `expected` holds the counts known before the read (the sweep's postings, the lake's open rows on the board, the
 * board's last declared count); absent or zero values are not counts. Complete when the sitemap lists at least SITEMAP_COMPLETE_SHARE of the largest
 * of them, and it is not the 100-entry window: some tenants publish exactly 100 entries whatever the board holds (observed 2026-11-19 on accenture and
 * walmart; 2026-12-22 aligneddc lists exactly 100 of 193), so exactly 100 with any count above 100, or with no count at all, is a window.
 * The harvest's rule differs from the sweep's sitemapComplete (lib/workday-incremental.mjs) on purpose: with no count at all, the lake holds nothing
 * open on the board, so there is nothing a complete read could close by mistake. Returns { complete, why } (why names what made it a window).
 */
export function censusSitemapComplete(entries, expected = {}) {
  const vals = Object.entries(expected ?? {}).map(([k, v]) => [k, Number(v)]).filter(([, v]) => Number.isFinite(v) && v > 0);
  const max = vals.length ? Math.max(...vals.map(([, v]) => v)) : null;
  if (entries === 100 && (max == null || max > 100)) return { complete: false, why: 'exactly_100' };
  // `complete` is a statement about the sitemap's SIZE only (it agrees with an INDEPENDENT count, the CXS list total of the sweep). It never authorises a
  // close: a census read is always partial (see censusRead; equal counts proved not to be equal sets on 2026-12-23). The lake's own counts (lake,
  // declared) can only make it shorter, never complete.
  const indep = Number(expected?.sweep);
  if (!(Number.isFinite(indep) && indep > 0)) return { complete: false, why: 'no_independent_count' };
  if (entries < indep) return { complete: false, why: 'short_vs_sweep' };
  if (max != null && entries < SITEMAP_COMPLETE_SHARE * max) return { complete: false, why: `short_vs_${vals.find(([, v]) => v === max)[0]}` };
  return { complete: true, why: null };
}

/**
 * Read one board through its sitemap. `fetchText(url)` is the robots-gated reader. Returns the CXS-shaped payload { jobPostings, total, partial, sitemap } or the
 * failing response (a 429 or a robots refusal ends the board with ITS status, as the CXS reader does).
 *
 * Census mode (`census: true`, Workday scope full, 2026-12-22): EVERY sitemap entry becomes a posting, so the lake holds the whole board, not only the places
 * that can be shown. The candidates (in-box, US remote, "N Locations") still get a page read for the full row and its description, new postings before ones
 * the lake already holds, at most `maxPages` of them; every other entry, and every candidate whose page was capped, failed, carried no markup or met a 429,
 * becomes a census posting built from the URL alone (title from the tail, place from the slug, `census: true`) and is never dropped. `known` maps a posting
 * path `/job/{place}/{tail}` to the id the lake already uses on this board, so a stored posting keeps its key. `expected` is { sweep, lake, declared }
 * (see censusSitemapComplete); `partial` is false only when the sweep's independent CXS count agrees that the sitemap is the whole board. A page 429 stops the page reads of this board and keeps the board.
 */
export async function readWorkdaySitemapBoard(token, c, { fetchText, pause = async () => {}, maxPages = 80, expected = null, census = false, known = null, listUrl = null, gate = null } = {}) {
  const sm = await fetchText(listUrl ?? sitemapUrl(token), { accept: 'application/xml,text/xml,*/*' });   // Workday answers 406 to a request that asks only for text/html
  if (sm.robots === 'disallowed' || sm.status === 429 || sm.status === 404 || sm.status === 410 || !sm.text) return sm.text ? sm : { ...sm, data: null };
  if (census && sm.status !== 200) return { ...sm, data: null };   // only the sitemap itself may be read as one (an error page parses to zero entries)
  const entries = parseSitemap(sm.text, { host: workdayParts(token).host }); const { keep, counters } = candidatesFromSitemap(entries);
  // robots.txt matches capitals and our token may not have the site's own (`tempur-sealy-careers` for `/Tempur-Sealy-Careers/`, whose robots.txt says
  // Disallow, 2026-12-27): the entries carry the site's own spelling, so the question is asked again with it (robots.txt is cached, no new request).
  if (gate && entries.length && (await gate(entries[0].url)).verdict === 'disallowed') { c.sitemap_declined_by_spelling = (c.sitemap_declined_by_spelling || 0) + 1; return { status: 0, robots: 'disallowed', data: null, error: "the employer's robots.txt declines this site" }; }
  c.sitemap_urls = (c.sitemap_urls || 0) + entries.length; c.sitemap_candidates = (c.sitemap_candidates || 0) + keep.length;
  if (census) return censusRead(token, c, { entries, keep, counters, fetchText, pause, maxPages, expected, known });
  const exp = typeof expected === 'number' ? expected : null;
  // Observed 2026-11-19: some tenants publish a sitemap of only 100 entries (accenture, walmart) while the CXS list holds thousands; a short sitemap is a WINDOW and is counted as one.
  if (exp && entries.length < 0.9 * exp) c.sitemap_incomplete_boards = (c.sitemap_incomplete_boards || 0) + 1; else c.sitemap_complete_boards = (c.sitemap_complete_boards || 0) + 1;
  const jobPostings = []; let n = 0;
  for (const e of keep.sort((a, b) => (a.why === 'in_box' ? 0 : 1) - (b.why === 'in_box' ? 0 : 1))) {
    if (n++ >= maxPages) { c.sitemap_page_cap = (c.sitemap_page_cap || 0) + 1; break; }
    await pause();
    const r = await fetchText(e.url);
    if (r.robots === 'disallowed' || r.status === 429) return r;
    if (r.status !== 200 || !r.text) { c.sitemap_page_failed = (c.sitemap_page_failed || 0) + 1; continue; }
    const p = postingFromPage(r.text, e);
    if (!p) { c.sitemap_page_no_markup = (c.sitemap_page_no_markup || 0) + 1; continue; }
    c.sitemap_pages_read = (c.sitemap_pages_read || 0) + 1; jobPostings.push(p);
  }
  return { status: 200, data: { jobPostings, total: entries.length, partial: true, sitemap: counters, sitemap_complete: !(exp && entries.length < 0.9 * exp) } };
}

/** The census half of readWorkdaySitemapBoard (one board, entries already parsed). Counters: see the module's callers and docs/46 "Workday sitemap census". */
async function censusRead(token, c, { entries, keep, counters, fetchText, pause, maxPages, expected, known }) {
  const inc = (k, n = 1) => { c[k] = (c[k] || 0) + n; };
  const { complete, why } = censusSitemapComplete(entries.length, expected ?? {});
  if (complete) inc('sitemap_complete_boards'); else { inc('sitemap_incomplete_boards'); (c.sitemap_window_by ??= {})[why] = (c.sitemap_window_by[why] || 0) + 1; }
  const shapes = boardShapes(entries);
  // the exact path first, then its decoded form (a stored url and a sitemap entry may escape the same character differently)
  const knownId = e => (known instanceof Map ? known.get(e.path) ?? known.get(safeDecode(e.path)) ?? null : null);
  const asCensus = e => {
    const k = knownId(e); inc('census_rows'); inc(k ? 'census_known_key' : 'census_new_key');
    const tail = e.path.split('/').pop();
    // a tail that is only an id still needs a title, or the row would be dropped and a complete read would close the posting it stands for
    return { title: titleFromTail(e.path) || slugText(tail) || e.path, externalPath: e.path, url: e.url, locationsText: slugText(e.slug), bulletFields: [k ?? censusId(e, shapes)], census: true,
      ...(k ? { lake_id: k } : {}) };
  };
  const jobPostings = []; const candidate = new Set(keep.map(e => e.path));
  for (const e of entries) if (!candidate.has(e.path)) jobPostings.push(asCensus(e));
  // new postings before ones the lake already holds (a stored posting already has its row), in-box first within each
  const order = keep.slice().sort((a, b) => (knownId(a) ? 1 : 0) - (knownId(b) ? 1 : 0) || (a.why === 'in_box' ? 0 : 1) - (b.why === 'in_box' ? 0 : 1));
  let n = 0; let stopped = false;
  for (const e of order) {
    if (stopped) { inc('census_page_skipped_after_429'); jobPostings.push(asCensus(e)); continue; }
    if (n++ >= maxPages) { inc('sitemap_page_cap'); jobPostings.push(asCensus(e)); continue; }
    await pause();
    const r = await fetchText(e.url);
    if (r.robots === 'disallowed') return r;   // rule 8: a Disallow ends the board
    if (r.status === 429) {   // recorded with the host and the server's words, and not routed around: no more pages of this board in this run
      inc('sitemap_page_429'); stopped = true;
      c.last_page_429 = { host: workdayParts(token).host, server_said: r.retryAfter != null ? String(r.retryAfter) : (r.error ? String(r.error).slice(0, 120) : 'HTTP 429'), board: token };
      jobPostings.push(asCensus(e)); continue;
    }
    if (r.status !== 200 || !r.text) { inc('sitemap_page_failed'); jobPostings.push(asCensus(e)); continue; }
    const p = postingFromPage(r.text, e, { known: knownId(e), fallback: censusId(e, shapes) });
    if (!p) { inc('sitemap_page_no_markup'); jobPostings.push(asCensus(e)); continue; }
    inc('sitemap_pages_read'); jobPostings.push(p);
  }
  // counters on both sides: every entry is one posting, read from its page or built from its address
  if (jobPostings.length !== entries.length) throw new Error(`census counter broke for ${token}: ${entries.length} sitemap entries, ${jobPostings.length} postings`);
  const boardDeclared = [expected?.sweep, expected?.declared].map(Number).filter(v => Number.isFinite(v) && v > 0);
  // A census NEVER closes (harvest run 51268921869, 2026-12-23): a sitemap whose count matched the board's independent count still left out a live
  // posting (a standing "for pooling" requisition answered live on the CXS detail route after the census closed it), so equal counts are not equal
  // sets. Every census read is partial; closing what a board no longer lists stays with the board's own CXS list. `sitemap_complete` is kept as a fact.
  return { status: 200, data: { jobPostings, total: entries.length, partial: true, census: true, sitemap: counters, sitemap_complete: complete, window_why: why,
    // a complete sitemap is the board's own list; a window keeps the board's last declared count, so the next read and the integrity report still see what is missing
    // the declared size is the independent count (the sweep's CXS total), never the sitemap's own entry count, so the report never compares the sitemap with itself
    declared_total: complete ? Number(expected.sweep) : (boardDeclared.length ? Math.max(...boardDeclared) : null) } };
}

/**
 * sr-careersite.mjs: read a SmartRecruiters CAREER SITE, which is not the SmartRecruiters API.
 *
 * ## Why this exists, and why it is not the route that was already closed
 *
 * Four employers in this registry are SmartRecruiters and all four were closed on one finding:
 * `api.smartrecruiters.com/robots.txt` says `Disallow: /` for the wildcard group. That finding
 * is correct and it is FINAL for that origin, and nothing here goes near it.
 *
 * `careers.smartrecruiters.com` is a different origin. It was measured `allowed` on three
 * separate probe rounds and never fetched for content, because rung 3 needs a sitemap and this
 * host serves none. A missing sitemap is a fact about our READER, not about the board.
 *
 * A browser capture on 2026-08-26 settled what the board actually is. Opening
 * `jobs.smartrecruiters.com/LinkedIn3` 301-redirects to `careers.smartrecruiters.com/LinkedIn3`,
 * and that page populates itself from:
 *
 *     GET https://careers.smartrecruiters.com/{slug}/api/groups?page=N
 *
 * which answers `text/html` with about 29KB of requisition rows GROUPED BY CITY, twenty
 * postings and six groups to a page. It is an `/api/` path that serves markup, which is why
 * every JSON-shaped reader here walked past it.
 *
 * For LinkedIn specifically this is the whole point: rule 7 in CLAUDE.md permits reading an
 * employer's own requisitions from that employer's own endpoint INCLUDING WHEN THE EMPLOYER IS
 * LINKEDIN, and `www.linkedin.com` declines everything with `Disallow: /` for the wildcard
 * group, measured 2026-08-26 on all three paths asked. This host is where LinkedIn Corporation
 * publishes, and it permits us.
 *
 * ## Why the location grouping is the valuable part
 *
 * Her commute box is the hardest gate this system has, and it usually has to be applied to a
 * free-text location scraped off a posting. This board states the city in a heading above each
 * group, server-side. A group headed "Sunnyvale, CA" is twenty rows whose location is not in
 * question.
 *
 * ## Everything here is found by RECOGNITION, never by position
 *
 * The same discipline `boq-results.mjs` argues for one layer down, for the same reason: markup
 * is an implementation detail of a page we do not control, and an indexed mapping reads the
 * wrong string SILENTLY the day it changes. So:
 *
 *   - a GROUP is a `<section>` carrying a class that contains `js-group`
 *   - its LOCATION is the first heading inside it whose class contains `opening-title`
 *   - a ROW is an `<a>` whose href points at a requisition under this slug, which is the one
 *     thing that cannot be anything else: it carries the id we cannot do without
 *   - its TITLE is the heading inside that anchor, and the `aria-label` is the fallback,
 *     because the employer writes both and they agree
 *
 * A change to any single class name degrades one field rather than emptying the board, and
 * every degradation is counted and reported rather than swallowed.
 */

import { decodeEntities } from './html.mjs';
import { robotsDeclined } from './net-client.mjs';

/** Strip tags from a fragment of markup and normalise its whitespace. */
function text(html) {
  return decodeEntities(String(html ?? '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Split a page of markup into its groups, each with the location heading above it.
 *
 * A page with no recognisable group is NOT silently empty: it returns one synthetic group with
 * a null location holding the whole body, so the row extractor still runs and the caller learns
 * that grouping broke while rows still work. Losing the city is a degradation; losing the board
 * is an outage, and they must not have the same outcome.
 */
export function splitGroups(html) {
  const body = String(html ?? '');
  /**
   * Split on the OPENING tags, not on matched pairs.
   *
   * Requiring `</section>` looked obviously right and failed on the first real input it met: a
   * response cut short mid-element has no closing tag, so nothing matched, every group
   * collapsed into one location-less blob, and a truncated page silently lost every city it had
   * already stated. A group's location is the cheapest input the commute-box gate ever gets,
   * and losing all of them to a severed tail is not a trade worth making.
   *
   * So each group runs from its own start tag to the next one, or to the end of what we were
   * given. The last group on a complete page carries its closing markup as trailing noise,
   * which the row extractor ignores because it keys on anchors.
   */
  const starts = [...body.matchAll(/<section\b[^>]*class="[^"]*js-group[^"]*"[^>]*>/gi)];
  if (!starts.length) return [{ location: null, html: body, qty: null, recognised: false }];
  return starts.map((m, i) => {
    const from = m.index + m[0].length;
    const to = i + 1 < starts.length ? starts[i + 1].index : body.length;
    const inner = body.slice(from, to);
    const head = inner.match(/<h\d\b[^>]*class="[^"]*opening-title[^"]*"[^>]*>([\s\S]*?)<\/h\d>/i);
    const qty = m[0].match(/\bdata-qty="(\d+)"/);
    return {
      location: head ? text(head[1]) || null : null,
      qty: qty ? Number(qty[1]) : null,
      more: moreLinkIn(inner),
      html: inner,
      recognised: true,
    };
  });
}

export const srGroupsUrl = (slug, page) => `https://careers.smartrecruiters.com/${encodeURIComponent(slug)}/api/groups?page=${page}`;
/** The same list asked with the site's own search box. A single space matches every job, and a searched list comes whole in one answer instead of six towns a page (2027-01-02). */
export const srSearchUrl = (slug, words = ' ') => `${srGroupsUrl(slug, 0)}&search=${encodeURIComponent(words)}`;

/** The town groups of a list whose location passes `keep`, as the markup they came in. */
export function keepGroups(html, keep) {
  const body = String(html ?? ''); const at = [...body.matchAll(/<section\b[^>]*class="[^"]*js-group[^"]*"[^>]*>/gi)].map(m => m.index); const groups = splitGroups(body);
  return at.map((from, i) => (keep(groups[i].location) ? body.slice(from, at[i + 1] ?? body.length) : '')).join('');
}

/**
 * The "show the rest of this city" link a group carries, if it carries one.
 *
 * This is the other half of the board, and the first version of this reader did not know it
 * existed. The groups endpoint lists only the first few rows of each city while `data-qty`
 * states the city's real total, so the reader held 103 postings against a board declaring 250
 * and reported the discrepancy rather than the total. That report is what found this.
 *
 * The employer states the whole route in the markup:
 *
 *   data-more="/LinkedIn3/api/more"  data-page="0"
 *   data-type="location"  data-value="Dublin%2C%20IE"
 *
 * `data-value` is the part that matters most. It is a SERVER-SIDE location filter, so a board
 * with thousands of postings worldwide can be read for the three cities inside her commute box
 * and nothing else. That is the same win the Google results page offered and the opposite of
 * reading a global board and discarding 99% of it.
 *
 * Returns null rather than a guess when the markup does not carry it, because a group with no
 * expansion link is a group we have already seen whole.
 */
export function moreLinkIn(groupHtml) {
  const a = String(groupHtml ?? '').match(/<a\b[^>]*class="[^"]*js-more[^"]*"[^>]*>/i)
    || String(groupHtml ?? '').match(/<a\b[^>]*\bdata-more="[^"]*"[^>]*>/i);
  if (!a) return null;
  const attr = n => {
    const m = a[0].match(new RegExp(`\\b${n}="([^"]*)"`, 'i'));
    return m ? m[1] : null;
  };
  const path = attr('data-more');
  if (!path) return null;
  const rawValue = attr('data-value');
  let value = rawValue;
  // The employer writes it percent-encoded inside an HTML attribute. Decoding here and letting
  // the request encode it once is the only way the round trip stays lossless for a city whose
  // name contains a comma or a space, which is most of them.
  try { value = rawValue == null ? null : decodeURIComponent(rawValue); } catch { value = rawValue; }
  const page = Number(attr('data-page'));
  return {
    path,
    type: attr('data-type'),
    value,
    raw_value: rawValue,
    page: Number.isFinite(page) ? page : 0,
  };
}

/**
 * Every requisition row in one group.
 *
 * Keyed on the HREF, because the id is the only field we cannot guess and cannot do without.
 * `slug` scopes it to this employer's own postings, so a link to anything else on the page
 * (a privacy notice, another tenant, a share widget) cannot enter the board.
 */
export function rowsIn(groupHtml, slug) {
  const out = [];
  const seen = new Set();
  const slugRe = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const anchor = new RegExp(
    `<a\\b([^>]*href="([^"]*\\/${slugRe}\\/(\\d{6,})[^"]*)"[^>]*)>([\\s\\S]*?)<\\/a>`, 'gi');
  for (const m of String(groupHtml ?? '').matchAll(anchor)) {
    const [, attrs, href, id, inner] = m;
    if (seen.has(id)) continue;
    seen.add(id);
    const heading = inner.match(/<h\d\b[^>]*>([\s\S]*?)<\/h\d>/i);
    const aria = attrs.match(/aria-label="([^"]*)"/i);
    // The heading is the employer's own display title. The aria-label says the same thing plus
    // its requisition number, so it is the fallback rather than the first choice: it would put
    // "- REQ23734" into a title the scorer reads.
    const title = (heading && text(heading[1]))
      || (aria && text(aria[1]).replace(/\s*-\s*REQ[\w-]+$/i, ''))
      || '';
    out.push({ id, title, apply_url: href.split('?')[0] });
  }
  return out;
}

/**
 * One page of the board, flattened into rows that carry their group's location.
 *
 * Reports what it recognised AND what it did not, on both sides of every step, so a page that
 * parses to nothing says which stage emptied it rather than looking like an employer with no
 * openings. That distinction is the whole reason this file has counters at all.
 */
export function parseGroupsPage(html, slug) {
  const groups = splitGroups(html);
  const rows = [];
  let groupsWithoutLocation = 0;
  for (const g of groups) {
    if (!g.location) groupsWithoutLocation++;
    // A group's own rows end at the next <section>: a nested section (a featured or promoted list) is not this city's, so its rows carry
    // no city (review 2026-12-23; the harvest splits the same way).
    const cut = String(g.html).search(/<section\b/i);
    const own = cut < 0 ? g.html : String(g.html).slice(0, cut);
    const rest = cut < 0 ? '' : String(g.html).slice(cut);
    for (const r of rowsIn(own, slug)) rows.push({ ...r, location_raw: g.location ? [g.location] : [] });
    for (const r of rowsIn(rest, slug)) rows.push({ ...r, location_raw: [] });
  }
  return {
    rows,
    groups: groups.length,
    // The group records themselves, so a caller can expand the ones worth expanding. Carried
    // WITHOUT their markup, which is the bulky part and which nothing downstream re-parses.
    group_index: groups.map(g => ({ location: g.location, qty: g.qty, more: g.more ?? null })),
    groups_recognised: groups.filter(g => g.recognised).length,
    groups_without_location: groupsWithoutLocation,
    // What the employer's own markup SAYS this page holds, summed across its groups. A reader
    // that finds fewer rows than the board declares is under-reading, and this is the only way
    // to notice without a second source.
    declared: groups.reduce((n, g) => n + (g.qty ?? 0), 0) || null,
  };
}

/**
 * Walk the board, one page at a time, stopping on the board's own evidence.
 *
 * The stop condition is "this page added no requisition we had not already seen", the same rule
 * `boq-results-feed` uses and for the same reason: a page parameter past the end can re-serve an
 * earlier page, and a walk that trusts a page count would then loop until its cap. A cap exists
 * anyway, and binding it is reported as truncation rather than as a finished read.
 *
 * @param {object} c registry row: { id, name, token }
 * @param {Function} fetchText injected, so this is testable with no network
 * @param {Function} job the shared Job normaliser
 */
export async function listViaSrCareerSite(c, opts, fetchText, job, { checkRobots } = {}) {
  const slug = c.token;
  if (!slug) return { ok: false, status: 0, error: 'no token: a career site is keyed by its slug', jobs: [] };
  const origin = c.sr_origin ?? 'https://careers.smartrecruiters.com';
  const maxPages = c.max_pages ?? 40;

  if (checkRobots) {
    const gate = await robotsDeclined(`${origin}/${slug}/api/groups?page=0`, { check: checkRobots });
    if (gate) {
      return { ok: false, status: 0, robots: gate, jobs: [],
        error: `robots.txt disallows this path: ${gate.reason}` };
    }
  }

  const byId = new Map();
  const pages = [];
  let stopped = 'exhausted';
  let firstError = null;
  let declaredTotal = null;

  // The groups list starts at page 0 (observed 2026-12-22 on softwaremind, brainlab and 3SBusinessCorporationInc1: page 0 is what the board's own home page
  // shows, page 1 is the next cities). Starting at 1 lost the first six cities of every board.
  const owner = new Map(); const cityByLoc = new Map(); let cityN = 0; const wholeCounters = {};
  const run = opts.srRun ?? null;
  const hostPause = opts.hostPause ?? run?.floor ?? opts.cityPause ?? (async () => {});
  const host = (() => { try { return new URL(origin).host; } catch { return SR_HOST; } })();
  const clock = opts.now ?? (() => Date.now());
  // The whole list in one answer where the run allows it (sr-whole-list.mjs): its pages are then here already and the walk below only judges them.
  const one = run?.whole && !run.whole.off && !run.refused?.has(host) && !(opts.deadlineAt != null && clock() + SR_CITY_GAP_MS > opts.deadlineAt)
    ? await (await import('./sr-whole-list.mjs')).readSrWhole({ token: slug, fetchText, pause: hostPause, c: wholeCounters, whole: run.whole, deadlineAt: opts.deadlineAt ?? null, now: clock, gapMs: SR_CITY_GAP_MS }) : null;
  const here = one?.pages ?? null;
  for (let page = 0; page < (here ? here.length : maxPages); page++) {
    const url = `${origin}/${slug}/api/groups?page=${page}`;
    // the host refused earlier in this run, or the run's budget is spent: stop here, keep what was read, and say why (a partial board)
    if (run?.refused?.has(host)) { firstError ??= `${host} refused earlier in this run: ${run.refused.get(host).said}`; stopped = 'host refused earlier in this run'; break; }
    // A walk the run's budget cuts off is a PARTIAL read and says so: reported as complete, every row on the pages not reached would be
    // expired and closed (review 2026-12-23). Before page 0 it is a skipped employer, the same as one the budget never reached.
    if (!here && opts.deadlineAt != null && clock() + SR_CITY_GAP_MS > opts.deadlineAt) {
      if (page === 0) return { ok: true, status: 0, jobs: [], skipped: 'run budget spent before the first groups page; none of its postings were expired' };
      firstError ??= `the run's time budget ended before groups page ${page}`; stopped = 'run time budget'; break;
    }
    if (!here && !(one?.answer && page === 0)) await hostPause();
    const r = here ? { ok: true, status: 200, text: here[page] } : one?.answer && page === 0 ? { ok: false, ...one.answer } : await fetchText(url);
    // only a 429 speaks for the whole host; a 401 or 403 may be one company's board (not measured), so it ends that board only
    if (!r.ok && r.status === 429 && run) run.refused.set(host, { host, url, status: r.status, said: said(r) });
    if (!r.ok) {
      firstError ??= `${url} -> ${r.error ?? `HTTP ${r.status}`}`;
      stopped = `HTTP ${r.status ?? 0}`;
      break;
    }
    const parsed = parseGroupsPage(r.text ?? '', slug);
    // Each city group's own rows, so the city route can check that its page 0 is exactly this group's sample, and know which city owns each id.
    for (const g of splitGroups(r.text ?? '')) {
      const own = String(g.html).split(/<section\b/i)[0];
      const ids = rowsIn(own, slug).map(x => x.id);
      const key = `g${cityN++}`;
      for (const id of ids) if (!owner.has(id)) owner.set(id, key);
      if (g.location && g.qty != null && !cityByLoc.has(g.location)) cityByLoc.set(g.location, { key, heading: g.location, qty: g.qty, more: g.more ?? null, ids: new Set(ids) });
    }
    if (parsed.declared) declaredTotal = (declaredTotal ?? 0) + parsed.declared;
    const before = byId.size;
    for (const row of parsed.rows) {
      if (byId.has(row.id)) continue;
      byId.set(row.id, job(c, {
        ats_id: row.id,
        title: row.title,
        location_raw: row.location_raw,
        location_proof: 'sr_groups',   // the place is the groups page's own city heading (or none, for a nested section)
        apply_url: row.apply_url,
        description: '',            // the board carries none; enrich() reads the posting page
        _enrich: row.apply_url,
      }));
    }
    pages.push({ page, rows: parsed.rows.length, added: byId.size - before,
      groups: parsed.groups, groups_without_location: parsed.groups_without_location });
    if (!parsed.rows.length) { stopped = 'a page with no recognisable row'; break; }
    if (byId.size === before) { stopped = 'page repeated, end of pagination'; break; }
    if (!here && page === maxPages - 1) stopped = 'per-run page cap';
  }
  if (here && !one.ended) firstError ??= 'the employer has more towns than the site names in one answer, and not every state could be read';

  /**
   * Second pass: expand the city groups, and expand only the ones she could commute to.
   *
   * The groups endpoint lists a few rows per city while `data-qty` states the city's real total,
   * which is why the first live run held 103 against a board declaring 250. The expansion route
   * takes a SERVER-SIDE location filter, so this reads the cities inside her commute box and
   * leaves LinkedIn's several thousand worldwide postings unfetched. Reading a global board to
   * discard 99% of it is exactly the cost that made rung 3 unaffordable at Google.
   *
   * `placeInBox` is scout's own predicate, passed in rather than re-derived here for the same
   * reason the slug prefilter takes it: a second definition of her commute box living in this
   * file would drift, and it would drift invisibly. It returns true to KEEP and only ever drops
   * a place the classifier positively rules OUT, so an unrecognised city is expanded rather than
   * skipped. Unknown is not a no.
   */
  // The expansion route is the site's own "more" link with ITS filter, type=location&value=<city> (readSrCityPages below, one definition with the
  // Market harvest). Until 2026-12-22 this reader sent location=<city>, a parameter the site ignores: it paged the WHOLE board and every row came back
  // without a heading, so each was stamped with the in-box city being expanded. Measured 2026-12-23: 8 of 20 rows this reader had labelled with an
  // in-box city were in another country or state, each read from the posting's own page. The route now counts a city's pages only
  // when page 0 repeats that group's own sample, drops a page that carries another city's rows, and labels a row with the city only on those terms.
  const expanded = [];
  let groupsSkipped = 0;
  const placeInBox = opts.placeInBox ?? null;
  const cities = [];
  for (const [location, city] of cityByLoc) {
    if (placeInBox && !placeInBox([location])) { groupsSkipped++; continue; }
    if (city.ids.size >= city.qty) continue;   // nothing to expand: the group is whole
    cities.push(city);
  }
  const cityCounters = {};
  if (cities.length) {
    // A refusal on this host earlier in the run stops every later city route too (one host, one decision).
    if (run?.refused?.has(host)) cityCounters.sr_city_stopped = run.refused.get(host);
    // Every city page is checked against robots.txt before it is asked (rule 8: before every request of the sweep).
    const gatedText = checkRobots
      ? async url => { const gate = await robotsDeclined(url, { check: checkRobots }); return gate ? { ok: false, status: 0, robots: 'disallowed', error: `robots.txt disallows this path: ${gate.reason}` } : fetchText(url); }
      : fetchText;
    const got = await readSrCityPages({ token: slug, cities, owner, fetchText: gatedText, pause: hostPause, c: cityCounters,
      maxPages: opts.cityMaxPages ?? SR_DAILY_CITY_MAX_PAGES, deadlineAt: opts.deadlineAt ?? null, now: clock, gapMs: opts.deadlineAt != null ? SR_CITY_GAP_MS : 0 });
    if (cityCounters.sr_city_stopped?.status === 429 && run && !run.refused.has(host)) run.refused.set(host, cityCounters.sr_city_stopped);
    for (const pg of got.pages) {
      const before = byId.size;
      // Only the rows the route's checks saw (the strict list parser): a row only a looser parser finds was never checked against the control.
      for (const row of srListRows(pg.html, slug)) {
        if (byId.has(row.id)) continue;
        byId.set(row.id, job(c, {
          ats_id: row.id,
          title: decodeEntities(row.title ?? '').trim(),
          location_raw: [pg.heading],   // the city whose filter the control proved
          location_proof: 'sr_city_route',
          apply_url: String(row.url).split('?')[0],
          description: '',
          _enrich: String(row.url).split('?')[0],
        }));
      }
      expanded.push({ location: pg.heading, added: byId.size - before });
    }
    if (got.still_short) firstError ??= `${got.still_short} in-box city group(s) could not be read whole (${Object.entries(cityCounters.sr_city_short_reasons ?? {}).map(([k, v]) => `${k} ${v}`).join(', ')})`;
  }

  const jobs = [...byId.values()];
  if (!jobs.length) {
    return { ok: false, status: 0, jobs: [],
      error: firstError
        ?? `${pages.length} page(s) answered and none carried a row matching /${slug}/<id>. `
          + 'Either the slug is wrong for this career site or its markup changed; the capture '
          + 'plan for this employer re-measures it.' };
  }

  const missingLocation = pages.reduce((n, p) => n + p.groups_without_location, 0);
  const truncated = stopped === 'per-run page cap' || stopped === 'run time budget' || stopped === 'host refused earlier in this run' || !!firstError;
  const reasons = [];
  if (stopped === 'per-run page cap') reasons.push(`the per-run cap of ${maxPages} page(s) bound before the board ended`);
  if (firstError) reasons.push(`the walk stopped on ${firstError}`);
  // Named, never silent: losing the city heading costs the commute-box gate its cheapest input.
  if (missingLocation) reasons.push(`${missingLocation} group(s) carried no recognisable location heading, so their rows have no city and will classify ambiguous`);
  if (declaredTotal && jobs.length < declaredTotal && !groupsSkipped) {
    reasons.push(`the board's own data-qty declares ${declaredTotal} posting(s) across the groups read and we hold ${jobs.length}`);
  }
  // Counted on both sides, and NOT reported as truncation: a city she cannot commute to is a
  // deliberate saving, not a short read, and conflating them is how a real short read stops
  // being noticed.
  if (groupsSkipped) {
    reasons.push(`${groupsSkipped} city group(s) were not expanded because the commute-box `
      + 'classifier rules them OUT of box, which is a deliberate saving rather than a short read');
  }

  return {
    ok: true,
    jobs,
    pages_read: pages.length,
    groups_expanded: cities.length,
    cities_completed: cityCounters.sr_cities_completed ?? 0,
    city_pages: expanded,
    city_route: cityCounters,
    whole_list: wholeCounters,
    groups_skipped_out_of_box: groupsSkipped,
    rows_declared: declaredTotal,
    groups_without_location: missingLocation,
    stopped,
    truncated,
    ...(truncated || reasons.length ? { truncated_reason: reasons.join('; ') } : {}),
  };
}

/* ---- The SmartRecruiters list row and the city route, shared by the daily sweep (above) and the Market harvest (engine/market-harvest.mjs). ---- */

const SR_ROW_RE = /<li class="opening-job[^"]*"><a href="(https:\/\/jobs\.smartrecruiters\.com\/([^"\/]+)\/(\d+)-[^"]*)"[^>]*><h4[^>]*>([^<]*)<\/h4>(?:<p[^>]*><span[^>]*>([^<]*)<\/span>)?/g;
/** The job rows of one SmartRecruiters list fragment, as the row parser reads them: { url, slug, id, title, employment }. With `token`, only this company's links. */
export function srListRows(html, token = null) {
  const out = []; const want = token == null ? null : String(token).toLowerCase();
  for (const m of String(html ?? '').matchAll(SR_ROW_RE)) if (want == null || m[2].toLowerCase() === want) out.push({ url: m[1], slug: m[2], id: m[3], title: m[4], employment: m[5] });
  return out;
}

/**
 * sr-city-pages.mjs: read the rest of a SmartRecruiters city that the career site's groups page only sampled.
 *
 * OBSERVED 2026-12-22 from a session, one request at a time, 8 s or more apart, identity "YouWork-JobScout/1.0 personal-job-search"
 * (docs/46 section 10.9 holds the request log):
 *
 *   - each city group on `careers.smartrecruiters.com/{company}/api/groups?page=N` lists the first rows of its city (9 seen) next to its
 *     total (`data-qty`), and carries the site's own "show more" link: `data-more="/{Company}/api/more" data-type="location"
 *     data-value="Krak%C3%B3w%2C%20PL" data-page="0"`;
 *   - `GET /{Company}/api/more?type=location&value=Krak%C3%B3w%2C%20PL&page=N` answers bare `<li class="opening-job">` rows of that city
 *     only: page 0 is exactly the group's sample in the same order (SoftwareMind Krakow 9 of 9, 3SBusinessCorporationInc1 Houston 9 of 9),
 *     page 1 and on hold 10 rows each, and the page after the last answers HTTP 200 with an empty body. Krakow 9 + 10 + 6 = 25 = data-qty;
 *     Houston 9 + 10 + 6 = 25 = data-qty; no row of another city appeared;
 *   - the same path with `location=` (the non-script fallback link's parameter) IGNORES the filter and pages the whole board with no city
 *     (49 + 16 = 65 = the board's summed data-qty). That decoy is why page 0 is read as a CONTROL: a city's pages are trusted only when
 *     page 0 repeats the group's own sample exactly; and a page carrying a row another city listed discards that city's pages.
 *
 * Only this company's own route is followed: the `data-more` path's first segment must be the board's token (any letter case, the site
 * writes "SoftwareMind" for the token "softwaremind"), the origin is fixed, and a row is counted only when its link is this company's.
 * A refusal (robots Disallow, 401, 403, 429) is recorded with the host and the server's words and stops every city route for the rest of
 * the shard (it is not routed around); a 5xx, a timeout or a 404 stops this board's city routes. Counters, on both sides:
 * sr_cities_short (cities still short after the groups pages) = sr_cities_completed + sr_cities_still_short, with the reasons in
 * sr_city_short_reasons; sr_city_requests (requests asked) and sr_city_pages_read (pages answered with this company's job list, the
 * control included).
 */

export const SR_ORIGIN = 'https://careers.smartrecruiters.com';
/** Rows per "more" page after page 0 (observed 10). Only sizes the per-city page cap, never decides completeness. */
export const SR_CITY_PAGE_ROWS = 10;
/** Pages a city may take beyond what its missing rows need at SR_CITY_PAGE_ROWS a page (the control, the empty end page, one spare). */
export const SR_CITY_PAGE_SLACK = 3;
/** City pages one board may ask in one read; a board that needs more stays a window (reason board_page_cap). */
export const SR_CITY_MAX_PAGES = 400;
/** The floor between two city-route requests to the careers host: the owners' standing rule is 8 seconds between requests to one host (2026-12-22). */
export const SR_CITY_GAP_MS = 8000;
/**
 * A pause that keeps at least `gapMs` between the requests it precedes (one per shard, shared by every board of the shard). The harvest shard passes it as the
 * city route's pause, with the shard's own clock, so a fake clock proves the spacing.
 */
export function hostFloor(gapMs = SR_CITY_GAP_MS, { now = () => Date.now(), sleep = ms => new Promise(res => setTimeout(res, ms)) } = {}) {
  // Callers queue on one chain, so several workers sharing the floor go out one at a time, gapMs apart (four workers used to wake together).
  let last = null; let chain = Promise.resolve();
  return () => {
    const turn = chain.then(async () => { if (last != null) { const w = last + gapMs - now(); if (w > 0) await sleep(w); } last = now(); });
    chain = turn.catch(() => {});
    return turn;
  };
}

/** The careers host of every SmartRecruiters career site. */
export const SR_HOST = 'careers.smartrecruiters.com';
/** The daily sweep's cap on city pages per board (10 rows a page): a board needing more stays partial, named `board_page_cap`. */
export const SR_DAILY_CITY_MAX_PAGES = 60;
/**
 * The state one sweep run shares across its SmartRecruiters employers, created by the run and passed in `opts.srRun` (never a module global, so two
 * runs or two tests in one process never share it, review 2026-12-23): `floor` is the one 8 s floor for the careers host, and `refused` holds a
 * host that refused (HTTP 401, 403 or 429) a groups or city page in this run, so later employers stop asking it. A robots.txt Disallow is not a
 * host refusal: it names a path, and it ends only the board it names (rule 8).
 */
export function srRunState({ gapMs = SR_CITY_GAP_MS, now, sleep } = {}) {
  return { floor: hostFloor(gapMs, { ...(now ? { now } : {}), ...(sleep ? { sleep } : {}) }), refused: new Map(), whole: { seen: 0, off: false } };
}

/** The site's own "more" URL for one page of one city, or null when the group carries no route or the route is not this company's. */
export function srCityUrl(token, more, page) {
  if (!more?.path || !more.type || more.value == null || !token) return null;
  const m = String(more.path).match(/^\/([^/?#]+)\/api\/more$/);
  if (!m) return null;
  let seg = m[1]; try { seg = decodeURIComponent(seg); } catch { /* keep as written */ }
  if (seg.toLowerCase() !== String(token).toLowerCase()) return null;
  return `${SR_ORIGIN}${more.path}?type=${encodeURIComponent(more.type)}&value=${encodeURIComponent(more.value)}&page=${page}`;
}

const REFUSED = new Set([401, 403, 429]);
const said = r => (r.retryAfter != null ? `HTTP ${r.status}, Retry-After: ${r.retryAfter}` : r.refusal?.head ?? r.head ?? r.error ?? String(r.text ?? '').replace(/\s+/g, ' ').slice(0, 160)) || `HTTP ${r.status ?? 0}`;

/** The page is this company's, on the fixed origin (a redirect elsewhere is not a page of this city). */
function ownPage(r, token) {
  if (!r.final_url) return true;
  try { const u = new URL(r.final_url); return u.origin === SR_ORIGIN && decodeURIComponent(u.pathname.split('/')[1] ?? '').toLowerCase() === String(token).toLowerCase(); } catch { return false; }
}

/**
 * Follow the "more" route of every short city. `cities`: [{ key, heading, qty, more, ids: Set }] (the groups' own sample ids);
 * `owner`: Map id -> city key for every row the groups pages listed (updated with the rows read here). Returns { pages: [{ heading, html }],
 * completed, still_short }, where pages hold only this company's job lists of cities whose control held.
 *
 * `heldIn` (heading -> open jobs already held, the harvest only): a city that needs more pages than the whole budget starts where the last read stopped
 * (cityStartPage). Until 2026-12-28 every read began at page 1, so one city of 23,713 jobs could never be read past its 4,000th however often it was asked.
 */
/** The first page to ask after the control, for a city longer than one read's budget: where the held jobs end (one page back), and once little is left, a different part each day so holes fill and none goes stale. */
export function cityStartPage({ qty, held = 0, budget, now = Date.now() }) {
  const pages = Math.ceil(qty / SR_CITY_PAGE_ROWS);
  if (pages <= budget) return 1;
  const next = Math.max(1, Math.floor(held / SR_CITY_PAGE_ROWS) - 1);
  if (pages - next > budget / 2) return next;   // near the end the count alone would ask the same tail for ever and never fill a hole further up
  return 1 + (Math.floor(now / 864e5) % Math.ceil(pages / budget)) * budget;
}
/**
 * A CITY WITH THE SAME COUNT IS NOT PAGED AGAIN (2026-12-30). A pass over the 10,433 employers cost about 22,000 list pages and 19,000 city pages at one per 8 seconds, 92 hours, so a job was
 * confirmed every four days. A city's list is newest first (Turner & Townsend, Eurofins, Securitas, City of New York, checked that day) and the list page shows its nine newest jobs and its
 * total. When the lake holds exactly that total in that city and all of the nine, no job was added, and with no job added an equal count means none closed: the held rows stand for the
 * city's pages. Every city is still paged to its end once in SR_REAL_ROUNDS rounds of two days, in case an employer's list is in another order.
 */
export const SR_REAL_ROUNDS = 7;
export const srRealTurn = (token, heading, now) => { let h = 0; for (const ch of `${token}|${heading}`) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % SR_REAL_ROUNDS === Math.floor(now / 1728e5) % SR_REAL_ROUNDS; };
/** -> { rest: the cities still to page, rows: the held rows of the others }. `held`: heading -> Map(id -> { title, url }). `owner` says which city a job was listed under. */
export function srSameCities({ token, cities, held, owner, now = Date.now(), c = {} }) {
  const rest = [], rows = [];
  for (const city of cities) {
    const heading = decodeEntities(city.heading ?? '').trim(); const have = held?.get(heading);
    if (!have || have.size !== city.qty || !city.ids.size || ![...city.ids].every(id => have.has(id)) || [...have.keys()].some(id => owner.has(id) && owner.get(id) !== city.key)) { rest.push(city); continue; }
    if (srRealTurn(token, heading, now)) { c.sr_cities_real_turn = (c.sr_cities_real_turn || 0) + 1; rest.push(city); continue; }
    c.sr_cities_same = (c.sr_cities_same || 0) + 1; for (const [id, j] of have) { owner.set(id, city.key); if (!city.ids.has(id)) rows.push({ id, title: j.title, url: j.url, location_raw: heading }); }
  }
  if (rows.length) c.sr_rows_same = (c.sr_rows_same || 0) + rows.length;
  return { rest, rows };
}
export async function readSrCityPages({ token, cities, owner, fetchText, pause, c, maxPages = SR_CITY_MAX_PAGES, deadlineAt = null, now = () => Date.now(), gapMs = 0, heldIn = null }) {
  const out = []; let budget = maxPages; let boardStop = null; let completed = 0; let stillShort = 0; let refusedHere = 0;
  const viaRoute = new Map();   // city key -> { added, completed }: rows a city took through the route in this call
  const withdrawn = new Set();
  const reasons = (c.sr_city_short_reasons ??= {});
  const short = why => { stillShort++; c.sr_cities_still_short = (c.sr_cities_still_short || 0) + 1; reasons[why] = (reasons[why] || 0) + 1; };
  for (const city of cities) {
    c.sr_cities_short = (c.sr_cities_short || 0) + 1;
    if (c.sr_city_stopped) { short('refused_earlier'); continue; }
    if (boardStop) { short(boardStop); continue; }
    if (!city.more) { short('no_route'); continue; }
    if (!srCityUrl(token, city.more, 0)) { short('route_not_this_company'); continue; }
    const ids = new Set(city.ids); const pages = []; const added = []; let why = null;
    const cap = Math.ceil(Math.max(0, city.qty - ids.size) / SR_CITY_PAGE_ROWS) + SR_CITY_PAGE_SLACK;
    const start = heldIn ? cityStartPage({ qty: city.qty, held: heldIn.get(decodeEntities(city.heading ?? '').trim()) ?? 0, budget: maxPages, now: now() }) : 1;
    if (start > 1) c.sr_cities_resumed = (c.sr_cities_resumed || 0) + 1;
    for (let p = 0; ; p = p === 0 ? start : p + 1) {
      if (budget <= 0) { why = 'board_page_cap'; boardStop = 'board_page_cap'; break; }
      if (p > cap) { why = 'city_page_cap'; break; }
      // the shard's deadline: at 8 s a page a long city can outlast the shard, which only checks its time between boards; the board stays a window
      if (deadlineAt != null && now() + gapMs > deadlineAt) { why = 'time_budget'; boardStop = 'time_budget'; c.sr_city_time_budget = (c.sr_city_time_budget || 0) + 1; break; }
      await pause(); budget--; c.sr_city_requests = (c.sr_city_requests || 0) + 1;
      const url = srCityUrl(token, city.more, p);
      const r = await fetchText(url);
      const refused = REFUSED.has(r.status);
      if (r.robots === 'disallowed' || refused || !r.status || r.status >= 400) {
        const rec = { host: new URL(url).host, url, status: r.status ?? 0, robots: r.robots ?? null, said: said(r) };
        (c.sr_city_refusals ??= []).length < 5 && c.sr_city_refusals.push(rec);
        // a Disallow names a path: it ends this board's city route (every city of a board shares the path), never another employer's (rule 8)
        if (r.robots === 'disallowed') { c.sr_city_robots = (c.sr_city_robots || 0) + 1; why = 'robots_disallowed'; boardStop = 'robots_disallowed'; }
        else if (refused) { c.sr_city_refused = (c.sr_city_refused || 0) + 1; refusedHere++; c.sr_city_stopped = rec; why = 'refused'; }
        else { why = r.status === 404 || r.status === 410 ? 'route_not_found' : 'fetch_failed'; boardStop = 'board_stopped'; }
        break;
      }
      if (!ownPage(r, token)) { why = 'redirected'; break; }
      if (r.status === 200 && r.text === '') { if (p === 0) why = 'control_empty'; break; }   // the site's end marker (page 0 empty is a failed control)
      const rows = srListRows(r.text, token);
      if (!rows.length) { why = 'not_job_list'; break; }
      const pageIds = rows.map(x => x.id);
      c.sr_city_pages_read = (c.sr_city_pages_read || 0) + 1;
      if (p === 0) {   // the control: the filter holds only if page 0 is exactly the group's own sample
        if (pageIds.length !== city.ids.size || !pageIds.every(id => city.ids.has(id))) { why = 'control_mismatch'; break; }
        continue;
      }
      if (pageIds.some(id => owner.has(id) && owner.get(id) !== city.key)) {
        why = 'foreign_rows'; for (const id of added) owner.delete(id); added.length = 0; pages.length = 0; ids.clear(); for (const id of city.ids) ids.add(id);
        // An earlier city that took these rows through the route took them under a filter that did not hold either: withdraw it too.
        for (const id of pageIds) {
          const k = owner.get(id); const prior = k != null && k !== city.key ? viaRoute.get(k) : null;
          if (!prior || withdrawn.has(k)) continue;
          withdrawn.add(k); for (const x of prior.added) owner.delete(x);
          // a city counted complete becomes short now; one already counted short keeps its one count and gains the reason
          if (prior.completed) { completed--; c.sr_cities_completed--; short('foreign_rows_withdrawn'); } else reasons.foreign_rows_withdrawn = (reasons.foreign_rows_withdrawn || 0) + 1;
        }
        break;
      }
      const fresh = pageIds.filter(id => !ids.has(id));
      if (!fresh.length) { why = 'page_repeated'; break; }
      pages.push({ heading: city.heading, html: r.text, key: city.key });
      for (const id of fresh) { ids.add(id); owner.set(id, city.key); added.push(id); }
      if (ids.size >= city.qty) break;
    }
    out.push(...pages);
    const whole = ids.size >= city.qty;
    if (pages.length) viaRoute.set(city.key, { added: [...added], completed: whole });
    if (whole) { completed++; c.sr_cities_completed = (c.sr_cities_completed || 0) + 1; } else short(why ?? 'list_ended_short');
  }
  // `refused`: the refusals of THIS call, so a caller sharing `c` across workers never reads another board's refusal as its own
  return { pages: out.filter(p => !withdrawn.has(p.key)).map(({ heading, html }) => ({ heading, html })), completed, still_short: stillShort, refused: refusedHere };
}

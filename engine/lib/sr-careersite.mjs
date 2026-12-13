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
    for (const r of rowsIn(g.html, slug)) {
      rows.push({ ...r, location_raw: g.location ? [g.location] : [] });
    }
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
    const gate = await robotsDeclined(`${origin}/${slug}/api/groups?page=1`, { check: checkRobots });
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
  // Every group we saw, so the second pass can expand the ones worth expanding.
  const groupsSeen = new Map();

  for (let page = 1; page <= maxPages; page++) {
    const url = `${origin}/${slug}/api/groups?page=${page}`;
    const r = await fetchText(url);
    if (!r.ok) {
      firstError ??= `${url} -> ${r.error ?? `HTTP ${r.status}`}`;
      stopped = `HTTP ${r.status ?? 0}`;
      break;
    }
    const parsed = parseGroupsPage(r.text ?? '', slug);
    for (const g of parsed.group_index ?? []) {
      // Flattened deliberately: the expansion route's fields live on `more`, and reaching
      // through two levels at the call site is how `g.path` silently became undefined and built
      // a request to `/undefined?page=0`. The suite caught it; the shape is what invited it.
      if (g.more?.path && g.location && !groupsSeen.has(g.location)) {
        groupsSeen.set(g.location, { ...g.more, qty: g.qty });
      }
    }
    if (parsed.declared) declaredTotal = (declaredTotal ?? 0) + parsed.declared;
    const before = byId.size;
    for (const row of parsed.rows) {
      if (byId.has(row.id)) continue;
      byId.set(row.id, job(c, {
        ats_id: row.id,
        title: row.title,
        location_raw: row.location_raw,
        apply_url: row.apply_url,
        description: '',            // the board carries none; enrich() reads the posting page
        _enrich: row.apply_url,
      }));
    }
    pages.push({ page, rows: parsed.rows.length, added: byId.size - before,
      groups: parsed.groups, groups_without_location: parsed.groups_without_location });
    if (!parsed.rows.length) { stopped = 'a page with no recognisable row'; break; }
    if (byId.size === before) { stopped = 'page repeated, end of pagination'; break; }
    if (page === maxPages) stopped = 'per-run page cap';
  }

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
  const expanded = [];
  let groupsSkipped = 0;
  const placeInBox = opts.placeInBox ?? null;
  for (const [location, g] of groupsSeen) {
    if (placeInBox && !placeInBox([location])) { groupsSkipped++; continue; }
    // Nothing to expand: we already hold as many rows as this city declares.
    const held = [...byId.values()].filter(j => (j.location_raw ?? []).includes(location)).length;
    if (g.qty != null && held >= g.qty) continue;
    let page = g.page ?? 0;
    for (let i = 0; i < (c.max_group_pages ?? 20); i++) {
      const u = new URL(g.path, origin);
      u.searchParams.set('page', String(page));
      if (g.type && g.value) u.searchParams.set(g.type, g.value);
      const r = await fetchText(u.toString());
      if (!r.ok) { firstError ??= `${u} -> ${r.error ?? `HTTP ${r.status}`}`; break; }
      const parsed = parseGroupsPage(r.text ?? '', slug);
      const before = byId.size;
      for (const row of parsed.rows) {
        if (byId.has(row.id)) continue;
        byId.set(row.id, job(c, {
          ats_id: row.id,
          title: row.title,
          // The expansion is already scoped to this city, so a row that arrives without its own
          // heading still knows where it is. That is the filter's own statement, not a guess.
          location_raw: row.location_raw.length ? row.location_raw : [location],
          apply_url: row.apply_url,
          description: '',
          _enrich: row.apply_url,
        }));
      }
      const added = byId.size - before;
      expanded.push({ location, page, rows: parsed.rows.length, added });
      if (!parsed.rows.length || added === 0) break;
      page++;
    }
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
  const truncated = stopped === 'per-run page cap' || !!firstError;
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
    groups_expanded: expanded.length,
    groups_skipped_out_of_box: groupsSkipped,
    rows_declared: declaredTotal,
    groups_without_location: missingLocation,
    stopped,
    truncated,
    ...(truncated || reasons.length ? { truncated_reason: reasons.join('; ') } : {}),
  };
}

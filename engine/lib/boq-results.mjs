/**
 * boq-results.mjs: read a whole PAGE of Google requisitions out of one results-page request.
 *
 * ## Rung 2.5, the rung the ladder was missing
 *
 * The access ladder jumped from rung 2 (a JSON API) to rung 3 (structured markup on each
 * requisition page). Google's results page is neither: it is ONE request that returns a whole
 * page of jobs plus a total match count, server-rendered into HTML as an `AF_initDataCallback`
 * blob. Classifying it as rung 3 is what forced the previous method to spend one request per
 * requisition against a 3,605-URL sitemap, and that cost is the entire reason Google published
 * nothing.
 *
 * The funnel is the evidence. `google fetched 120, title_passed 85, in_box 0`: an 85-of-120
 * title-pass rate is the highest of any employer in the registry, so her vocabulary matches
 * Google's board superbly. Zero in box is what a 3.3% unfiltered sample of a WORLDWIDE board
 * returns. It was never a fact about Google.
 *
 * On the results page, `q=` and `location=` filter SERVER-side, so the coach's own search
 * (role Marketing, where Mountain View, 205 matched) becomes about eleven requests instead of
 * 3,605.
 *
 * ## GOOGLE DECLINES THE PAGINATED ROUTE AND PERMITS THE QUERY-ONLY ONE. Both measured.
 *
 * `probe.yml` graded the paginated shape on the runner on 2026-08-18 and the verdict was
 * `disallowed`. Google's robots.txt carries a rule for exactly that path:
 *
 *     Disallow: /about/careers/applications/jobs/results?page=
 *
 * Rule 8 in CLAUDE.md is not negotiable and that finding is FINAL. Walking a 205-result board is
 * pagination by definition, so this surface stays closed for the purpose it was built for.
 *
 * What was never measured, only inferred, is the OTHER shape. A robots.txt value is a
 * path-and-query prefix and `?` in it is a literal character, so the rule names the paginated
 * URL and nothing else. The coach searched the same board by hand on 2026-08-26 with
 * `results/?q=Product+manager&hl=en`, got 205 matches in Mountain View, and asked why we publish
 * zero. Both shapes are now standing questions in `lib/robots-survey.mjs`, asked on every probe
 * round, and the answer on 2026-08-26 was:
 *
 *     results?page=1                        -> disallowed
 *     results/?q=Product+manager&hl=en       -> allowed, "no rule matched this path"
 *
 * So `no_page` exists, and what matters is what it is NOT. This file used to warn: do not drop
 * the `page` parameter to stay inside the letter of the rule while walking the board anyway.
 * That warning is right and it still stands. `no_page` therefore forces `max_pages_per_query`
 * to 1 in `listViaBoqResults`, so the page loop CANNOT run a second iteration whatever a
 * descriptor asks for. Coverage comes from asking more questions, which is exactly what the coach
 * did by hand, and never from walking a route the employer asked us not to walk. The
 * enforcement is in code because a comment is not a guarantee.
 *
 * The module is employer-agnostic either way. The same shape ships as Next.js `__NEXT_DATA__`,
 * Nuxt `__NUXT__` and Angular `TransferState`.
 *
 * ## The old justification for not doing this was factually wrong, and that is worth recording
 *
 * `boq-posting.mjs` and `endpoint-discovery.mjs` both stated that rung 2 is "shut permanently"
 * because the one bundle the careers page loads is served from `www.gstatic.com`, whose
 * robots.txt declines it. That conflates the host serving the JS BUNDLE with the host serving
 * the DATA. The listing data ships in the HTML of the results page on `www.google.com`, and our
 * own committed evidence in `data/probes/2026-08-15.json` records an
 * `/about/careers/applications/` query URL as `robots: {allowed: true, verdict: "allowed"}`.
 * A wrong reason for a real limit is worse than no reason: it closes a door that is open.
 *
 * ## Why nothing here indexes an array position, when a position map was available
 *
 * The handoff carries a positional map from a review agent that read published scrapers:
 * `ds1[0]` jobs, `ds1[2]` total, `job[0]` id, `job[1]` title, `job[2]` apply URL, `job[9]`
 * locations, `job[12]` posted, `job[20]` level. It would be one afternoon's work to write that
 * down and be done.
 *
 * That is the recall-not-evidence mistake this programme has now paid for five times, and
 * `boq-posting.mjs` already argues the case one layer down: positions are an implementation
 * detail of a page we do not control, and the day Google inserts a field, an indexed mapping
 * reads the wrong string SILENTLY and she is scored on it. So every field here is found by
 * recognition, and the positional map is used only as a corroborating hint recorded in the
 * diagnostics, never as the mapping.
 *
 * The recognitions, and why each one cannot be fooled by a field insertion:
 *
 * - a **job record** is any array containing a string that parses as a Google requisition URL,
 *   or failing that a bare requisition id. Both carry the id, which is the field we cannot
 *   guess and cannot do without.
 * - the **title** is the string in that record whose slugified form MATCHES THE SLUG already in
 *   the requisition URL. This is the strong one: it is not a guess at all but a cross-check
 *   between two independent representations Google itself published, and a field insertion
 *   cannot move it.
 * - the **locations** are the strings the commute-box classifier already recognises as real
 *   places, which is the same function that will later gate the row, deduplicated by the city
 *   they resolve to so `["Mountain View", "Mountain View, CA, USA"]` is one office.
 * - the **posted date** is a `[unix_seconds, nanos]` pair recognised by the seconds falling in
 *   a plausible window, or an ISO date string.
 *
 * ## What is deliberately NOT acted on
 *
 * `job[20]` is reported to carry a level band (1 Early, 2 Mid, 3 Advanced, 4 Expert/Director),
 * and the handoff suggests using it so the Director/VP drop stops depending on title parsing.
 * It is captured here as `level_hint` and it does NOT gate anything. A bare small integer at a
 * guessed index is exactly the kind of signal that cannot be recognised, and the failure mode
 * of getting it wrong is DROPPING roles she should have seen. Diagnostics may be wrong and cost
 * a wrong warning; drops stay on the verified title path until a probe grades the hint.
 *
 * `total` is the same shape of judgement. It is the instrument for asserting against the coach's
 * 205 and for reporting truncation honestly, and pagination does NOT depend on it: the walk
 * stops when a page yields no new ids, so a misrecognised total costs a wrong warning rather
 * than a short read.
 */

import { parseGoogleJobUrl, titleFromGoogleSlug } from './boq-posting.mjs';

/** A title reduced to Google's own slug alphabet, so the two representations can be compared. */
export function slugify(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Does this string carry the title that the URL slug names?
 *
 * Exact match is the strong case. Google truncates long slugs, so a prefix match either way is
 * also accepted above a floor of 12 characters, which is long enough that two different titles
 * on the same page colliding is not a realistic worry and short enough to catch
 * "senior-product-marketing-manager-pixel-devices" truncated to its first words.
 */
function slugMatches(candidate, slug) {
  if (!slug) return false;
  const c = slugify(candidate);
  if (!c) return false;
  if (c === slug) return true;
  const FLOOR = 12;
  if (slug.length >= FLOOR && c.startsWith(slug)) return true;
  if (c.length >= FLOOR && slug.startsWith(c)) return true;
  return false;
}

/** Every string in a node, with how deep it sits, so title and location rules can differ. */
function stringsWithDepth(node, depth = 0, out = []) {
  if (typeof node === 'string') { out.push({ value: node, depth }); return out; }
  if (Array.isArray(node)) for (const v of node) stringsWithDepth(v, depth + 1, out);
  return out;
}

/** Every finite integer at or above a depth, used only to recognise the total match count. */
function integersToDepth(node, maxDepth, depth = 0, out = []) {
  if (depth > maxDepth) return out;
  if (typeof node === 'number') { if (Number.isInteger(node)) out.push(node); return out; }
  if (Array.isArray(node)) for (const v of node) integersToDepth(v, maxDepth, depth + 1, out);
  return out;
}

/**
 * A requisition URL anywhere in this record, absolute or relative.
 *
 * Google ships the apply link in the payload, and it is the field worth the most: it carries
 * the id AND the slug, and it is the URL she will actually click. A relative form is resolved
 * against the results-page origin, which is the origin we fetched from rather than one we
 * invented.
 */
function findRequisitionUrl(strings, origin) {
  for (const { value } of strings) {
    if (!/\/jobs\/results\/\d/.test(value)) continue;
    if (/^https?:\/\//i.test(value)) return { url: value, source: 'published' };
    const abs = value.startsWith('/') ? `${origin}${value}` : `${origin}/${value.replace(/^\.?\//, '')}`;
    return { url: abs, source: 'published_relative' };
  }
  return null;
}

/** Unix seconds that could plausibly be a posting date rather than an id or a page size. */
const EPOCH_FLOOR = Date.parse('2015-01-01T00:00:00Z') / 1000;
function plausiblePostedSeconds(n, nowMs) {
  return Number.isInteger(n) && n >= EPOCH_FLOOR && n <= nowMs / 1000 + 366 * 86400;
}

/**
 * A `[unix_seconds, nanos]` pair, recognised by shape rather than by index.
 *
 * Requiring the SECOND member to be a nanosecond remainder (0 to 1e9) is what keeps this from
 * matching an arbitrary two-integer array, and requiring the first to fall inside a plausible
 * window is what keeps it from matching a requisition id.
 */
function findPostedAt(node, nowMs) {
  let found = null;
  const walk = n => {
    if (found || !Array.isArray(n)) return;
    if (n.length === 2 && plausiblePostedSeconds(n[0], nowMs)
        && Number.isInteger(n[1]) && n[1] >= 0 && n[1] < 1e9) {
      found = new Date(n[0] * 1000).toISOString();
      return;
    }
    for (const v of n) walk(v);
  };
  walk(node);
  return found;
}

/**
 * The offices, deduplicated by the city the commute-box classifier resolves them to.
 *
 * Google ships several representations of one office in the same record: "Mountain View",
 * "Mountain View, CA, USA", and the bare "CA" and "USA" fragments of the structured form. The
 * bare fragments classify AMBIGUOUS and are dropped by the same rule the requisition-page
 * reader uses; the rest collapse to one string per city, keeping the most specific.
 */
/**
 * "This string is not a place." The reader hunts for a location field in an unlabelled payload,
 * so it needs recognition, not a commute verdict. An AMBIGUOUS verdict never recognised a place,
 * and neither does an INFERRED out-of-box one: that verdict fires on any string with no in-box
 * city and no United States marker, which is true of a job title as much as of a foreign city.
 */
function notARecognisedPlace(v, VERDICT) {
  return v.verdict === VERDICT.AMBIGUOUS || !!v.inferred;
}

function recogniseLocations(strings, classifyLocation, VERDICT) {
  const byCity = new Map();
  const unkeyed = [];
  for (const { value } of strings) {
    if (value.length < 4 || value.length > 120) continue;
    if (!/[A-Za-z]/.test(value)) continue;
    if (/^https?:\/\//i.test(value) || /<[a-z]/i.test(value)) continue;
    const v = classifyLocation(value);
    // An INFERRED out-of-box verdict means no place name was recognised in this
    // string, so it is not a location field. See isRecognisedPlace in geo.mjs.
    if (v.verdict === VERDICT.AMBIGUOUS || v.inferred) continue;
    const city = v.matched?.[0];
    if (!city) {
      // Out of box, with no city token to key on. Keep the most specific form and drop the
      // fragments of it, so "San Francisco" does not ride along beside "San Francisco, CA,
      // USA" the way the in-box branch already prevents. Never keep many: the digest line
      // becomes unreadable, and one string is enough to show WHY a role is out.
      const norm = t => t.toLowerCase().replace(/\s+/g, ' ').trim();
      if (unkeyed.some(u => norm(u).includes(norm(value)))) continue;
      for (let i = unkeyed.length - 1; i >= 0; i--) {
        if (norm(value).includes(norm(unkeyed[i]))) unkeyed.splice(i, 1);
      }
      if (unkeyed.length < 2) unkeyed.push(value);
      continue;
    }
    const prev = byCity.get(city);
    if (!prev || value.length > prev.length) byCity.set(city, value);
  }
  return byCity.size ? [...byCity.values()] : unkeyed;
}

/**
 * One page of Google results, from the HTML of one results-page request.
 *
 * @param {string} html
 * @param {object} deps
 * @param {Function} deps.extractAfInitData   the boq blob parser
 * @param {Function} deps.classifyLocation    the commute-box classifier, used as a place RECOGNISER
 * @param {object}   deps.VERDICT
 * @param {string}   deps.origin              the origin the page was fetched from
 * @param {number}   [deps.now]               injectable clock, so the date recogniser is testable
 */
export function extractBoqResults(html, deps) {
  const { extractAfInitData, classifyLocation, VERDICT, origin = 'https://www.google.com' } = deps;
  const nowMs = deps.now ?? Date.now();
  const blobs = (extractAfInitData(html) ?? []).filter(b => b?.data);
  if (!blobs.length) {
    return { jobs: [], total: null, blob_key: null, diagnostics: { blobs: 0, note: 'no parsable AF_initDataCallback blob on the page' } };
  }

  let best = null;
  for (const blob of blobs) {
    const found = readBlob(blob, { classifyLocation, VERDICT, origin, nowMs });
    if (!best || found.jobs.length > best.jobs.length) best = { ...found, blob_key: blob.key ?? null };
  }
  return best;
}

function readBlob(blob, { classifyLocation, VERDICT, origin, nowMs }) {
  const records = [];
  // A job record is the SHALLOWEST array carrying a requisition URL or id, so the container of
  // all jobs is never itself mistaken for one job.
  const walk = (node, depth) => {
    if (!Array.isArray(node)) return false;
    let childClaimed = false;
    for (const v of node) if (walk(v, depth + 1)) childClaimed = true;
    if (childClaimed) return true;
    const strings = stringsWithDepth(node);
    const url = findRequisitionUrl(strings, origin);
    const bareId = strings.find(s => /^\d{9,}$/.test(s.value))?.value ?? null;
    if (!url && !bareId) return false;
    records.push({ node, strings, url, bareId, depth });
    return true;
  };
  walk(blob.data, 0);

  const jobs = [];
  const seen = new Set();
  let verifiedTitles = 0, slugTitles = 0, prosePositional = 0, constructedUrls = 0;

  for (const rec of records) {
    const parsed = rec.url ? parseGoogleJobUrl(rec.url.url) : null;
    const id = parsed?.id ?? rec.bareId;
    if (!id || seen.has(id)) continue;
    seen.add(id);

    let apply_url = rec.url?.url ?? null;
    let url_source = rec.url?.source ?? null;
    if (!apply_url) {
      // The employer's own documented requisition shape, from the employer's own id. Recorded
      // as constructed so a list can never present it as a link Google published.
      apply_url = `${origin}/about/careers/applications/jobs/results/${id}`;
      url_source = 'constructed';
      constructedUrls++;
    }

    const slug = parsed?.slug ?? null;
    let title = null, title_source = null;
    for (const { value } of rec.strings) {
      if (value.length < 3 || value.length > 200) continue;
      if (/^https?:\/\//i.test(value) || /^\d+$/.test(value)) continue;
      if (slugMatches(value, slug)) { title = value.trim(); title_source = 'verified_against_slug'; break; }
    }
    if (!title && slug) { title = titleFromGoogleSlug(slug); title_source = 'from_slug'; }
    if (!title) {
      // No slug to cross-check against. Fall back to the first prose string in document order,
      // which the positional map puts at job[1], and SAY that is what happened: a title read
      // this way is the one field on the row that rests on position rather than recognition.
      const prose = rec.strings.find(s =>
        s.value.length >= 3 && s.value.length <= 200
        && !/^https?:\/\//i.test(s.value) && !/^\d+$/.test(s.value)
        && /[A-Za-z]/.test(s.value) && /\s/.test(s.value)
        && notARecognisedPlace(classifyLocation(s.value), VERDICT));
      if (prose) { title = prose.value.trim(); title_source = 'first_prose_positional'; prosePositional++; }
    }
    if (title_source === 'verified_against_slug') verifiedTitles++;
    else if (title_source === 'from_slug') slugTitles++;
    if (!title) continue;   // a row with no title cannot be scored, and inventing one is worse

    jobs.push({
      ats_id: id,
      title,
      apply_url,
      locations: recogniseLocations(rec.strings, classifyLocation, VERDICT),
      posted_at: findPostedAt(rec.node, nowMs),
      // Reported, never acted on. See the header.
      level_hint: Number.isInteger(rec.node?.[20]) ? rec.node[20] : null,
      _title_source: title_source,
      _url_source: url_source,
    });
  }

  return {
    jobs,
    total: recogniseTotal(blob.data, jobs.length),
    blob_key: blob.key ?? null,
    diagnostics: {
      records_seen: records.length,
      titles_verified_against_slug: verifiedTitles,
      titles_from_slug: slugTitles,
      titles_positional: prosePositional,
      urls_constructed: constructedUrls,
    },
  };
}

/**
 * The total match count, recognised rather than indexed, and used only as an instrument.
 *
 * The count sits shallow in the blob, outside the job records, which live one level deeper. So:
 * integers no more than two levels down, at least as large as the page we just read (a total
 * cannot be smaller than its own page), and below a ceiling that excludes unix timestamps and
 * requisition ids. The SMALLEST surviving candidate is the total, because any larger shallow
 * integer is something else.
 *
 * Returns null rather than a guess when nothing qualifies. A null total reports "we could not
 * tell how many there are", which is a true statement; a wrong total would report a false one.
 */
export function recogniseTotal(data, pageCount) {
  const CEILING = 100_000;
  const candidates = integersToDepth(data, 2)
    .filter(n => n >= Math.max(pageCount, 1) && n <= CEILING);
  if (!candidates.length) return null;
  return Math.min(...candidates);
}

/**
 * The results URL for one query, one location and one page.
 *
 * Built from the descriptor rather than typed, and every parameter is one the results page
 * accepts server-side. An empty `q` is meaningful and supported: it reads the whole board for
 * a location with no vocabulary filter at all, which is the only way to see a role whose title
 * nobody thought to search for.
 */
export function resultsUrl({ origin, path, q = '', location = '', page = 1, params = {}, noPage = false }) {
  const u = new URL(path, origin);
  if (q) u.searchParams.set('q', q);
  if (location) u.searchParams.set('location', location);
  // `noPage` omits the parameter entirely, which is a different surface, not a trick.
  //
  // Google's robots.txt declines `/about/careers/applications/jobs/results?page=` and permits
  // the query-only shape; both were measured on the runner on 2026-08-26, and the permission
  // reads "no rule matched this path". CLAUDE.md warns, correctly, against dropping `page` to
  // slip past the letter of the decline, and that warning is about walking a 205-result board
  // while pretending not to paginate. So the caller that sets this is REQUIRED to read one
  // page per query and never increment, which listViaBoqResults enforces rather than promises:
  // in this mode the page loop cannot run a second iteration. Coverage then comes from asking
  // more questions, which is what a person using the search box does, and never from walking
  // a route the employer asked us not to walk.
  if (!noPage) u.searchParams.set('page', String(page));
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  return u.toString();
}

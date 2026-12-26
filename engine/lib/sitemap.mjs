/**
 * sitemap.mjs, rung 4 of the access ladder.
 *
 * A sitemap is a standard whose entire purpose is to tell a machine which URLs exist. When an
 * employer's private search API cannot be found (and after three rounds of probing, six tier-1
 * employers were in exactly that state), the sitemap is the deterministic way to enumerate
 * their requisitions without guessing anything.
 *
 * ## The `lastmod` lever, which is the whole cost model
 *
 * Reading requisitions this way costs one request PER REQUISITION, against one request per
 * page of results for a JSON API. Naively that is unaffordable. But `<lastmod>` turns it into
 * an incremental feed: fetch the sitemap (one request), keep only the entries nothing has read yet
 * or that changed since we read them (lib/page-memory.mjs), and fetch only those. Steady state is then one request plus the genuinely new
 * postings, which makes this **better** suited to the hourly pulse than a search API, not
 * worse, because a search API has to re-read page one every time to notice a new posting.
 *
 * Everything here is a pure parser over XML text, so it is fully testable in a container with
 * no network.
 */

import { gunzipSync } from 'node:zlib';
import { pageDecision, pageKey, pageKeys, rebuildStamps, storableAddress } from './page-memory.mjs';

/** Pull the text of the first matching child tag. */
function tag(xml, name) {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i'));
  return m ? decodeXml(m[1].trim()) : null;
}

function decodeXml(s) {
  return String(s)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
    .trim();
}

/**
 * Is this a sitemap INDEX (a list of sitemaps) or a urlset (a list of pages)?
 *
 * Getting this wrong is the classic sitemap bug: an index parsed as a urlset yields a handful
 * of "job URLs" that are really sitemap files, every one of which then 404s as a job page and
 * makes the employer look empty. They are distinguished by the root element, so check it.
 */
export function sitemapKind(xml) {
  const s = String(xml ?? '');
  if (/<sitemapindex[\s>]/i.test(s)) return 'index';
  if (/<urlset[\s>]/i.test(s)) return 'urlset';
  return 'unknown';
}

/** Child sitemap URLs from a sitemap index. */
export function parseSitemapIndex(xml) {
  const out = [];
  for (const m of String(xml ?? '').matchAll(/<sitemap[\s>][\s\S]*?<\/sitemap>/gi)) {
    const loc = tag(m[0], 'loc');
    if (loc) out.push({ loc: storableAddress(loc), lastmod: tag(m[0], 'lastmod') });
  }
  return out;
}

/** Page entries from a urlset, carrying lastmod where the employer supplies it. */
export function parseUrlset(xml) {
  const out = [];
  for (const m of String(xml ?? '').matchAll(/<url[\s>][\s\S]*?<\/url>/gi)) {
    const loc = tag(m[0], 'loc');
    if (loc) out.push({ loc: storableAddress(loc), lastmod: tag(m[0], 'lastmod') });
  }
  return out;
}

/**
 * Sitemaps are frequently served gzipped, with or without a `.gz` suffix and with or without
 * a helpful content-type. Sniff the magic bytes instead of trusting either.
 */
export function maybeGunzip(buf) {
  if (!buf || buf.length < 2) return buf;
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try { return gunzipSync(bytes); } catch { return bytes; }
  }
  return bytes;
}

/**
 * Which sitemap in an index is likely to hold requisitions.
 *
 * A large employer's sitemap index routinely lists dozens of children, press releases, product
 * pages, help articles. Fetching all of them to find the jobs one is both slow and rude, and the
 * name is almost always a giveaway.
 */
export function rankJobSitemaps(entries) {
  const score = loc => {
    const u = String(loc).toLowerCase();
    let n = 0;
    if (/job|career|position|opening|requisition|vacanc/.test(u)) n += 5;
    if (/search|listing|index/.test(u)) n += 1;
    if (/blog|news|press|help|support|legal|privacy|product|story|event/.test(u)) n -= 4;
    return n;
  };
  return entries
    .map(e => ({ ...e, score: score(e.loc) }))
    .sort((a, b) => b.score - a.score);
}

/**
 * Select the requisition URLs worth fetching this run.
 *
 * Three filters, in the order that removes the most work first:
 *   1. `urlPattern`, only URLs shaped like a requisition page
 *   2. `since`, only entries the employer says changed since we last looked
 *   3. `known`, never re-fetch a URL whose posting we already hold
 *
 * Returns the selection AND what was left out, because a cap that silently truncates is the
 * same silent-partial-read failure this repo has already been bitten by twice.
 */
/**
 * The title a URL slug is carrying, or null.
 *
 * `/jobs/results/116991190292669126-digital-strategy-lead` yields "digital strategy lead".
 * Employers publish slugs in this shape for SEO, so it is the norm rather than a Google quirk.
 */
/**
 * A path segment reduced to words, or null if it does not read as prose.
 *
 * `27595` and `99030337424` are ids; `desktop-migrators-dtm-leader-m3-mid-market-demand-
 * generation` is a title. The test is that something survives once the leading id is stripped.
 */
function wordsOf(segment) {
  const words = String(segment ?? '').replace(/%E2%80%94|\u2014/gi, ' ').replace(/^\d+[-_]?/, '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (words.length < 3) return null;
  // A segment of nothing but digits and separators is an id however long it is.
  return /[a-z]{2}/i.test(words) ? words : null;
}

/**
 * Words that name a role. A job title contains one essentially always; a location, a board
 * name, a department slug and a site code contain one essentially never.
 *
 * Deliberately broad, including roles she would never take, because this predicate only
 * decides whether a string IS a title. Whether the title is one she wants is scout's job, and
 * handing scout a real title it then rejects is correct behaviour.
 */
const ROLE_NOUN = /\b(manager|lead|leader|specialist|analyst|engineer|engineering|director|coordinator|designer|scientist|architect|associate|intern|consultant|partner|representative|officer|administrator|developer|marketer|marketing|writer|editor|producer|strategist|advisor|adviser|executive|head|chief|president|principal|staff|senior|junior|assistant|supervisor|technician|operator|agent|counsel|recruiter|planner|buyer|accountant|auditor|controller|nurse|physician|therapist|teacher|professor|researcher|evaluator|rater|moderator|curator|annotator|apprentice|fellow|trainee|generalist|owner|architect|advocate|ambassador|expert|pro|crew|clerk|steward|driver|chef|cook|guard|host)\b/i;

/**
 * The title, from ANYWHERE in the path, not just the last segment.
 *
 * This took the last segment, and that assumption cost the two biggest rung-3 boards we have.
 * Intuit publishes
 *
 *   /job/mountain-view/desktop-migrators-dtm-leader-m3-mid-market-demand-generation/27595/99030337424
 *
 * whose last segment is `99030337424`, so the title read as null, so **the prefilter could not
 * run at all**. Intuit reported 1141 changed requisitions past a per-run cap of 40: we were
 * reading 3.5% of that board, and choosing the 3.5% at random, with a title sitting in plain
 * text in every URL. The run logged "2 URLs dropped by the slug title prefilter" and looked
 * like a prefilter that had simply found little to drop.
 *
 * So: score every segment and take the wordiest one. A title is the longest prose segment in a
 * job URL essentially by construction, because the other segments are ids, a city, and the
 * word "job".
 */
export function titleFromSlug(loc) {
  const path = String(loc ?? '').split(/[?#]/)[0].replace(/\/+$/, '');
  const segments = path.split('/').slice(3);   // drop scheme and host
  let host = '';
  try { host = new URL(loc).host.replace(/^www\./, '').split('.')[0].toLowerCase(); } catch { /* not a URL */ }

  let best = null;
  for (const seg of segments) {
    const words = wordsOf(seg);
    if (!words) continue;
    // Structural words that appear in every job URL on a site and describe none of them.
    if (/^(jobs?|careers?|positions?|openings?|postings?|requisitions?|search|results|en|us|en us|details?|company|departments?|profile|job details|opportunit(?:y|ies))$/i.test(words)) continue;
    /**
     * A CONFIDENCE bar, and without it this filter deletes roles.
     *
     * The design invariant of the slug prefilter is that it can only drop what the title
     * filter would drop a moment later, because it is handed scout's own predicate. That
     * invariant is only true if the string we hand it is actually a TITLE. It was not.
     *
     * Measured over the 1069 real URLs in data/seen.json: 21% of roles whose real title
     * passes had a slug "title" that did not, so the prefilter would have deleted one role in
     * five before any fetch, invisibly. The failures were all the same shape, a segment that
     * is prose but is not the title:
     *
     *   metacareers.com/profile/job_details/1043486325088683   -> "job details"
     *   .../purestorage/jobs/8070809                           -> "purestorage"  (the board)
     *   .../job/Santa-Clara-California-United-States/PMM_JR1    -> the LOCATION segment,
     *                                                             which is longer than the title
     *
     * Meta is the sharpest case: it is a live rung-3 employer and flipping `slug_prefilter`
     * on, which the repair loop does routinely, would have dropped 100% of its board with a
     * healthy-looking `slug_dropped: 400`.
     *
     * So a single word is never a title, and neither is the site's own name. Anything that
     * fails these returns null, which routes into the existing "unreadable slug is FETCHED,
     * never dropped" branch. Unknown must not silently mean no.
     */
    if (words.split(' ').length < 2) continue;
    if (host && words.toLowerCase().replace(/\s+/g, '') === host) continue;
    /**
     * A job title names a ROLE. That is the test, and it is the only one that held up.
     *
     * Two segment shapes survived the earlier bars and were still not titles, and both were
     * measured against the live corpus rather than imagined:
     *
     *   Workday  /job/San-Jose-California-United-States-of-America/Product-Marketing-Manager_JR1
     *            the LOCATION segment is longer than the title, so "wordiest wins" picked it
     *   Oracle   /sites/CX_1/job/12345   ->  "CX 1", two words, passes a word-count bar
     *
     * Requiring a role noun removes both, and it fails in the SAFE direction by construction:
     * a genuine title we do not recognise returns null, which routes into the "unreadable slug
     * is FETCHED, never dropped" branch. The cost of a false negative here is one wasted fetch.
     * The cost of a false positive is a role she never learns existed, and those are not
     * symmetric.
     */
    if (!ROLE_NOUN.test(words)) continue;
    if (!best || words.length > best.length) best = words;
  }
  return best;
}

/**
 * The place named in a job URL, if it names one.
 *
 * Intuit's URLs carry the city as its own segment: `/job/mountain-view/...`. That is the
 * commute box, the hardest gate this system has, sitting in a string we already hold, one HTTP
 * request before we would otherwise learn it.
 *
 * Returned as a candidate string for the caller to classify. This file deliberately does not
 * import geo.mjs: the same reasoning as `titleFilter` above, that a second definition of "in
 * her box" living here would drift from the real one, and drift in the invisible direction.
 */
export function placeFromSlug(loc) {
  const path = String(loc ?? '').split(/[?#]/)[0].replace(/\/+$/, '');
  const segments = path.split('/').slice(3);
  // Never offer the title segment as a place. Google's `111156071883514566-product-marketing-
  // manager` is the whole title in one segment, and reading it as a location is how a geo
  // prefilter starts deleting roles it cannot report deleting.
  const title = titleFromSlug(loc);
  const candidates = [];
  for (const seg of segments) {
    const words = wordsOf(seg);
    if (!words || words === title) continue;
    // A city segment is short. A title segment is not, and mistaking a title for a place is how
    // a geo prefilter starts deleting roles: "senior manager, san francisco partnerships" is a
    // title that names a city it is not located in.
    if (words.split(' ').length > 3) continue;
    if (/^(jobs?|careers?|positions?|openings?|postings?|requisitions?|search|results|en|us|en us|details?)$/i.test(words)) continue;
    candidates.push(words);
  }
  return candidates;
}

/**
 * A url_pattern is tested against the URL PATH, not the whole URL.
 *
 * The generic requisition pattern is "a job word between slashes, then a digit later". Tested
 * against the full URL, the host label supplied the job word: `//jobs.intuit.com`,
 * `//careers.netapp.com` and `//careers.synopsys.com` each contain `/jobs.` or `/careers.`, so
 * any digit later in the URL finished the match. Facet and listing pages are full of digits
 * (`/business/custom_fields.externalreferencecodefacet/23688/27595/5`), so they were selected as
 * requisitions and spent the per-run fetch cap: measured 2026-10-22 over the read log, 1,080 of
 * Intuit's 1,138 logged URLs, 1,000 of Synopsys's 1,010 and 295 of NetApp's 338 were facet or
 * listing pages, and Intuit published zero new roles that sweep because of it.
 *
 * Tested against the path alone, the same pattern keeps every `/job/...` page and rejects those.
 * Checked against every requisition URL the committed corpus holds for each sitemap employer: none
 * depended on the host label (engine/test/suites/r5-sitemap.mjs repeats the check).
 *
 * A pattern that NAMES a scheme or host (`https://`, `^http`) is host-aware by construction and is
 * still tested against the whole URL, so an employer whose descriptor was written that way keeps
 * working as written.
 */
export function urlMatcher(re, source = re.source) {
  const hostAware = /:\/\//.test(source) || /^\^?https?/.test(source);
  return hostAware ? (loc) => re.test(loc) : (loc) => re.test(pathOf(loc));
}

function pathOf(loc) {
  try { return new URL(loc).pathname; } catch { return String(loc); }
}

/**
 * Select which requisition URLs are worth fetching.
 *
 * ## The `titleFilter`, and why rung 3 was uneconomic without it
 *
 * Every other adapter gets a title prefilter for free: the LIST call returns titles and scout
 * drops the non-matching rows before spending a single detail fetch. Rung 3 has no list call.
 * The sitemap returns URLs and nothing else, so the only way to learn a title was to download
 * the page. At Google that is 1.29MB each and 3,605 of them: 4.6GB for one pass, and a 60-page
 * cap means SIXTY runs to see the board once. That is not a slow read, it is not a read.
 *
 * But the title is in the URL. So the prefilter can run here, on a string we already hold.
 *
 * ## Why the caller passes its own predicate instead of this file owning a word list
 *
 * A separate list would be a SECOND definition of "a job she could hold", and the two would
 * drift. Worse, they would drift silently and in the invisible direction: a slug filter that is
 * stricter than the title filter deletes roles nothing downstream can report, because the page
 * is never fetched and the row never exists.
 *
 * Measured while building this. A hand-written term list dropped
 * `/jobs/results/116991190292669126-digital-strategy-lead`, which is a real Google role the
 * probe had just found in her area. Passing scout's own `titlePasses` instead makes the slug
 * filter and the title filter the SAME function, so by construction it can only drop what the
 * very next stage would have dropped anyway.
 *
 * The residual risk is a slug that is a lossy version of its title. That is why this is opt-in
 * per employer, why `slug_dropped` is counted, and why `slug_dropped_sample` carries real
 * examples: a filter that cuts silently is the failure this whole programme exists to remove.
 */
export function selectJobUrls(entries, {
  urlPattern, since = null, known = new Set(), cap = 300, titleFilter = null, hasHistory = true,
  placeFilter = null, priority = new Set(), laneWatch = null, trackWatch = null, mustRead = new Set(),
  misses = {}, today = null,
} = {}) {
  const re = urlPattern ? new RegExp(urlPattern) : null;
  const matchesPattern = re ? urlMatcher(re, urlPattern) : null;
  /**
   * Whether a page is due is decided PER PAGE, by lib/page-memory.mjs, and no longer by one date window for the whole employer.
   *
   * The window (`since`, the last run) was a silent, permanent zero twice. First (2026-08) for a newly added employer: every page was
   * posted before we started watching, so every page looked "unchanged" and the employer published nothing for ever; `hasHistory: false`
   * was the patch. Then (2026-12-25) for single pages of employers we do read: a page missed on the run it appeared was "unchanged" on
   * every run after it. "Nothing has ever read it" and "it did not change" are opposite facts, so the memory of the page decides, and
   * `since` only helps to tell that a page we HAVE read was edited. `hasHistory` is kept for the report (cold_start).
   */

  const patternShaped = entries.filter(e => !matchesPattern || matchesPattern(e.loc));
  const patternDropped = entries.length - patternShaped.length;

  const slugDroppedSample = [];
  // Slugs the title prefilter dropped that nevertheless read like a seat in one of her two starved lanes
  // (lib/lane.mjs laneWatchFn). Named, not just counted, because the page is never fetched and so no row
  // exists to report the loss. Capped, with the true count kept.
  const slugDroppedLane = [];
  let slugDroppedLaneCount = 0;
  // The same for the other five tracks (lib/lane.mjs trackWatchFn): counted per track, sampled per track.
  const slugDroppedTrack = {};
  const slugDroppedTrackSample = {};
  const shaped = titleFilter
    ? patternShaped.filter(e => {
      const t = titleFromSlug(e.loc);
      // A slug we cannot read a title out of is FETCHED, never dropped. "Unknown" must not
      // silently mean "no", or an employer whose URLs are opaque ids goes dark with a healthy
      // looking run behind it.
      if (!t) return true;
      const keep = titleFilter(t);
      if (!keep && slugDroppedSample.length < 8) slugDroppedSample.push(t);
      if (!keep && laneWatch && laneWatch(t)) {
        slugDroppedLaneCount++;
        if (slugDroppedLane.length < 100) slugDroppedLane.push({ title: t, url: e.loc });
      } else if (!keep && trackWatch) {
        const tr = trackWatch(t);
        if (tr) {
          slugDroppedTrack[tr] = (slugDroppedTrack[tr] ?? 0) + 1;
          const smp = (slugDroppedTrackSample[tr] ??= []);
          if (smp.length < 25) smp.push({ title: t, url: e.loc });
        }
      }
      return keep;
    })
    : patternShaped;
  const slugDropped = patternShaped.length - shaped.length;

  /**
   * The commute box, applied BEFORE the fetch, when the URL names the city.
   *
   * Intuit publishes `/job/mountain-view/...` and `/job/atlanta/...`, and the box is the
   * hardest gate this system has. Learning it from the URL costs nothing; learning it from the
   * page costs one request, and Intuit had 1141 changed requisitions against a per-run cap of
   * 40. Spending the budget on Atlanta and then discarding it is the difference between
   * reading 3.5% of a board at random and reading the part of it she could actually take.
   *
   * Deliberately conservative, and the asymmetry is the whole point: a URL is dropped ONLY when
   * the slug names a place the classifier RECOGNISES and rules out of box. An unrecognised
   * place, an ambiguous one, or no place at all is fetched. `placeFilter` returns true to keep,
   * so an employer whose URLs carry no city behaves exactly as before.
   *
   * The caller supplies the predicate for the same reason `titleFilter` is passed in: a second
   * definition of her commute box living in this file would drift from lib/geo.mjs, and it
   * would drift invisibly, because a page that is never fetched produces no row to report.
   */
  const placeDroppedSample = [];
  const boxed = placeFilter
    ? shaped.filter(e => {
      const places = placeFromSlug(e.loc);
      if (!places.length) return true;
      const keep = placeFilter(places);
      if (!keep && placeDroppedSample.length < 8) placeDroppedSample.push(places.join(' / '));
      return keep;
    })
    : shaped;
  const placeDropped = shaped.length - boxed.length;

  // Every page of her box, told apart by what we remember of it (lib/page-memory.mjs pageDecision), and every answer is counted: the
  // counters are read by a person deciding whether an employer is healthy, and a page that is not read must say which rule left it out.
  // A page the caller MUST read again (scout.mjs reopenedPagesToRead: a requisition a second-board read had closed by mistake) is read
  // whatever the memory says (measured 2026-12-24, feed run 51502743204: Cisco 604 known and 679 unchanged, 0 read). It still passes the
  // pattern, title and place filters, and a page that failed lately still waits its turn: must-read never means asked on every run.
  const must = pageKeys(mustRead);
  const first = pageKeys(priority);
  const rebuilt = rebuildStamps(patternShaped);
  const decided = { must_read: 0, never_read: 0, relisted: 0, edited: 0, waiting: 0, known: 0 };
  const whyOf = new Map();
  const listed = new Set();
  let waitingNeverRead = 0;   // failed lately and nothing has ever read it: still unread, and counted as such (jsonld-feed.mjs)
  let listedTwice = 0;     // one address on two of the employer's lists is one page (Abbott lists 226 of its 2,191 twice)
  const fresh = boxed.filter(e => {
    const k = pageKey(e.loc);
    if (listed.has(k)) { listedTwice++; return false; }
    listed.add(k);
    const answer = pageDecision(e, { known, misses, since, today, rebuilt });
    const why = must.has(k) && answer !== 'waiting' ? 'must_read' : answer;
    decided[why]++;
    if (why === 'waiting' && !known.has(k) && !known.has(e.loc)) waitingNeverRead++;
    if (why === 'waiting' || why === 'known') return false;
    // Then a page nothing has read, ahead of one that was edited: the first may hide a job, the second can only change one we hold.
    whyOf.set(e, { why, first: first.has(k), rank: why === 'must_read' ? 0 : first.has(k) ? 1 : why === 'edited' ? 3 : 2 });
    return true;
  });

  // Newest first, so a cap that binds keeps the postings most likely to be new to her.
  /**
   * Undated entries sort FIRST, not last.
   *
   * `Date.parse(undefined ?? 0)` coerces to `Date.parse("0")`, which is 2000-01-01 rather than
   * NaN, so the `|| 0` guard was dead code and every entry with no `lastmod` ranked below every
   * dated one. Those are exactly the entries the filter above deliberately KEEPS, on the
   * grounds that "we cannot tell, so we must look", and then a binding cap discarded precisely
   * the URLs we know least about.
   */
  const stamp = e => {
    const t = Date.parse(e.lastmod ?? '');
    return Number.isFinite(t) ? t : Infinity;
  };
  /**
   * Requisitions we ALREADY KNOW are inside her commute box go first, ahead of freshness.
   *
   * Freshness is the right default: on an ordinary run the newest postings are the ones she has
   * not seen. It is the wrong default on a recrawl, and that cost a real role.
   *
   * Meta publishes 882 requisitions and rung 3 gets 480 seconds, so a recrawl reads a slice and
   * the slice is chosen by `lastmod`. One of the three requisitions the coach opened by hand,
   * "Product Manager, Central Product", was posted in February. Two recrawls spent their whole
   * budget on whatever Meta had edited that night and never reached it, while the census had
   * been carrying it as in-box since 2026-08-20. The board was not too big to read; we were
   * spending the budget on the wrong end of it.
   *
   * `priority` is the set of URLs the CUMULATIVE census already confirms are in her box, which
   * is exactly the set a recovery run exists to re-read. Nothing else changes: the same entries
   * are eligible, the same cap binds, and an employer with no census rows behaves as before.
   */
  fresh.sort((a, b) => whyOf.get(a).rank - whyOf.get(b).rank || (stamp(b) === stamp(a) ? 0 : stamp(b) - stamp(a)));

  const selected = fresh.slice(0, cap);
  const prioritised = selected.filter(e => whyOf.get(e).first).length;
  const mustReadSelected = selected.filter(e => whyOf.get(e).why === 'must_read').length;
  return {
    selected,
    /**
     * The employer's WHOLE board, as the sitemap states it, independent of what this run
     * selected to fetch.
     *
     * This is what makes an incremental read safe to expire against. `selected` is a delta and
     * `boxed` is already narrowed by our own filters, so neither can answer "is this
     * requisition still posted". `patternShaped` can: it is every sitemap entry that looks like
     * a requisition, before the slug title filter, before the commute-box prefilter and before
     * the incremental window. A URL missing from it is off the board; a URL present in it but
     * absent from `selected` is merely one we already hold or deliberately did not fetch.
     *
     * Deliberately NOT `boxed`. A role dropped by the slug filter is still posted, and expiring
     * against a filtered set is the exact lie store.mjs already documents under "closed means
     * gone from the board, not gone from our filter".
     */
    board: patternShaped.map(e => e.loc),
    prioritised,
    must_read: decided.must_read, must_read_selected: mustReadSelected,
    never_read: decided.never_read, relisted: decided.relisted, edited: decided.edited,
    // The addresses nothing has read before this run, so the reader can say how many are left after it (jsonld-feed.mjs).
    never_read_urls: new Set(fresh.filter(e => whyOf.get(e).why === 'never_read').map(e => e.loc)),
    listed_twice: listedTwice,
    slug_dropped: slugDropped,
    slug_dropped_sample: slugDroppedSample,
    slug_dropped_lane: slugDroppedLaneCount,
    slug_dropped_lane_sample: slugDroppedLane,
    slug_dropped_track: slugDroppedTrack,
    slug_dropped_track_sample: slugDroppedTrackSample,
    place_dropped: placeDropped,
    place_dropped_sample: placeDroppedSample,
    total: entries.length,
    shaped: boxed.length,
    pattern_dropped: patternDropped,
    skipped_known: decided.known,
    skipped_waiting: decided.waiting,
    waiting_never_read: waitingNeverRead,
    rebuilt_stamps: rebuilt.size,
    cold_start: !hasHistory,
    capped: fresh.length > cap ? fresh.length - cap : 0,
  };
}

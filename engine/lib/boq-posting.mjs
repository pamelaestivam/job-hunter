/**
 * boq-posting.mjs: read one requisition out of a Google careers page.
 *
 * ## What this is for, and what it is NOT
 *
 * This reads ONE requisition page. It is the enrichment step: the description for a role that
 * has already cleared the title and commute-box gates. `lib/boq-results.mjs` is the listing
 * step, and it reads a whole page of roles per request.
 *
 * The rungs, corrected 2026-08-18:
 *
 * | Rung | Verdict |
 * |---|---|
 * | 1, public ATS feed | Google runs none |
 * | 2, the employer's own careers API | no JSON API found |
 * | **2.5, a server-rendered results page** | **this is the listing surface**, see `lib/boq-results.mjs` |
 * | 3, JSON-LD `JobPosting` | measured on three separate requisitions: no ld+json anywhere in 1.29MB |
 * | 4, sitemap enumeration | works, 3,605 requisition URLs, and far too expensive to be the listing route |
 *
 * **The rung-2 line above used to say something false, and the correction is the point.** It
 * read: shut permanently, because the one bundle the careers page loads is served from
 * `www.gstatic.com` whose robots.txt declines it. That conflates the host serving the JS BUNDLE
 * with the host serving the DATA. The listing data ships in the HTML of the results page on
 * `www.google.com`, and our own committed evidence in `data/probes/2026-08-15.json` records an
 * `/about/careers/applications/` query URL as `robots: {allowed: true, verdict: "allowed"}`.
 * A wrong reason for a real limit is worse than no reason at all: it closed a door that is open,
 * and it cost this employer three weeks of publishing nothing.
 *
 * ## Why nothing here guesses an array index
 *
 * The blob is positional. Our own runner reported `[0][10][1]` as the description and
 * `[0][4][1]` as the minimum qualifications, and it would be easy to hardcode those. That is
 * the recall-not-evidence mistake that cost this programme five rounds on Apple, one layer
 * over: positions are an implementation detail of a page we do not control, and the day
 * Google adds a field the mapping silently reads the wrong string and she gets scored on it.
 *
 * So every field is found by RECOGNITION instead:
 *
 * - the **blob** is the one containing the requisition id from the URL (exact, not a guess),
 * - the **description** is the long, markup-bearing strings in document order,
 * - the **location** is any short string the commute-box classifier already recognises as a
 *   real place, which is the same function that will later gate the row,
 * - the **title** comes from the page's own `og:title` / `<title>`, which is a standard.
 *
 * Recognition survives a field being inserted. A position does not.
 */

/** The requisition id and slug Google puts in its own URL. */
export function parseGoogleJobUrl(url) {
  const m = String(url ?? '').match(/\/jobs\/results\/(\d+)(?:-([a-z0-9-]+))?/i);
  if (!m) return null;
  return { id: m[1], slug: m[2] ?? null };
}

/** The page's own title, from the standards-based places, cleaned of site branding. */
export function pageTitle(html) {
  const s = String(html ?? '');
  const og = s.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
    ?? s.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
  const raw = og?.[1] ?? s.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '';
  return raw
    .replace(/&amp;/gi, '&')
    // `\u2014` rather than a literal em dash: this repo forbids the character in its own text,
    // and here it is Google's branding separator, which is data we strip rather than prose we
    // wrote. Written as an escape so a repo-wide grep for the character stays clean.
    .replace(/\s*[\u2014|-]\s*(Google Careers|Build for Everyone|Google)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim() || null;
}

/**
 * A slug turned back into something readable, as the last resort for a title.
 *
 * Exported as `titleFromGoogleSlug` rather than `titleFromSlug` on purpose: `lib/sitemap.mjs`
 * exports a function of the same name that takes a whole URL and applies a role-noun bar, and
 * two same-named functions with different contracts is how a caller silently gets the wrong
 * one. This takes a slug and always returns a string.
 */
export function titleFromGoogleSlug(slug) {
  if (!slug) return null;
  return slug.split('-').filter(Boolean)
    .map(w => (w.length <= 2 ? w : w[0].toUpperCase() + w.slice(1)))
    .join(' ');
}

/**
 * Pick the blob that IS this requisition.
 *
 * A Google job page ships at least two: the posting itself (small, ~5.6KB) and the
 * related-jobs carousel (~120KB, roughly a dozen other postings). Picking by size would
 * usually work and would fail silently the day it did not, merging twelve descriptions into
 * one row. Picking the blob that literally contains this page's requisition id cannot.
 */
export function selectPostingBlob(blobs, requisitionId) {
  const parsed = (blobs ?? []).filter(b => b?.data);
  if (!parsed.length) return null;
  if (requisitionId) {
    const hit = parsed.find(b => blobMentionsId(b, requisitionId));
    if (hit) return hit;
    /**
     * An id WAS named (this call came from a specific requisition's own URL, not a results
     * page enumerating several) and NO blob on the page carries it. Refuse to guess.
     *
     * Before this, a failed id match fell through to the same prose-length fallback used when
     * no id exists at all, and the fallback does not know the match failed: it would happily
     * hand back whatever other blob is small-but-not-empty, silently attaching a DIFFERENT
     * job's title, description and locations to THIS requisition's row. Found 2026-09-05 while
     * diagnosing a Google posting that had actually closed: its page's SPA had swapped in a
     * generic search-results view carrying OTHER jobs' blobs, none containing the closed
     * posting's id, and the old fallback would have silently scored this row against a
     * stranger's posting instead of reporting that the page no longer has this job at all.
     *
     * Returning null here is also the signal `engine/verify-live.mjs` needs: "the page answered
     * and we can prove this specific id is not on it" is real evidence a posting is gone, which
     * "no id existed to check" never was.
     */
    return null;
  }
  // No id to match on at all (a results-page listing several postings, not one requisition's
  // own page). Fall back to the smallest blob that still carries prose: the carousel is large
  // by construction, so "small but not empty" is the posting.
  //
  // The bar is deliberately 80 characters and not something like 200. A short requisition is
  // a real thing, and a threshold tuned to the long ones would silently hand back the
  // CAROUSEL for those pages, merging a dozen other jobs into one row. 80 is long enough to
  // exclude a label or a button caption and short enough that no genuine posting misses it.
  const MIN_PROSE = 80;
  const withText = parsed
    .map(b => ({ b, longest: longestStringLength(b.data) }))
    .filter(x => x.longest >= MIN_PROSE)
    .sort((a, b) => a.b.bytes - b.b.bytes);
  return withText[0]?.b ?? null;
}

/**
 * Does this blob carry this requisition id, either as a quoted string or a bare JSON number?
 *
 * `JSON.stringify(b.data).includes(\`"\${id}"\`)` (the original check) only ever matches a
 * QUOTED id. A requisition id over `Number.MAX_SAFE_INTEGER` (Google's ids run to 18 digits,
 * well past 2^53) loses precision through `JSON.parse` before it ever reaches `JSON.stringify`,
 * and even an id that survives parsing exactly is never requoted if Google wrote it as a bare
 * number, so the quoted-string check can never match either representation of a large numeric
 * id. That is a silent, systematic miss, not an occasional one: every Google row whose blob
 * represents its id as a number rather than a string would fail this match regardless of
 * whether the posting is actually on the page, and downstream that reads as "confirmed not
 * found" rather than "our own check cannot see it".
 *
 * `b.raw`, the pre-parse text `extractAfInitData` now keeps alongside `b.data`, is not run
 * through JSON parsing at all, so it still contains the id exactly as Google wrote it, in
 * whichever form. Matched with a boundary check so id `"405"` cannot match inside `"9405"` or
 * `"4051"`. Falls back to the old quoted-JSON check when a blob carries no `raw` (a synthetic
 * blob built directly from `data` in a test, or an older cached entry), so nothing already
 * matching correctly stops matching.
 */
function blobMentionsId(blob, requisitionId) {
  const id = String(requisitionId);
  if (blob?.raw) {
    const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`["']${esc}["']|(?<![0-9.])${esc}(?![0-9.])`);
    if (re.test(blob.raw)) return true;
  }
  return JSON.stringify(blob.data).includes(`"${id}"`);
}

function longestStringLength(node) {
  let max = 0;
  const walk = n => {
    if (typeof n === 'string') { max = Math.max(max, n.length); return; }
    if (Array.isArray(n)) n.forEach(walk);
  };
  walk(node);
  return max;
}

/** Every string in the blob, in document order, with its path. */
function stringsInOrder(node, path = '', out = []) {
  if (typeof node === 'string') { out.push({ path, value: node }); return out; }
  if (Array.isArray(node)) node.forEach((v, i) => stringsInOrder(v, `${path}[${i}]`, out));
  return out;
}

/**
 * One posting from one Google requisition page, or null.
 *
 * @param {string} html          the page source
 * @param {string} url           the URL it was fetched from
 * @param {object} deps
 * @param {Function} deps.extractAfInitData  the blob parser
 * @param {Function} deps.htmlToText         markup to readable text
 * @param {Function} deps.classifyLocation   the commute-box classifier, used as a place RECOGNISER
 * @param {object}   deps.VERDICT
 */
export function extractBoqPosting(html, url, deps) {
  const { extractAfInitData, htmlToText, classifyLocation, VERDICT } = deps;
  const urlParts = parseGoogleJobUrl(url);
  const blob = selectPostingBlob(extractAfInitData(html), urlParts?.id);
  if (!blob) return null;

  const strings = stringsInOrder(blob.data);

  // The body: long strings, and short ones that carry markup (a `<h3>Minimum qualifications`
  // heading block can be under 200 characters and is exactly what the scorer needs). Document
  // order is preserved, so the headings still open their sections for the qualifications
  // parser downstream.
  const bodyParts = [];
  const seen = new Set();
  for (const { value } of strings) {
    const isLong = value.length >= 200;
    const isMarkup = /<(p|ul|ol|li|h[1-6]|br|div)\b/i.test(value) && value.length >= 40;
    if (!isLong && !isMarkup) continue;
    const text = htmlToText(value).trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    bodyParts.push(text);
  }
  const description = bodyParts.join('\n\n');
  if (!description) return null;

  // The location: any short string the commute-box classifier already recognises as a real
  // place. Using the SAME function that will later gate the row means a location this reader
  // accepts is by construction a location the gate can act on, and one it rejects would have
  // been useless anyway.
  const locations = [];
  for (const { value } of strings) {
    if (value.length > 80 || value.length < 4) continue;
    if (!/[A-Za-z]/.test(value) || /<[a-z]/i.test(value)) continue;
    // Street addresses classify correctly and read as noise. Google ships both
    // "Mountain View, CA, USA" and "Google Building 1395, 1395 Charleston Rd, Mountain View,
    // CA 94043, USA" for the same office, and the second one buys nothing: the gate already
    // has the city from the first, and the digest line becomes unreadable. Dropped only when
    // a plain city form for the same place is already present, so a posting whose ONLY
    // location string is an address still gets gated.
    if (/^\s*(?:[A-Za-z][\w.'-]* )*\d+[\w-]* /.test(value) || /\b\d{5}(?:-\d{4})?\b/.test(value)) {
      const city = classifyLocation(value).matched?.[0];
      if (city && locations.some(l => classifyLocation(l).matched?.[0] === city)) continue;
    }
    const v = classifyLocation(value);
    // An INFERRED out-of-box verdict means no place name was recognised in this
    // string, so it is not a location field. See isRecognisedPlace in geo.mjs.
    if (v.verdict === VERDICT.AMBIGUOUS || v.inferred) continue;
    if (!locations.includes(value)) locations.push(value);
  }

  // A date, if the blob carries one in a form we can trust. Absent is fine: `first_seen` in
  // seen.json owns freshness, and inventing a date would poison the ranking that rests on it.
  const dateStr = strings.map(s => s.value)
    .find(v => /^\d{4}-\d{2}-\d{2}(T|$)/.test(v) || /^[A-Z][a-z]{2} \d{1,2}, \d{4}$/.test(v));

  return {
    title: pageTitle(html) ?? titleFromGoogleSlug(urlParts?.slug),
    identifier: urlParts?.id ?? null,
    datePosted: dateStr ?? null,
    locations,
    url,
    description,
    // Carried so the probe can grade the reader itself, not only its output.
    _blob_key: blob.key,
  };
}

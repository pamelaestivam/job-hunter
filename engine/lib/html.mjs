/**
 * html.mjs: markup to readable text, in one place.
 *
 * Extracted from `feeds.mjs` TWICE, independently, for two different reasons, on the same day.
 *
 * The first extraction (2026-08-16) was for `httpjson.mjs`, the declarative adapter every
 * tier-1 employer this coverage programme adds will use. It never converted HTML at all, and
 * could not: `feeds.mjs` imports `httpjson.mjs`, so `httpjson.mjs` importing `htmlToText` back
 * out of `feeds.mjs` would be a cycle, and the function simply never got called on that path.
 * What that cost, measured: Amazon shipped `- 5+ years of Go-To-Market...<br/>- 5+ years of
 * working with Data & AI...` straight into the corpus with the `<br/>` intact. The whole
 * requirements list was therefore ONE line with no list structure, the qualifications parser
 * read it as prose, and **0 of 16 Amazon roles parsed as structured** while the rest of the
 * corpus sat at 68%. A role scored on unparsed markup is worse than one not scored at all,
 * because it still gets ranked.
 *
 * The second (2026-08-18, from the `/jd` link-to-resume feature) was for `endpoint-discovery.mjs`,
 * to stop the JSON-LD rung emitting requisitions with an empty description. `feeds.mjs` imports
 * `jsonld-feed.mjs`, which imports `endpoint-discovery.mjs`, so importing back into `feeds.mjs`
 * would close that same loop from the other side. `endpoint-discovery.mjs` was a leaf with no
 * imports at all and is worth keeping that way, so this stayed its own leaf instead of merging
 * into either importer. `feeds.mjs` re-exports `htmlToText` so every existing import site,
 * including the test suite, is unchanged either way.
 */

/**
 * The NAMED entities an ATS actually emits, measured rather than guessed.
 *
 * Scanned across the committed corpus on 2026-08-19: exactly one named entity survived into
 * stored descriptions, `&mdash;`, 57 times. It is Greenhouse's separator inside a posted
 * salary band (`$152,000 &mdash; $160,000`), and because nothing decoded it, the band did
 * not parse and the literal `&mdash;` was what her digest would have printed.
 *
 * The rest of this table is the small set of entities that plausibly appear in job copy, so
 * the next one does not need a second discovery. Deliberately small: a full HTML5 entity
 * table is 2,231 names, and this module exists precisely to avoid taking a parser dependency.
 */
const NAMED = {
  mdash: '\u2014', ndash: '\u2013', hellip: '…', bull: '•', middot: '·',
  lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201C', rdquo: '\u201D',
  deg: '°', trade: '™', reg: '®', copy: '©', times: '×', minus: '\u2212',
  frac12: '½', frac14: '¼', frac34: '¾', euro: '€', pound: '£', yen: '¥', cent: '¢',
};

const MARKS = { uml: '\u0308', acute: '\u0301', grave: '\u0300', circ: '\u0302', tilde: '\u0303', cedil: '\u0327', ring: '\u030a', caron: '\u030c' };
/**
 * The same words, holding nothing else in memory. A piece cut out of a page (a match, a slice, a trim) is a window on that page, and the engine keeps the WHOLE page for as long as the piece
 * lives. One country page of jobs.greatclips.com is 5.8 million characters (11.5 MB held), a runner asks for 827 of them, and about 360 ended the run at 4 GB
 * (run 53140670730, 2027-01-01). Anything kept from many pages goes through here; decodeEntities does it for every reader.
 */
export const ownText = s => (s.length > 12 && s.length < 5000 ? JSON.parse(JSON.stringify(s)) : s);

/** Decode the HTML entities an ATS actually emits. The answer never keeps the page it was cut from in memory. */
export function decodeEntities(s) {
  return ownText(String(s)
    .replace(/&([A-Za-z])(uml|acute|grave|circ|tilde|cedil|ring|caron);/g, (_, letter, mark) => (letter + MARKS[mark]).normalize('NFC')).replace(/&szlig;/g, '\u00df')   // M&uuml;hl: case matters, so before the names below
    .replace(/&([a-zA-Z][a-zA-Z0-9]{1,9});/g, (whole, name) => {
      const hit = NAMED[name.toLowerCase()];
      // Unknown names are LEFT ALONE rather than dropped. A literal `&mdash;` in her digest
      // is ugly; a silently deleted `&hearts;` is text we cannot tell was ever there.
      return hit ?? whole;
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/gi, '&')); // last, so &amp;lt; decodes to &lt; and not to <
}

/**
 * Strip HTML to readable plain text without pulling in a parser dependency.
 *
 * Greenhouse's board API returns `content` as ENTITY-ESCAPED HTML, and the markup only
 * becomes markup after one decode pass. Stripping tags first therefore stripped nothing
 * and the candidate-facing description kept literal `<p>` and `<li>` in it, while the
 * scorer matched keywords against markup. Decode first when the payload looks escaped.
 */
export function htmlToText(html) {
  if (!html) return '';
  let s = String(html);
  if (/&lt;\s*\/?\s*[a-z][a-z0-9]*/i.test(s)) s = decodeEntities(s);
  s = s
    .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ')
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*\/\s*(p|div|li|h[1-6]|tr)\s*>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ' ');
  // One decoder, not two. This chain used to be a hand-copied duplicate of decodeEntities
  // that had drifted from it: neither knew the named entities, and only one of them would
  // have been fixed by the obvious edit.
  return decodeEntities(s)
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Every `application/ld+json` script body on the page, MATCHED ON THE DECODED TYPE.
 *
 * ServiceNow cost this repo five rounds and it was one HTML entity. Its requisition pages ship
 * a complete, valid schema.org JobPosting in a script tag, and the tag reads:
 *
 *   <script type="application/ld&#x2B;json">{"@context":"https://schema.org","@type":"JobPosting"…
 *
 * `&#x2B;` is `+`. A regex looking for the literal string `application/ld+json` matches nothing,
 * so the page reported as having zero ld+json blocks while carrying one, and every diagnosis
 * downstream ("renders client-side", "the posting is behind an API we cannot find") was built
 * on that. The employer was as public as it is possible to be; we could not read our own
 * matcher's blind spot.
 *
 * So the attribute is parsed and DECODED before it is compared, rather than pattern-matched in
 * its raw form. Same class of defect as `bulletFields[0]` and `/location/i`, and the same fix:
 * recognise the thing, do not match the byte sequence you expect it to be written in.
 *
 * A parameterised type (`application/ld+json; charset=utf-8`) counts, and so does a body that
 * only parses once its entities are decoded, because a CMS that escaped the attribute has
 * usually escaped something in the payload too.
 */
export function jsonLdBlocks(html) {
  const out = [];
  /**
   * COMMENTS FIRST, and this one is older than the decode fix it sits beside.
   *
   * `<!-- <script type="application/ld+json">{"@type":"JobPosting","title":"…"}</script> -->`
   * was read as a live posting by this repo's JSON-LD reader from the day it was written. A
   * careers CMS comments out a template block constantly, and the result is a requisition with
   * a fabricated title and a real employer's name beside it, which CLAUDE.md section 2 forbids
   * outright and which is indistinguishable from a real one until she clicks it.
   *
   * Found in review on 2026-08-20 by testing the microdata reader for the same thing. Both
   * readers now share one comment stripper, so the next markup carrier cannot reintroduce it.
   */
  for (const m of stripComments(String(html ?? '')).matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attr = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(m[1]);
    if (!attr) continue;
    const type = decodeEntities(attr[1] ?? attr[2] ?? attr[3] ?? '').trim().toLowerCase();
    if (!type.startsWith('application/ld+json')) continue;
    out.push(m[2]);
  }
  return out;
}

/** Parse one ld+json body, decoding entities only if the raw text will not parse. */
export function parseJsonLdBody(body) {
  const text = String(body ?? '').trim();
  if (!text) return null;
  try { return JSON.parse(text); } catch { /* fall through */ }
  try { return JSON.parse(decodeEntities(text)); } catch { /* fall through */ }
  // Raw control characters inside a string (iCIMS writes the description's line breaks into the JSON literally,
  // measured on careers-sri.icims.com 2026-10-25: a valid-looking JobPosting block that no parser accepts). Between
  // tokens they are whitespace and inside a string a space is a faithful stand-in, so they are replaced, last.
  // First with the text as written: Wendy's writes line breaks AND `&quot;` inside one string (2026-12-30), and decoding first ends the string at that quote.
  try { return JSON.parse(text.replace(/[\u0000-\u001f]+/g, ' ')); } catch { /* fall through */ }
  try { return JSON.parse(decodeEntities(text).replace(/[\u0000-\u001f]+/g, ' ')); } catch { return null; }
}

/**
 * Remove HTML comments, replacing each with a single space.
 *
 * A space rather than nothing, so `a<!--x-->b` does not become the word `ab` in a text-valued
 * property. Length changes either way, which is why this runs BEFORE any index is taken: every
 * offset the scanner uses is into the stripped string.
 */
export function stripComments(src) {
  if (!src.includes('<!--')) return src;
  let out = '';
  let i = 0;
  for (;;) {
    const start = src.indexOf('<!--', i);
    if (start < 0) { out += src.slice(i); return out; }
    out += src.slice(i, start) + ' ';
    const end = src.indexOf('-->', start + 4);
    // An unterminated comment swallows the rest of the document, which is what a browser does.
    if (end < 0) return out;
    i = end + 3;
  }
}


/**
 * The description out of a job-posting page that carries no machine-readable markup at all.
 *
 * ## Why this exists
 *
 * The three readers this repo already has all need the employer to have DECLARED the posting:
 * schema.org JSON-LD, microdata, or a JSON API. LinkedIn Corporation's requisition pages on
 * jobs.smartrecruiters.com declare none of them. Measured 2026-08-26: the page answers HTTP 200
 * with 120,503 bytes, renders its description server-side as ordinary markup, and
 * `extractJsonLdJobs` correctly finds nothing in it. Every LinkedIn role therefore scored on an
 * empty body, and body text is worth up to 25 of the scorer's 136 raw points, so each one sank
 * below the review bar with nothing saying why.
 *
 * Guessing that employer's class names would work until the day they changed it, silently,
 * which is the failure mode `boq-results.mjs` argues against one layer down. So this recognises
 * the description by the one property every job description has and no page furniture does:
 * **it is a long run of prose**. Navigation is short tokens, a footer is short links, a cookie
 * banner is two sentences. A job description is hundreds of words of continuous sentences, and
 * it is essentially always the largest such run on the page.
 *
 * A change to any class name costs nothing here, because no class name is consulted.
 *
 * ## What it deliberately does NOT do
 *
 * It does not try to be right about WHERE on the page the text was, and it returns null rather
 * than a guess when nothing on the page reads as prose. A caller that gets null must report a
 * failure, not file the posting as having an empty body: those are different facts and
 * conflating them is the defect this whole function exists to end.
 *
 * @param {string} html the page
 * @param {object} opts
 * @param {number} opts.minLine   a line this long or longer counts as prose rather than furniture
 * @param {number} opts.minTotal  a run shorter than this is not a description
 */
export function extractProseBody(html, { minLine = 60, minTotal = 300 } = {}) {
  // Furniture that is prose-shaped and is never the description. Script and style would survive
  // htmlToText as a wall of characters and would win on length every time.
  const stripped = String(html ?? '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<nav\b[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<header\b[\s\S]*?<\/header>/gi, ' ')
    .replace(/<footer\b[\s\S]*?<\/footer>/gi, ' ')
    // Block boundaries become newlines so a run of prose can be told from a run of links.
    .replace(/<\/(p|div|section|article|li|h[1-6]|br|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n');

  const lines = htmlToText(stripped).split('\n').map(l => l.trim());

  // The longest CONTIGUOUS run of prose lines. Contiguous matters: a description is continuous,
  // while a page's long lines are otherwise scattered one at a time between short ones.
  let best = [];
  let run = [];
  for (const line of lines) {
    if (line.length >= minLine) {
      run.push(line);
    } else {
      // A short line inside a description is a heading or a bullet, so one is not a break. Two
      // in a row is the description ending.
      if (run.length && line.length > 0 && line.length < minLine && run.at(-1) !== '') {
        run.push('');
        continue;
      }
      if (run.join(' ').length > best.join(' ').length) best = run;
      run = [];
    }
  }
  if (run.join(' ').length > best.join(' ').length) best = run;

  const text = best.filter(Boolean).join('\n').trim();
  return text.length >= minTotal ? text : null;
}

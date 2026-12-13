/**
 * endpoint-discovery.mjs, stop guessing careers APIs, and read where they are instead.
 *
 * ## Why this exists
 *
 * The first live probe (2026-08-15) resolved **1 of 9** candidate descriptors, and the one
 * that "resolved" turned out to be reading Amazon's global board. Google 404, Apple's token
 * endpoint 404, LinkedIn 404, Microsoft's host did not resolve at all, TikTok 405, Meta 400.
 * Every one of those URLs came from recall.
 *
 * The obvious next move is to guess again with better guesses. That is the move to refuse.
 * Guessing does not converge, and each round costs a runner trip to find out.
 *
 * There is a deterministic source of truth sitting right there: **the careers page itself is
 * a client of the API we want.** Its HTML and its JavaScript bundles necessarily contain the
 * endpoint, because the browser has to know where to send the request. So instead of
 * proposing URLs, we read the page and extract the URLs it actually calls.
 *
 * That is the difference between "I believe Google's API is at /api/v3/search" and "this
 * page's bundle references /api/v3/search/jobs, twice, next to the word `location`".
 *
 * ## What comes out
 *
 * Three kinds of finding, in descending order of how much work they save:
 *
 * 1. **API endpoint candidates**, same-origin (or careers-CDN) paths that look like a job
 *    search, ranked by how strongly the surrounding text suggests it.
 * 2. **Embedded state**, `__NEXT_DATA__`, `__INITIAL_STATE__` and friends. If a page
 *    server-renders its first page of results, those results are readable with no API at
 *    all, which is rung 3 of the access ladder.
 * 3. **JSON-LD `JobPosting`**, the schema.org markup employers publish *for* machines,
 *    which is the most cooperative source available and is frequently present even when the
 *    API is hostile. Google's own job-search indexing runs on it.
 *
 * Every function here is pure and takes markup as a string, so the whole thing is testable
 * offline in a container that cannot reach any employer.
 */

import { htmlToText, jsonLdBlocks, parseJsonLdBody } from './html.mjs';

// Re-exported so the many existing import sites keep working; they LIVE in html.mjs, which is
// the leaf, because microdata.mjs needs them too and this file imports microdata.mjs.
export { jsonLdBlocks, parseJsonLdBody };
import { microdataItems } from './microdata.mjs';
/** Paths that look like they serve jobs rather than telemetry or assets. */
const JOB_PATH_HINTS = [
  'job', 'jobs', 'career', 'careers', 'position', 'posting', 'requisition',
  'vacanc', 'opening', 'role', 'search', 'openings',
];

/** Paths that look like a job search but are certainly not one. */
const PATH_NOISE = [
  'analytics', 'telemetry', 'metrics', 'beacon', 'tracking', 'gtm', 'sentry',
  'consent', 'cookie', 'privacy', 'assets', 'static', 'fonts', 'images', 'sprite',
  'favicon', 'manifest', 'service-worker', 'polyfill', 'chunk.js', 'runtime',
];

/**
 * Pull absolute and root-relative URL literals out of markup or a JS bundle.
 *
 * Deliberately a regex over source text rather than a parser. A minified bundle is not
 * parseable HTML and a real JS parse would be a dependency for no extra recall: the string
 * literal we want is a string literal in every bundler's output.
 */
export function extractUrlLiterals(source) {
  const out = new Set();
  const text = String(source ?? '');
  // Quoted absolute URLs.
  for (const m of text.matchAll(/["'`](https?:\/\/[^"'`\s\\]{6,200})["'`]/g)) out.add(m[1]);
  // Quoted root-relative paths with at least one segment.
  //
  // The character class has to admit `?`, `&` and `=`. Minified bundles almost never contain
  // a bare path: they contain the start of a query being concatenated, as in
  // `fetch("/api/v3/jobs/search?location="+city)`. A class that stopped at `?` matched none
  // of those, which meant the extractor missed precisely the endpoints that take parameters
  //, that is, every search endpoint, which is the only kind we are looking for.
  //
  // The FIRST character has to admit `_` and `~` as well as a letter or digit. It did not,
  // and that alone made every path under `/_/` invisible: Google serves its entire careers
  // application from `/_/scs/.../js/k=boq...`, and Next.js serves its bundles from
  // `/_next/...`. So the extractor could not see the bundles at exactly the employer whose
  // bundles we most needed to read, and reported that as "no endpoints on a 1.4MB page".
  for (const m of text.matchAll(/["'`](\/[a-z0-9_~][a-z0-9\-_/.?&=%,:+*!$@;[\]]{3,180})["'`]/gi)) out.add(m[1]);
  return [...out];
}

/**
 * Score a URL for "is this the job search API?".
 *
 * The score is a heuristic and is reported as such, its job is to put the two or three
 * worth probing at the top of a list a human or a probe run will read, not to be right.
 */
export function scoreEndpoint(url, { context = '' } = {}) {
  const u = String(url).toLowerCase();
  /**
   * Noise is matched against the PATH, never the whole URL.
   *
   * Matching the whole string means the HOSTNAME can zero a perfectly good endpoint, and it
   * did: `https://static.smartrecruiters.com/job-api/public/search/widgets` contains "static"
   * in its host, so every endpoint served from any `static.*` or `assets.*` host scored 0 and
   * vanished. That is a large class of vendor asset hosts, which is exactly where a
   * white-labelled careers widget lives.
   *
   * Falls back to the raw string when the URL will not parse, which keeps the old behaviour
   * for a literal that is not a URL at all.
   */
  let pathForNoise = u;
  try { const p = new URL(u); pathForNoise = `${p.pathname}${p.search}`.toLowerCase(); } catch { /* not a URL */ }
  if (PATH_NOISE.some(n => pathForNoise.includes(n))) return 0;
  let score = 0;
  if (/\/api\/|\/apis\/|\/graphql|\/services\/|\/v\d+\//.test(u)) score += 3;
  for (const h of JOB_PATH_HINTS) {
    if (new RegExp(`(?:^|[/._-])${h}s?(?:[/._-]|$)`).test(u)) { score += 2; break; }
  }
  if (/search|query|list|find/.test(u)) score += 2;
  if (/\.json(\?|$)/.test(u)) score += 2;
  // The surrounding source text is a strong signal: an endpoint literal that sits beside
  // the words `location` and `keyword` is a search call, whatever it is named.
  const ctx = String(context).toLowerCase();
  if (/location|city|region|geo/.test(ctx)) score += 1;
  if (/keyword|query|search|q=/.test(ctx)) score += 1;
  if (/page|offset|limit|start|pgsz/.test(ctx)) score += 1;
  return score;
}

/**
 * Candidate API endpoints referenced by a page or bundle, best first.
 *
 * ## A relative literal belongs to the file it was found in, not to the employer
 *
 * This is the Arista bug, and it invented an endpoint out of nothing. `extractApiCandidates`
 * was called with a THIRD-PARTY bundle's text and the EMPLOYER's origin, so the relative
 * literal `/job-api/public/search/widgets/`, found inside
 * `https://static.smartrecruiters.com/job-widget/1.8.5/script/smart_widget.js`, resolved to
 * `https://www.arista.com/job-api/public/search/widgets/`. That path does not exist on
 * arista.com, which is exactly why it answered 403 "Page not found or access denied!!!".
 *
 * The damage was not the wasted request. `fingerprintPlatform` then read the invented path and
 * recorded Arista as **Phenom**, and two documents plus the ledger have carried that ever
 * since, while the bundle it came from says SmartRecruiters on its face. Two rounds went into
 * fixing a CSRF prelude for a platform this employer does not use.
 *
 * Any employer embedding any vendor widget produces the same phantom. So:
 *
 * - `base` is what a relative literal resolves against, and it must be the URL of the FILE the
 *   literal was read from.
 * - `origin` stays the employer, and is what same-site is judged against.
 * - when a candidate resolves against a base that is not the employer, it is marked
 *   `cross_origin` with `resolved_against`, so the next reader can SEE that the path is the
 *   vendor's rather than the employer's instead of misfiling it as a platform identification.
 *
 * @param {string} source   HTML or JS text
 * @param {string} origin   the EMPLOYER's origin, for the same-site judgement
 * @param {object} [opts]
 * @param {string} [opts.base]  the URL this text was fetched from; relative literals resolve
 *                              against it. Defaults to `origin`, which is correct for the
 *                              employer's own page and wrong for anything else.
 */
export function extractApiCandidates(source, origin, { minScore = 4, base = null } = {}) {
  const text = String(source ?? '');
  const seen = new Map();
  const resolveBase = base ?? origin;
  const baseHost = (() => { try { return new URL(resolveBase).hostname; } catch { return ''; } })();
  const originHost = (() => { try { return new URL(origin).hostname; } catch { return ''; } })();
  for (const raw of extractUrlLiterals(text)) {
    let abs;
    try {
      // Canonicalise to the path alone. The captured literal is usually a half-built query
      // (`...search?location=`), and keeping those would list the same endpoint five times
      // under five partial query strings. The parameters are rediscovered by the probe
      // anyway; what we need from the bundle is WHERE to ask.
      const u = new URL(raw, resolveBase);
      u.search = '';
      u.hash = '';
      abs = u.toString();
    } catch { continue; }
    // Only same-site or careers-ish hosts. A CDN or a third-party marketplace URL found in
    // a bundle is not this employer publishing its own requisitions, and following one would
    // walk straight into the thing rule 7 exists to prevent.
    let host;
    try { host = new URL(abs).hostname; } catch { continue; }
    const registrable = h => h.split('.').slice(-2).join('.');
    const sameSite = registrable(host) === registrable(originHost);
    const careersHost = /careers?|jobs|workday|greenhouse|lever|ashby|smartrecruiters|eightfold/i.test(host);
    if (!sameSite && !careersHost) continue;

    // Context window around the literal, for the co-occurrence signal.
    const idx = text.indexOf(raw);
    const context = idx >= 0 ? text.slice(Math.max(0, idx - 220), idx + 220) : '';
    const score = scoreEndpoint(abs, { context });
    if (score < minScore) continue;
    // A literal that was RELATIVE and resolved against something other than the employer is
    // the vendor's path, not the employer's. Say so on the row: the whole cost of the Arista
    // bug was that this fact was invisible downstream.
    const wasRelative = !/^[a-z][a-z0-9+.-]*:\/\//i.test(raw.trim());
    const crossOrigin = wasRelative && baseHost !== '' && baseHost !== originHost;
    const prev = seen.get(abs);
    if (!prev || prev.score < score) {
      seen.set(abs, {
        url: abs, score, same_site: sameSite, occurrences: (prev?.occurrences ?? 0) + 1,
        ...(crossOrigin ? { cross_origin: true, resolved_against: resolveBase } : {}),
      });
    } else {
      prev.occurrences++;
    }
  }
  return [...seen.values()].sort((a, b) => b.score - a.score || b.occurrences - a.occurrences);
}

/**
 * How many URL literals the source contained at all.
 *
 * Reported alongside the candidates so that "no endpoints found" can be told apart from
 * "nothing was read". Google's careers page came back as 1.4MB with zero candidates on the
 * 2026-08-15 probe, and a bare zero is indistinguishable from a failed fetch, which is the
 * exact silent-absence shape this whole programme exists to remove. A page with 900 URL
 * literals and no job-shaped ones is a finding; a page with none is a different finding.
 */
export function countUrlLiterals(source) {
  return extractUrlLiterals(source).length;
}

/**
 * A sample of the literals themselves, for when the count is suspiciously low.
 *
 * Google's careers page yielded 65 URL literals from 1.39MB on 2026-08-16. That is not a fact
 * about Google, it is this extractor meeting a string shape it does not handle, and a bare
 * count cannot tell the two apart. Twelve real examples can, in one look.
 */
/**
 * DOCUMENT ORDER IS THE WRONG ORDER, and Grammarly is the measurement that says so.
 *
 * The 2026-08-20 probe recorded `url_literals_seen: 139` for Grammarly and then sampled the
 * first twelve. All twelve were `<head>` assets: five font files, four favicons, a social
 * share PNG and the CDN origin. The one question the sample exists to answer, "which board
 * does this page link to", cannot be answered by the top of a `<head>`, because a careers
 * page links its board from the body.
 *
 * So the sample is RANKED, not sliced: an off-site link outranks a same-site one because a
 * board almost always lives on a vendor host, and anything that is plainly an asset sinks.
 * The count beside it is unchanged and still reports the whole population, so "139 seen, 12
 * shown" keeps meaning what it meant.
 */
/**
 * ONE asset vocabulary, because this file briefly had two.
 *
 * `NOT_SCRIPT_EXT` below answers "is this fetchable as a script"; the link walkers answer "is
 * this a page rather than a file". They are the same question about extensions and they were
 * written as two near-copy regexes, differing only in whether `json|xml|txt|pdf|wasm` counted.
 * Adding a format in 2026 would have updated one of them.
 *
 * So: one list, and the difference expressed as what it actually is. A `.json` or `.xml` URL is
 * NOT a script, and it IS a plausible data endpoint, so the script filter must reject it while
 * the link walkers may keep it. That is a real distinction and it now has a name instead of a
 * second regex.
 */
const MEDIA_EXT = 'png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|eot|css|map|mp4|webm';
const DATA_EXT = 'json|xml|txt|pdf|wasm';
const PLAINLY_AN_ASSET = new RegExp(`\\.(${MEDIA_EXT})(\\?|$)`, 'i');
/**
 * Extensions that rule a URL out as a JOBS PAYLOAD, which is not the same set as the ones
 * that rule it out as a script. `json` and `xml` are deliberately absent: they are the two
 * formats a jobs API most commonly answers in.
 */
const NOT_A_JOBS_PAYLOAD = new RegExp(`\\.(${MEDIA_EXT}|txt|pdf|wasm)(\\?|$)`, 'i');

export function countUrlLiteralSample(source, n = 12, pageUrl = '') {
  const literals = extractUrlLiterals(source);
  let ownHost = '';
  try { ownHost = pageUrl ? new URL(pageUrl).host.replace(/^www\./, '') : ''; } catch { /* not a URL */ }

  const rank = u => {
    if (PLAINLY_AN_ASSET.test(u)) return 0;
    const isAbsolute = /^https?:\/\//i.test(u);
    let host = '';
    if (isAbsolute) { try { host = new URL(u).host.replace(/^www\./, ''); } catch { /* ignore */ } }
    const jobShaped = JOB_PATH_HINTS.some(h => u.toLowerCase().includes(h));
    /**
     * JOB-SHAPED DOMINATES OFF-SITE, and the first version had it the other way round.
     *
     * Ranking off-site-but-not-job-shaped (3) above same-site-and-job-shaped (2) meant any
     * page with a dozen third-party script tags pushed the employer's own board link out of a
     * twelve-slot sample. Measured: 13 CDN scripts plus `<a href="/company/careers/jobs">` and
     * the board link ranks fourteenth. `.js` is not a media extension, so those scripts do not
     * sink either.
     *
     * That is Grammarly's exact case reintroduced for the same-site variant: after the redirect
     * its board IS same-site (superhuman.com/company/careers/jobs), and surfacing it is the one
     * thing this sample exists to do.
     *
     * So the two signals are additive rather than ordered: job-shaped is worth more than
     * off-site, because off-site alone describes every analytics vendor on the page.
     */
    let score = 1;
    if (jobShaped) score += 3;
    if (host && ownHost && host !== ownHost) score += 1;
    return score;
  };

  return literals
    .map((u, i) => ({ u, r: rank(u), i }))
    .sort((a, b) => b.r - a.r || a.i - b.i)
    .slice(0, n)
    .map(x => x.u);
}

/**
 * The careers LANDING page is not the job LIST, and reading only the first is a whole class
 * of false "this employer publishes nothing".
 *
 * Measured 2026-08-20, from this repo's own committed probe evidence rather than from a
 * hypothesis. `investigate()` fetches exactly one URL, the registry's `careers_url`. For
 * Grammarly that is `www.grammarly.com/jobs`, which redirects to
 * `superhuman.com/company/careers`: a marketing page whose 220KB `__NEXT_DATA__` contains no
 * array of rows carrying a title with a place or an id, whose JSON-LD count is zero and whose
 * endpoint list is empty. The obvious reading is "client-rendered, nothing to see".
 *
 * The honest reading was already in the same record. `weak_endpoints` carried
 * `https://superhuman.com/company/careers/jobs`, the job list, one hop away, extracted by our
 * own tooling and then never followed. The register's standing conclusion for Grammarly and
 * Navan, "ships `__NEXT_DATA__` on its careers page, so this is a reader to build", rests on a
 * blob that the job-shaped-array diagnostic had ALREADY reported as holding no jobs.
 *
 * This is the same defect the `no-route-tier23` ledger row records one layer up, where rung 3
 * was aimed at the employer's marketing origin instead of the host that serves job pages. Same
 * shape, one level down: aimed at the marketing PAGE instead of the page that lists jobs.
 *
 * Recognition, not a path guess, and nothing here knows any employer:
 *
 * - **same registrable domain only.** An off-site link is a board on a vendor host, and that
 *   is the fingerprinter's job, not this one's.
 * - **it must EXTEND the page we are on, or sit under a job-shaped path.** `/company/careers`
 *   to `/company/careers/jobs` is the strong case: the employer's own information architecture
 *   saying "the list is in here".
 * - **a link back to the page we are already on scores nothing**, which is what keeps a
 *   self-referential canonical or nav link from being followed as if it were new.
 *
 * Returns the single best candidate, or null. One hop, never two: a crawl is exactly what this
 * programme's rule 7 keeps it away from, and a second hop has never been the difference.
 */
const JOB_LIST_SEGMENTS = /^(jobs|openings|opportunities|positions|roles|vacancies|search|open-roles|job-search|all-jobs|current-openings)$/i;

/**
 * Does this discovered endpoint name JOBS, or merely exist?
 *
 * The first version of the one-hop gate suppressed the hop whenever the landing page produced
 * ANY endpoint, and the first live run showed what that costs. Navan's careers page yields
 * `/api/product-packages/select` and `/api/edge/airlines`, which are a travel product's APIs
 * and say nothing whatever about its board, and those two suppressed the hop for navan,
 * linkedin, chegg, moveworks and informatica in one run.
 *
 * `scoreEndpoint` gives three points for `/api/` alone, so a score threshold cannot separate
 * these. The question is not "is this a plausible API" but "does its path name jobs", and that
 * is a different predicate.
 */
/**
 * The vocabulary for THIS question, which is not the vocabulary for ranking.
 *
 * `JOB_PATH_HINTS` exists to RANK candidate endpoints, where a generous list is right: a weak
 * lead costs one poke. This predicate DECIDES whether to spend a request, and there the same
 * generosity is a bug. Two words carry it, measured on the 2026-08-20 15:32 run:
 *
 * - `search` matched three of Glean's four endpoints, because Glean sells enterprise SEARCH.
 *   `/enterprise-search` and `/enterprise-search-software` are product pages and
 *   `embedded-search-latest.min.js` is a bundle. All three read as "we found the jobs API",
 *   and the hop that would have named Glean's board token was suppressed for the third run
 *   running.
 * - `role` is the same shape waiting to happen on any employer that sells access control.
 *
 * So this list names jobs and only jobs. A word that describes what an employer SELLS cannot
 * be in it.
 */
const NAMES_JOBS = [
  'job', 'jobs', 'career', 'careers', 'position', 'positions', 'posting', 'postings',
  'requisition', 'requisitions', 'opening', 'openings', 'vacancy', 'vacancies',
];

export function endpointNamesJobs(e) {
  const url = String(e?.url ?? '');
  /**
   * A TEMPLATE IS NOT AN ANSWER, and Glean is the measurement.
   *
   * Its careers page yields `https://boards-api.greenhouse.io/v1/boards/$%7Bcompany%7D/jobs`,
   * lifted straight out of a bundle where `${company}` is still a variable. The path names
   * jobs, so the first version of this predicate counted it and suppressed the hop, and the
   * one page that would have named Glean's actual board token was never fetched.
   *
   * That URL cannot be requested by anything. An endpoint carrying an unresolved placeholder
   * NAMES the platform in its host (Greenhouse), which is worth a great deal, and gives
   * us no way to read the board, which is precisely the state the hop exists to escape.
   */
  if (/\$?%7B|\$?\{/i.test(url)) return false;
  /**
   * A script is never a jobs API, whatever its filename says. Glean's
   * `embedded-search-latest.min.js` passed the first version of this on the word "search".
   *
   * But this must NOT reuse `NOT_SCRIPT_EXT`, which answers a different question ("is this
   * fetchable as a script") and therefore excludes `json` and `xml`. Those are precisely
   * what a jobs API RETURNS: `/api/jobs.json` read as false while `/api/jobs` read as true,
   * so an employer publishing the same board at a `.json` suffix was graded barren and paid
   * for a wasted extra hop. A `.json` suffix is one of the access methods
   * `40-employer-access-methods.md` lists as never yet tried anywhere in this repo, so the
   * one guard standing between us and trying it should not be a copy-paste.
   */
  if (NOT_A_JOBS_PAYLOAD.test(url) || /\.m?js(\?|$)/i.test(url)) return false;
  let path = url;
  try { const u = new URL(url); path = `${u.pathname}${u.search}`; } catch { /* not a URL */ }
  return NAMES_JOBS.some(h => new RegExp(`(?:^|[/._-])${h}(?:[/._-]|$)`, 'i').test(path));
}

/**
 * When a URL literal still carries a `${...}`, show the source around it.
 *
 * This is the house rule about reporting the SUBJECT'S vocabulary rather than the tool's
 * verdict, applied to the one case where the tool is closest to an answer and stops.
 *
 * Glean, measured across probe runs 70 to 72. Its careers page yields
 * `https://boards-api.greenhouse.io/v1/boards/${company}/jobs`, which proves the PLATFORM from
 * the employer's own page and is the single most valuable thing we have ever learned about an
 * employer that has been dark for weeks. It also cannot be fetched, because `company` is still
 * a variable, and its careers page has no same-site job list to hop to: the board is embedded
 * from Greenhouse, so the list lives off-site where `pickJobListLink` correctly refuses to go.
 *
 * The token is right there in the bundle, a few characters from the placeholder, as whatever
 * `company` is assigned. Reporting "we found a template" is a dead end; reporting the two
 * hundred characters around it is the next step, and it is the difference between this and a
 * session guessing Greenhouse slugs, which is what this repo has paid for five times.
 *
 * Deliberately dumb: a window of raw source, capped, with no attempt to parse JavaScript.
 * A minified bundle is not parseable and the surrounding text is what a person needs to see.
 */
export function placeholderContext(source, url, { window: win = 200, limit = 3 } = {}) {
  const text = String(source ?? '');
  /**
   * Anchor on the PREFIX up to the placeholder, never on the whole URL.
   *
   * By the time a candidate reaches us it has been through `new URL`, which percent-encodes
   * the braces: `${company}` arrives as `$%7Bcompany%7D`. The bundle contains whichever form
   * the author wrote, and reconstructing the exact encoding is a guessing game with several
   * wrong answers (is the `$` inside or outside the encoded run?). The prefix is unambiguous
   * and it is what makes the match: everything before the first placeholder is literal text
   * that appears verbatim in the source.
   */
  const decoded = String(url ?? '').replace(/%7B/gi, '{').replace(/%7D/gi, '}');
  const cut = decoded.search(/\$?\{/);
  const prefix = cut > 0 ? decoded.slice(0, cut).replace(/\$$/, '') : decoded;
  if (prefix.length < 12) return [];   // too short to identify anything
  const out = [];
  let from = 0;
  while (out.length < limit) {
    const i = text.indexOf(prefix, from);
    if (i < 0) break;
    out.push(text.slice(Math.max(0, i - win), Math.min(text.length, i + prefix.length + win)));
    from = i + prefix.length;
  }
  return out;
}

/**
 * What is this identifier assigned? The last mile of the template diagnostic.
 *
 * Glean, run 74. `placeholderContext` did its job and printed the source around the template,
 * and the source reads:
 *
 *     fetch("https://boards-api.greenhouse.io/v1/boards/" + company + "/departments/")
 *
 * Which names the variable and not its value. A 200-character window is the right size for
 * seeing HOW the URL is built and the wrong size for finding where `company` was set, because
 * that can be anywhere in the file. Widening the window is the wrong fix: it returns more text
 * without returning the answer.
 *
 * So: given the identifier, find the string literals assigned to it. Handles the forms a
 * bundler or a hand-written careers page actually emits:
 *
 *     var company = "gleanwork"      let/const/bare assignment
 *     company: "gleanwork"           an object property
 *     company="gleanwork"            minified, no spaces
 *
 * Reports every distinct literal it finds, because a page may set the same name twice and
 * picking one would be a guess. Reports nothing rather than a guess when it finds nothing.
 * This never decides anything: whatever it names goes through probe.yml like every hypothesis.
 */
export function assignmentsOf(source, identifier, { limit = 5 } = {}) {
  const name = String(identifier ?? '').trim();
  // A bare, simple identifier only. `cfg.company` is a property access, so key on the last
  // segment, which is what a search for the assignment has to match anyway.
  const leaf = name.split('.').pop();
  if (!/^[A-Za-z_$][\w$]*$/.test(leaf ?? '')) return [];
  const text = String(source ?? '');
  /**
   * ESCAPED, because `$` is legal in a JavaScript identifier AND is a regex anchor.
   *
   * `leaf` is validated against /^[A-Za-z_$][\w$]*$/, which PERMITS `$`, and was then
   * interpolated raw into three `new RegExp`. So `assignmentsOf(src, '$c')` compiled an anchor
   * and returned [] while the identical source with `company` returned ['gleanwork'].
   * Minified bundles mangle to `$`-bearing names constantly, so this silently failed on exactly
   * the minified sources the Glean diagnostic was written for.
   */
  const esc = leaf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const out = new Set();
  const patterns = [
    // var/let/const/bare assignment, and object-property form, both quote styles.
    new RegExp(`(?:var|let|const)\\s+${esc}\\s*=\\s*["'\`]([^"'\`]{1,80})["'\`]`, 'g'),
    // A preceding dot is ALLOWED here on purpose: we already reduced to the leaf name, so
    // `cfg.company = "gleanwork"` is exactly the form a bundler emits and exactly the one we
    // want. It can match a different object's property of the same name, and that is fine:
    // this reports candidates for a human and a probe to grade, it never decides.
    new RegExp(`(?:^|[^\\w$])${esc}\\s*=\\s*["'\`]([^"'\`]{1,80})["'\`]`, 'g'),
    /**
     * Object-property form. The left guard is `(?:^|[^\w$])`, NOT `\b`.
     *
     * `\b` asserts a word boundary, and a leaf name beginning with `$` (which is what a
     * minified bundle emits, and the exact case this diagnostic was written for) has a
     * non-word character on both sides, so the boundary can never hold. Measured:
     * `assignmentsOf('var $c="gleanwork"', '$c')` returned the value while
     * `assignmentsOf('{$c:"gleanwork"}', '$c')` returned nothing, so the property form was
     * blind to precisely the minified input it exists to read.
     */
    new RegExp(`(?:^|[^\\w$])["'\`]?${esc}["'\`]?\\s*:\\s*["'\`]([^"'\`]{1,80})["'\`]`, 'g'),
  ];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      if (m[1]) out.add(m[1]);
      if (out.size >= limit) return [...out];
    }
  }
  return [...out];
}

/**
 * The identifier a URL template is waiting on, or null.
 *
 * Reads it out of the `${...}` form the URL carries by the time it reaches us, and out of the
 * concatenation form the source may use instead. Both appear on the same page at Glean.
 */
export function placeholderIdentifier(url) {
  const decoded = String(url ?? '').replace(/%7B/gi, '{').replace(/%7D/gi, '}');
  const m = decoded.match(/\$?\{\s*([A-Za-z_$][\w$.]*)\s*\}/);
  return m ? m[1] : null;
}

/**
 * Which query parameter does this page's own search use?
 *
 * The last thing standing between three `manual_search` employers and a usable deep link.
 *
 * `scout.mjs` emits `(search_template ?? careers_url).replace('{q}', ...)`, so a row with no
 * template hands her the SAME undifferentiated link for all seven of her tracks. uber and
 * linkedin are both tier 1, both described by the register as terminal, and both in exactly
 * that state. The fix is one string per employer, and the reason it has not been written is
 * that writing it from recall is forbidden here for good reason: a fabricated deep link is
 * indistinguishable from a real one until she clicks it.
 *
 * So measure it. A careers search page necessarily names its own parameter, in the form it
 * submits, in the inputs inside that form, or in a link it builds. This reads all three and
 * reports them ranked, and it never invents one: an employer whose page names nothing gets an
 * empty list and stays without a template rather than getting a guess.
 *
 * Reports, never decides. Whatever it names is written into a registry row by a human who can
 * click it, which is the same standard every other hypothesis in this repo goes through.
 */
const SEARCH_PARAM_HINTS = /^(q|query|keyword|keywords|search|search_term|searchterm|s|k|text|term|title|job_title|jobtitle)$/i;
const PLACE_PARAM_HINTS = /^(location|locations|loc|city|where|place|region|state|country|geo|lc|l)$/i;

export function searchParamHints(source, pageUrl = '') {
  const text = String(source ?? '');
  const found = new Map();   // param -> { param, kind, seen_in: Set, sample }
  const note = (param, kind, seenIn, sample) => {
    if (!param) return;
    const key = param.toLowerCase();
    const prev = found.get(key);
    if (prev) { prev.seen_in.add(seenIn); if (!prev.sample && sample) prev.sample = sample; return; }
    found.set(key, { param, kind, seen_in: new Set([seenIn]), sample: sample ?? null });
  };

  // 1. Named form controls. `<input name="keywords">` is the page telling us outright.
  /**
   * BOUNDED quantifiers, because the unbounded form is quadratic on adversarial markup.
   *
   * `<(?:input|select)\b[^>]*\bname\s*=...["'][^>]*>` backtracks over every `name=` candidate
   * inside an unterminated tag. Measured on this machine before the bound: 500 repeats 2ms,
   * 1,000 repeats 8ms, 2,000 repeats 28ms, 4,000 repeats 118ms. Doubling the input quadruples
   * the time, which is the signature.
   *
   * That matters because this runs on `page.text` for every investigated employer ON THE
   * RUNNER, and the round budget is only checked BETWEEN employers. One page carrying a large
   * unterminated tag or an inline blob stalls the round and costs the employers at the tail
   * their evidence entirely.
   *
   * 400 characters is far past any real `<input>` and it makes the scan linear.
   */
  for (const m of text.matchAll(/<(?:input|select)\b[^>]{0,400}?\bname\s*=\s*["']([^"']{1,40})["']/gi)) {
    const name = m[1];
    if (SEARCH_PARAM_HINTS.test(name)) note(name, 'search', 'form control', null);
    else if (PLACE_PARAM_HINTS.test(name)) note(name, 'location', 'form control', null);
  }

  // 2. Query strings the page itself builds. A link reading `?keywords=engineer&location=CA`
  // is stronger than a form control, because it shows the parameter carrying a real value.
  let here = null;
  try { here = pageUrl ? new URL(pageUrl) : null; } catch { /* not a URL */ }
  for (const lit of extractUrlLiterals(text)) {
    let u;
    try { u = new URL(lit, here ?? 'https://example.invalid'); } catch { continue; }
    if (!u.search) continue;
    // Same-site only. A vendor widget's parameters are not this employer's.
    if (here && u.host.replace(/^www\./, '') !== here.host.replace(/^www\./, '')) continue;
    for (const [k, v] of u.searchParams) {
      if (SEARCH_PARAM_HINTS.test(k)) note(k, 'search', 'query string', v || null);
      else if (PLACE_PARAM_HINTS.test(k)) note(k, 'location', 'query string', v || null);
    }
  }

  return [...found.values()]
    .map(f => ({ ...f, seen_in: [...f.seen_in] }))
    // A parameter seen carrying a value outranks one seen only as an empty control.
    .sort((a, b) => (b.seen_in.length - a.seen_in.length) || (b.sample ? 1 : 0) - (a.sample ? 1 : 0));
}

/**
 * The individual requisitions linked from a job-list page, counted and sampled.
 *
 * This is the question the first live run left open and it is worth its own instrument.
 * Superhuman's `/company/careers/jobs` came back as 610KB of HTML carrying a 16KB
 * `__NEXT_DATA__` with no job-shaped array, no JSON-LD, no microdata and no endpoints. Every
 * reader in this repo therefore reports nothing, and 610KB of nothing is not a finding, it is
 * this tooling meeting a shape it does not read: a server-rendered list, where the board is
 * in the MARKUP as links rather than in a payload.
 *
 * It matters beyond one employer. Rung 3 enumerates from a sitemap, and `arista`,
 * `westerndigital` and the whole `no-route-tier23` row died on "the host serves no sitemap".
 * A job-list page's own links are the other enumeration source, and nothing here has ever
 * measured whether they are there.
 *
 * Recognition: a same-site link whose path strictly EXTENDS the list page's path. That is the
 * employer's own information architecture saying "this is one of the things on this page", and
 * it needs no per-employer pattern. Reported, never acted on: a count and a sample is a
 * finding someone writes a reader from, and this function does not read anything.
 */
export function requisitionLinks(source, listUrl, { limit = 5 } = {}) {
  let here;
  try { here = new URL(listUrl); } catch { return { count: 0, sample: [], note: 'list URL did not parse' }; }
  const herePath = here.pathname.replace(/\/+$/, '').toLowerCase();
  const hereHost = here.host.replace(/^www\./, '');
  const found = new Set();
  for (const lit of extractUrlLiterals(source)) {
    if (PLAINLY_AN_ASSET.test(lit)) continue;
    let u;
    try { u = new URL(lit, here); } catch { continue; }
    if (u.host.replace(/^www\./, '') !== hereHost) continue;
    const path = u.pathname.replace(/\/+$/, '');
    if (!herePath || !path.toLowerCase().startsWith(`${herePath}/`)) continue;
    /**
     * At least one segment beyond the list, and not a nested LIST page.
     *
     * `rest.length !== 1` was too strict and dropped the dominant requisition shape.
     * `/careers/jobs/R12345/Staff-Engineer` (id plus slug) is one posting, not a nested list,
     * and requiring exactly one segment reported `0 requisition-shaped link(s)` for a page full
     * of them. The intent was always "not a nested list", so test for that directly: a trailing
     * segment that is itself a list word (`/careers/jobs/engineering`) is a category page,
     * anything else is a posting. Two segments deep is the practical ceiling for a requisition.
     */
    const rest = path.slice(herePath.length).split('/').filter(Boolean);
    if (rest.length < 1 || rest.length > 2) continue;
    if (JOB_LIST_SEGMENTS.test(rest[rest.length - 1])) continue;
    /**
     * A TWO-segment tail must carry an ID, or it is a category page.
     *
     * `/careers/jobs/R12345/Staff-Engineer` is one posting: id plus slug, the dominant shape.
     * `/careers/jobs/eng/backend` is a nested category listing. Both are two segments and no
     * word test separates them, so use the thing a requisition always has and a category never
     * does: a digit. That is the same discriminator the universal requisition url_pattern in
     * this repo already relies on.
     */
    if (rest.length === 2 && !rest.some(seg => /\d/.test(seg))) continue;
    found.add(`${u.origin}${path}`);
  }
  return { count: found.size, sample: [...found].slice(0, limit) };
}

export function pickJobListLink(source, pageUrl) {
  let here;
  try { here = new URL(pageUrl); } catch { return null; }
  const herePath = here.pathname.replace(/\/+$/, '').toLowerCase();
  const hereHost = here.host.replace(/^www\./, '');

  const scored = [];
  for (const lit of extractUrlLiterals(source)) {
    if (PLAINLY_AN_ASSET.test(lit)) continue;
    let u;
    try { u = new URL(lit, here); } catch { continue; }
    if (!/^https?:$/.test(u.protocol)) continue;
    if (u.host.replace(/^www\./, '') !== hereHost) continue;   // off-site is the fingerprinter's job
    const path = u.pathname.replace(/\/+$/, '').toLowerCase();
    if (!path || path === herePath) continue;                  // the page we are already on
    const segments = path.split('/').filter(Boolean);
    const last = segments[segments.length - 1] ?? '';
    if (!JOB_LIST_SEGMENTS.test(last)) continue;
    // A link that EXTENDS the careers path is the employer's own IA pointing at its list.
    const extendsHere = herePath && path.startsWith(`${herePath}/`);
    /**
     * Otherwise it has to sit under something CAREER-shaped, and `company`/`about` are not.
     *
     * They were in this list and they are far too broad: `/company/search?q=` is a site-wide
     * search box, and `pickJobListLink` was returning it for an employer whose careers page
     * lives at `/company/careers`. The hop then spends a whole second investigation on a search
     * page AND merges its URL literals into careersEvidenceHaystack, feeding the fingerprinter
     * evidence from a page that has nothing to do with the board. That is the "Arista is Phenom"
     * class of misidentification this file warns about at length.
     *
     * A generic segment only counts when the path ALSO extends the careers page we are on,
     * which `extendsHere` already covers on its own.
     */
    const underCareers = segments.some(s => /^(careers?|jobs?|work|join|openings|opportunities)$/i.test(s));
    if (!extendsHere && !underCareers) continue;
    scored.push({
      url: u.toString(),
      // Extending the current path is the strongest signal available; depth breaks ties
      // toward the more specific page.
      score: (extendsHere ? 4 : 0) + (underCareers ? 2 : 0) + Math.min(segments.length, 3),
    });
  }
  if (!scored.length) return null;
  scored.sort((a, b) => b.score - a.score || a.url.length - b.url.length);
  return scored[0].url;
}

/** Extensions that are certainly not JavaScript. */
/** Media that is not a script, plus data formats that are not scripts either. See MEDIA_EXT. */
export const NOT_SCRIPT_EXT = new RegExp(`\\.(${MEDIA_EXT}|${DATA_EXT})(\\?|$)`, 'i');

/**
 * Is this URL worth fetching as a script bundle?
 *
 * An extension test alone is wrong, and it is the specific bug that stalled Google. Google
 * serves its careers application from `/_/scs/abc-static/_/js/k=boq.careers...`, which has no
 * `.js` anywhere in it. `investigate()` filtered on `/\.js(\?|$)/` and therefore read **zero
 * bundles from a 1.29MB page**, then reported that as a fact about Google rather than as a
 * limit of this tool. Same shape for any site serving hashed extensionless chunks.
 *
 * So: reject what is definitely not script, accept an explicit `.js`/`.mjs`, and otherwise
 * accept a path that sits where bundles live. Over-fetching a stylesheet costs one request
 * inside a byte budget; missing the bundle costs the employer.
 */
export function looksLikeScriptUrl(url) {
  const u = String(url ?? '');
  if (!u) return false;
  if (NOT_SCRIPT_EXT.test(u)) return false;
  /**
   * `.js` FOLLOWED BY A CACHE-BUSTING SUFFIX is still a script.
   *
   * This required `.js` to sit at the very end or immediately before a query string, and that
   * cost ServiceNow. Its careers page loads
   * `https://careers.servicenow.com/phb/app.js.vf63cb142aef0bd4e48d4cf3e667fae5b1e626b3f`,
   * the employer's OWN careers application, and the filter rejected it for having a version
   * hash after the extension. What it accepted instead, on the same page, was Bootstrap,
   * Swiper, a Cloudflare email decoder and 900KB of Adobe analytics: five third-party bundles
   * read, and the two first-party ones that actually contain the board's API skipped.
   *
   * `.js` followed by `.`, `?`, `#`, `/` or end covers the version-suffix and path-suffix
   * conventions. `.json` still fails, because the character after `js` must be one of those.
   */
  if (/\.m?js(?:[.?#/]|$)/i.test(u)) return true;
  let path;
  try { path = new URL(u, 'https://placeholder.invalid').pathname; } catch { return false; }
  return /(^|\/)(js|javascript|scripts?|bundles?|static|assets|_next|_nuxt|chunks?|dist|build)(\/|$)/i.test(path);
}

/**
 * Script sources a page loads, absolutised. Bundles are where the endpoint usually lives.
 *
 * Three ways a page can name a bundle, and until 2026-08-16 this read only the first:
 *
 * 1. `<script src=...>`, including the **unquoted** form an HTML minifier emits.
 * 2. `<link rel="preload|modulepreload|prefetch" as="script" href=...>`. A page that
 *    preloads a bundle and then injects it from JavaScript names it nowhere else in the
 *    markup, so skipping `<link>` loses the URL entirely.
 * 3. A URL literal inside an **inline** script. This is the loader pattern (the page
 *    builds its own `<script>` element at runtime), and it is what Google's boq framework
 *    does. There is no `src=` attribute to find, which is why discovery read zero bundles.
 *
 * Returned in that order, because it is also the order of confidence, and the caller caps
 * how many it will actually fetch.
 */
export function extractScriptSources(html, origin) {
  const text = String(html ?? '');
  const out = [];
  const push = raw => {
    if (raw == null) return;
    const v = String(raw).trim().replace(/&amp;/gi, '&');
    if (!v || /^(data|javascript|blob|mailto):/i.test(v)) return;
    try { out.push(new URL(v, origin).toString()); } catch { /* not a URL we can follow */ }
  };
  const attr = (tag, name) => {
    const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i'));
    return m ? (m[1] ?? m[2] ?? m[3] ?? '') : '';
  };

  // 1. <script src=...>
  for (const m of text.matchAll(/<script\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
    push(m[1] ?? m[2] ?? m[3]);
  }

  // 2. <link rel=preload/modulepreload/prefetch as=script href=...>
  for (const m of text.matchAll(/<link\b[^>]*>/gi)) {
    const rel = attr(m[0], 'rel').toLowerCase();
    if (!/(^|\s)(modulepreload|preload|prefetch)(\s|$)/.test(rel)) continue;
    const href = attr(m[0], 'href');
    if (rel === 'modulepreload' || attr(m[0], 'as').toLowerCase() === 'script' || /\.m?js(\?|$)/i.test(href)) push(href);
  }

  // 3. Bundle URLs named only inside an inline script (the loader pattern).
  for (const m of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1] ?? '';
    if (/\bsrc\s*=/i.test(attrs)) continue;                                   // handled above
    if (/type\s*=\s*["']?application\/(ld\+)?json/i.test(attrs)) continue;    // data, not code
    for (const lit of extractUrlLiterals(m[2])) if (looksLikeScriptUrl(lit)) push(lit);
  }

  return [...new Set(out)];
}

/**
 * The inverse of findJobShapedArrays, for a page that carries ONE posting rather than a list: a requisition page whose
 * Next.js state holds the posting as an object (Rippling, 2026-10-25: 207 KB, no ld+json, a __NEXT_DATA__ blob). An object counts
 * when it has a title-like string AND a long text field, which separates the posting from navigation and branding objects.
 * Reports the path, the field names and the length of each long text, never the text itself, so the next session can write the
 * mapping from what the page actually holds (gate 2) instead of guessing it.
 */
export function findPostingShapedObjects(parsed, { maxDepth = 10, limit = 8, minText = 300 } = {}) {
  const TITLE_KEYS = /^(title|name|jobtitle|job_title|position|positionname|role|heading)$/i;
  const out = [];
  const walk = (node, path, depth) => {
    if (depth > maxDepth || node === null || typeof node !== 'object' || out.length >= limit) return;
    if (!Array.isArray(node)) {
      const keys = Object.keys(node);
      const titleKey = keys.find(k => TITLE_KEYS.test(k) && typeof node[k] === 'string' && node[k].trim());
      const longText = keys.filter(k => typeof node[k] === 'string' && node[k].length >= minText);
      const nested = keys.filter(k => node[k] && typeof node[k] === 'object' && !Array.isArray(node[k])
        && Object.values(node[k]).some(v => typeof v === 'string' && v.length >= minText));
      if (titleKey && (longText.length || nested.length)) {
        out.push({
          path: path || '(root)', title_field: titleKey, title: String(node[titleKey]).slice(0, 80), fields: keys.slice(0, 30),
          long_text: Object.fromEntries(longText.map(k => [k, node[k].length])),
          nested_text: Object.fromEntries(nested.map(k => [k, Object.fromEntries(Object.entries(node[k]).filter(([, v]) => typeof v === 'string' && v.length >= minText).map(([kk, v]) => [kk, v.length]))])),
        });
        return;
      }
    }
    for (const [k, v] of Object.entries(node)) { if (k === '_nextI18Next') continue; walk(v, path ? `${path}.${k}` : k, depth + 1); }
  };
  walk(parsed, '', 0);
  const size = o => Math.max(0, ...Object.values(o.long_text), ...Object.values(o.nested_text).flatMap(x => Object.values(x)));
  return out.sort((a, b) => size(b) - size(a));
}

/**
 * Where in a parsed state blob do the JOBS live?
 *
 * `extractEmbeddedState` reports a blob's top-level keys, and for a Next.js page those are always
 * the framework's own scaffolding: props, page, query, buildId, isFallback. Measured on the
 * 2026-08-19 probe, Grammarly ships a 220KB `__NEXT_DATA__` and Navan a 125KB one, and both
 * reported exactly that list. It is true and it is one level too shallow to act on: it says the
 * data is on the page and not whether the jobs are in it, and those want different next steps.
 *
 * This is the house rule about reporting the SUBJECT's vocabulary rather than the tool's verdict.
 * "There is a 220KB Next.js payload" is a dead end. "The jobs are at props.pageProps.jobs, 47 of
 * them, carrying these field names, and here are three titles" is a descriptor someone can write.
 *
 * RECOGNITION, not a path guess. It walks the blob for arrays of objects that look like postings:
 * a title-ish string field on most members, and a second field that either reads as a place or is
 * named like one. Nothing here knows about any particular employer or framework, which is the
 * point, `__NUXT__` and Angular TransferState reduce to the same parsed object.
 *
 * Reports candidates ranked by size and never decides. A descriptor written from this still goes
 * through probe.yml like everything else.
 */
export function findJobShapedArrays(parsed, { maxDepth = 8, minMembers = 3, limit = 5 } = {}) {
  const TITLE_KEYS = /^(title|name|jobtitle|job_title|position|positionname|role|heading)$/i;
  const PLACE_KEYS = /^(location|locations|city|office|place|region|worklocation|primarylocation|locationstext|locationname)$/i;
  const ID_KEYS = /^(id|jobid|job_id|requisitionid|ats_id|slug|externalpath|absolute_url|url|applyurl)$/i;
  const out = [];

  const walk = (node, path, depth) => {
    if (depth > maxDepth || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      const objects = node.filter(x => x && typeof x === 'object' && !Array.isArray(x));
      if (objects.length >= minMembers) {
        const withTitle = objects.filter(o => Object.keys(o).some(k => TITLE_KEYS.test(k) && typeof o[k] === 'string' && o[k].trim()));
        const withPlace = objects.filter(o => Object.keys(o).some(k => PLACE_KEYS.test(k)));
        const withId = objects.filter(o => Object.keys(o).some(k => ID_KEYS.test(k)));
        // A title on most members is the necessary signal; a place or an id is the corroboration
        // that separates a posting list from, say, a navigation menu, which also has titles.
        if (withTitle.length / objects.length >= 0.6 && (withPlace.length || withId.length)) {
          const first = objects[0];
          const titleKey = Object.keys(first).find(k => TITLE_KEYS.test(k));
          out.push({
            path: path || '(root)',
            members: objects.length,
            fields: Object.keys(first).slice(0, 20),
            title_field: titleKey ?? null,
            place_field: Object.keys(first).find(k => PLACE_KEYS.test(k)) ?? null,
            id_field: Object.keys(first).find(k => ID_KEYS.test(k)) ?? null,
            sample: objects.slice(0, 3).map(o => String(o[titleKey] ?? '').slice(0, 80)),
          });
        }
      }
      // Still walk in: a wrapper array can hold the real list one level down.
      node.slice(0, 50).forEach((v, i) => walk(v, `${path}[${i}]`, depth + 1));
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      walk(v, path ? `${path}.${k}` : k, depth + 1);
    }
  };

  walk(parsed, '', 0);
  // Largest first: a 47-member array is the board and a 3-member one is probably related-jobs.
  return out.sort((a, b) => b.members - a.members).slice(0, limit);
}

/**
 * Server-rendered state blobs. If the page ships its first page of results inline, the data
 * is already ours without any API, rung 3 of the access ladder.
 */
export function extractEmbeddedState(html) {
  const found = [];
  const patterns = [
    [/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i, '__NEXT_DATA__'],
    [/window\.__INITIAL_STATE__\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/i, '__INITIAL_STATE__'],
    [/window\.__APOLLO_STATE__\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/i, '__APOLLO_STATE__'],
    [/window\.__PRELOADED_STATE__\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/i, '__PRELOADED_STATE__'],
  ];
  for (const [re, name] of patterns) {
    const m = String(html ?? '').match(re);
    if (!m) continue;
    try {
      const parsed = JSON.parse(m[1]);
      // The top-level keys of a Next.js blob are always the framework's scaffolding, so they say
      // the data is on the page and not whether the JOBS are in it. See findJobShapedArrays.
      const jobArrays = findJobShapedArrays(parsed);
      const postingObjects = jobArrays.length ? [] : findPostingShapedObjects(parsed);
      found.push({
        name, bytes: m[1].length, keys: Object.keys(parsed).slice(0, 10),
        ...(jobArrays.length ? { job_shaped_arrays: jobArrays } : {}),
        ...(postingObjects.length ? { posting_shaped_objects: postingObjects } : {}),
      });
    } catch {
      // Present but not cleanly parseable is still worth reporting: it means the data is
      // there and wants a slightly different extraction, which is a very different problem
      // from "this page renders entirely client-side".
      found.push({ name, bytes: m[1].length, keys: null, note: 'present but did not parse as JSON' });
    }
  }

  // Google's boq framework does not ship one state blob. It ships a sequence of
  // `AF_initDataCallback({key:'ds:3', ..., data:[...]})` calls, which is a JavaScript object
  // literal and will never parse as JSON. The pattern list above therefore saw nothing, and
  // "no embedded state" on Google's careers page read as "client-rendered, rung 3 is closed"
  // when the honest finding is "the data is on the page in a shape we have not read yet".
  // Those are different problems and only one of them is Google's.
  const af = [...String(html ?? '').matchAll(/AF_initDataCallback\(\s*\{\s*key:\s*['"]([^'"]+)['"]/g)];
  if (af.length) {
    found.push({
      name: 'AF_initDataCallback',
      bytes: null,
      keys: af.map(m => m[1]).slice(0, 12),
      note: `${af.length} Google boq data block(s): a JS object literal, not JSON, so it needs its own extraction`,
    });
  }
  return found;
}

/**
 * schema.org JobPosting objects embedded as JSON-LD.
 *
 * This is the most cooperative source an employer can publish: markup whose entire purpose
 * is to be read by machines, which is why Google's own job indexing consumes it. When an
 * employer ships it, an API we cannot find stops mattering.
 *
 * ── 2026-08-18: this used to drop the description, and that was a live defect ──────────
 *
 * The returned object carried title, identifier, datePosted, locations and url and nothing
 * else, while `jsonld-feed.mjs` → `toJob` reads `posting.description ?? ''`. So every
 * requisition minted through the JSON-LD rung arrived with an EMPTY BODY: scored on its title
 * alone, reported unstructured by `jd.mjs`, and rendered as a tailoring brief with no
 * requirements on it. Nothing had been hurt yet only because the committed corpus happened to
 * contain no jsonld-sourced postings (greenhouse 33, workday 67, httpjson 14, ashby 4,
 * eightfold 1, jsonld 0), so this was a trap armed and waiting rather than a bug being felt.
 *
 * It was found while building link intake, where JSON-LD is the FIRST rung and this would have
 * been the normal path rather than an unused one. See docs/16 CDR-1. The fix is additive: the
 * fields below simply start arriving, and `toJob` needed no edit at all.
 *
 * `description` is passed through `htmlToText` here rather than at the call site because the
 * schema.org field is documented as HTML and every consumer of this wants text.
 */
/**
 * Place strings out of a schema.org `jobLocation`, whatever shape the employer used.
 *
 * schema.org lets `addressCountry`, `addressRegion` and `addressLocality` each be a plain
 * string OR an object (`{"@type": "Country", "name": "AU"}`), and the reader joined the three
 * values directly. When any of them was an object it stringified, so Lam Research's board came
 * back as `"Bunyip North, VIC,AU, [object Object]"` and `"[object Object]"`.
 *
 * That is not cosmetic. `[object Object]` reaches classifyLocation, which cannot recognise it,
 * so the role classifies `ambiguous` and every one of Lam Research's 21 title-passing roles
 * failed the commute box. A corrupted location silently costs exactly as much as a missing one.
 *
 * `address` may itself be an array, and a PostalAddress may carry only a `name`, so both are
 * handled rather than assumed away.
 */
export function jobPostingLocations(jobLocation) {
  const textOf = v => {
    if (v == null) return null;
    if (typeof v === 'string') return v.trim() || null;
    if (typeof v === 'number') return String(v);
    if (typeof v === 'object') {
      // The conventional carriers, in decreasing specificity.
      return textOf(v.name) ?? textOf(v.addressLocality) ?? textOf(v.alternateName) ?? null;
    }
    return null;
  };
  const out = [];
  for (const entry of (Array.isArray(jobLocation) ? jobLocation : [jobLocation]).filter(Boolean)) {
    const addresses = entry.address != null
      ? (Array.isArray(entry.address) ? entry.address : [entry.address])
      : [entry];
    for (const a of addresses) {
      if (typeof a === 'string') { if (a.trim()) out.push(a.trim()); continue; }
      if (!a || typeof a !== 'object') continue;
      const parts = [a.addressLocality, a.addressRegion, a.addressCountry].map(textOf).filter(Boolean);
      // Fall back to the entry's own name when the address carries no components at all, which
      // is how a bare `{"@type": "Place", "name": "Fremont, CA"}` is published.
      const joined = parts.length ? parts.join(', ') : textOf(a);
      if (joined) out.push(joined);
    }
  }
  return out;
}

export function extractJsonLdJobs(html) {
  const jobs = [];
  for (const body of jsonLdBlocks(html)) {
    const parsed = parseJsonLdBody(body);
    if (parsed) collectJobPostings(parsed, jobs);
  }
  return jobs;
}

/**
 * The same JobPosting reading, applied to schema.org MICRODATA instead of a JSON-LD script.
 *
 * `microdataItems` returns JSON-LD-shaped objects on purpose, so this is a two-line function
 * rather than a second field mapping that can drift from the first one. ServiceNow is why it
 * exists: 58KB of server-rendered requisition page, zero `application/ld+json` blocks, and
 * `JobPosting` in the markup as an `itemtype` attribute.
 */
export function extractMicrodataJobs(html) {
  const jobs = [];
  for (const item of microdataItems(html)) collectJobPostings(item, jobs);
  return jobs;
}

/** Walk any schema.org-shaped tree and push every JobPosting it carries. */
/**
 * The text of a JobPosting: `description` PLUS the schema.org fields that carry the rest of it.
 *
 * schema.org's JobPosting has separate `responsibilities`, `qualifications`, `skills`, `experienceRequirements`
 * and `educationRequirements` properties, and an employer may put the opening paragraph in `description` and the
 * rest in those. Meta does: its description is 500 to 700 characters while the same script block is about 5,000
 * (public scout 40118037436, 2026-10-24: `scripts_mentioning` listed the ld+json block with two mentions of the
 * headings, `structured_body_chars` 578). Reading only `description` scored every Meta role without its
 * qualifications or years. A field whose text is already inside the description is not repeated.
 */
export function jobPostingBody(node) {
  const text = v => {
    if (v == null) return '';
    if (typeof v === 'string') return htmlToText(v);
    if (Array.isArray(v)) return v.map(text).filter(Boolean).join('\n');
    if (typeof v === 'object') {
      const bits = [v.name, v.description, v.credentialCategory, v.monthsOfExperience != null ? `${v.monthsOfExperience} months of experience` : ''];
      return bits.map(x => (x == null ? '' : htmlToText(String(x)))).filter(Boolean).join(' ');
    }
    return htmlToText(String(v));
  };
  const base = node.description ? htmlToText(String(node.description)) : '';
  const parts = [base];
  for (const [key, label] of [['responsibilities', 'Responsibilities'], ['qualifications', 'Qualifications'], ['skills', 'Skills'],
    ['experienceRequirements', 'Experience'], ['educationRequirements', 'Education']]) {
    const t = text(node[key]).trim();
    if (t && !base.includes(t)) parts.push(`${label}:\n${t}`);
  }
  const out = parts.filter(Boolean).join('\n\n');
  return out || null;
}

function collectJobPostings(parsed, jobs) {
  {
    const walk = node => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      const type = node['@type'];
      const types = Array.isArray(type) ? type : [type];
      if (types.includes('JobPosting')) {
        const locs = jobPostingLocations(node.jobLocation);
        jobs.push({
          title: node.title ?? null,
          identifier: typeof node.identifier === 'object' ? node.identifier?.value ?? null : node.identifier ?? null,
          datePosted: node.datePosted ?? null,
          locations: locs,
          url: node.url ?? null,
          // Everything below was missing until 2026-08-18. `description` is the one that
          // mattered: it is the whole input to jd.mjs, to the body half of the score, and to
          // the tailoring brief, and `jsonld-feed.mjs` was reading it and getting undefined.
          description: jobPostingBody(node),
          company: typeof node.hiringOrganization === 'object'
            ? node.hiringOrganization?.name ?? null
            : node.hiringOrganization ?? null,
          employmentType: Array.isArray(node.employmentType)
            ? node.employmentType.join(', ')
            : node.employmentType ?? null,
          validThrough: node.validThrough ?? null,
        });
      }
      // A page usually wraps postings in an ItemList or @graph.
      for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v);
    };
    walk(parsed);
  }
  return jobs;
}

/**
 * A single posting out of a Next.js `__NEXT_DATA__` blob, at a path the descriptor declares (`page_format: 'next_data_job_post'`,
 * `post_path`). Rippling (observed 2026-10-26, probe of ats.rippling.com/aerospike-inc): no ld+json in the HTML, but the blob holds
 * `props.pageProps.apiData.jobPost` with {uuid, name, description:{company, role}, workLocations, createdOn, url, companyName, jsonLd}.
 *
 * The blob's own `jsonLd` field, when it holds a JobPosting, goes through the SAME collector as a page's ld+json (one definition of
 * reading a JobPosting). Otherwise the fields are mapped directly: description is every string under `description`, run through
 * the same HTML-to-text, and a location is a string or the joined string parts of an object. A page whose path is missing yields [].
 */
export function extractNextDataJobPost(html, postPath) {
  const m = String(html ?? '').match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m || !postPath) return [];
  let data;
  try { data = JSON.parse(m[1]); } catch { return []; }
  const node = String(postPath).split('.').reduce((o, k) => (o == null ? undefined : o[k]), data);
  if (!node || typeof node !== 'object') return [];
  let ld = node.jsonLd;
  if (typeof ld === 'string') { try { ld = JSON.parse(ld); } catch { ld = null; } }
  if (ld && typeof ld === 'object') {
    const jobs = [];
    collectJobPostings(ld, jobs);
    if (jobs.length && jobs[0].title) return jobs;
  }
  const texts = v => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(texts) : []);
  const place = l => (typeof l === 'string' ? l : l && typeof l === 'object' ? Object.values(l).filter(x => typeof x === 'string' && x).join(', ') : '');
  const title = node.name ?? node.title ?? null;
  if (!title) return [];
  const locs = (Array.isArray(node.workLocations) ? node.workLocations : node.workLocations ? [node.workLocations] : []).map(place).filter(Boolean);
  return [{
    title,
    identifier: node.uuid ?? node.id ?? null,
    datePosted: node.createdOn ?? null,
    locations: locs,
    url: node.url ?? null,
    description: texts(node.description).map(htmlToText).filter(Boolean).join('\n\n'),
    company: node.companyName ?? null,
    employmentType: node.employmentType?.label ?? (typeof node.employmentType === 'string' ? node.employmentType : null),
    validThrough: null,
  }];
}

/**
 * Sitemap URLs a robots.txt advertises. The last rung before giving up: an employer that
 * lists every requisition URL in a sitemap has told us how to enumerate the board, even if
 * every API we tried was a dead end.
 */
export function extractSitemaps(robotsBody) {
  return [...String(robotsBody ?? '').matchAll(/^\s*sitemap:\s*(\S+)/gim)].map(m => m[1]);
}

/**
 * Google boq server-rendered data: `AF_initDataCallback({key:'ds:1', ..., data:[...]})`.
 *
 * ## Why this is the Google data path
 *
 * Measured 2026-08-16, corrected 2026-08-18:
 *
 * - Rung 1, no ATS.
 * - Rung 2, no JSON API found. **This line used to claim the route was shut permanently because
 *   the careers bundle is served from `www.gstatic.com` whose robots.txt declines it. That was
 *   wrong**: it conflates the host serving the JS bundle with the host serving the data, and our
 *   own probe evidence records `/about/careers/applications/` on `www.google.com` as
 *   `robots: allowed`. The data is server-rendered into the results page HTML.
 * - Rung 2.5, the results page carries a whole page of jobs plus a total in one blob. This is
 *   the listing surface; see `lib/boq-results.mjs`.
 * - Rung 3 via JSON-LD, no ld+json in 1.29MB. Confirmed on three separate requisitions.
 * - Rung 4, the sitemap works and enumerates **3,605 requisitions**, which is the right answer
 *   to the wrong question: one request per requisition is what made Google publish nothing.
 *
 * Both surfaces use this same extractor. It is the blob format that is Google-specific, not the
 * page: a results page and a requisition page both carry `AF_initDataCallback`.
 *
 * ## Why the wrapper cannot be JSON.parsed but the payload usually can
 *
 * The call is a JavaScript object literal: unquoted keys, single-quoted strings. The `data:`
 * VALUE, though, is a nested array of arrays, strings, numbers and nulls, which is valid JSON
 * in almost every case. So: balance-scan from the `[` after `data:` to its matching bracket,
 * and parse that. A blob that does not parse is reported as present-but-unparsed rather than
 * dropped, because "there is data here we cannot read" and "there is no data here" are the two
 * findings this whole programme exists to keep apart.
 */
export function extractAfInitData(html) {
  const s = String(html ?? '');
  const out = [];
  const re = /AF_initDataCallback\(\s*\{/g;
  let m;
  while ((m = re.exec(s))) {
    const keyMatch = s.slice(m.index, m.index + 400).match(/key:\s*['"]([^'"]+)['"]/);
    const dataAt = s.indexOf('data:', m.index);
    if (dataAt < 0) continue;
    const open = s.indexOf('[', dataAt);
    if (open < 0) continue;
    // Balance-scan, respecting string literals and escapes. A naive bracket count breaks on
    // the first job description containing a "]", which is to say almost immediately.
    let depth = 0, i = open, inStr = false, quote = '', esc = false;
    for (; i < s.length; i++) {
      const ch = s[i];
      if (esc) { esc = false; continue; }
      if (inStr) {
        if (ch === '\\') esc = true;
        else if (ch === quote) inStr = false;
        continue;
      }
      if (ch === '"' || ch === "'") { inStr = true; quote = ch; continue; }
      if (ch === '[') depth++;
      else if (ch === ']') { depth--; if (depth === 0) { i++; break; } }
    }
    const raw = s.slice(open, i);
    // `raw` (the pre-parse text) is kept alongside `data` (the parsed value), not only on parse
    // failure. `data` alone cannot answer "does this blob mention this id", because a requisition
    // id over Number.MAX_SAFE_INTEGER loses precision through JSON.parse, and JSON.stringify never
    // requotes a bare JSON number back into the quoted form a caller might search for. The raw
    // text is the one representation that still contains the id exactly as Google wrote it.
    const entry = { key: keyMatch?.[1] ?? null, bytes: raw.length, raw };
    try { entry.data = JSON.parse(raw); } catch { entry.parsed = false; entry.sample = raw.slice(0, 200); }
    out.push(entry);
    re.lastIndex = i;
  }
  return out;
}

/**
 * A shape report for a parsed boq blob: how deep, how many strings, and the longest ones.
 *
 * Deliberately a REPORT and not a field mapping. Google's blob is positional, and guessing
 * which index is the description would be the same recall-not-evidence mistake that cost this
 * programme three probe rounds on Apple. The longest strings and their paths are what a
 * mapping gets written FROM, on the next round, with the evidence in hand.
 */
export function describeAfInitData(entry, { topN = 5 } = {}) {
  if (!entry?.data) return { key: entry?.key ?? null, parsed: false, bytes: entry?.bytes ?? 0 };
  const strings = [];
  let maxDepth = 0;
  const walk = (node, path, depth) => {
    maxDepth = Math.max(maxDepth, depth);
    if (typeof node === 'string') { strings.push({ path, length: node.length, head: node.slice(0, 120) }); return; }
    if (Array.isArray(node)) node.forEach((v, i) => walk(v, `${path}[${i}]`, depth + 1));
  };
  walk(entry.data, '', 0);
  strings.sort((a, b) => b.length - a.length);
  // A SMALL blob gets dumped whole, because a small blob is the requisition itself and its
  // complete string inventory IS the field mapping.
  //
  // Measured on Google, 2026-08-16: `ds:0` is 5.6KB with 17 to 23 strings and holds the one
  // posting the page is about, at stable positions across samples ([0][10][1] description,
  // [0][4][1] minimum qualifications, [0][3][1] responsibilities). `ds:1` is 120KB with 416
  // strings and is the related-jobs carousel. Reporting only the three longest gave the big
  // fields and hid the small ones (title, location, id), which are exactly the ones a mapping
  // cannot be written without. Twenty short heads cost nothing and finish the trail.
  const smallBlob = strings.length <= 60;
  return {
    key: entry.key, parsed: true, bytes: entry.bytes,
    max_depth: maxDepth,
    string_count: strings.length,
    longest_strings: strings.slice(0, topN),
    ...(smallBlob
      ? { all_strings: strings.map(t => ({ path: t.path, length: t.length, head: t.head.slice(0, 60) })) }
      : {}),
  };
}

/**
 * Does this investigation of a careers page NAME A BOARD?
 *
 * One predicate, deliberately, because the repo has now been bitten twice by two different
 * answers to the same question living in two places.
 *
 * 1. The one-hop follow used `!findings.endpoints.length` and navan's travel APIs
 *    (/api/product-packages/select, /api/edge/airlines) counted as having found jobs, which
 *    suppressed the hop for five employers. Fixed on 2026-08-20 with endpointNamesJobs().
 * 2. investigateAny() then used a SECOND, weaker test of its own, `r.endpoints?.length`, to
 *    decide whether a careers URL was fruitful enough to stop trying alternatives. Measured on
 *    chegg, probe run 2026-08-23T22:36Z: its careers page names no board at all (0 requisition
 *    links, 0 JSON-LD) and its two discovered endpoints are a podcast search and a newsroom
 *    search. Both counted, so the row's second URL (the Workday host root, which redirects to
 *    its own site segment and would answer chegg's HTTP 422) was never requested. The barren
 *    fall-through shipped for exactly this employer and could not fire for it.
 *
 * `requisition_links` is the one signal the two callers disagree about, and that disagreement
 * is deliberate rather than an oversight: the hop gate must NOT count it, because the link it
 * would count is the very link the hop is about to follow (navan, 2026-08-20). So it is a flag
 * and not a difference in the predicate.
 */
export function namesABoard(findings, { countRequisitionLinks = true } = {}) {
  if (!findings) return false;
  const pokedDead = new Set((findings.probed_candidates ?? [])
    .filter(p => Number.isFinite(p.status) && p.status >= 400)
    .map(p => p.url));
  const liveJobsEndpoint = (findings.endpoints ?? [])
    .some(e => endpointNamesJobs(e) && !pokedDead.has(e.url));
  return !!(findings.ats_hit || findings.platform_hit || findings.merge_signal
    || findings.jsonld_count || findings.microdata_count
    || liveJobsEndpoint
    || (findings.embedded_state ?? []).some(s => s.job_shaped_arrays?.length)
    || (countRequisitionLinks && findings.requisition_links?.count));
}

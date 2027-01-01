/**
 * httpjson.mjs, one declarative adapter for an employer's OWN careers API.
 *
 * ## Why this exists
 *
 * Twelve employers sat in the registry as `ats: "manual_search"`, eight of them tier 1:
 * Google, Apple, Meta, Microsoft, Amazon, LinkedIn, TikTok, Uber. They produced a clickable
 * search link in the digest and **nothing else**, no row in jobs.json, no score, no pick
 * code, no first-seen date, so nothing could ever tell her a Google role appeared this
 * morning. TECH-DEBT justified it as *"employers that will never expose a feed"*.
 *
 * That is not true, and it was the load-bearing excuse under most of the coverage gap.
 * Every one of these companies serves a JavaScript careers site, and every JavaScript
 * careers site is a client of a JSON API on its own origin. There is nothing to scrape: the
 * page fetches JSON, we fetch the same JSON, unauthenticated, at a fraction of the volume of
 * one person browsing. It is also BETTER data than a job-board mirror would give, because it
 * is the employer's own upstream: no repost lag, no duplicate rows, and a real apply URL.
 *
 * ## Why declarative rather than eight adapters
 *
 * These APIs are the same shape in different clothes: a request with query and pagination
 * parameters, and a response with an array of postings at some path. Written as eight
 * bespoke adapters that is eight places to hold a subtly different pagination bug. Written
 * as a descriptor, adding Microsoft is a **data change reviewed as data**, the pagination
 * and stop conditions are debugged once, and the whole thing stays exercisable from
 * fixtures with no network.
 *
 * ## What is deliberately NOT trusted here
 *
 * Nothing in this file believes a descriptor is correct. `probe.mjs` verifies each one on a
 * runner and writes evidence to `data/probes/` before it is allowed near a scout run. This
 * adapter's job is to be honest about what it got, and to refuse to page blindly.
 */

import { robotsGate, robotsDeclined } from './net-client.mjs';
import { parsePostedAt } from './posted.mjs';
import { htmlToText } from './html.mjs';
import { newTermLedger, employerBudget } from './term-accounting.mjs';

/** Resolve `a.b.0.c` against an object. Returns undefined rather than throwing. */
export function resolvePath(obj, path) {
  if (!path) return undefined;
  return String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

/**
 * First path that resolves to something non-empty.
 * Careers APIs are inconsistent about where a location lives even between two responses
 * from the same endpoint, so a mapping may name several candidates in priority order.
 */
/**
 * An empty ARRAY is not a value, and neither is an empty object.
 *
 * This is the `firstValue` bug (Apple's `city: ""`) one level up, and it was reintroduced by
 * this very campaign. `firstOf` fell through on undefined, null and '' but not on `[]`, so a
 * descriptor declaring `location: ['properties.locations', 'properties.primaryLocation']`
 * against a row whose `locations` is `[]` returned the empty array and NEVER REACHED the
 * fallback that holds "San Jose, CA".
 *
 * The role then classifies `ambiguous` rather than in box, is not gated in, and ranks below
 * confirmed in-box roles. Live exposure on apple, amazon and tiktok, all of which map location
 * through a fallback list. The probe cannot catch it either: `with_location` counts by length
 * and reports 0, but `essentialsOk` does not include location, so the verdict can still be ok.
 */
export function isPresent(v) {
  if (v === undefined || v === null || v === '') return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v).length > 0;
  return true;
}

/**
 * The row array a descriptor's `map.root` names, tolerating several shapes.
 *
 * `root` was the one mapping field that could not express an alternative, while every other
 * field has taken a list of candidate paths since the Apple round. That gap cost a measured
 * round: Eightfold serves TWO routes and they nest differently, `positions` on
 * `/api/apply/v2/jobs` and `data.positions` on `/api/pcsx/search`. The 2026-08-18 probe got
 * HTTP 200 from the pcsx route on SIX employers, including Microsoft, which had been carried as
 * unreachable for days, and reported every one of them as `wrong_root`. The route was open the
 * whole time and the descriptor was reading one level too shallow.
 *
 * An ARRAY is what makes a candidate the root, not merely a present value: a route that answers
 * `{data: {...}}` with an object at the named path has not given us rows, and treating that as
 * the root would map zero postings and call it a shape change.
 */
export function resolveRoot(data, root) {
  for (const path of (Array.isArray(root) ? root : [root])) {
    const v = resolvePath(data, path);
    if (Array.isArray(v)) return v;
  }
  return undefined;
}

export function firstOf(obj, pathOrPaths) {
  const paths = Array.isArray(pathOrPaths) ? pathOrPaths : [pathOrPaths];
  for (const p of paths) {
    const v = resolvePath(obj, p);
    if (isPresent(v)) return v;
  }
  return undefined;
}

/**
 * ALL paths that resolve, joined. Used for the description only.
 *
 * `firstOf` is right for a location or a title: the response says it in one of several places
 * and we want whichever is populated. It is wrong for a description, because careers APIs
 * routinely split the posting across several fields, Amazon returns `description` (the
 * summary) and `basic_qualifications` (the actual requirements) as siblings.
 *
 * Taking the first of those silently discarded every requirement Amazon publishes. Measured
 * 2026-08-15: **0 of 17 Amazon roles in the corpus parsed as structured**, against 68% overall,
 * so the scorer was reading half a job description and the required-years and disqualifier
 * logic had nothing to work on. A role scored on half its text is worse than one not scored.
 */
/**
 * The heading an API field name IS.
 *
 * `basic_qualifications` is not an anonymous blob of text: the employer labelled it, in the
 * one place a JSON API has to put a label. `joinOf` concatenated the values and threw every
 * label away, so Amazon's requirements arrived as an unheaded run of bullets and the
 * qualifications parser had no section to open. Putting the label back is not invention; it is
 * carrying across what the payload already said.
 */
function headingFromPath(path) {
  const leaf = String(path).split('.').pop() ?? '';
  const words = leaf
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(w => w[0].toUpperCase() + w.slice(1).toLowerCase());
  return words.length ? `${words.join(' ')}:` : null;
}

function joinOf(obj, pathOrPaths, { label = false } = {}) {
  const paths = Array.isArray(pathOrPaths) ? pathOrPaths : [pathOrPaths];
  const parts = [];
  const seen = new Set();
  for (const [i, p] of paths.entries()) {
    const v = resolvePath(obj, p);
    if (v === undefined || v === null || v === '') continue;
    const text = htmlToText(typeof v === 'string' ? v : JSON.stringify(v));
    if (!text || seen.has(text)) continue;
    seen.add(text);
    // The first field is the description proper and carries its own headings. Every field
    // AFTER it is a named section, and its name is the heading the parser needs. Skipped when
    // the value already opens with one, so a well-formed payload is not double-labelled.
    const heading = i > 0 && label ? headingFromPath(p) : null;
    const opensWithHeading = /^[^\n]{0,60}:\s*(\n|$)/.test(text);
    parts.push(heading && !opensWithHeading ? `${heading}\n${text}` : text);
  }
  return parts.join('\n\n');
}

/** Substitute {tokens} from a context object into a string. */
export function template(str, ctx) {
  return String(str).replace(/\{(\w+)\}/g, (m, k) => (k in ctx && ctx[k] != null ? String(ctx[k]) : m));
}

/**
 * Does this descriptor put the search word anywhere in the request it sends? The one definition: the reader asks a list that takes no word
 * once, and the probe grades it `not_sent`. 2026-12-27: Uber, Dell, Texas Instruments, Stanford, onsemi and Coherent take none and were asked
 * the same list for every word (Uber 15 times 931 jobs) until the time budget ended, and the finished list was then marked cut short.
 */
export const sendsTerm = d => JSON.stringify([d?.endpoint?.url, d?.endpoint?.query, d?.endpoint?.body, d?.pagination]).includes('{term}');

/**
 * True if a substituted string still carries a placeholder nothing filled in.
 *
 * `template` leaves an unresolved `{job_path}` in place, which is right for a query parameter
 * (buildUrl drops those) and WRONG for an apply URL. Amazon's descriptor builds its link as
 * `https://www.amazon.jobs{job_path}`, so a row that arrives without `job_path` publishes
 * `https://www.amazon.jobs{job_path}` verbatim: a link that looks exactly like the fourteen
 * real ones beside it and 404s when she clicks it.
 *
 * Found 2026-08-26 by the descriptor stress harness, which synthesises a row from the
 * descriptor's OWN declared field paths. `job_path` is not one of them, which is the point:
 * the template depends on a field the mapping never promises, so the day Amazon renames it
 * every Amazon row becomes a dead link with nothing saying so.
 */
export function hasUnresolvedPlaceholder(str) {
  return /\{\w+\}/.test(String(str ?? ''));
}

/**
 * Substitute placeholders into a JSON request body, keeping NUMBERS as numbers.
 *
 * `JSON.parse(template(JSON.stringify(body), ctx))` leaves `"size": "{size}"` as the STRING
 * `"100"`, because the quotes around the placeholder survive the substitution. Plenty of APIs
 * accept that and plenty do not: Phenom's `/widgets` takes `from` and `size` as integers, and
 * a paging parameter silently read as a string is the kind of failure that returns page one
 * forever while looking healthy.
 *
 * So a value that is EXACTLY one placeholder and resolves to a number is emitted unquoted.
 * Anything else keeps string semantics, because `"page {page} of results"` is text.
 */
export function templateBody(body, ctx) {
  const json = JSON.stringify(body);
  const substituted = json.replace(/"\{(\w+)\}"/g, (whole, key) => {
    if (!(key in ctx) || ctx[key] == null) return whole;
    const v = ctx[key];
    return typeof v === 'number' || /^-?\d+(\.\d+)?$/.test(String(v)) ? String(v) : JSON.stringify(String(v));
  });
  return JSON.parse(template(substituted, ctx));
}

function buildUrl(base, query, ctx) {
  const u = new URL(template(base, ctx));
  for (const [k, v] of Object.entries(query ?? {})) {
    const val = template(String(v), ctx);
    // A parameter whose only content was an unresolved placeholder is dropped rather than
    // sent literally as "{term}", which some endpoints happily match against nothing and
    // return an empty board for, a zero that would look like an employer with no openings.
    if (/^\{\w+\}$/.test(val)) continue;
    u.searchParams.set(k, val);
  }
  return u.toString();
}

/**
 * Normalise whatever the response calls a location into the array shape geo.mjs expects.
 * Handles a string, an array of strings, and an array of objects with a name-ish field.
 */
/**
 * The first of several candidate fields that actually has a VALUE.
 *
 * `??` was the bug. It falls through only on null and undefined, so an API that returns
 * `city: ""` for a country-level posting wins the coalesce with an empty string and every
 * later candidate is skipped.
 *
 * Measured on Apple, 2026-08-16: its rows carry
 * `{postLocationId:"postLocation-INDC", city:"", stateProvince:"", countryName:"India",
 * name:"India"}`. `x.city ?? x.name` returned `""`, so all six published Apple roles reached
 * her corpus with a BLANK location and were classified `ambiguous`. They were neither gated
 * out nor gated in: they simply landed in the unclear bucket, where a role with no location
 * is indistinguishable from a role whose location we could not parse.
 */
function firstValue(...candidates) {
  for (const v of candidates) {
    if (v == null) continue;
    const s = String(v).trim();
    if (s) return s;
  }
  return '';
}

export function normaliseLocations(v) {
  if (v == null) return [];
  const flat = Array.isArray(v) ? v : [v];
  return flat.map(x => {
    // A place can be an object written as text (Amazon's `locations`, 2027-01-01). Read from the first place alone, a job in Seattle and Sunnyvale was a job in Seattle.
    if (typeof x === 'string' && /^\s*\{.*\}\s*$/s.test(x)) { try { x = JSON.parse(x); } catch { return x; } if (x.normalizedLocation) return String(x.normalizedLocation); }
    if (typeof x === 'string') return x;
    if (x && typeof x === 'object') {
      const parts = [
        firstValue(x.city, x.name, x.displayName, x.location, x.descriptor, x.metro, x.region),
        firstValue(x.state, x.stateProvince, x.region, x.province),
        firstValue(x.country, x.countryName),
      ].filter(Boolean);
      // De-duplicate: Apple returns name "India" AND countryName "India", which would
      // otherwise render as "India, India" and read as a parsing bug in her digest.
      return [...new Set(parts)].join(', ');
    }
    return String(x);
  }).filter(Boolean);
}

/**
 * Run a descriptor's optional prelude and return headers to attach to every later request.
 *
 * This is Apple's page token, generalised. The coach's ruling was to use the interface AND to
 * instrument it: *"build a feature which confirms that the token is still good, and if at
 * any time they expire, you should flag and plan mitigations which do not compromise
 * completeness or accuracy."*
 *
 * So a prelude failure is never silent and never degrades quietly into an empty board. It
 * returns a typed `token_health` that the adapter surfaces all the way to health.json, and
 * the descriptor may name a `fallback` descriptor id to use instead, which is how an expired
 * token costs us nothing in coverage.
 */
/**
 * Turn a response's `Set-Cookie` lines into a `Cookie:` request header value.
 *
 * Only the `name=value` pair, which is all a client is ever supposed to send back. Attributes
 * (Path, HttpOnly, SameSite, Expires) are server-side instructions and echoing them produces a
 * header some gateways reject outright.
 */
export function cookieHeaderFrom(setCookieLines) {
  const jar = new Map();
  for (const line of setCookieLines ?? []) {
    const pair = String(line).split(';')[0]?.trim();
    if (!pair || !pair.includes('=')) continue;
    const i = pair.indexOf('=');
    jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
}

/**
 * A token server-rendered into an HTML page rather than served by an endpoint.
 *
 * Apple, measured over two rounds: with a full browser session (`jobs`, `myacinfo`, `jssid`,
 * `cs-id`, four `AWSALBAPP-*`), `/en-us/app/api/v1/js/CSRFToken` STILL answers 401
 * "User Unauthorized" - the same body as `/ref/locations` and `/search`. So the token is not
 * behind a token endpoint at all. An anonymous browser plainly works on that site, so
 * something the page itself carries is what satisfies the gate, and the conventional place to
 * put it is a meta tag or an inline bootstrap object.
 *
 * Deliberately a small set of well-known shapes rather than a general scrape: a token is a
 * short opaque string and matching loosely would happily return a tracking id.
 */
export function extractTokenFromHtml(html, name = null) {
  const s = String(html ?? '');
  const named = name ? [new RegExp(`["']${name}["']\\s*[:=]\\s*["']([A-Za-z0-9._~+/=-]{8,512})["']`, 'i')] : [];
  const patterns = [
    ...named,
    /<meta[^>]+name=["'](?:csrf-token|_csrf|csrfToken|X-CSRF-Token)["'][^>]+content=["']([^"']{8,512})["']/i,
    /<meta[^>]+content=["']([^"']{8,512})["'][^>]+name=["'](?:csrf-token|_csrf|csrfToken)["']/i,
    /["'](?:csrfToken|csrf_token|_csrf|xsrfToken)["']\s*[:=]\s*["']([A-Za-z0-9._~+/=-]{8,512})["']/i,
    /<input[^>]+name=["'](?:_csrf|csrf_token|authenticity_token)["'][^>]+value=["']([^"']{8,512})["']/i,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m?.[1]) return m[1];
  }
  return null;
}

/**
 * A token returned in a RESPONSE HEADER.
 *
 * This is Apple, and it is the answer. Five rounds of this programme read the body, then the
 * body as text, then a cookie, then the page HTML. The token was never in any of them: Apple
 * returns it in the `x-apple-csrf-token` response header of
 * `GET https://jobs.apple.com/api/v1/CSRFToken`. Confirmed against two independent public
 * implementations (nottelabs/reverse-api-engineer, kalil0321/ats-scrapers).
 *
 * A response header is a completely ordinary place to put a token, and we simply had no
 * extractor that could see one. Header lookup is case-insensitive, per RFC 9110.
 */
export function tokenFromHeaders(responseHeaders, name) {
  if (!responseHeaders || !name) return null;
  const want = String(name).toLowerCase();
  for (const [k, v] of Object.entries(responseHeaders)) {
    if (String(k).toLowerCase() === want && v) return String(v);
  }
  return null;
}

/** The token itself, however this particular endpoint chooses to hand it over. */
function extractToken(p, r) {
  // A JSON path, which is the common case and stays the default.
  if (p.extract) {
    const fromJson = firstOf(r.data, p.extract);
    if (fromJson) return fromJson;
  }
  // The token IS the body. A CSRF endpoint answering `text/plain` with the bare token is a
  // completely ordinary design, and req() reports it as `response was not JSON`, which
  // runPrelude read as "unavailable", i.e. recorded a live route as dead. That is a
  // misdiagnosis we would then have chased by guessing a fifth URL.
  if (p.extract_body) {
    const body = String(r.raw ?? '').trim();
    if (body && body.length <= 512 && !/^\s*</.test(body)) return body;
  }
  // A response HEADER, which is where Apple actually puts it and the one place five earlier
  // rounds never looked. See tokenFromHeaders.
  if (p.extract_header) {
    const fromHeader = tokenFromHeaders(r.response_headers, p.extract_header);
    if (fromHeader) return fromHeader;
  }
  // Server-rendered into the page.
  if (p.extract_html) {
    const fromHtml = extractTokenFromHtml(r.raw, typeof p.extract_html === 'string' ? p.extract_html : null);
    if (fromHtml) return fromHtml;
  }
  // Some endpoints mint the token straight into a cookie and expect it echoed in a header.
  if (p.extract_cookie) {
    for (const line of r.cookies ?? []) {
      const pair = String(line).split(';')[0] ?? '';
      const i = pair.indexOf('=');
      if (i > 0 && pair.slice(0, i).trim() === p.extract_cookie) return pair.slice(i + 1).trim();
    }
  }
  return null;
}

/**
 * A prelude may be a CHAIN, and Apple is why.
 *
 * Measured on the runner, 2026-08-16, and this is the whole diagnosis:
 *
 * - `/en-us/app/api/v1/ref/locations` answers **401, body "User Unauthorized "**. So the
 *   entire v1 family is gated, not just `/search`. Every round that treated the search route
 *   as specially protected was chasing the wrong thing.
 * - `/app/api/v1/js/CSRFToken` **without** the locale prefix answers 404 and serves an Apple
 *   marketing page. The bundle literal is root-relative; the app joins it onto `/en-us`.
 * - Loading `https://jobs.apple.com/en-us/search` sets `jobs`, `myacinfo`, `jssid`, `cs-id`
 *   and four `AWSALBAPP-*` cookies. **That page is where the session is minted**, and no
 *   single-step prelude could ever have reached it: the token endpoint and the session
 *   endpoint are different URLs.
 *
 * So a prelude is now a list, run in order, accumulating cookies across steps and taking the
 * token from whichever step declares one. That is what a browser does, and modelling it is a
 * general capability rather than an Apple special case: the next employer that gates its API
 * behind a page visit gets it free.
 */
function preludeSteps(descriptor) {
  const p = descriptor.prelude;
  if (!p) return [];
  return Array.isArray(p) ? p : [p];
}

async function runPrelude(descriptor, req) {
  const steps = preludeSteps(descriptor);
  if (!steps.length) return { headers: {}, token_health: null };
  if (steps.length > 1) return runPreludeChain(steps, req);
  const p = steps[0];
  const r = await req(template(p.url, {}), { method: p.method ?? 'GET' });
  // A 2xx that simply was not JSON is a SUCCESSFUL prelude for a plain-text token endpoint.
  // Treating it as a transport failure is what made a live route look like a dead one.
  const answeredOk = r.ok || (r.status >= 200 && r.status < 300);
  if (!answeredOk) {
    return {
      headers: {},
      failed: true,
      token_health: {
        state: 'unavailable',
        endpoint: p.url,
        error: r.error ?? `HTTP ${r.status}`,
        // What the server said it wanted, which is the whole diagnosis on a 401 and used to
        // be thrown away. Four token paths were tried against Apple without ever recording it.
        response_headers: r.response_headers ?? null,
        body_hint: r.raw ? String(r.raw).slice(0, 200) : null,
        mitigation: p.fallback
          ? `fall back to descriptor "${p.fallback}"`
          : 'no fallback declared, this employer will report a feed failure rather than an empty board',
      },
    };
  }
  // The session the token was minted against. A CSRF token without its cookie is the
  // textbook 401, and no cookie ever left this function before.
  const cookie = cookieHeaderFrom(r.cookies);

  // A prelude whose whole job is the cookie. Some APIs gate on a session established by any
  // benign same-family GET rather than on a header token at all. Apple's
  // `/app/api/v1/ref/locations` sits in the same family as the 401ing search route and is a
  // direct test of that hypothesis. Declared, so a prelude that returns no token is graded on
  // what it was actually asked to do.
  if (p.cookies_only) {
    if (!cookie) {
      return {
        headers: {}, failed: true,
        token_health: {
          state: 'shape_changed', endpoint: p.url,
          error: `responded ${r.status} but set no cookie, and this prelude is declared cookies_only`,
          mitigation: p.fallback ? `fall back to descriptor "${p.fallback}"` : 're-run probe.mjs for this employer',
        },
      };
    }
    return { headers: { cookie }, token_health: { state: 'ok', endpoint: p.url, cookies_only: true } };
  }

  const token = extractToken(p, r);
  if (!token) {
    // A 200 whose body no longer carries the token is the SHAPE CHANGING under us, which is
    // the failure mode that would otherwise show up months later as an employer going quiet.
    return {
      headers: {},
      failed: true,
      token_health: {
        state: 'shape_changed',
        endpoint: p.url,
        error: `responded ${r.status} but no token at `
          + `${[p.extract && `"${p.extract}"`, p.extract_body && 'the body', p.extract_cookie && `cookie "${p.extract_cookie}"`]
            .filter(Boolean).join(' / ')}: the token endpoint's shape changed`,
        cookies_seen: (r.cookies ?? []).map(c => String(c).split('=')[0]),
        mitigation: p.fallback ? `fall back to descriptor "${p.fallback}"` : 're-run probe.mjs for this employer',
      },
    };
  }
  return {
    headers: { [p.header]: String(token), ...(cookie ? { cookie } : {}) },
    token_health: { state: 'ok', endpoint: p.url, header: p.header, cookie_sent: Boolean(cookie) },
  };
}

/**
 * Run a multi-step prelude: visit each URL in order, carry the cookie jar forward, and take
 * the token from whichever step declares an extractor.
 *
 * A step that fails is fatal only if it is not `optional`. The cookies collected so far still
 * travel, because a partial session is strictly better than none and the whole point is to
 * find out which step is the one that matters.
 */
async function runPreludeChain(steps, req) {
  const jar = [];
  let headers = {};
  const trace = [];
  for (const p of steps) {
    const cookie = cookieHeaderFrom(jar);
    const r = await req(template(p.url, {}), {
      method: p.method ?? 'GET',
      headers: { ...(cookie ? { cookie } : {}), ...(p.headers ?? {}) },
    });
    jar.push(...(r.cookies ?? []));
    const answeredOk = r.ok || (r.status >= 200 && r.status < 300);
    const token = answeredOk && !p.cookies_only ? extractToken(p, r) : null;
    trace.push({
      url: p.url,
      status: r.status,
      cookies_set: (r.cookies ?? []).map(c => String(c).split('=')[0]),
      token_obtained: Boolean(token),
      ...(answeredOk ? {} : { error: r.error ?? `HTTP ${r.status}`, body_hint: r.raw ? String(r.raw).slice(0, 200) : null }),
    });
    if (token && p.header) headers[p.header] = String(token);
    if (!answeredOk && !p.optional) {
      return {
        headers: {}, failed: true,
        token_health: {
          state: 'unavailable', endpoint: p.url, chain: trace,
          error: `step ${trace.length} of ${steps.length} answered ${r.status}`,
          mitigation: p.fallback ? `fall back to descriptor "${p.fallback}"` : 're-run probe.mjs for this employer',
        },
      };
    }
  }
  const cookie = cookieHeaderFrom(jar);
  // A chain whose declared token step produced nothing, and which also collected no cookie,
  // has achieved nothing. Say so rather than letting the request go out bare and report the
  // resulting 401 as if the endpoint were the problem.
  const wantsToken = steps.some(p => p.header);
  if (!cookie && (!wantsToken || !Object.keys(headers).length)) {
    return {
      headers: {}, failed: true,
      token_health: { state: 'shape_changed', chain: trace, error: 'the prelude chain produced neither a cookie nor a token' },
    };
  }
  return {
    headers: { ...headers, ...(cookie ? { cookie } : {}) },
    token_health: { state: 'ok', chain: trace, cookie_sent: Boolean(cookie), headers_set: Object.keys(headers) },
  };
}

/**
 * Fetch one employer's board through a descriptor.
 *
 * @param {object} c        registry entry (carries `descriptor`)
 * @param {object} opts     { searchTerms }
 * @param {Function} req    the shared request function from feeds.mjs
 * @param {Function} job    the shared Job normaliser from feeds.mjs
 */
/**
 * Adapt `req()` into the shape robots.mjs expects, so the GATE and the FEED travel over the
 * same transport.
 *
 * Found while fixing the identical bug in jsonld-feed.mjs: the gate was calling the global
 * `fetch` while the adapter used the injected `req`, so under fixtures robots.txt was never
 * actually consulted and the robots tests passed for the wrong reason. `lib/robots.mjs` opens
 * by warning that an untested gate is a gate that fails open; that has to be true of its
 * callers too, or the warning is decorative.
 */
function reqAsFetchText(req) {
  return async (url) => {
    const r = await req(url, { headers: { accept: 'text/plain' } });
    // req() parses JSON; robots.txt is text, so a parse failure here is the normal case and
    // the raw body is what we want. It surfaces as `error: 'response was not JSON'` with the
    // status intact, which is enough to classify.
    const text = typeof r.data === 'string' ? r.data : (r.raw ?? '');
    return { ok: !!r.ok, status: r.status ?? (r.ok ? 200 : 0), text };
  };
}

export async function listViaDescriptor(c, opts, req, job) {
  const d = c.descriptor;
  if (!d?.endpoint?.url) {
    return { ok: false, status: 0, error: 'httpjson entry has no descriptor.endpoint.url' };
  }

  // ── robots.txt, as a hard gate before the first request ────────────────────────────
  //
  // Checked against the URL we will actually call, not the site root. Fail closed on an
  // explicit Disallow: that is the employer stating a wish, and this programme resolves
  // technical barriers, not wishes.
  const probeUrl = buildUrl(d.endpoint.url, d.endpoint.query, { term: '', page: d.pagination?.start ?? 1, offset: 0 });
  const robots = await robotsGate(probeUrl, { fetchText: reqAsFetchText(req) });
  if (robots.verdict === 'disallowed') {
    return {
      ok: false, status: 0, robots,
      error: `robots.txt disallows this path, ${robots.reason}. This employer stays a manual link by design.`,
    };
  }

  const prelude = await runPrelude(d, req);
  if (prelude.failed && !d.prelude?.optional) {
    return {
      ok: false, status: 0, token_health: prelude.token_health, robots,
      error: `prelude failed: ${prelude.token_health.error}`,
    };
  }

  // A request with no search word in it answers every word with the same whole list, so it is asked once (see sendsTerm).
  const terms = !sendsTerm(d) ? [''] : d.search_terms ?? (d.use_profile_terms === false ? [''] : (opts.searchTerms ?? ['']));
  const pag = d.pagination ?? {};
  const size = pag.size ?? 20;
  /**
   * The page cap, from whichever bound the descriptor declares.
   *
   * `max_offset` was silently ignored here. Other adapters honour it (the coverage ledger
   * literally prints "still returning full pages at the offset cap of 200"), so a descriptor
   * author reasonably writes it and this adapter quietly substituted its own default of 10
   * pages instead. The platform templates added on 2026-08-16 all declare `max_offset`, so
   * every one of them would have paged to a bound nobody set and reported a cap that was not
   * the cap. A declared bound that nothing enforces is the exact shape this programme exists
   * to remove, and it does not stop being that when the descriptor is ours.
   */
  const maxPages = pag.max_pages
    ?? (pag.max_offset != null ? Math.max(1, Math.ceil(pag.max_offset / size)) : 10);
  const start = pag.start ?? (pag.type === 'page' ? 1 : 0);
  /**
   * Two opt-in guards for reading a board in ONE termless pass. Both default to today's behaviour,
   * so no employer that does not declare them changes by a byte.
   *
   * `total_slack`: how many rows the board's reported total may exceed what it will actually
   * serve before the read counts as short. Oracle Recruiting reports one more row than it serves
   * on every large query (gap exactly 1 on 'quality', 'product manager' and 'associate product
   * manager', three sweeps on 2026-10-16), so a whole-board read would otherwise end `short_serve`
   * and be marked truncated for ever. It is a tolerance, not a pass: a gap of 2 under a slack of 1
   * is still truncated.
   *
   * `expect_total_min`: the smallest board total an EMPTY-term read may report. A whole-board read
   * has authority to close requisitions, replace the census and drop held rows (scout.mjs
   * readInFullResult), so if the empty query silently returns a SUBSET, a complete-looking read
   * would close valid rows. A first-page total under the floor (or no total at all) marks the
   * read truncated instead, which authorises none of those, so a wrong guess degrades to today's
   * safe behaviour.
   */
  const slack = Number.isFinite(pag.total_slack) && pag.total_slack > 0 ? Math.floor(pag.total_slack) : 0;
  const floor = Number.isFinite(pag.expect_total_min) && pag.expect_total_min > 0 ? pag.expect_total_min : null;

  const seen = new Set();
  const out = [];
  // Rows the mapping read fine and that we cannot publish because their apply link did not
  // resolve. Reported rather than swallowed, per the counter-on-both-sides-of-every-gate rule.
  const unlinkable = [];
  let truncated = false;
  const cappedTerms = [];
  const failedTerms = [];
  /**
   * Two truncation causes this adapter used to record as a bare boolean.
   *
   * Measured 2026-08-21: stanford read 384 postings against a reported demand of 2,843 and
   * health.json said only "partial read, cause not recorded". Every OTHER cause here pushes to
   * failedTerms or cappedTerms and gets a sentence; these two set the flag and returned, so the
   * reason list came out empty and hit the fallback. A truncation that cannot say why is the
   * silent-absence shape this whole programme exists to remove, sitting inside the instrument
   * that exists to remove it.
   */
  const stalledTerms = [];   // a cursor that stopped advancing: the API ignored our paging
  const shortTerms = [];     // the board reports N and stops serving before we reach N
  const floorTerms = [];     // an empty-term read whose reported total is under the declared floor
  const totalsByTerm = [];
  let firstError = null;

  // The budget actually applied, and whether anyone chose it. An employer with no `max_ms` falls
  // back to the shared default (lib/term-accounting.mjs, one definition), and health.json now
  // says so per employer rather than leaving a reader to infer it from the elapsed time.
  const { budget_ms: DEADLINE_MS, budget_source } = employerBudget(c);
  const startedAt = Date.now();
  // The counter on both sides of the budget gate: planned, queried, unreached, per-term cost.
  const ledger = newTermLedger(terms, {
    termTracks: opts?.termTracks ?? {}, budgetMs: DEADLINE_MS, budgetSource: budget_source,
  });

  for (const [termIndex, term] of terms.entries()) {
    if (Date.now() - startedAt > DEADLINE_MS) {
      truncated = true;
      /**
       * COUNT BOTH SIDES OF THE GATE, per CLAUDE.md section 6b item 3.
       *
       * This used to push a single string naming the FIRST term it did not reach, and nothing
       * recorded how many followed it. Measured on the committed health for 2026-08-25, TikTok,
       * Apple and Oracle each stopped partway through a fixed 41-term list, and because the order
       * is fixed the SAME tail was skipped every run: always the lowest-priority tracks. A gate
       * that drops work silently is the specific defect this rule exists to prevent, and the
       * number of terms it dropped was invisible in every diagnostic we had.
       */
      const remaining = terms.slice(termIndex);
      ledger.cut(remaining, 'employer budget');
      failedTerms.push(
        `(budget exhausted before "${term}": ${remaining.length} of ${terms.length} term(s) never queried, `
        + `namely ${remaining.slice(0, 8).join(', ')}${remaining.length > 8 ? ', ...' : ''})`);
      break;
    }
    let cursor = null;
    /**
     * Rows THIS TERM was served, which is not `seen.size`.
     *
     * `seen` is declared outside this loop and accumulates across every term, so recording
     * `seen.size` as a term's `read` reported the whole sweep's running total as one term's
     * progress: the read comes out inflated and the gap against that term's own `total`
     * comes out understated, in the flattering direction. Both `shortServeReason` and
     * `stalledCursorReason` quote these numbers back to a human deciding whether an
     * employer is truncating.
     */
    let termRead = 0;
    ledger.start(term);
    for (let page = 0; page < maxPages; page++) {
      const ctx = {
        term,
        page: pag.type === 'page' ? start + page : undefined,
        offset: pag.type === 'offset' ? start + page * size : undefined,
        size,
        cursor,
      };
      const url = buildUrl(d.endpoint.url, d.endpoint.query, ctx);
      const body = d.endpoint.body ? templateBody(d.endpoint.body, ctx) : undefined;
      const r = await req(url, {
        method: d.endpoint.method ?? 'GET',
        body,
        headers: { ...(d.endpoint.headers ?? {}), ...prelude.headers },
      });
      if (!r.ok) {
        if (!firstError) firstError = r;
        truncated = true;
        failedTerms.push(term);
        ledger.end('request_failed');
        break;
      }
      const rows = resolveRoot(r.data, d.map.root);
      if (!Array.isArray(rows)) {
        // The single most valuable failure to report loudly. A descriptor whose root path
        // has drifted returns undefined here, and without this the employer would simply
        // start contributing zero roles and look like a quiet market.
        if (!firstError) {
          firstError = { ok: false, status: r.status, error: `descriptor.map.root ${JSON.stringify(d.map.root)} is not an array in the response, so the API shape changed` };
        }
        truncated = true;
        failedTerms.push(term);
        ledger.end('root_not_array');
        break;
      }

      termRead += rows.length;
      const before = seen.size;
      for (const row of rows) {
        const atsId = firstOf(row, d.map.ats_id);
        if (atsId == null) continue;
        const id = String(atsId);
        if (seen.has(id)) continue;
        seen.add(id);
        const rowCtx = { ...row, ats_id: id };
        const applyUrl = d.map.apply_url_template
          ? template(d.map.apply_url_template, rowCtx)
          : (firstOf(row, d.map.apply_url) ?? null);
        /**
         * A row we cannot LINK to is dropped, and counted.
         *
         * The schema requires apply_url to be a string, so the alternative to dropping is
         * publishing the half-substituted template, and CLAUDE.md is explicit that a
         * fabricated ATS URL is indistinguishable from a real one until she clicks it. The
         * counter is the other half: a silent drop is a coverage bug wearing a success
         * message, and this one would fire on every row of an employer at once.
         */
        if (applyUrl == null || hasUnresolvedPlaceholder(applyUrl)) {
          unlinkable.push({ ats_id: id, apply_url: applyUrl });
          continue;
        }
        out.push(job(c, {
          ats_id: id,
          title: firstOf(row, d.map.title) ?? '',
          location_raw: normaliseLocations(firstOf(row, d.map.location)),
          department: firstOf(row, d.map.department) ?? null,
          employment_type: firstOf(row, d.map.employment_type) ?? null,
          ...postedFieldsFrom(firstOf(row, d.map.posted_at), opts?.nowMs),
          apply_url: applyUrl,
          description: joinOf(row, d.map.description, { label: true }),
          compensation: firstOf(row, d.map.compensation) ?? null,
          _enrich: d.detail ? id : null,
        }));
      }

      // Rows this page contributed that no earlier page or term had (new_rows in the term ledger).
      ledger.page(rows.length, seen.size - before);

      // ── stop conditions, in order of trustworthiness ──────────────────────────────
      const total = Number(firstOf(r.data, d.map.total ?? '__none__'));
      /**
       * The board's OWN count, recorded rather than only used as a stop condition.
       *
       * This adapter has read `total` on every page since it was written and thrown it away
       * after deciding whether to stop. That is the same gap the Workday adapter had until this
       * morning, and it has the same cost: "2 term(s) still full at the page cap of 60" names
       * the symptom and no quantity, so the only way to set the cap is to raise it and run
       * again. Apple is sitting on exactly that message right now.
       */
      if (Number.isFinite(total)) {
        const prior = totalsByTerm.find(t => t.term === term);
        if (prior) prior.total = Math.max(prior.total, total);
        else totalsByTerm.push({ term, total });
      }
      // The floor guard, on the FIRST page of an empty-term read only. The rows this page returned
      // are kept (they are real); what is withheld is the claim that the read is the whole board.
      if (floor != null && !term && page === 0 && !(Number.isFinite(total) && total >= floor)) {
        truncated = true;
        floorTerms.push({ term, total: Number.isFinite(total) ? total : null, floor });
        ledger.end('below_floor');
        break;
      }
      if (pag.type === 'cursor') {
        cursor = firstOf(r.data, pag.cursor_path);
        if (!cursor) break;
        // A cursor that does not advance means the API ignored it. Failing closed here costs
        // one wasted request; not failing closed means paging the first page `maxPages` times
        // and reporting a complete board made of duplicates.
        if (seen.size === before) {
          truncated = true;
          stalledTerms.push({ term, at: termRead, sweep_total: seen.size });
          ledger.end('cursor_stalled');
          break;
        }
      } else if (Number.isFinite(total)) {
        /**
         * `termRead`, not `seen.size`, and this one changes what gets FETCHED.
         *
         * `total` is what THIS term reported it holds, while `seen` accumulates across
         * every term in the sweep. So from the second term onward the running set is
         * routinely larger than a single term's total, the comparison fires on page 0,
         * and the term stops paging before it has been read. The larger the sweep, the
         * earlier every later term gives up, which is the opposite of what a wider sweep
         * is for.
         *
         * Comparing a term's own served-row count against its own reported total is the
         * only reading of this line that is true for every term. Offline fixtures are all
         * single-term, so this is instrumented rather than assumed: `short_serve` and the
         * per-term totals in `board_reported` are what say whether it landed, on the next
         * scout run. Ledger row `httpjson-term-scoped-paging` carries that check.
         */
        if (termRead >= total - slack) break;
        if (!rows.length) {
          // The board says it has more and then serves an empty page. Workday's adapter has
          // reported this in words since it was written; this one set the flag and said
          // nothing, which is how stanford came to read 384 of a reported 2,843 under the
          // message "partial read, cause not recorded".
          if (termRead < total - slack) { truncated = true; shortTerms.push({ term, total, read: termRead, sweep_total: seen.size }); ledger.end('short_serve'); }
          break;
        }
      } else if (rows.length < size) {
        break;
      }
      if (page === maxPages - 1) { truncated = true; cappedTerms.push(term); ledger.end('page_cap'); }
    }
  }

  const term_accounting = ledger.summary({ distinct: seen.size });
  if (!out.length && firstError) {
    return { ...firstError, ok: false, robots, token_health: prelude.token_health, term_accounting, ...(unlinkable.length ? { unlinkable: unlinkable.length } : {}) };
  }
  return {
    ok: true,
    jobs: out,
    truncated,
    robots,
    term_accounting,
    token_health: prelude.token_health,
    ...(unlinkable.length
      ? {
        unlinkable: unlinkable.length,
        unlinkable_reason: `${unlinkable.length} row(s) mapped but their apply link did not resolve, e.g. ats_id ${unlinkable[0].ats_id} gave ${JSON.stringify(unlinkable[0].apply_url)}; apply_url_template names a field the mapping does not`,
      }
      : {}),
    ...(truncated
      ? {
        truncated_reason: [
          failedTerms.length ? `a request failed on ${[...new Set(failedTerms)].slice(0, 4).join(', ')}, retry` : null,
          cappedTerms.length ? cappedTermReason(cappedTerms, totalsByTerm, maxPages, size, seen.size) : null,
          shortTerms.length ? shortServeReason(shortTerms, slack) : null,
          floorTerms.length ? belowFloorReason(floorTerms) : null,
          stalledTerms.length ? stalledCursorReason(stalledTerms) : null,
        ].filter(Boolean).join('; ') || 'partial read, cause not recorded',
      }
      : {}),
    /**
     * Same shape the Workday adapter reports, so `health.per_company[].board_reported` means one
     * thing across adapters rather than existing for one of them.
     */
    board_reported: {
      board_total: totalsByTerm.find(t => !t.term)?.total ?? null,
      queries: totalsByTerm.length,
      demand: totalsByTerm.reduce((n, t) => n + t.total, 0),
      read: out.length,
      unread_past_cap: totalsByTerm
        .filter(t => t.total > maxPages * size)
        .reduce((n, t) => n + (t.total - maxPages * size), 0),
      cap: maxPages * size,
    },
  };
}

/**
 * Name the cap to set, using the terms' OWN reported totals.
 *
 * "2 term(s) still full at the page cap of 60, raise max_pages or narrow the query" is true and
 * supports no next step except guess-and-rerun. The endpoint has been telling us how many results
 * each query holds on every page it served.
 */
function cappedTermReason(cappedTerms, totalsByTerm, maxPages, size, read) {
  const uniq = [...new Set(cappedTerms)];
  const deepest = totalsByTerm
    .filter(t => uniq.includes(t.term) && Number.isFinite(t.total))
    .sort((a, b) => b.total - a.total)[0];
  const named = uniq.slice(0, 4).map(t => t || '(the whole board, unqueried)').join(', ');
  if (!deepest) {
    return `${uniq.length} term(s) still full at the page cap of ${maxPages} (${named}) `
      + ',  raise max_pages or narrow the query';
  }
  const want = Math.ceil((deepest.total + size) / size);
  return `${uniq.length} term(s) still full at the page cap of ${maxPages} (${named}); the deepest `
    + `("${deepest.term || 'whole board'}") reports ${deepest.total} results against ${read} read, `
    + `so set pagination.max_pages to at least ${want}`;
}

/**
 * The board said it had more and then served an empty page.
 *
 * Workday's adapter has reported this in words since it was written ("the board reports N
 * postings and stopped serving after M"); this one set a boolean. Quoting BOTH numbers is the
 * whole value: N minus M is the size of the hole, and whether it is 5 or 2,000 decides whether
 * anyone should care.
 *
 * Deliberately not called a rate limit. It can also be a board whose total counts requisitions
 * we filter out server-side, in which case the gap is real and harmless, and saying "retry more
 * slowly" as though the cause were known would be the tool's verdict standing in for the
 * subject's own numbers.
 */
export function shortServeReason(shortTerms, slack = 0) {
  const worst = [...shortTerms].sort((a, b) => (b.total - b.read) - (a.total - a.read))[0];
  const named = shortTerms.slice(0, 3)
    .map(t => `"${t.term || 'whole board'}" ${t.read} of ${t.total}`).join(', ');
  return `${shortTerms.length} term(s) stopped serving before their reported total (${named})`
    + `${shortTerms.length > 3 ? ` and ${shortTerms.length - 3} more` : ''}; the largest gap is `
    + `${worst.total - worst.read} posting(s)${slack > 0 ? ` (this descriptor tolerates a gap of ${slack})` : ''}. `
    + 'Either the board is rate limiting us or its total '
    + 'counts rows it will not serve, and those want opposite responses, so measure before acting.';
}

/**
 * An empty-term read reported a board smaller than the descriptor says the whole board must be.
 *
 * Quotes BOTH numbers, like the short-serve reason: the reported total and the declared floor are
 * the whole diagnosis. Deliberately says "may be", not "is": an employer whose board genuinely
 * shrank below the floor reads the same way, and the response to that is to lower the floor with
 * the new measurement in the commit, not to trust the read.
 */
export function belowFloorReason(floorTerms) {
  const f = floorTerms[0];
  const reported = f.total == null ? 'no total' : String(f.total);
  return `the ${f.term ? `"${f.term}"` : 'whole-board'} read reports ${reported}, below the declared floor `
    + `${f.floor} (pagination.expect_total_min): the empty query may be returning a subset, so this read `
    + 'is not treated as the whole board';
}

/**
 * The cursor stopped advancing, which means the API ignored our paging parameter.
 *
 * This one is NOT a cap and raising anything makes it worse: the loop would re-read page one
 * until it hit maxPages and report a complete board made of duplicates. The adapter fails
 * closed here on purpose, and the reason has to say so or the next session will "fix" it by
 * raising a limit.
 */
export function stalledCursorReason(stalledTerms) {
  const named = stalledTerms.slice(0, 3).map(t => `"${t.term || 'whole board'}"`).join(', ');
  return `${stalledTerms.length} term(s) returned a cursor that stopped advancing (${named}), so `
    + `the read stopped at ${stalledTerms[0].at} posting(s). The endpoint is ignoring the paging `
    + 'parameter this descriptor sends. Raising any cap makes this WORSE, not better: fix the '
    + 'cursor_path or the query parameter names in the descriptor.';
}

/**
 * Is this response an error page wearing a careers page's URL?
 *
 * Lives here, in the shared lib, because there are TWO careers-page readers and both need it:
 * probe.mjs investigate() and discover.mjs sniffCareersPage(). The fix originally landed in
 * probe.mjs only, which left the identical defect in the file that makes the MOST requests to
 * employer web pages: sniffCareersPage tested `if (!r.text) return null` and would happily
 * bundle-crawl a 404 error page and then report 'no ATS found'. That is the class-versus-
 * instance failure the definition of done names in section 4.2, committed while fixing it.
 *
 * Exported so the threshold and the wording are testable without a network. The wording is
 * half the value here: it has to say "we could not look", never "we looked and found nothing",
 * because those two send the next session in opposite directions.
 */
/**
 * Only 404 and 410 say the ADDRESS is wrong. 401, 403, 407, 408, 429 and every 5xx say the server refused this visitor, now: rate limits,
 * bot defences and outages (CLAUDE.md section 3 rule 9, "unknown is never read as dead"). Measured 2026-12-11: the 2026-12-03 probe called
 * Denodo and EY dead on a 403 of 136 bytes and NXP and Target dead on a 429, and the same addresses answered 200 with a full page from a
 * session that week (NXP answered 429 to every user agent). Both kinds still stop the investigation, because an error page has nothing to
 * investigate; only a dead one is a registry defect.
 */
const REFUSAL_STATUSES = new Set([401, 403, 407, 408, 425, 429]);
export function isRefusalStatus(status) { return REFUSAL_STATUSES.has(status) || status >= 500; }

export function deadCareersPage(status, bytes) {
  if (!(status >= 400)) return null;
  if (isRefusalStatus(status)) {
    return {
      ok: false,
      status,
      page_bytes: bytes,
      error: `careers_url was refused: it answered HTTP ${status} with ${bytes} bytes, which is the server declining this visitor `
        + '(a rate limit, a bot defence or an outage), not evidence that the address has moved. Nothing below was attempted, because an '
        + 'error page has nothing to investigate. Do not change the registry on this; probe again on the next run, or read the page once '
        + 'from another route.',
      dead_careers_url: false,
      refused_careers_url: true,
    };
  }
  return {
    ok: false,
    status,
    page_bytes: bytes,
    error: `careers_url is dead: it answered HTTP ${status} with ${bytes} bytes. `
      + 'Every finding an investigation could make against an error page is vacuous, so nothing '
      + 'below was attempted. This is a REGISTRY defect (a careers_url that has moved or been '
      + 'withdrawn), not evidence that the employer is unreadable. Find the live careers URL and '
      + 're-probe before concluding anything about this employer.',
    dead_careers_url: true,
    refused_careers_url: false,
  };
}

/**
 * Per-company prelude sessions, held for the life of the process.
 *
 * `enrich` is called once per surviving job, and a prelude is one to three HTTP round trips.
 * Re-running it per row would turn a 40-role board into 120 extra requests against the same
 * employer inside a minute, which is both slow and the single most obvious way to look like
 * a bot to the very defences this adapter exists to pass through politely.
 *
 * Keyed by company id, and the promise is cached rather than the result so that the pool of
 * concurrent enrich calls shares one in-flight prelude instead of racing to start several.
 */
const preludeSessions = new Map();

function sessionFor(c, req) {
  if (!c.descriptor?.prelude) return Promise.resolve({ headers: {} });
  if (!preludeSessions.has(c.id)) preludeSessions.set(c.id, runPrelude(c.descriptor, req));
  return preludeSessions.get(c.id);
}

/** Test seam: forget cached sessions so a fixture run starts clean. */
export function resetPreludeSessions() {
  preludeSessions.clear();
}

/**
 * Stage 2 of the descriptor adapter: fetch one requisition's own record for its description.
 *
 * Why this is not optional. A search API returns a teaser or nothing at all, and Apple returns
 * nothing: 20 of 20 rows mapped title, id, location and apply URL, and 0 of 20 carried a body.
 * A role with no description is scored on its title alone, which is precisely the failure mode
 * CLAUDE.md item 1 names, a labelling req that is really a distributed-systems job.
 *
 * Two things this does that the previous single-path version could not:
 *
 *   1. `detail.description` takes an ARRAY of paths, joined with field-name headings by the
 *      same `joinOf` the list path uses. Careers APIs almost never put the whole body in one
 *      field; Apple splits it across jobSummary, description, keyQualifications,
 *      minimumQualifications and preferredQualifications, so one path loses four fifths of it.
 *   2. It carries the PRELUDE SESSION. A detail route behind the same CSRF token and cookie
 *      as the search route would answer 401 to a bare GET, and the adapter would have recorded
 *      "no description available" rather than "we did not authenticate".
 */
export const RETRYABLE_DETAIL_STATUS = new Set([429, 436, 502, 503, 504]);
export const DETAIL_RETRY_PAUSES = [1500];
export async function enrichViaDescriptor(c, j, req) {
  const d = c.descriptor;
  // No-ops, not failures: nothing was configured to fetch, or nothing to fetch it WITH.
  if (!d?.detail?.url || !j._enrich) return null;

  const url = template(d.detail.url, { ats_id: j._enrich, ...j });
  const robots = await robotsDeclined(url, { fetchText: reqAsFetchText(req) });
  // Also not a failure: a robots.txt Disallow is a decision, final per CLAUDE.md rule 8, not
  // a broken route. Distinguished from the genuine failures below anyway, because a company
  // whose EVERY detail fetch declines on robots wants a different next action (accept the
  // list-only description, or drop the row to manual_search) than one whose route is broken.
  if (robots) {
    // Declined is not a status, and must never read as a 404 downstream. See enrichFailure.
    const e = new Error(`detail route declined by robots.txt (${url})`);
    e.robots_declined = true;
    throw e;
  }

  const session = await sessionFor(c, req);
  // A throttle is not a verdict on the posting. Apple answered HTTP 436 on 115 consecutive detail fetches in
  // the 2026-11-05 pulse (the same route answered 200 in the seven sweeps before and again the next day), and
  // the first non-2xx used to end the read with no second try. Retry only the statuses that mean "slow down"
  // (RETRYABLE_DETAIL_STATUS), with a growing pause, and give up quietly after DETAIL_RETRY_PAUSES.length
  // retries so the caller still records the failure. `req.sleep` is injectable so tests never wait.
  let r;
  for (let attempt = 0; ; attempt++) {
    r = await req(url, {
      method: d.detail.method ?? 'GET',
      headers: { ...(session.headers ?? {}), ...(d.detail.headers ?? {}) },
      ...(d.detail.body ? { body: templateBody(d.detail.body, { ats_id: j._enrich }) } : {}),
    });
    if (r.ok || !RETRYABLE_DETAIL_STATUS.has(r.status) || attempt >= DETAIL_RETRY_PAUSES.length) break;
    await (req.sleep ?? (ms => new Promise(res => setTimeout(res, ms))))(DETAIL_RETRY_PAUSES[attempt]);
  }
  if (!r.ok && RETRYABLE_DETAIL_STATUS.has(r.status)) r = { ...r, retried: DETAIL_RETRY_PAUSES.length };
  // A bare `return null` here was the SAME bug the eightfold adapter had (fixed 2026-08-25):
  // Apple and Oracle both already show real, silent enrich_failed counts in production
  // (7 and 34 respectively) with no error recorded, so a route that is genuinely broken for
  // one of them has been indistinguishable from a role that is genuinely thin, on the two
  // largest httpjson employers in the registry, since this adapter existed.
  if (!r.ok) {
    const e = new Error(`detail route ${r.status ? `HTTP ${r.status}` : (r.error ?? 'failed')}${r.retried ? ` after ${r.retried} retries` : ''}`);
    e.status = r.status ?? 0;
    throw e;
  }

  const root = d.detail.root ? resolvePath(r.data, d.detail.root) : r.data;
  if (root == null) {
    const e = new Error(`detail route answered but "${d.detail.root ?? '(root)'}" was not found in the response`);
    // The route ANSWERED. The shape changed, which says nothing about whether the job is open.
    e.status = r.status ?? 200;
    e.shape_changed = true;
    throw e;
  }

  const text = d.detail.description ? joinOf(root, d.detail.description, { label: true }) : '';
  const locations = d.detail.location
    ? normaliseLocations(firstOf(root, d.detail.location))
    : [];
  // A genuinely empty body IS a legitimate outcome once the request and the parse both
  // succeeded, so this stays a silent null rather than a thrown error: the difference between
  // "this route is broken" and "this posting really is that thin" is exactly what the two
  // branches above now preserve, and conflating this one with them would erase it again.
  if (!text && !locations.length) return null;
  return { text, locations };
}

/**
 * Careers APIs date postings in every format there is: ISO, epoch seconds, epoch millis,
 * and human strings. Returning an unparseable value would poison the freshness signal,
 * which is the strongest single input to the ranking, so anything we cannot read becomes
 * null and the ledger's own first_seen takes over.
 */
/**
 * The date alone. Kept because several callers and several tests want just the string.
 *
 * The body of this function moved to lib/posted.mjs on 2026-08-27, unchanged in behaviour for
 * every input it already handled and extended for the one it did not: a relative phrase.
 * Descriptor-driven boards are a growing share of the registry and nothing stopped one of them
 * mapping `posted_at` to a field carrying "30+ days ago", which this would have parsed as
 * Invalid Date and reported as no date at all. gate 3: one definition, and it is over there.
 */
export function normalisePostedAt(v, nowMs = Date.now()) {
  return parsePostedAt(v, nowMs)?.at ?? null;
}

/** The date AND whether it is a date or a bound, as the two fields a job row carries. */
export function postedFieldsFrom(v, nowMs = Date.now()) {
  const p = parsePostedAt(v, nowMs);
  return p ? { posted_at: p.at, posted_at_precision: p.precision } : { posted_at: null, posted_at_precision: null };
}

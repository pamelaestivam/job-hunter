/**
 * net-client.mjs, the ONE network client (plan 94, action 9).
 *
 * Before this file, nine modules called `fetch` themselves and each chose its own user agent, timeout, retry rule and
 * robots check; a new reader could forget any of them and nothing noticed. Now:
 *
 *   - `netFetch` is the only place in `engine/` that reaches the global `fetch` (a gate check, `checkNoDirectNetwork`
 *     in `engine/gate.mjs`, fails the build if another module does). It records one counter per host and outcome class,
 *     readable through `netStats()`; it never changes the request or the response. Tests inject their own `fetchImpl`
 *     exactly as before; `netFetch` is only what every default resolves to, and it looks `globalThis.fetch` up on each
 *     call so a test that replaces the global still works.
 *   - `SCOUT_UA`, `TIMEOUT_MS`, `RETRIES`, `RETRY_AFTER_CAP_MS` and `retryAfterMs` are defined here once (feeds.mjs
 *     re-exports them, so every old import still resolves).
 *   - `requestJson` is the scout's JSON transport with its retry rule (retry 429 and 5xx, honour Retry-After up to a cap,
 *     treat a maintenance-page redirect as a 503) and `makeTextFetcher` is its text transport. They moved here from
 *     feeds.mjs unchanged; feeds.mjs keeps only the fixture branch, which is a test seam and not a network behaviour.
 *   - `gatedFetchJson` and `gatedFetchText` are the robots-gated reads the board sweep uses (a Disallow is final: rule 8
 *     of CLAUDE.md section 3). The robots rules themselves stay in `lib/robots.mjs`, the one definition of the gate;
 *     this module is where the gate and the transport meet.
 *   - `robotsGate` and `robotsDeclined` are the ONE way a feed module asks the robots question when it makes its own
 *     requests (plan 94 follow-up, ledger row feeds-own-robots-checks): the jsonld, gem, bamboohr and boq readers used to
 *     each build the same `checkRobots(url, {fetchImpl: robotsFetchImpl(fetchText)})` call by hand. The verdicts still come
 *     from `lib/robots.mjs`; these two only decide which fetcher carries the robots.txt request.
 *   - `VERIFY_PACE_MS` is the pause between two liveness reads, named once.
 *
 * What it deliberately does NOT do: it does not unify the retry policies of the sweep, the liveness check and the
 * single-page reader. Those differ on purpose (a sweep backs off with jitter, a person-handed page retries three times
 * on a fixed schedule) and changing them would change what the search sends. Each policy is named where it lives and
 * every one of them now sends through `netFetch`, so the counters and the gate see all of it.
 */

import { gunzipSync } from 'node:zlib';
import { checkRobots, robotsFetchImpl } from './robots.mjs';
import { USER_AGENT_CONTACT } from './paths.mjs';
import { isMaintenancePage } from './liveness.mjs';

/**
 * The identity every scout request sends, and the ONE definition of it.
 *
 * Exported because verify-live.mjs needs the same string: the scout reads Meta's requisition
 * pages with this user-agent and gets HTTP 200 with JSON-LD, while the liveness sweep asked the
 * same URLs with a browser-shaped one and got HTTP 400 on all 38 of them. Two spellings of "who
 * we are" against one origin is exactly the class of split definition gate 3 exists to stop.
 */
export const SCOUT_UA = `YouWork-JobScout/1.0 (+${USER_AGENT_CONTACT}) personal-job-search`;

/**
 * Headers from a descriptor or a caller with every identity header removed: user-agent and any sec-* header (sec-fetch-*,
 * sec-ch-ua*), whatever the case. Owners' rule, no browser identity: a request says who it is with SCOUT_UA, and stored data may
 * not override that (the Tesla candidate descriptor carried Chrome's user agent and sec-fetch headers until 2026-12-23).
 */
export function withoutIdentity(headers = {}) {
  return Object.fromEntries(Object.entries(headers ?? {}).filter(([k]) => !/^(user-agent|sec-)/i.test(k)));
}
/** The short identity the small one-off list readers (YC lists, the ATS token lists) send. */
export const LIST_READER_UA = 'youwork-scout/1.0';
export const TIMEOUT_MS = 25_000;
export const RETRIES = 2;
/**
 * The longest a body may take once the answer's headers are in. The request timer above is cleared at that point, so until 2026-12-26 nothing
 * bounded the body: a server that sends headers and then stalls hung the run past every deadline (review 2026-12-25).
 */
export const BODY_TIMEOUT_MS = 60_000;
let bodyTimeoutMs = BODY_TIMEOUT_MS;
export function setBodyTimeoutForTest(ms) { bodyTimeoutMs = ms ?? BODY_TIMEOUT_MS; }
/** Read a body under its own timer on the request's controller. */
export async function withBody(ctl, read) {
  const timer = setTimeout(() => ctl.abort(), bodyTimeoutMs);
  try { return await read(); } finally { clearTimeout(timer); }
}
/** The longest we will sleep because a server said so; a larger ask is reported, not obeyed. */
export const RETRY_AFTER_CAP_MS = 10_000;
/** Total time one Eightfold walk may spend pausing to retry; past it the walk reports a partial read. */
export const WALK_WAIT_BUDGET_MS = 90_000;
/** Politeness between two requests of the liveness sweep, so it is not a burst. */
export const VERIFY_PACE_MS = 350;

/* ───────────────────────────────────────────────────────── the one fetch, and its counters */

const STATS = new Map();   // host -> { requests, ok, http_4xx, http_429, http_5xx, errors }

function hostOf(url) {
  try { return new URL(typeof url === 'string' ? url : url?.url ?? String(url)).host; } catch { return 'unparseable'; }
}

function bump(host, status, threw) {
  let s = STATS.get(host);
  if (!s) STATS.set(host, (s = { requests: 0, ok: 0, http_4xx: 0, http_429: 0, http_5xx: 0, errors: 0 }));
  s.requests++;
  if (threw) { s.errors++; return; }
  if (status >= 200 && status < 400) s.ok++;
  else if (status === 429) { s.http_429++; s.http_4xx++; }
  else if (status >= 400 && status < 500) s.http_4xx++;
  else if (status >= 500) s.http_5xx++;
}

/** Per-host outcome counters since the process started (or the last reset). Read-only copy. */
export function netStats() {
  return Object.fromEntries([...STATS].map(([h, s]) => [h, { ...s }]));
}
export function resetNetStats() { STATS.clear(); }

/**
 * The one call to the global `fetch`. Same arguments, same response, same thrown error as `fetch`; it only counts.
 * The global is looked up per call so a test that sets `globalThis.fetch` is still served.
 */
export async function netFetch(url, init) {
  const host = hostOf(url);
  let res;
  try { res = await globalThis.fetch(url, init); } catch (e) { bump(host, 0, true); throw e; }
  bump(host, res?.status ?? 0, false);
  return res;
}

/* ───────────────────────────────────────────────────────── retry rule helpers */

/**
 * How long to wait before retrying after a 429 or 5xx, in ms, or null when the response did not say.
 *
 * `Retry-After` is either whole seconds or an HTTP date. It was thrown away on every 429, so
 * Microsoft's "rate limited (gave up after 3 attempts)" never said how long the server wanted, and the
 * retries ran on a fixed schedule that is shorter than any per-minute window. Honored up to
 * RETRY_AFTER_CAP_MS so one employer cannot hold the sweep.
 */
export function retryAfterMs(value, nowMs = Date.now()) {
  if (value == null || value === '') return null;
  const secs = Number(value);
  let ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(value) - nowMs;
  if (!Number.isFinite(ms)) return null;
  return Math.min(Math.max(ms, 0), RETRY_AFTER_CAP_MS);
}

/** The wait the server really asked for, in seconds, uncapped; null when it did not say. */
export function retryAfterAsked(value, nowMs = Date.now()) {
  if (value == null || value === '') return null;
  const secs = Number(value), s = Number.isFinite(secs) ? secs : (Date.parse(value) - nowMs) / 1000;
  return Number.isFinite(s) ? Math.max(0, Math.round(s)) : null;
}
/** A wait longer than this is not a pause between two tries: the server is closed to this address for the rest of the run, and is not asked again. */
export const LONG_WAIT_SEC = 120;
const waitText = s => (s >= 5400 ? `${Math.round(s / 360) / 10} hours` : s >= 120 ? `${Math.round(s / 60)} minutes` : `${s}s`);

/* ───────────────────────────────────────────────────────── the scout's JSON transport */

/**
 * What a request that got no answer says. Node's fetch reports every one of them as "fetch failed" and keeps the reason in `cause`, so a
 * wrong host name, a refused connection and a host that never answered read the same in health.json (measured 2026-12-25: 14 iCIMS
 * employers failing in all three regions with those two words). The network's own code is added; the words stay for whoever matches them
 * (lib/outage.mjs errorSignature, lib/board-darkness.mjs). `timeoutMs` is how long that caller waited.
 */
export function networkErrorText(e, timeoutMs = TIMEOUT_MS) {
  const msg = e?.name === 'AbortError' ? `timeout, no answer in ${Math.round(timeoutMs / 1000)}s` : String(e?.message || 'network error');
  const code = e?.cause?.code ?? (typeof e?.code === 'string' ? e.code : null);
  return code && !msg.includes(code) ? `${msg} (${code})` : msg;
}

/** Fetch with timeout, retry and honest error surfacing. The network half of feeds.mjs `req()`. */
export async function requestJson(url, { method = 'GET', body, headers = {}, noRetry429 = false, retries = RETRIES } = {}) {
  let lastErr;
  let lastStatus = 0;
  let lastRetryAfterMs = null;
  let lastAskedSec = null, tried = 0;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await new Promise(r => setTimeout(r, lastRetryAfterMs ?? 400 * 2 ** attempt));
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await netFetch(url, {
        method,
        signal: ctl.signal,
        headers: {
          'user-agent': SCOUT_UA,
          accept: 'application/json',
          ...(body ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      clearTimeout(timer);
      if (res.status === 404) return { ok: false, status: 404, error: 'board not found (bad token?)' };
      // Transient by definition - retry. RETRIES was advertised but only ever reachable
      // for 429 and thrown network errors, so a single 503 during a deploy window marked
      // that employer dark for the whole run after exactly one attempt.
      // A cluster that refuses by address is not asked again inside the same call: the retry was two more refused requests per page
      // (docs/36 5.1). The caller (feeds.mjs req, through lib/politeness.mjs) decides what a refusal means for the rest of the run.
      if (res.status === 429 && noRetry429) {
        const ra = res.headers.get('retry-after');
        const sec = ra == null || ra === '' ? null : (Number.isFinite(Number(ra)) ? Number(ra) : Math.max(0, (Date.parse(ra) - Date.now()) / 1000));
        // Say WHO refused and in what words, so a refusal can be investigated and not only counted (docs/41 refusal forensics).
        const kept = {}; for (const k of REFUSAL_HEADERS) { const v = res.headers.get(k); if (v) kept[k] = v.slice(0, 160); }
        for (const [k, v] of res.headers) if (/^(x-ratelimit|ratelimit|x-rate)/i.test(k)) kept[k] = String(v).slice(0, 80);
        let head = ''; try { head = (await withBody(ctl, () => res.text())).replace(/\s+/g, ' ').slice(0, 160); } catch { /* body not needed */ }
        return { ok: false, status: 429, error: 'rate limited (not retried: slow down)', transient: true, refusal: { headers: kept, head }, ...(Number.isFinite(sec) && sec != null ? { retry_after_sec: sec } : {}) };
      }
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(res.status === 429 ? 'rate limited' : `HTTP ${res.status}`);
        lastStatus = res.status;
        lastRetryAfterMs = retryAfterMs(res.headers.get('retry-after'));
        lastAskedSec = retryAfterAsked(res.headers.get('retry-after'));
        tried = attempt + 1;
        // Workable, 2026-12-27: "retry-after: 35278" (almost ten hours) was cut to 10 s, asked twice more, and reported as "server asked for 10s".
        if (lastAskedSec > LONG_WAIT_SEC) break;
        continue;
      }
      // A hiring system in a maintenance window answers every API call with a redirect to its maintenance page (Workday: 303 to
      // community.workday.com/maintenance-page, or wd5.myworkday.com/wday/drs/outage; observed 2026-11-14 on the Target tenant, which then
      // read as "response was not JSON" and tripped the stuck-employer rule). That is the server being down, so it is transient like a 503.
      if (isMaintenancePage(res.url)) {
        lastErr = new Error('HTTP 503 (the hiring system answered with its maintenance page)');
        lastStatus = 503;
        continue;
      }
      // Cookies and a few diagnostic headers travel with every response.
      //
      // A page token is worth nothing without the session cookie it was minted against, and
      // that is what a 401 on a CORRECT token looks like. Apple's search route has answered
      // 401 (not 404) since 2026-08-15 and four token paths have been tried against it; with
      // no cookie jar anywhere in the transport, a fifth would have failed the same way for
      // the same unrecorded reason. `www-authenticate` and the `x-*` hints on a 401 say what
      // is actually being demanded, so they are recorded rather than discarded.
      const meta = {
        cookies: typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [],
        response_headers: Object.fromEntries(
          [...res.headers].filter(([k]) => /^(www-authenticate|x-|retry-after|content-type|location)/i.test(k))),
      };
      if (!res.ok) {
        // The body of a failing response is the other half of the diagnosis, and it was
        // dropped: an API that answers 401 with `{"error":"missing csrf header"}` was
        // recorded as a bare "HTTP 401".
        let errText = '';
        try { errText = (await withBody(ctl, () => res.text())).slice(0, 400); } catch { /* body already consumed */ }
        return { ok: false, status: res.status, error: `HTTP ${res.status}`, raw: errText, ...meta };
      }
      const text = await withBody(ctl, () => res.text());
      try {
        return { ok: true, status: res.status, data: JSON.parse(text), raw: text, ...meta };
      } catch {
        // `raw` is carried even on the failure path: robots.txt is text by definition, so a
        // caller fetching a non-JSON resource through req() still needs the body. Without it
        // the robots gate could not share this transport at all.
        return { ok: false, status: res.status, error: 'response was not JSON', raw: text, ...meta };
      }
    } catch (e) {
      clearTimeout(timer);
      lastErr = e;
    }
  }
  // Report what actually happened. Reporting a rate limit or a 503 as "network error"
  // sends a registry-curator hunting for a bad board token that is perfectly fine.
  return {
    ok: false,
    status: lastStatus,
    error: lastStatus
      ? `${lastErr?.message ?? `HTTP ${lastStatus}`}${lastAskedSec != null ? `, server asked for ${waitText(lastAskedSec)}` : ''} (gave up after ${lastAskedSec > LONG_WAIT_SEC ? tried : retries + 1} attempts)`
      : networkErrorText(lastErr),
    transient: lastStatus === 429 || lastStatus >= 500,
    ...(lastRetryAfterMs != null ? { retry_after_ms: lastRetryAfterMs } : {}),
  };
}

/** The response headers worth keeping from a refusal: they name the party that said no. */
const REFUSAL_HEADERS = ['server', 'content-type', 'content-length', 'retry-after', 'location', 'via',
  'cf-ray', 'cf-mitigated', 'x-cache', 'x-served-by', 'x-amzn-requestid', 'x-datadome', 'x-akamai-request-id', 'x-iinfo'];

/**
 * What a failing answer of the board sweep's gated reads looked like (2026-12-22): every one of 2,531 iCIMS requests of harvest run 50794748648
 * came back 4xx and nothing said which code or who answered. `fail_evidence` travels beside `status` on any answer of 400 or more: the headers
 * that name the answerer (REFUSAL_HEADERS) and the first 1,000 characters of the body as sent. Additive: no caller reads it unless it asks.
 */
function failEvidence(res, body) {
  const headers = {}; for (const k of REFUSAL_HEADERS) { const v = res.headers?.get?.(k); if (v) headers[k] = String(v).slice(0, 160); }
  return { headers, head: String(body ?? '').slice(0, 1000) };
}
const bodyOf = async res => { try { return await res.text(); } catch { return ''; } };
/** Where an answer came from (additive fields on every answer of the gated reads): the URL after redirects, whether fetch followed a redirect (fetch exposes no
 *  redirect COUNT), and the robots verdict the gate gave the request ('allowed', or 'unknown' when robots.txt could not be read). */
const answerMeta = (res, gate) => ({ final_url: res.url || null, redirected: res.redirected === true, robots_verdict: gate?.verdict ?? null });

/**
 * The scout's text transport (HTML, XML, a sitemap), one GET with a timeout and a refusal diagnostic.
 *
 * A second inline copy is how `firstOf` came to exist twice with different emptiness rules,
 * which review layer 1 had to fix in both places; one shared fetcher cannot drift from itself.
 *
 * `redirect` is passed to fetch only when given ('manual' makes a 3xx come back with its
 * `location` instead of being followed silently). The scout never sets it.
 *
 * The returned function is the NETWORK half: feeds.mjs `makeFetchText` wraps it with the fixture branch.
 */
export function makeTextFetcher({ headers = {}, redirect = null, wait = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const once = textFetchOnce({ headers, redirect });
  const again = new Map();
  return async (url, opts = {}) => {
    const r = await once(url, opts);
    // A connection that was dropped is asked once more; JSON requests always were. EY's whole list was lost to one on feed run 52031465206.
    // Never after an answer: a refusal is an answer. A host that keeps dropping (iCIMS, offline) is retried RETRIES times in all, not per page.
    if (r.ok || r.status || !DROPPED.test(r.error ?? '')) return r;
    let host; try { host = new URL(url).host; } catch { return r; }
    const n = again.get(host) ?? 0;
    if (n >= RETRIES) return r;
    again.set(host, n + 1);
    await wait(1500);
    return once(url, opts);
  };
}
/** The error texts of a connection that dropped or was never made: the network's fault, and no word from the server. */
export const DROPPED = /UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|ECONNRESET|EPIPE|EAI_AGAIN/;
/** Nobody answered in time. Not asked again a second later like a dropped connection, but a harvest asks the board once more at the end of its queue (2026-12-31: 35 employers' own sites were lost for a night to one slow first answer; most had answered the night before). */
export const SILENT = /ETIMEDOUT|^timeout, no answer/;

function textFetchOnce({ headers, redirect }) {
  return async (url, { binary = false } = {}) => {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
      const res = await netFetch(url, {
        signal: ctl.signal,
        headers: {
          'user-agent': SCOUT_UA,
          accept: binary ? '*/*' : 'text/html,application/xhtml+xml,application/xml',
          ...headers,
        },
        // Only when a caller asks. `redirect: 'manual'` is for the relevance audit, which checks
        // robots.txt on every hop itself; every other caller keeps the default and is unchanged.
        ...(redirect ? { redirect } : {}),
      });
      if (!res.ok) {
        /**
         * The timer is deliberately still armed here: reading a refusal's body is a second network
         * wait, and a server that stalls it would otherwise hang the whole scout job (25 minute
         * timeout, writes nothing) over a page we already know we cannot use.
         *
         * A refusal says WHO refused. Status alone cannot tell a Cloudflare challenge from a 403
         * the origin itself issued, and the next step differs completely. So the failure carries
         * the headers that identify the answerer and the first 500 bytes of the body (WP-0.4's
         * detail_blocked diagnostic). Additive: every existing caller reads `ok`, `status` and
         * `error` exactly as before.
         */
        let head = '';
        try { head = (await res.text()).slice(0, 500); } catch { /* an unreadable body is no body */ }
        clearTimeout(timer);
        const kept = {};
        for (const k of REFUSAL_HEADERS) { const v = res.headers.get(k); if (v) kept[k] = v.slice(0, 160); }
        // A redirect that was NOT followed (the relevance audit asks for redirect:'manual') carries
        // its destination, so the caller can check robots.txt on the next hop and decide.
        const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
        return { ok: false, status: res.status, error: `HTTP ${res.status}`, headers: kept, head, ...(location ? { location } : {}) };
      }
      clearTimeout(timer);
      const buffer = Buffer.from(await withBody(ctl, () => res.arrayBuffer()));
      return { ok: true, status: res.status, buffer, text: buffer.toString('utf8') };
    } catch (e) {
      return { ok: false, status: 0, error: networkErrorText(e) };
    }
  };
}

/* ───────────────────────────────────────────────────────── the one robots question for feed modules */

/**
 * Ask the robots gate about one URL. `fetchText` (a feed's own text fetcher) or `fetchImpl` (an already adapted fetcher)
 * carries the robots.txt request, so under fixtures the gate reads the same fixture the feed reads; with neither, the
 * gate fetches through `netFetch`. `check` is the injected gate for the modules whose callers pass one in (gem, bamboohr).
 * Returns the gate's verdict object unchanged.
 */
export async function robotsGate(url, { fetchText = null, fetchImpl = null, check = checkRobots } = {}) {
  const impl = fetchImpl ?? (fetchText ? robotsFetchImpl(fetchText) : null);
  return check(url, impl ? { fetchImpl: impl } : {});
}

/** The verdict when robots.txt says no to this URL, otherwise null (`unknown` is not a refusal, as everywhere else). */
export async function robotsDeclined(url, opts = {}) {
  const g = await robotsGate(url, opts);
  return g.verdict === 'disallowed' ? g : null;
}

/* ───────────────────────────────────────────────────────── the board sweep's robots-gated reads */

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Robots-gated GET returning parsed JSON, with a bounded retry on 429 and 5xx. The board sweep's network seam. */
/** Seconds a `Retry-After` header asks for (a number of seconds or an HTTP date), or null. The ONE parser: the harvest reads it to cool a host down (plan 97, build session 3, item A2). */
export function retryAfterSeconds(value, nowMs = Date.now()) {
  if (value == null || value === '') return null;
  const n = Number(value); if (Number.isFinite(n) && n >= 0) return Math.round(n);
  const t = Date.parse(value); return Number.isNaN(t) ? null : Math.max(0, Math.round((t - nowMs) / 1000));
}

/** `retryOn429: false` makes a 429 final for the call: it is returned at once with the server's own Retry-After (a refusal is not retried through). */
export async function gatedFetchJson(url, { method = 'GET', body = null, headers = {}, timeoutMs = 25_000, retries = 2, retryOn429 = true } = {}) {
  const gate = await checkRobots(url);
  if (gate.verdict === 'disallowed') return { status: 0, robots: 'disallowed', error: gate.reason };
  let last = { status: 0, error: 'no attempt' };
  for (let a = 0; a <= retries; a++) {
    if (a) await sleep(Math.min(8000, 700 * 2 ** a) + Math.floor(Math.random() * 300));
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await netFetch(url, { method, signal: ctl.signal, headers: { 'user-agent': SCOUT_UA, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
      // A failing answer's body is read while the timer is still armed, so a server that stalls its error page cannot hang the run.
      const ev = res.ok ? null : failEvidence(res, await bodyOf(res));
      clearTimeout(timer);
      const meta = answerMeta(res, gate);
      if (res.status === 429 && !retryOn429) return { status: 429, error: 'HTTP 429', retryAfter: res.headers.get('retry-after'), retryAfterSec: retryAfterSeconds(res.headers.get('retry-after')), fail_evidence: ev, ...meta };
      if (res.status === 429 || res.status >= 500) { last = { status: res.status, error: `HTTP ${res.status}`, retryAfter: res.headers.get('retry-after'), retryAfterSec: retryAfterSeconds(res.headers.get('retry-after')), ...(ev ? { fail_evidence: ev } : {}), ...meta }; continue; }
      if (!res.ok) return { status: res.status, error: `HTTP ${res.status}`, fail_evidence: ev, ...meta };
      const text = await withBody(ctl, () => res.text());
      try { return { status: res.status, data: JSON.parse(text), ...meta }; } catch { return { status: res.status, error: 'response was not JSON', fail_evidence: { headers: {}, head: text.slice(0, 1000) }, ...meta }; }
    } catch (e) {
      clearTimeout(timer);
      last = { status: 0, error: networkErrorText(e, timeoutMs) };
    }
  }
  return last;
}

/** What a request for text takes: any of it. "text/html" alone was answered 406 by servers asked for their site map (careers.uoregon.edu, the Findly file host, 2026-12-29). */
export const ANY_TEXT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

/** Robots-gated GET returning text. A host that does not resolve is reported as `dns`, because for iCIMS it means "no such portal". */
export async function gatedFetchText(url, { timeoutMs = 25_000, accept = ANY_TEXT, listOnly = false, form = null } = {}) {   // form: the fields of the page's own form, sent as the page sends them (Taleo's older list). listOnly: ask for the list without the page around it, as the page's own script does (governmentjobs.com, 18 KB in place of 441)
  const gate = await checkRobots(url);
  if (gate.verdict === 'disallowed') return { status: 0, robots: 'disallowed', error: gate.reason };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await netFetch(url, { ...(form ? { method: 'POST', body: new URLSearchParams(form).toString() } : {}), signal: ctl.signal, headers: { 'user-agent': SCOUT_UA, accept, ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), ...(listOnly ? { 'x-requested-with': 'XMLHttpRequest' } : {}) } });
    clearTimeout(timer);
    // A packed file (careers.xml.gz) that the server sends as it lies there, without saying it is packed, is unpacked here (2027-01-01: JobScore's map arrived as 53 KB of noise).
    const body = await withBody(ctl, async () => { if (!/\.gz$/.test(new URL(url).pathname) || !res.arrayBuffer) return res.text(); const b = Buffer.from(await res.arrayBuffer()); return (b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b).toString('utf8'); });
    let refusal = null;
    if (res.status === 429 || res.status === 403) {
      const kept = {}; for (const k of REFUSAL_HEADERS) { const v = res.headers.get(k); if (v) kept[k] = v.slice(0, 160); }
      for (const [k, v] of res.headers) if (/^(x-ratelimit|ratelimit|x-rate)/i.test(k)) kept[k] = String(v).slice(0, 80);
      refusal = { headers: kept, head: body.replace(/\s+/g, ' ').slice(0, 160) };
    }
    return { status: res.status, text: body, final_url: res.url, redirected: res.redirected === true, robots_verdict: gate.verdict ?? null, ...(refusal ? { refusal } : {}), ...(res.status >= 400 ? { fail_evidence: failEvidence(res, body) } : {}), ...(res.status === 429 ? { retryAfter: res.headers.get('retry-after'), retryAfterSec: retryAfterSeconds(res.headers.get('retry-after')) } : {}) };
  } catch (e) {
    clearTimeout(timer);
    const code = e?.cause?.code ?? e?.code ?? null;
    return { status: 0, error: networkErrorText(e, timeoutMs), ...(code ? { code } : {}), ...(['ENOTFOUND', 'EAI_AGAIN'].includes(code) ? { dns: true } : {}) };
  }
}

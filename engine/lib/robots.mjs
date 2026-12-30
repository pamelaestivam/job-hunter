/**
 * robots.mjs, a real robots.txt implementation, used as a hard gate.
 *
 * The coach's ruling, 2026-08-15: *"you should implement and make it robust, not fall short
 * or leave weakness."* So this is not a token gesture that fetches the file and shrugs.
 *
 * The distinction this gate encodes, and it is the whole ethical spine of the coverage
 * programme: **resolving a technical barrier is the job; overriding a stated wish is not.**
 * A careers API that is undocumented, awkwardly shaped, or hidden behind a page token is a
 * technical barrier and we route through it. A `Disallow` line is the employer saying, in
 * the one standard machine-readable way available to them, that they do not want automated
 * requests on that path. That is not a barrier to solve. That employer stays on a manual
 * link and the coverage ledger records why, in public, where the candidate can see it.
 *
 * Implementation notes, because the naive versions of this are all subtly wrong:
 *
 * - **Group selection is by most-specific match, not first match.** A file with a `*` group
 *   and a `YouWork-JobScout` group must apply the latter to us and ignore the former
 *   entirely. Merging them, or taking whichever appeared first, is the common bug.
 * - **Longest matching rule wins, and Allow beats Disallow on an equal-length tie.** That
 *   is what lets `Disallow: /api/` plus `Allow: /api/careers` mean what it obviously means.
 *   A first-match-wins implementation gets this backwards.
 * - **`*` and `$` are real syntax.** `Disallow: /*.json$` is common and a substring match
 *   would ignore it completely.
 * - **A missing robots.txt is permissive; an unreachable one is not the same thing.** 404
 *   means no restrictions, which is what the standard says. A 5xx or a timeout means we do
 *   not know, and "we do not know" must not silently read as "go ahead" on a programme
 *   whose entire premise is not pretending absence is evidence.
 */

import { netFetch, networkErrorText, withBody } from './net-client.mjs';

const UA_TOKEN = 'youwork-jobscout';
const CACHE = new Map();   // origin -> parsed rules (or a fetch failure)

/**
 * One robots.txt path pattern as a matcher: `*` is any run of characters, a closing `$` is the end of the path.
 * Read piece by piece and never as a regular expression: `*a*a*a*a*a*b` made one took 21 seconds on a path of 120 letters and hours with two stars more (2026-12-30).
 */
function patternMatcher(pattern) {
  const toEnd = pattern.endsWith('$'); const [first, ...rest] = (toEnd ? pattern.slice(0, -1) : pattern).split('*'); const last = toEnd && rest.length ? rest.pop() : null;
  return path => {
    if (!path.startsWith(first)) return false; let at = first.length; if (toEnd && last === null) return at === path.length;
    for (const piece of rest) { const i = path.indexOf(piece, at); if (i < 0) return false; at = i + piece.length; }
    return last === null || (path.length - last.length >= at && path.endsWith(last));
  };
}

/**
 * Parse a robots.txt body into the rule set that applies to ONE user agent.
 *
 * Returns `{ rules: [{allow, pattern, length, matches}], groupMatched }`.
 */
export function parseRobots(body, agent = UA_TOKEN) {
  const lines = String(body ?? '').split(/\r?\n/);
  const groups = [];      // { agents: [], rules: [] }
  let current = null;
  let lastWasAgent = false;

  for (const raw of lines) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();

    if (field === 'user-agent') {
      // Consecutive User-agent lines share one group; a User-agent after a rule starts a
      // new one. Getting this wrong merges an aggressive group into a permissive one.
      if (!current || !lastWasAgent) { current = { agents: [], rules: [] }; groups.push(current); }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    if (!current) continue;
    lastWasAgent = false;
    if (field === 'allow' || field === 'disallow') {
      // `Disallow:` with an empty value means "nothing is disallowed" and must not become
      // a rule matching every path.
      if (field === 'disallow' && value === '') continue;
      if (value === '') continue;
      current.rules.push({
        allow: field === 'allow',
        pattern: value,
        length: value.length,
        matches: patternMatcher(value),
      });
    }
  }

  const a = agent.toLowerCase();
  // Most specific group wins: an exact-ish match on our token beats the wildcard group,
  // and the wildcard group is used only if nothing names us.
  const named = groups.filter(g => g.agents.some(x => x !== '*' && (a.includes(x) || x.includes(a))));
  const wild = groups.filter(g => g.agents.includes('*'));
  const chosen = named.length ? named : wild;
  return {
    rules: chosen.flatMap(g => g.rules),
    groupMatched: named.length ? 'named' : (wild.length ? 'wildcard' : 'none'),
  };
}

/**
 * Is `path` allowed by a parsed rule set?
 *
 * Longest matching pattern wins. On an equal-length tie, Allow wins, which is what makes
 * `Disallow: /api/` + `Allow: /api/careers` behave the way anyone reading it expects.
 */
export function isAllowedBy(parsed, path) {
  let best = null;
  for (const r of parsed.rules) {
    if (!r.matches(path)) continue;
    if (!best || r.length > best.length || (r.length === best.length && r.allow && !best.allow)) {
      best = r;
    }
  }
  if (!best) return { allowed: true, rule: null };
  return { allowed: best.allow, rule: `${best.allow ? 'Allow' : 'Disallow'}: ${best.pattern}` };
}

/**
 * Fetch and cache robots.txt for an origin.
 *
 * `fetchImpl` is injectable so the test suite can exercise every branch of this without a
 * network, which matters: this is a gate, and an untested gate is a gate that fails open.
 */
export async function robotsFor(origin, { fetchImpl = netFetch, agent = UA_TOKEN, timeoutMs = 10_000 } = {}) {
  if (CACHE.has(origin)) return CACHE.get(origin);
  let result;
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    const res = await fetchImpl(`${origin}/robots.txt`, {
      signal: ctl.signal,
      headers: { 'user-agent': agent, accept: 'text/plain' },
    });
    clearTimeout(timer);
    if (!res.ok) await res.body?.cancel?.().catch(() => {});   // an answer nobody reads keeps its connection and its bytes: most hosts have no robots.txt, and a run asks many thousands
    if (res.status === 404 || res.status === 410) {
      result = { ok: true, status: res.status, parsed: { rules: [], groupMatched: 'none' }, note: 'no robots.txt, unrestricted' };
    } else if (res.status >= 500) {
      result = { ok: false, status: res.status, error: `robots.txt returned HTTP ${res.status}` };
    } else if (!res.ok) {
      // 401/403 on robots.txt itself is odd. Treat as unknown rather than permissive.
      result = { ok: false, status: res.status, error: `robots.txt returned HTTP ${res.status}` };
    } else {
      const body = await withBody(ctl, () => res.text());   // the timer above ended with the headers: a server that drips its robots.txt held a reader for ever (2026-12-30)
      result = { ok: true, status: res.status, parsed: parseRobots(body, agent), maps: [...body.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map(m => m[1]).slice(0, 20) };   // the site maps the employer names there
    }
  } catch (e) {
    result = { ok: false, status: 0, error: networkErrorText(e, timeoutMs) || 'robots.txt fetch failed' };
  }
  CACHE.set(origin, result);
  return result;
}

/**
 * The gate itself. Returns `{ allowed, reason, verdict }`.
 *
 * `verdict` is one of `allowed`, `disallowed`, `unknown`. The caller decides what to do with
 * `unknown`, the probe records it and refuses to promote the descriptor; a live scout run
 * treats it as allowed for a host it has already been cleared on, because failing the whole
 * search closed on one flaky robots.txt fetch would be its own kind of silent outage.
 */
export async function checkRobots(url, opts = {}) {
  let u;
  try { u = new URL(url); } catch { return { allowed: false, verdict: 'unknown', reason: 'unparseable URL' }; }
  const r = await robotsFor(u.origin, opts);
  if (!r.ok) return { allowed: false, verdict: 'unknown', reason: r.error };
  const { allowed, rule } = isAllowedBy(r.parsed, u.pathname + u.search);
  return {
    allowed,
    verdict: allowed ? 'allowed' : 'disallowed',
    reason: allowed
      ? (rule ? `permitted by ${rule}` : 'no rule matched this path')
      : `the employer's robots.txt says ${rule} for this path`,
    group: r.parsed.groupMatched,
  };
}

export const _clearRobotsCache = () => CACHE.clear();

/**
 * Adapt a `fetchText(url) -> {ok, status, text}` fetcher into the shape this module expects.
 *
 * This existed as three separate, near-identical copies (here, jsonld-feed.mjs,
 * boq-results-feed.mjs), and two of them were byte-identical: boq-results-feed.mjs was written
 * this session by copying jsonld-feed.mjs's version. Both of their own header comments already
 * describe the exact bug this class of duplication risks: "the gate called the global fetch
 * while the feed used the injected fetcher, so in fixture mode robots.txt was never actually
 * consulted and every robots test passed for the wrong reason." A gate is the last thing that
 * should have two copies of its own adapter drifting apart.
 *
 * httpjson.mjs keeps its OWN separate copy: it adapts `req()`, whose response shape (`data`/
 * `raw`, JSON-parsed) is genuinely different from `fetchText`'s (`text`), so merging that one in
 * would require call-site changes for no shared behaviour, not a real deduplication.
 */
export function robotsFetchImpl(fetchText) {
  return async (url) => {
    const r = await fetchText(url);
    return { status: r.ok ? (r.status ?? 200) : (r.status ?? 0), ok: !!r.ok, text: async () => r.text ?? '' };
  };
}

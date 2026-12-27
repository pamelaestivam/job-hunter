#!/usr/bin/env node
/**
 * probe.mjs, turn an endpoint hypothesis into committed evidence.
 *
 *   node probe.mjs                     probe every candidate + every live httpjson entry
 *   node probe.mjs --only=microsoft,amazon
 *   node probe.mjs --live-only         re-verify descriptors already in the registry
 *
 * Needs outbound internet. The full monthly run is `evidence.yml` in the public repository (free minutes, no key); `--only=<id>` runs
 * from a session, whose network has been open since 2026-11-04.
 *
 * ## Why this file is the centre of the coverage programme
 *
 * The programme rests on a claim: that Google, Apple, Microsoft, Amazon, TikTok, Uber and
 * LinkedIn all serve their own careers JSON, and that we can therefore stop treating them as
 * unreachable. That claim was assembled from recall. Recall is not evidence, and a wrong
 * endpoint shape does not announce itself, it shows up months later as an employer that
 * quietly contributes nothing, which is precisely the failure this whole programme exists
 * to end.
 *
 * So no descriptor is trusted because someone believed it. Each one is probed here, and
 * what it actually returned is written to `data/probes/<date>.json` and committed:
 * HTTP status, the robots.txt verdict, whether the mapped root path resolved to an array,
 * the posting count, three real sample titles, and how many of a sample landed inside her
 * commute box. Only a descriptor with that evidence behind it is promoted into the registry.
 *
 * An employer whose robots.txt disallows the path is recorded as `disallowed` and stays a
 * manual link permanently. That is not a failure to route around.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRobots } from './lib/robots.mjs';
import { netFetch, SCOUT_UA, withoutIdentity } from './lib/net-client.mjs';
import { resolveRoot, resolvePath, template, templateBody, normalisePostedAt, normaliseLocations, cookieHeaderFrom, extractTokenFromHtml, tokenFromHeaders, enrichViaDescriptor, isPresent , deadCareersPage } from './lib/httpjson.mjs';
import {
  extractApiCandidates, extractScriptSources, extractEmbeddedState, extractJsonLdJobs,
  extractMicrodataJobs,
  extractSitemaps, countUrlLiterals, countUrlLiteralSample, looksLikeScriptUrl,
  extractUrlLiterals, pickJobListLink, endpointNamesJobs, namesABoard, requisitionLinks, placeholderContext,
  placeholderIdentifier, assignmentsOf, searchParamHints,
} from './lib/endpoint-discovery.mjs';
import { describeJobPostingShape, describeShapeLine } from './lib/microdata.mjs';
import { fingerprintPlatform, descriptorFor, RECOGNISED_BUT_UNREAD, registrableDomain, careersEvidenceHaystack } from './lib/ats-platforms.mjs';
import { fingerprintAts } from './lib/ats-fingerprint.mjs';
import { classifyLocation, VERDICT } from './lib/geo.mjs';
import { listViaJsonLd } from './lib/jsonld-feed.mjs';
import { listViaBoqResults } from './lib/boq-results-feed.mjs';
import { mergeProbeResults } from './lib/probe-merge.mjs';
import { surveyRobots, ROBOTS_QUESTIONS, closureQuestions, holdLostRefusals } from './lib/robots-survey.mjs';
import { searchTermsFor } from './scout.mjs';
import { dataPath } from './lib/store.mjs';
import { writeFileAtomic } from './lib/atomic-write.mjs';
import { loadCoreRegistry } from './lib/registry.mjs';
import { loadData } from './lib/loaders.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { profilePath } from './lib/paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// Set by main() from its argv, and read by probeJsonLd, which is several calls below main: --no-investigate.
const CLI = { noInvestigate: false };

const UA = SCOUT_UA;   // the one definition lives in lib/net-client.mjs
const sleep = ms => new Promise(r => setTimeout(r, ms));
const politePause = () => sleep(300 + Math.floor(Math.random() * 300));

async function raw(url, { method = 'GET', body, headers = {}, http2 = false } = {}) {
  /**
   * HTTP/2, when a descriptor asks for it.
   *
   * Node's fetch is undici and undici negotiates HTTP/1.1. A growing number of origins behind
   * modern CDNs answer 1.1 with a 403 and serve the identical request over h2, because a client
   * that cannot speak h2 in 2026 is a signal in itself. Tesla is the case: every path on
   * www.tesla.com answers 403 to us including /robots.txt, and a 403 is NOT a Disallow, rule 8
   * is about an employer stating a wish in the one machine-readable way they have, and we have
   * been unable to read the file at all. What we have is a transport refusal, which is the thing
   * this programme routes through.
   *
   * Opt-in per descriptor rather than global, because h2 costs a connection setup per request
   * here (no pooling) and every board that answers today answers fine over 1.1.
   */
  if (http2) {
    const { fetchHttp2 } = await import('./lib/http2.mjs');
    const r = await fetchHttp2(url, { method, body, headers: withoutIdentity(headers) });
    let data = null;
    try { data = JSON.parse(r.text); } catch { /* not JSON, that is itself the finding */ }
    return {
      status: r.status, ok: r.ok, data, text: r.text, raw: r.text, bytes: r.bytes,
      protocol: 'h2', error: r.error,
      headers: Object.fromEntries(Object.entries(r.headers ?? {}).filter(([k]) => !k.startsWith(':'))),
    };
  }
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20_000);
    const res = await netFetch(url, {
      method, signal: ctl.signal,
      headers: {
        'user-agent': UA, accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}), ...withoutIdentity(headers),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    clearTimeout(timer);
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* not JSON, that is itself the finding */ }
    return {
      status: res.status, ok: res.ok, data, text, bytes: text.length,
      // `raw` is what lib/httpjson.mjs reads for the body-as-token and HTML-token paths, and
      // this fetcher called the same field `text`. Any descriptor probed through here with an
      // `extract_body` or `extract_html` prelude step would therefore have been graded dead on
      // a route that works perfectly under scout. Probe and scout must judge a descriptor by
      // the same reading of the same response, or the evidence certifies something else.
      raw: text,
      // The final URL after redirects. `investigate()` computed its origin from the URL we
      // ASKED for, so careers.google.com/jobs/results/ (which 302s to www.google.com) had
      // every root-relative bundle path absolutised against a host that does not serve them.
      url: res.url || url,
      cookies: typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [],
      // On a 401 these are the whole diagnosis. Apple's search route has answered 401 since
      // 2026-08-15 and four token paths were tried against it without once recording what the
      // server said it wanted.
      response_headers: Object.fromEntries(
        [...res.headers].filter(([k]) => /^(www-authenticate|x-|retry-after|content-type|location|set-cookie)/i.test(k))),
    };
  } catch (e) {
    return { status: 0, ok: false, data: null, text: '', error: e.message, cookies: [], response_headers: {} };
  }
}

/**
 * Probe a rung-3 (sitemap + JSON-LD) descriptor.
 *
 * Graded on exactly the same bar as an API descriptor: it has to yield mapped ids, titles and
 * apply URLs, and it has to actually reach her commute box. A standard being cooperative is not
 * a reason to trust it without evidence.
 */
async function probeJsonLd(entry, descriptor) {
  const started = Date.now();
  const fetchText = async (url, { binary = false } = {}) => {
    await politePause();
    const r = await raw(url, { headers: { accept: binary ? '*/*' : 'text/html,application/xml,text/plain' } });
    return { ok: r.ok, status: r.status, text: r.text, buffer: Buffer.from(r.text ?? ''), error: r.error };
  };
  const jobShape = (c, f) => ({ company_id: c.id, company: c.name, source: 'jsonld', ...f });
  // SPREAD the descriptor, then override only what the probe deliberately changes.
  //
  // This used to hand-copy six named fields, and the bug it causes has now happened twice.
  // First `sitemap_candidates` was dropped, so Google fell back to robots.txt every round
  // despite being configured otherwise. Then `page_format` was dropped, so the boq reader
  // built for Google never ran and the probe reported "no JobPosting" on a page whose posting
  // it was carrying the code to read.
  //
  // Both times the probe tested something OTHER than the descriptor it was given, and reported
  // the result as if it had. An allowlist of fields is wrong here by construction: every new
  // descriptor capability has to be remembered in a second place, and forgetting is silent.
  const c = {
    id: entry.id, name: entry.name, ats: 'jsonld',
    descriptor: {
      ...descriptor,
      max_sitemaps: descriptor.max_sitemaps ?? 4,
      // Probe a small sample, not the board. The question here is "does this work", and the
      // answer does not need 120 page fetches to be conclusive.
      max_pages_per_run: descriptor.probe_sample ?? 5,
    },
  };
  let r;
  try {
    r = await listViaJsonLd(c, {}, fetchText, jobShape);
  } catch (e) {
    return { verdict: 'jsonld_error', error: e.message, ms: Date.now() - started };
  }
  const base = { url: descriptor.origin, robots: r.robots ?? null, ms: Date.now() - started };
  if (!r.ok) {
    const disallowed = /robots\.txt disallows/.test(r.error ?? '');
    return { ...base, verdict: disallowed ? 'disallowed' : 'jsonld_failed', error: r.error };
  }
  if (!r.jobs.length) {
    /**
     * The sitemap works and the pages render client-side. That is not a dead end, it is a
     * DIFFERENT question, and the answer is on the page we just fetched.
     *
     * A client-rendered requisition page calls something to fill itself in, and whatever it
     * calls is named in that page's markup or in the bundles it loads. The investigation that
     * would find it runs against `careers_url`, which is the careers LANDING page, the one
     * page on the whole site that does not carry a requisition's API call. So the tool was
     * looking in the only place the answer could not be.
     *
     * ServiceNow earned this. Its sitemap yields 491 requisition URLs and our pattern matches
     * every one, so the route is fine and the markup is simply absent; meanwhile its Workday
     * descriptor answers 422 and the ledger has spent two rounds on tenant-case theories. The
     * requisition ids are 15-digit `744000…`, which is the Oracle Recruiting Cloud shape this
     * repo already reads for Oracle itself. Investigating one requisition page asks the site
     * which host it talks to instead of guessing at a tenant.
     */
    const reqUrl = r.failed_urls?.[0] ?? r.sampled_urls?.[0] ?? null;
    let requisitionInvestigation = null;
    if (reqUrl && !CLI.noInvestigate) {
      requisitionInvestigation = await investigate(reqUrl);
    }
    return {
      ...base, verdict: 'empty',
      error: `sitemap resolved but no JobPosting markup was found (${r.truncated_reason ?? r.note ?? 'no detail'})`,
      requisition_investigated: reqUrl,
      requisition_investigation: requisitionInvestigation,
    };
  }
  const mapped = r.jobs.map(j => ({
    ats_id: j.ats_id, title: j.title, location: j.location_raw, posted_at: j.posted_at, apply_url: j.apply_url,
  }));
  const withId = mapped.filter(m => m.ats_id).length;
  const withTitle = mapped.filter(m => m.title).length;
  const withUrl = mapped.filter(m => m.apply_url).length;
  let inBox = 0;
  for (const m of mapped) {
    if (!m.location?.length) continue;
    if (classifyLocation(m.location).verdict === VERDICT.IN_BOX) inBox++;
  }
  const essentialsOk = withId >= mapped.length * 0.9 && withTitle >= mapped.length * 0.9 && withUrl >= mapped.length * 0.9;
  return {
    ...base,
    verdict: essentialsOk ? 'ok' : 'partial_mapping',
    // Rung 3 reads the WHOLE board and filters with our own geo gate by construction, there
    // is no server-side location query to be dead. Declared, not accidental.
    location_filter: 'client_side',
    count: r.jobs.length,
    urls_known: r.urls_known ?? null,
    mapping: {
      sampled: mapped.length, with_ats_id: withId, with_title: withTitle,
      with_apply_url: withUrl, with_location: mapped.filter(m => m.location?.length).length,
      in_box_of_sampled: inBox,
    },
    samples: mapped.slice(0, 3),
    ...(r.truncated ? { note: r.truncated_reason } : {}),
  };
}

/**
 * Probe a rung-2.5 results page: one request returning a whole page of jobs plus a total.
 *
 * ## The assertion that matters here is not "did it answer"
 *
 * Google's old route answered perfectly and published nothing, because it was reading 120 of a
 * 3,605-URL worldwide sitemap. A probe that only asks "did rows come back, and did they map"
 * would have graded that route `ok` every round, and did.
 *
 * So this grades the SURFACE, not just the mapping. It records `reported_total`, the server's
 * own count for the query it sent, beside the rows it read. That is the number an owner measured
 * by hand (role Marketing, where Mountain View, 205 matched) and it is the only instrument that
 * can tell the difference between "this employer has nothing in her box" and "we looked at 3%
 * of the board". A route that returns rows but cannot report a total is graded `partial_surface`
 * rather than `ok`, because an unmeasurable read is exactly what we are trying to stop shipping.
 */
async function probeBoqResults(entry, descriptor) {
  const started = Date.now();
  const fetchText = async (url, { binary = false } = {}) => {
    await politePause();
    const r = await raw(url, {
      headers: {
        accept: binary ? '*/*' : 'text/html,application/xhtml+xml,application/xml',
        'accept-language': 'en-US,en;q=0.9',
      },
    });
    return { ok: r.ok, status: r.status, text: r.text, buffer: Buffer.from(r.text ?? ''), error: r.error };
  };
  const jobShape = (c, f) => ({ company_id: c.id, company: c.name, source: 'boqresults', ...f });
  const c = {
    id: entry.id, name: entry.name, ats: 'boqresults',
    descriptor: {
      ...descriptor,
      // Two pages is enough to answer "does this surface work and does it paginate". The
      // question is not "read the board", and 1.3MB a page means a probe that read the board
      // would cost more than the search it is grading.
      max_pages_per_query: descriptor.probe_pages ?? 2,
      max_pages_total: descriptor.probe_pages ?? 2,
      queries: (descriptor.queries ?? ['marketing']).slice(0, 1),
      locations: (descriptor.locations ?? ['']).slice(0, 1),
    },
  };
  let r;
  try {
    r = await listViaBoqResults(c, {}, fetchText, jobShape, { classifyLocation, VERDICT });
  } catch (e) {
    return { verdict: 'boqresults_error', error: e.message, ms: Date.now() - started };
  }
  const base = { url: descriptor.origin, robots: r.robots ?? null, ms: Date.now() - started };
  if (!r.ok) {
    const disallowed = /robots\.txt disallows/.test(r.error ?? '');
    return { ...base, verdict: disallowed ? 'disallowed' : 'boqresults_failed', error: r.error };
  }
  if (!r.jobs.length) {
    return { ...base, verdict: 'empty', error: r.error ?? 'the results page answered but carried no recognisable requisition' };
  }
  const mapped = r.jobs.map(j => ({
    ats_id: j.ats_id, title: j.title, location: j.location_raw, posted_at: j.posted_at, apply_url: j.apply_url,
  }));
  const withId = mapped.filter(m => m.ats_id).length;
  const withTitle = mapped.filter(m => m.title).length;
  const withUrl = mapped.filter(m => m.apply_url).length;
  let inBox = 0;
  for (const m of mapped) {
    if (!m.location?.length) continue;
    if (classifyLocation(m.location).verdict === VERDICT.IN_BOX) inBox++;
  }
  const essentialsOk = withId >= mapped.length * 0.9 && withTitle >= mapped.length * 0.9 && withUrl >= mapped.length * 0.9;
  const reportedTotal = r.per_query?.[0]?.reported ?? null;
  return {
    ...base,
    // A route whose total cannot be read is not ready to replace one we already have, however
    // well it maps: we would be swapping a measurable under-read for an unmeasurable one.
    verdict: !essentialsOk ? 'partial_mapping' : (reportedTotal == null ? 'partial_surface' : 'ok'),
    // The results page filters by location SERVER-side, which is the entire point of the rung.
    location_filter: c.descriptor.locations?.[0] ? 'server_side' : 'client_side',
    count: r.jobs.length,
    pages_fetched: r.pages_fetched ?? null,
    reported_total: reportedTotal,
    per_query: r.per_query ?? null,
    mapping: {
      sampled: mapped.length, with_ats_id: withId, with_title: withTitle,
      with_apply_url: withUrl, with_location: mapped.filter(m => m.location?.length).length,
      in_box_of_sampled: inBox,
    },
    samples: mapped.slice(0, 3),
    ...(reportedTotal == null
      ? { note: 'rows read but no total match count could be recognised, so this read cannot be measured against the board' }
      : {}),
    ...(r.truncated ? { truncated_reason: r.truncated_reason } : {}),
  };
}

/** Probe one descriptor once. Never throws, a dead endpoint is a finding, not a crash. */
async function probeDescriptor(entry, descriptor, searchTerms) {
  if (descriptor.descriptor_kind === 'jsonld' || descriptor.kind === 'jsonld') {
    return probeJsonLd(entry, descriptor);
  }
  if (descriptor.descriptor_kind === 'boqresults' || descriptor.kind === 'boqresults') {
    return probeBoqResults(entry, descriptor);
  }
  const started = Date.now();
  const term = descriptor.probe_term ?? searchTerms[0] ?? 'marketing';
  const pag = descriptor.pagination ?? {};
  const ctx = { term, page: pag.start ?? 1, offset: 0, size: pag.size ?? 20, cursor: null };

  let url;
  try {
    const u = new URL(template(descriptor.endpoint.url, ctx));
    for (const [k, v] of Object.entries(descriptor.endpoint.query ?? {})) {
      const val = template(String(v), ctx);
      if (/^\{\w+\}$/.test(val)) continue;
      u.searchParams.set(k, val);
    }
    url = u.toString();
  } catch (e) {
    return { verdict: 'bad_descriptor', error: `could not build a URL: ${e.message}` };
  }

  // ── robots.txt first, always ─────────────────────────────────────────────────────
  const robots = await checkRobots(url);
  if (robots.verdict === 'disallowed') {
    return {
      verdict: 'disallowed', url, robots,
      note: 'The employer states in robots.txt that it does not want automated requests on '
        + 'this path. This is a stated wish, not a technical barrier. This employer stays a '
        + 'manual link and the coverage ledger says so.',
    };
  }

  // ── optional prelude (page token) ────────────────────────────────────────────────
  let extraHeaders = {};
  let tokenNote = null;
  const preludeSteps = descriptor.prelude
    ? (Array.isArray(descriptor.prelude) ? descriptor.prelude : [descriptor.prelude])
    : [];
  if (preludeSteps.length > 1) {
    // Chain: visit each step in order, carry cookies forward, take the token from whichever
    // step declares one. See the note in httpjson.mjs. Apple mints its session on the search
    // PAGE and its token at a different URL, so no single-step prelude could reach both.
    const jar = [];
    const trace = [];
    for (const p of preludeSteps) {
      await politePause();
      const cookie = cookieHeaderFrom(jar);
      const pr = await raw(template(p.url, {}), {
        method: p.method ?? 'GET',
        headers: {
          ...(cookie ? { cookie } : {}),
          ...(p.accept_html ? { accept: 'text/html,application/xhtml+xml' } : {}),
          ...(p.headers ?? {}),
        },
      });
      jar.push(...(pr.cookies ?? []));
      const ok2xx = pr.status >= 200 && pr.status < 300;
      let tok = null;
      if (ok2xx && !p.cookies_only) {
        tok = p.extract ? resolvePath(pr.data, p.extract) : null;
        if (!tok && p.extract_body) {
          const body = String(pr.text ?? '').trim();
          if (body && body.length <= 512 && !/^\s*</.test(body)) tok = body;
        }
        if (!tok && p.extract_header) {
          tok = tokenFromHeaders(pr.response_headers, p.extract_header);
        }
        if (!tok && p.extract_html) {
          tok = extractTokenFromHtml(pr.text, typeof p.extract_html === 'string' ? p.extract_html : null);
        }
        if (!tok && p.extract_cookie) {
          for (const line of pr.cookies ?? []) {
            const pair = String(line).split(';')[0] ?? '';
            const i = pair.indexOf('=');
            if (i > 0 && pair.slice(0, i).trim() === p.extract_cookie) { tok = pair.slice(i + 1).trim(); break; }
          }
        }
      }
      if (tok && p.header) extraHeaders[p.header] = String(tok);
      trace.push({
        url: p.url, status: pr.status,
        cookies_set: (pr.cookies ?? []).map(c => String(c).split('=')[0]),
        token_obtained: Boolean(tok),
        ...(ok2xx ? {} : { body_hint: pr.text ? String(pr.text).slice(0, 160) : null }),
      });
      if (!ok2xx && !p.optional) {
        return { verdict: 'prelude_failed', url, robots, error: `chain step ${trace.length} answered ${pr.status}`, chain: trace };
      }
    }
    const cookie = cookieHeaderFrom(jar);
    if (cookie) extraHeaders.cookie = cookie;
    tokenNote = { chain: trace, cookie_sent: Boolean(cookie), headers_set: Object.keys(extraHeaders).filter(h => h !== 'cookie') };
  } else if (descriptor.prelude) {
    await politePause();
    const p = descriptor.prelude;
    const pr = await raw(template(p.url, {}), { method: p.method ?? 'GET' });
    // Three ways a token endpoint hands over a token, matching httpjson.mjs. Only the first
    // existed, so a plain-text CSRF body (an entirely ordinary design) read as "no value at
    // the extract path" and the route was written off.
    let token = p.extract ? resolvePath(pr.data, p.extract) : null;
    if (!token && p.extract_body && pr.status >= 200 && pr.status < 300) {
      const body = String(pr.text ?? '').trim();
      if (body && body.length <= 512 && !/^\s*</.test(body)) token = body;
    }
    if (!token && p.extract_cookie) {
      for (const line of pr.cookies ?? []) {
        const pair = String(line).split(';')[0] ?? '';
        const i = pair.indexOf('=');
        if (i > 0 && pair.slice(0, i).trim() === p.extract_cookie) { token = pair.slice(i + 1).trim(); break; }
      }
    }
    // The session the token was minted against travels with it whether or not a token was
    // found. A CSRF token sent without its cookie is the textbook 401, and that is the exact
    // symptom Apple has been showing.
    const cookie = cookieHeaderFrom(pr.cookies);
    if (cookie) extraHeaders.cookie = cookie;

    if (p.cookies_only) {
      // Graded on what it was asked to do: establish a session, not mint a token.
      tokenNote = cookie
        ? { endpoint: p.url, obtained: true, cookies_only: true, cookie_sent: true }
        : { endpoint: p.url, obtained: false, cookies_only: true, note: `answered ${pr.status} but set no cookie` };
      if (!cookie && !p.optional) {
        return {
          verdict: 'prelude_failed', url, robots,
          error: `cookies_only prelude answered ${pr.status} but set no cookie`,
          prelude_response_headers: pr.response_headers ?? null,
        };
      }
    } else if (!token) {
      const why = (pr.status >= 200 && pr.status < 300)
        ? `token endpoint answered ${pr.status} but carried no token `
          + `(tried ${[p.extract && `path "${p.extract}"`, p.extract_body && 'body', p.extract_cookie && `cookie "${p.extract_cookie}"`].filter(Boolean).join(', ') || 'nothing: no extractor declared'})`
        : `token endpoint answered ${pr.status}${pr.error ? ` (${pr.error})` : ''}`;
      if (!p.optional) {
        return {
          verdict: 'prelude_failed', url, robots, error: why,
          prelude_response_headers: pr.response_headers ?? null,
          prelude_cookies: (pr.cookies ?? []).map(c => String(c).split('=')[0]),
          prelude_body_hint: pr.text ? String(pr.text).slice(0, 200) : null,
        };
      }
      // `optional` exists so we can still LEARN what the search route says when the token step
      // fails. httpjson.mjs already honoured it; this file did not, so the optional variant
      // short-circuited exactly like the mandatory one and told us nothing new. Apple burned a
      // whole round on that.
      tokenNote = {
        endpoint: p.url, obtained: false, note: `${why}, continuing without it, as declared`,
        response_headers: pr.response_headers ?? null,
        cookies_seen: (pr.cookies ?? []).map(c => String(c).split('=')[0]),
        body_hint: pr.text ? String(pr.text).slice(0, 200) : null,
      };
    } else {
      extraHeaders[p.header] = String(token);
      tokenNote = { endpoint: p.url, header: p.header, obtained: true, cookie_sent: Boolean(cookie) };
    }
  }

  await politePause();
  // `templateBody`, not `template` over a JSON string. This is the FOURTH place probe and the
  // adapter read the same descriptor differently, and TikTok is the measured cost: the server
  // answered `400 json: cannot unmarshal string into Go struct field BizListJobPostReq.limit of
  // type int32`, because `"limit": "{size}"` substituted to the STRING "100" with its quotes
  // intact. lib/httpjson.mjs has kept numeric placeholders numeric since 2026-08-16 precisely
  // so that Go and Java backends stop rejecting our bodies; this file was still doing it the
  // old way, so it graded a correct descriptor as broken.
  const body = descriptor.endpoint.body
    ? templateBody(descriptor.endpoint.body, ctx)
    : undefined;
  const r = await raw(url, {
    method: descriptor.endpoint.method ?? 'GET',
    body,
    headers: { ...(descriptor.endpoint.headers ?? {}), ...extraHeaders },
    // A descriptor may ask for HTTP/2. See raw() for why that is a real question and not a knob.
    http2: descriptor.endpoint.http2 === true,
  });

  const base = {
    url, robots, token: tokenNote, status: r.status, ms: Date.now() - started, bytes: r.bytes ?? 0,
    // Which transport actually answered, recorded so an h2 experiment produces evidence rather
    // than an impression. A 403 over 1.1 and a 403 over h2 are the same number and different
    // conclusions.
    ...(r.protocol ? { protocol: r.protocol } : {}),
    ...(r.error ? { transport_error: r.error } : {}),
  };

  if (!r.ok) {
    // What the server said, not just that it said no. A 401 carrying
    // `www-authenticate` or `{"error":"csrf token missing"}` names its own fix; a bare
    // "HTTP 401" sends the next round back to guessing URLs, which is what happened to
    // Apple four times.
    return {
      ...base, verdict: 'http_error', error: r.error ?? `HTTP ${r.status}`,
      response_headers: r.response_headers ?? null,
      body_hint: r.text ? String(r.text).slice(0, 300) : null,
    };
  }
  if (!r.data) return { ...base, verdict: 'not_json', error: 'responded 200 but the body was not JSON' };

  const rows = resolveRoot(r.data, descriptor.map.root);
  if (!Array.isArray(rows)) {
    // Say what the body DOES contain, so the next iteration of the descriptor is one edit
    // rather than another blind round trip.
    return {
      ...base, verdict: 'wrong_root',
      error: `map.root ${JSON.stringify(descriptor.map.root)} did not resolve to an array`,
      top_level_keys: r.data && typeof r.data === 'object' ? Object.keys(r.data).slice(0, 12) : null,
    };
  }
  if (!rows.length) {
    return { ...base, verdict: 'empty', error: 'the mapped array was empty, wrong query params, or a genuinely empty board' };
  }

  // ── map a sample and judge whether the mapping actually works ────────────────────
  // isPresent is now IMPORTED from lib/httpjson.mjs rather than copy-pasted. The comment this
  // replaced said "a second copy of this predicate that disagrees with the adapter's is how
  // probe and scout diverge, and that has now happened four times", which was true and was
  // its own best argument against staying a second copy.
  const firstOf = (row, p) => {
    for (const path of (Array.isArray(p) ? p : [p])) {
      const v = resolvePath(row, path);
      if (isPresent(v)) return v;
    }
    return undefined;
  };
  const mapped = rows.slice(0, 25).map(row => {
    const id = firstOf(row, descriptor.map.ats_id);
    return {
      ats_id: id == null ? null : String(id),
      title: firstOf(row, descriptor.map.title) ?? null,
      /**
       * Normalised through the ADAPTER's own function, not read raw.
       *
       * This is the second instance of the same defect as the `raw`/`text` mismatch, and it
       * was doing far more damage. Apple's `locations` field is an array of OBJECTS
       * (`{name: "Cupertino", countryName: ..., level: 5}`), and this handed that array
       * straight to classifyLocation, which reads place names. Every row therefore classified
       * as unrecognised and the probe reported `in_box_of_sampled: 0`.
       *
       * On the 2026-08-16 round that produced a flatly wrong verdict. The corrected Apple
       * location filter WORKED: the reported total fell from 2361 to 993 and all 20 sampled
       * rows came back `postLocation-CUP`, Cupertino, inside her box. The probe graded it
       * `location_filter_dead` anyway, and on that evidence the filter would have been
       * reverted as broken.
       *
       * Probe grading a descriptor by a different reading than scout uses is not a cosmetic
       * inconsistency. It is the evidence certifying something other than what will run.
       */
      location: normaliseLocations(firstOf(row, descriptor.map.location)),
      posted_at: normalisePostedAt(firstOf(row, descriptor.map.posted_at)),
      apply_url: descriptor.map.apply_url_template
        ? template(descriptor.map.apply_url_template, { ...row, ats_id: id })
        : (firstOf(row, descriptor.map.apply_url) ?? null),
    };
  });

  const withId = mapped.filter(m => m.ats_id).length;
  const withTitle = mapped.filter(m => m.title).length;
  const withUrl = mapped.filter(m => m.apply_url).length;
  // `.length`, not truthiness: normaliseLocations returns an ARRAY, and an empty array is
  // truthy. Counting it as a location present would report perfect location mapping on a
  // descriptor whose location path resolves to nothing at all.
  const withLoc = mapped.filter(m => m.location?.length).length;

  // How much of this actually lands in her box? A descriptor that works but returns Seattle
  // is a location-parameter bug, and it is far cheaper to see that here than after it has
  // been publishing nothing for a week.
  let inBox = 0;
  for (const m of mapped) {
    if (!m.location?.length) continue;
    const v = classifyLocation(m.location).verdict;
    if (v === VERDICT.IN_BOX) inBox++;
  }

  // Every essential field must map on a clear majority of rows. A descriptor that finds
  // titles but no apply URL is not usable: she cannot apply to a row without a link, and a
  // row without a stable id cannot be tracked across runs at all.
  const essentialsOk = withId >= mapped.length * 0.9 && withTitle >= mapped.length * 0.9 && withUrl >= mapped.length * 0.9;

  // ── and the location parameter has to actually filter ────────────────────────────
  //
  // Caught by the first live probe, 2026-08-15, in this file's own gate. The Amazon
  // descriptor came back `ok`: 100 rows, ids, titles and apply URLs all mapped cleanly on a
  // 25-row sample. **And every sampled role was in Beijing, New York or Sydney.** The
  // `loc_query` parameter was doing nothing, so the descriptor was a correct reader of the
  // wrong board.
  //
  // Promoting it would have been the Workday `appliedFacets: {}` mistake all over again, one
  // layer up: hundreds of requests an hour, a funnel showing `amazon fetched 500, published
  // 0`, and a silent-zero tripwire firing on a descriptor we had just certified. A mapping
  // that works is only half the claim; the other half is that we asked for her commute box
  // and got her commute box.
  //
  // `location_filter_dead` is deliberately a distinct verdict from `partial_mapping`,
  // because the fix is different: the mapping is fine and the QUERY is wrong.
  //
  // A descriptor MAY declare `location_filter: "client_side"`, and that is not a loophole.
  // Amazon's API was probed with three different location expressions on 2026-08-15 and all
  // three returned the global board. The choice is then between reading it globally and
  // filtering with our own geo gate, or leaving a tier-1 employer at zero coverage. Reading
  // it globally is the better answer, but only when it is **stated**, capped, and visible.
  //
  // The gate exists to catch a filter that silently did nothing, not to forbid a deliberate
  // decision. So a declared client-side descriptor passes and carries its real in-box ratio
  // into the evidence, where the cost of that decision stays legible.
  const sampledWithLocation = mapped.filter(m => m.location?.length).length;
  const declaredClientSide = descriptor.location_filter === 'client_side';
  const locationFilters = declaredClientSide
    ? 'client_side'
    : sampledWithLocation === 0
      ? 'unknown'                          // nothing to judge on; the mapping gate covers it
      : (inBox > 0 ? 'held' : 'dead');

  /**
   * Did the SEARCH TERM do anything either?
   *
   * The location gate has a sibling that was missing, and Apple showed why. We sent
   * `query: "marketing manager"` and got back "IN-Business Expert", "IN-Operations Expert",
   * "IN-Business Pro": Apple retail roles in India. Neither the query nor the location filter
   * was applied, and the probe graded the run `ok` because the MAPPING was perfect.
   *
   * That is the same class of failure `location_filter_dead` exists for, one field over, and
   * it is worse: a dead location filter reads the global board, while a dead query reads the
   * global board with no relevance either. Twenty rows of whatever was posted most recently
   * anywhere on earth, scored and ranked as though we had asked for something.
   *
   * The test is deliberately blunt because the failure is blunt. If we sent a real multi-word
   * term and NOT ONE sampled title contains ANY word of it, the query was ignored. A working
   * search returns at least one literal hit in twenty rows; a semantic search that returns
   * zero literal matches on a two-word term is not a case worth protecting against here.
   */
  /**
   * ...but ONLY when the descriptor actually sent one.
   *
   * The paragraph above says "if we SENT a real multi-word term", and nothing checked that we
   * had. `term` is filled in from the search-term list whether or not the descriptor
   * interpolates `{term}` anywhere, so a descriptor that deliberately sends NO query was graded
   * against a term it never used.
   *
   * Measured 2026-08-18. The Eightfold pcsx descriptor omits `query` on purpose: with no search
   * terms there is no per-term offset cap and no vocabulary blind spot, which is the entire
   * reason that route is worth having. Six employers were probed on it; appliedmaterials and
   * lamresearch were graded `query_dead` for behaving exactly as designed, and microsoft,
   * paypal, nvidia and hp only escaped because a sampled title happened to contain "marketing"
   * or "manager". The guard was deciding by luck of the sample in both directions.
   *
   * A board-walk descriptor is a legitimate and deliberate shape, so "we sent no query" is
   * reported as `not_sent`, which it already had a value for.
   */
  const sentTerm = JSON.stringify([descriptor.endpoint?.url, descriptor.endpoint?.query,
    descriptor.endpoint?.body, descriptor.pagination]).includes('{term}');
  const termWords = sentTerm
    ? String(term ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 4)
    : [];
  const titlesText = mapped.map(m => String(m.title ?? '').toLowerCase()).join(' | ');
  const queryFilter = !termWords.length
    ? 'not_sent'
    : (termWords.some(w => titlesText.includes(w)) ? 'held' : 'dead');

  /**
   * And does the DETAIL route actually return a body?
   *
   * The third member of this family, and Apple is why it exists. Its search endpoint mapped
   * 20 of 20 rows on ids, titles, locations and apply URLs, graded `ok`, and carried **zero
   * descriptions**, because the search response holds a teaser and nothing more. A role with
   * no description is scored on its title alone, which is exactly the failure CLAUDE.md item 1
   * names: a labelling req that is really a distributed-systems job.
   *
   * That gap was invisible for the same reason the others were. The probe graded the fields it
   * had thought to look at, so the missing one could not fail. A descriptor that declares a
   * `detail` block is making a claim, and an unmeasured claim is a guess wearing evidence's
   * clothes. Two rows are enough to tell a working route from a 404 or a login wall.
   */
  /**
   * When no description maps, say what the row DID carry.
   *
   * Apple's detail route was a guess and it came back empty, and the honest next step is not a
   * second guess: the standing rule in CLAUDE.md 6b says an approach that fails twice needs a
   * change of altitude, and that Apple already cost five rounds of exactly this.
   *
   * The change of altitude is cheap. The response is in our hands at this moment, so instead of
   * reporting "no description" we report the field names the employer actually sent, and
   * whether any of them looks long enough to BE a description. Half the time the body is
   * already in the list payload under a name nobody mapped, and the other half this proves it
   * is genuinely absent, which is what justifies hunting a detail route at all. Either way the
   * next round starts from the employer's own vocabulary rather than from recall.
   */
  let descriptionGap = null;
  if (descriptor.map.description) {
    const paths = Array.isArray(descriptor.map.description) ? descriptor.map.description : [descriptor.map.description];
    const withBody = rows.slice(0, 25).filter(row => paths.some(p => {
      const v = resolvePath(row, p);
      return typeof v === 'string' && v.length >= 200;
    })).length;
    if (!withBody) {
      const sample = rows[0] ?? {};
      const longFields = Object.entries(sample)
        .filter(([, v]) => typeof v === 'string' && v.length >= 200)
        .map(([k, v]) => ({ field: k, chars: v.length }))
        .sort((a, b) => b.chars - a.chars).slice(0, 6);
      descriptionGap = {
        mapped_paths: paths,
        row_keys: Object.keys(sample).slice(0, 40),
        long_string_fields: longFields,
        verdict: longFields.length ? 'body_is_here_under_another_name' : 'body_absent_from_list_payload',
        note: longFields.length
          ? `the list rows DO carry long text, in ${longFields.map(f => f.field).join(', ')}. `
            + 'Map those before hunting a detail route.'
          : 'no field in the list row is long enough to be a description, so a detail route is '
            + 'genuinely needed. These are the field names the employer sent; the detail route '
            + 'is usually named after one of the id fields among them.',
      };
    }
  }

  let detailProbe = null;
  if (descriptor.detail?.url) {
    const targets = mapped.filter(m => m.ats_id).slice(0, 2);
    const results = [];
    for (const m of targets) {
      const enriched = await enrichViaDescriptor(
        { id: `probe:${entry.id}`, descriptor }, { _enrich: m.ats_id }, raw,
      ).catch(e => ({ _error: String(e?.message ?? e) }));
      await politePause();
      results.push({
        ats_id: m.ats_id,
        chars: enriched?.text ? enriched.text.length : 0,
        locations: enriched?.locations?.length ?? 0,
        ...(enriched?._error ? { error: enriched._error } : {}),
      });
    }
    const withBody = results.filter(x => x.chars >= 200).length;
    detailProbe = {
      url: descriptor.detail.url,
      attempted: results.length,
      with_body: withBody,
      samples: results,
      state: !results.length ? 'no_rows_to_try'
        : withBody === results.length ? 'ok'
          : withBody > 0 ? 'partial'
            : 'dead',
    };
  }

  return {
    ...base,
    verdict: !essentialsOk ? 'partial_mapping'
      : queryFilter === 'dead' ? 'query_dead'
        : locationFilters === 'dead' ? 'location_filter_dead'
          : detailProbe?.state === 'dead' ? 'detail_dead'
            : 'ok',
    ...(detailProbe ? { detail: detailProbe } : {}),
    ...(descriptionGap ? { description_gap: descriptionGap } : {}),
    ...(detailProbe?.state === 'dead' ? {
      error: `the list mapping is correct but the DETAIL route returned no body on `
        + `${detailProbe.attempted} tried rows (${descriptor.detail.url}). Every role from this `
        + 'employer would be scored on its title alone. Find the real detail route, or drop the '
        + 'detail block so the gap is visible rather than silently empty.',
    } : {}),
    location_filter: locationFilters,
    query_filter: queryFilter,
    ...(queryFilter === 'dead' ? {
      error: `the mapping is correct but the SEARCH TERM did nothing: not one of ${mapped.length} `
        + `sampled titles contains any word of "${term}". The board is being read unfiltered and `
        + 'unranked, which is worse than a dead location filter, not better.',
    } : {}),
    count: rows.length,
    total_reported: Number(firstOf(r.data, descriptor.map.total ?? '__none__')) || null,
    mapping: {
      sampled: mapped.length,
      with_ats_id: withId, with_title: withTitle, with_apply_url: withUrl, with_location: withLoc,
      in_box_of_sampled: inBox,
    },
    samples: mapped.slice(0, 3),
    ...(essentialsOk ? {} : {
      error: `mapping incomplete on a ${mapped.length}-row sample: `
        + `${withId} ids, ${withTitle} titles, ${withUrl} apply urls`,
    }),
    ...(essentialsOk && locationFilters === 'dead' ? {
      error: `the mapping is correct but the LOCATION FILTER did nothing: 0 of ${sampledWithLocation} `
        + `sampled rows are inside the commute box (saw ${mapped.filter(m => m.location).slice(0, 3).map(m => JSON.stringify(m.location)).join(', ')}). `
        + 'This descriptor reads the global board. Fix the location query parameter before promoting it.',
    } : {}),
  };
}

/**
 * When a descriptor fails, go and READ where the endpoint actually is.
 *
 * The first live probe resolved 1 of 9, and every failing URL had come from recall. Guessing
 * again is not a strategy that converges. The careers page is a client of the API we want, so
 * its markup and bundles necessarily contain the endpoint, this fetches them and extracts it.
 *
 * Bounded on purpose: one page, at most `maxBundles` scripts, each capped in size. The goal is
 * a short ranked list a human or the next probe round can act on, not a crawl.
 */
/**
 * A careers URL that ends up on another company's domain, named as the merge signal it is.
 *
 * Returns the finding or null, so the caller spreads it and a same-company host move adds
 * nothing to the record. Exported for the suite: this is a gate, and a gate with no counter
 * on both sides of it is the coverage bug CLAUDE.md section 6b describes.
 */
/**
 * Is this registrable domain an ATS vendor rather than an employer?
 *
 * Only the hosted boards an employer redirects TO. `registrableDomain` already unwraps the
 * per-tenant vendors (a Workday tenant resolves to the employer), so this covers the rest.
 */
const ATS_VENDOR_DOMAIN = new Set([
  'greenhouse.io', 'lever.co', 'ashbyhq.com', 'workable.com', 'smartrecruiters.com',
  'gr8people.com', 'myworkdayjobs.com', 'eightfold.ai', 'icims.com', 'avature.net',
  'jobvite.com', 'taleo.net', 'successfactors.com', 'oraclecloud.com', 'phenompeople.com',
  'talentbrew.com', 'brassring.com', 'recruitee.com', 'teamtailor.com', 'personio.com',
]);

export function isAtsVendorDomain(domain) {
  return ATS_VENDOR_DOMAIN.has(String(domain ?? '').toLowerCase());
}

export function crossDomainRedirect(fromUrl, toUrl) {
  const from = registrableDomain(fromUrl);
  const to = registrableDomain(toUrl);
  if (!from || !to || from === to) return null;
  /**
   * Compare the LABEL, not the registrable domain, or `about.coursera.org` resolving to
   * `careers.coursera.com` reads as an acquisition.
   *
   * That case is real and it is in this repo's probe files, which is how it was found: the
   * first version of this predicate flagged it, and a false terminal state is worse than a
   * missing one because it stops anyone looking. One company on two TLDs shares its label;
   * grammarly/superhuman and informatica/salesforce do not.
   */
  const label = d => d.split('.')[0];
  if (label(from) === label(to)) return null;
  /**
   * AN EMPLOYER REDIRECTING TO ITS OWN ATS BOARD IS NOT AN ACQUISITION.
   *
   * `registrableDomain` shields the vendors it knows (Workday, Eightfold, iCIMS, Avature,
   * Jobvite, Taleo, SuccessFactors, OracleCloud) but not the classic hosted boards. So the
   * first version of this reported, as the LOUDEST line in the probe block and into committed
   * evidence:
   *
   *   acme.com/careers   -> boards.greenhouse.io/acme    "acquired by or renamed to greenhouse.io"
   *   ea.com/careers     -> ea.gr8people.com/jobs        "acquired by or renamed to gr8people.com"
   *   arista.com         -> jobs.smartrecruiters.com/... "acquired by or renamed to smartrecruiters.com"
   *
   * All three are an employer pointing at the board it bought. A false terminal state is worse
   * than a missing one, which this branch's own tests say in as many words, and the same commit
   * added `fingerprintAts` precisely BECAUSE employers redirect to these hosts.
   */
  if (isAtsVendorDomain(to)) return null;
  return {
    redirect_crossed_domain: { from, to },
    merge_signal: `careers_url is on ${from} and resolves to ${to}: this employer has very `
      + `likely been acquired by or renamed to ${to}, so its requisitions are on that board. `
      + 'Check for its titles in a sample of that board before building any reader here.',
  };
}

/**
 * Try every careers URL this candidate offers, and report what each one said.
 *
 * A DEAD careers_url invalidates every finding an investigation can make, and on 2026-08-21 it
 * was true of 4 of the 14 employers we investigate: westerndigital 404, nutanix 404, tesla 403,
 * ea 403. The ledger's instruction was "find a live careers URL by hand, then re-probe", which
 * costs a round per employer per guess and cannot be done from a container that cannot reach
 * these hosts at all.
 *
 * So a candidate may carry `careers_urls`, an ORDERED list of hypotheses, and the probe grades
 * them in one run and says which answered. That is the same discipline as every other route in
 * this file: several hypotheses go to the runner together and the SUBJECT decides between them,
 * rather than a session proposing one URL per round from memory.
 *
 * `careers_url` stays authoritative when it is alive, so nothing changes for the ten employers
 * whose row is already right.
 */
async function investigateAny(t, opts = {}) {
  const urls = [...new Set([t.careers_url, ...(t.careers_urls ?? [])].filter(Boolean))];
  if (!urls.length) return { ok: false, error: 'no careers_url on this candidate' };
  const tried = [];
  let lastDead = null;
  let barren = null;
  for (const url of urls) {
    const r = await investigate(url, opts);
    // ONE predicate, shared with the one-hop gate below. See namesABoard() in
    // lib/endpoint-discovery.mjs for the two employers this cost. The weaker test that used to
    // sit here counted ANY endpoint and ANY embedded state, and a modern careers page has both
    // whether or not it names a board.
    const fruitful = !!r.ok && namesABoard(r);
    tried.push({ url, status: r.status ?? null, ok: !!r.ok, dead: !!r.dead_careers_url, fruitful });
    if (fruitful) return { ...r, careers_url_used: url, ...(tried.length > 1 ? { careers_urls_tried: tried } : {}) };
    /**
     * An ALIVE page that names nothing is not an answer either, and stopping on it wastes the
     * alternatives the row is carrying.
     *
     * Measured on chegg, probe run 2026-08-23T22:24Z. Its careers page answered 200 with 116KB
     * of Nuxt and named no board at all: zero requisition links, zero JSON-LD, and two
     * discovered endpoints that are a podcast search and a newsroom search. Because it was
     * alive, the row's second URL (the Workday host root, which would have named its own site
     * segment in a redirect) was never requested. A page that is up and barren has to fall
     * through exactly like a dead one, while still being returned if nothing better is found.
     */
    if (r.ok) barren ??= { ...r, careers_url_used: url };
    else lastDead = r;
  }
  return { ...(barren ?? lastDead), careers_urls_tried: tried };
}

async function investigate(careersUrl, { maxBundles = 20, maxBytes = 8_000_000, maxPokes = 4, hop = false } = {}) {
  // 6 bundles and 2MB was too small a net. A modern careers SPA ships dozens of code-split
  // chunks and the search call routinely sits in one of the later ones, so Microsoft, TikTok
  // and LinkedIn all came back with a single weak candidate. The budget is still bounded, and
  // it is one page load's worth of traffic for one employer once a month.
  if (!careersUrl) return { ok: false, error: 'no careers_url on this candidate' };
  const robots = await checkRobots(careersUrl);
  if (robots.verdict === 'disallowed') {
    return { ok: false, robots, error: 'robots.txt disallows reading the careers page itself' };
  }
  await politePause();
  const page = await raw(careersUrl, { headers: { accept: 'text/html,application/xhtml+xml' } });
  if (!page.text) return { ok: false, robots, error: `careers page answered ${page.status}${page.error ? ` (${page.error})` : ''}` };

  /**
   * AN ERROR PAGE IS NOT A CAREERS PAGE, and letting one through makes every finding below it
   * vacuous while looking exactly like a finding.
   *
   * The check above only rejects an EMPTY body. A 404 or a 403 that returns a short HTML error
   * document has `page.text`, so the whole apparatus ran against it: no JSON-LD (true of an
   * error page), no endpoints (true of an error page), no job-list link to hop to (true of an
   * error page). Every one of those was then reported as though it were a fact about the
   * employer.
   *
   * MEASURED 2026-08-21, and it is 4 of the 14 employers we investigate:
   *   westerndigital  404, 236 bytes    jobs.westerndigital.com/search-jobs
   *   nutanix         404, 3,428 bytes  nutanix.eightfold.ai/careers
   *   tesla           403, 388 bytes    www.tesla.com/careers/search/
   *   ea              403, 93 bytes     ea.gr8people.com/jobs
   *
   * This mattered immediately: nutanix was closed on 2026-08-20 partly because "the one-hop
   * follow found no same-site job-list link", which is not evidence about Nutanix when the page
   * it searched was a 404. A dead careers_url is a REGISTRY defect and a very cheap fix; a
   * genuinely unreadable board is neither, and telling them apart starts here.
   */
  const dead = deadCareersPage(page.status, page.bytes);
  if (dead) return { ...dead, robots };

  // The origin AFTER redirects. `careers.google.com/jobs/results/` 302s to
  // `www.google.com/about/careers/...`, and computing the origin from the URL we asked for
  // absolutised every root-relative bundle path against a host that does not serve them. The
  // fetch would then fail and the page would report as having no readable bundles: a third
  // way for the same silent absence to appear.
  const finalUrl = page.url || careersUrl;
  const origin = new URL(finalUrl).origin;
  const findings = {
    ok: true,
    robots,
    status: page.status,
    ...(finalUrl !== careersUrl ? { redirected_to: finalUrl } : {}),
    /**
     * A careers URL that lands on a DIFFERENT REGISTRABLE DOMAIN is an acquisition or a
     * rename, and it is the cheapest terminal state this programme has: the employer is not
     * dark, its requisitions are on somebody else's board.
     *
     * This is measured and it was already sitting unread in our own evidence. On 2026-08-16
     * and again on 2026-08-20 the probe recorded `grammarly -> superhuman.com/company/careers`
     * and `informatica -> salesforce.com/company/careers/jobs/?search=informatica`. The
     * `no-route-tier23` ledger row says "informatica remains a SUSPECTED merge into salesforce
     * ... worth checking the same way" while the redirect proving it had been in the file for
     * four days. Recording `redirected_to` without saying what it MEANS is what let that
     * happen, and it is the same shape as the moveworks merge, which also took a session to
     * notice from evidence already committed.
     *
     * The discriminator is the registrable domain, not the host: `careers.cisco.com`,
     * `careers.coursera.com` and `apply.careers.microsoft.com` are all same-company host
     * moves and must not be flagged, and measured against every probe file in the repo only
     * grammarly and informatica cross.
     */
    ...(crossDomainRedirect(careersUrl, finalUrl) ?? {}),
    page_bytes: page.bytes,
    // Rung 3 and rung 4 of the access ladder, found for free while we are here.
    jsonld_jobs: extractJsonLdJobs(page.text).slice(0, 5),
    jsonld_count: extractJsonLdJobs(page.text).length,
    // schema.org microdata, the same vocabulary carried as attributes. Reported separately
    // from JSON-LD so a page that publishes one and not the other says so on its own row.
    microdata_jobs: extractMicrodataJobs(page.text).slice(0, 5),
    microdata_count: extractMicrodataJobs(page.text).length,
    // And when NEITHER parsed but the word is on the page, say in which shape. A probe that
    // reports only its own verdict is the dead end CLAUDE.md section 6b names.
    ...(/JobPosting/.test(page.text) ? { jobposting_shape: describeJobPostingShape(page.text) } : {}),
    embedded_state: extractEmbeddedState(page.text),
    // The links on this page that look like individual requisitions. On a job-LIST page this
    // is the board itself, and it is the enumeration source rung 3 lacks whenever a host
    // serves no sitemap, which is how arista and westerndigital both died.
    requisition_links: requisitionLinks(page.text, finalUrl),
    /**
     * The query parameters this page's own search uses, so a manual_search row can be given a
     * deep link that was MEASURED rather than typed. See searchParamHints. uber and linkedin
     * are both tier 1, both called terminal by the register, and both currently hand her the
     * same undifferentiated link for all seven of her tracks because neither has a template.
     */
    search_params: searchParamHints(page.text, finalUrl),
    endpoints: extractApiCandidates(page.text, origin),
    // Distinguish "read the page, nothing looked like a job API" from "read nothing".
    url_literals_seen: countUrlLiterals(page.text),
    // Rung 4 of the access ladder. An employer that lists every requisition URL in a sitemap
    // has told us how to enumerate the board even when every API we tried was a dead end.
    sitemaps: [],
  };

  // The endpoint is more often in a bundle than in the HTML, so follow the scripts too.
  //
  // The selector used to be `/\.js(\?|$)/`, and that is what stalled Google: its bundles are
  // served from `/_/scs/.../js/k=boq...` with no extension at all, so the filter discarded
  // every one of them and the run reported `scripts_read: 0` on a 1.29MB page. Zero bundles
  // read is not evidence that a page has no bundles.
  const seenScripts = extractScriptSources(page.text, origin);
  /**
   * FIRST-PARTY BUNDLES FIRST. The budget is small and third-party scripts will eat it.
   *
   * ServiceNow measured this on 2026-08-19. Its requisition page names seven scripts; we
   * selected five and read five, and the five were Bootstrap, Swiper, a Cloudflare email
   * decoder, a ServiceNow versioning stub that answered 403, and 900KB of Adobe DTM analytics.
   * The two we did not read were `careers.servicenow.com/phb/app.js…` and
   * `…/phb/dataLayerAdobe.js…`, which are the employer's OWN careers application, and the only
   * two on the page that could possibly name the board's API.
   *
   * The extension filter was half the cause and is fixed separately. This is the other half:
   * even once they parse, a first-come cap on a page that lists a CDN before its own app spends
   * the entire byte budget on somebody else's library. An endpoint is served by the employer or
   * by their ATS vendor; it is never in Bootstrap.
   *
   * Ordering only. Nothing is excluded, because a white-labelled careers widget genuinely does
   * live on a vendor CDN (`static.smartrecruiters.com` is how Arista's platform was identified),
   * and dropping cross-origin scripts would lose that.
   */
  const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
  const pageHost = hostOf(origin);
  const registrable = h => h.split('.').slice(-2).join('.');
  const firstPartyRank = (u) => {
    const h = hostOf(u);
    if (!h) return 2;
    if (h === pageHost) return 0;
    if (registrable(h) === registrable(pageHost)) return 0;
    // A known analytics or generic-library CDN goes last: it cannot hold a careers endpoint.
    if (/(^|\.)(cdnjs\.cloudflare\.com|adobedtm\.com|googletagmanager\.com|google-analytics\.com|jsdelivr\.net|unpkg\.com|newrelic\.com|segment\.(com|io))$/i.test(h)) return 3;
    return 1;
  };
  const scripts = seenScripts
    .filter(looksLikeScriptUrl)
    .map((u, i) => ({ u, i }))
    .sort((a, b) => firstPartyRank(a.u) - firstPartyRank(b.u) || a.i - b.i)
    .map(x => x.u)
    .slice(0, maxBundles);
  let budget = maxBytes;
  let readCount = 0;
  let declinedCount = 0;
  // Per-bundle outcomes, because a bare count cannot be acted on.
  //
  // Google, 2026-08-16: `scripts_seen: 1, scripts_read: 0` on a 1.39MB page. That says the
  // extractor found one script reference and the fetch produced nothing, and it does not say
  // WHICH script or WHY, so the next round has to go and find out. One line per bundle turns
  // that into an answer.
  const bundleLog = [];
  // Which bundle a placeholder-bearing candidate came from, and that bundle's text, so the
  // placeholder pass below can look in the right place first. Local, never persisted.
  const bundleTextFor = new Map();
  const bundleTexts = new Map();
  for (const src of scripts) {
    if (budget <= 0) { bundleLog.push({ url: src, skipped: 'byte budget exhausted' }); break; }
    await politePause();
    const r = await checkRobots(src);
    if (r.verdict === 'disallowed') { declinedCount++; bundleLog.push({ url: src, skipped: 'robots.txt declines' }); continue; }
    const js = await raw(src, { headers: { accept: 'application/javascript,*/*' } });
    if (!js.text) {
      bundleLog.push({ url: src, status: js.status, bytes: 0, ...(js.error ? { error: js.error } : { note: 'answered with an empty body' }) });
      continue;
    }
    readCount++;
    bundleLog.push({ url: src, status: js.status, bytes: js.bytes ?? js.text.length });
    budget -= js.bytes ?? js.text.length;
    // `base: src` is the fix for the Arista phantom. A relative literal inside a bundle is
    // relative to THAT BUNDLE, and resolving it against the employer's origin invents a path
    // that exists nowhere: /job-api/public/search/widgets/ read out of
    // static.smartrecruiters.com became https://www.arista.com/job-api/public/search/widgets/,
    // which then got fingerprinted as a Phenom endpoint and cost two rounds of work on the
    // wrong platform.
    for (const c of extractApiCandidates(js.text, origin, { base: src })) {
      const existing = findings.endpoints.find(e => e.url === c.url);
      if (existing) { existing.occurrences += c.occurrences; existing.score = Math.max(existing.score, c.score); }
      else findings.endpoints.push({ ...c, from_bundle: src });
      if (/\$?%7B|\$?\{/i.test(c.url)) bundleTextFor.set(c.url, src);
    }
    if (bundleTextFor.size) bundleTexts.set(src, js.text);
  }

  /**
   * A template is the closest this tool ever gets to an answer without giving one, so when it
   * finds one it reports the source around it rather than the fact of it.
   *
   * Glean, runs 70 to 73. `boards-api.greenhouse.io/v1/boards/${company}/jobs` proves the
   * PLATFORM from the employer's own page, cannot be fetched, and its careers page has no
   * same-site job list to hop to, because the board is embedded from Greenhouse and the list
   * lives off-site where `pickJobListLink` correctly refuses to go. The token is a few
   * characters from the placeholder, as whatever `company` is assigned.
   *
   * RUN 73 CAUGHT THE FIRST VERSION OF THIS DOING NOTHING. The hook lived inside the bundle
   * loop, and Glean's template is recorded `from_bundle: (page)`: it is in the careers page's
   * own HTML, not in any script. So the diagnostic built for Glean skipped Glean. One pass
   * over both sources here, rather than a hook in one of them.
   */
  for (const e of findings.endpoints) {
    if (!/\$?%7B|\$?\{/i.test(e.url)) continue;
    if ((findings.placeholder_context?.length ?? 0) >= 4) break;
    const src = bundleTextFor.get(e.url);
    const haystacks = [
      ...(src ? [[src, bundleTexts.get(src)]] : []),
      [finalUrl, page.text],
    ];
    for (const [from, text] of haystacks) {
      const ctx = placeholderContext(text, e.url);
      if (!ctx.length) continue;
      /**
       * And what the identifier is ASSIGNED, which is the actual answer.
       *
       * Run 74 printed Glean's window and it reads
       *   fetch("https://boards-api.greenhouse.io/v1/boards/" + company + "/departments/")
       * which names the variable and not its value. A 200-character window is the right size
       * for seeing HOW the URL is built and the wrong size for finding where `company` was
       * set, which can be anywhere in the file. Widening it returns more text, not the answer.
       */
      const ident = placeholderIdentifier(e.url);
      const assigned = ident ? assignmentsOf(text, ident) : [];
      findings.placeholder_context ??= [];
      findings.placeholder_context.push({
        url: e.url,
        found_in: from,
        ...(ident ? { identifier: ident } : {}),
        ...(assigned.length ? { assigned } : {}),
        source: ctx.slice(0, 2),
      });
      break;
    }
  }
  findings.endpoints.sort((a, b) => b.score - a.score || b.occurrences - a.occurrences);
  findings.endpoints = findings.endpoints.slice(0, 12);
  // Three separate numbers, because they fail for three different reasons and the old single
  // `scripts_read` (which was really "scripts selected") could not tell them apart. A page
  // that names 40 bundles of which we fetched 0 is a transport or robots problem; a page that
  // names 0 is an extraction problem; a page that names 40 and selected 0 is a filter problem.
  findings.scripts_seen = seenScripts.length;
  findings.scripts_selected = scripts.length;
  findings.scripts_read = readCount;
  findings.bundles = bundleLog;
  if (declinedCount) findings.scripts_declined_by_robots = declinedCount;
  // A script reference that was found but NOT selected is a gap in looksLikeScriptUrl, and it
  // reads identically to a page with no bundles unless it is named.
  const rejected = seenScripts.filter(u => !looksLikeScriptUrl(u));
  if (rejected.length) findings.scripts_rejected_by_filter = rejected.slice(0, 8);
  // When almost nothing was extractable, show what the page's strings actually look like.
  // Google returned 65 URL literals from 1.39MB, which is not a fact about Google, it is the
  // extractor meeting a shape it does not handle. A sample says which shape in one look.
  if (findings.url_literals_seen < 200 && !findings.endpoints.length) {
    findings.url_literal_sample = countUrlLiteralSample(page.text, 12, finalUrl);
  }

  // Nothing scored high enough. Report the best of what WAS there rather than an empty list:
  // a weak candidate is a lead, and "no endpoints" on a 1.4MB page is not a finding, it is a
  // gap in this tool that would otherwise read as a fact about the employer.
  if (!findings.endpoints.length) {
    findings.weak_endpoints = extractApiCandidates(page.text, origin, { minScore: 1 }).slice(0, 8);
  }

  // Sitemaps, from the robots.txt we already fetched for the gate.
  try {
    const rb = await raw(new URL('/robots.txt', origin).toString(), { headers: { accept: 'text/plain' } });
    if (rb.text) findings.sitemaps = extractSitemaps(rb.text).slice(0, 6);
  } catch { /* best effort, the gate already has its verdict */ }

  /**
   * Ask the top candidates what they are, instead of only reporting where they live.
   *
   * Three rounds of this programme went: probe fails → discovery lists candidate URLs → a
   * human writes a descriptor for one → next runner trip finds out it was a 405. Every
   * hypothesis cost a full round trip, and the information that would have killed it is one
   * unauthenticated GET away.
   *
   * So each of the top few gets poked once and its answer recorded: status, content type,
   * whether it parsed as JSON, and the top-level keys if it did. A 200 with
   * `{"jobs":[...],"count":812}` writes its own descriptor; a 405 says the route is right and
   * the method is wrong; a 401 says the session is the problem, not the path. All three are
   * conclusions the next round would otherwise have to buy with a runner trip.
   *
   * Robots-gated like every other request here, and capped at `maxPokes`.
   */
  findings.probed_candidates = [];
  for (const cand of findings.endpoints.slice(0, maxPokes)) {
    await politePause();
    const g = await checkRobots(cand.url);
    if (g.verdict === 'disallowed') {
      findings.probed_candidates.push({ url: cand.url, skipped: 'robots.txt declines this path' });
      continue;
    }
    const r = await raw(cand.url, { headers: { accept: 'application/json,*/*' } });
    const keys = r.data && typeof r.data === 'object' && !Array.isArray(r.data)
      ? Object.keys(r.data).slice(0, 12) : null;
    findings.probed_candidates.push({
      url: cand.url,
      score: cand.score,
      status: r.status,
      is_json: Boolean(r.data),
      ...(Array.isArray(r.data) ? { json_array_length: r.data.length } : {}),
      ...(keys ? { top_level_keys: keys } : {}),
      content_type: r.response_headers?.['content-type'] ?? null,
      ...(r.error ? { error: r.error } : {}),
      // A 401/403 names its own next lever, and the header is where it names it.
      ...(r.status === 401 || r.status === 403
        ? { auth_hint: r.response_headers ?? null, body_hint: String(r.text ?? '').slice(0, 200) }
        : {}),
      ...(r.cookies?.length ? { sets_cookies: r.cookies.map(c => String(c).split('=')[0]) } : {}),
    });
  }

  /**
   * ONE HOP, and only when the landing page told us nothing.
   *
   * See `pickJobListLink` for the measurement. Grammarly's landing page has no job-shaped
   * array, no JSON-LD, no microdata and no endpoints, and the job list it links to was in our
   * own `weak_endpoints` for four days without being followed. The condition below is the
   * whole guard against this becoming a crawl: a page that has ALREADY identified itself is
   * never followed, so this costs one extra request only for the employers that are currently
   * reported as publishing nothing.
   */
  /**
   * ONE HOP, and the hop gets the SAME investigation, not a reduced copy of it.
   *
   * See `pickJobListLink` for the measurement that says the careers landing page is not the
   * job list. The first version of this hand-rolled a smaller field set for the second page:
   * markup readers but no bundles, no sitemaps, no candidate pokes. That is a second reader of
   * one question, which is the exact defect the rest of this commit removes, and it cost
   * Grammarly immediately. Its job-list page came back with `endpoints: []` because its
   * BUNDLES were never read, while the landing page's twenty were.
   *
   * So it recurses, exactly once. `hop: true` is the guard: a hop never hops, which is what
   * keeps this one request per employer rather than a crawl under rule 7.
   *
   * The condition is the whole cost control: a page that has ALREADY produced jobs is never
   * followed, so this costs an extra page only for employers currently reported as publishing
   * nothing.
   */
  /**
   * `requisition_links` is NOT part of this gate, and putting it there suppressed the hop for
   * every employer it was built for.
   *
   * Measured on the 2026-08-20 15:32 run. On a job-LIST page the field means "here is the
   * board". On a careers LANDING page it means "here are the pages one segment further in",
   * which is nav. Grammarly's landing page reported exactly one, and it was
   * https://superhuman.com/company/careers/jobs. Navan's reported exactly one, and it was
   * https://navan.com/careers/openings. So the gate suppressed the hop using the very link
   * the hop was going to follow.
   *
   * The field is still computed and still reported, because on the page after the hop it is
   * the answer. It just cannot decide whether to take the hop.
   */
  /**
   * AN ENDPOINT WE ALREADY POKED AND GOT 404 FROM IS NOT AN ANSWER EITHER.
   *
   * Third instance of one defect, and that makes it a class: the gate kept asking whether an
   * endpoint LOOKS like jobs and never whether it WORKS.
   *
   *   1. navan   marketing APIs, path does not name jobs           fixed by endpointNamesJobs
   *   2. glean   `${company}` template, cannot be fetched at all   fixed by the placeholder guard
   *   3. nutanix every endpoint its own page names answers 404     this
   *
   * Nutanix, run 72: `nutanix.eightfold.ai/api/favorite_position` names a position, so it
   * suppressed the hop, and the probe had ALREADY poked it in this same run and recorded 404.
   * So did /search, /search/ and /api/suggest: four for four. The evidence that the endpoint is
   * dead was sitting in `findings.probed_candidates`, computed a few lines above this gate.
   *
   * `probed_candidates` is populated before this point precisely so it can be used here.
   */
  /**
   * Fingerprint the LANDING PAGE before the gate reads the fingerprint.
   *
   * `namesABoard` consults `findings.ats_hit` and `findings.platform_hit`, and both were
   * assigned ~70 lines BELOW this line, so the gate was reading undefined every time. It
   * could not see a classic Greenhouse or Ashby board named on the landing page, which is
   * exactly the population `ats_hit` was added for, and it paid for an extra page fetch on
   * each of them.
   *
   * Landing-page evidence only, deliberately. The full haystack below folds in the hopped
   * page and its endpoints, which do not exist yet at this point and must not: the gate's
   * whole question is whether the landing page ALREADY answered, so letting it see the
   * result of the hop it is deciding whether to take would be circular. The assignment
   * below re-runs both fingerprints against the richer evidence and wins, so this can only
   * ever add an answer, never replace a better one with a worse one.
   */
  const landingHaystack = careersEvidenceHaystack({
    pageUrl: finalUrl,
    urlLiterals: extractUrlLiterals(page.text),
    endpoints: findings.endpoints,
    weakEndpoints: findings.weak_endpoints ?? [],
    probedCandidates: findings.probed_candidates,
  });
  findings.platform_hit = fingerprintPlatform(landingHaystack, careersUrl) ?? null;
  findings.ats_hit = fingerprintAts(landingHaystack) ?? null;

  const landingSaidNothing = !hop && !namesABoard(findings, { countRequisitionLinks: false });
  let jobListLiterals = [];
  if (landingSaidNothing) {
    const next = pickJobListLink(page.text, finalUrl);
    if (next && next !== finalUrl) {
      const g = await checkRobots(next);
      if (g.verdict === 'disallowed') {
        // WHICH rule, not just "declined". A robots decline is a TERMINAL state under rule 8,
        // and a terminal state recorded without its evidence is one nobody can check.
        findings.job_list_page = {
          url: next,
          skipped: 'robots.txt declines this path',
          robots: g,
          note: `the employer declines automated access to its own job list: ${g.reason}`,
        };
      } else {
        await politePause();
        findings.job_list_page = await investigate(next, { maxBundles, maxBytes, maxPokes, hop: true });
        findings.job_list_page.url = next;
        jobListLiterals = findings.job_list_page._url_literals ?? [];
        delete findings.job_list_page._url_literals;
      }
    } else if (!next) {
      // Saying so is the point. "No job-list link on the page" and "we never looked" are
      // different findings and only one of them is about the employer.
      findings.job_list_page = { url: null, note: 'no same-site job-list link on the careers page' };
    }
  }

  /**
   * The platform, recognised ONCE, from every piece of evidence this investigation holds.
   *
   * probe.mjs used to build its own haystack here out of endpoints alone while its comment
   * claimed it read the page text too, and discover.mjs read the page text and not the
   * endpoints. See `careersEvidenceHaystack`. The literals are extracted rather than the raw
   * text passed whole: a board link is a quoted URL in an `<a href>` or an `<iframe src>`, so
   * extraction loses nothing and keeps prose from matching a platform word.
   */
  const jl = findings.job_list_page;
  // Handed to the caller when this IS a hop, so the parent's fingerprint sees the job-list
  // page's literals; stripped by the caller so hundreds of them never reach data/probes/.
  if (hop) findings._url_literals = extractUrlLiterals(page.text);
  const haystack = careersEvidenceHaystack({
    pageUrl: finalUrl,
    urlLiterals: [
      ...extractUrlLiterals(page.text),
      ...(jl?.url ? [jl.url] : []),
      ...jobListLiterals,
    ],
    endpoints: [...findings.endpoints, ...(jl?.endpoints ?? [])],
    weakEndpoints: findings.weak_endpoints ?? [],
    probedCandidates: findings.probed_candidates,
  });
  findings.platform_hit = fingerprintPlatform(haystack, careersUrl) ?? null;
  /**
   * AND the classic boards, which probe.mjs could not see at all.
   *
   * `fingerprintPlatform` knows the enterprise platforms (Workday, Eightfold, Phenom, Oracle
   * HCM, Radancy, Taleo). The classic hosted boards -- Greenhouse, Lever, Ashby, Workable,
   * SmartRecruiters -- live in `fingerprintAts`, and probe.mjs called only the first of the
   * two. discover.mjs calls `fingerprintAts` FIRST and then falls back to `fingerprintPlatform`,
   * so the two entry points into "which ATS is this" disagreed about which boards exist.
   *
   * It is the expensive half of the disagreement, because a growth-stage employer is far more
   * likely to be on Greenhouse or Ashby than on Workday, and those are exactly the rows sitting
   * dark: grammarly's registry entry SAYS greenhouse, and navan's says the ATS was never
   * identified at all.
   *
   * Reported separately rather than merged: they answer different questions (a board token
   * versus a platform tenant) and `descriptorFor` only takes the second. A caller that wants
   * a registry row wants this one.
   */
  findings.ats_hit = fingerprintAts(haystack) ?? null;

  return findings;
}

/** The origin an option will hit, when it declares one, so a decline can be scoped to it. */
function originOfOption(d) {
  const raw = d?.origin ?? d?.endpoint?.url ?? (d?.host ? `https://${d.host}` : null);
  return raw ? safeOrigin(raw) : null;
}

/** `new URL` throws on a template like `https://{host}/x`; a decline scope must not crash a run. */
function safeOrigin(u) {
  try { return new URL(u).origin; } catch { return null; }
}

/**
 * A probe descriptor for an EIGHTFOLD registry row, derived from the row itself.
 *
 * Until 2026-08-26 `live` held httpjson employers only, so no eightfold employer was ever
 * re-verified as a live registry row. Four of the five had probe evidence at all only because
 * a hand-written CANDIDATE entry happened to exist for them, and netflix, a tier-1 employer
 * publishing 13 roles, had never been probed once. The gate that found this reads the committed
 * evidence and asks whether the descriptor an employer PUBLISHES from has ever been confirmed
 * against a real payload.
 *
 * Built from `host`, `domain`, `query` and `locations` rather than written out per employer,
 * because a hand-written candidate is a second definition of a route scout already knows how to
 * build, and the day the two disagree the probe grades the one nobody runs. The suite asserts
 * this map and the live adapter read an identical row identically.
 */
export function eightfoldProbeDescriptor(c, { route = null } = {}) {
  /**
   * The route the LAST RUN actually answered on, not the primary one.
   *
   * Measured 2026-08-26, and it is why the first derived descriptor probed netflix and got 403.
   * Eightfold has two routes and the adapter decides between them at run time, per tenant,
   * writing the answer onto the in-memory company object; nothing persists it to the registry.
   * netflix answers on v2 and reads 116 postings there every run, while pcsx refuses it: a
   * descriptor that assumed the primary would have graded a live employer dead, which is the
   * "measured on the wrong surface" failure this whole gate exists to prevent.
   *
   * health.per_company[].eightfold_route records what scout used, so that is the authority,
   * with the registry field and then the primary behind it.
   * A search over the shared feed records no route, and the public run has no health file at all, so a tenant that refuses the primary carries
   * `eightfold_route` in the registry (netflix, 2026-12-25: the first public monthly run asked pcsx and got 403).
   */
  const useRoute = route ?? c.eightfold_route ?? 'pcsx';
  const query = {
    domain: c.domain,
    start: '{offset}',
    num: '{size}',
    sort_by: 'timestamp',
    ...(useRoute === 'v2' ? { exclude_pid: '' } : {}),
    ...(useRoute !== 'v2' && c.query ? { query: c.query } : {}),
    ...(c.locations?.length ? { location: c.locations[0], radius: String(c.radius_miles ?? 25) } : {}),
  };
  return {
    hypothesis: `the eightfold route this registry row actually runs on (${useRoute})`,
    confidence: 'high',
    endpoint: {
      url: `https://${c.host}/api/${useRoute === 'v2' ? 'apply/v2/jobs' : 'pcsx/search'}`,
      method: 'GET',
      headers: { accept: 'application/json' },
      query,
    },
    // No place is sent for this row on purpose (the whole board is read and our own rule keeps the area), so no place filter can be dead (paypal, 2026-12-27).
    ...(c.locations?.length ? {} : { location_filter: 'client_side' }),
    pagination: { type: 'offset', start: 0, size: 50, max_offset: 100 },
    map: {
      root: ['data.positions', 'positions', 'results'],
      total: ['data.count', 'count', 'total_count', 'total'],
      ats_id: ['id'],
      title: ['name'],
      location: ['location', 'locations'],
      posted_at: ['t_create', 'create_date'],
      description: ['job_description'],
      apply_url: ['canonicalPositionUrl'],
      apply_url_template: `https://${c.host}/careers/job/{ats_id}`,
    },
    eightfold_route: useRoute,
  };
}

export async function main(argv = process.argv.slice(2)) {
  const flag = n => argv.includes(`--${n}`);
  const opt = (n, d = '') => (argv.find(a => a.startsWith(`--${n}=`)) || `=${d}`).split('=').slice(1).join('=');
  CLI.noInvestigate = flag('no-investigate');
  const registry = await loadCoreRegistry();
  let candidates = { candidates: [] };
  try {
    candidates = JSON.parse(await readFile(join(HERE, 'registry', 'candidates.json'), 'utf8'));
  } catch { /* no candidates file is fine */ }
  const profile = JSON.parse(await readFile(profilePath(), 'utf8'));
  const searchTerms = searchTermsFor(profile);

  const only = opt('only').split(',').filter(Boolean);

  /**
   * What the last run actually did, per employer. Read here so a derived descriptor grades the
   * route scout runs rather than the one it would prefer. See eightfoldProbeDescriptor.
   */
  let lastRun = {};
  try {
    const health = await loadData('health');
    for (const r of health.per_company ?? []) if (r.company) lastRun[r.company] = r;
  } catch { /* no health yet is fine; the descriptor falls back to the primary route */ }

  // Live registry descriptors get re-verified too. A descriptor that worked in August and
  // silently stopped in October is exactly the drift this is meant to catch early.
  const live = [
    ...registry.companies
      .filter(c => c.ats === 'httpjson' && c.descriptor)
      .map(c => ({ id: c.id, name: c.name, source: 'registry', options: [c.descriptor] })),
    // Eightfold employers are registry rows too, and were invisible here. See above.
    ...registry.companies
      .filter(c => c.ats === 'eightfold' && c.host && c.domain)
      .map(c => ({ id: c.id, name: c.name, source: 'registry', options: [eightfoldProbeDescriptor(c, { route: lastRun[c.id]?.eightfold_route ?? null })] })),
  ];
  const proposed = flag('live-only') ? [] : (candidates.candidates ?? [])
    .map(c => ({ ...c, source: 'candidate' }));

  // Employers the last scout run flagged as needing a follow-up. This closes the loop:
  // a failed callback is not merely recorded, it becomes the next probe's work list without
  // anyone having to notice and remember.
  let flagged = [];
  if (flag('from-health')) {
    let health = {};
    try { health = await loadData('health'); } catch { /* none */ }
    const wanted = new Set((health.needs_investigation ?? [])
      .filter(x => !/^none/.test(x.action ?? ''))
      .map(x => x.company));
    flagged = [...live, ...proposed].filter(t => wanted.has(t.id));
    if (flagged.length) {
      console.log(`Scout flagged ${wanted.size} employer(s) for investigation; ${flagged.length} have a descriptor to re-probe.\n`);
    }
  }

  /**
   * De-duplicate by id, LIVE winning over candidate.
   *
   * An employer that is both a live registry row and still listed in candidates.json was
   * probed twice every round. Measured in the committed evidence: 37 result rows for 34
   * employers, so `probed` and `resolved` (which the coverage ledger and the work ledger both
   * quote) were inflated by three, and Apple, Amazon and TikTok took double the request volume
   * in a file that is otherwise scrupulous about politePause().
   *
   * The sharper consequence is in coverage.mjs, which reduces results with last-key-wins and
   * therefore graded the CANDIDATE descriptor rather than the one scout actually runs. Both
   * resolve today, so nothing looks wrong; the day a live descriptor breaks while a stale
   * candidate still answers, coverage reports that employer healthy.
   */
  const dedupe = rows => {
    const seen = new Set();
    return rows.filter(t => (seen.has(t.id) ? false : (seen.add(t.id), true)));
  };
  let targets = dedupe(flag('from-health') && flagged.length ? flagged : [...live, ...proposed]);
  if (only.length) targets = targets.filter(t => only.includes(t.id));

  // "Selected zero rows" is a failing exit (plan 61 WP-0.6b): an `only` typo used to merge nothing
  // into latest.json and report success.
  if (!targets.length) {
    console.error(`probe selected 0 employers (--only=${only.join(',') || '(none)'}${flag('live-only') ? ', --live-only' : ''}). `
      + 'Nothing was probed and no evidence was written.');
    return 2;
  }
  console.log(`Probing ${targets.length} employer(s). Nothing here is trusted until it is measured.\n`);

  /**
   * A wall-clock budget for the whole round, set BELOW the job's own timeout.
   *
   * Found the hard way on 2026-08-16, watching a live run. Seeding a rung-3 candidate for all
   * 29 unreadable employers turned a round that used to probe eight API descriptors in three
   * minutes into a serial walk of 29 sitemap enumerations at up to 150 seconds each. The job
   * caps at 25 minutes, so it would have been killed mid-walk, and probe commits its evidence
   * in a step AFTER the loop: the round would have measured two dozen employers and written
   * down NOTHING about any of them.
   *
   * That is the worst possible failure for this file, because probe exists to convert work
   * into evidence and a killed round converts work into nothing. So the loop watches the clock
   * itself, stops while it still has time to write, and records the employers it never reached
   * as `not_reached` rather than leaving them absent. Absence reads as "we looked and found
   * nothing"; `not_reached` reads as "we ran out of round", and only one of those is true.
   *
   * Un-probed employers are ordered first, so consecutive rounds finish the set instead of
   * re-measuring the same head of the list every time.
   */
  const ROUND_BUDGET_MS = Number(opt('budget-ms', '')) || 18 * 60_000;
  const roundDeadline = Date.now() + ROUND_BUDGET_MS;
  const prior = await readFile(dataPath('probes', 'latest.json'), 'utf8')
    .then(JSON.parse).catch(() => null);
  const priorIds = new Set((prior?.results ?? [])
    .filter(p => p.attempts?.length && p.verdict !== 'not_reached').map(p => p.id));
  targets = [...targets.filter(t => !priorIds.has(t.id)), ...targets.filter(t => priorIds.has(t.id))];

  const results = [];
  // A registry defect that invalidates everything else, so it gets its own line in the summary.
  const deadCareersUrls = [];
  for (const t of targets) {
    if (Date.now() > roundDeadline) {
      results.push({
        id: t.id, name: t.name, source: t.source, tier: t.tier ?? null,
        resolved: false, attempts: [], verdict: 'not_reached',
        note: `the round hit its ${Math.round(ROUND_BUDGET_MS / 60000)}-minute budget before `
          + 'reaching this employer. Nothing was measured here, which is not the same as nothing '
          + 'being found. The next round probes un-probed employers first.',
      });
      continue;
    }
    const attempts = [];
    let winner = null;
    // Diagnostics FIRST, and always.
    //
    // A diagnostic descriptor exists to answer a question the winning descriptor cannot, and
    // it was reachable only if everything before it failed, which is backwards. Apple proved
    // it on 2026-08-16: the search route resolved, so the run stopped, and the ONE endpoint
    // that names Apple's real location vocabulary was never called. The filtered descriptor
    // had already been graded `location_filter_dead`, so the question the diagnostic answers
    // was the single most valuable thing that run could have returned, and it returned instead
    // a working feed pointed at Apple's global board.
    //
    // They cost one request each, they are pinned to `confidence: low`, and probe.mjs refuses
    // to let one resolve an employer. There is no reason to make them conditional.
    const ordered = [
      ...(t.options ?? []).filter(o => o.diagnostic),
      ...(t.options ?? []).filter(o => !o.diagnostic),
    ];
    /**
     * Origins this employer has been told no by, so a stated wish is honoured EXACTLY as wide
     * as it was stated. See the break below for what this replaced.
     */
    const declinedOrigins = new Set();
    for (const d of ordered) {
      const plannedOrigin = originOfOption(d);
      if (plannedOrigin && declinedOrigins.has(plannedOrigin)) {
        attempts.push({
          hypothesis: d.hypothesis ?? null, confidence: d.confidence ?? null,
          verdict: 'disallowed', origin: plannedOrigin,
          note: `skipped: ${plannedOrigin} already declined this round`,
        });
        continue;
      }
      await politePause();
      const r = await probeDescriptor(t, d, searchTerms);
      attempts.push({ hypothesis: d.hypothesis ?? null, confidence: d.confidence ?? null, ...r });
      const mark = r.verdict === 'ok' ? '✓' : r.verdict === 'disallowed' ? '⛔' : '✗';
      console.log(`  ${mark} ${t.id.padEnd(18)} ${(d.hypothesis ?? 'descriptor').slice(0, 52).padEnd(54)} ${r.verdict}${r.count ? ` (${r.count} rows)` : ''}`);
      if (r.error) console.log(`      ${r.error}`);
      if (r.description_gap) {
        const g = r.description_gap;
        console.log(`      no description mapped from ${g.mapped_paths.join(', ')}, ${g.verdict}`);
        console.log(`        ${g.note}`);
        console.log(`        row fields: ${g.row_keys.join(', ')}`);
      }
      if (r.top_level_keys) console.log(`      body top-level keys: ${r.top_level_keys.join(', ')}`);
      if (r.verdict === 'ok' && d.diagnostic) {
        // A diagnostic descriptor asks a question about reachability; it is not a feed and must
        // never become one. Answering it does not resolve the employer, and the run keeps going
        // to the descriptors that could.
        console.log('      (diagnostic only: this route answers, but it is not a job feed)');
        continue;
      }
      /**
       * The requisition-page investigation, printed where the failure is, not buried in JSON.
       *
       * "sitemap resolved but no JobPosting markup was found" is the message this sits under, and
       * on its own it routes a reader to the wrong conclusion: that the employer is unreadable.
       * The sitemap WORKING is the good news in that sentence, and what the pages call is the
       * remaining question.
       */
      if (r.requisition_investigation?.ok) {
        const inv = r.requisition_investigation;
        console.log(`      the sitemap works; investigating one REQUISITION page instead of the landing page:`);
        console.log(`      ${r.requisition_investigated}`);
        if (inv.jsonld_count) console.log(`      · ${inv.jsonld_count} JSON-LD JobPosting(s) on THIS page`);
        if (inv.microdata_count) console.log(`      · ${inv.microdata_count} MICRODATA JobPosting(s) on THIS page, readable with no API at all`);
        if (inv.jobposting_shape && !inv.jsonld_count && !inv.microdata_count) {
          console.log(`      · the word JobPosting is on the page as: ${describeShapeLine(inv.jobposting_shape) || 'nothing we recognise'}`);
        }
        for (const st of inv.embedded_state ?? []) {
          console.log(`      · embedded state ${st.name} (${st.bytes} bytes)`);
          for (const a of st.job_shaped_arrays ?? []) {
            console.log(`          jobs at ${a.path}: ${a.members} row(s), title=${a.title_field} place=${a.place_field}`);
          }
        }
        for (const e of (inv.endpoints ?? []).slice(0, 8)) {
          console.log(`      · endpoint (score ${e.score}, seen ${e.occurrences}x) ${e.url}`);
        }
        if (!inv.endpoints?.length && !inv.embedded_state?.length && !inv.jsonld_count && !inv.microdata_count) {
          console.log('      · the requisition page named no endpoint and shipped no state either');
        }
      }
      if (r.verdict === 'ok') {
        winner = { descriptor: d, evidence: r };
        for (const s of r.samples) console.log(`      · ${String(s.title).slice(0, 60)}  [${s.location}]`);
        break;
      }
      /**
       * A robots disallow is final for the ORIGIN that said it, and for nothing else.
       *
       * This used to `break` the whole employer, and the comment justifying it said "trying
       * another endpoint on the same host after being told no", which is the right rule
       * described and the wrong one implemented: the loop walks options across DIFFERENT hosts.
       * Arista measured the cost on the 2026-08-19 probe. Its first option is
       * api.smartrecruiters.com, a VENDOR host whose robots.txt declines. That verdict ended
       * the employer, so its own rung-3 option against www.arista.com was never tried, and
       * `robots_disallowed` listed arista as though Arista had declined us. Arista never said
       * anything; a vendor did.
       *
       * This is the same over-application the robots survey caught at the other end: a
       * per-origin verdict used as a per-vendor one closed four employers on a host three of
       * their sibling origins permit. Honouring a stated wish means honouring its scope too,
       * in both directions: we do not try that origin again, and we do not invent a refusal
       * nobody made.
       */
      if (r.verdict === 'disallowed') {
        const origin = r.robots?.origin ?? originOfOption(d) ?? (r.url ? safeOrigin(r.url) : null);
        if (origin) declinedOrigins.add(origin);
        winner = null;
        continue;
      }
    }
    // Nothing worked, and no one told us not to look. Go and read where the endpoint is
    // rather than proposing another URL from memory, see lib/endpoint-discovery.mjs.
    let investigation = null;
    // Investigate unless EVERY route was declined. `some` meant one vendor host's refusal
    // suppressed the investigation of origins nobody had objected to.
    const declined = attempts.length > 0 && attempts.every(a => a.verdict === 'disallowed');
    if (!winner && !declined && !flag('no-investigate')) {
      investigation = await investigateAny(t);
      if (investigation.ok) {
        console.log(`      investigating ${t.careers_url}`);
        // The loudest line in the block, because it is a terminal state and not a route.
        if (investigation.merge_signal) console.log(`      · MERGE SIGNAL: ${investigation.merge_signal}`);
        if (investigation.ats_hit) {
          const a = investigation.ats_hit;
          console.log(`      · CLASSIC BOARD recognised on the page: ats ${a.ats}, token `
            + `${a.token}${a.site ? `, site ${a.site}` : ''} (from "${a.raw}")`);
          console.log('        this is a registry row, not a descriptor: set ats and token on the '
            + 'registry entry and re-run scout.');
        }
        if (investigation.job_list_page) {
          const jl = investigation.job_list_page;
          if (!jl.url) console.log(`      · ${jl.note}`);
          else if (jl.skipped) console.log(`      · job-list link ${jl.url}: ${jl.skipped}`);
          else if (jl.error) console.log(`      · followed job-list link ${jl.url} -> ${jl.status} ${jl.error}`);
          else {
            console.log(`      · followed the job-list link to ${jl.url} (${jl.page_bytes} bytes): `
              + `${jl.jsonld_count} JSON-LD, ${jl.microdata_count} microdata, ${jl.endpoints.length} endpoint(s)`);
            for (const st of jl.embedded_state ?? []) {
              for (const a of st.job_shaped_arrays ?? []) {
                console.log(`          jobs at ${a.path}: ${a.members} row(s), `
                  + `title=${a.title_field} place=${a.place_field} id=${a.id_field}`);
                console.log(`          fields: ${a.fields.join(', ')}`);
                for (const s of a.sample) console.log(`          · ${s}`);
              }
            }
            for (const e of (jl.endpoints ?? []).slice(0, 3)) {
              console.log(`      · candidate endpoint on the job-list page (score ${e.score}) ${e.url}`);
            }
            if (jl.requisition_links) {
              console.log(`          ${jl.requisition_links.count} requisition-shaped link(s) in the markup`
                + `${jl.requisition_links.count ? ', which IS an enumeration source when there is no sitemap' : ''}`);
              for (const u of jl.requisition_links.sample) console.log(`          · ${u}`);
            }
            if (jl.jobposting_shape) console.log(`          JobPosting appears as: ${describeShapeLine(jl.jobposting_shape)}`);
            for (const u of (jl.url_literal_sample ?? []).slice(0, 6)) console.log(`          literal: ${u}`);
          }
        }
        if (investigation.jsonld_count) {
          console.log(`      · ${investigation.jsonld_count} JSON-LD JobPosting(s) on the page itself, readable with no API at all`);
        }
        for (const st of investigation.embedded_state) {
          console.log(`      · embedded state ${st.name}${st.bytes ? ` (${st.bytes} bytes)` : ''}`
            + `${st.note ? `, ${st.note}` : ''}`);
          /**
           * WHERE the jobs are, not just that a blob exists. "embedded state __NEXT_DATA__
           * (220398 bytes)" is where this used to stop, and it supports no next step: the
           * top-level keys of a Next.js blob are the framework's scaffolding either way, so it
           * cannot tell "the board is in here" from "this is the marketing page's payload".
           */
          for (const a of st.job_shaped_arrays ?? []) {
            console.log(`          jobs at ${a.path}: ${a.members} row(s), `
              + `title=${a.title_field} place=${a.place_field} id=${a.id_field}`);
            console.log(`          fields: ${a.fields.join(', ')}`);
            for (const t of a.sample) console.log(`          · ${t}`);
          }
          if (!st.job_shaped_arrays?.length && st.keys) {
            console.log('          nothing job-shaped in this blob: it holds '
              + `${st.keys.join(', ')} and no array of rows carrying a title with a place or an id`);
          }
        }
        if (investigation.search_params?.length) {
          const q = investigation.search_params.filter(p => p.kind === 'search');
          const l = investigation.search_params.filter(p => p.kind === 'location');
          console.log('      · this page\'s own search parameters, for a manual_search deep link: '
            + investigation.search_params.map(p => `${p.param}${p.sample ? `=${p.sample}` : ''}`).join(', '));
          if (q.length) {
            console.log(`        suggested search_template: ${investigation.redirected_to ?? t.careers_url}`
              + `?${q[0].param}={q}${l.length ? `&${l[0].param}=San+Jose` : ''}`);
            console.log('        CLICK IT before pasting it into the registry. This is measured, not verified.');
          }
        }
        for (const e of investigation.endpoints.slice(0, 5)) {
          console.log(`      · candidate endpoint (score ${e.score}, seen ${e.occurrences}x) ${e.url}`);
        }
        for (const pc of investigation.placeholder_context ?? []) {
          console.log(`      · TEMPLATE, and the source around it names what fills it: ${pc.url}`);
          console.log(`        in ${pc.found_in}`);
          if (pc.assigned?.length) {
            console.log(`        ${pc.identifier} is assigned: ${pc.assigned.map(a => `"${a}"`).join(', ')}`);
            console.log('        THAT IS THE BOARD TOKEN. Set it on the registry row and re-run scout.');
          } else if (pc.identifier) {
            console.log(`        waiting on \`${pc.identifier}\`, and no string assignment to it was found here`);
          }
          for (const src of pc.source) console.log(`        | ${src.replace(/\s+/g, ' ').slice(0, 300)}`);
        }
        for (const w of (investigation.weak_endpoints ?? []).slice(0, 4)) {
          console.log(`      · weak lead (score ${w.score}) ${w.url}`);
        }
        for (const sm of investigation.sitemaps ?? []) {
          console.log(`      · sitemap advertised in robots.txt: ${sm}`);
        }
        for (const pc of investigation.probed_candidates ?? []) {
          if (pc.skipped) { console.log(`      · poked ${pc.url}: skipped, ${pc.skipped}`); continue; }
          const shape = pc.top_level_keys ? `keys: ${pc.top_level_keys.join(', ')}`
            : pc.json_array_length != null ? `JSON array of ${pc.json_array_length}`
            : pc.is_json ? 'JSON' : (pc.content_type ?? 'not JSON');
          console.log(`      · poked ${pc.url} → ${pc.status} ${shape}`);
          if (pc.body_hint) console.log(`          says: ${pc.body_hint.replace(/\s+/g, ' ').slice(0, 140)}`);
        }
        if (!investigation.endpoints.length && !investigation.jsonld_count) {
          console.log(`      · no job-shaped endpoint found in ${investigation.page_bytes} bytes `
            + `(${investigation.url_literals_seen} URL literals seen; `
            + `${investigation.scripts_seen} script(s) named, ${investigation.scripts_selected} selected, `
            + `${investigation.scripts_read} actually read)`);
        }
      } else {
        if (investigation.dead_careers_url) {
          // Loudest line the probe prints, because it is the cheapest defect on this list to fix
          // and the most expensive to leave: it silently invalidates every other finding.
          console.log(`      DEAD careers_url for ${t.id}: HTTP ${investigation.status}. `
            + 'Nothing below was attempted and nothing about this employer can be concluded.');
          for (const a of investigation.careers_urls_tried ?? [{ url: t.careers_url, status: investigation.status }]) {
            console.log(`        HTTP ${a.status ?? '?'}  ${a.url}`);
          }
          console.log('        Fix the registry row, then re-probe. A candidate may carry '
            + '`careers_urls` (a list) so several hypotheses are graded in ONE run.');
        } else if (investigation.refused_careers_url) {
          console.log(`      careers_url REFUSED for ${t.id}: HTTP ${investigation.status}. A rate limit, defence or outage, not a dead `
            + 'address: leave the registry row alone and probe again next run.');
        } else {
          console.log(`      investigation failed: ${investigation.error}`);
        }
      }
    }

    /**
     * Recognise the platform from what the investigation FOUND, and probe it in this round.
     *
     * The loop was open here, and that is what made this programme feel like grinding. The
     * investigation was already collecting the exact evidence that names an employer's ATS,
     * and then printing it for a human to read. So every round went: run the probe, read the
     * output, recognise `/api/favorite_position` as Eightfold by eye, hand-write a descriptor,
     * commit, run the probe again. One employer per round trip, and a person in the middle of
     * a step that is pure pattern matching.
     *
     * The 2026-08-16 round made the cost obvious. Of 20 unresolved employers, the endpoints in
     * the evidence file named the platform outright for at least seven: Microsoft and Nutanix
     * both served `/api/favorite_position` (Eightfold), Stanford and Oracle both served
     * `recruitingCESearchAutoSuggestions` (Oracle HCM), Arista served `/job-api/public/search/
     * widgets/` (Phenom). Every one of those platforms already had a tested descriptor template
     * in lib/ats-platforms.mjs. Nothing was missing except the wire between them.
     *
     * The fingerprint now reads the discovered endpoints as well as the page text, and a hit
     * is probed immediately. Investigate, recognise, probe, evidence, in one run. And it stays
     * evidence: the descriptor is a hypothesis until this same round's mapping gate passes it,
     * exactly like every other descriptor here.
     */
    let recognised = null;
    if (!winner && !declined && investigation?.ok) {
      /**
       * A cross-origin row contributes the URL it was RESOLVED AGAINST, never the URL it
       * resolved to.
       *
       * The resolved URL in that case is a path we synthesised on the employer's host by
       * taking a vendor widget's relative literal and hanging it off the employer's origin. It
       * exists nowhere, and fingerprinting it is how "Arista is Phenom" got into two documents
       * and the ledger. The base it resolved against is the vendor's own bundle URL, which is
       * a thing the employer genuinely loads and therefore genuine evidence: for Arista that
       * is static.smartrecruiters.com, which now fingerprints as SmartRecruiters and is the
       * right answer.
       */
      /**
       * `investigation.platform_hit` IS the recognition now, computed inside investigate()
       * from every piece of evidence it holds: the page's own URL literals, the job-list page
       * it followed, the discovered endpoints and the poked candidates. See
       * `careersEvidenceHaystack`. This site used to rebuild a second, narrower haystack out
       * of endpoints alone, under a comment claiming it read the page text as well.
       *
       * The fallback keeps this working against an evidence file written before the field
       * existed, and it uses the same shared predicate rather than a third construction.
       */
      const hit = investigation.platform_hit ?? fingerprintPlatform(careersEvidenceHaystack({
        endpoints: investigation.endpoints ?? [],
        weakEndpoints: investigation.weak_endpoints ?? [],
        probedCandidates: investigation.probed_candidates ?? [],
      }), investigation.careers_url_used ?? t.careers_url);
      if (hit) {
        // Eightfold's `domain` parameter is the EMPLOYER's domain, not the host serving the
        // API. Prefer the employer's own careers URL and fall back to the API host, because
        // `nutanix.eightfold.ai` and `apply.careers.microsoft.com` need opposite treatments and
        // only registrableDomain knows which is which.
        const domain = hit.platform === 'eightfold'
          ? (registrableDomain(investigation.careers_url_used ?? t.careers_url) ?? registrableDomain(hit.host))
          : undefined;
        const descriptor = descriptorFor(hit.platform, { ...hit, ...(domain ? { domain } : {}) });
        console.log(`      · platform recognised from the discovered endpoints: ${hit.platform}`
          + `${hit.host ? ` on ${hit.host}` : ''} (from "${hit.raw}")`);
        if (!descriptor) {
          // Recognised and still unreadable is a real, reportable state. Saying so is the whole
          // difference between "we have not looked" and "we looked, and this one needs work".
          recognised = { platform: hit.platform, params: hit, probed: false,
            note: RECOGNISED_BUT_UNREAD[hit.platform]
              ?? 'recognised, but no descriptor template exists for this platform yet' };
          console.log(`        no descriptor template yet: ${recognised.note}`);
        } else {
          await politePause();
          const pr = await probeDescriptor(t, descriptor, searchTerms);
          attempts.push({ hypothesis: `platform ${hit.platform}, recognised from discovered endpoints`,
            confidence: 'low', ...pr });
          const mark = pr.verdict === 'ok' ? '✓' : '✗';
          console.log(`        ${mark} probed the ${hit.platform} descriptor → ${pr.verdict}`
            + `${pr.count ? ` (${pr.count} rows)` : ''}`);
          if (pr.error) console.log(`          ${pr.error}`);
          recognised = { platform: hit.platform, params: hit, probed: true, verdict: pr.verdict };
          if (pr.verdict === 'ok') {
            winner = { descriptor, evidence: pr };
            for (const s of pr.samples) console.log(`        · ${String(s.title).slice(0, 60)}  [${s.location}]`);
          }
        }
      }
    }

    if (investigation?.dead_careers_url) deadCareersUrls.push({ id: t.id, tier: t.tier ?? null, url: t.careers_url, status: investigation.status, tried: investigation.careers_urls_tried ?? null });
    results.push({
      id: t.id, name: t.name, source: t.source, tier: t.tier ?? null,
      resolved: Boolean(winner),
      attempts,
      ...(investigation ? { investigation } : {}),
      ...(recognised ? { platform_recognised: recognised } : {}),
      ...(winner ? { descriptor: winner.descriptor } : {}),
    });
  }

  const ok = results.filter(r => r.resolved);
  const blocked = results.filter(r => r.attempts.some(a => a.verdict === 'disallowed'));
  const notReached = results.filter(r => r.verdict === 'not_reached');

  // One request per open origin. Cheap, and it settles four employers either way.
  console.log('\nSurveying the robots.txt questions still open:');
  const robotsSurvey = await surveyRobots([...ROBOTS_QUESTIONS.map(q => ({ ...q, asked_for: [...q.asked_for] })), ...closureQuestions(registry.companies)], { pause: politePause });

  const stamp = new Date().toISOString();
  const payload = {
    generated_at: stamp,
    probed: results.length - notReached.length,
    resolved: ok.length,
    // Counted separately and named, never folded into "probed". A round that ran out of clock
    // has a different fix (run it again) from a round that measured and found nothing (go read
    // where the endpoint is), and a single unresolved count cannot tell them apart.
    not_reached: notReached.map(r => r.id),
    robots_disallowed: blocked.map(r => r.id),
    // Open robots questions, surveyed every round. See ROBOTS_QUESTIONS: the SmartRecruiters
    // closure was reasoned from ONE origin and applied to four, and robots.txt is per origin.
    robots_survey: holdLostRefusals(robotsSurvey, prior?.robots_survey),
    results: results.map(r => ({ ...r, asked_at: stamp })),
  };
  /**
   * EVERY run merges into the evidence file. It must never replace it.
   *
   * `--only=cisco,tiktok` wrote a latest.json containing five employers, and the coverage
   * ledger then reported Uber, Microsoft and LinkedIn as "never probed, candidate descriptor
   * needed". All three had been probed; Uber's row even carried a robots.txt decline, which is
   * a permanent finding about an employer's stated wish. A scoped run destroyed it.
   *
   * The merge used to run ONLY for a scoped call, on the reasoning that an unscoped run always
   * covers every target. That reasoning misses the round-budget guard above: a full run that
   * hits ROUND_BUDGET_MS mid-walk writes `not_reached` stubs for whatever is left, and those
   * were then written unmerged, silently overwriting real prior evidence for the same
   * employers. Same failure, reached from the other door. mergeProbeResults now treats a
   * `not_reached` stub as absent when prior evidence exists, so merging unconditionally is safe
   * on the ordinary path (a complete run's ids are a superset of prior's, so nothing is carried)
   * and is what actually protects the timeout path.
   */
  const dir = dataPath('probes');
  await mkdir(dir, { recursive: true });
  {
    const { results: merged, carried } = mergeProbeResults(payload.results, prior?.results);
    payload.results = merged;
    if (carried) {
      payload.carried_forward = carried;
      if (only.length || flag('from-health') || flag('live-only')) {
        payload.scoped_to = only.length ? only : (flag('live-only') ? 'live descriptors' : 'health-flagged');
      }
      console.log(`\ncarried forward ${carried} employer(s) with no fresh result this run, `
        + 'so their evidence is not destroyed by a partial probe.');
    }
  }
  await writeFileAtomic(join(dir, `${stamp.slice(0, 10)}.json`), JSON.stringify(payload, null, 2) + '\n', 'utf8');
  await writeFileAtomic(join(dir, 'latest.json'), JSON.stringify(payload, null, 2) + '\n', 'utf8');

  console.log(`\n${ok.length}/${results.length - notReached.length} resolved. Evidence written to data/probes/${stamp.slice(0, 10)}.json`);
  if (notReached.length) {
    console.log(`\n${notReached.length} employer(s) NOT REACHED before the round budget ran out: `
      + `${notReached.map(r => r.id).join(', ')}`);
    console.log('Nothing was measured for these. Run probe again; un-probed employers go first.');
  }
  if (deadCareersUrls.length) {
    /**
     * Printed before anything else in the summary, because it is the cheapest defect on the
     * list to fix and the most expensive to leave: it makes every other finding for that
     * employer vacuous while looking exactly like a finding.
     */
    console.log(`\n${deadCareersUrls.length} employer(s) have a DEAD careers_url, so nothing `
      + 'could be investigated for them and nothing about them can be concluded:');
    for (const d of deadCareersUrls) {
      console.log(`  t${d.tier ?? '?'} ${String(d.id).padEnd(16)} HTTP ${d.status}  ${d.url}`);
    }
    console.log('  These are REGISTRY defects, not unreadable employers. Fix the URL and re-probe.');
  }
  if (blocked.length) {
    console.log(`\n${blocked.length} employer(s) declined by robots.txt: ${blocked.map(r => r.id).join(', ')}`);
    console.log('These stay manual links. That is a stated wish, not a barrier to route around.');
  }
  if (ok.length) {
    console.log('\nRegistry rows to paste, each already carrying the evidence that justifies it:\n');
    for (const r of ok) {
      const ev = r.attempts.find(a => a.verdict === 'ok');
      console.log(`  // ${r.id}: ${ev.count} rows, ${ev.mapping.in_box_of_sampled}/${ev.mapping.sampled} sampled in box, probed ${stamp.slice(0, 10)}`);
      const isJsonLd = r.descriptor.descriptor_kind === 'jsonld' || r.descriptor.kind === 'jsonld';
      const row = isJsonLd
        ? { id: r.id, name: r.name, ats: 'jsonld', confidence: 'high',
            descriptor: {
              origin: r.descriptor.origin, url_pattern: r.descriptor.url_pattern,
              max_pages_per_run: r.descriptor.max_pages_per_run ?? 120,
              max_sitemaps: r.descriptor.max_sitemaps ?? 4,
            } }
        : { id: r.id, name: r.name, ats: 'httpjson', confidence: 'high', descriptor: r.descriptor };
      console.log(`  ${JSON.stringify(row)},`);
    }
  }
  console.log('\nNothing was committed to the registry. Paste deliberately.');
  return 0;
}

/**
 * Only run when invoked directly. Without this, importing anything from this file starts a live
 * probe round against every employer, which is why nothing here could be unit tested and why
 * `node -e "import('./engine/probe.mjs')"` hangs for minutes making real requests.
 */
if (isEntrypoint(import.meta.url)) runAsCommand(main);

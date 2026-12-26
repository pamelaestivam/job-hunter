#!/usr/bin/env node
/**
 * ingest.mjs: turn ONE weblink into ONE committed, scored requisition.
 *
 *   node engine/ingest.mjs https://boards.greenhouse.io/acme/jobs/123
 *   node engine/ingest.mjs <url> --force            read the link even when a stored copy exists
 *   node engine/ingest.mjs <url> --force --render   open the page in a real browser and read what is drawn
 *   node engine/ingest.mjs --list                   what is in the inbox
 *
 * Design of record: `docs/16-url-to-resume.md`. Requirements R1.1 to R1.10 are implemented
 * here and in `lib/ingest.mjs`; the pure extraction lives there so it can be tested with no
 * network, and everything that touches the outside world lives here.
 *
 * ## The two rules this file exists to hold
 *
 * **It writes NOTHING outside `data/inbox/`.** (R1.9.) `data/jobs.json` is rewritten wholesale
 * by every scout run, and `recordSightings` expires any requisition whose company feed did not
 * return it. An ingested role has no feed to be returned by, so merging it into the corpus
 * would have the next sweep quietly mark it closed about six hours later. The inbox is
 * append-only and owned by this file. `assertInboxOnly()` makes that a check rather than a
 * habit, because the failure it prevents is the one unrecoverable accident in this repo.
 *
 * **It reads exactly one requisition.** (R1.1.) At most two requests reach the employer: the
 * page, and that page's own per-requisition API endpoint. No board listing, no search, no link
 * following. That property is what makes reading a link categorically different from
 * harvesting a board, and it is why `detailApiFor()` in lib/ingest.mjs refuses to return a
 * board-shaped endpoint even where one would be convenient.
 *
 * ## Where this actually runs
 *
 * Almost certainly on a GitHub Actions runner, via `.github/workflows/ingest.yml`. The Claude
 * session that develops this repo cannot reach an ATS host: the agent proxy returns 403 CONNECT
 * and WebFetch is Cloudflare-blocked (CLAUDE.md §6). This file does not care which side of that
 * it runs on. It tries the fetch, and when the fetch fails for the reason it always fails, it
 * says so in the one sentence that tells a session what to do next instead of leaving a stack
 * trace that reads like the URL was wrong.
 */

import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyLocation, VERDICT, mandatoryOfficeOutOfBox } from './lib/geo.mjs';
import { loadRegistry, loadCoreRegistry } from './lib/registry.mjs';
import { searchLanes, MIN_STORE_BODY, LANES } from './lib/posting-lanes.mjs';
import { execFileSync } from 'node:child_process';
import { scoreJob } from './lib/score.mjs';
import { checkRobots } from './lib/robots.mjs';
import { netFetch } from './lib/net-client.mjs';
import {
  parseHarkCapture, captureToPostingText, compareCaptureToStructured, captureSummary, requirementsVerdict, captureMatchesRequisition,
} from './lib/page-capture.mjs';
export { requirementsVerdict };
import { DATA_DIR } from './lib/store.mjs';
import { writeFileAtomic } from './lib/atomic-write.mjs';
import {
  classifyUrl, extractJsonLdPostings, extractMicrodataPostings, postingFromAtsJson, postingFromHtml,
  mergePostings, diagnoseHtml, toJob, companyIdFrom, employerOwnsHost, baseDomain, isJunkTitle,
  MARKETPLACE_POLICY,
  corpusMatch,
} from './lib/ingest.mjs';
import { readJsonFileExact } from './lib/loaders.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { verifyCommand } from './lib/routes.mjs';
import { addressKey, workdayPageFlag } from './lib/liveness.mjs';
import { workdayPathKey } from './lib/workday-pages.mjs';
import { PROFILE_ID, profilePath, HARK_DIR_REL, roleName } from './lib/paths.mjs';
/** Names come from the team in youwork.json; the code names roles, never people. */
const CAND = roleName('candidate'), COACH = roleName('coach');

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
export const INBOX_DIR = join(DATA_DIR, 'inbox');

const UA = 'YouWork-JobScout/1.0 (single requisition read; contact via repo owner)';

/* ───────────────────────────────────────────────────────────── the fetcher */

/**
 * The egress proxy refusing, in the words it actually uses.
 *
 * MEASURED 2026-08-18, and it is the reason this constant exists rather than a guess. The agent
 * proxy in this container answers EVERY non-allowlisted host with a real HTTP 403 whose body is:
 *
 *     Host not in allowlist: www.google.com. Add this host to your network egress settings...
 *
 * That is a 403 response, not a thrown connection error. The first version of this file only ever
 * set `transport_blocked` from the CATCH branch, so the proxy block, which is the single failure
 * this whole feature exists to route around, fell through to the generic path and told the user
 * "The page answered HTTP 403. Check the link is the requisition itself rather than a search
 * result." That is a wrong answer twice over: it blames her link, and it hides the one action
 * that works. It is also precisely the "I cannot read that link" outcome CLAUDE.md §1b says is
 * now forbidden.
 */
const PROXY_REFUSAL = /host not in allowlist|__agentproxy|proxy authentication required|tunneling socket could not be established/i;

/** Transient statuses worth one more try. A single 503 should not cost her the requisition. */
const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * One HTTP GET, with the failure classified rather than thrown, and retried when transient.
 *
 * Three outcomes matter and they want three different next moves:
 *
 *   `transport_blocked`  PROVEN to be our side. Run it on the runner. Says nothing about the
 *                        employer.
 *   `ambiguous_block`    a 401/403/429 with no proxy signature. Could be our egress, could be the
 *                        employer declining a bot. We genuinely cannot tell from in here, and the
 *                        runner is the instrument that tells them apart, so we say both and route
 *                        there rather than picking one and sounding certain.
 *   everything else      an ordinary HTTP answer.
 */
async function httpGet(url, opts = {}) {
  const { retries = 2 } = opts;
  let last = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt) await sleep(400 * 2 ** (attempt - 1));
    last = await httpGetOnce(url, opts);
    if (last.ok || last.transport_blocked || !RETRY_STATUS.has(last.status)) break;
  }
  return last;
}

async function httpGetOnce(url, { fetchImpl = netFetch, timeoutMs = 20_000, accept = 'text/html,application/json' } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: ctl.signal,
      redirect: 'follow',
      headers: { 'user-agent': UA, accept },
    });
    const body = await res.text();
    const proxied = !res.ok && (res.status === 407 || PROXY_REFUSAL.test(body));
    return {
      ok: res.ok,
      status: res.status,
      body,
      url: res.url || url,
      transport_blocked: proxied,
      ambiguous_block: !res.ok && !proxied && [401, 403, 429].includes(res.status),
      ...(proxied ? { error: firstLine(body) || `HTTP ${res.status} from the egress proxy` } : {}),
    };
  } catch (e) {
    // Node's fetch (undici) wraps every network-layer failure in the same generic top-level
    // message, `TypeError: fetch failed`, regardless of cause; the real signal is nested in
    // `e.cause`. Matching "fetch failed" itself, as an earlier version of this did, made this
    // branch true for essentially any thrown exception at all, so a genuinely dead or typo'd
    // link was told "This is the known egress block, NOT a problem with the link" even when read
    // from the runner, where egress is not the issue. `ENOTFOUND` (DNS lookup failure) is left
    // out for the same reason: it fires identically for a host our egress blocks and for a host
    // that plain does not exist, so it cannot tell the two apart either.
    const msg = e?.message || String(e);
    const cause = e?.cause;
    const causeMsg = cause?.message || (cause ? String(cause) : '');
    const causeCode = cause?.code || '';
    const signal = `${msg} ${causeMsg} ${causeCode}`;
    // Measured 2026-10-30 in a session whose proxy denies the host: Node's fetch reports a refused CONNECT tunnel as
    // `fetch failed` with the cause `Request was cancelled.` and no proxy words at all, while curl on the same host says
    // "CONNECT tunnel failed, response 403". It is a block on OUR side when a proxy is configured and the request
    // was cancelled by the dispatcher (a timeout reads "This operation was aborted" instead), so it is routed like one.
    const viaProxy = Boolean(process.env.HTTPS_PROXY || process.env.https_proxy);
    const blocked = PROXY_REFUSAL.test(signal) || /ECONNREFUSED|EPROTO|CONNECT|certificate/i.test(signal)
      || (viaProxy && /request was cancelled/i.test(signal));
    return {
      ok: false, status: 0, body: '', error: causeMsg || msg, transport_blocked: blocked, ambiguous_block: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

const firstLine = s => String(s ?? '').split('\n')[0].trim().slice(0, 160);

/**
 * The sentence to print when a read did not get through, and the action that follows it.
 *
 * Kept in one place because it is the message the whole feature is judged by: a session that
 * prints the wrong thing here sends a person off to fetch a job description by hand, which is the
 * exact chore /jd was built to remove. Every hint names the NEXT ROUTE a session can take itself.
 */
export const NEXT_ROUTE = 'Read it again from this session with `NODE_USE_ENV_PROXY=1 node engine/ingest.mjs <link> --force --render`, which opens the one page in a real browser. If the host refuses that too, name the host, and look for the same requisition on the employer\'s own site.';

function blockedResult({ r, requests, gate, status, what, host = null }) {
  if (r.transport_blocked) {
    return {
      ok: false, requests, robots: gate, http_status: status,
      error: `${what} is unreachable from this container: ${r.error}`,
      hint: `This is the known egress block${host ? ` (this environment's network policy denies ${host})` : ''}, NOT a problem with the link. Routes left, in order: ${NEXT_ROUTE} `
        + `Or the owner can allow ${host ?? 'that host'} in the environment's network settings, and every session then reads it directly. Meanwhile keep working on whatever does not need the page.`,
    };
  }
  if (r.ambiguous_block) {
    return {
      ok: false, requests, robots: gate, http_status: status,
      error: `${what} answered HTTP ${r.status} with no proxy signature, so this is either our egress or the employer declining an automated request.`,
      hint: `Those two want the same next step and a real browser tells them apart. ${NEXT_ROUTE} If it answers there, it was how we asked. If it answers ${r.status} there too, the employer declines automated requests: `
        + 'find the employer\'s own link for the same requisition and run that, or read the page in a real browser with `--force --render` (this session\'s browser, a Claude-in-Chrome or built-in browser tool).',
    };
  }
  if (!r.status) {
    return {
      ok: false, requests, robots: gate, http_status: status,
      error: `${what} gave no HTTP answer at all${r.error ? ` (${r.error})` : ''}.`,
      hint: `No answer is a network fact, not a verdict on the link. From a session it is usually the network policy${host ? ` denying ${host}` : ''}. ${NEXT_ROUTE} `
        + 'If a browser gets no answer either, then check the link itself.',
    };
  }
  return {
    ok: false, requests, robots: gate, http_status: status,
    error: `${what} answered HTTP ${r.status}.`,
    hint: 'Check the link is the requisition itself rather than a search result, then try again.',
  };
}

/** robots.mjs wants `{status, ok, text()}`; give it the same transport the read uses. */
function robotsFetchImpl(fetchImpl) {
  return async (url) => {
    const r = await httpGet(url, { fetchImpl, accept: 'text/plain' });
    return { status: r.status, ok: r.ok, text: async () => r.body };
  };
}

const looksJson = s => /^\s*[[{]/.test(String(s ?? ''));

/* ───────────────────────────────────────────────────────── employer resolution */

/**
 * Which registry employer is this link for? (docs/16 CDR-2.)
 *
 * `companyScore` is a real component of the total, so an employer the registry has never heard
 * of cannot simply be scored as tier-null and left to look like a considered judgment. Resolve
 * by host, then by the ATS board token, then by name. When nothing matches, synthesize a
 * neutral entry and set `company_resolved: false` so the caveat travels with the record instead
 * of being lost between here and the kit.
 */
export function resolveCompany(registry, cls, companyName) {
  const list = Array.isArray(registry) ? registry : (registry?.companies ?? []);
  const host = cls.host ?? '';
  const hint = (cls.employer_hint ?? '').toLowerCase();
  const nameId = companyName ? companyIdFrom(companyName) : null;

  const sameHost = url => {
    try { return new URL(url).hostname.toLowerCase() === host; } catch { return false; }
  };
  // Only for an employer's OWN domain. On an ATS host the registrable domain is the ATS vendor,
  // so `boards.greenhouse.io` would try to resolve an employer called "greenhouse".
  const hostId = !cls.ats && host ? baseDomain(host).split('.')[0] : null;

  const rules = [
    // The three host-shaped rules below are for an employer's OWN domain only. On a shared ATS host (jobs.ashbyhq.com,
    // boards.greenhouse.io, jobs.lever.co) every employer has the same host, so the first registry row whose
    // careers_url sat on that host won: an Applied Intuition Ashby link resolved to Confluent (ledger row
    // ingest-ashby-tenant-mislabel). On an ATS host the employer is the BOARD TOKEN, matched by the `ats token` rule.
    ['host', () => (cls.ats ? null : list.find(c => c.host && c.host.toLowerCase() === host))],
    ['domain', () => (cls.ats ? null : list.find(c => c.domain && (host === c.domain || host.endsWith(`.${c.domain}`))))],
    // Google sits in the registry as `manual_search` with a careers_url and NO host and NO domain
    // field, so every rule above missed it and a link to google.com resolved as an unknown
    // employer called "www.google.com". It is tier 1, which is 4 real points of company quality,
    // and the record said "not in the employer registry" about the most-watched employer on the
    // list. Measured on this exact link before the fix.
    ['careers url', () => (cls.ats ? null : list.find(c => sameHost(c.careers_url) || sameHost(c.search_template)))],
    ['ats token', () => (hint ? list.find(c => (c.token ?? '').toLowerCase() === hint || (c.tenant ?? '').toLowerCase() === hint) : null)],
    ['employer name', () => (nameId ? list.find(c => c.id === nameId || companyIdFrom(c.name) === nameId) : null)],
    ['host name', () => (hostId ? list.find(c => c.id === hostId) : null)],
  ];

  for (const [matchedBy, find] of rules) {
    const hit = find();
    if (hit) return { company: hit, resolved: true, matchedBy };
  }

  return {
    company: {
      id: companyIdFrom(companyName, cls.employer_hint || cls.host),
      name: companyName || cls.employer_hint || cls.host,
      tier: null,
      benefits_verified: false,
    },
    resolved: false,
    matchedBy: null,
  };
}

/* ─────────────────────────────────────────────────────────────── the ladder */

/**
 * Read one requisition. Pure enough to test: every side effect arrives through `fetchImpl`.
 *
 * @returns {{ok: boolean, record?: object, error?: string, hint?: string, requests: string[]}}
 */
export async function readRequisition(rawUrl, {
  fetchImpl = netFetch,
  pastedText = null,
  companyOverride = null,
  titleOverride = null,
  locationOverride = null,
  checkRobotsImpl = checkRobots,
  capture = null,
} = {}) {
  const requests = [];
  const notes = [];

  const cls = classifyUrl(rawUrl);
  if (!cls.ok) return { ok: false, error: cls.error, requests };

  if (cls.marketplace && MARKETPLACE_POLICY === 'refuse') {
    return {
      ok: false, requests,
      error: `${cls.marketplace} is a job marketplace and MARKETPLACE_POLICY is set to refuse. `
        + 'Find the employer\'s own link for the same requisition and run that one.',
    };
  }

  /* ── R1.3: robots.txt, before the first request, fail closed ───────────────────── */
  //
  // Skipped entirely on the pasted-text path, and that is a correctness point rather than an
  // optimisation. robots.txt governs AUTOMATED requests. When a human opens the page and copies
  // the description, no automated request is made to the employer at all, so there is nothing for
  // robots.txt to have an opinion about. Consulting it anyway had two bad effects: it made the
  // one path that is supposed to work without a network make a network call, and on a container
  // whose egress is blocked it stamped every hand-read record with
  // `robots: {verdict: "unknown", reason: "robots.txt returned HTTP 403"}`, which reads like the
  // employer refused us when nobody refused anybody.
  let gate = { verdict: 'not_applicable', reason: 'a human read the page, so no automated request was made to the employer' };
  // OWNER RULING, 2026-10-17 (the candidate, repo owner): READING ONE PAGE IS NOT THE SWEEP.
  // This tool reads the single link a person handed us, to understand or gain context. That is the
  // same category as pasted text and as a person opening the page in a browser, so a robots.txt
  // `Disallow` is RECORDED here but does not stop the read. robots.txt keeps its full force on the
  // SWEEP (scout, pulse, probe, discover, verify-live and any bulk or automated board reading),
  // which never goes through this function. Scope stays narrow: one URL, never a link found on the
  // page, never a board (CLAUDE.md rule 8). The marketplace host's robots.txt is not even fetched.
  if (!pastedText && cls.marketplace) {
    gate = { verdict: 'owner_directed', reason: 'a person-directed single-page read of a marketplace link (owner ruling 2026-10-17); the marketplace robots.txt is not consulted' };
  } else if (!pastedText) {
    gate = await checkRobotsImpl(cls.url, { fetchImpl: robotsFetchImpl(fetchImpl) });
    requests.push(`${cls.origin}/robots.txt`);
    if (gate.verdict === 'disallowed') {
      notes.push(`robots.txt says Disallow for this path (${gate.reason}); read anyway as a single person-directed page (owner ruling 2026-10-17). The sweep still honours it.`);
      gate = { ...gate, verdict: 'disallowed_single_page_read' };
    }
    if (gate.verdict === 'unknown') {
      notes.push(`robots.txt could not be read (${gate.reason}), so it neither permitted nor refused this path`);
    }
  }

  /* ── the rungs ─────────────────────────────────────────────────────────────────── */
  const rungs = [];
  let atsPosting = null;
  let jsonldPosting = null;
  let htmlPosting = null;
  // Per rung, never a single number. The first version kept one `httpStatus` and the last write
  // won, so a link whose page answered 200 through JSON-LD was recorded as `http_status: 404`
  // because the optional API rung had 404'd first. A record that says 404 about a read that
  // succeeded is worse than one that says nothing: the next person to look at it concludes the
  // link is dead.
  const status = {};
  let fetchedUrl = cls.url;

  // Rung 2 first when the host has a per-requisition endpoint, because it is one request and it
  // is better fielded than anything on the page. If it answers with a real body we never fetch
  // the page at all, which is both faster and better citizenship.
  if (cls.detail_api && !pastedText) {
    const r = await httpGet(cls.detail_api, { fetchImpl, accept: 'application/json' });
    requests.push(cls.detail_api);
    status.detail_api = r.status || (r.transport_blocked ? 'blocked' : 'error');
    if (r.ok && looksJson(r.body)) {
      try {
        atsPosting = postingFromAtsJson(cls.ats, JSON.parse(r.body), cls);
        if (atsPosting) rungs.push('ats_api');
      } catch { notes.push(`${cls.ats} API answered ${r.status} but the body was not JSON we could read`); }
    } else if (r.transport_blocked) {
      notes.push(`the ${cls.ats} API is unreachable from here (${r.error})`);
    } else {
      notes.push(`the ${cls.ats} per-requisition API answered ${r.status || r.error}`);
    }
  }

  const haveBody = atsPosting && (atsPosting.description ?? '').length >= 200;

  if (pastedText) {
    // R1.10. A human read the page, so this is the most trustworthy body we can have, and it is
    // the path that always works no matter what the network does.
    htmlPosting = postingFromHtml(pastedText.trim().startsWith('<') ? pastedText : `<body>${escapeForBody(pastedText)}</body>`, cls.url);
    rungs.push('pasted_text');
  } else if (!haveBody) {
    const r = await httpGet(cls.url, { fetchImpl });
    requests.push(cls.url);
    status.page = r.status || (r.transport_blocked ? 'blocked' : 'error');
    fetchedUrl = r.url ?? cls.url;
    if (!r.ok) {
      if (!atsPosting && !capture) {
        return { ...blockedResult({ r, requests, gate, status, what: 'The page', host: cls.host }), notes };
      }
      notes.push(capture
        ? `the page itself answered ${r.status || r.error} to this session, so the ${capture.source === 'hark_capture' ? 'Hark capture' : 'rendered read'} is the only copy of the page`
        : `the page itself answered ${r.status || r.error}, so only the API rung was read`);
    } else if (workdayPageFlag(r.body).available === false) {
      // The page itself says no posting is published at this address (lib/liveness.mjs workdayPageFlag). Some of these pages still carry a
      // JobPosting block with an empty title and the company's general text, which used to be read here as the posting (2026-12-25).
      const why = 'the page itself says no posting is published at this address any more (Workday)';
      notes.push(why);
      if (!atsPosting && !capture) {
        return { ok: false, posting_unavailable: true, requests, robots: gate, http_status: status, notes,
          error: 'No posting is published at that address any more: the job closed, or the employer renamed it and it has a new link.',
          hint: 'Look for the same requisition number in the stored lists (run this command with the number alone) before calling it closed.' };
      }
    } else {
      // JSON-LD first, then the same schema.org vocabulary as microdata attributes. Both are
      // the employer's own published markup; only the carrier differs.
      let postings = extractJsonLdPostings(r.body);
      let markup = 'jsonld';
      if (!postings.length) {
        const md = extractMicrodataPostings(r.body);
        if (md.length) { postings = md; markup = 'microdata'; }
      }
      if (postings.length) {
        // More than one JobPosting on a page means the page lists several. We were asked for one
        // link, so take the one whose url or identifier matches what we were given, and only
        // fall back to the first when the page gives us nothing to discriminate on.
        jsonldPosting = pickPosting(postings, cls);
        rungs.push(markup);
        if (postings.length > 1) notes.push(`the page carried ${postings.length} JobPosting blocks; matched the one for this link`);
      }
      htmlPosting = postingFromHtml(r.body, cls.url);
      if (htmlPosting?.description) rungs.push('html');
      if (!postings.length) notes.push(`no JobPosting markup: ${diagnoseHtml(r.body)}`);
    }
  }

  // A capture of the RENDERED page (a real browser, or Hark's) outranks everything else: it is what
  // a person sees, including the minimum/preferred split, the pay, the departments and the status
  // that a client-rendered page never puts in its document. Then the employer's own API, then their
  // structured markup, then the page as text.
  let capturePosting = null;
  let differences = [];
  if (capture) {
    capturePosting = {
      title: capture.header.title ?? null,
      description: captureToPostingText(capture),
      locations: [],
      compensation: capture.compensation?.raw ?? null,
      department: capture.header.departments?.length ? capture.header.departments.join(' / ') : null,
    };
    rungs.unshift(capture.source);
    differences = compareCaptureToStructured(capture, jsonldPosting ? {
      qualification_items: jsonldPosting.structured_fields?.qualification_items ?? null,
      compensation: jsonldPosting.compensation,
      department: jsonldPosting.department,
      locations: jsonldPosting.locations,
    } : null);
  }
  const posting = mergePostings([capturePosting, atsPosting, jsonldPosting, htmlPosting]);
  if (capture?.header.locations?.length) {
    // The page's own wording of every office it lists, UNIONED with the structured data's offices, never
    // replacing them: a capture that parsed three of four offices must not make an in-box seat look out of
    // the box. A structured office whose city the page also lists is the same office and is not repeated.
    const city = l => String(l).split(',')[0].trim().toLowerCase();
    const have = new Set(capture.header.locations.map(city));
    const extra = posting.locations.filter(l => !have.has(city(l)));
    posting.locations = [...capture.header.locations, ...extra];
    notes.push(`locations: the ${capture.header.locations.length} the page lists${extra.length ? `, plus ${extra.length} only the structured data names (${extra.join('; ')})` : ''}`);
  }
  if (!capture) posting.structured_fields ??= jsonldPosting?.structured_fields ?? null;

  // ── fields recovered from the link itself, or stated by the person running this ──────
  //
  // READING HER URL IS NOT INVENTING A FIELD (R1.5). A slug she pasted is something she gave us,
  // and where it came from is recorded so nobody later mistakes it for the employer's own words.
  //
  // This matters most on the pasted-text path, which had NO title at all: `postingFromHtml` looks
  // for an <h1> or a <title> and hand-pasted description text has neither. A titleless job scores
  // through `titleGate = 0.35` in score.mjs, so a genuinely good role came out at 30 and the kit
  // built a directory with an empty slug. Measured on this exact Google link before the fix.
  const titleSources = [];
  if (posting.title) titleSources.push('posting');
  if (!posting.title && titleOverride) { posting.title = titleOverride; titleSources.push('--title flag'); }
  if (!posting.title) {
    const fromSlug = titleFromUrl(cls);
    if (fromSlug) {
      posting.title = fromSlug;
      titleSources.push('the URL slug');
      notes.push(`the page never stated a title, so it was read off the URL slug as "${fromSlug}". Correct it with --title= if it is wrong.`);
    }
  }
  if (locationOverride) {
    for (const loc of String(locationOverride).split('|').map(x => x.trim()).filter(Boolean)) {
      if (!posting.locations.includes(loc)) posting.locations.push(loc);
    }
    notes.push(`location "${locationOverride}" came from the --location flag, not from the posting`);
  }

  if (!posting.title && !posting.description) {
    return {
      ok: false, requests, robots: gate, http_status: status,
      error: 'Nothing on that page parsed as a job posting.',
      hint: 'The page is probably drawn by script. Read it in a real browser: re-run with `--force --render` '
        + 'here, once the page\'s script hosts are allowed. '
        + 'Then find the employer\'s own link for the same requisition. Never settle for the summary.',
      notes,
    };
  }

  /* ── R1.5: never invent. Report what is missing. ───────────────────────────────── */
  const missing = [];
  if (!posting.title) missing.push('title');
  if (!posting.description || posting.description.length < 400) missing.push('a full description');
  if (!posting.locations?.length) missing.push('location');
  if (!posting.company) missing.push('employer name');

  const companyName = companyOverride ?? posting.company ?? null;
  const mirror = Boolean(cls.marketplace) && !employerOwnsHost(cls, companyName);

  return {
    ok: true,
    requests,
    cls,
    posting,
    robots: gate,
    http_status: status,
    rungs,
    notes,
    missing,
    marketplace_mirror: mirror,
    fetched_url: fetchedUrl,
    company_name: companyName,
    title_from: titleSources.join(' then ') || null,
    capture,
    differences,
    structured_fields: jsonldPosting?.structured_fields ?? null,
  };
}


/**
 * A job title read off the URL she pasted, as the last resort before having none.
 *
 * `.../jobs/results/123456789012345678-product-manager-i-ads-apps` yields
 * "Product Manager I Ads Apps". Roman numerals are upper-cased because a resume kit
 * captioned "Product Manager i" reads as a typo she has to notice and fix by hand.
 *
 * Returns null rather than something weak: a single word, or a bare id, is not a title, and an
 * honest empty is better than a confident fragment.
 */
export function titleFromUrl(cls) {
  const seg = String(cls.path ?? '').split('/').filter(Boolean).pop() ?? '';
  const slug = seg.replace(/^\d{4,}[-_]/, '').replace(/\.(html?|aspx?|php)$/i, '');
  const words = slug.split(/[-_+]+/).filter(Boolean);
  if (words.length < 2 || words.every(w => /^\d+$/.test(w))) return null;
  return words
    .filter(w => !/^\d{4,}$/.test(w))
    .map(w => (/^[ivx]+$/i.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

/**
 * The requisition id carried by the URL.
 *
 * The first version slugified the WHOLE path and kept the last 60 characters, which sliced
 * through a word and produced `acme:sults-123456789012345678-product-manager-i-ads-...`. A key
 * is an identity: it is what the pipeline, the tracker and any later dedup match on, so a key
 * with "sults" in it is a small thing that stays wrong forever. Most careers URLs put a numeric
 * requisition id at the head of the last segment, and that id is the employer's own.
 */
export function idFromUrl(cls) {
  const seg = String(cls.path ?? '').split('/').filter(Boolean).pop() ?? '';
  const numeric = seg.match(/^(\d{4,})/) || seg.match(/(\d{6,})/);
  if (numeric) return numeric[1];
  const clean = seg.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-|-$/g, '');
  return clean.slice(0, 60) || String(cls.path ?? '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
}

/** JSON-LD blocks on a listing page: keep the one this link is actually for. */
function pickPosting(postings, cls) {
  const byUrl = postings.find(p => p.url && sameRequisition(p.url, cls.url));
  if (byUrl) return byUrl;
  if (cls.ats_id_hint) {
    const byId = postings.find(p => p.identifier && String(p.identifier) === String(cls.ats_id_hint));
    if (byId) return byId;
  }
  return postings[0];
}

function sameRequisition(a, b) {
  try {
    const x = new URL(a), y = new URL(b);
    return x.hostname === y.hostname && x.pathname.replace(/\/$/, '') === y.pathname.replace(/\/$/, '');
  } catch { return false; }
}

/** Wrap pasted plain text so the same HTML reader handles it. Newlines must survive. */
function escapeForBody(text) {
  return String(text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .split('\n').join('<br>');
}

/* ──────────────────────────────────────────────────────── record construction */

/**
 * Build the committed record: a Job in exactly the corpus shape, plus its provenance.
 *
 * Scoring runs through `scoreJob` unchanged, and the commute box through `classifyLocation`
 * unchanged (R1.7). A hand-supplied link is not an exemption from the gates. If the desk is in
 * San Francisco the record says out_of_box and says why, and that is the correct answer even
 * though a human chose this link on purpose.
 */
/**
 * Which URL she should actually click.
 *
 * Prefers the employer's own stated apply URL, but only when it is on the host we just read. A
 * cross-host `og:url` is common (legacy careers domains, tracking wrappers, marketplace
 * redirects) and substituting one silently moves her to an address nobody has verified.
 */
export function preferredApplyUrl(cls, posting, read) {
  if (!posting.url || read.marketplace_mirror) return cls.url;
  try {
    if (new URL(posting.url).hostname.toLowerCase() === cls.host) return posting.url;
  } catch { /* unparseable, fall through to hers */ }
  return cls.url;
}

export function buildRecord(read, { profile, registry, nowISO, pickId }) {
  const { cls, posting } = read;
  const { company, resolved, matchedBy } = resolveCompany(registry, cls, read.company_name);

  // No id from the posting or the ATS means reading the one the URL carries. Stable enough for a
  // record a human supplied by hand, and never used to decide freshness.
  const atsId = posting.identifier ?? cls.ats_id_hint ?? idFromUrl(cls);

  const job = toJob(posting, {
    companyId: company.id,
    companyName: company.name,
    atsId,
    // The employer's own apply URL when the posting names one on the SAME host, otherwise the link
    // she gave us.
    //
    // The same-host condition is not fussiness. Google's page carries an og:url pointing at
    // `careers.google.com/jobs/results/<id>`, a legacy host, while the link she was actually sent
    // is on `www.google.com`. Taking the page's word silently changed the button she clicks to a
    // different host that may or may not still redirect. The link a human already opened and read
    // is the one known to work, so a cross-host alternative is recorded in provenance and never
    // substituted.
    applyUrl: preferredApplyUrl(cls, posting, read),
    sourceUrl: read.fetched_url ?? cls.url,
    ats: cls.ats,
    tier: company.tier ?? null,
  });

  job.geo = classifyLocation(job.location_raw);
  // The body can OVERRULE the location field (the sweep does this at scout.mjs, "mandatoryOfficeOutOfBox"): a posting that
  // lists "Mountain View, CA (HQ)" and requires four days a week in San Francisco is out of the box. A link she chose is not
  // an exemption, and this record skipped the check until the link resolver started reading stored rows through it.
  const insisted = mandatoryOfficeOutOfBox(job.description);
  if (insisted && job.geo.verdict !== VERDICT.OUT_OF_BOX) {
    job.geo = { ...job.geo, verdict: VERDICT.OUT_OF_BOX, reason: `the posting requires being in ${insisted.city} ("${insisted.sentence}")`, source: 'mandatory_office' };
  }
  job.key = `${job.company_id}:${job.ats_id}`;
  job.pick_id = pickId;
  // first_seen is now, by definition: an ingested link has no sighting history and inventing one
  // would hand it the freshness bonus that belongs to a requisition we actually watched appear.
  job.first_seen = nowISO;
  job.fit = scoreJob(job, profile, company, nowISO, nowISO);
  job.location = job.location_raw;

  return {
    schema: 'youwork.inbox.v1',
    ingested_at: nowISO,
    provenance: {
      requested_url: cls.url,
      fetched_url: read.fetched_url ?? cls.url,
      apply_url: job.apply_url,
      // Kept when the posting named a DIFFERENT host than the one we read, so the alternative is
      // visible without ever being silently substituted for the link she opened.
      apply_url_stated_by_posting: posting.url && posting.url !== job.apply_url ? posting.url : null,
      rungs: read.rungs,
      http_status: read.http_status ?? null,   // keyed by rung: { page, detail_api }
      robots: read.robots ? { verdict: read.robots.verdict, reason: read.robots.reason } : null,
      ats: cls.ats,
      marketplace: cls.marketplace,
      marketplace_mirror: read.marketplace_mirror,
      company_resolved: resolved,
      company_resolved_by: matchedBy,
      company_id: company.id,
      title_from: read.title_from ?? 'posting',
      not_found: read.missing,
      notes: read.notes,
      requests: read.requests,
      // What a real read of the page showed, and whether the requirement list was split by the PAGE
      // (see requirementsVerdict). `capture` is null when only a document was read.
      requirements: requirementsVerdict({ capture: read.capture, description: job.description, structuredFields: read.structured_fields }),
      structured_fields: read.structured_fields ?? null,
      capture: read.capture ? captureSummary(read.capture, read.differences) : null,
    },
    job,
  };
}

/**
 * The inbox record for a requisition that is already stored in one of the job lists (rung `store_row`).
 *
 * The stored row supplies the posting text and nothing else it knows about itself. The commute check, the
 * score and the pick number are produced here, by `buildRecord`, under the NORMAL box: a remote row's `in_box`
 * verdict means "remote, and the posting says United States" under remote rules and must never reach a record
 * that the normal gate reads. The stored pick number is never copied either; the record is a `U` pick.
 */
export function buildStoreRecord(hit, { url, profile, registry, nowISO, pickId, storeFile = null, storeCommit = null, storeGeneratedAt = null }) {
  const row = hit.row;
  const clsLink = classifyUrl(url);
  const clsRow = classifyUrl(row.apply_url);
  const cls = clsRow.ok ? clsRow : clsLink;
  const keyId = String(row.key ?? '').split(':').slice(1).join(':');
  const posting = {
    title: row.title ?? '',
    description: row.description ?? '',
    locations: (Array.isArray(row.location) ? row.location : [row.location]).filter(Boolean),
    department: row.department ?? null,
    employmentType: null,
    datePosted: row.posted_at ?? null,
    compensation: row.compensation ?? null,
    identifier: keyId || null,
    url: row.apply_url,
    company: row.company ?? null,
  };
  const live = hit.liveness;
  const read = {
    cls, posting,
    robots: { verdict: 'not_applicable', reason: 'read from a committed job list; no request was made to the employer' },
    http_status: {}, rungs: ['store_row'], notes: [], missing: [],
    marketplace_mirror: false, fetched_url: row.apply_url, company_name: row.company ?? null,
    title_from: 'posting', capture: null, differences: [], structured_fields: null, requests: [],
  };
  if (!posting.description || posting.description.length < MIN_STORE_BODY) read.missing.push('a full description');
  if (!posting.locations.length) read.missing.push('location');
  const record = buildRecord(read, { profile, registry, nowISO, pickId });
  const j = record.job;
  // The stored row's own key is the requisition's identity everywhere else (the pipeline, the campaign, the kit).
  if (row.key) { j.key = row.key; if (keyId) j.ats_id = keyId; }
  j.apply_url = row.apply_url;
  j.liveness = live.checked_at ? { state: live.state, checked_at: live.checked_at } : null;
  record.provenance.requested_url = clsLink.ok ? clsLink.url : url;
  record.provenance.apply_url = row.apply_url;
  record.provenance.store = storeFile;
  record.provenance.store_commit = storeCommit;
  record.provenance.store_generated_at = storeGeneratedAt;
  record.provenance.store_key = row.key ?? null;
  record.provenance.store_first_seen = row.first_seen ?? null;
  record.provenance.lane = hit.lane;
  record.provenance.liveness_age_hours = live.age_hours;
  record.provenance.liveness = { state: live.state, checked_at: live.checked_at, reason: live.reason };
  record.provenance.notes.push(`read from the ${hit.lane} job list the sweep committed (${storeFile ?? 'no file'}); the commute check and the score were re-run here under the normal box, nothing was copied from the stored row's verdict`);
  return record;
}

/** The git commit that last changed a file, or null when git or the file's history is not there. */
function lastCommitOf(file) {
  try { return execFileSync('git', ['-C', dirname(file), 'log', '-1', '--format=%h', '--', file], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null; }
  catch { return null; }
}

/* ────────────────────────────────────────────────────────────── persistence */

/**
 * R1.9, as a check rather than a habit.
 *
 * Every write this file performs goes through here. If a future edit ever reaches for
 * `data/jobs.json` or `data/seen.json` it fails loudly at the moment of the write rather than
 * quietly six hours later when the next sweep expires the role or, worse, when an empty corpus
 * lands on top of the committed one.
 */
export function assertInboxOnly(path) {
  const abs = resolve(path);
  // Containment via `relative`, not `startsWith(dir + '/')`: the hardcoded forward slash
  // matched nothing on Windows (path.sep is `\`), so the guard rejected every legitimate
  // write there. `rel` is '' for the dir itself, starts with `..` for anything outside
  // (including a sibling like `data/inbox-evil`), and is absolute for a different drive.
  const rel = relative(resolve(INBOX_DIR), abs);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(
      `ingest.mjs may only write inside ${INBOX_DIR}. Refusing to write ${abs}. `
      + 'See docs/16 D1: an ingested requisition must never be merged into the scout corpus, '
      + 'because the next sweep would expire it.');
  }
  return abs;
}

/**
 * The file a record lives in.
 *
 * The KEY keeps its colon (`acme:123456789012345678`), because that is the corpus-wide job-key
 * format and every reader matches on it. The FILENAME does not: a colon is illegal in a filename
 * on Windows, so a single ingested requisition would make the whole repository impossible to
 * check out there. The candidate is the person most likely to clone this on a laptop that is not Linux.
 * The key lives inside the JSON, so nothing downstream depends on the filename's shape.
 */
export const inboxPath = key => join(INBOX_DIR, `${String(key).replace(/[^A-Za-z0-9._-]+/g, '-')}.json`);

export async function loadInbox() {
  if (!existsSync(INBOX_DIR)) return [];
  const files = (await readdir(INBOX_DIR)).filter(f => f.endsWith('.json')).sort();
  const out = [];
  for (const f of files) {
    try { out.push(await readJsonFileExact(join(INBOX_DIR, f))); }
    catch (e) { console.error(`! ${f} is not readable JSON (${e.message})`); }
  }
  return out;
}

/** `U` for user-supplied, outside scout's A/B/C bands so an id can never collide. (D2.) */
export async function nextPickId(existing = null) {
  const records = existing ?? await loadInbox();
  const used = records.map(r => Number(String(r.job?.pick_id ?? '').replace(/^U/, '')))
    .filter(n => Number.isFinite(n));
  return `U${(used.length ? Math.max(...used) : 0) + 1}`;
}

/**
 * Serve recorded bytes instead of the network.
 *
 * The same affordance `scout.mjs` has and for the same reason: this container cannot reach an
 * employer, so recorded bytes are the only way to exercise the real CLI end to end from here.
 * Anything not in the file is a 404 rather than a hang, so a fixture with a typo in it fails
 * fast and says which URL it was asked for.
 */
export function fixtureFetch(map) {
  return async (url) => {
    const hit = map[url] ?? map[String(url).split('?')[0]] ?? null;
    if (!hit) return { ok: false, status: 404, url, text: async () => '' };
    const status = hit.status ?? 200;
    return { ok: status >= 200 && status < 300, status, url, text: async () => hit.body ?? '' };
  };
}

/* ─────────────────────────────────────────────────────────────────── the CLI */

/**
 * A Hark posting capture already committed for this requisition, if any.
 *
 * Hark writes `hark/debriefs/applications/<requisition number>/<date>-posting-capture*.md` (the
 * prompt is `hark/posting-capture-template.md`). The requisition number is the digits in the
 * employer's own id, which is what the URL carries. The newest file wins, and only a capture whose
 * recorded address names THIS requisition is used: a capture of another posting under the same
 * folder name is refused, never guessed at.
 *
 * @returns {Promise<{capture: object, path: string} | {skipped: string} | null>}
 */
export async function findHarkCapture(url, { root = ROOT } = {}) {
  const cls = classifyUrl(url);
  if (!cls.ok) return null;
  const id = idFromUrl(cls);
  const num = String(id).match(/\d{5,}/)?.[0];
  if (!num) return null;
  const dir = join(root, HARK_DIR_REL, 'debriefs', 'applications', num);
  if (!existsSync(dir)) return null;
  // Newest first by DATE, then by the correction number ("-2", "-10"): a plain name sort put
  // `...-capture-2.md` (the same-day correction the template tells Hark to write) BEFORE the original.
  const key = f => { const m = f.match(/^(\d{4}-\d{2}-\d{2})-posting-capture(?:-(\d+))?\.md$/i); return m ? [m[1], Number(m[2] ?? 1)] : null; };
  const files = (await readdir(dir)).map(f => [f, key(f)]).filter(([, k]) => k)
    .sort((a, b) => (a[1][0] === b[1][0] ? b[1][1] - a[1][1] : (a[1][0] < b[1][0] ? 1 : -1))).map(([f]) => f);
  const skipped = [];
  for (const f of files) {
    const path = join(dir, f);
    const parsed = parseHarkCapture(await readFile(path, 'utf8'), { sourcePath: relative(root, path) });
    if (!parsed.ok) { skipped.push(`${relative(root, path)}: ${parsed.error}`); continue; }
    const fits = captureMatchesRequisition(parsed.capture, num);
    if (!fits.ok) { skipped.push(`${relative(root, path)}: ${fits.reason}`); continue; }
    return { capture: parsed.capture, path };
  }
  return skipped.length ? { skipped: skipped.join(' | ') } : null;
}

/**
 * Are these two links the same requisition? Tracking parameters are not identity; a query parameter
 * that carries the requisition id IS ("?gh_jid=111" and "?gh_jid=222" are two postings, and the
 * first version of the re-read rule merged them and overwrote the first one's record).
 */
const TRACKING = /^(?:utm_.*|gclid|fbclid|src|source|ref|trk|gh_src|lever-source|mc_.*|_hsenc|_hsmi)$/i;
export function canonicalLink(u) {
  try {
    const x = new URL(String(u ?? ''));
    for (const k of [...x.searchParams.keys()]) if (TRACKING.test(k)) x.searchParams.delete(k);
    x.searchParams.sort(); x.hash = '';
    return `${x.origin}${x.pathname.replace(/\/+$/, '')}${x.search}`.toLowerCase();
  } catch { return String(u ?? '').toLowerCase(); }
}
export const sameRequisitionLink = (a, b) => canonicalLink(a) === canonicalLink(b);

/**
 * Is a pasted link the address a stored row already has? A pasted Workday link often carries a language folder or `/apply` that the stored
 * one does not, and a dead posting was then answered from the store as open (review 2026-12-25): the part from `/job/` on names the posting.
 */
export function sameJobAddress(stored, pasted) {
  if (addressKey(stored) === addressKey(pasted)) return true;
  const a = workdayPathKey(stored), b = workdayPathKey(pasted);
  try { return Boolean(a) && a === b && new URL(stored).host.toLowerCase() === new URL(pasted).host.toLowerCase(); } catch { return false; }
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Does this record hold the FULL posting, so the resume generator may run on it?
 *
 * The coach, 2026-10-30: "The important aspect is to make sure the resume generator has full insights about the job position."
 * A read that got a title and a few sentences is not that. Never tailor against a summary (CLAUDE.md section 1b), so a record
 * without the whole text, or with a title that is page furniture, ends the run with a stop and a distinct exit code instead of
 * a kit command.
 */
export function fullReadVerdict(record) {
  const j = record.job ?? {};
  const reasons = [];
  const len = String(j.description ?? '').length;
  if (len < MIN_STORE_BODY) reasons.push(`only ${len} characters of text were read (a posting is at least ${MIN_STORE_BODY})`);
  // An EMPTY title is not furniture: the text route carries none and the record already lists it under "did not give us". Only a title that is
  // present and is a bot wall or an error page proves the read hit something other than the posting.
  if (j.title && isJunkTitle(j.title)) reasons.push(`the title "${j.title}" is page furniture, not a job title`);
  // A plain page-text read (rung `html` only) that found no requirement list is the page's chrome, not its posting (TikTok's 100 KB of
  // navigation passed the length test). Structured reads (the employer's API or JSON-LD), a stored row, a render and a capture are trusted.
  const rungs = record.provenance?.rungs ?? [];
  const plainTextOnly = rungs.length === 0 || rungs.every(r => r === 'html');
  if (plainTextOnly && record.provenance?.requirements?.kind === 'none_found') reasons.push('only the page text was read and no requirement list was found in it (the page is drawn by script, or it is not a posting)');
  return { full: reasons.length === 0, reasons };
}

/** The trail, on stderr: every list searched, what it said, and how long it took. The result goes to stdout. */
export function formatTrail(search) {
  const lines = [`link resolver: searched ${search.trail.filter(t => t.present).length} of ${LANES.length} stored job lists in ${search.ms} ms (${LANES.join(', ')}); no network`];
  for (const t of search.trail) {
    if (!t.present) { lines.push(`  ${t.lane.padEnd(9)} not present: ${t.note}`); continue; }
    const what = t.status === 'hit' ? `HIT ${t.matched.join(', ')} (${t.tier === 'exact' ? 'same requisition id' : 'secondary id match'})`
      : t.status === 'ambiguous' ? 'several different requisitions fit' : 'not here';
    lines.push(`  ${t.lane.padEnd(9)} ${String(t.rows).padStart(5)} rows  ${what}`);
  }
  return lines;
}
function printTrail(search) { for (const l of formatTrail(search)) console.error(l); }

/**
 * Answer a link from a stored row. Returns the process exit code.
 *
 * A NORMAL-list hit is reported as it always was: the kit is built from that row with its pick number, nothing is
 * written. A hit in the extended or remote list cannot be built that way (`kit.mjs` resolves picks against the
 * normal list), so the inbox record is written here, under the normal commute box, with the rung `store_row`.
 */
async function answerFromStore(search, { url, profile, registryAll, nowISO, dryRun = false }) {
  const h = search.hit, row = h.row, lv = h.liveness;
  const notes = [];
  if (lv.needs_live_check) {
    notes.push(`not confirmed live in the last 36 hours (${lv.state ?? 'never checked'}${lv.checked_at ? `, checked ${lv.checked_at}, ${lv.age_hours} hours ago` : ''}). That rule gates lists shown to the candidate, not a kit the candidate asked for, so the kit is still built. To refresh: ${verifyCommand(row.key)}.`);
  }
  for (const d of h.disagreements) notes.push(`the stored lists disagree: ${d}`);
  if (h.also_in.length) notes.push(`also stored in the ${h.also_in.map(a => `${a.lane} list as ${a.pick_id ?? a.key}`).join(', ')}; the ${h.lane} list wins`);
  if (h.same_requisition_other_rows.length) notes.push(`the same requisition sits on ${h.same_requisition_other_rows.length} other row(s) of the ${h.lane} list (${h.same_requisition_other_rows.map(r => r.pick_id ?? r.key).join(', ')}); the one the candidate has worked, then the longest text, was used`);
  if (h.campaign && ['in_flight', 'submitted'].includes(h.campaign.disposition)) notes.push(`already yours: pipeline state ${h.campaign.state}`);

  if (h.lane === 'normal') {
    console.log(`✓ already in the corpus as ${row.pick_id} (${row.key}): ${row.company}, ${row.title}`);
    console.log(`  description ${h.body_chars} chars · score ${row.fit?.score} · ${row.geo?.verdict} · liveness ${row.liveness?.state ?? 'unchecked'} ${row.liveness?.checked_at ?? ''}`);
    for (const n of notes) console.log(`  · ${n}`);
    if (row.geo?.verdict === VERDICT.OUT_OF_BOX) console.log(`  ⚠️  OUT OF THE COMMUTE BOX: ${row.geo.reason}. The box is a hard gate; ask before building a kit.`);
    else if (row.geo?.verdict === VERDICT.AMBIGUOUS) console.log(`  ⚠️  the posting never said clearly where the desk is. Confirm the office before spending time on the form.`);
    console.log(`  Build the kit from that row: node engine/kit.mjs ${row.pick_id}`);
    console.log('  (Nothing was fetched and nothing was written. --force reads the link anyway.)');
    return 0;
  }

  const file = join(h.lane === 'normal' ? DATA_DIR : join(DATA_DIR, h.lane), 'jobs.json');
  // The inbox record for this requisition, found by the SAME LINK or by the SAME KEY: a second link form for one requisition
  // (boards.greenhouse.io vs job-boards, an employer-domain link) lands on the same file name, and the file must not be
  // replaced. Found by the adversarial review of 2026-10-30, which overwrote a rendered, verified record with a store read.
  const inboxAll = await loadInbox();
  const matches = inboxAll.filter(r => sameRequisitionLink(r.provenance?.requested_url, url) || (row.key && r.job?.key === row.key));
  const prior = matches.sort((a, b) => String(b.ingested_at).localeCompare(String(a.ingested_at)))[0];
  // The inbox already holds this very link: that record (and the kit and pipeline entry that point at it) is the answer.
  // It is never overwritten from a stored row; only a deliberate fetch with --force re-reads it.
  if (prior) {
    const priorOut = prior.job.geo?.verdict === VERDICT.OUT_OF_BOX;
    if (priorOut) console.log(`outside the normal commute box: ${prior.job.geo.reason}`);
    console.log(`✓ already in the inbox as ${prior.job.pick_id} (${prior.job.key}): ${prior.job.company}, ${prior.job.title}, read via ${(prior.provenance?.rungs ?? []).join(' + ') || 'unknown'}`);
    for (const n of notes) console.log(`  · ${n}`);
    if (priorOut) {
      console.log(`\nQuestion for ${CAND} or ${COACH}: this seat is outside the normal commute box (${prior.job.geo.reason}). The box is a hard gate. Do you want the resume built for it anyway? Yes: \`node engine/kit.mjs --inbox ${prior.job.key}\`. No: nothing else happens. If nobody answers I stop here.`);
    } else {
      console.log(`  Build the kit from that record: node engine/kit.mjs --inbox ${prior.job.key}`);
    }
    console.log('  (Nothing was fetched and nothing was written. --force reads the link anyway.)');
    return 0;
  }
  const record = buildStoreRecord(h, {
    url, profile, registry: registryAll, nowISO, pickId: await nextPickId(),
    storeFile: relative(ROOT, file), storeCommit: lastCommitOf(file), storeGeneratedAt: null,
  });
  record.provenance.notes.push(...notes);
  const out = record.job.geo.verdict === VERDICT.OUT_OF_BOX;
  if (dryRun) { console.log(JSON.stringify(record, null, 2)); return 0; }
  await mkdir(INBOX_DIR, { recursive: true });
  const path = assertInboxOnly(inboxPath(record.job.key));
  if (existsSync(path)) {
    // A file name can collide even when the key differs (the name is a sanitised key). Never replace a record from a store read.
    console.log(`✗ ${relative(ROOT, path)} already exists for a different link or key; a stored row never replaces an inbox record. Nothing was written. Read it with: node engine/kit.mjs --inbox ${record.job.key}`);
    return 1;
  }
  await writeFileAtomic(path, JSON.stringify(record, null, 2) + '\n');
  // The first line of the result, so it cannot be missed.
  if (out) console.log(`outside the normal commute box: ${record.job.geo.reason}`);
  reportRecord(record, path, { askBeforeKit: out });
  return 0;
}

/**
 * Say what was read, what was not, and what happens next. Shared by a fetched read and a stored-row read.
 * A record outside the commute box gets a question instead of a kit command: the box is a hard gate.
 */
function reportRecord(record, path, { askBeforeKit = false } = {}) {
  const j = record.job;
  /* ── the report. Say what was read, what was not, and what happens next. ────────── */
  console.log(`✓ ${j.pick_id}  ${j.company} · ${j.title}`);
  console.log(`  ${j.key}  ·  fit ${j.fit.score}/100 on ${j.fit.track_label}  ·  resume variant \`${j.fit.resume_variant}\``);
  console.log(`  read via ${record.provenance.rungs.join(' + ')}  ·  ${path.replace(ROOT + '/', '')}`);
  if (record.provenance.title_from && record.provenance.title_from !== 'posting') {
    console.log(`  ·  the title came from ${record.provenance.title_from}, not from the posting. Check it.`);
  }

  const g = j.geo;
  if (g.verdict === VERDICT.OUT_OF_BOX) {
    console.log(`  ⚠️  OUT OF THE COMMUTE BOX: ${g.reason}. The box is a hard gate and is not softened for a hand-picked link.`);
  } else if (g.verdict === VERDICT.AMBIGUOUS) {
    console.log(`  ⚠️  the posting never said where the desk is (it listed: "${(g.evaluated || 'nothing at all').slice(0, 70)}"). Confirm before spending time on the form.`);
  }
  if (j.fit.fatal) console.log(`  ⚠️  scored FATAL: ${(j.fit.fatal_reasons ?? []).join('; ')}`);
  if (record.provenance.marketplace_mirror) {
    console.log(`  ⚠️  this link is ${record.provenance.marketplace}, a mirror rather than the employer. The apply URL may be a redirect; prefer the employer's own requisition if you can find it.`);
  }
  if (!record.provenance.company_resolved) {
    console.log(`  ·  "${j.company}" is not in the employer registry, so the company-quality part of the score is neutral rather than informed.`);
  }
  if (record.provenance.not_found.length) {
    console.log(`  ·  the posting did not give us: ${record.provenance.not_found.join(', ')}`);
  }
  for (const n of record.provenance.notes) console.log(`  ·  ${n}`);

  // ── the CAPTURE REPORT: what a person sees on this page, and whether we do (gate 4) ──────
  const rq = record.provenance.requirements;
  const cap = record.provenance.capture;
  if (cap) {
    const c = cap.counts;
    console.log(`  page read as a person sees it (${cap.source}${cap.captured_at ? `, ${cap.captured_at}` : ''}):`);
    console.log(`    lists: ${c.responsibilities ?? 0} responsibilities, ${c.minimum ?? 0} minimum, ${c.preferred ?? 0} preferred${c.qualifications ? `, ${c.qualifications} plain qualifications` : ''}${cap.repeated_items_dropped ? ` (${cap.repeated_items_dropped} repeated lines counted once)` : ''}`);
    if (cap.compensation) console.log(`    pay on the page: ${cap.compensation.raw}`);
    if (cap.departments?.length) console.log(`    departments: ${cap.departments.join(', ')}`);
    if (cap.locations?.length) console.log(`    locations on the page: ${cap.locations.join(' | ')}`);
    console.log(`    status: ${cap.closed_notice ? `CLOSED NOTICE: ${cap.closed_notice}` : 'no closed or filled notice'}${cap.status_controls?.length ? `; controls: ${cap.status_controls.join(', ')}` : ''}`);
    for (const d of cap.differences ?? []) console.log(`    ≠ ${d}`);
  }
  if (rq?.verified) {
    console.log(`  ✓ requirements verified: ${rq.reason}`);
  } else {
    console.log(`  ⛔ REQUIREMENTS NOT VERIFIED (${rq?.kind}): ${rq?.reason}.`);
    console.log('     Do not write against this list. Get the rendered page: `--render` (needs a browser and the page\'s script hosts).');
  }

  const fr = fullReadVerdict(record);
  if (!fr.full && !askBeforeKit) {
    console.log(`\n⛔ NO FULL READ OF THIS POSTING: ${fr.reasons.join('; ')}. The resume generator must not run on it (no tailoring against a summary).`);
    console.log('   Routes left, in order: the browser render (`--force --render`; in a session it was already tried if a browser is installed, and the render line above names the host it could not reach),');
    console.log('   the employer\'s own link for the same requisition. A page that redirects to the careers home page usually means the posting is closed.');
    console.log('   Nobody is asked for the page: every route above is one a session takes itself.');
    return 4;
  }
  if (askBeforeKit) {
    console.log(`\nQuestion for ${CAND} or ${COACH}: this seat is outside the normal commute box (${j.geo.reason}). The box is a hard gate and a link the candidate chose does not soften it. `
      + `Do you want the resume built for it anyway? Yes: I run \`node engine/kit.mjs --inbox ${j.key}\`. No: the record stays in data/inbox/ and nothing else happens. If nobody answers I stop here.`);
  } else {
    console.log(`\nNext: node engine/kit.mjs --inbox ${j.key}`);
  }
  return 0;
}

export async function main(argv = process.argv.slice(2)) {
  const flag = n => argv.includes(`--${n}`);
  const opt = (n, d = null) => {
    const hit = argv.find(a => a.startsWith(`--${n}=`));
    return hit ? hit.slice(n.length + 3) : d;
  };
  const profile = await readJsonFileExact(profilePath(opt('profile', PROFILE_ID)));
  const registry = await loadCoreRegistry();

  if (flag('list')) {
    const records = await loadInbox();
    if (!records.length) { console.log('The inbox is empty. Feed it a link: node engine/ingest.mjs <url>'); return 0; }
    for (const r of records) {
      const j = r.job;
      console.log(`${String(j.pick_id).padEnd(4)} ${String(j.fit.score).padStart(3)}  ${j.company.padEnd(22)} ${j.title}`);
      console.log(`     ${j.key}  ${j.geo.verdict}  read via ${r.provenance.rungs.join(' + ') || 'nothing'}`);
    }
    return 0;
  }

  const url = argv.find(a => /^https?:\/\//i.test(a));
  if (!url) {
    console.error('Usage: node engine/ingest.mjs <url of one job posting> [options]');
    console.error('  --force              read the link even when a stored copy exists (a runner always passes it)');
    console.error('  --company="Name"     the posting never states the employer');
    console.error('  --title="Title"      the posting never states the title');
    console.error('  --location="City, ST"  the posting never states where the desk is');
    console.error('  --render             open the page in a real browser (Playwright) and read what is drawn');
    console.error('  --capture=file.md    use this Hark posting capture (a committed one is found automatically)');
    console.error('  --no-capture         ignore any committed Hark capture for this requisition');
    console.error('  --no-render          do not open a browser automatically when the plain read is thin');
    console.error('       node engine/ingest.mjs --list');
    return 2;
  }

  // Stored copies first, in EVERY job list (normal, extended, remote), before any fetch. A role the sweep already read is
  // answered from that row (<client folder>/70-link-resolver-plan.md). `--force` and `--text` still read the link after
  // printing what the stored copy says; they only stop the stored copy from being the final answer.
  const reread = flag('force') || Boolean(opt('text'));
  const clsLink = classifyUrl(url);
  const nowISO0 = new Date().toISOString();
  const registryAll = await loadRegistry({ box: 'extended' });
  let search = null;
  let idOverrides = {};
  if (clsLink.ok) {
    const linkCo = resolveCompany(registryAll, clsLink, null);
    search = await searchLanes(url, { dataDir: DATA_DIR, linkCompanyId: linkCo.resolved ? linkCo.company.id : null, nowISO: nowISO0 });
    printTrail(search);
    if (search.status === 'ambiguous') {
      console.log(`${search.candidates.length} DIFFERENT requisitions fit this link, so none was picked:`);
      for (const c of search.candidates) console.log(`  ${c.lane.padEnd(8)} ${String(c.pick_id ?? '').padEnd(8)} ${c.company} · ${c.title}  ${c.apply_url}`);
      console.log('Run this again with the exact link of the one you mean.' + (reread ? ' (--force: reading the link itself.)' : ''));
      if (!reread) return 2;
    } else if (search.status === 'hit') {
      const h = search.hit, lv = h.liveness;
      if (lv.closed && !reread) {
        console.log(`✗ closed: ${h.row.company}, ${h.row.title} (${h.row.key}) is marked ${lv.state === 'gone' || lv.state === 'closed' ? lv.state : 'closed'} in the ${h.lane} list, last seen ${String(lv.last_seen ?? lv.checked_at ?? 'unknown').slice(0, 10)}${lv.closed_at ? `, closed ${String(lv.closed_at).slice(0, 10)}` : ''}. Nothing was written. --force reads the link itself.`);
        return 1;
      }
      if (!reread) {
        if (h.readable) { return await answerFromStore(search, { url, profile, registryAll, nowISO: nowISO0, dryRun: flag('dry-run') }); }
        // Identification only: the stored row names the employer, title and place; the text still has to be read.
        idOverrides = { company: h.row.company, title: h.row.title, location: (Array.isArray(h.row.location) ? h.row.location : [h.row.location]).filter(Boolean).join('|') };
        console.log(`· the ${h.lane} list holds ${h.row.pick_id ?? h.row.key} but only ${h.body_chars} characters of text, which is identification, not a read. Reading the link itself for the posting; the stored employer, title and place are passed down.`);
      } else {
        console.log(`· stored copy: ${h.row.pick_id ?? ''} ${h.row.key} in the ${h.lane} list, ${h.body_chars} characters. Reading the link itself anyway (--force).`);
      }
    }
  }

  const textOpt = opt('text');
  const pastedText = textOpt === '-' ? await readStdin()
    : textOpt ? await readFile(textOpt, 'utf8')
      : null;

  // `--fixtures` is the same affordance scout.mjs has, and for the same reason: this container
  // cannot reach an employer, so the only way to exercise the real CLI end to end here is to
  // hand it recorded bytes. The file maps a URL to `{status, body}`.
  const fixturesPath = opt('fixtures');
  const fetchImpl = fixturesPath ? fixtureFetch(await readJsonFileExact(fixturesPath)) : netFetch;

  // ── the page as a person sees it ───────────────────────────────────────────────────────
  // Order: a capture named on the command line, then a real-browser render when asked, then a Hark
  // capture already committed for this requisition. Each failure SAYS where it broke; none of them
  // is a reason to stop (the structured read still runs and the record says it is unverified).
  let capture = null;
  const captureNotes = [];
  if (opt('capture')) {
    const parsed = parseHarkCapture(await readFile(opt('capture'), 'utf8'), { sourcePath: opt('capture') });
    if (!parsed.ok) { console.error(`✗ ${parsed.error}`); return 1; }
    const cls0 = classifyUrl(url);
    const num0 = String(idFromUrl(cls0)).match(/\d{5,}/)?.[0] ?? null;
    const fits = captureMatchesRequisition(parsed.capture, num0);
    if (!fits.ok) { console.error(`✗ ${opt('capture')}: ${fits.reason}. A capture of another posting is never used for this link.`); return 1; }
    capture = parsed.capture;
  }
  if (!capture && flag('render') && !pastedText) {
    try {
      const { renderPage } = await import('./lib/render-page.mjs');
      capture = await renderPage(url);
      captureNotes.push(`rendered the page in a browser: ${capture.diagnostics.body_chars} characters, ${capture.diagnostics.expanders_clicked} expanders opened`);
    } catch (e) {
      captureNotes.push(`the browser render FAILED: ${e.message}`);
    }
  }
  if (!capture && !flag('no-capture') && !pastedText) {
    const found = await findHarkCapture(url);
    if (found?.capture) { capture = found.capture; captureNotes.push(`used the committed Hark capture ${relative(ROOT, found.path)}`); }
    else if (found?.skipped) captureNotes.push(`a Hark capture exists but was not used: ${found.skipped}`);
  }

  const readOpts = {
    pastedText,
    companyOverride: opt('company') ?? idOverrides.company ?? null,
    titleOverride: opt('title') ?? idOverrides.title ?? null,
    locationOverride: opt('location') ?? idOverrides.location ?? null,
    fetchImpl,
  };
  let read = await readRequisition(url, { ...readOpts, capture });
  // SECONDARY ROUTE, automatic: the plain read got the page but not the posting (a page drawn by script, a bot wall). Try the real
  // browser ONCE before giving up, so the resume generator gets the full text whenever any route can reach it (the coach, 2026-10-30).
  // Not under --fixtures (no network by design), --no-render, a supplied text or capture, or when --render already ran.
  if (!capture && !pastedText && !fixturesPath && !flag('no-render') && !flag('render')) {
    const empty = !read.ok && /parsed as a job posting/.test(read.error ?? '');
    let thin = empty;
    if (read.ok) {
      const structured = (read.rungs ?? []).some(r => ['ats_api', 'jsonld', 'microdata'].includes(r));
      const rq = requirementsVerdict({ description: read.posting?.description ?? '', structuredFields: read.structured_fields ?? null });
      thin = String(read.posting?.description ?? '').length < MIN_STORE_BODY || isJunkTitle(read.posting?.title) || (!structured && !rq.verified);
    }
    if (thin) {
      try {
        const { renderPage } = await import('./lib/render-page.mjs');
        capture = await renderPage(url);
        captureNotes.push(`the plain read was thin, so the page was opened in a browser: ${capture.diagnostics.body_chars} characters, ${capture.diagnostics.expanders_clicked} expanders opened`);
        read = await readRequisition(url, { ...readOpts, capture });
      } catch (e) {
        captureNotes.push(`the plain read was thin and the automatic browser render FAILED: ${e.message}`);
      }
    }
  }
  // A page that says its address is dead was read, not failed: the stored copy helps only when the list has the requisition at ANOTHER address.
  const storedElsewhere = !read.posting_unavailable || !sameJobAddress(search?.hit?.row?.apply_url, url);
  if (!read.ok && search?.status === 'hit' && search.hit.readable && !search.hit.liveness.closed && storedElsewhere) {
    // The live read failed but a stored copy of this very requisition exists: use it rather than stopping.
    console.log(read.posting_unavailable ? '· that address is dead, but the stored list has the same requisition at a newer one; using that.'
      : `· the live read failed (${read.error}); using the stored copy instead.`);
    return await answerFromStore(search, { url, profile, registryAll, nowISO: nowISO0, dryRun: flag('dry-run') });
  }
  if (!read.ok) {
    console.error(`✗ ${read.error}`);
    if (read.hint) console.error(`  ${read.hint}`);
    for (const n of read.notes ?? []) console.error(`  · ${n}`);
    return 1;
  }

  read.notes = [...captureNotes, ...(read.notes ?? [])];
  const nowISO = new Date().toISOString();
  // The SAME link read again is the same requisition: it keeps its key and its pick number. Without
  // this a re-read through a different route (the structured data's identifier, then a pasted
  // text, then a capture) minted a new key and a new U-number each time, and the pipeline entry and
  // the kit pointed at a record that was no longer the current one (2026-10-24).
  const matches = (await loadInbox()).filter(r => sameRequisitionLink(r.provenance?.requested_url, url));
  const prior = matches.sort((a, b) => String(b.ingested_at).localeCompare(String(a.ingested_at)))[0];
  const record = buildRecord(read, { profile, registry, nowISO, pickId: prior?.job?.pick_id ?? await nextPickId() });
  if (prior && record.job.key !== prior.job.key) {
    record.provenance.notes.push(`this link was already in the inbox as ${prior.job.key}; the record keeps that key and pick number (the read itself would have called it ${record.job.key})`);
    record.job.key = prior.job.key;
    record.job.ats_id = prior.job.ats_id;
  }
  const j = record.job;

  if (flag('dry-run')) {
    console.log(JSON.stringify(record, null, 2));
    return 0;
  }

  await mkdir(INBOX_DIR, { recursive: true });
  const path = assertInboxOnly(inboxPath(j.key));
  await writeFileAtomic(path, JSON.stringify(record, null, 2) + '\n');

  return reportRecord(record, path);
}

// Only run the CLI when invoked directly, so the test suite can import the pieces.
if (isEntrypoint(import.meta.url)) runAsCommand(main);

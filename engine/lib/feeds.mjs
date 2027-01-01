/**
 * feeds.mjs, public ATS feed adapters.
 *
 * Every adapter normalises to one Job shape. Two-stage by design:
 *
 *   list(company)          cheap, one request, returns skeleton postings
 *   enrich(company, job)   expensive, per-job, only called for jobs that already
 *                          survived the commute-box gate and the title prefilter
 *
 * That ordering is the whole cost model: we never pay to download a job description
 * for a role in Austin.
 *
 * Compliance: these are the public JSON endpoints each ATS publishes for its own
 * job boards, the same data the company's careers page renders. No LinkedIn, no
 * Indeed, no scraping, no authentication, no circumvention.
 */

import { readFileSync } from 'node:fs';
import { htmlToText, extractProseBody } from './html.mjs';
export { htmlToText };
import { classifyLocation, VERDICT, enclosesCommuteBox, fullestPlaces, joinPlaces, namesNoPlace, officeCount, facetLabelInArea, facetLabelRemote, remoteSeatScope } from './geo.mjs';
import { facetValues, remoteFacetQueries } from './shared-reads.mjs';
import { listViaDescriptor, enrichViaDescriptor } from './httpjson.mjs';
import { checkRobots, robotsFetchImpl } from './robots.mjs';
import { listByAddressFile } from './address-file.mjs';
import { listViaBambooHr, enrichViaBambooHr, liveIdsViaBambooHr } from './bamboohr-feed.mjs';
import { listViaGem, liveIdsViaGem } from './gem-feed.mjs';
import { enrichViaPageUp, listViaPageUp, liveIdsViaPageUp } from './pageup-feed.mjs';
import { enrichViaNeogov, listViaNeogov, liveIdsViaNeogov } from './neogov-feed.mjs';
import { listViaRippling, enrichViaRippling, liveIdsViaRippling } from './rippling-feed.mjs';
import { listViaEmbedded, liveIdsViaEmbedded } from './embedded-list.mjs';
import { listViaJobXml, liveIdsViaJobXml } from './jobxml-feed.mjs';
import { listViaRendered, enrichViaPostingPage } from './rendered-feed.mjs';
import { renderBoard } from './render-board.mjs';
import { jobPostingBody, jobPostingLocations } from './endpoint-discovery.mjs';
import { listViaJsonLd, readPostingsFromPage, publishedList } from './jsonld-feed.mjs';
import { newTermLedger, employerBudget } from './term-accounting.mjs';
import { listViaSrCareerSite, srRunState } from './sr-careersite.mjs';
import { extractJsonLdJobs } from './endpoint-discovery.mjs';
import { listViaBoqResults, enrichViaBoqPosting } from './boq-results-feed.mjs';
import { parsePostedAt, PRECISION } from './posted.mjs';
import { departmentText, feedIndex, readFeed } from './feed.mjs';
import { resetWorkableFile, workableJobsOf } from './workable-xml.mjs';

// The identity, timeout, retry constants and the Retry-After reader live in lib/net-client.mjs (plan 94 action 9). They are
// re-exported here so every existing import of them from this file keeps resolving.
import { scheduler, familyOf, workdaySharedApiUrl, workdaySharedLaneKey } from './politeness.mjs';
import { WORKDAY_CLOSED_CODE, workdayPageFlag } from './liveness.mjs';
import { storableAddress } from './page-memory.mjs';
import { planPageReads, sitemapComplete, MIN_PAGES_AFTER_CLOCK } from './workday-incremental.mjs';
import { parseSitemap as parseWorkdaySitemap, slugText, candidatesFromSitemap, workdayPathKey, titleFromTail } from './workday-pages.mjs';
import { SCOUT_UA, RETRY_AFTER_CAP_MS, WALK_WAIT_BUDGET_MS, LONG_WAIT_SEC, retryAfterMs, requestJson, makeTextFetcher, robotsGate, robotsDeclined, gatedFetchText } from './net-client.mjs';
export { SCOUT_UA, RETRY_AFTER_CAP_MS, WALK_WAIT_BUDGET_MS, retryAfterMs };

/**
 * Fixture mode. Set YOUWORK_FIXTURES to a JSON file of url → canned response and every
 * request is served from it instead of the network.
 *
 * This exists because the container this repo is developed in provably cannot reach a
 * job board, so without it the only way to exercise the adapters, the gate, the scoring
 * and the digest together is to push and wait for a GitHub runner. Any output produced
 * in this mode is labelled as fixture data everywhere it surfaces.
 */
let FIXTURES;
function fixtures() {
  // Resolved lazily, not at import time: scout.mjs sets the env var in its own module
  // body, which runs after this module has already been evaluated.
  if (FIXTURES !== undefined) return FIXTURES;
  const path = process.env.YOUWORK_FIXTURES;
  if (!path) return (FIXTURES = null);
  return (FIXTURES = JSON.parse(readFileSync(path, 'utf8')));
}

/**
 * Requests made in fixture mode, so tests can assert on what we ASKED for and not only on
 * what we did with the answer.
 *
 * This exists because the highest-risk change in the coverage programme is invisible in
 * the response: a Workday tenant that does not recognise a facet parameter returns the
 * unfiltered global board rather than an error. "Did we actually send appliedFacets?" is
 * therefore a question a test has to be able to ask directly.
 */
let REQUEST_LOG = [];
export const _requestLog = () => REQUEST_LOG;
export const _resetRequestLog = () => { REQUEST_LOG = []; };

/**
 * Turn fixture mode on for one test and off again.
 *
 * The env var is process-wide and resolved once, which is right for a scout run and wrong
 * for a test file that has to exercise BOTH the fixture-served adapters and the wall-clock
 * budget tests that depend on real network timeouts. Pass a fixture object to serve from
 * it, pass null to go back to whatever the env var says.
 */
export function _setFixtures(obj) {
  FIXTURES = obj === null ? undefined : obj;
}


/** Time an employer has spent against its own budget: wall time since it started minus the time it waited for its cluster lane's turn. */
export function employerElapsedMs(now, startedAt, laneWaitMs = 0) {
  return Math.max(0, now - startedAt - Math.max(0, laneWaitMs));
}

/** Requests sent to Workday's shared domain this run, for health. */
export const WORKDAY_SHARED_HOST = { asked: 0, answered: 0, answered_closed: 0, after_refusal: 0, robots_declined: 0, not_sent: 0 };
/** The route is the sweep's: scout.mjs switches it on. Diagnostic tools (boards, coverage, probe-candidates, verify-employer) leave it off, so
 *  what they record about an employer's own address was said by that address. */
let sharedRouteOn = false;
/** The spaced refill's mode: Workday requests go to the shared host only, never to the employer's own address (see req). */
let sharedOnly = false;
export function setWorkdaySharedOnly(on) { sharedOnly = !!on; }
export function setWorkdaySharedRoute(on) { sharedRouteOn = on === true; }
/** The Workday search transport; tests replace it because the suite runs tests at once and a replaced globalThis.fetch is shared by all of them. */
let workdayTransport = requestJson;
export function setWorkdayTransportForTest(fn) { workdayTransport = fn ?? requestJson; }
/** The robots question for the shared host; a test replaces it to prove a Disallow there is final. */
let sharedRobots = url => checkRobots(url);
export function setSharedRobotsForTest(fn) { sharedRobots = fn ?? (url => checkRobots(url)); }

/** Fetch with timeout, retry and honest error surfacing. */
async function req(url, { method = 'GET', body, headers = {}, waitSink = null, noRetry429 = false } = {}) {
  const FIXTURES = fixtures();
  if (FIXTURES) {
    REQUEST_LOG.push({ url, method, body: body ? JSON.parse(JSON.stringify(body)) : null });
    if (Object.prototype.hasOwnProperty.call(FIXTURES, url)) {
      const v = FIXTURES[url];
      // An escape hatch for a non-2xx status OTHER than the 404 an absent key already gives.
      // Added so a test can prove the Eightfold route decision does not fall back on a
      // TRANSIENT primary failure (a 500, a rate limit): without it, every fixtured URL
      // answers 200, so a genuinely non-switchable failure could not be exercised at all.
      if (v && typeof v === 'object' && '__status' in v) {
        return { ok: false, status: v.__status, error: v.__error ?? `HTTP ${v.__status}`, raw: v.__raw ?? '' };
      }
      /**
       * The full response envelope, not just the parsed body.
       *
       * A real `req()` carries `raw`, `response_headers` and `cookies` alongside `data`, and a
       * prelude reads its token from any of the four. The fixture branch returned `data` only,
       * so the ONE route that mints its token in a response header (Apple's, the route five
       * rounds of guessing never reached) could not be exercised at this boundary at all: a
       * test could only ever call extractToken directly, which is the unit-test-passes,
       * production-does-nothing shape gate 5 exists to stop.
       *
       * Signalled by EVERY key being `__`-prefixed, the same convention `__status` already used.
       * "Every" rather than "any" on purpose: a real payload is free to carry a key like
       * `__NEXT_DATA__` beside ordinary ones, and reading that as an envelope would serve
       * `data: undefined` to a test that thought it had fixtured a board. The body is `__data`
       * explicitly, because a fixture setting only `__headers` must not quietly serve the
       * envelope itself as the payload.
       */
      const envelopeKeys = v && typeof v === 'object' ? Object.keys(v) : [];
      if (envelopeKeys.length && envelopeKeys.every(k => k.startsWith('__'))) {
        return {
          ok: true,
          status: v.__http_status ?? 200,
          data: v.__data,
          raw: v.__raw ?? '',
          response_headers: v.__headers ?? {},
          cookies: v.__cookies ?? [],
        };
      }
      return { ok: true, status: 200, data: v };
    }
    return { ok: false, status: 404, error: 'no fixture for this url' };
  }
  // The politeness scheduler (lib/politeness.mjs): a cluster that refused is not asked again this run, and a refusal is not retried.
  const family = familyOf(url);
  if (family.startsWith('workday:')) {
    // `key` is what the scheduler sees: the URL itself, or for the shared host a key with this employer's own tenant record (politeness.mjs).
    const paced = async (u, key = u, extra = {}) => {
      const paceStart = Date.now();
      const adm = await scheduler.pace(key, 'search');
      if (waitSink) waitSink.ms += Date.now() - paceStart;   // the lane's own cooldown is not the employer's time (see the Workday adapter's budget check)
      // A request spaced out on the shared host is not a refusal and says so (second review 2026-12-24).
      if (!adm.ok) return { ok: false, status: 0, error: adm.why === 'spacing' ? `skipped: ${adm.family} spaced (one request per gap on that host), not sent` : `skipped: ${adm.family} refused earlier (${adm.why}), not asked again`, transient: true, skipped_for_cooldown: true, ...(adm.why === 'spacing' ? { spaced: true } : {}) };
      const r = await workdayTransport(u, { method, body, headers, noRetry429: true, ...extra });
      scheduler.note(key, 'search', r.ok ? 200 : r.status, r.retry_after_sec ?? null, r.refusal ?? null);
      return r;
    };
    // A tenant whose cluster refused in this run is asked on Workday's shared domain (politeness.mjs workdaySharedApiUrl), and a refused tenant
    // request is asked there once. Counted in WORKDAY_SHARED_HOST.
    // The shared host has its own robots.txt (rule 8): a Disallow there means it is never asked. Measured 2026-12-24, wd1, wd3, wd5 and wd103
    // answer robots.txt with HTTP 422, which the gate reads as `unknown`, and `unknown` is not a refusal (net-client.mjs robotsDeclined).
    // The shared host is asked at most once per request, and only its ANSWER is used: anything else it says (a refusal, a skip, a 404,
    // a robots Disallow) falls back to what the employer's own address said, so a tenant that works is never judged by the shared host
    // and a walled tenant still reports its own refusal (adversarial review 2026-12-24).
    let sharedTried = false;
    const viaShared = async () => {
      if (sharedTried) return null;
      sharedTried = true;
      if ((await sharedRobots(shared)).verdict === 'disallowed') { WORKDAY_SHARED_HOST.robots_declined++; return null; }
      const r = await paced(shared, sharedKey, { retries: 0 });   // one request per slot: a retry inside the slot would break the 8 s gap (review 2026-12-25)
      if (r.skipped_for_cooldown) { WORKDAY_SHARED_HOST.not_sent++; return r.spaced ? r : null; }
      WORKDAY_SHARED_HOST.asked++;
      if (r.ok) { WORKDAY_SHARED_HOST.answered++; return r; }
      // Workday's closed-posting answer on a DETAIL path is an answer about the requisition, not a refusal of this machine, so it is
      // kept (review 2026-12-25: without it the shared route could confirm a posting live and never closed). Searches never take it.
      if (r.status === 403 && /\/job\//.test(shared) && new RegExp(`"errorCode"\\s*:\\s*"${WORKDAY_CLOSED_CODE}"`).test(String(r.raw ?? ''))) {
        WORKDAY_SHARED_HOST.answered_closed = (WORKDAY_SHARED_HOST.answered_closed ?? 0) + 1;
        return { ...r, closed_answer: true };
      }
      return null;
    };
    // Used only while the shared host's lane has had no refusal in this run, so no employer ever waits on a cooling shared lane and the
    // shared host is never asked harder than it answers (second review, 2026-12-24).
    const shared = sharedRouteOn ? workdaySharedApiUrl(url) : null;
    const sharedKey = shared ? workdaySharedLaneKey(shared, url) : null;
    if (shared && !scheduler.healthy(sharedKey, 'search')) sharedTried = true;
    // SHARED-ONLY (the spaced refill, sweep-stages.mjs, 2026-12-25 review): the shared host and nothing else. Without this, a shared-host
    // skip under a deadline ('time_budget') or a shared refusal fell through to the employer's own walled address. One request per slot
    // (no in-slot retry of a 5xx or a timeout); anything that is not an answer comes back marked not sent.
    if (sharedOnly) {
      // An employer whose own address is on the shared host (Santa Clara University) is asked there as itself.
      const target = shared ?? (family.endsWith(':site') ? url : null), targetKey = sharedKey ?? target;
      const notSent = why => ({ ok: false, status: 0, error: `skipped: shared host only in this pass, ${why}, not sent`, transient: true, skipped_for_cooldown: true, not_sent: true });
      if (!target) return notSent('no shared address for this request');
      if (!scheduler.healthy(targetKey, 'search')) return notSent('the shared host refused earlier');
      if ((await sharedRobots(target)).verdict === 'disallowed') { WORKDAY_SHARED_HOST.robots_declined++; return notSent('robots.txt declines it'); }
      const r = await paced(target, targetKey, { retries: 0 });
      if (r.skipped_for_cooldown) { WORKDAY_SHARED_HOST.not_sent++; return { ...r, ...notSent(r.error ?? 'skipped') }; }
      WORKDAY_SHARED_HOST.asked++;
      if (r.ok) WORKDAY_SHARED_HOST.answered++;
      else if (r.status === 403 && new RegExp(`"errorCode"\\s*:\\s*"${WORKDAY_CLOSED_CODE}"`).test(String(r.raw ?? ''))) WORKDAY_SHARED_HOST.answered_closed++;
      return r;
    }
    // When the employer's own lane already refused, a request spaced out on the shared host is NOT sent to the employer's own address instead:
    // that would add refused requests the route exists to avoid (second review 2026-12-24). It ends as not sent, and the caller keeps what it has.
    // An employer whose own address already answered in this run is still asked there (it works); one that never answered is not.
    if (shared && !scheduler.healthy(url, 'search')) { const s = await viaShared(); if (s?.ok || s?.closed_answer || (s?.spaced && !scheduler.answeredOwn(url, 'search'))) return s; }
    const r = await paced(url);
    // Measured 2026-12-24: the challenge arrives as HTTP 429 (net-client.mjs keeps the refusal headers on that branch only).
    if (shared && r.status === 429) {
      const s = await viaShared();
      if (s?.ok || s?.closed_answer) { WORKDAY_SHARED_HOST.after_refusal++; return s; }   // a spaced skip keeps the employer's own refusal
    }
    return r;
  }
  return requestJson(url, { method, body, headers, noRetry429 });
}

/**
 * WHAT a "response was not JSON" actually was (2026-10-24, ten Workday tenants answering the public runner with a page).
 * The error string stays identical across employers on purpose (the gate counts identical errors to spot a common
 * cause), so the evidence travels beside it: the content type, the body length, and the first 100 characters with
 * whitespace collapsed. An HTML challenge page, a maintenance notice and a login redirect read differently here.
 */
export function failureProbe(r) {
  const raw = String(r?.raw ?? '');
  return {
    status: r?.status ?? null,
    content_type: r?.response_headers?.['content-type'] ?? null,
    body_chars: raw.length,
    body_head: raw.slice(0, 100).replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim(),
  };
}

/** A field that must be text, as text: lists are joined, a named thing gives its name, nothing gives ''. */
const plainText = v => (typeof v === 'string' ? v : v == null || typeof v === 'boolean' ? '' : Array.isArray(v) ? v.map(plainText).filter(Boolean).join(' ') : typeof v === 'object' ? plainText(v.name ?? v.label ?? '') : String(v));

/**
 * The normalised Job shape every adapter must produce.
 *
 * ## The allowlist trap, for the fourth time, caught before it shipped
 *
 * `_enrich` used to be the ONLY adapter-private field named here, so anything else an adapter
 * attached to a row was silently dropped at this boundary. The eightfold pcsx id fix on
 * 2026-08-26 attached `_position_id` and its unit test passed, because the test called
 * `enrich()` directly with a hand-built job. In a real run the field would have been gone by
 * then and the fix would have done nothing, quietly, exactly as before.
 *
 * That is the same defect `listJobs` documents three instances of and fixed by inverting its own
 * allowlist: the rung-3 selection diagnostics, the Workday facet passthrough, and `read_urls`.
 * Each was found by a different accident and none by a test, because every test exercises an
 * ADAPTER and nothing exercised the boundary.
 *
 * So the rule is inverted here too. Anything an adapter names with a leading underscore is
 * adapter-private state for stage 2 and travels with the row. `_enrich` keeps its explicit line
 * because it is the one such field this module itself reads.
 *
 * The public fields stay enumerated, deliberately. They are the CONTRACT, and an adapter that
 * invents `titel` should produce a row with an empty title rather than a row with a new field
 * nothing downstream reads.
 */
export function job(company, fields) {
  const priv = {};
  for (const [k, v] of Object.entries(fields)) if (k.startsWith('_')) priv[k] = v;
  return {
    ...priv,
    source: company.ats,
    company: company.name,
    company_id: company.id,
    tier: company.tier ?? null,
    ...(company.remote_basis ? { remote_basis: company.remote_basis } : {}),
    ats_id: String(fields.ats_id),
    // Text is text and a list is a list here, whatever a reader handed over: every later step takes the shape for granted, and one row that breaks it ends the whole read.
    title: plainText(fields.title).trim(),
    // Always a list. Two readers handed over the town as text (run 52882721815, 2026-12-31): the census joins this list, so one such row ended an 87-minute read with nothing saved.
    location_raw: [fields.location_raw].flat(Infinity).map(plainText).filter(Boolean),
    department: departmentText(fields.department),
    employment_type: fields.employment_type ?? null,
    posted_at: (fields.posted_at instanceof Date ? (Number.isNaN(+fields.posted_at) ? null : fields.posted_at.toISOString()) : fields.posted_at) ?? null,      // ISO string when the ATS tells us
    /**
     * Whether that date is a DATE or a BOUND. `exact` when the source stated one, `at_least`
     * when it stated a floor ("Posted 30+ Days Ago"), null when there is no date at all.
     *
     * Enumerated here, in the allowlist, and that is the whole point of adding it here: this
     * function is a contract and an adapter that sets a field this list does not name produces
     * a row without it. gate.mjs already carries a check born of that exact failure, where a
     * unit test passed while the fix would have done nothing in production.
     */
    posted_at_precision: fields.posted_at_precision ?? (fields.posted_at ? PRECISION.EXACT : null),
    apply_url: storableAddress(fields.apply_url),   // a long dash in an address is percent-encoded: our files store the bare one as a hyphen, which is another address (dead)
    description: plainText(fields.description),    // filled by enrich()
    compensation: fields.compensation ?? null,
    // which reader proved the row's place (the SmartRecruiters career site, 2026-12-23): the held corpus carries such a row only with it
    ...(fields.location_proof ? { location_proof: fields.location_proof } : {}),
    _enrich: fields._enrich ?? null,          // adapter-private handle for stage 2
  };
}

// ───────────────────────────────────────────────────────────────── Greenhouse

const greenhouse = {
  // content=true returns the description in the list call, so there is nothing to enrich.
  completeDescriptions: true,
  /**
   * Greenhouse serves the same board from two host families. discover.mjs already
   * fingerprinted the newer `job-boards.greenhouse.io/{token}` form while this adapter
   * only knew the older one, so a board discovered on that host was added to the
   * registry and then returned 404 forever.
   */
  async list(c) {
    const hosts = [
      `https://boards-api.greenhouse.io/v1/boards/${c.token}/jobs?content=true`,
      `https://job-boards.greenhouse.io/embed/job_board?for=${c.token}&format=json`,
    ];
    let r;
    for (const url of hosts) {
      r = await req(url);
      if (r.ok && (r.data?.jobs ?? []).length) break;
    }
    if (!r.ok) return r;
    const jobs = (r.data?.jobs ?? []).map(j => job(c, {
      ats_id: j.id,
      title: j.title,
      location_raw: [j.location?.name, ...(j.offices ?? []).map(o => o.name)].filter(Boolean),
      department: (j.departments ?? []).map(d => d.name).join(' / ') || null,
      posted_at: j.first_published || j.updated_at || null,
      // `form_link`: the employer's own job pages do not exist (wing.com answers 404 for every open job, 2026-12-27), so the link is Greenhouse's form.
      apply_url: c.form_link ? `https://job-boards.greenhouse.io/embed/job_app?for=${c.token}&token=${j.id}` : j.absolute_url,
      // content=true already gives us the description, so Greenhouse needs no stage 2
      description: htmlToText(j.content),
    }));
    return { ok: true, jobs };
  },
  async enrich() { return null; },
  /**
   * THE BOARD IS THE ANSWER, for an adapter with no per-requisition detail route.
   *
   * Greenhouse, Ashby and jsonld all return the whole description in the list call, so their
   * `enrich` is a no-op and the liveness fallback that reuses `enrich` has nothing to ask. That
   * is 33 registry employers, including waymo, roku, rubrik and pinterest, which is most of the
   * rows the first live sweep could not decide.
   *
   * For these the employer's own board answers better than a per-requisition call would: it is
   * ONE request for every row of that employer, and it is the employer's own list of what is
   * open. A requisition absent from it is closed by the employer's own account.
   *
   * IT MUST BE THE UNFILTERED BOARD. `closed` means gone from the board, not gone from our
   * filter, and store.mjs already documents what happens when those are confused. This is the
   * same call `list` makes, with no search terms and no commute-box narrowing anywhere near it.
   */
  async liveIds(c) {
    const hosts = [
      `https://boards-api.greenhouse.io/v1/boards/${c.token}/jobs`,
      `https://job-boards.greenhouse.io/embed/job_board?for=${c.token}&format=json`,
    ];
    let r;
    for (const url of hosts) {
      r = await req(url);
      if (r.ok && (r.data?.jobs ?? []).length) break;
    }
    if (!r.ok) throw enrichFailure('greenhouse board', r);
    const jobs = r.data?.jobs ?? [];
    // An EMPTY board is refused rather than read as "everything closed". A board that answers
    // 200 with nothing is indistinguishable from a token that has gone stale, and treating it
    // as an answer would retire every row this employer has in one pass.
    if (!jobs.length) {
      const e = new Error('the greenhouse board answered with zero requisitions, which is a stale token or an outage rather than an empty employer');
      e.status = r.status ?? 200;
      e.shape_changed = true;
      throw e;
    }
    return new Set(jobs.map(j => String(j.id)));
  },
};

// ────────────────────────────────────────────────────────────────────── Lever

const lever = {
  completeDescriptions: true,
  async list(c) {
    const r = await req(`https://api.lever.co/v0/postings/${c.token}?mode=json`);
    if (!r.ok) return r;
    const arr = Array.isArray(r.data) ? r.data : [];
    const jobs = arr.map(j => job(c, {
      ats_id: j.id,
      title: j.text,
      location_raw: [
        j.categories?.location,
        ...(j.categories?.allLocations ?? []),
        j.workplaceType,
      ].filter(Boolean),
      department: [j.categories?.department, j.categories?.team].filter(Boolean).join(' / ') || null,
      employment_type: j.categories?.commitment ?? null,
      posted_at: j.createdAt ? new Date(j.createdAt).toISOString() : null,
      apply_url: j.applyUrl || j.hostedUrl,
      description: [j.descriptionPlain, ...(j.lists ?? []).map(l => `${l.text}\n${htmlToText(l.content)}`), j.additionalPlain]
        .filter(Boolean).join('\n\n'),
    }));
    return { ok: true, jobs };
  },
  async enrich() { return null; },
};

// ────────────────────────────────────────────────────────────────────── Ashby

const ashby = {
  completeDescriptions: true,
  async list(c) {
    /**
     * The token is ENCODED, because an Ashby board name is a display string and not a slug.
     *
     * Every token in this registry happened to be a single lowercase word (confluent, applied,
     * harvey), so interpolating it raw worked and looked like it always would. Superhuman's
     * board, captured 2026-08-26, is named `Superhuman Platform Inc`: three words with spaces,
     * which the employer's own page requests as `Superhuman%20Platform%20Inc`. Interpolated raw
     * that is a malformed URL, and the failure would arrive as an unhelpful non-2xx rather than
     * as anything naming the cause.
     */
    const r = await req(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(c.token)}?includeCompensation=true`);
    if (!r.ok) return r;
    const jobs = (r.data?.jobs ?? []).filter(j => j.isListed !== false).map(j => job(c, {
      ats_id: j.id,
      title: j.title,
      location_raw: [
        j.location,
        ...(j.secondaryLocations ?? []).map(s => s.location ?? s),
        j.isRemote ? 'Remote' : null,
      ].filter(Boolean),
      department: [j.department, j.team].filter(Boolean).join(' / ') || null,
      employment_type: j.employmentType ?? null,
      posted_at: j.publishedAt ?? null,
      apply_url: j.applyUrl || j.jobUrl,
      description: j.descriptionPlain || htmlToText(j.descriptionHtml),
      compensation: j.compensation?.compensationTierSummary || j.compensationTierSummary || null,
    }));
    return { ok: true, jobs };
  },
  async enrich() { return null; },
  /**
   * Ashby's public posting API IS the board. Same reasoning as greenhouse.liveIds above: one
   * request answers for every row of this employer, unfiltered, from the employer's own list.
   */
  async liveIds(c) {
    const r = await req(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(c.token)}`);
    if (!r.ok) throw enrichFailure('ashby board', r);
    const jobs = r.data?.jobs ?? [];
    if (!jobs.length) {
      const e = new Error('the ashby board answered with zero requisitions, which is a stale token or an outage rather than an empty employer');
      e.status = r.status ?? 200;
      e.shape_changed = true;
      throw e;
    }
    return new Set(jobs.map(x => String(x.id)));
  },
};

// ─────────────────────────────────────────────────────────────────── Workable

/**
 * Workable told this process to wait for hours: its own file of every job answers for the rest of the run. `file_name` in the registry is the employer's exact name in that
 * file (an employer without it is read as before). `deps` is what a test hands in instead of the network.
 */
const workableWall = { up: false, names: null, deps: {} };
export function resetWorkableWall(deps = {}) { workableWall.up = false; workableWall.names = null; workableWall.deps = deps; resetWorkableFile(); }
function workableFileNames() {
  if (workableWall.names) return workableWall.names; const names = [];
  for (const n of ['companies', 'extended-companies', 'remote-companies']) { try { const x = JSON.parse(readFileSync(new URL(`../registry/${n}.json`, import.meta.url), 'utf8')); for (const c of x.companies ?? x) if (c.file_name) names.push(c.file_name); } catch { /* a client may not hold every list */ } }
  return (workableWall.names = names);
}
async function workableByFile(c) {
  if (!c.file_name) return null; const r = await workableJobsOf(c.file_name, workableFileNames(), workableWall.deps); if (!r.ok) return null;
  return { ok: true, truncated: r.partial, jobs: r.jobs.map(j => job(c, { ats_id: j.id, title: j.title, location_raw: j.places, department: j.department, posted_at: Number.isNaN(Date.parse(j.date)) ? null : new Date(j.date),
    apply_url: `https://apply.workable.com/${c.token}/j/${j.id}/`, description: j.description ?? null })) };
}

const workable = {
  /**
   * Workable pages with an opaque `nextPage` token. The adapter previously read a single
   * POST's `results` and returned ok, so every posting past the first page was discarded
   * silently and the board looked complete.
   */
  async list(c) {
    const out = [];
    const seen = new Set();
    let token = null;
    let truncated = false;
    if (workableWall.up) { const f = await workableByFile(c); if (f) return f; }
    for (let page = 0; page < (c.max_pages ?? 20); page++) {
      const r = await req(`https://apply.workable.com/api/v3/accounts/${c.token}/jobs`, {
        method: 'POST',
        body: { query: '', location: [], department: [], worktype: [], remote: [], ...(token ? { token } : {}) },
      });
      if (!r.ok) {
        if (r.status === 429) { workableWall.up = true; const f = await workableByFile(c); if (f) return f; }
        if (!out.length) return r;
        truncated = true;          // partial board, say so rather than look complete
        break;
      }
      // Dedupe and detect a token that does not advance.
      //
      // The pagination parameter here is inferred, not confirmed against a live board
      // (TECH-DEBT.md, `first-live-run-unverified`). If Workable ignores it, every request
      // returns page one, so without this the adapter would happily report the first page
      // twenty times over as a complete board of duplicates. Failing closed on "this page
      // added nothing new" costs one wasted request and cannot corrupt the result.
      const before = seen.size;
      for (const j of r.data?.results ?? []) {
        const id = j.shortcode || j.id;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push(j);
      }
      token = r.data?.nextPage ?? null;
      if (!token) break;
      if (seen.size === before) { truncated = true; break; }
      if (page === (c.max_pages ?? 20) - 1) truncated = true;
    }
    const jobs = out.map(j => job(c, {
      ats_id: j.shortcode || j.id,
      title: j.title,
      location_raw: [
        [j.location?.city, j.location?.region, j.location?.country].filter(Boolean).join(', '),
        j.city ? [j.city, j.state, j.country].filter(Boolean).join(', ') : null,
        j.remote || j.location?.workplace === 'remote' ? 'Remote' : null,
      ].filter(Boolean),
      department: j.department ?? null,
      employment_type: j.employment_type ?? null,
      posted_at: j.published_on || j.created_at || null,
      apply_url: j.url || `https://apply.workable.com/${c.token}/j/${j.shortcode}/`,
      _enrich: j.shortcode,
    }));
    return { ok: true, jobs, truncated };
  },
  async enrich(c, j) {
    if (!j._enrich) return null;
    const byFile = async () => (await workableByFile(c))?.jobs.find(x => x.ats_id === String(j._enrich))?.description || null;
    if (workableWall.up) { const d = await byFile(); if (d) return d; }
    // v2, the address the posting page itself asks (measured 2026-12-26: v3 has no detail route and answered 404 for every job of Amprius, Pony.ai and
    // DeepRoute, 32 jobs without a description; v2 answered 200 with the whole text).
    const r = await req(`https://apply.workable.com/api/v2/accounts/${c.token}/jobs/${j._enrich}`);
    // THROW, never return null. See the note on enrichFailure: a null here is read downstream
    // as "this posting genuinely has no description", which is a different fact with a
    // different fix, and the two were indistinguishable in the record for months.
    if (r.status === 429) { workableWall.up = true; const d = await byFile(); if (d) return d; }
    if (!r.ok) throw enrichFailure('workable', r);
    return [r.data?.description, r.data?.requirements, r.data?.benefits]
      .filter(Boolean).map(htmlToText).join('\n\n');
  },
};

// ─────────────────────────────────────────────────────────────── SmartRecruiters

const smartrecruiters = {
  async list(c) {
    const out = [];
    let truncated = false;
    // The 400 cap and a mid-pagination failure both used to return ok with no flag, so a
    // board we had only partly read was indistinguishable from one we had read fully, 
    // and store.mjs then expired every unseen req at that employer as "closed".
    const CAP = c.max_offset ?? 1000;
    for (let offset = 0; offset < CAP; offset += 100) {
      const r = await req(`https://api.smartrecruiters.com/v1/companies/${c.token}/postings?limit=100&offset=${offset}`);
      if (!r.ok) {
        if (offset === 0) return r;
        return { ok: true, jobs: out, truncated: true };
      }
      const page = r.data?.content ?? [];
      out.push(...page.map(j => job(c, {
        ats_id: j.id,
        title: j.name,
        location_raw: [
          [j.location?.city, j.location?.region, j.location?.country].filter(Boolean).join(', '),
          j.location?.remote ? 'Remote' : null,
        ].filter(Boolean),
        department: j.department?.label ?? j.function?.label ?? null,
        employment_type: j.typeOfEmployment?.label ?? null,
        posted_at: j.releasedDate ?? null,
        apply_url: `https://jobs.smartrecruiters.com/${c.token}/${j.id}`,
        _enrich: j.id,
      })));
      if (page.length < 100) break;
      if (offset + 100 >= CAP) truncated = true;   // hit the cap with more still there
    }
    return { ok: true, jobs: out, truncated };
  },
  async enrich(c, j) {
    // Guarded like every other adapter. Without it a row with no id built a URL ending in
    // `/postings/undefined`, which 404s and was then reported as an empty posting.
    if (!j._enrich) return null;
    const r = await req(`https://api.smartrecruiters.com/v1/companies/${c.token}/postings/${j._enrich}`);
    if (!r.ok) throw enrichFailure('smartrecruiters', r);
    const s = r.data?.jobAd?.sections ?? {};
    return [s.companyDescription?.text, s.jobDescription?.text, s.qualifications?.text, s.additionalInformation?.text]
      .filter(Boolean).map(htmlToText).join('\n\n');
  },
};

/**
 * Turn a partial read into a sentence a human can act on, not a boolean.
 *
 * "Hit the depth cap" and "a page failed" are the two causes of a partial read and they
 * want opposite fixes, raise the cap or narrow the query, versus retry harder. Both
 * were reported identically as `truncated: true`, so a whole week of committed health
 * data could not tell them apart and the register had to guess.
 */
/**
 * Did a server-side location filter actually take effect?
 *
 * This is the guard on the single most dangerous assumption in the whole coverage
 * programme. Workday's CXS endpoint accepts `appliedFacets`, and the facet PARAMETER NAME
 * is chosen per tenant, `locations`, `locationHierarchy1`, `locationRegionStateProvince`
 * and others are all real. Send a name a tenant does not use and the endpoint does not
 * reject it: **it returns the unfiltered global board**.
 *
 * That failure is silent and it is worse than no filter at all, because scoping the query
 * is what justifies lowering the depth cap. Believing we asked for the South Bay while
 * actually paging the worldwide board 200 deep means we read LESS of the board than before
 * and report a clean, untruncated run. An employer would quietly go half-dark.
 *
 * So we measure the outcome instead of trusting the request: if a location-scoped query
 * comes back mostly out-of-box, the facet was ignored. The caller then falls back to the
 * unscoped path with the full cap, and health says the facet is wrong so someone re-runs
 * discovery for that tenant.
 *
 * Deliberately generous threshold. A legitimate Bay Area facet still returns some
 * neighbouring or multi-site reqs, and a false alarm costs a slow unscoped refetch. Only a
 * clear majority landing outside the box is treated as evidence the filter did nothing.
 */
/**
 * The location facet a Workday tenant actually uses, READ OUT OF ITS OWN RESPONSE.
 *
 * ## Why this is discovery and not a guess
 *
 * `locationFilterHeld` above documents the danger: the facet parameter name is chosen per
 * tenant (`locations`, `locationHierarchy1`, `locationRegionStateProvince` and others are all
 * real), and a tenant handed a name it does not use does NOT reject it, it returns the
 * unfiltered global board. So guessing a name is worse than sending none.
 *
 * The way out is that Workday hands us the answer unprompted. Every CXS `/jobs` response
 * carries a `facets` array naming each facet's own parameter and listing its values with their
 * ids, in the same response we already fetch and already parse. Nothing extra is requested.
 *
 * ## Why this matters more than the cap it removes
 *
 * Nine Workday employers (adobe, nvidia, intel, ebay, appliedmaterials, kla, hpe, paypal,
 * cisco) run unscoped across roughly fifteen search terms and hit the offset cap on most of
 * them. The wasted requests are the cheap part. **Search terms are a recall filter WE impose**,
 * so any in-box role whose title nobody thought to search for is invisible, permanently and
 * silently, and no cap increase touches that. With the location facet applied, `searchText: ''`
 * reads the whole in-box board in a handful of pages with no vocabulary filter at all.
 *
 * That is a better method, not a bigger cap.
 *
 * ## What is returned, and what is deliberately not done with it
 *
 * A PROPOSAL: the parameter name, the ids whose descriptors the commute-box classifier
 * recognises as in box, and those descriptors so a human can read them. It is not written to
 * the registry here. Nothing enters the registry without probe evidence, and a facet is exactly
 * the kind of per-tenant configuration that has to be measured on the runner before it is
 * trusted, because the failure mode is silent.
 *
 * @param {Array}  facets   the `facets` array from a CXS /jobs response
 * @param {object} deps     classifyLocation and VERDICT
 */
/**
 * Union the facet catalogues from every query in a run, by parameter, de-duplicating values.
 *
 * Workday scopes its facet catalogue to the result set, so a nineteen-term run yields nineteen
 * partial catalogues. Reading one of them and calling it the tenant's facets is how NVIDIA got a
 * one-city value set and lost 259 in-box roles to a facet that worked.
 *
 * Counts are SUMMED across queries, which overstates the true per-value total because terms
 * overlap. That is acceptable and deliberate: the count is used to rank which facet group to
 * propose, never quoted as a board size, and the alternative (keeping one term's count) is the
 * bug this function exists to fix.
 */
export function mergeFacetCatalogues(payloads) {
  if (!payloads?.length) return null;
  const byParam = new Map();
  for (const payload of payloads) {
    for (const f of Array.isArray(payload) ? payload : []) {
      const key = f?.facetParameter ?? f?.id;
      if (!key) continue;
      if (!byParam.has(key)) byParam.set(key, { ...f, values: new Map() });
      const merged = byParam.get(key);
      for (const v of f.values ?? []) {
        const vid = v?.id ?? v?.descriptor;
        if (!vid) continue;
        const prior = merged.values.get(vid);
        merged.values.set(vid, prior
          ? { ...prior, count: (prior.count ?? 0) + (v.count ?? 0) }
          : { ...v });
      }
    }
  }
  return [...byParam.values()].map(f => ({ ...f, values: [...f.values.values()] }));
}

export function discoverWorkdayLocationFacet(facets, { classifyLocation: classify, VERDICT: V }) {
  const groups = [];
  const walk = (node, param) => {
    if (!node) return;
    if (Array.isArray(node)) { for (const n of node) walk(n, param); return; }
    if (typeof node !== 'object') return;
    // A facet's parameter can be declared on the group or repeated on each value, and a
    // hierarchy nests values inside values. Carry the nearest declared name downward.
    const p = node.facetParameter ?? node.parameter ?? node.id ?? param;
    if (Array.isArray(node.values) && node.values.length) {
      const declared = node.facetParameter ?? node.parameter ?? param;
      groups.push({ param: declared, values: node.values, descriptor: node.descriptor ?? null });
      for (const v of node.values) walk(v, declared);
      return;
    }
    walk(node.values, p);
  };
  walk(facets, null);

  let best = null;
  /**
   * An ENCLOSING region is a legitimate scope when no city-level one exists, and refusing it
   * cost more than every other facet decision in this file put together.
   *
   * Measured 2026-08-21: KLA offers `State_Province_Region` with "California" among its values.
   * The loop below required every value to classify IN_BOX, "California" classifies AMBIGUOUS
   * (correctly: it is far too big to promise a commute), so KLA matched nothing, read its board
   * unscoped, and reported 10,266 postings of global demand against 855 read, with 6,104 unread
   * past the offset cap. The largest unread pool in the registry, caused by discarding the one
   * filter that would have cut it by an order of magnitude.
   *
   * Safe by construction, and the asymmetry is the reason: the commute box is a forty-mile
   * radius INSIDE California, so a California-scoped read is a strict SUPERSET of the in-box
   * board and cannot drop a role she could have taken. lib/geo.mjs then does the precise
   * filtering, which is exactly what `location_filter: client_side` already promises.
   *
   * This is the opposite risk profile to the hpe revert, and the two must not be confused. That
   * facet was CITY granular with an incomplete value set, so scoping to it dropped in-box roles
   * (66 to 39) precisely because it was too narrow. Too-wide cannot do that; only too-narrow can.
   */
  /**
   * Tightest enclosure PER PARAMETER, not one global winner.
   *
   * A single global `enclosing` was order-dependent and failed silently in the dangerous
   * direction. The widen step below requires `enclosing.param === best.param`, so an
   * EQUALLY tight enclosure sitting in a group that loses the city contest would occupy
   * the slot (the replacement test is strictly `<`, so the later, relevant one never
   * displaces it) and widening would be skipped entirely. Skipping the widen leaves the
   * read too NARROW, which is precisely the direction that took hpe from 66 in-box roles
   * to 39 and had to be reverted. Keyed by param, the two groups cannot shadow each other.
   */
  const enclosingByParam = new Map();
  for (const g of groups) {
    if (!g.param) continue;
    const matched = [];
    for (const v of g.values) {
      const label = v?.descriptor ?? v?.label ?? v?.name;
      const id = v?.id ?? v?.value;
      if (!label || !id) continue;
      if (classify(label).verdict !== V.IN_BOX) {
        const enc = enclosesCommuteBox(label);
        // Prefer the TIGHTEST enclosure for this parameter: California beats United States,
        // and both beat reading the global board.
        const cur = enclosingByParam.get(g.param);
        if (enc && (!cur || enc.tightness < cur.tightness)) {
          enclosingByParam.set(g.param, {
            param: g.param, tightness: enc.tightness, group_descriptor: g.descriptor,
            matched: [{ id, descriptor: label, count: v.count ?? null }],
          });
        }
        continue;
      }
      matched.push({ id, descriptor: label, count: v.count ?? null });
    }
    if (!matched.length) continue;
    // The group with the most in-box values wins. A tenant often exposes several location
    // facets at different granularities (country, region, city), and the one that resolves the
    // most of HER cities is the one worth sending: a country facet matches nothing here, and a
    // city facet matches several.
    if (!best || matched.length > best.matched.length) {
      best = { param: g.param, matched, group_descriptor: g.descriptor };
    }
  }
  /**
   * City granularity always wins. The enclosing region is the fallback for a tenant that offers
   * no city facet at all, never a replacement for one that does.
   */
  // With no city facet anywhere, fall back to the tightest enclosure found on ANY parameter.
  const enclosingAny = [...enclosingByParam.values()].sort((a, b) => a.tightness - b.tightness)[0] ?? null;
  /**
   * A COUNTRY-WIDE SCOPE IS SAFE AND USELESS, and the widen step below already says so in
   * as many words: "scoping a city facet to United States of America reads the US board,
   * which is most of what reading unscoped already costs". That rule was applied when
   * widening a city facet and NOT when falling back to an enclosure, so the same value the
   * widen step refuses could still be promoted here as the whole scope.
   *
   * It is not merely a wasted request. A promoted facet is graded by locationFilterHeld on
   * the out-of-box ratio of what came back, and a US-wide read is overwhelmingly
   * out-of-box, so the grade comes out `ignored`: the run then publishes "the facet was
   * sent and this tenant IGNORED it", which is false, and sends the next session to
   * re-discover a facet parameter that was correct all along.
   *
   * Tightness 1 (the state) is the only enclosure worth scoping to. Anything looser falls
   * through to the no-facet branch below, which reports `groups_seen` honestly rather than
   * claiming a scope it did not really get.
   */
  const enclosingUsable = enclosingAny && enclosingAny.tightness <= 1 ? enclosingAny : null;
  if (!best && enclosingUsable) {
    const enclosing = enclosingUsable;
    return {
      param: enclosing.param,
      values: enclosing.matched.map(m => m.id),
      matched: enclosing.matched,
      group_descriptor: enclosing.group_descriptor,
      encloses_box: true,
      scope_note: `no city-level facet on this tenant, so the read is scoped to `
        + `"${enclosing.matched[0].descriptor}", which CONTAINS the whole commute box. This cannot `
        + 'drop an in-box role; lib/geo.mjs still does the precise filtering client-side.',
    };
  }
  if (!best) {
    return {
      param: null, values: [], matched: [],
      // Naming what WAS offered is the difference between "this tenant has no location facet"
      // and "we did not recognise any of its values", which want opposite next steps.
      groups_seen: groups.filter(g => g.param).map(g => ({
        param: g.param, sample: g.values.slice(0, 4).map(v => v?.descriptor ?? v?.label).filter(Boolean),
      })).slice(0, 6),
    };
  }
  /**
   * WIDEN a city facet with the statewide value from the SAME facet parameter, when the tenant
   * offers one. This is the fix for the class of failure that produced the hpe revert.
   *
   * A city-granular value set is only as complete as the catalogue it was read from, and a
   * catalogue read from a partial board is partial. That is not a hypothetical: scoping hpe to
   * seven city ids took its in-box roles from 66 to 39, and locationFilterHeld could not catch
   * it because the facet WORKED, it was merely too narrow.
   *
   * Workday OR-s the values inside one facet parameter, so adding "All, California, United
   * States of America" to the city ids can only ever WIDEN the result set. The read stays scoped
   * (still a fraction of a global board), and it becomes a strict superset of the commute box,
   * so a missing city id can no longer hide a role. lib/geo.mjs does the precise filtering
   * client-side exactly as before.
   *
   * Only same-parameter widening is done. Facets across DIFFERENT parameters are AND-ed, so
   * mixing a `locations` city id with a `State_Province_Region` id would NARROW rather than
   * widen, which is the opposite of the guarantee this is here to make.
   *
   * And only a TIGHT enclosure (tightness 1, the state) widens. A country value is safe by the
   * same argument and useless by it too: scoping a city facet to "United States of America"
   * reads the US board, which is most of what reading unscoped already costs. The safety
   * guarantee is not the only thing this has to buy.
   */
  // Keyed lookup, so the enclosure considered is always the one on the winning parameter.
  const enclosing = enclosingByParam.get(best.param) ?? null;
  const widen = (enclosing && enclosing.tightness <= 1)
    ? enclosing.matched.filter(m => !best.matched.some(b => b.id === m.id))
    : [];
  const matchedAll = [...best.matched, ...widen];
  return {
    param: best.param,
    values: matchedAll.map(m => m.id),
    matched: matchedAll,
    group_descriptor: best.group_descriptor,
    ...(widen.length ? {
      widened_by_enclosing: {
        values: widen.map(m => m.id),
        descriptors: widen.map(m => m.descriptor),
        encloses_box: true,
        why: 'the same facet parameter carries a value covering the whole region the commute box '
          + 'sits inside, and facet values are OR-ed, so sending it alongside the city ids makes '
          + 'the scope a strict SUPERSET of the candidate\'s board. An incomplete city list can no longer '
          + 'drop an in-box role, which is what the 2026-08-19 hpe revert was.',
      },
    } : {}),
    /**
     * What ELSE this tenant offered, recorded even when a group won.
     *
     * `groups_seen` used to be reported only when nothing matched, which answers "why did we
     * find no facet" and cannot answer "was there a safer one than the facet we chose". Those
     * are different questions and hpe is sitting on the second.
     *
     * Measured 2026-08-21: hpe is budget bound (6,777 demand, 1,032 read, 300s exhausted) and
     * its only proposal is the CITY facet whose value set was reverted on 2026-08-19 for being
     * too narrow, taking in-box roles from 66 to 39. A too-narrow city facet drops roles; an
     * enclosing region cannot. So the question that decides hpe is whether its tenant also
     * offers a state or country group, and nothing recorded the answer.
     */
    groups_seen: groups.filter(g => g.param).map(g => ({
      param: g.param, sample: g.values.slice(0, 4).map(v => v?.descriptor ?? v?.label).filter(Boolean),
    })).slice(0, 6),
    // Reported across ALL parameters, unlike `widen` above, and the difference is
    // deliberate. Widening must stay on the winning parameter, because mixing a `locations`
    // city id with a `State_Province_Region` id narrows rather than widens. But the
    // question this diagnostic answers is "does this tenant offer an enclosing region at
    // all", and a region on a different facet still answers it.
    ...(enclosingAny ? {
      enclosing_alternative: {
        param: enclosingAny.param,
        descriptor: enclosingAny.matched[0].descriptor,
        values: enclosingAny.matched.map(m => m.id),
        note: 'a region containing the whole commute box is also on offer. It is WIDER than the '
          + 'city facet above and therefore safer: it cannot drop an in-box role, where an '
          + 'incomplete city value set can and once did.',
      },
    } : {}),
  };
}

export function locationFilterHeld(jobs, { threshold = 0.6, minSample = 12 } = {}) {
  const sample = jobs.filter(j => (Array.isArray(j.location_raw) ? j.location_raw : [j.location_raw]).filter(Boolean).length);
  if (sample.length < minSample) return { verdict: 'unknown', checked: sample.length };
  let out = 0;
  for (const j of sample) {
    if (classifyLocation(j.location_raw).verdict === VERDICT.OUT_OF_BOX) out++;
  }
  const ratio = out / sample.length;
  return {
    verdict: ratio >= threshold ? 'ignored' : 'held',
    checked: sample.length,
    out_of_box_ratio: Number(ratio.toFixed(2)),
  };
}

export function truncationReason({
  cappedTerms = [], failedTerms = [], cap, boardTotal = null, read = null, termTotals = [],
}) {
  const parts = [];
  const uniq = a => [...new Set(a)];
  if (failedTerms.length) {
    const f = uniq(failedTerms);
    parts.push(`a page failed mid-fetch on ${f.length} search term${f.length === 1 ? '' : 's'} (${f.slice(0, 4).join(', ')}), retry`);
  }
  if (cappedTerms.length) {
    const c = uniq(cappedTerms);
    const named = c.map(t => t || 'the whole board, unqueried').slice(0, 4).join(', ');
    /**
     * Quote the board's OWN total and name the cap to set, rather than saying "raise max_offset".
     *
     * "1 search term still returning full pages at the offset cap of 400 ()" was true, useless and
     * actively misleading: the empty term name rendered as `()`, and the advice to "narrow the
     * query" is exactly wrong for a location-scoped read, where there IS no query and narrowing is
     * what we just did. Measured on 2026-08-19, that line was NVIDIA reporting that its scoped
     * Santa Clara board holds 1,307 postings against a read of 400. Three sessions could have read
     * the old message and not known to raise anything.
     */
    /**
     * THE CAPPED TERM'S OWN TOTAL, not the whole board's, because on the employers that
     * actually need this message the whole board's is null.
     *
     * `boardTotal` is only captured from the EMPTY search term (feeds.mjs, `if (!term &&
     * boardTotal === null)`), which is the unqueried whole-board read. An employer swept by
     * search terms alone never runs it, so `board_total` is null and this message fell through
     * to the generic advice. Measured 2026-08-20 across every employer with a board_reported
     * row: board_total is null for exactly hpe, kla and broadcom, and those are exactly the
     * Workday employers reading UNSCOPED at cap 200. Every employer with a non-null total is
     * reading location-scoped at cap 400 or more and has nothing left unread.
     *
     * So the two employers whose truncation is worst, hpe with 5,926 postings unread past the
     * cap and kla with 6,044, are precisely the two the message could not advise. It told
     * three sessions to "raise max_offset or narrow the query" without a number.
     *
     * `totalsByTerm` already holds each term's own total and was only ever summed. The cap to
     * set is the DEEPEST capped term: set it below that and the deepest term is still short.
     */
    const cappedSet = new Set(c);
    const usable = termTotals.filter(t => cappedSet.has(t.term) && Number.isFinite(t.total));
    const deepest = usable.filter(t => !t.capped_report).reduce((m, t) => Math.max(m, t.total), 0);
    /**
     * A CENSORED 2000 IS STILL A FLOOR, and dropping it reproduced the very sentence this
     * function replaced.
     *
     * Workday caps its reported total at 2000 per query, so `capped_report` marks a number we
     * must not read as exact. The first version excluded those rows entirely, which is right
     * for "exactly how many" and wrong for "what cap should I set": when EVERY capped term is
     * censored, `deepest` collapsed to 0 and the message fell through to "raise max_offset or
     * narrow the query" with no number. hpe, kla and broadcom are precisely the employers with
     * a null boardTotal, so they are precisely the ones that would hit this.
     *
     * 2000 is a lower bound on a censored total. Quoting it as one is honest and actionable;
     * quoting it as exact would not be, so the wording differs.
     */
    const censoredFloor = usable.some(t => t.capped_report)
      ? Math.max(...usable.filter(t => t.capped_report).map(t => t.total))
      : 0;
    const suffix = cappedTerms.includes('') ? '_scoped' : '';
    const arithmetic = deepest > cap
      ? `, the deepest capped term reports ${deepest} postings against a cap of ${cap}, `
        + `so set max_offset${suffix} to at least ${Math.ceil((deepest + 20) / 20) * 20}`
      : censoredFloor > cap
        ? `, the deepest capped term reports AT LEAST ${censoredFloor} postings against a cap of `
          + `${cap} (the board censors its own total at that number, so the true figure is higher), `
          + `so set max_offset${suffix} to at least ${Math.ceil((censoredFloor + 20) / 20) * 20} `
          + 'and re-read this message afterwards'
      : (Number.isFinite(boardTotal) && Number.isFinite(read) && boardTotal > read)
        ? `, the board reports ${boardTotal} postings for this query and we read ${read}, `
          + `so set max_offset${suffix} to at least ${Math.ceil((boardTotal + 20) / 20) * 20}`
        : ', raise max_offset or narrow the query';
    parts.push(`${c.length} search term${c.length === 1 ? '' : 's'} still returning full pages at `
      + `the offset cap of ${cap} (${named})${arithmetic}`);
  }
  /**
   * EMPTY, not a fallback sentence, because this function is one clause of a larger message.
   *
   * Measured 2026-08-21: hpe's cap fix worked and left it purely budget bound, so the caller
   * had a perfectly good reason ("employer budget of 300s exhausted") and this function had
   * nothing to add. It returned "partial read, cause not recorded" anyway and the caller joined
   * the two, publishing "employer budget of 300s exhausted; partial read, cause not recorded".
   * The second clause flatly contradicts the first and is the one a reader believes, because it
   * is the one that sounds like a confession.
   *
   * A clause with nothing to say says nothing. The CALLER owns the fallback, because only the
   * caller knows whether anything else in the message survived.
   */
  return parts.join('; ');
}

// ──────────────────────────────────────────────────────────────────── Workday
//
// Most of the largest in-box employers (Adobe, Cisco, eBay, PayPal, NetApp,
// Nvidia, Intuit, ServiceNow…) publish through Workday. Its CXS endpoint is the
// same JSON the public careers site consumes.
//
// registry entry: { ats: "workday", host: "adobe.wd5.myworkdayjobs.com",
//                   tenant: "adobe", site: "external_experienced" }

/**
 * The posting a Workday job page carries, or null when it carries none. A page whose own flag says no posting is available at this address
 * throws instead (lib/liveness.mjs workdayPageFlag): some closed pages still carry a JobPosting block with an EMPTY title and the company's
 * general text, and that text was stored as the job's description and read by the page check as "live" (Logitech 148196 and 148454, 2026-12-25).
 */
function workdayPosting(html, c) {
  if (workdayPageFlag(html).available === false) {
    const e = new Error(`workday job page: no posting is available at this address (postingAvailable: false), ${c.id}`);
    e.status = 200; e.adapter = 'workday'; e.posting_unavailable = true;
    throw e;
  }
  const jp = extractJsonLdJobs(html)[0];
  if (!String(jp?.title ?? '').trim()) return null;   // markup that names no job is not a posting
  const text = jobPostingBody(jp) || htmlToText(jp.description ?? '');
  if (!text || text.length < 200) return null;
  return { text, locations: jp.locations ?? [], posted_at_raw: jp.datePosted ?? null };
}

/**
 * Where a posting read from its own page is, when no list was read beside it. The page names the first office only and nothing on it says there are
 * others, so an earlier run's fuller account stands, and so does the count that run's list gave.
 */
export function pageOffices(named, slug, held) {
  const counts = [held].flat().filter(p => p && namesNoPlace(p));
  const more = counts.length ? counts : officeCount(held).named > 1 ? ['Multiple Locations'] : [];
  return fullestPlaces(joinPlaces(more, named?.length ? named : [slugText(slug)]), held).places;
}

/**
 * The text reader for the Workday job-page surface: robots-gated, admitted by the scheduler as its own surface, paced to one request per
 * 1.2 s per cluster (reserved synchronously, so six tenants of one cluster queue instead of bursting), and every answer noted.
 */
const PAGE_GAP_MS = 1200;
const nextSlot = new Map();
async function politeText(url, opts = {}) {
  const adm = await scheduler.pace(url, 'page');
  if (!adm.ok) return { status: 0, skipped: true, error: `skipped: ${adm.family} page surface ${adm.why}` };
  const fam = familyOf(new URL(url).host);
  const at = Math.max(Date.now(), nextSlot.get(fam) ?? 0);
  nextSlot.set(fam, at + PAGE_GAP_MS);
  if (at > Date.now()) await new Promise(r => setTimeout(r, at - Date.now()));
  const r = await gatedFetchText(url, opts);
  scheduler.note(url, 'page', r.status ?? 0, r.retryAfterSec ?? null, r.refusal ?? null);
  return r;
}
export { politeText as workdayPoliteText };

const workday = {
  /**
   * Workday is queried by SEARCH TERM, not by paging the whole board.
   *
   * The first live run made the reason obvious. Blind pagination returned exactly 40
   * postings from every large employer, Adobe, eBay, PayPal, NVIDIA, Intel, because
   * page three failed and the old code returned `{ok: true}` with a partial set. It
   * looked like a complete answer. Adobe alone has thousands of open reqs, so we were
   * seeing roughly one percent of the biggest in-box employers and reporting success.
   *
   * Paging deeper is the wrong fix anyway: ~95% of a large Workday board is engineering
   * we discard, and reading it costs hundreds of requests per employer. Running a
   * handful of targeted searches instead gives far better recall on the tracks we
   * actually want, at a fraction of the cost.
   *
   * Any truncation is now reported rather than hidden.
   */
  /**
   * The search interface first (unchanged), then the employer's own sitemap and job pages for what the search interface could not
   * give: a refused cluster, or a read cut short by refusals. Search refusals are the sweep's biggest loss (docs/36, docs/39 2.1:
   * 93 of 135 Workday hosts answered nothing on 2026-12-13) and the sitemap and job pages answered 200 at 1.2 seconds a request.
   * A board whose search read finished is not touched, so nothing changes for the employers that already work.
   */
  async list(c, opts = {}) {
    const r = await workday._listSearch(c, opts);
    const refused = !r.ok ? (r.transient || r.skipped_for_cooldown || /rate limited|skipped:/.test(String(r.error ?? '')))
      : (r.truncated && /rate limit|not answering|failed mid-fetch|refused|retry/i.test(String(r.truncated_reason ?? '')));
    const cooled = !scheduler.peek(c.host, 'search').ok;
    if (c.sitemap_route === false || opts.noSitemapRoute || !(refused || cooled || c.sitemap_route === true)) return r;
    const s = await workday._listViaSitemap(c, opts);
    if (!s.ok) {
      if (r.ok) return { ...r, sitemap_route: s.counters ?? null };
      // Search and sitemap both refused. A posting PAGE is its own surface (a different lane in the scheduler), so the rows already stored for this
      // employer are confirmed by their own pages: a page that answers with its markup turns a held row into a read one (2026-12-19: 81 of 196
      // rows the feed lacked were verified live by their page the same day). Nothing is closed here; a refusal says nothing about the job.
      const h = await workday._confirmHeld(c, opts);
      const base = { ...r, sitemap_route: { ...(s.counters ?? {}), ...h.counters }, sitemap_error: s.error };
      return h.jobs.length ? { ...base, ok: true, jobs: h.jobs, incremental: true, truncated: true, truncated_reason: 'search and sitemap refused (rate limited); held rows confirmed by their own pages', read_route: 'held_page_confirm', board_complete: false, search_error: r.error, search_status: r.status ?? null } : base;
    }
    if (!r.ok) {
      // The search read failed, so its terms were never queried: the sitemap rows are a partial read and say so (found 2026-12-19, gate 4: a10networks and
      // uniphore reported 39 unreached terms with truncated false). Truncated never closes anything; a clean flag could.
      const lost = Number(r.term_accounting?.unreached ?? 0) > 0 || !r.term_accounting;
      return { ...s, search_error: r.error, search_status: r.status ?? null, ...(r.term_accounting ? { term_accounting: r.term_accounting } : {}),
        ...(lost && !s.truncated ? { truncated: true, truncated_reason: `search read failed (${String(r.error ?? 'no answer').slice(0, 80)}); the sitemap route read what it could` } : {}) };
    }
    const have = new Set(r.jobs.map(j => workdayPathKey(j.apply_url) ?? j.ats_id));
    const extra = s.jobs.filter(j => !have.has(workdayPathKey(j.apply_url) ?? j.ats_id));
    return { ...r, jobs: [...r.jobs, ...extra], read_route: 'search+sitemap', sitemap_route: s.counters, sitemap_added: extra.length };
  },

  /**
   * The sitemap route (docs/36 5.2 rung 1, first slice). Reads `/{site}/siteMap.xml` (robots allows it), keeps the places that can
   * ever be shown (a commute-box city, a US remote seat, a "N Locations" slug), applies scout's own title filter to the slug, and
   * reads each chosen job page for the posting AND its description. One request at a time per cluster, 1.2 s apart, through the same
   * scheduler as the search surface (a different SURFACE: a refused search does not stop it, and a refused page stops only pages).
   * A requisition already stored is matched by its page URL and keeps its stored key. NEVER closes anything: `board_complete` is
   * false, so absence proves nothing in this slice. Unknown rows are read first, then the stored rows that were confirmed longest ago.
   */
  async _listViaSitemap(c, opts = {}) {
    const fetchText = opts.fetchText ?? politeText;
    const nowMs = opts.nowMs ?? Date.now();
    const counters = { sitemap_urls: 0, candidates: 0, title_filtered: 0, pages_read: 0, no_markup: 0, failed: 0, refused: 0, skipped_for_cooldown: 0, over_budget: 0, not_due: 0, new: 0, no_description: 0, due: 0, clock_expired: 0 };
    const smUrl = `https://${c.host}/${c.site}/siteMap.xml`;
    const sm = await fetchText(smUrl, { accept: 'application/xml,text/xml,*/*' });
    if (sm.robots === 'disallowed') return { ok: false, error: `robots.txt declines ${smUrl}`, counters };
    if (sm.status === 429) { counters.refused++; return { ok: false, status: 429, error: 'sitemap answered 429', transient: true, counters }; }
    if (sm.status !== 200 || !sm.text) return { ok: false, status: sm.status ?? 0, error: sm.skipped ? 'skipped: cluster refused' : `sitemap answered ${sm.status ?? 'nothing'}`, counters };
    const entries = parseWorkdaySitemap(sm.text, { host: c.host });
    counters.sitemap_urls = entries.length;
    const { keep } = candidatesFromSitemap(entries);
    const pass = typeof opts.titlePasses === 'function' ? opts.titlePasses : () => true;
    const chosen = keep.filter(e => { const t = titleFromTail(e.path); if (t && !pass(t)) { counters.title_filtered++; return false; } return true; });
    counters.candidates = chosen.length;
    const stored = opts.workdayStored instanceof Map ? opts.workdayStored : new Map();   // `${company_id}|${path}` -> { ats_id, last_confirmed }
    // The incremental plan (docs/36 5.2, lib/workday-incremental.mjs): new requisitions first, then rows with no description, then the oldest
    // confirmed; a row read within WORKDAY_REREAD_DAYS is fresh by definition and is not asked for again.
    const plan = planPageReads(chosen, e => stored.get(`${c.id}|${e.path}`) ?? null, nowMs);
    counters.not_due = plan.not_due.length; counters.new = plan.new; counters.no_description = plan.no_description; counters.due = plan.due;
    const withState = plan.order.map(e => ({ e, st: stored.get(`${c.id}|${e.path}`) ?? null }));
    const expected = opts.workdayExpected instanceof Map ? (opts.workdayExpected.get(c.id) ?? null) : null;
    const complete = sitemapComplete({ entries: entries.length, expected });
    const budget = opts.workdayLane && !scheduler.healthy(c.host, 'page') ? Math.min(opts.workdayLane.pages, opts.workdayPageBudget ?? 150) : (opts.workdayPageBudget ?? 150);
    const jobs = [];
    let n = 0, afterClock = 0;
    for (const { e, st } of withState) {
      if (n >= budget) { counters.over_budget = withState.length - n; break; }
      // The run's shared page-stage minutes (15) are spent: every employer still reads MIN_PAGES_AFTER_CLOCK pages, so none is starved every run.
      if (opts.workdayPageClock?.expired()) { counters.clock_expired = 1; if (afterClock >= MIN_PAGES_AFTER_CLOCK) { counters.over_budget = withState.length - n; break; } afterClock++; }
      opts.workdayPageClock?.start();
      n++;
      const r = await fetchText(e.url, { accept: 'text/html' });
      if (r.skipped) { counters.skipped_for_cooldown++; counters.over_budget = withState.length - n + 1; break; }
      if (r.robots === 'disallowed') break;
      if (r.status === 429) { counters.refused++; break; }
      if (r.status !== 200 || !r.text) { counters.failed++; continue; }
      const jp = extractJsonLdJobs(r.text)[0];
      if (!jp || !jp.title) { counters.no_markup++; continue; }
      counters.pages_read++;
      const j = job(c, {
        ats_id: st?.ats_id ?? e.req ?? e.path,
        title: jp.title,
        location_raw: pageOffices(jp.locations, e.slug, opts.heldPlaces?.get(`${c.id}:${st?.ats_id ?? e.req ?? e.path}`)),
        ...(jp.datePosted ? { posted_at: Number.isNaN(Date.parse(jp.datePosted)) ? null : new Date(jp.datePosted).toISOString(), posted_at_precision: Number.isNaN(Date.parse(jp.datePosted)) ? null : 'exact' } : { posted_at: null, posted_at_precision: null }),
        apply_url: `https://${c.host}/${c.site}${e.path}`,
        description: jobPostingBody(jp) || jp.description || '',
      });
      j.source_url = e.url;
      j.read_route = 'sitemap_page';
      jobs.push(j);
    }
    return { ok: true, jobs, incremental: true, truncated: counters.over_budget > 0, truncated_reason: counters.over_budget ? `${counters.over_budget} job page(s) past this run's page budget of ${budget}, read next run` : undefined,
      board_urls: entries.map(e => `https://${c.host}/${c.site}${e.path}`), board_complete: false, sitemap_complete: complete, sitemap_expected: expected, read_route: 'sitemap_page', counters, sitemap_route: counters };
  },

  /**
   * Confirm the rows already stored for this employer by fetching each posting page (robots-gated, paced as the 'page' surface of its cluster):
   * oldest confirmation first, within the page budget and the shared page clock, stopping at the first refusal. Never lists, never closes.
   * A page with posting markup returns the row with its stored key; a page without markup is counted (`no_markup`) and left held.
   */
  async _confirmHeld(c, opts = {}) {
    const fetchText = opts.fetchText ?? politeText;
    const counters = { held_asked: 0, held_confirmed: 0, held_no_markup: 0, held_failed: 0, held_refused: 0, held_skipped: 0 };
    const stored = opts.workdayStored instanceof Map ? opts.workdayStored : new Map();
    const mine = [...stored.entries()].filter(([k]) => k.startsWith(`${c.id}|`)).map(([k, v]) => ({ path: k.slice(c.id.length + 1), st: v }));
    mine.sort((a, b) => String(a.st.last_confirmed ?? '').localeCompare(String(b.st.last_confirmed ?? '')));
    const budget = opts.workdayLane && !scheduler.healthy(c.host, 'page') ? Math.min(opts.workdayLane.pages, opts.workdayPageBudget ?? 150) : (opts.workdayPageBudget ?? 150);
    const jobs = [];
    let afterClock = 0;
    for (const { path, st } of mine) {
      if (counters.held_asked >= budget) break;
      if (opts.workdayPageClock?.expired()) { if (afterClock >= MIN_PAGES_AFTER_CLOCK) break; afterClock++; }
      opts.workdayPageClock?.start();
      counters.held_asked++;
      const url = `https://${c.host}/${c.site}${path}`;
      const r = await fetchText(url, { accept: 'text/html' });
      if (r.skipped) { counters.held_skipped++; break; }
      if (r.robots === 'disallowed') break;
      if (r.status === 429) { counters.held_refused++; break; }
      if (r.status !== 200 || !r.text) { counters.held_failed++; continue; }
      const jp = extractJsonLdJobs(r.text)[0];
      if (!jp || !jp.title) { counters.held_no_markup++; continue; }
      counters.held_confirmed++;
      const j = job(c, {
        ats_id: st.ats_id ?? path,
        title: jp.title,
        location_raw: pageOffices(jp.locations, path.split('/').pop() ?? '', opts.heldPlaces?.get(`${c.id}:${st.ats_id ?? path}`)),
        ...(jp.datePosted ? { posted_at: Number.isNaN(Date.parse(jp.datePosted)) ? null : new Date(jp.datePosted).toISOString(), posted_at_precision: Number.isNaN(Date.parse(jp.datePosted)) ? null : 'exact' } : { posted_at: null, posted_at_precision: null }),
        apply_url: url,
        description: jobPostingBody(jp) || jp.description || '',
      });
      j.source_url = url;
      j.read_route = 'held_page_confirm';
      jobs.push(j);
    }
    return { jobs, counters };
  },

  async _enrichFromPage(c, j, fetchText = politeText) {
    const r = await fetchText(`https://${c.host}/${c.site}${j._enrich}`, { accept: 'text/html' });
    if (r.status !== 200 || !r.text) return null;
    return workdayPosting(r.text, c);
  },

  /**
   * The detail interface alone, for a caller that has ALREADY asked the job page in this run (verify-live): a page that has just refused is not
   * asked a second time for the same row, which `enrich` below would do.
   */
  async verifyDetail(c, j) { return j._enrich ? workday._detail(c, j) : null; },

  /**
   * ONE READ, EVERY AREA OF THE SHARED LIST (2026-12-26, lib/shared-reads.mjs; owner's yes in chat the same day). Only the shared feed's Bay Area
   * job sets `opts.sharedAreas`: it alone may ask Workday's shared domain, so it also asks each employer for its remote seats, and the remote
   * job takes the answer instead of asking an address that refuses it (feed run 51998840433: 87 of 133 unread there, 86 of them read here).
   */
  async _listSearch(c, opts = {}) {
    const r = await workday._listLocal(c, opts);
    if (!opts.sharedAreas) return r;
    const { facet_catalogue, ...out } = r;
    if (out.ok) out.remote_read = await workday._listRemote(c, opts, out, facet_catalogue ?? null);
    return out;
  },

  /**
   * The remote seats of an employer with NO office in any area of the list (engine/registry/remote-companies.json): its filter list, then the same
   * remote question every other employer gets, and nothing else is asked. A filter list that names no places leaves a board of up to 1,000 jobs to be
   * read whole. Same answer as `_listRemote`.
   */
  async _remoteOnly(c, opts = {}) {
    const first = await req(`https://${c.host}/wday/cxs/${c.tenant}/${c.site}/jobs`, { method: 'POST', body: { appliedFacets: {}, limit: 20, offset: 0, searchText: '' }, headers: { accept: 'application/json' } });
    if (!first.ok || !Array.isArray(first.data?.jobPostings)) return { ok: false, asked: 0, jobs: [], error: String(first.error ?? 'its answer held no job list').slice(0, 200) };
    if (first.data.total === 0) return { ok: true, from: 'empty_board', asked: 0, jobs: [] };
    const r = await workday._listRemote(c, opts, { location_scoped: true, jobs: [] }, first.data.facets ?? null);
    if (r.ok || r.asked > 0 || !(first.data.total <= 1000)) return r;
    const all = await workday._list({ ...c, search_terms: [''], max_offset: 1000 }, { ...opts, sharedAreas: false }, null);
    return all.ok ? workday._listRemote(c, opts, all, first.data.facets ?? null) : { ok: false, asked: 0, jobs: [], error: String(all.error ?? 'no answer').slice(0, 200) };
  },

  /** This employer's remote seats, from its own filter list. `{ ok, jobs, truncated?, truncated_reason?, board_reported?, asked }`. */
  async _listRemote(c, opts, local, catalogue) {
    // The whole board may already be in hand (no place filter, no search words, not cut). Its rows that say "remote" are remote seats; a row that
    // only says "2 Locations", or a seat marked by a separate "Remote type" filter, is found by the questions below and nowhere else (review 2026-12-26).
    const br = local.board_reported ?? {};
    const whole = local.location_scoped !== true && !local.truncated && (br.whole_board_first?.read_whole === true || br.complete_by_board_total === true || (local.terms === 1 && br.board_total_from === 'empty_search_term'));
    const jobs = new Map(), cut = [], totals = [];
    if (whole) for (const j of local.jobs) if (['us', 'plain'].includes(remoteSeatScope(j.location_raw))) jobs.set(j._enrich, j);
    const unread = whole ? local.jobs.filter(j => namesNoPlace(j.location_raw)).length : null;
    const { queries, names_places, not_understood } = remoteFacetQueries(catalogue, { isRemote: facetLabelRemote });
    if (not_understood.length) cut.push(`a "remote type" filter we do not understand: ${not_understood.join(', ').slice(0, 80)}`);
    if (whole && !unread && !queries.some(q => q.kind === 'remote_type') && !cut.length) return { ok: true, from: 'whole_board', asked: 0, jobs: [...jobs.values()] };
    if (!catalogue && !jobs.size) return { ok: false, asked: 0, jobs: [], error: "the employer's filter list did not answer, so its remote seats were not asked for" };
    if (!catalogue) cut.push("the employer's filter list did not answer");
    if (!queries.length) {
      // Its complete list of places names no remote one: an answer, not a gap. A list with no places at all says nothing.
      if (!cut.length && (names_places || !unread && whole)) return { ok: true, from: 'no_remote_place', asked: 0, jobs: [...jobs.values()] };
      if (!cut.length) cut.push("the employer's filter list names no places");
      return jobs.size ? { ok: true, from: 'whole_board', asked: 0, jobs: [...jobs.values()], truncated: true, truncated_reason: cut.join('; ') } : { ok: false, asked: 0, jobs: [], error: `its remote seats cannot be asked for: ${cut.join('; ')}` };
    }
    let failed = 0;
    for (const q of queries) {
      const x = await workday._list({ ...c, search_terms: undefined, search_terms_scoped: undefined }, { ...opts, sharedAreas: false, noCensus: true, scopedCap: 1000 }, { param: q.param, values: q.values });
      if (!x.ok) { failed++; cut.push(String(x.error ?? 'no answer').slice(0, 120)); continue; }
      if (x.truncated) cut.push(x.truncated_reason);
      totals.push(x.board_reported?.demand ?? null);
      for (const j of x.jobs) {
        // A "Remote type" filter says the seat is remote; the row's own place is then an office, so the word travels on the row.
        if (q.kind === 'remote_type') { j.location_raw = [...j.location_raw, q.word]; j.remote_type = q.word; }
        // "3 Locations", one of them a remote one we asked for: said only while the places themselves are unread (shared-reads.mjs settle).
        else j._remote_place = true;
        if (!jobs.has(j._enrich)) jobs.set(j._enrich, j);
      }
    }
    if (!jobs.size && failed === queries.length) return { ok: false, asked: queries.length, jobs: [], error: cut[0] };
    return { ok: true, from: 'filter', asked: queries.length, jobs: [...jobs.values()], places: queries.flatMap(q => q.labels).slice(0, 12),
      ...(cut.length ? { truncated: true, truncated_reason: cut.join('; ') } : {}),
      ...(queries.length === 1 && !whole && totals[0] != null ? { board_reported: { queries: 1, demand: totals[0], read: jobs.size } } : {}) };
  },

  async _listLocal(c, opts = {}) {
    // Two passes at most: scoped by location facet if the registry has one, then unscoped
    // if the measurement says the facet was ignored. See locationFilterHeld().
    if (c.location_facets?.param && c.location_facets?.values?.length) {
      const scoped = await workday._list(c, opts, c.location_facets);
      if (!scoped.ok) return scoped;
      const held = locationFilterHeld(scoped.jobs);
      if (held.verdict !== 'ignored') {
        return { ...scoped, location_scoped: true, facet_check: held, facet_granularity: c.location_facets.granularity ?? null };
      }
      // The facet did nothing. Fall back to the global board at full depth rather than
      // silently shipping a shallower read than we had before facets existed.
      const wide = await workday._list(c, opts, null);
      return {
        ...wide,
        location_scoped: false,
        facet_check: held,
        truncated: true,
        truncated_reason: [
          `location facet "${c.location_facets.param}" was sent but IGNORED by this tenant `
          + `(${Math.round(held.out_of_box_ratio * 100)}% of a ${held.checked}-posting sample resolved out of box) `
          + ',  re-run `discover --facets` for this tenant and fix location_facets.param',
          wide.truncated_reason,
        ].filter(Boolean).join('; '),
      };
    }
    return workday._list(c, opts, null);
  },

  async _list(c, opts = {}, facets = null) {
    /**
     * ONE clock for the whole run, threaded in like every other stage.
     *
     * Workday publishes relative phrases ("Posted 5 Days Ago"), so every date this adapter
     * produces is computed against a clock. Reading `Date.now()` per row made a run
     * non-reproducible across a midnight boundary in the one field whose entire purpose is to
     * say how old a requisition is. `Date.now()` remains the fallback for a caller that does
     * not thread one, which is only ever a test calling the adapter directly.
     */
    const nowMs = opts.nowMs ?? Date.now();
    const url = `https://${c.host}/wday/cxs/${c.tenant}/${c.site}/jobs`;
    /**
     * A LOCATION-scoped run reads the whole board, with no search vocabulary at all.
     *
     * This is the half of the facet change that actually buys recall. Search terms are a
     * filter WE impose: an unscoped run asks roughly fifteen guessed phrases and any in-box
     * role whose title none of them matched is invisible, permanently and silently, and no
     * increase to the offset cap touches that. Scoped to her cities, a board that was 1,421
     * postings worldwide is a few dozen, which fits in a handful of pages read with
     * `searchText: ''`.
     *
     * An explicit `search_terms` on the registry row still wins, so a tenant that genuinely
     * needs narrowing can have it, and `search_terms_scoped` exists to set that separately
     * from the unscoped fallback path, which still needs the wide vocabulary.
     */
    let terms = facets
      ? (c.search_terms_scoped ?? c.search_terms ?? [''])
      : (c.search_terms ?? opts.searchTerms ?? ['']);
    // A location-scoped query returns a board one to two orders of magnitude smaller, so it
    // does not need the deep cap the global board does. Kept configurable because the
    // fallback path above still needs the full depth.
    const appliedFacets = facets ? { [facets.param]: facets.values } : {};
    let areaWidened = null, wholeCatalogue = null;   // the filter list of the whole board, exactly as the employer sent it
    const seen = new Set();
    const out = [];
    let firstError = null;
    let truncated = false;
    // Which terms hit the depth cap, and which died on a failed page. A single boolean
    // said only "this employer is partly readable", which is not enough to fix anything:
    // hitting the cap wants a deeper cap or a narrower query, a failed page wants a
    // retry. Thirteen employers reported truncated for a whole week and the register had
    // to guess between the two.
    const cappedTerms = [];
    const failedTerms = [];
    // 100 (5 pages) truncated every large Workday employer on the broad terms. The
    // roles past the cap are ordinary marketing reqs she is simply never shown.
    //
    // With a location facet applied the whole reason for a deep cap disappears: NVIDIA's
    // 1,421-posting global board is a few dozen reqs once scoped to the South Bay, so the
    // cap stops binding rather than being raised again. Unscoped runs keep the old depth.
    let MAX_OFFSET = facets ? Math.max(c.max_offset_scoped ?? 400, opts.scopedCap ?? 0, opts.sharedAreas ? 1000 : 0) : (c.max_offset ?? 200);

    // A wall-clock budget per employer, and a consecutive-failure short-circuit.
    //
    // Without these the term list is a multiplier on an outage. `req()` retries twice at
    // a 25s timeout, so one host that accepts the connection and never answers costs
    // ~77s PER TERM. At the 9 terms this adapter used to be sent that was 11.6 minutes
    // and fit inside `timeout-minutes: 25`; at 36 terms it is **46 minutes**, the job is
    // cancelled, and the commit step is gated on `health_only != true` rather than
    // `always()`, so nothing is written, seen.json does not advance, and her digest is
    // silently yesterday's. Widening the search vocabulary turned a slow employer into a
    // whole-run outage, which is precisely the silent degradation the house rules forbid.
    const eb = employerBudget(c);
    const share = opts.workdayLane && !scheduler.healthy(c.host, 'search');   // only a cluster that has refused is rationed
    const DEADLINE_MS = share ? Math.min(eb.budget_ms, opts.workdayLane.search_ms) : eb.budget_ms;
    const budget_source = share && DEADLINE_MS < eb.budget_ms ? 'paced lane share' : eb.budget_source;
    const MAX_CONSECUTIVE_FAILURES = 3;
    const startedAt = Date.now();
    // Time this tenant spent waiting for its cluster lane's turn (a cooldown after another tenant's refusal) is NOT charged to its own budget.
    // Measured 2026-12-16: cisco and appliedmaterials ended with 0 of 1 terms queried and 52 s and 91 s elapsed under a 45 s share, because the
    // lane's 60 to 90 s cooldown was slept inside the budget before the first term was sent. The run deadline still bounds the total.
    const laneWait = { ms: 0 };
    // The counter on both sides of the budget gate (lib/term-accounting.mjs): terms planned,
    // queried and unreached, with what each queried term cost. The unfiltered board census above
    // is not a term and is not counted.
    let ledger = newTermLedger(terms, {
      termTracks: opts.termTracks ?? {}, budgetMs: DEADLINE_MS, budgetSource: budget_source,
    });
    let consecutiveFailures = 0;
    let abandoned = null;
    // What the employer says is there, beside what we read. See the capture below.
    const totalsByTerm = [];
    let boardTotal = null;
    const facetPayloads = [];

    /**
     * ONE unfiltered query before the sweep, whose only job is to read the WHOLE board's numbers.
     *
     * Two defects had the same root and this is their shared fix. `boardTotal` was captured only
     * from the EMPTY search term, so an employer swept by search terms alone never ran it: on
     * 2026-08-20 `board_total` was null for exactly hpe, kla and broadcom, which were exactly the
     * three unscoped Workday reads and exactly the employers whose truncation was worst. The
     * message that names the cap to set was silent on the only employers that needed it.
     *
     * The second defect is worse and less visible. Workday scopes its FACET CATALOGUE to the
     * result set, so a catalogue unioned across 228 guessed phrases describes those phrases, not
     * the board. That is precisely how hpe was scoped to seven city ids on 2026-08-19 and lost
     * in-box roles from 66 to 39: the facet worked, and the value set was a statement about the
     * first search term. An unfiltered query's catalogue is a statement about the whole board.
     *
     * Cost: one request per Workday employer per run, and only when the sweep would not have made
     * this query anyway. Its rows are deliberately NOT collected and its total is deliberately
     * NOT added to `totalsByTerm`, so `demand` keeps meaning "the sum of what the queries we ran
     * reported" and cannot be inflated by the census.
     */
    let censusOk = false;
    let wholeBoardFirst = null;
    /**
     * The census is SKIPPED, not failed, when the sweep already makes an unfiltered query.
     *
     * Without this distinction the caveat below said "the unfiltered board census did not
     * answer" about a run that never asked it, because the empty search term had already
     * read the unfiltered board. That is the opposite of the truth it was trying to tell:
     * the value set IS board-wide, and the caveat warned a reader off promoting it.
     */
    const censusUnneeded = !facets && terms.includes('');
    if ((facets && !opts.noCensus) || !terms.includes('')) {
      const census = await req(url, {
        method: 'POST',
        body: { appliedFacets: {}, limit: 20, offset: 0, searchText: '' },
        headers: { accept: 'application/json' },
        waitSink: laneWait,
      });
      if (census.ok) {
        censusOk = true;
        if (census.data?.facets) { facetPayloads.push(census.data.facets); wholeCatalogue = census.data.facets; }
        if (Number.isFinite(census.data?.total)) boardTotal = Number(census.data.total);
      }
    }
    /**
     * EVERY OFFICE IN THE AREA, NOT ONLY THE ONES WRITTEN DOWN (2026-12-26). The registry's filter values were chosen for a South Bay commute, and
     * the shared list's area is the whole Bay Area: on feed run 51998840433, 72 employers offered 614 more offices inside it (Cisco 32 jobs in San
     * Francisco, Adobe 63) that were never asked for while the read called itself whole. The employer's own list, read a moment ago with
     * no filter, names them; values of one filter are OR-ed, so adding them can only widen the read.
     */
    if (facets && opts.sharedAreas) {
      const offered = facetValues(wholeCatalogue, facets.param);
      if (!offered) truncated = true;
      else {
        const have = new Set(facets.values), add = [], unclear = [];
        for (const v of offered) { if (have.has(v.id)) continue; const a = facetLabelInArea(v.label, { region: /region|state|province/i.test(facets.param) }); if (a === 'yes') add.push(v); else if (a === 'unclear') unclear.push(v); }
        appliedFacets[facets.param] = [...facets.values, ...add.map(v => v.id)];
        areaWidened = { added: add.length, jobs: add.reduce((n, v) => n + (v.count ?? 0), 0), ...(unclear.length ? { unclear: unclear.map(v => v.label).slice(0, 8) } : {}) };
      }
    }
    /**
     * WHOLE BOARD FIRST (2026-12-25). When the census says the whole board fits under this employer's own page cap, the board is read
     * with no search term at all: every posting, in fewer requests than the vocabulary (measured on feed run 51694873369: Logitech's
     * 163-posting board took 98 term searches over 792 s and was cut at 159; CrowdStrike 81 searches, 449 of 503; Guardant 125, 290 of
     * 291). The title and location gates downstream are unchanged, so nothing new reaches a list that they would not have admitted.
     * Never when the registry names its own search terms, and never on a location-scoped read (that read is already small).
     */
    // A page of margin under the cap (review 2026-12-25): a board that grows during the run must not reach the cap and then be judged whole by
    // the census total. If the whole-board read fails, is cut, or reads fewer rows than the census, the search terms run after it (fallback).
    let fallbackTerms = null, termCap = null;
    if (!facets && !c.search_terms && censusOk && Number.isFinite(boardTotal) && boardTotal > 0
      && boardTotal !== 2000 && boardTotal + 20 <= Math.max(MAX_OFFSET, opts.sharedAreas ? 1000 : 0) && terms.length > 1) {
      // The one job that may ask the shared address reads a board of up to 1,000 whole: 13 pages against 75 for Lumentum (259 jobs, 243 found
      // by 21 search words before its time ran out, 2026-12-26). The cap goes back if the search words have to run after all.
      termCap = MAX_OFFSET; MAX_OFFSET = Math.max(MAX_OFFSET, opts.sharedAreas ? 1000 : 0);
      wholeBoardFirst = { board_total: boardTotal, terms_replaced: terms.length, read_whole: null, fell_back: false };
      fallbackTerms = terms;
      terms = [''];
      ledger = newTermLedger(terms, { termTracks: opts.termTracks ?? {}, budgetMs: DEADLINE_MS, budgetSource: budget_source });
    }

    for (const [termIndex, term] of terms.entries()) {
      if (employerElapsedMs(Date.now(), startedAt, laneWait.ms) > DEADLINE_MS) {
        abandoned = `employer budget of ${Math.round(DEADLINE_MS / 1000)}s exhausted`;
        truncated = true;
        ledger.cut(terms.slice(termIndex), 'employer budget');
        break;
      }
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        abandoned = `${consecutiveFailures} search terms failed back to back, the board is not answering`;
        truncated = true;
        ledger.cut(terms.slice(termIndex), 'consecutive failures');
        break;
      }
      ledger.start(term);
      let firstTotal = null;         // the server's total for this term: the first page says it, later pages say 0
      const termPaths = new Set();   // this term's own paths, to see a repeated page (below)
      for (let offset = 0; offset < MAX_OFFSET; offset += 20) {
        // One term that pages the whole board gets the same time share as the vocabulary it replaced, checked per page (review 2026-12-25:
        // checked per term only, a refused cluster's 45 s lane share would not bound it).
        if (fallbackTerms && offset > 0 && employerElapsedMs(Date.now(), startedAt, laneWait.ms) > DEADLINE_MS) {
          abandoned = `employer budget of ${Math.round(DEADLINE_MS / 1000)}s exhausted during the whole-board read`;
          truncated = true; cappedTerms.push(term); ledger.end('employer_budget');
          break;
        }
        const r = await req(url, {
          method: 'POST',
          body: { appliedFacets, limit: 20, offset, searchText: term },
          headers: { accept: 'application/json' },
          waitSink: laneWait,
        });
        if (!r.ok) {
          if (!firstError) firstError = r;
          // Any failure means THIS search term was not read to the end, which is data
          // loss regardless of where it happened. The old condition (`offset > 0 ||
          // out.length`) made the flag depend on term ORDER: the same failure reported
          // clean when the failing term ran first and truncated when it ran last.
          truncated = true;
          failedTerms.push(term);
          consecutiveFailures++;
          ledger.end('request_failed');
          break;
        }
        consecutiveFailures = 0;
        /**
         * Workday hands us its facet catalogue in the same response as the postings, so the
         * per-tenant parameter name can be READ rather than guessed. UNIONED ACROSS TERMS, and
         * that word is the whole correction.
         *
         * This kept the FIRST page's catalogue only, on the reasoning that it is identical on
         * every page. That is true across the pages of ONE search term and false across terms:
         * Workday scopes the facet catalogue to the current RESULT SET, so each term returns only
         * the location values present in its own results.
         *
         * The cost was measured on 2026-08-19, which is the only reason it is not still here.
         * Ten facets were promoted from a term-scoped catalogue and NVIDIA's named exactly one
         * value, "US, CA, Santa Clara", because that is what the first search term happened to
         * surface. Scoping NVIDIA to it took its in-box count from 478 to 219: a facet that
         * worked perfectly, returned clean in-box rows, and lost 259 roles. HPE went 66 to 39 the
         * same way. Meanwhile cisco, whose catalogue happened to carry two values, gained 47.
         *
         * Unioning is what makes the proposal a statement about the BOARD rather than about the
         * first phrase we guessed.
         */
        if (r.data?.facets) facetPayloads.push(r.data.facets);
        /**
         * The employer's OWN count for this query, which has been in every response we have
         * ever made to Workday and was never read.
         *
         * This is the denominator the census could not otherwise have for a search-based board.
         * `total` on an unscoped, empty-searchText query is the whole board; on a term query it
         * is that term's result count, which is what tells us a term is deeper than the cap
         * rather than merely full at it. Recorded per query so "13 terms still full at the cap"
         * can become "these 13 terms want 4,812 rows and we read 2,600 of them".
         *
         * Workday caps the reported total at 2000 per query and silently wraps pagination past
         * it, so a total of exactly 2000 is a censored number and is flagged rather than
         * believed.
         */
        // The first page only (2026-12-26): later pages repeat the number or say 0, so a job list of 11 pages counted as 11 questions wanting
        // 2,321 jobs (Cisco, 211), and no board of more than 20 jobs could ever be compared with its own count.
        if (offset === 0 && Number.isFinite(r.data?.total)) {
          const t = firstTotal = Number(r.data.total);
          totalsByTerm.push({ term, total: t, capped_report: t === 2000 });
          if (!term && boardTotal === null) boardTotal = t;
        }
        const page = r.data?.jobPostings ?? [];
        const seenBefore = seen.size;
        for (const j of page) {
          const path = j.externalPath;
          if (!path || seen.has(path)) continue;
          seen.add(path);
          out.push(job(c, {
            ats_id: workdayReqId(j.bulletFields, path) || path,
            title: j.title,
            location_raw: [j.locationsText].filter(Boolean),
            ...postedFields(j.postedOn, nowMs),
            apply_url: `https://${c.host}/${c.site}${path}`,
            _enrich: path,
          }));
        }
        // After the loop so `seen` has grown: rows no earlier page or term had contributed.
        ledger.page(page.length, seen.size - seenBefore);
        if (page.length < 20) break;
        // A FULL page that holds nothing new for THIS term is Workday repeating the last page: when a result set is an exact multiple of
        // 20, the next offset returns the same postings again (measured 2026-12-24 on salesforce.wd12, offsets 0, 20 and 40 each returned the
        // same 20 with total 20). The term is complete. Before this the reader paged on to the cap, sent about 17 requests that returned
        // nothing new, and reported the employer partial (feed run 51629748902: salesforce 20 of 20, analogdevices 60 of 60).
        const newToTerm = page.filter(j => j.externalPath && !termPaths.has(j.externalPath)).length;
        for (const j of page) if (j.externalPath) termPaths.add(j.externalPath);
        if (newToTerm === 0) {
          // Complete only when the server's own total for this term says so; a repeat while the total is still larger (a board that shifted,
          // an unstable order) is a cut, and a cut never authorises closing what was not seen (second review 2026-12-24).
          const termTotal = firstTotal ?? Number(r.data?.total);
          if (Number.isFinite(termTotal) && termTotal > 0 && offset + 20 < termTotal) { truncated = true; cappedTerms.push(term); ledger.end('repeated_page_short_of_total'); }
          else ledger.end('repeated_page');
          break;
        }
        // A full page at the offset cap means there is more we are choosing not to read.
        if (offset + 20 >= MAX_OFFSET) { truncated = true; cappedTerms.push(term); ledger.end('offset_cap'); }
      }
      if (fallbackTerms && termIndex === 0) {
        wholeBoardFirst.read_whole = !failedTerms.includes('') && !cappedTerms.includes('') && seen.size >= boardTotal;
        if (!wholeBoardFirst.read_whole) {
          // The iteration picks up the appended terms; the ledger's plan grows by the same list, so planned = queried + unreached holds.
          wholeBoardFirst.fell_back = true;
          MAX_OFFSET = termCap;
          terms.push(...fallbackTerms);
          ledger.extend(fallbackTerms);
          consecutiveFailures = 0;
        }
      }
    }

    // Every search term failed and we have nothing, that is a real feed failure.
    const term_accounting = ledger.summary({ distinct: seen.size });
    if (!out.length && firstError) return { ...firstError, term_accounting };
    /**
     * When this tenant has NO facet configured, report the one its own response offers.
     *
     * This is the whole point of the discovery: nine Workday employers truncate today and not
     * one of them has a location facet set, so the fix has been sitting unread in every
     * response we have ever fetched from them. Surfacing it into health.json turns "adobe is
     * truncated, raise the cap" into "adobe's tenant calls it `locationHierarchy1` and these
     * are the ids for her cities".
     *
     * A PROPOSAL, never an application. Applying a discovered facet in the same run would be
     * exactly the silent-configuration risk locationFilterHeld exists to catch, and nothing
     * enters the registry without probe evidence.
     */
    const facetPayload = mergeFacetCatalogues(facetPayloads);
    const rawProposal = facetPayload
      ? discoverWorkdayLocationFacet(facetPayload, { classifyLocation, VERDICT })
      : null;
    /**
     * A CONFIGURED facet goes stale silently, and nothing was watching for it.
     *
     * `locationFilterHeld` catches a facet the tenant IGNORED. It cannot catch a facet that
     * works and is out of date, which is the failure that took hpe from 66 in-box roles to 39,
     * and a scoped run could not even see the problem because the catalogue in a scoped response
     * is itself scoped. So the board census runs on a scoped read too (it sends no facets, by
     * definition) and its full catalogue is diffed against what the registry configured. A new
     * in-box facet value the registry has never heard of is reported as drift, by descriptor, so
     * the fix is a copy rather than a rediscovery.
     */
    const configuredIds = new Set(facets ? appliedFacets[facets.param] : []);
    const drift = facets && rawProposal?.param === facets.param
      ? (rawProposal.matched ?? []).filter(m => !configuredIds.has(m.id))
      : [];
    /**
     * Say WHERE the catalogue came from, on the proposal itself.
     *
     * A proposal read from an unfiltered board census describes the board; one unioned from
     * search-term catalogues describes the terms. Those two want different decisions from
     * whoever promotes them into the registry, and until now they were indistinguishable, which
     * is how a term-scoped value set was promoted onto hpe and lost roles.
     */
    const facetProposal = rawProposal
      ? {
        ...rawProposal,
        catalogue_from_board_census: censusOk,
        // Three states, not two: read from the census, read from an unfiltered search term
        // (equivalent, and the reason the census was skipped), or genuinely term-scoped.
        catalogue_source: censusOk ? 'board_census'
          : (censusUnneeded ? 'empty_search_term_unfiltered' : 'search_terms_only'),
        ...(censusOk || censusUnneeded ? {} : {
          catalogue_caveat: 'this catalogue was unioned from SEARCH-TERM responses only; the '
            + 'unfiltered board census was attempted and did not answer, so the value set may be '
            + 'a statement about the terms rather than about the board. Do not promote a '
            + 'city-granular value set from it without a widening enclosing value.',
        }),
      }
      : null;
    /**
     * The completeness arithmetic for a search-based board, stated rather than inferred.
     *
     * `demand` is the sum of what the employer said each query holds; `read` is what we kept
     * after de-duplicating across terms, so the two are not directly subtractable (terms
     * overlap heavily). What IS decisive is `unread_deepest`: the rows a query reported and we
     * stopped short of, summed per term. That number is the vocabulary-and-cap loss in the
     * employer's own units, and it is the first time this pipeline could quote one.
     */
    // A term that "still returns full pages at the offset cap" on a board we have read whole is a paging artefact, not a loss:
    // Procept's board is 40 and 40 were read, yet two terms paged past its end and marked it partial (2026-12-13). Judged by the board's
    // own total: unscoped read, no failed or abandoned term, and as many distinct rows as the board reports.
    const wholeByTotal = truncated && !facets && !failedTerms.length && !abandoned && !cappedTerms.includes('')
      && Number.isFinite(boardTotal) && boardTotal > 0 && boardTotal !== 2000 && out.length >= boardTotal;
    if (wholeByTotal) truncated = false;
    const demand = totalsByTerm.reduce((n, t) => n + t.total, 0);
    const censoredTotals = totalsByTerm.filter(t => t.capped_report).map(t => t.term || '(whole board)');
    const unreadDeepest = totalsByTerm
      .filter(t => t.total > MAX_OFFSET)
      .reduce((n, t) => n + (t.total - MAX_OFFSET), 0);
    return {
      ok: true, jobs: out, truncated, terms: terms.length, term_accounting,
      ...(opts.sharedAreas ? { facet_catalogue: wholeCatalogue ?? (censusUnneeded ? facetPayloads[0] ?? null : null), ...(facets ? { area_widened: areaWidened } : {}) } : {}),
      board_reported: {
        board_total: boardTotal,
        ...(wholeByTotal ? { complete_by_board_total: true } : {}),
        queries: totalsByTerm.length,
        demand,
        read: out.length,
        unread_past_cap: unreadDeepest,
        cap: MAX_OFFSET,
        board_total_from: boardTotal === null ? null : (censusOk ? 'board_census' : 'empty_search_term'),
        /**
         * WHICH BOARD the total describes, because on a scoped read it is not the same
         * board the sibling numbers describe.
         *
         * The board census is one UNFILTERED query by construction (that is what makes it
         * a statement about the board), so on a location-scoped tenant `board_total` is
         * the GLOBAL board while `demand` and `read` are the scoped read. hpe reports
         * 1060 against 127/127, and read as one scope that says "we are reading 12% of
         * the board" when it is in fact reading all of the part she can commute to.
         *
         * Not corrected to a scoped number, because the global total is the more useful
         * fact: it is what says how much a scope is buying. Labelled instead, so nothing
         * downstream can quietly divide one by the other.
         *
         * Checked while fixing this: `truncationReason` does NOT use boardTotal for its
         * cap recommendation. It uses each capped TERM's own total, deliberately and with
         * its own comment saying why. Do not "simplify" it into using this field.
         */
        board_total_scope: boardTotal === null ? null : (facets ? 'whole_board_while_read_is_scoped' : 'whole_board'),
        ...(wholeBoardFirst ? { whole_board_first: wholeBoardFirst } : {}),
        ...(censoredTotals.length ? { censored_at_2000: censoredTotals } : {}),
      },
      ...(!facets && facetProposal?.param ? { location_facet_available: facetProposal } : {}),
      ...(!facets && facetProposal && !facetProposal.param ? { location_facet_none: facetProposal.groups_seen } : {}),
      ...(drift.length ? {
        location_facet_drift: {
          param: facets.param,
          new_values: drift.map(m => ({ id: m.id, descriptor: m.descriptor, count: m.count ?? null })),
          why: 'the board census offers in-box facet values this registry row does not send, so '
            + 'the scoped read is NARROWER than the candidate\'s board. Add these ids to location_facets. This '
            + 'is the failure locationFilterHeld cannot see: the facet works, it is merely stale.',
        },
      } : {}),
      ...(truncated ? {
        truncated_reason: [facets && opts.sharedAreas && !areaWidened ? "the employer's filter list did not answer, so offices in the area we have not written down were not asked for" : null, abandoned, truncationReason({
          cappedTerms, failedTerms, cap: MAX_OFFSET, boardTotal, read: out.length,
          termTotals: totalsByTerm,
        })].filter(Boolean).join('; ') || 'partial read, cause not recorded',
      } : {}),
    };
  },
  async enrich(c, j) {
    if (!j._enrich) return null;
    // The job PAGE first (docs/36 5.3): it answered 200 where the search interface refused, carries the whole description, and is a
    // separate surface in the scheduler. The detail endpoint stays as the fallback for a page without markup.
    // In the shared-only refill the page was already tried this run and the employer's own page host is not asked again.
    const page = sharedOnly ? null : await workday._enrichFromPage(c, j);
    if (page) return page;
    return workday._detail(c, j);
  },
  async _detail(c, j) {
    const r = await req(`https://${c.host}/wday/cxs/${c.tenant}/${c.site}${j._enrich}`);
    // Workday is 28 of the registry's employers, so this is the largest single instance of the
    // bug class: a 403 or a 500 on one requisition's detail endpoint was recorded as a posting
    // with no description, and the role sank below the review bar with nothing saying why.
    if (!r.ok) throw enrichFailure('workday', r);
    const info = r.data?.jobPostingInfo ?? {};
    // The list endpoint says "2 locations"; the detail endpoint names them. Without
    // this, a Fort Collins and a London req both arrive as unresolvable and score
    // ABOVE the confirmed in-box roles, which is worse than not finding them at all.
    const locations = [info.location, ...(info.additionalLocations ?? [])].filter(Boolean);
    return { text: htmlToText(info.jobDescription), locations, places_complete: true };
  },
};

/**
 * The requisition id out of Workday's `bulletFields`, by RECOGNITION rather than by position.
 *
 * `bulletFields` is a DISPLAY array, not an identifier field. This read slot 0 and trusted it,
 * and Intel proved what that costs: six different requisitions came back with `bulletFields[0]`
 * set to the literal string "Spotlight Job", a badge, so all six were minted with the same key
 * `intel:Spotlight Job`.
 *
 * The damage is not a miscount in the census, which is where it was noticed. `seen.json` is keyed
 * by that same jobKey, so six requisitions shared one ledger entry: first_seen, closed detection
 * and repost matching were all wrong for them, last-writer-wins. And because the curated view
 * dedupes by key, FIVE OF THE SIX WERE INVISIBLE TO HER, silently, with no stage reporting a
 * drop, which is the failure shape this whole campaign is about.
 *
 * A requisition id has digits and no spaces; a badge is prose. So: the first bullet field that
 * looks like an id, and no id at all rather than a wrong one, because the caller falls back to
 * `externalPath`, which Workday guarantees is unique per requisition.
 *
 * Two fields may both look like an id: a department code or a store code beside the number ('14622' and 'REQ_245072'; 'USA.TX.Austin.Store.00527' and 'JR116562').
 * The one that is also in the job's own address is the number (2027-01-01: 2,300 jobs of Rochester Regional Health and Driven Brands shared such a code and were lost;
 * over 12,298 stored lists this changes three boards). With neither in the address the first stands, as before, so no other key moves.
 */
export function workdayReqId(bulletFields, address = null) {
  // Digits, no whitespace, and long enough not to be a "1" from a display counter.
  const ids = (bulletFields ?? []).map(f => String(f ?? '').trim()).filter(v => v.length >= 4 && v.length <= 40 && /\d/.test(v) && !/\s/.test(v));
  if (ids.length < 2 || !address) return ids[0] ?? null;
  const tail = String(address).split('/').pop().toLowerCase();
  return ids.find(v => tail.includes(v.toLowerCase())) ?? ids[0];
}

/** Workday emits "Posted 3 Days Ago" / "Posted Today" rather than a date. */
/**
 * The two fields every adapter sets together, so they cannot be set apart.
 *
 * Returning a pair rather than a date is deliberate. `posted_at` and `posted_at_precision`
 * describe one fact, and a caller that could set the first without the second would
 * reintroduce the defect this replaced: a censored value flowing on as a precise one.
 *
 * The clock is passed in. The function this replaces read `Date.now()` internally, which made
 * a run non-reproducible across a midnight boundary in the one field whose whole job is to say
 * how old something is.
 */
export function postedFields(raw, nowMs) {
  const p = parsePostedAt(raw, nowMs);
  return p ? { posted_at: p.at, posted_at_precision: p.precision } : { posted_at: null, posted_at_precision: null };
}

// ─────────────────────────────────────────────────────────────────── Eightfold
//
// Netflix and a number of large employers moved to Eightfold.
// registry entry: { ats: "eightfold", host: "explore.jobs.netflix.net", domain: "netflix.com" }
//
// ## Eightfold serves TWO routes, and we knew only the fallback
//
// `/api/pcsx/search` is the PRIMARY. `/api/apply/v2/jobs` is what a tenant with PCSX disabled
// falls back to. The reference implementation switches between them on the strings
// "pcsx is not enabled" and "not authorized for pcsx", and that is the tell: those strings are
// the PRIMARY route's error, and we were reading them off the FALLBACK.
//
// Measured on our own runner, 2026-08-18:
//
// | Tenant | `/api/apply/v2/jobs` said |
// |---|---|
// | `apply.careers.microsoft.com` | 403, `{"message": "Not authorized for PCSX"}` |
// | `nutanix.eightfold.ai` | 404, an HTML document |
// | `app.eightfold.ai` | 403 |
//
// Three tenants dark on a route that was never the primary one. So the adapter now tries pcsx
// first and falls back, rather than trying one route and calling the employer unreachable.
//
// The strategic half is larger than the fix. `query=""` walks a whole board by `start`, with
// `data.count` as the true total, and there is no per-search-term offset cap because there are
// no search terms. That DISSOLVES the truncation class for any employer with an Eightfold
// tenant rather than raising a limit against it, which is what section 4.7 means by "a better
// method, not a bigger cap".

/**
 * Is this response the PRIMARY route telling us it is switched off for this tenant?
 *
 * Matched on the message rather than on the status, because the same message arrives as 403 on
 * one tenant and 404 on another, and a status test would send us to the fallback for every
 * transient 403 including a rate limit. The strings are the reference implementation's own.
 */
export function isPcsxUnavailable(r) {
  const body = `${r?.raw ?? ''} ${JSON.stringify(r?.data ?? '')}`.toLowerCase();
  return /pcsx is not enabled|not authorized for pcsx/.test(body);
}

/** Pages of one Eightfold board asked again because they repeated a posting: rounds, and requests over all of them. */
export const REFILL_ROUNDS = 3;
export const REFILL_MAX_PAGES = 40;
/**
 * EMPLOYERS ON EIGHTFOLD'S SERVERS TAKE TURNS (2026-12-28). The vendor counts requests by address, whatever the employer: on feed run 52204134560 the remote
 * job read 488 of Lam Research's job pages in 90 s beside Netflix, Micron and Qualcomm, and all four were refused (Netflix 220 of 450, Micron 20 of 3,056,
 * Qualcomm 0). They are one lane now: one employer at a time, the boards first and the page-by-page readers (`page_vendor` in the registry) after them.
 */
export const onEightfold = c => c?.ats === 'eightfold' || c?.page_vendor === 'eightfold';
export const eightfoldLane = list => [...list.filter(c => c.ats === 'eightfold'), ...list.filter(c => c.ats !== 'eightfold' && onEightfold(c))];
/** After an employer of the lane was refused, the next one is asked only after this rest. */
export const EIGHTFOLD_REST_MS = 120_000;
/**
 * Was this employer refused, even if it was read to the end? A 429 is written "rate limited", never "HTTP 429", so the rest was skipped on feed run 52295013595:
 * Micron was asked in the same second Microsoft gave up, and Qualcomm right after Micron's 300 pages.
 */
export const eightfoldRefused = r => Boolean(r) && ((r.rate_limit_retries ?? 0) > 0
  || (r.ok ? Boolean(r.truncated) && /HTTP (403|429)|rate limited|kept refusing/.test(r.truncated_reason ?? '') : [403, 429].includes(r.status)));
/**
 * THE PACE FOLLOWS THE SERVER (2026-12-28). Each refusal makes every later page of that walk wait half as long again (from 2 s at least, 10 s at most), and one
 * try is one request: a refused page used to send three within 3 s, four times over. Run 52295013595: Qualcomm answered again after each of eight 30 s
 * rests and Microsoft after two, and both were given up because the waits were added up over the whole walk. They now count from the last ten good pages.
 */
export const EIGHTFOLD_PACE = { whole_board_ms: 2500, after_refusal_min_ms: 2000, factor: 1.5, max_ms: 10_000, good_pages: 10 };
export const slowerPace = ms => Math.min(EIGHTFOLD_PACE.max_ms, Math.max(EIGHTFOLD_PACE.after_refusal_min_ms, Math.round(ms * EIGHTFOLD_PACE.factor)));
/** Read the lane in order. `read` answers `ms: 0` for a board taken from another job, which asked nobody and so needs no rest. */
export async function readEightfoldLane(list, read, { sleep = ms => new Promise(res => setTimeout(res, ms)), endsAt = null, now = Date.now } = {}) {
  const out = new Map();
  let rest = false;
  for (const c of eightfoldLane(list)) {
    if (rest && (endsAt === null || now() + EIGHTFOLD_REST_MS < endsAt)) await sleep(EIGHTFOLD_REST_MS);
    const r = await read(c);
    out.set(c.id, r);
    rest = eightfoldRefused(r);
  }
  return out;
}

/** One position of an Eightfold board as a row: the same fields in a search page and in a job's own answer (which also carries the text). */
function eightfoldRow(c, j) {
  return job(c, {
    ats_id: j.id,
    title: j.name,
    location_raw: [j.location, ...(j.locations ?? [])].filter(Boolean),
    department: j.department ?? null,
    // `t_create` on the older route; `postedTs` on this one, where every Microsoft and NVIDIA row had no date until 2026-12-29.
    posted_at: (j.t_create ?? j.postedTs) ? new Date((j.t_create ?? j.postedTs) * 1000).toISOString() : null,
    apply_url: j.canonicalPositionUrl || `https://${c.host}/careers/job/${j.id}`,
    description: htmlToText(j.job_description ?? j.jobDescription),
    // Kept even though the list row rarely carries it, in case a tenant IS one of the
    // exceptions: `needsText` in enrichJob only re-fetches when description ends up short,
    // so a tenant that genuinely does inline the description pays no extra request.
    _enrich: j.atsJobId ?? j.id,
    /**
     * Eightfold's OWN position id, kept separately from the ATS one.
     *
     * These are two different id spaces and the detail route takes exactly one of them.
     * Captured from paypal.eightfold.ai on 2026-08-26 with a real browser:
     *
     *   list row      { "id": 274908584012, "displayJobId": "R0129156", ... }
     *   detail call   GET /api/pcsx/position_details?position_id=274908584012&domain=paypal.com&hl=en
     *
     * `R0129156` is PayPal's own requisition number and lands in `atsJobId`. Sending it as
     * `position_id` is what produced 422 on every PayPal detail fetch and 404 on every
     * Microsoft one, across three rounds of URL guessing that never touched the real
     * defect: the URL was right from the second attempt and the ID was wrong the whole
     * time. app.eightfold.ai hid it, because on that tenant id and displayJobId are the
     * same number, which is why it looked like a 2-of-4 problem rather than an id-space one.
     */
    _position_id: j.id ?? null,
    // The employer's own "where is this worked" field: onsite, hybrid, remote_local (observed 2026-12-28 at Microsoft, PayPal, Micron, NVIDIA and Netflix).
    _remote_option: /^remote/i.test(String(j.workLocationOption ?? j.work_location_option ?? '')),
});
}

const eightfold = {
  /**
   * FALSE, and it cost real roles. Measured 2026-08-25 on THREE independently probed tenants
   * (paypal, microsoft, and eightfold's own app.eightfold.ai board), all on the pcsx route: the
   * list row never carries `job_description` at all. `data/probes/latest.json`'s
   * `description_gap` reports the identical 15-key row shape for all three, with the identical
   * verdict `body_absent_from_list_payload`. This flag used to short-circuit `enrichJob` before
   * it ever looked at whether a description was actually present, so every eightfold role has
   * been scored on an empty body forever: `pts: 0` for the body component, up to 25 of the
   * scorer's 136 raw points, silently. Two the coach-verified-live PayPal "Sr Product Manager"
   * postings were caught by this: they title-match, land in box, and score 33, five points under
   * the review bar of 41, entirely because of the missing body score, and product-management is
   * not one of the rescue-band tracks, so nothing downstream catches the loss either.
   */
  completeDescriptions: false,
  /**
   * Netflix is the case that made this necessary, and it is the cleanest illustration of
   * the whole coverage problem. The board reports 496 postings; we read the 100 most
   * recent, sorted by timestamp, with no location or query filter. Those 100 are
   * overwhelmingly engineering, so the title prefilter killed all of them and the pipeline
   * published **zero roles from the best tier-1 employer inside her commute box**.
   *
   * Nothing was broken. We were reading the wrong 100 postings.
   *
   * Eightfold accepts `location` (with `radius`) and `query`, so the registry can name the
   * sites that matter and we page a small, relevant board to the end instead of skimming a
   * large irrelevant one. Unscoped behaviour is unchanged for employers with no `locations`.
   *
   * THE REMOTE LIST ASKS FOR THE WHOLE BOARD (`opts.wholeBoard`, 2026-12-28). The sites in a registry row are the office search's; a remote seat is
   * listed under its own place, so the remote list asked Micron for 110 of 3,057 jobs, Qualcomm for 201 of 2,230 and Netflix for 163 of 450, and said it
   * had read them in full. The board's own total is now carried (`board_reported`), so a short read cannot call itself whole.
   * `whole_read` (the shared feed's Bay Area job only): a board read whole and unscoped is handed to the remote job (lib/shared-reads.mjs). These hosts are one
   * vendor's: on run 52163632670 the remote job asked NVIDIA's board again and every Eightfold employer after it was refused.
   */
  async list(c, opts = {}) {
    // A seat the employer marks remote only in its own field (workLocationOption) says so for the remote list; the office searches read places as before.
    const saysRemote = j => (j._remote_option && !remoteSeatScope(j.location_raw) ? { ...j, location_raw: [...j.location_raw, 'Remote'] } : { ...j });
    // The shared read takes the whole board from the employer's own file of job addresses (lib/address-file.mjs); a board without one is searched, as below.
    const f = opts.addressFile ? await eightfold._listByFile(c, opts) : null;
    if (f) {
      if (f.eightfold_route) c.eightfold_route = f.eightfold_route;
      const route = c.eightfold_route ?? null, { board_reported } = f;
      // Descriptions of seats elsewhere are not carried to the remote job: they are most of the file and it would drop them.
      const forRemote = j => { const x = saysRemote(j); return remoteSeatScope(x.location_raw) ? x : { ...x, description: '' }; };
      return { ...f, jobs: opts.wholeBoard ? f.jobs.map(saysRemote) : f.jobs, ...(opts.sharedAreas ? (f.truncated ? {} : { whole_read: { route, board_reported, jobs: f.jobs.map(forRemote) } }) : { board_memory: undefined }) };
    }
    const scoped = Boolean(c.locations?.length) && !opts.wholeBoard;
    const locations = scoped ? c.locations : [null];
    const totals = [];
    const out = [];
    const seen = new Set();
    let truncated = false;
    const reasons = [];
    let route = null;
    let rateLimitRetries = 0;
    let rateLimitWaitMs = 0;
    let refill = null;   // the pages asked again because they repeated a posting, over every location
    let refusal = null;  // the first refusal, in the server's own words, and the pace the walk ended at
    for (const loc of locations) {
      const r = await eightfold._listOne(c, opts, loc);
      route ??= r.eightfold_route ?? null;
      totals.push(r.board_total ?? null);
      if (r.refill) for (const k of Object.keys(r.refill)) refill = { ...refill, [k]: (refill?.[k] ?? 0) + r.refill[k] };
      rateLimitRetries += r.rate_limit_retries ?? 0;
      rateLimitWaitMs += r.rate_limit_wait_ms ?? 0;
      if (r.first_refusal) refusal = { ...(refusal ?? r.first_refusal), pace_ms: r.first_refusal.pace_ms };
      if (!r.ok) {
        // One dead location should not blank an employer that answered for the others.
        if (!out.length && locations.length === 1) return r;
        truncated = true;
        reasons.push(`location "${loc ?? 'all'}" failed (${r.error ?? `HTTP ${r.status}`}), retry`);
        continue;
      }
      for (const j of r.jobs) {
        if (seen.has(j.ats_id)) continue;   // a req listed at two in-box sites is one req
        seen.add(j.ats_id);
        out.push(j);
      }
      if (r.truncated) { truncated = true; if (r.truncated_reason) reasons.push(r.truncated_reason); }
    }
    // Persisted onto the SAME company object enrich() will be called with later in this run
    // (scout.mjs builds its enrich-stage lookup from the identical `feedCompanies` array), so
    // the detail fetch can pick the right URL generation without re-discovering it per role.
    // Eightfold ships two non-interchangeable API generations and a tenant supports exactly
    // one; this is how enrich() below knows which one without a wasted request.
    if (route) c.eightfold_route = route;
    const board_reported = totals.length === 1 && totals[0] != null ? { queries: 1, demand: totals[0], read: Math.min(out.length, totals[0]), ...(scoped ? {} : { board_total: totals[0], board_total_scope: 'whole_board' }) } : null;
    return {
      ok: true, jobs: opts.wholeBoard ? out.map(saysRemote) : out, truncated, rate_limit_retries: rateLimitRetries, rate_limit_wait_ms: rateLimitWaitMs,
      location_scoped: scoped, ...(board_reported ? { board_reported } : {}), ...(refill ? { refill } : {}), ...(refusal ? { first_refusal: refusal } : {}),
      ...(opts.sharedAreas && !scoped && !truncated ? { whole_read: { route, board_reported, jobs: out.map(saysRemote) } } : {}),
      // WHICH route answered, carried up so coverage and the probe can say it. An employer
      // read on the fallback is a different fact from one read on the primary, and the
      // difference is what turned three "unreachable" employers into a routing question.
      ...(route ? { eightfold_route: route } : {}),
      ...(truncated ? { truncated_reason: reasons.join('; ') || 'partial read, cause not recorded' } : {}),
    };
  },

  /** Read the board from its address file: the search and the job pages as `listByAddressFile` asks for them. Null when the employer has no such file. */
  async _listByFile(c, opts) {
    const fetchText = makeFetchText();
    const memory = opts.boardMemory?.get(c.id) ?? null;
    if (memory?.route) c.eightfold_route ??= memory.route;
    return listByAddressFile(c, { memory, deadlineAt: opts.deadlineAt ?? null, preferred: opts.placeInBox ?? (() => true), slower: slowerPace }, {
      fetchText, allowed: async u => !(await robotsDeclined(u, { fetchText })), now: () => Date.now(), wait: ms => new Promise(res => setTimeout(res, ms)),
      fromMemory: m => job(c, { ats_id: m.ats_id, title: m.title, location_raw: m.location_raw, department: m.department, posted_at: m.posted_at, apply_url: m.apply_url, _enrich: m.handle, _position_id: m.position ?? m.ats_id, _remote_option: Boolean(m.remote) }),
      walk: async onPage => {
        const r = await eightfold._listOne(c, { ...opts, onPage, oneTry: true, wholeBoard: true, pagePauseMs: c.retry_pause_ms ?? 1000 }, null);
        if (r.eightfold_route && r.ok) c.eightfold_route = r.eightfold_route;   // the job pages below follow the search's route
        return { ...r, route: r.ok ? r.eightfold_route : null, refused: Boolean(r.first_refusal) };
      },
      page: async id => {
        const r = await eightfold._detail(c, id, id, { noRetry429: true });   // the reader does the waiting
        if (!r.ok) return r;
        const d = eightfoldDetail(r);
        return d.name ? { ok: true, status: 200, job: eightfoldRow(c, { ...d, id: d.id ?? id }) } : { ok: false, status: 0, error: 'the job page named no job' };
      },
    });
  },

  async _listOne(c, opts = {}, location = null) {
    const out = [];
    let truncated = false;
    let reason = null;
    let walkRetries = 0;
    let walkWaitMs = 0;
    let waitedSinceGood = 0;   // waits since the last run of good pages: what the wait budget is about
    let goodPages = 0, pagesRead = 0, stoppedByCaller = false;
    let firstRefusal = null;
    // An employer that has rate-limited us is asked more slowly on every page, and the remote list's walk of a whole board asks slowly from the start:
    // these hosts are one vendor's and count requests by address (Qualcomm refused a second request from an address that had just asked four others).
    let pagePause = opts.pagePauseMs ?? c.page_pause_ms ?? (opts.wholeBoard ? EIGHTFOLD_PACE.whole_board_ms : 0);
    const noteRefusal = r => {
      if (r.ok || ![403, 429].includes(r.status)) return;
      goodPages = 0;
      pagePause = c.retry_pause_ms != null ? pagePause : slowerPace(pagePause);   // a registry (or test) clock of its own is kept
      firstRefusal ??= { after_pages: pagesRead, status: r.status, ...(r.retry_after_sec != null ? { retry_after_sec: r.retry_after_sec } : {}), ...(r.refusal ?? {}) };
    };
    const refusalFields = () => (firstRefusal ? { first_refusal: { ...firstRefusal, pace_ms: pagePause } } : {});
    const CAP = Math.max(c.max_offset ?? 1000, opts.wholeBoard ? 5000 : 0);
    let boardTotal = null;
    const PAGE = 50;
    const locParams = location
      ? `&location=${encodeURIComponent(location)}&radius=${c.radius_miles ?? 25}`
      : '';
    // `start` advances by what the server ACTUALLY returned, never by what we asked for.
    //
    // Measured on the 2026-08-15 live run. With the new location filter the Netflix board is
    // 117 postings, and the endpoint served 30 for `num=50`. Advancing by the requested 50
    // would have skipped records 30-49 outright and then found nothing at offset 50, so the
    // adapter reported "117 reported, stopped after 30", a partial read caused entirely by
    // our own arithmetic rather than by the board.
    //
    // A server is free to return fewer rows than requested for any reason. Treating the
    // request size as the stride silently drops the difference on every such page, which is
    // exactly the class of loss that looks like a quiet employer.
    /**
     * The route this tenant answers on, decided ONCE on the first request and then reused.
     *
     * Re-deciding per page would let a mid-walk 403 silently switch routes and paginate two
     * different result sets into one list, which is worse than failing.
     */
    let route = c.eightfold_route ?? null;
    /**
     * An absent filter is sent as an ABSENT parameter, never as an empty one.
     *
     * The reference request shape writes `&query=&location=`, and empty is the same as absent
     * to a filter, so this is a free choice. It is made this way because an empty string is a
     * value a tenant is free to interpret, and because the suite's existing guard, that an
     * unscoped read sends no `location=` at all, is a guard worth keeping literal: the failure
     * it protects against is a location filter arriving by accident and silently narrowing a
     * board to nothing.
     *
     * NO SEARCH TERMS is the point of the pcsx route. `query` empty walks the whole board by
     * `start` with `data.count` as the true total, so there is no per-term offset cap and no
     * vocabulary blind spot: a role whose title nobody thought of is still read.
     */
    const urlFor = (which, start) => {
      if (which !== 'pcsx') {
        return `https://${c.host}/api/apply/v2/jobs?domain=${encodeURIComponent(c.domain)}`
          + `&start=${start}&num=${PAGE}&exclude_pid=&sort_by=timestamp${locParams}`;
      }
      let u = `https://${c.host}/api/pcsx/search?domain=${encodeURIComponent(c.domain)}`;
      if (c.query) u += `&query=${encodeURIComponent(c.query)}`;
      if (location) u += `&location=${encodeURIComponent(location)}&radius=${c.radius_miles ?? 25}`;
      return `${u}&start=${start}&num=${PAGE}&sort_by=timestamp`;
    };

    /**
     * One request, with the "PCSX is switched off here" message turned into a FAILURE.
     *
     * A tenant is free to answer HTTP 200 with an error body, and some do, so the route
     * decision is made on the message and never on the status. Without this a 200-with-error
     * reads as a successful page of zero postings, the walk stops, and the adapter reports
     * `ok: true` with an empty board: a silent zero wearing a success message, which is the
     * exact failure class this repo keeps having to hunt down.
     */
    const attempt = async (which, start) => {
      const rr = await req(urlFor(which, start), { noRetry429: true });   // one try is one request; the walk below does the waiting
      if (!isPcsxUnavailable(rr)) return rr;
      return {
        ...rr, ok: false, status: rr.status || 200, pcsx_unavailable: true,
        error: `PCSX is not enabled on this tenant (HTTP ${rr.status || 200})`,
      };
    };

    // Which page each posting was first seen on, and the pages that repeated one (see REPEATED POSTINGS below).
    const firstSeenAt = new Map();
    const again = new Set();
    const rowOf = j => eightfoldRow(c, j);

    for (let start = 0; start < CAP;) {
      // Out of the run's time: what was read is kept and said to be part of the board, never a failure of the employer.
      if (start > 0 && opts.deadlineAt && Date.now() + pagePause > opts.deadlineAt) {
        truncated = true; reason = `the run's time ended at offset ${start} after ${out.length} postings, retry`;
        break;
      }
      if (start > 0 && pagePause) {
        await new Promise(res => setTimeout(res, pagePause));
      }
      let r;
      if (route) {
        r = await attempt(route, start);
      } else {
        // First request of the walk: try the PRIMARY, and fall back only when this tenant has
        // told us PCSX is off, or the route does not exist here at all. Any OTHER failure is a
        // real failure of the primary and is reported as one: laundering every primary failure
        // into a fallback request would report the fallback's error for a tenant whose primary
        // is merely rate-limited, and we would spend rounds fixing the wrong route. That is
        // exactly the mistake being corrected here, one level up.
        //
        // The bug that shape had before this comment was honored: v2 was fetched and adopted
        // UNCONDITIONALLY whenever it happened to answer ok, regardless of switchable. A
        // transient pcsx failure (a one-off 500, a timeout) with a live v2 alongside it would
        // silently and PERMANENTLY route the rest of this walk onto v2, which is the
        // per-search-term, offset-capped route pcsx exists to replace. v2 is now only even
        // requested when the primary's failure is one that means PCSX is genuinely off here.
        r = await attempt('pcsx', start);
        if (r.ok) {
          route = 'pcsx';
        } else if (r.pcsx_unavailable || r.status === 404) {
          const v2 = await attempt('v2', start);
          r = v2; route = 'v2';   // pcsx is confirmed off here, so v2's own result is the real one
        } else {
          route = 'pcsx';        // report the primary's own failure; do not query v2 at all
        }
      }
      /**
       * A mid-walk failure is RETRIED with backoff before the walk is abandoned.
       *
       * Microsoft measured the need on 2026-08-19: it read 1,540 postings and then a page failed,
       * and the walk gave up on the spot and reported "retry". Nothing retried. Raising max_offset
       * against that does nothing at all, because the limit is not a cap, it is a rate: a bigger
       * cap simply moves where the same refusal happens.
       *
       * The correct response to being asked to slow down is to slow down. Three attempts at the
       * SAME offset, doubling the wait, which is enough for a per-minute window to roll over and
       * short enough not to eat the employer budget. Retrying the same offset rather than skipping
       * it also matters: skipping would leave a hole in the middle of a board and report success.
       *
       * Only mid-walk. A failure at offset 0 is a broken route, not a rate limit, and retrying it
       * three times just makes a dead employer slow.
       */
      noteRefusal(r);
      const transientFail = !r.ok && (r.transient || r.status === 429 || r.status >= 500);
      if (!r.ok && !opts.oneTry && (start > 0 || transientFail)) {
        for (let attemptNo = 1; attemptNo <= 3 && !r.ok; attemptNo++) {
          // The server's own Retry-After wins when it gave one; otherwise double from a base. A
          // refusal on the very first request is paused for longer than a mid-walk one, because
          // there is nothing read yet to lose by waiting.
          const base = c.retry_pause_ms ?? (opts.wholeBoard ? 30_000 : [403, 429].includes(r.status) ? 10_000 : start === 0 ? 4000 : 1500);
          if (r.retry_after_sec > LONG_WAIT_SEC) break;   // closed to this address for the rest of the run (net-client.mjs)
          const pause = Math.max(r.retry_after_ms ?? (r.retry_after_sec ?? 0) * 1000, base * (2 ** (attemptNo - 1)));
          // A server that keeps saying "later" must not hold the whole sweep: the 2026-10-22
          // sweep waited 427 s on this one board. Past the budget the walk stops retrying and
          // reports what it read, which a partial read can never use to close a requisition.
          if (waitedSinceGood + pause > (c.retry_budget_ms ?? (opts.wholeBoard ? 420_000 : WALK_WAIT_BUDGET_MS))) break;
          if (opts.deadlineAt && Date.now() + pause > opts.deadlineAt) break;
          walkWaitMs += pause;
          waitedSinceGood += pause;
          await new Promise(res => setTimeout(res, pause));
          r = await attempt(route, start);
          walkRetries++;
          noteRefusal(r);
        }
      }
      if (!r.ok) {
        if (start === 0) return { ...r, eightfold_route: route, rate_limit_retries: walkRetries, rate_limit_wait_ms: walkWaitMs, ...refusalFields() };
        return {
          ok: true, jobs: out, truncated: true, board_total: boardTotal, eightfold_route: route, rate_limit_retries: walkRetries, rate_limit_wait_ms: walkWaitMs, ...refusalFields(),
          truncated_reason: `a page failed mid-fetch at offset ${start} after ${out.length} postings `
            + `(${r.error ?? `HTTP ${r.status}`}) and did not recover across 3 backed-off retries `
            + ',  this is a rate or a block rather than a cap, so raising max_offset will not help',
        };
      }
      pagesRead++;
      if (++goodPages >= EIGHTFOLD_PACE.good_pages) waitedSinceGood = 0;
      // Both routes answer with `data.positions`; pcsx also uses `positions` at the root on
      // some tenants. Read tolerantly rather than branching on the route: the shapes overlap,
      // and a route-specific reader would break the day a tenant serves the other shape.
      const page = r.data?.positions ?? r.data?.data?.positions ?? r.data?.results ?? [];
      const rows = page.map(rowOf);
      for (const x of rows) {
        if (firstSeenAt.has(x.ats_id)) { again.add(start); again.add(firstSeenAt.get(x.ats_id)); } else firstSeenAt.set(x.ats_id, start);
      }
      out.push(...rows);
      if (opts.onPage && !opts.onPage(rows)) { truncated = true; reason = 'stopped by the caller, which has what it wanted'; stoppedByCaller = true; }
      // Terminating on `page.length < PAGE` is wrong whenever the server caps the page
      // below what we asked for, the first short page then ends pagination early and
      // reports a complete board. Trust `count`/`total` when the API gives one.
      const total = Number(r.data?.count ?? r.data?.total_count ?? r.data?.total
        ?? r.data?.data?.count ?? NaN);
      if (Number.isFinite(total)) {
        boardTotal = total;
        if (out.length >= total || stoppedByCaller) break;
        if (!page.length) {
          truncated = out.length < total;
          if (truncated) reason = `the board reports ${total} postings and stopped serving after ${out.length}, retry, or page more slowly`;
          break;
        }
      } else if (page.length < PAGE || stoppedByCaller) {
        break;
      }
      // Advance by the real page size. A server that answers 30 to `num=50` is normal, and
      // striding by 50 would drop records 30-49 on every such page.
      start += page.length;
      if (start >= CAP) {
        truncated = true;
        reason = `still returning full pages at the offset cap of ${CAP}, raise max_offset`;
      }
    }
    /**
     * REPEATED POSTINGS (2026-12-28). The walk is sorted by date and postings that share one change places between two requests, so one is served on two
     * pages and another on none. The walk counted rows, reached the board's total and called itself whole: Netflix states 163 near Los Gatos and 154
     * different ones arrived, Microsoft 1,887 and 1,881 (feed run 52204134560). The pages that repeated a posting are asked again, at the same pace, until
     * the board's number is reached, a round adds nothing, or the server refuses. What is still short is reported (`refill`), never hidden.
     */
    let refill = null;
    if (!truncated && boardTotal !== null && firstSeenAt.size < boardTotal && again.size) {
      refill = { short: boardTotal - firstSeenAt.size, asked: 0, found: 0 };
      for (let round = 0; round < REFILL_ROUNDS && firstSeenAt.size < boardTotal; round++) {
        const before = firstSeenAt.size;
        let refused = false;
        for (const start of [...again].sort((x, y) => x - y)) {
          if (firstSeenAt.size >= boardTotal || refill.asked >= REFILL_MAX_PAGES) break;
          if (opts.deadlineAt && Date.now() + pagePause > opts.deadlineAt) { refused = true; break; }
          if (pagePause) await new Promise(res => setTimeout(res, pagePause));
          const r = await attempt(route, start);
          refill.asked++;
          noteRefusal(r);
          if (!r.ok) { refused = true; break; }
          for (const x of (r.data?.positions ?? r.data?.data?.positions ?? r.data?.results ?? []).map(rowOf)) {
            if (firstSeenAt.has(x.ats_id)) continue;
            firstSeenAt.set(x.ats_id, start);
            out.push(x);
            refill.found++;
          }
        }
        if (refused || firstSeenAt.size === before) break;
      }
    }
    return {
      ok: true, jobs: out, truncated, board_total: boardTotal, eightfold_route: route, rate_limit_retries: walkRetries, rate_limit_wait_ms: walkWaitMs, ...refusalFields(),
      ...(refill ? { refill } : {}),
      ...(truncated ? { truncated_reason: reason } : {}),
    };
  },
  /**
   * Eightfold ships TWO non-interchangeable API generations, and a tenant supports exactly
   * one: PCSX, or the older "SmartApply" v2 generation. list() already discovers and persists
   * which one this tenant answered on (`c.eightfold_route`), because the LIST route makes the
   * same split; the DETAIL route follows it.
   *
   * First hypothesis (2026-08-25) tried `/api/apply/v2/jobs/{id}` unconditionally and proved
   * right for exactly the tenants that list on v2 (Netflix, app.eightfold.ai) and wrong for
   * exactly the tenants that list on pcsx (PayPal: 4/4 detail fetches failed; Microsoft: 57/57),
   * both confirmed by the new enrich_failed_by_company counter. Researched rather than guessed
   * a second time (CLAUDE.md 6b): ten independent public scrapers agree on `position_details`,
   * `hl` param and all, and one (a Microsoft-specific writeup) independently reproduces the exact
   * "403 Not authorized for PCSX" this system already saw when it tried the v2 LIST route on
   * Microsoft. Live-tested and STILL wrong for both: PayPal answered HTTP 422, Microsoft 404.
   *
   * Third attempt, `position_id` -> `pid`, TRIED AND REVERTED (2026-08-25). The premise it was
   * tried under was wrong: `c.eightfold_route` is decided FRESH each run from which route
   * answers first, not a fixed property of a tenant, so "this branch only touches the two
   * tenants already failing" was false. On the run this shipped, app.eightfold.ai's own board
   * happened to route through pcsx (unlike the run before it) and the `pid` swap broke its
   * detail fetch too, taking a WORKING case (0 -> 2 published two runs earlier) back to 0. The
   * `pid` lead itself was also never more than circumstantial (a front-end route param, not a
   * captured request to this API) and did not resolve PayPal or Microsoft anyway (still 422 on
   * both).
   *
   * RESOLVED 2026-08-26, by opening the boards in a real browser on the runner
   * (engine/capture.mjs) and reading the request the page's own JavaScript makes. The URL was
   * right from the second attempt. The ID was wrong the whole time:
   *
   *   paypal      list { id: 274908584012,    displayJobId: "R0129156" }  detail position_id=274908584012
   *   microsoft   list { id: 1970393556943705, displayJobId: "200045198" } detail position_id=1970393556943705
   *   eightfold   list { id: 68763303689,     displayJobId: 68763303689 } detail position_id=68763303689
   *
   * `_enrich` is `atsJobId ?? id`, which is the employer's OWN requisition number wherever the
   * tenant supplies one. That is a different id space from Eightfold's position id, and the
   * detail route takes the second. app.eightfold.ai is the tenant where the two are the same
   * number, which is exactly why the failure read as 2-of-4 rather than as one id-space error,
   * and why three rounds of URL guessing kept looking at the URL.
   *
   * The lesson is cheaper than the four rounds it cost: nobody had opened the page. See
   * data/captures/2026-08-26.json for the recorded traffic.
   */
  async _detail(c, positionId, handle, how = {}) {
    return req(c.eightfold_route === 'v2'
      ? `https://${c.host}/api/apply/v2/jobs/${handle}?domain=${encodeURIComponent(c.domain)}`
      : `https://${c.host}/api/pcsx/position_details?position_id=${positionId}&domain=${encodeURIComponent(c.domain)}&hl=en`, how);
  },
  async enrich(c, j) {
    if (!j._enrich) return null;
    // The pcsx detail route takes Eightfold's own position id; v2 takes the ATS one it has
    // always taken and is untouched here. `_position_id` falls back to `_enrich` only so a
    // tenant whose list rows carry no `id` degrades to the previous behaviour rather than
    // fetching a URL with `undefined` in it.
    const pcsxId = j._position_id ?? j._enrich;
    const r = await eightfold._detail(c, pcsxId, j._enrich);
    // THROW rather than return null on a failed request, so the reason reaches
    // j.enrich_error via enrichJob's catch block. A bare `return null` here is
    // indistinguishable from "the tenant genuinely has no description text", which is
    // exactly the ambiguity that left PayPal and Microsoft's enrich_failed_by_company
    // count with no sample_error on 2026-08-25: both fetched 0 real descriptions, and there
    // was no way to tell "this URL guess is wrong for their tenant" from "their board is
    // just thin" until the next run reads this.
    if (!r.ok) throw enrichFailure(`eightfold detail route (${c.eightfold_route ?? 'pcsx'})`, r);
    const d = eightfoldDetail(r);
    const text = d.jobDescription ?? d.job_description ?? d.description
      ?? d.position?.job_description ?? null;
    /**
     * A list row that says only "United States, Multiple Locations" resolves ambiguous, and the detail
     * payload is where a tenant lists the individual offices (Microsoft: 229 rows, 2026-10-24). enrichJob
     * already knows what to do with `{text, locations}` for an ambiguous row (Workday does it for "50
     * Locations"), so read whichever location fields this payload carries. The field names are NOT
     * observed for this tenant: this is tolerant on purpose, and when an ambiguous row's detail names no
     * office at all, the first one per run reports the payload's own key names so the next run can answer
     * which field to read (delivery gate 2).
     */
    const locations = detailLocations(d);
    if (locations.length) return { text: text ? htmlToText(text) : '', locations };
    if (j.geo?.verdict === 'ambiguous' && !eightfoldDetailKeysReported) {
      eightfoldDetailKeysReported = true;
      console.error(`eightfold ${c.id}: the detail payload of an ambiguous row names no office; its keys are [${Object.keys(d).join(', ')}]`);
    }
    return text ? htmlToText(text) : null;
  },
};

let eightfoldDetailKeysReported = false;
const eightfoldDetail = r => r.data?.data ?? r.data ?? {};

/** Office names from an Eightfold position payload, whichever of the known fields carries them. */
export function detailLocations(d) {
  const name = v => {
    if (typeof v === 'string') return v.trim();
    if (v && typeof v === 'object') {
      const parts = [v.name ?? v.display ?? v.location ?? v.city, v.state ?? v.region, v.country].filter(x => typeof x === 'string' && x.trim());
      return parts.join(', ').trim();
    }
    return '';
  };
  const out = [];
  for (const k of ['locations', 'standardizedLocations', 'standardized_locations', 'allLocations', 'all_locations', 'location']) {
    const v = d?.[k];
    for (const x of Array.isArray(v) ? v : (v == null ? [] : [v])) {
      const n = name(x);
      if (n && n.length <= 160) out.push(n);
    }
  }
  return [...new Set(out)];
}

// ───────────────────────────────────────────────────────────────────── Registry

// ──────────────────────────────────────────────────────────────────── httpjson
//
// The employer's OWN careers API, driven by a declarative descriptor in the registry.
// See lib/httpjson.mjs for why this exists and why it is data rather than eight adapters.
//
// registry entry: { ats: "httpjson", descriptor: { endpoint, pagination, map, prelude? } }

const httpjson = {
  async list(c, opts = {}) {
    return listViaDescriptor(c, opts, req, job);
  },
  async enrich(c, j) {
    return enrichViaDescriptor(c, j, req);
  },
};

// ─────────────────────────────────────────────────── smartrecruiters career site (rung 2.6)
//
// The employer's SmartRecruiters CAREER SITE, which is a different origin from the
// SmartRecruiters API this registry closed four employers on. See lib/sr-careersite.mjs for the
// measurement that separates them and for why the board's city grouping is the valuable part.
//
// registry entry: { ats: "srcareersite", token: "<career site slug>" }

const srcareersite = {
  detailIsPage: true,   // the detail route is the posting page itself, so it is no second route for a page check
  async list(c, opts = {}) {
    // `opts.placeInBox` is scout's OWN commute-box predicate, the same one the rung-3 slug
    // prefilter receives. It decides which city groups are worth expanding, and passing it
    // rather than re-deriving the box here is what stops a second definition drifting.
    // One 8 s floor for the careers host across the whole run (every employer, the groups pages and the city pages), not one per employer.
    // the run's shared state (one 8 s floor and one refusal record for the careers host); a caller with none gets its own, for this employer only
    return listViaSrCareerSite(c, { ...opts, srRun: opts.srRun ?? srRunState() }, makeFetchText(BROWSERISH), job, { checkRobots });
  },
  /**
   * The posting page, for its description.
   *
   * The board itself carries a title, a city and an employment type and no body text at all, so
   * every role would score with an empty description, which is the exact defect that hid PayPal
   * and Microsoft for weeks. A failed fetch THROWS, per the audit that found four adapters
   * returning a silent null: the reason has to reach health.enrich_failed_by_company or a
   * broken route is indistinguishable from a thin board.
   */
  async enrich(c, j) {
    if (!j._enrich) return null;
    const gate = await checkRobots(j._enrich);
    if (gate.verdict === 'disallowed') {
      // Declined is not a status. It must never be mistaken for a 404 by anything downstream.
      const e = new Error(`posting page declined by robots.txt (${gate.reason})`);
      e.robots_declined = true;
      throw e;
    }
    const r = await makeFetchText(BROWSERISH)(j._enrich);
    if (!r.ok) throw enrichFailure('smartrecruiters career site posting', r);
    /**
     * Three ways to read a posting, tried in order of how much the employer DECLARED.
     *
     * Measured 2026-08-26: LinkedIn's requisition pages declare none of the machine-readable
     * shapes. The page answers 200 with 120,503 bytes, renders its description server-side as
     * ordinary markup, and extractJsonLdJobs correctly finds nothing. Every LinkedIn role
     * therefore scored on an empty body, which is worth up to 25 of the scorer's 136 raw points,
     * so each one sank below the review bar with nothing saying why.
     *
     * The last rung recognises the description as the longest run of PROSE on the page, which
     * is the one property every job description has and no page furniture does. It consults no
     * class name, so the employer can restyle the page without breaking it.
     *
     * `body_via` records WHICH rung answered. A reader that silently degrades from declared
     * markup to a heuristic is a reader nobody can audit, and the day the heuristic starts
     * picking up a cookie banner is the day someone needs to know it was ever in use.
     */
    const body = (r.text ?? '');
    const posting = extractJsonLdJobs(body)[0];
    if (posting) {
      const text = htmlToText(posting.description ?? '');
      const locations = (posting.locations ?? []).filter(Boolean);
      if (text || locations.length) return { text, locations, body_via: 'jsonld' };
    }
    const prose = extractProseBody(body);
    if (prose) return { text: prose, body_via: 'prose' };
    throw new Error(`posting page answered ${body.length} bytes with neither JobPosting markup `
      + 'nor any run of prose long enough to be a description');
  },
};

// ────────────────────────────────────────────────────────────────────── jsonld
//
// Rungs 3 and 4 of the access ladder: sitemap enumeration plus schema.org JobPosting markup.
// This is the path for employers whose private search API cannot be found, it reads the
// machine-readable data they publish deliberately, rather than guessing at an internal route.
// See lib/jsonld-feed.mjs for the cost model, which is what makes it practical.
//
// registry entry: { ats: "jsonld", descriptor: { origin | sitemaps[], url_pattern, ... } }

/**
 * A text/binary fetcher over the same fixture and timeout machinery `req()` uses, so every
 * HTML-reading adapter behaves identically under test.
 *
 * Hoisted out of the jsonld adapter when the Google results reader became a second caller.
 * A second inline copy is how `firstOf` came to exist twice with different emptiness rules,
 * which review layer 1 had to fix in both places; one shared fetcher cannot drift from itself.
 *
 * `redirect` is passed to fetch only when given ('manual' makes a 3xx come back with its
 * `location` instead of being followed silently). The scout never sets it.
 */
export function makeFetchText({ headers = {}, redirect = null } = {}) {
  const network = makeTextFetcher({ headers, redirect });
  return async (url, { binary = false } = {}) => {
    const FIXTURES = fixtures();
    if (FIXTURES) {
      REQUEST_LOG.push({ url, method: 'GET', body: null });
      if (Object.prototype.hasOwnProperty.call(FIXTURES, url)) {
        const v = FIXTURES[url];
        const text = typeof v === 'string' ? v : JSON.stringify(v);
        return { ok: true, status: 200, text, buffer: Buffer.from(text) };
      }
      return { ok: false, status: 404, error: 'no fixture for this url' };
    }
    return network(url, { binary });
  };
}

const jsonld = {
  completeDescriptions: true,   // the JobPosting markup already carries the description
  async list(c, opts = {}) {
    return listViaJsonLd(c, opts, makeFetchText(), job);
  },
  /**
   * A no-op for a genuine ld+json employer: the JobPosting markup already carries the whole
   * description, so there is nothing a second fetch of the same page would add.
   *
   * The one exception is an af_initdata-shaped descriptor (Google today, and the same shape is
   * Next.js `__NEXT_DATA__`, Nuxt `__NUXT__` or Angular `TransferState`, so this is keyed on the
   * descriptor rather than on the employer's name). For that shape the "posting page" and its
   * per-requisition data blob are read by a DIFFERENT extractor (boq, not jsonld), so this is a
   * genuine second answer: does the page's own embedded blob for THIS requisition id exist at
   * all. `verify-live.mjs` uses this to validate an HTML route that would otherwise default to
   * LIVE from a generic length check alone, since this employer shape publishes no ld+json for
   * the declared-markup branch to ever confirm or deny against.
   */
  async enrich(c, j) {
    if (c?.descriptor?.page_format !== 'af_initdata') return null;
    return enrichViaBoqPosting(c, j, makeFetchText(BROWSERISH), { htmlToText, classifyLocation, VERDICT });
  },
  /** The employer's own list of open postings, for a page check whose page answered without a posting (verify-live.mjs viaPublishedList). */
  async publishedList(c) { return publishedList(c, makeFetchText()); },
};

// ─────────────────────────────────────────────────────────── boqresults (rung 2.5)
//
// The rung the ladder was missing: ONE request that returns a whole page of jobs plus a total
// match count, server-rendered into HTML. Not a JSON API (rung 2) and not one requisition per
// request (rung 3). Google is the case that forced it into existence; the same shape appears
// as Next.js `__NEXT_DATA__`, Nuxt `__NUXT__` and Angular `TransferState`, so this adapter is
// named for the surface rather than for the employer.
//
// registry entry: { ats: "boqresults", descriptor: { origin, path, queries[], locations[], ... } }

/**
 * A browser-shaped Accept-Language, and nothing more.
 *
 * The results page varies its rendering by locale, and without this it can answer in the
 * runner's default, which changes the location strings the commute-box classifier has to read.
 * This is NOT an evasion posture: the user-agent still identifies us honestly through
 * `makeFetchText`, and robots.txt is still checked before the first request.
 */
const BROWSERISH = { headers: { 'accept-language': 'en-US,en;q=0.9' } };

const boqresults = {
  // The results page carries titles and locations but no description, so survivors are
  // enriched from their own requisition page. That is the same per-requisition cost the old
  // sitemap method paid on all 3,605 URLs, paid here only on roles that cleared the gates.
  completeDescriptions: false,
  async list(c, opts = {}) {
    return listViaBoqResults(c, opts, makeFetchText(BROWSERISH), job,
      { classifyLocation, VERDICT });
  },
  async enrich(c, j) {
    return enrichViaBoqPosting(c, j, makeFetchText(BROWSERISH),
      { htmlToText, classifyLocation, VERDICT });
  },
};

// ──────────────────────────────────────────────────────────────────── BambooHR
//
// Read through the JSON the tenant's own career page consumes (lib/bamboohr-feed.mjs: shapes measured on a runner 2026-10-27).
// The list carries titles and places; the description is one detail request per surviving requisition, and the list is also
// the liveness answer (the board IS the answer, one request for every row of the employer).

const bamboohrDeps = () => ({ req, job, checkRobots, robotsFetch: robotsFetchImpl(makeFetchText()), enrichFailure });
const bamboohr = {
  completeDescriptions: false,
  async list(c) { return listViaBambooHr(c, bamboohrDeps()); },
  async enrich(c, j) { return enrichViaBambooHr(c, j, bamboohrDeps()); },
  async liveIds(c) { return liveIdsViaBambooHr(c, bamboohrDeps()); },
};

// ───────────────────────────────────────────────────────────────────────── Gem
//
// A Gem job board is one public JSON request that carries every description (lib/gem-feed.mjs: shape measured on a runner 2026-10-28).
const gem = {
  completeDescriptions: true,
  async list(c) { return listViaGem(c, bamboohrDeps()); },
  async enrich() { return null; },
  async liveIds(c) { return liveIdsViaGem(c, bamboohrDeps()); },
};

// ───────────────────────────────────────────────────────────────────────── Rippling
// The hosted pages answer a bot challenge; the public board API answers (lib/rippling-feed.mjs).
const rippling = {
  completeDescriptions: false,
  async list(c) { return listViaRippling(c, bamboohrDeps()); },
  async enrich(c, j) { return enrichViaRippling(c, j, bamboohrDeps()); },
  async liveIds(c) { return liveIdsViaRippling(c, bamboohrDeps()); },
};

// ───────────────────────────────────────────────────────────────────────── A list held inside the careers page (lib/embedded-list.mjs)
const embeddedDeps = () => ({ ...bamboohrDeps(), fetchText: makeFetchText(BROWSERISH) });
const embedded = {
  completeDescriptions: true,
  async list(c) { return listViaEmbedded(c, embeddedDeps()); },
  async liveIds(c) { return liveIdsViaEmbedded(c, embeddedDeps()); },
};

// One XML file with the whole board, published by the careers site for programs to read (lib/jobxml-feed.mjs).
const jobxml = {
  completeDescriptions: true,
  async list(c) { return listViaJobXml(c, embeddedDeps()); },
  async liveIds(c) { return liveIdsViaJobXml(c, embeddedDeps()); },
};

// A board whose list is DRAWN BY SCRIPT (HiBob, Comeet, Avature, an employer's own career page): a real browser opens the one list page, the descriptor
// says whether the postings are the page's links or a JSON response it received, and each kept posting's description comes from its own page with
// the plain request (lib/rendered-feed.mjs, lib/render-board.mjs). The browser is a test seam so every offline test runs without Chromium.
let RENDERER = renderBoard;
export function _setRenderer(fn) { RENDERER = fn ?? renderBoard; }
const rendered = {
  completeDescriptions: false,
  detailIsPage: true,   // the detail route is the posting page itself, so it is no second route for a page check
  async list(c) { const ft = makeFetchText(BROWSERISH); return listViaRendered(c, { render: (u, o) => RENDERER(u, o), fetchPage: async u => { const r = await ft(u); return { ok: r.ok, status: r.status, text: r.text, final_url: r.final_url ?? null, error: r.error }; }, checkRobots: u => robotsGate(u, { fetchText: ft }), job }); },
  async enrich(c, j) {
    return enrichViaPostingPage(j, { fetchText: makeFetchText(BROWSERISH), readPostingsFromPage, jobPostingBody, jobPostingLocations, htmlToText });
  },
};

// A public employer's board on governmentjobs.com (lib/neogov-feed.mjs). The header asks for the list without the page around it, as the agency's own page does.
const neogovDeps = () => ({ ...bamboohrDeps(), fetchText: makeFetchText({ headers: { 'x-requested-with': 'XMLHttpRequest' } }) });
const neogov = {
  completeDescriptions: false,
  async list(c) { return listViaNeogov(c, neogovDeps()); },
  async enrich(c, j) { return enrichViaNeogov(c, j, neogovDeps()); },
  async liveIds(c) { return liveIdsViaNeogov(c, neogovDeps()); },
};

// An employer's own list on PageUp (lib/pageup-feed.mjs): one request is the whole board, the text is on the job's page.
const pageupDeps = () => ({ ...bamboohrDeps(), fetchText: makeFetchText() });
const pageup = {
  completeDescriptions: false,
  async list(c) { return listViaPageUp(c, pageupDeps()); },
  async enrich(c, j) { return enrichViaPageUp(c, j, pageupDeps()); },
  async liveIds(c) { return liveIdsViaPageUp(c, pageupDeps()); },
};

export const ADAPTERS = {
  srcareersite,
  greenhouse, lever, ashby, workable, smartrecruiters, workday, eightfold, httpjson, jsonld,
  boqresults, bamboohr, gem, rippling, neogov, pageup, embedded, jobxml, rendered,
};

export const SUPPORTED_ATS = Object.keys(ADAPTERS);

/**
 * Fetch the posting list for one company.
 * Never throws, a dead board is a health record, not a crashed run.
 */
/**
 * Feed mode (lib/feed.mjs). With YOUWORK_FEED set to a shared feed file, every employer's postings come from that file and no
 * employer host is contacted: a client's search scores the shared sweep's reading against its own profile. Resolved lazily,
 * like fixture mode, and held once per process.
 */
let FEED;
export function feedMode() {
  if (FEED !== undefined) return FEED;
  const path = process.env.YOUWORK_FEED;
  return (FEED = path ? feedIndex(readFeed(path)) : null);
}
export function _setFeed(doc) { FEED = doc ? feedIndex(doc) : undefined; }

/** The remote seats of one remote-only Workday employer, in the shape `takeRemoteReads` keeps (lib/shared-reads.mjs). Never throws. */
export async function listRemoteOnly(company, opts = {}) {
  try { return await workday._remoteOnly(company, opts); } catch (e) { return { ok: false, asked: 0, jobs: [], error: String(e?.message ?? e).slice(0, 200) }; }
}

export async function listJobs(company, opts = {}) {
  const feed = feedMode();
  if (feed) return feed.resultFor(company.id);
  const adapter = ADAPTERS[company.ats];
  if (!adapter) {
    return { ok: false, company: company.id, error: `unsupported ats "${company.ats}"`, jobs: [] };
  }
  const started = Date.now();
  try {
    const r = await adapter.list(company, opts);
    if (!r.ok) {
      return {
        ok: false, company: company.id, error: r.error, status: r.status, jobs: [],
        ...(r.error === 'response was not JSON' ? { failure_probe: failureProbe(r) } : {}),
        ...(r.token_health ? { token_health: r.token_health } : {}),
        ...(r.robots ? { robots: r.robots } : {}),
        // A rate limit or a 5xx the adapter's transport retried and gave up on. Without these two the health row read `transient: false`
        // and a Workable 429 (2026-10-27, amprius and ponyai) was reported as an employer that "fails every run".
        ...(r.transient ? { transient: true } : {}),
        ...(r.retry_after_ms != null ? { retry_after_ms: r.retry_after_ms } : {}),
        // A feed that failed after cutting its sweep short still owes the budget counter: the
        // three-failures-in-a-row stop leaves most of the vocabulary unreached.
        ...(r.term_accounting ? { term_accounting: r.term_accounting } : {}),
        ms: Date.now() - started,
      };
    }
    /**
     * SPREAD THE ADAPTER RESULT, then override only what this function decides.
     *
     * This return used to be an ALLOWLIST, naming each field an adapter might produce. It ate
     * three of them silently, on three separate occasions, and each was found by a different
     * accident rather than by a test, because every test exercises an ADAPTER directly and
     * nothing exercised this boundary:
     *
     *   · The rung-3 selection diagnostics were computed and dropped, so NetApp published zero
     *     with no recorded reason anywhere while the adapter had computed one. That is the
     *     silent zero wearing a success message, in the one file whose job is to make silent
     *     zeros impossible.
     *   · The Workday facet passthrough was present for zero of 63 employers.
     *   · `read_urls` was dropped, so the fix for "rung 3 has no memory" shipped with no
     *     memory: the run reported read_log held 0 added 0 while AMD fetched 1,140 pages.
     *
     * An allowlist is wrong here by construction. Every new adapter capability has to be
     * remembered in a second place, and forgetting is silent, which is the one failure mode
     * this repo is least equipped to notice. probe.mjs already spreads its descriptors for
     * exactly this reason.
     *
     * The overrides below are the fields listJobs OWNS, and each one is a deliberate decision
     * rather than a passthrough: `company` and `ms` are its own, `ok` and `jobs` are normalised,
     * `truncated` is coerced to a boolean, and `truncated_reason` gains the fallback that keeps
     * a truncated read from reporting no reason at all.
     */
    return {
      ...r,
      ok: true,
      company: company.id,
      jobs: r.jobs,
      truncated: !!r.truncated,
      ...(r.truncated ? { truncated_reason: r.truncated_reason || 'partial read, cause not recorded' } : {}),
      ...(r.location_scoped !== undefined ? { location_scoped: !!r.location_scoped } : {}),
      ...(r.incremental !== undefined ? { incremental: !!r.incremental } : {}),
      ms: Date.now() - started,
    };
  } catch (e) {
    return { ok: false, company: company.id, error: e.message, jobs: [], ms: Date.now() - started };
  }
}

/**
 * The error a failed detail fetch must throw, rather than the null it used to return.
 *
 * Four adapters had the same line, `if (!r.ok) return null`, and it is the same defect every
 * time. `enrichJob` reads a null as "this posting genuinely carries no description text", so a
 * 403, a 422, a timeout and an empty posting all produced one indistinguishable outcome: an
 * empty body, a body score of zero, and a role sinking below the review threshold with nothing
 * anywhere recording that a request had failed at all.
 *
 * Two of the four were found and fixed separately on 2026-08-25 (eightfold, httpjson), each
 * after it had already cost a round of investigation. The other two, plus workday, were never
 * looked at, and workday is 28 of the registry's employers. Two for two was a pattern; four for
 * four is the shape of the code.
 *
 * The message is what makes it worth throwing: it names the adapter and the server's own status
 * or error, so `j.enrich_error` and `health.enrich_failed_by_company` carry something a person
 * can act on instead of a count.
 */
function enrichFailure(adapter, r) {
  const e = new Error(`${adapter} detail fetch ${r.status ? `HTTP ${r.status}` : (r.error ?? 'failed')}`);
  /**
   * The STATUS, on the error object, not only inside the sentence.
   *
   * Added 2026-08-27 for the liveness route. "Is this requisition still open" and "did the
   * description load" are two questions with one answer here: a 404 from a detail endpoint is
   * the ATS saying the requisition is gone, and a 403 is the ATS saying nothing at all. Telling
   * those apart by regex over prose is the kind of parse that works until someone rewords the
   * message, and this repo has already paid for one of those.
   */
  e.status = r.status ?? 0;
  e.adapter = adapter;
  if (r.not_sent) e.not_sent = true;   // nothing was asked, which a page check must not record as an answer
  // The server's own error code, when its body names one (Workday answers a closed posting 403 {"errorCode":"S22"}): read by
  // liveness.classifyAtsVerdict, which alone decides what a code means (2026-12-25).
  const code = /"errorCode"\s*:\s*"([A-Za-z0-9_]+)"/.exec(String(r.raw ?? ''));
  if (code) e.error_code = code[1];
  return e;
}

/**
 * Which adapter owns a row's detail route. A row read through the employer's second board (lib/second-board.mjs) was read by the markup
 * reader, so its detail route is that reader's, not the primary hiring system's: asking the refused system for a page the second board
 * already delivered whole would spend a refusal on nothing.
 */
export function adapterIdFor(company, j) {
  return j?.second_board ? (company?.second_board?.kind ?? 'jsonld') : company?.ats;
}

/**
 * Whether enrichJob would READ a detail page for this row, by the same guards it applies (one definition: enrichJob calls this).
 * False in feed mode, for an adapter with no detail route, and for an adapter whose list already carries the whole description.
 * The held-row fill (sweep-stages.mjs fillHeldBodies) asks this first, so a row nothing would fetch is never marked a failed fetch.
 */
export function enrichWouldFetch(company, j) {
  if (feedMode()) return false;
  if (j.read_route === 'shared_read') return false;   // another job of the shared feed read this employer and reads its descriptions too (lib/shared-reads.mjs)
  const adapter = ADAPTERS[adapterIdFor(company, j)];
  if (!adapter?.enrich) return false;
  if (adapter.completeDescriptions && j.geo?.verdict !== 'ambiguous') return false;
  return true;
}

/**
 * A description read that came back with no description says so with a reason, never with a bare flag. An adapter that found nothing to ask with
 * and one whose answer carried no text both return nothing, so the two are told apart by what the row itself can address.
 */
function noText(company, j) {
  j.enrich_failed = true;
  const asked = j._enrich != null || j.ats_handle != null || j.apply_url;
  j.enrich_error = asked ? `the ${company?.ats ?? 'employer'} description route returned no description for this posting` : 'this row carries no address its description could be asked at';
}

/**
 * Put what a description read returned onto the row: `{ text, locations, posted_at_raw, body_via }`. One definition for the hiring system's own
 * detail route (enrichJob below) and for the employer's careers site (lib/career-site-bodies.mjs, sweep-stages.mjs enrichStage).
 */
export function applyDetail(company, j, out, { needsText = true } = {}) {
  /**
   * The success and failure branches are ONE if/else, and nothing may be inserted between
   * them.
   *
   * On 2026-08-26 the `body_via` line below was written between this `if` and its `else if`,
   * which silently re-bound the `else` to the new condition. Every adapter that does not set
   * `body_via` (workday, httpjson, eightfold, all of them but the career-site reader) then
   * took the failure branch on a PERFECT description: adobe 84 of 84 roles flagged at a
   * median of 7,556 characters, nvidia 128 of 128 at 4,556, cisco 18 of 18 at 8,412.
   * Eighteen healthy employers went amber on the coverage dashboard.
   *
   * The suite did not catch it because every test here asserted that a FAILURE is flagged
   * and not one asserted that a SUCCESS is not. That gap is closed now, and it is the more
   * useful half of the fix.
   */
  if (out.text) j.description = out.text;
  else if (needsText) noText(company, j);
  // Which rung supplied the body, carried onto the job so a run can report that an employer
  // is being read by a heuristic rather than by declared markup. Silent degradation is a
  // reader nobody can audit. Deliberately AFTER the if/else above, never inside it.
  if (out.body_via) j.body_via = out.body_via;
  // A date only the detail route states (BambooHR's list carries none): taken when the list gave none, as a pair with its precision.
  if (out.posted_at_raw && !j.posted_at) Object.assign(j, postedFields(out.posted_at_raw, Date.now()));
  if (out.locations?.length) {
    j.location_raw = joinPlaces(j.location_raw, out.locations, { complete: out.places_complete === true });
    j.location_resolved = true;
  }
  return j;
}

/** Stage 2: pull the full description for a single surviving job. `wantPlaces`: ask for its offices too, whatever its place verdict says. */
export async function enrichJob(company, j, { wantPlaces = false } = {}) {
  // The shared feed already holds the description the shared sweep read; a client's search never fetches it again.
  if (!enrichWouldFetch(company, j)) return j;
  const adapter = ADAPTERS[adapterIdFor(company, j)];
  // Adapters whose list() already returns the full description have nothing to enrich, and
  // their `enrich` is a no-op returning null. That null was being read as "the detail fetch
  // failed", so any posting from Greenhouse, Lever, Ashby, Eightfold or jsonld with a
  // genuinely short description got `enrich_failed`, which the digest renders as "we could
  // not read this one". Latent today (no published role is currently that short) and wrong
  // in exactly the direction that erodes trust in the flag when it does fire.
  // Even with a description in hand, an unresolved location is worth a detail fetch, 
  // it is the difference between shortlisting a San Jose req and a London one.
  // `list_description: 'summary'` on a descriptor declares that the list payload carries a
  // teaser, never the posting. Measured 2026-10-07 on Apple: its search API returns a 400 to
  // 1,700 character jobSummary, so the length test alone skipped the detail fetch on 58 of 67
  // in-box roles and scored them without their qualifications (the AI/ML Evaluation
  // Specialist req she asked for sat at 449 characters). A summary is not a description at
  // any length, so a declared-summary list is always enriched.
  const listIsSummary = company.descriptor?.list_description === 'summary';
  const needsText = !j.description || j.description.length <= 400 || listIsSummary;
  const needsLocation = wantPlaces || j.geo?.verdict === 'ambiguous';
  if (!needsText && !needsLocation) return j;
  try {
    const out = await adapter.enrich(company, j);
    if (!out) {
      // A failed detail fetch and a genuinely empty posting used to be the same thing:
      // both left `description` empty, the body score went to 0, and the role quietly
      // sank below the review threshold with nothing recorded anywhere. Mark it, so the
      // digest can say "we could not read this one" instead of pretending it scored.
      // And say WHY (2026-12-25): this was the one failure with no reason, 708 Sutter Health roles in one run reading only "failed on 708 role(s)".
      if (needsText) noText(company, j);
      return j;
    }
    if (typeof out === 'string') {
      if (out) j.description = out;
      else if (needsText) noText(company, j);
    } else applyDetail(company, j, out, { needsText });
  } catch (e) {
    // Same reasoning, a thrown enrich is a read we did not get, not an empty posting.
    if (needsText) j.enrich_failed = true;
    j.enrich_error = e.message;
  }
  return j;
}

#!/usr/bin/env node
/**
 * discover.mjs, find (or repair) a company's ATS board token.
 *
 *   node discover.mjs --name="Pure Storage"
 *   node discover.mjs --name="Figma" --url=https://www.figma.com/careers
 *   node discover.mjs --repair                 re-probe every registry entry that is
 *                                              unverified or failed on the last run
 *
 * Must run somewhere with open internet, i.e. on the GitHub Actions runner, not in
 * the Claude container. `Actions → discover → Run workflow`.
 *
 * Why this exists: the registry is the asset, and its weakest link is the board token.
 * A wrong token is a silent hole in the search, an employer we simply never look at.
 * This turns that from "someone has to notice" into a probe that runs on demand and
 * prints a registry-ready block to paste.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { checkRobots } from './lib/robots.mjs';
import { netFetch, SCOUT_UA, withBody } from './lib/net-client.mjs';
import { dataPath } from './lib/store.mjs';
import { deadCareersPage } from './lib/httpjson.mjs';
import { isRecognisedPlace } from './lib/geo.mjs';
import { extractScriptSources, looksLikeScriptUrl } from './lib/endpoint-discovery.mjs';
import { fingerprintAts, ownerOfBoard } from './lib/ats-fingerprint.mjs';
import { writeFileAtomic } from './lib/atomic-write.mjs';
import {
  fingerprintPlatform, descriptorFor, RECOGNISED_BUT_UNREAD, universalJsonLdCandidate,
} from './lib/ats-platforms.mjs';
import { loadData } from './lib/loaders.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';

import { BOX_HINTS, isLocationFacet, looksLikePlaceName } from './lib/board-readers.mjs';
export { isLocationFacet, looksLikePlaceName };

const HERE = dirname(fileURLToPath(import.meta.url));

const UA = SCOUT_UA;   // the one definition lives in lib/net-client.mjs

export async function probe(url, { method = 'GET', body } = {}) {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 12_000);
    const res = await netFetch(url, {
      method, signal: ctl.signal,
      headers: { 'user-agent': UA, accept: 'application/json,text/html', ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    clearTimeout(timer);
    const text = await withBody(ctl, () => res.text());
    return { status: res.status, ok: res.ok, text, url: res.url };
  } catch (e) {
    return { status: 0, ok: false, error: e.message, text: '' };
  }
}

/**
 * The board names to try for an employer: the one its row already reads, FIRST, then the one its own page names, then guesses from its name. The
 * present board was never asked, so three boards that read every day (Omni Design, Odyssey, Matic) were "repaired" to namesakes (2026-12-27).
 */
export const tokensToTry = (name, entry = null, onPage = null) => [...new Set([entry?.token, onPage, ...tokenCandidates(name)].filter(Boolean))];

/** Plausible board tokens for a company name, most likely first. */
export function tokenCandidates(name) {
  const base = name.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
  const nospace = base.replace(/\s+/g, '');
  const dashed = base.replace(/\s+/g, '-');
  const first = base.split(/\s+/)[0];
  const stripped = nospace.replace(/(inc|corp|corporation|llc|ltd|technologies|technology|systems|labs|ai|io)$/i, '');
  return [...new Set([nospace, dashed, first, stripped, `${nospace}inc`, `${nospace}careers`])].filter(Boolean);
}

export function countJobs(kind, text) {
  try {
    const d = JSON.parse(text);
    if (kind === 'greenhouse') return d.jobs?.length ?? null;
    if (kind === 'lever') return Array.isArray(d) ? d.length : null;
    if (kind === 'ashby') return d.jobs?.length ?? null;
    if (kind === 'workable') return d.results?.length ?? null;
    if (kind === 'smartrecruiters') return d.content?.length ?? null;
    if (kind === 'workday') return d.jobPostings?.length ?? null;
    // feeds.mjs ships an Eightfold adapter and the registry uses it, but there was no
    // probe here, so an Eightfold employer could never be discovered OR repaired, and
    // --repair would confidently report it DARK and tell someone to convert a working
    // board to manual_search.
    if (kind === 'eightfold') return d.count ?? d.positions?.length ?? null;
  } catch { /* not JSON */ }
  return null;
}

export const PROBES = [
  // Greenhouse serves the same board from two host families. sniffCareersPage already
  // recognised the newer `job-boards.` form while neither the probe nor the adapter knew
  // it existed, so a board on that host fingerprinted correctly and then failed to verify.
  { ats: 'greenhouse', url: t => `https://boards-api.greenhouse.io/v1/boards/${t}/jobs` },
  { ats: 'greenhouse', url: t => `https://job-boards.greenhouse.io/embed/job_board?for=${t}&format=json` },
  { ats: 'lever', url: t => `https://api.lever.co/v0/postings/${t}?mode=json` },
  { ats: 'ashby', url: t => `https://api.ashbyhq.com/posting-api/job-board/${t}` },
  { ats: 'smartrecruiters', url: t => `https://api.smartrecruiters.com/v1/companies/${t}/postings?limit=1` },
  { ats: 'workable', url: t => `https://apply.workable.com/api/v3/accounts/${t}/jobs`, method: 'POST', body: { query: '' } },
  { ats: 'eightfold', url: t => `https://${t}/api/apply/v2/jobs?domain=${encodeURIComponent(t.replace(/^explore\.jobs\./, '').replace(/^jobs\./, ''))}&start=0&num=10&sort_by=timestamp` },
];

/**
 * Politeness. discoverWorkday issues up to 140 sequential probes per tenant, so a full
 * --repair fired roughly 2,100 unthrottled requests at myworkdayjobs.com from a shared
 * GitHub runner IP. That is how a shared IP gets rate-limited or blocked for everyone,
 * and it is a poor way to treat feeds that cost us nothing.
 */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const politePause = () => sleep(200 + Math.floor(Math.random() * 200));

/**
 * Workday site paths, most common first.
 *
 * This is where most of the real damage was. A Workday tenant is easy to guess from the
 * company name, but the SITE segment is chosen by whoever configured the tenant and has
 * no convention at all, Adobe uses `external_experienced`, NVIDIA
 * `NVIDIAExternalCareerSite`, Cisco something else again. Guessing it wrong returns
 * HTTP 422, which is why 11 of the 30 failures in the first live run were large in-box
 * employers we simply never looked at: Cisco, Intuit, ServiceNow, NetApp, Stanford.
 *
 * A tenant has exactly one right answer and the search space is small, so probe it.
 */
const WORKDAY_SITES_SEED = [
  'External', 'external', 'Careers', 'careers', 'ExternalCareerSite',
  'External_Career_Site', 'externalcareersite', 'CareerSite', 'External_Careers',
  'ExternalCareers', 'en-US/External', 'en-US/Careers', 'Search', 'Jobs', 'jobs',
  'Professional', 'ExternalSite', 'PublicJobs', 'GlobalCareers', 'CorporateCareers',
];

/**
 * The registry already knows the answer for 13 Workday employers, and this list would
 * have failed to rediscover 7 of them, so the only repair path for the 12 employers
 * currently dark on HTTP 422 was worse than the data already sitting in the repo, and
 * would have told someone to convert working boards to manual_search.
 *
 * Seed from the registry's own working sites, plus the tenant-name-as-site pattern
 * (`ea`, `Zoom`, `Oracle` all use it), then fall back to the generic guesses.
 */
function workdaySites(registry, tenant, preferred = []) {
  const fromRegistry = (registry?.companies ?? [])
    .filter(c => c.ats === 'workday' && c.site)
    .map(c => c.site);
  const tenantForms = tenant
    ? [tenant, tenant.toUpperCase(), tenant[0].toUpperCase() + tenant.slice(1),
       `${tenant}Careers`, `${tenant[0].toUpperCase() + tenant.slice(1)}ExternalCareerSite`]
    : [];
  // `preferred` is the site path the employer's own page just told us. It went first
  // nowhere: sniffCareersPage read `Cisco_Careers` off the page and discoverWorkday then
  // ignored it and worked through twenty generic guesses, every one of them 422. The one
  // answer we had was the one string never tried.
  return [...new Set([...preferred.filter(Boolean), ...fromRegistry, ...tenantForms, ...WORKDAY_SITES_SEED])];
}

const WORKDAY_HOSTS = ['wd1', 'wd3', 'wd5', 'wd12', 'wd2', 'wd101', 'wd103'];

/**
 * Probe a Workday tenant for its real host and site path.
 * Returns every combination that answers with actual postings.
 */
async function discoverWorkday(tenant, knownHost, registry = null, preferredSites = []) {
  const hits = [];
  const hosts = knownHost ? [knownHost] : WORKDAY_HOSTS.map(w => `${tenant}.${w}.myworkdayjobs.com`);
  const sites = workdaySites(registry, tenant, preferredSites);
  for (const host of hosts) {
    // A host that does not exist answers the same way for all N sites. Bail after a run
    // of consecutive failures, that is a wrong host or a block, not 140 wrong guesses.
    let consecutiveFailures = 0;
    for (const site of sites) {
      await politePause();
      const r = await probe(`https://${host}/wday/cxs/${tenant}/${site}/jobs`, {
        method: 'POST',
        body: { appliedFacets: {}, limit: 20, offset: 0, searchText: '' },
      });
      if (r.status === 429 || r.status >= 500) {
        // Being throttled is not evidence about the site path. Back off and stop.
        console.error(`    (${host} returned ${r.status}, backing off this host)`);
        break;
      }
      if (!r.ok) {
        if (++consecutiveFailures >= 12) break;
        continue;
      }
      consecutiveFailures = 0;
      const n = countJobs('workday', r.text);
      if (n == null) continue;
      if (n === 0) continue;   // an empty board is not the board we are looking for
      hits.push({ ats: 'workday', host, tenant, site, jobs: n, token: `${tenant}/${site}`, via: 'workday site probe', confidence: n >= 5 ? 'high' : 'low' });
      return hits;             // first site returning real postings is the answer
    }
  }
  return hits;
}

/**
 * Discover a Workday tenant's LOCATION FACET, which is the thing that lets us ask the
 * board for the South Bay instead of downloading the world and filtering at home.
 *
 * The facet parameter name is not standard and cannot be guessed reliably: `locations`,
 * `locationHierarchy1`, `locationHierarchy2`, `locationRegionStateProvince`,
 * `locationCountry` are all in live use by different tenants, and a tenant that does not
 * recognise the name we send **returns the unfiltered global board rather than an error**.
 * That is why this probes and records rather than assuming, and why feeds.mjs measures the
 * result afterwards instead of trusting this file's output forever.
 *
 * The facet values (opaque ids) come back in the same response we already parse, under
 * `facets[].values[]`, each with a `descriptor` (a human place name) and a `count`.
 */

export async function discoverWorkdayFacets(c) {
  const url = `https://${c.host}/wday/cxs/${c.tenant}/${c.site}/jobs`;
  const r = await probe(url, {
    method: 'POST',
    body: { appliedFacets: {}, limit: 20, offset: 0, searchText: '' },
  });
  if (!r.ok) return { ok: false, error: `HTTP ${r.status}` };
  let data;
  try { data = JSON.parse(r.text); } catch { return { ok: false, error: 'response was not JSON' }; }

  const facets = data.facets ?? [];
  const candidates = [];
  const rejected = [];
  for (const f of facets) {
    const param = f.facetParameter ?? f.id ?? null;
    if (!param) continue;
    const values = (f.values ?? []).map(v => ({
      id: v.id ?? v.descriptor,
      descriptor: v.descriptor ?? String(v.id),
      count: v.count ?? null,
    }));
    if (!isLocationFacet(param, values)) { rejected.push({ param, values }); continue; }
    // Only the values that plausibly name somewhere inside her box. A facet that offers
    // "United States" and nothing finer is recorded but flagged: scoping to a country is
    // better than nothing and much worse than scoping to a metro.
    const inBox = values.filter(v => BOX_HINTS.some(h => v.descriptor.toLowerCase().includes(h)));
    if (!values.length) continue;
    candidates.push({
      param,
      total_values: values.length,
      all_values: values,
      matched: inBox,
      granularity: inBox.some(v => /san jose|santa clara|sunnyvale|cupertino|mountain view|palo alto|milpitas|fremont|los gatos/i.test(v.descriptor))
        ? 'city' : (inBox.length ? 'region' : 'none'),
    });
  }
  // City-level beats region-level beats nothing; more matched values breaks a tie.
  const rank = c => (c.granularity === 'city' ? 2 : c.granularity === 'region' ? 1 : 0);
  candidates.sort((a, b) => rank(b) - rank(a) || b.matched.length - a.matched.length);
  return {
    ok: true,
    candidates,
    facetsSeen: facets.map(f => f.facetParameter ?? f.id).filter(Boolean),
    /**
     * What the tenant OFFERED, in the tenant's own words, when nothing matched.
     *
     * "no in-box location facet offered (saw: jobFamilyGroup, workerSubType, timeType,
     * locationMainGroup)" is a dead end: it names four parameters and not one of their values,
     * so the only next step it supports is guessing. Ten of twelve tenants answered that way on
     * the 2026-08-19 run, which is ten dead ends. The values are what say whether
     * locationMainGroup carries "Americas" (useless to her) or "San Jose" (the whole answer),
     * and they were in the response we already had.
     */
    location_values_seen: candidates.map(c => ({
      param: c.param, sample: c.all_values.slice(0, 12).map(v => `${v.descriptor} (${v.count ?? '?'})`),
    })),
    non_location_facets: rejected.map(r => r.param),
  };
}



/**
 * Read a careers page (and, if it does not name a board, the bundles it loads) looking
 * for an ATS fingerprint.
 *
 * ## Why this follows scripts now
 *
 * All 25 dark employers now have a `careers_url`, which was F2 of the deep review and the
 * highest-value single item in the programme. But most of those pages are React or Angular
 * shells: `jobs.cisco.com/jobs/SearchJobs` and `careers.servicenow.com/careers/jobs` mount
 * their board from JavaScript, so the one string we need is in a bundle and never in the
 * markup. Reading only the top-level HTML would have converted the root-cause fix into a
 * second, quieter, zero.
 *
 * Bounded on purpose: one page plus at most `maxBundles` scripts inside a byte budget, each
 * robots-gated, once a month. That is one page load's worth of traffic per employer.
 *
 * Returns `{ declined: true }` when robots.txt says no, so the caller can record the reason
 * rather than reporting the employer as merely dark. An employer's stated wish and a
 * technical dead end are different facts and the ledger has to tell them apart.
 */
export async function sniffCareersPage(url, { maxBundles = 8, maxBytes = 4_000_000 } = {}) {
  if (!url) return null;

  // Rule 8. discover.mjs was the one fetch path in the engine that never consulted the gate,
  // which made "checked before every request" untrue in the file that makes the most requests
  // to an employer's own web pages.
  const gate = await checkRobots(url);
  if (gate.verdict === 'disallowed') return { declined: true, robots: gate };

  const r = await probe(url);
  /**
   * The dead-page gate runs BEFORE the empty-body check, and the order is the fix.
   *
   * `if (!r.text) return null` used to come first, so a 4xx that returned an EMPTY body
   * bypassed the gate entirely and fell through as "nothing here", which is the same
   * silent wrong answer the gate exists to prevent. A 404 with no body is still a 404.
   */
  const deadEarly = deadCareersPage(r.status, r.bytes ?? r.text?.length ?? 0);
  if (deadEarly) {
    return { declined: true, dead_careers_url: deadEarly.dead_careers_url, refused_careers_url: deadEarly.refused_careers_url, status: r.status, error: deadEarly.error };
  }
  if (!r.text) return null;
  /**
   * AN ERROR PAGE IS NOT A CAREERS PAGE. Same gate as probe.mjs investigate(), from the same
   * shared predicate, because this was the second instance of one defect.
   *
   * Without it this function bundle-crawls a 404 error document and reports "no ATS found",
   * which is true of an error page and says nothing about the employer. Measured on the probe
   * side, 4 of 14 investigated employers had a dead careers_url (westerndigital 404,
   * nutanix 404, tesla 403, ea 403), and this file makes more requests to employer web pages
   * than any other.
   */
  /**
   * The gate itself now runs ABOVE, before the empty-body check, so a 4xx with no body
   * cannot slip past it. What follows is the note on the shape it returns, kept because
   * the reason for the shape is not obvious from the shape.
   *
   * Returned as a SENTINEL, never as a fingerprint-shaped object.
   *
   * The first version of this returned `{ dead_careers_url, status, error }`, which is truthy,
   * so the caller's generic `if (fp)` branch accepted it as a hit with `ats: undefined`, ranked
   * it FIRST (careers-page fingerprints outrank token guesses), and crashed on `.padEnd` when
   * printing the registry row. Any employer whose careers_url answers 4xx hit it, which is the
   * exact population this gate was added for. In --repair it would instead have reported
   * "no ATS feed answered", the precise wrong conclusion the gate exists to prevent.
   *
   * `declined` above is the established shape for "we did not look, and here is why", and the
   * caller already discriminates on it at :481. This follows it.
   */

  // The resolved URL matters as much as the body: a careers page that 302s straight to
  // `boards.greenhouse.io/acme` has answered the question in its `Location` header.
  const direct = fingerprintAts(`${r.url ?? ''} ${r.text}`);
  if (direct) return { ...direct, via_source: 'careers page markup' };

  // No classic ATS board. Before spending anything on bundles, ask the wider question: which
  // PLATFORM is this? Six platforms were all the fingerprinter knew, and large enterprises
  // mostly use none of them, which is why 23 employers sat dark while every repair run asked
  // them the same six questions.
  const plat = fingerprintPlatform(r.text, r.url ?? url);
  if (plat) {
    const descriptor = descriptorFor(plat.platform, plat);
    return {
      ats: descriptor ? 'httpjson' : 'unread_platform',
      platform: plat.platform,
      platform_params: { host: plat.host, token: plat.token, site: plat.site },
      descriptor,
      token: plat.token ?? plat.host ?? plat.platform,
      via_source: 'careers page platform fingerprint',
      unread_reason: descriptor ? null : RECOGNISED_BUT_UNREAD[plat.platform] ?? null,
      raw: plat.raw,
    };
  }

  let origin;
  try { origin = new URL(r.url || url).origin; } catch { return null; }
  const scripts = extractScriptSources(r.text, origin).filter(looksLikeScriptUrl).slice(0, maxBundles);
  let budget = maxBytes;
  for (const src of scripts) {
    if (budget <= 0) break;
    const g = await checkRobots(src);
    if (g.verdict === 'disallowed') continue;
    await politePause();
    const js = await probe(src);
    if (!js.text) continue;
    budget -= js.text.length;
    const hit = fingerprintAts(js.text);
    if (hit) return { ...hit, via_source: `bundle ${src}` };
    const platHit = fingerprintPlatform(js.text, r.url ?? url);
    if (platHit) {
      const descriptor = descriptorFor(platHit.platform, platHit);
      return {
        ats: descriptor ? 'httpjson' : 'unread_platform',
        platform: platHit.platform,
        platform_params: { host: platHit.host, token: platHit.token, site: platHit.site },
        descriptor,
        token: platHit.token ?? platHit.host ?? platHit.platform,
        via_source: `bundle ${src}`,
        unread_reason: descriptor ? null : RECOGNISED_BUT_UNREAD[platHit.platform] ?? null,
        raw: platHit.raw,
      };
    }
  }
  return null;
}

/**
 * Ask a proposed platform descriptor whether it actually returns rows.
 *
 * Deliberately ONE request with no prelude and no paging: the question here is "is this
 * endpoint real and shaped as expected", not "read the board". A descriptor that needs a
 * prelude (Phenom) will usually still answer this call with an error the probe can report,
 * and `probe.yml` is what grades it properly afterwards.
 */
async function probePlatformDescriptor(d) {
  try {
    const url = new URL(d.endpoint.url.replace(/\{[a-z]+\}/g, ''));
    for (const [k, v] of Object.entries(d.endpoint.query ?? {})) {
      url.searchParams.set(k, String(v).replace(/\{size\}/g, '20').replace(/\{offset\}/g, '0')
        .replace(/\{page\}/g, '1').replace(/\{term\}/g, ''));
    }
    const body = d.endpoint.body
      ? JSON.parse(JSON.stringify(d.endpoint.body)
        .replace(/"\{size\}"/g, '20').replace(/"\{offset\}"/g, '0')
        .replace(/"\{page\}"/g, '1').replace(/\{term\}/g, ''))
      : undefined;
    const r = await probe(url.toString(), { method: d.endpoint.method ?? 'GET', body });
    if (!r.text) return { jobs: null, error: `HTTP ${r.status}${r.error ? ` (${r.error})` : ''}` };
    let data;
    try { data = JSON.parse(r.text); } catch { return { jobs: null, error: `HTTP ${r.status}, body was not JSON` }; }
    const rows = d.map.root.split('.').reduce((o, k) => (o == null ? o : o[k]), data);
    if (!Array.isArray(rows)) {
      return {
        jobs: null,
        error: `HTTP ${r.status}, map.root "${d.map.root}" did not resolve to an array`
          + `${data && typeof data === 'object' ? ` (top-level keys: ${Object.keys(data).slice(0, 8).join(', ')})` : ''}`,
      };
    }
    return { jobs: rows.length, error: null };
  } catch (e) {
    return { jobs: null, error: e.message };
  }
}

export async function discoverOne(name, careersUrl, entry = null, registry = null) {
  const found = [];

  /**
   * Fingerprint the careers page FIRST.
   *
   * The old order probed the registry's claimed Workday tenant first: up to 140 host/site
   * combinations at a 200-400ms pause, roughly a minute per employer, before reading the
   * page. For the 25 dark employers the registry's claim is exactly the thing that is wrong,
   * so that minute was spent confirming a known-bad guess, and on a budgeted run it was the
   * reason later employers were never reached at all.
   *
   * The fingerprint costs one request and outranks every guess. It also feeds the Workday
   * probe the site path it would otherwise have to search for.
   */
  const sniffed = await sniffCareersPage(careersUrl);

  /**
   * A robots decline on the CAREERS PAGE is not a decline of the employer.
   *
   * Introduced and caught in the same session, 2026-08-16. The first live run of this code
   * reported netapp, lamresearch and kaiser as "robots.txt declines automated access" and
   * skipped them entirely. It was reading a `Disallow` on `careers.netapp.com` as though it
   * covered `netapp.wd1.myworkdayjobs.com`, which is a different host operated by a different
   * company. The facets step, running against the Workday host directly in the same job,
   * reached all three without objection.
   *
   * The gate is per host and per path, and the rule it encodes is precise: an employer's
   * stated wish about THEIR page is final on THAT page. It says nothing about the ATS board
   * they publish elsewhere, which has its own robots.txt and is checked separately.
   *
   * So a decline here removes one signal and nothing else. The employer is still probed, and
   * the decline travels with the result so the ledger can say which half was refused.
   */
  /**
   * "We did not look, and here is why" must always carry a WHY.
   *
   * This read `sniffed.robots` alone, and the dead-careers-url sentinel carries no
   * `robots` key, so careersDeclined came out `undefined` for exactly the population the
   * dead-page gate was added to catch. Both call sites test it for truthiness before
   * reporting, so neither said anything, and the run went on to print "No public feed
   * found for X" about an employer whose careers page we never actually read. That is the
   * precise wrong conclusion the gate exists to prevent, restated one layer up.
   */
  const careersDeclined = sniffed?.declined
    ? (sniffed.robots ?? {
        dead_careers_url: sniffed.dead_careers_url !== false,
        refused_careers_url: !!sniffed.refused_careers_url,
        status: sniffed.status ?? null,
        reason: sniffed.error ?? `the careers URL answered HTTP ${sniffed.status ?? '?'}`,
      })
    : null;

  const fp = sniffed?.declined ? null : sniffed;
  const sniffedSite = fp?.ats === 'workday' ? [fp.site] : [];

  /**
   * If the page named an exact Workday tenant AND site, try that one combination before
   * anything else. It is a single request.
   *
   * The alternative, and what the code did, was to run the registry's CLAIMED tenant
   * through the full host/site sweep first. For the 25 dark employers that claim is the very
   * thing that is wrong, so a page that had just handed us `servicenow / ServiceNow_Careers`
   * still paid ~84 failing probes against the wrong tenant before the fingerprint was tested.
   * On a budgeted run that is not merely slow, it is employers at the end of the list never
   * being reached at all.
   */
  if (fp?.ats === 'workday' && fp.tenant && fp.site) {
    const exact = await discoverWorkday(fp.tenant, fp.host, registry, [fp.site]);
    const hit = exact.find(h => h.jobs > 0);
    if (hit) {
      return { hits: [{ ...hit, via: 'careers-page fingerprint', found_in: fp.via_source, confidence: hit.jobs >= 5 ? 'high' : 'low' }], careersDeclined };
    }
  }

  // A registry entry that already claims Workday gets its site path probed (that is the
  // single most common cause of a silently dark employer), now seeded with whatever the
  // careers page just told us.
  if (entry?.ats === 'workday' && entry.tenant) {
    found.push(...await discoverWorkday(entry.tenant, entry.host, registry, sniffedSite));
    if (found.some(h => h.jobs > 0)) return { hits: found, careersDeclined };
    // Host may also be wrong; retry across every wd* shard.
    found.push(...await discoverWorkday(entry.tenant, null, registry, sniffedSite));
    if (found.some(h => h.jobs > 0)) return { hits: found.filter(h => h.jobs > 0), careersDeclined };
  }

  // A recognised PLATFORM: verify its descriptor by asking the endpoint once.
  //
  // This is the whole unlock for the dark cluster. Recognising the platform is worth nothing
  // on its own; producing a descriptor and confirming it returns rows is what turns "Cisco is
  // dark" into "Cisco is a Phenom tenant at this endpoint, and here are 40 postings".
  if (fp?.platform) {
    let jobs = null;
    let error = null;
    if (fp.descriptor) {
      await politePause();
      const probed = await probePlatformDescriptor(fp.descriptor);
      jobs = probed.jobs;
      error = probed.error;
    }
    return {
      hits: [{
        ats: fp.descriptor ? 'httpjson' : 'unread_platform',
        platform: fp.platform,
        platform_params: fp.platform_params,
        descriptor: fp.descriptor,
        token: fp.token,
        jobs,
        via: 'platform fingerprint',
        found_in: fp.via_source,
        unread_reason: fp.unread_reason,
        probe_error: error,
        confidence: jobs && jobs >= 5 ? 'high' : 'low',
      }],
      careersDeclined,
    };
  }

  if (fp) {
    // Verify the fingerprint so it carries a real job count. Without one it sorted last
    // under `(b.jobs ?? -1)`, the single highest-evidence signal we have, ranked below
    // a token guess that happened to return two postings.
    let jobs = null;
    let verified = null;
    if (fp.ats === 'workday' && fp.tenant) {
      // The verified hit carries the `host` that actually answered, and it used to be
      // thrown away in favour of `jobs` alone. `registryBlock` had a fallback for the
      // missing host; the --repair patch path did not, so `Object.assign(row, patch)` set
      // `host: undefined`, JSON.stringify dropped the key, and the proposed registry row
      // lost the field the Workday adapter builds its URL from. A merged patch would have
      // turned a dark employer into a crashing one.
      const wd = await discoverWorkday(
        fp.tenant, fp.host ?? null, registry, sniffedSite);
      if (wd.length) { jobs = wd[0].jobs; verified = wd[0]; }
    } else {
      for (const p of PROBES.filter(p => p.ats === fp.ats)) {
        await politePause();
        const r = await probe(p.url(fp.token), { method: p.method, body: p.body });
        if (!r.ok) continue;
        const n = countJobs(p.ats, r.text);
        if (n != null && n > 0) { jobs = n; break; }
      }
    }
    found.push({
      ...fp, ...(verified ?? {}), jobs,
      via: 'careers-page fingerprint', found_in: fp.via_source,
      confidence: jobs ? 'high' : 'low',
    });
  }

  for (const token of tokensToTry(name, entry, fp?.token)) {
    for (const p of PROBES) {
      await politePause();
      const r = await probe(p.url(token), { method: p.method, body: p.body });
      if (!r.ok) continue;
      const n = countJobs(p.ats, r.text);
      if (n == null) continue;
      // A 200 with an EMPTY list is not evidence of anything. SmartRecruiters and
      // Workable answer 200 with an empty array for any token at all, so counting
      // those as hits made every unknown company "match" them, and produced a
      // suggestion to move Cisco off Workday onto a feed returning nothing. A probe
      // that invents matches is worse than no probe.
      if (n === 0) continue;
      // One or two postings is a placeholder board, not the real one, and proposing it is
      // actively harmful, not merely useless.
      //
      // The 2026-08-15 repair run proved this. It proposed moving ServiceNow, Western Digital,
      // Glean, Arista and Uber off their existing entries onto SmartRecruiters tokens that
      // returned exactly ONE posting each. Every one of those companies has hundreds of
      // openings, so a one-posting board is plainly not theirs; SmartRecruiters simply answers
      // for a great many tokens. Merging that PR would have replaced ServiceNow's real Workday
      // configuration with a bogus feed and made a repaired employer LESS visible than a dark
      // one, because a dark feed at least reports itself as dark.
      //
      // `n === 0` was already rejected for exactly this reason; the threshold was just set one
      // posting too low. A proposal that would CHANGE an employer's ats must clear a real bar.
      const PLACEHOLDER_MAX = 2;
      if (n <= PLACEHOLDER_MAX && !(p.ats === entry?.ats && token === entry?.token)) continue;   // the board it already reads is no placeholder
      found.push({ ats: p.ats, token, jobs: n, via: 'token probe', confidence: n >= 5 ? 'high' : 'low' });
    }
  }

  // De-duplicate, best first. A careers-page fingerprint outranks a token guess even
  // when the guess found more postings: the fingerprint came from the employer's own
  // page saying where its board is, and a token guess that returns postings can easily
  // be a DIFFERENT company whose name collides.
  const seen = new Set();
  const rank = f => (f.via === 'careers-page fingerprint' ? 1 : 0);
  const hits = found.filter(f => {
    const k = `${f.ats}:${f.token}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).sort((a, b) => rank(b) - rank(a) || (b.jobs ?? -1) - (a.jobs ?? -1));
  return { hits, careersDeclined };
}

function registryBlock(name, hit) {
  const id = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  // `sites: []` rather than the old literal placeholder `['__CITY__, CA']`.
  //
  // companyHasInBoxSite() classifies "__CITY__, CA" as NOT in box, so any entry pasted
  // verbatim from this tool was skipped by every subsequent scout run, discovered,
  // added, and silently never fetched. An empty array is the documented "unknown, fetch
  // it and let the job-level gate decide", which is exactly right for a new employer.
  const sites = [];
  if (hit.ats === 'workday') {
    const tenant = hit.tenant ?? hit.token;
    const shard = hit.shard ?? (hit.host ? String(hit.host).split('.')[1] : null) ?? 'wd1';
    const site = hit.site ?? 'External';
    return JSON.stringify({
      id, name, ats: 'workday',
      host: hit.host ?? `${tenant}.${shard}.myworkdayjobs.com`,
      tenant, site, sites, tier: 3, confidence: hit.confidence ?? 'medium', tracks: ['demand-gen'],
    });
  }
  return JSON.stringify({ id, name, ats: hit.ats, token: hit.token, sites, tier: 3, confidence: hit.confidence, tracks: ['demand-gen'] });
}

/**
 * Merge discovered location facets into a registry, without mutating the original.
 *
 * Exported so the suite can prove the promotion path works. It previously lived inline in the
 * `--facets` branch beside a copy of the repair branch's merge loop, which referenced three
 * variables that branch does not declare: `--facets --emit-patch` threw ReferenceError before
 * writing anything, and nothing had ever called it, because discover.yml had no facets mode.
 *
 * An unknown id is skipped rather than invented. A facet patch names a tenant we already read;
 * creating a row from one would put an employer in the registry with a location parameter and
 * no board behind it.
 */
export function applyFacetPatches(registry, patches) {
  const patched = JSON.parse(JSON.stringify(registry));
  for (const p of patches) {
    const row = patched.companies.find(c => c.id === p.id);
    if (row) row.location_facets = p.location_facets;
  }
  return patched;
}

export async function main(argv = process.argv.slice(2)) {
  const opt = (n, d = '') => (argv.find(a => a.startsWith(`--${n}=`)) || `=${d}`).split('=').slice(1).join('=');
  const flag = n => argv.includes(`--${n}`);
  if (flag('facets')) {
    const registry = JSON.parse(await readFile(join(HERE, 'registry', 'companies.json'), 'utf8'));
    const only = opt('only', '').split(',').filter(Boolean);
    let targets = registry.companies.filter(c => c.ats === 'workday');
    if (only.length) targets = targets.filter(c => only.includes(c.id));

    // "Selected zero rows" is a failing exit (plan 61 WP-0.6b).
    if (!targets.length) {
      console.error(`--facets selected 0 Workday tenants (--only=${only.join(',') || '(none)'}). Nothing was probed.`);
      return 2;
    }
    console.log(`Probing location facets for ${targets.length} Workday tenant(s)\n`);
    console.log('A tenant that does not recognise a facet name returns the GLOBAL board rather');
    console.log('than an error, so nothing here is trusted until a scout run measures it.\n');

    const patches = [];
    for (const c of targets) {
      await politePause();
      const r = await discoverWorkdayFacets(c);
      if (!r.ok) { console.log(`✗ ${c.id.padEnd(20)} ${r.error}`); continue; }
      const best = r.candidates[0];
      if (!best || !best.matched.length) {
        /**
         * Report the tenant's OWN vocabulary, not our verdict about it.
         *
         * "no in-box location facet offered (saw: jobFamilyGroup, workerSubType, timeType,
         * locationMainGroup)" supports exactly one next step, which is guessing. Ten of twelve
         * tenants answered that on 2026-08-19, so it was ten dead ends in one run. Printing the
         * VALUES turns each one into a decision: locationMainGroup carrying "Americas" is
         * useless to her and locationMainGroup carrying "San Jose" is the entire answer, and
         * the two were indistinguishable in the old line.
         */
        console.log(`,  ${c.id.padEnd(20)} no in-box value in any location facet`);
        for (const cand of r.candidates) {
          const sample = cand.all_values.slice(0, 8)
            .map(v => `${v.descriptor} (${v.count ?? '?'})`).join(', ');
          console.log(`      ${cand.param}: ${cand.total_values} value(s), ${sample}`);
        }
        if (!r.candidates.length) {
          console.log(`      no facet looked like a place at all. Offered: ${r.non_location_facets.join(', ') || 'nothing'}`);
        }
        continue;
      }
      const values = best.matched.map(v => v.id);
      const total = best.matched.reduce((n, v) => n + (v.count ?? 0), 0);
      console.log(`✓ ${c.id.padEnd(20)} ${best.param} (${best.granularity}), ${best.matched.length} in-box value(s), ~${total} postings`);
      for (const v of best.matched.slice(0, 6)) console.log(`      ${v.descriptor}  ${v.id}  (${v.count ?? '?'})`);
      patches.push({ id: c.id, location_facets: { param: best.param, values, granularity: best.granularity } });
    }

    if (patches.length) {
      console.log('\nRegistry patch to paste (each object merges into its existing entry):\n');
      console.log(JSON.stringify(patches, null, 2));
    }
    // Same reasoning as --repair --emit-patch: write it into a branch so a human reviews a
    // diff rather than transcribing JSON. Facets are a registry change like any other, and
    // the next scout run measures whether each one actually held, an ignored facet reports
    // itself as `facets_ignored` in health.json and falls back to the full-depth board, so a
    // wrong patch here degrades to the previous behaviour rather than to silence.
    /**
     * This condition used to also test `merges`, `platforms` and `candidateProposals`, and
     * then apply the merge loop, all four of which belong to the `--repair` branch below and
     * are declared inside it. In this branch they are simply undefined names, so
     * `--facets --emit-patch` threw `ReferenceError: merges is not defined` before writing
     * anything, every time it was run.
     *
     * It had never been run. discover.yml offered `repair` and `discover` and no facets mode,
     * so the one path that promotes a discovered location facet into the registry could not be
     * reached from anywhere, and the nine truncating Workday employers stayed truncated. Same
     * shape as the health.json passthrough: the capability was built and the last inch was
     * missing, and both were invisible because nothing ever asked for the result.
     *
     * A facets run applies facets. Merges are the repair path's business.
     */
    if (flag('emit-patch') && patches.length) {
      const patched = applyFacetPatches(registry, patches);
      patched.updated = new Date().toISOString().slice(0, 10);
      await writeFileAtomic(join(HERE, 'registry', 'companies.json'), JSON.stringify(patched, null, 2) + '\n', 'utf8');
      await mkdir(dataPath('repairs'), { recursive: true });
      await writeFileAtomic(
        dataPath('repairs', 'facets-latest.json'),
        JSON.stringify({ generated_at: new Date().toISOString(), patches }, null, 2) + '\n', 'utf8');
      console.log(`\nWrote ${patches.length} location facet(s) into the registry for review.`);
    }
    console.log('\nNothing was committed. After pasting, the next scout run measures whether each');
    console.log('facet actually held and reports `facets_ignored` in health.json if it did not.');
    return 0;
  }

  if (flag('repair')) {
    const registry = JSON.parse(await readFile(join(HERE, 'registry', 'companies.json'), 'utf8'));
    let health = {};
    try { health = await loadData('health'); } catch { /* first run */ }
    const failed = new Set((health.failures ?? []).map(f => f.company));

    // `manual_search` is no longer excluded.
    //
    // It used to be, on the reasoning that Meta/Google/Apple-scale employers "will never
    // expose a feed", which made the twelve highest-value rows in the registry the twelve
    // rows the repair loop was guaranteed never to look at. Several of them are ordinary
    // ATS boards behind a custom careers skin (Pinterest, Navan) or a Workday tenant under
    // a non-obvious name (Samsung), and one probe each would have found them.
    //
    // The genuinely feedless ones cost one cheap fingerprint attempt per monthly run, and
    // they are re-probed rather than assumed permanent. `httpjson` employers are handled by
    // probe.mjs instead, which understands descriptors.
    // `--only=cisco,servicenow` so a single suspect employer can be re-probed in two minutes
    // instead of a fifty-minute sweep. The facets path already had this; the repair path did
    // not, which made every question about one employer cost a full run.
    const onlyIds = opt('only', '').split(',').map(s => s.trim()).filter(Boolean);
    let targets = registry.companies.filter(c =>
      c.ats !== 'httpjson' && (c.confidence === 'unverified' || failed.has(c.id) || c.ats === 'manual_search'));
    if (onlyIds.length) targets = registry.companies.filter(c => onlyIds.includes(c.id));
    // "Selected zero rows" is a failing exit (plan 61 WP-0.6b) when the operator NAMED employers and
    // none exist. An unfiltered selection that is empty is the one healthy steady state (nothing
    // is unverified, failing or manual), so it says so and exits clean.
    if (!targets.length) {
      if (onlyIds.length) {
        console.error(`--repair --only=${onlyIds.join(',')} matched 0 registry rows. Nothing was probed.`);
        return 2;
      }
      console.log('--repair: no employer is unverified, failing or manual_search. Nothing to repair.');
      return 0;
    }

    const patches = [];
    // Acquisitions found while repairing. A different KIND of change from a token patch,
    // so it is collected separately and applied separately.
    const merges = [];
    // Employers whose PLATFORM we identified. Either there is no reader yet, or the
    // descriptor did not verify. Both are findings that name the next move, unlike 'dark'.
    const platforms = [];
    // Testable descriptors for probe.yml to grade. Never written to the live registry.
    const candidateProposals = [];
    /**
     * A wall-clock budget, for the same reason the Workday adapter has one.
     *
     * Measured 2026-08-15: a full repair over ~40 employers spent more than 35 minutes still
     * inside its first step. `discoverWorkday` probes up to 140 host/site combinations per
     * tenant at a 200-400ms polite pause, so a handful of slow tenants is enough to run past
     * `timeout-minutes`. When that happens the runner cancels the job and **every patch found
     * so far is lost**, the same shape as the cancelled-scout failure this repo already
     * documents, where nothing is written and the run reports as an outage rather than as
     * partial progress.
     *
     * So the loop stops itself with time to spare and emits what it has. A partial repair that
     * fixes six employers is worth six employers; a cancelled one is worth nothing.
     */
    const DEADLINE_MS = Number(opt('max-ms', '') || 0) || 30 * 60_000;
    const startedAt = Date.now();
    let abandoned = 0;

    console.log(`Re-probing ${targets.length} entries (unverified, failed last run, or feedless)`);
    console.log(`Budget ${Math.round(DEADLINE_MS / 60000)} minutes, whatever is found by then is emitted.\n`);
    /**
     * The placeholder floor, applied at the ONE choke point instead of in each branch.
     *
     * The 2026-08-15 run proposed moving ServiceNow, Western Digital, Glean, Arista and Uber
     * onto SmartRecruiters tokens returning exactly one posting each. That floor was then
     * added, but only inside the token-probe loop, so the careers-page fingerprint path
     * could still emit a one-posting board, and the fingerprint path is the one that RANKS
     * FIRST. Guarding the cheaper path and leaving the trusted path open is not a guard.
     *
     * A patch that would change an employer's `ats`, `token`, `host` or `site` has to clear a
     * real bar, whatever found it. A board below the floor is reported, never proposed.
     */
    const REPAIR_MIN_POSTINGS = 3;

    /**
     * Is this board already some OTHER registry row's board? Returns that row's id.
     *
     * The 2026-08-16 run found the case the placeholder floor cannot: `careers.juniper.net`
     * now names `hpe.wd5.myworkdayjobs.com / Jobsathpe`, because HPE acquired Juniper. The
     * fingerprint was correct about what the page says and the board returned 20 real
     * postings, so every existing guard passed it. Merging it would have pointed the
     * `juniper` row at the board the `hpe` row already reads, and she would have seen every
     * HPE requisition twice under two employer names.
     *
     * An acquisition or a shared board is a registry-composition decision. It is not a token
     * repair, and it must not arrive disguised as one.
     */
    const ownedByAnother = (selfId, hit) => ownerOfBoard(registry, selfId, hit);

    for (const c of targets) {
      if (Date.now() - startedAt > DEADLINE_MS) { abandoned++; continue; }
      const { hits, careersDeclined } = await discoverOne(c.name, c.careers_url, c, registry);
      if (careersDeclined?.dead_careers_url) {
        // A DIFFERENT fact from a robots decline, and conflating them sends the next
        // session in the opposite direction: "they told us not to" versus "the URL in our
        // registry is wrong". This one is a registry defect and is fixable.
        console.log(`-   ${c.id.padEnd(18)} careers_url is DEAD (${careersDeclined.reason}).`);
        console.log('                       The registry URL is wrong; nothing was read from that page.');
      } else if (careersDeclined) {
        // Recorded, not acted on. The employer's page said no; their ATS board is a different
        // host with its own robots.txt, and it was probed. See the note in discoverOne.
        console.log(`-   ${c.id.padEnd(18)} robots.txt declines their CAREERS PAGE, so no fingerprint.`);
        console.log('                       The board itself is a different host and was still probed.');
      }
      const current = hits.find(h => h.ats === c.ats
        && (h.ats === 'workday' ? (h.host === c.host && h.site === c.site) : h.token === (c.token ?? c.tenant)));
      if (current?.jobs > 0) {
        console.log(`✓ ${c.id.padEnd(20)} confirmed, ${c.ats}/${current.token}, ${current.jobs} postings`);
      } else if (hits.some(h => h.ats === 'unread_platform' && h.platform === 'eightfold')) {
        // Eightfold is not unread: this repo SHIPS an adapter for it. It only ever looked
        // unread because the platform fingerprinter reports a platform name while the
        // registry wants `host` and `domain`. Recognising a platform we can already read and
        // then filing it as "no reader" would be a self-inflicted hole.
        const e = hits.find(h => h.platform === 'eightfold');
        const host = e.platform_params?.host;
        const domain = host ? String(host).replace(/^(?:explore\.jobs|jobs|careers)\./, '') : null;
        if (!host) {
          console.log(`PLAT ${c.id.padEnd(19)} is an eightfold tenant but no host was captured.`);
        } else {
          console.log(`FIX  ${c.id.padEnd(19)} is an eightfold tenant: host=${host} domain=${domain}`);
          patches.push({
            id: c.id, name: c.name,
            was: { ats: c.ats, host: c.host ?? null, site: c.site ?? null, token: c.token ?? null },
            // Eightfold rows are host+domain, and the ADAPTER is already tested and live, so
            // this is an ordinary registry patch rather than a descriptor hypothesis.
            patch: { ats: 'eightfold', host, domain, confidence: 'low' },
            evidence: {
              postings: null, via: 'eightfold platform fingerprint',
              found_in: e.found_in, probed_at: new Date().toISOString(),
              note: 'The adapter is already live and tested. The next scout run measures whether '
                + 'this tenant actually answers, and reports it in the funnel either way.',
            },
          });
        }
      } else if (hits.some(h => h.ats === 'unread_platform')) {
        // Recognised, and we have no reader. That is a DIFFERENT finding from "dark", and it
        // is the actionable one: it names which adapter to write next instead of leaving
        // someone to rediscover the platform from scratch every month.
        const u = hits.find(h => h.ats === 'unread_platform');
        console.log(`PLAT ${c.id.padEnd(19)} is a ${u.platform} tenant, and there is no reader for it yet.`);
        console.log(`                         ${u.unread_reason ?? 'no reason recorded'}`);
        console.log(`                         found via ${u.found_in}. Not dark: identified and unread.`);
        platforms.push({
          id: c.id, name: c.name, platform: u.platform,
          params: u.platform_params, reason: u.unread_reason,
          found_in: u.found_in, probed_at: new Date().toISOString(),
        });
      } else if (hits.some(h => h.ats === 'httpjson' && h.descriptor && (h.jobs ?? 0) >= REPAIR_MIN_POSTINGS)) {
        const best = hits.find(h => h.ats === 'httpjson' && h.descriptor && (h.jobs ?? 0) >= REPAIR_MIN_POSTINGS);
        console.log(`FIX  ${c.id.padEnd(19)} is a ${best.platform} tenant, and its endpoint answered with ${best.jobs} rows.`);
        console.log(`                         ${best.descriptor.endpoint.url}`);
        // A platform descriptor is a HYPOTHESIS, so it goes to candidates.json where probe.yml
        // grades it, NOT into the live registry.
        //
        // The 2026-08-16 run proved why by failing its own validation step: it wrote
        // `ats: httpjson` rows into companies.json and the invariant "a LIVE descriptor entry
        // carries the probe evidence that justified promoting it" rejected them, correctly.
        // A one-shot 20-row check from the repair loop is not that evidence: it sends no
        // prelude, reads one page, and never looks at whether a single row is in her commute
        // box. Promoting on it would be the Amazon global-board mistake with a new coat.
        //
        // So the loop's job ends at "here is a testable descriptor", and the probe's job
        // begins. That is the same division that got Apple and Google promoted honestly.
        candidateProposals.push({
          id: c.id,
          name: c.name,
          tier: c.tier ?? 3,
          careers_url: c.careers_url ?? null,
          platform: best.platform,
          options: [{
            hypothesis: `${best.platform} tenant, discovered by repair on ${new Date().toISOString().slice(0, 10)}`,
            confidence: 'low',
            note: `The careers page fingerprinted as ${best.platform} (${best.found_in}) and the `
              + `endpoint answered with ${best.jobs} rows on a single unpaged request. That is `
              + 'enough to be worth probing and nowhere near enough to promote: no prelude ran, '
              + 'one page was read, and nothing checked whether a single row is in her box.',
            ...best.descriptor,
          }],
        });
      } else if (hits.some(h => h.ats === 'httpjson' && h.descriptor)) {
        // Identified, descriptor built, endpoint did not answer as expected. Say exactly what
        // it said: that is one edit away from working, and it is invisible if only counted.
        const h = hits.find(x => x.ats === 'httpjson' && x.descriptor);
        console.log(`NEAR ${c.id.padEnd(19)} is a ${h.platform} tenant and the descriptor did not verify:`);
        console.log(`                         ${h.descriptor.endpoint.url}`);
        console.log(`                         ${h.probe_error ?? 'no error recorded'}`);
        platforms.push({
          id: c.id, name: c.name, platform: h.platform, params: h.platform_params,
          reason: `descriptor built but did not verify: ${h.probe_error ?? 'no error recorded'}`,
          descriptor: h.descriptor, found_in: h.found_in, probed_at: new Date().toISOString(),
        });
      } else if (hits.some(h => (h.jobs ?? 0) >= REPAIR_MIN_POSTINGS && !ownedByAnother(c.id, h))) {
        const best = hits.find(h => (h.jobs ?? 0) >= REPAIR_MIN_POSTINGS && !ownedByAnother(c.id, h));
        console.log(`FIX ${c.id.padEnd(20)} registry says ${c.ats}/${c.token ?? `${c.host} ${c.site}`}. Found:`);
        for (const h of hits.slice(0, 3)) {
          console.log(`    ${h.ats}  ${h.ats === 'workday' ? `host=${h.host} site=${h.site}` : h.token}, ${h.jobs ?? '?'} postings`);
        }
        // Emit the exact JSON to paste, preserving everything the entry already knows.
        if (best.ats === 'workday') {
          console.log(`    PATCH ${c.id}: "host": "${best.host}", "site": "${best.site}", "confidence": "${best.confidence}"`);
        } else {
          console.log(`    PATCH ${c.id}: "ats": "${best.ats}", "token": "${best.token}", "confidence": "${best.confidence}"`);
        }
        // Machine-readable, so the workflow can turn this into a reviewable pull request
        // instead of a human transcribing JSON out of a run summary. The EVIDENCE travels
        // with the patch: a reviewer approving a token change should see the posting count
        // and sample titles that justify it, not just a new string.
        patches.push({
          id: c.id,
          name: c.name,
          was: best.ats === 'workday'
            ? { ats: c.ats, host: c.host, site: c.site }
            : { ats: c.ats, token: c.token ?? c.tenant ?? null },
          patch: best.ats === 'workday'
            ? { ats: 'workday', host: best.host, tenant: best.tenant ?? c.tenant, site: best.site, confidence: best.confidence }
            : { ats: best.ats, token: best.token, confidence: best.confidence },
          evidence: {
            postings: best.jobs ?? null, via: best.via,
            ...(best.found_in ? { found_in: best.found_in } : {}),
            probed_at: new Date().toISOString(),
          },
        });
      } else if (hits.some(h => (h.jobs ?? 0) > 0 && ownedByAnother(c.id, h))) {
        const taken = hits.find(h => (h.jobs ?? 0) > 0 && ownedByAnother(c.id, h));
        const owner = ownedByAnother(c.id, taken);
        const ownerRow = registry.companies.find(x => x.id === owner);
        console.log(`MERGE ${c.id.padEnd(18)} its careers page now names \`${owner}\`'s board.`);
        console.log(`                         ${taken.ats} ${taken.ats === 'workday' ? `${taken.host} ${taken.site}` : taken.token}, ${taken.jobs} posting(s).`);
        console.log('                         This is an acquisition or a shared board, so the right change is a MERGE,');
        console.log('                         not a token patch. Two rows on one board would show her every requisition');
        console.log('                         twice, under two employer names, with two pick codes.');
        // Emitted as a typed proposal rather than only a log line. The previous version
        // rejected the patch and said why, which was correct and left a human to do the work
        // by hand every time. A merge is a mechanical change with one judgement in it (is this
        // really an acquisition), so the run should do the mechanics and leave the judgement.
        const carried = (c.sites ?? []).filter(x => !(ownerRow?.sites ?? []).includes(x));
        merges.push({
          id: c.id,
          name: c.name,
          merged_into: owner,
          was: c.ats === 'workday' ? { ats: c.ats, host: c.host, site: c.site } : { ats: c.ats, token: c.token ?? null },
          carries_sites: carried,
          evidence: {
            board: taken.ats === 'workday' ? `${taken.host}/${taken.site}` : `${taken.ats}:${taken.token}`,
            postings: taken.jobs ?? null,
            via: taken.via,
            ...(taken.found_in ? { found_in: taken.found_in } : {}),
            probed_at: new Date().toISOString(),
          },
        });
        if (carried.length) {
          console.log(`                         MERGE would carry ${carried.length} office(s) across: ${carried.join(', ')}.`);
        }
      } else if (hits.some(h => (h.jobs ?? 0) > 0)) {
        // Below the floor. Named rather than swallowed: "a board answered with one posting"
        // and "nothing answered at all" are different facts, and only the second one means
        // the employer has no public board.
        console.log(`LOW  ${c.id.padEnd(19)} a board answered but below the ${REPAIR_MIN_POSTINGS}-posting floor, so nothing is proposed:`);
        for (const h of hits.filter(x => (x.jobs ?? 0) > 0).slice(0, 3)) {
          console.log(`                         ${h.ats} ${h.ats === 'workday' ? `${h.host} ${h.site}` : h.token}: ${h.jobs} posting(s) (${h.via})`);
        }
      } else {
        console.log(`DARK ${c.id.padEnd(19)} no ATS feed answered with real postings.`);
      }

      /**
       * And regardless of what happened above, offer the UNIVERSAL rung-3 candidate.
       *
       * Not a consolation prize. JobPosting JSON-LD plus an XML sitemap is what Google for Jobs
       * requires, so every employer that wants to be findable already publishes it, whatever ATS
       * they bought. Twenty-three employers were dark for weeks and not one had ever been tried
       * on it, because the reader existed and was pointed only at the seven hardest employers in
       * the registry.
       *
       * Offered to anything not CONFIRMED working, including the ones we just identified by
       * platform: a standards-based read we can grade beats a vendor descriptor we cannot.
       */
      if (!(current?.jobs > 0) && c.careers_url) {
        const uni = universalJsonLdCandidate(c.careers_url);
        if (uni) {
          console.log(`      + rung-3 candidate offered for ${c.id}: sitemap + JobPosting at ${uni.origin}`);
          candidateProposals.push({
            id: c.id,
            name: c.name,
            tier: c.tier ?? 3,
            careers_url: c.careers_url,
            platform: 'jsonld',
            options: [{
              hypothesis: `rung 3: sitemap enumeration plus schema.org JobPosting markup on ${uni.origin}`,
              confidence: 'low',
              note: 'Offered automatically because no ATS feed answered. JobPosting JSON-LD on '
                + 'every job page plus an XML sitemap is what Google for Jobs requires, so an '
                + 'employer that wants to be findable publishes it whatever ATS they bought. '
                + 'This costs one probe to settle and needs no vendor-specific work.',
              ...uni,
            }],
          });
        }
      }
    }

    // Apply the patches to a COPY of the registry and write it out, so the workflow can open
    // a pull request whose diff is the change itself. The rule that a wrong token silently
    // written into the registry is worse than a missing one still holds, nothing here
    // touches the working registry, and nothing merges without a human. What changes is that
    // the human's job becomes reviewing a diff rather than transcribing JSON by hand, which
    // is why this has not been run since 2026-08-02 while 25 feeds stayed dark.
    if (abandoned) {
      console.log(`\n⚠ ${abandoned} employer(s) were not reached before the ${Math.round(DEADLINE_MS / 60000)}-minute budget ran out.`);
      console.log('  They stay exactly as they are and the next run picks them up. Nothing was lost.');
    }

    if (flag('emit-patch') && patches.length) {
      const patched = JSON.parse(JSON.stringify(registry));
      for (const p of patches) {
        const row = patched.companies.find(c => c.id === p.id);
        if (!row) continue;
        Object.assign(row, p.patch);
        // A repaired manual_search row becomes a real feed entry, so the stale fallback
        // fields have to go or scout will keep rendering a bare careers link beside it.
        if (p.was.ats === 'manual_search') delete row.search_template;
      }
      patched.updated = new Date().toISOString().slice(0, 10);
      await writeFileAtomic(join(HERE, 'registry', 'companies.json'), JSON.stringify(patched, null, 2) + '\n', 'utf8');
      await mkdir(dataPath('repairs'), { recursive: true });
      await writeFileAtomic(
        dataPath('repairs', 'latest.json'),
        JSON.stringify({
          generated_at: new Date().toISOString(), patches, merges, platforms, candidates: candidateProposals,
        }, null, 2) + '\n', 'utf8');

      // Merge the platform hypotheses into candidates.json so probe.yml picks them up on its
      // next run without anyone transcribing JSON by hand.
      if (candidateProposals.length) {
        const CAND = join(HERE, 'registry', 'candidates.json');
        let cand = { candidates: [] };
        try { cand = JSON.parse(await readFile(CAND, 'utf8')); } catch { /* first run */ }
        for (const prop of candidateProposals) {
          const existing = cand.candidates.find(x => x.id === prop.id);
          if (existing) {
            // Newest hypothesis first, and never more than a handful of stale ones behind it.
            existing.options = [prop.options[0], ...(existing.options ?? [])].slice(0, 6);
            existing.careers_url ??= prop.careers_url;
          } else {
            cand.candidates.push({
              id: prop.id, name: prop.name, tier: prop.tier,
              careers_url: prop.careers_url, options: prop.options,
            });
          }
        }
        cand.updated = new Date().toISOString().slice(0, 10);
        await writeFileAtomic(CAND, JSON.stringify(cand, null, 2) + '\n', 'utf8');
        console.log(`Wrote ${candidateProposals.length} platform hypothesis/es into candidates.json for probing.`);
      }
      console.log(`\nWrote ${patches.length} patch(es) and ${merges.length} merge(s) into the registry, evidence in`);
      if (platforms.length) {
        console.log(`Identified ${platforms.length} employer(s) by PLATFORM with no working reader yet:`);
        for (const pl of platforms) console.log(`  ${pl.id.padEnd(20)} ${pl.platform}`);
      }
      console.log('data/repairs/latest.json. This is a PROPOSAL on a branch, not a merge.');
    } else if (patches.length) {
      console.log('\nPatches found. Re-run with --emit-patch to write them for review, or paste by hand.');
    }
    return 0;
  }

  const name = opt('name');
  if (!name) {
    console.error('usage: node discover.mjs --name="Company Name" [--url=https://company.com/careers]');
    console.error('       node discover.mjs --repair');
    return 1;
  }
  const registry = JSON.parse(await readFile(join(HERE, 'registry', 'companies.json'), 'utf8'));
  const { hits, careersDeclined } = await discoverOne(name, opt('url'), null, registry);
  if (careersDeclined?.dead_careers_url) {
    console.log(`Note: that careers URL is DEAD (${careersDeclined.reason}), so nothing was read from it.`);
    console.log('This is a REGISTRY defect, not an employer refusing us: find the live careers URL');
    console.log('and any conclusion below about "no feed" is about an error page, not the employer.\n');
  } else if (careersDeclined) {
    console.log(`Note: robots.txt declines automated access to that careers PAGE (${careersDeclined.reason}).`);
    console.log('So there is no fingerprint to read. Any board found below came from a direct probe of');
    console.log('the ATS host, which is a different host with its own robots.txt.\n');
  }
  if (!hits.length) {
    console.log(`No public feed found for "${name}".`);
    console.log('That is a normal outcome for Google/Apple/Meta-scale employers, add them as');
    console.log('ats: "manual_search" with a deep-linked, location-filtered search_template instead.');
    return 0;
  }
  console.log(`Found ${hits.length} candidate feed(s) for "${name}":\n`);
  for (const h of hits) console.log(`  ${h.ats.padEnd(16)} ${h.token.padEnd(24)} ${h.jobs ?? '?'} postings   (${h.via}, ${h.confidence})`);
  console.log(`\nRegistry entry to paste into engine/registry/companies.json:\n`);
  console.log('  ' + registryBlock(name, hits[0]) + ',');
  return 0;
}

/**
 * Only run when invoked directly. Without this, importing anything from this file ran the whole
 * CLI, which is why applyFacetPatches could not be tested at all and the ReferenceError above
 * sat in the one branch nothing could reach.
 */
if (isEntrypoint(import.meta.url)) runAsCommand(main);

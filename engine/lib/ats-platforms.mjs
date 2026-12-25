/**
 * ats-platforms.mjs: the platforms behind the dark employers, and the descriptor each one needs.
 *
 * ## Why 23 employers stayed dark, and it was never their fault
 *
 * The fingerprinter knew six platforms: Greenhouse, Lever, Ashby, Workable, SmartRecruiters and
 * Workday. Every repair run therefore asked one question of every dark employer, "which of these
 * six are you", and every one of them answered "none of the above". The loop then fell back to
 * guessing Workday site paths, which is why eleven employers sat on HTTP 422 for weeks.
 *
 * Large enterprises mostly do not use those six. They use Phenom, Oracle Recruiting Cloud,
 * iCIMS, SuccessFactors, Taleo, Avature, Jobvite or Radancy. Each publishes an unauthenticated
 * JSON endpoint that their own careers page consumes, which is exactly what rule 7 permits and
 * exactly what `httpjson` was built to drive.
 *
 * So the fix is not more Workday guesses. It is a wider vocabulary, and a descriptor template
 * per platform so that recognising a platform immediately produces a working feed rather than
 * a note saying which platform it is.
 *
 * ## Where these shapes came from
 *
 * Read, not recalled, per the standing rule in CLAUDE.md 6b. Endpoint shapes are corroborated
 * against public reference implementations (`kalil0321/ats-scrapers`, which carries 76 working
 * ATS scrapers) and vendor documentation (Oracle's `recruitingCEJobRequisitions` REST API is
 * publicly documented). Nothing here is promoted on that basis alone: every descriptor is a
 * hypothesis until `probe.yml` returns evidence from our own runner, which is the same bar
 * Apple and Google had to clear.
 */

/**
 * How to recognise each platform from an employer's own careers page or its bundles.
 *
 * `capture` names what the pattern's groups mean, so a match produces the parameters the
 * descriptor template needs rather than an opaque string.
 */
export const PLATFORM_FINGERPRINTS = [
  {
    platform: 'oracle_hcm',
    // Oracle Recruiting Cloud. The tenant host and the site number are both in the URL.
    patterns: [
      /https?:\/\/([a-z0-9-]+\.fa\.[a-z0-9-]+\.oraclecloud\.com)\/hcmUI\/CandidateExperience\/[a-z-]+\/sites\/([A-Za-z0-9_]+)/i,
      /https?:\/\/([a-z0-9-]+\.fa\.[a-z0-9-]+\.oraclecloud\.com)\/hcmUI\/CandidateExperience/i,
    ],
    capture: ['host', 'site'],
  },
  {
    platform: 'phenom',
    // Phenom powers a large share of enterprise careers sites. Its tell is the `/widgets`
    // endpoint plus a `ph` bootstrap object; the careers host itself is the tenant.
    patterns: [
      /https?:\/\/([a-z0-9.-]+)((?:\/[a-z]{2})?(?:\/[a-z_]{2,5})?\/search-results)/i,
      /["']ddoKey["']\s*:\s*["']refineSearch["']/i,
      /phApp\s*\.\s*ddo/i,
    ],
    // The search page path is per-tenant too, and the prelude fetches it for a CSRF token.
    // The template assumed `/us/en/search-results`; Arista serves `/search-results`, so the
    // prelude fetched a 404 page, minted no token, and the endpoint answered 403. A token step
    // pointed at a page that does not exist fails silently because it is declared optional.
    capture: ['host', 'search_path'],
  },
  {
    platform: 'icims',
    patterns: [/https?:\/\/(careers-[a-z0-9-]+\.icims\.com)/i, /https?:\/\/([a-z0-9-]+\.icims\.com)/i],
    capture: ['host'],
  },
  {
    // Taleo BEFORE SuccessFactors, and this ordering is load-bearing.
    //
    // BOTH platforms serve a `/careersection/` path, and SuccessFactors was listed first with
    // a host-agnostic path pattern, so it silently claimed every Taleo tenant. Caught by the
    // recognition test on its first run. A vendor HOST is decisive; a shared path is not, so
    // host-specific patterns must always be ordered ahead of path-shaped ones.
    platform: 'taleo',
    patterns: [/https?:\/\/([a-z0-9-]+\.taleo\.net)(?:\/|$)/i],
    capture: ['host'],
  },
  {
    platform: 'successfactors',
    patterns: [
      /https?:\/\/(career[0-9]*\.successfactors\.(?:com|eu))/i,
      // Path-shaped, so it must exclude the other platform that shares the path.
      /https?:\/\/((?!.*taleo\.net)[a-z0-9.-]+)\/(?:sap\/)?careersection\//i,
    ],
    capture: ['host'],
  },
  {
    platform: 'jobvite',
    patterns: [/https?:\/\/jobs\.jobvite\.com\/([a-z0-9-]+)/i, /https?:\/\/([a-z0-9-]+)\.jobvite\.com/i],
    capture: ['token'],
  },
  {
    platform: 'avature',
    patterns: [/https?:\/\/([a-z0-9-]+\.avature\.net)/i],
    capture: ['host'],
  },
  {
    platform: 'radancy',
    // Radancy / TalentBrew. `/search-jobs` with a `tbcdn.talentbrew.com` asset host is the tell,
    // and it is the shape behind most `careers.<co>.com/search-jobs` sites.
    patterns: [/tbcdn\.talentbrew\.com/i, /https?:\/\/([a-z0-9.-]+)\/search-jobs(?:\/|$|\?)/i],
    capture: ['host'],
  },
  {
    platform: 'eightfold',
    patterns: [
      /https?:\/\/([a-z0-9-]+\.eightfold\.ai)\/careers/i,
      /**
       * The WHOLE host, including the `jobs.` or `explore.jobs.` label.
       *
       * This used to capture only what follows that label, which is not a host that serves
       * anything. Measured on EA, 2026-08-23: www.ea.com/careers names
       * `https://jobs.ea.com/careers`, the fingerprint captured host `ea.com`, and the probe
       * duly asked `https://ea.com/api/pcsx/search` and got EA's marketing 404 page, 79,616
       * bytes of it. The registry's own working Eightfold row is host
       * `explore.jobs.netflix.net`, the full hostname, which is what this now returns.
       *
       * The employer DOMAIN is a different question and is answered elsewhere, from the careers
       * URL rather than from the API host, because `nutanix.eightfold.ai` and
       * `apply.careers.microsoft.com` need opposite treatments.
       */
      /https?:\/\/((?:explore\.jobs|jobs)\.[a-z0-9.-]+)\/careers/i,
    ],
    capture: ['host'],
  },
  {
    /**
     * SmartRecruiters, by its own asset and board hosts.
     *
     * There was NO SmartRecruiters fingerprint here at all until 2026-08-18, and its absence
     * is half of the Arista misdiagnosis. Arista embeds SmartRecruiters' job widget from
     * `static.smartrecruiters.com`, which said so plainly and matched nothing; meanwhile a
     * phantom `/job-api/public/search/widgets` path, invented by resolving that widget's own
     * relative literal against arista.com, matched the Phenom PATH signature and won. A
     * platform nobody can recognise loses every tie to one anybody can.
     *
     * The `slug` capture is what a descriptor needs: the board is
     * `api.smartrecruiters.com/v1/companies/{slug}/postings`. Note that that API host declines
     * automated access in its robots.txt and is FINAL (CLAUDE.md rule 8); recognising the
     * platform is still worth doing, because it tells a reader which employer is behind which
     * wall instead of leaving them chasing the wrong vendor.
     */
    platform: 'smartrecruiters',
    patterns: [
      /https?:\/\/(?:static|assets)\.smartrecruiters\.com\//i,
      /https?:\/\/(?:jobs|careers)\.smartrecruiters\.com\/([A-Za-z0-9_-]+)/i,
      /https?:\/\/api\.smartrecruiters\.com\/v1\/companies\/([A-Za-z0-9_-]+)/i,
    ],
    capture: ['slug'],
  },

  /**
   * ── API PATH SIGNATURES, host-independent ────────────────────────────────────────────
   *
   * Everything above recognises a platform by its VENDOR HOSTNAME, and that is why the
   * 2026-08-16 round recognised 1 employer out of 20 while the answer sat in its own evidence
   * file. Every platform here is white-labelled: the customer points `careers.acme.com` at it
   * and the vendor's name disappears from the URL entirely. Microsoft serves Eightfold from
   * `apply.careers.microsoft.com`, Stanford serves Oracle Recruiting from
   * `careersearch.stanford.edu`, Arista serves Phenom from `www.arista.com`. A hostname
   * fingerprint cannot see any of them.
   *
   * What does NOT get white-labelled is the API path. The vendor's own JavaScript calls
   * `/api/favorite_position` or `recruitingCEJobRequisitions` whatever host it is served from,
   * because those paths are the product. So the path is the reliable tell and the host is the
   * parameter, which is the exact inversion of the patterns above.
   *
   * These come LAST, and that ordering is the same load-bearing rule the Taleo comment states:
   * a vendor host is decisive, a path is corroborating. An employer that has already named its
   * platform precisely must not then be re-claimed by a generic path.
   *
   * ## And a path is only evidence if the EMPLOYER serves it
   *
   * A path signature is powerful precisely because it survives white-labelling, which also
   * makes it the easiest thing in this file to fool. Arista, 2026-08-16: a relative literal
   * read out of a third-party widget bundle was resolved against arista.com, producing
   * `https://www.arista.com/job-api/public/search/widgets` for a path that exists nowhere.
   * It matched Phenom below, and two documents plus the ledger carried "Arista is Phenom" for
   * two days while the bundle it came from said SmartRecruiters on its face.
   *
   * `extractApiCandidates` now marks such a row `cross_origin` and probe.mjs keeps it out of
   * the haystack. Nothing in THIS file can tell an invented path from a served one, so the
   * guarantee has to be upstream: never fingerprint a URL the employer was not observed to
   * serve. The example above is the reason that sentence is here.
   */
  {
    platform: 'eightfold',
    patterns: [
      // `favorite_position` is Eightfold's own vocabulary and appears on no other platform.
      /https?:\/\/([a-z0-9.-]+)\/api\/favorite_position/i,
      /https?:\/\/([a-z0-9.-]+)\/api\/apply\/v2\/jobs/i,
    ],
    capture: ['host'],
  },
  {
    platform: 'oracle_hcm',
    patterns: [
      // Oracle Recruiting Cloud's REST resource and its type-ahead sibling, both of which the
      // careers page calls directly and neither of which is namespaced to oraclecloud.com.
      /https?:\/\/([a-z0-9.-]+)\/hcmUI\/CandidateExperience\/[a-z-]+\/sites\/([A-Za-z0-9_]+)/i,
      /https?:\/\/([a-z0-9.-]+)\/(?:hcmRestApi\/resources\/[^/]+\/)?recruitingCE(?:JobRequisitions|SearchAutoSuggestions|JobSearchRecommendations)/i,
      /https?:\/\/([a-z0-9.-]+)\/hcmUI\/CandidateExperience/i,
    ],
    capture: ['host', 'site'],
  },
  {
    platform: 'phenom',
    patterns: [
      // Phenom's search widget endpoint. `/widgets` alone is far too common a word to match on,
      // so this anchors on the full `job-api/.../search/widgets` shape Phenom actually serves.
      /https?:\/\/([a-z0-9.-]+)(\/(?:[a-z-]+\/)?job-api\/(?:public\/)?search\/widgets)/i,
    ],
    // The widgets path is NOT the same on every tenant. Arista serves it at
    // `/job-api/public/search/widgets` and the default template assumed a bare `/widgets`, so
    // recognising the platform correctly would still have produced a 404. When the fingerprint
    // has read the real path out of the employer's own page, that path wins over the default.
    capture: ['host', 'widgets_path'],
  },
];

/**
 * The shared predicate for "what evidence names this employer's platform".
 *
 * NOT YET THE ONLY ONE, and claiming otherwise would be the very defect it exists to fix.
 * probe.mjs uses this; discover.mjs sniffCareersPage still fingerprints raw page text directly
 * and was not migrated. So there are still two readers, now differing in a NEW way: this one is
 * fed extracted URL literals, that one is fed the whole document. Migrating sniffCareersPage is
 * filed as ledger row `fingerprint-two-readers`. Until it lands this says two, because a comment
 * asserting the duplication is gone is worse than the duplication.
 *
 * `discover.mjs` fingerprints the careers page's own TEXT (`sniffCareersPage` calls
 * `fingerprintPlatform(r.text, r.url)`). `probe.mjs` fingerprints only the DISCOVERED
 * ENDPOINTS, and its own comment claims it "reads the discovered endpoints as well as the
 * page text" while the haystack it builds contains no page text at all. Two readers of one
 * question, drifted, one of them documented as doing something it does not do: exactly the
 * failure section 5 of the definition of done names when it says one predicate per question.
 *
 * It matters because a client-rendered careers page keeps its board in an `<a href>` or an
 * `<iframe src>`, and neither is an API endpoint, so neither ever reaches probe.mjs's
 * fingerprint. Measured on the 2026-08-20 evidence: grammarly, navan, ea, westerndigital and
 * tesla all came back `platform_recognised: -` from endpoint-only haystacks.
 *
 * The cross-origin rule is preserved exactly as probe.mjs had it, and it is not a detail:
 * a cross-origin row contributes the URL it was RESOLVED AGAINST, never the URL it resolved
 * to, because the latter is a path we synthesised on the employer's host by hanging a vendor
 * widget's relative literal off the employer's origin. Fingerprinting the synthesised path is
 * how "Arista is Phenom" got into two documents and the ledger.
 */
export function careersEvidenceHaystack({
  pageUrl = '', urlLiterals = [], endpoints = [], weakEndpoints = [], probedCandidates = [],
} = {}) {
  const forFingerprint = e => (e?.cross_origin ? e.resolved_against : e?.url);
  return [
    pageUrl,
    ...urlLiterals,
    ...endpoints.map(forFingerprint),
    ...weakEndpoints.map(forFingerprint),
    ...probedCandidates.map(p => p?.url),
  ].filter(Boolean).join(' ');
}

/**
 * Recognise the platform an employer's page is built on.
 *
 * Ordered: the specific hosted platforms first, and the two shape-only tells (Phenom's
 * `refineSearch`, Radancy's `/search-jobs`) last, because a generic path pattern would
 * otherwise claim a page that has already identified itself precisely.
 */
export function fingerprintPlatform(text, careersUrl = '') {
  const hay = `${careersUrl} ${String(text ?? '')}`;
  for (const f of PLATFORM_FINGERPRINTS) {
    const params = {};
    let raw = null;
    /**
     * Collect from EVERY pattern of the winning platform, not just the first that hits.
     *
     * Arista showed why. Its page carries both `/search-results` (the search page, which the
     * CSRF prelude must fetch) and `/job-api/public/search/widgets` (the endpoint). Returning
     * on the first match captured the search path and lost the widgets path, so the descriptor
     * fell back to a default `/widgets` that Arista does not serve. Two per-tenant parameters,
     * one platform, and stopping early can only ever get one of them.
     *
     * First value wins per key, so pattern order still expresses precedence.
     */
    for (const re of f.patterns) {
      const m = hay.match(re);
      if (!m) continue;
      if (!raw) raw = m[0].slice(0, 120);
      f.capture.forEach((name, i) => { if (m[i + 1] && !params[name]) params[name] = m[i + 1]; });
    }
    if (!raw) continue;
    // A shape-only tell (no captured host) still identifies the platform; fall back to the
    // careers URL's own host, which is the tenant for every platform in this list.
    if (!params.host && !params.token && careersUrl) {
      try { params.host = new URL(careersUrl).host; } catch { /* not a URL */ }
    }
    if (!Object.keys(params).length) continue;
    /**
     * And merge across the OTHER entries for this same platform.
     *
     * Phenom appears twice in this list by design: once host-shaped near the top, once as an
     * API path signature at the bottom. Arista matches the first (its `/search-results` page)
     * and the second (its `/job-api/public/search/widgets` endpoint), and it needs both. The
     * split exists for match ORDERING, not because the two describe different platforms, so
     * recognition must not inherit the split.
     */
    for (const other of PLATFORM_FINGERPRINTS) {
      if (other === f || other.platform !== f.platform) continue;
      for (const re of other.patterns) {
        const m = hay.match(re);
        if (!m) continue;
        other.capture.forEach((name, i) => { if (m[i + 1] && !params[name]) params[name] = m[i + 1]; });
      }
    }
    return { platform: f.platform, ...params, raw };
  }
  return null;
}

/** Description fields joined in document order, so the qualifications parser sees its headings. */
const ORACLE_DESCRIPTION = [
  'ExternalDescriptionStr', 'ExternalResponsibilitiesStr', 'ExternalQualificationsStr',
  'ShortDescriptionStr',
];

/**
 * A ready-to-probe `httpjson` descriptor for a recognised platform, or null.
 *
 * Every one of these is a HYPOTHESIS. It becomes a registry entry only after `probe.yml`
 * returns ids, titles, apply URLs and a location sample from our own runner.
 */
/**
 * The employer's own registrable domain, which is what Eightfold's `domain` parameter wants.
 *
 * Deliberately NOT "strip one label". `nutanix.eightfold.ai` must yield `nutanix.com`, not
 * `eightfold.ai`: on a vendor-hosted tenant the tenant name is the first label and the vendor
 * owns the rest, so the usual registrable-domain rule gives exactly the wrong answer. Whereas
 * `apply.careers.microsoft.com` is the employer's own host and the usual rule is right.
 */
export function registrableDomain(hostOrUrl) {
  if (!hostOrUrl) return null;
  let host = String(hostOrUrl);
  try { host = new URL(hostOrUrl).host; } catch { /* already a bare host */ }
  host = host.replace(/^www\./i, '');
  const VENDORS = /(?:eightfold\.ai|myworkdayjobs\.com|icims\.com|avature\.net|jobvite\.com|taleo\.net|successfactors\.(?:com|eu)|oraclecloud\.com)$/i;
  if (VENDORS.test(host)) {
    const labels = host.split('.');
    // The vendor's BARE domain is not one of its own tenants. `eightfold.ai` has no tenant
    // label at all, and reading its first label as one produced `eightfold.com`, a domain
    // belonging to somebody else, which the live round then sent as the API's `domain`
    // parameter and got 403 for. A tenant host always has a label IN FRONT of the vendor's
    // registrable domain; a bare vendor domain has exactly two.
    if (labels.length <= 2) return host;
    const tenant = labels[0];
    // A vendor's OWN portal is not one of its tenants. `app.eightfold.ai` is Eightfold running
    // its own careers site, and the tenant rule would read it as a customer called "app" and
    // return `app.com`, a domain belonging to someone else entirely. These labels are portal
    // names on every vendor in the list, so they can never be a tenant.
    const PORTAL = /^(?:app|www|careers?|jobs|apply|explore|talent|my|secure|hire)$/i;
    if (!tenant || PORTAL.test(tenant)) {
      return host.split('.').slice(-2).join('.');
    }
    return `${tenant}.com`;
  }
  const parts = host.split('.');
  return parts.length <= 2 ? host : parts.slice(-2).join('.');
}

export function descriptorFor(platform, params = {}) {
  const { host, token, site, site_path: sitePath, widgets_path: widgetsPath, search_path: searchPath } = params;
  switch (platform) {
    case 'oracle_hcm': {
      if (!host) return null;
      const siteNumber = site || 'CX_1';
      return {
        endpoint: {
          url: `https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions`,
          method: 'GET',
          headers: { accept: 'application/json' },
          query: {
            onlyData: 'true',
            expand: 'requisitionList.secondaryLocations,flexFieldsFacet.values',
            // Oracle takes its paging INSIDE the finder string rather than as parameters, so
            // `{offset}` is templated into it. Keyword goes in the same place.
            finder: `findReqs;siteNumber=${siteNumber},limit={size},offset={offset},keyword={term}`,
          },
        },
        // 1200, not 400: the 2026-10-25 probe of two Oracle boards measured Texas Instruments at 893 requisitions
        // and Dell at 510, so a 400 cap read less than half of the first and reported it as a board.
        pagination: { type: 'offset', start: 0, size: 100, max_offset: 1200 },
        map: {
          root: 'items.0.requisitionList',
          total: 'items.0.TotalJobsCount',
          ats_id: ['Id', 'RequisitionNumber'],
          title: ['Title'],
          location: ['PrimaryLocation', 'Location'],
          posted_at: ['PostedDate', 'CreatedOn'],
          description: ORACLE_DESCRIPTION,
          apply_url_template:
            `https://${host}/hcmUI/CandidateExperience/en/sites/${sitePath || siteNumber}/job/{ats_id}`,
        },
        detail: {
          url: `https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails`
            + '?finder=ById;Id={ats_id},siteNumber=' + siteNumber + '&onlyData=true&expand=all',
          // The same four fields the list mapping joins, not just the first. Oracle puts the
          // responsibilities and the qualifications in their own columns, so reading only
          // ExternalDescriptionStr drops the half of the posting that says what the job needs,
          // which is the half the track classifier and the fit score are reading for.
          root: 'items.0',
          description: ORACLE_DESCRIPTION,
        },
      };
    }
    /**
     * Eightfold, which this repo already reads well: `lib/feeds.mjs` has a location-scoped
     * adapter with a page-stride fix that Netflix paid for. What was missing was a way to
     * GRADE a newly recognised Eightfold host, because probe only drives httpjson and jsonld.
     *
     * So this returns the adapter's own endpoint as a descriptor. Its job is to prove the host
     * and domain are right; the production registry row should then be
     * `{ ats: 'eightfold', host, domain, locations: [...] }`, which routes through the tested
     * adapter and gains the location scoping this descriptor does not have.
     */
    /**
     * `route` selects which of Eightfold's TWO routes this descriptor grades.
     *
     * `pcsx` is the primary and the default. `v2` is what a tenant with PCSX disabled falls
     * back to, and it is the only one this function knew until 2026-08-18. The consequence was
     * measured: microsoft (403 "Not authorized for PCSX"), nutanix (404) and app.eightfold.ai
     * (403) were all carried as unreachable on a route that was never the primary one, and the
     * error we were reading is the PRIMARY route's own message arriving on the fallback.
     *
     * Both routes are worth grading separately rather than folded into one descriptor with a
     * fallback, because "which route does this tenant answer on" is the finding, and a
     * descriptor that silently retries elsewhere cannot report it. The live adapter in
     * lib/feeds.mjs does the falling back; the probe's job is to say which one works.
     */
    case 'eightfold': {
      const domain = params.domain || (host ? registrableDomain(host) : null);
      if (!host || !domain) return null;
      const route = params.route ?? 'pcsx';
      const endpoint = route === 'v2'
        ? {
          url: `https://${host}/api/apply/v2/jobs`,
          method: 'GET',
          headers: { accept: 'application/json' },
          query: { domain, start: '{offset}', num: '{size}', exclude_pid: '', sort_by: 'timestamp' },
        }
        : {
          url: `https://${host}/api/pcsx/search`,
          method: 'GET',
          headers: { accept: 'application/json' },
          // No `query` term at all. With no search terms there is no per-term offset cap and
          // no vocabulary blind spot, so `start` walks the whole board and `count` is its true
          // total. This is what dissolves the truncation class rather than raising a cap.
          query: { domain, start: '{offset}', num: '{size}', sort_by: 'timestamp' },
        };
      return {
        endpoint,
        pagination: { type: 'offset', start: 0, size: 50, max_offset: 200 },
        map: {
          /**
           * The two routes nest differently, and the 2026-08-18 probe measured it: pcsx answered
           * HTTP 200 on SIX employers (microsoft, paypal, nvidia, appliedmaterials, lamresearch,
           * hp) and every one was reported `wrong_root` because this said `positions` while
           * pcsx serves `data.positions`. The route was open the whole time.
           *
           * Listed as candidates rather than branched on `route`, because a tenant is free to
           * serve either shape on either route and the first ARRAY found is the rows either way.
           */
          root: ['data.positions', 'positions', 'results'],
          total: ['data.count', 'count', 'total_count', 'total'],
          ats_id: ['id', 'ats_job_id'],
          title: ['name'],
          location: ['locations', 'location'],
          posted_at: ['t_create', 'create_date'],
          description: ['job_description'],
          apply_url: ['canonicalPositionUrl'],
          apply_url_template: `https://${host}/careers?pid={ats_id}&domain=${domain}`,
        },
        location_filter: 'client_side',
        location_filter_note: 'The adapter in lib/feeds.mjs scopes by location and radius; this '
          + 'descriptor exists to grade the host and domain, so it reads unscoped and the geo '
          + 'gate does the filtering. Promote to ats: eightfold, not to this descriptor.',
        eightfold_route: route,
      };
    }
    case 'phenom': {
      if (!host) return null;
      const base = `https://${host}`;
      const searchUrl = `${base}${searchPath || '/us/en/search-results'}`;
      return {
        // Phenom gates `/widgets` on a CSRF token that its own search page mints, which is
        // exactly the prelude-chain shape Apple needed. The token is in a cookie on some
        // tenants and in the page bootstrap on others, so both extractors are declared.
        prelude: [
          { url: searchUrl, method: 'GET', accept_html: true, cookies_only: true, optional: true },
          {
            url: searchUrl,
            method: 'GET',
            accept_html: true,
            extract_html: 'csrfToken',
            extract_cookie: 'ph_csrf',
            header: 'x-csrf-token',
            optional: true,
          },
        ],
        endpoint: {
          url: `${base}${widgetsPath || '/widgets'}`,
          method: 'POST',
          headers: {
            accept: '*/*',
            'content-type': 'application/json',
            origin: base,
            referer: searchUrl,
          },
          body: {
            lang: 'en_us',
            deviceType: 'desktop',
            country: 'us',
            pageName: 'search-results',
            ddoKey: 'refineSearch',
            sortBy: '',
            subsearch: '',
            from: '{offset}',
            jobs: true,
            counts: true,
            all_fields: ['category', 'country', 'state', 'city', 'type'],
            size: '{size}',
            keywords: '{term}',
            global: true,
            selected_fields: {},
            locationData: {},
          },
        },
        pagination: { type: 'offset', start: 0, size: 100, max_offset: params.max_offset ?? 300 },
        map: {
          root: 'refineSearch.data.jobs',
          total: 'refineSearch.data.totalHits',
          ats_id: ['jobId', 'id'],
          title: ['title', 'jobTitle'],
          location: ['cityState', 'location', 'city'],
          posted_at: ['postedDate', 'dateCreated', 'createdAt'],
          description: ['description', 'descriptionTeaser'],
          apply_url: ['applyUrl', 'jobUrl'],
        },
        // The list call carries a teaser of a few hundred characters; the same widgets endpoint answers a `jobDetail` request with the whole
        // posting. Observed on a runner 2026-10-28 (Stanford Health Care R2657765): HTTP 200, `jobDetail.data.job.description` 6,557 characters
        // against the list's 367, and `cityState` for the location. The session prelude above mints the same token the list call uses.
        detail: {
          url: `${base}${widgetsPath || '/widgets'}`,
          method: 'POST',
          headers: { accept: '*/*', 'content-type': 'application/json', origin: base, referer: searchUrl },
          body: { lang: 'en_us', deviceType: 'desktop', country: 'us', pageName: 'job-detail', ddoKey: 'jobDetail', jobId: '{ats_id}', pageType: 'jobDetail' },
          root: 'jobDetail.data.job',
          description: ['description'],
          location: ['cityState'],
        },
      };
    }
    /**
     * iCIMS and Jobvite serve their listings as server-rendered HTML (captures plat-icims-rambus, plat-icims-sri,
     * plat-jobvite-powerint, 2026-10-25: the only response the page asked for was an HTML document, no JSON call at
     * all). The JSON endpoints this function used to template for them had never been observed anywhere, so they
     * are gone. The probe of 2026-10-25 also found NO sitemap for either (every conventional path answered 200 with
     * an HTML page). What both publish is the list as links on an HTML page and a JobPosting JSON-LD block on every
     * requisition page, so the descriptor is the generic JSON-LD reader's (lib/jsonld-feed.mjs) with `link_pages`
     * naming the list pages whose links are the board.
     */
    case 'icims': {
      if (!host) return null;
      return {
        kind: 'jsonld', descriptor_kind: 'jsonld',
        origin: `https://${host}`,
        link_pages: { url: `https://${host}/jobs/search?ss=1&in_iframe=1&pr={page}`, start: 0, max_pages: 15 },
        url_pattern: '/jobs/\\d+/',
        page_query: 'in_iframe=1',
        slug_prefilter: true,
        max_pages_per_run: 400,
      };
    }
    case 'jobvite': {
      if (!token) return null;
      return {
        kind: 'jsonld', descriptor_kind: 'jsonld',
        origin: 'https://jobs.jobvite.com',
        link_pages: { urls: [`https://jobs.jobvite.com/${token}/jobs`] },
        url_pattern: `/${token}/job/[A-Za-z0-9]+`,
        slug_prefilter: false,
        max_pages_per_run: 400,
      };
    }
    /**
     * Breezy, Rippling and JazzHR (captures plat-breezy-sunpower, plat-rippling-aerospike, plat-jazzhr-ouster, 2026-10-25) show
     * server-rendered or Next.js pages whose list is links, and no list JSON call. Each posting page is the employer's own
     * JobPosting markup, so they take the same route as iCIMS and Jobvite: the links on the list page are the board and the
     * generic JSON-LD reader reads each posting. The route is a hypothesis the probe grades, and it names which stage failed.
     */
    case 'breezy': {
      if (!token) return null;
      return {
        kind: 'jsonld', descriptor_kind: 'jsonld',
        origin: `https://${token}.breezy.hr`,
        link_pages: { urls: [`https://${token}.breezy.hr/`] },
        url_pattern: '/p/[0-9a-f]{6,}',
        slug_prefilter: false,
        max_pages_per_run: 300,
      };
    }
    case 'rippling': {
      if (!token) return null;
      return {
        kind: 'jsonld', descriptor_kind: 'jsonld',
        origin: 'https://ats.rippling.com',
        link_pages: { urls: [`https://ats.rippling.com/${token}/jobs`] },
        url_pattern: `/${token}/jobs/[0-9a-f-]{20,}`,
        // The posting page has no ld+json; its Next.js blob holds the posting here (observed in the probe of 2026-10-26).
        page_format: 'next_data_job_post',
        post_path: 'props.pageProps.apiData.jobPost',
        slug_prefilter: false,
        max_pages_per_run: 300,
      };
    }
    case 'talentbrew': {
      if (!host || !params.list_path) return null;
      return {
        kind: 'jsonld', descriptor_kind: 'jsonld',
        origin: `https://${host}`,
        // The list is server-rendered: each page carries its jobs as links, and `?p=N` pages it (the posting pages carry the JobPosting block).
        link_pages: { url: `https://${host}${params.list_path}?p={page}`, start: 1, max_pages: 40 },
        url_pattern: '/job/[^/]+/[^/]+/\\d+/\\d+',
        slug_prefilter: false,
        max_pages_per_run: 400,
      };
    }
    case 'json_list': {
      if (!params.url || !params.root || !params.id || !params.title || !params.apply_url) return null;
      const one = v => (v == null ? undefined : [v]);
      return {
        endpoint: { url: params.url, method: 'GET', headers: { accept: 'application/json' } },
        // One request returns the whole board: no search terms, one page.
        use_profile_terms: false,
        pagination: { type: 'page', start: 1, size: 1000, max_pages: 1 },
        map: { root: params.root, ats_id: [params.id], title: [params.title], apply_url: [params.apply_url], ...(params.location ? { location: [params.location] } : {}), ...(params.posted_at ? { posted_at: one(params.posted_at) } : {}), ...(params.description ? { description: one(params.description) } : {}) },
      };
    }
    case 'jazzhr': {
      if (!token) return null;
      return {
        kind: 'jsonld', descriptor_kind: 'jsonld',
        origin: `https://${token}.applytojob.com`,
        link_pages: { urls: [`https://${token}.applytojob.com/apply`] },
        url_pattern: '/apply/[A-Za-z0-9]{6,}/',
        slug_prefilter: false,
        max_pages_per_run: 300,
      };
    }
    // Recognised but not yet driveable. Naming them is still worth doing: "we know what this
    // is and have no reader" is a different, actionable finding from "dark, cause unknown",
    // and it is what tells the next session which adapter to write first.
    case 'successfactors':
    case 'taleo':
    case 'avature':
    case 'radancy':
    case 'eightfold':
      return null;
    default:
      return null;
  }
}

/**
 * The hiring systems a CANDIDATE can name with parameters, and the parameters each one needs.
 *
 * A candidate whose board is not on one of the six simple public boards but IS on a system with a
 * descriptor here carries `ats_hint: "platform"` and a `platform` object `{ kind, ...params }`. The probe
 * (engine/probe-candidates.mjs probePlatform) builds the registry row with `rowForPlatform`, reads it with
 * the sweep's own reader, and the evidence records the exact row that was proven, so what is registered is
 * what was read and nothing else.
 *
 * A kind appears here only once its descriptor has been grounded in a capture of a real board (the request
 * the page itself made), not in recall. Add a kind with its capture run in the commit message.
 */
export const PLATFORM_READERS = {
  oracle_hcm: { required: ['host', 'site'], key: p => p.host },
  jobvite: { required: ['token'], key: p => p.token },
  icims: { required: ['host'], key: p => p.host },
  phenom: { required: ['host'], key: p => p.host },
  eightfold: { required: ['host', 'domain'], key: p => p.host },
  breezy: { required: ['token'], key: p => p.token },
  rippling: { required: ['token'], key: p => p.token },
  jazzhr: { required: ['token'], key: p => p.token },
  // Radancy TalentBrew career sites (captures + a runner observation 2026-10-28: Jabil, PG&E and Stanford Children's list their jobs as server-rendered links under a search-jobs page, and every posting page carries a JobPosting block).
  talentbrew: { required: ['host', 'list_path'], key: p => p.host },
  // An employer's own JSON list of jobs that its careers page fetched (a browser capture saw the request and its row keys): one GET, the whole board.
  json_list: { required: ['url', 'root', 'id', 'title', 'apply_url'], key: p => p.url },
  // Gem's public job-board API (lib/gem-feed.mjs), measured on a runner 2026-10-28; read by its own adapter, not a descriptor.
  gem: { required: ['token'], key: p => p.token },
};

/**
 * The registry row for a platform candidate, or why there is none.
 *
 * Eightfold routes through lib/feeds.mjs's own tested adapter (`{ats:'eightfold', host, domain}`); every other
 * kind is an `httpjson` row whose descriptor comes from `descriptorFor`. Pure, so a test can drive it.
 *
 * @returns {{ok: true, row: object} | {ok: false, error: string}}
 */
export function rowForPlatform(cand, platform = {}) {
  const kind = platform.kind;
  const spec = PLATFORM_READERS[kind];
  if (!spec) return { ok: false, error: `no reader for platform "${kind}"` };
  const missing = spec.required.filter(k => !platform[k]);
  if (missing.length) return { ok: false, error: `platform ${kind} needs ${missing.join(', ')}` };
  const base = { id: cand.id, name: cand.name };
  if (kind === 'eightfold') {
    return { ok: true, row: { ...base, ats: 'eightfold', host: platform.host, domain: platform.domain } };
  }
  if (kind === 'gem') return { ok: true, row: { ...base, ats: 'gem', token: platform.token } };
  const descriptor = descriptorFor(kind, platform);
  if (!descriptor) return { ok: false, error: `descriptorFor(${kind}) returned nothing for ${JSON.stringify(platform)}` };
  return { ok: true, row: { ...base, ats: descriptor.kind === 'jsonld' ? 'jsonld' : 'httpjson', descriptor } };
}

/** Platforms we can recognise but cannot yet read, with the reason stated. */
export const RECOGNISED_BUT_UNREAD = {
  successfactors: 'SAP SuccessFactors careersection. Its JSON lives behind a session-scoped '
    + 'jobsearch endpoint that differs per tenant configuration.',
  taleo: 'Oracle Taleo. Its public feed is a per-tenant careersection RSS or a POST search that '
    + 'needs the tenant organisation code.',
  avature: 'Avature. Portal shapes are configured per customer with no shared endpoint.',
  radancy: 'Radancy TalentBrew. Its /search-jobs/results endpoint returns rendered HTML rather '
    + 'than JSON, so it needs a parser rather than an httpjson descriptor.',
  eightfold: 'Eightfold. This repo HAS an adapter; the registry entry needs host and domain '
    + 'rather than a descriptor. It serves TWO routes: /api/pcsx/search is the PRIMARY and '
    + '/api/apply/v2/jobs is the fallback for a tenant with PCSX disabled. The messages '
    + '"not authorized for pcsx" and "pcsx is not enabled" are the PRIMARY route\'s way of '
    + 'saying it is off, so receiving one from the v2 route means we were on the fallback all '
    + 'along. That is what happened to microsoft (403), nutanix (404) and app.eightfold.ai '
    + '(403), all re-measured on our own runner 2026-08-18. The adapter now tries pcsx first '
    + 'and falls back on that message, deciding on the BODY rather than the status because a '
    + 'tenant may answer 200 with an error.',
};

/**
 * Employer-side walls, measured, with the date and what the server actually said.
 *
 * Recorded so that a later round does not spend itself re-deriving a descriptor that is
 * already correct. Every entry here has been probed with the right host, the right path and
 * the right parameters, and was refused by the employer rather than by a defect of ours.
 *
 * This is deliberately NOT the same as a robots.txt decline, which is a stated wish and final.
 * These are technical gates, and CLAUDE.md 6b says a technical barrier is the job. They stay
 * open questions with a starting point, not closed doors.
 */
export const MEASURED_WALLS = {
  microsoft: {
    platform: 'eightfold', probed: '2026-08-16', status: 403,
    said: '{"message": "Not authorized for PCSX"}',
    reading: 'Host and domain are both right (apply.careers.microsoft.com, microsoft.com). This '
      + 'tenant gates the public jobs route. The next thing to read is what the careers page '
      + 'itself sends with that call: a tenant key or a session header we are not carrying.',
  },
  nutanix: {
    platform: 'eightfold', probed: '2026-08-16', status: 404,
    said: 'an HTML document, not JSON',
    reading: 'The v2 path does not exist on this tenant. Nutanix serves its board from '
      + 'nutanix.eightfold.ai; read that page for the route its own JavaScript calls.',
  },
  arista: {
    platform: 'phenom', probed: '2026-08-16', status: 403,
    said: 'Page not found or access denied!!!',
    reading: 'The per-tenant widgets path and search page are both correct as of this round. '
      + 'Refused anyway, so the CSRF prelude is not producing what this tenant wants.',
  },
  oracle: {
    platform: 'oracle_hcm', probed: '2026-08-16', status: 200,
    said: 'HTML rather than JSON',
    reading: 'careers.oracle.com is a front end, not the API host. Oracle Recruiting tenants '
      + 'serve their REST API from an *.fa.*.oraclecloud.com host; find that host rather than '
      + 'calling the site the browser lands on.',
  },
};

/**
 * A Workday CXS board as an httpjson descriptor, so `probe.mjs` can GRADE one.
 *
 * We have a tested Workday adapter, but probe only drives httpjson and jsonld, so a corrected
 * Workday tenant had no way to earn evidence before being promoted. That gap is why four
 * employers sat on HTTP 422 for weeks: the fix was cheap and unverifiable, so it was never
 * made. Promotion should still write `{ats: 'workday', host, tenant, site}` and route through
 * the real adapter; this exists purely to prove the tenant and site resolve.
 *
 * ## The 422, which is one root cause across every dark Workday employer
 *
 * Our POST body is byte-identical to published reference implementations, so 422 is never a
 * body problem. Workday CXS answers 422 when the `{tenant}/{site}` pair does not resolve, and
 * **the site segment is case sensitive**: Cisco's real site is `Cisco_Careers` and we were
 * sending `at_cisco` at the wrong shard as well.
 *
 * `limit` is pinned at 20 because Workday returns HTTP 400 above it. That is a real bound, not
 * a politeness choice, and a descriptor that declares 100 would fail with a status nobody
 * would connect back to this line.
 */
export function workdayCandidate({ host, tenant, site, maxOffset = 200 }) {
  if (!host || !tenant || !site) return null;
  return {
    endpoint: {
      url: `https://${host}/wday/cxs/${tenant}/${site}/jobs`,
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: { appliedFacets: {}, limit: 20, offset: '{offset}', searchText: '{term}' },
    },
    pagination: { type: 'offset', start: 0, size: 20, max_offset: maxOffset },
    map: {
      root: 'jobPostings',
      total: 'total',
      /**
       * `externalPath` is the id, not `bulletFields.0`.
       *
       * The requisition number reads better, but BOTH URLs a Workday row needs are built from
       * the path: the apply link and the detail call. The enricher templates only `{ats_id}`
       * and the job's own fields, so a descriptor whose id was the requisition number produced
       * a detail URL with a literal `{externalPath}` in it, which is why Cisco and Cohesity
       * both graded `detail_dead` on a list call that had just mapped 20 rows cleanly.
       *
       * The path is stable and unique per requisition, so it loses nothing as an id.
       */
      ats_id: ['externalPath'],
      title: ['title'],
      location: ['locationsText'],
      posted_at: ['postedOn'],
      apply_url_template: `https://${host}/${site}{ats_id}`,
    },
    detail: {
      // Workday's list call carries no description, and `locationsText` rolls several sites up
      // into "2 Locations", which the commute box cannot read at all. The detail call resolves
      // both, so for Workday this is not an enrichment, it is the difference between a scored
      // role and a title.
      url: `https://${host}/wday/cxs/${tenant}/${site}{ats_id}`,
      root: 'jobPostingInfo',
      description: ['jobDescription'],
      location: ['location', 'locations'],
    },
    location_filter: 'client_side',
    location_filter_note: 'Workday CXS filters by facet id, which differs per tenant and which '
      + 'we have not measured for these tenants. Read whole and let lib/geo.mjs filter, capped '
      + 'at the declared offset.',
  };
}

/**
 * A SmartRecruiters board. Unauthenticated, documented, and already an adapter we have.
 *
 * Same reasoning as workdayCandidate: this shape exists so probe can grade a slug before the
 * registry commits to it. Four employers we had recorded as Workday or Greenhouse are really
 * here, including LinkedIn's own requisitions under the slug `LinkedIn3`.
 */
export function smartrecruitersCandidate({ slug, maxOffset = 400 }) {
  if (!slug) return null;
  return {
    endpoint: {
      url: `https://api.smartrecruiters.com/v1/companies/${slug}/postings`,
      method: 'GET',
      headers: { accept: 'application/json' },
      query: { limit: '{size}', offset: '{offset}' },
    },
    pagination: { type: 'offset', start: 0, size: 100, max_offset: maxOffset },
    map: {
      root: 'content',
      total: 'totalFound',
      ats_id: ['id'],
      title: ['name'],
      // A location OBJECT, which is exactly the shape that made the probe report Apple's
      // working filter dead. normaliseLocations handles it; the mapping just has to point at it.
      location: ['location'],
      posted_at: ['releasedDate', 'createdOn'],
      department: ['department.label', 'function.label'],
      employment_type: ['typeOfEmployment.label'],
      apply_url_template: `https://jobs.smartrecruiters.com/${slug}/{ats_id}`,
    },
    detail: {
      url: `https://api.smartrecruiters.com/v1/companies/${slug}/postings/{ats_id}`,
      // The body lives ONLY on the detail call, split across four named sections. Reading one
      // of them is the Oracle mistake: the half that says what the job needs is the half the
      // track classifier and the fit score are reading for.
      root: 'jobAd.sections',
      description: ['jobDescription.text', 'qualifications.text', 'additionalInformation.text'],
    },
    location_filter: 'client_side',
    location_filter_note: 'The postings endpoint takes no location parameter, so the board is '
      + 'read whole to the declared offset cap and lib/geo.mjs does the filtering.',
  };
}

/**
 * The UNIVERSAL fallback: a rung-3 descriptor for any employer with a careers page.
 *
 * ## Why this outranks every vendor descriptor in this file
 *
 * Everything above is per-vendor: recognise Phenom, write a Phenom descriptor; recognise
 * Oracle, write an Oracle descriptor. That converges one platform at a time and needs a runner
 * round trip per guess, and it was the wrong altitude to work at. On 2026-08-16, twenty-three
 * employers had been dark for weeks and **not one of them had ever been tried on rung 3**,
 * while a tested, platform-independent rung-3 reader sat in the repo pointed only at the seven
 * hardest employers in the registry.
 *
 * Rung 3 is not a fallback in the sense of being worse. It is a STANDARD, and it is the one
 * every employer already implements:
 *
 * > "Two things get your listings onto Google for Jobs: JobPosting structured data (JSON-LD)
 * > on every job page, and XML sitemaps."
 *
 * Any employer that wants to be findable has both, because Google for Jobs is where candidates
 * look. That is true of Cisco and of a fifty-person startup, and it is true regardless of which
 * ATS they bought. So the vendor descriptors above are the OPTIMISATION (one list call instead
 * of one fetch per requisition) and this is the general answer.
 *
 * Deliberately permissive on `url_pattern`. The sitemap ranker already picks the jobs sitemap,
 * so most URLs in it are requisitions, and the cost of a URL that is not one is a single fetch
 * that reports "no JobPosting here". The cost of a pattern that is too strict is an employer
 * silently reading as empty, which is the failure mode this whole programme exists to remove.
 */
export function universalJsonLdCandidate(careersUrl, { maxPages = 40 } = {}) {
  if (!careersUrl) return null;
  let origin;
  try { origin = new URL(careersUrl).origin; } catch { return null; }
  return {
    kind: 'jsonld',
    descriptor_kind: 'jsonld',
    origin,
    // Job DETAIL pages across every platform we have seen. Anchored on a path segment so
    // `/careers` (the landing page) does not match while `/careers/12345` does.
    // Verified against real job URLs from Phenom, ServiceNow, Radancy, iCIMS, Oracle HCM,
    // Taleo, Workday, Greenhouse and Google, and against landing, about and blog pages
    // that must NOT match. `jobdetail` and `careersection` are Taleo's shape, which the
    // first version missed because `careersection` is one word rather than `careers` plus
    // a separator.
    // A job-word segment, then a DIGIT somewhere after it. The digit is what separates a
    // requisition from a landing page, and the structural guard is right to insist on it:
    // without one, `/careers/our-team` matches and we spend a fetch on every marketing page
    // the employer publishes. Every real job URL carries a numeric id, verified against nine
    // platforms including Workday's `_R-12345` and Google's leading id.
    //
    // The dash is LAST in the character class on purpose: `[/-.]` reads `-` as a range
    // operator between `/` and `.`, which is out of order and throws at RegExp
    // construction. It threw on the first run of the test that pins this pattern.
    url_pattern: '/(?:jobdetail|careersection|job|jobs|career|careers|position|positions|posting|postings|requisition|opening|openings|vacancy|vacancies|role|roles)[/.-][^?#]*\\d',
    // The title prefilter runs on the slug before any page is fetched. Rung 3 is priced per
    // requisition, so without this a large board is unaffordable.
    slug_prefilter: true,
    max_pages_per_run: maxPages,
    max_sitemaps: 4,
    probe_sample: 5,
    /**
     * Declared, and structurally true of EVERY rung-3 reader.
     *
     * A sitemap has no location parameter. There is nothing to ask for and nothing to get
     * wrong: the reader enumerates the board and the geo gate does the filtering downstream.
     *
     * The promotion guard caught this on its first use, and it was right to. It asks whether a
     * descriptor promoted with no in-box roles in its sample has DECLARED that it reads
     * unfiltered, because the alternative reading is the Amazon mistake, a correct reader
     * pointed at the global board with nobody noticing. Synopsys, Lam Research and Kaiser all
     * sampled 0 in box, which for a rung-3 reader means the five most recently changed pages
     * happened to be elsewhere, not that the filter is broken. Saying `client_side` states
     * that plainly rather than leaving the guard to guess, which is what the flag is for.
     */
    location_filter: 'client_side',
    location_filter_note: 'A sitemap enumeration has no location parameter to send. The board '
      + 'is read whole and lib/geo.mjs does the filtering, so a sample with no in-box rows is '
      + 'a statement about that sample, not about the reader.',
  };
}

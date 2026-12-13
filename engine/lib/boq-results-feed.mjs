/**
 * boq-results-feed.mjs: walk Google's results pages, one request per page of roles.
 *
 * This is the driver around `lib/boq-results.mjs`. It owns the three things a reader should
 * not: which queries and locations to ask for, when to stop paging, and how to say honestly
 * what it did not see.
 *
 * ## The recall filter is named out loud, because it is ours and not the employer's
 *
 * Section 4.7 of the coverage programme makes the point that matters here: **search terms are
 * a recall filter WE impose**, so any in-box role whose title nobody thought to search for is
 * invisible, permanently and silently. The results page takes `location=` server-side, so the
 * honest read is location-scoped with no `q` at all.
 *
 * That is supported and it is what `queries: ['']` means. It is not the default only because
 * of cost: an unfiltered Mountain View read is thousands of roles at about twenty per request
 * against a page over a megabyte, twice a day. So the default asks a small set of BROAD terms
 * that span her six tracks at the root, and every query records the total the server reported
 * beside what we actually read, so the gap between them is in `data/health.json` rather than
 * in nobody's head. A recall filter that reports its own size is a different thing from one
 * that does not.
 *
 * ## Why pagination does not trust the total
 *
 * `total` is recognised, not indexed (see `boq-results.mjs`), so it can be wrong. The walk
 * therefore stops on its own evidence: a page that yields no requisition id we have not
 * already seen ends that query. The total is used to REPORT truncation and to assert against
 * The coach's measured 205, never to decide when to stop. A misrecognised total costs a wrong
 * warning; a walk that trusted it would cost roles.
 */

import { extractAfInitData } from './endpoint-discovery.mjs';
import { extractBoqResults, resultsUrl } from './boq-results.mjs';
import { extractBoqPosting } from './boq-posting.mjs';
import { robotsGate } from './net-client.mjs';

/**
 * Read an employer's board off its server-rendered results page.
 *
 * @param {object} c            the registry row
 * @param {object} opts
 * @param {Function} fetchText  injected text fetcher
 * @param {Function} job        the normalised-row builder
 * @param {object} deps         classifyLocation and VERDICT, injected so geo stays one module
 */
export async function listViaBoqResults(c, opts, fetchText, job, deps) {
  const d = c.descriptor ?? {};
  const origin = d.origin ?? `https://${c.host ?? ''}`;
  const path = d.path ?? '/about/careers/applications/jobs/results';
  const queries = d.queries?.length ? d.queries : [''];
  const locations = d.locations?.length ? d.locations : [''];
  /**
   * One page per query, and structurally so.
   *
   * `no_page` is not a cap that could be raised: it forces `maxPages` to 1, so the loop below
   * cannot run a second iteration whatever the descriptor says. That is deliberate. This mode
   * exists only because an employer declined the PAGINATED route and permitted the query-only
   * one, and a mode that could quietly start paginating would be walking the declined route
   * with a different URL. The enforcement has to live in code, not in a comment.
   */
  const noPage = d.no_page === true;
  const maxPages = noPage ? 1 : (d.max_pages_per_query ?? 12);
  const pageBudget = d.max_pages_total ?? 60;
  const params = d.params ?? {};

  // robots.txt gates this exactly as it gates the sitemap path. The programme's spine is that
  // a technical barrier is ours to route around and a stated wish is not, and this is the
  // stated-wish check.
  /**
   * TWO robots checks, and the second one is the one that matters most.
   *
   * The first is the ordinary gate: the exact URL this run will request.
   *
   * The second exists because a robots.txt rule is a path-and-query PREFIX, so whether it
   * matches depends on the ORDER the parameters happen to be serialised in. Google declines
   * `/about/careers/applications/jobs/results?page=`. Build the URL with `q` first and the
   * request becomes `results?q=marketing&page=1`, which does not begin with that prefix and
   * sails through the gate while walking precisely the route the employer declined. The suite
   * caught it the hour the query-only mode was written.
   *
   * That is the override dressed up, and CLAUDE.md names it. So an adapter that intends to
   * PAGINATE also asks about the canonical paginated shape, with `page` first and nothing else
   * in front of it, and refuses if that is declined however the real URL happens to serialise.
   * An employer who declines pagination is not agreeing to it in a different parameter order.
   */
  const firstUrl = resultsUrl({
    origin, path, q: queries[0] ?? '', location: locations[0] ?? '', page: 1, params, noPage,
  });
  const gate = await robotsGate(firstUrl, { fetchText });
  if (gate.verdict === 'disallowed') {
    return { ok: false, status: 0, robots: gate, error: `robots.txt disallows this path: ${gate.reason}`, jobs: [] };
  }
  if (!noPage) {
    const canonical = new URL(path, origin);
    canonical.searchParams.set('page', '1');
    const pageGate = await robotsGate(canonical.toString(), { fetchText });
    if (pageGate.verdict === 'disallowed') {
      return {
        ok: false, status: 0, robots: pageGate,
        error: 'robots.txt disallows PAGINATING this path: ' + pageGate.reason
          + '. The URL this run would have sent puts other parameters before `page`, so it does not '
          + 'literally begin with the disallowed prefix, and reading the board that way would be the '
          + 'decline overridden rather than respected. An employer that permits a single query-scoped '
          + 'request can be read with descriptor `no_page: true`, which is one page per query.',
        jobs: [],
      };
    }
  }

  const byId = new Map();
  const perQuery = [];
  let pagesFetched = 0;
  let budgetHit = false;
  let firstError = null;

  for (const location of locations) {
    for (const q of queries) {
      /**
       * `read` counts DISTINCT requisitions for this query, not rows seen.
       *
       * Counting rows was wrong and the suite caught it: when a page parameter past the end
       * re-serves page one, the same four roles are counted twice, so a query that read 4 of a
       * reported 205 reported "read 8". Inflated far enough, `read >= reported` goes true and
       * the truncation notice disappears entirely, which is the exact silence this adapter
       * exists to end. A number compared against the server's total must count the same things
       * the server counted.
       */
      const seenThisQuery = new Set();
      let reported = null, pages = 0, stopped = 'exhausted';
      for (let page = 1; page <= maxPages; page++) {
        if (pagesFetched >= pageBudget) { budgetHit = true; stopped = 'page budget'; break; }
        const url = resultsUrl({ origin, path, q, location, page, params, noPage });
        const r = await fetchText(url);
        pagesFetched++; pages++;
        if (!r.ok) {
          firstError ??= `${url} -> ${r.error ?? `HTTP ${r.status}`}`;
          stopped = `HTTP ${r.status ?? 0}`;
          break;
        }
        const out = extractBoqResults(r.text, {
          extractAfInitData, classifyLocation: deps.classifyLocation, VERDICT: deps.VERDICT,
          origin, now: opts.now,
        });
        if (out.total != null) reported = Math.max(reported ?? 0, out.total);
        // A page that adds no NEW id is the end of this query, whatever the total says. This
        // also terminates the case where an out-of-range `page` silently re-serves page one,
        // which is a real Workday behaviour and worth defending against here too.
        /**
         * Progress is measured PER QUERY, never against the whole run's haul.
         *
         * The tempting version asks "did this page add anything we had not already seen
         * anywhere?" and it silently destroys recall: two broad queries overlap heavily on
         * page one, so the second query adds nothing new on its first page, stops there, and
         * its pages two onward, which is where its distinctive roles live, are never read. The
         * end of a query's pagination is a property of that query.
         */
        const before = seenThisQuery.size;
        for (const j of out.jobs) {
          seenThisQuery.add(j.ats_id);
          if (byId.has(j.ats_id)) continue;
          byId.set(j.ats_id, job(c, {
            ats_id: j.ats_id,
            title: j.title,
            location_raw: j.locations,
            posted_at: j.posted_at,
            apply_url: j.apply_url,
            description: '',            // the results page carries none; enrich() fetches it
            _enrich: { url: j.apply_url },
          }));
        }
        const newToQuery = seenThisQuery.size - before;
        if (!out.jobs.length) { stopped = 'exhausted'; break; }
        // A page that repeats what this query already served IS the end of its pagination.
        // Google, like Workday, can silently re-serve page one for a page number past the end,
        // and without this the walk spends the whole per-query cap re-reading it.
        if (!newToQuery) { stopped = 'page repeated, end of pagination'; break; }
        if (page === maxPages) {
          stopped = noPage
            ? 'one page per query: this employer declines the paginated route, so coverage comes '
              + 'from asking more queries, never from walking further'
            : 'per-query page cap';
        }
      }
      perQuery.push({ q: q || '(no query)', location: location || '(no location)',
                      reported, read: seenThisQuery.size, pages, stopped });
    }
  }

  const jobs = [...byId.values()];
  if (!jobs.length && firstError) {
    return { ok: false, status: 0, error: `no results page could be read (${firstError})`, jobs: [] };
  }

  // Truncation, stated in the terms that let someone act on it. Under-reading a query the
  // server says has more is the whole failure this adapter exists to end, so it is never
  // inferred and never silent.
  const short = perQuery.filter(p => p.reported != null && p.read < p.reported);
  const truncated = budgetHit || short.length > 0;
  const reasons = [];
  if (short.length) {
    reasons.push(short.slice(0, 4)
      .map(p => `"${p.q}" at ${p.location}: server reports ${p.reported}, read ${p.read} (stopped: ${p.stopped})`)
      .join('; ') + (short.length > 4 ? ` and ${short.length - 4} more` : '')
      + ' - raise max_pages_per_query');
  }
  if (budgetHit) reasons.push(`the whole-run page budget of ${pageBudget} bound before every query finished - raise max_pages_total`);

  return {
    ok: true,
    jobs,
    truncated,
    ...(truncated ? { truncated_reason: reasons.join('; ') } : {}),
    robots: gate,
    location_scoped: Boolean(d.locations?.length),
    pages_fetched: pagesFetched,
    // Kept whole so coverage.mjs and the probe can quote the server's own totals rather than
    // our count of them, which is the only way "205 exist" and "we read 205" stay separable.
    per_query: perQuery,
  };
}

/**
 * Stage 2: the description, from the requisition page, for the few roles that survived the
 * gates. This is the one-request-per-requisition cost the old method paid on all 3,605 URLs
 * and this one pays only on survivors, which is the entire difference.
 */
export async function enrichViaBoqPosting(c, j, fetchText, deps) {
  const url = j._enrich?.url ?? j.apply_url;
  if (!url) return null;
  const r = await fetchText(url);
  if (!r.ok) return null;
  const posting = extractBoqPosting(r.text, url, {
    extractAfInitData, htmlToText: deps.htmlToText,
    classifyLocation: deps.classifyLocation, VERDICT: deps.VERDICT,
  });
  if (!posting) return null;
  return { text: posting.description, locations: posting.locations };
}

/**
 * robots-survey.mjs: fetch the robots.txt of origins we have an OPEN QUESTION about.
 *
 * Lives in `lib/` rather than inside probe.mjs for the same reason `probe-merge.mjs` does:
 * probe.mjs calls `main()` unconditionally at import, so anything defined there is unreachable
 * from the suite and therefore untestable. A gate that decides whether we may read an employer
 * is the last thing that should be untestable, and `lib/robots.mjs` says so about itself in its
 * own header: an untested gate is a gate that fails open.
 */

import { checkRobots } from './robots.mjs';

/**
 * Origins whose robots.txt we have an OPEN QUESTION about, surveyed every round.
 *
 * ## Why this exists
 *
 * Four employers (arista, servicenow, westerndigital, linkedin) were closed on the finding that
 * `api.smartrecruiters.com/robots.txt` says `Disallow: /` for the wildcard group. That finding
 * is correct and it is final for THAT origin. It says nothing whatever about
 * `careers.smartrecruiters.com`, `jobs.smartrecruiters.com` or `www.smartrecruiters.com`, which
 * are separate origins: `lib/robots.mjs` caches per origin precisely because robots.txt IS per
 * origin. We had never fetched any of the other three.
 *
 * So the closure was over-broad, by reasoning rather than by measurement. One cheap request per
 * origin settles it, and BOTH answers are useful: a decline is a permanent, quotable finding
 * about a stated wish, and a permission is a route worth trying.
 *
 * ## What this is NOT
 *
 * It is not a probe of a feed and it never resolves an employer. It fetches robots.txt, records
 * the verdict for a representative path, and stops. Nothing here decides to read anything; a
 * permission recorded here becomes a candidate descriptor on a later round, which then goes
 * through the ordinary gate like everything else.
 *
 * `Disallow` stays final wherever it is found. The point of measuring the other origins is to
 * find out what the employer actually said, not to shop for an origin that says yes.
 */
export const ROBOTS_QUESTIONS = [
  { origin: 'https://api.smartrecruiters.com', path: '/v1/companies/aristanetworks/postings',
    asked_for: ['arista', 'servicenow', 'westerndigital', 'linkedin'],
    known: 'Disallow: / for the wildcard group, measured 2026-08-17. FINAL. Re-surveyed only so the record stays current.' },
  { origin: 'https://jobs.smartrecruiters.com', path: '/aristanetworks',
    asked_for: ['arista', 'servicenow', 'westerndigital', 'linkedin'],
    known: 'NEVER FETCHED before 2026-08-18. A separate origin from api.smartrecruiters.com.' },
  { origin: 'https://careers.smartrecruiters.com', path: '/aristanetworks',
    asked_for: ['arista', 'servicenow', 'westerndigital', 'linkedin'],
    known: 'NEVER FETCHED before 2026-08-18. A separate origin from api.smartrecruiters.com.' },
  { origin: 'https://www.smartrecruiters.com', path: '/aristanetworks',
    asked_for: ['arista', 'servicenow', 'westerndigital', 'linkedin'],
    known: 'NEVER FETCHED before 2026-08-18. A separate origin from api.smartrecruiters.com.' },
  /**
   * Google's results page, asked TWICE, with the two questions kept apart on purpose.
   *
   * The measured decline is `Disallow: /about/careers/applications/jobs/results?page=`. A
   * robots.txt Disallow value is a path-and-query PREFIX and `?` in it is a literal character,
   * so that rule names the paginated route and nothing else. rung 2.5 always sets `page=`, so
   * it matched, and Google was closed.
   *
   * An owner searched the same board by hand on 2026-08-26 with
   * `results/?q=Product+manager&hl=en`, got 205 matches in Mountain View, and asked why we
   * publish zero. That URL does not begin with the disallowed prefix. Whether it is therefore
   * allowed was inferred and never measured, which is the same mistake the smartrecruiters
   * closure above made in the other direction.
   *
   * Both rows are surveyed every round so the pair can never drift apart, and so the paginated
   * decline stays quotable rather than becoming folklore. This asks a question. It reads no
   * board and resolves no employer; whatever comes back goes through the ordinary gate.
   */
  { origin: 'https://www.google.com', path: '/about/careers/applications/jobs/results?page=1',
    asked_for: ['google'],
    known: 'MEASURED DISALLOWED 2026-08-18 by probe.yml. The paginated route, and walking a '
      + '205-result board is pagination by definition. FINAL for that purpose.' },
  { origin: 'https://www.google.com', path: '/about/careers/applications/jobs/results/?q=Product+manager&hl=en',
    asked_for: ['google'],
    known: 'NEVER MEASURED. An owner\'s own URL, one query, no page parameter. The Disallow '
      + 'above names results?page= and this does not begin with it, but that is a reading of '
      + 'the rule rather than a measurement of it, and the reading is what has to be checked.' },

  /**
   * LinkedIn Corporation's own board, on LinkedIn's own host.
   *
   * The registry closed LinkedIn on two findings, both correct and both about somewhere else:
   * the Greenhouse token is an Easy Apply test sandbox, and api.smartrecruiters.com says
   * Disallow: / for the wildcard group. Neither says anything about www.linkedin.com, and
   * lib/robots.mjs caches per ORIGIN precisely because robots.txt is per origin.
   *
   * Rule 7 in CLAUDE.md settles the other half explicitly: reading an employer's own
   * requisitions from that employer's own endpoint is always allowed, INCLUDING WHEN THE
   * EMPLOYER IS LINKEDIN. The ban is on harvesting OTHER companies' postings off a marketplace.
   * `f_C=1337` is LinkedIn Corporation's own company filter, so this is LinkedIn's board.
   *
   * An owner walked the route by hand on 2026-08-26: careers.linkedin.com, the Sunnyvale entry
   * in Featured Offices, and about 180 open positions. Three paths are asked here because they
   * are three different questions and a closure that does not name which one it measured is the
   * over-broad closure this whole file exists to prevent.
   */
  { origin: 'https://www.linkedin.com', path: '/jobs/search/?f_C=1337&geoId=104119503&location=Sunnyvale%2C+California%2C+United+States',
    asked_for: ['linkedin'],
    known: 'NEVER MEASURED. The company-filtered search an owner opened. Rule 7 permits an '
      + 'employer\'s own endpoint including when the employer is LinkedIn; rule 8 is what this '
      + 'asks about.' },
  { origin: 'https://www.linkedin.com', path: '/jobs/view/4426426787/',
    asked_for: ['linkedin'],
    known: 'NEVER MEASURED. One requisition page, which is what rung 3 would read. A search '
      + 'page and a requisition page routinely get different answers.' },
  { origin: 'https://www.linkedin.com', path: '/jobs-guest/jobs/api/seeMoreJobPostings/search?f_C=1337&start=0',
    asked_for: ['linkedin'],
    known: 'NEVER MEASURED. The logged-out guest endpoint the public search page calls for its '
      + 'own results. Asked separately because it is a different path and may carry a different '
      + 'rule from the page that calls it.' },
  { origin: 'https://careers.linkedin.com', path: '/',
    asked_for: ['linkedin'],
    known: 'NEVER MEASURED. LinkedIn\'s careers marketing site, the entry point an owner used.' },

  /**
   * Uber, on the host that actually serves its board.
   *
   * `uber` is recorded terminal, closed_by_employer, and the evidence names
   * `https://www.uber.com/api/loadSearchJobsResults`. That is a measurement of www.uber.com.
   * An owner's board is on **jobs.uber.com**, a different origin with its own robots.txt that
   * this programme has never fetched. Closing an employer on a sibling origin is exactly the
   * mistake the four smartrecruiters rows above were opened to correct.
   */
  { origin: 'https://jobs.uber.com', path: '/en/jobs/?radius=100&team=Product',
    asked_for: ['uber'],
    known: 'NEVER MEASURED. An owner\'s own URL. The terminal closure on this employer was '
      + 'measured against www.uber.com, a DIFFERENT origin.' },
  { origin: 'https://www.uber.com', path: '/api/loadSearchJobsResults',
    asked_for: ['uber'],
    known: 'MEASURED disallowed. Re-surveyed so the pair cannot drift and so the closure keeps '
      + 'its evidence beside the new question rather than being replaced by it.' },

  /**
   * Navan and Coursera: the exact paths their rows were closed or thinned on.
   *
   * Navan is terminal on a rule the row quotes as naming /careers/openings specifically. A
   * terminal state whose evidence is not re-measured becomes folklore, and this one decides
   * whether an employer she could apply to is offered at all.
   */
  { origin: 'https://navan.com', path: '/careers/openings',
    asked_for: ['navan'],
    known: 'MEASURED disallowed on probe run 72, quoted as Disallow: /careers/openings for the '
      + 'wildcard group. Re-surveyed because a terminal state without live evidence is folklore.' },
  { origin: 'https://careers.coursera.com', path: '/jobs/',
    asked_for: ['coursera'],
    known: 'Reads today, and its sitemap yields only 2 pattern-matching URLs against a board '
      + 'that is plainly larger. Asked so the route stays permitted while that is investigated.' },
];

/**
 * The standing question for every registry row recorded `closed_by_employer`: does the origin that serves its careers page still decline
 * that path? Emitted from the registry, never typed, so a closure added later is surveyed on the next round without anyone remembering to
 * list it (the gate `checkClosedByEmployerIsOnServingOrigin` demands a recorded Disallow on that origin, and this is what records it).
 * A question the typed list above already asks for the same origin and path is not asked twice.
 */
export function closureQuestions(companies, typed = ROBOTS_QUESTIONS) {
  const byKey = new Map(typed.map(q => [`${q.origin}${q.path}`, q]));
  const out = [];
  for (const c of companies ?? []) {
    if (c.terminal !== 'closed_by_employer') continue;
    let u; try { u = new URL(c.careers_url); } catch { continue; }
    const key = `${u.origin}${u.pathname}${u.search}`;
    const existing = byKey.get(key);
    if (existing) continue;                      // the typed list already asks this exact question
    const q = { origin: u.origin, path: `${u.pathname}${u.search}`, asked_for: [c.id], known: `Standing question for ${c.id}, closed_by_employer: the page a person opens to read its requisitions. Re-surveyed every round so the closure keeps live evidence.` };
    byKey.set(key, q); out.push(q);
  }
  return out;
}

/** Fetch each open origin's robots.txt once and record what it said. Never reads a feed. */
export async function surveyRobots(questions = ROBOTS_QUESTIONS, { pause = async () => {}, check = checkRobots, log = console.log } = {}) {
  const out = [];
  for (const q of questions) {
    await pause();
    let gate;
    try {
      gate = await check(`${q.origin}${q.path}`);
    } catch (e) {
      gate = { verdict: 'unknown', reason: e.message };
    }
    out.push({
      origin: q.origin, path: q.path, asked_for: q.asked_for, known: q.known,
      verdict: gate.verdict, allowed: gate.allowed ?? null, reason: gate.reason ?? null,
      group: gate.group ?? null,
    });
    log(`      · robots ${q.origin}${q.path} -> ${gate.verdict}`);
  }
  return out;
}

/**
 * A robots.txt that refused us and is now gone. One missing file is not permission: it may be a fault of the day, and nine closed employers would
 * reopen on it (governmentjobs.com, 2026-12-25). So the answer is kept as measured, counts for neither side, and a person is told.
 */
export const GONE = 'refusal_no_longer_found';
export function holdLostRefusals(survey = [], prior = []) {
  const at = s => `${s.origin}\u0000${s.path}`;
  const refused = new Set(prior.filter(s => s.verdict === 'disallowed' || s.verdict === GONE).map(at));
  return survey.map(s => (s.verdict === 'allowed' && s.group === 'none' && refused.has(at(s)) ? { ...s, verdict: GONE, allowed: false, measured_verdict: 'allowed' } : s));
}

/**
 * liveness.mjs: is this requisition still open, right now?
 *
 * ## The defect this exists for
 *
 * The coach, 2026-08-27, clicked
 * `https://careers.rivian.com/careers-home/jobs/32395?lang=en-us` for "Sr. Product Manager,
 * Supply Chain Planning Business Systems" and got a 404. He then found the same requisition on
 * LinkedIn saying "No longer accepting applications". The role was in her corpus, on her list,
 * and dead.
 *
 * The cause is not a bad link. The link is exactly the one the employer published. The cause is
 * that **presence in a sitemap was being treated as evidence that a posting is live, and it is
 * not**. Rivian's health row for that run:
 *
 *     incremental: true, board_complete: true, board_urls_count: 683,
 *     selection: { total: 683, skipped_known: 683 }, count: 0
 *
 * Every URL was already held, so nothing was fetched, so nothing could learn that one of them
 * had died. `heldCorpus` retires a row three ways (off the board, employer read in full, aged
 * out at 45 days) and this row satisfied none of them: it was 26 days old and its URL was still
 * listed. It could have sat there for another 19 days.
 *
 * ## The rule this file makes checkable
 *
 * **A posting is shown to her only if something FETCHED it and it answered like a live posting.**
 * Not "the board mentioned it". Not "we saw it three weeks ago". A status code, on the
 * requisition's own URL, recently.
 *
 * This module is the pure half: given what a fetch actually returned, decide. The fetching lives
 * in verify-live.mjs because no agent in this container can reach an employer host, and the
 * decision lives here because a decision that cannot be unit-tested is a decision nobody can
 * trust with her time.
 */

import { stripEmDashes } from './house-style.mjs';

/** How long a liveness verdict is worth anything. */
export const FRESH_HOURS = 36;

/**
 * THE CEILING ON ANYTHING SHOWN TO HER: two days. Owner ruling 2026-11-01 (the coach, `/top20`):
 * "make sure the job positions displayed are all latest, at max 2-days fresh, meaning runners would
 * have confirmed and give complete market availability."
 *
 * Two clocks sit under it and both must be inside it:
 *   - the corpus clock: when a runner last swept the corpus a list is built from (`jobs.generated_at`),
 *     enforced by shortlist.mjs and reported per table by top20-pool.mjs;
 *   - the row clock: when a runner last FETCHED the requisition's own page (the liveness verdict).
 *     That one is FRESH_HOURS above, deliberately stricter than the ceiling so a verdict never ages
 *     past it while a list is being read and written. A test pins FRESH_HOURS <= MAX_AGE_HOURS, so
 *     nobody can raise the row window past the ceiling without the build saying so.
 */
export const MAX_AGE_HOURS = 48;

/**
 * The four states, and why there are four rather than two.
 *
 * `gone` and `closed` both mean do not show her this, and they are kept apart because they want
 * different follow-ups. `gone` is the board's own answer and it is authoritative: expire the
 * row. `closed` is a live page saying the req stopped accepting applications, which often means
 * the employer will repost or that a sibling req exists, so it is worth a human glance rather
 * than a silent delete.
 *
 * `unknown` is the important one. A bot wall, a timeout or a 403 is NOT evidence of death, and
 * treating it as such would quietly empty her corpus the first time an employer added
 * Cloudflare. It is also not evidence of life, so it does not pass the gate either. Unknown is
 * unknown, and it is reported as such.
 */
export const LIVE = 'live';
export const GONE = 'gone';
export const CLOSED = 'closed';
export const UNKNOWN = 'unknown';

/**
 * Phrases a page uses to say the requisition stopped taking applications while still answering
 * 200. Matched against collapsed, lowercased text.
 *
 * Deliberately short and literal. A long fuzzy list would start firing on job descriptions that
 * merely discuss hiring, and a false `closed` costs her an application, which is the expensive
 * direction. Anything this list does not recognise falls through to `live`, and the verifier
 * records the page's own wording so the next entry is added from evidence rather than invented.
 */
export const CLOSED_PHRASES = [
  'job posting is not found or expired',   // NEOGOV, an agency's page of a job that closed (2026-12-30): HTTP 200 and 115,000 characters of the site's own privacy text
  'no longer accepting applications',
  'no longer accepting application',
  'this job is no longer available',
  'this position is no longer available',
  'this job posting is no longer active',
  'this requisition is no longer active',
  'the position has been filled',
  'this position has been filled',
  'applications are closed',
  'job posting has expired',
  'this posting has expired',
  /**
   * Meta's own dead-requisition page, reported by the coach 2026-09-06 after two "live" verdicts
   * turned out to be dead
   * on direct inspection. Matched WITHOUT the apostrophe-bearing word so a smart-quote variant of
   * "doesn't" (a plain ' vs a typographic ') can never defeat it: "the perfect job exists" alone
   * is distinctive enough that no genuine job description would ever contain it, so there is no
   * false-positive cost to matching the shorter, punctuation-proof fragment.
   */
  'the perfect job exists',
];

/** Collapse markup and whitespace so a phrase split across tags still matches. */
export function normaliseText(html) {
  return String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    /**
     * A truncated fetch (see TEXT_LIMIT_BYTES in verify-live.mjs) can cut a body mid-script,
     * leaving a dangling OPENING `<script>` tag with no matching close in what we hold. The
     * paired-tag strip above requires both tags present, so a cut script's raw JavaScript
     * source fell straight through unstripped and was counted as "posting text", which is
     * exactly backwards: minified JS is the least meaningful content on a page and, once long
     * enough, defeats the length-based shell check below into calling a garbled fetch LIVE.
     *
     * Found 2026-09-05 on Google's ~1.29MB requisition pages: the 400,000-character cut
     * consistently landed inside an `AF_initDataCallback` script block, so `state: 'live',
     * reason: 'HTTP 200, 385347 characters of posting text'` was reporting minified JS length,
     * not prose. Neither CLOSED_PHRASES nor a real posting's own words were ever being read.
     */
    .replace(/<(script|style)\b[^>]*>[\s\S]*$/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;?/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Path segments that are a board's front door rather than one posting.
 *
 * A redirect is only evidence of death when it lands on one of these. Losing the requisition id
 * is not enough on its own, which the very first live run proved: see redirectedOffPosting.
 */
const BOARD_ROOTS = new Set([
  '', 'careers', 'careers-home', 'jobs', 'job', 'search', 'job-search', 'jobsearch',
  'openings', 'opportunities', 'positions', 'all-jobs', 'en-us', 'en',
]);

export function looksLikeBoardRoot(pathname) {
  const segs = String(pathname ?? '').split('/').filter(Boolean);
  if (!segs.length) return true;
  // Every remaining segment is generic furniture, so nothing here names a posting.
  return segs.every(seg => BOARD_ROOTS.has(seg.toLowerCase()));
}

/**
 * True when the URL we ended on is a board or careers front door rather than a requisition.
 *
 * A dead requisition very often answers 200 after redirecting to the search page, which is the
 * single most misleading shape an employer can serve: the status says fine, the body is a real
 * page, and the posting does not exist.
 *
 * ## The false positive that shaped this, found on the first live run
 *
 * Losing the requisition id was the whole test at first, and the first 400-row sweep called four
 * live Roku roles dead with it:
 *
 *     https://www.weareroku.com/jobs/7871135?gh_jid=7871135
 *       -> https://www.weareroku.com/jobs/senior-product-manager-data-collaboration-measurement
 *
 * That is Roku canonicalising a numeric id to a readable slug. The posting is open, and the
 * destination is plainly still a posting page. A gate meant to stop one dead link from reaching
 * her would have deleted four live roles from her corpus instead, which is the more expensive
 * mistake and the quieter one.
 *
 * So the destination has to look like a FRONT DOOR, not merely unlike the URL we asked for.
 */
export function redirectedOffPosting(requestedUrl, finalUrl) {
  if (!finalUrl || finalUrl === requestedUrl) return false;
  let a;
  let b;
  try { a = new URL(requestedUrl); b = new URL(finalUrl); } catch { return false; }
  // A different host is a redirect we cannot reason about; leave it to the other signals.
  if (a.host !== b.host) return false;
  /**
   * The requisition's identifier, and NUMBERS WIN when there are any.
   *
   * The first version also treated any long hyphenated segment as identifying, which made
   * `/careers-home/jobs/32395` -> `/careers-home` look like the same posting: the board's own
   * name survived the redirect, so the check passed the exact URL the coach reported. A numeric
   * requisition id is the reliable signal, and the slug heuristic is only reached for boards
   * whose ids are not numeric at all.
   */
  const numeric = a.pathname.match(/\d{3,}/g) ?? [];
  const idish = numeric.length
    ? numeric
    : a.pathname.split('/').filter(seg => seg.length >= 12 && /[a-z]/i.test(seg) && /[-_]/.test(seg));
  if (!idish.length) return false;
  // The requisition's own identifier survived the redirect, so we are still on the posting.
  if (idish.some(id => b.pathname.includes(id))) return false;
  // The id is gone and the destination still names something. A slug is a posting, not a board.
  return looksLikeBoardRoot(b.pathname);
}

/**
 * What a Workday job PAGE says about itself: `window.workday = { tenant, siteId, ..., postingAvailable: true | false }` (2026-12-25).
 *
 * `true`: a posting is published at this address. `false`: this career site publishes no posting at this ADDRESS. `null` (a board's landing
 * page, or a page that is not Workday's) says nothing. Every page answers HTTP 200 either way, and at some employers a closed page still
 * carries a JobPosting block with an EMPTY title and the company's own general text as the description: Logitech 148196 and 148454 both
 * read "live, 1,480 characters of description" that way, on a text that is the same for every job.
 *
 * MEASURED 2026-12-25, one request per page, 8 s or more apart, on the employer's own address and on Workday's shared one:
 *   closed by another signal first (S22, or absent from a board read whole): HP, Palo Alto Networks, CrowdStrike, General Motors, Applied
 *   Materials, KLA, Guardant Health, Cooley, Accenture, Yahoo, Johnson & Johnson, Logitech: `false` every time (18 pages, 12 employers);
 *   open the same day: CrowdStrike, General Motors, Accenture, Applied Materials, Cooley, Guardant Health, HP: `true` every time (7 of 7).
 * THE CONTROL THAT SETS WHAT `false` MEANS: three OPEN jobs asked for under a wrong title in the address (what an old link becomes when the
 * employer renames a posting) also said `false`. So `false` proves the address is dead, exactly like an HTTP 404, and never on its own that
 * the job closed: see `address_only` below. A career site that does not exist answers HTTP 404 on the shared address and carries no block.
 *
 * @returns {{available: boolean|null, tenant: string|null, site: string|null}}
 */
export function workdayPageFlag(html) {
  const m = /\bwindow\.workday\s*=([\s\S]{0,20000}?)\bpostingAvailable\s*:\s*(true|false|null)\b/.exec(String(html ?? ''));
  if (!m) return { available: null, tenant: null, site: null };
  const field = k => new RegExp(`\\b${k}\\s*:\\s*["']([^"']*)["']`).exec(m[1])?.[1] ?? null;
  return { available: m[2] === 'null' ? null : m[2] === 'true', tenant: field('tenant'), site: field('siteId') };
}

/** One address, comparable: no query, fragment or trailing slash, lower-case host, and a long dash read as the hyphen our files store it as. */
export function addressKey(url) {
  const s = stripEmDashes(String(url ?? '').trim());
  try {
    const u = new URL(s);
    // A few hiring pages name the job only after the "?" (ayarlabs.com/careers/?gni=..., stripe.com/jobs/search?gh_jid=...): without it every job
    // of such an employer had one address (found 2026-12-26). Only these names count; everything else after "?" is tracking.
    const id = [...u.searchParams].filter(([k, v]) => JOB_ID_PARAMS.test(k) && !u.pathname.includes(v)).map(([k, v]) => `${k.toLowerCase()}=${v}`).sort().join('&');
    return `${u.host.toLowerCase()}${stripEmDashes(safeDecodePath(u.pathname)).replace(/\/+$/, '')}${id ? `?${id}` : ''}`;
  } catch { return s; }
}
const JOB_ID_PARAMS = /^(?:gh_jid|gni|jobid|job_id|jid|pid)$/i;
function safeDecodePath(p) { try { return decodeURIComponent(p); } catch { return p; } }

/**
 * Does this verdict say THIS row is dead?
 *
 * A dead verdict is about one of two things. About the REQUISITION: the employer's words ("no longer accepting applications"), a passed
 * validThrough, Workday's closed code, absence from the employer's own complete list. Or only about the ADDRESS that was opened (marked
 * `address_only`): an HTTP 404 or 410, a redirect off the posting, Workday's "no posting at this address". An employer that renames a posting
 * kills the old address and keeps the job open at a new one, under the same requisition number, so an address verdict stops applying the
 * moment the row carries a different address: the row is unchecked again, not dead. Verdicts written before 2026-12-25 carry no mark and
 * keep applying to the requisition, as they always did.
 */
export function deadForRow(entry, row = null) {
  if (!entry || (entry.state !== GONE && entry.state !== CLOSED)) return false;
  if (!entry.address_only || !entry.url || !row) return true;
  const mine = [row.apply_url, row.source_url].filter(Boolean).map(addressKey);
  return !mine.length || mine.includes(addressKey(entry.url));
}

/**
 * The verdict as it is stamped on a row (`{ state, checked_at }`), or null when there is none ABOUT THIS ROW. A dead verdict about the posting's
 * old address is not one: stamped as `gone` it would make kit.mjs refuse a live, renamed posting and the digest call it closed.
 */
export function rowVerdict(entry, row = null) {
  if (!entry?.state) return null;
  if ((entry.state === GONE || entry.state === CLOSED) && !deadForRow(entry, row)) return null;
  return { state: entry.state, checked_at: entry.checked_at };
}

/** Does the page carry JobPosting markup at all? */
export function hasJobPosting(jsonLd) {
  for (const node of Array.isArray(jsonLd) ? jsonLd : [jsonLd].filter(Boolean)) {
    if (!node || typeof node !== 'object') continue;
    const type = node['@type'] ?? node.type;
    const types = Array.isArray(type) ? type : [type];
    if (types.some(t => String(t ?? '').toLowerCase() === 'jobposting')) return true;
    // extractJsonLdJobs already narrows to job nodes, so a title-and-description shape counts.
    if (node.title && (node.description || node.datePosted)) return true;
  }
  return false;
}

/**
 * `validThrough` in the page's own JobPosting markup, when it has already passed.
 *
 * This is the employer stating an expiry in machine-readable form on a page that still answers
 * 200. Google for Jobs requires the field precisely so a stale posting can be identified, and
 * reading it costs nothing since the JSON-LD is already parsed for the description.
 */
export function expiredByMarkup(jsonLd, nowISO) {
  const now = Date.parse(nowISO ?? '');
  if (!Number.isFinite(now)) return null;
  for (const node of Array.isArray(jsonLd) ? jsonLd : [jsonLd].filter(Boolean)) {
    const v = node?.validThrough;
    if (!v) continue;
    const t = Date.parse(v);
    // A bare date means end of that day, so only a date strictly before today is expired.
    if (Number.isFinite(t) && t < now) return String(v);
  }
  return null;
}

/** How many live rows an employer needs before its own markup habit is trusted as a signal. */
const MARKUP_NORM_MIN_SAMPLE = 3;
/** How much of an employer's live rows must carry declared markup to call it the norm. */
const MARKUP_NORM_THRESHOLD = 0.5;

/**
 * For every employer, how often does a LIVE verdict carry declared JobPosting markup versus
 * fall through to the generic length check? Read from the PREVIOUS sweep's committed ledger,
 * never from the batch a caller is about to classify, so a row can never vote on its own
 * verdict.
 *
 * ## Why this exists: one length-based fallback, two employers, opposite truths
 *
 * Google and TikTok never publish JobPosting markup at all (confirmed: 0 of 147 and 0 of 120
 * live Google/TikTok rows carry it, 2026-09-06), so "no markup" is simply what every one of
 * their rows looks like, live or dead, and the generic length check is the only signal they
 * have. Meta and Microsoft are the opposite: 80% of their live rows DO carry declared markup
 * (32/40 and 24/30, 2026-09-06), so a row that passes the length check with NO markup at all is
 * behaving unlike the other four in five, which is exactly the shape the coach found by hand on
 * 2026-09-06: two Meta rows read `live` via the length fallback and were both
 * genuinely dead, Meta's own static "The Perfect Job Exists, But This Page Doesn't" page
 * answering HTTP 200 with several thousand characters of real (if generic) prose, comfortably
 * over the shell floor and carrying no JobPosting block of its own.
 *
 * A single company-wide flag ("Meta always/never has markup") cannot represent both employers
 * correctly, and neither can a blanket rule for every jsonld-shaped employer: Google alone would
 * lose all 147 of its already-confirmed-live rows to a rule written for Meta's shape. Measuring
 * the ratio per employer from its own history is what lets Google, TikTok, Apple, LinkedIn and
 * the other markup-never employers keep exactly the behaviour already proven correct for them,
 * while Meta, Microsoft and any future mixed-shape employer get the stricter check their own
 * evidence justifies.
 */
export function markupRateByCompany(liveness) {
  const counts = {};
  for (const [key, v] of Object.entries(liveness?.checks ?? {})) {
    if (v?.state !== LIVE) continue;
    const company = key.split(':')[0];
    const reason = v.reason ?? '';
    if (!reason.includes('declares live JobPosting markup') && !reason.includes('characters of posting text')) continue;
    counts[company] ??= { declared: 0, fallback: 0 };
    if (reason.includes('declares live JobPosting markup')) counts[company].declared++;
    else counts[company].fallback++;
  }
  return counts;
}

/**
 * Is declared JobPosting markup this employer's own norm, evidenced by its own recent history?
 *
 * Requires a minimum sample so a brand-new employer with one or two live rows is never judged
 * on too little to mean anything, and a majority threshold rather than "any markup ever seen",
 * so an employer that publishes markup on a handful of legacy rows but has moved on (like
 * Google's old shape) is not held to a habit it no longer has.
 */
export function markupIsNormFor(companyId, rateMap) {
  const c = rateMap?.[companyId];
  if (!c) return false;
  const total = c.declared + c.fallback;
  if (total < MARKUP_NORM_MIN_SAMPLE) return false;
  return c.declared / total >= MARKUP_NORM_THRESHOLD;
}

/**
 * Classify one fetched requisition page.
 *
 * @param {object} r  what the fetch returned:
 *   { url, status, final_url?, body?, error?, json_ld? }
 * @param {object} opts { nowISO, markupIsNorm? }
 * @returns {{state: string, reason: string, status: number|null, evidence: string|null}}
 *
 * Every branch names the evidence it decided on, because "rivian:32395 is gone" is a claim
 * someone will have to re-check in a month and "HTTP 404 on
 * careers.rivian.com/careers-home/jobs/32395" is one they can.
 */
/** The address a hiring system sends every request to while it is down for maintenance. One definition: the page check here, the network client, and the harvest's wait. */
export const isMaintenancePage = url => /maintenance-page|\/drs\/outage/i.test(String(url ?? ''));
export const MAINTENANCE_REASON = 'the hiring system showed its maintenance page, which says nothing about the job';
export function classifyLiveness(r = {}, { nowISO = null, markupIsNorm = false } = {}) {
  const status = Number.isFinite(r.status) ? r.status : null;
  const url = r.url ?? '';

  // A transport failure is not a verdict. See UNKNOWN above.
  if (status === null || status === 0) {
    return { state: UNKNOWN, reason: `no response (${r.error ?? 'network error'})`, status: null, evidence: null };
  }
  if (status === 404 || status === 410) {
    return { state: GONE, reason: `HTTP ${status} on ${url}`, status, evidence: `HTTP ${status}`, address_only: true };
  }
  // 401/403/429 and the 5xx family are the employer refusing or failing, never the posting
  // answering. Calling any of them dead is how a bot wall silently empties her corpus.
  // 202 is the answer of a check that a person is there (2027-01-02), and its page can be long enough to look like a posting.
  if (status === 202 || status === 401 || status === 403 || status === 429 || status >= 500) {
    return { state: UNKNOWN, reason: `HTTP ${status}, which is the server refusing or failing rather than the posting answering`, status, evidence: `HTTP ${status}` };
  }
  // The hiring system is down for everybody and sends every address to one page. It answers 200 with enough words to look like a posting: 60 jobs read as open on 2027-01-02.
  if (isMaintenancePage(r.final_url)) return { state: UNKNOWN, reason: MAINTENANCE_REASON, status, evidence: r.final_url };
  if (status < 200 || status >= 400) {
    return { state: UNKNOWN, reason: `HTTP ${status}, unrecognised`, status, evidence: `HTTP ${status}` };
  }

  /**
   * The page's own VISIBLE text is checked before its structured markup, and this order is
   * load-bearing, not cosmetic.
   *
   * Found 2026-09-05: Google's `careers.google.com/jobs/results/131860137290670790-...` was
   * fetched, answered 200, and still carried a syntactically valid `JobPosting` JSON-LD block
   * with no `validThrough` in the past, so the old order returned LIVE immediately, before the
   * page's own visible "no longer accepting applications" text was ever read. The candidate found the
   * posting closed by looking at it directly; this checker said live, twice, hours apart. The
   * comment that used to sit here said "a declaration beats an inference," true when the
   * declaration is contradicted only by an absent redirect or a length heuristic, both of which
   * are inferences. A `CLOSED_PHRASES` match is not an inference: it is the SAME employer's OWN
   * words, on the SAME page, and structured JobPosting markup is demonstrably more likely to go
   * stale than the human-visible banner a career site injects the moment a requisition closes
   * (client-side JS updates the DOM long before anyone bothers to strip or expire the SEO
   * schema). So the visible text wins when the two disagree.
   */
  const text = normaliseText(r.body);
  // Workday's own flag first: a page that says no posting is available here is never read as open, whatever text or markup it carries.
  if (workdayPageFlag(r.body).available === false) return workdayAddressDead(status);
  const phrase = CLOSED_PHRASES.find(p => text.includes(p));
  if (phrase) {
    return { state: CLOSED, reason: `the page says "${phrase}"`, status, evidence: phrase };
  }

  const expiredNow = expiredByMarkup(r.json_ld, nowISO);
  if (expiredNow) {
    return { state: CLOSED, reason: `the page's own JobPosting markup says validThrough ${expiredNow}`, status, evidence: expiredNow };
  }

  /**
   * Only now, with no closed phrase and no expiry, does a live declaration count. Checked before
   * the redirect heuristic because a declaration still beats an inference, once the stronger
   * visible-text and expiry checks have both had first refusal.
   */
  const declared = hasJobPosting(r.json_ld);
  if (declared) {
    return { state: LIVE, reason: 'the page declares live JobPosting markup', status, evidence: null };
  }

  if (redirectedOffPosting(url, r.final_url)) {
    return {
      state: GONE,
      reason: `redirected off the posting to ${r.final_url}, which no longer carries the requisition id`,
      status,
      evidence: r.final_url,
      address_only: true,
    };
  }

  /**
   * A 200 with nothing on it is not a live posting.
   *
   * Some boards answer a client-rendered shell for a requisition that no longer exists, so the
   * status is 200 and the body is 400 bytes of bootstrap. Requiring some substance is the
   * difference between "the server is up" and "the posting is there", and the floor is
   * deliberately low so an unusually terse but real posting still passes.
   */
  if (text.length < 400) {
    return {
      state: UNKNOWN,
      reason: `HTTP 200 but only ${text.length} characters of text, which is a shell rather than a posting`,
      status,
      evidence: `${text.length} chars`,
    };
  }

  /**
   * The generic length check is the weakest signal this function has: it says the server is up
   * and the body is not a bare shell, and nothing more. For most employers that is all there is
   * to go on. But when THIS employer's own history says a live posting normally carries declared
   * JobPosting markup, a row that clears the length floor with NO markup at all is behaving
   * unlike its own siblings, which is real evidence, not an absence of evidence: see
   * markupRateByCompany's own comment for the measured Meta incident this exists for. Never GONE
   * on this alone, only UNKNOWN: the row still might be a genuine, markup-free edge case, and
   * showable() already hides an unknown row exactly as it hides a dead one.
   */
  if (markupIsNorm) {
    return {
      state: UNKNOWN,
      reason: `HTTP ${status}, ${text.length} characters of posting text but no declared JobPosting `
        + `markup, which is anomalous for this employer (most of its live rows carry one), so this `
        + 'route cannot confirm the job itself is still there',
      status,
      evidence: null,
    };
  }

  return { state: LIVE, reason: `HTTP ${status}, ${text.length} characters of posting text`, status, evidence: null };
}

/**
 * The verdict from the ATS DETAIL ROUTE, which is a second way to ask the same question.
 *
 * ## Why a second route exists at all
 *
 * The first live sweep, 2026-08-27, could not decide 127 of 400 requisitions, and the reason is
 * not subtle: Adobe, Cisco, HP, Intel, NVIDIA, Applied Materials and HPE render their postings
 * client-side, so a plain GET of the apply URL answers HTTP 200 with zero characters of text. A
 * further 24 are declined by the employer's robots.txt on the posting page. A page fetch simply
 * cannot answer for them, and reporting a third of her band as unverifiable would make the gate
 * something people route around rather than satisfy.
 *
 * The ATS knows. Every one of those employers is read through an adapter that already fetches a
 * per-requisition detail endpoint to get the description, and that endpoint answers 404 when the
 * requisition is gone. So liveness reuses the adapter rather than growing a second reader: one
 * definition of how to address a requisition at its source, which is also the reason the corpus
 * now carries `ats_handle`.
 *
 * ## The classification, and it is deliberately asymmetric
 *
 * A 404 or 410 is the ATS saying the requisition does not exist. Anything else that failed is
 * the ATS saying something about itself: a 403 is a gate, a 429 is a rate limit, a 500 is a bad
 * day, a robots decline is a stated wish, and a changed payload shape is our own descriptor
 * drifting. None of those is evidence about the job, and the whole file argues that treating
 * them as evidence would quietly delete live work.
 */
/**
 * Workday's answer for a requisition it no longer publishes: HTTP 403 with errorCode S22 ("permission denied") on the detail route.
 * A body signature, like CLOSED_PHRASES, not a status rule: every other 403 stays unknown. Control-tested before it was adopted
 * (2026-12-24 and 12-25, one request per page, 8 to 9 s apart): 22 held rows absent from boards read in full answered S22 on 7 tenants
 * (Applied Materials, General Motors, CrowdStrike, BD, Accenture, HP, Yahoo), and 7 of 7 present controls on the same tenants, same
 * minutes answered 200 with the posting. Measured on Workday's shared domain (wdN.myworkdaysite.com); on the employer's own host, General
 * Motors (a closed and a live pair) and Applied Materials (R2518319) answered the same code and the same 200, so the code means the same on
 * both. A retitled posting with a stale handle answers 404 S21, not S22 (review 2026-12-25). The Market lake's census read 8 more (docs/46).
 * Ledger `workday-s22-closed-signature`.
 */
export const WORKDAY_CLOSED_CODE = 'S22';
/**
 * OWNERS' DECISION (2026-12-26, ledger `meta-unlisted-pages-no-markup`): at these employers, a page that answered WITHOUT a posting, together with
 * the employer's own complete list of open jobs no longer having that job, is a closed posting. Everywhere else the verdict stays `unknown`, the
 * evidence is written beside it (`off_list`) and counted, and no list loses a row. An employer is added only after the same check as Meta's: 40 of
 * its pages opened in a real browser, not told which are known open, 30 of 30 read empty by a plain fetch shown as gone and 10 of 10 open ones shown
 * open (the client folder's 126-meta-closed-check.md). verify-live.mjs viaPublishedList; both sides are tested.
 */
export const OFF_LIST_MEANS_CLOSED = new Set(['meta']);
/** The verdict for a Workday page whose own flag says no posting is available at this address (workdayPageFlag). */
export function workdayAddressDead(status = 200) {
  return { state: GONE, reason: 'the job page itself says no posting is available at this address (Workday postingAvailable: false): the job closed, or was renamed and moved to a new address',
    status, evidence: 'postingAvailable: false', address_only: true };
}

export function classifyAtsVerdict(result, { error = null } = {}) {
  if (error) {
    if (error.not_sent) return { state: UNKNOWN, reason: `the ATS detail route was not asked (${error.message})`, status: null, evidence: null, not_sent: true };
    if (error.robots_declined) {
      return { state: UNKNOWN, reason: `the ATS detail route is declined by robots.txt (${error.message})`, status: null, evidence: null };
    }
    if (error.shape_changed) {
      return { state: UNKNOWN, reason: `the ATS detail route answered but its shape changed, which is our descriptor drifting rather than the job closing (${error.message})`, status: error.status ?? null, evidence: null };
    }
    const status = Number.isFinite(error.status) ? error.status : null;
    if (error.posting_unavailable) return workdayAddressDead(status ?? 200);
    if (status === 404 || status === 410) {
      return { state: GONE, reason: `the ATS detail route answered HTTP ${status} for this requisition`, status, evidence: `ATS HTTP ${status}`, address_only: true };
    }
    if (status === 403 && error.adapter === 'workday' && error.error_code === WORKDAY_CLOSED_CODE) {
      return { state: GONE, reason: `Workday's detail route answered HTTP 403 errorCode ${WORKDAY_CLOSED_CODE}, its answer for a posting it no longer publishes`, status, evidence: `ATS HTTP 403 ${WORKDAY_CLOSED_CODE}` };
    }
    return {
      state: UNKNOWN,
      reason: status
        ? `the ATS detail route answered HTTP ${status}, which is the ATS refusing or failing rather than the requisition answering`
        : `the ATS detail route did not answer (${error.message})`,
      status,
      evidence: status ? `ATS HTTP ${status}` : null,
    };
  }

  /**
   * A NULL is not a death, and this is the branch most likely to be got wrong later.
   *
   * `enrich` returns null for two innocent reasons: the row carries no handle to fetch with, and
   * the adapter's list already had the whole description so there is nothing to fetch. Neither
   * says the requisition closed. The adapters were audited in this repo once already for exactly
   * the opposite confusion, a silent null standing in for a failed fetch, and the fix there was
   * to make failure throw. That fix is what makes this branch safe to read as "no answer".
   */
  if (result == null) {
    return { state: UNKNOWN, reason: 'the ATS detail route returned nothing to judge', status: null, evidence: null };
  }
  const text = typeof result === 'string' ? result : (result.text ?? '');
  const locations = typeof result === 'object' ? (result.locations ?? []) : [];
  if (text.length >= 200 || locations.length) {
    return { state: LIVE, reason: `the ATS detail route returned the requisition (${text.length} characters of description)`, status: 200, evidence: null };
  }
  // The route answered and had almost nothing for us. That is a thin posting or a partial
  // response, and neither is a closure.
  return { state: UNKNOWN, reason: `the ATS detail route answered with only ${text.length} characters and no location`, status: 200, evidence: null };
}

/** Is this verdict recent enough to act on? */
export function isFresh(entry, { nowISO = null, hours = FRESH_HOURS } = {}) {
  const now = nowISO ? Date.parse(nowISO) : Date.now();
  const t = Date.parse(entry?.checked_at ?? '');
  if (!Number.isFinite(now) || !Number.isFinite(t)) return false;
  return now - t <= hours * 3600e3;
}

/** Stored answers that were read off a maintenance page go back to "unknown" with their own time, so the next check asks again. Changes `checks`; returns how many. */
export function distrustMaintenance(checks) {
  let n = 0;
  for (const [k, v] of Object.entries(checks ?? {})) if (v?.state && v.state !== UNKNOWN && isMaintenancePage(v.final_url)) { checks[k] = { ...v, state: UNKNOWN, reason: MAINTENANCE_REASON }; n++; }
  return n;
}

/**
 * When the hiring system's detail route says "not found" for EVERY listed job of an employer (3 or more) and nothing there reads as open, the route is
 * what is wrong: a wrong Workable address did that to all 32 jobs of Amprius, Pony.ai and DeepRoute on 2026-12-26. Those verdicts go back to
 * "unknown" with their own time, so the next check asks again. Changes `checks`; returns the employers and how many.
 */
export function distrustDeadRoute(checks, keys) {
  const by = new Map();
  for (const k of keys) { const v = checks[k]; if (v) { const id = String(k).split(':')[0]; (by.get(id) ?? by.set(id, []).get(id)).push([k, v]); } }
  const out = {};
  for (const [id, list] of by) {
    const dead = list.filter(([, v]) => v.state === GONE && /^ATS HTTP (404|410)$/.test(v.evidence ?? ''));
    if (dead.length < 3 || list.some(([, v]) => v.state === LIVE)) continue;
    for (const [k, v] of dead) { const { address_only: _, ...rest } = v; checks[k] = { ...rest, state: UNKNOWN, evidence: null, reason: `not trusted: the hiring system's detail route said "not found" for all ${dead.length} listed jobs of this employer, so the route is wrong, not the jobs` }; }
    out[id] = dead.length;
  }
  return out;
}

/** An "unknown" is a question nobody answered, so it is asked again on the next run, not 36 hours later (found 2026-12-27: 4,130 of 5,194 unanswered Bay Area jobs sat out a run). */
export const UNANSWERED_HOURS = 5;
export const waitsForAnswer = (entry, { nowISO = null } = {}) => entry?.state === UNKNOWN && !isFresh(entry, { nowISO, hours: UNANSWERED_HOURS });

/**
 * The gate: may this row be put in front of her?
 *
 * One definition, so `/roles`, `/top20`, `/pick`, shortlist.mjs and the audit report cannot
 * drift into four different standards for the same question. The answer is deliberately
 * conservative on both unverified and stale: a verdict from last week says the posting was alive
 * last week.
 */
export function showable(key, liveness, { nowISO = null, hours = FRESH_HOURS, row = null } = {}) {
  const entry = (liveness?.checks ?? liveness ?? {})[key];
  if (!entry) return { ok: false, state: 'unverified', why: 'nothing has fetched this requisition, so nothing knows it is still open' };
  if (entry.state === GONE || entry.state === CLOSED) {
    if (!deadForRow(entry, row)) return { ok: false, state: 'unverified', why: 'this posting moved to a new address since the last check, and nothing has opened the new one' };
    return { ok: false, state: entry.state, why: entry.reason ?? entry.state };
  }
  if (!isFresh(entry, { nowISO, hours })) {
    return { ok: false, state: 'stale', why: `last checked ${entry.checked_at}, which is older than ${hours}h` };
  }
  if (entry.state !== LIVE) {
    return { ok: false, state: entry.state, why: entry.reason ?? entry.state };
  }
  return { ok: true, state: LIVE, why: entry.reason ?? 'verified live' };
}

/**
 * Everything the corpus publishes that a check has proven dead.
 *
 * Read by the gate. A role sitting in jobs.json after a fetch returned 404 for it is the Rivian
 * defect exactly, and it is worth failing a build over: the corpus is what every list, digest
 * and report is built from, so a dead row there reaches her through every one of them.
 */
export function deadRowsInCorpus(jobs, liveness) {
  const checks = liveness?.checks ?? {};
  const dead = [];
  for (const j of jobs?.jobs ?? []) {
    const e = checks[j.key];
    if (deadForRow(e, j)) {
      dead.push({ key: j.key, company_id: j.company_id, title: j.title, state: e.state, reason: e.reason, checked_at: e.checked_at });
    }
  }
  return dead;
}

/**
 * An unknown says something about the server and nothing about the job, so it never replaces a live or dead verdict about the same address
 * that was still inside FRESH_HOURS when the unknown was read (review 2026-12-25: 114 of 131 jobs read live at 19:33 were "unknown" in the
 * public file after the next run, 113 of them a 429). One rule for a merge and for a check writing its own answer.
 */
export function keepsKnownVerdict(known, later) {
  if (later?.state !== UNKNOWN || ![LIVE, GONE, CLOSED].includes(known?.state)) return false;
  if (later.url && known.url && addressKey(later.url) !== addressKey(known.url)) return false;
  return isFresh(known, { nowISO: later.checked_at });
}

/**
 * Merge the shared verdicts (a public run's liveness.json over a shared feed) into a client's own: per key, the newer check wins,
 * and a key the client does not hold is kept so a row the client scores later is already checked. Pure. Returns the merged document
 * and counters (taken, kept, added).
 */
export function mergeLiveness(local, incoming) {
  const out = { ...(local ?? {}), checks: { ...(local?.checks ?? {}) } };
  const c = { taken: 0, kept: 0, added: 0 };
  for (const [k, v] of Object.entries(incoming?.checks ?? {})) {
    const mine = out.checks[k];
    if (!mine) { out.checks[k] = v; c.added++; continue; }
    const newer = (Date.parse(v?.checked_at ?? '') || 0) > (Date.parse(mine?.checked_at ?? '') || 0);
    const [older, later] = newer ? [mine, v] : [v, mine];
    if ((keepsKnownVerdict(older, later) ? older : later) === v) { out.checks[k] = v; c.taken++; } else c.kept++;
  }
  return { doc: out, counters: c };
}

/**
 * A page-check run's verdicts laid over the ledger as the branch holds it NOW (engine/liveness-rebase.mjs, used by verify-live's commit
 * retry when another workflow committed data/ meanwhile): the newer verdict per requisition wins (mergeLiveness), and the run's batch
 * stamp replaces the branch's when it is the newer one.
 */
export function rebaseLiveness(current, ours) {
  const m = mergeLiveness(current ?? { checks: {} }, ours ?? { checks: {} });
  const doc = m.doc;
  if ((Date.parse(ours?.generated_at ?? '') || 0) >= (Date.parse(current?.generated_at ?? '') || 0)) {
    if (ours?.generated_at) doc.generated_at = ours.generated_at;
    if (ours?.last_batch) doc.last_batch = ours.last_batch;
  }
  return { doc, counters: m.counters };
}

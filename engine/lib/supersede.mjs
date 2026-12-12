/**
 * supersede.mjs: a requisition the employer re-issued is one job, and only its newest id is open.
 *
 * Why this exists
 * ---------------
 * 2026-10-24: The candidate clicked `metacareers.com/profile/job_details/3098596960328769/` (pick B1799,
 * "Product Marketing Manager, Generative AI") off a list and it was broken. The working link was
 * `.../1568713484581297/` (pick B2538). They are the SAME job: same title, same office, and the
 * second is the first RE-WRITTEN and re-posted a month later (employer `datePosted` 2026-09-14
 * against 2026-10-14, a third of the text changed, a city added). Meta gave the re-issued posting
 * a new id and closed the old one.
 *
 * The pipeline had already noticed. `recordSightings` stamped the new id `origin: repost` and
 * handed it the old one's `first_seen`, which is the engine saying "the predecessor is gone". It
 * then went on publishing the predecessor anyway, for three reasons that each look fine alone:
 *
 *  1. Meta is read incrementally (1,282 sitemap URLs, 13 fetched per run) and its enumeration is
 *     never `board_complete`, so the "absent from the board" retirement in `heldCorpus` cannot run;
 *  2. the 45-day age-out counts from `last_confirmed` (2026-09-15), so the stale id was good until
 *     2026-10-30;
 *  3. `verify-live` answered `live`: a browser fetch gets HTTP 400, the `scout` identity gets 200
 *     with schema.org JobPosting markup, and structured markup outlives the visible closing banner
 *     (the lesson written into `classifyLiveness` after Google, 2026-09-05). No known-dead Meta id
 *     was ever run through that path as a control.
 *
 * What this does, and how narrowly
 * --------------------------------
 * `replacementFor(row, candidates, {confirmedAt})` returns the newer requisition that replaced
 * `row`, or null. It is deliberately strict, because a false match hides a real opening, which is
 * worse than an extra card (openings.mjs makes the same argument). All of these must hold:
 *
 *  - same employer and the same content key (company, title, in-box city);
 *  - the candidate carries an employer `posted_at` at least MIN_REISSUE_GAP_DAYS after the row's:
 *    parallel openings are opened together (Meta's three "Product Immersion and Testing" rows are
 *    a week apart, Oracle's duplicates 13 days), a re-issue lands a month later;
 *  - the two bodies share at least MIN_TEXT_OVERLAP of their 4-word shingles, so it is the same
 *    posting edited and not a different seat under a generic title (Google's "AI and Gemini App
 *    Marketing" pair is 0.24 and stays);
 *  - the row was last CONFIRMED (genuinely read) before the candidate was posted, i.e. nothing
 *    has seen the old id alive since the replacement existed. An unknown confirmation date is
 *    "cannot tell", which is not a match.
 *
 * Measured against the 2026-10-23 corpus it matches exactly two rows (B1799 by B2538, E2058 by
 * E2561) of 723. A fresh read of the old id always wins: the caller only applies this to rows it
 * is carrying forward, never to one the employer's own page just returned.
 */

import { contentKey } from './store.mjs';

/** Parallel openings land within days of each other; a re-issue lands weeks later. */
export const MIN_REISSUE_GAP_DAYS = 14;
/** Fraction of 4-word shingles two bodies must share to count as one edited posting. */
export const MIN_TEXT_OVERLAP = 0.5;
/** Below this many words there is not enough text to claim two bodies are one posting. */
export const MIN_WORDS = 40;

function shingles(text) {
  const words = String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  if (words.length < MIN_WORDS) return null;
  const out = new Set();
  for (let i = 0; i + 4 <= words.length; i++) out.add(words.slice(i, i + 4).join(' '));
  return out;
}

/** Jaccard overlap of the two bodies' 4-word shingles; null when either is too short to judge. */
export function textOverlap(a, b) {
  const A = shingles(a);
  const B = shingles(b);
  if (!A || !B) return null;
  let both = 0;
  for (const s of A) if (B.has(s)) both++;
  return both / (A.size + B.size - both);
}

function postedMs(row) {
  if (!row?.posted_at || row.posted_at_precision === 'at_least') return null;
  const t = Date.parse(row.posted_at);
  return Number.isFinite(t) ? t : null;
}

/**
 * The requisition that replaced `row`, or null.
 *
 * @param {object} row           a corpus row being carried forward or about to be shown
 * @param {object[]} candidates  other rows from the same corpus (or this run's fresh reads)
 * @param {{confirmedAt?: (key:string)=>string|null|undefined}} opts
 *        confirmedAt: the last time the employer's own page was genuinely read for a key
 * @returns {object|null} the replacing row, annotated with `{overlap, gap_days}`
 */
export function replacementFor(row, candidates, { confirmedAt = () => null } = {}) {
  const rowPosted = postedMs(row);
  if (rowPosted === null || !row?.company_id) return null;
  const mine = contentKey(row);
  const confirmed = Date.parse(confirmedAt(row.key) ?? '');
  if (!Number.isFinite(confirmed)) return null;               // cannot tell, so do not retire

  let best = null;
  for (const c of candidates ?? []) {
    if (!c || c.key === row.key || c.company_id !== row.company_id) continue;
    if (contentKey(c) !== mine) continue;
    const cPosted = postedMs(c);
    if (cPosted === null) continue;
    const gapDays = (cPosted - rowPosted) / 864e5;
    if (gapDays < MIN_REISSUE_GAP_DAYS) continue;
    if (confirmed >= cPosted) continue;                       // the old id was read alive AFTER the new one existed
    const overlap = textOverlap(row.description, c.description);
    if (overlap === null || overlap < MIN_TEXT_OVERLAP) continue;
    if (!best || cPosted > postedMs(best)) best = { ...c, overlap, gap_days: Math.round(gapDays) };
  }
  return best;
}

/**
 * The requisition number an address carries when the HIRING SYSTEM, not the employer, puts it there, or null.
 *
 * Why this exists (2026-12-11): iCIMS serves a posting at `/jobs/<number>/<title slug>/job` and answers 200 for ANY slug.
 * Sares Regis retitled requisition 6649 from "Sr. Community Manager" to "Senior Community Manager"; its board listed the new
 * slug, the JSON-LD reader keys a posting with no `identifier` by its address, and the corpus then carried ONE requisition
 * as TWO rows, both held forward while the board was read part-way. `replacementFor` above cannot see it: the titles differ,
 * so the content keys differ. Only the number identifies a requisition (CLAUDE.md section 2b), so this reads the number.
 *
 * Narrow on purpose: a host family is listed here only when its path number IS the requisition and the rest of the path is
 * decoration. Anything else answers null, which means "cannot tell", which never retires a row.
 */
export function hostRequisitionNumber(url) {
  let u;
  try { u = new URL(String(url ?? '')); } catch { return null; }
  if (/(^|\.)icims\.com$/i.test(u.hostname)) {
    const m = u.pathname.match(/^\/jobs\/(\d+)(?:\/|$)/);
    if (m) return `icims:${u.hostname.toLowerCase()}:${m[1]}`;
  }
  return null;
}

/**
 * The row that holds the same requisition as `row` under a different key and was read more recently, or null.
 *
 * Same employer, same hiring-system requisition number (`hostRequisitionNumber`), different key. A row read THIS run
 * (`freshKeys`) always wins over a carried one; between two carried rows the later `confirmedAt` wins, and an exact tie
 * goes to the larger key so exactly one of the pair survives. A row whose confirmation date is unknown is never the
 * winner, and a row with no requisition number is never matched.
 */
export function sameRequisitionReplacement(row, candidates, { confirmedAt = () => null, freshKeys = new Set() } = {}) {
  if (!row?.company_id || freshKeys.has(row.key)) return null;
  const number = hostRequisitionNumber(row.source_url ?? row.apply_url);
  if (!number) return null;
  const mine = Date.parse(confirmedAt(row.key) ?? '');
  let best = null;
  for (const c of candidates ?? []) {
    if (!c || c.key === row.key || c.company_id !== row.company_id) continue;
    if (hostRequisitionNumber(c.source_url ?? c.apply_url) !== number) continue;
    const fresh = freshKeys.has(c.key);
    const theirs = Date.parse(confirmedAt(c.key) ?? '');
    const wins = fresh
      || (Number.isFinite(theirs) && (!Number.isFinite(mine) || theirs > mine || (theirs === mine && c.key > row.key)));
    if (wins && !best) best = c;
  }
  return best;
}

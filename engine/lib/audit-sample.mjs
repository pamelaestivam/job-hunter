/**
 * audit-sample.mjs: the pure half of the relevance audit (master plan WP-2.0 to WP-2.2).
 *
 * ## The question, and why nothing else answers it
 *
 * The title gate hides most of what is fetched (a median 93%). Whether the hidden roles in her
 * commute box include ones she would apply to is UNMEASURED: the planners' guess ("mostly
 * engineering") is not evidence, and `census.mjs` can count hidden roles but cannot read one.
 * This module builds the SAMPLING FRAME (which hidden roles exist, fresh, in box), draws a
 * SEEDED STRATIFIED SAMPLE from it, and defines the audit file that a later reading stage fills
 * and `kpi.mjs` reads. The runner half (the fetching) is `engine/audit-sample.mjs`; the reading
 * protocol is `docs/21-relevance-audit-protocol.md`.
 *
 * Everything here is pure: no clock, no network, no filesystem except `loadAudits`, so the whole
 * design is testable in a container that cannot reach an employer host.
 *
 * ## Invariants, because the first version of every audit has the same bugs
 *
 *   1. DETERMINISTIC. "Now" is the inventory's own `generated_at` (plan section 4.0), never the
 *      wall clock, and the draw is a function of (frame, seed). Same inputs, same sample, so a
 *      second run can prove it is auditing the same frame.
 *   2. CONSERVED. inventory rows = every named exclusion + the frame, checked by the caller's
 *      counters. A row that vanishes between inventory and frame is a coverage bug in an audit.
 *   3. THE FRAME ADMITS WHAT IT CANNOT SEE. Sitemap employers drop thousands of URLs on the slug
 *      prefilter before any fetch, so they are barely in the inventory and a frame built from it
 *      under-represents exactly the employers where the gate bites hardest. Those URLs are not
 *      persisted anywhere, so the frame names the employers and the counts it is blind to.
 *   4. NOTHING HERE IS SHOWN TO HER. The audit file lives in data/audits/ and is read by
 *      kpi.mjs and by reviewers. Rule 9 (nothing shown that nothing fetched) is not engaged
 *      because nothing is published, and this module is never an input to jobs.json.
 */

import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { wilson, Z_ONE_SIDED_95 } from './wilson.mjs';

export const AUDIT_SCHEMA = 'youwork.audit-sample/1';
export const AUDITS_DIRNAME = 'audits';
/** A carried inventory row older than this is stale (plan WP-0.2a). */
export const FRESH_DAYS = 30;
/** How much of a fetched body an audit file keeps. */
export const BODY_LIMIT = 4000;
/** The default per-employer stratum size. 30 clean reads bound a rate only to about 10%. */
export const DEFAULT_PER_EMPLOYER = 30;

const DAY_MS = 86_400_000;
const sha = s => createHash('sha256').update(s).digest('hex');

/* ───────────────────────────────────────────────────────────── seeded randomness */

/**
 * A seeded generator (mulberry32 over a sha256-derived 32-bit state).
 *
 * Not `Math.random`: an audit nobody can reproduce is an audit nobody can challenge. Seeded
 * from a string so the seed can be a workflow input a human reads and writes down.
 */
export function seededRandom(seed) {
  let a = parseInt(sha(String(seed)).slice(0, 8), 16) >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates on a copy. */
export function seededShuffle(list, seed) {
  const out = list.slice();
  const rnd = seededRandom(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/* ───────────────────────────────────────────────────────────────── the frame */

/**
 * Is this inventory row FRESH, judged against the inventory's own clock?
 *
 * WP-0.2a will stamp `stale: true` on carried rows older than 30 days. Until it lands the same
 * rule is applied here from `carried_from`: a row with no `carried_from` was read in the run that
 * wrote the inventory; a carried row is as old as the run it was carried from. An unparseable
 * `carried_from` cannot be shown fresh, so it is stale.
 */
export function isFreshRow(row, nowMs, days = FRESH_DAYS) {
  if (row.stale === true) return false;
  if (row.stale === false) return true;
  if (!row.carried_from) return true;
  const at = Date.parse(row.carried_from);
  if (Number.isNaN(at)) return false;
  return nowMs - at <= days * DAY_MS;
}

/**
 * Which employers' frames are known to be INCOMPLETE, and by how much.
 *
 * A sitemap employer with `slug_prefilter` drops URLs on the slug before any fetch (health.json
 * `slug_dropped`, `place_dropped`). Those requisitions have no inventory row, so the frame cannot
 * contain them, and `health.json` keeps the COUNT only, never the URLs. They are therefore not
 * recoverable from committed data, and the honest output is a list of who is affected and by how
 * many, not a quiet omission. `place_dropped` is listed too although those URLs are out of box by
 * slug: they are context for how much of a board the inventory never saw.
 *
 * Returns `{ known, incomplete }`. `known` is false when there is no health.json to ask, in which
 * case NO employer can be called complete.
 */
export function incompleteEmployers(health) {
  const per = Array.isArray(health?.per_company) ? health.per_company : null;
  if (!per) return { known: false, incomplete: [] };
  const incomplete = [];
  for (const e of per) {
    const slug = Number(e?.slug_dropped ?? 0);
    const place = Number(e?.place_dropped ?? 0);
    if (!(slug > 0 || place > 0)) continue;
    incomplete.push({
      company_id: e.company ?? e.company_id ?? e.id ?? null,
      slug_dropped_before_fetch: slug,
      place_dropped_before_fetch: place,
      urls_known: e.urls_known ?? null,
      recoverable: false,
      why: 'dropped on the slug prefilter before any fetch; health.json keeps the count and not the URLs, '
        + 'so these requisitions have no inventory row and cannot be sampled',
    });
  }
  incomplete.sort((a, b) => String(a.company_id).localeCompare(String(b.company_id)));
  return { known: true, incomplete };
}

/**
 * The sampling frame: in-box, fresh, live, NOT in the corpus, and hidden by the title gate.
 *
 * "Hidden by the title gate" is recomputed here with scout's own `explainTitle` (passed in, so
 * this module keeps no second copy of the rules): a row whose title PASSES the gate but is not in
 * the corpus was scored and fell below the bar or expired, which is a different statement from
 * "never looked at", and it is not what this audit measures.
 *
 * @param {object} input.inventory  data/box-inventory.json
 * @param {Set<string>|string[]} input.corpusKeys  keys of data/jobs.json rows
 * @param {object} [input.seen]     data/seen.json, to drop requisitions the employer took down
 * @param {object} input.profile    engine/profile/<id>.json
 * @param {Function} input.explainTitle  scout.mjs's explainTitle(title, profile)
 * @param {object} [input.health]   data/health.json
 */
export function buildFrame({ inventory, corpusKeys, seen = {}, profile, explainTitle, health = null, days = FRESH_DAYS }) {
  const rows = inventory?.jobs ?? [];
  const nowMs = Date.parse(inventory?.generated_at);
  if (Number.isNaN(nowMs)) {
    throw new Error('buildFrame: the inventory has no parseable generated_at, so freshness has no clock');
  }
  const inCorpus = corpusKeys instanceof Set ? corpusKeys : new Set(corpusKeys ?? []);

  const excluded = {
    not_in_box: 0, ambiguous: 0, in_corpus: 0, closed: 0, stale: 0, title_passes: 0, no_apply_url: 0, duplicate_key: 0,
  };
  const framed = [];
  const seenKeys = new Set();
  for (const r of rows) {
    if (seenKeys.has(r.key)) { excluded.duplicate_key++; continue; }
    seenKeys.add(r.key);
    if (r.verdict === 'ambiguous') { excluded.ambiguous++; continue; }
    if (r.verdict !== 'in_box') { excluded.not_in_box++; continue; }
    if (inCorpus.has(r.key)) { excluded.in_corpus++; continue; }
    if (seen?.[r.key]?.closed) { excluded.closed++; continue; }
    if (!isFreshRow(r, nowMs, days)) { excluded.stale++; continue; }
    if (!/^https?:\/\//i.test(String(r.apply_url ?? ''))) { excluded.no_apply_url++; continue; }
    const why = explainTitle(r.title, profile);
    if (why.passes) { excluded.title_passes++; continue; }
    framed.push({
      key: r.key,
      company_id: r.company_id,
      company: r.company,
      source: r.source ?? null,
      title: r.title,
      location: r.location ?? null,
      apply_url: r.apply_url,
      posted_at: r.posted_at ?? null,
      carried_from: r.carried_from ?? null,
      title_gate_reason: why.reason,
      title_drops: why.drops ?? [],
    });
  }
  framed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  const strata = {};
  for (const r of framed) {
    const s = (strata[r.company_id] ??= { size: 0, by_reason: {} });
    s.size++;
    s.by_reason[r.title_gate_reason] = (s.by_reason[r.title_gate_reason] ?? 0) + 1;
  }
  const by_reason = {};
  for (const r of framed) by_reason[r.title_gate_reason] = (by_reason[r.title_gate_reason] ?? 0) + 1;

  const { known, incomplete } = incompleteEmployers(health);
  return {
    inventory_rows: rows.length,
    size: framed.length,
    rows: framed,
    by_reason,
    excluded,
    strata,
    // Conservation, stated so a reader can check it without trusting this function.
    conserved: rows.length === framed.length + Object.values(excluded).reduce((a, b) => a + b, 0),
    fingerprint: sha(framed.map(r => r.key).join('\n')).slice(0, 16),
    incomplete,
    incomplete_known: known,
    incomplete_note: known
      ? (incomplete.length
        ? `${incomplete.length} employer(s) dropped URLs before any fetch and those requisitions are not in this frame. `
          + 'Their share of the board is invisible to this audit, so a miss rate measured here does NOT cover them.'
        : 'no employer reported URLs dropped before fetch')
      : 'health.json was not available, so it is unknown which employers dropped URLs before fetch; treat every sitemap employer as incomplete',
  };
}

/* ──────────────────────────────────────────────────────────────── the sample */

/**
 * A seeded, stratified draw: up to `perEmployer` rows from each employer's stratum.
 *
 * Each stratum is shuffled by its OWN seed (`seed|company_id`), so adding or removing an employer
 * never moves another employer's draw, and an employer smaller than the stratum size is read in
 * full (`census`). The result is ordered by draw rank and then employer, round-robin, so a run
 * that stops on its time budget has covered every employer equally rather than the alphabet.
 *
 * @returns {{rows: object[], strata: object, seed: string, per_employer: number, fingerprint: string}}
 */
export function drawSample(frame, { seed, perEmployer = DEFAULT_PER_EMPLOYER, employers = null }) {
  if (seed == null || String(seed) === '') throw new Error('drawSample: a seed is required, an unseeded audit cannot be reproduced');
  if (!Number.isInteger(perEmployer) || perEmployer < 1) throw new Error(`drawSample: per_employer must be a positive integer, got ${perEmployer}`);
  const only = employers && employers.length ? new Set(employers) : null;

  const byCompany = new Map();
  for (const r of frame.rows) {
    if (only && !only.has(r.company_id)) continue;
    if (!byCompany.has(r.company_id)) byCompany.set(r.company_id, []);
    byCompany.get(r.company_id).push(r);
  }

  const strata = {};
  const picked = [];
  for (const company_id of [...byCompany.keys()].sort()) {
    const all = byCompany.get(company_id);
    const draw = seededShuffle(all, `${seed}|${company_id}`).slice(0, perEmployer);
    strata[company_id] = {
      size: all.length,
      sampled: draw.length,
      census: all.length <= perEmployer,
      by_reason: frame.strata[company_id]?.by_reason ?? {},
    };
    draw.forEach((r, rank) => picked.push({ ...r, stratum_size: all.length, draw_rank: rank }));
  }
  picked.sort((a, b) => a.draw_rank - b.draw_rank || (a.company_id < b.company_id ? -1 : a.company_id > b.company_id ? 1 : 0));
  const rows = picked.map((r, i) => ({ n: i + 1, ...r }));
  return {
    rows,
    strata,
    seed: String(seed),
    per_employer: perEmployer,
    employers_filter: only ? [...only].sort() : null,
    fingerprint: sha(rows.map(r => r.key).join('\n')).slice(0, 16),
  };
}

/* ───────────────────────────────────────────────────── reading one fetched page */

const norm = s => String(s ?? '').toLowerCase().replace(/&amp;/g, '&').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Does the title on a fetched page agree with the title we sampled?
 *
 * A requisition URL that redirects to a generic page, or a sitemap that went stale, can answer
 * 200 with a real posting that is NOT the one sampled, and reading that body would score the
 * wrong job. Lenient on purpose (equal, either contains the other, or at least half the words
 * shared), because employers retitle slightly between feeds; strict enough that a different job
 * fails.
 */
export function titlesAgree(sampled, onPage) {
  const a = norm(sampled);
  const b = norm(onPage);
  if (!a || !b) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const A = new Set(a.split(' '));
  const B = new Set(b.split(' '));
  let shared = 0;
  for (const w of A) if (B.has(w)) shared++;
  return shared / new Set([...A, ...B]).size >= 0.5;
}

/**
 * Does a page with NO declared posting still speak about the sampled requisition?
 *
 * The prose fallback reads the longest run of text on a page, so a redirect to a generic search
 * page or to another job would be read, scored and counted as this requisition's body. A real
 * requisition page repeats its own title (heading, <title> or og:title); one that does not is
 * not evidence about the row. True when the page's own title agrees with the sampled one, or the
 * sampled title appears in the visible text. Deliberately loose on the first and strict on the
 * second: a site title such as "Careers | Acme" must not reject a page whose heading is right.
 */
export function pageNamesTitle(sampledTitle, html, onPageTitle = null) {
  if (onPageTitle && titlesAgree(sampledTitle, onPageTitle)) return true;
  const want = norm(sampledTitle);
  if (!want) return false;
  const text = norm(String(html ?? '')
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' '));
  return ` ${text} `.includes(` ${want} `);
}

/**
 * Pick THE posting for this row out of the postings a page carries.
 *
 * A requisition page normally carries exactly one. If it carries several (a related-jobs
 * carousel marked up as JobPosting) bodies must not be mixed, so the row's own identifier or URL
 * decides, and when nothing does the answer is "ambiguous" rather than the first one.
 */
export function selectPosting(postings, row) {
  if (!postings?.length) return { posting: null, reason: 'no_posting' };
  if (postings.length === 1) return { posting: postings[0], reason: null };
  const atsId = String(row.key ?? '').slice(String(row.key ?? '').indexOf(':') + 1);
  const hit = postings.find(p => (p.identifier != null && String(p.identifier) === atsId)
    || (p.url && row.apply_url && String(p.url).replace(/\/$/, '') === String(row.apply_url).replace(/\/$/, '')));
  return hit ? { posting: hit, reason: null } : { posting: null, reason: 'ambiguous_page' };
}

/**
 * Check the audit's counters against each other.
 *
 * A counter that does not agree with its neighbours is how a silent drop looks from outside, so
 * a run asserts these before it writes anything (delivery gate 4: a counter on both sides of
 * every gate, and every counter must agree).
 */
export function checkCounters(c) {
  const bad = [];
  const sum = o => Object.values(o ?? {}).reduce((x, y) => x + y, 0);
  // I1: every sampled row ends in exactly one terminal state.
  if (c.sampled !== c.read + c.failed + c.not_attempted) {
    bad.push(`sampled (${c.sampled}) != read (${c.read}) + failed (${c.failed}) + not_attempted (${c.not_attempted})`);
  }
  // I2: every request sent either answered or errored.
  if (c.requested !== c.fetched + c.request_errors) {
    bad.push(`requested (${c.requested}) != fetched (${c.fetched}) + request_errors (${c.request_errors})`);
  }
  // I3: every page that answered was either read or failed AFTER fetching.
  if (c.fetched !== c.read + c.post_fetch_failures) {
    bad.push(`fetched (${c.fetched}) != read (${c.read}) + post_fetch_failures (${c.post_fetch_failures})`);
  }
  // I4: every failure has exactly one cause class, and the by-reason table sums to the total.
  if (c.failed !== c.robots_refused + c.request_errors + c.post_fetch_failures) {
    bad.push(`failed (${c.failed}) != robots_refused (${c.robots_refused}) + request_errors (${c.request_errors}) + post_fetch_failures (${c.post_fetch_failures})`);
  }
  if (c.failed !== sum(c.failed_by_reason)) bad.push(`failed (${c.failed}) != sum of failed_by_reason (${sum(c.failed_by_reason)})`);
  // I5: how the bodies were read accounts for every read.
  if (c.read !== sum(c.read_by_via)) bad.push(`read (${c.read}) != sum of read_by_via (${sum(c.read_by_via)})`);
  return bad;
}

/* ──────────────────────────────────────────────── the audit file, and its reader */

/**
 * Is this verdict a MISS?
 *
 * Plan WP-2.2: a miss is a `fit-critic` verdict at or above the referral bar. A title-only
 * dismissal (stage one) is never a miss. One definition, used by the KPI reader and by whoever
 * tallies a review, so a tally by hand and the dial cannot disagree.
 */
export function isMiss(verdict, referralBar) {
  if (!verdict || verdict.outcome !== 'read') return false;
  return typeof verdict.score === 'number' && verdict.score >= referralBar;
}

/** Problems with a verdict's shape; empty when it is usable. */
export function verdictProblems(v) {
  if (v == null) return [];
  if (typeof v !== 'object') return ['verdict is not an object'];
  const bad = [];
  if (v.outcome !== 'dismissed_title' && v.outcome !== 'read') bad.push(`outcome "${v.outcome}" is neither dismissed_title nor read`);
  if (v.outcome === 'read' && typeof v.score !== 'number') bad.push('a read verdict needs a numeric score');
  if (!v.reviewer) bad.push('a verdict names its reviewer');
  return bad;
}

/**
 * Summarise one audit file into the numbers the KPI shows.
 *
 * Status:
 *   `failed`      the run itself failed (zero fetched / zero read), there is nothing to review
 *   `unreviewed`  the file is a sample with bodies and no completed review
 *   `invalid`     a verdict is malformed, so nothing can be concluded from it
 *   `reviewed`    `review.status === 'reviewed'` and at least one verdict
 *
 * Only `reviewed` yields a rate. The bound is computed over rows that were actually judged, and
 * rows that could be neither dismissed by title nor read are reported as `unreadable`, with the
 * worst case (every one a miss) beside the bound, because dropping them silently flatters it.
 */
export function summariseAudit(audit, { z = Z_ONE_SIDED_95 } = {}) {
  const base = {
    file: audit?.file ?? null,
    // Files written before the tool stamped generated_at are dated by when their run ended.
    generated_at: audit?.generated_at ?? audit?.run?.finished_at ?? audit?.run?.started_at ?? null,
    seed: audit?.run?.seed ?? null,
    frame_size: audit?.frame?.size ?? null,
    frame_incomplete_employers: (audit?.frame?.incomplete ?? []).map(e => e.company_id),
    // In-box-unknown rows are outside the frame by design; a rate must not be read as covering them.
    frame_excluded_ambiguous: audit?.frame?.excluded?.ambiguous ?? 0,
  };
  if (!audit || audit.schema !== AUDIT_SCHEMA) return { ...base, status: 'invalid', problems: ['not an audit-sample file'] };
  if (audit.run?.status && audit.run.status !== 'ok') return { ...base, status: 'failed', problems: [audit.run.exit_reason ?? audit.run.status] };

  const bar = audit.referral_bar;
  const rows = audit.sample ?? [];
  const problems = [];
  for (const r of rows) for (const p of verdictProblems(r.verdict)) problems.push(`#${r.n}: ${p}`);
  if (typeof bar !== 'number') problems.push('the file does not state its referral_bar');
  if (problems.length) return { ...base, status: 'invalid', problems };

  const judged = rows.filter(r => r.verdict);
  const readable = rows.filter(r => r.fetch?.status === 'read');
  // A page that answered and said the requisition is closed or gone is OUTSIDE the population
  // (nothing to apply to), not an unreadable member of it; counting it would inflate the worst case.
  const notLive = rows.filter(r => !r.verdict && r.fetch?.reason === 'posting_not_live');
  const unreadable = rows.filter(r => !r.verdict && r.fetch?.status !== 'read' && r.fetch?.reason !== 'posting_not_live');
  const complete = audit.review?.status === 'reviewed'
    && readable.every(r => r.verdict)
    && judged.length > 0;
  if (!complete) {
    return {
      ...base, status: 'unreviewed', sampled: rows.length, read: readable.length, judged: judged.length,
      problems: judged.length ? ['review.status is not "reviewed" or a readable row has no verdict'] : [],
    };
  }

  const n = judged.length;
  const k = judged.filter(r => isMiss(r.verdict, bar)).length;
  const w = wilson(k, n, { z });
  const worst = wilson(k + unreadable.length, n + unreadable.length, { z });

  // Frame-weighted point estimate: pooled k/n over-counts small strata read in full and
  // under-counts the big ones, and the strata differ a lot in size.
  const perStratum = {};
  for (const r of judged) {
    const s = (perStratum[r.company_id] ??= { n: 0, k: 0, size: audit.frame?.strata?.[r.company_id]?.size ?? null });
    s.n++;
    if (isMiss(r.verdict, bar)) s.k++;
  }
  let num = 0;
  let den = 0;
  for (const s of Object.values(perStratum)) {
    if (s.size) { num += s.size * (s.k / s.n); den += s.size; }
  }
  const uncovered = Object.entries(audit.frame?.strata ?? {})
    .filter(([id, s]) => s.size > 0 && !perStratum[id]).map(([id]) => id);

  return {
    ...base,
    status: 'reviewed',
    reviewed_by: audit.review?.reviewed_by ?? null,
    n, k,
    rate: w.p,
    upper: w.upper,
    lower: w.lower,
    weighted_rate: den ? num / den : null,
    unreadable: unreadable.length,
    not_live: notLive.length,
    upper_if_unreadable_all_miss: worst.upper,
    strata_uncovered: uncovered,
    bound: { method: 'wilson', sides: z === Z_ONE_SIDED_95 ? 'one-sided upper' : 'custom', confidence: 0.95, z },
    referral_bar: bar,
  };
}

/**
 * The audit the KPI should quote: the newest REVIEWED one, or null.
 *
 * "Newest" is by `generated_at`, not file name, so a hand-renamed file cannot reorder history.
 * Unreviewed and failed files are returned in `others` so the KPI can say WHY it is silent
 * ("an audit exists and nobody has read it") rather than just "not measured".
 */
export function latestReviewedAudit(audits) {
  const summaries = (audits ?? []).map(a => summariseAudit(a));
  // Newest first; a tie (or two undated files) falls to the file name, newest name first, so the
  // result never depends on directory listing order.
  const ordered = summaries.slice().sort((a, b) =>
    String(b.generated_at ?? '').localeCompare(String(a.generated_at ?? '')) || String(b.file ?? '').localeCompare(String(a.file ?? '')));
  return {
    reviewed: ordered.find(s => s.status === 'reviewed') ?? null,
    others: ordered.filter(s => s.status !== 'reviewed'),
  };
}

/**
 * Read every audit file in `<dataDir>/audits/`. A missing directory is an empty list; an
 * unparseable file is reported as an invalid summary rather than skipped, because a corrupt
 * audit that vanishes silently is the failure this reader exists to avoid.
 */
export async function loadAudits(dataDir) {
  const dir = join(dataDir, AUDITS_DIRNAME);
  let names;
  try { names = (await readdir(dir)).filter(f => f.endsWith('.json')).sort(); } catch { return []; }
  const out = [];
  for (const f of names) {
    try {
      const a = JSON.parse(await readFile(join(dir, f), 'utf8'));
      out.push({ ...a, file: f });
    } catch (e) {
      out.push({ file: f, schema: 'unparseable', parse_error: e.message });
    }
  }
  return out;
}

/** `<date>.json`, or `<date>-2.json` and so on: an audit file is never overwritten (it may carry a review). */
export function auditFileName(dateISO, existing = []) {
  const day = String(dateISO).slice(0, 10);
  const taken = new Set(existing);
  if (!taken.has(`${day}.json`)) return `${day}.json`;
  for (let i = 2; i < 1000; i++) if (!taken.has(`${day}-${i}.json`)) return `${day}-${i}.json`;
  throw new Error(`auditFileName: no free name for ${day}`);
}

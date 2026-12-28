/**
 * openings.mjs: when one job is posted N times, it is one job with N openings.
 *
 * Why this exists
 * ---------------
 * Employers routinely open several requisitions for the same seat. Glean has four
 * "GTM Enablement Manager" requisitions whose descriptions are byte-identical, all posted the
 * same day; Roku has three "Senior Product Manager, Recommendations"; Oracle, Apple, Meta,
 * KLA and Glean again all do the same thing on a smaller scale. Measured on the 2026-08-27
 * corpus: 8 groups, 10 redundant rows, 2 of them at or above the referral bar.
 *
 * The digest is a document she scans in four seconds a card. Spending four of those cards on
 * one job is a straightforward loss, and it gets worse as the registry grows.
 *
 * Why this is NOT a dedup
 * -----------------------
 * Because a naive dedup on company + title + office would be wrong, and it would be wrong on
 * the roles that matter. Adobe carries three separate "Senior Product Manager" requisitions
 * whose descriptions differ by two thousand characters and whose scores differ by eleven
 * points: three different jobs sharing a generic title, and collapsing them would hide two
 * real openings behind one card. Twenty-five of the thirty title-collision groups in that
 * corpus are of that kind.
 *
 * So the fingerprint is the DESCRIPTION, normalised. Two requisitions are the same posting
 * when the employer wrote the same words about them; anything else is two jobs. A false
 * collapse hides a real opening from her, which is strictly worse than a wasted card, so the
 * test is deliberately strict and errs toward keeping both.
 *
 * And nothing is deleted. Every requisition keeps its pick code, stays in `data/jobs.json`,
 * and can still be asked for by name. The group is a RENDERING fact: one card, and the count
 * printed on it, because four openings of one seat is better odds than one and she should be
 * told so rather than have it taken away.
 */

import { createHash } from 'node:crypto';

/**
 * Normalise a description down to the words in it.
 *
 * Whitespace, punctuation and case are all things an ATS varies between two copies of one
 * posting: the measured groups included pairs differing by exactly two characters. Anything
 * that survives this is a real difference in what the employer wrote.
 */
export function descriptionFingerprint(text) {
  const norm = String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  // A posting with no body cannot be fingerprinted, and treating "no body" as a fingerprint
  // would collapse every bodyless requisition at an employer into one card. Three Meta rows in
  // the corpus this shipped against carry bodies under 400 characters for exactly that reason.
  if (norm.length < MIN_BODY) return null;
  return createHash('sha1').update(norm).digest('hex').slice(0, 16);
}

/** Below this there is not enough text to claim two postings are the same one. */
export const MIN_BODY = 400;

/** The group key: same employer, same title, same office, same words. */
export function openingKey(j) {
  const fp = descriptionFingerprint(j.description);
  if (!fp) return null;
  const office = (j.geo?.matched ?? [])[0] ?? '';
  return `${j.company_id}|${String(j.title ?? '').toLowerCase().trim()}|${office}|${fp}`;
}

/**
 * ONE JOB LISTED BY TWO EMPLOYERS OF OURS (2026-12-28). A group's companies share one Workday server and one numbering: requisition R119974 is on RELX's own
 * career site and on LexisNexis Risk Solutions', JR371631 on Salesforce's and Slack's. 27 such pairs on the remote list and 18 on the San Francisco one, every
 * one with the same title. The same number on the same server, listed by a DIFFERENT employer row, is one job: one card, one table row, both codes kept.
 * Null when the row has no requisition number of its own (its id is a path), so nothing is folded on a guess.
 */
export function twinKey(j) {
  const m = String(j?.apply_url ?? '').match(/^https:\/\/([a-z0-9-]+\.wd\d+\.myworkdayjobs\.com)\//i);
  const id = String(j?.key ?? '').slice(String(j?.company_id ?? '').length + 1);
  return m && /^[A-Z]{0,4}[-_]?\d{4,}$/i.test(id) ? `${m[1].toLowerCase()}|${id.toUpperCase()}|${String(j.title ?? '').toLowerCase().trim()}` : null;
}

/** One row per job for a table: the copy she already works on is kept, else the first in the caller's order. `folded` counts the rows left out. */
export function foldTwins(rows, { mine = () => false } = {}) {
  const kept = new Map(); const out = []; let folded = 0;
  for (const j of rows ?? []) {
    const k = twinKey(j), at = k ? kept.get(k) : undefined;
    if (at === undefined || out[at].company_id === j.company_id) { if (k && at === undefined) kept.set(k, out.length); out.push(j); continue; }
    folded++;
    if (mine(j) && !mine(out[at])) out[at] = j;
  }
  return { rows: out, folded };
}

/**
 * Group a scored list into one entry per distinct posting.
 *
 * Returns the rows to RENDER, each carrying `openings` when it stands for more than one
 * requisition, plus the counters. Order is preserved: the first row of a group keeps that
 * group's place, so nothing is reordered as a side effect of grouping.
 *
 * The representative is the first row in the list, which is the caller's own ranking. It is
 * NOT the highest-scoring row, deliberately: identical descriptions can still score a couple
 * of points apart purely on freshness, and silently promoting the fresher twin would make the
 * card's score disagree with the corpus for no gain.
 */
/** The row this one repeats, by either rule, or null; the row's keys then stand for that group. Shared by the cards and the counter, so they cannot disagree. */
function firstOfGroup(seen, j) {
  const t = twinKey(j), o = openingKey(j);
  const byTwin = t ? seen.get(`t:${t}`) : null;
  const twin = Boolean(byTwin && byTwin.row.company_id !== j.company_id);
  const g = twin ? byTwin : (o ? seen.get(`o:${o}`) : null) ?? null;
  for (const k of [t && `t:${t}`, o && `o:${o}`]) if (k && !seen.has(k)) seen.set(k, { row: g?.row ?? j });
  return { first: g?.row ?? null, twin };
}

export function groupOpenings(jobs) {
  const seen = new Map();
  const render = [];
  let collapsed = 0;
  /**
   * IDEMPOTENT. `siblings` and `openings` are rendering state written onto the caller's own row
   * objects, so a second call over the same array would otherwise append a second copy of every
   * sibling and report four openings of a seat that has two. Nothing calls it twice today; the
   * cost of that staying true is one line, and the cost of it quietly stopping being true is a
   * card that overstates her odds.
   */
  for (const j of jobs ?? []) { delete j.siblings; delete j.openings; }
  for (const j of jobs ?? []) {
    const { first, twin } = firstOfGroup(seen, j);
    if (!first) { render.push(j); continue; }
    (first.siblings ??= []).push({ pick_id: j.pick_id, key: j.key, apply_url: j.apply_url, score: j.fit?.score ?? null, ...(twin ? { twin_of: j.company } : {}) });
    collapsed++;
  }
  /**
   * COUNT THE CASE THE REPRESENTATIVE RULE CANNOT SEE, because it is silent and it demotes.
   *
   * The representative is the caller's first row, deliberately (see above), and that is only
   * equivalent to "the best opening in this group" while the caller's list is sorted by score
   * descending. Nothing in this module enforces that, and nothing asked the caller to promise
   * it. If it ever stops being true, a group whose best twin scores above the apply bar is
   * rendered by a twin that scores below it: the card silently drops a band, the requisition
   * is still in the corpus and still pickable by number, and nothing says a word.
   *
   * That is not hypothetical arithmetic. Measured on the 2026-09-06 corpus, three of the
   * eleven folded groups hold twins with different scores, and Glean's "Senior Demand
   * Generation Manager" pair is 66 and 57 against an apply bar of exactly 66. It renders
   * correctly today only because the corpus happens to arrive score-sorted.
   *
   * So this does not override the deliberate choice, it instruments it: `understated` is the
   * number of groups whose representative is not the highest scorer in its own group, and the
   * suite pins it at zero against the real corpus. A sort change that would cost her an
   * apply-band role now fails a test instead of quietly rewriting her morning list.
   */
  let understated = 0;
  for (const j of render) {
    if (!j.siblings) continue;
    j.openings = j.siblings.length + 1;
    const best = Math.max(...j.siblings.map(s => s.score ?? -Infinity));
    if (best > (j.fit?.score ?? -Infinity)) {
      understated++;
      j.understated_by = best - (j.fit?.score ?? 0);
    }
  }
  return { render, collapsed, groups: render.filter(j => j.openings).length, understated };
}

/** Redundant rows in a corpus, for the scoreboard. Counts, never changes anything. */
export function countRedundant(jobs) {
  const seen = new Map(), groups = new Set();
  let redundant = 0;
  for (const j of jobs ?? []) { const { first } = firstOfGroup(seen, j); if (first) { redundant++; groups.add(first); } }
  return { redundant, groups: groups.size };
}

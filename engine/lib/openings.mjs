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
    const k = openingKey(j);
    if (!k) { render.push(j); continue; }
    const first = seen.get(k);
    if (!first) {
      seen.set(k, j);
      render.push(j);
      continue;
    }
    (first.siblings ??= []).push({ pick_id: j.pick_id, key: j.key, apply_url: j.apply_url, score: j.fit?.score ?? null });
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
  const counts = new Map();
  for (const j of jobs ?? []) {
    const k = openingKey(j);
    if (!k) continue;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  let redundant = 0;
  let groups = 0;
  for (const n of counts.values()) if (n > 1) { redundant += n - 1; groups++; }
  return { redundant, groups };
}

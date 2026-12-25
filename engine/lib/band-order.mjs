/**
 * The order in which a capped band (the rescue band and the stretch band in engine/scout.mjs) chooses its rows: the fit score, high to
 * low, then the employer's own posted date (else the feed's own sighting date), newest first (a row with neither after every dated row), then the requisition key.
 *
 * Why a tie-break at all (measured 2026-12-25): her stretch band showed 40 of 289 eligible roles and all 40 scored exactly 40, the
 * highest score under the review bar. The old order was the score alone, so which 40 of the tied roles she saw depended on the order the
 * sweep happened to read its employers: the same data read in another order gave another list, and the shared feed, scored on its own,
 * kept a different 40 (13 of her rows were missing from it for that reason alone). Every key below is a property of the row as the
 * employer published it, never of a reader's history (no first-seen date), so the choice is the same whoever reads the same rows.
 */
// The employer's date, else the shared feed's own sighting date (lib/feed.mjs feedFirstSeen), which every reader of the feed shares and
// which is never a cold-start guess (review 2026-12-25: 11 of her 40 stretch rows, at Google, Microsoft, TikTok, PayPal and Snap, had no
// employer date and would have sorted after every dated row). Still never the reader's own first-seen date.
const postedMs = j => {
  for (const v of [j?.posted_at, j?.feed_first_seen]) { const t = Date.parse(v ?? ''); if (Number.isFinite(t)) return t; }
  return -Infinity;
};
export function bandOrder(a, b) {
  const s = (Number(b?.fit?.score) || 0) - (Number(a?.fit?.score) || 0);
  if (s) return s;
  const p = postedMs(b) - postedMs(a);
  if (p && Number.isFinite(p)) return p;
  if (postedMs(a) !== postedMs(b)) return postedMs(a) === -Infinity ? 1 : -1;
  const ka = String(a?.key ?? ''), kb = String(b?.key ?? '');
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

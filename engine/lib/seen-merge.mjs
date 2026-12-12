/**
 * seen-merge.mjs, union two sighting ledgers without losing either.
 *
 * `data/seen.json` is the only file in `data/` that a fresh fetch cannot rebuild. Every
 * other generated file is re-derived from scratch by the next sweep; this one carries
 * `first_seen`, which is the whole basis of the freshness signal, and `pick_n`, which is
 * the identity the candidate replies with.
 *
 * When two branches each carry a scout run, git offers to merge it. Both of the obvious
 * resolutions destroy data, and on 2026-08-19 one of them did:
 *
 *   * A LINE MERGE interleaves two JSON documents into a third that parses and means
 *     nothing.
 *   * PICKING A SIDE assumes one ledger contains the other. Measured on the two sides of
 *     merge ccacb90, neither did: 1753 entries against 1272, with 501 keys only in the
 *     first and 20 only in the second. Taking the larger side dropped twenty
 *     requisitions' first_seen, four of them at employers we had waited weeks to read.
 *
 * So the resolution is a union, and the merge rules come from what each field promises:
 *
 *   first_seen   EARLIEST wins. store.mjs says it "is written once and never moved
 *                backwards"; when two ledgers disagree, the earlier one is the one that
 *                kept that promise. (8 entries disagreed on the measured pair.)
 *   last_seen    LATEST wins, and the record with the latest last_seen is the one that
 *                looked at the board most recently, so it also supplies the descriptive
 *                fields and the open/closed state.
 *   closed,      taken from that same most-recently-seen record, as a set. Copying the
 *   filtered_out flag without its timestamp, or the timestamp without the flag, produces
 *                an entry that claims to be closed on no date, which pruneSeen then
 *                keeps forever.
 *   pick_n       the EARLIEST-minted side wins, because the code she was shown is the one
 *                that has to keep meaning the same job. A genuine collision, two
 *                different keys holding one number, which is exactly what independent
 *                minting on two branches produces, is re-minted and REPORTED, never
 *                silently kept.
 *
 * Pure and side-effect free so the suite can drive it. `merge-data.mjs` is the CLI.
 */

/** Parse an ISO date to a number, treating anything unparseable as absent. */
const t = v => {
  const n = Date.parse(v ?? '');
  return Number.isFinite(n) ? n : null;
};

/** The fields that describe the requisition rather than our history with it. */
const DESCRIPTIVE = ['content_key', 'company_id', 'company', 'title', 'apply_url', 'source_url'];

/** The open/closed state, which only ever travels as a complete set. */
const STATE = ['closed', 'closed_at', 'filtered_out', 'filtered_at'];

/**
 * Merge one key's two records.
 *
 * @returns {{record: object, notes: string[]}}
 */
export function mergeEntry(key, a, b) {
  const notes = [];
  if (!a) return { record: { ...b }, notes };
  if (!b) return { record: { ...a }, notes };

  const aFirst = t(a.first_seen);
  const bFirst = t(b.first_seen);
  // The record that saw the board last is the authority on what the board currently says.
  const aLast = t(a.last_seen) ?? -Infinity;
  const bLast = t(b.last_seen) ?? -Infinity;
  const recent = aLast >= bLast ? a : b;
  const older = recent === a ? b : a;

  const record = { ...older, ...recent };

  // first_seen: earliest wins, and its `origin` travels with it. Taking the earlier date
  // while keeping the later record's origin label would describe the wrong derivation.
  if (aFirst != null && bFirst != null && aFirst !== bFirst) {
    const earlier = aFirst <= bFirst ? a : b;
    record.first_seen = earlier.first_seen;
    if (earlier.origin) record.origin = earlier.origin;
    notes.push(
      `${key}: first_seen disagreed (${a.first_seen} vs ${b.first_seen}), kept the earlier`
    );
  } else if (aFirst == null || bFirst == null) {
    const known = aFirst != null ? a : (bFirst != null ? b : null);
    if (known) { record.first_seen = known.first_seen; if (known.origin) record.origin = known.origin; }
  }

  // last_seen: latest wins. `recent` already holds it, but be explicit rather than relying
  // on spread order to carry a field this load-bearing.
  const latest = Math.max(aLast, bLast);
  if (Number.isFinite(latest)) record.last_seen = (aLast >= bLast ? a : b).last_seen;

  // State travels as a set from the most recently seen record. A req the newer side saw
  // live is not closed, whatever the older side recorded.
  for (const f of STATE) delete record[f];
  for (const f of STATE) if (recent[f] !== undefined) record[f] = recent[f];

  // Descriptive fields follow the same authority.
  for (const f of DESCRIPTIVE) if (recent[f] !== undefined) record[f] = recent[f];

  // pick_n is an identity. If both minted one and they differ, the earlier-first_seen side
  // is the code she is likelier to have already been shown.
  const aN = Number.isInteger(a.pick_n) ? a.pick_n : null;
  const bN = Number.isInteger(b.pick_n) ? b.pick_n : null;
  if (aN != null && bN != null && aN !== bN) {
    const earlier = (aFirst ?? Infinity) <= (bFirst ?? Infinity) ? a : b;
    record.pick_n = earlier.pick_n;
    notes.push(`${key}: pick_n disagreed (${aN} vs ${bN}), kept ${record.pick_n}`);
  } else if (aN != null || bN != null) {
    record.pick_n = aN ?? bN;
  }

  return { record, notes };
}

/**
 * Union two ledgers.
 *
 * @param {object} a  one side, typically `ours`
 * @param {object} b  the other side, typically `theirs`
 * @param {{authoritative?: Record<string, number>}} [options]
 *   `authoritative` is the key -> pick_n map asserted by the corpus that SURVIVES the
 *   resolution, read out of the winning `jobs.json`. It decides pick-code collisions.
 *
 *   This matters more than it looks. Two branches minting independently produced 19
 *   collisions on the measured pair: codes 521 to 541 each naming a different requisition
 *   on each side. Resolving those by first_seen alone can move a code AWAY from the
 *   requisition the surviving corpus already published under it, which leaves `jobs.json`
 *   saying `B536` and the ledger saying 795 for the same key. The next sweep then renders
 *   a code that is in no digest she holds. So the surviving corpus wins, and the other key
 *   is re-minted; first_seen only breaks ties the corpus says nothing about.
 * @returns {{seen: object, stats: object, notes: string[]}}
 */
export function unionSeen(a, b, { authoritative = null } = {}) {
  const A = a ?? {};
  const B = b ?? {};
  const keys = new Set([...Object.keys(A), ...Object.keys(B)]);
  const seen = {};
  const notes = [];
  let onlyA = 0, onlyB = 0, both = 0;

  for (const k of [...keys].sort()) {
    if (A[k] && B[k]) both++;
    else if (A[k]) onlyA++;
    else onlyB++;
    const { record, notes: n } = mergeEntry(k, A[k], B[k]);
    seen[k] = record;
    notes.push(...n);
  }

  // Before anything else about codes: the surviving corpus is right about its own. If it
  // publishes a key under a code, the ledger says that code, whatever either side held.
  if (authoritative) {
    for (const [k, n] of Object.entries(authoritative)) {
      if (!Number.isInteger(n) || !seen[k]) continue;
      if (seen[k].pick_n !== n) {
        notes.push(`${k}: pick_n ${seen[k].pick_n ?? 'none'} -> ${n}, matching the surviving corpus`);
        seen[k].pick_n = n;
      }
    }
  }
  const pinned = new Set(Object.keys(authoritative ?? {}));

  // A collision is two DIFFERENT keys holding one pick_n, which independent minting on two
  // branches produces routinely. assignPickIds seeds `taken` from the whole ledger, so it
  // will not create one; it also will not repair one, because both keys already have a
  // number and it only mints for keys that do not. Repair it here, keeping the number for
  // whichever requisition was seen first, and say so.
  const byN = new Map();
  for (const [k, v] of Object.entries(seen)) {
    if (!Number.isInteger(v.pick_n)) continue;
    if (!byN.has(v.pick_n)) byN.set(v.pick_n, []);
    byN.get(v.pick_n).push(k);
  }
  const taken = new Set(byN.keys());
  let nextN = 1;
  const mint = () => { while (taken.has(nextN)) nextN++; taken.add(nextN); return nextN; };
  let reminted = 0;
  for (const [n, ks] of [...byN.entries()].sort((x, y) => x[0] - y[0])) {
    if (ks.length < 2) continue;
    // The surviving corpus keeps the code. Where it names none of the colliding keys,
    // earliest first_seen keeps it. Either way the rest are re-minted.
    const ordered = [...ks].sort((x, y) => {
      const px = pinned.has(x) ? 0 : 1;
      const py = pinned.has(y) ? 0 : 1;
      if (px !== py) return px - py;
      return (t(seen[x].first_seen) ?? Infinity) - (t(seen[y].first_seen) ?? Infinity);
    });
    for (const k of ordered.slice(1)) {
      const fresh = mint();
      notes.push(`${k}: pick_n ${n} collided with ${ordered[0]}, re-minted as ${fresh}`);
      seen[k].pick_n = fresh;
      reminted++;
    }
  }

  return {
    seen,
    stats: { total: Object.keys(seen).length, only_ours: onlyA, only_theirs: onlyB, in_both: both, pick_n_reminted: reminted },
    notes,
  };
}

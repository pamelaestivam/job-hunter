// The lake's append-only history (lake integrity round 3, docs/46 section 5). A posting row says what is true now; an event says what happened and when.
// Kinds: first_seen, closed, reopened (the lifecycle) and changed (title, url or location text moved). Events are only ever inserted, never updated or deleted.
// `reconcile` is the one safety net: after any merge or build it adds the lifecycle event a path forgot to write, so the events always replay to the postings
// table (shadow projection) and a path that forgets is counted, not silent. One definition, imported by the harvest merge, the corpus build and the integrity report.

import { readFileSync } from 'node:fs';
import { BOARD_CLOSE_HOLD_MIN, BOARD_CLOSE_HOLD_SHARE, storedIdFits } from './harvest.mjs';   // circular with harvest.mjs: read only at call time, never at load
import { workdayPathKey, safeDecode } from '../workday-pages.mjs';

export const LIFECYCLE = ['first_seen', 'closed', 'reopened'];
const LAST_LIFECYCLE = "(SELECT e.kind FROM events e WHERE e.key = p.key AND e.kind IN ('first_seen','closed','reopened') ORDER BY e.id DESC LIMIT 1)";

export function eventWriter(db) {
  const ins = db.prepare('INSERT INTO events (key, at, run, kind, field, old, new, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  return { add: (key, at, run, kind, { field = null, old = null, next = null, reason = null } = {}) => { ins.run(key, at ?? null, run ?? null, kind, field, old == null ? null : String(old), next == null ? null : String(next), reason); } };
}

/** Add the lifecycle event any path forgot. Returns counts so a forgetting path shows up as a number. */
export function reconcile(db, { at = new Date().toISOString(), run = null } = {}) {
  const n = {};
  n.first_seen = Number(db.prepare("INSERT INTO events (key, at, run, kind, reason) SELECT key, first_seen, ?, 'first_seen', 'reconcile' FROM postings p WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.key = p.key AND e.kind = 'first_seen')").run(run).changes);
  n.closed = Number(db.prepare(`INSERT INTO events (key, at, run, kind, reason) SELECT key, closed_at, ?, 'closed', 'reconcile' FROM postings p WHERE closed_at IS NOT NULL AND COALESCE(${LAST_LIFECYCLE}, '') <> 'closed'`).run(run).changes);
  n.reopened = Number(db.prepare(`INSERT INTO events (key, at, run, kind, reason) SELECT key, ?, ?, 'reopened', 'reconcile' FROM postings p WHERE closed_at IS NULL AND ${LAST_LIFECYCLE} = 'closed'`).run(at, run).changes);
  return n;
}

/**
 * Closures made on an invalid basis, voided by name (engine/lib/market/voided-closures.json). A row whose LAST lifecycle event is one of these closures
 * (same run, same reason) is reopened, with a `reopened` event whose reason is `closure_voided`. A row closed again later, or reopened since, has a newer
 * lifecycle event and is left alone, so the repair is idempotent and never undoes a later, valid close. Reopening is the safe direction: a posting that
 * really closed is closed again by the next complete read of its board. Returns { reopened, by_run }.
 */
export const VOIDED_CLOSURES = Object.freeze(JSON.parse(readFileSync(new URL('./voided-closures.json', import.meta.url), 'utf8')).voided);
export function voidClosures(db, list = VOIDED_CLOSURES, opts = {}) {
  // a savepoint: one unit whether or not the caller holds a transaction, and fast (one commit, not one per row)
  db.exec('SAVEPOINT void_closures');
  try { const out = voidClosuresIn(db, list, opts); db.exec('RELEASE void_closures'); return out; }
  catch (e) { db.exec('ROLLBACK TO void_closures'); db.exec('RELEASE void_closures'); throw e; }
}

function voidClosuresIn(db, list, { at = new Date().toISOString(), run = null } = {}) {
  const out = { reopened: 0, by_run: {}, boards_downgraded: 0 };
  const ev = eventWriter(db);
  const pick = db.prepare(`SELECT p.key FROM postings p WHERE p.closed_at IS NOT NULL AND EXISTS (SELECT 1 FROM events e WHERE e.id = (SELECT e2.id FROM events e2 WHERE e2.key = p.key AND e2.kind IN ('first_seen','closed','reopened') ORDER BY e2.id DESC LIMIT 1) AND e.kind = 'closed' AND e.run = ? AND e.reason = ?)`);
  const reopen = db.prepare('UPDATE postings SET closed_at = NULL WHERE key = ? AND closed_at IS NOT NULL');
  // the read that made a voided closure was not a complete read either: a board whose LATEST read is that run and is still recorded complete becomes a
  // window (a board read again since keeps its newer state), so the clear ledger never sees a reopened row on a "complete" board that did not list it
  // labelled as every census read now is: a sitemap window (2026-12-23 review: a label of its own counted as an explanation by relabelling alone)
  const downgrade = db.prepare("UPDATE boards SET last_read_state = 'window', window_reason = ? WHERE last_read_run = ? AND last_read_state = 'complete'");
  // a hold the voided run placed may not serve as the first of two agreeing reads
  const hasHolds = Boolean(db.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'close_holds'").get());
  const dropHolds = hasHolds ? db.prepare('DELETE FROM close_holds WHERE run = ?') : null; out.holds_dropped = 0;
  // the first write with the repair (run 51279716057) labelled its 235 downgrades 'closure_voided'; they are sitemap windows like every census read
  out.boards_relabelled = Number(db.prepare("UPDATE boards SET window_reason = 'sitemap_window' WHERE window_reason = 'closure_voided'").run().changes);
  for (const v of list ?? []) {
    let n = 0;
    for (const { key } of pick.all(v.run, v.reason)) { if (Number(reopen.run(key).changes)) { ev.add(key, at, run, 'reopened', { reason: 'closure_voided' }); n++; } }
    out.by_run[v.run] = n; out.reopened += n;
    out.boards_downgraded += Number(downgrade.run(v.window_label ?? 'sitemap_window', v.run).changes);   // the entry names what its read really was
    if (dropHolds) out.holds_dropped += Number(dropHolds.run(v.run).changes);
  }
  out.twins = foldAddressTwins(db, { at, run });
  // Settle: a voided closure reopened AFTER a later complete read of its board had already left it out (harvest run 51279716057 merged its reads before
  // the repair ran: 341 rows on 54 boards) is closed by that read, exactly as the read would have closed it, under the same half-board guard.
  const voidedRuns = (list ?? []).map(v => v.run);
  if (voidedRuns.length) {
    const marks = voidedRuns.map(() => '?').join(', ');
    const cand = db.prepare(`SELECT p.key, p.board, b.last_read_run r FROM postings p JOIN boards b ON b.board = p.board
      WHERE p.closed_at IS NULL AND p.partition = 'default' AND b.last_read_state = 'complete' AND b.last_read_run IS NOT NULL AND b.last_read_run NOT IN (${marks})
        AND (p.last_listed_run IS NULL OR p.last_listed_run <> b.last_read_run) AND NOT COALESCE(p.last_seen > b.last_read_at, 0)
        AND EXISTS (SELECT 1 FROM events e WHERE e.id = (SELECT e2.id FROM events e2 WHERE e2.key = p.key AND e2.kind IN ('first_seen','closed','reopened') ORDER BY e2.id DESC LIMIT 1)
          AND e.reason = 'closure_voided' AND e.run = b.last_read_run)`).all(...voidedRuns);
    // only a row reopened by the SAME write that applied the read which left it out (the repair ran after the reads): a write now repairs first, so the
    // read's own close sees the row; settle is one-shot and never stands in for a later read's decision
    const byBoard = new Map(); for (const x of cand) { const g = byBoard.get(x.board) ?? []; g.push(x); byBoard.set(x.board, g); }
    const openOn = db.prepare("SELECT COUNT(*) n FROM postings WHERE board = ? AND closed_at IS NULL AND partition = 'default'");
    // a row whose address another open key still holds is not settled: the pair is an identity question, not a close (second review 2026-12-23)
    const openUrls = db.prepare("SELECT key, url FROM postings WHERE board = ? AND closed_at IS NULL AND partition = 'default'"); const urlOf = db.prepare('SELECT url FROM postings WHERE key = ?');
    out.settle_skipped_twin = 0;
    const close = db.prepare('UPDATE postings SET closed_at = ? WHERE key = ? AND closed_at IS NULL');
    out.settled_closed = 0; out.settled_boards = 0; out.settle_held_boards = 0;
    for (let [board, rows] of byBoard) {
      const open = Number(openOn.get(board).n);
      if (open >= BOARD_CLOSE_HOLD_MIN && rows.length > open * BOARD_CLOSE_HOLD_SHARE) { out.settle_held_boards++; continue; }   // a later agreeing read closes them
      const holders = new Map(); for (const o of openUrls.iterate(board)) { const a = addressOf(o.url); if (a) holders.set(a, (holders.get(a) ?? 0) + 1); }
      rows = rows.filter(x => { const a = addressOf(urlOf.get(x.key)?.url); if (a && (holders.get(a) ?? 0) > 1) { out.settle_skipped_twin++; return false; } return true; });
      out.settled_boards++;
      for (const x of rows) { const at2 = at; if (Number(close.run(at2, x.key).changes)) { ev.add(x.key, at2, run ?? x.r, 'closed', { reason: 'unlisted_on_complete_read_settled' }); out.settled_closed++; } }
    }
  }
  return out;
}

function addressOf(url) { const p = workdayPathKey(url); return p ? safeDecode(p).toLowerCase() : null; }

/**
 * One Workday address held open under two keys: the original requisition key and a newer PATH key that the census (or a CXS read before the stored key was
 * kept) minted beside it (~567 addresses on 2026-12-23). The posting is one; the stored key wins (the rule every read now follows, keepLakeIds): the path
 * key closes with reason duplicate_of_stored_key, and the original takes the newer last_seen and last_listed_run, because its address was listed then.
 * Generally: one address on one board is one posting; the keeper is the one fitting stored id, else the fitting id the board's latest read listed, else the
 * one path key; every other key closes with a reason naming its kind (duplicate_of_stored_key, legacy_badge_key_duplicate, duplicate_id_same_address).
 * An address with no keeper by these rules is counted as unresolved and left for a read. Idempotent.
 */
export function foldAddressTwins(db, { at = new Date().toISOString(), run = null } = {}) {
  const out = { addresses: 0, folded: 0, badges_folded: 0, ids_folded: 0, keepers_refreshed: 0, unresolved: 0 };
  const lastRead = new Map(db.prepare('SELECT board, last_read_run r FROM boards').all().map(b => [b.board, b]));
  const groups = new Map();
  for (const r of db.prepare("SELECT key, board, url, first_seen, last_seen, last_listed_run FROM postings WHERE closed_at IS NULL AND partition = 'default' AND source = 'workday' AND url IS NOT NULL").iterate()) {
    const a = addressOf(r.url); if (!a || !r.board) continue; const g = `${r.board}\u0000${a}`; const list = groups.get(g); if (list) list.push(r); else groups.set(g, [r]);
  }
  const ev = eventWriter(db);
  const close = db.prepare('UPDATE postings SET closed_at = ? WHERE key = ? AND closed_at IS NULL');
  const refresh = db.prepare('UPDATE postings SET last_seen = ?, last_listed_run = ? WHERE key = ?');
  for (const rows of groups.values()) {
    if (rows.length < 2) continue; out.addresses++;
    const idOf = r => r.key.slice(r.board.length + 1);
    const fits = r => !idOf(r).startsWith('/') && storedIdFits(idOf(r), workdayPathKey(r.url));
    const keepers = rows.filter(fits); const paths = rows.filter(r => idOf(r).startsWith('/')); const badges = rows.filter(r => !idOf(r).startsWith('/') && !fits(r));
    // One address on one board is one posting. The keeper: the one fitting stored id; else, among several fitting ids, the one the board's latest read
    // listed (a census page identifier '260701-151-1' beside the list's '260701-151'); else, with no fitting id, the one path key. Every other key closes.
    let k = null;
    if (keepers.length === 1) k = keepers[0];
    else if (keepers.length > 1) { const lr = lastRead.get(rows[0].board)?.r; const byLatest = keepers.filter(r => lr && r.last_listed_run === lr); if (byLatest.length === 1) k = byLatest[0]; }
    else if (paths.length === 1) k = paths[0];
    if (!k) { out.unresolved++; continue; }
    const dups = rows.filter(r => r !== k);
    let seen = k.last_seen; let listed = k.last_listed_run;
    for (const d of dups) {
      const why = idOf(d).startsWith('/') ? 'duplicate_of_stored_key' : fits(d) ? 'duplicate_id_same_address' : 'legacy_badge_key_duplicate';
      if (Number(close.run(at, d.key).changes)) { ev.add(d.key, at, run, 'closed', { reason: why }); out[why === 'duplicate_of_stored_key' ? 'folded' : why === 'legacy_badge_key_duplicate' ? 'badges_folded' : 'ids_folded']++; }
      if (d.last_seen && (!seen || d.last_seen > seen)) { seen = d.last_seen; listed = d.last_listed_run ?? listed; }
    }
    if (seen !== k.last_seen || listed !== k.last_listed_run) { refresh.run(seen, listed, k.key); out.keepers_refreshed++; }
  }
  return out;
}

/** The shadow projection: how many postings the events do NOT replay to. All three must be 0 after a reconcile. */
export function projectionGaps(db) {
  const one = sql => Number(db.prepare(sql).get().c);
  return {
    no_first_seen_event: one("SELECT COUNT(*) c FROM postings p WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.key = p.key AND e.kind = 'first_seen')"),
    closed_but_events_say_open: one(`SELECT COUNT(*) c FROM postings p WHERE closed_at IS NOT NULL AND COALESCE(${LAST_LIFECYCLE}, '') <> 'closed'`),
    open_but_events_say_closed: one(`SELECT COUNT(*) c FROM postings p WHERE closed_at IS NULL AND ${LAST_LIFECYCLE} = 'closed'`),
  };
}

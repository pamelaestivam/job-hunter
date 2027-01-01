/**
 * The lake integrity report (docs/46 section 2, deliverable A of the 2026-12-20 work order). Pure functions over an open lake and the
 * committed files; no network, no writes. Each section answers one premise of the work order and says, beside every number, what it
 * was measured against. The command is engine/lake-integrity.mjs; tests are engine/test/suites/lake-integrity.mjs.
 *
 * Three rules this module keeps:
 *   1. A number taken from OUR readers is labelled `self`; a number taken from something our readers did not produce (a board's own
 *      declared total, a page an employer served, a link a person handed us) is labelled `outside`. Recall is only ever outside.
 *   2. A rate is never printed without its n; a recall is never printed without a Wilson interval (lib/wilson.mjs, two-sided 95).
 *   3. Nothing here decides a box, a liveness verdict or a family: it counts the lake's own fields and imports the one definition of
 *      every constant it uses (MAX_AGE_HOURS from lib/liveness.mjs).
 */
import { sweepByLakeBoard } from './sweep-keys.mjs';
import { EMPTY_CLOSE_SYSTEMS } from './harvest.mjs';
import { summarize } from './false-open.mjs';
import { MAX_AGE_HOURS } from '../liveness.mjs';
import { projectionGaps } from './events.mjs';
import { knownEmployers } from './known-employers.mjs';
import { trailingId, candidateJoins } from './identity.mjs';
import { wilson, Z_TWO_SIDED_95 } from '../wilson.mjs';
import { repeatedOnly } from './table-walk.mjs';

export const INTEGRITY_SCHEMA = 1;

/**
 * What the board sweep's `postings` number MEANS per hiring system (engine/board-sweep.mjs, read 2026-12-20):
 *   declared_total  the board's own total from the vendor (Workday `total`, line 322; SmartRecruiters: the sum of each city's `data-qty` over at most 12 group pages, line 420, falling back to rows when none is declared),
 *                   NOT rows read. The sweep read one page of these boards.
 *   rows_sampled    rows read from the pages the sweep visited; a lower bound when `sampled` is true (iCIMS, Workable, Jobvite).
 *   rows_read       every row of the board's one-request list (Greenhouse, Lever, Ashby, BambooHR, Gem).
 * The census in docs/44 added these three kinds into one figure (1,670,838) and called it "postings read". It is a mix.
 */
export const SWEEP_COUNT_KIND = Object.freeze({
  workday: 'declared_total', smartrecruiters: 'declared_total',
  icims: 'rows_sampled', workable: 'rows_sampled', jobvite: 'rows_sampled',
  greenhouse: 'rows_read', lever: 'rows_read', ashby: 'rows_read', bamboohr: 'rows_read', gem: 'rows_read', eightfold: 'rows_read', rippling: 'rows_read', oracle: 'rows_read', workablefile: 'rows_read', paylocity: 'rows_read', personio: 'rows_read', breezy: 'rows_read', recruitee: 'rows_read', teamtailor: 'rows_read', pinpoint: 'rows_read', jazzhr: 'rows_read', gupy: 'rows_read', traffit: 'rows_read', trakstar: 'rows_read', applitrack: 'rows_read', herp: 'rows_read', hrmos: 'rows_read', manatal: 'rows_read', zoho: 'rows_read', hiringthing: 'rows_read', talentsoft: 'rows_read', comeet: 'rows_read', adp: 'rows_read', successfactors: 'rows_read', sharedlist: 'rows_read', phenom: 'rows_read', radancy: 'rows_read', findly: 'rows_read', pageup: 'rows_read', dejobs: 'rows_read', attrax: 'rows_read', softgarden: 'rows_read', homerun: 'rows_read', happydance: 'rows_read', nas: 'rows_read', taleo: 'rows_read', careerplug: 'rows_read', paradox: 'rows_read', avature: 'rows_read',
});

/**
 * Why a board's declared or read count can exceed what the lake holds, by system. A reason here is a NAME, not a count: where the
 * harvest records no counter for it, the report says `uncounted` beside it, which is itself a defect (docs/46 section 3.2).
 */
export const KNOWN_DEFICIT_REASON = Object.freeze({
  workday: { reason: 'location_window', counted: false, note: 'the harvest reads only in-box and US-remote location values on Workday (plan 97 M4.3); it stores no count of what the window left out' },
});

export const AGE_BUCKETS_DAYS = Object.freeze([2, 7, 14, 30]);
const DAY = 86400000;
const pct = (k, n) => (n ? Math.round((1000 * k) / n) / 10 : null);
const atsOf = board => (board ? String(board).split(':')[0] : null);
/** The requisition id at the end of a lake key. A URL-shaped key (`amd:https://...`) keeps the URL whole, since its colons are not separators. */
export { trailingId };

function interval(k, n) {
  const w = wilson(k, n, { z: Z_TWO_SIDED_95 });
  return w ? { k, n, p: Math.round(w.p * 1000) / 10, lower: Math.round(w.lower * 1000) / 10, upper: Math.round(w.upper * 1000) / 10, method: 'wilson two-sided 95' } : { k, n, p: null, lower: null, upper: null, method: 'no sample' };
}

/** Lake totals by state and partition. */
export function totals(db) {
  const r = db.prepare(`SELECT COUNT(*) n, SUM(closed_at IS NULL) open, SUM(closed_at IS NOT NULL) closed,
    SUM(partition = 'extended') extended, SUM(board IS NULL) corpus_rows, SUM(board IS NULL AND closed_at IS NULL) corpus_open FROM postings`).get();
  return { rows: r.n, open: r.open ?? 0, closed: r.closed ?? 0, extended: r.extended ?? 0, corpus_rows: r.corpus_rows ?? 0, corpus_open: r.corpus_open ?? 0 };
}

/**
 * Premise 4 and 2: account for what the sweep saw against what the lake holds, per system and per board. Lake rows are counted per
 * board in ANY state (a board's history) and OPEN (its current listing). The deficit is summed per board (declared minus open, only
 * where positive), so one board holding more rows than it declared never hides another board's shortfall.
 */
export function conservation(db, sweepResults, manifest = null) {
  sweepResults = sweepByLakeBoard(sweepResults);   // the lake's own board names (sweep-keys.mjs)
  const lakeByBoard = new Map();
  for (const r of db.prepare('SELECT board, COUNT(*) n, SUM(closed_at IS NULL) open FROM postings WHERE board IS NOT NULL GROUP BY board').iterate()) lakeByBoard.set(r.board, { n: r.n, open: r.open ?? 0 });
  const by = {};
  const blank = ats => ({ count_kind: SWEEP_COUNT_KIND[ats] ?? 'unknown', boards_read: 0, sweep_count: 0, boards_in_lake: 0, boards_absent: 0, absent_count: 0,
    lake_rows: 0, lake_open: 0, deficit: 0, boards_short: 0, surplus: 0, reason: KNOWN_DEFICIT_REASON[ats]?.reason ?? 'unexplained', reason_counted: KNOWN_DEFICIT_REASON[ats]?.counted ?? false });
  const boardsSeen = new Set();
  for (const [board, e] of Object.entries(sweepResults ?? {})) {
    if (e?.status !== 'read') continue;
    const ats = e.ats ?? atsOf(board); const v = (by[ats] ??= blank(ats));
    const declared = Number(e.postings) || 0; const lake = lakeByBoard.get(board);
    v.boards_read++; v.sweep_count += declared; boardsSeen.add(board);
    if (!lake) { v.boards_absent++; v.absent_count += declared; v.deficit += declared; if (declared) v.boards_short++; continue; }
    v.boards_in_lake++;
    const gap = declared - lake.open;
    if (gap > 0) { v.deficit += gap; v.boards_short++; } else v.surplus += -gap;
  }
  for (const [board, l] of lakeByBoard) {   // every lake row counted once, including boards the sweep never read
    const v = (by[atsOf(board)] ??= blank(atsOf(board))); v.lake_rows += l.n; v.lake_open += l.open;
    if (!boardsSeen.has(board)) v.boards_not_in_sweep = (v.boards_not_in_sweep ?? 0) + 1;
  }
  const sum = f => Object.values(by).reduce((a, v) => a + (v[f] ?? 0), 0);
  const unexplained = Object.values(by).filter(v => v.reason === 'unexplained').reduce((a, v) => a + v.deficit, 0);
  const t = totals(db);
  const view = manifest ? {
    manifest_generated_at: manifest.generated_at, manifest_lake_rows: manifest.counts?.lake_default_postings ?? null, view_rows: manifest.rows ?? null,
    manifest_balanced: manifest.counts?.balanced ?? null,
    lake_open_default_now: db.prepare("SELECT COUNT(*) c FROM postings WHERE partition = 'default' AND closed_at IS NULL").get().c,
  } : null;
  if (view) { view.rows_view_never_saw = Math.max(0, view.lake_open_default_now - (view.manifest_lake_rows ?? 0)); view.rows_view_never_saw_note = 'a lower bound: the manifest counted every default row (open and closed) when the view was built, and this subtracts it from the open rows now'; }
  return {
    measured_against: 'sweep_count is outside only for declared_total systems (Workday, SmartRecruiters); for rows_read and rows_sampled it is what an earlier reader of ours read (self, at the 2026-11-23 sweep); lake rows are self',
    by_system: by,
    sweep_count: sum('sweep_count'), sweep_declared_only: Object.values(by).filter(v => v.count_kind === 'declared_total').reduce((a, v) => a + v.sweep_count, 0),
    lake_rows_on_boards: sum('lake_rows'), lake_open_on_boards: sum('lake_open'), corpus_rows_without_board: t.corpus_rows,
    deficit: sum('deficit'), deficit_unexplained: unexplained, deficit_named_uncounted: sum('deficit') - unexplained,
    boards_absent: sum('boards_absent'), absent_count: sum('absent_count'), view,
  };
}

/**
 * Board accounting (requirement R1, lake integrity evaluation 2026-12-22): per board, what its OWN latest read declared against the open rows the lake holds,
 * and every gap filed under one counted reason. Before this the headline compared the lake with the 2026-11-23 sweep and called the whole 1,049,633 "unexplained",
 * although round 2 had recorded each board's read state and window reason. Reasons, in order:
 *   window:<reason>        the board's latest read was a window (Workday location scope or the 2,000 list ceiling, a SmartRecruiters sample city, a partial read)
 *   held                   the latest read would have closed more than half the board, or read it empty or gone; it waits for a second read
 *   not_read_by_current_reader   no read since the board read state was recorded (2026-12-20); the gap is against the sweep's count (cooldown, budget, outage)
 *   absent_from_lake       the sweep read the board and the lake has no board row for it
 *   unexplained            the latest read was complete and still declared more than the lake holds open: a loss nothing names
 * A board can also hold MORE open rows than it declares (surplus: rows of a window the merge may not close). Nothing here changes a row.
 */
export function boardAccounting(db, sweepResults = {}) {
  sweepResults = sweepByLakeBoard(sweepResults);   // the lake's own board names (sweep-keys.mjs)
  if (!db.prepare("SELECT 1 x FROM pragma_table_info('boards') WHERE name = 'last_read_state'").get()) return null;
  const open = new Map(); for (const r of db.prepare("SELECT board, COUNT(*) n FROM postings WHERE board IS NOT NULL AND closed_at IS NULL AND +partition = 'default' GROUP BY board").iterate()) open.set(r.board, Number(r.n));
  const by = {}; const blank = () => ({ boards: 0, declared: 0, open: 0, gap: 0, surplus: 0, by_reason: {} });
  const add = (ats, reason, gap) => { const v = (by[ats] ??= blank()); const x = (v.by_reason[reason] ??= { boards: 0, rows: 0 }); x.boards++; x.rows += gap; };
  const seen = new Set();
  for (const b of db.prepare('SELECT board, ats, status, robots, last_read_state st, declared, scoped_declared, rows_read, window_reason FROM boards').iterate()) {
    const sw = sweepResults?.[b.board]; const sweepDeclared = sw?.status === 'read' ? Number(sw.postings) || 0 : null;
    if (b.st == null && sweepDeclared == null) continue;   // a board neither the sweep nor the current reader ever read is a known unknown, not a gap
    seen.add(b.board); const v = (by[b.ats] ??= blank()); const o = open.get(b.board) ?? 0;
    // an unparsed or declared-but-unlisted list holds no count of its own: it is measured against the sweep's count, and its whole gap is unexplained
    const unparsed = b.st === 'complete_unparsed' || b.st === 'complete_declared_unlisted';
    const declared = b.st == null ? sweepDeclared : unparsed ? (b.declared ?? sweepDeclared ?? 0) : (b.declared ?? b.rows_read ?? 0);
    v.boards++; v.declared += declared; v.open += o;
    const gap = declared - o; if (gap <= 0) { v.surplus += -gap; if (b.st === 'held') v.held_surplus = (v.held_surplus ?? 0) + -gap; continue; }   // a held empty or gone board shows as rows awaiting a close
    v.gap += gap;
    const reason = String(b.robots ?? '').startsWith('declined') && b.st == null ? 'declined_by_employer' : b.st == null ? 'not_read_by_current_reader' : b.st === 'window' ? `window:${b.window_reason ?? 'unspecified'}` : b.st === 'held' ? 'held' : b.window_reason === 'pages_owed' ? 'pages_owed' : 'unexplained';   // pages_owed: the list is whole and closes what it must; some jobs wait for their page to be opened
    add(b.ats, reason, gap);
  }
  const inBoards = db.prepare('SELECT 1 x FROM boards WHERE board = ?');
  for (const [board, e] of Object.entries(sweepResults ?? {})) {
    if (e?.status !== 'read' || seen.has(board)) continue; const declared = Number(e.postings) || 0; if (!declared) continue;
    const ats = e.ats ?? atsOf(board); if (inBoards.get(board)) continue;
    const v = (by[ats] ??= blank()); v.boards++; v.declared += declared; v.gap += declared; add(ats, 'absent_from_lake', declared);
  }
  const totalBy = {}; let gap = 0; for (const v of Object.values(by)) { gap += v.gap; for (const [k, x] of Object.entries(v.by_reason)) { const t = (totalBy[k] ??= { boards: 0, rows: 0 }); t.boards += x.boards; t.rows += x.rows; } }
  // Only a MEASURED window or a held close explains a gap. A board the current reader has not read, or the sweep read and the lake never held, is a loss with a
  // name and no explanation: it stays in the headline (second review 2026-12-22: filing them as counted dropped the headline by 935,904 rows with no row arriving).
  const NOT_EXPLAINING = ['unexplained', 'declined_by_employer', 'not_read_by_current_reader', 'absent_from_lake', 'window:duplicate_ids', 'window:sitemap_window'];   // a site list cut short is read again in full by a later run, so what it left out is missing, not explained (review 2026-12-27); a list that collapsed ids is a defect, not a measured window
  const unexplained = NOT_EXPLAINING.reduce((a, k) => a + (totalBy[k]?.rows ?? 0), 0);
  return { measured_against: 'each board\'s own latest read (declared total where the system publishes one, else rows read); boards not read since 2026-12-20 against the 2026-11-23 sweep',
    gap, unexplained, complete_read_short: totalBy.unexplained?.rows ?? 0, explained_by_window_or_hold: gap - unexplained, by_reason: totalBy, by_system: by };
}

/**
 * Premise 3: a row is open because something listed it recently. `valid_until` = last_seen + MAX_AGE_HOURS (the one freshness bar,
 * lib/liveness.mjs). A row past it is not proven closed; it is UNCONFIRMED and must never be shown as plain open.
 * `reread_not_closed` counts open rows of a board whose newer read did not list them (the merge leaves them open when the board is
 * partial or the key is not of the harvest's own form): the precise false-open candidates the lake already knows about.
 */
export function freshness(db, nowISO, liveness = null) {
  const now = Date.parse(nowISO); const validMs = MAX_AGE_HOURS * 3600000;
  const by = {}; const buckets = Object.fromEntries([...AGE_BUCKETS_DAYS.map(d => `le_${d}d`), `gt_${AGE_BUCKETS_DAYS.at(-1)}d`, 'no_last_seen'].map(k => [k, 0]));
  let open = 0; let past = 0;
  for (const r of db.prepare("SELECT source, last_seen FROM postings WHERE closed_at IS NULL AND partition = 'default'").iterate()) {
    open++; const v = (by[r.source ?? 'unknown'] ??= { open: 0, past_valid_until: 0, median_age_days: null, _ages: [] });
    v.open++;
    const t = r.last_seen ? Date.parse(r.last_seen) : NaN;
    if (!Number.isFinite(t)) { buckets.no_last_seen++; v.past_valid_until++; past++; continue; }
    const age = (now - t) / DAY; v._ages.push(age);
    const b = AGE_BUCKETS_DAYS.find(d => age <= d); buckets[b ? `le_${b}d` : `gt_${AGE_BUCKETS_DAYS.at(-1)}d`]++;
    if (now - t > validMs) { v.past_valid_until++; past++; }
  }
  for (const v of Object.values(by)) { const a = v._ages.sort((x, y) => x - y); v.median_age_days = a.length ? Math.round(a[a.length >> 1] * 10) / 10 : null; delete v._ages; v.past_pct = pct(v.past_valid_until, v.open); }
  // re-read but not closed: per board, its own latest read (another list of the employer that adds or confirms a few jobs is no read of the board); without one, its newest listing
  const reread = db.prepare(`SELECT substr(p.board, 1, instr(p.board, ':') - 1) ats, COUNT(*) n FROM postings p
    JOIN (SELECT m.board, COALESCE(o.last_read_at, m.mx) mx FROM (SELECT board, MAX(last_seen) mx FROM postings WHERE board IS NOT NULL GROUP BY board) m LEFT JOIN boards o ON o.board = m.board) b ON b.board = p.board
    WHERE p.closed_at IS NULL AND julianday(p.last_seen) < julianday(b.mx) - 1 GROUP BY 1`).all();
  const rereadBy = Object.fromEntries(reread.map(r => [r.ats, r.n]));
  const lakeChecks = db.prepare('SELECT COUNT(*) c FROM liveness').get().c;
  return {
    valid_hours: MAX_AGE_HOURS, now: nowISO, open, past_valid_until: past, past_pct: pct(past, open), age_buckets: buckets, by_source: by,
    reread_not_closed: reread.reduce((a, r) => a + r.n, 0), reread_not_closed_by_system: rereadBy,
    lake_page_checks: lakeChecks,
    false_open: falseOpenFromLiveness(liveness),
  };
}

/**
 * THE CLEAR LEDGER (owners, 2026-12-22: "100% of lake clear is needed"). Every open row of the default partition is put in exactly ONE class, so the
 * classes add up to the open count (checked) and "not explained" is a number that can be driven to zero. A row is:
 *   confirmed_listed_complete   listed within the valid window by a read of its board that was complete
 *   confirmed_listed_window     listed within the valid window by a read that was a measured window (the row itself was seen)
 *   confirmed_corpus_listed     a corpus row (no board) whose last LISTING run (corpus:<file>:<generated_at>) is within the valid window; a carried
 *                               or held row keeps the previous run's marker in last_seen and is not counted as listed
 *                               (a held board's rows that its own read listed inside the window count as confirmed_listed_window)
 *   confirmed_listed_since      listed within the valid window by another list of the same employer (its career site, the shared list) AFTER its board's
 *                               own latest read; the board keeps its own read state (2026-12-29: 24,320 such rows were called unexplained)
 *   confirmed_page_live         the employer's own page answered live within the valid window (data/liveness.json)
 *   unconfirmed_held_for_second_read  its board's last read did not list it (empty, gone, or a close above the hold-back share) and the close
 *                               waits for a second agreeing read (a board state of held, or a close hold recorded for the board)
 *   unconfirmed_outside_window  its board was read within the window, as a window that did not reach this row (a sampled city, a location scope)
 *   unconfirmed_empty_awaiting_second_read  its board (a JSON-list system) read empty; the close waits for the next read to agree
 *   unconfirmed_empty_not_evidence          its board read empty on a system whose empty answer cannot close a board (HTML readers, Workday)
 *   unconfirmed_board_refused   its board is not readable now (robots.txt Disallow, not public, an error, gone)
 *   unconfirmed_not_reached     its board is read by the current reader, but not within the window (rotation, budget, throttling)
 *   unconfirmed_never_read      its board has never been read by the current reader (no read state recorded)
 *   unconfirmed_corpus_carried  a corpus row the sweep kept without listing it (carried, held) and no live page check
 *   contradicted_page_gone      the employer's own page said gone or closed after the row was last listed, and the row is open
 *   unexplained                 none of the above; the sharp case is a row whose board's latest read was COMPLETE and did not list it (its
 *                               last_listed_run is not the board's last_read_run) with no hold recorded, yet the row is open
 * "explained" is every class but the last two; "confirmed" is the first four. `adds_up` compares the classes with an independent COUNT(*).
 */
const CLEAR_CONFIRMED = ['confirmed_listed_complete', 'confirmed_listed_window', 'confirmed_listed_since', 'confirmed_corpus_listed', 'confirmed_page_live'];
const corpusRunAt = run => { const m = /^corpus:[^:]+:(.+)$/.exec(String(run ?? '')); return m ? Date.parse(m[1]) : NaN; };
const CLEAR_NOT_EXPLAINED = ['contradicted_page_gone', 'unexplained'];
export function clearLedger(db, nowISO, liveness = null) {
  if (!db.prepare("SELECT 1 x FROM pragma_table_info('boards') WHERE name = 'last_read_state'").get()) return null;
  const now = Date.parse(nowISO); const cut = now - MAX_AGE_HOURS * 3600000;
  const checks = liveness?.checks ?? {};
  const COMPLETE = new Set(['complete', 'complete_empty', 'complete_unparsed', 'complete_declared_unlisted']);
  const classes = {}; const bySystem = {}; const samples = {}; let open = 0;
  const holds = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='close_holds'").get() ? db.prepare('SELECT DISTINCT board FROM close_holds').all().map(x => x.board) : []);
  const q = db.prepare(`SELECT p.key, p.source, p.board, p.last_seen, p.last_listed_run, b.status, b.last_read_state st, b.last_read_at, b.last_read_run FROM postings p LEFT JOIN boards b ON b.board = p.board
    WHERE p.closed_at IS NULL AND p.partition = 'default'`);
  for (const r of q.iterate()) {
    open++;
    const seen = r.last_seen ? Date.parse(r.last_seen) : NaN; const fresh = Number.isFinite(seen) && seen >= cut;
    const readAt = r.last_read_at ? Date.parse(r.last_read_at) : NaN; const readFresh = Number.isFinite(readAt) && readAt >= cut;
    const c = checks[r.key]; const cAt = c?.checked_at ? Date.parse(c.checked_at) : NaN;
    let k;
    // Listed by the board's latest read: the same run id when both are recorded (every harvested row carries last_listed_run), else the clock.
    const listedByLatest = r.last_read_run && r.last_listed_run ? r.last_listed_run === r.last_read_run : (Number.isFinite(seen) && Number.isFinite(readAt) && seen >= readAt);
    if (c && (c.state === 'gone' || c.state === 'closed') && Number.isFinite(cAt) && (!Number.isFinite(seen) || cAt > seen)) k = 'contradicted_page_gone';
    else if (r.board == null) { const at = corpusRunAt(r.last_listed_run); k = Number.isFinite(at) && at >= cut ? 'confirmed_corpus_listed' : (c?.state === 'live' && cAt >= cut) ? 'confirmed_page_live' : 'unconfirmed_corpus_carried'; }
    // Seen by another list later than the board's own latest read: newer evidence than that read, whatever the read left out.
    else if (fresh && Number.isFinite(readAt) && seen > readAt && r.last_listed_run && r.last_read_run && !listedByLatest) k = 'confirmed_listed_since';
    // The same evidence, older than the window: neither that list nor the board came by since. A row waiting for its turn, not one a complete read left out (2026-12-31: 131 such rows were called unexplained).
    else if (COMPLETE.has(r.st) && Number.isFinite(readAt) && seen > readAt && r.last_listed_run && r.last_read_run && !listedByLatest) k = c?.state === 'live' && cAt >= cut ? 'confirmed_page_live' : 'unconfirmed_not_reached';
    // a held read is not trusted for what it LEFT OUT (it would have closed too many), but a row it listed inside the window was seen: a window row (re-review 2026-12-23)
    else if (r.st === 'held') k = fresh && listedByLatest ? 'confirmed_listed_window' : 'unconfirmed_held_for_second_read';
    else if (COMPLETE.has(r.st) && !listedByLatest) k = (c?.state === 'live' && cAt >= cut) ? 'confirmed_page_live' : holds.has(r.board) ? 'unconfirmed_held_for_second_read' : r.st === 'complete_empty' ? (EMPTY_CLOSE_SYSTEMS.includes(String(r.board).slice(0, String(r.board).indexOf(':'))) ? 'unconfirmed_empty_awaiting_second_read' : 'unconfirmed_empty_not_evidence') : 'unexplained';
    else if (fresh && r.st === 'window') k = 'confirmed_listed_window';
    else if (fresh && (COMPLETE.has(r.st) || r.st == null)) k = 'confirmed_listed_complete';
    else if (c?.state === 'live' && cAt >= cut) k = 'confirmed_page_live';
    else if (r.st === 'complete_empty') k = EMPTY_CLOSE_SYSTEMS.includes(String(r.board).slice(0, String(r.board).indexOf(':'))) ? 'unconfirmed_empty_awaiting_second_read' : 'unconfirmed_empty_not_evidence';
    else if (r.status && r.status !== 'read') k = 'unconfirmed_board_refused';
    else if (r.st === 'gone') k = 'unconfirmed_board_refused';
    else if (r.st == null) k = 'unconfirmed_never_read';
    else if (!readFresh) k = 'unconfirmed_not_reached';
    else if (r.st === 'window') k = 'unconfirmed_outside_window';
    else k = 'unexplained';   // read complete inside the window and not listed, yet open
    classes[k] = (classes[k] || 0) + 1;
    const sys = r.source ?? 'unknown'; const v = (bySystem[sys] ??= {}); v[k] = (v[k] || 0) + 1;
    if (CLEAR_NOT_EXPLAINED.includes(k) && (samples[k] ??= []).length < 5) samples[k].push({ key: r.key, board: r.board, last_seen: r.last_seen, read_state: r.st, last_read_at: r.last_read_at });
  }
  const sum = ks => ks.reduce((a, x) => a + (classes[x] || 0), 0);
  const confirmed = sum(CLEAR_CONFIRMED); const notExplained = sum(CLEAR_NOT_EXPLAINED);
  return { now: nowISO, valid_hours: MAX_AGE_HOURS, open, classes, by_system: bySystem, samples,
    confirmed, confirmed_pct: pct(confirmed, open), explained: open - notExplained, explained_pct: pct(open - notExplained, open), not_explained: notExplained,
    adds_up: Object.values(classes).reduce((a, x) => a + x, 0) === db.prepare("SELECT COUNT(*) n FROM postings WHERE closed_at IS NULL AND partition = 'default'").get().n };
}

/**
 * The only false-open evidence that exists today: verify-live checks of the registry corpus (data/liveness.json). Each check is the
 * employer's own page (outside truth) for a row we held as open. Not lake rows, so it is a proxy, labelled as one.
 */
export function falseOpenFromLiveness(liveness) {
  const checks = Object.values(liveness?.checks ?? {});
  const c = { live: 0, gone: 0, closed: 0, unknown: 0, other: 0 };
  for (const x of checks) { const s = x?.state; if (s in c) c[s]++; else c.other++; }
  const decided = c.live + c.gone + c.closed;
  return { measured_against: 'outside (the employer\'s own page, verify-live) on the registry corpus, not on lake rows', checks: checks.length, ...c,
    false_open: interval(c.gone + c.closed, decided), note: 'unknown is never read as dead; the rate is over decided checks only' };
}

/** Open rows whose board's stored payload is the one that listed them (raw_index run = the row's last listing run): those a rebuild from raw can reproduce. */
function rawRetained(db) {
  if (!db.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'raw_index'").get()) return 0;
  return Number(db.prepare("SELECT COUNT(*) c FROM postings p JOIN raw_index r ON r.board = p.board WHERE p.closed_at IS NULL AND p.last_listed_run = r.run").get().c);
}

/** Premise 8 and provenance: which of route, host, read time, run, record fingerprint and raw payload each open row carries. */
export function provenance(db) {
  const hasFp = db.prepare("SELECT 1 x FROM pragma_table_info('postings') WHERE name = 'record_fp'").get();
  const r = db.prepare(`SELECT COUNT(*) n,
    SUM(source IS NOT NULL AND source <> '') route, SUM(url LIKE 'http%') host, SUM(last_seen IS NOT NULL) read_time,
    SUM(last_listed_run IS NOT NULL) run, SUM(last_listed_run GLOB 'h-[0-9]*') run_resolvable, SUM(body_sha IS NOT NULL) body,
    SUM(board IS NOT NULL) board FROM postings WHERE closed_at IS NULL`).get();
  const runsLogged = db.prepare('SELECT COUNT(*) c FROM runs').get().c;
  // the new columns exist only on a lake migrated to schema 2; an older lake counts as 0, never as an error
  const x = hasFp ? db.prepare(`SELECT SUM(record_fp IS NOT NULL) fp, SUM(parser_version IS NOT NULL) pv,
      SUM(last_listed_run IN (SELECT run_id FROM runs)) run_in_ledger,
      SUM(source IS NOT NULL AND source <> '' AND url LIKE 'http%' AND last_seen IS NOT NULL AND record_fp IS NOT NULL AND last_listed_run IN (SELECT run_id FROM runs)) complete
    FROM postings WHERE closed_at IS NULL`).get() : { fp: 0, pv: 0, run_in_ledger: 0, complete: 0 };
  const n = r.n || 0;
  const fields = { route: r.route, host: r.host, read_time: r.read_time, run_id: r.run, run_resolvable_to_runner: r.run_resolvable, run_in_runs_ledger: x.run_in_ledger ?? 0, body_fingerprint: r.body, board: r.board,
    record_fingerprint: x.fp ?? 0, raw_payload_retained: rawRetained(db), parser_version: x.pv ?? 0, commit_sha: runsLogged ? db.prepare('SELECT COUNT(*) c FROM runs WHERE commit_sha IS NOT NULL').get().c : 0 };
  const complete = x.complete ?? 0;
  return { open_rows: n, fields, pct: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, k === 'commit_sha' ? null : (v == null ? null : pct(v, n))])), runs_logged: runsLogged,
    complete_rows: complete, complete_pct: pct(complete, n),
    definition: 'complete = route + host + read time + a run id that is in the runs ledger + a fingerprint of the record as read (docs/46 3.1)' };
}

/**
 * Premise 2: a board's own declared total against the rows the lake holds open for it. Boards whose count is a declared total
 * (Workday, SmartRecruiters) are the honest test; the rest compare rows read with rows held. `cap_pattern` finds boards that
 * declare more than a vendor's known list ceiling (Workday CXS: 2,000).
 */
export const LIST_CEILING = Object.freeze({ workday: 2000 });
export function declaredVsRead(db, sweepResults, { top = 15 } = {}) {
  sweepResults = sweepByLakeBoard(sweepResults);   // the lake's own board names (sweep-keys.mjs)
  const open = new Map(); for (const r of db.prepare('SELECT board, COUNT(*) c FROM postings WHERE closed_at IS NULL AND board IS NOT NULL GROUP BY board').iterate()) open.set(r.board, r.c);
  const rows = []; const within1 = {}; const boards = {}; const cap = {};
  for (const [board, e] of Object.entries(sweepResults ?? {})) {
    if (e?.status !== 'read') continue;
    const ats = e.ats; const d = Number(e.postings) || 0; const held = open.get(board) ?? 0;
    boards[ats] = (boards[ats] ?? 0) + 1;
    if (d === 0 || Math.abs(d - held) <= Math.max(1, d * 0.01)) within1[ats] = (within1[ats] ?? 0) + 1;
    if (LIST_CEILING[ats] && d > LIST_CEILING[ats]) { const c = (cap[ats] ??= { boards: 0, declared: 0, held: 0 }); c.boards++; c.declared += d; c.held += held; }
    rows.push({ board, ats, kind: SWEEP_COUNT_KIND[ats] ?? 'unknown', declared: d, held, gap: d - held });
  }
  rows.sort((a, b) => b.gap - a.gap);
  return { measured_against: 'outside for declared_total kinds; the 2026-11-23 sweep, so a gap mixes loss with 27 days of change',
    boards, within_1pct: within1, within_1pct_share: Object.fromEntries(Object.keys(boards).map(a => [a, pct(within1[a] ?? 0, boards[a])])),
    cap_pattern: cap, largest_gaps: rows.slice(0, top) };
}

/**
 * Premise 5: identity. (a) the same requisition held under two keys (same trailing id AND same normalized title, open); (b) rows of an
 * employer whose route changed that are still open on the OLD route (orphans); (c) downstream keys (pipeline, reads, inbox) of a
 * route-changed employer, which a route change would strand.
 */
export function identity(db, { routeChanged = {}, downstream = {} } = {}) {
  const groups = new Map();
  const walk = function* () { for (const r of db.prepare("SELECT key, title_norm, source FROM postings WHERE closed_at IS NULL AND partition = 'default'").iterate()) { const id = trailingId(r.key); if (id.length >= 5) yield [`${id.toLowerCase()}|${r.title_norm ?? ''}`, r]; } };
  const shared = repeatedOnly((function* () { for (const [g] of walk()) yield g; })());
  for (const [g, r] of walk()) {
    if (!shared.has(g)) continue; const a = groups.get(g); if (a) a.push(r.source); else groups.set(g, [r.source]);
  }
  let dupGroups = 0; let dupExtra = 0; const pairs = {};
  for (const srcs of groups.values()) if (srcs.length > 1) { dupGroups++; dupExtra += srcs.length - 1; const p = [...new Set(srcs)].sort().join('+'); pairs[p] = (pairs[p] ?? 0) + srcs.length - 1; }
  const orphans = {};
  for (const [emp, info] of Object.entries(routeChanged)) {
    const c = db.prepare("SELECT COUNT(*) c, MAX(last_seen) last FROM postings WHERE closed_at IS NULL AND (employer_id = ? OR key LIKE ?) AND source <> ?").get(emp, `${emp}:%`, info.ats);
    orphans[emp] = { open_rows_on_old_route: c.c, last_seen: c.last, new_route: info.ats, changed: info.changed };
  }
  const strand = {};
  for (const [store, keys] of Object.entries(downstream)) strand[store] = { keys: keys.length, of_route_changed_employers: keys.filter(k => Object.keys(routeChanged).some(e => String(k).startsWith(`${e}:`))).length };
  const hasId = db.prepare("SELECT 1 x FROM pragma_table_info('postings') WHERE name = 'job_id'").get();
  const joins = hasId ? { joined_rows: Number(db.prepare('SELECT COUNT(*) c FROM postings WHERE job_id IS NOT NULL AND job_id <> key').get().c), open_joined_rows: Number(db.prepare('SELECT COUNT(*) c FROM postings WHERE closed_at IS NULL AND job_id IS NOT NULL AND job_id <> key').get().c), without_job_id: Number(db.prepare('SELECT COUNT(*) c FROM postings WHERE job_id IS NULL').get().c), pending: candidateJoins(db).counters } : null;
  return { joins, duplicate_groups: dupGroups, duplicate_extra_rows: dupExtra, duplicate_pairs_by_source: Object.fromEntries(Object.entries(pairs).sort((a, b) => b[1] - a[1]).slice(0, 12)),
    orphans_after_route_change: orphans, orphan_rows: Object.values(orphans).reduce((a, o) => a + o.open_rows_on_old_route, 0), downstream: strand,
    definition: 'duplicate = two open keys with the same trailing requisition id and the same normalized title; a corpus key that is a whole URL never matches the numeric id of a board row, so this undercounts; orphan = an open row of a route-changed employer whose source is not the new route' };
}

/** Premise 6: unclear places, by system and by the class the settler left. */
export function location(db) {
  const by = {}; let n = 0;
  for (const r of db.prepare("SELECT source, location_class, COUNT(*) c FROM postings WHERE closed_at IS NULL AND partition = 'default' AND box = 'unclear' GROUP BY 1, 2").iterate()) {
    const v = (by[r.source ?? 'unknown'] ??= { unclear: 0, classes: {} }); v.unclear += r.c; v.classes[r.location_class ?? 'null'] = r.c; n += r.c;
  }
  const box = Object.fromEntries(db.prepare("SELECT box, COUNT(*) c FROM postings WHERE closed_at IS NULL AND partition = 'default' GROUP BY box").all().map(r => [r.box, r.c]));
  return { open_by_box: box, unclear: n, by_source: by, structured_fields_stored: false, note: 'the lake keeps location_raw only; vendor structured fields (Workday country code, JSON-LD address parts) are not stored' };
}

/** Totals a person has looked at and found to be the employers' own. */
export const EXPLAINED_LIMITS = Object.freeze({ 'smartrecruiters:25': "SmartRecruiters' own total for these boards is 25 too (checked 2026-12-30): small agencies, not a cut list" });
/**
 * Limits nobody knew of. A list that stops at a number says nothing, and the read is called whole: 71 Teamtailor boards stood at exactly 100 jobs beside one or two at 97, 98 and 99, some 17,000 jobs short (2026-12-30).
 * `shared`: a size far more whole boards of one system have than the sizes beside it. `round`: one whole board at 500, 1,000, ... Each is a question to put to the employer's own page, not a finding.
 */
export function hiddenLimits(db) {
  const by = new Map(); const round = [];
  for (const r of db.prepare("SELECT ats, rows_read n, COUNT(*) c, MIN(board) b FROM boards WHERE last_read_state = 'complete' AND rows_read >= 20 GROUP BY 1, 2").iterate()) { if (!by.has(r.ats)) by.set(r.ats, new Map()); by.get(r.ats).set(r.n, r.c); if (r.n % 500 === 0) round.push({ board: r.b, boards: r.c, rows: r.n }); }
  const shared = [];
  for (const [ats, m] of by) for (const [n, c] of m) { if (c < 8) continue; const near = [-3, -2, -1, 1, 2, 3].reduce((a, d) => a + (m.get(n + d) ?? 0), 0) / 6; if (c > near * 3 + 5) shared.push({ system: ats, rows: n, boards: c, beside: Math.round(near * 10) / 10, explained: EXPLAINED_LIMITS[`${ats}:${n}`] ?? null }); }
  return { shared: shared.sort((a, b) => b.boards * b.rows - a.boards * a.rows), round: round.sort((a, b) => b.rows - a.rows), unexplained: shared.filter(s => !s.explained).length };
}

/** Premise 7: what the lake keeps that a conditional or change-aware read could use. */
export function cadence(db) {
  const r = db.prepare('SELECT COUNT(*) n, SUM(etag IS NOT NULL) etag, SUM(fingerprint IS NOT NULL) fp, SUM(last_read_at IS NOT NULL) read_at FROM boards').get();
  const attempts = db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE name = 'board_attempts'").get().c ? db.prepare('SELECT COUNT(*) c FROM board_attempts').get().c : 0;
  return { boards: r.n, with_etag: r.etag ?? 0, with_list_fingerprint: r.fp ?? 0, with_last_read_at: r.read_at ?? 0, board_attempts: attempts,
    change_history: 'none: the lake keeps only the latest state of a row, so a change rate per board cannot be estimated from it (docs/46 3.5)' };
}

/**
 * Premise 10: the register of known unknowns. Every board address the lake knows that is not currently readable, with the rows it
 * hides where known, plus boards we READ once whose rows we can no longer confirm (held past the freshness bar).
 */
export function knownUnknowns(db, sweepResults, nowISO) {
  sweepResults = sweepByLakeBoard(sweepResults);   // the lake's own board names (sweep-keys.mjs)
  const status = {};
  for (const r of db.prepare('SELECT ats, status, COUNT(*) c FROM boards WHERE status <> \'read\' GROUP BY 1, 2').iterate()) { (status[r.status] ??= { boards: 0, by_system: {} }); status[r.status].boards += r.c; status[r.status].by_system[r.ats] = r.c; }
  const hiddenKnown = {};   // rows a dark board last showed, where the sweep kept a last good count
  for (const e of Object.values(sweepResults ?? {})) if (e?.status !== 'read' && Number(e?.last_ok_postings) > 0) hiddenKnown[e.status] = (hiddenKnown[e.status] ?? 0) + Number(e.last_ok_postings);
  const now = Date.parse(nowISO); const cut = new Date(now - MAX_AGE_HOURS * 3600000).toISOString();
  const held = db.prepare(`SELECT substr(board, 1, instr(board, ':') - 1) ats, COUNT(DISTINCT board) boards, COUNT(*) rows, MIN(last_seen) oldest FROM postings
    WHERE closed_at IS NULL AND board IS NOT NULL AND board IN (SELECT board FROM postings WHERE board IS NOT NULL GROUP BY board HAVING julianday(MAX(last_seen)) < julianday(?)) GROUP BY 1`).all(cut);
  const heldBy = Object.fromEntries(held.map(h => [h.ats, { boards: h.boards, rows: h.rows, oldest_last_seen: h.oldest }]));
  const notFound = status.not_found?.boards ?? 0;
  // An empty or failed board nobody asked again for two weeks may have jobs by now; until 2026-12-27 none was ever asked again and this number did not exist.
  const asked = db.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'board_attempts'").get();
  const stale = new Date(now - 14 * 864e5).toISOString();
  const unasked = db.prepare(`SELECT b.ats, COUNT(*) c FROM boards b ${asked ? "LEFT JOIN board_attempts a ON a.board = b.board LEFT JOIN board_attempts s ON s.board = 'workday-shared:' || b.token AND b.ats = 'workday'" : ''}
    WHERE b.status IN ('empty', 'error') AND COALESCE(${asked ? 's.at, a.at, ' : ''}b.last_read_at, '') < ? GROUP BY 1 ORDER BY 2 DESC`).all(stale);
  return {
    not_readable: Object.fromEntries(Object.entries(status).filter(([s]) => s !== 'not_found' && s !== 'empty')),
    unverified_addresses: notFound, empty_boards: status.empty?.boards ?? 0, empty_not_asked_again: { boards: unasked.reduce((a, r) => a + r.c, 0), by_system: Object.fromEntries(unasked.map(r => [r.ats, r.c])) }, hidden_rows_known: hiddenKnown,
    held_unconfirmed: heldBy, held_unconfirmed_rows: held.reduce((a, h) => a + h.rows, 0), held_unconfirmed_boards: held.reduce((a, h) => a + h.boards, 0),
    note: 'not_found addresses are guessed handles until a second source names them (docs/45); empty and failed boards are asked again every week (market-harvest.mjs boardsToAsk), never closed',
  };
}

/**
 * Index of lake keys for matching an outside reference: exact key, then (employer prefix, trailing id), then a normalised url. `refs` names the references that will be looked up, and only the
 * rows one of them could match are kept: an index of all 4.3 million rows took 3 GB (2026-12-30).
 */
export function keyIndex(db, refs = null) {
  const want = refs && { keys: new Set(refs.map(r => r.key).filter(Boolean)), ids: new Set(refs.flatMap(r => [refId(r), ...urlIds(r.url)]).filter(Boolean)), urls: new Set(refs.filter(r => r.url).map(r => normUrl(r.url))) };
  const keys = new Set(); const byEmpId = new Map(); const byUrl = new Map(); const byId = new Map();
  for (const r of db.prepare('SELECT key, employer_id, url, first_seen, closed_at FROM postings').iterate()) {
    const id = trailingId(r.key).toLowerCase(); if (want && !want.ids.has(id) && !want.keys.has(r.key) && !(r.url && want.urls.has(normUrl(r.url)))) continue;
    keys.add(r.key);
    const emp = String(r.key).includes(':') ? String(r.key).split(':')[0] : null;
    const rec = { key: r.key, first_seen: r.first_seen, open: r.closed_at == null };
    if (r.employer_id) byEmpId.set(`${r.employer_id}|${id}`, rec);
    if (emp) byEmpId.set(`${emp}|${id}`, rec);
    if (id.length >= 8) byId.set(id, rec);
    if (r.url) byUrl.set(normUrl(r.url), rec);
  }
  return { keys, byEmpId, byUrl, byId };
}
/** The job numbers an address carries: a handed link is often stored under a name made from its title, while its address holds the employer's number (Apple, 2027-01-01: counted as missing, held all along). */
export const urlIds = url => String(url ?? '').split(/[?#]/)[0].split('/').slice(3).filter(seg => /\d{5}/.test(seg)).flatMap(seg => { const s = seg.toLowerCase(); const lead = s.match(/^\d{8,}/)?.[0]; return lead ? [...new Set([s, lead])] : []; });
const refId = ref => String(ref.id ?? (ref.key ? trailingId(ref.key) : '')).toLowerCase();
export const normUrl = u => String(u).toLowerCase().replace(/^https?:\/\//, '').replace(/[?#].*$/, '').replace(/\/(application|apply)\/?$/, '').replace(/\/+$/, '');

/** Match one outside reference ({key, company_id, id, url}) against the lake. */
export function matchRef(idx, ref) {
  const id = refId(ref);
  if (ref.key && idx.keys.has(ref.key)) return { how: 'key', key: ref.key };
  const e = ref.company_id && id ? idx.byEmpId.get(`${ref.company_id}|${id}`) : null; if (e) return { how: 'employer_id', key: e.key };
  const u = ref.url ? idx.byUrl.get(normUrl(ref.url)) : null; if (u) return { how: 'url', key: u.key };
  const i = id.length >= 8 ? idx.byId.get(id) : null; if (i) return { how: 'id', key: i.key };
  for (const x of ref.company_id ? urlIds(ref.url) : []) { const hit = idx.byEmpId.get(`${ref.company_id}|${x}`); if (hit) return { how: 'url_number', key: hit.key }; }
  return null;
}

/**
 * Premise 9: recall against references our readers did not produce. `inbox` (links a person handed us) is the independent set;
 * `pipeline` (applications) is reported beside it but is NOT independent: most applications were picked from our own lists.
 * `lists` (the jobs on the candidate's saved lists, found by the sweep and not by the harvest) is a third set.
 * A miss is never left as a number: it is closed by our own record (`seen`), settled by a check a person or a session made (`checked`, data/market/outside-refs.json: { state: 'closed' | 'held_as', key, evidence, at }),
 * or it is NOT EXPLAINED and named. Until 2027-01-01 21 of 27 links were misses with no reason beside them, and nobody could say whether one was an open job.
 * `seen` asks the wider question: was the requisition in ANY of our stored lists, and was it first observed BY US before the hand-off
 * (an `ats_posted_at` first_seen is the employer's date, not ours, so it does not count as observed earlier).
 */
export function recall(db, { inbox = [], pipeline = [], lists = [], checked = {}, seen = {}, lakeStart = null } = {}) {
  const heldAs = Object.values(checked).filter(c => c?.state === 'held_as' && c.key).map(c => ({ key: c.key }));
  const idx = keyIndex(db, [...inbox, ...pipeline, ...lists, ...heldAs]);
  const run = refs => {
    const out = { n: refs.length, in_lake: 0, in_seen: 0, seen_by_us_before: 0, after_lake_start: 0, after_lake_start_in_lake: 0, closed_by_record: 0, closed_by_check: 0, unexplained: [], misses: [] };
    for (const r of refs) {
      const c = checked[r.key] ?? null; const m = matchRef(idx, r) ?? (c?.state === 'held_as' && idx.keys.has(c.key) ? { how: 'checked', key: c.key } : null); const s = r.key ? seen[r.key] : null;
      if (m) out.in_lake++;
      if (s) out.in_seen++;
      if (s && r.at && s.origin !== 'ats_posted_at' && s.first_seen && Date.parse(s.first_seen) < Date.parse(r.at)) out.seen_by_us_before++;
      if (lakeStart && r.at && Date.parse(r.at) >= Date.parse(lakeStart)) { out.after_lake_start++; if (m) out.after_lake_start_in_lake++; }
      if (!m) { out.misses.push(r.key ?? r.url); if (s?.closed) out.closed_by_record++; else if (c?.state === 'closed') out.closed_by_check++; else out.unexplained.push(r.key ?? r.url); }
    }
    out.lake_recall = interval(out.in_lake, out.n); out.stored_recall = interval(out.in_seen, out.n);
    out.lake_recall_after_lake_start = interval(out.after_lake_start_in_lake, out.after_lake_start);
    return out;
  };
  return { measured_against: 'outside, with a caveat: links a person handed us (inbox; a person found them, but some may have come from lists we built, so it is the closest to independent we have, not proven independent) and applications (pipeline, not independent)', lake_start: lakeStart,
    inbox: run(inbox), pipeline: run(pipeline), ...(lists.length ? { lists: run(lists) } : {}),
    caveat: 'The lake began 2026-11-18; a link handed before then can be absent because it closed before the lake existed, so lake recall here is a lower bound and the after-lake-start figure is the clean one' };
}

/** The five numbers the daily page leads with (deliverable D), each with its unit and what moved since the previous report. */
export function headline(report, previous = null) {
  const h = [
    { id: 'provenance_complete_pct', label: 'Open rows with complete provenance', value: report.provenance.complete_pct, unit: '%', target: 100 },
    { id: 'past_valid_until_pct', label: 'Open rows past their valid-until (not confirmed in 48 h)', value: report.freshness.past_pct, unit: '%', target: 0 },
    report.board_accounting
      ? { id: 'deficit_unexplained_by_board', label: 'Rows boards declared that the lake lacks and no measured window explains (each board against its own latest read; a new measure from 2026-12-22)', value: report.board_accounting.unexplained, unit: 'rows', target: 0 }
      : { id: 'deficit_unexplained', label: 'Rows boards declared that the lake lacks with no counted reason', value: report.conservation.deficit_unexplained + report.conservation.deficit_named_uncounted, unit: 'rows', target: 0 },
    { id: 'recall_inbox', label: 'Handed links the lake holds (closest to an independent set)', value: report.recall.inbox.lake_recall.p, unit: '%', interval: [report.recall.inbox.lake_recall.lower, report.recall.inbox.lake_recall.upper], n: report.recall.inbox.n },
    { id: 'known_unknown_boards', label: 'Boards held but unconfirmed, or not readable (known unknowns)', value: report.known_unknowns.held_unconfirmed_boards + Object.values(report.known_unknowns.not_readable).reduce((a, s) => a + s.boards, 0), unit: 'boards' },
  ];
  const prev = Object.fromEntries((previous?.headline ?? []).map(x => [x.id, x.value]));
  for (const x of h) x.moved = prev[x.id] == null || x.value == null ? null : Math.round((x.value - prev[x.id]) * 10) / 10;
  return h;
}

/** Round 3: the append-only history. Events by kind, and whether they replay to the postings table (all three gaps must be 0). */
export function history(db) {
  if (!db.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'events'").get()) return { present: false };
  const by = Object.fromEntries(db.prepare('SELECT kind, COUNT(*) c FROM events GROUP BY kind').all().map(r => [r.kind, Number(r.c)]));
  const backfill = Number(db.prepare("SELECT COUNT(*) c FROM events WHERE reason = 'backfill'").get().c);
  return { present: true, events: Object.values(by).reduce((a, b) => a + b, 0), by_kind: by, backfilled: backfill, replay_gaps: projectionGaps(db) };
}

/** The whole report. `inputs` holds the committed files already parsed; nothing here reads the disk. */
export function buildIntegrityReport(db, inputs, { nowISO, previous = null } = {}) {
  const lakeStart = db.prepare('SELECT MIN(first_seen) m FROM postings WHERE board IS NOT NULL').get().m;
  const report = {
    schema: INTEGRITY_SCHEMA, generated_at: nowISO, lake: { ...(inputs.lakeLabel ?? {}), ...totals(db) },
    conservation: conservation(db, inputs.sweep, inputs.manifest),
    board_accounting: boardAccounting(db, inputs.sweep),
    clear: clearLedger(db, nowISO, inputs.liveness),
    harvest_run: inputs.harvest ? { run: inputs.harvest.run ?? null, at: inputs.harvest.at ?? null, boards_planned: inputs.harvest.boards_planned ?? null, boards_tried: inputs.harvest.boards_tried ?? null,
      boards_skipped_cooldown: inputs.harvest.boards_skipped_cooldown ?? null, boards_walled: inputs.harvest.boards_walled ?? null, requeued_429: inputs.harvest.requeued_429 ?? null, retried_429_answered: inputs.harvest.retried_429_answered ?? null, not_reached: inputs.harvest.not_reached ?? null, clusters_stopped: inputs.harvest.clusters_stopped ?? [], boards_gone_recorded: inputs.harvest.boards_gone_recorded ?? null,
      merge_empty_or_gone_closed: inputs.harvest.merge ? { empty_closed_rows: inputs.harvest.merge.empty_closed_rows ?? 0, gone_closed_rows: inputs.harvest.merge.gone_closed_rows ?? 0, empty_held_boards: inputs.harvest.merge.empty_held_boards ?? 0, gone_held_boards: inputs.harvest.merge.gone_held_boards ?? 0 } : null } : null,
    freshness: freshness(db, nowISO, inputs.liveness),
    false_open_sample: inputs.falseOpenSample ? { ...summarize(inputs.falseOpenSample.sample, inputs.falseOpenSample.results), at: inputs.falseOpenSample.at, seed: inputs.falseOpenSample.sample.seed } : null,
    capture_recapture: inputs.captureRecapture ?? null,
    provenance: provenance(db),
    history: history(db),
    declared_vs_read: declaredVsRead(db, inputs.sweep),
    identity: identity(db, { routeChanged: inputs.routeChanged, downstream: inputs.downstream }),
    location: location(db),
    cadence: cadence(db),
    hidden_limits: hiddenLimits(db),
    known_unknowns: knownUnknowns(db, inputs.sweep, nowISO),
    recall: recall(db, { inbox: inputs.inbox, pipeline: inputs.pipeline, lists: inputs.lists, checked: inputs.checkedRefs, seen: inputs.seen, lakeStart }),
    known_employers: knownEmployers(db),
  };
  // Counter agreement between sections built by DIFFERENT queries (the first two checks were true by construction; second review 2026-12-20).
  // A disagreement is a bug in this report, never a result.
  const t = report.lake; const c = report.conservation; const sum = o => Object.values(o ?? {}).reduce((a, v) => a + (typeof v === 'number' ? v : (v?.open ?? 0)), 0);
  const extOpen = db.prepare("SELECT COUNT(*) c FROM postings WHERE closed_at IS NULL AND partition = 'extended'").get().c;
  report.checks = {
    freshness_systems_sum_to_open: sum(report.freshness.by_source) === report.freshness.open,
    location_boxes_sum_to_open: sum(report.location.open_by_box) === report.freshness.open,
    freshness_open_is_lake_default_open: report.freshness.open === t.open - extOpen,
    conservation_board_open_is_lake_board_open: Object.values(c.by_system).reduce((a, v) => a + v.lake_open, 0) === t.open - t.corpus_open,
  };
  report.headline = headline(report, previous);
  return report;
}

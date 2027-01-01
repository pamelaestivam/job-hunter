/**
 * shared-list.mjs: what the shared feed read goes into the job-market lake too (2026-12-29). No employer is asked anything.
 *
 * WHY. The lake was filled by its own readers alone. An employer on a hiring system they cannot read had no job in it, and a Workday employer whose address
 * refuses them had none either: 103 of 621 registered employers on the lake of run 52415639784, Google, Apple, Meta, Amazon, Oracle, Intel, Adobe and Cisco
 * among them. The shared feed reads those same employers four times a day and publishes its lists in the same repository. Nothing carried them over.
 *
 * A job of an employer without a reader whose own address names a board the lake reads goes under that board, by case 1.
 *
 * TWO CASES, and the difference is who may close a job:
 *   1. The lake has a reader for the employer's system: its jobs go under the employer's own board with the key that reader writes (18,209 of 18,214
 *      Greenhouse rows and every Lever row matched, 2026-12-29), always as a WINDOW: it adds a job and confirms one, and never closes one. What the
 *      lake already says of a job stays as it is.
 *   2. It has none: the jobs go under `sharedlist:<employer id>`. The list is complete when every region that asked the employer read it in full, and
 *      then a job that left it closes by the merge's ordinary rules. An employer whose jobs the lake holds under another board (Lam Research on Eightfold)
 *      is not written a second time, and rows written before that board was read are closed the way any emptied board is.
 *
 * A feed file holds the jobs of its own area with their text, and names the rest of each board by id (`listed_only`). `elsewhere*.json.gz` carries the title and
 * place of those (lib/feed.mjs elsewhereList). An id with neither is counted, and keeps a job the lake already holds from being closed.
 */
import { harvestBoard } from './harvest.mjs';
import { boardsOfRow } from './known-boards.mjs';
import { keepOwnState, ownBoards } from './own-boards.mjs';

export const SHARED_LIST = 'sharedlist';
/** Systems where the feed's own job number is the lake's (measured 2026-12-29); srcareersite is SmartRecruiters' second address. */
export const OWN_BOARD = Object.freeze(['greenhouse', 'lever', 'ashby', 'bamboohr', 'gem', 'rippling', 'srcareersite', 'workday']);
/** One list of the whole hiring system holds these under its own key: Workable's file, and governmentjobs.com (lib/market/schwarz-board.mjs). */
const COVERED = new Set(['workable', 'neogov']);
const FULL = e => e.state === 'full' || e.known_whole === true;
const flat = s => String(s ?? '').replace(/\([^)]*\)/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const place = l => [...new Set((Array.isArray(l) ? l : [l]).filter(x => typeof x === 'string' && x.trim()))].join(' | ') || null;
const jobPage = u => String(u ?? '').replace(/^(https:\/\/jobs\.(?:ashbyhq|lever)\.co(?:m)?\/[^?#]+)\/(?:application|apply)\/?$/, '$1');

/**
 * The feed files as one list per employer: Map id -> { row (registry), at, whole, jobs: Map(ats_id -> { seen, at, title?, ... }) }. A job without a title is one the
 * files name by number only. `seen` is false when no region that names the job read its employer in full: such a list also carries jobs kept from an earlier read.
 */
export function employersOf(docs, elsewhere = []) {
  const out = new Map(); const far = new Map();
  for (const d of elsewhere) for (const [company, id, title, location, department, posted_at, url] of d?.rows ?? []) far.set(`${company}:${id}`, { title, location_raw: place(location), department, posted_at, url: jobPage(url) });
  for (const d of docs) {
    const reg = new Map((d.registry ?? []).map(c => [c.id, c])); const at = d.generated_at;
    if (!Number.isFinite(Date.parse(at))) continue;
    for (const [id, state] of Object.entries(d.employers ?? {})) {
      if (state.state === 'skipped' || !reg.has(id)) continue;
      const e = out.get(id) ?? { row: reg.get(id), at, whole: true, jobs: new Map() }; out.set(id, e);
      if (at > e.at) e.at = at; if (!FULL(state)) e.whole = false;
    }
    const put = (company, id, job) => {
      const e = out.get(company); if (!e) return;
      const now = { seen: FULL(d.employers[company]), at, ...(job ?? far.get(`${company}:${id}`) ?? {}) }; const was = e.jobs.get(String(id));
      if (!was) { e.jobs.set(String(id), now); return; }
      const lead = now.title && (!was.title || (now.seen && !was.seen)) ? now : was;
      e.jobs.set(String(id), { ...lead, seen: now.seen || was.seen, at: now.seen === was.seen ? (now.at > was.at ? now.at : was.at) : (now.seen ? now.at : was.at) });
    };
    for (const r of d.rows ?? []) put(r.company_id, r.ats_id, { title: r.title, location_raw: place(r.location_raw), department: Array.isArray(r.department) ? r.department.join(' / ') : r.department ?? null, posted_at: r.posted_at_precision === 'exact' ? r.posted_at : null, url: jobPage(r.apply_url) });
    for (const [company, ids] of Object.entries(d.listed_only ?? {})) for (const id of ids) put(company, id, null);   // only for an employer read in full
  }
  return out;
}

/** The board of the lake this employer's jobs belong under; null when the lake has no reader for it. */
function ownBoard(row, own) {
  if (!OWN_BOARD.includes(row.ats)) return null;
  const want = row.ats === 'srcareersite' ? 'smartrecruiters:' : `${row.ats}:`; const b = boardsOfRow(row).find(x => x.startsWith(want));
  return b ? own.spell(b) : null;
}

/** Writes a part file `part` (open) from the feed files. Returns counters: every job named by the files is written or dropped by a named reason. */
export function sharedListPart(lake, part, { docs, elsewhere = [], runId, knownFor = () => ({ known: new Map() }) }) {
  const c = { ats: SHARED_LIST, slice: '0/1', planned: 0, tried: 0, read: 0, empty: 0, errors: 0, not_reached: 0, jobs_in: 0, rows_in: 0, rows_written: 0, whole: 0, own_boards: 0, new_jobs: 0, confirmed: 0,
    dropped: { held_newer: 0, held_under_another_board: 0, on_another_board_of_the_employer: 0, in_the_workable_file: 0, only_a_number: 0, not_seen_again: 0, no_title: 0, no_job_number: 0, same_job_twice: 0 }, already_taken: 0, held_elsewhere: [] };
  const boards = ownBoards(lake, knownFor); const wrote = new Set();
  const heldBy = new Map(); const most = (k, n) => { if (k && n > (heldBy.get(k) ?? 0)) heldBy.set(k, n); };
  for (const r of lake.prepare(`SELECT board, employer_id i, employer_name n, COUNT(*) c FROM postings WHERE closed_at IS NULL AND board IS NOT NULL AND board NOT LIKE '${SHARED_LIST}:%' GROUP BY board, employer_id`).all()) { most(`id:${r.i}`, Number(r.c)); most(`name:${flat(r.n)}`, Number(r.c)); }
  const get = lake.prepare('SELECT title, department, location_raw, url, posted_at, last_seen, closed_at FROM postings WHERE key = ?');
  const openOn = lake.prepare('SELECT COUNT(*) c FROM postings WHERE board = ? AND closed_at IS NULL');
  const siteBoards = new Map(); for (const [b, st] of boards.state) { const t = b.slice(b.indexOf(':') + 1); if (st?.last_read_state && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(t) && !b.startsWith(`${SHARED_LIST}:`)) siteBoards.set(t, [...(siteBoards.get(t) ?? []), b]); }
  // The same job under another board, by its number and title (2027-01-01: Dell 561 of 563, Stanford 447 of 451, Snap and EY were held twice; the other board has no name for its employer).
  const all = employersOf(docs, elsewhere); const wanted = new Map(); const num = n => (flat(n).length >= 4 ? flat(n) : null);
  for (const e of all.values()) if (!ownBoard(e.row, boards) && !COVERED.has(e.row.ats)) for (const n of e.jobs.keys()) if (num(n)) wanted.set(num(n), null);
  if (wanted.size) for (const r of lake.prepare(`SELECT key k, board b, title t FROM postings WHERE closed_at IS NULL AND board IS NOT NULL AND board NOT LIKE '${SHARED_LIST}:%'`).iterate()) { const n = flat(r.k.slice(r.b.length + 1)); if (wanted.has(n)) wanted.set(n, [...(wanted.get(n) ?? []), [r.b, flat(r.t)]]); }
  const heldByNumber = jobs => {   // a job the files name by number alone counts on a board that holds the titled ones
    const on = new Map(); for (const x of jobs) for (const [b, t] of (x.job.title && wanted.get(num(x.n))) || []) if (t === flat(x.job.title)) on.set(b, [...(on.get(b) ?? []), x]);
    const out = new Set([...on].filter(([, l]) => l.length >= 3).flatMap(([, l]) => l)); for (const x of jobs) if (!x.job.title && (wanted.get(num(x.n)) ?? []).some(([b]) => (on.get(b)?.length ?? 0) >= 3)) out.add(x);
    return out.size * 2 >= jobs.length ? out : new Set();
  };
  const write = (board, rows, e, partial) => {
    const i = board.indexOf(':'); const out = harvestBoard(part, { ats: board.slice(0, i), token: board.slice(i + 1), payload: { shared_rows: rows }, run: { id: runId, at: e.at }, partial, storeRawPayload: false }); wrote.add(board);
    c.rows_in += out.in; c.rows_written += out.written; c.dropped.no_title += out.dropped.no_title ?? 0; c.dropped.same_job_twice += out.dropped.duplicate_id ?? 0; 
  };
  for (const [id, e] of [...all].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    c.planned++; c.tried++; c.jobs_in += e.jobs.size; const who = { employer_id: id, employer_name: e.row.name };
    if (COVERED.has(e.row.ats)) { c.dropped.in_the_workable_file += e.jobs.size; c.empty++; continue; }
    const own = ownBoard(e.row, boards); const rest = own ?? `${SHARED_LIST}:${id}`; const groups = new Map([[rest, []]]);
    // A job of an employer without a reader can still name a board the lake reads (an iCIMS portal, the Workday address behind a career site): it belongs there.
    for (const [n, job] of e.jobs) {
      const at = own ? null : boards.at(job.url); const board = at?.board ?? rest;
      if (!groups.has(board)) groups.set(board, []); groups.get(board).push({ n: at?.id ?? n, job: at ? { ...job, key_url: at.url } : job });
    }
    let some = false;
    for (let [board, jobs] of groups) {
      const mine = board !== `${SHARED_LIST}:${id}`; const rows = []; const st = mine ? boards.state.get(board) : null; const ownWord = st?.last_read_state === 'complete' ? st.last_read_at : null;
      if (!mine) {
        const held = Math.max(heldBy.get(`id:${id}`) ?? 0, heldBy.get(`name:${flat(e.row.name)}`) ?? 0);
        const site = boardsOfRow(e.row).some(b => b.startsWith('phenom:') && boards.state.get(boards.spell(b))?.last_read_state);   // its career site is read by the lake itself
        // Or its site's own address is a board of the lake under a longer name (kaiserpermanentejobs.org, 2027-01-01: 855 Kaiser jobs were held twice).
        const hosts = new Map(); for (const { job } of jobs) { let h = null; try { h = new URL(job.url).hostname; } catch { /* no link */ } if (h) hosts.set(h, (hosts.get(h) ?? 0) + 1); }
        const ownSite = [...hosts].some(([h, n]) => n * 2 > jobs.length && (siteBoards.get(h) ?? []).some(b => Number(openOn.get(b).c) >= e.jobs.size / 2));
        if (site || ownSite || (held && held >= e.jobs.size / 2)) {   // half: a namesake with a handful of jobs must not hide Oracle
          c.dropped.held_under_another_board += jobs.length; c.held_elsewhere.push(id);
          if (Number(openOn.get(board).c)) { write(board, [], e, false); some = true; }
          continue;
        }
        const out = heldByNumber(jobs); if (out.size) { jobs = jobs.filter(x => !out.has(x)); c.dropped.held_under_another_board += out.size; c.held_by_number = (c.held_by_number || 0) + out.size; }   // what only this list names stays
        const last = boards.state.get(board)?.last_read_at; if (last && last >= e.at) { c.already_taken++; c.dropped.held_newer += jobs.length; continue; }   // the same list twice is not a second read
      }
      for (const { n, job } of jobs) {
        let key = n;
        if (board.startsWith('workday:') && job.title) { key = boards.workdayId(board, { url: job.key_url ?? job.url, title: job.title, number: n }); if (!key) { c.dropped.no_job_number++; continue; } }
        const old = get.get(`${board}:${key}`);
        if (old && !job.seen) { c.dropped.not_seen_again++; continue; }
        if (mine && old && ((old.last_seen ?? '') >= job.at || (old.closed_at ?? '') >= job.at)) { c.dropped.held_newer++; continue; }
        if (ownWord && ownWord >= job.at && (!old || old.closed_at)) { c.dropped.held_newer++; continue; }   // the board's own whole list, read later, does not have it
        if (!job.title && !old) { c.dropped.only_a_number++; continue; }
        if (!old && boards.onSibling(board, key, job.title)) { c.dropped.on_another_board_of_the_employer++; continue; }
        old ? c.confirmed++ : c.new_jobs++;
        const use = !job.title || (mine && old) ? old : job;
        rows.push({ id: key, title: use.title, department: use.department, location_raw: use.location_raw, url: use.url ?? job.url ?? null, posted_at: use.posted_at ?? null, seen_at: job.at, ...who, ...(mine ? { census: true } : {}) });
      }
      if (mine) { c.own_boards++; if (rows.length) { write(board, rows, e, true); some = true; } continue; }
      if (e.whole) c.whole++;
      if (rows.length || e.whole) { write(board, rows, e, !e.whole); some = true; }
    }
    c[some ? 'read' : 'empty']++;
  }
  keepOwnState(part, boards.state, [...wrote].filter(b => !b.startsWith(`${SHARED_LIST}:`)));
  const lost = c.jobs_in - (c.rows_written + Object.values(c.dropped).reduce((a, b) => a + b, 0));
  if (lost) throw new Error(`shared list counters do not add up: ${c.jobs_in} jobs named, ${lost} neither written nor dropped by a reason`);
  return c;
}

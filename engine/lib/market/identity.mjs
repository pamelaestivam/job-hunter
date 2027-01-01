// Stable identity (lake integrity round 4, docs/46 section 5.3). A posting has a `key` (where we read it: route and board shaped), a `requisition` (the employer's own
// number for the seat, read from the key or url) and a `job_id` (one id per seat, the same across routes). job_id starts as the key; a JOIN points the secondary key's
// job_id at the primary's. Rules: a join happens ONLY inside one employer, on the same requisition and the same normalised title, between different keys; it is written as a
// `joined` event with its evidence; it never deletes, renames or rewrites a key; `undoJoins` puts job_id back to the key. One definition of the trailing id for the whole lake.
import { eventWriter } from './events.mjs';
import { repeatedOnly, rowsInPages } from './table-walk.mjs';

export const trailingId = key => {
  const k = String(key); const first = k.indexOf(':'); const rest = first >= 0 ? k.slice(first + 1) : k;
  return /^https?:\/\//i.test(rest) ? rest : k.slice(k.lastIndexOf(':') + 1);
};

const idShaped = t => /\d/.test(t) || /^(?=.*[a-z])(?=.*[A-Z])[A-Za-z]{8,}$/.test(t);   // a number, or a long mixed-case token; a plain word or slug is not an id

/**
 * The employer's requisition number as best the key and url say it, lower case; null when nothing id-shaped is there (round 4 review: never a category or page number,
 * never a slug). A URL key takes the LAST path segment that starts with a number of 5 or more digits (query and fragment ignored).
 */
export function requisitionOf(key, url = null) {
  const t = trailingId(key);
  if (!/^https?:\/\//i.test(t)) return t && idShaped(t) ? t.toLowerCase() : null;
  const path = String(url ?? t).replace(/[?#].*$/, '').replace(/^https?:\/\/[^/]+/i, '');
  const segs = path.split('/').filter(Boolean);
  for (let i = segs.length - 1; i >= 0; i--) { const m = segs[i].match(/^((?:[a-z]{1,4}[-_]?)?\d{5,})/i); if (m) return m[1].toLowerCase(); }
  return null;
}

/**
 * Fill requisition and job_id where NULL. Idempotent: a row with no id-shaped requisition stores '' so it is not looked at again. An upsert that replaces a row blanks its
 * job_id; the `joins` table gets it back ONLY if the row still has the requisition and title it was joined on (a reused key with a new seat is not carried over).
 */
export function fillIdentity(db, { transaction = true } = {}) {
  let filled = 0;
  const getJ = db.prepare('SELECT job_id, requisition, title_norm FROM joins WHERE key = ?');
  const set = db.prepare('UPDATE postings SET requisition = ?, job_id = COALESCE(job_id, ?) WHERE key = ?');
  if (transaction) db.exec('BEGIN');
  for (const r of rowsInPages(db, 'key, url, requisition, title_norm', 'requisition IS NULL OR job_id IS NULL')) {
    filled++; const req = r.requisition ?? requisitionOf(r.key, r.url) ?? '';
    const j = getJ.get(r.key);
    const back = j && j.requisition === req && j.title_norm === r.title_norm ? j.job_id : r.key;
    set.run(req, back, r.key);
  }
  if (transaction) db.exec('COMMIT');
  return { filled };
}

const MIN_ID = 5;
const routeOf = r => (r.board ? `${r.board}` : `corpus:${r.source ?? ''}`);

/** One group's plan: keep an existing shared job_id (a stable id never churns when a newcomer arrives), else the row read most recently, then the smallest key. */
export function planGroup(rows) {
  const existing = [...new Set(rows.filter(r => r.job_id && r.job_id !== r.key).map(r => r.job_id))].sort();
  const primary = [...rows].sort((a, b) => String(b.last_seen ?? '').localeCompare(String(a.last_seen ?? '')) || String(a.key).localeCompare(String(b.key)))[0];
  const pid = existing[0] ?? (primary.job_id ?? primary.key);
  return { pid, primary, toJoin: rows.filter(r => (r.job_id ?? r.key) !== pid) };
}

/**
 * Candidate joins among OPEN default rows: same employer, same requisition, same normalised title, read by DIFFERENT routes (a board, or the corpus). Counted on both
 * sides: candidates are the rows that do not yet share the group's job_id; rows of one route with the same seat are counted as same_route and never joined.
 */
/**
 * One employer runs several Workday sites on one tenant (HPE three, with one list), and a board nobody named carries its site as the employer's id, so the same seat on two of
 * them never met: 15,262 open rows on the lake of run 52415639784, and not one join. The tenant is the employer there; where a registry names it, that name is used, so the
 * row also meets the one a daily search found.
 */
const tenantOf = board => /^workday:([^|~]+)(?:~[^|]*)?\|(wd\d+)\|/i.exec(board ?? '')?.slice(1).join('|').toLowerCase() ?? null;
function employerOf(db) {
  const named = new Map();
  for (const r of db.prepare("SELECT DISTINCT board, employer_id FROM postings WHERE board LIKE 'workday:%' AND employer_id IS NOT NULL AND instr(employer_id, '|') = 0 ORDER BY employer_id").all()) {
    const t = tenantOf(r.board); if (t && t.split('|')[0] !== r.employer_id && named.has(t)) continue; if (t) named.set(t, r.employer_id);
  }
  // Teamtailor and Recruitee number their jobs across all employers, and an employer can be listed by its name there and by its own web address (career-site-hosts.mjs).
  return r => { const g = /^(teamtailor|recruitee):/.exec(r.board ?? '')?.[1]; if (g) return `${g}:`; const t = tenantOf(r.board); return t ? named.get(t) ?? t : r.employer_id; };
}

/**
 * Two names that list the same jobs are one employer (2027-01-01): Red Lobster's English and Spanish sites, Peraton and Perspecta, a board nobody named and the shared list's copy of it. 32,349 open
 * rows repeated that way and were counted as different jobs. Measured on 4.09 million rows, the two kinds stand far apart: real twins share a third to all of the smaller list by number and
 * title (586 pairs of boards), look-alikes a handful of thousands (Dollar Tree and Family Dollar 6 of 10,256). Returns Map(employer -> the one name both go by). Nothing is deleted by it.
 */
export const TWIN_SHARE = 0.3, TWIN_LEAST = 5;
export function twinEmployers(db, employer) {
  const OPEN = "SELECT board, employer_id, requisition, title_norm FROM postings WHERE closed_at IS NULL AND partition = 'default'"; const size = new Map(); const seat = r => `${r.requisition}\u0000${r.title_norm}`;
  const whole = r => r.employer_id && r.requisition && r.requisition.length >= MIN_ID && r.title_norm;
  const shared = repeatedOnly((function* () { for (const r of db.prepare(OPEN).iterate()) { if (!r.employer_id) continue; const e = employer(r); size.set(e, (size.get(e) ?? 0) + 1); if (whole(r)) yield seat(r); } })());
  const at = new Map(); for (const r of db.prepare(OPEN).iterate()) { if (!whole(r)) continue; const k = seat(r); if (!shared.has(k)) continue; const e = employer(r); const w = at.get(k); if (w) w.add(e); else at.set(k, new Set([e])); }
  const pairs = new Map(); for (const w of at.values()) { if (w.size < 2 || w.size > 8) continue; const l = [...w].sort(); for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) { const p = `${l[i]}\u0001${l[j]}`; pairs.set(p, (pairs.get(p) ?? 0) + 1); } }
  const up = new Map(); const top = e => { while (up.has(e)) e = up.get(e); return e; };
  for (const [p, n] of pairs) { const [a, b] = p.split('\u0001'); if (n < TWIN_LEAST || n < TWIN_SHARE * Math.min(size.get(a), size.get(b))) continue; const [x, y] = [top(a), top(b)].sort(); if (x !== y) up.set(y, x); }
  return new Map([...up.keys()].map(e => [e, top(e)]));
}

export function candidateJoins(db) {
  const first = employerOf(db); const twins = twinEmployers(db, first); const employer = r => { const e = first(r); return twins.get(e) ?? e; };
  const c = { examined: 0, no_employer: 0, short_id: 0, no_title: 0, same_route: 0, groups: 0, candidates: 0, already_joined: 0, twin_names: twins.size };
  const by = new Map(); const groupOf = r => `${employer(r)}\u0000${r.requisition}\u0000${r.title_norm}`; const whole = r => r.employer_id && r.requisition && r.requisition.length >= MIN_ID && r.title_norm;
  // First which groups hold two rows or more, then only their rows: one object for every open row was more than a runner holds (3.8 million rows, 2026-12-30).
  const OPEN = "closed_at IS NULL AND partition = 'default'"; const names = function* () { for (const r of db.prepare(`SELECT board, employer_id, requisition, title_norm FROM postings WHERE ${OPEN}`).iterate()) if (whole(r)) yield groupOf(r); };
  const shared = repeatedOnly(names());
  for (const r of db.prepare(`SELECT key, board, employer_id, requisition, title_norm, source, job_id, last_seen FROM postings WHERE ${OPEN}`).iterate()) {
    c.examined++;
    if (!r.employer_id) { c.no_employer++; continue; }
    if (!r.requisition || r.requisition.length < MIN_ID) { c.short_id++; continue; }
    if (!r.title_norm) { c.no_title++; continue; }
    const g = groupOf(r); if (!shared.has(g)) continue; const a = by.get(g); if (a) a.push(r); else by.set(g, [r]);
  }
  const groups = [];
  for (const [g, rows] of by) {
    if (rows.length < 2) continue;
    if (new Set(rows.map(routeOf)).size < 2) { c.same_route += rows.length - 1; continue; }
    const plan = planGroup(rows);
    if (!plan.toJoin.length) { c.already_joined += rows.length - 1; continue; }
    c.groups++; c.candidates += plan.toJoin.length;
    groups.push({ group: g, rows, ...plan });
  }
  return { counters: c, groups };
}

export function applyJoins(db, { run = null, at = new Date().toISOString() } = {}) {
  const { counters, groups } = candidateJoins(db);
  const ev = eventWriter(db); const set = db.prepare('UPDATE postings SET job_id = ? WHERE key = ?');
  const rec = db.prepare('INSERT OR REPLACE INTO joins (key, job_id, at, run, evidence, requisition, title_norm) VALUES (?, ?, ?, ?, ?, ?, ?)');
  let joined = 0;
  db.exec('BEGIN');
  for (const { group, pid, primary, toJoin } of groups) {
    for (const r of toJoin) {
      const why = `same employer, requisition and title (${group.split('\u0000').slice(0, 2).join(' ')}); primary ${primary.key}`;
      set.run(pid, r.key); rec.run(r.key, pid, at, run, why, r.requisition, r.title_norm); joined++;
      ev.add(r.key, at, run, 'joined', { field: 'job_id', old: r.job_id ?? r.key, next: pid, reason: why });
    }
  }
  db.exec('COMMIT');
  return { ...counters, joined, matches: counters.candidates - joined };   // matches must be 0: every candidate is joined
}

/** Undo: every joined row goes back to its own key as job_id and the joins record is removed (also for a row whose posting was just replaced); events record the undo. */
export function undoJoins(db, { run = null, at = new Date().toISOString(), employer = null } = {}) {
  const ev = eventWriter(db);
  const rows = db.prepare('SELECT key, job_id FROM joins' + (employer ? ' WHERE key IN (SELECT key FROM postings WHERE employer_id = ?)' : '')).all(...(employer ? [employer] : []));
  const set = db.prepare('UPDATE postings SET job_id = key WHERE key = ?'); const del = db.prepare('DELETE FROM joins WHERE key = ?');
  db.exec('BEGIN'); for (const r of rows) { set.run(r.key); del.run(r.key); ev.add(r.key, at, run, 'unjoined', { field: 'job_id', old: r.job_id, next: r.key, reason: 'undo' }); } db.exec('COMMIT');
  return { undone: rows.length };
}

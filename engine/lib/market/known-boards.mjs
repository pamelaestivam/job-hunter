/**
 * known-boards.mjs: the job boards we already know of, put in the lake so a read asks them (2026-12-29).
 *
 * WHY. The lake's list of boards came from one sweep, and that sweep skipped every employer already in a registry ("the daily search reads those"). The daily
 * search keeps only the jobs that match a client's vocabulary, so 263 registered employers (Cisco, Intel, OpenAI, Anthropic, Stripe, Databricks, Snowflake, Figma ...)
 * had no board in the lake: their other jobs were missing, and no number said so, because a board that is not listed is not counted as unread.
 *
 * Two sources, both added on every `market-public.mjs ready`, never overwriting a board that is there:
 *   1. the registry files, read each time, so an employer added to a registry tomorrow is in the lake on the next read;
 *   2. MORE_BOARDS (more-boards.mjs): addresses from the two public address lists (data/universe/tokens.json names them) and our candidate files that the sweep never asked, and
 *      the boards six Common Crawl address indexes of 2026 name (weeks 08, 21, 30, 43, 47, 51) that the lake did not list. The index is a public list of web addresses:
 *      no employer was asked to make it. Boards whose own name says internal, private, referral, review or test are left out: they are not meant for applicants.
 * BOARDS_TO_RETRY are boards the November sweep found no board at, yet the newest of those indexes hold live pages of: asked again until a read settles them.
 * A board is added as `error`, "nobody has read it yet", so a run asks it as a recheck and writes what it finds: read, empty or not found.
 *
 * An employer whose jobs the lake reads from Eightfold is not added a second time from Workday: the two copies could not be joined (an Eightfold address carries no
 * requisition number).
 */
import { EIGHTFOLD_BOARDS } from './eightfold-board.mjs';
import { BOARDS_TO_RETRY, MORE_BOARDS } from './more-boards.mjs';
import { CRAWL_BOARDS } from './crawl-boards.mjs';
import { ORACLE_SITES } from './oracle-sites.mjs';
import { CAREER_SITE_BOARDS } from './career-site-hosts.mjs';
import { CAREERPLUG_BOARDS } from './careerplug-board.mjs';
import { TALEO_BOARDS } from './taleo-sites.mjs';
import { employerSlug, WORKABLE_FILE_BOARD } from './workable-file.mjs';

/** Systems whose board address is `<system>:<token>` with the registry's own `token`. */
const BY_TOKEN = new Set(['greenhouse', 'lever', 'ashby', 'gem', 'workable', 'bamboohr', 'jobvite', 'rippling']);
const flat = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const ON_EIGHTFOLD = new Set(Object.entries(EIGHTFOLD_BOARDS).flatMap(([h, n]) => [flat(n), flat(h.split('.')[0])]));

const workdayOf = o => {
  const m = /^([a-z0-9_-]+)\.(wd\d+)\.myworkdayjobs\.com$/i.exec(o?.host ?? ''); if (!m || !o.site) return null;
  const tenant = o.tenant ?? m[1]; if (ON_EIGHTFOLD.has(flat(tenant)) || ON_EIGHTFOLD.has(flat(m[1]))) return null;
  return `workday:${tenant.toLowerCase() === m[1].toLowerCase() ? tenant : `${m[1]}~${tenant}`}|${m[2]}|${o.site}`;
};

/** The boards one registry row names: its own, and the Workday board it was read from before (`previous_ats`). */
export function boardsOfRow(row) {
  const out = []; if (!row) return out;
  if (BY_TOKEN.has(row.ats) && row.token) out.push(`${row.ats}:${row.token}`);
  if (row.ats === 'eightfold' && row.host && EIGHTFOLD_BOARDS[row.host]) out.push(`eightfold:${row.host}`);
  const sr = /careers\.smartrecruiters\.com\/([A-Za-z0-9_-]+)/.exec(row.careers_url ?? '')?.[1]; if (row.ats === 'srcareersite' && sr) out.push(`smartrecruiters:${sr}`);
  const ora = /^https:\/\/([^/]+\.oraclecloud\.com)\//.exec(row.descriptor?.endpoint?.url ?? '')?.[1]; if (ora && ORACLE_SITES[ora]) out.push(`oracle:${ora}`);
  const ph = /^https:\/\/([^/]+)\/widgets$/.exec(row.descriptor?.endpoint?.url ?? '')?.[1]; if (ph) out.push(`phenom:${ph}`);
  for (const o of [row, row.previous_ats]) { const w = workdayOf(o); if (w) out.push(w); }
  return [...new Set(out)];
}

/** Every board on the two lists: Map board -> { id, name } (null for an address no registry row names). */
export function knownBoards(companies = [], more = MORE_BOARDS) {
  const out = new Map();
  for (const c of companies) for (const b of boardsOfRow(c)) if (!out.has(b)) out.set(b, { id: c.id, name: c.name });
  for (const b of more) if (!out.has(b)) out.set(b, null);
  return out;
}

/** Adds the known boards the lake does not list, whatever the letter case it holds them in. Returns counts on both sides: listed = held + added. */
export function seedKnownBoards(db, companies, more = [WORKABLE_FILE_BOARD, ...MORE_BOARDS, ...CRAWL_BOARDS, ...Object.keys(ORACLE_SITES).map(h => `oracle:${h}`), ...CAREER_SITE_BOARDS, ...TALEO_BOARDS, ...CAREERPLUG_BOARDS]) {
  const have = new Set(db.prepare('SELECT board FROM boards').all().map(r => r.board.toLowerCase()));
  const put = db.prepare("INSERT OR IGNORE INTO boards (board, ats, token, status, postings) VALUES (?, ?, ?, 'error', 0)");
  const c = { listed: 0, held: 0, added: 0, added_registered: 0 };
  db.exec('BEGIN');
  for (const [b, who] of knownBoards(companies, more)) {
    c.listed++; if (have.has(b.toLowerCase())) { c.held++; continue; }
    const at = b.indexOf(':'); put.run(b, b.slice(0, at), b.slice(at + 1)); have.add(b.toLowerCase()); c.added++; if (who) c.added_registered++;
  }
  // An address taken off the Paradox list, which only that list names: not asked again when it was never read and holds nothing (29 of them, 2026-12-30).
  const listed = new Set(more.map(b => b.toLowerCase())); const off = db.prepare("UPDATE boards SET status = 'not_found' WHERE board = ?");
  if (more.some(b => b.startsWith('paradox:'))) for (const { board } of db.prepare("SELECT board FROM boards b WHERE ats = 'paradox' AND status = 'error' AND last_read_at IS NULL AND NOT EXISTS (SELECT 1 FROM postings p WHERE p.board = b.board)").all()) if (!listed.has(board.toLowerCase())) { off.run(board); c.off_list = (c.off_list ?? 0) + 1; }
  db.exec('COMMIT'); return c;
}

/** A `not_found` nobody has checked since the sweep becomes "ask again" for the boards named; one a harvest has read is left as it is. */
export function retryBoards(db, list = BOARDS_TO_RETRY) {
  const set = db.prepare("UPDATE boards SET status = 'error' WHERE board = ? AND status = 'not_found' AND last_read_run IS NULL");
  const want = new Set(list.map(b => b.toLowerCase())); const c = { listed: want.size, reset: 0 };
  db.exec('BEGIN'); for (const { board } of db.prepare("SELECT board FROM boards WHERE status = 'not_found'").all()) if (want.has(board.toLowerCase())) c.reset += Number(set.run(board).changes); db.exec('COMMIT');
  return c;
}

/**
 * Gives the rows of a registered employer's boards the registry's id and name in place of the board's token ("archer56"): the id is what joins a board's row to
 * the same job found by a client's daily search (identity.mjs joins only inside one employer id).
 */
export function nameRegisteredBoards(db, companies) {
  const real = new Map(db.prepare('SELECT DISTINCT board FROM postings WHERE board IS NOT NULL').all().map(r => [r.board.toLowerCase(), r.board]));
  const set = db.prepare('UPDATE postings SET employer_id = ?, employer_name = ? WHERE board = ? AND (employer_id IS NOT ? OR employer_name IS NOT ?)');
  const c = { boards: 0, rows: 0 };
  db.exec('BEGIN');
  for (const [b, who] of knownBoards(companies, [])) { const board = real.get(b.toLowerCase()); if (!board || !who?.name) continue; c.boards++; c.rows += Number(set.run(who.id, who.name, board, who.id, who.name).changes); }
  // the file of every Workable job is one board with many employers, so a registered one is found by its name or its Workable token
  const inFile = db.prepare('UPDATE postings SET employer_id = ?, employer_name = ? WHERE board = ? AND employer_id IN (?, ?) AND (employer_id IS NOT ? OR employer_name IS NOT ?)');
  for (const r of companies) if (r.ats === 'workable' && r.token && r.id && r.name) c.rows += Number(inFile.run(r.id, r.name, WORKABLE_FILE_BOARD, employerSlug(r.name), r.token, r.id, r.name).changes);
  db.exec('COMMIT'); return c;
}

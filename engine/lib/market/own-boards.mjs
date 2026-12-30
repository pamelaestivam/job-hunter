/**
 * own-boards.mjs: a job learned from somewhere other than its own hiring system still belongs under that system's board, with the key that system's own reader writes (2026-12-29).
 *
 * Two sources use it: the shared feed's lists (shared-list.mjs) and an employer's Phenom career site, whose jobs name the Workday address behind them (phenom-board.mjs).
 * A job filed here is never a second copy: not beside the row the board's reader wrote, and not beside the same job on another board of the same Workday employer
 * (HPE runs three boards with one list; 15,262 rows of the lake of run 52415639784 were already such copies).
 */
import { ROW_PARSERS } from './harvest.mjs';
import { normTitle } from './norm.mjs';
import { workdayPathKey, workdayTokenFromUrl } from '../workday-pages.mjs';

const decode = p => { try { return decodeURIComponent(p); } catch { return p; } };
/** The spelling-free name of a Workday board: `label~tenant` and any letter case are one board. */
const plain = board => String(board).toLowerCase().replace(/^workday:([^|~]+)~[^|]*\|/, 'workday:$1|');

/** The board a job's own address names, on the systems the lake reads: { board, id, url }, or null. On Workday the id is null, for the path decides it, and `url` is the address in the usual spelling. */
export function boardOfAddress(url) {
  let u; try { u = new URL(String(url ?? '')); } catch { return null; }
  const h = u.hostname.toLowerCase(), p = decode(u.pathname); let m;
  // wd1.myworkdaysite.com/recruiting/<tenant>/<site>/job/... is <tenant>.wd1.myworkdayjobs.com/<site>/job/...
  if (/^wd\d+\.myworkdaysite\.com$/.test(h) && (m = /^\/(?:[a-z]{2}-[A-Z]{2}\/)?recruiting\/([a-z0-9_-]+)\/([^/]+)(\/job\/.+)$/.exec(u.pathname))) url = `https://${m[1]}.${h.split('.')[0]}.myworkdayjobs.com/${m[2]}${m[3]}`;
  const w = workdayTokenFromUrl(url); if (w) return /\/job\//.test(p) ? { board: `workday:${w}`, id: null, url } : null;
  if ((m = /^([a-z0-9-]+)\.icims\.com$/.exec(h))) { const id = /^\/jobs\/(\d+)\//.exec(p)?.[1]; return id ? { board: `icims:${m[1]}`, id } : null; }
  if (/^(job-)?boards\.greenhouse\.io$/.test(h) && (m = /^\/([^/]+)\/jobs\/(\d+)/.exec(p))) return { board: `greenhouse:${m[1]}`, id: m[2] };
  if (h === 'jobs.lever.co' && (m = /^\/([^/]+)\/([0-9a-f-]{36})/.exec(p))) return { board: `lever:${m[1]}`, id: m[2] };
  if (h === 'jobs.ashbyhq.com' && (m = /^\/([^/]+)\/([0-9a-f-]{36})/.exec(p))) return { board: `ashby:${m[1]}`, id: m[2] };
  if (h === 'jobs.jobvite.com' && (m = /^\/(?:careers\/)?([^/]+)\/job\/([A-Za-z0-9]+)/.exec(p))) return { board: `jobvite:${m[1]}`, id: m[2] };
  if (h.endsWith('.oraclecloud.com') && (m = /\/sites\/[^/]+\/(?:requisitions\/)?job\/(\d+)/.exec(p))) return { board: `oracle:${h}`, id: m[1], if_held: true };   // one server can hold several employers: only a server the lake reads
  if (h === 'jobs.smartrecruiters.com' && (m = /^\/([^/]+)\/(\d{6,})/.exec(p))) return { board: `smartrecruiters:${m[1]}`, id: m[2] };
  return null;
}

export function ownBoards(lake, knownFor) {
  const spelled = new Map(), state = new Map(), family = new Map();
  for (const b of lake.prepare('SELECT board, last_read_at, last_read_state FROM boards').all()) {
    spelled.set(plain(b.board), b.board); state.set(b.board, b);
    if (b.board.startsWith('workday:')) { const k = plain(b.board).split('|').slice(0, 2).join('|'); family.has(k) ? family.get(k).push(b.board) : family.set(k, [b.board]); }
  }
  const twin = lake.prepare('SELECT title_norm FROM postings WHERE key = ? AND closed_at IS NULL'); const known = new Map();
  return {
    state,
    spell: board => spelled.get(plain(board)) ?? board,
    /** boardOfAddress, in the lake's own spelling. */
    at(url) { const a = boardOfAddress(url); if (!a) return null; const board = spelled.get(plain(a.board)); return board || !a.if_held ? { ...a, board: board ?? a.board } : null; },
    /** The id the Workday reader gives this job; null when the address holds no number. */
    workdayId(board, { url, title, number }) {
      url = String(url ?? '').replace(/[?#].*$/, '').replace(/\/apply\/?$/, '');
      if (!known.has(board)) { known.clear(); known.set(board, knownFor(board.slice('workday:'.length)).known); }
      const k = known.get(board); const path = workdayPathKey(url); const plainPath = path ? decode(path) : null;
      const id = (path && (k.get(path) ?? k.get(plainPath) ?? k.get(plainPath.toLowerCase()))) || ROW_PARSERS.workday({ jobPostings: [{ title, externalPath: path ?? '/', bulletFields: [number] }] }, { token: board.slice('workday:'.length) })[0]?.id;
      return id && id !== '/' ? id : null;
    },
    /** Is the same job open on another board of this Workday employer? */
    onSibling(board, id, title) {
      if (!board.startsWith('workday:')) return false; const t = normTitle(title);
      return (family.get(plain(board).split('|').slice(0, 2).join('|')) ?? []).some(b => b !== board && twin.get(`${b}:${id}`)?.title_norm === t);
    },
  };
}

const name = s => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\([^)]*\)/g, '').replace(/[.,]/g, '').replace(/\b(inc|incorporated|llc|ltd|limited|corp|corporation|company|co|plc|gmbh|ag|se|nv|bv|group|holdings?)\b/g, '').replace(/[^\p{L}\p{N}]/gu, '');

/** München, Muenchen and Munchen are one word: an address writes ü as ue, and both sides are folded the same way. */
const plainVowels = s => s.replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/([aou])e/g, '$1');
/** Letters and digits only, "&" as "and": a title taken from an address has lost its punctuation. */
const loose = s => plainVowels(String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, 'and').replace(/[^\p{L}\p{N}]/gu, ''));
const TWO_NAMES = { bangalore: 'bengaluru', warszawa: 'warsaw', gurgaon: 'gurugram', munchen: 'munich', praha: 'prague', wien: 'vienna', koln: 'cologne', roma: 'rome', milano: 'milan', lisboa: 'lisbon', bucuresti: 'bucharest', newyorkcity: 'newyork', nyc: 'newyork' };
const GENERIC = new Set(['north', 'south', 'west', 'east', 'saint', 'santa', 'heights', 'beach', 'springs', 'grove', 'valley', 'river', 'falls', 'county', 'municipality', 'center', 'centre', 'mount', 'point', 'island', 'upper', 'lower', 'great', 'grand', 'green', 'villa', 'puerto', 'united', 'states', 'remote', 'region', 'district', 'metro', 'campus', 'office']);
const townWords = s => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}]+/u).filter(w => w.length > 4 && !GENERIC.has(w)).map(w => plainVowels(TWO_NAMES[plainVowels(w)] ?? w));
/** Is a stored place the town of this one? "PA Bethel Park 5335 Enterprise Blvd" is Bethel Park; Bangalore is Bengaluru. */
const sameTown = (town, stored) => { const t = plainVowels(name(town)), at = plainVowels(name(stored)); if (t.length > 2 && (at.includes(plainVowels(TWO_NAMES[t] ?? t)) || at.includes(t))) return true; const have = new Set(townWords(stored)); return townWords(town).some(w => have.has(w)); };

const REMOTE = /\bremote\b/gi;
/**
 * Is this place the stored one? "Remote, Germany" on one site is plain "Germany" on another (Pearson, 2026-12-30): the country has to be the whole of a stored place, so a seat in one
 * German town is not it, and "Remote, India" is not it either: "remote" is no town, and compared as one it hid a job of another country. A row that says only "Remote" names no country and is it.
 */
function samePlace(place, stored) {
  const [where, ...rest] = String(place).split(','); if (!/^\s*remote\s*$/i.test(where) || !rest.length) return sameTown(where, stored);
  const land = name(rest.at(-1)); const parts = String(stored).split(' | ').map(s => name(s.replace(REMOTE, ''))); return parts.some(p => p && p === land) || (parts.length === 1 && !parts[0] && REMOTE_ONLY.test(stored));
}
const REMOTE_ONLY = /\bremote\b/i;

/** Workday's "3 Locations", Taleo's "Multiple Locations": the row does not say which. */
const UNNAMED = /^(\d+|multiple) locations?$/i;
const rowPlaces = l => { const m = UNNAMED.exec(String(l).trim()); return m ? Number(m[1]) || 50 : String(l).split(' | ').length; };

/**
 * WHO KEEPS A JOB THAT TWO BOARDS LIST. The readers of these systems leave out what another board holds. With no order between them, each of two such boards saw the other's row and both
 * dropped the job: two reads later it was closed on both while it was open (found 2026-12-30 before the second read: careers.chipotle.com and jobs.chipotle.com, 8,197 jobs; Vistra on Phenom and
 * SuccessFactors). So a board gives way only to one before it in this order, the first board in line never does, and no job is dropped everywhere. A system not named here never leaves
 * a job out and is before all of them. The last four know a copy by the hiring system's own number, whatever the employer is called; the others only by its name, so they stand first.
 * A reader that starts to leave jobs out has to be added here: a test compares this list with the harvest.
 */
export const GIVES_WAY = Object.freeze(['successfactors', 'pageup', 'eightfold', 'phenom', 'findly', 'radancy', 'dejobs', 'attrax', 'avature', 'paradox', 'happydance', 'nas', 'taleo']);
const rank = board => GIVES_WAY.indexOf(String(board).split(':')[0]);
/** Does `mine` leave a job to `other`? Never both ways, and never in a circle: it is one line of boards. */
export function givesWayTo(mine, other) { const a = rank(mine), b = rank(other); return a !== b ? b < a : b < 0 ? mine !== other : other < mine; }

const INDEX = new WeakMap();   // one scan of the lake for a whole run: a scan per board took hours over 1,500 employers (found before the first run, 2026-12-29)
function indexOf(lake) {
  let x = INDEX.get(lake); if (x) return x; x = { exact: new Map(), starts: new Map(), rows: new Map() }; INDEX.set(lake, x); const put = (m, k, b, short = 2) => { if (k.length > short) m.has(k) ? m.get(k).add(b) : m.set(k, new Set([b])); };
  for (const r of lake.prepare("SELECT DISTINCT board, employer_name FROM postings WHERE closed_at IS NULL AND board IS NOT NULL AND board NOT LIKE 'sharedlist:%'").iterate()) {
    const w = /^workday:([^|~]+)/.exec(r.board)?.[1]; put(x.exact, name(r.employer_name), r.board, 1); if (w) put(x.exact, name(w), r.board);
    const words = String(r.employer_name ?? '').split(/\s+/).filter(Boolean); for (let i = 1; i < words.length; i++) { const k = name(words.slice(0, i).join(' ')); if (k.length > 4) put(x.starts, k, r.board); }
  }
  const q = lake.prepare('SELECT title t, location_raw l FROM postings WHERE board = ? AND closed_at IS NULL AND last_seen >= ?');
  x.of = (b, when) => { const key = `${b} ${when}`; let m = x.rows.get(key); if (!m) { m = new Map(); for (const r of q.all(b, when)) { const k = loose(r.t); m.has(k) ? m.get(k).push(r.l ?? '') : m.set(k, [r.l ?? '']); } x.rows.set(key, m); } return m; };
  return x;
}

/**
 * Jobs the lake already holds for the same employer on another board, for a system whose address carries no number the other board knows (SuccessFactors, Radancy, a Phenom site before Taleo).
 * Same employer name, same title, same town, and never more copies than the other board has rows: the third opening of a seat the other board lists twice is kept. An employer whose
 * name only begins the same ("Veeam", "Veeam Software") counts for a title of three words or more. A job that names no place is kept: a second copy is better than a lost job.
 */
export function copiesElsewhere(lake, except, { since = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10) } = {}) {   // a row nobody confirmed for a month hides nothing
  const x = indexOf(lake); const used = new Map();
  return (names, title, places, said = null) => {   // said: the place exactly as the address writes it, hotel or street first ("fairmont-makati-makati-city-philippines"): the stored town only has to be in it
    const whole = said ? plainVowels(name(said)) : null; const inSaid = l => whole && String(l).split(' | ').some(p => { const t = plainVowels(name(p.split(',')[0])); return t.length > 3 && whole.includes(t); });
    const t = loose(title); if (!t) return false; const long = String(title).trim().split(/\s+/).length > 2; const seen = new Set();
    for (const k of new Set(names.map(name))) for (const b of [...(x.exact.get(k) ?? []), ...(long ? x.starts.get(k) ?? [] : [])]) {
      if (b === except || seen.has(b) || !givesWayTo(except, b)) continue; seen.add(b); const list = x.of(b, since).get(t); if (!list) continue;
      // A row stands for as many copies as it has places: "Austin | Dallas" for two, and "3 Locations", which names none of them, for three.
      const gone = used.get(list) ?? new Map(); const left = n => rowPlaces(list[n]) - (gone.get(n) ?? 0); let i = list.findIndex((l, n) => left(n) > 0 && (places.some(p => samePlace(p, l)) || inSaid(l)));
      if (i < 0 && places.length) i = list.findIndex((l, n) => UNNAMED.test(l) && left(n) > 0); if (i >= 0) { gone.set(i, (gone.get(i) ?? 0) + 1); used.set(list, gone); return true; }
    }
    return false;
  };
}

const SYSTEM = new WeakMap();
/** The open jobs of one system by number, gathered once for a run: one site under two addresses (careers.harris.com, careers.l3harris.com) has the same numbers and no name in common. */
function sameSystem(lake, system, since, plainId) {
  const all = SYSTEM.get(lake) ?? SYSTEM.set(lake, new Map()).get(lake); const k = `${system} ${since}`; if (all.has(k)) return all.get(k); const m = new Map(); all.set(k, m);
  for (const r of lake.prepare('SELECT key, board, title FROM postings WHERE board >= ? AND board < ? AND closed_at IS NULL AND last_seen >= ?').iterate(`${system}:`, `${system};`, since)) { const n = plainId(r.key.slice(r.board.length + 1)); if (/\d{4}/.test(n)) m.has(n) ? m.get(n).push(r) : m.set(n, [r]); }
  return m;
}

/**
 * Which of a career site's jobs the lake already holds under the employer's own hiring system, by the job number both of them print. Returns the ids.
 * The names need not agree: careers.cushmanwakefield.com is workday:cw, and 1,886 of its 1,933 jobs were held there; SAP's are under SmartRecruiters, 1,171 of 1,658 (lake of run 52658553947).
 * Numbers alone prove nothing, two employers both count from 10,000: a board is this employer's own when five jobs or more agree in number AND title, and they are at least half of the shared numbers.
 */
export function numbersElsewhere(lake, except, jobs, { since = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10), system = null } = {}) {
  const plainId = x => String(x).replace(/[^0-9a-z]/gi, '').toLowerCase(); const mine = new Map(jobs.map(j => [plainId(j.id), j]).filter(([n]) => /\d{4}/.test(n))); const boards = new Map();
  if (mine.size) for (const r of system ? [...mine.keys()].flatMap(n => sameSystem(lake, system, since, plainId).get(n) ?? []) : lake.prepare("SELECT key, board, title FROM postings WHERE closed_at IS NULL AND board IS NOT NULL AND board <> ? AND board NOT LIKE 'sharedlist:%' AND last_seen >= ?").iterate(except, since)) {
    const j = mine.get(plainId(r.key.slice(r.board.length + 1))); if (!j || r.board === except || !givesWayTo(except, r.board)) continue; const b = boards.get(r.board) ?? boards.set(r.board, { ids: new Set(), agree: 0 }).get(r.board); b.ids.add(j.id); if (loose(r.title) === loose(j.title)) b.agree++;
  }
  return new Set([...boards.values()].filter(b => b.agree >= 5 && b.agree * 2 >= b.ids.size).flatMap(b => [...b.ids]));
}

/** The job numbers, in capitals, of the open rows on the boards whose name starts with `board`, seen in the last 30 days (a row nobody confirmed for a month hides nothing). */
export function numbersOn(lake, board, { since = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10) } = {}) {
  return new Set(!lake ? [] : lake.prepare('SELECT key, board FROM postings WHERE closed_at IS NULL AND board >= ? AND board < ? AND last_seen >= ?').all(board, `${board}\uffff`, since).flatMap(r => { const n = r.key.slice(r.board.length + 1).toUpperCase(); return [n, n.replace(/-\d$/, '')]; }));   // Workday writes a second posting of one job as R00338693-1
}

/** A look at part of a board says nothing about how its own reader left it: only a board nobody has read yet takes this read as its state. */
export function keepOwnState(part, state, boards) {
  if (!part.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'board_reads'").get()) return;
  const del = part.prepare('DELETE FROM board_reads WHERE board = ?'); for (const b of boards) if (state.get(b)?.last_read_state) del.run(b);
}

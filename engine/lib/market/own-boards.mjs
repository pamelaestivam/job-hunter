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

/**
 * Jobs the lake already holds for the same employer on another board, for a system whose address carries no number the other board knows (SuccessFactors, a Phenom site before Taleo).
 * Same employer name, same title, same town, and never more copies than the other board has rows: the third opening of a seat the other board lists twice is kept.
 */
export function copiesElsewhere(lake, except, { since = new Date(Date.now() - 30 * 864e5).toISOString() } = {}) {   // a row nobody confirmed for a month hides nothing
  const boards = new Map();
  for (const r of lake.prepare("SELECT DISTINCT board, employer_name FROM postings WHERE closed_at IS NULL AND board IS NOT NULL AND board <> ? AND board NOT LIKE 'sharedlist:%'").iterate(except)) {
    const w = /^workday:([^|~]+)/.exec(r.board)?.[1]; for (const k of new Set([name(r.employer_name), w ? name(w) : ''])) if (k.length > 2) boards.has(k) ? boards.get(k).add(r.board) : boards.set(k, new Set([r.board]));
  }
  const rows = lake.prepare('SELECT title_norm t, location_raw l FROM postings WHERE board = ? AND closed_at IS NULL AND last_seen >= ?'); const held = new Map();
  return (names, title, places) => {
    for (const k of new Set(names.map(name))) for (const b of boards.get(k) ?? []) {
      if (!held.has(b)) { const m = new Map(); for (const r of rows.all(b, since)) m.has(r.t) ? m.get(r.t).push(r.l ?? '') : m.set(r.t, [r.l ?? '']); held.set(b, m); }
      const list = held.get(b).get(normTitle(title)); if (!list?.length) continue;
      const towns = places.map(p => name(p.split(',')[0])).filter(t => t.length > 2);
      const i = list.findIndex(l => towns.some(t => name(l).includes(t))); if (i >= 0) { list.splice(i, 1); return true; }
    }
    return false;
  };
}

/** A look at part of a board says nothing about how its own reader left it: only a board nobody has read yet takes this read as its state. */
export function keepOwnState(part, state, boards) {
  if (!part.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'board_reads'").get()) return;
  const del = part.prepare('DELETE FROM board_reads WHERE board = ?'); for (const b of boards) if (state.get(b)?.last_read_state) del.run(b);
}

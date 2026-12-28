/**
 * employer-add.mjs: the pure half of "add an employer to the shared sweep" (engine/employer.mjs), and the rule that lets a row a team member
 * added in the shared repository survive the owners' next rebuild of it (engine/release/sync-feed-workspace.mjs).
 *
 * Why a rule: the shared repository's employer files are GENERATED from the owners' registry, so a row typed straight into them is overwritten by
 * the next rebuild. A row is a "team row" when its id is in the shared repository's list and not in the generated one. It is carried, not lost,
 * unless the owners have since added the same employer (same id, or the same board under another id), and then the owners' row wins and the team
 * row is dropped with the reason printed. One definition of "the same board" (`boardKey`, lib/ats-fingerprint.mjs).
 */
import { boardKey, fingerprintAts } from './ats-fingerprint.mjs';

/** The hiring systems whose whole board comes back in one answer from a token alone: the ones a row can be written for without a person's hand. */
export const WHOLE_BOARD = Object.freeze(['greenhouse', 'lever', 'ashby', 'workable', 'smartrecruiters']);

/**
 * Is this address one a person may hand over: http or https, a real public host name, no password in it? A coach is given addresses by other people, so the
 * tool never reads (or stores) a local, private or numeric-internal one. Returns '' when fine, else the plain reason.
 */
export function addressProblem(address) {
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `https://${address}`); } catch { return 'That does not read as a web address.'; }
  if (!/^https?:$/.test(u.protocol)) return 'Only http or https addresses are read.';
  if (u.username || u.password) return 'An address with a name or password in it is not read.';
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  const privateV4 = v4 && (+v4[1] === 10 || +v4[1] === 127 || +v4[1] === 0 || (+v4[1] === 169 && +v4[2] === 254) || (+v4[1] === 172 && +v4[2] >= 16 && +v4[2] <= 31) || (+v4[1] === 192 && +v4[2] === 168) || +v4[1] >= 224);
  if (privateV4 || h.includes(':') || /^\d+$/.test(h) || h === 'localhost' || !h.includes('.') || /\.(?:local|localhost|internal|lan|home|corp|intranet)$/.test(h)) return 'That address is not a public employer site (it is local, private or a bare number), so it is not read.';
  return '';
}
/** What of a careers-page address is kept in the shared row: the site only, never a path, a query or a tracking tag (it may be the very posting someone is chasing). */
export const careersOrigin = address => { try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `https://${address}`).origin; } catch { return null; } };

export const slugId = name => String(name ?? '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

/** Every id and every board the three registry files already hold: { ids: Set, boards: Map(boardKey -> id) }. */
export function knownEmployers(...docs) {
  const ids = new Set(); const boards = new Map(); const byId = new Map();
  for (const doc of docs) for (const c of doc?.companies ?? []) { ids.add(c.id); if (!byId.has(c.id)) byId.set(c.id, c); const k = boardKey(c); if (k && !boards.has(k)) boards.set(k, c.id); }
  return { ids, boards, byId };
}

/** A board address or a careers-page address into { ats, token, ... } or null. A board link names its token; a careers page needs its text read (the caller fetches it once). */
export const fingerprintAddress = (url, html = '') => fingerprintAts(url) ?? (html ? fingerprintAts(html) : null);

/**
 * The row for one employer, in the neutral shape the shared sweep reads (no tier, track or note: those are each client's own).
 * Returns { row, problems }; a problem stops the add.
 */
export function proposeRow({ hit, name, id, careersUrl = null, known }) {
  const problems = [];
  if (!hit) return { row: null, problems: ['No hiring system could be read from that address. Open the employer\'s careers page, click any one job, and give the address of that job.'] };
  if (!WHOLE_BOARD.includes(hit.ats)) {
    return { row: null, problems: [`This employer's jobs sit on ${hit.ats}, which needs a hand-made row (a place filter or more settings). Do not guess one: ask the owners' session to add it, with the address you gave.`] };
  }
  const label = String(name ?? '').trim();
  if (!label) problems.push('Say the employer\'s name: --name "Acme".');
  const eid = id || slugId(label);
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(eid)) problems.push(`The short id "${eid}" must be 2 to 40 letters, digits or hyphens; give one with --id.`);
  const row = { id: eid, name: label, ats: hit.ats, token: hit.token, ...(careersUrl ? { careers_url: careersUrl } : {}) };
  if (known?.ids?.has(eid)) problems.push(`"${eid}" is already an employer in the sweep.`);
  const owner = known?.boards?.get(boardKey(row));
  if (owner) problems.push(`That board is already read as "${owner}"; a second row would show every job twice.`);
  return { row, problems };
}

/**
 * Only a row marked `team_added: true` is a team row (engine/employer.mjs writes the mark). A row that is neither the owners' nor marked is an employer the
 * owners REMOVED or renamed, and it is named in `dropped` rather than brought back.
 * Which team rows survive a rebuild. `generated` is the list the generator wrote (every id and board the owners hold), `shared` the
 * employer list as it sits in the shared repository, `others` the other two generated lists (extended, remote), whose ids and boards also count.
 * Returns { carry: rows to append, dropped: [{ id, why }], owned: ids the generated list holds }.
 */
export function carryTeamRows(generated, shared, ...others) {
  const known = knownEmployers(generated, ...others);
  const carry = []; const dropped = []; const seen = new Set();
  for (const c of shared?.companies ?? []) {
    const own = known.byId.get(c.id);
    if (own) {   // the owners hold this id: theirs wins. A team row whose id they took for a DIFFERENT board is named, not silently lost.
      if (c.team_added && boardKey(c) && boardKey(own) && boardKey(c) !== boardKey(own)) dropped.push({ id: c.id, why: `the owners now use the id "${c.id}" for a different employer (${own.name ?? own.id}); add yours again under another id` });
      continue;
    }
    if (c.team_added !== true) { dropped.push({ id: c.id, why: 'it is not in the owners\' list and was not added with the employer tool, so it reads as an employer the owners removed (to keep it, add it again with engine/employer.mjs)' }); continue; }
    const k = boardKey(c);
    const owner = k ? known.boards.get(k) : null;
    if (owner) { dropped.push({ id: c.id, why: `the owners now read this board as "${owner}"` }); continue; }
    if (seen.has(c.id)) { dropped.push({ id: c.id, why: 'listed twice' }); continue; }
    seen.add(c.id); carry.push(c);
  }
  return { carry, dropped };
}

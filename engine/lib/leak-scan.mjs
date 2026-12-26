/**
 * leak-scan.mjs: the one definition of "a string that must never leave this client's private repository".
 *
 * Used by the export of runner shells to the public runner repository (engine/export-runner-shells.mjs) and by the
 * toolkit packager (engine/package-toolkit.mjs). Everything comes from the client's own files, never from a list typed
 * for one client (review 2026-12-11: the scan used to protect only client 1):
 *
 *   - `private_terms` in youwork.json (strings the client names as private: an email user name, a postal code);
 *   - the private repository's full name and its short name;
 *   - every string of the contact, link, logistics and work-history sections of the client's answer bank (under
 *     dirs.kit), at any length from 3 characters, and every long sentence from the authorization, pay, EEO and
 *     education sections.
 *
 * A name part that is already in the PUBLIC runner repository's address is not protected there (it is public by
 * the address itself). Short terms (under 6 characters) match whole words only, so a 3-letter value cannot match
 * inside an ordinary word.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { KIT_FILES } from './paths.mjs';

function collectStrings(o, out = []) {
  if (typeof o === 'string') out.push(o);
  else if (Array.isArray(o)) o.forEach(v => collectStrings(v, out));
  else if (o && typeof o === 'object') Object.values(o).forEach(v => collectStrings(v, out));
  return out;
}

const SHORT = 6;
const GENERIC = new Set(['yes', 'no', 'n/a', 'none', 'null', 'true', 'false', 'other']);

/** The client's answer bank, read from its own kit folder; `{}` when it has none yet. */
export function readBank(root, layout) {
  if (!layout?.dirs?.kit) return {};
  const f = join(root, layout.dirs.kit, KIT_FILES.answerBank);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {};
}

/**
 * term (lowercase) -> the section it came from. `layout` is the parsed youwork.json; `publicAddress` is the text of a
 * public address the output will live under (for the runner export, the runner repository's owner), whose name parts
 * are not protected.
 */
const PLACE_KEYS = new Set(['city', 'state', 'state_full', 'country', 'county', 'location', 'location_line']);
function collectStringsNoPlaces(o, out = []) {
  if (typeof o === 'string') out.push(o);
  else if (Array.isArray(o)) o.forEach(v => collectStringsNoPlaces(v, out));
  else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) if (!PLACE_KEYS.has(k)) collectStringsNoPlaces(v, out);
  return out;
}

/**
 * `places: false` leaves out city, state, country and county values: a city is not a person, and the toolkit's own box
 * code names Bay Area cities. The runner export keeps them (it holds no place names of its own).
 */
export function leakTerms(bank, layout = {}, { publicAddress = '', places = true } = {}) {
  const strings = places ? collectStrings : collectStringsNoPlaces;
  const pub = String(publicAddress).toLowerCase().replace(/[^a-z0-9]/g, '');
  const isPublic = t => pub && t.replace(/[^a-z0-9]/g, '') && pub.includes(t.replace(/[^a-z0-9]/g, ''));
  const terms = new Map();
  // A date or a bare number is not a person (a start month such as 2018-12 matched an ordinary date in code).
  const put = (t, sec) => {
    t = String(t).trim().toLowerCase();
    const dateOrNumber = /^[\d\s./-]+$/.test(t) && !/^\d{5,}$/.test(t);   // a postal code or a phone number stays protected
    if (t.length >= 3 && !GENERIC.has(t) && !dateOrNumber && !isPublic(t) && !terms.has(t)) terms.set(t, sec);
  };
  for (const t of layout.private_terms ?? []) put(t, 'private term from youwork.json');
  const repo = layout.github?.private_repo;
  if (repo) { put(repo, 'private repository name'); put(repo.split('/').pop(), 'private repository name'); }
  for (const sec of ['identity', 'links', 'work_history']) for (const s of strings(bank?.[sec])) put(s, sec);
  // Logistics answers are short generic words ("Immediately", "Full-time"); only their long sentences say something of her.
  for (const sec of ['logistics', 'authorization', 'compensation', 'eeo', 'education']) for (const s of strings(bank?.[sec])) if (s.trim().length >= 20) put(s, sec);
  return terms;
}

// An employer from the pipeline matches as a whole word at any length: a company name can sit inside an ordinary word,
// which refused four shipped files on 2026-12-26. Everything else of 6 characters or more still matches anywhere.
const WHOLE_WORD = new Set(['an employer the client worked']);
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The sections (never the strings) whose protected values appear in the text. */
export function scanForLeaks(text, terms) {
  const hay = String(text).toLowerCase();
  return [...terms].filter(([t, sec]) => t.length >= SHORT && !WHOLE_WORD.has(sec) ? hay.includes(t) : new RegExp(`(^|[^a-z0-9])${esc(t)}($|[^a-z0-9])`).test(hay)).map(([, sec]) => sec);
}

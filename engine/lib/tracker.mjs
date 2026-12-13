/**
 * The shared job-tracker CSV, and the one rule that governs writing to it:
 * A GENERATED ROW NEVER OVERWRITES A HUMAN'S WORDS.
 *
 * `<client folder>/34-job-tracker.csv` is the spreadsheet the candidate and the coach share. Five of its
 * columns are authored by people rather than by this repo: Referral, the coach rating, the coach
 * notes, the candidate rating, the candidate notes. Everything else is emitted from `data/jobs.json`.
 *
 * Measured on 2026-08-29, before this file existed: the tracker held 31 rows, four of which
 * carried the coach's record of the concerns he raised on 2026-08-15 and then TOOK BACK on review.
 * That record is the evidence CLAUDE.md section 5b rests on, and section 5b is the rule that
 * stops those five roles being silently dropped from every future list. `shortlist.mjs --csv`
 * writes a fresh file, so pointing it at the tracker would have blanked all four notes and
 * deleted the eleven rows that run did not re-propose. Neither loss is reconstructible.
 *
 * Matching is on the requisition NUMBER, never the whole pick code. The letter is a band and it
 * moves: the tracker's own `A13` is today's `W13`, and `B75` is today's `E75`. Matching the code
 * would have appended a duplicate row for every requisition whose score crossed a threshold,
 * which is the same defect `shortlist.mjs` already fixed on its own pick resolution.
 */
import { LAYOUT } from './paths.mjs';

/** Columns a person owns. A non-empty value here always beats a generated one. */
/**
 * The people who rate rows in the tracker, coach first then candidate (youwork.json people), and their columns. Client 1's
 * columns are the same as before: "<coach> rating", "<coach> notes", "<candidate> rating", "<candidate> notes".
 */
const RATER_ROLES = ['coach', 'candidate'];
export const RATERS = Object.freeze(RATER_ROLES.flatMap(r => LAYOUT.people.filter(p => p.role === r)));
export const ratingCol = p => `${p.name} rating`;
export const notesCol = p => `${p.name} notes`;
export const HUMAN_COLS = ['Referral', ...RATERS.flatMap(p => [ratingCol(p), notesCol(p)])];

/** The requisition's identity. Only the number belongs to it; the letter is advice. */
export const trackerKey = (code) => String(code ?? '').match(/(\d+)\s*$/)?.[1] ?? null;

/**
 * Minimal RFC-4180 reader. The tracker is round-tripped through this on every merge, so it has
 * to survive the quoted commas, embedded newlines and doubled quotes that the `why` column is
 * full of.
 */
export function parseCsv(text) {
  const rows = [];
  let field = '', row = [], quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.length > 1 || (r[0] ?? '').trim());
}

/** Non-empty human-authored cells in a parsed sheet. The number the merge is checked against. */
export function countHumanCells(rows) {
  if (!rows.length) return 0;
  const header = rows[0];
  return rows.slice(1).reduce((n, r) => n + HUMAN_COLS.filter(
    (c) => header.indexOf(c) >= 0 && String(r[header.indexOf(c)] ?? '').trim()).length, 0);
}

/**
 * Merge freshly generated rows over the existing tracker.
 *
 * - a requisition in both: take the new judgement, then restore every human cell
 * - a requisition only in the new list: append it
 * - a requisition only in the tracker: KEEP it, in place. A role this run did not re-propose has
 *   not stopped existing, and she may have applied to it.
 *
 * Pure, so the guarantee can be proven without touching a file.
 */
export function mergeTracker(existingText, header, freshRows) {
  const existing = existingText ? parseCsv(existingText) : [];
  const oldHeader = existing[0] ?? header;
  const kept = new Map();
  for (const r of existing.slice(1)) {
    const k = trackerKey(r[0]);
    if (k) kept.set(k, r);
  }

  const out = [header];
  const seen = new Set();
  for (const fresh of freshRows) {
    const k = trackerKey(fresh[0]);
    seen.add(k);
    const prior = kept.get(k);
    if (!prior) { out.push(fresh); continue; }
    const merged = fresh.slice();
    for (const col of HUMAN_COLS) {
      const to = header.indexOf(col), from = oldHeader.indexOf(col);
      if (to < 0 || from < 0) continue;
      const was = prior[from];
      if (was && String(was).trim()) merged[to] = was;
    }
    out.push(merged);
  }
  // Rows this run did not re-propose are REALIGNED to the new header before being kept.
  //
  // Found in the adversarial pass: pushing them verbatim is correct only while the old and new
  // headers agree column for column. The moment a column is added or reordered, every kept row
  // shifts, which moves a human's note into a neighbouring field and leaves the before/after
  // counter unchanged, because the cell is still non-empty. That is the silent-corruption shape
  // this whole file exists to prevent, so it is fixed rather than assumed away.
  for (const [k, r] of kept) {
    if (seen.has(k)) continue;
    out.push(header.map((col) => {
      const from = oldHeader.indexOf(col);
      return from >= 0 ? (r[from] ?? '') : '';
    }));
  }
  return out;
}

/**
 * The office to print, which is the IN-BOX one whenever the row has one.
 *
 * A multi-location requisition lists its cities in the employer's order, and taking the first
 * one printed "Bellevue, WA" as the office for a Menlo Park role she can commute to, and
 * "Los Angeles, CA" for another. Both rows were correctly in box; the column beside them said
 * otherwise, which reads as "this job is not for me" and is the same class of error as a wrong
 * link: invisible until she acts on it.
 *
 * geo.matched already holds the in-box city names lib/geo.mjs recognised, so this is a lookup
 * rather than a second opinion. The remaining cities still matter, because she has to choose
 * the right one in the form, so they are named after it rather than dropped.
 */
export function officeOf(j) {
  const locations = (j.location || []).filter(Boolean);
  if (!locations.length) return '';
  const matched = (j.geo?.matched || []).map(m => String(m).toLowerCase());
  const inBoxFirst = matched.length
    ? locations.find(l => matched.some(m => String(l).toLowerCase().includes(m)))
    : null;
  const head = inBoxFirst ?? locations[0];
  const others = locations.length - 1;
  return others > 0 ? `${head} (+${others} other listed)` : head;
}

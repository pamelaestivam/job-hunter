/**
 * learned-answers.mjs: the ONE definition of the structured shape of `learned_answers` in engine/kit/answer-bank.json, and the one reader of the entries printed to Hark.
 * (engine/kit.mjs reads every entry through learnedEntries; hark-packet.mjs also finds the job-alerts string, and hark-dispositions.mjs checks that a question exists; none of them redefines the shape.)
 *
 * Why it exists (the candidate, 2026-10-31: Hark asks simple questions it should already have the answer to). The bank held 32 answers
 * approved on earlier applications and Hark was shown one of them, because the values were free text with notes and attributions
 * inside, which cannot be printed into a file where a table cell is typed. An entry is now EITHER
 *   - a legacy string: shown to sessions in KIT.md as before, never printed to Hark; or
 *   - a structured object, which the packet (sheet generation 6 and later) prints to Hark:
 *       { label?, enter, note, kind: 'value' | 'rule', scope: 'any' | { systems?: [...], employers?: [...] }, by, on }
 *     `label` is the generic wording Hark is shown for the question (the key often carries where it was first seen, which would mislead a Hark on another employer).
 *     `enter` is the exact text to type (null for a rule with nothing to type); `note` is addressed to Hark and never typed.
 * A role-specific paragraph (an essay answer written for one posting) stays a legacy string on purpose: it is an attested claim for
 * that role, and printing it for matching by meaning would let a QA-reviewer paragraph be typed on a marketing form.
 */
import { LAYOUT } from './paths.mjs';

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A structured entry (as opposed to a legacy string). */
export const isStructured = v => isObj(v);

/** The bank's real entries (the `$comment` key is documentation). */
export const learnedEntries = bank => Object.entries(bank.learned_answers ?? {}).filter(([k]) => !k.startsWith('$'));

/** Plain text for a session reading KIT.md or a debrief: a string as it is, a structured entry as its answer plus its note. */
export function learnedAsText(v) {
  if (!isStructured(v)) return String(v);
  const parts = [];
  if (v.enter) parts.push(v.enter);
  if (v.note) parts.push(v.note);
  return parts.join(' ') + (v.by ? ` (${v.by}${v.on ? ', ' + v.on : ''})` : '');
}

/** The employer prefix of an authorization key: `acme:1234567890` -> `acme`. */
export const employerOf = key => String(key ?? '').split(':')[0].toLowerCase();

/** Does an entry's scope cover this application? `system` is free text such as "greenhouse" or "Eightfold (Microsoft's careers site...)". */
export function inScope(entry, { employer, system }) {
  const s = entry.scope;
  if (s === 'any') return true;
  if (!isObj(s)) return false;
  const sys = String(system ?? '');
  // a whole word, so "lever" never matches "leverage"
  if ((s.systems ?? []).some(x => sys && new RegExp(`\\b${String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(sys))) return true;
  if ((s.employers ?? []).some(x => employer && String(x).toLowerCase() === String(employer).toLowerCase())) return true;
  return false;
}

/** Structured entries Hark is shown for this application, in bank order. */
export function printableLearned(bank, ctx) {
  return learnedEntries(bank).filter(([, v]) => isStructured(v) && inScope(v, ctx)).map(([key, v]) => ({ question: v.label ?? key, key, ...v }));
}

const DASH = new RegExp(String.fromCharCode(0x2014));
// An attribution in parentheses names a person on the team (youwork.json people) or Hark.
const escRe = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ATTRIBUTION = new RegExp(String.raw`\((?:${[...LAYOUT.people.map(p => p.name), 'Hark'].map(escRe).join('|')})\b`);

/**
 * Why the bank's learned answers may not be printed, or []. A structured entry must keep what is typed apart from what is said to Hark;
 * an `enter` that carries a parenthesised attribution or a note would be typed into an employer's form.
 */
export function learnedProblems(bank) {
  const out = [];
  for (const [q, v] of learnedEntries(bank)) {
    if (!isStructured(v)) continue;
    const at = `learned_answers["${q.slice(0, 60)}"]`;
    if (v.kind !== 'value' && v.kind !== 'rule') out.push(`${at}: kind must be "value" or "rule"`);
    const sc = v.scope;
    const okScope = sc === 'any' || (isObj(sc) && ((sc.systems ?? []).length + (sc.employers ?? []).length) > 0
      && [...(sc.systems ?? []), ...(sc.employers ?? [])].every(x => typeof x === 'string' && x));
    if (!okScope) out.push(`${at}: scope must be "any" or { systems?, employers? } naming at least one`);
    if (!v.by || !/^\d{4}-\d{2}-\d{2}$/.test(String(v.on ?? ''))) out.push(`${at}: by and on (YYYY-MM-DD) record who approved it and when`);
    if (v.kind === 'value' && !(typeof v.enter === 'string' && v.enter.trim())) out.push(`${at}: a value entry needs the exact text in enter`);
    if (v.kind === 'rule' && v.enter) out.push(`${at}: a rule has nothing to type; put the instruction in note`);
    if (v.kind === 'rule' && !(typeof v.note === 'string' && v.note.trim())) out.push(`${at}: a rule needs its instruction in note`);
    if (/[\n`]/.test(q)) out.push(`${at}: the question key must be one line with no backtick`);
    for (const f of ['label', 'enter', 'note']) {
      if (v[f] != null && typeof v[f] !== 'string') out.push(`${at}: ${f} must be text`);
      if (v[f] != null && /[\n`]/.test(String(v[f]))) out.push(`${at}: ${f} must be one line with no backtick (a fence could open a typed block)`);
      if (DASH.test(String(v[f] ?? ''))) out.push(`${at}: ${f} contains an em dash`);
    }
    if (v.label != null && (ATTRIBUTION.test(v.label) || /NOTE TO HARK/i.test(v.label) || /\n/.test(v.label) || /\b20\d\d-\d\d-\d\d\b/.test(v.label))) out.push(`${at}: label must be the generic question wording, with no approver or date`);
    if (v.enter && v.enter.includes('|')) out.push(`${at}: enter must not contain a vertical bar (a table cell would show it escaped and Hark could type the backslash)`);
    if (v.enter && (ATTRIBUTION.test(v.enter) || /NOTE TO HARK/i.test(v.enter))) out.push(`${at}: enter must be only the text to type, no attribution, note or line break`);
  }
  return out;
}

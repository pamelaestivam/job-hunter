/**
 * language-seat.mjs, the ONE definition of "this requisition REQUIRES a language the client speaks".
 *
 * WHY. A seat that requires a language is open to a speaker of it whatever its function, and vocabulary is the wrong tool to find
 * it: the name of a country appears in pay-range footers, privacy reports and "we are expanding into ...", none of which is a seat
 * for a speaker, and "<language> is a plus" is a preference, not a requirement. What makes a language seat is a STATED LANGUAGE
 * REQUIREMENT, which is a property of the requisition. So a language-gated track (`requires_language` in the profile) is gated on
 * this detector, not on keywords. It is the mirror of a disqualifier that drops a seat requiring a language the client lacks.
 *
 * WHICH LANGUAGES ARE THE CLIENT'S (owners, 2026-12-13: "other client may have different language"). The engine names no
 * language. Each language a client's tracks may require is a spec in the client profile's `languages` object (shape below); the
 * requirement and preference cues here are about how a posting written in English states ANY requirement, so they stay here.
 *
 * WHAT COUNTS:
 *   - the TITLE names the language: where = 'title';
 *   - the BODY states it as a requirement: a sentence that names it AND carries a requirement cue (fluency, proficiency, native,
 *     bilingual, must, required, speak, CEFR C1/C2, "work is done in"), whose own clause carries no preference cue: where = 'body';
 *   - ALTERNATIVE: "<another language> or <this one>" is a requirement the client meets with this language: kind = 'alternative';
 *   - NEVER: a country name alone, and any mention whose own clause says it is a plus or preferred.
 * VARIANT: what the text right beside a mention names, from the spec's `variants`; 'both' when several, 'unspecified' when none.
 * The first client's sentences are pinned in engine/test/suites/portuguese-track.mjs; a made-up second language in
 * engine/test/suites/client-languages.mjs.
 *
 * Shared by the scorer (lib/score.mjs), the /top20 table builder (lib/top20-tables.mjs) and the kit brief (engine/kit.mjs).
 * Pure apart from one read: when a caller passes no profile, the current client's profile file is read once per path.
 */

import { existsSync, readFileSync } from 'node:fs';
import { profilePath } from './paths.mjs';

/** Wording that makes the mention a requirement of the seat (plus "in <the language>", added per language). */
const REQUIREMENT_CUE_SRC = String.raw`fluen\w*|proficien\w*|native|mother tongue|bilingual|multilingual|speak\w*|spoken|written|verbal|required|requires?|must|cefr|c1|c2|professional working|work(?:ing)? (?:is|will be) (?:done|conducted)|language pair|fluent`;

/**
 * Wording that makes the mention optional. Matched against the CLAUSE the mention sits in (the text
 * between the nearest commas, semicolons or sentence ends), never the whole sentence, so
 * "Must have professional working proficiency in Portuguese, Spanish also preferred" keeps its
 * Portuguese requirement while "Proficiency in an additional language such as Spanish or Portuguese
 * is a plus" loses it. Same words the profile's required-language-gated rule uses, plus the few a
 * language line adds.
 */
const PREFERENCE_CUE = /\b(?:a plus|plus\b|preferred|preferably|prefer\b|nice to have|nice-to-have|bonus|desirable|an asset|advantage|is helpful|helpful|ideally|welcome|would be great|not required|not necessary|optional)\b/i;

const clip = (s, n = 170) => { const t = String(s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/**
 * One language spec from a client profile, compiled. Shape (profile `languages.<id>`):
 *   name               the language as a word in prose ("Portuguese")
 *   words              regex source for a mention of it (matched as a whole word, case-insensitive)
 *   stem               optional regex source for the "X or <language>" alternative test; defaults to `words`
 *   alternatives       regex sources of the other languages that may stand beside it ("Spanish or Portuguese")
 *   variants           [{ id, near, label }]: a variant named within 28 characters of a mention
 *   both_label, unspecified_label   labels when several variants, or none, are named
 */
const compiled = new Map();
function compile(id, spec) {
  if (!spec || typeof spec.words !== 'string' || !spec.words) throw new Error(`language ${id}: the profile's languages.${id} needs a "words" pattern`);
  const key = `${id}\u0000${JSON.stringify(spec)}`;
  if (compiled.has(key)) return compiled.get(key);
  const other = `(?:${(spec.alternatives ?? []).join('|') || '(?!)'})`;
  const stem = `(?:${spec.stem ?? spec.words})`;
  const c = {
    id, spec,
    word: new RegExp(`(?<![a-z])(?:${spec.words})(?![a-z])`, 'gi'),
    requirement: new RegExp(`\\b(?:${REQUIREMENT_CUE_SRC}|in (?:${spec.words}))\\b`, 'i'),
    alternative: new RegExp(`${other}\\s*(?:,\\s*)?(?:or|and\\s*/\\s*or|/)\\s*${stem}|${stem}\\w*\\s*(?:,\\s*)?(?:or|and\\s*/\\s*or|/)\\s*${other}`, 'i'),
    variants: (spec.variants ?? []).map(v => ({ id: v.id, near: new RegExp(v.near, 'i'), label: v.label })),
  };
  compiled.set(key, c);
  return c;
}

/** Variant from the text right around one mention: a variant id, 'both', or null. */
function variantNear(c, text, index, length) {
  const near = text.slice(Math.max(0, index - 28), index + length + 28).toLowerCase();
  const hit = c.variants.filter(v => v.near.test(near)).map(v => v.id);
  return hit.length > 1 ? 'both' : hit[0] ?? null;
}

const mergeVariant = (a, b) => (!a ? b : !b ? a : a === b ? a : 'both');

/** Sentence-and-clause view of one mention: the sentence it sits in and the comma clause inside it. */
function around(text, index, length) {
  const seps = ['\n', '•', '. ', '; ', '! ', '? '];
  let s = -1;
  for (const m of seps) s = Math.max(s, text.lastIndexOf(m, index));
  s = s < 0 ? Math.max(0, index - 240) : s + 1;
  let e = text.length;
  for (const m of seps) { const i = text.indexOf(m, index + length); if (i >= 0 && i < e) e = i; }
  if (e - s > 480) e = Math.min(e, index + length + 240);
  const sentence = text.slice(s, e);
  const at = index - s;
  let cs = sentence.lastIndexOf(',', at);
  cs = cs < 0 ? 0 : cs + 1;
  let ce = sentence.indexOf(',', at + length);
  if (ce < 0) ce = sentence.length;
  return { sentence, clause: sentence.slice(cs, ce) };
}

/**
 * Does this posting REQUIRE the language `spec` describes?
 *
 * @returns {{required: boolean, where: 'title'|'body'|null, kind: 'required'|'alternative'|null,
 *            variant: string|null, quote: string|null, mentioned: boolean, preference_only: boolean}}
 */
export function languageSeat(id, spec, title, body) {
  const c = compile(id, spec);
  const t = String(title ?? '');
  const b = String(body ?? '');
  const none = { required: false, where: null, kind: null, variant: null, quote: null, mentioned: false, preference_only: false };

  // 1. The title names the language: the seat is for speakers of it.
  c.word.lastIndex = 0;
  const tm = c.word.exec(t);
  if (tm) {
    let variant = variantNear(c, t, tm.index, tm[0].length);
    // A title that names only the language and a body that names a variant beside it refines it.
    const bodyVariant = scanVariant(c, b);
    variant = variant ?? bodyVariant ?? 'unspecified';
    return { required: true, where: 'title', kind: 'required', variant, quote: clip(t), mentioned: true, preference_only: false };
  }

  // 2. The body states it as a requirement.
  let mentioned = false;
  let sawPreference = false;
  let best = null;
  let variant = null;
  c.word.lastIndex = 0;
  let m;
  while ((m = c.word.exec(b)) !== null) {
    mentioned = true;
    const { sentence, clause } = around(b, m.index, m[0].length);
    variant = mergeVariant(variant, variantNear(c, b, m.index, m[0].length));
    if (PREFERENCE_CUE.test(clause)) { sawPreference = true; continue; }
    if (!c.requirement.test(sentence)) continue;
    const alt = c.alternative.test(sentence);
    const cand = { kind: alt ? 'alternative' : 'required', quote: clip(sentence) };
    // A plain requirement outranks an alternative found elsewhere in the same posting.
    if (!best || (best.kind === 'alternative' && cand.kind === 'required')) best = cand;
  }
  if (best) {
    return { required: true, where: 'body', kind: best.kind, variant: variant ?? 'unspecified', quote: best.quote, mentioned: true, preference_only: false };
  }
  return { ...none, mentioned, preference_only: mentioned && sawPreference };
}

/** The variant any mention in `text` names beside the language, or null. */
function scanVariant(c, text) {
  let v = null;
  c.word.lastIndex = 0;
  let m;
  while ((m = c.word.exec(text)) !== null) v = mergeVariant(v, variantNear(c, text, m.index, m[0].length));
  return v;
}

/** The current client's language specs, read once per profile path when a caller passes no profile. */
const byPath = new Map();
export function clientLanguages(profile = null) {
  if (profile) return profile.languages ?? {};
  const p = profilePath();
  if (!byPath.has(p)) byPath.set(p, existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')).languages ?? {}) : {});
  return byPath.get(p);
}

/**
 * The language ids whose requirement this posting states, for every language-gated track in the profile.
 * Used by the sweep's title gate (scout.mjs stage 2): a seat that states a language requirement in the body it
 * already holds is admitted past a title no track's vocabulary recognises. Free: it reads text already in memory.
 */
export function languageAdmits(profile, title, body) {
  const ids = [...new Set((profile?.tracks ?? []).map(t => t.requires_language).filter(Boolean))];
  return ids.filter(id => languageSeatFor(id, title, body, profile)?.required);
}

/** Run the detector for the language a track names, from the client's spec. A track naming a language the profile does not describe is an error. */
export function languageSeatFor(languageId, title, body, profile = null) {
  if (!languageId) return null;
  const spec = clientLanguages(profile)[languageId];
  if (!spec) throw new Error(`a track requires the language "${languageId}" but the profile's "languages" object does not describe it`);
  return languageSeat(languageId, spec, title, body);
}

/**
 * The variant label the reader prints. Plain words, no internal label. With no language id, the client's only language is meant.
 */
export function variantLabel(v, languageId = null, profile = null) {
  const langs = clientLanguages(profile);
  const id = languageId ?? (Object.keys(langs).filter(k => !k.startsWith('$')).length === 1 ? Object.keys(langs).find(k => !k.startsWith('$')) : null);
  const spec = id ? langs[id] : null;
  if (!spec) return languageId ?? 'the language';
  const hit = (spec.variants ?? []).find(x => x.id === v);
  return hit ? hit.label : v === 'both' ? spec.both_label ?? spec.name : spec.unspecified_label ?? spec.name;
}

/** The language's name as a word in prose ("Portuguese"), from the client's spec. */
export function languageName(languageId, profile = null) {
  return clientLanguages(profile)[languageId]?.name ?? languageId;
}

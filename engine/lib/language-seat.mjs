/**
 * language-seat.mjs, the ONE definition of "this requisition REQUIRES a language she speaks".
 *
 * WHY THIS FILE EXISTS. The candidate, 2026-11-03: "create a track called Portuguese which would get
 * position which requires fluency in Brazilian Portuguese or Portuguese language in general."
 * A track in this repository is normally a bag of title and body vocabulary, and vocabulary is
 * the wrong tool here: the word "Brazil" appears in a pay-range footer, a privacy-report link and
 * "we are expanding into Brazil", none of which is a seat for a Portuguese speaker, and
 * "Portuguese is a plus" is a preference, not a requirement. What makes a seat a Portuguese seat
 * is a STATED LANGUAGE REQUIREMENT, which is a property of the requisition (the same class as
 * `required-language-gated` and `chinese-language-gated` in the profile, seen from the other
 * side: those drop a seat that requires a language she lacks, this one names a seat that requires
 * a language she has). So the track is gated on this detector, not on keywords.
 *
 * Pure. No I/O, no clock. Shared by the scorer (lib/score.mjs, the track gate), the /top20 table
 * builder (lib/top20-tables.mjs, which also runs it live over a stored description so a corpus
 * scored before the track existed still fills the table) and the kit brief (engine/kit.mjs).
 *
 * WHAT COUNTS. Measured on the 2026-11-02/03 corpora (data/, data/extended, data/remote) before it
 * was written; the sentences it fires and does not fire on are pinned in
 * engine/test/suites/portuguese-track.mjs.
 *   - TITLE names the language ("Rapid Response Analyst (Bilingual Portuguese)", "AI Tutor,
 *     Portuguese", "Portuguese (Portugal) Language Analyst", "Product Manager, Agent Development
 *     (Brazilian Portuguese speaking)"). A title that says Portuguese is a seat for Portuguese
 *     speakers; where = 'title'.
 *   - BODY states it as a requirement: a sentence that names Portuguese AND carries a requirement
 *     cue (fluency, proficiency, native, bilingual, must, required, speak, CEFR C1/C2, "work is
 *     done in") and whose Portuguese clause carries no preference cue ("a plus", "preferred",
 *     "nice to have", "an advantage", "ideally"...). where = 'body'.
 *   - ALTERNATIVE: "Spanish or Portuguese", "Spanish and/or Portuguese" is a requirement she can
 *     meet with Portuguese, but the seat is not specifically a Portuguese seat. kind =
 *     'alternative'. It still joins the track (her native language is what qualifies her) and
 *     scores lower.
 *   - NEVER: the word "Brazil" or "Brazilian" alone (market, location, pay table, privacy report),
 *     and any mention whose own clause says it is a plus or preferred.
 *
 * VARIANT. Her Portuguese is Brazilian (born and raised in Campinas, 01-experience-graph.md). A
 * seat can say "Brazil", "Portugal" or nothing. `variant` is what the language mention itself
 * says, adjacent to it: 'brazil', 'portugal', 'both' or 'unspecified'. A 'portugal' seat that asks
 * for NATIVE European Portuguese is a variant stretch for her, and the reader names it on the row;
 * the detector does not drop it (her ruling 2026-11-03: "Brazilian Portuguese or Portuguese
 * language in general").
 */

/** The language mention itself. `português` / `portugues` / `pt-br` / `ptbr` / `pt_br` count. */
const PT_WORD = /(?<![a-z])(?:portugu[eê]s(?:e|a)?|portuguese|pt[-_ ]?br|pt[-_ ]?pt)(?![a-z])/gi;

/** Wording that makes the mention a requirement of the seat. */
const REQUIREMENT_CUE = /\b(?:fluen\w*|proficien\w*|native|mother tongue|bilingual|multilingual|speak\w*|spoken|written|verbal|required|requires?|must|cefr|c1|c2|professional working|work(?:ing)? (?:is|will be) (?:done|conducted)|language pair|in portuguese|fluent)\b/i;

/**
 * Wording that makes the mention optional. Matched against the CLAUSE the mention sits in (the text
 * between the nearest commas, semicolons or sentence ends), never the whole sentence, so
 * "Must have professional working proficiency in Portuguese, Spanish also preferred" keeps its
 * Portuguese requirement while "Proficiency in an additional language such as Spanish or Portuguese
 * is a plus" loses it. Same words the profile's required-language-gated rule uses, plus the few a
 * language line adds.
 */
const PREFERENCE_CUE = /\b(?:a plus|plus\b|preferred|preferably|prefer\b|nice to have|nice-to-have|bonus|desirable|an asset|advantage|is helpful|helpful|ideally|welcome|would be great|not required|not necessary|optional)\b/i;

/** "Spanish or Portuguese", "Portuguese and/or French": the requirement is satisfied by either language. */
const OTHER_LANG = '(?:spanish|french|english|italian|german|espa[nñ]ol|fran[cç]ais)';
const ALTERNATIVE = new RegExp(
  `${OTHER_LANG}\\s*(?:,\\s*)?(?:or|and\\s*/\\s*or|/)\\s*portugu|portugu\\w*\\s*(?:,\\s*)?(?:or|and\\s*/\\s*or|/)\\s*${OTHER_LANG}`, 'i');

const clip = (s, n = 170) => { const t = String(s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** Variant from the text right around one mention: 'brazil', 'portugal' or null. */
function variantNear(text, index, length) {
  const near = text.slice(Math.max(0, index - 28), index + length + 28).toLowerCase();
  const br = /brazil|brasil|pt[-_ ]?br/.test(near);
  const pt = /portugal|european|pt[-_ ]?pt/.test(near);
  if (br && pt) return 'both';
  if (br) return 'brazil';
  if (pt) return 'portugal';
  return null;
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
 * Does this posting REQUIRE Portuguese?
 *
 * @param {string} title
 * @param {string} body
 * @returns {{required: boolean, where: 'title'|'body'|null, kind: 'required'|'alternative'|null,
 *            variant: 'brazil'|'portugal'|'both'|'unspecified'|null, quote: string|null,
 *            mentioned: boolean, preference_only: boolean}}
 */
export function portugueseSeat(title, body) {
  const t = String(title ?? '');
  const b = String(body ?? '');
  const none = { required: false, where: null, kind: null, variant: null, quote: null, mentioned: false, preference_only: false };

  // 1. The title names the language: the seat is for Portuguese speakers.
  PT_WORD.lastIndex = 0;
  const tm = PT_WORD.exec(t);
  if (tm) {
    let variant = variantNear(t, tm.index, tm[0].length);
    // A title that says only "Portuguese" and a body that says "(Brazil)" / "(Portugal)" next to the language refines it.
    const bodyVariant = scanVariant(b);
    variant = variant ?? bodyVariant ?? 'unspecified';
    return { required: true, where: 'title', kind: 'required', variant, quote: clip(t), mentioned: true, preference_only: false };
  }

  // 2. The body states it as a requirement.
  let mentioned = false;
  let sawPreference = false;
  let best = null;
  let variant = null;
  PT_WORD.lastIndex = 0;
  let m;
  while ((m = PT_WORD.exec(b)) !== null) {
    mentioned = true;
    const { sentence, clause } = around(b, m.index, m[0].length);
    variant = mergeVariant(variant, variantNear(b, m.index, m[0].length));
    if (PREFERENCE_CUE.test(clause)) { sawPreference = true; continue; }
    if (!REQUIREMENT_CUE.test(sentence)) continue;
    const alt = ALTERNATIVE.test(sentence);
    const cand = { kind: alt ? 'alternative' : 'required', quote: clip(sentence) };
    // A plain requirement outranks an alternative found elsewhere in the same posting.
    if (!best || (best.kind === 'alternative' && cand.kind === 'required')) best = cand;
  }
  if (best) {
    return { required: true, where: 'body', kind: best.kind, variant: variant ?? 'unspecified', quote: best.quote, mentioned: true, preference_only: false };
  }
  return { ...none, mentioned, preference_only: mentioned && sawPreference };
}

/** The variant any Portuguese mention in `text` names beside the language, or null. */
function scanVariant(text) {
  let v = null;
  PT_WORD.lastIndex = 0;
  let m;
  while ((m = PT_WORD.exec(text)) !== null) v = mergeVariant(v, variantNear(text, m.index, m[0].length));
  return v;
}

/**
 * Every language requirement the engine tracks, keyed by track `requires_language` id. One entry
 * today; a second language track is one detector away and nothing else here changes.
 */
export const LANGUAGE_DETECTORS = { portuguese: portugueseSeat };

/**
 * The language ids whose requirement this posting states, for every language-gated track in the profile.
 * Used by the sweep's title gate (scout.mjs stage 2): a seat that states a language requirement in the body it
 * already holds is admitted past a title no track's vocabulary recognises. Free: it reads text already in memory.
 */
export function languageAdmits(profile, title, body) {
  const ids = [...new Set((profile?.tracks ?? []).map(t => t.requires_language).filter(Boolean))];
  return ids.filter(id => languageSeatFor(id, title, body)?.required);
}

/** Run the detector a track names, or null when the track has none. */
export function languageSeatFor(languageId, title, body) {
  const fn = LANGUAGE_DETECTORS[languageId];
  return fn ? fn(title, body) : null;
}

/**
 * The variant label the reader prints. Plain words, no internal label.
 */
export function variantLabel(v) {
  return v === 'brazil' ? 'Brazilian Portuguese'
    : v === 'portugal' ? 'Portuguese (Portugal)'
    : v === 'both' ? 'Portuguese (Brazil and Portugal both named)'
    : 'Portuguese (variant not stated)';
}

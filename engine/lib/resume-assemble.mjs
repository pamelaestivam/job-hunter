/**
 * resume-assemble.mjs: the content of record plus one judgment overlay, into a resume.
 *
 * Pure. No I/O, no clock, no randomness: `(source, bank, tailor, variant) -> {ops, plainText}`.
 * That is what lets the whole thing run in a Claude session with no network and no Python, which
 * is the half of `docs/15` that was always buildable and never built.
 *
 * ## The seam
 *
 * **Code assembles. The writer judges. The renderer draws.**
 *
 *   this file          block selection and order, bullet budgets, track purity, evidence
 *                      checks, the standing sections, the plain text, the canonical dump
 *   tailor.json        the application-writer agent's judgment, and nothing else
 *   render-resume.py   geometry, and nothing else
 *
 * Everything below the fold is a CHOICE AMONG PRE-AUTHORED VARIANTS rather than free prose, and
 * that is deliberate. `attest.mjs` catches a fabricated fact; nothing catches a true fact framed
 * at the wrong altitude, which is the failure the `21` guardrails exist to prevent ("never eval
 * architect", no instrument-design claim). Pre-authored text is human-attested once and cannot
 * drift afterwards. The summary is the single place free prose earns its risk, and it is four
 * lines, so it gets read every time.
 *
 * ## The invariants, and why they throw rather than warn
 *
 * Each of these is a rule that has lived as a sentence repeated in three files, where it has to
 * be remembered to be obeyed:
 *
 *   1. **Track purity.** A bullet whose `tracks` excludes the target variant cannot be emitted,
 *      and `bullet_promote` cannot override it. "Never a blended resume" (CLAUDE.md §3 item 6)
 *      becomes a property of the code rather than a paragraph.
 *   2. **Evidence exists.** Every emitted bullet names a key in `answer-bank.evidence_bank`, and
 *      assembly fails if the key is not there. Provenance as a build-time check.
 *   3. **Budgets hold.** A block cannot emit more bullets than its `bullets_max`. Two pages is a
 *      hard gate (protocol item 16) and the cheapest place to enforce it is before rendering.
 *   4. **An exception needs a justification.** A headline inversion applies
 *      only when the overlay names it AND says why. An exception that can be taken silently is
 *      not an exception, it is a second default.
 *
 * A warning would be worse than useless here: the artifact still gets built, still looks right,
 * and still goes to an employer.
 */

import { openProposal } from './proposals.mjs';

/** Colour names the renderer maps. Kept as names so the source never encodes RGB. */
export const COLORS = ['navy', 'grey', 'darkgrey'];

export class AssemblyError extends Error {
  constructor(message, detail = {}) {
    super(message);
    this.name = 'AssemblyError';
    this.detail = detail;
  }
}

const get = (obj, path) => String(path).split('.').reduce((o, k) => (o == null ? o : o[k]), obj);

/** `https://www.linkedin.com/in/someone` reads as `linkedin.com/in/someone`. */
function urlDisplay(v) {
  return String(v ?? '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
}

function contactLine(header, bank) {
  return header.contact.map(f => {
    const raw = get(bank, f.bank);
    if (raw == null || raw === '') {
      throw new AssemblyError(
        `the resume header wants "${f.bank}" and the answer bank does not have it`,
        { field: f.bank });
    }
    return f.transform === 'url_display' ? urlDisplay(raw) : String(raw);
  }).join(header.contact_separator ?? ' · ');
}

/** `[text, bold]` pairs, or `{text, bold, italic}` objects, into run objects. */
function toRuns(parts, base = {}) {
  return (parts ?? []).map(p => {
    if (Array.isArray(p)) return { text: String(p[0]), bold: !!p[1], italic: false, ...base };
    return { text: String(p.text), bold: !!p.bold, italic: !!p.italic, ...base, ...(p.size ? { size: p.size } : {}) };
  });
}

/* ─────────────────────────────────────────────────────────────── selection */

/**
 * Which bullets this block contributes, in order.
 *
 * `bullet_promote` raises the budget so a lower-ranked bullet can be reached; it cannot reach
 * one that belongs to another track, and it cannot exceed `bullets_max`. Those two limits are
 * the difference between a writer tailoring emphasis and a writer quietly rewriting the resume.
 */
export function selectBullets(block, variant, tailor, bank) {
  const rules = block.tracks?.[variant];
  if (!rules?.include) return [];

  const promote = new Set(tailor.bullet_promote ?? []);
  const drop = new Set(tailor.bullet_drop ?? []);

  const eligible = block.bullets.filter(b => {
    if (drop.has(b.id)) return false;
    // INVARIANT 1. Checked here rather than at emit time so a promoted off-track bullet fails
    // loudly instead of silently not appearing, which would look like the promotion was honoured.
    if (!b.tracks.includes(variant)) {
      if (promote.has(b.id)) {
        throw new AssemblyError(
          `tailor.json promotes bullet "${b.id}", which is not tagged for the "${variant}" track. `
          + 'One track per application: never a blended resume.',
          { bullet: b.id, variant, tracks: b.tracks });
      }
      return false;
    }
    return true;
  });

  // An explicit order from the overlay beats rank. This is what lets a tailoring say "lead with
  // ad relevance here, because the reader is an ads team" without the source's default order
  // being wrong for everyone else. It selects among bullets that already passed the track check
  // above, so it can reorder emphasis and can never smuggle in another track's material.
  const explicit = tailor.bullet_order?.[block.id];
  if (explicit) {
    const known = new Set(eligible.map(b => b.id));
    const unknown = explicit.filter(id => !known.has(id));
    if (unknown.length) {
      throw new AssemblyError(
        `tailor.json orders bullets ${unknown.map(x => `"${x}"`).join(', ')} for block "${block.id}", `
        + 'which are not eligible bullets on this track (wrong track, dropped, or misspelled)',
        { block: block.id, unknown, eligible: [...known] });
    }
  }

  const ranked = explicit
    ? explicit.map(id => eligible.find(b => b.id === id))
    : [...eligible].sort((a, b) => {
      const pa = promote.has(a.id) ? 0 : 1;
      const pb = promote.has(b.id) ? 0 : 1;
      return pa - pb || a.rank - b.rank;
    });

  const max = rules.bullets_max ?? rules.bullets_default;
  // An explicit order is itself a statement of how many, so it sets the budget up to the max. A
  // promotion widens to the max as well. Otherwise the default holds.
  const wanted = explicit ? explicit.length
    : promote.size ? max
      : rules.bullets_default;
  const chosen = ranked.slice(0, Math.min(wanted, max));

  // INVARIANT 3.
  if (chosen.length > (rules.bullets_max ?? Infinity)) {
    throw new AssemblyError(
      `block "${block.id}" would emit ${chosen.length} bullets against a max of ${rules.bullets_max}`,
      { block: block.id });
  }

  // INVARIANT 2.
  for (const b of chosen) {
    if (!b.evidence || !(b.evidence in (bank.evidence_bank ?? {}))) {
      throw new AssemblyError(
        `bullet "${b.id}" claims evidence key "${b.evidence}", which is not in answer-bank evidence_bank`,
        { bullet: b.id, evidence: b.evidence });
    }
    const open = openProposal(b.variants) ?? openProposal(bank.evidence_bank[b.evidence]);
    if (open) throw new AssemblyError(`bullet "${b.id}" is still a proposal ("${open}"): nobody has confirmed the wording or the number`, { bullet: b.id });
  }

  return chosen;
}

/** The four `wording_freedom` levels, in order from least to most permissive. */
export const WORDING_FREEDOM_LEVELS = ['none', 'limited', 'moderate', 'full'];
/** The knob's default when `tailor.wording_freedom` is not set. Leave this alone. */
export const WORDING_FREEDOM_DEFAULT = 'limited';

/**
 * `tailor.wording_freedom`, validated. One knob for the whole application, not one per bullet:
 * the writer picks a stance for this kit, not a different rule per line.
 */
function wordingFreedom(tailor) {
  const level = tailor.wording_freedom ?? WORDING_FREEDOM_DEFAULT;
  if (!WORDING_FREEDOM_LEVELS.includes(level)) {
    throw new AssemblyError(
      `tailor.json sets wording_freedom to "${level}", which is not one of ${WORDING_FREEDOM_LEVELS.join(', ')}`,
      { wording_freedom: level, known: WORDING_FREEDOM_LEVELS });
  }
  return level;
}

/**
 * The pre-authored variant this overlay chose, or a wording rewrite of it.
 *
 * A NAMED variant that does not exist is an error, never a quiet fall back to the default. The
 * first version fell back, and that is the failure shape this repo keeps paying for: the writer
 * asks for the ads-first phrasing, does not get it, nothing says so, and the resume that reaches
 * the employer is the untailored one wearing the tailored one's name. A typo in an overlay must
 * cost a build, not a call.
 *
 * `bullet_rewrite` (added 2026-09-11, closing OPEN-QUESTIONS.md Q12(a)): The coach, asked whether
 * the writer may free-write bullets or only select among pre-authored variants: "I think it can
 * have some freedom to modify or improve the bullets wording." Made a KNOB 2026-09-11, same day,
 * after the coach asked for one directly: "let's make it a knob, with no freedom, limited,
 * moderate, fully free. Leave limited default." `tailor.wording_freedom` sets the stance for the
 * whole application; `WORDING_FREEDOM_DEFAULT` ('limited') is what applies when it is unset, so
 * every kit built before this knob existed keeps behaving exactly as it did.
 *
 * What each level actually changes, and why the boundary sits where it does:
 *   - **none**: `bullet_rewrite` is refused outright. Only `bullet_variants` selection among
 *     pre-authored text, which was always allowed and is the module header's own baseline.
 *   - **limited** (default): a rewrite may reword ONE bullet, anchored to that bullet's own
 *     single evidence key (unchanged from before this was a knob).
 *   - **moderate**: a rewrite may additionally cite evidence keys named in
 *     `tailor.bullet_rewrite_evidence[bulletId]`, but ONLY keys already used by some OTHER
 *     bullet in the SAME block (same employer, same job entry): genuine synthesis of her own
 *     already-attested content for one employer, never a reach into a different job or a key no
 *     bullet anywhere actually uses.
 *   - **full**: a rewrite may draw on any evidence, or none, with no per-block scoping at all,
 *     the same latitude the summary paragraph already has.
 *
 * At every level except `none`, `attest.mjs` catches a fabricated FACT in the rewritten text
 * exactly as it does for pre-authored text, because it runs on the assembled OUTPUT regardless
 * of where the text came from. What it still cannot catch, at any level, is a true fact reframed
 * at the wrong altitude, which is the specific failure the "below the fold is pre-authored"
 * design existed to prevent. That is why every level still requires a `bullet_rewrite_why` entry,
 * the same "not a silent override" discipline `apply_exception` established: a rewritten bullet
 * always leaves a paper trail a coach or `application-reviewer` can check for altitude drift, and
 * the higher the freedom, the more that human check is doing the work automation cannot.
 */
export function bulletParts(bullet, tailor, block = null) {
  const rewrite = tailor.bullet_rewrite?.[bullet.id];
  if (rewrite) {
    const level = wordingFreedom(tailor);
    if (level === 'none') {
      throw new AssemblyError(
        `tailor.json rewrites bullet "${bullet.id}", but wording_freedom is "none": raise it to `
        + '"limited" or above, or use bullet_variants instead',
        { bullet: bullet.id, wording_freedom: level });
    }
    const why = tailor.bullet_rewrite_why?.[bullet.id];
    if (!String(why ?? '').trim()) {
      throw new AssemblyError(
        `tailor.json rewrites bullet "${bullet.id}" with no bullet_rewrite_why entry saying what the rewrite improves`,
        { bullet: bullet.id });
    }
    if (!Array.isArray(rewrite) || !rewrite.length || rewrite.some(p => !Array.isArray(p) || typeof p[0] !== 'string')) {
      throw new AssemblyError(
        `tailor.json's bullet_rewrite for "${bullet.id}" is not a non-empty array of [text, bold] parts`,
        { bullet: bullet.id, rewrite });
    }
    const extraEvidence = tailor.bullet_rewrite_evidence?.[bullet.id];
    if (extraEvidence && level === 'limited') {
      throw new AssemblyError(
        `tailor.json names extra evidence for bullet "${bullet.id}" via bullet_rewrite_evidence, `
        + 'which "limited" wording_freedom does not permit: raise it to "moderate" or above',
        { bullet: bullet.id, wording_freedom: level, extraEvidence });
    }
    if (extraEvidence && level === 'moderate') {
      const siblingEvidence = new Set(
        (block?.bullets ?? []).filter(b => b.id !== bullet.id).map(b => b.evidence));
      const outOfScope = extraEvidence.filter(key => !siblingEvidence.has(key));
      if (outOfScope.length) {
        throw new AssemblyError(
          `tailor.json's bullet_rewrite_evidence for "${bullet.id}" names ${outOfScope.join(', ')}, `
          + 'which no other bullet in this same block uses. "moderate" wording_freedom only '
          + 'permits synthesizing evidence already represented in the same employer block.',
          { bullet: bullet.id, outOfScope, available: [...siblingEvidence] });
      }
    }
    // 'full' imposes no scoping on extraEvidence at all: attest.mjs is the only remaining gate,
    // the same latitude the free-prose summary already has.
    return rewrite;
  }
  const want = tailor.bullet_variants?.[bullet.id];
  if (want && !bullet.variants?.[want]) {
    throw new AssemblyError(
      `tailor.json asks for the "${want}" variant of bullet "${bullet.id}", which does not exist`,
      { bullet: bullet.id, wanted: want, available: Object.keys(bullet.variants ?? {}) });
  }
  const parts = bullet.variants?.[want ?? 'default'];
  if (!parts) {
    throw new AssemblyError(
      `bullet "${bullet.id}" has no default variant`,
      { bullet: bullet.id, available: Object.keys(bullet.variants ?? {}) });
  }
  return parts;
}

/**
 * Block order for this variant, after any approved exception.
 *
 * INVARIANT 4 lives here: the exception is applied only when the overlay names it AND supplies a
 * justification, and only for the variant the exception declares.
 */
export function blockOrder(source, variant, tailor) {
  const rules = source.track_rules?.[variant];
  if (!rules) {
    throw new AssemblyError(
      `no track_rules for variant "${variant}"`,
      { variant, known: Object.keys(source.track_rules ?? {}) });
  }
  let order = [...rules.block_order];

  const req = tailor.apply_exception;
  if (req) {
    const def = source.approved_exceptions?.[req.id];
    if (!def) {
      throw new AssemblyError(
        `tailor.json applies exception "${req.id}", which is not in approved_exceptions`,
        { exception: req.id, known: Object.keys(source.approved_exceptions ?? {}) });
    }
    if (def.requires_justification && !String(req.justification ?? '').trim()) {
      throw new AssemblyError(
        `exception "${req.id}" requires a justification and tailor.json gave none. `
        + `It is approved for: ${def.when}`,
        { exception: req.id });
    }
    if (def.applies_to_variant && def.applies_to_variant !== variant) {
      throw new AssemblyError(
        `exception "${req.id}" applies to the "${def.applies_to_variant}" variant, not "${variant}"`,
        { exception: req.id, variant });
    }
    // An exception may move one block to the top (`lead_block` in the client's approved_exceptions).
    if (def.lead_block) {
      order = [def.lead_block, ...order.filter(id => id !== def.lead_block)];
    }
  }

  // A per-application reorder, distinct from apply_exception: exceptions are named, justified
  // deviations from the shared default (for example a block moved to the top). This is a
  // plain permutation of the SAME blocks for the SAME reason resumes always want one: dates in
  // a normal sequence. It cannot add, drop, or invent a block, only reorder what block_order
  // already names, so no other resume using this variant is affected unless it opts in too.
  if (tailor.block_order) {
    const want = tailor.block_order;
    const known = new Set(order);
    const given = new Set(want);
    const missing = order.filter(id => !given.has(id));
    const unknown = want.filter(id => !known.has(id));
    if (missing.length || unknown.length) {
      throw new AssemblyError(
        `tailor.json's block_order must be a permutation of the track's blocks for "${variant}"`
        + (missing.length ? `; missing: ${missing.join(', ')}` : '')
        + (unknown.length ? `; unknown: ${unknown.join(', ')}` : ''),
        { missing, unknown, expected: order });
    }
    order = want;
  }
  assertReverseChronological(source, order);
  return order;
}

/**
 * HARD RULE, the candidate 2026-10-08 [candidate]: roles print in STRICT REVERSE-CHRONOLOGICAL order,
 * on every variant, every tailoring, every exception. No "lead with the most relevant role".
 *
 * Why, in her words: recruiters scan for the current or most recent role first to gauge the
 * trajectory; applicant tracking systems parse dates and titles in sequence and an out-of-order
 * history can be misread or fail to parse; and out-of-order jobs read as hiding a gap or
 * confusing the reader. One resume variant used to lead with an older role above the most recent one
 * as a "deliberate ordering break", and it shipped on a delivered resume. That is why this is a thrown error at assembly and not a sentence in a doc: no
 * source edit, overlay or approved exception can produce an out-of-order resume again.
 *
 * Order is by END date, newest first, then by start date. Each role's dates are read from its own
 * meta line ("Sep 2019 – Aug 2021", "2021 – 2024", "Mar – Dec 2018"); a role whose meta carries
 * no parseable date range is itself an error, because a role with no dates cannot be ordered.
 */
const MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };

export function roleSpan(meta) {
  const m = String(meta ?? '').match(
    /(?:\b([A-Z][a-z]{2})\s+)?(\d{4})?\s*[–-]\s*(?:\b([A-Z][a-z]{2})\s+)?(\d{4}|Present)\b/);
  if (!m || (!m[2] && !m[1])) return null;
  const now = 9999 * 12;
  const endYear = m[4] === 'Present' ? null : Number(m[4]);
  const endMonth = m[3] ? MONTHS[m[3]] : 12;
  const startYear = m[2] ? Number(m[2]) : endYear;   // "Mar – Dec 2018": the start shares the year
  const startMonth = m[1] ? MONTHS[m[1]] : 1;
  if (!startYear || (m[1] && !MONTHS[m[1]]) || (m[3] && !MONTHS[m[3]])) return null;
  return { start: startYear * 12 + startMonth, end: endYear == null ? now : endYear * 12 + endMonth };
}

/**
 * A summary reads as prose, so it carries no date range.
 *
 * The coach, 2026-10-18, from the candidate's own edit of a delivered Doc ("Former Project Manager
 * (2014–2016): led ..." breaks the flow): the dates are on the role line in the experience section,
 * so the summary never repeats them. The first version of the check matched only "(YYYY–YYYY)". This
 * one matches the forms writers actually reach for next ("2014 to 2016", "2014–16", "2019–present",
 * "Jan 2014 – Dec 2016", the same range without parentheses) and still allows a single credential year,
 * "Stanford ... (2026)", and numbers that are not years ("1,000–5,000", "90–95%").
 */
export function assertSummaryFlows(summaryParts) {
  const text = summaryParts.map(p => String(p[0])).join('');
  const m = text.match(/(?:\b[A-Za-z]{3,9}\.?\s+)?\b(?:19|20)\d{2}\s*(?:[\u2013\u2014\u2012\u2212-]|\bto\b)\s*(?:(?:[A-Za-z]{3,9}\.?\s+)?(?:19|20)?\d{2}\b|present\b|current\b|now\b)/i);
  if (m) {
    throw new AssemblyError(
      `the summary carries a parenthesised date range ("${m[0]}"); state the role without it (the dates are on the role line)`,
      { found: m[0], summary: text });
  }
}

/**
 * Core Skills carries at least three distinct groups, on the v2 standard.
 *
 * The candidate, 2026-10-14 [candidate]: "the Core Skills has only 2 sections, we need a third one", one that is
 * role-specific and adds value to the position. Two-group resumes shipped because the only PM-specific
 * group priced a marketing role as product ownership (closed by a 2026-10-03 coach ruling), so writers dropped it
 * and nothing replaced it. Master's sets now carry a compliant third group and some carry four, so the
 * rule is a floor, not an exact count; and it is a floor on DISTINCT ids, so padding with one group
 * repeated does not satisfy it.
 */
export function assertAtLeastThreeCoreSkillGroups(groups) {
  if (groups.length < 3 || new Set(groups.map(g => g.id)).size < 3) {
    throw new AssemblyError(
      `core skills must carry at least three distinct groups, got ${groups.length} (${groups.map(g => g.id).join(', ')}); `
      + 'the third is the role-specific group, never a reason to drop one',
      { groups: groups.map(g => g.id) });
  }
}

export function assertReverseChronological(source, order) {
  const byId = new Map((source.blocks ?? []).map(b => [b.id, b]));
  let prev = null;
  for (const id of order) {
    const block = byId.get(id);
    if (!block) continue;
    const span = roleSpan(block.display?.meta);
    if (!span) {
      throw new AssemblyError(
        `block "${id}" has no parseable date range in its meta line, so it cannot be placed in `
        + 'reverse-chronological order (the candidate\'s hard rule, 2026-10-08)',
        { block: id, meta: block.display?.meta });
    }
    if (prev && (span.end > prev.span.end || (span.end === prev.span.end && span.start > prev.span.start))) {
      throw new AssemblyError(
        `roles out of reverse-chronological order: "${id}" (${block.display?.meta}) is more recent `
        + `than "${prev.id}" (${prev.meta}), which prints above it. The candidate's hard rule, 2026-10-08: `
        + 'newest role first, always, on every variant and every tailoring.',
        { order, offending: id, above: prev.id });
    }
    prev = { id, span, meta: block.display?.meta };
  }
}

/* ──────────────────────────────────────────────────────────────── assembly */

/** The layouts the assembler knows. v2 is the standard; v1 is the pre-2026-11-03 layout, kept only to rebuild resumes already sent. */
export const LAYOUTS = ['v2', 'v1'];
export const DEFAULT_LAYOUT = 'v2';

/**
 * @param {object}  source   engine/kit/resume-source.json
 * @param {object}  bank     engine/kit/answer-bank.json
 * @param {object}  tailor   applications/<dir>/tailor.json, the judgment overlay ({} is valid)
 * @param {string}  variant  'marketing' | 'eval-analyst'
 */
export function assemble({ source, bank, tailor = {}, variant }) {
  const ops = [];
  // LAYOUT: v2 IS THE STANDARD (the candidate and the coach, 2026-11-06, after one resume was built on the
  // old layout while another, started the same day, was built on v2). v2 was an opt-in pilot
  // from 2026-11-03: nothing a session reads told it to opt in, so whichever session happened to know about
  // the pilot produced the new layout and the others produced the old one. The default is now v2, so a
  // tailor.json with no `layout` gets it and a session cannot miss it.
  // The old layout survives only as an explicit `layout: "v1"` WITH a `layout_why`, used to keep a resume
  // that was already built and sent byte-identical when someone rebuilds its kit. A new application never
  // sets it (the test suite and `gate.mjs` both check that nothing new does).
  const layout = tailor.layout ?? DEFAULT_LAYOUT;
  if (!LAYOUTS.includes(layout)) {
    throw new AssemblyError(`tailor.json sets layout "${tailor.layout}", which is not a known layout (only ${LAYOUTS.map(l => `"${l}"`).join(' and ')})`, { layout: tailor.layout });
  }
  const v2 = layout === 'v2';
  if (layout === 'v1' && !String(tailor.layout_why ?? '').trim()) {
    throw new AssemblyError('tailor.json uses the old layout "v1" with no layout_why entry saying why; v2 is the standard and a new application does not use v1', { layout: 'v1' });
  }
  if (v2 && !source.standing_sections_v2) {
    throw new AssemblyError('tailor.json uses layout "v2" but resume-source.json has no standing_sections_v2', { layout: 'v2' });
  }
  const used = { bullets: [], evidence: new Set(), exception: tailor.apply_exception?.id ?? null };

  const para = (runs, kw = {}) => ops.push({ op: 'para', runs, ...kw });
  const line = parts => para(toRuns(parts));

  /* ── header ─────────────────────────────────────────────────────────────── */
  const h = source.header;
  // A NAMED tagline_alternate that does not exist must throw, not fall through to the plain
  // variant default: that quiet fallback is INVARIANT 3's exact failure shape (see bulletParts
  // above), just reached through the header instead of a bullet.
  let tagline = tailor.tagline;
  if (!tagline && tailor.tagline_alternate) {
    tagline = h.tagline_alternates?.[tailor.tagline_alternate];
    if (!tagline) {
      throw new AssemblyError(
        `tailor.json asks for tagline_alternate "${tailor.tagline_alternate}", which does not exist`,
        { alternate: tailor.tagline_alternate, known: Object.keys(h.tagline_alternates ?? {}) });
    }
  }
  tagline = tagline ?? h.taglines?.[variant];
  if (!tagline) {
    throw new AssemblyError(`no tagline for variant "${variant}"`, { variant });
  }

  // The coach, 2026-10-18, after the candidate's own edit of a resume Drive doc dropped it: the word
  // 'Trilingual' is not a default. A tagline may carry it only when the posting itself explicitly
  // demands the languages, and then tailor.json quotes that demand in `language_demand`. The
  // languages stay on the page in the summary ('in EN/PT/FR') and the Languages section.
  // The words are the client's (resume-source.json `gates.tagline_needs_language_demand`); none by default.
  // Case-insensitive containment, as the check always was (no word boundary, so a plural or a word made of symbols still matches).
  const langWord = (source.gates?.tagline_needs_language_demand ?? []).find(w => tagline.toLowerCase().includes(String(w).toLowerCase()));
  if (langWord && !(typeof tailor.language_demand === 'string' && tailor.language_demand.trim().length >= 10)) {
    throw new AssemblyError(
      `the tagline says '${langWord}' but tailor.json has no language_demand (the quoted line from the posting that explicitly asks for the languages)`,
      { tagline });
  }

  para([{ text: h.name, bold: true, size: h.name_size }], { space_after: 1, keep_next: true });
  para([{ text: tagline, bold: true, size: h.tagline_size, color: 'navy' }], { space_after: 2, keep_next: true });
  para([{ text: contactLine(h, bank), size: h.contact_size, color: 'darkgrey' }], { space_after: 2, keep_next: true });

  /* ── summary. The one place free prose is allowed. ──────────────────────── */
  // Same rule as the tagline above: a named summary_alternate that does not exist is an error,
  // never a quiet fall back to the default summary.
  let summary = tailor.summary_parts;
  if (!summary && tailor.summary_alternate) {
    summary = source.summary_alternates?.[tailor.summary_alternate];
    if (!summary) {
      throw new AssemblyError(
        `tailor.json asks for summary_alternate "${tailor.summary_alternate}", which does not exist`,
        { alternate: tailor.summary_alternate, known: Object.keys(source.summary_alternates ?? {}) });
    }
  }
  summary = summary ?? source.summaries?.[variant];
  if (!summary) throw new AssemblyError(`no summary for variant "${variant}"`, { variant });
  assertSummaryFlows(summary);
  ops.push({ op: 'heading', text: 'SUMMARY' });
  para(toRuns(summary), { justify: true });

  /* ── core skills ────────────────────────────────────────────────────────── */
  const skillSet = tailor.core_skills_alternate
    ? source.core_skills_alternates?.[tailor.core_skills_alternate]
    : source.core_skills?.[variant];
  if (!skillSet) {
    throw new AssemblyError(
      `no core skills for ${tailor.core_skills_alternate ? `alternate "${tailor.core_skills_alternate}"` : `variant "${variant}"`}`,
      { variant, alternate: tailor.core_skills_alternate ?? null });
  }
  const groups = tailor.core_skills_order?.length
    ? tailor.core_skills_order.map(id => {
      const g = skillSet.find(x => x.id === id);
      if (!g) {
        throw new AssemblyError(`tailor.json orders core-skill group "${id}", which does not exist in this skill set`,
          { group: id, available: skillSet.map(x => x.id) });
      }
      return g;
    })
    : skillSet;
  // The candidate, 2026-10-14 [candidate]: Core Skills with two groups is not enough. Only the v2 standard is
  // held to it: the 3 frozen v1 kits that still have two groups (already sent, or built before the rule)
  // must keep rebuilding byte-identical.
  if (v2) assertAtLeastThreeCoreSkillGroups(groups);
  ops.push({ op: 'heading', text: 'CORE SKILLS' });
  for (const g of groups) line(g.parts);

  /* ── experience ─────────────────────────────────────────────────────────── */
  const order = blockOrder(source, variant, tailor);
  const byId = Object.fromEntries(source.blocks.map(b => [b.id, b]));
  ops.push({ op: 'heading', text: source.track_rules[variant].experience_heading });

  for (const id of order) {
    const block = byId[id];
    if (!block) throw new AssemblyError(`track_rules names block "${id}", which does not exist`, { block: id });
    const bullets = selectBullets(block, variant, tailor, bank);
    if (!bullets.length) continue;
    ops.push({ op: 'role', company: block.display.company, title: block.display.title, meta: (v2 && block.display.meta_v2) || block.display.meta });
    bullets.forEach((b, i) => {
      ops.push({ op: 'bullet', parts: bulletParts(b, tailor, block).map(p => [String(p[0]), !!p[1]]), last: i === bullets.length - 1 });
      used.bullets.push(b.id);
      used.evidence.add(b.evidence);
    });
  }

  /* ── the standing sections ──────────────────────────────────────────────── */
  const standingKeys = v2
    ? ['education', 'continuing_education', 'certifications', 'languages']
    : ['additional_experience', 'education', 'certifications', 'languages'];
  const standing = v2 ? source.standing_sections_v2 : source.standing_sections;
  for (const key of standingKeys) {
    const sec = standing?.[key];
    if (!sec) continue;
    // A section the client has nothing for (no short courses, no certificate) prints no heading over an empty space.
    if (!(tailor[`${key}_lines`] ?? (sec.items ? sec.lines_default : sec.lines) ?? []).length) continue;
    ops.push({ op: 'heading', text: sec.heading });
    if (sec.items) {
      for (const runs of certificationLines(sec, tailor)) para(runs);
    } else {
      const lines = tailor[`${key}_lines`] ?? sec.lines;
      if (tailor[`${key}_lines`]) checkLockedSectionOverride(key, tailor);
      for (const l of lines) para(toRuns(l));
    }
  }

  // V2 ONLY: a tagline or skills heading may not borrow a noun the record does not back. Found by the
  // independent review of the first v2 resume (2026-11-03): 'Customer & Market Research'
  // over evidence that only supports market research, and 'Product Ownership' over marketing work
  // that a 2026-10-03 ruling closes. The overlay may clear a phrase, with a reason
  // that names who cleared it and when, never silently.
  if (v2) {
    const labels = [tagline, ...(skillSet.length ? groups.map(g => String(g.parts?.[0]?.[0] ?? '')) : [])];
    const cleared = Object.keys(tailor.noun_clearances ?? {}).filter(k => String(tailor.noun_clearances[k] ?? '').trim());
    const clearedSet = new Set(cleared.map(k => k.toLowerCase()));
    const bad = [];
    for (const label of labels) {
      for (const phrase of unbackedNouns(source)) {
        if (label.toLowerCase().includes(phrase) && !clearedSet.has(phrase)) bad.push({ phrase, label });
      }
    }
    if (bad.length) {
      throw new AssemblyError(
        'a tagline or skills heading uses a noun the evidence bank does not back: '
        + bad.map(b => `"${b.phrase}" in "${b.label}"`).join('; ')
        + '. Use the attested noun, or clear the phrase in tailor.json noun_clearances with who cleared it and when.',
        { unbacked: bad });
    }
  }

  // V2 ONLY: a phrase that appears three times on one page reads as machine-written (both
  // independent baseline screens flagged 'a funded B2B fintech' x4 and 'zero to one' x3). The
  // overlay may allow a named phrase with a reason, never silently.
  if (v2) {
    const allowed = new Set(Object.keys(tailor.repeat_ok ?? {}).map(x => x.toLowerCase()));
    // Body prose only: the three header lines and the role meta lines (cities and dates recur by
    // design) are not what a reader experiences as repetition.
    const body = ops.slice(3).filter(op => op.op === 'bullet' || op.op === 'para')
      .map(op => (op.op === 'bullet' ? op.parts.map(p => p[0]) : op.runs.map(r => r.text)).join('')).join('\n');
    const hits = repeatedPhrases(body).filter(h => !allowed.has(h.phrase));
    if (hits.length) {
      throw new AssemblyError(
        'phrases repeated three or more times on the page (say each once, or add it to tailor.json repeat_ok with a reason): '
        + hits.map(h => `"${h.phrase}" x${h.count}`).join(', '),
        { repeated: hits });
    }
  }

  // The whole page, whatever a word came from: a summary, a skill, a title, a date.
  const text = plainText(ops);
  const left = openProposal(text);
  if (left) throw new AssemblyError(`the page still holds a proposal or a blank ("${left}"): nobody has confirmed it`, { found: left });

  return {
    ops,
    plainText: text,
    runsDump: runsDump(ops),
    layout,
    used: { ...used, evidence: [...used.evidence] },
  };
}

/**
 * Nouns that mirror a posting but that this client's record does not hold: resume-source.json `gates.unbacked_nouns`. They were a
 * constant here until 2026-12-13, which refused "product management" on every client's resume, a product manager's included.
 */
export const unbackedNouns = source => (source?.gates?.unbacked_nouns ?? []).map(x => String(x).toLowerCase());

const REPEAT_STOP = new Set(('a an and the of to in for on at with by from as is are was were be been it its this that these those '
  + 'or but not no into over under across end per via than then so such who whom which while when where up out off').split(' '));

/**
 * Three-word phrases that occur `min` or more times in the text and carry at least two content
 * words. Pure; used by the v2 layout gate and by the tests. Contact line and headings are skipped
 * by the caller passing the whole plain text: they cannot repeat three times by accident.
 */
export function repeatedPhrases(text, { n = 3, min = 3 } = {}) {
  const words = String(text).toLowerCase().replace(/[^a-z0-9+&'\n ]+/g, ' ').split(/\s+/).filter(Boolean);
  const counts = new Map();
  for (let i = 0; i + n <= words.length; i++) {
    const gram = words.slice(i, i + n);
    if (gram.filter(w => !REPEAT_STOP.has(w)).length < 2) continue;
    const key = gram.join(' ');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].filter(([, c]) => c >= min).map(([phrase, count]) => ({ phrase, count }))
    .sort((a, b) => b.count - a.count || a.phrase.localeCompare(b.phrase));
}

/**
 * Sections that should not, or rarely, change, per the coach (2026-09-11): "there are some
 * sections which should not (or rarely) change such as the Languages and the Certifications."
 * An override is not FORBIDDEN, because "rarely" is not "never" and a genuine reordering
 * reason exists (the case `certificationLines`'s own comment records), but it
 * is not a routine tailoring lever either: it needs a named reason, the same "not a silent
 * override" shape `apply_exception` and `bullet_rewrite_why` already use, in
 * `tailor.locked_section_why[key]`.
 */
export const LOCKED_SECTIONS = ['languages', 'certifications'];

function checkLockedSectionOverride(key, tailor) {
  if (!LOCKED_SECTIONS.includes(key)) return;
  const why = tailor.locked_section_why?.[key];
  if (!String(why ?? '').trim()) {
    throw new AssemblyError(
      `tailor.json overrides the "${key}" section, which rarely changes, with no `
      + `locked_section_why.${key} entry saying why`,
      { section: key });
  }
}

/**
 * Certifications, built from items rather than from finished strings.
 *
 * One shipped resume puts one certificate ahead of another on the SAME line, because of who
 * reads it. With the section stored as finished strings that
 * tailoring cannot be expressed at all, and the migration would have quietly lost a capability
 * the bespoke Python script had. Items plus a line layout make it one overlay field.
 *
 * Locked (2026-09-11): a layout override needs `tailor.locked_section_why.certifications`, same
 * discipline as `languages` above, even though it can only reorder already-real certifications
 * and never invent one (the `byId` lookup below still throws on an unknown id either way).
 */
export function certificationLines(sec, tailor) {
  if (tailor.certifications_lines) checkLockedSectionOverride('certifications', tailor);
  const byId = Object.fromEntries(sec.items.map(i => [i.id, i]));
  const layout = tailor.certifications_lines ?? sec.lines_default;
  return layout.map(lineIds => {
    const runs = [];
    lineIds.forEach((id, i) => {
      const item = byId[id];
      if (!item) {
        throw new AssemblyError(
          `tailor.json lays out certification "${id}", which is not in the certifications list`,
          { certification: id, available: Object.keys(byId) });
      }
      if (i > 0) runs.push({ text: sec.item_separator ?? '  |  ' });
      runs.push({ text: `${item.name} · ` });
      runs.push({ text: item.issuer, italic: true });
    });
    return runs;
  });
}

/* ───────────────────────────────────────────────────────── derived forms */

/** One paragraph per line, text only. This is the string `attest.mjs` reads and the hash covers. */
export function plainText(ops) {
  return ops.map(op => {
    if (op.op === 'heading') return op.text;
    if (op.op === 'role') return `${op.company} | ${op.title}\n${op.meta}`;
    if (op.op === 'bullet') return op.parts.map(p => p[0]).join('');
    return op.runs.map(r => r.text).join('');
  }).join('\n') + '\n';
}

/**
 * The canonical run-level form, byte-identical to what `<client folder>/tools/docx-runs.py`
 * prints for a rendered `.docx`.
 *
 * This is the whole fidelity proof (docs/16 CDR-4, docs/15 build step 4). The golden fixture is
 * generated FROM A SHIPPED `.docx` by that script, not from this assembler, so a test
 * comparing the two strings is asking the only question worth asking: does the new pipeline
 * reproduce the resume that actually reached her Drive folder. A golden generated from the
 * assembler would agree with the assembler and prove nothing at all.
 */
export function runsDump(ops) {
  const out = [];
  const emit = (kind, runs) => out.push(`${kind}|${render(merge(runs))}`);

  for (const op of ops) {
    if (op.op === 'heading') { emit('HEAD', [{ text: op.text, bold: true }]); continue; }
    if (op.op === 'role') {
      emit('ROLE', [{ text: op.company, bold: true }, { text: ` | ${op.title}` }]);
      emit('BODY', [{ text: op.meta, italic: true }]);
      continue;
    }
    if (op.op === 'bullet') { emit('BULL', op.parts.map(p => ({ text: p[0], bold: p[1] }))); continue; }
    emit('BODY', op.runs);
  }
  return out.join('\n') + '\n';
}

/** python-docx splits runs on formatting boundaries that carry no meaning; collapse them first. */
function merge(runs) {
  const out = [];
  for (const r of runs) {
    const bold = !!r.bold, italic = !!r.italic;
    const last = out[out.length - 1];
    if (last && last.bold === bold && last.italic === italic) last.text += r.text;
    else out.push({ text: r.text, bold, italic });
  }
  return out;
}

function render(runs) {
  return runs.map(r => {
    let t = r.text;
    if (r.bold) t = `**${t}**`;
    if (r.italic) t = `//${t}//`;
    return t;
  }).join('');
}

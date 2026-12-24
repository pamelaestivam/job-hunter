/**
 * score.mjs, track-aware, fully transparent fit scoring.
 *
 * Every score is a sum of named, inspectable components. Nothing is a black box:
 * the digest prints the breakdown, so when the candidate disagrees with a ranking she can
 * point at the line that is wrong and we fix the rubric rather than argue with a number.
 *
 * The scoring is deliberately deterministic (no LLM). An LLM is used later, on the
 * ~25 survivors, to write the tailoring, which is where judgment actually beats code.
 *
 * Components, per track:
 *   title      0..30   how directly the title names this track
 *   body       0..25   weighted keyword evidence in the job description
 *   level    -25..+10  seniority and years-required fit against the mid/Manager-IC band
 *   edge       0..20   her rare differentiators that this JD explicitly asks for
 *   delight    0..8    parental leave, PTO, creative latitude, things she actually wants
 *   company    0..10   tier and verified-benefits signal from the registry
 *   fresh      0..15   days since first seen; early applicants convert far better
 *   penalty   -100..0  disqualifiers
 *
 * The raw sum is then normalised against the theoretical maximum rather than clipped
 * at 100. Clipping compressed everything good into a wall of 100s and destroyed the
 * ranking exactly where ranking matters most, among the roles worth applying to.
 */

import { withoutBenefits } from './benefits-text.mjs';
import { sameEmployer } from './employer-name.mjs';
import { extractCompBand, compVerdict } from './comp.mjs';
import { languageSeatFor, variantLabel, clientLanguages } from './language-seat.mjs';
import { credentialVerdict } from './credential-seat.mjs';

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

/**
 * Theoretical best-case sum. Derived from the caps so it can never drift out of sync.
 *
 * `track_ev` was added 2026-08-08. Every other component measures how well a REQ matches
 * a track; none measured how winnable that track is for her. The consequence was that the
 * ranking silently substituted "how many postings use this vocabulary" for "how likely is
 * she to get this job", and demand-gen vocabulary is posted by the hundred in the South
 * Bay while eval-analyst vocabulary is rare. On the 2026-08-07 run, 30 of 35 roles above
 * the referral bar were demand-gen and 3 were eval-analyst, which her own strategy stack
 * calls "the highest evidence-backed EV of anything, winnable now".
 *
 * It is a named, profile-driven, inspectable component like every other one here, so she
 * can still point at the line she disagrees with. It is deliberately small: it reorders
 * roles that are already close, and it cannot rescue a bad match.
 */
const CAPS = { title: 30, body: 25, level: 18, edge: 20, delight: 8, company: 10, fresh: 15, track_ev: 10 };
const RAW_MAX = Object.values(CAPS).reduce((a, b) => a + b, 0); // 136

/**
 * Light stemming for the handful of morphological pairs this domain actually turns on.
 * "Data Annotator" and "Data Annotation Specialist" are the same job to her; matching on
 * contiguous phrases only, they were different words and the first one was dropped.
 */
function stem(w) {
  return w
    .replace(/(ator|ation)$/, 'ate')     // annotator / annotation → annotate
    .replace(/(eler|elling|eling)$/, 'el') // labeler / labelling / labeling → label
    .replace(/(er|ers|ing|s)$/, '');      // marketer/marketing → market, raters → rate
}

const tokens = s => String(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * Does the title contain every word of this vocabulary phrase, in any order?
 *
 * Contiguous-substring matching missed real titles that are only word-order or
 * morphology away from vocabulary we already list, "Manager, Demand Generation",
 * "Marketing Manager, Growth", "Data Annotator". A title-prefilter miss is invisible:
 * the role never reaches a stage that could report it.
 */
export function titleTokensMatch(title, phrase) {
  const want = tokens(phrase).map(stem);
  if (!want.length) return false;
  const have = new Set(tokens(title).map(stem));
  return want.every(w => have.has(w));
}

/** Case-insensitive whole-phrase presence. */
function has(haystack, needle) {
  if (!needle) return false;
  const n = needle.toLowerCase();
  if (/[^a-z0-9]/.test(n)) return haystack.includes(n); // multi-word: substring is safe
  return new RegExp(`(?:^|[^a-z0-9])${n}(?:[^a-z0-9]|$)`).test(haystack);
}

/** Minimum years of experience demanded, if the posting states one. */
export function requiredYears(text) {
  const found = [];
  const tops = [];
  // The trailing context is a LOOKAHEAD, not part of the match. Consuming it swallowed
  // any second figure inside those 60 characters, so "3+ years in marketing and 8+ years
  // of professional experience" only ever yielded the 3.
  const re = /(\d{1,2})\s*(?:\+|or more|plus)?\s*(?:-|–|to)?\s*(\d{1,2})?\s*(?:\+)?\s*(?:years?|yrs?)(?=([^.\n]{0,60}))/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const context = (m[3] || '').toLowerCase();
    // The figure's OWN trailing context must say this is an experience requirement.
    //
    // The old version also accepted any figure with "require"/"minimum" anywhere in the
    // 60 characters before it, which let ordinary marketing copy in, "requires a plan
    // that delivers within 2 years" scored as a 2-year requirement. Combined with
    // Math.min below, one incidental small number overrode the real "8+ years of
    // experience" and made a stretch role look squarely on-band.
    // The figure's own context must say this is an experience requirement. Looked only
    // FORWARD, which broke on the degree-ladder form every KLA req uses:
    //   "…master's level degree and related work experience of 6 years; bachelor's level
    //    degree and related work experience of 8 years  base pay range: $138,500…"
    // The bachelor's figure, the only tier that applies to her, is always last, so its
    // trailing 60 characters are always the pay band, and it was always discarded. The
    // master's figure was reported as the bar and the digest printed "6+ years, squarely
    // your band" about a posting asking her tier for 8.
    //
    // Looking backward as well is the fix, but it has to stay narrow: an earlier version
    // accepted "require"/"minimum" anywhere in the preceding 60 characters and let ordinary
    // copy in ("requires a plan that delivers within 2 years"). Only an experience noun
    // sitting immediately before the figure counts.
    const before = text.slice(Math.max(0, m.index - 40), m.index).toLowerCase();
    const forward = /experience|working|professional|background|track record|in a|of relevant|industry/.test(context);
    const backward = /(?:work |related |relevant |professional |industry |minimum )?experience\s*(?:of|:)?\s*$/.test(before);
    if (!forward && !backward) {
      continue;
    }
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > 0 && n <= 30) found.push(n);
    // The range TOP. The regex has always captured it as m[2] and nothing ever read it, so
    // every stated range collapsed to its low end, directly contradicting the rule stated
    // two comments down. "7-10+ years of product marketing experience" was reported as 7,
    // which sits inside her sweet spot, so the digest printed "squarely your band" about a
    // requisition whose stated top is at the hard ceiling. 19 of 118 live reqs state a
    // range that crosses a band boundary this could not see.
    const top = Number(m[2]);
    if (Number.isFinite(top) && top > n && top <= 30) tops.push(top);
  }
  // The BAR is the highest stated requirement, not the lowest. A JD saying "3+ years in
  // marketing, 8+ years total professional experience" asks for 8.
  if (!found.length) return null;
  const lo = Math.max(...found);
  const hi = tops.length ? Math.max(...tops, lo) : null;
  return hi && hi > lo ? { years: lo, top: hi } : lo;
}

/** `requiredYears` returns a number or a {years, top} range. Normalise both shapes. */
function yearsBounds(parsed) {
  if (parsed == null) return null;
  return typeof parsed === 'number' ? { years: parsed, top: null } : parsed;
}

/**
 * A description referring to THIS role as senior.
 *
 * Deliberately self-referential patterns only. A bare "senior" anywhere in the body is
 * useless, every JD mentions a senior director somewhere in the reporting line, or asks
 * you to partner with senior stakeholders. These are the phrasings a JD uses about the
 * seat it is advertising. The role names in "the senior <role>" are the client's (profile level.body_senior_role_names, moved
 * here 2026-12-13), because which seat names matter depends on the tracks a client searches.
 */
const SELF_DECLARED_SENIOR = [
  /\bthis senior\b/,
  /\bthis is a senior\b/,
  /\bas a senior\b/,
  /\bsenior[- ]level (?:role|position|individual contributor)\b/,
  /\bwe(?:'re| are) (?:looking for|seeking|hiring) a senior\b/,
];
const escapeRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const seniorRoleCache = new Map();
function selfDeclaredSenior(lvl) {
  const names = lvl.body_senior_role_names ?? [];
  const key = names.join('\u0000');
  if (!seniorRoleCache.has(key)) {
    seniorRoleCache.set(key, names.length ? [...SELF_DECLARED_SENIOR, new RegExp(`\\bthe senior (?:${names.map(escapeRe).join('|')})\\b`)] : SELF_DECLARED_SENIOR);
  }
  return seniorRoleCache.get(key);
}

function titleScore(titleLower, track) {
  for (const t of track.title_exact ?? []) if (titleLower.includes(t)) return { pts: 30, hit: t, band: 'exact' };
  for (const t of track.title_strong ?? []) if (titleLower.includes(t)) return { pts: 20, hit: t, band: 'strong' };
  for (const t of track.title_adjacent ?? []) if (titleLower.includes(t)) return { pts: 10, hit: t, band: 'adjacent' };
  // Word-order / morphology fallback, so a title that only reaches us through the token
  // match is not then flattened by the no-title-match gate (×0.35) as if it were noise.
  for (const t of track.title_exact ?? []) if (titleTokensMatch(titleLower, t)) return { pts: 22, hit: t, band: 'reordered' };
  for (const t of track.title_strong ?? []) if (titleTokensMatch(titleLower, t)) return { pts: 14, hit: t, band: 'reordered' };
  for (const t of track.title_adjacent ?? []) if (titleTokensMatch(titleLower, t)) return { pts: 8, hit: t, band: 'reordered' };
  return { pts: 0, hit: null, band: 'none' };
}

function bodyScore(bodyLower, track) {
  // A profile maps each body phrase to its weight. A plain list of phrases has no weights, and it used to score every posting
  // null, which the band stage then lost without a reason (found rehearsing a new client's profile, 2026-12-12). Say so instead.
  const signals = track.body_signals ?? {};
  if (Array.isArray(signals) || typeof signals !== 'object' || Object.values(signals).some(w => !Number.isFinite(w))) {
    throw new Error(`profile track "${track.id ?? track.key}": body_signals must map each phrase to a number, like {"roadmap": 3}`);
  }
  let raw = 0;
  const hits = [];
  for (const [term, weight] of Object.entries(signals)) {
    if (has(bodyLower, term)) { raw += weight; hits.push(term); }
  }
  // Diminishing returns: a JD that says "campaign" nine ways is not nine times better.
  const pts = clamp(Math.round(Math.sqrt(raw) * 4.2), 0, 25);
  return { pts, hits, raw };
}

function levelScore(titleLower, bodyLower, profile) {
  const lvl = profile.level;
  // Base 10 against a cap of 18.
  //
  // The bug: base 10 with a cap of 10 meant `clamp(pts, -25, 10)` silently discarded the
  // entire positive years signal, a req asking for exactly her band (+8) scored
  // identically to one saying nothing about years at all.
  //
  // The first fix for this dropped the base to 2 so the band could carry it within the
  // old cap. That worked arithmetically and was wrong in effect: it turned a MISSING
  // signal into an 8-point penalty. Plenty of good JDs simply never state a years
  // requirement, and on the first live run the apply band collapsed from 7 roles to 2,
  // almost entirely from reqs whose only sin was silence.
  //
  // Raising the ceiling instead keeps silence neutral at 10 and lets a stated on-band
  // requirement earn up to 18. RAW_MAX rises 118 → 126, so the thresholds are restated by
  // the same factor to land the bands exactly where they were, a real signal is added
  // without quietly re-cutting her list.
  let pts = 10;
  const notes = [];

  // Driven by the profile, not by a second hardcoded list that contradicted it.
  // `lead` is in accept_titles and NOT in penalise_titles, yet the hardcoded list had
  // 'lead ', so every "Lead Generation Manager" took a seniority penalty for being a
  // demand-gen role, which is the single most common title in her top track.
  //
  // The leadership band moved to the profile for the same reason the rest already had.
  // While it was hardcoded it listed only spelled-out words, and Adobe's Workday board
  // abbreviates: "Dir, Enterprise Sales GenStudio Performance Marketing", a $365k–$529k
  // req wanting 15+ years of enterprise software sales and 5+ years leading leaders, 
  // matched none of `director`/`head of`/`vp`, took zero seniority penalty, and ranked
  // sixth on her list.
  // Every list here is the profile's: none is assumed, so a director-level or an entry-level client is not marked down by default.
  const veryHigh = lvl.leadership_titles ?? [];
  const high = (lvl.penalise_titles ?? []).filter(t => !veryHigh.includes(t.trim()));
  const low = lvl.below_band_titles ?? [];

  // Word-boundary, not substring: `intern` inside "Internal Communications Manager" was
  // costing that role 15 points, and "communications manager" is in her own track vocab.
  const titleIsSenior = veryHigh.some(t => has(titleLower, t)) || high.some(t => has(titleLower, t));
  // Recorded as a FLAG, not only as prose and a penalty. CLAUDE.md section 5 calls Director,
  // Head-of and VP out of band, and the engine treats them as a heavy down-weight instead, which
  // is a live question for the coach rather than something to change here. But any consumer that
  // needs the answer was reduced to regexing an English sentence, and the rescue band is one:
  // a band whose whole message is "trust this despite the low score" must not spend a slot on a
  // title she cannot take.
  let outOfBandLevel = false;
  if (veryHigh.some(t => has(titleLower, t))) { pts -= 28; outOfBandLevel = true; notes.push({ text: 'the title is a leadership band above your defensible scope', adverse: true }); }
  else if (high.some(t => has(titleLower, t))) { pts -= 12; notes.push({ text: 'senior/staff title: a stretch worth taking, not a reason to skip', adverse: true }); }
  if (low.some(t => has(titleLower, t))) { pts -= 15; notes.push({ text: 'this sits below your band', adverse: true }); }

  // The BODY can name a level the title hides, and when it does it is the more honest
  // signal, the title is what the ATS was configured with, the body is what the hiring
  // manager wrote. eBay's "Product Marketing Manager" scored 84 and led the whole list
  // while its own description says "this senior PMM drives funnel performance"; the
  // seniority check only ever read the title, so it took no penalty at all and the full
  // +18 years bonus on top. Only applied when the title does NOT already say senior, so
  // a "Senior PMM" req is not charged twice for the same fact.
  if (lvl.body_declares_senior_penalty === true && !titleIsSenior && selfDeclaredSenior(lvl).some(re => re.test(bodyLower))) {
    pts -= 12;
    notes.push({ text: 'the title says mid-level but the description calls this a senior role, so read it before you invest', adverse: true });
  }

  const bounds = yearsBounds(requiredYears(bodyLower));
  if (bounds != null) {
    const { years: yrs, top } = bounds;
    const [lo, hi] = lvl.years_sweet_spot;
    // The number that gates is the LOW end, that is the minimum the employer says it will
    // consider, and she is not disqualified by the top of a range. But the phrasing has to
    // tell the truth about the range, and a range whose top clears her sweet spot is not
    // "squarely your band" however comfortable its floor is.
    const asks = top ? `${yrs}–${top} years` : `${yrs}+ years`;
    // `adverse` is what separates a real concern from a positive note. Without it,
    // "squarely her band" was being printed to her as a warning.
    if (yrs >= lvl.years_hard_ceiling) { pts -= 20; notes.push({ text: `asks for ${asks} of directly relevant experience`, adverse: true }); }
    else if (yrs > hi) { pts -= 8; notes.push({ text: `asks for ${asks}, above your sweet spot`, adverse: true }); }
    else if (top && top >= lvl.years_hard_ceiling) {
      // Meets the floor, but the stated ceiling is where the hard penalty lives. Half the
      // bonus and an honest note, rather than +8 and "squarely your band".
      pts += 4;
      notes.push({ text: `asks for ${asks}: you clear the floor, but they are advertising up to ${top}`, adverse: true });
    } else if (yrs >= lo) { pts += 8; notes.push({ text: `asks for ${asks}, squarely your band`, adverse: false }); }
    else { pts += 4; notes.push({ text: `asks for ${asks}, you clear it comfortably`, adverse: false }); }
  }
  return {
    pts: clamp(pts, -25, CAPS.level), notes,
    years_required: bounds?.years ?? null, years_top: bounds?.top ?? null,
    out_of_band: outOfBandLevel,
  };
}

/**
 * The date the employer said it stops accepting applications, if it said one.
 *
 * Large employers increasingly print this (it is a pay-transparency-adjacent disclosure
 * norm), and nothing in the pipeline read it. The 2026-08-07 run put an NVIDIA req in
 * the apply band whose own description says "Applications for this job will be accepted
 * at least until August 2, 2026", five days earlier. A closed req costs her the most
 * expensive thing this system spends: a tailored resume and a form-filling session.
 *
 * "At least until" genuinely means the window MAY still be open, so a passed date is a
 * heavy warning, never a fatal drop. The digest says so in words.
 */
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july',
  'august', 'september', 'october', 'november', 'december'];

export function applicationDeadline(text) {
  // Global, and the LATEST valid date wins. A single non-global exec took whichever
  // date-bearing phrase came first in the document, which need not be about this
  // requisition at all: "accepting applications for our fall internship until March 1"
  // followed by "applications for this job will be accepted at least until September 30"
  // yielded March, charged the 60-days-past penalty, and told her a req open for another
  // seven weeks was an evergreen pipeline listing. "At least until" is a floor, so the
  // latest stated floor is the honest reading.
  const re = new RegExp(
    String.raw`(?:accepted|accepting|open|close[sd]?|closing|apply)\b[^.\n]{0,40}?\b(?:until|through|by|on|before)\s+`
    + String.raw`(${MONTHS.join('|')})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})`,
    'gi');
  let m, best = null, rejected = 0;
  while ((m = re.exec(text || '')) !== null) {
    const d = toISODate(m[1], m[2], m[3]);
    if (!d) { rejected++; continue; }
    if (!best || d > best) best = d;
  }
  if (best) return best;
  // A date the employer wrote that does not exist is not the same as no date at all, and
  // returning null for both made a typo indistinguishable from silence.
  return rejected ? { malformed: true } : null;
}

function toISODate(monthName, dayStr, yearStr) {
  const month = MONTHS.indexOf(String(monthName).toLowerCase());
  const day = Number(dayStr);
  const year = Number(yearStr);
  if (month < 0 || !(day >= 1 && day <= 31) || !(year >= 2000 && year <= 2100)) return null;
  // Round-trip, because Date.UTC ROLLS OVER rather than rejecting: "February 31, 2026"
  // silently becomes 2026-03-03, and "February 29, 2027" becomes 2027-03-01. A typo in a
  // posting would then produce a confident deadline a month later than written, which can
  // flip the passed/not-passed verdict and the penalty that rides on it. If the date the
  // employer wrote does not exist, we know nothing about their window, say so.
  const d = new Date(Date.UTC(year, month, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month || d.getUTCDate() !== day) return null;
  return d.toISOString().slice(0, 10);
}

/**
 * Today, on the employer's calendar rather than UTC.
 *
 * `toISOString()` is UTC, and between 00:00 and 08:00 UTC the UTC date is already tomorrow
 * in California. A req stating "accepted at least until August 8" scored by a run at
 * 02:00Z on the 9th, 7pm Pacific on the 8th, while the window is open, was reported as
 * one day passed. The scheduled crons land in Pacific daylight so they never hit it; a
 * manual or retried run does.
 */
function todayPacific(nowISO) {
  const d = nowISO ? new Date(nowISO) : new Date();
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);
}

function deadlineScore(text, nowISO) {
  const parsed = applicationDeadline(text);
  if (parsed?.malformed) {
    return {
      pts: 0, deadline: null, passed: false, malformed: true,
      note: 'the posting states an application deadline that is not a real date, so read it on the form before relying on the window',
    };
  }
  const deadline = parsed;
  if (!deadline) return { pts: 0, deadline: null, note: null, passed: false };
  const today = todayPacific(nowISO);
  if (deadline >= today) {
    return { pts: 0, deadline, passed: false, note: `the employer says applications are accepted until ${deadline}` };
  }
  // Scaled by how stale, because "at least until" is a floor, not an expiry. A window
  // that closed last week is very likely still open and only worth a note. One that
  // closed in January and is still on the board in August is an evergreen pipeline
  // requisition, nobody is reading those applications, and it should not be occupying
  // a slot on her list. Measured on the live run: 21 of 26 NVIDIA reqs carry a passed
  // date, the oldest by seven months.
  const daysPast = Math.floor((Date.parse(today) - Date.parse(deadline)) / 864e5);
  const pts = daysPast > 60 ? -30 : daysPast > 14 ? -18 : -8;
  return {
    pts, deadline, passed: true, days_past: daysPast,
    note: daysPast > 60
      ? `⚠️ the employer's own stated application window closed ${deadline}, ${daysPast} days ago, and the req is still posted. That reads as an evergreen pipeline listing rather than a live seat`
      : `⚠️ the posting says applications were accepted until ${deadline}, ${daysPast} day${daysPast === 1 ? '' : 's'} ago. "At least until" means it may still be open, but confirm before you spend a session on it`,
  };
}

function bonusScore(text, defs, cap) {
  let raw = 0;
  const hits = [];
  for (const d of defs ?? []) {
    if ((d.signals ?? []).some(s => has(text, s))) { raw += d.bonus; hits.push(d.label ?? d.id); }
  }
  return { pts: clamp(raw, 0, cap), hits };
}

/**
 * Disqualifiers.
 *
 * `fatal` is a property of ONE disqualifier being fatal, never of the arithmetic. The
 * sum is clamped at -100, so reading fatality off the clamped total meant any two soft
 * signals, quota-sales (60) plus unpaid (45), summed to 105, clamped to -100, and
 * silently hard-dropped a role that nothing individually disqualified. Soft penalties
 * are allowed to be heavy; only an explicitly fatal rule removes a job from her list.
 */
/**
 * The sentence a match sits in, bounded by a full stop, a newline or a bullet.
 *
 * A requirement and the exemption that cancels it live in the SAME sentence, so a fixed
 * character window is both too wide (it reaches into the next requirement) and too narrow
 * (a long clause runs past it). This is the unit the escape-hatch check has to reason over.
 */
const BOUNDARIES = ['\n', '•', '. '];
/** No wider than this when the text has no punctuation at all to bound a sentence with. */
const SENTENCE_FALLBACK = 220;

function sentenceAround(text, index, matchLength = 0) {
  // The end scan starts AFTER the match, not at it. Starting at `index` let a signal
  // terminate its own sentence: "b.s./m.s. in a stem" contains ". ", so the span ended at
  // "b.s./m.s" and every escape phrase behind the signal was unreachable. The dotted
  // spelling silently kept the penalty while the undotted one escaped, a format-dependent
  // failure on the exact sentence the escape hatch exists for.
  const after = index + matchLength;
  let start = -1;
  for (const mark of BOUNDARIES) start = Math.max(start, text.lastIndexOf(mark, index));
  let end = text.length;
  for (const mark of BOUNDARIES) {
    const i = text.indexOf(mark, after);
    if (i >= 0 && i < end) end = i;
  }
  // A description that arrives as one unpunctuated line would otherwise make "the sentence"
  // the whole posting, and a bare escape word anywhere in it would disable the rule for the
  // entire document, the failure sentence-scoping exists to prevent. Degrade to a narrow
  // window rather than to "the escape hatch is off".
  if (start < 0) start = Math.max(0, index - SENTENCE_FALLBACK);
  if (end - start > 2 * SENTENCE_FALLBACK) end = Math.min(end, after + SENTENCE_FALLBACK);
  return text.slice(start, end);
}

/** Every index at which `signal` matches, using the same rule `has()` uses. */
function matchIndices(haystack, needle) {
  const out = [];
  if (!needle) return out;
  const n = needle.toLowerCase();
  if (/[^a-z0-9]/.test(n)) {
    for (let i = haystack.indexOf(n); i >= 0; i = haystack.indexOf(n, i + 1)) out.push(i);
    return out;
  }
  // Single token: word-boundary, exactly as has() does. indexOf would return an EARLIER
  // in-word occurrence, "devops" inside "devopsdays", and hand sentenceAround a position
  // in a sentence that never contained the real match.
  const re = new RegExp(`(?:^|[^a-z0-9])(${n})(?:[^a-z0-9]|$)`, 'g');
  let m;
  while ((m = re.exec(haystack)) !== null) {
    out.push(m.index + m[0].indexOf(m[1]));
    re.lastIndex = m.index + 1;
  }
  return out;
}

/**
 * Does this signal fire, once its own sentence has been allowed to cancel it?
 *
 * Added 2026-08-08 after the `stem-degree-required` rule turned out to be reading half a
 * sentence. Two Zscaler reqs say "paired with a BS/MS in a STEM field, **marketing**, or a
 * related discipline" and two NVIDIA reqs say "...**or equivalent experience**". The rule
 * matched "bs/ms in a stem", charged -25 for a minimum qualification she cannot meet, and
 * the same sentence was explicitly offering her the marketing degree she has. A penalty for
 * a requirement the posting does not actually impose is the most expensive kind of wrong
 * here: it removes a role from her list and nothing ever reports that it did.
 */
function signalFires(target, signal, escapes) {
  if (!has(target, signal)) return false;
  if (!escapes?.length) return true;
  const hits = matchIndices(target, signal);
  if (!hits.length) return true;
  // Fire unless EVERY occurrence is exempted. Checking only the first made the verdict a
  // function of paragraph order: a posting whose Preferred section says "a STEM degree,
  // marketing, or any discipline" and whose Minimum Qualifications say "a STEM degree is
  // required, no substitutions" took zero penalty, and swapping the two paragraphs flipped
  // it. Employers routinely state the same degree line in both blocks.
  return hits.some(i => {
    // Only the TAIL counts, the part of the sentence after the requirement itself.
    //
    // An exemption is offered after the thing it exempts: "a BS/MS in a STEM field,
    // marketing, or a related discipline". Searching the whole sentence let the escape be
    // decided by the job-function word instead. Zscaler's "5 years of experience in
    // product marketing … paired with a BS/MS degree or equivalent in a STEM field" states
    // a requirement with NO non-technical alternative, and the leading "product marketing"
    // cancelled it. Across the in-box corpus 14 of 27 escapes were being decided by a bare
    // marketing/business token sitting in front of the degree phrase, and the two roles
    // the hatch does rescue correctly were right for the wrong reason.
    const sentence = sentenceAround(target, i, signal.length);
    const tail = sentence.slice(sentence.indexOf(signal.toLowerCase()) + signal.length);
    const scope = tail || sentence;
    return !escapes.some(e => scope.includes(e.toLowerCase()));
  });
}

function penaltyScore(titleLower, bodyLower, profile) {
  let total = 0;
  let fatal = false;
  const reasons = [];
  const fatalReasons = [];
  for (const d of profile.disqualifiers ?? []) {
    const target = d.match_in === 'title' ? titleLower : `${titleLower}\n${bodyLower}`;
    if ((d.signals ?? []).some(s => signalFires(target, s, d.unless_nearby))) {
      total -= d.penalty;
      reasons.push(d.reason);
      if (d.penalty >= 100) { fatal = true; fatalReasons.push(d.reason); break; }
    }
  }
  return { pts: clamp(total, -100, 0), reasons, fatal, fatalReasons };
}

/** The reason this client gave for never seeing an employer, or null. An entry is a name, or { name, why }; names match whole, by engine/lib/employer-name.mjs. */
export function employerExcluded(j, profile) {
  for (const x of profile?.excluded_employers ?? []) {
    const name = typeof x === 'string' ? x : x?.name;
    if (sameEmployer(name, j?.company) || sameEmployer(name, j?.company_id)) return `${name} is on your never-show list${x?.why ? ` (${x.why})` : ''}`;
  }
  return null;
}

function freshnessScore(firstSeenISO, profile, nowISO) {
  const now = nowISO ? Date.parse(nowISO) : Date.now();
  const table0 = profile.freshness?.bonus_days?.['0'] ?? 15;
  // No sighting means recordSightings has not run for this job, which on the normal path
  // cannot happen. Award the same as a same-day sighting rather than an arbitrary 4, and
  // say plainly that it is unmeasured instead of asserting it was "first seen today".
  if (!firstSeenISO) return { pts: table0, days: null, note: 'age unknown, no sighting on record' };
  const days = Math.max(0, Math.floor((now - Date.parse(firstSeenISO)) / 864e5));
  const table = profile.freshness?.bonus_days ?? {};
  const keys = Object.keys(table).map(Number).sort((a, b) => a - b);
  let pts = 0;
  for (const k of keys) if (days <= k) { pts = table[String(k)]; break; }
  return { pts, days, note: days === 0 ? 'posted//seen today, apply now' : `${days}d since first seen` };
}

function companyScore(company) {
  let pts = 4;
  const notes = [];
  if (company?.tier === 1) { pts += 4; notes.push('tier-1 target'); }
  else if (company?.tier === 2) { pts += 2; notes.push('tier-2 target'); }
  if (company?.benefits_verified) { pts += 2; notes.push('benefits verified'); }
  if (company?.parental_leave_note) { pts += 2; notes.push(`parental leave: ${company.parental_leave_note}`); }
  return { pts: clamp(pts, 0, 10), notes };
}

/**
 * Score one job across every track. Returns the best track plus the full matrix.
 *
 * @param {object} j        normalised Job
 * @param {object} profile  candidate profile JSON
 * @param {object} company  registry entry
 * @param {string} firstSeen ISO date this job id was first observed
 */
export function scoreJob(j, profile, company, firstSeen, nowISO) {
  const titleLower = (j.title || '').toLowerCase();
  const bodyLower = (j.description || '').toLowerCase();
  const all = `${titleLower}\n${bodyLower}`;

  const penalty = penaltyScore(titleLower, bodyLower, profile);
  // Two settings a client may add to the profile; a profile without them is scored exactly as before.
  const credentials = credentialVerdict(j.title, j.description, profile);
  const never = employerExcluded(j, profile);
  if (never || credentials?.pts) {
    const why = [...(never ? [never] : []), ...credentials?.reasons ?? []];
    penalty.pts = clamp(penalty.pts + (never ? -100 : credentials.pts), -100, 0);
    penalty.reasons.push(...why);
    if (never || credentials.fatal) { penalty.fatal = true; penalty.fatalReasons.push(...why); }
  }
  const level = levelScore(titleLower, bodyLower, profile);
  // The words of the work, with the health plan taken out: "healthcare" beside "dental and vision" is not the industry.
  const work = withoutBenefits(all);
  const workBody = withoutBenefits(bodyLower);
  const edge = bonusScore(work, profile.differentiators, 20);
  const delight = bonusScore(work, profile.delight_signals, 8);
  const comp = companyScore(company);
  // Threaded from scout so the whole run shares one clock: fetching, sighting, scoring,
  // digest naming and persistence all agreed except scoring, which read the wall clock
  // and made a run non-reproducible across a midnight boundary.
  const fresh = freshnessScore(firstSeen, profile, nowISO);

  // California SB 1162 means most in-box postings publish a real band. Read it.
  const band = extractCompBand(j.description) || (j.compensation ? extractCompBand(j.compensation) : null);
  const compv = compVerdict(band, profile);
  const deadline = deadlineScore(bodyLower, nowISO);

  // A track may be gated on a STATED LANGUAGE REQUIREMENT (`requires_language`, lib/language-seat.mjs). Detected once per
  // language, from the raw title and body. A track whose gate is not met scores 0 and can never win: the language is the
  // seat's definition, so vocabulary alone ("Brazil" in a pay table) must not manufacture it. `fit.languages` records the
  // detection for every consumer (the /top20 table, the kit brief) so none of them re-derives it differently.
  const languages = {};
  for (const track of profile.tracks ?? []) {
    const id = track.requires_language;
    if (id && !(id in languages)) languages[id] = languageSeatFor(id, j.title, j.description, profile);
  }

  const perTrack = (profile.tracks ?? []).map(track => {
    const seat = track.requires_language ? languages[track.requires_language] : null;
    if (track.requires_language && !seat?.required) {
      // Every component is present (the suite asserts `breakdown[k].pts` on every track entry) but compact: this entry sits on EVERY
      // scored row, and a full breakdown would add about a kilobyte to each in a data file committed on every sweep.
      // `level.out_of_band` is real, because the rescue band reads it from every entry.
      return {
        track: track.id, raw: 0, label: track.label, resume: track.resume, priority: track.priority, score: 0,
        breakdown: {
          language: { applicable: false, language: track.requires_language, mentioned: Boolean(seat?.mentioned), preference_only: Boolean(seat?.preference_only) },
          title: { pts: 0, band: 'none', hit: null }, body: { pts: 0, hits: [] },
          level: { pts: 0, notes: [], years_required: level.years_required, years_top: level.years_top, out_of_band: level.out_of_band },
          edge: { pts: 0, hits: [] }, delight: { pts: 0, hits: [] }, company: { pts: 0, notes: [] }, fresh: { pts: 0, days: fresh.days, note: null },
          penalty: { pts: 0, reasons: [] }, comp: { pts: 0, flag: null, note: null }, deadline: { pts: 0, date: null, passed: false, note: null },
          track_ev: { pts: 0, note: null },
        },
      };
    }
    // A language requirement makes a seat a MEMBER of the track; it earns title credit only when the TITLE names the language,
    // because then the language is the job ("AI Tutor, Portuguese", "Language Analyst - Portuguese (Brazil) Speakers"). A seat
    // that states the requirement only in its body ("High proficiency in Portuguese is required to communicate with
    // stakeholders in Brazil", under a "Data Center Site Acquisition Manager" title) keeps the ordinary title gate, so the
    // requirement alone cannot lift an unrelated function into her apply band (measured on the TikTok data center posting,
    // 2026-11-03: 76 with body credit, against a function score of 50). It still joins the track and inherits the function score.
    const t = seat
      ? (seat.where === 'title' ? { pts: 30, hit: `${variantLabel(seat.variant, track.requires_language, profile)} named in the title`, band: 'exact' }
        : { pts: 0, hit: null, band: 'none' })
      : titleScore(titleLower, track);
    const b = bodyScore(workBody, track);
    // A role whose title names no track at all is noise, however many keywords it sprays.
    const titleGate = t.pts === 0 ? 0.35 : 1;
    // Gated on the title too. A track the req's title does not name at all should not
    // collect its winnability bonus, otherwise every posting anywhere would carry a
    // free +10 on her best track and the component would rank nothing.
    // Round the gated components ONCE, and build both the raw sum and the printed
    // breakdown from the same numbers. Previously raw used the unrounded gated values while
    // the breakdown printed Math.round of each independently, so 109 of 708 job×track
    // breakdowns did not add up to the score they were shown beside. Only non-best tracks
    // were affected, so nothing she reads was wrong, but this module's whole premise is
    // that she can point at the line that is wrong, and a breakdown that does not sum is
    // not something you can point at.
    const titlePts = Math.round(t.pts * titleGate);
    const bodyPts = Math.round(b.pts * titleGate);
    const ev = Math.round(clamp(track.ev_bonus ?? 7, 0, CAPS.track_ev) * titleGate);
    const raw = titlePts + bodyPts
      + level.pts + edge.pts + delight.pts + comp.pts + fresh.pts + penalty.pts + compv.adjust
      + deadline.pts + ev;
    const total = clamp(Math.round((raw / RAW_MAX) * 100), 0, 100);
    return {
      track: track.id,
      raw: Math.round(raw),
      label: track.label,
      resume: track.resume,
      priority: track.priority,
      score: total,
      breakdown: {
        ...(seat ? { language: { applicable: true, language: track.requires_language, where: seat.where, kind: seat.kind, variant: seat.variant, quote: seat.quote } } : {}),
        title: { pts: titlePts, band: t.band, hit: t.hit },
        body: { pts: bodyPts, hits: b.hits.slice(0, 12) },
        level: {
          pts: level.pts, notes: level.notes, years_required: level.years_required,
          years_top: level.years_top, out_of_band: level.out_of_band,
        },
        edge: { pts: edge.pts, hits: edge.hits },
        delight: { pts: delight.pts, hits: delight.hits },
        company: { pts: comp.pts, notes: comp.notes },
        fresh: { pts: fresh.pts, days: fresh.days, note: fresh.note },
        penalty: { pts: penalty.pts, reasons: penalty.reasons },
        comp: { pts: compv.adjust, flag: compv.flag, note: compv.note },
        deadline: { pts: deadline.pts, date: deadline.deadline, passed: deadline.passed, note: deadline.note },
        track_ev: { pts: ev, note: track.ev_note ?? null },
      },
    };
  });

  // A language-gated track whose gate is met WINS the seat's label: the language requirement is what makes the seat hers
  // to take, whatever the function. But it must never move a score. A Portuguese trust-and-safety seat is exactly as good
  // a trust-and-safety fit as it was before this track existed, so the gated entry INHERITS the best function track's
  // components (and says so in `breakdown.language.inherits_from`) whenever that track scores higher than the language
  // vocabulary alone does. The breakdown therefore still adds up to the score printed beside it, and no band re-cuts.
  const gated = perTrack.filter(x => x.breakdown.language?.applicable);
  if (gated.length) {
    const bestFn = perTrack.filter(x => !x.breakdown.language).sort((a, b) => b.score - a.score || a.priority - b.priority)[0];
    for (const g of gated) {
      // Inherit when the function track scores higher, and ALWAYS for a requirement stated only in the body: that is membership,
      // not a boost, so the seat carries exactly its function score (a language entry's own vocabulary points must not lift it).
      if (bestFn && (bestFn.score > g.score || g.breakdown.language.where === 'body')) {
        const lang = { ...g.breakdown.language, inherits_from: bestFn.track, inherits_label: bestFn.label };
        Object.assign(g, { raw: bestFn.raw, score: bestFn.score, breakdown: { ...bestFn.breakdown, language: lang } });
      }
    }
  }
  perTrack.sort((a, b) => b.score - a.score
    || (b.breakdown.language?.applicable ? 1 : 0) - (a.breakdown.language?.applicable ? 1 : 0)
    || a.priority - b.priority);
  // A language-gated track has no resume of its own: the language decides the seat, the FUNCTION decides the resume
  // (a Portuguese trust-and-safety seat gets the eval-analyst resume, a Brazilian-Portuguese PM seat the PM one).
  // `resume: "by-function"` resolves to the resume of the best-scoring track that is not itself language-gated.
  // The best function track WITH TITLE EVIDENCE. A seat whose title matches no function track at all ("Portuguese Customer Service
  // Representative") has only keyword noise behind its function scores (measured on the first live run: product-management won a
  // 35-to-35 tie), so it falls back to the eval-analyst resume, which carries her multilingual language-data record.
  const byFunction = perTrack.find(x => !x.breakdown.language && x.score > 0 && x.breakdown.title.band !== 'none')?.resume ?? profile.default_resume
    // No default named: the client's highest-priority function track (not the best-scoring one, which here is keyword noise).
    ?? [...(profile.tracks ?? [])].sort((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity)).find(t => !t.requires_language && t.resume && t.resume !== 'by-function')?.resume
    ?? null;
  for (const x of perTrack) if (x.resume === 'by-function') x.resume = byFunction;
  const best = perTrack[0];

  return {
    score: best?.score ?? 0,
    track: best?.track ?? null,
    track_label: best?.label ?? null,
    resume_variant: best?.resume ?? null,
    fatal: penalty.fatal,
    fatal_reasons: penalty.fatalReasons,
    years_required: level.years_required,
    comp_band: band,
    comp_note: compv.note,
    comp_flag: compv.flag,
    application_deadline: deadline.deadline,
    deadline_passed: deadline.passed,
    tracks: perTrack,
    languages,
    ...(credentials ? { credentials: credentials.found } : {}),
    why: explain(best, j, fresh, compv, profile),
    concerns: concerns(best, level, penalty, compv, deadline, profile),
  };
}

/** Two or three plain sentences the candidate can read in the digest without decoding a rubric. */
function explain(best, j, fresh, compv, profile = null) {
  if (!best) return [];
  const out = [];
  const b = best.breakdown;
  if (compv?.flag === 'in_band' || compv?.flag === 'high_band') out.push(compv.note);
  const article = b.title.band === 'exact' ? 'an' : 'a';
  if (b.language?.applicable) {
    const level = clientLanguages(profile)[b.language.language]?.level;
    out.push(`The posting requires ${variantLabel(b.language.variant, b.language.language, profile)}${b.language.kind === 'alternative' ? ' (as one of two accepted languages)' : ''}${level ? `, which is ${level} for you` : ''}: "${b.language.quote}"`);
    // When the entry inherited a function track's components, the title line describes THAT track, by name.
    if (b.language.inherits_from && b.title.hit) out.push(`Title is ${article} ${b.title.band} match for your ${b.language.inherits_label} track ("${b.title.hit}").`);
  } else if (b.title.hit) out.push(`Title is ${article} ${b.title.band} match for your ${best.label} track ("${b.title.hit}").`);
  if (b.edge.hits.length) out.push(`Asks for exactly what you have that others don't: ${b.edge.hits.join('; ')}.`);
  if (b.body.hits.length >= 4) out.push(`The description leans on ${b.body.hits.slice(0, 6).join(', ')}.`);
  for (const n of b.level.notes) if (!n.adverse) out.push(`This one ${n.text}.`);
  if (fresh.days === 0 || fresh.days === 1) out.push(`Brand new: ${fresh.note}. Early applicants get read.`);
  if (b.delight.hits.length) out.push(`Perks you care about: ${b.delight.hits.join('; ')}.`);
  return out;
}

function concerns(best, level, penalty, compv, deadline, profile = null) {
  const out = [...penalty.reasons];
  // First, because it is the only concern that can make the whole application worthless.
  if (deadline?.passed || deadline?.malformed) out.unshift(deadline.note);
  if (compv?.flag === 'below_floor') out.push(compv.note);
  // A variant of the required language the client does not speak natively carries the client's own caution (profile "languages").
  if (best?.breakdown?.language?.applicable) {
    const lang = best.breakdown.language;
    const caution = (clientLanguages(profile)[lang.language]?.variants ?? []).find(v => v.id === lang.variant)?.concern;
    if (caution) out.push(caution);
  }
  if (best) {
    if (best.breakdown.title.band === 'adjacent') out.push('Title is adjacent rather than a direct hit, so the resume has to bridge it.');
    if (best.breakdown.body.hits.length < 3) out.push('Thin keyword evidence in the description, so read the JD before committing.');
  }
  out.push(...level.notes.filter(n => n.adverse).map(n => n.text));
  return [...new Set(out)];
}

/**
 * jd.mjs, read what a job description actually ASKS FOR.
 *
 * Everything else in this engine reads a JD for *scoring*: does this text contain the
 * words that make it a match. That is the right question for ranking and the wrong one
 * for tailoring. The tailoring brief was being built out of the scorer's keyword hits, 
 * "the description leans on: positioning, messaging, go-to-market", which tells the
 * writer what the RUBRIC noticed, not what the hiring manager wrote down as the bar.
 *
 * So this module does the other job: it pulls out the employer's own stated
 * qualifications, split into what they call required and what they call preferred, in
 * their own words and their own order. That is the raw material for the two things that
 * decide whether a resume gets a call, mirroring the required-skill vocabulary
 * (`skills-based-screening`), and an honest map of hit-versus-miss (`gap-analysis`).
 *
 * ─────────────────────────────────────────────────────────────────────────────────────
 * REWRITTEN 2026-08-09. The first version was built from imagined heading names and
 * matched almost nothing real. Two independent review lenses found the same defect:
 *
 *   the alternation was `\b(?:…|qualification|requirement|…)\b`, all SINGULAR, so the
 *   trailing \b failed on every plural, **"Minimum Qualifications" did not match**, nor
 *   "Basic Qualifications:", "Qualifications", or "Requirements". `responsibilit` was a
 *   prefix stem inside the same \b, so it could never match "Responsibilities" either.
 *
 * The consequence was the exact inversion this module exists to prevent. "Preferred
 * Qualifications" also failed to match on the plural, so on some postings the *only*
 * list that survived was a preferred one, `structured` went true on it alone, and the
 * brief printed nice-to-haves under the caption "a miss here is not a disqualification"
 * while instructing the writer to work a required list that was never printed. Twenty-one
 * postings in the corpus did that, eight of them at or above the referral bar.
 *
 * The classifier is now built from the headings that are ACTUALLY in the corpus, counted:
 * "key responsibilities" 27 · "minimum qualifications" 13 · "what we need to see" 11
 * (NVIDIA) · "ways to stand out from the crowd" 10 (NVIDIA) · "qualifications" 10 ·
 * "preferred qualifications" 10 · "we prefer" 7 (Waymo) · "job description/preferred
 * qualifications" 8 (KLA) · "education and experience required" 6 (HPE) · and so on.
 * Guessing this vocabulary was the mistake; it is cheap to measure and it is measured now.
 *
 * Deliberately conservative in what it CLAIMS. It reports what it can find and says
 * nothing when it cannot, a brief that silently invents a requirements list is worse
 * than one admitting the posting is unstructured prose, because the writer would tailor
 * against the invention. `required_missing` exists so the caller can be loud about the
 * one case that used to look like a complete answer.
 *
 * A frequency-ranked `keyPhrases` helper was written here and removed before shipping.
 * It only ranked capitalised runs, so it returned nothing on most postings and a bare
 * "product marketing (3)" on the rest. The employer's required-qualification lines are
 * already their own vocabulary, verbatim and in their own order, which is strictly better
 * raw material for mirroring than a frequency list, and a weak ranking is worse than
 * none here, because keyword-stuffing off a noisy list is the exact 2026 ATS failure mode
 * the `skills-based-screening` skill exists to prevent.
 */

/** Headings are short. A colon-terminated line may be longer and still be one. */
const MAX_HEADING = 80;
const MAX_HEADING_WITH_COLON = 200;

const APOS = "(?:'|’)";

/**
 * KLA writes "Job Description/Preferred Qualifications" over a list of pure job duties.
 * It contains "Preferred", so it has to be tested BEFORE the preferred rule or nine
 * postings file their day-to-day as optional qualifications she may or may not have.
 */
const COMBINED_DUTIES = /\b(?:job|role|position)\s+description\b/i;

const PREFERRED = new RegExp([
  '\\bpreferred\\b', '\\bnice[- ]to[- ]haves?\\b', '\\bbonus points\\b', '\\bdesired\\b',
  '\\beven better\\b', '\\ba plus\\b', `\\bideally you\\b`, '\\bwe prefer\\b',
  '\\bstand out\\b', '\\bgood to have\\b', '\\bwould be great\\b',
  // Every one of these says optional in a word REQUIRED does not know, and each is a real
  // heading in the corpus sitting over a bare `qualifications` / `experience` noun, so
  // without them the REQUIRED fallback catches the heading and files the whole list as a
  // hard bar. Adobe writes "Bonus Qualifications"; HP writes "Education & Experience
  // Recommended", which is HP explicitly saying not-required, on two live reqs.
  '\\bbonus\\s+(?:qualifications?|skills?|experience)\\b',
  '\\brecommended\\b', '\\bdesirable\\b', '\\bpluses\\b', '\\bextra credit\\b',
  '\\badditional\\s+(?:qualifications?|skills?|experience)\\b',
  // Found by the 2026-10-24 stress test over the committed corpus: each of these opened a
  // preferred list that was filed as REQUIRED because the heading was not recognised at all
  // (servicenow "Helpful Experience" and "What Sets Great Candidates Apart", rubrik "It is helpful,
  // but not required to have", and the synthetic "Great to have"). A bare "Bonus" counts only on
  // its own line: "Salary and Bonus" is a compensation heading.
  '\\bgreat to have\\b', '\\bsets? (?:you|great candidates|candidates) apart\\b', '\\bhelpful\\b',
  '\\bnot required\\b', '\\badvantag(?:e|eous)\\b', '\\bmay also have\\b', '^\\s*bonus\\s*:?\\s*$',
].join('|'), 'i');

const REQUIRED = new RegExp([
  // The plural is the common case. `s?` after the noun, INSIDE the boundary.
  '\\bqualifications?\\b', '\\brequirements?\\b', '\\bmust[- ]haves?\\b',
  '^required\\b', '\\brequired\\b\\s*$',
  `\\bwhat we need to see\\b`,
  `\\bwhat you${APOS}?ll bring\\b`, '\\bwhat you will bring\\b', '\\bwhat you bring\\b',
  `\\bwhat you${APOS}?ll need\\b`, '\\bwhat you need to succeed\\b',
  `\\bexperience you${APOS}?ll need\\b`,
  '\\beducation (?:and|&) experience\\b', '\\bknowledge (?:and|&) skills\\b',
  '\\byou have\\b', '\\babout you\\b', '\\bwho you are\\b',
  `\\bwe${APOS}?re looking for\\b`, '\\bwe are looking for\\b',
  '\\byour experience\\b', '\\bskills? (?:and|&) experience\\b',
  // "Minimum" / "Basic" / "Required" on a line of their own are how a page labels the list.
  '^\\s*(?:minimum|basic|required)(?:\\s+(?:experience|requirements?))?\\s*:?\\s*$',
].join('|'), 'i');

const RESPONSIBILITY = new RegExp([
  // `responsibilit` was a prefix stem inside \b…\b and could never match. Inflected now.
  '\\bresponsibilit(?:y|ies)\\b',
  '\\byou will\\b', `\\bwhat you${APOS}?ll do\\b`, '\\bwhat you will do\\b',
  `\\bwhat you${APOS}?ll be doing\\b`, '\\bwhat you will accomplish\\b',
  '\\bthe role\\b', '\\bin this role\\b', '\\bday[- ]to[- ]day\\b', `\\bwhat you${APOS}?ll own\\b`,
].join('|'), 'i');

/**
 * Headings that end a qualification list. Only these, and colon-terminated unknowns, 
 * close a section.
 *
 * The original closed the bucket on ANY unrecognised heading, which is backwards for this
 * corpus: a bare short line inside a bullet run is far more often a stray than a section
 * break, and closing on it drops every bullet after it. A real section break announces
 * itself with a colon or is one of these.
 *
 * "Interpersonal Skills" (15 occurrences) was originally read as the stray-line case and
 * is not one, it is a rung of the HP / Applied Materials competency ladder below, which
 * is why it now ends a section instead of being ignored.
 */
const SECTION_END = new RegExp([
  '\\bbenefits?\\b', '\\bcompensation\\b', '\\bpay (?:range|transparency)\\b',
  '\\bsalary\\b', '\\bequal (?:opportunity|employment)\\b', '\\beeo\\b',
  '\\babout (?:us|the company|the team)\\b', '\\bwhy (?:join|work)\\b',
  '\\bour (?:values|mission|culture|benefits)\\b', '\\bhow to apply\\b',
  '\\bapplication (?:process|deadline)\\b', '\\bdisclaimer\\b',
  '\\baccommodations?\\b', '\\bprivacy\\b', '\\bperks\\b',
  // Benefit and logistics sections that followed a list and were filed under it (measured:
  // 53 corpus postings carry "What we offer", 124 benefit bullets landed in required or preferred).
  '\\bwhat we offer\\b', "\\bwhat(?:'|\u2019)?s in it for you\\b", '^\\s*locations?\\s*:?\\s*$',
  // The HP / Applied Materials career-level competency ladder. These are graded boilerplate
  // describing the LEVEL, not qualifications this employer is asking a candidate to have,
  // and each appears 14-15 times across the corpus, the same block, verbatim, per req.
  // Without them "Knowledge & Skills" opens `required` and nothing closes it, so HP's
  // generic skills taxonomy lands on her checklist: hp:3165285 rendered 36 required
  // checkboxes, 26 of them items like "Kanban Principles" and "Lean Manufacturing" on a
  // PMM req. A brief that confidently wrong is worse than the empty one master produced,
  // and the paragraph under it tells her to mirror their nouns into her resume.
  // Anchored, because "impact" and "leadership" as substrings are ordinary JD words.
  '^\\s*impact\\s*:?\\s*$', '^\\s*complexity\\s*:?\\s*$', '^\\s*leadership\\s*:?\\s*$',
  '^\\s*problem solving\\s*:?\\s*$', '^\\s*interpersonal skills\\s*:?\\s*$',
  '^\\s*functional knowledge\\s*:?\\s*$', '^\\s*business expertise\\s*:?\\s*$',
  '^\\s*cross-org skills\\s*:?\\s*$', '^\\s*impact (?:&|and) scope\\s*:?\\s*$',
  '^\\s*example work\\s*:?\\s*$',
  // Workday/Adobe posting-metadata fields that trail the description.
  '^\\s*additional information\\s*:?\\s*$', '^\\s*state-specific notices\\s*:?\\s*$',
  '^\\s*application window notice\\s*:?\\s*$', '^\\s*expected pay range\\s*:?\\s*$',
  '^\\s*fair chance ordinances\\s*:?\\s*$',
].join('|'), 'i');

const BULLET = /^\s*(?:[•·▪◦‣∙●○■□*\-–\u2014]|\(?\d{1,2}[.)])\s+/;
/** A bullet glyph alone on its own line, an empty list item, not a heading. */
const EMPTY_BULLET = /^[•·▪◦‣∙●○■□*\-–\u2014\s]+$/;

/**
 * A bare noun-phrase label: "Kanban Principles", "Sprint Planning", "Automation". Four
 * words or fewer, no terminal punctuation, no verb or pronoun to make it a statement.
 */
const TAXONOMY_ITEM = /^(?!.*\b(?:you|your|we|our|ability|experience|years?|degree|proficien\w+|knowledge of|demonstrated|strong|excellent|working)\b)[A-Z][^.!?;:]{2,44}$/;
function isTaxonomyItem(s) {
  return TAXONOMY_ITEM.test(s) && s.split(/\s+/).length <= 4;
}

/**
 * Strip runs of bare taxonomy labels from an extracted list.
 *
 * HP and Applied Materials append a graded competency vocabulary, "Agile Methodology",
 * "Lean Manufacturing", "Scrum (Software Development)", under the same "Knowledge &
 * Skills" heading that HPE uses for its real, prose-written requirements. The heading
 * cannot tell them apart; the items can. hp:3165285 rendered 36 required checkboxes, 19 of
 * them from this vocabulary, on a PMM req.
 *
 * A RUN is required, and it is deliberately long. One or two short label-shaped bullets
 * are ordinary requirements ("Fluent Spanish", "Salesforce"); five in a row is a taxonomy
 * dump. Dropping a real requirement is the worse error, so the threshold is set where no
 * posting in the committed corpus loses a genuine line.
 */
/** A degree ladder or a years-of-experience bar, written as prose rather than a bullet. */
const DEGREE_OR_YEARS = /\b(?:\d+\s*\+?\s*(?:-|–|to)?\s*\d*\s*years?\b|bachelor|master|doctorate|phd|b\.?s\.?\b|m\.?s\.?\b|mba|degree)\b/i;

const TAXONOMY_RUN = 5;
function stripTaxonomy(items) {
  const keep = new Array(items.length).fill(true);
  let start = 0;
  for (let i = 0; i <= items.length; i++) {
    if (i < items.length && isTaxonomyItem(items[i])) continue;
    if (i - start >= TAXONOMY_RUN) for (let k = start; k < i; k++) keep[k] = false;
    start = i + 1;
  }
  return items.filter((_, i) => keep[i]);
}

const LIST_HEADING_OPENER = /^\s*(?:(?:preferred|nice[- ]to[- ]haves?|bonus(?: points)?|desired|desirable|great to have|good to have|additional|minimum|basic|required)\s+(?:qualifications?|requirements?|skills?|experience|attributes?)\b|nice[- ]to[- ]haves?\b\s*[.!]?\s*$|(?:preferred|bonus|desired)\s*[.!]?\s*$)/i;

function isHeading(line) {
  if (!line) return false;
  const colon = /:\s*$/.test(line);
  if (colon) return line.length <= MAX_HEADING_WITH_COLON;
  // A short line that OPENS with a list-heading phrase counts even with end punctuation or a long
  // parenthetical ("Preferred qualifications.", "Nice to haves!", "Preferred Qualifications (the
  // following are not required but will strengthen your application)"). Without this a preferred
  // list under such a heading stayed in the REQUIRED bucket that was open above it. ANCHORED to the
  // start of the line and to a heading noun: the first version tested the whole PREFERRED pattern,
  // which contains "a plus", and turned Apple's requirement "BS degree ...; MBA is considered a plus."
  // into a heading that swallowed the real preferred list (caught by the corpus diff, 2026-10-24).
  if (line.length <= 140 && !BULLET.test(line) && LIST_HEADING_OPENER.test(line)) return true;
  if (line.length > MAX_HEADING) return false;
  return !/[.!?]\s*$/.test(line);
}

/**
 * Which bucket does this heading open? `'end'` closes without opening, `null` is unknown.
 *
 * Order is load-bearing:
 *   1. the combined KLA duties heading, which contains "Preferred" but is not one
 *   2. preferred, because "Preferred Qualifications" also matches REQUIRED, testing
 *      required first would bucket every preferred list as a hard requirement, the single
 *      most damaging way to be wrong here: it turns a nice-to-have she is missing into a
 *      disqualification she talks herself out of
 *   3. required
 *   4. responsibilities
 */
export function classify(line) {
  // A list whose source merges minimum and preferred lines (an employer's structured data does)
  // is filed under its own bucket and NEVER as required: the heading carries the literal word
  // UNSPLIT, written by `lib/page-capture.mjs`. See Meta U22, 2026-10-24, where the merged list
  // was read as twelve minimums and was in fact five minimums and ten preferred.
  if (/\bUNSPLIT\b/.test(line)) return 'unsplit';
  // A section the capture knows is NOT a requirement list (about, pay, a team blurb): it closes
  // whatever list was open. A bare trailing colon is not enough: "About you:" still reads as required.
  if (/\bNOT A REQUIREMENT LIST\b/.test(line)) return 'end';
  if (COMBINED_DUTIES.test(line)) return 'responsibilities';
  if (PREFERRED.test(line)) return 'preferred';
  if (REQUIRED.test(line)) return 'required';
  if (RESPONSIBILITY.test(line)) return 'responsibilities';
  if (SECTION_END.test(line)) return 'end';
  return null;
}

/**
 * Split a description into the employer's own stated requirements.
 *
 * @returns {{required: string[], preferred: string[], responsibilities: string[],
 *            structured: boolean, required_missing: boolean}}
 *   `structured: false` means no qualification headings were found and the caller must say
 *   so rather than present an empty list as "this job asks for nothing".
 *   `required_missing: true` means a preferred list was found and a required one was not, 
 *   the case that used to render as a complete answer with only the optional half on it.
 *   `dropped_prose` carries the unbulleted degree/years lines that were seen inside an open
 *   bucket and not captured, so the brief can warn that a complete-looking checklist may be
 *   missing the line that actually gates the application.
 */
/**
 * PARSE RECALL FLOOR: the share of live postings this module must successfully read.
 *
 * ## What the number means, in one sentence
 *
 * Out of every 100 open jobs in `data/jobs.json`, at least 70 must be ones where we could
 * find the employer's OWN list of requirements. Today it is 83.
 *
 * ## Why it matters to her, not just to the code
 *
 * When this module reads a posting successfully, three things work: the tailoring brief
 * quotes the employer's actual bar, the scorer can see a stated years-of-experience or
 * degree requirement, and `/pick` can build a kit that answers what was asked. When it
 * fails, the role is still SCORED and still RANKED, on prose it could not structure. So a
 * low number does not show up as an error. It shows up as her spending an afternoon on an
 * application whose real requirement nobody read.
 *
 * That is the whole reason this is a hard test failure rather than a warning.
 *
 * ## Why it is FIXED at 0.70 and defined here rather than inline in a test
 *
 * It was 0.70, dropped to 0.62 on 2026-08-15 to accommodate a bug, and restored to 0.70 on
 * 2026-08-16 once the bug was actually fixed. That round trip is the argument for pinning it:
 * a floor that moves to accommodate the corpus is not a floor, it is a description, and a
 * description cannot fail. Twice now the number was lowered "temporarily" and twice the
 * lowering nearly outlived the problem it was for.
 *
 * So it lives here, as one exported constant, and the test asserts BOTH that recall clears it
 * AND that the constant is still 0.70. Changing it therefore takes a deliberate edit in two
 * places, which is exactly the amount of friction it deserves.
 *
 * **Do not raise it to sit just under whatever today's reading is.** The headroom is the
 * point: this catches a regression, it does not pin the number.
 */
export const PARSE_RECALL_FLOOR = 0.70;

/**
 * The share of a corpus this module reads successfully, plus the employers dragging it down.
 *
 * Exported so the number is visible in `health.json` on every run, not only when someone runs
 * the test suite. The 2026-08-15 regression sat in the committed corpus for a full day because
 * the only thing watching it was a test nobody had reason to run.
 */
export function parseRecall(jobs) {
  const rows = (jobs ?? []).map(j => ({
    company_id: j.company_id,
    ok: qualifications(j.description ?? '').structured,
  }));
  const byCompany = {};
  for (const r of rows) {
    const b = byCompany[r.company_id] ??= { total: 0, parsed: 0 };
    b.total++;
    if (r.ok) b.parsed++;
  }
  const parsed = rows.filter(r => r.ok).length;
  // Name the employers whose postings we mostly cannot read, worst first. A corpus-wide
  // percentage says something is wrong; this says where.
  const worst = Object.entries(byCompany)
    .filter(([, b]) => b.total >= 3 && b.parsed / b.total < 0.5)
    .sort((a, b) => (a[1].parsed / a[1].total) - (b[1].parsed / b[1].total))
    .map(([id, b]) => ({ company_id: id, parsed: b.parsed, total: b.total }));
  return {
    parsed,
    total: rows.length,
    rate: rows.length ? parsed / rows.length : 0,
    floor: PARSE_RECALL_FLOOR,
    below_floor: rows.length ? (parsed / rows.length) <= PARSE_RECALL_FLOOR : false,
    worst_employers: worst.slice(0, 6),
  };
}

export function qualifications(text) {
  const out = {
    required: [], preferred: [], responsibilities: [], unsplit: [],
    structured: false, required_missing: false, dropped_prose: [],
  };
  if (!text) return out;

  const lines = String(text).split('\n').map(l => l.trim());
  let bucket = null;
  // Per open section: how many bulleted items it produced, and its unbulleted lines. A section
  // with NO bullets at all is a plain-line list, not lead-in prose. Measured 2026-10-07: Apple
  // writes every requirement as its own unbulleted line under "Minimum Qualifications:", so all
  // 67 Apple postings with a full body parsed as "no structured qualification list" and the
  // brief told the writer the posting was prose. When a section does carry bullets, its
  // unbulleted lines stay what they were (lead-ins, with degree/years lines counted as dropped).
  let sectionBullets = 0;
  let sectionPlain = [];
  const flush = () => {
    if (bucket && sectionBullets === 0 && sectionPlain.length >= 2) {
      for (const l of sectionPlain) {
        if (l.length < 8 || l.length > 400) continue;
        // A list item is one statement. A line with a sentence break inside it is a paragraph
        // (an about-the-team intro, a security-screening boilerplate), never a requirement.
        if (/[.!?]["')\]]?\s+[A-Z]/.test(l)) continue;
        // Pay-transparency boilerplate follows the last list on many postings with no heading
        // between them, so it would otherwise land on her checklist as a requirement.
        if (/\$\s?\d|\bsalary\b|\bbase pay\b|compensation (?:range|for this)|pay range/i.test(l)) continue;
        // Recruiting-system tags and application-window notices are not requirements either.
        if (/^#\w|application deadline|accept applications/i.test(l) || /\?$/.test(l)) continue;
        // Posting metadata written as "Key: value" (TikTok: "Employer: TT Commerce ...").
        if (/^(?:employer|type|location|schedule|hours|job id|req(?:uisition)? id|department)\s*:/i.test(l)) continue;
        out[bucket].push(l);
        const k = out.dropped_prose.indexOf(l);
        if (k >= 0) out.dropped_prose.splice(k, 1);
      }
    }
    sectionBullets = 0;
    sectionPlain = [];
  };

  for (const line of lines) {
    if (!line) continue;
    // An empty list item is not a section break. Two of these sit inside a KLA
    // qualification list and were closing it, dropping every bullet that followed.
    if (EMPTY_BULLET.test(line)) continue;

    const bulleted = BULLET.test(line);
    if (!bulleted && isHeading(line)) {
      const kind = classify(line);
      if (kind === 'end') { flush(); bucket = null; continue; }
      if (kind) { flush(); bucket = kind; continue; }
      // Unknown heading: close only if it announces itself as one. A bare short line in
      // the middle of a bullet run is a stray, not a new section.
      if (/:\s*$/.test(line)) { flush(); bucket = null; continue; }
      // A short, period-less line inside a section that has no bullets is a list item that
      // merely LOOKS like a heading ("Experience managing external vendor or workforce
      // partners at scale"), so it joins the plain lines rather than vanishing.
      // It has to read like a statement, though: a real sub-heading ("The opportunity",
      // "THE PERSON", "Why This Role Matters") is short, shouty or a question.
      if (bucket && sectionBullets === 0 && line.length >= 30 && !/\?$/.test(line)
          && line !== line.toUpperCase()) sectionPlain.push(line);
      continue;
    }

    if (!bucket) continue;

    if (!bulleted) {
      // An unbulleted line inside an open bucket is dropped, it is usually a lead-in
      // ("You will bring the following:") and capturing it would put sentence fragments on
      // her checklist. But employers routinely write the ONE gating requirement, degree
      // plus years, as exactly such a line: kla:2532781 loses "Doctorate ... 0 years;
      // Master's ... 3 years; Bachelor's ... 5 years", broadcom:R026547 loses its "BS ...
      // 15+ years or MS ... 13+ years", hpe:1200588 loses "Typically 6+ years".
      //
      // Because bullets exist alongside it, `structured` is true and `required_missing` is
      // false, so the brief renders a clean checklist with no warning and she tailors
      // against a bar that is missing the line most likely to decide whether the
      // application is worth writing. Counting it is the honest half-measure: the writer is
      // told to go read the posting rather than trusting a list that looks complete.
      // (Unless the whole section turns out to have no bullets: see flush() above.)
      sectionPlain.push(line);
      if (DEGREE_OR_YEARS.test(line) && line.length >= 20) out.dropped_prose.push(line);
      continue;
    }

    const item = line.replace(BULLET, '').trim();
    sectionBullets++;
    if (item.length < 8 || item.length > 400) continue;
    out[bucket].push(item);
  }
  flush();

  out.required = stripTaxonomy(out.required);
  out.preferred = stripTaxonomy(out.preferred);

  // An item that says ITSELF it is optional stays out of the required list, whatever heading it sits
  // under. A whole item moves only when it carries an anchored prefix ("Nice to have:", "(Preferred)",
  // "Preferred but not required:") or a suffix marker on a single sentence that states no years or
  // degree ("... is a plus", "... but not required"). A mixed item such as "Bachelor's degree
  // required. A CS major is a plus" stays required: dropping a real requirement is the worse error.
  // Measured on the committed corpus 2026-10-24: 103 postings carried such lines in `required`.
  const PREF_PREFIX = /^\(?\s*(?:nice[- ]to[- ]have|preferred(?:,? but not required)?|bonus|optional)\s*\)?\s*[:\-\u2013)]/i;
  const PREF_SUFFIX = /\b(?:is|are|would be)\s+(?:also\s+)?(?:a\s+)?(?:plus|bonus|nice[- ]to[- ]have|advantage)\b\.?$|\bbut\s+not\s+(?:required|necessary)\b\.?$|\b(?:strongly\s+)?preferred\.?$/i;
  const isPrefItem = i => PREF_PREFIX.test(i) || (PREF_SUFFIX.test(i) && !DEGREE_OR_YEARS.test(i) && !/[.;]\s+\S/.test(i));
  out.preferred.push(...out.required.filter(isPrefItem));
  out.required = out.required.filter(i => !isPrefItem(i));

  out.structured = out.required.length > 0 || out.preferred.length > 0;
  out.required_missing = out.preferred.length > 0 && out.required.length === 0;
  return out;
}

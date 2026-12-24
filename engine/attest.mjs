#!/usr/bin/env node
/**
 * attest.mjs, the fabrication tripwire.
 *
 *   node attest.mjs applications/2026-08-01-ebay-.../resume.md
 *   node attest.mjs --all              check every generated artifact
 *
 * Exit 0 = clean. Exit 1 = something in this artifact makes a factual claim that is
 * not in her attested evidence, and it names the token.
 *
 * Why this is code and not an instruction
 * ---------------------------------------
 * "Never fabricate" appears in six agent files and four skills in this repo, and every
 * one of them is a request. A request is not a guarantee, the failure mode of a
 * language model writing a resume is not malice, it is a plausible number that rounds
 * 90-95% to "over 95%", or turns "ran the open houses that supported peer agents'
 * sales" into "closed 12 deals". Those survive review because they read correctly.
 *
 * She has to be able to defend every line of this in a room, live. So the check runs
 * in code, on the bytes that are about to ship, and it fails the build.
 *
 * What it checks
 *   numbers        every figure, percentage and dollar amount must appear in the
 *                  evidence bank, or be a year present in her real history
 *   employers      no company name she has not worked for, presented as employment
 *   credentials    no degree or institution outside her real education record
 *   forbidden      the explicit `never_claim` list, matched loosely enough to catch
 *                  a paraphrase
 *
 * What it deliberately does not check: prose quality, tone, or whether the framing is
 * good. Those are judgment, and judgment belongs to the review step.
 */

import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { KIT_FILES, kitRelPath, kitPath, APPLICATIONS_DIR_REL } from './lib/paths.mjs';
import { readFileSync } from 'node:fs';
import { proposalProblems, unconfirmed } from './lib/proposals.mjs';

/**
 * The client's own claim rules (`claim-rules.json` in the client's kit folder): the claims its evidence bank rules out, the
 * named clients of an attested employer that are not employers, and the place names on its record that read like a company.
 * The checks below are the toolkit's; WHAT they forbid is the client's, so a client without the file gets only the generic
 * checks (2026-12-12: the rules used to be written into this file for client 1).
 */
export function loadClaimRules(file = kitPath(KIT_FILES.claimRules)) {
  const raw = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const rx = r => new RegExp(r.pattern, r.flags ?? 'i');
  return {
    knownClients: new Set((raw.known_clients_not_employers ?? []).map(x => x.toLowerCase())),
    notACompany: new Set((raw.not_a_company ?? []).map(x => x.toLowerCase())),
    forbidden: (raw.forbidden ?? []).map(r => ({ re: rx(r), on: r.on ?? 'text', token: r.token, why: r.why })),
    band: raw.self_description_band ? { re: new RegExp(raw.self_description_band.pattern, 'gi'), negation: rx({ pattern: raw.self_description_band.negation }), token: raw.self_description_band.token, why: raw.self_description_band.why } : null,
  };
}
const CLAIMS = loadClaimRules();

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

/* ─────────────────────────────────────────────────── build the attested ledger */

function numbersIn(text) {
  const out = new Set();
  const re = /(\d[\d,]*\.?\d*)\s*(%|percent|k\b|x\b)?/gi;
  let m;
  while ((m = re.exec(String(text))) !== null) {
    const n = m[1].replace(/,/g, '');
    if (!n || n === '.') continue;
    out.add(n);
    out.add(m[1]);                       // comma form too
    if (m[2]) out.add(`${n}${m[2].toLowerCase()}`);
  }
  return out;
}

/** The size word after a figure, as a multiplier: "$12M", "$12 million" and "12,000,000" are the same amount. */
const SCALE = { k: 1e3, thousand: 1e3, m: 1e6, mm: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 };
const scaleOf = word => SCALE[String(word ?? '').toLowerCase()] ?? 1;

/**
 * Every amount of MONEY a text states, with its size word applied: "$12M" and "a 12 million dollar budget" -> 12000000. A figure with
 * no dollar sign or word beside it is not money: "250,000 impressions" must not attest "$250k in sales".
 */
function amountsIn(text) {
  const out = new Set();
  for (const m of String(text).matchAll(/(\$\s?)?(\d[\d,]*(?:\.\d+)?)[\s-]?(k|mm?|bn?|thousand|million|billion)?\b([\s-]?(?:dollars?|usd)\b)?/gi)) {
    if (!m[1] && !m[4]) continue;
    out.add(Math.round(Number(m[2].replace(/,/g, '')) * scaleOf(m[3])));
  }
  return out;
}

async function buildLedger(bank) {
  // A statement the session proposed and nobody confirmed is not evidence, whatever number it holds.
  const open = unconfirmed(bank);
  if (open.length) throw new Error(`the evidence bank holds ${open.length} statement(s) nobody has confirmed: ${open.map(x => `${x.key} ("${x.found}")`).join(', ')}. Confirm the wording and the number with the candidate, or take it out.`);
  const allowed = new Set();
  const amounts = new Set();

  // Every number that appears anywhere in the attested evidence.
  for (const [k, v] of Object.entries(bank.evidence_bank ?? {})) {
    if (k === 'never_claim' || k.startsWith('$')) continue;
    for (const n of numbersIn(v)) allowed.add(n);
    for (const n of amountsIn(v)) amounts.add(n);
  }
  // Real employment and education dates contribute their YEAR only. Adding the whole
  // date string let "2018-12" quietly whitelist the number 12, which is exactly the
  // kind of leak that makes a tripwire useless.
  const addYear = d => { const m = String(d ?? '').match(/\b(19|20)\d{2}\b/); if (m) allowed.add(m[0]); };
  for (const w of bank.work_history ?? []) { addYear(w.start); addYear(w.end); }
  for (const e of bank.education ?? []) { addYear(e.start); addYear(e.end); }
  // Years are whitelisted so real date ranges pass. They are added as BARE tokens only, 
  // `claimShaped` above means "2,015 users" or "150%" cannot ride in on a year lookalike.
  for (let y = 2008; y <= new Date().getFullYear() + 1; y++) allowed.add(String(y));
  // Tenure arithmetic she can defend (see <client folder>/01, §Tenure recomputed).
  for (const n of ['8', '9', '2', '3', '1', '0']) allowed.add(n);

  const employers = new Set((bank.work_history ?? []).map(w => normName(w.company)));
  const schools = new Set((bank.education ?? []).map(e => normName(e.school)));

  return { allowed, amounts, employers, schools, never: bank.evidence_bank?.never_claim ?? [] };
}

/* ──────────────────────────────────────────────────────────────── the checks */

// Ordinary prose numbers that carry no factual claim, but ONLY when they are bare.
// "10" in "10 years" is prose; "10x" and "100%" are exactly the round, inflated figures
// this file exists to catch, and they were on the free list.
const HARMLESS = new Set(['1', '2', '3', '4', '5', '0', '10', '100', '24', '7', '2026', '2025']);
/** A figure carrying %, x or $ is making a claim, whatever its digits. */
const claimShaped = raw => /[%x]|percent|\$/i.test(raw);

function checkNumbers(text, ledger, employerFigures) {
  const problems = [];
  // Only figures that read as a claim: a percentage, a dollar amount, a multiplier,
  // a thousands-separated count, or a length of time. Days, weeks, hours and minutes joined years and months on 2026-12-24: "cut the
  // close from 9 days to 5" and "saved 300 hours" are how finance and operations results are written, and both passed unread.
  // A percentage may be written out and may carry a decimal (2026-12-24: "73 percent" passed unread, and an attested "4.5%" was
  // read as "5%" and refused), and a dollar amount carries its size word, because $12 million and $12 billion are different claims.
  const re = /(\$\s?[\d,]+(?:\.\d+)?(?:[\s-]?(?:[Tt]housand|[Mm]illion|[Bb]illion|THOUSAND|MILLION|BILLION|[Mm][Mm]|[Bb][Nn]|[kKmMbB])\b)?|\d[\d,]*(?:\.\d+)?\s?(?:%|[Pp]ercent\b)|\d[\d,]*(?:\.\d+)?x\b|\d{1,3}(?:,\d{3})+|\b\d+\+?(?:\s*|-)(?:(?:business|working|calendar|consecutive|full|man|person|staff|labou?r|engineer(?:ing)?|analyst)[\s-])?(?:years?|yrs?|months?|weeks?|days?|hours?|hrs?|minutes?)\b)/g;
  let m;
  // The interview page quotes the posting's own demands in rows that say so; the figure still has to be in that posting.
  const quoted = at => /^\| The posting asks: /.test(text.slice(text.lastIndexOf('\n', at) + 1));
  while ((m = re.exec(text)) !== null) {
    const raw = m[1];
    const digits = raw.replace(/[^\d.]/g, '').replace(/\.$/, '');
    const bare = digits.replace(/^0+(?=\d)/, '');
    if (!bare) continue;
    if (employerFigures.has(bare) && quoted(m.index)) continue;

    // A figure carrying a unit is attested by the UNIT-BEARING form, not by its digits.
    //
    // The ledger stores bare numbers, so "~10 followers" in the evidence bank licensed
    // "grew signups 10x", and a stray 100 licensed "100% of target". Those round,
    // inflated multipliers are precisely what the header names as the failure mode: a
    // plausible number that reads correctly and cannot be defended in the room.
    if (claimShaped(raw)) {
      const unit = /%|percent/i.test(raw) ? '%' : /x$/i.test(raw.trim()) ? 'x' : '$';
      // A figure on a line that explicitly labels itself as the EMPLOYER's posted
      // compensation is theirs, not a claim she is making. Her resume records carry
      // "| Comp (posted) | **$116,000 to $167,000** + 15% bonus target |" straight from
      // the req, without this, gating those files reports the employer's own band as
      // fabrication and the gate becomes unusable on exactly the artifacts that ship.
      // Scoped to the line, and only where the line says so.
      const lineStart = text.lastIndexOf('\n', m.index) + 1;
      let lineEnd = text.indexOf('\n', m.index);
      if (lineEnd === -1) lineEnd = text.length;
      const line = text.slice(lineStart, lineEnd);
      // Requires an explicit POSTED marker, not merely comp vocabulary. "salary range"
      // alone let "My salary range expectation is $250,000" exempt itself, her own
      // number, wearing the employer's exemption.
      // "100 percent on site" says where the work is done, not what anyone achieved. Exactly 100, and only when the place ends the
      // phrase: "cut cost 45% remote" and "100% remote adoption" are claims.
      if (unit === '%' && bare === '100' && /^\s*(?:on[- ]?site|in[- ]person|in[- ](?:the[- ])?office|remote)(?=\s*(?:[.,;:)|]|$)|\s+(?:in|at|with|and|from|for|or)\b)/i.test(text.slice(m.index + raw.length, m.index + raw.length + 40))) continue;
      if (/\bposted\b|\bHQ band\b|\bpay (range|scale)\b/i.test(line)) continue;
      if (unit === '$') {
        // Employer-published figures stay exempt; her own dollar claims must be attested.
        if (employerFigures.has(bare)) continue;
        const size = raw.match(/([a-z]+)$/i)?.[1];
        if (ledger.allowed.has(bare) && (!size || ledger.amounts.has(Math.round(Number(bare) * scaleOf(size))))) continue;
        // Attested in full and shortened on the page: "3,000,000" in the evidence, "$3M" on the resume.
        if (size && ledger.amounts.has(Math.round(Number(bare) * scaleOf(size)))) continue;
      } else if (ledger.allowed.has(`${bare}${unit}`) || (unit === '%' && ledger.allowed.has(`${bare}percent`))) {
        continue;
      }
      problems.push({ kind: 'number', token: raw.trim(), why: `this figure is not in the attested evidence bank (a "${unit}" claim must be attested with its unit, not just its digits)` });
      continue;
    }

    if (HARMLESS.has(bare)) continue;
    // The calendar and our own page-check window are not claims about anyone: "full-time (40 hours a week)", "times 52 weeks", "the
    // 36-hour window". Only in those exact settings, because "saved 40 hours a week" is a claim.
    const before = text.slice(Math.max(0, m.index - 20), m.index);
    const after = text.slice(m.index + raw.length, m.index + raw.length + 40);
    if (/(?:full[- ]time \(?|\btimes )$/i.test(before) && /^(?:40 hours|52 weeks)$/i.test(raw)) continue;
    // A form's "At least 40 hours a week" says how much work is wanted; "at least 40 hours a week removed from the close" is a claim.
    if (/(?:^|\n)[-*\s]*at least $/i.test(before) && /^40 hours$/i.test(raw) && /^ (?:a|per) week\s*(?:[.,:;)]|\n|$)/i.test(after)) continue;
    // The name of a standard finance report, not a length of time anybody saved.
    if (/^13[- ]week$/i.test(raw) && /^s?\s+(?:rolling |direct )?(?:cash|liquidity|forecast)/i.test(after)) continue;
    if (/^36-hour$/i.test(raw) && /^ window\b/i.test(text.slice(m.index + raw.length))) continue;
    if (ledger.allowed.has(bare) || ledger.allowed.has(digits)) continue;
    // A years range the EMPLOYER posted, quoted on a line that says it is quoting the posting
    // ("asks for 3-6 years", "this posting reads as"), is theirs, not her claim. kit.mjs echoes
    // the score note into every KIT.md, so without this any posting whose range tops out at 6, 11
    // or any figure not in the bank produced a kit that failed its own gate (a kit quoting
    // "asks for 3-6 years", 2026-11-02). Scoped like the posted-comp exemption above: the line
    // must say it quotes the posting AND the figure must be in that posting's own text, so a
    // resume line "6 years of product management" still fails.
    if (/^\d+\+?[\s-]*[a-z]+$/i.test(raw.trim()) && employerFigures.has(bare)) {
      const ls = text.lastIndexOf('\n', m.index) + 1;
      let le = text.indexOf('\n', m.index);
      if (le === -1) le = text.length;
      if (/\b(?:asks for|requires?|posting reads as|posting asks|the posting)\b/i.test(text.slice(ls, le))) continue;
    }
    // A salary band quoted from the employer's own posting is theirs, not her claim, 
    // but ONLY the figures that actually appear in that posting. Exempting every dollar
    // amount because a job.json happened to sit in the directory meant "$4,200,000 in
    // net-new pipeline" shipped attested. The tripwire has to be narrower than the
    // artifact it is guarding.
    if (/^\$/.test(raw) && employerFigures.has(bare)) continue;
    problems.push({
      kind: 'number',
      token: raw.trim(),
      why: 'this figure is not in the attested evidence bank',
    });
  }
  return problems;
}

/**
 * Is this the name of an organisation she really was at?
 *
 * Exact-set matching flagged "Acme" as fabricated because the bank records "Acme Realty",
 * and would have done the same for "Initech" against "Initech Metal Works". Shortening an employer's legal name on a resume is normal, not a fabrication,
 * and every false positive here makes the tripwire easier to dismiss. Matched on whole
 * leading tokens in either direction, so "Acme" alone still passes but "Meta" does not
 * match anything.
 */
function knownOrg(name, set) {
  if (set.has(name)) return true;
  for (const known of set) {
    if (known.startsWith(`${name} `) || name.startsWith(`${known} `)) return true;
  }
  return false;
}

/**
 * Single capitalised words that show up after "at"/"for" in ordinary prose and headings.
 * Deliberately short and literal, this is a list of observed false positives, not an
 * attempt to model English. Add to it when a real one appears; never add a real company.
 */
/**
 * Real companies referenced as a CLIENT of an attested employer, never as somewhere the candidate worked. Distinct from
 * NOT_A_COMPANY on purpose: that set exists for prose that merely LOOKS like a company name. The names come from the client's
 * claim rules (`known_clients_not_employers`); `ledger.employers` (built from bank.work_history) must never include them.
 */
const KNOWN_CLIENTS_NOT_EMPLOYERS = CLAIMS.knownClients;

const NOT_A_COMPANY = new Set([
  // Place names on the client's own record that read like a company ("for <City>") come from its claim rules (`not_a_company`).
  ...CLAIMS.notACompany,
  'success', 'growth', 'impact', 'scale', 'clarity', 'context', 'example', 'instance',
  'reference', 'review', 'now', 'free', 'each', 'this', 'that', 'these', 'those',
  'claim', 'evidence', 'detail', 'details', 'reasons', 'why', 'how', 'what',
  // ── Whole phrases, added 2026-08-18, and here is how they were found ──────────────
  //
  // `shipped-resumes-are-not-gated` records that the resumes which actually reach an employer
  // are .docx files nothing attests. Building the resume pipeline meant pointing this checker
  // at those bytes for the first time, and one ALREADY-SHIPPED resume failed on exactly
  // two tokens, both of them prose:
  //
  //   "Technical Products for Global Markets"                 (her tagline, a capability list)
  //   "one coherent story for SMB buyers and for funders"     (a customer segment)
  //
  // Neither is a claim of employment and both are on a page a human reviewed and sent. Leaving
  // them would mean the gate can never be switched on for the artifact it most needs to guard,
  // which is the status quo that debt entry describes. So this is a precision fix, not a
  // loosening: two literal prose phrases, named, with the line they came from recorded above.
  //
  // The whole-phrase check below is what makes these reachable at all. The existing rule only
  // consulted this set for the FIRST token and only when everything after it was a single
  // letter, which "global markets" could never satisfy.
  'global markets', 'smb',
  // Added 2026-10-31 (work-ledger row attest-all-flags-learned-answers-and-notes).
  // 'california': the residence line "Yes only for California." (a state, not an employer). 'hark':
  // the application tool's own name in a note ("PDF for Hark not yet made", in a kit's
  // cover-letter-drive.json); it is not a company she claims to have worked at.
  'california', 'hark',
]);

/**
 * Letters, digits and single spaces only, for comparing a matched fragment against the job's
 * own posted title. The fragment carries whatever surrounds it in the source (a markdown "# "
 * heading, a trailing period the sentence-scoped forbidden-phrase regex swept in, quote marks
 * from a JSON string), none of which appear in the plain title string it should match against.
 */
function coreText(s) {
  return String(s ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Accent- and punctuation-insensitive company comparison. */
function normName(s) {
  return String(s ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[.,;:!?]+$/, '')
    .replace(/\s+(inc|llc|corp|ltd|gmbh|s\.?a\.?)$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function checkEmployers(text, ledger, targetCompany, targetTitle = null) {
  const problems = [];
  // Two shapes, because a resume uses both. "at/for/@ Company" was the only one matched,
  // so the standard "Title, Company, dates" line, the most common way a resume states
  // employment, was never checked at all.
  // The company capture is a run of CAPITALISED tokens. A permissive character class ran
  // greedily to the next comma, so "at Acme evaluating ad relevance," was read as an
  // employer named "Acme evaluating ad relevance" and flagged a real job as fabricated.
  // A tripwire that cries wolf on true statements gets switched off.
  // The repeated group's whitespace is deliberately [ \t]+, not \s+: \s matches a newline,
  // so a NAME run used to be able to cross a bullet boundary and swallow the next bullet's
  // capitalised first word as part of the "company" ("for Google" plus the next line's
  // "Evaluated ..." read as one fabricated employer, "Google\nEvaluated", once "Google"
  // stopped being redacted as the lowercase-leading "a major search engine"). Found
  // 2026-09-07 while closing OPEN-QUESTIONS.md Q7; a real bug this checker had all along,
  // just never triggered before because no real employer/client name in the source text
  // happened to sit at the end of a line.
  const NAME = String.raw`[A-Z][A-Za-z0-9&.\-']*(?:[ \t]+(?:[A-Z][A-Za-z0-9&.\-']*|&|of|and))*`;
  const patterns = [
    new RegExp(String.raw`(?:^|\n)[^\n]*\b(?:at|@|for)\s+(${NAME})`, 'g'),
    new RegExp(String.raw`(?:^|\n)\s*[A-Z][^\n,|]{2,60},\s*(${NAME})\s*[\u2014–|-]`, 'g'),
  ];
  const seenNames = new Set();
  for (const employmentLine of patterns) {
  let m;
  while ((m = employmentLine.exec(text)) !== null) {
    // The NAME group's char class allows '.' inside a token (so "U.S." or "Corp." still read as
    // one company token), but the repeated group has nothing that stops it at a SENTENCE
    // boundary, so a mid-sentence "for Google." followed by a new, unrelated sentence that also
    // happens to start with a capital ("Completed Stanford's...") got swallowed into the same
    // capture. Found 2026-09-07 building the first product-management kit that names a large
    // employer unredacted: the default summary's "...evaluation
    // for Google. Completed Stanford's AI-Driven Product Development program..." attested as one
    // fabricated employer, "Google. Completed Stanford's AI-Driven Product Development", because
    // the sentence break is exactly the shape a real company name never has (". " followed by a
    // capitalised word that is not itself part of the name). So the capture is truncated at the
    // first ". " it contains, keeping the trailing period (real abbreviations like "H.P." don't
    // have a space before the next capital, so they are untouched by this).
    let raw = m[1];
    const sentenceBreak = raw.indexOf('. ');
    if (sentenceBreak !== -1) raw = raw.slice(0, sentenceBreak + 1);
    // Both sides normalised: the employer set was compared as exact lowercase strings,
    // so her own real employer flagged as fabricated whenever an accent was dropped.
    const name = normName(raw);
    if (!name || name.length < 3) continue;
    // A DENIAL of employment is not a claim of it. A learned answer "I have never worked for
    // Acme, Acme Labs, ..." is copied by kit.mjs into every new KIT.md, and this pattern read the
    // company it denies as an employer she invented (found 2026-10-31: it turned
    // `attest.mjs --all` red for every kit built after that answer was added). Only the text before
    // the name, on the same line, is read, and only a negation attached to a work verb counts, so
    // "worked for Meta" and "never missed a deadline at Meta" are still flagged.
    const before = m[0].slice(0, m[0].length - m[1].length).split(/[.;!?]\s+/).pop();
    // The negation must sit DIRECTLY against the work verb (only "ever", "been" or "really" may come
    // between). A first version allowed two filler words, so "I did not ONLY work for X, I also led..."
    // read as a denial and a real claim passed (found by probing, 2026-10-31).
    if (/\b(?:never|not|n't)\s+(?:(?:ever|been|really)\s+)*(?:worked|work|employed)\b/i.test(before)) continue;
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    if (knownOrg(name, ledger.employers)) continue;
    if (targetCompany && name === normName(targetCompany)) continue;
    // The employer's OWN posted title is not her claim, the same reasoning job.json is
    // already excluded from --all wholesale. It reaches this scan anyway because resume.json
    // and answers.json legitimately carry a copy of it as reference metadata, and a title
    // shaped like "Policy Lead, Payments Integrity - Risk and Review" reads exactly like
    // the "Title, Company, dates" employment-line pattern above by coincidence: a comma then
    // a capitalised phrase then a dash. Matched on the title verbatim rather than word-by-word
    // so a real fabricated employer that merely SHARES a word with the title still gets caught.
    if (targetTitle && coreText(targetTitle).includes(coreText(m[1]))) continue;
    if (knownOrg(name, ledger.schools)) continue;
    // Descriptive references she really can make ("a major search engine").
    if (/^(a |the |our |their |major |leading )/.test(name)) continue;
    // A named client of an attested employer (see KNOWN_CLIENTS_NOT_EMPLOYERS above), not a
    // claim that she worked there herself.
    if (KNOWN_CLIENTS_NOT_EMPLOYERS.has(name)) continue;
    // "…Tools for Success · Imperial College London" and "Claim A/B/C altitude" both read
    // as `for|at <Capitalised>` and were reported as employers she invented. A single
    // capitalised common noun after at/for is prose, not a company, and a false positive
    // here is worse than a miss, because it trains the reader to skim past the output.
    // Only when nothing substantive follows the prose word: "for Success", "Claim A/B/C".
    // "Success Factors" is a real company and must still be caught.
    const toks = name.split(' ');
    if (NOT_A_COMPANY.has(toks[0]) && toks.slice(1).every(t => t.length <= 1)) continue;
    // The whole capture, for the multi-word prose entries. Deliberately an exact match on the
    // normalised phrase: "global markets" passes and "global markets group" still does not.
    if (NOT_A_COMPANY.has(name)) continue;
    // "for KiwiCo's Greenhouse form": an employer's APPLICATION FORM on a named hiring platform, a
    // reference to the tool she was filling in, not a claim that she worked there. The learned
    // answers copied into every new KIT.md name other employers' forms this way (2026-11-01). Only
    // a possessive whose last word is a hiring-platform name AND that is followed by form, application,
    // board or page is exempt; "for KiwiCo" alone, or "for KiwiCo's Greenhouse team", is not.
    if (/'s [a-z ]*\b(?:greenhouse|lever|ashby|workday|icims|smartrecruiters|taleo|successfactors)$/.test(name)
        && /^\s+(?:form|application|board|page|ats)\b/i.test(text.slice(m.index + m[0].length))) continue;
    problems.push({ kind: 'employer', token: raw.trim(), why: 'presented as somewhere the candidate worked, but it is not in the candidate\'s employment record' });
  }
  }
  return problems;
}

function checkForbidden(text, ledger, targetTitle = null) {
  const problems = [];
  const low = text.toLowerCase();
  // The client's ruled-out claims, matched on meaning rather than exact wording (claim-rules.json `forbidden`; `on: "lower"`
  // tests the lowercased text).
  for (const r of CLAIMS.forbidden) if (r.re.test(r.on === 'lower' ? low : text)) problems.push({ kind: 'forbidden', token: r.token, why: r.why });
  // The negation exemption is scoped to the SENTENCE the phrase appears in, and requires
  // a real negation word. It used to scan the first 200 characters for the substring
  // "not", which matches "Note", "notably", "cannot", "nothing", so a document whose
  // header contained the word "Note:" switched this check off entirely.
  if (!CLAIMS.band) return problems;
  const seniorRe = new RegExp(CLAIMS.band.re.source, 'gi');
  let sm;
  while ((sm = seniorRe.exec(text)) !== null) {
    if (CLAIMS.band.negation.test(sm[0])) continue;
    // A req titled "Senior Product Manager" reproduces that exact phrase wherever the kit
    // legitimately echoes the posting's own title (a KIT.md heading, an answers.json "title"
    // field). That is the employer's word for the role, not her self-description of herself.
    if (targetTitle && coreText(targetTitle).includes(coreText(sm[0]))) continue;
    problems.push({ kind: 'forbidden', token: CLAIMS.band.token, why: CLAIMS.band.why });
    break;
  }
  return problems;
}

/* ────────────────────────────────────────────────────────────────────── main */

/**
 * Read an artifact. For JSON (answers.json) only the string VALUES are checked, the
 * keys are our own field names and would otherwise generate noise.
 *
 * One key is structural, not our own field name: `tailor`. `resume.mjs` embeds the whole
 * application-writer judgment record (tailor.json) under this key when it assembles
 * resume.json, for provenance. That record's own `rationale` field legitimately QUOTES
 * every never_claim line it ruled out, the same reason TAILOR.md itself is skipped
 * entirely by `--all` below, so walking into it here re-triggers every one of those
 * quotes as if resume.json had newly claimed them. Skipping the subtree, not the file,
 * keeps the rest of resume.json (the actual assembled resume) checked as normal.
 */
async function readArtifact(path) {
  const raw = await readFile(path, 'utf8');
  if (!path.endsWith('.json')) return raw;
  try {
    const out = [];
    // "rationale" is the application-writer's own audit note explaining a tailoring decision,
    // the same role TAILOR.md plays at the file level (already skipped by --all below). It
    // routinely QUOTES a never_claim phrase in order to forbid it ("TAILOR.md rules out any
    // 'drove a product decision' claim"), which is exactly the shape checkForbidden exists to
    // catch, on text that was never going to reach the employer. resume.mjs already attests
    // the real rendered document (built.plainText) before this field is even added to the
    // payload, so re-scanning it here checks something a second time with the wrong ruleset.
    const walk = (v, key) => {
      // Two independent skips landed for the same underlying problem (the application-writer's
      // judgment record quoting a forbidden phrase in order to forbid it): `rationale` catches
      // the field wherever it appears, `tailor` catches the whole embedded subtree resume.json
      // carries it under. Kept both rather than picking one: neither subsumes the other if the
      // shape of either payload changes later, and a redundant skip costs nothing here.
      if (key === 'rationale' || key === 'tailor') return;
      if (typeof v === 'string') out.push(v);
      else if (Array.isArray(v)) v.forEach(x => walk(x, key));
      else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => walk(x, k));
    };
    walk(JSON.parse(raw));
    return out.join('\n');
  } catch { return raw; }
}

async function checkFile(path, ledger) {
  let text = await readArtifact(path);
  // If this artifact belongs to an application, the target employer's own name and the
  // figures printed in its own posting are legitimately present.
  let targetCompany = null;
  let targetTitle = null;
  const employerFigures = new Set();
  // resume.json is checked where it is built (lib/resume-assemble.mjs); its raw form is lists inside lists.
  const raw = await readFile(path, 'utf8');
  let proposals = [];
  if (/\.(?:md|txt)$/i.test(path)) proposals = proposalProblems(raw);
  else if (!path.endsWith('resume.json')) { try { proposals = proposalProblems(JSON.parse(raw)); } catch { /* readArtifact speaks for a damaged file */ } }
  const dir = dirname(path);
  if (existsSync(join(dir, 'job.json'))) {
    try {
      const job = JSON.parse(await readFile(join(dir, 'job.json'), 'utf8'));
      targetCompany = job.company ?? null;
      targetTitle = job.title ?? null;
      // Every number the employer themselves published, and nothing else.
      for (const n of numbersIn(job.description ?? '')) employerFigures.add(n);
      const band = job.fit?.comp_band;
      if (band) for (const n of [band.min, band.max]) if (n != null) employerFigures.add(String(n));
      // kit.mjs echoes the posting's own title verbatim into answers.json (top-level
      // `title`) and resume.mjs echoes it into resume.json (`job.title`), both purely as
      // reference metadata. A title shaped like "Policy Manager, Account Integrity -
      // Trust and Safety" reads, line-for-line, exactly like the "Role, Company - dates"
      // pattern checkEmployers matches for a real resume line, so the posting's own title
      // was being flagged as an invented employer named after one of its own teams. The
      // title is the employer's own text, same as job.description already is above, so
      // drop any line that echoes it before the checks run. A CONTAINS check, not an exact
      // match: KIT.md's own top heading is "# <title>", and a markdown table row can wrap
      // it further still, so an exact-equality check missed both while a substring check
      // catches every shape without needing to know KIT.md's own formatting.
      if (job.title?.trim()) {
        text = text.split('\n').filter(line => !line.includes(job.title.trim())).join('\n');
      }
    } catch { /* ignore */ }
  }
  return [
    ...proposals,
    ...checkNumbers(text, ledger, employerFigures),
    ...checkEmployers(text, ledger, targetCompany, targetTitle),
    ...checkForbidden(text, ledger, targetTitle),
  ].map(p => ({ ...p, file: path.replace(ROOT + '/', '') }));
}

export async function main(argv = process.argv.slice(2)) {
  const opt = (n, d = null) => {
    const hit = argv.find(a => a.startsWith(`--${n}=`));
    if (hit) return hit.slice(n.length + 3);
    const i = argv.indexOf(`--${n}`);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
  };
  const bankPath = join(ROOT, kitRelPath(KIT_FILES.answerBank));
  const localPath = join(HERE, 'kit', 'answers.local.json');
  let bank = JSON.parse(await readFile(bankPath, 'utf8'));
  if (existsSync(localPath)) bank = { ...bank, ...JSON.parse(await readFile(localPath, 'utf8')) };
  const ledger = await buildLedger(bank);

  // --stdin: attest a single drafted answer without writing it to disk first, so /fill
  // and /paste can pipe what they are about to put in a form through the same ledger.
  // Previously the only checked artifacts were files that already existed, which is
  // after the point where a fabricated answer has already been drafted.
  if (argv.includes('--stdin')) {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    const text = Buffer.concat(chunks).toString('utf8');
    const problems = [
      ...proposalProblems(text),
      ...checkNumbers(text, ledger, new Set()),
      ...checkEmployers(text, ledger, opt('company')),
      ...checkForbidden(text, ledger),
    ];
    if (!problems.length) { console.log('✓ attested: every factual claim traces to the evidence bank.'); return 0; }
    console.error(`\n✗ ${problems.length} unattested claim(s) in the drafted answer:\n`);
    for (const p of problems) console.error(`  [${p.kind}] "${p.token}"\n    ${p.why}\n`);
    return 1;
  }

  let files = argv.filter(a => !a.startsWith('--'));
  if (argv.includes('--all')) {
    const appsDir = join(ROOT, APPLICATIONS_DIR_REL);
    files = [];
    if (existsSync(appsDir)) {
      for (const d of await readdir(appsDir)) {
        // Everything that actually goes OUT. The old list named resume.md/KIT.md/cover.md
        // only, so answers.json, the screening answers submitted to the employer, was
        // never checked at all.
        //
        // Deliberately excluded: job.json (the employer's own text, not her claim),
        // TAILOR.md (the internal brief, which QUOTES each never_claim line in order to
        // forbid it, attesting it flags all five prohibitions as violations, and a
        // tripwire that always fires is one someone will switch off), and tailor.json
        // (the application-writer's own judgment record, docs/16 step 5: its `rationale`
        // field does exactly what TAILOR.md does, name the forbidden phrase to explain why
        // it was not used, for the same reason and with the same fix).
        // Glob, rather than a fixed list, a new artifact type should be covered the day
        // it is introduced, not whenever someone remembers to add it here.
        const SKIP = new Set([
          'job.json',      // the employer's own text, not a claim she is making
          'TAILOR.md',     // the internal brief: it QUOTES each never_claim line in order to
                           // forbid it, so attesting it flags all five as violations, and a
                           // tripwire that always fires is one someone will switch off
          'tailor.json',   // the application-writer's judgment record: same reason as
                           // TAILOR.md above. resume.mjs also embeds this record under a
                           // `tailor` key when it assembles resume.json; readArtifact skips
                           // that subtree structurally rather than skipping resume.json
                           // whole, so the actual assembled resume in that file still gets
                           // checked.
          'screen.json', 'screen-own.json',   // the screening reading: the employer's requirements, quoted line by line
          'drive.json',    // Drive bookkeeping (lib/drive-delivery.mjs): a file id, an upload
                           // timestamp, and a Doc title that is the EMPLOYER's own job title
                           // echoed back per the naming convention, the same reasoning
                           // job.json is excluded for. Nothing in this file is a claim she is
                           // making about herself.
        ]);
        let entries = [];
        try { entries = await readdir(join(appsDir, d)); } catch { continue; }
        for (const f of entries) {
          if (SKIP.has(f)) continue;
          if (!/\.(md|json|txt)$/i.test(f)) continue;
          files.push(join(appsDir, d, f));
        }
      }
    }
  }
  if (!files.length) {
    // `--all` with nothing generated yet is a clean state, not a usage error, otherwise
    // wiring this into CI fails every run made before the first application exists.
    if (argv.includes('--all')) {
      console.log('✓ no generated artifacts to attest yet.');
      return 0;
    }
    console.error('usage: node attest.mjs <file...>   |   node attest.mjs --all');
    return 2;
  }

  const problems = (await Promise.all(files.map(f => checkFile(f, ledger)))).flat();

  if (!problems.length) {
    console.log(`✓ ${files.length} artifact(s) attested, every factual claim traces to the evidence bank.`);
    return 0;
  }

  console.error(`\n✗ ${problems.length} unattested claim(s). Nothing ships until these are fixed or attested.\n`);
  for (const p of problems) {
    console.error(`  ${p.file}`);
    console.error(`    [${p.kind}] "${p.token}"`);
    console.error(`    ${p.why}\n`);
  }
  console.error('Fix the artifact, or, if the claim is genuinely true and defensible, add the');
  console.error('evidence to engine/kit/answer-bank.json under evidence_bank so it is attested');
  console.error('once and checkable forever. Do not weaken this check to make a draft pass.\n');
  return 1;
}

/**
 * The programmatic entry point, so `resume.mjs` can attest bytes it has not written yet.
 *
 * `docs/15` step 1 asked for `attest-core.mjs` to be extracted from this file. Adding one export
 * and a direct-invocation guard achieves the same thing, on a GATE, with a diff small enough to
 * read in one sitting: the ledger and all three checks stay exactly where they are and keep
 * exactly the behaviour the committed fixtures already prove. Splitting a tripwire across two
 * files to satisfy a diagram is how a tripwire acquires a seam nobody tests.
 *
 * The `--stdin` mode below is the same three checks, and stays as it is so /fill and /paste are
 * unaffected.
 */
export async function attestText(text, { targetCompany = null, targetTitle = null, employerFigures = new Set() } = {}) {
  const ledger = await buildLedger(await loadBank());
  return [
    ...proposalProblems(text),
    ...checkNumbers(text, ledger, employerFigures),
    ...checkEmployers(text, ledger, targetCompany, targetTitle),
    ...checkForbidden(text, ledger, targetTitle),
  ];
}

/** The answer bank plus the local PII override, if the coach has moved the identity block out. */
export async function loadBank() {
  const bankPath = join(ROOT, kitRelPath(KIT_FILES.answerBank));
  const localPath = join(HERE, 'kit', 'answers.local.json');
  let bank = JSON.parse(await readFile(bankPath, 'utf8'));
  if (existsSync(localPath)) bank = { ...bank, ...JSON.parse(await readFile(localPath, 'utf8')) };
  return bank;
}

export { numbersIn };

// Run the CLI only when invoked directly. Without this, importing `attestText` from resume.mjs
// would run the whole --all sweep as a side effect of the import and exit the process.
if (isEntrypoint(import.meta.url)) runAsCommand(main, { errorCode: 2 });

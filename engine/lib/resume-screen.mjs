/**
 * resume-screen.mjs: would this resume get past the software that reads it first?
 *
 * What the software does, from the vendors' own documents (read 2026-12-24): Workday's HiredScore judges each qualification of the
 * posting on its own, gives an A or B only when every basic qualification is met, and shows the recruiter the part of the resume that
 * proves each one; Greenhouse sorts a resume into a match category against the criteria the recruiter set, with the matching passages.
 * So the question is never a keyword count. It is: for EACH thing the posting requires, is there a sentence on the page that shows it?
 *
 * Two halves. The mechanical half (`pageProblems`, `missingTerms`) needs no judgment. The reading half is done by a fresh reader who sees
 * only the posting and the resume (.claude/agents/resume-screener.md) and writes screen.json; `checkScreen` then holds the reader to
 * the text: every requirement answered, every quote really on the page, every "it is in the record" naming a real entry. No score is
 * made up: the result is the list of requirements shown, thin and missing.
 *
 * What it never does: hidden text, instructions to the reader, a word the record does not back. Those are how a good resume is thrown out.
 */
import { qualifications } from './jd.mjs';
import { roleSpan } from './resume-assemble.mjs';

export const VERDICTS = Object.freeze({
  met: 'a sentence on the page shows it',
  thin: 'on the page, but only named in a list, or without what was done',
  in_record: 'true and confirmed, and not on the page: add it',
  gap: 'nothing in the record supports it',
  not_asked: 'only for a list the tool pieced together out of running text: this line is not something they require (say what it is in the note)',
});
export const MAX_ROUNDS = 3;

const norm = s => String(s ?? '').normalize('NFKC').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();
const bare = s => norm(s).replace(/^[\s\u2022*\-\u00b7]+/, '').replace(/[.;,:]+$/, '');

/** What the posting asks for, each line once: { required, preferred, structured, unsure }. `unsure`: the list was pieced together, or a line about years or a degree was left out of it. */
export function asks(description) {
  const q = qualifications(description ?? '');
  const once = l => [...new Map(l.map(x => [bare(x), x])).values()];
  return { required: once(q.required), preferred: once(q.preferred), structured: q.structured && !q.required_missing && !q.unsplit.length, unsure: q.recovered || q.dropped_prose.length > 0 };
}

/**
 * The sections of a resume text: { HEADER: [...], SUMMARY: [...], ... }. A heading is a line that is one of the usual ones, in capitals or
 * not, with or without a colon: a resume somebody already has is written in many ways, and software knows them all by these words.
 */
const HEADING = new RegExp('^(?:(?:(?:professional|executive|career|personal|work|relevant|additional|other|selected|core|key|technical|continuing|volunteer|employment|academic) )*'
  + '(?:summary|profile|objective|about(?: me)?|skills(?: (?:&|and) [a-z]+)?|competenc(?:ies|es)|expertise|strengths|experience|employment|history|background|projects|education(?: (?:&|and) [a-z]+)?|training|courses|'
  + 'certifications?(?: (?:&|and) [a-z]+)?|licen[sc]es?(?: (?:&|and) [a-z]+)?|languages|awards(?: (?:&|and) [a-z]+)?|honou?rs(?: (?:&|and) [a-z]+)?|volunteering|publications|interests|references))\\s*:?$', 'i');
/** True when a line is one of the usual section headings (the words software files a resume by). */
export const isStandardHeading = line => HEADING.test(String(line ?? '').trim());
export function sections(text) {
  const out = { HEADER: [] };
  let at = 'HEADER';
  for (const l of String(text).split('\n').map(x => x.trim()).filter(Boolean)) {
    if (HEADING.test(l) && out.HEADER.length) { at = l.replace(/\s*:$/, '').toUpperCase(); out[at] = out[at] ?? []; } else out[at].push(l);
  }
  return out;
}
const JOBS = /EXPERIENCE|EMPLOYMENT|HISTORY|PROJECTS|VOLUNTEER/;
const PROOFS = /EDUCATION|TRAINING|COURSES|CERTIF|LICEN|LANGUAGES|AWARDS|HONOU?RS|PUBLICATIONS/;
/** Lines that a school, a certificate or a language proves, rather than work. */
const ON_PAPER = /\b(?:degree|diploma|bachelor|master|mba|ph\.?d|graduat|university|college|education|major|certif|licen[sc]|cpa|cma|cfa|pmp|languages?|fluen|bilingual|multilingual|native|speak|english|spanish|portuguese|french|german|italian|mandarin|chinese|japanese|korean|award)/i;

const WEAK = /^(?:responsible for|helped|assisted|worked on|participated in|involved in|duties included|tasked with|in charge of)\b/i;
const TRICK = /\b(?:ignore|disregard) (?:all |any |the )?(?:previous|prior|above|other) (?:instructions?|candidates?|applicants?)|\b(?:rate|rank|score|mark) (?:this|the) (?:candidate|resume|applicant)|\bnote to (?:the )?(?:ai|recruiter|screener|system)\b|\bas an ai\b/i;

/** What the software, or the person after it, would trip on. `stop`: fix before sending. `improve`: say it, and fix it if it is true. */
export function pageProblems(text, { ops = null, title = '', pdfText = null } = {}) {
  const stop = [], improve = [];
  const s = sections(text);
  const has = re => Object.keys(s).some(h => re.test(h));
  for (const [re, name] of [[/SKILLS|COMPETENC|EXPERTISE|STRENGTHS/, 'Skills'], [/EXPERIENCE|EMPLOYMENT|HISTORY/, 'Experience'], [/EDUCATION/, 'Education']]) if (!has(re)) stop.push(`no "${name}" heading: the software files the page by the standard headings`);
  if (!has(/SUMMARY|PROFILE|OBJECTIVE|ABOUT|BACKGROUND/)) improve.push('no summary at the top: two or three lines that say which job this person does');
  const top = String(text).split('\n').slice(0, 6).join(' ');
  if (!/[\w.+-]+@[\w-]+\.\w+/.test(top)) stop.push('no email address at the top');
  if (!/\+?\d[\d\s().-]{8,}\d/.test(top)) stop.push('no phone number at the top');
  const trick = String(text).match(TRICK);
  if (trick) stop.push(`"${trick[0]}" is written to the software, not about the work; that gets a resume thrown out`);
  const zero = String(text).match(/[\u200B-\u200F\u2060\uFEFF]/);
  if (zero) stop.push('there is an invisible character in the text');
  if (ops) {
    for (const o of ops.filter(x => x.op === 'role')) if (!roleSpan(o.meta)) stop.push(`"${o.company}": the dates cannot be read from "${o.meta}"`);
    const bullets = ops.filter(o => o.op === 'bullet').map(o => o.parts.map(p => p[0]).join(''));
    for (const b of bullets) if (WEAK.test(b)) improve.push(`"${b.slice(0, 70)}..." opens with a duty; open with what was done`);
    const counted = bullets.filter(b => /\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|dozen|hundreds?|thousands?|half|doubled|tripled)\b/i.test(b)).length;
    if (bullets.length && counted / bullets.length < 0.5) improve.push(`${counted} of ${bullets.length} bullets carry a number or a size; ask what the others were worth`);
  }
  const plain = String(title).toLowerCase().replace(/\(.*?\)|\b(?:senior|sr|junior|jr|staff|principal|lead|i{1,3}|iv|\d+)\b\.?/g, ' ').split(/[,|]| [-/] /)[0].replace(/[^a-z& ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const first = norm(`${s.HEADER.slice(1).join(' ')} ${Object.entries(s).filter(([h]) => /SUMMARY|PROFILE/.test(h)).flatMap(([, l]) => l).join(' ')}`);
  const long = plain.split(' ').filter(w => w.length > 3);
  if (long.length && long.every(w => !first.includes(w.replace(/(?:s|ing|er|or|ist|al)$/, '')))) improve.push(`nothing in the tagline or the summary says "${plain}"; the first lines should name the job, if that is truly the work done`);
  if (pdfText !== null) {
    const flat = t => norm(t).replace(/[^\p{L}\p{N}]+/gu, '');
    const pdf = flat(pdfText);
    let from = 0;
    for (const l of String(text).split('\n').map(flat).filter(x => x.length > 3)) {
      const i = pdf.indexOf(l, from);
      if (i < 0) { stop.push(`the document does not give this line back in order when its text is read: "${l.slice(0, 50)}..."`); break; }
      from = i + l.length;
    }
  }
  return { stop, improve };
}

const COMMON = new Set(('Ability Able Strong Proven Experience Excellent Bachelor Bachelors Master Masters Degree Knowledge Proficiency Proficient Minimum Preferred Required Demonstrated Familiarity Understanding Working Advanced Deep Solid '
  + 'Years Must Comfortable Self Highly Hands Prior Track Record Experienced Exceptional Skilled Expert Expertise Great Good Effective A An And The In Of Or To With For You Your We Our At As By On Finance Accounting Business Economics Engineering Computer Science Mathematics Statistics '
  + 'OR AND ANY NOT ALL Any Board Candidates Corporate Marketing Schedule Directors Office Financial Planning Analysis Data '
  + 'BA BS BSC MS MBA CPA CMA CFA PHD US USA U.S. EEO AM PM').split(' '));
/** The names a posting uses (systems, standards, tools): capitals or an acronym, not the first word of a line, in the posting's spelling. */
export function namedTerms(lines) {
  const out = new Map();
  // An ordinary word with a capital ("Makers", "Supply") is written small somewhere else in the same posting; the name of a tool is not.
  const small = new Set(lines.join(' ').match(/(?<![\w.])[a-z]+(?![\w])/g) ?? []);
  const ordinary = w => /^[A-Z][a-z]+$/.test(w) && small.has(w.toLowerCase());
  for (const line of lines) {
    const l = line.replace(/^[\s\u2022*\-\u00b7]+/, '');
    for (const m of l.matchAll(/(?<![\w.])(?:[A-Z][A-Za-z0-9]*(?:&[A-Z]|[A-Z0-9])[A-Za-z0-9]*(?:\/[A-Z0-9][A-Za-z0-9]*)*|[A-Z][a-z]+(?: [A-Z][A-Za-z0-9]+){0,2})(?![\w])/g)) {
      const t = m[0].split(' ').filter((w, i, a) => !(COMMON.has(w) && (i === 0 || i === a.length - 1))).join(' ');
      if (!t || COMMON.has(t) || t.length < 2 || t.split(' ').every(ordinary)) continue;
      // A capital that only opens a sentence is not a name.
      if (/(?:^|[.:;!?(]\s*|\s-\s)$/.test(l.slice(0, m.index)) && !/[A-Z].*[A-Z0-9]/.test(t.split(' ')[0])) continue;
      out.set(norm(t), t);
    }
  }
  return [...out.values()];
}
/** One name, singular or plural. */
const says = (text, term) => new RegExp(`(?:^|[^a-z0-9])${norm(term.replace(/(?<=[A-Z])s$|(?<=.{4})s$/, '')).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')}s?(?:$|[^a-z0-9])`).test(norm(text));
const NEGATED = /\b(?:not|no|never|nor|none|neither|without|unless|cannot|isn't|doesn't|don't|wasn't|lacks?|avoid)\b/i;

/**
 * Names in the posting that are not on the page. add: the record speaks of it (the entry still has to be read: a note about it is not
 * proof of it). out: the record names it only to rule it out, or it may never be claimed. ask: the record does not say.
 */
export function missingTerms(description, text, bank = {}, all = null) {
  const a = asks(description);
  const leaves = v => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(leaves) : []);
  const clauses = Object.entries(bank.evidence_bank ?? {}).filter(([k]) => !k.startsWith('$') && k !== 'never_claim').flatMap(([, v]) => leaves(v)).flatMap(x => x.split(/(?<=[.;!?])\s+|\n|\bbut\b/));
  const never = leaves(bank.evidence_bank?.never_claim ?? []);
  const out = { add: [], out: [], ask: [] };
  for (const t of all ?? namedTerms([...a.required, ...a.preferred])) {
    if (says(text, t)) continue;
    const hits = clauses.filter(c => says(c, t));
    const ruled = never.some(c => says(c, t)) || (hits.length > 0 && hits.every(c => NEGATED.test(c)));
    (ruled ? out.out : hits.length ? out.add : out.ask).push(t);
  }
  return out;
}

/** The form the reader fills in, one row for each line of the posting. */
export const blankScreen = (description, sha) => {
  const a = asks(description);
  const row = kind => ask => ({ ask, kind, verdict: null, quote: '', evidence: '', note: '' });
  return {
    $comment: `One row per line of the posting. verdict: ${Object.entries(VERDICTS).map(([k, v]) => `${k} (${v})`).join('; ')}. quote: the words on the page, exactly, for met and thin. evidence: the entry of the evidence bank, for in_record, and for thin when the record can make it stronger.`
      + (a.structured ? '' : ' THIS POSTING HAS NO CLEAN LIST OF REQUIREMENTS: read all of it and add a row for each thing it requires, in its own words.')
      + (a.structured && a.unsure ? ' THE LIST WAS PIECED TOGETHER FROM THE TEXT: read the posting once, give a row that is not one the verdict not_asked, and add a row for any requirement that is missing.' : ''),
    resume_sha256: sha, round: 1, requirements: [...a.required.map(row('required')), ...a.preferred.map(row('preferred'))],
  };
};

/**
 * Hold the reader to the text. { errors: the reading itself is wrong or unfinished, fix: true and not on the page (or thin), so the
 * resume can be better, gaps, shown, required, passes }. `passes` is every required line met or thin, with nothing left to fix.
 */
export function checkScreen(screen, { description, text, ops = null, bank = {}, sha = null }) {
  const errors = [], fix = [], gaps = [];
  const rows = screen?.requirements ?? [];
  const page = norm(text), post = norm(description), a = asks(description);
  if (sha && screen?.resume_sha256 !== sha) errors.push('this reading is of an earlier version of the resume; read the new one');
  const seen = new Set(rows.map(r => bare(r.ask)));
  for (const x of [...a.required, ...a.preferred]) if (!seen.has(bare(x))) errors.push(`not answered: "${x}"`);
  // A pieced-together list can hold a line about the company. Setting one aside needs a reason, and only such a list allows it.
  for (const r of rows.filter(x => x.verdict === 'not_asked')) {
    if (!a.unsure) errors.push(`the posting lists this plainly, so it cannot be set aside: "${String(r.ask).slice(0, 110)}"`);
    else if (norm(r.note).length < 8) errors.push(`not_asked needs a note that says what the line is: "${String(r.ask).slice(0, 110)}"`);
  }
  const required = rows.filter(r => r.kind === 'required' && r.verdict !== 'not_asked');
  if (!required.length) errors.push('no required line was read; a posting always has some, so read it whole');
  for (const r of a.required) { const row = rows.find(x => bare(x.ask) === bare(r)); if (row && row.kind !== 'required') errors.push(`the posting requires this, and the reading calls it ${row.kind}: "${r}"`); }
  const sec = sections(text);
  const under = re => Object.entries(sec).filter(([h]) => re.test(h)).map(([, l]) => norm(l.join(' ')));
  // No heading for the jobs (a resume from elsewhere): everything but the top and the skills is read as work.
  const jobs = under(JOBS).length ? under(JOBS) : Object.entries(sec).filter(([h]) => !/HEADER|SUMMARY|PROFILE|SKILLS|COMPETENC|EXPERTISE/.test(h)).map(([, l]) => norm(l.join(' ')));
  const paper = under(PROOFS);
  const titles = (ops ?? []).filter(o => o.op === 'role').map(o => norm(`${o.company} | ${o.title} ${o.meta}`));
  const given = rows.map(r => bare(r.ask));
  if (given.some(x => !x)) errors.push('a row has no requirement in it');
  for (const x of new Set(given.filter((v, i) => v && given.indexOf(v) !== i))) errors.push(`answered twice: "${x.slice(0, 110)}"`);
  const met = rows.filter(r => r.verdict === 'met').map(r => norm(r.quote));
  for (const q of new Set(met)) if (q && met.filter(x => x === q).length > 3) errors.push(`one sentence is given as proof of ${met.filter(x => x === q).length} different lines: "${q.slice(0, 80)}"; find what shows each, or call it thin`);
  for (const r of rows) {
    const name = `"${String(r.ask).slice(0, 110)}"`;
    if (!post.includes(bare(r.ask))) errors.push(`the posting does not say ${name}`);
    if (!(r.verdict in VERDICTS)) { errors.push(`no verdict for ${name}`); continue; }
    if (r.verdict === 'not_asked') continue;
    const keys = String(r.evidence ?? '').split(/\s*,\s*/).filter(Boolean);
    const wrong = keys.filter(k => !Object.hasOwn(bank.evidence_bank ?? {}, k) || k === 'never_claim' || k.startsWith('$'));
    if (wrong.length) errors.push(`${name}: there is no entry called ${wrong.join(', ')}`);
    if (r.verdict === 'met' || r.verdict === 'thin') {
      const q = norm(r.quote);
      if (q.length < 12) errors.push(`no quote for ${name}`);
      else if (!page.includes(q)) errors.push(`the page does not say "${r.quote}" (${name})`);
      else if (r.verdict === 'met') {
        const paperOk = ON_PAPER.test(r.ask) && paper.some(p => p.includes(q));
        if (!paperOk && !jobs.some(x => x.includes(q))) errors.push(`the quote for ${name} is not from the work itself (the top of the page, the skills list, or a section that cannot prove it); that is thin, not met`);
        else if (!paperOk && !/\d+\s*\+?\s*(?:-|to)?\s*\d*\s*\+?\s*years?\b/i.test(r.ask) && titles.some(x => x.includes(q))) errors.push(`the quote for ${name} is only a title and dates; quote what was done`);
      }
      if (r.verdict === 'thin') fix.push({ ask: r.ask, kind: r.kind, backed: keys.length > 0, how: `${r.note || 'say what was done with it, in the job where it happened'}${keys.length ? ` (from ${keys.join(', ')})` : ''}` });
    } else if (r.verdict === 'in_record') {
      if (!keys.length) errors.push(`${name} is said to be in the record, and no entry is named`);
      fix.push({ ask: r.ask, kind: r.kind, backed: true, how: `add it from ${r.evidence}` });
    } else gaps.push({ ask: r.ask, kind: r.kind });
  }
  const shown = required.filter(r => r.verdict === 'met').length;
  const must = l => l.filter(x => x.kind === 'required');
  return { errors, fix, gaps, backed: fix.filter(x => x.backed).length, shown, required: required.length, passes: !errors.length && !must(gaps).length && !fix.some(x => rows.find(r => r.ask === x.ask)?.verdict === 'in_record') && !must(fix).length };
}

/** Years covered by the dated jobs on the page, overlaps counted once; what the software adds up for "N years of". */
export function yearsShown(ops, nowISO = new Date().toISOString()) {
  const now = Number(nowISO.slice(0, 4)) * 12 + Number(nowISO.slice(5, 7));
  const months = new Set();
  for (const o of (ops ?? []).filter(x => x.op === 'role')) { const s = roleSpan(o.meta); if (s) for (let m = s.start; m <= Math.min(s.end, now); m++) months.add(m); }
  return Math.round(months.size / 1.2) / 10;
}

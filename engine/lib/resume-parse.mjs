/**
 * resume-parse.mjs: what an applicant system's PARSER makes of a resume file, before a person or a ranking program sees any of it.
 *
 * Owners, 2026-12-28: "The resume must be AI friendly so she passes certainly through the screenings." Two things decide whether a
 * good resume is read at all. The first is whether the posting's requirements are shown on the page (engine/lib/resume-screen.mjs).
 * The second, here, is whether the FILE gives its text back the way software expects: one column, standard headings, dates it can
 * read, a job title next to each employer, contact details in the body, no table or text box that scrambles the order, no picture of
 * text, no font that extracts as garbage. A parser that fails does not say so; the resume simply arrives with a blank work history.
 *
 * Three readers, one verdict:
 *   - `docxProblems(files)`: the Word file's structure (tables, text boxes, columns, headers and footers, hidden or white text, tracked changes).
 *   - `pdfProblems(read)`: the PDF the employer receives (text that extracts, fonts that map to letters, columns, ligatures, page count).
 *   - `parseResume(text)`: the text read the way a parser reads it: name, contact, sections, one entry per dated job with its title, employer,
 *     dates and bullets, the schools, the skills. `parseProblems` says what a parser would trip on.
 *
 * It never prints a score: no such score is real, each employer's system has its own. It says what was read and what to fix.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { isStandardHeading, sections } from './resume-screen.mjs';
import { readZip } from './zip-read.mjs';

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const POINT = `(?:${MONTH}\\.?,?\\s+(?:19|20)\\d{2}|(?:0?[1-9]|1[0-2])[/.](?:19|20)\\d{2}|(?:19|20)\\d{2})`;
const OPEN = '(?:present|current|now|today|ongoing|to date)';
const SEP = '(?:\\s*[-\\u2013\\u2014]\\s*|\\s+to\\s+|\\s+until\\s+)';
/** A date range as a parser reads it: two points, or a point and "Present". */
export const RANGE = new RegExp(`(${POINT})${SEP}(${POINT}|${OPEN})`, 'i');
/** "Mar - Dec 2018" and "Jan-Mar 2019": two months that share one year, which is how most resumes write a job inside a single year. */
const SHARED = new RegExp(`\\b(${MONTH})\\.?${SEP}(${MONTH})\\.?,?\\s+((?:19|20)\\d{2})\\b`, 'i');
/** Two month names joined by a dash or "to", with no year the reader could use ("Mar 21 - Dec 22"): a date a parser cannot place. */
const MONTHS_ONLY = new RegExp(`\\b${MONTH}\\b[^\\n]{0,10}(?:[-\\u2013\\u2014]|\\bto\\b)\\s*${MONTH}\\b`, 'i');

const monthsOf = d => d.getFullYear() * 12 + d.getMonth() + 1;
function point(text, isEnd) {
  const s = String(text).trim();
  let m = s.match(/^([a-z]+)\.?,?\s+((?:19|20)\d{2})$/i);
  if (m) return { months: Number(m[2]) * 12 + MONTHS[m[1].slice(0, 3).toLowerCase()], style: 'month name and year' };
  m = s.match(/^(\d{1,2})[/.]((?:19|20)\d{2})$/);
  if (m) return { months: Number(m[2]) * 12 + Number(m[1]), style: 'numbers (month/year)' };
  return { months: Number(s) * 12 + (isEnd ? 12 : 1), style: 'year only' };
}
/** The first date range in a line: { raw, index, start, end, open, styles }, months counted as year * 12 + month. Null when none. */
export function readRange(line, now = new Date()) {
  const sh = SHARED.exec(String(line ?? ''));
  const m = RANGE.exec(String(line ?? ''));
  // A shared-year range starts earlier in the line than the generic one finds ("Mar - Dec 2018" would otherwise read as the year alone).
  if (sh && (!m || sh.index <= m.index)) {
    const a = MONTHS[sh[1].slice(0, 3).toLowerCase()], b = MONTHS[sh[2].slice(0, 3).toLowerCase()], year = Number(sh[3]);
    return { raw: sh[0], index: sh.index, start: (a > b ? year - 1 : year) * 12 + a, end: year * 12 + b, open: false, styles: ['month name and year'] };
  }
  if (!m) return null;
  const a = point(m[1], false);
  const open = new RegExp(`^${OPEN}$`, 'i').test(m[2].trim());
  const b = open ? { months: monthsOf(now), style: 'open' } : point(m[2], true);
  return { raw: m[0], index: m.index, start: a.months, end: b.months, open, styles: [a.style, b.style].filter(x => x !== 'open') };
}
const monthName = n => ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][(n - 1) % 12] + ' ' + Math.floor((n - 1) / 12);

// ---------------------------------------------------------------------------------------------------- the text, read as a parser reads it

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const PHONE = /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}|\+\d{1,3}(?:[\s.-]?\(?\d{1,4}\)?){3,6}/;
const LINKEDIN = /(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[\w%-]+\/?/i;
const PLACE_ONLY = /^[A-Z][A-Za-z.'\u00C0-\u017F -]{1,30},\s*(?:[A-Z]{2}(?:\s+\d{5})?|[A-Z][A-Za-z.'\u00C0-\u017F -]{2,30})$/;
const TITLE_WORD = /\b(?:manager|analyst|director|engineer|associate|specialist|consultant|lead|coordinator|accountant|controller|intern|assistant|officer|executive|partner|supervisor|administrator|agent|developer|designer|scientist|president|head|clerk|representative|technician|buyer|planner|strategist|advisor|adviser|architect|auditor|bookkeeper|cashier|teacher|nurse|owner|founder|writer|editor|recruiter|researcher|tutor|trainer|rater|evaluator|volunteer|member|fellow|student|apprentice|operator|generalist|professional|au pair|freelancer?|contractor|self-employed|nanny|barista|server|bartender|driver|cook|sales|stylist|trainee|resident|captain|chef|mechanic|electrician|pilot|paralegal|attorney|counsel|physician|therapist|pharmacist|librarian|professor|instructor|lecturer|postdoc|rep)\b/i;
const NOT_A_JOB = /^(?:personal projects?|career break|sabbatical|independent (?:study|projects?)|self[- ]directed|family (?:leave|care)|relocation|parental leave|gap year)\b/i;
const DEGREE_OR_SCHOOL = /\b(?:bachelor|master|mba|b\.?s\.?c?|b\.?a\.?|m\.?s\.?c?|m\.?a\.?|ph\.?d|doctorate|associate|diploma|degree|certificate|certification|university|college|school|institute|academy|extension|continuing)\b/i;
const JOBS = /EXPERIENCE|EMPLOYMENT|HISTORY|CAREER|PROJECTS|VOLUNTEER/;

/** Acronyms a posting may spell either way. Software matches the spelling it was given, so each is written out once next to its short form. */
export const ACRONYMS = Object.freeze({
  'FP&A': 'financial planning and analysis', GAAP: 'generally accepted accounting principles', SOX: 'Sarbanes-Oxley', ERP: 'enterprise resource planning',
  KPI: 'key performance indicator', 'P&L': 'profit and loss', EBITDA: 'earnings before interest, taxes, depreciation and amortization',
  CPA: 'certified public accountant', CMA: 'certified management accountant', CFA: 'chartered financial analyst',
  'M&A': 'mergers and acquisitions', ROI: 'return on investment', SaaS: 'software as a service', CRM: 'customer relationship management',
  SQL: 'structured query language', IFRS: 'International Financial Reporting Standards', OKR: 'objectives and key results',
  SEO: 'search engine optimization', B2B: 'business to business', B2C: 'business to consumer',
});


/** A private-use character: the symbol-font bullet LibreOffice draws is harmless (the Drive copy uses the round one); one inside a line is an icon font, which reads as a box. */
function privateUse(raw, stop, improve) {
  const rows = String(raw).split('\n').filter(l => /[\uE000-\uF8FF]/.test(l));
  if (!rows.length) return;
  if (rows.some(l => /[\uE000-\uF8FF]/.test(l.replace(/^\s*[\uE000-\uF8FF]\s*/, '')))) stop.push('a private-use character is in the middle of a line (an icon font): it reads as a blank or a box');
  else improve.push('the bullets are drawn with a symbol font and copy out as an odd character: the Drive copy uses the plain round bullet, so check the PDF exported from Drive, not a local render');
}

const isBullet = l => /^[\u2022\u25CF\u25CB\u25AA\u25E6\-*\u00B7]\s/.test(l);
const looksLikePlace = s => /^[A-Z][\w.'\u00C0-\u017F -]+,\s*[A-Z][\w .'\u00C0-\u017F-]+$/.test(s.trim()) && !TITLE_WORD.test(s);

/** Split "Company | Title", "Title, Company", "Title at Company" at its first separator. Null when the line has none. */
function splitHead(head) {
  for (const sep of [' | ', ' at ', ' - ', ' \u2013 ', ' \u2014 ', '\t', ', ']) {
    const i = head.indexOf(sep);
    if (i > 0) return [head.slice(0, i).trim(), head.slice(i + sep.length).trim()];
  }
  return null;
}

/**
 * Read a resume text as a parser does. `now` is for the tests.
 * Returns { name, contact, sections, jobs, education, skills, words, stop, improve }.
 */
export function parseResume(text, { now = new Date() } = {}) {
  const stop = [], improve = [];
  const all = String(text ?? '').split('\n').map(l => l.replace(/\s+$/, '')).filter(l => l.trim());
  const lines = all.map(l => l.trim());
  const top = lines.slice(0, 8).join(' \n ');
  const nameLine = (lines[0] ?? '').replace(/^\uFEFF/, '');
  // "Jordan Example, CPA": the credentials after the name are not part of it.
  const plainName = nameLine.replace(/,\s*[A-Z][A-Za-z.]{1,7}(?:[,\s]+[A-Z][A-Za-z.]{1,7})*$/, '');
  const nameWords = (plainName.split(/\s+/).length >= 2 ? plainName : nameLine).split(/\s+/);
  const name = /^[\p{L}][\p{L}.'\u2019 ,-]{2,70}$/u.test(nameLine) && nameWords.length >= 2 && nameWords.length <= 6 ? nameLine : null;
  if (!name) stop.push(`the first line, "${nameLine.slice(0, 50)}", does not read as a person's name: software takes the first line as the name, so put the name alone on it`);
  const contact = {
    email: (top.match(EMAIL) ?? [null])[0], phone: (top.match(PHONE) ?? [null])[0], linkedin: (top.match(LINKEDIN) ?? [null])[0],
    location: lines.slice(1, 6).flatMap(l => l.split(/\s+[\u00B7|\u2022]\s+|\s{2,}|\t/)).map(x => x.trim()).find(x => PLACE_ONLY.test(x)) ?? null,
  };
  if (!contact.email) stop.push('no email address in the first lines: many systems skip a header or footer, so the body must carry it');
  else if (!/^[\w.+-]+@[\w-]+\.[a-z]{2,}$/i.test(contact.email)) stop.push(`the email address "${contact.email}" does not read as one`);
  if (!contact.phone) stop.push('no phone number in the first lines');
  if (!contact.location) improve.push('no city and state at the top: recruiters filter by place, and a parser fills the form\'s location from it');
  if (!contact.linkedin) improve.push('no LinkedIn address at the top: many systems fill the application from it, and recruiters look for it');

  const sec = sections(text);
  const heads = Object.keys(sec).filter(h => h !== 'HEADER');
  for (const [i, l] of lines.entries()) {
    if (i < 3 || isStandardHeading(l) || l.length > 40) continue;
    if (/^[A-Z][A-Z &/]{3,}$/.test(l) && l.split(/\s+/).length <= 6 && !/[|,]/.test(l)) improve.push(`"${l}" looks like a section heading, and software does not know it: use the usual word (Summary, Skills, Experience, Education, Certifications)`);
  }

  // The jobs: every dated line in the experience-like sections is one entry; its head is on the same line or the one or two before.
  const body = Object.entries(sec).filter(([h]) => JOBS.test(h)).flatMap(([, l]) => l);
  const scope = body.length ? body : Object.entries(sec).filter(([h]) => !/HEADER|SUMMARY|PROFILE|SKILLS|COMPETENC|EDUCATION|CERTIF|LANGUAGES/.test(h)).flatMap(([, l]) => l);
  const jobs = [];
  // A date line starts or ends with its range ("Employer | Title | Mar 2021 - Present", "Mar 2021 - Present  Title, Employer"); a sentence that merely mentions
  // two dates ("Led the move from Jan 2019 to Dec 2019 ...") is a bullet.
  const isDate = l => {
    const r = readRange(l, now);
    if (!r || isBullet(l)) return false;
    const before = l.slice(0, r.index).trimEnd(), after = l.slice(r.index + r.raw.length).trim();
    return (l.length <= 140 || r.index < 70) && (!before || /[\u00B7|,(\u2013\u2014-]$/.test(before) || /\s{2,}$|\t$/.test(l.slice(0, r.index)) || before.split(/\s+/).length <= 8) && after.split(/\s+/).length <= 14;
  };
  const plain = x => x && x.length <= 140 && !isBullet(x) && !isDate(x) && !/[.!?]$/.test(x);
  for (let i = 0; i < scope.length; i++) {
    const l = scope[i];
    if (!isDate(l)) continue;
    const r = readRange(l, now);
    const before = l.slice(0, r.index).trimEnd().replace(/[\u00B7|,(\s\u2013\u2014-]+$/, '');
    const after = l.slice(r.index + r.raw.length).replace(/^[\u00B7|,)\s\u2013\u2014-]+/, '').trim();
    const words = x => x.split(/\s+/).filter(w => /\p{L}/u.test(w)).length;
    const p1 = scope[i - 1], p2 = scope[i - 2];
    let head = '', headAt = i;
    if (words(before) >= 2 && !(looksLikePlace(before) && plain(p1))) head = before;           // "Employer | Title | dates", "Employer, City   dates" (the title may follow)
    else if (!before && words(after) >= 2) head = after;                                       // "dates   Title, Employer"
    else if (plain(p1) && (splitHead(p1) || !plain(p2))) { head = p1; headAt = i - 1; }
    else if (plain(p1) && plain(p2) && p2.length <= 70 && p2.split(/\s+/).length <= 8) { head = `${p2} | ${p1}`; headAt = i - 2; }
    else if (plain(p1)) { head = p1; headAt = i - 1; }
    else if (words(before) >= 1) head = before;
    // "Employer, City   dates" with the title on the line after the dates: the title belongs to the head.
    const next = scope[i + 1];
    if (head && !TITLE_WORD.test(head) && plain(next) && TITLE_WORD.test(next) && next.length <= 70 && next.split(/\s+/).length <= 6) head = `${head} | ${next}`;
    jobs.push({ at: i, headAt, head, line: l.slice(0, 160), range: r });
  }
  for (const [n, j] of jobs.entries()) {
    const to = n + 1 < jobs.length ? jobs[n + 1].headAt : scope.length;
    j.bullets = scope.slice(j.at + 1, to).filter(x => x.length >= 25).length;
    j.parts = j.head ? splitHead(j.head) : null;
    j.titled = TITLE_WORD.test(j.head);
  }
  if (!jobs.length) stop.push('no job with a date range was found: a parser builds the work history from dated entries, so each job needs its dates (for example "Jun 2020 - Present")');
  for (const [n, j] of jobs.entries()) {
    const who = `job ${n + 1}${j.head ? ` ("${j.head.slice(0, 50)}")` : ''}`;
    if (!j.head) stop.push(`${who}: no employer or title was found next to the dates`);
    else if (!j.parts) improve.push(`${who}: the employer and the title are not separated by a mark a parser knows ("Employer | Title" or "Title, Employer")`);
    else if (!j.titled && !NOT_A_JOB.test(j.head)) improve.push(`${who}: no job title word was recognised in "${j.head.slice(0, 60)}"`);
    if (j.range.end < j.range.start) stop.push(`${who}: the end date is before the start date (${j.range.raw})`);
    if (j.range.start > monthsOf(now) + 2) stop.push(`${who}: the start date, ${j.range.raw}, is in the future`);
    if (!j.bullets) improve.push(`${who}: nothing is written under it; a job with no lines reads as a gap in what was done`);
  }
  // Order and gaps, newest first.
  for (let n = 1; n < jobs.length; n++) {
    const newer = jobs[n - 1].range, older = jobs[n].range;
    if (older.start > newer.start && !(older.open && newer.open)) improve.push(`job ${n + 1} starts after job ${n}: put the newest job first (recruiters and parsers both read the top entry as the current one)`);
    const gap = newer.start - older.end;
    if (gap > 6 && older.end >= newer.start - 120) improve.push(`${gap} months with no job between "${(jobs[n].head || `job ${n + 1}`).slice(0, 40)}" (ends ${monthName(older.end)}) and "${(jobs[n - 1].head || `job ${n}`).slice(0, 40)}" (starts ${monthName(newer.start)}): name what the time was (study, relocation, a project) so a gap is explained, not guessed`);
  }
  // A short, dated line that is not a bullet and was not read as a job is the entry a parser would lose without saying so.
  const jobLines = new Set(jobs.map(j => j.at));
  for (const [i, l] of scope.entries()) {
    if (jobLines.has(i) || isBullet(l) || l.length > 100 || /[.!?]$/.test(l) || !readRange(l, now)) continue;
    improve.push(`the line "${l.slice(0, 70)}" holds a date range but was not read as a job: if it is a job, put the employer and title with the dates on one line`);
  }
  const styles = new Set(jobs.flatMap(j => j.range.styles));
  if (styles.size > 1) improve.push(`dates are written in ${styles.size} different ways (${[...styles].join('; ')}): use one way throughout, so every date is read the same`);
  // A line that has a year and a dash but no readable range is the date a parser silently loses.
  for (const l of scope.filter(x => !isBullet(x) && x.length <= 140 && !readRange(x, now))) {
    if (MONTHS_ONLY.test(l) || /\b(?:19|20)\d{2}\b\s*(?:-|\u2013|\u2014|to)\s*\S/i.test(l) || /\b(?:spring|summer|fall|autumn|winter|early|late)\s+(?:19|20)\d{2}/i.test(l) || /'\d{2}\s*(?:-|\u2013|to)/.test(l)) stop.push(`a date a parser cannot read: "${l.slice(0, 80)}" (write it as "Jun 2020 - Present" or "2018 - 2020")`);
  }

  const edu = (sec[heads.find(h => /EDUCATION/.test(h))] ?? []).filter(l => l.length > 6);
  if (!heads.some(h => /EDUCATION/.test(h))) stop.push('no Education heading: the software files the page by the standard headings');
  else if (!edu.some(l => DEGREE_OR_SCHOOL.test(l))) improve.push('no school or degree word was recognised under Education');
  const skillLines = Object.entries(sec).filter(([h]) => /SKILLS|COMPETENC|EXPERTISE|STRENGTHS/.test(h)).flatMap(([, l]) => l);
  const skills = skillLines.join(' \u00B7 ').split(/[\u00B7,;|\n]/).map(s => s.trim()).filter(s => s.length > 1);
  if (!skillLines.length) stop.push('no Skills heading: the software files the page by the standard headings');
  const words = lines.join(' ').split(/\s+/).filter(Boolean).length;
  if (words < 250) improve.push(`only ${words} words: a parser has little to match against`);
  if (words > 1100) improve.push(`${words} words: more than two pages of text; the later lines are the ones that get cut`);

  // Characters a parser, or the system after it, trips on.
  const raw = String(text ?? '');
  const lig = raw.match(/[\uFB00-\uFB06]/);
  if (lig) stop.push(`the ligature "${lig[0]}" is one character for two letters: a search for "${lig[0] === '\uFB01' ? 'fi' : 'the letters'}" does not match it (word processors insert it silently; turn ligatures off or retype the word)`);
  privateUse(raw, stop, improve);
  if (/\uFFFD|\(cid:\d+\)/.test(raw)) stop.push('the text holds replacement characters: a font did not map to letters, so the words are lost');
  if (/\p{Extended_Pictographic}/u.test(raw.replace(/[\u00A9\u00AE\u2122\u2190-\u21FF]/g, ''))) improve.push('an emoji or a pictogram is in the text: parsers drop it or read it as noise');
  const deco = raw.match(/^[\s]*[\u25BA\u25B6\u2713\u2714\u27A4\u27A2\u2756\u2605\u2606\u25A0\u25A1\u25C6\u25C7\u2726\u2192]/m);
  if (deco) improve.push(`"${deco[0].trim()}" is used as a bullet: the plain round bullet is the one every parser knows`);
  // Google Docs writes a zero-width space right after each bullet glyph (every committed Drive export has them): that one is the bullet's own marker and is harmless.
  if (/[\u200B-\u200F\u2060\uFEFF]/.test(raw.replace(/^\uFEFF/, '').replace(/^(\s*[\u2022\u25CF\u25CB\u25AA\u25E6\u00B7*-])\u200B/gm, '$1'))) stop.push('there is an invisible character in the text (a zero-width space or similar): a search for the word it sits in does not find it');
  // Acronyms: software matches the spelling it was given. Spell each out once, next to the short form.
  const lower = raw.toLowerCase().replace(/\s+/g, ' ');
  const unspelled = Object.entries(ACRONYMS).filter(([a, long]) => new RegExp(`(?<![A-Za-z0-9])${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`).test(raw) && !lower.includes(long.toLowerCase()));
  if (unspelled.length) improve.push(`written only in short form, so a search for the long form misses it: ${unspelled.slice(0, 6).map(([a, l]) => `${a} (${l})`).join('; ')}. Write it out once, in the skills line or the first bullet that uses it`);

  return {
    name, contact, sections: heads, words, skills: skills.length, education: edu.length,
    jobs: jobs.map(j => ({ head: j.head, employer_and_title_split: !!j.parts, title_word: j.titled, dates: j.range.raw, from: monthName(j.range.start), to: j.range.open ? 'Present' : monthName(j.range.end), bullets: j.bullets })),
    stop, improve,
  };
}

// ---------------------------------------------------------------------------------------------------- the Word file

const text = x => (x ?? '').toString('utf8');
const runsOf = xml => [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map(m => m[1]).join('');
const unescape = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** The paragraphs of a Word file in document order, tabs as a tab, as a parser that reads the XML would get them. */
export function docxLines(files) {
  const xml = text(files.get('word/document.xml'));
  return [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map(p => {
    const body = p[0].replace(/<w:tab\/>/g, '<w:t>\t</w:t>').replace(/<w:br\/>/g, '<w:t>\n</w:t>');
    // A list paragraph has no bullet character in the XML (the numbering supplies it); a parser draws one, so does this.
    const bullet = /<w:numPr>(?:(?!<\/w:numPr>)[\s\S])*<w:numId w:val="[1-9]\d*"/.test(body) ? '\u2022 ' : '';
    const t = unescape(runsOf(body));
    return t.trim() ? bullet + t : t;
  });
}

/** What in a Word file scrambles or hides text for a parser. { stop, improve } */
export function docxProblems(files) {
  const stop = [], improve = [];
  const doc = text(files.get('word/document.xml'));
  if (!doc) return { stop: ['this is not a Word document: word/document.xml is missing'], improve };
  const n = re => (doc.match(re) ?? []).length;
  const tables = n(/<w:tbl>/g);
  if (tables) stop.push(`${tables} table${tables > 1 ? 's' : ''}: many systems read a table cell by cell, in the wrong order, or skip it`);
  const boxes = n(/<w:txbxContent/g) + n(/<v:textbox/g);
  if (boxes) stop.push(`${boxes} text box${boxes > 1 ? 'es' : ''}: most systems do not read text inside a box at all`);
  const cols = [...doc.matchAll(/<w:cols\b[^>]*\bw:num="(\d+)"/g)].map(m => Number(m[1])).filter(c => c > 1);
  if (cols.length) stop.push('the page is set in more than one column: a parser reads across the columns and mixes the lines');
  if (n(/<w:object\b/g)) stop.push('an embedded object is in the file: it is not read');
  const pics = n(/<pic:pic\b/g) + n(/<v:imagedata\b/g);
  if (pics) improve.push(`${pics} picture${pics > 1 ? 's' : ''}: a picture is not read, so anything written in one is lost (a photo on a resume also invites bias; leave it out)`);
  if (n(/<w:vanish(?![^>]*w:val="(?:0|false)")[ /]/g)) stop.push('hidden text is in the file: systems that see it throw the resume out');
  // Only a run that holds visible characters can hide anything; white on a coloured band is a heading, not hidden text.
  const textRuns = [...doc.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].flatMap(p => {
    const shaded = /<w:shd\b[^>]*w:fill="(?!auto|FFFFFF)[0-9A-Fa-f]{6}"/i.test(p[0]);
    return [...p[0].matchAll(/<w:r[ >][\s\S]*?<\/w:r>/g)].map(r => ({ xml: r[0], shaded: shaded || /<w:shd\b[^>]*w:fill="(?!auto|FFFFFF)[0-9A-Fa-f]{6}"/i.test(r[0]), text: runsOf(r[0]).trim() })).filter(r => r.text);
  });
  if (textRuns.some(r => /<w:color\b[^>]*w:val="FFFFFF"/i.test(r.xml) && !r.shaded)) stop.push('white text is in the file: it is read by the system and not by a person, which gets a resume thrown out');
  if (textRuns.some(r => { const m = r.xml.match(/<w:sz\b[^>]*w:val="(\d+)"/); return m && Number(m[1]) < 14; })) stop.push('text smaller than 7 points is in the file: it reads as hidden text');
  if (n(/<w:ins\b/g) + n(/<w:del\b/g)) stop.push('tracked changes are still in the file: the system reads the deleted words too; accept or reject them all');
  if (files.has('word/comments.xml')) improve.push('comments are still in the file: remove them before it is sent');
  if (n(/<w:sdt>/g)) improve.push('a content control (a fill-in box) is in the file: some systems skip its text');
  if (n(/<w:footnoteReference\b/g)) improve.push('a footnote is in the file: many systems skip footnotes, so keep nothing important there');
  const fields = [...doc.matchAll(/<w:instrText[^>]*>([^<]*)</g)].map(m => m[1].trim().split(/\s+/)[0].toUpperCase()).filter(f => f && !['HYPERLINK', 'PAGE', 'NUMPAGES'].includes(f));
  if (fields.length) improve.push(`a field code (${[...new Set(fields)].join(', ')}) is in the text: a parser may read the code instead of the result`);
  for (const [name, buf] of files) {
    if (!/^word\/(?:header|footer)\d*\.xml$/.test(name)) continue;
    const t = unescape(runsOf(text(buf))).trim();
    if (!t || /^\d+$/.test(t)) continue;
    if (EMAIL.test(t) || PHONE.test(t)) stop.push(`the contact details are in the ${name.includes('header') ? 'header' : 'footer'} ("${t.slice(0, 50)}"): most systems skip headers and footers, so the application arrives with no way to reach the person`);
    else improve.push(`the ${name.includes('header') ? 'header' : 'footer'} holds "${t.slice(0, 50)}": systems skip it, so nothing important goes there`);
  }
  return { stop, improve };
}

// ---------------------------------------------------------------------------------------------------- the PDF

/** pdffonts rows: [{ name, type, encoding, embedded, unicode }] */
export function parseFonts(out) {
  return String(out ?? '').split('\n').slice(2).map(l => l.match(/^(\S+)\s+(.+?)\s{2,}(\S+)\s+(yes|no)\s+(yes|no)\s+(yes|no)\s+\d+\s+\d+\s*$/))
    .filter(Boolean).map(m => ({ name: m[1], type: m[2].trim(), encoding: m[3], embedded: m[4] === 'yes', unicode: m[6] === 'yes' }));
}

/**
 * A two-column page: many lines whose second block starts at the SAME place across the page. A right-aligned date or location on each entry does not count
 * (those start at a different place on every line, because they are aligned by their right edge), and neither does a lone block of dates.
 */
export function columnLikeLines(layout) {
  const lines = String(layout ?? '').split('\n').filter(l => l.trim());
  const starts = [];
  for (const l of lines) {
    const t = l.replace(/\s+$/, '');
    const m = [...t.matchAll(/\S+(?:\s\S+)*/g)].map(x => ({ at: x.index, text: x[0] }));   // blocks: runs of words separated by single spaces
    const blocks = [];
    for (const x of t.matchAll(/\S(?:\S|\s(?=\S)|\s{1,3}(?=\S))*/g)) blocks.push({ at: x.index, text: x[0] });
    void m;
    const gaps = [...t.matchAll(/\S\s{4,}(?=\S)/g)];
    if (!gaps.length) continue;
    const last = gaps[gaps.length - 1];
    const at = last.index + last[0].length, right = t.slice(at);
    if (right.length < 12 || RANGE.test(right) || SHARED.test(right) || /^[\w\s,.]*\b(?:19|20)\d{2}\b[\s\w().]*$/.test(right) || looksLikePlace(right.trim())) continue;
    starts.push(at);
  }
  let best = 0;
  for (const a of new Set(starts)) best = Math.max(best, starts.filter(x => Math.abs(x - a) <= 1).length);
  return { two: best, of: lines.length };
}

/** The things to read from a PDF: its text (reading order), its text with the layout kept, its fonts and its info. */
export function pdfRead(file) {
  const run = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) {
    if (e.code === 'ENOENT') throw new Error('pdftotext is missing: python3 engine/resume-tools/resume-preflight.py prints the install line', { cause: e });
    return { failed: e.killed || e.signal ? 'it took too long to read' : String(e.stderr || e.message) };
  } };
  const info = run('pdfinfo', [file]);
  const raw = run('pdftotext', ['-enc', 'UTF-8', file, '-']);
  const layout = run('pdftotext', ['-enc', 'UTF-8', '-layout', file, '-']);
  const fonts = run('pdffonts', [file]);
  return { raw: typeof raw === 'string' ? raw : '', layout: typeof layout === 'string' ? layout : '', fonts: typeof fonts === 'string' ? fonts : '', info: typeof info === 'string' ? info : '', failed: [info, raw].find(x => x?.failed)?.failed ?? null, bytes: statSync(file).size };
}

/** What in a PDF an applicant system would trip on. { stop, improve, pages, fonts } */
export function pdfProblems(read, { maxPages = 2 } = {}) {
  const stop = [], improve = [];
  if (read.failed) return { stop: [`the PDF could not be opened (${String(read.failed).trim().slice(0, 100)}); a system that cannot open it reads nothing`], improve, pages: null, fonts: [] };
  const info = Object.fromEntries(String(read.info).split('\n').map(l => l.match(/^([^:]+):\s*(.*)$/)).filter(Boolean).map(m => [m[1].trim(), m[2].trim()]));
  const pages = Number(info.Pages) || null;
  const chars = String(read.raw).replace(/\s+/g, '').length;
  if (/^yes/i.test(info.Encrypted ?? '') && chars < 150) stop.push('the PDF is password protected: a system that cannot open it reads nothing');
  else if (/^yes/i.test(info.Encrypted ?? '')) improve.push('the PDF carries an owner password: most systems open it, but some refuse; save a plain copy for applications');
  if (chars < 150) stop.push(`only ${chars} characters can be copied out of the PDF: it is a picture of text, and a parser reads nothing from a picture`);
  const fonts = parseFonts(read.fonts);
  const t3 = fonts.filter(f => /type 3/i.test(f.type));
  if (t3.length) stop.push(`a font of a kind (Type 3: ${t3.map(f => f.name).join(', ')}) that often copies out as blanks: save the PDF again from the original document`);
  // A standard font with a standard encoding copies out fine with no map; a font addressed by glyph number (Identity) with no map does not.
  const noMap = fonts.filter(f => !f.unicode && !/type 3/i.test(f.type) && (/identity/i.test(f.encoding) || /cid/i.test(f.type)));
  if (noMap.length) stop.push(`the font ${noMap.map(f => f.name).join(', ')} has no map back to letters: the words may copy out as garbage`);
  const loose = fonts.filter(f => !f.embedded);
  if (loose.length) improve.push(`the font ${loose.map(f => f.name).join(', ')} is not stored in the file: another computer may draw different letters, and the layout moves`);
  const flat = String(read.raw);
  if (/\(cid:\d+\)|\uFFFD/.test(flat)) stop.push('the text copies out as codes or replacement marks: a font does not map to letters');
  const lig = flat.match(/[\uFB00-\uFB06]/);
  if (lig) stop.push(`the ligature "${lig[0]}" is one character for two letters: a search for the word does not find it; turn ligatures off in the document and save the PDF again`);
  privateUse(flat, stop, improve);
  const col = columnLikeLines(read.layout);
  if (col.two >= 8 && col.two / Math.max(col.of, 1) >= 0.15) stop.push(`${col.two} of ${col.of} lines hold a second block that starts in the same place: the page reads as two columns, and a parser reads across them`);
  if (pages && pages > maxPages) improve.push(`${pages} pages: the setting is ${maxPages}; the later pages are the ones that get cut`);
  if (read.bytes > 2_000_000) improve.push(`the file is ${(read.bytes / 1e6).toFixed(1)} MB: some systems refuse a file over 2 MB`);
  return { stop, improve, pages, fonts: fonts.map(f => `${f.name} (${f.type}${f.embedded ? ', stored' : ', not stored'})`) };
}

/** The Word file at `path`, opened. */
export const openDocx = path => readZip(readFileSync(path));

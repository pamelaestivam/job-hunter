/**
 * page-capture.mjs: what a person sees on a posting page, as data.
 *
 * ## Why this exists (the coach, 2026-10-24, "treat this as high criticality")
 *
 * A browser read of one Meta posting saw FIVE minimum and TEN
 * preferred qualifications, a pay range, two departments, four locations behind an expander and
 * a live "Apply now" button. The pipeline saw a two-sentence summary. The page's own structured
 * data (JSON-LD) carried the intro, the responsibilities and ONE merged `qualifications` field
 * holding both lists with no marker, so a first fit read called seven preferred lines minimums.
 * The pay, the departments, the status and the split were not in the document at all: Meta draws
 * them in the browser after the page loads.
 *
 * So there are now three ways a requisition's real page reaches the pipeline, and all three
 * produce the SAME object, the capture below, so everything downstream (the fit read, the kit,
 * the brief, the liveness note) reads one shape:
 *
 *   rendered       `render-page.mjs` opens the page in a real browser and reads what is drawn.
 *   hark_capture   a Hark debrief committed under `hark/debriefs/applications/<requisition>/`
 *                  (`parseHarkCapture` below). Hark's browser already ran the page's scripts.
 *   pasted_text    the older human path, unchanged (`ingest.mjs --text`).
 *
 * ## What a capture is
 *
 *   { schema, source, url, final_url, captured_at, browser, signed_in,
 *     status: { controls: [button texts], closed_notice: string|null },
 *     header: { title, locations: [], departments: [], raw: {...} },
 *     sections: [{ heading, kind, items: [], paragraphs: [], repeats: n }],
 *     compensation: { raw, currency, min, max, period, extras: [] } | null,
 *     ld_json: [string],
 *     completeness: { footer_reached, counts_agree, notes: [] },
 *     differences: [string], not_on_page: [string],
 *     diagnostics: { ... where the read broke, if it did } }
 *
 * `kind` is one of: intro, responsibilities, minimum, preferred, qualifications (a heading the
 * page wrote without saying which), about, compensation, legal, chrome, other.
 *
 * ## The one rule this module holds
 *
 * **A list is "minimum" or "preferred" only because the PAGE'S OWN HEADING says so.** A merged,
 * unlabelled list is never promoted to either (see `UNSPLIT_HEADING` and `lib/jd.mjs`). That is
 * the exact mistake of 2026-10-24, and it is the more damaging direction: a nice-to-have she is
 * missing becomes a disqualification she talks herself out of.
 */

import { CLOSED_PHRASES } from './liveness.mjs';
import { qualifications, classify } from './jd.mjs';

export const CAPTURE_SCHEMA = 'youwork.capture.v1';

/**
 * The heading a list gets when the only source for it merges minimum and preferred lines (the
 * employer's structured data does). `lib/jd.mjs` recognises the literal word UNSPLIT and files
 * the list in its own bucket, which the kit prints as "not yet verified", never as required.
 */
export const UNSPLIT_HEADING = 'Qualifications (UNSPLIT: minimum and preferred merged)';

const norm = s => String(s ?? '').replace(/\s+/g, ' ').trim();

/* ──────────────────────────────────────────────────────────── headings */

const CHROME_HEADING = /^(?:apply for this job|apply now|find your role|similar jobs|related jobs|share this job|bookmark this job|sign up)\b/i;
const CHROME_TEXT = /\b(?:view jobs|sign up to ask follow-up questions|recruiters can view your conversations with ai|explore jobs that match your skills)\b/i;

/**
 * What kind of section does this heading open?
 *
 * The JD parser (`lib/jd.mjs` `classify`) is the ONE definition of which headings open a required,
 * a preferred or a responsibilities list. This function delegates to it, so the capture and the
 * parser cannot disagree about a heading ("About you", "What you bring", "Bonus points", "Not
 * required but helpful", "Minimum", "Additional qualifications" all disagreed before, on 2026-10-24,
 * and each disagreement put a preferred line in the required list or lost a required one). Only
 * what `classify` has no opinion on (introduction, chrome, legal, pay, about) is decided here.
 */
export function headingKind(heading) {
  const h = norm(heading);
  if (!h || /^\(no heading\)$/i.test(h)) return 'intro';
  if (CHROME_HEADING.test(h)) return 'chrome';
  const k = classify(h);
  if (k === 'unsplit') return 'unsplit';
  if (k === 'preferred') return 'preferred';
  if (k === 'responsibilities') return 'responsibilities';
  if (k === 'required') return /\b(?:minimum|basic|required)\b/i.test(h) ? 'minimum' : 'qualifications';
  if (/\bequal (?:employment|opportunity)\b|\beeo\b|\baccommodations?\b|\bprivacy\b/i.test(h)) return 'legal';
  if (/\bcompensation\b|\bsalary\b|\bpay (?:range|transparency)\b|\bbenefits\b/i.test(h)) return 'compensation';
  if (/^about\b/i.test(h)) return 'about';
  return 'other';
}

/* ──────────────────────────────────────────────────────────── pay */

/**
 * The pay a page states. Generic on purpose, and CAREFUL: a wrong figure is printed to the coach as
 * "Pay as the page states it". Handles "$152,000/year to $213,000/year + bonus", "$120,000 - $150,000
 * USD annually", "USD 90k to 110k", "£60,000 - £75,000", "CAD $100,000 - $130,000", "Up to $150,000 per
 * year" (a cap, so max with no min), "$45/hour to $60/hour", "$2,500/week", "between $90,000 and
 * $110,000". Refuses "$50 million", "$10 to $12 million", "$20 - $25 per day", and a range whose second
 * figure is a year or more than six times the first. Reads the period only from words that FOLLOW a
 * figure ("(hourly equivalent $57.69 ...)" after the annual range must not make the range hourly).
 * Use `payFromText` on a whole posting: it reads only lines that carry a pay cue.
 */
const CUR = String.raw`(?:(?:USD|CAD|EUR|GBP|AUD)\s?(?:US\$|C\$|A\$|R\$|\$)?|US\$|C\$|A\$|R\$|\$|\u20ac|\u00a3)`;
const NUM = String.raw`(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?\s?[kK]\b|\d{2,7}(?:\.\d{1,2})?)`;
const PERIOD_AFTER = /^\s*(?:USD|CAD|EUR|GBP|AUD)?\s*(?:(?:\/\s*|per\s+|an?\s+)(year|yr|annum|month|mo|week|wk|hour|hr)\b|\b(annually|yearly|monthly|weekly|bi-?weekly|hourly|gross annual|per annum)\b)/i;
const NOT_PAY_AFTER = /^\s*(?:million|billion|bn|m\b|b\b)|^\s*(?:per|\/)\s*(?:day|ticket|unit|user|seat|click|lead|view|impression|transaction)\b/i;
// Words that say a figure is PAY. Period words (per year, annually) are deliberately absent: a budget "of $500,000 per year" has them too.
const PAY_CUE = /\b(?:salary|pay|base|compensation|ote|bonus|equity|on-target|target cash)\b/i;

const currencyOf = tok => {
  const t = String(tok ?? '').toUpperCase();
  if (/\u20ac|EUR/.test(t)) return 'EUR';
  if (/\u00a3|GBP/.test(t)) return 'GBP';
  if (/C\$|CAD/.test(t)) return 'CAD';
  if (/A\$|AUD/.test(t)) return 'AUD';
  if (/R\$/.test(t)) return 'BRL';
  return 'USD';
};
const toNumber = x => {
  const v = String(x).replace(/[\s,]/g, '');
  return /k$/i.test(v) ? Math.round(parseFloat(v) * 1000) : parseFloat(v);
};
const normPeriod = x => {
  const v = String(x ?? '').toLowerCase().replace(/\s+/g, ' ');
  if (!v) return null;
  if (/^(?:yr|year|annually|yearly|annum|per annum|gross annual)$/.test(v)) return 'year';
  if (/^(?:mo|month|monthly)$/.test(v)) return 'month';
  if (/^(?:wk|week|weekly)$/.test(v)) return 'week';
  if (/^bi-?weekly$/.test(v)) return 'biweek';
  if (/^(?:hr|hour|hourly)$/.test(v)) return 'hour';
  return v;
};
const periodFollowing = rest => { const m = String(rest).match(PERIOD_AFTER); return m ? normPeriod(m[1] || m[2]) : null; };

export function extractPay(text) {
  const t = String(text ?? '');
  const sep = String.raw`(?:\s*(?:to|-|\u2013|\u2014)\s*|\s+and\s+)`;
  // "between $X and $Y" is the only place `and` separates a range; elsewhere "$10,000 signing bonus and
  // 15,000 equity units" would read as pay.
  const between = new RegExp(`\\bbetween\\s+(${CUR})\\s?${NUM}\\s+and\\s+(?:${CUR})?\\s?${NUM}`, 'i');
  const range = new RegExp(`(${CUR})\\s?${NUM}(\\s*(?:/\\s*\\w+|per\\s+\\w+|an?\\s+\\w+|USD|CAD|EUR|GBP)?)\\s*(?:to|-|\\u2013|\\u2014)\\s*(?:${CUR})?\\s?${NUM}`, 'i');
  const upto = new RegExp(`\\bup to\\s+(${CUR})\\s?${NUM}`, 'i');
  const one = new RegExp(`(${CUR})\\s?${NUM}`, 'i');

  const build = (m, lo, hi, tokIdx, endIdx, extra = {}) => {
    const line = lineAround(t, m.index);
    const after = t.slice(endIdx, endIdx + 40);
    const before = t.slice(Math.max(0, m.index - 24), m.index);
    let period = periodFollowing(after);
    if (!period && /\bhourly\b/i.test(before)) period = 'hour';
    return { raw: norm(line), currency: currencyOf(m[tokIdx]), min: lo, max: hi, period, extras: extrasOf(line), region: regionOf(line), ...extra };
  };

  let m = t.match(between);
  if (m) {
    const lo = toNumber(m[2]), hi = toNumber(m[3]);
    const end = m.index + m[0].length;
    if (hi >= lo && hi / lo <= 6 && !NOT_PAY_AFTER.test(t.slice(end, end + 14))) return build(m, lo, hi, 1, end);
  }
  m = t.match(range);
  if (m) {
    const lo = toNumber(m[2]), hi = toNumber(m[4]);
    const end = m.index + m[0].length;
    const mid = m[3] ?? '';                                   // text between the first figure and the separator
    if (hi >= lo && hi / lo <= 6 && !NOT_PAY_AFTER.test(mid) && !NOT_PAY_AFTER.test(t.slice(end, end + 14))) {
      const r = build(m, lo, hi, 1, end);
      // "$45/hour to $60/hour": the period may sit on the FIRST figure only.
      if (!periodFollowing(t.slice(end, end + 40))) r.period = periodFollowing(mid) ?? r.period;
      return r;
    }
  }
  m = t.match(upto);
  if (m) {
    const hi = toNumber(m[2]); const end = m.index + m[0].length;
    if (!NOT_PAY_AFTER.test(t.slice(end, end + 14)) && periodFollowing(t.slice(end, end + 40))) return build(m, null, hi, 1, end);
  }
  m = t.match(one);
  if (m) {
    const lo = toNumber(m[2]); const end = m.index + m[0].length;
    const period = periodFollowing(t.slice(end, end + 40));
    if (period && !NOT_PAY_AFTER.test(t.slice(end, end + 14))) return build(m, lo, null, 1, end);
  }
  return null;
}

/**
 * Pay from a whole posting's SECTIONS. In sections that are about pay (compensation, about, legal, other,
 * the introduction) every line is read; in the lists (responsibilities, minimum, preferred) only lines
 * that carry a pay cue are, so "Own paid media budgets of $500,000 - $2,000,000 per year" in a
 * responsibilities list can never be taken for the salary.
 */
export function payFromSections(sections) {
  const listKinds = new Set(['responsibilities', 'minimum', 'preferred', 'qualifications', 'unsplit']);
  for (const s of sections ?? []) {
    if (s.kind === 'chrome') continue;
    for (const line of [...(s.blocks ?? []).map(b => b.text), ...(s.blocks ? [] : [...s.paragraphs, ...s.items])]) {
      if (listKinds.has(s.kind) && !PAY_CUE.test(line)) continue;
      const r = extractPay(line);
      if (r) return r;
    }
  }
  return null;
}

function lineAround(t, idx) {
  const start = t.lastIndexOf('\n', idx) + 1;
  let end = t.indexOf('\n', idx);
  if (end < 0) end = t.length;
  return t.slice(start, end);
}
const extrasOf = s => ['bonus', 'equity', 'benefits', 'commission', 'stock', 'rsu']
  .filter(w => new RegExp(`\\b${w}\\b`, 'i').test(s));
const regionOf = s => {
  const m = String(s).match(/^\s*([A-Z][A-Za-z .,&'-]{2,60}?):\s*(?=\$|US\$|USD)/);
  return m && !/^(?:salary|pay|base pay|compensation|base salary|range|total target cash|target cash|ote|total compensation|base)$/i.test(m[1].trim()) ? norm(m[1]) : null;
};

/* ──────────────────────────────────────────────────────────── building sections */

/**
 * Group an ordered list of blocks into sections.
 *
 * A block is `{ type: 'heading' | 'item' | 'text', text }`. A heading opens a section; items and
 * text before the first heading belong to a section with no heading (the introduction). Items that
 * repeat inside one section are kept ONCE and counted, because employers do paste the same
 * bullet twice (Meta repeated three preferred bullets verbatim) and a requirement list that
 * counts one ask twice overstates the bar.
 */
export function sectionsFromBlocks(blocks) {
  const out = [];
  let cur = null;
  const open = heading => { cur = { heading, kind: headingKind(heading), items: [], paragraphs: [], blocks: [], repeats: 0, raw_item_count: 0 }; out.push(cur); };
  const LIST_LABEL_KINDS = new Set(['preferred', 'minimum', 'responsibilities']);
  for (const b of blocks ?? []) {
    const text = norm(b.text);
    if (!text) continue;
    if (b.type === 'heading') { open(text); continue; }
    if (!cur) open('(no heading)');
    // A sub-label written as a plain line inside a section ("Nice to have", "**Preferred qualifications:**")
    // opens a section of its own. Left as a paragraph it was emitted AFTER the section's items, and every
    // preferred bullet beneath it was filed as required (stress test, 2026-10-24).
    if (b.type === 'text') {
      const label = text.replace(/^#+\s*/, '').replace(/^\*+|\*+$/g, '').replace(/:\s*$/, '').trim();
      if (label.length <= 80 && !/[.!?]$/.test(label) && LIST_LABEL_KINDS.has(headingKind(label))) { open(label); continue; }
    }
    if (b.type === 'item') {
      cur.raw_item_count++;
      if (cur.items.includes(text)) cur.repeats++; else { cur.items.push(text); cur.blocks.push({ type: 'item', text }); }
    } else {
      cur.paragraphs.push(text); cur.blocks.push({ type: 'text', text });
    }
  }
  // A "(no heading)" section after the introduction that holds ONLY site furniture is chrome. A section
  // with a line that is not furniture stays, so a short real line ("MBA a plus") is never dropped as chrome.
  const FURNITURE = /^(?:view jobs|apply now|learn more|find your role|share|bookmark(?: this job)?|sign up.*|save)$/i;
  for (let i = 1; i < out.length; i++) {
    const s = out[i];
    if (s.kind === 'intro' && [...s.items, ...s.paragraphs].every(x => CHROME_TEXT.test(x) || FURNITURE.test(x))) s.kind = 'chrome';
  }
  return out;
}

const CANONICAL_HEADING = { minimum: 'Minimum Qualifications', preferred: 'Preferred Qualifications', responsibilities: 'Responsibilities', qualifications: 'Qualifications' };

/**
 * The posting text the rest of the pipeline already knows how to read.
 *
 * `lib/jd.mjs` decides which list a line belongs to from the HEADING above it, and it recognises
 * fewer headings than a page can use. So this does not hand it the page's own wording: every list is
 * written under the CANONICAL heading for its kind ("Minimum Qualifications", "Preferred
 * Qualifications", "Responsibilities"), and every section that is NOT a requirement list (about, pay,
 * a team blurb, a second unlabelled block) is written under a heading carrying the sentinel
 * "(NOT A REQUIREMENT LIST)", which the parser treats as the end of the open list. Before this, a
 * "Great to have" list, a "Locations" list or an "About Meta" paragraph after the Minimum list was
 * swallowed into it (review, 2026-10-24: the invariant "a preferred line never lands in required"
 * did not hold on the capture path). The page's own heading words stay in `sections`.
 * Chrome and legal text are left out of the description.
 */
export function captureToPostingText(capture) {
  const L = [];
  let first = true;
  for (const s of capture.sections ?? []) {
    if (s.kind === 'chrome' || s.kind === 'legal') continue;
    const blocks = s.blocks ?? [...s.items.map(text => ({ type: 'item', text })), ...s.paragraphs.map(text => ({ type: 'text', text }))];
    if (s.kind === 'intro' && first) {
      for (const b of blocks) L.push(b.type === 'item' ? `- ${b.text}` : b.text, b.type === 'item' ? '' : '');
      first = false;
      continue;
    }
    first = false;
    const list = CANONICAL_HEADING[s.kind];
    if (list) {
      L.push(list);
      for (const b of blocks) {
        // Short unbulleted lines under a list heading are list items written without a bullet
        // ("Fluent in Portuguese"); the JD parser would drop any under 30 characters.
        const itemLike = b.type === 'item' || (b.text.length <= 300 && !/[.!?]\s+[A-Z]/.test(b.text) && !/:$/.test(b.text));
        L.push(itemLike ? `- ${b.text}` : b.text);
      }
    } else {
      // The sentinel line must stay short enough for the parser to see it as a heading at all.
      L.push(`${String(s.heading).replace(/^\(no heading\)$/i, 'Other').slice(0, 40)} (NOT A REQUIREMENT LIST)`);
      for (const b of blocks) L.push(b.type === 'item' ? `- ${b.text}` : b.text);
    }
    L.push('');
  }
  return L.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/** The numbers a person checks first: how many lines in each list. */
export function sectionCounts(capture) {
  const by = {};
  for (const s of capture.sections ?? []) {
    if (s.kind === 'chrome' || s.kind === 'legal' || s.kind === 'intro') continue;
    by[s.kind] = (by[s.kind] ?? 0) + s.items.length;
  }
  return by;
}

export function closedNoticeIn(text) {
  const t = norm(text).toLowerCase();
  for (const p of CLOSED_PHRASES) if (typeof p === 'string' && t.includes(p)) return p;
  return null;
}

/* ──────────────────────────────────────────────────────────── Hark's capture */

const ITEM_RE = /^(?:[-*]|\d{1,2}[.)])\s+/;
const bullets = body => String(body ?? '').split('\n').map(l => l.trim()).filter(l => /^[-*]\s+/.test(l)).map(l => l.replace(/^[-*]\s+/, '').trim());
const kv = line => { const m = line.match(/^([^:]{2,80}):\s*(.*)$/); return m ? [m[1].trim(), m[2].trim()] : null; };

function splitSections(md, level) {
  const re = new RegExp(`^${'#'.repeat(level)} (?!#)(.*)$`, 'gm');
  const hits = [...md.matchAll(re)];
  return hits.map((m, i) => ({
    heading: m[1].trim(),
    body: md.slice(m.index + m[0].length, i + 1 < hits.length ? hits[i + 1].index : md.length).replace(/^\n+|\n+$/g, ''),
  }));
}

/**
 * Parse a Hark posting-capture debrief (the format `hark/posting-capture-template.md` asks for)
 * into a capture. STRICT about the one thing that matters, section 3 (the posting text): a
 * capture with no section 3 is refused rather than guessed at. Lenient about wording elsewhere,
 * because Hark's own phrasing varies ("Location 1:" vs "Locations:").
 *
 * @returns {{ok: true, capture: object} | {ok: false, error: string}}
 */
export function parseHarkCapture(md, { sourcePath = null } = {}) {
  const text = String(md ?? '').replace(/\r\n/g, '\n');
  const top = [];
  for (const sec of splitSections(text, 2)) {
    // A `##` heading that is not one of the numbered sections ("## Minimum Qualifications" written by Hark
    // inside section 3) belongs to the section above it, never ends it.
    if (top.length && !/^\d+\./.test(sec.heading)) top[top.length - 1].body += `\n### ${sec.heading}\n${sec.body}`;
    else top.push({ ...sec });
  }
  const get = n => top.find(s => new RegExp(`^${n}\\.`).test(s.heading));
  const s0 = get(0), s1 = get(1), s2 = get(2), s3 = get(3), s4 = get(4), s5 = get(5), s6 = get(6), s7 = get(7), s8 = get(8), s9 = get(9);
  if (!s3 || !/\S/.test(s3.body)) return { ok: false, error: 'the capture has no section 3 (the posting text), so there is nothing to read' };

  const facts = {};
  for (const b of bullets(s0?.body)) {
    const p = kv(b) ?? (b.match(/^(.+?\?)\s+(.+)$/) ? [b.match(/^(.+?\?)\s+(.+)$/)[1], b.match(/^(.+?\?)\s+(.+)$/)[2]] : null);
    if (p) facts[p[0].toLowerCase()] = p[1] ?? p[1];
  }
  const pick = re => Object.entries(facts).find(([k]) => re.test(k))?.[1] ?? null;

  const controls = [];
  let closed = null;
  // A bullet that says there is NO notice ("none found", "not closed", "No notice that the position has
  // been filled") is not one.
  const NEGATED = /^(?:no|none|not)\b|\b(?:no|none|without|not)\s+(?:a\s+)?(?:closed|filled|paused|notice|banner)\b|:\s*(?:none|no|n\/a|not shown)\b/i;
  for (const b of bullets(s1?.body)) {
    const quoted = [...b.matchAll(/["\u201c]([^"\u201d]{2,60})["\u201d]/g)].map(m => m[1]);
    if (/button|control/i.test(b) && quoted.length) {
      for (const q of quoted) { if (closedNoticeIn(q)) closed = closed ?? q; else controls.push(q); }
    } else if (NEGATED.test(b)) {
      continue;
    } else if (/closed|filled|paused|no longer|expired/i.test(b)) {
      closed = closed ?? (quoted[0] ?? b);
    }
  }
  const noticeFromText = closedNoticeIn(String(s1?.body ?? '').split('\n').filter(l => !NEGATED.test(l.replace(/^[-*]\s+/, ''))).join('\n'));
  if (!closed && noticeFromText) closed = noticeFromText;

  const header = { title: null, locations: [], departments: [], raw: {} };
  let expectedLocations = null;
  const addTo = (arr, v) => { for (const x of String(v).split(/\s*[;\u00b7|]\s*|\s*\n\s*/).map(t => t.trim()).filter(Boolean)) if (!arr.includes(x)) arr.push(x); };
  for (const b of bullets(s2?.body)) {
    const p = kv(b); if (!p) continue;
    const [k, v] = p; header.raw[k] = v;
    if (/^title$/i.test(k)) header.title = v;
    else if (/^locations?(?:\s*\d+)?$/i.test(k)) addTo(header.locations, v);
    else if (/^(?:department|team)s?(?:\s*\d+)?$/i.test(k)) addTo(header.departments, v);
    else if (/^locations?,?\s+as first displayed/i.test(k)) { const m = v.match(/\+\s*(\d+)\s+locations?/i); if (m) expectedLocations = Number(m[1]) + 1; }
  }

  // Section 3: "### heading" blocks; "- " lines are items; other non-empty lines are paragraphs.
  const blocks = [];
  for (const sec of splitSections(s3.body, 3)) {
    blocks.push({ type: 'heading', text: sec.heading });
    for (const raw of sec.body.split('\n')) {
      const l = raw.trim();
      if (!l) continue;
      if (ITEM_RE.test(l)) blocks.push({ type: 'item', text: l.replace(ITEM_RE, '') });
      else blocks.push({ type: 'text', text: l });
    }
  }
  // Text that precedes any "###" heading (Hark sometimes omits the first heading line).
  const lead = s3.body.split(/\n### /)[0];
  if (lead && !/^### /.test(s3.body) && /\S/.test(lead)) {
    const pre = lead.split('\n').map(x => x.trim()).filter(Boolean).map(x => ({ type: ITEM_RE.test(x) ? 'item' : 'text', text: x.replace(ITEM_RE, '') }));
    blocks.unshift({ type: 'heading', text: '(no heading)' }, ...pre);
  }
  const sections = sectionsFromBlocks(blocks);

  // Structured data, verbatim, from section 5's json code blocks.
  const ld = [...String(s5?.body ?? '').matchAll(/```(?:json)?\n([\s\S]*?)```/g)].map(m => m[1].trim());

  // The capture's own completeness table (section 6): "| heading | on page | in copy | expanded |".
  const rows = String(s6?.body ?? '').split('\n').filter(l => /^\|/.test(l) && !/^\|\s*-/.test(l)).map(l => l.split('|').slice(1, -1).map(c => c.trim()));
  const body = rows.slice(1);
  const num = c => { const m = String(c).match(/(\d+)/); return m ? Number(m[1]) : null; };
  const mismatched = body.filter(r => num(r[1]) != null && num(r[2]) != null && num(r[1]) !== num(r[2])).map(r => r[0]);
  // The table's "in my copy" column against what was PARSED: a parser that loses lines must not pass on
  // the capture's own say-so. Only the requirement lists are compared (the rest is prose).
  const norm2 = x => String(x).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const notes = [];
  for (const r of body) {
    const sec = sections.find(x => ['responsibilities', 'minimum', 'preferred', 'qualifications'].includes(x.kind) && norm2(x.heading) === norm2(r[0]));
    if (sec && num(r[2]) != null && num(r[2]) !== sec.raw_item_count) notes.push(`"${r[0]}": the capture's table says ${num(r[2])} lines in its copy, ${sec.raw_item_count} were parsed`);
  }
  if (expectedLocations != null && header.locations.length !== expectedLocations) notes.push(`the page showed "+N locations" for ${expectedLocations} offices in all, ${header.locations.length} were parsed from section 2`);

  const pay = payFromSections(sections) ?? extractPay(s4?.body);

  const footer = /\byes\b/i.test(pick(/footer/) ?? '');
  const capture = {
    schema: CAPTURE_SCHEMA,
    source: 'hark_capture',
    source_path: sourcePath,
    url: pick(/address you opened|address opened|^address/) ?? null,
    final_url: pick(/final address|redirect/) ?? null,
    captured_at: pick(/date and time/) ?? null,
    browser: pick(/browser/) ?? null,
    signed_in: /^no\b/i.test(pick(/signed in/) ?? '') ? false : (pick(/signed in/) ? true : null),
    status: { controls, closed_notice: closed },
    header,
    sections,
    compensation: pay,
    ld_json: ld,
    completeness: {
      footer_reached: footer,
      counts_agree: mismatched.length === 0 && notes.length === 0 && rows.length > 1,
      notes: [...(mismatched.length ? [`the capture's own count table disagrees for: ${mismatched.join(', ')}`] : []), ...notes],
    },
    differences: bullets(s7?.body).filter(b => !/^none noticed/i.test(b)),
    not_on_page: bullets(s8?.body),
    problems: bullets(s9?.body),
    diagnostics: {},
  };
  return { ok: true, capture };
}

/**
 * Has anyone read the requirement list as the PAGE splits it?
 *
 * The question behind the Meta mistake of 2026-10-24: the structured data held twelve qualification
 * lines in one list and the first fit read called all twelve minimums; the page said five minimum
 * and ten preferred (seven distinct). The verdict is derived from what the JD PARSER actually
 * produces from the text the brief will be written from (gate 3: one definition), never from a
 * parallel reading of the capture's headings: the two disagreed on 2026-10-24 and every
 * disagreement was a missed stop.
 *
 *   verified            a required list exists and the page or the text separated it from the rest
 *   unsplit_structured  only a merged list exists (the dangerous one)
 *   partially_unsplit   a required list exists AND merged lines sit beside it unseparated
 *   preferred_only      a preferred list and no required one (a nice-to-have list is never the bar)
 *   capture_incomplete  the capture itself says it stopped short or its own counts disagree
 *   parse_disagrees     the page showed more list lines than the parser filed
 *   none_found          no list at all
 */
export function requirementsVerdict({ capture = null, description = '', structuredFields = null } = {}) {
  if (capture) {
    const c = sectionCounts(capture);
    const pageReq = (c.minimum ?? 0) + (c.qualifications ?? 0);
    const pagePref = c.preferred ?? 0;
    const q = qualifications(captureToPostingText(capture));
    const comp = capture.completeness;
    if (comp && (comp.footer_reached === false || comp.counts_agree === false)) {
      return { verified: false, kind: 'capture_incomplete', basis: capture.source, reason: `the capture says it did not reach the footer or its own counts disagree${comp.notes?.length ? ` (${comp.notes.join('; ')})` : ''}` };
    }
    if (pageReq + pagePref === 0) return { verified: false, kind: 'none_found', basis: capture.source, reason: 'the page capture has no qualification section' };
    if (q.required.length + q.preferred.length < pageReq + pagePref) {
      return { verified: false, kind: 'parse_disagrees', basis: capture.source, reason: `the page showed ${pageReq + pagePref} list lines and the parser filed ${q.required.length + q.preferred.length}` };
    }
    if (q.required.length === 0) return { verified: false, kind: 'preferred_only', basis: capture.source, reason: 'the page lists preferred lines and no minimum list' };
    return { verified: true, kind: 'verified', basis: capture.source, reason: `the page's own headings split the list: ${q.required.length} required, ${q.preferred.length} preferred${c.qualifications ? ` (${c.qualifications} under a plain Qualifications heading, filed as required as the page wrote it)` : ''}` };
  }
  const q = qualifications(description);
  const sd = q.unsplit.length || structuredFields?.qualification_items || 0;
  if (q.required.length && !q.unsplit.length) {
    return { verified: true, kind: 'verified', basis: 'page_text', reason: `the text carries its own headings: ${q.required.length} required, ${q.preferred.length} preferred` };
  }
  if (q.required.length && q.unsplit.length) {
    return { verified: false, kind: 'partially_unsplit', basis: 'page_text', reason: `${q.required.length} required lines are labelled, and ${q.unsplit.length} more qualification lines sit in the structured data with no minimum/preferred marker` };
  }
  if (q.preferred.length && !sd) return { verified: false, kind: 'preferred_only', basis: 'page_text', reason: 'only a preferred list was found, no required one' };
  if (sd) return { verified: false, kind: 'unsplit_structured', basis: 'structured_data', reason: `the structured data merges ${sd} qualification lines with no minimum/preferred marker${q.preferred.length ? ` (${q.preferred.length} are labelled preferred in the text)` : ''}` };
  return { verified: false, kind: 'none_found', basis: 'none', reason: 'no requirement list was found in what was read' };
}

/**
 * Does this capture describe THIS requisition? A capture is accepted only when the address it records
 * carries the requisition number. A missing address is refused (it cannot be checked), never assumed.
 */
export function captureMatchesRequisition(capture, requisition) {
  const said = [capture?.url, capture?.final_url].filter(Boolean).join(' ');
  if (!said) return { ok: false, reason: 'the capture does not record the address it opened, so it cannot be tied to this requisition' };
  if (requisition && !said.includes(String(requisition))) return { ok: false, reason: `the capture records ${capture.url ?? capture.final_url}, which is not requisition ${requisition}` };
  return { ok: true };
}

/* ──────────────────────────────────────────────────────────── comparing reads */

/**
 * What the page says that a structured read did not, as plain sentences. Printed by the ingest
 * report and stored on the record so the gap is never silent (a break must be IDENTIFIABLE).
 */
export function compareCaptureToStructured(capture, structured) {
  const out = [];
  if (!structured) return out;
  const counts = sectionCounts(capture);
  const pageReq = (counts.minimum ?? 0) + (counts.preferred ?? 0) + (counts.qualifications ?? 0);
  const sd = structured.qualification_items ?? null;
  if (sd != null && pageReq && sd !== pageReq) {
    out.push(`the structured data lists ${sd} qualification lines in one list; the page lists ${counts.minimum ?? 0} minimum and ${counts.preferred ?? 0} preferred`);
  } else if (sd != null && (counts.minimum || counts.preferred)) {
    out.push(`the structured data lists ${sd} qualification lines in ONE list with no minimum/preferred marker; the page splits them ${counts.minimum ?? 0} minimum and ${counts.preferred ?? 0} preferred`);
  }
  if (capture.compensation && !structured.compensation) out.push(`the page states pay (${capture.compensation.raw}); the structured data does not`);
  if (capture.header.departments.length && !structured.department) out.push(`the page names departments (${capture.header.departments.join(', ')}); the structured data does not`);
  if (capture.header.locations.length && structured.locations?.length !== capture.header.locations.length) {
    out.push(`the page lists ${capture.header.locations.length} locations; the structured data lists ${structured.locations?.length ?? 0}`);
  }
  if (capture.status.controls.length) out.push(`the page shows the controls: ${capture.status.controls.join(', ')}`);
  if (capture.status.closed_notice) out.push(`the page carries a closed notice: ${capture.status.closed_notice}`);
  for (const d of capture.differences ?? []) out.push(`the capture noted: ${d}`);
  return out;
}

/** The small, stable summary stored on the inbox record. */
export function captureSummary(capture, differences = []) {
  return {
    source: capture.source,
    source_path: capture.source_path ?? null,
    captured_at: capture.captured_at ?? null,
    signed_in: capture.signed_in ?? null,
    status_controls: capture.status.controls,
    closed_notice: capture.status.closed_notice,
    counts: sectionCounts(capture),
    sections: capture.sections.map(s => ({ heading: s.heading, kind: s.kind, items: s.items.length, repeats: s.repeats })),
    repeated_items_dropped: capture.sections.reduce((n, s) => n + (s.repeats ?? 0), 0),
    departments: capture.header.departments,
    locations: capture.header.locations,
    compensation: capture.compensation,
    footer_reached: capture.completeness?.footer_reached ?? null,
    counts_agree: capture.completeness?.counts_agree ?? null,
    structured_data_blocks: capture.ld_json?.length ?? 0,
    not_on_page: capture.not_on_page ?? [],
    differences,
    diagnostics: capture.diagnostics ?? {},
  };
}

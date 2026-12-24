/**
 * credential-seat.mjs: does a posting REQUIRE a licence or certification, or only like one?
 *
 * Measured 2026-12-24 on the shared feed: 266 of 827 finance postings name a CPA, CMA or CFA, and most of them only prefer one. A word
 * match would drop them all, and no match at all leaves a person to find out on the form. So every mention is read in its own line and
 * under its own heading, and gets one of four readings:
 *
 *   required   the line says so ("CPA required", "active CPA"), or it sits under a Required / Minimum / Basic heading
 *   stated     listed among the qualifications with nothing that says required or preferred ("CPA license or equivalent")
 *   preferred  the line or its heading says preferred, a plus, nice to have, bonus; or another route is offered ("CPA or MBA")
 *   other      not about the candidate ("work with our outside CPA firm")
 *
 * The strongest reading of a posting wins, except that `other` never counts. The profile decides what to do with it:
 * `credentials: { held: [...], watch: [...] }`. `held: null` means nobody has asked the candidate yet, so nothing is dropped and
 * nothing is scored; the row only carries the label. A profile without the key is not touched at all.
 */

export const CREDENTIALS = Object.freeze({
  cpa: { label: 'CPA', words: 'c\\.?p\\.?a\\.?|certified public accountants?' },
  cma: { label: 'CMA', words: 'cma|certified management accountants?' },
  cfa: { label: 'CFA', words: 'cfa|chartered financial analysts?' },
  cia: { label: 'CIA (internal audit)', words: 'certified internal auditors?|cia' },
  pmp: { label: 'PMP', words: 'pmp|project management professional' },
  bar: { label: 'bar admission', words: 'admitted to (?:the|a) (?:\\w+ )?bar|member of (?:the|a) (?:\\w+ ){0,2}bar|active (?:\\w+ )?bar (?:license|membership)' },
  rn: { label: 'registered nurse licence', words: 'registered nurse|rn licen[sc]e|licensed rn' },
  pe: { label: 'PE licence', words: 'pe licen[sc]e|licensed professional engineer' },
  series: { label: 'securities licence', words: 'series (?:6|7|24|63|65|66)' },
  teaching: { label: 'teaching credential', words: 'teaching credential|teaching licen[sc]e' },
});

const SOFT = /\b(?:prefer(?:red|ably|ence)?|plus|nice[- ]to[- ]have|desir(?:ed|able)|ideal(?:ly)?|bonus|advantage(?:ous)?|asset|helpful|welcome|optional|not required|would be great|progress|pursuing|candidate for|valued|eligib(?:le|ility)|(?:ability|able|willing(?:ness)?|commitment|commit(?:ted)?|plans?|working) (?:and \w+ )?(?:to|towards?) (?:obtain|earn|get|pursue|complete|acquire|achieve|sit for|a|an|the|your)|obtain(?:ed)? within|within \d+ (?:months|years) of)\b/i;
const HARD = /\b(?:required|requires?|must|mandatory|active|current|valid|essential)\b/i;
const SOFT_HEAD = /\b(?:prefer(?:red)?|bonus|nice[- ]to[- ]have|plus(?:es)?|stand out|desir(?:ed|able)|extra credit|even better|ideal(?:ly)?|impressed|great if)\b/i;
const HARD_HEAD = /\b(?:required|requirements?|minimum|basic|must[- ]haves?|essential)\b/i;
const NEUTRAL_HEAD = /\b(?:qualifications?|experience|education|skills|you (?:have|bring|are|will bring)|what (?:we|you)|who you are|looking for|about you|responsibilit|benefits|about (?:us|the)|the role)\b/i;
/** Another qualification offered in the credential's place: the credential alone is then not what decides. */
const OTHER_ROUTE = /\b(?:mba|m\.b\.a|master'?s?(?: degree)?|graduate degree|equivalent (?:work |practical |professional |relevant )?experience|or any professional)\b/i;
/** "CPA" beside these is cost per acquisition. A licence word next to it settles it the other way. */
const ADS = /\b(?:roas|ctr|cpc|cpi|cpm|cpl|cac|ltv|roi|conversions?|campaigns?|paid (?:media|search|social|channels?)|acquisition cost|cost per|performance marketing|ad spend|bidding|impressions)\b/i;
const LICENCE = /\b(?:licen[sc]\w*|certif\w*|accountant\w*|accounting|exam|cma|cfa|cia|big (?:4|four)|gaap)\b/i;
const NOT_HER = /\b(?:outside|external|our|third[- ]party|with|to|by|local)\s+(?:the\s+)?(?:c\.?p\.?a\.?s?|certified public accountants?)\b(?!\s*(?:licen|cert|desig))|\b(?:c\.?p\.?a\.?)\s+firms?\b/i;

const plain = s => String(s ?? '')
  .replace(/<\s*(?:br|\/p|\/li|\/div|\/h\d|\/ul|\/ol|\/tr)\s*\/?>/gi, '\n').replace(/<li[^>]*>/gi, '\n• ').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&rsquo;|\u2019/g, "'").replace(/[ \t]+/g, ' ');

const isHeading = line => {
  const l = line.replace(/^[•\-*·\s]+/, '').trim();
  if (!l || l.length > 90 || /^[•\-*·]\s/.test(line.trim())) return false;
  return /:\s*$/.test(l) || (l.split(/\s+/).length <= 8 && !/[.;,]\s*$/.test(l) && (SOFT_HEAD.test(l) || HARD_HEAD.test(l) || NEUTRAL_HEAD.test(l)));
};
const headStrength = l => (SOFT_HEAD.test(l) ? 'preferred' : HARD_HEAD.test(l) ? 'required' : 'neutral');

/** How one mention reads. `line` is its own line, `head` the strength of the heading above it. */
function readMention(line, at, len, head, { id = 'cpa', around = line, choice = false } = {}) {
  // A long paragraph holds many requirements; only the sentence around the mention speaks about it.
  const dot = line.slice(0, at).search(/[.;](?=\s)[^.;]*$/);
  const start = dot < 0 ? 0 : dot + 1;
  const tail = line.slice(at + len);
  const stop = tail.search(/[.;](?:\s|$)/);
  const s = line.slice(start, stop < 0 ? undefined : at + len + stop);
  const word = line.slice(at, at + len);
  if (id === 'cpa' && word.length < 8 && ADS.test(around) && !LICENCE.test(s)) return 'other';
  if (id === 'cia' && word.length < 4 && !/\binternal audit|\bc(?:pa|isa|ma|fe)\b/i.test(s)) return 'other';   // the agency, or the security triad
  if (NOT_HER.test(s) && !/\b(?:licen[sc]e|certifi|required|preferred)\b/i.test(s)) return 'other';
  // "Bachelor's degree required; CPA preferred" and "degree required, MBA or CPA a plus": the word nearest the credential decides.
  const near = line.slice(at + len, at + len + 70).split(/[.;]\s/)[0].replace(/\bwith (?:the |an )?ability to obtain\b.*$/i, '');   // "an active licence, with ability to obtain others"
  const before = s.slice(0, at - start).slice(-45);
  if (SOFT.test(near) || SOFT.test(before)) return 'preferred';
  if (/^[^.;]{0,30}\bor (?:\w+ ){0,2}experience\b/i.test(near)) return 'preferred';
  // One item in a list of degrees or fields: "B.Com, M.Com, CA, CPA, or equivalent", "computer science, CPA or a related field".
  if (/^[^.;]{0,20}\bor (?:an? |any |other )*(?:closely )?(?:related|similar|relevant|equivalent) (?:field|discipline|degree|area|major|subject)/i.test(near)) return 'preferred';
  const degrees = s.slice(0, at - start).slice(-60).match(/\b(?:[bm]\.?\s?com|bachelor'?s?|master'?s?|b\.?[as]\.?|degree)\b([^;]*)$/i);
  if (degrees && /(?:,|\/|\bor\b)\s*$/i.test(degrees[1]) && (/\bor\b|\//i.test(degrees[1]) || /^\s*(?:,\s*)?(?:or\b|\/)/i.test(near))) return 'preferred';
  const sure = !choice && !/\bone (?:or more )?of the following\b|\beither\b/i.test(s.slice(0, at - start));
  const cap = reading => (reading === 'required' && !sure ? 'stated' : reading);   // other choices are offered: down, never out
  if (/^[^.;]{0,60}\b(?:required|mandatory|is a must)\b/i.test(near)) return head === 'preferred' ? 'stated' : cap('required');   // the page contradicts itself: move it down, never out
  if (OTHER_ROUTE.test(s) && /\bor\b|\//i.test(s)) return 'preferred';
  if (/\b(?:must|requires?|required:?)\s+(?:\w+\s+){0,4}$|\b(?:active|current|valid)\s+(?!with\b)(?:\w+\s+){0,2}$/i.test(before)) return head === 'preferred' ? 'preferred' : cap('required');
  if (head !== 'neutral') return cap(head);
  return HARD.test(near.slice(0, 25)) ? cap('required') : 'stated';
}

const ORDER = ['other', 'preferred', 'stated', 'required'];
const cache = new Map();
const pattern = id => {
  if (!cache.has(id)) cache.set(id, new RegExp(`(?<![\\w.])(?:${CREDENTIALS[id].words})(?![\\w])`, 'gi'));
  return cache.get(id);
};

/** The other credentials this mention may be met by: named in the same sentence and joined by "or", "/" or "one of". */
function choicesBeside(line, at, len, id) {
  const start = Math.max(line.slice(0, at).lastIndexOf('. '), line.slice(0, at).lastIndexOf(';')) + 1;
  const stop = line.slice(at + len).search(/;|\.\s/);
  const s = line.slice(start, stop < 0 ? undefined : at + len + stop);
  const here = at - start;
  const out = [];
  for (const other of Object.keys(CREDENTIALS)) {
    if (other === id) continue;
    for (const m of s.matchAll(pattern(other))) {
      const [a, b] = [Math.min(here, m.index), Math.max(here + len, m.index + m[0].length)];
      if (/\bor\b|\/|\bone (?:or more )?of\b/i.test(s.slice(Math.max(0, a - 40), b + 25))) out.push(other);
    }
  }
  return [...new Set(out)];
}

/** Every watched credential the posting names: [{ id, label, reading, quote }]. Pure. */
export function credentialsIn(title, description, watch = Object.keys(CREDENTIALS)) {
  const lines = plain(description).split('\n');
  const found = new Map();
  const put = (id, reading, quote, or) => {
    const had = found.get(id);
    if (!had || ORDER.indexOf(reading) > ORDER.indexOf(had.reading)) found.set(id, { id, label: CREDENTIALS[id].label, reading, quote: quote.trim().slice(0, 160), or });
    else if (had.reading === reading) had.or = [...new Set([...had.or, ...or])];
  };
  const known = watch.filter(id => CREDENTIALS[id]);
  const anywhere = known.filter(id => { const re = pattern(id); re.lastIndex = 0; return re.test(String(description ?? '')) || (re.lastIndex = 0, re.test(String(title ?? ''))); });
  if (!anywhere.length) return [];
  const named = (id, line) => { const re = pattern(id); re.lastIndex = 0; return [...line.matchAll(re)]; };
  let head = 'neutral';
  let choice = false;   // the line above opened a list to choose from
  lines.forEach((line, n) => {
    // A line that names the credential is a requirement line, never the heading of the lines after it ("CPA required", "MBA or CPA a plus").
    if (!anywhere.some(id => named(id, line).length)) {
      if (isHeading(line)) head = headStrength(line);
      if (line.trim()) choice = /\bone (?:or more )?of the following\b[^.]*$/i.test(line);
      return;
    }
    const around = lines.slice(Math.max(0, n - 1), n + 2).join('\n');
    for (const id of anywhere) for (const m of named(id, line)) {
      put(id, readMention(line, m.index, m[0].length, head, { id, around, choice }), line.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60), choicesBeside(line, m.index, m[0].length, id));
    }
  });
  return [...found.values()].filter(x => x.reading !== 'other');
}

/** Points a `stated` credential the candidate does not hold costs: it moves the seat down, it never removes it. */
export const STATED_PENALTY = 10;

/**
 * What the profile's credential setting says about one posting: { found, missing, fatal, pts, reasons } or null when the profile has
 * no such setting. `asked: false` means the candidate has not answered yet, and then nothing is scored.
 */
export function credentialVerdict(title, description, profile) {
  const c = profile?.credentials;
  if (!c || typeof c !== 'object') return null;
  const found = credentialsIn(title, description, c.watch?.length ? c.watch : undefined);
  const asked = Array.isArray(c.held);
  const held = new Set(asked ? c.held : []);
  // One route is enough: "CPA or CMA required" is met by either.
  const missing = asked ? found.filter(x => !held.has(x.id) && !x.or.some(o => held.has(o))) : [];
  const required = missing.filter(x => x.reading === 'required');
  const stated = missing.filter(x => x.reading === 'stated');
  const fatal = required.length > 0;
  return {
    asked, found, fatal,
    pts: fatal ? -100 : stated.length ? -STATED_PENALTY : 0,
    reasons: [
      ...(fatal ? required.map(x => `requires a ${x.label}`) : []),
      ...(!fatal ? stated.map(x => `lists a ${x.label} among its qualifications`) : []),
    ],
  };
}

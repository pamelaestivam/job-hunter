/**
 * name-in-text.mjs: the employer's name, read from its own job descriptions, for the boards whose hiring system never says it (2026-12-30).
 *
 * ADP's list and Oracle's unnamed career sites answer with jobs and no employer: 128,240 open jobs on 5,701 boards said "Unnamed employer (ADP 6be3b400)". The job itself says it: "Come join City
 * Barbeque in serving", "one of Metrolina's Customer Retail Teams". A name counts when it stands where only an employer's name stands (About X, At X, join X, X is an equal opportunity employer, X offers)
 * and more than half of the jobs asked say the same one. Measured on 1,613 employers of the shared lists whose names are known, three jobs each: 84 percent get a name; about 1 in 100 of those is wrong
 * (a customer or a product), and a renamed employer gets its present name (Gympass is Wellhub). Nothing is said when the jobs do not agree.
 */
const W = "[\\p{Lu}\\d][\\p{L}\\d&'’.\\-]*"; const N = `((?:The )?${W}(?: (?:(?:&|and|of|the|de|for) )?${W}){0,5})`;
const KINDS = [[`\\bAbout ${N}`], [`\\b(?:At|at|with|With) ${N}(?=,| you| we| is| our)`], [`\\b[Jj]oin(?:ing)? (?:the |our )?${N}(?= team| Team| family| in | as |,|\\.|!| and )`], [`${N}(?:,? (?:Inc\\.?|LLC|Corp\\.?),?)? (?:is|are) (?=(?:proud to be )?(?:an? )?(?:[Ee]qual|EEO|EOE|[Aa]ffirmative|committed|proud|seeking|looking|hiring|currently|searching|dedicated|one of|the (?:leading|largest)|a |an ))`],
  [`${N} (?=offers|provides|believes|does not discriminate|participates|seeks|values|has been|was founded|will provide|will consider|reserves|prohibits|complies|strives|specializes)`], [`\\b(?:[Ww]hy|[Ww]ork(?:ing)? (?:at|for|with)|[Ww]elcome to|[Cc]areers? (?:at|with)|employment (?:at|with)|employees of|represent) ${N}`], [`${N}['’]s? (?=\\p{Ll})`]].map(([s]) => new RegExp(s, 'gu'));
const BAD = /^(the |a |an )?(us|we|you|your|our|this|that|these|they|it|he|she|who|what|when|where|why|how|if|as|at|in|on|and|or|all|any|no|join|about|must|please|candidates?|applicants?|employees?|employers?|the|role|job|position|positions|team|company|organization|department|benefits|opportunity|equal|eeo|eoe|e-verify|job (summary|description|type|title|overview|purpose)|position (summary|overview|purpose)|responsibilities|qualifications|requirements|summary|overview|description|duties|experience|education|skills|compensation|salary|pay|location|schedule|hours|full|part|full-time|part-time|bachelor|master|associate|high school|cpr|bls|osha|hipaa|401k|401|401\(k\)|pto|usa|u\.s\.|united states|america|monday|friday|english|spanish|title|vii|ada|americans with disabilities act|microsoft( office| excel)?|excel|covid-19|client|customer|successful|ideal|essential|physical|work|working|training|health|medical|dental|vision|life|paid|competitive|additional|other|new|general|state|federal|national|city|county|there|here|here at|people|everyone|each|every|some|most|many|both|with|for|from|to|by|of|is|are|will|once|while|under|other duties|note|reasonable accommodations?|reasonable|individuals|qualified|do|does|have|having|be|being|can|may|not|disability|veterans?|equal (employment )?opportunity.*|.*equal opportunity employer.*|day|night|weekend|shift|department of .*|driver|manager|director|supervisor|technician|nurse|registered nurse|rn|lpn|cna|store manager|general manager|assistant manager|sales|sales associate|intern|engineer|specialist|coordinator|analyst|administrator|representative|operator|teammate|associates?|members?|team members?|caregivers?)$/i;
const TECH = /^(salesforce|google( cloud)?|aws|azure|python|java|typescript|javascript|sql|linkedin|sap|workday|adp|instagram|facebook|content|product|accounting|social|marketing|engineering|operations|finance|legal|internal audit|general counsel|human resources|hr|community|safety|quality|security|maintenance|hospitality|silicon valley|san francisco|new york( city)?|los angeles|chicago|texas|california|florida|glassdoor|indeed|medicare|medicaid|social security|joint commission|fortune( \d+)?|great place to work|christmas|thanksgiving|saturday|sunday|tuesday|wednesday|thursday|january|february|march|april|june|july|august|september|october|november|december|you we|the role we|cisco|openai|chatgpt|nvidia|oshaact|epic|department|taco bell|section|act|law|employment|group|insurance|deploy|erp|crm|customer success|customer service|china|india|japan|canada|mexico|europe|compensation( final)?|choice|core|tesla|stanford|accountants?|internal|remote|hybrid|on-site|onsite|diversity|inclusion|integrity|excellence|culture|mission|values|word|powerpoint|outlook|quickbooks|photoshop|adobe|first aid|class a|cdl|dot|fda|cms|dol|eeoc|ofccp|fmla|gmp|iso|npi|state of .*)$/i;
const flat = s => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, 'and').replace(/^the /, '').replace(/[,.]? (inc|llc|corp|ltd|co)\.?$/, '').replace(/[^a-z0-9]/g, '');

/** What the text calls an employer: folded name -> { names, kinds: the ways it is said, times }. */
export function namesInText(text) {
  const t = String(text ?? '').replace(/[\u00a0\s]+/g, ' ').replace(/’/g, "'"); const c = new Map();
  KINDS.forEach((re, k) => { for (const m of t.matchAll(re)) { let n = m[1].replace(/['.\-]+s?$/, '').replace(/'s$/, '').replace(/^(?:About|At|Join|Why|Welcome to|With|Here at|Working at|Work at|And|But|In|As|For|The Role|Role|ABOUT THE ROLE|ABOUT|JOIN) /, '').trim(); const cut = n.search(/[.!?] \p{Lu}/u); if (cut > 2 && !/\b(St|Dr|Mt|Inc|Co|U\.S)$/.test(n.slice(0, cut))) n = k === 0 || k === 5 ? n.slice(0, cut) : n.slice(cut + 2); if (n.length < 3 || BAD.test(n) || TECH.test(n)) continue; const f = flat(n); if (f.length < 3 || /^\d+$/.test(f)) continue; const e = c.get(f) ?? c.set(f, { names: new Map(), kinds: new Set() }).get(f); e.names.set(n, (e.names.get(n) ?? 0) + 1); e.kinds.add(k); } });
  for (const e of c.values()) e.times = t.split([...e.names.keys()][0]).length - 1; return c;
}

/** The one name most of the texts agree on, or null. A single text has to say it in three ways. */
export function nameOfTexts(texts) {
  const m = new Map(); for (const [i, t] of texts.entries()) for (const [f, e] of namesInText(t)) { const x = m.get(f) ?? m.set(f, { names: new Map(), kinds: new Set(), jobs: new Set(), times: 0 }).get(f); for (const [n, k] of e.names) x.names.set(n, (x.names.get(n) ?? 0) + k); e.kinds.forEach(k => x.kinds.add(k)); x.jobs.add(i); x.times += e.times; }
  const l = [...m].map(([f, x]) => ({ f, n: [...x.names].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0][0], kinds: x.kinds.size, jobs: x.jobs.size, times: x.times }));
  const ok = l.filter(x => texts.length > 1 ? x.jobs > texts.length / 2 && (x.kinds >= 2 || x.times >= 2 * x.jobs) : x.kinds >= 3).sort((a, b) => b.jobs - a.jobs || b.kinds - a.kinds || b.times - a.times || b.n.length - a.n.length); const n = ok[0]?.n; return n ? n.replace(/^(.{4,}) \1$/, '$1') : null;
}

/** HTML to sentences: a heading or a list item ends where its element ends. */
export const sentences = html => String(html ?? '').replace(/<(\/p|br|\/li|\/h\d|\/div|\/tr)[^>]*>/gi, '. ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&(?:rsquo|lsquo|#39|#8217);/g, "'").replace(/&[a-z#0-9]+;/gi, ' ');

const today = () => Math.floor(Date.now() / 864e5);
/** Whether a board whose name nobody knows is asked for it on this day: one day in seven, so the asking never takes the time the lists need. On 2026-12-31 every
 *  unnamed ADP board was asked in one night: 7,800 requests for names, and 2,794 of 5,691 employers' lists were not read at all. */
export const nameTurn = (token, day = today(), every = 7) => { let h = 0; for (const x of String(token)) h = (h * 31 + x.charCodeAt(0)) >>> 0; return h % every === day % every; };

/** Asks up to three of a board's jobs, others each day, for their text and returns the name they agree on, or null. `ask(job)` answers the text, or null when there is none; false ends the asking. */
export async function nameOfBoard(jobs, ask, { day = today(), tries = 3, count = () => {} } = {}) {
  if (!jobs.length) return null; const n = Math.min(tries, jobs.length); const texts = []; count('name_boards_asked');
  for (let i = 0; i < n; i++) { const t = await ask(jobs[(Math.floor(i * jobs.length / n) + day) % jobs.length]); if (t === false) break; count('name_jobs_asked'); if (t) texts.push(sentences(t)); }
  const name = texts.length ? nameOfTexts(texts) : null; count(name ? 'name_boards_named' : 'name_boards_unsaid'); return name;
}

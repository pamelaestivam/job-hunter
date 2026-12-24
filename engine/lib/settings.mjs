/**
 * settings.mjs: everything a client may change about their service, in one list, each with where it is stored and what it accepts.
 *
 * Why one list: until 2026-12-24 a client's choices were spread over the profile, the commute box, youwork.json and prose, and the only
 * way to change one was to edit JSON by hand, where a misspelled key switches a rule off. A session (or /customize) now changes a setting
 * by its name here, the value is checked before anything is written, and what can never be changed is listed beside it.
 *
 * Pure: every function takes { layout, profile, box } and returns new objects. engine/customize.mjs reads and writes the files.
 */
import { CREDENTIALS } from './credential-seat.mjs';
import { NON_CA_US_STATE, NON_US_COUNTRY, normalize } from './place-words.mjs';
import { employerNames, sameEmployer } from './employer-name.mjs';

/** Fonts whose width the local layout check can reproduce, so a page break seen here is the one the delivered document has. */
export const RESUME_FONTS = Object.freeze(['Arial', 'Calibri', 'Times New Roman']);

/**
 * The looks a client chooses between when they bring no layout of their own, and what each starts with. The geometry of each is in
 * engine/resume-tools/resume_style.py (TEMPLATES, ACCENTS); a test holds the names equal. All are one column of plain text: a second
 * column, a table, an icon or a photograph is where the systems that read resumes lose words.
 */
export const RESUME_TEMPLATES = Object.freeze({
  classic: { font: 'Arial', accent: 'navy', what: 'name on the left, navy headings; the plain, safe one' },
  executive: { font: 'Times New Roman', accent: 'black', what: 'centred name, serif, black; formal, for large and traditional employers' },
  modern: { font: 'Calibri', accent: 'teal', what: 'large name, softer type, stronger lines; for technology and growth companies' },
  compact: { font: 'Arial', accent: 'slate', what: 'smaller type and tighter spacing; when a long record has to stay within the page limit' },
});
export const RESUME_ACCENTS = Object.freeze(['navy', 'black', 'teal', 'burgundy', 'forest', 'slate']);

const words = v => (Array.isArray(v) ? v : String(v ?? '').split(',')).map(x => String(x).trim()).filter(Boolean);
const lower = v => words(v).map(x => x.toLowerCase());
const fail = m => { throw new Error(m); };
const int = (v, lo, hi) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : fail(`give a whole number from ${lo} to ${hi}`); };
const oneOf = (v, list) => list.find(x => x.toLowerCase() === String(v).trim().toLowerCase()) ?? fail(`choose one of: ${list.join(', ')}`);
const yesNo = v => (/^(yes|true|on|1)$/i.test(v) ? true : /^(no|false|off|0)$/i.test(v) ? false : fail('answer yes or no'));
const union = (a, b) => [...new Set([...a, ...b])];

/** Simple preferences, stored in youwork.json `preferences`. A missing one has the default, so an older workspace needs no edit. */
export const PREFERENCES = Object.freeze({
  conversation_language: { default: 'English', parse: v => { const s = String(v).trim(); return /^[\p{L} ()-]{3,40}$/u.test(s) ? s : fail('name a language, for example Portuguese (Brazil)'); } },
  list_size: { default: 20, parse: v => int(v, 5, 50) },
  follow_up_days: { default: 7, parse: v => int(v, 3, 30) },
  weekly_goal: { default: 5, parse: v => int(v, 1, 40) },
  search_remote: { default: false, parse: yesNo },
  resume_pages: { default: 2, parse: v => int(v, 1, 2) },
  resume_font: { default: 'Arial', parse: v => oneOf(v, RESUME_FONTS) },
  // null: they have not chosen a look yet. Resumes are drawn in `classic` meanwhile, and intake offers the rounds.
  resume_template: { default: null, parse: v => oneOf(v, Object.keys(RESUME_TEMPLATES)) },
  resume_accent: { default: 'navy', parse: v => oneOf(v, RESUME_ACCENTS) },
});

export const preference = (layout, id) => layout?.preferences?.[id] ?? PREFERENCES[id].default;

const NEVER_GROUP = 'Titles the candidate asked never to see.';
const neverGroup = p => (p.title_drops?.groups ?? []).find(g => g.why === NEVER_GROUP);
const ADDED_TOWNS = 'Towns the candidate added.';
const REMOVED_TOWNS = 'Towns the candidate ruled out.';
const townsIn = groups => (groups ?? []).flatMap(g => g.places ?? []);
const withoutTowns = (groups, gone) => (groups ?? []).map(g => ({ ...g, places: (g.places ?? []).filter(x => !gone.includes(x)) })).filter(g => g.places.length);
const addTowns = (groups, why, towns) => {
  const have = (groups ?? []).find(g => g.why === why);
  return have ? groups.map(g => (g === have ? { ...g, places: union(g.places, towns) } : g)) : [...(groups ?? []), { why, places: towns }];
};
const nameOf = x => (typeof x === 'string' ? x : x.name);
const HOME_STATE = new Set(['ca', 'calif', 'california', 'usa', 'us', 'u s', 'united states', 'united states of america']);
const NOT_A_TOWN = new Set([...NON_CA_US_STATE.filter(x => x !== 'new york' && x !== 'washington'), ...NON_US_COUNTRY]);
/** Towns as the location reader spells them: no accents, no state. "San Jose, CA" is one town, never a town and the whole of California. */
const town = v => lower(v).map(x => normalize(x).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()).filter(x => x && !HOME_STATE.has(x))
  .map(x => x.replace(/ (?:ca|california)(?: (?:usa|us))?$/, ''));
const townsToAdd = v => {
  const t = town(v);
  if (!t.length) fail('name a town; a whole state is not one');
  for (const x of t) {
    if (/\d/.test(x)) fail(`"${x}" is a number; postings name the town, so give its name`);
    if (NOT_A_TOWN.has(x)) fail(`"${x}" is a state or a country, and adding it would let in every town there; name the towns`);
    if (/\b(?:county|bay area|valley|peninsula|region|area|metro)$/.test(x) && !/^(?:mill|castro|portola|scotts|squaw|simi) valley$/.test(x)) fail(`"${x}" is an area, and postings name a town; name the towns in it`);
    if (x.length < 3) fail(`"${x}" is too short to be a town`);
  }
  return t;
};

/**
 * The settings. `ops`: set (replace), add, remove. `get` returns what a person reads. Each change function returns a NEW state.
 * `refresh: true` means the stored list was filtered before this change, so it needs a pull to show roles it did not hold.
 */
export const SETTINGS = Object.freeze({
  ...Object.fromEntries(Object.entries({
    conversation_language: ['the language we talk in (applications stay in the language of the posting)'],
    list_size: ['how many roles the main table shows'],
    follow_up_days: ['days after applying before a follow-up is suggested'],
    weekly_goal: ['applications a week to aim for'],
    search_remote: ['also search fully remote roles, in a table of their own', true],
    resume_pages: ['how long a resume is, in pages (1 or 2)'],
    resume_font: ['the resume font'],
    resume_template: ['the look of the resume; choosing one also sets the font and colour it starts with'],
    resume_accent: ['the colour of the resume headings'],
  }).map(([id, [what, refresh]]) => [id, {
    what, refresh: Boolean(refresh), file: 'layout', choices: { resume_font: RESUME_FONTS, resume_template: Object.keys(RESUME_TEMPLATES), resume_accent: RESUME_ACCENTS }[id] ?? null,
    get: s => preference(s.layout, id) ?? 'not chosen yet (classic is used)',
    set: (s, v) => {
      const value = PREFERENCES[id].parse(v);
      const look = id === 'resume_template' && value !== preference(s.layout, id) ? { resume_font: RESUME_TEMPLATES[value].font, resume_accent: RESUME_TEMPLATES[value].accent } : {};
      return { ...s, layout: { ...s.layout, preferences: { ...(s.layout.preferences ?? {}), [id]: value, ...look } } };
    },
  }])),
  coach: {
    what: 'who helps you and can run a session with the same authority as you (their access to the repository is given by its owner)', file: 'layout',
    get: s => (s.layout.people ?? []).find(p => p.role === 'coach')?.name ?? 'nobody',
    set: (s, v) => {
      const name = String(v).trim().replace(/\s+/g, ' ');
      const people = s.layout.people ?? [];
      const others = people.filter(p => p.role !== 'coach');
      const old = people.find(p => p.role === 'coach');
      if (/^(?:none|nobody|no one)$/i.test(name)) {
        if (old && !others.some(p => p.ledger_approver)) fail('nobody would be left to approve a change to the work list');
        if (old?.default_payer) fail(`${old.name} is the one whose account is used by default; that has to move first`);
        return { ...s, layout: { ...s.layout, people: others } };
      }
      if (!/^\p{L}[\p{L}\p{M} .'\u2019-]{0,60}$/u.test(name) || /^(?:my|our|his|her|their|the)\s/i.test(name)) fail('give the name of one person, as they write it');
      if (others.some(p => p.name.toLowerCase() === name.toLowerCase())) fail(`${name} is already in this workspace as the ${others.find(p => p.name.toLowerCase() === name.toLowerCase()).role ?? 'owner'}`);
      const base = name.split(' ')[0].normalize('NFKD').replace(/[^A-Za-z0-9]/g, '').toLowerCase() || 'coach';
      const taken = new Set([...others.map(p => p.id), 'cto']);
      const id = taken.has(base) ? 'coach' : base;
      return { ...s, layout: { ...s.layout, people: [...others, old ? { ...old, id, name } : { id, name, role: 'coach', ledger_approver: true }] } };
    },
  },
  credentials: {
    what: 'licences and certificates held; a role that requires one you do not hold is left out',
    file: 'profile', choices: ['none', ...Object.keys(CREDENTIALS)],
    get: s => { const h = s.profile.credentials?.held; return h == null ? 'not asked yet' : h.length ? h.map(x => CREDENTIALS[x]?.label ?? x).join(', ') : 'none'; },
    set: (s, v) => {
      const ids = lower(v).filter(x => x !== 'none');
      for (const id of ids) if (!CREDENTIALS[id]) fail(`"${id}" is not one the search can recognise; known: ${Object.keys(CREDENTIALS).join(', ')}, or none`);
      const { watch } = s.profile.credentials ?? {};
      return { ...s, profile: { ...s.profile, credentials: { ...(s.profile.credentials ?? {}), held: ids, ...(watch ? { watch } : {}) } } };
    },
  },
  never_employers: {
    what: 'employers never shown (a current employer, or anywhere you would not work)', file: 'profile',
    get: s => (s.profile.excluded_employers ?? []).map(nameOf).join('; ') || 'none',
    add: (s, v, why) => {
      const have = s.profile.excluded_employers ?? [];
      const names = employerNames(v).filter(n => !have.some(x => sameEmployer(nameOf(x), n)));
      return { ...s, profile: { ...s.profile, excluded_employers: [...have, ...names.map(name => (why ? { name, why } : { name }))] } };
    },
    remove: (s, v) => {
      const gone = employerNames(v);
      return { ...s, profile: { ...s.profile, excluded_employers: (s.profile.excluded_employers ?? []).filter(x => !gone.some(n => sameEmployer(nameOf(x), n))) } };
    },
    refreshOnRemove: true,
  },
  never_titles: {
    what: 'words in a job title that rule it out', file: 'profile',
    get: s => (neverGroup(s.profile)?.phrases ?? []).join(', ') || 'none beyond the ones already set',
    add: (s, v) => {
      const phrases = lower(v);
      const wanted = (s.profile.tracks ?? []).flatMap(t => (t.title_exact ?? []).map(x => [x, t.label ?? t.id]));
      for (const p of phrases) {
        if (p.length < 3) fail(`"${p}" is too short to rule a title out safely`);
        const hit = wanted.find(([x]) => new RegExp(`(?:^|\\W)${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\W|$)`).test(x));
        if (hit) fail(`"${p}" is inside "${hit[0]}", a title you are looking for (${hit[1]}). Name the longer title you do not want`);
      }
      const groups = s.profile.title_drops?.groups ?? [];
      const g = neverGroup(s.profile);
      const next = g ? groups.map(x => (x === g ? { ...x, phrases: union(x.phrases, phrases) } : x)) : [...groups, { why: NEVER_GROUP, phrases }];
      return { ...s, profile: { ...s.profile, title_drops: { ...(s.profile.title_drops ?? {}), groups: next } } };
    },
    remove: (s, v) => {
      const gone = lower(v);
      const groups = (s.profile.title_drops?.groups ?? []).map(g => ({ ...g, phrases: (g.phrases ?? []).filter(x => !gone.includes(x)) })).filter(g => g.phrases.length);
      return { ...s, profile: { ...s.profile, title_drops: { ...(s.profile.title_drops ?? {}), groups } } };
    },
    refreshOnRemove: true,
  },
  towns: {
    what: 'towns you will commute to', file: 'box', refresh: true,
    get: s => townsIn(s.box.in_box).join(', ') || 'none yet',
    add: (s, v) => {
      const t = townsToAdd(v);
      return { ...s, box: { ...s.box, out_of_box: withoutTowns(s.box.out_of_box, t), in_box: addTowns(s.box.in_box, ADDED_TOWNS, t.filter(x => !townsIn(s.box.in_box).includes(x))).filter(g => g.places.length) } };
    },
    remove: (s, v) => {
      const t = town(v);
      if (!t.length) fail('name a town');
      const unknown = t.filter(x => !townsIn(s.box.in_box).includes(x));
      if (unknown.length) townsToAdd(unknown);   // a town never on the list can still be ruled out, by the same rules
      const in_box = withoutTowns(s.box.in_box, t);
      if (!in_box.length) fail('that would leave no town to search; add the new ones first');
      return { ...s, box: { ...s.box, in_box, out_of_box: addTowns(s.box.out_of_box, REMOVED_TOWNS, t) } };
    },
  },
  track_order: {
    what: 'the kinds of role you want, most wanted first', file: 'profile',
    get: s => [...(s.profile.tracks ?? [])].sort((a, b) => a.priority - b.priority).map(t => t.id).join(', '),
    set: (s, v) => {
      const ids = (s.profile.tracks ?? []).map(t => t.id);
      const want = words(v);
      if (want.length !== ids.length || want.some(x => !ids.includes(x)) || new Set(want).size !== want.length) fail(`name each of these once, in your order: ${ids.join(', ')}`);
      return { ...s, profile: { ...s.profile, tracks: s.profile.tracks.map(t => ({ ...t, priority: want.indexOf(t.id) + 1 })) } };
    },
  },
  pay_floor: {
    what: 'yearly pay below which you would say no (never spoken, never used to rank)', file: 'profile',
    get: s => (s.profile.gates?.comp_floor_internal ? s.profile.gates.comp_floor_internal : 'not set'),
    set: (s, v) => ({ ...s, profile: { ...s.profile, gates: { ...(s.profile.gates ?? {}), comp_floor_internal: int(String(v).replace(/[$,\s]/g, ''), 0, 2000000) } } }),
  },
});

/** What is the same for every client. Printed beside the settings, so "can I change that?" always has an answer. */
export const FIXED = Object.freeze([
  'You approve every page and press Submit yourself.',
  'Nothing is written about you that you have not confirmed.',
  'Every role shown has a link that was opened recently and still answered.',
  'One kind of role per application; a resume is never a blend.',
  'Your repository stays private.',
  'Pay never decides what is recommended; fit and the employer do.',
]);

/** Change one setting. Returns { state, before, after, refresh }. Throws with a plain sentence when the value is not acceptable. */
export function change(state, id, op, value, why = null) {
  const s = SETTINGS[id];
  if (!s) fail(`there is no setting called "${id}". The settings are: ${Object.keys(SETTINGS).join(', ')}`);
  if (typeof s[op] !== 'function') fail(`${id} is changed with: ${['set', 'add', 'remove'].filter(o => s[o]).join(' or ')}`);
  if (!words(value).length) fail(`${id}: no value given`);
  const next = s[op](state, value, why);
  return { state: next, before: s.get(state), after: s.get(next), refresh: Boolean(s.refresh || (op === 'remove' && s.refreshOnRemove)) };
}

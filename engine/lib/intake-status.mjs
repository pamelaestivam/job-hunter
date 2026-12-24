/**
 * intake-status.mjs: what this client has not told us yet, and what each blank stops. ONE definition, read by the kit (its first
 * lines), the smoke check, the command `node engine/intake-status.mjs` and the /start session, so they can never disagree.
 *
 * A workspace starts blank on purpose, and a blank used to surface late and badly: a kit built from an empty answer bank printed
 * "undefined undefined" for the candidate's name, and a resume build stopped at the first missing section with no list of the
 * rest (found 2026-12-24, preparing the second client). Pure: the callers read the files.
 */
import { unconfirmed } from './proposals.mjs';

const blank = v => v == null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length);
const at = (o, path) => path.split('.').reduce((x, k) => (x == null ? x : x[k]), o);

/** The answers nearly every form asks: path in the answer bank -> what to ask for. */
export const CONTACT = Object.freeze({
  'identity.first_name': 'first name', 'identity.last_name': 'last name', 'identity.email': 'email', 'identity.phone': 'phone',
  'identity.city': 'city', 'identity.state': 'state', 'identity.state_full': 'state, written in full', 'identity.postal_code': 'postal code', 'identity.country': 'country',
  'identity.location_line': 'the location line for forms and the resume (city and state)',
});
export const AUTHORIZATION = Object.freeze({
  'authorization.authorized_to_work_us': 'authorized to work in the United States (Yes or No)',
  'authorization.require_sponsorship_now': 'needs sponsorship now (Yes or No)',
  'authorization.require_sponsorship_future': 'will need sponsorship later (Yes or No)',
});
export const COMMON = Object.freeze({
  'compensation.deflection_text': 'the sentence to say when a form asks for pay', 'links.linkedin': 'LinkedIn address',
  'logistics.start_availability': 'when they can start', 'logistics.willing_to_relocate': 'willing to relocate',
  'logistics.onsite_preference': 'on site, hybrid or either', 'standard_answers.how_did_you_hear': 'how they heard about the role',
});

const missingOf = (bank, spec) => Object.entries(spec).filter(([p]) => blank(at(bank, p))).map(([p, label]) => ({ field: p, label }));

/** The facts written down in the evidence bank (never_claim and comments are not facts). */
export const evidenceCount = bank => Object.entries(bank?.evidence_bank ?? {}).filter(([k, v]) => !k.startsWith('$') && k !== 'never_claim' && !blank(v)).length;

/**
 * What the resume assembler needs before it can build anything, for one resume id or for every resume the profile's tracks name.
 * The assembler refuses on the first of these it meets; this lists all of them at once.
 */
export function resumeSourceGaps(source, resumes) {
  if (!source) return [{ field: 'the file itself', label: 'the resume source file' }];
  const out = [];
  const need = (cond, field, label) => { if (cond) out.push({ field, label }); };
  need(blank(source.header?.name), 'header.name', 'the name at the top of the resume');
  need(blank(source.header?.contact), 'header.contact', 'the contact line (which answers it shows)');
  need(blank(source.blocks), 'blocks', 'the jobs, each with its results');
  need(!source.standing_sections_v2 || !Object.values(source.standing_sections_v2).some(s => !blank(s?.lines) || !blank(s?.items)), 'standing_sections_v2', 'education, certifications and languages');
  for (const r of resumes) {
    need(blank(source.header?.taglines?.[r]), `header.taglines.${r}`, `the tagline of the ${r} resume`);
    need(blank(source.summaries?.[r]), `summaries.${r}`, `the summary of the ${r} resume`);
    need((source.core_skills?.[r] ?? []).length < 3, `core_skills.${r}`, `three groups of skills for the ${r} resume`);
    need(blank(source.track_rules?.[r]?.block_order), `track_rules.${r}`, `the order of the jobs on the ${r} resume`);
  }
  return out;
}

/** The resumes the profile's tracks use, without the starter's example track. */
export const resumesOf = profile => [...new Set((profile?.tracks ?? []).filter(t => t.id !== 'example-track').map(t => t.resume).filter(r => r && r !== 'by-function'))];

/**
 * Every part of intake: { parts: [{ id, label, missing: [{field, label}], stops }], can_search, can_apply, can_tailor }.
 * `stops` says in plain words what cannot be done while the part is blank.
 */
export function intakeStatus({ bank = {}, source = null, profile = {}, box = {}, resumeOn = true, look = null } = {}) {
  const parts = [];
  const add = (id, label, missing, stops) => parts.push({ id, label, missing, stops });
  const realTracks = (profile.tracks ?? []).filter(t => t.id !== 'example-track');
  add('search', 'What to search for', [
    ...(realTracks.length ? [] : [{ field: 'profile tracks', label: 'the job titles they want, in order' }]),
    ...(blank(box.in_box) ? [{ field: 'commute box in_box', label: 'the towns they will commute to' }] : []),
    ...(blank(profile.level?.target_band) ? [{ field: 'profile level.target_band', label: 'the level they want' }] : []),
  ], 'a list of roles that fits them');
  // Values drafted before the candidate was asked work, and are not answers: they say PROVISIONAL until the candidate confirms them.
  const drafted = v => /provisional/i.test(JSON.stringify(v ?? ''));
  parts[0].confirm = [
    ...(realTracks.some(drafted) || drafted(profile.title_drops) ? ['the job titles, and the titles to leave out'] : []),
    ...(drafted(box) ? ['the towns'] : []), ...(drafted(profile.level) ? ['the level'] : []),
    // null means the question was never put to them: nothing is dropped for a licence until it is (lib/credential-seat.mjs).
    ...(profile.credentials?.held === null ? ['the licences they hold, or none (a role that requires one they lack stays on the list until then)'] : []),
  ];
  add('contact', 'Contact details', missingOf(bank, CONTACT), 'filling any application form');
  add('authorization', 'Work authorization', missingOf(bank, AUTHORIZATION), 'filling any application form');
  add('common', 'Answers most forms ask', missingOf(bank, COMMON), 'finishing a form without stopping to ask');
  add('history', 'Work history and education', [
    ...(blank(bank.work_history) ? [{ field: 'work_history', label: 'their jobs, newest first, with dates' }] : []),
    ...(blank(bank.education) ? [{ field: 'education', label: 'their schools and degrees' }] : []),
  ], 'the long forms that ask for every job');
  const facts = evidenceCount(bank);
  add('evidence', 'Results they can defend', [
    ...(facts ? [] : [{ field: 'evidence_bank', label: 'two or three results from each recent job, with numbers' }]),
    ...unconfirmed(bank).map(x => ({ field: `evidence_bank.${x.key}`, label: `the statement "${x.key}" is still a proposal (${x.found}); confirm it or take it out` })),
  ], 'answers to custom questions, and a tailored resume');
  if (resumeOn) add('resume', 'Resume source', resumeSourceGaps(source, resumesOf(profile)), 'a tailored resume (they can apply with their own meanwhile)');
  // Not a blank: resumes are drawn in the standard look until one is chosen, so nothing waits for it.
  if (resumeOn && !look) parts.at(-1).choose = 'the look of the resume: the layout they bring, or one from the template rounds (resumes use the standard look until then)';
  const ok = id => !(parts.find(p => p.id === id)?.missing.length);
  return {
    parts, facts,
    can_search: ok('search'),
    can_apply: ok('contact') && ok('authorization'),
    can_tailor: resumeOn && ok('contact') && ok('history') && ok('evidence') && ok('resume'),
  };
}

/** The lines a kit prints above everything when a form answer is blank, or [] when nothing is. */
export function kitWarnings(status) {
  const rows = status.parts.filter(p => ['contact', 'authorization', 'common', 'history'].includes(p.id) && p.missing.length);
  if (!rows.length) return [];
  return [
    '## Fill these in before you open the form', '',
    'The answer bank does not hold them yet. `/start` asks for them once, and every later application has them.', '',
    ...rows.map(p => `- **${p.label}:** ${p.missing.map(m => m.label).join('; ')}`), '',
  ];
}

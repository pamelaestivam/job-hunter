/**
 * The profile's key list, checked before a sweep reads anything (owners, 2026-12-13, DR-26).
 *
 * Every value that judges a posting for one candidate lives in that candidate's profile, and the engine's default for a value the
 * profile does not name is "no judgement". That default is right for a new client and dangerous for an existing one: a misspelled
 * `title_drop` or a deleted `below_band_titles` would quietly switch a rule off, and every downstream stage would report success.
 * So a profile must NAME every judging key (an empty list or null means "none, on purpose"), and a key the engine does not know is
 * an error rather than something ignored. Keys starting with `$` are comments and always allowed.
 *
 * This is the engine's schema, not any client's values: it names keys, never what a client puts in them.
 */

import { CREDENTIALS } from './credential-seat.mjs';

/** Keys every profile must carry explicitly, by section ('' is the top level). Empty or null is a valid answer. */
export const REQUIRED_KEYS = Object.freeze({
  '': ['id', 'profile_version', 'tracks', 'languages', 'title_gate', 'title_drops', 'default_resume', 'search', 'level', 'gates', 'lanes', 'disqualifiers', 'thresholds'],
  search: ['generic_nets'],
  level: ['leadership_titles', 'below_band_titles', 'body_declares_senior_penalty', 'relevant_years'],
  gates: ['comp_high_band'],
  lanes: ['lead', 'top20_no_floor', 'remote_lane', 'precision_order', 'high_ev'],
});

/** Every key the engine reads in each checked section. */
export const KNOWN_KEYS = Object.freeze({
  '': [...REQUIRED_KEYS[''], 'display_name', 'home', 'updated', 'source_of_truth', 'feed_region', 'differentiators', 'delight_signals',
    'track_watch', 'lane_watch', 'freshness', 'credentials', 'excluded_employers'],
  search: [...REQUIRED_KEYS.search],
  level: [...REQUIRED_KEYS.level, 'target_band', 'accept_titles', 'penalise_titles', 'penalise_titles_note', 'years_sweet_spot', 'years_hard_ceiling', 'body_senior_role_names'],
  gates: [...REQUIRED_KEYS.gates, 'work_authorization', 'location', 'comp_floor_internal', 'comp_floor_is_spoken', 'comp_note'],
  lanes: [...REQUIRED_KEYS.lanes],
});

/** Plain-words problems with a profile's keys; an empty list means it passes. */
export function profileKeyProblems(profile) {
  const out = [];
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return ['the profile is not a JSON object'];
  for (const [section, known] of Object.entries(KNOWN_KEYS)) {
    const obj = section ? profile[section] : profile;
    const where = section ? `${section}.` : '';
    if (section && (obj == null || typeof obj !== 'object' || Array.isArray(obj))) {
      if (obj != null) out.push(`"${section}" must be an object`);
      continue;
    }
    for (const k of Object.keys(obj)) {
      if (!k.startsWith('$') && !known.includes(k)) out.push(`unknown key "${where}${k}" (a misspelling switches a rule off silently; known: ${known.join(', ')})`);
    }
    for (const k of REQUIRED_KEYS[section] ?? []) {
      if (!(k in obj)) out.push(`missing key "${where}${k}" (name it; an empty list or null means none, on purpose)`);
    }
  }
  // The value shapes of the judging keys, so "150000" written as text or a single word where a list belongs is refused, not ignored.
  const list = v => Array.isArray(v) && v.every(x => typeof x === 'string');
  const numOrNull = v => v === null || (Number.isFinite(v) && v >= 0);
  const shape = [
    ['search.generic_nets', profile.search?.generic_nets, list, 'a list of words'],
    ['level.leadership_titles', profile.level?.leadership_titles, list, 'a list of words'],
    ['level.below_band_titles', profile.level?.below_band_titles, list, 'a list of words'],
    ['level.body_senior_role_names', profile.level?.body_senior_role_names, list, 'a list of seat names'],
    ['level.body_declares_senior_penalty', profile.level?.body_declares_senior_penalty, v => typeof v === 'boolean', 'true or false'],
    ['level.relevant_years', profile.level?.relevant_years, numOrNull, 'a number of years or null'],
    ['gates.comp_high_band', profile.gates?.comp_high_band, numOrNull, 'a yearly amount as a number, or null'],
    ['default_resume', profile.default_resume, v => v === null || typeof v === 'string', 'a resume variant name or null'],
    ['lanes.high_ev', profile.lanes?.high_ev, list, 'a list of track ids'],
    ['title_gate', profile.title_gate, v => v === 'tracks' || v === 'all', '"tracks" or "all"'],
  ];
  shape.push(['profile_version', profile.profile_version, v => Number.isInteger(v) && v >= 2, 'the number 2 or higher (node engine/release/migrate.mjs brings an older profile up)']);
  for (const [k, v, ok, want] of shape) if (v !== undefined && !ok(v)) out.push(`"${k}" must be ${want}, got ${JSON.stringify(v)}`);
  // Two optional settings: what the candidate holds (null: not asked yet) and the employers they never want to see.
  const cr = profile.credentials;
  if (cr !== undefined) {
    if (!cr || typeof cr !== 'object' || Array.isArray(cr)) out.push('"credentials" must be an object { held, watch }');
    else {
      if (!(cr.held === null || list(cr.held))) out.push('"credentials.held" must be a list of credential ids, an empty list for none, or null when nobody has asked yet');
      if (cr.watch !== undefined && !list(cr.watch)) out.push('"credentials.watch" must be a list of credential ids');
      for (const id of [...(Array.isArray(cr.held) ? cr.held : []), ...(Array.isArray(cr.watch) ? cr.watch : [])]) if (!CREDENTIALS[id]) out.push(`"credentials" names "${id}", which the engine cannot recognise in a posting (known: ${Object.keys(CREDENTIALS).join(', ')})`);
    }
  }
  const ex = profile.excluded_employers;
  if (ex !== undefined && !(Array.isArray(ex) && ex.every(x => (typeof x === 'string' && x.trim()) || (x && typeof x.name === 'string' && x.name.trim())))) out.push('"excluded_employers" must be a list of names, or of { name, why }');
  // A track that requires a language needs that language described in "languages" (lib/language-seat.mjs reads it), and every
  // pattern there must compile, so a typo fails here and not in the middle of a sweep.
  const langs = profile.languages ?? {};
  if (profile.languages !== undefined && (typeof langs !== 'object' || Array.isArray(langs))) out.push('"languages" must be an object');
  for (const t of Array.isArray(profile.tracks) ? profile.tracks : []) {
    if (t?.requires_language && !langs[t.requires_language]) out.push(`track "${t.id}" requires the language "${t.requires_language}", which "languages" does not describe`);
  }
  for (const [id, spec] of Object.entries(langs)) {
    if (id.startsWith('$')) continue;
    if (typeof spec?.words !== 'string' || !spec.words) { out.push(`"languages.${id}.words" must be a pattern naming the language`); continue; }
    const pats = [spec.words, spec.stem, ...(spec.alternatives ?? []), ...(spec.variants ?? []).map(v => v?.near)].filter(x => x !== undefined);
    for (const src of pats) { try { new RegExp(src, 'i'); } catch (e) { out.push(`"languages.${id}" has a pattern that does not compile: ${src} (${e.message})`); } }
  }
  return out;
}

/** Throws, naming every problem, when the profile's keys do not pass. */
export function assertProfileKeys(profile, label = profile?.id) {
  const p = profileKeyProblems(profile);
  if (p.length) throw new Error(`profile "${label}": ${p.length} key problem(s):\n  - ${p.join('\n  - ')}`
    + (p.some(m => m.startsWith('missing key')) ? '\nA profile made before the release that requires these keys: run node engine/release/migrate.mjs, which adds each one with its rule switched off.' : ''));
}

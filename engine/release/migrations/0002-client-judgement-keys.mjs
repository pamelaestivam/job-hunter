/**
 * 0002-client-judgement-keys: the release of 2026-12-13 moved every value that judges a candidate out of the engine and into the
 * client's profile (title drops, the level words, the high pay band, the high-value lanes, the languages a track may require), and
 * the engine now refuses a profile that does not name them (lib/profile-keys.mjs). A client created before that release has a
 * profile without them, so its search would stop on the next run. This adds each missing key with the NEUTRAL value (an empty
 * list, null, false: the rule is off), never a value of another client, and stamps profile_version 2. It never changes a key the
 * client already has, so running it twice changes nothing. The client then decides at intake which rules to switch on.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripEmDashes } from '../../lib/house-style.mjs';

export const id = '0002-client-judgement-keys';
export const describe = 'the profile gains the judging keys with neutral values (rules off) and profile_version 2';
export const PROFILE_VERSION = 2;

export function up(layout) { return { ...layout }; }

/** The neutral value of every key this release requires, by path. */
const NEUTRAL = [
  [[], 'title_gate', 'tracks'], [[], 'title_drops', { groups: [] }], [[], 'default_resume', null], [[], 'languages', {}],
  [['search'], 'generic_nets', []],
  [['level'], 'leadership_titles', []], [['level'], 'below_band_titles', []], [['level'], 'body_declares_senior_penalty', false], [['level'], 'relevant_years', null],
  [['gates'], 'comp_high_band', null],
  [['lanes'], 'high_ev', []],
];

/** Pure: the profile with every missing key added. Returns { profile, added }. */
export function upProfile(profile) {
  const next = structuredClone(profile);
  const added = [];
  for (const [path, key, value] of NEUTRAL) {
    let obj = next;
    for (const p of path) obj = (obj[p] ??= {});
    if (!(key in obj)) { obj[key] = structuredClone(value); added.push([...path, key].join('.')); }
  }
  const needs = (next.tracks ?? []).map(t => t?.requires_language).filter(id => id && !next.languages?.[id]);
  const warnings = [];
  for (const id of [...new Set(needs)]) warnings.push(`ATTENTION: a track requires the language "${id}"; describe it in "languages" (docs/13 section B2) or the search will refuse the profile`);
  if (!(Number(next.profile_version) >= PROFILE_VERSION)) { next.profile_version = PROFILE_VERSION; added.push('profile_version'); }
  return { profile: next, added, warnings };
}

/** Apply to the client's profile file on disk. */
export function upFiles(root, layout) {
  const file = join(root, 'engine', 'profile', `${layout.profile}.json`);
  if (!existsSync(file)) return [];
  const { profile, added, warnings } = upProfile(JSON.parse(readFileSync(file, 'utf8')));
  if (added.length) writeFileSync(file, stripEmDashes(JSON.stringify(profile, null, 2) + '\n'));
  return [...added.map(k => `${file}: ${k}`), ...warnings.map(w => `${file}: ${w}`)];
}

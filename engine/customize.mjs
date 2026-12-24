#!/usr/bin/env node
/**
 * customize.mjs: read or change this client's settings, checked before anything is written.
 *
 *   node engine/customize.mjs                                   every setting, its value now, and what never changes
 *   node engine/customize.mjs get <setting>                     one value, for a command to use
 *   node engine/customize.mjs set|add|remove <setting> <value> [--why "their words"] [--dry-run]
 *
 * It prints the value before and after and what the change does to the list already stored here (roles that leave it, roles whose
 * score moves). A change that can bring in roles this list never held says so and names the refresh command. The settings themselves,
 * where each is stored and what it accepts, are engine/lib/settings.mjs.
 */
import { scoreJob } from './lib/score.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { change, FIXED, SETTINGS } from './lib/settings.mjs';
import { profileKeyProblems } from './lib/profile-keys.mjs';
import { profileBoxPath, profilePath, ROOT } from './lib/paths.mjs';
import { loadDataOrSync } from './lib/loaders.mjs';
import { loadCoreRegistrySync } from './lib/registry.mjs';
import { employerNames, sameEmployer } from './lib/employer-name.mjs';
import { writeJsonAtomicSync } from './lib/atomic-write.mjs';
import { pullCommand } from './lib/routes.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';

const FILES = { layout: () => join(ROOT, 'youwork.json'), profile: () => profilePath(), box: () => profileBoxPath() };
const read = f => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {});
export const readState = () => Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, read(f())]));

/** What a profile change does to the stored list. Both sides are scored now, by the same code, so only the setting differs. */
export function effectOn(jobs, before, after, nowISO = new Date().toISOString()) {
  const bar = after.thresholds?.apply ?? 66;
  const drops = p => (p.title_drops?.groups ?? []).flatMap(g => g.phrases ?? []);
  const newDrops = drops(after).filter(x => !drops(before).includes(x));
  const dropped = t => newDrops.some(w => new RegExp(`(?:^|\\W)${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\W|$)`, 'i').test(t ?? ''));
  const out = { total: jobs.length, left: [], moved: 0, apply_before: 0, apply_after: 0 };
  for (const j of jobs) {
    const a = scoreJob(j, before, { tier: 3 }, j.first_seen, nowISO);
    const b = scoreJob(j, after, { tier: 3 }, j.first_seen, nowISO);
    const gone = !a.fatal && (b.fatal || dropped(j.title));
    if (a.score >= bar && !a.fatal) out.apply_before++;
    if (b.score >= bar && !b.fatal && !gone) out.apply_after++;
    if (gone) out.left.push({ pick_id: j.pick_id, title: j.title, company: j.company, score: a.score, why: b.fatal_reasons?.[0] ?? 'the title is ruled out' });
    else if (a.score !== b.score) out.moved++;
  }
  out.left.sort((x, y) => y.score - x.score);
  return out;
}

export function renderList(state) {
  const L = ['Your settings', ''];
  for (const [id, s] of Object.entries(SETTINGS)) {
    const v = String(s.get(state));
    L.push(`  ${id.padEnd(22)} ${v.length > 90 ? `${v.slice(0, 87)}...` : v}`, `  ${''.padEnd(22)} ${s.what}`);
  }
  L.push('', 'Change one: node engine/customize.mjs set <setting> <value>, or add / remove for a list.', '', 'The same for everyone, and not a setting:', ...FIXED.map(x => `  - ${x}`));
  return L.join('\n');
}

export async function main(argv = process.argv.slice(2)) {
  const at = argv.indexOf('--why');
  const why = at >= 0 ? argv[at + 1] : null;
  const pos = argv.filter((a, i) => !a.startsWith('--') && !(at >= 0 && i === at + 1));
  const [op, id, ...rest] = pos;
  const state = readState();
  if (!op || op === 'list') { console.log(renderList(state)); return 0; }
  if (op === 'get') {
    if (!SETTINGS[id]) { console.error(`there is no setting called "${id}"`); return 2; }
    console.log(String(SETTINGS[id].get(state)));
    return 0;
  }
  if (!['set', 'add', 'remove'].includes(op)) { console.error('usage: customize.mjs [list | get <setting> | set|add|remove <setting> <value>]'); return 2; }
  let r;
  try { r = change(state, id, op, rest.join(' '), why); } catch (e) { console.error(`Not changed: ${e.message}.`); return 1; }
  const file = SETTINGS[id].file;
  if (file === 'profile') {
    const bad = profileKeyProblems(r.state.profile).filter(x => !profileKeyProblems(state.profile).includes(x));
    if (bad.length) { console.error(`Not changed: ${bad.join('; ')}.`); return 1; }
  }
  console.log(`${id}\n  before: ${r.before}\n  after:  ${r.after}`);
  // One choice can set another (a look starts with its own font and colour): never without saying so.
  if (file === 'layout') {
    const a = state.layout.preferences ?? {}, b = r.state.layout.preferences ?? {};
    for (const k of Object.keys(b)) if (k !== id && a[k] !== b[k]) console.log(`${k}, which comes with it\n  before: ${a[k] ?? 'not set'}\n  after:  ${b[k]}`);
  }
  if (file === 'profile') {
    const jobs = loadDataOrSync('jobs', { jobs: [] }).jobs ?? [];
    if (jobs.length) {
      const e = effectOn(jobs, state.profile, r.state.profile);
      console.log(`\nOn the ${e.total} roles stored here: ${e.left.length} leave the list, ${e.moved} change score, and the ones to apply to go from ${e.apply_before} to ${e.apply_after}.`);
      for (const x of e.left.slice(0, 5)) console.log(`  - ${x.pick_id} ${x.title}, ${x.company} (${x.score}): ${x.why}`);
      if (e.left.length > 5) console.log(`  and ${e.left.length - 5} more`);
    }
  }
  if (id === 'never_employers' && op === 'add') {
    const known = [...(loadCoreRegistrySync({ companies: [] })?.companies ?? []).map(c => c.name), ...(loadDataOrSync('jobs', { jobs: [] }).jobs ?? []).map(j => j.company)];
    // A name spelled in a way nobody publishes would look saved and hide nothing.
    if (known.length) for (const n of employerNames(rest.join(' ')).filter(x => !known.some(k => sameEmployer(x, k)))) console.log(`\nNo employer in this search is called "${n}" today. If it should be there, check the spelling; otherwise it is kept for the day it appears.`);
  }
  if (file === 'box') console.log('\nCheck the spelling: a town counts only when a posting names it the same way.');
  if (argv.includes('--dry-run')) { console.log('\nNothing was written (--dry-run).'); return 0; }
  writeJsonAtomicSync(FILES[file](), r.state[file]);
  console.log(`\nSaved in ${FILES[file]().slice(ROOT.length + 1)}.`);
  if (file !== 'layout' || r.refresh) console.log(`To see it in the list: ${pullCommand('normal')}`);
  return 0;
}

if (isEntrypoint(import.meta.url)) runAsCommand(main);

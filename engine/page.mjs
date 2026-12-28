#!/usr/bin/env node
/**
 * page.mjs: the candidate's whole search on one page. Writes <client folder>/board.html from the workspace's own files, one self-contained file
 * that opens in any browser or phone (no outside request; a tap copies a command to paste into the session; nothing on the page sends or changes anything).
 *
 *   node engine/page.mjs                 build it (refresh the list first when it is old: NODE_USE_ENV_PROXY=1 node engine/pull.mjs)
 *   node engine/page.mjs --out=<file>    write it somewhere else
 *   --json                               print the numbers behind it, for a tool
 *
 * Then, when the session has an artifact tool, publish it as a PRIVATE page so it opens on a phone (the /page command says how).
 */
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { writeFileAtomicSync } from './lib/atomic-write.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { loadDataOrSync, loadDataSync } from './lib/loaders.mjs';
import { buildPage } from './lib/page.mjs';
import { clientPath, LAYOUT, profilePath, roleName, ROOT } from './lib/paths.mjs';
import { inSharedRepo, sharedRepoSentence } from './lib/shared-guard.mjs';
import { preference } from './lib/settings.mjs';
import { readIntake } from './intake-status.mjs';

const json = f => { try { return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null; } catch { return null; } };

export async function main(argv = process.argv.slice(2), io = {}) {
  const say = io.say ?? (s => console.log(s));
  if (io.shared ?? inSharedRepo()) { say(sharedRepoSentence('The page builder')); return 2; }
  const out = argv.find(a => a.startsWith('--out='))?.slice(6) ?? io.out ?? clientPath('board.html');
  // The page is written inside this workspace and nowhere else, and only as a .html file: a path typed or pre-approved must not be able to overwrite another file.
  if (!io.out && !(resolve(out).startsWith(resolve(ROOT) + sep) && /\.html?$/i.test(out))) { say(`${out} is not allowed: the page is written inside this workspace, as a .html file (for example --out=clients/board.html).`); return 2; }
  const nowISO = io.now ?? new Date().toISOString();
  const given = (k, fallback) => (k in io ? io[k] : fallback());
  const jobs = given('jobs', () => loadDataOrSync('jobs', null));
  if (!jobs?.jobs) { say('There is no list of roles yet. Get it first: NODE_USE_ENV_PROXY=1 node engine/pull.mjs'); return 1; }
  const intake = given('intake', () => { try { return readIntake(); } catch { return null; /* the page still builds without the setup state */ } });
  const { html, data } = buildPage({
    jobs, liveness: given('liveness', () => loadDataOrSync('liveness', null)), pipeline: given('pipeline', () => loadDataSync('pipeline', { fallback: {}, strict: true }) ?? {}),
    network: given('network', () => json(clientPath('network.json'))), intake, profile: given('profile', () => json(profilePath()) ?? {}), candidate: given('candidate', () => roleName('candidate')), nowISO,
    followUpDays: preference(LAYOUT, 'follow_up_days'), weeklyGoal: preference(LAYOUT, 'weekly_goal'),
  });
  mkdirSync(dirname(out), { recursive: true });
  writeFileAtomicSync(out, html);
  if (argv.includes('--json')) say(JSON.stringify({ out, bytes: Buffer.byteLength(html), list: data.list, roles: data.roles.length, applications: data.pipeline.length, contacts: data.people.contacts }, null, 2));
  else {
    say(`Wrote ${out} (${Math.round(Buffer.byteLength(html) / 1024)} KB): ${data.roles.length} roles, ${data.pipeline.length} applications, ${data.people.contacts} contacts.`);
    if (!data.list.ok) say(`The list is out of date (${data.list.why}). Refresh it, then build the page again: NODE_USE_ENV_PROXY=1 node engine/pull.mjs`);
    if (data.list.not_rechecked) say(`${data.list.not_rechecked} role(s) were left off because nothing has opened their page in the last ${data.list.fresh_hours} hours.`);
    say('Open it in a browser, or publish it as a private page to open it on a phone.');
  }
  return 0;
}

if (isEntrypoint(import.meta.url)) runAsCommand(main, { errorCode: 2 });

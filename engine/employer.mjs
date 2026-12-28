#!/usr/bin/env node
/**
 * employer.mjs: add an employer to the shared sweep, safely. For a team member with write access to the shared repository.
 *
 *   node engine/employer.mjs check <address>                    what hiring system is it, and does its board answer (reads that one board once)
 *   node engine/employer.mjs add <address> --name "Acme"        the same, then writes the row into this repository's employer list
 *   node engine/employer.mjs list                               the employers the team added (not in the owners' list)
 *
 * <address> is the board's own address (boards.greenhouse.io/acme, jobs.lever.co/acme, jobs.ashbyhq.com/acme, apply.workable.com/acme,
 * jobs.smartrecruiters.com/Acme) or the address of any one job on the employer's careers page; one page is read to find the board, never a crawl.
 * `add` only works inside the shared repository (a repository whose profile is "feed"); anywhere else it says how to propose the employer there.
 * It writes a neutral row (how to read the employer; no tier, no tracks, no notes) and refuses an id or a board the sweep already reads. The sweep
 * itself checks robots.txt and the politeness floor on every run, so a row added here is read the same way as every other.
 */
import { readFileSync } from 'node:fs';
import { loadCoreRegistry, loadExtendedRegistry, loadRemoteOnlyRows } from './lib/registry.mjs';
import { CORE_REGISTRY_PATH } from './lib/registry.mjs';
import { writeJsonAtomicSync } from './lib/atomic-write.mjs';
import { ADAPTERS } from './lib/feeds.mjs';
import { addressProblem, careersOrigin, fingerprintAddress, knownEmployers, proposeRow, WHOLE_BOARD } from './lib/employer-add.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { gatedFetchText } from './lib/net-client.mjs';
import { LAYOUT } from './lib/paths.mjs';
import { inSharedRepo } from './lib/shared-guard.mjs';

const arg = (argv, name) => { const i = argv.findIndex(a => a === `--${name}` || a.startsWith(`--${name}=`)); if (i < 0) return null; return argv[i].includes('=') ? argv[i].slice(name.length + 3) : argv[i + 1] ?? null; };
/** The words that are not options and not an option's value, in order (by position, so `--name add` cannot swallow the command word `add`). */
function positionals(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--name' || a === '--id') { i++; continue; }
    if (!a.startsWith('--')) out.push(a);
  }
  return out;
}

/** One careers page, through the one network client (robots.txt first: a page that declines is not read, and the person gives the board's own address instead). */
async function fetchPage(url) {
  const r = await gatedFetchText(/^https?:\/\//i.test(url) ? url : `https://${url}`);
  if (r.robots === 'disallowed') throw new Error('that page asks not to be read by tools; give the address of the board itself or of one job on it');
  if (r.status !== 200) throw new Error(r.error ?? `HTTP ${r.status}`);
  return String(r.text ?? '').slice(0, 2_000_000);
}

export async function main(argv = process.argv.slice(2), io = {}) {
  const say = io.say ?? (s => console.log(s));
  const [cmd = 'help', address] = positionals(argv);
  const shared = io.shared ?? inSharedRepo();
  const core = io.core ?? await loadCoreRegistry({ companies: [] });
  if (cmd === 'help' || (cmd !== 'list' && !address)) { say('usage: node engine/employer.mjs check|add <address> [--name "Acme"] [--id acme]  |  list'); return cmd === 'help' ? 0 : 2; }
  if (cmd === 'list') {
    const team = (core.companies ?? []).filter(c => c.team_added);
    say(team.length ? team.map(c => `${c.id}: ${c.name} (${c.ats} ${c.token})`).join('\n') : 'No employer here was added by the team.');
    return 0;
  }
  if (!['check', 'add'].includes(cmd)) { say(`unknown command "${cmd}"`); return 2; }
  const extended = io.extended ?? await loadExtendedRegistry({ companies: [] });
  const remote = io.remote ?? { companies: await loadRemoteOnlyRows() };
  const known = knownEmployers(core, extended, remote);
  const pageFetch = io.fetchPage ?? fetchPage;
  const bad = addressProblem(address);
  if (bad) { say(bad); return 1; }
  let hit = fingerprintAddress(address);
  let page = '';
  if (!hit) { try { page = await pageFetch(address); } catch (e) { say(`Could not open ${address}: ${String(e?.message ?? e).slice(0, 120)}`); return 1; } hit = fingerprintAddress(address, page); }
  const name = arg(argv, 'name') ?? '';
  const { row, problems } = proposeRow({ hit, name: name || (cmd === 'check' ? 'check' : ''), id: arg(argv, 'id') ?? '', careersUrl: /^https?:\/\//i.test(address) && !fingerprintAddress(address) ? careersOrigin(address) : null, known });
  if (!row) { for (const p of problems) say(p); return 1; }
  // Refuse what add would refuse BEFORE reading the employer's board: a taken id or board, and a repository that is not the shared one.
  const taken = problems.filter(p => /already/.test(p));
  if (taken.length) { for (const p of taken) say(p); say(cmd === 'check' ? 'So `add` would refuse this one.' : 'Nothing was added.'); return 1; }
  if (cmd === 'add' && !shared) { say(`This repository is not the shared sweep, so adding it here would change nothing. Open the shared repository (${LAYOUT.github?.runner_repo ?? 'the shared repo'}), run this same command there, and open a pull request; the owners' session reviews and merges it. The row would be: ${JSON.stringify(row)}`); return 3; }
  say(`Found: ${row.ats} board "${row.token}".`);
  const adapter = ADAPTERS[row.ats];
  const read = await (io.read ?? (async r => adapter.list({ ...r, name: r.name }, {})))(row);
  if (!read?.ok) { say(`The board did not answer: ${String(read?.error ?? 'no reason given').slice(0, 160)}. Nothing was added. Check the address, then try again.`); return 1; }
  const n = read.jobs?.length ?? 0;
  say(`The board answered with ${n} open job${n === 1 ? '' : 's'}.${n ? ` For example: ${read.jobs.slice(0, 3).map(j => j.title).join('; ')}.` : ''}`);
  if (!n) problems.push('The board is empty today. An empty board might be the wrong address; check it in a browser before adding it.');
  if (cmd === 'check') {
    const notes = problems.filter(p => !/Say the employer/.test(p));
    for (const p of notes) say(`Note: ${p}`);
    say(`The row would be: ${JSON.stringify({ ...row, name: name || '(your name for it)' })}`);
    if (notes.length) say('So `add` would refuse this one until that is dealt with.');
    return notes.length ? 1 : 0;
  }
  for (const p of problems) say(p);
  if (problems.length) return 1;
  const next = { ...core, companies: [...(core.companies ?? []), { ...row, team_added: true }] };
  writeJsonAtomicSync(io.path ?? CORE_REGISTRY_PATH, next);
  say(`Added ${row.name} (${row.id}) to the employer list. Open a pull request with this change; say in it how you found the board and paste the line above that shows it answered.`);
  return 0;
}

if (isEntrypoint(import.meta.url)) runAsCommand(main, { errorCode: 2 });

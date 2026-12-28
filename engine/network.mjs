#!/usr/bin/env node
/**
 * network.mjs: the candidate's own contacts, matched to the roles on their list. A referral is the best chance into a company, so a role is
 * checked against the people they know before anything is sent.
 *
 *   node engine/network.mjs import <Connections.csv>    their LinkedIn connections export (or an address book they exported): new people added, job changes named
 *   node engine/network.mjs paths                        the open roles where they know someone, best first, with the apply link in every row
 *   node engine/network.mjs match <code | employer>      who they know at that role's employer, best first, and why
 *   node engine/network.mjs rate <contact> strong|good|faint   how well they know the person (the order improves with it)
 *   node engine/network.mjs brief <code>                 writes the facts the referral-strategist agent drafts the ask from
 *   node engine/network.mjs log <contact> --code=A123 --status=sent|replied|referred|declined|no_reply
 *   node engine/network.mjs due                          people asked a week ago who have not answered
 *   node engine/network.mjs employers                    where the network is dense, with how many roles are open there
 *   node engine/network.mjs decline                      they have no contacts to add: the daily screen stops suggesting it
 *   node engine/network.mjs add "<name>" --company= --title= --relation= --warmth= --url= --email= --note=
 *   node engine/network.mjs list [--unrated] [--company=<text>]
 *
 * What it never does: read a social network, scrape a profile, send a message. The contacts are what the candidate hands over, and the
 * candidate sends every message from their own account (engine/guides/network.md). The file is <client folder>/network.json.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeFileAtomicSync, writeJsonAtomicSync } from './lib/atomic-write.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { stripEmDashes } from './lib/house-style.mjs';
import { loadDataOrSync } from './lib/loaders.mjs';
import { briefMarkdown, emptyNetwork, employerDensity, findContact, logOutreach, mergeContacts, OUTREACH_STATUS, outreachDue, pathsFor, readContacts, rolePaths, WARMTH, companyKeys, companyMatch, cleanUrl } from './lib/network.mjs';
import { clientPath, roleName, LAYOUT } from './lib/paths.mjs';
import { inSharedRepo, sharedRepoSentence } from './lib/shared-guard.mjs';
import { checkedRows } from './lib/today.mjs';
import { MAX_AGE_HOURS } from './lib/liveness.mjs';
import { corpusFreshness } from './lib/top20-tables.mjs';
import { preference } from './lib/settings.mjs';
import { resolvePick } from './lib/store.mjs';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const cell = s => String(s ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ').trim();

function options(argv) {
  const opt = {}, pos = [];
  for (const a of argv) { const m = a.match(/^--([a-z-]+)(?:=(.*))?$/); if (m) opt[m[1]] = m[2] ?? true; else pos.push(a); }
  return { opt, pos };
}

/** `io` is for the tests: { file, jobs, now, bar, out }. */
export async function main(argv = process.argv.slice(2), io = {}) {
  const { opt, pos } = options(argv);
  const [cmd, ...args] = pos;
  const file = io.file ?? clientPath('network.json');
  const now = io.now ?? new Date().toISOString();
  const today = now.slice(0, 10);
  const say = io.say ?? (s => console.log(s));
  if (cmd && cmd !== 'help' && (io.shared ?? inSharedRepo())) { say(sharedRepoSentence('The contacts tool')); return 2; }
  const jobsDoc = () => (io.jobs ? { jobs: io.jobs } : loadDataOrSync('jobs', null));
  const th = jobsDoc()?.thresholds ?? {};
  // A role the candidate is shown has been fetched recently, and the list itself is not older than the ceiling: the same rule as the page and the daily screen.
  // (`io.jobs` is the tests' own list and is shown as given unless `io.liveness` is passed too.)
  const jobs = () => {
    const doc = jobsDoc();
    if (!doc?.jobs) return [];
    if (io.jobs && !('liveness' in io)) return doc.jobs;
    const fresh = corpusFreshness(doc.generated_at ?? null, Date.parse(now), MAX_AGE_HOURS);
    if (doc.generated_at && !fresh.ok) { say(`The list of roles is out of date (${fresh.why}), so no role is shown from it. Refresh it: NODE_USE_ENV_PROXY=1 node engine/pull.mjs`); return []; }
    return checkedRows(doc.jobs, 'liveness' in io ? io.liveness : loadDataOrSync('liveness', null), now);
  };
  const bar = io.bar ?? th.apply_with_referral ?? 53;
  const reviewBar = io.review ?? th.review ?? 41;
  const wait = io.wait ?? preference(LAYOUT, 'follow_up_days');
  const read = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : emptyNetwork());
  const save = n => { mkdirSync(dirname(file), { recursive: true }); writeJsonAtomicSync(file, n); };
  const who = roleName('candidate');

  if (!cmd || cmd === 'help' || opt.help) {
    say(readFileSync(new URL(import.meta.url), 'utf8').match(/\/\*\*([\s\S]*?)\*\//)[1].replace(/^ \* ?/gm, '').trim());
    return cmd ? 0 : 2;
  }

  if (cmd === 'import') {
    const f = args[0];
    if (!f || !existsSync(f)) { say(`Give the file they exported: node engine/network.mjs import <file>. ${f ? `${f} does not exist.` : ''}\nLinkedIn: Settings, Data privacy, Get a copy of your data, pick Connections, and the file arrives by email in about ten minutes. Save it anywhere and give its path.`); return 2; }
    const parsed = readContacts(readFileSync(f, 'utf8'));
    if (parsed.error) { say(parsed.error); return 1; }
    const got = mergeContacts(read(), parsed.contacts, { source: opt.source ?? `import ${today}`, today });
    delete got.network.declined;
    save(got.network);
    say(`Read ${plural(parsed.contacts.length, 'contact')} from ${f}${parsed.skipped.length ? ` (${plural(parsed.skipped.length, 'row')} skipped for having no name)` : ''}.`);
    say(`New: ${got.added}. Updated: ${got.updated}. Unchanged: ${got.unchanged}. In the network now: ${got.network.contacts.length}.`);
    if (got.moved.length) say(`\nChanged jobs since the last import (a new job is a good reason to write):\n${got.moved.slice(0, 15).map(m => `  - ${m.contact.name}: ${m.from || 'no company'} to ${m.to}`).join('\n')}`);
    const hits = rolePaths(jobs(), got.network, { bar });
    say(hits.length ? `\nYou know someone at ${plural(new Set(hits.map(h => h.job.company)).size, 'employer')} with ${plural(hits.length, 'open role')} that clear${hits.length === 1 ? 's' : ''} your bar. Next: node engine/network.mjs paths` : '\nNo open role on the current list is at an employer where you know someone yet. node engine/network.mjs employers shows where the network is.');
    say('Contacts stay in this private workspace and are never sent anywhere. Save: node engine/save.mjs "network imported".');
    return 0;
  }

  const network = read();
  const known = network.contacts.length;
  const needs = () => { say('The network is empty. Start with the LinkedIn connections export: node engine/network.mjs import <file> (engine/guides/network.md says how to get it).'); return 1; };

  if (cmd === 'add') {
    const name = args.join(' ').trim();
    if (!name) { say('usage: node engine/network.mjs add "<name>" --company= --title= --relation= --warmth=strong|good|faint --url= --email= --note='); return 2; }
    if (opt.warmth && !WARMTH.includes(opt.warmth)) { say(`--warmth is one of ${WARMTH.join(', ')}`); return 2; }
    const got = mergeContacts(network, [{ name, company: opt.company ?? '', title: opt.title ?? '', url: cleanUrl(opt.url), email: String(opt.email ?? '').toLowerCase(), connected_on: null, relation: opt.relation ?? '', warmth: opt.warmth ?? '', notes: opt.note ?? '' }], { source: 'typed', today });
    delete got.network.declined;
    save(got.network);
    say(got.added ? `Added ${name}${opt.company ? ` at ${opt.company}` : ''}.` : `${name} was already in the network; updated what changed.`);
    return 0;
  }

  if (cmd === 'decline') {
    network.declined = true; network.updated = today; save(network);
    say('Noted: the session will stop suggesting contacts. node engine/network.mjs import <file> turns it back on.');
    return 0;
  }

  if (!known && cmd !== 'help') return needs();

  if (cmd === 'rate') {
    const [ref, level] = args;
    if (!WARMTH.includes(level)) { say(`usage: node engine/network.mjs rate <contact> ${WARMTH.join('|')}  (strong: would answer today; good: would answer; faint: a name on a list)`); return 2; }
    const f = findContact(network, ref);
    if (f.error) { say(f.error); return 1; }
    f.contact.warmth = level;
    if (opt.relation) f.contact.relation = String(opt.relation);
    if (opt.note) f.contact.notes = String(opt.note);
    network.updated = today; save(network);
    say(`${f.contact.name} (${f.contact.company || 'no company'}) is rated ${level}.`);
    return 0;
  }

  if (cmd === 'list') {
    let l = network.contacts;
    if (opt.unrated) l = l.filter(c => !c.warmth);
    if (opt.company) l = l.filter(c => companyMatch(companyKeys(c.company), String(opt.company)) || c.company.toLowerCase().includes(String(opt.company).toLowerCase()));
    const n = Number(opt.limit) || 40;
    say(`${plural(l.length, 'contact')}${opt.unrated ? ' not rated yet' : ''}. Rated: ${network.contacts.filter(c => c.warmth).length} of ${known}.`);
    say(l.slice(0, n).map(c => `  ${c.id}  ${c.name}  |  ${c.title || '-'}  |  ${c.company || '-'}  |  ${c.warmth || 'not rated'}`).join('\n'));
    if (l.length > n) say(`  and ${l.length - n} more (--limit=${l.length} shows all).`);
    return 0;
  }

  if (cmd === 'paths') {
    const list = rolePaths(jobs(), network, { bar: opt.all ? 0 : bar, limit: Number(opt.limit) || 20 });
    if (!list.length) { say(`No open role on the current list${opt.all ? '' : ' above your bar'} is at an employer where you know someone. node engine/network.mjs employers shows where the network is; or add people you know: node engine/network.mjs add "<name>" --company=...`); return 0; }
    say(`Open roles where you know someone (${plural(list.length, 'role')}), best first. Ask the person BEFORE applying cold.\n`);
    say('| Code | Role | Employer | Fit | Who you know there | Link |\n|---|---|---|---|---|---|');
    for (const r of list) {
      const b = r.best.contact;
      say(`| ${r.job.pick_id} | ${cell(r.job.title)} | ${cell(r.job.company)} | ${r.job.fit?.score ?? ''} | ${cell(`${b.name}, ${b.title || 'title not known'}${r.paths.length > 1 ? ` and ${r.paths.length - 1} more` : ''} (${b.warmth || 'not rated'})${r.submitted ? '; already applied: ask them to pass it on' : ''}`)} | [apply](${r.job.apply_url}) |`);
    }
    say('\nNext: node engine/network.mjs match <code> shows who and why; node engine/network.mjs brief <code> writes the facts for the draft.');
    return 0;
  }

  if (cmd === 'match') {
    const q = args.join(' ').trim();
    if (!q) { say('usage: node engine/network.mjs match <code | employer>'); return 2; }
    const job = resolvePick(jobs(), q);
    if (job) {
      const p = pathsFor(job, network);
      say(`${job.pick_id}: ${job.title}, ${job.company}\n${job.apply_url}\n`);
      if (!p.length) { say(`Nobody in the network (${known} contacts) works at ${job.company}. A recruiter message is the other route: the inbound-sourcing skill.`); return 0; }
      for (const [i, r] of p.slice(0, 8).entries()) say(`${i + 1}. ${r.contact.id}  ${r.contact.name}, ${r.contact.title || 'title not known'} at ${r.contact.company}\n${r.reasons.map(x => `     - ${x}`).join('\n')}`);
      say(`\nNext: node engine/network.mjs brief ${job.pick_id}`);
      return 0;
    }
    const at = network.contacts.filter(c => companyMatch(companyKeys(c.company), q) || c.company.toLowerCase().includes(q.toLowerCase()));
    if (!at.length) { say(`No role has the code "${q}" and nobody in the network works at "${q}".`); return 1; }
    const roles = jobs().filter(j => companyMatch(companyKeys(j.company), q) === 'exact' && (!j.campaign || j.campaign.disposition !== 'closed') && !j.fit?.fatal);
    say(`${plural(at.length, 'contact')} at "${q}":\n${at.slice(0, 10).map(c => `  ${c.id}  ${c.name}, ${c.title || 'title not known'} (${c.warmth || 'not rated'})`).join('\n')}\n`);
    roles.sort((a, b) => (b.fit?.score ?? 0) - (a.fit?.score ?? 0));
    say(roles.length ? `Open roles there, best fit first: ${roles.slice(0, 6).map(j => `${j.pick_id} ${j.title}`).join('; ')}${roles.length > 6 ? `; and ${roles.length - 6} more (node engine/network.mjs paths lists them with links)` : ''}.` : 'No open role there on the current list: a conversation about the team is the ask, not a referral.');
    return 0;
  }

  if (cmd === 'brief') {
    const job = resolvePick(jobs(), args[0]);
    if (!job) { say(`No role has the code "${args[0] ?? ''}" on the current list.`); return 1; }
    const ranked = pathsFor(job, network);
    const dir = join(dirname(file), 'referrals');
    mkdirSync(dir, { recursive: true });
    const slug = job.company.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const out = join(dir, `${job.pick_id}-${slug}.md`);
    writeFileAtomicSync(out, stripEmDashes(briefMarkdown(job, ranked, { candidate: who, today })));
    say(`Wrote ${out} (${plural(ranked.length, 'person', 'people')}). The referral-strategist agent drafts the ask and the forwardable blurb from it; ${who} reads them and sends.`);
    return 0;
  }

  if (cmd === 'log') {
    const f = findContact(network, args[0]);
    if (f.error) { say(f.error); return 1; }
    const status = String(opt.status ?? 'sent');
    if (!OUTREACH_STATUS.includes(status)) { say(`--status is one of ${OUTREACH_STATUS.join(', ')}`); return 2; }
    const job = opt.code ? resolvePick(jobs(), opt.code) : null;
    logOutreach(f.contact, { code: opt.code ? String(opt.code) : '', role: job?.title ?? '', company: job?.company ?? f.contact.company, status, note: String(opt.note ?? ''), date: today });
    network.updated = today; save(network);
    say(`${f.contact.name}: ${status}${opt.code ? ` for ${opt.code}` : ''}. ${status === 'sent' ? `If there is no answer in ${wait} days, node engine/network.mjs due says so.` : ''}`);
    return 0;
  }

  if (cmd === 'due') {
    const list = outreachDue(network, now, wait);
    say(list.length ? `Asked ${wait}+ days ago, no answer logged (one short follow-up each, then leave it):\n${list.map(d => `  ${d.contact.id}  ${d.contact.name}: ${d.outreach.role || d.outreach.code || 'a general ask'} (${d.days} days)`).join('\n')}` : 'Nobody is waiting for a follow-up.');
    return 0;
  }

  if (cmd === 'employers') {
    const list = employerDensity(network, jobs(), { limit: Number(opt.limit) || 25, bar: reviewBar });
    say('| Employer | People you know | Rated | Open roles now | Best role |\n|---|---|---|---|---|');
    for (const e of list) say(`| ${cell(e.employer)} | ${e.contacts} | ${e.rated} | ${e.open_roles} | ${e.best_role ? `${e.best_role.pick_id} ${cell(e.best_role.title)} [apply](${e.best_role.apply_url})` : ''} |`);
    say('\nAn employer with people and no open role is a conversation to start now: when a role opens, someone already knows you.');
    return 0;
  }

  say(`Unknown command "${cmd}". node engine/network.mjs help lists them.`);
  return 2;
}

if (isEntrypoint(import.meta.url)) runAsCommand(main, { errorCode: 2 });

#!/usr/bin/env node
/**
 * career-look.mjs: the front page of a company's own career address, read once, to see which hiring system stands behind it (2026-12-30).
 *
 *   node engine/experiments/career-look.mjs --in <career-hosts file> --out <file.json> [--at-once 300] [--budget-min 90]
 *
 * career-hosts.mjs asks DNS, and DNS is silent about an employer whose career site stands behind a delivery network: talent.lowes.com (3,603 jobs the lake lacked), careers.michaels.com and
 * careers.marsh.com are Phenom sites and none of their aliases says so. Their front pages do, on the first line. The same page often links to the board behind it (tmobile.wd1.myworkdayjobs.com),
 * which is an address the lake may not know.
 *
 * WHAT IT ASKS: robots.txt, and the front page if that allows it. Two requests for one employer, never more on a page that answers; no search, no list, no job. A redirect is followed at
 * most four times, each new host asked for its robots.txt first, and never onto a hiring system's own server: the address alone says enough. A refusal is counted and left.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isEntrypoint, runAsCommand } from '../lib/entrypoint.mjs';
import { decodeEntities } from '../lib/html.mjs';
import { SCOUT_UA, netFetch } from '../lib/net-client.mjs';
import { _clearRobotsCache, checkRobots } from '../lib/robots.mjs';
import { workdayTokenFromUrl } from '../lib/workday-pages.mjs';

/** What a page built by a hiring system carries. A page can name several (a chat box of one, the list of another): all are kept. */
export const MARKS = Object.freeze([
  ['phenom', /phenompeople\.com|phenomtrack/i], ['radancy', /talentbrew\.com|tbcdn\./i], ['successfactors', /rmkcdn\.successfactors|jobs2web\.com|career\d+\.successfactors/i], ['eightfold', /vscdn\.net|\.eightfold\.ai/i],
  ['nas', /activatecdn\.(azureedge|blob)/], ['happydance', /happydance/i], ['paradox', /paradox\.ai/i], ['findly', /findly\.com|symphonytalent\.com|smashfly\.com/i], ['avature', /avature\.net/i], ['pageup', /pageuppeople\.com/i], ['softgarden', /softgarden\.(io|de)/i], ['homerun', /homerun\.co/i], ['dejobs', /jobsyn\.org|directemployers\.org|dejobs\.org/i], ['jibe', /jibecdn\.com|jibeapply\.com/i],
  ['clinch', /clinch(talent)?\.(com|works)/i], ['attrax', /attraxcdn|attrax\.(co\.uk|io)/i], ['teamtailor', /teamtailor-cdn\.com|\.teamtailor\.com/i], ['dejobs', /dejobs\.org|directemployers/i], ['ttcportals', /ttcportals\.com/i],
  ['cornerstone', /csod\.com/i], ['taleo', /taleo\.net/i], ['dayforce', /dayforcehcm\.com/i], ['ukg', /ultipro\.com/i], ['paycom', /paycomonline\.net/i], ['brassring', /brassring\.com/i], ['workable', /workable\.com/i], ['jobvite', /jobvite\.com/i],
]);
const HOSTED = /(^|\.)(myworkdayjobs\.com|myworkdaysite\.com|icims\.com|greenhouse\.io|lever\.co|ashbyhq\.com|smartrecruiters\.com|bamboohr\.com|oraclecloud\.com|taleo\.net|csod\.com|ultipro\.com|dayforcehcm\.com|paycomonline\.net|paylocity\.com|adp\.com|workable\.com|breezy\.hr|recruitee\.com|teamtailor\.com|applytojob\.com|pinpointhq\.com|rippling\.com|jobvite\.com|avature\.net|brassring\.com|personio\.(de|com))$/i;

/** An address on a hiring system's own server -> the board of the lake it names, or null. */
export function boardOfLink(url) {
  let u; try { u = new URL(url); } catch { return null; }
  const h = u.hostname.toLowerCase(), first = u.pathname.split('/').filter(Boolean)[0]; const t = /^[A-Za-z0-9][A-Za-z0-9_.%-]{1,80}$/.test(first ?? '') ? first : null; let m;
  if (/\.myworkdayjobs\.com$/.test(h)) { const w = workdayTokenFromUrl(url); return w ? `workday:${w}` : null; }
  if (/^(job-)?boards(\.eu)?\.greenhouse\.io$/.test(h)) { const f = first === 'embed' ? u.searchParams.get('for') : t; return f ? `greenhouse:${f}` : null; }
  if (/^jobs(\.eu)?\.lever\.co$/.test(h)) return t ? `lever:${h.includes('.eu.') ? 'eu~' : ''}${t}` : null;
  if (h === 'jobs.ashbyhq.com') return t ? `ashby:${t}` : null;
  if (/^(careers|jobs)\.smartrecruiters\.com$/.test(h)) return t ? `smartrecruiters:${t}` : null;
  if (h === 'apply.workable.com') return t && !/^(api|j)$/.test(t) ? `workable:${t}` : null;
  if (h === 'ats.rippling.com') return t && !/^[a-z]{2}-[A-Z]{2}$/.test(t) ? `rippling:${t}` : null;
  if (/\.oraclecloud\.com$/.test(h)) return /\/hcmUI\/|\/hcmRestApi\//.test(u.pathname) ? `oracle:${h}` : null;
  for (const [sys, end] of [['bamboohr', 'bamboohr.com'], ['icims', 'icims.com'], ['breezy', 'breezy.hr'], ['recruitee', 'recruitee.com'], ['teamtailor', 'teamtailor.com'], ['personio', 'jobs.personio.de'], ['personio', 'jobs.personio.com'], ['pinpoint', 'pinpointhq.com'], ['jazzhr', 'applytojob.com']])
    if ((m = new RegExp(`^([a-z0-9-]+)\\.${end.replace(/\./g, '\\.')}$`).exec(h)) && !/^(www|app|api|cdn|static|images|assets|resources|support|help|developers|media|js|c)$/.test(m[1])) return `${sys}:${m[1]}`;
  return null;
}

/** A page -> { marks, boards }. */
export function seenOnPage(html) {
  const text = decodeEntities(String(html ?? '')).replace(/\\\//g, '/'); const boards = new Set();
  for (const m of text.matchAll(/https?:\/\/[A-Za-z0-9.-]+\.(?:com|io|co|hr|de|ai|net)(?:\/[^\s"'<>\\)]*)?/g)) if (HOSTED.test(new URL(m[0]).hostname)) { const b = boardOfLink(m[0]); if (b && boards.size < 20) boards.add(b); }
  return { marks: MARKS.filter(([, re]) => re.test(text)).map(([v]) => v), boards: [...boards] };
}

const read = async (r, max) => { if (!r.body) return r.text(); const out = []; let n = 0; for await (const x of r.body) { out.push(x); n += x.length; if (n >= max) break; } return Buffer.concat(out.map(x => Buffer.from(x))).toString('utf8'); };

/** One employer: { state, host, marks?, boards? }. state: seen, nothing (a page that names no system), refused, robots, no_answer, elsewhere (it leads to a hiring system's own server). */
export async function look(name, { fetchImpl = netFetch, timeoutMs = 12000 } = {}) {
  let url = `https://${name}/`;
  for (let hop = 0; hop < 5; hop++) {
    const host = new URL(url).hostname; const there = boardOfLink(url);
    if (HOSTED.test(host)) return { state: 'elsewhere', host, marks: [], boards: there ? [there] : [] };
    const robots = await checkRobots(url, { fetchImpl }); if (robots.verdict === 'disallowed') return { state: 'robots', host }; if (!robots.allowed) return { state: 'no_answer', host, why: String(robots.reason).slice(0, 80) };
    let r; try { r = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': SCOUT_UA, accept: 'text/html' } }); } catch (e) { return { state: 'no_answer', host, why: String(e?.cause?.code ?? e?.name ?? e).slice(0, 80) }; }
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { await r.body?.cancel?.().catch(() => {}); let to; try { to = new URL(r.headers.get('location'), url); } catch { return { state: 'no_answer', host, why: 'bad redirect' }; } to.protocol = 'https:'; if (to.href === url) return { state: 'no_answer', host, why: 'redirects to itself' }; url = to.href; continue; }
    if (r.status !== 200) { await r.body?.cancel?.().catch(() => {}); return { state: [401, 403, 429].includes(r.status) ? 'refused' : 'no_answer', host, why: `HTTP ${r.status}` }; }
    let html; try { html = await read(r, 700000); } catch { return { state: 'no_answer', host, why: 'cut off' }; }
    const s = seenOnPage(html); return { state: s.marks.length || s.boards.length ? 'seen' : 'nothing', host, ...s };
  }
  return { state: 'no_answer', host: new URL(url).hostname, why: 'too many redirects' };
}

/**
 * Host lookups at once. Node runs four, and one whose request gave up stays in line: run 52694946691 had 300 names asking every 10 seconds, the line only grew, 252,993 of 253,484 addresses were
 * written down as silent, and the run ended as a success with three sites seen. Set in the process that reads a part, before its first lookup.
 */
export const LOOKUPS_AT_ONCE = 256;
/** More than four in five silent (every one of these names has an address): that is our side and not the web's, so the run stops and fails instead of handing over an empty result as a finding. */
export const choked = ({ looked = 0, no_answer = 0 }) => looked >= 500 && no_answer > 0.8 * looked;

/** Every name once. The robots.txt answers are dropped every `saveEvery` names: each host is asked once, so none is needed again. */
export async function lookAll(names, { atOnce = 300, budgetMs = 90 * 60000, fetchImpl = netFetch, onEach = () => {}, saveEvery = 5000, one = look } = {}) {
  const c = { names: names.length, looked: 0, not_reached: 0 }; const until = Date.now() + budgetMs; let i = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, names.length) }, async () => { while (i < names.length) { const n = names[i++]; if (Date.now() > until) { c.not_reached++; continue; } let r; try { r = await one(n, { fetchImpl }); } catch (e) { r = { state: 'no_answer', host: n, why: String(e?.message ?? e).slice(0, 80) }; } c.looked++; c[r.state] = (c[r.state] ?? 0) + 1; onEach(n, r); if (c.looked % saveEvery === 0) _clearRobotsCache(); } }));
  return c;
}

export const opt = (a, n, d = null) => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : d; };
/** Adds one part's answers to the whole. */
export function addPart(all, part) {
  for (const [k, v] of Object.entries(part.counts ?? {})) all.counts[k] = (all.counts[k] ?? 0) + v; for (const [k, v] of Object.entries(part.why ?? {})) all.why[k] = (all.why[k] ?? 0) + v; Object.assign(all.sites, part.sites); return all;
}

/**
 * The names are read in parts of `--part` names, each in a process of its own, and the result is written after every part. One process for all of them ran out of memory after 98 minutes and left
 * nothing (run 52669654643): whatever a hundred thousand connections leave behind now ends with their part, and a part that dies is counted and costs its own names only.
 */
export async function main(argv, { one = look, namesOf = l => l, self = fileURLToPath(import.meta.url), pass = [] } = {}) {   // market-job-maps.mjs asks another question of its names in the same way
  const file = opt(argv, 'in'), out = opt(argv, 'out'); if (!file || !out) { console.error('usage: career-look.mjs --in <career-hosts file> --out <file.json> [--at-once n] [--budget-min n] [--part n]'); return 2; }
  const names = namesOf(JSON.parse(readFileSync(file, 'utf8')).look ?? []); const atOnce = Number(opt(argv, 'at-once', 300)), until = Date.now() + Number(opt(argv, 'budget-min', 90)) * 60000; const from = opt(argv, 'from');
  if (from !== null) {
    const sites = {}, why = {}; const counts = await lookAll(names.slice(Number(from), Number(opt(argv, 'to'))), { atOnce, budgetMs: until - Date.now(), one, onEach: (n, r) => { if (r.state === 'listed') { const { state, ...x } = r; sites[n] = x; } else if (r.marks?.length || r.boards?.length) sites[n] = { host: r.host, marks: r.marks, boards: r.boards }; else if (r.why) why[r.why] = (why[r.why] ?? 0) + 1; } });
    writeFileSync(out, JSON.stringify({ counts, why, sites })); return 0;
  }
  const all = { counts: { names: 0, looked: 0, not_reached: 0, parts_failed: 0 }, why: {}, sites: {} }; const size = Number(opt(argv, 'part', 10000)); const top = o => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 40)); let sum = null;
  const save = () => {
    const by = {}, boards = {}; for (const s of Object.values(all.sites)) for (const m of s.marks ?? []) by[m] = (by[m] ?? 0) + 1; for (const b of new Set(Object.values(all.sites).flatMap(s => s.boards ?? []))) { const k = b.split(':')[0]; boards[k] = (boards[k] ?? 0) + 1; }
    sum = { counts: all.counts, marks: top(by), boards: top(boards), why: top(all.why) }; writeFileSync(out, JSON.stringify({ generated_at: new Date().toISOString(), ...sum, sites: all.sites }));
  };
  save();
  for (let at = 0; at < names.length; at += size) {
    const n = Math.min(size, names.length - at); const left = (until - Date.now()) / 60000; if (left <= 0) { all.counts.names += n; all.counts.not_reached += n; continue; }
    const file2 = `${out}.part`; rmSync(file2, { force: true }); const p = spawnSync(process.execPath, [self, '--in', file, '--out', file2, '--from', String(at), '--to', String(at + n), '--at-once', String(atOnce), '--budget-min', String(left), ...pass], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, UV_THREADPOOL_SIZE: String(LOOKUPS_AT_ONCE) } });
    if (p.status === 0 && existsSync(file2)) addPart(all, JSON.parse(readFileSync(file2, 'utf8'))); else { all.counts.names += n; all.counts.parts_failed++; }
    rmSync(file2, { force: true }); save(); console.error(`${at + n} of ${names.length}: ${Object.keys(all.sites).length} sites name their system, ${JSON.stringify(all.counts)}`);
    if (choked(all.counts)) { console.error(`stopped: ${all.counts.no_answer} of ${all.counts.looked} addresses did not answer, which is this program and not the web`); console.log(JSON.stringify(sum, null, 1)); return 1; }
  }
  save(); console.log(JSON.stringify(sum, null, 1)); return !names.length || all.counts.looked ? 0 : 1;
}
if (isEntrypoint(import.meta.url)) runAsCommand(() => main(process.argv.slice(2)));

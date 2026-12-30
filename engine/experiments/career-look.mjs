#!/usr/bin/env node
/**
 * career-look.mjs: the front page of a company's own career address, read once, to see which hiring system stands behind it (2026-12-30).
 *
 *   node engine/experiments/career-look.mjs --in <career-hosts file> --out <file.json> [--at-once 300] [--budget-min 90] [--homes <top list.csv> --top 100000]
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
import { domainsOf } from './career-hosts.mjs';
import { isEntrypoint, runAsCommand } from '../lib/entrypoint.mjs';
import { decodeEntities } from '../lib/html.mjs';
import { SCOUT_UA, netFetch } from '../lib/net-client.mjs';
import { _clearRobotsCache, checkRobots } from '../lib/robots.mjs';
import { workdayTokenFromUrl } from '../lib/workday-pages.mjs';

/** What a page built by a hiring system carries. A page can name several (a chat box of one, the list of another): all are kept. */
export const MARKS = Object.freeze([
  ['phenom', /phenompeople\.com|phenomtrack/i], ['radancy', /talentbrew\.com|tbcdn\./i], ['successfactors', /rmkcdn\.successfactors|jobs2web\.com|career\d+\.successfactors/i], ['eightfold', /vscdn\.net|\.eightfold\.ai/i],
  ['nas', /activatecdn\.(azureedge|blob)/], ['happydance', /happydance/i], ['paradox', /paradox\.ai/i], ['findly', /findly\.com|symphonytalent\.com|smashfly\.com/i], ['avature', /avature\.net|avacdn\.net/i], ['pageup', /pageuppeople\.com/i], ['softgarden', /softgarden\.(io|de)/i], ['homerun', /homerun\.co/i], ['dejobs', /jobsyn\.org|directemployers\.org|dejobs\.org/i], ['jibe', /jibecdn\.com|jibeapply\.com/i],
  ['clinch', /clinch(talent)?\.(com|works)/i], ['attrax', /attraxcdn|attrax\.(co\.uk|io)/i], ['teamtailor', /teamtailor-cdn\.com|\.teamtailor\.com/i], ['dejobs', /dejobs\.org|directemployers/i], ['ttcportals', /ttcportals\.com/i],
  ['cornerstone', /csod\.com/i], ['taleo', /taleo\.net/i], ['dayforce', /dayforcehcm\.com/i], ['ukg', /ultipro\.com|\.ukg\.net/i], ['cadient', /cadienttalent\.com/i], ['paycom', /paycomonline\.net/i], ['brassring', /brassring\.com/i], ['workable', /workable\.com/i], ['jobvite', /jobvite\.com/i],
]);
const HOSTED = /(^|\.)(myworkdayjobs\.com|eightfold\.ai|myworkdaysite\.com|icims\.com|greenhouse\.io|lever\.co|ashbyhq\.com|smartrecruiters\.com|bamboohr\.com|oraclecloud\.com|taleo\.net|ukg\.net|cadienttalent\.com|csod\.com|ultipro\.com|dayforcehcm\.com|paycomonline\.net|paylocity\.com|adp\.com|workable\.com|breezy\.hr|recruitee\.com|teamtailor\.com|applytojob\.com|pinpointhq\.com|rippling\.com|jobvite\.com|avature\.net|brassring\.com|personio\.(de|com))$/i;

/** An address on a hiring system's own server -> the board of the lake it names, or null. */
export function boardOfLink(url) {
  let u; try { u = new URL(url); } catch { return null; }
  const h = u.hostname.toLowerCase(), first = u.pathname.split('/').filter(Boolean)[0]; const t = /^[A-Za-z0-9][A-Za-z0-9_.%-]{1,80}$/.test(first ?? '') ? first : null; let m;
  if (/\.myworkdayjobs\.com$/.test(h)) { const w = workdayTokenFromUrl(url.replace(/(\.com\/)[a-z]{2}-[a-z]{2}(?=\/)/i, '$1en-US')); return w ? `workday:${w}` : null; }
  if (/^(job-)?boards(\.eu)?\.greenhouse\.io$/.test(h)) { const f = first === 'embed' ? u.searchParams.get('for') : t; return f ? `greenhouse:${f}` : null; }
  if (/^jobs(\.eu)?\.lever\.co$/.test(h)) return t ? `lever:${h.includes('.eu.') ? 'eu~' : ''}${t}` : null;
  if (h === 'jobs.ashbyhq.com') return t ? `ashby:${t}` : null;
  if (/^(careers|jobs)\.smartrecruiters\.com$/.test(h)) return t ? `smartrecruiters:${t}` : null;
  if (h === 'apply.workable.com') return t && !/^(api|j)$/.test(t) ? `workable:${t}` : null;
  if (h === 'ats.rippling.com') return t && !/^[a-z]{2}-[A-Z]{2}$/.test(t) ? `rippling:${t}` : null;
  if (/\.oraclecloud\.com$/.test(h)) return /\/hcmUI\/|\/hcmRestApi\//.test(u.pathname) ? `oracle:${h}` : null;
  if ((m = /^([a-z0-9-]+)\.taleo\.net$/.exec(h))) { const at = /\/careersection\/([^/?#]+)\/[a-z]+\.ftl/i.exec(u.pathname)?.[1]; return at ? `taleo:${m[1]}~${at}` : null; }   // the section is what a reader of this system needs and cannot guess
  if (/^[a-z0-9-]+\.eightfold\.ai$/.test(h) && !/^(app|www|static|api)\./.test(h)) return `eightfold:${h}`;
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

/** One page: { state, host, url, html, marks?, boards? }. state: seen, nothing (a page that names no system), refused, robots, no_answer, elsewhere (it leads to a hiring system's own server). */
async function openPage(url, { fetchImpl = netFetch, timeoutMs = 12000 } = {}) {
  let again = 0;   // an address that leads to itself is asked once more, without the s when it says so: www.lockheedmartin.com answers only there
  for (let hop = 0; hop < 5; hop++) {
    const host = new URL(url).hostname; const there = boardOfLink(url);
    if (HOSTED.test(host)) return { state: 'elsewhere', host, marks: [], boards: there ? [there] : [] };
    const robots = await checkRobots(url, { fetchImpl }); if (robots.verdict === 'disallowed') return { state: 'robots', host }; if (!robots.allowed) return { state: 'no_answer', host, why: String(robots.reason).slice(0, 80) };
    let r; try { r = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': SCOUT_UA, accept: 'text/html' } }); } catch (e) { return { state: 'no_answer', host, why: String(e?.cause?.code ?? e?.name ?? e).slice(0, 80) }; }
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { await r.body?.cancel?.().catch(() => {}); let to; try { to = new URL(r.headers.get('location'), url); } catch { return { state: 'no_answer', host, why: 'bad redirect' }; } const plain = to.protocol === 'http:'; to.protocol = 'https:'; if (to.href === url && again++) return { state: 'no_answer', host, why: 'redirects to itself' }; if (to.href === url && plain) to.protocol = 'http:'; url = to.href; continue; }
    if (r.status !== 200) { await r.body?.cancel?.().catch(() => {}); return { state: [401, 403, 429].includes(r.status) ? 'refused' : 'no_answer', host, why: `HTTP ${r.status}` }; }
    let html; try { html = await read(r, 700000); } catch { return { state: 'no_answer', host, why: 'cut off' }; }
    const s = seenOnPage(html); return { state: s.marks.length || s.boards.length ? 'seen' : 'nothing', host, url, html, ...s };
  }
  return { state: 'no_answer', host: new URL(url).hostname, why: 'too many redirects' };
}

/** One employer's career address: { state, host, marks?, boards? }. */
export async function look(name, o = {}) { const { html, url, ...r } = await openPage(`https://${name}/`, o); return r; }

const CAREER = /\b(careers?|jobs?|karriere|stellenangebote|recrutement|carri[eè]res?|emplois?|empleos?|carreiras?|lavora|vacatures|vacanc(y|ies)|work (with|for|at) us|join (us|our team))\b/i, OPENINGS = /\b(search|view|see|browse|find|explore|all|current|open)\b[^<]{0,30}\b(jobs?|positions?|roles?|openings?|opportunit(y|ies)|vacanc(y|ies))\b|\b(job search|open positions?|stellenangebote|offres d.emploi|vacatures)\b/i;
const ownerOf = h => h.split('.').slice(/\.(co|com|org|net|gov|ac|edu)\.[a-z]{2}$/.test(h) ? -3 : -2).join('.');
/** The links of a page that lead to an employer's jobs, the likeliest first: a hiring system's server, then an address of its own for careers, then a page of the site. */
export function careerLinks(html, base, words = CAREER) {
  const own = ownerOf(new URL(base).hostname); const out = new Map();
  for (const m of String(html ?? '').matchAll(/<a\b[^>]*?\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]{0,400}?)<\/a>/gi)) {
    let u; try { u = new URL(decodeEntities(m[1]).trim(), base); } catch { continue; } if (!/^https?:$/.test(u.protocol)) continue; u.protocol = 'https:'; u.hash = ''; if (out.has(u.href)) continue;
    const text = decodeEntities(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(); const hosted = HOSTED.test(u.hostname) || /\.eightfold\.ai$/.test(u.hostname), ofOwn = ownerOf(u.hostname) === own; const atCareers = /^(careers?|jobs?|karriere|apply|talent|join|work)\b|\.(jobs|careers)$/.test(u.hostname);
    const said = words.test(text) || (words === CAREER && CAREER.test(u.pathname.replace(/[-_/]/g, ' '))); if (/linkedin|indeed|glassdoor|facebook|twitter|instagram|youtube|ziprecruiter/.test(u.hostname) || !(hosted || said || (atCareers && words === CAREER))) continue;
    out.set(u.href, hosted ? 0 : atCareers ? 1 : ofOwn ? (text.length < 25 ? 2 : 3) : 4);
  }
  return [...out].sort((a, b) => a[1] - b[1]).map(([u]) => u);
}

/**
 * One employer from its home page: the home page, where its "Careers" link leads, and where that page's "Search jobs" link leads; three pages at most, each asked for its robots.txt first
 * (2026-12-30). Lockheed Martin (6,408 open jobs, none held) has no careers address DNS could name, and its home page links to lockheedmartin.eightfold.ai.
 * -> as `look`, `host` being the last page of the way, `way` the pages opened. Marks count only from the career pages: a home page names systems for other reasons.
 */
export async function lookHome(name, o = {}) {
  const home = await openPage(`https://${name}/`, o); if (!home.html) { const { html, url, ...r } = home; return r; }
  const marks = new Set(), boards = new Set(home.boards); const way = []; let last = null, page = home, words = CAREER, host = home.host;
  for (let i = 0; i < 2; i++) {
    const next = careerLinks(page.html, page.url, words).find(u => u !== page.url && !way.includes(u)) ?? (i ? null : new URL('/careers', page.url).href); if (!next) break;   // a menu built by script shows no link; most companies answer at /careers
    way.push(next); const to = new URL(next); if (HOSTED.test(to.hostname)) { const b = boardOfLink(next); if (b) boards.add(b); host = to.hostname; for (const [v, re] of MARKS) if (re.test(next)) marks.add(v); break; }
    const p = last = await openPage(next, o); host = p.host; for (const m of p.marks ?? []) marks.add(m); for (const b of p.boards ?? []) boards.add(b); if (p.state === 'elsewhere') for (const [v, re] of MARKS) if (re.test(`https://${p.host}/`)) marks.add(v);
    if (!p.html || p.boards?.length) break; page = p; words = OPENINGS;
  }
  if (last?.html === undefined && !marks.size && !boards.size && last) return { state: last.state, host, why: last.why, way };
  return { state: marks.size || boards.size ? 'seen' : 'nothing', host, marks: [...marks], boards: [...boards].slice(0, 20), way };
}

/**
 * Host lookups at once. Node runs four, and one whose request gave up stays in line: run 52694946691 had 300 names asking every 10 seconds, the line only grew, 252,993 of 253,484 addresses were
 * written down as silent, and the run ended as a success with three sites seen. Set in the process that reads a part, before its first lookup.
 */
export const LOOKUPS_AT_ONCE = 256;
/** More than four in five silent (every one of these names has an address): that is our side and not the web's, so the run stops and fails instead of handing over an empty result as a finding. */
export const choked = ({ looked = 0, no_answer = 0 }) => looked >= 500 && no_answer > 0.8 * looked;

/** Every name once. The robots.txt answers are dropped every `saveEvery` names: each host is asked once, so none is needed again. */
export async function lookAll(names, { atOnce = 300, budgetMs = 90 * 60000, fetchImpl = netFetch, onEach = () => {}, saveEvery = 5000, one = look, nameMs = 5 * 60000, onSome = null } = {}) {
  const c = { names: names.length, looked: 0, not_reached: 0 }; const until = Date.now() + budgetMs; let i = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, names.length) }, async () => { while (i < names.length) { const n = names[i++]; if (Date.now() > until) { c.not_reached++; continue; } let r; let bell; try { r = await Promise.race([one(n, { fetchImpl }), new Promise((_, no) => { bell = setTimeout(() => no(new Error('no end in sight')), nameMs); })]); } catch (e) { r = { state: 'no_answer', host: n, why: String(e?.message ?? e).slice(0, 80) }; } finally { clearTimeout(bell); } c.looked++; c[r.state] = (c[r.state] ?? 0) + 1; onEach(n, r); if (onSome && c.looked % 200 === 0) onSome(c); if (c.looked % saveEvery === 0) _clearRobotsCache(); } }));
  return c;
}

export const opt = (a, n, d = null) => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : d; };
/** Adds one part's answers to the whole. */
export function addPart(all, part) {
  for (const [k, v] of Object.entries(part.counts ?? {})) all.counts[k] = (all.counts[k] ?? 0) + v; for (const [k, v] of Object.entries(part.why ?? {})) all.why[k] = (all.why[k] ?? 0) + v; Object.assign(all.sites, part.sites); return all;
}

/**
 * The names are read in parts of `--part` names, each in a process of its own, and the result is written after every part. One process for all of them ran out of memory after 98 minutes and left
 * nothing (run 52669654643); one site held a part for four hours, past every limit inside it (run 52772217765). So a name has five minutes, a part half an hour (`--part-min`), after which it is ended from outside
 * and keeps what it had written, at most 200 names earlier: whatever a hundred thousand connections leave behind now ends with their part, and a part that dies is counted and costs its own names only.
 */
export async function main(argv, { one = look, namesOf = l => l, self = fileURLToPath(import.meta.url), pass = [] } = {}) {   // market-job-maps.mjs asks another question of its names in the same way
  const file = opt(argv, 'in'), out = opt(argv, 'out'); if ((!file && !pass.length) || !out) { console.error('usage: career-look.mjs --in <career-hosts file> --out <file.json> [--at-once n] [--budget-min n] [--part n]'); return 2; }
  const names = namesOf(file ? JSON.parse(readFileSync(file, 'utf8')).look ?? [] : []); const atOnce = Number(opt(argv, 'at-once', 300)), until = Date.now() + Number(opt(argv, 'budget-min', 90)) * 60000; const from = opt(argv, 'from');
  if (from !== null) {
    const sites = {}, why = {}; const put = counts => writeFileSync(out, JSON.stringify({ counts, why, sites })); const counts = await lookAll(names.slice(Number(from), Number(opt(argv, 'to'))), { atOnce, budgetMs: until - Date.now(), one, onSome: put, onEach: (n, r) => { if (r.state === 'listed') { const { state, ...x } = r; sites[n] = x; } else if (r.marks?.length || r.boards?.length) sites[n] = { host: r.host, marks: r.marks, boards: r.boards, ...(r.way ? { way: r.way } : {}) }; else if (r.way?.length && r.state === 'nothing') sites[n] = { host: r.host, way: r.way.slice(-1) }; else if (r.why) why[r.why] = (why[r.why] ?? 0) + 1; } });
    put(counts); return 0;
  }
  const all = { counts: { names: 0, looked: 0, not_reached: 0, parts_failed: 0 }, why: {}, sites: {} }; const size = Number(opt(argv, 'part', 10000)), partMin = Number(opt(argv, 'part-min', 30)); const top = o => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 40)); let sum = null;
  const save = () => {
    const by = {}, boards = {}; for (const s of Object.values(all.sites)) for (const m of s.marks ?? []) by[m] = (by[m] ?? 0) + 1; for (const b of new Set(Object.values(all.sites).flatMap(s => s.boards ?? []))) { const k = b.split(':')[0]; boards[k] = (boards[k] ?? 0) + 1; }
    sum = { counts: all.counts, marks: top(by), boards: top(boards), why: top(all.why) }; writeFileSync(out, JSON.stringify({ generated_at: new Date().toISOString(), ...sum, sites: all.sites }));
  };
  save();
  for (let at = 0; at < names.length; at += size) {
    const n = Math.min(size, names.length - at); const left = (until - Date.now()) / 60000; if (left <= 0) { all.counts.names += n; all.counts.not_reached += n; continue; }
    const file2 = `${out}.part`; rmSync(file2, { force: true }); const p = spawnSync(process.execPath, [self, ...(file ? ['--in', file] : []), '--out', file2, '--from', String(at), '--to', String(at + n), '--at-once', String(atOnce), '--budget-min', String(left), ...pass], { stdio: ['ignore', 'ignore', 'inherit'], timeout: Math.min(left + 5, partMin) * 60000, killSignal: 'SIGKILL', env: { ...process.env, UV_THREADPOOL_SIZE: String(LOOKUPS_AT_ONCE) } });
    let part = null; try { part = JSON.parse(readFileSync(file2, 'utf8')); } catch { /* it ended before it wrote, or while it wrote */ } if (part) addPart(all, part); else all.counts.names += n;
    if (p.status !== 0) { all.counts.parts_failed++; all.counts.cut_off = (all.counts.cut_off ?? 0) + n - (part ? part.counts.looked + part.counts.not_reached : 0); }
    rmSync(file2, { force: true }); save(); console.error(`${at + n} of ${names.length}: ${Object.keys(all.sites).length} sites name their system, ${JSON.stringify(all.counts)}`);
    if (choked(all.counts)) { console.error(`stopped: ${all.counts.no_answer} of ${all.counts.looked} addresses did not answer, which is this program and not the web`); console.log(JSON.stringify(sum, null, 1)); return 1; }
  }
  save(); console.log(JSON.stringify(sum, null, 1)); return !names.length || all.counts.looked ? 0 : 1;
}
/** --homes <top list.csv> [--top n]: the home pages of the best-known domains instead of the career addresses of --in. */
export function run(argv) {
  const list = opt(argv, 'homes'); if (!list) return main(argv); const top = opt(argv, 'top', '100000');
  return main(argv, { one: lookHome, namesOf: () => domainsOf(readFileSync(list, 'utf8'), Number(top)).map(d => `www.${d.replace(/^www\./, '')}`), pass: ['--homes', list, '--top', top] });
}
if (isEntrypoint(import.meta.url)) runAsCommand(() => run(process.argv.slice(2)));

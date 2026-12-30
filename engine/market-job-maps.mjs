#!/usr/bin/env node
/**
 * market-job-maps.mjs: employers whose own web pages are their list of jobs (2026-12-30).
 *
 *   node engine/market-job-maps.mjs --in <career-hosts file> --domains <top list.csv> --top 100000 --out <file.json>
 *
 * Of each name: does the site's own site map list job pages? Gap Inc. (4,538 open jobs, none held) and Accenture keep their jobs on www.<company>.com, name no hiring
 * system there, and list every job in the map their robots.txt points to. For each site: robots.txt, the map (of an index at most four parts, those whose names speak of jobs) and two job pages,
 * read for the job data a search engine would read. What it finds is a candidate: a person still looks at it before it becomes a source (a map may go on listing closed jobs, as Colruyt's does).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { domainsOf } from './experiments/career-hosts.mjs';
import { main as lookThrough, opt } from './experiments/career-look.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { CAREER_SITE_BOARDS } from './lib/market/career-site-hosts.mjs';
import { jobOfApplyLink, jobOfPage } from './lib/market/happydance-board.mjs';
import { employerOfHost } from './lib/market/open-boards.mjs';
import { SCOUT_UA, netFetch } from './lib/net-client.mjs';
import { checkRobots, robotsFor } from './lib/robots.mjs';
import { maybeGunzip, parseSitemapIndex, parseUrlset, sitemapKind } from './lib/sitemap.mjs';

const readBytes = async (r, max) => { const out = []; let n = 0; for await (const x of r.body ?? []) { out.push(Buffer.from(x)); n += x.length; if (n >= max) break; } const b = maybeGunzip(Buffer.concat(out)); return typeof b === 'string' ? b : Buffer.from(b).toString('utf8'); };

const JOB_WORD = /^(jobs?|job-?(details?|openings?|postings?|offers?)|careers?|vacanc(y|ies)|positions?|openings?|opportunit(y|ies)|requisitions?|postings?|stellen?(angebote?|anzeigen?)?|jobangebote?|offres?(-d-?emplois?|-emplois?)?|emplois?|empleos?|ofertas?|vagas?|vacatures?|lediga-jobb|praca)$/i;
/** An address that reads like the page of one job -> the way there ("/en-us/jobs/"), or null. */
export function jobWay(url) {
  let u; try { u = new URL(url); } catch { return null; } const p = u.pathname.split('/').filter(Boolean); const i = p.findIndex(x => JOB_WORD.test(x)); if (i < 0) return null;
  const rest = p.slice(i + 1).join('/') + u.search; return /\d{3}/.test(rest) || rest.split(/[-_/]/).filter(Boolean).length > 3 ? `/${p.slice(0, i + 1).join('/')}/` : null;
}
const SPEAKS_OF_JOBS = /job|career|vacan|position|opening|requisition|stelle|emploi|empleo|vaga/i;
/** One site: { state, host, way?, jobs?, maps?, example?, pages? }. state: listed (its map names 20 job pages or more and one of two carries job data), no_job_data, nothing, robots, refused, no_answer. */
export async function jobMap(name, { fetchImpl = netFetch, timeoutMs = 20000, enough = 20 } = {}) {
  const own = employerOfHost(name); const gone = (state, why) => ({ state, host: name, why });
  // One address of this employer, each host it leads to asked for its robots.txt first.
  const get = async (url, max) => {
    for (let hop = 0; hop < 4; hop++) {
      const host = new URL(url).hostname; if (employerOfHost(host) !== own) return { why: 'another employer or a hiring system' };
      const robots = await checkRobots(url, { fetchImpl }); if (robots.verdict === 'disallowed') return { why: 'robots' }; if (!robots.allowed) return { why: String(robots.reason).slice(0, 80) };
      let r; try { r = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': SCOUT_UA } }); } catch (e) { return { why: String(e?.cause?.code ?? e?.name ?? e).slice(0, 80) }; }
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { await r.body?.cancel?.().catch(() => {}); try { url = new URL(r.headers.get('location'), url).href; } catch { return { why: 'bad redirect' }; } continue; }
      if (r.status !== 200) { await r.body?.cancel?.().catch(() => {}); return { status: r.status, why: `HTTP ${r.status}` }; }
      try { return { status: 200, url, text: await readBytes(r, max) }; } catch { return { why: 'cut off' }; }
    }
    return { why: 'too many redirects' };
  };
  const rb = await robotsFor(`https://${name}`, { fetchImpl }); if (!rb.ok) return gone('no_answer', String(rb.error).slice(0, 80));
  const named = (rb.maps ?? []).filter(m => { try { return employerOfHost(new URL(m).hostname) === own; } catch { return false; } }); const tops = (named.length ? [...named].sort((a, b) => SPEAKS_OF_JOBS.test(b) - SPEAKS_OF_JOBS.test(a)).slice(0, 3) : [`https://${name}/sitemap.xml`]);
  const ways = new Map(); let read = 0, parts = 0, last = null; const take = xml => { read++; for (const { loc } of parseUrlset(xml)) { const w = jobWay(loc); if (!w) continue; const x = ways.get(w) ?? ways.set(w, []).get(w); x.push(loc); } };
  for (const m of tops) {
    const a = await get(m, 6e6); if (!a.text) { last = a.why; continue; }
    if (sitemapKind(a.text) !== 'index') { take(a.text); continue; }
    read++; const all = parseSitemapIndex(a.text).map(x => x.loc ?? x); const spoken = all.filter(x => SPEAKS_OF_JOBS.test(new URL(x, a.url).pathname)); parts += spoken.length; for (const x of (spoken.length ? spoken : all.length < 4 ? all : []).slice(0, 4)) { const b = await get(new URL(x, a.url).href, 6e6); if (b.text) take(b.text); else last = b.why; }
  }
  // Aramark's robots.txt names a map that is not there, and its 5,645 jobs are in /jobs-sitemap.xml beside it (2026-12-30): a career address without a job in its maps is asked for that one too.
  if (/^(careers?|jobs?|karriere|recruit(ing|ment)?|apply|join|work)[.-]|\.(jobs|careers?)$|careers?\.com$/.test(name) && ![...ways.values()].some(u => u.length >= enough) && !/^(robots|HTTP (401|403|429))/.test(last ?? '')) { const b = await get(`https://${name}/jobs-sitemap.xml`, 6e6); if (b.text && sitemapKind(b.text) !== 'index') { take(b.text); tops.push('/jobs-sitemap.xml'); } }
  const best = [...ways].filter(w => w[1].length >= enough).sort((a, b) => b[1].length - a[1].length).slice(0, 2); if (!best.length) return read ? gone('nothing') : gone(last === 'robots' ? 'robots' : /^HTTP (401|403|429)/.test(last ?? '') ? 'refused' : 'no_answer', last);
  for (const [way, urls] of best) {   // "/careers/" may be 359 pages about working there: only job data on a page says that it is a job
    const pages = []; for (const i of [Math.floor(urls.length / 2), urls.length - 1]) { const p = await get(urls[i], 2e6); const j = p.text ? jobOfPage(p.text) ?? jobOfApplyLink(p.text) : null; pages.push(p.text ? (j ? { title: j.title, place: j.places[0], posted: String(j.posted ?? '').slice(0, 10) || null } : 'no job data') : p.why); }
    if (pages.some(p => p.place)) return { state: 'listed', host: name, way, jobs: urls.length, maps: tops, parts, example: urls[Math.floor(urls.length / 2)], pages };
  }
  return gone('no_job_data');
}

/** The best-known `www.` addresses first, then the career addresses DNS named; a site on our lists is read already. */
export function main(argv) {
  const list = opt(argv, 'domains'), top = opt(argv, 'top', '100000'); const listed = new Set(CAREER_SITE_BOARDS.map(b => b.slice(b.indexOf(':') + 1)));
  // --top listed: the sites on our lists themselves. 644 of them failed and their employers were held nowhere (2026-12-30); Lidl Germany (14,689 jobs) and Johns Hopkins (1,121) had a map under the wrong system.
  if (top === 'listed') return lookThrough(argv, { one: jobMap, namesOf: () => [...listed].filter(h => /\./.test(h) && !/\.(homerun\.co|softgarden\.(io|de)|teamtailor\.com|recruitee\.com)$/.test(h)), self: fileURLToPath(import.meta.url), pass: ['--top', top] });
  const namesOf = look => [...new Set([...(list ? domainsOf(readFileSync(list, 'utf8'), Number(top)).map(d => `www.${d}`) : []), ...look])].filter(n => !listed.has(n));
  return lookThrough(argv, { one: jobMap, namesOf, self: fileURLToPath(import.meta.url), pass: list ? ['--domains', list, '--top', top] : [] });
}
if (isEntrypoint(import.meta.url)) runAsCommand(() => main(process.argv.slice(2)));

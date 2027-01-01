/**
 * tenant-map-board.mjs: hiring systems that publish ONE site map of the open jobs of all their employers (2027-01-01).
 *
 * Found by counting, in the public address index of Common Crawl, the hiring systems the database did not read. Each of the two allows it in robots.txt (`Allow: /`) and names the map there:
 *   Hireology   careers.hireology.com: 48,389 jobs at 9,428 employers of the United States (car dealers, home care, franchises, hotels). On 30 employers taken at regular steps the page of each listed
 *               exactly the jobs the map has for it, 131 of 131; an employer with more than ten shows the rest at ?page=2, and a page past the last answers 404.
 *   JobScore    careers.jobscore.com: 1,772 jobs at 240 employers, all of an employer's jobs on its one page.
 *
 * The map gives only a number. The employer's page gives title, town and employer for ten jobs at a time (JobScore: for all), so it is asked only while the map holds a job of that employer the database does
 * not know; afterwards a day costs the map and the employers with something new. Some employers keep an older page that draws its list by script (Jennmar, 464 jobs): what no page named is read from its own
 * page, after every employer had its turn. A job nobody named yet is counted as owed and never listed without a title. Every job of the map is in the answer or owed, so the list is whole every time.
 */
import { decodeEntities } from '../html.mjs';
import { employerSlug } from './open-boards.mjs';
import { showSlug } from './site-map-boards.mjs';

const said = x => decodeEntities(String(x ?? '').replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
/** "5431 75th St, Kenosha, WI" -> "Kenosha, WI": the street says nothing to a search for towns. */
const town = at => { const p = at.split(',').map(x => x.trim()).filter((x, i, l) => x && x !== l[i - 1]); return p.length > 2 && /^[A-Z]{2}$/.test(p.at(-1)) ? p.slice(-2).join(', ') : p.join(', '); };

export function hireologyPage(html) {
  const cell = (c, k) => said(new RegExp(`data-qa-id="job-card-${k}"[^>]*>([\\s\\S]*?)</(?:a|span)>`).exec(c)?.[1]); const jobs = [];
  for (const c of String(html).split(/data-qa-id="job-card"/).slice(1)) { const id = /\/(\d+)\/description/.exec(c)?.[1], title = cell(c, 'title'); if (id && title) jobs.push({ id, title, places: [town(cell(c, 'location'))].filter(Boolean), name: cell(c, 'org') || null }); }
  const own = said(/<title>\s*Jobs for ([\s\S]*?)<\/title>/.exec(html)?.[1]) || null; for (const j of jobs) j.name ??= own;   // a card names the branch only where the employer has several
  return { jobs, total: Number(/>\s*([\d,]+) jobs? found/.exec(html)?.[1]?.replace(/,/g, '') ?? NaN) };
}
export function jobscorePage(html) {
  const name = said(/<title>([\s\S]*?)<\/title>/.exec(html)?.[1]).replace(/\s*Jobs & Careers\b.*$/, '') || null; const jobs = [];
  for (const c of String(html).split(/class="[^"]*\bjs-job-list-item\b/).slice(1)) { const id = /\/jobs\/[^"?]*?-?([A-Za-z0-9_-]{22})["?]/.exec(c)?.[1], title = said(/js-job-title"[^>]*>([\s\S]*?)<\/span>/.exec(c)?.[1]); if (id && title) jobs.push({ id, title, places: [said(/js-job-location"[^>]*>([\s\S]*?)<\/span>/.exec(c)?.[1])].filter(Boolean), name }); }
  return { jobs, total: jobs.length };
}
/** `job`: an address of the map -> employer and number. `per`: jobs on one page of an employer. */
export const TENANT_MAPS = Object.freeze({
  hireology: { map: '/sitemap_index.xml', job: /^\/(?<who>[^/]+)\/(?<id>\d+)\/description\/?$/, page: (who, n) => `/${who}${n > 1 ? `?page=${n}` : ''}`, per: 10, read: hireologyPage },
  jobscore: { map: '/sitemaps/careers.xml.gz', job: /^\/careers\/(?<who>[^/]+)\/jobs\/(?:[^/]*-)?(?<id>[A-Za-z0-9_-]{22})\/?$/, page: who => `/careers/${who}`, per: Infinity, read: jobscorePage },
});
const locs = xml => [...xml.matchAll(/<loc>\s*([^<]*?)\s*<\/loc>/g)].map(m => decodeEntities(m[1])); const whole = s => /<\/(urlset|sitemapindex)>\s*$/.test(s); const ok = r => r.status === 200 && r.robots !== 'disallowed' && typeof r.text === 'string'; const refused = r => [401, 403, 429].includes(r.status) || r.robots === 'disallowed';

/** -> { jobs, total, short: 0, owed } or the answer that ended the read before the map was whole. `held`, `titled`: what the database knows by number; `jobOf`: a job's own page -> { title, places, posted }. */
async function readTenantMap(kind, host, fetchText, { held = new Map(), titled = new Map(), jobOf = () => null, pause = async () => {}, late = () => false, count = () => {} } = {}) {
  const how = TENANT_MAPS[kind]; const r = await fetchText(`https://${host}${how.map}`); if (!ok(r) || !whole(r.text)) return { answer: r }; let urls = locs(r.text);
  if (/<sitemapindex\b/.test(r.text)) { const parts = urls; urls = []; for (const u of parts) { if (new URL(u).hostname !== host) continue; await pause(); const p = await fetchText(u); if (!ok(p) || !whole(p.text)) return { answer: p }; urls.push(...locs(p.text)); } }
  const open = new Map(); const by = new Map();
  for (const url of urls) { let u; try { u = new URL(url); } catch { continue; } const g = u.hostname === host ? how.job.exec(u.pathname)?.groups : null; if (!g || open.has(g.id)) continue; open.set(g.id, { id: g.id, url, who: g.who }); by.set(g.who, (by.get(g.who) ?? 0) + 1); }
  if (!open.size) return { answer: r };
  const jobs = new Map(); const wanted = new Map(); const put = (j, x) => jobs.set(j.id, { id: j.id, url: j.url, department: null, posted: null, ...x });
  for (const j of open.values()) { const had = held.get(j.id) ?? (titled.get(j.id) ? { title: titled.get(j.id), places: [] } : null); if (had) put(j, had); else (wanted.get(j.who) ?? wanted.set(j.who, new Set()).get(j.who)).add(j.id); }
  // The employers whose page names the most unknown jobs for one request come first, so that a read cut by the clock has won the most.
  const worth = ids => Math.min(how.per, ids.size); let stopped = false; const named = (x, who) => { const name = x || showSlug(who); return { name, employer_id: employerSlug(name) }; };
  const ask = async path => { await pause(); const p = await fetchText(path); if (refused(p)) { stopped = true; count('tenant_map_refused'); } return p; };
  for (const [who, ids] of [...wanted].sort((a, b) => worth(b[1]) - worth(a[1]))) {
    for (let n = 1; ids.size && !stopped && !late(); n++) {
      const p = await ask(`https://${host}${how.page(who, n)}`); count('tenant_map_pages'); if (!ok(p)) break; const got = how.read(p.text); if (!got.jobs.length) break;
      for (const { name, ...x } of got.jobs) { const j = open.get(x.id); if (j && wanted.get(j.who)?.delete(x.id)) put(j, { ...x, ...named(name, who) }); }   // a parent's page shows its branches' jobs too (Pure Barre)
      if (!(n * how.per < got.total)) break;
    }
    if (stopped || late()) break;
  }
  for (const ids of wanted.values()) for (const id of ids) {
    if (stopped || late()) break; const j = open.get(id); const p = await ask(j.url); count('tenant_map_job_pages'); if (p.status === 404 || p.status === 410) { open.delete(id); ids.delete(id); count('tenant_map_job_gone'); continue; }
    const x = ok(p) ? jobOf(p.text) : null; if (!x?.title) continue; const { description, ...rest } = x; put(j, { ...rest, ...named(said(/"hiringOrganization":\{[^{}]*?"name":"((?:[^"\\]|\\.)*)"/.exec(p.text)?.[1].replace(/\\u0026/g, '&').replace(/\\"/g, '"')), j.who) }); ids.delete(id);
  }
  count('tenant_map_employers', by.size); return { jobs: [...jobs.values()], total: open.size, short: 0, owed: open.size - jobs.size };
}
export function readHireologyList(host, fetchText, opts) { return readTenantMap('hireology', host, fetchText, opts); }
export function readJobscoreList(host, fetchText, opts) { return readTenantMap('jobscore', host, fetchText, opts); }

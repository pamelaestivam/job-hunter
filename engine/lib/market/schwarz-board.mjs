/**
 * Lidl's career sites (2026-12-30): one program in every country, and every site answers its own search at /api/v1/search, 100 jobs to a page. Germany 14,689 jobs, the Netherlands 1,421, 21 sites together
 * about 18,000, none of them held: they were listed as SuccessFactors sites, whose file of jobs they do not have.
 *   general={"page":2,"resultsPerPage":100} -> { jobs: [{ requisitionId, title, company, location: { city, state, country }, onlineFrom, availableLanguages: [{ href }] }], meta: { totalCount } }
 */
import { countryName } from './open-boards.mjs';

export const SCHWARZ_PAGE = 100;
export const schwarzUrl = (host, page) => `https://${host}/api/v1/search?general=${encodeURIComponent(JSON.stringify({ page, resultsPerPage: SCHWARZ_PAGE }))}`;

/** -> { jobs, total, short } or an answer of fetchText that ended the read before the first page. */
export async function readSchwarzList(host, fetchText, { pause = async () => {}, late = () => false } = {}) {
  const jobs = new Map(); let total = null;
  for (let page = 1; total === null || (page - 1) * SCHWARZ_PAGE < total; page++) {
    if (page > 1) { if (late()) break; await pause(); } const r = await fetchText(schwarzUrl(host, page)); let d = null; try { d = JSON.parse(r.text); } catch { /* below */ }
    if (r.status !== 200 || !Array.isArray(d?.jobs) || !Number.isInteger(d.meta?.totalCount)) { if (page === 1) return { answer: r }; break; }
    total = d.meta.totalCount; const before = jobs.size;
    for (const j of d.jobs) {
      const id = String(j.requisitionId ?? ''), title = String(j.title ?? '').replace(/\s+/g, ' ').trim(); if (!/^\d+$/.test(id) || !title) continue; const l = j.location ?? {}; let path = null; try { path = new URL((j.availableLanguages ?? []).find(x => x?.href)?.href).pathname; } catch { /* no page of its own */ }
      const at = [l.city, l.state, l.country && countryName(l.country)].map(x => String(x ?? '').trim()).filter(Boolean).join(', ');   // the link names a sister site (jobs.kaufland.de); the page is on this one
      jobs.set(id, { id, title, url: `https://${host}${path ?? `/suche?query=${id}`}`, department: j.employmentArea || null, posted: /^\d{4}-\d\d-\d\d/.exec(j.onlineFrom ?? '')?.[0] ?? null, places: at ? [at] : [] });
    }
    if (jobs.size === before) break;
  }
  return { jobs: [...jobs.values()], total, short: Math.max(0, total - jobs.size) };
}

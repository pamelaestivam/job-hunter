/**
 * successfactors-file.mjs: an employer's whole list of open jobs on SAP SuccessFactors, from the one file its own career site publishes for job search engines (2026-12-29).
 *
 * SuccessFactors was not in the lake at all. SAP's own career hosts (career4.successfactors.com ...) say `Disallow: /` and are never read; each employer's site, on its own
 * domain, allows its files. MEASURED 2026-12-29: `https://<host>/sitemal.xml` holds one entry per open job with title, place, employer, link and full description, and the
 * same jobs as the site map on five employers of five (36, 262, 293, 9,898 and 13,358 jobs). The largest took 243 seconds and 134 MB, so it is read as it arrives.
 * The token is the host. The hosts come from public DNS (engine/experiments/career-hosts.mjs).
 *
 * The file counts as whole only when its last tag arrived: a cut download closes nothing. It says when a job's entry expires, not when it was posted, so no date is given.
 */
import { networkErrorText } from '../net-client.mjs';
import { decodeEntities, htmlToText } from '../html.mjs';
import { countryName, employerSlug } from './open-boards.mjs';

const own = s => Buffer.from(s, 'utf8').toString('utf8');   // a copy that does not keep the piece of the file it was cut from alive
const field = (x, n) => { const m = new RegExp(`<${n}>\\s*(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([\\s\\S]*?))\\s*</${n}>`).exec(x); return m ? own(m[1] ?? decodeEntities(m[2])).trim() || null : null; };

/** "Detroit, MI, US, 48201" -> "Detroit, MI, United States": the postcode goes, and the last two letters are always the country. */
export function placeOf(raw) {
  const p = String(raw ?? '').split(',').map(s => s.trim()).filter(Boolean); if (p.length > 1 && /\d/.test(p.at(-1))) p.pop();
  if (/^[A-Z]{2}$/.test(p.at(-1) ?? '')) p[p.length - 1] = countryName(p.at(-1)); return [...new Set(p)].join(', ');
}
/** The employer's own name in its address: jobs.netapp.com -> netapp, careers.acme.co.uk -> acme. */
export function employerOfHost(host) {
  const l = String(host).toLowerCase().split('.'); l.pop(); if (l.length > 2 && /^(co|com|org|net|ac|gov|gob|edu)$/.test(l.at(-1))) l.pop(); return employerSlug(l.at(-1));
}

export function parseSuccessFactorsJob(xml, wants = () => false) {
  const top = xml.replace(/<description>[\s\S]*?<\/description>/, ''); const id = field(top, 'g:id') ?? field(top, 'guid'), url = field(top, 'link'); if (!id || !url) return null;
  const raw = field(top, 'g:location'); let title = field(top, 'title') ?? ''; if (raw && title.endsWith(`(${raw})`)) title = title.slice(0, -raw.length - 2).trim();
  const body = wants(id) ? field(xml, 'description') : null;
  return { id, title, url, department: field(top, 'g:job_function'), posted: null, name: field(top, 'g:employer'), places: [placeOf(raw)].filter(Boolean), ...(body ? { description: htmlToText(decodeEntities(body)) } : {}) };
}

/** The whole file: { jobs, declared_total, partial? }. `open` hands the body over as it arrives (openTextStream of workable-file.mjs). */
export async function readSuccessFactorsFile(url, c, open, { wants = () => false } = {}) {
  const employer_id = employerOfHost(new URL(url).hostname); const r = await open(url); if (r.status !== 200 || r.robots === 'disallowed' || !r.chunks) return r;
  const jobs = new Map(); let buf = ''; let unread = 0; let failed = null; let head = ''; let ended = false; let feed = false;
  try {
    for await (const chunk of r.chunks) {
      if (head.length < 400) { head += chunk.slice(0, 400); feed = /<rss\b/.test(head); if (!feed && head.length >= 400) break; }
      buf += chunk; let from = 0;
      for (let k = buf.indexOf('</item>'); k >= 0; k = buf.indexOf('</item>', from)) { const x = buf.slice(from, k); from = k + 7; const i = x.indexOf('<item>'); const j = i < 0 ? null : parseSuccessFactorsJob(x.slice(i), wants); if (j) jobs.set(j.id, { ...j, employer_id }); else unread++; }
      if (from) buf = buf.slice(from);
    }
    ended = /<\/rss>\s*$/.test(buf);
  } catch (e) { failed = networkErrorText(e); }
  if (unread) c.successfactors_unread = (c.successfactors_unread || 0) + unread; if (failed) c.successfactors_cut = (c.successfactors_cut || 0) + 1;
  if (!jobs.size && !(feed && ended && !unread)) return { status: failed ? 0 : 200, data: null, error: failed ?? 'the answer is not a file of jobs', fail_evidence: { headers: {}, head: head.slice(0, 300) } };
  return { status: 200, data: { jobs: [...jobs.values()], declared_total: jobs.size, ...(ended && !unread ? {} : { partial: true }) } };
}

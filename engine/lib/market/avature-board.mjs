/**
 * avature-board.mjs: an employer's open jobs from its own career site, for sites built on Avature (2026-12-30).
 *
 * MEASURED that day on the 89 sites the DNS question found (engine/experiments/career-hosts.mjs): robots.txt allows the career section by name and closes only `*qtvc=`. The site map names the
 * site's pages and no job. The list, `https://<host>/<section>/SearchJobs/?jobRecordsPerPage=<n>&jobOffset=<k>`, is drawn on the server: 6 to 25 jobs a page (the site decides; asked for more it gives
 * its own number), with title, address and mostly the place. Which section holds the jobs differs (`careers`, `externaljobs`, `global`), so the list of hosts names it (career-site-hosts.mjs).
 * Some sites call a job a folder or a pipeline and write the two parameters so. The total is exact up to 999 and then "999+": such a list is read until a page brings nothing new.
 *
 * Left alone: sites that answer 202 with an empty page (IBM, CBRE, Jacobs, Ralph Lauren), which is a check that a person is there.
 */
import { decodeEntities } from '../html.mjs';
import { isPlaceName } from './eightfold-board.mjs';
import { dayOf } from './paradox-board.mjs';

const plain = h => decodeEntities(String(h ?? '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
/** The words inside the first element whose class names `cls`, however many spans it holds. */
function inside(html, cls) {
  const m = new RegExp(`<(span|div|p|td|li)\\b[^>]*class="[^"]*${cls}[^"]*"[^>]*>`, 'i').exec(html); if (!m) return null; const from = m.index + m[0].length; let depth = 1; const re = new RegExp(`<(/?)${m[1]}\\b[^>]*>`, 'gi'); re.lastIndex = from;
  for (let t; (t = re.exec(html));) { depth += t[1] ? -1 : 1; if (!depth) return plain(html.slice(from, t.index)).replace(/\s+,/g, ','); }
  return null;
}
const LINK = /<a\b[^>]*href="([^"]*\/(?:Job|Folder|Pipeline|Project)Detail[^"]*)"[^>]*>([\s\S]*?)<\/a>/g;
const MONTH = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
const posted = s => { const m = /(\d{1,2})[- ]([A-Za-z]{3})[a-z]*[- ,]+(\d{4})/.exec(s ?? ''); return m && MONTH[m[2].toLowerCase()] ? `${m[3]}-${MONTH[m[2].toLowerCase()]}-${m[1].padStart(2, '0')}` : dayOf(s); };

/**
 * Where a job is, from the small print under its title. Most sites mark it (`list-item-location`, `list-item-jobCountry`); the others write bare spans ("Deloitte US", "Atlanta, Georgia, United
 * States"), and of those the ones that are a town, a state or a country by the names the lake holds are the place. Nothing recognised = no place, never a guess.
 */
function placeOfRow(row, towns) {
  const marked = inside(row, 'item[^" ]*location'); if (marked) return marked.replace(/^(job )?locations?\s*:?\s*/i, '') || null;
  const leaves = [...row.matchAll(/<(span|li)\b([^>]*)>([^<]*)<\/\1>/g)].map(m => ({ cls: m[2], text: plain(m[3]).replace(/\.$/, '') })).filter(l => l.text);
  const parts = leaves.filter(l => /jobC(ity|ountry)|jobState/i.test(l.cls)); const by = parts.length ? parts : leaves.filter(l => !/posted|date/i.test(l.cls) && isPlaceName(l.text, towns));
  return [...new Set(by.map(l => l.text))].join(', ') || null;
}
const dateOfRow = row => posted(inside(row, 'posted') ?? [...row.matchAll(/<(span|li)\b[^>]*>([^<]*)<\/\1>/g)].map(m => plain(m[2])).find(x => /^(posted )?\d{1,2}-[A-Z][a-z]{2}-\d{4}\.?$/i.test(x)));

/** One list page -> { jobs, total (null = not said or "999+"), word ('job' | 'folder' | 'pipeline'), size }. */
export function listOfPage(html, host, towns = new Set()) {
  const s = String(html ?? ''); const jobs = new Map(); const links = [...s.matchAll(LINK)].map(m => ({ at: m.index, href: decodeEntities(m[1]), title: plain(m[2]) }));
  for (const [i, l] of links.entries()) {
    let u; try { u = new URL(l.href, `https://${host}/`); } catch { continue; } if (!(u.hostname === host || u.hostname.endsWith('.avature.net')) || !l.title) continue;   // Radiology Partners' own address links to radpartners.avature.net
    const id = u.searchParams.get('jobId') ?? u.searchParams.get('folderId') ?? u.searchParams.get('pipelineId') ?? /\/(\d+)\/?$/.exec(u.pathname)?.[1]; if (!id || !/^\d+$/.test(id) || jobs.has(id)) continue;
    const next = links.slice(i + 1).find(x => x.title && !x.href.includes(id))?.at ?? s.length; const end = s.indexOf('</article>', l.at); const row = s.slice(l.at, Math.min(next, end < 0 ? s.length : end));
    const place = placeOfRow(row, towns); jobs.set(id, { id, title: l.title, url: `${u.origin}${u.pathname}${u.searchParams.get('jobId') ? `?jobId=${id}` : ''}`, posted: dateOfRow(row), places: place ? [place] : [] });
  }
  const t = /\bof\s+([\d.,]+)(\+?)/.exec(plain(s.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ')).replace(/.*?(?=\d+\s*-\s*\d+\s+of\s+\d)/, '')); const p = /\b(job|folder|pipeline|project)RecordsPerPage=(\d+)/.exec(s);
  return { jobs: [...jobs.values()], total: t && !t[2] ? Number(t[1].replace(/[.,]/g, '')) : null, more: Boolean(t?.[2]), word: p?.[1] ?? 'job', size: p ? Number(p[2]) : jobs.size };
}

/** The place on a job's own page, where it stands as a label and its value ("City" "Key West"); null when the page names none. */
export function placeOfPage(html) {
  const f = new Map([...String(html ?? '').matchAll(/field__label[^>]*>([^<]*)<\/\w+>\s*<\w+[^>]*field__value[^>]*>([\s\S]*?)<\/\w+>/g)].map(m => [plain(m[1]).toLowerCase().replace(/[\s:]+$/, ''), plain(m[2])]).filter(([, v]) => v));
  const whole = ['location', 'locations', 'job location', 'primary location', 'work location'].map(k => f.get(k)).find(Boolean); if (whole) return whole.slice(0, 200);
  return [f.get('city'), f.get('state') ?? f.get('state/province') ?? f.get('province'), f.get('country')].filter(Boolean).join(', ') || null;
}

/**
 * Avature's shared guard says 406 "We could not process your request" when one address has asked too much. Run 52726238926 did not know the word: it went on for 92 requests after the first one,
 * and the last 13 sites of the part (Lenovo, Siemens, TQL, EA) got nothing else. It is a refusal, and it is handed on as one.
 */
const refused = r => [202, 403, 406, 429].includes(r.status);
/** One site: { jobs, declared_total, partial? }. `held`: id -> { places } of the rows the lake has with a place; a job without one has its own page opened, `pages` of them a read. */
export async function readAvatureBoard(url, host, c, fetchText, { towns = new Set(), held = new Map(), pages = 100, pause = async () => {}, late = () => false } = {}) {
  const bump = (k, n = 1) => { c[k] = (c[k] || 0) + n; }; const ok = r => r.status === 200 && r.robots !== 'disallowed' && typeof r.text === 'string';
  const first = await fetchText(url); if (first.status === 406) { bump('avature_refused'); return { ...first, status: 429, data: null }; } if (!ok(first)) return first; const a = listOfPage(first.text, host, towns);
  if (!a.jobs.length && a.total !== 0) return { status: 200, data: null, error: 'the page lists no job and does not say that there is none' };   // Healthfirst lists its talent pools on another host: that is not an empty board
  const found = new Map(a.jobs.map(j => [j.id, j])); let whole = a.total !== null ? found.size >= a.total : !a.more && a.jobs.length < a.size; let idle = 0, left = pages;
  for (let at = a.jobs.length; at && !whole;) {
    if (late()) { bump('avature_cut'); break; }
    await pause(); bump('avature_pages'); const r = await fetchText(`${url}?${a.word}RecordsPerPage=${a.size || a.jobs.length}&${a.word}Offset=${at}`); if (!ok(r)) { bump('avature_page_failed'); if (refused(r)) { left = 0; bump('avature_refused'); } break; }
    const p = listOfPage(r.text, host, towns); const before = found.size; for (const j of p.jobs) if (!found.has(j.id)) found.set(j.id, j);
    if (found.size === before) { if (++idle > 1) { whole = a.total === null || found.size >= a.total; break; } } else idle = 0;   // the end answers an empty page, or its last page again; one empty page is asked a second time before it is believed (paradox-board.mjs)
    at += p.jobs.length; if (a.total !== null && found.size >= a.total) whole = true;
  }
  if (!whole && a.total !== null) bump('avature_short', Math.max(0, a.total - found.size));
  for (const j of found.values()) {
    if (j.places.length) continue; if (held.get(j.id)?.places?.length) { j.places = held.get(j.id).places; continue; }
    if (left <= 0 || late()) { bump('avature_pages_owed'); continue; } left--; await pause(); bump('avature_job_pages'); const r = await fetchText(j.url);
    if (refused(r)) { left = 0; bump('avature_refused'); continue; } const at = ok(r) ? placeOfPage(r.text) : null; if (at) j.places = [at]; else bump('avature_page_no_place');
  }
  return { status: 200, data: { host, jobs: [...found.values()].map(j => ({ number: j.id, seq: j.id, row_id: j.id, title: j.title, page: j.url, url: null, department: null, posted: j.posted, places: j.places })), declared_total: a.total ?? found.size, ...(whole ? {} : { partial: true }) } };
}

/**
 * nas-board.mjs: an employer's open jobs from its own career site, for sites built by NAS Recruitment (its product is called Activate) (2026-12-30).
 *
 * MEASURED that day on the ten restaurant brands of Darden, none of whose jobs the lake held: Olive Garden 7,804, LongHorn 3,999, Cheddar's 1,348, Chuy's 869, Yard House 774, The Capital Grille 675,
 * Ruth's Chris 372, Eddie V's 264, Seasons 52 250, Bahama Breeze 20; and on United Rentals 1,187 and Huntington 716. robots.txt closes nothing. `https://<host>/search/searchresultslist?page=<n>` is what the site itself asks for its list: twelve jobs a page
 * with title and town, "Showing 1-12 of 7804", and it answers to the last page. (The page a visitor opens shows only the jobs near the visitor: 8 of 7,804.)
 *
 * `https://<host>/jobs-site.xml` names every job, exactly as many as the list counts (six sites of six). So a job the lake already holds from this site is confirmed by that file, and only
 * the new ones are asked for: by their own page when they are few, by the list when they are many. A read is whole when every job of the file is held or was seen.
 */
import { decodeEntities } from '../html.mjs';
import { NAS_SITES } from './career-site-hosts.mjs';
import { jobOfPage } from './happydance-board.mjs';
import { showSlug } from './site-map-boards.mjs';

const plain = h => decodeEntities(String(h ?? '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const ADDRESS = /\/search\/jobdetails\/([^/?#"]+)\/([0-9a-f]{8}-[0-9a-f-]{27})/;
/** "Santa Clarita, Ca" -> "Santa Clarita, CA". */
const town = s => plain(s).replace(/, ([A-Z][a-z])$/, (_, x) => `, ${x.toUpperCase()}`);

/** One answer of the list -> { jobs, total }, or null when it is not one. An employer without a job says `hasResults: false` and gives no count. */
export function nasPage(text, host) {
  let d; try { d = JSON.parse(text); } catch { return null; } if (!d || typeof d.jobsHtml !== 'string' || typeof d.hasResults !== 'boolean') return null;
  const jobs = []; for (const li of d.jobsHtml.split(/(?=<li\b[^>]*class="job-item")/)) {
    const m = ADDRESS.exec(li); const title = plain(/<h3[^>]*>([\s\S]*?)<\/h3>/.exec(li)?.[1]); if (!m || !title) continue;
    const said = Object.fromEntries([...li.matchAll(/<dt>([\s\S]*?)<\/dt>\s*<dd>([\s\S]*?)<\/dd>/g)].map(x => [plain(x[1]).toLowerCase(), x[2]])); const at = Object.keys(said).find(k => /^city\b/.test(k)) ?? (said.location ? 'location' : null); const places = at ? [...new Set((said[at].match(/<span[^>]*>[\s\S]*?<\/span>/g) ?? [said[at]]).map(town).filter(Boolean))] : [];
    jobs.push({ id: m[2], title, department: null, posted: null, name: NAS_SITES[host] ?? null, url: `https://${host}/search/jobdetails/${m[1]}/${m[2]}`, places });
  }
  const n = /of\s+([\d,]+)/.exec(plain(/class="pagination-info"[^>]*>([\s\S]*?)<\/div>/.exec(d.paginationHtml ?? '')?.[1]))?.[1];
  return { jobs, total: d.hasResults ? (n ? Number(n.replace(/,/g, '')) : null) : 0 };
}

/** One site -> { jobs, declared_total, partial? }. `held`: id -> { title, places, posted } of the rows the lake has under this site. */
export async function readNasBoard(url, host, c, fetchText, { held = new Map(), pause = async () => {}, late = () => false } = {}) {
  const bump = (k, n = 1) => { if (n) c[k] = (c[k] || 0) + n; }; const ok = r => r.status === 200 && r.robots !== 'disallowed' && typeof r.text === 'string';
  const first = await fetchText(url); if (!ok(first)) return first; const a = nasPage(first.text, host); if (!a || a.total === null || (a.total && !a.jobs.length)) return { status: 200, data: null, error: 'the answer is no list of this system' };
  if (!a.total) return { status: 200, data: { jobs: [], declared_total: 0 } };
  const found = new Map(a.jobs.map(j => [j.id, j])); const pages = Math.ceil(a.total / a.jobs.length);
  let map = null; await pause(); const file = await fetchText(`https://${host}/jobs-site.xml`);
  if (ok(file) && /<\/urlset>\s*$/.test(file.text)) map = new Map([...file.text.matchAll(/<loc>\s*([^<]*?)\s*<\/loc>/g)].map(m => [ADDRESS.exec(m[1])?.[2], decodeEntities(m[1])]).filter(([id]) => id));
  if (!map || map.size < a.total / 2) { map = null; bump('nas_map_unread'); }   // such a file confirms nothing
  const owed = () => (map ? [...map.keys()].filter(id => !found.has(id) && !held.has(id)) : []); const done = () => (map ? !owed().length : found.size >= a.total); let open = true;
  const own = async ids => {
    for (const id of ids) {
      if (!open || late()) return; await pause(); bump('nas_job_pages'); const r = await fetchText(map.get(id)); if (r.status === 404 || r.status === 410) { map.delete(id); continue; }   // gone since the file was written
      if ([403, 429].includes(r.status) || r.robots === 'disallowed') { open = false; return; } const j = ok(r) ? jobOfPage(r.text) : null;
      if (j) found.set(id, { id, title: j.title ?? showSlug(map.get(id).split('/').at(-2)), department: null, posted: /^\d\d\/\d\d\/\d{4}$/.test(j.posted ?? '') ? j.posted.replace(/^(..)\/(..)\/(....)$/, '$3-$1-$2') : j.posted, name: NAS_SITES[host] ?? null, url: map.get(id), places: j.places });
    }
  };
  if (!map || owed().length >= pages) {
    const ask = async p => { await pause(); bump('nas_pages'); const r = await fetchText(`${url}?page=${p}`); if ([403, 429].includes(r.status) || r.robots === 'disallowed') open = false; const q = ok(r) ? nasPage(r.text, host) : null; if (!q?.jobs.length) { bump('nas_page_failed'); return false; } for (const j of q.jobs) if (!found.has(j.id)) found.set(j.id, j); return true; };
    const again = []; let bad = 0;
    for (let p = 2; open && p <= pages && !done(); p++) { if (late()) { bump('nas_cut'); open = false; break; } if (await ask(p)) bad = 0; else { again.push(p); if (++bad === 3) break; } }
    for (const p of again) { if (!open || late() || done()) break; await ask(p); }
  }
  if (map) await own(owed());   // the list moves while it is read: what it did not show is asked for by name
  const jobs = [...found.values()]; const known = map ? [...map.keys()].filter(id => !found.has(id) && held.has(id)) : []; bump('nas_by_map', known.length);
  for (const id of known) { const h = held.get(id); jobs.push({ id, title: h.title, department: null, posted: h.posted, name: NAS_SITES[host] ?? null, url: map.get(id), places: h.places }); }
  const short = map ? owed().length : Math.max(0, a.total - found.size); bump('nas_short', short);
  return { status: 200, data: { jobs, declared_total: jobs.length + short, ...(short ? { partial: true } : {}) } };
}

/**
 * pageup-board.mjs: PageUp employers in the job-market database (2026-12-30). The list and its limits: lib/pageup-feed.mjs.
 *
 * Two kinds of board. `873~cw~en-us` is a customer's site on the vendor's host: 165 customers named by the public URL index of Common Crawl (six crawls of 2026), one request each. `jobs.shu.edu` is an employer's own
 * host: its site map first (site-map-boards.mjs), and where the map is empty its list, in the old layout (one request) or the new one (`/jobs/search?page=N`, 30 to a page, the site map's own addresses).
 *
 * All customers stand on one host, so one bot check ends the reading of all of them for the run (`pageup_refused`). MEASURED on the first public run (52853351079, 2026-12-30): four runners with four
 * readers each were refused after 10 to 22 requests. The host is therefore asked by one runner, once every PAGEUP_SHARED_GAP_MS; a customer whose turn did not come is not counted as tried, so it is first in
 * line the next day, and all of them are read about every second day.
 *
 * THE SAME GUARD STANDS BEFORE THE LIST PAGE OF AN EMPLOYER'S OWN ADDRESS (2027-01-02, run 53189840619): 110 requests to employers' own hosts in three minutes, 82 site maps all answered, and after the seventh list
 * page every list page, on 17 different employers' hosts, answered with the check; the shared host then refused its first request, so 176 customers, California State University's 2,639 jobs among them, were not asked.
 * So the shared lists come first, a list page takes a turn wherever it stands, and a list page met by the check ends the lists, not the site maps.
 */
import { decodeEntities } from '../html.mjs';
import { isBotCheck, listUrlOf, PAGE, rowsOfPageUp } from '../pageup-feed.mjs';
import { employerOfHost, employerSlug } from './open-boards.mjs';
import { parsePageUpMap } from './site-map-boards.mjs';

export const PAGEUP_SHARED_GAP_MS = 70000;
export const onVendorHost = token => /^\d+~/.test(token);
/** The list that holds the jobs of a whole university system is asked before any other, every time. */
const FIRST = new Set(['873~cw~en-us']);
/** Own addresses whose jobs a customer's list on the shared host holds too: asked last, so they never take the turn of an employer nothing else shows. */
const HELD_BY_A_LIST = /(?:^|\.)(?:csu\w+|calpoly|cpp|sdsu|sjsu|sfsu|humboldt|calstatela|fresnostate|uoregon|udel|umassp|umassd|massachusetts|vt|rollins|mtsu|indwes|lctcs)\.edu$|^careers\.myer\.com\.au$/;
/** The order of a run: the shared host's lists, the employers a site map answers, those whose list page needs a turn, and last those a shared list holds anyway. Each part keeps its own order. */
export const listsFirst = boards => { const rank = b => (FIRST.has(b.token) ? 0 : onVendorHost(b.token) ? 1 : HELD_BY_A_LIST.test(b.token) ? 4 : b.recheck ? 3 : 2); return [0, 1, 2, 3, 4].flatMap(n => boards.filter(b => rank(b) === n)); };
/** The time the shared lists leave at the end of a run for the employers' own addresses. */
export const ownAddressTime = budget => Math.min(30 * 60000, budget / 4);
/** Turns for the guarded list pages: each waits its gap after the one before it, whoever asks. False when the time (less `keep`) is up or the guard has refused: the page was not asked. */
export function vendorTurns(c, { now, sleep, deadlineAt }) {
  let next = -Infinity; return async (keep = 0) => { const at = Math.max(now(), next); if (c.pageup_refused || at > deadlineAt - keep) return false; next = at + PAGEUP_SHARED_GAP_MS; await sleep(Math.max(0, at - now())); return !c.pageup_refused; };
}

/** Names no page title says well. A customer not named here is called what its list's title says. */
const NAMES = { '470~pa': 'Just Group', '470~prs': 'Just Group', '470~smiggle': 'Smiggle (Just Group)', '532~caw': 'SA Health', '726~cw': 'University of Oregon', '759~cw': 'Tasmanian Government', '218~cw': 'PageUp test site (not an employer)', '1045~cw': 'State of Arizona', '1049~cw': 'Louisiana Community and Technical College System', '1054~cw': 'Stanford University', '1072~in': 'Whiddon', '1125~cw': 'Commonwealth of Virginia', '434~caw': 'CPB Contractors', '777~cw': 'Rollins College', '822~amherst': 'University of Massachusetts Amherst', '822~lowell': 'University of Massachusetts Lowell',
  '822~cw': 'University of Massachusetts', '858~cw': 'University of Delaware', '858~studentjobs': 'University of Delaware', '968~cw': 'Virginia Tech', 
  '1047~cw': 'Middle Tennessee State University', '1053~cw': 'Indiana Wesleyan University', '438~caw': 'Myer' };

/** Where a customer's jobs are when its list names a district, or nothing. */
const HOME = { '759~cw': 'Tasmania, Australia', '532~caw': 'South Australia, Australia', '438~caw': 'Australia', '470~pa': 'Australia', '470~prs': 'Australia', '470~smiggle': 'Australia', '822~lowell': 'Lowell, Massachusetts, United States', '822~amherst': 'Amherst, Massachusetts, United States' };
const placeIn = (token, place) => { const k = token.split('~').slice(0, 2).join('~'); if (place && /,/.test(place)) return place; if (!HOME[k]) return place; return place && /^[^,]+, Australia$|^Australia$/.test(HOME[k]) ? `${place}, ${HOME[k]}` : HOME[k]; };

/** California State University hires for all its campuses in one list; the place of a job is the campus. Beginning of the place -> the university and its town. */
const CSU = [['San Jos', 'San José State University', 'San Jose'], ['Cal Poly - Solano', 'California Polytechnic State University', 'Vallejo'], ['Cal Poly', 'California Polytechnic State University', 'San Luis Obispo'], ['San Diego', 'San Diego State University', 'San Diego'], ['Fresno', 'California State University, Fresno', 'Fresno'],
  ['San Marcos', 'California State University San Marcos', 'San Marcos'], ['Fullerton', 'California State University, Fullerton', 'Fullerton'], ['Sacramento', 'California State University, Sacramento', 'Sacramento'], ['Northridge', 'California State University, Northridge', 'Northridge'],
  ['Los Angeles', 'California State University, Los Angeles', 'Los Angeles'], ['San Bernardino', 'California State University, San Bernardino', 'San Bernardino'], ['Stanislaus - Stockton', 'California State University, Stanislaus', 'Stockton'], ['Stanislaus', 'California State University, Stanislaus', 'Turlock'],
  ['Humboldt', 'California State Polytechnic University, Humboldt', 'Arcata'], ['East Bay', 'California State University, East Bay', 'Hayward'], ['Pomona', 'California State Polytechnic University, Pomona', 'Pomona'], ['Chico', 'California State University, Chico', 'Chico'],
  ['Dominguez Hills', 'California State University, Dominguez Hills', 'Carson'], ['Monterey Bay', 'California State University, Monterey Bay', 'Seaside'], ['Bakersfield', 'California State University, Bakersfield', 'Bakersfield'], ['Long Beach', 'California State University, Long Beach', 'Long Beach'],
  ['San Francisco', 'San Francisco State University', 'San Francisco'], ['Sonoma', 'Sonoma State University', 'Rohnert Park'], ['Channel Islands', 'California State University Channel Islands', 'Camarillo'], ["Chancellor's Office - Sacramento", 'California State University', 'Sacramento'],
  ["Chancellor's Office - Washington", 'California State University', 'Washington, District of Columbia'], ["Chancellor's Office", 'California State University', 'Long Beach']].sort((a, b) => b[0].length - a[0].length);
export function campusOf(place) {
  const m = CSU.find(([k]) => String(place ?? '').startsWith(k)); if (!m) return { name: 'California State University', place: place ? `${place}, California, United States` : null };
  return { name: m[1], place: /,/.test(m[2]) ? `${m[2]}, United States` : `${m[2]}, California, United States` };
}

const GENERIC = /^(?:(?:current|recent|latest|all|our|job|career|employment|external|open|internal)?\s*(?:job\s+)?(?:opportunit(?:y|ies)|openings?|vacancies|jobs?|postings?|careers?|positions?|employment|listings?|search|results?|home|index|template|site|page|website)|page\s?up|search (?:results|page|jobs)|human resources.*|work (?:with|for) us|join us|welcome)$/i;
/** "Current Opportunities - Virginia Tech" is Virginia Tech; a title that names nobody is null. */
export function nameOfTitle(html) {
  const title = decodeEntities(/<title>([\s\S]*?)<\/title>/.exec(html ?? '')?.[1] ?? '').replace(/\s+/g, ' ').trim();
  const said = title.split(/\s+[|–:]\s+|\s+-\s+|\s*\|\s*/).map(p => p.trim()).filter(p => p && !GENERIC.test(p)).map(p => p.replace(/^(?:careers?|jobs?|work(?:ing)?|employment|(?:current |job )?(?:opportunities|vacancies|openings))\s+(?:at|with|for|in)\s+(?:the\s+)?/i, '').replace(/\s+(?:careers?|jobs?|vacancies|employment(?: site)?|(?:job |career )?opportunities|recruitment|(?:hr )?website)$/i, '').trim());
  return said.find(p => p.length > 1 && !GENERIC.test(p)) ?? null;
}

const jobRow = (x, name, places) => ({ id: x.id, title: x.title, department: x.department, posted: x.posted, name, employer_id: employerSlug(name), url: x.url, places });

/** One board. `towns` is only for the addresses of the new layout. A list that says "More Jobs" to the end is a window and closes nothing. */
export async function readPageUpBoard(token, c, fetchText, towns, { pause = async () => {}, turn = pause, late = () => false, mapUrl = null } = {}) {
  const bump = (k, n = 1) => { c[k] = (c[k] || 0) + n; }; const shared = onVendorHost(token);
  const refused = (r, list = true) => { bump('pageup_bot_checks'); if (list) c.pageup_refused = 1; return { ...r, data: null, error: 'a bot check, which nothing here answers', ...(list ? { keeps_turn: true } : {}) }; };
  if (shared && c.pageup_refused) return { status: 202, data: null, error: 'the host refused earlier in this run', keeps_turn: true };
  if (!shared) {
    const r = await fetchText(mapUrl); if (isBotCheck(r)) return refused(r, false); if (r.status === 429 || r.status === 403 || r.robots === 'disallowed') return r;
    const d = r.status === 200 && typeof r.text === 'string' ? parsePageUpMap(r.text.replace(/^\uFEFF/, ''), token, towns) : null;
    if (d) { bump('site_map_jobs', d.jobs.length); bump('site_map_place_unread', d.unplaced); return { status: 200, data: { jobs: d.jobs, declared_total: d.declared_total } }; }
    if (!r.status) return r;   // no such host
    if (await turn() === false) { bump('pageup_lists_next_run'); return { status: 202, data: null, error: 'its list page waits for a turn in the next run', keeps_turn: true }; }
  }
  const jobs = new Map(); let name = null, whole = false, last = null;
  for (let page = 1; page <= 20; page++) {
    if (page > 1 && (late() || await turn() === false)) break;
    const url = listUrlOf(token, page); const r = last = await fetchText(url); if (isBotCheck(r)) { if (jobs.size) { refused(r); break; } return refused(r); } if (r.status !== 200 || r.robots === 'disallowed' || typeof r.text !== 'string') { if (page === 1) return r; break; }
    if (page === 1 && !shared && !/class="job-link"/.test(r.text)) return readNewLayout(token, r.text, bump, fetchText, towns, { pause, late, refused });
    const got = rowsOfPageUp(r.text, url); if (!got) break; name ??= shared ? NAMES[token.split('~').slice(0, 2).join('~')] ?? nameOfTitle(r.text) ?? `Unnamed employer (PageUp ${token.split('~')[0]})` : null;
    const before = jobs.size; for (const x of got.rows) jobs.set(x.id, x); if (!got.more) { whole = true; break; } if (jobs.size === before) break;
  }
  if (!jobs.size) return { status: 200, data: null, error: 'the answer is not a PageUp list of jobs', fail_evidence: { headers: {}, head: String(last?.text ?? '').slice(0, 300) } };
  bump('pageup_lists'); bump('pageup_list_jobs', jobs.size); if (!whole) bump('pageup_windows'); const employer_id = shared ? null : employerOfHost(token); const csu = /^873~cw~/.test(token);
  return { status: 200, data: { declared_total: jobs.size, ...(whole ? {} : { partial: true }), jobs: [...jobs.values()].map(x => { if (csu) { const k = campusOf(x.place); return jobRow(x, k.name, k.place ? [k.place] : []); } if (shared) { const at = placeIn(token, x.place); return jobRow(x, name, at ? [at] : []); } return { ...jobRow(x, 'x', x.place ? [x.place] : []), name: null, employer_id }; }) } };
}

const pagesOf = html => Math.max(1, ...[...String(html).matchAll(/\/jobs\/search\?[^"]*?page=(\d+)/g)].map(m => Number(m[1])));
const addresses = (html, host) => [...String(html).matchAll(/href="(?:https:\/\/[^"/]+)?(\/jobs\/(?!search")[^"/?#]+-[^"/?#]+)"/g)].map(m => `https://${host}${m[1]}`);
/** The new layout: 30 jobs to a page, each under the address its site map would have given. */
async function readNewLayout(host, first, bump, fetchText, towns, { pause, late, refused }) {
  const found = new Set(addresses(first, host)); if (!found.size) return { status: 200, data: null, error: 'neither the site map nor the list names a job', fail_evidence: { headers: {}, head: first.slice(0, 300) } };
  const urls = new Set(); let last = 1, whole = false;
  for (let page = 1; page <= Math.min(last, 80); page++) {
    if (late()) break; await pause(); const r = await fetchText(`https://${host}/jobs/search?page=${page}`); if (isBotCheck(r)) { refused(r, false); break; } if (r.status !== 200 || r.robots === 'disallowed') break;
    const l = addresses(r.text, host); const before = urls.size; for (const u of l) urls.add(u); last = Math.max(last, pagesOf(r.text)); if (urls.size === before) break; whole = page === last;
  }
  for (const u of found) urls.add(u);
  const d = parsePageUpMap(`<urlset>${[...urls].map(u => `<url><loc>${u}</loc></url>`).join('')}</urlset>`, host, towns); bump('pageup_lists'); bump('pageup_list_jobs', d.jobs.length); if (!whole) bump('pageup_windows');
  return { status: 200, data: { jobs: d.jobs, declared_total: d.jobs.length, ...(whole ? {} : { partial: true }) } };
}

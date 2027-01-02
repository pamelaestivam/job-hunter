/**
 * applitrack-board.mjs: Frontline Recruiting, also called AppliTrack (2027-01-01): about 2,500 school districts, colleges and park districts in the United States, at www.applitrack.com/<district>/onlineapp/.
 *
 * One answer holds a district's whole list and says how many jobs it has ("<b>26</b> openings"); 11 districts of 11 held exactly the number they stated. The answer is a script that writes the page, so its
 * quotes are escaped and one job can run over two writes. robots.txt closes only the districts' own admin pages.
 *
 * The list names the school, never the town. The state is in the link every list ends with (k12jobspot.com/wisconsin-teaching-jobs) and the town in the postal address of the district's front page,
 * which is asked once: `town` is what the lake already knows, null when it holds jobs without one (asked again one day in seven), undefined when it holds none.
 * A consortium hires for several districts, and each job names its own: there the office's town says nothing about the job, so only the state is kept.
 *
 * Consortiums since 2027-01-02: the apply button names the district's own board ('byronmn', 119), and two districts often use one number for two different jobs (92 numbers of Minnesota's 1,234 lost a job each).
 * So such a job is filed as district-number with the district's own page and town, and is left out where the district's own board was read in the last three days and holds it: 2,531 of 2,660 on three of them.
 * The same job shown twice (Alaska, 317) is one job, and no reason to call the list short.
 */
import { decodeEntities, htmlToText } from '../html.mjs';
import { nameTurn } from './name-in-text.mjs';
import { employerSlug } from './open-boards.mjs';

export const applitrackListUrl = t => `https://www.applitrack.com/${t}/onlineapp/jobpostings/Output.asp?all=1`;
const frontUrl = t => `https://www.applitrack.com/${t}/onlineapp/default.aspx`;
// The server writes the western character set without saying so: a dash or an apostrophe typed from a word processor arrives unreadable.
const legible = s => s.replace(/\s\uFFFD\s/g, ' - ').replace(/(\p{L})\uFFFD(\p{L})/gu, "$1'$2").replace(/\uFFFD/g, '');
const line = s => legible(decodeEntities(String(s ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;?/g, ' ')).replace(/\s+/g, ' ')).trim() || null;
const day = s => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s ?? ''); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const capital = s => s.replace(/(^|[\s-])([a-z])/g, (m, a, b) => a + b.toUpperCase());

/** The list: { jobs, stated, state } or null when the answer is not a district's list. */
export function readApplitrackList(text, token) {
  const s = String(text ?? '').replace(/'\);\s*document\.write\('/g, '').replace(/\\(['"\\/])/g, '$1'); const stated = /<b>([\d,]+)<\/b>\s*opening/.exec(s)?.[1] ?? (/Openings as of/.test(s) && /class="normal"[^>]*>&nbsp;\(no results\)</.test(s) ? '0' : undefined);   // a district without a job says so in words (92 of them, run 53192237160)
  if (stated === undefined || (stated !== '0' && !/AppliTrackListContent/.test(s))) return null;
  const state = /k12jobspot\.com\/([a-z -]+?)-teaching-jobs/i.exec(s.replace(/%20/g, ' '))?.[1]; const jobs = [];
  for (const x of s.split(/<ul class='postingsList' id='p/).slice(1)) {
    const top = x.split(/id='DescriptionText/)[0]; const said = w => line(new RegExp(`class=["']label["']\\s*>\\s*${w}:?\\s*</span>\\s*<br/?>([\\s\\S]*?)</span>`, 'i').exec(top)?.[1]);
    const title = line(/id='wrapword'[^>]*>([\s\S]*?)<\/td>/.exec(top)?.[1]); const id = /JobID:\s*([A-Za-z0-9-]+)/.exec(top)?.[1]; if (!id) continue;
    const away = /applyForOutsideDistrict\('([A-Za-z0-9_-]+)'\s*,\s*'([A-Za-z0-9-]+)'/.exec(top); const at = away && away[2] === id && away[1].toLowerCase() !== token.toLowerCase() ? away[1].toLowerCase() : null;
    jobs.push({ id: at ? `${at}-${id}` : id, number: id, at, title, type: said('Position Type')?.replace(/\s*\/$/, '') || null, posted: day(said('Date Posted')), school: said('Location'), district: said('District'), who: line(/employment opportunity I found at ([\s\S]*?)\. The position is/.exec(x)?.[1]), words: () => { const h = /id='DescriptionText[^>]*>([\s\S]*?)<img src='[^']*clear\.gif/.exec(x)?.[1]; return h ? legible(htmlToText(h) ?? '').trim() || null : null; },
      url: `${frontUrl(at ?? token)}?AppliTrackJobId=${id}&AppliTrackLayoutMode=detail&AppliTrackViewPosting=1` });
  }
  return { jobs, stated: Number(stated.replace(/,/g, '')), state: state ? capital(state.trim().toLowerCase()) : null };
}
/** The town of the district's office, from its front page: "Craig, CO". */
export const applitrackTown = text => { const m = /<li>\s*([A-Za-z][^<,]{1,60}?)\s*,\s*([A-Z]{2})\.?\s+\d{5}/.exec(String(text ?? '').split(/id="contactInfo"/)[1] ?? ''); return m ? `${line(m[1])}, ${m[2]}` : null; };
/** What the lake already calls a district's town. undefined: it holds no job of this board; null: it holds some, none with a town. */
export const lakeTown = (lake, board) => { const q = lake?.prepare("SELECT location_raw l FROM postings WHERE board = ? ORDER BY (location_raw GLOB '*, [A-Z][A-Z], United States') DESC LIMIT 1").get(board); return q ? /^(.+, [A-Z]{2}), United States$/.exec(q.l ?? '')?.[1] ?? null : undefined; };

/** What the lake says of a district a consortium names: does its own board hold this job, listed in the last three days, and where is it. */
export const lakeDistricts = (lake, now) => {
  const q = lake?.prepare('SELECT 1 x FROM postings WHERE key = ? AND closed_at IS NULL AND last_seen > ?'); const known = lake?.prepare('SELECT 1 x FROM boards WHERE board = ?'); const since = new Date(now - 3 * 864e5).toISOString(); const towns = new Map();
  return { holds: (at, id) => Boolean(q?.get(`applitrack:${at}:${id}`, since)), known: at => Boolean(known?.get(`applitrack:${at}`)), town: at => { if (!towns.has(at)) towns.set(at, lakeTown(lake, `applitrack:${at}`) ?? null); return towns.get(at); } };
};

/** The whole board. A list that hands over fewer jobs than the number it states is a window, never the whole board. */
export async function readApplitrackBoard(token, c, fetchText, { town, districts = null, wants = () => false, pause = async () => {}, late = () => false, today } = {}) {
  const r = await fetchText(applitrackListUrl(token)); if (r.status !== 200 || r.robots === 'disallowed' || typeof r.text !== 'string') return r;
  const l = readApplitrackList(r.text, token); if (!l) return { status: 200, data: null, error: 'the answer is not the list of jobs', fail_evidence: { headers: {}, head: r.text.slice(0, 300) } };
  let at = town ?? null;
  if (!at && l.jobs.length && !late() && (town === undefined || nameTurn(token, today))) { await pause(); const f = await fetchText(frontUrl(token)); at = f.status === 200 && f.robots !== 'disallowed' ? applitrackTown(f.text) : null; c.applitrack_towns_asked = (c.applitrack_towns_asked || 0) + 1; if (at) c.applitrack_towns_found = (c.applitrack_towns_found || 0) + 1; }
  const many = new Set(l.jobs.map(j => j.district).filter(Boolean)).size > 1;
  const ids = new Set(); let twice = 0, there = 0; const count = (k, n) => { if (n) c[k] = (c[k] || 0) + n; };
  const own = l.jobs.filter(j => { if (ids.has(j.id)) { twice++; return false; } ids.add(j.id); if (j.at && districts && !districts.known(j.at)) { const s = (c.applitrack_new_districts ??= []); if (s.length < 200 && !s.includes(j.at)) s.push(j.at); } if (j.at && districts?.holds(j.at, j.number)) { there++; return false; } return true; });
  count('applitrack_shown_twice', twice); count('applitrack_on_own_board', there);
  const jobs = own.map(j => { const name = (many ? j.district : null) ?? j.who; return { id: j.id, title: j.title, department: [j.type, j.school].filter(Boolean).join(', ') || null, url: j.url, posted: j.posted, name, employer_id: employerSlug(name) ?? token, places: [j.at && districts?.town(j.at) ? `${districts.town(j.at)}, United States` : at && !j.at && !(many && j.district) ? `${at}, United States` : l.state ? `${l.state}, United States` : 'United States'], ...(wants(String(j.id)) ? { description: j.words() } : {}) }; });
  return { status: 200, data: { jobs, declared_total: Math.max(jobs.length, l.stated - twice - there), ...(l.jobs.length < l.stated ? { partial: true } : {}) } };
}

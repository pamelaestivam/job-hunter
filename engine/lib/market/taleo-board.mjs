/**
 * taleo-board.mjs: an employer's open jobs from its own Oracle Taleo career site (2026-12-30).
 *
 * MEASURED that day: Ross Stores 4,711 jobs, HDR 2,109, Hyatt 638, Textron 522, D.R. Horton 506, Starbucks offices 378; the host has no robots.txt (404) and answers without an account. The career
 * page gives its portal number, and the list it draws is asked of the same host in pages of 25 with the total. An employer has one or more career sections (offices, shops, students); a
 * job may stand in several, so the board is the EMPLOYER (`taleo:<employer>`) and its job number is kept once. The sections come from the public address index of Common Crawl (taleo-sites.mjs).
 *
 * THE OLDER PAGE (2027-01-01). 140 employers answered with a page without a portal number and were written off for two days as "needs a signed session". It does not: the page carries its own form, its total and
 * the names of its columns, and the same form sent back gives any page of the list, 100 jobs at a time, without an account or a cookie. Encompass Health: 1,864 of 1,864 jobs in 20 requests.
 *
 * A section that is closed, unknown or sent on to another site is counted and says nothing more. A section behind a check that a person is there is not read and not worked around: the board is then a window, and a window closes nothing.
 */
import { decodeEntities } from '../html.mjs';
import { countryName, employerSlug } from './open-boards.mjs';
import { TALEO_NAMES, TALEO_SITES } from './taleo-sites.mjs';

export const TALEO_PAGES = 1000;
/** The total also counts jobs the page does not show: 46 of 47, 86 of 109 (Textron), 186 of 231 (Zions). WALKED page by page 2026-12-30, 11 lists of 4 employers: every page answered and no job came twice, so what is
 * shown is the list. New South Wales shows 5 of 99; so little is a window. */
export const TALEO_SHOWN = 0.5;
/** Some lists name no place, and their place filter does. More towns than this are not asked one by one. */
export const TALEO_TOWNS = 150;
const words = s => String(s ?? '').replace(/\s+/g, ' ').trim();
// Without the two time zone headers the list answers HTTP 500.
const ask = (pageNo, place = null) => ({ method: 'POST', headers: { tz: 'GMT-08:00', tzname: 'America/Los_Angeles' }, body: { multilineEnabled: false, sortingSelection: { sortBySelectionParam: '3', ascendingSortingOrder: 'false' }, fieldData: { fields: { KEYWORD: '', LOCATION: '', ORGANIZATION: '', JOB_NUMBER: '' }, valid: true },
  filterSelectionParam: { searchFilterSelections: [{ id: 'POSTING_DATE', selectedValues: [] }, { id: 'LOCATION', selectedValues: place ? [place] : [] }, { id: 'JOB_FIELD', selectedValues: [] }] }, advancedSearchFiltersSelectionParam: { searchFilterSelections: [] }, pageNo } });
const STATES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming' };
const STATE_NAMES = new Set(Object.values(STATES));
const isCountry = x => /^[A-Z]{2}$/.test(x) && countryName(x) !== x;
/** An employer that writes "US-" names countries first. One that never does and names a state no country shares (TX, NY, WA) means states. */
export const codesOf = places => { const first = places.map(x => words(x).split('-')[0].trim()); return first.some(x => US.test(x)) ? 'country' : first.some(x => STATES[x] && !isCountry(x)) ? 'state' : null; };
const US = /^(US|USA|United States( of America)?)$/i;

/**
 * "US-WA-Seattle-Support Center" -> "Seattle-Support Center, WA, United States"; "North Carolina-Wilmington" and "MN-Lakeville" the same way. "Texas-Williamson-Cedar Park-Cedar Park TX" names a
 * county first and ends in the town with its state: the town alone is kept, for a county of the same name as a town would place the job there. Any other order is left as the employer wrote it.
 * CA, IN, DE, CO and others are a state and a country: `codes` says what this employer's own list means by a bare code ('state', see codesOf); without that the text is left as it is.
 */
export function taleoPlace(raw, codes = null) {
  const s = words(raw); const p = s.split('-').map(x => x.trim()).filter(Boolean); if (p.length < 2) return s === 'US' ? 'United States' : s;
  const us = US.test(p[0]); const rest = us ? p.slice(1) : p; const st = STATES[rest[0]] && (us || codes === 'state' || !isCountry(rest[0])) ? rest[0] : STATE_NAMES.has(rest[0]) ? rest[0] : null;
  if (us || st) {
    const last = /^(.+) ([A-Z]{2})$/.exec(rest.at(-1)); if (st && rest.length > 2 && last && (last[2] === st || STATES[last[2]] === st)) return `${last[1]}, ${last[2]}, United States`;
    return [(st ? rest.slice(1) : rest).join('-'), st, 'United States'].filter(Boolean).join(', ');
  }
  return isCountry(p[0]) && !STATES[p[0]] ? [p.slice(1).join('-'), countryName(p[0])].join(', ') : s;
}
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const day = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return m >= 1 && m <= 12 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null; };
/** "Dec 29, 2026", "23-Dec-2026, 1:29:03 PM" -> the day. "12/28/2026" only where the day is past 12 or both halves are the same: a site may write either order. */
export function taleoDay(v) {
  const s = words(v); let m;
  if ((m = /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})\b/.exec(s))) return day(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]);
  if ((m = /^(\d{1,2})[- ]([A-Za-z]{3})[a-z]*[- ,]+(\d{4})\b/.exec(s))) return day(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]);
  if ((m = /^(\d{4})-(\d\d)-(\d\d)\b/.exec(s))) return day(+m[1], +m[2], +m[3]);
  if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s))) { const [a, b] = [+m[1], +m[2]]; return a === b || b > 12 ? day(+m[3], a, b) : a > 12 ? day(+m[3], b, a) : null; }
  return null;
}
export function taleoJob(q, token, section) {
  const col = Array.isArray(q?.column) ? q.column : []; const id = words(q?.contestNo ?? q?.jobId); const at = Number.isInteger(q?.linkedColumn) ? q.linkedColumn : 0; const title = words(decodeEntities(col[at] ?? '')); if (!id || !title) return null;
  const where = Array.isArray(q.locationsColumns) ? q.locationsColumns : []; const places = [];
  for (const i of where) { let l = col[i]; try { l = JSON.parse(l); } catch { /* plain text */ } for (const x of [l].flat()) if (words(x)) places.push(words(decodeEntities(String(x)))); }
  const name = TALEO_NAMES[token] ?? token.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
  return { id, title, places: [...new Set(places)], department: null, posted: col.filter((_, i) => i !== at && !where.includes(i)).map(taleoDay).find(Boolean) ?? null, name, employer_id: employerSlug(name), url: `https://${token}.taleo.net/careersection/${section}/jobdetail.ftl?job=${encodeURIComponent(id)}&lang=en` };
}

/** The older page: { total, cols, form } from its hidden fields and the column names its own script lists; null when it is not that page. */
export function olderTaleo(text) {
  const t = String(text ?? ''); const at = t.search(/\blistRequisition:\s*\{/); const cols = at < 0 ? null : /_hlid:\s*\[([^\]]*)\]/.exec(t.slice(at))?.[1].split(',').map(x => x.trim().replace(/^'|'$/g, '').replace(/^reqlistitem\./, '').toLowerCase());
  const form = {}; for (const [tag] of t.matchAll(/<input\b[^>]*\btype="hidden"[^>]*>/gi)) { const n = /\bname="([^"]*)"/.exec(tag)?.[1]; if (n) form[n] = decodeEntities(/\bvalue="([^"]*)"/.exec(tag)?.[1] ?? ''); }
  const total = form['listRequisition.nbElements']; return cols?.includes('contestnumber') && cols.includes('title') && /^\d+$/.test(total ?? '') ? { total: Number(total), cols, form } : null;
}
const OLDER_SIZE = 100;
/** What its "next page" button sends. */
export const olderAsk = (form, p) => ({ ...form, ftlinterfaceid: 'requisitionListInterface', ftlcompid: 'rlPager', jsfCmdId: 'rlPager', ftlcompclass: 'PagerComponent', ftlcallback: 'ftlPager_processResponse', ftlajaxid: 'ftlx1',
  'rlPager.currentPage': String(p), 'listRequisition.size': String(OLDER_SIZE), dropListSize: String(OLDER_SIZE) });
const plainValue = v => words(decodeEntities(String(v ?? '').replace(/%([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\(.)/g, '$1')));
/** Its answer: { total, size, rows: [{ column: value }] }, or null when it is not a page of the list. */
export function olderRows(text, cols) {
  const parts = String(text ?? '').split('!$!'); const num = k => { const m = new RegExp(`listRequisition\\.${k}!\\|!(\\d+)`).exec(parts.at(-1)); return m ? Number(m[1]) : null; }; const total = num('nbElements'); if (parts.length < 4 || total === null) return null;
  const v = parts[2].split('!|!'); if (v.length === 1 && !v[0].trim()) return { total, size: num('size') || OLDER_SIZE, rows: [] }; if (v.length % cols.length) return null;
  const rows = []; for (let i = 0; i < v.length; i += cols.length) { const o = {}; cols.forEach((k, j) => { if (!o[k]) o[k] = plainValue(v[i + j]); }); rows.push(o); } return { total, size: num('size') || OLDER_SIZE, rows };
}

/** One employer, every section -> { jobs, declared_total, partial? }. */
export async function readTaleoBoard(token, c, fetchText, fetchJson, { sections = (TALEO_SITES[token] ?? '').split(' ').filter(Boolean), pause = async () => {}, late = () => false, known = new Set() } = {}) {
  const bump = (k, n = 1) => { if (n) c[k] = (c[k] || 0) + n; }; const jobs = new Map(); let read = 0, unread = 0, failed = null;
  for (const [i, s] of sections.entries()) {
    if (i) { if (late()) { unread++; continue; } await pause(); }
    const r = await fetchText(`https://${token}.taleo.net/careersection/${s}/jobsearch.ftl?lang=en`); if (r.robots === 'disallowed') return r;
    if (r.status === 404 || r.status === 410) { bump('taleo_sections_closed'); continue; }
    if (r.status !== 200 || typeof r.text !== 'string') { unread++; failed = r; bump('taleo_sections_unread'); if (r.status === 429 || r.status === 403 || !r.status) break; continue; }   // a refusal or no answer is the whole host's: the other sections are not asked
    const portal = /portalNo:\s*'(\d+)'/.exec(r.text)?.[1]; const title = words(/<title>([^<]*)/i.exec(r.text)?.[1]);
    const older = portal ? null : olderTaleo(r.text);
    if (!portal && !older) {
      if (/^just a moment/i.test(title)) { unread++; failed = { status: 200, data: null, error: 'the site first checks that a person is there' }; bump('taleo_person_checks'); break; }
      if (/unavailable|not available/i.test(title) || (r.final_url && new URL(r.final_url).hostname !== `${token}.taleo.net`)) { bump('taleo_sections_closed'); continue; }
      // A page the lake never had a job from takes nothing from the sections that are read. Counted as unread, one such page made an employer a window for good, and no job it closed was ever closed here.
      if (known.has(s)) unread++; failed = { status: 200, data: null, error: 'a career page without its portal number' }; bump('taleo_older_pages'); continue;
    }
    // One list, by page: { total, rows, whole, towns } or the answer that stopped it. A page past the end repeats the last one, so the total says how many pages there are.
    const list = async place => {
      let total = null, pages = 1, towns = []; const rows = new Map(), size = new Map(); let again = false;
      const turns = function* () { for (let p = 1; p <= Math.min(pages, TALEO_PAGES); p++) yield p; again = true; const last = Math.max(0, ...[...size].filter(x => x[1]).map(x => x[0])); for (let p = 2; p <= pages; p++) if (!size.has(p) || (!size.get(p) && p < last)) yield p; };
      let bad = 0; for (const p of turns()) {   // a page that failed, or came empty between full ones, is asked once more at the end; three failures in a row or a refusal end the list
        if ((p > 1 && late()) || bad === 3) break; await pause(); const a = await fetchJson(`https://${token}.taleo.net/careersection/rest/jobboard/searchjobs?lang=en&portal=${portal}`, ask(p, place)); const l = a.data?.requisitionList; const n = Number(a.data?.pagingData?.totalCount ?? NaN);
        if (a.status !== 200 || !Array.isArray(l) || !Number.isFinite(n)) { if (total === null) return a.status === 200 ? { status: 200, data: null, error: 'the answer is not the list of jobs' } : a; bad = a.status === 403 || a.status === 429 ? 3 : bad + 1; bump('taleo_page_failed'); continue; }
        if (total === null) { total = n; pages = Math.ceil(n / (Number(a.data.pagingData.pageSize) || 25)); towns = (a.data.facetResults ?? []).find(f => f.id === 'LOCATION')?.facetValueResults ?? []; }
        bad = 0; if (again && l.length) bump('taleo_page_again'); size.set(p, l.length); for (const q of l) { const x = taleoJob(q, token, s); if (x) rows.set(x.id, x); else bump('taleo_unread_jobs'); }
      }
      return { total, rows, towns, whole: size.size >= pages && (rows.size >= total * TALEO_SHOWN || total <= 5) };
    };
    const olderList = async () => {
      const rows = new Map(); let total = older.total, pages = total ? null : 0, got = 0, bad = 0;
      for (let p = 1; pages === null || p <= Math.min(pages, TALEO_PAGES); p++) {
        if (p > 1 && late()) break; await pause(); const url = `https://${token}.taleo.net/careersection/${s}/jobsearch.ajax`; let a = await fetchText(url, { form: olderAsk(older.form, p) }); let o = a.status === 200 ? olderRows(a.text, older.cols) : null;
        if (!o && a.status !== 403 && a.status !== 429 && !late()) { await pause(); bump('taleo_page_again'); a = await fetchText(url, { form: olderAsk(older.form, p) }); o = a.status === 200 ? olderRows(a.text, older.cols) : null; }
        if (!o) { if (pages === null) return a.status === 200 ? { status: 200, data: null, error: 'the older page\'s answer is not the list of jobs' } : a; bump('taleo_page_failed'); if (a.status === 403 || a.status === 429 || ++bad === 3) break; continue; }
        if (pages === null) { total = o.total; pages = Math.ceil(total / o.size); } got++;
        for (const x of o.rows) { const places = [x.basiclocations, x.extendedlocations].flatMap(l => String(l ?? '').split(/,\s+(?=[^,]*-)/)).map(l => words(l).replace(/^,\s*/, '')).filter(Boolean); const posted = taleoDay(x.postingdate);   // `unpostingdate` beside it is the closing day
          const j = taleoJob({ contestNo: x.contestnumber, column: [x.title, JSON.stringify(places), posted ?? ''], linkedColumn: 0, locationsColumns: [1] }, token, s); if (!j) { bump('taleo_unread_jobs'); continue; } if (/^true$/i.test(x.hasmorelocations ?? '')) bump('taleo_more_places'); rows.set(j.id, j); }
      }
      bump('taleo_older_read'); return { total, rows, towns: [], whole: got >= pages && rows.size >= total * 0.98 };
    };
    const g = older ? await olderList() : await list(null); if (!g.rows) { failed = g; unread++; bump('taleo_sections_unread'); continue; }
    read++; bump('taleo_sections_read'); bump('taleo_counted_not_shown', Math.max(0, g.total - g.rows.size)); if (!g.whole) { unread++; bump('taleo_sections_cut'); }
    const deep = Math.max(0, ...g.towns.map(t => Number(t.level) || 0)); const towns = g.towns.filter(t => Number(t.level) === deep && words(t.text));
    if (g.rows.size && towns.length && towns.length <= TALEO_TOWNS && ![...g.rows.values()].some(x => x.places.length)) {
      for (const t of towns) { if (late()) break; const h = await list(String(t.id)); if (!h.rows) break; for (const id of h.rows.keys()) g.rows.get(id)?.places.push(words(t.text)); }
      bump('taleo_placed_by_filter', [...g.rows.values()].filter(x => x.places.length).length);
    }
    for (const [id, x] of g.rows) if (jobs.has(id)) bump('taleo_in_two_sections'); else jobs.set(id, x);
  }
  const codes = codesOf([...jobs.values()].flatMap(j => j.places)); for (const j of jobs.values()) j.places = [...new Set(j.places.map(x => taleoPlace(x, codes)))];
  if (!read) return failed ?? { status: 404, data: null, error: 'no career section of this employer is open' };
  return { status: 200, data: { jobs: [...jobs.values()], declared_total: jobs.size, ...(unread ? { partial: true } : {}) } };
}

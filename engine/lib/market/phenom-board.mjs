/**
 * phenom-board.mjs: an employer's open jobs from its own career site on Phenom, the way the site itself asks for them (2026-12-29).
 *
 * MEASURED 2026-12-29 on eBay, HPE, Adobe, Abbott, Cisco and CVS Health: `POST https://<host>/widgets` answers HTTP 200 without a token or a cookie, 500 jobs an answer in under a second,
 * with title, place, date and the address behind the "apply" button. It answers nothing past the 10,000th job, so a longer list (CVS Health, 17,522) is asked by state and then by
 * country. The order is asked for: without it the pages overlap (HPE gave 1,601 different jobs of 1,690, Abbott 1,998 of 1,999; with it every one). robots.txt allows the address on all six (it closes only `px-widgets`, `/apply` and the like) and is read again before every site.
 *
 * WHY IT MATTERS. Behind most of these sites stands Workday, and many of those Workday servers refuse us: Cisco, Adobe, Abbott's and HPE's main boards held no job at all. The site names the
 * Workday address of every job, so the jobs go under that board with that board's key (own-boards.mjs), as a WINDOW: they add and confirm, and never close. A job behind a system the lake
 * does not read goes under `phenom:<host>`.
 *
 * The hosts come from the registry and from public DNS (engine/experiments/career-hosts.mjs).
 */
import { harvestBoard } from './harvest.mjs';
import { copiesElsewhere, keepOwnState, numbersElsewhere, ownBoards } from './own-boards.mjs';
import { employerOfHost, nameOfHost } from './open-boards.mjs';

export const PHENOM_PAGE = 500;
export const PHENOM_WINDOW = 10000;
/** A job its own board closed this recently is not opened again by a career site that may be a day behind. */
export const FRESH_CLOSE_DAYS = 3;
const ask = (from, { size = PHENOM_PAGE, fields = {}, counts = false, order = 'desc' } = {}) => ({ method: 'POST', body: { ddoKey: 'refineSearch', from, jobs: true, counts, ...(counts ? { all_fields: ['country', 'state'] } : {}), size, keywords: '', global: true, selected_fields: fields, sort: { order, field: 'postedDate' }, pageName: 'search-results', siteType: 'external' } });
const words = s => String(s ?? '').replace(/\s+/g, ' ').trim();
/** "Houston, Texas, N/A" and "All, Texas, 00000" say nothing in the parts that are not places. */
const cleanPlace = s => [...new Set(words(s).split(',').map(x => x.trim()).filter(x => x && !/^(n\/?a|all|\d[\d\s-]*)$/i.test(x)))].join(', ');

export function phenomJob(j) {
  const number = words(j?.jobId ?? j?.reqId); const title = words(j?.title); if (!number || !title) return null;
  const more = Array.isArray(j.multi_location) && j.multi_location.length > 1 ? j.multi_location.map(cleanPlace) : [];
  const url = /^https?:\/\//.test(j.applyUrl ?? '') ? j.applyUrl.replace(/\/apply\/?(\?.*)?$/, '') : null;
  return { number, seq: words(j.jobSeqNo) || number, title, url, department: words(Array.isArray(j.multi_category) ? j.multi_category.join(' / ') : j.category) || null, posted: j.postedDate ?? null, places: [...new Set([cleanPlace(j.cityStateCountry || j.location), ...more].filter(Boolean))] };
}

/** The whole list of one site: { jobs, declared_total, partial? }. Partial unless every job the site counts was handed over. */
export async function readPhenomBoard(url, host, c, fetchJson, { pause = async () => {}, late = () => false } = {}) {
  const seen = new Map(); let asked = 0; let unread = 0; let group = new Set(); let last = null;
  const page = async (from, o) => {
    if (asked && late()) return null; if (asked) await pause(); asked++;
    const r = await fetchJson(url, ask(from, o)); last = r; const s = r.data?.refineSearch; const l = s?.data?.jobs;
    if (r.status !== 200 || r.robots === 'disallowed' || !Array.isArray(l) || !Number.isFinite(Number(s.totalHits))) return null;
    for (const j of l) { const x = phenomJob(j); if (!x) unread++; else { group.add(x.seq); if (!seen.has(x.seq)) seen.set(x.seq, x); } }
    return { total: Number(s.totalHits), n: l.length, groups: s.data.aggregations ?? [] };
  };
  const pages = async (total, fields, from = 0, order = 'desc') => { for (let at = from; at < Math.min(total, PHENOM_WINDOW); at += PHENOM_PAGE) { if (at && order === 'asc' && seen.size + unread >= first.total) break; if (!await page(at, { fields, size: Math.min(PHENOM_PAGE, PHENOM_WINDOW - at), order })) return false; } return true; };
  const first = await page(0, { counts: true });
  if (!first) return last.status === 200 && last.data ? { status: 200, data: null, error: 'the answer is not the list of jobs' } : last;
  let ok = true;
  // Jobs of one day change places between two pages: KCE's five pages held 2,479 rows and 2,405 different jobs, and the same list from the oldest day gave the other 74 (2027-01-02). So a list that is short is read once more from its other end.
  const turned = async (total, fields) => { c.phenom_turned = (c.phenom_turned || 0) + 1; const had = seen.size; const r = await pages(total, fields, 0, 'asc'); c.phenom_turned_found = (c.phenom_turned_found || 0) + seen.size - had; return r; };
  const missing = () => first.total - seen.size - unread;
  // Up to one page under the window: Family Dollar counts 9,985 and answers the page from 9,500 with nothing.
  const direct = first.total <= PHENOM_WINDOW - PHENOM_PAGE;
  if (direct) { ok = await pages(first.total, {}, PHENOM_PAGE); if (ok && missing() > 0) ok = await turned(first.total, {}); }
  // Too long for one list, or still short: thousands of Family Dollar's jobs carry one day, so no order holds them still, and 1,536 were never handed over (2027-01-02). State by state the lists are short.
  if (!direct || (ok && missing() >= Math.max(5, first.total / 200))) {
    c.phenom_split = (c.phenom_split || 0) + 1; const byState = Object.keys(first.groups.find(g => g.field === 'state')?.value ?? {}).length > 1;
    for (const field of ['state', 'country']) for (const [value, n] of Object.entries(first.groups.find(g => g.field === field)?.value ?? {}).sort((a, b) => b[1] - a[1])) {
      if (!ok || seen.size + unread >= first.total) break; if (field === 'country' && (n > PHENOM_WINDOW || (byState && n > first.total / 2))) continue;   // the country its states were just read for brings nothing new (20 requests, 2027-01-02)
      group = new Set(); ok = await pages(n, { [field]: [value] }); if (ok && n > PHENOM_PAGE && group.size < n) ok = await turned(n, { [field]: [value] });
    }
  }
  const short = Math.max(0, first.total - seen.size); if (short) c.phenom_short = (c.phenom_short || 0) + short; if (unread) c.phenom_unread = (c.phenom_unread || 0) + unread;
  return { status: 200, data: { host, jobs: [...seen.values()], declared_total: first.total, ...(!short ? {} : { partial: true }) } };
}

/**
 * Splits a site's jobs: those behind a system the lake reads are written under that system's board, the rest are returned as the rows of `phenom:<host>`.
 * Every job is written, returned or dropped by a named reason (c.phenom_dropped).
 * Paradox and Avature sites are filed the same way (`ats`): there a job brings its own address on the site (`page`) and the number the site knows it by (`row_id`), and what the lake holds under the
 * hiring system's number is recognised by it whatever the employer is called there (own-boards.mjs numbersElsewhere).
 */
export function filePhenomJobs(lake, part, data, { host, run, knownFor, c, own = ownBoards(lake, knownFor), ats = 'phenom' }) {
  const d = (c.phenom_dropped ??= { on_another_board_of_the_employer: 0, closed_by_its_own_board: 0, no_job_number: 0, same_number_twice: 0, held_under_another_name: 0, listed_by_another_site: 0 });
  // Two career sites of one employer list the same job (US and Canada, a brand and its parent): the part holds it once, so it is written and counted once.
  const inPart = part.prepare('SELECT 1 x FROM postings WHERE key = ?');
  const get = lake.prepare('SELECT title, department, location_raw, url, posted_at, closed_at FROM postings WHERE key = ?');
  let copy = null; const rows = [], filed = new Map(), ids = new Set(); const recent = Date.parse(run.at) - FRESH_CLOSE_DAYS * 864e5;
  const iso = s => { const t = Date.parse(s ?? ''); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
  const known = ats === 'phenom' ? new Set() : numbersElsewhere(lake, `${ats}:${host}`, data.jobs.filter(j => !own.at(j.url)).map(j => ({ id: j.number, title: j.title })));
  for (const j of data.jobs) {
    const at = own.at(j.url);
    if (!at) {
      if (known.has(j.number)) { d.held_under_another_name++; continue; }
      const id = j.row_id ?? (ids.has(j.number) ? j.seq : j.number); if (ids.has(id)) { d.same_number_twice++; continue; } ids.add(id);
      copy ??= copiesElsewhere(lake, `${ats}:${host}`); if (copy([nameOfHost(host)], j.title, j.places)) { d.held_under_another_name++; continue; }
      rows.push({ id, title: j.title, department: j.department, location_raw: j.places.join(' | ') || null, url: j.page ?? j.url ?? `https://${host}/us/en/job/${encodeURIComponent(j.seq)}`, posted_at: iso(j.posted), employer_id: employerOfHost(host), employer_name: nameOfHost(host) }); continue;
    }
    const board = at.board; const id = at.id ?? own.workdayId(board, { ...j, url: at.url }); if (!id) { d.no_job_number++; continue; }
    const key = `${board}:${id}`; if (ids.has(key)) { d.same_number_twice++; continue; } ids.add(key);
    if (inPart.get(key)) { d.listed_by_another_site = (d.listed_by_another_site || 0) + 1; continue; }
    const old = get.get(key);
    if (old?.closed_at && Date.parse(old.closed_at) > recent) { d.closed_by_its_own_board++; continue; }
    if (!old && own.onSibling(board, id, j.title)) { d.on_another_board_of_the_employer++; continue; }
    c[old ? 'phenom_confirmed' : 'phenom_new'] = (c[old ? 'phenom_confirmed' : 'phenom_new'] || 0) + 1;
    const use = old ?? { title: j.title, department: j.department, location_raw: j.places.join(' | ') || null, url: j.url, posted_at: iso(j.posted) };
    if (!filed.has(board)) filed.set(board, []); filed.get(board).push({ id, title: use.title, department: use.department, location_raw: use.location_raw, url: use.url ?? j.url, posted_at: use.posted_at, census: true });
  }
  for (const [board, list] of filed) {
    const i = board.indexOf(':'); const o = harvestBoard(part, { ats: board.slice(0, i), token: board.slice(i + 1), payload: { shared_rows: list }, run, partial: true, storeRawPayload: false });
    c.rows_in += o.in; c.rows_written += o.written; c.phenom_filed_boards = (c.phenom_filed_boards || 0) + 1;
  }
  keepOwnState(part, own.state, filed.keys());
  // A site read in part says what it still owes: written as its own number, 4,000 missing jobs looked like none (2027-01-01).
  return { shared_rows: rows, declared_total: rows.length + (data.partial ? Math.max(0, (Number(data.declared_total) || 0) - data.jobs.length) : 0), ...(data.partial ? { partial: true } : {}) };
}

/**
 * address-file.mjs: read an Eightfold employer from the file of job addresses it publishes, instead of page after page of its search (2026-12-29).
 *
 * WHY. The search answers 10 jobs a page, so Microsoft was 185 requests, NVIDIA 264 and Micron 302, every run, to servers that count requests by address.
 * Asked fast (run 52295013595) Microsoft was refused at job 1,050; asked slowly (run 52415639784) it was refused at job 10, NVIDIA at 1,880 of 2,642 and
 * Qualcomm at 60 of 198, while the same run read 1,335 of NVIDIA's own job pages. A better pace was never going to read it: the number of requests was wrong.
 * The search is what is rationed, over all these employers together: from an address that had asked Microsoft for one search page, Netflix's search answered 429
 * seconds after its job page answered 200 (2026-12-29).
 * WHAT. The same servers publish every open job in one file, named in robots.txt at Qualcomm, Micron and Netflix: /careers/sitemap.xml. One request each,
 * 2026-12-29: Microsoft 1,849 (the search says 1,849), NVIDIA 2,640 (2,642), Micron 3,018 (3,019), Qualcomm 2,229, Netflix 450 (450), PayPal 493 (493).
 *
 * HOW. The file says what is open and when each job last changed. A job read before and not changed since is taken from the memory of earlier reads; the rest are
 * looked for in the search, newest first, until all are found or it refuses; what is still unknown is read from its own job page. What does not fit in one
 * run is said (`truncated`, with the number) and is the only thing the next run asks for, because the memory is published with the shared reads.
 *
 * Nothing here can hide a job: the employer's count is the file's, the search's own total is compared with it, and a job is left out only when its own page
 * answers 404 or 410.
 */
import { parseUrlset, sitemapKind } from './sitemap.mjs';

/** A remembered job is read again after this long even if the file says it did not change. */
export const MEMORY_DAYS = 21;
/** Pages of the search in a row that hold nothing we lack: the rest are older than what we lack, and their own pages are asked instead. */
export const STALE_PAGES = 10;
/** One employer's job pages may take this long in a run, and the last part of the run is kept for the employers after it. */
export const FILL_MS = 25 * 60_000;
export const RESERVE_MS = 20 * 60_000;
export const PAGE_GAP_MS = 700;
const WAITS_MS = [30_000, 60_000, 120_000];

export const addressFileUrl = c => c.address_file ?? `https://${c.host}/careers/sitemap.xml?domain=${encodeURIComponent(c.domain)}`;

/** id -> { loc, lastmod }, or null when the text is not a list of this vendor's job addresses. */
export function parseAddressFile(xml) {
  if (sitemapKind(xml) !== 'urlset') return null;
  const out = new Map();
  for (const e of parseUrlset(xml)) { const id = /\/careers\/job\/(\d+)/.exec(e.loc)?.[1]; if (id) out.set(id, e); }
  return out.size ? out : null;
}

/** Is what we remember still what the employer shows? Only when it was read after the job's last change, and not too long ago. */
export function stillCurrent(row, entry, now) {
  const read = Date.parse(row?.read_at ?? ''), changed = Date.parse(entry?.lastmod ?? '');
  if (!Number.isFinite(read) || !Number.isFinite(changed) || !row.title) return false;
  return changed <= read && now - read <= MEMORY_DAYS * 864e5;
}

export const memoryRow = (j, read_at) => ({ ats_id: String(j.ats_id), title: j.title, location_raw: [j.location_raw].flat().filter(Boolean), department: j.department ?? null, posted_at: j.posted_at ?? null,
  apply_url: j.apply_url, handle: j._enrich ?? j.ats_handle ?? null, position: j._position_id ?? j.ats_position_id ?? null, ...(j._remote_option ? { remote: true } : {}), read_at });

/**
 * What earlier runs read, by employer: Map id -> { route, rows }. The memory the last run published, else (its first run) the boards it handed over whole, and the
 * rows of its list. A row of the list is dated by when it was first seen, the one time it was certainly read. `rows` is only looped once.
 */
export function boardMemory(reads, rows = [], wanted = () => true) {
  const out = new Map();
  for (const [id, m] of Object.entries(reads?.board_memory ?? {})) out.set(id, { route: m.route ?? null, rows: m.rows ?? [] });
  const add = (id, route, row) => { const m = out.get(id) ?? out.set(id, { route: null, rows: [], seeded: true }).get(id); if (m.seeded) { m.route ??= route; m.rows.push(row); } };
  for (const r of rows) if (r.feed_first_seen && wanted(r.company_id)) add(r.company_id, null, memoryRow(r, r.feed_first_seen));
  for (const [id, w] of Object.entries(reads?.whole ?? {})) for (const r of w.rows ?? []) if (wanted(id)) add(id, w.route, memoryRow(r, reads.generated_at));
  return out;
}

/** The file a later job publishes with the jobs it read of these boards, and the folder the next run's first job finds them in. */
export const boardMemoryFileFor = region => `board-memory-${region}.json.gz`;
export const LATER_MEMORY_DIR = 'later-memory';

/**
 * The memory of several jobs as one: every remembered job once, as it was read last. The first job of a run used to know only what the first job of the run before had read: in feed run
 * 52622122442 the remote job read 860 job pages of Micron and 182 of Microsoft that no later run would have known (2026-12-30), so the two were never finished.
 * A job that has closed since does no harm here: the employer's file decides what is open.
 */
export function joinBoardMemory(first, ...later) {
  const out = new Map([...first].map(([id, m]) => [id, { ...m, rows: [...m.rows] }]));
  for (const doc of later) for (const [id, m] of Object.entries(doc?.board_memory ?? {})) {
    const had = out.get(id); const rows = new Map((had?.rows ?? []).map(r => [String(r.ats_id), r]));
    for (const r of m.rows ?? []) { const old = rows.get(String(r.ats_id)); if (!old || String(r.read_at ?? '') > String(old.read_at ?? '')) rows.set(String(r.ats_id), r); }
    out.set(id, { route: had?.route ?? m.route ?? null, rows: [...rows.values()] });
  }
  return out;
}

/** Take the memories off the results and keep the earlier one of every employer that was not read this time. Returns the object to publish. */
export function takeBoardMemory(results, last = new Map()) {
  const out = Object.fromEntries([...last].map(([id, m]) => [id, { route: m.route, rows: m.rows }]));
  for (const r of results) if (r?.board_memory) { out[r.company] = r.board_memory; delete r.board_memory; }
  return out;
}

/**
 * Read one employer. `tools`: fetchText(url), allowed(url) -> boolean, walk(onPage) -> { jobs, board_total, route, refused, rate_limit_retries, ... } of the search, page(id) -> { ok, status, job },
 * fromMemory(row) -> job, wait(ms), now(). Answers null when the employer has no usable file; the caller then reads the search as before.
 */
export async function listByAddressFile(c, { memory = null, deadlineAt = null, preferred = () => true, slower = ms => ms * 2 }, tools) {
  const { fetchText, allowed, walk, page, fromMemory, wait, now } = tools;
  const url = addressFileUrl(c);
  if (!(await allowed(url))) return null;
  const f = await fetchText(url);
  const file = f.ok ? parseAddressFile(f.text) : null;
  if (!file) return null;

  const got = new Map(), readAt = new Map(), remembered = new Map((memory?.rows ?? []).map(r => [String(r.ats_id), r]));
  for (const [id, entry] of file) {
    const row = remembered.get(id);
    if (stillCurrent(row, entry, now())) { got.set(id, fromMemory(row)); readAt.set(id, row.read_at); }
  }
  const from_memory = got.size, unknown = new Set([...file.keys()].filter(id => !got.has(id)));

  // The search, newest first. At least one page: its total is the check on the file. Never asked again after a refusal: what is left has another way.
  let stale = 0, from_search = 0;
  const w = await walk(rows => {
    const at = new Date(now()).toISOString(); let news = 0;
    for (const j of rows) { const id = String(j.ats_id); if (unknown.delete(id)) { news++; from_search++; } got.set(id, j); readAt.set(id, at); }
    stale = news ? 0 : stale + 1;
    return unknown.size > 0 && stale < STALE_PAGES;
  });

  // The job pages of what is left, in the area first and newest first, so a run that is cut short was cut at the least useful end.
  const order = [...unknown].map(id => ({ id, near: preferred(decodeURIComponentSafe(file.get(id).loc.split('/').pop().split('?')[0]).replace(/^\d+-/, '').replace(/-/g, ' ')) ? 0 : 1, at: Date.parse(file.get(id).lastmod ?? '') || 0 }))
    .sort((a, b) => a.near - b.near || b.at - a.at);
  const end = Math.min(now() + FILL_MS, deadlineAt === null ? Infinity : deadlineAt - RESERVE_MS);
  let gap = PAGE_GAP_MS, from_pages = 0, gone = 0, failed = 0, inARow = 0, waits = 0, stopped = null, retries = 0, waited = 0, first_refusal = null;
  for (const { id } of order) {
    let r = null;
    for (;;) {
      if (now() + gap > end) { stopped = 'time'; break; }
      await wait(gap);
      r = await page(id);
      if (r.ok || ![403, 429].includes(r.status)) break;
      first_refusal ??= { after_job_pages: from_pages, status: r.status, ...(r.refusal ?? {}) };
      gap = slower(gap);
      const rest = WAITS_MS[waits++];
      if (rest === undefined) { stopped = 'refused'; break; }
      if (now() + rest > end) { stopped = 'time'; break; }
      retries++; waited += rest;
      await wait(rest);
    }
    if (stopped) break;
    if (r.ok) { waits = 0; inARow = 0; from_pages++; unknown.delete(id); got.set(id, r.job); readAt.set(id, new Date(now()).toISOString()); continue; }
    if ([404, 410].includes(r.status)) { waits = 0; inARow = 0; gone++; unknown.delete(id); continue; }
    failed++;
    if (++inARow >= 5) { stopped = 'failing'; break; }
  }

  const counted = got.size + unknown.size, search_total = w.board_total ?? null;
  // The file and the search differ by the jobs of the last hours. More than that and the file is not the whole board: then nothing may close on it.
  const fileShort = search_total !== null && search_total > counted + Math.max(5, counted * 0.02);
  // The search said nothing to compare with, and the file is under half of what we knew: a broken file closes nothing.
  const fileCollapsed = search_total === null && file.size * 2 < remembered.size;
  const demand = fileShort ? search_total : counted;
  const why = [unknown.size ? `${unknown.size} of the ${counted} jobs in the employer's own address file are still to be read (${stopped ?? 'some pages did not answer'})` : null,
    fileShort ? `the search counts ${search_total} jobs and the address file ${file.size}` : null,
    fileCollapsed ? `the address file lists ${file.size} jobs after ${remembered.size}, and the search did not answer` : null].filter(Boolean).join('; ');
  return {
    ok: true, jobs: [...got.values()], truncated: Boolean(why), ...(why ? { truncated_reason: `${why}, retry` } : {}),
    rate_limit_retries: retries + (w.rate_limit_retries ?? 0) + (w.refused ? 1 : 0), rate_limit_wait_ms: waited + (w.rate_limit_wait_ms ?? 0), location_scoped: false,
    board_reported: { queries: 1, demand, read: got.size, board_total: demand, board_total_scope: 'whole_board' },
    ...(w.first_refusal ? { first_refusal: w.first_refusal } : {}), ...(w.route ? { eightfold_route: w.route } : {}),
    address_file: { listed: file.size, from_memory, from_search, from_pages, gone, failed, unread: unknown.size, search_total, ...(stopped ? { stopped } : {}), ...(first_refusal ? { page_refusal: first_refusal } : {}) },
    board_memory: { route: w.route ?? memory?.route ?? null, rows: [...got].map(([id, j]) => memoryRow(j, readAt.get(id))) },
  };
}
const decodeURIComponentSafe = s => { try { return decodeURIComponent(s); } catch { return s; } };

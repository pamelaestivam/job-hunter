/**
 * neogov-feed.mjs: read one public employer's board on governmentjobs.com (NEOGOV).
 *
 * Measured 2026-12-30 on the City of San José (53 jobs, 6 pages) and Valley Water (3 jobs, 1 page):
 *
 *   GET https://www.governmentjobs.com/careers/home/index?agency={agency}&page=N, asked the way the agency's own page asks for it
 *     <span id="job-postings-number">53</span> and ten <li class="list-item" data-job-id="5480394"> to a page, each with its title, link, place and department
 *   GET https://www.governmentjobs.com/careers/{agency}/jobs/{id}
 *     <div id="details-info"> the description </div>, "Opening Date 09/18/2026"
 *
 * The host's robots.txt refused every reader until 2026-12-03; it has answered 404 since 2026-12-25 (measured again on 2026-12-30). It is asked before every request, so a refusal that returns ends the reading.
 */
import { classifyLocation, VERDICT } from './geo.mjs';
import { decodeEntities, htmlToText } from './html.mjs';
import { robotsDeclined } from './net-client.mjs';

export const PAGE = 10;
const HOST = 'https://www.governmentjobs.com';
export const listUrlOf = (agency, page) => `${HOST}/careers/home/index?agency=${encodeURIComponent(agency)}&sort=PositionTitle&isDescendingSort=false&page=${page}`;
const words = s => decodeEntities(String(s ?? '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const gate = (url, { checkRobots, robotsFetch }) => robotsDeclined(url, { check: checkRobots, fetchImpl: robotsFetch });

/** One page of the list -> { total, rows: [{ id, title, path, place, department }] }; total is null when this is not the list. */
export function rowsOfList(html) {
  const total = /id="job-postings-number"[^>]*>\s*([\d,]+)/.exec(html)?.[1]; const rows = [];
  for (const part of String(html ?? '').split(/<li class="list-item"/).slice(1)) {
    const id = /^[^>]*data-job-id="(\d+)"/.exec(part)?.[1]; const a = /<a\b[^>]*class="item-details-link"[^>]*>([\s\S]*?)<\/a>/.exec(part); const path = /href="([^"?#]+)/.exec(a?.[0] ?? '')?.[1]; if (!id || !path) continue;
    const meta = [.../<ul class="list-meta">([\s\S]*?)<\/ul>/.exec(part)?.[1]?.matchAll(/<li([^>]*)>([\s\S]*?)<\/li>/g) ?? []]; const first = words(meta[0]?.[2]);
    // The place is the first line, when the agency shows one: a line with pay in it, or the category, is not a place.
    rows.push({ id, title: words(a[1]), path, place: first && !/categories-list/.test(meta[0][1]) && !/[$:]|\b(?:Hourly|Annually|Monthly|Biweekly|Full[- ]Time|Part[- ]Time|Temporary|Regular)\b/i.test(first) ? first : null, department: decodeEntities(/data-department-name="([^"]*)"/.exec(a[0])?.[1] ?? '') || null });
  }
  return { total: total == null ? null : Number(total.replace(/,/g, '')), rows };
}

async function board(c, deps) {
  if (!c.token) return { ok: false, status: 0, error: 'no token: a NEOGOV board is keyed by its agency' };
  const jobs = new Map(); let total = null;
  for (let page = 1; total === null || (page - 1) * PAGE < total; page++) {
    const url = listUrlOf(c.token, page); const blocked = await gate(url, deps); if (blocked) return { ok: false, status: 0, robots: blocked, error: `robots.txt disallows this path: ${blocked.reason}` };
    const r = await deps.fetchText(url); if (!r.ok) return { ok: false, status: r.status ?? 0, error: r.error ?? `HTTP ${r.status}` };
    const got = rowsOfList(r.text); if (got.total === null || (!got.rows.length && got.total)) return { ok: false, status: 200, error: 'the answer is not a NEOGOV list of jobs (shape changed, or no such agency)' };
    total = got.total; for (const x of got.rows) jobs.set(x.id, x); if (page > 200) break;
  }
  // A list that came up short is said to be short: nothing may close on it.
  return { ok: true, status: 200, total, rows: [...jobs.values()], short: Math.max(0, total - jobs.size) };
}

/** The place as the agency wrote it, with its state when it wrote only the town ("San Jose"). A building ("Community Center") or nothing at all is the agency's own town: a city works in its city. */
export function placeOf(c, x) {
  const here = c.sites?.[0] ?? null; const state = /,\s*([A-Z]{2})\b/.exec(here ?? '')?.[1]; if (!x.place) return here;
  const said = /,/.test(x.place) || !state ? x.place : `${x.place}, ${state}`; return here && !/,/.test(x.place) && classifyLocation(said).verdict === VERDICT.AMBIGUOUS ? here : said;
}

export async function listViaNeogov(c, deps) {
  const r = await board(c, deps); if (!r.ok) return { ...r, jobs: [] };
  return { ok: true, ...(r.short ? { truncated: true, total: r.total } : {}), jobs: r.rows.map(x => deps.job(c, { ats_id: x.id, title: x.title, location_raw: placeOf(c, x), department: x.department, apply_url: `${HOST}${x.path}`, description: '', _enrich: `${HOST}${x.path}` })) };
}

/** The description and the opening day are on the job's own page. */
export async function enrichViaNeogov(c, j, deps) {
  if (!j._enrich) return null;
  const blocked = await gate(j._enrich, deps); if (blocked) { const e = new Error(`posting declined by robots.txt (${blocked.reason})`); e.robots_declined = true; throw e; }
  const r = await deps.fetchText(j._enrich); if (!r.ok) throw deps.enrichFailure('neogov', r);
  const at = r.text.indexOf('id="details-info"'); const text = at < 0 ? '' : htmlToText(r.text.slice(r.text.indexOf('>', at) + 1).split(/<div[^>]*id="(?:benefits|questions)-info"|<footer|<script/)[0]).trim();
  if (!text) throw deps.enrichFailure('neogov', { status: 200, error: 'the page carries no description (shape changed)' });
  const day = /Opening Date\s+(\d\d)\/(\d\d)\/(\d{4})/.exec(words(r.text.slice(Math.max(0, r.text.indexOf('summary container')), at))); return { text, ...(day ? { posted_at_raw: `${day[3]}-${day[1]}-${day[2]}` } : {}) };
}

/** Every open job number of the agency: the list is the answer to whether a job is still open. */
export async function liveIdsViaNeogov(c, deps) {
  const r = await board(c, deps); const said = (m, o) => Object.assign(new Error(m), o);
  if (!r.ok) throw r.robots ? said(`board declined by robots.txt (${r.robots.reason})`, { robots_declined: true }) : deps.enrichFailure('neogov board', r);
  if (!r.rows.length || r.short) throw said('the NEOGOV list came back empty or short, which says nothing about a job that is not on it', { status: 200, shape_changed: true });
  return new Set(r.rows.map(x => String(x.id)));
}

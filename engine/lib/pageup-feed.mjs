/**
 * pageup-feed.mjs: an employer's own list on PageUp, the hiring system of many universities, hospitals and public employers (2026-12-30).
 *
 * The site maps of these employers are empty, and that was taken for a closed door until the lists themselves were asked for. MEASURED 2026-12-30:
 *
 *   GET https://careers.pageuppeople.com/{customer}/{site}/{language}/listing/?page=1&page-items=1000   (or the employer's own host, without the first two)
 *     one <a class="job-link" href=".../job/565041/analyst"> per job, with its town, its opening day when the employer shows one, and a sentence or two about it. The size of a page is the reader's to
 *     choose, so one request is the whole board: California State University 2,636 jobs, SA Health 578, Virginia Tech 278. "More Jobs" (class more-link) says that another page follows.
 *   GET .../job/{id}/{words}   <div id="job-details"> the description </div>
 *
 * robots.txt closes the test sites (/uat/, /ci/ and so on) and nothing else. Some hosts answer 202 with a bot check ("x-amzn-waf-action: challenge") after a few requests: that is a refusal like any other.
 * Nothing here answers it, and the reading of that host ends.
 */
import { decodeEntities, htmlToText } from './html.mjs';
import { robotsDeclined } from './net-client.mjs';

export const PAGE = 1000;
export const SHARED_HOST = 'careers.pageuppeople.com';
/** `873~sj~en-us` is a customer's site on the vendor's host; anything else is `host` or `host~language`. */
export function listUrlOf(token, page = 1) {
  const [a, b, c] = String(token).split('~'); const base = /^\d+$/.test(a) ? `${SHARED_HOST}/${a}/${b}/${c ?? 'en-us'}` : `${a}/${b ?? 'en-us'}`;
  return `https://${base}/listing/?page=${page}&page-items=${PAGE}`;
}
const words = s => decodeEntities(String(s ?? '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const day = s => /<time[^>]*datetime="(\d{4}-\d\d-\d\d)/.exec(s ?? '')?.[1] ?? null;

/** One page of a list -> { rows: [{ id, title, url, place, department, posted, summary }], more }. No rows and no list at all is null: the page is something else. */
export function rowsOfPageUp(html, url) {
  const parts = String(html ?? '').split(/(?=<a\b[^>]*class="job-link")/); const rows = new Map();
  for (const part of parts.slice(1)) {
    const a = /^<a\b([^>]*)>([\s\S]*?)<\/a>/.exec(part); const href = /href="([^"]+)"/.exec(a?.[1] ?? '')?.[1]; const id = /\/job\/(\d+)(?:\/|$)/.exec(href ?? '')?.[1]; const title = words(a?.[2]).replace(/^view (?:the )?job description for\s+/i, ''); if (!id || !title || rows.has(id)) continue;
    const said = n => words(new RegExp(`<h3[^>]*>\\s*${n}:?\\s*</h3>\\s*<div[^>]*>([\\s\\S]*?)</div>`, 'i').exec(part)?.[1]) || null;   // the layout of a government site: a heading and its answer
    rows.set(id, { id, title, url: new URL(decodeEntities(href), url).href, place: words(/class="location"[^>]*>([\s\S]*?)<\//.exec(part)?.[1]) || said('Locations?'), department: said('(?:Agency|Department|Division)'),
      posted: day(/class="open-date"[^>]*>([\s\S]*?)<\/span>/.exec(part)?.[1]), summary: words(/<tr class="summary">\s*<td[^>]*>([\s\S]*?)<\/td>/.exec(part)?.[1]) || null });
  }
  return rows.size || /class="job-link"|id="(?:search-results-content|recent-jobs-content)"/.test(String(html ?? '')) ? { rows: [...rows.values()], more: /class="more-link/.test(html) } : null;
}
export const isBotCheck = r => r?.status === 202;

async function board(c, deps) {
  if (!c.token) return { ok: false, status: 0, error: 'no token: a PageUp board is keyed by its customer and site' };
  const jobs = new Map();
  for (let page = 1; page <= 20; page++) {
    const url = listUrlOf(c.token, page); const blocked = await robotsDeclined(url, { check: deps.checkRobots, fetchImpl: deps.robotsFetch }); if (blocked) return { ok: false, status: 0, robots: blocked, error: `robots.txt disallows this path: ${blocked.reason}` };
    const r = await deps.fetchText(url); if (!r.ok || isBotCheck(r)) return { ok: false, status: r.status ?? 0, error: isBotCheck(r) ? 'the site answered with a bot check, which nothing here answers' : r.error ?? `HTTP ${r.status}` };
    const got = rowsOfPageUp(r.text, url); if (!got) return { ok: false, status: 200, error: 'the answer is not a PageUp list of jobs (shape changed, or no such customer)' };
    const before = jobs.size; for (const x of got.rows) jobs.set(x.id, x); if (!got.more) return { ok: true, status: 200, rows: [...jobs.values()], short: false }; if (jobs.size === before) break;
  }
  return { ok: true, status: 200, rows: [...jobs.values()], short: true };   // "More Jobs" and nothing more: nothing may close on it
}

/** The town as the employer wrote it; a list that names none, or only the name of a campus, is in the employer's own town. */
export const placeOf = (c, x) => (x.place && /,/.test(x.place) ? x.place : c.sites?.[0] ?? x.place);

export async function listViaPageUp(c, deps) {
  const r = await board(c, deps); if (!r.ok) return { ...r, jobs: [] };
  return { ok: true, ...(r.short ? { truncated: true, total: null } : {}), jobs: r.rows.map(x => deps.job(c, { ats_id: x.id, title: x.title, location_raw: placeOf(c, x), department: x.department, apply_url: x.url, description: '', posted_at: x.posted, _enrich: x.url })) };
}

/** The description is on the job's own page. A bot check there is a refusal: the job stays, without its text. */
export async function enrichViaPageUp(c, j, deps) {
  if (!j._enrich) return null;
  const blocked = await robotsDeclined(j._enrich, { check: deps.checkRobots, fetchImpl: deps.robotsFetch }); if (blocked) { const e = new Error(`posting declined by robots.txt (${blocked.reason})`); e.robots_declined = true; throw e; }
  const r = await deps.fetchText(j._enrich); if (!r.ok || isBotCheck(r)) throw deps.enrichFailure('pageup', isBotCheck(r) ? { status: 202, error: 'a bot check, which nothing here answers' } : r);
  const at = r.text.indexOf('id="job-details"'); const text = at < 0 ? '' : htmlToText(r.text.slice(r.text.indexOf('>', at) + 1).split(/<div[^>]*(?:id="(?:back-button|social|similar)|class="(?:apply|employment-equity|job-footer))|<footer|<script/)[0]).trim();
  if (!text) throw deps.enrichFailure('pageup', { status: 200, error: 'the page carries no description (shape changed)' });
  return { text };
}

export async function liveIdsViaPageUp(c, deps) {
  const r = await board(c, deps); const said = (m, o) => Object.assign(new Error(m), o);
  if (!r.ok) throw r.robots ? said(`board declined by robots.txt (${r.robots.reason})`, { robots_declined: true }) : deps.enrichFailure('pageup board', r);
  if (!r.rows.length || r.short) throw said('the PageUp list came back empty or short, which says nothing about a job that is not on it', { status: 200, shape_changed: true });
  return new Set(r.rows.map(x => String(x.id)));
}

/**
 * embedded-list.mjs: a careers page that carries its whole job list as data inside the page (`window.NAME = [ {...} ];`).
 *
 * Measured 2026-12-26 on Ayar Labs (ayarlabs.com/careers/): the page draws its list with script from `window.__AYAR_CAREER_JOBS__`, 81 jobs
 * with title, city, description and date. The browser reader failed on every public run (no browser there); one plain request answers it.
 *
 * Declared per employer: `descriptor.url`, `descriptor.variable`, and `descriptor.fields` naming each row's keys
 * ({ id, title, url, place: [..], description, posted, department }). A page without the variable is a shape change, never an empty board.
 */
import { htmlToText } from './html.mjs';
import { robotsDeclined } from './net-client.mjs';

/** The array assigned to `window.<variable>`, or null when the page does not carry one that parses. */
export function embeddedArray(html, variable) {
  const s = String(html ?? '');
  const at = s.search(new RegExp(`window\\.${String(variable).replace(/[^\w$]/g, '')}\\s*=\\s*\\[`));
  if (at < 0) return null;
  const start = s.indexOf('[', at);
  let depth = 0, quoted = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (quoted) { if (ch === '\\') i++; else if (ch === '"') quoted = false; continue; }
    if (ch === '"') quoted = true;
    else if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') {
      if (--depth === 0) { try { const v = JSON.parse(s.slice(start, i + 1)); return Array.isArray(v) ? v : null; } catch { return null; } }
    }
  }
  return null;
}

async function read(c, { fetchText, checkRobots, robotsFetch }) {
  const d = c.descriptor ?? {};
  if (!d.url || !d.variable || !d.fields?.id || !d.fields?.title) return { ok: false, status: 0, error: 'embedded list needs url, variable and fields.id and fields.title' };
  const blocked = await robotsDeclined(d.url, { check: checkRobots, fetchImpl: robotsFetch });
  if (blocked) return { ok: false, status: 0, robots: blocked, error: `robots.txt disallows this path: ${blocked.reason}` };
  const r = await fetchText(d.url);
  if (!r.ok) return { ok: false, status: r.status ?? 0, error: r.error ?? `HTTP ${r.status}` };
  // A 2xx that is not 200 is a bot-check page, not the careers page: the public runner got HTTP 202 on 2026-12-26 where the same request
  // elsewhere got 200 with 81 jobs. That is the site refusing this address, and saying "shape changed" sent the reader hunting for a bug.
  if (r.status && r.status !== 200) return { ok: false, status: r.status, error: `HTTP ${r.status}: a check page instead of the careers page (the site refused this address)` };
  const rows = embeddedArray(r.text, d.variable);
  if (!rows) return { ok: false, status: r.status ?? 200, error: `the page carries no window.${d.variable} list (shape changed)` };
  return { ok: true, status: r.status ?? 200, rows, fields: d.fields };
}

export async function listViaEmbedded(c, deps) {
  const r = await read(c, deps);
  if (!r.ok) return { ...r, jobs: [] };
  const f = r.fields;
  const jobs = r.rows.filter(p => p?.[f.id] != null).map(p => {
    const at = Date.parse(p[f.posted] ?? '');
    const place = (f.place ?? []).map(k => String(p[k] ?? '').trim()).filter(Boolean).join(', ');
    return deps.job(c, {
      ats_id: p[f.id], title: p[f.title], location_raw: place ? [place] : [], department: f.department ? p[f.department] ?? null : null,
      apply_url: p[f.url] ?? c.descriptor.url, description: f.description ? htmlToText(String(p[f.description] ?? '')) : '',
      posted_at: Number.isFinite(at) ? new Date(at).toISOString() : null,
    });
  });
  return { ok: true, jobs };
}

/** Every open job id on the page: the page holds the whole board. An empty list is refused, as it is for the other whole-board readers. */
export async function liveIdsViaEmbedded(c, deps) {
  const r = await read(c, deps);
  if (!r.ok) {
    if (r.robots) { const e = new Error(`board declined by robots.txt (${r.robots.reason})`); e.robots_declined = true; throw e; }
    throw deps.enrichFailure('embedded list', r);
  }
  if (!r.rows.length) { const e = new Error('the embedded list is empty, which is an outage or a change rather than an empty employer'); e.status = r.status; e.shape_changed = true; throw e; }
  return new Set(r.rows.map(p => String(p[r.fields.id])));
}

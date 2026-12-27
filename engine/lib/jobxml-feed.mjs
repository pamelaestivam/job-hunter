/**
 * jobxml-feed.mjs: a careers site that publishes its whole board as one XML file for programs to read.
 *
 * Measured 2026-12-27 on ServiceNow: careers.servicenow.com/jobs/ names it in its own markup (`<link rel="alternate"
 * type="application/rss+xml" href="/jobs/xml/?rss=true">`), and one request answered all 1,041 jobs with title, city, state, country, date
 * and full description, while the posting pages answer a bot check on nearly every request. The shape is the common job-board exchange file:
 * `<source> <job> <title/> <requisitionid/> <url/> <city/> <state/> <country/> <remotetype/> <date/> <description/> </job> ... </source>`.
 *
 * Declared per employer: `descriptor.url`. The file must end with `</source>`: a download cut short is a failure, never a smaller board,
 * because the page check reads "absent from this file" as "no longer posted".
 */
import { decodeEntities, htmlToText } from './html.mjs';
import { robotsDeclined } from './net-client.mjs';

const field = (block, tag) => {
  const m = block.match(new RegExp(`<${tag}>\\s*(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([^<]*))\\s*</${tag}>`, 'i'));
  return (m?.[1] ?? (m?.[2] === undefined ? '' : decodeEntities(m[2]))).trim();
};

/** Every job in the file, or null when it is not a whole file of this shape. Pure. */
export function jobXmlRows(text) {
  const s = String(text ?? '');
  if (!/<source>/i.test(s) || !/<\/source>\s*$/i.test(s)) return null;
  return s.split(/<job>/i).slice(1).map(b => ({
    id: field(b, 'requisitionid') || field(b, 'referencenumber'), title: field(b, 'title'), url: field(b, 'url'),
    city: field(b, 'city'), state: field(b, 'state'), country: field(b, 'country'), remote: /remote/i.test(field(b, 'remotetype')),
    date: field(b, 'date'), category: field(b, 'category'), type: field(b, 'jobtype'), description: field(b, 'description'),
  }));
}

/** The employer's date is a day (midnight). A time of day is the moment the file was built, which its featured jobs carry: no date then. */
export function postedDay(date) {
  const at = Date.parse(date ?? '');
  return Number.isFinite(at) && at % 864e5 === 0 ? new Date(at).toISOString() : null;
}

async function read(c, { fetchText, checkRobots, robotsFetch }) {
  const url = c.descriptor?.url;
  if (!url) return { ok: false, status: 0, error: 'a job file needs descriptor.url' };
  const blocked = await robotsDeclined(url, { check: checkRobots, fetchImpl: robotsFetch });
  if (blocked) return { ok: false, status: 0, robots: blocked, error: `robots.txt disallows this path: ${blocked.reason}` };
  const r = await fetchText(url);
  if (!r.ok) return { ok: false, status: r.status ?? 0, error: r.error ?? `HTTP ${r.status}` };
  if (r.status && r.status !== 200) return { ok: false, status: r.status, error: `HTTP ${r.status}: a check page instead of the job file (the site refused this address)` };
  const all = jobXmlRows(r.text);
  if (!all) return { ok: false, status: r.status ?? 200, error: 'the answer is not a whole job file (cut short, or its shape changed)' };
  const rows = all.filter(j => j.id && j.title && /^https:\/\//.test(j.url));
  // A record without a number, a title or a link would vanish without a trace, and its absence reads as a closure: the file is refused.
  if (rows.length !== all.length) return { ok: false, status: 200, error: `${all.length - rows.length} of ${all.length} jobs in the file carry no number, title or link (shape changed)` };
  return { ok: true, status: 200, rows };
}

export async function listViaJobXml(c, deps) {
  const r = await read(c, deps);
  if (!r.ok) return { ...r, jobs: [] };
  return { ok: true, jobs: r.rows.map(j => deps.job(c, {
    ats_id: j.id, title: j.title, department: j.category || null, employment_type: j.type || null,
    location_raw: [[j.city, j.state, j.country].filter(Boolean).join(', '), j.remote ? ['Remote', j.country].filter(Boolean).join(', ') : ''].filter(Boolean),
    posted_at: postedDay(j.date), apply_url: j.url, description: htmlToText(j.description),
  })) };
}

/** Every open requisition number, in one request: the page check's second route. An empty file is refused, as for every whole-board reader. */
export async function liveIdsViaJobXml(c, deps) {
  const r = await read(c, deps);
  if (!r.ok) {
    if (r.robots) { const e = new Error(`board declined by robots.txt (${r.robots.reason})`); e.robots_declined = true; throw e; }
    throw deps.enrichFailure('job file', r);
  }
  if (!r.rows.length) { const e = new Error('the job file is empty, which is an outage or a change rather than an empty employer'); e.status = r.status; e.shape_changed = true; throw e; }
  return new Set(r.rows.map(j => String(j.id)));
}

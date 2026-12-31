/**
 * workable-xml.mjs: reads the one file Workable publishes of every open job (https://www.workable.com/boards/workable.xml; robots.txt allows it; 144 MB compressed, about
 * 40 seconds). Two users: the job-market database (lib/market/workable-file.mjs, the whole file) and the daily search (lib/feeds.mjs), for which it is the second route to
 * an employer whose own board address answers "wait nine hours" (2026-12-31, run 52957396848: seven employers, 106 jobs missing from the remote list).
 */
import { checkRobots } from './robots.mjs';
import { LIST_READER_UA, netFetch, networkErrorText, retryAfterSeconds } from './net-client.mjs';
import { decodeEntities, htmlToText } from './html.mjs';

export const WORKABLE_XML = 'https://www.workable.com/boards/workable.xml';
const NAMES = new Intl.DisplayNames(['en'], { type: 'region' });
/** A country written as two letters is spelled out: "CA" as a country is Canada, never California. */
export function countryName(code) { const s = String(code ?? '').trim(); if (!/^[A-Za-z]{2}$/.test(s)) return s; try { return NAMES.of(s.toUpperCase()) ?? s; } catch { return s; } }
const TIMEOUT_MS = 12 * 60_000;

/** Robots-gated GET whose body is handed over as it arrives. */
export async function openTextStream(url, { timeoutMs = TIMEOUT_MS } = {}) {
  const gate = await checkRobots(url); if (gate.verdict === 'disallowed') return { status: 0, robots: 'disallowed', error: gate.reason };
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs); timer.unref?.();
  try {
    const res = await netFetch(url, { signal: ctl.signal, headers: { 'user-agent': LIST_READER_UA, accept: 'application/xml' } });
    if (!res.ok || !res.body) { clearTimeout(timer); await res.body?.cancel?.().catch(() => {}); const ra = res.headers.get('retry-after'); return { status: res.status || 0, error: `HTTP ${res.status}`, ...(res.status === 429 ? { retryAfter: ra, retryAfterSec: retryAfterSeconds(ra) } : {}) }; }
    const chunks = (async function* () { const d = new TextDecoder(); try { for await (const b of res.body) yield d.decode(b, { stream: true }); yield d.decode(); } finally { clearTimeout(timer); } })();
    return { status: res.status, chunks };
  } catch (e) { clearTimeout(timer); return { status: 0, error: networkErrorText(e, timeoutMs) }; }
}

/** A copy that does not keep the piece of the file it was cut from alive (107,047 jobs held 2 GB of it). */
const own = s => Buffer.from(s, 'utf8').toString('utf8');
const FIELD = /<(\w+)>\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*<\/\1>/g;
export function parseWorkableJob(xml, wants = () => false) {
  const f = {}; for (const m of xml.matchAll(FIELD)) f[m[1]] = m[1] === 'description' ? m[2] : own(m[2].trim());
  const id = f.referencenumber || /\/j\/([A-Za-z0-9]+)/.exec(f.url ?? '')?.[1]; if (!id) return null;
  const place = [...new Set([f.city, f.state, countryName(f.country)].filter(Boolean))].join(', ');
  return { id, title: decodeEntities(f.title ?? ''), url: f.url, company: decodeEntities(f.company ?? '') || null, department: f.category || null, date: f.date ?? null,
    places: [place, f.remote === 'true' ? 'Remote' : null].filter(Boolean), ...(wants(id, f.company) && f.description ? { description: htmlToText(f.description) } : {}) };
}

/** How often the file may be opened in one run, and the wait before each further try. */
export const WORKABLE_FILE_TRIES = 3;
const TRY_WAIT_MS = 30_000;

/** One pass over the file. */
async function readOnce(r, wants, keep) {
  const jobs = new Map(); let buf = ''; let entries = 0; let unread = 0; let ended = false; let failed = null; let head = null;
  const take = xml => { const i = xml.lastIndexOf('<job>'); if (i < 0) return; entries++; const j = parseWorkableJob(xml.slice(i), wants); if (!j) { unread++; return; } if (!keep(j)) return; const held = jobs.get(j.id); if (!held) jobs.set(j.id, j); else for (const p of j.places) if (!held.places.includes(p)) held.places.push(p); };
  try {
    for await (const chunk of r.chunks) { head ??= chunk.slice(0, 300); buf += chunk; let from = 0; for (let k = buf.indexOf('</job>'); k >= 0; k = buf.indexOf('</job>', from)) { take(buf.slice(from, k)); from = k + 6; } if (from) buf = buf.slice(from); }
    ended = /<\/source>\s*$/.test(buf);
  } catch (e) { failed = networkErrorText(e, TIMEOUT_MS); }
  return { jobs, entries, unread, ended, failed, head };
}

/**
 * The whole file: { jobs: [...one per job, every place on it...], declared_total, partial? }. A download whose connection drops is opened again, up to WORKABLE_FILE_TRIES
 * times (2026-12-29, harvest run 52521253847: the server hung up after 95,586 of 107,097 jobs, and 11,511 open jobs waited a day for their next read). Only a dropped
 * connection earns another try: a refusal is the answer, and a file that arrived without its last tag would arrive the same way again. The longest pass is kept.
 */
export async function readWorkableFile(url, c, open, { wants = () => false, keep = () => true, pause = ms => new Promise(res => setTimeout(res, ms)) } = {}) {
  let best = null; let refused = null;
  for (let n = 1; n <= WORKABLE_FILE_TRIES; n++) {
    if (n > 1) await pause(TRY_WAIT_MS * (n - 1));
    const r = await open(url); if (r.status !== 200 || r.robots === 'disallowed' || !r.chunks) { refused = r; if (r.status || r.robots) break; continue; }   // status 0 = no connection
    const got = await readOnce(r, wants, keep); if (n > 1) c.workable_file_tries = n;
    if (!best || !got.failed || got.jobs.size > best.jobs.size) best = got;
    if (!got.failed) break;
  }
  if (!best) return refused;
  const { jobs, entries, unread, ended, failed, head } = best;
  c.workable_file_entries = entries; c.workable_file_jobs = jobs.size; c.workable_file_unread = unread; if (failed) c.workable_file_cut = failed;
  if (!jobs.size) return { status: failed ? 0 : 200, data: null, error: failed ?? 'the answer is not a file of jobs', fail_evidence: { headers: {}, head } };
  return { status: 200, data: { jobs: [...jobs.values()], declared_total: jobs.size, ...(ended && !failed && !unread ? {} : { partial: true }) } };
}

/**
 * The jobs of a few employers from the file, by the exact name the file gives each, with their descriptions. The file is opened once per process however many employers ask;
 * an employer the file does not name gets no answer, never an empty list.
 */
let once = null; let asked = new Set();
export async function workableJobsOf(name, names = [], { open = openTextStream, c = {}, pause } = {}) {
  if (!once || !asked.has(name)) {
    const want = asked = new Set([...asked, ...names, name]);
    once = readWorkableFile(WORKABLE_XML, c, open, { wants: (id, company) => want.has(decodeEntities(company ?? '')), keep: j => want.has(j.company), ...(pause ? { pause } : {}) }).then(r => {
      if (!r?.data) return { error: r?.error ?? `HTTP ${r?.status}` }; const by = new Map(); for (const j of r.data.jobs) by.has(j.company) ? by.get(j.company).push(j) : by.set(j.company, [j]);
      return { by, partial: r.data.partial === true };
    }).catch(e => ({ error: String(e?.message ?? e) }));
  }
  const r = await once; if (r.error) return { ok: false, error: r.error }; const jobs = r.by.get(name);
  return jobs ? { ok: true, jobs, partial: r.partial } : { ok: false, error: `Workable's file names no employer "${name}"` };
}
export function resetWorkableFile() { once = null; asked = new Set(); }

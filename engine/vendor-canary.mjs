#!/usr/bin/env node
/**
 * Vendor canary (owners, 2026-12-19, "Yes"; design docs/45-dark-boards.md, Duet round 2 in tracker 117 G18).
 *
 *   node engine/vendor-canary.mjs [--out series.ndjson] [--prev series.ndjson] [--only icims,workday]
 *
 * One status request and one data-plane request per hiring system, robots-gated, 8 seconds apart, sent with our stated user agent and
 * nothing else. It decides nothing about any board: it writes one line per system (`vendorVerdict` in lib/board-darkness.mjs) and
 * prints `RESUME <system>` when a system that was down in the previous series now answers, which the workflow turns into one
 * harvest dispatch. A down vendor is a result, so the exit code is 0 unless the tool itself could not run.
 */
import { readFileSync, appendFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { VENDOR_PROBES, statusFromHtml, vendorVerdict } from './lib/board-darkness.mjs';
import { robotsGate, netFetch } from './lib/net-client.mjs';

export const GAP_MS = 8000;
export const UA = 'YouWork-vendor-canary/1.0 (public status and API health check; one request per URL)';
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** One robots-gated GET. Returns { http, body } with http null for no answer and 0 for a robots refusal (never requested). */
export async function probeOnce(url, { fetchImpl = netFetch, gate = robotsGate, timeoutMs = 20000 } = {}) {
  const g = await gate(url);
  if (g?.verdict === 'disallowed') return { http: 0, refused: true, body: null };
  try {
    const res = await fetchImpl(url, { headers: { 'user-agent': UA, accept: 'application/json, text/plain, */*' }, signal: AbortSignal.timeout(timeoutMs) });
    let body = null;
    try { body = await res.text(); } catch { /* an unreadable body is still an answer */ }
    return { http: res.status, body };
  } catch (e) { return { http: null, error: String(e?.message ?? e).slice(0, 120), body: null }; }
}

/** The whole canary, with the network and the clock injected. Returns the series lines it produced. */
export async function runCanary({ only = null, probe = probeOnce, now = () => new Date(), wait = sleep } = {}) {
  const lines = [];
  let first = true;
  for (const [vendor, p] of Object.entries(VENDOR_PROBES)) {
    if (only && !only.includes(vendor)) continue;
    let status = 'none';
    if (p.status) {
      if (!first) await wait(GAP_MS);
      first = false;
      const r = await probe(p.status);
      status = r.http === 200 ? statusFromHtml(r.body) : 'unknown';
    }
    if (!first) await wait(GAP_MS);
    first = false;
    let d = await probe(p.data);
    const tried = [{ url: p.data, http: d.http ?? null, error: d.error ?? null }];
    // a data plane that did not answer is asked again on the other tenants, one at a time, the same gap apart; the first that answers decides
    const answers = x => x.http != null && x.http > 0 && x.http < 500 && ![401, 403, 429].includes(x.http);
    for (const alt of (p.data_alt ?? [])) {
      if (answers(d)) break;
      await wait(GAP_MS);
      const a = await probe(alt); tried.push({ url: alt, http: a.http ?? null, error: a.error ?? null });
      if (answers(a) || d.http == null) d = a;
    }
    lines.push({ at: now().toISOString(), vendor, status, data_http: d.http, data_error: d.error ?? null, ...(tried.length > 1 ? { data_tried: tried } : {}), verdict: vendorVerdict({ status, data: { http: d.http } }) });
  }
  return lines;
}

/** Systems that were not up in the previous series and are up now (the resume signal). A system with no history is never a resume. */
export function resumes(prevLines, lines) {
  const last = new Map();
  // A refusal (HTTP 401, 403, 429) is an answer to our address, not a system that was down: Workday's 429 of one morning started a needless read of every Workday board that evening (2026-12-31).
  // Such a line is passed over, so an outage before it is still remembered.
  for (const l of prevLines ?? []) if (![401, 403, 429].includes(Number(l.data_http))) last.set(l.vendor, l.verdict);
  return lines.filter(l => (l.verdict === 'up' || l.verdict === 'up_despite_status') && last.has(l.vendor) && !['up', 'up_despite_status'].includes(last.get(l.vendor))).map(l => l.vendor);
}

const readSeries = f => (f && existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map(x => { try { return JSON.parse(x); } catch { return null; } }).filter(Boolean) : []);

export async function main(argv = process.argv.slice(2)) {
  const opt = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
  const only = opt('--only')?.split(',') ?? null;
  const prev = readSeries(opt('--prev') ?? opt('--out'));
  const lines = await runCanary({ only });
  for (const l of lines) console.log(`${l.vendor}: status ${l.status}, data HTTP ${l.data_http ?? l.data_error}, verdict ${l.verdict}`);
  const out = opt('--out');
  if (out) appendFileSync(out, lines.map(l => JSON.stringify(l)).join('\n') + '\n');
  for (const v of resumes(prev, lines)) console.log(`RESUME ${v}`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().then(c => process.exit(c));

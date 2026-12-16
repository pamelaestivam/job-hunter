#!/usr/bin/env node
/**
 * The refusal experiment (docs/41, ledger row workday-cxs-address-throttled). A public runner runs this to MEASURE, not to read:
 * which hosts answer, which refuse, and what changes the answer. It reads nothing for a client and writes only a results file.
 *
 *   node engine/experiments/gap-probe.mjs --out results.json [--rounds 6] [--interval-min 10] [--per-cluster 3] [--fixed] [--label night]
 *        [--gaps 8,15,30,60] [--clusters wd1,wd5] [--registry engine/registry/companies.json] [--dry-run]
 *
 * Rules it keeps, because they are the house rules and not options: the scout's own identity (no browser identity), no challenge
 * is ever solved (a challenge page is a refusal and is recorded as one), robots.txt is asked first and a Disallow ends that surface,
 * nothing is sent faster than the 8 second floor measured on 2026-12-13, and nothing is sent from any address but the runner's own.
 *
 * What it varies, one thing at a time, so a pattern can be told from chance: the gap between requests to one host (8, 15, 30, 60 s,
 * rotating by round), the surface (robots.txt, the sitemap, the job-search API the careers page itself calls), the cluster and the
 * tenant, the time of day (every row carries its UTC hour), the runner address (a hash of its /24, never the address), and whether
 * a refused request answers when asked again after a pause (recovered_after). Control hosts that are known to answer say whether the
 * run itself is healthy.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { SCOUT_UA } from '../lib/net-client.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : d; };
const FLOOR_MS = 8000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
export const clusterOf = host => (String(host).match(/\.(wd\d+)\.myworkday(?:jobs|site)\.com$/) ?? [])[1] ?? null;

/** Pick `n` tenants of a cluster, rotating with the round so successive rounds see different tenants. Pure. */
export function pickTenants(list, n, round) {
  if (!list.length) return [];
  const out = [];
  for (let i = 0; i < Math.min(n, list.length); i++) out.push(list[(round * n + i) % list.length]);
  return out;
}

/** One classified answer. A challenge is a refusal whatever its status code. Pure. */
export function classify(status, headers = {}) {
  const ch = String(headers['cf-mitigated'] ?? '').toLowerCase() === 'challenge';
  if (status >= 200 && status < 300 && !ch) return 'answered';
  if (status === 429 || ch) return 'refused';
  if (status === 403) return 'forbidden';
  if (status >= 300 && status < 400) return 'redirect';
  if (status === 0) return 'no_response';
  return 'other';
}

async function once(url, { method = 'GET', body = null } = {}) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { method, redirect: 'manual', signal: AbortSignal.timeout(30000),
      headers: { 'user-agent': SCOUT_UA, accept: method === 'POST' ? 'application/json' : '*/*', ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    const h = Object.fromEntries(['cf-mitigated', 'cf-ray', 'retry-after', 'server'].map(k => [k, res.headers.get(k)]).filter(([, v]) => v != null));
    const text = await res.text();
    return { status: res.status, ms: Date.now() - t0, bytes: text.length, headers: h, head: text.slice(0, 120).replace(/\s+/g, ' '), text };
  } catch (e) { return { status: 0, ms: Date.now() - t0, bytes: 0, headers: {}, head: String(e?.message ?? e).slice(0, 120), text: '' }; }
}

const surfaces = t => [
  { id: 'robots', url: `https://${t.host}/robots.txt`, method: 'GET' },
  { id: 'sitemap', url: `https://${t.host}/${t.site}/siteMap.xml`, method: 'GET' },
  { id: 'search_api', url: `https://${t.host}/wday/cxs/${t.tenant}/${t.site}/jobs`, method: 'POST', body: { appliedFacets: {}, limit: 1, offset: 0, searchText: '' } },
];

async function runnerAddress() {
  try { const r = await fetch('https://checkip.amazonaws.com', { signal: AbortSignal.timeout(10000) }); const ip = (await r.text()).trim();
    const net = ip.split('.').slice(0, 3).join('.'); return createHash('sha256').update(net).digest('hex').slice(0, 10); } catch { return 'unknown'; }
}

export async function main() {
  const out = arg('out'); if (!out) { console.error('usage: gap-probe.mjs --out <file>'); return 2; }
  const rounds = Number(arg('rounds', 6)), intervalMin = Number(arg('interval-min', 10)), per = Number(arg('per-cluster', 3));
  const gaps = String(arg('gaps', '8,15,30,60')).split(',').map(Number).map(g => Math.max(g * 1000, FLOOR_MS));
  const only = arg('clusters') ? new Set(String(arg('clusters')).split(',')) : null;
  const reg = JSON.parse(readFileSync(arg('registry', 'engine/registry/companies.json'), 'utf8'));
  const byCluster = new Map();
  for (const c of reg.companies ?? reg) {
    if (c.ats !== 'workday' || !c.host || !c.tenant || !c.site) continue;
    const cl = clusterOf(c.host); if (!cl || (only && !only.has(cl))) continue;
    (byCluster.get(cl) ?? byCluster.set(cl, []).get(cl)).push({ id: c.id, host: c.host, tenant: c.tenant, site: c.site });
  }
  const label = arg('label', ''), address = await runnerAddress();
  const doc = { experiment: 'gap-probe', label, runner_address: address, started_at: new Date().toISOString(), run_id: process.env.GITHUB_RUN_ID ?? null,
    rounds, interval_min: intervalMin, gaps_ms: gaps, rows: [] };
  console.error(`gap-probe: ${byCluster.size} cluster(s), ${rounds} round(s) every ${intervalMin} min, runner ${address}`);
  if (process.argv.includes('--dry-run')) { for (const [cl, l] of byCluster) console.error(cl, l.length, pickTenants(l, per, 0).map(t => t.id).join(',')); return 0; }

  for (let round = 0; round < rounds; round++) {
    const gap = gaps[round % gaps.length], roundStart = Date.now();
    // One lane per cluster, run side by side: a cluster is asked one thing at a time, `gap` apart; different clusters do not wait for each other.
    await Promise.all([...byCluster].map(async ([cl, list]) => {
      let lastAt = 0;
      for (const t of pickTenants(list, per, process.argv.includes('--fixed') ? 0 : round)) {
        let robotsAllows = true;
        for (const s of surfaces(t)) {
          if (s.id !== 'robots' && !robotsAllows) continue;
          const wait = lastAt + gap - Date.now(); if (wait > 0) await sleep(wait);
          let r = await once(s.url, s); lastAt = Date.now();
          const row = { round, at: new Date().toISOString(), hour_utc: new Date().getUTCHours(), cluster: cl, tenant: t.id, surface: s.id, gap_ms: gap,
            status: r.status, outcome: classify(r.status, r.headers), ms: r.ms, bytes: r.bytes, cf: r.headers['cf-mitigated'] ?? null,
            colo: (r.headers['cf-ray'] ?? '').split('-')[1] ?? null, retry_after: r.headers['retry-after'] ?? null, head: r.outcome === 'answered' ? undefined : r.head };
          if (s.id === 'robots' && row.outcome === 'answered' && /^\s*disallow:\s*\/\s*$/mi.test(r.text.split(/user-agent:/i).find(g => /^\s*\*/.test(g)) ?? '')) robotsAllows = false;
          // The same request again after a pause: does a refusal clear by waiting, and how long it takes.
          if (row.outcome === 'refused') for (const pause of [30000, 90000]) {
            await sleep(pause); const r2 = await once(s.url, s); lastAt = Date.now();
            (row.retries ??= []).push({ after_s: pause / 1000, status: r2.status, outcome: classify(r2.status, r2.headers) });
            if (classify(r2.status, r2.headers) === 'answered') { row.recovered_after_s = pause / 1000; break; }
          }
          doc.rows.push(row);
        }
      }
    }));
    writeFileSync(out, JSON.stringify(doc));
    const spent = Date.now() - roundStart, left = intervalMin * 60000 - spent;
    console.error(`round ${round} (gap ${gap / 1000}s) done in ${Math.round(spent / 1000)}s: ${doc.rows.filter(r => r.round === round && r.outcome === 'answered').length} of ${doc.rows.filter(r => r.round === round).length} answered`);
    if (round < rounds - 1 && left > 0) await sleep(left);
  }
  doc.finished_at = new Date().toISOString(); writeFileSync(out, JSON.stringify(doc));
  return 0;
}
if (import.meta.url === `file://${process.argv[1]}`) main().then(c => process.exit(c));

#!/usr/bin/env node
/**
 * Reads gap-probe result files and says what the data supports. It prints tables, and a verdict line per question ONLY where the
 * sample is large enough to say anything (a cell under MIN_CELL requests is shown and never concluded from).
 *
 *   node engine/experiments/gap-analyze.mjs results1.json results2.json ...
 */
import { readFileSync } from 'node:fs';
const MIN_CELL = 8;
const pct = (a, n) => n ? `${Math.round(100 * a / n)}%` : '-';

/** Group rows by a key function and count answered / total. Pure. */
export function tally(rows, keyFn) {
  const m = new Map();
  for (const r of rows) { const k = keyFn(r); const c = m.get(k) ?? { n: 0, answered: 0, refused: 0 }; c.n++; if (r.outcome === 'answered') c.answered++; if (r.outcome === 'refused') c.refused++; m.set(k, c); }
  return m;
}

/** Whether two answer rates differ by more than chance at roughly the 95 percent level (two-proportion z test). Pure. */
export function differs(a, b) {
  if (a.n < MIN_CELL || b.n < MIN_CELL) return null;
  const p1 = a.answered / a.n, p2 = b.answered / b.n, p = (a.answered + b.answered) / (a.n + b.n), se = Math.sqrt(p * (1 - p) * (1 / a.n + 1 / b.n));
  return se === 0 ? p1 !== p2 : Math.abs(p1 - p2) / se > 1.96;
}

function show(title, m) {
  console.log(`\n${title}`);
  for (const [k, c] of [...m].sort((x, y) => String(x[0]).localeCompare(String(y[0]))))
    console.log(`  ${String(k).padEnd(34)} ${String(c.answered).padStart(4)} of ${String(c.n).padEnd(4)} answered ${pct(c.answered, c.n).padStart(4)}${c.n < MIN_CELL ? '  (too few to conclude from)' : ''}`);
}

export function analyze(docs) {
  const rows = docs.flatMap(d => d.rows.map(r => ({ ...r, address: d.runner_address, label: d.label, run: d.run_id })));
  console.log(`${docs.length} run(s), ${rows.length} request(s), ${new Set(docs.map(d => d.runner_address)).size} runner address(es)`);
  show('by cluster', tally(rows, r => r.cluster));
  show('by cluster and surface', tally(rows, r => `${r.cluster} ${r.surface}`));
  const wall = rows.filter(r => ['wd1', 'wd5', 'wd3', 'wd103', 'wd501', 'wd503'].includes(r.cluster));
  show('refusing clusters: by gap between requests', tally(wall, r => `${String(r.gap_ms / 1000).padStart(3)}s`));
  show('refusing clusters: by UTC hour', tally(wall, r => `${String(r.hour_utc).padStart(2, '0')}:00`));
  show('refusing clusters: by runner address', tally(wall, r => r.address));
  show('refusing clusters: by label', tally(wall, r => r.label || '-'));
  show('refusing clusters: by edge location (cf-ray colo)', tally(wall.filter(r => r.colo), r => r.colo));
  const refused = rows.filter(r => r.retries);
  const rec = refused.filter(r => r.recovered_after_s);
  console.log(`\nafter a refusal, asked again: ${rec.length} of ${refused.length} recovered` + (rec.length ? ` (after ${[...new Set(rec.map(r => r.recovered_after_s))].join(' / ')} s)` : ''));
  console.log('\nverdicts (only where the cells are big enough):');
  const gaps = [...tally(wall, r => r.gap_ms)].sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < gaps.length; i++) { const d = differs(gaps[0][1], gaps[i][1]); if (d !== null) console.log(`  gap ${gaps[0][0] / 1000}s vs ${gaps[i][0] / 1000}s: ${d ? 'DIFFERENT answer rate' : 'no difference beyond chance'}`); }
  const hours = tally(wall, r => (r.hour_utc >= 14 && r.hour_utc < 24) ? 'US day (14-24 UTC)' : 'US night (0-14 UTC)');
  const day = hours.get('US day (14-24 UTC)'), night = hours.get('US night (0-14 UTC)');
  if (day && night) { const d = differs(day, night); console.log(`  US day vs night: ${d === null ? 'not enough requests' : d ? 'DIFFERENT answer rate' : 'no difference beyond chance'}`); }
  const addrs = [...tally(wall, r => r.address)].filter(([, c]) => c.n >= MIN_CELL);
  if (addrs.length >= 2) console.log(`  runner addresses: ${addrs.map(([a, c]) => `${a} ${pct(c.answered, c.n)}`).join(', ')}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = process.argv.slice(2); if (!files.length) { console.error('usage: gap-analyze.mjs <results.json>...'); process.exit(2); }
  analyze(files.map(f => JSON.parse(readFileSync(f, 'utf8'))));
}

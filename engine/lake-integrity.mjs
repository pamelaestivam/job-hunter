#!/usr/bin/env node
/**
 * lake-integrity.mjs: the lake integrity report (docs/46 section 2). One command, no network.
 *
 *   node engine/lake-integrity.mjs --lake <lake.sqlite> [--now <iso>] [--json] [--write]
 *
 * Reads the lake read-only plus the committed files (data/universe/board-sweep.json, data/market/manifest.json, data/liveness.json,
 * data/inbox/*.json, data/pipeline.json, data/jobs.json, data/remote/jobs.json, data/market/outside-refs.json, data/seen.json, data/market/reads.ndjson, engine/registry/*.json) and prints, with what each
 * number was measured against: row conservation from the sweep to the view, freshness and valid-until, provenance coverage, each
 * board's declared total against the rows held, identity duplicates and orphans, unclear places, what a change-aware read could use,
 * the register of known unknowns, and recall against links a person handed us.
 *
 * --write puts the numbers in data/market/integrity.json and the two-minute page in data/market/integrity.md; the previous json is
 * read first so the page says what moved. Exit 0 on a report; 2 on a bad invocation; 5 when the report's own counters disagree
 * (a bug in this tool, never a result).
 * Get the lake: gh api -H "Accept: application/octet-stream" repos/<feed_repo of youwork.json>/releases/assets/<id> > lake.sqlite.gz
 * (the newest lake-merged-* asset of the release tag market-lake), then gunzip.
 */
import { readdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { buildIntegrityReport } from './lib/market/integrity.mjs';
import { renderIntegrityPage } from './lib/market/integrity-page.mjs';
import { writeJsonAtomicSync, writeFileAtomicSync } from './lib/atomic-write.mjs';
import { readJsonFileSync } from './lib/loaders.mjs';
import { readNdjson } from './lib/market/ndjson.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = process.env.YOUWORK_DATA_DIR || join(ROOT, 'data');
const readJson = (p, fb = null) => readJsonFileSync(p, fb);

export async function loadInputs({ dataDir = DATA, root = ROOT } = {}) {
  const sweep = readJson(join(dataDir, 'universe', 'board-sweep.json'), { results: {} });
  const inboxDir = join(dataDir, 'inbox');
  const inbox = existsSync(inboxDir) ? readdirSync(inboxDir).filter(f => f.endsWith('.json')).map(f => readJson(join(inboxDir, f))).filter(Boolean)
    .map(d => ({ key: d.job?.key ?? null, company_id: d.job?.company_id ?? null, id: d.job?.ats_id ?? null, url: d.job?.apply_url ?? d.provenance?.requested_url ?? null, at: d.ingested_at ?? null })) : [];
  const pipelineRaw = readJson(join(dataDir, 'pipeline.json'), {});
  const pipeline = Object.entries(pipelineRaw).filter(([k]) => k.includes(':')).map(([k, v]) => ({ key: k, company_id: k.split(':')[0], id: k.slice(k.indexOf(':') + 1), url: v?.apply_url ?? null, at: v?.history?.[0]?.at ?? v?.updated_at ?? null }));
  const seen = readJson(join(dataDir, 'seen.json'), {});
  const lists = [...new Map(['jobs.json', join('remote', 'jobs.json')].flatMap(f => { const d = readJson(join(dataDir, f), []); return Array.isArray(d) ? d : (d.jobs ?? []); })
    .map(j => [j.key, { key: j.key, company_id: j.company_id ?? null, id: j.ats_id ?? null, url: j.apply_url ?? null }])).values()];
  const readsPath = join(dataDir, 'market', 'reads.ndjson');
  const reads = existsSync(readsPath) ? (await readNdjson(readsPath)).map(r => r?.key).filter(Boolean) : [];
  const routeChanged = {};
  const regDir = join(root, 'engine', 'registry');
  for (const f of readdirSync(regDir).filter(x => x.endsWith('.json'))) {
    const j = readJson(join(regDir, f)); const list = Array.isArray(j) ? j : (j?.companies ?? []);
    for (const c of Array.isArray(list) ? list : []) if (c?.route_changed && c.id) routeChanged[c.id] = { ats: c.ats, changed: String(c.route_changed).slice(0, 10), file: f };
  }
  return {
    sweep: sweep.results ?? {}, sweepAt: sweep.generated_at ?? null, manifest: readJson(join(dataDir, 'market', 'manifest.json')), liveness: readJson(join(dataDir, 'liveness.json')),
    captureRecapture: readJson(join(dataDir, 'market', 'capture-recapture.json')), harvest: readJson(join(dataDir, 'market', 'health.json'))?.harvest ?? null,
    falseOpenSample: /* results of another draw are never joined */ (() => { const sample = readJson(join(dataDir, 'market', 'false-open-sample.json')); const res = readJson(join(dataDir, 'market', 'false-open-results.json')); return sample && res && res.sample_seed === sample.seed && res.sample_now === sample.now ? { sample, results: res.results ?? {}, at: res.at ?? null } : null; })(),
    inbox, pipeline, seen, lists, checkedRefs: readJson(join(dataDir, 'market', 'outside-refs.json'), {}), routeChanged, downstream: { pipeline: pipeline.map(p => p.key), reads, inbox: inbox.map(i => i.key).filter(Boolean) },
  };
}

function printReport(r) {
  const L = []; const n = x => (x == null ? 'n/a' : typeof x === 'number' ? x.toLocaleString('en-US') : String(x));
  L.push(`Lake integrity report, ${r.generated_at} (lake ${r.lake.label ?? ''})`);
  L.push(`Lake: ${n(r.lake.rows)} rows, ${n(r.lake.open)} open, ${n(r.lake.closed)} closed, ${n(r.lake.corpus_rows)} from the corpus (no board)`);
  const cl = r.clear; if (cl) {
    L.push('', `CLEAR LEDGER (every open row in exactly one class; adds up: ${cl.adds_up})`, `  open ${n(cl.open)}: explained ${n(cl.explained)} (${cl.explained_pct} %), not explained ${n(cl.not_explained)}; confirmed inside ${cl.valid_hours} h ${n(cl.confirmed)} (${cl.confirmed_pct} %)`);
    for (const [k, v] of Object.entries(cl.classes).sort((a, b) => b[1] - a[1])) L.push(`    ${k.padEnd(30)} ${n(v).padStart(9)}`);
    for (const [k, xs] of Object.entries(cl.samples)) L.push(`    sample ${k}: ${xs.map(x => `${x.key} (read ${x.read_state} ${x.last_read_at ?? 'never'}, last seen ${x.last_seen ?? 'never'})`).join('; ')}`);
  }
  L.push('', 'FIVE NUMBERS'); for (const h of r.headline) L.push(`  ${h.label}: ${n(h.value)}${h.unit === '%' ? ' %' : ' ' + h.unit}${h.interval ? ` (95% ${h.interval[0]} to ${h.interval[1]}, n ${h.n})` : ''}${h.moved != null ? `, moved ${h.moved}` : ''}`);
  const c = r.conservation;
  L.push('', `1 CONSERVATION (${c.measured_against})`);
  L.push(`  sweep count ${n(c.sweep_count)}, of which ${n(c.sweep_declared_only)} are boards' declared totals, not rows read`);
  L.push(`  lake rows on boards ${n(c.lake_rows_on_boards)} (open ${n(c.lake_open_on_boards)}), corpus rows ${n(c.corpus_rows_without_board)}`);
  L.push(`  deficit ${n(c.deficit)} = named but uncounted ${n(c.deficit_named_uncounted)} + unexplained ${n(c.deficit_unexplained)}; boards read by the sweep and absent from the lake ${n(c.boards_absent)} (${n(c.absent_count)} postings)`);
  for (const [a, v] of Object.entries(c.by_system).sort((x, y) => y[1].deficit - x[1].deficit)) L.push(`    ${a.padEnd(16)} ${v.count_kind.padEnd(15)} sweep ${n(v.sweep_count).padStart(9)} lake open ${n(v.lake_open).padStart(8)} deficit ${n(v.deficit).padStart(8)} absent boards ${n(v.boards_absent).padStart(5)} reason ${v.reason}${v.reason_counted ? '' : ' (uncounted)'}`);
  const ba = r.board_accounting;
  if (ba) { L.push(`  per board against its own latest read: gap ${n(ba.gap)} = explained by a window or hold ${n(ba.explained_by_window_or_hold)} + not explained ${n(ba.unexplained)} (of which complete reads short ${n(ba.complete_read_short)})`); for (const [k, v] of Object.entries(ba.by_reason).sort((a, b) => b[1].rows - a[1].rows)) L.push(`    ${k.padEnd(34)} ${n(v.rows).padStart(9)} rows on ${n(v.boards)} boards`); }
  if (c.view) L.push(`  view: built ${c.view.manifest_generated_at} from a lake of ${n(c.view.manifest_lake_rows)}; lake open now ${n(c.view.lake_open_default_now)}; rows the view never saw at least ${n(c.view.rows_view_never_saw)} (a lower bound)`);
  const f = r.freshness;
  L.push('', `2 FRESHNESS (valid-until = last seen + ${f.valid_hours} h)`);
  L.push(`  open ${n(f.open)}, past valid-until ${n(f.past_valid_until)} (${f.past_pct} %); age ${Object.entries(f.age_buckets).map(([k, v]) => `${k} ${n(v)}`).join(', ')}`);
  for (const [s, v] of Object.entries(f.by_source).sort((x, y) => y[1].open - x[1].open)) L.push(`    ${s.padEnd(16)} open ${n(v.open).padStart(8)} past ${n(v.past_valid_until).padStart(8)} (${v.past_pct} %) median age ${v.median_age_days} d`);
  L.push(`  re-read but not closed ${n(f.reread_not_closed)} ${JSON.stringify(f.reread_not_closed_by_system)}; page checks inside the lake ${n(f.lake_page_checks)}`);
  const fo = f.false_open; L.push(`  false-open proxy (${fo.measured_against}): ${fo.false_open.k} of ${fo.false_open.n} decided checks gone or closed = ${fo.false_open.p} % (95% ${fo.false_open.lower} to ${fo.false_open.upper}); unknown ${fo.unknown}`);
  const fs = r.false_open_sample;
  if (fs) { const h = fs.headline_stratified; const st = (x, lab) => `${lab} ${x.false_open_pct} % (95% ${x.lower} to ${x.upper}; covers ${x.covered_share_pct} % of ${n(x.population)} open rows)`;
    L.push(`  false-open on LAKE rows (page checks ${fs.at ?? 'n/a'}, seed ${fs.seed}; asked ${fs.n_asked}, no result ${fs.no_result}): ${st(h.all, 'overall (mostly harvested rows, so read it as an UPPER bound)')}; lower bound if every undecided page were live ${fs.lower_bound_if_unknown_is_live.false_open_pct} %`);
    L.push(`    ${st(h.corpus_registered, 'registered employers (descriptor can prove live)')}`, `    ${st(h.harvested_upper_bound, 'harvested boards, UPPER BOUND (live needs declared markup)')}`);
    L.push(`    plain sample rate, not a population rate: ${fs.sample_rate_not_population.false_open.k} of ${fs.sample_rate_not_population.decided} decided; undecided ${fs.sample_rate_not_population.undecided_pct} %`);
    for (const [k, v] of Object.entries(fs.by_age)) if (v) L.push(`    age ${k.padEnd(7)} decided ${String(v.decided).padStart(3)} false-open ${v.stratified.false_open_pct} % (${v.stratified.lower} to ${v.stratified.upper}) undecided ${v.undecided_pct} %`);
    for (const [k, v] of Object.entries(fs.by_system)) L.push(`    ${k.padEnd(16)} decided ${String(v.decided).padStart(3)} false-open ${v.stratified.false_open_pct} % (${v.stratified.lower} to ${v.stratified.upper}) undecided ${v.undecided_pct} %`); }
  if (!fs) L.push('  false-open on lake rows: no sample checked yet (dispatch the verify-market workflow of the public runner repository)');
  const cr = r.capture_recapture;
  if (cr) { L.push('', `3c UNSEEN BOARDS (capture-recapture, ${cr.crawl}, read ${cr.at?.slice(0, 10)}; second list = tenants named in the Common Crawl URL index, no employer host touched)`, `  ${cr.method}`);
    for (const [k, v] of Object.entries(cr.systems)) L.push(v.estimate == null ? `    ${k.padEnd(16)} lake ${n(v.lake_live)}; crawl lists ${n(v.crawl_tenants)}: no overlap, no estimate (the crawl does not carry this system)` : `    ${k.padEnd(16)} lake ${n(v.lake_live)} of about ${n(v.estimate)} (95% ${n(v.lower)} to ${n(v.upper)}), so about ${Math.round(100 * v.lake_live / v.estimate)} % known${v.comparable === false ? ' (a FLOOR: most crawl tenants were never probed, so dead ones inflate the estimate; not comparable with the others)' : ''}; not in lake but named by the crawl ${n(v.crawl_not_in_lake)} (candidates to probe)`); }
  else L.push('', '3c UNSEEN BOARDS: no estimate yet (node engine/market.mjs capture-cc)');
  const p = r.provenance;
  L.push('', `3 PROVENANCE (${p.definition})`, `  open ${n(p.open_rows)}; ${Object.entries(p.pct).map(([k, v]) => `${k} ${v} %`).join(', ')}; runs logged ${p.runs_logged}; complete ${p.complete_pct} %`);
  if (r.history?.present) { const h = r.history; L.push('', `3b HISTORY (append-only events)`, `  ${n(h.events)} events ${JSON.stringify(h.by_kind)}; ${n(h.backfilled)} backfilled; replay gaps ${JSON.stringify(h.replay_gaps)}`); }
  const d = r.declared_vs_read;
  L.push('', `4 DECLARED VERSUS READ (${d.measured_against})`, `  boards within 1 %: ${Object.entries(d.within_1pct_share).map(([a, v]) => `${a} ${v} %`).join(', ')}`);
  L.push(`  over a list ceiling: ${JSON.stringify(d.cap_pattern)}`); for (const g of d.largest_gaps.slice(0, 8)) L.push(`    ${g.board.slice(0, 60).padEnd(60)} ${g.kind.padEnd(15)} declared ${n(g.declared).padStart(7)} held ${n(g.held).padStart(6)}`);
  const i = r.identity;
  if (i.joins) L.push(`  joins: ${n(i.joins.joined_rows)} rows joined to another key's job_id, ${n(i.joins.without_job_id)} without a job_id; pending candidates ${JSON.stringify(i.joins.pending)}`);
  L.push('', '5 IDENTITY', `  same trailing id under two open keys (crude: ignores the employer, so one hiring system's small numbers collide; the employer-checked count is the joins line above): ${n(i.duplicate_groups)} groups, ${n(i.duplicate_extra_rows)} extra rows ${JSON.stringify(i.duplicate_pairs_by_source)}`);
  L.push(`  orphans after a route change: ${n(i.orphan_rows)} ${JSON.stringify(i.orphans_after_route_change)}; downstream keys at risk ${JSON.stringify(i.downstream)}`);
  const lo = r.location; L.push('', '6 LOCATION', `  open by box ${JSON.stringify(lo.open_by_box)}; unclear by source ${Object.entries(lo.by_source).sort((a, b) => b[1].unclear - a[1].unclear).slice(0, 8).map(([s, v]) => `${s} ${n(v.unclear)}`).join(', ')}; ${lo.note}`);
  const ca = r.cadence; L.push('', '7 CADENCE', `  boards ${n(ca.boards)}, with etag ${n(ca.with_etag)}, with list fingerprint ${n(ca.with_list_fingerprint)}, attempts logged ${n(ca.board_attempts)}; ${ca.change_history}`);
  const k = r.known_unknowns;
  L.push('', '8 KNOWN UNKNOWNS', `  not readable: ${Object.entries(k.not_readable).map(([s, v]) => `${s} ${n(v.boards)}`).join(', ')}; unverified addresses ${n(k.unverified_addresses)}; empty ${n(k.empty_boards)}`);
  L.push(`  held but unconfirmed (no read inside ${r.freshness.valid_hours} h): ${n(k.held_unconfirmed_boards)} boards, ${n(k.held_unconfirmed_rows)} rows ${JSON.stringify(Object.fromEntries(Object.entries(k.held_unconfirmed).map(([a, v]) => [a, v.rows])))}`);
  const rc = r.recall; const one = (lab, x) => `  ${lab}: n ${x.n}; in lake ${x.in_lake} (${x.lake_recall.p} %, 95% ${x.lake_recall.lower} to ${x.lake_recall.upper}); in our stored lists ${x.in_seen} (${x.stored_recall.p} %); seen by us before the hand-off ${x.seen_by_us_before}; handed after the lake began ${x.after_lake_start} (in lake ${x.after_lake_start_in_lake})\n    the ${x.n - x.in_lake} not held: closed by our record ${x.closed_by_record}, closed by a page check ${x.closed_by_check}, NOT EXPLAINED ${x.unexplained.length}${x.unexplained.length ? `: ${x.unexplained.slice(0, 40).join(', ')}` : ''}`;
  L.push('', `9 RECALL (${rc.measured_against})`, one('handed links (closest to independent)', rc.inbox), one('applications (not independent)', rc.pipeline), ...(rc.lists ? [one('jobs on the saved lists (found by the sweep)', rc.lists)] : []), `  ${rc.caveat}`);
  const ke = r.known_employers; if (ke) { L.push('', `10 THE EMPLOYERS EVERYBODY KNOWS (names written down without looking at the lake): ${ke.held} of ${ke.names} held; not looked at ${ke.unexplained.length} (must be 0)`);
    for (const st of ['waiting', 'owed', 'closed']) { const xs = ke.explained.filter(x => x.state === st); if (xs.length) L.push(`  ${st} ${xs.length}: ${xs.map(x => x.name).join(', ')}`); }
    for (const x of ke.unexplained) L.push(`  NOT LOOKED AT ${x.name}: ${x.jobs} open jobs ${x.boards.join('; ')}`); }
  L.push('', `CHECKS ${JSON.stringify(r.checks)}`);
  return L.join('\n');
}

export async function main(argv = process.argv.slice(2)) {
  const opt = n => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : null; };
  const flag = n => argv.includes(`--${n}`);
  const lake = opt('lake'); if (!lake || !existsSync(lake)) { console.error('usage: node engine/lake-integrity.mjs --lake <lake.sqlite> [--now <iso>] [--json] [--write]'); return 2; }
  const nowISO = opt('now') ?? new Date().toISOString();
  const db = new DatabaseSync(lake, { readOnly: true });
  const inputs = await loadInputs(); inputs.lakeLabel = { label: opt('label') ?? basename(lake), sweep_at: inputs.sweepAt };
  const outJson = join(DATA, 'market', 'integrity.json');
  const previous = readJson(outJson);
  const report = buildIntegrityReport(db, inputs, { nowISO, previous });
  db.close();
  if (flag('json')) process.stdout.write(JSON.stringify(report, null, 2) + '\n'); else console.log(printReport(report));
  // check BEFORE writing: a report whose own counters disagree must never become tomorrow's "previous" (red team 2026-12-20)
  if (Object.values(report.checks).some(v => v === false)) { console.error(`the report's own counters disagree, nothing written: ${JSON.stringify(report.checks)}`); return 5; }
  if (flag('write')) { writeJsonAtomicSync(outJson, report); writeFileAtomicSync(join(DATA, 'market', 'integrity.md'), renderIntegrityPage(report)); console.log(`wrote ${outJson} and integrity.md`); }
  return 0;
}

if (isEntrypoint(import.meta.url)) runAsCommand(main);

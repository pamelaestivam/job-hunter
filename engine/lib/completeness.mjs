/**
 * completeness.mjs: the completeness dial (docs/36 section 5.5). One pure function that computes the six layers of docs/36 section 2
 * from what a sweep already holds: its per-employer results (health.per_company), the request log (health.net), the held corpus
 * counters, the published rows (jobs.json) and, for L1, the board sweep (data/universe/board-sweep.json).
 *
 * It never fails a build: a red completeness number is a statement about the market's reach, not a broken build. Layers that cannot
 * be computed from the inputs are reported as null with the reason, never as zero.
 *
 * Inputs (all plain data, so the function is a pure value):
 *   results   health.per_company: one record per employer { company, ok, truncated, skipped, incremental, term_accounting, ... }
 *   registry  the registry companies [{ id, ats, host, token, site, ... }]
 *   net       health.net: { <host>: { requests, ok, http_429, ... } }
 *   jobs      the published rows [{ key, description, company_id, geo, ... }]
 *   held      health.held_corpus { held, by_company }
 *   health    the rest of health (in_box, ambiguous, out_of_box)
 *   universe  board-sweep.json results (or null)
 *   minBody   the description floor (engine/lib/openings.mjs MIN_BODY)
 */
import { boardKey } from './ats-fingerprint.mjs';
import { WHOLE_BOARD_ATS } from './remote-criteria.mjs';

const pct = (n, d) => (d > 0 ? Math.round((1000 * n) / d) / 10 : null);
/** wd5 from x.wd5.myworkdayjobs.com; null when the host is not a Workday host. */
export function workdayCluster(host) {
  const m = /\.(wd\d+)\.(?:myworkdayjobs|myworkdaysite)\.com$/i.exec(String(host ?? ''));
  return m ? m[1].toLowerCase() : null;
}

/** Was this employer read in full or by an incremental route, this run? Mirrors scout's own predicate: ok, not partial, not skipped. */
export const answeredInFull = r => {
  if (!(r?.ok && !r.skipped && (!r.truncated || r.incremental))) return false;
  // Held rows confirmed by their own pages while the list and the sitemap were refused: some rows were re-read, the board was not.
  if (r.read_route === 'held_page_confirm') return false;
  // A sitemap that answered while every job page was refused, skipped or past the budget read NOTHING: it is not "reached".
  const c = r.counters ?? r.sitemap_route ?? null;
  if (r.incremental && c && /sitemap/.test(String(r.read_route ?? '')) && (c.pages_read ?? 0) === 0 && (c.not_due ?? 0) === 0
    && ((c.refused ?? 0) + (c.skipped_for_cooldown ?? 0) + (c.over_budget ?? 0) + (c.failed ?? 0)) > 0) return false;
  return true;
};

/**
 * The route an employer was read by, from the registry row and its result: `unread` (did not answer), `sitemap`, `incremental`,
 * `whole_list` (a system that returns its whole board in one read), `no_words` (a search run with an empty term, so the vocabulary
 * did not limit it), or `words` (the search terms limited the read, so a posting outside them can be missing).
 */
export function readRoute(company, result) {
  if (!result || !result.ok || result.skipped) return 'unread';
  if (result.incremental) return 'incremental';
  if (/sitemap|jsonld/i.test(String(company?.ats ?? '')) || company?.descriptor?.sitemap) return 'sitemap';
  if (WHOLE_BOARD_ATS.includes(company?.ats)) return 'whole_list';
  const terms = result.term_accounting?.per_term ?? [];
  if (terms.length && terms.every(t => !t.term)) return 'no_words';
  return 'words';
}

export function computeCompleteness({ results = [], registry = [], net = {}, jobs = [], held = null, health = {}, universe = null, minBody = 400 } = {}) {
  const byCompany = new Map(registry.map(c => [c.id, c]));
  const resultOf = new Map(results.map(r => [r.company, r]));
  const employers = registry.filter(c => !c.merged_into && !c.terminal);

  // L2 Reached
  const reached = employers.filter(c => answeredInFull(resultOf.get(c.id)));
  const L2 = { reached: reached.length, employers: employers.length, pct: pct(reached.length, employers.length) };

  // L2w Workday, per cluster. An employer is ANSWERED when its host answered at least one request in health.net (the request log is the
  // authority: a lane that read three pages and was then refused has answered). An employer whose host has no entry in the log was not asked this run, so it is not answered.
  const wd = employers.filter(c => c.ats === 'workday');
  const hostOf = c => String(c.host ?? '').toLowerCase();
  const answeredWd = c => (net[hostOf(c)]?.ok ?? 0) > 0;
  const clusters = {};
  for (const c of wd) {
    const k = workdayCluster(c.host) ?? 'other';
    clusters[k] ??= { employers: 0, answered: 0 };
    clusters[k].employers++;
    if (answeredWd(c)) clusters[k].answered++;
  }
  for (const v of Object.values(clusters)) v.pct = pct(v.answered, v.employers);
  const wdAnswered = wd.filter(answeredWd).length;
  // The contract of WP1: L2w equals the number of Workday hosts with at least one answered request in health.net, counted from the same run.
  const wdHosts = new Set(wd.map(hostOf));
  const netHosts = Object.entries(net).filter(([h, v]) => wdHosts.has(h.toLowerCase()) && (v.ok ?? 0) > 0).length;
  const resultsOk = wd.filter(c => { const r = resultOf.get(c.id); return r?.ok && !r.skipped; }).length;
  const L2w = { answered: wdAnswered, employers: wd.length, pct: pct(wdAnswered, wd.length), by_cluster: clusters, hosts_with_an_answered_request: netHosts, answered_hosts: new Set(wd.filter(answeredWd).map(hostOf)).size, employers_with_a_complete_result: resultsOk };

  // L3 Recall, per platform by route
  const L3 = { by_platform: {}, word_limited: [] };
  for (const c of employers) {
    const r = resultOf.get(c.id);
    const route = readRoute(c, r);
    const p = (L3.by_platform[c.ats ?? 'unknown'] ??= {});
    p[route] = (p[route] ?? 0) + 1;
    if (route === 'words') L3.word_limited.push(c.id);
  }

  // L4 Located
  const inBox = health.in_box ?? null, ambiguous = health.ambiguous ?? null;
  const L4 = { in_box: inBox, ambiguous, unsettled_pct: inBox !== null && ambiguous !== null ? pct(ambiguous, inBox + ambiguous) : null };

  // L5 Described
  const described = jobs.filter(j => String(j.description ?? '').length >= minBody).length;
  const L5 = { described, rows: jobs.length, pct: pct(described, jobs.length), floor: minBody, undescribed: jobs.filter(j => String(j.description ?? '').length < minBody).length };

  // L6 Fresh: held rows split into those held by design (an incremental route) and those held for any other reason
  let L6 = { held: null, rows: jobs.length, note: 'no held-corpus counters in this run' };
  if (held && Number.isFinite(held.held)) {
    const inc = new Set(results.filter(r => r.incremental).map(r => r.company));
    let heldIncremental = 0;
    for (const [id, n] of Object.entries(held.by_company ?? {})) if (inc.has(id)) heldIncremental += n;
    L6 = { held: held.held, held_by_incremental_route: heldIncremental, held_other: held.held - heldIncremental, rows: jobs.length, pct_other: pct(held.held - heldIncremental, jobs.length) };
    // With row provenance (WP3) the split is by the reason each row states: `incremental_not_due` is fresh by definition and is
    // counted on its own, the other reasons are the stale ones.
    if (held.by_reason && typeof held.by_reason === 'object') {
      const nd = held.by_reason.incremental_not_due ?? 0;
      L6 = { ...L6, by_reason: held.by_reason, held_incremental_not_due: nd, held_stale: held.held - nd, pct_stale: pct(held.held - nd, jobs.length) };
    }
  }

  // L1 Known: track-matching in-box postings on registry boards / on all known boards. Matching method: the board key (ats:token, or
  // workday:host/site) OR the employer id equal to the board's token, so an employer whose registry row names another token still counts.
  let L1 = { value: null, note: 'no board sweep available' };
  if (universe && typeof universe === 'object') {
    const keys = new Set(registry.map(boardKey).filter(Boolean));
    // The sweep names a Workday board workday:<tenant>|<cluster>|<site>; boardKey() names it workday:<host>/<site>. Add the sweep's form.
    for (const c of registry) if (c.ats === 'workday' && c.host && c.site) { const [t, cl] = String(c.host).toLowerCase().split('.'); keys.add(`workday:${t}|${cl}|${c.site}`); }
    // An employer id equal to a board token counts only on the SAME hiring system: an unrelated board that happens to share a name must not be credited.
    const idAts = new Map(registry.map(c => [c.id, c.ats]));
    let onRegistry = 0, onAll = 0;
    for (const [k, v] of Object.entries(universe)) {
      if (v?.status !== 'read' || !(v.in_box_kept > 0)) continue;
      onAll += v.in_box_kept;
      const token = k.slice(k.indexOf(':') + 1);
      if (keys.has(k) || (idAts.has(token) && idAts.get(token) === k.slice(0, k.indexOf(':')))) onRegistry += v.in_box_kept;
    }
    L1 = { registry_boards: onRegistry, all_boards: onAll, pct: pct(onRegistry, onAll), method: 'board key, or an employer id equal to the board token on the same hiring system' };
  }

  return {
    layers: { L1, L1b: { value: null, note: 'not measured: needs a control sample of named employers (docs/36 section 2)' }, L2, L2w, L3, L4, L5, L6 },
  };
}

/** Layers whose percentage fell by more than `points` against the previous run: [{ layer, was, now }]. L2 and L6 are the ones docs/36 names. */
export function degradedLayers(now, previous, points = 10) {
  const out = [];
  const a = now?.layers, b = previous?.layers;
  if (!a || !b) return out;
  if (a.L2?.pct != null && b.L2?.pct != null && b.L2.pct - a.L2.pct > points) out.push({ layer: 'L2', was: b.L2.pct, now: a.L2.pct });
  // With stated reasons (WP3) the stale share is the one that matters; before them, the old split.
  const [na, nb] = a.L6?.pct_stale != null && b.L6?.pct_stale != null ? [a.L6.pct_stale, b.L6.pct_stale] : [a.L6?.pct_other, b.L6?.pct_other];
  if (na != null && nb != null && na - nb > points) out.push({ layer: 'L6', was: nb, now: na });
  return out;
}

/** One line per layer, for `coverage.mjs --layers`. */
export function renderLayers(c) {
  const L = c.layers, f = v => (v == null ? 'n/a' : `${v}%`);
  const lines = [];
  lines.push(`L1  known      ${L.L1.pct != null ? `${f(L.L1.pct)} (${L.L1.registry_boards} of ${L.L1.all_boards} track-matching in-box postings are on registry boards; ${L.L1.method})` : L.L1.note}`);
  lines.push(`L1b unknown    ${L.L1b.note}`);
  lines.push(`L2  reached    ${f(L.L2.pct)} (${L.L2.reached} of ${L.L2.employers} employers read in full or incrementally)`);
  lines.push(`L2w workday    ${f(L.L2w.pct)} (${L.L2w.answered} of ${L.L2w.employers}; hosts with an answered request in the request log: ${L.L2w.hosts_with_an_answered_request})`);
  for (const [k, v] of Object.entries(L.L2w.by_cluster).sort()) lines.push(`      ${k.padEnd(8)} ${v.answered} of ${v.employers} (${f(v.pct)})`);
  for (const [p, routes] of Object.entries(L.L3.by_platform).sort()) lines.push(`L3  ${p.padEnd(16)} ${Object.entries(routes).map(([r, n]) => `${r} ${n}`).join(', ')}`);
  lines.push(`L3  word-limited employers: ${L.L3.word_limited.length}${L.L3.word_limited.length ? ' (' + L.L3.word_limited.slice(0, 12).join(', ') + (L.L3.word_limited.length > 12 ? ', ...' : '') + ')' : ''}`);
  lines.push(`L4  located    ${L.L4.ambiguous ?? 'n/a'} unclear of ${L.L4.in_box ?? 'n/a'} in box`);
  lines.push(`L5  described  ${f(L.L5.pct)} (${L.L5.described} of ${L.L5.rows} rows carry at least ${L.L5.floor} characters; ${L.L5.undescribed} do not)`);
  lines.push(`L6  fresh      ${L.L6.held == null ? L.L6.note : `${L.L6.held} held: ${L.L6.held_by_incremental_route} by an incremental route, ${L.L6.held_other} for another reason (${f(L.L6.pct_other)} of rows)`}`);
  return lines.join('\n');
}

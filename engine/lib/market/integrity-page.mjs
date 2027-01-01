/**
 * The two-minute integrity page (deliverable D): the five numbers, what moved, and what is owed, in plain words. Rendered from the
 * integrity report alone (engine/lib/market/integrity.mjs) so the page can never say something the numbers do not.
 */
const n = x => (x == null ? 'not measured' : typeof x === 'number' ? x.toLocaleString('en-US') : String(x));

export function renderIntegrityPage(r) {
  const L = [];
  L.push(`# Market lake integrity, ${r.generated_at.slice(0, 10)}`, '');
  L.push(`Measured on lake \`${r.lake.label ?? ''}\` (${n(r.lake.rows)} rows, ${n(r.lake.open)} open) and the board sweep of ${String(r.lake.sweep_at ?? '').slice(0, 10)}. Command: \`node engine/lake-integrity.mjs --lake <file> --write\`. Design: \`docs/46-lake-integrity.md\`.`, '');
  const cl = r.clear;
  if (cl) {
    L.push('## Is every open row accounted for?', '', `${n(cl.open)} open rows. Explained: ${n(cl.explained)} (${cl.explained_pct} %); not explained: ${n(cl.not_explained)}. Confirmed by a read or a live page in the last ${cl.valid_hours} hours (or waiting for a second read): ${n(cl.confirmed)} (${cl.confirmed_pct} %). Target: 100 % explained always, 100 % confirmed.`, ...(r.identity?.joins?.open_joined_rows ? ['', `${n(cl.open - r.identity.joins.open_joined_rows)} different jobs: ${n(r.identity.joins.open_joined_rows)} of the open rows are the same job on a second address of the same employer.`] : []), '', '| Class | Rows |', '|---|---|');
    for (const [k, v] of Object.entries(cl.classes).sort((a, b) => b[1] - a[1])) L.push(`| ${k.replace(/_/g, ' ')} | ${n(v)} |`);
    L.push('');
  }
  L.push('## The five numbers', '', '| Number | Now | Moved | Target |', '|---|---|---|---|');
  for (const h of r.headline) L.push(`| ${h.label} | ${n(h.value)}${h.unit === '%' ? ' %' : ` ${h.unit}`}${h.interval ? ` (95 percent interval ${h.interval[0]} to ${h.interval[1]}, n ${h.n})` : ''} | ${h.moved == null ? 'first run' : h.moved} | ${h.target ?? 'owners to set'} |`);
  const c = r.conservation; const f = r.freshness; const k = r.known_unknowns; const i = r.identity;
  L.push('', '## What the numbers say, in plain words', '');
  L.push(`- The board sweep's ${n(c.sweep_count)} is not a count of postings read: ${n(c.sweep_declared_only)} of it is boards' own declared totals (Workday and SmartRecruiters), read one page deep.`);
  L.push(`- Against those counts (the old measure, the 2026-11-23 sweep) the lake is short by ${n(c.deficit)} rows. ${n(c.deficit_named_uncounted)} of that has a name but no counter (Workday: the harvest reads only in-box and US-remote location values); ${n(c.deficit_unexplained)} has no name at all.`);
  const ba = r.board_accounting;
  if (ba) L.push(`- Each board against its OWN latest read: the lake is short by ${n(ba.gap)} rows. A measured window or a held close explains ${n(ba.explained_by_window_or_hold)}; ${n(ba.unexplained)} are not explained, of which ${n(ba.complete_read_short)} come from reads called complete that hold fewer rows than declared (or, for a list that could not be parsed, than the sweep counted). By reason: ${Object.entries(ba.by_reason).sort((a, b) => b[1].rows - a[1].rows).map(([k, v]) => `${k.replace(/_/g, ' ')} ${n(v.rows)} rows on ${n(v.boards)} boards`).join('; ')}.`);
  const hl = r.hidden_limits;
  if (hl) L.push(`- Lists that may stop at a limit nobody knew of: ${hl.shared.filter(s => !s.explained).map(s => `${n(s.boards)} ${s.system} boards hold exactly ${n(s.rows)} jobs (about ${s.beside} at the sizes beside it)`).join('; ') || 'no size is shared by too many boards'}.${hl.round.length ? ` Single boards at a round number, to compare with the employer's own page: ${hl.round.slice(0, 8).map(x => `${x.board} ${n(x.rows)}`).join(', ')}.` : ''}`);
  const hv = r.harvest_run;
  if (hv && hv.boards_planned == null) L.push(`- The last harvest's summary (run ${hv.run ?? 'unknown'}) was written before skipped boards were counted (2026-12-22), so it cannot say how many boards it skipped; it asked ${n(hv.boards_tried)}.`);
  else if (hv) L.push(`- The last harvest planned ${n(hv.boards_planned)} boards, asked ${n(hv.boards_tried)}, skipped ${n(hv.boards_skipped_cooldown)} because a cluster was cooling down${hv.clusters_stopped?.length ? ` (stopped: ${hv.clusters_stopped.join(', ')})` : ''},${hv.boards_walled != null ? ` did not ask ${n(hv.boards_walled)} whose tenant refused every request,` : ''} and did not reach ${n(hv.not_reached)} before its time budget.${hv.requeued_429 != null ? ` ${n(hv.requeued_429)} boards answered 429 were asked once more later in the run, and ${n(hv.retried_429_answered)} of them answered.` : ''}`);
  L.push(`- ${n(f.past_valid_until)} of ${n(f.open)} open rows (${f.past_pct} percent) were not listed by any read in the last ${f.valid_hours} hours. They are held, not proven open.`);
  L.push(`- ${n(f.reread_not_closed)} open rows belong to a board that a later read listed without them; the merge left them open.`);
  L.push(`- The employer's own page, on the registry corpus, says ${f.false_open.false_open.p} percent of decided checks were gone or closed (${f.false_open.false_open.k} of ${f.false_open.false_open.n}). Her corpus checks touch ${n(f.lake_page_checks)} lake-only rows; the lake's own sampled page check is under Outside truth below.`);
  L.push(`- ${n(i.duplicate_extra_rows)} open rows are a second copy of a requisition already held under another key; ${n(i.orphan_rows)} open rows are left on an old route after a route change.`);
  L.push(`- Known unknowns: ${n(k.held_unconfirmed_boards)} boards (${n(k.held_unconfirmed_rows)} rows) are held without a read inside the bar; ${Object.entries(k.not_readable).map(([s, v]) => `${n(v.boards)} ${s.replace(/_/g, ' ')}`).join(', ')}; ${n(k.unverified_addresses)} addresses never answered as a board; ${n(k.empty_not_asked_again?.boards)} boards that were once empty or failed have not been asked again for two weeks, so jobs they posted since are missing.`);
  L.push(`- Recall on links a person handed us: the lake holds ${r.recall.inbox.in_lake} of ${r.recall.inbox.n}; our stored lists hold ${r.recall.inbox.in_seen}.${r.recall.inbox.unexplained ? ` Of the rest ${n(r.recall.inbox.closed_by_record + r.recall.inbox.closed_by_check)} are closed and ${n(r.recall.inbox.unexplained.length)} are not explained.` : ''} ${r.recall.caveat}.`);
  if (r.recall.lists) L.push(`- Of ${n(r.recall.lists.n)} jobs on the saved lists (found by another reader) the lake holds ${n(r.recall.lists.in_lake)}.`);
  const ke = r.known_employers; const at = st => ke.explained.filter(x => x.state === st).map(x => x.name);
  if (ke) L.push(`- ${n(ke.held)} of ${n(ke.names)} of the best-known employers, written down by name without looking at the lake, are held. ${at('waiting').length} wait for a hiring vendor that is offline (${at('waiting').join(', ')}), ${at('owed').length} have a site nothing here reads yet (${at('owed').join(', ')}), ${at('closed').length} do not let a reader in, and ${n(ke.unexplained.length)} nobody has looked at${ke.unexplained.length ? ` (${ke.unexplained.map(x => x.name).join(', ')})` : ''}.`);
  const fo = r.false_open_sample;
  if (fo) {
    const all = fo.headline_stratified?.all; const raw = fo.sample_rate_not_population;
    L.push('', '## Outside truth', '');
    L.push(`- Page check of ${n(fo.n_asked)} sampled open rows (seed ${fo.seed}, ${String(fo.at ?? '').slice(0, 10)}): ${n(raw?.decided)} pages could decide, ${raw?.undecided_pct} percent could not. Weighted by stratum, ${all?.false_open_pct} percent are gone or closed (interval ${all?.lower} to ${all?.upper}), but that covers only ${all?.covered_share_pct} percent of open rows; the rest sit in strata no page could decide, so this is not a bound for the whole lake.`);
    if (raw?.contradicted_by_list) L.push(`- ${n(raw.contradicted_by_list)} page answers of "gone" were overruled because the board's own list still carries the posting (the page answered for the fetch, not the job).`);
  }
  const cr = r.capture_recapture;
  if (cr?.systems) for (const [sys, v] of Object.entries(cr.systems)) if (v.comparable) L.push(`- Boards no list of ours has seen, ${sys} (two-list estimate against the Common Crawl index ${cr.crawl}): about ${n(v.unseen)} beyond the ${n(v.lake_live)} live boards we hold (estimate ${n(v.estimate)}, interval ${n(v.lower)} to ${n(v.upper)}; both lists favour well linked boards, so it leans low).`);
  L.push('', '## What is owed', '', 'The work ledger holds each item with its next action (`node engine/debt.mjs --resume`, rows beginning `lake-integrity-`).', '');
  return L.join('\n') + '\n';
}

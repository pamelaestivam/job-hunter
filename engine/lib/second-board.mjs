/**
 * The second board (docs/43, 2026-12-17): an employer's OWN careers site, on another host, publishes the same requisitions as the
 * hiring system the registry reads, and is often not behind the same challenge. When the primary read FAILS (a Workday cluster that
 * refuses this address answers HTTP 429 or, after the first refusal, "skipped: refused earlier"), the same employer is read once more
 * through its own board.
 *
 * Registry field, on the employer's row:
 *   "second_board": { "kind": "jsonld", "descriptor": { "origin": "https://careers.example.com", "sitemaps": [...], "url_pattern": "/job/", ... },
 *                     "evidence": "what was measured, with the date" }
 * `jsonld` is the sitemap plus schema.org JobPosting reader every other markup employer already uses (lib/jsonld-feed.mjs), so the
 * robots gate, the politeness lane and the incremental read log are the ones it always had. The row key is company_id:identifier, and
 * for Phenom boards the identifier IS the requisition id the primary system uses (measured 2026-12-17: Adobe R172284, Abbott 31163372,
 * HPE 1205300), so a row read here replaces the same requisition read through the primary system and nothing is counted twice.
 *
 * What it never does: it does not run when the primary read answered (a partial primary read is the primary system's own business),
 * it does not touch an employer that has no `second_board`, and it never changes the reading identity or solves a challenge.
 */

/** Whether the primary read failed in a way a second board can cover. A successful read, even an empty one, is never covered. */
export function needsSecondBoard(c, r) {
  return Boolean(c?.second_board?.descriptor) && Boolean(r) && r.ok === false;
}

/** The registry row as the markup reader sees it. The id, name and sites stay the employer's, so every key and gate is unchanged. */
export function secondBoardEntry(c) {
  const sb = c.second_board;
  return {
    ...c,
    ats: sb.kind ?? 'jsonld',
    descriptor: { kind: sb.kind ?? 'jsonld', descriptor_kind: sb.kind ?? 'jsonld', location_filter: 'client_side', ...sb.descriptor },
    primary_ats: c.ats,
  };
}

/**
 * Read the second board after a failed primary read, and say so on the result. `listJobs` is injected so this is testable offline.
 * Returns the primary result untouched when no second board applies; otherwise the second board's result with the primary failure
 * recorded (`second_board_for`), or, when the second board fails too, the PRIMARY result with the second failure attached so
 * the health record shows both reasons.
 */
export async function readSecondBoard({ c, primary, listJobs, opts = {}, log = () => {} }) {
  if (!needsSecondBoard(c, primary)) return primary;
  const entry = secondBoardEntry(c);
  const origin = entry.descriptor.origin ?? '';
  // Cold start per BOARD: an employer with history on its primary system has none on this one, and an incremental read of an unknown
  // board would see every page as unchanged and publish nothing (lib/sitemap.mjs). The read log still stops it re-reading what it read.
  const known = opts.knownUrls ?? new Set();
  let boardKnown = false;
  for (const u of known) { if (origin && String(u).startsWith(origin)) { boardKnown = true; break; } }
  const r2 = await listJobs(entry, { ...opts, hasHistory: boardKnown });
  log(`  ↪ ${c.id}: primary ${c.ats} failed (${String(primary.error ?? 'no reason').slice(0, 80)}); second board ${origin} ${r2.ok ? `${r2.jobs?.length ?? 0} postings` : `failed: ${String(r2.error ?? '').slice(0, 80)}`}`);
  if (!r2.ok) return { ...primary, second_board_error: r2.error ?? 'failed', second_board_origin: origin };
  const jobs = (r2.jobs ?? []).map(j => ({ ...j, second_board: true }));
  return { ...r2, jobs, company: c.id, second_board_for: c.ats, primary_error: primary.error ?? null, primary_status: primary.status ?? null, read_route: 'second_board' };
}

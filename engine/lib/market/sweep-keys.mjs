/**
 * The board sweep (data/universe/board-sweep.json) keys its `results` by a LOWER-CASED board name, while each entry keeps the employer's own
 * spelling in `token`, and the lake keys a board as `<ats>:<token>` with that spelling. Looking a lake board up by the sweep's key therefore
 * missed every token with a capital letter: 1,750 boards (1,106 SmartRecruiters, 614 Workday, 16 Ashby, 14 Lever; 162,607 declared postings)
 * read as "absent from the lake" in the integrity report, and the harvest's Workday plan saw no in-box count and no stored location facet for
 * the 614 Workday boards, so the scheduled in-box pass dropped them (measured 2026-12-22 on lake-merged-51047371903).
 *
 * One definition: the sweep's results re-keyed by the lake's own board name, `<ats>:<token>` exactly as the entry spells it. An entry without
 * `ats` or `token` keeps its key. Idempotent, so a caller may pass results that are already re-keyed.
 */
export function sweepByLakeBoard(results) {
  const out = {};
  for (const [k, e] of Object.entries(results ?? {})) {
    const key = e && e.ats && e.token != null ? `${e.ats}:${e.token}` : k;
    if (!(key in out) || (out[key]?.status !== 'read' && e?.status === 'read')) out[key] = e;
  }
  return out;
}

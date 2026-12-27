/**
 * remote-criteria.mjs: the ONE definition of "this employer enters the remote search" (plan 93 phases 5 and 6, ruling
 * The coach 2026-11-14: "The tier should be unchanged ... bring all companies meeting your criteria into the top 20.
 * Independent of being on tier 1 or 3.").
 *
 * Tier is a rank of the employer and is never touched here. An employer qualifies for the remote search by ANY of:
 *
 *   tier         registry tier 1 or 2 (the 2026-10-22 rule, unchanged)
 *   board_size   50 or more open postings on its own board, measured from a whole-board read (`remote-evidence.json`)
 *   notable      it appears in a named public list of notable employers (`notable-lists.json`, each list with its source)
 *   lane         its registry tracks include a starved lane: eval-analyst, trust-safety or portuguese
 *
 * `remoteBasis` returns every basis that holds, as strings the row carries (`remote_basis`) and the /top20 row shows.
 * Pure: the evidence and the lists come in as arguments; lib/registry.mjs loads them. Used by the remote registry builder
 * and by the promotion rule for remote-only employers (phase 6), so there is no second copy of the rule.
 */
import { LANES } from './lanes.mjs';

export const MIN_BOARD_POSTINGS = 50;
export const LANE_TRACKS = LANES.remoteLane;
/** Readers that return the WHOLE board in one read, so their posting count is the board's size. */
export const WHOLE_BOARD_ATS = ['greenhouse', 'lever', 'ashby', 'workable', 'smartrecruiters', 'bamboohr', 'gem', 'rippling', 'embedded', 'jobxml', 'eightfold'];

/**
 * @param {object} company a registry row
 * @param {{boards?: Record<string, {postings:number, scope?:string}>}} evidence from engine/registry/remote-evidence.json
 * @param {{lists?: Array<{name:string, source_url:string, ids:string[]}>}} notable from engine/registry/notable-lists.json
 * @returns {string[]} every basis that holds (empty means the employer does not qualify)
 */
export function remoteBasis(company, evidence = {}, notable = {}) {
  const basis = [];
  if ([1, 2].includes(company?.tier)) basis.push(`tier ${company.tier}`);
  const b = evidence?.boards?.[company?.id];
  if (b && Number.isFinite(b.postings) && b.postings >= MIN_BOARD_POSTINGS) basis.push(`board size ${b.postings}`);
  for (const l of notable?.lists ?? []) if ((l.ids ?? []).includes(company?.id)) basis.push(`listed: ${l.name}`);
  if (company?.remote_only && Array.isArray(company.remote_entry_basis)) for (const x of company.remote_entry_basis) if (!basis.includes(x)) basis.push(x);
  const lane = (company?.tracks ?? []).find(t => LANE_TRACKS.includes(t));
  if (lane && !basis.includes(`lane: ${lane}`)) basis.push(`lane: ${lane}`);
  return basis;
}

/** The board size to record for a registered employer from a health.json `per_company` entry, or null when it is not a whole-board number. */
export function boardSizeFrom(company, perCompany) {
  const bt = perCompany?.board_reported?.board_total;
  if (Number.isFinite(bt) && perCompany?.board_reported?.board_total_scope === 'whole_board') return { postings: bt, scope: 'whole_board', from: 'board_reported' };
  if (WHOLE_BOARD_ATS.includes(company?.ats) && Number.isFinite(perCompany?.count) && !perCompany?.truncated) return { postings: perCompany.count, scope: 'whole_board', from: 'count' };
  return null;
}

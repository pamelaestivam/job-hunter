/**
 * delivered.mjs: `delivered(employer)`, defined ONCE (WP-0.3 of the completeness master plan).
 *
 * Completeness work is ranked by what it delivers, not by what it reads: coverage went from 25
 * dark employers to 3 while applications stayed at zero. This is the number the CTO ranks the
 * employer queue by, and it is printed per employer by `coverage.mjs`.
 *
 *   A READING employer (anything with a board we hold): the corpus rows in the APPLY or
 *   REFERRAL band, on one of the three lead tracks (profile priority 1 to 3), first seen in the
 *   30 days up to the corpus's own `generated_at`. Measured from the artifact's clock, never the
 *   wall clock, so the same file gives the same number tomorrow.
 *
 *   A DARK employer (dark, unreachable, not attempted): the title-matched, in-box rows in its
 *   latest probe's samples. A probe returns a sample page, not the board, so this is a floor,
 *   and it says so (`basis: 'probe'`).
 *
 *   `unknown` is never silently zero. An employer with no probe samples is `unknown`; it counts
 *   as "under three" ONLY if its latest probe returned zero title-matched in-box rows, i.e. we
 *   looked and found none. With no probe at all it is `null`: we have not looked, and ranking it
 *   as nothing would be the silent absence this programme keeps paying for.
 *
 * Pure. The caller supplies the title predicate and the location classifier so this file imports
 * neither the scout nor the geo module and stays testable on literals.
 */

export const DELIVERED_WINDOW_DAYS = 30;
/** Fewer than this many delivered requisitions is the "thin" bucket the plan ranks by. */
export const DELIVERED_THIN = 3;

/** The three lead tracks by the profile's own priority numbers (1 is first). */
export function leadTracks(profile, n = 3) {
  return [...(profile?.tracks ?? [])]
    .filter(t => Number.isFinite(t.priority))
    .sort((a, b) => a.priority - b.priority)
    .slice(0, n)
    .map(t => t.id ?? t.key);
}

const READ_STATES = new Set(['reading', 'converged', 'partial', 'detail_blocked', 'empty']);

/**
 * @param {object}   input.jobs         data/jobs.json rows
 * @param {string}   input.generatedAt  data/jobs.json generated_at, the window's end
 * @param {object}   input.profile      engine/profile/<profile>.json
 * @param {object}   input.probes       data/probes/latest.json
 * @param {object}   input.states       { [employerId]: canonical state }
 * @param {Function} input.titlePasses  (title) => boolean
 * @param {Function} input.inBox        (locationStrings[]) => boolean
 * @returns {Object<string, {basis:string, value:number|null, unknown:boolean, under_three:boolean|null,
 *   apply?:number, referral?:number}>}
 */
export function deliveredByEmployer({ jobs, generatedAt, profile, probes, states, titlePasses, inBox }) {
  const lead = new Set(leadTracks(profile));
  const T = profile?.thresholds ?? {};
  const end = Date.parse(generatedAt);
  const start = end - DELIVERED_WINDOW_DAYS * 864e5;

  const corpus = {};
  for (const j of jobs ?? []) {
    const e = (corpus[j.company_id] ??= { apply: 0, referral: 0 });
    const seen = Date.parse(j.first_seen);
    if (!Number.isFinite(seen) || seen < start || seen > end) continue;
    if (!lead.has(j.fit?.track)) continue;
    const s = j.fit?.score;
    if (!Number.isFinite(s) || j.fit?.fatal) continue;
    if (s >= T.apply) e.apply++;
    else if (s >= T.apply_with_referral) e.referral++;
  }

  const probeById = {};
  for (const r of probes?.results ?? []) {
    if (!probeById[r.id] || r.source === 'registry') probeById[r.id] = r;
  }

  const out = {};
  for (const [id, state] of Object.entries(states ?? {})) {
    if (state === 'merged') continue;
    if (READ_STATES.has(state)) {
      const c = corpus[id] ?? { apply: 0, referral: 0 };
      const value = c.apply + c.referral;
      out[id] = { basis: 'corpus', value, apply: c.apply, referral: c.referral, unknown: false, under_three: value < DELIVERED_THIN };
      continue;
    }
    const pr = probeById[id];
    if (!pr) { out[id] = { basis: 'none', value: null, unknown: true, under_three: null }; continue; }
    let matched = 0, sampled = 0;
    for (const a of pr.attempts ?? []) {
      for (const s of a.samples ?? []) {
        sampled++;
        const loc = Array.isArray(s.location) ? s.location : (s.location ? [s.location] : []);
        if (titlePasses(s.title) && inBox(loc)) matched++;
      }
    }
    out[id] = {
      basis: 'probe', value: matched, sampled, unknown: sampled === 0,
      // Looked and found none is a real zero; a sample that holds rows is a floor.
      under_three: matched === 0 ? true : matched < DELIVERED_THIN,
    };
  }
  return out;
}

/** The short cell coverage.mjs prints: a number, a floor, or an honest question mark. */
export function deliveredCell(d) {
  if (!d) return '-';
  if (d.basis === 'none') return '?';
  if (d.basis === 'probe') return d.unknown ? '0 (no probe sample)' : `${d.value}+ (probe floor)`;
  return String(d.value);
}

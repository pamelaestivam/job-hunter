/**
 * lane.mjs, the ONE definition of "this role is a seat in one of her two starved lanes".
 *
 * The lanes are eval-analyst and trust-safety (profile.thresholds.rescue.tracks). Before this
 * file the answer to "is this a lane seat" was whatever track the scorer happened to pick, and
 * the scorer picks the track with the highest score after flat bonuses for employer tier and
 * track EV. So "Business Operations Analyst" at Cisco became an eval-analyst seat (title band
 * `adjacent`, zero body hits, 10 points of track bonus, 10 of employer tier) and took one of the
 * twelve rescue slots, while a real trust-and-safety seat that scored a point lower under another
 * track took none.
 *
 * LANE EVIDENCE is what the posting's TITLE says, independent of any bonus: it carries one of the lane's
 * exact or strong phrases (see the note on LANE_PHRASE_LISTS for what counts as carrying it). An `adjacent`
 * match, or a body that merely mentions the right nouns, is a guess, and a guess must not occupy a slot that
 * exists to say "trust this despite the score".
 *
 * Shared by the rescue band (scout.mjs selectRescueBand), the per-sweep lane report
 * (health.lane_report) and the offline census (engine/lane-census.mjs). Three consumers, one
 * rule, so they cannot disagree about what a lane seat is (delivery gate 3).
 */

/**
 * Evidence comes from the TITLE and only the title, judged against the lane's own exact and strong
 * phrases in the profile. Two things the first version of this rule got wrong, both measured on the
 * 2026-10-25 sweep (first live lane report):
 *
 *  - It trusted the scorer's title BAND. `reordered` is a fallback that also fires on the weakest
 *    (adjacent) phrases and on words scattered across a long title: "Data Center OFCI Quality
 *    Manager" matched `data quality`, "Business Operations Coordinator, Microsoft AI" matched
 *    `ai operations`, and the scorer's stemmer reads "research" as "search", so "Hardware Research
 *    Analyst" matched `search analyst`.
 *  - It counted body signals. The lane's body signals include "llm", "machine learning", "python",
 *    "sql", "evaluation" and "guidelines", so any AI product manager posting carries two of them. The
 *    rescue band filled with Senior Product Managers (30 of 30 rescued rows had no title evidence).
 *
 * A phrase is in a title when it appears as a whole phrase on word boundaries (NOT as a bare substring: "research analyst"
 * contains "search analyst"), or when ALL of its words
 * appear next to each other in any order ("Analyst, Quality" for `quality analyst`) after a plural-s
 * strip. Words scattered across the title do not count.
 */
export const LANE_PHRASE_LISTS = ['title_exact', 'title_strong'];

const words = s => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  .map(w => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));

/** Is `phrase` in `title` as a whole phrase, or as its words side by side in any order? */
export function phraseInTitle(title, phrase) {
  const t = String(title || '').toLowerCase();
  const p = String(phrase || '').toLowerCase().trim();
  if (!t || !p) return false;
  const esc = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`(?:^|[^a-z0-9])${esc}(?:[^a-z0-9]|$)`).test(t)) return true;
  const pw = words(p);
  const n = pw.length;
  if (n < 2) return false;
  const need = new Map();
  for (const w of pw) need.set(w, (need.get(w) ?? 0) + 1);
  // Side by side means inside ONE segment of the title: "HR Operations (AI-Driven ...)" must not read as
  // `ai operations`, and "Solution Specialist, Data Services" must not read as `data specialist`.
  for (const segment of t.split(/[,;:()\[\]|\/&\u2013\u2014]|\s-\s/)) {
    const tw = words(segment);
    for (let i = 0; i + n <= tw.length; i++) {
      const have = new Map();
      for (const w of tw.slice(i, i + n)) have.set(w, (have.get(w) ?? 0) + 1);
      if ([...need].every(([w, k]) => have.get(w) === k)) return true;
    }
  }
  return false;
}

/** The lane ids: the tracks the rescue band names. Empty means the lanes are not configured. */
export function laneIds(profile) {
  const t = profile?.thresholds?.rescue?.tracks;
  return Array.isArray(t) ? t.filter(Boolean) : [];
}

/**
 * Does this job's TITLE carry one of `trackId`'s exact or strong phrases?
 *
 * `body_hits` is reported for the reader and never counts toward `ok`.
 *
 * @returns {{ok: boolean, by: 'title'|null, title_band: 'exact'|'strong'|null, hit: string|null, body_hits: number, track_score: number|null}}
 */
export function laneEvidence(job, trackId, profile) {
  const track = (profile?.tracks ?? []).find(t => (t.id ?? t.key) === trackId);
  let band = null;
  let hit = null;
  for (const list of LANE_PHRASE_LISTS) {
    for (const ph of track?.[list] ?? []) {
      if (phraseInTitle(job?.title, ph)) { band = list.replace('title_', ''); hit = ph; break; }
    }
    if (hit) break;
  }
  const entry = (job?.fit?.tracks ?? []).find(x => x?.track === trackId);
  const bodyHits = Array.isArray(entry?.breakdown?.body?.hits) ? entry.breakdown.body.hits.length : 0;
  return {
    ok: Boolean(hit), by: hit ? 'title' : null, title_band: band, hit, body_hits: bodyHits,
    track_score: Number.isFinite(entry?.score) ? entry.score : null,
  };
}

/**
 * The lane a job belongs to for rescue purposes, or null.
 *
 * With `requireEvidence` off (the pre-2026-10-25 behaviour, kept for a profile that does not
 * ask for evidence) it is simply the winning track when that track is a lane. With it on, a
 * lane qualifies only on evidence, and a job whose winning track is NOT a lane still qualifies
 * when one of the lanes has evidence of its own: a "Senior Program Manager, Operations, Trust
 * and Safety" can score higher as product-management and is still a trust-and-safety seat.
 */
export function laneOf(job, lanes, { requireEvidence = false, profile = null } = {}) {
  if (!lanes.length) return null;
  const winner = job?.fit?.track;
  if (!requireEvidence) return lanes.includes(winner) ? winner : null;
  if (lanes.includes(winner) && laneEvidence(job, winner, profile).ok) return winner;
  for (const lane of lanes) if (laneEvidence(job, lane, profile).ok) return lane;
  return null;
}

/**
 * Every outcome a lane seat can have in one sweep. A new outcome is a new reason a seat can fail
 * to reach her, so the list is closed and the report totals must add up to the seat count.
 */
export const LANE_OUTCOMES = [
  'published',            // in the corpus at or above the review bar
  'rescued',              // shown in the rescue band
  'eligible_not_shown',   // passed every rescue test, cut by the cap
  'below_floor',          // lane evidence, in the box, but under the rescue floor
  'fatal',                // a fatal disqualifier (language, citizenship, band, ...)
  'out_of_band',          // an out-of-band level (Director, Head-of, VP)
  'deadline_passed',      // application window closed
  'declined',             // she said no
  'geo_ambiguous',        // location unclear, so it was never banded
];

/**
 * The per-sweep lane report: every scored requisition with lane evidence, and what happened to it.
 *
 * Counted on both sides (gate 4): `seats` equals the sum of `by_outcome`, and `rows` lists every
 * seat that did NOT reach her as published, by name, so the next session reads which real
 * seats are being lost and why instead of a count. `published` rows are not listed because they
 * are already in data/jobs.json.
 *
 * @param {object[]} scored     every scored job (fatal ones included)
 * @param {object}   profile
 * @param {object}   ctx        { publishedKeys, rescuedKeys, eligibleKeys, declined }
 */
export function buildLaneReport(scored, profile, { publishedKeys = new Set(), rescuedKeys = new Set(), eligibleKeys = new Set(), declined = new Set() } = {}, { maxRows = 200 } = {}) {
  const lanes = laneIds(profile);
  const rescue = profile?.thresholds?.rescue ?? {};
  const floor = Number.isFinite(rescue.floor) ? rescue.floor : 0;
  const review = profile?.thresholds?.review;
  const out = { lanes: {}, review, floor };
  for (const lane of lanes) {
    const rows = [];
    const by = Object.fromEntries(LANE_OUTCOMES.map(o => [o, 0]));
    let seats = 0;
    for (const j of scored) {
      const ev = laneEvidence(j, lane, profile);
      if (!ev.ok) continue;
      seats++;
      const outOfBand = (j.fit?.tracks ?? []).some(t => t.breakdown?.level?.out_of_band);
      let outcome;
      if (j.fit?.fatal) outcome = 'fatal';
      else if (declined.has(j.key)) outcome = 'declined';
      else if (j.geo?.verdict !== 'in_box' && !publishedKeys.has(j.key)) outcome = 'geo_ambiguous';
      else if (publishedKeys.has(j.key)) outcome = 'published';
      else if (rescuedKeys.has(j.key)) outcome = 'rescued';
      else if (eligibleKeys.has(j.key)) outcome = 'eligible_not_shown';
      else if (j.fit?.deadline_passed) outcome = 'deadline_passed';
      else if (outOfBand) outcome = 'out_of_band';
      else outcome = 'below_floor';
      by[outcome]++;
      if (outcome !== 'published') {
        rows.push({
          key: j.key, company_id: j.company_id, title: j.title,
          score: j.fit?.score ?? null, best_track: j.fit?.track ?? null,
          lane_by: ev.by, lane_title_band: ev.title_band, lane_hit: ev.hit, lane_body_hits: ev.body_hits,
          outcome,
          ...(j.fit?.fatal ? { fatal_reasons: (j.fit.fatal_reasons ?? []).slice(0, 3) } : {}),
        });
      }
    }
    rows.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    out.lanes[lane] = {
      seats,
      by_outcome: by,
      listed: Math.min(rows.length, maxRows),
      not_listed: Math.max(0, rows.length - maxRows),
      rows: rows.slice(0, maxRows),
    };
  }
  return out;
}

/**
 * The broad title net (profile.lane_watch) compiled once: one RegExp per lane plus the craft
 * exclusions. Kept here with the rest of the lane definition so the census, the sitemap slug
 * watch and any later reader compile the SAME patterns the same way.
 */
export function laneNets(profile) {
  const w = profile?.lane_watch ?? {};
  const lanes = laneIds(profile);
  const nets = Object.fromEntries(lanes.filter(l => w[l]).map(l => [l, new RegExp(w[l], 'i')]));
  return { nets, craft: w.craft_exclusions ? new RegExp(w.craft_exclusions, 'i') : null };
}

/**
 * A predicate over a title: could this be a seat in either lane, by the broad net, and is it free of
 * the craft exclusions? Used on sitemap slugs that the title prefilter DROPPED before any page was
 * fetched, so the sweep can name the ones that read like lane seats. A profile with no lane_watch
 * yields a predicate that is always false, never one that is always true.
 */
export function laneWatchFn(profile) {
  const { nets, craft } = laneNets(profile);
  const all = Object.values(nets);
  if (!all.length) return () => false;
  return title => {
    const t = String(title || '');
    if (!t || (craft && craft.test(t))) return false;
    return all.some(re => re.test(t));
  };
}

/**
 * The same net for the OTHER five tracks (profile.track_watch), so a sitemap employer's slug-dropped titles can be
 * audited for product-management and the marketing tracks the way lane_watch audits the two lanes. Returns a predicate
 * title => the first track whose broad pattern matches (and no craft exclusion), or null. A profile with no track_watch
 * yields a predicate that is always null, never one that matches everything.
 */
export function trackWatchFn(profile) {
  const w = profile?.track_watch ?? {};
  const nets = Object.entries(w).filter(([k, v]) => !k.startsWith('$') && k !== 'craft_exclusions' && typeof v === 'string')
    .map(([k, v]) => [k, new RegExp(v, 'i')]);
  const craft = w.craft_exclusions ? new RegExp(w.craft_exclusions, 'i') : null;
  if (!nets.length) return () => null;
  return title => {
    const t = String(title || '');
    if (!t || (craft && craft.test(t))) return null;
    for (const [k, re] of nets) if (re.test(t)) return k;
    return null;
  };
}

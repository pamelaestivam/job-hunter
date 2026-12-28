/**
 * top20-tables.mjs, the ONE definition of which tables a `/top20` answers with, which rows are
 * candidates for each, and whether the data under them is fresh enough to show.
 *
 * WHY THIS FILE EXISTS. `/top20` used to be one ranked list (plus an extended and a remote one),
 * and the "more entry level", "what is new this week" and "one list per track" asks were answered
 * by hand, session by session, each time with a slightly different definition of entry level and a
 * slightly different idea of how old a row may be (2026-10-17, 10-23, 10-24 and 10-29 all did it
 * differently). The coach, 2026-11-01: make those tables part of the command, for the in-box, the
 * extended box and the remote box, and make sure everything displayed is at most two days old,
 * confirmed by a runner, with the market availability complete. This module is the pure half: it
 * ranks nothing for her and judges no job description. It builds the CANDIDATE POOL of each table
 * and states, per table, whether the corpus and every candidate row clear the freshness bar. The
 * session still reads the descriptions (Step 3 of the command) and still curates.
 *
 * Definitions (each one measured, none invented):
 *   - overall:  the best by engine score. The pool is wider than the apply band on purpose.
 *   - entry:    a requisition that states a low years floor (see entryTier). "Associate" or
 *               "Specialist" in a title is NOT entry level (2026-10-17 round: zero of nine
 *               survived), so a title shape alone yields `unpriced`, which the reader must price.
 *   - recent:   posted in the last 7 days BY THE EMPLOYER'S OWN DATE. A row with no employer date
 *               is only admitted under its own label ("first seen", never "posted"), because
 *               lib/posted.mjs guarantees a date she is shown is the employer's or is labelled.
 *   - track:    the winning track, or a track the title itself carries (lib/lane.mjs
 *               laneEvidence) with a score at or above the review bar. The second clause is the
 *               one that keeps a "Program Manager, Trust and Safety" that scored higher as
 *               product-management in the trust-safety table.
 *
 * Freshness (lib/liveness.mjs MAX_AGE_HOURS = 48): a corpus whose sweep is older than the ceiling is
 * not shown at all, and a row is shown only when a runner fetched its own page inside FRESH_HOURS
 * and found it live. A row the latest sweep did not re-list is flagged `carried`, because that is
 * the honest answer to "is the market availability complete".
 */

import { FRESH_HOURS, MAX_AGE_HOURS, showable } from './liveness.mjs';
import { laneEvidence } from './lane.mjs';
import { languageSeatFor, languageName } from './language-seat.mjs';
import { formatPostedDate } from './posted.mjs';
import { campaignOf } from './campaign.mjs';
import { trackerKey, RATERS, ratingCol } from './tracker.mjs';
import { LANES } from './lanes.mjs';
import { foldTwins } from './openings.mjs';

export { FRESH_HOURS, MAX_AGE_HOURS };

const HOUR = 3600e3;
const DAY = 24 * HOUR;

/**
 * Her eight tracks in priority order (CLAUDE.md section 5). The profile owns the ids (read by lib/lanes.mjs).
 * `portuguese` (2026-11-03) is the language-gated track: a seat that STATES a Portuguese requirement (lib/language-seat.mjs).
 */
export const TRACKS = LANES.tracks;

/** The five lanes the registry under-supplies: no score floor applies to them (command Step 2). */
export const STARVED_TRACKS = LANES.top20NoFloor;

/** The cuts of one corpus, in the order they are presented. */
export const CUTS = ['overall', 'entry', 'recent', ...TRACKS.map(t => `track:${t}`), 'employers'];

/**
 * THE NO-REPEAT RULE for every table added to /top20 after 2026-11-14 (the coach: "for these new ones, do not repeat positions. I want to
 * see more relevant positions."). One function, applied to every such table: a row whose key sits in `shownKeys` is not a candidate.
 * The older tables keep their `also in` marking; they are not touched. Returns { kept, excluded } so the pool can count both sides.
 */
export function applyNoRepeat(rows, shownKeys) {
  const kept = [], excluded = [];
  for (const r of rows) (shownKeys.has(r.key) ? excluded : kept).push(r);
  return { kept, excluded };
}

/** The best position at each employer, highest cut score first (ties: the newer one). Pure. */
export function bestPerEmployer(rows, scoreOf) {
  const best = new Map();
  for (const r of rows) {
    const cur = best.get(r.company_id);
    const s = scoreOf(r);
    if (!cur || s > cur.s || (s === cur.s && String(r.posted_at ?? r.first_seen ?? '') > String(cur.r.posted_at ?? cur.r.first_seen ?? ''))) best.set(r.company_id, { r, s });
  }
  return [...best.values()].map(x => x.r);
}

/**
 * The CEILING on rows per table (owners, 2026-11-02: "Make the tables to match 20 rows for all tables. 5 is insufficient."). A
 * ceiling, not a target: a table shows every row that survived the read, up to this number, and is never padded. The pool a session
 * must read grows with it, so a bigger ceiling costs reading. The "employers" table keeps its own 30 (2026-11-14).
 */
export const TABLE_SIZES = {
  normal:   { overall: 20, entry: 20, recent: 20, track: 20, employers: 30 },
  extended: { overall: 20, entry: 20, recent: 20, track: 20, employers: 20 },
  remote:   { overall: 20, entry: 20, recent: 20, track: 20, employers: 30 },
};

/** The recent window, in days. The coach, 2026-11-01: "published in the last 7 days". */
export const RECENT_DAYS = 7;

/**
 * Where each corpus lives (`sub` is its folder under the data root, which engine/lib/store.mjs owns and
 * YOUWORK_DATA_DIR redirects, delivery gate 6), and about how long its refresh takes. Every corpus is rebuilt in the session from the
 * shared feed (lib/routes.mjs pullCommand prints the command); no workflow refreshes one since 2026-12-25 (docs/40).
 */
export const CORPORA = {
  normal: {
    id: 'normal', label: 'IN-BOX', sub: '', box: 'normal', default: true,
    refresh: { minutes: 3 },
  },
  extended: {
    id: 'extended', label: 'OUT-OF-BOX (EXTENDED BOX)', sub: 'extended', box: 'extended',
    // Off by default (the candidate, 2026-11-03: "for a typical top20 command, make the Section B blank ... don't print those tables
    // unless explicitly requested"). A /top20 builds, freshness-checks and dispatches this corpus only when it is asked for.
    default: false,
    refresh: { minutes: 3 },
  },
  remote: {
    id: 'remote', label: 'REMOTE SEATS (employers meeting the entry rule: tier 1 or 2, a board of 50 or more, a named list, or a starved lane)', sub: 'remote', box: 'remote', default: true,
    refresh: { minutes: 3 },
  },
};

/** The corpora a plain `/top20` answers with: in-box and remote. The extended box is added only on an explicit request. */
export const DEFAULT_CORPUS_IDS = Object.values(CORPORA).filter(c => c.default).map(c => c.id);

export const sizesFor = (corpusId, n = null) => {
  const s = { ...(TABLE_SIZES[corpusId] ?? TABLE_SIZES.normal) };
  if (Number.isFinite(n) && n > 0) s.overall = n;   // the N the command is given sizes every overall table
  return s;
};

export const sizeOfCut = (cut, sizes) =>
  cut === 'overall' ? sizes.overall : cut === 'employers' ? sizes.employers : cut === 'entry' ? sizes.entry : cut === 'recent' ? sizes.recent : sizes.track;

/** Hours between two instants, one decimal, or null when either is unreadable. */
export function ageHours(iso, nowMs) {
  const t = Date.parse(iso ?? '');
  if (!Number.isFinite(t) || !Number.isFinite(nowMs)) return null;
  return Math.round(((nowMs - t) / HOUR) * 10) / 10;
}

/**
 * When the EMPLOYERS behind a list were read. A list scored from the shared feed is stamped with the minute it was scored, so a feed that
 * stopped five days ago would look fresh after every refresh: the feed's own time counts, and the older of the two is the answer.
 */
export function marketReadAt(jobsDoc) {
  const [scored, read] = [jobsDoc?.generated_at, jobsDoc?.market_read_at];
  return read && Date.parse(read) < Date.parse(scored ?? '') ? read : scored;
}

/**
 * Is the corpus a list would be built from inside the ceiling?
 * An unreadable or missing `generated_at` is NOT fresh: "we cannot tell" never passes.
 */
export function corpusFreshness(generatedAt, nowMs, maxHours = MAX_AGE_HOURS) {
  const age = ageHours(generatedAt, nowMs);
  if (age == null) return { generated_at: generatedAt ?? null, age_hours: null, ok: false, over_by_hours: null, why: 'no readable generated_at, so nothing says when a runner last swept this corpus' };
  const ok = age <= maxHours;
  return {
    generated_at: generatedAt, age_hours: age, ok,
    over_by_hours: ok ? 0 : Math.round((age - maxHours) * 10) / 10,
    why: ok ? `swept ${age}h ago, inside the ${maxHours}h ceiling` : `swept ${age}h ago, ${Math.round((age - maxHours) * 10) / 10}h past the ${maxHours}h ceiling`,
  };
}

// ---------------------------------------------------------------------------------------------
// ENTRY LEVEL
// ---------------------------------------------------------------------------------------------

const ENTRY_PHRASE = /\b(?:entry[- ]level|early[- ]career|new[- ]grad(?:uate)?s?|recent graduates?|no (?:prior )?(?:work |professional )?experience (?:is )?(?:required|necessary)|[01]\s*(?:-|–|to)\s*[12]\s+years?)\b/i;
const ENTRY_TITLE = /\b(?:associate|junior|jr\.?|entry[- ]level|assistant|coordinator|apprentice|trainee|rotational|new[- ]grad(?:uate)?|graduate)\b/i;
const ENTRY_TITLE_NUMERAL = /\b(?:Analyst|Specialist|Manager|Associate|Strategist|Designer|Writer|Producer|Tutor|Editor)\s+(?:I|1)\b/;
/** A student-cohort programme. The 2026-10-24 ruling keeps these when relevant; the row says so. */
const STUDENT_COHORT = /\b(?:mba|university grad(?:uate)?s?|new college grad(?:uate)?s?|college grad(?:uate)?s?|campus|class of 20\d\d|20\d\d (?:start|cohort|class)|summer 20\d\d|rotational)\b/i;

/**
 * Where a requisition sits on the entry ladder, or null when it does not.
 *
 *   entry     a stated floor of 0 to 2 years, or the posting says "entry level" / "early career" /
 *             "1 to 2 years" and states no larger floor
 *   early     a stated floor of exactly 3 years (the 2026-10-23 and 10-24 rounds kept these when the
 *             posting offered an equivalents route; the reader checks)
 *   unpriced  an entry-SHAPED title with no stated floor at all. It is a question for the reader,
 *             never a claim, because "Associate" and "Specialist" do not mean entry level in her box
 *
 * `fit.years_required` is the engine's own read and it MISSES floors written in prose (it missed a
 * "3+ years" once), so `basis` says what the tier rests on and every entry row is read before it ships.
 */
export function entryTier(job) {
  const years = Number.isFinite(job?.fit?.years_required) ? job.fit.years_required : null;
  const title = String(job?.title ?? '');
  const body = String(job?.description ?? '');
  const studentCohort = STUDENT_COHORT.test(title) || STUDENT_COHORT.test(body.slice(0, 600));
  if (years != null) {
    if (years <= 2) return { tier: 'entry', basis: `stated floor ${years} year${years === 1 ? '' : 's'}`, student_cohort: studentCohort };
    if (years === 3) return { tier: 'early', basis: 'stated floor 3 years', student_cohort: studentCohort };
    return null;
  }
  if (ENTRY_PHRASE.test(title) || ENTRY_PHRASE.test(body)) return { tier: 'entry', basis: 'the posting says entry level or a 1 to 2 year range, no larger floor stated', student_cohort: studentCohort };
  if (ENTRY_TITLE.test(title) || ENTRY_TITLE_NUMERAL.test(title)) return { tier: 'unpriced', basis: 'entry-shaped title, no years floor stated: read the body before believing it', student_cohort: studentCohort };
  return null;
}

// ---------------------------------------------------------------------------------------------
// RECENT
// ---------------------------------------------------------------------------------------------

/**
 * Was this requisition published in the last `days` days?
 *
 * Employer date first, exact only. A floored date ("Posted 30+ Days Ago", precision at_least) is
 * never recent: it says "this old or older". A row with NO employer date is admitted only with the
 * basis `first_seen_undated`, which the table prints as "first seen", never "posted". A row WITH an
 * employer date older than the window is not recent however new our first sighting is, because
 * discovering an old posting today does not make it new. A date more than a day in the future is bad
 * data and is refused rather than believed.
 */
export function recency(job, nowMs, days = RECENT_DAYS) {
  const window = days * DAY;
  if (job?.posted_at && job.posted_at_precision !== 'at_least') {
    const t = Date.parse(job.posted_at);
    if (!Number.isFinite(t)) return { in: false, basis: null, age_days: null };
    const age = nowMs - t;
    if (age < -DAY) return { in: false, basis: null, age_days: null, note: 'posted date is in the future: ignored' };
    return { in: age <= window, basis: 'employer_date', age_days: Math.max(0, Math.round((age / DAY) * 10) / 10) };
  }
  if (!job?.posted_at) {
    const t = Date.parse(job?.first_seen ?? '');
    if (Number.isFinite(t) && nowMs - t <= window && t - nowMs <= DAY) {
      return { in: true, basis: 'first_seen_undated', age_days: Math.max(0, Math.round(((nowMs - t) / DAY) * 10) / 10) };
    }
  }
  return { in: false, basis: null, age_days: null };
}

// ---------------------------------------------------------------------------------------------
// TRACKS
// ---------------------------------------------------------------------------------------------

/**
 * Is this requisition a seat in `trackId`, and at what score on THAT track?
 * The winning track, or a track the TITLE carries (exact or strong phrase) whose own score clears
 * the review bar, so a seat that scored higher under another track is not lost to this table.
 */
export function trackMembership(job, trackId, { profile = null, reviewBar = 41 } = {}) {
  const entry = (job?.fit?.tracks ?? []).find(x => x?.track === trackId);
  // A LANGUAGE-GATED track (portuguese) is a seat because the posting STATES the language requirement, not because the
  // title or the score says so. Read the scorer's detection when the row carries it; otherwise run the same detector over
  // the stored title and description, so a corpus scored before the track existed still fills the table (a re-sweep only
  // refreshes the label). The seat's score is its function track's, which is what the language entry inherits.
  const gate = (profile?.tracks ?? []).find(t => (t.id ?? t.key) === trackId)?.requires_language;
  if (gate) {
    const seat = job?.fit?.languages?.[gate] ?? languageSeatFor(gate, job?.title, job?.description, profile);
    if (seat?.required) {
      const score = Number.isFinite(entry?.score) && entry.score > 0 ? entry.score : (job?.fit?.score ?? null);
      return { member: true, basis: `requires ${languageName(gate, profile)}${seat.kind === 'alternative' ? ' (one of two accepted languages)' : ''}`, score, language: { ...seat, id: gate } };
    }
    if (job?.fit?.track === trackId) return { member: true, basis: 'winning track', score: job.fit.score };
    return { member: false, basis: null, score: null };
  }
  if (job?.fit?.track === trackId) return { member: true, basis: 'winning track', score: job.fit.score };
  if (entry && Number.isFinite(entry.score) && entry.score >= reviewBar && profile && laneEvidence(job, trackId, profile).ok) {
    return { member: true, basis: 'title carries this track, scored higher as another', score: entry.score };
  }
  return { member: false, basis: null, score: entry?.score ?? null };
}

// ---------------------------------------------------------------------------------------------
// THE POOL
// ---------------------------------------------------------------------------------------------

/**
 * The office column. A posting lists many places in the employer's order, and for a multi-office seat the one that
 * makes it hers is often not first (2026-11-06: a posting listed Pittsburgh, then Mountain View, and the table
 * showed Pittsburgh for a seat that is in her box because of Mountain View). So the places that matched the commute
 * box come first, then the rest in the employer's order, three at most.
 */
export const officeOf = (job) => {
  const loc = Array.isArray(job?.location) ? job.location : [job?.location].filter(Boolean);
  const cities = (job?.geo?.matched ?? []).map(c => String(c).toLowerCase()).filter(Boolean);
  const inBox = cities.length ? loc.filter(l => cities.some(c => String(l).toLowerCase().includes(c))) : [];
  const rest = loc.filter(l => !inBox.includes(l));
  return [...inBox, ...rest].slice(0, 3).join(' | ');
};

function describeRow(job, ctx) {
  const { liveness, seen, pipeline, tracker, nowMs, tierOf } = ctx;
  const nowISO = new Date(nowMs).toISOString();
  const verdict = showable(job.key, liveness, { nowISO, row: job });
  const checked = (liveness?.checks ?? liveness ?? {})[job.key]?.checked_at ?? null;
  const confirmed = seen?.[job.key]?.last_confirmed ?? seen?.[job.key]?.last_seen ?? null;
  const listedAge = ageHours(confirmed, nowMs);
  const campaign = campaignOf(pipeline?.[job.key], nowISO);
  const tk = tracker?.get(trackerKey(job.pick_id)) ?? null;
  const flags = [];
  if (!verdict.ok) flags.push(`needs-page-check:${verdict.state}`);
  if (listedAge == null || listedAge > MAX_AGE_HOURS) flags.push('carried');
  if (job.geo?.verdict && job.geo.verdict !== 'in_box') flags.push(`location-${job.geo.verdict}`);
  if (campaign && !campaign.unreadable && campaign.disposition !== 'open') flags.push(`already-${campaign.disposition}`);
  if (tk?.rated) flags.push('on-tracker-rated');
  else if (tk) flags.push('on-tracker');
  return {
    pick_id: job.pick_id, key: job.key, company: job.company, company_id: job.company_id, title: job.title,
    office: officeOf(job), geo: job.geo?.verdict ?? null, track: job.fit?.track ?? null, engine_score: job.fit?.score ?? null,
    years_required: job.fit?.years_required ?? null,
    posted: job.posted_at ? formatPostedDate(job.posted_at, job.posted_at_precision) : null,
    first_seen: (job.first_seen ?? '').slice(0, 10) || null,
    registry_tier: tierOf ? (tierOf(job.company_id) ?? job.tier ?? null) : (job.tier ?? null),
    // why this employer is in the remote search at all (plan 93 section 6): tier, board size, a named list or a lane
    remote_basis: Array.isArray(job.remote_basis) ? job.remote_basis : null,
    verdict: { ok: verdict.ok, state: verdict.state, checked_at: checked, age_hours: ageHours(checked, nowMs) },
    listed_by_sweep_hours_ago: listedAge,
    apply_url: job.apply_url,
    flags,
  };
}

/**
 * Build every table's candidate pool for ONE corpus.
 *
 * @param {object} a
 * @param {'normal'|'extended'|'remote'} a.corpusId
 * @param {object} a.jobsDoc       parsed jobs.json
 * @param {object} a.liveness      parsed liveness.json
 * @param {object} [a.seen]        parsed seen.json (the sweep's last_confirmed per key)
 * @param {object} [a.pipeline]    parsed pipeline.json
 * @param {Map}    [a.tracker]     trackerKey -> {rated}
 * @param {object} [a.profile]     engine/profile/<profile>.json
 * @param {number} a.nowMs
 * @param {number} [a.n]           the N the command was given
 * @param {number} [a.depth]       pool = depth x table size (default 3: room for the reader to kill)
 * @param {(id:string)=>number|null} [a.tierOf]   registry tier of an employer id
 */
export function buildCorpusReport({ corpusId, jobsDoc, liveness, seen = {}, pipeline = {}, tracker = new Map(), profile = null, nowMs, n = null, depth = 3, tierOf = null }) {
  const sizes = sizesFor(corpusId, n);
  const reviewBar = jobsDoc?.thresholds?.review ?? 41;
  // The EXTENDED section is the OUT-OF-BOX table. The extended corpus is a superset: it also holds every
  // ordinary in-box role (geo.tier 'core'), which belongs to the in-box section and would otherwise be shown
  // twice and mislabelled. Only rows her normal box rejects (geo.tier 'extension') are candidates here.
  // Found 2026-11-02: 11 of 14 rows read for the first extended section were in-box roles.
  const wantsExtensionOnly = corpusId === 'extended';
  // One job listed by two companies of one group is one row (lib/openings.mjs); the copy she already works on wins.
  const { rows } = foldTwins((jobsDoc?.jobs ?? []).filter(j => j?.fit && !j.fit.fatal && (!wantsExtensionOnly || j.geo?.tier === 'extension')), { mine: j => Boolean(pipeline?.[j.key]) });
  const ctx = { liveness, seen, pipeline, tracker, nowMs, tierOf };

  const cuts = {};
  // `rankOf` orders the pool (it may add a tier bonus); `shownOf` is the score printed beside the
  // row, which is always a real engine score and never the bonus.
  const add = (cutId, candidates, shownOf, rankOf = shownOf, { whole = false } = {}) => {
    const size = sizeOfCut(cutId.startsWith('track:') ? 'track' : cutId, sizes);
    const ranked = candidates
      .map(c => ({ c, rank: rankOf(c), s: shownOf(c) }))
      .sort((a, b) => (b.rank - a.rank) || String(b.c.posted_at ?? b.c.first_seen ?? '').localeCompare(String(a.c.posted_at ?? a.c.first_seen ?? '')))
      .slice(0, whole ? candidates.length : size * depth);
    // A programme posted once per language ("Data Labeling Associate - French Speakers") shares one
    // body. The reader reads one member and applies it to the family; the 2026-10-24 ruling still
    // ranks each member on its own fit, so nothing is collapsed here, only counted.
    const familyOf = c => `${c.company_id}|${String(c.title ?? '').replace(/\s+/g, ' ').split(/\s[-\u2013]\s|,\s|\s\(/)[0].trim().toLowerCase()}`;
    const famSize = new Map();
    for (const { c } of ranked) famSize.set(familyOf(c), (famSize.get(familyOf(c)) ?? 0) + 1);
    cuts[cutId] = {
      table_size: size, eligible: candidates.length,
      pool: ranked.map(({ c, s }) => ({ ...describeRow(c, ctx), cut_score: s, family_size: famSize.get(familyOf(c)), ...extraFor(cutId, c) })),
    };
  };
  const extraFor = (cutId, c) => {
    if (cutId === 'entry') { const e = entryTier(c); return { entry: e }; }
    if (cutId === 'recent') { const r = recency(c, nowMs); return { recent: r }; }
    if (cutId.startsWith('track:')) {
      const m = trackMembership(c, cutId.slice(6), { profile, reviewBar });
      // The language the seat names, so the reader sees "Portuguese (Portugal)" before opening the posting.
      return { track_basis: m.basis, ...(m.language ? { language: { id: m.language.id, where: m.language.where, kind: m.language.kind, variant: m.language.variant, quote: m.language.quote } } : {}) };
    }
    return {};
  };
  const aboveBar = (j) => (j.fit.score ?? 0) >= reviewBar;

  add('overall', rows.filter(aboveBar), j => j.fit.score);
  add('entry', rows.filter(j => aboveBar(j) && entryTier(j)), j => j.fit.score, j => {
    const t = entryTier(j).tier;
    // entry outranks early outranks unpriced BEFORE score: a priced entry seat is worth a read first.
    return (t === 'entry' ? 200 : t === 'early' ? 100 : 0) + j.fit.score;
  });
  // An employer-dated row outranks a first-seen-only row, because one of them says "posted" truthfully.
  add('recent', rows.filter(j => aboveBar(j) && recency(j, nowMs).in), j => j.fit.score,
    j => j.fit.score + (recency(j, nowMs).basis === 'employer_date' ? 100 : 0));
  for (const t of TRACKS) {
    const starved = STARVED_TRACKS.includes(t);
    const members = rows.map(j => ({ j, m: trackMembership(j, t, { profile, reviewBar }) }))
      .filter(x => x.m.member && (starved || x.m.score >= reviewBar));
    const scoreByKey = new Map(members.map(x => [x.j.key, x.m.score]));
    // The four starved lanes are small and are the ones the registry under-supplies, so their pool is every
    // eligible row, not the top slice (CLAUDE.md section 1 item 3; command Step 2). Found 2026-11-02: eval-analyst
    // had 81 eligible in-box rows and the pool held 30, so 51 were never read and the table looked thin.
    add(`track:${t}`, members.map(x => x.j), j => scoreByKey.get(j.key) ?? 0, undefined, { whole: starved });
  }

  /**
   * "More employers" (the coach, 2026-11-14): the best position at each employer that NO earlier table of the reply can show. "Can show"
   * is the whole candidate pool of every earlier cut, not only its first rows, because the reader kills rows from a pool and the next
   * one moves up; excluding the whole pool means the table cannot repeat a position whatever the reader kills. Fills only from rows
   * not yet shown, so every row is new to her. The rule is applyNoRepeat, shared by any later table.
   */
  {
    const shownKeys = new Set();
    for (const cut of Object.values(cuts)) for (const r of cut.pool) shownKeys.add(r.key);
    const { kept, excluded } = applyNoRepeat(rows.filter(aboveBar), shownKeys);
    const perEmployer = bestPerEmployer(kept, j => j.fit.score);
    add('employers', perEmployer, j => j.fit.score);
    cuts.employers.already_shown_elsewhere = excluded.length;
    cuts.employers.employers_in_pool = new Set(perEmployer.map(r => r.company_id)).size;
  }

  // Which cuts claim each row, so a repeat is MARKED rather than hidden.
  const seenIn = new Map();
  for (const [cutId, cut] of Object.entries(cuts)) for (const r of cut.pool) {
    if (!seenIn.has(r.key)) seenIn.set(r.key, []);
    seenIn.get(r.key).push(cutId);
  }
  for (const cut of Object.values(cuts)) for (const r of cut.pool) r.in_cuts = seenIn.get(r.key);

  // Rows that would block a table until a runner fetches their page.
  const need = new Map();
  for (const cut of Object.values(cuts)) for (const r of cut.pool) if (!r.verdict.ok) need.set(r.pick_id, r.verdict.state);

  return { corpus: corpusId, sizes, review_bar: reviewBar, rows_total: rows.length, cuts, needs_page_check: Object.fromEntries(need) };
}

/**
 * What the sweep itself covered, so "complete market availability" is a number and not a feeling.
 * `health` is parsed health.json. Employers that answered in the latest sweep list their requisitions
 * afresh; rows of an employer that did not are CARRIED from an earlier sweep, and are named here.
 */
export function marketCoverage({ health, jobsDoc, seen = {}, nowMs, generatedAt }) {
  const gen = Date.parse(generatedAt ?? jobsDoc?.generated_at ?? '');
  const carriedBy = new Map();
  let carried = 0;
  for (const j of jobsDoc?.jobs ?? []) {
    const c = Date.parse(seen[j.key]?.last_confirmed ?? seen[j.key]?.last_seen ?? '');
    const listedAfter = Number.isFinite(c) && Number.isFinite(gen) ? (gen - c) / HOUR : null;
    // "Carried" = not re-listed within the ceiling of the sweep that produced the corpus.
    if (listedAfter == null || listedAfter > MAX_AGE_HOURS) { carried++; carriedBy.set(j.company_id, (carriedBy.get(j.company_id) ?? 0) + 1); }
  }
  const count = (v) => Array.isArray(v) ? v.length : (Number.isFinite(v) ? v : null);
  return {
    employers_in_registry: health?.companies_total ?? null,
    employers_answered: health?.companies_ok ?? null,
    employers_failed: count(health?.failures),
    employers_truncated: count(health?.truncated),
    employers_skipped: count(health?.companies_skipped),
    employers_unread_by_design: count(health?.remote_unread),
    rows_total: (jobsDoc?.jobs ?? []).length,
    rows_carried_from_earlier_sweeps: carried,
    carried_by_employer: [...carriedBy.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([id, n]) => ({ employer: id, rows: n })),
  };
}

/** Build the tracker lookup used for the `on-tracker` flags: ID number -> {rated}. */
export function trackerIndex(rows) {
  const idx = new Map();
  if (!rows?.length) return idx;
  const header = rows[0];
  const col = (name) => header.indexOf(name);
  const iId = col('ID'), cols = RATERS.map(ratingCol).map(col).filter(i => i >= 0);
  for (const r of rows.slice(1)) {
    const k = trackerKey(r[iId]);
    if (!k) continue;
    idx.set(k, { rated: cols.some(i => String(r[i] ?? '').trim() !== '') });
  }
  return idx;
}

#!/usr/bin/env node
/**
 * scout.mjs, the job search itself.
 *
 *   node scout.mjs                 full run: fetch, gate, score, write data/ + digest
 *   node scout.mjs --health-only   just probe every feed and report which boards answer
 *   node scout.mjs --dry-run       run everything, write nothing
 *   node scout.mjs --profile=X     score for a different candidate profile
 *   node scout.mjs --only=adobe,ebay
 *
 * Cost model, in order of cheapness:
 *   1. one list request per employer            (cheap, unavoidable)
 *   2. title prefilter                          (free, kills ~85% of a chip company's feed)
 *   3. commute-box gate                         (free, kills most of what's left)
 *   4. description enrichment for survivors     (expensive, so it goes last)
 *   5. scoring                                  (free)
 *
 * We never download a job description for a role in Austin.
 */

import { srRunState } from './lib/sr-careersite.mjs';
import { assertProfileKeys } from './lib/profile-keys.mjs';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { netStats, robotsGate, retryAfterSeconds } from './lib/net-client.mjs';
import { SHARED_READS_FILE, readSharedReads, sharedReader, takeRemoteReads, takeWholeReads, remoteOnlyOrder, remoteOnlyCount, remoteRowsToRead, buildSharedReads, boardMemoryDoc, encodeSharedReads } from './lib/shared-reads.mjs';
import { boardMemory, boardMemoryFileFor, joinBoardMemory, LATER_MEMORY_DIR, takeBoardMemory } from './lib/address-file.mjs';
import { listJobs, listRemoteOnly, enrichJob, applyDetail, enrichWouldFetch, feedMode, makeFetchText, WORKDAY_SHARED_HOST, setWorkdaySharedRoute, setWorkdaySharedOnly, onEightfold, readEightfoldLane } from './lib/feeds.mjs';
import { careerSiteReader, hasCareerSite } from './lib/career-site-bodies.mjs';
import { closeRenderer } from './lib/render-board.mjs';
import { settleRemoteCountry } from './lib/remote-body.mjs';
import { classifyLocation, remoteSeatScope, namesNoPlace, VERDICT, companyHasInBoxSite, placeMayBeInBox, mandatoryOfficeOutOfBox, BOX_MODE, scopingIsLocationEvidence } from './lib/geo.mjs';
import { scoreJob, titleTokensMatch } from './lib/score.mjs';
import { laneOf, buildLaneReport, laneWatchFn, trackWatchFn } from './lib/lane.mjs';
import { languageAdmits } from './lib/language-seat.mjs';
import { renderDigest, renderBrief } from './lib/digest.mjs';
import { serviceView } from './lib/service.mjs';
import { marketSummary } from './lib/comp.mjs';
import { newFunnel, silentZeros } from './lib/funnel.mjs';
import { parseRecall } from './lib/jd.mjs';
import { rollUpUnreached, rollUpRedundancy } from './lib/term-accounting.mjs';
import { provenance } from './lib/provenance.mjs';
import {
  DATA_DIR, jobKey, loadSeen, saveSeen, loadJobs, saveJobs, saveHealth, loadHealth,
  saveBoxInventory, loadBoxInventory,
  recordSightings, pruneSeen, loadDecisions, assignPickIds, commitAll, sweepTempFiles,
  loadReadLog, saveReadLog, updateReadLog, vocabularyFingerprint,
  pruneDigests, loadPipeline,
} from './lib/store.mjs';
import { annotate as annotateCampaign, partition as partitionCampaign } from './lib/campaign.mjs';
import { countRedundant, MIN_BODY } from './lib/openings.mjs';
import { makeOpt } from './lib/cli-opt.mjs';
import { readSecondBoard, needsSecondBoard } from './lib/second-board.mjs';
import { computeCompleteness, degradedLayers } from './lib/completeness.mjs';
import { replacementFor, sameRequisitionReplacement } from './lib/supersede.mjs';
import { boardCount, isQuietIncremental } from './lib/run-state.mjs';
import { stripEmDashes } from './lib/house-style.mjs';
import { bandOrder } from './lib/band-order.mjs';
import { loadRegistry, loadRemoteOnlyRows, isMergedRow, manualSearchUrl } from './lib/registry.mjs';
import { STALE_CARRIED_DAYS, PUBLISHED_BASIS } from './lib/census-agreement.mjs';
import { createEnrichBreaker } from './lib/enrich-breaker.mjs';
import { createStageRecorder } from './lib/stage.mjs';
import { listVsPage } from './lib/list-vs-page.mjs';
import { pruneVerdicts } from './lib/liveness-store.mjs';
import { deadForRow } from './lib/liveness.mjs';
import { titleFilterStage, locationGateStage, enrichStage, regateStage, heldCorpusStage, fillHeldBodies, livenessDropStage, scoreStage, bandStage, pulseMergeStage, payloadRowsStage } from './lib/sweep-stages.mjs';
import { boardsOfRecord, pageKey, pageKeys, pageMemory, withholdShrunkBoards } from './lib/page-memory.mjs';
import { scheduler as politeness, familyOf } from './lib/politeness.mjs';
import { installStoredCooldowns, cooldownDocument } from './lib/cooldown-store.mjs';
import { createPageClock, heldReasonFor, rollupWorkdayPages, WORKDAY_REREAD_DAYS } from './lib/workday-incremental.mjs';
import { workdayPathKey } from './lib/workday-pages.mjs';
import { carryHeldBodies, classifyOutages } from './lib/outage.mjs';
import { loadData } from './lib/loaders.mjs';
import { buildFeed, encodeFeed, FEED_FILE, feedFileFor, FEED_REGIONS, readFeed, feedContract, feedRowsAsJobs, borrowFromSibling, elsewhereFileFor, elsewhereList } from './lib/feed.mjs';
import { writeFileAtomic } from './lib/atomic-write.mjs';
import { readJsonFileExact, readJsonFile } from './lib/loaders.mjs';
import { PROFILE_ID as DEFAULT_PROFILE_ID, profilePath } from './lib/paths.mjs';
export { STALE_CARRIED_DAYS, PUBLISHED_BASIS };

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = n => argv.includes(`--${n}`);
const opt = makeOpt(argv);

const DRY = flag('dry-run');
const HEALTH_ONLY = flag('health-only');
/**
 * RECRAWL: read these employers' boards from scratch once, ignoring every incremental filter.
 *
 * The rung-3 read log and the `lastmod` window are both caches, and a cache that has recorded
 * something wrong has no way to notice. Two real cases need this and there was no way to ask
 * for it:
 *
 *   · A defect made us stop holding an employer's board. `data/read-log.json` still says every
 *     one of its pages has been read, so nothing is ever re-fetched and the corpus can never
 *     recover on its own. That is the state the eleven jsonld employers were left in by the
 *     2026-08-20 batch closure.
 *   · A descriptor, extractor or profile change means the pages we already read would be read
 *     DIFFERENTLY now. The vocabulary fingerprint covers the profile case automatically; it
 *     cannot cover a code change.
 *
 * Scoped by employer on purpose. Rung 3 costs one request per requisition, so recrawling the
 * whole registry at once would be several hours of fetching; recrawling Meta is one run's
 * budget and the truncation logic picks up the rest next run, which is what it is for.
 *
 *   node scout.mjs --recrawl=meta,google
 */
const RECRAWL = new Set(opt('recrawl', '').split(',').map(x => x.trim()).filter(Boolean));
/**
 * PULSE MODE, the speed tier.
 *
 * The coach, 2026-08-15: *"Receiving the position as soon as it's posted may make the
 * difference of whether we are accepted or not, rather than dealing with those positions
 * that keep open for months. Quick interview and quick hiring may be our differentiator."*
 *
 * Twice a day is not fast enough for that. But running the FULL sweep hourly is not the
 * answer either: the sweep owns expiry and rescoring, and a partial hourly sweep that
 * expires requisitions on a flaky fetch would corrupt the corpus twelve times a day.
 *
 * So the run splits in two, and the split is defined by one safety property:
 *
 *   pulse, frequent, additive ONLY. It can mint a new requisition and can never close,
 *            re-score or remove one. A pulse that fetches half the registry is therefore
 *            harmless: the worst case is that it finds nothing, which is also the normal case.
 *   sweep: once daily (Saturday too), unchanged. Owns expiry, rescoring, and the full digest.
 *
 * That property is the whole reason it is safe to run this often, and it is enforced here
 * rather than trusted: pulse passes an empty `okCompanies` to recordSightings, which is the
 * one input that authorises expiry.
 */
const PULSE = flag('pulse');
const FIXTURES = flag('fixtures');
if (FIXTURES && !process.env.YOUWORK_FIXTURES) {
  process.env.YOUWORK_FIXTURES = join(HERE, 'test', 'fixtures', 'feeds.json');
}
const PROFILE_ID = opt('profile', DEFAULT_PROFILE_ID);
const ONLY = opt('only', '').split(',').filter(Boolean);
const CONCURRENCY = Number(opt('concurrency', '6'));

const now = new Date();
const nowISO = now.toISOString();

/**
 * THE RESCUE BAND: her two starved lanes, below the review bar, in a band of their own.
 *
 * The box census was counted in aggregate for two days ("5,262 in-box roles held back by our
 * own vocabulary") and read PER TRACK for the first time on 2026-08-20. What that read says is
 * that the vocabulary is mostly right: of the 7,794 rows it holds back, most are also hard
 * title drops (engineer, scientist, intern) and the residue is genuinely not her lane.
 *
 * The real number is a different one, and it was hiding behind the big one. 688 in-box
 * requisitions were SCORED and fell below the review bar, and 24 of them are eval-analyst
 * against 12 published: her highest evidence-backed track, the one the registry starves about
 * 3:1, has twice as many roles under the bar as over it. A low score in a starved lane is far
 * more often a thin posting body or a stale date than a bad fit, which is why CLAUDE.md
 * protocol item 2 tells a human to rescue exactly these by hand.
 *
 * Deliberately NOT a lower review bar. Dropping `review` rescues all 688 across every track and
 * floods the digest, which is the failure the handoff predicted for this fix. The band is
 * bounded three ways instead: a floor under the score, an explicit list of tracks, and a cap on
 * what is shown, all declared in the profile so the coach can move them without reading code.
 *
 * Returns the rows AND the report, because the cap is a gate and a gate needs a counter on both
 * sides of it: a band that silently shows 12 of 40 is a shortlist wearing a census's clothes.
 */
export function selectRescueBand(scored, profile, { declined = new Set(), onDeclined = () => {} } = {}) {
  const r = profile?.thresholds?.rescue;
  if (!r || !Array.isArray(r.tracks) || !r.tracks.length) return { shown: [], eligibleKeys: new Set(), report: null };
  const floor = Number.isFinite(r.floor) ? r.floor : 0;
  const cap = Number.isFinite(r.cap) ? r.cap : 12;
  const review = profile.thresholds.review;
  /**
   * Eligible for rescue, which is stricter than eligible for the corpus, and has to be.
   *
   * The band's whole message is "trust this despite the low score", so anything it shows that
   * she cannot actually take costs more than not showing it: it spends one of twelve slots AND
   * it teaches her the band is noise. Two exclusions beyond the corpus's own, both keyed on
   * signals the scorer already computes rather than on new judgement:
   *
   * - an OUT-OF-BAND level (Director, Head-of, VP). CLAUDE.md section 5 calls these out of band
   *   outright; the scorer treats them as a heavy down-weight, which is a real question for
   *   The coach and not one to settle here. Either way they do not belong in this band. Measured:
   *   the first live run put "Senior Director - GenAI Data Strategy" at NVIDIA in it.
   * - a CLOSED application window. The same run showed that role with a deadline five days past.
   */
  // With `require_lane_evidence` on, a job is in a lane only when the POSTING says so (lib/lane.mjs),
  // not because the lane happened to win after flat employer and track bonuses. Off, it is the old rule:
  // the winning track is a lane.
  const requireEvidence = r.require_lane_evidence === true;
  const inLane = j => !j.fit.fatal
    && j.geo?.verdict === VERDICT.IN_BOX
    && laneOf(j, r.tracks, { requireEvidence, profile }) !== null
    && !j.fit.deadline_passed
    && !(j.fit.tracks ?? []).some(t => t.breakdown?.level?.out_of_band);
  const eligible = scored.filter(j => inLane(j) && j.fit.score < review && j.fit.score >= floor);
  const shown = eligible
    .filter(j => {
      if (!declined.has(j.key)) return true;
      onDeclined(j);
      return false;
    })
    .sort(bandOrder)
    .slice(0, cap)
    .map(j => ({ ...j, rescued: true }));
  return {
    shown,
    eligibleKeys: new Set(eligible.map(j => j.key)),
    report: {
      require_lane_evidence: requireEvidence,
      shown: shown.length,
      eligible: eligible.length,
      floor, cap, tracks: r.tracks,
      // What the FLOOR is costing, on its own line. It is the one bound with no natural
      // justification, so it is the one most likely to be wrong.
      below_floor: scored.filter(j => inLane(j) && j.fit.score < floor).length,
    },
  };
}

/**
 * THE STRETCH BAND: roles at the top employers that scored under the review bar, shown with their score and a letter of their own.
 *
 * Owner ruling 2026-10-28 (the coach, relaying the candidate): the daily list should include some of the interesting employers whose roles fall just
 * under the bar, labelled as the lower fit they are, rather than hide the employer altogether. The review bar stays where it is (41 on the
 * 0 to 100 scale); this band sits below it, so nothing in the apply, referral or location-unclear bands moves because of it.
 *
 * Eligible = every gate the corpus already applies, then three of its own, all declared in profile.thresholds.stretch:
 *   - the role SCORED, so a track vocabulary matched its title (a role no track reads is not a lower-fit role, it is another job),
 *   - the score is under the review bar and at or above `floor`,
 *   - the employer's registry tier is at most `max_tier` (the quality field the registry already carries; 1 and 2 are the top employers).
 * The same exclusions as the rescue band: out-of-band level (Director, Head-of, VP), a closed application window, a declined role. A role
 * the rescue band already shows is not shown twice. Capped, with the report saying how many qualified beyond the cap.
 */
export function selectStretchBand(scored, profile, byId, { declined = new Set(), taken = new Set(), onDeclined = () => {} } = {}) {
  const r = profile?.thresholds?.stretch;
  if (!r || !Number.isFinite(r.max_tier)) return { shown: [], report: null };
  const floor = Number.isFinite(r.floor) ? r.floor : 0;
  const cap = Number.isFinite(r.cap) ? r.cap : 40;
  const review = profile.thresholds.review;
  const ok = j => !j.fit.fatal
    && j.geo?.verdict === VERDICT.IN_BOX
    && !j.fit.deadline_passed
    && !(j.fit.tracks ?? []).some(t => t.breakdown?.level?.out_of_band)
    && (byId?.[j.company_id]?.tier ?? 9) <= r.max_tier
    && !taken.has(j.key);
  const eligible = scored.filter(j => ok(j) && j.fit.score < review && j.fit.score >= floor);
  const shown = eligible
    .filter(j => { if (!declined.has(j.key)) return true; onDeclined(j); return false; })
    .sort(bandOrder)
    .slice(0, cap)
    .map(j => ({ ...j, rescued: true, stretch: true }));
  return {
    shown,
    report: {
      shown: shown.length, eligible: eligible.length, floor, cap, max_tier: r.max_tier,
      below_floor: scored.filter(j => ok(j) && j.fit.score < floor).length,
      employers: [...new Set(shown.map(j => j.company_id))].length,
    },
  };
}

/**
 * Employers whose in-box count collapsed run over run, which is the one thing that can see a
 * change making a read WORSE while the read still looks healthy.
 *
 * Extracted 2026-08-20 so its EXCLUSIONS can be asserted, which is where all the judgement is.
 * Three of them, each for a different reason:
 *
 * - `skipped`: the run budget never reached this employer, so there is no reading to compare.
 * - `incremental`: an incremental read deliberately fetches only what CHANGED, so its run-local
 *   in-box count measures how much the employer edited its board last night, not our coverage.
 *   Comparing it against last run's is apples to oranges and fires forever. This exclusion was
 *   added after the rung-3 read log made five healthy employers look collapsed in one run.
 * - `failed`: the employer's read FAILED this run (a timeout, a rate limit, an HTTP error), so
 *   there is no reading to compare and the outage is already reported as an error on its own
 *   health row. Measured 2026-08-23: microsoft answered "rate limited (gave up after 3 attempts)"
 *   and this guard reported it as a coverage drop whose note said `ok: true, count: 0 means the
 *   board accepted the request`, which was the opposite of what happened. A guard that
 *   misdescribes an outage as a regression sends the next session to the wrong file.
 * - `before === 0`: nothing to fall from.
 *
 * The exclusions matter more than the threshold. This guard is only worth having if it is
 * believed, and a guard that cries wolf five times a run is one nobody reads.
 */
export function coverageDrops({ census, previousCensus, scoped = new Set(), skipped = new Set(), incremental = new Set(), failed = new Set() }) {
  const out = [];
  const censusIds = new Set([...Object.keys(census), ...Object.keys(previousCensus)]);
  for (const id of censusIds) {
    const row = census[id] ?? { in_box: 0 };
    const before = previousCensus[id]?.in_box;
    if (!Number.isFinite(before) || before === 0) continue;
    // An employer the run budget never reached has no reading this run at all, so comparing it
    // with last run's would report an ABSENCE as a drop. It is already recorded as skipped.
    if (skipped.has(id)) continue;
    // A read that FAILED is an outage, not a regression, and it already says so on its own row.
    if (failed.has(id)) continue;
    if (incremental.has(id)) continue;
    if (row.in_box >= before * 0.75) continue;
    out.push({
      company: id, in_box_before: before, in_box_after: row.in_box,
      location_scoped: scoped.has(id),
      note: scoped.has(id)
        ? 'read LOCATION-SCOPED and its in-box count fell by more than a quarter. The likely '
          + 'cause is an incomplete facet value set: the values are discovered from a term-scoped '
          + 'response, so they cover only the in-box cities those terms surfaced. Re-run '
          + '`discover --facets` for this tenant, or clear location_facets to read the global '
          + 'board at full depth until the value set is complete.'
        : row.in_box === 0
          ? 'went to ZERO in-box roles, having had ' + before + ' last run. An employer that '
            + 'answers with nothing has no census row at all, so this is reported from the '
            + 'PREVIOUS run\'s count. Read its per_company entry: `ok: true, count: 0` means the '
            + 'board accepted the request and returned an empty result, which is usually a query '
            + 'we changed rather than a board that emptied.'
        : 'in-box count fell by more than a quarter and this employer was NOT location-scoped, so '
          + 'the facet machinery cannot be the cause. Read this run\'s truncated_reason and '
          + 'board_reported for it against the last registry change to its row: a narrowed query, '
          + 'a lowered cap, or a board that genuinely shrank are the three candidates.',
    });
  }
  return out;
}

/* ────────────────────────────────────────────────────────── title prefilter */

/**
 * A cheap keep/drop on the title alone, before we spend anything else.
 * Keep if the title touches any track vocabulary; drop hard on the noise that
 * dominates a semiconductor or infrastructure company's board.
 */
/**
 * The title words that end a posting at the title gate are the PROFILE'S (`title_drops`, groups of {why, phrases}). They lived here
 * as one list until 2026-12-13, when the owners ruled that the shared feed and every other client must not inherit the first
 * client's exclusions: a second client may be exactly the engineer, recruiter or designer that list dropped. A profile with no
 * `title_drops` drops nothing on the title beyond its own leadership band. A malformed list fails loudly, never as "drop nothing".
 */
export function titleDropWords(profile) {
  const td = profile?.title_drops;
  if (td === undefined) return [];
  const groups = Array.isArray(td) ? td : td?.groups;
  if (!Array.isArray(groups) || groups.some(g => !Array.isArray(g?.phrases) || g.phrases.some(x => typeof x !== 'string' || !x.trim()))) {
    throw new Error(`profile "${profile?.id}": title_drops must be {"groups": [{"why": "...", "phrases": ["..."]}]}`);
  }
  return groups.flatMap(g => g.phrases.map(x => x.toLowerCase()));
}

/**
 * Director, Head-of and VP are drops (CLAUDE.md section 5, confirmed 2026-09-07), enforced as the
 * `leadership-band` fatal disqualifier in the scorer. They are applied here too, from THAT
 * disqualifier's own signal list so there is one vocabulary for "out-of-band title" and not a
 * second list that could drift (delivery gate 3). It saves a body fetch per title and, more to
 * the point, it stops a wider product-management vocabulary admitting 65 "Director, Product
 * Management" reqs to be fetched, scored and fatally dropped one at a time.
 */
/**
 * A drop phrase matches on a word boundary at its START. `hasWord` treats a multi-word phrase as a
 * plain substring, which is safe for a vocabulary phrase but not for a DROP: 'tech lead' sits inside
 * "Fintech Leadership" and 'tlm' style fragments inside longer words, and a wrong drop is invisible.
 */
function dropHits(titleLower, phrase) {
  if (!/[^a-z0-9]/.test(phrase)) return hasWord(titleLower, phrase);
  const esc = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${esc}`).test(titleLower);
}

export function leadershipTitleWords(profile) {
  // The disqualifiers flagged `title_prefilter: true` also end a title at the gate, from their own signal list (one vocabulary).
  return (profile.disqualifiers ?? []).filter(x => x.title_prefilter === true).flatMap(x => x.signals ?? []);
}

/**
 * Whole-word presence. Substring matching here was silently deleting real roles:
 * `intern` matched "Internal Communications Manager", whose own track lists
 * "communications manager" as adjacent vocabulary, and `counsel` matched "Counselor".
 * A title-prefilter false negative is invisible, the role never reaches any later stage
 * that could report it, so this is the cheapest place in the pipeline to be strict.
 */
export function hasWord(haystack, needle) {
  if (!needle) return false;
  const n = needle.toLowerCase();
  if (/[^a-z0-9]/.test(n)) return haystack.includes(n); // multi-word: substring is safe
  return new RegExp(`(?:^|[^a-z0-9])${n}(?:[^a-z0-9]|$)`).test(haystack);
}

/**
 * Titles that are TEST FIXTURES rather than jobs.
 *
 * Deliberately narrow, and exported so the suite tests the same pattern scout uses rather than
 * a copy of it. A bare `\btest\b` flags "Test Engineer II" and "Software Test Automation
 * Lead", which are real roles she could hold, so this matches fixture PHRASES and fixture
 * STRUCTURE instead of the word.
 */
export const TEST_FIXTURE_TITLE = new RegExp([
  'easy apply test', 'test job', 'job test', 'test req', 'test posting', 'test position',
  'bug ?bash', 'sandbox', 'dummy', 'do ?not ?apply', 'placeholder', 'malformed',
  'ignore this', 'sample job',
].join('|') + '|^\\s*(?:copy(?: ?\\d+)? of\\b|zz|xx+\\b|asdf|\\d+\\s*$)', 'i');

/**
 * WHY a title passed or did not, in the terms someone can act on.
 *
 * The title prefilter is the largest gate in the system: a median 93% of everything fetched.
 * A gate that size reporting one bit is the "counter on both sides of every gate" rule broken
 * at its most expensive point, and it is why "5,262 roles held back by our own vocabulary"
 * could be counted but never read. This names the track that wanted the title, the phrase that
 * matched, and the drop word that overrode it.
 *
 * `titlePasses` is now defined AS this function's verdict rather than beside it, so the
 * explanation can never drift from the decision. That mattered enough to be worth the
 * refactor: an explanation that disagrees with the gate is worse than no explanation, because
 * it is believed.
 */
export function explainTitle(title, profile) {
  const t = (title || '').toLowerCase();
  if (!t) return { passes: false, reason: 'empty-title', wanted_by: [], drops: [] };
  const wantedBy = [];
  // A profile may open the gate to every title (`title_gate: "all"`): the shared feed does, because it carries postings for clients
  // whose fields no one profile can name. Its own drops (none for the feed) still apply.
  if (profile.title_gate === 'all') wantedBy.push({ track: 'all', phrase: '*' });
  else if (profile.title_gate !== undefined && profile.title_gate !== 'tracks') throw new Error(`profile "${profile.id}": title_gate must be "tracks" (the default) or "all"`);
  if (!wantedBy.length) for (const k of profile.tracks ?? []) {
    for (const v of [...(k.title_exact ?? []), ...(k.title_strong ?? []), ...(k.title_adjacent ?? [])]) {
      if (hasWord(t, v) || titleTokensMatch(t, v)) { wantedBy.push({ track: k.key ?? k.id, phrase: v }); break; }
    }
  }
  const drops = [...titleDropWords(profile), ...leadershipTitleWords(profile)].filter(d => dropHits(t, d));
  if (!wantedBy.length) return { passes: false, reason: 'no-track-vocabulary', wanted_by: [], drops };
  // "Marketing Engineer" is still an engineer; "Product Marketing Manager" is not.
  if (drops.length) return { passes: false, reason: 'hard-title-drop', wanted_by: wantedBy, drops };
  return { passes: true, reason: 'kept', wanted_by: wantedBy, drops: [] };
}

function titlePasses(title, profile) {
  return explainTitle(title, profile).passes;
}

/* ─────────────────────────────────────────────────────────────── the box census */

/**
 * The employers whose location-scoped read may upgrade an UNRESOLVED location to in-box (buildBoxCensus). Three conditions,
 * one definition: the read was scoped, the facet was graded HELD, and the facet names her cities or sites rather than an
 * enclosing region (lib/geo.mjs scopingIsLocationEvidence).
 */
export function scopedHeldSet(results) {
  return new Set(
    (results ?? [])
      .filter(r => r.location_scoped && r.facet_check?.verdict === 'held' && scopingIsLocationEvidence(r.facet_granularity))
      .map(r => r.company),
  );
}

/**
 * The commute box, applied to EVERYTHING fetched, before any relevance filter runs.
 *
 * The coach's brief is access to all job positions from all Tier 1 and Tier 2 employers within
 * the box. The scoring pipeline cannot answer that and never could, because the title
 * prefilter is the largest gate in the system, a median 93% of everything fetched, 16,660
 * postings down to about 1,800 on the 2026-08-19 run, and it ran BEFORE the commute box. The
 * box only ever saw the roles her track vocabulary had already approved, so "how many roles
 * does Adobe have open inside her box" had no answer anywhere in this repo. A relevance-first
 * crawler cannot report what it did not ask for.
 *
 * Geo is local string work, so the census costs no requests: the same rows, gated in the other
 * order. What it buys is the denominator every later phase is measured against.
 *
 * The verdict is cached onto each job, so the gate at stage 3 reads it rather than classifying
 * the same string twice and risking two answers.
 *
 * @returns {{census: object, inventory: object[]}} per-employer counts, and every in-box or
 *   unresolved requisition in a flat list for `data/box-inventory.json`.
 */
export function buildBoxCensus(all, { classify = classifyLocation, key = jobKey, scopedHeld = new Set() } = {}) {
  const census = {};
  const inventory = [];
  const inferredOut = [];
  for (const j of all) {
    let geo = classify(j.location_raw);
    /**
     * ON A LOCATION-SCOPED READ, THE SCOPING IS THE LOCATION EVIDENCE.
     *
     * A Workday board scoped to her cities answers with rows whose own location string is often
     * "2 Locations" or "3 Locations", which the classifier can only call unresolved, because on
     * its own that string names nowhere. But we did not fetch it from nowhere: we asked that
     * employer's board for San Jose, Santa Clara and Milpitas, and Workday's location facet
     * matches a multi-site requisition when ANY of its sites match. So the employer has already
     * told us this req is available in one of her cities, in the only way that query can answer.
     *
     * Measured 2026-08-19: 601 rows across twelve scoped employers, against 1,141 resolved
     * directly. Adobe alone had 225 unresolved out of 400, so more than half of Adobe's scoped
     * board was reaching her list labelled "location unclear" when the employer's own filter had
     * already placed it.
     *
     * Two conditions, both required, and they are what stop this being a guess. The read must
     * have been location-scoped, and `locationFilterHeld` must have graded the facet as HELD,
     * which it does by sampling for out-of-box rows: every employer here reported an out-of-box
     * ratio of zero. An ignored facet falls back to the global board and is not in this set, so
     * an unscoped or unverified read never gets the upgrade.
     *
     * Counted separately as `in_box_by_scoping` and given its own reason, so it can never pass
     * for a direct city match. The evidence is different and the row says which one it is.
     */
    if (geo.verdict === VERDICT.AMBIGUOUS && scopedHeld.has(j.company_id)) {
      geo = {
        ...geo,
        verdict: VERDICT.IN_BOX,
        by_scoping: true,
        reason: `the employer's own location filter returned this for the candidate's cities, and its own `
          + `location string ("${geo.evaluated}") names nowhere finer`,
      };
    }
    j.geo = geo;
    const row = (census[j.company_id] ??= {
      fetched: 0, in_box: 0, ambiguous: 0, out_of_box: 0, title_hidden: 0, published: 0,
      in_box_by_scoping: 0,
    });
    row.fetched++;
    if (geo.verdict === VERDICT.IN_BOX) {
      row.in_box++;
      if (geo.by_scoping) row.in_box_by_scoping++;
    } else if (geo.verdict === VERDICT.AMBIGUOUS) row.ambiguous++;
    else {
      row.out_of_box++;
      /**
       * A counter on both sides of the NEWEST gate in the system.
       *
       * geo rule 5 rules a place out when it names no in-box city and carries no United States
       * marker. It is the only out-of-box verdict that is INFERRED rather than recognised, it
       * moved 1,665 rows out of the review bucket the day it landed, and it had no counter at
       * all, which is precisely the condition this repo treats as a coverage bug wearing a
       * success message. A location field holding "HQ" or an unlisted campus codename would be
       * dropped by it and nothing would say so.
       *
       * Sampled as well as counted, because a number cannot tell a bucket full of Bucharest
       * from a bucket full of building names.
       */
      if (geo.inferred) {
        row.out_of_box_inferred = (row.out_of_box_inferred ?? 0) + 1;
        inferredOut.push(geo.evaluated);
      }
      continue;
    }
    inventory.push({
      key: key(j), company_id: j.company_id, company: j.company, title: j.title,
      location: (j.location_raw ?? []).join(' | '), verdict: geo.verdict,
      apply_url: j.apply_url, posted_at: j.posted_at ?? null,
      posted_at_precision: j.posted_at_precision ?? (j.posted_at ? 'exact' : null),
      source: j.source ?? null,
      // The address we READ, when it differs from the one we send her to. A carried row is
      // compared with its employer's sitemap by this one (WP-0.2a), and the two address spaces
      // must not be mixed.
      ...(j.source_url && j.source_url !== j.apply_url ? { source_url: j.source_url } : {}),
    });
  }
  /**
   * A STRIDE sample across the distinct strings, not the alphabetical head. The same lesson the
   * title prefilter learned: `.sort().slice(0,40)` over four thousand values returns forty rows
   * that all begin with A, and you cannot tell a healthy gate from one eating her roles by
   * reading one end of the alphabet.
   */
  const distinct = [...new Set(inferredOut)].sort();
  const stride = Math.max(1, Math.ceil(distinct.length / 30));
  return {
    census,
    inventory,
    inferred_out: {
      total: inferredOut.length,
      distinct: distinct.length,
      sample: distinct.filter((_, i) => i % stride === 0).slice(0, 30),
    },
  };
}

/**
 * The completeness gap, per employer: roles that ARE inside her commute box and were cut on
 * title before any later stage could report them.
 *
 * This is the one number in the census that is OURS rather than the market's. Every row it
 * counts is a real requisition she could physically take, held out of the curated view by our
 * own vocabulary. A large count is not automatically a bug, she does not want the in-box
 * accountant reqs, but a large one at an employer in a starved track is exactly the signal
 * the old ordering could not produce, and all of them are in box-inventory.json regardless.
 */
export function markTitleHidden(census, droppedTitles) {
  for (const j of droppedTitles) {
    if (j.geo?.verdict !== VERDICT.OUT_OF_BOX && census[j.company_id]) {
      census[j.company_id].title_hidden++;
    }
  }
  return census;
}

/**
 * How much BODY TEXT each employer's roles actually carry, measured on the scored set.
 *
 * `enrich_failed_by_company` answers "did a detail fetch fail". This answers the question that
 * sits underneath it and that nothing was asking: "do these roles have a description at all".
 * The two come apart in the case that has cost this programme the most, because an adapter
 * declaring `completeDescriptions: true` never attempts a fetch, so it can never record a
 * failure, and every one of its roles is scored on an empty body while health.json reports a
 * clean run.
 *
 * That is not hypothetical, it is the eightfold defect exactly: four employers scored on empty
 * descriptions for the entire campaign behind a flag asserting the list call already carried
 * them. It was found by someone reading a payload, not by any number here. jsonld carries the
 * same flag today for the same stated reason, and LinkedIn's new career-site reader publishes
 * roles with literally zero characters of body.
 *
 * Body text is worth up to 25 of the scorer's 136 raw points, so a bodyless role is not merely
 * described less well: it is systematically scored below one that is identical and readable,
 * and it sinks under the review bar without anything saying why. The coach, 2026-08-26: "make
 * sure that you have descriptions, not just title, across the board."
 *
 * `thin` rather than `empty` on purpose. A 40-character body is not a description, and treating
 * only zero as a failure would let a boilerplate stub pass as a real posting.
 */
export function bodyCoverageByCompany(scored, { thinFloor = 200 } = {}) {
  const out = {};
  for (const j of scored) {
    const c = (out[j.company_id] ??= { roles: 0, thin: 0, chars: [], via: {} });
    c.roles++;
    // Which rung supplied each body. An employer read by the prose heuristic rather than by
    // declared markup is working and is worth knowing about, because the day that heuristic
    // starts picking up a cookie banner is the day someone needs to know it was in use.
    if (j.body_via) c.via[j.body_via] = (c.via[j.body_via] ?? 0) + 1;
    const n = (j.description ?? '').length;
    c.chars.push(n);
    if (n < thinFloor) c.thin++;
  }
  for (const c of Object.values(out)) {
    const sorted = c.chars.sort((a, b) => a - b);
    c.median_chars = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
    // The one number a reader acts on. An employer whose roles are MOSTLY bodyless has a broken
    // route or a false completeDescriptions flag; one with a few thin rows has a few thin
    // postings, which is ordinary and is not worth waking anyone for.
    c.mostly_thin = c.roles >= 3 && c.thin / c.roles >= 0.8;
    if (!Object.keys(c.via).length) delete c.via;
    delete c.chars;
  }
  return out;
}

/** Accumulate the wall-clock of one enrichment call against its employer (scout stage 4). */
export function noteEnrichTiming(acc, companyId, ms) {
  const c = (acc[companyId] ??= { calls: 0, ms: 0, max_ms: 0 });
  c.calls++; c.ms += ms; if (ms > c.max_ms) c.max_ms = ms;
  return acc;
}

/** The employers that spent the most enrichment time, largest first, for the budget-spent record in health.json. */
export function slowestEnrichers(acc, n = 8) {
  return Object.entries(acc).map(([company, c]) => ({ company, ...c, mean_ms: Math.round(c.ms / c.calls) }))
    .sort((a, b) => b.ms - a.ms).slice(0, n);
}

/**
 * Per-company enrich_failed, invisible until 2026-08-25. `j.enrich_failed` was set on the job
 * object by enrichJob but nothing counted it anywhere, so "did the detail fetch fail" was
 * unanswerable from data/health.json for any employer, which is exactly the class of silent
 * drop CLAUDE.md section 6b requires a counter for. A company whose EVERY surviving role failed
 * enrichment is a broken detail route; a company where it succeeds is a genuinely thin posting
 * body. Those want opposite fixes, and this is the number that told them apart: it is what
 * decided that PayPal and Microsoft, still 0 published after the first eightfold detail-route
 * fix while Netflix and eightfold's own board recovered, were a wrong URL guess (a second,
 * researched fix), not a real thin body.
 */
export function enrichFailuresByCompany(gated, { carriedKeys = null } = {}) {
  const out = {};
  for (const j of gated) {
    if (!j.enrich_failed) continue;
    // A PULSE re-reads and re-enriches every in-box role it fetches, then keeps the previously
    // published row for any key already in the corpus and DISCARDS the fresh one (6a, "carried
    // unchanged"). A failed re-fetch of such a row is a failure of a read nobody uses: the
    // published body is the one the last sweep fetched. Counting it flagged adobe's R170043 on
    // 2026-10-15 (one HTTP 403 in a pulse) beside a 7,926 character published description, so
    // gate 4 reported an alarm firing on a healthy employer. The caller counts what it skipped.
    if (carriedKeys && carriedKeys.has(jobKey(j))) continue;
    const c = (out[j.company_id] ??= { failed: 0, sample_error: null, keys: [] });
    c.failed++;
    if (!c.sample_error && j.enrich_error) c.sample_error = j.enrich_error;
    // WHICH roles failed, so gate 4 can compare the alarm against the published corpus on the
    // same rows. Without it a genuine failure on a role dropped later (a title disqualifier, a
    // dead link) read as an alarm firing on a healthy employer: nvidia, scout run 388,
    // 2026-10-07, one HTTP 403 on a role that never reached jobs.json.
    if (c.keys.length < 50) c.keys.push(jobKey(j));
  }
  return out;
}


/**
 * The census, carried forward for every employer whose board we did not read IN FULL.
 *
 * This is the flaw the census-methodology review found, and it is the one that would have
 * mattered most, because the number gets WORSE as coverage gets BETTER, exactly backwards, and
 * a fresh session reading it would conclude an employer had gone dark.
 *
 * `buildBoxCensus` counts this run's fetched rows. For Workday, httpjson, eightfold and
 * greenhouse that is right: they re-read the whole board every run, so a requisition's absence
 * IS its closure. For rung 3 it is wrong. That adapter is incremental by necessity, one request
 * per requisition, so `selectJobUrls` skips every URL whose posting we already hold. Once an
 * employer is backfilled and quiet, it fetches almost nothing, and its census count falls toward
 * zero while its board is completely unchanged.
 *
 * Google is the case waiting to happen: it reads complete today at 50 in-box roles, and on the
 * next quiet run it would have fetched nothing and reported nothing.
 *
 * The rule is the same epistemics `okCompanies` already uses for expiry, which is the point: a
 * count may only be replaced by an employer that actually answered for its whole board.
 *
 *   read in full (ok, not truncated, not skipped, not incremental) → this run replaces
 *   anything else                                                  → union, previous kept
 *
 * Carried rows are marked `carried_from` so nobody mistakes an accumulated census for a live
 * one, and the age is visible per row rather than averaged away.
 */
/**
 * Did this employer's board answer WHOLE this run, so that absence from it is evidence?
 *
 * ONE definition, because two of them drifted and the drift cost 106 live requisitions.
 *
 * `mergeCensus` has always had the strict rule (ok, complete, not skipped, and NOT
 * incremental). `okCompanies`, which authorises the far more destructive act of marking a
 * requisition permanently closed, had the same rule minus the incremental clause, because
 * expiry predates the rung-3 read log by four hours and nobody went back. The comment above
 * mergeCensus even says the rule is "the same epistemics okCompanies already uses", which was
 * true when it was written and stopped being true the moment rung 3 started returning deltas.
 *
 * The measured cost, from a work ledger row on the Meta and Google leads: at
 * 2026-08-20T01:42:11.141Z Meta read incrementally, found nothing changed overnight, returned
 * `ok:true, count:0, incremental:true`, and 89 of its live requisitions were closed in one
 * batch alongside 17 more from rivian, servicenow, lamresearch, microsoft and synopsys.
 * The coach opened three of the Meta ones by hand six days later and they were all still posted.
 *
 * `closed` is sticky and it is silent: the role simply stops being offered to her.
 */
/**
 * The fetch order (gate 3: one definition, `orderForFetch`), from a memory of when each employer was last ASKED and what it answered.
 *
 * Found 2026-12-24 on the feed run state of 2026-12-23: 85 employers were never asked ("skipped: workday:wd5 refused earlier (run_stop)")
 * against 22 whose own host refused. The old order put every employer with any problem last run first, by tier, so the tier 1 refusers
 * (Adobe, Intel, Palo Alto Networks) went first every run, their refusals stopped the cluster lane, and the same employers (Fiserv,
 * Verily, Tempus, Astreya, which answered from another address that day) were skipped again. A first fix ranked on the previous run
 * alone, and review B (2026-12-24) simulated it: an employer cut by the budget ranks never-asked next run, so the order settles into a
 * two-run cycle where 16 of the 49 wd5 employers are ever asked and the refusers lead every other run.
 *
 * So the order reads `health.employer_asked`, carried from run to run: `{ <id>: { asked_at, outcome } }`, updated only for an employer
 * whose own system was actually requested this run (a skip changes nothing). The order is the least recently asked first (never asked
 * is oldest), except that an employer whose own host REFUSED in the last REFUSER_REST_HOURS goes after every other, so its refusals
 * cannot stop a cluster lane before the others are asked; after that rest it takes its turn by age again, so a refuser is never
 * starved for good. A second-board rescue counts as a refusal of the primary. Request volume and pacing are unchanged.
 */
export const REFUSER_REST_HOURS = 48;
export const ASK_OUTCOME = Object.freeze({ answered: 'answered', refused: 'refused', failed: 'failed' });
const NOT_ASKED = /^skipped:/;
const OWN_REFUSAL = /^rate limited|tenant_refused|cf-mitigated|challenge|HTTP 429/i;
/** What this run's result says about the employer's own system, or null when it was not asked. */
export function askOutcome(r) {
  if (!r?.company || r.skipped) return null;
  if (!r.ok) {
    const e = String(r.error ?? '');
    if (NOT_ASKED.test(e) && !/tenant_refused/.test(e)) return null;
    return OWN_REFUSAL.test(e) || r.status === 429 ? ASK_OUTCOME.refused : ASK_OUTCOME.failed;
  }
  if (r.read_route === 'second_board') return ASK_OUTCOME.refused;
  if (r.truncated && OWN_REFUSAL.test(String(r.truncated_reason ?? ''))) return ASK_OUTCOME.refused;
  return ASK_OUTCOME.answered;
}
/** The memory for the next run: the previous one, with every employer asked this run updated. */
export function updateAskLog(previous = {}, results = [], nowISO) {
  const out = { ...(previous ?? {}) };
  for (const r of results ?? []) { const o = askOutcome(r); if (o) out[r.company] = { asked_at: nowISO, outcome: o }; }
  return out;
}
/** A first memory from a health file written before the memory existed: failures and skips as the previous run saw them. */
export function askLogFromHealth(h = {}) {
  if (h?.employer_asked) return h.employer_asked;
  const at = h?.generated_at ?? null, out = {};
  if (!at) return out;
  for (const x of h?.failures ?? []) {
    const o = askOutcome({ company: x?.company, ok: false, error: x?.error });
    if (o) out[x.company] = { asked_at: at, outcome: o };
  }
  for (const x of h?.per_company ?? []) {
    if (!x?.company || out[x.company] || x.ok === false || x.skipped) continue;
    const o = askOutcome({ ...x, company: x.company, ok: true });
    if (o) out[x.company] = { asked_at: at, outcome: o };
  }
  return out;
}
export function orderForFetch(companies = [], askLog = {}, nowISO = new Date().toISOString()) {
  const now = Date.parse(nowISO);
  const resting = id => { const e = askLog?.[id]; return e?.outcome === ASK_OUTCOME.refused && now - Date.parse(e.asked_at) < REFUSER_REST_HOURS * 36e5 ? 1 : 0; };
  const age = id => { const t = Date.parse(askLog?.[id]?.asked_at ?? ''); return Number.isFinite(t) ? t : -Infinity; };
  return [...companies].sort((a, b) => (resting(a.id) - resting(b.id)) || (age(a.id) - age(b.id)) || ((a.tier ?? 9) - (b.tier ?? 9)));
}

/**
 * Early second boards (see the run's EARLY SECOND BOARDS note): `wrap(read)` returns a reader that, when `needs(c, r)` says the primary
 * failed and a second board applies, starts `start(c, r)` at once in a side pool of at most `limit`, without making the caller wait.
 * `has(id)` and `get(id)` give the started read to the post-pass. Errors become a failed result, never a rejection.
 */
export function earlySecondBoards({ limit = 3, needs, start }) {
  const started = new Map();
  let active = 0; const queue = [];
  const run = fn => new Promise(resolve => {
    const go = async () => { active++; try { resolve(await fn()); } catch (e) { resolve({ ok: false, error: String(e?.message ?? e) }); } finally { active--; queue.shift()?.(); } };
    if (active < limit) go(); else queue.push(go);
  });
  return {
    wrap: read => async c => {
      const r = await read(c);
      if (needs(c, r) && !started.has(c.id)) started.set(c.id, run(() => start(c, r)));
      return r;
    },
    has: id => started.has(id),
    get: id => started.get(id),
    get size() { return started.size; },
  };
}

export function readInFullResult(r) {
  return !!(r && r.ok && !r.truncated && !r.skipped && !r.incremental && !isSecondBoardRead(r));
}

/**
 * A read that came from the employer's SECOND board (lib/second-board.mjs: its primary system refused and its own careers site answered)
 * is never a read in full of the employer, and its silence never closes anything. Found 2026-12-24: the second board lists requisitions
 * under its own addresses and reads a bounded number of pages a run, while the ledger holds them under the primary system's address. The
 * feed run of 2026-12-21 22:45 UTC (50917553867) took the Cisco, Adobe, eBay and HPE second-board reads as complete and closed their held
 * rows; on 2026-12-24 a page check found 23 of those still open, and the held loop below had stopped carrying them. So a second-board
 * employer keeps its held rows (they age out by their own last confirmation, as for any partial read) and closes nothing until its
 * primary system answers. Unknown is never read as dead.
 */
export function isSecondBoardRead(r) {
  return r?.read_route === 'second_board';
}

/**
 * WP-0.1 and WP-0.2a, in one place (gate 3). STALE_CARRIED_DAYS and PUBLISHED_BASIS live in
 * lib/census-agreement.mjs beside the check that reads them.
 *
 * `published` is the number of CORPUS rows (jobs.json) the employer has, held rows included. It
 * used to be this run's fresh reads only (`!j.held_from`), which is why a rung-3 employer with
 * 171 corpus rows reported 3: every other row was held, and held rows are excluded from the
 * per-run counter by design (they are accounted under `held` in the funnel). The census is
 * about the corpus she reads, so it counts what she can read. The per-run figure survives as
 * `published_this_run`.
 *
 * WHY RUNG-3 CORPUS ROWS NEVER REACHED THE INVENTORY. The inventory is built from `all`, this
 * run's fetch. A rung-3 requisition is fetched once: the pulse (hourly) reads new sitemap URLs,
 * writes them to the corpus and to seen.json, and from then on the sweep's selectJobUrls skips
 * them as `skipped_known`. They are never in `all` again, so no sweep's buildBoxCensus saw them
 * and no carried inventory row existed to keep. Measured 2026-10-16: 260 of 840 corpus rows had
 * no inventory row (google 141, meta 35, intuit 19, ...). The corpus rows are therefore joined
 * to the inventory HERE, at the write boundary, so "the inventory contains the corpus" holds by
 * construction instead of by every upstream stage remembering. Each such row says
 * `from_corpus: true` and the count is reported per employer, so a stage that stops feeding the
 * inventory shows up as a number rather than as a quiet gap.
 *
 * `title_hidden` is on the same basis: in-box or unresolved rows that are NOT in the corpus and
 * whose title fails the track vocabulary (`titleHidden`, the same predicate the title prefilter
 * uses), counted over the merged rows, so a carried employer keeps its hidden roles instead of
 * reporting only what it re-read this run.
 *
 * WP-0.2a: a carried row older than STALE_CARRIED_DAYS (by `generatedAt`, the artifact's own
 * clock) with no evidence from its employer's own board is flagged `stale` and KEPT. Freshness
 * for a sitemap employer is its board, so a carried row whose address is on a complete board
 * this run is `board_confirmed` however old its `carried_from`.
 *
 * @param {object[]|null} corpus      the corpus rows this run publishes (payload.jobs); null keeps
 *   the pre-0.1 behaviour, which only the older tests use
 * @param {(row)=>boolean|null} titleHidden  true when a row's title fails the vocabulary
 * @param {(key)=>string|null|undefined} confirmedAt  last time anything confirmed the row
 */
export function mergeCensus({
  previous, census, rows, results, generatedAt, partial = null,
  corpus = null, titleHidden = null, confirmedAt = null,
}) {
  const byId = new Map((results ?? []).map(r => [r.company, r]));
  const readInFull = (id) => readInFullResult(byId.get(id));

  const merged = new Map();
  // Previous rows first, so this run's copy of the same key wins on overwrite.
  for (const row of previous?.jobs ?? []) {
    if (readInFull(row.company_id)) continue;          // its board answered whole: absence is real
    if (!byId.has(row.company_id)) continue;           // employer left the registry
    // `stale` and `board_confirmed` are recomputed below from this run's evidence, never carried.
    const { stale, board_confirmed, published, ...rest } = row;
    merged.set(row.key, { ...rest, carried_from: row.carried_from ?? previous.generated_at ?? null });
  }
  for (const row of rows) merged.set(row.key, row);

  // Corpus rows the sweep did not itself fetch (held rows, and pulse-found rung-3 requisitions).
  const corpusKeys = corpus ? new Set(corpus.map(j => j.key)) : null;
  const fromCorpus = {};
  for (const j of corpus ?? []) {
    if (merged.has(j.key)) continue;
    const verdict = j.geo?.verdict;
    if (verdict !== 'in_box' && verdict !== 'ambiguous') continue;
    const confirmed = confirmedAt ? confirmedAt(j.key) : null;
    merged.set(j.key, {
      key: j.key, company_id: j.company_id, company: j.company, title: j.title,
      location: Array.isArray(j.location) ? j.location.join(' | ') : (j.location ?? ''),
      verdict, apply_url: j.apply_url, posted_at: j.posted_at ?? null,
      posted_at_precision: j.posted_at_precision ?? (j.posted_at ? 'exact' : null),
      source: j.source ?? null,
      ...(j.source_url && j.source_url !== j.apply_url ? { source_url: j.source_url } : {}),
      from_corpus: true,
      // A row we did not read this run is a carried row, and says since when. `confirmed` is the
      // last time anything saw the posting; the hold marker is only the fallback.
      ...(j.held_from ? { carried_from: confirmed ?? j.held_from } : {}),
    });
    fromCorpus[j.company_id] = (fromCorpus[j.company_id] ?? 0) + 1;
  }

  // The per-employer counts have to be recomputed from the merged rows, or they describe a
  // different set from the one they sit beside.
  const employers = {};
  for (const [id, row] of Object.entries(census)) employers[id] = { ...row };
  const blank = () => ({
    fetched: 0, in_box: 0, ambiguous: 0, out_of_box: 0, title_hidden: 0, published: 0,
  });

  // WP-0.2a: the age of a carried row, from the artifact's own clock, and the board's evidence.
  const nowMs = Date.parse(generatedAt);
  // A second board's address list is not the employer's board of record (isSecondBoardRead): never a reason to drop a held row.
  const boards = boardsOfRecord(results, isSecondBoardRead);
  for (const row of merged.values()) {
    const e = (employers[row.company_id] ??= blank());
    e.in_box_cumulative = (e.in_box_cumulative ?? 0) + (row.verdict === 'in_box' ? 1 : 0);
    e.ambiguous_cumulative = (e.ambiguous_cumulative ?? 0) + (row.verdict === 'ambiguous' ? 1 : 0);
    if (row.carried_from) {
      const board = boards.get(row.company_id);
      const addr = row.source_url ?? row.apply_url;
      if (board && addr && board.has(addr)) row.board_confirmed = true;
      const age = (nowMs - Date.parse(row.carried_from)) / 864e5;
      if (!row.board_confirmed && Number.isFinite(age) && age > STALE_CARRIED_DAYS) {
        row.stale = true;
        e.stale_carried = (e.stale_carried ?? 0) + 1;
      }
    }
  }
  // For an employer read in full the two agree by construction; for the rest the cumulative
  // figure is the honest one, so it becomes the reported one and the run-local count stays
  // beside it under its own name.
  for (const e of Object.values(employers)) {
    e.in_box_this_run = e.in_box;
    e.in_box = e.in_box_cumulative ?? e.in_box;
    e.ambiguous_this_run = e.ambiguous;
    e.ambiguous = e.ambiguous_cumulative ?? e.ambiguous;
  }

  if (corpusKeys) {
    for (const e of Object.values(employers)) {
      e.title_hidden_this_run = e.title_hidden;
      e.published = 0;
      if (titleHidden) e.title_hidden = 0;
    }
    for (const row of merged.values()) {
      const e = employers[row.company_id];
      // Flagged on the ROW as well as counted, so the check can say WHICH key is missing instead
      // of only that a total is off. Recomputed every write; a carried flag is never trusted.
      delete row.published;
      if (corpusKeys.has(row.key)) { e.published++; row.published = true; }
      else if (titleHidden && titleHidden(row)) e.title_hidden++;
    }
    // A corpus row can sit outside the inventory only when it is neither in box nor unresolved,
    // which the corpus never holds. Counted rather than assumed, so the day it happens it shows.
    for (const j of corpus) {
      if (merged.has(j.key)) continue;
      (employers[j.company_id] ??= blank()).published++;
    }
    for (const [id, n] of Object.entries(fromCorpus)) employers[id].from_corpus = n;
  }

  const carried = [...merged.values()].filter(r => r.carried_from).length;
  const stale = [...merged.values()].filter(r => r.stale).length;
  return {
    generated_at: generatedAt,
    // What `published` means in THIS file. A reader (and the gate) that finds no basis marker is
    // looking at an inventory written before WP-0.1 and must not judge it by the new rule.
    ...(corpusKeys ? { published_basis: PUBLISHED_BASIS } : {}),
    partial,
    carried_rows: carried,
    stale_carried_rows: stale,
    carried_note: carried
      ? `${carried} row(s) carried from an earlier run, because their employer was not read in `
        + 'full this run (incremental, truncated, skipped or failed). Absence from one run is not '
        + `evidence of closure for those employers.${stale ? ` ${stale} of them are older than `
        + `${STALE_CARRIED_DAYS} days with no board evidence, flagged stale and kept.` : ''}`
      : null,
    employers,
    jobs: [...merged.values()],
  };
}

/**
 * The two inputs that authorise expiry, and the whole of the judgement behind them.
 *
 * `recordSightings` marks a requisition CLOSED when its employer is in `okCompanies` and its key
 * is absent from `liveKeys`. That flag is sticky and it is silent: the role simply stops being
 * offered. So everything about which employers may expire, and against what, is decided here.
 *
 * ## What went wrong
 *
 * The rule was `r.ok && !r.truncated && !r.skipped`. An INCREMENTAL read satisfies all three and
 * returns a delta, not a board. On 2026-08-20T01:42:11.141Z Meta read incrementally, found
 * nothing had changed overnight, returned `ok:true, count:0, incremental:true`, and 106 live
 * requisitions were closed in one batch (meta 89, rivian 6, servicenow 4, lamresearch 3,
 * microsoft 2, synopsys 2). The coach opened three of the Meta ones by hand on 2026-08-26 and
 * every one was still posted.
 *
 * ## The two rungs of authority
 *
 *   1. **Read in full** (`readInFullResult`): the fetch IS the board, so absence is closure.
 *      One shared definition with mergeCensus, which had the incremental clause all along.
 *   2. **States its own board**: an incremental adapter that enumerated a complete sitemap knows
 *      every URL the employer publishes even on a run where it fetched almost none of them. It
 *      reports `board_urls` and `board_complete`, and that is enough to expire precisely.
 *
 * Rung 2 is what stops rung 1 being a leak. Rung 3 is incremental on every run once it has
 * converged, so without it those employers could never close a requisition again and the ledger
 * would fill with roles that were taken down months ago.
 *
 * A ledger entry that cannot be resolved to a board address is kept LIVE, never closed: the same
 * asymmetry the slug prefilter uses, where unknown is never read as "no".
 *
 * @param {object[]} results this run's per-employer fetch results
 * @param {object}   seen    the sightings ledger
 */
export function expiryInputs({ results = [], seen = {}, openElsewhere = [] } = {}) {
  const okCompanies = new Set(results.filter(readInFullResult).map(r => r.company));
  // Every key the feeds returned this run, BEFORE the title prefilter and the geo gate.
  // Expiry is judged against this, so "closed" means the employer took the req down, not that
  // it stopped matching her tracks or moved out of the commute box.
  const liveKeys = new Set(
    results.filter(readInFullResult).flatMap(r => (r.jobs ?? []).map(j => jobKey(j)))
  );

  // A shared feed carries only the postings inside its area and names the rest of each board by id (lib/feed.mjs listedOnly).
  for (const r of results) if (readInFullResult(r)) for (const id of r.listed_only ?? []) liveKeys.add(jobKey({ company_id: r.company, ats_id: id }));
  // And a job whose own page was open this run and names only places outside the area: it leaves the list, and it has not closed (lib/list-vs-page.mjs).
  for (const key of openElsewhere) liveKeys.add(key);

  let boardExpired = 0;
  // A second board's list is not the employer's board of record (isSecondBoardRead): it closes nothing.
  const boards = boardsOfRecord(results, isSecondBoardRead);
  for (const r of results) {
    const board = readInFullResult(r) ? null : boards.get(r.company);
    if (!board) continue;
    okCompanies.add(r.company);
    for (const j of r.jobs ?? []) liveKeys.add(jobKey(j));
    for (const [k, v] of Object.entries(seen)) {
      if (v.company_id !== r.company) continue;
      if (v.closed) continue;
      const boardUrl = v.source_url ?? v.apply_url;
      if (!boardUrl || board.has(boardUrl)) liveKeys.add(k);
      else boardExpired++;
    }
  }
  return { okCompanies, liveKeys, boardExpired };
}

/**
 * The corpus this run did not read, carried forward so that a delta is not published as a board.
 *
 * ## The defect
 *
 * `jobs.json` is rebuilt from THIS RUN'S fetch. For workday, greenhouse, ashby, eightfold and
 * httpjson that is correct: each re-reads its employer's whole board every run, so absence from
 * the fetch is closure. For rung 3 it is wrong, and it became wrong silently on 2026-08-20 when
 * the read log landed. That adapter costs one request per requisition, so it is incremental by
 * necessity: `selectJobUrls` returns only the URLs whose `lastmod` moved or that we have never
 * fetched. Its result is a DELTA. Publishing a delta as a corpus means an employer's board
 * shrinks to whatever it edited last night.
 *
 * Measured on the 2026-08-25 sweep, and this is the whole of the `jsonld-zero-published-systemic`
 * row: eleven employers on that adapter (intuit, servicenow, amd, synopsys, netapp, lamresearch,
 * kaiser, coursera, rivian, meta, google) hold 1,638 in-box requisitions between them in
 * `box-inventory.json`, which is cumulative and therefore honest, and published FIVE. Not because
 * anything scored badly, and not because enrichment failed: because a run that read ten pages
 * published ten pages and dropped the other 1,628 on the floor.
 *
 * The same defect hits any employer whose read merely FAILED. One HTTP 500 from Adobe emptied its
 * whole section of the digest until the next run. store.mjs has protected `seen.json` from that
 * since early on; the corpus was never given the same protection.
 *
 * ## The rule
 *
 * Exactly the rule `mergeCensus` already applies to the census, and `readInFullResult` is now the
 * single definition both of them share:
 *
 *   read in full (ok, not truncated, not skipped, not incremental) → this run's set is the board
 *   anything else                                                  → last run's rows are held
 *
 * ## Why this is not just carrying stale rows forever
 *
 * Three things retire a held row, and between them they are strictly more precise than deleting
 * the whole board every run:
 *
 *   1. The employer is eventually read in full, and the row is simply not re-held.
 *   2. The row is closed in `seen.json` by the ordinary expiry path.
 *   3. **The employer states its own board and the row is not on it.** An adapter that enumerates
 *      a sitemap knows every URL the employer currently publishes even on a run where it fetches
 *      almost none of them, so it reports `board_urls`. A held row whose page is gone from that
 *      list is dropped here and then closed by expiry. `board_complete` guards it: an enumeration
 *      that could have missed a child sitemap authorises nothing.
 *
 * Held rows are re-scored by the normal path, so freshness decays honestly and a profile change
 * reaches them. They carry `held_from` so nothing downstream mistakes an accumulated corpus for
 * a freshly read one, exactly as `carried_from` does in the census.
 *
 * @param {object[]} previousJobs  last run's `jobs.json` rows
 * @param {object[]} results       this run's per-employer fetch results
 * @param {Set<string>} fetchedKeys job keys this run actually produced
 * @param {object} seen            the sightings ledger, for the closed check
 */
/**
 * Rows a liveness check has PROVEN are no longer open, removed before anything is built from them.
 *
 * The coach clicked a Rivian link off her list on 2026-08-27 and got a 404. That requisition was in
 * the corpus, on her list, and dead, and the reason is that nothing had fetched it since the day
 * it was first read: its URL was still in Rivian's sitemap, so `skipped_known` excluded it from
 * every later run, and `heldCorpus` retires a row only when it leaves the board, when its
 * employer is read in full, or at 45 days. It satisfied none of those at 26 days old.
 *
 * `verify-live.mjs` fetches requisitions on a runner and records what they answered. This is
 * where that evidence acts on the corpus, and it is deliberately at the gate rather than at
 * publication: jobs.json is what the digest, the census, the shortlist and the audit report are
 * all built from, so a dead row removed here is removed from every one of them at once.
 *
 * `unknown` is not dead and is never dropped. A bot wall or a timeout says nothing about whether
 * the job is open, and treating it as a no would quietly empty her corpus the first time an
 * employer added Cloudflare.
 */

/**
 * In the shared sweep (emit-feed) an open ledger entry is LOST when it was read and then not carried into the feed: it is flagged
 * `filtered_out`, or no held row carries its key. The ledger entry then does not make its page known (lib/page-memory.mjs pageMemory), so a
 * page nothing else remembers is read, and one the read log holds is read again once per loss (lostPagesToReadOnce).
 * Measured 2026-12-16: Google (1,146 filtered_out entries) and Meta (34 of 43 hers open, unflagged, held nowhere).
 */
export function lostFromFeedKey(key, entry, heldKeys, emitFeed) {
  return Boolean(emitFeed) && !entry?.closed && Boolean(entry?.filtered_out || !heldKeys.has(key));
}
/**
 * The one-time repair of the second-board closures (2026-12-24, see isSecondBoardRead). From 2026-12-16, when the second board shipped,
 * until the fix, a run that read an employer only through its second board closed every ledger entry of that employer the second site
 * did not list, held or freshly confirmed alike (review 2026-12-24: 65 held and 89 not held in her own ledger, 294 held in the feed's).
 *
 * Scope, frozen so it cannot widen: the employers that HAD a second board before the fix (`SECOND_BOARD_EMPLOYERS_BEFORE_FIX`, read from
 * the registry at a2512af5), closures inside the window, and each entry at most once (`reopened_at` is kept by recordSightings, so a later
 * genuine closure stays closed). A genuine primary closure inside the window is reopened too; that costs a ledger entry and nothing she
 * sees (held rows come only from the previous corpus, and every list is liveness-gated), and the next read in full closes it again, while
 * leaving a wrong closure would lose a live role for good. Unknown is never read as dead. Returns the count per employer.
 */
export const SECOND_BOARD_CLOSURE_WINDOW = Object.freeze({ from: '2026-12-16T00:00:00Z', to: '2026-12-26T23:59:59Z' });
export const SECOND_BOARD_EMPLOYERS_BEFORE_FIX = Object.freeze(['adobe', 'cisco', 'ebay', 'hpe', 'abbott', 'acrisure']);
export function reopenSecondBoardClosures(seen, { nowISO, window = SECOND_BOARD_CLOSURE_WINDOW, employers = SECOND_BOARD_EMPLOYERS_BEFORE_FIX } = {}) {
  const withSecond = new Set(employers);
  const by = {};
  for (const v of Object.values(seen ?? {})) {
    if (!v?.closed || v.reopened_at || !withSecond.has(v.company_id)) continue;
    if (!(v.closed_at >= window.from && v.closed_at <= window.to)) continue;
    v.closed = false; delete v.closed_at;
    v.reopened_at = nowISO; v.reopened_reason = 'second_board_closure_void';
    by[v.company_id] = (by[v.company_id] ?? 0) + 1;
  }
  return { reopened: Object.values(by).reduce((a, b) => a + b, 0), by_company: by };
}

/**
 * The pages a reopened entry must be READ again from, or reopening it brings nothing back: held rows come only from the previous corpus,
 * and the second board skips every page its read log calls known. An entry reopened and not confirmed since names its page in two ways:
 * its own stored addresses, and any read-log address on the employer's second-board origin that carries its requisition id (Phenom pages
 * do: careers.cisco.com/global/en/job/CISCISGLOBAL2034202EXTERNALENGLOBAL/...). Ids shorter than 5 characters are not matched by substring.
 * Self-ending: once the page is read and the requisition confirmed, `last_confirmed` passes `reopened_at` and the entry is no longer named.
 */
export const REOPENED_READ_DAYS = 7;
export function reopenedPagesToRead({ seen, readLogUrls = [], companies = [], nowISO = null }) {
  const origins = new Map((companies ?? []).filter(c => c?.second_board?.descriptor?.origin).map(c => [c.id, c.second_board.descriptor.origin]));
  // Only this repair's reopens (Meta, ServiceNow and Rivian were reopened for another reason on 2026-08-26), and only for
  // REOPENED_READ_DAYS: a page that is read but filtered out never gets a confirmation, and is not read again for ever (review 2026-12-24).
  const until = Date.parse(nowISO ?? new Date().toISOString()) - REOPENED_READ_DAYS * 864e5;
  const pending = Object.entries(seen ?? {}).filter(([, v]) => v?.reopened_reason === 'second_board_closure_void' && !v.closed
    && !(v.last_confirmed > v.reopened_at) && Date.parse(v.reopened_at) >= until);
  const out = new Set();
  const byOrigin = new Map();
  for (const u of readLogUrls) for (const o of origins.values()) if (String(u).startsWith(o)) { (byOrigin.get(o) ?? byOrigin.set(o, []).get(o)).push(u); break; }
  for (const [k, v] of pending) {
    for (const u of [v.source_url, v.apply_url]) if (u) out.add(u);
    const id = k.slice(k.indexOf(':') + 1);
    const o = origins.get(v.company_id);
    if (!o || id.length < 5) continue;
    // A number must not match inside a longer number (2027076 inside 20270761): no digit may touch a digit end of the id.
    const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`${/^\d/.test(id) ? '(?<!\\d)' : ''}${esc}${/\d$/.test(id) ? '(?!\\d)' : ''}`);
    for (const u of byOrigin.get(o) ?? []) if (re.test(u)) out.add(u);
  }
  return out;
}
/** The pages a sweep reads whatever the page memory says: reopened closures, and in the shared sweep pages lost from the feed. */
export function mustReadPages({ reopenPages = new Set(), lostFromFeed = new Set(), emitFeed = false } = {}) {
  return emitFeed ? new Set([...reopenPages, ...lostFromFeed]) : reopenPages;
}

/**
 * Pages lost from the shared feed that are read again ONCE per loss (second review 2026-12-24). A page is chosen only if the read log
 * holds it (it answered before) and that read is no later than the day the loss was recorded (`filtered_at`, else `last_seen`). A
 * re-read moves its read-log date past the loss, so a page that is read and again not carried is not read every run for ever; a page
 * that never answered is not in the read log and is not retried this way.
 */
export function lostPagesToReadOnce({ seen, heldKeys, readLogUrls = {}, emitFeed }) {
  const out = new Set();
  if (!emitFeed) return out;
  for (const [k, v] of Object.entries(seen ?? {})) {
    if (!lostFromFeedKey(k, v, heldKeys, true)) continue;
    const loss = String(v.filtered_at ?? v.last_seen ?? '').slice(0, 10);
    if (!loss) continue;
    for (const u of [v.source_url, v.apply_url]) {
      const d = u ? readLogUrls[pageKey(u)] ?? readLogUrls[u] : null;   // the log keeps page keys (lib/page-memory.mjs)
      if (d && String(d).slice(0, 10) <= loss) out.add(u);
    }
  }
  return out;
}

/**
 * The committed liveness evidence, or an empty set on the first run.
 *
 * Absent evidence must never look like evidence of death, so the empty shape is `{checks:{}}` and
 * dropDeadRows short-circuits on it. Read from DATA_DIR rather than a hard-coded path so a
 * fixture run against YOUWORK_DATA_DIR reads its own copy, like every other data file here.
 */
export async function loadLiveness(dir = DATA_DIR) {
  try {
    const l = await loadData('liveness', { dir: dir });
    return { generated_at: l.generated_at ?? null, checks: l.checks ?? {} };
  } catch {
    return { generated_at: null, checks: {} };
  }
}

export function dropDeadRows(rows, liveness, { keyOf = null } = {}) {
  const checks = liveness?.checks ?? {};
  if (!Object.keys(checks).length) return { kept: rows, dropped: [], by_company: {} };
  const kept = [];
  const dropped = [];
  const by_company = {};
  for (const row of rows) {
    const key = keyOf ? keyOf(row) : row.key;
    const e = key ? checks[key] : null;
    if (deadForRow(e, row)) {   // a verdict about an old ADDRESS does not follow the posting to its new one (lib/liveness.mjs)
      dropped.push({ key, company_id: row.company_id, title: row.title, state: e.state, reason: e.reason, checked_at: e.checked_at });
      by_company[row.company_id] = (by_company[row.company_id] ?? 0) + 1;
      continue;
    }
    kept.push(row);
  }
  return { kept, dropped, by_company };
}

/**
 * Each registered Workday employer's posting count from the universe sweep. The sweep keys a board in lower case (`workday:tenant|cluster|site`), so
 * the site is lower-cased here too: kept as the registry spells it, `NVRO_Careers` and `Chegg` never found their count (review 2026-12-23).
 */
export function workdayExpectedFrom(companies, universeSweep) {
  const m = new Map();
  for (const c of companies ?? []) {
    if (c.ats !== 'workday' || !c.host || !c.site) continue;
    const [tn, cl] = String(c.host).toLowerCase().split('.');
    const u = universeSweep?.[`workday:${tn}|${cl}|${String(c.site).toLowerCase()}`];
    if (u?.status === 'read' && u.postings > 0) m.set(c.id, u.postings);
  }
  return m;
}

export function heldCorpus({
  previousJobs = [], results = [], fetchedKeys = new Set(), readKeys = new Set(), seen = {}, heldFrom = null,
  nowISO = null, maxHeldDays = 45, freshJobs = [], pageOpenKeys = new Map(), pagePlaces = new Map(),
} = {}) {
  /**
   * A bound, so holding cannot become hoarding.
   *
   * The three retirement paths above are the right ones and they all depend on the employer
   * eventually answering. An employer that is truncated or failing on EVERY run answers none of
   * them, and without a ceiling its rows would sit in her corpus for ever, ageing quietly. She
   * would then be offered a requisition that closed months ago, with a freshness score that says
   * so and nothing that says why it is still here.
   *
   * 45 days is deliberately longer than a normal requisition's life and much shorter than
   * pruneSeen's 180, because the cost of the two mistakes is not symmetric: dropping a live role
   * costs her an application, and showing a stale one costs her a click. The count is reported so
   * a chronically unread employer shows up as an ageing-out number rather than as silence.
   */
  const now = nowISO ? Date.parse(nowISO) : NaN;
  const ageCutoff = Number.isFinite(now) ? now - maxHeldDays * 864e5 : null;
  const byId = new Map((results ?? []).map(r => [r.company, r]));
  // A second board's address list is not the employer's board of record (isSecondBoardRead): never a reason to drop a held row.
  const boards = boardsOfRecord(results, isSecondBoardRead);

  const jobs = [];
  const stats = {
    held: 0, by_reason: {}, off_board: 0, already_closed: 0, no_employer: 0, read_in_full: 0, aged_out: 0, duplicate_keys: 0,
    superseded: 0, reread_this_run: 0, unproven_location: 0, page_open: 0,
    by_company: {},
  };
  const offBoardSample = [];
  // One row per requisition. A duplicate already sitting in the previous corpus (servicenow:JB0075367
  // was published twice, identically, for weeks) is held forward by this loop for ever unless it is
  // collapsed here, because nothing downstream compares one held row to another.
  const heldKeys = new Set();

  for (const row of previousJobs) {
    if (!row?.key || !row.company_id) continue;
    if (fetchedKeys.has(row.key)) continue;                 // this run has a fresher copy
    // This run READ the requisition again and a gate dropped it (2026-12-23 review): the fresh copy is the truth, so the old copy is not
    // carried. Before this, a row the old SmartRecruiters reader had labelled with the wrong city was held forward under that label by any
    // short read, even when the same run read it in its real city and the commute gate dropped it.
    if (readKeys.has(row.key)) { stats.reread_this_run++; continue; }
    if (heldKeys.has(row.key)) { stats.duplicate_keys++; continue; }
    heldKeys.add(row.key);
    const r = byId.get(row.company_id);
    if (!r) { stats.no_employer++; continue; }               // employer left the registry
    // Absence from a board read in full is real, unless this run opened the requisition's own page and it is open (lib/list-vs-page.mjs).
    const pageOpen = pageOpenKeys.get(row.key);   // why it stays, or nothing
    if (readInFullResult(r) && !pageOpen) { stats.read_in_full++; continue; }
    if (seen[row.key]?.closed) { stats.already_closed++; continue; }

    // Its last CONFIRMED sighting, not the last time we held it forward. `last_seen` advances on
    // a held row (it is the most current record we have), so ageing against it would never
    // expire anything: the row would keep renewing its own lease. `last_held` is set by
    // recordSightings for exactly this, and its absence means the row was genuinely observed.
    const entry = seen[row.key];
    const confirmedAt = entry?.last_confirmed ?? entry?.last_seen ?? entry?.first_seen;
    // A SmartRecruiters career-site row the fixed reader did not produce has an unproven city: the old expansion sent location=, which the
    // site ignores, and labelled every row with the in-box city it was expanding (8 of 20 such rows were outside the box, measured
    // 2026-12-23). The fixed reader marks each row it writes (`location_proof`), so this is provenance, not a date: a run of the old reader
    // anywhere stamps no mark (review 2026-12-23). Such a row is not carried; if its city is real, the next read lists it through the
    // proven route. Counted per employer.
    if (row.source === 'srcareersite' && !row.location_proof) { stats.unproven_location++; (stats.unproven_location_by ??= {})[row.company_id] = (stats.unproven_location_by[row.company_id] || 0) + 1; continue; }
    if (ageCutoff && confirmedAt && Date.parse(confirmedAt) < ageCutoff) {
      stats.aged_out++;
      continue;
    }

    /**
     * A requisition the employer RE-ISSUED is not carried forward under its old id.
     *
     * Meta re-posted "Product Marketing Manager, Generative AI" a month later under a new id and
     * retired the old page; this loop kept shipping the old id because Meta is read incrementally
     * (never `board_complete`, so the board test below cannot run) and the age-out above counts
     * from the last confirmed read. See lib/supersede.mjs for the narrow rule and the incident.
     * Counted and sampled, because a row that vanishes silently is a coverage bug.
     */
    const twin = replacementFor(row, [...previousJobs, ...freshJobs], {
      confirmedAt: k => seen[k]?.last_confirmed ?? seen[k]?.last_seen ?? seen[k]?.first_seen,
    });
    if (twin) {
      stats.superseded++;
      (stats.superseded_sample ??= []).length < 5 && stats.superseded_sample.push(`${row.company_id}: ${row.title} (${row.key} replaced by ${twin.key}, ${twin.gap_days} days later)`);
      continue;
    }

    /**
     * The same requisition held under a second key: iCIMS serves one requisition at any title slug, so a retitle minted a
     * second address and both rows were carried forward (Sares Regis 6649, 2026-12-11). The row read more recently stays.
     * See lib/supersede.mjs `sameRequisitionReplacement`. Counted and sampled with the re-issues above.
     */
    const sibling = sameRequisitionReplacement(row, [...previousJobs, ...freshJobs], {
      confirmedAt: k => seen[k]?.last_confirmed ?? seen[k]?.last_seen ?? seen[k]?.first_seen,
      freshKeys: fetchedKeys,
    });
    if (sibling) {
      stats.superseded++;
      (stats.superseded_sample ??= []).length < 5 && stats.superseded_sample.push(`${row.company_id}: ${row.title} (${row.key} is the same requisition as ${sibling.key}, read more recently)`);
      continue;
    }

    const board = boards.get(row.company_id);
    if (board) {
      // The address we READ, which is the one the sitemap lists. `apply_url` is the employer's
      // own canonical link and is free to differ, so falling back to it without a stored
      // source_url would be comparing two different address spaces. An entry we cannot resolve
      // to a board address is HELD, never dropped: we cannot tell, so we do not close it.
      const boardUrl = row.source_url ?? row.apply_url;
      if (boardUrl && !board.has(boardUrl) && !pageOpen) {
        stats.off_board++;
        if (offBoardSample.length < 5) offBoardSample.push(`${row.company_id}: ${row.title}`);
        continue;
      }
    }

    // Back into the shape the pipeline hands to scoring. `ats_id` is recoverable exactly,
    // because jobKey is `${company_id}:${ats_id}` and company_id cannot contain a colon.
    // `fit`, `pick_id` and `rescued` are deliberately dropped: every one of them is re-derived
    // downstream, and carrying a stale score through a rescoring stage is how a corpus starts
    // disagreeing with itself.
    // `pulse_added_at` is a statement about ONE pulse and is not carried into a sweep's corpus.
    // `read_route` and `held_reason` are provenance of THIS run (docs/36 5.4): the previous row's are never carried.
    const { fit, pick_id, rescued, location, pulse_added_at, read_route: _route, held_reason: _reason, ...rest } = row;
    // Kept on the page's word alone: this board was read whole and does not list it. Named, so a board that keeps doing this is seen.
    const reason = pageOpen || heldReasonFor(r, confirmedAt, now);
    if (pageOpen) { stats.page_open++; (stats.page_open_by ??= {})[row.company_id] = (stats.page_open_by[row.company_id] ?? 0) + 1; }
    const named = pagePlaces.get(row.key);   // read off its page this run, for a row that had no place at all
    jobs.push({
      ...rest,
      ats_id: row.key.slice(row.company_id.length + 1),
      location_raw: named ?? location,
      ...(named ? { geo: classifyLocation(named) } : {}),
      held_from: heldFrom ?? null,
      read_route: 'held',
      held_reason: reason,
      ...(_route === 'feed' ? { from_feed: true } : {}),   // carried from the shared feed: a parity run must not count it as her own read
    });
    stats.by_reason[reason] = (stats.by_reason[reason] ?? 0) + 1;
    stats.held++;
    stats.by_company[row.company_id] = (stats.by_company[row.company_id] ?? 0) + 1;
  }

  if (offBoardSample.length) stats.off_board_sample = offBoardSample;
  return { jobs, stats };
}

/* ────────────────────────────────────────────────── workday search vocabulary */

/**
 * The queries a search-based board is asked for.
 *
 * Workday is 28 of the 65 registry employers and it is SEARCHED, not paged, so this
 * list, and nothing else, decides which of her tracks those employers can ever surface.
 * Two bugs lived here and both were invisible by construction: a track that is never
 * queried simply produces no roles, which is indistinguishable from an employer that
 * has none.
 *
 * 1. **Only the first `title_exact` of each track was used.** Six tracks, six queries.
 *    `eval-analyst`, her highest evidence-backed track, reached 28 employers through
 *    the single phrase "search quality", so "data annotation", "quality rater",
 *    "content quality" and "llm evaluation" were never asked for anywhere.
 *
 * 2. **`.slice(-2)` on a stopword-led phrase.** "trust and safety" became the literal
 *    query **"and safety"**. The entire trust-safety track had no usable Workday query
 *    at all, across every Workday employer, on every run. The live 2026-08-07 run
 *    returned 3 trust-safety roles out of 136.
 *
 * A track may now state its own `search_terms`, the candidate's own words beat anything
 * derived, and the derivation is only the fallback. The trailing generic terms stay:
 * they are the net that catches a title the vocabulary has not learned yet.
 */
const STOPWORD_LED = /^(?:and|or|the|of|in|for|to|a|an|at|on|with|&)\b/;

/**
 * Keys that must NOT be copied into health.json's per_company rows.
 *
 * Deliberately a DENYLIST. health.json is committed on every run, so the bulky payloads
 * have to stay out, but everything else is a diagnostic and the cost of losing one
 * silently has now been paid three times. Anything added here should be big or redundant,
 * never merely uninteresting: "uninteresting" is the judgement that ate the last three.
 */
export const PER_COMPANY_OMIT = new Set([
  'jobs',        // the corpus itself, megabytes
  'listed_only', // the shared feed's ids of postings it did not carry: a per-run input to expiry (expiryInputs), counted in health.ledger
  'read_urls',   // superseded by read_pages, which is its length
  'missed_urls', // superseded by missed_pages; the pages themselves are in the read log's `misses`
  // Every requisition URL the employer's sitemap lists. Meta's is 883 of them, 61KB in one
  // row, and it took health.json from 110KB to 1.58MB on the first live run that produced it.
  // It is a per-run input to expiry, not a diagnostic: `urls_known` is its length and
  // `board_complete` is the only fact about it anyone reads later.
  'board_urls',
]);

/**
 * The four broad nets, and they now run FIRST. Changed 2026-08-24.
 *
 * They used to be appended last, which meant that on any employer whose sweep ran out of
 * budget they were precisely the queries that never executed. Measured on the 2026-08-24 run,
 * from `health.json`:
 *
 *   tiktok  3601 truncated, "budget exhausted before `content`", 5 terms still full at the cap
 *   apple   1669 truncated, "budget exhausted before `field marketing`", term 25 of 42
 *   oracle  1896 truncated, exhausted before `global marketing`
 *
 * TikTok holds 22 of her 32 trust-safety roles and the highest-scoring in-box role in the whole
 * corpus (a Policy Manager at 80), and `content` is the broadest trust-safety net we have. It
 * never ran there. Ahead of it sat `product management`, from her LOWEST-priority track, added
 * six days earlier with a profile comment admitting its terms were untested against a live
 * board, reporting 2069 results on its own.
 *
 * Ordering broad-to-narrow is the right default independent of that defect: a broad query
 * returns a superset, so when the budget is cut short the run keeps the most coverage per
 * request. The narrow per-track terms then add precision with whatever budget remains.
 *
 * This changes only the ORDER in which we ask. The SET of terms is identical, and a test pins
 * that so this can never quietly become a coverage cut.
 */
/** The profile's broad search words that run first on every employer's search budget (`search.generic_nets`); none by default. */
const genericNets = profile => (profile?.search?.generic_nets ?? []).map(s => String(s).trim().toLowerCase()).filter(Boolean);

/**
 * The tracks in the order their terms are ASKED: her stated priority, highest first.
 *
 * Changed 2026-10-16 (WP-1-depth). The generic nets already ran first, but the per-track terms
 * followed `profile.tracks` in ARRAY order, and the array is in the order the tracks were
 * written, not the order she ranks them. `product-management` (priority 1, co-lead since the
 * 2026-09-07 coach ruling) is the LAST element, so on every employer whose wall-clock budget
 * runs out it was the first lane cut. Measured 2026-10-15 from `data/health.json`:
 *
 *   apple   "10 of 41 term(s) never queried": the tail ends `product manager, associate product
 *           manager, product management`
 *   tiktok  "12 of 41": the same three
 *   oracle  "24 of 41": `trust and safety`, `content policy`, `taxonomy` and the PM terms
 *
 * Sorted by `priority` ascending, with a missing or non-numeric priority last and the array
 * position as the tiebreak, so a profile that never ranks its tracks behaves exactly as before.
 * This changes only the ORDER in which we ask; the SET of terms is identical and a test pins it.
 */
export function tracksByPriority(tracks) {
  const rank = t => (Number.isFinite(t?.priority) ? t.priority : Infinity);
  return (tracks ?? [])
    .map((track, index) => ({ track, index }))
    .sort((a, b) => (rank(a.track) - rank(b.track)) || (a.index - b.index) || 0)
    .map(x => x.track);
}

/**
 * The terms, in the order they are asked, and which track(s) each belongs to.
 *
 * `termTracks` exists so the budget counter can say "the three terms never queried were
 * product-management's" instead of "three terms". A term two tracks share is attributed to both,
 * and a generic net or a registry row's own list belongs to no track.
 */
export function searchTermPlan(profile) {
  const norm = s => String(s).trim().toLowerCase();
  const NETS = genericNets(profile);
  const raw = [...NETS];
  const owners = {};
  const own = (term, trackId) => {
    const k = norm(term);
    if (!k) return;
    const list = (owners[k] ??= []);
    if (!list.includes(trackId)) list.push(trackId);
  };
  for (const track of tracksByPriority(profile.tracks)) {
    if (Array.isArray(track.search_terms) && track.search_terms.length) {
      for (const s of track.search_terms) { raw.push(s); own(s, track.id); }
      continue;
    }
    // Fallback: the first few exact titles, shortened to their two trailing words so the
    // query is broad enough to match real postings, unless shortening would strand a
    // stopword at the front, in which case the whole phrase is the honest query.
    for (const phrase of (track.title_exact ?? []).slice(0, 3)) {
      const short = phrase.split(' ').slice(-2).join(' ');
      const term = STOPWORD_LED.test(short) ? phrase : short;
      raw.push(term);
      own(term, track.id);
    }
  }
  const terms = [...new Set(raw.map(norm).filter(Boolean))];
  // A generic net is a net even when a track also lists it: it runs in the first four slots
  // either way, and attributing it to a lane would make a cut net read as a lane loss.
  const termTracks = {};
  for (const term of terms) {
    if (!NETS.includes(term) && owners[term]) termTracks[term] = owners[term];
  }
  return { terms, termTracks };
}

/**
 * A pulse never opens a browser. The pulse workflow does not install Chromium, so a browser row would fail on every pulse and write that failure into
 * health.json, where the scout's own self-test reads it as a stuck employer nobody investigates and refuses the next daily scout (found on the first
 * master scout after the rendered reader landed, 2026-10-29). The daily sweep reads these employers; a pulse is additive and skips them, saying so.
 */
export function pulseSkipReason(company, pulse) {
  if (!pulse || company?.ats !== 'rendered' || company.descriptor?.plain) return null;
  return 'a pulse does not open a browser; the daily sweep reads this employer, and none of its postings were expired';
}

/**
 * The last run's time for the page readers, which use it only to see that a page already read was EDITED since (lib/page-memory.mjs).
 * Null on a pulse and on the run that detects a vocabulary change: the read log is discarded on that run, so every page is read again once.
 */
export function incrementalSince({ pulse = false, vocabChanged = false, previousGeneratedAt = null } = {}) {
  if (pulse || vocabChanged) return null;
  return previousGeneratedAt ?? null;
}

export function searchTermsFor(profile) {
  return searchTermPlan(profile).terms;
}

/* ───────────────────────────────────────────────────────────── concurrency */

/** More than this share of the roles skipped by the enrichment budget refuses the write (corpusWriteVerdict, rule C). */
export const ENRICH_SKIP_REFUSE_SHARE = 0.5;
/** In-flight detail fetches allowed per employer. */
/**
 * What the previous shared feed already knew of each posting's own page (the shared sweep only): its description where that is a whole one, and
 * the places it named. Null when there is no such file.
 */
export function previousFeedRead(path) {
  if (!existsSync(path)) return null;
  try {
    const rows = (readFeed(path).rows ?? []).map(r => [`${r.company_id}:${r.ats_id}`, r]);
    return {
      bodies: new Map(rows.filter(([, r]) => String(r.description ?? '').length >= 200).map(([k, r]) => [k, r.description])),
      places: new Map(rows.filter(([, r]) => !namesNoPlace(r.location_raw)).map(([k, r]) => [k, r.location_raw])),
      eightfold: rows.filter(([, r]) => r.source === 'eightfold').map(([, r]) => r),
    };
  } catch (e) {
    console.error(`▸ previous feed unreadable, its descriptions and places are not carried: ${e.message}`);
    return null;
  }
}

/** Whether this process reads Workday's shared domain: only the shared feed's bay-area job (see the call in the fetch phase). */
export function sharedWorkdayRouteFor(args) {
  if (!args.includes('--emit-feed')) return false;
  return (args.find(a => a.startsWith('--feed-region='))?.split('=')[1] ?? 'bay-area') === 'bay-area';
}
/** When the spaced refill must be over: SPACED_REFILL_END_MS into the process (the feed job's 240 min limit less 40 to publish). */
export const SPACED_REFILL_END_MS = 200 * 60 * 1000;
export function spacedRefillEndAt(nowMs, uptimeMs) { return nowMs + SPACED_REFILL_END_MS - uptimeMs; }
export const ENRICH_PER_COMPANY = Number(process.env.ENRICH_PER_COMPANY || 3);

/* ──────────────────────────────────────────────────── enrichment scheduling */

/**
 * Order the roles that need a detail fetch so no employer's roles run back to back: one from each employer in turn.
 *
 * Roles arrive grouped by employer, and the enrichment pool takes them in that order, so one employer with a rate-limited detail route
 * (Microsoft's Eightfold route answered HTTP 429 and backed off, 2026-10-28) held every worker at once while the five-minute budget ran
 * out for everybody else: 1,552 of 2,480 roles shipped without a description and the corpus fell from 1,401 to 1,252. Round-robin
 * keeps the order within each employer.
 */
export function interleaveByCompany(jobs) {
  const queues = new Map();
  for (const j of jobs) { if (!queues.has(j.company_id)) queues.set(j.company_id, []); queues.get(j.company_id).push(j); }
  const out = [];
  for (let more = true; more;) {
    more = false;
    for (const q of queues.values()) if (q.length) { out.push(q.shift()); more = more || q.length > 0; }
  }
  return out;
}

/** At most `cap` calls in flight per employer: a detail route answering 429 sees a few requests at a time, not the whole pool. */
export function makeCompanyLimiter(cap) {
  const inflight = new Map();
  const waiters = new Map();
  return async function run(companyId, fn) {
    while ((inflight.get(companyId) ?? 0) >= cap) await new Promise(r => { (waiters.get(companyId) ?? waiters.set(companyId, []).get(companyId)).push(r); });
    inflight.set(companyId, (inflight.get(companyId) ?? 0) + 1);
    try { return await fn(); } finally {
      inflight.set(companyId, inflight.get(companyId) - 1);
      waiters.get(companyId)?.shift()?.();
    }
  };
}

/* ──────────────────────────────────────────────────── the corpus-write floor */

/**
 * May this run overwrite the committed corpus?
 *
 * CLAUDE.md has warned in prose since the repo was built: *"Never run a full `node
 * engine/scout.mjs` here. With no network it reaches no feed and writes an empty
 * `jobs.json` over the committed one."* Nothing in the code enforced it, and
 * `.claude/settings.json` pre-approves `Bash(node engine/scout.mjs:*)` without a prompt, so
 * the documented landmine was wired to a hair trigger. A warning that depends on somebody
 * having read a file is not a guard.
 *
 * Two rules, and the thresholds are measured rather than chosen:
 *
 *  A. **No employer answered.** Unambiguous. A registry of 63 employers does not go silent
 *     together because the market changed; it goes silent because this process has no
 *     network. There is no legitimate sweep with zero feeds.
 *
 *  B. **The number of answering employers collapsed** against the previous run. Measured
 *     across the 17 committed runs from 2026-08-17 to 2026-08-18, `companies_ok` ranged 46
 *     to 51 and never moved by more than one between adjacent runs. Half the previous
 *     figure is therefore about 25 points below anything ever observed, which is the point:
 *     it fires on a broken environment and never on a bad day at the boards.
 *
 * Deliberately NOT keyed to scored counts. Those move legitimately and hugely with the
 * profile: adding the product-management track took the apply band from 9 to 37 in one run.
 * A floor on scoring would block the change it is supposed to be neutral about. Feeds
 * answering is the fetch-side signal, and it is independent of every scoring decision.
 *
 * @returns {{write: boolean, reason: string|null}}
 */
export function corpusWriteVerdict({ companiesOk, previousOk = null, enrichSkipped = 0, enrichOf = 0, partial = false, pulse = false, fixtures = false, fixturesOverRealData = false, force = false, committedDataDir = false, onRunner = true, allowSessionWrite = false, feedRun = false }) {
  // A scoped run has already passed its own deliberate gate (--force-partial), and a pulse
  // reads a subset of the registry by design and exits early when it finds nothing. Neither
  // is the failure this guards.
  // Checked FIRST, and not overridable by --force-collapse, because it is about WHERE the run
  // would write rather than how much it found.
  //
  // `--fixtures` reads five canned boards and CLAUDE.md recommends it as one of the two safe
  // offline forms. It was not safe: it targets the real `data/` unless YOUWORK_DATA_DIR says
  // otherwise, so it published its 6 fixture roles over the 524-role corpus, closed 70 live
  // requisitions in the ledger, rewrote all three digests, and verify-data called the result
  // consistent, because it WAS internally consistent. Reproduced 2026-08-19. Recommending a
  // command as safe while it can do that is worse than not recommending it.
  if (fixtures && fixturesOverRealData) {
    return {
      write: false,
      reason: 'a --fixtures run reads canned boards, and this one would publish them over the '
        + 'real data/ directory. Point it somewhere else with YOUWORK_DATA_DIR=<dir>, or use '
        + '--dry-run. This is not overridable: there is no case for committing fixture output '
        + 'as the corpus.',
    };
  }

  // A sweep writes the committed corpus on a RUNNER, never from a session (<client folder>/70-link-resolver-plan.md section 5). Until the
  // environment's network policy is opened to the job-posting hosts this guard is invisible, because a session reaches no feed and the
  // floor below refuses an empty sweep. The day those hosts are allowed, a session's own sweep would answer, pass every floor, and write
  // data/ in parallel with the scheduled runners, whose results it would then race (CLAUDE.md section 6). Checked before the partial,
  // pulse and force exits so none of them is a way around it; `--allow-session-write` is the one explicit, deliberate override.
  if (committedDataDir && !onRunner && !allowSessionWrite) {
    return {
      write: false,
      reason: 'a sweep that asks every employer itself does not write the committed data/ directory from a session: the lists are rebuilt from the shared feed '
        + '(node engine/pull.mjs). Use --dry-run to look, point YOUWORK_DATA_DIR at a scratch copy, or pass --allow-session-write if you mean it.',
    };
  }

  if (partial || pulse) return { write: true, reason: null };
  if (force) return { write: true, reason: null };
  // A --fixtures run reads a handful of canned boards, so comparing its `companies_ok`
  // against a real sweep's is apples to oranges: measured, 5 against 51, and the collapse
  // rule refused a run that was behaving exactly as designed. Rule A below still applies to
  // it, because a fixtures run that answers for NO employer is broken whatever its source.
  if (fixtures && companiesOk) return { write: true, reason: null };

  if (!companiesOk) {
    return {
      write: false,
      reason: 'no employer feed answered at all. That is a broken environment, not an empty '
        + 'market: with no network every feed fails and this run would overwrite the committed '
        + 'corpus with nothing. If you meant to run offline, use --dry-run or --fixtures.',
    };
  }
  if (Number.isInteger(previousOk) && previousOk > 0 && companiesOk < Math.ceil(previousOk / 2)) {
    return {
      write: false,
      reason: `only ${companiesOk} employer feed(s) answered, against ${previousOk} on the previous `
        + 'run. Across every committed run the figure has moved by at most one, so a drop of this '
        + 'size is an outage on our side rather than a change in the market. Pass '
        + '--force-collapse to write anyway.',
    };
  }
  // C. The enrichment budget ran out for most of the roles. Measured 2026-10-28: 1,552 of 2,480 (63%) shipped with no fetched description,
  // scored low, and fell under the review bar, so the corpus lost 149 roles it had published that morning, and the committed result then failed
  // the scout's own delivery gate (every published position carries a description) and blocked the next scout. A thinner corpus is not a
  // fresher one: keep the last whole one and say why.
  if (!feedRun && enrichOf > 0 && enrichSkipped / enrichOf > ENRICH_SKIP_REFUSE_SHARE) {
    return {
      write: false,
      reason: `${enrichSkipped} of ${enrichOf} role(s) (${Math.round(100 * enrichSkipped / enrichOf)}%) got no description fetch because the enrichment budget ran out `
        + `(the limit is ${Math.round(100 * ENRICH_SKIP_REFUSE_SHARE)}%). Publishing them would score them low and drop roles that were published on the last run. `
        + 'Read health.enrich_budget_spent.slowest for the employer that spent it, or pass --force-collapse to write anyway.',
    };
  }
  return { write: true, reason: null };
}

/**
 * Make `target` hold exactly the rows of `next`, in place. A stage may hand back the very array it was given (a pulse passes the rows
 * straight through the held-corpus stage), and `target.length = 0` on an aliased array would empty both: found by the identity proof on
 * the first pulse run (0 new requisitions where the base found 5). Copy first, then replace.
 */
function replaceInPlace(target, next) {
  if (next === target) return;
  const copy = [...next];
  target.length = 0;
  target.push(...copy);
}

async function pool(items, n, worker) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await worker(items[idx], idx);
    }
  }));
  return out;
}

/* ─────────────────────────────────────────────────────────────────── main */

/**
 * THE SWEEP AS NAMED STAGES (plan 94 action 7, <client folder>/94-framework-robustness-plan.md).
 *
 * Stages marked EXTRACTED live in lib/sweep-stages.mjs and run through lib/stage.mjs, which records rows in, rows added, rows out and
 * rows dropped by reason in health.stages and fails loudly when `in + added = out + dropped` does not hold. Sections marked INLINE are
 * still in main() below, deliberately: each is either a read of shared mutable state across many later steps, a ledger write with a
 * documented order, or I/O whose extraction would need more than a byte-identity proof can cover this round. Each INLINE row names why.
 *
 *  # | section (comment in main)        | status    | in -> out                         | shared state it touches              | where rows leave
 * ---+----------------------------------+-----------+-----------------------------------+--------------------------------------+------------------------------------
 *  1 | fetch (listJobs, second pass)    | INLINE    | employers -> raw postings         | health top block, budgetSpent        | none (a failed read is a result, not a drop); I/O and time budgets
 *  1b| funnel, key collisions, census   | INLINE    | postings -> funnel, census        | funnel, census, health.census        | none; builds the ledgers the stages bump
 *  2 | title prefilter                  | EXTRACTED | postings -> title survivors       | funnel, census.title_hidden          | title_not_in_any_track
 *  3 | commute-box gate                 | EXTRACTED | survivors -> gated                | row.geo, funnel                      | out_of_box (ambiguous is kept)
 *  4 | enrichment                       | EXTRACTED | gated -> gated (mutated)          | rows, breaker, network               | none (a failed detail fetch keeps the old body)
 *  4b| re-gate                          | EXTRACTED | gated -> gated                    | row.geo, funnel, three headline counters | body_requires_out_of_box_office, remote_body_foreign_or_onsite, location_resolved_out_of_box
 *  4c| held corpus                      | EXTRACTED | gated -> gated + carried (added)  | funnel.held                          | none (carried rows are `added`)
 *  5a| liveness drop                    | EXTRACTED | gated -> not proven dead          | none                                 | proven_dead
 *  5 | sightings and expiry             | INLINE    | gated -> seen ledger              | seen.json (closed is sticky), order matters: before score | none; the only irreversible write, kept in view
 *  5b| score                            | EXTRACTED | gated -> scored                   | funnel                               | none
 *  5c| bands (alive, rescue, stretch)   | EXTRACTED | scored -> alive + rescued         | decisions                            | fatal, declined, below_review
 *  5d| funnel commit and diagnostics    | INLINE    | health.funnel, silent zeros, coverage drops, parse recall | census, previous health  | none; read-only reports over the stages above
 *  6a| pulse merge                      | EXTRACTED | bands -> merged bands             | pulse_added_at                       | already_in_corpus, rescue_never_rescored_by_a_pulse (carried rows are `added`)
 *  6c| campaign and pick ids            | INLINE    | merged bands (annotated in place) | pipeline.json read, seen.json pick numbers (minted once) | none
 *  7 | deep links, read log             | INLINE    | registry -> manual links          | read-log.json                        | none
 *  8 | payload rows                     | EXTRACTED | merged bands -> jobs.json rows    | none                                 | none (a pulse swaps in the carried row)
 *  8b| payload, digest, degradation     | INLINE    | rows -> payload, digest, brief    | health.degraded                      | none
 *  8d| write floor and the atomic write | INLINE    | files -> data/                    | commitAll (all or nothing)           | refuses the whole run, never part of it
 *
 * Every health.json key keeps its name, value and position; `stages` is added last. The wrapper runs before any file is written.
 */

async function main() {
  const profile = await readJsonFileExact(profilePath(PROFILE_ID));
  // Before anything is read: a profile key that is misspelled or missing would switch a rule off silently (lib/profile-keys.mjs).
  assertProfileKeys(profile, PROFILE_ID);
  classifyLocation('');   // a box with no towns stops the run here, before anything is read or written
  // A search over the shared feed checks the feed's contract first (lib/feed.mjs feedContract): another region's feed is refused,
  // a feed over 48 hours old is named in the run's health and on the console.
  let feedInput = null;
  if (process.env.YOUWORK_FEED) {
    const meta = feedMode().meta;
    const c = feedContract(meta, { region: BOX_MODE !== 'normal' ? BOX_MODE : (profile.feed_region ?? null) });
    if (c.refuse) { console.error(`✖ the shared feed is refused: ${c.refuse}. Pull the feed for this region, or correct feed_region in the profile.`); return 1; }
    feedInput = { generated_at: meta.generated_at, region: meta.region, produced_by_commit: meta.produced_by_commit, age_hours: c.age_hours, stale: c.stale, notes: c.notes, rows: meta.counts?.rows ?? null, no_description: meta.counts?.no_description ?? null };
    for (const n of c.notes) console.error(`▸ feed: ${n}`);
  }
  const registry = await loadRegistry();

  let companies = registry.companies;
  if (ONLY.length) companies = companies.filter(c => ONLY.includes(c.id));
  // "Selected zero rows" is a failing exit (plan 61 WP-0.6b). `--only=<typo> --force-partial` selected
  // nothing, published an EMPTY corpus over the real one (840 roles to 0, measured 2026-10-16) and
  // exited 0. A scoped run that matches no registry row did no work and must say so loudly.
  if (ONLY.length && !companies.length) {
    console.error(`--only=${ONLY.join(',')} matched no registry row. Nothing was fetched and nothing was written.`);
    return 2;
  }

  /**
   * A row that has been MERGED into another employer is not fetched.
   *
   * HPE acquired Juniper, and `careers.juniper.net` now serves HPE's Workday board. Fetching
   * both rows would read one board twice and put every requisition in front of her a second
   * time, under a second employer name, with a second pick code. Deleting the `juniper` row
   * instead would lose the fact that we deliberately watch that employer, and the next
   * registry-expansion pass would re-add it as a missing in-box company.
   *
   * So the row stays, records where its postings now come from, and is skipped here. Coverage
   * reports it as `merged` rather than as dark, which is the honest description: the roles ARE
   * being read, under the acquiring company's name.
   */
  const merged = companies.filter(isMergedRow);
  if (merged.length) {
    companies = companies.filter(c => !isMergedRow(c));
    for (const m of merged) {
      console.error(`▸ ${m.id} is merged into ${m.merged_into}; its postings arrive under that row`);
    }
  }

  const feedCompanies = companies.filter(c => c.ats !== 'manual_search');
  const manualCompanies = companies.filter(c => c.ats === 'manual_search');

  console.error(`▸ ${feedCompanies.length} feed employers, ${manualCompanies.length} deep-link employers`);

  /* 1 ─ fetch */
  // Workday is searched, not paged. The terms come from the profile's own track
  // vocabulary so this stays candidate-agnostic, a different profile searches for
  // different things without touching the adapter.
  // A track with no title_exact threw here and killed the entire run before a single
  // feed was read, a profile edit could take the whole search down.
  const { terms: searchTerms_unique, termTracks: searchTermTracks } = searchTermPlan(profile);
  console.error(`▸ ${searchTerms_unique.length} search terms for the search-based boards`);

  /* The incremental inputs the jsonld adapter needs.
   *
   * Rung 3 costs one request per REQUISITION rather than per page of results, so it is only
   * affordable incrementally: `since` lets the sitemap's own lastmod tell us what changed, and
   * `knownUrls` stops us re-fetching a page whose posting we already hold. Loaded before the
   * fetch rather than with the rest of the ledger in step 5, because the fetch is what needs it.
   *
   * A pulse deliberately passes NO `since`: it must notice anything the last sweep did not
   * already have, and its own additive-only merge is what keeps that cheap. */
  // Debris from a run that died between a write and its rename. `git add -A data/` in both
  // writing workflows would otherwise commit a `.tmp` file that looks like a backup, is not
  // one, and is the same size as the corpus. verify-data.mjs fails on one; this removes it.
  const swept = await sweepTempFiles();
  if (swept.length) console.error(`▸ swept ${swept.length} temp file(s) left by a previous run: ${swept.join(', ')}`);

  const seenForFetch = await loadSeen();
  const secondBoardRepair = reopenSecondBoardClosures(seenForFetch, { nowISO });   // the run's clock, so a page confirmed this run is not pending
  if (secondBoardRepair.reopened) console.error(`▸ reopened ${secondBoardRepair.reopened} ledger entr(ies) a second-board read had closed (${Object.entries(secondBoardRepair.by_company).map(([k, n]) => `${k} ${n}`).join(', ')}); their pages are read again`);
  let previousRun = await loadJobs();
  // The shared sweep (--emit-feed) holds its own previous FEED forward, not a scored corpus (it has none): see feedRowsAsJobs.
  if (flag('emit-feed') && !PULSE) {
    const prevFeed = [join(DATA_DIR, 'feed', 'previous.json.gz'), join(DATA_DIR, 'feed', FEED_FILE)].find(p => existsSync(p));
    if (prevFeed) {
      try {
        const doc = readFeed(prevFeed);
        const jobs = feedRowsAsJobs(doc);
        previousRun = { ...previousRun, jobs, generated_at: doc.generated_at ?? previousRun.generated_at };
        console.error(`▸ shared sweep: ${jobs.length} posting(s) of the previous feed are held forward for any employer not read in full this run`);
      } catch (e) { console.error(`▸ previous feed unreadable, nothing is held forward: ${e.message}`); }
    }
  }
  // Read before the fetch, because the fetch ORDER depends on who ran out of time last time.
  const previousHealthForOrder = await loadHealth();
  // The census is CUMULATIVE for employers we did not read in full. See mergeCensus.
  const previousInventory = await loadBoxInventory();
  /**
   * Everything rung 3 already knows it has read: the gated requisitions from the ledger, AND
   * the pages it fetched and correctly discarded, from the read log.
   *
   * The second half is the whole point, and its absence was the largest single waste in the
   * pipeline. `seen.json` only ever receives `gated` rows, so a page whose title failed the
   * prefilter left no trace and was re-fetched on every run for ever. Measured on the
   * 2026-08-20 corpus: AMD fetched 1,140 requisition pages against 19 ledger entries, Meta 432
   * against 80, Rivian 390 against 8. At one request per requisition that is most of a rung-3
   * run spent re-reading yesterday's rejects, and it is the real reason Meta never finishes
   * inside its 480-second budget. See store.mjs updateReadLog.
   */
  const readLog = await loadReadLog();
  const vocabFingerprint = vocabularyFingerprint(profile);
  // The shared sweep (--emit-feed) keeps no scored corpus, so a ledger entry marked `filtered_out` there is a posting that was read
  // and then NOT carried into the feed: it is unread as far as the feed is concerned, whatever the ledger says.
  // Measured 2026-12-16: all 1,146 open Google entries and 1,136 of the 1,146 pages in the read log were in that state.
  // A second kind of loss, measured 2026-12-16 on Meta: 34 of her 43 Meta rows sat in the ledger as open, unflagged entries and in the read log, yet no
  // row for them existed anywhere (the feed held 8 Meta rows). An open entry whose key no held row carries was read and then not carried, so it is lost too.
  const heldNow = new Set((previousRun.jobs ?? []).map(j => j.key).filter(Boolean));
  const isLost = (k, v) => lostFromFeedKey(k, v, heldNow, flag('emit-feed'));
  const lostOnce = lostPagesToReadOnce({ seen: seenForFetch, heldKeys: heldNow, readLogUrls: readLog.urls ?? {}, emitFeed: flag('emit-feed') });
  // Reopened second-board closures are read again in every sweep, the shared one and hers (reopenedPagesToRead).
  const reopenPages = reopenedPagesToRead({ seen: seenForFetch, readLogUrls: Object.keys(readLog.urls ?? {}), companies: registry.companies, nowISO });
  // What we remember of every page, by address: when it was last read and when its requisition was closed (lib/page-memory.mjs).
  const knownUrls = pageMemory({
    seen: seenForFetch, isLost, except: pageKeys(reopenPages),
    // A vocabulary change invalidates every decision the log encodes, so the log is not
    // consulted on the run that discovers one. updateReadLog clears it at the end of the run;
    // this is the same condition applied at the start, so the re-read happens THIS run rather
    // than one run late.
    readUrls: readLog.profile_fingerprint === vocabFingerprint ? readLog.urls ?? {} : {},
  });
  if (reopenPages.size) console.error(`▸ ${reopenPages.size} page(s) of reopened second-board closures are read again`);
  if (lostOnce.size) console.error(`▸ shared sweep: ${lostOnce.size} page(s) were read but never carried into the feed; they are read again once`);
  const vocabChanged = Boolean(readLog.profile_fingerprint) && readLog.profile_fingerprint !== vocabFingerprint;
  if (vocabChanged) {
    console.error('▸ the candidate\'s track vocabulary changed since the last run, so the rung-3 read log is '
      + 'discarded and every requisition page is re-read once. Otherwise a widened track could '
      + 'never see the pages the old vocabulary rejected.');
  }
  // Which employers we already hold at least one posting for. See the cold-start note where
  // this is used: it is what separates "nothing changed" from "we have never looked".
  const historyByCompany = new Set((previousRun.jobs ?? []).map(j => j.company_id).filter(Boolean));

  /**
   * Requisitions the CUMULATIVE census already confirms are inside her commute box.
   *
   * Handed to rung 3 so a recrawl reads them before it reads anything else. See the sort in
   * sitemap.mjs for why: Meta publishes 882 requisitions against a 480-second budget, so a
   * recrawl reads a slice chosen by `lastmod`, and two of them spent that whole budget on
   * whatever Meta had edited overnight while a February posting the coach had opened by hand sat
   * in the census, in box, unread.
   *
   * Built from box-inventory rather than from jobs.json deliberately: the corpus holds what we
   * PUBLISHED, and the rows worth recovering are precisely the ones that are in her box and are
   * not in the corpus.
   */
  const priorityUrls = new Set(
    (previousInventory?.jobs ?? [])
      .filter(r => r.verdict === 'in_box')
      .map(r => r.source_url ?? r.apply_url)
      .filter(Boolean)
  );
  if (priorityUrls.size) {
    console.error(`▸ ${priorityUrls.size} census-confirmed in-box URL(s) will be read before anything else on a rung-3 sweep`);
  }

  const universeSweep = (await readJsonFile(join(DATA_DIR, 'universe', 'board-sweep.json'), null))?.results ?? {};
  const noBodyKeys = new Set((previousRun.jobs ?? []).filter(j => j?.key && String(j.description ?? '').length < MIN_BODY).map(j => j.key));
  // What the shared sweep's own previous list knew of each posting's page: its description and its places (previousFeedRead).
  const before = flag('emit-feed') ? previousFeedRead(join(DATA_DIR, 'feed', 'previous.json.gz')) ?? previousFeedRead(join(DATA_DIR, 'feed', FEED_FILE)) : null;
  // The shared feed's Bay Area job also asks each Workday employer for its remote seats, and carries the descriptions its last run read for them.
  const READS_FOR_ALL = sharedWorkdayRouteFor(process.argv);
  const isRemoteSeat = places => ['us', 'plain'].includes(remoteSeatScope(places));
  const lastReads = READS_FOR_ALL ? readSharedReads(join(DATA_DIR, 'feed', `previous-${SHARED_READS_FILE}`), { log: m => console.error(m) }) : null;
  // Employers with no office here, on Workday: only this job may ask Workday's shared address, so it asks them for their remote seats too, after
  // its own employers (2026-12-28: 176 such employers held 365 remote jobs in the search's fields and no list ever asked them).
  const remoteOnlyWorkday = READS_FOR_ALL && !FIXTURES ? remoteOnlyOrder(await loadRemoteOnlyRows(), lastReads) : [];
  if (before) for (const r of lastReads?.remote.rows ?? []) {
    const k = `${r.company_id}:${r.ats_id}`;
    if (!before.bodies.has(k) && String(r.description ?? '').length >= 200) before.bodies.set(k, r.description);
    if (!before.places.has(k) && !namesNoPlace(r.location_raw)) before.places.set(k, r.location_raw);
  }
  // The two later jobs take what the Bay Area job read (lib/shared-reads.mjs) and ask only the employers it did not read.
  const feedRegionArg = opt('feed-region', '');
  const siblingFeed = (() => {
    const path = opt('sibling-feed', '');
    if (!path || !existsSync(path)) return null;
    try { return readFeed(path); } catch (e) { console.error(`▸ the other region's feed is unreadable, nothing is taken from it: ${e.message}`); return null; }
  })();
  const siblingReads = readSharedReads(opt('shared-reads', ''), { log: m => console.error(m) });
  const takeShared = flag('emit-feed') && !READS_FOR_ALL
    ? sharedReader({ region: feedRegionArg, bay: siblingFeed, reads: siblingReads, isRemote: isRemoteSeat, runId: process.env.GITHUB_RUN_ID ?? null, log: m => console.error(m) }) : () => null;
  // What earlier runs read of the boards that publish their job addresses (lib/address-file.mjs); the later jobs go on from the first one's,
  // and the first one from what all of the last run read.
  const laterReads = flag('emit-feed') && READS_FOR_ALL ? FEED_REGIONS.map(r => readSharedReads(join(DATA_DIR, 'feed', LATER_MEMORY_DIR, boardMemoryFileFor(r)), { log: m => console.error(m) })).filter(Boolean) : [];
  const lastBoards = flag('emit-feed') ? joinBoardMemory(boardMemory(READS_FOR_ALL ? lastReads : siblingReads, before?.eightfold ?? []), ...laterReads) : new Map();
  const fetchOpts = {
    addressFile: flag('emit-feed'), boardMemory: lastBoards,
    sharedAreas: READS_FOR_ALL,
    wholeBoard: BOX_MODE === 'remote',   // a remote seat is not listed under the office a registry row names (feeds.mjs eightfold.list)
    // Pages of reopened second-board closures, and in the shared sweep pages that were read and never carried into the feed: read whatever
    // the page memory says (lib/sitemap.mjs mustRead). Measured 2026-12-24 on feed run 51629748902's state: 1,231 such pages qualify once,
    // careers.cisco.com 176 and careers.hpe.com 106. Once per loss: lostPagesToReadOnce.
    mustReadUrls: mustReadPages({ reopenPages, emitFeed: flag('emit-feed'), lostFromFeed: lostOnce }),
    // Pages that failed lately, with how often: they wait before they are asked again (lib/page-memory.mjs missWaitDays).
    pageMisses: readLog.misses ?? {},
    // The run's clock, so an adapter that has to compute a date from a relative phrase
    // ("Posted 5 Days Ago") uses the same instant as sighting, scoring, naming and
    // persistence. Every other stage already shares nowISO; the feed adapters did not.
    nowMs: Date.parse(nowISO),
    // Workday sitemap route (lib/feeds.mjs workday._listViaSitemap): the stored key and last confirmation of every Workday requisition by its
    // page path, so a requisition read from its job page keeps the key the search interface minted, and the page budget per employer.
    workdayStored: (() => {
      const m = new Map();
      for (const [k, v] of Object.entries(seenForFetch)) {
        if (!v || v.closed || !v.company_id || !/myworkday/i.test(String(v.apply_url ?? v.source_url ?? ''))) continue;
        const path = workdayPathKey(v.apply_url ?? v.source_url);
        if (path) m.set(`${v.company_id}|${path}`, { ats_id: k.slice(v.company_id.length + 1), last_confirmed: v.last_confirmed ?? v.last_seen ?? null, has_description: !(noBodyKeys.has(k)) });
      }
      return m;
    })(),
    // Where each stored posting is, by key: a Workday page read without its list names the first office only (lib/feeds.mjs pageOffices).
    heldPlaces: new Map([...(before?.places ?? []), ...(previousRun.jobs ?? []).filter(j => j?.key && !namesNoPlace(j.location)).map(j => [j.key, j.location])]),
    // The board's own posting count per Workday employer, for the complete-sitemap rule (docs/36 5.2). Unknown means incomplete.
    workdayExpected: workdayExpectedFrom(registry.companies, universeSweep),
    workdayPageClock: createPageClock(),
    workdayPageBudget: flag('emit-feed') ? 450 : 150,
    // In a paced lane (below) a tenant gets a small, rotating share of its cluster's time, so the cluster's tenants are all reached.
    workdayLane: !FIXTURES && Number(opt('workday-lane-ms', '1')) > 0 ? { search_ms: 45000, pages: 6 } : null,
    // The shared feed run reads sitemap employers further (docs/39 2.2): 3x pages, 2.5x time. Her own daily sweep is unchanged.
    ...(flag('emit-feed') ? { feedScale: { cap: 3, ms: 2.5 } } : {}),
    searchTerms: searchTerms_unique,
    // term -> [track ids], so the budget counter can say WHICH lane an unreached term belonged to
    termTracks: searchTermTracks,
    knownUrls,
    priorityUrls,
    // Scout's OWN title prefilter, handed to the adapters that have no list call to run it on.
    // Rung 3 gets a URL and nothing else, so without this the only way to learn a title is to
    // download the page. Passing the same predicate rather than a second word list means the
    // slug filter can only ever drop what stage 2 would have dropped a moment later.
    titlePasses: t => titlePasses(t, profile),
    // Names the slugs that prefilter drops which still read like an eval-analyst or trust-safety seat.
    laneWatch: laneWatchFn(profile),
    trackWatch: trackWatchFn(profile),
    /**
     * The commute box as a slug predicate, for the same reason and with the same discipline.
     *
     * Returns true to KEEP. It keeps anything the classifier does not POSITIVELY rule out:
     * `out_of_box` from a recognised place name is the only verdict that drops a URL, so
     * `ambiguous` and an unrecognised place are both fetched. The gate that matters still runs
     * later on the real location from the real page; this only declines to spend a request on
     * Atlanta.
     *
     * `inferred` is what keeps that promise intact. classifyLocation now rules a string out when
     * it names no in-box city AND carries no United States marker, which is right when the
     * string is the employer's own location field and wrong when it is a URL path segment: a
     * slug says `/job/narnia/`, and a campus codename we have not learnt is not evidence of a
     * foreign posting. An inferred verdict is therefore read here as "unknown", never as "no".
     */
    // Not in the remote area: a remote job may sit under any city, so its address says nothing about it (lib/registry.mjs remoteReadable).
    placeInBox: BOX_MODE === 'remote' ? null : placeMayBeInBox,
    // The last run, for the page readers: a page read before it and edited since is read again (incrementalSince).
    since: incrementalSince({ pulse: PULSE, vocabChanged, previousGeneratedAt: previousRun.generated_at }),
  };
  const fetchStarted = Date.now();

  /**
   * A GLOBAL run budget, and a fetch order that cannot starve the same employers twice.
   *
   * There was no global deadline: only per-employer budgets, 180s for Workday and 150s for
   * rung 3. With 63 employers at a concurrency of 6 the worst case is 63/6 x 180s, about 31
   * minutes, against a workflow `timeout-minutes: 25`. A run that crosses that line is
   * CANCELLED, and the commit step never runs, so nothing is written: seen.json does not
   * advance, jobs.json stays yesterday's, and the digest looks perfectly healthy while being a
   * day old. That is the worst failure shape this repo has, and it was one slow employer away.
   *
   * It also made every cap increase a gamble, which is the practical problem: the honest fix
   * for a truncated board is to read more of it, and reading more of it is exactly what pushes
   * a run over the edge.
   *
   * So the budget is explicit and it is under the workflow's own timeout. When it is spent, the
   * employers not yet reached are recorded as SKIPPED with a named reason rather than fetched,
   * and the run writes everything it has. A skipped employer never has its postings expired,
   * which is the property that makes stopping early safe.
   *
   * The ORDER is what makes it converge rather than merely survive: the least recently ASKED employer
   * goes first, across runs, and one whose own host refused in the last 48 hours goes last
   * (orderForFetch, health.employer_asked). seen.json amortises the rest.
   */
  const RUN_BUDGET_MS = Number(opt('run-budget-ms', String(17 * 60 * 1000)));
  // A reader that walks many pages inside one employer (the SmartRecruiters city route, 8 s a page) stops at the run's own budget, so one
  // employer cannot carry the run past the workflow's timeout (review 2026-12-23); the board stays partial with the reason time_budget.
  fetchOpts.deadlineAt = FIXTURES ? null : fetchStarted + RUN_BUDGET_MS;
  // one 8 s floor and one refusal record for the SmartRecruiters careers host, shared by every career-site employer of this run (review 2026-12-23)
  // A fixture run asks no host, so it waits on no floor (the real floor made each fixture pulse 40 s slower, re-review 2026-12-23).
  fetchOpts.srRun = srRunState(FIXTURES ? { gapMs: 0 } : {});
  const askLog = askLogFromHealth(previousHealthForOrder);
  const wasStarvedLastRun = new Set(feedCompanies.filter(c => !askLog[c.id]).map(c => c.id));
  const fetchOrder = orderForFetch(feedCompanies, askLog, nowISO);
  const resting = fetchOrder.filter(c => askLog[c.id]?.outcome === ASK_OUTCOME.refused && Date.parse(nowISO) - Date.parse(askLog[c.id].asked_at) < REFUSER_REST_HOURS * 36e5).map(c => c.id);
  if (resting.length) console.error(`▸ ${resting.length} employer(s) whose own host refused in the last ${REFUSER_REST_HOURS} h go last, so their refusals do not stop a cluster before the others are asked: ${resting.slice(0, 8).join(', ')}${resting.length > 8 ? ' …' : ''}`);
  const starvedFirst = fetchOrder.filter(c => wasStarvedLastRun.has(c.id)).map(c => c.id);
  if (starvedFirst.length) {
    console.error(`▸ ${starvedFirst.length} employer(s) starved last run go first: `
      + `${starvedFirst.slice(0, 8).join(', ')}${starvedFirst.length > 8 ? ' …' : ''}`);
  }
  let budgetSpent = false;
  let secondPass = null;
  let workdayRetry = null;

  const readEmployer = async c => {
    const taken = takeShared(c);
    if (taken) return taken;
    // One job at a time asks Workday's shared address. The remote and extended jobs run together, so an employer whose own address IS that one
    // (Santa Clara University) is asked again by the extended job only.
    if (flag('emit-feed') && feedRegionArg === 'remote' && /^wd\d+\.myworkdaysite\.com$/.test(c.host ?? '')) return { ok: false, company: c.id, jobs: [], transient: true, ms: 0, error: 'its address is asked by one job at a time, and this is not that job' };
    if (Date.now() - fetchStarted > RUN_BUDGET_MS) {
      if (!budgetSpent) {
        budgetSpent = true;
        console.error(`▸ RUN BUDGET of ${Math.round(RUN_BUDGET_MS / 60000)} minutes spent. `
          + 'Remaining employers are skipped, not failed, and nothing of theirs is expired. '
          + 'They go first next run.');
      }
      return {
        ok: true, company: c.id, jobs: [],
        skipped: `run budget of ${Math.round(RUN_BUDGET_MS / 60000)}min spent before this employer `
          + 'was reached, it is first in line next run, and none of its postings were expired',
      };
    }
    if (!companyHasInBoxSite(c)) {
      return { ok: true, company: c.id, jobs: [], skipped: 'no in-box site declared' };
    }
    const pulseSkip = pulseSkipReason(c, PULSE);
    if (pulseSkip) return { ok: true, company: c.id, jobs: [], skipped: pulseSkip };
    /**
     * Whether we hold ANY posting for this employer already.
     *
     * Per employer, not global: `knownUrls` spans the whole corpus, so it cannot answer "have we ever read Cisco". Until 2026-12-25
     * the page reader needed this to read a new employer at all; now each page's own memory decides (lib/page-memory.mjs) and this only
     * labels a first read in the report.
     */
    // A recrawled employer is read as if we had never seen it: no memory of its pages at all.
    const recrawl = RECRAWL.has(c.id);
    const r = await listJobs(c, {
      ...fetchOpts,
      hasHistory: recrawl ? false : historyByCompany.has(c.id),
      ...(recrawl ? { knownUrls: new Set(), pageMisses: {} } : {}),
    });
    const mark = r.ok ? (r.truncated ? '~' : '✓') : '✗';
    // Say WHICH kind of partial read this was. "TRUNCATED" alone sent the last session
    // hunting for a failed page at thirteen employers when twelve of them had simply
    // hit the offset cap, which is a different fix.
    const why = r.truncated ? ` (TRUNCATED, ${r.truncated_reason ?? 'cause not recorded'})` : '';
    console.error(`  ${mark} ${c.id.padEnd(22)} ${r.ok ? `${r.jobs.length} postings${why}` : r.error} ${r.ms ? `(${r.ms}ms)` : ''}`);
    if (!r.ok && r.failure_probe) console.error(`      not JSON: ${r.failure_probe.content_type ?? 'no content-type'}, ${r.failure_probe.body_chars} chars, begins "${r.failure_probe.body_head}"`);
    return r;
  };
  /**
   * WORKDAY RUNS IN PACED LANES (2026-12-13). Workday refuses a burst by address and cluster and answers a steady reader (one request
   * every 25 s on wd5 was answered four times running), so its employers are not in the main pool, where a lane waiting for its gap would
   * hold one of six workers: they run one lane per cluster, each lane in order, beside the main pool, until the lane deadline. A lane
   * that is out of time reports the employer as skipped for time (counted), and the starved list puts it first on the next run.
   * `--workday-lane-ms=0` and fixture runs keep the single pool.
   */
  const laneMs = FIXTURES ? 0 : Number(opt('workday-lane-ms', String(Math.max(0, RUN_BUDGET_MS - 90 * 1000))));
  // The SmartRecruiters career sites share one host and one 8 s floor (review 2026-12-23): they run as one lane of their own beside the pool, so
  // employers waiting for that floor never hold the pool's workers.
  const isSrSite = c => c.ats === 'srcareersite';
  const useLanes = laneMs > 0 && fetchOrder.some(c => c.ats === 'workday' || isSrSite(c) || onEightfold(c));
  // WP2: a Retry-After cooldown stored by an earlier run (data/net-cooldowns.json) is honoured before the first request, and counted.
  const cooldownsLoaded = FIXTURES ? 0 : await installStoredCooldowns(DATA_DIR, politeness).catch(() => 0);
  /**
   * EARLY SECOND BOARDS (2026-12-24). The second-board pass below ran after every Workday lane, and the lanes may wait until the run's own
   * deadline, so in the feed run of 2026-12-23 all five second boards were cut ("run budget spent before the second board was read") and
   * recovered nothing. A second board is a different host, so nothing is gained by waiting: an employer whose primary read fails starts
   * its second-board read at once, in a side pool of at most 3 (the post-pass's own limit), never inside the lane. The post-pass uses that
   * result when the primary is still failed after the Workday second try, and reads the rest as before. Counted in health.second_board.started_early.
   */
  const earlySecond = earlySecondBoards({
    limit: Math.min(3, CONCURRENCY),
    needs: (c, r) => !FIXTURES && needsSecondBoard(c, r),
    // Checked when the read actually starts (a queued read waits for a slot): never past the run budget, and the reader's own clock
    // (max_ms, lib/jsonld-feed.mjs) is cut to the time left, so an early read cannot carry the run past its budget (review 2026-12-24).
    start: (c, r) => {
      const left = fetchStarted + RUN_BUDGET_MS - Date.now();
      if (left < 30_000) return { ...r, second_board_error: 'run budget spent before the second board was read' };
      return readSecondBoard({ c: { ...c, max_ms: Math.min(c.max_ms ?? 150_000, left - 15_000) }, primary: r, listJobs, log: m => console.error(m),
        opts: { ...fetchOpts, ...(RECRAWL.has(c.id) ? { knownUrls: new Set(), pageMisses: {} } : {}) } });
    },
  });
  const readEmployerAndSecond = earlySecond.wrap(readEmployer);
  const remoteOnlyReads = new Map();
  let results = useLanes ? [] : await pool(fetchOrder, CONCURRENCY, readEmployerAndSecond);
  if (useLanes) {
    // the Workday lane deadline applies only when there are Workday lanes (the career-site lane alone has the run's own deadline, fetchOpts.deadlineAt)
    // The shared Workday domain route (lib/feeds.mjs req; owner approval 2026-12-24) is on in ONE process only: the shared feed's bay-area job.
    // The feed runs three jobs at once, each with its own scheduler, and the shared host serves every walled employer of the cluster, so
    // routing all three would ask that host up to three times per gap (second review 2026-12-24). The other jobs and the clients' own
    // sweeps read the employer's own address, as before the route.
    setWorkdaySharedRoute(sharedWorkdayRouteFor(process.argv));
    if (fetchOrder.some(c => c.ats === 'workday')) politeness.setDeadline(fetchStarted + laneMs);
    const isWd = c => c.ats === 'workday';
    const lanes = new Map();
    for (const c of fetchOrder.filter(isWd)) { const k = familyOf(c.host); if (!lanes.has(k)) lanes.set(k, []); lanes.get(k).push(c); }
    for (const c of remoteOnlyWorkday) { const k = familyOf(c.host); if (!lanes.has(k)) lanes.set(k, []); }   // a server only these are on
    const srSites = fetchOrder.filter(isSrSite);   // their own lane, read in order; the run's deadline (fetchOpts.deadlineAt) ends a board mid-walk
    if (lanes.size) console.error(`▸ workday lanes: ${[...lanes].map(([k, v]) => `${k} x${v.length}`).join(', ')}; deadline ${Math.round(laneMs / 60000)} min`);
    const byIdx = new Map(fetchOrder.map((c, i) => [c.id, i]));
    const out = new Array(fetchOrder.length);
    const rest = fetchOrder.filter(c => !isWd(c) && !isSrSite(c) && !onEightfold(c));
    const [restRes, laneRes, srRes, efRes] = await Promise.all([
      pool(rest, CONCURRENCY, readEmployerAndSecond),
      Promise.all([...lanes].map(async ([k, list]) => {
        const o = []; for (const c of list) o.push(await readEmployerAndSecond(c));
        for (const c of remoteOnlyWorkday.filter(x => familyOf(x.host) === k)) remoteOnlyReads.set(c.id, await listRemoteOnly(c, fetchOpts));
        return o;
      })),
      (async () => { const o = []; for (const c of srSites) o.push(await readEmployer(c)); return o; })(),
      // One vendor counts every request from this address, so its employers take turns (lib/feeds.mjs readEightfoldLane).
      readEightfoldLane(fetchOrder.filter(onEightfold), readEmployerAndSecond, { endsAt: fetchOpts.deadlineAt }),
    ]);
    for (const [id, r] of efRes) out[byIdx.get(id)] = r;
    rest.forEach((c, i) => { out[byIdx.get(c.id)] = restRes[i]; });
    srSites.forEach((c, i) => { out[byIdx.get(c.id)] = srRes[i]; });
    [...lanes.values()].forEach((list, li) => list.forEach((c, i) => { out[byIdx.get(c.id)] = laneRes[li][i]; }));
    results = out;
    /* SECOND TRY for walled Workday tenants (ledger workday-cxs-address-throttled, docs/43): in the shared feed run only, a tenant that was walled
       (two refusals, never an answer) gets ONE more read after every lane has finished its first pass, spaced by the cluster gap (8 s floor) and
       bounded by its own deadline. Counted in health.workday_retry (tried, recovered), so whether a later attempt in the same run helps is a number. */
    const retryMs = flag('emit-feed') ? Number(opt('workday-retry-ms', '300000')) : 0;
    if (retryMs > 0) {
      politeness.setDeadline(Date.now() + retryMs);
      const again = [...lanes.values()].map(list => list.filter(c => { const r = out[byIdx.get(c.id)]; return r && !r.ok && politeness.unwallTenant(c.host, 'search'); }));
      const tried = again.flat();
      if (tried.length) {
        const second = await Promise.all(again.map(async list => { const o = []; for (const c of list) o.push(await readEmployer(c)); return o; }));
        let recovered = 0;
        again.forEach((list, li) => list.forEach((c, i) => { const r2 = second[li][i]; if (r2?.ok) { recovered++; out[byIdx.get(c.id)] = r2; } }));
        results = out;
        workdayRetry = { tried: tried.length, recovered, ms: retryMs, tenants: tried.slice(0, 40).map(c => c.id) };
        console.error(`▸ workday second try: ${recovered} of ${tried.length} walled tenants answered`);
      }
    }
    politeness.setDeadline(null);
  }
  /**
   * THE SECOND BOARD (lib/second-board.mjs, 2026-12-17). An employer whose primary read FAILED and whose registry row names its own careers
   * site is read once more through that site, here and not inside a Workday lane: the lane is one request series per cluster and a board of
   * hundreds of pages would hold every other tenant of that cluster. Counted in `health.second_board` (tried, recovered, postings, failed)
   * so a recovery is a number; an employer without a `second_board` is never touched.
   */
  let secondBoard = null;
  {
    const idxs = results.map((r, i) => (needsSecondBoard(fetchOrder[i], r) ? i : -1)).filter(i => i >= 0);
    if (idxs.length && !FIXTURES) {
      console.error(`▸ second board: ${idxs.length} employer(s) failed their primary read and name their own careers site`);
      const outcome = await pool(idxs, Math.min(3, CONCURRENCY), async i => {
        const c = fetchOrder[i];
        if (earlySecond.has(c.id)) {
          const r2 = await earlySecond.get(c.id);
          // the early read carried the primary failure it started from; the primary is still failed here (needsSecondBoard), so it stands
          return { i, r: r2?.ok ? r2 : { ...results[i], second_board_error: r2?.second_board_error ?? r2?.error ?? 'failed', second_board_origin: r2?.second_board_origin }, early: true };
        }
        if (Date.now() - fetchStarted > RUN_BUDGET_MS) return { i, r: { ...results[i], second_board_error: 'run budget spent before the second board was read' } };
        const recrawl = RECRAWL.has(c.id);
        const r = await readSecondBoard({ c, primary: results[i], listJobs, log: m => console.error(m),
          opts: { ...fetchOpts, ...(recrawl ? { knownUrls: new Set(), pageMisses: {} } : {}) } });
        return { i, r };
      });
      for (const { i, r } of outcome) results[i] = r;
      const got = outcome.filter(o => o.r.ok);
      secondBoard = {
        tried: outcome.length, recovered: got.length, failed: outcome.length - got.length,
        started_early: outcome.filter(o => o.early).length,
        // early reads started for an employer the Workday second try then recovered are not used; counted so none is silent
        started_early_unused: Math.max(0, earlySecond.size - outcome.filter(o => o.early).length),
        postings: got.reduce((n, o) => n + (o.r.jobs?.length ?? 0), 0),
        by_company: outcome.map(o => ({ company: fetchOrder[o.i].id, ok: Boolean(o.r.ok), postings: o.r.jobs?.length ?? 0, error: o.r.ok ? null : (o.r.second_board_error ?? o.r.error ?? null) })),
      };
      console.error(`▸ second board: ${secondBoard.recovered} of ${secondBoard.tried} recovered, ${secondBoard.postings} postings`);
    }
  }
  /**
   * SECOND PASS for an outage at one host (plan 93 phase 8). The 2026-11-14 pulse lost 87 Workday employers to one HTTP 521 at Workday's
   * edge: each had already retried three times in a few seconds, and nothing was seen for them until the next run. When several employers
   * fail with the same 5xx, the host is down, not the employers: wait, then ask each of them ONCE more. One extra attempt per employer, a
   * long wait, a small pool and a hard cap, so a host that stays down is asked a bounded number of times and never hammered. The pass is
   * counted in `health.second_pass` (tried, recovered, still_failing) so a recovery is a number and not a feeling.
   */
  {
    const edge = r => !r.ok && !r.skipped && r.transient && /HTTP 5\d\d/.test(String(r.error));
    const failed = results.filter(edge);
    const minWide = Number(opt('second-pass-min', '5'));
    const elapsed = Date.now() - fetchStarted;
    if (failed.length >= minWide && elapsed < RUN_BUDGET_MS * 0.6) {
      const waitMs = Number(opt('second-pass-wait-ms', '90000'));
      console.error(`▸ second pass: ${failed.length} employer(s) failed with a 5xx; waiting ${Math.round(waitMs / 1000)}s, then one more attempt each`);
      await new Promise(r => setTimeout(r, waitMs));
      const byId = new Map(feedCompanies.map(c => [c.id, c]));
      const redo = await pool(failed.slice(0, 150).map(r => byId.get(r.company)).filter(c => c && c.ats !== 'workday'), Math.min(3, CONCURRENCY), readEmployer);
      const redoBy = new Map(redo.map(r => [r.company, r]));
      results = results.map(r => (redoBy.has(r.company) ? redoBy.get(r.company) : r));
      secondPass = { tried: redo.length, recovered: redo.filter(r => r.ok).length, still_failing: redo.filter(r => !r.ok).length, wait_ms: waitMs };
      console.error(`▸ second pass: ${secondPass.recovered} of ${secondPass.tried} recovered`);
    }
  }
  // A rendered row may have started the one shared Chromium; close it so the process can exit (lib/render-board.mjs).
  await closeRenderer().catch(() => {});
  // Before anything reads the employers' own lists: a list that would retire most of an employer at once is not believed the first time.
  const boardsWithheld = withholdShrunkBoards(results, { seen: seenForFetch, previousHealth: previousHealthForOrder, isSecondBoard: isSecondBoardRead });
  for (const w of boardsWithheld) console.error(`▸ ${w.company}: its list of ${w.listed} would retire ${w.absent} of ${w.open} open postings; nothing is retired unless the next run says the same`);

  const remoteReads = takeRemoteReads(results), wholeReads = takeWholeReads(results), boards = takeBoardMemory(results, lastBoards);
  for (const [id, r] of remoteOnlyReads) remoteReads.set(id, r);

  // Three states, not two. A skipped employer is not a healthy one, and an employer that
  // answered with zero postings is the signature of a board token that resolves but is
  // wrong, previously indistinguishable from a company that genuinely has no openings.
  const health = {
    generated_at: nowISO,
    // When each employer was last asked and what it answered: the fetch order's memory across runs (orderForFetch).
    employer_asked: updateAskLog(askLog, results, nowISO),
    ...(BOX_MODE !== 'normal' ? { box: BOX_MODE } : {}),
    ...(feedInput ? { feed_input: feedInput } : {}),
    /**
     * WHICH CODE AND WHICH CONFIG PRODUCED THIS RUN. Recorded because reading it wrong cost real
     * time on 2026-08-19.
     *
     * A runner resolves `ref: github.ref_name` to the branch tip when the job STARTS, then rebases
     * its own data commit onto whatever the tip has become before pushing. So the commit a scout
     * run LANDS ON can be several commits ahead of the one it actually read, and the tree beside
     * health.json is not the tree that produced it. Twice in one session I read a run's numbers
     * against a registry it had never seen and drew the wrong conclusion about whether a facet had
     * been applied: nvidia reported unscoped while the registry sitting next to the file had its
     * facet configured, and the honest answer was that the run predated the change.
     *
     * `git rev-parse HEAD` in the checkout answers it exactly. Best-effort: a missing SHA is
     * recorded as null rather than failing a run over provenance.
     */
    ...(await (async () => {
      try {
        const { execFile } = await import('node:child_process');
        const sha = await new Promise((res) => {
          execFile('git', ['rev-parse', 'HEAD'], { cwd: join(HERE, '..') },
            (err, out) => res(err ? null : String(out).trim()));
        });
        return { produced_by_commit: sha };
      } catch { return { produced_by_commit: null }; }
    })()),
    companies_total: feedCompanies.length,
    companies_ok: results.filter(r => r.ok && !r.skipped).length,
    /**
     * Employers we gave up on, counted BESIDE the ratio rather than folded into it.
     *
     * `companies_total` is feedCompanies, so converting a dark employer to `manual_search`
     * removes it from the denominator and the headline ratio RISES. Measured 2026-08-21 across
     * one branch that closed six employers as terminal: 52/62 (83.9%) became 53/57 (93.0%), and
     * a real part of that nine points is employers leaving rather than answering.
     *
     * Giving up on an employer must never improve a coverage number. scout.mjs:1595 uses the
     * ratio for its `degraded` warning and the session-start hook prints it, so without this a
     * future session reads 93% and concludes coverage improved. A counter on both sides of the
     * gate, per the house rule.
     */
    companies_terminal: registry.companies.filter(c => c.terminal).length,
    ...(secondPass ? { second_pass: secondPass } : {}),
    ...(secondBoard ? { second_board: secondBoard } : {}),
    ...(secondBoardRepair.reopened || reopenPages.size ? { second_board_closures_reopened: { ...secondBoardRepair, pages_to_read: reopenPages.size } } : {}),
    ...(workdayRetry ? { workday_retry: workdayRetry } : {}),
    // ONE outage at a host is one line here, not N employer failures (plan 94 action 1). Judged after the second pass, so it names
    // only what is STILL failing. Held rows are the protection: a failed employer expires nothing (okCompanies) and keeps its rows.
    ...(() => { const o = classifyOutages(results); return o.detected ? { outage: o } : {}; })(),
    // The remote box reads only whole-board employers; who it could not read is named so a table can say so.
    ...(BOX_MODE === 'remote' ? { remote_unread: registry.remote_unread ?? [], remote_counts: registry.remote_counts ?? null } : {}),
    companies_skipped: results.filter(r => r.skipped).map(r => ({ company: r.company, reason: r.skipped })),
    companies_empty: results.filter(r => r.ok && !r.skipped && boardCount(r) === 0).map(r => r.company),
    failures: results.filter(r => !r.ok).map(r => ({
      company: r.company,
      error: r.error,
      transient: !!r.transient,
      ...(r.failure_probe ? { failure_probe: r.failure_probe } : {}),
      confidence: feedCompanies.find(c => c.id === r.company)?.confidence,
    })),
    truncated: results.filter(r => r.truncated).map(r => r.company),
    // The DIAGNOSIS, not just the list. Committed every run, so the next session works
    // from what happened instead of re-deriving it from thirteen company names.
    truncated_detail: results.filter(r => r.truncated).map(r => ({
      company: r.company, count: r.jobs?.length ?? 0, reason: r.truncated_reason ?? null,
    })),
    per_company: results.map(r => ({
      /**
       * SPREAD, then override. This was a fixed field list and it has now eaten THREE
       * diagnostics, each one discovered only after somebody tried to read it:
       * `read_urls` (in feeds.mjs listJobs), `location_facet_available`, and on 2026-08-24
       * `location_facet_drift`, which feeds.mjs has been computing and which reached
       * health.json for zero of 63 employers.
       *
       * The last one was the most expensive, because two ledger rows CLOSED employers
       * (hpe, broadcom) citing "location_facet_drift absent" as evidence the scope was
       * complete. That absence was guaranteed by this allowlist whether the scope was
       * complete or not, so the check could only ever have passed. A guard that cannot
       * fail is not a guard.
       *
       * The ledger row `feeds-allowlist` prescribed exactly this fix and named the
       * precedent: probe.mjs already spreads and overrides for descriptors, for this
       * stated reason. A denylist is the right shape here because the things that must
       * NOT be copied are few, known, and bulky, while the diagnostics are many and keep
       * being added. A new diagnostic now reaches health.json by default; the failure
       * mode flips from silent loss to visible growth.
       */
      ...Object.fromEntries(Object.entries(r).filter(([k]) => !PER_COMPANY_OMIT.has(k))),
      company: r.company, ok: r.ok, count: boardCount(r),
      // The length of the omitted board_urls, so the row still says how much of the employer's
      // board this run saw even though the list itself is too big to commit.
      board_urls_count: Array.isArray(r.board_urls) ? r.board_urls.length : null,
      // `ms` has always been measured by listJobs and thrown away here. Nothing recorded
      // how long a feed took, so there was no way to tell an employer that is merely slow
      // from one that is timing out, and no way to see the cost of a change to the search.
      // Raising Workday's search terms 9 -> 36 and its depth cap 100 -> 200 makes that the
      // question to be able to answer after the next run rather than guess at.
      ms: r.ms ?? null,
      truncated: !!r.truncated, truncated_reason: r.truncated_reason ?? null,
      skipped: r.skipped ?? null, error: r.error ?? null,
      location_scoped: r.location_scoped ?? null,
      facet_check: r.facet_check ?? null,
      facet_granularity: r.facet_granularity ?? null,
      /**
       * The facet this tenant offers, when it has none configured, FORWARDED, not dropped.
       *
       * `feeds.mjs` reads Workday's own facet catalogue out of a response we already fetch and
       * `listJobs` forwards it, but this map was a fixed field list that did not copy it, so the
       * discovery died at the last inch: `location_facet_available` was present for zero of 63
       * employers in health.json while nine Workday boards truncated for want of exactly it. The
       * ledger's own next action ("read health.json after the next run") could never be satisfied.
       * A discovery nobody can read is not a discovery.
       */
      location_facet_available: r.location_facet_available ?? null,
      location_facet_none: r.location_facet_none ?? null,
      // What the board said it holds, beside what we read from it.
      board_reported: r.board_reported ?? null,
      ...(r.refill ? { refill: r.refill } : {}),   // pages asked again because they repeated a posting (feeds.mjs, Eightfold)
      /**
       * Rows the mapping read and that we refused to publish because their apply link did not
       * resolve. Zero on every employer today, and the point is that it will not stay zero
       * silently: an apply_url_template depends on a row field the descriptor's `map` never
       * declares, so the day the employer renames that field every one of its rows becomes
       * unpublishable at once. Dropping them is right (a fabricated ATS URL is
       * indistinguishable from a real one until she clicks it) and dropping them quietly is
       * not, which is what this counter is for.
       */
      unlinkable: r.unlinkable ?? null,
      unlinkable_reason: r.unlinkable_reason ?? null,
      /**
       * Was this an INCREMENTAL read? census.mjs cannot tell a converged employer from a broken
       * one without it, and it reported five healthy boards as `no route: the feed answered with
       * nothing` on 2026-08-20 for exactly that reason.
       *
       * This is the SECOND allowlist to eat a field in one day (feeds.mjs listJobs was the
       * first, and it ate read_urls). Both are filed as one ledger row, feeds-allowlist: the fix
       * is to spread and override rather than enumerate, which is what probe.mjs already does
       * for descriptors and for this exact stated reason.
       */
      incremental: r.incremental ?? null,
      read_pages: (r.read_urls ?? []).length || null,
      missed_pages: (r.missed_urls ?? []).length || null,
      /**
       * Search terms this employer's sweep never asked, as a COUNT, with the full accounting
       * (`term_accounting`: planned, queried, unreached by track, per-term cost, the budget
       * applied) riding in through the spread above. `null` means the employer's adapter does not
       * sweep by search term, which is not the same statement as 0 and must not read as one.
       */
      unreached_terms: r.term_accounting ? r.term_accounting.unreached : null,
    })),
    // Employers whose location facet was sent and silently ignored. This is its own
    // category because the fallback keeps the data correct while the CONFIG stays wrong, 
    // the run looks healthy and will keep paying full price until someone re-discovers
    // the facet parameter for that tenant.
    facets_ignored: results
      .filter(r => r.facet_check?.verdict === 'ignored')
      .map(r => ({ company: r.company, ...r.facet_check })),
    /**
     * FAILED CALLBACKS, ROUTED TO AN INVESTIGATION. The coach's standing instruction,
     * 2026-08-15: *"any call back failed is flagged, followed by an investigation and
     * resolution for proper interface all times."*
     *
     * A failure that is only logged is a failure nobody acts on. Every employer whose fetch
     * did not succeed is listed here with what we know and what should happen next, and the
     * probe workflow reads this list so the follow-up is automatic rather than remembered.
     *
     * The `action` is the whole point: "HTTP 422" is a log line, "the Workday site path is
     * wrong, run discover --repair" is an instruction.
     */
    needs_investigation: results.filter(r => !r.ok).map(r => {
      const c = feedCompanies.find(x => x.id === r.company) ?? {};
      const status = Number(r.status ?? 0);
      let cause, action;
      if (r.token_health) {
        cause = `page token ${r.token_health.state}`;
        action = r.token_health.mitigation ?? 'run probe.mjs for this employer';
      } else if (r.robots?.verdict === 'disallowed') {
        cause = 'robots.txt declines automated access';
        action = 'none, this employer stays a manual link by design, not a defect';
      } else if (c.ats === 'workday' && (status === 422 || status === 401)) {
        cause = 'Workday site path is wrong (422) or the site is internal (401)';
        action = 'the monthly repair proposes the right site: node engine/evidence-pull.mjs';
      } else if (/board not found/.test(r.error ?? '')) {
        cause = 'the board token does not resolve';
        action = 'the monthly repair looks up the hiring system again: node engine/evidence-pull.mjs';
      } else if (c.ats === 'httpjson' || c.ats === 'jsonld') {
        cause = 'a verified descriptor stopped working, the shape drifted or the route moved';
        action = 'node engine/probe.mjs --only=<employer>, which asks it again and investigates';
      } else if (r.transient) {
        cause = 'transient (rate limit or 5xx)';
        action = 'none yet, recheck next run before spending a probe on it';
      } else {
        cause = r.error ?? 'unclassified failure';
        action = 'node engine/probe.mjs --only=<employer>, for an investigation of this employer';
      }
      return { company: r.company, ats: c.ats ?? null, tier: c.tier ?? null, error: r.error ?? null, status: status || null, cause, action };
    }),
    // Employers this job took from the Bay Area job's read, and the ones it asked itself (lib/shared-reads.mjs).
    ...(flag('emit-feed') && !READS_FOR_ALL ? { shared_reads: { taken: results.filter(r => r.shared_from).length, asked: results.filter(r => !r.shared_from).length, ...(takeShared.why ? { none_because: takeShared.why } : {}) } } : {}),
    // Wall clock for the whole fetch phase, so a slow run is a number rather than a feeling.
    fetch_ms: Date.now() - fetchStarted,
  };

  if (HEALTH_ONLY) {
    health.politeness = politeness.counters();   // the refusal records (docs/41) belong in the probe's own output
    health.workday_shared_host = { ...WORKDAY_SHARED_HOST };
    console.log(JSON.stringify(health, null, 2));
    if (!DRY) await saveHealth(health);
    return;
  }

  const all = results.flatMap(r => r.jobs ?? []);
  health.jobs_fetched = all.length;

  /* 1b ─ per-employer funnel accounting.
   *
   * Every employer we ATTEMPTED gets a row, including the ones that failed or were skipped,
   * so a zero is always attributable. A dark employer with no row at all was previously
   * indistinguishable in the funnel from one that answered and had nothing. */
  const funnel = newFunnel();
  const stages = createStageRecorder();
  for (const c of feedCompanies) funnel.ensure(c.id);
  for (const j of all) funnel.bump(j.company_id, 'fetched');

  /* 1c ─ THE BOX CENSUS: the commute box, applied to everything fetched. See buildBoxCensus. */
  //
  // The employers whose read was location-scoped AND whose facet locationFilterHeld graded as
  // held. Both halves are required before an unresolved location may be read as in-box on the
  // strength of the scoping; see buildBoxCensus.
  const scopedHeld = scopedHeldSet(results);
  const { census, inventory: boxInventory, inferred_out: inferredOut } = buildBoxCensus(all, { scopedHeld });
  health.inferred_out = inferredOut;

  /**
   * COLLIDING IDENTITIES: two requisitions minted with the same key.
   *
   * Found by asking a census question of the inventory rather than by reading code: is any unit
   * counted twice? Six Intel requisitions arrived as `intel:Spotlight Job`, because the Workday
   * adapter read `bulletFields[0]` as an id and that slot held a badge.
   *
   * The miscount is the least of it. `seen.json` is keyed by the same jobKey, so those six shared
   * one ledger entry and their first_seen, closed detection and repost matching were all
   * last-writer-wins; and because the curated view dedupes by key, five of the six never reached
   * her at all. The extractor is fixed, and this is the standing guard, because an id that
   * collides is invisible everywhere else by construction: every stage downstream sees one row
   * and reports success.
   */
  const keyCounts = new Map();
  for (const j of all) {
    const k = jobKey(j);
    keyCounts.set(k, (keyCounts.get(k) ?? 0) + 1);
  }
  const collisions = [...keyCounts.entries()].filter(([, n]) => n > 1);
  health.key_collisions = collisions.map(([key, count]) => ({
    key, count,
    sample_titles: all.filter(j => jobKey(j) === key).slice(0, 4).map(j => j.title),
    note: 'these distinct requisitions were minted with ONE key, so seen.json holds one entry for '
      + 'all of them and the curated view shows one of them. The adapter for this employer is '
      + 'reading an id from a field that is not unique.',
  }));
  for (const c of health.key_collisions) {
    console.error(`▸ KEY COLLISION: ${c.count} requisitions share the key "${c.key}", `
      + `${c.count - 1} of them are invisible downstream. Saw: ${c.sample_titles.slice(0, 2).join(' | ')}`);
  }
  health.census = census;

  /* 2 ─ title prefilter (named stage, lib/sweep-stages.mjs titleFilterStage). It discards ~94% of everything fetched, so its
     drop count is recorded by the stage wrapper in health.stages as well as in the title_filtered_* fields below. */
  const titleStage = stages.run('title_filter', titleFilterStage, all, {
    profile, explainTitle, languageAdmits, jobKey, funnel, census, markTitleHidden, testFixtureTitle: TEST_FIXTURE_TITLE,
  });
  const titled = titleStage.rows;
  Object.assign(health, titleStage.health);

  /* 3 ─ commute-box gate (named stage, lib/sweep-stages.mjs locationGateStage) */
  const locStage = stages.run('location_gate', locationGateStage, titled, { funnel, classifyLocation, VERDICT });
  const gated = locStage.rows;
  const { inBox, outBox, ambig } = locStage.counts;
  Object.assign(health, locStage.health);
  console.error(`▸ ${all.length} postings → ${titled.length} title-relevant → ${inBox} in box, ${ambig} unclear, ${outBox} out`);

  /* 4 ─ enrich only survivors */
  /**
   * Bounded, for the same reason the fetch is.
   *
   * Enrichment is one request per surviving role, and the surviving set grows with every
   * coverage win this campaign lands. It had no budget at all, so the same cancellation that
   * the run budget now prevents at the fetch could simply happen here instead, one stage later,
   * with exactly the same consequence: the job is killed at 25 minutes and nothing is written.
   *
   * Stopping early here is cheap in a way stopping the fetch is not. A role that misses
   * enrichment still ships; it just carries the list endpoint's own summary rather than the
   * full description, so it scores on less. Losing a description is a worse score for one role.
   * Losing the run is a stale digest for everybody.
   */
  const byId = Object.fromEntries([...remoteOnlyWorkday, ...feedCompanies].map(c => [c.id, c]));
  // An employer's own careers site, read for descriptions only (lib/career-site-bodies.mjs): the sweep's transport, robots.txt first, and the same
  // politeness scheduler as every other paced read. Under the pass's deadline `pace` waits for the host's turn.
  const siteText = makeFetchText();
  const careerSiteDeps = {
    fetchText: siteText, robots: url => robotsGate(url, { fetchText: siteText }), turn: url => politeness.pace(url, 'page'),
    note: (url, r) => politeness.note(url, 'page', r.ok ? 200 : (r.status ?? 0), retryAfterSeconds(r.headers?.['retry-after']), r.status === 429 || r.status === 403 ? { headers: r.headers, head: r.head } : null),
  };
  const remoteToRead = remoteRowsToRead(remoteReads, gated, { keyOf: jobKey, isRemote: isRemoteSeat, namesNoPlace });
  const enrichRun = await stages.runAsync('enrich', enrichStage, remoteToRead.rows.length ? [...gated, ...remoteToRead.rows] : gated, {
    byId, previousRun, extraBodies: before?.bodies, extraPlaces: before?.places, PULSE, CONCURRENCY, ENRICH_PER_COMPANY,
    ENRICH_BUDGET_MS: Number(opt('enrich-budget-ms', String(5 * 60 * 1000))),
    ENRICH_RETRY_BUDGET_MS: Number(opt('enrich-retry-budget-ms', String(2 * 60 * 1000))),
    // Only where the shared Workday route is on (the shared feed's bay-area job): there the spaced-out rows exist, and one job is one asker per
    // host. 100 min (40 until 2026-12-25): on feed run 51775136720 the pass began 97 min into the job and its 40 min gave two lanes 300
    // descriptions each while 1,168 waited, so the list shipped 1,232 postings with none. A body is carried from run to run, so this is a backlog
    // paid once and later runs ask only for what is new. The pass also ends by SPACED_REFILL_END_AT, an absolute time 200 min into this
    // process, so the job keeps 40 of its 240 min to publish (a job killed by its limit publishes nothing). The process clock misses the job's
    // steps before it (checkout, state download), a few minutes inside that margin.
    SPACED_REFILL_MS: sharedWorkdayRouteFor(process.argv) ? Number(opt('spaced-refill-ms', String(100 * 60 * 1000))) : 0,
    SPACED_REFILL_END_AT: spacedRefillEndAt(Date.now(), process.uptime() * 1000),
    setPaceDeadline: at => politeness.setDeadline(at),
    setSharedOnly: on => setWorkdaySharedOnly(on),
    lastCompanies: new Set(remoteOnlyWorkday.map(c => c.id)),
    careerSiteFor: c => (hasCareerSite(c) ? careerSiteReader(c, careerSiteDeps) : null),
    enrichJob, applyDetail, enrichWouldFetch, jobKey, pool, interleaveByCompany, makeCompanyLimiter, noteEnrichTiming, slowestEnrichers,
    bodyCoverageByCompany, enrichFailuresByCompany, createEnrichBreaker, carryHeldBodies,
  });
  Object.assign(health, enrichRun.health);
  remoteToRead.settle();

  /* 4b ─ RE-GATE. Enrichment can resolve a location the list endpoint hid behind
     "2 locations". Skipping this put a Fort Collins req and a London req at the top
     of the shortlist, outranking every confirmed in-box role. An unresolved location
     that turns out to be Colorado must leave, not sit near the top. */
  const regateRun = stages.run('regate', regateStage, gated, {
    funnel, BOX_MODE, VERDICT, classifyLocation, mandatoryOfficeOutOfBox, settleRemoteCountry,
  });
  Object.assign(health, regateRun.health);
  health.ambiguous += regateRun.adjust.ambiguous;
  health.in_box += regateRun.adjust.in_box;
  health.out_of_box += regateRun.adjust.out_of_box;
  replaceInPlace(gated, regateRun.rows);

  /* 4c ─ hold the corpus this run did not read.
   *
   * A pulse is excluded because it already carries the whole previous corpus verbatim in its
   * own additive merge at step 6a, and holding on top of that would double every row.
   * See heldCorpus for why this exists at all. */
  // A job the Bay Area job's ledger closed is not held by the extended job, which covers the same area and took the employer from it
  // (lib/shared-reads.mjs). Never by the remote one: a job that became remote only leaves the area's list and is open (omnissa R-101986).
  const closedThere = new Set(feedRegionArg === 'extended' ? siblingReads?.closed ?? [] : []);
  const takenFrom = new Set(results.filter(r => r.shared_from).map(r => r.company));
  const heldFromRun = !takenFrom.size ? previousRun : { ...previousRun, jobs: (previousRun.jobs ?? []).filter(j => !(takenFrom.has(j.company_id) && closedThere.has(j.key))) };
  if (health.shared_reads) health.shared_reads.closed_there = (previousRun.jobs?.length ?? 0) - (heldFromRun.jobs?.length ?? 0);
  const liveness = await loadLiveness();   // read here because step 4b2 asks it too; the drop in 5 uses the same copy
  // 4b2: a list read whole that dropped a job whose page was open lately is checked against that page, now (lib/list-vs-page.mjs). A
  // search over the shared feed asks too, about every job leaving this client's list, because the closure it would write is this client's own
  // and permanent. A pulse closes nothing.
  let pageOpenKeys = new Map(), pagePlaces = new Map(), openElsewhere = new Set();
  if (!PULSE && !DRY && !FIXTURES) {
    const { verifyOne, makeBoardCache } = await import('./verify-live.mjs');
    const again = await listVsPage({
      previousJobs: heldFromRun.jobs ?? [], results, freshJobs: gated, seen: seenForFetch, checks: liveness.checks, nowISO, byId,
      jobKey, readInFull: readInFullResult, isSecondBoard: isSecondBoardRead, verifyOne, board: makeBoardCache(), everyDropped: Boolean(process.env.YOUWORK_FEED),
      budgetMs: Number(opt('list-vs-page-budget-ms', process.env.YOUWORK_FEED ? '150000' : '240000')),
    });
    ({ keep: pageOpenKeys, places: pagePlaces, elsewhere: openElsewhere } = again);
    health.list_vs_page = again.stats;
    if (again.stats.nominated) console.error(`▸ ${again.stats.nominated} role(s) left their employer's list; opened their pages again: ${JSON.stringify(again.stats)}`);
    if (again.stats.check_failed) console.error(`::warning title=List against page::${again.stats.check_failed} page check(s) crashed in our own code, so the list decided: ${again.first_error}`);
  }
  const heldRun = stages.run('held_corpus', heldCorpusStage, gated, {
    PULSE, heldCorpus, previousRun: heldFromRun, results, seenForFetch, nowISO, jobKey, funnel, pageOpenKeys, pagePlaces,
  });
  Object.assign(health, heldRun.health);
  replaceInPlace(gated, heldRun.rows);
  // 4c: a held role with no description gets its detail page asked for again (sweep-stages.mjs fillHeldBodies).
  // Not in a pulse (additive only) and not over the shared feed, whose rows already carry the body the runner read.
  if (!PULSE && !process.env.YOUWORK_FEED) {
    // An employer that refused or throttled this run (its list, or the description stage's breaker) is not asked again now.
    const skipCompanies = new Set([
      ...results.filter(r => r && !r.ok && (r.transient || [403, 429, 436].includes(r.status))).map(r => r.company),
      ...Object.keys(health.enrich_throttled ?? {}),
    ]);
    const fill = await fillHeldBodies(gated, {
      byId, enrichJob, enrichWouldFetch, createEnrichBreaker, skipCompanies, pool, makeCompanyLimiter, CONCURRENCY, ENRICH_PER_COMPANY, jobKey,
      BUDGET_MS: Number(opt('held-fill-budget-ms', String(3 * 60 * 1000))),
    });
    health.held_bodies = fill.report;
    // A body read now has not been through the office check the other rows passed (step 4a): a filled row whose body names a
    // required office outside the box, or settles a remote seat abroad, leaves here exactly as it would have at 4a.
    if (fill.filled.length) {
      const re = regateStage(fill.filled, { funnel, BOX_MODE, VERDICT, classifyLocation, mandatoryOfficeOutOfBox, settleRemoteCountry, log: () => {} });
      const keep = new Set(re.rows);
      const out = fill.filled.filter(j => !keep.has(j));
      if (out.length) replaceInPlace(gated, gated.filter(j => !out.includes(j)));
      health.ambiguous += re.adjust.ambiguous; health.in_box += re.adjust.in_box; health.out_of_box += re.adjust.out_of_box;
      health.held_bodies.regated_out = out.map(jobKey);
    }
  }

  /* 4d ─ the shared feed (lib/feed.mjs). Only the public sweep asks for it (--emit-feed): every posting held now, in the raw
     shape, plus whether each employer was read in full, so a client's own search can score it privately. Written beside the
     corpus, never in place of it. */
  if (flag('emit-feed') && !DRY) {
    // The region this feed is for: --feed-region=remote|extended (each read in its own box), else the profile's own region.
    const regionArg = process.argv.find(a => a.startsWith('--feed-region='))?.split('=')[1];
    if (regionArg && !FEED_REGIONS.includes(regionArg)) throw new Error(`--feed-region=${regionArg} is not a feed region (${FEED_REGIONS.join(', ')})`);
    if (regionArg && regionArg !== 'bay-area' && regionArg !== BOX_MODE) throw new Error(`--feed-region=${regionArg} must be read in its own box (this process is the ${BOX_MODE} box); the workflow sets the box for the region`);
    const feedRegion = regionArg ?? profile.feed_region ?? profile.id ?? null;
    // A board the title stage recognised as a test sandbox never reaches another client's search.
    const sandbox = new Set((health.suspected_fixture_boards ?? []).map(b => b.id));
    const built = buildFeed({
      rows: gated.filter(j => !sandbox.has(j.company_id)), results, readInFull: readInFullResult, generatedAt: nowISO, registry: registry.companies,
      producedBy: process.env.GITHUB_SHA ?? null, region: feedRegion, seen: seenForFetch,
    });
    // An employer this region could not read takes its rows from the region inside it (lib/feed.mjs borrowFromSibling).
    const sibling = siblingFeed;
    const { doc, borrowed } = borrowFromSibling(built, sibling);
    if (Object.keys(borrowed).length) {
      for (const e of health.per_company ?? []) if (borrowed[e.company]) e.borrowed = borrowed[e.company];
      console.error(`▸ feed: ${doc.counts.borrowed} posting(s) of ${Object.keys(borrowed).length} employer(s) taken from the ${sibling.region} list, because this region could not read them`);
    }
    await mkdir(join(DATA_DIR, 'feed'), { recursive: true });
    await writeFileAtomic(join(DATA_DIR, 'feed', feedFileFor(feedRegion)), encodeFeed(doc));
    const elsewhere = elsewhereList({ doc, results }); await writeFileAtomic(join(DATA_DIR, 'feed', elsewhereFileFor(feedRegion)), encodeFeed(elsewhere));
    if (!READS_FOR_ALL) await writeFileAtomic(join(DATA_DIR, 'feed', boardMemoryFileFor(feedRegion)), encodeSharedReads(boardMemoryDoc({ generatedAt: nowISO, boards, runId: process.env.GITHUB_RUN_ID ?? null })));
    if (READS_FOR_ALL) {
      const reads = buildSharedReads({ generatedAt: nowISO, perCompany: health.per_company, remoteReads, wholeReads, boards, producedBy: process.env.GITHUB_SHA ?? null, runId: process.env.GITHUB_RUN_ID ?? null, seen: seenForFetch });
      await writeFileAtomic(join(DATA_DIR, 'feed', SHARED_READS_FILE), encodeSharedReads(reads));
      const w = health.per_company.filter(e => e.area_widened);
      health.shared_reads = { ...reads.summary, closed_sent: reads.closed.length, ...(remoteOnlyWorkday.length ? { remote_only: remoteOnlyCount(remoteOnlyWorkday, remoteOnlyReads) } : {}),
        area_offices_added: w.reduce((n, e) => n + e.area_widened.added, 0), area_jobs_behind_them: w.reduce((n, e) => n + e.area_widened.jobs, 0),
        remote_failed: Object.entries(reads.remote.employers).filter(([, e]) => e.state === 'failed').slice(0, 40).map(([id, e]) => ({ company: id, reason: e.reason })) };
      console.error(`▸ shared reads: ${JSON.stringify({ ...health.shared_reads, remote_failed: health.shared_reads.remote_failed.length })}`);
    }
    health.feed = { ...doc.counts, elsewhere: elsewhere.rows.length, sandbox_boards_left_out: [...sandbox] };
    console.error(`▸ feed: ${doc.counts.rows} postings, ${doc.counts.employers} employers ${JSON.stringify(doc.counts.by_state)}`);
  }

  /* 5 ─ score */
  const seen = seenForFetch;
  const previous = previousRun;
  const previousKeys = new Set((previous.jobs ?? []).map(j => j.key));

  // Sightings must be recorded BEFORE scoring: freshness reads first_seen, and on a
  // cold start that value does not exist until recordSightings writes it. Scoring first
  // made every job on run one look ageless.
  // Only companies we actually read END TO END may expire their own requisitions.
  //
  // `r.ok` alone was wrong twice over. A TRUNCATED fetch is ok-but-partial, so every req
  // past the point of failure looked absent and was marked closed. And a company skipped
  // for having no in-box site returns ok with zero jobs, which expired its entire history
  // the first time it was skipped. Closing a live req is unrecoverable from the digest's
  // point of view: it simply stops being offered.
  //
  // And a THIRD thing it got wrong, which cost the most: an INCREMENTAL read is ok, complete
  // and not skipped, and returns a delta. `r.ok && !r.truncated && !r.skipped` admitted it, so
  // an employer that had simply not edited its board overnight expired everything it had. At
  // 2026-08-20T01:42:11.141Z that closed 106 live requisitions in one batch, 89 of them Meta's,
  // and the coach opened three of those by hand six days later. `readInFullResult` is now the one
  // definition of "this board answered whole", shared with mergeCensus, which had it right.
  /**
   * Anything a fetch has PROVEN dead leaves the corpus here, before the ledger, the score, the
   * digest, the census or the audit report is built from it. See dropDeadRows.
   *
   * This wiring was written on 2026-08-27, LOST in the master merge an hour later, and restored
   * when the digest change tripped over the missing binding. `dropDeadRows` sat exported, tested
   * and green, and called by nothing: a test proving a function works while production never
   * runs it is the exact failure gate 5 is about, and a merge is how it got there. There is now
   * a gate check that every exported guard in this file has a caller.
   */
  // Not in the shared sweep: its rows already reached the feed, and dropping them here would mark them lost in its ledger (lostFromFeedKey).
  const liveRun = stages.run('liveness_drop', livenessDropStage, gated, { liveness: flag('emit-feed') ? { generated_at: liveness.generated_at, checks: {} } : liveness, dropDeadRows, jobKey });
  Object.assign(health, liveRun.health);
  replaceInPlace(gated, liveRun.rows);

  const { okCompanies, liveKeys, boardExpired } = expiryInputs({ results, seen, openElsewhere });
  if (boardExpired) {
    console.error(`▸ ${boardExpired} ledger entr(ies) are gone from their employer's own sitemap `
      + 'and will be closed against it, rather than against an incremental delta');
  }
  health.board_expiry_candidates = boardExpired;
  health.board_expiry_withheld = boardsWithheld;
  // A pulse never expires anything. `okCompanies` is the sole input that authorises closing
  // a requisition, so handing recordSightings an empty set is the enforcement, not a
  // convention someone has to remember. See the PULSE comment at the top of this file.
  const seenStats = recordSightings(seen, gated, nowISO, PULSE ? new Set() : okCompanies, liveKeys);
  // Both sides of the closing rule, every run: closed because the board dropped it, reopened because the board still lists it.
  health.ledger = { closed: seenStats.closed, filtered: seenStats.filtered, reopened: seenStats.reopened,
    listed_only_ids: results.reduce((n, r) => n + (readInFullResult(r) ? r.listed_only?.length ?? 0 : 0), 0) };

  const scoreRun = stages.run('score', scoreStage, gated, { profile, byId, seen, nowISO, scoreJob, jobKey, funnel });
  const scored = scoreRun.rows;
  Object.assign(health, scoreRun.health);

  // Her own verdicts. The digest promises "say `no` to any and the next batch gets
  // sharper"; nothing read or wrote this ledger, so the promise was empty. A role she
  // has explicitly declined does not come back, that is what the sentence means.
  const decisions = await loadDecisions();
  const bandRun = stages.run('band', bandStage, scored, {
    decisions, profile, byId, VERDICT, selectRescueBand, selectStretchBand, buildLaneReport,
  });
  const { alive, rescued, inBoxJobs, ambiguousJobs } = bandRun;
  Object.assign(health, bandRun.health);

  /* 5b ─ commit the funnel, and fire the silent-zero tripwire.
   *
   * `previousFunnel` comes from the committed health.json, i.e. the last run. An employer
   * that returns a large board and scores nothing TWICE RUNNING is the signature this
   * exists to catch; once is ordinary. */
  // A rescued role is one she can SEE and pick, so it counts as published. Anything else makes
  // the census disagree with the digest about what reached her, which is the one thing these
  // counters exist to prevent.
  // Same reason as the scoring bumps above: `published` counts what THIS RUN'S read produced,
  // so a held role is already accounted for under `held` and must not be double-counted here.
  for (const j of [...alive, ...rescued]) if (!j.held_from) funnel.bump(j.company_id, 'published');
  // WP-0.1: `published` counts CORPUS rows, held ones included, because the census describes the
  // corpus she reads; `published_this_run` keeps the old meaning (fresh reads) under its own
  // name. An employer holding rows but fetching none has no census row yet, so one is made.
  for (const j of [...alive, ...rescued]) {
    const e = (census[j.company_id] ??= {
      fetched: 0, in_box: 0, ambiguous: 0, out_of_box: 0, title_hidden: 0, published: 0,
      in_box_by_scoping: 0,
    });
    e.published++;
    e.published_this_run ??= 0;
    if (!j.held_from) e.published_this_run++;
  }
  health.funnel = funnel.toJSON();
  // The roll-up of every employer whose term sweep was cut short, by track. `measured` says how
  // many employers carried accounting at all, so a sweep that measured nothing cannot read as a
  // sweep that lost nothing. engine/gate.mjs asserts it agrees with per_company; kpi.mjs reads it.
  health.term_budget = rollUpUnreached(health.per_company);
  // How many times each keyword sweep re-read the same requisition (served over distinct), for the
  // employers where it is at least 2 across 3 or more terms. Informational and never a failure: a
  // high ratio on a complete read costs only time. It is where a termless read, or a planner that
  // orders terms by their new_rows, would pay back.
  health.term_redundancy = rollUpRedundancy(health.per_company);
  const previousHealth = await loadHealth();
  health.silent_zeros = silentZeros(health.funnel, previousHealth.funnel ?? []);

  /**
   * DID SCOPING LOSE US ANYTHING? Run over run, per employer, and loud if so.
   *
   * `locationFilterHeld` already catches a facet the tenant IGNORED: it samples the result and
   * falls back to the global board when most rows land out of box. It cannot catch the opposite
   * failure, which is a facet that works and is too NARROW, and that failure is live right now.
   *
   * The facet values in health.json are discovered from a TERM-scoped response, so they are only
   * the in-box cities that happened to appear in the results of the guessed search phrases.
   * Adobe's proposal names San Jose and nothing else, while the census says Adobe has 183 in-box
   * roles, so scoping Adobe to that one value could silently drop Santa Clara, Sunnyvale and
   * Mountain View. A facet returning 143 clean in-box rows looks perfect and would be a coverage
   * regression, which is the exact shape this programme keeps finding: a failure wearing a
   * success message.
   *
   * The census makes the check free. A fall is not proof of a bug, boards do shrink, but a fall
   * of a quarter at an employer we have just started scoping is the signature of an incomplete
   * value set and it must never be silent. A counter on both sides of a gate, per the house rule.
   */
  const previousCensus = previousHealth.census ?? {};
  /**
   * WIDENED to every employer, not only the location-scoped ones.
   *
   * The guard was written for the facet promotion, so it only watched employers reading scoped.
   * That is the wrong scope for what it actually does: it is the only thing in the pipeline that
   * can see a change which makes a read WORSE while the read still looks healthy, and a change
   * of that kind is not the exclusive property of facets. Dropping Apple's search vocabulary,
   * lowering a page cap, narrowing a query: every one of those can halve an employer's board and
   * report success, and each is a change this campaign is actively making.
   */
  const scopedNow = new Set(results.filter(r => r.location_scoped).map(r => r.company));
  const skippedNow = new Set(results.filter(r => r.skipped).map(r => r.company));
  const failedNow = new Set(results.filter(r => !r.ok).map(r => r.company));
  /**
   * An INCREMENTAL read is not comparable to anything, so it is excluded from this guard.
   *
   * The rung-3 read log landed on 2026-08-20 and this guard fired on its first converging run
   * for five healthy employers: amd 243 in box to 0, google 32 to 0, meta 307 to 92, plus
   * intuit and netapp. Every one of them had simply already been read.
   *
   * The comparison is the problem, not the threshold. `census[id].in_box` counts what THIS RUN
   * fetched, and an incremental read deliberately fetches only what changed, so its run-local
   * count measures how much the employer edited its board last night. Against last run's it can
   * fall by any amount at any time and mean nothing. The cumulative figure was never affected:
   * `mergeCensus` carries the rows of an employer not read in full, and the inventory still
   * holds amd at 250 and meta at 426 after this run.
   *
   * That matters more than it sounds. This guard exists to be BELIEVED. It is the only thing
   * that can see a change which makes a read worse while the read still looks healthy, and five
   * false alarms a run is exactly how a guard stops being read, which would then cost the
   * failure it was built to catch. Same exclusion as `skippedNow`, for the same reason: an
   * employer we did not ask for a whole board cannot be compared against one we did.
   *
   * What still covers an incremental employer that genuinely breaks: the adapter reports
   * `url_pattern matched none of N sitemap entries` with sample URLs as an explicit error, and
   * census.mjs reports `no route` for a feed that fails. This guard was never what caught that.
   */
  const incrementalNow = new Set(results.filter(r => r.ok && r.incremental).map(r => r.company));
  // The SAME predicate census.mjs and coverage.mjs use. See lib/run-state.mjs: three reports
  // each derived this independently and each got it wrong on the same run.
  const quietNow = new Set(results.filter(isQuietIncremental).map(r => r.company));
  if (quietNow.size) {
    console.error(`▸ ${quietNow.size} employer(s) read incrementally and found NOTHING new: `
      + `${[...quietNow].slice(0, 8).join(', ')}. Their boards are already held; that is `
      + 'convergence, not a drop.');
  }
  // Both numbers, because they answer different questions: which employers were read
  // incrementally at all (and are therefore outside the guard above), and which of those found
  // nothing new (and are therefore fully caught up).
  health.incremental_reads = [...incrementalNow];
  health.quiet_incremental = [...quietNow];
  /**
   * Iterate the union, not this run's census, or the WORST outcome is the one it cannot see.
   *
   * `buildBoxCensus` creates an employer's row when it sees a posting from that employer, so an
   * employer that returns ZERO rows has no row at all. Iterating this run's census therefore
   * caught every partial drop and missed every total collapse, which is the failure that matters
   * most and the exact silent-zero shape this repo keeps hunting.
   *
   * Measured immediately, on the change this guard shipped to protect. Dropping Apple's search
   * vocabulary took it from 464 in-box roles to 0, the endpoint needs a non-empty query, and
   * `scoped_coverage_drop` reported an empty array. The guard was watching, and it was watching
   * a set the casualty had already left.
   */
  health.scoped_coverage_drop = coverageDrops({
    census, previousCensus, scoped: scopedNow, skipped: skippedNow, incremental: incrementalNow,
    failed: failedNow,
  });
  for (const d of health.scoped_coverage_drop) {
    console.error(`▸ COVERAGE DROP at ${d.company}: ${d.in_box_before} in box last run, ${d.in_box_after} now`
      + `${d.location_scoped ? ' (location-scoped, suspect the facet value set)' : ''}. `
      + 'See health.scoped_coverage_drop.');
  }

  for (const z of health.silent_zeros) {
    console.error(`::warning title=Employer fetched but produced nothing::${z.message}`);
  }

  /* Parse recall, reported every run rather than only when someone runs the test suite.
   *
   * A role whose requirements we could not read is still scored and still ranked, on prose we
   * could not structure. So the failure is invisible by construction: nothing errors, the list
   * still looks full, and the cost lands on her as an afternoon spent on an application whose
   * real bar nobody read. The 2026-08-15 regression sat in the committed corpus for a full day
   * for exactly this reason. See PARSE_RECALL_FLOOR in lib/jd.mjs. */
  health.parse_recall = parseRecall(alive);
  if (health.parse_recall.below_floor) {
    const pr = health.parse_recall;
    console.error(`::warning title=Job descriptions are not parsing::`
      + `only ${pr.parsed}/${pr.total} postings (${Math.round(pr.rate * 100)}%) yielded a `
      + `readable requirements list, against a floor of ${Math.round(pr.floor * 100)}%. `
      + `Worst: ${pr.worst_employers.map(w => `${w.company_id} ${w.parsed}/${w.total}`).join(', ') || 'spread evenly'}`);
  }

  /* 6 ─ pick ids
   *
   * A code is an IDENTITY, not a rank. It is minted once for a requisition and stored in
   * the ledger, so it means the same job tomorrow as it does today.
   *
   * It used to be re-derived from score order on every run, and CI runs the scout several
   * times a weekday. She reads a digest, replies "A4" an hour later, and by then A4 is a
   * different job, kit.mjs resolves the code against whatever jobs.json currently says,
   * so she gets a tailored resume for a role she never chose.
   *
   * The LETTER still reflects the current band (A apply-now, B referral-first, C location
   * unclear), because that is the signal she reads at a glance. Only the number is fixed.
   * A role can therefore move A7 → B7 as it ages, which is honest: same job, new advice.
   * The cost is that A-codes are not contiguous, which is a fair price for codes that
   * cannot silently point at the wrong job.
   */
  const T = profile.thresholds;

  /* 6a ─ pulse merge.
   *
   * A pulse keeps every previously published role EXACTLY as the last sweep scored it and
   * adds only what it has not seen before. Two reasons, and both are about trust rather than
   * cost. Re-scoring hourly would make a role's score drift under her between one reading of
   * the digest and the next, for no new information. And a pulse reads a subset of the
   * registry, so a role absent from this fetch means nothing at all, treating absence as a
   * signal is the exact mistake that expiry-on-partial-read already caused once.
   */
  const mergeRun = stages.run('pulse_merge', pulseMergeStage,
    [...inBoxJobs, ...ambiguousJobs, ...rescued],
    { PULSE, inBoxJobs, ambiguousJobs, rescued, previous, nowISO, VERDICT });
  const { mergedIn, mergedAmb, mergedRescued, pulseAdded } = mergeRun;
  Object.assign(health, mergeRun.health);


  /* 6c ─ what has she ALREADY done about each of these?
   *
   * The corpus and the campaign ledger were two separate worlds until 2026-08-27, and the
   * digest that morning listed six roles under "Apply now" whose kits were already built and
   * one she had submitted the same day. lib/campaign.mjs is the single definition; this is
   * the one place it is applied, so no renderer has to open pipeline.json for itself.
   *
   * The counters are gate 4: moving a role out of the band she reads first is correct, and
   * doing it without a number beside it is a silent drop wearing a success message.
   */
  const pipeline = await loadPipeline();
  const campaignCounts = annotateCampaign(
    [...mergedIn, ...mergedAmb, ...mergedRescued], pipeline, nowISO,
    { applyThreshold: T.apply, referralThreshold: T.apply_with_referral },
  );
  health.campaign = campaignCounts;
  if (campaignCounts.matched) {
    console.error(`▸ campaign: ${campaignCounts.matched} of ${campaignCounts.ledger_rows} tracked `
      + `requisition(s) are still in the corpus (${campaignCounts.in_flight} in flight, `
      + `${campaignCounts.submitted} submitted); ${campaignCounts.moved_out_of_apply} moved out of the apply band`);
  }
  if (campaignCounts.unmatched_keys.length) {
    console.error(`▸ campaign: ${campaignCounts.unmatched_keys.length} tracked requisition(s) are NOT in this `
      + `corpus, so a kit may be built for a req nobody can apply to: ${campaignCounts.unmatched_keys.join(', ')}`);
  }

  assignPickIds([...mergedIn, ...mergedAmb, ...mergedRescued], seen, T.apply, T.apply_with_referral);

  /* 7 ─ deep links for feedless employers */
  const manual = manualCompanies.map(m => ({
    company: m.name,
    sites: m.sites,
    parental: m.parental_leave_note ?? null,
    links: (m.tracks ?? []).map(trackId => {
      const track = profile.tracks.find(t => t.id === trackId);
      if (!track) return null;
      const q = track.title_exact[0];
      const url = manualSearchUrl(m, q);
      if (!url) return null;
      return {
        track: trackId,
        label: `${track.label}, "${q}"`,
        url,
      };
    }).filter(Boolean),
  }));

  /* 7b ─ the rung-3 read log.
   *
   * Written from the adapters' own report of what they fetched, so it can never claim a page
   * was read that was not. PULSE writes it too: a pulse genuinely does read those pages, and
   * not recording them would make the next sweep re-read them.
   */
  const readThisRun = results.flatMap(r => r.read_urls ?? []);
  const readLogUpdate = updateReadLog(readLog, {
    read: readThisRun, missed: results.flatMap(r => r.missed_urls ?? []), nowISO, fingerprint: vocabFingerprint,
  });
  // The number the page readers are judged by: pages of the employers' own lists that nothing has read yet, by employer.
  const neverReadLeft = Object.fromEntries(results.filter(r => r.selection?.never_read_left > 0)
    .map(r => [r.company, r.selection.never_read_left]).sort((a, b) => b[1] - a[1]));
  health.read_log = { ...readLogUpdate.stats, never_read_left: Object.values(neverReadLeft).reduce((a, b) => a + b, 0), never_read_left_by: neverReadLeft };
  if (readThisRun.length || readLogUpdate.stats.missed) {
    console.error(`▸ read log: ${readLogUpdate.stats.added} page(s) read this run, `
      + `${readLogUpdate.stats.held} held, ${readLogUpdate.stats.expired} aged out, ${readLogUpdate.stats.missed} asked without an answer; `
      + `${health.read_log.never_read_left} listed page(s) nothing has read yet${health.read_log.never_read_left ? ` (${Object.entries(neverReadLeft).slice(0, 5).map(([c, n]) => `${c} ${n}`).join(', ')})` : ''}`);
  }

  /* 8 ─ persist */
  // One split, computed once, shared by the counts below and the digest built from them.
  const coldIn = partitionCampaign(mergedIn).actionable;

  const payloadRun = stages.run('payload_rows', payloadRowsStage, [...mergedIn, ...mergedAmb, ...mergedRescued], { seen, liveness, PULSE, previous });
  const payloadRows = payloadRun.rows;

  const payload = {
    generated_at: nowISO,
    /**
     * WHICH BOX produced this corpus, and only when it is not the default. An extended-box run
     * (YOUWORK_BOX=extended, data/extended/) carries `box: 'extended'` so shortlist, the digest
     * and any reader can say so out loud; the normal box writes no such field, which keeps the
     * default corpus byte-identical to what it was before the extended box existed.
     */
    ...(BOX_MODE !== 'normal' ? { box: BOX_MODE } : {}),
    // Scored from the shared feed: when the employers were read, which is what every freshness rule measures (lib/top20-tables.mjs marketReadAt).
    ...(feedInput?.generated_at ? { market_read_at: feedInput.generated_at } : {}),
    profile: PROFILE_ID,
    // WHICH ruleset produced these scores. See lib/provenance.mjs, a branch run scores the
    // corpus with whatever profile is on that branch and commits it, and until this stamp
    // existed nothing in the data said so.
    provenance: provenance(PROFILE_ID),
    thresholds: T,
    counts: {
      // `referral` counted every in-box role below the apply bar, including the ones
      // under the referral bar too, so jobs.json said 108 while the digest rendered
      // from the same run said 39. Same class of mismatch as the ambiguous-bucket one.
      //
      // The bands are counted over COLD roles only, for the same reason and against the same
      // failure: the digest partitions out everything she is already working on before it
      // bands anything, so counting them here would put jobs.json and latest.md back into
      // disagreement about the one number she reads first. `in_flight` carries them instead,
      // so nothing is dropped, it is moved and counted. verify-data asserts the two agree.
      apply: coldIn.filter(j => j.fit.score >= T.apply).length,
      referral: coldIn.filter(j => j.fit.score >= T.apply_with_referral && j.fit.score < T.apply).length,
      below_referral_bar: coldIn.filter(j => j.fit.score < T.apply_with_referral).length,
      in_flight: mergedIn.length - coldIn.length,
      /**
       * How many requisitions the digest folds into another card. See lib/openings.mjs.
       *
       * Counted here rather than left implicit, because the digest renders one card per
       * POSTING while these counts are per REQUISITION, and two numbers that legitimately
       * differ have to say so in the data or the next session reads the gap as a drop. The
       * band counts above still account for every banded row: folding is a rendering fact,
       * nothing leaves the corpus.
       */
      folded_openings: countRedundant(coldIn).redundant,
      ambiguous: mergedAmb.length,
      rescued: mergedRescued.length,
    },
    ...(PULSE ? { pulse_run: { added: pulseAdded.length, note: 'additive pulse, expiry and rescoring belong to the twice-daily sweep' } } : {}),
    jobs: payloadRows,
  };

  const market = marketSummary(mergedIn.map(j => ({ comp_band: j.fit.comp_band })));
  payload.market = market;

  // A first run has nothing to compare with, so nothing on it is "new since the last run".
  const freshKnown = previousKeys.size > 0;
  const digest = renderDigest({
    jobs: mergedIn, ambiguous: mergedAmb, rescued: mergedRescued, manual, health, profile,
    seenStats, generatedAt: nowISO, previousKeys, market,
    provenance: payload.provenance, freshKnown, service: serviceView(),
  });
  const brief = renderBrief({ jobs: mergedIn, profile, generatedAt: nowISO, previousKeys, freshKnown });

  /* 8b ─ is this run trustworthy enough to publish? */
  //
  // A --only=<company> run produced a full jobs.json, latest.md and a dated digest as if
  // it were a complete sweep, recorded nothing about being partial, and CI commits
  // whatever is on disk. One debugging run against a single employer could therefore
  // replace her whole shortlist with three roles.
  const PARTIAL = ONLY.length > 0;
  if (PARTIAL) {
    payload.partial_run = { only: ONLY, note: 'scoped run, not a complete sweep of the registry' };
  }

  // Degradation has to be loud. A run where most feeds failed still produces a
  // well-formed digest, and a well-formed digest is indistinguishable from a good one.
  const okRatio = health.companies_total ? health.companies_ok / health.companies_total : 0;
  const degraded = [];
  if (!health.jobs_fetched) degraded.push('no postings were fetched at all');
  if (okRatio < 0.5) degraded.push(`only ${health.companies_ok}/${health.companies_total} employer feeds answered`);
  if (!payload.counts.apply && !payload.counts.referral) degraded.push('nothing cleared the referral bar');
  if (health.truncated.length) degraded.push(`${health.truncated.length} feeds were only partly readable`);
  if (health.silent_zeros?.length) {
    degraded.push(
      `${health.silent_zeros.length} employer(s) returned a full board and scored nothing, twice running: `
      + health.silent_zeros.map(z => z.company).join(', ')
    );
  }
  // Anything that is not merely transient, and not a deliberate robots decline, is a defect
  // waiting for someone. Say so on the run summary rather than in a JSON file nobody opens.
  const actionable = (health.needs_investigation ?? [])
    .filter(x => !/^none/.test(x.action));
  if (actionable.length) {
    degraded.push(
      `${actionable.length} employer(s) failed and need a specific follow-up: `
      + actionable.slice(0, 6).map(x => `${x.company} (${x.action})`).join('; ')
    );
  }
  if (health.facets_ignored?.length) {
    degraded.push(
      `${health.facets_ignored.length} employer(s) have a location facet that the tenant ignores: `
      + health.facets_ignored.map(f => f.company).join(', ')
      + ', re-run `discover --facets` for those tenants'
    );
  }
  if (payload.provenance?.experimental && serviceView().owners) {
    degraded.push('scored off the default branch or with uncommitted scoring inputs, see provenance in jobs.json');
  }
  health.degraded = degraded;
  // Plan 94 follow-up (ledger net-stats-not-in-health): what the one network client did this run, per host. Added just BEFORE `stages`, which
  // must stay the last key (plan 94 action 7); every earlier key keeps its place. An offline or fixtures run reads {} because nothing
  // went through the client.
  health.net = netStats();
  health.politeness = politeness.counters();
  health.workday_shared_host = { ...WORKDAY_SHARED_HOST };   // requests sent to Workday's shared domain (lib/feeds.mjs req)
  health.cooldowns_loaded = cooldownsLoaded;
  health.workday_pages = rollupWorkdayPages(results, fetchOpts.workdayPageClock.spentMs());   // the WP3 contract in one object (docs/36 section 6)
  // Written only when it is TRUE of this corpus: a pulse carries the previous run's rows verbatim and they predate provenance, so it must not claim it.
  if (payloadRows.every(j => j.read_route && (!j.held_from || j.held_reason))) health.row_provenance_version = 1;   // verify-data enforces the fields from this marker on
  // The completeness dial (docs/36 section 5.5, WP1): six layers from what this run holds. It adds a key and changes nothing else; it
  // never fails the run, and a fall of more than 10 points in L2 or L6 against the previous run is named in health.degraded.
  try {
    const universe = (await readJsonFile(join(DATA_DIR, 'universe', 'board-sweep.json'), null))?.results ?? null;
    health.completeness = computeCompleteness({ results: health.per_company ?? [], registry: registry.companies, net: health.net, jobs: payloadRows, held: health.held_corpus ?? null, health, universe, minBody: MIN_BODY });
    for (const d of degradedLayers(health.completeness, previousHealth?.completeness)) degraded.push(`completeness ${d.layer} fell from ${d.was}% to ${d.now}% against the previous run`);
    health.degraded = degraded;
  } catch (e) { health.completeness = { error: String(e?.message ?? e).slice(0, 200) }; }
  // One line per named stage: rows in, rows added, rows out, rows dropped by reason, ms. Added last so no existing key moves (plan 94 action 7).
  health.stages = stages.list();

  for (const d of degraded) {
    // GitHub Actions annotation, surfaces on the run summary instead of dying in a log.
    console.error(`::warning title=Degraded scout run::${d}`);
  }

  if (PARTIAL && !flag('force-partial')) {
    console.error('');
    console.error(`▸ --only=${ONLY.join(',')} is a scoped run, so it will NOT overwrite the full result set.`);
    console.error('  Re-run without --only to publish, or pass --force-partial if you really mean it.');
    console.error(`▸ ${payload.counts.apply} apply-now · ${payload.counts.referral} referral-first (not written)`);
    return;
  }

  /* 8c ─ a pulse that found nothing must not rewrite anything.
   *
   * Writing an identical corpus twelve times a day would bury the sweep's real commits in
   * noise, and a pulse whose fetch mostly failed writing a "fresh" generated_at would make
   * the corpus look current when it is not. Both are the silent-degradation shape the house
   * rules forbid, so a pulse with no additions exits without touching a file. */
  if (PULSE && !pulseAdded.length) {
    // It really does touch nothing now. It used to write health.json here, which contradicted
    // the line it printed AND broke the verify-data step added to pulse.yml on 2026-08-19:
    // health.json got a fresh generated_at while jobs.json kept the old one, so the checker
    // correctly reported two runs merged and the job went red on every QUIET hour, which is
    // the common case. A pulse that found nothing has nothing to say about coverage that the
    // twice-daily sweep will not say again within hours.
    console.error('▸ pulse: nothing new since the last run, no files touched');
    return;
  }

  /* 8d ─ the write floor. Checked here, after everything is computed and reported, so a
   * refused run still prints its health and its degradation list rather than dying silently
   * with nothing to look at. */
  const verdict = corpusWriteVerdict({
    companiesOk: health.companies_ok,
    previousOk: Number.isInteger(previousHealth?.companies_ok) ? previousHealth.companies_ok : null,
    enrichSkipped: health.enrich_budget_spent?.skipped ?? 0,
    enrichOf: health.enrich_budget_spent?.of ?? 0,
    partial: PARTIAL,
    pulse: PULSE,
    fixtures: FIXTURES,
    // The default data dir is the committed one. store.mjs resolves DATA_DIR from
    // YOUWORK_DATA_DIR when it is set, so anything else is a directory the caller chose.
    fixturesOverRealData: DATA_DIR === join(HERE, '..', 'data'),
    force: flag('force-collapse'),
    committedDataDir: DATA_DIR === join(HERE, '..', 'data'),
    onRunner: process.env.GITHUB_ACTIONS === 'true',
    // A client's search over the shared feed (YOUWORK_FEED) contacts no employer: it is the normal way a client session
    // refreshes its own corpus, so it may write in a session like a runner may.
    allowSessionWrite: flag('allow-session-write') || Boolean(process.env.YOUWORK_FEED),
    // The shared sweep (--emit-feed) admits every title, so far more postings wait for a description than in any one client's
    // search. Its feed is already written above with no_description counted, and its corpus is only its own state, so rule C
    // (most roles without a description) is reported there rather than refusing the run and losing the feed and its ledger.
    feedRun: flag('emit-feed'),
  });
  if (!verdict.write && !DRY) {
    console.error('');
    console.error(`✗ REFUSING to write data/: ${verdict.reason}`);
    console.error('  Nothing was touched. The committed corpus, digest and ledger are unchanged.');
    console.error(`::error title=Scout refused to write::${verdict.reason}`);
    process.exitCode = 1;
    return;
  }

  if (!DRY) {
    // Pruning mutates the ledger, so it happens BEFORE the publish window rather than between
    // two writes inside it. Dropping long-closed entries is bookkeeping; doing it after
    // jobs.json had already landed meant a crash in between published a corpus beside a
    // ledger that had been edited for a different reason entirely.
    const prunedCount = pruneSeen(seen, nowISO);
    if (prunedCount) console.error(`▸ pruned ${prunedCount} entries closed over 180 days ago`);

    const day = nowISO.slice(0, 10);
    const cooldownDoc = FIXTURES ? null : await cooldownDocument(DATA_DIR, politeness).catch(() => null);
    const files = [
      [join(DATA_DIR, 'jobs.json'), payload],
      [join(DATA_DIR, 'seen.json'), seen],
      [join(DATA_DIR, 'health.json'), health],
      [join(DATA_DIR, 'digest', `${day}.md`), digest],
      [join(DATA_DIR, 'digest', 'latest.md'), digest],
      [join(DATA_DIR, 'digest', 'brief.md'), brief],
      ...(cooldownDoc ? [[join(DATA_DIR, 'net-cooldowns.json'), cooldownDoc]] : []),
    ];

    /**
     * The census joins the ATOMIC publish rather than being written beside it.
     *
     * It arrived in this session as its own `saveBoxInventory` call, which was correct when
     * every file was written independently and is wrong now that master has made publication
     * all-or-nothing: a census written outside the window can land beside a jobs.json from a
     * different run, which is precisely the half-published state commitAll exists to prevent.
     *
     * And the SWEEP owns it. A pulse answers "what appeared in the last hour" and is additive
     * by design, so its view of the box is a slice of a slice; writing it hourly would replace
     * a full census with that slice. A scoped --only run does write, because a census of the
     * employers it covered is still true about them, and it records which ones those were.
     */
    if (!PULSE) {
      files.push([join(DATA_DIR, 'box-inventory.json'), mergeCensus({
        previous: previousInventory,
        census,
        rows: boxInventory,
        results,
        generatedAt: nowISO,
        partial: PARTIAL ? ONLY : null,
        // WP-0.1: the inventory is written together with the corpus it describes, so the corpus
        // is an input. See mergeCensus for why the inventory cannot be built from fetches alone.
        corpus: payload.jobs,
        titleHidden: (() => {
          // Titles repeat heavily across 14,000 rows; the verdict is a pure function of the title.
          const memo = new Map();
          return row => {
            if (!memo.has(row.title)) memo.set(row.title, !titlePasses(row.title, profile));
            return memo.get(row.title);
          };
        })(),
        confirmedAt: k => seen[k]?.last_confirmed ?? seen[k]?.first_seen ?? null,
      })]);
    }

    if (PULSE) {
      // The speed artefact: what appeared since the last look, and nothing else. Every URL
      // and title here comes from the scored job object, never typed, per the 2026-08-15 rule
      // after nine of ten hand-typed links in chat turned out to be wrong.
      const lines = [
        `# Just posted, ${nowISO.slice(0, 16).replace('T', ' ')} UTC`,
        '',
        `${pulseAdded.length} requisition(s) appeared since the last check.`,
        '',
        '| | Role | Company | Where | Score | Posted |',
        '|---|---|---|---|---|---|',
        ...pulseAdded
          .sort((a, b) => b.fit.score - a.fit.score)
          .map(j => `| \`${j.pick_id}\` | [${j.title}](${j.apply_url}) | ${j.company} | `
            + `${(j.geo.matched ?? [])[0] ?? 'unclear'} | ${j.fit.score} | ${(j.posted_at ?? '').slice(0, 10) || 'not stated'} |`),
        '',
        '_Pulse runs are additive. Nothing here has been expired, re-scored or removed;',
        'that is the twice-daily sweep\'s job._',
      ];
      // The house style applies at the WRITE boundary, not to each string, because the
      // titles above arrive from an employer's own board and are printed verbatim. `new.md`
      // was the fifth generator to be written without it, which is the exact failure
      // lib/house-style.mjs documents: one implementation, or three of them do not decide.
      files.push([join(DATA_DIR, 'digest', 'new.md'),
        stripEmDashes(lines.join('\n') + '\n')]);
    }

    /**
     * The read log joins the atomic publish, not a side write.
     *
     * It has to move in the same transaction as the corpus it justifies. A log written after a
     * failed publish would claim pages were read for a run that never landed, and rung 3 would
     * then skip them against a corpus that does not contain them: a silent hole, exactly the
     * failure `commitAll` exists to prevent for the other six files.
     */
    files.push([join(DATA_DIR, 'read-log.json'), readLogUpdate.log]);

    // One publish: every file fully written before any of them moves. See commitAll.
    await commitAll(files);
    if (process.env.YOUWORK_FEED) await pruneVerdicts(DATA_DIR, k => Object.hasOwn(seen, k) || Object.hasOwn(pipeline ?? {}, k)).catch(e => console.error(`▸ page checks not trimmed: ${e.message}`));

    // Bound the dated archive. After the publish, and only on a sweep: a pulse writes a dated
    // digest too, and pruning is bookkeeping that belongs to the run that owns expiry.
    if (!PULSE) {
      const prunedDigests = await pruneDigests();
      if (prunedDigests.length) console.error(`▸ pruned ${prunedDigests.length} digest(s) older than 90 days`);
    }

    if (!PULSE) {
      // A sweep retires the pulse artefact. `new.md` says "appeared since the last check",
      // and a completed sweep IS a check, so leaving yesterday's copy in place turns it into
      // a standing advertisement for roles the sweep may have just expired. It also breaks
      // the only promise the file makes to her: the codes in it resolve. Removing it is what
      // makes verify-data's pick-code check meaningful rather than a source of false alarms
      // on every sweep that follows a pulse. After the publish, so a failed publish does not
      // take it with it.
      await rm(join(DATA_DIR, 'digest', 'new.md'), { force: true });
    }
  }

  console.error('');
  console.error(`▸ ${payload.counts.apply} apply-now · ${payload.counts.referral} referral-first · ${payload.counts.ambiguous} to review`);
  console.error(`▸ ${seenStats.brandNew} brand new, ${seenStats.closed} closed since last run${seenStats.reopened ? `, ${seenStats.reopened} closed entries reopened (still on their board)` : ''}`);
  if (health.failures.length) {
    console.error(`▸ ${health.failures.length} feeds failed: ${health.failures.map(f => f.company).join(', ')}`);
  }
  if (DRY) console.error('▸ dry run, nothing written');
  else console.error(`▸ wrote ${DATA_DIR}/{jobs,seen,health}.json and digest/${nowISO.slice(0, 10)}.md`);
}

/**
 * Only run the search when this file is the process entrypoint.
 *
 * This module exports `searchTermsFor` so the test suite can assert on the queries the
 * search-based boards are actually sent, which is the only way the "and safety" bug
 * could ever have been caught. Without this guard, importing it to read one function
 * executes a full scout run: with no network every feed fails, and the run then writes
 * an EMPTY jobs.json, seen.json and digest over the committed ones. seen.json is the one
 * file a fresh fetch cannot rebuild, so that is permanent loss of her first-seen ledger
 * and of every pick code minted from it.
 */
if (isEntrypoint(import.meta.url)) await runAsCommand(main);

#!/usr/bin/env node
/**
 * One harvest SHARD (plan 97 M4.2): read a slice of one hiring system's boards from the employers' own public list endpoints and write every posting as a row
 * into a PART file. One merge job (`merge` below) then combines the parts into the lake; no two shards ever write the same file.
 *
 *   node engine/market-harvest.mjs shard --ats greenhouse --slice 0/8 --part /tmp/part-gh-0.sqlite [--max-minutes 40] [--lake <path>] [--limit N]
 *   node engine/market-harvest.mjs merge --lake <path> --parts a.sqlite,b.sqlite [--run <id>]
 *
 * Boards come from the lake's `boards` table (what the weekly sweep found readable). Every request goes through lib/net-client.mjs `gatedFetchJson`, which reads
 * robots.txt first: a Disallow ends the system's shard (rule 8). Per-host politeness: 4 workers, a stated user agent, stop the host at the second 429; Workday is paced
 * by the shared scheduler of lib/politeness.mjs (one lane per cluster), and a board answered 429 is asked once more at the end of its queue.
 * Counters on both sides are printed as one JSON object (boards tried, read, empty, refused, rows, per-host table) and are what health.json carries.
 */
import { join } from 'node:path';
import { parseBuildLog } from './lib/market/build-log.mjs';
import { rmSync, readdirSync, existsSync, readFileSync } from 'node:fs';
import { writeJsonAtomicSync } from './lib/atomic-write.mjs';
import { readJsonFileSync } from './lib/loaders.mjs';
import { dataPath } from './lib/store.mjs';
import { integrityCheck } from './lib/market/schema.mjs';
import { openLake } from './lib/market/schema.mjs';
import { harvestBoard, rebuildPart, mergeParts, settleLocations, recordBoardGone, vendorHome, ROW_PARSERS, storedIdFits, keepLakeIds } from './lib/market/harvest.mjs';
import { readSrWhole, SR_CITY_CEILING, SR_DOUBT_SHARE } from './lib/sr-whole-list.mjs';
export { SR_CITY_CEILING };
import { splitGroups, rowsIn, readSrCityPages, srSameCities, hostFloor, SR_CITY_GAP_MS, SR_CITY_MAX_PAGES, SR_CITY_PAGE_ROWS } from './lib/sr-careersite.mjs';
import { readWorkdaySitemapBoard, workdayPathKey } from './lib/market/workday-sitemap.mjs';
import { LIST_CEILING, SHARED_WHOLE_SHARE, SHORT_LIST_DAYS, WHOLE_DAYS, isCut, keptSays, orderSharedBoards, readWorkdaySharedBoard, secondHalfGap, sharedLane } from './lib/market/workday-shared.mjs';
import { safeDecode } from './lib/workday-pages.mjs';
import { DROPPED, SILENT, gatedFetchText } from './lib/net-client.mjs';
import { isMaintenancePage } from './lib/liveness.mjs';
import { checkRobots } from './lib/robots.mjs';
import { sweepByLakeBoard } from './lib/market/sweep-keys.mjs';
import { icimsPageUrl, parseIcimsList, parseJobviteList, jobviteUrl, jobviteEmbedUrl } from './lib/board-readers.mjs';
import { BOARD_URL, liveFetchJson, liveFetchText, SR_MAX_PAGES, srGroupsUrl, PER_TENANT_HOST, LIVE_DEPS, flattenFacets } from './lib/board-readers.mjs';

// The host a board is read from, for the per-host counters (plan 5.8). A per-tenant system (Workday, BambooHR, iCIMS) puts the tenant in
// the host name, so those hosts are grouped under one wildcard key instead of thousands; the real host comes from the board's own URL,
// never from a placeholder token (the placeholder made the key "x.undefined.myworkdayjobs.com").
// Workday limits by the caller's ADDRESS, not by tenant, so the per-tenant "15 in a row" rule never stops it (run h-44526473109: 72 of 77 boards answered 429, 5,786 not reached).
// Since 2026-12-22 an address-throttled system is paced by the shared scheduler (lib/politeness.mjs, lanes per cluster, tenant walls), exactly as the daily sweep is;
// the plan's "second 429 stops the host" rule still holds for every other single-host system.
// The constants live in lib/politeness.mjs (docs/36 WP2: one definition); they are re-exported because callers import them from here.
import { ADDRESS_THROTTLED, MAX_429_ADDRESS, RETRY_AFTER_STOP_SEC, COOLDOWN_CAP_SEC, COOL_AFTER_REFUSAL_MS, familyOf as politenessFamily, scheduler as politeness } from './lib/politeness.mjs';
export { ADDRESS_THROTTLED, MAX_429_ADDRESS, RETRY_AFTER_STOP_SEC, COOLDOWN_CAP_SEC };
/** The unit a refusal applies to: `workday:wd5` for a tenant on that cluster, the host itself for every other system. Never `workday:address`. */
export function cooldownKey(ats, token) { return politenessFamily(new URL(BOARD_URL[ats](token)).host); }

/** token -> { in_box, facet } for every Workday board the sweep measured (a pure function of the sweep's `results`; boards the sweep never measured are absent). */
export function workdayPlan(results) {
  const m = new Map();   // keyed by the lake's token spelling (sweep-keys.mjs)
  for (const [k, x] of Object.entries(sweepByLakeBoard(results))) { if (!k.startsWith('workday:')) continue; m.set(k.slice('workday:'.length), { in_box: Number(x.in_box ?? 0), facet: x.facet ?? null, postings: Number(x.postings ?? 0) }); }
  return m;
}
/** A board the lake already holds an open in-box posting of is an in-box board too, whatever the sweep's older evidence says (the sweep may have measured a narrower box, or never this board). */
export function markBoardsInBox(sweep, lake) {
  for (const { board } of lake.prepare("SELECT DISTINCT board FROM postings WHERE partition = 'default' AND box = 'normal' AND closed_at IS NULL AND board LIKE 'workday:%'").all()) {
    const token = board.slice('workday:'.length); const x = sweep.get(token);
    if (!x) sweep.set(token, { in_box: 1, facet: null, postings: 0 }); else if (!(x.in_box > 0)) x.in_box = 1;
  }
  return sweep;
}
/**
 * The order a Workday shard reads boards in: boards with in-box inventory first (most in-box postings first, boards not tried yet before tried ones), then the rest (never measured or in_box 0). `pass: 'inbox'` drops the rest. Returns the same board objects.
 * Order 'full' with pass 'all' is the sitemap census's order (the caller passes it only for `--surface census`): EVERY read board, least recently tried first,
 * with no in-box priority, so a census of the whole market does not spend every run's budget on the same in-box boards first. Every other read keeps 'box'.
 */
export function orderWorkdayBoards(boards, sweep, triedAt, pass = 'all', scope = 'box') {
  const inb = b => sweep.get(b.token)?.in_box ?? 0;
  const list = pass === 'inbox' ? boards.filter(b => inb(b) > 0) : boards.slice();
  if (scope === 'full' && pass !== 'inbox') return list.sort((a, b) => triedAt(a.token).localeCompare(triedAt(b.token)) || (a.token < b.token ? -1 : 1));
  return list.sort((a, b) => (inb(b) > 0) - (inb(a) > 0) || triedAt(a.token).localeCompare(triedAt(b.token)) || inb(b) - inb(a) || (a.token < b.token ? -1 : 1));
}

/**
 * What the lake already holds open on one board, for the Workday sitemap census: { known: Map(path '/job/{place}/{tail}' -> the id after the board prefix), open, paths }.
 * `open` counts every open row of the board (one of the census's expected counts), `paths` the open rows whose stored url names a job path; `known` holds the rows whose stored url names a job path, under the exact path
 * and its decoded form (and the decoded lower-case form, looked up last). Read-only; one indexed query per board (postings_board), so no whole-lake map is ever held.
 * Two open rows on one path (the census and the CXS list left ~567 such pairs on 2026-12-23): the stored requisition id wins over a path key, then the OLDEST
 * key, then the key's own order (second review 2026-12-23: most-recently-seen first picked the newer duplicate and would have closed 515 live originals).
 */
export function censusKnown(db, board) {
  const known = new Map(); let open = 0; let paths = 0; let badge = 0;
  for (const r of db.prepare("SELECT key, url FROM postings WHERE board = ? AND closed_at IS NULL ORDER BY (substr(key, length(board) + 2, 1) = '/') ASC, first_seen ASC, key ASC").iterate(board)) {
    open++; const path = workdayPathKey(r.url); if (!path || !String(r.key).startsWith(board + ':')) continue;
    const id = String(r.key).slice(board.length + 1); if (!storedIdFits(id, path) && !storedIdFits(id, safeDecode(path))) { badge++; continue; }   // a badge key is never carried
    paths++; if (!known.has(path)) known.set(path, id); const dp = safeDecode(path); if (!known.has(dp)) known.set(dp, id); const lp = dp.toLowerCase(); if (!known.has(lp)) known.set(lp, id);
  }
  return { known, open, paths, badge };
}

export function hostKey(ats, token) {
  const host = new URL(BOARD_URL[ats](token)).host;
  return PER_TENANT_HOST.has(ats) ? `*.${host.split('.').slice(-2).join('.')}` : host;
}
import { facetValueInBox, isLocationFacet } from './lib/board-readers.mjs';
import { classifyLocation, remoteSeatScope } from './lib/geo.mjs';
import { DEFAULT_LAKE } from './lib/market/lake-path.mjs';
import { eightfoldName, placeNames, readEightfoldBoard } from './lib/market/eightfold-board.mjs';
import { readOracleBoard } from './lib/market/oracle-board.mjs';
import { filePhenomJobs, readPhenomBoard } from './lib/market/phenom-board.mjs';
import { readSiteMapBoard, SITE_MAP_SYSTEMS } from './lib/market/site-map-boards.mjs';
import { listsFirst, onVendorHost, ownAddressTime, readPageUpBoard, vendorTurns } from './lib/market/pageup-board.mjs';
import { addressKey, readHappydanceBoard } from './lib/market/happydance-board.mjs';
import { readSymphonyBoard } from './lib/market/symphony-board.mjs';
import { readCareerPlugBoard } from './lib/market/careerplug-board.mjs';
import { lakeDistricts, lakeTown, readApplitrackBoard } from './lib/market/applitrack-board.mjs';
import { readTaleoBoard } from './lib/market/taleo-board.mjs';
import { readNasBoard } from './lib/market/nas-board.mjs';
import { readParadoxBoard } from './lib/market/paradox-board.mjs';
import { readAvatureBoard } from './lib/market/avature-board.mjs';
import { readSuccessFactorsFile } from './lib/market/successfactors-file.mjs';
import { OPEN_BOARD_SYSTEMS, readAdpBoard, readOpenBoard, unclaimed } from './lib/market/open-boards.mjs';
import { openTextStream, readWorkableFile, workableHeldByFile, WORKABLE_FILE_BOARD } from './lib/market/workable-file.mjs';
import { copiesElsewhere, numbersElsewhere, numbersOn, ownBoards } from './lib/market/own-boards.mjs';
import { SHARED_LIST, sharedListPart } from './lib/market/shared-list.mjs';
import { readFeed } from './lib/feed.mjs';
import { CAREER_SITE_BOARDS, NAMED_JOBS } from './lib/market/career-site-hosts.mjs';
import { FAMILY_BY_ID } from './lib/market/families.mjs';

const opt = (a, n) => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : null; };

/**
 * AN EMPTY BOARD IS ASKED AGAIN (2026-12-27). The board list was made once, in October and November. A board that had no opening that day, or gave an
 * error, was never asked again, so whatever its employer posted since was missing and no number said so: 18,000 boards. On SmartRecruiters 10,312 were
 * called empty by a reader that skipped the first page (ledger lake-integrity-sr-boards-empty-page0). Sampled that day, one request each: jobs on 9 of 11
 * SmartRecruiters boards, 6 of 14 Greenhouse, 2 of 14 Ashby, 2 of 14 BambooHR, 1 of 14 Lever; and on 0 of 56 addresses called not found, which stay out.
 * A recheck that finds rows makes the board a read one (the merge writes the status); one that finds none closes nothing and rests RECHECK_DAYS.
 * A board whose LAST read listed rows is a read board whatever its stored status says (2026-12-28): the runs merged before the merge wrote the status left
 * 3,611 boards with rows marked empty or failed (2,753 of them SmartRecruiters, 17,455 open rows), and each would have rested a week instead of being read in its turn.
 * Nor does a board rest whose own answer counts jobs while its list brought none (2027-01-02): 90 Workday boards state 3,963 jobs beside an empty site file (Prisma Health 666, El Corte
 * Ingles 399), and were set aside as failed for a week at a time, so their paged list was never asked for.
 */
export const RECHECK_DAYS = 7;
/**
 * EVERY SECOND DAY WHERE THERE IS TIME (2027-01-01). About 12,000 employers stand as empty or failed. 160 of them, ten of each of 16 systems, were asked one request each: most truly had nothing, and about 1 in 30
 * of the empty ones had openings again and would have waited up to a week to be seen. Those systems finish in 1 to 37 of their minutes, so the week bought nothing. The three below are short of time: there an
 * employer without openings would take the turn of one with jobs, so they keep the week.
 */
export const RECHECK_SOON_DAYS = 1.5;
export const SHORT_OF_TIME = new Set(['smartrecruiters', 'pageup', 'workday']);
/**
 * An employer's own career site (engine/lib/market/career-site-hosts.mjs) rests less than a day (2026-12-30). Each was looked at before it was listed, so a failed read is news about us or about
 * a bad hour: Arby's (5,857 jobs) failed at 10:15 on a defect mended at 11:52 and would have waited until January 6. It costs one request to that employer's own server. An account on a
 * vendor's shared address (acme.homerun.co) rests longer: most of those that fail were closed.
 */
export const OWN_SITE_RECHECK_DAYS = 0.75;
const OWN_SITES = new Set(CAREER_SITE_BOARDS.filter(b => /\./.test(b) && !/\.(homerun\.co|softgarden\.(io|de)|teamtailor\.com|recruitee\.com)$/.test(b)));
const restDays = board => (OWN_SITES.has(board) ? OWN_SITE_RECHECK_DAYS : SHORT_OF_TIME.has(board.split(':')[0]) ? RECHECK_DAYS : RECHECK_SOON_DAYS);
/**
 * This many rechecks go before the next read board while any are left, so neither kind waits for the other to finish. Twenty, not three (2026-12-28): measured
 * on run 52218610341, a board not read before cost 1.2 requests (1,304 boards) and one already held 14.2 (442 boards), so at three to one four fifths of
 * the requests went to boards whose jobs the lake already held while 6,190 boards had never been read.
 */
export const RECHECKS_PER_READ = 20;

/** When a system's reader learned to read what it used to fail on. An empty or failed board last asked before that day does not rest: the answer was the old reader's, not the employer's.
 * The same holds for a day on which one server behind many employers had begun to refuse: run 52726238926 wrote 557 Homerun employers down as failed and run 52853351079 139 PageUp customers, and all of them
 * would have rested a week without ever having been asked properly (found 2027-01-01; one Homerun employer in six of a sample lists jobs).
 * Manatal, Talentsoft, AppliTrack: 286 employers answered run 53192237160 in layouts learned the same day.
 * JazzHR: 599 employers failed on 2026-12-29 before its second and third page layouts were read; 5 of 24 asked again list jobs, the rest are closed accounts. */
export const READER_LEARNED = Object.freeze({ taleo: '2027-01-01T09:30:00Z', homerun: '2026-12-31T00:00:00Z', pageup: '2027-01-02T03:00:00Z', jazzhr: '2027-01-01T19:20:00Z', manatal: '2027-01-02T05:00:00Z', talentsoft: '2027-01-02T05:00:00Z', applitrack: '2027-01-02T05:00:00Z' });
/** The boards of one system a run may ask: every read one, and every empty or failed one that has rested (`recheck: true`). One definition, for the plan and the shards. */
export function boardsToAsk(lake, ats, { now = Date.now(), attempts = ats } = {}) {
  const hasAttempts = lake.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'board_attempts'").get();
  const at = new Map(hasAttempts ? lake.prepare('SELECT board, at FROM board_attempts WHERE board LIKE ?').all(`${attempts}:%`).map(r => [r.board.slice(attempts.length + 1), r.at]) : []);
  return lake.prepare("SELECT token, postings, declared, last_read_state, last_read_at, window_reason, robots, status, rows_read FROM boards WHERE ats = ? AND status IN ('read', 'empty', 'error') ORDER BY token").all(ats)
    .map(({ status, rows_read, ...b }) => (status === 'read' || Number(rows_read) > 0 || (b.last_read_state === 'window' && Number(b.declared) > 0) ? { ...b, listed: Number(rows_read) || 0 } : { ...b, recheck: true })).filter(b => !b.recheck || Date.parse(at.get(b.token)) < Date.parse(READER_LEARNED[ats]) || !(now - Date.parse(at.get(b.token)) < restDays(`${ats}:${b.token}`) * 864e5));
}

/**
 * Both kinds move together: RECHECKS_PER_READ rechecks after each read board until none are left, each kind keeping its own order. A fixed share, not one
 * spread over the plan (2026-12-28): the spread shrank from 3 in 4 to about 1 in 2 as soon as more boards counted as read, and a board nobody has read holds
 * jobs the lake lacks entirely (98 in 100 SmartRecruiters rechecks found some), while a read board's rows are already held.
 */
export function interleaveRechecks(boards, share = RECHECKS_PER_READ) {
  const reads = boards.filter(b => !b.recheck), re = boards.filter(b => b.recheck);
  const out = []; let next = 0;
  for (const b of reads) { out.push(b, ...re.slice(next, next + share)); next += share; }
  return [...out, ...re.slice(next)];
}

/**
 * SmartRecruiters career site (the API host's robots.txt is closed for good and is never used): groups pages 0 to SR_MAX_PAGES - 1 of HTML, then the
 * site's own "more" route for every city the groups pages only sampled (readSrCityPages in lib/sr-careersite.mjs). Every board is a WINDOW
 * (partial, so the merge closes nothing it did not list) unless BOTH hold:
 *   1. the list ended on the site's own end marker: past its last page the site answers HTTP 200 with an EMPTY body (observed 2026-12-20 on 2SRecruitment
 *      pages 6 and 13: 200, 0 bytes; 2026-12-22 on softwaremind page 2), and the next page is empty too, so one stray empty answer mid-list cannot end it early;
 *   2. EVERY city group states its real total in `data-qty` and its rows reach that total, from the group's own sample plus the city's "more" pages
 *      (a group lists only the first rows of its city, lib/sr-careersite.mjs), and no job row sits outside a recognised group; a city still short, a city
 *      with no total or a stray row keeps it a window.
 * The first groups page is page=0 (observed 2026-12-22: softwaremind page 0 is the board home's own six cities and 36 rows, page 1 one more city; brainlab
 * and 3SBusinessCorporationInc1 page 0 hold six cities page 1 does not). Before 2026-12-22 the reader started at page=1 and never read those cities.
 * Before 2026-12-20 the empty end page counted as a failed page, so every board was a window and no SmartRecruiters row ever closed (25,918 rows a later read
 * did not list stayed open; docs/46 section 4.1). The red-team review of the first fix found rule 2: without it a sampled city would close live postings.
 * Counters: sr_complete (every city's rows reach its declared total and the end is confirmed) and windowed (every other board with rows) sum to the boards
 * with rows; inside windowed, sr_sample_short (a city still lists fewer rows than it declares after its "more" pages), sr_declared_unknown (a group without
 * a total, or unrecognised), sr_rows_outside_groups, sr_groups_page_repeated (a groups page repeating rows of an earlier one) and sr_end_unconfirmed (an
 * empty answer the next page contradicted, or a later page with text and no row). The city route adds sr_cities_short = sr_cities_completed +
 * sr_cities_still_short (reasons in sr_city_short_reasons), sr_city_requests and sr_city_pages_read. The merge's own per-board guard
 * (lib/market/harvest.mjs) still holds back a closing of more than half a board until a second read confirms it.
 *
 * WHAT A BOARD COSTS (2026-12-28, measured on the stored answers of 2,948 boards, 7,917 groups pages). The site puts six cities on a page. A page with
 * SR_LAST_PAGE_CITIES or fewer was never followed by another one (0 of 2,394); one with five was, 5 times in 209. So for the shard (`endRule`) such a page
 * ends the list without the two requests that only confirmed it: a one-page board costs one request, not three. The premise is tested as the run goes:
 * the first such page and every SR_END_CHECK_EVERY-th after it are confirmed the old way, and one contradiction turns the rule off for the rest of the shard
 * (sr_short_page_ends = pages trusted, sr_short_page_checked, sr_short_page_contradicted).
 * 194 of those boards stopped at the old cap of 12 pages, so the cities after the 72nd were not even counted as missing: `maxGroupPages` is the shard's own cap.
 */
export const SR_LAST_PAGE_CITIES = 4;
export const SR_END_CHECK_EVERY = 20;
/** Groups pages one board may take in a harvest (six cities a page); a board that needs more, or that the shard's deadline cuts, stays a window. */
export const SR_HARVEST_GROUP_PAGES = 200;
export const SR_CITIES_A_PAGE = 6;
/** How long a board that says "nothing", against what the lake holds, waits for its second ask. */
export const EMPTY_AGAIN_MS = 60_000;
export const SR_DOUBT_WAIT_MS = 60_000;
const heldCount = held => { let n = 0; for (const m of (held ? held() : new Map()).values()) n += m.size; return n; };
/**
 * A READ THE CLOCK CUT KEEPS ITS TURN (2026-12-31). Boards are asked least recently tried first, and a board cut short by the end of its slice counted as tried: it went to the back with a few
 * of its jobs read. Every SmartRecruiters window of the last six runs was such a board, always the largest ones (Domino's: 45 rows of 9,011, then two days of waiting), 85,000 jobs unconfirmed.
 * Now its old turn stays, so the next run starts with it. Only when it began in the second half of the slice: a board that had half a slice and more is counted as tried, or a few boards
 * longer than a slice would stand first for ever.
 */
export const CUT_SLACK_MS = 30_000;
export const cutByClock = ({ partial, startedAt, endedAt, t0, deadlineAt }) => partial === true && endedAt + CUT_SLACK_MS > deadlineAt && startedAt > t0 + (deadlineAt - t0) / 2;
/** The open jobs the lake holds on one SmartRecruiters board, by city as the site writes it: city -> Map(id -> { title, url }). */
export function srHeldJobs(lake, token) {
  const out = new Map(); if (!lake) return out;
  for (const r of lake.prepare("SELECT key, title, url, location_raw l FROM postings WHERE board = ? AND closed_at IS NULL AND partition = 'default' AND location_raw IS NOT NULL").all(`smartrecruiters:${token}`)) { if (!out.has(r.l)) out.set(r.l, new Map()); out.get(r.l).set(r.key.slice(r.key.lastIndexOf(':') + 1), { title: r.title, url: r.url }); }
  return out;
}

export async function readSmartRecruitersBoard(token, c, fetchText = liveFetchText, pause = () => LIVE_DEPS.pause(), { cityPause = pause, deadlineAt = null, now = () => Date.now(), cityGapMs = 0, endRule = null, maxGroupPages = SR_MAX_PAGES, cityPages: cityBudget, heldIn = null, heldJobs = null, wait = null, whole = null } = {}) {   // the shard passes the city route its 8 s floor and its deadline
  wait ??= () => pause(); const pages = []; let partial = false; let ended = false; let declared = 0; let declaredKnown = true; let outsideGroups = false; let groupsFailed = false; let repeated = false;
  const emptyEnd = r => r.status === 200 && r.robots !== 'disallowed' && r.text === '';
  const owner = new Map(); const shortCities = []; let cityN = 0;
  let shortBefore = false; let doubted = false;
  // Read in one answer where the site gives it: the pages below are then the ones already here, judged by the same rules, and nothing more is asked for them.
  const one = whole && !whole.off ? await readSrWhole({ token, fetchText, pause, c, whole, held: heldJobs ? heldJobs() : new Map(), deadlineAt, now, gapMs: cityGapMs }) : null;
  if (one?.answer) return one.answer;
  const here = one?.pages ?? null; if (here) { const site = fetchText; pause = async () => {}; endRule = null; maxGroupPages = here.length + 2; fetchText = async u => (u.includes('/api/groups') ? { status: 200, text: here[Number(new URL(u).searchParams.get('page'))] ?? '' } : site(u)); }
  for (let p = 0; p < maxGroupPages; p++) {
    if (!here && p > 0 && deadlineAt != null && now() + cityGapMs > deadlineAt) { partial = true; c.sr_groups_time_budget = (c.sr_groups_time_budget || 0) + 1; break; }
    await pause();   // page 0 too: the shard's floor spaces it from the previous board's last request to the same host
    const r = await fetchText(srGroupsUrl(token, p));
    if (p > 0 && emptyEnd(r)) {   // the site's end marker; confirm it with the next page before trusting it
      await pause(); const r2 = await fetchText(srGroupsUrl(token, p + 1));
      // Two blank pages after a FULL page, and the lake holds clearly more jobs than the list gave: the page is asked once more a minute later (2026-12-31: PROSOL answered blank on page 3 of 13
      // and more, so 30 of its 293 jobs read as the whole list; 14 other lists that end on a full page were looked at and really end there).
      if (emptyEnd(r2) && !here && !doubted && cityN % SR_CITIES_A_PAGE === 0 && owner.size < SR_DOUBT_SHARE * heldCount(heldJobs)) { doubted = true; c.sr_end_doubted = (c.sr_end_doubted || 0) + 1; await wait(SR_DOUBT_WAIT_MS); p--; continue; }
      if (emptyEnd(r2)) ended = true; else { partial = true; c.sr_end_unconfirmed = (c.sr_end_unconfirmed || 0) + 1; }
      break;
    }
    // The same blank answer on page 0 is a board with no opening (22 boards on 2026-12-28, 21 of them already known as empty): confirmed by page 1 it is an
    // empty read, which closes nothing on this system (EMPTY_CLOSE_SYSTEMS in lib/market/harvest.mjs). It used to be counted as an error.
    if (p === 0 && emptyEnd(r)) {
      let r2 = r; if (!one?.blank) { await pause(); r2 = await fetchText(srGroupsUrl(token, 1)); }   // the searched list was blank too: that is the second answer
      if (emptyEnd(r2)) { c.sr_blank_boards = (c.sr_blank_boards || 0) + 1; return { status: 200, data: { pages: [] } }; }
      c.sr_end_unconfirmed = (c.sr_end_unconfirmed || 0) + 1;   // anything else says nothing about the board: a refusal is passed on as one, the rest is an error as before
      return { ...(r2.status === 429 ? r2 : { status: 200, error: 'page 0 blank, page 1 not' }), text: undefined, data: null };
    }
    if (r.robots === 'disallowed' || !r.text || [401, 403, 404, 410, 429].includes(r.status) || (r.status && r.status >= 500)) { if (p === 0) return { status: r.status || 0, robots: r.robots, data: null, error: r.error }; partial = true; groupsFailed = true; break; }
    // a later page with text but no job row is not the end marker (only an empty 200 is): an error or interstitial page keeps the board a window
    if (!/class="opening-job/.test(r.text)) { if (p > 0) { partial = true; c.sr_end_unconfirmed = (c.sr_end_unconfirmed || 0) + 1; } break; }
    pages.push(r.text); if (doubted) { c.sr_end_was_false = (c.sr_end_was_false || 0) + 1; (c.sr_end_was_false_boards ??= []).push(token); doubted = false; }
    if (shortBefore && !endRule.off) { endRule.off = true; c.sr_short_page_contradicted = (c.sr_short_page_contradicted || 0) + 1; (c.sr_short_page_samples ??= []).push(`${token} page ${p}`); }
    // judged CITY BY CITY (second review 2026-12-20): a board-wide sum let a surplus in one city hide a short one, and a city with no data-qty
    // counted as zero; every group must be recognised, state its total and reach it, and no job row may sit outside a group
    const onPage = (ROW_PARSERS.smartrecruiters({ pages: [r.text] }) ?? []).length;
    let inGroups = 0; const earlier = new Set(owner.keys());
    for (const g of splitGroups(r.text)) {
      const own = String(g.html).split(/<section\b/i)[0];   // a group's own rows end at the next section, so a featured block after it cannot pad it
      const ids = rowsIn(own, token).map(x => x.id); inGroups += ids.length;
      const key = `g${cityN++}`;
      for (const id of ids) { if (earlier.has(id)) repeated = true; if (!owner.has(id)) owner.set(id, key); }   // a page repeating an EARLIER page's rows means the paging is not moving
      if (!g.recognised || g.qty == null) declaredKnown = false;
      else { declared += g.qty; if (ids.length < g.qty) shortCities.push({ key, heading: (own.match(/<h3[^>]*>([^<]*)<\/h3>/) ?? [])[1] ?? null, qty: g.qty, more: g.more ?? null, ids: new Set(ids) }); }
    }
    if (inGroups !== onPage) outsideGroups = true;
    if (p === maxGroupPages - 1) { partial = true; c.sr_groups_page_cap = (c.sr_groups_page_cap || 0) + 1; }
    const cities = splitGroups(r.text); shortBefore = false;
    if (endRule && !endRule.off && inGroups === onPage && cities.every(g => g.recognised) && cities.length <= SR_LAST_PAGE_CITIES) {
      if (endRule.seen++ % SR_END_CHECK_EVERY) { ended = true; c.sr_short_page_ends = (c.sr_short_page_ends || 0) + 1; break; }
      shortBefore = true; c.sr_short_page_checked = (c.sr_short_page_checked || 0) + 1;
    }
  }
  if (!pages.length) return { status: 200, data: { pages: [] } };
  if (here ? !one.ended : cityN >= SR_CITY_CEILING) { partial = true; c.sr_city_ceiling = (c.sr_city_ceiling || 0) + 1; }
  if (repeated) { partial = true; c.sr_groups_page_repeated = (c.sr_groups_page_repeated || 0) + 1; }
  // the rest of each short city, from the site's own "more" route; a board whose groups list failed or was refused asks nothing more, and every short city is still counted
  const same = heldJobs && shortCities.length && !groupsFailed && !repeated ? srSameCities({ token, cities: shortCities, held: heldJobs(), owner, now: now(), c }) : null;
  if (same) shortCities.splice(0, shortCities.length, ...same.rest);   // their held rows stand for their pages
  let stillShort = shortCities.length; let cityPages = []; let cityRefused = 0;
  if (shortCities.length) {
    if (groupsFailed) { c.sr_cities_short = (c.sr_cities_short || 0) + shortCities.length; c.sr_cities_still_short = (c.sr_cities_still_short || 0) + shortCities.length; const why = (c.sr_city_short_reasons ??= {}); why.groups_failed = (why.groups_failed || 0) + shortCities.length; }
    else { const got = await readSrCityPages({ token, cities: shortCities, owner, fetchText, pause: cityPause, c, deadlineAt, now, gapMs: cityGapMs, heldIn, ...(cityBudget ? { maxPages: cityBudget } : {}) }); stillShort = got.still_short; cityPages = got.pages; cityRefused = got.refused ?? 0; }
  }
  const data = { pages, ...(cityPages.length ? { city_pages: cityPages } : {}), ...(same?.rows.length ? { held_rows: same.rows } : {}) };
  const rowsRead = (ROW_PARSERS.smartrecruiters(data, { token }) ?? []).length;
  if (!partial && !(ended && declaredKnown && !stillShort && !outsideGroups)) {
    partial = true;
    if (!declaredKnown) c.sr_declared_unknown = (c.sr_declared_unknown || 0) + 1;
    else if (outsideGroups) c.sr_rows_outside_groups = (c.sr_rows_outside_groups || 0) + 1;
    else c.sr_sample_short = (c.sr_sample_short || 0) + 1;
  }
  if (!partial) c.sr_complete = (c.sr_complete || 0) + 1;
  if (partial) c.windowed = (c.windowed || 0) + 1;
  return { status: 200, data: { ...data, partial, rows_read: rowsRead, declared: declaredKnown ? declared : null, ...(cityRefused ? { city_refused: cityRefused } : {}) } };
}

/** Workable: POST pages with an opaque nextPage token, at most 4 pages, joined into one payload; a failing first page ends the board with its status, a failing later page keeps what was read and marks the board partial. */
export async function readWorkableBoard(token, c, fetchJson = liveFetchJson, pause = () => LIVE_DEPS.pause()) {
  const url = BOARD_URL.workable(token); const results = []; const seen = new Set(); let next = null; let partial = false;
  for (let p = 0; p < 4; p++) {
    if (p) await pause();
    const r = await fetchJson(url, { method: 'POST', body: { query: '', location: [], department: [], worktype: [], remote: [], ...(next ? { token: next } : {}) } });
    if (!r.data || r.robots === 'disallowed' || [401, 403, 404, 410, 429].includes(r.status)) { if (p === 0) return r; partial = true; break; }
    if (!Array.isArray(r.data.results)) { if (p === 0) return { status: 200, data: r.data }; partial = true; break; }
    let fresh = 0; for (const j of r.data.results) { const id = j.shortcode || j.id; if (id && !seen.has(id)) { seen.add(id); results.push(j); fresh++; } }
    next = r.data.nextPage ?? null; if (!next) break; if (!fresh) { partial = true; break; }
    if (p === 3) partial = true;
  }
  if (partial) c.windowed = (c.windowed || 0) + 1;
  return { status: 200, data: { results, partial } };
}

/** Jobvite: the board's list page (one request); an employer that embeds its board answers an empty list there, so the embed address is asked once (measured 2026-10-28 on SiMa AI). robots.txt first. */
export async function readJobviteBoard(token, c, fetchText = (u) => gatedFetchText(u)) {
  const r = await fetchText(jobviteUrl(token));
  if (r.robots === 'disallowed' || r.status >= 400) return r;   // any error answer (401, 403, 404, 429, 5xx) is the board's status, never a page to parse: a 403 page parsed as an empty board would close its rows (2026-12-22)
  if (r.dns) return { ...r, status: 404 };
  if (!r.text) return { ...r, data: null };
  if (parseJobviteList(r.text, token).rows.length) return { status: 200, data: { html: r.text, slug: token } };
  const e = await fetchText(jobviteEmbedUrl(token));
  if (e.text && !e.robots && e.status === 200 && parseJobviteList(e.text, token).rows.length) { c.jobvite_embed = (c.jobvite_embed || 0) + 1; return { status: 200, data: { html: e.text, slug: token } }; }
  if (JOBVITE_UNKNOWN_HANDLE.test(r.text)) return { status: 404, robots: r.robots, data: null, error: 'jobvite answered its own support page: the handle names no board' };   // 2026-12-18: 61,587 bytes titled 'Job Seeker FAQs and Support | Jobvite' on 6 of 12 sampled empty boards was filed as an empty board; it is a handle that does not exist (not_found)
  return { status: 200, data: { html: r.text, slug: token } };
}
export const JOBVITE_UNKNOWN_HANDLE = /<title[^>]*>\s*Job Seeker FAQs and Support \| Jobvite/i;

/**
 * iCIMS: the portal's own list pages, 20 postings a page (observed), up to ICIMS_HARVEST_PAGES pages. A portal that has more is a WINDOW (partial, so the merge closes nothing it did not list).
 * robots.txt is read first (gatedFetchText): 3,315 portals refuse and stay refused, a refusal ends that portal only. A 429 ends the portal with its status; the pages already read are discarded
 * with it (the shard counts the board as rate limited) so a half portal is never filed as a whole one.
 */
export const ICIMS_HARVEST_PAGES = 30;

/** The jobs of a board whose place the lake already knows, by their number: their own page need not be opened again. */
export function placedJobs(lake, board) {
  return new Map(lake ? lake.prepare('SELECT key, title, location_raw l, posted_at p FROM postings WHERE board = ? AND location_raw IS NOT NULL').all(board).map(r => [r.key.slice(board.length + 1), { title: r.title, places: r.l.split(' | '), posted: r.p }]) : []);
}
/** What a board's open rows say, by the address of each job. */
export function readByAddress(lake, board) {
  return new Map(lake ? lake.prepare('SELECT title, location_raw l, posted_at p, url FROM postings WHERE board = ? AND closed_at IS NULL AND location_raw IS NOT NULL AND url IS NOT NULL').all(board).map(r => [addressKey(r.url), { title: r.title, places: r.l.split(' | '), posted: r.p }]) : []);
}
/** The open jobs of a board held with a title and no place. A site that gives only numbers must still list them when their page is not opened again, or its whole list would close them. */
export function titledJobs(lake, board) {
  return new Map(lake ? lake.prepare('SELECT key, title FROM postings WHERE board = ? AND location_raw IS NULL AND closed_at IS NULL').all(board).map(r => [r.key.slice(board.length + 1), r.title]) : []);
}
/** The career sections of a Taleo employer that open jobs of the lake came from. */
export function taleoSections(lake, token) {
  return new Set(lake ? lake.prepare("SELECT DISTINCT url FROM postings WHERE board = ? AND closed_at IS NULL AND url LIKE '%/careersection/%'").all(`taleo:${token}`).map(r => /\/careersection\/([^/]+)\/jobdetail/.exec(r.url)?.[1]).filter(Boolean) : []);
}
/** Oracle's few boards past 10,000 jobs take most of a shard's time (Dollar General about 35 minutes), so they start first, not when their turn comes (2026-12-30: begun late, half read). */
export function biggestOracleFirst(lake, boards) {
  const size = new Map(lake.prepare("SELECT board, COUNT(*) n FROM postings WHERE board LIKE 'oracle:%' AND closed_at IS NULL GROUP BY board HAVING n > 9000").all().map(x => [x.board, Number(x.n)]));
  const n = b => size.get(`oracle:${b.token}`) ?? 0; return [...boards].sort((a, b) => n(b) - n(a));
}
/** One guard before every site of a system refuses an address that asked much: the sites never read come first and the largest last, so that a refusal costs the end of one list and not thirteen employers (Avature, 2026-12-30). */
export function smallestFirst(lake, ats, boards) {
  const n = new Map(lake.prepare('SELECT board, COUNT(*) n FROM postings WHERE board LIKE ? AND closed_at IS NULL GROUP BY board').all(`${ats}:%`).map(x => [x.board, Number(x.n)])); return [...boards].sort((a, b) => (n.get(`${ats}:${a.token}`) ?? 0) - (n.get(`${ats}:${b.token}`) ?? 0));
}
/** A pause before each board, per hiring system, per worker. Measured 2026-12-18 (runs 50237830777 and 50264836868): with no pause four workers asked boards-api.greenhouse.io for 505 boards in 16 seconds (about 30 a second), got a 429 with no Retry-After and the host halted after the second one, in 8 of 8 and 2 of 2 slices. Greenhouse is paced here so the same board list is read at a few boards a second; Workday keeps its own. */
/** The gap between two Workday requests of one worker. Experiment 2026-12-18, run 50358928541: 8 s gap against 0.7 to 1.1 s gave 59 refusals against 54, so the refusals are not a function of request rate or hour; they are a Cloudflare challenge on whole clusters (docs/117 tracker G4). Back to the original gap. */
export const WORKDAY_REQUEST_GAP_MS = 700;
/** Pages of ONE board in a full-scope read go to one tenant host, so they keep the politeness floor of 8 seconds between requests to one host (owners' rule;
 *  the full scope added 2026-12-21 paged at 0.7 s, up to 100 pages a board). The in-box read keeps WORKDAY_REQUEST_GAP_MS until the owners rule on it. */
export const WORKDAY_FULL_PAGE_GAP_MS = 8000;
const REFUSED_IN_A_ROW = 6;
const ONE_NUMBER = new Set(['softgarden', 'homerun', 'careerplug', 'gupy']);   // one job number at every address of the system
/** How many boards of one system are read side by side (4 where nothing is said). Every happydance board is another employer's own server, asked one request at a time at its own pace: 250 of them need more than four readers. */
export const LANES = Object.freeze({ happydance: 16 });
/** What the lake calls this board's employer, when it knows: its jobs are not asked for the name again. */
const lakeName = (lake, board) => lake?.prepare("SELECT employer_name n FROM postings WHERE board = ? AND employer_name NOT LIKE 'Unnamed employer%' LIMIT 1").get(board)?.n ?? null;
/** List pages one Radancy site may be asked for: what the run's clock allows with a quarter of an hour kept for the sites after it, 900 at most (Great Clips: 12,404 jobs on about 830 pages). It was 150 whatever the clock said, and the runs ended after 9 of their 75 minutes (2027-01-01). */
export const listPagesFor = left => Math.max(150, Math.min(900, Math.floor((left - 15 * 6e4) / 4000)));
export const BOARD_PACE_MS = { workday: 400, greenhouse: 700, eightfold: 3000, lever: 1000, rippling: 1000, oracle: 1000, paylocity: 4000, personio: 12000, breezy: 2000, recruitee: 2000, teamtailor: 2000, pinpoint: 2000, jazzhr: 2000, adp: 3000, successfactors: 3000, phenom: 3000, radancy: 3000, findly: 15000, pageup: 5000, dejobs: 20000, attrax: 3000, softgarden: 2000, homerun: 24000, careerplug: 3000, taleo: 2000, happydance: 3000, nas: 2500, paradox: 2000, avature: 3000, gupy: 1500, traffit: 2000, trakstar: 2000,
  // 2027-01-01. Four parts run side by side; applitrack, herp, hrmos, manatal and comeet are one server each.
  applitrack: 2500, herp: 3000, hrmos: 3000, manatal: 3000, zoho: 2000, hiringthing: 2000, talentsoft: 2000, comeet: 3000 };   // dejobs: 8 of 47 sites answered 202 with nothing in it at 5000 (run 52741249481), one shared server; eightfold: every tenant is one vendor's server; personio refused every runner after about 400 boards at 2000 (run 52482906307)

/** What an answered-but-empty board looked like, in the page's own vocabulary (instrument first): size, the page title, how many posting-shaped links it held and its first words. Three per shard, so a zero-row system names its cause on the next run. */
export function emptySample(token, data) {
  const html = typeof data?.html === 'string' ? data.html : Array.isArray(data?.pages) ? String(data.pages[0] ?? '') : typeof data === 'string' ? data : JSON.stringify(data ?? null);
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, ' ').trim().slice(0, 100) ?? null;
  const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
  return { token, bytes: html.length, title, job_links: (html.match(/\/jobs\/\d+\//g) ?? []).length, anchors: (html.match(/<a\b/gi) ?? []).length, iframe: /<iframe/i.test(html), text };
}
/**
 * One answer as the shard keeps it (fail_samples, parsed_empty_samples): the token, the address asked, the EXACT status, the address after redirects and whether
 * fetch followed one (fetch exposes no redirect count), the robots verdict the gate gave, the headers that name who answered, and the first 200 characters of
 * the body with tags stripped (a JSON answer is its text). iCIMS went from 200-and-no-rows on every portal (2026-12-18) to 4xx on every one of 2,531 (2026-12-21)
 * and the counters kept neither the code nor the words.
 */
export const FAIL_SAMPLE_HEADERS = ['server', 'cf-ray', 'cf-mitigated', 'x-iinfo', 'retry-after'];
/** How long the harvest waits before it asks a server that showed its maintenance page again, and how that page is known. */
export const DOWN_WAIT_MS = 300_000;
/** Answers of this kind in a row, from one site, that end the asking there. */
export const BOT_CHECKS = 2;
const BOT_CHECK = Object.freeze({ status: 403, data: null, text: '', error: 'HTTP 202: the site checks that a person is there; not asked again in this run' });
const hostOf = u => { try { return new URL(u).host; } catch { return String(u); } };
export const serverDown = r => isMaintenancePage(r?.final_url) || /maintenance page/.test(String(r?.error ?? ''));
export function failSample(token, url, r) {
  const ev = r?.fail_evidence ?? r?.refusal ?? {};
  const headers = {}; for (const k of FAIL_SAMPLE_HEADERS) { const v = ev.headers?.[k] ?? (k === 'retry-after' && r?.retryAfter != null ? r.retryAfter : null); if (v != null && v !== '') headers[k] = String(v).slice(0, 160); }
  const body = typeof r?.text === 'string' && r.text ? r.text : ev.head ? ev.head : r?.data != null ? JSON.stringify(r.data).slice(0, 2000) : '';
  const head = String(body).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]*>/gi, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  return { token, url, status: r?.status ?? 0, final_url: r?.final_url ?? null, redirected: r?.redirected ?? null, robots: r?.robots_verdict ?? r?.robots ?? null, headers, head, ...(!r?.status && r?.error ? { error: String(r.error).slice(0, 160) } : {}) };
}
export async function readIcimsBoard(token, c, fetchText = (u) => gatedFetchText(u), pause = () => new Promise(res => setTimeout(res, 350))) {
  const pages = []; let total = null; const seenIds = new Set(); let early = false; let endedEmpty = false;
  for (let p = 0; p < ICIMS_HARVEST_PAGES; p++) {
    if (p) await pause();
    const r = await fetchText(icimsPageUrl(token, p));
    if (r.robots === 'disallowed' || r.status >= 400) { if (p === 0) return { ...r, data: null }; early = true; break; }   // an error page (any 4xx or 5xx: a 403 challenge read as an empty portal would close its rows, 2026-12-22) is never a list page (2026-12-18: every iCIMS portal answered CloudFront's 504 and was filed as an empty board)
    if (r.dns) return { ...r, status: 404 };
    if (!r.text) { if (p === 0) return { ...r, data: null }; early = true; break; }
    const { rows, total_pages } = parseIcimsList(r.text);
    if (total_pages) total = total_pages;
    const fresh = rows.filter(x => !seenIds.has(x.id)); fresh.forEach(x => seenIds.add(x.id));
    pages.push(r.text);
    if (!fresh.length) { endedEmpty = true; break; }
    if (total && p + 1 >= total) break;
  }
  // A portal read only in part (a later page failed, the page count is unknown and the last page still had postings, or the page cap was hit) is a WINDOW: the merge closes nothing it did not list (red team 2026-11-19).
  const partial = early || !!(total && pages.length < total) || pages.length >= ICIMS_HARVEST_PAGES || (!total && !endedEmpty);
  if (partial) c.windowed = (c.windowed || 0) + 1;
  return { status: 200, data: { pages, partial } };
}

/**
 * The location facet values worth reading: a place inside the commute box (geo.mjs, the one definition) or a posting that says United States remote. Returns { param, ids } or null.
 * Reading only these is what keeps Workday inside its rate limit: a board of 2,000 postings usually holds a few dozen that can ever be shown (owners, 2026-11-19).
 */
export function scopedFacet(facets) {
  let best = null;
  for (const f of flattenFacets(facets)) {
    if (!isLocationFacet(f.param, f.values)) continue;
    const m = f.values.filter(v => v.descriptor && (facetValueInBox(v.descriptor, classifyLocation) || remoteSeatScope(v.descriptor) === 'us'));
    if (!m.length) continue;
    const count = m.reduce((n, v) => n + (v.count ?? 0), 0);
    if (!best || count > best.count) best = { param: f.param, ids: m.slice(0, 50).map(v => v.id), count };
  }
  return best;
}

/** Workday's own fields that give a job exactly one value, and the two that nearly always do. Every employer names them the same. */
const ONE_PER_JOB = /^(?:timeType|workerSubType)$/i; const NEARLY_ONE_PER_JOB = /^jobFamily(?:Group)?$/i;
const about = (a, b, by = 1 - SHARED_WHOLE_SHARE) => Math.abs(a - b) <= by * Math.max(a, b);
/**
 * How many jobs a list of "2,000" really has, from the counts beside its categories. A category that gives a job SEVERAL values counts it several times
 * (measured 2026-12-28 on slihrms: Skills adds up to 14,505, while job family, worker type and time type each add up to 2,403), so the largest sum is
 * not the size. In order: the two one-value fields when they agree; else the largest of the one-value fields (a blank value must not hide a job); else the
 * sum most categories agree on; else the largest sum that is not of places, `proved: false`. A sum below `floor` (what the list itself says) is a category some jobs lack.
 */
export function facetListSize(all, floor = 0) {
  const ok = all.filter(f => f.sum > 0 && f.sum >= SHARED_WHOLE_SHARE * floor);
  const strict = ok.filter(f => ONE_PER_JOB.test(f.param)).map(f => f.sum);
  if (strict.length > 1 && about(Math.min(...strict), Math.max(...strict))) return { n: Math.max(...strict), proved: true };
  const known = [...strict, ...ok.filter(f => NEARLY_ONE_PER_JOB.test(f.param)).map(f => f.sum)];
  if (known.length) return { n: Math.max(...known), proved: true };
  const votes = ok.map(f => ({ n: f.sum, v: ok.filter(g => about(f.sum, g.sum)).reduce((v, g) => v + (g.place ? 1 : 2), 0) })).sort((a, b) => b.v - a.v || b.n - a.n)[0];
  if (votes && votes.v >= 3) return { n: votes.n, proved: true };
  const jobs = ok.filter(f => !f.place); return { n: Math.max(0, ...(jobs.length ? jobs : ok).map(f => f.sum)), proved: false };
}
/**
 * The category that cuts a list of 2,000 or more into lists that can be read to the end. It must cover the whole list; one that adds up to the list's size
 * (each job once) goes before one that counts jobs several times, then one with no value over the ceiling, then anything before a place (one job can stand
 * under several places), then the fewest requests. `known`: the size when the list is itself a category's, whose count was already read. `size` is how many jobs the list has, `proved` whether the categories agree on it.
 */
export function splitFacet(facets, used = [], floor = 0, known = null) {
  const every = flattenFacets(facets).filter(f => !used.includes(f.param)).map(f => {
    const v = f.values.filter(x => x.id && x.count > 0);
    return { param: f.param, ids: v.map(x => x.id), counts: v.map(x => x.count), sum: v.reduce((n, x) => n + x.count, 0), max: Math.max(0, ...v.map(x => x.count)), pages: v.reduce((n, x) => n + Math.ceil(x.count / 20), 0), place: isLocationFacet(f.param, f.values) };
  });
  const { n, proved } = known ? { n: known, proved: true } : facetListSize(every, floor);   // a category with ONE value cannot cut the list, and still says how long it is
  const pool = every.filter(f => f.ids.length > 1 && f.sum >= SHARED_WHOLE_SHARE * n);
  const rest = pool.length ? pool : every.filter(f => f.ids.length > 1).sort((a, b) => b.sum - a.sum).slice(0, 1);   // none covers it: the one that covers most
  const best = rest.sort((a, b) => about(b.sum, n) - about(a.sum, n) || (a.max >= LIST_CEILING) - (b.max >= LIST_CEILING) || a.place - b.place || a.pages - b.pages || a.ids.length - b.ids.length || (a.param < b.param ? -1 : 1))[0];
  return best ? { ...best, size: n, proved } : null;
}

/**
 * Where a list too long for one run starts: another category each time, so that runs that never reach the end still cover all of it between them. `turn` is a
 * running number; steps of the golden ratio spread the starts evenly over the jobs without anything to remember.
 */
export function rotated({ ids, counts }, turn) {
  const goal = ((turn * 0.6180339887498949) % 1) * counts.reduce((a, b) => a + b, 0); let n = 0; let at = 0;
  while (at < ids.length - 1 && n + counts[at] <= goal) n += counts[at++];
  return ids.map((_, i) => (at + i) % ids.length);
}

/**
 * Workday (CXS list, 20 postings a request, 2,000 results at most). Page one is unscoped: it gives the total and the location facets. A small board (60 or fewer) is read whole.
 * A larger board is read through its in-box and US-remote location values only, so it takes a handful of requests instead of up to 100; that read is a WINDOW, flagged `partial`,
 * so the merge never closes the postings it did not list. Any failing page ends the board with ITS status (the shard counts it and writes nothing for the board).
 */
export async function readWorkdayBoard(token, c, fetchJson = liveFetchJson, pause = () => LIVE_DEPS.pause(), stored = null, opts = {}) {
  const full = opts.full === true;   // scope 'full' (owner yes 2026-12-20): the whole board through the CXS list, outside the box too, no location facet
  const pagePause = opts.pagePause ?? pause;   // the full read's own gap between pages of this one board (the shard passes the 8 s floor)
  const url = BOARD_URL.workday(token); const all = []; let total = 0;
  const page = async (appliedFacets, offset) => fetchJson(url, { method: 'POST', body: { appliedFacets, limit: 20, offset, searchText: '' } });
  const bad = r => r.robots === 'disallowed' || [404, 410, 422, 429].includes(r.status) || !r.data;
  // The sweep already stored this board's in-box location facet ids (data/universe/board-sweep.json): ask for the scoped list DIRECTLY, one POST per 20 postings and no
  // unscoped first page. A stale id (the tenant changed its facets) answers 400 or 422: counted, and the board falls back to the unscoped read below.
  if (!full && stored?.param && Array.isArray(stored.values) && stored.values.length) {
    const applied = { [stored.param]: stored.values.slice(0, 50) };
    let r = await page(applied, 0);
    if (r.status === 400 || r.status === 422) c.stored_facet_stale = (c.stored_facet_stale || 0) + 1;
    else {
      if (bad(r)) return r;
      const scopedTotal = Number(r.data.total ?? 0); let pg = r.data.jobPostings ?? []; all.push(...pg);
      for (let offset = 20; pg.length === 20 && all.length < scopedTotal && offset < 2000; offset += 20) {
        await pause(); r = await page(applied, offset); if (bad(r)) return r; pg = r.data.jobPostings ?? []; all.push(...pg);
      }
      c.stored_facet_reads = (c.stored_facet_reads || 0) + 1; c.windowed = (c.windowed || 0) + 1;
      return { status: 200, data: { jobPostings: all, total: scopedTotal, scoped_total: scopedTotal, partial: true } };
    }
  }
  const first = await page({}, 0); if (bad(first)) return first;
  total = Number(first.data.total ?? 0); all.push(...(first.data.jobPostings ?? []));
  let facetScope = null; let scopedTotal = total;
  if (full) c.full_reads = (c.full_reads || 0) + 1;
  if (full) {
    // Completeness is judged on UNIQUE postings, never on the number of rows received: offset paging shifts while a board changes, so a page can repeat a posting and skip another (red team 2026-12-21).
    const idOf = j => String(j.externalPath ?? (j.bulletFields ?? [])[0] ?? j.title ?? '');
    const seen = new Set(); const uniq = []; let dup = 0;
    const take = pg => { for (const j of pg) { const id = idOf(j); if (id && seen.has(id)) { dup++; continue; } if (id) seen.add(id); uniq.push(j); } };
    take(first.data.jobPostings ?? []); c.pages_requested = (c.pages_requested || 0) + 1;
    let failedAt = null; let stopped = false; let sliced = 0; let proved = true; let unsplit = 0; let tooLong = false;
    const late = () => { if (opts.deadlineAt && (opts.now ?? Date.now)() >= opts.deadlineAt) { stopped = true; c.full_budget_stops = (c.full_budget_stops || 0) + 1; } return stopped; };   // the shard's time budget ends mid-board: what was read is kept as a window
    // One list, or, when it has 2,000 jobs or more (the list shows no job past the 2,000th), one list per category: `applied` names the categories so far.
    const readList = async (applied, one, size = null) => {
      const n = Number(one.total ?? 0); const by = n >= LIST_CEILING ? splitFacet(one.facets, Object.keys(applied), n, size) : null;
      if (by) {
        c.split_lists = (c.split_lists || 0) + 1; if (!Object.keys(applied).length) { sliced = by.size; proved = by.proved; if (!proved) c.split_size_unproved = (c.split_size_unproved || 0) + 1; }
        // Page one of every category first, then their pages: a server that ignores the category is seen here, before it costs a run. It answers with
        // more jobs than the category has, or shows two categories the same jobs (a job has one category; it can have two places).
        // ONE odd category does not end the board (2026-12-29: Accenture, 67,177 jobs by its own counts, was left at 344 for one): the server ignores the
        // category only when the odd ones keep coming. Each is kept in the counters with its numbers.
        const top = !Object.keys(applied).length; const need = Math.ceil(by.size / 20);
        if (top && opts.pageLimit && need > opts.pageLimit) { tooLong = true; return; }   // no other board of this server would get a turn: read in the time left over
        const order = top && opts.rotate != null ? rotated(by, opts.rotate) : by.ids.map((_, i) => i);
        const slices = []; let before = null; let odd = 0; let asked = 0;
        for (const i of order) {
          const id = by.ids[i];
          if (late()) return; await pagePause();
          const next = { ...applied, [by.param]: [id] }; const r = await page(next, 0); c.pages_requested++;
          if (bad(r)) { failedAt = r; return; }
          const pg = r.data.jobPostings ?? []; const sig = pg.map(idOf).join('|');
          asked++; const more = Number(r.data.total ?? 0) > by.counts[i] * 1.1 + 20;
          if (more || (!by.place && sig && sig === before)) {
            odd++; c.split_odd = (c.split_odd || 0) + 1; if ((c.split_odd_samples ??= []).length < 8) c.split_odd_samples.push({ token, param: by.param, nth: asked, of: by.ids.length, count: by.counts[i], total: r.data.total ?? null, same_page: sig === before });
            if (odd >= Math.min(2, by.ids.length - 1) && odd > asked * 0.25) { c.split_not_held = (c.split_not_held || 0) + 1; if (top) stopped = true; else unsplit++; return; }
          }
          before = sig; take(pg); slices.push([next, r.data, by.counts[i]]);
        }
        for (const [next, d, count] of slices) { await readList(next, d, count); if (failedAt || stopped) return; }
        return;
      }
      if (n >= LIST_CEILING) unsplit++;
      let pg = one.jobPostings ?? []; const whole = Object.keys(applied).length === 0;
      for (let offset = 20; pg.length === 20 && (whole ? uniq.length : offset) < n && offset < LIST_CEILING; offset += 20) {
        if (late()) return;
        await pagePause(); const r = await page(applied, offset); c.pages_requested++;
        if (bad(r)) { failedAt = r; return; }
        pg = r.data.jobPostings ?? []; take(pg);
      }
    };
    await readList({}, first.data);
    if (tooLong) { c.shared_too_long = (c.shared_too_long || 0) + 1; return { status: 200, data: { jobPostings: uniq, total, declared_total: sliced, scoped_total: null, partial: true, too_long: true } }; }
    if (dup) c.full_duplicate_postings = (c.full_duplicate_postings || 0) + dup;
    if (unsplit) c.lists_past_ceiling_unread = (c.lists_past_ceiling_unread || 0) + unsplit;
    const totalKnown = Number.isFinite(total) && total > 0;
    // A read that saw a repeat is a window: it cannot prove it listed everything. So is any board of 2,000 or more: Workday writes "2000" for a board that
    // has more, and a read called complete CLOSES what it did not list (2026-12-27: 1,409 jobs closed at six employers that show exactly 2,000).
    const complete = !failedAt && !stopped && totalKnown && total < LIST_CEILING && uniq.length >= total && !dup;
    // what the board really holds: the size its categories give while jobs of it are still unread, else what was read. A size the categories do not agree on
    // is kept only while the read did not reach its end: read to the end, the jobs themselves are the count.
    const declared = total < LIST_CEILING ? total : Math.max(total, uniq.length, !failedAt && !stopped && !unsplit && (!proved || uniq.length >= SHARED_WHOLE_SHARE * sliced) ? 0 : sliced);
    if (!complete) c.windowed = (c.windowed || 0) + 1;
    if (total >= LIST_CEILING) c.capped = (c.capped || 0) + 1;
    if (failedAt) {   // the pages already read are kept as a window; a refusal is the board's own answer (the shard applies the 429 rules to deferred_cxs)
      c.full_failed_after_pages = (c.full_failed_after_pages || 0) + 1;
      return { status: 200, data: { jobPostings: uniq, total, declared_total: declared, scoped_total: null, partial: true, deferred_cxs: failedAt.status === 429 ? { retryAfter: failedAt.retryAfter ?? null, retryAfterSec: failedAt.retryAfterSec ?? null } : { status: failedAt.status ?? 0 } } };
    }
    return { status: 200, data: { jobPostings: uniq, total, declared_total: declared, scoped_total: null, partial: !complete } };
  }
  if (total > 60 && !full) {
    facetScope = scopedFacet(first.data.facets);
    all.length = 0;   // the unscoped first page is not part of a scoped read
    if (!facetScope) { c.scoped_none = (c.scoped_none || 0) + 1; return { status: 200, data: { jobPostings: [], total, declared_total: total, scoped_total: null, partial: true } }; }
  }
  if (!facetScope && ((first.data.jobPostings ?? []).length < 20 || all.length >= total)) return { status: 200, data: { jobPostings: all, total, declared_total: total, scoped_total: total, partial: false } };   // page one held the whole board: no second request
  const applied = facetScope ? { [facetScope.param]: facetScope.ids } : {};
  for (let offset = facetScope ? 0 : 20; offset < 2000; offset += 20) {
    if (offset > 0 || facetScope) await pause();
    const r = (facetScope || offset > 0) ? await page(applied, offset) : first;
    if (bad(r)) return r;
    if (facetScope && offset === 0) scopedTotal = Number(r.data.total ?? 0);
    const pg = r.data.jobPostings ?? []; all.push(...pg);
    const target = facetScope ? scopedTotal : total;
    if (pg.length < 20 || all.length >= target) break;
  }
  const partial = !!facetScope || total > all.length;
  if (partial) c.windowed = (c.windowed || 0) + 1;
  if (total > 2000 && !facetScope) c.capped = (c.capped || 0) + 1;
  return { status: 200, data: { jobPostings: all, total, declared_total: total, scoped_total: facetScope ? scopedTotal : null, partial } };
}

/**
 * Workday by surface. 'sitemap': the board's own siteMap.xml, then one JobPosting page per place-matching entry (full description, exact date); 'auto': the same, and when the
 * sitemap is only a window of the board (observed: some tenants publish 100 entries) the CXS list is read as well, through the stored facet ids, and the two lists are one board.
 */
export async function readWorkdayBoardAuto(token, c, stored, surface, deps = {}) {
  const fetchText = deps.fetchText ?? ((u, o) => gatedFetchText(u, o)); const pause = deps.pause ?? (() => new Promise(res => setTimeout(res, 1100 + Math.random() * 300)));
  // 'census' (Workday scope full): every sitemap entry is a posting (lib/market/workday-sitemap.mjs census mode); a sitemap that is only a window falls back exactly as 'auto' does
  const census = surface === 'census';
  // a board put back after its CXS half was refused brings its sitemap half (deps.sitemap): only the CXS half is asked again
  const sm = deps.sitemap ?? await readWorkdaySitemapBoard(token, c, census ? { census: true, known: deps.known ?? null, expected: deps.expected ?? { sweep: stored?.postings }, fetchText, pause, gate: deps.gate ?? null, ...(deps.maxPages != null ? { maxPages: deps.maxPages } : {}) } : { expected: stored?.postings || null, fetchText, pause, gate: deps.gate ?? null });
  if (!(surface === 'auto' || census) || sm.status !== 200 || sm.data?.sitemap_complete) return sm;
  if (census) c.census_window_fallbacks = (c.census_window_fallbacks || 0) + 1;
  const cxs = await readWorkdayBoard(token, c, deps.fetchJson ?? ((u, o) => liveFetchJson(u, { ...o, retryOn429: false })), deps.pauseJson ?? (() => new Promise(res => setTimeout(res, WORKDAY_REQUEST_GAP_MS + Math.random() * 400))), stored?.facet?.values?.length && stored.in_box > 0 ? stored.facet : null);
  if (cxs.status !== 200) return sm.data.jobPostings.length ? { status: 200, data: { ...sm.data, partial: true, deferred_cxs: cxs.status === 429 ? { retryAfter: cxs.retryAfter ?? null, retryAfterSec: cxs.retryAfterSec ?? null } : { status: cxs.status ?? 0 } } } : cxs;   // the pages already read are kept; a CXS refusal is the board's missing half and still reaches the shard's 429 rules
  c.auto_both = (c.auto_both || 0) + 1;
  // census: the list's postings first, so a posting both surfaces name keeps the list's title and place rather than the URL's (the later twin is a counted duplicate)
  // a sitemap entry whose address the list already returned is the same posting: dropped and counted, so a census entry carrying a stored key (`lake_id`)
  // never writes a second key beside the list's own (2026-12-23); addresses compare without case (Workday site names differ only in case between surfaces)
  if (census) {
    const norm = p => safeDecode(String(p ?? '')).toLowerCase();
    const listed = new Map((cxs.data.jobPostings ?? []).filter(j => j?.externalPath).map(j => [norm(j.externalPath), j]));
    const fromSitemap = sm.data.jobPostings.filter(j => { const twin = listed.get(norm(j?.externalPath)); if (!twin) return true; if (j.lake_id && !twin.lake_id) twin.lake_id = j.lake_id; return false; });
    c.census_twin_by_path = (c.census_twin_by_path || 0) + (sm.data.jobPostings.length - fromSitemap.length);
    return { status: 200, data: { jobPostings: [...(cxs.data.jobPostings ?? []), ...fromSitemap], total: cxs.data.total, partial: true, census: true, declared_total: sm.data.declared_total ?? null } };
  }
  return { status: 200, data: { jobPostings: [...sm.data.jobPostings, ...(cxs.data.jobPostings ?? [])], total: cxs.data.total, partial: true } };
}

/**
 * `deps` is the test seam (no network, no wall clock): `scheduler` (default the process-wide one scout uses), `now`, `sleep`, `fetchJson` and `fetchText`
 * (default the robots-gated reads of lib/net-client.mjs). Production passes nothing.
 */
export async function shard(argv, deps = {}) {
  const now = deps.now ?? (() => Date.now()); const sleep = deps.sleep ?? (ms => new Promise(res => setTimeout(res, ms)));
  const sched = deps.scheduler ?? politeness; const rawJson = deps.fetchJson ?? liveFetchJson; const rawText = deps.fetchText ?? gatedFetchText; const openStream = deps.openStream ?? openTextStream;
  const ats = opt(argv, 'ats'); const [si, sn] = (opt(argv, 'slice') ?? '0/1').split('/').map(Number);
  if (!ROW_PARSERS[ats] || !BOARD_URL[ats]) { console.error(`no row parser for "${ats}" (have: ${Object.keys(ROW_PARSERS).join(', ')})`); return 2; }
  const partPath = opt(argv, 'part'); const lakePath = opt(argv, 'lake') ?? DEFAULT_LAKE;
  const budget = Number(opt(argv, 'max-minutes') ?? 40) * 60000; const limit = Number(opt(argv, 'limit') ?? 0);
  // `--bodies keys.json` (B1): read only the boards that hold a posting still lacking a description, and keep the description of exactly those postings.
  const bodiesFile = opt(argv, 'bodies');
  const wantKeys = bodiesFile === 'auto' ? new Set(eligibleKeys(lakePath, ats)) : bodiesFile ? new Set(readJsonFileSync(bodiesFile, [])) : null;
  const wantBoards = wantKeys ? (() => { const m = new Map(); for (const k of wantKeys) { const b = k.split(':').slice(0, 2).join(':'); m.set(b, (m.get(b) || 0) + 1); } return m; })() : null;
  const scope = opt(argv, 'scope') ?? 'box';   // workday only: 'box' (the in-box and US-remote location values, the CLI default) or 'full' (every posting of every board through the CXS list, or the sitemap census with --surface census; the workflow's default)
  if (!['box', 'full'].includes(scope)) { console.error(`--scope must be box or full, got ${scope}`); return 2; }
  // workday only: 'cxs' (the JSON list), 'sitemap' (the board's own siteMap.xml and each page's JobPosting), 'auto', or 'census' with scope full (2026-12-22): every
  // entry of each board's siteMap.xml is a posting, one request per board, no 2,000 cap (the CXS list answered 429 to 59 of 119 requests from runner addresses, run 50907636706).
  // Workday scope full reads the whole CXS list, as on master, unless the census is asked for by name (--surface census): the census writes every
  // posting of every board and its merge volume on a full run is not yet measured, so it stays opt-in until its runner proof (review 2026-12-23,
  // ledger lake-integrity-workday-census-proof); the schedule passes --surface auto, which reads the CXS list for scope full.
  if (opt(argv, 'surface') === 'census' && !(scope === 'full' && ats === 'workday')) { console.error('--surface census is a Workday read with --scope full only'); return 2; }
  // 'shared' (2026-12-27): the census read on Workday's shared address, for the boards whose own address refuses (lib/market/workday-shared.mjs). One process
  // only, and only when no other read uses that address: feed.yml runs it as its last job, and nothing else may ask for it.
  const shared = opt(argv, 'surface') === 'shared';
  if (shared && !(scope === 'full' && ats === 'workday' && sn === 1)) { console.error('--surface shared is a Workday read with --scope full and one slice (0/1): two processes would share one address'); return 2; }
  const surface = shared ? 'census' : scope === 'full' && ats === 'workday' ? (opt(argv, 'surface') === 'census' ? 'census' : 'cxs') : (opt(argv, 'surface') ?? 'cxs');
  const censusPages = Number(opt(argv, 'census-pages') ?? 20);   // page reads per board in a census, at the 8 s floor per host; every capped candidate is still a census row
  for (const s of ['', '-wal', '-shm']) rmSync(partPath + s, { force: true });
  const lake = openLake(lakePath, { create: false, readonly: true });
  // Resume ordering: boards never harvested come first, so a run that was throttled part-way is finished by the next one (every shard computes the same order before slicing).
  const hasAttempts = lake.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'board_attempts'").get();
  const tried = new Map(hasAttempts ? lake.prepare('SELECT board, at FROM board_attempts WHERE board LIKE ?').all(`${ats}:%`).map(r => [r.board, r.at]) : []);
  // Workday: the sweep's own evidence says which boards hold in-box postings and which location facet ids reach them (one definition: workdayPlan).
  const sweep = ats === 'workday' ? workdayPlan(readJsonFileSync(dataPath('universe', 'board-sweep.json'), { results: {} }).results) : null;
  if (sweep) markBoardsInBox(sweep, lake);
  const triedAt = t => String(tried.get(`${ats}:${t}`) ?? '');
  let boards = boardsToAsk(lake, ats, { now: now(), attempts: shared ? 'workday-shared' : ats });
  if (ats === 'workday' && !shared) boards = boards.filter(b => !b.recheck);   // Workday's own addresses refuse most of a run: empty boards are asked by the shared read only
  if (wantBoards) boards = boards.filter(b => wantBoards.has(`${ats}:${b.token}`));
  const onlyBoard = opt(argv, 'board'); if (onlyBoard) { boards = boards.filter(b => b.token === onlyBoard); if (!boards.length) { console.error(`--board ${onlyBoard} is not a read Workday board in the lake (the token format is tenant|wdN|site)`); lake.close(); return 2; } }   // a staged proof reads exactly one named board
  const universe = boards.length;
  // only the census reads least recently tried first; the CXS list keeps master's order, in-box boards first (re-review 2026-12-23)
  if (shared) {
    const openBy = new Map(lake.prepare("SELECT board, COUNT(*) n FROM postings WHERE board LIKE 'workday:%' AND closed_at IS NULL GROUP BY board").all().map(x => [x.board.slice('workday:'.length), Number(x.n)]));
    // its attempts are remembered under their own name: a refusal by the employer's own address says nothing about this one
    const at = new Map(hasAttempts ? lake.prepare("SELECT board, at FROM board_attempts WHERE board LIKE 'workday-shared:%'").all().map(x => [x.board.slice('workday-shared:'.length), x.at]) : []);
    // three dates beside the attempts, under their own names: when a board's site list was last found cut short, when its pages were last read to the end, and when they were last read at all
    const dates = like => new Map(hasAttempts ? lake.prepare('SELECT board, at FROM board_attempts WHERE board LIKE ?').all(`${like}:%`).map(x => [x.board.slice(like.length + 1), x.at]) : []);
    const shortAt = dates('workday-short'); const wholeAt = dates('workday-whole'); const pagedAt = dates('workday-paged'); const wholeOf = b => wholeAt.get(b.token) ?? (b.last_read_state === 'complete' ? b.last_read_at : null) ?? '';   // a board stored as complete was read to its end then
    const pagesAt = new Map(boards.map(b => [b.token, [wholeOf(b), pagedAt.get(b.token) ?? ''].sort()[1]]));
    boards = orderSharedBoards(boards, { sizeOf: t => Number(sweep.get(t)?.postings) || 0, openOf: t => openBy.get(t) ?? 0, triedAt: t => String(at.get(t) ?? ''), pagesAt: t => pagesAt.get(t), now: now(), maxPages: Math.floor(budget / WORKDAY_FULL_PAGE_GAP_MS * 0.8) });
    boards = boards.map(b => ({ ...b, short: isCut({ ...b, short: now() - Date.parse(shortAt.get(b.token) ?? '') < SHORT_LIST_DAYS * 864e5 }, now()), whole_at: wholeOf(b) }));
  } else if (sweep) { boards = orderWorkdayBoards(boards, sweep, triedAt, onlyBoard ? 'all' : (opt(argv, 'pass') ?? 'all'), surface === 'census' ? 'full' : 'box'); /* a named board is read whatever the pass says */ } else boards = boards.sort((a, b) => triedAt(a.token).localeCompare(triedAt(b.token)) || (a.token < b.token ? -1 : 1));
  if (wantBoards) boards = boards.sort((a, b) => (wantBoards.get(`${ats}:${b.token}`) || 0) - (wantBoards.get(`${ats}:${a.token}`) || 0) || (a.token < b.token ? -1 : 1));
  if (ats === 'oracle') boards = biggestOracleFirst(lake, boards); if (ats === 'avature') boards = smallestFirst(lake, ats, boards);
  boards = boards.filter((b, i) => i % sn === si);
  if (ats !== 'workday') boards = interleaveRechecks(boards);   // after the slicing: before it, one slice of four would get every read board
  if (ats === 'pageup') boards = listsFirst(boards);
  if (limit) boards = boards.slice(0, limit);
  // Stored cooldowns by family key (a legacy `<ats>:address` key from before WP2 is ignored: it named no cluster and would stop all of them).
  const cooldowns = new Map();
  if (lake.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'host_cooldowns'").get()) for (const r of lake.prepare('SELECT key, until, said FROM host_cooldowns').all()) if (!r.key.endsWith(':address')) cooldowns.set(r.key, r);
  const probed = new Set();
  // How many open jobs the lake holds per city of a SmartRecruiters board, for the cities too long for one read: the next read goes on where the last stopped.
  const srHeld = new Map();
  if (ats === 'smartrecruiters') for (const r of lake.prepare("SELECT board, location_raw l, COUNT(*) n FROM postings WHERE board LIKE 'smartrecruiters:%' AND closed_at IS NULL AND location_raw IS NOT NULL GROUP BY board, location_raw HAVING n >= ?").all(SR_CITY_PAGE_ROWS * 10)) {
    const t = r.board.slice('smartrecruiters:'.length); if (!srHeld.has(t)) srHeld.set(t, new Map()); srHeld.get(t).set(r.l, Number(r.n));
  }
  const towns = ['eightfold', 'findly', 'pageup', 'attrax', 'avature', 'happydance'].includes(ats) ? placeNames(lake) : null;   // the words that end an address are told from its title by the towns the lake holds
  // A Workable job the published file already holds is not written a second time under its employer's own board.
  // A softgarden or Homerun job has one number at every address its employer has: the board that holds it keeps it.
  const claims = ONE_NUMBER.has(ats) ? new Map(lake.prepare('SELECT key FROM postings WHERE board LIKE ? AND closed_at IS NULL').all(`${ats}:%`).map(r => { const [, t, id] = r.key.split(':'); return [id, t]; })) : null;
  const inFile = ats === 'workable' ? workableHeldByFile(lake) : null;
  lake.close();
  // The census looks up, per board just before its read, the keys the lake already holds open there (read-only handle, closed when the shard ends), so a
  // posting keeps its key and no whole-lake map is held in memory: path '/job/{place}/{tail}' of the stored url -> the id after the board prefix.
  // Every Workday read (not only the census) keeps the stored key of a posting at the same address (2026-12-23 review: the CXS list re-keyed 'JR - 118').
  const censusLake = ['workday', 'smartrecruiters', 'phenom', 'paradox', 'avature', 'eightfold', 'successfactors', 'happydance', 'nas', 'taleo', 'adp', 'oracle', ...SITE_MAP_SYSTEMS].includes(ats) && existsSync(lakePath) ? openLake(lakePath, { create: false, readonly: true }) : null;
  const knownCounted = new Set(); let phenomBoards = null;
  const knownFor = token => (censusLake ? censusKnown(censusLake, `workday:${token}`) : { known: new Map(), open: 0, paths: 0, badge: 0 });
  const part = openLake(partPath);
  part.exec('CREATE TABLE IF NOT EXISTS board_attempts (board TEXT PRIMARY KEY, at TEXT)');
  part.exec('CREATE TABLE IF NOT EXISTS host_cooldowns (key TEXT PRIMARY KEY, until TEXT, said TEXT)');
  part.exec('CREATE TABLE IF NOT EXISTS board_robots (board TEXT PRIMARY KEY, verdict TEXT)');
  const noteRobots = part.prepare('INSERT OR REPLACE INTO board_robots (board, verdict) VALUES (?, ?)');
  part.exec('CREATE TABLE IF NOT EXISTS count_reads (board TEXT PRIMARY KEY, total INTEGER, at TEXT)');
  const noteCount = part.prepare('INSERT OR REPLACE INTO count_reads (board, total, at) VALUES (?, ?, ?)');
  const noteAttempt = part.prepare('INSERT OR REPLACE INTO board_attempts (board, at) VALUES (?, ?)');
  const run = { id: opt(argv, 'run') ?? `h-${Date.now()}`, at: new Date().toISOString() };
  const c = { ats, slice: `${si}/${sn}`, tried: 0, read: 0, empty: 0, not_found: 0, refused_robots: 0, rate_limited: 0, errors: 0, rows_in: 0, rows_written: 0, dropped: {}, hosts: {}, not_reached: 0, run: run.id, sweep_universe: universe, sweep_in_box_boards: sweep ? boards.filter(b => sweep.get(b.token)?.in_box > 0).length : null, retry_after_max: 0, s429_without_retry_after: 0, skipped_for_cooldown: 0, boards_walled: 0, requeued_429: 0, retried_429_answered: 0, retry_attempts: 0, requeue_not_asked: 0 };
  if (towns) c.town_names = towns.size;
  if (shared) c.whole_reads_due = boards.filter(b => b.due).length;
  c.rechecks_planned = boards.filter(b => b.recheck).length; c.rechecks_asked = 0; c.rechecks_found = 0;
  c.planned = boards.length;   // the slice this shard owns: tried (each board once) + skipped_for_cooldown + boards_walled + not_reached must add up to it (counters on both sides)
  const t0 = now(); let halted = null; const deadlineAt = t0 + budget;
  // WORKDAY RUNS IN PACED LANES, through the one politeness scheduler scout uses (lib/politeness.mjs, docs/36 section 5.1). Run 50907636706: 40-minute
  // Workday shards stopped after 134 s having read 16 boards each, 59 of 119 requests refused, because the shard kept its own rule (three refusals stop the
  // cluster). Now every request of an address-throttled system waits for its cluster's lane (`pace`), every answer is told to the scheduler (`note`): a refusal
  // widens the gap and cools the lane, answers narrow it, a tenant that only refuses is walled alone, and a lane stops only at the scheduler's own limit or the
  // deadline. Other systems keep their per-board pace (BOARD_PACE_MS) and their host rules below: the scheduler models a refusal by caller ADDRESS and cluster,
  // which is Workday's, and scout itself sends only Workday through it.
  const paced = ADDRESS_THROTTLED.has(ats);
  if (paced) sched.setDeadline(deadlineAt);
  const laneOf = (url, token) => (shared ? sharedLane(token) : url);
  const familyFor = token => (shared ? politenessFamily(sharedLane(token)) : cooldownKey(ats, token));
  const hostFor = token => { const k = hostKey(ats, token); return c.hosts[k] ??= { requests: 0, s2xx: 0, s4xx: 0, s5xx: 0, s429: 0, sent: 0, statuses: {} }; };
  const laneSent = {};
  // Every answer is counted by its exact status (instrument first): `statuses` is a histogram of the requests SENT (a board may send several), beside the per-board
  // s2xx/s4xx fields; status 0 is no answer (timeout, connection error). Three failing answers per shard keep their headers and their first words.
  const tally = (token, url, r) => {
    const h = hostFor(token); const code = String(r.status ?? 0); h.sent++; h.statuses[code] = (h.statuses[code] || 0) + 1;
    if ((!r.status || r.status >= 400) && (c.fail_samples ??= []).length < 3) c.fail_samples.push(failSample(token, url, r));
  };
  // The fetchers one board reads through. `bs` records whether the scheduler kept a request back, so a board whose every request was kept back is counted as
  // not asked (walled, cooling or out of time) and never as tried.
  const politeFetch = (raw, surface, token, bs) => async (url, o) => {
    const lane = laneOf(url, token); const DOWN = { status: 503, data: null, error: 'the server was down for maintenance until this run ended' };
    const site = hostOf(url); if (bs.checked?.get(site) >= BOT_CHECKS) { c.bot_check_not_asked = (c.bot_check_not_asked || 0) + 1; return BOT_CHECK; }
    if (paced) {
      if (c.server_down?.[politenessFamily(lane)]?.to_the_end) { bs.down = true; return DOWN; }   // no time left to wait for it: its other boards are not sent there
      const adm = await sched.pace(lane, surface);
      if (!adm.ok) { bs.skips.push(adm.why); return { status: 0, skipped: adm.why, error: `skipped: ${adm.family} ${surface} lane said ${adm.why}; not asked` }; }
    }
    bs.admitted++;
    let r = await raw(url, o);
    // The whole server is down for maintenance: the same request waits and is asked again, so the boards of that server keep their place. 2027-01-02, run 53204900785: wd1, wd3 and wd5 were down for
    // 70 minutes of a Saturday, each board was asked once into the maintenance page, and 1,192 lost their turn with nothing read.
    if (paced && serverDown(r)) {
      const k = politenessFamily(lane); const d = ((c.server_down ??= {})[k] ??= { from: new Date(now()).toISOString(), asks: 0 });
      while (serverDown(r)) {
        d.asks++; d.until = new Date(now()).toISOString(); bs.down = true;
        if (now() + DOWN_WAIT_MS + 60000 > deadlineAt) { d.to_the_end = true; return DOWN; }
        await sleep(DOWN_WAIT_MS); const again = await sched.pace(lane, surface); if (!again.ok) { bs.skips.push(again.why); return { status: 0, skipped: again.why, error: `skipped: ${again.why} after maintenance` }; }
        r = await raw(url, o);
      }
      bs.down = false; d.back = new Date(now()).toISOString();
    }
    if (r.robots === 'disallowed') return r;
    if (r.status >= 200 && r.status < 500 && r.status !== 429 && r.status !== 403) bs.answered = true;
    tally(token, url, r);
    // HTTP 202 with no list is a check that a person is there: a refusal. Two in a row end the asking on that site for this board, whatever the reader does (2027-01-02: Travel + Leisure was asked 746 pages into it).
    const checks = r.status === 202 ? ((bs.checked ??= new Map()).get(site) ?? 0) + 1 : 0; if (checks || bs.checked?.has(site)) bs.checked.set(site, checks);
    if (checks >= BOT_CHECKS) { (c.bot_check_sites ??= []).push(site); return { ...r, ...BOT_CHECK }; }
    if (r.status === 200 && !bs.answer) bs.answer = failSample(token, url, r);   // the board's first 200, kept in case it parses to no rows (parsed_empty_samples)
    if (paced) {
      const lk = `${politenessFamily(lane)}|${surface}`; laneSent[lk] = (laneSent[lk] || 0) + 1;
      sched.note(lane, surface, r.status ?? 0, r.retryAfterSec ?? null, r.refusal ?? r.fail_evidence ?? null);
      if (r.status === 429) bs.refusedAt = { url: lane, surface };
    }
    return r;
  };
  // A paced request is sent once: a retry inside the call would not wait for the lane.
  const boardJson = paced ? ((u, o) => rawJson(u, { ...o, retryOn429: false, retries: 0 })) : rawJson;
  const wdPause = () => sleep(WORKDAY_REQUEST_GAP_MS + Math.random() * 400);
  /** Eightfold's jobs the lake holds for the employer on another board (Citi and HP run Workday behind it) are not written a second time. */
  const withoutCopies = (token, r) => {
    if (!r.data || !censusLake) return r; const copy = copiesElsewhere(censusLake, `eightfold:${token}`); const jobs = r.data.jobs.filter(j => !(j.place && copy([eightfoldName(token)], j.title, [j.place])));
    c.held_under_another_name = (c.held_under_another_name || 0) + r.data.jobs.length - jobs.length; return { ...r, data: { ...r.data, jobs, declared_total: jobs.length } };
  };
  const urlFor = t => (ats === 'greenhouse' && wantKeys ? `${BOARD_URL.greenhouse(t)}?content=true` : BOARD_URL[ats](t));
  const pageUpTurn = vendorTurns(c, { now, sleep, deadlineAt });   // one guard stands before every PageUp list page
  const srWhole = { seen: 0, off: false };
  const srEndRule = { seen: 0, off: false };   // one per shard: what one board teaches about the site's page size holds for the next
  const srCityBudget = Math.max(SR_CITY_MAX_PAGES, Math.floor(budget / SR_CITY_GAP_MS / 2));   // one board may take half of the shard's requests, never less than before
  const sharedPageLimit = Math.floor(budget / WORKDAY_FULL_PAGE_GAP_MS * 0.4);   // one employer may take this share of a server's requests before the others had their turn
  const srCityFloor = hostFloor(SR_CITY_GAP_MS, { now, sleep });   // one floor per shard: every board's groups AND city requests to the careers host queue on it
  const withoutFileJobs = r => { if (!inFile?.size || !Array.isArray(r?.data?.results)) return r; const kept = r.data.results.filter(j => !inFile.has(String(j?.shortcode || j?.id))); c.workable_in_file = (c.workable_in_file || 0) + r.data.results.length - kept.length; return { ...r, data: { ...r.data, results: kept } }; };
  const readBoard = async (b, bs, held) => {
    const fj = politeFetch(boardJson, 'search', b.token, bs); const ft = politeFetch(rawText, paced ? 'page' : 'search', b.token, bs);
    const facet = sweep?.get(b.token)?.facet?.values?.length && sweep.get(b.token).in_box > 0 ? sweep.get(b.token).facet : null;
    // Workday scope full: the sitemap census (every entry a posting, lib/market/workday-sitemap.mjs); its page reads go through the same paced lane, which keeps
    // the 8 s floor, so the census adds no pause of its own when paced
    if (ats === 'workday') {
      const kn = knownFor(b.token);
      if (!knownCounted.has(b.token)) { knownCounted.add(b.token); c.workday_known_paths = (c.workday_known_paths || 0) + kn.paths; c.workday_badge_keys_not_carried = (c.workday_badge_keys_not_carried || 0) + kn.badge; }   // once per board, not per ask
      const keep = r => (r?.status === 200 ? { ...r, data: keepLakeIds(r.data, kn.known, c) } : r);
      if (shared) {
        const keptAnswer = keptSays(b.robots, now());
        if (!b.second) { c.census_boards = (c.census_boards || 0) + 1; c.census_known_paths = (c.census_known_paths || 0) + kn.paths; c.census_lake_open = (c.census_lake_open || 0) + kn.open; b.held_open = kn.open; }
        return keep(await readWorkdaySharedBoard(b.token, c, { fetchText: ft, fetchJson: fj, known: kn.known, expected: { sweep: sweep.get(b.token)?.postings, lake: kn.open, declared: b.declared }, list: b.list === true, short: b.short === true, onShort: () => noteAttempt.run(`workday-short:${b.token}`, new Date(now()).toISOString()), says: keptAnswer, places: !b.second, sizeOf: f => { const x = facetListSize(flattenFacets(f).map(y => ({ param: y.param, sum: y.values.reduce((n, v) => n + (v.count ?? 0), 0), place: isLocationFacet(y.param, y.values) })), LIST_CEILING); return x.proved ? x.n : null; },
          onSays: v => { b.robots = `${v} ${new Date(now()).toISOString().slice(0, 10)}`; noteRobots.run(`${ats}:${b.token}`, b.robots); },
          readList: viaShared => readWorkdayBoard(b.token, c, viaShared, async () => {}, null, { full: true, deadlineAt: b.until ?? deadlineAt, now, pagePause: async () => {}, ...(b.second ? { rotate: b.turn } : { pageLimit: sharedPageLimit }) }) }));   // the lane itself spaces the pages
      }
      if (surface !== 'census') return keep(await (surface !== 'cxs' ? readWorkdayBoardAuto(b.token, c, sweep.get(b.token), surface, { fetchText: ft, fetchJson: fj, pauseJson: wdPause, gate: checkRobots, ...(held ? { sitemap: held } : {}) })
        : readWorkdayBoard(b.token, c, fj, wdPause, facet, { full: scope === 'full', deadlineAt, now, pagePause: () => sleep(WORKDAY_FULL_PAGE_GAP_MS) })));
      const census = kn;
      c.census_boards = (c.census_boards || 0) + 1; c.census_known_paths = (c.census_known_paths || 0) + census.paths; c.census_lake_open = (c.census_lake_open || 0) + census.open;
      return keep(await readWorkdayBoardAuto(b.token, c, sweep.get(b.token), 'census', { gate: checkRobots, known: census.known, expected: { sweep: sweep.get(b.token)?.postings, lake: census.open, declared: b.declared }, maxPages: censusPages,
        pause: paced ? (() => Promise.resolve()) : (() => sleep(WORKDAY_FULL_PAGE_GAP_MS)), fetchText: ft, fetchJson: fj, pauseJson: wdPause, ...(held ? { sitemap: held } : {}) }));
    }
    if (ats === 'phenom') {   // the jobs behind Workday and the like are filed under that board here; `take` writes the rest
      const r = await readPhenomBoard(urlFor(b.token), b.token, c, fj, { pause: () => sleep(BOARD_PACE_MS.phenom), late: () => now() > deadlineAt }); if (!r.data) return r;
      const was = c.rows_written; const data = filePhenomJobs(censusLake, part, r.data, { host: b.token, run, c, knownFor, own: (phenomBoards ??= ownBoards(censusLake, knownFor)) }); return { ...r, data: { ...data, filed: c.rows_written - was } };
    }
    if (ats === 'paradox' || ats === 'avature') {   // the employer's own site, filed the same way: under the board behind it, or under the site
      const own = (phenomBoards ??= ownBoards(censusLake, knownFor)); const o = { pause: () => sleep(BOARD_PACE_MS[ats]), late: () => now() > deadlineAt };
      const r = ats === 'paradox' ? await readParadoxBoard(urlFor(b.token), b.token, c, ft, { ...o, held: placedJobs(censusLake, `paradox:${b.token}`), behind: u => Boolean(own.at(u)) }) : await readAvatureBoard(urlFor(b.token), b.token, c, ft, { ...o, towns, held: placedJobs(censusLake, `avature:${b.token}`), pages: 100 });
      if (!r.data) return r; const was = c.rows_written; const data = filePhenomJobs(censusLake, part, r.data, { host: b.token, run, c, knownFor, own, ats }); return { ...r, data: { ...data, filed: c.rows_written - was } };
    }
    if (ats === 'successfactors' || ats === 'happydance' || ats === 'nas' || ats === 'taleo' || SITE_MAP_SYSTEMS.includes(ats)) {
      const r = ats === 'taleo' ? await readTaleoBoard(b.token, c, ft, fj, { known: taleoSections(censusLake, b.token), pause: () => sleep(BOARD_PACE_MS.taleo), late: () => now() > deadlineAt }) : ats === 'nas' ? await readNasBoard(urlFor(b.token), b.token, c, ft, { held: placedJobs(censusLake, `nas:${b.token}`), pause: () => sleep(BOARD_PACE_MS.nas), late: () => now() > deadlineAt }) : ats === 'happydance' ? await readHappydanceBoard(urlFor(b.token), b.token, c, ft, { held: placedJobs(censusLake, `happydance:${b.token}`), titled: titledJobs(censusLake, `happydance:${b.token}`), seed: board => readByAddress(censusLake, board), elsewhere: board => numbersOn(censusLake, board), towns, pages: Math.max(50, Math.floor(budget / 3500 * LANES.happydance / Math.max(1, boards.length))),
        pause: () => sleep(NAMED_JOBS[b.token]?.pace ?? BOARD_PACE_MS.happydance), late: () => now() > deadlineAt, wants: id => Boolean(wantKeys?.has(`${ats}:${b.token}:${id}`)) }) : SITE_MAP_SYSTEMS.includes(ats) ? (ats === 'findly' ? await readSymphonyBoard(b.token, c, ft, { pause: () => sleep(2500), late: () => now() > deadlineAt }) : ats === 'pageup' ? await readPageUpBoard(b.token, c, ft, towns, { mapUrl: urlFor(b.token), pause: () => sleep(BOARD_PACE_MS.pageup), turn: () => pageUpTurn(), late: () => now() > deadlineAt }) : null) ?? await readSiteMapBoard(ats, urlFor(b.token), c, ft, towns, { pause: () => sleep(BOARD_PACE_MS[ats]), late: () => now() > deadlineAt, pages: listPagesFor(deadlineAt - now()) }) : await readSuccessFactorsFile(urlFor(b.token), c, politeFetch(openStream, 'search', b.token, bs), { wants: id => Boolean(wantKeys?.has(`${ats}:${b.token}:${id}`)) }); if (!r.data || !censusLake) return r;
      const held = (ats === 'happydance' || ats === 'taleo') && censusLake ? numbersElsewhere(censusLake, `${ats}:${b.token}`, r.data.jobs) : censusLake ? numbersElsewhere(censusLake, `${ats}:${b.token}`, r.data.jobs, { system: ats }) : new Set();   // the first two carry the hiring system's own job number; on the others the number is the site's, so only another address of the same system can share it
      const copy = copiesElsewhere(censusLake, `${ats}:${b.token}`); const jobs = r.data.jobs.filter(j => !held.has(j.id) && !copy([j.employer_id, j.name, ...(j.also ?? [])], j.title, j.places, j.said)); c.held_under_another_name = (c.held_under_another_name || 0) + r.data.jobs.length - jobs.length;
      return { ...r, data: { ...r.data, jobs, declared_total: r.data.partial ? Math.max(jobs.length, (r.data.declared_total ?? 0) - (r.data.jobs.length - jobs.length)) : jobs.length + (r.data.pages_owed ?? 0) } };
    }
    if (ONE_NUMBER.has(ats)) { const r = ats === 'careerplug' ? await readCareerPlugBoard(urlFor(b.token), b.token, c, ft, { pause: () => sleep(BOARD_PACE_MS.careerplug), late: () => now() > deadlineAt }) : await readOpenBoard(ats, urlFor(b.token), b.token, c, ft, { wants: id => Boolean(wantKeys?.has(`${ats}:${b.token}:${id}`)) }); if (!r.data) return r;
      const jobs = unclaimed(claims, b.token, r.data.jobs); c.held_under_another_name = (c.held_under_another_name || 0) + r.data.jobs.length - jobs.length; return { ...r, data: { ...r.data, jobs, declared_total: jobs.length } }; }
    if (ats === 'applitrack') return readApplitrackBoard(b.token, c, ft, { town: lakeTown(censusLake, `applitrack:${b.token}`), districts: lakeDistricts(censusLake, now()), pause: () => sleep(BOARD_PACE_MS.applitrack), late: () => now() > deadlineAt, wants: id => Boolean(wantKeys?.has(`${ats}:${b.token}:${id}`)) });
    return OPEN_BOARD_SYSTEMS.includes(ats) ? readOpenBoard(ats, urlFor(b.token), b.token, c, ft, { pause: () => sleep(BOARD_PACE_MS[ats]), late: () => now() > deadlineAt, wants: id => Boolean(wantKeys?.has(`${ats}:${b.token}:${id}`)) }) : ats === 'adp' ? readAdpBoard(urlFor(b.token), b.token, c, fj, { pause: () => sleep(BOARD_PACE_MS.adp), late: () => now() > deadlineAt, named: lakeName(censusLake, `adp:${b.token}`) }) : ats === 'workablefile' ? readWorkableFile(urlFor(b.token), c, politeFetch(openStream, 'search', b.token, bs), { wants: id => Boolean(wantKeys?.has(`${WORKABLE_FILE_BOARD}:${id}`)) }) : ats === 'oracle' ? readOracleBoard(b.token, c, fj, { deadlineAt, now, pause: () => sleep(BOARD_PACE_MS.oracle), named: lakeName(censusLake, `oracle:${b.token}`) }) : ats === 'eightfold' ? withoutCopies(b.token, await readEightfoldBoard(urlFor(b.token), c, ft, towns)) : ats === 'smartrecruiters' ? readSmartRecruitersBoard(b.token, c, ft, srCityFloor, { cityPause: srCityFloor, deadlineAt, now, cityGapMs: SR_CITY_GAP_MS, endRule: srEndRule, whole: srWhole, heldJobs: () => srHeldJobs(censusLake, b.token), maxGroupPages: SR_HARVEST_GROUP_PAGES, cityPages: srCityBudget, heldIn: srHeld.get(b.token) ?? null, wait: sleep }) : ats === 'workable' ? withoutFileJobs(await readWorkableBoard(b.token, c, fj)) : ats === 'icims' ? readIcimsBoard(b.token, c, ft) : ats === 'jobvite' ? readJobviteBoard(b.token, c, ft)
      : fj(urlFor(b.token));
  };
  // A board answered 429 goes to the END of its queue ONCE, so it is asked again after its lane has cooled; not when the server asked for longer than the run
  // may wait (its cooldown is stored), when the time left cannot cover a cooled lane, when its tenant is walled or its lane stopped, or when the shard halted.
  const cooling = fk => { const cd = cooldowns.get(fk); return Boolean(cd && Date.parse(cd.until) > now()); };   // a stored Retry-After (this run's or an earlier one's) still holds
  const requeueDecline = (bs, r, fk) => {
    if (halted) return 'halted';
    if (r.retryAfterSec != null && r.retryAfterSec > RETRY_AFTER_STOP_SEC) return 'retry_after';
    if (cooling(fk)) return 'cooldown';
    if (now() + (paced ? COOL_AFTER_REFUSAL_MS : 0) + 1000 > deadlineAt) return 'deadline';
    if (paced && bs.refusedAt) { const p = sched.peek(bs.refusedAt.url, bs.refusedAt.surface); if (!p.ok) return p.why; }
    return null;
  };
  const requeue = (q, item, bs, r, held = null) => {
    const why = requeueDecline(bs, r, familyFor(item.b.token));
    if (why) { (c.requeue_declined ??= {})[why] = (c.requeue_declined[why] || 0) + 1; return false; }
    q.items.push({ b: item.b, retry: true, ...(held ? { held } : {}) }); c.requeued_429++; return true;
  };
  // A board whose connection DROPPED goes to the end of its queue once (2026-12-29: a career site's own file runs to tens of megabytes, and a board lost this way waited for the next
  // day). Not a refusal, so no wait is owed beyond the queue; not when its turn comes and 25 boards or more were asked and none answered (iCIMS, offline for everybody); a paced lane keeps its own rules.
  // A board that answers "no job at all" while the lake holds open ones there is asked once more, a minute later or more (2026-12-31, run 52963346460: UC San Diego's site said 0 and listed 274
  // hours later, City Rise Safety 0 and 26). Still empty: the merge holds it for a second run, as before.
  let holdings = null;
  const heldOpen = token => { if (!existsSync(lakePath)) return 0; holdings ??= openLake(lakePath, { create: false, readonly: true }); return Number(holdings.prepare('SELECT COUNT(*) n FROM postings WHERE board = ? AND closed_at IS NULL').get(`${ats}:${token}`).n); };
  const saysNone = (token, data) => !data.filed && data.partial !== true && ROW_PARSERS[ats](data, { token })?.length === 0;
  const doubtEmpty = (q, item, r) => {
    if (item.retry || item.again || paced || shared || halted || now() + EMPTY_AGAIN_MS > deadlineAt || !saysNone(item.b.token, r.data) || !heldOpen(item.b.token)) return false;
    q.items.push({ b: item.b, again: true, empty: true, first: r, notBefore: now() + EMPTY_AGAIN_MS }); c.empty_asked_again = (c.empty_asked_again || 0) + 1; return true;
  };
  const lose = item => { if (item.first) take(item.b, item.first); else c.errors++; };   // the second ask gave nothing
  const askAgain = (q, item, r, first = null) => {   // first = what came before the connection dropped: written if the second ask gives nothing
    if (item.retry || item.again || paced || shared || halted || r.status || !(DROPPED.test(String(r.error ?? '')) || SILENT.test(String(r.error ?? ''))) || now() > deadlineAt) return false;
    q.items.push({ b: item.b, again: true, ...(first ? { first } : {}) }); return true;
  };
  const storeCooldown = (fk, sec, said) => { const until = new Date(now() + Math.min(sec, COOLDOWN_CAP_SEC) * 1000).toISOString(); part.prepare('INSERT OR REPLACE INTO host_cooldowns (key, until, said) VALUES (?, ?, ?)').run(fk, until, String(said)); cooldowns.set(fk, { until, said: String(said) }); (c.cooldowns_stored ??= []).push(fk); };
  // Write what a board answered (the harvest step, unchanged in what it counts).
  // ANSWERED AND NOT READ: a page that came and that no reader here understands. Until 2027-01-01 it was one more "error" beside dead addresses, so 1,864 jobs of Encompass Health stayed unread for two days and no list named the employer.
  const unreadAnswer = (b, r, bs) => { if (r?.status !== 200) return; c.answered_unread = (c.answered_unread || 0) + 1; if ((c.answered_unread_samples ??= []).length < 60) { const a = bs?.answer ?? {}; c.answered_unread_samples.push({ token: b.token, url: a.final_url ?? a.url ?? null, error: String(r.error ?? 'a shape no parser knows').slice(0, 120), head: String(a.head ?? '').slice(0, 120) }); } };
  const take = (b, r, bs = null) => {
    const h = hostFor(b.token); h.s2xx++; c.consec429 = 0;
    const out = harvestBoard(part, { ats, token: b.token, payload: r.data, run, partial: r.data && r.data.partial === true, wantBodies: surface !== 'cxs' && ats === 'workday' ? { has: () => true } : wantKeys });
    if (out.raw) { if (out.raw.stored) { c.raw_stored = (c.raw_stored || 0) + 1; c.raw_bytes = (c.raw_bytes || 0) + out.raw.bytes; c.raw_gz_bytes = (c.raw_gz_bytes || 0) + out.raw.gz_bytes; } else if (out.raw.reason === 'error') c.raw_failed = (c.raw_failed || 0) + 1; else c.raw_skipped_too_big = (c.raw_skipped_too_big || 0) + 1; }
    if (out.bodies) { c.bodies_written = (c.bodies_written || 0) + out.bodies.written; c.bodies_wanted_without_text = (c.bodies_wanted_without_text || 0) + out.bodies.wanted_without_text; }
    if (out.census_written) c.census_rows_written = (c.census_rows_written || 0) + out.census_written;   // the write side of census_rows (a census twin of a list posting is a counted duplicate)
    // A 200 that parsed to ZERO rows (an empty list, or a shape no parser knows) keeps the answer itself, three per host key, so a system that reads nothing names why.
    if ((out.status === 'shape_unknown' || (out.status === 'read' && !out.in)) && bs?.answer) { const k = hostKey(ats, b.token); const l = ((c.parsed_empty_samples ??= {})[k] ??= []); if (l.length < 3) l.push({ ...bs.answer, parse: out.status === 'read' ? 'empty' : 'shape_unknown' }); }
    if (out.status !== 'read') { c.errors++; unreadAnswer(b, r, bs); return; }
    if (shared && out.state === 'complete') noteAttempt.run(`workday-whole:${b.token}`, new Date(now()).toISOString());
    // read to its end or as good as (the list may move meanwhile): its next whole read falls due WHOLE_DAYS later. One that fell short is tried again in a day and a half, else a board
    // that never gets through its pages would stand first in every run
    if (shared && (r.data.by_places ? r.data.places_exact : b.list || b.second) && r.data.jobPostings?.length) { const got = r.data.jobPostings.length >= 0.9 * Number(r.data.declared_total); if (got) c.whole_reads_done = (c.whole_reads_done || 0) + 1; else c.whole_reads_short = (c.whole_reads_short || 0) + 1; if (got || b.due) noteAttempt.run(`workday-paged:${b.token}`, new Date(now() - (got ? 0 : (WHOLE_DAYS - 1.5) * 864e5)).toISOString()); }
    // a count says something only of a board once read to its end: before that, a job never seen and one closed could cancel out
    if (shared && r.data.count_total && now() - Date.parse(b.whole_at) < 2 * WHOLE_DAYS * 864e5) { noteCount.run(`${ats}:${b.token}`, r.data.count_total, run.at); c.counts_noted = (c.counts_noted || 0) + 1; }
    if (!out.in && !r.data.filed) { c.empty++; if ((c.empty_samples ??= []).length < 3) c.empty_samples.push(emptySample(b.token, r.data)); return; }
    c.read++; c.rows_in += out.in; c.rows_written += out.written;
    if (b.recheck) { c.rechecks_found++; c.rechecks_rows = (c.rechecks_rows || 0) + out.in; }
    for (const [k, v] of Object.entries(out.dropped)) c.dropped[k] = (c.dropped[k] || 0) + v;
  };
  // The most memory this shard held, and which boards were being read then (2027-01-01: a shard died at its 4 GB limit after 19 minutes and nothing said on which site).
  const reading = new Set(); let warned = 0;
  const heapNow = () => { const mb = Math.round(process.memoryUsage().heapUsed / 1e6); if (mb > (c.heap_peak_mb ?? 0)) { c.heap_peak_mb = mb; c.heap_peak_boards = [...reading].slice(0, 4); } if (mb > 1500 && mb > warned * 1.3) { warned = mb; console.error(`memory: ${mb} MB while reading ${[...reading].slice(0, 4).join(', ')}`); } };
  const heapTimer = setInterval(heapNow, 10000); heapTimer.unref?.();
  async function worker(q, end = Infinity) {
    for (;;) {
      if (halted || now() - t0 > budget) return;
      // The pointer moves only when there is a board (2026-12-29): four workers share the queue, and one that found it empty moved the pointer past the end, so a board another worker
      // then put back was neither asked nor counted.
      if (q.next >= Math.min(end, q.items.length)) return;
      const item = q.items[q.next++];
      const b = item.b; const fk = familyFor(b.token); let probe = false;
      if (item.again) { if (!c.read && c.tried >= 25) { lose(item); continue; } if (!item.empty) c.requeued_dropped = (c.requeued_dropped || 0) + 1; else if (item.notBefore > now()) await sleep(item.notBefore - now()); }
      if (!item.retry) {
        const cd = cooldowns.get(fk); const cdActive = cd && Date.parse(cd.until) > now();
        probe = Boolean(cdActive && !probed.has(fk)); if (probe) { probed.add(fk); c.probes = (c.probes || 0) + 1; }   // an earlier run's Retry-After grants ONE probe: this run may be on a different address
        if (cdActive && !probe && item.again) { lose(item); continue; }   // already counted as tried
        if (cdActive && !probe) { c.skipped_for_cooldown++; (c.skipped_by_family ??= {})[fk] = (c.skipped_by_family[fk] || 0) + 1; continue; }   // a stored Retry-After still holds this cluster or host
      } else if (cooling(fk)) { c.requeue_not_asked++; c.rate_limited++; if (item.held) take(b, item.held); continue; }   // a Retry-After stored after the board was put back holds its second ask too
      // One server behind many names (*.homerun.co) that said 429 and then only refuses is not asked again in this run: 515 Homerun boards were asked after it had begun to refuse (run 52726238926).
      if (!paced && hostFor(b.token).closed) { if (item.retry) { c.requeue_not_asked++; c.rate_limited++; if (item.held) take(b, item.held); } else if (item.again) lose(item); else c.boards_walled++; continue; }
      if (ats === 'pageup' && onVendorHost(b.token) && !await pageUpTurn(ownAddressTime(budget))) { c.not_reached++; c.pageup_next_run = (c.pageup_next_run || 0) + 1; continue; }   // not tried: first in line next time
      if (BOARD_PACE_MS[ats] && !shared) await sleep(BOARD_PACE_MS[ats]);
      const bs = { admitted: 0, skips: [], refusedAt: null, answer: null };
      const startedAt = now(); reading.add(b.token); const r = await readBoard(b, bs, item.held ?? null).finally(() => { heapNow(); reading.delete(b.token); });
      if (bs.down && !r.data) bs.skips = ['server_down'];   // down until the run ended: the board was not asked, it keeps its place
      const notAsked = (bs.admitted === 0 || (bs.down && !r.data)) && bs.skips.length > 0;
      if (notAsked && !item.retry) {   // the scheduler kept the board's first request back: not tried, and counted by why
        const why = bs.skips[0];
        if (why === 'tenant_refused') c.boards_walled++;
        else if (why === 'server_down') { c.not_reached++; c.not_reached_server_down = (c.not_reached_server_down || 0) + 1; }
        else if (why === 'time_budget') { c.not_reached++; c.not_reached_lane_budget = (c.not_reached_lane_budget || 0) + 1; }
        else { c.skipped_for_cooldown++; (c.skipped_by_family ??= {})[fk] = (c.skipped_by_family[fk] || 0) + 1; }
        continue;
      }
      const h = hostFor(b.token);
      if (!paced && PER_TENANT_HOST.has(ats) && !notAsked) { h.refused_row = r.status === 429 || r.status === 403 ? (h.refused_row || 0) + 1 : 0; if (h.refused_row >= REFUSED_IN_A_ROW && (h.s429 > 0 || r.status === 429)) h.closed = `${h.refused_row} refusals in a row`; }
      if (item.retry) { if (notAsked) c.requeue_not_asked++; else c.retry_attempts++; } else if (!item.again) { c.tried++; h.requests++; if (b.recheck) c.rechecks_asked++; }
      if (!notAsked && !shared && cutByClock({ partial: r.data?.partial, startedAt, endedAt: now(), t0, deadlineAt })) { c.cut_keeps_turn = (c.cut_keeps_turn || 0) + 1; (c.cut_keeps_turn_boards ??= []).push(b.token); }
      else if (!r.data && r.keeps_turn) c.refused_keeps_turn = (c.refused_keeps_turn || 0) + 1;   // the guard all PageUp lists share refused: that says nothing about this one, so it does not rest a week
      else if (!notAsked) noteAttempt.run(`${shared ? 'workday-shared' : ats}:${b.token}`, new Date().toISOString());   // every board asked is remembered, whatever came back, so boards that give nothing do not sort first forever
      // A refusal on the SmartRecruiters city route is a refusal from the careers host: it counts toward the host's stop rule like a list 429 (review
      // 2026-12-23). Checked AFTER the board is counted tried and its attempt remembered, so a halt here never leaves the board unaccounted.
      if (ats === 'smartrecruiters' && r.data?.city_refused) {   // this board's own refusals (four workers share `c`, so a difference of it would count a neighbour's)
        h.s429++; c.sr_city_refusals_counted = (c.sr_city_refusals_counted || 0) + 1; if (h.s429 >= 2) { halted = 'second refusal from the careers host (city route): stopped for this run'; take(b, r, bs); return; } }
      if (bs.skips.length && !notAsked) c.skipped_mid_board = (c.skipped_mid_board || 0) + 1;   // the lane kept a later request of the board back (time or a wall): the board ends with what the reader does on a failed page
      // Only an answer the server really gave clears a stored wait; a board that sent nothing (its employer's kept no) hands the probe to the next (review 2026-12-27).
      if (probe && !bs.answered && r.status !== 429 && r.status !== 403) probed.delete(fk);
      if (probe && bs.answered && r.status !== 429 && r.status !== 403 && r.status < 500) { cooldowns.delete(fk); part.prepare('INSERT OR REPLACE INTO host_cooldowns (key, until, said) VALUES (?, ?, ?)').run(fk, new Date(now()).toISOString(), 'cleared by an answered probe'); c.probes_answered = (c.probes_answered || 0) + 1; }
      if (r.robots === 'disallowed') { c.refused_robots++; if (PER_TENANT_HOST.has(ats)) continue; halted = 'robots.txt disallows the board path (final, rule 8)'; return; }   // a tenant host's own refusal ends that board only, never the system
      if (r.status === 429) {
        h.s429++;
        if (r.retryAfterSec == null) c.s429_without_retry_after++; else { c.retry_after_max = Math.max(c.retry_after_max, r.retryAfterSec); c.last_429 = { host: hostKey(ats, b.token), server_said: String(r.retryAfter), board: b.token }; if (r.retryAfterSec > RETRY_AFTER_STOP_SEC) storeCooldown(fk, r.retryAfterSec, r.retryAfter); }
        if (item.again) lose(item); else if (item.retry || !requeue(q, item, bs, r)) { c.rate_limited++; if (item.held) take(b, item.held); }   // asked twice, or not put back: lost for this run (a held half is still written)
        if (r.retryAfterSec != null && r.retryAfterSec > RETRY_AFTER_STOP_SEC) continue;
        if (paced) continue;   // the scheduler decides what a refusal means for the rest of the lane
        if (PER_TENANT_HOST.has(ats)) { c.consec429 = (c.consec429 || 0) + 1; if (c.consec429 >= 15) { halted = 'throttled: 15 boards in a row answered 429; the rest wait for the next run (not routed around)'; return; } continue; }
        if (h.s429 >= 2) { halted = 'second 429 from the host: stopped for this run'; return; }
        continue;
      }
      if (r.status === 404 || r.status === 410) { c.not_found++; h.s4xx++; if (!r.dns && recordBoardGone(part, { ats, token: b.token, status: r.status, run })) c.gone_recorded = (c.gone_recorded || 0) + 1; continue; }   // a vanished board is recorded, so the merge can close its rows once a second run agrees
      const home = r.data ? null : vendorHome(ats, bs.answer?.final_url); if (home) { c.not_found++; if (recordBoardGone(part, { ats, token: b.token, status: home, run })) c.gone_recorded = (c.gone_recorded || 0) + 1; continue; }   // a closed account: the vendor's own front page
      if (r.status >= 500) h.s5xx++; else if (r.status >= 400) h.s4xx++;
      if (!r.data) {
        if (item.retry) { c.rate_limited++; if (item.held) take(b, item.held); continue; }   // refused once, and the second ask gave nothing: still a refused board (a held half is still written)
        if (!askAgain(q, item, r)) { lose(item); if (!item.first) unreadAnswer(b, r, bs); }
        continue;
      }
      if (r.data.dropped && askAgain(q, item, { status: 0, error: r.data.dropped }, r)) continue;
      if (doubtEmpty(q, item, r)) continue;
      if (item.empty) { if (!saysNone(b.token, r.data)) { c.empty_was_false = (c.empty_was_false || 0) + 1; (c.empty_was_false_boards ??= []).push(b.token); } }
      else if (item.again) { if (!r.data.dropped) c.dropped_answered = (c.dropped_answered || 0) + 1; else if ((item.first?.data.jobs?.length ?? 0) > (r.data.jobs?.length ?? 0)) { lose(item); continue; } }
      if (r.data?.deferred_cxs && 'retryAfter' in r.data.deferred_cxs) {   // the CXS half of an auto board answered 429: the same cooldown rules as a refused board, and put back once
        const d = r.data.deferred_cxs; h.s429++; c.deferred_cxs_429 = (c.deferred_cxs_429 || 0) + 1;
        if (d.retryAfterSec == null) c.s429_without_retry_after++; else { c.retry_after_max = Math.max(c.retry_after_max, d.retryAfterSec); if (d.retryAfterSec > RETRY_AFTER_STOP_SEC) storeCooldown(fk, d.retryAfterSec, d.retryAfter); }
        // An auto board keeps its sitemap half in memory and asks only the CXS half again; a full-scope read is not put back (it would ask every page again).
        if (!item.retry && !shared && (surface === 'auto' || surface === 'census') && requeue(q, item, bs, { retryAfterSec: d.retryAfterSec }, { status: 200, data: { ...r.data, deferred_cxs: undefined } })) continue;
        c.rate_limited++;
      } else if (item.retry && r.data?.deferred_cxs) c.rate_limited++;   // the second ask of the CXS half failed another way: the board stays a refused window
      else if (item.retry && !notAsked) c.retried_429_answered++;
      if (shared && (r.data?.too_long || secondHalfGap(b, r.data) != null)) { (q.second ??= []).push({ b, held: r }); continue; }   // written once, below, whatever happens
      take(b, r, bs);
    }
  }
  /**
   * THE SECOND HALF IN THE SAME RUN (2026-12-29). A site list cut short used to wait for the next run to have its pages read, while its server stood idle: run 52415639784
   * ended with eleven of sixteen servers done within two hours of its four, and about 60,000 jobs listed as missing on them. When a server has asked every employer once, its
   * time goes to the pages of the boards cut short: most missing first, then an employer too long for a normal turn (half of what is left when others wait), then the
   * boards that miss nothing and are only confirmed. The first half is held in memory and written if the pages give nothing, so no answer is lost.
   */
  async function secondHalves(q, ask) {
    const list = (q.second ?? []).splice(0).map(x => { const d = x.held.data; const gap = secondHalfGap(x.b, d) ?? 0; return { ...x, gap, long: d.too_long === true || Number(d.declared_total) / 20 > sharedPageLimit }; })
      .sort((a, b) => rank(a) - rank(b) || b.gap - a.gap || String(a.b.whole_at ?? '').localeCompare(String(b.b.whole_at ?? '')) || (a.b.token < b.b.token ? -1 : 1));   // nothing missing: the one read whole longest ago first
    for (const [i, { b, held, long }] of list.entries()) {
      const d = held.data; if (d.count_total && d.count_total === (Number(b.held_open) || 0) + (Number(d.look_new) || 0) && now() - Date.parse(b.whole_at) < WHOLE_DAYS * 864e5) { c.second_settled = (c.second_settled || 0) + 1; take(b, held); continue; }   // its count agrees: nothing to read again
      const left = deadlineAt - now(); let r = null; const bs = { admitted: 0, skips: [], refusedAt: null, answer: null };
      try {
        if (!ask || halted || left < 2 * WORKDAY_FULL_PAGE_GAP_MS || cooling(familyFor(b.token))) { c.second_not_asked = (c.second_not_asked || 0) + 1; continue; }
        c.second_asked = (c.second_asked || 0) + 1;
        r = await readBoard({ ...b, list: true, second: true, turn: Math.floor(now() / 36e5), until: long && i < list.length - 1 ? now() + left / 2 : deadlineAt }, bs, null);
        const wait = r.status === 429 ? r : r.data?.deferred_cxs && 'retryAfter' in r.data.deferred_cxs ? r.data.deferred_cxs : null;
        if (wait) { hostFor(b.token).s429++; c.second_refused = (c.second_refused || 0) + 1; if (wait.retryAfterSec == null) c.s429_without_retry_after++; else { c.retry_after_max = Math.max(c.retry_after_max, wait.retryAfterSec); if (wait.retryAfterSec > RETRY_AFTER_STOP_SEC) storeCooldown(familyFor(b.token), wait.retryAfterSec, wait.retryAfter); } }
      } finally {
        if (r?.data?.jobPostings?.length) {
          const got = r.data.jobPostings; c.second_read = (c.second_read || 0) + 1; c.second_rows = (c.second_rows || 0) + got.length;
          if (got.length < SHARED_WHOLE_SHARE * Number(r.data.declared_total)) { const has = new Set(got.map(j => j.externalPath)); r.data.jobPostings = [...got, ...held.data.jobPostings.filter(j => !has.has(j.externalPath))]; }   // the pages did not reach the end: the first half still counts
          take({ ...b, second: true }, r, bs);
        } else take(b, { ...held, data: { ...held.data, too_long: undefined } });
      }
    }
  }
  const rank = x => (x.long ? 1 : x.gap > 0 ? 0 : 2);
  // Workday: one lane per cluster, each lane in order (as scout runs it), so a cooling cluster never holds a board of another; every other system: one queue, four workers.
  const queues = [];
  if (paced) { const byLane = new Map(); for (const b of boards) { const k = familyFor(b.token); if (!byLane.has(k)) byLane.set(k, { items: [], next: 0 }); byLane.get(k).items.push({ b, retry: false }); } queues.push(...byLane.values()); }
  else queues.push({ items: boards.map(b => ({ b, retry: false })), next: 0 });
  try {
    await Promise.all(paced ? queues.map(async q => {
      // The boards due, then their pages, and only then the boards asked a day and a half ago or less: with the last ones in front, the pages of a large server never had a turn.
      const due = shared ? q.items.filter(x => x.b.g < 4).length : Infinity;
      for (const end of due < q.items.length ? [due, Infinity] : [Infinity]) { let ok = false; try { await worker(q, end); ok = true; } finally { await secondHalves(q, ok); } }
    }) : Array.from({ length: LANES[ats] ?? 4 }, () => worker(queues[0])));
  } finally { if (paced) sched.setDeadline(null); if (censusLake) censusLake.close(); holdings?.close(); }
  // What no worker reached: a board never asked is not reached; a board put back and never asked again was refused once and stays refused for this run.
  for (const q of queues) for (let i = q.next; i < q.items.length; i++) { const it = q.items[i]; if (it.again) { lose(it); continue; } if (!it.retry) { c.not_reached++; continue; } c.requeue_not_asked++; c.rate_limited++; if (it.held) take(it.b, it.held); }
  if (paced) {
    c.lanes = {};
    for (const [k, v] of Object.entries(sched.counters())) c.lanes[k] = { requests: laneSent[k] || 0, answered: v.answered, refused: v.refused, skipped: v.skipped_for_cooldown, gap_ms: v.gap_ms, waited_ms: v.waited_ms, stopped: v.stopped, tenants_walled: v.tenants_walled || 0, ...(v.walled_hosts ? { walled_hosts: v.walled_hosts.slice(0, 10) } : {}) };
    const stopped = Object.entries(c.lanes).filter(([, v]) => v.stopped).map(([k]) => k.split('|')[0]);
    if (stopped.length) c.families_stopped = [...new Set(stopped)].sort();
  }
  c.boards_unaccounted = c.planned - c.tried - c.skipped_for_cooldown - c.boards_walled - c.not_reached;   // 0 when every planned board is in exactly one of the four
  if (!paced) c.tried_without_outcome = c.tried - c.read - c.empty - c.not_found - c.refused_robots - c.rate_limited - c.errors;   // 0: every board asked got exactly one outcome (Jobvite lost one on 2026-12-29 and nothing said so)
  clearInterval(heapTimer); heapNow(); c.halted = halted; c.elapsed_ms = now() - t0;
  part.close();
  writeJsonAtomicSync(partPath + '.counters.json', c);
  console.log(JSON.stringify(c));
  return halted && c.read === 0 && !String(halted).startsWith('throttled') ? 1 : 0;   // a throttled shard is an expected stop (the next run resumes), not a failure
}


/**
 * The postings that should carry a description (B1): open, in the box or US remote, with a function family the view shows, and no body yet. One definition, used by the
 * shard (`--bodies auto`) and by the `eligible` command, so the counter "eligible" and the rows a run tries to fill can never disagree.
 */
export function eligibleKeys(lakePath, ats = null) {
  const db = openLake(lakePath, { create: false, readonly: true });
  const rows = db.prepare("SELECT key, family FROM postings_default WHERE closed_at IS NULL AND box IN ('normal','remote') AND body_sha IS NULL AND source LIKE ?").all(ats ? `${ats}` : '%');
  db.close();
  return rows.filter(r => { const f = FAMILY_BY_ID[r.family]; return f && f.shown && !f.never; }).map(r => r.key);
}

/** `plan --lake f --systems greenhouse,lever --shards 4`: the matrix the workflow runs (a system with no row parser, or no boards read, is listed as skipped, never silently dropped). */
/** The slices of one system: `--shards 4` for all of them, or `--shards 1,smartrecruiters=3` where some differ. A word that is neither is an error, not a 4. */
export function shardsOf(spec, ats) {
  let all = 4; let own = null;
  for (const part of String(spec ?? 4).split(',').map(x => x.trim()).filter(Boolean)) {
    const m = /^(?:([a-z]+)=)?(\d+)$/.exec(part); if (!m) throw new Error(`--shards: ${part} is neither a number nor <system>=<number>`);
    if (!m[1]) all = Number(m[2]); else if (m[1] === ats) own = Number(m[2]);
  }
  return Math.max(1, own ?? all);
}

export function plan(argv) {
  const lakePath = opt(argv, 'lake') ?? DEFAULT_LAKE; const spec = opt(argv, 'shards');
  const systems = (opt(argv, 'systems') ?? Object.keys(ROW_PARSERS).join(',')).split(',').filter(Boolean);
  const lake = openLake(lakePath, { create: false, readonly: true });
  const include = []; const skipped = [];
  for (const ats of systems) {
    if (!ROW_PARSERS[ats] || !BOARD_URL[ats]) { skipped.push({ ats, why: 'no row parser' }); continue; }
    const n = boardsToAsk(lake, ats).length;
    if (!n) { skipped.push({ ats, why: 'no boards read' }); continue; }
    const shards = ats === 'pageup' ? 1 : shardsOf(spec, ats);   // most of its boards stand on one host, which refused four runners at once (run 52853351079)
    // Workday throttles by address, not by tenant host, so concurrency adds up across shards: at most 3 shards however many are asked for (run 44517331193: 24 shards were stopped within minutes); each shard paces one lane per cluster (lib/politeness.mjs).
    const k = Math.min(ats === 'workday' ? Math.min(shards, 3) : shards, Math.ceil(n / 25));
    for (let i = 0; i < k; i++) include.push({ ats, slice: `${i}/${k}`, name: `${ats}-${i}` });
  }
  lake.close();
  console.log(JSON.stringify({ include, skipped }));
  return 0;
}

/** Fill the runs ledger from GitHub's own record of each runner run that stamped rows before the ledger existed (backfillRuns). Needs GH_TOKEN. */
async function runsBackfill(argv) {
  const { backfillRuns } = await import('./lib/market/harvest.mjs');
  const repo = opt(argv, 'repo');   // the runner repository whose run ids the rows carry; the workflow passes its own GITHUB_REPOSITORY
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) { console.error('runs-backfill: --repo <owner>/<name> is required (the runner repository)'); return 2; }
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
  const { requestJson } = await import('./lib/net-client.mjs');
  const lookup = async id => {
    const r = await requestJson(`https://api.github.com/repos/${repo}/actions/runs/${encodeURIComponent(id)}`, { headers: { accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}) } });
    return r.ok ? r.data : null;
  };
  const db = openLake(opt(argv, 'lake') ?? DEFAULT_LAKE);
  const res = await backfillRuns(db, lookup); db.close();
  console.log(JSON.stringify(res));
}

/** `counters --dir d --parts-from a.json,b.json`: gather every shard's counters and the merge's into data/market/health.json under `harvest` (atomic write, one writer). */
export function counters(argv) {
  const dir = opt(argv, 'dir'); const out = opt(argv, 'health') ?? dataPath('market', 'health.json');
  const shardsC = readdirSync(dir).filter(f => f.endsWith('.counters.json')).map(f => readJsonFileSync(join(dir, f), {}));
  const merge = opt(argv, 'merge') && existsSync(opt(argv, 'merge')) ? readJsonFileSync(opt(argv, 'merge'), null) : null;
  const sum = k => shardsC.reduce((a, c) => a + (c[k] || 0), 0);
  const notAsked = c => c.ats !== SHARED_LIST;   // the shared list is no planned shard and asks nobody, so it can neither fill a gap in the plan nor make a silent run look answered
  const h = readJsonFileSync(out, {});
  h.harvest = { at: new Date().toISOString(), run: opt(argv, 'run'), shards: shardsC.length, boards_tried: sum('tried'), boards_read: sum('read'), boards_empty: sum('empty'), boards_not_found: sum('not_found'),
    refused_robots: sum('refused_robots'), rate_limited: sum('rate_limited'), capped_boards: sum('capped'), errors: sum('errors'), not_reached: sum('not_reached'), rows_in: sum('rows_in'), rows_written: sum('rows_written'),
    raw: { stored: sum('raw_stored'), bytes: sum('raw_bytes'), gz_bytes: sum('raw_gz_bytes'), skipped_too_big: sum('raw_skipped_too_big'), failed: sum('raw_failed') }, bodies_written: sum('bodies_written'), bodies_wanted_without_text: sum('bodies_wanted_without_text'), stored_facet_reads: sum('stored_facet_reads'), stored_facet_stale: sum('stored_facet_stale'), sitemap: { urls: sum('sitemap_urls'), candidates: sum('sitemap_candidates'), pages_read: sum('sitemap_pages_read'), page_failed: sum('sitemap_page_failed'), no_markup: sum('sitemap_page_no_markup'), page_cap: sum('sitemap_page_cap'), complete_boards: sum('sitemap_complete_boards'), incomplete_boards: sum('sitemap_incomplete_boards'),
      page_429: sum('sitemap_page_429'), census_boards: sum('census_boards'), census_rows: sum('census_rows'), census_rows_written: sum('census_rows_written'), census_known_key: sum('census_known_key'), census_twin_by_path: sum('census_twin_by_path'), workday_lake_id_rows: sum('workday_lake_id_rows'), workday_known_paths: sum('workday_known_paths'), workday_badge_keys_not_carried: sum('workday_badge_keys_not_carried'), census_new_key: sum('census_new_key'), census_page_skipped_after_429: sum('census_page_skipped_after_429'), census_window_fallbacks: sum('census_window_fallbacks'),
      census_lake_open: sum('census_lake_open'), census_known_paths: sum('census_known_paths'), window_by: shardsC.reduce((m, c) => { for (const [k, v] of Object.entries(c.sitemap_window_by ?? {})) m[k] = (m[k] || 0) + v; return m; }, {}), last_page_429: shardsC.map(c => c.last_page_429).filter(Boolean).slice(0, 3) }, retry_after_max: Math.max(0, ...shardsC.map(c => c.retry_after_max || 0)), s429_without_retry_after: sum('s429_without_retry_after'), workday_in_box_boards_in_plan: sum('sweep_in_box_boards'),
    elapsed_ms_max: Math.max(0, ...shardsC.map(c => c.elapsed_ms || 0)), heap_peak: shardsC.filter(c => c.heap_peak_mb > 1000).sort((x, y) => y.heap_peak_mb - x.heap_peak_mb).slice(0, 5).map(c => ({ ats: c.ats, slice: c.slice, mb: c.heap_peak_mb, boards: c.heap_peak_boards })), halted: shardsC.filter(c => c.halted).map(c => ({ ats: c.ats, slice: c.slice, why: c.halted })),
    // Boards a shard planned and did not ask because their cluster was cooling down or had stopped (lake integrity evaluation 2026-12-22: the first full-scope run
    // skipped about 5,000 Workday boards this way while this summary said "no system halted, 0 not reached"). Counted per system and per cluster.
    rechecks_planned: sum('rechecks_planned'), rechecks_asked: sum('rechecks_asked'), rechecks_found: sum('rechecks_found'), rechecks_rows: sum('rechecks_rows'),
    boards_planned: sum('planned'), boards_skipped_cooldown: sum('skipped_for_cooldown'), boards_gone_recorded: sum('gone_recorded'),
    clusters_stopped: [...new Set(shardsC.flatMap(c => (c.families_stopped ?? [])))].sort(),
    // The scheduler's own terms (2026-12-22): boards not asked because their tenant was walled, boards put back once after a 429 and how many of them answered then,
    // and per lane (cluster and surface) what was sent, answered, refused and kept back, with the widest final gap any shard ended on.
    boards_walled: sum('boards_walled'), requeued_429: sum('requeued_429'), retried_429_answered: sum('retried_429_answered'), retry_attempts: sum('retry_attempts'), requeue_not_asked: sum('requeue_not_asked'),
    requeue_declined: shardsC.reduce((m, c) => { for (const [k, v] of Object.entries(c.requeue_declined ?? {})) m[k] = (m[k] || 0) + v; return m; }, {}),
    lanes: shardsC.reduce((m, c) => { for (const [k, v] of Object.entries(c.lanes ?? {})) { const o = (m[k] ??= { requests: 0, answered: 0, refused: 0, skipped: 0, tenants_walled: 0, gap_ms_max: 0, stopped_in_shards: 0 }); o.requests += v.requests || 0; o.answered += v.answered || 0; o.refused += v.refused || 0; o.skipped += v.skipped || 0; o.tenants_walled += v.tenants_walled || 0; o.gap_ms_max = Math.max(o.gap_ms_max, v.gap_ms || 0); if (v.stopped) o.stopped_in_shards++; } return m; }, {}),
    // Every request a shard sent, by system and EXACT status code ('0' is no answer), and up to three failing answers per system with their headers and first words.
    by_status: shardsC.reduce((m, c) => { for (const h of Object.values(c.hosts ?? {})) for (const [code, n] of Object.entries(h.statuses ?? {})) { const o = (m[c.ats] ??= {}); o[code] = (o[code] || 0) + n; } return m; }, {}),
    answered_unread: Object.fromEntries(Object.entries(shardsC.reduce((m, c) => { if (c.answered_unread) { const x = (m[c.ats] ??= { boards: 0, samples: [] }); x.boards += c.answered_unread; x.samples.push(...(c.answered_unread_samples ?? [])); } return m; }, {})).map(([k, v]) => [k, { boards: v.boards, samples: v.samples.slice(0, 60) }])),
    fail_samples: shardsC.reduce((m, c) => { for (const x of c.fail_samples ?? []) { const l = (m[c.ats] ??= []); if (l.length < 3) l.push(x); } return m; }, {}),
    // 200 answers that parsed to zero rows, up to three per system and host key (the 2026-12-18 iCIMS run read 0 rows on 200 answers and kept nothing of them).
    parsed_empty_samples: shardsC.reduce((m, c) => { for (const [k, xs] of Object.entries(c.parsed_empty_samples ?? {})) for (const x of xs) { const l = ((m[c.ats] ??= {})[k] ??= []); if (l.length < 3) l.push(x); } return m; }, {}),
    skipped_by_cluster: shardsC.reduce((m, c) => { for (const [k, v] of Object.entries(c.skipped_by_family ?? {})) m[k] = (m[k] || 0) + v; return m; }, {}), settle: opt(argv, 'settle') && existsSync(opt(argv, 'settle')) ? readJsonFileSync(opt(argv, 'settle'), null) : null, by_system: shardsC.map(c => ({ ats: c.ats, slice: c.slice, planned: c.planned ?? null, tried: c.tried, skipped_cooldown: c.skipped_for_cooldown || 0, walled: c.boards_walled || 0, not_reached: c.not_reached || 0, requeued_429: c.requeued_429 || 0, retried_429_answered: c.retried_429_answered || 0, read: c.read, rows_written: c.rows_written, hosts: c.hosts, ...(c.empty_samples ? { empty_samples: c.empty_samples } : {}) })), merge };
  // The corpus close and the integrity counters of the merge job's enrich build (it printed them and nobody kept them: lake integrity 2026-12-20). The log may hold
  // lines before the JSON document, so the document is read from its first line that is a bare brace.
  if (opt(argv, 'build') && existsSync(opt(argv, 'build'))) {
    h.harvest.last_build = null;
    try {
      const b = parseBuildLog(readFileSync(opt(argv, 'build'), 'utf8'));
      if (b) h.harvest.last_build = { at: h.harvest.at, corpus_close: b.corpus_close ?? null, integrity: b.integrity ?? null, agreement_ok: b.agreement_ok ?? null, isolation_ok: b.isolation_ok ?? null };
    } catch (e) { h.harvest.last_build = { error: String(e.message).slice(0, 200) }; }
  }
  // Counters on both sides: what the shards wrote equals what the merge took in, and every planned shard reported (red team 2026-11-19).
  const planned = opt(argv, 'planned') ? Number(opt(argv, 'planned')) : null;
  const mergeIn = merge && merge.inserted != null ? (merge.inserted || 0) + (merge.updated || 0) + (merge.skipped_extended || 0) + (merge.rows_read_since || 0) : null;
  h.harvest.consistency = { planned_shards: planned, reported_shards: shardsC.filter(notAsked).length, shards_ok: planned == null || planned === shardsC.filter(notAsked).length,
    shard_rows_written: h.harvest.rows_written, merge_rows_in: mergeIn, rows_ok: mergeIn == null || mergeIn === h.harvest.rows_written,
    // every planned board is accounted for: asked (once, however often it was asked again), skipped for a cooling cluster, not asked because its tenant was walled,
    // or not reached before the time budget (a shard from before this counter has no plan and is not judged)
    tried_without_outcome: shardsC.reduce((a, c) => a + (c.tried_without_outcome || 0), 0),
    boards_unaccounted: shardsC.filter(c => c.planned != null).reduce((a, c) => a + (c.planned - (c.tried || 0) - (c.skipped_for_cooldown || 0) - (c.boards_walled || 0) - (c.not_reached || 0)), 0),
    raw_stored: h.harvest.raw.stored, raw_indexed: merge && merge.raw_indexed != null ? merge.raw_indexed : null, raw_ok: !merge || merge.raw_indexed == null || merge.raw_indexed === h.harvest.raw.stored };   // reported, not fatal: a mismatch is read from health.json
  // A system whose boards ALL failed is named, and a run where every system did is red (2026-12-25: the first public run asked 358 Gem boards, every answer was the vendor's
  // own 503, and the run was green). An empty or a not-found answer is an answer; a refusal or an error is not.
  const sys = {};
  for (const c of shardsC.filter(notAsked)) { const o = (sys[c.ats] ??= { tried: 0, answered: 0 }); o.tried += c.tried || 0; o.answered += (c.read || 0) + (c.empty || 0) + (c.not_found || 0); }
  h.harvest.silent_systems = Object.entries(sys).filter(([, o]) => o.tried > 0 && o.answered === 0).map(([ats, o]) => ({ ats, tried: o.tried, statuses: h.harvest.by_status[ats] ?? {} }));
  const asked = Object.values(sys).filter(o => o.tried > 0).length;
  const allSilent = asked > 0 && h.harvest.silent_systems.length === asked;
  for (const x of h.harvest.silent_systems) console.error(`::${allSilent ? 'error' : 'warning'} title=No board of ${x.ats} answered::${x.tried} boards asked, 0 answered, statuses ${JSON.stringify(x.statuses)}; their rows stay as they were`);
  writeJsonAtomicSync(out, h);
  console.log(JSON.stringify(h.harvest));
  return !allSilent && h.harvest.consistency.shards_ok && h.harvest.consistency.rows_ok && h.harvest.consistency.boards_unaccounted === 0 ? 0 : 1;
}

/**
 * `shared-list --lake f --dir <the feed's files> --part p --run id`: the jobs of the shared feed as one more part of this run's merge (lib/market/shared-list.mjs).
 * No request. The merge must take this part FIRST, so a board a shard read in this run keeps that shard's word. Prints its counters and writes them beside the part.
 */
export function sharedList(argv) {
  const dir = opt(argv, 'dir'); const partPath = opt(argv, 'part'); const runId = opt(argv, 'run');
  const files = existsSync(dir) ? readdirSync(dir) : []; const read = re => files.filter(f => re.test(f)).sort().map(f => readFeed(join(dir, f)));
  const docs = read(/^postings(-[a-z-]+)?\.json\.gz$/); const elsewhere = read(/^elsewhere(-[a-z-]+)?\.json\.gz$/);
  if (!docs.length) { console.error(`shared-list: no feed file in ${dir}`); return 1; }
  for (const s of ['', '-wal', '-shm']) rmSync(partPath + s, { force: true });
  const lake = openLake(opt(argv, 'lake') ?? DEFAULT_LAKE, { create: false, readonly: true }); const part = openLake(partPath);
  let c; try { c = sharedListPart(lake, part, { docs, elsewhere, runId, knownFor: token => censusKnown(lake, `workday:${token}`) }); } finally { lake.close(); part.close(); }
  c.run = runId; c.files = docs.length + elsewhere.length; writeJsonAtomicSync(`${partPath}.counters.json`, c); console.log(JSON.stringify(c)); return 0;
}

/** `bodies-status --lake f`: how many eligible postings (see eligibleKeys) carry a description now, by system. The B1 target is 95 percent. */
export function bodiesStatus(argv) {
  const lakePath = opt(argv, 'lake') ?? DEFAULT_LAKE; const db = openLake(lakePath, { create: false, readonly: true });
  const rows = db.prepare("SELECT source, family, body_sha FROM postings_default WHERE closed_at IS NULL AND box IN ('normal','remote')").all(); db.close();
  const by = {}; let eligible = 0; let withBody = 0;
  for (const r of rows) { const f = FAMILY_BY_ID[r.family]; if (!f || !f.shown || f.never) continue; eligible++; const s = (by[r.source] ??= { eligible: 0, with_body: 0 }); s.eligible++; if (r.body_sha) { s.with_body++; withBody++; } }
  const out = { eligible, with_body: withBody, pct: eligible ? Math.round(1000 * withBody / eligible) / 10 : null, by_system: by };
  console.log(JSON.stringify(out)); return 0;
}

/** `check --lake f`: the integrity check the merge job runs before it uploads a lake. */
export function check(argv) {
  const lake = openLake(opt(argv, 'lake') ?? DEFAULT_LAKE, { create: false, readonly: true });
  const r = integrityCheck(lake); lake.close();
  console.log(JSON.stringify(r)); return r.ok ? 0 : 1;
}

/**
 * Which release assets to delete (a pure function, so it is tested): every non-merged lake, part and counters file of any OTHER run, and every merged lake beyond the newest `keep`.
 * The current run's own files are never listed. Each merged lake is about 114 MB, so keeping all of them would fill the release store.
 */
export function pruneAssets(assets, { keep = 2, run, keepRawRuns = 3, holders = null }) {
  const merged = assets.filter(a => /^lake-merged-/.test(a.name)).sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)));
  const dead = new Set(merged.slice(keep).map(a => a.id));
  // Part files hold the raw payloads (round 5): the newest `keepRawRuns` runs' parts stay so a row can be rebuilt from its bytes; older parts go. Their counters stay with them: a merge that failed can be done again from both (harvest.yml merge_run).
  const partRuns = [...new Map(assets.filter(a => /^part-/.test(a.name)).sort((x, y) => String(y.created_at).localeCompare(String(x.created_at))).map(a => [a.name.split('-')[1], 1])).keys()];
  const keptRuns = new Set(partRuns.slice(0, keepRawRuns));
  // A part the lake's raw_index still names as the holder of a board's last payload is kept until a newer read replaces it (docs/46 5.7: the last good payload of
  // every board stays; before 2026-12-22 a board not re-read within three runs lost its bytes and its index row pointed at a deleted asset).
  const held = holders ? new Set(holders) : new Set();
  for (const a of assets) if (!/^lake-merged-/.test(a.name) && /^(incoming--)?(lake|part|counters)-/.test(a.name) && !a.name.includes(`-${run}`) && !(/^(part|counters)-/.test(a.name) && (keptRuns.has(a.name.split('-')[1]) || held.has(a.name)))) dead.add(a.id);
  return assets.filter(a => dead.has(a.id) && !a.name.includes(`-${run}`)).map(a => ({ id: a.id, name: a.name }));
}

/** The part assets the lake's raw_index names (each holds some board's last stored payload). */
export function rawHolders(lakePath) {
  const db = openLake(lakePath, { create: false, readonly: true });
  try { return db.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'raw_index'").get() ? db.prepare('SELECT DISTINCT holder FROM raw_index WHERE holder IS NOT NULL').all().map(r => r.holder) : []; } finally { db.close(); }
}

/** `rebuild --part <file>`: re-run today's parsers over a part file's raw payloads and print the diff against the rows it holds; exit 1 if any board differs. */
function rebuild(argv) {
  const r = rebuildPart(opt(argv, 'part')); console.log(JSON.stringify(r));
  // a proof must check something: no board checked, or boards with rows and no stored payload, or a payload whose hash differs, is a failure unless --allow-no-raw
  const vacuous = r.boards === 0 || r.no_raw > 0 || r.sha_mismatch > 0;
  if (vacuous && !argv.includes('--allow-no-raw')) console.error(`rebuild: nothing proven (boards checked ${r.boards}, no raw ${r.no_raw}, sha mismatch ${r.sha_mismatch})`);
  return r.missing || r.extra || r.changed || (vacuous && !argv.includes('--allow-no-raw')) ? 1 : 0;
}

export async function main(argv = process.argv.slice(2)) {
  if (argv[0] === 'shard') return shard(argv);
  if (argv[0] === 'plan') return plan(argv);
  if (argv[0] === 'prune') { console.log(JSON.stringify(pruneAssets(readJsonFileSync(opt(argv, 'assets'), []), { keep: Number(opt(argv, 'keep') ?? 2), run: opt(argv, 'run'), holders: opt(argv, 'lake') ? rawHolders(opt(argv, 'lake')) : null }))); return 0; }
  if (argv[0] === 'settle') { console.log(JSON.stringify(settleLocations(opt(argv, 'lake') ?? DEFAULT_LAKE, { rejudge: argv.includes('--rejudge'), marks: !argv.includes('--no-marks') }))); return 0; }
  if (argv[0] === 'counters') return counters(argv);
  if (argv[0] === 'shared-list') return sharedList(argv);
  if (argv[0] === 'runs-backfill') return runsBackfill(argv);
  if (argv[0] === 'rebuild') return rebuild(argv);
  if (argv[0] === 'check') return check(argv);
  if (argv[0] === 'bodies-status') return bodiesStatus(argv);
  if (argv[0] === 'merge') {
    const run = { id: opt(argv, 'run') ?? `m-${Date.now()}`, at: new Date().toISOString() };
    const c = mergeParts(opt(argv, 'lake') ?? DEFAULT_LAKE, opt(argv, 'parts').split(','), { run, late: argv.includes('--late') });
    console.log(JSON.stringify({ run: run.id, ...c })); return 0;
  }
  console.error('usage: market-harvest.mjs shard --ats .. --slice i/n --part <file> | merge --lake <file> --parts a,b'); return 2;
}
if (import.meta.url === `file://${process.argv[1]}`) main().then(c => process.exit(c));

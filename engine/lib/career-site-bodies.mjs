/**
 * A job's description from the employer's OWN careers site, when the hiring system could not give it (2026-12-25).
 *
 * Why it exists. Workday's shared domain answers one request per 8 seconds for every employer of a cluster, so a description there is
 * rationed: on feed run 51775136720 the Bay Area list held 1,232 postings with no description, 924 of them because their turn on one host
 * (wd5) never came. Four of those employers alone held 605, and each publishes the same requisitions on a careers site of its own, on another
 * host, with the whole text and the requisition number in the page's JobPosting markup (one page read at each that day: HPE 1197600, Cisco
 * 2027999, Abbott 31163135, Palo Alto Networks JR-025547, 5,772 to 7,319 characters). Those sites are already in the registry as the
 * employer's `second_board` (lib/second-board.mjs), which reads the LIST there when the primary read fails. This reads single DESCRIPTIONS
 * there when the primary list answered and only the text is missing.
 *
 * The rules, each held by engine/test/suites/career-site-bodies.mjs:
 *   - The text is taken only from a page whose JobPosting `identifier` IS the row's requisition number. An address or a title only nominates a
 *     page; it never decides. A page that names another requisition is never used for this row (`other_requisition`).
 *   - The row keeps its key, its title and its apply link. Only the description, and the places that settle "2 Locations", come from the page.
 *   - One request per gap per careers host (politeness.mjs, 8 s floor), robots.txt asked first and itself given a turn; a refusal, or a host that
 *     stops answering, ends that host for the run. A page is asked at most once a run, whichever row nominated it.
 *   - Nothing here closes a posting: a requisition with no page on the careers site is counted (`no_page`) and goes back to the hiring system's
 *     own queue as it was.
 *   - Every row handed in ends in exactly one counter: wanted = list_unread + no_page + filled + other_requisition + no_posting + no_text +
 *     page_gone + page_failed + robots_declined + out_of_time. `no_page` means the list WAS read and does not name the job; a list that did not
 *     answer is `list_unread`.
 */
import { collectUrls, readPostingsFromPage } from './jsonld-feed.mjs';
import { secondBoardEntry } from './second-board.mjs';
import { safeDecode } from './workday-pages.mjs';

/** Below this many characters a description is a teaser or nothing (the same floor enrichStage and carryHeldBodies use). */
const THIN = 200;
/** Pages asked for one row at most: a title such as "Account Executive" can sit on dozens of pages, and each costs a turn on the host. */
export const MAX_PAGES_PER_ROW = 4;
/** Requests in a row with no answer at all (or a server error) before the host is left for the next run. */
export const FAIL_STOP = 5;
/** What a matched row can end in besides `filled`; the caller's report and the test's sum both read this list. */
export const NOT_FILLED = ['other_requisition', 'no_posting', 'no_text', 'page_gone', 'page_failed', 'robots_declined', 'out_of_time'];

/** Does this employer publish its requisitions on a careers site this module can read? */
export const hasCareerSite = c => Boolean(c?.second_board?.descriptor?.sitemaps?.length) && (c.second_board.kind ?? 'jsonld') === 'jsonld';

/**
 * A title and an address segment in one spelling: ASCII, lower case, no apostrophes, words joined by hyphens, and without the word "and", which
 * the sites write for "&" (Palo Alto Networks: "PAN-OS Networking & Core Infrastructure" is `pan-os-networking-and-core-infrastructure`).
 */
export function titleKey(text) {
  return String(text ?? '').replace(/[\u00AE\u00A9\u2122]/g, ' ').normalize('NFKD').replace(/[\u2018\u2019]/g, "'").replace(/\p{M}+/gu, '')
    .replace(/[^\x00-\x7F]+/g, ' ').toLowerCase().replace(/'/g, '').split(/[^a-z0-9]+/).filter(w => w && w !== 'and').join('-');
}

/** The site's published job pages, indexed by what an address can say about a job. */
export function indexPages(entries, urlPattern) {
  const re = urlPattern ? new RegExp(urlPattern) : null;
  const urls = [...new Set(entries.map(e => e.loc).filter(u => u && (!re || re.test(u))))];
  const byWords = new Map(); const segments = new Map();
  for (const u of urls) {
    let path = ''; try { path = new URL(u).pathname; } catch { /* an entry that is not an address names nothing */ }
    const segs = [...new Set(path.split('/').filter(Boolean).map(s => titleKey(safeDecode(s))).filter(Boolean))];
    segments.set(u, segs);
    for (const s of segs) { if (!byWords.has(s)) byWords.set(s, []); byWords.get(s).push(u); }
  }
  return { urls, byWords, segments };
}

/**
 * Which of the site's published pages may be this row's, best first.
 * By requisition number when the address carries it: `/job/R173001/...`, `/job/CISCISGLOBAL2032249EXTERNALENGLOBAL/...`, `/job/JR-165097`. A number
 * is matched whole (no digit on either side; letters may touch it, Cisco's do), an id with letters is matched as a whole word. A number that sits
 * in more than MAX_PAGES_PER_ROW addresses is not a requisition number there (Palo Alto Networks writes 47263 in every one).
 * Otherwise by title, the pages that also name one of the row's places first.
 * @returns {{ by: 'number'|'title'|null, urls: string[] }}
 */
export function pagesForRow(row, index) {
  const id = String(row.ats_id ?? '').trim();
  if (id.length >= 5) {
    const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = /^\d+$/.test(id) ? new RegExp(`(?<!\\d)${esc}(?!\\d)`) : new RegExp(`(?<![A-Za-z0-9])${esc}(?![A-Za-z0-9])`, 'i');
    const urls = index.urls.filter(u => re.test(u));
    if (urls.length && urls.length <= MAX_PAGES_PER_ROW) return { by: 'number', urls };
  }
  const key = titleKey(row.title);
  const urls = key ? index.byWords.get(key) ?? [] : [];
  if (!urls.length) return { by: null, urls: [] };
  const places = [].concat(row.location_raw ?? []).map(p => `-${titleKey(p)}-`);
  const near = u => index.segments.get(u).some(s => s !== key && s.length > 3 && places.some(p => p.includes(`-${s}-`)));
  return { by: 'title', urls: [...urls.filter(near), ...urls.filter(u => !near(u))].slice(0, MAX_PAGES_PER_ROW) };
}

/**
 * One employer's careers site, as a reader for one run. `open(rows)` reads the published list once and says which rows have a page there;
 * `readAll(matched, onText)` asks their pages in turn and hands each text over.
 *
 * @param {object} c registry row with a `second_board`
 * @param {object} deps { fetchText(url, {binary}) -> { ok, status, text, buffer, error }, robots(url) -> { verdict, reason },
 *   turn(url) -> { ok, why } (the caller's politeness lane: it waits, or says the time is up), note(url, answer) }
 */
export function careerSiteReader(c, { fetchText, robots, turn, note = () => {} }) {
  const d = secondBoardEntry(c).descriptor;
  const report = { origin: d.origin ?? null, wanted: 0, listed: 0, list_unread: 0, no_page: 0, matched_by_number: 0, matched_by_title: 0, pages_asked: 0, filled: 0,
    ...Object.fromEntries(NOT_FILLED.map(k => [k, 0])), statuses: {}, failures: [], stopped: null };
  const pages = new Map();   // address -> what it answered, so a page two rows nominate is asked once
  let robotsRead = false; let failStreak = 0;

  const waitTurn = async url => {
    const go = await turn(url);
    if (!go.ok) report.stopped = go.why ?? 'no turn left';
    return go.ok;
  };
  const get = async (url, opts) => {
    if (report.stopped) return { ok: false, status: 0, not_sent: true, error: `not sent (${report.stopped})` };
    // robots.txt is a request to the same host, so the first question takes a turn of its own; the answer is kept for the run (lib/robots.mjs).
    if (!robotsRead) { robotsRead = true; if (!await waitTurn(url)) return { ok: false, status: 0, not_sent: true, error: `not sent (${report.stopped})` }; }
    const gate = await robots(url);
    if (gate?.verdict === 'disallowed') return { ok: false, status: 0, robots: true, error: `robots.txt disallows this path, ${gate.reason ?? ''}` };
    if (!await waitTurn(url)) return { ok: false, status: 0, not_sent: true, error: `not sent (${report.stopped})` };
    const r = await fetchText(url, opts);
    note(url, r);
    const said = String(r.status || r.error || 'no answer').slice(0, 60);
    report.statuses[said] = (report.statuses[said] ?? 0) + 1;
    if (!r.ok && report.failures.length < 3) report.failures.push(`${url} -> ${r.error ?? said}`.slice(0, 240));
    // A refusal is the site saying no, to every page of it: the rest waits for the next run, and so does a host that has stopped answering.
    if ([401, 403, 429].includes(r.status)) report.stopped = `HTTP ${r.status}`;
    failStreak = r.ok || (r.status >= 400 && r.status < 500) ? 0 : failStreak + 1;
    if (failStreak >= FAIL_STOP) report.stopped = `${FAIL_STOP} requests in a row without an answer`;
    return r;
  };

  /** The page's postings, or a failed page when its markup breaks the reader: one bad page costs its own row a turn, never the lane. */
  const postingsOf = (html, url) => {
    try { return { postings: readPostingsFromPage(html ?? '', url, d).postings }; } catch (e) {
      if (report.failures.length < 3) report.failures.push(`${url} -> our reader failed: ${e.message}`.slice(0, 240));
      return { bad: 'page_failed' };
    }
  };

  /** One row: `{ text, locations, body_via }` (the shape an adapter's own detail read returns), or `{ ended }`, the counter it ends in. */
  const readRow = async ({ j, urls }) => {
    const want = String(j.ats_id ?? '').trim().toLowerCase();
    let ended = 'no_posting';
    for (const url of urls) {
      let page = pages.get(url);
      if (!page) {
        const r = await get(url);
        if (r.not_sent) return { ended: 'out_of_time' };
        if (!r.robots) report.pages_asked++;
        page = r.robots ? { bad: 'robots_declined' } : r.ok ? postingsOf(r.text, url) : { bad: r.status === 404 || r.status === 410 ? 'page_gone' : 'page_failed' };
        pages.set(url, page);
      }
      if (page.bad) { ended = page.bad; continue; }
      if (!page.postings.length) { ended = 'no_posting'; continue; }
      const hit = page.postings.find(p => String(p.identifier ?? '').trim().toLowerCase() === want);
      if (!hit) { ended = 'other_requisition'; continue; }
      const text = String(hit.description ?? '').trim();
      if (text.length < THIN) return { ended: 'no_text' };   // this IS the requisition's page: no other page would say more
      return { text, locations: hit.locations ?? [], body_via: 'careers_site' };
    }
    return { ended };
  };

  return {
    report,
    /** Read the published list and split the rows: `matched` have a page here, `elsewhere` are still the hiring system's to give. */
    async open(rows) {
      report.wanted = rows.length;
      const got = await collectUrls(d.sitemaps, get, { maxSitemaps: d.max_sitemaps ?? 4, urlPattern: d.url_pattern });
      const index = indexPages(got.entries, d.url_pattern);
      report.listed = index.urls.length;
      if (got.notes.length) report.list_note = got.notes.slice(0, 2).join('; ');
      const matched = []; const elsewhere = [];
      for (const j of rows) {
        const m = pagesForRow(j, index);
        if (!m.by) { report[index.urls.length ? 'no_page' : 'list_unread']++; elsewhere.push(j); continue; }
        report[`matched_by_${m.by}`]++;
        matched.push({ j, urls: m.urls, by: m.by });
      }
      // The certain pages first, then the rows only a title nominates: when time runs out it runs out on the guesses.
      return { matched: matched.sort((a, b) => (a.by === 'title') - (b.by === 'title') || a.urls.length - b.urls.length), elsewhere };
    },
    /** Ask the matched rows' pages in turn. `onText(row, out)` puts the text on the row. Returns the rows that still have none. */
    async readAll(matched, onText) {
      const left = [];
      for (const m of matched) {
        const out = report.stopped ? { ended: 'out_of_time' } : await readRow(m);
        if (out.text) { report.filled++; onText(m.j, out); } else { report[out.ended]++; left.push(m.j); }
      }
      return left;
    },
  };
}

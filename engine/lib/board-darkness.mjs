/**
 * Dark boards: the one definition of why a board did not answer, what that must never destroy, how long it has been dark, and
 * what to try next (docs/45-dark-boards.md; owner ruling 2026-12-19: "having a board dark is not acceptable, be robust to it").
 *
 * Pure functions, no network and no clock (the caller passes `now`), so the suite proves them with plain objects.
 *
 * What "robust" means here, and it is not "every board always answers" (an employer can decline, a vendor can fall over):
 *   1. A dark board NEVER removes rows. Rows stay, with how long since the last good read. (`holdPolicy`)
 *   2. Every dark board has ONE named cause, and the cause says who can fix it. (`classifyDark`)
 *   3. A fleet-wide failure is one vendor outage, named once, not thousands of employer problems. (`fleetVerdicts`)
 *   4. Every dark board has an ordered list of OTHER routes to try, each recorded as tried or not. (`ALTERNATES`, `nextRoutes`)
 *   5. When the vendor answers again the oldest-dark boards are read first, inside the politeness floor. (`resumeQueue`)
 *   6. How dark the whole estate is, is a number with an age, not a feeling. (`summarize`)
 */

/** The causes, in the order a board is tested against them. */
export const CAUSE = Object.freeze({
  READ: 'read',                       // answered with rows or an honest empty board
  VENDOR_OUTAGE: 'vendor_outage',     // 5xx, timeout, no connection: the hiring system is down or unreachable; ours to wait out and probe
  ADDRESS_BLOCK: 'address_block',     // 401/403/429 or a challenge page: the vendor refuses this address or request shape; ours to change within the rules
  EMPLOYER_DECLINED: 'employer_declined', // a real robots.txt Disallow read from a 200 body: final (CLAUDE.md rule 8)
  GONE: 'gone',                       // 404/410/no such host: wrong field or a retired board; suspect OUR field first
  UNPUBLIC: 'not_public',             // the board exists and is not public
  UNKNOWN: 'unknown',
});

const num = v => (Number.isFinite(Number(v)) ? Number(v) : null);

/** A robots reason that came from reading a rule, as opposed to a robots.txt that never answered (a 5xx is NOT a Disallow). */
export const isRealDisallow = reason => /\bDisallow:\s*\S/i.test(String(reason ?? ''));

/**
 * @param {object} e one board's evidence entry ({status, http, error, ...}) in the board sweep's own vocabulary
 * @returns {{dark:boolean, cause:string}}
 */
export function classifyDark(e) {
  const status = e?.status ?? null;
  const http = num(e?.http);
  const err = String(e?.error ?? '');
  if (status === 'read' || status === 'empty' || status === 'quiet') return { dark: false, cause: CAUSE.READ };
  if (status === 'robots_disallowed') {
    // Only a rule actually read from a robots.txt body is the employer's wish. "robots.txt returned HTTP 5xx" is an outage.
    return isRealDisallow(err) || !err ? { dark: true, cause: CAUSE.EMPLOYER_DECLINED } : { dark: true, cause: CAUSE.VENDOR_OUTAGE };
  }
  if (status === 'not_public') return { dark: true, cause: CAUSE.UNPUBLIC };
  if (status === 'not_found') return { dark: true, cause: CAUSE.GONE };
  if (status === 'rate_limited' || (http !== null && [401, 403, 429].includes(http))) return { dark: true, cause: CAUSE.ADDRESS_BLOCK };
  if (status === 'error') {
    if (http !== null && http >= 500) return { dark: true, cause: CAUSE.VENDOR_OUTAGE };
    if (http === null || http === 0 || /timed? ?out|ETIMEDOUT|ECONN|ENOTFOUND|EAI_AGAIN|fetch failed|socket|upstream connect/i.test(err)) return { dark: true, cause: CAUSE.VENDOR_OUTAGE };
    if (http !== null && http >= 400) return { dark: true, cause: CAUSE.ADDRESS_BLOCK };
  }
  return { dark: true, cause: CAUSE.UNKNOWN };
}

/**
 * What a dark board is allowed to destroy. Never rows. Only `gone` may ever be confirmed closed, and only by a second read on
 * another day from another route (never by this function alone; it only says whether closing is even askable).
 */
export function holdPolicy(cause) {
  return {
    keep_rows: true,                       // rows read before the board went dark stay in the lake and the corpus
    show_age: true,                        // every such row carries "last read N days ago", never a bare "open"
    may_close: cause === CAUSE.GONE,       // askable only after a second confirmation on another day (docs/45)
    retry_after_hours: { vendor_outage: 6, address_block: 24, gone: 168, employer_declined: 720, not_public: 720, unknown: 24 }[cause] ?? 24,
    owner_can_fix: cause === CAUSE.ADDRESS_BLOCK || cause === CAUSE.GONE,   // ours to change; the others are waited out or final
  };
}

/**
 * Did this board ever answer? A guessed handle that returns 404 was never a board, so it is not "dark", it is a handle that does
 * not exist (the sweep enumerates tens of thousands of candidates). Evidence of an earlier read: a stored last good read, a name the
 * board gave, rows in the box, or a posting count.
 */
export const everRead = e => !!(e?.last_ok_at || e?.name || (num(e?.in_box) ?? 0) > 0 || (num(e?.postings) ?? 0) > 0 || (num(e?.last_ok_postings) ?? 0) > 0);

/** Whole days between an ISO time and `now` (a Date or ISO string); null when the time is missing. */
export function ageDays(iso, now) {
  const t = Date.parse(iso ?? '');
  const n = now instanceof Date ? now.getTime() : Date.parse(now);
  if (!Number.isFinite(t) || !Number.isFinite(n)) return null;
  return Math.max(0, Math.floor((n - t) / 86_400_000));
}

/**
 * Carry the last good read through a dark probe, so "dark since" survives. Call where a fresh entry replaces a stored one.
 * A good entry sets `last_ok_at` to its own probe time; a dark one keeps the previous `last_ok_at` and `last_ok_postings`.
 */
export function carryLastOk(prev, next) {
  const c = classifyDark(next);
  const out = { ...next };
  if (!c.dark) { out.last_ok_at = next.probed_at ?? null; out.last_ok_postings = next.postings ?? 0; delete out.dark_cause; return out; }
  if (prev?.last_ok_at) { out.last_ok_at = prev.last_ok_at; out.last_ok_postings = prev.last_ok_postings ?? prev.postings ?? 0; }
  else if (prev && !classifyDark(prev).dark) { out.last_ok_at = prev.probed_at ?? null; out.last_ok_postings = prev.postings ?? 0; }
  out.dark_cause = c.cause;
  return out;
}

/**
 * Per hiring system: when most of its boards failed the SAME vendor-side way in one sweep, that is one outage at the vendor.
 * `minBoards` keeps a tiny sample from being called an outage; `share` is the part of that system's attempted boards.
 */
export function fleetVerdicts(entries, { minBoards = 20, share = 0.5 } = {}) {
  const by = new Map();
  for (const e of entries ?? []) {
    const a = e?.ats ?? 'unknown';
    const r = by.get(a) ?? { ats: a, attempted: 0, vendor_outage: 0, address_block: 0 };
    r.attempted++;
    const c = classifyDark(e).cause;
    if (c === CAUSE.VENDOR_OUTAGE) r.vendor_outage++;
    if (c === CAUSE.ADDRESS_BLOCK) r.address_block++;
    by.set(a, r);
  }
  return [...by.values()].map(r => ({
    ...r,
    verdict: r.attempted >= minBoards && r.vendor_outage / r.attempted >= share ? 'vendor_outage'
      : r.attempted >= minBoards && r.address_block / r.attempted >= share ? 'address_block' : 'ok',
  }));
}

/**
 * The OTHER routes to a dark board, per hiring system, in the order to try them. Every route is a hypothesis until a run records
 * it as tried (`tried` in the ledger row), every route is inside the standing rules (robots gate, 8 second gap, no browser
 * identity, no challenge solving, no extra addresses) and none is a way round a Disallow.
 */
export const ALTERNATES = Object.freeze({
  icims: [
    { id: 'icims-sitemap', route: 'the tenant sitemap.xml and per-job pages (one request per requisition)', for: ['vendor_outage', 'address_block'] },
    { id: 'icims-employer-domain', route: "the employer's own careers domain that fronts the tenant (found from the tenant's CNAME or the employer's own careers link), read as that employer's own page", for: ['vendor_outage', 'address_block', 'employer_declined'] },
    { id: 'icims-jsonld', route: "JobPosting markup on the employer's own job pages (already read for other employers by jsonld-feed)", for: ['vendor_outage', 'address_block'] },
    { id: 'icims-canary', route: 'one robots.txt request per 6 hours on a canary tenant; on the first 200 resume the oldest-dark boards first', for: ['vendor_outage'] },
  ],
  workday: [
    { id: 'wd-sitemap-per-job', route: 'the board sitemap, then one per-job cxs request (held_page_confirm)', for: ['address_block', 'vendor_outage'] },
    { id: 'wd-other-site', route: "the tenant's other site names (a registry or sitemap field may be wrong; check the field first)", for: ['gone', 'address_block'] },
    { id: 'wd-employer-domain', route: "the employer's own careers page that embeds the tenant", for: ['address_block', 'vendor_outage'] },
    { id: 'wd-time-spread', route: 'the same request at other times of day and gaps, recorded each time (no-gap doctrine)', for: ['address_block'] },
  ],
  greenhouse: [
    { id: 'gh-other-host', route: 'the other Greenhouse host (boards-api versus job-boards) and the embed form', for: ['gone', 'vendor_outage'] },
    { id: 'gh-field-check', route: 'the board token against the careers page link (a wrong token reads as not found)', for: ['gone'] },
  ],
  lever: [{ id: 'lv-field-check', route: 'the board token against the careers page link, and the EU host', for: ['gone'] }],
  ashby: [{ id: 'ab-field-check', route: 'the board name against the careers page link', for: ['gone'] }],
  smartrecruiters: [{ id: 'sr-company-feed', route: 'the company posting feed and the careers-site groups page', for: ['gone', 'vendor_outage'] }],
  bamboohr: [{ id: 'bb-field-check', route: 'the subdomain against the careers page link', for: ['gone'] }],
  _any: [
    { id: 'any-employer-sitemap', route: "the employer's own sitemap and JobPosting markup (one requisition per request)", for: ['vendor_outage', 'address_block', 'gone'] },
    { id: 'any-retry-spread', route: 'repeat the failed request after a minute, at night and by day in the United States, at a longer and a shorter gap, recording each (docs/43)', for: ['vendor_outage', 'address_block'] },
  ],
});

/** The routes worth trying for this board and cause that the ledger does not already show as tried. `tried` is a Set of route ids. */
export function nextRoutes(ats, cause, tried = new Set()) {
  if (cause === CAUSE.EMPLOYER_DECLINED) return (ALTERNATES[ats] ?? []).filter(r => r.for.includes(cause) && !tried.has(r.id));
  return [...(ALTERNATES[ats] ?? []), ...ALTERNATES._any].filter(r => r.for.includes(cause) && !tried.has(r.id));
}

/**
 * Resume order once a canary answers: oldest-dark first, then the larger board (more postings unlocked per request). Capped so the
 * resume stays inside the politeness floor; the caller says how many requests this run may spend.
 */
export function resumeQueue(entries, now, { limit = 500 } = {}) {
  return (entries ?? [])
    .map(e => ({ e, c: classifyDark(e), age: ageDays(e.last_ok_at ?? e.probed_at, now) }))
    .filter(x => x.c.dark && everRead(x.e) && (x.c.cause === CAUSE.VENDOR_OUTAGE || x.c.cause === CAUSE.ADDRESS_BLOCK))
    .sort((a, b) => (b.age ?? 0) - (a.age ?? 0) || (num(b.e.last_ok_postings ?? b.e.postings) ?? 0) - (num(a.e.last_ok_postings ?? a.e.postings) ?? 0))
    .slice(0, limit)
    .map(x => ({ ats: x.e.ats, token: x.e.token, cause: x.c.cause, dark_days: x.age }));
}

/** The whole estate in one object: counts by cause and by system, rows held behind dark boards, and the oldest dark ages. */
export function summarize(entries, now) {
  const by_cause = {}; const by_ats = {}; let held_postings = 0; const ages = [];
  let not_a_board = 0;
  for (const e of entries ?? []) {
    const c = classifyDark(e);
    const a = (by_ats[e.ats ?? 'unknown'] ??= { boards: 0, dark: 0, by_cause: {} });
    if (c.cause === CAUSE.GONE && !everRead(e)) { not_a_board++; continue; }   // a handle that never answered is not a dark board
    a.boards++;
    if (!c.dark) continue;
    a.dark++; a.by_cause[c.cause] = (a.by_cause[c.cause] ?? 0) + 1;
    by_cause[c.cause] = (by_cause[c.cause] ?? 0) + 1;
    held_postings += num(e.last_ok_postings) ?? 0;
    const age = ageDays(e.last_ok_at, now);
    if (age !== null) ages.push(age);
  }
  ages.sort((x, y) => x - y);
  const pick = q => (ages.length ? ages[Math.min(ages.length - 1, Math.floor(q * ages.length))] : null);
  return {
    boards: (entries ?? []).length,
    dark: Object.values(by_cause).reduce((s, n) => s + n, 0),
    not_a_board, by_cause, by_ats, held_postings,
    dark_age_days: { with_known_last_read: ages.length, median: pick(0.5), p90: pick(0.9), max: ages.length ? ages[ages.length - 1] : null },
  };
}

/**
 * The vendor canary, from Duet round 2 (observed 2026-12-19): a vendor's public status page and its data plane answer different
 * questions, so probe both and decide. iCIMS's status page said nothing was wrong from 24 Nov to 16 Dec; our own scout logs show the
 * Sares Regis iCIMS portal answering 200 on 15 and 16 Dec, so a quiet status page plus a working data plane is "up", and a status
 * page in outage plus a failing data plane is the vendor's, not ours.
 * One request per URL per probe, robots-gated and 8 seconds apart by the caller. Workday has no public status page (not observed).
 */
export const VENDOR_PROBES = Object.freeze({
  // more than one tenant (2026-12-22): one tenant that left iCIMS answers 'fetch failed' for ever and reads as a vendor outage; the vendor is
  // answering when ANY of these answers. The extra tenants each held the cap of 1,500 open rows from the last good read (lake 2026-11-19).
  icims: { status: 'https://statuspage.icims.com/', data: 'https://careers-rambus.icims.com/robots.txt',
    data_alt: ['https://careers-piedmont.icims.com/robots.txt', 'https://jobs-selectmedicalcorp.icims.com/robots.txt'] },
  greenhouse: { status: 'https://status.greenhouse.io/', data: 'https://boards-api.greenhouse.io/v1/boards/zz-probe-nonexistent/jobs' },
  lever: { status: 'https://status.lever.co/', data: 'https://api.lever.co/v0/postings/zz-probe-nonexistent?mode=json' },
  ashby: { status: 'https://status.ashbyhq.com/', data: 'https://api.ashbyhq.com/posting-api/job-board/zz-probe-nonexistent' },
  workday: { status: null, data: 'https://nvidia.wd5.myworkdayjobs.com/robots.txt' },
});

/**
 * The home page of a Statuspage site to `ok` | `outage` | `unknown`. The JSON API is NOT used: those hosts' robots.txt says
 * `Disallow: /api/` (read 2026-12-19) and a Disallow is final for any standing reader. The page carries the overall banner as
 * `page-status status-none|minor|major|critical`; a site without that element (iCIMS) is read by its incident heading.
 * `minor` is not an outage. Anything unreadable is `unknown`, never `ok`.
 */
export function statusFromHtml(html) {
  const t = String(html ?? '');
  const m = /class=["'][^"']*\bpage-status\b[^"']*\bstatus-(none|minor|major|critical)\b/.exec(t);   // a class attribute, never the stylesheet rule of the same name
  if (m) return m[1] === 'none' || m[1] === 'minor' ? 'ok' : 'outage';
  if (/Major Incident|Major System Outage|Major Outage/i.test(t)) return 'outage';
  return 'unknown';
}

/**
 * @param {{status:'ok'|'outage'|'unknown'|'none', data:{http:number|null, error?:string}}} probe
 * A data-plane answer counts as "answering" for any HTTP status below 500 (a JSON 404 for a made-up handle means the API is up).
 */
export function vendorVerdict({ status, data }) {
  const http = num(data?.http);
  const blocked = http !== null && [401, 403, 429].includes(http);                 // the vendor answered, but refused this request: a block, not "up" (first runner run, 2026-12-19: Workday robots.txt answered 429)
  const answering = http !== null && http > 0 && http < 500 && !blocked;
  if (answering) return status === 'outage' ? 'up_despite_status' : 'up';          // resume, longest-dark first
  if (blocked) return 'address_block_suspected';                                    // refused by the vendor whatever its status page says
  if (status === 'outage') return 'vendor_outage';                                  // theirs: wait, probe again
  if (status === 'ok') return 'address_block_suspected';                            // status good, data plane fails from our runners
  return 'down_unexplained';                                                        // no status page (Workday) or unreadable: keep probing, change nothing
}

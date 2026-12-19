/**
 * Workday incremental reading and provenance (docs/36 section 5.2 and 5.4, WP3). Pure functions, one definition each, imported by the
 * sitemap reader (lib/feeds.mjs) and by the held corpus (scout.mjs), so the rule "which page is read now, which row is held and why"
 * cannot be said two ways.
 */

/** A requisition read from its page within this many days is fresh by definition; the sitemap route does not read it again. */
export const WORKDAY_REREAD_DAYS = 7;
/** The page stage of one run gets at most this much wall-clock time, across every cluster. */
export const WORKDAY_PAGE_MINUTES = 15;
/** A sitemap is complete when it lists at least this share of the board's own posting count. */
export const SITEMAP_COMPLETE_SHARE = 0.9;
/** A row read from its page and still short of a description is not asked again for this many days (the page may really be short). */
export const NO_BODY_RETRY_DAYS = 1;
/** After the shared page clock is spent an employer still reads this many pages, so the same employers are never starved every run. */
export const MIN_PAGES_AFTER_CLOCK = 3;

export const HELD_REASONS = ['address_throttled', 'sitemap_incomplete', 'page_budget', 'employer_failed', 'incremental_not_due', 'partial_read'];
/** The reasons that count against freshness (layer 6); `incremental_not_due` is fresh by definition and is reported on its own. */
export const STALE_HELD_REASONS = ['address_throttled', 'sitemap_incomplete', 'page_budget', 'employer_failed', 'partial_read'];

/**
 * Only a complete sitemap may close rows by absence. When the board's posting count is UNKNOWN the sitemap is INCOMPLETE for closures
 * (workday-sitemap.mjs for the harvest says the opposite, and the sweep must not inherit that).
 */
export function sitemapComplete({ entries, expected }) {
  const n = Number(entries), e = Number(expected);
  if (!Number.isFinite(n) || !Number.isFinite(e) || e <= 0) return false;
  return n >= SITEMAP_COMPLETE_SHARE * e;
}

/**
 * Which listed requisitions get their page read this run, in order: new ones first, then rows with no description, then the oldest
 * confirmed. A row confirmed inside WORKDAY_REREAD_DAYS is not due. `stored` is the previous state keyed like the candidates:
 * `{ ats_id, last_confirmed, has_description }`, or absent for a requisition new to the ledger.
 * Returns { order, not_due, new, no_description, due }: `order` is what to read, `not_due` what is fresh, both by candidate index.
 */
export function planPageReads(candidates, storedOf, nowMs, rereadDays = WORKDAY_REREAD_DAYS) {
  const cutoff = nowMs - rereadDays * 864e5;
  const tier = [];
  const notDue = [];
  for (const c of candidates) {
    const st = storedOf(c);
    if (!st) { tier.push({ c, rank: 0, at: '' }); continue; }
    if (st.has_description === false) {
      const seenAt = Date.parse(st.last_confirmed);
      if (Number.isFinite(seenAt) && seenAt >= nowMs - NO_BODY_RETRY_DAYS * 864e5) { notDue.push(c); continue; }
      tier.push({ c, rank: 1, at: String(st.last_confirmed ?? '') }); continue;
    }
    const at = Date.parse(st.last_confirmed);
    if (Number.isFinite(at) && at >= cutoff) { notDue.push(c); continue; }
    tier.push({ c, rank: 2, at: String(st.last_confirmed ?? '') });
  }
  tier.sort((a, b) => a.rank - b.rank || a.at.localeCompare(b.at));
  return {
    order: tier.map(x => x.c), not_due: notDue,
    new: tier.filter(x => x.rank === 0).length, no_description: tier.filter(x => x.rank === 1).length, due: tier.filter(x => x.rank === 2).length,
  };
}

/** One wall-clock budget shared by every cluster's page reads. Starts at the first page, never earlier. */
export function createPageClock(minutes = WORKDAY_PAGE_MINUTES, now = () => Date.now()) {
  let startedAt = null;
  return {
    start() { if (startedAt == null) startedAt = now(); },
    expired() { return startedAt != null && now() - startedAt > minutes * 60000; },
    spentMs() { return startedAt == null ? 0 : now() - startedAt; },
  };
}

/**
 * Why a row is held (carried from the previous corpus because this run did not read it), from the employer's result and the row's last
 * confirmation. Never empty for a held row: an unexplained hold is the silence this exists to remove.
 */
export function heldReasonFor(result, confirmedAt, nowMs, rereadDays = WORKDAY_REREAD_DAYS) {
  const r = result ?? {};
  if (r.ok === false) return (r.transient || r.skipped_for_cooldown || [403, 429, 436].includes(r.status) || /rate limited|skipped:/.test(String(r.error ?? ''))) ? 'address_throttled' : 'employer_failed';
  if (r.read_route === 'held_page_confirm') return 'address_throttled';   // the list and the sitemap were refused; only the pages answered, so every row not confirmed stays throttled
  const viaSitemap = /sitemap/.test(String(r.read_route ?? ''));
  if (r.incremental && viaSitemap) {
    const k = r.counters ?? r.sitemap_route ?? {};
    if ((k.refused ?? 0) + (k.skipped_for_cooldown ?? 0) > 0) return 'address_throttled';   // the pages were asked for and refused: that is a throttle, not a budget
    const at = Date.parse(confirmedAt);
    return Number.isFinite(at) && at >= nowMs - rereadDays * 864e5 ? 'incremental_not_due' : 'page_budget';
  }
  if (r.incremental) return 'incremental_not_due';
  if (r.truncated || r.partial) return /rate limit|refused|retry|not answering|failed mid-fetch/i.test(String(r.truncated_reason ?? '')) ? 'address_throttled' : 'partial_read';
  return 'partial_read';
}

/**
 * One object for the WP3 contract (docs/36 section 6): across every employer read through the sitemap route, what was listed, what was
 * read, what was fresh, what is still to read (the backlog) and what the page stage cost. Counters come from each result's
 * `sitemap_route` (or `counters`); employers that did not use the route are not in it.
 */
export function rollupWorkdayPages(results, spentMs = 0) {
  const t = { employers: 0, sitemap_urls: 0, in_box_listed: 0, pages_read: 0, not_due: 0, new: 0, no_description: 0, due: 0, backlog: 0, refused: 0, skipped_for_cooldown: 0, failed: 0, no_markup: 0, clock_expired_employers: 0, sitemap_complete_employers: 0, page_stage_ms: spentMs };
  for (const r of results ?? []) {
    const c = r?.sitemap_route ?? r?.counters;
    if (!c || c.sitemap_urls === undefined) continue;
    t.employers++;
    t.sitemap_urls += c.sitemap_urls ?? 0; t.in_box_listed += (c.candidates ?? 0) + (c.title_filtered ?? 0);
    t.pages_read += c.pages_read ?? 0; t.not_due += c.not_due ?? 0; t.new += c.new ?? 0; t.no_description += c.no_description ?? 0; t.due += c.due ?? 0;
    t.backlog += c.over_budget ?? 0; t.refused += c.refused ?? 0; t.skipped_for_cooldown += c.skipped_for_cooldown ?? 0; t.failed += c.failed ?? 0; t.no_markup += c.no_markup ?? 0;
    if (c.clock_expired) t.clock_expired_employers++;
    if (r.sitemap_complete) t.sitemap_complete_employers++;
  }
  return t;
}

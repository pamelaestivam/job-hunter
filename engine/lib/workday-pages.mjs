/**
 * The pure reading of a Workday sitemap and job URLs: no network, no board-sweep import (feeds.mjs reads it, and board-sweep imports feeds).
 * One definition for the Market harvest (market/workday-sitemap.mjs re-exports it) and the sweep (feeds.mjs workday._listViaSitemap).
 */
import { classifyLocation, remoteSeatScope } from './geo.mjs';

/**
 * The requisition id at the end of a Workday job URL tail: `_` then an optional letter prefix (joined by `_` or `-`) and a part that starts with a digit.
 * The prefix joined by `_` matters (fixed 2026-12-22): the older pattern took only what followed the last underscore, so `..._REQ_00242859` gave
 * `00242859` while the search interface's own id is `REQ_00242859` (888 more of 139,740 open lake rows now match their stored id; none matched less).
 */
export const WORKDAY_REQ_TAIL = /_([A-Za-z]*[_-]?\d[\w-]*)$/;
/** decodeURIComponent that never throws: a malformed escape in one URL must not end the read of a whole board. */
export const safeDecode = s => { try { return decodeURIComponent(s); } catch { return String(s); } };

/** [{ url, path, slug, req }] from a sitemap body: only /job/ URLs, each once (the xhtml alternates repeat the same job under /en-US/). */
export function parseSitemap(xml, { host = null } = {}) {
  const out = []; const seen = new Set();
  for (const m of String(xml).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
    const url = m[1].replace(/&amp;/g, '&');
    const j = url.match(/^(https:\/\/[^/]+)\/(?:[a-z]{2}-[A-Z]{2}\/)?([^/]+)\/job\/([^/]+)\/([^/?#]+)/);
    if (!j) continue;
    if (host && new URL(j[1]).host !== host) continue;   // an entry on another host is never fetched (red team 2026-11-19)
    const path = `/job/${j[3]}/${j[4]}`; if (seen.has(path)) continue; seen.add(path);
    const req = (j[4].match(WORKDAY_REQ_TAIL) ?? [])[1] ?? null;
    out.push({ url: `${j[1]}/${j[2]}${path}`, path, slug: j[3], req });
  }
  return out;
}

/** The place a slug names, as text the shared classifier reads ("San-Jose-CA" -> "San Jose, CA"). */
export const slugText = slug => safeDecode(slug).replace(/-/g, ' ').replace(/\s+([A-Z]{2})$/, ', $1').trim();

/** Which sitemap entries are worth a page read: a place in her box, a US remote seat, or a slug that hides its places ("2 Locations", "Multiple"). */
export function candidatesFromSitemap(entries) {
  const keep = []; const c = { in_box: 0, remote: 0, multi: 0, skipped: 0 };
  for (const e of entries) {
    const text = slugText(e.slug);
    const g = classifyLocation(text);
    if (g.verdict === 'in_box') { c.in_box++; keep.push({ ...e, why: 'in_box' }); continue; }
    if (/^(\d+\s+locations?|multiple|various|locations?)$/i.test(text) || /\blocations?$/i.test(text)) { c.multi++; keep.push({ ...e, why: 'multi' }); continue; }
    const scope = remoteSeatScope(text);
    if (scope === 'us') { c.remote++; keep.push({ ...e, why: 'remote' }); continue; }
    c.skipped++;
  }
  return { keep, counters: c };
}

/**
 * The part of a Workday job URL that names the requisition, with the host, the locale, the query and a trailing `/apply` removed:
 * `/job/{Place}/{Title}_{REQ}`. The one comparison key between the search interface's `externalPath`, a stored apply link and a
 * sitemap entry, so a requisition read by the sitemap reuses the key the search interface minted for it (docs/39 2.1: 551 of 1,900
 * stored URLs would otherwise get a different key and show twice). Null for a URL that is not a job URL.
 */
export function workdayPathKey(url) {
  const m = String(url ?? '').match(/\/job\/([^/?#]+)\/([^/?#]+)/);
  return m ? `/job/${m[1]}/${m[2]}` : null;
}

/** A readable title from the last path segment (`Product-Marketing-Manager_REQ-123` becomes "Product Marketing Manager"), for the title prefilter only. */
export function titleFromTail(path) {
  const tail = String(path ?? '').split('/').pop() ?? '';
  const t = safeDecode(tail).replace(WORKDAY_REQ_TAIL, '').replace(/-+/g, ' ').trim();
  return t || null;
}

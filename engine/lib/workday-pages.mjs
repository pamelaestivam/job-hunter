/**
 * The pure reading of a Workday sitemap and job URLs: no network, no board-sweep import (feeds.mjs reads it, and board-sweep imports feeds).
 * One definition for the Market harvest (market/workday-sitemap.mjs re-exports it) and the sweep (feeds.mjs workday._listViaSitemap).
 */
import { classifyLocation, namesNoPlace, remoteSeatScope } from './geo.mjs';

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
    if ((text && namesNoPlace(text)) || /\blocations?$/i.test(text)) { c.multi++; keep.push({ ...e, why: 'multi' }); continue; }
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

/**
 * A Workday posting's detail address, read off its own published link (2026-12-25).
 *
 * The reader builds that link as `https://{host}/{site}{externalPath}` and the detail route is `/wday/cxs/{tenant}/{site}{externalPath}`, so the part
 * from `/job/` on IS the handle: 167 of 169 handles her last own sweep stored are exactly that text, and the other two are the same with
 * Workday's own `/apply` on the end. This is not the id-as-handle guess the note in adapterJobFor forbids: nothing is made up, it is the address the
 * employer published and the one she would click. Needed because a row that came through the shared list carries no handle at all (6,569 of
 * 6,569 Workday rows that day), so the second route answered "this row predates ats_handle" for every one of them, and the sweep's own step that
 * asks again for a carried row's missing description asked for none (`held_bodies.no_detail_handle`: 1,829 rows in three regions, `wanted` 0).
 * `workdayPathKey` above is the comparison key of any job URL; this one is an address to send, so the host and the career site must be ours.
 */
export function workdayHandleFromLink(row, company) {
  if (company?.ats !== 'workday') return null;
  let u; try { u = new URL(row.apply_url); } catch { return null; }
  if (u.host.toLowerCase() !== String(company.host ?? '').toLowerCase()) return null;   // a career-site link names no Workday address
  const at = u.pathname.indexOf('/job/');
  if (at < 0) return null;
  // The detail route is built from the registry's career site, so the link must name that same site: on another one the route would answer 404
  // for an open job, which reads as gone. All 6,800 Workday links of the shared list name the registry's site (measured 2026-12-25).
  if (u.pathname.slice(0, at).split('/').pop().toLowerCase() !== String(company.site ?? '').toLowerCase()) return null;
  return u.pathname.slice(at).replace(/\/(?:apply)?\/?$/, '') || null;
}

/** A readable title from the last path segment (`Product-Marketing-Manager_REQ-123` becomes "Product Marketing Manager"), for the title prefilter only. */
export function titleFromTail(path) {
  const tail = String(path ?? '').split('/').pop() ?? '';
  const t = safeDecode(tail).replace(WORKDAY_REQ_TAIL, '').replace(/-+/g, ' ').trim();
  return t || null;
}

/**
 * A Workday inventory row's board token, `tenant|wdN|site`, built from the row's own URL
 * (`https://<tenant>.<wdN>.myworkdayjobs.com/[<locale>/]<site>`). The CSV's `slug` column is `tenant/site`, which drops the
 * shard the reader needs. Anything that is not a myworkdayjobs.com address, or names no site, is null (plan 93 phase 2).
 */
export function workdayTokenFromUrl(url) {
  let u; try { u = new URL(String(url ?? '').trim()); } catch { return null; }
  const m = /^([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com$/i.exec(u.hostname);
  if (!m) return null;
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts.length && /^[a-z]{2}-[A-Z]{2}$/.test(parts[0])) parts.shift();
  if (!parts.length || parts[0] === 'wday') return null;
  return `${m[1]}|${m[2].toLowerCase()}|${parts[0]}`;
}

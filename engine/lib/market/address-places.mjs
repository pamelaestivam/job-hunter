/**
 * address-places.mjs: where a job is, without opening its page (2027-01-02).
 *
 * A site map names a job and not its place, and a page is opened for each new job. On 2027-01-02 41,800 pages were waiting, 15,174 of them Wendy's. Two things say the place sooner:
 *
 * 1. The job's own address, in the two forms that proved right: one that ends in a country written out ("security-officer-new-york-united-states") and one that says country, state, town and the street
 *    number ("delivery-driver-us-nc-indian-trail-6701-old-monroe-rd"). MEASURED on every site with both (run 53239806654): of 2,662 jobs whose page had been read, 2,658 name the same town. Nothing looser
 *    is taken: Aegon's addresses say "united-states/denver" for a job in Philadelphia.
 * 2. Wendy's own search (the request its job page makes) gives ten jobs at a time with their street address: 1,670 answers instead of 16,696 pages.
 */
import { NON_CA_US_STATE } from '../place-words.mjs';
import { decodeEntities } from '../html.mjs';
import { splitAddressWords } from './eightfold-board.mjs';
import { countryName } from './open-boards.mjs';
import { showSlug } from './site-map-boards.mjs';

const US = new Set(['ca', ...NON_CA_US_STATE.filter(x => x.length === 2)]);
/** State codes that are also words ("join-us-in-dallas-1"): an address with one of them says nothing here. */
const ALSO_A_WORD = new Set(['in', 'on', 'or', 'me', 'hi', 'ok', 'as']);
const PROVINCES = new Set(['ON', 'QC', 'BC', 'AB', 'MB', 'SK', 'NS', 'NB', 'NL', 'PE', 'YT', 'NT', 'NU']);
const plain = s => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const show = words => showSlug(words.replace(/ /g, '-'));

/** A job's address -> { title, place } when it says the place beyond doubt, or null. `towns` are the names the lake holds (placeNames). */
export function placeInAddress(url, towns) {
  let parts; try { parts = decodeURIComponent(new URL(url).pathname).toLowerCase().split('/').filter(Boolean).reverse(); } catch { return null; }
  for (const part of parts) {
    const slug = part.replace(/-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, '');
    const m = /^(.+?)-us-([a-z]{2})-([a-z][a-z-]*?)-\d[^/]*$/.exec(slug); if (m && US.has(m[2]) && !ALSO_A_WORD.has(m[2])) return { title: showSlug(m[1]), place: `${showSlug(m[3])}, ${m[2].toUpperCase()}, United States` };
    if (!/-united-(states|kingdom|arab-emirates)$/.test(slug)) continue;
    const s = splitAddressWords(slug, towns); return s.place?.length > 1 && s.title ? { title: show(s.title), place: s.place.map(show).join(', ') } : null;   // the country alone is not a place yet
  }
  return null;
}

const ROAD = /^(road|rd|street|st|avenue|ave|av|boulevard|blvd|drive|dr|highway|hwy|lane|ln|parkway|pkwy|pike|court|ct|circle|cir|way|plaza|square|sq|place|pl|terrace|trail|ctr|loop|expressway|expy|freeway|fwy|turnpike|tpke)$/;
const NOT_A_TOWN = /^(n|s|e|w|ne|nw|se|sw|north|south|east|west|suite|ste|unit|bldg|building|floor|space|lot|extension|ext)$/;
/** "11815 LIVINGSTON ROAD FORT WASHINGTON, MD 20744" -> "Fort Washington, MD, United States". The street and the town run together: the town is what follows the street's last word, or the longest known name at the end. */
export function placeOfStreet(text, towns) {
  const m = /^(.*?)[\s,]*,\s*([A-Z]{2})\b[^,]*$/.exec(String(text ?? '').replace(/\s+/g, ' ').trim()); if (!m) return null; const code = m[2]; if (!PROVINCES.has(code) && !US.has(code.toLowerCase())) return null;
  const w = plain(m[1]).split(' ').filter(Boolean); let town = null;
  const cut = w.findLastIndex((x, i) => i < w.length - 1 && ROAD.test(x)); const rest = cut < 0 ? [] : w.slice(cut + 1);
  if (rest.length && rest.length < 5 && (towns.has(rest.join(' ')) || (!NOT_A_TOWN.test(rest[0]) && !rest.some(x => /\d/.test(x))))) town = rest.join(' ');
  for (let k = Math.min(4, w.length); !town && k; k--) if (towns.has(w.slice(-k).join(' '))) town = w.slice(-k).join(' ');
  const land = countryName(PROVINCES.has(code) ? 'CA' : 'US'); return [town && show(town), code, land].filter(Boolean).join(', ');
}

export const wendysUrl = (host, page) => `https://${host}/wp-content/themes/wendys/get-jobs.php?ajax=1&spage=${page}`;
/** The jobs of one answer of that search: [{ id, title, place }] and how many jobs there are, or null when it is not such an answer. */
export function jobsOfWendys(text, towns) {
  let d; try { d = JSON.parse(text); } catch { return null; } const total = Number(d?.count); if (!Number.isInteger(total) || (typeof d.postings !== 'string' && !(Array.isArray(d.postings) && !d.postings.length))) return null;
  const jobs = [...String(d.postings).matchAll(/href="[^"]*\/job-search\/posting\/[^/"]+\/(\d+)[^"]*"[^>]*>\s*<h4>([^<]*)<\/h4>\s*<address>([^<]*)<\/address>/g)].map(m => ({ id: m[1], title: decodeEntities(m[2]).trim(), place: placeOfStreet(decodeEntities(m[3]), towns) }));
  return { total, jobs };
}

/**
 * The places of the jobs in `want` (numbers), from that search. Pages without one of them are passed over in growing steps (eight at most), and a find behind such a step is followed back, so a later run soon stands
 * where the last one stopped. A job no page shows is left to its own page. A refusal ends it; an answer of "busy" is waited out and asked once more, and five pages lost in a row end it too.
 */
export async function readWendysPlaces(host, want, fetchText, { towns = new Set(), pause = async () => {}, late = () => false, bump = () => {} } = {}) {
  const found = new Map(), seen = new Set(); let last = null, ended = false, lost = 0;
  const ask = async page => {
    seen.add(page); let a = null;
    for (let turn = 0; turn < 2 && !a && !ended; turn++) {
      for (let i = 0; i < (turn ? 10 : 1); i++) await pause(); if (late()) { ended = true; return 0; }
      const r = await fetchText(wendysUrl(host, page), { listOnly: true }); bump('happydance_search_pages'); a = r.status === 200 ? jobsOfWendys(r.text, towns) : null;
      if ([401, 403, 429].includes(r.status) || r.robots === 'disallowed') { ended = true; bump('happydance_search_refused'); }
    }
    if (!a) { bump('happydance_search_lost'); if (++lost >= 5) ended = true; return 0; } lost = 0; last = Math.ceil(a.total / 10);
    let n = 0; for (const j of a.jobs) if (j.place && j.title && want.has(j.id) && !found.has(j.id)) { found.set(j.id, { title: j.title, places: [j.place] }); n++; } return n;
  };
  for (let page = 1, step = 1; found.size < want.size && !ended && (last === null || page <= last);) {
    const n = await ask(page); if (!n) { page += step; step = Math.min(step * 2, 8); continue; }
    for (let back = page - 1; step > 1 && back > 0 && !seen.has(back) && !ended; back--) if (!await ask(back)) break;
    step = 1; do page++; while (seen.has(page));
  }
  // A stretch shorter than a step was passed over: the pages not seen are read too while that costs less than opening the jobs still wanted one by one.
  for (let page = 1; last !== null && page <= last && !ended; page++) if (!seen.has(page) && want.size - found.size > 0 && want.size - found.size >= (last - seen.size) / 4) await ask(page);
  bump('happydance_search_found', found.size); return found;
}

/**
 * geo.mjs, the commute-box hard gate.
 *
 * The candidate's constraint (<client folder>/08-target-companies.md, candidate-stated 2026-07-27):
 * in-person only, at a company within driving distance of the home named in the box file.
 *
 *   North (East Bay)   → up to Fremont
 *   North (Peninsula)  → up to San Carlos, and NO FURTHER NORTH
 *   South              → to Los Gatos, and NOT via Highway 17
 *   Southeast          → to Morgan Hill, and no further south
 *
 * This is a hard gate, applied BEFORE scoring, exactly like work authorization.
 *
 * Design decisions that matter:
 *
 * 1. No geocoding API. Job feeds emit free-text location strings, and the set of
 *    place names inside a 25-mile box is small and stable. A curated token list is
 *    more accurate here than a geocoder, and it never rate-limits or costs money.
 *
 * 2. Three verdicts, not two. `ambiguous` exists because "United States",
 *    "Bay Area", and "Multiple Locations" are extremely common in big-company
 *    feeds, and silently dropping them would throw away exactly the Cupertino and
 *    Santa Clara reqs we most want. Ambiguous jobs surface in their own reviewable
 *    bucket instead of vanishing.
 *
 * 3. Remote is a rejection, not a bonus. She will not work remote. A remote-only
 *    posting is out of box even though it is "available" from San Jose. A posting
 *    that names an in-box city AND says hybrid/remote-friendly stays in.
 */

import { resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { profileBoxPath } from './paths.mjs';
import { NON_CA_US_STATE, NON_US_COUNTRY, US_HUB_OUTSIDE_CA, normalize } from './place-words.mjs';
export { normalize };

/**
 * THE BOX ITSELF IS DATA (docs/33, second client, 2026-12-11). The four place lists live in the profile's box file,
 * engine/profile/<profile>.box.json (with the reason for every group of places beside it), read
 * here once at import through lib/paths.mjs. The parser below, which decides what a free-text location string means, stays
 * in code and is California-shaped; a second client in the Bay Area changes the lists, not the parser.
 */
const BOX_FILE = profileBoxPath();
const BOX = loadBox(BOX_FILE);
function loadBox(file) {
  let raw;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e) {
    throw new Error(`the commute box file ${file} cannot be read (${e.message}); every profile names its box, there is no default box`);
  }
  const flat = k => {
    if (!Array.isArray(raw[k])) throw new Error(`${file}: "${k}" must be a list of {why, places} groups`);
    const out = raw[k].flatMap(g => g.places ?? []);
    if (out.some(p => typeof p !== 'string' || p !== p.toLowerCase().trim() || !p)) throw new Error(`${file}: "${k}" holds a place that is not a lowercase name`);
    return Object.freeze(out);
  };
  const box = { in_box: flat('in_box'), campus_or_district: flat('campus_or_district'), out_of_box: flat('out_of_box'), extension: flat('extension') };
  return Object.freeze(box);
}

/**
 * A box with no towns refuses the first QUESTION about a place, not the import. A new client's workspace has no towns until intake, and
 * until 2026-12-24 the throw at import took down every command that loads the store with it: the opening line of the first session, and
 * the settings command that would have added the first town. No posting is ever sorted by an empty box: every sorter starts here.
 */
function requireTowns() {
  if (!BOX.in_box.length) throw new Error(`${BOX_FILE}: an empty in_box would put every posting out of the box; name the towns first`);
}

/** Cities and place-names inside the box. Lowercase, no punctuation. */
const IN_BOX = BOX.in_box;

/**
 * Places explicitly OUTSIDE the box that feeds commonly emit. Listed so an out-of-box match is a positive assertion rather
 * than "we didn't recognise it", which keeps the ambiguous bucket honest and small. The groups and why each was added
 * (Southern California, north of San Carlos, countries) are in the box file.
 */
const OUT_OF_BOX = BOX.out_of_box;

/**
 * THE EXTENDED BOX. Opt-in per search, never the default. The coach, 2026-10-11:
 *
 *   "create an extended-box which would go all the way up to San Francisco, that would include
 *    multiple companies which are currently out of our normal-box. The normal-box should always
 *    be default, extend for a search, only if I ask."
 *
 * So there are TWO boxes and exactly one is ever active in a process. The normal box above is
 * the commute gate CLAUDE.md section 3 item 1 calls hard, and it is what every scheduled
 * workflow, every default tool and every list for the candidate uses. The extended box adds the
 * Peninsula north of San Carlos, up to and including San Francisco, and nothing else: East Bay
 * beyond Fremont, the North Bay and Santa Cruz stay out, because the ask named San Francisco.
 *
 * HOW IT IS SELECTED, and why it cannot leak. The box is a property of the PROCESS, set by the
 * environment variable YOUWORK_BOX=extended before this module loads. Nothing in the tree sets
 * it except `.github/workflows/extended-scout.yml`, which runs the whole scout against its own
 * data directory (data/extended/), so an extended run can never write the default corpus. This
 * module enforces that itself, below: extended mode with no separate YOUWORK_DATA_DIR throws at
 * import, which kills any process (scout, rerender, kpi, a typo in a workflow) before it can
 * touch data/. Any value of YOUWORK_BOX other than the two names throws too, so a misspelling
 * can never quietly fall back to a box she did not ask for.
 *
 * Every consumer already goes through classifyLocation, so one switch here moves the pre-fetch
 * slug filter, the post-fetch gate, the census, the Workday facet matcher and the stated-office
 * check together. That is the point of keeping a single definition (CLAUDE.md gate 3).
 *
 * Places listed here that are also real places elsewhere (Belmont MA, Brisbane AU, San Mateo
 * Costa Rica) are protected by the same non-California qualifier test the core box uses, plus
 * a small extension-only list for the Australian state codes that test does not know.
 */
const EXTENSION = BOX.extension;

/** Extension homonyms the shared qualifier lists do not catch. Only consulted in extended mode. */
const EXTENSION_FOREIGN = /,\s*(?:qld|queensland|nsw|vic|au|nz)(?:[^a-z0-9]|$)/;

export const BOX_NAMES = ['normal', 'extended', 'remote'];
const RAW_BOX = process.env.YOUWORK_BOX;
if (RAW_BOX !== undefined && RAW_BOX !== '' && !BOX_NAMES.includes(RAW_BOX)) {
  throw new Error(`YOUWORK_BOX="${RAW_BOX}" is not a box. Use "normal" (the default), "extended" or "remote"; `
    + 'an unrecognised value is refused rather than read as one of them.');
}
export const BOX_MODE = RAW_BOX === 'extended' ? 'extended' : RAW_BOX === 'remote' ? 'remote' : 'normal';

if (BOX_MODE === 'extended' || BOX_MODE === 'remote') {
  const repoData = resolve(fileURLToPath(new URL('../../data', import.meta.url)));
  const dir = process.env.YOUWORK_DATA_DIR;
  if (!dir || resolve(dir) === repoData) {
    throw new Error(`YOUWORK_BOX=${BOX_MODE} refuses to run against the real data/ directory. `
      + `The ${BOX_MODE} box is a separate corpus: set YOUWORK_DATA_DIR to its own directory `
      + `(data/${BOX_MODE} in the workflow) so the default corpus cannot be written by a ${BOX_MODE} run.`);
  }
}

const EXTENDED = BOX_MODE === 'extended';
const REMOTE = BOX_MODE === 'remote';
const ACTIVE_IN_BOX = EXTENDED ? [...IN_BOX, ...EXTENSION] : IN_BOX;
const ACTIVE_OUT_OF_BOX = EXTENDED ? OUT_OF_BOX.filter(p => !EXTENSION.includes(p)) : OUT_OF_BOX;

/** Tokens that indicate a remote posting. She will not work remote. */
const REMOTE_TOKENS = [
  'remote', 'work from home', 'wfh', 'anywhere', 'distributed', 'virtual',
  'home based', 'home-based', 'telecommute', 'fully remote', 'remote first',
  'remote-first',
];

/** Tokens that mean "we did not actually say where", these go to review, not the bin. */
const VAGUE_TOKENS = [
  'united states', 'usa', 'us', 'u s', 'multiple locations', 'various',
  // Bare "2 Locations" / "Location" names no place at all. It has to stay in review: rule 5
  // below reads "no United States marker" as a foreign posting, and a string with no place
  // name in it is an UNSTATED location, not a foreign one.
  'locations', 'location',
  'bay area', 'san francisco bay area', 'california', 'ca', 'north america',
  'americas', 'nationwide', 'flexible', 'tbd', 'to be determined', 'onsite',
  'on site', 'on-site', 'hybrid', 'field', 'unspecified',
];

/**
 * Whether a location names no place at all: an empty field, or the count a hiring system writes for a job with several offices ("41 Locations").
 * Only the job's own page names them, so a row like this waits for that read and keeps what an earlier read said (lib/outage.mjs carryHeldPlaces).
 * "United States" names one, vague as it is.
 */
const NO_PLACE = /^(?:\d+\s+locations?|(?:multiple|various)(?:\s+locations?)?|locations?)$/i;
const placeParts = raw => [raw].flat().flatMap(p => String(p ?? '').split(/[|;]/)).map(p => p.trim()).filter(Boolean);
export const namesNoPlace = raw => placeParts(raw).every(p => NO_PLACE.test(p));

/**
 * How many offices a location counts ("3 Locations" is 3, `exact`; "Multiple" and "Various" say at least 2) and how many it names. Names are
 * counted as given, repeats included: a bank's detail record names Salinas three times for three branches, and its list counts all three
 * (measured 2026-12-25: 10 entries, 9 different, for "10 Locations"; 18 entries, 14 different, for "18 Locations").
 */
export function officeCount(raw) {
  const parts = placeParts(raw), counts = parts.filter(p => NO_PLACE.test(p));
  const numbers = counts.map(p => Number(/^\d+/.exec(p)?.[0] ?? (/^(?:multiple|various)/i.test(p) ? 2 : 1)));
  return { counted: Math.max(0, ...numbers), exact: counts.some(p => /^\d/.test(p)), named: parts.length - counts.length };
}

/**
 * Whether a location leaves offices unnamed: it names none, or fewer than it counts. A Workday job PAGE names the first office only; its detail
 * route names them all. Measured 2026-12-25 on feed run 51846420357: 67 of the 111 jobs Capital One's own site offers in San Jose or Santa Clara
 * were dropped because their page named New York (R1007059: "3 Locations", page New York, detail route New York, McLean and San Jose).
 */
export const officesUnnamed = raw => { const { counted, named } = officeCount(raw); return named === 0 || counted > named; };

/**
 * What a row says of its offices once a read has named some. A read of all of them (`complete`) that accounts for the count replaces it, and
 * whatever one office a page had put beside it. Any other read is added to what is there, and while the count stays above the names
 * classifyLocation answers "unclear", never "outside".
 */
export function joinPlaces(known, named, { complete = false } = {}) {
  const names = [named].flat().filter(Boolean), { counted } = officeCount(known);
  return complete && counted && names.length >= counted ? names : [...new Set([known, names].flat())].filter(Boolean);
}

/**
 * A job's offices as far as any run has read them: what this run says, or an earlier run's names where this one leaves offices unnamed and that
 * one named more. `settled` is false while the list's count and the names disagree, and then the job's page is worth asking again.
 */
export function fullestPlaces(now, held) {
  const n = officeCount(now), h = officeCount(held), useHeld = officesUnnamed(now) && h.named > n.named;
  const named = useHeld ? h.named : n.named, count = n.counted ? n : useHeld ? h : n;
  const settled = named > 0 && (count.exact && useHeld ? named === count.counted : named >= count.counted);
  if (!useHeld) return { places: now, held: false, settled };
  const names = [held].flat().filter(p => !namesNoPlace(p)), counts = [n.counted ? now : held].flat().filter(p => p && namesNoPlace(p));
  return { places: [...(settled ? [] : counts), ...names], held: true, settled };
}

/** Tokens that indicate the role is onsite/hybrid, good signal, she wants in-person. */
const ONSITE_TOKENS = ['hybrid', 'on-site', 'onsite', 'on site', 'in office', 'in-office'];

/**
 * Compound region names that CONTAIN an out-of-box city but do not mean that city.
 *
 * "San Francisco Bay Area" is the single most common free-text location on Lever, Ashby
 * and Workable boards, and it is how a Santa Clara employer writes "somewhere around
 * here". Matching the substring "san francisco" inside it classified those reqs
 * out_of_box and dropped them silently, the exact opposite of the intent, since
 * VAGUE_TOKENS already lists the phrase. These are neutralised before city matching so
 * the region falls through to the ambiguous bucket and gets a human eye.
 */
const REGION_PHRASES = [
  'san francisco bay area', 'sf bay area', 'greater bay area', 'bay area',
  'northern california', 'norcal', 'west coast',
];

/**
 * A place is only in the box if it is the CALIFORNIA one.
 *
 * Every in-box city name has a homonym somewhere else: San Jose (Costa Rica), Newark
 * (New Jersey), Sunnyvale (Texas), Shoreline (Washington), Fremont (Ohio, Nebraska),
 * Saratoga (New York). Without this, "Newark, NJ" scored as an in-box role and sent her
 * to a job 2,900 miles away. A non-California qualifier in the same fragment revokes the
 * in-box match for that fragment.
 *
 * Matched after a comma, which is how every ATS writes "City, ST" and "City, Country".
 */
/* The lists themselves are engine/lib/place-words.mjs: states and countries kept apart on purpose, the reason is written there. */
/** Everything that revokes an in-box homonym: a wrong state or a foreign country alike. */
const NON_CA_QUALIFIER = [...NON_CA_US_STATE, ...NON_US_COUNTRY];

/**
 * A fragment written as a non-California United States state on its own, with or without a city: "tx, united states", "nm, us",
 * "il-rosemont", "fl-tampa", "mi, united states". The state code comes first or alone, so the trailing-qualifier rule above never sees
 * it. Only a two-letter non-California state code in these exact forms counts (never "co" or "in" inside a longer fragment), and this can
 * only move a posting OUT of the box (plan 93 phase 7, measured on the 2026-11-14 inventory: about 250 unclear rows).
 */
function usStateForm(fragment) {
  const m = /^(?:([a-z]{2})\s*,?\s*(?:us|usa|united states(?: of america)?)|([a-z]{2})-[a-z][a-z .'-]*)$/.exec(String(fragment).trim());
  const code = m?.[1] ?? m?.[2];
  return code && code !== 'ca' && NON_CA_US_STATE.includes(code) ? `${code} (state)` : null;
}

/**
 * Does this fragment carry a qualifier saying the named city is NOT the California one?
 * Only counted after a comma or as a trailing region, which is how ATS feeds format it.
 */
function hasNonCaliforniaQualifier(fragment) {
  for (const q of NON_CA_QUALIFIER) {
    const esc = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`,\\s*${esc}(?:[^a-z0-9]|$)`).test(fragment)) return q;
  }
  // Costa Rican districts that appear INSTEAD of the country: Accenture lists its Costa Rica office as "San Jose, Plaza Real
  // Cariari" (found on the first live run of the Portuguese track, 2026-11-03: a Portuguese-language customer service seat was
  // published in the box). None of these names exists in California, so a fragment naming one beside "San Jose" is San Jose, Costa
  // Rica. This can only move a posting OUT of the box.
  if (/(?:^|[^a-z0-9])(?:costarica|cariari|heredia|escazu|alajuela|curridabat)(?:[^a-z0-9]|$)/.test(fragment)) return 'costa rica';
  return null;
}

/**
 * A qualifier written as its OWN SEGMENT, before or around the city rather than after a comma.
 *
 * Measured 2026-12-24 on the facet catalogues of the feed run 51650332712: "OH - Fremont", "TX - Sunnyvale", "DE - Newark",
 * "US - Newark - DE", "USA - New Jersey - Newark", "US-DE-Newark" and "Costa Rica, San Jose" all classified IN the box, because the
 * comma rule above only sees a qualifier that FOLLOWS the city. A segment is a part between commas or spaced dashes, plus the compact
 * Workday form "us-de-newark"; it counts only when the WHOLE segment is a state code, a state name or a country name, so "In-Office",
 * "Office - USA - CA - Headquarters" and a three-letter code such as "pan" never count. This can only move a fragment OUT of the box.
 */
// New York and Washington are cities as often as states: "New York, San Francisco, Seattle, Remote" is a list of offices (Stripe, measured
// 2026-12-24), so as a whole segment they never revoke; the comma rule above still reads "Newark, New York".
const CITY_NAMED_STATES = new Set(['new york', 'washington']);
const SEGMENT_QUALIFIER = new Set([...NON_CA_US_STATE, ...NON_US_COUNTRY.filter(c => c.length > 3)].filter(q => !CITY_NAMED_STATES.has(q)));
const STATE_CODE = new Set(NON_CA_US_STATE.filter(q => q.length === 2));
function qualifierSegment(fragment) {
  const f = String(fragment).trim();
  // A zip ENDING the fragment outside California's range (90000 to 96199) is another state's: White Cap lists "Woodside_11377" (normalised
  // to "woodside 11377"), Woodside, Queens (review 2026-12-24). Only at the end: a five-digit house number starts a street address.
  const zip = /(?:^|[^0-9a-z])(\d{5})$/.exec(f);
  if (zip && (Number(zip[1]) < 90000 || Number(zip[1]) > 96199)) return `zip ${zip[1]}`;
  const compact = /^(?:us|usa)-([a-z]{2})-/.exec(f);
  if (compact && compact[1] !== 'ca' && NON_CA_US_STATE.includes(compact[1])) return compact[1];
  const segs = f.split(/\s*,\s*|\s+-\s+/).map(x => x.trim()).filter(Boolean);
  // A California segment says which state the city is in, whatever else the label carries ("Sunnyvale, CA - Georgia").
  if (segs.some(x => x === 'ca' || x === 'california')) return null;
  for (let i = 0; i < segs.length; i++) {
    const x = segs[i];
    if (!SEGMENT_QUALIFIER.has(x)) continue;
    // A two-letter code counts only where a state is written, first ("OH - Fremont") or right after the country ("US - Newark - DE");
    // elsewhere it is a site code: "Santa Clara : Building A - SC", "Palo Alto - PA", "San Jose - HQ - DE" (review 2026-12-24).
    if (STATE_CODE.has(x) && !(i === 0 || ['us', 'usa', 'united states'].includes(segs[i - 1]) || (i === segs.length - 1 && ['us', 'usa'].includes(segs[0])))) continue;
    return x;
  }
  return null;
}

/**
 * An in-box word inside a property or campus NAME, when the fragment names a different city.
 *
 * Greystar's facets read "Woodside Park, Salinas, CA" and "Shoreline Gateway, Long Beach, CA": the city is the segment before the
 * California marker, and it is a recognised place outside the box, so "woodside" and "shoreline" there are names, not places
 * (measured 2026-12-24). Only this exact shape: exactly three comma segments, the last a California marker, the one before it an
 * out-of-box place with no in-box name of its own, and every in-box hit in the first segment, which is more than a bare city name.
 * This can only move a fragment OUT.
 * "Saratoga Springs" is New York's, never Saratoga.
 */
const CA_MARKER = new Set(['ca', 'california', 'ca usa', 'ca, usa', 'ca - usa']);
function propertyNameCity(frag, inBoxHits) {
  if (!inBoxHits.length) return null;
  const segs = String(frag).split(/\s*,\s*/).map(s => s.trim()).filter(Boolean);
  // Exactly three: "Redwood City, CA, United States, San Francisco, CA" is two offices, not a name (battery, 2026-12-24).
  if (segs.length !== 3 || !CA_MARKER.has(segs[2])) return null;
  const [name, city] = segs;
  if (matchList(city, ACTIVE_IN_BOX).length || !matchList(city, ACTIVE_OUT_OF_BOX).length) return null;
  // A bare city name in the first segment is a list of two cities ("Sunnyvale, Salinas, CA"), never a name.
  if (inBoxHits.includes(name)) return null;
  return inBoxHits.every(h => matchList(name, [h]).length) ? city : null;
}
/**
 * A job offered in "California" AND in other states. "California" alone goes to review; beside "Texas" it used to be out, as if the Texas option
 * took the California one away (2026-12-27: Proofpoint's Senior Product Marketing Manager, "California, New York, Washington, Texas,
 * Massachusetts, Utah", open and in no list; 199 open jobs in the market database). True only when a whole fragment is the state or a Bay Area
 * phrase and every other fragment is POSITIVELY in another state or country, so "California | San Francisco" (the city's own state) and a place
 * nobody recognises keep the old answer. The verdict it gives is review, never in the area.
 */
const COUNTRY = '(?:us|usa|u s|u s a|united states|united states of america)';
const ACROSS_CALIFORNIA = new RegExp(`^(?:all|any|statewide)?[\\s,-]*${COUNTRY}?[\\s,-]*(?:california|(?:san francisco |sf |greater )?bay area|northern california|norcal)[\\s,-]*(?:${COUNTRY}|ca)?$|^us-ca$`);
const COUNTRY_SUFFIX = new RegExp(`[\\s,-]+${COUNTRY}$`);
const NAMES_NO_OFFICE = new RegExp(`^(?:${COUNTRY}-?|hybrid|onsite|on-site|on site)$`);
const ELSEWHERE_NAMES = new Set([...NON_CA_US_STATE.filter(s => s.length > 2), ...NON_US_COUNTRY.filter(c => c.length > 3), ...US_HUB_OUTSIDE_CA]);
function offeredAcrossCalifornia(fragments) {
  let across = false;
  for (const f of fragments) {
    if (ACROSS_CALIFORNIA.test(f)) { across = true; continue; }
    if (NAMES_NO_OFFICE.test(f)) continue;
    if (/(?:^|[^a-z])(?:ca|california)(?:[^a-z]|$)/.test(f)) return false;
    const bare = f.replace(COUNTRY_SUFFIX, '');   // "massachusetts, united states"
    if (!(ELSEWHERE_NAMES.has(bare) || /^us-[a-z]{2}(?:-|$)/.test(f) || hasNonCaliforniaQualifier(f) || usStateForm(f) || qualifierSegment(f))) return false;
  }
  return across;
}
const HOMONYM_PHRASES = ['saratoga springs', 'berkeley heights'];

/**
 * A street that is named after a city is not that city.
 *
 * Mercor's board lists its office as "Mercor HQ, 181 Fremont Street". That is a San Francisco
 * street, and the matcher below read the word "Fremont" as the East Bay city, so a San Francisco
 * employer classified IN the normal box (work-ledger row `geo-street-name-as-city`). San Francisco
 * is the one place the commute box is defined to exclude, so this is the gate failing open at its
 * most important boundary.
 *
 * The guard removes a CITY name from a fragment when the very next word is a street suffix:
 * "fremont street", "mountain view ave", "santa clara blvd". Three decisions, each on purpose:
 *
 *  - Only CITY names are guarded. Campus and district tokens (shoreline, moffett park, warm
 *    springs, redwood shores, stanford, alviso, coyote valley, santana row, ...) are on the list
 *    precisely because feeds emit them INSTEAD of a city, and "Shoreline Blvd" or "Warm Springs
 *    Boulevard" really is where that token says. They keep their old behaviour.
 *  - Suffixes split in two. Street, avenue, boulevard, road, drive, lane, parkway, highway and
 *    their abbreviations only ever mean a street, so they always guard. Way, court, place,
 *    circle, square, plaza, terrace and loop are also ordinary words in a location string
 *    ("Palo Alto Square", "Santa Clara Plaza"), so they guard only after a house number.
 *  - Only the street NAME is removed. "181 Fremont Street, Fremont, CA" still finds the real
 *    Fremont after the comma, and "500 Howard Street, San Francisco" still finds San Francisco.
 *    A fragment left with no city at all is AMBIGUOUS (a human eye), never out of box: a bare
 *    street address says nothing about which city it is in, and rule 5 would otherwise read the
 *    missing United States marker as a foreign posting.
 *
 * Measured against the location battery (engine/test/fixtures/geo-battery.json) before it landed:
 * the default box changes verdict only on bare street addresses (engine/test/suites/wp-0-8-defects.mjs).
 */
const CAMPUS_OR_DISTRICT = new Set(BOX.campus_or_district);
const STREET_STRONG = 'street|st|avenue|ave|boulevard|blvd|road|rd|drive|dr|lane|ln|parkway|pkwy|highway|hwy|expressway|expy';
const STREET_WEAK = 'way|court|ct|place|pl|circle|cir|square|sq|plaza|plz|terrace|ter|loop';
// ACTIVE_IN_BOX, not IN_BOX: in the extended box "100 Millbrae Avenue" is a street too.
const GUARDED_CITIES = ACTIVE_IN_BOX.filter(p => !CAMPUS_OR_DISTRICT.has(p))
  .sort((a, b) => b.length - a.length)
  .map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');
const STREET_NAME_RE = new RegExp(`(^|[^a-z0-9])(?:${GUARDED_CITIES})\\s+(${STREET_STRONG}|${STREET_WEAK})(?![a-z0-9])`, 'g');
const STREET_STRONG_RE = new RegExp(`^(?:${STREET_STRONG})$`);
const HOUSE_NUMBER_BEFORE = /(?:^|[^a-z0-9])\d+[a-z]?(?:\s+[a-z0-9]+){0,2}\s*$/;

/** @returns {{frag: string, streets: string[]}} the fragment with street names removed, and what was removed */
function maskStreetNames(frag) {
  const streets = [];
  const out = frag.replace(STREET_NAME_RE, (whole, lead, suffix, offset) => {
    if (!STREET_STRONG_RE.test(suffix) && !HOUSE_NUMBER_BEFORE.test(frag.slice(0, offset + lead.length))) return whole;
    streets.push(whole.slice(lead.length).trim());
    return `${lead} `;
  });
  return { frag: out, streets };
}

export const VERDICT = {
  IN_BOX: 'in_box',
  OUT_OF_BOX: 'out_of_box',
  AMBIGUOUS: 'ambiguous',
};

/** Split a composite location string into candidate place fragments. */
export function splitLocations(raw) {
  // "Clackamas, OR, US": the word "or" is also this splitter's separator, so the Oregon postal code was cut off as a conjunction and the
  // fragment lost its only qualifier (measured 2026-11-14: Clackamas, Hillsboro, Tualatin and Gresham, about 190 rows, sat unclear).
  // A ", or" that is followed by a country, a separator or the end is the state (NOT one followed by another place: "Fremont, CA, Salem, OR, or Pittsburgh, PA" lists a Fremont office and must stay in the box); spelling it out can only move a posting OUT of the box.
  const norm = normalize(raw).replace(/,\s*or(?=\s*,?\s*(?:us\b|usa\b|united states)|\s*$|\s*\|)/g, ', oregon');
  if (!norm) return [];
  return norm
    .split(/\s*(?:\||;|\/|\bor\b|\band\b|\bplus\b|•|·)\s*/)
    .map(s => s.trim())
    .filter(Boolean);
}

/**
 * Does this fragment contain an in-box place name?
 * Uses word-boundary matching so "san jose" does not match inside "san josé del cabo",
 * and short aliases like "ca" never match on their own.
 */
function matchList(fragment, list) {
  const hits = [];
  for (const place of list) {
    // Multi-word places: plain substring is safe. Single short words need boundaries.
    const re = new RegExp(`(?:^|[^a-z0-9])${place.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[^a-z0-9]|$)`);
    if (re.test(fragment)) hits.push(place);
  }
  return hits;
}

/**
 * THE REMOTE BOX (the coach, 2026-10-22): a third, separate search for seats she can take from home.
 *
 * Her commute box is a hard gate and a remote posting with no in-box office is out of it
 * (CLAUDE.md section 3). The coach ruled that a remote seat at a top or high tier employer is worth
 * showing anyway, in its OWN table and never merged with the in-box one. So this is the same kind of
 * thing the extended box is: a process-wide mode chosen here and nowhere else, run against its own
 * corpus directory, so it cannot write the default corpus.
 *
 * What this mode decides, for a posting that names no in-box city (one that does belongs to the normal
 * corpus and is OUT here, so no requisition is in both tables):
 *
 *   explicit United States remote    IN_BOX, tier 'remote'   "Remote - United States", "US - Remote",
 *                                                            "U.S. (Remote)", "Remote - Georgia",
 *                                                            "US-WA-Remote", "Remote, USA"
 *   remote, country not stated       AMBIGUOUS               a bare "Remote". Scored and flagged; the
 *                                                            /top20 read settles it from the body.
 *   remote in another country        OUT_OF_BOX              "Remote - Japan", "Remote - UK", or a bare
 *                                                            "Remote" whose sibling offices are all abroad
 *                                                            ("Paris, France | Remote")
 *   not remote at all                OUT_OF_BOX
 *
 * Measured on 2026-10-24 over the 29,000 location strings the candidate probes recorded: remote
 * strings are written at least ten ways, and "Remote" is usually one OPTION beside offices, so the
 * scope of a bare "Remote" is read from its sibling fragments before it is called unstated.
 * Hybrid is not remote.
 */
const US_STATE_NAMES = [...NON_CA_US_STATE.filter(s => s.length > 2), 'california'];
const US_STATE_CODES = [...NON_CA_US_STATE.filter(s => s.length === 2), 'ca'];
const FOREIGN_NAMES = NON_US_COUNTRY.filter(c => c.length > 3);
const FOREIGN_REGIONS = ['uk', 'england', 'scotland', 'emea', 'europe', 'european', 'apac', 'asia', 'latam', 'latin america',
  'africa', 'middle east', 'mena', 'anz', 'dach', 'nordics', 'eu', 'london', 'toronto', 'vancouver', 'dublin', 'berlin', 'paris',
  'tokyo', 'sydney', 'singapore', 'bengaluru', 'bangalore', 'mumbai', 'delhi', 'tel aviv', 'sao paulo', 'mexico city',
  'british columbia', 'ontario', 'quebec', 'alberta', 'manitoba', 'saskatchewan', 'nova scotia', 'new brunswick'];   // Salesforce: "British Columbia - Remote" (2026-12-26)
const US_WORDS = ['usa', 'u s a', 'united states', 'u s', 'us', 'america'];

function remoteFragmentScope(frag) {
  if (!/(remote|virtual|work from home|wfh|anywhere|home based|home-based|telecommute)/.test(frag)) return null;
  if (/hybrid/.test(frag)) return null;
  const us = matchList(frag, US_WORDS).length > 0
    || matchList(frag, US_STATE_NAMES).length > 0
    || /(?:^|[^a-z])us-[a-z]{2}(?:[^a-z]|$)/.test(frag)
    || US_STATE_CODES.some(c => new RegExp(`,\\s*${c}(?:[^a-z0-9]|$)`).test(frag));
  const foreign = matchList(frag, FOREIGN_NAMES).length > 0 || matchList(frag, FOREIGN_REGIONS).length > 0;
  if (us) return 'us';
  if (foreign) return 'foreign';
  return 'plain';
}

function officeFragmentCountry(frag) {
  if (/(remote|virtual|work from home|wfh|anywhere|hybrid)/.test(frag)) return null;
  if (matchList(frag, FOREIGN_NAMES).length || matchList(frag, FOREIGN_REGIONS).length) return 'foreign';
  if (matchList(frag, US_STATE_NAMES).length || matchList(frag, US_WORDS).length
    || US_STATE_CODES.some(c => new RegExp(`,\\s*${c}(?:[^a-z0-9]|$)`).test(frag))) return 'us';
  return null;
}

/** Exported so the suite can pin the rule on the strings real boards send. */
export function remoteScope(fragments) {
  const scopes = fragments.map(remoteFragmentScope).filter(Boolean);
  if (!scopes.length) return null;
  if (scopes.includes('us')) return 'us';
  if (scopes.includes('plain')) {
    // A bare "Remote" beside offices takes its country from them: "Paris, France | Remote" is a French
    // remote seat. Only a FOREIGN-only neighbourhood decides it; anything else stays unstated.
    const countries = fragments.map(officeFragmentCountry).filter(Boolean);
    if (countries.length && countries.every(c => c === 'foreign')) return 'foreign';
    // "United States | Remote": a sibling that names the COUNTRY (not a city, which could be one office of
    // many) is the posting saying where the remote seat is.
    const countryNamed = fragments.some(f => !/(remote|virtual|work from home|wfh|anywhere|hybrid)/.test(f) && matchList(f, US_WORDS).length > 0);
    if (countryNamed && !countries.includes('foreign')) return 'us';
    return 'plain';
  }
  return 'foreign';
}

/**
 * Is this posting's location a remote seat, and in which country? Mode-independent: the board sweep (a NORMAL-box process) uses it to
 * count United States remote postings with the same rule the remote box applies (plan 93 phase 6, one definition).
 *
 * @returns {'us'|'plain'|'foreign'|null} 'us' = remote and the posting says United States; 'plain' = remote, country not stated;
 *          'foreign' = remote in another country; null = not a remote posting (or it names an in-box office, which is the normal corpus's).
 */
export function remoteSeatScope(rawLocation) {
  const parts = (Array.isArray(rawLocation) ? rawLocation : [rawLocation]).map(spanishSanJose);
  const joined = parts.filter(Boolean).join(' | ');
  if (!normalize(joined)) return null;
  return remoteScope(splitLocations(joined));
}

const US_OFFICE_CITIES = ['san francisco', 'new york', 'new york city', 'nyc', 'seattle', 'austin', 'boston', 'chicago', 'los angeles', 'denver',
  'atlanta', 'washington', 'washington dc', 'miami', 'dallas', 'houston', 'portland', 'san diego', 'philadelphia', 'pittsburgh', 'raleigh',
  'salt lake city', 'minneapolis', 'detroit', 'nashville', 'phoenix', 'brooklyn', 'santa monica', 'boulder', 'palo alto', 'menlo park'];

/**
 * Decision 2026-11-14 (recommendation adopted at the owner's "execute everything"): a posting whose location list names a United
 * States office BESIDE a bare "Remote", with no foreign office in the list, is a remote seat of a United States employer. Returns the
 * US offices named, or null. It is a weaker signal than a body sentence, so the caller tags the row and never lets it into the apply band.
 */
export function usOfficeBesideRemote(rawLocation) {
  const parts = (Array.isArray(rawLocation) ? rawLocation : [rawLocation]).map(spanishSanJose);
  const fragments = splitLocations(parts.filter(Boolean).join(' | '));
  if (remoteScope(fragments) !== 'plain') return null;
  const offices = fragments.filter(f => !/(remote|virtual|work from home|wfh|anywhere|hybrid)/.test(f));
  if (!offices.length) return null;
  if (offices.some(f => officeFragmentCountry(f) === 'foreign')) return null;
  const us = offices.filter(f => officeFragmentCountry(f) === 'us' || US_OFFICE_CITIES.some(c => new RegExp(`(?:^|[^a-z])${c}(?:[^a-z]|$)`).test(f)));
  return us.length ? us : null;
}

function classifyRemote({ fragments, evaluated, inHits, outHits, remote, onsite }) {
  const base = { matched: [], rejected: [...outHits], remote, onsite, evaluated };
  // The shared feed's remote region (YOUWORK_REMOTE_SCOPE=all) is nobody's search: it keeps a remote seat whatever offices it names, because
  // the feed box is the whole Bay Area (San Francisco included) and each client applies its OWN commute box when it scores the file.
  // Found 2026-12-16: dropping every seat that names a feed-box office left San Francisco plus Remote seats in neither region file
  // (103 of one client's remote rows were in the Bay Area file only, another 200 at remote-only employers the Bay Area region never reads).
  if (inHits.size > 0 && process.env.YOUWORK_REMOTE_SCOPE !== 'all') {
    return { ...base, verdict: VERDICT.OUT_OF_BOX, rejected: [...inHits],
      reason: `names an in-box office (${[...inHits].join(', ')}), so it belongs to the normal corpus and not to this one` };
  }
  const scope = remoteScope(fragments);
  if (scope === 'us') {
    return { ...base, verdict: VERDICT.IN_BOX, matched: ['remote (United States)'], tier: 'remote',
      reason: 'remote, and the posting says United States' };
  }
  if (scope === 'plain') {
    return { ...base, verdict: VERDICT.AMBIGUOUS, tier: 'remote',
      reason: 'remote, country not stated: the posting body decides, so read it before relying on it' };
  }
  return { ...base, verdict: VERDICT.OUT_OF_BOX,
    reason: scope === 'foreign' ? 'remote, but in another country' : 'not a remote posting' };
}

/**
 * A bare, ACCENTED "San José" is the Costa Rican city, not the California one.
 *
 * normalize() strips accents, so "San José" read as San Jose and put a Latin American paid-media seat (sixteen locations:
 * Mexico City, Lima, Bogotá, Asunción ... San José) on the apply band (found 2026-10-27, the board sweep's first scout
 * run). Spanish-language location lists write the accent; US employers write "San Jose, CA", and a US employer that does
 * write the accent writes the state or country too. So the accented form with no California or United States marker in
 * the same string is given the country it almost always means, and the existing homonym rule does the rest.
 * Measured on the 2026-10-27 corpus of 1,192 rows: 2 contain the accented form, one bare (this one), one with ", CA".
 */
const spanishSanJose = p => (typeof p === 'string' && /san\s+jos\u00e9/i.test(p) && !/\b(ca|california|usa|u\.s\.a?|united states|us)\b/i.test(p)
  ? p.replace(/(san\s+jos\u00e9)/i, '$1, Costa Rica') : p);

/**
 * Classify a job's location against the candidate's commute box.
 *
 * @param {string|string[]} rawLocation - one or more location strings from the feed
 * @returns {{verdict: string, matched: string[], rejected: string[], remote: boolean,
 *            onsite: boolean, reason: string, evaluated: string}}
 */
const US_STATE_CODE_BY_NAME = { alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', colorado: 'CO', connecticut: 'CT', delaware: 'DE', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY' };
/**
 * Board location spellings the classifier cannot read as written (measured 2026-12-18 over the lake's 193,267 unclear rows):
 * iCIMS writes "US-NY-Bronx" or "3535 Southern Blvd | US-OH-Kettering" (country, state, city: 73,576 rows), a Canadian portal "CA-AB-Calgary",
 * and "US-DC". Rewritten to the "City, ST" form the classifier reads. A bare two-letter state code ("TX", 1,219 rows) means that
 * state; California alone stays as written because a state-wide "CA" says nothing about the box. Anything else comes back unchanged.
 * One definition, called by the Market's settle step only. It is NOT inside classifyLocation: that changed 77 battery verdicts and the iCIMS dash-form guard (US-NJ-Newark is not Newark, California) in the 2026-12-18 suite, and the sweep's own handling of the dash form is a separate, tested path (ledger row universe-unplaced-location carries the sibling check).
 */
export function normalizeBoardLocation(raw) {
  const s = String(raw ?? '').trim();
  const m = /^(?:.*\|\s*)?(US|CA)-([A-Z]{2})-(.+)$/.exec(s);
  if (m) { const city = m[3].trim(); return m[1] === 'US' ? `${city}, ${m[2]}` : `${city}, ${m[2]}, Canada`; }
  const dc = /^US-(DC)$/.exec(s); if (dc) return 'Washington, DC';
  const onsite = /^(.*?)\s*\|\s*(?:onsite|on-site|unspecified)\s*$/i.exec(s); if (onsite && onsite[1]) return normalizeBoardLocation(onsite[1]);   // 'Calgary, AB | onsite': the work-mode word is a second fragment with no place and made the text ambiguous (remote and hybrid are kept: they say something)
  const st = US_STATE_CODE_BY_NAME[s.toLowerCase().replace(/,?\s*(united states( of america)?|usa)$/, '')]; if (st) return `${st}, United States`;   // 'Illinois', 'Texas, United States': a whole non-California state is outside the box
  if (/^[A-Z]{2}$/.test(s) && s !== 'CA' && US_STATE_CODES.includes(s.toLowerCase())) return `${s}, United States`;
  return s;
}

export function classifyLocation(rawLocation) {
  requireTowns();
  const parts = (Array.isArray(rawLocation) ? rawLocation : [rawLocation]).map(spanishSanJose);
  const joined = parts.filter(Boolean).join(' | ');
  const fragments = splitLocations(joined);
  const evaluated = normalize(joined);

  if (!evaluated) {
    return {
      // In the remote box a posting that names no place says nothing about being remote, so it is out
      // rather than sent to review (the normal box reviews it because it might be in her commute).
      verdict: REMOTE ? VERDICT.OUT_OF_BOX : VERDICT.AMBIGUOUS, matched: [], rejected: [], remote: false,
      onsite: false, reason: REMOTE ? 'no location string, so nothing says the posting is remote' : 'no location string on the posting', evaluated: '',
    };
  }

  const inHits = new Set();
  const outHits = new Set();
  const homonyms = [];
  const streetNames = [];
  for (const raw of fragments) {
    // "San Francisco Bay Area" must not read as a San Francisco posting.
    let frag = raw;
    for (const p of REGION_PHRASES) frag = frag.split(p).join(' bayarearegion ');
    // "181 Fremont Street" is a street, not the city of Fremont (see maskStreetNames).
    const masked = maskStreetNames(frag);
    frag = masked.frag;
    streetNames.push(...masked.streets);

    for (const p of HOMONYM_PHRASES) frag = frag.split(p).join(' otherplace ');
    const fragIn = matchList(frag, ACTIVE_IN_BOX);
    const propertyCity = propertyNameCity(frag, fragIn);
    if (propertyCity) {
      homonyms.push(`${fragIn[0]} (a name in ${propertyCity})`);
      outHits.add(propertyCity);
      continue;
    }
    const qualifier = hasNonCaliforniaQualifier(frag) ?? qualifierSegment(frag)
      ?? (EXTENDED && fragIn.some(h => EXTENSION.includes(h)) && EXTENSION_FOREIGN.test(frag) ? 'australia' : null);
    if (fragIn.length && qualifier) {
      // Newark NJ, San Jose Costa Rica, Sunnyvale TX, the name is ours, the city is not.
      homonyms.push(`${fragIn[0]} (${qualifier})`);
      outHits.add(`${fragIn[0]}, ${qualifier}`);
      continue;
    }
    fragIn.forEach(h => inHits.add(h));
    matchList(frag, ACTIVE_OUT_OF_BOX).forEach(h => outHits.add(h));
    /**
     * A non-California qualifier ON ITS OWN is an out-of-box verdict, not just a revocation.
     *
     * Until now `hasNonCaliforniaQualifier` was consulted only when an in-box city had already
     * matched, so it could take Newark NJ away from her but could say nothing about a fragment
     * with no in-box name in it at all. Measured on the 2026-08-19 run, that left "stamford,
     * connecticut", "heathrow, fl - usa (office)" and every "city, region, XXX" posting sitting
     * in the review bucket as "unrecognised place name". The state or country segment is the
     * part of those strings we DO recognise, and it is dispositive: whatever the city is, it is
     * not in the box. The commute box was fail-open here, and 147 of 175 ambiguous rows on that
     * run were foreign or out-of-state postings arriving with no verdict at all.
     */
    if (!fragIn.length) {
      const soleQualifier = hasNonCaliforniaQualifier(frag) ?? usStateForm(frag) ?? qualifierSegment(frag);
      if (soleQualifier) outHits.add(soleQualifier);
    }
  }

  const remote = REMOTE_TOKENS.some(t => evaluated.includes(t));
  const onsite = ONSITE_TOKENS.some(t => evaluated.includes(t));

  if (REMOTE) return classifyRemote({ fragments, evaluated, inHits, outHits, remote, onsite });

  // 1. Any in-box city wins outright. A multi-site req that includes Sunnyvale is
  //    a Sunnyvale job she can take, regardless of what else it lists.
  if (inHits.size > 0) {
    const result = {
      verdict: VERDICT.IN_BOX,
      matched: [...inHits],
      rejected: [...outHits],
      remote,
      onsite,
      reason: `in-box city named: ${[...inHits].join(', ')}`,
      evaluated,
    };
    /**
     * `tier` exists ONLY in extended mode, so the default box returns exactly the object it
     * always did and no consumer, snapshot or stored row changes shape. 'extension' means every
     * matched place is one the normal box would have rejected; a posting that also names a core
     * city is 'core' because she can take it from the normal box.
     */
    if (EXTENDED) result.tier = [...inHits].every(h => EXTENSION.includes(h)) ? 'extension' : 'core';
    return result;
  }

  // 1b. Offices counted and not named ("3 Locations", New York): none of the named ones is in the area, and nobody has said where the others are.
  const offices = officeCount(rawLocation);
  if (offices.named && offices.counted > offices.named) {
    return {
      verdict: VERDICT.AMBIGUOUS, matched: [], rejected: [...outHits], remote, onsite,
      reason: `names ${offices.named} of its ${offices.counted} offices, none of them in the area, and not where the others are`, evaluated,
    };
  }

  // 2. Remote-only, with no in-box city → out. She will not work remote.
  if (remote) {
    return {
      verdict: VERDICT.OUT_OF_BOX, matched: [], rejected: [...outHits], remote,
      onsite, reason: 'remote posting with no in-box office named', evaluated,
    };
  }

  // 2b. Offered across California and also elsewhere: the other places do not take the California one away.
  if (outHits.size > 0 && offeredAcrossCalifornia(fragments)) {
    return {
      verdict: VERDICT.AMBIGUOUS, matched: [], rejected: [...outHits], remote, onsite,
      reason: 'offered across California as well as elsewhere, with no city given; needs a human eye', evaluated,
    };
  }

  // 3. A named out-of-box city and nothing in-box → out.
  if (outHits.size > 0) {
    return {
      verdict: VERDICT.OUT_OF_BOX, matched: [], rejected: [...outHits], remote,
      onsite, reason: `out-of-box only: ${[...outHits].join(', ')}`, evaluated,
    };
  }

  // 3b. A street address that named no city. The street name coincides with a city we know, so the
  //     address itself says nothing about where it is. Review it; never read it as that city, and
  //     never let rule 5 below call it foreign for lacking a United States marker.
  if (streetNames.length > 0) {
    return {
      verdict: VERDICT.AMBIGUOUS, matched: [], rejected: [], remote, onsite,
      reason: `street address "${streetNames[0]}" names a street, not a city, and no city is given; needs a human eye`,
      evaluated,
    };
  }

  // 4. Vague-but-plausible ("United States", "Bay Area") → review, never a silent drop.
  //    Word-boundary, or "2 Locations" reports its vague token as "ca" (inside "lo-ca-tions").
  const vague = VAGUE_TOKENS.find(t => matchList(evaluated, [t]).length > 0);
  if (vague) {
    return {
      verdict: VERDICT.AMBIGUOUS, matched: [], rejected: [], remote, onsite,
      reason: `location too vague to gate ("${vague}"), needs a human eye`,
      evaluated,
    };
  }

  /**
   * 5. A place that names no UNITED STATES signal at all is not in the box.
   *
   * The commute box is a forty-mile radius inside California, so every posting she can take
   * carries a United States marker somewhere in its location string: an in-box city (rule 1),
   * a US state name or postal code, or the country written out. A string that carries none of
   * those, and that we still could not place, is a foreign posting whatever city it names.
   *
   * This replaces list-growth with structure, and it was measured rather than reasoned. Before
   * it, 175 of 331 published roles carried no location verdict, and the top of that bucket was
   * Kuala Lumpur (42), Bucharest (38), Bangkok (18), Ho Chi Minh City (11) and Hamburg (6), 
   * 118 rows from five cities nobody had thought to enumerate. Enumerating them would have
   * bought one run: the next feed emits Almaty, Istanbul and Kleinmachnow, all three of which
   * were also in that bucket. The review queue exists to catch the Cupertino req hiding behind
   * "United States", and it only works if it is small enough to actually read.
   *
   * The safety property is that this can only fire where rule 1 did not. Every place inside her
   * box is in IN_BOX, so a US city this rule reaches is out of box regardless of whether we
   * recognise its name, and anything carrying a US marker still goes to review untouched.
   */
  const US_MARKERS = ['usa', 'united states', 'u s a', 'america', 'us', 'u s'];
  const hasUsMarker = matchList(evaluated, US_MARKERS).length > 0
    || NON_CA_US_STATE.some(q => matchList(evaluated, [q]).length > 0);
  if (!hasUsMarker && /[a-z]/.test(evaluated)) {
    return {
      verdict: VERDICT.OUT_OF_BOX, matched: [], rejected: [...outHits], remote, onsite,
      /**
       * INFERRED, and it says so. This is the only out-of-box verdict in the file that does not
       * come from a place name we positively recognise, and the difference matters at exactly
       * one call site.
       *
       * A post-fetch caller holds the employer's own full location string, so inferring is
       * right: "kuala lumpur" is a foreign posting and reviewing it wastes her attention. A
       * PRE-FETCH caller holds a mangled URL slug segment, where an unrecognised token may be a
       * campus codename or a truncation, and dropping on it deletes a role nothing can ever
       * report. `selectJobUrls` therefore drops only what is positively ruled out, and this flag
       * is how it tells the two apart without parsing a reason string.
       */
      inferred: true,
      reason: `no in-box city and no United States marker in "${evaluated}", foreign posting`,
      evaluated,
    };
  }

  return {
    verdict: VERDICT.AMBIGUOUS, matched: [], rejected: [], remote, onsite,
    reason: 'unrecognised place name with a US marker, needs a human eye',
    evaluated,
  };
}

/**
 * A company-level pre-filter. If a registry entry declares its only sites are
 * out of box, we can skip fetching it entirely and save the request budget.
 */
/**
 * Is this string a place we RECOGNISE, as opposed to a commute verdict about it?
 *
 * The boq readers find the location field in an unlabelled payload by asking the classifier
 * whether each string is a place, and they used to spell that as "the verdict is not
 * ambiguous". Rule 5 broke that spelling: it rules a string out when it names no in-box city
 * and carries no United States marker, which is true of "Digital Strategy Lead" as much as of
 * "Bucharest", so a job TITLE started reading as a location. An inferred verdict means exactly
 * "no place name was recognised here", so recognition is the flag, not the verdict.
 */
export function isRecognisedPlace(raw) {
  const r = classifyLocation(raw);
  if (r.verdict === VERDICT.AMBIGUOUS) return false;
  return !r.inferred;
}

/**
 * The PRE-FETCH commute predicate: true to keep, and unknown never means no.
 *
 * Exported so scout and its suite share one definition. They were separate copies of the same
 * expression, which is how the two silently diverged the moment `inferred` was added.
 */
export function placeMayBeInBox(raw) {
  requireTowns();
  // A URL slug cannot say whether a posting is remote, so the remote box never drops on one.
  if (REMOTE) return true;
  const r = classifyLocation(raw);
  return r.verdict !== VERDICT.OUT_OF_BOX || !!r.inferred;
}

export function companyHasInBoxSite(company) {
  requireTowns();
  // Every employer in the remote registry qualifies, whatever offices it has.
  if (REMOTE) return true;
  if (!company?.sites?.length) return true; // unknown → fetch and let the job-level gate decide
  return company.sites.some(s => classifyLocation(s).verdict === VERDICT.IN_BOX);
}

/**
 * Does this region label CONTAIN the whole commute box?
 *
 * A different question from `classifyLocation`, and the difference is the point. Classifying
 * asks "may she take this job", where "California" is correctly AMBIGUOUS: it is far too big to
 * promise a commute. This asks "if I filter a job board down to this region, can I lose a role
 * she could have taken", and for California the answer is provably no, because the commute box
 * is a forty-mile radius INSIDE California. Every in-box city is a California city.
 *
 * That asymmetry is what makes a coarse server-side filter safe when a coarse verdict is not.
 *
 * MEASURED COST OF NOT HAVING THIS, 2026-08-21. KLA offers a `State_Province_Region` facet whose
 * values include "California", and the facet matcher required every value to classify IN_BOX.
 * "California" does not, so KLA matched nothing, fell back to reading its board unscoped, and
 * reported 10,266 postings of global demand against 855 read with 6,104 unread past the offset
 * cap: the largest unread pool in the registry, caused by discarding the one filter that would
 * have cut it by an order of magnitude.
 *
 * Deliberately narrow. Only the regions that genuinely enclose the box qualify, so "Arizona" and
 * "Taiwan" are rejected exactly as before, and a value that is neither in-box nor enclosing can
 * never be sent as a scope. The United States qualifies and is much looser than California, so
 * the caller is expected to prefer the tightest enclosure it can find.
 */
const ENCLOSING_REGION = [
  // The state the box sits inside, in the forms an ATS facet writes it.
  //
  // BARE 'ca' IS DELIBERATELY ABSENT. It is the ISO 3166-1 country code for CANADA as well as
  // the USPS abbreviation for California, and this predicate's entire value is a safety claim:
  // "filtering to this region cannot drop a role she could take". Fed a country facet whose
  // descriptors are ISO codes, a bare 'ca' would emit
  //   scope_note: 'scoped to "CA", which CONTAINS the whole commute box'
  // about Canada, asserting the one property that would be false. An ambiguous abbreviation
  // cannot carry an unambiguous guarantee, and the cost of omitting it is one extra unscoped
  // read, against a wrong scope that silently hides her whole board.
  { label: 'california', tightness: 1 },
  { label: 'us-ca', tightness: 1 },
  { label: 'ca-us', tightness: 1 },
  // The country, which encloses the state.
  { label: 'united states', tightness: 2 },
  { label: 'united states of america', tightness: 2 },
  { label: 'usa', tightness: 2 },
  { label: 'us', tightness: 2 },
  // `u s`, because normalize() splits the punctuation out of "U.S." and VAGUE_TOKENS already
  // carries that spelling. Omitting it here was a drift between two lists in one file.
  { label: 'u s', tightness: 2 },
];

/**
 * A tenant writes "the whole of this region" inside a CITY facet, and it reads as a city.
 *
 * Measured 2026-08-23 on HPE. Its `locations` facet is city granular, so every previous run
 * either scoped to an incomplete list of city ids (the 2026-08-19 revert, 66 in-box roles down
 * to 39) or read the global board unscoped (10,614 postings of demand against 1,028 read). Its
 * catalogue also carries the value "All, California, United States of America", which is the
 * statewide bucket written in the city facet's own vocabulary. `enclosesCommuteBox` required an
 * EXACT label match, so that value classified as an ordinary out-of-box city and was discarded.
 *
 * Recognising it is what makes a city-granular facet safe on a tenant that offers one: the
 * statewide id can be sent ALONGSIDE the city ids, facet values are OR-ed, and the resulting
 * scope is a strict superset of the box whatever the city list happens to be missing.
 *
 * Narrow on purpose. Only a leading WILDCARD component is stripped, and every component that
 * survives must itself enclose the box, so "All, Colorado, United States of America" is rejected
 * on Colorado and "Aguadilla, Puerto Rico, Puerto Rico" is rejected on its first component
 * because "aguadilla" is not a wildcard.
 */
const FACET_WILDCARD = new Set(['all', 'any', 'various', 'multiple', 'statewide', 'other']);

export function enclosesCommuteBox(label) {
  requireTowns();
  const n = normalize(label);
  if (!n) return null;
  // Exact match only. A substring test would accept "Baja California" and "Cambridge,
  // Massachusetts, United States", neither of which encloses anything of hers, and the whole
  // safety argument here rests on the region being a strict superset.
  const hit = ENCLOSING_REGION.find(r => r.label === n);
  if (hit) return { encloses: true, tightness: hit.tightness };

  // "All, California, United States of America": a wildcard component followed by a chain of
  // regions that each enclose the box. The tightness of the whole label is the tightest link in
  // that chain, because the label denotes the INTERSECTION of its components.
  const parts = n.split(',').map(p => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  if (!FACET_WILDCARD.has(parts[0])) return null;
  const rest = parts.slice(1);
  const chain = rest.map(p => ENCLOSING_REGION.find(r => r.label === p));
  if (chain.some(link => !link)) return null;
  const tightness = Math.min(...chain.map(link => link.tightness));
  return { encloses: true, tightness, via: 'wildcard_region_path' };
}

/**
 * THE OFFICE THE BODY INSISTS ON, when it is not the office the location field advertises.
 *
 * Found 2026-08-29 by reading a job description rather than by any check. Glean's "Product
 * Manager, Growth" carried location ["San Francisco, CA", "Mountain View, CA (HQ)"], so the
 * classifier matched "mountain view" and returned in_box, and the body said:
 *
 *     "This role is hybrid (4 days a week in our San Francisco office)"
 *
 * San Francisco is out of her box (north of San Carlos, CLAUDE.md section 3 item 1), and the
 * commute box is the one gate that file says never to soften. A location ARRAY often lists an
 * employer's HQ, or every city the req is open in; the sentence in the body is the one that
 * says where the person actually has to be four days a week.
 *
 * MEASURED over the 2026-08-29 corpus before this was written: of 641 in-box rows, 11 state a
 * mandatory office in the body and 3 name a city the classifier would reject. All three are
 * Glean, all three say San Francisco, and all three sat in her referral band ready to be shown.
 * It is deliberately narrow: it reads only sentences that ASSERT a required office, so an
 * "offices in San Francisco, New York and London" boilerplate line cannot fire it.
 *
 * Returns the out-of-box city it found, or null. Null is the overwhelmingly common answer and
 * means "the body said nothing that contradicts the location field", never "in box".
 */
const REQUIRED_OFFICE = [
  // "4 days a week in our San Francisco office", "three days per week in the Seattle office"
  /(?:\d+|one|two|three|four|five)\s*\+?\s*days?\s+(?:a|per)\s+week\s+(?:on-?site\s+)?(?:in|at|from)\s+(?:our|the)\s+([A-Za-z][A-Za-z .'-]{2,28}?)\s+(?:office|hub|campus)/gi,
  // "based in our Chicago office", "located in the Austin office"
  /(?:based|located)\s+(?:in|out\s+of)\s+(?:our|the)\s+([A-Za-z][A-Za-z .'-]{2,28}?)\s+(?:office|hub|campus)/gi,
  // "this role is onsite in San Francisco"
  /on-?site\s+in\s+([A-Za-z][A-Za-z .'-]{2,28}?)(?=[.,;)]|\s+(?:and|or|office|\d)|$)/gi,
];

export function mandatoryOfficeOutOfBox(description) {
  requireTowns();
  const text = String(description ?? '');
  if (!text) return null;
  for (const re of REQUIRED_OFFICE) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      const city = (m[1] ?? '').trim();
      if (!city) continue;
      /**
       * Only a city we RECOGNISE as out of box counts, and recognition is checked SEPARATELY
       * from the verdict. Caught by this function's own test: `classifyLocation(['Zzyzx'])`
       * returns out_of_box, because rule 5 reads a name with no in-box city and no United
       * States marker as a foreign posting. That is right for a location field and wrong here,
       * where the same verdict would evict a role on a word the regex merely happened to
       * capture. An unknown word must never evict a role: the failure mode of guessing here is
       * dropping a job she could have taken, which is worse than showing one she cannot.
       */
      if (!isRecognisedPlace(city)) continue;
      const v = classifyLocation([city]);
      // A town outside the box must be NAMED. Found 2026-12-25: Stryker heads every body "Work Flexibility: Remote or Hybrid or
      // Onsite", the next sentence began "In this remote marketing role", and "remote" alone classed the captured phrase as a
      // recognised out-of-box place, so a Fremont seat left the shared list for every client.
      if (v.verdict === VERDICT.OUT_OF_BOX && v.rejected?.length) return { city, sentence: m[0].trim() };
    }
  }
  return null;
}

/**
 * IS THIS OFFICE NAME, FROM AN EMPLOYER'S OWN LOCATION FILTER, INSIDE THE AREA? (2026-12-26.) Stricter than classifyLocation, because a filter
 * value is sent to the employer and every job it returns counts as asked for. Returns 'yes', 'no', or 'unclear' for a town that other states and
 * countries also have, written with nothing that says California ("Dublin (14)" at KLA is Ireland): never sent, counted by the caller.
 */
const SHARED_TOWN_NAMES = new Set(['dublin', 'newark', 'richmond', 'concord', 'albany', 'union city', 'brentwood', 'lafayette', 'danville']);
export function facetLabelInArea(label, { region = false } = {}) {
  // A list of states and provinces: "San Jose" there is Costa Rica's (TD SYNNEX, 96 jobs taken for San Jose, California until 2026-12-26).
  if (region) return /^\W*(?:(?:united states|usa?|us)\W+)?(?:california|ca)\b/i.test(String(label ?? '')) ? 'yes' : 'no';
  if (/^\W*california\W*$/i.test(String(label ?? ''))) return 'yes';   // jobs whose only place is the state: the gate keeps them as unclear
  const c = classifyLocation(label);
  if (c.verdict !== VERDICT.IN_BOX) return 'no';
  const n = normalize(label);
  if (/(?:^|[^a-z])(?:california|ca)(?:[^a-z]|$)/.test(n)) return 'yes';
  const elsewhere = [...FOREIGN_NAMES, ...FOREIGN_REGIONS, ...US_STATE_NAMES.filter(s => s !== 'california'), 'ireland', 'irl'];
  if (matchList(n, elsewhere).some(p => !c.matched.includes(p))) return 'no';
  return c.matched.every(m => SHARED_TOWN_NAMES.has(m)) ? 'unclear' : 'yes';
}

/** Does an employer's own filter value name a United States remote seat, or a remote seat with no country? "AUS-Remote Location" is neither. */
export function facetLabelRemote(label) {
  if (/^(?!USA?[^A-Za-z])[A-Z]{3}\s*-/.test(String(label ?? '').trim())) return false;
  const scope = remoteSeatScope(label);
  return scope === 'us' || scope === 'plain';
}

export const _internals = { IN_BOX, OUT_OF_BOX, REMOTE_TOKENS, VAGUE_TOKENS, EXTENSION, CAMPUS_OR_DISTRICT, BOX_FILE };

/**
 * Classify location strings in BOTH boxes, without either leaking into this process.
 *
 * The box is a property of the process, so one process cannot hold both. The extended-box
 * candidate work needs exactly that comparison ("does this employer post anywhere in the normal
 * box? does it post in the extension?"), so each box is asked in its own child process. It lives
 * here because this file is the only place allowed to know how the box is selected (CLAUDE.md
 * gate 3; engine/gate.mjs fails the build if another file names the variable).
 *
 * Returns { [place]: { normal: verdict, extended: verdict, tier: 'core'|'extension'|null } }.
 */
/**
 * "In the box" is decided once per process, so a tool that must judge by the extended box starts itself again as an extended process. The scratch data
 * directory is the one classifyAcrossBoxes uses: such a process judges places and never writes a corpus. Returns the exit code.
 */
export function rerunAsExtended(script, args) {
  return spawnSync(process.execPath, [script, ...args], { stdio: 'inherit', env: { ...process.env, YOUWORK_BOX: 'extended', YOUWORK_DATA_DIR: resolve(tmpdir(), 'youwork-classify-extended') } }).status ?? 1;
}

export function classifyAcrossBoxes(places) {
  const unique = [...new Set(places.map(String))];
  const url = new URL(import.meta.url).href;
  const code = `import { readFileSync } from 'node:fs';
    const { classifyLocation } = await import(${JSON.stringify(url)});
    const places = JSON.parse(readFileSync(0, 'utf8'));
    process.stdout.write(JSON.stringify(places.map(p => { const c = classifyLocation(p); return [c.verdict, c.tier ?? null]; })));`;
  const ask = (box) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], {
    input: JSON.stringify(unique),
    env: { ...process.env, YOUWORK_BOX: box, YOUWORK_DATA_DIR: box === 'extended' ? resolve(tmpdir(), 'youwork-classify-extended') : '' },
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  }));
  const normal = ask('normal');
  const extended = ask('extended');
  const out = {};
  unique.forEach((p, i) => { out[p] = { normal: normal[i][0], extended: extended[i][0], tier: extended[i][1] }; });
  return out;
}

/**
 * Is a location-scoped read evidence that an UNRESOLVED location string is inside her box?
 *
 * Only when the facet it was scoped by names her cities (`city`) or her office sites (`site`). A facet at
 * `region`, `state` or `city+enclosing-state` granularity encloses the whole box and far more: the state facet
 * returns every California requisition, so "the employer's own filter returned this" says California and nothing
 * finer (lib/feeds.mjs says as much: that scope "cannot drop an in-box role; lib/geo.mjs still does the precise
 * filtering client-side"). Measured 2026-10-26: HP's Tustin (Orange County) rows were inventoried `in_box` on a
 * region facet, and 280 inventory rows across hp, cadence, kla, equinix, abbott and stryker rested on one.
 * An unknown granularity is not evidence either: the stricter reading is the safe one for a hard gate.
 */
export function scopingIsLocationEvidence(granularity) {
  return granularity === 'city' || granularity === 'site';
}

/** The words a tool prints in front of a command that must run in another box's corpus. Here because this file alone names the variable. */
export const boxPrefix = (box, dir) => (box && box !== 'normal' ? `YOUWORK_BOX=${box} YOUWORK_DATA_DIR=${dir} ` : '');

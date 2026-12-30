/**
 * eightfold-board.mjs: a whole Eightfold board for the job-market database, from the one file of job addresses the employer publishes.
 *
 * WHY. The database had no reader for this system, so employers such as Bayer, Boston Scientific, Eaton and Ericsson were not in it and nothing counted them as
 * missing (2026-12-29). Their search answers ten jobs a page and refuses by count of requests (engine/lib/address-file.mjs); the file is one request a board,
 * under a path every one of these sites allows (`Allow: /careers`).
 *
 * WHAT A ROW IS. The address ends in the title and the place run together ("data-center-technician-denver-colorado-united-states"). Checked against 2,578 jobs whose
 * title and place we hold (Microsoft, NVIDIA, Qualcomm, Micron, Netflix, PayPal): 2,574 addresses are the title followed by one of the job's places, word for
 * word. The two are told apart with the place names the database already holds (`placeNames`); an address that cannot be split keeps every word in its title and
 * names no place, and is counted. Nothing else writes these keys, so a later read with a better split replaces the words of an earlier one.
 */
import { NON_CA_US_STATE, NON_US_COUNTRY } from '../place-words.mjs';
import { parseAddressFile } from '../address-file.mjs';

/** host -> employer. Tenants named in the Common Crawl address index (CC-MAIN-2025-51) or in our registry, that the database holds on no other system. */
export const EIGHTFOLD_BOARDS = Object.freeze({
  'apply.careers.microsoft.com': 'Microsoft', 'jobs.nvidia.com': 'NVIDIA', 'careers.qualcomm.com': 'Qualcomm', 'explore.jobs.netflix.net': 'Netflix', 'paypal.eightfold.ai': 'PayPal',
  'jobs.ericsson.com': 'Ericsson',
  'amdocs.eightfold.ai': 'Amdocs', 'arcadis.eightfold.ai': 'Arcadis',
  'nab.eightfold.ai': 'National Australia Bank', 'bostonscientific.eightfold.ai': 'Boston Scientific', 'britishcouncil.eightfold.ai': 'British Council', 'corteva.eightfold.ai': 'Corteva',
  'deloitte.eightfold.ai': 'Deloitte', 'dsm.eightfold.ai': 'DSM', 'eaton.eightfold.ai': 'Eaton', 'ford.eightfold.ai': 'Ford',
  'fortive.eightfold.ai': 'Fortive', 'infineon.eightfold.ai': 'Infineon',
  'jhu.eightfold.ai': 'Johns Hopkins University', 'johndeere.eightfold.ai': 'John Deere', 'kdrp.eightfold.ai': 'Keurig Dr Pepper', 'kroger.eightfold.ai': 'Kroger', 'lamresearch.eightfold.ai': 'Lam Research',
  'lgcns.eightfold.ai': 'LG CNS', 'mercadolibre.eightfold.ai': 'Mercado Libre', 'mlp.eightfold.ai': 'Millennium', 'mm-group.eightfold.ai': 'MM Group',
  'morganstanley.eightfold.ai': 'Morgan Stanley', 'plexus.eightfold.ai': 'Plexus',
  'ralliant.eightfold.ai': 'Ralliant', 'slb.eightfold.ai': 'SLB', 'starbucks.eightfold.ai': 'Starbucks', 'stmicroelectronics.eightfold.ai': 'STMicroelectronics',
  'symetra.eightfold.ai': 'Symetra', 'trinet.eightfold.ai': 'TriNet', 'ukg.eightfold.ai': 'UKG', 'vale.eightfold.ai': 'Vale', 'vialto.eightfold.ai': 'Vialto Partners',
  'vodafone.eightfold.ai': 'Vodafone',
  // named by public DNS behind the employer's own address (career-hosts run 52537532640, 2026-12-29), each held by no other board of the lake with a job in it
  'lockheedmartin.eightfold.ai': 'Lockheed Martin', 'portal.careers.hsbc.com': 'HSBC', 'jobs.autodesk.com': 'Autodesk', 'careers.mayoclinic.org': 'Mayo Clinic', 'join.sephora.com': 'Sephora', 'jobs.bms.com': 'Bristol Myers Squibb', 'jobs.juniper.net': 'Juniper Networks', 'careers.newyorklife.com': 'New York Life',
  'careers.frontier.com': 'Frontier Communications', 'careers.elcompanies.com': 'The Estee Lauder Companies', 'jobs.dolby.com': 'Dolby', 'jobs.whirlpool.com': 'Whirlpool', 'careers.insight.com': 'Insight Enterprises', 'careers.lumen.com': 'Lumen',
  'jobs.kraftheinz.com': 'Kraft Heinz', 'jobs.cerner.com': 'Cerner', 'careers.kering.com': 'Kering', 'jobs.ccep.com': 'Coca-Cola Europacific Partners', 'careers.atb.com': 'ATB Financial', 'careers.appliedmaterials.com': 'Applied Materials',
  'careers.neom.com': 'NEOM', 'jobs.circana.com': 'Circana', 'careers.oxxo.com': 'OXXO', 'jobs.worley.com': 'Worley', 'careers.premierhealth.com': 'Premier Health', 'careers.fluor.com': 'Fluor', 'jobs.faurecia.com': 'Forvia', 'careers.dpr.com': 'DPR Construction',
  'citi.eightfold.ai': 'Citi', 'hp.eightfold.ai': 'HP', 'costar.eightfold.ai': 'CoStar', 'dexcom.eightfold.ai': 'Dexcom', 'globalfoundries.eightfold.ai': 'GlobalFoundries', 'on.eightfold.ai': 'On', 'curriculumassociates.eightfold.ai': 'Curriculum Associates', 'aarp.eightfold.ai': 'AARP',
  'jobs.softtek.com': 'Softtek', 'careers.stradaglobal.com': 'Strada', 'careers.bimbobakeriesusa.com': 'Bimbo Bakeries USA', 'jobs.uniqagroup.com': 'UNIQA', 'jobs.cbts.com': 'CBTS', 'careers.vizientinc.com': 'Vizient', 'www.careers.teva': 'Teva Pharmaceuticals',
  'libertymutual.eightfold.ai': 'Liberty Mutual Insurance',   // stood below as "held on iCIMS"; iCIMS is offline and the lake had none of its 212 jobs (2026-12-30)
});
/**
 * Tenants not read, because the database already holds the employer's jobs under another system. Compare the COUNTS before adding one here: Citi, HP and CoStar stood in this list while their Workday
 * boards gave 218, 79 and 125 jobs and their own sites listed 2,677, 1,286 and 425 (2026-12-30). A job held on both is written once (own-boards.mjs copiesElsewhere: employer, title, town).
 */
export const EIGHTFOLD_HELD_ELSEWHERE = Object.freeze({
  workday: ['albemarle', 'amgen', 'astrazeneca', 'capitalone', 'chevron', 'desjardins', 'medtronic', 'micron', 'modernatx', 'mtb', 'ngc', 'ptc', 'trimble', 'zebra'],
  greenhouse: ['box', 'hasbro'], jobvite: ['nutanix'], smartrecruiters: ['etihad'],
});
/** Tenants that answered 404 or no address file on the first read (harvest run 52460274329, 2026-12-29): the employer left Eightfold (Bayer and NetApp are on Workday). The lake keeps them as unread boards. */
export const EIGHTFOLD_GONE = Object.freeze({
  '10xgenomics': '10x Genomics', 'akamai': 'Akamai', 'bnymellon': 'BNY', 'netapp': 'NetApp', 'activision': 'Activision', 'bayer': 'Bayer',
  'climate': 'Climate', 'fisherinvestments': 'Fisher Investments', 'gotinder': 'Tinder', 'jba': 'JBA', 'noom': 'Noom', 'aexp': 'American Express',
  'bcg': 'Boston Consulting Group', 'houstonisd': 'Houston ISD', 'microsoftai': 'Microsoft AI', 'nttdata': 'NTT DATA', 'prudential': 'Prudential Financial', 'telekom-deu': 'Deutsche Telekom',
  'zillowgroup': 'Zillow Group',
});
export const eightfoldName = host => EIGHTFOLD_BOARDS[host] ?? null;

/** Puts the boards of the list in the lake, once each, as boards nobody has read yet (`error`, so a run asks them as rechecks). A board already there is not touched. */
export function seedEightfoldBoards(db) {
  const put = db.prepare("INSERT OR IGNORE INTO boards (board, ats, token, status, postings) VALUES (?, 'eightfold', ?, 'error', 0)");
  let added = 0; for (const host of Object.keys(EIGHTFOLD_BOARDS)) added += Number(put.run(`eightfold:${host}`, host).changes);
  return { listed: Object.keys(EIGHTFOLD_BOARDS).length, added };
}

const words = s => { let x = String(s ?? ''); try { x = decodeURIComponent(x); } catch { /* kept as written */ } return x.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); };
const COUNTRY = new Set(['united states', 'united states of america', 'usa', 'us', 'uae', 'uk', 'korea', 'korea republic of', 'south korea', 'armenia', 'turkiye', 'moldova', 'moldova republic of', 'north macedonia', 'republic of north macedonia', 'taiwan', 'malaysia', 'hong kong', 'vietnam', 'thailand', 'indonesia',
  'united arab emirates', 'saudi arabia', 'qatar', 'pakistan', 'bangladesh', 'sri lanka',
  'libya', 'suriname', 'guyana', 'algeria', 'iraq', 'kuwait', 'oman', 'bahrain', 'jordan', 'lebanon', 'cambodia', 'laos', 'myanmar', 'nepal', 'cyprus', 'malta', 'albania', 'bosnia and herzegovina', 'montenegro', 'kosovo', 'belarus',
  'iceland', 'luxembourg', 'uzbekistan', 'kazakhstan', 'azerbaijan', 'mongolia', 'ethiopia', 'cameroon', 'ghana', 'senegal', 'ivory coast', 'angola', 'mozambique', 'tanzania', 'uganda', 'rwanda', 'zambia', 'zimbabwe', 'namibia', 'botswana', 'tunisia', 'sudan',
  'democratic republic of the congo', 'gabon', 'papua new guinea', 'fiji', 'trinidad and tobago', 'palestine', 'brunei', 'macau', 'korea the republic of', ...NON_US_COUNTRY].map(words));
const STATE = new Set(['california', 'ca', ...NON_CA_US_STATE].map(words));
const REGION = x => COUNTRY.has(x) || STATE.has(x);
/** Canada's provinces and territories, two letters. */
const PROVINCE = new Set(['on', 'qc', 'bc', 'ab', 'mb', 'sk', 'ns', 'nb', 'nl', 'pe', 'yt', 'nt', 'nu']);
/** Two-letter country codes some employers write before a town ("tw kaohsiung"); read only with a known town behind them. */
const CODE = { tw: 'taiwan', my: 'malaysia', jp: 'japan', kr: 'korea', cn: 'china', sg: 'singapore', de: 'germany', fr: 'france', at: 'austria', ie: 'ireland', it: 'italy', nl: 'netherlands', il: 'israel', in: 'india', gb: 'united kingdom' };
/** Said beside a place, or instead of a city. */
const BESIDE = new Set(['remote', 'virtual', 'multiple locations', 'multi location']);
/** Names of real towns that are far more often the last word of a job title. */
const TITLE_WORDS = new Set(['lead', 'center', 'centre', 'capital', 'enterprise', 'enterprises', 'commerce', 'media', 'security', 'mobile', 'price', 'industry', 'energy', 'engineer', 'manager', 'analyst', 'intern', 'corporate', 'field', 'global', 'commercial', 'banks', 'support', 'home', 'factory', 'control', 'art', 'data', 'growth', 'design', 'college', 'university']);

/** Is this short text a place, by the names given: "Atlanta, Georgia, United States", "Zürich", "Spain"; not "Deloitte US" and not a department. */
export function isPlaceName(text, towns) {
  const p = String(text ?? '').split(',').map(words).filter(Boolean); const known = x => x.length > 2 && (REGION(x) || BESIDE.has(x) || towns.has(x));
  return p.length > 0 && p.length < 5 && (known(p.at(-1)) || (p.length > 1 && (known(p[0]) || REGION(p.at(-1)))));
}
/** 'plano texas' is a town and its state in one breath, not a town. */
const endsInState = x => { const w = x.split(' '); return w.length > 1 && [1, 2].some(k => k < w.length && w.slice(-k).join(' ').length > 2 && STATE.has(w.slice(-k).join(' '))); };

/** The town names a lake holds, from places written "town, region or country" (or the reverse); a name seen fewer than `min` times is not trusted. */
export function placeNames(db, { min = 5 } = {}) {
  const n = new Map();
  for (const r of db.prepare("SELECT location_raw l, COUNT(*) n FROM postings WHERE location_raw LIKE '%,%' AND board NOT LIKE 'eightfold:%' GROUP BY location_raw").iterate()) {
    for (const one of String(r.l).split(/[|;/]/)) {
      let p = one.split(',').map(words).filter(Boolean); if (p.length < 2 || p.length > 4) continue;
      if (!REGION(p.at(-1))) { if (!REGION(p[0])) continue; p = p.reverse(); }
      for (const x of p.slice(0, -1)) if (!endsInState(x) && x.length > 1 && !/\d/.test(x) && x.split(' ').length <= 4) n.set(x, (n.get(x) ?? 0) + Number(r.n));
    }
  }
  return new Set([...n].filter(([x, k]) => k >= min && !TITLE_WORDS.has(x)).map(([x]) => x));
}

/**
 * The last words when no country is written: a known town with its state's two letters ("andover ma"), a country code with a known town and the building's number
 * ("tw kaohsiung 01 3108"), and, only on a board that writes no countries at all (`townOnly`), a known town by itself ("berlin").
 */
function splitWithoutCountry(w, towns, townOnly) {
  const n = w.length; const at = (end, cut) => { for (let k = Math.min(4, end - 1); k >= 1; k--) { const x = w.slice(end - k, end).join(' '); const r = towns.has(x) ? cut(x, end - k) : null; if (r?.title) return r; } return null; };
  // a province before "ca" is Canada, never California ("sudbury on ca")
  if (n > 3 && w[n - 1] === 'ca' && PROVINCE.has(w[n - 2])) { const r = at(n - 2, (x, i) => ({ title: w.slice(0, i).join(' '), place: [x, w[n - 2], 'canada'] })); return r ?? { title: w.slice(0, n - 2).join(' '), place: [w[n - 2], 'canada'] }; }
  if (n > 2 && w[n - 1].length === 2 && STATE.has(w[n - 1])) { const r = at(n - 1, (x, i) => ({ title: w.slice(0, i).join(' '), place: [x, w[n - 1], 'united states'] })); if (r?.title) return r; }
  let e = n; while (e > 2 && n - e < 3 && /^\d+$/.test(w[e - 1])) e--;
  const coded = e > 2 ? at(e, (x, i) => (i > 1 && CODE[w[i - 1]] ? { title: w.slice(0, i - 1).join(' '), place: [x, CODE[w[i - 1]]] } : null)) : null; if (coded) return coded;
  // the building's number proves the code before it is a country, whether or not this lake knows the town ("kr yongin 03 3259")
  if (e < n) for (let j = e - 2; j > 1 && j >= e - 4; j--) if (CODE[w[j]]) return { title: w.slice(0, j).join(' '), place: [w.slice(j + 1, e).join(' '), CODE[w[j]]] };
  return townOnly && n > 1 ? at(n, (x, i) => ({ title: w.slice(0, i).join(' '), place: [x] })) : null;
}

/** "data center technician denver colorado united states" -> { title, place: ['denver', 'colorado', 'united states'] }; place null when the words do not split. */
export function splitAddressWords(slug, towns, { townOnly = false } = {}) {
  const w = words(slug).split(' ').filter(Boolean); const n = w.length;
  const known = x => REGION(x) || BESIDE.has(x) || towns.has(x);
  // a place is town [region] country, or country [region] [town], with what is said beside it left out of the count
  const isPlace = parts => {
    const p = parts.filter(x => !BESIDE.has(x)); if (!p.length || p.length > 3) return false;
    if (COUNTRY.has(p.at(-1))) return p.length < 3 || !COUNTRY.has(p[0]);
    return COUNTRY.has(p[0]) || (p.length === 2 && STATE.has(p[1]) && p[1].length > 2);
  };
  const cut = (i, parts) => {
    if (i === n) return isPlace(parts) ? parts : null;
    if (parts.length >= 5) return null;
    for (let j = Math.min(n, i + 4); j > i; j--) { const x = w.slice(i, j).join(' '); if (!known(x)) continue; const r = cut(j, [...parts, x]); if (r) return r; }
    return null;
  };
  for (let i = Math.max(1, n - 12); i < n; i++) { const p = cut(i, []); if (p) return { title: w.slice(0, i).join(' '), place: p }; }
  const bare = splitWithoutCountry(w, towns, townOnly); if (bare) return bare;
  // country first and a town this lake has never seen ("israel yokneam"): the last country with one to three words behind it
  for (let i = n - 2; i >= Math.max(1, n - 7); i--) for (let j = Math.min(n - 1, i + 4); j > i; j--) {
    if (n - j > 3 || !COUNTRY.has(w.slice(i, j).join(' '))) continue;
    return { title: w.slice(0, i).join(' '), place: [w.slice(i, j).join(' '), w.slice(j).join(' ')] };
  }
  return { title: w.join(' '), place: null };
}

const SMALL = new Set(['of', 'and', 'or', 'the', 'for', 'to', 'in', 'on', 'at', 'with', 'a']);
const CAPS = new Set(['ai', 'ml', 'hr', 'it', 'ui', 'ux', 'us', 'usa', 'uk', 'uae', 'emea', 'apac', 'ii', 'iii', 'iv', 'vp', 'sap', 'gpu', 'cpu', 'soc', 'asic', 'r', 'd', 'qa', 'crm', 'erp', 'aws', 'sql', 'cad', 'ip']);
const show = (s, caps = CAPS) => s.split(' ').map((x, i) => (caps.has(x) ? x.toUpperCase() : SMALL.has(x) && i ? x : x[0].toUpperCase() + x.slice(1))).join(' ');
const showPlace = p => { const q = COUNTRY.has(p.find(x => !BESIDE.has(x))) && !COUNTRY.has(p.at(-1)) ? [...p.filter(x => !BESIDE.has(x)).reverse(), ...p.filter(x => BESIDE.has(x))] : p; return [...new Set(q)].map(x => (x.length === 2 && REGION(x) ? x.toUpperCase() : show(x))).join(', '); };

/** One board, one request. `towns` comes from the lake the shard reads (placeNames). */
export async function readEightfoldBoard(url, c, fetchText, towns) {
  const r = await fetchText(url);
  if (r.status !== 200 || r.robots === 'disallowed') return r;
  const file = parseAddressFile(r.text);
  if (!file) { c.eightfold_not_a_file = (c.eightfold_not_a_file || 0) + 1; return { ...r, data: null, error: 'the answer is not a file of job addresses' }; }
  // A tenant without jobs of its own answers with Eightfold's own 32 jobs (13 of 117 names asked 2026-12-30: Walmart, Target, Lilly, Humana): not this employer's list.
  if (file.size && !url.startsWith('https://app.eightfold.ai/') && [...file.values()].every(e => e.loc.startsWith('https://app.eightfold.ai/'))) { c.eightfold_not_its_own = (c.eightfold_not_its_own || 0) + 1; return { ...r, data: null, error: "the file lists Eightfold's own jobs, not this employer's" }; }
  const jobs = []; let unsplit = 0; const slugOf = e => /\/job\/\d+-([^?#]*)/.exec(e.loc)?.[1] ?? '';
  // an employer that writes a country on fewer than half of its addresses writes the town alone on the rest
  let countries = 0; for (const e of file.values()) if (splitAddressWords(slugOf(e), towns).place) countries++;
  const townOnly = countries < file.size / 2;
  for (const [id, e] of file) {
    const s = splitAddressWords(slugOf(e), towns, { townOnly }); if (!s.place) unsplit++;
    jobs.push({ id, title: s.title ? show(s.title) : null, place: s.place ? showPlace(s.place) : null, url: e.loc });
  }
  c.eightfold_jobs = (c.eightfold_jobs || 0) + jobs.length; c.eightfold_place_unread = (c.eightfold_place_unread || 0) + unsplit;
  return { status: 200, data: { jobs, declared_total: jobs.length } };
}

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
 * names no place, and is counted. The rows are marked `census`, like Workday's: built from an address alone, so a merge never writes one over a richer row.
 */
import { NON_CA_US_STATE, NON_US_COUNTRY } from '../place-words.mjs';
import { parseAddressFile } from '../address-file.mjs';

/** host -> employer. Tenants named in the Common Crawl address index (CC-MAIN-2025-51) or in our registry, that the database holds on no other system. */
export const EIGHTFOLD_BOARDS = Object.freeze({
  'apply.careers.microsoft.com': 'Microsoft', 'jobs.nvidia.com': 'NVIDIA', 'careers.qualcomm.com': 'Qualcomm', 'explore.jobs.netflix.net': 'Netflix', 'paypal.eightfold.ai': 'PayPal',
  'jobs.ericsson.com': 'Ericsson', '10xgenomics.eightfold.ai': '10x Genomics', 'activision.eightfold.ai': 'Activision', 'aexp.eightfold.ai': 'American Express', 'akamai.eightfold.ai': 'Akamai',
  'amdocs.eightfold.ai': 'Amdocs', 'arcadis.eightfold.ai': 'Arcadis', 'bayer.eightfold.ai': 'Bayer', 'bcg.eightfold.ai': 'Boston Consulting Group', 'bnymellon.eightfold.ai': 'BNY',
  'bostonscientific.eightfold.ai': 'Boston Scientific', 'britishcouncil.eightfold.ai': 'British Council', 'climate.eightfold.ai': 'Climate', 'corteva.eightfold.ai': 'Corteva',
  'deloitte.eightfold.ai': 'Deloitte', 'dsm.eightfold.ai': 'DSM', 'eaton.eightfold.ai': 'Eaton', 'fisherinvestments.eightfold.ai': 'Fisher Investments', 'ford.eightfold.ai': 'Ford',
  'fortive.eightfold.ai': 'Fortive', 'gotinder.eightfold.ai': 'Tinder', 'houstonisd.eightfold.ai': 'Houston ISD', 'infineon.eightfold.ai': 'Infineon', 'jba.eightfold.ai': 'JBA',
  'jhu.eightfold.ai': 'Johns Hopkins University', 'johndeere.eightfold.ai': 'John Deere', 'kdrp.eightfold.ai': 'Keurig Dr Pepper', 'kroger.eightfold.ai': 'Kroger', 'lamresearch.eightfold.ai': 'Lam Research',
  'lgcns.eightfold.ai': 'LG CNS', 'mercadolibre.eightfold.ai': 'Mercado Libre', 'microsoftai.eightfold.ai': 'Microsoft AI', 'mlp.eightfold.ai': 'Millennium', 'mm-group.eightfold.ai': 'MM Group',
  'morganstanley.eightfold.ai': 'Morgan Stanley', 'netapp.eightfold.ai': 'NetApp', 'noom.eightfold.ai': 'Noom', 'nttdata.eightfold.ai': 'NTT DATA', 'plexus.eightfold.ai': 'Plexus',
  'prudential.eightfold.ai': 'Prudential Financial', 'ralliant.eightfold.ai': 'Ralliant', 'slb.eightfold.ai': 'SLB', 'starbucks.eightfold.ai': 'Starbucks', 'stmicroelectronics.eightfold.ai': 'STMicroelectronics',
  'symetra.eightfold.ai': 'Symetra', 'telekom-deu.eightfold.ai': 'Deutsche Telekom', 'trinet.eightfold.ai': 'TriNet', 'ukg.eightfold.ai': 'UKG', 'vale.eightfold.ai': 'Vale', 'vialto.eightfold.ai': 'Vialto Partners',
  'vodafone.eightfold.ai': 'Vodafone', 'zillowgroup.eightfold.ai': 'Zillow Group',
});
/** Tenants not read, because the database already holds the employer's jobs under another system: a second copy could not be joined to the first (an address carries no requisition number). */
export const EIGHTFOLD_HELD_ELSEWHERE = Object.freeze({
  workday: ['albemarle', 'amgen', 'astrazeneca', 'bms', 'capitalone', 'chevron', 'citi', 'costar', 'desjardins', 'hp', 'medtronic', 'micron', 'modernatx', 'mtb', 'ngc', 'ptc', 'trimble', 'zebra'],
  greenhouse: ['box', 'hasbro'], icims: ['libertymutual'], jobvite: ['nutanix'], smartrecruiters: ['etihad'],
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
  'united arab emirates', 'saudi arabia', 'qatar', 'pakistan', 'bangladesh', 'sri lanka', ...NON_US_COUNTRY].map(words));
const STATE = new Set(['california', 'ca', ...NON_CA_US_STATE].map(words));
const REGION = x => COUNTRY.has(x) || STATE.has(x);
/** Said beside a place, or instead of a city. */
const BESIDE = new Set(['remote', 'virtual', 'multiple locations', 'multi location']);
/** Names of real towns that are far more often the last word of a job title. */
const TITLE_WORDS = new Set(['lead', 'center', 'centre', 'capital', 'enterprise', 'enterprises', 'commerce', 'media', 'security', 'mobile', 'price', 'industry', 'energy', 'engineer', 'manager', 'analyst', 'intern', 'corporate', 'field', 'global', 'commercial', 'banks', 'support', 'home', 'factory', 'control', 'art', 'data', 'growth', 'design', 'college', 'university']);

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

/** "data center technician denver colorado united states" -> { title, place: ['denver', 'colorado', 'united states'] }; place null when the words do not split. */
export function splitAddressWords(slug, towns) {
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
  const jobs = []; let unsplit = 0;
  for (const [id, e] of file) {
    const s = splitAddressWords(/\/job\/\d+-([^?#]*)/.exec(e.loc)?.[1] ?? '', towns); if (!s.place) unsplit++;
    jobs.push({ id, title: s.title ? show(s.title) : null, place: s.place ? showPlace(s.place) : null, url: e.loc });
  }
  c.eightfold_jobs = (c.eightfold_jobs || 0) + jobs.length; c.eightfold_place_unread = (c.eightfold_place_unread || 0) + unsplit;
  return { status: 200, data: { jobs, declared_total: jobs.length } };
}

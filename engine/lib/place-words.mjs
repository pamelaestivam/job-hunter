/**
 * place-words.mjs: how a place name is spelled for comparison, and the words that name a state or a country and never a town.
 * Pure data and one function, with no client file behind it, so a settings change can be checked even when the commute box is empty or
 * damaged. engine/lib/geo.mjs (which reads the box) and engine/lib/settings.mjs (which edits it) both read these.
 */
/** Strip accents, punctuation and collapse whitespace so matching is stable. */
export function normalize(s) {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s,\/|;&+()-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** US states other than California: names, then postal codes (which only count after a comma). */
export const NON_CA_US_STATE = [
  // US states other than California, full names
  'alabama', 'alaska', 'arizona', 'arkansas', 'colorado', 'connecticut', 'delaware',
  'florida', 'georgia', 'hawaii', 'idaho', 'illinois', 'indiana', 'iowa', 'kansas',
  'kentucky', 'louisiana', 'maine', 'maryland', 'massachusetts', 'michigan', 'minnesota',
  'mississippi', 'missouri', 'montana', 'nebraska', 'nevada', 'new hampshire',
  'new jersey', 'new mexico', 'new york', 'north carolina', 'north dakota', 'ohio',
  'oklahoma', 'oregon', 'pennsylvania', 'rhode island', 'south carolina', 'south dakota',
  'tennessee', 'texas', 'utah', 'vermont', 'virginia', 'washington', 'west virginia',
  'wisconsin', 'wyoming', 'district of columbia',
  // …and their postal codes, only ever after a comma so "or"/"in"/"me" cannot collide
  'al', 'ak', 'az', 'ar', 'co', 'ct', 'de', 'fl', 'ga', 'hi', 'id', 'il', 'in', 'ia',
  'ks', 'ky', 'la', 'me', 'md', 'ma', 'mi', 'mn', 'ms', 'mo', 'mt', 'ne', 'nv', 'nh',
  'nj', 'nm', 'ny', 'nc', 'nd', 'oh', 'ok', 'or', 'pa', 'ri', 'sc', 'sd', 'tn', 'tx',
  'ut', 'vt', 'va', 'wa', 'wv', 'wi', 'wy', 'dc',
];

/**
 * Country names and codes. Split out of the state list on purpose.
 *
 * Both halves revoke an in-box homonym, so `NON_CA_QUALIFIER` below still concatenates them.
 * But only the STATE half is evidence that a posting is in the United States, and rule 5 in
 * `classifyLocation` turns on exactly that distinction: a fragment reading "sgp" must not be
 * read as carrying a US marker merely because we recognise the token.
 */
export const NON_US_COUNTRY = [
  // Countries that host a homonym of an in-box city
  'costa rica', 'mexico', 'philippines', 'india', 'canada', 'brazil', 'argentina',
  'united kingdom', 'ireland', 'germany', 'france', 'spain', 'portugal', 'netherlands',
  'poland', 'romania', 'japan', 'china', 'singapore', 'australia', 'new zealand',
  /**
   * Added 2026-08-24. `colombia` was absent from the NAME list while its ISO code `col` was
   * present, so "Palo Alto, Colombia" classified IN BOX while listing "colombia" in its own
   * rejected array. Palo Alto is a real municipality in Colombia, which is exactly the homonym
   * this list exists to catch, and the same is true of every name below: each is a country
   * whose ISO code we already recognised but whose spelled-out name we did not.
   */
  'colombia', 'chile', 'peru', 'ecuador', 'venezuela', 'uruguay', 'paraguay', 'bolivia',
  'panama', 'guatemala', 'honduras', 'el salvador', 'nicaragua', 'dominican republic',
  'puerto rico', 'cuba', 'jamaica', 'italy', 'greece', 'turkey', 'israel', 'egypt',
  'south africa', 'nigeria', 'kenya', 'morocco', 'sweden', 'norway', 'denmark', 'finland',
  'switzerland', 'austria', 'belgium', 'czechia', 'czech republic', 'hungary', 'bulgaria',
  'serbia', 'croatia', 'slovakia', 'slovenia', 'lithuania', 'latvia', 'estonia', 'ukraine',
  'russia', 'kazakhstan', 'pakistan', 'bangladesh', 'sri lanka', 'nepal', 'myanmar',
  'thailand', 'vietnam', 'malaysia', 'indonesia', 'south korea', 'taiwan', 'hong kong',
  'saudi arabia', 'united arab emirates', 'qatar', 'kuwait', 'bahrain', 'oman', 'jordan',
  'lebanon', 'tunisia', 'ghana', 'tanzania', 'zimbabwe', 'botswana', 'luxembourg', 'malta',
  // ISO 3166-1 alpha-3, which is how Workday and Eightfold write the country segment.
  //
  // Measured 2026-08-19: "mumbai, maharashtra, ind", "milan, lombardy, ita", "heredia,
  // heredia, cri", "the hague, south holland, nld" and "riyadh, sau" all fell through to
  // AMBIGUOUS, because the list above carries the country NAME and these feeds send the
  // CODE. Recognising the code is structure rather than another lap of city-name guessing:
  // one table closes the whole formatting convention at once. `usa` is deliberately absent,
  // because a US posting still has to be gated on its city and VAGUE_TOKENS already owns it.
  'afg', 'alb', 'dza', 'arg', 'arm', 'aus', 'aut', 'aze', 'bhr', 'bgd', 'blr', 'bel',
  'bol', 'bih', 'bwa', 'bra', 'bgr', 'khm', 'cmr', 'can', 'chl', 'chn', 'col', 'cri',
  'hrv', 'cub', 'cyp', 'cze', 'dnk', 'dom', 'ecu', 'egy', 'slv', 'est', 'eth', 'fin',
  'fra', 'geo', 'deu', 'gha', 'grc', 'gtm', 'hnd', 'hkg', 'hun', 'isl', 'ind', 'idn',
  'irn', 'irq', 'irl', 'isr', 'ita', 'jam', 'jpn', 'jor', 'kaz', 'ken', 'kor', 'kwt',
  'lva', 'lbn', 'lby', 'ltu', 'lux', 'mys', 'mlt', 'mex', 'mda', 'mar', 'mmr', 'npl',
  'nld', 'nzl', 'nga', 'nor', 'omn', 'pak', 'pan', 'pry', 'per', 'phl', 'pol', 'prt',
  'qat', 'rou', 'rus', 'sau', 'srb', 'sgp', 'svk', 'svn', 'zaf', 'esp', 'lka', 'swe',
  'che', 'twn', 'tza', 'tha', 'tun', 'tur', 'ukr', 'are', 'gbr', 'ury', 'uzb', 'ven',
  'vnm', 'zwe',
];

/** Large United States cities outside California that boards write without a state. Read by geo.mjs `offeredAcrossCalifornia` only. */
export const US_HUB_OUTSIDE_CA = ['seattle', 'bellevue', 'redmond', 'portland', 'austin', 'dallas', 'houston', 'new york', 'new york city', 'nyc', 'brooklyn', 'boston',
  'cambridge', 'chicago', 'denver', 'boulder', 'atlanta', 'miami', 'washington', 'washington dc', 'washington d c', 'arlington', 'reston', 'raleigh', 'phoenix', 'tempe', 'salt lake',
  'salt lake city', 'nashville', 'detroit', 'pittsburgh', 'minneapolis', 'philadelphia', 'san antonio', 'columbus', 'charlotte'];

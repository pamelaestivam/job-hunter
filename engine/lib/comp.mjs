/**
 * comp.mjs, pull the posted salary band out of the job description.
 *
 * California SB 1162 requires employers to include a pay scale in any job posting for
 * a role that could be filled in California. Nearly every in-box requisition therefore
 * states a real band, in the description text, where nobody reads it.
 *
 * That band is worth a lot to this campaign specifically:
 *
 *  - It tells her the level before she spends 22 minutes on a Workday form. A req whose
 *    band tops out at $95k is under-levelled for her regardless of how well it scores.
 *  - It replaces guessing in the comp conversation. Her strategy is never to anchor to
 *    her own floor (<client folder>/02-strategy-stack.md); knowing the employer's own
 *    published range is the cleanest possible way to honour that.
 *  - Aggregated across the shortlist it produces a real market read for her band and
 *    tracks, from primary sources rather than from a salary site's crowd-sourced guess.
 *
 * Deliberately conservative: it only accepts patterns that are unambiguously a pay
 * range, and it discards anything that looks like equity, a bonus percentage, or a
 * revenue figure. A wrong band is worse than no band.
 */

/**
 * The four shapes a posted band actually takes, measured against the committed corpus on
 * 2026-08-19: 236 postings stated a band in their description text and only 100 parsed.
 *
 *   1. `$114,800 - $153,300`          the only form the first version matched
 *   2. `$138,100.00 to $196,500.00`   CENTS. Cisco's house style, and Palo Alto Networks'.
 *                                     The old MONEY pattern stopped at `138,100` and the
 *                                     trailing `.00` then sat between the number and the
 *                                     separator, so the range could never match.
 *   3. `$152,000 &mdash; $160,000`    Greenhouse renders the separator as an HTML entity and
 *                                     `decodeEntities` did not know that one, so it reached
 *                                     the corpus literally. Fixed at the root in html.mjs;
 *                                     still accepted here because descriptions already stored
 *                                     carry the raw entity until they are next enriched.
 *   4. `132,000 USD - 207,000 USD`    NVIDIA, with no currency PREFIX at all.
 */
const AMOUNT = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\d{2,3}(?:\.\d+)?\s?[kK]|\d{5,7}(?:\.\d{2})?`;
const MONEY = String.raw`\$\s?(${AMOUNT})`;
const MONEY_SUFFIXED = String.raw`(${AMOUNT})\s?USD`;
const SEP = String.raw`(?:up to|-{1,2}|–|\u2014|&mdash;|&ndash;|&#8212;|&#8211;|to)`;

/** Normalise "$140k", "$140,000", "140000" to a number. */
function toNumber(raw) {
  if (!raw) return null;
  const s = String(raw).replace(/[\s,$]/g, '');
  if (/[kK]$/.test(s)) return Math.round(parseFloat(s) * 1000);
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const NEAR_PAY = /(salary|pay|compensation|base|range|scale|annual|per year|\/yr|usd)/i;
const COMPANY_WIDE = /\b(for|across) (all|every|any) (\w+ ){0,2}(engineers|employees|roles|positions|team members|staff)\b/i;
const NOT_PAY = /(equity|stock|option|grant|bonus target|revenue|arr|budget|quota|funding|raised|valuation|401)/i;

/**
 * How far a disqualifying word has to be from the number to be ABOUT the number.
 *
 * NOT_PAY used to be tested against the same 90-character-each-way window as NEAR_PAY, and
 * that window is far too wide for it. California's own pay-disclosure sentence names the
 * excluded components right beside the band it is disclosing: *"The base pay range for this
 * role is $120,000 to $175,000 annually with additional opportunities for pay in the form of
 * bonus and/or equity"*. The word `equity` sits about 85 characters after the range, inside
 * the window, so **the standard legal disclosure disqualified itself** and HP's every
 * posting lost its band.
 *
 * NEAR_PAY genuinely needs the wide window, because "pay scale" can be a sentence away.
 * NOT_PAY needs adjacency: `equity grant valued at $200,000 to $400,000` puts its
 * disqualifier 23 characters before the number, and an annual bonus target names itself the
 * same way. So they get different windows, which is the whole fix.
 */
const NOT_PAY_BEFORE = 40;
const NOT_PAY_AFTER = 30;

/**
 * A band the posting itself says applies in California.
 *
 * Every role this campaign looks at is in California, so a range the employer labels as
 * California's is the one that applies to her, and a wider US-wide range printed next to it
 * is not. Adobe prints both in the same paragraph: "The U.S. pay range for this position is
 * $105,300 - $205,150 annually ... In California, the pay range for this position is
 * $141,700 - $205,150". The widest-band rule below picked the US-wide one on all 32 Adobe
 * postings that state a California range (measured 2026-10-06), understating the floor she
 * would be offered by $36,400 on the one that prompted this, A792.
 *
 * THE LABEL MUST OPEN THE SENTENCE THAT HOLDS THE NUMBER. A looser first version tagged any
 * range with the word "California" in the 80 characters before it, and Rivian broke it the
 * same day: "$132,100 - $165,100 for Palo Alto based applicants, $121,500 - $151,900 for
 * South California based applicants, and $96,800 - $121,000 for Vancouver based applicants".
 * The Vancouver range sat 33 characters after "California" and was tagged, so the fix handed
 * her the Vancouver band. A list of places inside one sentence never opens with its label,
 * which is the distinction, and it also keeps a location line ("Mountain View, California")
 * from tagging anything.
 */
const CALIFORNIA_SEGMENT_MAX = 140;
const CALIFORNIA_OPENER = /^(?:(?:in|for|within|applicants in|candidates in|roles in|jobs in)\s+)?California\b/i;
const SEGMENT_BREAK = /(?:[.;|\u2022]\s|&#xa;|\n)/g;

/** True when the number at `index` sits in a segment that opens with a California label. */
function labelledCalifornia(body, index) {
  const before = body.slice(Math.max(0, index - CALIFORNIA_SEGMENT_MAX), index);
  let start = 0;
  for (const b of before.matchAll(SEGMENT_BREAK)) start = b.index + b[0].length;
  return CALIFORNIA_OPENER.test(before.slice(start).trimStart());
}

/**
 * An annual band the same posting restates as an hourly range: `from $28.41 to $56.83 per hour;
 * from: $59,100 to $118,200 per annum` (Oracle, Global Events Demand Generation Manager).
 *
 * This exists for the plausibility rule below. A parsed annual figure under $60k is usually a
 * misread (an hourly rate, a monthly figure, a stipend), so the rule rejects it. Oracle's is
 * none of those: the employer printed the annual figure AND the hourly figure it was computed
 * from, and 28.41 x 2080 = 59,093 is $59,100 to within rounding. When both ends agree at the
 * standard 2,080 paid hours the low number is the employer's own statement of a low band, and
 * the right response is to keep it (compVerdict then treats it as under her floor), not to
 * loosen the floor for every band. Tolerance is 1.5% because employers round the annual figure
 * to the nearest hundred.
 */
function hourlyCorroborates(annual, body) {
  const near = (a, b) => Math.abs(a - b) <= 0.015 * b;
  // AMOUNT cannot read `$28.41` (it wants thousands, a k suffix or 5+ digits), so the hourly
  // pair gets its own narrow pattern. It must name the unit, and it is searched only in the
  // text surrounding the annual quote, so an unrelated hourly rate elsewhere cannot vouch.
  const around = body.slice(Math.max(0, annual.at - 200), Math.min(body.length, annual.at + annual.quote.length + 200));
  const re = /\$\s?(\d{1,3}(?:\.\d{1,2})?)\s*(?:-{1,2}|\u2013|to)\s*\$?\s?(\d{1,3}(?:\.\d{1,2})?)\s*(?:per hour|an hour|\/\s?hr|\/\s?hour|hourly)/gi;
  for (const m of around.matchAll(re)) {
    if (near(Number(m[1]) * 2080, annual.min) && near(Number(m[2]) * 2080, annual.max)) return true;
  }
  return false;
}

/**
 * The posting states an hourly range beside the annual band and the two DISAGREE. That posting contradicts itself, so
 * neither number can vouch for the other (the fix-red test "an hourly figure that does NOT match the annual one").
 */
function hourlyConflicts(annual, body) {
  const around = body.slice(Math.max(0, annual.at - 200), Math.min(body.length, annual.at + annual.quote.length + 200));
  const re = /\$\s?(\d{1,3}(?:\.\d{1,2})?)\s*(?:-{1,2}|\u2013|to)\s*\$?\s?(\d{1,3}(?:\.\d{1,2})?)\s*(?:per hour|an hour|\/\s?hr|\/\s?hour|hourly)/gi;
  return [...around.matchAll(re)].length > 0 && !hourlyCorroborates(annual, body);
}

/**
 * Is a parsed annual band believable as a salary? The ONE definition, used by the corpus
 * precision test so the rule lives here and not in a test file.
 *
 *   - nothing over $1.15M (an ID or phone number read as money),
 *   - no range wider than 4x,
 *   - nothing under $60k UNLESS the posting itself states the same band hourly
 *     (`hourly_corroborated`, see hourlyCorroborates). Uncorroborated sub-$60k stays implausible,
 *     with ONE narrow exception added 2026-10-27: a band that STRADDLES the floor (a minimum from $50k up to $60k and a
 *     maximum of $60k or more) is a real entry-level salary band. The misreads this rule exists for (an hourly rate, a
 *     monthly figure, a stipend) all have a maximum under $60k as well; a band reaching a normal salary does not. First
 *     seen as OKX's Compliance Analyst, "$53,000 - $79,000", read from the raw sentence.
 *
 * @returns {{plausible:boolean,reason:string|null}}
 */
export function bandPlausibility(band) {
  if (!band) return { plausible: true, reason: null };
  const straddlesFloor = band.min >= 50_000 && band.max >= 60_000 && !band.hourly_conflict;
  if (band.min < 60_000 && !band.hourly_corroborated && !straddlesFloor) return { plausible: false, reason: 'under $60k with no hourly restatement' };
  if (band.max > 1_150_000) return { plausible: false, reason: 'over $1.15M' };
  if (band.max / band.min > 4) return { plausible: false, reason: 'range wider than 4x' };
  return { plausible: true, reason: null };
}

/**
 * @returns {{min:number,max:number,period:string,confidence:string,quote:string,hourly_corroborated?:true,hourly_conflict?:true}|null}
 */
export function extractCompBand(text) {
  if (!text) return null;
  const body = String(text);

  // Two shapes, scanned in turn: a currency-PREFIXED range, and the suffixed `132,000 USD`
  // form NVIDIA uses. Both feed the same candidate list and the same two guards.
  const candidates = [];
  // The second figure may drop the `$` when the first carried it, which is what Intel and
  // eBay do: `$145,850.00-247,930.00 USD`. Requiring the marker on BOTH sides lost 4 of the
  // last 8 misses. It is still required on at least one, and AMOUNT only matches
  // comma-grouped, k-suffixed or 5-to-7-digit figures, so a bare year or headcount cannot
  // stand in for the upper bound.
  const PREFIXED = `${MONEY}\\s*${SEP}\\s*\\$?\\s?(${AMOUNT})(?:\\s?USD)?`;
  for (const pattern of [PREFIXED, `${MONEY_SUFFIXED}\\s*${SEP}\\s*${MONEY_SUFFIXED}`]) {
    const re = new RegExp(pattern, 'g');
    let m;
    while ((m = re.exec(body)) !== null) {
      // NEAR_PAY gets the wide window: "pay scale" can legitimately be a sentence away.
      const window = body.slice(Math.max(0, m.index - 90), Math.min(body.length, m.index + m[0].length + 90));
      if (!NEAR_PAY.test(window)) continue;
      // NOT_PAY gets an ADJACENT window. Tested against the wide one it rejected the standard
      // California disclosure, which names bonus and equity in the same sentence as the band
      // it is disclosing. See the comment on NOT_PAY_BEFORE.
      const end = m.index + m[0].length;
      // ...and the window stops at a SENTENCE boundary, because a disqualifier in the next
      // sentence is not about this number. Snorkel writes "is $280,000-$350,000. All offers
      // include equity compensation": a real band, followed by a separate true statement,
      // rejected on the word `equity` 21 characters later until this landed.
      const after = body.slice(end, end + NOT_PAY_AFTER).split(/[.;]\s/)[0];
      const beforeParts = body.slice(Math.max(0, m.index - NOT_PAY_BEFORE), m.index).split(/[.;]\s/);
      const adjacent = `${beforeParts[beforeParts.length - 1]} ${after}`;
      if (NOT_PAY.test(adjacent)) continue;
      // A company-wide range is not THIS seat's band. Tenstorrent (2026-11-12) writes
      // "Compensation for all engineers at Tenstorrent ranges from $100k - $500k", a 5x spread
      // that covers every engineering level and says nothing about the role it sits in.
      const sentenceParts = body.slice(Math.max(0, m.index - 160), m.index).split(/[.;]\s/);
      if (COMPANY_WIDE.test(sentenceParts[sentenceParts.length - 1])) continue;
      const min = toNumber(m[1]);
      const max = toNumber(m[2]);
      if (min == null || max == null || max < min) continue;
      candidates.push({ min, max, window, quote: m[0], at: m.index, california: labelledCalifornia(body, m.index) });
    }
  }

  if (!candidates.length) return null;

  // Prefer the widest plausible annual band; hourly and monthly figures are much smaller.
  // A band the posting labels as California's outranks a wider one it does not (see
  // labelledCalifornia), and among bands of the same kind the widest still wins.
  const plausible = candidates.filter(c => c.min >= 30_000 && c.max <= 1_200_000);
  const annual = plausible.some(c => c.california) ? plausible.filter(c => c.california) : plausible;
  const hourly = candidates.filter(c => c.min >= 15 && c.max <= 400);

  if (annual.length) {
    const best = annual.sort((a, b) => (b.max - b.min) - (a.max - a.min))[0];
    const band = {
      min: best.min, max: best.max, period: 'year',
      confidence: /pay (scale|range)|salary range|base salary/i.test(best.window) ? 'high' : 'medium',
      quote: best.quote,
    };
    if (hourlyCorroborates(best, body)) band.hourly_corroborated = true;
    else if (hourlyConflicts(best, body)) band.hourly_conflict = true;
    return band;
  }
  if (hourly.length && /hour|hourly|\/hr|per hour/i.test(hourly[0].window)) {
    const h = hourly[0];
    return {
      min: Math.round(h.min * 2080), max: Math.round(h.max * 2080), period: 'year-from-hourly',
      confidence: 'medium', quote: h.quote,
    };
  }
  return null;
}

/**
 * How a posted band should affect the ranking.
 *
 * Note what this deliberately does NOT do: it never rewards a high band, and it never
 * drops a role for being "too senior" on comp alone (the client profile notes). It
 * only flags the genuinely under-levelled, where the ceiling itself says the scope is
 * below her band.
 */
export function compVerdict(band, profile) {
  if (!band) return { adjust: 0, note: null, flag: null };
  const floor = profile?.gates?.comp_floor_internal ?? 0;

  if (band.max < floor) {
    return {
      adjust: -12,
      flag: 'below_floor',
      note: `Posted band tops out at $${band.max.toLocaleString()}, under-levelled for you.`,
    };
  }
  // The level a band's floor reads as above the candidate's band is the profile's (`gates.comp_high_band`); none by default.
  const high = profile?.gates?.comp_high_band;
  if (Number.isFinite(high) && band.min >= high) {
    return {
      adjust: 0,
      flag: 'high_band',
      note: `Posted band starts at $${band.min.toLocaleString()}. This req is levelled higher than a typical mid role. Read the scope carefully before deciding it is a stretch; sometimes it just means they value breadth.`,
    };
  }
  return {
    adjust: 0,
    flag: 'in_band',
    note: `Posted band $${band.min.toLocaleString()}–$${band.max.toLocaleString()}. You never have to name a number first on this one, they already did.`,
  };
}

/** Market read across a whole shortlist, from primary sources. */
export function marketSummary(jobs) {
  const bands = jobs.map(j => j.comp_band).filter(Boolean);
  // A quartile over three samples is noise wearing the clothes of a primary-source
  // market read, and this table is what she anchors a comp conversation to. Below five
  // banded postings, say nothing rather than something shaped like evidence.
  const MIN_SAMPLE = 5;
  if (bands.length < MIN_SAMPLE) return null;
  const mids = bands.map(b => (b.min + b.max) / 2).sort((a, b) => a - b);
  // Nearest-rank. `Math.floor(n * p)` as a zero-based index biased every quartile upward
  // and made p75 equal the maximum for any shortlist of four or fewer.
  const pct = p => mids[Math.min(mids.length - 1, Math.max(0, Math.ceil(mids.length * p) - 1))];
  return {
    postings_with_a_band: bands.length,
    of_total: jobs.length,
    p25: Math.round(pct(0.25)),
    median: Math.round(pct(0.5)),
    p75: Math.round(pct(0.75)),
    lowest: Math.min(...bands.map(b => b.min)),
    highest: Math.max(...bands.map(b => b.max)),
  };
}

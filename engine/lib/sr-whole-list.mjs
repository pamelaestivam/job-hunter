/** sr-whole-list.mjs: a SmartRecruiters employer's whole list in one answer, for the daily sweep (sr-careersite.mjs) and the job market read (market-harvest.mjs). */
import { keepGroups, splitGroups, srGroupsUrl, srSearchUrl } from './sr-careersite.mjs';

/**
 * THE SITE NAMES AT MOST 1,000 CITIES (2026-12-31, lake of run 52963346460): Domino's, Crossmark, JYSK, Groupement Mousquetaires and dev2 stood at 1,000 to 1,009 cities over all their
 * reads and nobody above. A list that long may have been cut there, so it is a window and closes nothing (sr_city_ceiling), however whole it looks.
 */
export const SR_CITY_CEILING = 1000;
/** A list this much shorter than what the lake holds is doubted. */
export const SR_DOUBT_SHARE = 0.75;

/**
 * THE WHOLE LIST IN ONE ANSWER (2027-01-02). The site's search box asks the same address with `search=`, and a searched list is not paged: a single space brought Accor's 575 towns in one
 * answer (96 pages before) and the exact towns and counts of ten employers read whole that morning (jobsforhumanity 907 towns, abbvie 314, down to one of 2 jobs). One answer still names at
 * most 1,000 towns, so a longer list is asked again by the last part of its towns' names (the state or the country, from the list and from what the lake holds): each answer repeats every known
 * town of its state and adds the others. Domino's has 4,644 towns and 25,135 jobs; its list names 1,000 towns and the lake held 11,929 jobs. The search takes any of its words, in the place or in
 * the title, so a state's answer also holds other towns with a smaller count: only towns of that state are taken. A state whose short name is a common word (IN finds "Manager in Training"),
 * and a country with more than 1,000 towns, is asked by FINER_NAMES instead.
 * Checked as the run goes: the first list of a shard and every SR_WHOLE_CHECK_EVERY-th is compared with the site's plain SECOND page; two towns that differ turn this off for the shard. A list
 * of exactly the six towns of a plain page is always checked so: a site that stopped reading the search word would answer its first page, and the rest would look closed.
 * -> null (read page by page) | { answer } (a refusal) | { blank } | { pages, ended }
 */
export const SR_WHOLE_CHECK_EVERY = 100;
export const SR_TOWNS_A_PAGE = 6;
/** Words that divide a state or country too long for one answer: one distinctive word each, because every word of a search counts alone ("Pays de la Loire" would find every "de" and "la"). */
const US = 'AL Alabama AK Alaska AZ Arizona AR Arkansas CA California CO Colorado CT Connecticut DE Delaware FL Florida GA Georgia HI Hawaii ID Idaho IL Illinois IN Indiana IA Iowa KS Kansas KY Kentucky LA Louisiana ME Maine MD Maryland MA Massachusetts MI Michigan MN Minnesota MS Mississippi MO Missouri MT Montana NE Nebraska NV Nevada OH Ohio OK Oklahoma OR Oregon PA Pennsylvania TN Tennessee TX Texas UT Utah VT Vermont VA Virginia WA Washington WI Wisconsin WY Wyoming'.split(' ');
export const FINER_NAMES = Object.freeze({
  ...Object.fromEntries(US.flatMap((w, i) => (i % 2 ? [] : [[w, [US[i + 1]]]]))),
  NC: ['Carolina'], SC: ['Carolina'], ND: ['Dakota'], SD: ['Dakota'], NH: ['Hampshire'], NJ: ['Jersey'], NM: ['Mexico'], NY: ['York'], RI: ['Rhode'], WV: ['Virginia'], DC: ['Columbia'],
  'United States': US.filter((_, i) => i % 2).concat('Carolina', 'Dakota', 'Hampshire', 'Jersey', 'Mexico', 'York', 'Rhode', 'Columbia'),
  France: ['Aquitaine', 'Occitanie', 'Auvergne', 'Hauts', 'Grand', 'Provence', 'Île', 'Loire', 'Bourgogne', 'Bretagne', 'Normandie', 'Corse', 'Centre', 'Rhône', 'Calais'],
  Germany: ['Württemberg', 'Bayern', 'Berlin', 'Brandenburg', 'Bremen', 'Hamburg', 'Hessen', 'Mecklenburg', 'Niedersachsen', 'Westfalen', 'Pfalz', 'Saarland', 'Sachsen', 'Anhalt', 'Holstein', 'Thüringen'],
});
const srTowns = text => splitGroups(text).map(g => ({ town: g.location, qty: g.qty, ok: g.recognised && g.location != null && g.qty != null }));
const srState = town => String(town ?? '').split(',').at(-1).trim();
export async function readSrWhole({ token, fetchText, pause, c, whole, held = new Map(), deadlineAt = null, now = () => Date.now(), gapMs = 0 }) {
  const count = (k, n = 1) => { c[k] = (c[k] || 0) + n; };
  const ask = async words => { await pause(); count('sr_whole_requests'); return fetchText(srSearchUrl(token, words)); };
  const r = await ask(' ');
  if (r.robots === 'disallowed' || [401, 403, 429].includes(r.status)) return { answer: { status: r.status || 0, robots: r.robots, data: null, error: r.error, retryAfter: r.retryAfter } };
  if (r.status === 200 && r.text === '') return { blank: true };
  const list = r.status === 200 && /class="opening-job/.test(r.text ?? '') ? srTowns(r.text) : [];
  if (!list.length || !list.every(t => t.ok)) { count('sr_whole_unread'); return null; }
  const known = new Map(list.map(t => [t.town, t.qty]));
  if (list.reduce((n, t) => n + t.qty, 0) < SR_DOUBT_SHARE * [...held.values()].reduce((n, m) => n + m.size, 0) && list.length < SR_CITY_CEILING) { count('sr_whole_doubted'); return null; }   // far fewer than the lake holds: the pages are asked as well
  if (whole.seen++ % SR_WHOLE_CHECK_EVERY === 0 || list.length === SR_TOWNS_A_PAGE) {
    await pause(); const plain = await fetchText(srGroupsUrl(token, 1)); const first = plain.status === 200 && plain.text ? srTowns(plain.text).filter(t => t.ok) : [];
    count('sr_whole_checked'); if (list.length < SR_CITY_CEILING && first.filter(t => known.get(t.town) !== t.qty).length > (list.length === SR_TOWNS_A_PAGE ? 0 : 1)) { whole.off = true; count('sr_whole_contradicted'); (c.sr_whole_contradicted_boards ??= []).push(token); return null; }
  }
  count('sr_whole_lists'); if (list.length < SR_CITY_CEILING) return { pages: [r.text], ended: true };
  const pages = [r.text], asked = new Set(['']); let ended = true, stop = false;   // a state that falls short leaves the list unfinished, and the other states are still read
  for (let todo; (todo = [...new Set([...known.keys(), ...held.keys()].map(srState))].filter(s => !asked.has(s))).length;) for (const state of todo) {
    asked.add(state); if (stop) continue;
    if (deadlineAt != null && now() + gapMs > deadlineAt) { ended = false; stop = true; count('sr_groups_time_budget'); continue; }
    let answers = [await ask(state)]; const good = a => a.status === 200 && a.robots !== 'disallowed' && a.text != null; const full = a => srTowns(a.text).length >= SR_CITY_CEILING;
    if (good(answers[0]) && full(answers[0]) && FINER_NAMES[state]) { answers = []; count('sr_whole_finer'); for (const word of FINER_NAMES[state]) { if (deadlineAt != null && now() + gapMs > deadlineAt) { answers.push({ status: 0 }); break; } answers.push(await ask(word)); if (!good(answers.at(-1))) break; } }
    const of = t => t.ok && (srState(t.town) === state || srState(t.town).toLowerCase() === String(FINER_NAMES[state]).toLowerCase()); const its = new Set(answers.filter(good).flatMap(a => srTowns(a.text).filter(of).map(t => t.town)));
    // Not the whole state: a refusal, an answer as long as the limit, or a town of this state we know from the same read that it leaves out.
    const bad = answers.find(a => !good(a)) ?? answers.find(full); const out = [...known.keys()].filter(t => srState(t) === state && !its.has(t));
    if (answers.some(a => !good(a) && (a.robots === 'disallowed' || [401, 403, 429].includes(a.status)))) stop = true;
    if (bad || out.length) { ended = false; count('sr_whole_state_short'); (c.sr_whole_state_short_samples ??= []).push(`${token} ${state} ${bad?.status ?? 200}, ${out.length} known towns left out`); }
    for (const a of answers.filter(good)) {
      const fresh = srTowns(a.text).filter(t => of(t) && !known.has(t.town)); if (!fresh.length) continue;
      const names = new Set(fresh.map(t => t.town)); pages.push(keepGroups(a.text, t => names.has(t))); for (const t of fresh) known.set(t.town, t.qty); count('sr_whole_towns_past_limit', fresh.length);
    }
  }
  count('sr_whole_by_state'); return { pages, ended };
}

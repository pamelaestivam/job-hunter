/**
 * page.mjs: the candidate's whole search on one page they can open on a phone: what to do today, the roles worth a look with a filter, the
 * applications and where each stands, and the people they know. Built from the workspace's own files by `node engine/page.mjs`; one self-contained
 * HTML file with no outside request, nothing in it that sends or changes anything (a tap copies a command to paste into the session).
 *
 * Pure: `buildPage(input)` returns { html, data } and reads no file. The rules it obeys are the repository's: nothing is shown that nothing
 * has fetched (engine/lib/liveness.mjs `showable`), the commute box is already applied to the corpus, a date is the employer's or it is labelled,
 * and a role already started is shown as started, first.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { showable, FRESH_HOURS, MAX_AGE_HOURS } from './liveness.mjs';
import { corpusFreshness } from './top20-tables.mjs';
import { checkedRows, followUpsDue, todayState, interviewsAhead } from './today.mjs';
import { daysBetween, entriesOf, lastReached, stalledKits } from './outcomes.mjs';
import { employerDensity, networkState, pathsFor } from './network.mjs';
import { stripEmDashes } from './house-style.mjs';

const TEMPLATE = join(dirname(fileURLToPath(import.meta.url)), 'page-template.html');
const hoursSince = (iso, nowISO) => { const h = (Date.parse(nowISO) - Date.parse(iso)) / 36e5; return Number.isFinite(h) ? h : null; };
const cap = s => String(s ?? '').replace(/\b[a-z]/g, c => c.toUpperCase());

/** Where the role is: the in-box town the posting names, else its first listed place. */
const placeOf = j => cap(j.geo?.matched?.[0] ?? (Array.isArray(j.location) ? j.location[0] : j.location) ?? '').replace(/, (?:Ca|Usa)\b.*$/i, ', CA');
/** "posted 3 days ago", or the honest "first seen 3 days ago, no posted date published". */
function postedLabel(j, nowISO) {
  const days = iso => { const d = daysBetween(iso, nowISO); return d == null ? null : d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; };
  if (j.posted_at && j.posted_at_precision !== 'at_least') return `posted ${days(j.posted_at) ?? String(j.posted_at).slice(0, 10)}`;
  if (j.posted_at) return `posted ${String(j.posted_at).slice(0, 10)} or earlier`;
  return `first seen ${days(j.first_seen) ?? 'recently'}, no posted date published`;
}
/** A few plain words on why the engine scored it: the title phrase it matched and the posting words behind the rest. */
function whyOf(j) {
  const t = (j.fit?.tracks ?? []).find(x => x.track === j.fit?.track) ?? j.fit?.tracks?.[0];
  const b = t?.breakdown ?? {};
  const bits = [];
  if (b.title?.hit) bits.push(`the title says "${b.title.hit}"`);
  if (b.body?.hits?.length) bits.push(`the posting also asks for ${b.body.hits.slice(0, 5).join(', ')}`);
  for (const n of (b.level?.notes ?? []).slice(0, 1)) if (n?.text) bits.push(n.text);
  return bits.length ? `${bits.join('; ')}.` : '';
}
const payOf = j => { const c = j.compensation; if (!c || !(c.min || c.max)) return ''; const f = n => `$${Math.round(n / 1000)}k`; return c.min && c.max ? `${f(c.min)} to ${f(c.max)}` : f(c.min || c.max); };

/**
 * What to do with each application, from the same definitions the daily screen uses: a kit whose posting is gone is closed, not sent; one the board stopped listing
 * is opened first; an application is followed up once, when it is due and not after three times the wait (lib/today.mjs `followUpsDue`).
 */
const NEXT = {
  liked: () => 'You said yes. The kit is next: /pick.',
  kit_ready: (d, wait, ctx) => (ctx.kit?.req_status === 'gone' ? `The posting is gone: close it (/log ${ctx.key} closed).`
    : ctx.kit?.req_status === 'unlisted' ? 'The employer\'s board stopped listing this role. Open the link first to see if it is still open, then /fill or /paste.'
    : ctx.kit?.req_status === 'unconfirmed' ? 'Ready. The last check of the posting is old: open the link first, then /fill or /paste.'
    : 'The resume and answers are built. Send it: /fill or /paste.'),
  applied: (d, wait, ctx) => (ctx.due ? 'Follow up once, one short message.' : d >= wait * 3 ? `No answer after ${d} days: treat it as quiet, and log it (/log ${ctx.key} no_reply) when you are sure.` : d >= wait ? 'A follow-up was already sent. Wait.' : `Wait. A follow-up is due on day ${wait}.`),
  responded: () => 'They replied. Answer, then /interview.',
  interviewing: () => 'Prepare and rehearse: /interview.',
  offer: () => 'Compare and negotiate before answering: the offer-strategist agent.',
};

/**
 * input: { jobs, liveness, pipeline, network, intake, profile, candidate, nowISO, followUpDays, weeklyGoal, maxRows }
 * Returns { html, data }.
 */
export function buildPage({ jobs, liveness = null, pipeline = {}, network = null, intake = null, profile = {}, candidate = 'Candidate', nowISO, followUpDays = 7, weeklyGoal = 5, maxRows = 1500 } = {}) {
  const rows = jobs?.jobs ?? [];
  const th = jobs?.thresholds ?? profile.thresholds ?? {};
  const bar = th.apply ?? 66, referralBar = th.apply_with_referral ?? 53, reviewBar = th.review ?? 41;
  const fresh = corpusFreshness(jobs?.generated_at ?? null, Date.parse(nowISO), MAX_AGE_HOURS);
  const today = todayState({ jobs, pipeline, liveness, intake, profile, nowISO, followUpDays, weeklyGoal, network });
  const out = [];
  let unchecked = 0;
  for (const j of rows) {
    const state = j.campaign?.disposition === 'closed' ? 'closed' : j.campaign?.state && ['liked', 'kit_ready', 'applied', 'responded', 'interviewing', 'offer'].includes(j.campaign.state) ? j.campaign.state : null;
    if (state === 'closed' || j.fit?.fatal || (j.fit?.score ?? 0) < reviewBar) continue;
    const seen = showable(j.key, liveness, { nowISO, row: j });
    // Nothing is shown that nothing has fetched. A role she already started is the one exception: it is hers, and it says so.
    if (!seen.ok && !state) { unchecked++; continue; }
    const people = pathsFor(j, network, { related: false });
    const best = people[0]?.contact;
    out.push({
      code: j.pick_id, title: j.title, employer: j.company, place: placeOf(j), score: j.fit?.score ?? 0, track: j.fit?.track_label ?? '', apply_url: /^https?:\/\//i.test(j.apply_url ?? '') ? j.apply_url : '',
      first_seen: j.first_seen ?? null, posted: postedLabel(j, nowISO), posted_at: j.posted_at ?? null, posted_precision: j.posted_at_precision ?? null, is_new: (hoursSince(j.first_seen, nowISO) ?? 1e9) <= 48, state,
      people: people.length, best_person: best ? `${best.name}${best.title ? `, ${best.title}` : ''}` : '', years: j.fit?.years_required ?? null, pay: payOf(j),
      checked: seen.ok, why: whyOf(j),
    });
  }
  out.sort((a, b) => (b.state ? 1 : 0) - (a.state ? 1 : 0) || b.score - a.score);
  // A list older than the ceiling is not delivered with a warning: it is withheld, and only what the candidate already started is shown (rule: nothing is shown that nothing has fetched).
  const roles = (fresh.ok ? out : out.filter(r => r.state)).slice(0, maxRows);

  const kits = new Map(stalledKits(pipeline, nowISO, 0, { jobs, liveness }).map(k => [k.key, k]));
  const dueFollow = new Set(followUpsDue(pipeline, nowISO, followUpDays).map(f => f.key));
  // The board shows what is in play; ignored and merely shortlisted roles are not applications, and a closed one is counted, not listed.
  const SET_ASIDE = ['ignored', 'shortlisted'];
  const pipe = entriesOf(pipeline).filter(e => !SET_ASIDE.includes(e.state)).map(e => {
    const sent = lastReached(e, e.state) ?? e.updated_at;
    const days = daysBetween(sent, nowISO) ?? 0;
    return { key: e.key, company: e.company ?? '', title: e.title ?? e.key, state: e.state, url: e.apply_url ?? '', days, when: days <= 0 ? 'today' : `${days} day${days === 1 ? '' : 's'} in this step`, next: (NEXT[e.state] ?? (() => ''))(days, followUpDays, { key: e.key, kit: kits.get(e.key), due: dueFollow.has(e.key) }) };
  }).sort((a, b) => a.days - b.days);

  // The same definition the daily screen uses (lib/network.mjs networkState): roles already asked about, or already applied to, drop out, and a follow-up is due once.
  const checked = fresh.ok ? rows.filter(j => showable(j.key, liveness, { nowISO, row: j }).ok) : [];
  const net = networkState(network, checked, { nowISO, wait: followUpDays, bar: Math.min(bar, referralBar) });
  const people = {
    contacts: net.contacts, paths_total: net.paths.length, rated: (network?.contacts ?? []).filter(c => c.warmth).length,
    paths: net.paths.slice(0, 15).map(p => ({ code: p.job.pick_id, role: p.job.title, employer: p.job.company, url: /^https?:\/\//i.test(p.job.apply_url ?? '') ? p.job.apply_url : '', who: `${p.best.contact.name}${p.best.contact.title ? `, ${p.best.contact.title}` : ''}${p.paths.length > 1 ? ` and ${p.paths.length - 1} more` : ''}`, submitted: p.submitted })),
    due: net.due.map(d => ({ name: d.contact.name, about: d.outreach.role || d.outreach.code || 'a role', days: d.days })),
    employers: employerDensity(network, checked, { limit: 12, bar: reviewBar }).map(e => ({ employer: e.employer, contacts: e.contacts, open_roles: e.open_roles })),
  };

  const data = {
    version: 1, built_at: nowISO, candidate, bar, referral_bar: referralBar,
    list: { generated_at: fresh.generated_at, age_hours: fresh.age_hours == null ? null : Math.round(fresh.age_hours), ok: fresh.ok, withheld: !fresh.ok, why: fresh.why, total: rows.length, eligible: fresh.ok ? out.length : roles.length, shown: roles.length, not_rechecked: unchecked, fresh_hours: FRESH_HOURS, max_age_hours: MAX_AGE_HOURS },
    today: { counts: today.counts, actions: today.actions }, roles, pipeline: pipe, people,
    interviews: interviewsAhead(pipeline, nowISO).map(i => ({ label: i.label, date: i.date, days: i.days })),
  };
  // A posting's own text must never close the script tag, open a comment or end the data block early.
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  // One pass over the template, so nothing the candidate's name or a posting says can be mistaken for a place to fill (and `$&` in a name means nothing).
  const title = `${String(candidate).replace(/[<>&"]/g, '')}: job search`;
  const html = readFileSync(TEMPLATE, 'utf8').replace(/__TITLE__|__DATA__/g, m => (m === '__TITLE__' ? title : json));
  return { html: stripEmDashes(html), data };
}

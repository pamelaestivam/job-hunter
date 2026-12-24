/**
 * today.mjs: where the search stands and the next three things to do. One definition, read by /today, /status and the line every
 * session opens with, so the three can never give different advice.
 *
 * Pure: `todayState(input)` gets everything it needs, including the clock.
 *
 * The order of the actions is the point, and it is fixed here: work that could be lost, then an interview that is near, then a blank
 * that stops an application, then a finished kit nobody sent, then a follow-up that is due, then a stale list, then new roles, then
 * the week's goal. A list of roles never comes before an application that is one step from being sent.
 */
import { daysBetween, entriesOf, everReached, lastReached, stalledKits } from './outcomes.mjs';

const hoursBetween = (from, to) => { const h = (Date.parse(to) - Date.parse(from)) / 36e5; return Number.isFinite(h) ? h : null; };
/** A date written by a person is a local day; half a day of slack keeps today's interview on the list whatever the clock's zone. */
const dayFloor = nowISO => new Date(Date.parse(nowISO) - 12 * 36e5).toISOString().slice(0, 10);
const RESPONDED = ['responded', 'interviewing'];
const notesOf = e => (Array.isArray(e.debriefs) ? e.debriefs : []);
const noteText = d => [d.her_read, d.reason_verbatim, d.stage].filter(Boolean).join(' ');
const name = e => `${e.company ?? '?'}, ${e.title ?? e.key}`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A note that says the follow-up WENT OUT. "Will follow up next week" and "no follow-up needed yet" are plans. */
const FOLLOWED = /\bfollowed[- ]?up\b|\bfollow[- ]?up (?:message |email |note )?(?:was |has been |is )?(?:sent|done)\b|\bsent (?:(?:a|the|my|one) )?(?:short )?follow[- ]?up\b/i;
const NOT_FOLLOWED = /\b(?:not|never|no|n't|will|should|to|must)\b[^.;]{0,20}\bfollow(?:ed)?[- ]?up\b|\bfollow[- ]?up (?:was |has )?not\b/i;
export const saysFollowedUp = text => String(text ?? '').split(/[.;\n]/).some(s => FOLLOWED.test(s) && !NOT_FOLLOWED.test(s));

/** Follow-ups that are due: sent N days ago or more, no reply, and no follow-up written down since it was sent. One per application. */
export function followUpsDue(pipeline, nowISO, days = 7) {
  const out = [];
  for (const e of entriesOf(pipeline)) {
    if (e.state !== 'applied') continue;
    const sent = lastReached(e, 'applied');
    const age = daysBetween(sent, nowISO);
    if (age === null || age < days) continue;
    const done = notesOf(e).some(d => saysFollowedUp(noteText(d)) && (!d.at || d.at >= sent));
    // After three times the wait a second message does more harm than good: the seat is treated as quiet and left alone.
    if (!done && age <= days * 3) out.push({ key: e.key, label: name(e), days: age, apply_url: e.apply_url ?? null });
  }
  return out.sort((a, b) => b.days - a.days);
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const DAY = '\\d{1,2}(?:st|nd|rd|th)?';
const DATE = `\\d{4}-\\d{2}-\\d{2}|${MONTH} ${DAY}(?:,? \\d{4})?|${DAY} (?:of )?${MONTH}(?:,? \\d{4})?`;
/** One written date as YYYY-MM-DD. Without a year it is the next such day after the note was written. */
function isoOf(text, writtenAt) {
  if (/^\d{4}-/.test(text)) return text;
  const m = MONTHS.indexOf(text.match(/[a-z]{3}/i)[0].toLowerCase()) + 1;   // the month's own first letters; a day's "th" has two
  const year = text.match(/\d{4}$/)?.[0];
  const day = text.replace(/\d{4}$/, '').match(/\d{1,2}/)?.[0];
  if (!m || !day) return null;
  const on = y => `${y}-${String(m).padStart(2, '0')}-${day.padStart(2, '0')}`;
  if (year) return on(year);
  const from = String(writtenAt ?? '').slice(0, 10);
  if (!/^\d{4}/.test(from)) return null;
  return on(from.slice(0, 4)) >= from ? on(from.slice(0, 4)) : on(Number(from.slice(0, 4)) + 1);
}
/** The interview dates that still stand after every note, in the order they were written: a date that was moved or cancelled is gone. */
export function interviewDates(notes) {
  const stand = new Set();
  for (const d of notes) {
    const text = noteText(d);
    const all = [...text.matchAll(new RegExp(`\\b(?:${DATE})(?![\\w-])`, 'gi'))].map(m => isoOf(m[0], d.at)).filter(Boolean);
    if (/\b(?:cancel\w*|called off)\b/i.test(text)) { if (all.length) all.forEach(x => stand.delete(x)); else stand.clear(); continue; }
    if (/\b(?:moved|reschedul\w*|postponed|pushed)\b/i.test(text) && all.length) {
      if (all.length > 1) all.slice(0, -1).forEach(x => stand.delete(x)); else stand.clear();
      stand.add(all.at(-1));
      continue;
    }
    for (const m of text.matchAll(new RegExp(`\\b(?:interview|screen|call|panel|onsite|round)\\b((?:(?!${DATE})[^\\n]){0,40}?)\\b(${DATE})(?![\\w-])`, 'gi'))) { const x = isoOf(m[2], d.at); if (x) stand.add(x); }
  }
  return [...stand];
}

/** Interviews written down in a note ("interview 2027-01-05", "interview round 2 on January 5"), from today on, soonest first. */
export function interviewsAhead(pipeline, nowISO, within = 14) {
  const out = [];
  for (const e of entriesOf(pipeline)) {
    if (!RESPONDED.includes(e.state)) continue;
    for (const date of interviewDates(notesOf(e))) {
      const inDays = Math.floor((Date.parse(`${date}T23:59:59.000Z`) - Date.parse(nowISO)) / 864e5);
      if (date >= dayFloor(nowISO) && inDays <= within) out.push({ key: e.key, label: name(e), date, days: Math.max(0, inDays ?? 0) });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** Applications sent in the last seven days. */
export const sentThisWeek = (pipeline, nowISO) => entriesOf(pipeline)
  .filter(e => everReached(e, 'applied') && daysBetween(lastReached(e, 'applied'), nowISO) < 7).length;

/**
 * Everything the opening line, /today and /status need.
 * input: { jobs, pipeline, liveness, intake, profile, nowISO, followUpDays, weeklyGoal, unsaved }
 *   unsaved: null (not checked) or [{ branch, files }]
 */
export function todayState({ jobs = null, pipeline = {}, liveness = null, intake = null, profile = {}, nowISO, followUpDays = 7, weeklyGoal = 5, unsaved = null }) {
  const rows = jobs?.jobs ?? [];
  const age = jobs?.generated_at ? hoursBetween(jobs.generated_at, nowISO) : null;
  const bar = profile.thresholds?.apply ?? 66;
  const open = j => !pipeline?.[j.key] || pipeline[j.key].state === 'shortlisted';
  const apply = rows.filter(j => (j.fit?.score ?? 0) >= bar && open(j) && !j.fit?.fatal);
  const fresh = apply.filter(j => { const h = hoursBetween(j.first_seen, nowISO); return h !== null && h <= 48; });
  const kits = stalledKits(pipeline, nowISO, 0, { jobs, liveness });
  const follow = followUpsDue(pipeline, nowISO, followUpDays);
  const ahead = interviewsAhead(pipeline, nowISO);
  const sent = sentThisWeek(pipeline, nowISO);
  const counts = {
    roles: rows.length, apply: apply.length, new_48h: fresh.length, list_age_hours: age === null ? null : Math.round(age),
    unsent_kits: kits.length, follow_ups_due: follow.length, interviews_ahead: ahead.length, sent_this_week: sent, weekly_goal: weeklyGoal,
    waiting: entriesOf(pipeline).filter(e => e.state === 'applied').length,
  };

  const actions = [];
  const add = (id, text, how) => actions.push({ id, text, how });
  if (unsaved?.length) add('unsaved', `Bring back work from an earlier session that never reached the main copy (${unsaved.map(u => u.branch).join(', ')}).`, 'node engine/save.mjs --check');
  for (const i of ahead.filter(x => x.days <= 3)) add('interview', `Prepare for the interview with ${i.label} on ${i.date}.`, `/interview ${i.key}`);
  if (intake && !intake.can_search) add('intake', 'Say what to search for: the titles, the towns and the level. Nothing else works well until then.', '/start');
  else if (intake && !intake.can_apply) add('intake', 'Fill in contact details and work authorization, about 10 minutes. After that you can apply with the resume you have.', '/start');
  for (const k of kits.slice(0, 2)) {
    add('kit', k.req_status === 'gone' ? `Close ${k.company}, ${k.title}: the posting is gone.` : `Send the application for ${k.company}, ${k.title}. ${k.days_waiting ? `It has been ready for ${plural(k.days_waiting, 'day')}` : 'It is ready'}.`, k.req_status === 'gone' ? `/log ${k.key} closed` : '/fill or /paste');
  }
  for (const f of follow.slice(0, 2)) add('follow-up', `Follow up with ${f.label}: sent ${plural(f.days, 'day')} ago, no reply yet. One short message, once.`, `then /log ${f.key} applied --note "followed up"`);
  if (age === null) add('refresh', 'Get the first list of open roles.', '/today');
  else if (age > 24) add('refresh', `Refresh the list: it is ${age > 48 ? `${Math.floor(age / 24)} days` : `${Math.round(age)} hours`} old.`, '/today');
  if (fresh.length) add('new', `Look at ${plural(fresh.length, 'new role')} worth applying to, best first: ${fresh.sort((a, b) => b.fit.score - a.fit.score).slice(0, 3).map(j => `${j.pick_id} ${j.company}`).join(', ')}.`, '/roles new');
  if (sent < weeklyGoal && apply.length && !(intake && !intake.can_apply)) add('apply', `Choose the next one to apply to. ${sent} of ${weeklyGoal} sent this week; ${plural(apply.length, 'role')} clear${apply.length === 1 ? 's' : ''} your bar.`, '/top20, then /pick');
  if (intake && intake.can_apply && !intake.can_tailor && intake.parts?.find(p => p.id === 'resume')) add('intake', 'Finish the resume part of the setup, so each application gets its own version.', '/start');
  return { counts, actions, follow_ups: follow, interviews: ahead, unsent: kits };
}

/** The screen a person reads. `n` actions, the counts in one line, nothing internal. */
export function renderToday(s, { n = 3 } = {}) {
  const c = s.counts;
  const L = [];
  L.push(c.list_age_hours === null ? 'No list of roles yet.' : `${plural(c.roles, 'open role')} in your towns, checked ${c.list_age_hours < 1 ? 'just now' : `${plural(c.list_age_hours, 'hour')} ago`}. ${c.apply} clear your bar, ${c.new_48h} of them new in the last two days.`);
  L.push(`Sent this week: ${c.sent_this_week} of ${c.weekly_goal}. Waiting for a reply: ${c.waiting}. Ready and not sent: ${c.unsent_kits}.`);
  L.push('', s.actions.length ? 'Next:' : 'Nothing is waiting on you today.');
  s.actions.slice(0, n).forEach((a, i) => L.push(`  ${i + 1}. ${a.text}  [${a.how}]`));
  if (s.actions.length > n) L.push(`  and ${s.actions.length - n} more after that.`);
  return L.join('\n');
}

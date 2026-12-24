/**
 * interview.mjs: interview practice and preparation for any client. The questions are general (engine/guides/interview-questions.json)
 * and hold nothing about anybody; the answers are the client's own, and every number in them is checked against their evidence bank.
 *
 * Pure: the caller passes the question file, the history, the profile and the clock. engine/interview.mjs reads and writes.
 */
export const newHistory = () => ({ version: 1, sessions: [] });

/** Words in a track's name and titles that say which question set tests it. Order matters: the first match is the closest. */
const FUNCTION_WORDS = Object.freeze({
  finance: /\b(?:financ\w*|fp&a|account(?:ing|ant)\w*|controll\w*|treasur\w*|audit\w*|budget\w*)\b/i,
  product: /\bproduct (?:manage\w*|owner\w*)\b/i,
  marketing: /\b(?:marketing|demand gen\w*|brand|content|campaign\w*|communications)\b/i,
  data: /\b(?:data|analytics?|analyst|evaluation|quality)\b/i,
  operations: /\b(?:operations|program|project|supply|logistics|warehouse|support)\b/i,
});

/** The question sets of a track (or of a posting's title): always general, then the closest function. */
export function setsFor({ id = '', label = '', title_exact = [], title = '' } = {}) {
  const text = [title, id.replace(/-/g, ' '), label, ...title_exact].join(' ; ');
  const hit = Object.entries(FUNCTION_WORDS).find(([, re]) => re.test(title || text)) ?? Object.entries(FUNCTION_WORDS).find(([, re]) => re.test(text));
  return ['general', ...(hit ? [hit[0]] : [])];
}

export const questionsIn = (bank, sets) => bank.questions.filter(q => sets.includes(q.set));

const DAY = 864e5;
const lastOf = (history, id) => history.sessions.filter(s => s.question === id).at(-1) ?? null;

/**
 * The next question: never asked and core first, then the one that felt weakest, then the one left longest. `exclude` skips the
 * ones already offered today. The same day gives the same answer until it is logged.
 */
export function nextQuestion(questions, history, nowISO, { exclude = [] } = {}) {
  const pool = questions.filter(q => !exclude.includes(q.id));
  const score = q => {
    const last = lastOf(history, q.id);
    if (!last) return 100 + (q.core ? 50 : 0);
    const days = Math.max(0, (Date.parse(nowISO) - Date.parse(last.at)) / DAY);
    return (5 - (last.rating ?? 3)) * 10 + Math.min(days, 30) - (days < 1 ? 1000 : 0);
  };
  return pool.map((q, i) => ({ q, s: score(q), i })).sort((a, b) => b.s - a.s || a.i - b.i)[0]?.q ?? null;
}

export function log(history, { question, rating = null, note = null, for: application = null }, nowISO) {
  if (rating !== null && !(Number.isInteger(rating) && rating >= 1 && rating <= 5)) throw new Error('the rating is a whole number from 1 (lost) to 5 (solid)');
  return { ...history, sessions: [...history.sessions, { at: nowISO, question, rating, ...(note ? { note } : {}), ...(application ? { for: application } : {}) }] };
}

/** Counted in local days as the person lives them: `offsetMinutes` is the zone's distance from UTC. */
export function progress(questions, history, nowISO, offsetMinutes = new Date(nowISO).getTimezoneOffset()) {
  const day = iso => new Date(Date.parse(iso) - offsetMinutes * 6e4).toISOString().slice(0, 10);
  const days = new Set(history.sessions.map(s => day(s.at)));
  let streak = 0;
  // Today not done yet does not break a run of days; it only does not count.
  for (let t = Date.parse(`${day(nowISO)}T00:00:00Z`) - (days.has(day(nowISO)) ? 0 : DAY); days.has(new Date(t).toISOString().slice(0, 10)); t -= DAY) streak++;
  const practised = questions.filter(q => lastOf(history, q.id));
  const weakest = practised.map(q => ({ q, r: lastOf(history, q.id).rating })).filter(x => x.r !== null && x.r <= 3).sort((a, b) => a.r - b.r).slice(0, 3);
  return { total: questions.length, practised: practised.length, core_left: questions.filter(q => q.core && !lastOf(history, q.id)).length, sessions: history.sessions.length, streak, done_today: days.has(day(nowISO)), weakest: weakest.map(x => ({ id: x.q.id, ask: x.q.ask, rating: x.r })) };
}

export const WORDS_PER_MINUTE = 140;
const HEDGES = /\b(?:kind of|sort of|i guess|maybe|just|hopefully|i think maybe|a little bit)\b/gi;
const LACK = /\b(?:i (?:don'?t|do not|have not|haven'?t|never|lack)|not (?:very )?experienced|no experience)\b[^.?!]{0,60}/gi;

/** What a machine can say about a spoken answer: its length, whether it holds a result, hedges, and sentences about what they lack. */
export function shapeOf(text, q) {
  const words = (String(text).match(/\S+/g) ?? []).length;
  const seconds = Math.round((words / WORDS_PER_MINUTE) * 60);
  const [lo, hi] = q?.seconds ?? [45, 120];
  const uniq = re => [...new Set((String(text).match(re) ?? []).map(x => x.trim().toLowerCase()))];
  return {
    words, seconds, length: seconds < lo ? 'short' : seconds > hi ? 'long' : 'good', target: [lo, hi],
    has_number: /\d/.test(text), mine: /\bI\b/.test(text), only_we: !/\bI\b/.test(text) && /\bwe\b/i.test(text), hedges: uniq(HEDGES), lacks: uniq(LACK),
  };
}

/**
 * The preparation page for one application: what the round tests, the questions most likely, the posting's own demands to match with a
 * story, and what to have by heart. It holds the employer's words and questions; the candidate's stories are written in by the session.
 */
export function renderPack({ job, sets, questions, quals, evidence, round = null, date = null, resume = null }) {
  const L = [`# Interview preparation: ${job.title}, ${job.company}`, ''];
  L.push(`${date ? `Date: ${date}. ` : ''}${round ? `Round: ${round}.` : 'Round: ask the recruiter which rounds there are and who is in each.'}`, '', `Posting: ${job.apply_url}`);
  if (resume) L.push(`The resume they have: ${resume}. Everything said has to match it.`);
  L.push('', '## What this employer asked for, and the story that answers it', '');
  const req = [...(quals.required ?? []), ...(quals.unsplit ?? [])].slice(0, 10);
  if (req.length) { L.push('| They ask for | Your story (one line, with its number) |', '|---|---|', ...req.map(r => `| The posting asks: ${r.replace(/\|/g, '/').replace(/\s+/g, ' ').slice(0, 220)} | |`)); } else L.push('The posting has no clear list. Read it again and write down the three things it repeats.');
  L.push('', '## Numbers to know by heart', '');
  L.push(...(evidence.length ? evidence.slice(0, 12).map(e => `- ${e}`) : ['None recorded yet. Two or three results per recent job go into the evidence bank first (`/start`).']));
  for (const s of sets) {
    const qs = questions.filter(q => q.set === s).slice(0, s === 'general' ? 6 : 8);
    if (!qs.length) continue;
    L.push('', s === 'general' ? '## Questions every round asks' : `## Questions this kind of role asks (${s})`, '');
    for (const q of qs) L.push(`- **${q.ask}**  ${q.listens_for}`);
  }
  L.push('', '## Questions to ask them', '', '- What would make you say, six months from now, that this was the right hire?', '- What is the hardest part of this job that the posting does not say?', '- How does this team decide when two people disagree on the numbers or the plan?', '', '## After the round', '', 'Within the hour: what was asked, what landed, what did not. `/log` keeps it.', '');
  return L.join('\n');
}

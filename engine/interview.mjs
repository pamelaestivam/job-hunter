#!/usr/bin/env node
/**
 * interview.mjs: a question a day, and a preparation page for a real interview.
 *
 *   node engine/interview.mjs today [--set finance]          the next question to practise
 *   node engine/interview.mjs another                        a different one, today
 *   node engine/interview.mjs check <question> --file <answer.txt>    length, hedges, and every number against the evidence bank
 *   node engine/interview.mjs log <question> --rating <1-5> [--note "..."]
 *   node engine/interview.mjs status                         what has been practised, what is weakest
 *   node engine/interview.mjs pack <code|key|company> [--round "hiring manager"] [--date YYYY-MM-DD]    writes applications/<dir>/INTERVIEW.md
 *
 * The answers themselves are never stored: only which question, when, how solid it felt, and a note if they want one. The questions are
 * engine/guides/interview-questions.json; the rules are engine/lib/interview.mjs.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { attestText, loadBank } from './attest.mjs';
import { resolveKey } from './apply.mjs';
import { log, newHistory, nextQuestion, progress, questionsIn, renderPack, setsFor, shapeOf } from './lib/interview.mjs';
import { qualifications } from './lib/jd.mjs';
import { writeFileAtomicSync, writeJsonAtomicSync } from './lib/atomic-write.mjs';
import { DATA_DIR, loadDataOrSync } from './lib/loaders.mjs';
import { APPLICATIONS_DIR_REL, profilePath, ROOT } from './lib/paths.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';

const STATE = join(DATA_DIR, 'interview-practice.json');
const readJson = (f, d) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : d);
export const readQuestions = () => readJson(join(ROOT, 'engine/guides/interview-questions.json'), { questions: [] });

/** Every line of the evidence bank that carries a number: what they will be asked to defend. */
export function numberedEvidence(bank) {
  const out = [];
  const walk = (v, k) => {
    if (k === 'never_claim' || String(k).startsWith('$')) return;
    if (typeof v === 'string') { if (/\d/.test(v) && !/^\d{4}(-\d\d)*$/.test(v)) out.push(v); } else if (v && typeof v === 'object') Object.entries(v).forEach(([kk, x]) => walk(x, Array.isArray(v) ? k : kk));
  };
  walk(bank?.evidence_bank ?? {}, '');
  return out;
}

const show = q => [`${q.ask}`, '', `  It listens for: ${q.listens_for}`, `  Shape: ${q.shape}`, `  About ${q.seconds[0]} to ${q.seconds[1]} seconds aloud. [${q.id}]`].join('\n');

export async function main(argv = process.argv.slice(2)) {
  const opt = n => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : null; };
  const [cmd = 'today', id] = argv.filter((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'));
  const bank = readQuestions();
  const profile = readJson(profilePath(), {});
  const tracks = [...(profile.tracks ?? [])].sort((a, b) => a.priority - b.priority);
  const sets = opt('set') ? ['general', opt('set')] : [...new Set(['general', ...tracks.flatMap(t => setsFor(t))])];
  const known = new Set(bank.questions.map(q => q.set));
  if (opt('set') && !known.has(opt('set'))) { console.error(`there is no set "${opt('set')}"; the sets are: ${[...known].join(', ')}`); return 2; }
  const mine = questionsIn(bank, sets);
  const history = readJson(STATE, newHistory());
  const nowISO = new Date().toISOString();
  const find = () => { const q = bank.questions.find(x => x.id === id); if (!q) throw new Error(`no question "${id}"; node engine/interview.mjs today prints one with its id in brackets`); return q; };

  if (cmd === 'today' || cmd === 'another') {
    const first = nextQuestion(mine, history, nowISO);
    const q = cmd === 'another' ? nextQuestion(mine, history, nowISO, { exclude: [first?.id] }) : first;
    if (!q) { console.error('no question found for these tracks'); return 1; }
    console.log(argv.includes('--json') ? JSON.stringify(q, null, 2) : show(q));
    return 0;
  }
  if (cmd === 'check') {
    const q = find();
    const text = opt('file') ? readFileSync(opt('file'), 'utf8') : opt('text');
    if (!text?.trim()) { console.error('give the answer: --file <path>, or --text "..."'); return 2; }
    const s = shapeOf(text, q);
    const problems = (await attestText(text)).filter(p => p.kind !== 'employer');
    console.log(`About ${s.seconds} seconds (${s.length === 'good' ? 'a good length' : `aim for ${s.target[0]} to ${s.target[1]}`}).`);
    if (s.only_we) console.log('It says "we" and never "I": which part was theirs?');
    if (!s.has_number && q.wants_number) console.log('No number in it: what changed, by how much, over what time?');
    if (s.hedges.length) console.log(`Hedges to drop: ${s.hedges.join(', ')}.`);
    if (s.lacks.length) console.log(`Says what they lack: "${s.lacks.join('"; "')}". Say the closest real work instead.`);
    for (const p of problems) console.log(`Not on record: "${p.token}". ${p.why}`);
    if (!problems.length) console.log('Every number in it is on record.');
    return 0;
  }
  if (cmd === 'log') {
    const q = find();
    if (opt('rating') === null) { console.error('give --rating 1 to 5: how solid did it feel?'); return 2; }
    writeJsonAtomicSync(STATE, log(history, { question: q.id, rating: Number(opt('rating')), note: opt('note'), for: opt('for') }, nowISO));
    console.log(`Logged. ${progress(mine, readJson(STATE, newHistory()), nowISO).streak} day(s) in a row.`);
    return 0;
  }
  if (cmd === 'status') {
    const p = progress(mine, history, nowISO);
    if (argv.includes('--json')) console.log(JSON.stringify(p, null, 2));
    else {
      console.log(`${p.practised} of ${p.total} questions practised, ${p.core_left} core one(s) still new. ${p.streak} day(s) in a row${p.done_today ? '' : ', none yet today'}.`);
      for (const w of p.weakest) console.log(`  felt weakest (${w.rating} of 5): ${w.ask} [${w.id}]`);
    }
    return 0;
  }
  if (cmd === 'pack') {
    const pipeline = loadDataOrSync('pipeline', {}) ?? {};
    const jobs = loadDataOrSync('jobs', { jobs: [] });
    const { key, error } = resolveKey(id, pipeline, jobs);
    if (!key) { console.error(error); return 1; }
    const root = join(ROOT, APPLICATIONS_DIR_REL);
    const dir = (existsSync(root) ? readdirSync(root) : []).find(d => readJson(join(root, d, 'job.json'), null)?.key === key);
    const job = dir ? readJson(join(root, dir, 'job.json'), null) : null;
    if (!job) { console.error(`${key} has no application folder, so there is no saved posting to prepare from: node engine/kit.mjs ${id}`); return 1; }
    const out = join(root, dir, 'INTERVIEW.md');
    if (existsSync(out) && !argv.includes('--replace')) { console.log(`${APPLICATIONS_DIR_REL}/${dir}/INTERVIEW.md is already there and may hold their notes; work in it, or pass --replace.`); return 0; }
    const s = setsFor({ title: job.title });
    const drive = readJson(join(root, dir, 'drive.json'), null);
    writeFileAtomicSync(out, renderPack({ job, sets: s, questions: bank.questions, quals: qualifications(job.description), evidence: numberedEvidence(await loadBank()), round: opt('round'), date: opt('date'), resume: drive?.url ?? drive?.web_view_link ?? null }));
    console.log(`Wrote ${APPLICATIONS_DIR_REL}/${dir}/INTERVIEW.md (questions: ${s.join(', ')}).`);
    return 0;
  }
  console.error('usage: node engine/interview.mjs [today | another | check <question> | log <question> --rating n | status | pack <application>]');
  return 2;
}

if (isEntrypoint(import.meta.url)) runAsCommand(main);

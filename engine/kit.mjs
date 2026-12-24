#!/usr/bin/env node
/**
 * kit.mjs, turn a pick into a ready-to-submit application kit.
 *
 *   node kit.mjs A1 A4 B2        build kits for those pick-ids from the latest run
 *   node kit.mjs --key=ebay:123  build by job key
 *   node kit.mjs --list          show what is currently pickable
 *
 * Produces, per job, under applications/<date>-<company>-<slug>/:
 *
 *   job.json      the full posting, including the JD text
 *   answers.json  every form field this ATS will ask, already answered
 *   KIT.md        the human-readable kit, the thing open next to the form
 *   TAILOR.md     the brief handed to the application-writer agent
 *
 * What this file does NOT do: write prose. Everything here is deterministic assembly
 * from the answer bank and the ATS field map. The judgment work, tailored bullets,
 * why-this-company, screening essays, is left as clearly-marked slots for the agent,
 * because those are the parts where an LLM genuinely beats a template and the parts
 * The candidate has to be able to defend in a room.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadJobs, loadPipeline, savePipeline, advance, loadSeen, resolvePick } from './lib/store.mjs';
import { campaignOf, DISPOSITION, describe as describeCampaign } from './lib/campaign.mjs';
import { sameCompanyApplications } from './lib/outcomes.mjs';
import { qualifications } from './lib/jd.mjs';
import { requirementsVerdict } from './lib/page-capture.mjs';
import { loadInbox } from './ingest.mjs';
import { stripEmDashes, stripEmDashesDeep } from './lib/house-style.mjs';
import { learnedEntries, learnedAsText } from './lib/learned-answers.mjs';
import { variantLabel, languageName, clientLanguages } from './lib/language-seat.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { KIT_FILES, kitRelPath, kitPath, CLIENT_DIR_REL, APPLICATIONS_DIR_REL, HARK_DIR_REL, LAYOUT, roleName } from './lib/paths.mjs';
import { kitWarnings } from './lib/intake-status.mjs';
import { readIntake } from './intake-status.mjs';
import { route, pullCommand, verifyCommand } from './lib/routes.mjs';
/** Names come from the team in youwork.json; the code names roles, never people. */
const CAND = roleName('candidate'), COACH = roleName('coach');
/** The client's own tailoring-brief lines (kit folder `tailor-notes.json`), or {} when it has none. */
const TAILOR_NOTES = (() => { const f = kitPath(KIT_FILES.tailorNotes); return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {}; })();
/** The toolkit's lines for a client with no notes of its own. Neutral on purpose: coaching for a track or a resume variant is the client's
 * own (its kit folder's tailor-notes.json), never shipped as a default another client would inherit. */
const GENERIC_NOTES = {
  'one_track': ['**One track only, never blend.**'],
  'layout': ['**Resume layout:** leave `layout` out of `tailor.json`; the assembler builds the standard layout. Fix the wording when a content gate refuses the overlay, never the layout.'],
  'submit_checklist': [],
};

/** Keys of a notes file that are not resume variants. */
// The language notes (`<language id>` and `<language id>_<variant id>`, from the client profile's "languages") are reserved too.
const RESERVED_NOTE_KEYS = new Set(['one_track', 'layout', 'submit_checklist', 'fallback_variant',
  ...Object.entries(clientLanguages()).filter(([k]) => !k.startsWith('$')).flatMap(([id, s]) => [id, ...(s.variants ?? []).map(v => `${id}_${v.id}`)])]);

/**
 * The coaching lines for a key: the client's own (tailor-notes.json in its kit folder) when it has them, else the toolkit's generic
 * ones. {client_folder}, {candidate} and {coach} are filled in, so a client's file never needs a name typed into it.
 */
const note = key => (key == null ? [] : (TAILOR_NOTES[key] ?? GENERIC_NOTES[key] ?? []))
  .map(l => l.replaceAll('{client_folder}', CLIENT_DIR_REL).replaceAll('{candidate}', CAND).replaceAll('{coach}', COACH));

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
const get = (obj, path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);

function detectAts(url, maps) {
  const u = (url || '').toLowerCase();
  for (const [name, m] of Object.entries(maps)) {
    if (name.startsWith('$')) continue;
    if ((m.detect ?? []).some(d => u.includes(d))) return name;
  }
  return null;
}

/**
 * Does this resolved value read as guidance rather than a literal answer?
 *
 * The double-underscore convention (`__ like this __`) is how the answer bank marks a
 * note to whoever fills the form, wherever it turns up, not only in the three sentinel
 * field names kit.mjs already special-cases. Exported and pure so it can be tested
 * directly, since the failure mode it exists to prevent (a guidance sentence typed
 * verbatim into a real employer field) has no forgiving middle ground to catch it in
 * review, only a test that fails before the fix and passes after.
 */
/**
 * The checks a link alone must trigger, because she asks for a resume with nothing but a link
 * (her instruction, 2026-10-10: "make sure that these would never be missed"). Each was missed
 * or nearly missed on a real kit, and each is printed in the brief's stop block, before writing:
 *
 *   - REMOTE BESIDE AN IN-BOX OFFICE. A posting listing "Remote (US)", San Jose and Seattle; the
 *     geo gate passes it on "San Jose", which says nothing about whether THIS seat sits there.
 *   - A THIN POSTING. One corpus row held a 449-character summary and no
 *     qualifications, and the first kit was briefed on that. A brief built on a summary tailors
 *     against a bar nobody has read.
 *   - NO FRESH LIVENESS. CLAUDE.md section 3 item 9: nothing reaches her that nothing has fetched
 *     recently. A verdict is good for 36 hours.
 */
export function briefStops(job, quals, nowISO) {
  const out = [];
  const locs = (Array.isArray(job.location) ? job.location : [job.location]).filter(Boolean).join(' · ');
  if (/\bremote\b/i.test(locs) && job.geo?.verdict === 'in_box') {
    out.push(`**The posting lists Remote alongside an in-box office** ("${locs.slice(0, 100)}"). Read the body and say which this seat is. A remote seat with no in-box office is outside the commute box (CLAUDE.md section 3, gate 1), whatever the location list says.`);
  }
  const len = String(job.description ?? '').length;
  if (len >= 2500 && !quals?.structured) {
    // A long posting whose list could not be recognised is not a summary: the bar is in the text, and somebody has to read it.
    out.push(`**No requirement list was recognised in this posting** (${len} characters, so the text is probably all here). Read \`job.json\` → \`description\` from start to end and write the minimum requirements down yourself before anything else. If it is cut short, get the page again: \`node engine/ingest.mjs <link> --force\`. Never tailor against a bar nobody has read.`);
  } else if (len < 1500 || !quals?.structured) {
    out.push(`**The description may be only a summary** (${len} characters${quals?.structured ? '' : ', no qualification list parsed'}). Before writing, get the full posting: \`node engine/ingest.mjs <link> --force\` (${route('ingest.yml', 'the runner\'s ingest.yml if blocked here; the trail it prints names the next route', 'add \`--render\` to read it in a browser; the trail it prints names the next route')}). Never tailor against a bar nobody has read.`);
  }
  if (quals?.recovered) {
    // Read out of running text, or from under a loosely worded heading: useful, and not proof that it is whole or that every line is a minimum.
    out.push('**The requirement list below was pieced together** (the posting writes its bar as running text or under an informal heading). Read `job.json` → `description` once, strike any line that is not a requirement, and add any that is missing, before writing.');
  }
  // THE REQUIREMENT LIST MUST HAVE BEEN SPLIT BY THE PAGE (the coach, 2026-10-24). A list that
  // exists only as one merged block in the employer's structured data is not a bar: one such block held
  // five minimum and ten preferred lines and was read as twelve minimums.
  const rq = job.provenance ? (job.provenance.requirements ?? requirementsVerdict({ description: job.description, structuredFields: job.provenance.structured_fields })) : null;
  // Every unverified kind stops the brief except `none_found`, which the thin-posting stop below already
  // covers in its own words.
  if (rq && rq.verified === false && rq.kind !== 'none_found') {
    out.push(`**The requirement list is NOT verified** (${rq.kind}: ${rq.reason}). Do not write against it and do not tell the candidate which lines are minimums. Get the page as a person sees it: \`node engine/ingest.mjs <link> --force --render\` (a real browser; the page's script hosts must be reachable, here or on a runner). A Hark capture already committed for the requisition is used if there is one, and is a fallback, never a step to wait on.`);
  }
  const cap = job.provenance?.capture;
  if (cap?.closed_notice) {
    out.push(`**The page itself shows a closed notice:** "${cap.closed_notice}" (${cap.source}, ${cap.captured_at ?? 'time not recorded'}). Do not build on this requisition.`);
  }
  const lv = job.liveness;
  const ageH = lv?.checked_at ? (Date.parse(nowISO) - Date.parse(lv.checked_at)) / 3.6e6 : Infinity;
  if (lv?.state !== 'live' || !(ageH <= 36)) {
    out.push(`**Not confirmed open in the last 36 hours** (${lv?.state ?? 'never checked'}${lv?.checked_at ? `, checked ${lv.checked_at}` : ''}${cap && !cap.closed_notice && (cap.status_controls ?? []).some(c => /apply/i.test(c)) ? `; a ${cap.source} of the page at ${cap.captured_at ?? 'an unrecorded time'} showed "${(cap.status_controls ?? []).find(c => /apply/i.test(c))}" and no closed notice, which is evidence, not a verdict` : ''}). Run ${route('verify-live.yml', '\`verify-live.yml\` with this pick', `\`${verifyCommand(job.pick_id ?? job.key)}\``)} before the resume reaches the candidate (CLAUDE.md section 3, item 9).`);
  }
  return out;
}

/**
 * Where a requisition's kit lives. ONE directory per requisition, for its whole life.
 *
 * A kit already in the ledger keeps its directory: a `--rebuild` rewrites the kit IN PLACE.
 * Found 2026-10-08 rebuilding a kit a day after it was made: the directory name
 * carried TODAY's date, so the rebuild created `2026-10-08-<employer>-...` beside `2026-10-07-<employer>-...`,
 * pointed the ledger at the new, empty one, and orphaned the old one with her tailoring and Drive
 * record in it. That is how "kits on disk the ledger does not claim" grows.
 */
export function kitDirFor(job, pipeline, today) {
  const held = pipeline?.[job.key]?.dir;
  if (held) return held;
  return join(APPLICATIONS_DIR_REL, `${today}-${slug(job.company)}-${slug(job.title)}`);
}

export function isGuidanceValue(value) {
  return typeof value === 'string' && /^__.+__$/.test(value.trim());
}

/** Resolve an answer-bank path, including the two computed values. */
export function resolveAnswer(bank, path) {
  // A literal answer. ats-fields.json had no way to express one, so the Workday field
  // whose answer is simply "Mobile" was resolved as a bank path, came back undefined, and
  // the kit told her to leave a REQUIRED field blank on the longest form she fills.
  if (typeof path === 'string' && path.startsWith('$literal:')) return path.slice('$literal:'.length);
  // A blank bank (a client before intake) answers null, never the words "undefined undefined" in a form field.
  if (path === 'identity.full_name_computed') return [bank.identity?.first_name, bank.identity?.last_name].filter(Boolean).join(' ') || null;
  if (path === 'logistics.current_company_computed') {
    const latest = bank.work_history?.[0];
    // Someone still in the job is there now; the "currently searching" wording is for a job that ended.
    if (latest?.current === true) return latest.company;
    return latest ? `${latest.company} (most recent, currently searching full-time)` : null;
  }
  return get(bank, path);
}

/** Does the candidate send the resume they already have? True when tailored resumes are off, or the resume source is not ready. */
const ownResume = intake => !!intake && (LAYOUT.modules.resume === false || !intake.can_tailor);

export function renderKit({ job, ats, atsMap, bank, answers, intake = null }) {
  const f = job.fit;
  const L = [];
  // `level.notes` is an array of {text, adverse} objects, so joining it rendered
  // "[object Object]" straight into the comp guidance she reads while filling the form.
  // It was also the wrong field: those are SENIORITY notes, not a compensation band.
  // The employer's own posted band is the thing worth quoting here.
  const band = f.comp_band;
  const compBand = band
    ? `$${band.min.toLocaleString()}–$${band.max.toLocaleString()} posted by them`
    : (f.tracks[0]?.breakdown.level.notes ?? []).map(n => n.text).join('; ');

  L.push(`# ${job.title}`);
  L.push(`## ${job.company} · ${(job.geo?.matched?.[0] ?? '').replace(/\b\w/g, c => c.toUpperCase())}`);
  L.push('');
  L.push(`**[→ Open the application form](${job.apply_url})**`);
  L.push('');
  L.push(`| | |`);
  L.push(`|---|---|`);
  L.push(`| Fit score | **${f.score}** / 100 |`);
  L.push(`| Track | ${f.track_label} |`);
  L.push(ownResume(intake)
    ? `| Resume to use | the one the candidate already has (${LAYOUT.modules.resume ? 'the tailored one is not set up yet' : 'tailored resumes are off for this client'}) |`
    : `| Resume to use | \`${f.resume_variant}\` |`);
  L.push(`| ATS | ${ats ?? 'unknown, read the form and adapt'} |`);
  L.push(`| Realistic time | ~${atsMap?.typical_time_minutes ?? '?'} min with this kit |`);
  if (job.first_seen) L.push(`| First seen | ${job.first_seen.slice(0, 10)} |`);
  if (job.compensation) L.push(`| Posted comp | ${job.compensation} |`);
  L.push('');

  if (intake) for (const l of kitWarnings(intake)) L.push(l);

  L.push('## Why this one');
  L.push('');
  for (const w of f.why) L.push(`- ${w}`);
  L.push('');

  if (f.concerns.length) {
    L.push('## Where you are light, know this before the screen');
    L.push('');
    for (const c of f.concerns) L.push(`- ${c}`);
    L.push('');
    L.push('*None of these are reasons not to apply. They are the questions to have an answer ready for.*');
    L.push('');
  }

  if (atsMap?.fill_order) {
    L.push('## Fill it in this order');
    L.push('');
    atsMap.fill_order.forEach((s, i) => L.push(`${i + 1}. ${s}`));
    L.push('');
  }

  L.push('## Every field, already answered');
  L.push('');
  L.push('| Field | What to put |');
  L.push('|---|---|');
  for (const a of answers.fields) {
    const v = a.value == null ? (a.needs_you ? '**ask the candidate** (not in the answer bank yet)' : '*(leave blank)*')
      : a.kind === 'file' ? `**${a.value}**`
      : a.kind === 'repeating' ? '*(see the structured block below)*'
      : String(a.value).length > 90 ? String(a.value).slice(0, 90) + '…'
      : String(a.value);
    L.push(`| ${a.label}${a.required ? ' *' : ''} | ${v.replace(/\|/g, '\\|')} |`);
  }
  L.push('');
  L.push('`*` = required. Long answers are in `answers.json` in full.');
  L.push('');

  if (atsMap?.gotchas?.length) {
    L.push('## Traps on this ATS');
    L.push('');
    for (const g of atsMap.gotchas) L.push(`- ${g}`);
    L.push('');
  }

  if (ats === 'workday') {
    L.push('## Work history, in the order Workday wants it');
    L.push('');
    L.push('| Company | Title | From | To | Location |');
    L.push('|---|---|---|---|---|');
    for (const w of bank.work_history ?? []) L.push(`| ${w.company} | ${w.title} | ${w.start ?? ''} | ${w.end ?? (w.current ? 'Present (tick "I currently work here")' : '**ask the candidate**')} | ${w.location ?? ''} |`);
    L.push('');
    L.push('| School | Credential | From | To |');
    L.push('|---|---|---|---|');
    for (const e of bank.education ?? []) L.push(`| ${e.school} | ${[e.degree, e.field].filter(Boolean).join(', ')} | ${e.start ?? ''} | ${e.end ?? ''} |`);
    L.push('');
  }

  L.push('## Screening answers, generated per job');
  L.push('');
  L.push('> **`[agent: application-writer]`** Fill this section against the job description in');
  L.push('> `job.json`. Rules: every claim must trace to `evidence_bank` in the answer bank, in the candidate\'s');
  L.push('> voice, under 120 words per answer, no invented numbers. Anything in `never_claim` is');
  L.push('> off-limits. Where the posting asks for something the candidate\'s history does not cover, answer with the nearest');
  L.push('> real evidence. Never write what they lack, and never make it up: if nothing true fits, ask the candidate.');
  L.push('');
  L.push('- [ ] **Why this company?**, ');
  L.push('- [ ] **Why this role?**, ');
  L.push('- [ ] **Any custom screening question on the form**, ');
  L.push('');

  // The compounding part. /fill appends every approved answer to `learned_answers`, and
  // every later kit gets them back, previously that instruction wrote to a key nothing
  // created and nothing read, so application #14 was exactly as slow as application #1.
  const learned = learnedEntries(bank);
  if (learned.length) {
    L.push(`### Already answered on a previous application (${learned.length})`);
    L.push('');
    L.push('*Approved by the candidate, already attested. Reuse verbatim unless this form asks it differently.*');
    L.push('');
    L.push('*An approved essay below that fits a question this posting asks (someone you learned from, feedback you disagreed with, why you left) is copied into this kit\'s answers.json `screening_answers` under a plain key such as learned_from, so the Hark packet prints it for this role and the pre-flight asks nothing. Copy only one written for the same kind of role.*');
    L.push('');
    for (const [q, a] of learned) {
      L.push(`**${q}**`);
      L.push('');
      L.push(learnedAsText(a));
      L.push('');
    }
  }

  L.push('## Compensation, if the form forces it');
  L.push('');
  L.push(`- **Say this:** ${bank.compensation?.deflection_text ?? '*(not in the answer bank yet; see the top of this file)*'}`);
  L.push(`- **If a number is hard-required:** use the midpoint for this req's band${compBand ? ` (this posting reads as: ${compBand})` : ''}, never your floor, never a figure you would be unhappy with.`);
  L.push('');

  L.push('## Before you hit submit');
  L.push('');
  L.push(ownResume(intake) ? '- [ ] The resume attached is the candidate\'s current one' : '- [ ] The resume attached is the **`' + f.resume_variant + '`** variant, not the other one');
  for (const l of note('submit_checklist')) L.push(l);
  L.push('- [ ] Every number in the application appears in `evidence_bank`');
  // The words follow the client's own set-up: a second approver only when the team has a coach, the Hark agent only where it is used.
  const approver = LAYOUT.people.some(p => p.role === 'coach') ? 'you or ' + COACH : 'you';
  const hark = existsSync(join(ROOT, HARK_DIR_REL));
  L.push('- [ ] Nothing was advanced or submitted without a clear go-ahead in chat from ' + approver + ' (this system\'s own tools never click Next or Submit' + (hark ? '; only Hark may, after that go-ahead)' : ')'));
  L.push('');
  L.push(`---`);
  L.push(`*Kit generated ${new Date().toISOString()} · job key \`${job.key}\` · pick \`${job.pick_id}\`*`);
  return L.join('\n');
}

/**
 * The brief the application-writer agent builds her resume from.
 *
 * This used to be assembled almost entirely out of the SCORER's output, "the description
 * leans on: positioning, messaging, go-to-market", which is a list of what the rubric
 * noticed, not of what the hiring manager wrote down as the bar. The writer then tailored
 * against the rubric instead of against the job, and the one thing a resume has to do in
 * 2026 (mirror the required-skill vocabulary the ATS and the human both screen on) had no
 * source at all in the brief.
 *
 * So the employer's own qualification list now leads it, verbatim and in their order, and
 * the two things that decide whether the application is worth writing at all, a passed
 * application window and a seniority reality the title hides, are stated at the top
 * rather than buried in a concerns list.
 */
export function renderTailorBrief({ job, bank, now = new Date().toISOString() }) {
  const f = job.fit;
  const b = f.tracks[0].breakdown;
  const quals = qualifications(job.description);
  const L = [];
  L.push(`# Tailoring brief, ${job.title} @ ${job.company}`);
  L.push('');
  L.push(`**Resume variant:** \`${f.resume_variant}\` · **Track:** ${f.track_label} · **Score:** ${f.score}/100`);
  L.push('');
  for (const l of note('layout')) L.push(l);
  L.push('');

  /* ── Stop-and-read, before any writing happens ────────────────────────────── */
  const stop = [];
  if (f.deadline_passed) {
    stop.push(`**The employer's stated application window closed ${f.application_deadline}.** Open the apply link and confirm the form is still live before you write a word of this.`);
  }
  const seniorInBody = (b.level.notes ?? []).find(n => /description calls this a senior role/i.test(n.text));
  if (seniorInBody) {
    stop.push('**The title is mid-level but the description calls this a senior role.** Do not answer that by inflating the candidate: the `never_claim` list below forbids a senior-band scope claim and it is not negotiable. Answer it with scope and ownership evidence at the candidate\'s real level, and expect the level question in the screen.');
  }
  if (job.geo?.verdict === 'ambiguous') {
    stop.push(`**This posting never said where the desk is.** It listed: "${String(job.geo.evaluated ?? '').slice(0, 80)}". Confirm the office is inside the commute box before spending a session here.`);
  }
  stop.push(...briefStops(job, quals, now));
  if (stop.length) {
    L.push('## ⛔ Read this before you write anything');
    L.push('');
    for (const s of stop) L.push(`- ${s}`);
    L.push('');
  }

  /* ── The employer's own bar ───────────────────────────────────────────────── */
  L.push("## What the employer actually asked for, in their words");
  L.push('');
  if (quals.structured) {
    if (quals.required.length) {
      L.push('**Stated as required, every one of these needs an answer on the page or a deliberate decision not to answer it:**');
      L.push('');
      for (const r of quals.required) L.push(`- [ ] ${r}`);
      L.push('');
    }
    if (quals.preferred.length) {
      L.push('**Stated as preferred, a miss here is not a disqualification, do not talk the candidate out of applying over one:**');
      L.push('');
      for (const r of quals.preferred) L.push(`- ${r}`);
      L.push('');
    }
    // The one degradation that used to look like a complete answer. A preferred list with
    // no required one beside it is far more often a parse miss than an employer who asked
    // for nothing, and printing only the optional half, under a caption saying a miss
    // here does not disqualify, is the exact inversion this section exists to prevent.
    if (quals.required_missing) {
      L.push('> ⚠️ **Only a PREFERRED list was found, no required one.** That is unusual and is');
      L.push('> more likely a parse miss than an employer with no bar. **Read `job.json` →');
      L.push('> `description` and confirm there is genuinely no required section before you treat');
      L.push('> the list above as the whole ask.** Everything above is optional by definition; if a');
      L.push('> required section exists and was missed, you would be tailoring to nice-to-haves.');
      L.push('');
    }
    // The checklist can look complete and still be missing the line that decides it.
    // Employers write the degree-and-years bar as prose under the heading rather than as a
    // bullet, and only bullets are captured, so on 14 of the 106 committed postings the
    // one gating requirement was absent from a brief that carried no warning at all.
    if (quals.dropped_prose.length) {
      L.push(`> ⚠️ **The bar below may be missing its education / seniority line.** ${quals.dropped_prose.length} unbulleted`);
      L.push('> line(s) under the qualification heading state a degree or a years requirement and were');
      L.push('> not captured as checklist items. Verbatim:');
      L.push('>');
      for (const p of quals.dropped_prose.slice(0, 3)) L.push(`> - *${p.slice(0, 300)}*`);
      L.push('>');
      L.push('> **Judge the application against these too.** This is usually the line that decides');
      L.push('> whether the application is worth writing at all.');
      L.push('');
    }
    L.push('> Work the required list with the `gap-analysis` skill: mark each hit, near-miss and');
    L.push('> genuine miss, and decide per line whether it is framable or has to be conceded. Mirror');
    L.push('> their nouns, not your synonyms for them (`skills-based-screening`), and mirror them in');
    L.push('> sentences that describe what the candidate did, never as a keyword list. Stuffing now actively');
    L.push('> hurts against 2026 skills-based screening.');
    L.push('');
  } else {
    L.push('*This posting has no structured qualification list, it is prose. Read `job.json` →');
    L.push('`description` in full and derive the bar yourself; do not tailor against the keyword');
    L.push('hits below, they are what the ranking rubric noticed, not what the employer asked for.*');
    L.push('');
  }
  if (quals.unsplit?.length) {
    L.push('**Listed together by the employer\'s structured data, minimum and preferred NOT separated (unverified, do not read any line as a minimum):**');
    L.push('');
    for (const r of quals.unsplit) L.push(`- ${r}`);
    L.push('');
  }
  const capInfo = job.provenance?.capture;
  if (capInfo) {
    L.push(`**What the page itself shows (${capInfo.source}${capInfo.captured_at ? `, ${capInfo.captured_at}` : ''}):**`);
    L.push('');
    const c = capInfo.counts ?? {};
    L.push(`- Lists: ${c.responsibilities ?? 0} responsibilities, ${c.minimum ?? 0} minimum, ${c.preferred ?? 0} preferred${c.qualifications ? `, ${c.qualifications} under a plain Qualifications heading` : ''}`);
    if (capInfo.compensation) L.push(`- Pay as the page states it: ${capInfo.compensation.raw}`);
    if (capInfo.departments?.length) L.push(`- Departments: ${capInfo.departments.join(', ')}`);
    if (capInfo.locations?.length) L.push(`- Locations on the page: ${capInfo.locations.join(' · ')}`);
    L.push(`- Status: ${capInfo.closed_notice ? `CLOSED NOTICE "${capInfo.closed_notice}"` : 'no closed or filled notice'}${capInfo.status_controls?.length ? `; controls shown: ${capInfo.status_controls.join(', ')}` : ''}`);
    for (const n of (capInfo.not_on_page ?? []).slice(0, 8)) L.push(`- The page does not say: ${n}`);
    L.push('');
  }
  if (quals.responsibilities.length) {
    L.push('<details><summary>What they say the job is, day to day</summary>');
    L.push('');
    for (const r of quals.responsibilities.slice(0, 12)) L.push(`- ${r}`);
    L.push('');
    L.push('</details>');
    L.push('');
  }

  /* ── What the ranking saw, clearly labelled as a second-order signal ───────── */
  L.push('## What the ranking saw');
  L.push('');
  L.push(`- Title match: **${b.title.band}** on "${b.title.hit ?? '-'}"`);
  // The range TOP, not just its floor. score.mjs was taught to carry `years_top` precisely
  // because a range collapsing to its low end made a hard-ceiling req read as "squarely
  // your band", and this line kept printing the floor alone, so on 27 reqs the top was
  // invisible in the whole document, and on the ones where the level note IS adverse the
  // brief contradicted itself three sections later.
  if (b.level.years_required != null) {
    L.push(b.level.years_top
      ? `- Wants ${b.level.years_required}–${b.level.years_top} years`
      : `- Wants ${b.level.years_required}+ years`);
  }
  if (b.edge.hits.length) L.push(`- **Asks for strengths few applicants bring:** ${b.edge.hits.join('; ')}`);
  if (b.body.hits.length) L.push(`- Rubric keyword hits (a ranking signal, *not* a tailoring checklist): ${b.body.hits.join(', ')}`);
  if (b.delight.hits.length) L.push(`- Perks worth noting in the screen: ${b.delight.hits.join('; ')}`);
  if (f.comp_band) L.push(`- Posted band: $${f.comp_band.min.toLocaleString()}–$${f.comp_band.max.toLocaleString()}`);
  L.push('');

  /* ── Top third ────────────────────────────────────────────────────────────── */
  L.push('## Top-third instruction');
  L.push('');
  L.push('The top third of the page decides this, summary, core skills, and the first block.');
  L.push(`Load it with the evidence *this* req names, in the req's own vocabulary. Use`);
  L.push('`resume-rubric` and `skills-based-screening` for the page, `impact-quantification` before');
  L.push('any number goes on it, and `voice-and-tone` so it still sounds like the candidate.');
  L.push('');
  L.push('**Software reads it first, one requirement at a time.** Every minimum requirement the evidence below supports is shown inside a job, as something');
  L.push('done, never only in the skills list. After `engine/resume.mjs`, `node engine/resume-screen.mjs <this folder>` runs that reading; deliver when it says ready, or that the page is as strong as the record allows.');
  // The coaching lines per resume variant: the client's own (tailor-notes.json in its kit folder) when it has them, else the
  // toolkit's generic ones. Moved out of this file on 2026-12-12; client 1's brief prints the same words as before.
  // The lines for this seat's own resume variant; a variant with no lines of its own uses the client's `fallback_variant`.
  // Note keys that are not a resume variant are reserved, so a variant that happens to share a name cannot print them.
  const v = f.resume_variant;
  const variant = (!RESERVED_NOTE_KEYS.has(v) && Array.isArray(TAILOR_NOTES[v] ?? GENERIC_NOTES[v])) ? v : TAILOR_NOTES.fallback_variant;
  L.push('');
  for (const l of note(variant)) L.push(l);
  // A language-gated seat: the language is why the seat is open, the function picked the resume above.
  {
    const lang = (job.fit?.tracks ?? []).find(t => t?.track === f.track)?.breakdown?.language;
    if (lang?.applicable) {
      L.push('');
      L.push('**' + languageName(lang.language) + ' seat.** The posting requires ' + variantLabel(lang.variant, lang.language) + (lang.kind === 'alternative' ? ' (as one of two accepted languages)' : '') + ': "' + lang.quote + '"');
      for (const l of note(lang.language)) L.push(l);
      // The notes for the variant the posting names; when it names several, the notes for every variant.
      const variants = lang.variant === 'both' ? (clientLanguages()[lang.language]?.variants ?? []).map(x => x.id) : [lang.variant];
      for (const vid of variants) for (const l of note(`${lang.language}_${vid}`)) L.push(l);
    }
  }
  L.push('');
  for (const l of note('one_track')) L.push(l);
  L.push('');

  L.push('## Evidence you may draw on');
  L.push('');
  for (const [k, v] of Object.entries(bank.evidence_bank ?? {})) {
    if (k.startsWith('$') || k === 'never_claim') continue;
    L.push(`**${k}**, ${v}`);
    L.push('');
  }
  L.push('## Hard limits');
  L.push('');
  for (const n of bank.evidence_bank?.never_claim ?? []) L.push(`- ✗ ${n}`);
  L.push('');
  L.push('*`engine/attest.mjs` enforces these and exits non-zero. It is a gate, not a suggestion,');
  L.push('and it is not to be weakened to make a draft pass.*');
  L.push('');
  L.push('## Gaps to bridge honestly');
  L.push('');
  for (const c of f.concerns) L.push(`- ${c}`);
  L.push('');
  L.push('---');
  L.push('');
  L.push('*The full job description is in `job.json` under `description`.*');
  return L.join('\n');
}

export async function main(argv = process.argv.slice(2)) {
  const opt = (n, d) => (argv.find(a => a.startsWith(`--${n}=`)) || `=${d}`).split('=').slice(1).join('=');
  const [bankBase, maps, payload] = await Promise.all([
    readFile(join(ROOT, kitRelPath(KIT_FILES.answerBank)), 'utf8').then(JSON.parse),
    readFile(join(HERE, 'kit', 'ats-fields.json'), 'utf8').then(JSON.parse),
    loadJobs(),
  ]);

  // Local PII override, if the coach has moved the identity block out of git.
  const localPath = join(HERE, 'kit', 'answers.local.json');
  const bank = existsSync(localPath)
    ? { ...bankBase, ...JSON.parse(await readFile(localPath, 'utf8')) }
    : bankBase;

  /**
   * A requisition that arrived as a LINK rather than out of a scout run.
   *
   * `data/inbox/` records are already in corpus shape (that was the whole point of
   * `lib/ingest.mjs` normalising to it), so from here down the two paths are the same code.
   * What differs is only where the row came from and what the ledger can say about it: an
   * ingested role has no sighting history, so the closed-requisition check below has nothing
   * to consult and correctly says nothing rather than guessing.
   *
   * See docs/16 D1 for why these live outside `data/jobs.json` and must stay outside it.
   */
  // `--inbox=<key>`, `--inbox <key>` (a key holds a colon), or a bare `--inbox` with the U codes beside it. Until 2026-12-24 the
  // spaced form, which is the one every command prints, matched nothing.
  const spaced = argv[argv.indexOf('--inbox') + 1];
  const inboxWanted = opt('inbox', '') || (argv.includes('--inbox') ? (/^[^-].*:/.test(spaced ?? '') ? spaced : '*') : '');
  const inboxRecords = inboxWanted ? await loadInbox() : [];
  const inboxJobs = inboxRecords.map(r => ({ ...r.job, provenance: r.provenance }));

  const jobs = payload.jobs ?? [];
  if (!jobs.length && !inboxJobs.length) {
    console.error('No jobs in data/jobs.json and nothing in data/inbox/.');
    console.error(`${route('scout.yml', 'Run the scout workflow (Actions → scout → Run workflow)', `Refresh the list with ${pullCommand()}`)}, or feed a link: node engine/ingest.mjs <url>`);
    return 1;
  }

  if (argv.includes('--list')) {
    for (const j of jobs) console.log(`${j.pick_id.padEnd(4)} ${String(j.fit.score).padStart(3)}  ${j.company.padEnd(22)} ${j.title}`);
    for (const j of await loadInbox().then(rs => rs.map(r => r.job))) {
      console.log(`${String(j.pick_id).padEnd(4)} ${String(j.fit.score).padStart(3)}  ${j.company.padEnd(22)} ${j.title}   (from a link)`);
    }
    return 0;
  }

  const byKey = opt('key', '');
  /**
   * `U` ids are inbox picks (docs/16 D2), deliberately outside scout's own bands so an id
   * from a link can never be confused with one from a run. Everything else resolves against
   * the corpus BY NUMBER.
   *
   * The letter class used to be spelled out (`[A-DU]`) with a comment explaining that this
   * pattern is the only thing standing between a typo and a silent no-op, and that adding a
   * band to the digest without adding its letter here ships a code she can read, type, and be
   * told does not exist. That comment was right and the design it defended was the reason the
   * hazard existed: two bands landed on 2026-08-27 (`E`, `W`) and this line would have eaten
   * both. The letter is advice, it moves, and the docs already tell her to match on the
   * number, so the code now does what the docs say and the hazard is gone rather than guarded.
   *
   * The number is unique across the corpus by construction (assignPickIds retires a number
   * for as long as the ledger remembers it), so matching on it cannot be ambiguous.
   */
  // "A1, A4" arrives as "A1," and "A4": a comma is a separator, never part of a code.
  const picks = argv.filter(a => !a.startsWith('-')).flatMap(a => a.split(',')).map(a => a.trim()).filter(a => /^[A-Z]?\d+$/i.test(a)).map(s => s.toUpperCase());
  const isInboxCode = c => /^U\d+$/.test(c);
  const fromInbox = inboxWanted === '*'
    ? inboxJobs.filter(j => picks.some(c => isInboxCode(c) && c === j.pick_id))
    : inboxWanted
      ? inboxJobs.filter(j => j.key === inboxWanted || j.pick_id === inboxWanted.toUpperCase())
      : [];
  const corpusPicks = picks.filter(c => !isInboxCode(c));
  const selected = [
    ...(byKey
      ? jobs.filter(j => j.key === byKey)
      : corpusPicks.map(c => resolvePick(jobs, c)).filter(Boolean)),
    ...fromInbox,
  ];
  // A code that resolves to nothing is an ERROR, not a quiet omission. Asking for three roles
  // and getting two kits with no explanation is how a requisition falls out of a campaign.
  const unresolved = byKey ? [] : corpusPicks.filter(c => !resolvePick(jobs, c));
  if (unresolved.length) {
    console.error(`✗ no requisition in the ${payload.generated_at} run carries ${unresolved.join(', ')}.`);
    console.error('  Only the NUMBER identifies a requisition; the letter is the band and it moves.');
    console.error('  If the number is right and this still fails, the req closed. `node engine/kit.mjs --list`.');
  }

  /**
   * A KIT IS EXPENSIVE. Do not build one for a requisition a fetch proved dead.
   *
   * This is the same rule as the shortlist emit gate and it belongs here for a different reason:
   * shortlist protects her from clicking a dead link, and this protects the most expensive thing
   * the system does. Building a kit means assembling and attesting a tailored resume, rendering
   * it, gating the layout and uploading it to Drive, and the KPI board is currently red on six
   * finished kits nobody has sent. Spending that on a closed requisition is worse than wasted:
   * it becomes a seventh unsent kit that looks exactly like the six real ones.
   *
   * Only a PROVEN death stops it. An unverified role is built as normal, because a check that
   * has not run yet is not a reason to refuse her work, and blocking on our own scheduling is
   * how a gate turns into something people disable.
   */
  const deadPicks = selected.filter(j => j.liveness?.state === 'gone' || j.liveness?.state === 'closed');
  if (deadPicks.length) {
    console.error(`\n✗ ${deadPicks.length} of these requisition(s) are NOT open, so no kit will be built:\n`);
    for (const j of deadPicks) {
      console.error(`  ${j.liveness.state.toUpperCase()}  ${j.pick_id}  ${j.company} ${j.title}`);
      console.error(`         checked ${j.liveness.checked_at}  ${j.apply_url}`);
    }
    console.error('\n  A kit is a tailored resume, an attestation, a layout gate and a Drive upload.');
    console.error('  Re-run scout so the corpus rebuilds without them, or pick a different role.');
    return 1;
  }

  if (!selected.length) {
    if (inboxWanted && inboxWanted !== '*') {
      console.error(`Nothing in data/inbox/ matches "${inboxWanted}".`);
      console.error('What is in there: node engine/ingest.mjs --list');
    } else {
      console.error(`Nothing matched. Try: node kit.mjs --list`);
    }
    return 1;
  }

  // H16: never package a requisition that has already closed.
  //
  // store.mjs has always computed this flag faithfully and kit.mjs never consulted it, so
  // /pick would happily build a 22-minute Workday kit for a req the employer took down, 
  // and she would only find out at the form. The ledger knows; it just was not asked.
  const seenLedger = await loadSeen();
  const dead = selected.filter(j => seenLedger[j.key]?.closed);
  if (dead.length) {
    for (const j of dead) {
      console.error(`✗ ${j.pick_id} ${j.company}, ${j.title}`);
      console.error(`    This requisition closed on ${String(seenLedger[j.key].closed_at ?? '').slice(0, 10) || 'an earlier run'}. Not building a kit for it.`);
    }
    if (dead.length === selected.length) return 1;
  }
  let live = selected.filter(j => !seenLedger[j.key]?.closed);

  // What the answer bank still lacks (lib/intake-status.mjs), printed at the top of each kit. A blank never stops the build.
  const intake = readIntake();
  const pipeline = await loadPipeline();
  const nowISO = new Date().toISOString();
  const today = nowISO.slice(0, 10);
  const built = [];
  const REBUILD = argv.includes('--rebuild');

  /**
   * NEVER SILENTLY REBUILD OVER AN APPLICATION.
   *
   * `advance(pipeline, job.key, 'kit_ready', …)` ran unconditionally for every pick, so
   * `/pick` on a requisition she had already submitted rewrote `applied` back to `kit_ready`
   * and the only record that she had applied was gone. The ledger is the sole feedback loop in
   * this system; corrupting it costs more than the wasted kit does.
   *
   * A rebuild is still legitimate (the req is reposted, or the resume is retailored), so this
   * refuses by default and takes `--rebuild` as the typed override, exactly as
   * `--out-of-box-anyway` does for the commute box. store.advance() enforces the same rule
   * one level down and writes the reason into the history, so an override is auditable rather
   * than merely permitted.
   */
  const alreadySubmitted = live
    .map(j => ({ job: j, campaign: campaignOf(pipeline[j.key], nowISO) }))
    .filter(x => x.campaign?.disposition === DISPOSITION.SUBMITTED || x.campaign?.disposition === DISPOSITION.CLOSED);
  if (alreadySubmitted.length && !REBUILD) {
    for (const { job, campaign } of alreadySubmitted) {
      console.error(`✗ ${job.pick_id} ${job.company}: ${job.title}`);
      console.error(`    ${describeCampaign(campaign)}. Not rebuilding the kit: that would rewrite`);
      console.error(`    "${campaign.state}" back to "kit_ready" and lose the only record that you did.`);
      console.error(`    Its kit is at ${campaign.dir ?? 'the directory recorded in data/pipeline.json'}.`);
      console.error('    If the req was reposted or the resume needs retailoring, pass --rebuild.');
    }
    const skip = new Set(alreadySubmitted.map(x => x.job.key));
    live = live.filter(j => !skip.has(j.key));
    if (!live.length) return 1;
  }

  for (const job of live) {
    // A `C` pick is a role whose location the posting never actually stated. Building a
    // full kit for one without saying so sends her to spend 20 minutes on a form for a
    // job that may be in Colorado, the exact failure the ambiguous bucket exists to
    // prevent, reintroduced one stage later.
    // The commute box is a HARD GATE applied before scoring (CLAUDE.md §3 item 1). A scout job
    // has already passed it, because scout filters before it scores. AN INGESTED JOB HAS NOT:
    // nothing between `engine/ingest.mjs` and here re-applies it, so a link to an out-of-box
    // requisition would build a full kit and a tailored resume.
    //
    // Found on Google's Associate Product Marketing Manager req, 2026-08-18. It is in SYDNEY, it
    // scored 71 against an apply bar of 66, and the only thing standing between that and an
    // afternoon of her time was a warning nobody had written yet. Refuse, and make the override
    // explicit and typed rather than a flag someone passes out of habit.
    if (job.geo?.verdict === 'out_of_box') {
      console.error(`✗ ${job.pick_id} ${job.company}, ${job.title}`);
      console.error(`    OUT OF THE COMMUTE BOX: ${job.geo.reason}`);
      console.error(`    It listed: "${(job.geo.evaluated || '').slice(0, 80)}"`);
      console.error('    The box is a hard gate and is not softened for a link somebody chose by hand.');
      console.error('    If this is wrong, fix the location on the record; to build it anyway, pass --out-of-box-anyway.');
      if (!argv.includes('--out-of-box-anyway')) continue;
      console.error('    --out-of-box-anyway given, building it. This is a deliberate override of a hard gate.');
    }

    if (job.geo?.verdict === 'ambiguous') {
      console.error(`⚠️  ${job.pick_id} ${job.company}, this posting never said where the desk is.`);
      console.error(`    It listed: "${(job.geo.evaluated || 'nothing at all').slice(0, 70)}"`);
      console.error('    Confirm the location on the posting before you spend time on the form.');
    }
    // Same class of warning as the closed-requisition check above, and the same reason
    // for existing: the ledger and the scorer both knew, and the thing that spends her
    // afternoon never asked. This one is not a refusal, "accepted at least until" is a
    // floor, and plenty of those reqs are still open, so it stops her, it does not stop
    // the build.
    if (job.fit?.deadline_passed) {
      console.error(`⚠️  ${job.pick_id} ${job.company}, the posting says applications were accepted until ${job.fit.application_deadline}.`);
      console.error('    That date has passed. Open the apply link and confirm the form is still live BEFORE you tailor anything.');
    }

    const ats = detectAts(job.apply_url, maps);
    const atsMap = ats ? maps[ats] : null;

    const fields = (atsMap?.fields ?? []).map(fld => {
      let value;
      // These are INSTRUCTIONS to her, not answers. Emitting them as plain values meant
      // "(see the screening section of KIT.md)" was sitting in answers.json in the same
      // shape as a real answer, one copy-paste away from being submitted to an employer
      // as a cover letter. Flag them so /fill and /paste refuse to paste them.
      let placeholder = false;
      if (fld.answer === '__RESUME_FILE__') { value = ownResume(intake) ? 'the resume the candidate already has' : `resume-${job.fit.resume_variant}-${slug(job.company)}.pdf`; placeholder = 'upload this file'; }
      else if (fld.answer === '__COVER_NOTE__') { value = '(see the screening section of KIT.md)'; placeholder = 'write from the kit, never paste this literally'; }
      else if (fld.answer === '__PASSWORD_MANAGER__') { value = '(generate and store under the company name)'; placeholder = 'generate at the form'; }
      else if (['work_history', 'education', 'languages', 'links'].includes(fld.answer)) value = bank[fld.answer];
      else value = resolveAnswer(bank, fld.answer);
      /**
       * A bank VALUE can itself be guidance rather than an answer, and the three sentinels
       * above do not cover that: `street_address` resolves through the plain `resolveAnswer`
       * path to `"__ only if the form hard-requires it, otherwise city/state only __"`, a
       * note to whoever fills the form, in the double-underscore convention the bank already
       * uses elsewhere. It carried no `placeholder` flag, because nothing here ever asked the
       * VALUE that question, only the field name.
       *
       * Found while wiring a browser extension that fills forms mechanically with no
       * judgment in the loop at all: it would have typed that literal sentence into a real
       * employer's Address line 1 field. The three hardcoded sentinels catch a field NAMING
       * an instruction; `isGuidanceValue` catches a bank ENTRY that turned out to be one
       * however it was reached, so a fourth sentinel next month does not reopen the same hole.
       */
      if (!placeholder && isGuidanceValue(value)) {
        placeholder = 'guidance in the answer bank, not a literal value, read the note';
      }
      if (value == null && fld.skip_if_null) return null;
      // A required field with no answer is the one thing that will actually stop her at
      // the form. Say so here rather than rendering an empty cell she discovers later.
      const unanswered = value == null || value === '';
      return {
        label: fld.label, value, required: !!fld.required, kind: fld.kind ?? 'text',
        voluntary: !!fld.voluntary, note: fld.note ?? null,
        ...(placeholder ? { placeholder } : {}),
        ...(unanswered && fld.required ? { needs_you: 'required by this ATS and not in the answer bank' } : {}),
      };
    }).filter(Boolean);

    const answers = {
      job_key: job.key,
      company: job.company,
      title: job.title,
      apply_url: job.apply_url,
      ats,
      resume_variant: job.fit.resume_variant,
      generated_at: new Date().toISOString(),
      fields,
      raw_bank: { identity: bank.identity, links: bank.links, authorization: bank.authorization, logistics: bank.logistics, eeo: bank.eeo },
    };

    const dir = join(ROOT, kitDirFor(job, pipeline, today));
    await mkdir(dir, { recursive: true });
    // Her rule applies at the write boundary, not per string: `answers.json` is what she
    // pastes into a form and `KIT.md` is what she reads beside it, and both carry the
    // employer's own phrasing verbatim alongside ours. Measured 2026-08-19, every committed
    // kit carried between 4 and 19 em dashes. See lib/house-style.mjs.
    await writeFile(join(dir, 'job.json'), JSON.stringify(stripEmDashesDeep(job), null, 2) + '\n');
    await writeFile(join(dir, 'answers.json'), JSON.stringify(stripEmDashesDeep(answers), null, 2) + '\n');
    await writeFile(join(dir, 'KIT.md'), stripEmDashes(renderKit({ job, ats, atsMap, bank, answers, intake })));
    await writeFile(join(dir, 'TAILOR.md'), stripEmDashes(renderTailorBrief({ job, bank })));

    advance(pipeline, job.key, 'kit_ready', {
      // Only present on a deliberate rebuild. store.advance() refuses a backwards move
      // without one, so this is what makes the override auditable in the ledger itself.
      ...(REBUILD ? { regression_reason: 'rebuilt by /pick with --rebuild' } : {}),
      title: job.title, company: job.company, apply_url: job.apply_url,
      dir: dir.replace(ROOT + '/', ''), resume_variant: job.fit.resume_variant, score: job.fit.score,
      // `track` is written so the feedback loop can split response rates by lane. It was
      // absent until 2026-08-24, which meant `apply.mjs status`'s per-track breakdown could
      // only ever have reported "unknown": the dimension existed and nothing populated it.
      track: job.fit.track ?? null,
    });

    built.push({ pick: job.pick_id, dir: dir.replace(ROOT + '/', ''), ats, minutes: atsMap?.typical_time_minutes ?? null });
    console.log(`✓ ${job.pick_id}  ${job.company}, ${job.title}`);
    console.log(`  ${dir.replace(ROOT + '/', '')}  (${ats ?? 'unknown ATS'}, ~${atsMap?.typical_time_minutes ?? '?'} min)`);
    // One application per company at a time (the candidate and the coach, 2026-11-04). A warning, never a
    // stop: nobody has measured how recruiters read several applications and we do not receive the
    // rejections, so this is a preference to weigh, not a rule the code can enforce.
    const others = sameCompanyApplications(pipeline, job.key);
    if (others.length) {
      console.log(`  ⚠ ${others.length} other application${others.length === 1 ? '' : 's'} at ${job.company} already ${others.length === 1 ? 'exists' : 'exist'}: ${others.map(o => `${o.title ?? o.key} (${o.state})`).join('; ')}`);
      console.log('    The standing preference is one application per company at a time. Say so before sending this one.');
    }
  }

  await savePipeline(pipeline);
  const total = built.reduce((s, b) => s + (b.minutes ?? 10), 0);
  console.log(`\n${built.length} kit${built.length === 1 ? '' : 's'} ready · ~${total} min of form-filling, down from ~${built.length * 40}`);
  const blanks = kitWarnings(intake).filter(l => l.startsWith('- '));
  if (blanks.length) console.log(`⚠ ${blanks.length} group(s) of form answers are still blank; each KIT.md lists them at the top (node engine/intake-status.mjs).`);
  console.log(intake.can_tailor || LAYOUT.modules?.resume === undefined
    ? 'Next: the application-writer agent fills TAILOR.md, attest.mjs verifies it, then it lands in Drive.'
    : 'Next: apply with the resume the candidate already has; a tailored one starts when `node engine/intake-status.mjs` says the resume source is ready.');
  return 0;
}

/**
 * Only run the CLI when this file is the process entrypoint, the same guard every other
 * CLI in this repo already carries (scout.mjs, box.mjs, rerender.mjs, kpi.mjs...) and this
 * file alone did not.
 *
 * Without it, a plain `import { isGuidanceValue } from './kit.mjs'` from anywhere, a test,
 * a future script, ran the WHOLE CLI against whatever argv the importing process happened
 * to have. Found while adding a test for `isGuidanceValue`: importing this module from
 * engine/test/run.mjs silently invoked `main()` with the test runner's own argv, which
 * built kits or resolved nothing depending on what the test suite's argv happened to
 * contain. A module that runs its side effects on import rather than on invocation is not
 * safely importable at all, which defeats the entire purpose of pulling a function out for
 * testing.
 */
if (isEntrypoint(import.meta.url)) runAsCommand(main);

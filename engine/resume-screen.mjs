#!/usr/bin/env node
/**
 * resume-screen.mjs: read a finished resume the way an applicant system does, before a person sends it.
 *
 *   node engine/resume-screen.mjs <kit folder>                         the checks that need no judgment; writes screen.json to fill in
 *   node engine/resume-screen.mjs <kit folder> --check                 hold a filled screen.json to the text, and say what is left
 *   node engine/resume-screen.mjs <kit folder> --resume=<txt or pdf>   the same for a resume built elsewhere (the one they already have)
 *   --pdf=<file>     also prove the document gives its text back in order (the Drive export, or a local render)
 *
 *   --resume also takes a Word file, read through its PDF, the way it is sent.
 *
 * Exit 0: ready. Exit 1: something to fix or to finish, each named. Exit 3: the page is as strong as the record allows, and a minimum
 * requirement is still weak or not met, so the person decides. The rules are
 * engine/lib/resume-screen.mjs; the reader is .claude/agents/resume-screener.md. It never prints a score, because no such score is real:
 * each employer's system has its own.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { basename, join, resolve } from 'node:path';
import { asks, blankScreen, checkScreen, MAX_ROUNDS, missingTerms, pageProblems, yearsShown } from './lib/resume-screen.mjs';
import { loadBank } from './attest.mjs';
import { stripEmDashes } from './lib/house-style.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';

const pdfText = f => {
  try { return execFileSync('pdftotext', ['-enc', 'UTF-8', f, '-'], { encoding: 'utf8', maxBuffer: 1 << 26 }); } catch (e) {
    throw new Error(e.code === 'ENOENT' ? 'pdftotext is missing: python3 engine/resume-tools/resume-preflight.py prints the install line' : `${f} could not be read as a PDF: ${String(e.stderr ?? e.message).trim()}`, { cause: e });
  }
};
/** A resume from elsewhere, as the text the software would get: a Word file goes through a PDF, like a printed one. */
function readResume(f) {
  if (!existsSync(f)) throw new Error(`there is no file ${f}`);
  const kind = f.toLowerCase().split('.').pop();
  if (kind === 'pdf') return pdfText(f);
  if (kind === 'txt' || kind === 'md') return readFileSync(f, 'utf8');
  if (!['docx', 'doc', 'odt', 'rtf'].includes(kind)) throw new Error(`${f}: give a PDF, a Word file or plain text (a Google Doc: File, Download, PDF)`);
  const dir = mkdtempSync(join(tmpdir(), 'resume-'));
  try {
    execFileSync('soffice', ['--headless', '--norestore', `-env:UserInstallation=file://${dir}/office`, '--convert-to', 'pdf', resolve(f), '--outdir', dir], { stdio: 'pipe' });
    const out = readdirSync(dir).find(x => x.endsWith('.pdf'));
    if (!out) throw new Error(`${f} could not be opened`);
    return pdfText(join(dir, out));
  } catch (e) {
    throw e.code === 'ENOENT' ? new Error('LibreOffice is missing: python3 engine/resume-tools/resume-preflight.py prints the install line', { cause: e }) : e;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const show = (head, l) => { if (l.length) console.log(`\n${head}\n${l.map(x => `  - ${x}`).join('\n')}`); };

export async function main(argv = process.argv.slice(2)) {
  const opt = n => argv.find(a => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? null;
  const dirArg = argv.find(a => !a.startsWith('--'));
  if (!dirArg) { console.error('usage: node engine/resume-screen.mjs <kit folder> [--check] [--resume=<file>] [--pdf=<file>]'); return 2; }
  const dir = resolve(dirArg), own = opt('resume'), at = f => join(dir, f);
  if (!existsSync(at('job.json'))) { console.error(`${dirArg} has no job.json. Build the kit first: node engine/kit.mjs`); return 1; }
  if (!own && !existsSync(at('resume.json'))) { console.error(`${dirArg} has no resume yet. Build it (node engine/resume.mjs ${dirArg}), or name the one they have with --resume=<file>.`); return 1; }
  const job = JSON.parse(readFileSync(at('job.json'), 'utf8'));
  const text = own ? readResume(own) : readFileSync(at('resume.txt'), 'utf8');
  const ops = own ? null : JSON.parse(readFileSync(at('resume.json'), 'utf8')).ops;
  const bank = await loadBank();
  const sha = createHash('sha256').update(text, 'utf8').digest('hex');
  const file = at(own ? 'screen-own.json' : 'screen.json');

  const page = pageProblems(text, { ops, title: job.title, pdfText: opt('pdf') ? pdfText(opt('pdf')) : null });
  const terms = missingTerms(job.description, text, bank);
  console.log(`${job.title}, ${job.company}`);
  if (ops) console.log(`Everything dated on the page adds up to ${yearsShown(ops)} years, in any field. For "N years of X", count only the entries that are X.`);
  show('Fix before it is sent:', page.stop);
  show('Better if fixed:', page.improve);
  show('The posting names these, the record mentions them, and the page does not. Read the entry before using one; a mention is not proof:', terms.add);
  show('The posting names these and the record rules them out. Leave them off:', terms.out);
  show('The posting names these and the record says nothing about them. Ask; never add one unasked:', terms.ask);

  if (!argv.includes('--check')) {
    const old = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
    if (old?.resume_sha256 === sha && old.requirements?.some(r => r.verdict)) console.log(`\n${basename(file)} already holds a reading of this exact resume. Check it: add --check.`);
    else {
      const next = blankScreen(job.description, sha);
      // A round is one reading of one version of the page; asking for the form again is not a round.
      if (old) next.round = (old.round ?? 1) + (old.resume_sha256 !== sha && old.requirements?.some(r => r.verdict) ? 1 : 0);
      writeFileSync(file, stripEmDashes(JSON.stringify(next, null, 2) + '\n'));
      const n = asks(job.description);
      console.log(`\nWrote ${basename(file)}, round ${next.round}: ${n.required.length} required and ${n.preferred.length} preferred line(s) to read${n.structured ? '' : ' (no clean list in this posting: the reader adds the rows)'}.`);
      console.log('Next: the resume-screener agent fills it in from the posting and the page alone, then run this again with --check.');
    }
    return page.stop.length ? 1 : 0;
  }
  if (!existsSync(file)) { console.error(`\nNo reading yet. Run this without --check first.`); return 1; }
  const screen = JSON.parse(readFileSync(file, 'utf8'));
  const r = checkScreen(screen, { description: job.description, text, ops, bank, sha });
  show('The reading is not finished or not right:', r.errors);
  if (r.errors.length) return 1;
  console.log('\nThe reading is accepted.');
  console.log(`Minimum requirements shown in the work itself: ${r.shown} of ${r.required}.`);
  const line = x => `${x.ask} (${x.kind}): ${x.how}`;
  show('Make these stronger now; the record already has it:', r.fix.filter(x => x.backed).map(line));
  show('Weak on the page, and the record says no more. Ask them once; if there is nothing, it stays as it is:', r.fix.filter(x => !x.backed).map(line));
  show('Nothing in the record supports these. Tell them, ask once if there is something, and leave it off if not:', r.gaps.map(x => `${x.ask} (${x.kind})`));
  if (r.passes && !page.stop.length) { console.log('\nReady: every minimum requirement is shown, and nothing true was left out.'); return 0; }
  if (page.stop.length || r.backed) {
    console.log((screen.round ?? 1) < MAX_ROUNDS ? `\nRound ${screen.round ?? 1} of ${MAX_ROUNDS}: improve the resume, build it again, and have a new reader read it.`
      : `\nThis was round ${screen.round}, and something true is still not plain on the page. Fix the lines above, or tell them which stay out and why.`);
    return 1;
  }
  console.log('\nThe page is as strong as the record allows. A minimum requirement is still weak or not met, so software may put this one aside: tell them which, and they decide whether to send it or to look for somebody inside who can pass it on.');
  return 3;
}

if (isEntrypoint(import.meta.url)) runAsCommand(main, { errorCode: 2 });

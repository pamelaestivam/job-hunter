#!/usr/bin/env node
/**
 * resume-parse.mjs: what an applicant system's parser makes of this resume FILE. Run it on every resume before it is sent.
 *
 *   node engine/resume-parse.mjs <kit folder>                          the kit's resume.txt, and its Word file if one is built
 *   node engine/resume-parse.mjs <kit folder> --pdf=<the Drive export>   also the PDF the employer receives (the one that matters most)
 *   node engine/resume-parse.mjs <file.pdf | file.docx | file.txt>       one file, for a resume they already have
 *   --json            print the result as JSON (the kit's parse.json is always written)
 *
 * It reads the file the way the software does: the structure of the Word file (tables, text boxes, columns, hidden text, details in a header),
 * the PDF (does the text copy out in order, do the fonts map to letters, is it one column), and the text itself (name, contact, standard
 * headings, one entry per dated job with a title and an employer, dates in one readable form, the schools, the skills). Then it says what to
 * fix. It never prints a score: no such score is real, and each employer's system has its own. The reading of the POSTING against the page
 * is a different tool (engine/resume-screen.mjs); a resume needs both.
 *
 * Exit 0: nothing to fix before it is sent (there may be "better if fixed" lines). Exit 1: something to fix, each named.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { docxLines, docxProblems, openDocx, parseResume, pdfProblems, pdfRead } from './lib/resume-parse.mjs';
import { pageProblems } from './lib/resume-screen.mjs';
import { stripEmDashes } from './lib/house-style.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { LAYOUT } from './lib/paths.mjs';
import { preference } from './lib/settings.mjs';
import { inSharedRepo, sharedRepoSentence } from './lib/shared-guard.mjs';

const show = (head, l) => { if (l.length) console.log(`\n${head}\n${l.map(x => `  - ${x}`).join('\n')}`); };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** One source (text, Word file or PDF) read and judged: { source, read, stop, improve }. */
export function judge(kind, { text = null, files = null, pdf = null, maxPages = 2, reference = null }) {
  let stop = [], improve = [], body = text, extra = {};
  if (kind === 'pdf' && pdf?.failed) {
    // A file that cannot be opened has no text to judge: say that one thing, not six consequences of it.
    const p = pdfProblems(pdf, { maxPages });
    return { source: kind, read: { name: null, contact: {}, sections: [], jobs: [], schools: 0, skills: 0, words: 0, pages: null, fonts: [] }, stop: p.stop, improve: [] };
  }
  if (kind === 'docx') {
    const d = docxProblems(files); stop = d.stop; improve = d.improve;
    body = docxLines(files).join('\n');
  } else if (kind === 'pdf') {
    const p = pdfProblems(pdf, { maxPages }); stop = p.stop; improve = p.improve; extra = { pages: p.pages, fonts: p.fonts };
    body = pdf.raw;
  }
  // The PDF is judged from its layout text: it keeps a right-aligned date on the line of its job. The reading-order text (`body`) is what a parser
  // that does not understand columns would get, and is still what the lines of the page are compared with.
  const parsed = parseResume(kind === 'pdf' && pdf.layout ? pdf.layout : (body ?? ''));
  const mine = parsed.stop.concat(stop), better = parsed.improve.concat(improve);
  // The employer's file must give back the lines that were written, in order (the same reading engine/resume-screen.mjs does with --pdf).
  if (reference !== null && (kind === 'pdf' || kind === 'docx')) {
    const order = pageProblems(reference, { pdfText: body }).stop.filter(x => /does not give this line back/.test(x));
    mine.push(...order);
  }
  return { source: kind, read: { name: parsed.name, contact: parsed.contact, sections: parsed.sections, jobs: parsed.jobs, schools: parsed.education, skills: parsed.skills, words: parsed.words, ...extra }, stop: [...new Set(mine)], improve: [...new Set(better)] };
}

function describe(r) {
  const c = r.read.contact;
  console.log(`\nRead from the ${r.source === 'txt' ? 'text' : r.source === 'docx' ? 'Word file' : 'PDF'}:`);
  console.log(`  Name:      ${r.read.name ?? '(none found)'}`);
  console.log(`  Contact:   email ${c.email ? 'yes' : 'NO'}, phone ${c.phone ? 'yes' : 'NO'}, place ${c.location ?? 'none'}, LinkedIn ${c.linkedin ? 'yes' : 'no'}`);
  console.log(`  Headings:  ${r.read.sections.join(', ') || '(none found)'}`);
  console.log(`  Jobs read: ${r.read.jobs.length}`);
  for (const [i, j] of r.read.jobs.entries()) console.log(`    ${i + 1}. ${(j.head || '(no employer or title found)').slice(0, 64)}  |  ${j.from} to ${j.to}  |  ${plural(j.bullets, 'line')}`);
  console.log(`  Schools/credentials: ${r.read.schools}, skills items: ${r.read.skills}, words: ${r.read.words}${r.read.pages ? `, pages: ${r.read.pages}` : ''}`);
  if (r.read.fonts?.length) console.log(`  Fonts:     ${r.read.fonts.join('; ')}`);
}

export async function main(argv = process.argv.slice(2), io = {}) {
  if (io.shared ?? inSharedRepo()) { console.error(sharedRepoSentence('The resume check')); return 2; }
  const opt = n => argv.find(a => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? null;
  const target = argv.find(a => !a.startsWith('--'));
  if (!target) { console.error('usage: node engine/resume-parse.mjs <kit folder | file.pdf | file.docx | file.txt> [--pdf=<file>] [--docx=<file>] [--json]'); return 2; }
  if (!existsSync(target)) { console.error(`${target} does not exist`); return 2; }
  const maxPages = Number(preference(LAYOUT, 'resume_pages')) || 2;
  const dir = statSync(target).isDirectory() ? resolve(target) : null;
  const results = [];
  let reference = null;
  if (dir) {
    const txt = join(dir, 'resume.txt');
    if (!existsSync(txt)) { console.error(`${target} has no resume.txt yet. Build the resume first: node engine/resume.mjs ${target}`); return 1; }
    reference = readFileSync(txt, 'utf8');
    results.push(judge('txt', { text: reference }));
    const docx = opt('docx') ?? (existsSync(join(dir, 'resume.docx')) ? join(dir, 'resume.docx') : readdirSync(dir).filter(f => f.endsWith('.docx') && !f.startsWith('~$')).map(f => join(dir, f))[0]);
    for (const [flag, file] of [['docx', opt('docx')], ['pdf', opt('pdf')]]) if (file && !existsSync(file)) { console.error(`${file} does not exist (the --${flag}= file)`); return 2; }
    if (docx) results.push(judge('docx', { files: openDocx(docx), reference }));
    if (opt('pdf')) results.push(judge('pdf', { pdf: pdfRead(opt('pdf')), maxPages, reference }));
  } else {
    const ext = target.toLowerCase().split('.').pop();
    if (ext === 'pdf') results.push(judge('pdf', { pdf: pdfRead(target), maxPages }));
    else if (ext === 'docx') results.push(judge('docx', { files: openDocx(target) }));
    else if (['txt', 'md'].includes(ext)) results.push(judge('txt', { text: readFileSync(target, 'utf8') }));
    else { console.error(`${basename(target)}: give a PDF, a Word file (.docx) or plain text. A Google Doc: File, Download, PDF.`); return 2; }
  }
  // The same finding in the text, the Word file and the PDF is said once, with where it was seen.
  const merge = key => {
    const seen = new Map();
    for (const r of results) for (const x of r[key]) seen.set(x, [...(seen.get(x) ?? []), r.source]);
    return [...seen].map(([x, where]) => (where.length === results.length || where.length === 1 && results.length === 1 ? x : `${x} (seen in the ${where.map(w => ({ txt: 'text', docx: 'Word file', pdf: 'PDF' })[w]).join(' and the ')})`));
  };
  const stop = merge('stop'), improve = merge('improve');
  if (argv.includes('--json')) console.log(JSON.stringify({ results, stop, improve }, null, 2));
  else {
    console.log(`What an applicant system's parser makes of ${basename(target)}`);
    for (const r of results) describe(r);
    if (dir && !opt('pdf')) console.log('\nNot read: the PDF. The employer receives the PDF, so check it too: export the Drive copy as PDF and add --pdf=<that file>.');
    show('Fix before it is sent:', stop);
    show('Better if fixed:', improve);
    console.log(stop.length ? '\nNot ready: the lines above lose or scramble text when software reads the file.' : '\nReady: nothing here makes a parser lose or scramble the text.');
  }
  if (dir) writeFileSync(join(dir, 'parse.json'), stripEmDashes(JSON.stringify({ results, stop, improve }, null, 2) + '\n'));
  return stop.length ? 1 : 0;
}

/** Any failure to open a file is said as one plain sentence about that file, never as a stack trace. */
export async function safeMain(argv) {
  try { return await main(argv); }
  catch (e) {
    const target = (argv ?? process.argv.slice(2)).find(a => !a.startsWith('--')) ?? 'the file';
    console.error(`${basename(target)}: ${String(e?.message ?? e).split('\n')[0].slice(0, 200)}`);
    return 2;
  }
}

if (isEntrypoint(import.meta.url)) runAsCommand(safeMain, { errorCode: 2 });

#!/usr/bin/env node
/**
 * resume.mjs: assemble a resume, attest it, and only then write anything.
 *
 *   node engine/resume.mjs applications/2026-08-18-acme-growth-marketing-manager
 *   node engine/resume.mjs <dir> --variant=eval-analyst    override the kit's choice
 *   node engine/resume.mjs <dir> --check                   assemble and attest, write nothing
 *   node engine/resume.mjs <dir> --base=<resume id>        the base resume, for no job in particular, checked the same way
 *
 * Writes, into the application directory:
 *
 *   resume.json   the ops the renderer walks, plus the sha256 of the attested text
 *   resume.txt    the exact plain text that was attested, byte for byte
 *   resume.runs   the canonical run-level form, for diffing two tailorings by eye
 *
 * ## The order of operations IS the guarantee
 *
 * Assemble, attest, THEN write. A failed attestation leaves the directory exactly as it was.
 * The alternative, which is what happens whenever a human writes a resume by hand and runs the
 * checker afterwards, produces a file on disk that failed the gate, and a file on disk gets
 * uploaded. CLAUDE.md §3 item 4 says nothing ships unattested; this is the shape that makes it
 * true rather than aspirational.
 *
 * ## The hash, and why the renderer re-derives it
 *
 * `attest.mjs` runs on TEXT. The artifact that reaches an employer is a `.docx`. Between the two
 * sits a renderer, and until now nothing connected them: `shipped-resumes-are-not-gated` records
 * that both resumes which actually shipped were built by hand-written Python that nothing
 * attested at all.
 *
 * So this file publishes the sha256 of the exact text it attested, and `render-resume.py`
 * recomputes that hash from the runs it actually emitted into the document and refuses to save
 * on a mismatch. That turns "attest ran" into a statement about the bytes in the `.docx` rather
 * than about a text file lying next to it.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { assemble, AssemblyError } from './lib/resume-assemble.mjs';
import { attestText, loadBank, numbersIn } from './attest.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { KIT_FILES, kitRelPath } from './lib/paths.mjs';
import { stripEmDashes } from './lib/house-style.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

export const sha256 = s => createHash('sha256').update(s, 'utf8').digest('hex');

async function readJsonIf(path, fallback) {
  if (!existsSync(path)) return fallback;
  return JSON.parse(await readFile(path, 'utf8'));
}

export async function main(argv = process.argv.slice(2)) {
  const flag = n => argv.includes(`--${n}`);
  const opt = (n, d = null) => {
    const hit = argv.find(a => a.startsWith(`--${n}=`));
    return hit ? hit.slice(n.length + 3) : d;
  };
  const dir = argv.find(a => !a.startsWith('--'));
  if (!dir) {
    console.error('usage: node engine/resume.mjs <applications/dir> [--variant=marketing] [--check]');
    return 2;
  }
  const appDir = resolve(dir);

  const [source, bank] = await Promise.all([
    readFile(join(ROOT, kitRelPath(KIT_FILES.resumeSource)), 'utf8').then(JSON.parse),
    loadBank(),
  ]);

  const base = opt('base');
  if (base && existsSync(join(appDir, 'job.json'))) {
    console.error(`${dir} is an application; build the base resume in a folder of its own.`);
    return 2;
  }
  const job = base ? { key: null, company: null, title: null, apply_url: null } : await readJsonIf(join(appDir, 'job.json'), null);
  if (!job) {
    console.error(`${dir} has no job.json. Build the kit first: node engine/kit.mjs --inbox <key>`);
    return 1;
  }
  // `{}` is a valid overlay and produces the default resume for the variant. That matters: it
  // means this pipeline works before the application-writer agent has run, so a broken agent
  // never blocks getting a correct, if untailored, resume out the door.
  const tailor = await readJsonIf(join(appDir, 'tailor.json'), {});

  const variant = base ?? opt('variant') ?? tailor.variant ?? job.fit?.resume_variant;
  if (!variant) {
    console.error('No resume variant. The kit normally sets job.fit.resume_variant; pass --variant= to override.');
    return 1;
  }

  /* ── 1. assemble ─────────────────────────────────────────────────────────── */
  let built;
  try {
    built = assemble({ source, bank, tailor, variant });
  } catch (e) {
    if (e instanceof AssemblyError) {
      console.error(`✗ assembly refused: ${e.message}`);
      if (Object.keys(e.detail ?? {}).length) console.error(`  ${JSON.stringify(e.detail)}`);
      console.error('\n  These are invariants, not preferences. Fix tailor.json or resume-source.json;');
      console.error('  do not relax the check to make a draft build.');
      return 1;
    }
    throw e;
  }

  /* ── 1b. the house style, on the exact bytes that will be rendered ───────── */
  //
  // A resume is the one artifact where the boundary sanitiser used everywhere else would be
  // WRONG. Everything else (the digest, the kit, the tracker rows) may carry an employer's
  // own punctuation, and rewriting theirs is harmless. This text is hers, it goes to an
  // employer under her name, and `plain_text_sha256` below is what `render-resume.py` checks
  // the drawn runs against: silently changing a character here would either break that chain
  // or, worse, quietly alter a document nobody was told had changed.
  //
  // So it FAILS instead, naming the line, exactly like an unattested claim. The resume source
  // and both default variants are already asserted clean in the suite; what this catches is a
  // NEW tailoring overlay written for one job, which no fixture covers.
  const emDashLines = built.plainText.split('\n').filter(l => l.includes('\u2014'));
  if (emDashLines.length) {
    console.error(`\n✗ ${emDashLines.length} line(s) carry an em dash. Nothing written.\n`);
    for (const l of emDashLines) console.error(`  ${l.trim()}`);
    console.error('\nCLAUDE.md section 4: no em dashes, anywhere. Use a comma, colon, semicolon or');
    console.error('parentheses. Fix the tailoring overlay rather than the rendered output.\n');
    return 1;
  }

  /* ── 2. attest, on the exact bytes that will be rendered ─────────────────── */
  const employerFigures = new Set(numbersIn(job.description ?? ''));
  const band = job.fit?.comp_band;
  if (band) for (const n of [band.min, band.max]) if (n != null) employerFigures.add(String(n));

  const problems = await attestText(built.plainText, { targetCompany: job.company, targetTitle: job.title, employerFigures });
  if (problems.length) {
    console.error(`\n✗ ${problems.length} unattested claim(s). Nothing written.\n`);
    for (const p of problems) console.error(`  [${p.kind}] "${p.token}"\n    ${p.why}\n`);
    console.error('Fix the artifact, or add the evidence to engine/kit/answer-bank.json under');
    console.error('evidence_bank so it is attested once and checkable forever. Do not weaken the check.\n');
    return 1;
  }

  const hash = sha256(built.plainText);

  if (flag('check')) {
    console.log(`✓ assembles and attests clean · ${variant} · layout ${built.layout} · ${built.used.bullets.length} bullets · sha256 ${hash.slice(0, 12)}`);
    return 0;
  }

  /* ── 3. only now, write ──────────────────────────────────────────────────── */
  const payload = {
    schema: 'youwork.resume.v1',
    generated_at: new Date().toISOString(),
    variant,
    layout: built.layout,
    job: { key: job.key ?? null, company: job.company, title: job.title, apply_url: job.apply_url },
    tailor: {
      applied: Object.keys(tailor).filter(k => !k.startsWith('$')),
      exception: tailor.apply_exception?.id ?? null,
      rationale: tailor.rationale ?? null,
    },
    used: built.used,
    // The renderer recomputes this from the runs it emits and refuses to save on a mismatch.
    plain_text_sha256: hash,
    ops: built.ops,
  };

  await mkdir(appDir, { recursive: true });
  await writeFile(join(appDir, 'resume.json'), stripEmDashes(JSON.stringify(payload, null, 2) + '\n'));
  await writeFile(join(appDir, 'resume.txt'), stripEmDashes(built.plainText));
  await writeFile(join(appDir, 'resume.runs'), stripEmDashes(built.runsDump));

  const rel = appDir.replace(ROOT + '/', '');
  console.log(`✓ ${variant} resume assembled and attested · layout ${built.layout}${built.layout === 'v1' ? ' (OLD layout: only for rebuilding a resume already sent; a new application uses v2)' : ''}`);
  console.log(`  ${rel}/resume.json  ·  ${built.ops.length} ops  ·  ${built.used.bullets.length} bullets  ·  evidence: ${built.used.evidence.join(', ')}`);
  if (payload.tailor.exception) console.log(`  exception applied: ${payload.tailor.exception}`);
  console.log(`  sha256 ${hash}`);
  console.log(`\nNext: python3 engine/resume-tools/render-resume.py ${rel} --fit`);
  return 0;
}

if (isEntrypoint(import.meta.url)) runAsCommand(main, { errorCode: 2 });

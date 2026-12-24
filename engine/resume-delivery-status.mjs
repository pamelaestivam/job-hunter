#!/usr/bin/env node
/**
 * resume-delivery-status.mjs: which kits' resumes are stale in Drive, or never got there.
 *
 *   node engine/resume-delivery-status.mjs           print the table
 *   node engine/resume-delivery-status.mjs --json    machine-readable, for kpi.mjs
 *
 * Walks every applications/<dir>/, reads resume.txt (if the kit has been tailored) and
 * drive.json (if it has ever been delivered), and reports the plan lib/drive-delivery.mjs
 * would compute for each. Does not touch Drive itself; see lib/drive-delivery.mjs for why.
 *
 * A live session acts on a `create` or `update` row by:
 *   1. Rendering the .docx from resume.json (render-resume.py, unchanged).
 *   2. Calling create_file (first time) or update_file (every time after, same file id).
 *   3. Writing applications/<dir>/drive.json with the new file id and content hash, the
 *      Google_Drive MCP tool's response carries the file id; nothing here invents one.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planDelivery } from './lib/drive-delivery.mjs';
import { dataPath } from './lib/store.mjs';
import { loadDataOr, readJsonFile as readJson } from './lib/loaders.mjs';
import { APPLICATIONS_DIR_REL } from './lib/paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');
const JSON_OUT = process.argv.includes('--json');

const readText = async (p) => {
  try { return await readFile(p, 'utf8'); } catch { return null; }
};

/**
 * A directory only counts as a real kit needing delivery tracking if data/pipeline.json
 * names it as some job's `dir`, the one definition of a real, campaign-tracked kit
 * (CLAUDE.md section on campaign.mjs). Without this, a comparison sandbox that a session
 * built OUTSIDE kit.mjs (never advanced, never a decision, never sent) reads as a stalled,
 * never-delivered application and pollutes the exact KPI this file feeds. Found 2026-09-11
 * when the application-writer-creative comparison stream's `-creative` directories showed
 * up as "never delivered" kits: they were never real kits, they never went through kit.mjs
 * at all. Filtering on pipeline.json rather than a directory-name convention (like a
 * `-creative` suffix) means this holds for ANY future sandbox, not just this one shape.
 */
async function realKitDirs() {
  const pipeline = await loadDataOr('pipeline', {});
  const dirs = new Set();
  for (const row of Object.values(pipeline)) {
    if (row?.dir) dirs.add(basename(row.dir));
  }
  return dirs;
}

export async function deliveryStatus(appsRoot) {
  let dirs;
  try {
    dirs = (await readdir(appsRoot, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name);
  } catch { return []; }
  const real = await realKitDirs();
  dirs = dirs.filter(d => real.has(d));

  const rows = [];
  for (const dir of dirs) {
    const full = join(appsRoot, dir);
    const resumeTxt = await readText(join(full, 'resume.txt'));
    const record = await readJson(join(full, 'drive.json'));
    const job = await readJson(join(full, 'job.json'));
    const plan = planDelivery(resumeTxt, record);
    rows.push({
      dir, company: job?.company ?? null, title: job?.title ?? null,
      ...plan,
      drive_link: record?.file_id ? `https://docs.google.com/document/d/${record.file_id}/edit` : null,
    });
  }
  return rows;
}

async function main() {
  const rows = await deliveryStatus(join(REPO, APPLICATIONS_DIR_REL));
  if (JSON_OUT) { console.log(JSON.stringify(rows, null, 2)); return; }

  const needsWork = rows.filter(r => r.action !== 'skip');
  console.log('');
  console.log(`Resume delivery: ${rows.length} kit(s), ${needsWork.length} need Drive action.`);
  console.log('');
  for (const r of rows) {
    const mark = r.action === 'skip' ? '✓' : r.action === 'untailored' ? '✗ TAILOR' : r.action === 'create' ? '✗ NEW' : '✗ REPLACE';
    console.log(`  ${mark.padEnd(9)} ${(r.company ?? '?').padEnd(20)} ${(r.title ?? r.dir).slice(0, 44)}`);
    console.log(`           ${r.reason}${r.drive_link ? `  ·  ${r.drive_link}` : ''}`);
  }
  console.log('');
  if (needsWork.length) {
    console.log('For each row above, render the .docx (unchanged pipeline), then:');
    console.log('  create   → create_file into the Drive folder of data/config.json (drive.folder_id), record the new file_id.');
    console.log('  replace  → create_file the NEW content FIRST, confirm it, THEN trash_file the');
    console.log('             previousFileId this row names. Never trash before the replacement');
    console.log('             exists. A crash between the two must never leave the candidate with no resume.');
    console.log('See engine/lib/drive-delivery.mjs for why update_file cannot be used here.');
  }
}

const isEntrypoint = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isEntrypoint) await main();

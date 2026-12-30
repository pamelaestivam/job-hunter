#!/usr/bin/env node
/**
 * market-public.mjs: the two steps the PUBLIC market harvest runs around market-harvest.mjs (docs/48). No network, no private file.
 *
 *   node engine/market-public.mjs ready --lake <file> [--sweep data/universe/board-sweep.json]
 *        take in the board list, decide the place of every undecided posting with this repository's own box, and name its function family
 *   node engine/market-public.mjs families --lake <file>
 *        the last of those alone, for the rows a merge just brought
 *   node engine/market-public.mjs check --lake <file> [--seed]
 *        exit 1 and name what it found if the lake holds anything of a client (lib/market/public-lake.mjs `publicProblems`)
 *   node engine/market-public.mjs sample-draw --lake <file> --n 400 --out <sample.json>     a seeded, stratified sample of open postings (system by age)
 *   node engine/market-public.mjs sample-run --sample <sample.json> --out <results.json>  fetch each sampled posting's own page, one request per host per 8 s
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openLake } from './lib/market/schema.mjs';
import { ingestBoardSweep } from './lib/market/ingest.mjs';
import { employerNameOf, nameFromToken, settleLocations } from './lib/market/harvest.mjs';
import { nameCodedBoards } from './lib/market/employer-names.mjs';
import { seedEightfoldBoards } from './lib/market/eightfold-board.mjs';
import { knownBoards, nameRegisteredBoards, retryBoards, seedKnownBoards } from './lib/market/known-boards.mjs';
import { drawSample, runSampleFile } from './lib/market/false-open.mjs';
import { loadCoreRegistry, loadEveryRegisteredCompany } from './lib/registry.mjs';
import { writeJsonAtomicSync } from './lib/atomic-write.mjs';
import { bodyOf } from './lib/market/body.mjs';
import { DEFAULT_LAKE } from './lib/market/lake-path.mjs';
import { classifyFamilies, openForCheck, publicProblems } from './lib/market/public-lake.mjs';
import { dataPath } from './lib/store.mjs';
import { profilePath } from './lib/paths.mjs';
import { readJsonFileSync } from './lib/loaders.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';

const opt = (a, n) => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : null; };

export function ready(lakePath, sweepPath, { companies = [] } = {}) {
  const out = { boards: null };
  if (sweepPath && existsSync(sweepPath)) {
    const db = openLake(lakePath, { create: false });
    out.boards = ingestBoardSweep(db, readJsonFileSync(sweepPath, { results: {} })); db.close();
  }
  { const db = openLake(lakePath, { create: false }); try { out.eightfold = seedEightfoldBoards(db); out.known = seedKnownBoards(db, companies); out.retry = retryBoards(db); } finally { db.close(); } }
  out.settle = settleLocations(lakePath, { marks: false });
  out.families = nameFamilies(lakePath);
  return out;
}

/** The employer's own name where only its board's code stands (lib/market/employer-names.mjs), for the boards the registry does not name. */
export function nameCodes(db, companies = [], curated = readJsonFileSync(fileURLToPath(new URL('./registry/universe-names.json', import.meta.url)), { names: {} }).names) {
  const split = b => [b.slice(0, b.indexOf(':')), b.slice(b.indexOf(':') + 1)]; const registered = new Set([...knownBoards(companies, [])].filter(([, who]) => who?.name).map(([b]) => b.toLowerCase()));
  return nameCodedBoards(db, { curated, registered, placeholder: b => { const [ats, token] = split(b); return [employerNameOf(ats, token), nameFromToken(token)]; } });
}

export function nameFamilies(lakePath) {
  const db = openLake(lakePath, { create: false });
  try { return classifyFamilies(db, { profile: JSON.parse(readFileSync(profilePath(), 'utf8')), bodyOf }); } finally { db.close(); }
}

export async function main(argv = process.argv.slice(2)) {
  const lake = opt(argv, 'lake') ?? DEFAULT_LAKE;
  if (!['ready', 'families', 'check', 'sample-draw', 'sample-run'].includes(argv[0])) { console.error('usage: node engine/market-public.mjs ready|families|check|sample-draw|sample-run (see the head of this file)'); return 2; }
  if (argv[0] === 'sample-run') {
    const companies = new Map((await loadCoreRegistry()).companies.map(c => [c.id, c]));
    console.log(JSON.stringify(await runSampleFile(opt(argv, 'sample'), opt(argv, 'out'), { companies }))); return 0;
  }
  if (!existsSync(lake)) { console.error(`no lake at ${lake}`); return 2; }
  if (argv[0] === 'ready') { console.log(JSON.stringify(ready(lake, opt(argv, 'sweep') ?? dataPath('universe', 'board-sweep.json'), { companies: await loadEveryRegisteredCompany() }))); return 0; }
  if (argv[0] === 'families') {
    const companies = await loadEveryRegisteredCompany(); const w = openLake(lake, { create: false }); let named, coded; try { named = nameRegisteredBoards(w, companies); coded = nameCodes(w, companies); } finally { w.close(); }
    console.log(JSON.stringify({ ...nameFamilies(lake), named, coded })); return 0;
  }
  const db = openForCheck(lake);
  try {
    if (argv[0] === 'sample-draw') {
      const now = new Date().toISOString();
      const doc = drawSample(db, { n: Number(opt(argv, 'n') ?? 400), seed: opt(argv, 'seed') ?? `lake-${now.slice(0, 10)}`, nowISO: now });
      writeJsonAtomicSync(opt(argv, 'out'), doc, { verifyJson: true });
      console.log(JSON.stringify({ drawn: doc.n_drawn, population: doc.population, strata: doc.strata.length })); return 0;
    }
    const problems = publicProblems(db, { seed: argv.includes('--seed') });
    console.log(JSON.stringify({ public: problems.length === 0, problems }));
    return problems.length ? 1 : 0;
  } finally { db.close(); }
}

if (isEntrypoint(import.meta.url)) runAsCommand(main);

#!/usr/bin/env node
/**
 * smoke.mjs: does a client's workspace load? Run it after creating a client and after every toolkit update.
 *
 *   node engine/release/smoke.mjs [--strict]     --strict also fails on parts still waiting for intake (an empty commute box)
 *
 * Checks, each reported by name with what it read: the layout is valid (engine/lib/paths.mjs refuses a bad one), the profile
 * and its commute box parse, every @import in CLAUDE.md exists, every shipped file still matches RELEASE.json (a changed
 * toolkit file is overwritten by the next update, so client changes belong outside engine/), the claim rules load, and the
 * scorer scores a made-up posting to a number. No network.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

export async function smoke(root = process.env.YOUWORK_ROOT ? resolve(process.env.YOUWORK_ROOT) : resolve(HERE, '..', '..')) {
  const results = [];
  // A blank starter is not a broken workspace: a check that fails only because intake has not happened yet reads PENDING,
  // with what to fill in, and does not fail the run unless --strict.
  const check = async (name, fn, pendingIf = null) => {
    try { results.push({ name, ok: true, detail: (await fn()) ?? '' }); } catch (e) {
      const pending = pendingIf && pendingIf.test(e.message);
      results.push({ name, ok: false, pending, detail: pending ? `not set up yet (${e.message})` : e.message });
    }
  };
  if (!process.env.YOUWORK_ROOT) process.env.YOUWORK_ROOT = root;
  let paths;
  await check('layout', async () => {
    paths = await import('../lib/paths.mjs');
    if (paths.ROOT !== root) throw new Error(`paths.mjs reads ${paths.ROOT}, expected ${root}`);
    if (paths.LAYOUT.source === 'defaults') throw new Error('no youwork.json: the workspace has no layout');
    return `profile ${paths.PROFILE_ID}, ${paths.LAYOUT.people.length} person(s)`;
  });
  if (!paths) return results;
  await check('profile', () => {
    const p = JSON.parse(readFileSync(paths.profilePath(), 'utf8'));
    if (!Array.isArray(p.tracks) || !p.tracks.length) throw new Error('the profile has no tracks');
    return `${p.tracks.length} track(s)`;
  });
  await check('commute box', async () => {
    const geo = await import('../lib/geo.mjs');
    const v = geo.classifyLocation('Remote');
    return `box file loads; "Remote" reads ${v?.verdict ?? JSON.stringify(v)}`;
  }, /empty in_box/);
  await check('rules imports', () => {
    const f = join(root, 'CLAUDE.md');
    if (!existsSync(f)) throw new Error('no CLAUDE.md');
    const imports = [...readFileSync(f, 'utf8').matchAll(/^@(\S+)/gm)].map(m => m[1]);
    const missing = imports.filter(p => !existsSync(join(root, p)));
    if (missing.length) throw new Error(`CLAUDE.md imports missing files: ${missing.join(', ')}`);
    return `${imports.length} import(s), all present`;
  });
  await check('release integrity', () => {
    const f = join(root, 'engine/release/RELEASE.json');
    if (!existsSync(f)) throw new Error('no engine/release/RELEASE.json');
    const index = JSON.parse(readFileSync(f, 'utf8'));
    const shipped = index.files.filter(x => x.kind !== 'starter');
    const changed = shipped.filter(x => !existsSync(join(root, x.path)) || createHash('sha256').update(readFileSync(join(root, x.path), 'utf8')).digest('hex') !== x.sha256);
    if (changed.length) throw new Error(`${changed.length} toolkit file(s) differ from release ${index.version}: ${changed.slice(0, 5).map(x => x.path).join(', ')}`);
    return `${shipped.length} file(s) match release ${index.version}`;
  });
  // A missing claim-rules file turns every client ban off silently (review 2026-12-12), so it is named, never passed quietly.
  await check('claim rules', async () => {
    const f = paths.kitPath(paths.KIT_FILES.claimRules);
    if (!existsSync(f)) throw new Error(`no claim rules file at ${f}`);
    const { loadClaimRules } = await import('../attest.mjs');
    const r = loadClaimRules(f);
    return `${r.forbidden.length} forbidden pattern(s)`;
  }, /no claim rules file/);
  await check('scoring', async () => {
    const { scoreJob } = await import('../lib/score.mjs');
    const profile = JSON.parse(readFileSync(paths.profilePath(), 'utf8'));
    const job = { title: 'Example Role', description: 'A made-up posting used by the smoke check.', location: 'Remote' };
    const s = scoreJob(job, profile, { tier: 3 }, new Date().toISOString(), new Date().toISOString());
    const n = typeof s === 'number' ? s : s?.score;
    if (typeof n !== 'number' || Number.isNaN(n)) throw new Error(`scoreJob returned ${JSON.stringify(s)?.slice(0, 120)}`);
    return `a made-up posting scores ${n}`;
  });
  return results;
}

export async function main(argv = process.argv.slice(2)) {
  const results = await smoke();
  for (const r of results) console.log(`${r.ok ? 'ok     ' : r.pending ? 'PENDING' : 'FAIL   '} ${r.name}: ${r.detail}`);
  const strict = argv.includes('--strict');
  const bad = results.filter(r => !r.ok && (strict || !r.pending)).length;
  const pending = results.filter(r => r.pending).length;
  console.log(bad ? `${bad} check(s) failed` : `workspace loads${pending ? `; ${pending} part(s) wait for intake` : ''}`);
  return bad ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(await main());

#!/usr/bin/env node
/**
 * smoke.mjs: does a client's workspace load? Run it after creating a client and after every toolkit update.
 *
 *   node engine/release/smoke.mjs [--strict]     --strict also fails on parts still waiting for intake (an empty commute box)
 *
 * Checks, each reported by name with what it read: the layout is valid (engine/lib/paths.mjs refuses a bad one), the profile
 * and its commute box parse, every @import in CLAUDE.md exists, every shipped file still matches RELEASE.json (a changed
 * toolkit file is overwritten by the next update, so client changes belong outside engine/), the claim rules load, and the
 * scorer scores a made-up posting to a number, and every part an application goes through (link reader, kit, resume builder)
 * loads and works on the shipped example. No network, nothing written.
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
  await check('settings', async () => {
    const { PREFERENCES, preference, SETTINGS } = await import('../lib/settings.mjs');
    const layout = JSON.parse(readFileSync(join(root, 'youwork.json'), 'utf8'));
    for (const k of Object.keys(layout.preferences ?? {})) if (!PREFERENCES[k]) throw new Error(`youwork.json preferences.${k} is not a setting; node engine/customize.mjs lists them`);
    for (const [k, p] of Object.entries(PREFERENCES)) {
      if (p.default === null && preference(layout, k) === null) continue;   // not chosen yet, which is an answer
      let v; try { v = p.parse(String(preference(layout, k))); } catch (e) { throw new Error(`${k}: ${e.message}`); }
      if (v !== preference(layout, k)) throw new Error(`${k} is stored as ${JSON.stringify(preference(layout, k))}; set it with node engine/customize.mjs`);
    }
    return `${Object.keys(SETTINGS).length} setting(s), all readable`;
  });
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
  // Until 2026-12-24 the checks above all passed in a workspace where building a kit and reading a link both crashed on a missing
  // file, because nothing here opened them. These four load every part an application goes through, and write nothing.
  await check('link reader', async () => {
    const { loadRegistry, loadExtendedRegistry } = await import('../lib/registry.mjs');
    await import('../ingest.mjs');
    const n = (await loadRegistry()).companies.length;
    await loadExtendedRegistry({ companies: [] });
    if (!n) throw new Error('the employer list is empty');
    return `${n} employer(s) known`;
  }, /empty in_box|no employer list yet/);
  const example = f => JSON.parse(readFileSync(join(root, 'engine/guides', f), 'utf8'));
  await check('application kit', async () => {
    const { resolveAnswer } = await import('../kit.mjs');
    const maps = JSON.parse(readFileSync(join(root, 'engine/kit/ats-fields.json'), 'utf8'));
    const bank = example('answer-bank.example.json');
    const systems = Object.values(maps).filter(x => Array.isArray(x?.fields));
    if (!systems.length) throw new Error('no application form is mapped');
    const name = resolveAnswer(bank, 'identity.full_name_computed');
    if (name !== `${bank.identity.first_name} ${bank.identity.last_name}`) throw new Error(`the example name resolves to ${JSON.stringify(name)}`);
    return `${systems.length} application system(s) mapped`;
  }, /empty in_box/);
  await check('resume builder', async () => {
    const { assemble } = await import('../lib/resume-assemble.mjs');
    const r = assemble({ source: example('resume-source.example.json'), bank: example('answer-bank.example.json'), tailor: {}, variant: 'example-track' });
    const missing = ['render-resume.py', 'check-resume-layout.py', 'ops-to-docs-requests.py'].filter(f => !existsSync(join(root, 'engine/resume-tools', f)));
    if (missing.length) throw new Error(`the document tools are missing: ${missing.join(', ')}`);
    return `the example resume assembles, ${r.used.bullets.length} bullet(s)`;
  });
  await check('intake', async () => {
    const { readIntake } = await import('../intake-status.mjs');
    const s = readIntake();
    const open = s.parts.filter(p => p.missing.length);
    if (open.length) throw new Error(`still blank: ${open.map(p => p.label.toLowerCase()).join('; ')}`);
    return 'nothing is blank';
  }, /still blank/);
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

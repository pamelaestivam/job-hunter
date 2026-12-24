#!/usr/bin/env node
/**
 * update-client.mjs: move a client's workspace to a toolkit release, with proof of what changes, in one command.
 *
 *   node engine/release/update-client.mjs --release <release dir> --client <workspace> [--feed <dir holding postings.json.gz>] [--apply]
 *
 * Without --apply nothing in the client's workspace is touched: the update runs on a copy, and the report says what it would do. With
 * --apply the same steps run on the copy first, and only when every check passes on the workspace itself.
 *
 * The steps: replace the files the toolkit owns (kind file, rules, session in RELEASE.json), delete the ones the new release no longer
 * ships, never touch a starter file or anything the client wrote; run the migrations; run the load check; and, with a feed, build the
 * ranked list with the old toolkit and the new one from the SAME postings and show every role whose score or band moved. A toolkit file
 * somebody edited in the workspace stops the update and is named: overwriting it silently would lose their change.
 *
 * Why it exists: until 2026-12-24 an update was unpack, migrate, smoke, and a hand comparison that depended on whoever ran it.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const INDEX = 'engine/release/RELEASE.json';
const OWNED = new Set(['file', 'rules', 'session']);
const sha = f => createHash('sha256').update(readFileSync(f)).digest('hex');
const json = f => JSON.parse(readFileSync(f, 'utf8'));
const owned = index => new Map(index.files.filter(f => OWNED.has(f.kind)).map(f => [f.path, f.sha256]));

/** What replacing the toolkit's files would do. Pure apart from reading the two folders. */
export function planUpdate(release, client) {
  const next = json(join(release, INDEX));
  const had = existsSync(join(client, INDEX)) ? json(join(client, INDEX)) : { version: null, files: [] };
  const now = owned(next);
  const old = owned(had);
  const p = { from: had.version, to: next.version, add: [], replace: [], remove: [], same: 0, edited: [], in_the_way: [] };
  for (const [path, want] of now) {
    const f = join(client, path);
    if (!existsSync(f)) { p.add.push(path); continue; }
    const have = sha(f);
    if (have === want) { p.same++; continue; }
    if (!old.has(path)) p.in_the_way.push(path);
    else if (have !== old.get(path)) p.edited.push(path);
    p.replace.push(path);
  }
  for (const [path, was] of old) {
    if (now.has(path) || !existsSync(join(client, path))) continue;
    if (sha(join(client, path)) === was) p.remove.push(path); else p.edited.push(path);
  }
  return p;
}

export function applyFiles(release, client, plan) {
  for (const path of [...plan.add, ...plan.replace]) { mkdirSync(dirname(join(client, path)), { recursive: true }); cpSync(join(release, path), join(client, path)); }
  for (const path of plan.remove) rmSync(join(client, path));
  // The starter templates and the index are the toolkit's own reference copies, not the client's files.
  for (const f of json(join(release, INDEX)).files) if (f.path.startsWith('engine/release/')) { mkdirSync(dirname(join(client, f.path)), { recursive: true }); cpSync(join(release, f.path), join(client, f.path)); }
  cpSync(join(release, INDEX), join(client, INDEX));
}

function run(root, argv, extra = {}) {
  const env = { ...process.env, ...extra };
  for (const k of Object.keys(env)) if (k.startsWith('YOUWORK_') && !(k in extra)) delete env[k];
  const r = spawnSync(process.execPath, argv, { cwd: root, encoding: 'utf8', env, maxBuffer: 256 * 1024 * 1024 });
  return { code: r.status, out: `${r.stdout}${r.stderr}`.trim() };
}

/** The ranked list a workspace builds from one feed: key -> { score, title, company }. */
function rank(root, feed) {
  const r = run(root, ['engine/pull.mjs', '--from-dir', resolve(feed), '--region', 'bay-area']);
  if (r.code) throw new Error(`the list could not be built in ${root}: ${r.out.split('\n').at(-1)}`);
  return new Map(json(join(root, 'data/jobs.json')).jobs.map(j => [j.key, { score: j.fit?.score ?? 0, title: j.title, company: j.company }]));
}

export function compareRanks(before, after) {
  const out = { before: before.size, after: after.size, left: [], joined: [], moved: [] };
  for (const [k, a] of before) { const b = after.get(k); if (!b) out.left.push(a); else if (a.score !== b.score) out.moved.push({ ...b, was: a.score }); }
  for (const [k, b] of after) if (!before.has(k)) out.joined.push(b);
  for (const l of [out.left, out.joined, out.moved]) l.sort((x, y) => y.score - x.score);
  return out;
}

const copyOf = (client, dir, name) => { const to = join(dir, name); cpSync(client, to, { recursive: true, filter: f => !/\/(?:\.git|node_modules)(?:\/|$)/.test(f.slice(client.length)) }); return to; };

function steps(release, root, plan) {
  applyFiles(release, root, plan);
  const migrate = run(root, ['engine/release/migrate.mjs']);
  const smoke = run(root, ['engine/release/smoke.mjs']);
  return { migrate, smoke, ok: migrate.code === 0 && smoke.code === 0 };
}

export async function main(argv = process.argv.slice(2)) {
  const opt = n => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : null; };
  const [release, client, feed] = [opt('release'), opt('client'), opt('feed')].map(x => (x ? resolve(x) : null));
  if (!release || !client) { console.error('usage: update-client.mjs --release <release dir> --client <workspace> [--feed <dir>] [--apply]'); return 2; }
  for (const [d, f] of [[release, INDEX], [client, 'youwork.json']]) if (!existsSync(join(d, f))) { console.error(`${d} has no ${f}`); return 2; }
  if (release === client) { console.error('the release and the workspace are the same folder'); return 2; }

  const plan = planUpdate(release, client);
  console.log(`toolkit ${plan.from ?? '(unknown)'} to ${plan.to}: ${plan.add.length} new file(s), ${plan.replace.length} replaced, ${plan.remove.length} removed, ${plan.same} already the same`);
  const stop = [...plan.edited.map(f => `${f} was edited here`), ...plan.in_the_way.map(f => `${f} exists here and is not a toolkit file yet`)];
  if (stop.length) { console.error(`Stopped, nothing changed:\n${stop.map(x => `  - ${x}`).join('\n')}\nMove each change into CLAUDE.md, a setting or a file of the client's own, then run this again.`); return 1; }

  const dir = mkdtempSync(join(tmpdir(), 'update-client-'));
  try {
    const trial = copyOf(client, dir, 'after');
    const before = feed ? rank(copyOf(client, dir, 'before'), feed) : null;
    const t = steps(release, trial, plan);
    console.log(`\nmigrations: ${t.migrate.out}\n\nload check:\n${t.smoke.out}`);
    if (!t.ok) { console.error('\nThe update does not load on a copy. The workspace was not touched.'); return 1; }
    if (feed) {
      const c = compareRanks(before, rank(trial, feed));
      console.log(`\nthe list, same postings: ${c.before} roles before, ${c.after} after; ${c.moved.length} changed score, ${c.left.length} left, ${c.joined.length} joined`);
      for (const [label, l] of [['left', c.left], ['joined', c.joined], ['moved', c.moved]]) for (const x of l.slice(0, 8)) console.log(`  ${label}: ${x.title}, ${x.company} (${x.was === undefined ? '' : `${x.was} to `}${x.score})`);
    } else console.log('\nthe list was not compared: pass --feed <dir> to see which roles would move');
    if (!argv.includes('--apply')) { console.log('\nNothing was changed in the workspace. Add --apply to do it.'); return 0; }
    const real = steps(release, client, plan);
    if (!real.ok) { console.error(`\nApplied, but the load check fails in the workspace:\n${real.migrate.out}\n${real.smoke.out}`); return 1; }
    console.log(`\nDone: ${client} is on toolkit ${plan.to}. Save it there (node engine/save.mjs "Toolkit ${plan.to}").`);
    return 0;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) process.exit(await main());

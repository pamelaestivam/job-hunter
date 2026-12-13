#!/usr/bin/env node
/**
 * migrate.mjs: bring a client's youwork.json up to the toolkit release unpacked in this checkout.
 *
 *   node engine/release/migrate.mjs --check     list the migrations not yet applied; exit 1 if any
 *   node engine/release/migrate.mjs             apply them in order and record each in youwork.json toolkit.migrations
 *
 * A migration is engine/release/migrations/NNNN-name.mjs exporting id, describe and up(layout) -> layout (pure: input in, output
 * out). One that must also change a client FILE (0002 adds the profile keys a release requires) exports upFiles(root, layout),
 * run once when the migration is applied, never under --check. Running either twice changes nothing. The release
 * version comes from engine/release/RELEASE.json.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripEmDashes } from '../lib/house-style.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.YOUWORK_ROOT ? resolve(process.env.YOUWORK_ROOT) : resolve(HERE, '..', '..');

export async function loadMigrations(dir = join(HERE, 'migrations')) {
  if (!existsSync(dir)) return [];
  const names = readdirSync(dir).filter(f => /^\d{4}-[a-z0-9-]+\.mjs$/.test(f)).sort();
  const out = [];
  for (const f of names) {
    const m = await import(pathToFileURL(join(dir, f)).href);
    if (!m.id || typeof m.up !== 'function') throw new Error(`${f} must export id and up()`);
    out.push(m);
  }
  return out;
}

/** Apply every pending migration to a layout object. Returns { layout, applied }. */
export function applyMigrations(layout, migrations, version) {
  let next = { ...layout };
  const done = new Set(next.toolkit?.migrations ?? []);
  const applied = [];
  for (const m of migrations) {
    if (done.has(m.id)) continue;
    next = m.up(next);
    applied.push(m.id);
    done.add(m.id);
  }
  next.toolkit = { ...(next.toolkit ?? {}), version: version ?? next.toolkit?.version ?? null, migrations: [...done] };
  return { layout: next, applied };
}

export async function main(argv = process.argv.slice(2), root = ROOT) {
  const file = join(root, 'youwork.json');
  if (!existsSync(file)) { console.error(`${file} does not exist`); return 2; }
  const index = join(root, 'engine/release/RELEASE.json');
  const version = existsSync(index) ? JSON.parse(readFileSync(index, 'utf8')).version : null;
  const layout = JSON.parse(readFileSync(file, 'utf8'));
  const { layout: next, applied } = applyMigrations(layout, await loadMigrations(), version);
  console.log(`toolkit ${version ?? '(no RELEASE.json)'}: ${applied.length} migration(s) pending${applied.length ? ': ' + applied.join(', ') : ''}`);
  if (argv.includes('--check')) return applied.length ? 1 : 0;
  for (const m of await loadMigrations()) {
    if (!applied.includes(m.id) || typeof m.upFiles !== 'function') continue;
    for (const line of m.upFiles(root, next)) console.log(`  ${m.id}: added ${line}`);
  }
  if (applied.length || JSON.stringify(layout.toolkit) !== JSON.stringify(next.toolkit)) {
    writeFileSync(file, stripEmDashes(JSON.stringify(next, null, 2) + '\n'));
    console.log(`recorded in ${file}`);
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(await main());

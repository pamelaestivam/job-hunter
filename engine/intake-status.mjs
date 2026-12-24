#!/usr/bin/env node
/**
 * intake-status.mjs: what is still blank for this client, and what each blank stops. Read-only, no network.
 *
 *   node engine/intake-status.mjs            the list, and whether they can search, apply and get a tailored resume
 *   node engine/intake-status.mjs --json     the same, for a tool
 *
 * It prints field names, never the answers. Exit 0 always, unless a file cannot be read (exit 2): a blank is a fact about the
 * intake, not a failure.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { intakeStatus } from './lib/intake-status.mjs';
import { KIT_FILES, kitPath, LAYOUT, profileBoxPath, profilePath, ROOT } from './lib/paths.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';

const json = f => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null);

/** Read the client's files and say where intake stands. */
export function readIntake() {
  const local = join(ROOT, 'engine', 'kit', 'answers.local.json');   // the same private override the kit applies
  return intakeStatus({
    bank: { ...(json(kitPath(KIT_FILES.answerBank)) ?? {}), ...(json(local) ?? {}) },
    source: json(kitPath(KIT_FILES.resumeSource)),
    profile: json(profilePath()) ?? {},
    box: json(profileBoxPath()) ?? {},
    resumeOn: LAYOUT.modules?.resume !== false,
    look: LAYOUT.preferences?.resume_template ?? null,
  });
}

/** The towns the commute box names; null when the file is missing or damaged, which is not the same as naming none. */
export function townsNamed() {
  try { return json(profileBoxPath())?.in_box?.flatMap(g => g.places ?? []) ?? null; } catch { return null; }
}

export function render(s) {
  const yes = (b, y, n) => (b ? `yes, ${y}` : `not yet, ${n}`);
  const L = [
    `Search for roles:        ${yes(s.can_search, 'the titles, towns and level are set', 'see "What to search for" below')}`,
    `Fill an application:     ${yes(s.can_apply, 'with the resume they already have', 'contact details and work authorization come first')}`,
    `Tailored resume:         ${yes(s.can_tailor, 'the resume source is ready', 'they can apply with their own resume meanwhile')}`,
    '',
  ];
  for (const p of s.parts) {
    if (p.confirm?.length) L.push(`CONFIRM  ${p.label}. Drafted before the candidate was asked: ${p.confirm.join('; ')}.`);
    if (p.choose) L.push(`CHOOSE   ${p.choose}.`);
    if (!p.missing.length) { if (!p.confirm?.length) L.push(`done     ${p.label}${p.id === 'evidence' ? ` (${s.facts} written down)` : ''}`); continue; }
    L.push(`MISSING  ${p.label}. It stops: ${p.stops}.`);
    for (const m of p.missing) L.push(`           ${m.label} (${m.field})`);
  }
  return L.join('\n');
}

export async function main(argv = process.argv.slice(2)) {
  let s;
  try { s = readIntake(); } catch (e) { console.error(`cannot read the client's files: ${e.message}`); return 2; }
  console.log(argv.includes('--json') ? JSON.stringify(s, null, 2) : render(s));
  return 0;
}

if (isEntrypoint(import.meta.url)) runAsCommand(main);

/**
 * 0006-network-page-parser: three tools a client uses every week. The contacts tool (who they know at an employer with an open role),
 * the one-page view of the whole search, and the check of what an employer's software makes of the resume FILE. Pre-approves the three
 * in .claude/settings.json so a session runs them without asking, and keeps the page it builds (rebuilt on demand, 400 KB) out of git.
 * Adds only what is missing; the starter gives a new client the same content and a test holds the two equal.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripEmDashes } from '../../lib/house-style.mjs';
import { SETTINGS as BEFORE } from './0005-resume-look.mjs';

export const id = '0006-network-page-parser';
export const describe = 'pre-approves the contacts, page and resume file-check tools, and keeps the built page out of git';

/** No youwork.json change: nothing here is a setting. */
export const up = layout => layout;

export const ALLOW = Object.freeze(['network', 'page', 'resume-parse'].map(x => `Bash(node engine/${x}.mjs:*)`));
export function upSettings(settings) {
  const next = structuredClone(settings);
  next.permissions ??= {};
  next.permissions.allow ??= [];
  const added = ALLOW.filter(a => !next.permissions.allow.includes(a));
  next.permissions.allow.push(...added);
  return { settings: next, added };
}
export const SETTINGS = upSettings(BEFORE).settings;

export const GITIGNORE_ADD = '\n# The page built by engine/page.mjs: rebuilt whenever it is asked for, never saved.\nclients/*/board.html\n';
export const IGNORE_LINE = 'clients/*/board.html';

export function upFiles(root) {
  const out = [];
  const f = join(root, '.claude/settings.json');
  if (existsSync(f)) {
    const { settings, added } = upSettings(JSON.parse(readFileSync(f, 'utf8')));
    if (added.length) { writeFileSync(f, stripEmDashes(JSON.stringify(settings, null, 2) + '\n')); out.push(`.claude/settings.json: ${added.join(', ')}`); }
  }
  const ig = join(root, '.gitignore');
  if (existsSync(ig)) {
    const text = readFileSync(ig, 'utf8');
    if (!text.split('\n').includes(IGNORE_LINE)) { writeFileSync(ig, text.replace(/\n*$/, '\n') + GITIGNORE_ADD); out.push(`.gitignore: ${IGNORE_LINE}`); }
  }
  return out;
}

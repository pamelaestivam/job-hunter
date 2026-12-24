/**
 * 0005-resume-look: the resume's look becomes a choice. Adds the two settings only when they are missing: `resume_template` blank, which
 * means "not chosen yet" (the resume keeps the look it had), and the heading colour it had. Also pre-approves the resume check that reads
 * a posting the way an applicant system does. The starter gives a new client the same content; a test holds the two equal.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripEmDashes } from '../../lib/house-style.mjs';
import { SETTINGS as BEFORE } from './0004-daily-use.mjs';

export const id = '0005-resume-look';
export const describe = 'adds the resume look and heading colour as settings, and the tool for the applicant-system check';

/** Written out, not imported: a migration describes the day it was made. */
export const PREFERENCES = Object.freeze({ resume_template: null, resume_accent: 'navy' });
export const up = layout => ({ ...layout, preferences: { ...PREFERENCES, ...(layout.preferences ?? {}) } });

export const ALLOW = Object.freeze(['Bash(node engine/resume-screen.mjs:*)', 'Bash(python3 engine/resume-tools/resume-templates.py:*)']);
export function upSettings(settings) {
  const next = structuredClone(settings);
  next.permissions ??= {};
  next.permissions.allow ??= [];
  const added = ALLOW.filter(a => !next.permissions.allow.includes(a));
  next.permissions.allow.push(...added);
  return { settings: next, added };
}
export const SETTINGS = upSettings(BEFORE).settings;

export function upFiles(root) {
  const f = join(root, '.claude/settings.json');
  if (!existsSync(f)) return [];
  const { settings, added } = upSettings(JSON.parse(readFileSync(f, 'utf8')));
  if (!added.length) return [];
  writeFileSync(f, stripEmDashes(JSON.stringify(settings, null, 2) + '\n'));
  return [`.claude/settings.json: ${added.join(', ')}`];
}

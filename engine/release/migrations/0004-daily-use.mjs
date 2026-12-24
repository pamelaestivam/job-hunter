/**
 * 0004-daily-use: what a workspace needs to be used every day by somebody who is not an engineer.
 *
 * Adds only what is missing: the client's preferences with their defaults, so every one is visible in youwork.json; the two profile
 * questions a search needs answered (licences held, employers never shown), blank, which changes no score; and in .claude/settings.json
 * the line that opens every session with where things stand, plus the new commands' tools. A value that is there is never changed.
 * The starter gives a new client the same content; a test holds the two equal.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripEmDashes } from '../../lib/house-style.mjs';
import { SETTINGS as BEFORE } from './0003-application-files.mjs';

export const id = '0004-daily-use';
export const describe = 'adds the client preferences, the licence and employer questions, and the opening line of every session';

/** Written out, not imported from lib/settings.mjs: a migration describes the day it was made, whatever the code says later. */
export const PREFERENCES = Object.freeze({ conversation_language: 'English', list_size: 20, follow_up_days: 7, weekly_goal: 5, search_remote: false, resume_pages: 2, resume_font: 'Arial' });
export const PREFERENCES_COMMENT = 'What this client chose. Change one with node engine/customize.mjs, which checks the value first.';

export function up(layout) {
  return { ...layout, preferences: { ...PREFERENCES, ...(layout.preferences ?? {}) }, $preferences_comment: layout.$preferences_comment ?? PREFERENCES_COMMENT };
}

export const PROFILE_KEYS = Object.freeze({ credentials: { held: null }, excluded_employers: [] });

export const HOOK = Object.freeze({ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/engine/today.mjs" --open', timeout: 30 });
export const ALLOW = Object.freeze(['today', 'customize', 'interview', 'save'].map(x => `Bash(node engine/${x}.mjs:*)`));
export const COMMENT = 'Shared with everyone who opens this repository. It pre-approves this toolkit\'s own search and reading commands, and engine/save.mjs, which sends only to this private repository. Anything else that sends something out asks first. Personal choices belong in .claude/settings.local.json.';

/** Pure: the session settings with the opening hook and the new tools added. */
export function upSettings(settings) {
  const next = structuredClone(settings);
  const added = [];
  next.permissions ??= {};
  next.permissions.allow ??= [];
  for (const a of ALLOW) if (!next.permissions.allow.includes(a)) { next.permissions.allow.push(a); added.push(a); }
  if (next.$comment === BEFORE.$comment) next.$comment = COMMENT;
  const have = JSON.stringify(next.hooks?.SessionStart ?? []);
  if (!have.includes('engine/today.mjs')) {
    next.hooks = { ...(next.hooks ?? {}), SessionStart: [...(next.hooks?.SessionStart ?? []), { hooks: [{ ...HOOK }] }] };
    added.push('the opening line of every session');
  }
  return { settings: next, added };
}
export const SETTINGS = upSettings(BEFORE).settings;

export function upFiles(root, layout) {
  const out = [];
  const edit = (rel, fn) => {
    const f = join(root, rel);
    if (!existsSync(f)) return;
    const { value, added } = fn(JSON.parse(readFileSync(f, 'utf8')));
    if (!added.length) return;
    writeFileSync(f, stripEmDashes(JSON.stringify(value, null, 2) + '\n'));
    out.push(`${rel}: ${added.join(', ')}`);
  };
  edit(`engine/profile/${layout.profile}.json`, p => {
    const added = Object.keys(PROFILE_KEYS).filter(k => !(k in p));
    return { value: { ...p, ...Object.fromEntries(added.map(k => [k, structuredClone(PROFILE_KEYS[k])])) }, added };
  });
  edit('.claude/settings.json', s => { const r = upSettings(s); return { value: r.settings, added: r.added }; });
  return out;
}

#!/usr/bin/env node
/**
 * today.mjs: one screen that says where the search stands and the next three things to do.
 *
 *   node engine/today.mjs                 the screen
 *   node engine/today.mjs --open          the few lines a session opens with (the SessionStart hook in .claude/settings.json)
 *   node engine/today.mjs --json          the same facts, for a tool
 *   --no-git                              do not ask origin about unsaved work (a check that needs the network)
 *
 * Read-only: it writes nothing and contacts no employer. As a hook it always exits 0 and never takes longer than a few seconds: a session
 * that cannot read its own state still opens, and says what it could not read. The rules are engine/lib/today.mjs.
 */
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';

export async function main(argv = process.argv.slice(2)) {
  const open = argv.includes('--open');
  try {
    // Imported here, not above: a damaged youwork.json or box file throws while it is being imported.
    const { candidate, readToday, renderOpening, renderToday } = await import('./lib/today-read.mjs');
    const r = readToday({ checkGit: !argv.includes('--no-git'), timeout: open ? 8000 : 20000 });
    if (argv.includes('--json')) console.log(JSON.stringify({ ...r.state, unsaved_check: r.work && { checked: r.work.checked, why: r.work.why } }, null, 2));
    else if (open) console.log(renderOpening(r, candidate()));
    else {
      console.log(renderToday(r.state));
      if (r.work && !r.work.checked) console.log(`\nNot checked: ${r.work.why}.`);
    }
    return 0;
  } catch (e) {
    if (!open) throw e;
    console.log(`The state of this workspace could not be read (${e.message}). Run node engine/release/smoke.mjs and tell the person what it says.`);
    return 0;
  }
}

if (isEntrypoint(import.meta.url)) runAsCommand(main);

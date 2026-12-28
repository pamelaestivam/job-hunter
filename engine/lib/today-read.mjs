/**
 * today-read.mjs: read this workspace's own files for engine/today.mjs, and word the lines a session opens with. Apart from the command so
 * that the command can catch a settings file too damaged to import: a session must still open, and say which file it was.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToday, todayState } from './today.mjs';
import { unsavedWork } from './workspace-git.mjs';
import { preference } from './settings.mjs';
import { readIntake } from '../intake-status.mjs';
import { clientPath, profilePath, ROOT, roleName } from './paths.mjs';
import { loadDataOrSync, loadDataSync } from './loaders.mjs';

export { renderToday };
export const candidate = () => roleName('candidate');
const json = f => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null);

export function readToday({ nowISO = new Date().toISOString(), checkGit = true, timeout = 20000 } = {}) {
  const layout = json(join(ROOT, 'youwork.json')) ?? {};
  const work = checkGit ? unsavedWork(ROOT, { timeout }) : null;
  const elsewhere = work ? work.branches.filter(b => b.branch !== work.here) : null;
  const state = todayState({
    jobs: loadDataOrSync('jobs', null),
    // The one file here a fetch cannot rebuild: damaged, it is said, never read as "nothing sent".
    pipeline: loadDataSync('pipeline', { fallback: {}, strict: true }) ?? {}, liveness: loadDataOrSync('liveness', null),
    intake: readIntake(), profile: json(profilePath()) ?? {}, nowISO,
    // The contacts file is the candidate's own; one that cannot be read is skipped, never a reason a session fails to open.
    network: (() => { try { return json(clientPath('network.json')); } catch { return null; } })(),
    followUpDays: preference(layout, 'follow_up_days'), weeklyGoal: preference(layout, 'weekly_goal'), unsaved: elsewhere,
  });
  return { state, work, layout };
}

/** What the session reads before its first word. Addressed to the session, short, and only facts. */
export function renderOpening({ state, work, layout }, name) {
  const language = preference(layout, 'conversation_language');
  const L = [`This is the job search workspace of ${name}. Where it stands now:`, '', renderToday(state), ''];
  const first = n => n.split(/\s+/)[0];
  const coach = (layout?.people ?? []).find(p => p.role === 'coach')?.name;
  if (coach) L.push(`${first(name)} or ${first(coach)}, the coach, may be the one here, and either decides with the same authority. If it is not plain who it is, greet both and ask; write down who confirmed what.`);
  L.push(`Greet ${coach ? 'them' : first(name)} in ${language}${language === 'English' ? '' : ' and keep to it (anything an employer reads stays in the language of the posting)'}, say in one or two sentences where things stand and offer the first item. If they ask for something else, do that.`);
  const mine = work?.branches.find(b => b.branch === work.here)?.files.length ?? 0;
  if (work?.local.length || mine) L.push(`Before anything else, save what is already in this session: ${[work.local.length ? `${work.local.length} file(s) changed here and not saved` : '', mine ? `${mine} file(s) on this branch that never reached the main copy` : ''].filter(Boolean).join(', ')}. node engine/save.mjs "<what changed>" does both.`);
  if (work && !work.checked) L.push(`Could not check for work left by an earlier session: ${work.why}. Say so if something they told you before seems to be missing.`);
  L.push('Before the session ends, and after anything they told you, save it: node engine/save.mjs "<what changed>".');
  return L.join('\n');
}

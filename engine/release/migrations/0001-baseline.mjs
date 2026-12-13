/**
 * 0001-baseline: the first toolkit release. A workspace created by new-client.mjs already has these keys; an older workspace
 * gets them added with the values that keep its behaviour (resume module on, no private terms beyond its own).
 */
export const id = '0001-baseline';
export const describe = 'youwork.json gains modules.resume and private_terms if missing';

export function up(layout) {
  const next = { ...layout };
  if (!next.modules) next.modules = { resume: true };
  if (next.modules.resume === undefined) next.modules = { ...next.modules, resume: true };
  if (!Array.isArray(next.private_terms)) next.private_terms = [];
  return next;
}

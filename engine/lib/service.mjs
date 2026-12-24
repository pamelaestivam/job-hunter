/**
 * service.mjs: what THIS workspace can promise the person reading its documents.
 *
 * The daily list was written for the first client: it promises a tailored resume in Drive for every pick, and it warns that a list
 * scored on a branch may not match the main line. In a new client's workspace the first is untrue until the resume source exists, and the
 * second is always true and never means anything (every session there works on a branch). Found reading the second client's first list
 * as she would, 2026-12-24. The documents now ask here instead of assuming.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { intakeStatus } from './intake-status.mjs';
import { KIT_FILES, kitPath, LAYOUT, profileBoxPath, profilePath, ROOT } from './paths.mjs';
import { hasWorkflow } from './routes.mjs';

const json = f => { try { return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null; } catch { return null; } };

/** The owners' repository runs its own sweeps, so a branch there can really carry a scoring rule the main line does not have. */
export const OWNERS_VIEW = Object.freeze({ owners: true, tailored: true });

export function serviceView(root = ROOT) {
  if (hasWorkflow('scout.yml', root)) return OWNERS_VIEW;
  const s = intakeStatus({
    bank: { ...(json(kitPath(KIT_FILES.answerBank)) ?? {}), ...(json(join(ROOT, 'engine', 'kit', 'answers.local.json')) ?? {}) },
    source: json(kitPath(KIT_FILES.resumeSource)), profile: json(profilePath()) ?? {}, box: json(profileBoxPath()) ?? {},
    resumeOn: LAYOUT.modules?.resume !== false,
  });
  return { owners: false, tailored: s.can_tailor };
}

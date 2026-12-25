/**
 * probe-history.mjs: read the CUMULATIVE probe record, and ask it two questions.
 *
 *   1. Did a probe ever resolve this employer's route?        (resolvedProbeIds)
 *   2. Is a robots.txt Disallow on the origin that actually   (closureEvidence)
 *      serves this employer's requisitions?
 *
 * ## Why cumulative, and why one module
 *
 * `data/probes/latest.json` is the LAST run, and a scoped run writes only the employers it was
 * asked about, so asking "was this ever proven" of latest.json alone reports oracle as unproven
 * while six dated files show it resolved. `data/probes/YYYY-MM-DD.json` is the dated archive; the
 * union of all of them is the record. Two checks (the gate's closed-by-employer rule and its
 * high-confidence rule) and coverage.mjs all need the same reading, and a reading that lives in
 * three places is how a sibling-origin closure survived six rounds (CLAUDE.md gate 3).
 *
 * ## The rule behind question 2
 *
 * robots.txt is per ORIGIN (CLAUDE.md section 3 item 8). api.smartrecruiters.com declines
 * everything; careers.smartrecruiters.com and jobs.smartrecruiters.com, which serve the
 * requisitions a human reads, do not. Arista was labelled `closed_by_employer` on the first and
 * the second was measured `allowed` the whole time. A closure is only a stated wish if the origin
 * that declines is the origin that serves the requisitions.
 *
 * Pure apart from `loadProbeHistory`, which is the only function that touches the disk. Nothing
 * here reads a clock: every verdict is a function of the committed files.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DATED = /^\d{4}-\d{2}-\d{2}\.json$/;

/** Every dated probe file, oldest first, then latest.json last. Unreadable files are skipped by name, not silently. */
export function loadProbeHistory(dir) {
  const names = readdirSync(dir).filter(f => DATED.test(f) || f === 'latest.json')
    .sort((a, b) => (a === 'latest.json') - (b === 'latest.json') || a.localeCompare(b));
  const history = [];
  const unreadable = [];
  for (const file of names) {
    try { history.push({ file, data: JSON.parse(readFileSync(join(dir, file), 'utf8')) }); } catch (e) { unreadable.push(`${file}: ${e.message}`); }
  }
  history.unreadable = unreadable;
  return history;
}

/** id -> the probe files in which that employer's route RESOLVED (a runner saw it return real rows). */
export function resolvedProbeIds(history) {
  const out = new Map();
  for (const { file, data } of history ?? []) {
    for (const r of data?.results ?? []) {
      if (!r?.resolved) continue;
      if (!out.has(r.id)) out.set(r.id, []);
      out.get(r.id).push(file);
    }
  }
  return out;
}

export function originOf(url) {
  try { return new URL(url).origin; } catch { return null; }
}

function pathOf(url) {
  try { const u = new URL(url); return u.pathname + u.search; } catch { return ''; }
}

/**
 * Where a robots.txt verdict stands for one employer, per origin, from the whole history.
 *
 * The SERVING origin is the origin of `careers_url`: the board a person opens to read her
 * requisitions, and the one the deep link points at. It is deliberately not the API host an
 * adapter might call, because rule 8 protects the employer's stated wish about the pages that
 * serve the requisitions, and a vendor's API host is a different thing with a different file.
 *
 * Latest record wins per (origin, path): a dated file cannot outvote a newer one. Two sources:
 *   robots_survey[]  {origin, path, asked_for[], verdict}  (matched on the employer id)
 *   results[].attempts[]  {url, robots: {verdict}}          (matched on the employer id)
 */
export function closureEvidence(row, history) {
  const serving = originOf(row?.careers_url);
  const latest = new Map(); // `${origin}${path}` -> {origin, path, verdict, file, source}
  const note = (origin, path, verdict, file, source) => {
    if (!origin || !verdict) return;
    latest.set(`${origin}\u0000${path}\u0000${source}`, { origin, path, verdict, file, source });
  };
  for (const { file, data } of history ?? []) {
    for (const s of data?.robots_survey ?? []) {
      // Only an answer counts, as for the attempts below: a robots.txt that could not be fetched today does not undo the refusal read before
      // (mcafee and firstcitizens, 2026-12-25).
      if ((s.asked_for ?? []).includes(row.id) && (s.verdict === 'allowed' || s.verdict === 'disallowed')) note(s.origin, s.path ?? '', s.verdict, file, 'survey');
    }
    for (const r of data?.results ?? []) {
      if (r.id !== row.id) continue;
      for (const a of r.attempts ?? []) {
        const v = a.robots?.verdict ?? (a.verdict === 'disallowed' ? 'disallowed' : null);
        if (v === 'allowed' || v === 'disallowed') note(originOf(a.url), pathOf(a.url), v, file, 'attempt');
      }
    }
  }
  const records = [...latest.values()];
  return {
    serving_origin: serving,
    disallowed_on_serving: records.filter(x => x.verdict === 'disallowed' && x.origin === serving),
    allowed_on_serving_path: records.filter(x => x.source === 'survey' && x.verdict === 'allowed' && x.origin === serving
      && pathOf(row.careers_url).startsWith(x.path.split('?')[0] || '/')),
    disallowed_elsewhere: [...new Set(records.filter(x => x.verdict === 'disallowed' && x.origin !== serving).map(x => x.origin))],
    allowed_elsewhere: [...new Set(records.filter(x => x.verdict === 'allowed' && x.origin !== serving).map(x => x.origin))],
  };
}

/**
 * Does the employer's own refusal cover the origin that serves its requisitions?
 *
 * true  : a Disallow is on record on the serving origin and no newer survey says that path is allowed
 * false : otherwise (no Disallow there, or the serving path is measured allowed)
 */
export function declinedOnServingOrigin(row, history) {
  const e = closureEvidence(row, history);
  return e.disallowed_on_serving.length > 0 && e.allowed_on_serving_path.length === 0;
}

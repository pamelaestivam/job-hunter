/**
 * posting-lanes.mjs: look a link up in every job list this repository keeps, with no network.
 *
 * There are three lanes (`BOX_NAMES` in lib/geo.mjs): the normal commute box, the extended box and the
 * remote box. Each is its own corpus in its own data directory, and each holds the full text of every
 * posting its sweep read. A link to a posting that sits in ANY of them needs no fetch. The link tool used
 * to open only the normal one, and on 2026-10-29 answered "not in the corpus" about a requisition whose
 * full text was committed in the remote lane (<client folder>/70-link-resolver-plan.md).
 *
 * The lane list is DERIVED from `BOX_NAMES` and a test fails if a box name has no lane here, so a fourth
 * box cannot exist without being searched.
 *
 * Read-only by construction: this module opens files and returns data. It does not import `store.mjs`
 * and never calls anything that mints a pick number or writes. It never sets `YOUWORK_BOX` either (geo.mjs
 * refuses extended or remote mode without a separate data directory); the caller's own box stays normal,
 * so the commute check a lane hit goes through is the NORMAL one.
 *
 * The lane directory is resolved from the `dataDir` the caller passes (`DATA_DIR` in ingest.mjs), so a
 * test that points `YOUWORK_DATA_DIR` at a scratch copy searches that copy.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BOX_NAMES } from './geo.mjs';
import { resolveLinkInRows, rowIdTokens } from './ingest.mjs';
import { dispositionOf } from './campaign.mjs';
import { loadData } from './loaders.mjs';
import { deadForRow, rowVerdict } from './liveness.mjs';

/** Searched in this order, and the order is the precedence: the first lane that holds the requisition wins. */
export const LANES = [...BOX_NAMES];

/** The directory a lane lives in: the data directory itself for normal, a subdirectory named for the box otherwise. */
export const laneDir = (dataDir, box) => (box === 'normal' ? dataDir : join(dataDir, box));

/** A stored body shorter than this is identification (employer, title, place), never a read of the posting. */
export const MIN_STORE_BODY = 400;

/** The 36-hour rule gates lists shown to her; here it only decides whether to print a refresh note. */
export const LIVENESS_HOURS = 36;

async function readJson(family, path) {
  try { return { ok: true, data: await loadData(family, { path }) }; }
  catch (e) { return { ok: false, error: e.code === 'ENOENT' ? 'absent' : e.message }; }
}

/** One lane's job list, its liveness stamps and its sighting ledger. Missing files are reported, never thrown. */
export async function readLane(dataDir, box) {
  const dir = laneDir(dataDir, box);
  const t0 = Date.now();
  const jobsFile = await readJson('jobs', join(dir, 'jobs.json'));
  if (!jobsFile.ok) return { box, dir, present: false, error: jobsFile.error, jobs: [], liveness: {}, seen: {}, ms: Date.now() - t0 };
  const raw = Array.isArray(jobsFile.data) ? jobsFile.data : jobsFile.data?.jobs;
  if (!Array.isArray(raw)) return { box, dir, present: false, error: 'jobs.json is not a job list', jobs: [], liveness: {}, seen: {}, ms: Date.now() - t0 };
  const jobs = raw.filter(r => r && typeof r === 'object');
  const lv = await readJson('liveness', join(dir, 'liveness.json'));
  const seen = await readJson('seen', join(dir, 'seen.json'));
  return {
    box, dir, present: true, jobs,
    generated_at: jobsFile.data.generated_at ?? null,
    liveness: lv.ok ? (lv.data.checks ?? {}) : {},
    seen: seen.ok ? (seen.data.entries ?? seen.data) : {},
    ms: Date.now() - t0,
  };
}

const bodyLen = r => String(r.description ?? '').length;
const stampOf = (lane, r) => lane.liveness[r.key] ?? r.liveness ?? null;
const stampTime = s => (s?.checked_at ? Date.parse(s.checked_at) : 0) || 0;

/** The liveness picture of one stored row: its stamp, its age, and whether the sighting ledger closed it. */
export function livenessOf(lane, row, nowISO) {
  const raw = stampOf(lane, row);
  const stamp = rowVerdict(raw, row) ? raw : null;   // a dead verdict about this posting's OLD address says nothing about the one it has now
  const seen = lane.seen?.[row.key] ?? null;
  const ageH = stamp?.checked_at ? (Date.parse(nowISO) - Date.parse(stamp.checked_at)) / 3.6e6 : null;
  const closed = Boolean(seen?.closed) || deadForRow(stamp, row);
  return {
    state: stamp?.state ?? null,
    checked_at: stamp?.checked_at ?? null,
    reason: stamp?.reason ?? null,
    age_hours: ageH == null ? null : Math.round(ageH * 10) / 10,
    needs_live_check: !(stamp?.state === 'live' && ageH != null && ageH <= LIVENESS_HOURS),
    closed,
    closed_at: seen?.closed_at ?? null,
    last_seen: seen?.last_seen ?? null,
  };
}

/**
 * Inside one lane, the same requisition can sit on several rows (one requisition can be under two keys).
 * Fixed order: the row she has already worked (a kit built or an application sent), then the longest body,
 * then the newest liveness stamp (so a newer `gone` beats an older `live`).
 */
export function rankRows(lane, rows, pipeline = {}) {
  const worked = r => {
    const d = dispositionOf(pipeline?.[r.key]?.state);
    return d === 'in_flight' || d === 'submitted' ? 1 : 0;
  };
  return [...rows].sort((a, b) => worked(b) - worked(a) || bodyLen(b) - bodyLen(a) || stampTime(stampOf(lane, b)) - stampTime(stampOf(lane, a)));
}

const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const locText = r => (Array.isArray(r.location) ? r.location : [r.location]).filter(Boolean).join(' | ');

/** Where two stores holding the same requisition disagree, in plain sentences. */
export function disagreements(chosen, others) {
  const out = [];
  for (const o of others) {
    const tag = `${o.lane} list (${o.row.pick_id ?? o.row.key})`;
    if (norm(o.row.title) !== norm(chosen.row.title)) out.push(`title differs in the ${tag}: "${o.row.title}" vs "${chosen.row.title}"`);
    if (norm(locText(o.row)) !== norm(locText(chosen.row))) out.push(`location differs in the ${tag}: "${locText(o.row)}" vs "${locText(chosen.row)}"`);
    const a = bodyLen(chosen.row), b = bodyLen(o.row), big = Math.max(a, b);
    if (big && Math.abs(a - b) / big > 0.1) out.push(`body length differs in the ${tag}: ${b} vs ${a} characters`);
  }
  return out;
}

/**
 * Search every lane for the one requisition a link names.
 *
 * @param {string} url
 * @param {{dataDir: string, linkCompanyId?: string|null, nowISO?: string, lanes?: object[]}} opts
 *        `lanes` lets a caller (the real-corpus gate) hand in lanes it already loaded.
 * @returns {Promise<{status: 'hit'|'ambiguous'|'none', trail: object[], hit: object|null, candidates: object[], ms: number}>}
 */
export async function searchLanes(url, { dataDir, linkCompanyId = null, nowISO = new Date().toISOString(), lanes = null } = {}) {
  const t0 = Date.now();
  const loaded = lanes ?? await Promise.all(LANES.map(b => readLane(dataDir, b)));
  const pl = await readJson('pipeline', join(dataDir, 'pipeline.json'));
  const pipeline = pl.ok ? (pl.data.entries ?? pl.data) : {};

  const trail = [];
  const found = [];      // {lane, group: [rows]}
  const candidates = [];
  for (const lane of loaded) {
    const t1 = Date.now();
    if (!lane.present) { trail.push({ lane: lane.box, present: false, note: `no job list at ${lane.dir} (${lane.error})`, ms: lane.ms }); continue; }
    let res;
    try { res = resolveLinkInRows(url, lane.jobs, { linkCompanyId }); }
    catch (e) { trail.push({ lane: lane.box, present: false, note: `could not be searched (${e.message}); the other lists were still searched`, ms: Date.now() - t1 }); continue; }
    trail.push({ lane: lane.box, present: true, rows: lane.jobs.length, status: res.status, tier: res.tier, matched: res.rows.map(r => r.key), load_ms: lane.ms, match_ms: Date.now() - t1 });
    if (res.status === 'hit') found.push({ lane, rows: res.rows });
    if (res.status === 'ambiguous') for (const c of res.candidates) candidates.push({ lane: lane.box, key: c.key, pick_id: c.pick_id, company: c.company, title: c.title, apply_url: c.apply_url, id: rowIdTokens(c).primary });
  }

  // The same requisition in several lanes is ONE hit; different requisitions are an ambiguity.
  const groupOf = r => `${r.company_id}|${rowIdTokens(r).primary}`;
  const distinct = new Set(found.map(f => groupOf(f.rows[0])));
  for (const c of candidates) distinct.add(`${c.company}|${c.id}`);
  const ms = Date.now() - t0;
  if (distinct.size > 1 || (candidates.length && !found.length)) {
    for (const f of found) candidates.push({ lane: f.lane.box, key: f.rows[0].key, pick_id: f.rows[0].pick_id, company: f.rows[0].company, title: f.rows[0].title, apply_url: f.rows[0].apply_url, id: rowIdTokens(f.rows[0]).primary });
    return { status: 'ambiguous', trail, hit: null, candidates, ms };
  }
  if (!found.length) return { status: 'none', trail, hit: null, candidates: [], ms };

  // One requisition. The first lane in precedence order that holds it supplies the row; if that row is only
  // identification (no real body), the next lane's row supplies the read.
  const ranked = found.map(f => ({ lane: f.lane, rows: rankRows(f.lane, f.rows, pipeline) }));
  const entries = ranked.map(f => ({ lane: f.lane.box, laneData: f.lane, row: f.rows[0] }));
  const readable = entries.find(e => bodyLen(e.row) >= MIN_STORE_BODY) ?? null;
  const chosen = readable ?? entries[0];
  const others = entries.filter(e => e !== chosen);
  const dup = ranked.flatMap(f => f.rows.slice(1).map(r => ({ lane: f.lane.box, key: r.key, pick_id: r.pick_id })));
  const live = livenessOf(chosen.laneData, chosen.row, nowISO);
  return {
    status: 'hit',
    trail,
    candidates: [],
    ms,
    hit: {
      lane: chosen.lane,
      row: chosen.row,
      readable: Boolean(readable),
      body_chars: bodyLen(chosen.row),
      liveness: live,
      campaign: pipeline?.[chosen.row.key] ? { state: pipeline[chosen.row.key].state, disposition: dispositionOf(pipeline[chosen.row.key].state) } : null,
      also_in: others.map(e => ({ lane: e.lane, key: e.row.key, pick_id: e.row.pick_id })),
      same_requisition_other_rows: dup,
      disagreements: disagreements(chosen, others),
    },
  };
}

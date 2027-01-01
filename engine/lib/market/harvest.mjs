/**
 * The harvest (plan 97 section 6, milestones M4.1 and M4.2): board payloads become L0 ROWS, not counts, in a shard PART file; one merge step combines
 * the parts into the lake. Built offline from the three biggest public systems (Greenhouse, Lever, Ashby) whose list endpoints carry id, title, location,
 * url and a date; the other systems join through `ROW_PARSERS` one at a time, each after a runner observation (plan 6.3).
 *
 * Rules held here: rows are public employer facts only; a posting's apply url is stored as the employer published it but earns NO link until liveness says live
 * (plan 6.6: `listed_by_api` is evidence kind, never a link by itself); every board and every row is counted on both sides; no request is made in this module
 * (the CLI fetches through lib/net-client.mjs, which checks robots.txt before every request).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { htmlToText, decodeEntities } from '../html.mjs';
import { stripEmDashes } from '../house-style.mjs';
import { openLake } from './schema.mjs';
import { eventWriter, reconcile, voidClosures, VOIDED_CLOSURES } from './events.mjs';
import { fillIdentity, applyJoins } from './identity.mjs';
import { normTitle, BOX_FOR_VERDICT } from './ingest.mjs';
import { classifyLocation, remoteSeatScope, usOfficeBesideRemote, normalizeBoardLocation } from '../geo.mjs';
import { ownAddress, workdayParts, parseIcimsList, parseJobviteList } from '../board-readers.mjs';
import { workdayReqId } from '../feeds.mjs';
import { srListRows } from '../sr-careersite.mjs';   // one definition of a SmartRecruiters list row, with the city route (re-exported below)
import { departmentText } from '../feed.mjs';
import { eightfoldName } from './eightfold-board.mjs';
import { foldPlaces } from '../rippling-feed.mjs';
import { oracleFallbackName, oracleJobUrl } from './oracle-board.mjs';
import { employerSlug, foldWorkableRows } from './workable-file.mjs';
import { nameOfHost, openBoardRows, OPEN_BOARD_SYSTEMS } from './open-boards.mjs';
import { rowsInPages } from './table-walk.mjs';
export { srListRows };

/** A readable employer name from a board token ("acme-robotics" -> "Acme Robotics"; a Workday token takes the part before its first bar). It is a placeholder: a registry or corpus name always wins (merge keeps a known name). */
export const nameFromToken = t => String(t ?? '').replace(/^eu~/, '').split('|')[0].split('~')[0].split(/[-_.]+/).filter(Boolean).map(w => (/^[a-z]/.test(w) ? w[0].toUpperCase() + w.slice(1) : w)).join(' ') || null;
/** A system whose token is a web host takes its names from a list; every other takes them from the token. */
const OWN_ADDRESS = new Set(['phenom', 'successfactors', 'teamtailor', 'recruitee', 'pinpoint', 'radancy', 'findly', 'pageup', 'dejobs', 'attrax', 'softgarden', 'homerun', 'happydance', 'nas', 'paradox', 'avature']);   // the token can be the employer's own web address
export const employerNameOf = (ats, token) => (ats === 'eightfold' ? eightfoldName(token) : ats === 'oracle' ? oracleFallbackName(token) : OWN_ADDRESS.has(ats) && ownAddress(token) ? nameOfHost(token) : null) ?? nameFromToken(ats === 'rippling' ? String(token).replace(/[-_](?:careers?|jobs?)(?:[-_](?:page|board|site))?(?:-\d+)?$/i, '') : token);
const clean = v => (v == null ? null : stripEmDashes(String(v)).replace(/\s+/g, ' ').trim() || null);
const iso = v => { if (v == null) return null; const t = typeof v === 'number' ? v : Date.parse(v); return Number.isNaN(t) ? null : new Date(t).toISOString(); };

/** Each parser: payload -> [{ id, title, department, location_raw, url, posted_at }]. Unknown shapes return null (the caller records shape_diag). */
/**
 * Whether a key the lake already holds for a Workday posting may be kept for that posting (`lake_id`): the id is a requisition id by the current rule, or
 * it appears in the posting's own address once spaces are removed (a v1 id 'JR - 118' for '.../Specialist_JR-118'). A badge the old parser took for an id
 * ('Harmon, Inc.', 'United States of America': 2,205 open keys on 2026-12-23) fits neither and is never carried, so it is not kept alive as "listed".
 */
export function storedIdFits(id, path) {
  const s = String(id ?? '').trim(); if (!s || s.startsWith('/')) return Boolean(s) && s === String(path ?? '');
  if (workdayReqId([s]) === s) return true;
  // the squeezed id must carry a digit and be found in the address's LAST segment (second review 2026-12-23: 'India' fitted '/job/India/Analyst_R7777')
  const squeezed = s.replace(/\s+/g, '').toLowerCase(); const tail = String(path ?? '').split('/').filter(Boolean).pop()?.toLowerCase() ?? '';
  // as its own token of the tail (after '_' or '-', or at its start; before '_', '-' or its end): 'R95' fits 'Dev_R95', not 'Dev_R951'
  if (!/\d/.test(squeezed)) return false;
  const esc = squeezed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); return new RegExp(`(^|[_-])${esc}($|[_-])`).test(tail);
}

/** Puts the stored key (`lake_id`) on every listed Workday posting whose address the lake holds with a fitting id (`known`: path -> id, raw and decoded). */
/** The id the lake holds for a Workday posting's address, or null. One definition: carrying a key and telling a new job from a held one must agree. */
export function lakeIdOf(known, externalPath) {
  const p = String(externalPath ?? '').match(/\/job\/[^/?#]+\/[^/?#]+/)?.[0]; if (!p || !known?.size) return null;
  return known.get(p) ?? known.get(safeDecodePath(p)) ?? known.get(safeDecodePath(p).toLowerCase()) ?? null;
}
export function keepLakeIds(data, known, c = null) {
  if (!known?.size || !Array.isArray(data?.jobPostings)) return data;
  for (const j of data.jobPostings) {
    if (!j || j.lake_id || !j.externalPath) continue;
    const id = lakeIdOf(known, j.externalPath); if (id == null) continue;
    j.lake_id = id; if (c) c.workday_lake_id_rows = (c.workday_lake_id_rows || 0) + 1;
  }
  return data;
}
function safeDecodePath(p) { try { return decodeURIComponent(p); } catch { return p; } }

export const ROW_PARSERS = {
  greenhouse: data => (data && Array.isArray(data.jobs) ? data.jobs.map(j => ({ id: j.id, title: j.title, department: (j.departments ?? [])[0]?.name ?? null,
    employer_name: j.company_name || null, location_raw: [...new Set([j.location?.name, ...(j.offices ?? []).map(o => o.name)].filter(Boolean))].join(' | '), url: j.absolute_url, posted_at: iso(j.first_published ?? j.updated_at), description: j.content ? htmlToText(decodeEntities(String(j.content))) : null })) : null),
  lever: data => (Array.isArray(data) ? data.map(j => ({ id: j.id, title: j.text, department: j.categories?.department ?? j.categories?.team ?? null,
    location_raw: [...new Set([j.categories?.location, ...(j.categories?.allLocations ?? []), j.workplaceType].filter(Boolean))].join(' | '), url: j.hostedUrl ?? j.applyUrl, posted_at: iso(j.createdAt),
    description: [j.descriptionPlain, ...(j.lists ?? []).map(l => `${l.text ?? ''}\n${htmlToText(String(l.content ?? ''))}`), j.additionalPlain].filter(Boolean).join('\n\n') || null })) : null),
  ashby: data => (data && Array.isArray(data.jobs) ? data.jobs.filter(j => j.isListed !== false).map(j => ({ id: j.id, title: j.title, department: j.department ?? j.team ?? null,
    location_raw: [...new Set([j.location, ...(j.secondaryLocations ?? []).map(s => s.location ?? s), j.isRemote ? 'Remote' : null].filter(Boolean))].join(' | '), url: j.jobUrl ?? j.applyUrl, posted_at: iso(j.publishedAt), description: j.descriptionPlain ?? (j.descriptionHtml ? htmlToText(String(j.descriptionHtml)) : null) })) : null),
};

/** Workday (CXS list): the board is POSTed 20 postings at a time; the public job URL is https://{host}/{site}{externalPath}. The posted date is a phrase ("Posted 3 Days Ago"), so it is NOT stored as a date (CLAUDE.md section 2b). */
ROW_PARSERS.workday = (data, { token } = {}) => {
  if (!data || !Array.isArray(data.jobPostings)) return null;
  const { host, site } = workdayParts(token ?? '');   // the sweep's own address rule (one definition)
  // The id is the requisition number found by RECOGNITION (the sweep's rule, workdayReqId || externalPath, engine/lib/feeds.mjs, one definition). Slot 0 of
  // bulletFields is a display field: on 138 boards it held a badge ("Posted 2 Days Ago", a subsidiary name, "1"), and every posting sharing it collapsed into one
  // key (3,017 open rows standing for many requisitions, lake-merged-50907636706, evaluation 2026-12-22). No uniqueness rule on top: a key that changed when a
  // twin appeared would close and re-open a live posting (second review); two postings that still share an id make the read a window (harvestBoard).
  // `lake_id` (a census posting whose address the lake already holds) is the stored id, verbatim, so one posting keeps one key (workday-sitemap.mjs)
  return data.jobPostings.filter(j => j && j.externalPath).map(j => ({ id: j.lake_id || workdayReqId(j.bulletFields, j.externalPath) || j.externalPath, title: j.title, department: null,
    location_raw: j.locationsText ?? null, url: j.url ?? `https://${host}/${site}${j.externalPath}`, posted_at: iso(j.postedAt), description: j.description ?? null,
    ...(j.census === true ? { census: true } : {}) }));   // a sitemap census posting (lib/market/workday-sitemap.mjs): built from the URL alone, so the merge never lets it overwrite a richer stored row
};

/** iCIMS (list pages, shape OBSERVED by the board sweep on 2,543 portals 2026-10-27 and parsed by its parseIcimsList): the payload is { pages: [html, ...], partial }. A posting's public URL is https://{token}.icims.com/jobs/{id}/job. No dates are published on the list. */
ROW_PARSERS.icims = (data, { token } = {}) => {
  if (!data || !Array.isArray(data.pages)) return null;
  const seen = new Set(); const rows = [];
  for (const html of data.pages) for (const r of parseIcimsList(html).rows) { if (seen.has(r.id)) continue; seen.add(r.id); rows.push({ id: r.id, title: r.title, department: null, location_raw: r.location ?? null, url: `https://${token}.icims.com/jobs/${r.id}/job`, posted_at: null }); }
  return rows;
};

/** Jobvite (the board's own list page, parsed by the sweep's parseJobviteList; shapes observed on 493 boards): the payload is { html, slug }. Posting URL https://jobs.jobvite.com/{slug}/job/{id}. No dates on the list. */
ROW_PARSERS.jobvite = (data, { token } = {}) => (data && typeof data.html === 'string' ? parseJobviteList(data.html, token).rows.map(r => ({ id: r.id, title: r.title, department: null, location_raw: r.location ? String(r.location).replace(/,\s*\|\s*/g, ', ') : null, url: `https://jobs.jobvite.com/${token}/job/${r.id}`, posted_at: null })) : null);

/** BambooHR (shape OBSERVED 2026-11-19 on upike.bamboohr.com/careers/list): { meta, result: [{ id, jobOpeningName, departmentLabel, location: { city, state }, atsLocation, isRemote }] }. No dates are published. */
ROW_PARSERS.bamboohr = (data, { token } = {}) => (data && Array.isArray(data.result) ? data.result.filter(j => j && j.id != null).map(j => ({ id: j.id, title: j.jobOpeningName ?? j.title, department: j.departmentLabel ?? null,
  location_raw: [...new Set([[j.location?.city, j.location?.state].filter(Boolean).join(', '), [j.atsLocation?.city, j.atsLocation?.state ?? j.atsLocation?.province, j.atsLocation?.country].filter(Boolean).join(', '), j.isRemote ? 'Remote' : null].filter(Boolean))].join(' | '),
  url: `https://${token}.bamboohr.com/careers/${j.id}`, posted_at: null })) : null);

/** Gem (shape from lib/gem-feed.mjs and the sweep's PARSE.gem; api.gem.com answers this container 403 so the first real read is a runner proof): a top-level array of { id, title, absolute_url, location: { name }, offices: [{ location: { name } }] }. */
ROW_PARSERS.gem = (data, { token } = {}) => (Array.isArray(data) ? data.filter(p => p && p.id != null).map(p => ({ id: p.id, title: p.title, department: (p.departments ?? [])[0]?.name ?? null,
  location_raw: [...new Set([p.location?.name, ...(p.offices ?? []).map(o => o.location?.name)].filter(Boolean).map(String))].join(' | '),
  url: p.absolute_url ?? `https://jobs.gem.com/${token}/${p.id}`, posted_at: iso(p.first_published_at ?? p.updated_at) })) : null);

/** Workable (v3 POST list; shape from the sweep's workableJob; Cloudflare answers this container 1015 so the first real read is a runner proof): { results: [{ shortcode, title, department, location: { city, region, country }, remote, published }] }. */
ROW_PARSERS.workable = (data, { token } = {}) => (data && Array.isArray(data.results) ? data.results.filter(j => j && (j.shortcode || j.id)).map(j => ({ id: j.shortcode || j.id, title: j.title,
  department: departmentText(j.department),
  location_raw: [...new Set([[j.location?.city, j.location?.region, j.location?.country].filter(Boolean).join(', '), j.remote || j.location?.workplace === 'remote' ? 'Remote' : null].filter(Boolean))].join(' | '),
  url: `https://apply.workable.com/${token}/j/${j.shortcode || j.id}/`, posted_at: iso(j.published ?? j.published_on) })) : null);

/** SmartRecruiters career-site list (shape OBSERVED 2026-11-19 on careers.smartrecruiters.com/WebleeTechnologies/api/groups): HTML, one <section> per city holding <li class="opening-job"><a href=".../{slug}/{id}-{words}"><h4>Title</h4>. The payload is { pages: [html, ...] }. No dates are published.
 * Since 2026-12-22 the payload may also carry `city_pages: [{ heading, html }]`: the rest of a city the groups page only sampled, read from the site's own
 * "show more" route (`/{company}/api/more?type=location&value=...&page=N`, observed 2026-12-22 on SoftwareMind and 3SBusinessCorporationInc1). Those pages are
 * bare <li> rows with no city heading, so each carries the heading of the group it expands (the same raw text the group's <h3> holds, decoded the same way), and a
 * row is taken only when its link is this company's (`token`, any letter case) and its id was not already listed: keys are "id" exactly as for a group row. */
const srDec = t => String(t).replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
ROW_PARSERS.smartrecruiters = (data, { token } = {}) => {
  if (!data || !Array.isArray(data.pages)) return null;
  const rows = []; const dec = srDec;
  for (const html of data.pages) {
    for (const sec of String(html).split(/(?=<section )/).filter(x => x.startsWith('<section'))) {
      const loc = (sec.match(/<h3[^>]*>([^<]*)<\/h3>/) ?? [])[1];
      for (const m of srListRows(sec)) {
        rows.push({ id: m.id, title: dec(m.title), department: null, location_raw: loc ? dec(loc) : null, url: m.url, posted_at: null, employment: m.employment ? dec(m.employment) : null });
      }
    }
  }
  if (Array.isArray(data.city_pages) && data.city_pages.length) {
    const listed = new Set(rows.map(r => r.id)); const own = token ?? null;
    for (const cp of data.city_pages) {
      for (const m of srListRows(cp?.html, own)) {
        if (listed.has(m.id)) continue; listed.add(m.id);
        rows.push({ id: m.id, title: dec(m.title), department: null, location_raw: cp.heading ? dec(cp.heading) : null, url: m.url, posted_at: null, employment: m.employment ? dec(m.employment) : null });
      }
    }
  }
  // Rows the lake already holds in a city whose count and newest jobs have not changed (srSameCities): confirmed as they are stored, so they carry the census mark that never overwrites a row.
  if (data.held_rows?.length) { const listed = new Set(rows.map(r => r.id)); for (const r of data.held_rows) if (!listed.has(r.id)) { listed.add(r.id); rows.push({ id: r.id, title: r.title, department: null, location_raw: r.location_raw, url: r.url, posted_at: null, employment: null, census: true }); } }
  return rows;
};

/** Eightfold (the employer's own file of job addresses, read and split by lib/market/eightfold-board.mjs): { jobs: [{ id, title, place, url }] }. No dates: the file says when a job changed, not when it was posted. */
ROW_PARSERS.eightfold = data => (data && Array.isArray(data.jobs) ? data.jobs.filter(j => j && j.id != null).map(j => ({ id: j.id, title: j.title, department: null, location_raw: j.place ?? null, url: j.url, posted_at: null })) : null);

/** Rippling (lib/rippling-feed.mjs, the reader of the daily search): a top-level array, one row per job AND place, folded to one row per job. No dates on the list. */
ROW_PARSERS.rippling = data => (Array.isArray(data) ? foldPlaces(data).map(j => ({ id: j.uuid, title: j.name, department: j.department?.label ?? null, location_raw: j.places.join(' | ') || null, url: j.url, posted_at: null })) : null);

/** Oracle (one server, its career sites folded, lib/market/oracle-board.mjs): { host, jobs: [{ id, title, posted, site, name, places }] }. One server can serve several employers, so the name comes with the row. */
ROW_PARSERS.oracle = (data, { token } = {}) => (data && Array.isArray(data.jobs) ? data.jobs.filter(j => j && j.id != null).map(j => ({ id: j.id, title: j.title, department: null, location_raw: (j.places ?? []).join(' | ') || null, url: oracleJobUrl(token, j.site, j.id), posted_at: iso(j.posted), ...(j.name ? { employer_name: j.name } : {}) })) : null);

/** Workable's own file of every open job (lib/market/workable-file.mjs): the employer comes with the row. */
ROW_PARSERS.workablefile = data => (data && Array.isArray(data.jobs) ? data.jobs.map(j => ({ id: j.id, title: j.title, department: j.department, location_raw: j.places.join(' | ') || null, url: j.url, posted_at: iso(j.date), description: j.description ?? null, employer_name: j.company, employer_id: employerSlug(j.company) })) : null);

/** Paylocity, Personio, Breezy, Recruitee, Teamtailor, Pinpoint, JazzHR and ADP: the whole board is public (lib/market/open-boards.mjs). */
for (const ats of [...OPEN_BOARD_SYSTEMS, 'adp', 'successfactors', 'radancy', 'findly', 'pageup', 'dejobs', 'attrax', 'happydance', 'nas', 'taleo', 'careerplug', 'applitrack']) ROW_PARSERS[ats] = openBoardRows(ats, iso);

/** Phenom: the rows left after the jobs behind a system the lake reads went under that system's board (lib/market/phenom-board.mjs filePhenomJobs). */
ROW_PARSERS.phenom = data => (Array.isArray(data?.shared_rows) ? data.shared_rows : null); ROW_PARSERS.paradox = ROW_PARSERS.phenom; ROW_PARSERS.avature = ROW_PARSERS.phenom;

/** The lake key of a board posting: "ats:token:id" (plan 5.4). */
/** The version of each row parser. Bump an entry when its parser changes what it reads, so a row says which reader produced it (lake integrity, docs/46 section 5). */
export const PARSER_VERSION = Object.freeze({ default: 1, workday: 3, eightfold: 2 });   // workday 2 (2026-12-22): the id is the recognised requisition number, not bulletFields slot 0; 3 (2027-01-01): of two such numbers, the one in the job's address
export const parserVersion = ats => PARSER_VERSION[ats] ?? PARSER_VERSION.default;
/** The fingerprint of one record as the parser read it (what a rebuild from raw must reproduce). */
export function recordFingerprint(ats, r) {
  return createHash('sha1').update([ats, r.id, r.title, r.location_raw, r.url, r.posted_at, r.department].map(x => x == null ? '' : String(x)).join('\u0001')).digest('hex').slice(0, 16);
}
export const boardKey = (ats, token, id) => `${ats}:${token}:${id}`;

/** A cheap fingerprint of a board's list (count plus a hash of the sorted ids), so an unchanged board is skipped next run (plan 6.2). */
export function fingerprint(rows) {
  const ids = rows.map(r => String(r.id)).sort();
  return `${ids.length}:${createHash('sha1').update(ids.join(',')).digest('hex').slice(0, 12)}`;
}

/**
 * Rows of one board into a part database. Counters on both sides: payload rows = written + dropped by reason. Returns { status, in, written, dropped, fingerprint }.
 * The location class is left for the shared gate (geo.mjs) in the merge step; this module never decides a box.
 */
export const BODY_CHARS = 5000;
/** Store one description in a part (bodies table plus the posting's body_sha). */
function storeBody(part, key, text) {
  const t = String(text).slice(0, BODY_CHARS); const sha = createHash('sha1').update(t).digest('hex');
  part.exec('CREATE TABLE IF NOT EXISTS bodies (body_sha TEXT PRIMARY KEY, gz BLOB, length INTEGER, fetched_at TEXT)');
  part.prepare('INSERT OR IGNORE INTO bodies (body_sha, gz, length, fetched_at) VALUES (?, ?, ?, ?)').run(sha, gzipSync(Buffer.from(t, 'utf8')), t.length, new Date().toISOString());
  part.prepare('UPDATE postings SET body_sha = ? WHERE key = ?').run(sha, key);
}

// The raw store (lake integrity round 5, docs/46 section 5.7): the payload a parser read is kept, gzipped, in the shard's PART file, which the workflow already uploads
// as a private per-run release asset (part-<run>-<name>.sqlite.gz). The lake keeps only an index (sha, bytes, parser version, which part holds it), never the blob, so
// the lake file does not grow and any row can be rebuilt by re-running today's parser on yesterday's bytes. A payload over RAW_MAX_BYTES is not kept and is counted.
export const RAW_MAX_BYTES = 12 * 1024 * 1024;
export function storeRaw(part, args) {
  try { return storeRawUnsafe(part, args); } catch (e) { return { stored: false, reason: 'error', error: String(e?.message ?? e).slice(0, 120) }; }   // a failed store must never lose the postings already committed
}
function storeRawUnsafe(part, { ats, token, payload, run }) {
  const text = JSON.stringify(payload ?? null);
  if (Buffer.byteLength(text) > RAW_MAX_BYTES) return { stored: false, reason: 'too_big', bytes: Buffer.byteLength(text) };
  part.exec('CREATE TABLE IF NOT EXISTS raw_payloads (board TEXT PRIMARY KEY, sha TEXT NOT NULL, gz BLOB NOT NULL, bytes INTEGER, parser_version INTEGER, at TEXT, run TEXT)');
  const sha = createHash('sha256').update(text).digest('hex'); const gz = gzipSync(Buffer.from(text, 'utf8'));
  part.prepare('INSERT OR REPLACE INTO raw_payloads (board, sha, gz, bytes, parser_version, at, run) VALUES (?, ?, ?, ?, ?, ?, ?)').run(`${ats}:${token}`, sha, gz, Buffer.byteLength(text), parserVersion(ats), run.at, run.id);
  return { stored: true, sha, bytes: Buffer.byteLength(text), gz_bytes: gz.length };
}

/**
 * Rebuild: run TODAY's parser over the raw payloads of one part file and compare with the rows that part holds. Returns counts per board kind:
 * same (record fingerprints equal), missing (the rebuild lacks a row the part has), extra (the rebuild has a row the part lacks), changed (same key, other fingerprint).
 * A diff of 0 on every counter means the stored rows are reproducible from the stored bytes.
 */
export function rebuildPart(partPath) {
  const part = openLake(partPath, { create: false, readonly: true });
  const out = { boards: 0, same: 0, missing: 0, extra: 0, changed: 0, no_raw: 0, sha_mismatch: 0, parser_changed: 0, by_board: {}, no_raw_boards: [] };
  const hasRaw = !!part.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'raw_payloads'").get();
  // boards that hold rows but no stored payload cannot be checked: counted, never silently passed (round 5 review)
  const withRows = part.prepare('SELECT DISTINCT board FROM postings').all().map(r => r.board);
  const haveRaw = new Set(hasRaw ? part.prepare('SELECT board FROM raw_payloads').all().map(r => r.board) : []);
  for (const b of withRows) if (!haveRaw.has(b)) { out.no_raw++; if (out.no_raw_boards.length < 20) out.no_raw_boards.push(b); }
  if (!hasRaw) { part.close(); return out; }
  const tmp = openLake(':memory:');
  for (const rp of part.prepare('SELECT board, sha, gz, parser_version, run, at FROM raw_payloads').iterate()) {
    const i = rp.board.indexOf(':'); const ats = rp.board.slice(0, i); const token = rp.board.slice(i + 1);
    const text = gunzipSync(rp.gz).toString('utf8');
    if (createHash('sha256').update(text).digest('hex') !== rp.sha) out.sha_mismatch++;
    if (rp.parser_version != null && rp.parser_version !== parserVersion(ats)) out.parser_changed++;   // today's parser differs from the one that read it: a diff below is then expected and is the point
    const payload = JSON.parse(text);
    tmp.exec('DELETE FROM postings');
    harvestBoard(tmp, { ats, token, payload, run: { id: rp.run, at: rp.at }, partial: payload && payload.partial === true, storeRawPayload: false });
    const want = new Map(part.prepare('SELECT key, record_fp FROM postings WHERE board = ?').all(rp.board).map(r => [r.key, r.record_fp]));
    const got = new Map(tmp.prepare('SELECT key, record_fp FROM postings').all().map(r => [r.key, r.record_fp]));
    const d = { same: 0, missing: 0, extra: 0, changed: 0 };
    for (const [k, fp] of want) { if (!got.has(k)) d.missing++; else if (got.get(k) === fp) d.same++; else d.changed++; }
    for (const k of got.keys()) if (!want.has(k)) d.extra++;
    out.boards++; for (const k of Object.keys(d)) out[k] += d[k];
    if (d.missing || d.extra || d.changed) out.by_board[rp.board] = d;
  }
  tmp.close(); part.close();
  return out;
}

export function harvestBoard(part, { ats, token, payload, run, partial = false, wantBodies = null, storeRawPayload = true }) {
  const parse = Array.isArray(payload?.shared_rows) ? p => p.shared_rows : ROW_PARSERS[ats];   // shared_rows: rows another read of ours already parsed (shared-list.mjs)
  if (!parse) return { status: 'no_row_parser', in: 0, written: 0, dropped: {}, fingerprint: null };
  const rows = parse(payload, { token });
  if (partial && rows) { part.exec('CREATE TABLE IF NOT EXISTS partial_boards (board TEXT PRIMARY KEY)'); part.prepare('INSERT OR IGNORE INTO partial_boards (board) VALUES (?)').run(`${ats}:${token}`); }
  if (rows === null) return { status: 'shape_unknown', in: 0, written: 0, dropped: {}, fingerprint: null, raw: storeRawPayload ? storeRaw(part, { ats, token, payload, run }) : null, shape_diag: Object.keys(payload ?? {}).slice(0, 12) };
  const dropped = { no_id: 0, no_title: 0, duplicate_id: 0 };
  const bodies = { written: 0, wanted_without_text: 0 };
  const seen = new Map(); const st = part.prepare(`INSERT OR REPLACE INTO postings
    (key, partition, board, employer_id, employer_name, title, title_norm, department, location_raw, location_class, box, url, apply_url, posted_at, posted_precision, first_seen, last_seen, last_listed_run, source, record_fp, parser_version)
    VALUES (?, 'default', ?, ?, ?, ?, ?, ?, ?, 'unclassified', 'unclear', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  let written = 0; let censusWritten = 0; let censusIns = null;
  part.exec('BEGIN');
  for (const r of rows) {
    if (r.id == null || r.id === '') { dropped.no_id++; continue; }
    const title = clean(r.title); if (!title) { dropped.no_title++; continue; }
    const key = boardKey(ats, token, r.id);
    if (seen.has(key)) { dropped.duplicate_id++; const u1 = clean(r.url); const us = seen.get(key); if (u1 && us.size && !us.has(u1)) dropped.duplicate_id_conflict = (dropped.duplicate_id_conflict || 0) + 1; if (u1) us.add(u1); continue; }
    seen.set(key, new Set(clean(r.url) ? [clean(r.url)] : []));
    st.run(key, `${ats}:${token}`, clean(r.employer_id) ?? token, clean(r.employer_name) ?? employerNameOf(ats, token), title, normTitle(title), clean(r.department), clean(r.location_raw), clean(r.url), clean(r.url), r.posted_at, r.posted_at ? 'exact' : null, r.seen_at ?? run.at, r.seen_at ?? run.at, run.id, ats, recordFingerprint(ats, r), parserVersion(ats));
    written++;
    // a census row (built from a sitemap URL alone) is marked, so the merge keeps a stored row's richer title, place and department; it never carries a description
    if (r.census) { if (!censusIns) { part.exec('CREATE TABLE IF NOT EXISTS census_keys (key TEXT PRIMARY KEY)'); censusIns = part.prepare('INSERT OR IGNORE INTO census_keys (key) VALUES (?)'); } censusIns.run(key); censusWritten++; continue; }
    if (wantBodies && wantBodies.has(key)) { if (r.description && String(r.description).trim().length >= 40) { storeBody(part, key, stripEmDashes(String(r.description))); bodies.written++; } else bodies.wanted_without_text++; }
  }
  part.exec('COMMIT');
  const total = dropped.no_id + dropped.no_title + dropped.duplicate_id;   // duplicate_id_conflict(_ids) describe duplicate_id, they are not more drops
  if (rows.length !== written + total) throw new Error(`harvest counter broke for ${ats}:${token}: ${rows.length} in, ${written} written, ${total} dropped`);
  const fp = fingerprint(rows.filter(r => r.id != null));
  // How this read ended, with the counts that explain a window (lake integrity, docs/46 section 2.2): complete, or a window with its reason. The merge copies it onto the board.
  // An id that stands for MANY different postings (three or more addresses), or conflicts on more than COLLAPSE_SHARE of the list (two ids at least), is the badge
  // defect: the list cannot prove it named every posting under its own key, so the read is a window and closes nothing. One requisition reposted under a second
  // address (Workday's "-1" pattern) is still listed, so the read stays complete and the conflict is only counted (second review 2026-12-22).
  let maxAddr = 0; let conflictIds = 0; for (const u of seen.values()) { if (u.size > maxAddr) maxAddr = u.size; if (u.size > 1) conflictIds++; }
  if (conflictIds) dropped.duplicate_id_conflict_ids = conflictIds;
  const collapsed = !partial && (maxAddr >= 3 || (conflictIds >= 2 && conflictIds > written * COLLAPSE_SHARE));
  if (collapsed) { part.exec('CREATE TABLE IF NOT EXISTS partial_boards (board TEXT PRIMARY KEY)'); part.prepare('INSERT OR IGNORE INTO partial_boards (board) VALUES (?)').run(`${ats}:${token}`); }
  const declared = Number.isFinite(Number(payload?.declared_total ?? payload?.declared)) && (payload?.declared_total ?? payload?.declared) != null ? Number(payload.declared_total ?? payload.declared) : null;
  const scoped = payload?.scoped_total != null && Number.isFinite(Number(payload.scoped_total)) ? Number(payload.scoped_total) : null;
  const reason = !partial && !collapsed ? (payload?.pages_owed > 0 ? 'pages_owed' : null) : collapsed ? 'duplicate_ids' : ats === 'workday' && payload?.census === true ? 'sitemap_window' : ats === 'workday' ? (scoped != null ? 'location_scope' : (declared != null && declared > 2000 ? 'list_ceiling' : 'list_ceiling_or_scope')) : ats === 'smartrecruiters' ? 'sample_cities' : 'partial_read';
  // complete_empty means the list itself was empty and declared nothing: the merge may close the whole board on it (after a second read). A list whose rows were ALL
  // dropped (no id, no title) or that declared postings it did not list is not an empty board: it is named and never closes anything (evaluation 2026-12-22).
  const state = partial || collapsed ? 'window' : written > 0 ? 'complete' : rows.length > 0 ? 'complete_unparsed' : declared ? 'complete_declared_unlisted' : 'complete_empty';
  part.exec('CREATE TABLE IF NOT EXISTS board_reads (board TEXT PRIMARY KEY, state TEXT, declared INTEGER, scoped_declared INTEGER, rows_read INTEGER, window_reason TEXT, fingerprint TEXT, at TEXT, run TEXT)');
  part.prepare('INSERT OR REPLACE INTO board_reads (board, state, declared, scoped_declared, rows_read, window_reason, fingerprint, at, run) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(`${ats}:${token}`, state, declared, scoped, written, reason, fp, run.at, run.id);
  const raw = storeRawPayload ? storeRaw(part, { ats, token, payload, run }) : null;
  return { status: 'read', in: rows.length, written, dropped, fingerprint: fp, bodies, raw, state, declared, scoped, census_written: censusWritten };
}

/** Closes a re-read board's postings the run did not list. One definition, tested for its query plan: it must search by the board index (see the note where it is used). */
/** A board read may close at most this share of the board's open rows (boards with BOARD_CLOSE_HOLD_MIN or more) unless a second read in a later run agrees. */
export const BOARD_CLOSE_HOLD_SHARE = 0.5;
export const BOARD_CLOSE_HOLD_MIN = 20;
/** Empty or gone reads of one system across one merge: above this share, or under this many boards read, the system's empty and gone reads confirm nothing. */
export const EMPTY_SUSPECT_SHARE = 0.5;
export const EMPTY_SUSPECT_MIN = 10;
// ONE where clause for the count, the close event and the close itself (round 3 review: three copies would drift and close rows with no event).
export const UNLISTED_WHERE = "board = ? AND closed_at IS NULL AND (last_listed_run IS NULL OR last_listed_run <> ?) AND +partition = 'default' AND key LIKE ? ESCAPE '\\'";
export const COUNT_UNLISTED_SQL = `SELECT COUNT(*) c FROM postings WHERE ${UNLISTED_WHERE}`;
export const CLOSE_EVENTS_SQL = `INSERT INTO events (key, at, run, kind, reason) SELECT key, ?, ?, 'closed', 'unlisted_on_complete_read' FROM postings WHERE ${UNLISTED_WHERE}`;
export const CLOSE_UNLISTED_SQL = `UPDATE postings SET closed_at = ? WHERE ${UNLISTED_WHERE}`;
/** The same close event with its reason named (an empty or gone board closes through the same where clause). */
export const CLOSE_EVENTS_WHY_SQL = `INSERT INTO events (key, at, run, kind, reason) SELECT key, ?, ?, 'closed', ? FROM postings WHERE ${UNLISTED_WHERE}`;
/** Hiring systems whose board list answers 404 or 410 only when the board itself does not exist (the token is in the API path). Such an answer is recorded
 *  as the board's read state `gone`, and the merge closes the board's rows once a second run agrees. Other systems' 404 says nothing about the board. */
/** Systems whose board list is plain JSON, so an empty list is the employer's answer and not an unrecognised page (second review 2026-12-22: the HTML readers
 *  of SmartRecruiters, iCIMS and Jobvite turn an interstitial into an empty list). Only these may close a board on an empty read. */
/** Share of a list's ids that may carry two addresses before the list counts as collapsed (see harvestBoard). */
export const COLLAPSE_SHARE = 0.05;
export const EMPTY_CLOSE_SYSTEMS = Object.freeze(['greenhouse', 'lever', 'ashby', 'gem', 'bamboohr', 'rippling', 'oracle', 'paylocity', 'personio', 'breezy', 'recruitee', 'teamtailor', 'pinpoint', 'jazzhr', 'adp', 'successfactors', 'sharedlist', 'phenom', 'radancy', 'findly', 'pageup', 'dejobs', 'attrax', 'softgarden', 'homerun', 'happydance', 'nas', 'paradox', 'avature', 'taleo', 'careerplug', 'gupy', 'traffit', 'trakstar', 'applitrack', 'herp', 'hrmos', 'manatal', 'zoho', 'hiringthing', 'talentsoft', 'comeet']);   // oracle: an unknown site also answers empty, so its reader says empty only from the server's own list of sites
// SmartRecruiters and Jobvite (2027-01-01): a board that is gone answers exactly as an invented name does (404 from the careers host; Jobvite's support page, which its reader
// turns into 404), and the job pages of 4 of 4 such boards were dead too, while a board with an EMPTY list had a live one (PSG Global Solutions). So their 404 counts here and
// their empty list still does not. Up to 26 boards (Veolia, Quest Diagnostics) with about 1,200 open jobs had been asked again with no answer on record, because nothing stored it.
export const BOARD_GONE_STATUS = Object.freeze({ greenhouse: [404, 410], lever: [404, 410], ashby: [404, 410], gem: [404, 410], smartrecruiters: [404, 410], jobvite: [404, 410], bamboohr: [404, 410, 'vendor_home'] });
/**
 * A vendor that sends the visitor of a closed account to its own front page with a 200 (2027-01-01). Control: a made-up name on bamboohr.com gets the same answer as 74 accounts of the
 * daily read did; 22 of those still had 139 open jobs here, asked for again every week. Returns 'vendor_home', or null.
 */
export function vendorHome(ats, finalUrl) {
  let u; try { u = new URL(String(finalUrl ?? '')); } catch { return null; }
  return ats === 'bamboohr' && /^(www\.)?bamboohr\.com$/.test(u.hostname) && u.pathname === '/' ? 'vendor_home' : null;
}
/** Record a "no such board" answer in the part (counted by the shard; the merge decides). Returns whether it was recorded. */
export function recordBoardGone(part, { ats, token, status, run }) {
  if (!(BOARD_GONE_STATUS[ats] ?? []).includes(status)) return false;
  part.exec('CREATE TABLE IF NOT EXISTS board_reads (board TEXT PRIMARY KEY, state TEXT, declared INTEGER, scoped_declared INTEGER, rows_read INTEGER, window_reason TEXT, fingerprint TEXT, at TEXT, run TEXT)');
  part.prepare("INSERT OR REPLACE INTO board_reads (board, state, declared, scoped_declared, rows_read, window_reason, fingerprint, at, run) VALUES (?, 'gone', NULL, NULL, 0, ?, NULL, ?, ?)").run(`${ats}:${token}`, typeof status === 'number' ? `http_${status}` : status, run.at, run.id);
  return true;
}

/**
 * Fill the runs ledger for runner runs that stamped rows before the ledger existed (lake clear ledger 2026-12-22: 273,668 open rows named 18 harvest
 * runs from 2026-11-19 to 2026-12-19 that the ledger never recorded, so no such row could have complete provenance). `lookup(numericId)` returns
 * GitHub's own record of the run ({ name, created_at, updated_at, conclusion, head_sha }) or null. A run is recorded only when GitHub knows it, it is a
 * harvest run and it finished; its engine commit is NOT known (the runner repository's sha is a different repository), so commit_sha stays null and
 * the row says where it came from. Never overwrites a run the harvest itself logged.
 */
export async function backfillRuns(db, lookup, { workflow = 'harvest' } = {}) {
  const ids = db.prepare("SELECT DISTINCT p.last_listed_run id FROM postings p LEFT JOIN runs r ON r.run_id = p.last_listed_run WHERE p.last_listed_run GLOB 'h-[0-9]*' AND r.run_id IS NULL").all().map(r => r.id);
  const ins = db.prepare("INSERT OR IGNORE INTO runs (run_id, started, finished, shards, counters, commit_sha, harvest_version) VALUES (?, ?, ?, NULL, ?, NULL, 'backfill')");
  const out = { missing: ids.length, recorded: 0, unresolved: [], not_harvest: [] };
  for (const id of ids) {
    let g = null; try { g = await lookup(id.slice(2)); } catch { g = null; }
    if (!g || !g.created_at || !g.updated_at || !g.conclusion) { out.unresolved.push(id); continue; }
    if (g.name !== workflow) { out.not_harvest.push(id); continue; }
    out.recorded += Number(ins.run(id, g.created_at, g.updated_at, JSON.stringify({ source: 'github_actions_api', workflow: g.name, conclusion: g.conclusion, runner_repository_sha: g.head_sha ?? null })).changes);
  }
  return out;
}

/**
 * Merge shard parts into the lake (plan D17: shards write parts, ONE job writes the lake). A posting already in the lake keeps its first_seen and its
 * family and facets; a posting the part lists is stamped last_seen and last_listed_run; a posting of a board the part RE-READ that the part no longer lists
 * is closed (closed_at set), never deleted. Returns counters.
 * `late`: the parts are of an earlier run whose merge failed (2026-12-30: out of memory after four hours of reading). A board that another run has read since is left as that newer read left it.
 */
export function mergeParts(lakePath, partPaths, { run, late = false }) {
  const db = openLake(lakePath);
  const counters = { parts: partPaths.length, inserted: 0, updated: 0, closed: 0, boards_reread: 0 };
  // The run is logged BEFORE any row is stamped with its id, so a part that throws halfway leaves rows whose run still resolves (second review).
  const engineSha = (() => { try { return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null; } catch { return null; } })();   // the engine's own commit, never the runner repository's GITHUB_SHA
  db.prepare('INSERT OR REPLACE INTO runs (run_id, started, finished, shards, counters, commit_sha, harvest_version) VALUES (?, ?, NULL, ?, ?, ?, ?)').run(run.id, run.at, partPaths.length, '{}', engineSha, 'harvest-2');
  // The recorded repair runs BEFORE this run's reads are merged, so a voided closure that this run's complete read leaves out is closed by that read
  // (run 51279716057 ran it after, and reopened 341 rows its own reads had left out; the settle step inside closes those).
  counters.closures_voided = voidClosures(db, VOIDED_CLOSURES, { at: run.at, run: run.id });
  // Empty and gone reads per system across ALL parts of this merge (second review 2026-12-22: judged per part, a small part never tripped the suspension).
  const sysReads = new Map();
  for (const pp of partPaths) {
    const pr = openLake(pp, { create: false, readonly: true });
    try { if (pr.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'board_reads'").get()) for (const r of pr.prepare("SELECT substr(board, 1, instr(board, ':') - 1) ats, COUNT(*) n, SUM(state IN ('complete_empty', 'gone')) e FROM board_reads GROUP BY 1").all()) { const t = sysReads.get(r.ats) ?? { n: 0, e: 0 }; t.n += Number(r.n); t.e += Number(r.e); sysReads.set(r.ats, t); } } finally { pr.close(); }
  }
  // A system may close an empty or gone board in this merge only when it is one whose list is plain JSON (an HTML reader turns an interstitial into an
  // empty list), at least EMPTY_SUSPECT_MIN of its boards were read, and no more than EMPTY_SUSPECT_SHARE of them read empty or gone. Otherwise the reads
  // still place holds, and nothing is confirmed.
  const enough = t => t.n >= EMPTY_SUSPECT_MIN && t.e <= t.n * EMPTY_SUSPECT_SHARE;
  const emptyMayConfirm = new Map([...sysReads].map(([a, t]) => [a, EMPTY_CLOSE_SYSTEMS.includes(a) && enough(t)]));
  const goneMayConfirm = new Map([...sysReads].map(([a, t]) => [a, Boolean(BOARD_GONE_STATUS[a]) && enough(t)]));   // "no such board" is a clear answer on an HTML system too
  for (const [a, t] of sysReads) if (t.e && !emptyMayConfirm.get(a)) (counters.empty_close_suspended ??= {})[a] = { reads: t.n, empty_or_gone: t.e, why: !EMPTY_CLOSE_SYSTEMS.includes(a) ? 'not_a_json_list_system' : t.n < EMPTY_SUSPECT_MIN ? 'too_few_reads_in_run' : 'most_boards_empty' };
  const prevRead = db.prepare('SELECT last_read_run r FROM boards WHERE board = ?');
  for (const pp of partPaths) {
    const part = openLake(pp, { create: false, readonly: true });
    const partialSet = new Set(part.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'partial_boards'").all().length ? part.prepare('SELECT board FROM partial_boards').all().map(r => r.board) : []);
    const hasReads = late && part.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'board_reads'").get(); const readSince = db.prepare('SELECT 1 x FROM boards WHERE board = ? AND last_read_at > ? AND last_read_run IS NOT ?');
    const passed = new Set(hasReads ? part.prepare('SELECT board, at FROM board_reads').all().filter(r => readSince.get(r.board, r.at, run.id)).map(r => r.board) : []); if (late) counters.boards_read_since = (counters.boards_read_since || 0) + passed.size;
    const boards = part.prepare('SELECT DISTINCT board FROM postings').all().map(r => r.board).filter(b => !passed.has(b));
    counters.partial_boards = (counters.partial_boards || 0) + partialSet.size;
    counters.boards_reread += boards.length;
    const rows = part.prepare('SELECT * FROM postings').iterate();   // read once, below, from a file nothing writes to
    if (part.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'board_attempts'").get()) {
      db.exec('CREATE TABLE IF NOT EXISTS board_attempts (board TEXT PRIMARY KEY, at TEXT)');
      const ins = db.prepare('INSERT OR REPLACE INTO board_attempts (board, at) VALUES (?, ?)'); db.exec('BEGIN'); for (const a of part.prepare('SELECT board, at FROM board_attempts').all()) ins.run(a.board, a.at); db.exec('COMMIT');
    }
    // What the employer says about reading its career site (workday-shared.mjs siteSays), kept on the board.
    if (part.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'board_robots'").get()) {
      const put = db.prepare('UPDATE boards SET robots = ? WHERE board = ?');
      for (const x of part.prepare('SELECT board, verdict FROM board_robots').all()) counters.board_robots = (counters.board_robots || 0) + Number(put.run(x.verdict, x.board).changes);
    }
    if (part.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'host_cooldowns'").get()) {
      db.exec('CREATE TABLE IF NOT EXISTS host_cooldowns (key TEXT PRIMARY KEY, until TEXT, said TEXT)');
      const cur = db.prepare('SELECT until FROM host_cooldowns WHERE key = ?'); const put = db.prepare('INSERT OR REPLACE INTO host_cooldowns (key, until, said) VALUES (?, ?, ?)');
      for (const h of part.prepare('SELECT key, until, said FROM host_cooldowns').all()) { const old = cur.get(h.key); if (!old || old.until < h.until || String(h.said ?? '').startsWith('cleared')) put.run(h.key, h.until, h.said); }   // the later cooldown wins, except an answered probe, which ends the wait it answered
    }
    if (part.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'bodies'").get()) {
      const ib = db.prepare('INSERT OR IGNORE INTO bodies (body_sha, gz, length, fetched_at) VALUES (?, ?, ?, ?)'); db.exec('BEGIN');
      for (const b of part.prepare('SELECT body_sha, gz, length, fetched_at FROM bodies').iterate()) { counters.bodies_merged = (counters.bodies_merged || 0) + Number(ib.run(b.body_sha, b.gz, b.length, b.fetched_at).changes); }
      db.exec('COMMIT');
    }
    db.exec('BEGIN');
    const settledBy = { get: k => db.prepare("SELECT 1 x FROM facets WHERE key = ? AND facet = 'settled_by'").get(k) }; const resetFacet = db.prepare("DELETE FROM facets WHERE key = ? AND facet = 'settled_by'");
    // In a lake with no corpus row (the public one) nothing but list text ever decided a place, so every place is this harvest's own and no per-row mark is needed.
    const allFromText = !db.prepare('SELECT 1 x FROM postings WHERE board IS NULL LIMIT 1').get();
    const ev = eventWriter(db);
    const get = db.prepare('SELECT closed_at, title, title_norm, department, url, first_seen, family, family_conf, body_sha, box, location_class, city, location_raw, partition, employer_id, employer_name, posted_at, posted_precision, record_fp FROM postings WHERE key = ?');
    // Census rows (a Workday sitemap census: title from the URL tail, place from the slug) never overwrite what a stored row already says (docs/46 "Workday sitemap census")
    const censusGet = part.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'census_keys'").get() ? part.prepare('SELECT 1 x FROM census_keys WHERE key = ?') : null;
    const CENSUS_KEEPS = ['title', 'title_norm', 'department', 'location_raw'];
    const put = db.prepare(`INSERT OR REPLACE INTO postings (key, partition, board, employer_id, employer_name, title, title_norm, department, location_raw, location_class, box, city, url, apply_url,
      posted_at, posted_precision, first_seen, last_seen, last_listed_run, closed_at, family, family_conf, body_sha, source, record_fp, parser_version) VALUES (@key, 'default', @board, @employer_id, @employer_name, @title, @title_norm, @department,
      @location_raw, @location_class, @box, @city, @url, @apply_url, @posted_at, @posted_precision, @first_seen, @last_seen, @last_listed_run, NULL, @family, @family_conf, @body_sha, @source, @record_fp, @parser_version)`);
    for (const r of rows) {
      if (passed.has(r.board)) { counters.rows_read_since = (counters.rows_read_since || 0) + 1; continue; }
      const old = get.get(r.key);
      if (old?.partition === 'extended') { counters.skipped_extended = (counters.skipped_extended || 0) + 1; continue; } // a key held in the isolated extended partition never moves
      const keep = ['key', 'board', 'employer_id', 'employer_name', 'title', 'title_norm', 'department', 'location_raw', 'url', 'apply_url', 'posted_at', 'posted_precision', 'last_seen', 'last_listed_run', 'source', 'body_sha', 'record_fp', 'parser_version'];
      const params = Object.fromEntries(keep.map(k => [k, r[k] ?? null]));
      params.employer_name = old?.employer_name && !/^Unnamed employer/.test(old.employer_name) ? old.employer_name : params.employer_name ?? old?.employer_name; params.employer_id = old?.employer_id && old.employer_id !== old.board ? old.employer_id : params.employer_id;
      params.posted_at = r.posted_at ?? old?.posted_at ?? null; params.posted_precision = r.posted_at ? r.posted_precision : (old?.posted_precision ?? null);
      const census = !!(censusGet && censusGet.get(r.key));
      if (census) {
        counters.census_rows = (counters.census_rows || 0) + 1;
        if (old) {   // the lossy URL text never replaces a stored value (an empty stored value takes the census text, silently); the row still counts as listed
          for (const f of CENSUS_KEEPS) params[f] = old[f] ?? params[f];
          params.record_fp = old.record_fp ?? params.record_fp; counters.census_kept_stored = (counters.census_kept_stored || 0) + 1;
        } else counters.census_inserted = (counters.census_inserted || 0) + 1;
      }
      put.run({ ...params, first_seen: old?.first_seen ?? r.first_seen, family: old?.family ?? null, family_conf: old?.family_conf ?? null, body_sha: params.body_sha ?? old?.body_sha ?? null,
        ...(old && old.location_raw !== params.location_raw && ((allFromText && old.location_raw != null) || settledBy.get(r.key)) ? (resetFacet.run(r.key), { box: r.box, location_class: r.location_class, city: null }) : { box: old?.box && old.box !== 'unclear' ? old.box : r.box, location_class: old?.location_class ?? r.location_class, city: old?.city ?? null }) });   // only a verdict THIS harvest settled from list text is forgotten when that text changes; a published row's verdict (it can come from the description) is never touched
      if (!old) ev.add(r.key, r.first_seen ?? run.at, run.id, 'first_seen');
      else {
        if (old.closed_at) { ev.add(r.key, run.at, run.id, 'reopened', { reason: 'listed_again' }); counters.reopened_events = (counters.reopened_events || 0) + 1; }
        for (const f of ['title', 'url', 'location_raw']) { if (census && CENSUS_KEEPS.includes(f)) continue; if ((old[f] ?? null) !== (params[f] ?? null)) { ev.add(r.key, run.at, run.id, 'changed', { field: f, old: old[f], next: params[f] }); counters.changed_events = (counters.changed_events || 0) + 1; } }
      }
      if (old) counters.updated++; else counters.inserted++;
    }
    const holdGet = db.prepare('SELECT run FROM close_holds WHERE board = ?'); const holdPut = db.prepare('INSERT OR REPLACE INTO close_holds (board, run, at, would_close, open) VALUES (?, ?, ?, ?, ?)');
    const holdDel = db.prepare('DELETE FROM close_holds WHERE board = ?');
    const openOn = db.prepare("SELECT COUNT(*) c FROM postings WHERE board = ? AND closed_at IS NULL AND +partition = 'default' AND key LIKE ? ESCAPE '\\'");
    const wouldClose = db.prepare(COUNT_UNLISTED_SQL);
    const evClose = db.prepare(CLOSE_EVENTS_SQL); const evCloseWhy = db.prepare(CLOSE_EVENTS_WHY_SQL);
    const upd = db.prepare(CLOSE_UNLISTED_SQL);   // `+partition` keeps the planner on the board index: with the plain test it chose the (partition, box) index and scanned every default row once per board (merge 68 s for 500 boards on a 1M-row lake, 5300 s for 17,557 boards, 2026-12-18)
    // A board read only in part (a Workday board over the endpoint's 2,000-result ceiling) lists a window of its postings: the unlisted ones are NOT closed (red team 2026-11-19).
    // A read that would close more than half of a board's open rows (20 or more) is held until a SECOND read in a later run agrees (second review,
    // 2026-12-20): one bad read, a throttled page or a list that ended early, must not close a board's postings on its own. Counted, never silent.
    const heldBoards = new Set();
    for (const b of boards.filter(x => !partialSet.has(x))) {
      const like = `${b.replace(/[%_\\]/g, m => '\\' + m)}:%`;   // only keys of the harvest's own ats:token:id form
      const open = Number(openOn.get(b, like).c); const n = Number(wouldClose.get(b, run.id, like).c);
      if (open >= BOARD_CLOSE_HOLD_MIN && n > open * BOARD_CLOSE_HOLD_SHARE) {
        const held = holdGet.get(b);
        // only the board's immediately previous read can be the agreeing one (second review 2026-12-22: a hold of any age confirmed)
        if (!held || held.run === run.id || held.run !== prevRead.get(b)?.r) { holdPut.run(b, run.id, run.at, n, open); heldBoards.add(b); counters.close_held_boards = (counters.close_held_boards || 0) + 1; counters.close_held_rows = (counters.close_held_rows || 0) + n; continue; }
        counters.close_confirmed_boards = (counters.close_confirmed_boards || 0) + 1;
      }
      holdDel.run(b);
      const evN = Number(evClose.run(run.at, run.id, b, run.id, like).changes); const closedN = Number(upd.run(run.at, b, run.id, like).changes);
      if (evN !== closedN) counters.close_event_mismatch = (counters.close_event_mismatch || 0) + 1;   // a counter on both sides: events written must equal rows closed
      counters.closed += closedN;
    }
    // A board whose COMPLETE read listed nothing (the employer took every posting down), or whose list answered "no such board" (BOARD_GONE_STATUS), has no
    // rows in the part, so the loop above never saw it and its open rows stayed open for ever (lake integrity evaluation 2026-12-22: every correctly gone
    // sampled row of Ashby, BambooHR, Gem and Lever sat on such a board; 4,416 open rows on 989 empty boards). An empty or gone read closes the whole board,
    // so it ALWAYS waits for a second read in a later run that agrees, whatever the board's size (one glitchy empty answer must never close a board).
    if (part.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'board_reads'").get()) {
      const listed = new Set(boards);
      const holdKey = (kind, b) => `${kind}|${b}`;   // empty and gone holds live beside the share hold under their own key: a hold confirms only its own kind
      for (const br of part.prepare('SELECT board, state FROM board_reads').all()) {
        if (passed.has(br.board)) continue;
        if (!['complete_empty', 'gone'].includes(br.state) || listed.has(br.board) || partialSet.has(br.board)) { holdDel.run(holdKey('empty', br.board)); holdDel.run(holdKey('gone', br.board)); continue; }   // any read that listed rows, a window, or an unparsed list ends an empty or gone hold
        const like = `${br.board.replace(/[%_\\]/g, m => '\\' + m)}:%`;
        const kind = br.state === 'gone' ? 'gone' : 'empty'; const other = kind === 'gone' ? 'empty' : 'gone'; holdDel.run(holdKey(other, br.board));
        const n = Number(wouldClose.get(br.board, run.id, like).c); if (!n) { holdDel.run(holdKey(kind, br.board)); continue; }
        const held = holdGet.get(holdKey(kind, br.board)); const ats = br.board.slice(0, br.board.indexOf(':'));
        // a run whose system may not confirm (not a JSON list, too few boards read, most boards empty) neither places nor refreshes a hold: its read is not evidence,
        // so it can be neither the first nor the second of two agreeing reads (second review 2026-12-22), and the board is not labelled held for ever
        if (!(kind === 'gone' ? goneMayConfirm : emptyMayConfirm).get(ats)) { holdDel.run(holdKey(kind, br.board)); counters.empty_reads_not_evidence = (counters.empty_reads_not_evidence || 0) + 1; continue; }
        if (!held || held.run === run.id || held.run !== prevRead.get(br.board)?.r) { holdPut.run(holdKey(kind, br.board), run.id, run.at, n, n); heldBoards.add(br.board); counters[`${kind}_held_boards`] = (counters[`${kind}_held_boards`] || 0) + 1; counters[`${kind}_held_rows`] = (counters[`${kind}_held_rows`] || 0) + n; continue; }
        holdDel.run(holdKey(kind, br.board)); holdDel.run(br.board);
        const evN = Number(evCloseWhy.run(run.at, run.id, kind === 'gone' ? 'board_gone_confirmed' : 'board_empty_confirmed', br.board, run.id, like).changes); const closedN = Number(upd.run(run.at, br.board, run.id, like).changes);
        if (evN !== closedN) counters.close_event_mismatch = (counters.close_event_mismatch || 0) + 1;
        counters[`${kind}_closed_boards`] = (counters[`${kind}_closed_boards`] || 0) + 1; counters[`${kind}_closed_rows`] = (counters[`${kind}_closed_rows`] || 0) + closedN; counters.closed += closedN;
      }
    }
    // The raw store's index: which part asset holds each board's last payload (the blob stays in that asset, the lake gets only the pointer).
    if (part.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'raw_payloads'").get()) {
      const holder = pp.replace(/^.*\//, '').replace(/\.gz$/, '').replace(/\.sqlite$/, '') + '.sqlite.gz';   // the file's own name: the workflow downloads and gunzips it under the asset's name
      // a board read in this part with no stored payload (too big, error) must not keep an older index row that points at older bytes
      if (part.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'board_reads'").get()) {
        const delRi = db.prepare('DELETE FROM raw_index WHERE board = ?'); const have = new Set(part.prepare('SELECT board FROM raw_payloads').all().map(r => r.board));
        for (const x of part.prepare('SELECT board FROM board_reads').all()) if (!have.has(x.board) && !passed.has(x.board)) { if (Number(delRi.run(x.board).changes)) counters.raw_index_dropped = (counters.raw_index_dropped || 0) + 1; }
      }
      const ri = db.prepare('INSERT OR REPLACE INTO raw_index (board, sha, bytes, parser_version, run, at, holder) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const x of part.prepare('SELECT board, sha, bytes, parser_version, run, at FROM raw_payloads').all()) { if (passed.has(x.board)) continue; ri.run(x.board, x.sha, x.bytes, x.parser_version, x.run, x.at, holder); counters.raw_indexed = (counters.raw_indexed || 0) + 1; counters.raw_bytes = (counters.raw_bytes || 0) + Number(x.bytes ?? 0); }
    }
    // How each board's read ended, copied onto the board, with the counts that explain a window; a board whose close was held says held (provenance, lake integrity round 2).
    if (part.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'board_reads'").get()) {
      const addB = db.prepare("INSERT OR IGNORE INTO boards (board, ats, token, status) VALUES (?, ?, ?, 'read')");
      const setB = db.prepare("UPDATE boards SET last_read_state = ?, declared = ?, scoped_declared = ?, rows_read = ?, window_reason = ?, fingerprint = ?, last_read_at = CASE WHEN last_read_at IS NULL OR ? > last_read_at THEN ? ELSE last_read_at END, last_read_run = CASE WHEN ? = 'sitemap_window' AND EXISTS (SELECT 1 FROM close_holds h WHERE h.board = boards.board) THEN last_read_run ELSE ? END, status = CASE WHEN ? > 0 THEN 'read' ELSE status END WHERE board = ?");   // a site list closes nothing, so it neither confirms nor breaks a close that waits for its second agreeing read (review 2026-12-27)
      for (const br of part.prepare('SELECT * FROM board_reads').all()) {
        if (passed.has(br.board)) continue;
        const i = br.board.indexOf(':'); if (br.state !== 'gone') counters.boards_state_added = (counters.boards_state_added || 0) + Number(addB.run(br.board, br.board.slice(0, i), br.board.slice(i + 1)).changes);   // a board that answered "no such board" is never added as read
        const held = heldBoards.has(br.board);
        setB.run(held ? 'held' : br.state, br.declared, br.scoped_declared, br.rows_read, held ? 'close_held_for_second_read' : br.window_reason, br.fingerprint, br.at, br.at, br.window_reason ?? '', br.run, br.rows_read ?? 0, br.board);   // a read that landed rows ends a stale not_found or empty status; an older harvest time never overwrites a newer sweep time
        counters.boards_state_written = (counters.boards_state_written || 0) + 1;
        const k = held ? 'held' : br.state; (counters.board_states ??= {})[k] = (counters.board_states[k] || 0) + 1;
      }
    }
    confirmByCount(db, part, { run, counters, held: new Set([...heldBoards, ...passed]) });
    db.exec('COMMIT');
    part.close();
  }
  counters.workable_folded = foldWorkableRows(db, { run: run.id, at: run.at }).folded;   // one row per job: the file of every Workable job stands for the employers' own boards
  counters.events_reconciled = reconcile(db, { at: run.at, run: run.id });   // a path that forgot an event is counted here, not silent
  counters.identity_filled = fillIdentity(db).filled; counters.joins = applyJoins(db, { run: run.id, at: run.at });   // same-employer joins only, as events; matches must be 0
  // The run itself: the runner's commit and the version of the harvest, so a row's run id resolves to something (provenance).
  db.prepare('UPDATE runs SET finished = ?, counters = ? WHERE run_id = ?').run(new Date().toISOString(), JSON.stringify(counters), run.id);
  counters.runs_logged = 1;
  db.close();
  return counters;
}

/**
 * A BOARD WHOSE COUNT AGREES IS CONFIRMED (2026-12-30). A Workday list is newest first and says how many jobs it has. When a read took every new job from the top, down to a page
 * the lake already held whole, and the board then holds exactly the number the employer states, no job of it closed: each is confirmed without its pages being read again. Equal
 * counts are not equal sets (docs/46), so this CLOSES nothing, and the shard still reads the whole board every WHOLE_DAYS. Counted here, after the rows landed, never in the shard:
 * only the lake knows what the board holds in the end. A board with a close waiting for its second read is left alone.
 */
export function confirmByCount(db, part, { run, counters, held = new Set() }) {
  if (!part.prepare("SELECT 1 x FROM sqlite_master WHERE type = 'table' AND name = 'count_reads'").get()) return;
  const open = db.prepare("SELECT COUNT(*) n FROM postings WHERE board = ? AND closed_at IS NULL AND partition = 'default'"); const hold = db.prepare('SELECT 1 x FROM close_holds WHERE board = ?');
  const rows = db.prepare("UPDATE postings SET last_seen = MAX(last_seen, ?), last_listed_run = ? WHERE board = ? AND closed_at IS NULL AND partition = 'default' AND last_listed_run IS NOT ?");
  const board = db.prepare("UPDATE boards SET last_read_state = 'complete', window_reason = NULL, rows_read = ?, last_read_run = ? WHERE board = ?");
  for (const r of part.prepare('SELECT board, total, at FROM count_reads').all()) {
    const n = Number(open.get(r.board).n);
    if (!(r.total > 0) || n !== Number(r.total) || held.has(r.board) || hold.get(r.board)) { counters.count_differs_boards = (counters.count_differs_boards || 0) + 1; continue; }
    counters.count_confirmed_rows = (counters.count_confirmed_rows || 0) + Number(rows.run(r.at, run.id, r.board, run.id).changes); board.run(n, run.id, r.board);
    counters.count_confirmed_boards = (counters.count_confirmed_boards || 0) + 1;
  }
}

/** Every harvested row's place back to undecided, so the next settle judges it against the box THIS repository loads. A client's own rows (no board) keep theirs. */
export function blankPlaces(db) {
  return Number(db.prepare("UPDATE postings SET box = 'unclear', location_class = 'unclassified', city = NULL WHERE board IS NOT NULL AND partition = 'default'").run().changes);
}

/**
 * Location settlement (plan 97 6.6): harvested rows arrive with box 'unclear'. The shared commute-box classifier (geo.mjs, the one definition) reads each row's own
 * location text: a place inside the box becomes 'normal', a place outside it 'out', a posting that says United States remote 'remote' (the Explorer still treats a
 * remote row as a remote seat only through the view's own gates). Anything the text does not decide stays 'unclear'. No row moves into the box without a named place.
 * Returns counters on both sides: examined = normal + remote + out + still_unclear. `marks: false` writes no `settled_by` facet: in the public lake every row is
 * settled this way, so a million marks would say nothing and double the file. `rejudge: true` first puts every harvested
 * row's place back to undecided: a downloaded lake was judged against another repository's box, and a verdict that is not 'unclear' is otherwise kept.
 */
export function settleLocations(lakePath, { marks = true, rejudge = false } = {}) {
  const db = openLake(lakePath);
  const c = { ...(rejudge ? { places_blanked: blankPlaces(db) } : {}), examined: 0, normal: 0, remote: 0, out: 0, still_unclear: 0 };
  const upd = db.prepare('UPDATE postings SET box = ?, location_class = ?, city = ? WHERE key = ?');
  const mark = db.prepare("INSERT OR REPLACE INTO facets (key, facet, value, confidence, evidence, extractor) VALUES (?, 'settled_by', 'list_text', 1, ?, 'harvest-settle-v1')");
  // One judgement per distinct text: the verdict reads nothing but the text, and a million postings share far fewer places (2026-12-25: a whole lake took over ten minutes).
  const judged = new Map();
  const judge = text => {
    let v = judged.get(text); if (v) return v;
    const g = classifyLocation(normalizeBoardLocation(text));   // iCIMS 'US-NY-Bronx' and a bare state code are readable places; the row's stored text is not changed
    const inbox = BOX_FOR_VERDICT[g.verdict] === 'normal';
    const scope = inbox ? null : remoteSeatScope(text);
    let box = BOX_FOR_VERDICT[g.verdict] ?? 'unclear'; let cls = g.verdict ?? 'ambiguous';
    if (!inbox && scope === 'us') { box = 'remote'; cls = 'remote'; }
    // a bare Remote beside a United States office and no foreign office is a remote seat of a US employer (decision 2026-11-14): a weaker signal, tagged so it never enters the apply band on its own
    else if (!inbox && scope === 'plain' && usOfficeBesideRemote(text)) { box = 'remote'; cls = 'remote_us_office'; }
    else if (!inbox && (scope === 'plain')) { box = 'unclear'; cls = 'remote_country_unstated'; }
    v = { box, cls, city: g.matched?.[0] ?? null }; judged.set(text, v); return v;
  };
  db.exec('BEGIN');
  for (const r of rowsInPages(db, 'key, location_raw', "partition = 'default' AND box = 'unclear' AND location_class IN ('unclassified', 'ambiguous', 'remote_country_unstated')")) {
    c.examined++;
    const { box, cls, city } = judge(r.location_raw ?? '');
    upd.run(box, cls, city, r.key); if (marks) mark.run(r.key, r.location_raw ?? '');
    if (box === 'normal') c.normal++; else if (box === 'remote') c.remote++; else if (box === 'out') c.out++; else c.still_unclear++;
  }
  db.exec('COMMIT');
  // rows harvested before names were filled: a readable placeholder from the board token (a registry or corpus name is never overwritten: only NULL names are filled)
  const nameless = db.prepare("SELECT DISTINCT employer_id FROM postings WHERE employer_name IS NULL AND employer_id IS NOT NULL").all();
  const setName = db.prepare("UPDATE postings SET employer_name = ? WHERE employer_id = ? AND employer_name IS NULL");
  db.exec('BEGIN'); c.names_filled = 0; for (const r of nameless) { const n = nameFromToken(r.employer_id); if (n) { c.names_filled += Number(setName.run(n, r.employer_id).changes); } } db.exec('COMMIT');
  if (c.examined !== c.normal + c.remote + c.out + c.still_unclear) throw new Error('settlement counter broke');
  db.close();
  return c;
}

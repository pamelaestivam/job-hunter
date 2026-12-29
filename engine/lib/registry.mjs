/**
 * The one place the employer registry is read for a scout-shaped process.
 *
 * Two files exist:
 *
 *   engine/registry/companies.json            employers with a real office inside her commute box
 *   engine/registry/extended-companies.json   employers whose Bay Area office is ONLY in the extended
 *                                             box (San Francisco and the north Peninsula)
 *
 * The coach, 2026-10-12: "We need the tier 1 and 2 that have offices only in SF included."
 *
 * The second file exists because the first cannot hold them: the registry's own invariant is that
 * every employer declares an in-box site, and an SF-only employer has none. Relaxing that
 * invariant would put SF employers in front of every consumer of companies.json (coverage, census,
 * the KPI board, the box inventory, the digest), none of which has heard of an extended box. That
 * is the same reason the extended corpus is a separate directory, and the same fix: a separate file
 * makes the default registry byte-identical by construction.
 *
 * A third file, remote-companies.json, holds employers that exist only for the remote search (plan 93), and
 * remote-evidence.json and notable-lists.json feed the remote entry rule in lib/remote-criteria.mjs.
 *
 * Plan 94 action 11: THIS module is the one answer to "which employers does each box read, and why".
 * employersForBox(box) lists them with their source file and reason, explain(id) says why one employer is or
 * is not read in each box, loadCoreRegistry() / loadExtendedRegistry() give the whole file to the tools that
 * report on or promote into it, and isMergedRow() is the one test for a row read under another employer's name.
 * gate.mjs checkRegistryHasOneHome fails the build for any other module that opens a registry file.
 *
 * The box is a property of the PROCESS, chosen in lib/geo.mjs (CLAUDE.md gate 3, one definition),
 * so this module imports BOX_MODE and never reads the environment itself. In the normal box this
 * function returns exactly what readFile + JSON.parse of companies.json always returned.
 */

import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOX_MODE } from './geo.mjs';
import { remoteBasis } from './remote-criteria.mjs';
import { reportShape } from './loaders.mjs';
import { LANES } from './lanes.mjs';

const REGISTRY_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'registry');

export const CORE_REGISTRY_PATH = join(REGISTRY_DIR, 'companies.json');
export const EXTENDED_REGISTRY_PATH = join(REGISTRY_DIR, 'extended-companies.json');
export const REMOTE_EVIDENCE_PATH = join(REGISTRY_DIR, 'remote-evidence.json');
export const NOTABLE_LISTS_PATH = join(REGISTRY_DIR, 'notable-lists.json');
export const REMOTE_ONLY_REGISTRY_PATH = join(REGISTRY_DIR, 'remote-companies.json');

/**
 * A row that has been merged into another employer's row (HPE took Juniper, ServiceNow took Moveworks). It stays in the
 * registry so the fact that we watch the employer is kept, and it is never fetched: its postings arrive under the acquirer.
 * ONE definition (plan 94 action 11). Before it, scout tested `merged_into`, census and the remote entry rule tested
 * `ats === 'merged'`; the two spellings agree on every row (a test asserts it), so the predicate is both.
 */
export const isMergedRow = c => Boolean(c?.merged_into) || c?.ats === 'merged';

/** The registry file's rows are checked against what their readers need (lib/loaders.mjs, one definition); a problem is named on stderr, the value is returned as written. */
const checked = (doc, path) => { reportShape('registry', doc, { label: path }); return doc; };

async function readRegistryFile(path, fallback) {
  try { return checked(JSON.parse(await readFile(path, 'utf8')), path); } catch (e) { if (fallback !== undefined && e?.code === 'ENOENT') return fallback; throw e; }
}

/**
 * The whole of companies.json, the in-box registry, as the file holds it. It is NOT box-aware: a tool that reports on, audits or
 * promotes into the normal registry (census, coverage, the promotion tools) asks for this rather than naming the file. A process
 * that SEARCHES asks loadRegistry() or employersForBox() instead, which know the box.
 */
export async function loadCoreRegistry(fallback, path = CORE_REGISTRY_PATH) { return readRegistryFile(path, fallback); }
/** The synchronous form of loadCoreRegistry, for the one reader that cannot be async (top20-pool's poolContext). */
export function loadCoreRegistrySync(fallback, path = CORE_REGISTRY_PATH) {
  try { return checked(JSON.parse(readFileSync(path, 'utf8')), path); } catch (e) { if (fallback !== undefined && e?.code === 'ENOENT') return fallback; throw e; }
}
/** The whole of extended-companies.json (the San Francisco only employers), as the file holds it. Not box-aware; see loadCoreRegistry. */
export async function loadExtendedRegistry(fallback, path = EXTENDED_REGISTRY_PATH) { return readRegistryFile(path, fallback); }

/** Every row of the three registry files, each file in its own order: for a tool that asks "do we already know this employer's board", whatever the box. A missing file gives no rows. */
export async function loadEveryRegisteredCompany() {
  const docs = await Promise.all([loadCoreRegistry({ companies: [] }), loadExtendedRegistry({ companies: [] }), readRegistryFile(REMOTE_ONLY_REGISTRY_PATH, { companies: [] })]);
  return docs.flatMap(d => d.companies ?? []);
}

/**
 * The one link a person opens for a feedless employer and one search phrase, or null when the row names no address at all. The sweep and the
 * re-render both build their links here; one row with neither field used to crash the whole run (2026-12-26).
 */
export function manualSearchUrl(company, q) {
  const at = company?.search_template ?? company?.careers_url;
  return at ? at.replace('{q}', encodeURIComponent(q)) : null;
}

/**
 * The employers the remote box reads: tier 1 and 2 (the coach, 2026-10-22: "top or high tier"), on a board
 * that is fetched WHOLE.
 *
 * That second condition is a limit of the first version and it is named, not hidden. The
 * Apple/TikTok/Amazon search APIs and the Intuit/AMD style sitemap readers scope their request to her
 * commute box (a location filter or a URL-slug place filter), so their remote postings are never
 * returned and a remote run would report them as empty. (Workday was in that list until 2026-10-24,
 * when its facet was dropped for the remote run; see remoteRegistry.) Greenhouse, Lever, Ashby, Workable,
 * SmartRecruiters and Eightfold return the whole board, so a remote posting there is simply a row.
 * `remote_unread` lists who is left out, so the table can say so.
 */
export const REMOTE_READABLE_ATS = ['greenhouse', 'lever', 'ashby', 'workable', 'smartrecruiters', 'eightfold', 'workday', 'bamboohr', 'gem', 'rippling', 'embedded', 'jobxml'];
/**
 * Can the remote run read this employer's board? A whole-board system, or an httpjson row whose descriptor DECLARES the location filter
 * `client_side`: its request carries no location, so the whole board comes back and lib/geo.mjs decides (plan 93 phase 11; observed
 * 2026-11-14: Amazon's search.json query has no location parameter and 51 postings carry "Virtual Location"; Oracle is read world-wide
 * termless; TikTok's location_code_list is empty). One definition: the descriptor's own declaration, no second list of employers.
 *
 * 2026-12-27: a site list (`jsonld`) and a list page that is the whole board (`rendered` declaring `client_side`) count too. They were left out
 * because the site-list reader drops an address whose place is outside the area, and a remote job may sit under any city; the remote run no
 * longer passes it that rule (scout.mjs placeInBox). Until then 40 employers' site lists, Meta, Google and Intuit among them, were never read
 * for remote jobs. A site list takes no place in its request, so it needs no declaration; one that declares another place filter stays out.
 */
export const remoteReadable = c => REMOTE_READABLE_ATS.includes(c?.ats)
  || (['httpjson', 'rendered'].includes(c?.ats) && c?.descriptor?.location_filter === 'client_side')
  || (c?.ats === 'jsonld' && ['client_side', undefined].includes(c?.descriptor?.location_filter));

export function remoteRegistry(core, extra = { companies: [] }, { evidence = {}, notable = {}, remoteOnly = { companies: [] } } = {}) {
  /**
   * Phase 1 of the supply expansion (<client folder>/93-supply-expansion-plan.md, 2026-11-14): the remote search also reads
   * the San Francisco registry. Those employers have no office in her box, which is irrelevant to a remote seat, and they
   * are already tiered. Each row is stamped `remote_source: 'extended-registry'` so a consumer can tell where it came from.
   * An id in both files throws, exactly as loadRegistry does for the extended box: two rows would be read twice.
   */
  const have = new Set((core.companies ?? []).map(c => c.id));
  const added = [];
  for (const c of extra.companies ?? []) {
    if (have.has(c.id)) {
      throw new Error(`registry: "${c.id}" is in both companies.json and extended-companies.json; `
        + 'an employer with an in-box office belongs only in companies.json');
    }
    have.add(c.id);
    added.push({ ...c, remote_source: 'extended-registry' });
  }
  /**
   * Phase 6: employers that exist only for the remote search (no office in her box or in San Francisco), in their own file.
   * An id in any other registry file throws, so one employer is never read twice.
   */
  const only = [];
  for (const c of remoteOnly.companies ?? []) {
    if (have.has(c.id)) throw new Error(`registry: "${c.id}" is in remote-companies.json and in another registry file; an employer is in one file only`);
    have.add(c.id);
    only.push({ ...c, remote_source: 'remote-registry' });
  }
  /**
   * Phases 5 and 6 (ruling 2026-11-14): an employer enters on ANY basis in lib/remote-criteria.mjs, whatever its tier. Tier 1 and 2
   * still qualify by tier. No tier is changed; the basis is recorded on the row (`remote_basis`) and shown on the /top20 row.
   */
  // The shared public feed (YOUWORK_REMOTE_SCOPE=all) reads EVERY registered employer for the remote region: the public registry carries no
  // tier, track or list (those are each client's own judgment), so the entry rule runs on the client's side when it pulls the region.
  const everyone = process.env.YOUWORK_REMOTE_SCOPE === 'all';
  const tiered = [...(core.companies ?? []), ...added, ...only].filter(c => !isMergedRow(c))
    .map(c => ({ c, basis: everyone ? ['shared feed: every employer'] : remoteBasis(c, evidence, notable) })).filter(x => x.basis.length)
    .map(x => ({ ...x.c, remote_basis: x.basis }));
  /**
   * Workday joined the list on 2026-10-24. Its adapter scopes a read to her commute box through `location_facets`
   * when the registry row carries them, and a remote posting is never inside that facet. A row WITHOUT the facet
   * takes the adapter's unscoped path (the track vocabulary as search terms over the whole board), which returns
   * rows from every office with their location text, and the remote classifier then decides. So the row is
   * copied with the facet removed; the registry file itself is untouched.
   */
  const readable = tiered.filter(remoteReadable)
    .map(c => (c.ats === 'workday' && c.location_facets ? Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'location_facets')) : c));
  return {
    ...core,
    companies: readable,
    remote_unread: tiered.filter(c => !remoteReadable(c)).map(c => ({ id: c.id, ats: c.ats })),
    // The same employers with their whole row (basis, source), for employersForBox and explain; nothing else reads it.
    remote_unread_rows: tiered.filter(c => !remoteReadable(c)),
    // Counts on both sides, so read plus unread equals tiered (plan 93, Phase 1 requirement 4).
    remote_counts: { tiered: tiered.length, tier_1_2: tiered.filter(c => [1, 2].includes(c.tier)).length, by_criteria_only: tiered.filter(c => ![1, 2].includes(c.tier)).length, from_remote_registry: only.length, read: readable.length, unread: tiered.length - readable.length, from_extended_registry: added.filter(c => readable.some(r => r.id === c.id)).length },
  };
}

/** The remote-only employers (plan 93 phase 6), for tools that need every employer the system names. The one other reader of that file. */
export async function loadRemoteOnlyRows(path = REMOTE_ONLY_REGISTRY_PATH) {
  try { return checked(JSON.parse(await readFile(path, 'utf8')), path).companies ?? []; } catch (e) { if (e?.code === 'ENOENT') return []; throw e; }
}

/**
 * How to ask the employer of a posting we ALREADY hold: a Map of id to row over all three files, this box's own row first. A box's list says who the
 * search asks, never who may be looked up. The public page check used its box's list; the public registry carries no tier, so in the remote box that
 * list was nearly empty and 886 of 886 unanswered remote jobs never got their second look at the employer's own job list (found 2026-12-27).
 */
export async function employersById({ box = BOX_MODE } = {}) {
  const own = await loadRegistry({ box }); const out = new Map((own.companies ?? own).map(c => [c.id, c]));
  for (const rows of [(await loadCoreRegistry({ companies: [] })).companies, (await loadExtendedRegistry({ companies: [] })).companies, await loadRemoteOnlyRows()]) for (const c of rows ?? []) if (!out.has(c.id)) out.set(c.id, c);
  return out;
}

/**
 * Load the registry for this process's box.
 *
 * Normal box: companies.json, untouched. Extended box: companies.json plus every row of
 * extended-companies.json, each stamped `extended_only: true` so a consumer can tell which
 * employers exist only because the box was extended. An id that appears in both files throws:
 * an employer is either in the box or only in the extension, and two rows would be read twice.
 */
export async function loadRegistry({ corePath = CORE_REGISTRY_PATH, extendedPath = EXTENDED_REGISTRY_PATH, box = BOX_MODE } = {}) {
  const core = await readRegistryFile(corePath).catch(e => {
    // A new client has no employer list until its first download; say that, not a file system error.
    if (e?.code === 'ENOENT') throw Object.assign(new Error(`no employer list yet (${corePath}); it arrives with the first job download: NODE_USE_ENV_PROXY=1 node engine/pull.mjs`), { code: 'ENOENT' });
    throw e;
  });
  // A client that scores the shared feed holds companies.json only: an absent extra list is an empty one, a broken one still throws.
  const load = async (path, dflt) => { try { return JSON.parse(await readFile(path, 'utf8')); } catch (e) { if (e?.code === 'ENOENT') return dflt; throw e; } };
  if (box === 'remote') {
    return remoteRegistry(core, checked(await load(extendedPath, { companies: [] }), extendedPath), {
      evidence: await load(REMOTE_EVIDENCE_PATH, {}), notable: await load(NOTABLE_LISTS_PATH, {}), remoteOnly: await load(REMOTE_ONLY_REGISTRY_PATH, { companies: [] }),
    });
  }
  if (box !== 'extended') return core;

  const extra = checked(await load(extendedPath, { companies: [] }), extendedPath);
  const have = new Set(core.companies.map(c => c.id));
  const added = [];
  for (const c of extra.companies ?? []) {
    if (have.has(c.id)) {
      throw new Error(`registry: "${c.id}" is in both companies.json and extended-companies.json; `
        + 'an employer with an in-box office belongs only in companies.json');
    }
    have.add(c.id);
    added.push({ ...c, extended_only: true });
  }
  return { ...core, companies: [...core.companies, ...added] };
}

/**
 * ONE ANSWER to "which employers does this box read, and why" (plan 94 action 11). Every tool that needs the list asks here; a
 * tool that names a registry file itself is a second definition, and gate 3 (checkRegistryHasOneHome) fails the build for it.
 *
 * The three boxes and the rule for each, all of it in this file and in lib/remote-criteria.mjs:
 *
 *   normal    companies.json: an employer with a real office inside her commute box.
 *   extended  companies.json plus extended-companies.json: the same, and employers whose Bay Area office is only in the
 *             extended box (San Francisco, north Peninsula). Each added row says `extended_only`.
 *   remote    every registered employer (companies.json, extended-companies.json, remote-companies.json) that holds ANY entry basis
 *             in remote-criteria.mjs (tier 1 or 2, a board of 50 or more, a named list, a starved lane), minus a row merged into
 *             another and minus a board the remote run cannot read whole (those are returned with read: false).
 *
 * Returns one entry per employer the box's registry names, in registry order:
 *   { id, name, tier, ats, source, reason, basis, read, skip, row }
 *   source  the registry file the row came from; reason  one plain sentence; basis  the remote entry bases (remote box) or [];
 *   read    true when a sweep of this box fetches the employer (false: merged into another row, or unreadable whole in the remote box);
 *   skip    null, or why it is not fetched; row  the registry row as the box's process sees it.
 * `terminal` is a property of the row, not of membership: a terminal employer is still a member (it is listed as a deep link and counted).
 * Pure over the files it is pointed at; `opts` are loadRegistry's (corePath, extendedPath) so a test can use fixtures.
 */
export async function employersForBox(box = BOX_MODE, opts = {}) {
  const reg = await loadRegistry({ ...opts, box });
  const describe = c => {
    if (box === 'remote') {
      const source = c.remote_source === 'extended-registry' ? 'extended-companies.json' : c.remote_source === 'remote-registry' ? 'remote-companies.json' : 'companies.json';
      return { source, basis: c.remote_basis ?? [], reason: `remote search: ${(c.remote_basis ?? []).join(', ')}` };
    }
    if (c.extended_only) return { source: 'extended-companies.json', basis: [], reason: 'office only in the extended box (San Francisco or the north Peninsula)' };
    return { source: 'companies.json', basis: [], reason: 'office inside the candidate\'s commute box' };
  };
  const entry = (c, skip) => ({ id: c.id, name: c.name ?? null, tier: c.tier ?? null, ats: c.ats ?? null, ...describe(c), read: skip === null, skip, row: c });
  const out = (reg.companies ?? []).map(c => entry(c, isMergedRow(c) ? `merged into ${c.merged_into ?? 'another row'}` : null));
  for (const c of reg.remote_unread_rows ?? []) out.push(entry(c, `the remote search cannot read a ${c.ats} board whole`));
  return out;
}

/**
 * Why an employer is, or is not, read in each box. Answers in plain sentences, from the same loaders the search uses.
 * { id, registered_in: [files], tier, terminal, boxes: { normal: {included, read, reason}, extended: {...}, remote: {...} } }
 * Candidate files (unregistered employers) are not read here: the default search imports this module and must not know them; engine/box-why.mjs adds that.
 */
export async function explain(id, opts = {}) {
  const core = await loadCoreRegistry(undefined, opts.corePath ?? CORE_REGISTRY_PATH);
  const ext = await loadExtendedRegistry({ companies: [] }, opts.extendedPath ?? EXTENDED_REGISTRY_PATH);
  const only = await readRegistryFile(REMOTE_ONLY_REGISTRY_PATH, { companies: [] });
  const inFile = { 'companies.json': core, 'extended-companies.json': ext, 'remote-companies.json': only };
  const registered_in = Object.entries(inFile).filter(([, d]) => (d.companies ?? []).some(c => c.id === id)).map(([f]) => f);
  const row = Object.values(inFile).flatMap(d => d.companies ?? []).find(c => c.id === id) ?? null;
  const boxes = {};
  for (const box of ['normal', 'extended', 'remote']) {
    const hit = (await employersForBox(box, opts)).find(e => e.id === id);
    if (hit) { boxes[box] = { included: true, read: hit.read, reason: hit.read ? hit.reason : `${hit.reason}; not fetched: ${hit.skip}`, source: hit.source }; continue; }
    let why;
    if (!row) why = 'not in any registry file, so no box reads it';
    else if (box === 'normal') why = `registered only in ${registered_in.join(', ')}, which has no office inside the candidate's commute box`;
    else if (box === 'extended') why = `registered only in ${registered_in.join(', ')}, which the extended box does not read`;
    else if (isMergedRow(row)) why = `merged into ${row.merged_into ?? 'another row'}; the remote search reads the acquirer`;
    else why = `no remote entry basis: tier ${row.tier ?? 'none'}, board size under 50 or unmeasured, in no notable list, and no seat in a remote lane (${LANES.remoteLane.join(", ") || "none named"})`;
    boxes[box] = { included: false, read: false, reason: why, source: null };
  }
  return { id, registered_in, tier: row?.tier ?? null, terminal: row?.terminal ?? null, boxes };
}

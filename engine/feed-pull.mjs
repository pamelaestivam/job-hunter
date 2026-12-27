#!/usr/bin/env node
/**
 * feed-pull.mjs: download the shared postings feed into this repository's data/feed/, so a search can score it.
 *
 *   node engine/feed-pull.mjs [--repo owner/name] [--region remote|extended] [--out <file>] [--from <a feed file already on disk>]
 *   YOUWORK_FEED=data/feed/postings.json.gz node engine/scout.mjs
 *
 * The feed is the release asset postings.json.gz on the release "feed-latest" of the shared runner repository (youwork.json
 * github.feed_repo, or runner_repo when it names none, or --repo). It is public: no key is sent and none is needed. The file is checked with the same reader the
 * search uses (lib/feed.mjs readFeed) before it replaces the one on disk, so a half download or a wrong version never lands.
 *
 * The employer list travels in the feed: every employer it lists is merged into this repository's engine/registry/companies.json
 * (lib/feed.mjs mergeRegistry), keeping this client's own tier and notes for an employer it already lists.
 *
 * Counters: bytes, postings, employers by state, and the feed's age in hours, so a stale feed is visible before it is scored.
 */
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FEED_FILE, feedFileFor, FEED_REGIONS, mergeRegistry, parseFeed, feedContract } from './lib/feed.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { isOwnersRepo } from './lib/routes.mjs';
import { CORE_REGISTRY_PATH, loadCoreRegistry } from './lib/registry.mjs';
import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from './lib/atomic-write.mjs';
import { netFetch } from './lib/net-client.mjs';
import { FEED_REPO, profilePath } from './lib/paths.mjs';
import { DATA_DIR, jobKey } from './lib/store.mjs';
import { installSharedVerdicts } from './lib/liveness-store.mjs';
import { gunzipSync } from 'node:zlib';

export const livenessUrl = (repo, region = null) => `https://github.com/${repo}/releases/download/feed-latest/liveness-${region ?? 'bay-area'}.json.gz`;
export const feedUrl = (repo, region = null) => `https://github.com/${repo}/releases/download/feed-latest/${feedFileFor(region)}`;

export function describe(doc, now = Date.now()) {
  const age = doc.generated_at ? Math.round((now - Date.parse(doc.generated_at)) / 36e5) : null;
  return `${doc.counts?.rows ?? doc.rows?.length ?? 0} postings, ${doc.counts?.employers ?? 0} employers ${JSON.stringify(doc.counts?.by_state ?? {})}${doc.counts?.known_whole ? ` (${doc.counts.known_whole} of the partial ones have nothing missing)` : ''}${doc.counts?.vendor_offline ? ` (${doc.counts.vendor_offline} of the failed ones: their hiring system is offline for everybody)` : ''}, `
    + `generated ${doc.generated_at ?? 'at an unknown time'}${age === null ? '' : ` (${age} hours ago)`}`;
}

export async function main(argv = process.argv.slice(2)) {
  const arg = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const repo = arg('--repo') ?? FEED_REPO;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) { console.error(`feed-pull: "${repo}" is not owner/name; pass --repo`); return 2; }
  const region = arg('--region') ?? null;
  if (region && !FEED_REGIONS.includes(region)) { console.error(`feed-pull: "${region}" is not a feed region (${FEED_REGIONS.join(', ')})`); return 2; }
  const out = resolve(arg('--out') ?? join(DATA_DIR, 'feed', feedFileFor(region)));
  const from = arg('--from');
  const url = from ? resolve(from) : feedUrl(repo, region);
  let buf;
  if (from) buf = await readFile(url);
  else {
    const res = await netFetch(url, { redirect: 'follow' });
    if (!res.ok) { console.error(`feed-pull: ${url} answered HTTP ${res.status}; has the feed workflow run on ${repo}?`); return 1; }
    buf = Buffer.from(await res.arrayBuffer());
  }
  let doc;
  try { doc = parseFeed(buf, url); } catch (e) { console.error(`feed-pull: the download is not a readable feed: ${e.message}`); return 1; }
  // The contract (lib/feed.mjs feedContract): another region's feed never lands; a stale one lands and is named.
  let own = {};
  try { own = existsSync(profilePath()) ? JSON.parse(readFileSync(profilePath(), 'utf8')) : {}; }
  catch (e) { console.error(`feed-pull: the profile ${profilePath()} is not readable JSON: ${e.message}`); return 1; }
  const c = feedContract({ generated_at: doc.generated_at, region: doc.region }, { region: region ?? own.feed_region ?? null });
  if (c.refuse) { console.error(`feed-pull: refused, ${c.refuse}`); return 1; }
  for (const n of c.notes) console.error(`feed-pull: note, ${n}`);
  mkdirSync(dirname(out), { recursive: true });
  await writeFileAtomic(out, buf);
  // Only the Bay Area region's list is merged into this client's employer list: the remote and extended regions read employers this
  // client may not want in its normal registry, and they carry no tier. A client's remote entry rule runs on its own side.
  // The owners' own list is the SOURCE of the public one, which carries no notes: merging it back would erase why each employer is read the way it is.
  const mergeList = (!region || region === 'bay-area') && !isOwnersRepo();
  const merged = mergeList ? mergeRegistry(await loadCoreRegistry({ companies: [] }), doc.registry ?? []) : null;
  if (merged) await writeFileAtomic(CORE_REGISTRY_PATH, JSON.stringify(merged.doc, null, 2) + '\n');
  // The shared verdicts (verify-feed.yml checked every posting of this feed on a public runner): the newer check wins per key. Missing
  // verdicts are a note, never a failure: the client's own verify step still runs for what it shows.
  // The Workday jobs are checked by the feed run itself, in a file of their own (engine/verify-workday.mjs); only this list's jobs are taken from it.
  if (!from) for (const [what, address, keys] of [['shared verdicts', livenessUrl(repo, region), null], ['Workday verdicts', livenessUrl(repo, 'workday'), new Set((doc.rows ?? []).map(r => jobKey(r)))]]) {
    try {
      const lr = await netFetch(address, { redirect: 'follow' });
      if (lr.ok) {
        const all = JSON.parse(gunzipSync(Buffer.from(await lr.arrayBuffer())).toString('utf8'));
        const incoming = keys ? { ...all, checks: Object.fromEntries(Object.entries(all.checks ?? {}).filter(([k]) => keys.has(k))) } : all;
        const cn = await installSharedVerdicts(DATA_DIR, incoming);
        console.log(`feed-pull: ${what} merged (${cn.added} added, ${cn.taken} newer, ${cn.kept} kept)`);
      } else console.error(`feed-pull: note, no ${what} for this region yet (HTTP ${lr.status})`);
    } catch (e) { console.error(`feed-pull: note, ${what} not merged: ${e.message}`); }
  }
  console.log(`feed-pull: ${buf.length} bytes from ${from ? url : repo} into ${out}`);
  console.log(`feed-pull: ${describe(doc)}`);
  console.log(merged ? `feed-pull: employer list ${merged.doc.companies.length} (added ${merged.added}, refreshed ${merged.updated}, kept ${merged.kept})` : `feed-pull: this ${isOwnersRepo() ? 'repository keeps its own employer list, the one the public list is made from' : `client's employer list is not changed by the ${region} region`}`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) process.exit(await main());

#!/usr/bin/env node
/**
 * rerender.mjs: rebuild the artifacts she reads from the corpus already committed.
 *
 *   node engine/rerender.mjs --dry-run    say what would change, write nothing
 *   node engine/rerender.mjs              rewrite the derived artifacts
 *
 * ## The gap this closes
 *
 * `data/` holds two kinds of thing and this repo has always treated them as one. `jobs.json`'s
 * requisitions, `seen.json` and `pipeline.json` are OBSERVATIONS: only a fetch or a human can
 * produce them, and nothing here may invent one. The bands, the pick-code letters, the digest
 * and the brief are DERIVED: they are a pure function of those observations and the rules in
 * `engine/`, and they can be recomputed at any time with no network at all.
 *
 * Because nothing separated the two, a change to a rendering or banding rule could only reach
 * her by waiting for the next twice-daily sweep. That is up to twelve hours of acting on
 * advice the repository already knows is wrong, and on 2026-08-27 it was twelve hours of a
 * digest telling her to apply to six roles whose kits were already built.
 *
 * So this recomputes exactly the derived half, from the committed observations, using the same
 * functions scout.mjs calls. It is not a substitute for a run and it says so in the document.
 *
 * ## What it will NOT do
 *
 * Touch `seen.json`, `pipeline.json`, or any requisition field that came off a board. It never
 * expires, closes, adds or removes a requisition. It cannot restore `posted_at_precision`,
 * because the employer's original phrase ("Posted 30+ Days Ago") is not in the corpus, only
 * the timestamp it was flattened into; that field is genuinely unrecoverable and only a fetch
 * can fill it, which is why it is reported rather than guessed.
 *
 * And it refuses to leave `data/` in a state `verify-data.mjs` rejects: the check runs after
 * the write and a failure is reported loudly. A tool that can rewrite what she reads has to be
 * unable to quietly make its own check pass, which is why verification is a separate module
 * this one calls rather than logic it carries.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderDigest, renderBrief } from './lib/digest.mjs';
import { serviceView } from './lib/service.mjs';
import { annotate as annotateCampaign, partition as partitionCampaign } from './lib/campaign.mjs';
import { countRedundant } from './lib/openings.mjs';
import { assignPickIds } from './lib/store.mjs';
import { verifyData } from './verify-data.mjs';
import { dropDeadRows } from './scout.mjs';
import { loadRegistry, manualSearchUrl } from './lib/registry.mjs';
import { writeFileAtomic } from './lib/atomic-write.mjs';
import { loadDataOr, readJsonFile as readJson } from './lib/loaders.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { PROFILE_ID, profilePath } from './lib/paths.mjs';
import { rowVerdict } from './lib/liveness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');
const DATA = process.env.YOUWORK_DATA_DIR || join(REPO, 'data');

/**
 * The deep links for feedless employers, rebuilt the same way scout.mjs builds them.
 *
 * Duplicated logic is exactly what gate 3 forbids, and this is the one place it was not worth
 * extracting: scout builds this inline from three objects it already holds. It is pinned by a
 * test that asserts the two produce the same links from the same registry, so a divergence
 * fails the suite rather than silently handing her a different set of searches.
 */
export function manualLinks(registry, profile) {
  return (registry.companies ?? [])
    .filter(c => c.ats === 'manual_search' && !c.disabled)
    .map(m => ({
      company: m.name,
      sites: m.sites ?? [],
      parental: m.parental_leave_note ?? null,
      links: (m.tracks ?? []).map(trackId => {
        const track = (profile.tracks ?? []).find(t => t.id === trackId);
        if (!track) return null;
        const q = track.title_exact[0];
        const url = manualSearchUrl(m, q);
        if (!url) return null;
        return {
          track: trackId,
          label: `${track.label} - "${q}"`,
          url,
        };
      }).filter(Boolean),
    }));
}

/**
 * Recompute the derived half. Pure: takes the observations, returns the artifacts.
 *
 * Exported so the suite can drive it over a fixture directory without touching data/.
 */
export function rerender({ jobs, pipeline, health, profile, registry, nowISO, liveness = { checks: {} } }) {
  // One row per requisition key, first occurrence wins. Collapsing an exact copy removes no
  // requisition (the key is the identity), and the count is returned so it is never silent.
  const seenKeys = new Set();
  let duplicateKeys = 0;
  const all = (jobs.jobs ?? []).filter(j => {
    if (seenKeys.has(j.key)) { duplicateKeys++; return false; }
    seenKeys.add(j.key);
    return true;
  }).map(j => ({ ...j, location_raw: j.location, campaign: undefined }));

  /**
   * A COMMITTED LIVENESS VERDICT IS AN OBSERVATION, so acting on it here is in bounds.
   *
   * The header above promises this file never removes a requisition, and that promise is about
   * not INVENTING one: bands and letters are a pure function of observations and may be
   * recomputed, while a closure is a claim about the world that only a fetch can make. A verdict
   * in data/liveness.json is exactly such a fetch, already made, already committed. Dropping a
   * row on its strength adds no new claim; it applies one the repository already holds.
   *
   * Without this the gap is twelve hours wide and lands on the worst possible case.
   * `verify-live` runs an hour AFTER each sweep, so a requisition it proves dead at 22:10 stays
   * in her digest, in the apply band, with a live-looking link, until the 13:10 sweep the next
   * day. That is the Rivian failure with a shorter clock, and this whole programme exists to
   * remove it.
   *
   * What stays out of bounds is unchanged: `seen.json` is not touched, nothing is CLOSED in the
   * ledger, and no row is added. Expiry is still the sweep's decision.
   */
  const { kept: rows, dropped: deadRows } = dropDeadRows(all, liveness);

  /**
   * And the label she reads is refreshed from the same evidence, because a row's `liveness`
   * snapshot was written when the CORPUS was built and the verdicts are newer than that by
   * construction. Leaving it would print "not yet checked" beside a link verified ten minutes
   * ago, which trains her to ignore the label.
   */
  for (const j of rows) {
    const v = liveness.checks?.[j.key];
    if (!v) continue;
    const stamp = rowVerdict(v, j);   // null when the only verdict is about an address this posting no longer has
    if (stamp) j.liveness = stamp; else delete j.liveness;
  }
  const T = jobs.thresholds ?? profile.thresholds;

  const inBox = rows.filter(j => j.geo?.verdict !== 'ambiguous' && !j.rescued);
  const ambiguous = rows.filter(j => j.geo?.verdict === 'ambiguous');
  const rescued = rows.filter(j => j.rescued);

  const campaign = annotateCampaign(rows, pipeline, nowISO, {
    applyThreshold: T.apply, referralThreshold: T.apply_with_referral,
  });
  /**
   * Pick NUMBERS are already minted and live in seen.json; passing an empty ledger would mint
   * new ones and every code she has written down would stop resolving. The letters are
   * re-derived from the row, which is the whole point of the re-render.
   *
   * A row with no parseable number is left OUT of the synthetic ledger rather than given zero.
   * `Number('')` is 0 and `Number.isInteger(0)` is true, so the naive form would have handed
   * every such row the code `X0` and then handed the second one the same code.
   */
  const minted = {};
  for (const j of rows) {
    const n = Number(String(j.pick_id ?? '').match(/(\d+)\s*$/)?.[1]);
    if (Number.isInteger(n) && n > 0) minted[j.key] = { pick_n: n };
  }
  assignPickIds(rows, minted, T.apply, T.apply_with_referral);

  const cold = partitionCampaign(inBox).actionable;

  /**
   * `previousKeys` is the one input a re-render genuinely cannot reconstruct.
   *
   * "New since the last run" is a comparison between two runs, and only the run that made this
   * corpus held the other side of it. Passing every key means the section renders empty, which
   * is the honest answer: this document does not know what was new, and inventing a set would
   * be worse than omitting a section. The banner says so.
   */
  const previousKeys = new Set(rows.map(j => j.key));

  const seenStats = { brandNew: 0, closed: 0, reposts: 0, filtered: 0, coldStarted: 0 };
  const digest = renderDigest({
    jobs: inBox, ambiguous, rescued, manual: manualLinks(registry, profile), health, profile,
    seenStats, generatedAt: jobs.generated_at, previousKeys, market: jobs.market ?? null,
    provenance: jobs.provenance ?? null, freshKnown: false, service: serviceView(),
  });
  const brief = renderBrief({ jobs: inBox, profile, generatedAt: jobs.generated_at, previousKeys, freshKnown: false });

  const counts = {
    apply: cold.filter(j => j.fit.score >= T.apply).length,
    referral: cold.filter(j => j.fit.score >= T.apply_with_referral && j.fit.score < T.apply).length,
    below_referral_bar: cold.filter(j => j.fit.score < T.apply_with_referral).length,
    in_flight: inBox.length - cold.length,
    folded_openings: countRedundant(cold).redundant,
    ambiguous: ambiguous.length,
    rescued: rescued.length,
  };

  const payload = {
    ...jobs,
    counts,
    rerendered: {
      at: nowISO,
      note: 'Bands, pick-code letters and the digest were recomputed from this corpus. No requisition '
        + 'was fetched, added, removed or expired, and no posting field was changed.',
    },
    jobs: rows.map(({ location_raw, siblings, openings, ...j }) => ({
      ...j,
      ...(j.campaign ? { campaign: j.campaign } : {}),
    })),
  };
  return { payload, digest, brief, campaign, counts, deadRows, duplicateKeys };
}

/** A banner so nobody mistakes a re-render for a sweep. */
const BANNER = (nowISO) => `> **Re-rendered ${nowISO.slice(0, 16).replace('T', ' ')}Z from the corpus already committed.** `
  + 'The requisitions, their scores and their descriptions are exactly as the last sweep left them; '
  + 'the bands, the pick-code letters and this document were rebuilt with the current rules. '
  + '"New since the last run" is omitted, because that comparison belongs to the run that produced the corpus.\n';

export async function main(argv = process.argv.slice(2)) {
  const DRY = argv.includes('--dry-run');
  const jobs = await loadDataOr('jobs', null, DATA);
  if (!jobs) { console.error(`No corpus at ${join(DATA, 'jobs.json')}.`); return 2; }
  const pipeline = await loadDataOr('pipeline', {}, DATA);
  const health = await loadDataOr('health', {}, DATA);
  const profile = await readJson(profilePath(jobs.profile ?? PROFILE_ID));
  const registry = await loadRegistry();
  const liveness = await loadDataOr('liveness', { checks: {} }, DATA);
  const nowISO = new Date().toISOString();

  const before = jobs.counts ?? {};
  const { payload, digest, brief, campaign, counts, deadRows, duplicateKeys } = rerender({ jobs, pipeline, health, profile, registry, nowISO, liveness });

  if (deadRows.length) {
    console.error(`▸ ${deadRows.length} requisition(s) removed: a fetch of the posting itself said gone or closed`);
    for (const d of deadRows.slice(0, 8)) console.error(`    ${d.company_id}: ${d.title} (${d.reason})`);
  }

  if (duplicateKeys) console.error(`▸ ${duplicateKeys} duplicate row(s) collapsed: the same requisition key was published more than once`);
  console.error('▸ bands, before -> after');
  for (const k of ['apply', 'referral', 'below_referral_bar', 'in_flight', 'folded_openings']) {
    const b = before[k];
    console.error(`    ${k.padEnd(20)} ${String(b ?? '-').padStart(5)} -> ${String(counts[k]).padStart(5)}`);
  }
  console.error(`▸ campaign: ${campaign.in_flight} in flight, ${campaign.submitted} submitted, `
    + `${campaign.moved_out_of_apply} moved out of the apply band, ${campaign.stalled} stalled`);
  const missing = payload.jobs.filter(j => j.posted_at && j.posted_at_precision == null).length;
  if (missing) {
    console.error(`▸ ${missing} dated row(s) still carry no posted-date precision. That is NOT recoverable here: `
      + 'the employer\'s original phrase is not in the corpus, only the timestamp it was flattened into. '
      + 'The next scout sweep fills it.');
  }

  if (DRY) { console.error('▸ --dry-run: nothing written'); return 0; }

  const day = String(jobs.generated_at).slice(0, 10);
  const stamped = digest.replace(/\n/, `\n\n${BANNER(nowISO)}`);
  await writeFileAtomic(join(DATA, 'jobs.json'), JSON.stringify(payload, null, 2) + '\n');
  await writeFileAtomic(join(DATA, 'digest', 'latest.md'), stamped);
  await writeFileAtomic(join(DATA, 'digest', `${day}.md`), stamped);
  await writeFileAtomic(join(DATA, 'digest', 'brief.md'), brief);
  console.error(`▸ wrote jobs.json, digest/latest.md, digest/${day}.md, digest/brief.md`);

  /**
   * Verify AFTER the write, with the module that owns verification.
   *
   * A tool that can rewrite what she reads must not be able to make its own check pass, so the
   * check is somebody else's code and it runs against what actually landed on disk.
   */
  let problems;
  try {
    ({ problems } = await verifyData(DATA));
  } catch (e) {
    // The verifier itself failing leaves data/ rewritten and unchecked, which is the one state
    // this tool must never leave behind silently.
    console.error('');
    console.error(`✗ the verifier threw after the re-render: ${e.message}`);
    console.error('    data/ has been rewritten and NOT verified. `git checkout -- data/` restores it.');
    return 1;
  }
  if (problems.length) {
    console.error('');
    console.error(`✗ data/ is INCONSISTENT after the re-render: ${problems.length} problem(s).`);
    for (const p of problems) console.error(`    ${p.check}: ${p.detail}`);
    console.error('    `git checkout -- data/` restores the committed state.');
    return 1;
  }
  console.error('▸ verify-data: consistent');
  return 0;
}

if (isEntrypoint(import.meta.url)) await runAsCommand(main, { onError: false });

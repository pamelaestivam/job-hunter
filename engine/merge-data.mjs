#!/usr/bin/env node
/**
 * merge-data.mjs, resolve a conflict in `data/` without losing a run.
 *
 *   node engine/merge-data.mjs                          resolve the conflict git is holding
 *   node engine/merge-data.mjs --ours=A --theirs=B      resolve between two revisions
 *   node engine/merge-data.mjs --ledger-only            union the ledger, keep our corpus
 *   node engine/merge-data.mjs --dry-run                say what it would do, write nothing
 *
 * `.gitattributes` marks everything in `data/` as unmergeable, so git stops offering a line
 * merge and hands the conflict over whole. This is what takes it from there, and it exists
 * because the two resolutions a human reaches for are both wrong:
 *
 *   * "take theirs" / "take ours" on `seen.json` assumes one ledger contains the other. On
 *     the merge that produced this file, neither did: 1753 entries against 1272, with 501
 *     keys only on one side and 20 only on the other. Choosing lost twenty requisitions.
 *   * "merge both" on `jobs.json` produces a corpus no run ever produced.
 *
 * So the two halves of `data/` are resolved by opposite rules, and that is the whole idea:
 *
 *   seen.json      UNIONED, because it is the one file a fetch cannot rebuild. Field by
 *                  field, per `lib/seen-merge.mjs`.
 *   everything     TAKEN WHOLESALE FROM ONE SIDE, the side whose jobs.json is newer.
 *   else           They are re-derived by the next sweep anyway; what matters is that they
 *                  are re-derived TOGETHER, so `latest.md` describes the corpus beside it.
 *
 * The result is checked by `verify-data.mjs` before it is written. A resolver that can
 * leave the directory inconsistent is the thing this was written to replace.
 */

import { execFileSync } from 'node:child_process';
import { writeFile, mkdir, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { unionSeen } from './lib/seen-merge.mjs';
import { mergeCooldowns } from './lib/politeness.mjs';
import { verifyData } from './verify-data.mjs';
import { buildKpis } from './lib/kpi.mjs';
import { loadAudits } from './lib/audit-sample.mjs';
import { deliveryStatus } from './resume-delivery-status.mjs';
import { writeFileAtomic } from './lib/atomic-write.mjs';
import { loadDataOr } from './lib/loaders.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { APPLICATIONS_DIR_REL } from './lib/paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');

const git = (...args) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

/**
 * Same, but git's own stderr is discarded. Used only where a failure is an expected answer
 * rather than a problem, probing for a stage ref that may not exist. Letting git print
 * `fatal: path ... is not at stage 3` once per unconflicted digest buries the report this
 * tool exists to produce under a dozen lines that describe nothing wrong.
 */
const gitQuiet = (...args) =>
  execFileSync('git', args, { cwd: REPO, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });

/**
 * Read a path at a revision, or at a merge stage (`:2:`, `:3:`). Null when absent.
 *
 * Stage refs only exist for paths git actually flagged as conflicted. A merge or rebase
 * typically conflicts on two or three files in `data/` and brings the rest in cleanly, and
 * those clean paths have no `:2:` or `:3:` at all, only stage 0, the resolved index entry.
 * Without this fallback every unconflicted dated digest read as absent, and the rule that
 * drops a digest neither side carries would have deleted the entire archive.
 */
function show(rev, path) {
  const staged = /^:\d:$/.test(rev);
  const attempts = staged
    ? [`${rev}${path}`, `:0:${path}`]
    : [rev.endsWith(':') ? `${rev}${path}` : `${rev}:${path}`];
  for (const ref of attempts) {
    try { return gitQuiet('show', ref); } catch { /* try the next form */ }
  }
  return null;
}

/** Every file git currently reports as conflicted under data/. */
function conflicted() {
  try {
    return git('diff', '--name-only', '--diff-filter=U')
      .split('\n').map(s => s.trim()).filter(f => f.startsWith('data/'));
  } catch {
    return [];
  }
}

/** The files one run writes together. seen.json is handled separately. */
/**
 * Files re-derived by a sweep, taken WHOLESALE from the winning side so they describe each other.
 *
 * `box-inventory.json` joined this list on 2026-08-19, the day it was created. It is the census:
 * every in-box requisition, written by the same sweep that writes jobs.json and health.json, and
 * carrying per-employer counts that are only true of the run that produced them. Left out, a
 * merge would pair one side's corpus with the other side's census, which is exactly the
 * half-published state this resolver exists to prevent, and `verify-data.mjs` would not catch it
 * because the census is not yet one of the things it cross-checks.
 */
const DERIVED = ['data/jobs.json', 'data/health.json', 'data/box-inventory.json'];

/**
 * The rung-3 read log, unioned per URL. A LEDGER, like seen.json, for the same reason.
 *
 * It records what WE fetched rather than what an employer published, so a fetch cannot rebuild
 * it. Picking a side would silently un-read one run's pages and rung 3 would re-fetch a few
 * hundred of them: a waste rather than a correctness failure, but the union is a few lines and
 * the alternative is a rule someone has to remember.
 *
 * Latest read wins per URL, because the value is "when did we last read this" and a later read
 * is strictly better information.
 *
 * A VOCABULARY MISMATCH drops the whole thing. The two sides were built under different track
 * vocabularies, so neither side's decisions about what was worth keeping can be trusted, and one
 * expensive re-read is the honest resolution. Same rule `updateReadLog` applies within a run.
 */
export function unionReadLog(a, b) {
  const A = a ?? { urls: {} };
  const B = b ?? { urls: {} };
  const fpMatch = !A.profile_fingerprint || !B.profile_fingerprint
    || A.profile_fingerprint === B.profile_fingerprint;
  const urls = fpMatch ? { ...(A.urls ?? {}) } : {};
  if (fpMatch) {
    for (const [u, at] of Object.entries(B.urls ?? {})) {
      if (!urls[u] || Date.parse(at) > Date.parse(urls[u])) urls[u] = at;
    }
  }
  // Pages that failed and wait before they are asked again: the later failure wins, and a page read after it is no longer a failure.
  const misses = {};
  for (const side of [A.misses, B.misses]) {
    for (const [u, m] of Object.entries(side ?? {})) {
      const held = misses[u];
      if (!held || m.at > held.at || (m.at === held.at && (m.n ?? 0) > (held.n ?? 0))) misses[u] = m;
    }
  }
  for (const [u, m] of Object.entries(misses)) if (urls[u] && String(urls[u]).slice(0, 10) > m.at) delete misses[u];
  return {
    log: {
      profile_fingerprint: A.profile_fingerprint ?? B.profile_fingerprint ?? null,
      updated_at: (A.updated_at ?? '') > (B.updated_at ?? '') ? A.updated_at : B.updated_at,
      urls,
      ...(Object.keys(misses).length ? { misses } : {}),
    },
    note: fpMatch
      ? `read log: ${Object.keys(urls).length} URL(s) unioned`
      : 'read log: the two sides were built under DIFFERENT track vocabularies, so it is dropped '
        + 'and rung 3 re-reads once',
  };
}

/**
 * The KPI trend (plan 94 action 17) lives inside data/kpi.json and is read by the NEXT run as its "previous". kpi.json is
 * regenerated here, so without this the regenerated file has no `trend` and the history the alarm compares against is lost
 * on every runner merge. Pick the trend from whichever side's kpi.json is newest; null when neither side has one.
 */
export function carriedTrend(bodies) {
  let best = null;
  for (const body of bodies) {
    if (!body) continue;
    let o; try { o = JSON.parse(body); } catch { continue; }
    if (!o || typeof o !== 'object' || !o.trend) continue;
    if (!best || String(o.generated_at ?? '') > String(best.generated_at ?? '')) best = o;
  }
  return best ? best.trend : null;
}

export async function main(argv = process.argv.slice(2)) {
  const flag = n => argv.includes(`--${n}`);
  const opt = (n, d = null) => {
    const hit = argv.find(a => a.startsWith(`--${n}=`));
    return hit ? hit.slice(n.length + 3) : d;
  };
  const dry = flag('dry-run');
  const oursRev = opt('ours');
  const theirsRev = opt('theirs');

  let ours, theirs, label;
  if (oursRev && theirsRev) {
    ours = `${oursRev}:`; theirs = `${theirsRev}:`;
    label = `${oursRev} and ${theirsRev}`;
  } else if (oursRev || theirsRev) {
    console.error('--ours and --theirs go together, or neither.');
    return 2;
  } else {
    const stuck = conflicted();
    if (!stuck.length) {
      console.error('No conflict in data/ to resolve.');
      console.error('For a retrospective repair, name both sides: --ours=<rev> --theirs=<rev>.');
      return 2;
    }
    // Stage 2 and stage 3 mean OPPOSITE things in a merge and in a rebase, and the only
    // callers of this tool run it inside `git pull --rebase`.
    //
    //   merge   :2: = HEAD, the branch you are on          :3: = the branch coming in
    //   rebase  :2: = the commit being replayed ONTO       :3: = the commit being replayed
    //
    // So during a rebase the labels invert: "ours", the work this run just produced, is
    // stage 3. The union itself is symmetric and does not care, but three things do: the
    // report reads backwards, `--ledger-only` would keep the WRONG corpus, and a
    // generated_at tie resolves to the upstream side and silently discards this run.
    const rebasing = existsSync(join(REPO, '.git', 'rebase-merge'))
      || existsSync(join(REPO, '.git', 'rebase-apply'));
    ours = rebasing ? ':3:' : ':2:';
    theirs = rebasing ? ':2:' : ':3:';
    label = `the conflict git is holding (${stuck.length} file(s))`
      + (rebasing ? ', mid-rebase, so stage 3 is ours' : '');
  }

  console.error(`▸ resolving ${label}`);

  /* ── which corpus survives: decided first, because the ledger defers to it. ── */
  const at = rev => {
    const raw = show(rev, 'data/jobs.json');
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  };
  const ourCorpus = at(ours);
  const theirCorpus = at(theirs);
  const ourStamp = ourCorpus?.generated_at ?? null;
  const theirStamp = theirCorpus?.generated_at ?? null;

  // --ledger-only is for the case where the ledger is worth rescuing from a lineage whose
  // corpus is not. Choosing between two corpora can be a SCORING question rather than a
  // merge question, one side scored off a branch profile, the other off master, and that
  // is not a decision a merge tool should make silently by timestamp. The ledger has no
  // such ambiguity: it is strictly a record of what was seen when, so it is always unioned.
  const ledgerOnly = flag('ledger-only');
  const winner = ledgerOnly
    ? ours
    : ((Date.parse(theirStamp ?? '') || 0) > (Date.parse(ourStamp ?? '') || 0) ? theirs : ours);
  const winnerStamp = winner === theirs ? theirStamp : ourStamp;
  const winnerCorpus = winner === theirs ? theirCorpus : ourCorpus;
  console.error(ledgerOnly
    ? `▸ corpus: keeping ours, ${winnerStamp} (--ledger-only)`
    : `▸ corpus: taking the ${winner === theirs ? 'incoming' : 'current'} run, ${winnerStamp}`);

  // The codes the surviving corpus already published. `B536` -> 536, keyed by job key.
  const authoritative = {};
  for (const j of winnerCorpus?.jobs ?? []) {
    const n = Number.parseInt(String(j.pick_id ?? '').slice(1), 10);
    if (j.key && Number.isInteger(n)) authoritative[j.key] = n;
  }

  /* ── seen.json: union, never choose. ─────────────────────────────────────── */
  const rawOurs = show(ours, 'data/seen.json');
  const rawTheirs = show(theirs, 'data/seen.json');
  if (!rawOurs && !rawTheirs) {
    console.error('Neither side has data/seen.json. Nothing to union.');
    return 2;
  }
  const { seen, stats, notes } = unionSeen(
    rawOurs ? JSON.parse(rawOurs) : {},
    rawTheirs ? JSON.parse(rawTheirs) : {},
    { authoritative },
  );
  console.error(`▸ ledger: ${stats.total} entries `
    + `(${stats.in_both} in both, ${stats.only_ours} only ours, ${stats.only_theirs} only theirs`
    + `${stats.pick_n_reminted ? `, ${stats.pick_n_reminted} pick code(s) re-minted` : ''})`);
  // Every note is a disagreement between two ledgers about a fact one of them got wrong.
  // Printing them is the point: they are the only record that the union had to decide.
  for (const n of notes.slice(0, 40)) console.error(`    ${n}`);
  if (notes.length > 40) console.error(`    ...and ${notes.length - 40} more`);

  /* ── the derived files: one side, wholesale. ─────────────────────────────── */
  const writes = [];
  if (!ledgerOnly) {
    for (const p of DERIVED) {
      const body = show(winner, p);
      if (body != null) writes.push([p, body]);
    }
  }
  writes.push(['data/seen.json', JSON.stringify(seen, null, 2) + '\n']);

  /**
   * data/kpi.json: REGENERATED, not selected.
   *
   * Found the hard way, same day it was added: kpi.json is not a first-hand observation
   * like jobs.json (which side actually fetched what), it is a pure function of files this
   * same resolution has already fixed. Taking either side's copy wholesale, the way
   * DERIVED does, would leave a scoreboard describing a corpus that no longer exists the
   * moment this merge lands; unioning it line-by-line is exactly the JSON-conflict-marker
   * corruption that put this fix here. Regenerating it from the RESOLVED jobs/health/
   * pipeline is the only version of it that can be true after a merge.
   *
   * ledgerOnly skips this along with the rest of `writes`: a --ledger-only run does not
   * touch the corpus, so there is nothing new for the scoreboard to say.
   */
  if (!ledgerOnly) {
    const resolvedJobsBody = writes.find(([p]) => p === 'data/jobs.json')?.[1];
    const resolvedHealthBody = writes.find(([p]) => p === 'data/health.json')?.[1];
    // NEVER let the scoreboard block a real data resolution. kpi.mjs's own scout.yml wiring
    // already states the principle ("a scoreboard that cannot be computed must never stop a
    // corpus being committed") and this is the same call: buildKpis assumes a fully-formed
    // corpus row (every job carries `.fit`, every company a registry entry), which a REAL
    // committed jobs.json always does and a minimal or malformed one might not. A crash here
    // must cost the scoreboard for this merge, never the merge itself.
    if (resolvedJobsBody) {
      try {
        const jobsData = JSON.parse(resolvedJobsBody);
        const healthData = resolvedHealthBody ? JSON.parse(resolvedHealthBody) : {};
        const pipelineData = await readFile(join(REPO, 'data', 'pipeline.json'), 'utf8')
          .then(JSON.parse).catch(() => ({}));
        const debtData = await loadDataOr('coverageDebt', null, join(REPO, 'data'));
        let kitDirs = [];
        try { kitDirs = (await readdir(join(REPO, APPLICATIONS_DIR_REL), { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name); } catch { /* none */ }
        const deliveryRows = await deliveryStatus(join(REPO, APPLICATIONS_DIR_REL));
        const nowISO = new Date().toISOString();
        const trend = carriedTrend([show(ours, 'data/kpi.json'), show(theirs, 'data/kpi.json')]);
        const audits = await loadAudits(join(REPO, 'data'));
        const kpis = buildKpis({
          jobs: jobsData, pipeline: pipelineData, health: healthData, kitDirs, debt: debtData,
          deliveryRows, audits, nowISO,
        });
        writes.push(['data/kpi.json', JSON.stringify({
          generated_at: nowISO, corpus_generated_at: jobsData.generated_at ?? null,
          corpus_size: jobsData.jobs?.length ?? 0, kpis,
          ...(trend ? { trend } : {}),
        }, null, 2) + '\n']);
        console.error(`▸ kpi.json: regenerated against the resolved corpus (${kpis.filter(k => k.status === 'red').length} red)`);
      } catch (e) {
        console.error(`▸ kpi.json: could not regenerate (${e.message}), leaving it as-is rather than blocking the merge`);
      }
    }
  }

  /* ── read-log.json: unioned too, and for exactly the same reason. ────────── */
  //
  // It is a ledger, not a derived file: it records what WE fetched, so a fetch cannot rebuild
  // it. Picking a side would silently un-read one run's pages and rung 3 would re-fetch a few
  // hundred of them, which is the waste it exists to stop rather than a correctness failure,
  // but the union is one line and the alternative is a rule that has to be remembered.
  //
  // Latest wins per URL, because the value is "when did we last read this" and a later read is
  // strictly better information. If the two sides disagree about the vocabulary fingerprint,
  // the log is DROPPED: the sides were built under different track vocabularies, so neither's
  // decisions can be trusted, and one expensive re-read is the honest resolution.
  const readOurs = show(ours, 'data/read-log.json');
  const readTheirs = show(theirs, 'data/read-log.json');
  if (readOurs || readTheirs) {
    const { log: mergedReadLog, note } = unionReadLog(
      readOurs ? JSON.parse(readOurs) : null,
      readTheirs ? JSON.parse(readTheirs) : null,
    );
    console.error(`▸ ${note}`);
    writes.push(['data/read-log.json', JSON.stringify(mergedReadLog, null, 2) + '\n']);
  }

  /* ── net-cooldowns.json: unioned (docs/36 WP2). A Retry-After a run stored must not be lost to a conflict: the later `until` wins per key, expired entries drop. */
  const cdOurs = show(ours, 'data/net-cooldowns.json');
  const cdTheirs = show(theirs, 'data/net-cooldowns.json');
  if (cdOurs || cdTheirs) {
    const merged = mergeCooldowns(cdOurs ? JSON.parse(cdOurs) : null, cdTheirs ? JSON.parse(cdTheirs) : null);
    console.error(`▸ net cooldowns: ${Object.keys(merged.cooldowns).length} in force after the union`);
    writes.push(['data/net-cooldowns.json', JSON.stringify(merged, null, 2) + '\n']);
  }

  // The digests are the same artefact as the corpus and travel with it. A dated digest
  // from the losing run is exactly the orphan verify-data.mjs exists to catch, so the
  // winner's digest directory replaces the merged one rather than joining it.
  const digestFiles = new Set();
  for (const rev of [ours, theirs]) {
    let listing;
    try {
      const ref = rev.replace(/:$/, '');
      listing = /^:\d:$/.test(rev)
        ? git('ls-files', '--', 'data/digest')
        : git('ls-tree', '--name-only', ref, 'data/digest/');
    } catch { continue; }
    for (const f of listing.split('\n').map(s => s.trim()).filter(Boolean)) digestFiles.add(f);
  }
  // A digest is kept only if it is CONSISTENT with the surviving corpus, not merely if the
  // winning side happens to carry it. Provenance is the weaker test: a digest from the
  // losing run can reach `ours` through an earlier clean merge, which is exactly how
  // 2026-08-19.md and new.md ended up beside a 2026-08-18 corpus. Two rules do it:
  //
  //   * a dated digest may be older than the corpus (that is history) but never newer
  //   * a pulse artefact must name codes the corpus can resolve, or `/pick` answers that
  //     the role does not exist
  const corpusDate = String(winnerStamp ?? '').slice(0, 10);
  const livePicks = new Set((winnerCorpus?.jobs ?? []).map(j => j.pick_id).filter(Boolean));
  const keptDigests = new Set();
  const droppedDigests = [];

  for (const p of digestFiles) {
    const name = p.slice(p.lastIndexOf('/') + 1);
    const body = show(winner, p) ?? show(winner === ours ? theirs : ours, p);
    if (body == null) { droppedDigests.push([p, 'neither side carries it']); continue; }

    const dated = name.match(/^(\d{4}-\d{2}-\d{2})\.md$/);
    if (dated && corpusDate && dated[1] > corpusDate) {
      droppedDigests.push([p, `dated ${dated[1]}, after the surviving corpus (${corpusDate})`]);
      continue;
    }
    if (name === 'new.md' && livePicks.size) {
      // Every band scout mints, `D` (rescue) included. A letter missing here means a digest
      // full of dead codes survives a merge that exists to drop exactly that.
      const codes = [...new Set([...body.matchAll(/`([A-FW]\d+)`/g)].map(m => m[1]))];
      const dead = codes.filter(c => !livePicks.has(c));
      if (dead.length) {
        droppedDigests.push([p, `${dead.length} of ${codes.length} pick codes do not resolve in the surviving corpus`]);
        continue;
      }
    }

    keptDigests.add(p);
    // In --ledger-only the winner's digests are already on disk; rewriting them would be a
    // no-op that muddies the report. What still has to happen is the DROP below.
    if (!ledgerOnly && show(winner, p) != null) writes.push([p, body]);
  }
  for (const [p, why] of droppedDigests) console.error(`▸ dropping ${p}: ${why}`);

  if (dry) {
    console.error('');
    console.error(`--dry-run: would write ${writes.length} file(s) and drop ${droppedDigests.length}.`);
    return 0;
  }

  for (const [p, body] of writes) {
    const abs = join(REPO, p);
    await mkdir(dirname(abs), { recursive: true });
    await writeFileAtomic(abs, body, 'utf8');
  }
  for (const [p] of droppedDigests) await rm(join(REPO, p), { force: true });

  /* ── refuse to leave the directory in a state the checker rejects. ───────── */
  const { problems } = await verifyData(join(REPO, 'data'));
  if (problems.length) {
    console.error('');
    console.error(`✗ the resolution is still inconsistent (${problems.length} problem(s)):`);
    for (const p of problems) console.error(`    ${p.check}: ${p.detail}`);
    console.error('');
    console.error('Nothing was reverted, inspect and fix before staging.');
    return 1;
  }

  console.error('');
  console.error(`✓ data/ resolved and consistent. Stage it with: git add data/ && git add -u data/digest`);
  return 0;
}

if (isEntrypoint(import.meta.url)) runAsCommand(main);

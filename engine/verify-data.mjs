#!/usr/bin/env node
/**
 * verify-data.mjs, is `data/` internally consistent, or did something merge it?
 *
 *   node engine/verify-data.mjs          check the committed data directory
 *   node engine/verify-data.mjs --quiet  say nothing on success
 *
 * Why this exists
 * ---------------
 * `data/` is six files written by one run, in one block, at the end of `scout.mjs`. That
 * makes them a single artefact wearing six filenames, and nothing anywhere asserted it.
 *
 * On 2026-08-19 merge ccacb90 resolved a conflict across all six by hand. The corpus, the
 * ledger and `latest.md` came from the 2026-08-18 sweep; `data/digest/2026-08-19.md` came
 * in cleanly from the other side and stayed, an orphan describing a corpus that is no
 * longer in the repo. A reader listing `data/digest/` sees a file dated later than the one
 * called "latest". Nothing failed, nothing warned, and the state is still there.
 *
 * The failure shape is the one the house rules single out: silent, plausible, and only
 * visible to someone who thought to compare two files nobody compares. So it gets a
 * detector rather than a paragraph, and the detector runs in the suite.
 *
 * What it will NOT do: rebuild, repair or delete anything. It reports and exits non-zero.
 * `merge-data.mjs` is the thing that resolves; conflating the two would give a checker the
 * power to make its own check pass.
 */

import { readFile, readdir, stat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PIPELINE_STATES } from './lib/store.mjs';
import { campaignOf, isActionable } from './lib/campaign.mjs';
import { loadData } from './lib/loaders.mjs';
import { brokenStages } from './lib/stage.mjs';
import { FAMILIES, describeProblem, readJsonFileExact, shapeProblems, shapeVersions } from './lib/loaders.mjs';
import { isEntrypoint, runAsCommand } from './lib/entrypoint.mjs';
import { APPLICATIONS_DIR_REL } from './lib/paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');
// Honours YOUWORK_DATA_DIR exactly as store.mjs does. Without it, a session verifying a run
// it had just written into a temp directory got a confident pass about the REAL data/ instead,
// which is the checker telling you about a directory you did not ask about.
const DATA = process.env.YOUWORK_DATA_DIR || join(REPO, 'data');

const exists = async p => { try { await stat(p); return true; } catch { return false; } };

/** `# Open roles for you, 2026-08-18` -> `2026-08-18` */
const digestDate = text => (text.match(/^# Open roles for you, (\d{4}-\d{2}-\d{2})/m) ?? [])[1] ?? null;
/** `**8 roles worth your time, 7 new since the last run, 2026-08-18**` -> `2026-08-18` */
const briefDate = text => (text.match(/(\d{4}-\d{2}-\d{2})\*\*/) ?? [])[1] ?? null;

const DATED = /^(\d{4}-\d{2}-\d{2})\.md$/;

/**
 * @param {string} dataDir
 * @returns {Promise<{problems: {check: string, detail: string}[], facts: object}>}
 */
export async function verifyData(dataDir = DATA) {
  const problems = [];
  const facts = {};
  const fail = (check, detail) => problems.push({ check, detail });

  const digestDir = join(dataDir, 'digest');
  // Hoisted: the campaign checks below read the rendered document, and the document is the only
  // place a renderer that stopped honouring the campaign split can be caught.
  let latest = null;

  // ── 1. The corpus itself parses and says when it was made.
  let jobs;
  try {
    jobs = await loadData('jobs', { dir: dataDir, shape: 'off' });
  } catch (e) {
    fail('jobs.json parses', e.message);
    return { problems, facts };
  }
  const generated = jobs.generated_at;
  facts.generated_at = generated;
  facts.job_count = jobs.jobs?.length ?? 0;
  if (!generated) fail('jobs.json states generated_at', 'missing');
  if (!Array.isArray(jobs.jobs)) fail('jobs.json carries a jobs array', 'missing or not an array');

  const runDate = String(generated ?? '').slice(0, 10);

  // One row per requisition. The key is the identity seen.json, the pick code and the pipeline all
  // join on, so a corpus that publishes one twice counts it twice and every join answers for both.
  if (Array.isArray(jobs.jobs)) {
    const count = new Map();
    for (const j of jobs.jobs) count.set(j.key, (count.get(j.key) ?? 0) + 1);
    const dup = [...count].filter(([, n]) => n > 1);
    if (dup.length) {
      fail('every requisition key appears once in jobs.json',
        `${dup.length} key(s) published more than once: ${dup.slice(0, 5).map(([k, n]) => `${k} x${n}`).join(', ')}. `
        + 'node engine/rerender.mjs collapses exact copies.');
    }
  }

  // ── 2. health.json is written by the same run, in the same block.
  if (await exists(join(dataDir, 'health.json'))) {
    const health = await loadData('health', { dir: dataDir, shape: 'off' });
    facts.health_generated_at = health.generated_at ?? null;
    if (health.generated_at && generated && health.generated_at !== generated) {
      fail('health.json is from the same run as jobs.json',
        `jobs.json says ${generated}, health.json says ${health.generated_at}. `
        + 'They are written seconds apart by one run, so a difference means two runs were merged.');
    }
    // docs/36 WP2: a stored cooldown never lasts longer than a day past the run that wrote it, whatever a server said.
    if (await exists(join(dataDir, 'net-cooldowns.json'))) {
      const doc = await loadData('netCooldowns', { dir: dataDir, shape: 'off', tolerant: true, fallback: null });
      const at = Date.parse(doc?.generated_at);
      const over = Object.entries(doc?.cooldowns ?? {}).filter(([, v]) => !(Date.parse(v?.until) > 0) || (at > 0 && Date.parse(v.until) > at + 86400 * 1000 + 1000)).map(([k]) => k);
      facts.net_cooldowns = Object.keys(doc?.cooldowns ?? {}).length;
      if (over.length) fail('every stored cooldown is a date no more than a day past the run that wrote it', `net-cooldowns.json: ${over.join(', ')}`);
    }
    // docs/36 5.4 (WP3): from the run that wrote `row_provenance_version`, every published row says which route read it and every held row why.
    if (health.row_provenance_version >= 1) {
      const rows = jobs.jobs ?? [];
      const noRoute = rows.filter(j => !j.read_route).length;
      const noReason = rows.filter(j => j.held_from && !j.held_reason).length;
      facts.rows_without_read_route = noRoute; facts.held_rows_without_reason = noReason;
      if (noRoute || noReason) fail('every published row carries read_route, and every held row held_reason', `${noRoute} row(s) without read_route, ${noReason} held row(s) without held_reason`);
    }
    // plan 94 action 7: a run that recorded its stages must have them add up (rows in + added = rows out + dropped). Older files carry no `stages`.
    if (health.stages !== undefined) {
      const broken = brokenStages(health.stages);
      if (broken.length) {
        fail('every recorded sweep stage accounts for its rows',
          `health.stages has stage(s) whose rows in plus added do not equal rows out plus dropped: ${broken.join(', ')}. A stage lost or invented a row without a reason.`);
      }
    }
  }

  // ── 3, 4, 5. The digest she reads, the dated copy of it, and nothing newer than either.
  if (await exists(digestDir)) {
    const files = await readdir(digestDir);
    const dated = files.filter(f => DATED.test(f)).sort();
    facts.dated_digests = dated.length;

    if (files.includes('latest.md')) {
      latest = await readFile(join(digestDir, 'latest.md'), 'utf8');
      const d = digestDate(latest);
      facts.latest_date = d;
      if (d && runDate && d !== runDate) {
        fail('latest.md describes the committed corpus',
          `jobs.json is from ${runDate} and latest.md is headed ${d}. `
          + 'The candidate reads latest.md; it is describing a corpus that is not the one in the repo.');
      }
      if (d && files.includes(`${d}.md`)) {
        const sameDay = await readFile(join(digestDir, `${d}.md`), 'utf8');
        if (sameDay !== latest) {
          fail('latest.md matches its own dated copy',
            `${d}.md and latest.md are both from ${d} and differ. They are written from one `
            + 'string in one block, so a difference means one of them came from another run.');
        }
      }
    }

    const newest = dated.length ? dated[dated.length - 1].slice(0, 10) : null;
    facts.newest_dated_digest = newest;
    if (newest && runDate && newest > runDate) {
      fail('no dated digest is newer than the corpus',
        `${newest}.md exists but jobs.json is from ${runDate}. That file describes a run whose `
        + 'corpus is not committed here, which is exactly what a by-side merge resolution leaves behind.');
    }

    if (files.includes('brief.md')) {
      const d = briefDate(await readFile(join(digestDir, 'brief.md'), 'utf8'));
      facts.brief_date = d;
      if (d && runDate && d !== runDate) {
        fail('brief.md describes the committed corpus',
          `jobs.json is from ${runDate} and brief.md is dated ${d}.`);
      }
    }

    // Every code she can type back has to resolve. `kit.mjs` looks a pick code up in
    // jobs.json and nowhere else, so a digest naming a code the corpus does not carry is
    // not a cosmetic mismatch: it is `/pick B536` answering that the role does not exist,
    // for a role she was just told was posted today. Measured on 2026-08-19, all six codes
    // in new.md were absent from the committed corpus.
    const live = new Set((jobs.jobs ?? []).map(j => j.pick_id).filter(Boolean));
    facts.unresolvable_codes = 0;
    if (live.size) {
      for (const f of ['latest.md', 'brief.md', 'new.md']) {
        if (!files.includes(f)) continue;
        const text = await readFile(join(digestDir, f), 'utf8');
        // Every band scout can mint, including `D` (rescue). A band missing from this pattern
        // is a band whose codes are never checked, which is the opposite of what this guard is
        // for: it exists so a code she can type always resolves.
        const codes = [...new Set([...text.matchAll(/`([A-FW]\d+)`/g)].map(m => m[1]))];
        const dead = codes.filter(c => !live.has(c));
        facts.unresolvable_codes += dead.length;
        if (dead.length) {
          fail(`every pick code in ${f} resolves in the corpus`,
            `${dead.length} of ${codes.length} code(s) are not in jobs.json, e.g. ${dead.slice(0, 4).join(', ')}. `
            + 'kit.mjs resolves a code against jobs.json alone, so the candidate would be told the role does not exist.');
        }
      }
    }
  }

  // ── 6. The ledger knows about every job in the corpus.
  if (await exists(join(dataDir, 'seen.json'))) {
    const seen = await loadData('seen', { dir: dataDir, shape: 'off' });
    facts.seen_entries = Object.keys(seen).length;

    const missing = (jobs.jobs ?? []).filter(j => j.key && !seen[j.key]).map(j => j.key);
    if (missing.length) {
      fail('every job in the corpus is in the ledger',
        `${missing.length} job(s) in jobs.json have no seen.json entry, e.g. ${missing.slice(0, 3).join(', ')}. `
        + 'The ledger is the only file a fetch cannot rebuild, so a gap here is a real loss.');
    }

    // A pick code is an identity. Two keys holding one number means two live requisitions
    // answer to the same thing she types back.
    const byN = new Map();
    for (const [k, v] of Object.entries(seen)) {
      if (!Number.isInteger(v?.pick_n)) continue;
      if (!byN.has(v.pick_n)) byN.set(v.pick_n, []);
      byN.get(v.pick_n).push(k);
    }
    // The corpus and the ledger must agree on what a code names. jobs.json embeds the
    // rendered `pick_id` and seen.json holds the `pick_n` the NEXT run will render from,
    // so a divergence is invisible today and changes the code under her tomorrow.
    const drifted = (jobs.jobs ?? []).filter(j => {
      const n = Number.parseInt(String(j.pick_id ?? '').slice(1), 10);
      const ledger = seen[j.key]?.pick_n;
      return Number.isInteger(n) && Number.isInteger(ledger) && n !== ledger;
    });
    facts.pick_code_drift = drifted.length;
    if (drifted.length) {
      fail('the corpus and the ledger agree on every pick code',
        `${drifted.length} job(s) carry a pick_id that differs from the ledger's pick_n, e.g. `
        + drifted.slice(0, 3).map(j => `${j.key} is ${j.pick_id} but the ledger says ${seen[j.key].pick_n}`).join('; ')
        + '. The next run renders from the ledger, so the code the candidate was shown changes under them.');
    }

    const collisions = [...byN.entries()].filter(([, ks]) => ks.length > 1);
    facts.pick_n_collisions = collisions.length;
    if (collisions.length) {
      fail('every pick code identifies one requisition',
        `${collisions.length} pick code(s) are held by more than one key, e.g. `
        + collisions.slice(0, 2).map(([n, ks]) => `${n} -> ${ks.join(' + ')}`).join('; '));
    }

    // closed and closed_at travel together or the entry is unprunable and undatable.
    const halfClosed = Object.entries(seen)
      .filter(([, v]) => Boolean(v?.closed) !== Boolean(v?.closed_at))
      .map(([k]) => k);
    if (halfClosed.length) {
      fail('closed entries carry the date they closed',
        `${halfClosed.length} entr(ies) set one of closed/closed_at without the other, e.g. `
        + halfClosed.slice(0, 3).join(', ') + '. pruneSeen needs both and keeps these forever.');
    }
  }

  // ── 7. No half-written file left by a crashed writer is sitting in the commit path.
  //      store.mjs writes `<path>.tmp` and renames; `git add -A data/` would commit a
  //      leftover, and a `.tmp` next to a real file reads as a backup rather than debris.
  //
  // Walks the WHOLE tree, not just data/ and data/digest. `git add -A data/` commits anything
  // underneath it, so debris in data/probes/ or data/inbox/ was passing the one gate written
  // to catch exactly that. store.mjs's sweepTempFiles already recursed; this did not, so the
  // detector was narrower than the cleaner it is meant to check.
  const strays = [];
  const walkForStrays = async d => {
    let entries;
    try { entries = await readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walkForStrays(p);
      else if (e.name.endsWith('.tmp')) strays.push(p);
    }
  };
  await walkForStrays(dataDir);
  if (strays.length) {
    fail('no half-written temp files in data/',
      strays.join(', ') + ', a writer crashed mid-write, or a rename did not land.');
  }

  // ── 8. pipeline.json, the one ledger in data/ a fetch cannot rebuild.
  //
  // Every other file here is regenerable: lose jobs.json and the next scout run rewrites it.
  // pipeline.json holds what the candidate DID (applied, was rejected, was told what verbatim), and
  // nothing anywhere can reconstruct that. It had no integrity check at all while the corpus
  // had seven, which is precisely backwards: the cheap-to-rebuild artefact was guarded and
  // the irreplaceable one was not.
  //
  // A row whose `state` is not a state is the specific failure that matters, because
  // outcomes.mjs filters those out to keep a typo from corrupting a response rate. Filtered
  // out means invisible: the application still exists, and every report silently stops
  // counting it.
  const pipelinePath = join(dataDir, 'pipeline.json');
  if (await exists(pipelinePath)) {
    let pipeline;
    try {
      pipeline = await loadData('pipeline', { path: pipelinePath, shape: 'off' });
    } catch (e) {
      fail('pipeline.json parses', e.message);
      pipeline = null;
    }
    if (pipeline && (typeof pipeline !== 'object' || Array.isArray(pipeline))) {
      fail('pipeline.json is an object keyed by requisition', `got ${Array.isArray(pipeline) ? 'an array' : typeof pipeline}`);
      pipeline = null;
    }
    if (pipeline) {
      facts.pipeline_entries = Object.keys(pipeline).length;
      for (const [key, e] of Object.entries(pipeline)) {
        if (!e || typeof e !== 'object') {
          fail('every pipeline entry is an object', `${key} holds ${e === null ? 'null' : typeof e}`);
          continue;
        }
        if (!PIPELINE_STATES.includes(e.state)) {
          fail('every pipeline entry is in a known state',
            `${key} is in state "${e.state ?? '(missing)'}", which no reader matches, so the application is invisible to every report. Expected one of: ${PIPELINE_STATES.join(', ')}`);
        }
        if (e.key && e.key !== key) {
          fail('a pipeline entry agrees with its own key',
            `${key} carries key "${e.key}". advance() writes both, so a disagreement means the file was hand-edited and one of the two is now wrong.`);
        }
        if (e.history !== undefined && !Array.isArray(e.history)) {
          fail('a pipeline history is an array', `${key} carries history of type ${typeof e.history}`);
        }
        // history is append-only and ordered. Out-of-order timestamps mean a lag computed
        // from it (days to response) is measuring backwards, which reads as a fast reply.
        const hist = Array.isArray(e.history) ? e.history : [];
        for (let i = 1; i < hist.length; i++) {
          const prev = Date.parse(hist[i - 1]?.at);
          const cur = Date.parse(hist[i]?.at);
          if (Number.isFinite(prev) && Number.isFinite(cur) && cur < prev) {
            fail('a pipeline history runs forwards in time',
              `${key} step ${i} (${hist[i].state} at ${hist[i].at}) predates step ${i - 1} (${hist[i - 1].state} at ${hist[i - 1].at}), so any elapsed-days figure read from it is wrong.`);
            break;
          }
        }
      }

      /**
       * ── The corpus and the campaign ledger have to agree about what she has already done.
       *
       * Only checked on a corpus that CLAIMS to have applied the rule. `counts.in_flight` is
       * written by every run from 2026-08-27 onward; a corpus produced before it is not
       * inconsistent, it is old, and the next sweep replaces it. Gating on the claim rather
       * than on the date means the check has teeth from the first post-change run and never
       * fails a repository mid-migration, which is the difference between a check people keep
       * and a check people route around.
       */
      const claimsCampaign = jobs.counts && 'in_flight' in jobs.counts;
      if (claimsCampaign) {
        const worked = new Set(Object.entries(pipeline)
          .filter(([, v]) => v && typeof v === 'object' && !isActionable(campaignOf(v, generated)))
          .map(([k]) => k));
        const T = jobs.thresholds ?? {};
        const banded = (jobs.jobs ?? []).filter(j => j.geo?.verdict !== 'ambiguous' && !j.rescued);

        /**
         * The PUBLISHED apply band, not the scored one.
         *
         * A first version of this check failed on any worked role that SCORED into the band,
         * and that was wrong in a way worth recording: those requisitions are open, they score
         * well, and she is genuinely working on them. Their presence in the corpus is a supply
         * fact. The defect is narrower and it is about the count: `counts.apply` is the number
         * the digest headline is built from, so it must exclude them or the two disagree.
         */
        const publishable = banded.filter(j => !worked.has(j.key) && (j.fit?.score ?? 0) >= (T.apply ?? Infinity));
        if (jobs.counts.apply !== publishable.length) {
          fail('the published apply band excludes work the candidate has already done',
            `jobs.json counts.apply is ${jobs.counts.apply} and ${publishable.length} banded role(s) both `
            + 'clear the apply bar and have no open campaign record. The headline the candidate reads is built from '
            + 'this number, so a difference means it is counting roles whose kits are already built.');
        }
        // The bands and the in-flight bucket must account for every banded row, or a role was
        // dropped between the corpus and the counts and nothing would say which.
        const summed = (jobs.counts.apply ?? 0) + (jobs.counts.referral ?? 0)
          + (jobs.counts.below_referral_bar ?? 0) + (jobs.counts.in_flight ?? 0);
        if (summed !== banded.length) {
          fail('the band counts account for every in-box role',
            `jobs.json counts sum to ${summed} and the corpus holds ${banded.length} banded roles. `
            + 'A role in neither a band nor the in-flight bucket has been silently dropped.');
        }

        /**
         * And the DOCUMENT, which is the thing she actually acts on.
         *
         * The counts can be right while the renderer is wrong, and on 2026-08-27 they were: the
         * corpus, the ledger and the digest were three separate worlds. A check on the numbers
         * alone would not have caught it.
         */
        if (latest) {
          const section = (latest.split('## ✅ Apply now')[1] ?? '').split('\n## ')[0];
          const leaked = banded.filter(j => worked.has(j.key) && j.pick_id && section.includes(`\`${j.pick_id}\``));
          if (leaked.length) {
            fail('the digest does not list worked roles under "Apply now"',
              `${leaked.map(j => `${j.pick_id} ${j.company}`).join(', ')} appear in latest.md's apply section and `
              + 'data/pipeline.json says the candidate has already acted on them. The document is telling the candidate to redo '
              + 'work the candidate has finished.');
          }
        }
      }

      /**
       * A kit on disk that the ledger does not claim.
       *
       * `applications/` held two directories built from `engine/test/fixtures/feeds.json` by a
       * `--fixtures` run and committed: requisition ids R0099 and R0100, fit scores of exactly
       * 100 on a scale whose real maximum was 80, and Workday apply URLs that resolve to
       * nothing. They were diagnosed on 2026-08-24, written up in lib/outcomes.mjs, and left in
       * the tree, which is a finding filed instead of fixed. Worse than an orphan: a fabricated
       * requisition sitting where a session could pick it up, against the one rule this repo
       * states in capitals ("never invent a posting").
       */
      const orphans = [];
      const trackedDirs = new Set(Object.values(pipeline)
        .map(v => (v && typeof v === 'object' ? v.dir : null))
        .filter(Boolean).map(x => String(x).replace(/^applications\//, '')));
      try {
        const appsRoot = join(dataDir, '..', APPLICATIONS_DIR_REL);
        for (const d of await readdir(appsRoot, { withFileTypes: true })) {
          if (!d.isDirectory()) continue;
          let key = null;
          try { key = (await readJsonFileExact(join(appsRoot, d.name, 'job.json'))).key ?? null; } catch { /* no job.json */ }
          if (trackedDirs.has(d.name)) continue;
          if (key && pipeline[key]) continue;
          orphans.push(`${d.name}${key ? ` (${key})` : ' (no job.json)'}`);
        }
      } catch { /* no applications/ directory is fine */ }
      facts.orphan_kits = orphans.length;
      if (orphans.length) {
        fail('every kit on disk is claimed by the ledger',
          `${orphans.length} kit director${orphans.length === 1 ? 'y is' : 'ies are'} not in data/pipeline.json: `
          + `${orphans.join(', ')}. A kit nothing tracks is invisible to the stall alarm, and the last two `
          + 'that turned up this way were synthetic rows a --fixtures run had committed.');
      }
    }
  }

  /**
   * `posted_at_precision` is a closed vocabulary, or it is decoration.
   *
   * A row may carry no precision at all (a corpus written before 2026-08-27), and a row with no
   * date carries none by definition. What it may not do is carry a value no reader matches,
   * because every consumer treats "not at_least" as "trust this date".
   */
  const PRECISIONS = ['exact', 'at_least'];
  const badPrecision = (jobs.jobs ?? []).filter(j => j.posted_at_precision != null && !PRECISIONS.includes(j.posted_at_precision));
  if (badPrecision.length) {
    fail('every posted-date precision is a value a reader matches',
      `${badPrecision.length} row(s) carry posted_at_precision outside ${PRECISIONS.join('/')}, `
      + `first: ${badPrecision[0].key} = ${JSON.stringify(badPrecision[0].posted_at_precision)}. `
      + 'Anything not recognised as a floor is read as an exact date.');
  }
  const datedNoPrecision = (jobs.jobs ?? []).filter(j => j.posted_at && j.posted_at_precision == null);
  facts.dated_rows_without_precision = datedNoPrecision.length;

  /**
   * `data/kpi.json` parses, or it does not exist at all.
   *
   * Found the hard way, same day it happened: kpi.json was added without the `-merge`
   * attribute every other file this repo writes on every sweep already carries (see
   * .gitattributes). Two runs writing it concurrently (or this branch merging against a
   * moving master) produced literal unresolved conflict markers COMMITTED as the file's
   * content, invalid JSON, and nothing noticed because nothing checked. Optional file
   * (a corpus predating the scoreboard has none, which is fine); present-but-unparseable
   * is not.
   */
  if (await exists(join(dataDir, 'kpi.json'))) {
    try {
      await loadData('kpi', { dir: dataDir, shape: 'off' });
      facts.kpi_present = true;
    } catch (e) {
      fail('data/kpi.json parses',
        `${e.message}. Likely an unprotected concurrent write: kpi.json needs the same `
        + '-merge attribute in .gitattributes every other generated data file already carries. '
        + '`node engine/kpi.mjs --write` regenerates a clean one from the current corpus.');
    }
  }

  /**
   * `data/practice.json` (the daily interview practice state, written by `node engine/practice.mjs`): optional, but if it is
   * there it parses, and every rep and saved line names a question, track and slot the bank really has. A rename in the bank
   * that left her history pointing at nothing would otherwise show up as a question she "never practised".
   */
  if (await exists(join(dataDir, 'practice.json'))) {
    try {
      const st = await readJsonFileExact(join(dataDir, 'practice.json'));
      const { loadBank, TRACKS } = await import('./lib/practice.mjs');
      const bank = loadBank();
      const byId = new Map(bank.questions.map(q => [q.id, q]));
      const bad = [];
      for (const r of st.reps ?? []) {
        const q = byId.get(r.question_id);
        if (!q) bad.push(`rep names unknown question ${r.question_id}`);
        else if (!TRACKS.includes(r.track) || !q.tracks.includes(r.track)) bad.push(`rep ${r.question_id} names track ${r.track}, which it does not serve`);
      }
      for (const id of Object.keys(st.slots ?? {})) if (!bank.slots[id] || bank.slots[id].about !== 'her') bad.push(`saved line ${id} is not a slot about her`);
      if (bad.length) fail('data/practice.json matches the practice bank', bad.join('; '));
      else facts.practice_reps = (st.reps ?? []).length;
    } catch (e) {
      fail('data/practice.json parses', `${e.message}. It needs the -merge attribute in .gitattributes; \`node engine/practice.mjs status\` shows what it holds.`);
    }
  }

  // ── Shape. Every data file that exists has the shape its readers need, by the SAME definitions lib/loaders.mjs checks every
  // reader against (plan 94 action 8, gate 3): a field renamed in one writer is named here, with its path and how many places.
  facts.shape_versions = shapeVersions();
  for (const family of Object.keys(FAMILIES)) {
    const file = FAMILIES[family].file;
    if (!(await exists(join(dataDir, file)))) continue;
    let value;
    try { value = await loadData(family, { dir: dataDir, shape: 'off' }); } catch (e) {
      if (family !== 'jobs' && family !== 'pipeline') fail(`${file} parses`, e.message);
      continue;
    }
    const found = shapeProblems(family, value);
    if (found.length) fail(`${file} has the shape its readers need`, `${found.map(describeProblem).join('; ')} (${family} shape version ${FAMILIES[family].version})`);
  }

  return { problems, facts };
}

/* ────────────────────────────────────────────────────────────────────── CLI */

export async function main(argv = process.argv.slice(2)) {
  const quiet = argv.includes('--quiet');
  const { problems, facts } = await verifyData();

  if (!problems.length) {
    if (!quiet) {
      console.log(`data/ is consistent: corpus ${facts.generated_at}, ${facts.job_count} roles, `
        + `${facts.seen_entries} ledger entries, ${facts.dated_digests} dated digests.`);
    }
    return 0;
  }

  console.error(`data/ is INCONSISTENT: ${problems.length} problem(s).`);
  console.error('');
  for (const p of problems) {
    console.error(`  ✗ ${p.check}`);
    console.error(`    ${p.detail}`);
    console.error('');
  }
  console.error('If this followed a merge, resolve it with `node engine/merge-data.mjs`');
  console.error('rather than by hand: the ledger has to be unioned, not chosen.');
  return 1;
}

if (isEntrypoint(import.meta.url)) await runAsCommand(main, { onError: false });

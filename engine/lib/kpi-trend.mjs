/**
 * The trend block of data/kpi.json (framework robustness plan 94, action 17).
 *
 * `data/kpi.json` holds one point; the history is `git log -p data/kpi.json`. A person reading that history wants four
 * numbers that say whether the SEARCH is shrinking, and a line that says so when it does, rather than a drop that sits unread
 * until an application fails to appear. Two pure functions, no network, no clock, no file reads, so the suite proves them
 * with plain objects:
 *
 *   trendNumbers   the numbers: employers answering, employers with an apply or referral position, positions published per box
 *   evaluateTrend  the block written under `trend` in kpi.json: the numbers, the baseline they were compared with, the alarms
 *
 * Why 10 percent. Measured 2026-11-15 over the 8 points data/kpi.json and data/health.json carry for the last 30 days
 * (git log -p): between two consecutive sweeps the employers answering moved 507 to 508, 508 to 526, 526 to 540 (a rise, the
 * registry grew) and the in-box positions 2116, 2097, 2123, 2127, 2136, 2134, 2144: never more than 1 percent down. The apply
 * band moved 104, 103, 102, 101: 3 percent over the whole window. The one real event, the 2026-11-14 pulse that lost 87
 * Workday employers to HTTP 521, dropped employers answering 17.5 percent (508 to 419) and in-box positions 27 percent (2127 to
 * 1553). So the share sits between the noise (at most 3 percent) and the event (at least 17 percent), and a share of 10 leaves
 * a factor of three each way.
 *
 * What it never alarms on, by construction:
 *   - a PULSE. A pulse is additive and reads only part of the registry, so its numbers are recorded and never compared; the
 *     last sweep's numbers are carried forward untouched and the next sweep compares against them.
 *   - a point with no earlier sweep, a number the earlier sweep did not have, or a number this run could not measure.
 *   - a base under `minBase`: 5 down to 4 is 20 percent of nothing.
 *   - the same health.json read twice (kpi.mjs --write runs after a pulse that wrote nothing): the earlier verdict is kept.
 * What it labels instead of calling a regression: a sweep run while health.json names an outage (lib/outage.mjs). An outage
 * is one host failing many employers, and its drop is named as such. An outage sweep is NOT kept as the baseline, so the next
 * healthy sweep is compared with the last healthy one.
 */

/** The stated share. A drop of MORE than this fraction of the earlier value alarms. */
export const DROP_SHARE = 0.10;
/** An earlier value under this is too small for a share to mean anything. */
export const MIN_BASE = 20;

/** The ids compared, in the order they are written. The box ones are `positions_published_<box>`. */
export const TREND_IDS = ['employers_answering', 'employers_with_apply_or_referral_position', 'positions_published_normal', 'positions_published_extended', 'positions_published_remote'];

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * @param {object} p
 * @param {object} p.jobs        this box's jobs.json
 * @param {object} p.health      this box's health.json
 * @param {string} p.box         'normal' | 'extended' | 'remote', which corpus `jobs` is
 * @param {object} [p.siblings]  {extended, remote} jobs.json of the other boxes when they sit beside this one, else absent
 */
export function trendNumbers({ jobs, health = {}, box = 'normal', siblings = {} }) {
  const rows = jobs?.jobs ?? [];
  const bar = num(jobs?.thresholds?.apply_with_referral);
  // The same rows the apply and referral bands are drawn from: in the box (not location-unclear) and not a rescue.
  const employers = new Set();
  if (bar != null) {
    for (const j of rows) {
      if (j.geo?.verdict === 'ambiguous' || j.rescued) continue;
      if ((j.fit?.score ?? 0) >= bar) employers.add(j.company_id ?? j.company);
    }
  }
  const published = { normal: null, extended: null, remote: null };
  if (jobs?.jobs) published[box] = rows.length;
  for (const b of ['extended', 'remote']) if (b !== box && siblings?.[b]?.jobs) published[b] = siblings[b].jobs.length;
  return {
    employers_answering: num(health.companies_ok),
    employers_with_apply_or_referral_position: bar == null ? null : employers.size,
    positions_published_normal: published.normal,
    positions_published_extended: published.extended,
    positions_published_remote: published.remote,
  };
}

/**
 * @param {object} p
 * @param {object} p.numbers            from trendNumbers
 * @param {object} p.health             this box's health.json (generated_at, outage, pulse_run)
 * @param {object|null} p.previous      the `trend` block of the kpi.json being replaced, or null
 * @param {string} p.box
 */
export function evaluateTrend({ numbers, health = {}, previous = null, box = 'normal', share = DROP_SHARE, minBase = MIN_BASE }) {
  const healthAt = health.generated_at ?? null;
  const runKind = health.pulse_run ? 'pulse' : 'sweep';
  const outage = health.outage ? { signature: health.outage.outages?.[0]?.signature ?? null, employers: health.outage.failed ?? null } : null;

  // The same read twice is not a new sweep: keep what was already decided about it.
  if (previous && healthAt && previous.health_generated_at === healthAt && previous.run_kind === runKind) {
    return { ...previous, numbers, repeated_read: true };
  }

  const out = {
    box, run_kind: runKind, health_generated_at: healthAt, outage,
    drop_share: share, min_base: minBase,
    numbers, compared_with: null, compared: false, reason: null, alarms: [], last_sweep: previous?.last_sweep ?? null,
  };

  if (runKind === 'pulse') {
    out.reason = 'pulse: additive and partial, recorded and never compared; the last sweep stays the baseline';
    return out;
  }

  const base = previous?.last_sweep ?? null;
  if (!base) out.reason = 'no earlier sweep to compare with';
  else {
    out.compared = true;
    out.compared_with = { health_generated_at: base.health_generated_at, numbers: base.numbers };
    // Another box's count is recorded for the reader but judged in that box's own series: it was read by a different sweep, and
    // THIS run's outage flag says nothing about it.
    for (const id of TREND_IDS) {
      if (id.startsWith('positions_published_') && id !== `positions_published_${box}`) continue;
      const was = num(base.numbers?.[id]);
      const now = num(numbers?.[id]);
      if (was == null || now == null || was < minBase) continue;
      const dropped = (was - now) / was;
      if (dropped > share) {
        out.alarms.push({ id, kind: outage ? 'outage' : 'regression', previous: was, current: now, drop_share: Number(dropped.toFixed(3)) });
      }
    }
    out.reason = out.alarms.length ? null : 'no number dropped by more than the stated share';
  }

  // Only a healthy sweep becomes the next baseline.
  if (!outage) out.last_sweep = { health_generated_at: healthAt, numbers };
  return out;
}

/** The lines kpi.mjs prints under the scoreboard. */
export function trendLines(trend) {
  if (!trend) return [];
  const pct = s => `${Math.round(s * 1000) / 10}%`;
  const L = [];
  for (const a of trend.alarms ?? []) {
    L.push(a.kind === 'outage'
      ? `  ! OUTAGE, not a regression: ${a.id} ${a.previous} -> ${a.current} (-${pct(a.drop_share)}) while health.json names a host outage${trend.outage?.signature ? ` (${trend.outage.signature})` : ''}`
      : `  ! TREND ALARM: ${a.id} ${a.previous} -> ${a.current} (-${pct(a.drop_share)}, more than ${pct(trend.drop_share)} between two sweeps)`);
  }
  if (!(trend.alarms ?? []).length) L.push(`  Trend (${trend.run_kind}): ${trend.reason ?? 'no alarm'}`);
  return L;
}

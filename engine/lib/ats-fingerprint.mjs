/**
 * ats-fingerprint.mjs: read an ATS board out of an employer's own careers page.
 *
 * ## Why this is a module and not four lines inside discover.mjs
 *
 * F2 of the 2026-08-15 deep review: **not one of the 25 dark employers had a `careers_url`**,
 * so `sniffCareersPage` returned immediately and every repair run for them was reduced to
 * blind token guessing. That is fixed in the registry. But fixing the input exposed how weak
 * the reader itself was, and a reader that runs once a month on a runner is a reader nobody
 * can debug. Pure functions over a string can be tested in a container that cannot reach any
 * employer, which is the only place this code is ever actually read.
 *
 * ## The three bugs this file exists to not have
 *
 * 1. **The haystack was lowercased before matching.** Greenhouse and Lever tokens are lowercase
 *    by convention so nobody noticed, but a **Workday tenant and site path are case-sensitive**.
 *    Cisco's `Cisco_Careers` came back as `cisco_careers`, which answers HTTP 422, so the one
 *    high-evidence signal we had produced a site path guaranteed to fail, on precisely the
 *    Workday 422 cluster the repair loop exists to fix.
 * 2. **The Workday site pattern had no locale segment.** Real URLs are
 *    `tenant.wd1.myworkdayjobs.com/en-US/External`, and a pattern that took the first path
 *    segment captured `en-US` as the site name.
 * 3. **The `wday/cxs` API form was not recognised at all**, though it is the shape that appears
 *    in a bundle rather than in a link, and the bundle is where a client-rendered careers page
 *    keeps it.
 */

/** Boards whose token is a single opaque path segment. Lowercase by platform convention. */
const SIMPLE_FINGERPRINTS = [
  // The embedded-board form first. Its token lives in the `for=` parameter, and the path
  // segment in front of it is the platform word `embed`, which a path-first pattern would
  // happily report as the employer's board token.
  [/\b(?:job-)?boards\.greenhouse\.io\/[^"'\s>]*[?&]for=([A-Za-z0-9_-]+)/i, 'greenhouse'],
  [/\bboards\.greenhouse\.io\/([A-Za-z0-9_-]+)/i, 'greenhouse'],
  [/\bjob-boards\.greenhouse\.io\/([A-Za-z0-9_-]+)/i, 'greenhouse'],
  [/\bboards-api\.greenhouse\.io\/v1\/boards\/([A-Za-z0-9_-]+)/i, 'greenhouse'],
  [/\bjobs\.lever\.co\/([A-Za-z0-9_-]+)/i, 'lever'],
  [/\bapi\.lever\.co\/v0\/postings\/([A-Za-z0-9_-]+)/i, 'lever'],
  [/\bjobs\.ashbyhq\.com\/([A-Za-z0-9_-]+)/i, 'ashby'],
  [/\bapi\.ashbyhq\.com\/posting-api\/job-board\/([A-Za-z0-9_-]+)/i, 'ashby'],
  [/\bapply\.workable\.com\/(?:api\/v3\/accounts\/)?([A-Za-z0-9_-]+)/i, 'workable'],
  [/\bjobs\.smartrecruiters\.com\/([A-Za-z0-9_-]+)/i, 'smartrecruiters'],
  [/\bapi\.smartrecruiters\.com\/v1\/companies\/([A-Za-z0-9_-]+)/i, 'smartrecruiters'],
];

/**
 * A token that is really a platform word, not an employer.
 *
 * `boards.greenhouse.io/embed/job_board` would otherwise fingerprint the employer as the
 * board token `embed`, and a repair proposing `ats: greenhouse, token: embed` is exactly the
 * kind of confident nonsense the placeholder floor was added to stop.
 */
const NOT_A_TOKEN = new Set([
  'embed', 'api', 'v1', 'v0', 'v2', 'v3', 'job_board', 'jobs', 'job', 'posting', 'postings',
  'board', 'boards', 'static', 'assets', 'js', 'css', 'images', 'www', 'careers', 'search',
]);

/**
 * Workday, which needs its own matcher because three fields have to come out intact.
 *
 * Both shapes in live use:
 *   https://<tenant>.<shard>.myworkdayjobs.com/<locale>/<Site>
 *   https://<tenant>.<shard>.myworkdayjobs.com/wday/cxs/<tenant>/<Site>/jobs
 */
export function matchWorkday(text) {
  const s = String(text ?? '');
  const cxs = s.match(/([A-Za-z0-9_-]+)\.(wd\d+)\.myworkdayjobs\.com\/wday\/cxs\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)/i);
  if (cxs) {
    return { ats: 'workday', tenant: cxs[3], shard: cxs[2].toLowerCase(), site: cxs[4], locale: null, raw: cxs[0] };
  }
  const ui = s.match(/([A-Za-z0-9_-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:([a-z]{2}-[A-Za-z]{2})\/)?([A-Za-z0-9_-]+)/i);
  if (!ui) return null;
  const site = ui[4];
  // `.../en-US` with nothing after it names a locale and no site. Reporting `en-US` as the
  // site path is worse than reporting no site: it would be probed, 422, and read as evidence
  // that the tenant is wrong.
  if (/^[a-z]{2}-[A-Za-z]{2}$/.test(site) && !ui[3]) {
    return { ats: 'workday', tenant: ui[1], shard: ui[2].toLowerCase(), site: null, locale: site, raw: ui[0] };
  }
  return { ats: 'workday', tenant: ui[1], shard: ui[2].toLowerCase(), site, locale: ui[3] ?? null, raw: ui[0] };
}

/**
 * The ATS an employer's own markup or bundle points at, or null.
 *
 * Matching is case-INSENSITIVE (a page may write the host in any case) while the captured
 * groups keep their **original case**, because that is the half that has to survive: a
 * Workday site path is case-sensitive and a lowercased one answers 422.
 */
export function fingerprintAts(text) {
  const s = String(text ?? '');

  // Workday first. Its URL contains the substring `jobs`, and a looser pattern above it would
  // otherwise claim the match.
  const wd = matchWorkday(s);
  if (wd?.site) {
    return { ...wd, token: wd.tenant, host: `${wd.tenant}.${wd.shard}.myworkdayjobs.com` };
  }

  for (const [re, ats] of SIMPLE_FINGERPRINTS) {
    const m = s.match(re);
    if (!m) continue;
    const token = m[1].toLowerCase();
    if (NOT_A_TOKEN.has(token)) continue;
    return { ats, token, raw: m[0] };
  }

  // A Workday tenant whose site path we could not read is still worth returning: the tenant
  // is the expensive half to find and the site path is a bounded probe.
  if (wd) return { ...wd, token: wd.tenant, host: `${wd.tenant}.${wd.shard}.myworkdayjobs.com` };
  return null;
}

/**
 * A board's identity, normalised, so two registry rows pointing at the same board collide.
 *
 * Workday is keyed on host plus site because a tenant can host several sites; every other
 * ATS is keyed on its token. Case-folded, because the comparison is about identity and the
 * registry has both `PaloAltoNetworks` and `panwexternalcareers` in its history.
 */
export function boardKey(row) {
  if (!row?.ats) return null;
  if (row.ats === 'workday') {
    return `workday:${String(row.host ?? '').toLowerCase()}/${String(row.site ?? '').toLowerCase()}`;
  }
  return `${row.ats}:${String(row.token ?? '').toLowerCase()}`;
}

/**
 * The id of a DIFFERENT registry row that already owns this board, or null.
 *
 * The case this exists for, found live on 2026-08-16: `careers.juniper.net` names
 * `hpe.wd5.myworkdayjobs.com / Jobsathpe`, because HPE acquired Juniper. The fingerprint was
 * correct and the board returned 20 real postings, so the placeholder floor and every other
 * guard passed it. Applying it would have pointed the `juniper` row at the board the `hpe`
 * row already reads, and she would have seen every HPE requisition twice under two employer
 * names, with two pick codes.
 *
 * An acquisition or a shared board is a registry-composition decision. It must not arrive
 * disguised as a token repair.
 */
export function ownerOfBoard(registry, selfId, hit) {
  const k = boardKey(hit);
  if (!k) return null;
  const owner = (registry?.companies ?? []).find(x => x.id !== selfId && boardKey(x) === k);
  return owner?.id ?? null;
}

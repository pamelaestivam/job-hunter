/**
 * The Verify queue (plan 97 M4.7): a harvested row has a url and NO verification record, so the Explorer shows it without an apply link. This fetches that ONE requisition's own
 * page through the same classifier every published row goes through (lib/liveness.mjs via verify-live.mjs verifyOne: robots.txt first, a Disallow is final and recorded as unknown),
 * and writes the verdict to the liveness file the view and the gate read. Only a `live` verdict earns a link, and only for 36 hours (showable()). One link, one requisition: no page
 * is followed and no board is walked.
 */
import { verifyOne, makeBoardCache } from '../../verify-live.mjs';
import { keepsKnownVerdict } from '../liveness.mjs';

/** A published key is company:requisition (company is the first part, as verify-live defines it); a harvested key is ats:token:id (the board token is the second part). */
const tokenOf = key => { const p = String(key).split(':'); return p.length >= 3 ? p[1] : p[0]; };

/** rows = [{ key, title, employer, url }]. Returns { checks: { key: verdict }, counts: { live, gone, closed, unknown } }; `liveness.checks` is updated in place. */
export async function verifyRows(rows, liveness, { nowISO = new Date().toISOString(), fetchImpl = undefined, pauseMs = 0, verify = verifyOne, companies = new Map() } = {}) {
  liveness.checks ??= {};
  const board = makeBoardCache(); const counts = { live: 0, gone: 0, closed: 0, unknown: 0 };
  for (const [i, r] of rows.entries()) {
    const job = { key: r.key, company_id: tokenOf(r.key), company: r.employer, title: r.title, apply_url: r.url };
    // A registered employer is verified with its own descriptor (the structural checks that catch a generic dead-page template, CLAUDE.md section 3 rule 9: Google, Meta). A harvested row of an
    // employer we have no descriptor for earns `live` ONLY from the page's own declared posting markup: a long page alone is also what a generic "no longer here" template looks like.
    const company = companies.get(String(r.key).split(':')[0]) ?? null;
    let v = await verify(job, { nowISO, fetchImpl, company, board, markupIsNorm: false });
    if (!company && v.state === 'live' && !/declares live JobPosting markup/i.test(v.reason ?? '')) v = { ...v, state: 'unknown', reason: `${v.reason}; only the length fallback, which a generic page also satisfies, so no apply link is earned (no employer descriptor and no declared posting markup)` };
    if (!keepsKnownVerdict(liveness.checks[r.key], v)) liveness.checks[r.key] = v;   // an unknown never wipes a fresh known verdict (lib/liveness.mjs)
    counts[v.state] = (counts[v.state] ?? 0) + 1;
    if (pauseMs && i < rows.length - 1) await new Promise(res => setTimeout(res, pauseMs));
  }
  liveness.generated_at = nowISO;
  return { checks: Object.fromEntries(rows.map(r => [r.key, liveness.checks[r.key]])), counts };
}

/**
 * Which view rows a runner verifies (item A3): open rows with a score, best fit first (every row at or above the apply bar 66 comes before the rest because the sort is by score),
 * skipping a row that already holds a live verdict younger than 36 hours. `named` (a Set of keys) replaces the top-N rule. Counters on both sides: candidates = selected + skipped_fresh + beyond_top.
 */
export function selectVerifyKeys(vr, liveness, { top = 500, named = new Set(), nowMs = Date.now() } = {}) {
  const fresh = k => { const v = liveness?.checks?.[k]; return !!v && v.state === 'live' && nowMs - Date.parse(v.checked_at ?? 0) < 36 * 3600 * 1000; };
  const cand = vr.rows.map((r, i) => ({ key: r.key, score: vr.rank.data.score[i], status: vr.rank.status_codes[vr.rank.data.status[i]] }))
    .filter(r => (named.size ? named.has(r.key) : r.status === 'open' && r.score != null)).sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : 1));
  const notFresh = cand.filter(r => !fresh(r.key));
  const pick = named.size ? notFresh : notFresh.slice(0, top);
  return { keys: pick.map(r => r.key), counters: { view_rows: vr.rows.length, candidates: cand.length, selected: pick.length, apply_band_selected: pick.filter(r => r.score >= 66).length, skipped_fresh: cand.length - notFresh.length, beyond_top: notFresh.length - pick.length } };
}

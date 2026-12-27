/**
 * One politeness scheduler for every reader (docs/36 section 5.1, ledger row politeness-scheduler).
 *
 * The rule it carries: a 429 means SLOW DOWN, never read harder, never from another address, never under another identity. Workday
 * refuses by the caller's ADDRESS and by cluster (wd1, wd5, wd3 refuse; wd12, wd108, wd501, wd503 answered on 2026-12-13), so, as
 * first believed, a refusal on one tenant was a refusal for every tenant of that cluster (the sweep used to find that out again on each of its
 * 135 hosts, 1,477 refused requests of 2,340). CORRECTED 2026-12-16 (gap-probe run 49736363603): wd3 and wd103 refuse every tenant, but on wd1 and
 * wd5 the refusal is per TENANT host (see TENANT_STOP_REFUSALS). Here a cluster that has refused is not asked again in this run, counted as skipped, and a
 * different cluster, or a different SURFACE (the search interface versus the job pages, which answered 200 at 1.2 s a request),
 * is not stopped by it.
 *
 * Pure state in memory; the clock is injectable. Persisting a cooldown across runs (a Retry-After above RETRY_AFTER_STOP_SEC only)
 * is `exportCooldowns` / `loadCooldowns`; a stop with no Retry-After is never written and never reaches the next run.
 */

/** A cluster that refuses this many requests with no answer in between is not asked again this run. */
export const MAX_429_ADDRESS = 3;
/** Workday limits by the caller's address across tenants; Greenhouse and the rest by the host itself. */
export const ADDRESS_THROTTLED = new Set(['workday']);
/** A Retry-After above this many seconds stops the family and (stored) the next run until it has passed. */
export const RETRY_AFTER_STOP_SEC = 120;
/** A stored cooldown never lasts longer than a day, whatever the server says. */
export const COOLDOWN_CAP_SEC = 86400;

/** The unit a refusal applies to: `workday:wd5` for any tenant on that cluster, otherwise the host itself. */
export function familyOf(host) {
  const h = String(host ?? '').toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
  const m = h.match(/\.(wd\d+)\.myworkday(?:jobs|site)\.com$/);
  if (m) return `workday:${m[1]}`;
  // A site on Workday's shared domain (`wd1.myworkdaysite.com/recruiting/<tenant>/<site>`, Santa Clara University in the registry) is a Workday lane
  // of its own. It used to fall through to the bare host, which is not a `workday:` family, so feeds.mjs req() sent its requests unpaced (feed run
  // 51502743204, 2026-12-24: 242 requests to that host, 95 server errors, no lane record).
  const sh = h.match(/^(wd\d+)\.myworkdaysite\.com$/);
  return sh ? `workday:${sh[1]}:site` : h;
}
/**
 * Workday's shared domain for a tenant's search interface (2026-12-24). The same career site answers at `tenant.wdN.myworkdayjobs.com` and at
 * `wdN.myworkdaysite.com`, with the same requisition numbers. Measured that day, one request each: amat (wd1), hp (wd5), sec (wd3) and accenture
 * (wd103) answered 200 on the shared host while their tenant hosts answered 429 with a Cloudflare challenge. Paced in its own Workday lane
 * (familyOf gives `workday:wdN:site`). Returns null for any URL that is not a tenant search-interface call.
 */
export function workdaySharedApiUrl(url) {
  let u; try { u = new URL(String(url)); } catch { return null; }
  const m = u.host.toLowerCase().match(/^[a-z0-9_-]+\.(wd\d+)\.myworkdayjobs\.com$/);
  if (!m || !u.pathname.startsWith('/wday/cxs/')) return null;
  return `https://${m[1]}.myworkdaysite.com${u.pathname}${u.search}`;
}
/**
 * The scheduler key for a request rerouted to the shared domain: `wd1.myworkdaysite.com/amat.wd1.myworkdayjobs.com`. Its lane is the shared host's
 * (familyOf reads the part before the slash), so the 8-second pacing is shared with Santa Clara University's own board on that host; its TENANT
 * record is its own, so refusals for one employer never wall another employer or Santa Clara University (second review, 2026-12-24).
 */
export function workdaySharedLaneKey(sharedUrl, tenantUrl) {
  return `${hostOfUrl(sharedUrl)}/${hostOfUrl(tenantUrl)}`;
}
const hostOfUrl = url => { try { return new URL(String(url)).host; } catch { return String(url ?? ''); } };

/**
 * PACED LANES (2026-12-13, measured). Workday refuses a BURST, not a steady reader: on one runner address three requests in 12 s
 * were answered and the fourth refused (nvidia, then intel on another tenant of the same cluster); after a pause, one request
 * every 25 s on wd5 was answered four times running. So when a run gives the scheduler a deadline (`setDeadline`), a cluster is
 * not stopped by three refusals: `pace` makes each request wait for its cluster's gap, a refusal widens the gap and cools the lane,
 * a run of answers narrows it, and only a lane that still refuses at the widest gap, or a request that would not finish before the
 * deadline, is skipped. A 429 still means slow down: nothing here reads harder, from another address or under another identity.
 */
export const GAP_START_MS = 12000;
export const GAP_FLOOR_MS = 8000;
export const GAP_CEIL_MS = 90000;
export const COOL_AFTER_REFUSAL_MS = 60000;
export const MAX_REFUSALS_PACED = 6;
/**
 * A lane that has been ANSWERED at least once in this run is intermittent, not walled (measured 2026-12-16 on scout run 49710701842:
 * wd5 job pages 4 answered against 13 refused, wd503 3 against 1; a wall answers none). Six refusals in a row end a wall, but with about
 * a quarter of requests answered six in a row happen by chance about one time in five, which stopped lanes that had more to give.
 * Such a lane gets twice the patience at the same slow gap; nothing here goes faster, from another address or under another identity.
 */
export const MAX_REFUSALS_PACED_INTERMITTENT = 12;
/**
 * TENANT WALLS (2026-12-16, gap-probe run 49736363603): refusal is a property of the TENANT host, not of the cluster. In one 30 minute window on wd1
 * intel, cadence, appliedmaterials, kla, marvell, guardanthealth and centific answered the search interface while broadcom and equinix were
 * challenged; on wd5 ebay, hp, zoom and chegg answered while adobe, nvidia, cisco, hpe and paloaltonetworks were challenged; wd3 and wd103 refused
 * every tenant. The pacing stays shared by the cluster (the request rate is unchanged); what changes is who is stopped. A tenant host that has
 * refused this many requests in a row and has never answered is walled for the run: it is skipped without a request, and its refusals no longer
 * slow, cool or stop the lane the other tenants of the cluster are using.
 */
export const TENANT_STOP_REFUSALS = 2;
/** The lane of Workday's shared host (familyOf `workday:wdN:site`): one host for every employer of the cluster, spaced in every phase. */
export const SHARED_FAMILY = /^workday:wd\d+:site$/;

export function createScheduler({ now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  let deadlineAt = null;
  const hostStopped = new Set();   // shared hosts whose server asked for a long wait: no surface asks them again in this run
  const hosts = new Map();   // `${host}|${surface}` -> { family, surface, host, refused, answered, consec, stopped, skipped }: the tenant's own record
  const hostSlot = (host, surface) => {
    const k = `${host}|${surface}`;
    let h = hosts.get(k);
    if (!h) hosts.set(k, (h = { family: familyOf(host), surface, host, refused: 0, answered: 0, consec: 0, stopped: false, skipped: 0 }));
    return h;
  };
  const hostNext = new Map();   // shared Workday host family -> the earliest time its NEXT request may go, whatever the surface
  const fam = new Map();   // `${family}|${surface}` -> { consec, refused, answered, skipped, stopped, until, said }
  const slot = (family, surface) => {
    const k = `${family}|${surface}`;
    let s = fam.get(k);
    if (!s) fam.set(k, (s = { family, surface, consec: 0, streak: 0, gap: GAP_START_MS, nextAt: 0, waited_ms: 0, refused: 0, answered: 0, skipped: 0, stopped: false, until: 0, said: null, persist: false, probe: false, probing: false, probe_answered: 0, probe_refused: 0, firstAt: null, first_refusal_after: null, first_refusal_ms: null, samples: [] }));
    return s;
  };
  return {
    /** Ask before a request. `{ ok: false, why }` means do not send it; the skip is counted. */
    admit(urlOrHost, surface = 'search') {
      const host = /^https?:/.test(String(urlOrHost)) ? hostOfUrl(urlOrHost) : String(urlOrHost);
      const s = slot(familyOf(host), surface);
      { const hs = hostSlot(host, surface); if (hs.stopped) { hs.skipped++; s.skipped++; return { ok: false, why: 'tenant_refused', family: s.family }; } }
      // A stored cooldown (an earlier run's Retry-After) grants ONE probe request: this run may be on a different address, and a
      // refusal that depends on the address must not follow the run to a clean one (docs/41). An answer clears it, a refusal keeps it.
      if (s.until > now() && s.probe && !s.probing) { s.probing = true; return { ok: true, family: s.family, probe: true }; }
      if (s.until > now()) { s.skipped++; return { ok: false, why: 'cooldown', family: s.family }; }
      if (s.stopped) { s.skipped++; return { ok: false, why: 'run_stop', family: s.family }; }
      return { ok: true, family: s.family };
    },
    /** Would a request be allowed right now? No counting, no waiting: for deciding a route, not for sending. */
    peek(urlOrHost, surface = 'search') {
      const host = /^https?:/.test(String(urlOrHost)) ? hostOfUrl(urlOrHost) : String(urlOrHost);
      const s = slot(familyOf(host), surface);
      if (hostSlot(host, surface).stopped) return { ok: false, why: 'tenant_refused' };
      if (s.stopped) return { ok: false, why: 'run_stop' };
      if (deadlineAt == null && s.until > now()) return { ok: false, why: 'cooldown' };
      return { ok: true };
    },
    /** True when this employer's own address has answered at least once in this run (its tenant record, not its cluster). */
    answeredOwn(urlOrHost, surface = 'search') {
      const host = /^https?:/.test(String(urlOrHost)) ? hostOfUrl(urlOrHost) : String(urlOrHost);
      return hostSlot(host, surface).answered > 0;
    },
    /** True while a lane has never been refused in this run: a healthy cluster keeps its employers' full budgets. */
    healthy(urlOrHost, surface = 'search') {
      const host = /^https?:/.test(String(urlOrHost)) ? hostOfUrl(urlOrHost) : String(urlOrHost);
      const s = slot(familyOf(host), surface);
      return s.refused === 0 && !s.stopped;
    },
    /** Give the run's wall-clock end. With a deadline, `pace` waits for a lane instead of skipping a cooling one. */
    setDeadline(at) { deadlineAt = at; },
    /** Wait for this cluster's turn, then say go. `{ ok: false, why }` means do not send it (counted as skipped). */
    async pace(urlOrHost, surface = 'search') {
      const host = /^https?:/.test(String(urlOrHost)) ? hostOfUrl(urlOrHost) : String(urlOrHost);
      const s = slot(familyOf(host), surface);
      { const hs = hostSlot(host, surface); if (hs.stopped) { hs.skipped++; s.skipped++; return { ok: false, why: 'tenant_refused', family: s.family }; } }
      if (hostStopped.has(s.family)) { s.skipped++; return { ok: false, why: 'run_stop', family: s.family }; }
      // THE SHARED WORKDAY HOST IS ALWAYS SPACED, PER HOST (2026-12-24, feed run 51629748902). Without a deadline nothing here waited, so after the
      // fetch phase (job descriptions, held-row fill) wd1.myworkdaysite.com was asked for many employers at once: 2481 answers in a run whose
      // paced phase can send about 440 an hour. One host serves every employer of the cluster there, so it gets one request per gap (8 s floor)
      // on every surface (search and page share one clock, `hostNext`) and in every phase. Without a deadline an early request is not sent
      // (counted, why 'spacing') rather than waited for, so no other employer's fetch is held up; the check comes before admit's probe grant,
      // so a skip never leaves a probe half taken (second review 2026-12-24).
      const sharedLane = SHARED_FAMILY.test(s.family);
      if (deadlineAt == null) {
        if (sharedLane && now() < Math.max(s.nextAt, hostNext.get(s.family) ?? 0)) { s.skipped++; return { ok: false, why: 'spacing', family: s.family }; }
        const adm = this.admit(urlOrHost, surface);
        if (adm.ok && sharedLane) { s.nextAt = now() + Math.max(s.gap, GAP_FLOOR_MS); hostNext.set(s.family, s.nextAt); }
        return adm;
      }
      // A probe is spaced like any request: the next one waits a full gap after it (second review 2026-12-24).
      if (s.until > now() && s.probe && !s.probing) { s.probing = true; s.nextAt = Math.max(s.nextAt, now() + Math.max(s.gap, GAP_FLOOR_MS)); if (sharedLane) hostNext.set(s.family, Math.max(hostNext.get(s.family) ?? 0, s.nextAt)); return { ok: true, family: s.family, probe: true }; }
      if (s.stopped) { s.skipped++; return { ok: false, why: 'run_stop', family: s.family }; }
      const at = Math.max(now(), s.until, s.nextAt, sharedLane ? (hostNext.get(s.family) ?? 0) : 0);
      if (at + 1000 > deadlineAt) { s.skipped++; return { ok: false, why: 'time_budget', family: s.family }; }
      // Every lane starts at GAP_START_MS and narrows toward GAP_FLOOR_MS as it is answered. A 1.2 s start was tried on 2026-12-14 (scout run 49185168855)
      // and wd501 and wd503, which answered fully at 12 s, were refused at once; wd12 and wd108 narrow to 8 s by themselves.
      s.nextAt = at + s.gap;
      if (sharedLane) hostNext.set(s.family, s.nextAt);
      const wait = at - now();
      if (wait > 0) { s.waited_ms += wait; await sleep(wait); }
      return { ok: true, family: s.family };
    },
    /** Tell it what the server said. `retryAfterSec` only from a real Retry-After header. */
    note(urlOrHost, surface, status, retryAfterSec = null, evidence = null) {
      const host = /^https?:/.test(String(urlOrHost)) ? hostOfUrl(urlOrHost) : String(urlOrHost);
      const s = slot(familyOf(host), surface);
      if (status === 429 || status === 403) {
        // Refusal forensics: how many answers came first (0 means the very first request was refused: a block by who is asking, not by
        // how much), how long into the run, what the server said and who said it. Three samples per lane keep the file small.
        if (s.first_refusal_after == null) { s.first_refusal_after = s.answered; s.first_refusal_ms = now() - (s.firstAt ?? now()); }
        if (s.samples.length < 3) s.samples.push({ status, after_answers: s.answered, retry_after_sec: retryAfterSec, ...(evidence?.headers ? { headers: evidence.headers } : {}), ...(evidence?.head ? { head: evidence.head } : {}) });
      }
      if (s.firstAt == null) s.firstAt = now();
      if (s.probing) {
        s.probing = false;
        if (status >= 200 && status < 400) { s.probe = false; s.until = 0; s.persist = false; s.stopped = false; s.said = null; s.probe_answered++; s.cleared = true; }
        else if (status === 429 || status === 403) { s.probe = false; s.probe_refused++; s.stopped = true; s.persist = true; }   // still refused: the stored wait stands and the family stops for this run
        else s.probing = false;
      }
      // A Cloudflare managed challenge (cf-mitigated: challenge) is a refusal whatever its status code: Workday's wd5, wd1, wd3, wd103 and
      // Uber's job pages answer it on the very first request (docs/41, probe series 2026-12-14). It is counted and cooled like a 429.
      const hs = hostSlot(host, surface);
      const isRefusal = status === 429 || (status === 403 && /challenge/i.test(evidence?.headers?.['cf-mitigated'] ?? ''));
      if (isRefusal) { hs.refused++; hs.consec++; }
      else if (status >= 200 && status < 400) { hs.answered++; hs.consec = 0; }
      if (isRefusal && deadlineAt != null && hs.answered === 0 && hs.consec >= TENANT_STOP_REFUSALS) {
        // This tenant is walled, not the lane: counted, the tenant stops, and the lane is left as the other tenants found it.
        hs.stopped = true; s.refused++;
      } else if (isRefusal) {
        s.refused++; s.consec++;
        if (retryAfterSec != null && retryAfterSec > RETRY_AFTER_STOP_SEC) {
          s.until = now() + Math.min(retryAfterSec, COOLDOWN_CAP_SEC) * 1000; s.said = retryAfterSec; s.persist = true; s.stopped = true;
        } else if (deadlineAt != null) {
          s.streak = 0; s.gap = Math.min(GAP_CEIL_MS, s.gap * 2);
          // A Retry-After of up to 120 s is honoured as well: never asked again before the server's own wait has passed.
          s.until = now() + Math.max(COOL_AFTER_REFUSAL_MS, s.gap, (retryAfterSec ?? 0) * 1000); s.nextAt = Math.max(s.nextAt, s.until);
          if (s.consec >= (s.answered > 0 ? MAX_REFUSALS_PACED_INTERMITTENT : MAX_REFUSALS_PACED)) s.stopped = true;
        } else if (s.consec >= MAX_429_ADDRESS) s.stopped = true;
        // One server, one word (review 2026-12-27): on the shared host a refusal of one kind of request holds the other kind too. Before, a total that answered
        // "wait 600 s" was followed by a site page 12 seconds later, because each surface kept its own wait.
        if (SHARED_FAMILY.test(s.family)) {
          if (s.until > now()) hostNext.set(s.family, Math.max(hostNext.get(s.family) ?? 0, s.until));
          if (s.stopped && s.persist) hostStopped.add(s.family);
        }
      } else if (status >= 200 && status < 400) {
        s.answered++; s.consec = 0; s.streak++;
        if (deadlineAt != null && s.streak >= 3) { s.gap = Math.max(GAP_FLOOR_MS, Math.round(s.gap * 0.8)); s.streak = 0; }
      }
    },
    /**
     * One more try for a WALLED tenant (two refusals, never an answer) later in the same run: the wall is lifted once per tenant and surface, only
     * when its cluster is not itself stopped or cooling, and the cluster gap still spaces the request (never under the 8 s probe floor).
     * Returns true when the wall was lifted. `retryAnswered` in counters() says whether the second try was answered (docs/43, ledger workday-cxs-address-throttled).
     */
    unwallTenant(urlOrHost, surface = 'search') {
      const host = /^https?:/.test(String(urlOrHost)) ? hostOfUrl(urlOrHost) : String(urlOrHost);
      const hs = hostSlot(host, surface), s = slot(familyOf(host), surface);
      if (!hs.stopped || hs.retried || s.stopped || (s.until > now() && s.persist)) return false;   // a Retry-After wait stands; an ordinary cooling is waited out by pace()
      hs.stopped = false; hs.consec = 0; hs.retried = true; hs.answeredBeforeRetry = hs.answered;
      s.nextAt = Math.max(s.nextAt, now() + 8000);
      return true;
    },
    counters() {
      const out = {};
      for (const s of fam.values()) out[`${s.family}|${s.surface}`] = { refused: s.refused, answered: s.answered, skipped_for_cooldown: s.skipped, stopped: s.stopped, gap_ms: s.gap, waited_ms: s.waited_ms, first_refusal_after: s.first_refusal_after, first_refusal_ms: s.first_refusal_ms, samples: s.samples, probe_answered: s.probe_answered, probe_refused: s.probe_refused };
      for (const h of hosts.values()) {
        const o = out[`${h.family}|${h.surface}`]; if (!o) continue;
        o.tenants_seen = (o.tenants_seen ?? 0) + 1;
        if (h.stopped) { o.tenants_walled = (o.tenants_walled ?? 0) + 1; (o.walled_hosts ??= []).length < 40 && o.walled_hosts.push(h.host); }
        if (h.answered > 0) o.tenants_answered = (o.tenants_answered ?? 0) + 1;
        if (h.retried) { o.tenants_retried = (o.tenants_retried ?? 0) + 1; if (h.answered > (h.answeredBeforeRetry ?? 0)) o.tenants_retry_answered = (o.tenants_retry_answered ?? 0) + 1; }
      }
      return out;
    },
    /** Cooldowns that came from a real Retry-After, for the next run. A bare stop is not in here. */
    exportCooldowns() {
      const o = {};
      for (const s of fam.values()) if (s.persist && s.until > now()) o[`${s.family}|${s.surface}`] = { until: new Date(s.until).toISOString(), said: s.said };
      return o;
    },
    /** Families whose stored cooldown a probe cleared this run: the store removes them from the file. */
    exportCleared() { return [...fam.values()].filter(s => s.cleared).map(s => `${s.family}|${s.surface}`); },
    loadCooldowns(stored) {
      for (const [k, v] of Object.entries(stored ?? {})) {
        const [family, surface] = k.split('|'); const until = Date.parse(v?.until);
        if (family && surface && until > now()) { const s = slot(family, surface); s.until = until; s.said = v.said ?? null; s.probe = true; s.persist = true; }
      }
    },
  };
}

/**
 * Union of two stored cooldown documents `{ generated_at, cooldowns: { 'family|surface': { until, said } } }`: per key the LATER `until` wins
 * (a later wait is strictly better information), an entry that has already expired is dropped, and nothing lasts longer than
 * COOLDOWN_CAP_SEC past `now`. Pure; the one definition scout (store) and merge-data (conflict) both use.
 */
export function mergeCooldowns(a, b, now = Date.now()) {
  const out = {};
  for (const doc of [a, b]) {
    for (const [k, v] of Object.entries(doc?.cooldowns ?? {})) {
      const until = Date.parse(v?.until);
      if (!(until > now)) continue;
      const capped = Math.min(until, now + COOLDOWN_CAP_SEC * 1000);
      if (!out[k] || Date.parse(out[k].until) < capped) out[k] = { until: new Date(capped).toISOString(), said: v.said ?? null };
    }
  }
  return { generated_at: new Date(now).toISOString(), cooldowns: out };
}

/** The process-wide scheduler every reader shares. Tests build their own with createScheduler(). */
export const scheduler = createScheduler();

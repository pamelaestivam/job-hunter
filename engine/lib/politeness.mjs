/**
 * One politeness scheduler for every reader (docs/36 section 5.1, ledger row politeness-scheduler).
 *
 * The rule it carries: a 429 means SLOW DOWN, never read harder, never from another address, never under another identity. Workday
 * refuses by the caller's ADDRESS and by cluster (wd1, wd5, wd3 refuse; wd12, wd108, wd501, wd503 answered on 2026-12-13), so a refusal
 * on one tenant is a refusal for every tenant of that cluster, and the sweep used to find that out again on each of its 135 hosts
 * (1,477 refused requests of 2,340). Here a cluster that has refused is not asked again in this run, counted as skipped, and a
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
  return m ? `workday:${m[1]}` : h;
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

export function createScheduler({ now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  let deadlineAt = null;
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
      if (s.stopped) return { ok: false, why: 'run_stop' };
      if (deadlineAt == null && s.until > now()) return { ok: false, why: 'cooldown' };
      return { ok: true };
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
      if (deadlineAt == null) return this.admit(urlOrHost, surface);
      if (s.until > now() && s.probe && !s.probing) { s.probing = true; return { ok: true, family: s.family, probe: true }; }
      if (s.stopped) { s.skipped++; return { ok: false, why: 'run_stop', family: s.family }; }
      const at = Math.max(now(), s.until, s.nextAt);
      if (at + 1000 > deadlineAt) { s.skipped++; return { ok: false, why: 'time_budget', family: s.family }; }
      // Every lane starts at GAP_START_MS and narrows toward GAP_FLOOR_MS as it is answered. A 1.2 s start was tried on 2026-12-14 (scout run 49185168855)
      // and wd501 and wd503, which answered fully at 12 s, were refused at once; wd12 and wd108 narrow to 8 s by themselves.
      s.nextAt = at + s.gap;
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
      if (status === 429 || (status === 403 && /challenge/i.test(evidence?.headers?.['cf-mitigated'] ?? ''))) {
        s.refused++; s.consec++;
        if (retryAfterSec != null && retryAfterSec > RETRY_AFTER_STOP_SEC) {
          s.until = now() + Math.min(retryAfterSec, COOLDOWN_CAP_SEC) * 1000; s.said = retryAfterSec; s.persist = true; s.stopped = true;
        } else if (deadlineAt != null) {
          s.streak = 0; s.gap = Math.min(GAP_CEIL_MS, s.gap * 2);
          // A Retry-After of up to 120 s is honoured as well: never asked again before the server's own wait has passed.
          s.until = now() + Math.max(COOL_AFTER_REFUSAL_MS, s.gap, (retryAfterSec ?? 0) * 1000); s.nextAt = Math.max(s.nextAt, s.until);
          if (s.consec >= (s.answered > 0 ? MAX_REFUSALS_PACED_INTERMITTENT : MAX_REFUSALS_PACED)) s.stopped = true;
        } else if (s.consec >= MAX_429_ADDRESS) s.stopped = true;
      } else if (status >= 200 && status < 400) {
        s.answered++; s.consec = 0; s.streak++;
        if (deadlineAt != null && s.streak >= 3) { s.gap = Math.max(GAP_FLOOR_MS, Math.round(s.gap * 0.8)); s.streak = 0; }
      }
    },
    counters() {
      const out = {};
      for (const s of fam.values()) out[`${s.family}|${s.surface}`] = { refused: s.refused, answered: s.answered, skipped_for_cooldown: s.skipped, stopped: s.stopped, gap_ms: s.gap, waited_ms: s.waited_ms, first_refusal_after: s.first_refusal_after, first_refusal_ms: s.first_refusal_ms, samples: s.samples, probe_answered: s.probe_answered, probe_refused: s.probe_refused };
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

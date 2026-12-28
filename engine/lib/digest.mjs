/**
 * digest.mjs: the artifact the candidate actually opens.
 *
 * Design rule: she is scanning, not reading. Every job must be judgeable in about
 * four seconds: title, company, city, how old it is, why it is here, what is wrong
 * with it, and a link that goes straight to the application form. Nothing else.
 *
 * Every job gets a short pick-id (A1, A2, B1 …). That is the whole decide loop: she
 * says "A1, A4, B2" in Cowork and the engine takes it from there. No dashboard, no
 * login, no clicking through twenty tabs to say yes.
 */
import { stripEmDashes } from './house-style.mjs';
import { partition, describe as describeCampaign } from './campaign.mjs';
import { groupOpenings } from './openings.mjs';
import { FRESH_HOURS } from './liveness.mjs';
import { BOX_MODE } from './geo.mjs';
import { variantLabel } from './language-seat.mjs';
import { LANES } from './lanes.mjs';
import { OWNERS_VIEW } from './service.mjs';

const TRACK_EMOJI = LANES.emoji;
/** How many new roles the opening section names: a screen, not a wall (139 lines on a client's first list, 2026-12-24). */
export const NEW_SHOWN = 30;

/** A language-gated seat says which variant of the language it names, so the reader sees at once whether it is the one they speak natively. */
function languageVariantTag(f) {
  const lang = (f.tracks ?? []).find(t => t?.track === f.track)?.breakdown?.language;
  return lang?.applicable && lang?.variant ? ` (${variantLabel(lang.variant, lang.language)})` : '';
}

function ago(days) {
  if (days == null) return 'new';
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  return `${Math.floor(days / 30)}mo ago`;
}

/** The same scale, phrased as a floor. "Posted 30+ Days Ago" is a bound, not a date. */
function atLeastAgo(days) {
  if (days == null) return 'some time ago';
  if (days < 7) return `${days}+ days ago`;
  if (days < 30) return `${Math.floor(days / 7)}+ weeks ago`;
  return `${Math.floor(days / 30)}+ months ago`;
}

const daysSince = (iso, nowISO) => {
  const a = Date.parse(iso);
  const b = Date.parse(nowISO);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((b - a) / 864e5));
};

/**
 * How old is this requisition, said in the only terms we can defend?
 *
 * Every card used to print `posted ${ago(fresh.days)}`, and `fresh.days` counts from
 * FIRST SEEN, not from any date an employer published. Measured 2026-08-27: 285 of 639
 * published rows (45%) carry no employer posting date at all, and 22 of those were
 * backdated by the cold-start floor, so the card was quoting a number this repo invented
 * as though the employer had written it.
 *
 * `top20.md` already states the rule this broke, in as many words: "Where a feed publishes
 * no posted date, leave it blank rather than substituting the first-seen date." the coach
 * asked for the posted date on 2026-08-14 precisely because it is the one that tells her
 * whether she is early or late, and first-seen cannot answer that question.
 *
 * Three honest forms, and never a fourth:
 *   posted 3d ago            the employer published a date and it is exact
 *   posted 1+ months ago     the employer published a FLOOR ("Posted 30+ Days Ago")
 *   first seen 3d ago        no employer date exists. Say which clock this is
 */
export function dateLine(j, nowISO) {
  if (j.posted_at) {
    const d = daysSince(j.posted_at, nowISO);
    return j.posted_at_precision === 'at_least'
      ? `posted ${atLeastAgo(d)}`
      : `posted ${ago(d)}`;
  }
  const seen = j.first_seen ? daysSince(j.first_seen, nowISO) : j.fit?.tracks?.[0]?.breakdown?.fresh?.days ?? null;
  // No employer date AND no sighting on record. Saying "first seen new" would be word salad
  // where the honest answer is that we do not know how old this is.
  if (seen == null) return 'age unknown, no posted date published';
  return `first seen ${ago(seen)}, no posted date published`;
}

function city(j) {
  const m = j.geo?.matched?.[0];
  if (m) return m.replace(/\b\w/g, c => c.toUpperCase());
  const raw = Array.isArray(j.location_raw) ? j.location_raw[0] : j.location_raw;
  return raw || '\u2013';   // en dash: a placeholder glyph for an empty cell, permitted by her rule
}

function jobBlock(j, pickId, nowISO) {
  const f = j.fit;
  const lines = [];
  lines.push(`### \`${pickId}\` ${f.score} · ${j.title}`);
  const band = f.comp_band
    ? ` · **$${Math.round(f.comp_band.min / 1000)}k–$${Math.round(f.comp_band.max / 1000)}k** posted`
    : '';
  lines.push(`**${j.company}** · ${city(j)} · ${dateLine(j, nowISO)}${band} · ${TRACK_EMOJI[f.track] ?? ''} ${f.track_label}${languageVariantTag(f)}`);
  lines.push('');
  // First, above everything the engine thinks, because it is the only line on this card that
  // can make the rest of it irrelevant. See lib/campaign.mjs.
  const already = describeCampaign(j.campaign);
  if (already) lines.push(`- 📌 **Already yours:** ${already}.`);
  /**
   * N openings of one seat is BETTER odds, not a duplicate to be hidden. Glean posted "GTM
   * Enablement Manager" four times with byte-identical descriptions; the card that stands for
   * all four says so and lists the other codes, so nothing becomes unpickable.
   */
  // The same job on a sister company's career site is one seat, not better odds (lib/openings.mjs twinKey).
  const twins = (j.siblings ?? []).filter(s => s.twin_of), more = (j.siblings ?? []).filter(s => !s.twin_of);
  if (twins.length) lines.push(`- 🔁 **The same job is also listed by ${twins.map(s => `${s.twin_of} (\`${s.pick_id}\`)`).join(', ')}.** Apply once.`);
  if (more.length) {
    lines.push(`- 🔁 **${more.length + 1} openings of this same role** (${more.map(s => `\`${s.pick_id}\``).join(', ')}). `
      + 'Same description at the same office, so it is one job the employer is hiring several of. Better odds than a single seat.');
  }
  for (const w of f.why.slice(0, 3)) lines.push(`- ${w}`);
  // geo computes `remote` on every classification and documented it as a rejection, but
  // nothing read it. A req that names an in-box office AND says remote stays on the list
  // correctly, she can take it in person, but she has to be told, because "Remote"
  // in the posting is exactly what a recruiter will say the role is.
  if (j.geo?.remote) {
    lines.push(`- ⚠️ the posting also says remote, so confirm there is a desk at ${city(j)} before you invest in it`);
  }
  // Its own line, above the general concerns, because it is the only thing on this card
  // that can make the whole application worthless before she starts. On the 2026-08-07
  // run 21 reqs carried a stated application window that had already closed, one of them
  // in the apply band.
  if (f.deadline_passed) {
    lines.push(`- 🚫 **the employer's stated application window closed ${f.application_deadline}**, so check the posting is still live before you spend a session on it`);
  }
  if (f.concerns.length) lines.push(`- ⚠️ ${f.concerns.slice(0, 2).join(' · ')}`);
  lines.push('');
  lines.push(`**[→ Apply](${j.apply_url})** · resume variant: \`${f.resume_variant}\`${verifiedSuffix(j, nowISO)}`);
  lines.push('');
  return lines.join('\n');
}

/**
 * What the Apply link is worth, said beside the Apply link.
 *
 * The coach clicked a Rivian link off her list on 2026-08-27 and got a 404, and the rule that came
 * out of it is that nothing is shown to her which nothing has fetched. `shortlist.mjs` enforces
 * that by REFUSING, which is right for a curated list of ten.
 *
 * The digest is different and refusing would be wrong here. It is the whole corpus, she reads it
 * daily, and blanking a role because a sweep has not reached it yet would hide live work behind
 * our own scheduling. So the digest LABELS instead: a verified link says when, an unverified one
 * says so plainly, and a role a fetch proved dead never reaches this function because scout drops
 * it from the corpus before the digest is built.
 *
 * The label is generated from `data/liveness.json`, never typed, for the same reason no URL in
 * this file is typed: a verification date somebody wrote by hand is worth nothing.
 */
export function verifiedSuffix(j, nowISO) {
  const v = j.liveness;
  if (!v?.state) return ' · not yet checked against the employer\'s site';
  if (v.state === 'live') {
    const h = Math.max(0, Math.round((Date.parse(nowISO ?? '') - Date.parse(v.checked_at ?? '')) / 3600e3));
    // No parseable date means the age cannot be established at all, which is strictly weaker
    // than a stale verdict rather than stronger. It used to return a check mark, which is the
    // same unearned confidence the FRESH_HOURS bound below removes.
    if (!Number.isFinite(h)) return ' · ⚠ checked open, but the check carries no date, so not confirmed open';
    /**
     * THE CHECK MARK EXPIRES, because the verdict does.
     *
     * `FRESH_HOURS` is the system's ONE answer to "how old is too old to act on", and
     * `showable()` in lib/liveness.mjs enforces it: shortlist.mjs REFUSES to emit a row whose
     * verdict is older than that, calling it `stale`. This function used to print a green
     * check on any `live` verdict at any age, so the same row the shortlist refused as
     * unverified reached her here dressed as verified. Two standards for one question is the
     * gate 3 defect CLAUDE.md names by example (mergeCensus and okCompanies).
     *
     * The digest still does not REFUSE, and that is deliberate and unchanged: it is the whole
     * corpus, she reads it daily, and blanking a role because a sweep has not reached it yet
     * would hide live work behind our own scheduling. What changes is only the CLAIM. Past
     * FRESH_HOURS this says the check is old instead of asserting the job is open, which is
     * the Rivian rule applied to the label rather than to the row: a 26-day-old fetch, exactly
     * the age of the link the coach clicked into a 404 on 2026-08-27, printed a green check
     * before this line existed.
     */
    if (h > FRESH_HOURS) return ` · ⚠ last checked ${h}h ago, older than ${FRESH_HOURS}h, so not confirmed open`;
    return ` · ✅ open ${h < 1 ? 'just now' : `${h}h ago`}`;
  }
  // Anything the check could not decide is named as undecided rather than dressed as either
  // answer. A 403 or a client-rendered page is not a reason to hide the role or to promise it.
  return ' · not yet checked against the employer\'s site';
}


/**
 * An extended-box document says so on its first line. The extended corpus lives in its own
 * directory (data/extended/), but a rendered digest gets copied, pasted and forwarded, and a
 * list that includes San Francisco must never be readable as her normal commute box. Empty in
 * the default box, so the committed digest is unchanged.
 */
function withBoxBanner(text) {
  if (BOX_MODE === 'remote') {
    return `> **REMOTE BOX: seats the candidate can take from home at top and high tier employers. This is NOT the candidate's `
      + `commute box, and a bare "Remote" is flagged because the posting body has to settle the country.**\n\n${text}`;
  }
  if (BOX_MODE !== 'extended') return text;
  return `> **EXTENDED BOX: the Peninsula up to and including San Francisco. This is NOT the candidate's default `
    + `commute box. It exists for a search the candidate asked to extend.**\n\n${text}`;
}

export function renderDigest({ jobs, ambiguous, rescued = [], manual, health, profile, seenStats, generatedAt, previousKeys, market, provenance = null, freshKnown = true, service = OWNERS_VIEW }) {
  const T = profile.thresholds;
  const date = generatedAt.slice(0, 10);

  /**
   * SPLIT BEFORE BANDING. Everything below this line is advice about a cold application, and
   * there is no such advice to give about a requisition whose kit is already built or whose
   * form she has already submitted.
   *
   * Measured on the corpus this shipped against: six of the forty-three cards under "Apply
   * now" were `kit_ready`, and one had been logged `applied` the same day. The band is
   * the first thing she reads; spending 14% of it on work already done is the most expensive
   * kind of wrong this file can be.
   */
  const split = partition(jobs);
  const cold = split.actionable;
  const inFlight = split.inFlight;

  /**
   * One card per POSTING, not per requisition. See lib/openings.mjs: an employer routinely
   * opens several requisitions for one seat, and this document is scanned four seconds a card.
   * Nothing is dropped, every code stays pickable, and the card says how many openings it
   * stands for, because that is a signal in her favour rather than noise.
   */
  const grouped = groupOpenings(cold);
  const oneCardEach = grouped.render;

  const apply = oneCardEach.filter(j => j.fit.score >= T.apply);
  const maybe = oneCardEach.filter(j => j.fit.score >= T.apply_with_referral && j.fit.score < T.apply);
  /**
   * REQUISITIONS, not cards. A section headed "43 roles" that shows 41 cards is a silent
   * truncation, and this file already refuses that everywhere else. Both numbers are printed
   * wherever they differ, and the requisition count is the one that matches jobs.json.
   */
  const reqs = list => list.reduce((n, j) => n + (j.openings ?? 1), 0);
  const both = list => {
    const r = reqs(list);
    return r === list.length ? `${list.length}` : `${list.length} (${r} requisitions, folded)`;
  };
  // In-box roles above the review floor but below the referral bar. They are kept and
  // they are given pick-ids, so they are pickable, but nothing rendered them, which
  // meant 35 of 73 in-box roles held codes she had no way to see.
  const belowBar = oneCardEach.filter(j => j.fit.score < T.apply_with_referral);
  const fresh = oneCardEach.filter(j => !previousKeys.has(j.key) && j.fit.score >= T.apply_with_referral);

  const out = [];
  out.push(`# Open roles for you, ${date}`);
  out.push('');
  // A run scored off a branch, or with uncommitted scoring inputs, is stamped `experimental`
  // in jobs.json and was visible NOWHERE ELSE. The corpus committed on 2026-08-18 carried the
  // stamp and the digest read exactly like any other day's, so the one reader who most needs
  // to know a score may not survive the next run had no way to tell. A score is advice about
  // where to spend an afternoon; advice from a rule that is not in master should say so.
  // A client's session always works on a branch, so there the stamp says nothing and only frightens (lib/service.mjs).
  if (provenance?.experimental && service.owners) {
    out.push(`> **Scored with an experimental ruleset** (branch \`${provenance.branch ?? 'unknown'}\`). `
      + 'These scores may reflect a rule that is not, or is no longer, in the main line. '
      + 'The ranking is still built from real live requisitions; only the ORDER is provisional.');
    out.push('');
  }
  /**
   * "N are new since the last run" is a comparison between two runs, and a re-render holds only
   * one side of it. Printing "0 are new" there would be a false statement dressed as good
   * bookkeeping, and it is the discouraging direction: it reads as "nothing appeared today".
   * `freshKnown: false` drops the clause instead of guessing at it.
   */
  out.push(`**${reqs(apply)} worth applying to today. ${reqs(maybe)} worth a look if a referral exists.`
    + `${freshKnown ? ` ${reqs(fresh)} are new since the last run.` : ''}**`);
  out.push('');
  out.push(`Every one is a live requisition inside your commute box with a direct link to its own application form. Scanned ${health.companies_ok}/${health.companies_total} employer feeds, ${health.jobs_fetched} postings, ${health.in_box} inside the box.`);
  out.push('');
  // Say exactly what happened to the unclear-location roles. The previous wording
  // claimed all `health.ambiguous` of them were "held for review below", while the list
  // was capped twice before it reached her.
  const held = ambiguous?.length ?? 0;
  const ambiguousUnderBar = Math.max(0, (health.ambiguous ?? 0) - held);
  const ambiguousSentence = held
    ? `${health.ambiguous} more didn't say where the desk is: the ${held} that clear your review bar are held below${ambiguousUnderBar ? `, and ${ambiguousUnderBar} scored under it` : ''}.`
    : `${health.ambiguous} more didn't say where the desk is and none of them cleared your review bar.`;
  out.push(`**Hidden from you on purpose:** ${health.out_of_box} roles outside the commute box or remote-only, ${health.fatal} disqualified (${service.owners ? 'engineering reqs, clearance, quota-carrying sales' : 'by the rules you set'}). ${ambiguousSentence}`);
  out.push('');
  if (grouped.collapsed) {
    out.push(`*${grouped.groups} card${grouped.groups === 1 ? '' : 's'} below stand${grouped.groups === 1 ? 's' : ''} for more than one requisition: `
      + `${grouped.collapsed} extra requisition${grouped.collapsed === 1 ? ' is' : 's are'} folded in, because the employer opened the same seat `
      + 'more than once with the same description at the same office. Every code still works, and each card names the others.*');
    out.push('');
  }
  if (seenStats.reposts) {
    out.push(`*${seenStats.reposts} of these were deleted and relisted by the employer. They keep their original posting date here, so a months-old role can't reach the top of your list wearing a "new" badge.*`);
    out.push('');
  }
  out.push('> **To pick:** reply with the codes you want, e.g. `A1, A4, B2`. That is all.');
  out.push('> A code belongs to one requisition and keeps its number for as long as that');
  out.push('> req is open, so it is still the same job tomorrow. Only the letter can move');
  // The legend and store.pickLetter() are checked against each other by the suite: a legend
  // that promises a meaning the minting code does not implement is how 349 of 554 `B` codes
  // came to sit under the referral bar while the line above said "referral first".
  const laneRescued = rescued.filter(j => !j.stretch);
  const stretched = rescued.filter(j => j.stretch);
  out.push(`> (\`A\` apply now, \`B\` referral first, \`C\` location unclear${laneRescued.length ? ', `D` under the bar in your best lane' : ''}`
    + `${stretched.length ? ', `F` lower fit at a top employer' : ''}`
    + `${belowBar.length ? ', `E` in your box but under the referral bar' : ''}`
    + `${inFlight.length ? ', `W` already yours, you are working on it' : ''}).`);
  if (service.tailored) {
    out.push('> Each one you pick gets a tailored resume in your Drive folder and a filled-in');
    out.push('> application kit ready for the company\'s own form. Say `no` to any and the next');
  } else {
    out.push('> Each one you pick gets a filled-in application kit ready for the company\'s own form.');
    out.push('> You apply with the resume you have; a tailored one starts when `/start` has finished the');
    out.push('> resume part. Say `no` to any, with the reason, and the next');
  }
  out.push('> batch gets sharper.');
  out.push('');

  /**
   * ALREADY YOURS. The most actionable section in the document, so it goes first.
   *
   * A finished kit is one click from being an application: the resume is written, attested,
   * rendered, layout-checked and in her Drive folder, and the only remaining step is the one
   * this system is forbidden to take for her. `apply.mjs stalled` has known that since
   * 2026-08-23 and the artifact she actually opens each morning did not say a word about it.
   */
  if (inFlight.length) {
    const unsent = inFlight.filter(j => j.campaign?.disposition === 'in_flight');
    const sent = inFlight.filter(j => j.campaign?.disposition !== 'in_flight');
    out.push('---');
    out.push('');
    out.push(`## 📌 Already yours: ${inFlight.length} role${inFlight.length === 1 ? '' : 's'} you are working on`);
    out.push('');
    if (unsent.length) {
      const oldest = Math.max(...unsent.map(j => j.campaign?.days_in_state ?? 0));
      out.push(`**${unsent.length} of these ${unsent.length === 1 ? 'is' : 'are'} built and not sent`
        + `${oldest > 0 ? `, the oldest ${oldest} days ago` : ''}.** The resume is written and in your Drive `
        + 'folder. Nothing else in this list is as close to done as these are.');
      out.push('');
      for (const j of unsent) {
        out.push(`- \`${j.pick_id}\` ${j.fit.score} · **${j.title}**, ${j.company}, ${city(j)}`
          + ` · ${j.campaign?.stalled ? '🔴 ' : ''}${describeCampaign(j.campaign)}`
          + ` · [→ apply](${j.apply_url})`);
      }
      out.push('');
    }
    if (sent.length) {
      out.push(`*${sent.length} already with the employer, kept here so they cannot come back to you as new:*`);
      out.push('');
      for (const j of sent) {
        out.push(`- \`${j.pick_id}\` **${j.title}**, ${j.company} · ${describeCampaign(j.campaign)}`);
      }
      out.push('');
    }
    out.push('*These are excluded from every band below, so nothing in this digest asks you to do work you have already done.*');
    out.push('');
  }

  if (freshKnown && fresh.length) {
    out.push('---');
    out.push('');
    out.push(`## 🔥 New since the last run (${fresh.length})`);
    out.push('');
    out.push('*Applying in the first 72 hours is the single cheapest advantage in this whole process.*');
    out.push('');
    const lead = fresh.slice(0, NEW_SHOWN);
    out.push(lead.map(j => `- \`${j.pick_id}\` **${j.title}**, ${j.company}, ${city(j)} (${j.fit.score})`).join('\n'));
    if (fresh.length > lead.length) out.push('', `*and ${fresh.length - lead.length} more new ones, each in its place in the lists below.*`);
    out.push('');
  }

  out.push('---');
  out.push('');
  out.push(`## ✅ Apply now: ${both(apply)} roles`);
  out.push('');
  if (!apply.length) out.push('*Nothing cleared the apply threshold this run. The section below is where to look.*\n');
  for (const j of apply) out.push(jobBlock(j, j.pick_id, generatedAt));

  if (maybe.length) {
    out.push('---');
    out.push('');
    out.push(`## 🤝 Worth it with a referral: ${both(maybe)} roles`);
    out.push('');
    out.push('*These score below the cold-apply bar but clear it comfortably if someone inside forwards you. Worth 10 minutes of thinking about who you know.*');
    out.push('');
    for (const j of maybe) out.push(jobBlock(j, j.pick_id, generatedAt));
  }

  if (belowBar.length) {
    out.push('---');
    out.push('');
    out.push(`## 📎 In your box, below the bar: ${both(belowBar)} roles`);
    out.push('');
    // Codes are stable identities, so they are not contiguous, so list them rather than
    // printing a range that would silently imply jobs that are not in this bucket.
    out.push(`*These are inside your commute box and cleared the review floor, but scored under the referral bar, so they are not written up above. They all have working codes and live in \`data/jobs.json\`: ask for any of them by code and you get the full kit.*`);
    out.push('');
    // One line per role. Joining 68 of these with " · " produced a single 4,000-character
    // paragraph: technically complete and impossible to read, which is the same failure
    // as hiding them.
    const BELOW_SHOWN = 20;
    for (const j of belowBar.slice(0, BELOW_SHOWN)) {
      out.push(`- \`${j.pick_id}\` ${j.fit.score} · **${j.title}**, ${j.company}, ${city(j)}`);
    }
    if (belowBar.length > BELOW_SHOWN) {
      out.push('');
      out.push(`*…and ${belowBar.length - BELOW_SHOWN} more in \`data/jobs.json\`. Ask for "everything below the bar" and you get the full list.*`);
    }
    out.push('');
  }

  /**
   * THE RESCUE BAND. Under the review bar, and shown anyway, because of which lane it is in.
   *
   * Her two highest-EV tracks are the two the registry starves, so a low score there is far
   * more often a thin posting body or a stale date than a bad fit. Measured on the 2026-08-19
   * corpus: eval-analyst had 24 in-box roles under the review bar against 12 published.
   *
   * Separate section, its own letter, and it says WHY it is under the bar. A rescued role
   * presented as if it had scored well would be worse than not showing it: she would spend an
   * afternoon on it without knowing what the engine actually thought.
   */
  if (laneRescued.length) {
    const r = health.rescue_band ?? {};
    out.push('---');
    out.push('');
    out.push(`## 🔎 Under the bar, in your best lane: ${laneRescued.length} roles`);
    out.push('');
    out.push('*These scored below the review floor, so the engine would normally not show them at all. '
      + 'They are here because of the lane they are in: AI/ML evaluation and trust and safety are your '
      + 'highest evidence-backed tracks AND the two the employer registry supplies least, so a low score '
      + 'in them is much more often a thin job description or an old posting date than a bad fit. '
      + 'Read the posting before you judge the number. They have working codes like everything else.*');
    out.push('');
    for (const j of laneRescued) {
      out.push(`- \`${j.pick_id}\` ${j.fit.score} · **${j.title}**, ${j.company}, ${city(j)}`
        + ` · ${j.fit.track_label ?? j.fit.track}`);
    }
    if (r.eligible > laneRescued.length) {
      out.push('');
      out.push(`*${r.eligible - laneRescued.length} more qualified and are not shown, because this band is capped at ${r.cap}. Ask for "the rest of the rescue band".*`);
    }
    out.push('');
  }

  /**
   * THE STRETCH BAND (letter F). Roles at the top employers that scored under the review bar, shown with their score.
   *
   * Her own request (2026-10-28): some interesting employers should appear even when a role there is not a great fit, as long as it says so.
   * The section states the score and the bar next to each role and why the band exists, so nobody spends an afternoon on a role believing the
   * engine liked it. It is below every other band and it never counts toward the banded totals above.
   */
  if (stretched.length) {
    const r = health.stretch_band ?? {};
    out.push('---');
    out.push('');
    out.push(`## 🪜 Lower fit at a top employer: ${stretched.length} roles`);
    out.push('');
    out.push(`*These scored under the review bar (${profile.thresholds.review}), so the engine would normally not show them. They are here because the employer is one of the strongest on your list (registry tier ${r.max_tier ?? 2} or better) and the role sits inside your commute box and matches one of your track titles. The number is the engine's honest read: a low score means the posting is a weaker match than the ones above, so read it before you spend time on it. They have working codes like everything else.*`);
    out.push('');
    for (const j of stretched) {
      out.push(`- \`${j.pick_id}\` ${j.fit.score} · **${j.title}**, ${j.company}, ${city(j)} · ${j.fit.track_label ?? j.fit.track}`);
    }
    if (r.eligible > stretched.length) {
      out.push('');
      out.push(`*${r.eligible - stretched.length} more qualified and are not shown, because this band is capped at ${r.cap}.*`);
    }
    out.push('');
  }

  if (market) {
    out.push('---');
    out.push('');
    out.push('## 💰 What these roles actually pay');
    out.push('');
    out.push(`California requires a pay range in every posting, so ${market.postings_with_a_band} of the ${market.of_total} roles inside your commute box publish one. Read from those postings directly, not from a salary site:`);
    out.push('');
    out.push(`| | |`);
    out.push(`|---|---|`);
    out.push(`| Lower quartile | $${market.p25.toLocaleString()} |`);
    out.push(`| **Median midpoint** | **$${market.median.toLocaleString()}** |`);
    out.push(`| Upper quartile | $${market.p75.toLocaleString()} |`);
    out.push(`| Full spread | $${market.lowest.toLocaleString()} – $${market.highest.toLocaleString()} |`);
    out.push('');
    out.push('*This is your comp anchor, and it is better than any number you could be talked into naming first. When a recruiter asks for your expectations, you are quoting their own market back to them.*');
    out.push('');
  }

  if (manual?.length) {
    out.push('---');
    out.push('');
    out.push('## 🔗 Employers without a public feed: pre-filtered searches');
    out.push('');
    out.push('*Google, Apple, Meta and a few others do not publish a machine-readable feed. These are not careers-page links: each one is already filtered to your tracks, your in-box campuses, sorted newest-first. One click, straight to the results.*');
    out.push('');
    for (const m of manual) {
      out.push(`**${m.company}**: ${m.sites.join(' · ')}${m.parental ? ` · ${m.parental}` : ''}`);
      out.push('');
      for (const l of m.links) out.push(`- ${TRACK_EMOJI[l.track] ?? ''} [${l.label}](${l.url})`);
      out.push('');
    }
  }

  if (ambiguous?.length) {
    out.push('---');
    out.push('');
    out.push(`## 👀 Location unclear: ${ambiguous.length} roles held for review`);
    out.push('');
    out.push('*These scored well but the posting does not say where the desk is ("United States", "Bay Area", "Multiple Locations"). They are held here rather than dropped, because this is exactly where the Cupertino and Santa Clara reqs hide.*');
    out.push('');
    const SHOWN = 15;
    for (const j of ambiguous.slice(0, SHOWN)) {
      out.push(`- \`${j.pick_id}\` **${j.title}**, ${j.company} (${j.fit.score}) · listed as *${j.geo.evaluated.slice(0, 60)}* · [check](${j.apply_url})`);
    }
    // Never let the list end without saying it was cut. A silent truncation here reads
    // as "that was all of them".
    if (ambiguous.length > SHOWN) {
      out.push('');
      out.push(`*Showing the ${SHOWN} best-scoring of ${ambiguous.length}. The rest are kept in \`data/jobs.json\`: ask for any of them by code any time:*`);
      out.push('');
      out.push(ambiguous.slice(SHOWN).map(j => `\`${j.pick_id}\``).join(' · '));
    }
    out.push('');
  }

  out.push('---');
  out.push('');
  out.push('## Run health');
  out.push('');
  out.push(`| | |`);
  out.push(`|---|---|`);
  out.push(`| Employer feeds scanned | ${health.companies_ok}/${health.companies_total} |`);
  out.push(`| Postings fetched | ${health.jobs_fetched} |`);
  out.push(`| Inside the commute box | ${health.in_box} |`);
  out.push(`| Dropped: out of box | ${health.out_of_box} |`);
  out.push(`| Dropped: disqualified (${service.owners ? 'engineering, clearance, sales…' : 'by the rules you set'}) | ${health.fatal} |`);
  out.push(`| Held for review: location unclear | ${health.ambiguous} |`);
  out.push(`| Brand new requisitions this run | ${seenStats.brandNew} |`);
  out.push(`| Reqs that closed since last run | ${seenStats.closed} |`);
  if (seenStats.filtered) out.push(`| Still open, stopped matching your tracks | ${seenStats.filtered} |`);
  if (seenStats.coldStarted) out.push(`| Backdated (employer polled for the first time) | ${seenStats.coldStarted} |`);
  if (health.declined_suppressed) out.push(`| Hidden because you already said no | ${health.declined_suppressed} |`);
  if (health.title_filtered_out) out.push(`| Dropped on title before any other test | ${health.title_filtered_out} |`);
  if (health.below_review) out.push(`| Scored below your review floor (mostly age) | ${health.below_review} |`);

  /**
   * THE BOX CENSUS, stated out loud, because a list that does not name its blind spots reads
   * as exhaustive when it is not.
   *
   * This is the honest denominator: how many requisitions are open inside her commute box at
   * the employers we watch, against how many she is being shown. On 2026-08-19 that was 3,786
   * against 159 across tiers 1 and 2, and nothing in this repo could compute either number the
   * day before, because the title prefilter ran ahead of the commute box.
   *
   * The gap is not a scandal on its own: most of it is roles that genuinely are not her lane,
   * and a digest padded with in-box accountant reqs would be a worse product. It is here
   * because it is OUR filter rather than the employer's, and she is entitled to know the size
   * of what we decided not to show her, and to go and look.
   */
  const census = health.census ?? null;
  if (census) {
    const rows = Object.values(census);
    const box = rows.reduce((n, r) => n + (r.in_box ?? 0), 0);
    const unresolved = rows.reduce((n, r) => n + (r.ambiguous ?? 0), 0);
    const hidden = rows.reduce((n, r) => n + (r.title_hidden ?? 0), 0);
    const unread = (health.truncated?.length ?? 0)
      + (health.companies_skipped?.length ?? 0) + (health.failures?.length ?? 0);
    if (box) {
      out.push('');
      out.push(`**Inside your commute box right now: ${box} open requisitions** across the employers we `
        + `watch${unresolved ? `, plus ${unresolved} whose location we could not resolve` : ''}. `
        + `${jobs.length} of them are on this list. `
        + `${hidden} were held back by the track vocabulary before anything scored them, which is our `
        + `filter and not the employer's, and all of them are in \`data/box-inventory.json\`; `
        + `\`node engine/box.mjs --employer <id>\` will show you any employer's whole box.`);
      if (unread) {
        out.push('');
        out.push(`That ${box} is a floor, not a total: ${unread} employer${unread > 1 ? 's were' : ' was'} `
          + `truncated, skipped or unreachable this run, so the real box is larger. `
          + `\`node engine/census.mjs --tier 1,2\` names each one.`);
      }
    }
  }

  // Truncation was computed, persisted, and never shown. A partial board looks exactly
  // like a complete one in the digest unless it is said out loud.
  if (health.truncated?.length) {
    out.push('');
    out.push(`⚠️ **${health.truncated.length} employer${health.truncated.length > 1 ? 's were' : ' was'} only partly readable this run**: a page failed or a cap was hit part-way, so roles at ${health.truncated.join(', ')} may be missing from this list. Nothing was marked closed at those employers.`);
  }
  if (health.companies_skipped?.length) {
    out.push('');
    out.push(`*${health.companies_skipped.length} employer${health.companies_skipped.length > 1 ? 's' : ''} skipped without being read: ${health.companies_skipped.map(s => `\`${s.company}\` (${s.reason})`).join(', ')}.*`);
  }
  if (health.companies_empty?.length) {
    out.push('');
    out.push(`*${health.companies_empty.length} board${health.companies_empty.length > 1 ? 's' : ''} answered with zero postings, usually a token that resolves but points at the wrong board: ${health.companies_empty.map(c => `\`${c}\``).join(', ')}.*`);
  }
  if (health.failures?.length) {
    out.push('');
    out.push(`**${health.failures.length} feeds failed** (usually a wrong board token, fixable, and these are the ones we are missing):`);
    out.push('');
    for (const f of health.failures) out.push(`- \`${f.company}\`: ${f.error}`);
  }
  out.push('');
  out.push(`*Generated ${generatedAt} by \`engine/scout.mjs\`. Sources: public ATS job feeds only.*`);
  out.push('');

  return withBoxBanner(stripEmDashes(out.join('\n')));
}

/** A compact one-screen version for a phone or a Slack-style ping. */
export function renderBrief({ jobs, profile, generatedAt, previousKeys, freshKnown = true }) {
  // Same split, same reason, one definition. A one-screen brief has eight slots and cannot
  // afford to spend one of them telling her to apply to something she has already sent.
  const { actionable, inFlight } = partition(jobs);
  const unsent = inFlight.filter(j => j.campaign?.disposition === 'in_flight');
  const apply = actionable.filter(j => j.fit.score >= profile.thresholds.apply).slice(0, 8);
  // "new" used to mean "cleared the apply bar", with no freshness test at all, so the
  // brief contradicted the digest it was generated from in the same run.
  const fresh = previousKeys && freshKnown ? apply.filter(j => !previousKeys.has(j.key)).length : null;
  const headline = fresh == null
    ? `**${apply.length} roles worth your time, ${generatedAt.slice(0, 10)}**`
    : `**${apply.length} roles worth your time${fresh ? `, ${fresh} new since the last run` : ' (none new since the last run)'}, ${generatedAt.slice(0, 10)}**`;
  const out = [headline, ''];
  if (unsent.length) {
    out.push(`📌 **${unsent.length} kit${unsent.length === 1 ? '' : 's'} already built and not sent** `
      + `(${unsent.map(j => `\`${j.pick_id}\` ${j.company}`).join(', ')}). Closest thing to done you have.`);
    out.push('');
  }
  for (const j of apply) {
    out.push(`\`${j.pick_id}\` **${j.title}** · ${j.company}, ${city(j)} · ${j.fit.score} · [apply](${j.apply_url})`);
  }
  out.push('', 'Reply with the codes you want.');
  return withBoxBanner(stripEmDashes(out.join('\n')));
}

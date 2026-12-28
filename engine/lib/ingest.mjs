/**
 * ingest.mjs: read ONE requisition from ONE link.
 *
 * ## Why this exists
 *
 * Every other reader in this engine enumerates an employer's board. This one does the
 * opposite and it is a different problem: The candidate has a specific link, usually because a
 * recruiter sent it or a human found it, and she wants the resume for that requisition. The
 * cost today is that somebody transcribes the job description into chat, an agent reads it
 * once, and the posting is never committed anywhere, so nothing downstream can check
 * anything against it later.
 *
 * The design of record is `docs/16-url-to-resume.md`. This module is the pure half: given
 * bytes and a URL it produces a Posting. It performs no I/O at all, which is what lets the
 * whole extraction ladder be tested offline in a container that cannot reach a job board.
 *
 * ## The invariant that makes this legal, and it is an invariant rather than a setting
 *
 * **One requisition per invocation. No link following, no enumeration, no crawl.**
 *
 * Rule 7 in CLAUDE.md bans aggregating a third-party marketplace to harvest other companies'
 * postings. Reading one link a human already has open is categorically not that, and the
 * property that makes it categorically not that is this invariant. So it is enforced in the
 * shape of the code rather than promised in a comment: `detailApiFor()` only ever returns a
 * PER-REQUISITION endpoint. Where an ATS exposes no single-posting endpoint (Ashby is the
 * live example) the answer is to fall back to JSON-LD on the page we were given, never to
 * fetch that employer's board and filter it down to one row. A board fetch is enumeration
 * even when you throw 99% of it away.
 *
 * ## The extraction ladder, and why it is ordered this way
 *
 * 1. **`JobPosting` JSON-LD.** Employers publish it on requisition pages specifically so
 *    machines can read it. It is schema.org, it is what Google for Jobs indexes, and it is
 *    the same rung `jsonld-feed.mjs` already uses. It is first because it is structured,
 *    standard, and identical across employers.
 * 2. **The host's own per-requisition JSON endpoint.** Better fielded than JSON-LD when the
 *    host is a known ATS: real ids, real posted dates, the employer's own location strings.
 * 3. **The HTML body.** Always available, always the worst of the three, and it says so.
 *
 * Which rung answered is recorded on the record, because a thin read and a thin job are
 * indistinguishable on the page and must never be indistinguishable in the data.
 *
 * ## What is deliberately not done here
 *
 * No field is ever invented. A missing location stays null and geo.mjs resolves it to
 * `ambiguous`, which is the honest answer and which `kit.mjs` already knows how to warn
 * about. Guessing "San Jose" because the employer is headquartered there would put her in
 * front of a form for a desk in Colorado.
 */

import { htmlToText, jsonLdBlocks, parseJsonLdBody } from './html.mjs';
import { microdataItems, describeJobPostingShape, describeShapeLine } from './microdata.mjs';

import { _internals as GEO } from './geo.mjs';
import { UNSPLIT_HEADING } from './page-capture.mjs';

/** The ladder, in the order it is attempted. Recorded on every record. */
export const RUNGS = ['jsonld', 'ats_api', 'html'];

/**
 * What to do with a link to a job marketplace rather than to the employer.
 *
 * Rule 7's ban is on AGGREGATING a marketplace to harvest other companies' postings, and its
 * stated reason is data quality: a mirror lags, carries reposts and duplicates, and its apply
 * link is often a redirect rather than the requisition. None of that is a reason to refuse to
 * read the one link she is already looking at, and the no-crawl invariant above is what keeps
 * reading it from becoming the thing the rule forbids.
 *
 * So the default is `read_and_label`: read it, mark the record, warn that the apply URL may be
 * a redirect, and prefer the employer's own requisition whenever the page names it.
 *
 * This is a default in force and not a ruling. The coach can make it `refuse` in one edit and
 * the feature still works for every employer-hosted link, which is most of them. Recorded in
 * `<client folder>/OPEN-QUESTIONS.md` and in docs/16 §3.4.
 */
export const MARKETPLACE_POLICY = 'read_and_label';   // 'read_and_label' | 'refuse'

/**
 * Hosts that mirror other companies' postings.
 *
 * LinkedIn is on this list and is also a legitimate EMPLOYER whose own requisitions rule 7
 * explicitly permits reading. Both are true at once, so the host puts the label on and
 * `employerOwnsHost()` takes it back off when the posting turns out to be LinkedIn's own.
 */
const MARKETPLACES = {
  'linkedin.com': { name: 'LinkedIn Jobs', owner: 'linkedin' },
  'indeed.com': { name: 'Indeed', owner: null },
  'glassdoor.com': { name: 'Glassdoor', owner: null },
  'ziprecruiter.com': { name: 'ZipRecruiter', owner: null },
  'monster.com': { name: 'Monster', owner: null },
  'dice.com': { name: 'Dice', owner: null },
  'simplyhired.com': { name: 'SimplyHired', owner: null },
  'builtin.com': { name: 'Built In', owner: null },
  'wellfound.com': { name: 'Wellfound', owner: null },
  'angel.co': { name: 'AngelList', owner: null },
  'otta.com': { name: 'Otta', owner: null },
  'levels.fyi': { name: 'levels.fyi', owner: null },
};

/** The registrable-ish domain, enough to look a host up in the tables above. */
export function baseDomain(host) {
  const parts = String(host || '').toLowerCase().replace(/^www\./, '').split('.');
  if (parts.length <= 2) return parts.join('.');
  // Two-label public suffixes we actually meet. Nothing here needs a full PSL.
  const tail2 = parts.slice(-2).join('.');
  const tail3 = parts.slice(-3).join('.');
  if (/^(co|com|org|net|ac|gov)\.[a-z]{2}$/.test(tail2)) return tail3;
  return tail2;
}

/**
 * Classify a link: which ATS, which per-requisition endpoint, is it a mirror.
 *
 * Returns `{ ok: false, error }` for anything that is not an http(s) URL rather than throwing,
 * because the caller is a CLI holding a string a human typed.
 */
export function classifyUrl(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl).trim()); } catch {
    return { ok: false, error: `"${rawUrl}" is not a URL I can read. Give the full link including https://` };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, error: `${u.protocol} is not a web link. Only http and https are read.` };
  }

  stripNoiseParams(u);

  const host = u.hostname.toLowerCase();
  const domain = baseDomain(host);
  const marketplace = MARKETPLACES[domain] ?? null;
  const ats = detectAts(host, u.pathname);
  const detail = ats ? detailApiFor(ats, u) : null;

  return {
    ok: true,
    url: u.toString(),
    host,
    origin: u.origin,
    path: u.pathname,
    ats: ats,
    // null is a normal, expected answer. It means "no per-requisition endpoint for this host",
    // which sends us to JSON-LD and then HTML, both of which read the page we were given.
    detail_api: detail?.api ?? null,
    ats_id_hint: detail?.ats_id ?? null,
    employer_hint: detail?.employer ?? tenantFromPath(ats, u),
    marketplace: marketplace?.name ?? null,
    marketplace_owner: marketplace?.owner ?? null,
  };
}

/**
 * Query parameters that describe how she FOUND the posting, not which posting it is.
 *
 * The link she pastes is usually copied straight out of a search result, so it carries the search
 * back with it. The Google APMM link arrived as
 * `...jobs/results/118388659371025094-associate-product-marketing-manager?q=%22Associate%20Product
 * %20Marketing%20Manager%22&employment_type=FULL_TIME&company=Google`.
 *
 * Left in, that whole string becomes `apply_url`: the address printed in her kit, written into the
 * tracker, and clicked months later. It still resolves today, and it is noise that ages badly and
 * leaks her search terms into a shared spreadsheet. The requisition id is in the path, so none of
 * it identifies anything.
 *
 * Deliberately a DENYLIST rather than stripping every parameter: plenty of ATS links carry the
 * requisition id in the query (`?gh_jid=`, `?jobId=`), and dropping those would break the link
 * entirely. Remove only what is known to be search or tracking.
 *
 * `jk` was on this list once and should not be again: on Indeed the URL is
 * `/viewjob?jk=<id>` with no id anywhere else, so `jk` IS the requisition id, not tracking.
 * Stripping it left a link with nothing that identified the posting at all.
 */
const NOISE_PARAMS = [
  /^utm_/i, /^gh_src$/i, /^src$/i, /^source$/i, /^ref$/i, /^referrer$/i, /^trk$/i, /^trackingId$/i,
  /^q$/i, /^query$/i, /^keywords?$/i, /^search$/i, /^sort_by$/i, /^sort$/i, /^page$/i,
  /^employment_type$/i, /^company$/i, /^location$/i, /^distance$/i, /^from$/i,
];

export function stripNoiseParams(u) {
  for (const key of [...u.searchParams.keys()]) {
    if (NOISE_PARAMS.some(re => re.test(key))) u.searchParams.delete(key);
  }
  return u;
}

/**
 * The board token for the ATS hosts that have no per-requisition API here but still put the employer first in the path:
 * jobs.ashbyhq.com/{org}/{id} and apply.workable.com/{account}/j/{id}. Without it an Ashby link had NO employer hint,
 * fell through to the host rules, and resolved to whichever registry row had registered that shared host first.
 */
function tenantFromPath(ats, u) {
  if (ats !== 'ashby' && ats !== 'workable') return null;
  const first = u.pathname.split('/').filter(Boolean)[0];
  return first ? first.toLowerCase() : null;
}

/** Which ATS serves this host, by the host families each one actually uses. */
function detectAts(host, path) {
  if (/(^|\.)greenhouse\.io$/.test(host)) return 'greenhouse';
  if (/(^|\.)lever\.co$/.test(host)) return 'lever';
  if (/(^|\.)ashbyhq\.com$/.test(host)) return 'ashby';
  if (/(^|\.)smartrecruiters\.com$/.test(host)) return 'smartrecruiters';
  if (/\.wd\d+\.myworkdayjobs\.com$/.test(host)) return 'workday';
  if (/(^|\.)workable\.com$/.test(host)) return 'workable';
  if (/(^|\.)icims\.com$/.test(host)) return 'icims';
  if (/(^|\.)eightfold\.ai$/.test(host)) return 'eightfold';
  // An employer that embeds Greenhouse on its own domain still exposes the board token in the
  // path. Cheap to notice and it upgrades the read from HTML to a real API.
  if (/\/embed\/job_app\b/.test(path)) return 'greenhouse';
  return null;
}

/**
 * The PER-REQUISITION endpoint for one link, or null.
 *
 * Read the invariant at the top of this file before adding to this function. Every entry here
 * addresses exactly one requisition. Nothing here may return a board listing, a search, or an
 * endpoint that must be filtered down to find the row we want. Ashby is deliberately absent
 * for exactly that reason: its public API is board-shaped, so an Ashby link is read from the
 * JSON-LD on the page instead.
 */
export function detailApiFor(ats, u) {
  const seg = u.pathname.split('/').filter(Boolean);

  if (ats === 'greenhouse') {
    // boards.greenhouse.io/{board}/jobs/{id}, job-boards.greenhouse.io/{board}/jobs/{id},
    // and the embed form ...?for={board}&gh_jid={id}
    const i = seg.indexOf('jobs');
    const board = u.searchParams.get('for') ?? (i > 0 ? seg[i - 1] : seg[0] ?? null);
    const id = u.searchParams.get('gh_jid') ?? (i >= 0 ? seg[i + 1] : null);
    if (!board || !id) return null;
    return {
      api: `https://boards-api.greenhouse.io/v1/boards/${board}/jobs/${id}`,
      ats_id: String(id), employer: board,
    };
  }

  if (ats === 'lever') {
    // jobs.lever.co/{org}/{uuid}
    const [org, id] = seg;
    if (!org || !id) return null;
    return { api: `https://api.lever.co/v0/postings/${org}/${id}`, ats_id: id, employer: org };
  }

  if (ats === 'smartrecruiters') {
    // jobs.smartrecruiters.com/{company}/{id}-{slug}
    const [company, tail] = seg;
    if (!company || !tail) return null;
    const id = (tail.match(/^(\d+)/) ?? [])[1] ?? tail;
    return {
      api: `https://api.smartrecruiters.com/v1/companies/${company}/postings/${id}`,
      ats_id: id, employer: company,
    };
  }

  if (ats === 'workday') {
    // {tenant}.wd{N}.myworkdayjobs.com/[{locale}/]{site}/job/{location}/{slug}_{reqid}
    // becomes {host}/wday/cxs/{tenant}/{site}/job/{location}/{slug}_{reqid}
    const tenant = u.hostname.split('.')[0];
    const parts = [...seg];
    if (/^[a-z]{2}(-[A-Za-z]{2,4})?$/.test(parts[0] ?? '')) parts.shift();   // drop the locale
    const site = parts.shift();
    if (!site || parts[0] !== 'job') return null;
    return {
      api: `https://${u.hostname}/wday/cxs/${tenant}/${site}/${parts.join('/')}`,
      ats_id: parts[parts.length - 1] ?? null,
      employer: tenant,
    };
  }

  return null;
}

/* ────────────────────────────────────────────────── rung 1: JobPosting JSON-LD */

/**
 * Every `JobPosting` on a page, with the fields a TAILORED RESUME needs.
 *
 * This is deliberately NOT `extractJsonLdJobs` from endpoint-discovery.mjs. That one exists to
 * enumerate a board and returns title, identifier, datePosted, locations and url. It does not
 * return `description`, which is fine for enumeration and fatal here: the description is the
 * entire input to `jd.mjs`, to the body half of the score, and to the tailoring brief.
 *
 * `endpoint-discovery.mjs` has been widened alongside this so the FEED rung stops minting
 * empty-bodied postings too. See docs/16 CDR-1.
 */
export function extractJsonLdPostings(html) {
  const out = [];
  // Shared with the FEED rung on purpose. The script tag is found by its DECODED type, because
  // ServiceNow publishes `type="application/ld&#x2B;json"` and a literal match reads that page
  // as carrying no structured data at all. See jsonLdBlocks in endpoint-discovery.mjs.
  for (const body of jsonLdBlocks(html)) {
    const parsed = parseJsonLdBody(body);
    if (parsed) walkForJobPostings(parsed, out);
  }
  return out;
}

/**
 * The same reading, applied to schema.org MICRODATA on the page.
 *
 * Same standard, same vocabulary, different carrier: `itemtype`/`itemprop` attributes instead
 * of a script block. A link she was sent to an employer who publishes it that way used to come
 * back "copy the description text and re-run with --text" when the posting was fully readable.
 */
export function extractMicrodataPostings(html) {
  const out = [];
  for (const item of microdataItems(html)) walkForJobPostings(item, out);
  return out;
}

function walkForJobPostings(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach(n => walkForJobPostings(n, out)); return; }
  const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
  if (types.includes('JobPosting')) out.push(readJobPosting(node));
  for (const v of Object.values(node)) if (v && typeof v === 'object') walkForJobPostings(v, out);
}

/**
 * Items of one schema.org text field that carries a LIST.
 *
 * Employers join list items with <br>, <li>, newlines or a literal `&nbsp;` (Meta). Verbatim
 * repeats are kept once (Meta's preferred list repeated three bullets) and counted. Meta also
 * loses the separator before some items ("...strategic alignment Experience using AI-powered
 * tools..."), so a capitalised list opener that follows a lowercase word is split off; every such
 * repair is counted and reported, never silent.
 */
/** One schema.org value as text: a string as is, an array element by element, an object by its name. */
function fieldText(v) {
  if (v == null) return '';
  if (Array.isArray(v)) return v.map(fieldText).filter(Boolean).join('\n');
  if (typeof v === 'object') {
    const months = Number(v.monthsOfExperience);
    const parts = [v.credentialCategory ?? v.name ?? v.description ?? v.value,
      Number.isFinite(months) && months > 0 ? `${months % 12 === 0 ? months / 12 : (months / 12).toFixed(1)} years of experience` : null].filter(x => x != null && typeof x !== 'object');
    return parts.map(String).join(': ');
  }
  return String(v);
}

export function listFromStructuredField(v) {
  const raw = fieldText(v);
  if (!raw.trim()) return { items: [], repeats: 0, repairs: 0 };
  let repairs = 0;
  const spaced = raw.replace(/&nbsp;|\u00a0/gi, '\n');
  // The lost separator is repaired only where it plainly is one: the text before it is already a full
  // line (50+ characters ending in a lowercase word) and what follows is a capitalised list opener
  // ("...strategic alignment Experience using AI-powered tools..."). A short left side ("5+ years of
  // relevant Experience in brand marketing") is a sentence, not two items.
  const flat = htmlToText(spaced).replace(/ (?=(?:Experience|Demonstrated|Track record|Proven|Ability) [a-z])/g, (m, off, str) => {
    const left = str.slice(str.lastIndexOf('\n', off) + 1, off);
    if (left.length >= 50 && /[a-z,)]$/.test(left)) { repairs++; return '\n'; }
    return m;
  });
  const items = [];
  let repeats = 0;
  for (const l of flat.split('\n').map(x => x.replace(/^[\s\-\u2022\u00b7*]+/, '').trim()).filter(Boolean)) {
    if (items.includes(l)) repeats++; else items.push(l);
  }
  return { items, repeats, repairs };
}

/**
 * The schema.org JobPosting fields that carry the requirement lists. These are APPENDED to the
 * description so the fit read and the kit see them, but under a heading that says what they are:
 * schema.org has no minimum/preferred distinction, so on Meta one `qualifications` field held
 * five minimum and ten preferred bullets in a single list. They are filed under the UNSPLIT
 * heading (`lib/page-capture.mjs`), which `lib/jd.mjs` keeps out of the required list.
 */
const STRUCTURED_LISTS = ['educationRequirements', 'experienceRequirements', 'skills', 'qualifications'];

function readJobPosting(n) {
  const base = n.description ? htmlToText(String(n.description)) : '';
  const fields = {};
  const resp = listFromStructuredField(n.responsibilities);
  let description = base;
  let repairs = resp.repairs, repeats = resp.repeats;
  if (resp.items.length) {
    description += `\n\nResponsibilities\n${resp.items.map(i => `- ${i}`).join('\n')}`;
    fields.responsibilities = resp.items.length;
  }
  const merged = [];
  for (const f of STRUCTURED_LISTS) {
    const l = listFromStructuredField(n[f]);
    repairs += l.repairs; repeats += l.repeats;
    for (const i of l.items) if (!merged.includes(i)) merged.push(i); else repeats++;
    if (l.items.length) fields[f] = l.items.length;
  }
  // When the description already carries these lines under its own headings, appending them again
  // would print the same requirements twice, once as an "unverified" list beside the verified one.
  const haystack = base.replace(/\s+/g, ' ');
  const fresh = merged.filter(i => !haystack.includes(i.replace(/\s+/g, ' ').slice(0, 80)));
  if (fresh.length) description += `\n\n${UNSPLIT_HEADING}\n${fresh.map(i => `- ${i}`).join('\n')}`;
  return {
    title: text(n.title),
    identifier: typeof n.identifier === 'object' ? text(n.identifier?.value) : text(n.identifier),
    description: description || null,
    datePosted: text(n.datePosted),
    validThrough: text(n.validThrough),
    employmentType: Array.isArray(n.employmentType) ? n.employmentType.join(', ') : text(n.employmentType),
    company: text(n.hiringOrganization?.name ?? n.hiringOrganization),
    locations: readLocations(n),
    compensation: readSalary(n.baseSalary),
    department: text(n.occupationalCategory) || text(n.industry) || null,
    url: text(n.url),
    // What the structured data carried beyond the description, and how many lines it merged.
    // Read by the requirements verdict in engine/ingest.mjs (`requirementsVerdict`).
    structured_fields: Object.keys(fields).length ? { ...fields, qualification_items: merged.length, repeats_dropped: repeats, boundary_repairs: repairs } : null,
  };
}

function readLocations(n) {
  const raw = n.jobLocation;
  const list = (Array.isArray(raw) ? raw : [raw]).filter(Boolean).map(l => {
    const a = l.address ?? l;
    return [a.addressLocality, a.addressRegion, a.addressCountry].filter(Boolean)
      .map(x => (typeof x === 'object' ? (x.name ?? '') : x)).filter(Boolean).join(', ');
  }).filter(Boolean);
  // schema.org says remote roles carry TELECOMMUTE. geo.mjs already reads the word "remote",
  // so translate rather than inventing a city.
  if (/telecommute/i.test(String(n.jobLocationType ?? ''))) list.push('Remote');
  return list;
}

function readSalary(b) {
  if (!b) return null;
  if (typeof b === 'string' || typeof b === 'number') return String(b);
  const v = b.value ?? b;
  const unit = text(v.unitText) || text(b.unitText);
  const cur = text(b.currency) || text(v.currency) || '';
  const lo = v.minValue ?? v.value ?? null;
  const hi = v.maxValue ?? null;
  if (lo == null && hi == null) return null;
  const span = hi != null && lo != null ? `${lo} - ${hi}` : String(lo ?? hi);
  return [cur, span, unit ? `per ${String(unit).toLowerCase()}` : null].filter(Boolean).join(' ');
}

const text = v => (v == null || typeof v === 'object' ? null : String(v).trim() || null);

/* ────────────────────────────────────────────────── rung 2: the host's own JSON */

/**
 * One requisition out of a per-requisition ATS response.
 *
 * Field mappings match `feeds.mjs` exactly, on purpose: a role read through a link and the same
 * role read through its employer's board must produce the same record, or the score moves
 * depending on how she happened to find it.
 */
export function postingFromAtsJson(ats, data, cls = {}) {
  if (!data || typeof data !== 'object') return null;

  if (ats === 'greenhouse') {
    if (!data.id && !data.title) return null;
    return {
      title: text(data.title),
      identifier: text(data.id) ?? cls.ats_id_hint,
      description: data.content ? htmlToText(data.content) : null,
      datePosted: text(data.first_published) ?? text(data.updated_at),
      company: text(data.company_name),
      locations: [data.location?.name, ...(data.offices ?? []).map(o => o.name)].filter(Boolean),
      department: (data.departments ?? []).map(d => d.name).filter(Boolean).join(' / ') || null,
      employmentType: null,
      compensation: greenhousePay(data),
      url: text(data.absolute_url),
      validThrough: null,
    };
  }

  if (ats === 'lever') {
    if (!data.id && !data.text) return null;
    return {
      title: text(data.text),
      identifier: text(data.id) ?? cls.ats_id_hint,
      description: [
        data.descriptionPlain,
        ...(data.lists ?? []).map(l => `${l.text}\n${htmlToText(l.content ?? '')}`),
        data.additionalPlain,
      ].filter(Boolean).join('\n\n') || null,
      datePosted: data.createdAt ? new Date(data.createdAt).toISOString() : null,
      company: null,
      locations: [
        data.categories?.location,
        ...(data.categories?.allLocations ?? []),
        data.workplaceType,
      ].filter(Boolean),
      department: [data.categories?.department, data.categories?.team].filter(Boolean).join(' / ') || null,
      employmentType: text(data.categories?.commitment),
      compensation: text(data.salaryRange?.text) ?? null,
      url: text(data.applyUrl) ?? text(data.hostedUrl),
      validThrough: null,
    };
  }

  if (ats === 'smartrecruiters') {
    if (!data.id && !data.name) return null;
    const s = data.jobAd?.sections ?? {};
    return {
      title: text(data.name),
      identifier: text(data.id) ?? cls.ats_id_hint,
      description: [s.companyDescription?.text, s.jobDescription?.text, s.qualifications?.text, s.additionalInformation?.text]
        .filter(Boolean).map(htmlToText).join('\n\n') || null,
      datePosted: text(data.releasedDate),
      company: text(data.company?.name),
      locations: [
        [data.location?.city, data.location?.region, data.location?.country].filter(Boolean).join(', '),
        data.location?.remote ? 'Remote' : null,
      ].filter(Boolean),
      department: text(data.department?.label) ?? text(data.function?.label),
      employmentType: text(data.typeOfEmployment?.label),
      compensation: null,
      url: text(data.applyUrl) ?? null,
      validThrough: null,
    };
  }

  if (ats === 'workday') {
    const info = data.jobPostingInfo ?? data;
    if (!info.title && !info.jobDescription) return null;
    return {
      title: text(info.title),
      identifier: text(info.jobReqId) ?? text(info.id) ?? cls.ats_id_hint,
      description: info.jobDescription ? htmlToText(info.jobDescription) : null,
      // Workday sends "Posted 3 Days Ago" here, which is not a date. `startDate` is a real one
      // when present; anything unparseable stays null and the ledger's first_seen takes over.
      datePosted: text(info.startDate),
      company: text(data.hiringOrganization?.name),
      locations: [info.location, ...(info.additionalLocations ?? [])].filter(Boolean),
      department: null,
      employmentType: text(info.timeType),
      compensation: null,
      url: text(info.externalUrl),
      validThrough: null,
    };
  }

  return null;
}

/** Greenhouse posts California bands in `pay_input_ranges`, which is not in the description. */
function greenhousePay(data) {
  const r = (data.pay_input_ranges ?? [])[0];
  if (!r) return null;
  const parts = [r.currency_type, r.min_cents != null ? r.min_cents / 100 : null,
    r.max_cents != null ? `- ${r.max_cents / 100}` : null, r.title].filter(v => v != null && v !== '');
  return parts.length ? parts.join(' ') : null;
}

/* ────────────────────────────────────────────────── rung 3: the page itself */

/**
 * Pull the inner HTML of the first element matching `tag` whose attributes match `attrRe`,
 * counting nested same-name tags so a `<div>` full of `<div>`s does not close early.
 *
 * A regex alone cannot do this and the naive `<div ...>([\s\S]*?)</div>` returns the first
 * nested close, which on a real careers page is about forty characters of the job description.
 */
export function extractElement(html, tag, attrRe = null) {
  const src = String(html ?? '');
  const open = new RegExp(`<${tag}\\b([^>]*)>`, 'gi');
  let m;
  while ((m = open.exec(src))) {
    if (attrRe && !attrRe.test(m[1])) continue;
    if (/\/>$/.test(m[0])) continue;
    let depth = 1;
    const scan = new RegExp(`<(\\/?)${tag}\\b[^>]*?(\\/?)>`, 'gi');
    scan.lastIndex = open.lastIndex;
    let t;
    while ((t = scan.exec(src))) {
      if (t[2] === '/') continue;                 // self-closing, not a level
      depth += t[1] === '/' ? -1 : 1;
      if (depth === 0) return src.slice(open.lastIndex, t.index);
    }
    return src.slice(open.lastIndex);             // unclosed; take the rest
  }
  return null;
}

const CONTENT_HINT = /(?:class|id)\s*=\s*["'][^"']*(?:job[-_]?(?:description|details|post|content)|posting[-_]?(?:body|description)|description|jobdesc|ats-description)/i;

/**
 * Last rung. Read the page as text.
 *
 * Honest about what it is: a whole-page read carries navigation, cookie banners and the
 * employer's boilerplate alongside the requisition. `jd.mjs` tolerates that because it keys on
 * headings, and the caller records `rung: "html"` so nobody downstream mistakes this for
 * structured data.
 */
export function postingFromHtml(html, url) {
  const src = String(html ?? '');
  if (!src.trim()) return null;

  const body =
    extractElement(src, 'div', CONTENT_HINT) ??
    extractElement(src, 'section', CONTENT_HINT) ??
    extractElement(src, 'main') ??
    extractElement(src, 'article') ??
    extractElement(src, 'body') ??
    src;

  const description = htmlToText(stripChrome(body));
  const h1 = extractElement(src, 'h1');
  // Each candidate in turn, skipping any that is page furniture rather than a job title.
  const title = [
    metaContent(src, 'og:title'),
    h1 ? htmlToText(h1) : null,
    cleanPageTitle(extractElement(src, 'title')),
  ].map(t => (t ? t.trim() : null)).find(t => t && !isJunkTitle(t)) ?? null;

  return {
    title,
    identifier: null,
    description: description || null,
    datePosted: null,
    validThrough: null,
    employmentType: null,
    company: metaContent(src, 'og:site_name') || null,
    locations: locationsFromText(description),
    compensation: null,
    department: null,
    url: metaContent(src, 'og:url') || url || null,
  };
}

function stripChrome(html) {
  return String(html)
    .replace(/<\s*(script|style|noscript|svg)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ')
    .replace(/<\s*(nav|header|footer|aside)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ');
}

function metaContent(html, prop) {
  const m = String(html).match(
    new RegExp(`<meta[^>]+(?:property|name)\\s*=\\s*["']${prop}["'][^>]*>`, 'i'));
  if (!m) return null;
  const c = m[0].match(/content\s*=\s*["']([^"']*)["']/i);
  return c ? c[1].trim() || null : null;
}

/** "Senior PMM | Acme Careers" is a title with a site name stapled to it. */

/**
 * Page furniture sitting where a job title should be.
 *
 * MEASURED on Google's careers page, 2026-08-18: its `<h1>` is literally the words "job details".
 * The extractor took it, `title_from` reported "posting", and the record carried a job called
 * "job details", which would have gone straight onto the kit directory name and the tracker row.
 *
 * A junk title is WORSE than no title. No title falls through to the URL slug and says where it
 * came from; a junk one wears the employer's authority. So these are rejected and the next
 * candidate is used.
 */
const NOT_A_JOB_TITLE = new RegExp('^(?:' + [
  'jobs?', 'job details?', 'job description', 'job posting', 'careers?', 'search jobs?', 'job search', 'apply', 'apply now',
  'opportunities', 'open positions?', 'current openings?', 'home', 'overview',
  // Bot walls and error pages answer 200 with a title that names the wall, never the job (found 2026-10-30: Waymo's embed read as a
  // posting titled "JavaScript is disabled" and went on to a kit command).
  'javascript is (?:disabled|required)', '(?:please )?enable javascript.*', 'just a moment\\.*', 'attention required.*', 'access denied', '(?:403|404|500)(?: error)?(?:[ :-]+(?:forbidden|not found|internal server error|error))?',
  'page not found', 'not found', 'loading\\.*', 'please wait.*', 'are you a (?:robot|human).*', 'verify you are (?:a )?human.*', 'security check.*', 'request blocked',
].join('|') + ')$', 'i');

export function isJunkTitle(t) {
  const s = String(t ?? '').trim();
  return !s || s.length < 3 || NOT_A_JOB_TITLE.test(s.replace(/\s+/g, ' '));
}

/** US state and territory codes, so a "City, ST" match is a real place and not any capitalised pair. */
const US_STATES = new Set(('AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH '
  + 'NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC PR VI GU AS MP').split(' '));

/**
 * Places the employer printed in the page's own header region.
 *
 * READING, NOT GUESSING, and that distinction is the whole justification. Google's careers page
 * renders its location as a Material icon ligature followed by plain text:
 *
 *     corporate_fare Google place Mountain View, CA, USA
 *
 * The location is right there in the bytes the employer served. Without this the record came back
 * with `location_raw: []`, geo said `ambiguous`, and the kit warned that "this posting never said
 * where the desk is" about a posting whose second line says Mountain View. That warning is
 * expensive: it is the one telling her to go and verify before spending an evening, so spending it
 * on a posting that did say costs the warning its meaning.
 *
 * Bounded deliberately, because a WRONG location is the failure that sends her to a form for a desk
 * in another state:
 *   - only the first `limit` characters, which is the header, never the body of the description
 *   - only `City, ST` where ST is a real US state code
 *   - every match kept rather than the first, because geo.mjs already reasons about multi-site
 *     postings and picking one would be exactly the invention this avoids
 */
export function locationsFromText(text, { limit = 1500 } = {}) {
  const head = String(text ?? '').slice(0, limit);
  const out = [];
  const add = label => { if (label && !out.includes(label)) out.push(label); };

  // Rule 1: `City, ST` with a real US state code.
  const re = /\b([A-Z][A-Za-z.'\u2019-]+(?:[ -][A-Z][A-Za-z.'\u2019-]+){0,3}),\s*([A-Z]{2})\b/g;
  let m;
  while ((m = re.exec(head)) !== null) {
    if (US_STATES.has(m[2])) add(`${m[1]}, ${m[2]}`);
  }

  // Rule 2: any header line naming a place geo.mjs ALREADY KNOWS, in or out of the box.
  //
  // THIS RULE EXISTS BECAUSE RULE 1 ALMOST SENT HER TO SYDNEY. Google's Associate Product
  // Marketing Manager requisition, read 2026-08-18, has this in its header:
  //
  //     corporate_fare Google place Sydney NSW, Australia
  //
  // "Sydney NSW, Australia" is not `City, ST`, so rule 1 found nothing, `location_raw` came back
  // empty, geo said `ambiguous` rather than `out_of_box`, and the role scored 71 against an apply
  // bar of 66. The commute box is a HARD GATE applied before scoring (CLAUDE.md §3 item 1), and a
  // parser that only recognises US locations does not fail safe: it fails silent, and an Australian
  // role lands at the top of her list wearing an apply-now badge.
  //
  // Reusing geo's own vocabulary is what makes this honest rather than a second guess. If geo
  // knows the word, geo gets to rule on it; nothing here decides what is in or out.
  // Rule 2 is a FALLBACK for a segment rule 1 could not parse, never an addition to it. Running it
  // as an addition made a US posting yield both "Mountain View, CA" and the whole metadata line,
  // and made a two-site posting yield its two cities plus the sentence containing them. A segment
  // rule 1 already understood is left alone.
  const KNOWN = [...GEO.IN_BOX, ...GEO.OUT_OF_BOX];
  for (const raw of head.split(/[\n•|]+/)) {
    const seg = raw.trim();
    if (!seg || seg.length > 140) continue;
    const segLower = seg.toLowerCase();
    const namedPlaces = KNOWN.filter(place => segLower.includes(place));
    if (!namedPlaces.length) continue;
    // Skip only if every place THIS segment names is already captured by rule 1. A segment
    // naming two places, one rule 1 already parsed and one it could not ("Denver, CO or our
    // Silicon Valley office"), must still surface the second: checking whether the segment
    // "includes" any already-found string, rather than whether it names anything NEW, silently
    // dropped Silicon Valley here because the line also contained Denver, CO.
    if (namedPlaces.every(place => out.some(found => found.toLowerCase().includes(place)))) continue;
    add(stripIconLigatures(seg));
  }
  return out;
}

/**
 * Material Symbols render as lowercase ligature words sitting in the text, so a metadata line
 * arrives as "corporate_fare Google place Sydney NSW, Australia". The location is whatever follows
 * the LAST of them, which is a general property of icon-prefixed metadata rather than a Google
 * special case, and it is the difference between storing "Sydney NSW, Australia" and storing the
 * whole line with the employer name glued to the front.
 */
const ICON_LIGATURE = /\b(?:[a-z]+_[a-z_]+|place|schedule|work|domain)\b/g;

export function stripIconLigatures(seg) {
  let last = -1, m;
  ICON_LIGATURE.lastIndex = 0;
  while ((m = ICON_LIGATURE.exec(seg)) !== null) last = m.index + m[0].length;
  return (last >= 0 ? seg.slice(last) : seg).trim();
}

function cleanPageTitle(t) {
  if (!t) return null;
  const s = htmlToText(t).split(/\s+[|–]\s+/)[0].trim();
  return s || null;
}

/**
 * Why a page yielded nothing, in the terms that decide the next move.
 *
 * Lifted from the diagnostic `jsonld-feed.mjs` already models, for the same reason it exists
 * there: "no JobPosting found" is indistinguishable between a client-rendered page, an
 * extractor that needs widening, and markup we do not read, and those want completely
 * different fixes. Here it also decides what we tell HER: a client-rendered page means read it in a
 * real browser (`--render`), a parse failure means fix the code.
 */
export function diagnoseHtml(html) {
  const body = String(html ?? '');
  // Counted through the same decoding the extractor uses, or a page whose type attribute is
  // entity-encoded is reported as having no structured data while carrying a complete posting.
  const ldBlocks = jsonLdBlocks(body).length;
  const mentions = /JobPosting/.test(body);
  if (!body.trim()) return 'the response body was empty';
  if (ldBlocks === 0 && !mentions) {
    return `no ld+json anywhere in ${body.length} bytes, so the page almost certainly renders client-side. `
      + 'Read it in a real browser instead: re-run with `--force --render` on a runner (or here once the page\'s script hosts are allowed).';
  }
  if (ldBlocks > 0) return `${ldBlocks} ld+json block(s) present but none parsed as a JobPosting, so the extractor needs widening`;
  // Name the shape, not the absence. See lib/microdata.mjs.
  const line = describeShapeLine(describeJobPostingShape(body));
  return `no ld+json script, but the page carries ${line || 'the word JobPosting in a shape this reader does not recognise'}`;
}

/* ────────────────────────────────────────────────── normalisation */

/**
 * A description long enough to be the real requisition rather than a teaser field.
 *
 * Some ATS responses carry a one-paragraph summary in the field we read, with the actual
 * posting only on the page. 400 characters is comfortably longer than any teaser in the
 * committed corpus and comfortably shorter than any real job description in it.
 */
const USEFUL_DESCRIPTION = 400;

/**
 * Merge the rungs that answered into one Posting, first non-empty value wins per field.
 *
 * Order matters and is the caller's: an ATS response is better fielded than JSON-LD, and
 * JSON-LD is better than a page read. But an ATS response that omits the location while the
 * page's JSON-LD names it should still produce a located job, which is why this merges rather
 * than picking one winner.
 *
 * ## The description is chosen by RUNG, not by length, and that distinction is load-bearing
 *
 * The first version of this took the longest description on the theory that more text is more
 * signal. It is not. The lowest rung reads the whole page, so its "description" carries the
 * navigation, the cookie banner, the benefits boilerplate and the footer, and on any real
 * careers page that is longer than the clean structured description sitting right above it.
 * Longest-wins therefore reliably picks the WORST of the available reads, and it does it
 * silently: the record looks full, the score matches keywords in the site chrome, and jd.mjs
 * hunts for qualification headings in a page menu.
 *
 * So: take the best rung whose description is actually a description. Only if none of them
 * clears that bar does length decide, because at that point every candidate is a fragment and
 * the longest fragment is genuinely the most useful one.
 */
export function mergePostings(list) {
  const out = {
    title: null, identifier: null, description: null, datePosted: null, validThrough: null,
    employmentType: null, company: null, locations: [], compensation: null, department: null,
    url: null,
  };
  const present = list.filter(Boolean);
  for (const p of present) {
    for (const [k, v] of Object.entries(p)) {
      if (v == null || v === '' || k === 'description') continue;
      if (k === 'locations') {
        for (const loc of v) if (loc && !out.locations.includes(loc)) out.locations.push(loc);
        continue;
      }
      if (out[k] == null) out[k] = v;
    }
  }

  const descriptions = present.map(p => p.description).filter(d => d && String(d).trim());
  out.description =
    descriptions.find(d => String(d).length >= USEFUL_DESCRIPTION)
    ?? descriptions.sort((a, b) => String(b).length - String(a).length)[0]
    ?? null;

  return out;
}

/**
 * The normalised Job shape, identical to what `feeds.mjs` emits.
 *
 * Written out here rather than imported because `feeds.mjs` keeps its `job()` private and its
 * version stamps `source` from the registry entry's ATS, which would be a lie for a record that
 * came from a link. The test suite asserts this key set against a real `data/jobs.json` entry so
 * the two cannot drift apart unnoticed.
 */
export function toJob(posting, { companyId, companyName, atsId, applyUrl, sourceUrl, ats, tier = null }) {
  return {
    source: 'ingest',
    ingest_ats: ats ?? null,
    company: companyName,
    company_id: companyId,
    // Threaded from the resolved registry entry rather than hardcoded null. The SCORE was always
    // right, because scoreJob reads the registry entry directly, but the job record itself said
    // `tier: null` for a resolved tier-1 employer. Corpus rows carry the real tier and several
    // readers key off it, so a link-sourced Google role looked untiered beside an identical role
    // the scout found.
    tier,
    ats_id: String(atsId),
    title: (posting.title || '').trim(),
    location_raw: posting.locations ?? [],
    department: posting.department ?? null,
    employment_type: posting.employmentType ?? null,
    posted_at: safeIso(posting.datePosted),
    apply_url: applyUrl,
    description: posting.description ?? '',
    compensation: posting.compensation ?? null,
    source_url: sourceUrl,
  };
}

export function safeIso(v) {
  if (v == null || v === '') return null;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** `Some Company, Inc.` becomes `some-company`, stable enough to key on. */
export function companyIdFrom(name, fallbackHost) {
  const base = String(name || '').trim()
    || String(fallbackHost || '').replace(/^www\./, '').split('.')[0];
  return base.toLowerCase()
    .replace(/\b(inc|llc|ltd|corp|corporation|co|gmbh|s\.?a\.?)\b\.?/g, ' ')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'unknown';
}

/**
 * Does the employer named on the posting own the marketplace host we read it from?
 *
 * CLAUDE.md rule 7 says reading an employer's own requisitions from that employer's own
 * endpoint is always allowed, "including when the employer is LinkedIn". So a LinkedIn
 * requisition on linkedin.com is not a mirror, and labelling it as one would be a false warning
 * on the exact case the rule was rewritten to permit.
 */
export function employerOwnsHost(cls, companyName) {
  if (!cls.marketplace_owner || !companyName) return false;
  return companyIdFrom(companyName).startsWith(cls.marketplace_owner);
}

/* ───────────────────────────────────────────────────── which requisition is this link? */

/**
 * The ids a URL carries, and which one is the requisition's own.
 *
 * Written for the link resolver (docs: `<client folder>/70-link-resolver-plan.md`). The first matcher
 * demanded the identical host and read the id off the row KEY, so it missed 20 percent of the
 * normal job list when given a row's own link (Google's `careers.google.com` vs `www.google.com`,
 * Meta's whole-URL keys, Intuit and ServiceNow rows whose key id is not in the URL at all).
 *
 * Ids are read from the URL on BOTH sides with this one function, so a row's own link always
 * carries the row's own ids. Tracking parameters are stripped first. Nothing here looks at the host.
 *
 * Token kinds, strongest first: a UUID (Lever, Ashby), a long digit run (Greenhouse, Google, Meta,
 * TikTok, Apple), a whole alphanumeric segment with letters and digits (Jobvite `oCa6zfwb`,
 * Workable), a prefixed id (Workday `R2025380`, `JR-017655` read as `jr017655` and `017655`),
 * a medium digit run, and last a bare short numeric path segment (BambooHR `/careers/551`).
 */
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

function tokenRank(t) {
  if (t.length === 36 && UUID_RE.test(t)) { UUID_RE.lastIndex = 0; return 100; }
  UUID_RE.lastIndex = 0;
  if (/^\d+$/.test(t)) return t.length >= 8 ? 80 + t.length : t.length >= 5 ? 50 + t.length : 20 + t.length;
  if (/^[a-z]{1,5}\d{3,}$/.test(t)) return 60 + t.length;
  // Any other mixed alphanumeric token: a whole path segment such as a Workday SITE name (`A10CareerSite`, `f5jobs`) or a
  // `720381WD` style id. Weakest on purpose: before 2026-10-30 this ranked above a real `R-101393` and collapsed every
  // requisition of an employer into one. Jobvite and Workable ids are ranked explicitly by `STRONG` in idTokensFromUrl.
  return 30;
}

function addSegmentTokens(seg, out) {
  const s = String(seg ?? '').toLowerCase();
  if (!s) return;
  if (/^\d{2,}$/.test(s)) out.push(s);                                 // a bare numeric path segment of any length
  else if (/^[a-z0-9]{6,}$/.test(s) && /\d/.test(s) && /[a-z]/.test(s)) out.push(s);   // Jobvite, Workable
  const pieces = s.split(/[^a-z0-9]+/).filter(Boolean);
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    if (/^\d{5,}$/.test(p)) out.push(p);
    else if (/^[a-z]{1,5}\d{3,}$/.test(p)) out.push(p);
    else if (/^(?=[a-z0-9]*\d{4})[a-z0-9]{6,}$/.test(p)) out.push(p);       // `720381WD`: digits with a letter suffix
    // `R-101393`, `JR-017655`, `REQ-984`: a short letter prefix, a hyphen, then digits.
    if (/^[a-z]{1,5}$/.test(p) && /^\d{3,}$/.test(pieces[i + 1] ?? '')) out.push(p + pieces[i + 1]);
  }
  // A Workday requisition id with a separator INSIDE it: `R2026-3081`, `R1126_0205765`. Split on the separator the leading
  // piece (`r2026`, `r1126`) is shared by every requisition of that year or site, so sibling requisitions collapsed into one
  // hit (DLA Piper 3080 and 3081, Greystar, 2026-11-12). The joined form is the whole id and outranks its parts.
  for (const m of s.matchAll(/(?<![a-z0-9])([a-z]{1,3}\d{2,})[-_](\d{3,})(?![a-z0-9])/g)) out.push(m[1] + m[2]);
}

/** @returns {{primary: string|null, all: string[]}} lower-cased id tokens of a URL or path. */
export function idTokensFromUrl(raw) {
  let path = '', query = [];
  try {
    const u = new URL(String(raw));
    stripNoiseParams(u);
    try { path = decodeURIComponent(u.pathname); } catch { path = u.pathname; }
    query = [...u.searchParams.values()];
  } catch {
    // An ats_handle or a stored path: a path-like string with no origin.
    path = String(raw ?? '').split(/[?#]/)[0];
  }
  const out = [];
  const whole = `${path} ${query.join(' ')}`.toLowerCase();
  for (const m of whole.matchAll(UUID_RE)) out.push(m[0]);
  // Jobvite ids are 8 letters and digits with no rule that a digit appears (`oYKBAfwD`): `/job/<id>` on its host.
  const strong = new Set();
  if (/jobvite\.com/i.test(String(raw))) { const m = path.match(/\/job\/([A-Za-z0-9]{6,})\/?$/); if (m) { out.push(m[1].toLowerCase()); strong.add(m[1].toLowerCase()); } }
  // Workable: apply.workable.com/<account>/j/<ID>
  if (/workable\.com/i.test(String(raw))) { const m = path.match(/\/j\/([A-Za-z0-9]{6,})/); if (m) { out.push(m[1].toLowerCase()); strong.add(m[1].toLowerCase()); } }
  // Gem: jobs.gem.com/<board>/<id>. The id is a url-safe base64 string that carries `_` and `-` INSIDE it (`am9icG9zdDo_yftVvWwYZhNh248jlt0e`), so splitting on
  // non-alphanumerics cut it into pieces no stored row matches (three nclusion and voltai rows did not resolve from their own link, 2026-11-15).
  if (/(?:^|\.)gem\.com/i.test(String(raw))) { const m = path.match(/^\/[^/]+\/([A-Za-z0-9_-]{16,})\/?$/); if (m) { out.push(m[1].toLowerCase()); strong.add(m[1].toLowerCase()); } }
  // Oracle HCM (Oracle Recruiting Cloud): `.../sites/<SITE>/job/<requisition number>`. The site name (`CX_1001`) looks like an id (letters then digits)
  // and outranked the job number, so every row of an employer on one site shared one primary id and two stored onsemi rows resolved as one link (2026-11-07).
  if (/oraclecloud\.com/i.test(String(raw))) { const m = path.match(/\/job\/(\d{4,})(?:\/|$)/); if (m) { out.push(m[1]); strong.add(m[1]); } }
  // A Workday number of year and serial, digits only (`..._26-2302`): both halves are too short to look like an id, so the link named no job (exos, 2026-12-27).
  if (/\.myworkday(?:jobs|site)\.com/i.test(String(raw))) { const m = path.match(/_(\d{2})-(\d{3,5})(?:-\d{1,2})?\/?$/); if (m) { out.push(m[1] + m[2]); strong.add(m[1] + m[2]); } }
  for (const seg of [...path.split('/'), ...query]) addSegmentTokens(seg, out);
  const all = [...new Set(out)];
  let primary = null, best = -1;
  all.forEach((t) => { const r = strong.has(t) ? 75 : tokenRank(t); if (r >= best) { best = r; primary = t; } });   // ties: the later token is the more specific
  return { primary, all };
}

/**
 * Whose posting is this URL: `{family, tenant}` on a shared ATS host (one board token per employer),
 * `{family: 'domain', tenant: <registrable domain>}` on an employer's own host.
 */
export function employerKeyFromUrl(raw) {
  const cls = classifyUrl(raw);
  if (!cls.ok) return null;
  if (cls.ats) {
    let tenant = cls.employer_hint ?? null;
    if (!tenant && cls.ats === 'workday') tenant = cls.host.split('.')[0];
    if (!tenant && cls.ats === 'lever') tenant = cls.path.split('/').filter(Boolean)[0] ?? null;
    if (!tenant && cls.ats === 'eightfold') tenant = cls.host.split('.')[0];
    if (!tenant && cls.ats === 'smartrecruiters') tenant = cls.path.split('/').filter(Boolean)[0] ?? null;
    if (!tenant && cls.ats === 'icims') tenant = cls.host.split('.')[0].replace(/^(?:uscareers|careers)-/, '');
    if (tenant) return { family: cls.ats, tenant: String(tenant).toLowerCase(), host: cls.host };
  }
  // Hosts that are shared platforms but are not in detectAts: the board token is the first label or path segment.
  const dom = baseDomain(cls.host);
  // Workday's second domain: `wd1.myworkdaysite.com/<tenant>/job/...`. The tenant is the first PATH segment (the first label is the data centre).
  if (dom === 'myworkdaysite.com') {
    const t = cls.path.split('/').filter(Boolean)[0];
    if (t) return { family: dom, tenant: t.toLowerCase(), host: cls.host };
  }
  if (/^(?:bamboohr\.com|jobvite\.com|workable\.com|recruitee\.com|teamtailor\.com|breezy\.hr|myworkdayjobs\.com|oraclecloud\.com|careerpuck\.com|dayforcehcm\.com|ultipro\.com|paylocity\.com|jobs\.net|taleo\.net)$/.test(dom)) {
    const first = cls.path.split('/').filter(Boolean)[0] ?? null;
    const sub = cls.host.split('.')[0];
    const tenant = dom === 'jobvite.com' || dom === 'careerpuck.com' ? first : (sub !== 'www' && sub !== 'jobs' && sub !== 'apply' ? sub : first);
    if (tenant) return { family: dom, tenant: String(tenant).toLowerCase(), host: cls.host };
  }
  return { family: 'domain', tenant: dom, host: cls.host };
}

const squash = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * Do this link and this stored row belong to the same employer? Any one of: the same board token on
 * the same ATS family (Greenhouse `boards` and `job-boards` are one family), the same registrable
 * domain on an employer's own host, the registry resolving the link to the row's `company_id`, or the
 * link's board token being the row's `company_id`.
 */
export function sameEmployer(linkKey, row, { linkCompanyId = null } = {}) {
  if (!linkKey) return false;
  const rowKey = employerKeyFromUrl(row.apply_url);
  if (rowKey && rowKey.family === linkKey.family && rowKey.tenant === linkKey.tenant) return true;
  if (linkCompanyId && row.company_id && linkCompanyId === row.company_id) return true;
  if (linkKey.family !== 'domain' && row.company_id && squash(linkKey.tenant) === squash(row.company_id)) return true;
  if (linkKey.family === 'domain' && row.company_id && squash(linkKey.tenant.split('.')[0]) === squash(row.company_id)) return true;
  return false;
}

const rowIds = new WeakMap();
/** The id tokens of a stored row: from its apply_url, plus its ats_handle (a path-shaped id carrier). */
export function rowIdTokens(row) {
  if (rowIds.has(row)) return rowIds.get(row);
  const a = idTokensFromUrl(row.apply_url);
  const all = new Set(a.all);
  if (row.ats_handle) for (const t of idTokensFromUrl(row.ats_handle).all) all.add(t);
  let primary = a.primary;
  if (!primary && row.ats_handle) primary = idTokensFromUrl(row.ats_handle).primary;
  const v = { primary, all };
  rowIds.set(row, v);
  return v;
}

const tokenIndexes = new WeakMap();
function tokenIndex(rows) {
  let idx = tokenIndexes.get(rows);
  if (idx) return idx;
  idx = new Map();
  for (const r of rows) for (const t of rowIdTokens(r).all) {
    const l = idx.get(t); if (l) l.push(r); else idx.set(t, [r]);
  }
  tokenIndexes.set(rows, idx);
  return idx;
}

/**
 * Which stored requisition does this link name?
 *
 * `status`: `hit` (one requisition, possibly stored on several rows), `ambiguous` (more than one
 * DIFFERENT requisition fits: different employer or different id, `candidates` lists one row of
 * each), or `none`. The same requisition on several rows (one employer's requisition can sit under two keys)
 * is ONE hit; `rows` lists them all and the caller picks.
 *
 * Exact tier: the row's own primary id is the link's primary id. Only when no row matches there does
 * the weaker tier run: the link's primary id is any id the row carries, or the row's primary id is any
 * id in the link. Both tiers require the employer to agree.
 */
/** A token carried by more rows than this is a site or tenant number and cannot identify a requisition in the weaker tier. */
const WEAK_MAX_SHARED = 5;
const isWeakEvidence = (tok, idx) => tokenRank(tok) >= 80 && (idx.get(tok)?.length ?? 0) <= WEAK_MAX_SHARED;

/** A job link without what a share or a click adds to it; null when it has no path of its own to compare. */
function plainAddress(u) {
  try {
    const x = new URL(String(u)); x.hash = '';
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|gh_src$|src$|source$|ref$|spread$)/i.test(k)) x.searchParams.delete(k);
    const path = x.pathname.replace(/\/+$/, '').replace(/^\/[a-z]{2}-[A-Z]{2}(?=\/)/, '').replace(/\/apply$/, '');
    return path.length > 1 ? `${x.host.toLowerCase()}${path}${x.search}` : null;
  } catch { return null; }
}

export function resolveLinkInRows(url, rows, { linkCompanyId = null } = {}) {
  const cls = classifyUrl(url);
  if (!cls.ok || !Array.isArray(rows)) return { status: 'none', rows: [], candidates: [], tier: null };
  const link = idTokensFromUrl(cls.url);
  const linkKey = employerKeyFromUrl(cls.url);
  // The link IS a stored row's own address: nothing is stronger. Needed where the number is too short to be told from noise (Mobility's Workday jobs end in
  // `_586`) and where two companies of one group list one number (RELX and LexisNexis Risk Solutions, R119974).
  const own = plainAddress(cls.url);
  const same = own ? rows.filter(r => plainAddress(r.apply_url) === own) : [];
  if (same.length && new Set(same.map(r => r.company_id)).size === 1) return { status: 'hit', rows: same, candidates: [], tier: 'address' };
  const idx = tokenIndex(rows);
  const seen = new Set();
  const exact = [], weak = [];
  for (const t of link.all) {
    for (const r of idx.get(t) ?? []) {
      if (seen.has(r)) continue;
      seen.add(r);
      if (!sameEmployer(linkKey, r, { linkCompanyId })) continue;
      const ids = rowIdTokens(r);
      if (ids.primary && ids.primary === link.primary) exact.push(r);
      // Weaker tier: only a token that few rows carry can identify a requisition. A tenant or site number shared by a whole
      // employer (Intuit 27595, NetApp 27600) would otherwise turn a link with an unstored id into dozens of "candidates".
      // And only a token that looks like an identifier at all (a UUID or a digit run of 8 or more): a 5-digit tenant number
      // shared by two stored rows of a small employer is not one, and would turn a link with an unstored id into a wrong hit.
      else if (((link.primary && ids.all.has(link.primary) && isWeakEvidence(link.primary, idx))
        || (ids.primary && link.all.includes(ids.primary) && isWeakEvidence(ids.primary, idx)))) weak.push(r);
    }
  }
  const pool = exact.length ? exact : weak;
  if (!pool.length) return { status: 'none', rows: [], candidates: [], tier: null };
  const groups = new Map();
  for (const r of pool) {
    const g = `${r.company_id}|${rowIdTokens(r).primary}`;
    (groups.get(g) ?? groups.set(g, []).get(g)).push(r);
  }
  const tier = exact.length ? 'exact' : 'secondary_id';
  if (groups.size === 1) return { status: 'hit', rows: [...groups.values()][0], candidates: [], tier };
  return { status: 'ambiguous', rows: [], candidates: [...groups.values()].map(g => g[0]), tier };
}

/**
 * Is the requisition behind this link ALREADY in this job list? (2026-10-08, her rule that a link
 * alone must get the full treatment; rewritten 2026-10-30 by the link resolver.)
 *
 * Kept as the one-row convenience form for `hark-capture-prompt.mjs` and the older tests: the first row
 * of the single requisition the link names, or null (including when the link is ambiguous, which this
 * form cannot express: use `resolveLinkInRows` to see the candidates).
 */
export function corpusMatch(url, jobs) {
  const r = resolveLinkInRows(url, jobs);
  return r.status === 'hit' ? r.rows[0] : null;
}

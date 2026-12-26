/**
 * rendered-feed.mjs: read an employer's board when the list is DRAWN BY SCRIPT, from what a real browser shows after the page's own scripts ran.
 *
 * ## What "rendered" means here, in plain words
 *
 * Most boards give the same document to a plain request and to a browser, and the daily search reads them with a plain request. A few boards
 * (HiBob, Comeet, Avature, and some employers' own career pages) send an almost empty page and draw the job list afterwards with JavaScript. A plain
 * request sees none of it. This reader opens the board's list page in headless Chromium, waits for it to draw, and then reads the list in one of two
 * ways, whichever the descriptor names:
 *
 *   links  the rendered page holds an <a> for every posting; the posting id comes from the address and the title (and sometimes the place) from the
 *          words on the link or the block around it;
 *   xhr    the page asked its own server for the list as JSON; the browser saw that response, and the descriptor maps its fields exactly as an httpjson
 *          descriptor does (same resolver, same location and date helpers).
 *
 * The description of each kept posting is then read from the posting's OWN page with the ordinary plain request (JSON-LD JobPosting first), because a
 * posting page is almost always server-rendered even when the list is not.
 *
 * `plain: true` in the descriptor is the same reading with NO browser: the list page is fetched with the ordinary request and its links are read from the
 * document as sent. It exists because measuring (board-sweep observation 2026-10-28) showed several "script drawn" employers (Snap, SuccessFactors Career
 * Site Builder search pages, Avature) send their postings in the document itself. A browser is a cost and a failure point; use it only where the plain
 * document really lacks the links.
 *
 * ## How the daily search treats it
 *
 * One browser launch per scout run, shared by every rendered row, one list page per row (plus its `pages`, if the descriptor names more). The list URL is
 * checked against robots.txt BEFORE the browser opens it, exactly as every other board is (CLAUDE.md rule 8, the sweep is where it applies in full). The
 * workflow installs Chromium only when the registry holds a rendered row (engine/needs-browser.mjs). When the browser is missing or the page draws
 * nothing, the row FAILS LOUDLY with the status, the number of requests, and the hosts that failed, instead of reading as an empty employer.
 *
 * ## Descriptor
 *
 *   { kind: 'rendered', url, pages?: [url], plain?: true, settle_ms?, scroll?,
 *     links?: { pattern, title: 'anchor'|'context', text_regex?, location_regex?, id_group? },
 *     xhr?:   { match, root, map: { ats_id, title, location, department, posted_at, apply_url, description }, apply_url_template? } }
 *
 * `pattern` is a regex source matched against the anchor's href; group 1 (or `id_group`) is the posting id. `place_line` (an index, negative from the end)
 * names the line of the link's block that is the place when it is a bare city. `text_regex` may carry named groups
 * `title` and `location` to split a link text such as "SAN JOSE Sr. Engineer".
 */
import { firstOf, resolveRoot, normaliseLocations, postedFieldsFrom, template } from './httpjson.mjs';

const CTA = /^(apply( now)?|view( job| role| details)?|learn more|read more|details|see more|more info|share|save)$/i;
const PLACE = /(,\s*[A-Z]{2}\b|\b(remote|hybrid|on-?site)\b|\b[A-Z][a-z]+(?:\s[A-Z][a-z]+)*,\s*(?:California|CA|Texas|Washington|New York|United States|USA)\b)/;

/** Absolute address of an href against the page it was found on. */
export function absolute(href, base) {
  try { return new URL(href, base).href; } catch { return null; }
}

const BLOCK_OPEN = /<(tr|li|article)\b/gi;

function stripToLines(fragment) {
  return String(fragment ?? '')
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"')
    .split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/**
 * Pure: the anchors of an HTML document as { href, text, context } with the same meaning the browser collector gives them. `context` is the lines of the
 * nearest enclosing table row, list item or article (so the place beside a title is found), or of a window around the link when there is none.
 */
export function extractAnchors(html, limit = 4000) {
  const text = String(html ?? '').replace(/<(script|style)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/gi, ' ');
  const out = [];
  const re = /<a\b[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(text)) && out.length < limit) {
    const href = (m[1] ?? m[2] ?? '').replace(/&amp;/g, '&').trim();
    if (!href || href.startsWith('#') || /^(javascript|mailto|tel):/i.test(href)) continue;
    const label = stripToLines(m[3]).join(' ').slice(0, 160);
    // The nearest block opener before the link, and its closer after it.
    let start = -1; let tag = null;
    BLOCK_OPEN.lastIndex = 0;
    const before = text.slice(Math.max(0, m.index - 1800), m.index);
    let b; while ((b = BLOCK_OPEN.exec(before))) { start = b.index; tag = b[1].toLowerCase(); }
    let context;
    if (start >= 0) {
      const from = Math.max(0, m.index - 1800) + start;
      const close = text.indexOf(`</${tag}`, m.index + m[0].length);
      context = stripToLines(text.slice(from, close > 0 && close - from < 2600 ? close : from + 1200)).slice(0, 8);
    } else {
      context = stripToLines(text.slice(Math.max(0, m.index - 300), m.index + m[0].length + 400)).slice(0, 8);
    }
    out.push({ href, text: label, context });
  }
  return out;
}

/** The first line of a block that is a real title (not a call to action, not a bare place). */
export function titleFromContext(lines) {
  for (const raw of lines ?? []) {
    const l = String(raw).replace(/\s+/g, ' ').trim();
    if (l.length < 4 || l.length > 140 || CTA.test(l) || PLACE.test(l) && l.length < 40 && !/\b(manager|engineer|analyst|specialist|lead|director|designer|scientist|marketing|product|program|operations|associate|coordinator|representative)\b/i.test(l)) continue;
    return l;
  }
  return null;
}

/** The first line of a block that reads as a place (never the title line itself, which can end in a place: "Territory Manager - Des Moines, IA"). */
export function placeFromContext(lines, title = null) {
  for (const raw of lines ?? []) {
    const l = String(raw).replace(/\s+/g, ' ').trim();
    if (title && l === title) continue;
    if (l.length >= 3 && l.length <= 80 && PLACE.test(l)) return l;
  }
  return null;
}

/**
 * Pure: postings from the anchors a rendered page holds. `anchors` are { href, text, context: [lines of the nearest block] }.
 * One posting per id; an anchor with no title is dropped and counted.
 */
export function postingsFromAnchors(anchors, spec, baseUrl) {
  const re = new RegExp(spec.pattern);
  const textRe = spec.text_regex ? new RegExp(spec.text_regex) : null;
  const byId = new Map();
  let untitled = 0;
  for (const a of anchors ?? []) {
    const m = re.exec(a.href ?? '');
    if (!m) continue;
    const id = m[spec.id_group ?? 1] ?? m[0];
    if (byId.has(id)) continue;
    let title = null; let place = null;
    const text = String(a.text ?? '').replace(/\s+/g, ' ').trim();
    if (textRe) { const g = textRe.exec(text)?.groups; if (g) { title = g.title?.trim() ?? null; place = g.location?.trim() ?? null; } }
    if (!title && spec.title !== 'context' && text && !CTA.test(text)) title = text;
    if (!title) title = titleFromContext(a.context);
    if (!title) { untitled++; continue; }
    // `place_line` names the context line that holds the place when it is a bare city a pattern cannot recognise (Snap: the last line of the card).
    if (!place && Number.isInteger(spec.place_line)) {
      const ls = (a.context ?? []).map(x => String(x).replace(/\s+/g, ' ').trim()).filter(Boolean);
      const l = ls[spec.place_line < 0 ? ls.length + spec.place_line : spec.place_line];
      if (l && l !== title && l.length <= 80) place = l;
    }
    if (!place) place = placeFromContext(a.context, title);
    byId.set(id, { ats_id: id, title, location_raw: place ? [place] : [], apply_url: absolute(a.href, baseUrl) });
  }
  return { postings: [...byId.values()], untitled };
}

/**
 * Pure: postings from the JSON responses a rendered page received. The first response whose address matches `spec.match` and whose body holds rows at
 * `spec.root` wins. The map is the httpjson map.
 */
export function postingsFromResponses(responses, spec, baseUrl, nowMs = Date.now()) {
  const re = new RegExp(spec.match);
  for (const r of responses ?? []) {
    if (!re.test(r.url ?? '') || !r.body) continue;
    let data; try { data = JSON.parse(r.body); } catch { continue; }
    const root = spec.root ? resolveRoot(data, spec.root) : data;
    const rows = Array.isArray(root) ? root : null;
    if (!rows?.length) continue;
    const map = spec.map ?? {};
    const out = [];
    for (const row of rows) {
      const id = firstOf(row, map.ats_id);
      const title = firstOf(row, map.title);
      if (id == null || !title) continue;
      const apply = firstOf(row, map.apply_url) ?? (spec.apply_url_template ? template(spec.apply_url_template, { ats_id: id, ...row }) : null);
      out.push({
        ats_id: String(id), title: String(title),
        location_raw: normaliseLocations(firstOf(row, map.location)),
        department: firstOf(row, map.department) ?? null,
        ...postedFieldsFrom(firstOf(row, map.posted_at), nowMs),
        apply_url: apply ? absolute(apply, baseUrl) : null,
        description: firstOf(row, map.description) ?? '',
      });
    }
    if (out.length) return { postings: out, matched: r.url };
  }
  return { postings: [], matched: null };
}

/**
 * The list of one rendered board. `deps`: { render(url, opts), checkRobots, job, htmlToText }.
 * Fails loudly: no browser, a refused page, or a page that drew no postings is an error with the numbers, never an empty employer.
 */
export async function listViaRendered(c, deps) {
  const d = c.descriptor ?? {};
  if (!d.url || (!d.links && !d.xhr)) return { ok: false, status: 0, error: 'rendered descriptor needs url and one of links or xhr', jobs: [] };
  if (d.plain && !d.links) return { ok: false, status: 0, error: 'a plain rendered descriptor reads links only (there is no browser to receive a JSON response)', jobs: [] };
  const urls = [d.url, ...(d.pages ?? [])];
  const jobs = [];
  const seen = new Set();
  const notes = [];
  for (const url of urls) {
    const gate = await deps.checkRobots(url);
    if (gate.verdict === 'disallowed') return { ok: false, status: 0, robots: gate, error: `robots.txt disallows this path: ${gate.reason}`, jobs: [] };
    let page;
    if (d.plain) {
      // No browser: the document as sent. A refusal or an empty document is reported with its status, like every other board.
      const r = await deps.fetchPage(url);
      if (!r?.text) return { ok: false, status: r?.status ?? 0, error: `plain list page ${r?.status ? `HTTP ${r.status}` : (r?.error ?? 'failed')}`, jobs: [] };
      page = { status: r.status ?? 200, final_url: r.final_url ?? url, anchors: extractAnchors(r.text), responses: [], failed_hosts: [] };
    } else {
      try { page = await deps.render(url, { settleMs: d.settle_ms, scroll: d.scroll }); }
      catch (e) { return { ok: false, status: 0, error: `rendered read failed: ${e.message}`, jobs: [], ...(e.diagnostics ? { failure_probe: e.diagnostics } : {}) }; }
    }
    let found = { postings: [] };
    if (d.xhr) { found = postingsFromResponses(page.responses, d.xhr, page.final_url ?? url); if (found.matched) notes.push(`xhr ${found.matched}`); }
    if (!found.postings.length && d.links) {
      const r = postingsFromAnchors(page.anchors, d.links, page.final_url ?? url);
      found = r; if (r.untitled) notes.push(`${r.untitled} link(s) without a title`);
    }
    if (!found.postings.length) {
      const hosts = [...new Set((page.failed_hosts ?? []))].slice(0, 6);
      return { ok: false, status: page.status ?? 0, error: `rendered page drew no postings (HTTP ${page.status ?? '?'}, ${page.responses?.length ?? 0} responses, ${page.anchors?.length ?? 0} links${hosts.length ? `, failed hosts ${hosts.join(', ')}` : ''})`, jobs: [] };
    }
    for (const p of found.postings) {
      if (seen.has(p.ats_id)) continue;
      seen.add(p.ats_id);
      jobs.push(deps.job(c, { ...p, _enrich: p.apply_url ? p.ats_id : null }));
    }
  }
  return { ok: true, jobs, truncated: false, note: notes.join('; ') || undefined };
}

/**
 * The text of the page block that holds the posting: every balanced `<main>` and `<article>`, and of those the SMALLEST that still holds
 * most (60 percent) of the longest one's text, so the menu above it and the footer below it stay out.
 *
 * Until 2026-12-25 this was one pattern from the first `<main>` or `<article>` to the first closing tag of EITHER, so a page whose main block
 * contains an article was cut at the end of the first inner one. Snap Inc. nests six: all 79 of its roles carried the site menu and the job's
 * header as their description (348 characters at most) while the posting's own block held 6,347.
 */
export function mainBlockText(html, htmlToText) {
  const src = String(html ?? '').replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, ' ');
  const open = [], blocks = [];
  for (const m of src.matchAll(/<(\/?)(main|article)\b[^>]*>/gi)) {
    const tag = m[2].toLowerCase();
    if (!m[1]) { open.push({ tag, from: m.index + m[0].length }); continue; }
    const at = open.map(o => o.tag).lastIndexOf(tag);
    if (at < 0) continue;
    blocks.push(htmlToText(src.slice(open[at].from, m.index)));
    open.length = at;
  }
  const longest = Math.max(0, ...blocks.map(b => b.length));
  return blocks.filter(b => b.length >= longest * 0.6).sort((a, b) => a.length - b.length)[0] ?? '';
}

/**
 * The description (and place) of one posting from its OWN page with the plain request: JSON-LD JobPosting first, then microdata (both through
 * `readPostingsFromPage`), then the page's prose. Returns { text, locations, body_via } or null when the page gives nothing.
 * `deps`: { fetchText, readPostingsFromPage, jobPostingBody, jobPostingLocations, htmlToText }.
 */
export async function enrichViaPostingPage(j, deps) {
  if (!j.apply_url) return null;
  const r = await deps.fetchText(j.apply_url);
  if (!r?.text) { const e = new Error(`posting page ${r?.status ? `HTTP ${r.status}` : (r?.error ?? 'failed')}`); e.status = r?.status ?? 0; throw e; }
  const html = String(r.text);
  const rp = deps.readPostingsFromPage(html, j.apply_url, {});
  const node = rp.postings?.[0] ?? null;
  const body = node ? deps.jobPostingBody(node) : null;
  if (body) return { text: body, locations: deps.jobPostingLocations(node.jobLocation) ?? [], body_via: rp.via ?? 'jsonld' };
  const prose = mainBlockText(html, deps.htmlToText);
  if (prose.length > 200) return { text: prose, locations: [], body_via: 'prose' };
  return null;
}

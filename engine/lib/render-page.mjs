/**
 * render-page.mjs: open ONE posting page in a real browser and read what is drawn.
 *
 * ## Why (the coach, 2026-10-24)
 *
 * Hark's browser saw five minimum and ten preferred qualifications, the pay, two departments, four
 * locations behind an expander and an "Apply now" button on a Meta posting. A plain fetch of the
 * same address returned a document with none of that in it, because Meta draws the posting after
 * its scripts run. Anything this pipeline reads without running the page's scripts is a summary of
 * the page, never the page. This module is the pipeline's own way of running them.
 *
 * ## What it is allowed to do (CLAUDE.md rule 8, owner ruling 2026-10-17)
 *
 * Reading ONE page a person handed us is the same category as opening it in a browser. So: one
 * address, no link followed, no other posting opened, nothing clicked except the controls that
 * only EXPAND text already on this page ("+3 locations", "Show more"). It never clicks Apply,
 * never types, never signs in. The sweep does not call this; it stays behind robots.txt.
 *
 * ## Where it can fail, and what it says when it does (gate 4: a break must be identifiable)
 *
 * The first real run of a headless browser on this repo's container returned HTTP 200 and ZERO
 * characters of text: the container's network policy denied the page's script host
 * (`static.xx.fbcdn.net`), so the posting was never drawn. A bare "no content" would have read as
 * "this employer cannot be rendered". So every request that fails, and the host it failed on, is
 * counted and reported, and an empty page throws a `RenderError` that names them.
 *
 * ## Where the browser comes from
 *
 * `playwright` is not a dependency of this repo (the engine has none). It is resolved at call time
 * from the normal module path, `NODE_PATH`, or the common global install locations; the runner
 * workflow installs it. If it is absent the error says exactly how to get it.
 */

import { createRequire } from 'node:module';
import { join } from 'node:path';
import { CAPTURE_SCHEMA, sectionsFromBlocks, payFromSections, closedNoticeIn } from './page-capture.mjs';

export class RenderError extends Error {
  constructor(message, diagnostics = {}) {
    super(message);
    this.name = 'RenderError';
    this.diagnostics = diagnostics;
  }
}

/** Find Playwright without making it a dependency. Returns the module or throws a RenderError. */
export function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const extra = (process.env.NODE_PATH ?? '').split(':').filter(Boolean)
    .concat(['/usr/local/lib/node_modules_global', '/usr/local/lib/node_modules', '/usr/lib/node_modules']);
  const tried = [];
  for (const attempt of [() => req('playwright'), () => req('playwright-core'), ...extra.map(p => () => req(join(p, 'playwright')))]) {
    try { return attempt(); } catch (e) { tried.push(String(e.message).split('\n')[0]); }
  }
  throw new RenderError(
    'Playwright is not installed here, so the page cannot be rendered. Install it with '
    + '`npm i --no-save playwright && npx playwright install --with-deps chromium` (the ingest '
    + 'workflow does this on a runner), or use a Hark capture instead.',
    { tried: tried.slice(0, 3) });
}

// Text-expanders only. NOT "view all" / "see all": those are routinely links to the whole board.
const EXPANDER = /^\s*(?:\+\s*\d+\s*(?:more|locations?|departments?|teams?)\b|(?:show|see|view|read)\s+more\b|more\s+locations?\b)/i;

/** Runs INSIDE the page. Returns ordered blocks plus the page's button texts. */
function collectInPage() {
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'PATH', 'IFRAME', 'TEMPLATE', 'HEAD']);
  const blocks = [];
  const controls = [];
  const seenControl = new Set();
  const visible = el => {
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && el.getAttribute('aria-hidden') !== 'true';
  };
  const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
  const visit = el => {
    if (el.nodeType === 3) { const t = clean(el.nodeValue); if (t) blocks.push({ type: 'text', text: t }); return; }
    if (el.nodeType !== 1 || SKIP.has(el.tagName.toUpperCase()) || !visible(el)) return;
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role');
    if (/^h[1-6]$/.test(tag) || role === 'heading') { const t = clean(el.innerText); if (t) blocks.push({ type: 'heading', text: t, level: /^h[1-6]$/.test(tag) ? Number(tag[1]) : 2 }); return; }
    if (tag === 'li') { const t = clean(el.innerText); if (t) blocks.push({ type: 'item', text: t }); return; }
    if (tag === 'button' || role === 'button' || (tag === 'a' && el.getAttribute('role') === 'button')) {
      const t = clean(el.innerText || el.getAttribute('aria-label'));
      if (t && t.length <= 60 && !seenControl.has(t)) { seenControl.add(t); controls.push(t); }
      return;
    }
    if (!el.children.length) { const t = clean(el.innerText || el.textContent); if (t) blocks.push({ type: 'text', text: t }); return; }
    for (const c of el.childNodes) visit(c);
  };
  visit(document.body);
  const ld = [...document.querySelectorAll('script[type="application/ld+json"]')].map(s => s.textContent.trim());
  const h1 = document.querySelector('h1');
  const lastBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 6;
  return {
    blocks, controls, ld,
    title: document.title, h1: h1 ? clean(h1.innerText) : null,
    bodyText: document.body ? document.body.innerText : '',
    atBottom: lastBottom,
    hasFooter: Boolean(document.querySelector('footer, [role="contentinfo"]')),
  };
}

/**
 * City-and-state facts in the header lines ("Los Angeles, CA", "Menlo Park, CA · New York, NY").
 * Departments are NOT guessed from the header: a short line is as likely to be a team name, a job
 * type or a date, and a wrong department is worse than an empty one. The raw lines are kept.
 */
export function locationsFromHeaderLines(lines) {
  const out = [];
  for (const line of lines ?? []) {
    for (const seg of String(line).split(/\s*[·•;|]\s*|\s+\u00b7\s+|Â·/)) {
      const t = seg.trim();
      if (/^[A-Z][A-Za-z.'\- ]{1,40},\s*[A-Z]{2}(?:,\s*[A-Z]{2,})?$/.test(t) && !out.includes(t)) out.push(t);
    }
  }
  return out;
}

/**
 * Render one posting page.
 *
 * @param {string} url
 * @param {object} [o]
 * @param {number} [o.timeoutMs=45000]
 * @param {object} [o.playwright]  injected module (tests)
 * @param {string} [o.userAgent]   defaults to the browser's own string with the YouWork name appended (no browser identity)
 * @returns {Promise<object>} a capture (`source: 'rendered'`)
 */
export async function renderPage(url, { timeoutMs = 45_000, playwright = null, userAgent = null, minBodyChars = 200 } = {}) {
  const pw = playwright ?? loadPlaywright();
  const browser = await pw.chromium.launch();
  const diag = { failed_requests: 0, blocked_hosts: {}, http_errors: {}, expanders_clicked: 0, scrolls: 0, body_chars: 0, blocks: 0 };
  try {
    // A real browser that names itself (owners' rule, no browser identity): the same string capture.mjs and render-board.mjs use.
    const named = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36 YouWork-JobScout/1.0 (personal-job-search)';
    const ctx = await browser.newContext({ userAgent: userAgent ?? named });
    const page = await ctx.newPage();
    const host = u => { try { return new URL(u).host; } catch { return 'unknown'; } };
    page.on('requestfailed', r => {
      diag.failed_requests++;
      const h = host(r.url());
      const why = r.failure()?.errorText ?? 'failed';
      diag.blocked_hosts[h] ??= { count: 0, reason: why };
      diag.blocked_hosts[h].count++;
    });
    page.on('response', r => {
      if (r.status() >= 400) { const k = `${host(r.url())} ${r.status()}`; diag.http_errors[k] = (diag.http_errors[k] ?? 0) + 1; }
    });

    // One address only: any main-frame navigation after the first load is recorded and checked.
    const navigations = [];
    page.on('framenavigated', f => { if (f === page.mainFrame()) navigations.push(f.url()); });
    let nav = null;
    try { nav = await page.goto(url, { waitUntil: 'networkidle', timeout: timeoutMs }); }
    catch (e) {
      // A page that never goes network-idle (analytics beacons) is still a page: read what is drawn.
      diag.navigation = String(e.message).split('\n')[0];
      nav = null;
    }
    diag.http_status = nav ? nav.status() : null;
    const finalUrl = page.url();
    const here = u => { try { const x = new URL(u); return `${x.origin}${x.pathname}`; } catch { return u; } };

    // Scroll to the bottom in steps so lazy sections draw, twice (the page can grow).
    for (let pass = 0; pass < 2; pass++) {
      let last = -1;
      for (let i = 0; i < 30; i++) {
        const h = await page.evaluate(() => { window.scrollBy(0, Math.max(400, window.innerHeight * 0.8)); return document.documentElement.scrollHeight; });
        diag.scrolls++;
        await page.waitForTimeout(120);
        const atEnd = await page.evaluate(() => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4);
        if (atEnd && h === last) break;
        last = h;
      }
      // Expand ONLY text-expanders that belong to this page, never anything that starts an application.
      const clicked = await page.evaluate(re => {
        const rx = new RegExp(re.source, re.flags);
        let n = 0;
        for (const el of document.querySelectorAll('button, [role="button"], summary, a[role="button"], [aria-expanded="false"]')) {
          const t = (el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
          // Each control is clicked at most ONCE: a second click on a toggle would collapse what the
          // first one opened.
          // Never anything that starts an application, anything that is (or sits inside) a link, or
          // anything whose words point at the board: a click there leaves this requisition.
          if (!t || /\bapply\b/i.test(t) || n >= 12 || el.__ywClicked) continue;
          if (el.closest('a[href]') || /\b(?:jobs?|roles?|openings?|positions?|careers?|benefits)\b/i.test(t)) continue;
          if (rx.test(t) || (el.getAttribute('aria-expanded') === 'false' && t.length < 50 && !/menu|search|language|account/i.test(t))) { try { el.__ywClicked = true; el.click(); n++; } catch { /* not clickable */ } }
        }
        return n;
      }, { source: EXPANDER.source, flags: EXPANDER.flags });
      diag.expanders_clicked += clicked;
      if (clicked) await page.waitForTimeout(400);
      await page.evaluate(() => window.scrollTo(0, 0));
    }
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(150);
    if (here(page.url()) !== here(finalUrl)) {
      throw new RenderError(`a click moved the page away from the requisition: it was ${here(finalUrl)} and is now ${here(page.url())}. Nothing was read from the wrong page.`, { ...diag, navigations });
    }

    const got = await page.evaluate(collectInPage);
    diag.body_chars = got.bodyText.length;
    diag.blocks = got.blocks.length;

    if (got.bodyText.trim().length < minBodyChars) {
      const hosts = Object.entries(diag.blocked_hosts).map(([h, v]) => `${h} x${v.count} (${v.reason})`).join('; ');
      throw new RenderError(
        `the page rendered ${got.bodyText.trim().length} characters of text (HTTP ${diag.http_status ?? 'none'}); ${diag.failed_requests} requests failed`
        + (hosts ? `: ${hosts}` : '')
        + '. If those hosts are the page\'s own script or data hosts, the posting was never drawn: allow them in the environment network settings or run this on a runner.',
        diag);
    }

    // Header: the first h1 is the title; short lines before the first real heading are header facts;
    // a long paragraph before it is the introduction.
    const blocks = [];
    let seenTitle = false, pastHeader = false;
    const headerLines = [];
    for (const b of got.blocks) {
      if (!seenTitle && b.type === 'heading' && b.level === 1) { seenTitle = true; continue; }
      if (!pastHeader && b.type === 'heading') pastHeader = true;
      if (!pastHeader && b.type === 'text' && b.text.length < 120) { headerLines.push(b.text); continue; }
      blocks.push(b);
    }
    const sections = sectionsFromBlocks(blocks);
    const headerLocations = locationsFromHeaderLines(headerLines);
    // A render is accepted as THE POSTING only if it is one. A generic or error page that clears the
    // character floor (navigation plus a footer, a 404 with an h1) must never become the job's title and
    // description: metacareers.com serves the same generic page to a headless browser whatever the job's
    // real status (CLAUDE.md section 3 item 9, the Meta control test). So: an HTTP error status, no list
    // section, or a final address that no longer carries the requisition number is refused, and says which.
    const requisition = String(url).match(/\d{5,}/)?.[0] ?? null;
    const listLines = sections.filter(s => ['responsibilities', 'minimum', 'preferred', 'qualifications'].includes(s.kind)).reduce((n, s) => n + s.items.length, 0);
    const refuse = [];
    if (diag.http_status != null && diag.http_status >= 400) refuse.push(`the page answered HTTP ${diag.http_status}`);
    if (requisition && !finalUrl.includes(requisition)) refuse.push(`the final address ${here(finalUrl)} no longer carries requisition ${requisition}`);
    if (!listLines) refuse.push('no responsibilities, minimum, preferred or qualification list was found on it');
    if (refuse.length) {
      throw new RenderError(`the rendered page is not accepted as the posting: ${refuse.join('; ')} (${diag.body_chars} characters drawn, title "${got.h1 ?? got.title}")`, diag);
    }
    const closed = closedNoticeIn(got.bodyText);
    return {
      schema: CAPTURE_SCHEMA,
      source: 'rendered',
      source_path: null,
      url,
      final_url: finalUrl,
      captured_at: new Date().toISOString(),
      browser: `playwright chromium${userAgent ? ' (custom user agent)' : ''}`,
      signed_in: false,
      status: { controls: got.controls.slice(0, 12), closed_notice: closed },
      header: { title: got.h1, locations: headerLocations, departments: [], raw: { page_title: got.title, lines: headerLines } },
      sections,
      compensation: payFromSections(sections),
      ld_json: got.ld,
      completeness: {
        footer_reached: Boolean(got.atBottom && got.hasFooter),
        // Nothing was counted against a second source, so this is NOT claimed. Content inside closed
        // <details>, shadow DOM or iframes is not read and is not reported as read.
        counts_agree: null,
        notes: ['list lines were read from the drawn page and not counted against a second source; closed <details>, shadow DOM and iframes are not read', ...(got.hasFooter ? [] : ['the page has no footer element, so "reached the bottom" is judged by scroll position only'])],
      },
      differences: [],
      not_on_page: [],
      problems: [],
      diagnostics: diag,
    };
  } finally {
    await browser.close().catch(() => {});
  }
}

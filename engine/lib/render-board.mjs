/**
 * render-board.mjs: open ONE board's list page in headless Chromium, let it draw, and hand back what a person would see and what the page fetched.
 *
 * The sibling of render-page.mjs (which reads ONE posting). This reads a LIST: the links on the drawn page with the block of words around each, and the
 * JSON the page asked its own server for. It is the browser half of the `rendered` reader (lib/rendered-feed.mjs). The caller has already checked
 * robots.txt for the address (the sweep gate applies in full); this opens that one address and nothing else: no link followed, nothing clicked, nothing typed.
 *
 * One browser per process, started on first use and closed by `closeRenderer()`, because a scout run holds several rendered rows and a launch costs seconds.
 * Reads run one at a time: a board is one page, and a single Chromium on a free runner is slower, not faster, with several pages at once.
 *
 * Every failure names itself (gate 4): no Playwright, a navigation error, and the hosts of requests that failed, so an empty page reads as what it is.
 */
import { loadPlaywright, RenderError } from './render-page.mjs';

let browserPromise = null;
let chain = Promise.resolve();
const MAX_BODY = 400_000;

async function browser() {
  if (!browserPromise) {
    browserPromise = (async () => {
      const { chromium } = loadPlaywright();
      return chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    })();
  }
  return browserPromise;
}

export async function closeRenderer() {
  if (!browserPromise) return;
  const b = await browserPromise.catch(() => null);
  browserPromise = null;
  await b?.close().catch(() => {});
}

/** Runs INSIDE the page: posting-shaped anchors with the lines of the nearest block that holds exactly one such anchor. */
function collectAnchors() {
  const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
  const out = [];
  const anchors = [...document.querySelectorAll('a[href]')];
  for (const a of anchors) {
    const href = a.getAttribute('href');
    if (!href || href.startsWith('#') || href.startsWith('javascript:') || href.startsWith('mailto:')) continue;
    let block = a;
    for (let i = 0; i < 6 && block.parentElement; i++) {
      const up = block.parentElement;
      const same = [...up.querySelectorAll('a[href]')].filter(x => x.getAttribute('href') === href).length;
      const others = [...up.querySelectorAll('a[href]')].filter(x => x.getAttribute('href') !== href && /(job|position|opening|career|apply)/i.test(x.getAttribute('href'))).length;
      if (others > 0) break;
      block = up;
      if (clean(block.innerText).length > 30 && same >= 1) break;
    }
    const lines = String(block.innerText ?? '').split('\n').map(clean).filter(Boolean).slice(0, 8);
    out.push({ href, text: clean(a.innerText).slice(0, 160), context: lines });
  }
  return out;
}

async function read(url, { settleMs = 12000, scroll = 2, timeoutMs = 60000 } = {}) {
  const b = await browser();
  const context = await b.newContext({
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36 YouWork-JobScout/1.0 (personal-job-search)',
    viewport: { width: 1440, height: 1200 },
  });
  const responses = [];
  const failedHosts = [];
  try {
    const page = await context.newPage();
    page.on('requestfailed', req => { try { failedHosts.push(new URL(req.url()).host); } catch { /* ignore */ } });
    page.on('response', async res => {
      const req = res.request();
      if (!['xhr', 'fetch'].includes(req.resourceType())) return;
      const type = res.headers()['content-type'] ?? '';
      if (!/json/i.test(type)) return;
      try { responses.push({ url: req.url(), method: req.method(), status: res.status(), body: (await res.text()).slice(0, MAX_BODY) }); } catch { /* body unavailable */ }
    });
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await page.waitForTimeout(settleMs);
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
    for (let i = 0; i < scroll; i++) { await page.mouse.wheel(0, 2400); await page.waitForTimeout(1500); }
    const anchors = await page.evaluate(collectAnchors);
    return { final_url: page.url(), status: resp?.status() ?? null, responses, anchors, failed_hosts: failedHosts };
  } catch (e) {
    throw new RenderError(`${e.message}`.split('\n')[0], { url, failed_hosts: [...new Set(failedHosts)].slice(0, 8) });
  } finally {
    await context.close().catch(() => {});
  }
}

/** Serialised: one list page at a time through the one browser. */
export function renderBoard(url, opts = {}) {
  const run = chain.then(() => read(url, opts));
  chain = run.catch(() => {});
  return run;
}

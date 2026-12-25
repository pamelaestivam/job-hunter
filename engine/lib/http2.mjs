/**
 * http2.mjs, a minimal HTTP/2 GET, for hosts that refuse HTTP/1.1.
 *
 * ## Why this exists
 *
 * Node's `fetch` is undici, and undici negotiates HTTP/1.1 by default. A growing number of
 * origins behind modern CDNs answer HTTP/1.1 with a 403 while serving the same request happily
 * over h2, because a client that cannot speak h2 in 2026 is, to them, a signal in itself.
 *
 * Tesla is the case this was written for. Every path on `www.tesla.com` answers 403 to us,
 * INCLUDING `/robots.txt`, which matters: a 403 is not a Disallow. Rule 8 is about an employer
 * stating a wish in the one standard machine-readable way they have, and Tesla has not stated
 * one to us because we cannot read the file. What we have is a transport-level refusal, and
 * CLAUDE.md is explicit that a technical barrier is the thing this programme routes through.
 *
 * ## What this deliberately is NOT
 *
 * It speaks HTTP/2 correctly and sends the headers a browser sends. It does not impersonate a
 * TLS fingerprint, solve a JS challenge, rotate an IP, or pretend to be a person. If an origin
 * refuses a well-formed h2 request from an honest client, that is an answer, and the answer is
 * recorded and the employer becomes a manual link. The line this programme draws is between
 * speaking a protocol properly and defeating a defence, and this is firmly on the first side.
 *
 * One attempt, one connection, closed immediately. No pooling, because the callers here make a
 * handful of requests per run and a pooled session that outlives its use holds the process open.
 */
import { connect } from 'node:http2';
import zlib from 'node:zlib';
import { URL } from 'node:url';
import { SCOUT_UA, withoutIdentity } from './net-client.mjs';

/**
 * The headers this transport sends: who we are, plainly (owners' rule, no browser identity; until 2026-12-23 this was Chrome's
 * header set in Chrome's order, a disguise, now removed). The guard test `no-browser-identity` fails the build if it returns.
 */
const SCOUT_HEADERS = {
  'user-agent': SCOUT_UA,
  accept: 'application/json,text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': 'en-US,en;q=0.9',
  'accept-encoding': 'identity',   // we do not want to implement br/gzip here
};

/**
 * GET a URL over HTTP/2.
 *
 * Never throws: every failure mode is a returned record, because a transport experiment that
 * throws inside a probe round takes the whole round with it.
 *
 * @returns {Promise<{ok: boolean, status: number|null, text: string, bytes: number,
 *   protocol: string, error: string|null, headers: object}>}
 */
export async function fetchHttp2(url, { headers = {}, timeoutMs = 20_000, method = 'GET', body = null } = {}) {
  const u = new URL(url);
  const origin = `${u.protocol}//${u.host}`;
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };

    let client;
    try {
      client = connect(origin, { protocol: 'https:' });
    } catch (e) {
      return done({ ok: false, status: null, text: '', bytes: 0, protocol: 'h2', error: `connect failed: ${e.message}`, headers: {} });
    }

    const timer = setTimeout(() => {
      done({ ok: false, status: null, text: '', bytes: 0, protocol: 'h2', error: `timed out after ${timeoutMs}ms`, headers: {} });
      try { client.destroy(); } catch { /* already gone */ }
    }, timeoutMs);

    client.on('error', (e) => {
      clearTimeout(timer);
      done({ ok: false, status: null, text: '', bytes: 0, protocol: 'h2', error: `h2 error: ${e.message}`, headers: {} });
      try { client.destroy(); } catch { /* already gone */ }
    });

    const req = client.request({
      ':method': method,
      ':path': `${u.pathname}${u.search}`,
      ':authority': u.host,
      ':scheme': 'https',
      ...SCOUT_HEADERS,
      referer: `${origin}/`,
      ...withoutIdentity(headers),   // a caller's headers never replace who we are
    });

    let status = null;
    let responseHeaders = {};
    req.on('response', (h) => {
      status = Number(h[':status']);
      responseHeaders = { ...h };
    });

    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      clearTimeout(timer);
      let buf = Buffer.concat(chunks);
      /**
       * A server is free to ignore `accept-encoding: identity`, and several do.
       *
       * Without this, a gzip body becomes mojibake through `toString('utf8')`, JSON.parse fails,
       * and the probe records "answered 200 but the body was not JSON", a wrong diagnosis that
       * sends the next session hunting a payload-shape problem that does not exist. The point of
       * the h2 experiment is to produce EVIDENCE, and evidence that misreports its own failure is
       * worse than none.
       */
      const encoding = String(responseHeaders['content-encoding'] ?? '').toLowerCase();
      let decodeError = null;
      if (buf.length > 2 && (encoding.includes('gzip') || (buf[0] === 0x1f && buf[1] === 0x8b))) {
        try { buf = zlib.gunzipSync(buf); } catch (e) { decodeError = `gzip body did not inflate: ${e.message}`; }
      } else if (encoding.includes('deflate')) {
        try { buf = zlib.inflateSync(buf); } catch (e) { decodeError = `deflate body did not inflate: ${e.message}`; }
      } else if (encoding.includes('br')) {
        try { buf = zlib.brotliDecompressSync(buf); } catch (e) { decodeError = `brotli body did not inflate: ${e.message}`; }
      }
      done({
        ok: status != null && status >= 200 && status < 300,
        status, text: buf.toString('utf8'), bytes: buf.length,
        protocol: 'h2', error: decodeError, headers: responseHeaders,
        ...(encoding ? { content_encoding: encoding } : {}),
      });
      try { client.close(); } catch { /* already gone */ }
    });
    req.on('error', (e) => {
      clearTimeout(timer);
      done({ ok: false, status, text: '', bytes: 0, protocol: 'h2', error: `stream error: ${e.message}`, headers: responseHeaders });
      try { client.destroy(); } catch { /* already gone */ }
    });

    if (body) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

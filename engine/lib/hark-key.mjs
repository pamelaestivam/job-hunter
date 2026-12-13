/**
 * The ONE place a Hark authorization key becomes a requisition number (CLAUDE.md section 6a gate 3).
 *
 * A key is the corpus row's key, because hark-packet.mjs finds the row by exact match. Most rows are
 * `<company>:<number>` (`acme:1234567890`). A sitemap or JSON-LD employer keys on the URL
 * (`acme:https://careers.acme.example/jobs/12345?lang=en-us`), so splitting on the first colon would name its
 * packet `https.md`. The number of a URL key is the numeric path segment of that URL.
 */
export function requisitionNumber(key) {
  const rest = String(key ?? '').split(':').slice(1).join(':');
  const m = rest.match(/^https?:\/\/.*?\/(\d+)(?:[/?#]|$)/);
  return m ? m[1] : rest;
}

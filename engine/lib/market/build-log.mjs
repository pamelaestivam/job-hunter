/**
 * The document `node engine/market.mjs build` prints (corpus close, integrity, agreement). The log may hold lines before it (a refusal goes to the same stream),
 * so the document starts at the first line that is a bare opening brace. Returns null when there is none or it does not parse: never a stale value.
 */
export function parseBuildLog(text) {
  const at = String(text).search(/^\{\s*$/m);
  if (at < 0) return null;
  try { return JSON.parse(String(text).slice(at)); } catch { return null; }
}

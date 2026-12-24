/**
 * employer-name.mjs: do two spellings name the same employer? "NVIDIA Corporation" and NVIDIA do, "Meta" and "Meta Materials" do not.
 * Used to keep an employer out of a client's list, where a miss shows them their own current employer, so both sides are reduced the same way.
 */
const LEGAL = /^(?:inc|incorporated|corp|corporation|co|company|llc|llp|lp|ltd|limited|plc|gmbh|ag|sa|nv|bv|holdings|group|platforms|usa|us|international)$/;

/** The name without accents, punctuation, spacing or a legal ending: "Johnson and Johnson, Inc." and "Johnson & Johnson" are one. */
export function employerKey(name) {
  const w = String(name ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, ' and ').replace(/['\u2019.]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  if (w[0] === 'the' && w.length > 1) w.shift();
  while (w.length > 1 && LEGAL.test(w.at(-1))) w.pop();
  return w.join('');
}
export const sameEmployer = (a, b) => Boolean(employerKey(a)) && employerKey(a) === employerKey(b);

/** Names from one line a person typed. The comma in "Acme, Inc." belongs to the name. */
export const employerNames = v => (Array.isArray(v) ? v : String(v ?? '').split(/,(?!\s*(?:inc|incorporated|corp|corporation|co|company|llc|llp|lp|l\.p|ltd|limited|plc|n\.v|s\.a)\b)/i)).map(x => String(x).trim()).filter(Boolean);

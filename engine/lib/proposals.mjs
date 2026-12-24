/**
 * proposals.mjs: a proposal is not a fact. The session proposes what a top candidate would have done in each job, so that nobody starts
 * from a blank page (engine/guides/top-candidate.md). The candidate or the coach agrees, corrects it or drops it, and only then does it
 * enter the evidence bank. This is the one test that tells the two apart: text still marked as proposed, or with a blank left to fill,
 * stops the claim check, the resume build and the resume part of intake.
 *
 * Any square brackets around words are a blank ("[who]", "[number]%", "[the decision]"): a finished sentence has none. Left alone: who
 * attested an entry ("[candidate]", "[coach, 2026-10-08]", "[confirmed by ...]"), a year or a number, a link, a checkbox, and the marker
 * that names the agent of a section of a kit.
 */
const KEEP = /^(?:(?:candidate|coach|owner)\b.*|confirmed\b.*|agent: .*|[\d\s.,/-]*\d[\d\s.,/-]*)$/i;
const MARK = /\bPROPOSED\b|\bUNCONFIRMED\b|\bNOT CONFIRMED\b|\bTBD\b|\bXX+\s?%|\bX%|\$X\b|_{3,}/;
const MARK_ANY_CASE = /(?:^|\n)\s*(?:proposed|unconfirmed)\s*:|\((?:proposed|unconfirmed|not confirmed)\)/i;

function inText(t) {
  const m = t.match(MARK) ?? t.match(MARK_ANY_CASE);
  if (m) return m[0].trim();
  for (const b of t.matchAll(/\[([^[\]\n]*)\](?!\()/g)) {
    if (KEEP.test(b[1].trim())) continue;
    if (/^[ x]$/i.test(b[1]) && /(?:^|\n)\s*[-*] $/.test(t.slice(0, b.index))) continue;   // a checkbox
    return b[0];
  }
  return null;
}

/** The part of a value that shows it is still a proposal, or null. Reads every text inside lists and objects, and a run of parts as one line. */
export function openProposal(v) {
  if (typeof v === 'string') return inText(v);
  if (Array.isArray(v)) {
    for (const x of v) { const o = openProposal(x); if (o) return o; }
    const line = v.map(x => (typeof x === 'string' ? x : Array.isArray(x) && typeof x[0] === 'string' ? x[0] : '')).join('');
    return inText(line);
  }
  if (v && typeof v === 'object') {
    if (/^(?:proposed|unconfirmed)$/i.test(String(v.status ?? ''))) return `status: ${v.status}`;
    if (v.confirmed === false) return 'confirmed: false';
    for (const [k, x] of Object.entries(v)) if (!k.startsWith('$')) { const o = openProposal(x); if (o) return o; }
  }
  return null;
}

/** [{ key, found }] for every evidence entry nobody has confirmed yet. */
export const unconfirmed = bank => Object.entries(bank?.evidence_bank ?? {})
  .filter(([k]) => !k.startsWith('$') && k !== 'never_claim')
  .map(([key, v]) => ({ key, found: openProposal(v) })).filter(x => x.found);

/** The same as a claim-check problem, for any text that goes out. */
export const proposalProblems = v => {
  const found = openProposal(v);
  return found ? [{ kind: 'proposal', token: found, why: 'this is still a proposal or a blank; nobody has confirmed it. Put the confirmed words in its place, or take it out.' }] : [];
};

/**
 * benefits-text.mjs: "healthcare" in a posting is usually the health plan, not the industry.
 *
 * Found reading a finance client's list as they would, 2026-12-24: 82 of 504 roles were credited with "medical device and healthcare
 * finance" experience, and nearly all of them only offered healthcare coverage. The kit then said the employer asked for it. A
 * health word counts as the industry only when the words around it are not about what the employer gives its staff.
 */
const HEALTH = /\bhealth\s?care\b|\bhealth\b|\bmedical\b|\bwellness\b/g;
/** Words that only a benefits passage uses. */
const PLAN = /\b(?:coverage|dental|vision (?:insurance|coverage|care|plans?|benefits?)|401\(?k\)?|spending account|dependents?|dependent care|(?:your|their) family|employees and|paid time off|pto|parental|retirement (?:plans?|savings|benefits?)|(?:medical|life|disability|health) insurance|premiums?|needs and budget|savings accounts?|hsa|fsa|enrol\w*|virtual care|one medical|perks?|stipend|wellness)\b/;
/** Words that a benefits passage uses and an ordinary sentence does too ("a healthcare or insurance company", "annual plans"). */
const MAYBE = /\b(?:insurance|benefits?|vision|family|retirement|plans?|accommodation|leave|competitive)\b/;
/** The sentence is about where somebody worked or whom the employer serves: with only a "maybe" word near, the health word is an industry. */
const ABOUT_INDUSTRY = /\b(?:banking|bank|financial services|fintech|government|public sector|retail|manufacturing|life sciences|pharma\w*|biotech\w*|industr(?:y|ies)|verticals?|sectors?|regulated|experience (?:in|with|at)|customers|clients|compan(?:y|ies)|business|revenue)\b/;
/** Words that say the industry even beside a plan word ("health plan", "health insurance company" stay plan; these do not). */
const INDUSTRY = /\b(?:healthcare|health care|medical) (?:industry|sector|device|devices|technology|technologies|companies|company|clients?|customers?|providers?|systems?|organi[sz]ations?|finance|products?|software|ai|market|payers?|business|revenue)\b/;

/** The text with the health words that belong to a benefits passage blanked out. Expects lower case; the length never changes. */
export function withoutBenefits(text) {
  return String(text).replace(HEALTH, (word, at, all) => {
    const near = all.slice(Math.max(0, at - 70), at + word.length + 60);
    const here = all.slice(Math.max(0, at - 1), at + word.length + 24);
    // "wellness" is itself one of the words looked for, so the word in question is left out of its own surroundings.
    const around = all.slice(Math.max(0, at - 70), at) + ' ' + all.slice(at + word.length, at + word.length + 60);
    const plan = !INDUSTRY.test(here) && (PLAN.test(around) || PLAN.test(near.replace(/\bwellness\b/g, ' ')) || (MAYBE.test(around) && !ABOUT_INDUSTRY.test(around)));
    return plan ? ' '.repeat(word.length) : word;
  });
}

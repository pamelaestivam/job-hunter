/**
 * remote-body.mjs: settle "remote, country not stated" from the posting BODY (plan 93 phase 3, 2026-11-14).
 *
 * `classifyLocation` in lib/geo.mjs (remote box) leaves a bare "Remote" beside a US office as AMBIGUOUS, "the posting body
 * decides". This is the one definition of what a body sentence must say to decide it. Four outcomes, each counted:
 *
 *   us      a sentence ties the remote seat to the United States ("Location: Remote in the US", "remote within the United
 *           States", "US-based remote", "this role is remote (US)"). The row moves to IN_BOX/remote with the sentence kept.
 *   foreign a sentence ties the seat to another country or region and names no United States ("remote in Canada", "must be
 *           located in the UK"). The row leaves the corpus.
 *   onsite  a sentence says THIS role is hybrid or in office. A hybrid seat is never promoted to remote, and a posting that
 *           says so is not a remote seat, so it leaves.
 *   office_list  the body is silent but the location list names a US office beside Remote and no foreign office (decision 2026-11-14). A
 *           weaker signal: the row moves to remote/US tagged `country_unconfirmed` and is capped at the referral band (store.pickLetter).
 *   silent  nothing above. The row stays unclear. Boilerplate never counts: an equal opportunity statement, "US benefits",
 *           "Our US locations", a pay-zone table or "US-based candidates" under a fair chance ordinance say nothing about
 *           where THIS seat can be worked (measured on the 104 unclear rows of 2026-11-14: those were the commonest US
 *           mentions and settled none of them).
 *
 * A sentence that names the United States AND a foreign country or region is not a settler either way ("Based in:
 * Argentina, Spain, Mexico, US"): it stays silent, because the seat is open to some countries and the sentence does not say
 * which one she would be in.
 */

import { usOfficeBesideRemote } from './geo.mjs';

const US = String.raw`(?:the\s+)?(?:U\.?S\.?A?\.?|United\s+States(?:\s+of\s+America)?)`;
const FOREIGN = String.raw`(?:Canada|Canadian|United\s+Kingdom|U\.?K\.?|England|Ireland|Europe|European|EMEA|APAC|Asia|India|Germany|France|Spain|Portugal|Brazil|Brasil|Mexico|Argentina|Colombia|Australia|New\s+Zealand|Japan|Singapore|Israel|LATAM|Latin\s+America|Philippines|Poland|Netherlands|Worldwide|Global(?:ly)?)`;

const BOILERPLATE = /(equal\s+opportunity|e-?verify|fair\s+chance|ordinance|benefits|compensation\s+zones?|pay\s+zones?|salary\s+range|base\s+pay|base\s+salary|privacy|applicant\s+notice|accommodation)/i;

const US_RULES = [
  new RegExp(String.raw`\blocation\s*:\s*(?:fully\s+)?remote\b[^.\n]{0,25}\b(?:in|within|-|,|\()\s*${US}\b`, 'i'),
  new RegExp(String.raw`\bremote\b[^.\n]{0,30}\b(?:within|in|across|throughout|from anywhere in)\s+${US}\b`, 'i'),
  new RegExp(String.raw`\bremote\s*[-–,(]\s*${US}\b`, 'i'),
  new RegExp(String.raw`\b${US}[\s-]+(?:based\s+)?remote\b`, 'i'),
  new RegExp(String.raw`\bwork(?:ing)?\s+(?:remotely|from home)\b[^.\n]{0,30}\b(?:in|within|from)\s+${US}\b`, 'i'),
  new RegExp(String.raw`\b(?:must|should)\s+(?:be\s+(?:located|based|residing)|reside|live)\s+in\s+${US}\b`, 'i'),
];
const FOREIGN_RULES = [
  new RegExp(String.raw`\bremote\b[^.\n]{0,30}\b(?:within|in|across|throughout)\s+(?:the\s+)?${FOREIGN}\b`, 'i'),
  new RegExp(String.raw`\bremote\s*[-–,(]\s*${FOREIGN}\b`, 'i'),
  new RegExp(String.raw`\b(?:must|should)\s+(?:be\s+(?:located|based|residing)|reside|live)\s+in\s+(?:the\s+)?${FOREIGN}\b`, 'i'),
];
const ONSITE_RULES = [
  /\b(?:this|the)\s+(?:role|position|seat|job)\s+(?:is|will be)\s+(?:a\s+)?(?:hybrid|on-?site|in[- ]office|in[- ]person)\b/i,
  /\b(?:hybrid|on-?site|in[- ]office)\s+(?:role|position|seat)\b/i,
  /\b(?:\d|one|two|three|four|five)\s+days?\s+(?:a|per)\s+week\s+(?:in|at)\s+(?:the|our)\s+(?:\w+\s+)?office\b/i,
  /\bwork\s+from\s+(?:our|the)\s+\w*\s*office\s+(?:\d|one|two|three|four|five)\s+days\b/i,
];

export function sentences(text) {
  return String(text ?? '').replace(/\s+/g, ' ').split(/(?<=[.!?])\s+|\s[•·\-–]\s|\s{2,}/).map(s => s.trim()).filter(Boolean);
}

/**
 * @param {string} body the posting description
 * @param {string[]|null} locations the posting's location list, for the office_list outcome
 * @returns {{outcome: 'us'|'foreign'|'onsite'|'office_list'|'silent', evidence: string|null}}
 */
export function settleRemoteCountry(body, locations = null) {
  const sents = sentences(body).filter(s => s.length < 400);
  const hit = (rules, s) => rules.some(r => r.test(s));
  // on-site first: a posting that says this role is hybrid is not a remote seat whatever else it says
  for (const s of sents) if (hit(ONSITE_RULES, s) && !BOILERPLATE.test(s)) return { outcome: 'onsite', evidence: s };
  let us = null, foreign = null;
  for (const s of sents) {
    if (BOILERPLATE.test(s)) continue;
    const mentionsUs = new RegExp(`\\b${US}\\b`, 'i').test(s);
    const mentionsForeign = new RegExp(`\\b${FOREIGN}\\b`).test(s);
    if (mentionsUs && mentionsForeign) continue;
    if (!us && hit(US_RULES, s)) us = s;
    if (!foreign && !mentionsUs && hit(FOREIGN_RULES, s)) foreign = s;
  }
  if (us && !foreign) return { outcome: 'us', evidence: us };
  if (foreign && !us) return { outcome: 'foreign', evidence: foreign };
  // Fifth outcome: the body is silent, but the location list itself names a United States office beside "Remote" (lib/geo.mjs).
  const offices = locations ? usOfficeBesideRemote(locations) : null;
  if (offices) return { outcome: 'office_list', evidence: `location list names ${offices.join(', ')} beside Remote` };
  return { outcome: 'silent', evidence: null };
}

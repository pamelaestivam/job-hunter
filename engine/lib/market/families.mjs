/**
 * Function families (plan 97 section 7.1, milestone M2.1). The ADMISSION rule of the eligible lake: what job a posting IS,
 * independent of her tracks (tracks keep choosing the resume; they were never meant to be a market lens, plan insight I2).
 *
 * classifyFamily({ title, department, description }) -> { family, conf, evidence, adjacent }
 *   conf is a coarse 0..1: 0.9 a title rule fired, 0.6 a department or body rule, 0.3 a weak fallback, 0 unknown.
 * Families 25 (quota-carrying sales) and 26 (director and above) are NOT defined here: they come from the profile's existing fatal
 * rules (`quota-sales`, `leadership-band`), imported through `fatalFamilyOf`, one definition (plan 5.6).
 */
import { titleTokensMatch } from '../score.mjs';

export const FAMILIES = [
  { id: 'product-management', n: 1, label: 'Product management', shown: true, track: 'product-management' },
  { id: 'product-operations', n: 2, label: 'Product operations', shown: true, track: 'product-management' },
  { id: 'program-management', n: 3, label: 'Program and project management', shown: true, track: 'product-management', adjacent: true },
  { id: 'product-marketing', n: 4, label: 'Product marketing', shown: true, track: 'demand-gen' },
  { id: 'growth-demand-gen', n: 5, label: 'Growth and demand generation', shown: true, track: 'demand-gen' },
  { id: 'brand-content-social', n: 6, label: 'Brand, content and social marketing', shown: true, track: 'video-content' },
  { id: 'field-events', n: 7, label: 'Field and event marketing', shown: true, track: 'field-events' },
  { id: 'partner-marketing', n: 8, label: 'Partner and channel marketing', shown: true, track: 'demand-gen' },
  { id: 'communications-pr', n: 9, label: 'Communications and PR', shown: true, track: 'demand-gen', adjacent: true },
  { id: 'content-editorial', n: 10, label: 'Content, editorial and writing', shown: true, track: 'demand-gen' },
  { id: 'trust-safety', n: 11, label: 'Trust and safety, policy, integrity', shown: true, track: 'trust-safety' },
  { id: 'ai-data-eval', n: 12, label: 'AI data, evaluation, annotation, AI training', shown: true, track: 'eval-analyst' },
  { id: 'language-localization', n: 13, label: 'Language, localization, linguist', shown: true, track: 'localization' },
  { id: 'research', n: 14, label: 'User research and market research', shown: true, track: 'eval-analyst', adjacent: true },
  { id: 'data-analysis', n: 15, label: 'Data and business analysis', shown: true, track: 'eval-analyst', adjacent: true },
  { id: 'strategy-bizops', n: 16, label: 'Strategy and business operations', shown: true, track: 'product-management', adjacent: true },
  { id: 'customer-success', n: 17, label: 'Customer success and support', shown: true, track: 'demand-gen', adjacent: true },
  { id: 'partnerships-bd', n: 18, label: 'Partnerships and business development', shown: true, track: 'demand-gen', adjacent: true },
  { id: 'community-devrel', n: 19, label: 'Community and developer relations', shown: true, track: 'demand-gen' },
  { id: 'design', n: 20, label: 'Design', shown: false, track: null },
  { id: 'engineering', n: 21, label: 'Engineering and technical individual contributor', shown: false, track: null },
  { id: 'finance-legal-people', n: 22, label: 'Finance, accounting, legal, people, recruiting', shown: false, track: null },
  { id: 'clinical-retail-trades', n: 23, label: 'Healthcare clinical, retail floor, trades, facilities', shown: false, track: null },
  { id: 'internship', n: 24, label: 'Internships for enrolled students', shown: false, track: null },
  { id: 'quota-sales', n: 25, label: 'Quota-carrying sales', shown: false, never: true, track: null },
  { id: 'director-plus', n: 26, label: 'Director, Head of, VP and above', shown: false, never: true, track: null },
];
export const FAMILY_IDS = FAMILIES.map(f => f.id);
export const FAMILY_BY_ID = Object.fromEntries(FAMILIES.map(f => [f.id, f]));

const R = s => new RegExp(s, 'i');
/** Ordered: the first title rule that fires wins. More specific before more general. */
const TITLE_RULES = [
  ['internship', R('\\b(intern|internship|co-?op|apprentice(ship)?|working student)\\b')],
  ['product-marketing', R('\\b(product marketing|pmm|go[- ]to[- ]market (manager|lead|strategist)|product marketers?|solutions? marketing)\\b')],
  // evaluation and annotation seats named by their own words, before the language, analyst and engineer rules can claim them (gold set 2026-11-19: 8 of the 12 evaluation errors)
  ['ai-data-eval', R('\\b(ai (text|speech|voice|data|quality)|(speech|voice)( (&|and) (voice|speech))? ai analyst|speech (&|and) voice ai|ai (tester|benchmark)|benchmark engineer|text validation|project perseus)\\b')],
  ['customer-success', R('\\bcustomer success\\b')],
  ['product-management', R('\\b(product (line )?manag\\w*|member of product staff|group product(?! marketing)|technical (product manager|pm)|product owner|associate product manager|apm)\\b')],
  ['program-management', R('\\b(program manager|program management|project manager|technical program|tpm|delivery (manager|lead)|scrum master|pmo)\\b')],
  ['trust-safety', R('^(?!.*\\bengineer).*\\b(trust (and|&) safety|content (policy|moderation)|policy (analyst|specialist|manager|lead)|youth safety|human exploitation|child safety|platform integrity|abuse (analyst|investigat\\w+))\\b')],
  ['community-devrel', R('\\b(developer (relations|advocate|evangelist|marketing|community)|devrel|developer advocate)\\b')],
  ['partnerships-bd', R('\\b(partner|global|strategic) (account|partner) manager\\b|\\bpartner (account )?manager\\b')],
  ['data-analysis', R('\\b(business intelligence|technical (operations )?analyst|data analyst)\\b')],
  ['quota-sales', R('(?<!customer success )\\b(named account|mid[- ]market|smb|territory)\\b[^,]{0,30}\\b(manager|executive|rep)\\b|\\b(sales (executive|representative)|account executive|teammate - sales)\\b')],
  ['customer-success', R('\\b(solutions? consultant|client (delivery|solutions)|post[- ]sales)\\b')],
  ['finance-legal-people', R('\\b(human resources|hr (business )?partner|compliance (analyst|manager|specialist)|buyer|procurement|contracts? (analyst|manager))\\b')],
  ['clinical-retail-trades', R('\\b(villas?|village|apartments?|leasing (agent|consultant)|property management)\\b|\\bassistant community manager\\b')],
  ['customer-success', R('\\bsupport engineer\\b')],
  ['clinical-retail-trades', R('\\b(ehs|health,? and safety|food safety|biosafety|research safety|laboratory safety|event security)\\b')],
  ['engineering', R('\\b(security researcher|network (operations|engineer)|engineer\\w*|architect|developer|devops|sre|software|firmware|asic|fpga|silicon)\\b(?!\\s+(relations|advocate))')],
  ['partner-marketing', R('\\bpartner\\b[^,]{0,25}\\bmarketing\\b|\\b(channel marketing|alliances? marketing|co-?marketing|ecosystem marketing)\\b')],
  ['brand-content-social', R('\\b(content marketing|content producer|social (media|marketing|manager|content|community|creative)|brand design)\\b')],
  ['trust-safety', R('\\b(policy|trust (and|&) safety|trust & safety|content (policy|moderat\\w*)|policy (analyst|specialist|manager|lead|enforcement)|integrity|abuse|fraud (analyst|investigator|specialist)|(user|platform|online|community|child|brand) safety|enforcement|child safety|brand safety|community (safety|standards)|ads? (policy|quality))\\b')],
  ['ai-data-eval', R('\\b(ai (trainers?|tutors?|data|evaluators?|quality)|ai\\s*/\\s*ml|data (annotat\\w+|labell?er|labell?ing|quality|collector)|annotat\\w+|transcri\\w+|rater|evaluat(ion|or)|ml data|search quality|model (evaluation|quality)|rlhf|prompt (engineer|writer|specialist)|ai training|domain expert|generalist (ai|tutor)|quality (rater|analyst) )\\b')],
  ['language-localization', R('\\b(locali[sz]ation|translat\\w+|linguist\\w*|interpreter|language (specialist|analyst|lead|expert|consultant)|portuguese|brazil\\w*|tutor\\s*[-:,]?\\s*(spanish|french|portuguese|german|japanese|korean|italian))\\b')],
  ['product-management', R('\\bmember of product staff\\b')],
  ['product-operations', R('\\bproduct (operations?|ops|configuration)\\b')],
  ['product-marketing', R('\\b(product marketing|pmm|go-to-market|gtm (manager|lead|strategist)|go to market|launch (manager|marketing)|competitive intelligence|solutions? marketing|industry marketing|vertical marketing)\\b')],
  ['product-management', R('\\b(product manager|product management|group product|technical product manager|product owner|associate product manager|apm|product lead|product analyst)\\b')],
  ['field-events', R('\\b(field marketers?|field marketing|event(s)? (marketing|manager|coordinator|producer|specialist|lead|planner)|experiential|trade ?show|conference (manager|marketing)|sponsorship)\\b')],
  ['partner-marketing', R('\\b(partner(s)? marketing|channel marketing|alliances? marketing|co-?marketing|ecosystem marketing)\\b')],
  ['community-devrel', R('\\b(community (manager|marketing|lead|specialist|programs?)|developer (relations|advocate|evangelist|marketing|community)|devrel|developer advocate|ambassador program)\\b')],
  ['communications-pr', R('\\b(public relations|\\bpr (manager|lead|specialist)|communications?|corporate comms|media relations|press|spokesperson|internal comms|employee comms|executive comms|crisis comms|public affairs|investor relations)\\b')],
  ['content-editorial', R('\\b(content (strategist|writer|manager|editor|designer|producer|specialist|lead)|copywriter|editor|editorial|technical writer|writer|journalist|content marketing|storytell\\w+|documentation)\\b')],
  ['brand-content-social', R('\\b(brand|social media|social (marketing|manager|content)|influencer|creator (partnerships|marketing|program)|video (marketing|content)|creative (strategist|marketing|lead|producer)|marketing (creative|content)|short-?form)\\b')],
  ['growth-demand-gen', R('\\b(marketers?|growth|demand (gen\\w*|generation)|performance marketing|paid (media|social|search|acquisition)|lifecycle|crm marketing|email marketing|seo|sem|acquisition marketing|marketing (operations|ops|automation|analytics)|campaign (manager|marketing)|digital marketing|abm|account[- ]based|customer marketing|marketing manager|marketing specialist|marketing coordinator|marketing lead|marketing associate|marketing analyst|marketing)\\b')],
  ['research', R('\\b(user research\\w*|ux research\\w*|market research\\w*|researcher|insights (analyst|manager|lead)|consumer insights|survey (research|scientist)|research (operations|manager|analyst))\\b')],
  ['customer-success', R('\\b(customer success|customer support|customer service|customer experience|support (specialist|engineer|agent|manager|lead|analyst)|technical support|help desk|client success|account manager|implementation (manager|specialist|consultant)|onboarding (specialist|manager)|customer (operations|care))\\b')],
  ['partnerships-bd', R('\\b(partnerships?|business development|alliances?|strategic (partner\\w*|alliances)|channel (manager|partner|sales)|bd (manager|lead))\\b')],
  ['strategy-bizops', R('\\b(supply chain|logistics|(demand |product |capacity )?planning|strategy|strategic (planning|operations|finance)|business operations|bizops|chief of staff|operations (manager|analyst|lead|specialist|associate|coordinator|program)|revenue operations|sales operations|gtm operations|business (analyst|manager|partner)|management consultant|consultant|special projects)\\b')],
  ['data-analysis', R('\\b(data (analyst|analytics|science\\w*)|analytics|business intelligence|bi (analyst|developer)|insights|reporting analyst|quantitative|statistician|analyst)\\b')],
  ['program-management', R('\\b(program (manager|management|lead|coordinator|director|specialist|analyst)|project (manager|management|coordinator|lead|specialist)|technical program|tpm|delivery (manager|lead)|scrum master|pmo|portfolio manager)\\b')],
  ['finance-legal-people', R('\\b(administrative|executive assistant|office manager|receptionist|audit\\w*|contracts?|real estate|lease|leasing|risk manager|insurance|wellness|total rewards|employee (experience|relations)|learning (and|&) development|training (manager|specialist|coordinator))\\b')],
  ['customer-success', R('\\b(client solutions|solutions? (consultant|advisor)|client (services|partner)|customer (solutions|advisor))\\b')],
  ['design', R('\\b(designer|design (lead|manager|systems?|researcher)|ux|ui|graphic|illustrator|art director|creative director|animator|motion|industrial design|visual)\\b')],
  ['engineering', R('\\b(engineer\\w*|developer|software|devops|sre|architect|firmware|sysadmin|administrator|programmer|data scientist|machine learning|scientist|technician|qa|sdet|cloud|security (analyst|architect)|network|database|dba|full[- ]?stack|front[- ]?end|back[- ]?end|mechanical|electrical|hardware|silicon|asic|fpga|rtl|manufacturing|process (engineer|technician)|operator|fab)\\b')],
  ['finance-legal-people', R('\\b(accountant|accounting|finance|financial|controller|auditor|tax|treasury|payroll|billing|collections|legal|counsel|attorney|paralegal|compliance|recruit\\w*|talent (acquisition|partner)|sourcer|hr |human resources|people (partner|operations|ops|business|team)|benefits|compensation|procurement|buyer|sourcing|purchasing|underwriter|actuar\\w+|credit|loan|investment|trader|wealth|banker)\\b')],
  ['clinical-retail-trades', R('\\b(construction|preconstruction|site (selection|acquisition|manager|lead)|data cent(er|re)|transportation|logistics|supply chain|planning (lead|manager)|inventory|fulfillment|distribution|shipping|returns|dispatch|field (service|technician)|commissioning|controls)\\b')],
  ['clinical-retail-trades', R('\\b(nurse|rn|physician|doctor|clinical|clinician|therapist|pharmac\\w+|medical (assistant|technologist|director|coder)|dental|patient|caregiver|cashier|store (associate|manager)|retail|barista|cook|chef|server|driver|warehouse|forklift|janitor|custodian|facilities|maintenance|technician|mechanic|electrician|plumber|welder|machinist|security officer|guard|housekeep\\w+|stocker|merchandiser|teacher|instructor|professor|coach|laborer|assembler)\\b')],
];

/** Sales: the profile's own `quota-sales` signals (title) and the leadership-band signals are imported, never copied. */
export function fatalFamilyOf(title, profile) {
  const dq = id => (profile?.disqualifiers ?? []).find(d => d.id === id);
  const lead = dq('leadership-band');
  if (lead && lead.signals.some(s => titleTokensMatch(title, s) && new RegExp(`(^|[^a-z0-9])${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`, 'i').test(title))) return { family: 'director-plus', evidence: `title names "${lead.signals.find(s => titleTokensMatch(title, s))}"` };
  const sales = dq('quota-sales');
  if (sales) for (const s of sales.signals) if (new RegExp(`(^|[^a-z0-9])${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`, 'i').test(title)) return { family: 'quota-sales', evidence: `title names "${s}"` };
  if (/\b(sales|account executive|business development rep)\b/i.test(title) && !/\b(operations|ops|enablement|marketing|engineer|analyst|program|product|project|intelligence|onboarding|strategy|solutions?|consultant|platform|transformation)\b/i.test(title)) return { family: 'quota-sales', evidence: 'a sales title with no operations or marketing word' };
  return null;
}

const DEPT_HINTS = [
  [/\bproduct marketing\b/i, 'product-marketing'], [/\bproduct(?! marketing)/i, 'product-management'], [/\bmarketing|brand|growth|demand\b/i, 'growth-demand-gen'],
  [/\btrust|safety|policy|integrity\b/i, 'trust-safety'], [/\bcommunications?|public relations|\bpr\b/i, 'communications-pr'], [/\bcustomer (success|support|experience)\b/i, 'customer-success'],
  [/\bpartnership|business development\b/i, 'partnerships-bd'], [/\bengineering|technology|software\b/i, 'engineering'], [/\bdesign\b/i, 'design'],
  [/\bfinance|legal|people|recruit|human resources|talent\b/i, 'finance-legal-people'], [/\bdata|analytics\b/i, 'data-analysis'], [/\bresearch\b/i, 'research'],
  [/\boperations\b/i, 'strategy-bizops'], [/\bprogram\b/i, 'program-management'], [/\blocali[sz]ation|language\b/i, 'language-localization'],
];

const clip = s => String(s ?? '').replace(/\s+/g, ' ').trim();
/** The first sentence-sized window around a match, so the evidence is a sentence and not a regex. */
const snippet = (text, m) => clip(text.slice(Math.max(0, m.index - 40), m.index + m[0].length + 60));

export function classifyFamily({ title, department = '', description = '' }, { profile = null } = {}) {
  const t = clip(title);
  if (!t) return { family: 'unknown', conf: 0, evidence: 'no title', adjacent: false };
  if (profile) {
    const fatal = fatalFamilyOf(t, profile);
    if (fatal) return { family: fatal.family, conf: 0.9, evidence: fatal.evidence, adjacent: false };
  }
  // an apartment or leasing "community manager" is property work, not developer community (gold set: 6 of 6)
  if (/\bcommunity manager\b/i.test(t) && /\b(apartment|residents?|leasing|tenants?|property management|multifamily)\b/i.test(`${department} ${String(description).slice(0, 1500)}`)) return { family: 'clinical-retail-trades', conf: 0.8, evidence: 'community manager of a property (apartment, residents or leasing named)', adjacent: false };
  if (/property management/i.test(clip(department))) return { family: 'clinical-retail-trades', conf: 0.9, evidence: `department: "${clip(department)}"`, adjacent: false };
  for (const [family, re] of TITLE_RULES) {
    const m = t.match(re);
    if (m) {
      // "Marketing" alone in a title that also names a more specific function is resolved by rule order; a bare engineer word beats marketing only if no marketing word came first.
      return { family, conf: 0.9, evidence: `title: "${m[0]}"`, adjacent: !!FAMILY_BY_ID[family].adjacent };
    }
  }
  const dept = clip(department);
  if (dept) for (const [re, family] of DEPT_HINTS) { const m = dept.match(re); if (m) return { family, conf: 0.6, evidence: `department: "${dept}"`, adjacent: !!FAMILY_BY_ID[family].adjacent }; }
  const body = clip(description).slice(0, 1500);
  if (body) for (const [family, re] of TITLE_RULES) { const m = body.match(re); if (m && !['engineering', 'clinical-retail-trades', 'design', 'internship'].includes(family)) return { family, conf: 0.3, evidence: `description: "${snippet(body, m)}"`, adjacent: !!FAMILY_BY_ID[family].adjacent }; }
  return { family: 'unknown', conf: 0, evidence: 'no rule fired', adjacent: false };
}

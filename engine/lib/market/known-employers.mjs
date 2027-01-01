/**
 * known-employers.mjs: are the employers everybody knows in the database? (2026-12-30)
 *
 * Every other measure of the lake counts what our own lists name: a board nobody ever listed is missing from the numerator and from the denominator. That is how Lockheed Martin (6,408 open jobs), Pizza Hut
 * (20,565) and Lidl (18,000) stood at nothing for weeks while every rate looked healthy. Here the names come first: the largest and best-known employers of the world, written down without looking at the
 * lake (public revenue and employment rankings), each looked up. An employer with few jobs is either in WHY, with what stands in the way, or it is a gap nobody has looked at, and that number has to be zero.
 *
 * One word is one employer: other names after "|", "^" for a name that must match whole, "~" for a space, and after "=" the board that carries it when no name says so (Cleveland Clinic is "ccf").
 */
const NAMES = `
  walmart amazon unitedhealth optum=radancy:careers.uhg.com apple cvs=workday:cvshealth| exxon=successfactors:jobs.exxonmobil.com alphabet|google mckesson cencora|amerisource costco jpmorgan|chase microsoft
  cardinalhealth chevron cigna ford bankofamerica|ghr=workday:ghr| generalmotors|^gm elevance citi centene homedepot|home~depot marathonpetroleum kroger phillips66 fanniemae walgreens valero meta
  verizon att|at&t comcast wellsfargo goldman freddiemac target humana statefarm tesla morganstanley johnsonjohnson|jnj=workday:jj| archerdaniels|^adm pepsico ups fedex disney dell lowes procter|^pg|^p&g
  energytransfer boeing albertsons sysco rtx=workday:globalhr| generalelectric|geaerospace lockheed=eightfold:lockheedmartin.eightfold.ai americanexpress caterpillar
  metlife=avature:www.metlifecareers.com hca ^progressive ibm deere nvidia stonex=icims:english-stonex ^merck=workday:msd| conocophillips pfizer delta td tdsynnex|synnex publix allstate cisco nationwide ^charter=radancy:jobs.spectrum.com abbvie
  newyorklife intel tjx prudential hp|^hpinc unitedairlines|^united performancefood tyson=workday:tysonfoods| americanairlines|^aa libertymutual nike oracle enterpriseproducts=taleo:epco capitalone
  plains worldkinect=workday:wfscorp| aig cocacola|coca-cola tiaa chs brsitol|bristol|bms dow bestbuy|best~buy thermofisher massmutual usaa generaldynamics|^gd=workday:gdit| travelers warnerbros|wbd
  usbank|u.s.~bank abbott northropgrumman|ngc honeywell dollargeneral|dollar~general qualcomm truist philipmorris=phenom:join.pmicareers.com jabil enterprise|^erac nucor salesforce pnc cummins
  netflix paccar msc ^jacobs abm=oracle:eiqg.fa.us2. aramark sodexo compass starbucks mcdonald subway wendys=workday:carlislellc|wd5|wendys-careers tacobell kfc pizzahut=happydance:jobs.pizzahut.com
  burgerking=phenom:careers.rbi.com dominos chipotle marriott hilton hyatt ihg=oracle:fa-evax-saasfaprod1. accor wyndham=successfactors:careers.wyndhamhotels.com volkswagen toyota stellantis bmw mercedes hyundai honda nissan=workday:alliance|wd3|nissanjobs
  renault=workday:alliancewd|wd3|renault-group-careers volvo siemens bosch thyssenkrupp|thyssen basf=successfactors:basf.jobs bayer continental zf|zfgroup deutschepost|dhl telekom
  deutschebank=workday:db| allianz munichre sap adidas henkel lufthansa rewe edeka aldi lidl metro schwarz fresenius infineon merckgroup=phenom:careers.emdgroup.com rwe eon|e-on vonovia
  airbus=workday:ag|wd3|airbus totalenergies carrefour=icims:recrute1-carrefour axa bnpparibas creditagricole societegenerale=happydance:careers.societegenerale.com lvmh loreal sanofi danone=happydance:careers.danone.com engie
  edf ^orange vinci bouygues saintgobain|saint-gobain schneider michelin veolia capgemini auchan leclerc sncf laposte ^safran thales kering hermes shell bp hsbc=eightfold:portal.careers.hsbc.com
  barclays ^lloyds=workday:lbg| natwest tesco sainsbury=happydance:www.sainsburys.jobs morrisons asda unilever gsk astrazeneca riotinto vodafone bt|btgroup nhs diageo rollsroyce|rolls-royce baesystems
  jlr|jaguar=successfactors:www.jaguarlandrovercareers.com compassgroup jcb nestle=successfactors:jobdetails.nestle.com novartis roche glencore ubs zurich abb migros=happydance:jobs.migros.ch coop
  swissre lafargeholcim|holcim eni=oracle:fa-evkm-saasfaprod1. enel=avature:jobs.enel.com intesa unicredit ^generali leonardo santander telefonica bbva iberdrola inditex|zara repsol mercadona ferrovial philips ing ahold=happydance:careers.aholddelhaize.com
  heineken asml abnamro=happydance:www.werkenbijabnamro.nl rabobank randstad akzonobel ikea ericsson hm|h&m volvocars nordea equinor=workday:equinor| telenor maersk novonordisk carlsberg nokia kone samsung=workday:sec|
  lg=greenhouse:lgelectronics sk|skhynix posco sony hitachi panasonic toshiba mitsubishi softbank fujitsu canon nec takeda uniqlo|fastretailing tata ^reliance infosys wipro hcl tataconsultancy mahindra=successfactors:jobs.mahindracareers.com icici
  hdfc axisbank flipkart bharti|airtel huawei tencent alibaba bytedance|tiktok lenovo xiaomi byd jd|jdcom petrobras vale itau bradesco ambev=gupy:ambev jbs natura embraer cemex femsa
  bimbo=eightfold:careers.bimbobakeriesusa.com rbc scotiabank bmo cibc manulife sunlife loblaw telus rogers|rogers couchetard|circlek magna bombardier shopify=happydance:www.shopify.com cn|cnrail suncor enbridge bhp
  commbank=workday:cba|wd3| westpac=oracle:ebuu.fa.ap1. anz nab telstra woolworths=avature:careers.woolworthsgroup.com.au coles wesfarmers qantas macquarie=avature:recruitment.macquarie.com sabic
  aramco emirates etihad adnoc qatarairways dpworld mtn standardbank shoprite sasol naspers=ashby:prosus kaiser ascension commonspirit=radancy:www.commonspirit.careers trinityhealth tenet providence
  sutter mayoclinic clevelandclinic=workday:ccf|wd1| massgeneral|mgb upmc northwell advocate mountsinai nyu=icims:careers-nyu hopkins=happydance:jobs.hopkinsmedicine.org dukehealth|duke stanford
  harvard yale mit ^columbia|columbiauniversity=happydance:opportunities.columbia.edu cornell upenn|penn umich ucla ucsf universityofwashington|uwmedicine=workday:uw|wd5|UWHires texas=workday:utaustin| banner intermountain=workday:imh|wd108| geisinger
  ochsner bjc christus=happydance:careers.christushealth.org bswhealth|baylor atriumhealth=findly:careers.advocatehealth.org ^novant|novanthealth wakemed sentara inova medstar usps veterans|va.gov nasa
  lanl=nas:lanl.jobs sandia ornl|oakridge pnnl lawrence teradyne=successfactors:jobs.teradyne.com tractorsupply=successfactors:www.tractorsupply.careers
  pricechopper=successfactors:careers.northeastgrocery.com hobbylobby harborfreight michaels petco petsmart gamestop kohls macys=oracle:ebwh.fa.us2.oraclecloud.com nordstrom
  gap=happydance:www.gapinc.com ross=nas:jobs.rossstores.com burlington dillards jcpenney sephora ulta footlocker dickssportinggoods|dicks autozone oreilly|o'reilly advanceauto carmax carvana
  pennymac rocket vanguard fidelity=workday:fmr|wd1| schwab blackrock blackstone kpmg pwc deloitte ey|^ey accenture mckinsey bcg bain cbre=smartrecruiters:CBRE-HV jll cushman aecom fluor bechtel
  kiewit burnsmcd|burns turner skanska ryder jbhunt schneidernational=taleo:schneider werner xpo unionpacific=successfactors:up.jobs bnsf csx norfolksouthern southwest jetblue alaskaair skywest`;
/**
 * Looked at, employer by employer, with what stands in the way. `waiting`: its hiring vendor is offline and it comes back by itself. `closed`: the employer or its vendor does not let a reader in (robots.txt,
 * a refusal, a check for a person, no public list); that is final. `owed`: its site opens and nothing here reads it yet, so it is work. A line goes when the employer is held.
 */
const said = (state, why, names) => names.split(' ').map(n => [n, { state, why }]);
export const WHY = Object.freeze(Object.fromEntries([
  ...said('waiting', 'its career site is on iCIMS, offline since 2026-12-17', 'statefarm pepsico costco footlocker jcpenney pennymac wakemed mountsinai axa alaskaair'),
  ...said('closed', 'its site or its robots.txt refuses a reader', 'tesla energytransfer delta telekom henkel lufthansa saintgobain sncf jcb panasonic fujitsu itau bradesco petrobras hermes harborfreight msc hdfc flipkart skywest pnnl sabic shoprite umich jpmorgan conocophillips hca bnpparibas natwest rabobank nab sony tata tataconsultancy progressive safran ubs goldman emirates volvocars'),
  ...said('closed', 'its site answers with a check for a person', 'ibm jacobs'),
  ...said('closed', 'its Workday board asks not to be read', 'riotinto bp'),
  ...said('closed', 'its vendor has no public list (Cadient) or closes it (UKG), or shows 50 jobs and asks for a session value for the rest (Brassring: Best Buy 1,089 in all, 2027-01-01)', 'archerdaniels bestbuy hobbylobby petsmart gamestop'),
  ...said('owed', 'its own site map names its openings (jobs.publix.com, 470), no reader yet; shop jobs are on another address', 'publix'),
  ...said('closed', 'its career address does not answer', 'marathonpetroleum upmc aramco stellantis heineken bharti mckinsey hcl medstar bjc skanska novant'),
  ...said('closed', 'hires through a government or franchise site that is not its own', 'usps nasa veterans nhs subway'),
  ...said('owed', 'its own career site, no reader yet', 'performancefood generali reliance edeka creditagricole lvmh leclerc laposte inditex mercadona posco axisbank alibaba xiaomi wesfarmers mit ucla dillards ulta icici edf'),
]));
const plain = x => String(x ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const NOT_A_NAME = /^(www|careers?|jobs?|com|org|net|co|uk|de|fr|apply|work|karriere)$/;
/** The list, read: [{ name, also: [], whole: [], board }]. */
export const KNOWN_EMPLOYERS = Object.freeze(NAMES.trim().split(/\s+/).map(w => { const [names, board = null] = w.split(/=(.*)/s); const all = names.split('|'); return { name: plain(all[0]), alt: all.map(a => ({ key: plain(a), whole: a[0] === '^' || plain(a).length <= 5 })).filter(a => a.key), board }; }));

/** A board of its own read to its end may be small; under this many jobs even that is looked at. */
export const FEW = 60, OWN_FEW = 20;
/** { names, held, explained: [{ name, jobs, state, why }], unexplained: [{ name, jobs, boards }] }. `rows`: open jobs by board and employer; `states`: board -> its last reading. */
export function knownEmployers(db, { list = KNOWN_EMPLOYERS, why = WHY } = {}) {
  const states = new Map(db.prepare("SELECT board, status, last_read_state s FROM boards WHERE status = 'read'").all().map(b => [b.board, b.s]));
  const rows = db.prepare("SELECT board, employer_id e, MAX(CASE WHEN employer_name LIKE 'Unnamed%' THEN NULL ELSE employer_name END) nm, COUNT(*) n FROM postings WHERE closed_at IS NULL AND board IS NOT NULL GROUP BY board, employer_id").all().map(r => {
    const t = r.board.slice(r.board.indexOf(':') + 1).split('|')[0]; const parts = t.includes('.') ? t.split('.').filter(p => !NOT_A_NAME.test(p)).map(plain) : [plain(t)]; return { board: r.board, n: Number(r.n), parts, keys: [...new Set([parts.join(''), plain(r.e), plain(r.nm)])] }; });
  const ends = ['', 'careers', 'group', 'inc', 'corp', 'external', 'us', 'usa', 'uk']; const out = { names: list.length, held: 0, explained: [], unexplained: [] };
  for (const w of list) {
    const mine = new Map(); let own = 0, written = false;
    for (const r of rows) {
      const named = w.board && r.board.toLowerCase().startsWith(w.board.toLowerCase()); const itself = named || w.alt.some(a => r.parts.includes(a.key));
      if (!itself && !w.alt.some(a => r.keys.some(k => (a.whole ? ends.some(e => k === a.key + e) : k.startsWith(a.key))))) continue;
      mine.set(r.board, (mine.get(r.board) ?? 0) + r.n); if (named && states.get(r.board) === 'complete') written = true; if (itself && states.get(r.board) === 'complete') own += r.n;
    }
    const jobs = [...mine.values()].reduce((a, b) => a + b, 0); if (jobs >= FEW || own >= OWN_FEW || written) {   // `written`: a person looked the board up and wrote it in the list, and it was read to its end: its few jobs are all it has (Prosus, 13)
       out.held++; continue; }
    if (why[w.name]) out.explained.push({ name: w.name, jobs, ...why[w.name] }); else out.unexplained.push({ name: w.name, jobs, boards: [...mine].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([b, n]) => `${b} ${n}`) });
  }
  return out;
}

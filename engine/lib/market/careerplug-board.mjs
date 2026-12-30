/**
 * careerplug-board.mjs: an employer's open jobs from its page on CareerPlug, the hiring system of franchises and small shops (2026-12-30).
 *
 * MEASURED that day on 11 pages: `https://<name>.careerplug.com/jobs?page=<n>` is drawn on the server, 30 jobs a page, with number, title, "MN-Plainview-55964" and a date; the pager names the last
 * page (SERVPRO 56, ComForCare 38). robots.txt allows /jobs and closes /apps/, /j/ and /jobs.js. An employer without a job says so in words, and one with a single job sends the reader to that job's own
 * page, which carries it as JobPosting data. Some rows are marked "Future Opening": those are not open jobs, and they are counted and left out.
 * The site map its robots.txt names is no list of open jobs: 1,553,728 numbers going back years.
 *
 * One number everywhere: a franchise's job stands on its own page and on the brand's, so it is filed once (`unclaimed` in open-boards.mjs).
 */
import { decodeEntities } from '../html.mjs';
import { PROVINCES } from './site-map-boards.mjs';

const plain = h => decodeEntities(String(h ?? '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
/** "MN-Plainview-55964" -> "Plainview, MN"; "ON-Brantford-N3T 3H1" -> "Brantford, ON, Canada"; anything else as it is written. */
export function careerPlugPlace(raw) {
  const s = plain(raw); const m = /^([A-Z]{2})-\s*(.*?)\s*(?:-\s*([A-Z0-9][A-Z0-9 ]{2,9}))?$/.exec(s); if (!m) return s || null;
  return [m[2], m[1], PROVINCES[m[1].toLowerCase()] ? 'Canada' : null].filter(Boolean).join(', ');
}
const day = s => { const m = /(\d{2})-(\d{2})-(\d{2})\b/.exec(plain(s)); return m ? `20${m[3]}-${m[1]}-${m[2]}` : null; };
const nameOf = html => plain(/<title>([^<]*)/.exec(html)?.[1]).split(' | ').at(-1).replace(/\s+(careers|jobs)$/i, '') || null;

/** One page -> { jobs, last (page number), future, empty }, or null when it is none of the three pages this system draws. */
export function careerPlugPage(html, host) {
  const s = String(html ?? ''); const name = nameOf(s); const at = s.indexOf('id="job_table"');
  if (at < 0) return /There are no jobs posted at this time/i.test(s) ? { jobs: [], last: 1, future: 0, empty: true } : null;
  const jobs = [], end = s.indexOf('class="job_pager"', at); let future = 0;
  for (const p of s.slice(at, end < 0 ? s.length : end).split(/(?=<a aria-label=")/).slice(1)) {
    const id = /href="\/jobs\/(\d+)"/.exec(p)?.[1], title = plain(/class="name">([\s\S]*?)<\/span>/.exec(p)?.[1]); if (!id || !title) continue; if (/class="future"/.test(p)) { future++; continue; }
    const place = careerPlugPlace(/Location:<\/span>([\s\S]*?)<\/div>/.exec(p)?.[1]); jobs.push({ id, title, department: null, posted: day(/Post Date:<\/span>([\s\S]*?)<\/div>/.exec(p)?.[1]), name, url: `https://${host}/jobs/${id}`, places: place ? [place] : [] });
  }
  return { jobs, last: Math.max(1, ...[...s.matchAll(/Go to page: (\d+)/g)].map(m => Number(m[1]))), future, empty: false };
}
/** The page of an employer's only job. */
export function careerPlugOne(html, host, url) {
  const id = /\/jobs\/(\d+)/.exec(String(url ?? ''))?.[1]; const raw = /<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/.exec(String(html ?? ''))?.[1]; if (!id || !raw) return null; let j; try { j = JSON.parse(raw); } catch { return null; }
  if (j?.['@type'] !== 'JobPosting' || !j.title) return null; const a = [j.jobLocation ?? []].flat()[0]?.address ?? {}; const place = [a.addressLocality, a.addressRegion, a.addressCountry === 'CA' ? 'Canada' : null].filter(Boolean).join(', ');
  return { id, title: plain(j.title), department: null, posted: j.datePosted ?? null, name: plain(j.hiringOrganization?.name) || null, url: `https://${host}/jobs/${id}`, places: place ? [place] : [] };
}

/** The whole employer: { jobs, declared_total, partial? }. */
export async function readCareerPlugBoard(url, token, c, fetchText, { pause = async () => {}, late = () => false } = {}) {
  const bump = (k, n = 1) => { c[k] = (c[k] || 0) + n; }; const host = new URL(url).hostname; const ok = r => r.status === 200 && r.robots !== 'disallowed' && typeof r.text === 'string';
  const first = await fetchText(url); if (!ok(first)) return first; if (/\/user\/sign_in/.test(first.final_url ?? '')) return { status: 404, error: 'the employer has no job page any more' };
  const one = careerPlugOne(first.text, host, first.final_url); if (one) { bump('careerplug_single'); return { status: 200, data: { jobs: [one], declared_total: 1 } }; }
  const a = careerPlugPage(first.text, host); if (!a) return { status: 200, data: null, error: 'the page is no list of this system and does not say that there is no job' };
  const found = new Map(a.jobs.map(j => [j.id, j])); let future = a.future, whole = true;
  for (let p = 2; p <= a.last; p++) {
    if (late()) { bump('careerplug_cut'); whole = false; break; }
    await pause(); bump('careerplug_pages'); const r = await fetchText(`${url}?page=${p}`); const q = ok(r) ? careerPlugPage(r.text, host) : null; if (!q || (!q.jobs.length && !q.future)) { bump('careerplug_page_failed'); whole = false; if ([403, 429].includes(r.status)) break; continue; }
    for (const j of q.jobs) if (!found.has(j.id)) found.set(j.id, j); future += q.future;
  }
  if (future) bump('careerplug_future', future); return { status: 200, data: { jobs: [...found.values()], declared_total: found.size, ...(whole ? {} : { partial: true }) } };
}

/** The employers with a job page in five months of Common Crawl's public address index (May to December 2026). */
export const CAREERPLUG_BOARDS = Object.freeze(`
9round-1st-avenue-coralville 9round-colorado-springs 9round-laurel 9round-rancho-santa-margarita 9round-washington 9round-wellington a-l-m-building-supply alphagraphics-careers
american-family-care-careers ampera-inc annettes-corral-llc-dba-golden-corral anytime-fitness-929344 anytimefitness-027669 aussie-pet-mobile-east-memphis ayscareers beef-o-bradys-careers
bestpack bodyrok-careers budget-blinds-careers cci-careers chads-coalition-for-mental-health chessmith chick-fil-a-dedham chick-fil-a-woodbury chick-fil-a-yoder-plaza comforcare-careerdays
comforcarecareers d1-training-careers daisy-co-careers damariscotta-hardware demetrius-barbee-insurance-agency-inc diesel-barbershop-careers do-it-best-careers dreaming-out-loud-inc
efkcareers ellie-careers energy-fitness everline-coatings-college-station-waco farris-wholesale fastest-labs-careers fastsigns-110301 fastsigns-16501 fastsigns-180704 fastsigns-270201
fastsigns-330501 fastsigns-390401 fastsigns-512001 fastsigns-65001 fastsigns-careers fitness-formula-clubs-ffc foster-plumbing-and-heating-inc furniture-medic-canada-careers
generator-supercenter-careers german-school-chicago-nfp goldfish-careers goldfish-swim-school-arlington-heights goldfish-swim-school-brookline goldfish-swim-school-oak-creek
goldfish-swim-school-wexford good-feet-store-careers gymguyz-careers handandstonecareers hole-in-the-wall-careers housemaster-careers i9-sports-careers i9-sports-greater-columbus-ga
iicrc-careers insuracademy jackson-hewitt-1689 jackson-hewitt-careers jackson-hewitt-coo-careers jasonflischel jewish-federation-of-middlesex-monmouth kaskaid-careers
kelli-swart-insurance-agency-inc kenosrestaurant kidstrong-kleinburg kitchen-guard-careers lash-lounge-careers learning-my-way-montessori lil-kickers-careers lilian-lumber-co-home-center
little-gym-careers livesayismyagent lola-beans-careers maid-brigade-capitol-region maid-brigade-careers mathnasium-careers mega-group-careers millicare-careers miracle-method-careers
modern-mechanical-systems-inc newlife-mission nino-salvaggio obermeier-hardware-and-rental octaviussmith omaha-school-of-music-and-dance one-you-love-careers orangetheory-franchise-0279
paul-davis-restoration-of-north-florida paymax-holdings-llc pdr-of-greater-rochester-ny pdr-of-mid-michigan pdr-of-santa-clarita-ca pdrr-of-lancaster-and-lebanon-counties
pdrr-of-north-atlanta penrose-associates-physical-therapy perkins-careers pf-fittonclubs pf-rondinonegroup pip-careers postnet-careers premier-academy-walnut-inc public-justice-center
puroclean puroclean-western-reserve randolph-hardware rosatis-pizza-careers rpmcareers sack-lumber-company saullopez-1 servicemaster-chesapeake servicemaster-clean-careers
servicemaster-restore-usa-careers servicenet servpro-adamstown-mohnton servpro-anniston servpro-ardnos-inc-gisib-inc servpro-ascension-parish-east-baton-rouge
servpro-bear-new-castle-upper-darby servpro-beckley servpro-bordentown-pemberton servpro-brandon-north-riverview servpro-buffalo-grove-lake-zurich servpro-camarillo
servpro-cape-girardeau-scott-counties servpro-careers servpro-carteret-east-onslow-counties servpro-central-honolulu-kailua servpro-chambersburg servpro-conway-faulkner-counties
servpro-danbury-ridgefield servpro-des-moines-nw servpro-disaster-restoration-services-inc servpro-dunedin-palm-harbor-south servpro-dyersburg-union-city-llc servpro-frankfort
servpro-franklin-county-1 servpro-geauga-county servpro-grand-traverse-area servpro-hattiesburg servpro-haverhill-newburyport servpro-helena-great-falls
servpro-henrico-county-richmond-tri-cities-plus-chesterfield servpro-howell-wall servpro-kingsport-bristol servpro-kingston-pittston-city-wyoming-county servpro-lake-county
servpro-leavens-enterprises-inc servpro-lodi servpro-manahawkin servpro-manistee-ludington-cadillac servpro-mcguire-enterprises-llc servpro-miami-beach servpro-montrose-telluride
servpro-morton-grove-east-niles servpro-ne-albuquerque servpro-newington-central-hartford servpro-north-bethesda-aspen-hill-rossmoor servpro-north-deschutes-crook-jefferson-counties-bend
servpro-northeast-wichita servpro-northwest-charlotte servpro-northwest-wichita servpro-norwich-windham-county servpro-oak-park-ferndale servpro-of-columbia-montour---sullivan-counties
servpro-omaha-southwest servpro-panthersville servpro-rocky-mount servpro-s-nashville-e-nashville-madison-goodlettsville servpro-streamwood-bartlett-west-chicago-city-kendall-county
servpro-vero-beach servpro-wright-county sharkeys-plano sir-grout-careers soccer-shots-memphis soccershots-southeastpa soccershots-twin-cities soleil-tans sparkle-squad-of--miami
sparkle-squad-of-dublin-powell-westerville statefarm-kyle-tx steri-clean-careers stillwater-building-center-inc team-tutor teamlogic-it-careers the-cleaning-authority-ann-arbor
the-cleaning-authority-austin the-cleaning-authority-bellevue the-cleaning-authority-birmingham the-colson-center-for-christian-world-view the-goddard-school-of-aberdeen-md
the-goddard-school-of-allen-east-tx the-goddard-school-of-annapolis-parole-md the-goddard-school-of-asheville-biltmore-lake-nc the-goddard-school-of-avon-oh
the-goddard-school-of-baltimore-locust-point-md the-goddard-school-of-basking-ridge-warren-nj the-goddard-school-of-beavercreek-oh the-goddard-school-of-bedford-ma
the-goddard-school-of-bentonville-ar the-goddard-school-of-bowie-md the-goddard-school-of-brentwood-ca the-goddard-school-of-broadview-heights-oh the-goddard-school-of-buffalo-grove-il
the-goddard-school-of-canton-hickory-flat-ga the-goddard-school-of-canton-prominence-point-ga the-goddard-school-of-carlisle-pa the-goddard-school-of-carmel-west-in
the-goddard-school-of-cedar-park-tx the-goddard-school-of-centennial-co the-goddard-school-of-centerville-oh the-goddard-school-of-chadds-ford-pa the-goddard-school-of-chagrin-falls-oh
the-goddard-school-of-chalfont-pa the-goddard-school-of-chamblee-brookhaven-ga the-goddard-school-of-chantilly-south-riding-va the-goddard-school-of-cherry-hill-nj
the-goddard-school-of-clinton-nj the-goddard-school-of-collegeville-pa the-goddard-school-of-concord-highland-creek-nc the-goddard-school-of-cumming-ga
the-goddard-school-of-doylestown-farm-lane-pa the-goddard-school-of-ellicott-city-md the-goddard-school-of-falls-church-va the-goddard-school-of-fenton-mo
the-goddard-school-of-florham-park-nj the-goddard-school-of-hamilton-robbinsville-nj the-goddard-school-of-land-olakes-fl the-goddard-school-of-loveland-oh the-goddard-school-of-simsbury-ct
the-goddard-school-of-suwanee-duluth-ga the-lash-lounge-westlake-crocker-park the-learning-experience-387 transmountain-corral-llc-dba-golden-corral tropical-smoothie-cafe ufc-gym-careers
uptowncheapskatecareers usa-insulation-careers vervichr visiting-angels-myrtle-beach
`.trim().split(/\s+/).map(t => `careerplug:${t}`));

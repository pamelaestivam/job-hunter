/**
 * site-map-sites.mjs: employers whose own career site has a map of every job and job data on each job's page, one line a site (2026-12-30).
 *
 * Found by the site-map search of the public repository (engine/market-job-maps.mjs, runs 52794030899 and 52799999948): it asked the career addresses public DNS names for their map and opened two
 * job pages of each. These are the ones the database held nowhere, or held fewer jobs of than the site lists; read by happydance-board.mjs like the other entries of NAMED_JOBS.
 * A job another board of the employer holds is left to that board (own-boards.mjs: by number, and by employer, title and town), so a line here never makes a second copy of a job with a known place.
 *
 * The last 29 came from the search of the 100,000 best-known names (run 52818266022, 2026-12-30). www.randstad.com stays out: its map names 97,409 pages and the older ones carry no job any more, so an
 * address there proves nothing; Randstad France is read only from the job data on each page.
 *
 * NOT here, on purpose: job boards and newspapers (clearancejobs, hh.ru, jobtarget, internshala and 150 more), investors' lists of other companies' jobs, and sites the database reads whole elsewhere
 * (REWE, Penny and toom under REWE Group; WTW on Oracle; Sutherland on SmartRecruiters; Kong on Ashby).
 *
 * A line is `host | employer | path of a job | where the map is (/sitemap.xml when it says nothing)`. In the path: {n} the job's number, {k} a number with letters before it (R5027476), {u} and {h} an
 * id that says nothing (the title is then on the page), {t} the title, {s} a name that is id and title in one, {x} a part that is skipped, {l} a language. The rest is a regular expression.
 */
const PARTS = { n: '(?<id>\\d+)', k: '(?<id>[A-Za-z]{0,6}-?\\d[A-Za-z0-9-]*)', u: '(?<id>[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})', h: '(?<id>[0-9a-f]{40})', t: '(?<title>[^/?]+?)', s: '(?<id>[^/?]{4,})', x: '[^/?]+', l: '(?:[a-z]{2}(?:-[A-Za-z]{2})?/)?' };

/** One line -> [host, entry of NAMED_JOBS]. */
export function siteOfLine(line) {
  const [host, name, path, index = '/sitemap.xml'] = line.split(/ \| /).map(s => s.trim());
  const job = new RegExp(`^${path.replace(/\{([a-z])\}/g, (_, k) => PARTS[k])}/?(?:\\?.*)?$`);
  return [host, { name, index, job, parts: 'any', ...(/\{[ts]\}/.test(path) ? { pages: 900 } : { pages: 1800, bare: true }) }];   // bare: a job is listed only once its page was opened, so more pages a run (Express: 10,633 jobs)
}

export const SITE_MAP_SITES = Object.freeze(Object.fromEntries(`
  www.shopify.com | Shopify | /careers/{t}_{u} | /careers/sitemap.xml
  www.sainsburys.jobs | Sainsbury's | /jobs/description/{n} | /job-sitemap.xml
  careers.aholddelhaize.com | Ahold Delhaize | /vacancy/{n}/{t} | /sitemap.vacancy.xml
  jobs.expresspros.com | Express Employment Professionals | /job/details\\?jobControlNum={n}
  jobs.drk.de | Deutsches Rotes Kreuz | /job-postings/{s} | /sitemap-job-postings.xml
  careers.epam.com | EPAM Systems | /en/vacancy/{t}-(?<id>blt[0-9a-z]+)_en | /sitemap.xml.gz
  jobs.papajohns.com | Papa Johns | /job/{n}/{t}
  nl.jobs.jumbo.com | Jumbo Supermarkten | /nl/vacature/{t}/(?<id>\\d+-\\d+) | /sitemap_index.xml
  careers.fresenius.com | Fresenius | /job-detail/{u}/{t}
  jobs.banfield.com | Banfield Pet Hospital | /job/{u} | /job-sitemap.xml
  jobs.obi.de | OBI | /jobs/{t}/{u}
  karriere.obi.ch | OBI Schweiz | /jobs/{t}/{u}
  talent.jeancoutu.com | Jean Coutu | /fr/jobs/{u}-{t}
  job.mts.ru | MTS | /vacancy/{n}
  karriere.johanniter.de | Johanniter | /job/{t}--{n}\\.html
  jobs.csl.com | CSL | /en/jobs/{t}-en-(?<id>r-\\d+)(?:-[a-z-]+)? | /sitemap
  karriere.tedi.com | TEDi | /jobs/{t}/{u}
  karriere.mueller.de | Müller Drogeriemarkt | /jobposting/{h} | /sitemap.xml.gz
  jobs.malteser.de | Malteser | /career/jobs/{t}-{n} | /career/sitemap.xml
  talent.bairesdev.com | BairesDev | /(?:en|pt|es)/(?:jobs|vagas|empleos)/{s}
  jobs.weismarkets.com | Weis Markets | /job-detail/{t}-(?<id>jr\\d+(?:-\\d+)?)
  jobs.rossmann.de | Rossmann | /stellenanzeige/{t}-{n}\\.html
  orange.jobs | Orange | /[a-z]{2}/[a-z]{2}/job/{k}/{t} | /gb/en/sitemap_index.xml
  careers.puregym.com | PureGym | /job/{n}
  jobs.hema.com | HEMA | /nl/vacatures/{t}-{n}
  jobs.devk.de | DEVK Versicherungen | /job/{n}-{t}
  www.renown.org | Renown Health | /careers/{n}-{t} | https://careers.renown.org/sitemap.xml
  career.anc.ua | ANC Pharmacy | /jobs/{t}-{u}
  careers.ballys.com | Bally's | /job/{x}/{x}/{x}/{x}/{x}/{t}/{u}
  jobs.unfi.com | UNFI | /job/{n}/{t}
  mjhs.jobs | MJHS Health System | /job/{n}/{t}
  jobs.druryhotels.com | Drury Hotels | /job/{k}/{t}
  careers.mainlinehealth.org | Main Line Health | /posting/{t}/(?<id>\\d[0-9A-Z]*) | /sitemap.php
  jobs.bg-kliniken.de | BG Kliniken | /jobposting/{h} | /sitemap.xml.gz
  karriere.barmeniagothaer.de | BarmeniaGothaer AG | /stellenmarkt/details/job/{s}
  karriere.geers.de | GEERS | /jobs/{t}/{u}
  jobs.targobank.de | TARGOBANK | /stellenangebote/{s} | /sitemap_index.xml
  careers.arnoldclark.com | Arnold Clark | /job/{t}-{n}\\.aspx
  careers.envistaco.com | Envista | /job/{t}-(?<id>r\\d+)
  careers.publicissapient.com | Publicis Sapient | /job-details/(?<id>\\d{4}-\\d+)-{t} | /careersJobDetailSitemap.xml
  careers.lennar.com | Lennar | /job/{n}/{t}
  jobs.helzberg.com | Helzberg Diamonds | /job/{n}/{t}
  jobs.weichert.com | Weichert | /job/{n}/{t}
  careers.psychobunny.com | Psycho Bunny | /job/{n}/{t}
  jobs.pizzaexpress.com | PizzaExpress | /job/{n}
  careers.tccd.edu | Tarrant County College | /jobs/{s}
  jobs.parkdeanresorts.co.uk | Parkdean Resorts | /jobs/{t}\\.{n}
  jobs.nytimes.com | The New York Times | /job/{t}-{n}
  careers.ineos.com | INEOS | /jobs/{n}/details
  karriere.adac.de | ADAC | /stellenanzeige/{t}-de-(?<id>j\\d+)\\.html
  www.jobs.dorsetcouncil.gov.uk | Dorset Council | /vacancies/{n}/{t}\\.html
  career.fpt.edu.vn | FPT Education | /job/detail/{n}
  careers.uniti.com | Uniti | /jobs/(?<id>\\d+-[a-z-]+) | /sitemap-jobs.xml
  career.bpost.be | bpost | /nl/vacature/(?:{x}/)?{t}/(?<id>(?:req)?\\d+)
  www.cegeka.com | Cegeka | /(?:nl-be/jobs/vacatures|en/[a-z]{2}/jobs/all-jobs)/{t}-{n}
  jobs.msg.group | msg group | /de/jobs/{n}/{t}
  jobs.haven.com | Haven | /job/{n}
  jobs.warnerhotels.co.uk | Warner Hotels | /job/{n}
  careers.centerparcs.co.uk | Center Parcs UK | /job/{n}
  careers.oxfordhealth.nhs.uk | Oxford Health NHS | /job/{n}
  careers.globaldata.com | GlobalData | /job/{n}
  careers.jollyes.co.uk | Jollyes | /job/{n}
  jobs.swindon.gov.uk | Swindon Borough Council | /job/{n}
  careers.farrow-ball.com | Farrow & Ball | /job/{n}
  karriere.power.no | POWER Norge | /job/{n}
  kolping.jobs | Kolping | /stellenangebote/{t}-{n}
  karriere.peek-cloppenburg.de | Peek & Cloppenburg | /jobs/job/{k}
  careers.mskcc.org | Memorial Sloan Kettering | /vacancies/{n}-{t}
  jobs.tum.de | Technische Universität München | /stellen/{n}-{t}
  careers.alzheimers.org.uk | Alzheimer's Society | /vacancies/{n}/{t}\\.html
  recruiting.fz-juelich.de | Forschungszentrum Jülich | /jobposting/{h} | /sitemap.xml.gz
  jobs.nelson.nl | Nelson Schoenen | /vacatures/{t}-{n}
  careers.sse.com | SSE | /jobs/{s}
  karriere.mlp.de | MLP | /job/view/{n}/{t}
  job.takko.com | Takko Fashion | /nl/jobs/{n}/{t}
  jobs.manchester.gov.uk | Manchester City Council | /vacancies/{n}/{t}\\.html
  careers.aholddelhaize.com | Ahold Delhaize | /vacancy/{n}/{t}
  jobs.selcobw.com | Selco Builders Warehouse | /job/{t}-{n}
  karriere.ukw.de | Universitätsklinikum Würzburg | /de/jobs/{n}/{t}
  www.jobs.tu-berlin.de | Technische Universität Berlin | /(?:en/job-postings|stellenausschreibungen)/{n}
  karriere.wirkaufendeinauto.de | wirkaufendeinauto.de | /jobs/{t}-{n}
  careers.autohero.com | Autohero | /{l}jobs/{t}-{n}
  jobs.interhyp.de | Interhyp | /jobs/{t}/{u}
  career.ggmgastro.com | GGM Gastro | /de/job/{n} | /api/sitemap.xml
  jobs.hunkemoller.de | Hunkemöller Deutschland | /de/stellenangebote/{t}-(?<id>jr\\d+)
  careers.aacc.edu | Anne Arundel Community College | /jobs/{s}
  careers.msci.com | MSCI | /job/{x}/{x}/{t}/(?<id>\\d{4}-\\d+)
  www.theworks.jobs | The Works | /jobs/{n}-{t}
  www.jobs.gla.ac.uk | University of Glasgow | /job/{t}-{n}
  careers.unitedway.org | United Way | /job/{t}-{n}
  careers.rituals.com | Rituals | /{l}jobs/{t}/{k} | /api/sitemap/
  careers.jack-wolfskin.com | Jack Wolfskin | /de/jobs/{n}
  job.2gis.ru | 2GIS | /vacancies/{x}/{n}
  jobs.npl.co.uk | National Physical Laboratory | /vacancies/{n}/{t}\\.html
  jobs.europapark.de | Europa-Park | /de/job/{s}
  karriere.witt-gruppe.eu | Witt-Gruppe | /job/{n}-{t}
  jobs.aurubis.com | Aurubis | /jobs/{t}/{u}
  careers.hmrc.gov.uk | HM Revenue and Customs | /jobs/{s}
  careers.aiven.io | Aiven | /openings/{n}
  jobs.schleupen.de | Schleupen | /jobposting/{h} | /sitemap.xml.gz
  careers.tapi.co.uk | Tapi Carpets | /job/{t}-{n}
  jobs.uni-rostock.de | Universität Rostock | /jobposting/{h} | /sitemap.xml.gz
  karriere.taylorwessing.com | Taylor Wessing Deutschland | /stellenangebote/{t}--{n} | /sitemap
  jobs.recanorm.de | RECA NORM | /stellenangebote/{t}--{n} | /sitemap
  jobs.brewdog.com | BrewDog | /vacancies/{n}/{t}\\.html
  karriere.hugendubel.de | Hugendubel | /jobposting/{h} | /sitemap.xml.gz
  jobs.dosenbach.ch | Dosenbach | /de/jobs/(?<id>docv[a-z]+-\\d+-\\d+)
  jobs.ochsnersport.ch | Ochsner Sport | /de/jobs/(?<id>docv[a-z]+-\\d+-\\d+)
  jobs.ruhr-uni-bochum.de | Ruhr-Universität Bochum | /jobposting/{h} | /sitemap.xml.gz
  karriere.aachen.de | Stadt Aachen | /stellenangebot/{k} | /sitemap_index.xml
  jobs.nord.com | NORD Drivesystems | /de/jobs/{n}/{t}
  careers.foxtons.co.uk | Foxtons | /vacancies/{n}/{t}\\.html
  jobs.thalia.at | Thalia Österreich | /jobs/{t}/{u}
  recruiting.furla.com | Furla | /jobs/{n}
  karriere.trier.de | Stadt Trier | /jobposting/{h} | /sitemap.xml.gz
  karriere.julius-kuehn.de | Julius Kühn-Institut | /jobposting/{h} | /sitemap.xml.gz
  careers.cellsignal.com | Cell Signaling Technology | /job/{t}/{x}/{n} | /jobs-sitemap.xml
  jobs.vietravel.com | Vietravel | /job/{t}\\.(?<id>[0-9a-f]{8})\\.html
  careers.fatface.com | FatFace | /job/{t}-{n}
  jobs.cookfood.net | COOK | /job/{t}-{n}
  careers.bol.com | bol | /(?:nl|en)/(?:vacatures|jobs)/{t}/{n} | /api/sitemap/
  careers.osborneclarke.com | Osborne Clarke | /vacancies/{n}/{t}\\.html
  jobs.smava.de | smava | /job/{s} | /sitemap_index.xml
  jobs.uni-jena.de | Friedrich-Schiller-Universität Jena | /jobposting/{h} | /sitemap.xml.gz
  karriere.uni-regensburg.de | Universität Regensburg | /jobposting/{h} | /sitemap.xml.gz
  jobs.helmholtz-muenchen.de | Helmholtz Munich | /jobposting/{h} | /sitemap.xml.gz
  jobs.hillingdon.gov.uk | London Borough of Hillingdon | /vacancies/{n}/{t}\\.html
  jobs.bhf.org.uk | British Heart Foundation | /vacancies/{n}/{t}\\.html
  karriere.rofu.de | ROFU Kinderland | /jobposting/{h} | /sitemap.xml.gz
  karriere.rostock.de | Hanse- und Universitätsstadt Rostock | /jobposting/{h} | /sitemap.xml.gz
  karriere.gelsenkirchen.de | Stadt Gelsenkirchen | /jobposting/{h} | /sitemap.xml.gz
  jobs.uni-hohenheim.de | Universität Hohenheim | /jobposting/{h} | /sitemap.xml.gz
  karriere.regioit.de | regio iT | /jobposting/{h} | /sitemap.xml.gz
  career.brax.com | BRAX | /(?:en|de)/(?:career|karriere)/{t}-de-(?<id>j\\d+)\\.html | /sitemap_index.xml
  karriere.varta-ag.com | VARTA | /jobposting/{h} | /sitemap.xml.gz
  jobs.tredy-fashion.de | TREDY | /jobposting/{h} | /sitemap.xml.gz
  karriere.hamm.de | Stadt Hamm | /jobposting/{h} | /sitemap.xml.gz
  jobs.ipgphotonics.com | IPG Photonics | /jobposting/{h} | /sitemap.xml.gz
  jobs.uni-kiel.de | Christian-Albrechts-Universität zu Kiel | /jobposting/{h} | /sitemap.xml.gz
  karriere.tiho-hannover.de | Tierärztliche Hochschule Hannover | /jobposting/{h} | /sitemap.xml.gz
  jobs.umw.edu | University of Mary Washington | /jobs/{s}
  karriere.bocholt.de | Stadt Bocholt | /jobposting/{h} | /sitemap.xml.gz
  karriere.reisenaktuell.com | Reisen Aktuell | /jobposting/{h} | /sitemap.xml.gz
  careers.eleks.com | ELEKS | /vacancies/{s} | /cpt_vacancies-sitemap.xml
  jobs.ethias.be | Ethias | /fr/jobs/internal/{u} | /fr/sitemaps-1-sitemap.xml
  webkul.com | Webkul | /jobs/{s} | /job_postings-sitemap.xml
  www.hitachienergy.com | Hitachi Energy | /careers/open-jobs/details/{k}
  gd.com | General Dynamics | /careers/{t}-(?<id>(?:rq)?(?:\\d{4}-)?\\d{3,})(?:-[a-z-]+)?-opportunity
  www.rheinmetall.com | Rheinmetall | /(?:de|en)/job/{t}/{n}
  www.assaabloy.com | ASSA ABLOY | /career/en/open-positions/job\\.{n}
  www.croix-rouge.fr | Croix-Rouge française | /jobs/{n}-{t} | /sitemap_index.xml
  www.bkw.com | BKW | /(?:de|en|fr|it)/jobs/{t}-{n}
  www.3ds.com | Dassault Systèmes | /careers/jobs/{t}-{n} | /sitemap/sitemap.xml
  www.skidata.com | SKIDATA | /jobs/career/{t}-{n}-[a-z]{2}_[a-z]{2}
  www.softbank.jp | SoftBank | /recruit/career/positions/detail/{n} | /-/media/sb/sjp/SitemapXML/sitemapindex.xml
  www.cam.ac.uk | University of Cambridge | /jobs/{t}-(?<id>[a-z]{2}\\d{4,})
  www.aok.de | AOK | /karriere/stellenangebote/{t}-(?<id>aok[a-z]*\\d+) | /karriere/sitemap.xml
  polisen.se | Polisen (Swedish Police Authority) | /jobb-och-utbildning/lediga-jobb/(?:\\d{4}/[^/]+|visma)/{s}
  talent.stjude.org | St. Jude Children's Research Hospital | /careers/JobDetail/{t}-(?<id>JR\\d+)/\\d+ | /careers/sitemap_index.xml
  www.aegon.com | Aegon | /careers/vacancies/{x}/(?<town>[^/]+)/{x}/{s}
  www.uwv.nl | UWV | /nl/werken-bij/vacatures/{x}/(?<town>[^/]+)/{x}/{t}/(?<id>a1W[0-9A-Za-z]+) | /nl/sitemap.xml
  www.uniklinik-freiburg.de | Universitätsklinikum Freiburg | /karriere/stellenangebote/ausschreibungen/detailansicht/job/{n}\\.html
  coralogix.com | Coralogix | /careers/co/[^/]+/(?<id>[0-9A-F]{2}\\.[0-9A-F]{3})/{t}/all | /careers/sitemap.xml
  www.spitzke.com | SPITZKE | /karriere/jobs/{s} | /sitemap_index.xml
  www.bergfreunde.de | Bergfreunde | /jobs/{s} | /jobs/sitemap.xml
  www.jobs.gla.ac.uk | University of Glasgow | /job/{t}-{n}
  jobs.miracosta.edu | MiraCosta College | /jobs/{s}
  jobs.le.ac.uk | University of Leicester | /vacancies/{n}/{t}\\.html
  jobs.bmstores.co.uk | B&M | /vacancies/{n}/{t}\\.html
  careers.nyra.com | New York Racing Association | /jobs/{s}
  careers.yamaha-motor.com | Yamaha Motor USA | /search/jobdetails/{t}/{u}
  www.randstad.fr | Randstad France | /emploi/(?<title>[^_/]+)_(?<town>[^_/]+)_(?<id>[^/]+) | /sitemaps/sitemap.xml
  www.asml.com | ASML | /en/careers/find-your-job/{t}-(?<id>j\\d{6,}) | /en/job_posting-sitemap.xml
  www.sparkasse.de | Sparkasse | /jobboerse/jobangebot/{t}-{n}\\.html
  jobs.nationalguard.com | Army National Guard | /job/{n}/{t}
`.trim().split('\n').map(siteOfLine)));

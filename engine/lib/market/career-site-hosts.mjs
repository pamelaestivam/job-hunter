/**
 * career-site-hosts.mjs: employers whose hiring system stands behind their own career address (2026-12-29). Data only; the token of such a board is the host.
 * Source: public DNS, run 52537532640 of engine/experiments/career-hosts.mjs (what `jobs.` and `careers.` of the million best-known domains point at; 3,049,996 names asked, 17,658 without
 * an answer), one address per employer where the alias names the employer. A few Phenom sites were read by hand. No list of these existed anywhere we may read, and an employer on its own
 * address was in no address index of ours: about nine in ten were new to the lake.
 */
import { SITE_MAP_SITES } from './site-map-sites.mjs';
const unpack = s => Object.freeze(s.trim().split(/\s+/));

export const PHENOM_HOSTS = unpack(`
  careers.aarons.com careers.mlaglobal.com careers.vontier.com www.hhccareers.org www.vcacareers.com www.jobs-ups.com jobs.thecignagroup.com www.pgcareers.com
  join.pmicareers.com
  www.kcecareers.com www.rgarecareers.com workwithus.circlek.com career.electroluxgroup.com hdsupply.jobs careers.evercommerce.com www.spinmastercareers.com careers.phenom.com
  careers.abb careers.cai.io
  www.yelp.careers www.careers.philips.com careers.nhl.com careers.toyota.com careers.honeywell.com careers.airasia.com careers.aircanada.com
  careers.hellofresh.com careers.hugoboss.com colescareers.com.au jobs.bmo.com careers.rtx.com www.airarabiagroupcareers.com careers.manulife.com
  jobs.kuehne-nagel.com www.careers.signify.com careers.justeattakeaway.com careers.umms.org careers.uth.tmc.edu careers.bakerhughes.com
  careers.venetianlasvegas.com careers.tiaa.org careers.wexinc.com careers.acrisure.com careers.gradyhealth.org careers.catalent.com
  careers.uofmhealthsparrow.org
  careers.marsh.com careers.michaels.com talent.lowes.com
  career.lanxess.com career.lpl.com careers.academy.com careers.actalentservices.com careers.activision.com careers.activisionblizzard.com careers.adobe.com
  careers.aflglobal.com careers.ageas.co.uk careers.akzonobel.com careers.alight.com careers.allianz.com careers.almo.com careers.amerch.com
  careers.amneal.com careers.angelbroking.com careers.antechdiagnostics.com careers.arrow.com careers.aspendental.com careers.associaonline.com
  careers.astoncarter.com careers.asurion.com careers.atco.com careers.athenahealth.com careers.atimaterials.com careers.atsginc.com careers.autonation.com
  careers.baptisthealth.net careers.basspro.com careers.bcg.com careers.beachbody.com careers.becomearoadie.com careers.bird.ca careers.birkenstock-group.com
  careers.bisontransport.com careers.blackbaud.com careers.blizzard.com careers.bloodcancerunited.org careers.bluecrossma.org careers.blueyonder.com
  careers.bonsecours.com careers.bose.com careers.brandsmartusa.com careers.breadfinancial.com careers.brevanhoward.com careers.brighthorizons.com
  careers.brooksrunning.com careers.browardhealth.org careers.brp.com careers.bsmhealth.org careers.butterball.com careers.cadilapharma.com
  careers.campbellsoupcompany.com careers.cargurus.com careers.cboe.com careers.cdphp.com careers.cencora.com careers.chenmed.com careers.chewy.com
  careers.childrensmn.org careers.choa.org careers.chop.edu careers.circle.com careers.cisco.com careers.clarivate.com careers.clearchoice.com
  careers.commercebank.com careers.commonwealthcare.org careers.conagrabrands.com careers.conduent.com careers.conehealth.com careers.conmed.com
  careers.convatec.com careers.corewellhealth.org careers.corning.com careers.coxhealth.com careers.crossoverhealth.com careers.crowe.com careers.csgi.com
  careers.cslplasma.com careers.cssd.ab.ca careers.daiichisankyo.us careers.dallascollege.edu careers.damacproperties.com careers.davita.com
  careers.deaconess.com careers.demonware.net careers.dennys.com careers.dfwairport.com careers.dhl.com careers.dollartree.com careers.drafthouse.com
  careers.drivenbrands.com careers.dtf.com careers.dukehealth.org careers.dupont.com careers.dutchbros.com careers.ecuhealth.org careers.eisai.com
  careers.elara.com careers.emdgroup.com careers.enbw.com careers.endurance.com careers.excellusbcbs.com careers.exemplarluxurygroup.com
  careers.express-scripts.com careers.exyte.net careers.familydollar.com careers.fcso.com careers.firstam.com careers.fiserv.com careers.fisglobal.com
  careers.fivebelow.com careers.fiveguys.com careers.flagstar.com careers.fleetfarm.com careers.flexjet.com careers.flooranddecor.com careers.fordcredit.com
  careers.fourseasons.com careers.franklintempleton.com careers.freddiemac.com careers.freddys.com careers.freedommortgage.com careers.frostbank.com
  careers.g42.ai careers.gannettfleming.com careers.geaerospace.com careers.gehealthcare.com careers.gene.com careers.genmab.com careers.givaudan.com
  careers.gpreinc.com careers.guidewellsource.com careers.hairclub.com careers.hanger.com careers.healius.com.au careers.hf.org careers.hibu.com
  careers.hikma.com careers.honda.com careers.hpe.com careers.hsfkramer.com careers.hubinternational.com careers.humana.com careers.iag.com.au careers.icf.com
  careers.idexx.com careers.idfcfirstbank.com careers.infinityward.com careers.itw.com careers.jakson.com careers.kainos.com careers.kalpataru.com
  careers.king.com careers.kohls.com careers.lafourchette.com careers.landolakesinc.com careers.lcmchealth.org careers.livanova.com careers.maac.com
  careers.maaden.com careers.macegroup.com careers.magellanhealth.com careers.majidalfuttaim.com careers.marriottvacationsworldwide.com careers.mars.com
  careers.marutisuzuki.com careers.mastercard.com careers.mastercardfdn.org careers.maurices.com careers.mccain.com careers.merakey.org careers.merckgroup.com
  careers.mercy.com careers.merzaesthetics.com careers.miami.edu careers.mistercarwash.com careers.miterbrands.com careers.mitre.org careers.mmc.com
  careers.mobilitasinsurance.com careers.molsoncoors.com careers.msccruises.com careers.muhealth.org careers.napaanesthesia.com careers.nationalacademies.org
  careers.nba.com careers.netze-bw.de careers.niagarawater.com careers.novitas-solutions.com careers.nttdata.com careers.nyp.org careers.octapharmaplasma.com
  careers.omers.com careers.omnicable.com careers.onelifefitness.com careers.onelineage.com careers.opentext.com careers.oreillyauto.com
  careers.oshkoshcorp.com careers.pacificlife.com careers.panerabread.com careers.paysbig.com careers.pentair.com careers.pg.com.cn careers.pihhealth.org
  careers.pnc.com careers.pods.com careers.ppg.com careers.primetals.com careers.pruitthealth.com careers.pvh.com careers.pyebarkerfs.com
  careers.pyramidglobal.com careers.qbe.com careers.qnityelectronics.com careers.qtsdatacenters.com careers.quest-global.com careers.radian.com
  careers.rallyhouse.com careers.ravensoftware.com careers.rbi.com careers.regions.com careers.roberthalf.com careers.roche.com careers.royalenfield.com
  careers.royalmailgroup.com careers.rsfh.com careers.rti-inc.com careers.runnings.com careers.sargento.com careers.scopely.com careers.seattlechildrens.org
  careers.serco-na.com careers.serco.com careers.shawinc.com careers.shutterstock.com careers.siemens-healthineers.com careers.siennaliving.ca
  careers.skechers.com careers.sledgehammergames.com careers.sleepnumber.com careers.snowflake.com careers.sonepar-us.com careers.sonesta.com
  careers.sonova.com careers.southstatebank.com careers.southwestair.com careers.sparrow.org careers.spartanburgregional.com careers.stanfordhealthcare.org
  careers.statestreet.com careers.stcharleshealthcare.org careers.steris.com careers.straumann.com careers.sunrise.ch careers.sweetwater.com
  careers.synovus.com careers.takeaway.com careers.tateandlyle.com careers.tdsynnex.com careers.teksystems.com careers.tessolve.com careers.thalesgroup.com
  careers.thedacare.org careers.therealreal.com careers.thorntontomasetti.com careers.tii.ae careers.titan.in careers.tnc.org careers.tracintermodal.com
  careers.tranetechnologies.com careers.treyarch.com careers.trinzic.com careers.truist.com careers.tuftsmedicine.org careers.uabmedicine.org careers.ubc.com
  careers.ucb.com careers.united.com careers.unum.co.uk careers.usbank.com careers.usfoods.com careers.usventure.com careers.uvahealth.org careers.vallen.com
  careers.varsitybrands.com careers.vcuhealth.org careers.verisure.com careers.veritiv.com careers.veritivcorp.com careers.versuni.com careers.viega.com
  careers.viliving.com careers.vituity.com careers.wasteconnections.com careers.wawa.com careers.wbd.com careers.welbehealth.com careers.wellnow.com
  careers.wellstar.org careers.whataburger.com careers.wmchealth.org careers.xoriant.com careers.yale.edu careers.zelis.com careers.zenimax.com
  careers.zimmerbiomet.com jobs.aarons.com jobs.accor.com jobs.adnoc.ae jobs.advanceautoparts.com jobs.aerotek.com jobs.agnicoeagle.com jobs.applied.com
  jobs.ardaghgroup.com jobs.arla.com jobs.ascension.org jobs.baesystems.com jobs.battelle.org jobs.bechtel.com jobs.bell.ca jobs.bnsf.com jobs.broadsoft.com
  jobs.bswhealth.com jobs.bureauveritas.com jobs.carilionclinic.org jobs.centracare.com jobs.centurylink.com jobs.cigna.com jobs.cincinnatichildrens.org
  jobs.conagra.com jobs.conduent.com jobs.corecivic.com jobs.cvshealth.com jobs.danaher.com jobs.delhaize.be jobs.desertfinancial.com jobs.ebayinc.com
  jobs.ecolab.com jobs.fleetfarm.com jobs.franciscanhealth.org jobs.froedtert.com jobs.gianteagle.com jobs.gsk.com jobs.hanes.com jobs.hilton.com.cn
  jobs.jacksonhealth.org jobs.johnsonville.com jobs.kerry.com jobs.kwiktrip.com jobs.lifetime.life jobs.lifetimefitness.com jobs.luriechildrens.org
  jobs.masco.com jobs.medcor.com jobs.memorialhermann.org jobs.merck.com jobs.microfocus.com jobs.mom365.com jobs.msd.com jobs.newbalance.com jobs.newmont.com
  jobs.organon.com jobs.pfchangs.com jobs.pihhealth.org jobs.pridestaff.com jobs.proximus.com jobs.pwc.co.uk jobs.pwc.de jobs.pwc.nl jobs.rbc.com
  jobs.republicservices.com jobs.royalmailgroup.com jobs.shamrockfoods.com jobs.sprouts.com jobs.ssmhealth.com jobs.sterbc.com jobs.summitracing.com
  jobs.sutterhealth.org jobs.swagelok.com jobs.thermofisher.com jobs.tjx.com jobs.trinity-health.org jobs.ventia.com jobs.veralto.com jobs.virginia.edu
  jobs.vistra.com jobs.vwr.com jobs.wkkellogg.com join.capgemini.com join.disneycareers.com karriere.dhl.de recruiting.mdlz.com www.jobs.abbott`);

export const SUCCESSFACTORS_HOSTS = unpack(`
  careers-americas.kia.com workforindiana.in.gov dr.jobs.hr.cloud.sap careers.pamediagroup.com seagatecareers.com jobs.cmacgm-group.com recruitment.jetsmart.net www.jobs.atlascopcogroup.com mycareer.officeworks.com.au carreiras.copel.com cityoflondon.jobs.hr.cloud.sap emploi.hydroquebec.com jobs.mahindracareers.com jobs-emplois.ottawa.ca jobs.plattnerfoundation.org careers.ebscoind.com jobs.puig.com werkenbij.portofrotterdam.com talento.carrerasenred.com isuzu-g-recruit.isuzu.co.jp pghrc-career.bangkokair.com www.careers.zurich.com claroquetequeremos.claropr.com careers.centralgroup.com www.intasaccordcareers.com jobs.trabajaenmabe.com careers.bauschlomb.com aldogroup.jobs.hr.cloud.sap careers.pestanagroup.com jobs.lcred.net emplois.geneve-aeroport.ch
  up.jobs www.tractorsupply.careers www.jaguarlandrovercareers.com
  basf.jobs jobs.teradyne.com careers.northeastgrocery.com
  jobdetails.nestle.com
  careers.ovhcloud.com careers.ryanair.com jobs.aa.com jobs.tfl.gov.uk jobs.fu-berlin.de jobs.kaufland.de career.1and1.org
  careers.illinois.gov illinois.jobs2web.com careers.ioh.co.id jobs.uoguelph.ca careers.uoguelph.ca 
  career.kotsovolos.gr karriere-muenchen.jobs.hr.cloud.sap jobs.iadb.org jobs.boehringer-ingelheim.com jobsearch.createyourowncareer.com careers.bhp.com
  careers.hidglobal.com careers.deutsche-boerse.com careers.postoffice.co.uk karriere.post.at www.rehau.jobs careers.asianpaints.com
  careers.mfemediaforeurope.com www.dentsplysirona.com careers.octave.com careers.hkexpress.com www.careers.canadalife.com careers.jlr.com
  careers.virgingalactic.com careers.gates.com careers.criver.com jobs.gent.be careers.kwsp.gov.my career.thailandpost.co.th karriere.hofer.at jobs.epson.eu
  www.mann-hummel.com jobs.arkema.com www.tsbcareers.co.uk careers.univarsolutions.com jobs.fluvius.be careers.adama.com
  careers.indragroup.com careers.daltile.com careers.jameshardie.com jobs.sealedair.com kiewitcareers.kiewit.com careers.frieslandcampina.com careers.hkpc.org
  careers.hoag.org jobs.helmholtz-berlin.de careers.xlsmart.co.id jobs.galp.com careers.sunpharma.com karriere.mh-hannover.de karriere.mhh.de 
  careers.asmodee.com career.sonepar.com ministrycareers.education.govt.nz jobs.swissport.com jobs.ausnetservices.com.au jobs.bce.ca careers.cpp.canon
  karriere.cpp.canon careers.manoloblahnik.com careers.newellbrands.com careers.puig.com careers.nhghealth.com.sg careers.i-car.com
  careers.lexhealth.com www.pilatus-aircraft.com jobs.chsinc.com careers.tuigroup.com www.tdcx.com careers.smrt.com.sg careers.digitalecosystem.az jobs.swk.de
  careers.pttep.com www.nestlejobs.com careers.femsa.com
  jobs.vista.com jobs.postfinance.ch careers.qatarenergylng.qa careers.theredsea.sa jobs.pan-american-energy.com careers.geistlich.com
  apply.action.com apply.dadeschools.net apply.mottmac.com
  career.airserbia.com career.chowtaifook.com career.dat.de career.deutsche-boerse.com career.deutz.com career.emart.com career.enercon.de career.fanuc.eu
  career.ita-airways.com career.karlstorz.com career.krones.com career.nexans.com career.one-line.com career.palfinger.com career.rosenberger.com
  career.skf.com career.sostrenegrene.com career.witglobal.net careers.1.me careers.247.ai careers.a-star.edu.sg careers.aboitizpower.com
  careers.abports.co.uk careers.acaglobal.com careers.acco.com careers.acer.com careers.acer.org careers.acg-world.com careers.activant.com
  careers.acuityinc.com careers.acwapower.com careers.adbsafegate.com careers.adnovum.com careers.aflac.com careers.agcocorp.com careers.agfa.com
  careers.aglc.ca careers.agthia.com careers.airindia.com careers.akerbp.com careers.alansariexchange.com careers.alhatab.com.sa careers.alj.com
  careers.allegro.eu careers.alliancebank.com.my careers.allnex.com careers.allseas.com careers.allstate.com careers.alpha.gr careers.alpharushealth.org
  careers.also.com careers.altri.pt careers.altria.com careers.amey.co.uk careers.amrest.eu careers.amrize.com careers.ananda.co.th careers.andritz.com
  careers.angeliniindustries.com careers.anglogoldashanti.com careers.ansto.gov.au careers.anz.com careers.aofoundation.org careers.ap.org
  careers.apachecorp.com careers.apextoolgroup.com careers.apgroup.com careers.apotex.com careers.aps.com careers.aramex.com careers.arcacontal.com
  careers.ardaghgroup.com careers.arisglobal.com careers.aristongroup.com careers.arthrex.com careers.aryzta.com careers.asiaworld-expo.com
  careers.astellas.com careers.astri.org careers.aucklandcouncil.govt.nz careers.auroramj.com careers.austin.org.au careers.australianunity.com.au
  careers.autoneum.com careers.avanos.com careers.avaya.com careers.avoltaworld.com careers.axiata.com careers.b2gold.com careers.bachem.com
  careers.bajajauto.com careers.bajajelectricals.com careers.bajajlife.com careers.bancobpi.pt careers.bankfirst.com.au careers.bankislam.com.my
  careers.bankofcanada.ca careers.bankofireland.com careers.bankwithunited.com careers.banpu.com careers.banquemisr.com careers.barrenjoey.com
  careers.bartonmalow.com careers.basco.com careers.basinelectric.com careers.bbc.co.uk careers.bclc.com careers.bcx.co.za careers.beachenergy.com.au
  careers.belden.com careers.bendigobank.com.au careers.bentleymotors.com careers.bern.ch careers.bfa.ao careers.bic.com careers.bintg.com careers.biocon.com
  careers.bkt.com.al careers.blood.ca careers.bluetriton.com careers.bne.catholic.edu.au careers.boi.org.il careers.bonfiglioli.com careers.borderstates.com
  careers.borealisgroup.com careers.borusan.com careers.bouygues-construction.com careers.bouyguestelecom.fr careers.brampton.ca careers.brandix.com
  careers.breitling.com careers.bridgestone-emea.com careers.brightstarlottery.com careers.britvic.com careers.browardschools.com careers.bsp.gov.ph
  careers.bsrm.com careers.burckhardtcompression.com careers.bureauveritas.com careers.bv.com careers.bwxt.com careers.byjus.com careers.caa.co.uk
  careers.cadentgas.com careers.caldic.com careers.calportland.com careers.camparigroup.com careers.canon.com.au careers.canyon.com careers.capgemini.com
  careers.capitecbank.co.za careers.carlsberg.com careers.carris.pt careers.caw-al.gov careers.cbh.com.au careers.cdg.co.th careers.cdmig.com
  careers.cegal.com careers.celerosft.com careers.celestica.com careers.centerpointenergy.com careers.ceu.edu careers.cewa.edu.au careers.chandra-asri.com
  careers.charlottepipe.com careers.cheneybrothers.com careers.chg-meridian.com careers.chiesi.com careers.chobani.com careers.chsinc.com careers.cintas.com
  careers.cipla.com careers.citgo.com careers.citybeach.com careers.cityfootballgroup.com careers.cityofadelaide.com.au careers.clariant.com
  careers.clarksons.com careers.cmco.com careers.cmg.com careers.cmhc-schl.gc.ca careers.cmsdistribution.com careers.cn.ca careers.coastcapitalsavings.com
  careers.coats.com careers.cofcointernational.com careers.colesgroup.com.au careers.coloplast.com careers.consumersenergy.com careers.core42.ai
  careers.coskunoz.com.tr careers.coty.com careers.covalentlithium.com careers.cpf.gov.sg careers.cpr.ca careers.cpsenergy.com careers.cqu.edu.au
  careers.creative.gov.au careers.crif.com careers.ctscorp.com careers.curiumpharma.com careers.currys.co.uk careers.cybex-online.com careers.dachser.com
  careers.daiichisankyo.com careers.daikin.eu careers.danamon.co.id careers.dangote.com careers.datwyler.com careers.dconc.gov careers.dctabudhabi.ae
  careers.decjuba.com.au careers.dekra.com careers.deloitte.ca careers.demant.com careers.dentons.com careers.dentsplysirona.com careers.dfs.com
  careers.dhigroup.com careers.digicelgroup.com careers.digicelpacific.com careers.discovery.co.za careers.dmartindia.com careers.dmu.ac.uk careers.dolby.com
  careers.dominionenergy.com careers.dompe.com careers.dteenergy.com careers.duagon.com careers.dufry.com careers.duke.edu careers.dwrcymru.com
  careers.eahli.com careers.easternhealth.org.au careers.ebz-group.com careers.eccbc.com careers.ecssr.ae careers.edag.com careers.edgegroup.ae
  careers.edgewell.com careers.edmonton.ca careers.edrington.com careers.eg.group careers.egger.com careers.eitfood.eu careers.ejendals.com
  careers.elarabygroup.com careers.eldoradogold.com careers.electranet.com.au careers.electrocomponents.com careers.elementsolutionsinc.com
  careers.emergentbiosolutions.com careers.endeavourenergy.com.au careers.endress.com careers.energysolutions.com careers.englewoodhealth.org careers.enoc.com
  careers.epa.vic.gov.au careers.epfl.ch careers.equinoxgold.com careers.esb.ie careers.esri.ca careers.essilorluxottica.com careers.esteve.com
  careers.etexgroup.com careers.etihadwe.ae careers.eurobank.gr careers.eutelsat.com careers.evidentscientific.com careers.executivecentre.com
  careers.experion.co careers.ey.com careers.fareast.com.sg careers.farmasi.com careers.fauji.org.pk careers.faurecia.com careers.fcsamerica.com
  careers.fifa.com careers.fineos.com careers.firstmajestic.com careers.firstsource.com careers.fitch.group careers.flightsafety.com careers.flintgrp.com
  careers.flowersfoods.com careers.foodtravelexperts.com careers.fortisbc.com careers.fphcare.com careers.frasersproperty.com careers.fressnapf-maxizoo.com
  careers.fuelcellenergy.com careers.fuh.care careers.galaxyentertainment.com careers.gallo.com careers.garney.com careers.gatewayfoundation.org
  careers.gdels.com careers.gedeonrichter.com careers.geely.com careers.geidea.net careers.gentherm.com careers.geoscience.org.za careers.getinge.com
  careers.geze.com careers.gi-de.com careers.gibsonenergy.com careers.gic.com.sg careers.gilat.com careers.gknaerospace.com careers.glanbia.com
  careers.glencorecopper.com careers.globalindustrial.com careers.gloucestershire.gov.uk careers.gmrgroup.in careers.goldfields.com careers.goodstart.org.au
  careers.gov.je careers.goyard.com careers.gpt.com.au careers.gradiant.com careers.greenp.com careers.greenworkstools.com careers.grobgroup.com
  careers.groupe-rocher.com careers.gruma.com careers.grunenthal.com careers.gruppocap.it careers.gudel.com careers.guerbet.com careers.gwclogistics.com
  careers.habtoormotors.com careers.haeco.com careers.hafele.com careers.hafeleindia.com careers.hallmark.co.uk careers.halton.ca careers.hanglung.com
  careers.hartmann.info careers.hauserwirth.com careers.hawaiianelectric.com careers.haworth.com careers.hcltech.com careers.hearing.com.au
  careers.heliostowers.com careers.helsana.ch careers.henselphelps.com careers.hexagon.com careers.hexion.com careers.hfsinclair.com careers.hiab.com
  careers.hipra.com careers.hkjc.com careers.hkstp.org careers.hmhco.com careers.hoerbiger.com careers.holcimgroup.com careers.hubbell.com careers.huber.com
  careers.hubersuhner.com careers.hudbayminerals.com careers.huntingtoningalls.com careers.hypertherm.com careers.hyundai.co.in careers.hyundai.com.au
  careers.iba-worldwide.com careers.icbc.com careers.icicisecurities.com careers.icrc.org careers.ictsi.com careers.idemia.com careers.idhcorp.com
  careers.idsmed.com careers.ieso.ca careers.igtsolutions.com careers.ihcltata.com careers.imagroup.com careers.inchcape.com careers.indegene.com
  careers.internationalsos.com careers.intrepidtravel.com careers.ipaustralia.gov.au careers.irco.com careers.irdeto.com careers.irpc.co.th
  careers.irvinecompany.com careers.isdb.org careers.ivoclar.com careers.jenoptik.com careers.jeronimomartins.com careers.jetblue.com careers.jhah.com
  careers.jkcement.com careers.johncockerill.com careers.johnsonville.com careers.joysonsafety.com careers.jsw.in careers.jubileeinsurance.com
  careers.jungheinrich.com careers.kaercher.com careers.kaeser.com careers.kanavto.ru careers.kapsarc.org careers.kaust.edu.sa careers.kbc-group.com
  careers.ke.com.pk careers.kemira.com careers.keolis.com careers.keyence.com careers.kingstrust.org.uk careers.kio.tech careers.kiwirail.co.nz
  careers.kkpfg.com careers.knapp.com careers.knorr-bremse.com careers.kodak.com careers.kofc.org careers.komatsu.com.au careers.kpfilms.com careers.ksat.no
  careers.kuehne-nagel.com careers.kurita-water.com careers.landisgyr.com careers.langan.com careers.lasportiva.com careers.latecoere.aero careers.lausd.org
  careers.lectra.com careers.leggett.com careers.leonardodrs.com careers.leroyseafood.com careers.liebherr.com careers.lifeblood.com.au
  careers.lightsourcebp.com careers.lindsay.com careers.lindstromgroup.com careers.linkreit.com careers.lkqeurope.com careers.loeb.com careers.london.ca
  careers.londonhydro.com careers.ltm.com careers.luberef.com careers.lukb.ch careers.luluretail.com careers.luminousindia.com careers.lupin.com
  careers.luvegroup.com careers.lyondellbasell.com careers.macgregor.com careers.magairports.com careers.magrabi.com careers.mahle.com
  careers.malaysiaairports.com.my careers.mann-hummel.com careers.mannington.com careers.marathonpetroleum.com careers.mascot.dk careers.mastek.com
  careers.matarat.com.sa careers.mativ.com careers.matw.com careers.maxeon.com careers.maxlifeinsurance.com careers.maya.ph careers.mccormick.com
  careers.mcdonalds.com.hk careers.mci-group.com careers.mediamarktsaturn.com careers.mediaocean.com careers.mediclinic.com careers.melia.com
  careers.merivale.com careers.metcash.com careers.metlen.com careers.metrobank.com.ph careers.metso.com careers.mha.co.uk careers.milliken.com
  careers.miniclip.com careers.mnyl.com.mx careers.moc.gov.sa careers.modine.com careers.mofa.gov.ae careers.mofaic.gov.ae careers.moh.gr
  careers.mohawkind.com careers.molnlycke.com careers.monashhealth.org careers.mondigroup.com careers.mos.gov.sa careers.mota-engil.com careers.mpac.ca
  careers.mra.mw careers.msxi.com careers.muellergroup.com careers.multipharma.be careers.mvhealthsystem.org careers.myboost.co careers.mynslc.com
  careers.myworldline.com careers.nagel-group.com careers.namirial.com careers.naos.com careers.nationalgridus.com careers.nbf.ae careers.nbu.uz
  careers.nch.com careers.nec.com careers.nemak.com careers.nemetschek.com careers.nesmapartners.com careers.nets.com.sg careers.nexeoplastics.com
  careers.nexus-ag.de careers.ngkntk.com careers.nibco.com careers.nicmar.ac.in careers.nitto.com careers.nlng.com careers.nomura.com careers.nordanglia.com
  careers.nordea.com careers.norquest.ca careers.novocure.com careers.novonordisk.com careers.nrgenergy.com careers.ntt.com.hk careers.nttdata-solutions.com
  careers.nus.edu.sg careers.nuvoco.com careers.nwnatural.com careers.nypa.gov careers.oc-proxy.com careers.octapharma.com careers.oeb.ca careers.oerlikon.com
  careers.ofi.com careers.ol.fr careers.ol.na careers.olamagri.com careers.olamgroup.com careers.olympusamerica.com careers.omron.com careers.omv.com
  careers.one.nz careers.ooredoo.com careers.opecfund.org careers.openfiber.it careers.optimizely.com careers.optos.com careers.oq.com careers.orafol.com
  careers.originenergy.com.au careers.orioncarbons.com careers.orkla.com careers.ormat.com careers.otb.net careers.oup.com careers.outokumpu.com
  careers.owenscorning.com careers.pacificorp.com careers.palawanpawnshop.com careers.paramount.com careers.parra.catholic.edu.au careers.patek.com
  careers.patrickind.com careers.paturnpike.com careers.paymaya.com careers.payu.in careers.pcl.com careers.pedders.com.au careers.pembina.com
  careers.penguinsolutions.com careers.pepco.eu careers.permasteelisagroup.com careers.perrigo.com careers.petermac.org careers.pge.com
  careers.philippineairlines.com careers.phillips66.com careers.phoenixgroup.eu careers.pilship.com careers.plancanada.ca careers.plasticomnium.com
  careers.polynt.com careers.popular.com careers.posadas.com careers.powercor.com.au careers.powerholding-intl.com careers.pplweb.com
  careers.premierfoods.co.uk careers.pricechopper.com careers.prinzhorngroup.com careers.provident.bank careers.prym.com careers.ps-idemia.com
  careers.pttgcgroup.com careers.purdue.edu careers.purolator.com careers.pwc.com careers.qinetiq.com careers.qorvo.com careers.quality-ai.com
  careers.quantumscape.com careers.queenslibrary.org careers.quiktrip.com careers.quintet.com careers.racv.com.au careers.radicigroup.com careers.raf.co.za
  careers.rak.ae careers.rch.org.au careers.reckitt.com careers.recordati.com careers.redseaglobal.com careers.reginapolice.ca careers.regionofwaterloo.ca
  careers.renew.com careers.responsive.io careers.rhimagnesita.com careers.rich.com careers.ricoh-americalatina.com careers.ricoh.com.hk
  careers.rimac-automobili.com careers.rina.org careers.rndc-usa.com careers.rogerscorp.com careers.ronesans.com careers.rosen-group.com careers.rosler.com
  careers.rossstores.com careers.rsgroup.com careers.rtl.com careers.ruag.com careers.ryansg.com careers.sabb.com careers.sama.gov.sa careers.sanmiguel.com.ph
  careers.sap.com careers.sappi.com careers.sasgroup.net careers.saskatoon.ca careers.sasref.com.sa careers.sats.com.sg careers.saudia.com careers.sbb.ch
  careers.sbmoffshore.com careers.schuelke.com careers.sedgwickcounty.org careers.seeburger.com careers.sefe.eu careers.semperitgroup.com
  careers.senecafoods.com careers.serrala.com careers.ses.com careers.severntrent.com careers.sfusd.edu careers.sgx.com careers.shiseido.com
  careers.shjmun.gov.ae careers.shyamsteel.com careers.siegwerk.com careers.sifytechnologies.com careers.simplot.com careers.singaporeair.com
  careers.singaporepools.com.sg careers.singaporetech.edu.sg careers.singhealth.com.sg careers.skyworksinc.com careers.smbcgroup.com careers.smud.org
  careers.smythstoys.com careers.snb.ch careers.snopud.com careers.snowyhydro.com.au careers.socar.com.tr careers.sofidel.com careers.softchoice.com
  careers.solutions.com.sa careers.solvay.com careers.somerset.gov.uk careers.sonepar.com careers.south32.net careers.southwire.com careers.spc.co.kr
  careers.specsavers.com careers.sph.com.sg careers.spx.com careers.srpnet.com careers.st-group.com careers.stadlerrail.com careers.stahl.com
  careers.starbucks.in careers.starhub.com careers.state.vt.us careers.staterbros.com careers.stc.com.sa careers.stengg.com careers.stericycle.com
  careers.sterlingandwilson.com careers.sthree.com careers.stradeanas.it careers.stratasys.com careers.subsea7.com careers.sumitomocorp.com
  careers.sunchemical.com careers.suncommunities.com careers.suntoryglobalspirits.com careers.supind.com careers.suss.edu.sg careers.sutd.edu.sg
  careers.swissre.com careers.syensqo.com careers.syncreon.com careers.syniti.com careers.sysmex-ap.com careers.tahakom.com careers.tal.sg
  careers.taronga.org.au careers.tasheer.com careers.tataconsumer.com careers.tataelectronics.com careers.tatamotors.com careers.tatapower.com
  careers.tataprojects.com careers.taulia.com careers.taylors.edu.my careers.tcp.com careers.te.com careers.tecan.com careers.techint.com
  careers.technipfmc.com careers.technogym.com careers.tecnicasreunidas.es careers.teleflex.com careers.telepass.com careers.telus.com careers.tenova.com
  careers.teradyne.com careers.terumobct.com careers.tescan.com careers.tgs.com careers.thailife.com careers.thebodyshop.com careers.thehersheycompany.com
  careers.thermaxglobal.com careers.thermh.org.au careers.thewomens.org.au careers.time.com.my careers.timepartner.com careers.timken.com
  careers.tkelevator.com careers.toagroup.com careers.togg.com.tr careers.tornos.com careers.toyota-asia.com careers.toyotabharat.com careers.trakindo.co.id
  careers.transgrid.com.au careers.transmountain.com careers.trespa.com careers.tridentindia.com careers.trilliumflow.com careers.triodos.com
  careers.triumphgroup.com careers.triviumpackaging.com careers.true.th careers.trulieve.com careers.tsg-hoffenheim.de careers.tshwane.gov.za careers.tsi.com
  careers.tu-berlin.de careers.tudelft.nl careers.tullowoil.com careers.turnerconstruction.com careers.twc.edu.hk careers.ufa.com careers.ugicorp.com
  careers.ukpowernetworks.co.uk careers.umicore.com careers.underarmour.com careers.unesco.org careers.uni-stuttgart.de careers.unibas.ch careers.unido.org
  careers.unilab.com.ph careers.uniqagroup.com careers.unitedutilities.com careers.universiteitleiden.nl careers.upl-ltd.com careers.vaisala.com
  careers.valiant.ch careers.vandemoortele.com careers.veeco.com careers.velora.ae careers.verano.com careers.veriangroup.com careers.vermont.gov
  careers.vestas.com careers.vetter-pharma.com careers.viacomcbs.com careers.viarail.ca careers.vicorpower.com careers.vikingcareers.com careers.vistra.com
  careers.vitra.com careers.vodafoneidea.com careers.wagner-group.com careers.walkersglobal.com careers.wartsila.com careers.wasl.ae careers.watco.com
  careers.weber.com careers.weberweb.com careers.wecenergygroup.com careers.welcomebreak.co.uk careers.wella.com careers.wellington.ca
  careers.westernmidstream.com careers.westernpower.com.au careers.westinghousenuclear.com careers.westpharma.com careers.willscot.com careers.winbond.com
  careers.winc.com.au careers.wipro.com careers.wizzair.com careers.wlu.ca careers.woodside.com.au careers.workjam.com careers.wrha.mb.ca careers.wuc.bw
  careers.wyndhamhotels.com careers.xlaxiata.co.id careers.yamaha-motor.eu careers.yash.com careers.yazaki.com careers.zatca.gov.sa careers.zespri.com
  careers.zimvie.com careers.ziprealty.com careers.zuehlke.com careers.zuelligpharma.com emplois.hydroquebec.com emplois.rogers.com emplois.uclouvain.be
  job.antwerpen.be job.eyekraft.ru job.gent.be job.pccw.com job.politi.dk job.post.ch job.rohde-schwarz.com job.schindler.com job.usz.ch jobs.aboca.com
  jobs.abtassociates.com jobs.abyat.com jobs.acea.it jobs.acolad.com jobs.aconso.com jobs.adastracorp.com jobs.adesso-group.com jobs.adidas-group.com
  jobs.admie.gr jobs.advanceamerica.net jobs.aebi-schmidt.com jobs.aeciworld.com jobs.aecon.com jobs.aegeanair.com jobs.aeon.co.th jobs.aib.ie jobs.aiib.org
  jobs.airarabiagroupcareers.com jobs.airnostrum.es jobs.airservicesaustralia.com jobs.akrapovic.com jobs.al-enterprise.com jobs.aldi-sued.de jobs.alfanar.com
  jobs.alfasigma.com jobs.all-for-one.com jobs.alliancedata.com jobs.almosafer.com jobs.alpiq.com jobs.alterdomus.com jobs.ambu.com jobs.ametek.com
  jobs.amfam.com jobs.ammann.com jobs.ampol.com.au jobs.amtrak.com jobs.amusnet.com jobs.amwater.com jobs.amway.com jobs.aosmith.com jobs.aptar.com
  jobs.aramine.com jobs.arapahoeco.gov jobs.arauco.com jobs.arburg.com jobs.arjo.com jobs.arlanxeo.com jobs.armstrong.com jobs.arthrex.com jobs.athlon.com
  jobs.atos.net jobs.ats.net jobs.atsautomation.com jobs.au.int jobs.ausgrid.com.au jobs.australianunity.com.au jobs.avianca.com jobs.avl.com
  jobs.babcockinternational.com jobs.ball.com jobs.bam.com jobs.barcelonactiva.cat jobs.barco.com jobs.barillagroup.com jobs.barry-callebaut.com
  jobs.bauerfeind.de jobs.bauermedia.com jobs.bayernlb.de jobs.bbraun.com jobs.bcdtravel.com jobs.bcf.ch jobs.bcm.edu jobs.bctransit.com jobs.bcv.ch
  jobs.bdo.de jobs.bechtle.com jobs.beeline-group.com jobs.bekaert.com jobs.belfius.be jobs.belgiantrain.be jobs.bhs-world.com jobs.bigdutchman.com
  jobs.bilfinger.com jobs.binder-world.com jobs.bintg.com jobs.biontech.com jobs.biontech.de jobs.birlasoft.com jobs.bitzer.de jobs.bmwgroup.com
  jobs.boardriders.com jobs.bokf.com jobs.bombardier.com jobs.bonduelle.com jobs.bostonscientific.com jobs.bourns.com jobs.brighthousefinancial.com
  jobs.brusselsairport.be jobs.bt.com jobs.btl.gov.il jobs.bull.com jobs.bundesdruckerei.de jobs.bundesumweltministerium.de jobs.bunge.com
  jobs.buschvacuum.com jobs.bwb.de jobs.bygma.dk jobs.caf.net jobs.canadalife.com jobs.canadapost.ca jobs.canfor.com jobs.capgemini.com jobs.cargill.com
  jobs.cargotec.com jobs.caritas-nah-am-naechsten.de jobs.cascades.com jobs.cassacentrale.it jobs.ceermotors.com jobs.ceetelcogroup.com jobs.cemex.com
  jobs.centralbedfordshire.gov.uk jobs.changiairport.com jobs.chargebee.com jobs.chartindustries.com jobs.churchilldowns.com jobs.cma-cgm.com jobs.cmc.com
  jobs.coebank.org jobs.colgate.com jobs.comet.tech jobs.commscope.com jobs.compassgroupcareers.com jobs.computacenter.com jobs.congatec.com
  jobs.constellium.com jobs.coop.ch jobs.coop.dk jobs.corbion.com jobs.cosentino.com jobs.cpchem.com jobs.cph.dk jobs.cpp.canon jobs.cppredir.net jobs.crh.com
  jobs.csiro.au jobs.dana.com jobs.danfoss.com jobs.danishcrown.com jobs.davey.com jobs.dawnfoods.com jobs.dayzim.com jobs.decathlon.co.uk jobs.deere.com
  jobs.delaware.pro jobs.delekus.com jobs.delijn.be jobs.deloitte.com.au jobs.deloitte.de jobs.delta.com jobs.denodo.com jobs.denora.com jobs.descartes.com
  jobs.dewatergroep.be jobs.dfinsolutions.com jobs.dfsco.com jobs.diasorin.com jobs.dkb.de jobs.dkms.de jobs.dksh.com jobs.dlapiper.com jobs.dlr.de
  jobs.doehler.com jobs.dolcegabbana.com jobs.dollarama.com jobs.domtar.com jobs.doosan.com jobs.dormakaba.com jobs.dormanproducts.com jobs.douglas.group
  jobs.dsv.com jobs.dtswiss.com jobs.duvalschools.org jobs.dwrcymru.com jobs.dz-privatbank.com jobs.dzbank.de jobs.e-steiermark.com jobs.eastman.com
  jobs.ebrd.com jobs.ecopetrol.com.co jobs.ednet.ns.ca jobs.edp.com jobs.eliagroup.eu jobs.ellucian.com jobs.enabel.be jobs.enerflex.com jobs.energieag.at
  jobs.energyaustralia.com.au jobs.energysolutions.com jobs.enersys.com jobs.engie.com jobs.entergy.com jobs.enviam-gruppe.de jobs.epo.org jobs.epson.com
  jobs.eramet.com jobs.erhardt-leimer.com jobs.erieinsurance.com jobs.esa.int jobs.essilor.com jobs.everllence.com jobs.evertecinc.com jobs.evs.com
  jobs.excelitas.com jobs.expandenergy.com jobs.exxonmobil.com jobs.farmcrediteast.com jobs.farmersinsurance.com jobs.fcx.com jobs.fernuni-hagen.de
  jobs.ferrarausa.com jobs.ferrari.com jobs.ferrero.com jobs.festo.com jobs.firmenich.com jobs.flatexdegiro.com jobs.fluidra.com jobs.fortum.com
  jobs.foundever.com jobs.fr.ch jobs.franke.com jobs.fraport.de jobs.fraunhofer.de jobs.fuchs.com jobs.fultonschools.org jobs.funkemedien.de jobs.g42.ai
  jobs.gainwelltechnologies.com jobs.gami.gov.sa jobs.garda.com jobs.gcc.com jobs.geberit.com jobs.gebhardt-group.com jobs.gebr-heinemann.com jobs.genua.de
  jobs.gerdau.com jobs.gestamp.com jobs.getzner.com jobs.gewiss.com jobs.gft.com jobs.gnp.com.mx jobs.gocollective.dk jobs.gore.com jobs.grace.com
  jobs.graincorp.com.au jobs.grainger.com jobs.greatlakescheese.com jobs.greiner.com jobs.grenke.com jobs.grimme.com jobs.groupe-bel.com jobs.growmark.com
  jobs.groz-beckert.com jobs.grundfos.com jobs.gtech.com jobs.gxo.com jobs.halliburton.com jobs.hannover-re.com jobs.harley-davidson.com jobs.hartehanks.com
  jobs.harting.com jobs.hatch.com jobs.havertys.com jobs.havi.com jobs.helmholtz-hzi.de jobs.helsinki.fi jobs.hensoldt.net jobs.herma.de jobs.heromotocorp.com
  jobs.hess.com jobs.hii-tsd.com jobs.hilmarcheese.com jobs.hirslanden.ch jobs.hoermann.com jobs.hollister.com jobs.homeaffairs.gov.au jobs.honda.eu
  jobs.hornbach.com jobs.horsch.com jobs.hospiten.com jobs.hr-path.com jobs.hrs.com jobs.humanitas.it jobs.hydro.com jobs.hydroone.com jobs.hyundai-europe.com
  jobs.idp.com jobs.iffco.com jobs.ifm.com jobs.igt.com jobs.ilo.org jobs.imd.org jobs.implenia.com jobs.indoramaventures.com jobs.ineos-styrolution.com
  jobs.infrabel.be jobs.ingenico.com jobs.innomotics.com jobs.inspirededu.com jobs.intesasanpaolo.com jobs.isdin.com jobs.issworld.com jobs.itdz-berlin.de
  jobs.itu.ch jobs.itu.int jobs.janushenderson.com jobs.jebsen.com jobs.jedunn.com jobs.jeld-wen.com jobs.jetaviation.com jobs.jlab.org jobs.joynext.com
  jobs.jti.com jobs.jung.de jobs.kalmarglobal.com jobs.kaufland.com jobs.kazakhmys.kz jobs.kellanova.com jobs.kennametal.com jobs.kerzner.com jobs.kinross.com
  jobs.kistler.com jobs.kitchener.ca jobs.kmart.com.au jobs.knds.de jobs.koenig-bauer.com jobs.koerber.com jobs.koerber.de jobs.komaxgroup.com
  jobs.kongsbergautomotive.com jobs.kpmg.de jobs.kpmgcareers.co.uk jobs.kraton.com jobs.kraussmaffei.com jobs.kreuznacherdiakonie.de jobs.krh.de
  jobs.krone.group jobs.kuka.com jobs.kws.com jobs.l3harris.com jobs.lacare.org jobs.lavazza.com jobs.leadec-services.com jobs.lear.com jobs.lemken.com
  jobs.leo-pharma.com jobs.letec.be jobs.lew.de jobs.lexhealth.com jobs.libbey.com jobs.libertyenergyandwater.com jobs.lifelabs.com jobs.limagrain.com
  jobs.lincolnelectric.com jobs.lincolnfinancial.com jobs.lionsgate.com jobs.livingstonintl.com jobs.lohmann-rauscher.com jobs.lopesan.com jobs.lpcorp.com
  jobs.lr.org jobs.lrqa.com jobs.ltts.com jobs.lubrizol.com jobs.lundinmining.com jobs.man.eu jobs.mapal.com jobs.mapfre.com jobs.marelli.com jobs.mars.com
  jobs.mcdonalds.com jobs.mecalux.com jobs.mediapro.tv jobs.medibank.com.au jobs.mercedes-amg.com jobs.mersen.com jobs.methodisthealth.org
  jobs.metrotrains.com.au jobs.meusburger.com jobs.meyerburger.com jobs.minebea-intec.com jobs.misa.gov.sa jobs.mississauga.ca jobs.mitrphol.com
  jobs.mitsubishi-motors.co.th jobs.mobiliar.ch jobs.modpizza.com jobs.moeveglobal.com jobs.molsoncoors.com jobs.moncler.com jobs.mpls.k12.mn.us
  jobs.mscdirect.com jobs.msd.govt.nz jobs.mtu.de jobs.multivac.com jobs.murata.com jobs.myflorida.com jobs.mysortimo.de jobs.narayanahealth.org
  jobs.nassco.com jobs.nationalgas.com jobs.ncl.ac.uk jobs.nebraska.edu jobs.nedbank.co.za jobs.neste.com jobs.netapp.com jobs.newellbrands.com
  jobs.newyorklife.com jobs.nexteer.com jobs.nexteraenergy.com jobs.nielsen.com jobs.niit.com jobs.nominet.uk jobs.nordex-online.com jobs.nordzucker.com
  jobs.normagroup.com jobs.novachem.com jobs.novascotia.ca jobs.nppd.com jobs.nscorp.com jobs.nshealth.ca jobs.nucor.com jobs.nutrien.com jobs.nuvoton.com
  jobs.oberalp.com jobs.oetker.com jobs.oge.com jobs.open.ac.uk jobs.opg.com jobs.orbis.de jobs.orf.at jobs.ornl.gov jobs.ororagroup.com
  jobs.ostbelgienlive.be jobs.ottobock.com jobs.oxfamnovib.nl jobs.oxinst.com jobs.paccar.com jobs.pahc.com jobs.palladiumhotelgroup.com jobs.pan-energy.com
  jobs.panalpina.com jobs.partnersgroup.com jobs.peabodyenergy.com jobs.pentos.com jobs.pepper.money jobs.perfettivanmelle.com jobs.peri.com jobs.pester.com
  jobs.pfalzwerke.de jobs.phenompro.com jobs.pirelli.com jobs.plan-international.org jobs.poeppelmann.com jobs.polkschoolsfl.com jobs.pollmeier.com
  jobs.porr-group.com jobs.portofantwerpbruges.com jobs.power-electronics.com jobs.pradagroup.com jobs.precisiondrilling.com jobs.presencehealth.org
  jobs.prestigeconstructions.com jobs.prezero.com jobs.prosiebensat1.com jobs.pse.com jobs.pseg.com jobs.psegliny.com jobs.puratos.com jobs.r-biopharm.com
  jobs.r-m.de jobs.rational-online.com jobs.rbinternational.com jobs.regina.ca jobs.repower.com jobs.rich.com jobs.richard-wolf.com jobs.richmondhill.ca
  jobs.ridemetro.org jobs.ril.com jobs.ritter-sport.com jobs.rkw-group.com jobs.rodekruis.be jobs.roedl.com jobs.rogers.com jobs.royalcaribbeangroup.com
  jobs.royallondon.com jobs.rwe.com jobs.ryanair.com jobs.sabic.com jobs.safholland.com jobs.salzgitter-ag.com jobs.samolet.ru jobs.samoletgroup.ru
  jobs.samsongroup.com jobs.sandiego.gov jobs.saskpower.com jobs.sasktel.com jobs.sasol.com jobs.saudiceramics.com jobs.sca.com jobs.scania.com
  jobs.schaeffler.com jobs.schoenmackers.de jobs.schumacher-online.com jobs.schwaebisch-hall.de jobs.scotiabank.com jobs.se.com.sa jobs.sennheiser.com
  jobs.sephora.com jobs.septa.org jobs.servier.com jobs.sesotec.com jobs.sglcarbon.com jobs.sick.com jobs.sicpa.com jobs.siegenia.com jobs.sig-ge.ch
  jobs.sig.biz jobs.signal-iduna.de jobs.simonelectric.com jobs.six-group.com jobs.skyguide.ch jobs.sligrofoodgroup.com jobs.sloan.com jobs.socar.az
  jobs.soliver.com jobs.sonnen.de jobs.sonova.com jobs.sparkasse.it jobs.speira.com jobs.spireenergy.com jobs.ssi-schaefer.com jobs.stada.com
  jobs.stadt-zuerich.ch jobs.stadtwerke-flensburg.de jobs.staedtler.com jobs.standardchartered.com jobs.stepan.com jobs.stib-mivb.be jobs.stihl.com
  jobs.sulzer.de jobs.suncor.com jobs.supermicro.com jobs.surteco.com jobs.suva.ch jobs.sv-group.com jobs.sw-sb.de jobs.swd-ag.de jobs.swisscard.ch
  jobs.swissgrid.ch jobs.sysmex-europe.com jobs.systematic.com jobs.talgo.com jobs.target.com.au jobs.tauranga.govt.nz jobs.taylorwimpey.co.uk
  jobs.tbccorp.com jobs.tcenergy.com jobs.tchibo.com jobs.tec.mx jobs.teck.com jobs.tecoenergy.com jobs.tele2.com jobs.telefonica.com jobs.telkom.co.za
  jobs.temasek.com.sg jobs.tennantco.com jobs.tenneco.com jobs.terna.it jobs.tertianum.ch jobs.tesy.com jobs.tetrapak.com jobs.tfewines.com
  jobs.thebicestercollection.com jobs.thesmithfamily.com.au jobs.tnb.com.my jobs.tno.nl jobs.todsgroup.com jobs.topglove.com jobs.topsoe.com jobs.toronto.ca
  jobs.torontohydro.com jobs.toyota.co.za jobs.tractorsupply.careers jobs.transalta.com jobs.transystems.com jobs.traton.com jobs.trilux.com jobs.tronox.com
  jobs.tuigroup.com jobs.tuvsud.com jobs.uc.edu jobs.uclouvain.be jobs.uct.ac.za jobs.ugent.be jobs.uksh.de jobs.ulalaunch.com jobs.ulb.be jobs.uni-siegen.de
  jobs.uniper.energy jobs.unispital-basel.ch jobs.united.cloud jobs.univie.ac.at jobs.utoronto.ca jobs.uzgent.be jobs.vaillant-group.com
  jobs.vailresortscareers.com jobs.valantic.com jobs.valentino.com jobs.valvolineglobal.com jobs.vancouver.ca jobs.varenergi.no jobs.venturafoods.com
  jobs.verallia.com jobs.vistancenetworks.com jobs.vistaprint.com jobs.vitesco-technologies.com jobs.voith.com jobs.volaris.com jobs.volkswagen-group.com
  jobs.volvocars.com jobs.volvogroup.com jobs.vonovia.de jobs.vub.be jobs.wacker.com jobs.water-link.be jobs.watertechnologies.com jobs.wawanesa.com
  jobs.webasto.com jobs.webuildgroup.com jobs.werkenvoornederland.nl jobs.wfs.aero jobs.woodgrain.com jobs.worldline.com jobs.ww-ag.de jobs.wwutilities.co.uk
  jobs.xfab.com jobs.xpo.com jobs.yara.com jobs.yrp.ca jobs.yunextraffic.com jobs.zalaris.com jobs.zdf.de jobs.zf.com jobs.zg-raiffeisen.de
  jobs.ziemann-holvrieka.com jobs.zkb.ch join.cnh.com join.schott.com join.vector.com karriere.asfinag.at karriere.autobahn.de karriere.avinor.no
  karriere.daad.de karriere.dak.de karriere.deka.de karriere.erzbistum-muenchen.de karriere.nrwbank.de karriere.rewe-group.com karriere.stadt-koeln.de
  karriere.stiebel-eltron.de karriere.swmh.de karriere.uniklinikum-dresden.de karriere.uniklinikum-leipzig.de karriere.zh.ch recruiting.claas.com
  recruiting.finma.ch recruiting.southernglazers.com`);

export const TEAMTAILOR_HOSTS = unpack(`
  jobs.boredpanda.com careers.bambuser.com career.netigate.net careers.manomano.jobs careers.fyul.com jobs.starstableentertainment.com apply.stockbit.com
  www.dfds.com jobsearch.london.edu jobs.swedbank.com careers.wowcher.co.uk www.karriere.herold.at careers.footasylum.com careers.bitrefill.com
  career.formalize.com jobs.zavamed.careers jobs.thestage.co.uk careers.cdon.com careers.iloq.com careers.oatly.com karriar.skandia.se careers.apm.org.uk
  careers.wsetglobal.com careers.headway.inc careers.coolbet.ee jobs.bigmammagroup.com career.billogram.com www.elexon.co.uk
  apply.ioi.dk talent.arianespace.com
  career.academicpositions.com career.adfenix.com career.adtraction.com career.agorapulse.com career.airahome.com career.albacross.com career.ascom.com
  career.autoliv.com career.avanza.se career.avenga.com career.bambora.com career.bannerflow.com career.barnebys.com career.bridebook.com career.bubbleroom.se
  career.clasohlson.com career.coromant.com career.ctek.com career.dna.fi career.dngroup.com career.e-conomic.com career.easee.com career.ellosgroup.com
  career.etam.com career.fjallraven.com career.fotografiska.com career.geoguessr.com career.goldstandard.org career.happysocks.com career.hatstore.com
  career.hemnet.se career.imago-images.com career.jemogfix.dk career.kameleoon.com career.kjell.com career.knauf.com career.lassie.co career.lensa.com
  career.leroymerlin.gr career.maison123.com career.mangopay.com career.medius.com career.mercell.com career.na-kd.com career.naturalcycles.com career.ne.se
  career.netnod.se career.nextory.com career.panduro.com career.paradoxplaza.com career.partseurope.eu career.photowall.com career.proact.eu career.qliro.com
  career.ri.se career.royalrobbins.com career.scala.com career.sellpy.se career.snowprintstudios.com career.spendesk.com career.splicky.com career.svea.com
  career.svenskaspel.se career.tecalliance.net career.testfreaks.com career.textalk.com career.trkkn.com career.undiz.com career.vagabond.com
  career.valiuz.com career.ving.se career.webhallen.com careers.24slides.com careers.3.dk careers.3shape.com careers.99.co careers.aaglobal.co.uk
  careers.abi.org.uk careers.abtasty.com careers.abundolive.se careers.acast.com careers.accesspartnership.com careers.ackermans.co.za careers.acoem.com
  careers.acquired.com careers.adcash.com careers.adform.com careers.adhocstudio.com careers.admarketplace.com careers.admortgage.com careers.aedas.com
  careers.ai.se careers.airmee.com careers.akelarre.net careers.akeneo.com careers.akixi.com careers.albacars.ae careers.ale-hop.org careers.alk.net
  careers.alohas.com careers.amdigital.co.uk careers.amuse.io careers.ancientandbrave.earth careers.anewhotels.com careers.annoushka.com
  careers.anytech365.com careers.aoc.com careers.aohostels.com careers.apexapp.io careers.apolitical.co careers.aprovall.com careers.aptoide.com
  careers.apukkaresort.fi careers.aquis.eu careers.arada.com careers.arden.ac.uk careers.ardian.com careers.ardoq.com careers.argusmedia.com
  careers.aroma-zone.com careers.arrive.com careers.arsenal.com careers.arteche.com careers.artipoppe.com careers.asbestos.com careers.ascertra.com
  careers.askattest.com careers.assessio.com careers.astratech.ae careers.astropay.com careers.ateme.com careers.athexgroup.gr careers.atomlearning.com
  careers.attensi.com careers.auctionet.com careers.audimas.lt careers.audimee.com careers.auslandsjob.de careers.autorolagroup.com careers.autouncle.com
  careers.avantra.com careers.awaze.com careers.axpo.com careers.b2tech.com careers.badmintonengland.co.uk careers.bark.com careers.batch.com
  careers.baubap.com careers.bcfc.com careers.bdswiss.com careers.beaire.com careers.beat.no careers.bellman.com careers.belstaff.com careers.benifex.com
  careers.beryl.cc careers.best.energy careers.betches.com careers.betterfly.com careers.bighand.com careers.bim.com careers.birminghamhippodrome.com
  careers.bittium.com careers.blis.com careers.bluelightcard.co.uk careers.bluelightcard.com.au careers.blueventures.org careers.boardable.com careers.bobw.co
  careers.bodycote.com careers.bokadirekt.se careers.bondtech.se careers.boneo.se careers.bookingkit.com careers.boylesports.com careers.brandpie.com
  careers.bravissimo.com careers.breathehr.com careers.brightlocal.com careers.bristolwater.co.uk careers.brownsshoes.com careers.brsk.co.uk careers.bsport.io
  careers.bugaboo.com careers.builtvisible.com careers.bulk.com careers.bumper.co careers.burkewilliams.com careers.burnt.co.za careers.bux.com
  careers.buygoods.com careers.bydeurope.com careers.byrotation.com careers.byway.travel careers.c2ccertified.org careers.cafeyn.co careers.caiacosmetics.com
  careers.camfed.org careers.camper.com careers.campusbokhandeln.se careers.campusfrance.org careers.candela.com careers.canoeintelligence.com
  careers.car.info careers.carandclassic.com careers.carboncloud.com careers.carbonfact.com careers.caretobeauty.com careers.carla.se careers.cashplus.ma
  careers.castore.com careers.catalystone.com careers.cathkidston.com careers.cazoo.co.uk careers.celavi.com careers.certigo.fr careers.certora.com
  careers.cfi.trade careers.chalhoubgroup.com careers.challengermode.com careers.chapsvision.com careers.chathamhouse.org careers.chessmood.com
  careers.chestertons.co.uk careers.chiliz.com careers.chimi-online.com careers.christophemichalak.com careers.chubbiesshorts.com careers.ciarb.org
  careers.citywire.com careers.civo.com careers.clarionevents.com careers.clavister.com careers.climateimpact.com careers.clinisys.com careers.cloudsmith.com
  careers.cloverleaf.me careers.clubllondon.com careers.clueylearning.com careers.co2ai.com careers.codemagic.io careers.coin360.com careers.coinmotion.com
  careers.coinshares.com careers.columbusglobal.com careers.comexposium.com careers.communityfibre.co.uk careers.conferencemanager.dk careers.configura.com
  careers.consiliumsafety.com careers.coppafeel.org careers.corero.com careers.corsearch.com careers.cove.is careers.coverflex.com careers.coverzen.it
  careers.coxautoinc.com.au careers.cpfc.co.uk careers.crossbeam.com careers.croud.com careers.crowdcube.com careers.crystalintelligence.com
  careers.cteleport.com careers.cubi.casa careers.d-edge.com careers.dabble.com careers.dagnedover.com careers.dalma.co careers.dandad.org careers.dash.app
  careers.datamaran.com careers.datarecognitioncorp.com careers.dayuse.com careers.deepip.ai careers.deepki.com careers.defense.com careers.derek-rose.com
  careers.detectify.com careers.dexters.co.uk careers.dial-once.com careers.diaverum.com careers.digiexam.com careers.discmania.net careers.djerfavenue.com
  careers.docuten.com careers.doodle.com careers.doofinder.com careers.doonails.com careers.doro.com careers.dotdigital.com careers.dougs.fr
  careers.dragonpass.com careers.dreamcargiveaways.co.uk careers.dreamgiveaway.com careers.drink-trip.com careers.duel.tech careers.dunelondon.com
  careers.dynamicplanner.com careers.e-days.com careers.easysbc.io careers.eatplanted.com careers.ecoinvent.org careers.ecomid.com careers.ecommpay.com
  careers.edenred.ae careers.edgardcooper.com careers.editorialist.com careers.eeze.com careers.egsoftware.com careers.ek.co careers.elder.org
  careers.eldorado.gg careers.electricitymaps.com careers.elektron.se careers.elementlogic.net careers.eletive.com careers.em.co.za careers.emarketeer.com
  careers.embark-studios.com careers.emjreviews.com careers.endeavor.org careers.enea.com careers.energysavingtrust.org.uk careers.enfo.fi careers.eno.org
  careers.ensto.com careers.enta.net careers.entsoe.eu careers.epicompany.eu careers.eqtgroup.com careers.esasafe.com careers.esker.com careers.eskimi.com
  careers.etac.com careers.europ-assistance.com careers.everlab.com.au careers.everledger.io careers.everywhen.co.uk careers.evn.mk careers.exasol.com
  careers.experimentalgroup.com careers.exploreworldwide.com careers.facepunch.com careers.farmlands.co.nz careers.fasttravelgames.com careers.favrit.com
  careers.fiaformulae.com careers.filed.com careers.filminstitutet.se careers.fingersoft.com careers.firstcamp.se careers.firstvet.com careers.fishbrain.com
  careers.fitflop.com careers.fitness24seven.com careers.fixr.co careers.flashpack.com careers.flatspot.com careers.fleetcomplete.com careers.fliplet.com
  careers.floa.com careers.floandfrankie.com careers.flowneuroscience.com careers.fluidra.com careers.flylevel.com careers.flynorse.com
  careers.fonroche-lighting.com careers.formelskin.de careers.fotoware.com careers.foundationforcontemporaryarts.org careers.founderspledge.com
  careers.fourth.com careers.fpsinc.com careers.fractory.com careers.fracttal.com careers.frankdarling.com careers.fredperry.com careers.fresha.com
  careers.fresho.com careers.front.ai careers.fruugo.com careers.fundacionvicenteferrer.org careers.futbolemotion.com careers.futureordering.com
  careers.futurice.com careers.fxcintel.com careers.gallagher.com careers.gbnews.com careers.gcicom.net careers.geargames.com careers.geckoengage.com
  careers.genieai.co careers.geovictoria.com careers.getagent.co.uk careers.getbux.com careers.getflowbox.com careers.getonce.com careers.getyooz.com
  careers.ginatricot.com careers.giosg.com careers.gisou.com careers.gitguardian.com careers.gjgardner.com.au careers.glambou.com
  careers.globalmaritimeforum.org careers.globewest.com.au careers.gmg.com careers.go-electra.com careers.goengineer.com careers.gofluent.com
  careers.gofore.com careers.gogift.com careers.goldavenue.com careers.goldenergy.pt careers.goldenpalace.be careers.golfgamebook.com careers.goloadup.com
  careers.goodhabitz.com careers.gowish.com careers.grandhotel.se careers.green-alliance.org.uk careers.greenly.earth careers.greentheory.it careers.group.one
  careers.groweo.com careers.grupodanigarcia.com careers.guestready.com careers.guinnessworldrecords.com careers.gumtree.com careers.hadrian.io
  careers.happymammoth.com careers.harbiz.io careers.harperconcierge.com careers.harveynichols.com careers.hazelight.se careers.hba.com careers.healthhero.com
  careers.hedinautomotive.se careers.helpmusicians.org.uk careers.hickap.com careers.high-mobility.com careers.higherin.com careers.hijiffy.com
  careers.hivestreaming.com careers.hka.com careers.holafly.com careers.holcim.co.uk careers.homeq.se careers.honeybirdette.com careers.hotelschool.nl
  careers.howspace.com careers.hrc.co.nz careers.hublo.com careers.huddly.com careers.huel.com careers.humand.co careers.hydraspecma.com careers.hydroscand.no
  careers.hydroscand.se careers.hyros.com careers.iadvize.com careers.iagcargo.com careers.idea.int careers.idealista.com careers.ilerna.com
  careers.ilteducation.com careers.impressiondigital.com careers.imseuro.eu careers.independent.co.uk careers.inderes.com careers.indigo.ai
  careers.indiska.com careers.infinity.co careers.infovista.com careers.infraspeak.com careers.inghams.co.uk careers.ingroupe.com careers.innovamat.com
  careers.inntravel.co.uk careers.inpost.co.uk careers.inpost.es careers.inpost.pt careers.inretrn.com careers.inven.ai careers.investengine.com
  careers.involve.asia careers.irisvanherpen.com careers.iubenda.com careers.j-vers.com careers.jacadatravel.com careers.jamesedition.com
  careers.jaresortshotels.com careers.jato.com careers.jellycat.com careers.jenni.ai careers.jiminny.com careers.jlindeberg.com careers.joinsezame.com
  careers.jointly.pro careers.jooble.com careers.joolz.com careers.josephjoseph.com careers.juni.co careers.junipereducation.org careers.juventus.com
  careers.kakslauttanen.fi careers.katalon.com careers.katieloxton.com careers.kavat.com careers.kavehome.com careers.kbrw.fr careers.keepit.com
  careers.keepsupply.com careers.kempower.com careers.kepler-interactive.com careers.kernelwealth.co.nz careers.kicks.fi careers.kicks.no careers.kicks.se
  careers.kili-technology.com careers.killstar.com careers.kindsight.io careers.klattermusen.com careers.koala.com careers.koinly.io
  careers.kongsbergautomotive.com careers.koppert.com careers.labster.com careers.lagardere.com careers.lager157.com careers.laie.es careers.launchmetrics.com
  careers.law.ac.uk careers.lawsons.co.uk careers.learnster.com careers.lefty.io careers.lemieux.com careers.lendo.se careers.lenus.io
  careers.leroymerlin.co.za careers.letsdothis.com careers.letsenhance.io careers.libertylondon.com careers.libon.com careers.lic.co.nz
  careers.lifullconnect.com careers.lightyear.com careers.linaro.org careers.lindy.ai careers.lingsoft.fi careers.linuxfoundation.org careers.linxo.com
  careers.livearenasports.com careers.lloydslistintelligence.com careers.londoncoliseum.org careers.lotuscars.com careers.lovisa.com careers.lsretail.com
  careers.lucyandyak.com careers.luhta.com careers.luisaviaroma.com careers.lulli-sur-la-toile.com careers.lumene.com careers.lumon.com careers.lunio.ai
  careers.lutontown.co.uk careers.luxdeco.com careers.lynkco.com careers.lysa.se careers.macadam.app careers.macsadventure.com careers.madbox.io
  careers.mandai.com careers.mandatum.fi careers.mantasleep.com careers.mapp.com careers.marbellaclub.com careers.margarethowell.co.uk careers.marginedge.com
  careers.marie-stella-maris.com careers.marisapeer.com careers.markallengroup.com careers.market-pay.com careers.marshall.com careers.maurten.com
  careers.mayoral.com careers.mcsaatchi.com careers.mdpi.com careers.mediaplanet.com careers.medik8.com careers.mediweightloss.com careers.medline.eu
  careers.mega.nz careers.meritmusic.org careers.meteomatics.com careers.metricool.com careers.metrofibre.co.za careers.meyerturku.fi careers.microchipusa.com
  careers.miele.co.uk careers.missoma.com careers.mkm.com careers.mkspamp.com careers.mmtcpamp.com careers.mnemonic.io careers.mob.co.uk careers.modash.io
  careers.monese.com careers.monicavinader.com careers.monta.com careers.montonio.com careers.mooncard.co careers.moove.io careers.morressier.com
  careers.motorpoint.co.uk careers.mous.co careers.movember.com careers.mpb.com careers.mrdiy.com careers.mrgreen.com careers.mrmarvis.com careers.msab.com
  careers.mtech.fi careers.mumzworld.com careers.mustijamirri.fi careers.mvfglobal.com careers.myenergi.com careers.myharmoney.eu careers.mynewsdesk.com
  careers.mypos.com careers.myunisoft.fr careers.naseej.com careers.navigraph.com careers.nefab.com careers.nelhydrogen.com careers.neonevm.org
  careers.netigate.net careers.neuraldsp.com careers.nexgencloud.com careers.nextdlp.com careers.nextgen.net careers.nilohealth.com careers.nixu.com
  careers.node4.co.uk careers.noisolation.com careers.noleggiare.it careers.nord-lock.com careers.nordicsemi.com careers.normative.io careers.northmill.com
  careers.nortonmotorcycles.com careers.nosto.com careers.nottinghamforest.co.uk careers.nourishcare.com careers.npaw.com careers.nshift.com
  careers.nude-project.com careers.nudiejeans.com careers.nuix.com careers.numa.com careers.nutrium.com careers.nzme.co.nz careers.obs.tv
  careers.observer.co.uk careers.oda.com careers.oddbox.co.uk careers.odilo.us careers.oetkerhotels.com careers.ohmycream.com careers.ohpolly.com
  careers.oister.dk careers.oled.com careers.olink.com careers.olssonparts.com careers.olympics.com careers.onceforall.com careers.onceupon.photo
  careers.one.com careers.oneclicklca.com careers.onedayonly.co.za careers.onetrading.com careers.onoff.app careers.onpay.com careers.oodrive.com
  careers.open-cosmos.com careers.opennebula.io careers.origincoffee.co.uk careers.orisha.com careers.orlebarbrown.com careers.ornikar.com
  careers.orona-group.com careers.osome.com careers.ounass.com careers.outfittery.de careers.outpost24.com careers.oxera.com careers.ozlotteries.com
  careers.paack.co careers.pactum.com careers.panaseer.com careers.panmacmillan.com careers.panzerglass.com careers.papernest.com careers.papirfly.com
  careers.parall.ax careers.paramount.tech careers.parkbee.com careers.parkmobile.io careers.partoo.co careers.paskoluklubas.lt careers.pasqal.com
  careers.patria.com careers.patriagroup.com careers.patyka.com careers.payfit.com careers.payprop.com careers.paystack.com careers.pebblepad.co.uk
  careers.pemo.io careers.penelopechilvers.com careers.pentanasolutions.com careers.perigee.se careers.personcentredsoftware.com careers.perstorp.com
  careers.petrolindustries.com careers.petrorabigh.com careers.phantombuster.com careers.phorest.com careers.phyron.com careers.picanova.com
  careers.pigletinbed.com careers.pizzapilgrims.co.uk careers.pla.co.uk careers.planity.com careers.playipp.com careers.playpilot.com careers.plick.se
  careers.plotbox.io careers.podimo.com careers.polestarglobal.com careers.polygongroup.com careers.powens.com careers.powerfleet.com careers.ppds.com
  careers.premiumcredit.com careers.prestalo.com careers.print.com careers.printful.com careers.probatix.de careers.profoto.com careers.prog-it.net
  careers.pronovias.com careers.propertymeld.com careers.prorenata.se careers.proveg.org careers.pruna.ai careers.publicmediaapps.com careers.puenteromano.com
  careers.pulsetto.tech careers.qargo.com careers.qasa.se careers.qida.es careers.qobra.co careers.quartr.com careers.quatt.io careers.questback.com
  careers.queue-it.com careers.quickbutik.com careers.quinyx.com careers.r3.com careers.radix.com careers.rai.nl careers.rankings.io careers.rapha.cc
  careers.razorblue.com careers.rcpharm.org careers.reactandshare.com careers.readly.com careers.reap.global careers.reasonstudios.com careers.redion.com
  careers.redpill-linpro.com careers.redsift.com careers.relax-gaming.com careers.remotepass.com careers.replika.com careers.representclo.com
  careers.resurs.com careers.retelit.it careers.revofitness.com.au careers.ridecake.com careers.ringover.com careers.roadwaymoving.com
  careers.roccofortehotels.com careers.rokoko.com careers.roostys.co careers.rotageek.com careers.royalfoundation.com careers.rpharms.com
  careers.safely-you.com careers.safewill.com careers.sagepub.com careers.salecycle.com careers.saltbox.com careers.santevet.com careers.sarwa.co
  careers.sats.com careers.savills.com careers.savills.ie careers.scienceinsport.com careers.scoro.com careers.screencloud.com careers.scrive.com
  careers.scrl.com careers.sdggroup.com careers.sdworx.com careers.searchatlas.com careers.secapp.fi careers.secomea.com careers.sedex.com careers.seeders.com
  careers.seeingmachines.com careers.sekoia.com careers.sellforte.com careers.sendify.se careers.sequra.es careers.sharps.co.uk careers.shine.co
  careers.shopakira.com careers.simployer.com careers.simucube.com careers.singlegrain.com careers.siwi.org careers.sixfold.com careers.skills-group.org
  careers.skytruth.org careers.smartrental.com careers.smartsurvey.co.uk careers.smile2impress.com careers.sneakersnstuff.com careers.so.energy
  careers.sofaclub.co.uk careers.sogexia.com careers.solapayments.com careers.solostove.com careers.soona.co careers.soundtrack.io careers.soundtrap.com
  careers.southpole.com careers.southwestwater.co.uk careers.spabreaks.com careers.spacelift.io careers.spacenk.com careers.spacetoongo.com
  careers.spiideo.com careers.spitfireaudio.com careers.spond.com careers.sprakservice.se careers.spreadex.com careers.sprintray.com careers.spyro-soft.com
  careers.squaredup.com careers.ssense.com careers.ssh.com careers.stargroup.nz careers.starkfuture.com careers.staycation.co careers.staycity.com
  careers.stayforlong.com careers.steeple.com careers.stellaetsuzie.com careers.stoik.io careers.stonewater.org careers.stormshield.eu careers.stravito.com
  careers.strive.com careers.stych.fr careers.summize.com careers.sumsub.com careers.sungod.co careers.sunology.eu careers.superette.co.nz
  careers.superoffice.com careers.supy.io careers.surplex.com careers.sveasolar.com careers.swag.live careers.swappie.com careers.swipeguide.com
  careers.tabesto.com careers.tablecheck.com careers.tacton.com careers.tails.com careers.takomogolf.com careers.tameeni.com careers.tangleteezer.com
  careers.tap-nation.io careers.tap.company careers.tbauctions.com careers.teachingpersonnel.com careers.team.blue careers.teamliquid.com
  careers.teamviewer.com careers.technation.io careers.technia.com careers.techsee.me careers.tecumseh.com careers.teenage.engineering careers.tekever.com
  careers.telenor.com careers.telenor.no careers.telenor.se careers.textalk.com careers.thatcham.org careers.thebraintumourcharity.org careers.thefga.org
  careers.thegelbottle.com careers.thegivingblock.com careers.thehoffbrand.com careers.theiwsr.com careers.thepfa.com careers.thepinknews.com
  careers.theresanaiforthat.com careers.theriverstrust.org careers.thriva.co careers.tic.io careers.tickettailor.com careers.tiendeo.com
  careers.tigerofsweden.com careers.timelog.com careers.timeout.com careers.timeshighereducation.com careers.timma.fi careers.tip-group.com
  careers.tispayments.com careers.tmforum.org careers.tobii.com careers.tomorro.com careers.topekapublicschools.net careers.toptracer.com careers.tosibox.com
  careers.tprlive.co careers.tpvision.com careers.tracklib.com careers.trackunit.com careers.tradera.com careers.traderinteractive.com
  careers.travelcounsellors.com careers.treezor.com careers.trioptima.com careers.troostwijkauctions.com careers.tropicfeel.com careers.trtltravel.com
  careers.trussardi.com careers.tryhackme.com careers.tunstall.com careers.turtl.co careers.twistshake.com careers.tyro.com careers.ubble.ai
  careers.ukad.org.uk careers.ukaht.org careers.unbiased.co.uk careers.unicohotels.com careers.upliftdesk.com careers.usd437.net careers.usg.com
  careers.uvesolutions.com careers.vaimo.com careers.valant.io careers.vente-unique.com careers.vialink.fr careers.victoriametrics.com
  careers.victorianplumbing.co.uk careers.victrex.com careers.videowise.com careers.virginexperiencedays.co.uk careers.virginexperiencegifts.com
  careers.virtuance.com careers.visbook.com careers.vivino.com careers.vivobarefoot.com careers.vlisco.com careers.vocovo.com careers.voi.com
  careers.voyado.com careers.vpz.co.uk careers.vueling.com careers.wafeq.com careers.waitwhile.com careers.walkerxm.com careers.wallix.com careers.walr.com
  careers.watchtowr.com careers.wavin.com careers.wazoku.com careers.wearewild.com careers.webmanuals.aero careers.wecasa.fr careers.wego.com
  careers.westfieldhealth.com careers.wewardapp.com careers.wheeltheworld.com careers.whitestuff.com careers.wikifarmer.com careers.wilde.com
  careers.wincher.com careers.winna.com careers.wmu.se careers.womankind.org.uk careers.worknest.com careers.worldhorsewelfare.org careers.worldia.com
  careers.worldpackers.com careers.worldtabletennis.com careers.wpstore.it careers.wsa.com careers.wuffes.com careers.xelix.com careers.xlnaudio.com
  careers.yodo1.com careers.yoobic.com careers.yopa.co.uk careers.yotoplay.com careers.youngplatform.com careers.younium.com careers.your.rentals
  careers.yulife.engineering careers.zeekr.eu careers.ziwipets.com careers.zpos.co.uk careers.zuto.com job.essec.edu job.leroymerlin.ro job.lumapps.com
  job.pimkie.fr job.saxo.com jobs.actiu.com jobs.adista.fr jobs.aircotedivoire.com jobs.akenza.io jobs.alanniaresorts.com jobs.alegra.com
  jobs.allibert-trekking.com jobs.amphi.com jobs.anicura.de jobs.appchoose.io jobs.aptgroup.com jobs.arriva.es jobs.arrowheadgamestudios.com jobs.asitur.es
  jobs.atelierdeschefs.fr jobs.badi.com jobs.balena.io jobs.bccpa.ca jobs.black-crows.com jobs.bmstores.fr jobs.bokio.se jobs.bookbeat.com
  jobs.bookingexperts.com jobs.bookish.org jobs.botify.com jobs.bregroup.com jobs.bris.se jobs.brunofoodcorner.be jobs.candis.io jobs.caseking.de
  jobs.castlabs.com jobs.ccri.edu jobs.clinicbarcelona.org jobs.cobra.de jobs.coffeestain.com jobs.cofoco.dk jobs.coinhouse.com jobs.cooltra.com
  jobs.corilus.be jobs.cortilia.it jobs.crimsoneducation.org jobs.critizr.com jobs.cun.es jobs.delib.net jobs.dfds.com jobs.doitorganic.com jobs.doktor.se
  jobs.draftea.com jobs.driverevel.com jobs.dustin.com jobs.dustin.dk jobs.dustin.fi jobs.dustin.no jobs.dustin.se jobs.eada.edu jobs.easyfairs.com
  jobs.edcoe.org jobs.eeagrants.org jobs.efficy.com jobs.effy.fr jobs.eggo.be jobs.energy-robotics.com jobs.ephemera-group.com jobs.excelia-group.fr
  jobs.export.com.gt jobs.fatsharkgames.com jobs.fcusd.org jobs.fft.fr jobs.fifteen.eu jobs.fiveguys.de jobs.flatpay.com jobs.flatpay.de jobs.fluevog.com
  jobs.foxway.com jobs.free2move.rent jobs.funcom.com jobs.funnel.io jobs.furryfamily.com jobs.geant.org jobs.germainedecapuccini.com jobs.getaccept.com
  jobs.ghostship.dk jobs.giveblood.org jobs.glady.com jobs.glitter.fi jobs.glitter.no jobs.glitter.se jobs.goldbach.com jobs.goldenpalace.be
  jobs.gong-galaxy.com jobs.goodays.co jobs.gpsgate.com jobs.granit.com jobs.groupe-acorus.fr jobs.groupe-resonance-imagerie.fr jobs.hackmotion.com
  jobs.hansanders.be jobs.hansanders.nl jobs.havaianas-store.com jobs.hearstnetworks.com jobs.heatherwick.com jobs.hedinautomotive.be jobs.heig-vd.ch
  jobs.heja.io jobs.helloagain.com jobs.hellotickets.com jobs.highsnobiety.com jobs.hitta.se jobs.honestburgers.co.uk jobs.humana-spain.org jobs.iese.edu
  jobs.imagino.com jobs.imaschelling.com jobs.indy.fr jobs.ingrid.com jobs.instabridge.com jobs.inwi.ma jobs.isglobal.org jobs.jentis.com jobs.karma.life
  jobs.keengames.com jobs.keyrus.com jobs.kindly.ai jobs.kirppu.dk jobs.koesio.com jobs.kpiinstitute.org jobs.ladbiblegroup.com jobs.landfolk.com
  jobs.leadinfo.com jobs.leeto.co jobs.legalplace.fr jobs.lempi.fi jobs.leslunes.de jobs.lexingtoncompany.com jobs.lhyfe.com jobs.liip.ch jobs.lingokids.com
  jobs.lizy.be jobs.lolacasademunt.com jobs.lunar.app jobs.luni.app jobs.lydia-app.com jobs.magnific.com jobs.manda.fr jobs.matchi.se jobs.maxcluster.de
  jobs.mbs.edu jobs.medgate.ch jobs.megabad.com jobs.merkal.com jobs.metica.com jobs.metroboutique.ch jobs.miliboo.com jobs.mk2.com jobs.modyf.it
  jobs.moneyme.com.au jobs.mossbros.com jobs.motelrocks.com jobs.napa.fi jobs.nederlander.co.uk jobs.neongiant.se jobs.newworldinteractive.com jobs.noissue.co
  jobs.normal.fr jobs.ofelia.com jobs.ohbibi.com jobs.oldvictheatre.com jobs.onomondo.com jobs.onthatass.com jobs.openclassrooms.com jobs.opera.com
  jobs.oracdecor.com jobs.orangecyberdefense.com jobs.outfunnel.com jobs.padoa.fr jobs.panamajack.es jobs.parim.co jobs.paris64.com jobs.parkos.com
  jobs.pccomponentes.com jobs.pexapark.com jobs.pixmania.com jobs.prismat.de jobs.protein.com jobs.proxify.io jobs.qovery.com jobs.quentic.com jobs.qureos.com
  jobs.rawfury.com jobs.remarkable.com jobs.remotepeople.com jobs.resolutiongames.com jobs.ripio.com jobs.riu.com jobs.rr-wfm.com jobs.rubix.com
  jobs.searchpilot.com jobs.seedtag.com jobs.sencrop.com jobs.sendcloud.com jobs.shillingtoneducation.com jobs.shopunderstatement.com jobs.side.co
  jobs.simple.life jobs.simpleshow.com jobs.skolon.com jobs.smile.eu jobs.solago.de jobs.solidsport.com jobs.solidtango.com jobs.sphengineering.com
  jobs.splicky.com jobs.sportland.ee jobs.spot.ai jobs.sstl.co.uk jobs.starbreeze.com jobs.storytel.com jobs.stowefamilylaw.co.uk jobs.stratsys.com
  jobs.superbexperience.com jobs.superlinked.com jobs.swe.at jobs.sweetspot.io jobs.switchboard.lgbt jobs.synergym.es jobs.tamedia.ch jobs.tarlogic.com
  jobs.tdh.org jobs.thecalmzone.net jobs.theplace.org.uk jobs.therapieclinic.com jobs.thunderkick.com jobs.tibber.com jobs.ticketco.events jobs.tickster.com
  jobs.tink.se jobs.tooltime.app jobs.topparken.nl jobs.toteat.com jobs.treasure.ai jobs.trusd.net jobs.trustpair.com jobs.tryoto.com jobs.tx.group
  jobs.unigis.com jobs.usehardal.com jobs.vab.be jobs.vavato.com jobs.verda.com jobs.vhio.net jobs.vhir.org jobs.viafirma.com jobs.viaplay.com
  jobs.vilavitaparc.com jobs.virtuagym.com jobs.visiativ.com jobs.vivaaerobus.com jobs.vividgames.com jobs.volumental.com jobs.vroomly.com jobs.wanteeed.com
  jobs.waterwipes.com jobs.wayke.se jobs.weglot.com jobs.wellnest.me jobs.woffu.com jobs.wsa.com jobs.wwf.org.au jobs.xxllnc.nl jobs.y.uno jobs.yha.org.uk
  jobs.yonabeach.com jobs.yoursurprise.com jobs.zitadel.com join.prisjakt.nu karriere.1881.no karriere.auktionshuset.dk karriere.axpo.com
  karriere.bearingpoint.com karriere.clasohlson.com karriere.danskespil.dk karriere.drei.at karriere.globetrotter.de karriere.magasin.dk karriere.svea.com
  karriere.telenor.dk karriere.villoid.no karriere.wsp.com work.footway.com`);

export const RECRUITEE_HOSTS = unpack(`
  career.breitling.com career.churchdesk.com career.copecart.com career.edpnet.be career.kapten-son.com career.tensquaregames.com careers.500.casino
  careers.acturis.com careers.aerocrs.com careers.agencyanalytics.com careers.agilitypr.com careers.ajmadison.com careers.alpine.nl careers.atome3d.com
  careers.bauwatch.com careers.bexio.com careers.bitfinex.com careers.blazingboost.com careers.bringme.com careers.bromcom.com careers.btcdirect.eu
  careers.by433.com careers.chaos.com careers.circula.com careers.combyne.com careers.convious.com careers.cubestores.nl careers.definedcrowd.com
  careers.distribusion.com careers.dovetailgames.com careers.efi.int careers.electude.com careers.elevensports.com careers.eurol.com careers.eventim.nl
  careers.fasttrack.ai careers.filestage.io careers.finaloop.com careers.flextrade.com careers.flower.ai careers.flymya.com careers.genelec.com
  careers.geopostcodes.com careers.glassix.com careers.go7.io careers.hostaway.com careers.hyplus-group.com careers.ibanfirst.com careers.ideal.nl
  careers.isabel.eu careers.isentia.com careers.janegoodall.org careers.jobiqo.com careers.jumpfactor.net careers.kinly.com careers.kiwihr.com
  careers.klekt.com careers.krikri.gr careers.mgid.com careers.mindfulsouls.com careers.mobalytics.gg careers.moby.co careers.mossery.co careers.msan.hr
  careers.mudwtr.com careers.multisafepay.com careers.mws.com careers.netdata.cloud careers.nira.com careers.nodalview.com careers.nuuvem.com
  careers.obilet.com careers.oneway.bike careers.openvpn.net careers.orcam.com careers.otovo.com careers.paipartners.com careers.patsnap.com
  careers.peoplekeep.com careers.phished.io careers.photoaid.com careers.priva.com careers.recaresolutions.com careers.rentman.io careers.reshapebiotech.com
  careers.road.io careers.sabbar.com careers.safetica.com careers.sagalegal.io careers.scanbot.io careers.scholarshipowl.com careers.scout.org
  careers.seetickets.com careers.seetickets.fr careers.skinvision.com careers.smartpatient.eu careers.snapengage.com careers.soda.io
  careers.solutions4delivery.com careers.soundboks.com careers.sqills.com careers.staffmatch.com careers.stereolabs.com careers.synspective.com
  careers.tameson.com careers.teamleader.eu careers.tellent.com careers.ticketmatic.com careers.trackman.com careers.tradezella.com careers.transperfect.com
  careers.travelaudience.com careers.twipemobile.com careers.uab-online.com careers.unisgroup.com careers.unu.edu careers.usehatchapp.com
  careers.venuereport.com careers.vidiq.com careers.voortman.net careers.xe.gr careers.xsens.com careers.xyleme.com jobs.21buttons.com jobs.3bscientific.com
  jobs.adikteev.com jobs.airbrake.io jobs.airmedia.org jobs.america-today.com jobs.anyone.com jobs.api.video jobs.apideck.com jobs.apptweak.com
  jobs.armadamusic.com jobs.armstark.com jobs.arturia.com jobs.arztkonsultation.de jobs.aviapartner.aero jobs.bakkerijaernoudt.be jobs.bankvanbreda.be
  jobs.bettyblocks.com jobs.bigcartel.com jobs.bimcollab.com jobs.binkies3d.com jobs.blink.it jobs.bofrost.be jobs.bogestra.de jobs.bold.co jobs.channable.com
  jobs.channelengine.com jobs.clockin.de jobs.convious.com jobs.core-backbone.com jobs.cozycozy.com jobs.crazygames.com jobs.creoline.com jobs.crisisgroup.org
  jobs.dealr.cloud jobs.demv-systems.de jobs.designeroutletsoltau.com jobs.digistore24.com jobs.ec-nantes.fr jobs.eclecticiq.com jobs.ecodms.de
  jobs.effectory.com jobs.enky.com jobs.fcb.ch jobs.fmtcsafety.com jobs.freeday.ai jobs.fulfil.io jobs.funda.nl jobs.getlinkgroup.com jobs.getmimo.com
  jobs.goboony.com jobs.goldrepublic.com jobs.govocal.com jobs.graz.at jobs.greatexpectations.io jobs.greenpeace.de jobs.greenpeace.org.uk
  jobs.gts-systems.com jobs.handshq.com jobs.holded.com jobs.hygraph.com jobs.idealo.com jobs.ikbenfrits.nl jobs.ilost.co jobs.innergy.com jobs.invers.com
  jobs.isc.org jobs.jabama.com jobs.janitza.de jobs.jouwweb.nl jobs.kfzteile24.de jobs.kleineskraftwerk.de jobs.knuddels.de jobs.kriptomat.io
  jobs.lefourgon.com jobs.lessonup.com jobs.liebscher-bracht.com jobs.luamaya.com jobs.luckyduckgames.com jobs.luminus.be jobs.m-way.ch jobs.maesmobility.be
  jobs.maibornwolff.de jobs.marliesdekkers.com jobs.masterplan.com jobs.maxima.com jobs.meiller.com jobs.melitta-group.com jobs.miceoperations.com
  jobs.milch.com jobs.mimo.org jobs.mvrdv.com jobs.myposter.de jobs.naturalheroes.nl jobs.octogate.de jobs.officient.io jobs.omniaretail.com
  jobs.onlinepaymentplatform.com jobs.onramper.com jobs.opencorporates.com jobs.optios.net jobs.overclockers.co.uk jobs.papperts.de
  jobs.partena-professional.be jobs.phlearn.com jobs.presspage.com jobs.profuomo.com jobs.publitas.com jobs.pvcase.com jobs.railnova.eu jobs.realworks.nl
  jobs.reepay.com jobs.relive.cc jobs.relive.com jobs.resa.be jobs.rivieramaison.com jobs.rockstart.com jobs.roxyleisure.co.uk jobs.salvex.com
  jobs.scrappbook.de jobs.searchmetrics.com jobs.seenotretter.de jobs.settlemint.com jobs.shiftbase.com jobs.snappet.org jobs.sofatutor.com jobs.softgames.com
  jobs.softgames.de jobs.soundsnap.com jobs.speakap.com jobs.spocket.co jobs.steuerberaten.de jobs.studocu.com jobs.studytube.nl jobs.styla.com
  jobs.supernova.io jobs.surfly.com jobs.tadaaz.be jobs.tbibank.bg jobs.tente.com jobs.ticketswap.com jobs.tilaa.com jobs.tix.nl jobs.tonyschocolonely.com
  jobs.transportenvironment.org jobs.trustup.be jobs.twenix.com jobs.ubimet.com jobs.untis.com jobs.vanroey.be jobs.vario-software.de jobs.vito.be
  jobs.vivafitness.de jobs.vollebak.com jobs.vshn.ch jobs.walraven.com jobs.web1on1.chat jobs.wehorse.com jobs.weverducre.com jobs.wibra.nl
  jobs.worldstream.com jobs.yaya.eu karriere.kapten-son.com karriere.luamaya.com karriere.plusnet.de karriere.trendtours.de karriere.umweltbundesamt.at
  work.eventix.io`);

export const RADANCY_HOSTS = unpack(`
  www.careers.ford.com www.jobs.abbott jobs.carrier.com jobs.knitwellgroup.com search.jobs.barclays careers.kroll.com www.disneycareers.com
  careers.rochesterregional.org www.ttecjobs.com jobs.saia.com jobs.chsinc.com jobs.vantive.com
  careers.3m.com careers.aam.com careers.adeccogroup.com careers.akronchildrens.org careers.aldi.us careers.alexion.com careers.alterdomus.com
  careers.amgen.com careers.aoshearman.com careers.archwellhealth.com careers.arm.com careers.astrazeneca.com careers.ba.com careers.bat.com careers.bdo.co.uk
  careers.blackrock.com careers.bluecrossmn.com careers.bupa.com.au careers.caresource.com careers.cargill.com careers.chevron.com careers.chipotle.com
  careers.citynational.com careers.clover.com careers.consoreng.com careers.cshs.org careers.dauch.com careers.dxl.com careers.ehab.com careers.enhabit.com
  careers.equinox.com careers.evotec.com careers.fdjunited.com careers.g4s.com careers.hager.com careers.halliburton.com careers.harris.com careers.hcsc.com
  careers.healthmarkets.com careers.heraeus.com careers.iconplc.com careers.iehp.org careers.ing.com careers.irobot.com careers.jackhenry.com
  careers.jazzpharma.com careers.johnmuirhealth.com careers.keurigdrpepper.com careers.l3harris.com careers.lambweston.com careers.leidos.com
  careers.loreal.com careers.lyrahealth.com careers.massmutual.com careers.maximhealthcare.com careers.mckesson.com careers.memorialcare.org
  careers.methodisthealth.org careers.molinahealthcare.com careers.moodys.com careers.motion.com careers.munichre.com careers.netapp.com careers.ochsner.org
  careers.onemedical.com careers.perkinelmer.com careers.petco.com careers.primark.com careers.questdiagnostics.com careers.sensient.com
  careers.sharkninja.com careers.sharp.com careers.solutionhealth.org careers.soundphysicians.com careers.stanfordchildrens.org careers.staples.com
  careers.sumup.com careers.sunrun.com careers.synopsys.com careers.sysco.ca careers.sysco.com careers.syscoireland.com careers.terracon.com
  careers.tuigroup.com careers.uhg.com careers.unilever.com careers.unitedhealthgroup.com careers.universityhealth.com careers.usa.edu careers.veeam.com
  careers.verramobility.com careers.virginmoney.com careers.walmart.ca careers.webfleet.com careers.weitz.com careers.wipfli.com
  careers.wolverineworldwide.com careers.yvr.ca emplois.adeccogroup.com emplois.bd.com emplois.disneycareers.com emplois.greystar.com emplois.underarmour.com
  jobs.advancedtech.com jobs.americancareercollege.edu jobs.appliedmaterials.com jobs.aus.com jobs.avalonbay.com jobs.baxter.com jobs.bd.com jobs.bidmc.org
  jobs.biolifeplasma.com jobs.boeing.com jobs.cancer.org jobs.capitalone.co.uk jobs.carnival.com jobs.carnivalcorp.com jobs.carolinaeasthealth.com
  jobs.catalina.com jobs.cb2.com jobs.cedars-sinai.edu jobs.chipotle.ca jobs.chipotle.co.uk jobs.chipotle.com jobs.citi.com jobs.citibank.co.kr
  jobs.citizensbank.com jobs.comcast.com jobs.coop.co.uk jobs.cooperhealth.org jobs.crateandbarrel.com jobs.csipharmacy.com jobs.cvhp.org
  jobs.delltechnologies.com jobs.directtv.com jobs.directv.com jobs.empower.com jobs.encoreglobal.com jobs.eversource.com jobs.gategroup.com
  jobs.geisinger.org jobs.genpt.com jobs.greatclips.com jobs.greystar.com jobs.hbfuller.com jobs.heraeus.com jobs.hsni.com jobs.ikea.com jobs.intuit.com
  jobs.jabil.com jobs.jjill.com jobs.kansashealthsystem.com jobs.kindredhealthcare.com jobs.ledvance.com jobs.lindt.co.uk jobs.lindtusa.com jobs.mattel.com
  jobs.mayoclinic.org jobs.mobilityworks.com jobs.mt.com jobs.myworldline.com jobs.nm.org jobs.onemainfinancial.com jobs.ontrac.com jobs.paloaltonetworks.com
  jobs.parexel.com jobs.pattersoncompanies.com jobs.performancehealth.com jobs.perkinelmer.com jobs.pge.com jobs.premisehealth.com jobs.psav.com
  jobs.radancy.com jobs.raymondjames.com jobs.rchsd.org jobs.revvity.com jobs.rexhealth.com jobs.sanofi.com jobs.santanderbank.com jobs.schwabjobs.com
  jobs.scjohnson.com jobs.sixflags.com jobs.spectrum.com jobs.stemcell.cn jobs.stemcell.com jobs.stjosephshealth.org jobs.takeda.com jobs.thefreshmarket.com
  jobs.thetorocompany.com jobs.uiowa.edu jobs.uncmedicalcenter.org jobs.unifirst.com jobs.veolia.com jobs.vinci.com jobs.walgreens.com jobs.wegmans.com
  jobs.westcoastuniversity.edu karriere.adeccogroup.com karriere.dell.com karriere.galeria.de karriere.greystar.com www.kaiserpermanentejobs.org www.commonspirit.careers`);

export const FINDLY_HOSTS = unpack(`
  careers.westernunion.com jobs.adventhealth.com jobs.criver.com 
  careers.aah.org careers.advocatehealth.org careers.allinahealth.org careers.archildrens.org careers.canon.ca careers.cnhindustrial.com
  careers.compass-canada.com careers.delawarenorth.com careers.deltek.com careers.dxc.com careers.edwardjones.ca careers.edwardjones.com careers.hgv.com
  careers.homedepot.com careers.jupitermed.com careers.lasenza.com careers.lb.com careers.ledger.com careers.northside.com careers.radissonhotelsamericas.com
  careers.relativity.com careers.remitly.com careers.salemhealth.org careers.scripps.org careers.stellantis.com careers.symphonytalent.com careers.td.com
  careers.totalwine.com careers.travelers.com careers.uhhospitals.org careers.upmc.com careers.victoriassecret.com careers.whitecastle.com jobs.99only.com
  jobs.adt.com jobs.clevelandcliffs.com jobs.clevelandclinic.org jobs.northside.com jobs.northwell.edu jobs.nyulangone.org jobs.riotinto.com jobs.td.com
  jobs.universalparks.com jobs.utsouthwestern.edu jobs.vanguard.com join.adventhealth.com`);

/**
 * PageUp customers on the vendor's own host, `customer~site~language`, from the public URL index of Common Crawl (six crawls of 2026, 2026-12-30). One request reads one (lib/market/pageup-board.mjs).
 * Customer 218 is the vendor's own test site ("SuperHero 2026") and is not on this list; it was read once, so its rows stay, named as what they are. California State University (873) is read as one list: it holds every job of its 23 campuses, whose own hosts are therefore not in PAGEUP_HOSTS.
 */
export const PAGEUP_CUSTOMERS = Object.freeze(`
  375~cw~en 391~cw~en 399~caw~en 434~caw~en 434~nel~en 438~caw~en 449~caw~en 454~caw~en 454~cnzw~en 470~pa~en 470~prs~en 470~smiggle~en 474~caw~en 493~new~en
  497~macq~en 497~vantage~en 507~caw~en 511~cw~en 513~cw~en 513~ind~en 527~caw~en 529~caw~en 530~caw~en 532~caw~en 533~caw~en 535~sus~en 541~cw~en 547~cw~en 547~eon~en
  593~cw~en 595~cw~en 612~cw~en 619~cau~en 621~cw~en 649~cw~en 659~cw~en 669~cw~en-us 671~cw~en-us 674~cw~en-us 676~cw~en 680~cwtetratech~en 683~costa~en 688~cwlive~en
  695~cw~en-us 709~cw~en 720~cw~en 726~cw~en-us 737~cw~en 739~domayne~en 739~hiw~en 739~hn~en 742~cw~en-us 743~cw~en-us 744~cw~en 744~cwnz~en 756~cw~en-us 759~cw~en
  760~cw~en 768~cw~en 773~cw~en-us 774~cw~en 782~cw~en-us 784~cw~en 788~cw~en-us 789~cw~en-us 790~cw~en-us 792~cw~en-us 795~cw~en 798~cg~en 798~cw~en 800~cw~en 806~cw~en
  819~cw~en-us 820~cw~en-us 821~cw~en-us 822~amherst~en-us 822~cw~en-us 822~lowell~en-us 823~cw~en-us 841~cw~en 851~cw~en-us 856~cw~en-us 858~cw~en-us
  858~studentjobs~en-us 859~cw~en-us 860~cw~en-us 864~cw~en-us 865~cw~en-us 867~cw~en-us 871~cw~en-us 873~cw~en-us 875~cw~en-us 876~cw~en-us 878~cw~en-us 883~cw~en-us
  885~cw~en-us 887~cw~en 889~cw~en 889~usw~en 892~caw~en 895~cw~en 901~ht~en 903~cw~en 908~cw~en 915~cw~en 920~cw~en 923~cw~en 938~cw~en 941~cw~en 949~cw~en 953~cw~en 
  957~cw~en 962~cw~en-us 965~cw~en 967~cw~en-us 968~cw~en-us 969~cw~en-us 973~cw~en 977~cw~en-us 978~cw~en-us 979~cw~en-us 980~cw~en-us 988~cw~en 996~cw~en-us 997~cw~en-us
  1000~cw~en 1001~cw~en 1007~cw~en-us 1009~cw~en-us 1010~cw~en-us 1020~cw~en-us 1027~cw~en 1028~cw~en-us 1040~cw~en 1041~cw~en 1045~cw~en-us
  1047~cw~en-us 1049~cw~en-us 1053~cw~en 1054~cw~en-us 1058~cw~en 1065~cw~en 1066~cw~en 1071~cw~en 1071~idncw~en 1072~in~en 1080~cw~en 1086~cw~en-us
  1087~cw~en-us 1090~cw~en-us 1094~cw~en-us 1095~cw~en-us 1106~cw~en 1111~cw~en 1112~ehq~en 1121~cw~en 1125~cw~en-us 1126~cw~en-us 1128~cw~en-us 1131~cw~en-us
  1133~cw~en-us 1146~cw~en 1151~cw~en-us 1152~cw~en-us 1167~cw~en 1174~cw~en-us 1188~cw~en 1202~cw~en 1216~cw~en-us 1219~cw~en-us 1220~cw~en 1232~cw~en-us
`.trim().split(/\s+/));

export const PAGEUP_HOSTS = unpack(`
  jobs.illinoisstate.edu careers.jcu.edu.au www.utoledo.edu careers.tafensw.edu.au careers.lsuhsc.edu careers.usc.edu.au www.jwu.edu jobs.jwu.edu
  careers.untsystem.edu careers.rldatix.com careers.lctcs.edu jobs.wichita.edu
  careers.adairs.com.au
  career.qu.edu careers.abc.net.au careers.adelaide.edu.au careers.ahpra.gov.au careers.airservicesaustralia.com
  careers.alaska.edu careers.alintaenergy.com.au careers.amsa.gov.au careers.aremedia.com.au careers.artscentremelbourne.com.au careers.astonmartin.com
  careers.bedbathntable.com.au careers.boral.com.au careers.bsl.org.au careers.calor.co.uk 
  careers.catholic.tas.edu.au careers.compass-group.com.au 
  careers.cwi.edu careers.davidjones.com.au
  careers.deakin.edu.au careers.designsingapore.org careers.dha.gov.au careers.dmu.edu careers.drexel.edu careers.evernew.ca
  careers.forevernew.com.au careers.frasersproperty.com.au careers.hacc.edu careers.hcf.com.au careers.hkhs.com 
  careers.indwes.edu careers.jccc.edu careers.jsu.edu careers.k-state.edu careers.lindt.com.au careers.linfox.com
  careers.marist.edu careers.massachusetts.edu careers.mater.org.au careers.mineralresources.com.au 
  careers.mmg.com careers.moretonbay.qld.gov.au careers.msu.edu careers.mtsu.edu careers.myer.com.au careers.naa.gov.au careers.norc.org
  careers.officeworks.com.au careers.oxy.edu careers.peteralexander.com.au careers.pfdfoods.com.au careers.qube.com.au
  careers.rac.com.au careers.rejectshop.com.au careers.rmu.edu careers.rpi.edu careers.sahealth.sa.gov.au
  careers.sapowernetworks.com.au careers.sawater.com.au careers.scsu.edu careers.seqwater.com.au careers.sony.com.sg
  careers.sportsgirl.com.au careers.star.com.au careers.stlcc.edu careers.sussan.com.au careers.suzannegrae.com.au 
  careers.topgolf.com.au careers.uah.edu careers.umassd.edu careers.umassp.edu careers.upstate.edu careers.utas.edu.au
  careers.utoledo.edu careers.virginaustralia.com careers.visy.com careers.widener.edu careers.wintv.com.au careers.youi.com.au jobs.anu.edu.au
  jobs.boisestate.edu jobs.calvarycare.org.au jobs.citadel.edu jobs.du.edu jobs.ferris.edu
  jobs.foxsports.com.au jobs.foxtel.com.au jobs.hgtc.edu jobs.hku.hk jobs.latrobe.edu.au jobs.lcc.edu jobs.muohio.edu jobs.northmemorial.com jobs.otc.edu
  jobs.pepperdine.edu jobs.rollins.edu jobs.rowan.edu jobs.sandiego.edu jobs.shu.edu jobs.tcu.edu jobs.unicef.org
  jobs.unimelb.edu.au jobs.upstate.edu`);

/** Lidl, one program in every country (schwarz-board.mjs). */
export const LIDL_SITES = unpack(`
  jobs.lidl.de careers.lidl.com careers.lidl.co.uk jobs.lidl.ie emplois.lidl.fr team.lidl.ch jobs.lidl.hu jobs.lidl.bg karriere.lidl.at
  werkenbijlidl.nl kariera.lidl.pl lavoro.lidl.it empleo.lidl.es kariera.lidl.cz karriere.lidl.dk jobb.lidl.se tyopaikat.lidl.fi werkenbijlidl.be
  cariere.lidl.ro kariera.lidl.sk karijera.lidl.hr kariera.lidl.si karijera.lidl.rs karjera.lidl.lt karjera.lidl.lv karjaar.lidl.ee kariera.lidl.gr
`);

/**
 * Sites read by happydance-board.mjs whose job addresses end in a name, not in a number: host -> how a job's path reads (group 1: the job's id, group 2 if any: its words) and which parts
 * of the site map to read. Mercedes-Benz writes each job once in each language with the same last code. Not here: jobs.colruytgroup.com, whose map (5,173) still lists closed jobs.
 */
export const NAMED_JOBS = Object.freeze({
  'careers.cloud.com': { job: /^\/jobs\/([a-z0-9][a-z0-9-]{7,})\/?$/i }, 'careers.situsamc.com': { job: /^\/job-detail\/([a-z0-9][a-z0-9-]{7,})\/?$/i },
  'jobs.mercedes-benz.com': { job: /^\/[a-zA-Z]{2,4}\/(?=.*-(mer[0-9a-z]+)$)(.+)-\d+-mer[0-9a-z]+$/, parts: /\/(en|de|enUS|hu)-sitemap\.xml$/ },
  // Accenture: one file of job numbers a country, 30,069 open jobs on 2026-12-30 (its Workday list shows 2,000 at a time and its categories add up to twice that). The address holds no word of
  // the title (`bare`), so a job is listed once its page was opened: `first` countries first, `pages` a run, and never one the lake holds on Accenture's Workday board (`twin`).
  'www.accenture.com': { index: '/sitemap-index.xml', parts: /\/[a-z]{2}-[a-z]{2}\/jobpostings-sitemap\.xml$/, job: /^\/[a-z]{2}-[a-z]{2}\/careers\/jobdetails\?id=([A-Z0-9][A-Z0-9-]{3,})_[a-z-]{2,7}$/i, bare: true, first: /\/(us|ca)-en\//, pages: 1200, twin: 'workday:accenture|' },
  // Gap Inc. (4,538 open jobs on 2026-12-30, none of them held: robots.txt closes its search and not its job pages) writes the job as /w33/78/<title>; Lee Health as /job/21857/<title, unit and town>.
  'www.gapinc.com': { name: 'Gap Inc.', job: /^\/en-us\/jobs\/(w\d\d\/\d\d\/([^/]+))\/?$/, pages: 1200 },
  'jobs.leehealth.org': { name: 'Lee Health', job: /^\/job\/(\d+)\/([^/]+)\/?$/, bare: true, pages: 600 },
  // Sport Clips: 3,466 salon jobs in one feed, each with its place ("US, Arizona, Buckeye | Hair Stylist | $10 - $25 | Ref: ...") and day.
  'jobs.sportclips.com': { name: 'Sport Clips', feed: '/feeds/jobs-rss' },
  // Johns Hopkins Medicine: 1,121 jobs, the address says title, department, state, town and hospital in one line, so the page is asked.
  'jobs.hopkinsmedicine.org': { name: 'Johns Hopkins Medicine', job: /^\/job\/(\d+)\/([^/]+)\/?$/, bare: true, pages: 1200 },
  'careers.cleanharbors.com': { name: 'Clean Harbors', job: /^\/job\/[0-9a-f]{24}\/(?<title>[^/]+)\/.*\/(?<id>\d+)\/?$/, pages: 1200 },   // the first part is the department; 49 of them hold 1,072 jobs
  'careers.encompasshealth.com': { name: 'Encompass Health', parts: /\/jobs-sitemap\.xml$/, job: /^\/job\/(?<title>[^/]+)\/(?<town>[^/]+)-(?<state>[a-z]{2})\/(?<id>\d+)\/?$/, pages: 600, pace: 10000 },   // 2,317 jobs; robots.txt asks for ten seconds between two requests
  'careers.travelandleisureco.com': { name: 'Travel + Leisure', job: /^\/jobs\/([a-z0-9][a-z0-9-]{7,})\/?$/, bare: true, pages: 900, pace: 5000 },   // the address runs title, resort and town together
  // 2026-12-30: 173 of the 483 best-known employers looked up by name had fewer than 60 jobs in the lake; these are the ones whose own site has a map of its jobs.
  'jobs.pizzahut.com': { name: 'Pizza Hut', index: '/sitemap_index.xml', parts: /\/jobs-sitemap\.xml$/, job: /^\/job\/(?<title>[^/]+)\/(?<town>[^/]+)-(?<state>[a-z]{2})\/(?<id>[A-Za-z0-9-]*\d[A-Za-z0-9-]*)\/?$/, pages: 300, pace: 10000 },   // 20,599
  'careers.christushealth.org': { name: 'CHRISTUS Health', index: '/files/sitemap/sitemap.xml', job: /^\/(?:[a-z-]+\/)?opportunity\/(?<title>.+)-(?<id>\d+)\/?$/, pages: 1200 },
  'careers.societegenerale.com': { name: 'Societe Generale', index: '/sitemap.xml', job: /^\/(?:en\/job-offers|offres-d-emploi)\/(?<title>.+)-(?<id>[0-9][0-9A-Z]*)-(?:en|fr)\/?$/, pages: 900 },
  'www.werkenbijabnamro.nl': { name: 'ABN AMRO', index: '/sitemap.xml', parts: /\/sitemap\.vacancy\.xml$/, job: /^\/(?:en\/)?vaca(?:ture|ncy)\/(?<id>\d+)\/(?<title>[^/]+)\/?$/, pages: 300 },
  'jobs.migros.ch': { name: 'Migros', index: '/de/jobs-sitemap.xml', job: /^\/(?:de\/)?unsere-unternehmen\/job\/[^/]+\/(?<title>[^/]+)\/(?<id>[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/?$/, pages: 600 },
  // Wendy's restaurants and their owners (16,963 jobs, the number its own search says; its Workday board holds 1,846 of other places). The map says the day of each job, the oldest of 2018, and the page the place.
  'wendys-careers.com': { name: "Wendy's", index: '/wp-content/themes/wendys/site-map.php', job: /^\/job-search\/posting\/(?<title>[^/]+)\/(?<id>\d+)\/?$/, days: true, search: 'wendys', pages: 300, pace: 2500 },
  // Aramark (5,645): robots.txt names a map that is not there; the list is beside it, the way Appcast builds its sites (Pizza Hut and Encompass Health too). It asks for ten seconds between two requests.
  'careers.aramark.com': { name: 'Aramark', index: '/jobs-sitemap.xml', job: /^\/job\/(?<title>[^/]+)\/(?<town>[^/]+)-(?<state>[a-z]{2})\/(?<id>\d+)\/?$/, pages: 300, pace: 10000 },
  'www.governmentjobs.com': { list: 'neogov', pace: 700 },   // the public employers of the United States that hire through NEOGOV, each under its own name
  // 2027-01-01: two hiring systems that publish one map of the open jobs of all their employers (tenant-map-board.mjs): 48,389 jobs at 9,428 employers and 1,772 at 240, none of them held.
  'careers.hireology.com': { list: 'hireology', pace: 4000 },   // 2027-01-02: at one page a second it refused after 168 pages and the next day after 10
  'careers.jobscore.com': { list: 'jobscore', pace: 1500 },
  // 2027-01-01: the largest employers were held only as far as the shared list reads them (jobs near one candidate, or the answers to six search words) and called whole: Amazon 1,375 of 20,341, Apple 1,728 of
  // 6,774, Google 1,025 of 2,447, Meta 986 of 1,526. Each site allows its own list of every job. `seed`: the board whose rows already say what a page says; `at`: the map writes an address that leads to this one.
  'www.amazon.jobs': { name: 'Amazon', employer: 'amazon', list: 'amazon' },
  'jobs.apple.com': { name: 'Apple', employer: 'apple', list: 'apple' },
  'www.google.com': { name: 'Google', employer: 'google', index: '/about/careers/applications/jobs/sitemap.xml', at: ['https://careers.google.com/', 'https://www.google.com/about/careers/applications/'], job: /^\/about\/careers\/applications\/jobs\/results\/(?<id>\d+)-(?<title>[^/]*)\/?$/, seed: 'sharedlist:google', page: 'af_initdata', pages: 1000 },
  'www.metacareers.com': { name: 'Meta', employer: 'meta', index: '/jobsearch/sitemap.xml', job: /^\/profile\/job_details\/(\d+)\/?$/, bare: true, seed: 'sharedlist:meta', pages: 1000 },
  'careers.tencent.com': { name: 'Tencent', employer: 'tencent', list: 'tencent' },
  // 2026-12-30: their Workday boards ask not to be read (305 boards do); these sites are their own, allow it and list every job. On the first three the page's "apply" says the place.
  'careers.cygnetgroup.com': { name: 'Cygnet', parts: /\/job_listing-sitemap\d*\.xml$/, index: '/sitemap_index.xml', job: /^\/job\/(?<id>(?<title>[a-z0-9][a-z0-9-]{3,}))\/?$/, pages: 300 },
  'www.fugro.com': { name: 'Fugro', parts: /\/sitemap\/vacancies\.xml$/, job: /^\/careers\/jobs\/(?<id>[A-Z]+\d+)-(?<title>[^/]+)\/?$/, pages: 300 },
  'www.home.sandvik': { name: 'Sandvik', job: /^\/en\/careers\/job-search\/[^/]+\/(?<id>[A-Z]+\d+)\/?$/, bare: true, pages: 600 },
  'jobs.kenvue.com': { name: 'Kenvue', parts: /\/sitemap-[0-9a-z]+-[a-z]{2}(?:-[a-z]{2})?\.xml$/, job: /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?<title>[^/]+)\/job\/(?<id>[0-9A-F]{32})\/?$/, pages: 300 },
  'careers.insmed.com': { name: 'Insmed', index: '/sitemap.php', job: /^\/posting\/(?<title>[^/]+)\/(?<id>R\d+)\/?$/, pages: 300 },
  'jobs.ucf.edu': { name: 'University of Central Florida', job: /^\/jobs\/([a-z0-9][a-z0-9-]{7,})\/?$/, pages: 300, pace: 5000 },
  // Clinch and one more builder: on no board the lake reads, or only in part there (Wisconsin's Workday board lists 100 at a time).
  'jobs.wisc.edu': { name: 'University of Wisconsin-Madison', employer: 'wisconsin', job: /^\/jobs\/([a-z0-9][a-z0-9-]{7,})\/?$/, pages: 600, pace: 5000 },
  'opportunities.columbia.edu': { name: 'Columbia University', job: /^\/jobs\/([a-z0-9][a-z0-9-]{7,})\/?$/, pages: 900, pace: 5000 },
  'careers.halfordscareers.com': { name: 'Halfords', job: /^\/jobs\/([a-z0-9][a-z0-9-]{7,})\/?$/, pages: 600, pace: 5000 },
  'careers.crocs.com': { name: 'Crocs', job: /^\/(?:[a-z]{2}-[a-z]{2}\/)?jobs\/(?<title>.+)-(?<id>\d+)-jobs--[^/]*\/?$/, pages: 600 },
  // Danone's map is written in two ways that take turns from one minute to the next; the one without /jobs/ leads to a page that is not there.
  'careers.danone.com': { name: 'Danone', parts: 'any', at: [/\/en-global\/(?=[^/]+-\d{4,}-[a-z]{2}-[a-z]{2,3}\.html)/, '/en-global/jobs/'], job: /^\/en-global\/jobs\/(?<title>[^/]+)-(?<id>\d{4,})-[a-z]{2}-[a-z]{2,3}\.html$/, pages: 900 },
  ...SITE_MAP_SITES,   // one line a site: site-map-sites.mjs
  'careers.db.com': { name: 'Deutsche Bank', employer: 'deutschebank', list: 'beesite' },
  ...Object.fromEntries(LIDL_SITES.map(h => [h, { name: 'Lidl', employer: 'lidl', list: 'schwarz' }])),
});

/** (The first lines are other builders' sites with the same two things, a map of every job and job data on each job's page: Dana-Farber and UVM Health by Buyer Advertising, Cloud Software Group by Clinch, SitusAMC, Mercedes-Benz.)
 *  Happydance builds the site and another system holds the jobs. Of its 46 employers these are the ones whose jobs the lake did not have, or whose own system refuses readers (2026-12-30);
 *  the others (Box, Uber, Gartner, Regeneron, BAYADA and so on) are read whole from their own system. */
export const HAPPYDANCE_HOSTS = Object.freeze([...unpack(`
  uvmhealthcareers.org careers.cloud.com careers.situsamc.com jobs.mercedes-benz.com www.accenture.com www.gapinc.com jobs.leehealth.org jobs.sportclips.com jobs.hopkinsmedicine.org careers.cleanharbors.com careers.encompasshealth.com careers.travelandleisureco.com jobs.pizzahut.com careers.christushealth.org careers.societegenerale.com
  www.werkenbijabnamro.nl jobs.migros.ch wendys-careers.com careers.db.com careers.aramark.com careers.tencent.com www.amazon.jobs jobs.apple.com www.google.com www.metacareers.com
  careers.cygnetgroup.com www.fugro.com www.home.sandvik jobs.kenvue.com careers.insmed.com jobs.ucf.edu jobs.wisc.edu careers.halfordscareers.com careers.crocs.com opportunities.columbia.edu www.governmentjobs.com careers.hireology.com careers.jobscore.com careers.danone.com
  careers.dana-farber.org
  careers.hubspot.com
  careers.aristocrat.com careers.caterpillar.com careers.cognizant.com careers.cushmanwakefield.com careers.equifax.com careers.evokeplc.com careers.flutteruki.com
  careers.gulfstream.com careers.hilti.group careers.mgmresorts.com careers.prattindustries.com careers.richemont.com careers.thrivent.com jobs.adp.com jobs.fidelity.com
  jobs.nationalgrid.com jobs.sap.com`), ...Object.keys(SITE_MAP_SITES), ...LIDL_SITES]);

/** NAS Recruitment builds the site (2026-12-30, nas-board.mjs): host -> the employer's name as people write it (the site's list does not carry it). */
export const NAS_SITES = Object.freeze({
  'careers.metrohealth.org': 'MetroHealth', 'careers.express.com': 'Express', 'jobs.redlobster.com': 'Red Lobster',
  'jobs.olivegarden.com': 'Olive Garden', 'jobs.longhornsteakhouse.com': 'LongHorn Steakhouse', 'careers.cheddars.com': "Cheddar's Scratch Kitchen", 'careers.yardhouse.com': 'Yard House', 'careers.thecapitalgrille.com': 'The Capital Grille',
  'jobs.rossstores.com': 'Ross Stores', 'lanl.jobs': 'Los Alamos National Laboratory', 'careers.oatey.com': 'Oatey', 'jobs.unitedrentals.com': 'United Rentals', 'huntington-careers.com': 'Huntington', 'jobs.bahamabreeze.com': 'Bahama Breeze', 'careers.eddiev.com': "Eddie V's Prime Seafood", 'careers.ruthschris.com': "Ruth's Chris Steak House", 'careers.chuys.com': "Chuy's", 'careers.seasons52.com': 'Seasons 52',
});

/** Paradox builds the site (2026-12-30): 118 in public DNS, 103 with jobs. Left out are second addresses of a listed site (jobs.loves.com, jobs.supercuts.com inside careers.regiscorp.com and so on) and
 *  Compass Group, whose 14,559 jobs the lake reads from SAP SuccessFactors. Twenty-nine more only wear its chat window and have no list of its making (BHP, McKesson, Olive Garden, Dana-Farber and so on;
 *  run 52741249481): they are read through the system that does make their list. */
export const PARADOX_HOSTS = unpack(`
  www.avisbudgetgroup.jobs trimblecareers.trimble.com careers.thecampbellscompany.com
  careers.nike.com careers.marriott.com careers.t-mobile.com employment.ucsd.edu 
  careers.converse.com careers.labcorp.com careers.nationwide.com
  careers.shoppersdrugmart.ca
  careers.gevernova.com careers.7-eleven.com
  careers.shakeshack.com 
  jobs.freseniusmedicalcare.com careers.loblaw.ca www.campingworldjobs.com careers.elevancehealth.com 
  careers.gflenv.com jobs.mrhandyman.com
  careers.americold.com careers.aptivepestcontrol.com careers.arbys.com careers.auntieannes.com careers.avalara.com careers.avantorsciences.com
  careers.baskinrobbins.com careers.bathandbodyworks.com careers.bonefishgrill.com careers.buffalowildwings.com careers.carmax.com
  careers.carrabbas.com careers.carters.com careers.carvel.com careers.cinnabon.com careers.dunkindonuts.com careers.equinix.com careers.fedex.com
  careers.flemingssteakhouse.com careers.globalp.com careers.highmarkhealth.org careers.hitachi.com careers.hsabank.com careers.inspirebrands.com
  careers.intactfc.com careers.invitationhomes.com careers.jamba.com careers.jimmyjohns.com careers.kfc.com.au careers.loves.com
  careers.mcalistersdeli.com careers.moes.com careers.mvtransit.com careers.nordstrom.com careers.optus.com.au careers.outback.com
  careers.pandoragroup.com careers.patagonia.com careers.pilotcompany.com careers.plantemoran.com careers.playstation.com careers.prohealthcare.org
  careers.regiscorp.com careers.safelite.com careers.schlotzskys.com careers.scissorsscotch.com careers.searhc.org careers.sonicdrivein.com
  careers.stryker.com careers.sunbeltrentals.com careers.taylormorrison.com careers.tiaa.org careers.vialto.com careers.victra.com
  careers.wholefoods.com jobs.aireserv.com jobs.alz.org jobs.atlantiscasino.com jobs.azblue.com jobs.bayer.com jobs.codac.org
  jobs.copenhagenliving.com jobs.drivetime.com jobs.dryerventwizard.com jobs.enchantmentresort.com jobs.fivestarpainting.com jobs.groundsguys.com
  jobs.harrishealth.org jobs.junk-king.com jobs.mollymaid.com jobs.monarchblackhawk.com jobs.montagehealth.org jobs.mosquitojoe.com
  jobs.mrappliance.com jobs.mrrooter.com jobs.onvidahealth.org jobs.osceolaschools.net jobs.playatgila.com jobs.rainbowrestores.com
  jobs.raisingcanes.com jobs.realpropertymgt.com jobs.rentprogress.com jobs.srpcompanies.com jobs.tmcaz.com jobs.valleychildrens.org jobs.vioc.com
  jobs.wesdschools.org jobs.wgu.edu jobs.worldhotels.com jobs.xcelenergy.com
`);

/** Avature builds the site (2026-12-30): host/section that lists the jobs. 89 in public DNS; the others answer with a check for a person (IBM, CBRE, Jacobs), draw their jobs by script (UCSF, Slalom, Gensler),
 *  list none, are a second address of one here, or belong to an employer the lake reads elsewhere (Rohde & Schwarz, Virgin Media O2). */
export const AVATURE_SITES = Object.freeze(Object.fromEntries(unpack(`
  apply.deloitte.com/careers careers.avature.net/main careers.bain.com/jobs careers.baloise.com/careers careers.boozallen.com/careers
  careers.dubaiholding.com/newcareersmarketplace careers.fonterra.com/careers careers.jumeirah.com/jumeirahmarketplace careers.mantech.com/careers
  careers.mt.com/careers careers.nva.com/careers careers.qatarairways.com/global careers.radpartners.com/careers careers.rgp.com/Careers
  careers.rosewoodhotelgroup.com/careers careers.slhs.org/careersmarketplace careers.tennet.eu/careers careers.tesco.com/careers
  careers.tql.com/TQLexternalcareers careers.unicredit.eu/jobsuche careers.unifiservice.com/careers careers.unops.org/careersmarketplace
  jobs.bmc.com/Careers jobs.boreaconstruction.com/BoreaJobs jobs.colorado.edu/jobs jobs.deutschebahngroup.careers/globaljobs jobs.ea.com/careers
  jobs.ermcaviation.com/ermccareers jobs.frequentis.com/careers jobs.helixops.ai/Careers jobs.justice.gov.uk/careers jobs.laitram.com/JobsLaitram
  jobs.enel.com/careers/JobOpenings jobs.lenovo.com/careers jobs.maximarkt.at/MaximarktCareers jobs.monadelphous.com.au/careers jobs.orano.group/jobs jobs.payback.group/careers
  jobs.pomerleau.ca/Jobs jobs.siemens.com/externaljobs jobs.totalenergies.com/careers recruitment.macquarie.com/careers
  ukcareers.unifiservice.com/ukcareersmarketplace www.metlifecareers.com/ml careers.woolworthsgroup.com.au/apply koch.avature.net/careers xerox.avature.net/careers broadinstitute.avature.net/careers maximus.avature.net/careers`).map(x => [x.slice(0, x.indexOf('/')), x.slice(x.indexOf('/') + 1)])));

/** DirectEmployers sites that are the employer's own (its `.jobs` name, its own domain, or where its own career address leads), found 2026-12-30 by one address in public DNS and in the public address index. Left out: employers read on their own hiring system already, states' job portals, and the vendor's copies of other employers. */
// "Name|other name": what the lake calls the same employer on its own hiring system, so that a job held there is not written twice.
/** Career sites on Attrax and the names the lake holds the employer under, the one shown first (site-map-boards.mjs). Found by their own front pages, run 52718455607. */
export const ATTRAX_SITES = Object.freeze({
  'karriere.stroeer.com': 'Ströer', 'wise.jobs': 'Wise',
  'careers.medivet.co.uk': 'Medivet',
  'careers.harvard.edu': 'Harvard University|Harvard',
  'careers.accor.com': 'Accor|AccorHotel|AccorCorpo', 'jobs.experian.com': 'Experian',
  'career.renesas.com': 'Renesas Electronics|Renesas Electronics America|renesaselectronics', 'careers.abbvie.com': 'AbbVie',
  'careers.westernsydney.edu.au': 'Western Sydney University', 'careers.colliers.com': 'Colliers|Colliers1|ColliersInternationalEMEA',
  'careers.tieto.com': 'Tieto|Tietoevry', 'karriere.metro.de': 'METRO|Metromakro', 'careers.metro.it': 'METRO Italia|Metromakro',
  'careers.edfenergy.com': 'EDF Energy|EDF', 'careers.deliveryhero.com': 'Delivery Hero', 'careers.vattenfall.com': 'Vattenfall',
  'careers.airnewzealand.co.nz': 'Air New Zealand', 'careers.henryford.com': 'Henry Ford Health', 'careers.brightspeed.com': 'Brightspeed',
  'jobs.cliffordchance.com': 'Clifford Chance', 'jobs.greeneking.co.uk': 'Greene King', 'careers.westgateresorts.com': 'Westgate Resorts',
  'careers.legalandgeneral.com': 'Legal & General|L&G', 'careers.williamsf1.com': 'Williams Racing|Williams', 'careers.soprasteria.com': 'Sopra Steria|SopraSteria1',
  'careers.wabtec.com': 'Wabtec', 'careers.foodpanda.com': 'foodpanda|Delivery Hero', 'careers.achieve.com': 'Achieve', 'career.mynrma.com.au': 'NRMA',
  'careers.rexel.com': 'Rexel|Rexel1', 'jobs.egis-group.com': 'Egis|EgisGroup', 'careers.rentokil-initial.com': 'Rentokil Initial|RentokilInitial1',
});
export const DEJOBS_SITES = Object.freeze({ 'jobs.enterprise.com': 'Enterprise Mobility|Enterprise', 'careers.waystar.com': 'Waystar', 'aecom.jobs': 'AECOM|Aecom2', 'pearson.jobs': 'Pearson', 'burnsmcd.jobs': 'Burns & McDonnell', 'kimley-horn.dejobs.org': 'Kimley-Horn', 'careers.24hourfitness.com': '24 Hour Fitness', 'grifols.jobs': 'Grifols', 'cuny.jobs': 'City University of New York', 'coloradospringsutilities.jobs': 'Colorado Springs Utilities', 'frontdoor.jobs': 'Frontdoor', 'hawaiipacifichealth.jobs': "Hawai'i Pacific Health", 'honeybaked.jobs': 'HoneyBaked Ham', 'sandia.jobs': 'Sandia National Laboratories', 'mdandersoncareers.jobs': 'MD Anderson Cancer Center', 'perduecareers.jobs': 'Perdue Farms', 'transdevna.jobs': 'Transdev North America', 'upscareers.jobs': 'UPS', 'usp.jobs': 'USP', 'zurichna.jobs': 'Zurich North America', 'texashealth.jobs': 'Texas Health Resources', 'heart.jobs': 'American Heart Association', 'dciinc.jobs': 'Dialysis Clinic, Inc.', 'lawsonproducts.jobs': 'Lawson Products', 'www.caci.jobs': 'CACI', 'teradata.dejobs.org': 'Teradata', 'parhealth.dejobs.org': 'Par Health',
  'ur.jobs': 'United Rentals', 'whitecap.jobs': 'White Cap', 'sanfordcareers.com': 'Sanford Health|Sanford', 'burlingtonstores.jobs': 'Burlington', 'genesishcc.dejobs.org': 'Genesis HealthCare', 'dowjones.jobs': 'Dow Jones', 'jobs.sci-corp.com': 'Service Corporation International',
  'careers.brown-forman.com': 'Brown-Forman', 'tiaa.jobs': 'TIAA', 'graybar.jobs': 'Graybar', 'valmont.jobs': 'Valmont', 'covenanthealth.jobs': 'Covenant Health Texas|Providence', 'sagehospitality.jobs': 'Sage Hospitality|Careers Sagehospitality',
  'careers.tradesmeninternational.com': 'Tradesmen International|Jobs Tradesmen|Careers2 Tradesmen|TradesmenInternational3', 'ryder-drivers.jobs': 'Ryder|Driver Ryder|Rydercareers Ryder|Warehouse Ryder', 'ryder-logistics.jobs': 'Ryder|Driver Ryder|Rydercareers Ryder|Warehouse Ryder',
  'careers.flowserve.com': 'Flowserve', 'idexcorporation.jobs': 'IDEX|Idexcorp', 'driver.epestransport.jobs': 'EPES Transport', 'ghafari.jobs': 'Ghafari' });

/** softgarden: a word without a dot is <word>.softgarden.io, `<word>.career.softgarden.de` and the employers' own addresses are written whole. Public address index (four 2026 crawls) and public DNS. */
export const SOFTGARDEN_HOSTS = Object.freeze(unpack(`
  karriere.bvb.de career.universal-music.de karriere.schuhcenter.de www.fitx.de career.th-deg.de jobs.schuelerhilfe.de
  365grad a-rosa abatec abc-kochwerk abcompanies abeking abel-gruppe abl-technic1 achat-hotels.career.softgarden.de ackerhotel aco-guss aco-passavant acogmbh actemium actemium-schweiz aebjobs aero-pflegedienst aerzener-brot aga agacareit
  agaplesion-bathildis agaplesion-bergedorf agaplesion-catering agaplesion-elisabethenstift agaplesion-hagen agaplesion-hamburg agaplesion-heidelberg agaplesion-jobs agaplesion-karriere agaplesion-kassel agaplesion-logistik
  agaplesion-medizintechnik agaplesion-mittelhessen agaplesion-ratingen agaplesion-reinigung agaplesion-salem agaplesion-schaumburg agaplesion-ulm agaplesion-wuppertal agaplesionbethaniendiakonieggmbh agilitaschweiz.career.softgarden.de
  agnes-karll-schule ahoisteffenhenssler ahorn-hotels aignermunich aircare aixtron akkufischer aktionshaus-wreesmann.career.softgarden.de aktiv-emden aktiv-optik aktiv-shop.career.softgarden.de alcedis alexander-stift alldent-zahnzentrum
  alloheim almato-ag als-germany alsco altenpflegeheim-maria-hilf altmark-zeitarbeit.career.softgarden.de altro andrena angst-pfister angst-pfister-germany ankoe anna-katharinenstiftkarthaus antonia-bvb.career.softgarden.de anyseals
  anytimefitness ap-solut api-web apm-deutschland app-ch apt-alu-products aragonseniorenzentren arcplace ard-media ari-armaturen art-invest artus-bsg.career.softgarden.de arz-darmstadt asambeauty asb-koeln asb-oberhausen asb-saar
  asbgreenworld aschrott-altersheim askanierhaus assure at-sikla.career.softgarden.de athoka ausbildung-awo-chemnitz.career.softgarden.de ausbildung-edeka-struve.career.softgarden.de ausbildung-euronics.career.softgarden.de
  ausbildung-gerhardi.career.softgarden.de ausbildung-gfo-online.career.softgarden.de ausbildung-halbach.career.softgarden.de ausbildung-hh-libri.career.softgarden.de ausbildung-hoeffner.career.softgarden.de
  ausbildung-hoenle.career.softgarden.de ausbildung-josephstift-dresden.career.softgarden.de ausbildung-sankt-josef-hospital.career.softgarden.de ausbildung-schaefer-shop.career.softgarden.de ausbildung-sd-blech.career.softgarden.de
  ausbildung-und-studium-kliniken-heidenheim.career.softgarden.de ausbildung-vita-zahnfabrik.career.softgarden.de austria-raben-group auto-fiegl auto-timmer autogrill autohaus-am-handweiser autohaus-hentschel autohaus-hessengarage
  autopstenhoj auxil-vi avalon-premium-cars avantro avista-oil1 avp-autoland awo-augsburg awo-bb-sued awo-chemnitz.career.softgarden.de awo-nordhessen axians axians-at axianshamcos axiansitbusinesssolutions axianstiservicefactorygmbh
  axxum.career.softgarden.de bachmann-karriere bachmeier.career.softgarden.de back-werk bacon-gebaeudetechnik bad-essen-paracelsus-kliniken.career.softgarden.de bad-gandersheim-paracelsus-kliniken.career.softgarden.de bad-hersfeld
  bad-suderode-paracelsus-kliniken.career.softgarden.de badische-zeitung baeckerei-hensel baeckerei-voigt baeder-vs baeder-wvv.career.softgarden.de baeko-sued-west baerenschule banijay-germany-livegmbh banijay-media
  banijay-productions-germany bankfrick bar-service-losteria.career.softgarden.de barrierefreiheit-deeos-solutions.career.softgarden.de bartec baruti baufi24 bayer04 bdi-jobs bdtjobs beck benefit-fitness beonit berdingbeton
  berentzen-gruppe berghof berghoff bergzeit berlin-industrial-group berlinovo12 bernstein berufmitsinn berufserfahrene-wvv.career.softgarden.de betasystems bethanien-scheibenberg bethesda bewerbung-pg
  bewerbungsprozess-deeos-solutions.career.softgarden.de bgw-bielefeld bhs-sonthofengmbh bhv-kassel bien-zenker-karriere bildungswerk.career.softgarden.de bilthouse bioland biovis-diagnostik bitberlin bitjobs bitkomev bjautomotive
  bk-international blog-hoermann-gruppe.career.softgarden.de bloom-s bluhmsysteme blume2000 bmw-scheller bonner-werkstaetten bonnerwerkstaetten borbet bosch-bkk brabender-tech brainpool brandad
  bremen-paracelsus-kliniken.career.softgarden.de bremskerl breyden broich bruder buecherhallen buehnen buehrmann-gruppe buerger buerokompetenz bug-se building-main building-technologies builtech bundesdruckerei bundt-gmbh bungert
  buo-assistance buo-ba-wue buo-bayern buo-hamburg buo-handwerker buo-hessen buo-mitteldeutschland buo-niedersachsen buo-nrw buo-se buo-womod-mdsc buojobs burgenland burger-group burmester buss butlers butting butz-neumair bw-spielbanken
  bwtjobs bystronic cab-a cadolto callcenter-deeos-solutions.career.softgarden.de campana-schott career.stabilo.com careerplathgroup careers.ari-armaturen.com careers.cembra.ch careers.mpi-cbg.de careers.muehlbauer.de
  careers.spacebase.com caritas-dortmund caritas-mg caritas-salzburg caritasaltenhilfe caritaswohnen caritiva.career.softgarden.de carlsen carmoto-tectum carolinas-intensivpflege carovusjobs castellanova cbre-industries cembra cemo
  centreouestcereales centrotherm-karriere certificate chancenwerk chandonwaller.career.softgarden.de chicco-di-caffe christ-corporate christophorus-gemeinschaft citycompservice cityhotel climaconnect clinton clinton-czechia co-mensch
  co2online12 coachwhisperer colombus-consulting colordruck columbus-clean combine-consulting comco-leasing commerzdirektservice companyocchio confovis1 connect2 contipark-jobs controlexpert cortado cosb cotransa coveris1 cpc-cargo-center
  creditplus cronimet crosslog crown crown-nl crown-nv.career.softgarden.de ctseventim cube-bikes cube-store-chiemsee dahlercompany dallmayr dallmayr-automatenservice dallmayr-kaffee damovo danpower darbo darum-diakonie das-ee
  das-stadtwerk-regensburg dassbach-kuechen datagroup datenschutz-deeos-solutions.career.softgarden.de dauphin dawonia dbh ddg-online.career.softgarden.de dechra.career.softgarden.de deeos-solutions degraf dehag-hospitalitygroup
  dein-apart dello-gruppe delme-klinikum delmenhorst-pluspunkt-apotheke demando depons derpostwirt designoffices dettmer-asset dettmer-reederei deutsche-windtechnik-kg deutsches-spionagemuseum deutschlandradio dfvjobs diakonia
  diakonie-leipzig diakonie-mark-ruhr diakonie-mark-ruhr-pflegen-und-wohnen diakonie-muenchen diakonie-muenster diakonie-stetten diakonie-westsachsen diakoniewerk-essen diakoniewerk-simeon diakonisches-werk dialog-edv die-medienanstalten
  die-muehlenbaecker.career.softgarden.de die-werkstatt-mettingen digitalhub dinnebiergruppe distribution-nord ditting-bau divis dizg djh-hessen.career.softgarden.de djijobs dkrz dlgev dlvjobs dmr-teilhabeundwohnen dohle
  domicil-seniorenresidenzen donner-reuschel dortmund-jobs-teleperformance.career.softgarden.de dps dquadrat dr-arnold dr-hahn drk-gelnhausen drk-hanau drk-oea dth-tiemann dtzberlin duejobs duhjobs1 durbal dvvjobs
  dwlz.career.softgarden.de dwpbank e-f-t e-ms ebenhausen eberhard ebg-gmbh ebk-gruppe eco-schulte-karriere ecotec-bremen edconsulting-recrutement1.career.softgarden.de edeka-rentschler.career.softgarden.de ef-logistik ef-s-automobile
  egfjobs egonzehnder eiferkit einhell eins-karriere eisenwerk-bassum eissele-klima el-pato elbland elblandkliniken.career.softgarden.de elektro-eggers elin elin-deutschland elisabeth-vinzenz1 elmos elpescador elpix
  em-technik.career.softgarden.de emil-frey-kassel-goettingen emil-frey-kuestengarage emil-frey-mainfranken emil-frey-sehner-automobile emil-frey-vogel-automobile emilfrey empolis emsflower emtyconsulting.career.softgarden.de endemolshine
  energie-und-wasser-potsdam engelking enzensberg epcan ernstmueller escp eso-jobs essen-pluspunkt-apotheke ete-jobs ete-jobs-romandie etimex-global eucon eug-immobilien eurobahn eurodata euromobil euronics
  europe-wavestone.career.softgarden.de eurostrand.career.softgarden.de evangelischeskrankenhaus eventim-at evgroup evv-solutions ewr-karriere ewr-netz expopartner exxcellent fachklinik-waldeck fachklinikenradeburg fachkrankenhauscoswig
  factoryhotel faeth fahrwerk fairparken faktor3 familienservice fassmer fbb-gmbh fbg-bremerhaven fbh-berlin fbm-chains fdk fega-schmitt-jobs feintechnik ferdinanddiensthaus-herne.career.softgarden.de feri fire-protection-solutions
  fischer-automobile fislage fitx fkpscorpio flaktgroup flotman flowershotels forst-online franziskus-krankenhaus-berlin freigeist-friends frigel frigotech frittenwerk fritz-kola fritz-kulturgueter fuerstenberg funkwerk-systems
  funkwerk-video gag-karriere ganjobs ganter-group gastronomie-wvv.career.softgarden.de gbs-sozial.career.softgarden.de gdv-dl gebr-neumann geislingerbsl geislingersbg.career.softgarden.de gelsenwasser gemeindepsychiatrie
  gemeinsam-leben.career.softgarden.de gemeinsam-unterstuetzen gempex generationshaus generaxion genest georg-c gepe-peterhoff gerhardi germanwindows germanykyocera gerolsteiner gesundheit-sozialpsychiatrie gesundheitnord1 get-ag-jobs
  geutebrueck gfo-altenhilfe-kreis-olpe gfo-karriere-hospize-sapv gfo-karriere-josefshaus gfo-karriere-karlborromaeusschule gfo-karriere-katholischesbildungszentrumhaan gfo-karriere-kiga-rheinland gfo-karriere-klinik-bruehl
  gfo-karriere-klinik-engelskirchen gfo-karriere-kliniken-bonn gfo-karriere-kliniken-mettmann-sued gfo-karriere-kliniken-niederrhein gfo-karriere-kliniken-rhein-berg gfo-karriere-kliniken-suedwestfalen gfo-karriere-kliniken-troisdorf
  gfo-karriere-kliniken-wissen gfo-karriere-mvz gfo-karriere-reha gfo-karriere-zentrale-verwaltung gfo-karriere-zentrum-bad-honnef gfo-karriere-zentrum-bornheim gfo-karriere-zentrum-dinslaken gfo-karriere-zentrum-koenigswinter
  gfo-karriere-zentrum-oberpleis gfo-karriere-zentrum-rheinberg gfo-karriere-zentrum-rueblinghausen gfo-karriere-zentrum-wissen gfo-online gh-building-services gid-sicherheit globusfachmaerkte glueckwerk gobjobs gocarejobs goewe gotthardt
  gp-joule graf-recke-diakonie graf-recke-stiftung grass-gmbh grbv grenzebach grewe-gruppe grieshaberlog grnjobs gross-energietechnik grossauerco.career.softgarden.de grossmann-berger groupecoc gruma gse-essen guentner
  guh-building-services guh-group gvl-jobs gvp gvs-blankenburg gym80.career.softgarden.de haase-wurst-und-schinken hagemeyer hai-aluminium.career.softgarden.de halbach.career.softgarden.de hallotheo halstenbek.career.softgarden.de
  hamberger-cc hamburgerwohnen hanau hangar901 hans-freitag hans-im-glueck-eigenbetriebe hansa-klima hansaton hanse-haus-karriere hansevision.career.softgarden.de hansimglueck-burgergrill hansimglueck-burgergrill123
  hansimglueck-burgergrill1234 hansimglueck-frankfurt hansimglueck-verwaltung hapaglloyd harders-logistik hardtstiftung1 hardyschmitzgmbh hawle hbbn hdvagaplesion headoffice-kadewe.career.softgarden.de hegemann-gruppe heidekeks
  heigit-jobs heiligenfeld heim-gruppe heinrhuenicke heinrich-haus helitravel hemera hermitage.career.softgarden.de hescuro hesselink-gmbh hessing-foerderzentrum hessing-kliniken heuft heuft-backofenbau.career.softgarden.de
  heumannpharmagmbhcogenericakg hhpv highq hihkarriere.career.softgarden.de hisolutions-at hisolutions1 hits-jobs hlff-jobs hmemetal.career.softgarden.de hmmh hoeffner hoermann-automotive-gustavsburg hoermann-intralogistics
  hoermann-kommunikation hoermann-logistik hoja-food-tec.career.softgarden.de hollflachdachbau.career.softgarden.de hollriede holtzbrinck-careers holzland home24.career.softgarden.de horbach-wirtschaftsberatung horstmanngroup
  hospital-zum-heiligen-geist.career.softgarden.de hotel-osnabrueck hotel-remarque.career.softgarden.de hotel-vier-jahreszeiten-karriere hotelzurpost-bremen hoyer hs-geisenheim hsag hsmt-service htg-net-treysta.career.softgarden.de
  huettig-rompf hundhausen hvd-bb hwp-partner hyfra hypoport icomps ifwuni-hannover igoindustries iisfraunhofer ikajobs.career.softgarden.de ikk-suedwest ikz-berlin im-c imagion immerda in-tec incaseofbeauty.career.softgarden.de inetz
  infinitcx infodas inform-software inizia inkasso-deeos-solutions.career.softgarden.de innotec intensivpflege-binder interroll intersport inway-systems ioer ipd-mv ipp-gruppe iqony irs-group ischebeck isgus
  italy-merz.career.softgarden.de iwl-baunatal.career.softgarden.de iwt-bremen iz-karriere j-fiber jdsports jdsports-denmark jdsports-sweden jobs-ebara-pm.career.softgarden.de jobs-gfo-online.career.softgarden.de
  jobs-lindner-esskultur.career.softgarden.de jobs-teleperformance jobs-tp jobs.3u.net jobs.angst-pfister.com jobs.axians.de jobs.benefit-fitness.de jobs.bergzeit.de jobs.bluebrixx.com jobs.citrus.tel jobs.cube-shop-chiemsee.de
  jobs.dahlercompany.com jobs.dello-gruppe.de jobs.deutsche-windtechnik.com jobs.dji.de jobs.emilfrey.de jobs.familienservice.de jobs.fischer-automobile.de jobs.fkpscorpio.com jobs.fresenius.com jobs.goodgamestudios.com
  jobs.helios-kliniken.de jobs.jdsports.de jobs.kaiserswerther-diakonie.de jobs.kempinski.com jobs.knutzen.de jobs.konzerthaus.de jobs.loeffelhardt.de jobs.ostermann.de jobs.pascom.net jobs.peterpane.de jobs.pluspunkt-apotheke.de
  jobs.premio.de jobs.quick.de jobs.rapunzel.de jobs.ruhrbahn.de jobs.rvk.de jobs.savethechildren.de jobs.selfio.de jobs.sinc.de jobs.sport-conrad.com jobs.steag.com jobs.teleperformance.de jobs.thgeyer.com jobs.uks.eu jobs.veloplus.ch
  jobs.vogelsang.info jobs.volksbank.at jobs.vr-payment.de jobs.werma.com jobs.wiit.cloud jobs.wvv.de jobsbraaker-muehle jobsredsun johannes-hospital johanniter johanniter-foerdererservice.career.softgarden.de johanniter-senioren
  joho-versorgungsgesellschaft jokba jokey jordans-untermuehle josef-hell josefinum josefs-hospital josephstift-dresden jufa-oesterreich jugend-stift jugendherberge jugendherberge-st jugendherberge1 jugendherberge12345 jugendherbergen
  jugendherbergswerk-bayern jugendhilfe-iserlohn julabo julie juris justicegouv k-a-b kade kadewe kaisers-backstube kaisers-backstube1 kaiserswerther-diakonie kaiserswerther-diakonie-altenhilfe kaiserswerther-diakonie-soziale-dienste
  karl-jaspers-klinik karriere-diako karriere-evim-altenhilfe karriere-evim-behindertenhilfe karriere-evim-bildung karriere-evim-jugendhilfe karriere-gnh karriere-igb karriere.bvmw.de karriere.chbeck.de karriere.co2online.de
  karriere.creditreform.de karriere.hoeffner.de karriere.intersport.de karriere.messe-berlin.de karriere.nect.com karriere.rosebikes.de karriere.rundfunkbeitrag.de karriere.schaefer-shop.de karriere.technikum-wien.at
  karriere.therme-erding.de karriere.timeride.de karriere.tng.de karriere.vdi.de karriere.werder.de karriere.zurbrueggen.de karriereknipex karrierekoestner karriereregiocom karrieresanner-group karrieresemcoglas katharinenhofbetriebsgmbh
  kbbjobs ke-enzensberg.career.softgarden.de kelvion kerckhoff-klinik kernaussagen kess keuco kevag-telekom kha-enzensberg.career.softgarden.de ki-management kiko kind kinderarche-sachsen kinderhilfe-oberland kinderhospital
  kinderzentrum-augsburg king-plastic kipdg kiska kita kita-und-fruehfoerderung-oberland kjf-allgaeu kjf-augsburg kjf-ostallgaeu-oberland kkt-innovations kleinsbackstube klingconsult kliniken-heidenheim kliniken-hochfranken
  klinikenbeelitz klinikhochried klinikprinzregentluitpold klinikum-badsalzungen klinikum-bayreuth klinikum-hanau klinikum-luenen klinikum-siegen klinikumwolfsburg klipa kloster-eberbach.career.softgarden.de knauber knettenbrech-gurdulic
  kniesehaus.career.softgarden.de knipping koczyba koelnmesse koenig-gruppe koenig-neurath koenigmetall koernerevent koestner-fachzentrum kokegmbh kolbenschmidt-pistons-management komsa kongress-dortmund kontron-transportation
  konzeptwerkstatt kraftanlagen krankenhaus-nordwest krantz krieger-gruppe ksab kueche-losteria.career.softgarden.de kuehne-autohaeuser kuehne.career.softgarden.de kuijpers kull-kg kurfuersten-bremen-pluspunkt-apotheke kv-entsorgung
  kve-domes kve-maintal kvvkassel kyoceraavx-germany-austria-kyocera.career.softgarden.de kyoceraavx-us labors lackmanngruppe.career.softgarden.de laderach lafim lagerbox lamping landesmuseum-stuttgart landestheater-linz lang-recycling
  lankenauerhoeft lantzerath-group laufmich lauterbach lbank lease-a-bike leastauthority lebenlernen-berlin.career.softgarden.de lebenshilfe--bonn lebenshilfe-bonn lebenshilfe-bremervoerde lebenshilfe-viersen lecrobag
  ledvance.career.softgarden.de leffers lege lehmbau leibniz-fmp leibniz-inm leibniz-institutfuerzoo-undwildtierforschung leipa lemeridienfrankfurt leopoldina liberty-woman libri lieken lifefitness linamar linamar-casting-solutions
  lindner-esskultur linimed linimed-bayern linimed-gmbh linimed-hkp linimed-nrw linngoppold liquid-life list-gruppe list-lohr litjobs liveoresearch livesystems livinghaus-karriere lloyd lm-lmt lmb-ortenau lobabiotech loeffelhardt lohi
  lohmann-tapes lokjobs loqu lore-malsch-riemerling lorenz-snackworld lotto-hessen.career.softgarden.de loxxess loyhutz ls-cargo luedenscheid-pluspunkt-apotheke luise-scheppler-heim luka-lueftungstechnik lutz-aufzuege lv1871 lynx-germany
  m-vg maasbau mabb mac-hamburg maehlmann-gemuesebau maikbauer main-klinik mait make-it malzers manjobs mann-schroeder marantec-group marien-hospital marienkrankenhaus marketplace martingmbh maschinenring masteroil max-schultz mbi-berlin
  mcon-mannheim.career.softgarden.de mcpaper md-nordrhein md-wl mdu-jobs meckatzer med360grad1 media-karriere mediaplus mediascale medienanstalt-nrw medilog-hamburg.career.softgarden.de medion medizinischesversorgungszentrum-hessing
  meisterbrezen.career.softgarden.de meistro meko mendritzki menke-gs menuandmore-groupeeldora.career.softgarden.de menue2000 mera-petfood meridianspa1 merkur-casino-jobs merkur-spielbanken merkur-spielbanken-nrw merz merz-aesthetics
  merz-lifecare merz-pharma messe-berlin mestemacher metallwarenfabrik1 meyergruppe meyerwerft midsona mindener-stadtwerke mineralbrunnen-krumbach.career.softgarden.de mineralbrunnen-teinach.career.softgarden.de minihaus-muenchen mmm-gmbh
  mobene moccu modelcarworld moiaops.career.softgarden.de moll montabert motion-center-aiutanda.career.softgarden.de motionlab motorsporthyundai.career.softgarden.de mpi-cbg mpi-hallempg mpi-privatrecht-hh mpr-bayern.career.softgarden.de
  muehlbauer muehlbauer-parts-and-systems mueller-fleisch mueller-hoehler muhammet-oezuerk mundus-leben mus-umweltprojekt mvz-bremen mvz-karlsruhe.career.softgarden.de mvz-lademannbogen mvz-meyerhof mvz-mln mvz-trier mwk-bw
  mws-projektentwicklung nationalexpress naue nect nehrlich neodigital neptunwerft neti-soft netzgesellschaft-potsdam neue-arbeit-essen neukirchener newtec next-kraftwerke nextdigital ngdjobs niclen niclen-jobs nordfrost nordwasser
  novamed novita-seniorenzentrum ntajobs nussbaum-medien nuvisan nvbjobs nwjobs objektkultur octapharma-plasma oehtb oikos-group-karriere omajobs omexom-distribution-management oneqrew onlystoresaustria onlystoresfrance onlystoresholland
  onlystoresnorway oper-in-berlin oppo optikhaus-birkenkaemper ordenswerke ortner-innsbruck ostermann-jobs palplast.career.softgarden.de paracelsus-elena-klinik-kassel paracelsus-klinik-adorf-schoeneck paracelsus-klinik-bremen
  paracelsus-klinik-golzheim paracelsus-klinik-henstedt-ulzburg paracelsus-klinik-langenhagen paracelsus-kliniken pascom passauerwolf1 paul-drude-institut paul-gerhardt-werk-offenburg paulaner paulgerhardtwerk paulus-gesellschaft pdvgmbh
  peikko1 pelia penske-automotive-germany pericles-group perthes-service perthes-stiftung peter-schmidt-group peterpane pfannenberg pfanner pfeiffer-may-gruppe.career.softgarden.de pfeifferssd pferdeklinik-am-kirchberg
  pferdeklinik-dallgow pflege-tobias pflege-wohnhaus pflegedienst-kieser pharmatechnik-karriere physikinstrumente piamedia pichlmayr pius-hospital pkzjobs plan-net platzl plauen-pluspunkt-apotheke poland-wavestone-career polster-fischer
  polyclip polyclip-system popken porsche-se portalmuenchen potti praxis-spreebogen.career.softgarden.de praxiszahnklinik-guenzburg primusvalor printolux probahnplan procitec procon produktqualitaet profine-group promedent protectoplus
  protektor prourban proway ptbjobs pth-group publitec-jobs purus-plastics qards qfmjobs quantumindustries quantumtechnologylaboratories quick-jobs rabefashion rafi rafi-eltec rafi-group raiffeisen-stmk rapunzel rastal rath-gruppe recura
  recuraakademie recuraakademiesachsen referral regiocast regioplusgmbh rehart reichhart reininger-aiutanda.career.softgarden.de reischlhof-ebersberg renafan renk-group renke-gebaeudetechnik renneberg resetproduction
  restaurantm64.career.softgarden.de revmat-tvi rewag-karriere rheinlandklinikum rheinpfalz-mediengruppe rhiem ridecore.career.softgarden.de riedelcommunications riftec rinn rktjobs rkwjobs robert-aebi robotfoodtech rodi roesrath
  rolandsbogen rollon rom-energietechnik rom-fs rom-technik rosebikes rosenfeld rosier roth-energie rst-beratung rudolfpeters ruf-lebensmittel ruhrtaler-assistenzdienst rupert-mayer rut-kiel1 ruwe saarlb safetec.career.softgarden.de
  saint-elmos salzburg-wohnbau.career.softgarden.de sanimed sanit sankt-josef-hospital.career.softgarden.de sankt-katharinen-ffm sankt-nikolaus santa-maria sarevi sasgrm saturn-petcare savethechildrendeutschland
  sc-mein-check-in.career.softgarden.de schaefer-shop schaeffer schattdecor scheer-group scheergmbh scheffels-backen scheffer scheidt schleswiger-werk-und-wohnstaetten schluchseewerk schmidtgruppe schneider-bau schneider-om
  schnekenburger-stb schroeder-team-mobility schroeder-teams schuback-parfuemerien schueler-studierende-dohle.career.softgarden.de schuetz schuh-frank schwabengarage sdb-gmbh secura-protect1 segebergerkliniken12 seminaris
  semmelconcertsentertainmentgmbh senckenberg senioreneinrichtungen seniorenresidenz-kahlsperg sensorsandpower-angst-pfister seppelerholdingverwaltungs serviceplan servit servuskids sh-partner sharedservice shi-g sievers-group
  sigsales1.career.softgarden.de sikla siltronic simon simplicity sinc singulus site-log ske-international skf-augsburg slashwhy sly-berlin smartservice smykker so social-apply socovi-man softgarden.career.softgarden.de solitude
  somnomedics.career.softgarden.de sonsgermany sonsswitzerland sozialteam sozialwerk sozialwerk-bethesda spelle spiel-in spielbanken-niedersachsen spielstation spinncloud.career.softgarden.de spiratec sport-conrad sport-thieme srjobs
  srsjobs staatsgalerie staber-muenchen stabilo staci stadtbaeckerei-schaller.career.softgarden.de stadthalle-hilden stadtmission-chemnitz stadtreklame stadtwerke-bielefeld stadtwerke-gronau stadtwerke-herford stadtwerke-hilden1
  stadtwerke-marburg stadtwerke-stade stadtwerkegiessenag staehle-jobs stahlkontor stanna steag-power stellenangebote-rapunzel.career.softgarden.de stf-gruppe stiftung-warentest stjosephkrankenhausberlin-tempelhofgmbh stockmeyer streit
  studierende-bvb.career.softgarden.de studierendenwerk-stuttgart stwhw subaru-allrad-auto substation sw-augsburg sw-bb swisslifeselect swp-potsdam swrag swsg sysgo syspons taifun-software tavee tbwa te-am technidata-it technoseum
  technoseum1 telegraphenamt-hotel teleperformance-bosnia terhalle tge-marine theikc thelivingcircle1 theodosius-akademie therme-erding thgeyer thinprint thuega-energie thuega-energienetze thueringen-kliniken.career.softgarden.de
  thyssengas timmer-immo tngjobs1 toyota-ahz tp-georgia track-gmbh transmission transparency tress-gastronomie trigonum tristar-hotelgruppe trox tsg-solutions tww-berlin ubermetricstechnologies udgjobs
  ueber-uns-schuelerhilfe.career.softgarden.de ugl-sicherheit uk-augsburg ukshitsg uksjobs ullsteinbuchverlage ulmer-fleisch umg-gastronomie umr-reinigungsservice ungeheuer-automobile uni-wh unimedizin-ffm-karriere universa universalmusic
  urgo uzg-wochenzeitungen valora vanderlande-logistics vaudoise vb-ooe vbwien vcijobs vdi-wissensforum vdiev vdijobs vditz vdkgroup veloplus venios verbundvolksbank-owl verka verlagdertagesspiegelgmbh
  versorgungsbetriebe-hannmuenden.career.softgarden.de vertrieb-bien-zenker-karriere vescon vettertec vge-mittelsachsen vhv-gruppe vhw-hamburg vidacura-berufmitsinn.career.softgarden.de vielfalt-deeos-solutions.career.softgarden.de vilsa
  vinci-facilities vinzenzmurr vita-zahnfabrik vitalcampus-service vitrea-klinik-bad-essen vitrea-klinik-bad-gandersheim vitrea-klinik-bad-suderode vitrea-klinik-scheidegg vivalis vkkd-kliniken vkvorarlberg vogelsang voigtdental
  volksbank-niederosterreich volksbank-salzburg volksbank-steiermark volksbanktirol vollmann-group vollmann-metalworx vonrotz vr-payment vrgjobs vrm-karriere vvsjobs vwa-store vwew-energie wackler-group wafios waldhaus-sils
  wandscher-gruppe watzinger wavestone wavestone-ro wbs-gruppe wbs-schulen wbs-training wdteg webedia webrepublic weckelweiler1 wefers wego-systembaustoffe wehrle weidemann-catering weidemann-consulting weidemann-gebaeudemanagement
  weidemann-gruppe weightwatchers weinmann-emergency weiss-chemie wemag.career.softgarden.de wenglorsensoric wepu werder werma westermann-gruppe westfalenbahn westfalenhallen-gruppe wh-ausbildung wh-care wias-berlin wibage wichtelteam
  wicker wieland-electric wiit wikimedia-deutschland wilhelm-lorch-stiftung winkler wiska wm-energy wmagrar wmjobs wocken wohnbau-gmbh.career.softgarden.de wohnen-und-pflegen-sued wohnkompanie-main wolletzer-patientenservice wop-jobs
  workingatedge world-direct wormland wpkemper wuh-lengerich wve-kl wver wvv wzo-verlag xl2jobs xsuite youcook ypsomed12 zahn-gesundheitszentrum zahnarzt-schnitzler zbi-gruppe zebrafashion zech-fm zech-management zech-managementgmbh
  zech-sports zech-umwelt zechbau zechbau-holding zechservice zedex1 zeit-verlagsgruppe zeller-gruppe zeller-kaelte-und-klimatechnik zeller-klimatechnik-muenster zemodi zerothird zimmermann-vital zinkpower-at zipf-gmbh zmvz-nord
  zurbrueggen zurbuche.career.softgarden.de zusammenstromen.career.softgarden.de zweirad-stadler.career.softgarden.de`).map(x => (x.includes('.') ? x : `${x}.softgarden.io`)));

/** Homerun: a word without a dot is <word>.homerun.co. */
export const HOMERUN_HOSTS = Object.freeze(unpack(`
  hello.ludus.com jobs.winkelstraat.nl
  013-poppodium 10uur 2manydots 414 51north a-insights aanmelder acato ace adamtoren adapta admin agency agencyleroy ahsf aihr aknostic al-manassa-al-shababyeh alfred almanac alva-technologies amare amsterdamboats angi-studio annonu
  answrd apc appear appical applicaagency apply.nts.live appraisd appsignal argonandconetherlands arkitech aroma-club artica-therapeutics artis asif-ventures1 assist-digital athemes atni aurai avance-impact avy awake b-amsterdam
  bakkenbaeck bannerwise barkas barkas-aps basecamp-research bbeng beaninsider beerwulf beerze-bulten bielkeyang bigcom bigspark biocollabs bippinbits bitonic blendle blue-sky-roofing bluegem-bv bnbmanager boat-bike-tours boldking boloo1
  bom-holding-bv bonana boneloaf-limited bonx bopinc brain-research-center brandclick-bv bravoure breekjaar breeze bridebookcouk brightharbor brink bsn btrust buck buffer1 bunch-creative-boutique-agency burostedelijk buutvrij-for-life
  byborre cadmes camalot camping camping-zeeburg capital-c-amsterdam careers.anna-nina.nl careers.continu.co careers.digidentity.eu careers.ghost.org careers.greatquestion.co careers.mosameat.com careers.orderchamp.com careers.prowise.com
  careers.simplesite.com careers.tealindia.in careers.watermelon.ai careers.westtechshipping.com celest changinglife chartmogul chefstbl chucklefish chun-cafe cityhub civilla clave clearbio cleverfranke cocoroco combo companion
  conferencecompass coreline cosmos craftworks creative-group creativefabrica crowdtech cryptohopper dathuis daymakers db-eventmarketing decorrespondent dekode dekoffiejongens dentsucreative dialogue-advisory-group dignio disc-boulevard
  ditto diversion dixon-dejaeger doborog dorstenlesser douwe-egberts-cafe-groningen dpw drifti-as1 drippys dsdl duke-of-tokyo dutchband dutchdigital ecochain edorado een-podcast-over-media effectgroep effective-giving eight-media
  elementalstrategy enablenow enviu epnl epp-ggz era ervaringwijzer etpa eusebius everox evos fabriq fairphone fashion-for-good felixx fers figopet finiam finstitute fiona-festival firm24 flatland fleur-de-lies-bv flitsmeister float
  florensis florensis-kenya fluent-forever flytedesk follow-the-money fonds-voor-cultuurparticipatie foodcase-international forpeople frankenergie franshalsmuseum frascati friendlycaptcha future-house-music futurefresh g2k
  gbi-van-dijk-bouw-en-techniek gearbox-innovations geckoboard gendx gezamenlijkebrandweeramsterdam ghocommunicatie giant-ant gitbutler gogla gorillaspace gradium grasple grasveld-techniek-bv great-yellow greenpeace grey-men
  ground-truth-solutions gynzy hadrian hans-boodt-mannequins harlemnext havas-media hedsor-house heemskerk-fresh-easy het-pr-bureau het-scheepvaartmuseum hetepeper highstreet-mobile-retail hikeone hku home hooton hortilux
  hotel-casa-amsterdam1 houseoftickets hoxton-mini-press humanoids huntr huppa ilgm imagi infinitebook influentials innovationquarter invalshoek investinternational involve ita its-nice-that its-nice-that-graduates-2018
  its-nice-that-harrys-makings-of-a-man ja-rebranding-agency job-post-templates jobs jobs.alisqi.com jobs.billygrace.com jobs.chordify.net jobs.cosmos.so jobs.deftpower.com jobs.dopper.com jobs.douglas.be jobs.fatboy.com jobs.ftm.nl
  jobs.growficient.com jobs.hoppinger.com jobs.ibood.com jobs.idfa.nl jobs.kontist.com jobs.logic4.nl jobs.loopper.com jobs.nextnature.net jobs.nieuweinstituut.nl jobs.nonstopdogwear.com jobs.ovivio.com jobs.pr.co jobs.presentations.ai
  jobs.promodomo.nl jobs.reloadify.com jobs.rivo.io jobs.saltoks.com jobs.sitedish.nl jobs.smarthotel.nl jobs.snappcar.nl jobs.summumwoman.com jobs.superhotgame.com jobs.techleap.nl jobs.thingsilikethingsilove.com jobs.tinify.com
  jobs.volkshotel.nl jobs.voys.co jobs.withthegrid.com jobs.xsplit.com jobs.zaptec.com jobs.zefir.fr jobs.zetland.dk jobsatvalyuu jobscoosto jobster join.tonyschocolonely.com katanox keerdiabetes2om kennisland kinder-donations-jobs
  kleinalkmaar kneppelhout knltb knrb knvb knwu kollider kometen-brood komori kontist koolcollective kossmanndejong kpr kro-ncrv kunstmuseum kyutai lamalama landgoed-heerlijkheid-marienwaerdt learnbeat leerdamcrisalglass leramatcha
  let-it-grow-entrepreneurs lightbulbcrew lih linc-naar-zorg lingumi littlerocket loop-biotech lowlander ludeon-studios lune m3consultancy machinesight madebrave magic-story mandogroup marvia matrixian matrixian-group measuremen mecanoo
  mecc-maastricht media-group meditation-moments meermuziekindeklas meijer-walters meili mein-grundeinkommen mercurius-college methylium meute-bv microsure microtechniek mikuta milestonechurch milieudefensie millionmiles minddistrict
  minus-1 mizuno-emea mkcmoto moderna momkai moneymonk monterosa moose motto mozaik mulier-instituut multisig-capital museum-de-lakenhal museum-voorlinden myc naif-care-bv narwal-creative nasec-bv nedap nederlands-filmfestival neople
  new-bohemia-music-ltd newcampus1 newonce next-sense niek-roos njr nlmtd no-waste-army nocnsf nonspace nordkapp nxt-museum nxt-museum-bv oficina oger oktober olifantmedia onadailybasis ooada oonabaas oonabaasagency
  open-climate-fix-limited openclimatefix opnaarnul optimonk-international-zrt orangetrail oscar-circulair otrium outsmart-recruitment paard paper-snake pasreform patchwork pathan pay-for-people peaks peoples physee picky piekfijn
  pieter-pot pixelpillow planet-b-productions plango-rijschoolsoftware planners plantsome playadoptme plein plieger pop-vriend-seeds post-op printdeal programa promptwatch proshore protos public-cinema pxr pzem qarry quaderno quantoz quin
  qwic r8 realfagshjelpen rearc-institute redivis refugee-company rent-company replenysh rivoir-capital rob-peetoom-management-bv robim-technologies-inc rodeo rom-utrecht-region rominwest root-sustainability rsc-bv rtl-nederland-bv
  salmari saoirse-domestic-violence-service sapph saul scdiscoveries schavemaker-logistics-transport scisports scisure scooperz scribbr seabird-technologies seao2 seepje sense-company sentinels september sharepeople sherlocked shg-groep
  shoprenter siafoundation sidekickmoney sinkit skape-bio skill-nation skinconsult skyscrapers-eu slimmer sloepdelen smartranking smg smithy sniptech softup solarplaza solliciteren-sportief-besteed-groep solvedex somention sonicacts
  space10 spacematter spindle spokeai sportvibes stager status stedelijk-museum-amsterdam stedelijk-museum-schiedam stekz stellantis-financial-services ster steward1 stichting-founded-in-the-north stichting-n8bm-adam stichting-nob1
  stichting-paradiso-amsterdam stichtingmove stone-projects stoov-bv strategiq studio studio-henk studio-oker stuvia sukhibhava summix sweav syntilio systek tag-beheer-bv take-take-take takeawaycom talent.carts.guru talent.trifork.com
  tbwaneboko teddy-farms tentoo terre-des-hommes1 that-work-s the-dataface the-membership-puzzle the-wax-bar the-wheel theater-bellevue theavocadoshow thecorrespondent thecosmos theeydenberg thefactore thefullybookers thehospitalitist
  thermaflex thingsilikethingsilove thoughtly tien-procent-club tigevents tinyhood tomorrowmen tonny-media top-notch-noahs-ark totalmayhemgames township track-record traffic-service-nederland transitiepartners tres-internet trifork
  trippernl trompenburg truffl trustoo try twotwentyseven u-institut uncover-legal universalmusic unseenstudio unstudio updates uplisting upperbloom utilus ux-people vacature-via vadobag-europe valonaintelligence van-der-ende-group
  vanberlo vandejong-creative-agency vanmokum vanmoof vantunen varo veiligheidnl verandertgewoon verify vermeer verveagency villavibes-bv visoid vitaal-zorggroep vng-international volta-energy volume-technology vondel-hotels voxdale
  voyssa vriendvandeshow vvd waag wanda we-enable wearejh wenneker-amsterdam werken-bij werkenbijamstelius werkenbijanker werkenbijwoonin wetransfer womeninc woonveste workwithmix world-chess world-press-photo wuunder yarado yarilabs
  youngmavericks yourdomain yourmajestyco`).map(x => (x.includes('.') ? x : `${x}.homerun.co`)));

export const CAREER_SITE_BOARDS = Object.freeze([...PHENOM_HOSTS.map(h => `phenom:${h}`), ...SUCCESSFACTORS_HOSTS.map(h => `successfactors:${h}`), ...TEAMTAILOR_HOSTS.map(h => `teamtailor:${h}`), ...RECRUITEE_HOSTS.map(h => `recruitee:${h}`),
  ...RADANCY_HOSTS.map(h => `radancy:${h}`), ...Object.keys(ATTRAX_SITES).map(h => `attrax:${h}`), ...FINDLY_HOSTS.map(h => `findly:${h}`), ...PAGEUP_HOSTS.map(h => `pageup:${h}`), ...PAGEUP_CUSTOMERS.map(h => `pageup:${h}`), ...HAPPYDANCE_HOSTS.map(h => `happydance:${h}`), ...PARADOX_HOSTS.map(h => `paradox:${h}`), ...Object.keys(NAS_SITES).map(h => `nas:${h}`), ...Object.keys(DEJOBS_SITES).map(h => `dejobs:${h}`), ...SOFTGARDEN_HOSTS.map(h => `softgarden:${h}`), ...HOMERUN_HOSTS.map(h => `homerun:${h}`), ...Object.keys(AVATURE_SITES).map(h => `avature:${h}`),
  ...'aninebing c2c-online clientearth everstreamanalytics hexclad ilkari infor kast kqed manutd-careers russellgroup-ac-uk strandbooks truereligion jobs.priorygroup.com jobs.aligntech.com careers.brivo.com jobs.butlins.com careers.dazn.com careers.riverisland.com careers.mintvelvet.com careers.ritzcarltonyachtcollection.com careers.oxfordeconomics.com careers.elemis.com careers.oneocean.com jobs.fifa.com'.split(' ').map(t => `pinpoint:${t}`)]);

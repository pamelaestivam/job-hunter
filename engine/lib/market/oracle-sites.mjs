/**
 * oracle-sites.mjs: the career sites on Oracle that six Common Crawl address indexes of 2026 name (weeks 08, 21, 30, 43, 47, 51) and the registry's own, 2026-12-29. Data only, read by
 * oracle-board.mjs: `server/site,site`, each server without its ending ".oraclecloud.com". Test servers are left out. The index is a public list of web addresses: no employer was asked to make it.
 */
const LIST = `
  ibpbjb.fa.ocs/CX_2011 bcferries-iacdzv.fa.ocs/CX_1 fa-ewnd-saasfaprod1.fa.ocs/CX_2001 ebig.fa.us2/CX
  iabqzv.fa.ocs/OPSCAREERS iaehup.fa.ocs/CX_3001 icjqjb.fa.ocs/CX_1 icmljb.fa.ocs/QXO
  airborneo-iacatj.fa.ocs/CX_1001 alleghenycollege-ibwwjb.fa.ocs/CX_1,CX_2 bankbtn-hcis-iaadnf.fa.ocs/CX_2001,CX_5001 bcps-ibohjb.fa.ocs/CX_1
  bun.fa.em2/CX_2001 cargolux-iajigs.fa.ocs/CargoluxGroundStaff,CargoluxGroundStaffItaly,CargoluxPilots,CargoluxPilotsItaly cbct.fa.em2/gallifordtrycareers
  cbcz.fa.us2/CX_1 cbdt.fa.us2/CX_3001,WorthingtonSteelCareers cbha.fa.us2/CX_1 cbhm.fa.us2/CX_1001 ccyj.fa.us6/CX cgs.fa.ap2/CX_2
  champlain-ibumjb.fa.ocs/CX_1 cva.fa.us1/CX_3 dfa.fa.us1/CX_1001 dnn.fa.em2/Nationwide don.fa.em2/CX_1003 eabw.fa.us2/CX_1 ebcs.fa.em2/CX_1
  ebct.fa.us2/CX_3002 ebdt.fa.us2/CX_9003 ebet.fa.em3/MK ebez.fa.us2/CX_1,CX_4 ebfi.fa.em2/CX_1001 ebfr.fa.us2/jobs ebgj.fa.us2/CX_1,Pella-Careers
  ebhu.fa.us2/CX,Careers ebhz.fa.us2/Onity ebpm.fa.us2/CX_1 ebpy.fa.em2/CX_1 ebqb.fa.us2/BDOEntryLevelCareers,BDOExperiencedCareers,CX_1,CX_1001
  ebrf.fa.us2/CX_1 ebtg.fa.us2/Career-Site,Career-Site-Quantcast ebtw.fa.us2/CX_1,CX_4 ebud.fa.us2/CX_1 ebuu.fa.ap1/CX ebuz.fa.em2/CX ebwb.fa.us2/CX
  ebwg.fa.us2/CX ebwh.fa.us2/CX_1001,CX_1002,CX_4001 ebwi.fa.us2/CX_1 ebwv.fa.us2/CX_1,CX_1001 ebxr.fa.us2/CX_1 ebxs.fa.us2/CX_2 ebyf.fa.us2/CX_1001
  ebza.fa.em2/CX_1001 ecau.fa.em2/CX eccs.fa.em2/WerkenBij ecer.fa.em2/CX_1 ecge.fa.us2/CX_1003 echs.fa.us2/CX,PresbyterianMedicalServices
  eckb.fa.us2/CX_1001,CX_1003,CX_1007,CX_1011,CX_1012,CX_1014,CX_1018,CX_1019,CX_1021 eckx.fa.em2/MHRACareers eclo.fa.em2/CX_1 eclu.fa.us2/CX
  eclz.fa.us2/CX_3001,Notifiedjobs ecnf.fa.us2/CX ecqf.fa.em2/CX_2001,IpsosCareers ecsr.fa.us2/CX_1 ectf.fa.us2/CX_1 ecum.fa.em2/CX_2
  ecvu.fa.us2/SunflowerCareers ecvz.fa.us2/CX_1 ecwl.fa.us2/CX ecwr.fa.us2/jobsearch,work4estes ecwz.fa.em3/WMP ecyq.fa.em2/CX_1
  eczd.fa.us2/CX_1,CX_1001,CX_4001,CX_9001 eczy.fa.us2/CX_1 edbz.fa.us2/CX edel.fa.us2/CX_2001 edfl.fa.em2/CX_1001 ediu.fa.em2/CX_1013 edix.fa.us2/CX_1
  edjd.fa.us2/CX edmn.fa.us2/CX_1 edns.fa.em2/CX_1 edox.fa.ap1/CX_3001 edqo.fa.us2/CX_3001 edqv.fa.us2/CX edss.fa.ap1/CX_1001 edsv.fa.us2/CX_1,CX_1001
  edte.fa.em2/CX_1 edtq.fa.ap1/CX_1,nricareers eduu.fa.us2/CX_1,CX_1001 edva.fa.us2/CX_1 edwa.fa.us2/CX_2 edxn.fa.us2/CX_5001 edym.fa.us2/CX_1
  edyo.fa.us2/CX,CX_1,CX_1001 edyy.fa.us2/CX_13015,CX_2002,CX_2007,CX_5001,CX_6001 edzt.fa.em4/CX,CX_1 edzz.fa.em3/CX_6001,CX_6004 eeab.fa.us2/CItizensCareers
  eedu.fa.em3/CX_1001,CX_1003,CX_3001 eehb.fa.us2/CX_3001 eeho.fa.us2/CX_45001,jobsearch eeih.fa.us2/CX_6 eeik.fa.us2/CX_1,CX_1001 eeim.fa.us2/CMEM
  eeof.fa.us6/King-Ranch eese.fa.us8/CentrusEnergyCareers eetz.fa.us6/CX_2001 eeug.fa.us6/CX
  eevd.fa.us6/CX,CX_1,CX_10007,CX_1001,CX_11,CX_11004,CX_11007,CX_11010,CX_13,CX_14001,CX_15,CX_15001,CX_16,CX_18,CX_20,CX_2001,CX_3,CX_4,CX_5,CX_6,CX_8007,HTV
  eewl.fa.us6/CX,CX_1,CX_1001 eexh.fa.em3/CX_1
  eexs.fa.us2/Aldersly,AllJobs,AmavidaAtLakesPark,BayshoreonHiltonHead,BellinghamatWestChester,BrandonWilde,CX_1,CX_1001,CX_12007,CX_9001,Carillon,CasaDeLasCampanas,CedarsofChapelHill,ClarendaleAnnArbor,ClarendaleArcadia,ClarendaleClayton,ClarendaleSixCorners,CottageGrovePlace,CypressofCharlotte,CypressofHiltonHead,DanberryatInverness,DelaneyAtTheVale,DelaneyattheGreen,EastcaslePlace,ForumatRancho,FriendshipVillageKalamazoo,GlenviewatPelicanBay,GreenwoodVillageSouth,HarbourVillage,HavenwoodofBuffalo,HavenwoodofBurnsville,HavenwoodofMapleGrove,Havenwoodofminnetonka,Havenwoodofrichfield,HearthwoodSeniorLiving,HeritagePointe,HeritageVillageAssistedLivingandMemoryCare,HeritageatIreneWoods,LCS,LauralParke,MoldawResidences,MonarchLanding,OakmontGardens,PomperaugWoods,RSLFarmingtonHills,ResidencesatVantagePoint,RichmondPlaceSeniorLiving,RollingGreenVillage,RoseSeniorLivingCarmel,RoseSeniorLivingClintonTownship,Sagewood,Sedgebrook,SterlingEstatesofWestCobb,Stoneridge,TheAvalonofAuburnHills,TheAvalonofBloomfieldTownship,TheAvalonofCommerceTownship,TheAvalonofLewisCenter,TheAvalonofNewAlbany,TheClare,TheVillageatWoodlandsandWaterway,TimberRidgeatTalus,Westminster,Wyndemere,allcommunityjobs,clarendalewestend,trilliumwoods
  eezy.fa.ca2/CX efan.fa.em3/CX_1 efcs.fa.em3/CX_1 efds.fa.em5/CX_1,Ford-Model-e efet.fa.us2/CX_1009 effb.fa.em3/KingsCareerPortal effe.fa.em3/CX_1001
  efff.fa.us6/CX_1 effx.fa.ca2/AlithyaCareersCarrieres effy.fa.us6/CX efhc.fa.ca2/CX_1 efhi.fa.em3/CX_1 efhn.fa.us6/CX efjm.fa.ca2/TFI,TForceFreight
  efpb.fa.em3/CX_1003,recruitment efpv.fa.us6/CX_1 efqq.fa.us6/CX_1008 efsp.fa.us6/CX,CX_1,CX_1001 eftr.fa.em2/CX eftx.fa.us6/CX_1007 efuf.fa.em2/CX_1
  efuq.fa.us6/HiltonGrandVacations efur.fa.em3/CX_1 efuy.fa.em3/CX_1,CX_5002 efyb.fa.us6/CX efzu.fa.em2/CX_2001
  efzv.fa.us6/CX_1,CX_1007,CX_1013,CX_13,CX_16,CX_19,CX_22,CX_4 egay.fa.us6/CX_4001,CX_5001 egcu.fa.us6/CX eghj.fa.em2/CX_3001,CX_6001,CX_8001
  egif.fa.em1.ukg/CX_1001 egjd.fa.us6/CX,STEP egjl.fa.us6/CX_1001 egky.fa.us6/CX_5001,CX_6001 egln.fa.us2/CX eglz.fa.us2/CX egmh.fa.us6/CX_1
  egmk.fa.us6/CX,CX_2001 egmn.fa.us2/CX_1,Harmonic egnx.fa.us2/CX egoh.fa.us2/CX_1001 egpa.fa.em3/CX_1001 egpy.fa.us2/JoinAbt egqw.fa.us2/CX_11,CX_13
  egsd.fa.us2/CX egst.fa.em3/CX egua.fa.us2/CX_1 egud.fa.us2/CX_1 egug.fa.us2/CX_1 egup.fa.us2/CX eguq.fa.us2/CX_1,MovingYouForward egvc.fa.ap1/CX_1001
  egvv.fa.us6/CX ehaa.fa.ca2/CNRL-Campus,CNRL-Professional,CX_3 ehac.fa.us6/CX_1 ehap.fa.us2/CX ehcu.fa.em1.ukg/CX_13 ehff.fa.em2/CX_2001
  ehgv.fa.em2/CX_1,CX_2,CX_3,CX_4 ehif.fa.em2/CX_1 ehik.fa.em3/CX ehjc.fa.em2/CX,CX_1,CX_17 ehjd.fa.em2/fabCareers ehkf.fa.em2/CX_3003 ehkn.fa.ca2/CX_1001
  ehkp.fa.em2/CX_2001 ehle.fa.em2/CX_1 ehlj.fa.us6/CX_3001 ehnn.fa.us2/CX,CX_1,CX_1001,CX_3001,CX_4 ehpv.fa.em2/CX,CX_1,WeOneCareers
  ehpy.fa.em5/CX_1001,CX_1004 ehtc.fa.ca2/CX_1 ehth.fa.em2/CX_2001 ehtl.fa.us6/CX,CX_2 ehtv.fa.em2/CX_1 ehuk.fa.us2/CX_1001 ehwy.fa.us2/CX,CX_1
  ehxr.fa.us2/CX_1,City-of-Atlanta-Careers
  ehzq.fa.us2/CX_1,CX_4,GrantThorntonGibraltar,GrantThorntonIrelandExperiencedHires,GrantThorntonIrelandGraduateProgramme,GrantThorntonIsleOfMan,GrantThorntonNorthernIreland,GrantThorntonPhilippines
  eibd.fa.em2/CX_1 eiby.fa.em2/CX_1,CX_1001 eicg.fa.em2/MorrisonsJobs eicl.fa.em5/CORP,CX_2001,HAGroup,PD eidg.fa.us6/CX_2 eieb.fa.us6/CX_1001
  eifl.fa.us6/CX_1 eifn.fa.us6/ExternalCareerSite eify.fa.us6/CX_1001,CX_1004 eigx.fa.us6/CX,CX_1,CX_13,CX_5,CX_9 eihb.fa.em3/CX_1 eihe.fa.ca2/CX_1
  eiht.fa.em2/CX_1 eihu.fa.us8/CX eijc.fa.em2/CX eikh.fa.us6/CX eimy.fa.us6/CX_1 einj.fa.us6/CX_1 eiox.fa.em2/CX_1 eipb.fa.em2/CX,CX_1,CX_5 eipn.fa.us2/CX_1
  eipp.fa.us6/PMHCareers eipv.fa.us6/CX_2001 eiqg.fa.us2/CX_1001 eiqu.fa.us6/CX_1 eism.fa.em2/CX,CX_1001,lcc,ncc eisu.fa.em2/CX eiwq.fa.us6/CX_1
  eixy.fa.us6/CX_2002 eiyi.fa.ap1/CX_3001 eizj.fa.em2/CX ejbe.fa.ap1/CX_1 ejcu.fa.us6/CX_1033 ejdm.fa.em1.ukg/CX_1 ejds.fa.em2/CX_1001 ejee.fa.us6/CX,CX_1
  ejep.fa.us2/CX_1 ejfh.fa.us6/Durango,StationCasinos ejgk.fa.em2/CX_1,CX_3,CX_3001 ejgl.fa.ap1/CX_1,UOW,UOWPULSE ejgo.fa.em2/CX_4,Farrans-Jobs
  ejhp.fa.us6/CX_2 ejia.fa.us6/CX_1001 ejid.fa.us6/CX_1001 ejif.fa.us6/CX_1 ejig.fa.em2/CX_1 ejis.fa.us6/CX ejjc.fa.us6/CX ejjl.fa.ap1/CX_1 ejki.fa.em3/CX
  ejkm.fa.ap1/CX_1 ejko.fa.us2/CX_2,CX_3,CX_5 ejkz.fa.us2/CX_1,CX_1001 ejlj.fa.us2/Badger ejlu.fa.us2/CX,HilltopHoldingsAllJobs ejnh.fa.em2/CX_1
  ejnv.fa.em2/CX_1 ejof.fa.us2/BaylorCareers,CX,CX_1 ejom.fa.us6/CX_1 ejov.fa.ca2/CX ejox.fa.ap1/CX_1,CX_10,CX_11,CX_2,CX_4,CX_5,CX_6,CX_7,CX_8,CX_9
  ejpi.fa.em2/CX_8005 ejqa.fa.em2/CX_4 ejqe.fa.em2/CX_1 ejql.fa.us6/CX ejqy.fa.us6/AFWCareers,CX_1 ejrd.fa.us6/CX_4 ejrk.fa.em2/RJCareers ejrz.fa.us2/CX_5001
  ejst.fa.em3/CX_1 ejta.fa.us6/CX_2001 ejti.fa.em3/WMBC ejuu.fa.em2/CX_1 ejvf.fa.em2/CX ejvp.fa.us2/CX_1,CX_1001,CX_2001,CX_3001,CX_4001,CX_7001
  ejvr.fa.us6/CX_2 ejwe.fa.em2/CX_1 ejwl.fa.us2/CX,CX_1001 ejwt.fa.em2/CX ejxf.fa.ap2/CX_1 ejye.fa.ap1/CX_1 ejzg.fa.us6/CX_1,CX_3002 ekac.fa.ap1/CX_1001
  ekaw.fa.us2/CX,CX_1,CX_1001 ekbq.fa.em2/CX_1001,CX_2,Schroders-Careers,Schroders-Careers-Nuveen,Schroders-Careers-Referrals ekcf.fa.us6/CX_1 ekcm.fa.us6/CX
  ekeq.fa.em2/CX_3001 ekez.fa.em2/CX ekff.fa.us6/CX_1 ekfu.fa.ap1/CX_1001 ekgn.fa.us6/CX_2001 ekgz.fa.us6/CX_1,DarlingII
  ekhw.fa.em3/CX_2001,CX_5001,CX_6004,CX_6007,CX_6010,CX_6013,CX_6016,CX_6019 ekif.fa.em2/GDICareers ekiz.fa.em2/CX ekjd.fa.em2/CX ekjk.fa.em2/CX_1
  ekjx.fa.em2/CX_1,CX_1001 ekjy.fa.em2/CX_3007 ekkf.fa.em2/CX,CX_1 ekkh.fa.us2/CX_2002 ekkk.fa.us6/CX_1 ekkt.fa.us2/CX_1,CX_4 ekkz.fa.em2/CX_5001
  eklm.fa.us2/CX,CX_1,CX_1001 eklv.fa.ca3/CX_1001,CX_2001,CX_3001,bedbathandbeyond ekmu.fa.em3/CX_6009 eknh.fa.em2/CX_6001 ekov.fa.em3/CX_2001
  ekpl.fa.us6/CX_3001 ekqz.fa.em2/CX_1001,Tarshid-Careers ektz.fa.us6/CX ekug.fa.us6/CX_1001,CX_2001,CX_3001 ekum.fa.em2/CX_2019 ekxm.fa.ap1/CX
  ekze.fa.us2/CX_1001 ekzl.fa.us2/CX_2001 ekzo.fa.em2/CX elar.fa.us2/CX_1,CX_11013 elat.fa.em2/CX elcn.fa.us2/CX elcq.fa.us2/CX_2001 elfw.fa.us2/CX_1001
  elfy.fa.em3/CX elgl.fa.ap1/CX_1001,CX_2004,CX_4001,CX_5001 elhe.fa.us8/intern elhr.fa.us2/CX_1001 elhs.fa.ap1/CX elij.fa.em2/CX elje.fa.us2/CX
  eljs.fa.us2/CX elon.fa.em8/CX_1001 elrj.fa.us2/CX_9001 elty.fa.ca3/CX_2001 eluq.fa.us2/CX_2001 elus.fa.em2/CX_1001 elvh.fa.em2/CX_2001 elvk.fa.ca3/CX_1001
  elvp.fa.us2/CX_1001 elxb.fa.us2/CX elxw.fa.em3/CX_1001,CX_1004 elyb.fa.us2/CX_1001 elyq.fa.em3/CX elyx.fa.em2/careers elzw.fa.em8/CX_1001
  elzx.fa.em2/CX_2001 emag.fa.em8/CX_1001 emcm.fa.us2/CX_4001,WMCareers emcw.fa.em8/CX_2003 emdm.fa.ap1/CX_12001,CX_18001,CX_2001,CX_4001,hayleys-careers
  emdz.fa.us2/CX_2001 emer.fa.em3/CX_1001 emfg.fa.em4/CX_1001,CX_4001 emgi.fa.ca3/CX_1001,CX_3001 emhm.fa.em2/CX_1001 emis.fa.us2/CX_6001
  emit.fa.ca3/CX_1004,CX_2001 emje.fa.us6/CX_1001,SouthernCompanyJobs emkf.fa.us2/CX_1001 emmr.fa.us2/CX emor.fa.us2/CX_2001 empq.fa.ap2/CX_1001
  emqk.fa.ca3/CX_1001 emqm.fa.us6/grupoarcorgl emqz.fa.us2/CX_1 emrb.fa.em3/CX_2001 emsl.fa.us2/CX_1001 emsq.fa.us2/CX_4001 emvo.fa.us2/CX_3002
  emvz.fa.em1.ukg/des-jobs emyz.fa.em3/CX encd.fa.em3/CX_6005 eney.fa.us2/CX_1001 engw.fa.ap1/CX_1001 enhi.fa.em3/NCICareers eniy.fa.em3/CX_6001
  enlc.fa.ap1/CX_1001 enmv.fa.us2/CX_2001 enno.fa.ap1/CX_1001 ennq.fa.ap1/CX_2 enpf.fa.ap1/CX enpk.fa.em8/CX_1001,CX_4001 enpu.fa.us2/CX_1001
  enqn.fa.us2/CX_1002 enre.fa.em3/CX_3001 enuf.fa.us2/CX_8001 enxp.fa.us6/CX enyy.fa.us2/CX enzj.fa.em3/CX enzy.fa.em1.ukg/CX_3001 eobe.fa.em2/CX_1001
  eobn.fa.em3/CX_2001 eobs.fa.us2/CX_1001 eocd.fa.em2/CX_1001 eoce.fa.em3/CX_1004,CX_3001,CX_4001 eoct.fa.em2/CX_2005,careers eodq.fa.us6/CX
  eodr.fa.us2/CX_1001,CX_1004,CX_2001 eoee.fa.us6/CX_1001 eofb.fa.em3/CX_3001,CX_4001 eofd.fa.us6/CX_1001 eofe.fa.us2/BNY-Careers,CX_1001
  eoff.fa.em1.ukg/CX_1001,CX_3001 eofh.fa.em2/CX_3001 eohh.fa.us2/CX eohm.fa.us2/CX_6004 eoin.fa.em3/CX_2002,CX_3001 eoiq.fa.ap1/CX eoiv.fa.ap1/CX_2001
  eoix.fa.ap1/ESFCareerSite-Ext eoja.fa.ap1/CX eoje.fa.us2/CX_1001 eoko.fa.us2/CX_1001 eolj.fa.us2/CX_2001,CX_3001 eord.fa.us2/CX_1001 eoro.fa.em8/CX_1001
  eour.fa.us2/CX eozs.fa.us6/CX_1,CX_1001,CX_11,CX_13,CX_14,CX_15,CX_19,CX_2,CX_20,CX_21,CX_22,CX_24,CX_28,CX_30,CX_34,CX_4,CX_5,CX_6,CX_8,CX_9 epdj.fa.ap1/CX
  epdm.fa.la1/PicPay epej.fa.us2/ChurchEmployment,MTCEmployment epgr.fa.us6/CX_1002 epgv.fa.em3/CX_2001 ephv.fa.ap2/CX_1,CX_1001 epih.fa.em2/CX_1
  epin.fa.em2/CX_1 epiw.fa.la1/CX_1,CX_1001 epix.fa.us2/CX_1 epon.fa.em8/CX_1 eppr.fa.us2/CX_1,CX_2 epuc.fa.ap1/CX_1,CX_4 epvw.fa.us6/CX_1
  epyc.fa.us2/CLH-CA,CLH-US,CLH-in,CX_1,CX_1001 epyz.fa.us2/CX_1 eqay.fa.em1.ukg/CX_1 eqay.fa.ocs/CX_1 eqtm.fa.us2/CX_3001,fmolhs-careers erey.fa.em3/CX,CX_1
  erhk.fa.us2/CX_1,CX_1001,CX_4,CX_7 ernh.fa.us2/CX_1 erou.fa.us2/CX_1 erqh.fa.us2/CX_1001 ertd.fa.us2/CX_1001 ertr.fa.us2/CX_3001 erwa.fa.em8/CX_1001
  erym.fa.us6/CX_1 erzb.fa.us2/CX_1,CX_1001 esbe.fa.em8/CX_1,CX_1001,Dubai-Holding,Merex esgj.fa.us2/CX_1001
  estm.fa.em2/CX_1,CX_10001,CX_1001,CX_2003,CX_3001,CX_5001 eswt.fa.us6/CX_1001 etgi.fa.us8/CX_4005 etihadrail-iaalbv.fa.ocs/CX_1,CX_2
  etud.fa.us8/CX_1,CX_2008 etvy.fa.ap2/CX_2001 etyy.fa.ap2/CX_1 eubt.fa.us6/CX evac.fa.us2/CX_1,CX_2 evqk.fa.us8/CX_2001,CX_3001
  evth.fa.ocs/steerstudio-careers ewal.fa.us8/CX_1 ewij.fa.us8/CX_2,CX_3 ewvl.fa.us8/CX_1 exzj.fa.us8/CX_2001 eybw.fa.us8/Virginia-DEQ-Careers
  fa-ekwr-saasfaprod1.fa.ocs/CX_1001 fa-elfc-saasfaprod1.fa.ocs/CX_2001 fa-elfu-saasfaprod1.fa.ocs/CX fa-elhu-saasfaprod1.fa.ocs/CX,CX_1005
  fa-elpm-saasfaprod1.fa.ocs/CX fa-elwc-saasfaprod1.fa.ocs/CX
  fa-elxu-saasfaprod1.fa.ocs/CX_10001,CX_1001,CX_1004,CX_1012,CX_1016,CX_1020,CX_1024,CX_1028,CX_1032,CX_2001,CX_2005,CX_3005,CX_3009,CX_3017,CX_4001,CX_5001,CX_6001,CX_7001,CX_9001
  fa-elzs-saasfaprod1.fa.ocs/CX,CX_1001 fa-emad-saasfaprod1.fa.ocs/CX_6001 fa-emfh-saasfaprod1.fa.ocs/CX_1007,CX_1010 fa-emkq-saasfaprod1.fa.ocs/CX
  fa-emlm-saasfaprod1.fa.ocs/CX fa-emmq-saasfaprod1.fa.ocs/CX,ExperiencedProfessionals,FHHCareers fa-emoz-saasfaprod1.fa.ocs/CX_1001
  fa-emqf-saasfaprod1.fa.ocs/CX_1004,CX_1010 fa-emqh-saasfaprod1.fa.ocs/CX_1001 fa-emsb-saasfaprod1.fa.ocs/CX_1001 fa-emza-saasfaprod1.fa.ocs/CX_3001
  fa-eneh-saasfaprod1.fa.ocs/HarperCollege fa-enfw-saasfaprod1.fa.ocs/CX_4001,CX_4003 fa-enhf-saasfaprod1.fa.ocs/CX fa-enlf-saasfaprod1.fa.ocs/CX
  fa-enmi-saasfaprod1.fa.ocs/CX_1093,CX_3001 fa-enor-saasfaprod1.fa.ocs/CX fa-enru-saasfaprod1.fa.ocs/CX fa-eocc-saasfaprod1.fa.ocs/CX_1007
  fa-eoic-saasfaprod1.fa.ocs/CX,CX_12001 fa-eolw-saasfaprod1.fa.ocs/CX fa-eomf-saasfaprod1.fa.ocs/CX_1002 fa-eomj-saasfaprod1.fa.ocs/CX_1001
  fa-eonj-saasfaprod1.fa.ocs/CX_1001 fa-eoob-saasfaprod1.fa.ocs/CX fa-eopd-saasfaprod1.fa.ocs/CX fa-eoqe-saasfaprod1.fa.ocs/CX
  fa-eoqj-saasfaprod1.fa.ocs/Juilliard fa-eosd-saasfaprod1.fa.ocs/CX_1001
  fa-eotc-saasfaprod1.fa.ocs/CX_1001,CX_26001,CX_29012,CX_29018,CX_29024,CX_29027,CX_35001,CX_35004,CX_36001,CX_36004,CX_36007,CX_37001,CX_4001,CX_5001,abbs,classroomteacher,schoolsupport,specialeducation,subteacher,teachersandsubs
  fa-eovh-saasfaprod1.fa.ocs/CX_1001 fa-eowa-saasfaprod1.fa.ocs/CSXCareers fa-eoxa-saasfaprod1.fa.ocs/CX_9001 fa-eozb-saasfaprod1.fa.ocs/CX_5001
  fa-eozc-saasfaprod1.fa.ocs/CX_6001 fa-epcb-saasfaprod1.fa.ocs/CX fa-epec-saasfaprod1.fa.ocs/CX_1001 fa-epeq-saasfaprod1.fa.ocs/CX_2002
  fa-epje-saasfaprod1.fa.ocs/BSFCareers fa-eply-saasfaprod1.fa.ocs/CX_1,Careers fa-epmd-saasfaprod1.fa.ocs/CX_3001 fa-epmn-saasfaprod1.fa.ocs/SCVWaterCareers
  fa-epmr-saasfaprod1.fa.ocs/CX_1,Sodiaal-nous-rejoindre fa-epod-saasfaprod1.fa.ocs/CX fa-epop-saasfaprod1.fa.ocs/CX_1 fa-epph-saasfaprod1.fa.ocs/CX_1
  fa-epqf-saasfaprod1.fa.ocs/CX_2001 fa-epqq-saasfaprod1.fa.ocs/CX_1 fa-epss-saasfaprod1.fa.ocs/CX_1 fa-eptm-saasfaprod1.fa.ocs/CX_4001
  fa-epuh-saasfaprod1.fa.ocs/CX_1 fa-epvs-saasfaprod1.fa.ocs/CX_1,jobsearch fa-epvt-saasfaprod1.fa.ocs/Partner,Schools,WSCC fa-epwu-saasfaprod1.fa.ocs/CX_1
  fa-epxe-saasfaprod1.fa.ocs/CX_1001 fa-epxn-saasfaprod1.fa.ocs/CX_1,CX_2001,CX_6001,CX_7001,Sidra-Career-Site,jobsearch fa-epzg-saasfaprod1.fa.ocs/CX_1
  fa-eqai-saasfaprod1.fa.ocs/CX_1001 fa-eqbh-saasfaprod1.fa.ocs/CX_7001 fa-eqbv-saasfaprod1.fa.ocs/CX_1001 fa-eqcd-saasfaprod1.fa.ocs/CX_1
  fa-eqdg-saasfaprod1.fa.ocs/CX_1001 fa-eqec-saasfaprod1.fa.ocs/CX_2 fa-eqfz-saasfaprod1.fa.ocs/CX_4008,CareersAtWincanton
  fa-eqgc-saasfaprod1.fa.ocs/CX_2,CX_6 fa-eqgp-saasfaprod1.fa.ocs/CX_1001 fa-eqhm-saasfaprod1.fa.ocs/CX_2 fa-eqhn-saasfaprod1.fa.ocs/CX_1,CX_2
  fa-eqid-saasfaprod1.fa.ocs/CX_1,CX_1001 fa-eqie-saasfaprod1.fa.ocs/CX_1 fa-eqkk-saasfaprod1.fa.ocs/CX_2001 fa-eqlf-saasfaprod1.fa.ocs/CX_1
  fa-eqnh-saasfaprod1.fa.ocs/Travailler-a-la-Defense,Werken-bij-Defensie,Werken-bij-Defensie-Jobdagen-Stages
  fa-eqnk-saasfaprod1.fa.ocs/CX_2001,CX_6001,CX_6004 fa-eqnr-saasfaprod1.fa.ocs/CX_1020 fa-eqpz-saasfaprod1.fa.ocs/CX_1 fa-eqqg-saasfaprod1.fa.ocs/CX_1001
  fa-eqsg-saasfaprod1.fa.ocs/CX_1 fa-eqto-saasfaprod1.fa.ocs/CX_1 fa-equm-saasfaprod1.fa.ocs/CX_1,CX_1001,CX_2001
  fa-eqva-saasfaprod1.fa.ocs/FidelityCareerSite fa-eqvg-saasfaprod1.fa.ocs/CX_4001,jobsearch fa-eqwz-saasfaprod1.fa.ocs/CX_3001
  fa-eqzh-saasfaprod1.fa.ocs/Avient,CX_1 fa-eqzr-saasfaprod1.fa.ocs/CX_2001 fa-eran-saasfaprod1.fa.ocs/CX_1 fa-erar-saasfaprod1.fa.ocs/watsonsmy
  fa-erav-saasfaprod1.fa.ocs/SEW-jobs-and-career fa-erbb-saasfaprod1.fa.ocs/CX_10,CX_1007,CX_1016,CX_19,CX_25,CX_31,CX_40,CX_43,CX_7
  fa-ercy-saasfaprod1.fa.ocs/CX_2001 fa-erjf-saasfaprod1.fa.ocs/CX_1 fa-erjt-saasfaprod1.fa.ocs/CX_3001 fa-ermg-saasfaprod1.fa.ocs/CX_1
  fa-erno-saasfaprod1.fa.ocs/CX_1 fa-ernw-saasfaprod1.fa.ocs/CX_2001 fa-eron-saasfaprod1.fa.ocs/CX_2001 fa-erqb-saasfaprod1.fa.ocs/CX_1
  fa-erqf-saasfaprod1.fa.ocs/CX_1 fa-erqw-saasfaprod1.fa.ocs/D360BankCareerPage fa-errt-saasfaprod1.fa.ocs/CX_2001,jobsearch
  fa-ertb-saasfaprod1.fa.ocs/CX_2,CX_2001 fa-ertg-saasfaprod1.fa.ocs/CX_1 fa-eryf-saasfaprod1.fa.ocs/CX_1 fa-eryk-saasfaprod1.fa.ocs/CX_1001
  fa-esaq-saasfaprod1.fa.ocs/OrionCareers fa-esau-saasfaprod1.fa.ocs/CX_1001,crawco-jobs fa-esbp-saasfaprod1.fa.ocs/CX_1
  fa-esbv-saasfaprod1.fa.ocs/CX_1,CX_10,CX_2001 fa-escn-saasfaprod1.fa.ocs/CX_1 fa-escq-saasfaprod1.fa.ocs/CX_1001 fa-esfc-saasfaprod1.fa.ocs/CX_1
  fa-esfy-saasfaprod1.fa.ocs/CX_10,CX_7,dexa-group-en,dexa-group-id,medela-potentia-en,medela-potentia-id fa-esgl-saasfaprod1.fa.ocs/CX_3001,PIF-Careers
  fa-esgr-saasfaprod1.fa.ocs/CX_1 fa-esgu-saasfaprod1.fa.ocs/CX_1 fa-eshb-saasfaprod1.fa.ocs/CX_1003 fa-esiu-saasfaprod1.fa.ocs/CX_1,CX_1001,CX_2001
  fa-esiv-saasfaprod1.fa.ocs/CX_1 fa-esjf-saasfaprod1.fa.ocs/CX_1 fa-eskj-saasfaprod1.fa.ocs/CX_1001 fa-eslq-saasfaprod1.fa.ocs/CX_1001
  fa-esmc-saasfaprod1.fa.ocs/CX_1 fa-esms-saasfaukgovprod1.fa.ocs/CX_1 fa-esmz-saasfaprod1.fa.ocs/CX_1001 fa-esow-saasfaprod1.fa.ocs/CX_1
  fa-espf-saasfaprod1.fa.ocs/CX_1 fa-espx-saasfaprod1.fa.ocs/CX_1,CX_1001,CX_1003,CX_1005,CX_1006,CX_1007 fa-esqe-saasfaprod1.fa.ocs/CX_1
  fa-essf-saasfaprod1.fa.ocs/CX_1 fa-essm-saasfaprod1.fa.ocs/CX_1 fa-esst-saasfaprod1.fa.ocs/CX_1001 fa-esta-saasfaprod1.fa.ocs/CX_1001
  fa-esth-saasfaprod1.fa.ocs/CX_1 fa-esti-saasfaprod1.fa.ocs/CX_1 fa-esvb-saasfaprod1.fa.ocs/CX_1 fa-eswr-saasfaprod1.fa.ocs/CX_1
  fa-esxc-saasfaprod1.fa.ocs/CX_2003 fa-esyi-saasfaprod1.fa.ocs/CX_1 fa-etbm-saasfaprod1.fa.ocs/CX_1 fa-etbx-saasfaprod1.fa.ocs/CX_1001,nfcu
  fa-etgw-saasfaprod1.fa.ocs/CX_1 fa-ethm-saasfaprod1.fa.ocs/CX_1 fa-etiv-saasfaprod1.fa.ocs/CX_2001 fa-etjb-saasfaprod1.fa.ocs/CX_1
  fa-etjd-saasfaprod1.fa.ocs/CX_1,FirstEnergyCareers fa-etjg-saasfaprod1.fa.ocs/Chilis,Maggianos,RSC fa-etlq-saasfaprod1.fa.ocs/CX_1
  fa-etna-saasfaprod1.fa.ocs/CX_1 fa-etnf-saasfaprod1.fa.ocs/CX_1001
  fa-etnv-saasfaprod1.fa.ocs/CX_1,amery-hospital-and-clinic,capitol-view-transitional-care-center,healthpartners,healthpartners-ghi,hudson-hospital,regions-hospital
  fa-etol-saasfaprod1.fa.ocs/CX_1 fa-etqd-saasfaprod1.fa.ocs/CX_1 fa-etqo-saasfaprod1.fa.ocs/CX_1 fa-etrb-saasfaprod1.fa.ocs/CX_3001,weber-county-careers
  fa-etrr-saasfaprod1.fa.ocs/CX_6001,CX_8005 fa-etrw-saasfaprod1.fa.ocs/CX_1 fa-etsa-saasfaprod1.fa.ocs/CX_1 fa-etsl-saasfaprod1.fa.ocs/CX_1
  fa-etuc-saasfaprod1.fa.ocs/CX_1 fa-etum-saasfaprod1.fa.ocs/CX_1,floridablue,webtpa fa-etus-saasfaprod1.fa.ocs/CX_1001,CX_2001,CX_2004
  fa-etuy-saasfaeuraprod1.fa.ocs/CX_1 fa-etvc-saasfaprod1.fa.ocs/CX_1001 fa-etvl-saasfaprod1.fa.ocs/CX_1 fa-etwa-saasfaprod1.fa.ocs/CX_1001
  fa-etwn-saasfaprod1.fa.ocs/CX_1 fa-etwq-saasfaprod1.fa.ocs/CX_1 fa-etxt-saasfaprod1.fa.ocs/CX_5 fa-etxx-saasfaprod1.fa.ocs/CX_1
  fa-etyi-saasfaprod1.fa.ocs/CX_1001,MrPriceGroupCareers fa-etyr-saasfaprod1.fa.ocs/CX_2,CX_4 fa-etzd-saasfaprod1.fa.ocs/CX_1001
  fa-eubm-saasfaprod1.fa.ocs/CX_1 fa-euca-saasfaprod1.fa.ocs/Space42Careers fa-eucb-saasfaprod1.fa.ocs/CX_3002 fa-eucc-saasfaprod1.fa.ocs/CX_1
  fa-eudi-saasfaprod1.fa.ocs/CX_1 fa-eueh-saasfaprod1.fa.ocs/CX_1 fa-euei-saasfaprod1.fa.ocs/CX_1,CX_2003 fa-eufa-saasfaprod1.fa.ocs/CX_1
  fa-eufk-saasfaprod1.fa.ocs/CX_1 fa-eugn-saasfaprod1.fa.ocs/UniSuperCareers fa-eugp-saasfaprod1.fa.ocs/CX_1,CX_3001,career-synlab
  fa-eugq-saasfaprod1.fa.ocs/CX_1001 fa-eugs-saasfaprod1.fa.ocs/CX_2002,CX_7001 fa-eugx-saasfaprod1.fa.ocs/CX_1001 fa-euha-saasfaprod1.fa.ocs/CX_1
  fa-euhj-saasfaukgovprod1.fa.ocs/CX_1,CX_1001 fa-euii-saasfaprod1.fa.ocs/careers fa-eujk-saasfaprod1.fa.ocs/CX_1,CX_1001,CX_5 fa-eujo-saasfaprod1.fa.ocs/CX_1
  fa-eukk-saasfaprod1.fa.ocs/CX_1 fa-eukp-saasfaprod1.fa.ocs/CX_1 fa-eukq-saasfaprod1.fa.ocs/CX_1,CX_3 fa-euld-saasfaprod1.fa.ocs/CX_3001
  fa-eulx-saasfaprod1.fa.ocs/CX_1,CityOfParramattaCareers fa-eumz-saasfaprod1.fa.ocs/CX_1 fa-eunv-saasfaprod1.fa.ocs/CX_1001 fa-euok-saasfaprod1.fa.ocs/CX_1
  fa-eups-saasfaprod1.fa.ocs/CX_1,ULSolutionsCareers fa-eupt-saasfaprod1.fa.ocs/CX_1 fa-euqk-saasfaprod1.fa.ocs/CX_1 fa-euqo-saasfaprod1.fa.ocs/CX_2
  fa-euqw-saasfaprod1.fa.ocs/CX_2001 fa-eurk-saasfaprod1.fa.ocs/CX_2 fa-eurt-saasfaprod1.fa.ocs/CX_2004 fa-euru-saasfaprod1.fa.ocs/CX_1,External
  fa-eute-saasfaprod1.fa.ocs/CX_1 fa-eutm-saasfaprod1.fa.ocs/CX_1,CX_2 fa-eutv-saasfaprod1.fa.ocs/CX_1,CX_1001 fa-euuc-saasfaprod1.fa.ocs/CX_1,CX_2
  fa-euud-saasfaprod1.fa.ocs/CX_1001,CX_2001 fa-euum-saasfaprod1.fa.ocs/CX_1 fa-euup-saasfaprod1.fa.ocs/CX_1
  fa-euwp-saasfaprod1.fa.ocs/CX_1,CX_1003,Mayo-UK,Mayo-US fa-euwx-saasfaprod1.fa.ocs/CX_1 fa-euxc-saasfaprod1.fa.ocs/CX_1
  fa-euxi-saasfaukgovprod1.fa.ocs/CX_1001 fa-euxw-saasfaprod1.fa.ocs/CX_1 fa-euxy-saasfaprod1.fa.ocs/CX_1 fa-euyb-saasfaprod1.fa.ocs/CX_1001
  fa-euyk-saasfaprod1.fa.ocs/CX_3,PenskeCareers fa-euyo-saasfaprod1.fa.ocs/CX_4 fa-euyq-saasfaprod1.fa.ocs/CX_1 fa-euzi-saasfaprod1.fa.ocs/CX_1,CX_4
  fa-euzu-saasfaprod1.fa.ocs/CX_1001 fa-evad-saasfaprod1.fa.ocs/ef fa-evav-saasfaprod1.fa.ocs/connecticutchildrenscareers fa-evax-saasfaprod1.fa.ocs/CX_1001 fa-evkm-saasfaprod1.fa.ocs/CX_1004
  fa-evcg-saasfaprod1.fa.ocs/CX_1 fa-evcm-saasfaprod1.fa.ocs/CX_1 fa-evdi-saasfaprod1.fa.ocs/WarbyParkerCareers fa-evdq-saasfaprod1.fa.ocs/CX_2001
  fa-evei-saasfaprod1.fa.ocs/CX_1001 fa-evem-saasfaprod1.fa.ocs/CX_1 fa-eveq-saasfaprod1.fa.ocs/CX_1 fa-evew-saasfaprod1.fa.ocs/CX_1
  fa-evfg-saasfaprod1.fa.ocs/CX_1 fa-evfm-saasfaprod1.fa.ocs/CX_1029 fa-evfp-saasfaprod1.fa.ocs/CX_2 fa-evft-saasfaprod1.fa.ocs/CX_1001,nmdccareers
  fa-evge-saasfaprod1.fa.ocs/CX_1 fa-evgk-saasfaprod1.fa.ocs/Bonnell fa-evhj-saasfaprod1.fa.ocs/CX_1 fa-evii-saasfaprod1.fa.ocs/CX_1
  fa-evjf-saasfaprod1.fa.ocs/CX_1 fa-evjm-saasfaprod1.fa.ocs/CX_1003,CX_4001 fa-evjy-saasfaprod1.fa.ocs/CX_1 fa-evkm-saasfaprod1.fa.ocs/CX_1004
  fa-evkz-saasfaprod1.fa.ocs/CX_2001,CX_3001,Community,opportunities fa-evlb-saasfaprod1.fa.ocs/CX_1 fa-evlf-saasfaprod1.fa.ocs/CX_1,CX_2001
  fa-evlj-saasfaprod1.fa.ocs/CX_1001 fa-evlo-saasfaprod1.fa.ocs/CX_1,CX_2 fa-evlp-saasfaprod1.fa.ocs/CX_1 fa-evly-saasfaprod1.fa.ocs/CX_1
  fa-evmb-saasfaprod1.fa.ocs/CX_1 fa-evmm-saasfaprod1.fa.ocs/CX_1 fa-evmr-saasfaprod1.fa.ocs/CX_1 fa-evng-saasfaprod1.fa.ocs/LBWF
  fa-evnp-saasfaprod1.fa.ocs/CX_3001 fa-evpg-saasfaeuraprod1.fa.ocs/CX_1001 fa-evqv-saasfaprod1.fa.ocs/CX_1 fa-evra-saasfaprod1.fa.ocs/SARB
  fa-evrg-saasfaprod1.fa.ocs/CX_1,CX_2,CX_3 fa-evst-saasfaprod1.fa.ocs/CX_1001 fa-evtx-saasfaprod1.fa.ocs/CX_1 fa-evue-saasfaprod1.fa.ocs/CX_1
  fa-evuf-saasfaprod1.fa.ocs/CX_1 fa-evup-saasfaprod1.fa.ocs/CX_1 fa-evvx-saasfaprod1.fa.ocs/CX_1,The-Redpath-Group fa-evwi-saasfaprod1.fa.ocs/CX_1
  fa-evwo-saasfaprod1.fa.ocs/CX_1,CX_1001,CX_2001,CX_2003,CX_3,CX_5,IPLPCareer fa-evxn-saasfaukgovprod1.fa.ocs/CX_1,CX_1001 fa-evxo-saasfaprod1.fa.ocs/CX_1
  fa-evxv-saasfaprod1.fa.ocs/CX_2001,CX_2002 fa-evyf-saasfaprod1.fa.ocs/StudentJobs fa-evyj-saasfaprod1.fa.ocs/CX_1 fa-evyu-saasfaprod1.fa.ocs/CX_1
  fa-evzn-saasfaukgovprod1.fa.ocs/CX_1001,UKRI-Careers,UKSBS-Careers fa-evzu-saasfaprod1.fa.ocs/CX_1 fa-ewab-saasfaprod1.fa.ocs/CX_1
  fa-ewag-saasfaprod1.fa.ocs/CX_1 fa-ewao-saasfaprod1.fa.ocs/CX_1 fa-ewbi-saasfaprod1.fa.ocs/CX_1,CX_4 fa-ewbu-saasfaprod1.fa.ocs/CX_1
  fa-ewca-saasfaprod1.fa.ocs/CX_1 fa-ewcd-saasfaprod1.fa.ocs/JGCGroup fa-ewci-saasfaprod1.fa.ocs/CX_1 fa-ewcy-saasfaprod1.fa.ocs/CX_1
  fa-ewde-saasfaprod1.fa.ocs/CX_1 fa-ewdf-saasfaprod1.fa.ocs/CX_1001 fa-ewdg-saasfaprod1.fa.ocs/CX_1,CynclyJobs fa-ewdp-saasfaprod1.fa.ocs/Portal-USB
  fa-eweh-saasfaprod1.fa.ocs/CX_2001,Telent fa-ewfb-saasfaprod1.fa.ocs/Careers,GEMSNursing fa-ewfi-saasfaprod1.fa.ocs/CX_1
  fa-ewfm-saasfaprod1.fa.ocs/klepierre,steenstrom fa-ewfo-saasfaprod1.fa.ocs/CX_1 fa-ewfq-saasfaprod1.fa.ocs/CX_1 fa-ewgu-saasfaprod1.fa.ocs/CX_2001
  fa-ewic-saasfaprod1.fa.ocs/CX_1 fa-ewik-saasfaprod1.fa.ocs/CX_1 fa-ewil-saasfaprod1.fa.ocs/CX_1 fa-ewje-saasfaprod1.fa.ocs/CX_1,CX_1001
  fa-ewji-saasfaprod1.fa.ocs/CX_1 fa-ewjt-saasfaprod1.fa.ocs/CX_2 fa-ewkd-saasfaprod1.fa.ocs/CX_1,USF fa-ewle-saasfaprod1.fa.ocs/CX_1
  fa-ewlq-saasfaprod1.fa.ocs/CX_1 fa-ewlx-saasfaprod1.fa.ocs/CX_1,CX_2 fa-ewmp-saasfaprod1.fa.ocs/CX_1001 fa-ewmw-saasfaprod1.fa.ocs/CX_1
  fa-ewmx-saasfaprod1.fa.ocs/CX_1 fa-ewmy-saasfaprod1.fa.ocs/CX_1 fa-ewnb-saasfaprod1.fa.ocs/CX_3001 fa-ewnp-saasfaprod1.fa.ocs/CX_3
  fa-ewnv-saasfaprod1.fa.ocs/BIBANCA-Lavora-Con-Noi fa-ewnx-saasfaprod1.fa.ocs/CX_1001 fa-ewnz-saasfaprod1.fa.ocs/CX_1 fa-ewpe-saasfaprod1.fa.ocs/CX_1
  fa-ewph-saasfaprod1.fa.ocs/CX_1001 fa-ewqb-saasfaprod1.fa.ocs/CX_1,JobSearch-GulfBank fa-ewqm-saasfaprod1.fa.ocs/CX_1,CX_1001
  fa-ewqq-saasfaprod1.fa.ocs/hkbu fa-ewqy-saasfaprod1.fa.ocs/CX_1 fa-ewrh-saasfaprod1.fa.ocs/RayaCareers fa-ewrl-saasfaprod1.fa.ocs/CX_1001
  fa-ewtd-saasfaprod1.fa.ocs/CX_7001 fa-ewtk-saasfaprod1.fa.ocs/CX_4001 fa-ewto-saasfaprod1.fa.ocs/CX_1001 fa-ewtx-saasfaprod1.fa.ocs/CX_1
  fa-ewub-saasfaprod1.fa.ocs/CX_26 fa-ewur-saasfaprod1.fa.ocs/CX_1,CX_3 fa-ewwt-saasfaprod1.fa.ocs/Americold-Careers,CX_6001 fa-ewwx-saasfaprod1.fa.ocs/CX_1
  fa-ewxl-saasfaprod1.fa.ocs/CX_1001 fa-ewxu-saasfaprod1.fa.ocs/APS-Career-Site fa-ewye-saasfaprod1.fa.ocs/AkosomboHotelsLtd,NEDCo,VLTC,VoltaRiverAuthority
  fa-ewzu-saasfaprod1.fa.ocs/CX_1 fa-ewzx-saasfaprod1.fa.ocs/CX_1 fa-exad-saasfaprod1.fa.ocs/CX_1 fa-exbd-saasfaprod1.fa.ocs/CX_1
  fa-exby-saasfaprod1.fa.ocs/CX_1013 fa-exci-saasfaprod1.fa.ocs/CX_2,CX_3 fa-exco-saasfaprod1.fa.ocs/CX_1,MinnesotaJudicialBranch
  fa-exdf-saasfaprod1.fa.ocs/CX_1001 fa-exdl-saasfaprod1.fa.ocs/CX_2 fa-exdu-saasfaprod1.fa.ocs/CX_1,CX_1001 fa-exdv-saasfaprod1.fa.ocs/CX_1,Careers
  fa-exea-saasfaprod1.fa.ocs/CX_1001 fa-exer-saasfaprod1.fa.ocs/CX_1,CX_1001 fa-exew-saasfaprod1.fa.ocs/CX_1 fa-exfj-saasfaprod1.fa.ocs/CX_1,CX_3
  fa-exfs-saasfaprod1.fa.ocs/CX_2,CareersAtDowner fa-exgl-saasfaprod1.fa.ocs/JoinOurTeam
  fa-exhh-saasfaprod1.fa.ocs/CX_2001,CX_2002,Staples,StaplesCanada,StaplesInc,StaplesRetail fa-exhj-saasfaprod1.fa.ocs/CX_1 fa-exjq-saasfaprod1.fa.ocs/SHEIN
  fa-exki-saasfaprod1.fa.ocs/CX_1,CX_1001,CX_2001 fa-exkk-saasfaprod1.fa.ocs/CX_1 fa-exlt-saasfaprod1.fa.ocs/CX_1 fa-exmi-saasfaprod1.fa.ocs/CX_1
  fa-exna-saasfaprod1.fa.ocs/CX_1 fa-exnk-saasfaprod1.fa.ocs/CareerSite fa-exnq-saasfaprod1.fa.ocs/CX_1 fa-exnr-saasfaprod1.fa.ocs/CX_1
  fa-exnu-saasfaprod1.fa.ocs/CX_1,CX_2 fa-exow-saasfaprod1.fa.ocs/CX_1 fa-exox-saasfaprod1.fa.ocs/CX_1001 fa-expc-saasfaprod1.fa.ocs/CX_1
  fa-expf-saasfaeuraprod1.fa.ocs/CX_1001 fa-exph-saasfaprod1.fa.ocs/jubilant fa-expo-saasfaprod1.fa.ocs/CX_1 fa-exqb-saasfaprod1.fa.ocs/CX_1003
  fa-exrr-saasfaprod1.fa.ocs/abbott,ajax,govanbrown,layton,lfdriscoll,pavarini,pavarinimcgovern,rcandersen,stobg,structuretoneintnl,structuretoneus
  fa-exru-saasfaukgovprod1.fa.ocs/CX_1 fa-exrw-saasfaprod1.fa.ocs/CX_1 fa-extu-saasfaprod1.fa.ocs/CX_1 fa-exty-saasfaprod1.fa.ocs/CX_1,Intern
  fa-exuc-saasfaprod1.fa.ocs/CX_1001 fa-exuf-saasfaprod1.fa.ocs/SLAC,Stanford fa-exvn-saasfaprod1.fa.ocs/CX_1 fa-exvu-saasfaprod1.fa.ocs/CX_1,CX_1002,CX_1003
  fa-exvv-saasfaprod1.fa.ocs/HUDSONHOMES,Hudson fa-exwy-saasfaprod1.fa.ocs/CX_1001,CX_4001 fa-exxd-saasfaprod1.fa.ocs/CX_3
  fa-exxm-saasfaprod1.fa.ocs/CX_1,CX_2,CX_3,CX_4,CX_5 fa-exxn-saasfaprod1.fa.ocs/CX_1,CX_1001,CX_2 fa-exzv-saasfaprod1.fa.ocs/CX_1
  fa-eyau-saasfaprod1.fa.ocs/Argano-Careers,CX_1 fa-eycl-saasfaeuraprod1.fa.ocs/CX_4025 fa-eyem-saasfaprod1.fa.ocs/nabors-careers
  fa-eygi-saasfaprod1.fa.ocs/CX_1 fa-eygk-saasfaprod1.fa.ocs/CADRail fa-eygo-saasfaprod1.fa.ocs/CX_2001 fa-eyhb-saasfaprod1.fa.ocs/CX_1
  fa-eyip-saasfaprod1.fa.ocs/CX_4001 fa-eyjj-saasfaprod1.fa.ocs/CX_1 fa-eykz-saasfaprod1.fa.ocs/CX_1 fa-eylc-saasfaeuraprod1.fa.ocs/CX_1
  faulkner-iccjjb.fa.ocs/CX_1 fda.fa.us1/CX_1,CX_1001 fusion-iaeikf.fa.ocs/SaudiCementCareerSite geduglobal-iabmbn.fa.ocs/CX_1,GEDU gka.fa.us1/CX
  gpi-iacriz.fa.ocs/CX_1 hbap.fa.us1/CX_1 hbbd.fa.em2/CX hbbq.fa.us2/CX_1 hbcp.fa.us2/CX_1,CX_2,CX_3,CX_4,CX_6 hcal.fa.us2/CX_1001 hcas.fa.us1/CX_1001
  hcbo.fa.us2/CX_1 hcbt.fa.em2/CX,CX_1001 hccg.fa.us2/CX hccz.fa.em3/CX_2 hcdt.fa.us2/CX hcdtgccprod-iayeqy.fa.ocs/CX
  hcex.fa.us2/Energy-Solutions,Robotics,careers-telamon hcfa.fa.us2/AmnealCareers,AmnealIndiaCareers,CX,CX_1005,CX_5001,KashivUSCareers hcgh.fa.ap1/CX_3001
  hcgi.fa.us2/CX_2 hcgn.fa.us2/CX_1 hchx.fa.em2/CX_1 hcib.fa.us2/CX_1001 hciq.fa.em2/CX_1 hcjm.fa.us2/CX_1 hcjq.fa.ap1/CX,CX_1,CX_1001,CX_13,CX_21,CX_25,CX_9
  hcjy.fa.us2/CX_1 hckd.fa.us2/CX_1 hckz.fa.us2/CX_1 hcld.fa.em2/CX_1 hcml.fa.us2/AEO-Careers,CX_2 hcmn.fa.ap1/CX_1001 hcnh.fa.us2/CX_4001,Careersite
  hcnq.fa.em2/CX hcnz.fa.us2/NSFCareers hcog.fa.em2/CX_1,CX_1003,CX_2,CX_2001,CX_4001 hcop.fa.us2/CX_5001 hcor.fa.us2/CX_1,CX_1001 hcpd.fa.ca2/CX_1,Careers
  hcpo.fa.ap1/CX_2001 hcps.fa.us2/CX_1 hcqq.fa.us2/CX_5004 hcqr.fa.em2/CX_2005 hcqt.fa.em2/Reale-Group hcrb.fa.us2/BostonBeerCareers,CX
  hcre.fa.us2/CX_1,CX_3001 hcrg.fa.em2/CX_1 hcri.fa.em2/CX_1 hcrw.fa.us2/CX_1 hcsb.fa.us2/CX_1 hctj.fa.em2/CX_1002 hctq.fa.us2/CX_1 hcts.fa.em2/CX_1
  hctz.fa.us2/CX_1001 hcug.fa.us2/CX_2001 hcun.fa.us2/CX_1 hcut.fa.ap2/Careers hcvk.fa.em2/CX_16 hcwf.fa.ap1/CX_1005
  hcwp.fa.us2/CX_1,CX_2001,CX_2004,CX_3004,CX_8001 hcwt.fa.us2/CX
  hcwx.fa.us2/CX_1,CX_12,CX_13,CX_14,CX_15,CX_17,CX_2,CX_20,CX_3001,CX_5,CX_6,CX_6001,CX_7,CX_8 hcxb.fa.em2/CX_1 hcxg.fa.em2/CX_1,CX_2 hcxs.fa.us2/CX_1
  hcyc.fa.us2/CX_1 hcyt.fa.ap1/CX hczf.fa.em2/CX_1 hczw.fa.us2/CX_1001 hdat.fa.us2/CX hdbc.fa.em2/CX hdbg.fa.us2/CX_1 hdbj.fa.em2/CX_1 hdbs.fa.em2/CX_1001
  hdbt.fa.us2/CX_1 hdcs.fa.ap1/CX_13008,CX_13009 hdde.fa.us2/CX hddl.fa.us2/CX_2 hdeh.fa.em3/CX_1 hdep.fa.us2/CX hdex.fa.em3/CX_1 hdfg.fa.em3/CX
  hdga.fa.em3/CX_1,Lawsonfuses,Lucyelectric,Lucygroupheadoffice,Lucyzodion,lucygroup hdhe.fa.em3/CX,CX_1 hdhf.fa.us6/CX_2001 hdhl.fa.us6/CX_1
  hdhy.fa.em3/AperamCareerSite hdid.fa.us2/CX_1 hdin.fa.em3/CX_10001,CX_9001 hdix.fa.em3/CX_1 hdiy.fa.us2/CX
  hdjm.fa.ca2/CX,CX_2,CX_3,CX_5,CX_5001,CX_6,LeachmanCattle,SCCL,TransOva hdjq.fa.us2/CX_1 hdjs.fa.us6/Careers hdkk.fa.us6/CX_2001
  hdks.fa.ca2/CX_1,Careers-Definity hdmm.fa.us6/CX hdnn.fa.us6/CX,CX_1 hdow.fa.us6/CX_1001,CX_1003 hdox.fa.us6/CX_1
  hdpc.fa.us2/CX_3001,CX_3002,CampusHiring,LateralHiring hdpn.fa.us6/CX_1 hdra.fa.em5/CX_1,CX_1001 hdrc.fa.ca3/CX_1,CX_3001,CX_7002 hdrm.fa.em2/JIB
  hdsn.fa.us6/AFRICA,CX_1 hen.fa.em2/SALIC-Job-Portal hktdc-iabptj.fa.ocs/CX_1 houstonisd-ibffqy.fa.ocs/CX_1 huf.fa.us1/CX_1 hza.fa.us1/CX_2024
  ia-erp-iaedkf.fa.ocs/CX_1001 iaacnf.fa.ocs/Current-Opportunities iaaemj.fa.ocs/CX_1001 iaagiz.fa.ocs/bristlecone-careers iaagkf.fa.ocs/CX_1 iaagmj.fa.ocs/GG
  iaahnf.fa.ocs/CX_1 iaajtj.fa.ocs/CX_1 iaaktz.fa.ocs/CX_1,CX_2 iaaley.fa.ocs/CX_1 iaamcp.fa.ocs/CSB iaantz.fa.ocs/CX_1 iaaonf.fa.ocs/CX_1 iaaqbn.fa.ocs/CX_1
  iaaras.fa.ocs/CX_1,CX_2,CX_3,CX_4 iaarcp.fa.ocs/CX_1 iaarey.fa.ocs/CX_1001 iaarkf.fa.ocs/CX_1 iaartj.fa.ocs/BNMCareers iaasbk.fa.ocs/CX_1,Hayat
  iaatnf.fa.ocs/CX_1 iaauas.fa.ocs/CX_1 iaavas.fa.ocs/CX_1,CX_4001 iaavey.fa.ocs/CX_1 iaaviz.fa.ocs/CX_1,Jobs-at-Icertis iaaxey.fa.ocs/CX_1
  iaaxhs.fa.ocs/CX_1001 iaaxiz.fa.ocs/OpusCareers iaaxzv.fa.ocs/bc-er iaayou.fa.ocs/CX_1001 iaaywd.fa.ocs/CX_1 iaayzv.fa.ocs/CX_1,SIGA
  iaazkf.fa.ocs/CX_1,SPL-Careers iabbkf.fa.ocs/CX_1001 iabcbn.fa.ocs/CX_1,DLL iabcbv.fa.ocs/CX_1001 iabdgs.fa.ocs/Estonia,Finland
  iabeey.fa.ocs/CX_1001,CX_1003,CX_2001,CX_2003 iabfwd.fa.ocs/VAGAS iabgcp.fa.ocs/CX_1 iabhtj.fa.ocs/CLP-Recruitment-System iabibv.fa.ocs/CX_1
  iabigs.fa.ocs/Kirey-Career-Site iabiiz.fa.ocs/CX_1 iablcp.fa.ocs/CX_1,TejasNetworks iaboey.fa.ocs/CX_1,CX_2,CX_4 iabqiz.fa.ocs/CX_1
  iabuas.fa.ocs/CX_1,Careers iabvey.fa.ocs/CX_1005 iabwey.fa.ocs/CX_1,CX_3 iabxas.fa.ocs/CX_1 iabzbn.fa.ocs/CX_1 iaccgs.fa.ocs/CX_1 iaceiz.fa.ocs/CX_1
  iacfey.fa.ocs/CX_1007 iacfgs.fa.ocs/Expleo iachey.fa.ocs/CX_1001 iaclgs.fa.ocs/CX_1001 iacpey.fa.ocs/CX_1 iacqey.fa.ocs/CX_1 iacrgs.fa.ocs/CX_1
  iacsey.fa.ocs/CX_1 iadugs.fa.ocs/CX_1001 iadygs.fa.ocs/CX_1 iadyup.fa.ocs/CX_4001 iaeegs.fa.ocs/CX_1 iaefup.fa.ocs/CX_1 iaejup.fa.ocs/UOA-Careers
  iaemup.fa.ocs/CAMH,CX_1 iaetme.fa.ocs/Standard,student iafkkf.fa.ocs/CX_1001 iaghme.fa.ocs/CX_1 iagime.fa.ocs/CX_1 iagjme.fa.ocs/CX_1,CX_1001,CX_1005
  iagtme.fa.ocs/CX_2 iagxme.fa.ocs/CX_1 iahbme.fa.ocs/CX_1 iaheme.fa.ocs/CX_1003 iahgme.fa.ocs/CX_3001 iahime.fa.ocs/CX_1,Costain iahkme.fa.ocs/Telecel
  iahmme.fa.ocs/CX_1001 iahome.fa.ocs/PYXUS iahtgs.fa.ocs/CX_1 iahxgs.fa.ocs/CX_1001 iaiigs.fa.ocs/CX_1 iaings.fa.ocs/CX_1,SinchCareer iajmgs.fa.ocs/CX_2
  ialegs.fa.ocs/CX_1,CX_2001,CX_2004 ialime.fa.ocs/jobsattatasteeluk ialjqy.fa.ocs/CX_1 ialmme.fa.ocs/ciklum-career iamgold-iacezv.fa.ocs/CX_1
  iamjgs.fa.ocs/CX_2 iamzme.fa.ocs/Transpennine iaotqy.fa.ocs/CX_1 iaoxqy.fa.ocs/unitedregionalcareers iapiqy.fa.ocs/CX_1 iascqy.fa.ocs/CX_1
  iaucqy.fa.ocs/CX_1 iavhqy.fa.ocs/ACBRecruiting,ACBSRecruiting iawfqy.fa.ocs/CX_1 iawmqy.fa.ocs/careers iaxmqy.fa.ocs/Wingstop-GSC iaymqy.fa.ocs/CX_1
  iayzqy.fa.ocs/CX_1 iazbqy.fa.ocs/CX_1 iazcqy.fa.ocs/CX_1 iazhqy.fa.ocs/CX_1 iaziqy.fa.ocs/CX_1,UberCareers iazuqy.fa.ocs/CX_1 ibaeqy.fa.ocs/CX_1
  ibanqy.fa.ocs/CX_1,CX_4 ibbyqy.fa.ocs/CX_1,CX_2,CX_3,CX_4 ibcjqy.fa.ocs/CX_2,jobsmymlc ibdyqy.fa.ocs/CX_1 ibedqy.fa.ocs/ONEGas-Careers ibewqy.fa.ocs/CX_1001
  ibfhqy.fa.ocs/CX_1,FHBCareers ibiyqy.fa.ocs/Westcareers ibjzqy.fa.ocs/CX_1 iblyjb.fa.ocs/CX_2001,cytel ibmdjb.fa.ocs/CX_1 ibmljb.fa.ocs/CX_1005
  ibmqjb.fa.ocs/CX_1 ibmsjb.fa.ocs/CX_2001 ibmwjb.fa.ocs/CX_1 ibmxjb.fa.ocs/CX_2 ibnjjb.fa.ocs/CX_1 ibnqjb.fa.ocs/CX_1,Mariner-Careers iboijb.fa.ocs/CX_1003
  ibpcjb.fa.ocs/CX_1004 ibphjb.fa.ocs/gwinnett ibpwjb.fa.ocs/CX_1 ibqajb.fa.ocs/CX_1 ibqbjb.fa.ocs/CX_1,Honeywell ibqcjb.fa.ocs/CX_1 ibqhjb.fa.ocs/MNPS,PY
  ibqmjb.fa.ocs/Monro-Careers ibqujb.fa.ocs/CX_1 ibqzjb.fa.ocs/CX_1001 ibrojb.fa.ocs/CX_1 ibrvjb.fa.ocs/CX_1 ibsjjb.fa.ocs/CityofKeyWest-Career-Search
  ibspjb.fa.ocs/CX_1 ibtcjb.fa.ocs/careers ibtsjb.fa.ocs/CX_2 ibvcjb.fa.ocs/CX_2002 ibwsjb.fa.ocs/CX_1 ibwujb.fa.ocs/CX_1001 ibxwjb.fa.ocs/CX_1,CX_1001
  ibyrjb.fa.ocs/ACCJobs ibywjb.fa.ocs/CX_1 ibzbjb.fa.ocs/MLC,SFMC,SFPS,VGI ibzdjb.fa.ocs/SolsticeAdvancedMaterials icbajb.fa.ocs/CX_1 icbojb.fa.ocs/CX_1
  icbpjb.fa.ocs/LazardProfessionalCareers,LazardStudentCareers,dc01ffe9-08f6-485e-a9ee-92306bf23850 icczjb.fa.ocs/CX_1 icfcjb.fa.ocs/Aerospace
  icjdjb.fa.ocs/CX_1 mcgtn-ibndjb.fa.ocs/Careers medusind-ibzajb.fa.ocs/MedusindCareers messiah-ibvrjb.fa.ocs/CX_1,CX_2 mirageoracle-iadeey.fa.ocs/CX_3
  miron-ibamqy.fa.ocs/CX_1 mnh-ibosjb.fa.ocs/MountNittanyHealthCareers multiconsult-group-iacabn.fa.ocs/CX_1001,Multiconsult
  mycarey-iaaenf.fa.ocs/careyemployment omicron-iadzgs.fa.ocs/OmicronCareers osumc-iborjb.fa.ocs/CX_1,OSUMC parkview-ibyyjb.fa.ocs/CX_1
  rbkc-iagrme.fa.ocs/CX_1 rjcorphcm-iacbiz.fa.ocs/CX_1,CX_4 rose-state-iccljb.fa.ocs/CX_1,CX_2 setonhill-ibtwjb.fa.ocs/CX_2 stmichaels-ibukjb.fa.ocs/CX_2
  trincore-ibvxjb.fa.ocs/CX_1 tulane-ibqejb.fa.ocs/CX_1,CX_1001,CX_2 ublcloud-iaanbv.fa.ocs/UBL-Careers usgi-iacoiz.fa.ocs/CX_1 utulsa-ibvjjb.fa.ocs/CX_1,CX_2
  vmcfa-prod-iccgjb.fa.ocs/CX_1,careers wam-iabkey.fa.ocs/CX_2 wearememorial-ibrkjb.fa.ocs/Careers wsib-iaepup.fa.ocs/CX_1001
`;
export const ORACLE_SITES = Object.freeze(Object.fromEntries(LIST.trim().split(/\s+/).map(x => { const i = x.indexOf('/'); return [`${x.slice(0, i)}.oraclecloud.com`, Object.freeze(x.slice(i + 1).split(','))]; })));

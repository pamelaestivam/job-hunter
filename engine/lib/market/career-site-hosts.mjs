/**
 * career-site-hosts.mjs: employers whose own career address stands on a hiring system the lake reads by host (2026-12-29): Phenom (phenom-board.mjs) and SuccessFactors
 * (successfactors-file.mjs). Data only. Found by asking public DNS what career addresses point at (engine/experiments/career-hosts.mjs); the first Phenom sites were read by hand.
 */
export const PHENOM_HOSTS = Object.freeze('careers.adobe.com careers.cisco.com careers.hpe.com jobs.cvshealth.com jobs.ebayinc.com www.jobs.abbott'.split(' '));
export const SUCCESSFACTORS_HOSTS = Object.freeze(''.split(' ').filter(Boolean));

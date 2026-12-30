#!/usr/bin/env node
/**
 * career-hosts.mjs: which hiring system stands behind a company's own career address, asked of public DNS only (no employer is contacted).
 *
 *   node engine/experiments/career-hosts.mjs --domains <file, one "rank,domain" or "domain" per line> --out <file.json> [--endings <the official list of web endings>] [--top 1000000] [--qps 1000] [--budget-min 100]
 *
 * SuccessFactors, Phenom, Avature and others put every employer on the employer's OWN domain, so no list of their customers exists to read and an address
 * index sorted by host cannot find them. DNS can: jobs.netapp.com is an alias of netappinc.jobs2web.com (SuccessFactors), careers.cisco.com of
 * cisco.phenompeople.net (both measured 2026-12-29). One question per name; an answer names the whole chain of aliases. The questions go to public
 * resolvers, spread evenly and paced; a name nobody answered is counted, never read as "no such address".
 */
import dgram from 'node:dgram';
import { readFileSync, writeFileSync } from 'node:fs';
import { isEntrypoint, runAsCommand } from '../lib/entrypoint.mjs';

export const RESOLVERS = Object.freeze(['8.8.8.8', '8.8.4.4', '1.1.1.1', '1.0.0.1', '9.9.9.9']);
/** The first names are asked of every domain, the rest only of the larger ones. */
export const PREFIXES = Object.freeze(['jobs', 'careers']);
export const MORE_PREFIXES = Object.freeze(['career', 'job', 'karriere', 'recruiting', 'emplois', 'work', 'join', 'talent', 'hiring', 'apply']);
export const MORE_TOP = 150000;
export const DEJOBS_ADDRESS = '50.19.241.165';

/** alias ending -> hiring system. */
export const VENDORS = Object.freeze([
  ['successfactors', /(^|\.)(jobs2web\.com|successfactors\.(com|eu)|sapsf\.(com|eu|cn))$/], ['phenom', /(^|\.)(phenompeople\.(com|net)|phenompro\.com|hubsite-[a-z0-9-]+\.[a-z0-9-]+\.elb\.amazonaws\.com)$/], ['avature', /(^|\.)avature\.net$/],
  ['taleo', /(^|\.)taleo\.net$/], ['icims', /(^|\.)(icims\.(com|eu)|jibeapply\.com|jibecdn\.com)$/], ['radancy', /(^|\.)(radancy\.(com|net|eu)|tmp(worldwide)?\.com|talentbrew\.com|runmytests\.com|findly\.com)$/],
  ['eightfold', /(^|\.)eightfold(-eu)?\.ai$/], ['oracle', /(^|\.)oraclecloud\.com$/], ['workday', /(^|\.)(myworkdayjobs|myworkdaysite|workday)\.com$/], ['smartrecruiters', /(^|\.)(smartrecruiters\.com|attrax\.co\.uk|attraxcdn\.com)$/],
  ['teamtailor', /(^|\.)teamtailor(-cdn)?\.com$/], ['recruitee', /(^|\.)recruitee\.com$/], ['personio', /(^|\.)personio\.(de|com)$/], ['pinpoint', /(^|\.)pinpointhq\.com$/], ['workable', /(^|\.)workable\.com$/], ['jobvite', /(^|\.)jobvite\.com$/],
  ['buyerads', /(^|\.)buyerads\.com$/], ['nas', /^nascareers-[a-z0-9]+\.[a-z0-9]+\.azurefd\.net$/], ['paradox', /(^|\.)paradox\.ai$/], ['happydance', /(^|\.)happydance\.(website|love)$/], ['cornerstone', /(^|\.)(csod\.com|cornerstoneondemand\.com)$/], ['homerun', /(^|\.)homerun\.(co|hr)$/], ['zoho', /(^|\.)zoho(recruit)?\.(com|eu|in)$/],
  ['jobylon', /(^|\.)jobylon\.com$/], ['varbi', /(^|\.)varbi\.com$/], ['ttcportals', /(^|\.)ttcportals\.com$/], ['clinch', /(^|\.)clinch(talent)?\.(com|works)$/], ['symphonytalent', /(^|\.)(symphonytalent\.com|smashfly\.com|hodesiq\.com|hodes\.com)$/],
  ['bullhorn', /(^|\.)(bullhornstaffing|bullhorn)\.com$/], ['greenhouse', /(^|\.)greenhouse\.io$/], ['lever', /(^|\.)lever\.co$/], ['ashby', /(^|\.)ashbyhq\.com$/], ['bamboohr', /(^|\.)bamboohr\.com$/], ['jazzhr', /(^|\.)(applytojob|jazz)\.(com|co)$/],
  ['dejobs', /(^|\.)(dejobs\.org|jobs\.net|directemployers\.org)$/], ['careerarc', /(^|\.)careerarc\.com$/], ['talentlyft', /(^|\.)talentlyft\.com$/], ['softgarden', /(^|\.)softgarden\.(io|de)$/], ['rexx', /(^|\.)rexx-(systems|recruitment)\.com$/], ['umantis', /(^|\.)umantis\.com$/],
  ['pageup', /(^|\.)pageuppeople\.com$/], ['peopleadmin', /(^|\.)(peopleadmin|schoolspring)\.com$/], ['ukg', /(^|\.)(ultipro|ukg)\.(com|net)$/], ['dayforce', /(^|\.)(dayforcehcm|dayforce)\.com$/], ['adp', /(^|\.)adp\.com$/],
]);
export const vendorOf = names => { for (const n of names) for (const [v, re] of VENDORS) if (re.test(n)) return v; return null; };

/** One DNS question for the address of `name`, with room for a long answer. */
export function question(id, name) {
  const labels = name.split('.').map(l => Buffer.from(l, 'ascii'));
  if (labels.some(l => !l.length || l.length > 63)) return null;
  const head = Buffer.from([id >> 8, id & 255, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1]);
  return Buffer.concat([head, ...labels.flatMap(l => [Buffer.from([l.length]), l]), Buffer.from([0, 0, 1, 0, 1, 0, 0, 41, 16, 0, 0, 0, 0, 0, 0, 0])]);
}
/** {id, code, names (the chain of aliases, in order), addresses}; null = not a DNS answer. */
export function answer(buf) {
  if (buf.length < 12 || !(buf[2] & 128)) return null;
  const read = at => {
    const parts = []; let next = null;
    for (let hops = 0; hops < 64; hops++) {
      const n = buf[at]; if (n === undefined) return null;
      if (n === 0) return { name: parts.join('.').toLowerCase(), next: next ?? at + 1 };
      if ((n & 192) === 192) { next ??= at + 2; at = ((n & 63) << 8) | buf[at + 1]; continue; }
      parts.push(buf.toString('latin1', at + 1, at + 1 + n)); at += n + 1;
    }
    return null;
  };
  const out = { id: buf.readUInt16BE(0), code: buf[3] & 15, names: [], addresses: [] };
  let at = 12;
  for (let i = buf.readUInt16BE(4); i > 0; i--) { const q = read(at); if (!q) return null; at = q.next + 4; }
  for (let i = buf.readUInt16BE(6); i > 0; i--) {
    const o = read(at); if (!o || o.next + 10 > buf.length) break;
    const type = buf.readUInt16BE(o.next), len = buf.readUInt16BE(o.next + 8), data = o.next + 10; if (data + len > buf.length) break;
    if (type === 5) { const c = read(data); if (c) out.names.push(c.name); } else if (type === 1 && len === 4) out.addresses.push([...buf.subarray(data, data + 4)].join('.'));
    at = data + len;
  }
  return out;
}

/** The names to ask, best-known domains first. */
export function* namesOf(domains, { moreTop = MORE_TOP, endings = [] } = {}) {
  for (const e of endings) for (const p of [...PREFIXES, ...MORE_PREFIXES]) yield `${p}.${e}`;   // careers.abb: 2,013 jobs at an address no list of domains holds (2026-12-30)
  for (const l of new Set(domains.map(d => d.split('.')[0]))) yield `${l}.jobs`;   // burnsmcd.jobs: the ending employers hold their own job sites under
  for (let i = 0; i < domains.length; i++) for (const p of i < moreTop ? [...PREFIXES, ...MORE_PREFIXES] : PREFIXES) yield `${p}.${domains[i]}`;
}
/**
 * The vendor's own name for an employer: circlek.phenompeople.com exists because Circle K is a customer (a made-up name does not), and leads to workwithus.circlek.com, a word no list of
 * first names holds (7,728 jobs, 2,808 more than the lake had, 2026-12-30). A name found is looked at first by career-look.mjs, which follows it to the employer's address.
 */
export const VENDOR_ZONES = Object.freeze(['phenompeople.com']);
export function* vendorNamesOf(domains, top = 300000) { for (const l of new Set(domains.slice(0, top).map(d => d.split('.')[0]))) if (/^[a-z0-9-]{3,40}$/.test(l)) for (const z of VENDOR_ZONES) yield `${l}.${z}`; }
/** The web endings a company can own (.abb, .bosch): the official list without the two-letter countries and the coded ones. An ending nobody uses for jobs just gives no answer. */
export const endingsOf = text => text.split('\n').map(l => l.trim().toLowerCase()).filter(l => /^[a-z]{3,}$/.test(l));
export const domainsOf = (text, top = Infinity) => {
  const out = []; for (const line of text.split('\n')) { if (out.length >= top) break; const d = line.trim().split(',').pop().toLowerCase(); if (/^[a-z0-9][a-z0-9.-]*\.[a-z][a-z0-9-]+$/.test(d)) out.push(d); }
  return out;
};

const TIMEOUT_MS = 4000, TRIES = 3;
export async function askAll(names, { qps, budgetMs, onAnswer, servers = RESOLVERS, port = 53 }) {
  const socket = dgram.createSocket('udp4'); const waiting = new Map(); const again = []; const c = { asked: 0, answered: 0, resolver_failed: 0, unanswered: 0, not_asked: 0 };
  let id = 0, turn = 0; const it = names[Symbol.iterator](); let done = false; const t0 = Date.now();
  const fail = job => { if (job.tries < TRIES) again.push(job); else c.unanswered++; };
  socket.on('error', () => {}); socket.on('message', buf => {
    const a = answer(buf); const job = a && waiting.get(a.id); if (!job) return; waiting.delete(a.id);
    // 2 = the resolver could not find out, 5 = it would not say: neither is "no such name"
    if (a.code === 2 || a.code === 5) { c.resolver_failed++; fail(job); return; }
    c.answered++; onAnswer(job.name, a);
  });
  const step = 20, per = Math.max(1, Math.round(qps * step / 1000));
  await new Promise(resolve => {
    const timer = setInterval(() => {
      const now = Date.now();
      for (const [k, j] of waiting) { if (now - j.at < TIMEOUT_MS) break; waiting.delete(k); fail(j); }
      const over = now - t0 > budgetMs;
      for (let i = 0; i < per && !over; i++) {
        let job = again.shift(); if (!job) { if (done) break; const n = it.next(); if (n.done) { done = true; break; } job = { name: n.value, tries: 0 }; }
        if (waiting.size > 60000) { again.push(job); break; }
        do { id = (id + 1) & 65535; } while (waiting.has(id));
        const q = question(id, job.name); if (!q) continue;
        job.tries++; job.at = now; waiting.set(id, job); if (job.tries === 1) c.asked++;
        socket.send(q, port, servers[turn++ % servers.length], () => {});
      }
      if ((done || over) && !waiting.size && (over || !again.length)) { clearInterval(timer); if (over && !done) { let left = again.length; for (const _ of it) left++; c.not_asked = left; } socket.close(); resolve(); }
    }, step);
  });
  return c;
}

const opt = (a, n, d = null) => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : d; };
export async function main(argv) {
  const file = opt(argv, 'domains'), out = opt(argv, 'out'); if (!file || !out) { console.error('usage: career-hosts.mjs --domains <file> --out <file.json> [--top n] [--qps n] [--budget-min n]'); return 2; }
  const domains = domainsOf(readFileSync(file, 'utf8'), Number(opt(argv, 'top', 1000000))); const endings = opt(argv, 'endings') ? endingsOf(readFileSync(opt(argv, 'endings'), 'utf8')) : [];
  const hosts = {}, plain = [], customers = []; const addressesOf = {}; const every = function* () { yield* vendorNamesOf(domains); yield* namesOf(domains, { endings }); };
  const counts = await askAll(every(), { qps: Number(opt(argv, 'qps', 1000)), budgetMs: Number(opt(argv, 'budget-min', 100)) * 60000, onAnswer: (name, a) => {
    if (!a.addresses.length && !a.names.length) return;
    if (VENDOR_ZONES.some(z => name.endsWith(`.${z}`))) { customers.push(name); return; }
    const v = vendorOf(a.names);
    if (v) { (hosts[v] ??= {})[name] = a.names.slice(0, 2).join(' '); (addressesOf[v] ??= new Set()); for (const x of a.addresses) addressesOf[v].add(x); }
    else if (a.addresses.length) plain.push([name, a.addresses[0], a.names[0] ?? '']);
  } });
  // SuccessFactors gives its sites a few addresses of their own, so a name that points at one without an alias is one too (its reader then finds the job file, or does not).
  // DirectEmployers stands every employer at one address (measured 2026-12-30).
  let by = 0; for (const v of ['successfactors', 'dejobs']) { const own = addressesOf[v] ?? new Set(); if (v === 'dejobs') own.add(DEJOBS_ADDRESS); for (const [n, ip] of plain) if (own.has(ip)) { (hosts[v] ??= {})[n] = `address ${ip}`; by++; } }
  const tally = Object.fromEntries(Object.entries(hosts).map(([k, v]) => [k, Object.keys(v).length]).sort((x, y) => y[1] - x[1]));
  // The addresses whose front page is worth one look (career-look.mjs): the larger domains whose alias says nothing. An address or an alias that very many names share is a parked name.
  const share = new Map(); for (const [, ip, alias] of plain) for (const k of [ip, alias]) if (k) share.set(k, (share.get(k) ?? 0) + 1);
  const larger = new Set([...domains.slice(0, Number(opt(argv, 'look-top', 200000))), ...endings]); const aliases = new Set(Object.values(hosts).flatMap(o => Object.values(o)).flatMap(v => v.split(' '))); const look = customers.filter(n => !aliases.has(n)).concat(plain.filter(([n, ip, alias]) => larger.has(n.slice(n.indexOf('.') + 1)) && share.get(ip) <= 200 && (!alias || share.get(alias) <= 200)).map(x => x[0]));
  // Aliases of systems nobody named yet: what to look at next.
  const other = {}; for (const [, , alias] of plain) if (alias) { const e = alias.split('.').slice(-2).join('.'); other[e] = (other[e] ?? 0) + 1; }
  writeFileSync(out, JSON.stringify({ generated_at: new Date().toISOString(), domains: domains.length, endings: endings.length, counts, customers: customers.length, by_address: by, tally, other_aliases: Object.entries(other).sort((a, b) => b[1] - a[1]).slice(0, 300), hosts, look }, null, 0));
  console.log(JSON.stringify({ domains: domains.length, endings: endings.length, counts, customers: customers.length, by_address: by, tally, look: look.length, other: Object.entries(other).sort((a, b) => b[1] - a[1]).slice(0, 60) }, null, 1));
  return counts.asked ? 0 : 1;
}
if (isEntrypoint(import.meta.url)) runAsCommand(() => main(process.argv.slice(2)));
